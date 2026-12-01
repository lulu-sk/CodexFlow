// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { setTimeout: delay } = require("node:timers/promises");
const asar = require("@electron/asar");

const MiB = 1024 ** 2;
const hash = (text) => crypto.createHash("sha256").update(text).digest("hex");
const exists = (file) => fs.existsSync(file);
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value), "utf8");
const record = (role, text) => ({ type: "response_item", payload: { type: "message", role, content: [{ type: `${role === "user" ? "input" : "output"}_text`, text }] } });
const claude = (role, content) => ({ type: role, timestamp: "2026-01-01T00:00:00Z", message: { role, content } });
const rows = (file, records) => fs.appendFileSync(file, records.map((item) => JSON.stringify(item)).join("\n") + "\n", "utf8");

/** 在新打包副本中隔离系统路径并注入可重复的空间和保存对话框。 */
function fixture() {
  const { app, dialog } = require("electron");
  const fs = require("node:fs");
  const path = require("node:path");
  const { HistoryProcess } = require("./history-detail/service.js");
  const location = JSON.parse(process.env.CODEXFLOW_CACHE_SMOKE_FIXTURE);
  app.setPath("appData", location.roaming);
  app.setPath("userData", location.profile);
  process.env.CODEXFLOW_BASE_USERDATA = location.profile;
  process.env.LOCALAPPDATA = location.local;
  app.setAsDefaultProtocolClient = () => true;
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(location.control, "export.txt") });
  const free = path.join(location.control, "free.json");
  const logs = path.join(location.control, "events.jsonl");
  const gate = path.join(location.control, "gate.json");
  const peaks = { mainHeap: 0, rendererKiB: 0, utilityKiB: 0, tickMs: 0 };
  let tick = performance.now();
  const telemetry = setInterval(() => {
    const now = performance.now();
    peaks.tickMs = Math.max(peaks.tickMs, now - tick);
    tick = now;
    peaks.mainHeap = Math.max(peaks.mainHeap, process.memoryUsage().heapUsed);
    for (const metric of app.getAppMetrics()) {
      if (metric.type === "Tab" || metric.type === "Renderer") peaks.rendererKiB = Math.max(peaks.rendererKiB, metric.memory.peakWorkingSetSize || 0);
      if (metric.type === "Utility") peaks.utilityKiB = Math.max(peaks.utilityKiB, metric.memory.peakWorkingSetSize || 0);
    }
    fs.writeFileSync(path.join(location.control, "peaks.json"), JSON.stringify(peaks));
  }, 100);
  telemetry.unref();
  const statfs = fs.promises.statfs;
  fs.promises.statfs = async (root, opts) => {
    if (String(root).includes("history-detail-v2") && fs.existsSync(free)) return { bsize: 1024, bavail: JSON.parse(fs.readFileSync(free, "utf8")) * 1024 };
    return statfs(root, opts);
  };
  const call = HistoryProcess.prototype.call;
  HistoryProcess.prototype.call = async function (command, args, signal, ...rest) {
    if (!["build", "read", "inspect", "image"].includes(command)) return call.call(this, command, args, signal, ...rest);
    const note = (event, code) => fs.appendFileSync(logs, JSON.stringify({ command, event, code, indexBytes: args.indexBytes, directory: path.basename(args.directory) }) + "\n");
    note("start");
    const mode = command === "build" && fs.existsSync(gate) ? JSON.parse(fs.readFileSync(gate, "utf8")) : "";
    const request = call.call(this, command, args, signal, ...rest);
    if (mode === "crash") {
      fs.unlinkSync(gate);
      setTimeout(() => void this.stop("fixture interrupted writer"), 20);
    }
    try {
      const value = await request;
      if (mode === "late") {
        note("waiting");
        for (let index = 0; fs.existsSync(gate) && index < 600; index++) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          signal?.throwIfAborted();
        }
      }
      note("end");
      return value;
    } catch (error) { note("failed", error.code); throw error; }
  };
}

/** 保留发行包的 Electron、前端和原生模块，只在副本加入测试入口。 */
async function instrument(packaged, workspace) {
  const app = path.join(workspace, "app");
  const bundle = path.join(workspace, "bundle");
  fs.cpSync(packaged, app, { recursive: true });
  const archive = path.join(app, "resources", "app.asar");
  const unpacked = asar.listPackage(archive, { isPack: true }).filter((line) => /^unpack\s/.test(line)).map((line) => line.replace(/^unpack\s*:[\\/\s]*/, "").replaceAll("\\", "/"));
  asar.extractAll(archive, bundle);
  const entry = path.join(bundle, "dist", "electron", "entry.js");
  fs.writeFileSync(entry, fs.readFileSync(entry, "utf8").replace(/^"use strict";\s*/, `"use strict";\n(${fixture.toString()})();\n`));
  const main = path.join(bundle, "dist", "electron", "main.js");
  const original = fs.readFileSync(main, "utf8");
  const isolated = original.replace(/^const startupOptionsTestMode = .*;$/m, "const startupOptionsTestMode = true;");
  assert.notEqual(original, isolated);
  fs.writeFileSync(main, isolated);
  const nativeFiles = unpacked.filter((file) => fs.statSync(path.join(bundle, file)).isFile());
  // 按文件名匹配本机运行库，避免通配符跳过 .tmp 等隐藏目录。
  const unpack = [...new Set(nativeFiles.map((file) => path.basename(file)))].join(",");
  const fixtureArchive = path.join(workspace, "fixture.asar");
  await asar.createPackageWithOptions(bundle, fixtureArchive, { unpack: `{${unpack}}` });
  for (const file of nativeFiles) assert(asar.statFile(fixtureArchive, path.normalize(file)).unpacked, `原生文件应保留解包标记 ${file}`);
  fs.copyFileSync(fixtureArchive, archive);
  fs.cpSync(`${fixtureArchive}.unpacked`, `${archive}.unpacked`, { recursive: true });
  return path.join(app, "CodexFlow.exe");
}

/** 为每次启动临时分配本机调试端口。 */
async function port() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => { socket.once("error", reject); socket.listen(0, "127.0.0.1", resolve); });
  const number = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return number;
}

/** 有界轮询实际状态，并保留最后一次诊断。 */
async function until(label, condition, timeout = 30000) {
  const end = Date.now() + timeout;
  let error;
  while (Date.now() < end) {
    try { const result = await condition(); if (result) return result; }
    catch (reason) { error = reason; }
    await delay(75);
  }
  throw new Error(`${label} 超时${error ? `：${error.message}` : ""}`);
}

/** 通过打包版渲染进程调用真正的 preload（预加载接口）和主进程。 */
async function launch(exe, layout) {
  for (const dir of Object.values(layout)) fs.mkdirSync(dir, { recursive: true });
  const debug = await port();
  const child = spawn(exe, [`--user-data-dir=${layout.profile}`, `--remote-debugging-port=${debug}`, "--remote-debugging-address=127.0.0.1", "--disable-gpu"], {
    windowsHide: true, env: { ...process.env, CODEXFLOW_CACHE_SMOKE_FIXTURE: JSON.stringify(layout) }, stdio: ["ignore", "ignore", "pipe"],
  });
  let logs = "";
  child.stderr.on("data", (data) => { logs = (logs + data).slice(-3000); });
  let ws;
  /** 关闭此测试应用，其他实例的进程不受影响。 */
  const stop = async () => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: -1, method: "Browser.close" }));
    await until("测试应用关闭", () => child.exitCode !== null || child.signalCode, 5000).catch(() => child.kill());
    ws?.close();
    await until("测试进程退出", () => child.exitCode !== null || child.signalCode, 5000);
  };
  try {
    const target = await until("打包版窗口", async () => {
      if (child.exitCode !== null) throw new Error(`exit ${child.exitCode} ${logs}`);
      const res = await fetch(`http://127.0.0.1:${debug}/json/list`, { signal: AbortSignal.timeout(1000) });
      return (await res.json()).find((item) => item.type === "page" && item.url.includes("index.html"));
    });
    ws = new WebSocket(target.webSocketDebuggerUrl);
    const inflight = new Map();
    let serial = 0;
    await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }); });
    ws.addEventListener("message", ({ data }) => {
      const message = JSON.parse(data);
      const value = inflight.get(message.id);
      if (value) { inflight.delete(message.id); clearTimeout(value.timer); value.resolve(message); }
    });
    /** 每个生产接口有独立超时。 */
    const evaluate = async (expression) => {
      const id = ++serial;
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { inflight.delete(id); reject(new Error("打包版接口超时")); }, 135000);
        inflight.set(id, { resolve, timer });
        ws.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
      });
      if (result.error || result.result?.exceptionDetails) throw new Error(result.result?.exceptionDetails?.exception?.description || result.error.message);
      return result.result?.result?.value;
    };
    await until("生产 IPC 就绪", () => evaluate("!!window.host?.history?.detailCacheInfo"));
    const api = (method, args) => evaluate(`window.host.history.${method}(${args === undefined ? "" : JSON.stringify(args)})`);
    /** 对必须成功的调用报告实际错误。 */
    const ok = async (method, args) => {
      const reply = await api(method, args);
      assert.equal(reply.ok, true, `${method}: ${reply.error}`);
      return reply.value;
    };
    return { evaluate, stop, api, ok };
  } catch (error) { await stop(); throw error; }
}

/** 从生产查询与分页接口取得完整样本正文。 */
async function detail(app, snapshot, search = "") {
  const query = await app.ok("detailQuery", { token: snapshot.token, requestId: crypto.randomUUID(), query: { filter: Object.fromEntries(Object.keys(snapshot.types).map((type) => [type, true])), search, mode: "message" } });
  const pages = [];
  for (let index = 0; index < query.views.length; index += 16) {
    pages.push(...await app.ok("detailPage", { token: snapshot.token, queryId: query.queryId, requestId: crypto.randomUUID(), indices: query.views.slice(index, index + 16).map((view) => view.originalIndex) }));
  }
  return pages.flatMap((view) => view.message.content);
}

/** 用测试窗口生成可缩放的 PNG，不读取机器上的图片。 */
async function fixtureImage(app, width, height) {
  const png = await app.evaluate(`(() => {
    const canvas = document.createElement("canvas");
    canvas.width = ${width}; canvas.height = ${height};
    const context = canvas.getContext("2d");
    context.fillStyle = "#e34737"; context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#326ad9"; context.fillRect(0, 0, canvas.width / 2, canvas.height / 2);
    return canvas.toDataURL("image/png").split(",")[1];
  })()`);
  return Buffer.from(png, "base64");
}

/** 用 Chromium 解码生产图片协议的结果，同时核对内容类型和字节摘要。 */
async function readPicture(app, src, size) {
  assert.match(src, /^codexflow-history:\/\//);
  return app.evaluate(`(async () => {
    const response = await fetch(${JSON.stringify(`${src}?size=${size}`)});
    if (!response.ok) throw new Error(await response.text());
    const data = await response.arrayBuffer();
    const mime = response.headers.get("Content-Type");
    const bitmap = await createImageBitmap(new Blob([data], { type: mime }));
    const dimensions = [bitmap.width, bitmap.height]; bitmap.close();
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), b => b.toString(16).padStart(2, "0")).join("");
    return { mime, dimensions, digest };
  })()`);
}

/** 检查三档图片尺寸，并确认原图字节与输入完全一致。 */
async function checkPicture(app, src, png, dimensions) {
  for (const [index, size] of ["thumb", "preview", "original"].entries()) {
    const result = await readPicture(app, src, size);
    assert.deepEqual(result.dimensions, dimensions[index], size);
    assert.equal(result.mime, size === "original" ? "image/png" : "image/webp");
    if (size === "original") assert.equal(result.digest, hash(png));
  }
}

/** 通过磁盘实时计算当前树的实际字节数。 */
function bytes(directory) {
  if (!exists(directory)) return 0;
  return fs.readdirSync(directory, { withFileTypes: true }).reduce((sum, item) => {
    const file = path.join(directory, item.name);
    return sum + (item.isDirectory() ? bytes(file) : fs.lstatSync(file).size);
  }, 0);
}

/** 从索引指针定位某个会话，等待后台关闭及回收。 */
function current(root, source, providerId = "codex") {
  const pointer = path.join(root, `${hash(providerId === "codex" ? source : `${providerId}:${source}`)}.latest.json`);
  return exists(pointer) ? path.join(root, read(pointer)) : undefined;
}

/** 对照连续追加、并发请求、失败、低空间、真实预算和设置页。 */
async function verifyCache(exe, workspace) {
  // 图片目录比数据库多一层资源哈希，特意覆盖 Windows 文件路径超过 260 字符的情况。
  const profile = path.join(workspace, "custom".padEnd(Math.max(6, 120 - workspace.length - "/history-detail-v2/".length), "x"));
  const layout = { profile, roaming: path.join(workspace, "roaming"), local: path.join(workspace, "local"), control: path.join(workspace, "control") };
  const app = await launch(exe, layout);
  const free = path.join(layout.control, "free.json");
  const open = (filePath, providerId, requestId = crypto.randomUUID()) => app.ok("detailOpen", { filePath, providerId, requestId });
  const close = (snapshot) => app.api("detailClose", { token: snapshot.token });
  const log = () => fs.readFileSync(path.join(layout.control, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  try {
    const cache = await app.ok("detailCacheInfo");
    assert.equal(cache.path, path.join(profile, "history-detail-v2"));
    const root = cache.path;
    assert(path.join(root, "a".repeat(64), "images", `${"b".repeat(64)}-thumb.bin`).length > 260);
    const codex = path.join(profile, "rollout-fixture.jsonl");
    const claudeFile = path.join(profile, "claude-fixture.jsonl");
    const png = await fixtureImage(app, 1920, 960);
    const encoded = png.toString("base64");
    const localPng = await fixtureImage(app, 480, 320);
    const localImage = path.join(profile, "fixture local image.png");
    fs.writeFileSync(localImage, localPng);
    rows(codex, [{ type: "session_meta", payload: { id: "b6bc1987-4119-433c-ac27-818ca1d36883" } },
      { type: "event_msg", payload: { type: "user_message", message: "codex question", local_images: [localImage], images: [`data:image/png;base64,${encoded}`] } },
      { type: "response_item", payload: { type: "reasoning", summary: [{ type: "summary_text", text: "codex reasoning" }] } },
      { type: "response_item", payload: { type: "function_call", name: "fixture", arguments: "{}", call_id: "fixture-tool" } },
      { type: "response_item", payload: { type: "function_call_output", call_id: "fixture-tool", output: "codex tool result" } },
      record("assistant", "codex answer")]);
    rows(claudeFile, [claude("user", "claude question"), claude("assistant", [{ type: "thinking", thinking: "claude reasoning" }, { type: "tool_use", id: "tool", name: "Fixture", input: { key: "value" } }]),
      claude("user", [{ type: "tool_result", tool_use_id: "tool", content: [{ type: "text", text: "claude tool result" }, { type: "image", source: { type: "base64", media_type: "image/png", data: encoded } }] }]),
      claude("assistant", [{ type: "text", text: "z".repeat(33 * MiB) }]), claude("assistant", [{ type: "text", text: "claude answer after oversized record" }])]);
    const start = performance.now();
    const [c0, h0] = await Promise.all([open(codex, "codex"), open(claudeFile, "claude")]);
    const coldMs = performance.now() - start;
    assert.equal(h0.skippedLines, 1);
    const codexItems = await detail(app, c0);
    const ct = codexItems.map((item) => item.text).join("\n");
    const claudeItems = await detail(app, h0);
    const ht = claudeItems.map((item) => item.text).join("\n");
    for (const part of ["codex question", "codex reasoning", "codex tool result", "codex answer"]) assert(ct.includes(part), part);
    for (const part of ["claude question", "claude reasoning", "claude tool result", "after oversized record"]) assert(ht.includes(part), part);
    assert.equal((await detail(app, h0, "after oversized record")).length > 0, true);
    const codexImage = codexItems.find((item) => item.type === "image")?.src;
    const claudeImage = claudeItems.find((item) => item.type === "image")?.src;
    const scaled = [[160, 80], [1600, 800], [1920, 960]];
    await checkPicture(app, codexImage, localPng, [[160, 107], [480, 320], [480, 320]]);
    fs.unlinkSync(localImage);
    await checkPicture(app, codexImage, png, scaled);
    await checkPicture(app, claudeImage, png, scaled);
    for (const [snapshot, expected] of [[c0, /fixture header[\s\S]*codex question[\s\S]*codex tool result[\s\S]*codex answer/], [h0, /fixture header[\s\S]*claude question[\s\S]*claude tool result[\s\S]*after oversized record/]]) {
      await app.ok("detailOutput", { token: snapshot.token, action: "export", filter: Object.fromEntries(Object.keys(snapshot.types).map((key) => [key, true])), header: "fixture header" });
      assert.match(fs.readFileSync(path.join(layout.control, "export.txt"), "utf8"), expected);
    }
    const buildCount = () => log().filter((item) => item.command === "build" && item.event === "start").length;
    const beforeHot = buildCount();
    write(free, 900);
    const hotStart = performance.now();
    const [hotCodex, hot] = await Promise.all([open(codex, "codex"), open(claudeFile, "claude")]);
    const hotMs = performance.now() - hotStart;
    assert.equal(hot.version, h0.version); assert.equal(hotCodex.version, c0.version); assert.equal(buildCount(), beforeHot);
    await close(hotCodex); await close(hot);
    const noIndex = path.join(profile, "low-space.jsonl"); rows(noIndex, [claude("user", "limited preview fixture")]);
    const low = await app.api("detailOpen", { filePath: noIndex, providerId: "claude", requestId: "low" });
    assert.equal(low.ok, false); assert.match(low.error, /空间/);
    assert.match(JSON.stringify(await app.ok("detailPreview", { filePath: noIndex, providerId: "claude" })), /limited preview fixture/);
    const saved = current(root, codex);
    rows(codex, [record("assistant", "available after freeing space")]);
    const lowRefresh = await app.api("detailOpen", { filePath: codex, providerId: "codex", requestId: "low-refresh" });
    assert.equal(lowRefresh.ok, false); assert.equal(current(root, codex), saved);
    assert((await detail(app, c0, "codex answer")).length > 0);
    fs.unlinkSync(free);
    let a = c0, b = h0;
    const sizes = [];
    for (let iteration = 1; iteration <= 3; iteration++) {
      const oldA = current(root, codex), oldB = current(root, claudeFile, "claude");
      rows(codex, [record("assistant", `codex appended ${iteration}`)]);
      rows(claudeFile, [claude("assistant", [{ type: "text", text: `claude appended ${iteration}` }])]);
      const before = buildCount();
      const [nextCodex, duplicate] = await Promise.all([open(codex, "codex"), open(codex, "codex")]);
      assert.equal(nextCodex.version, duplicate.version); await close(duplicate);
      const nextClaude = await open(claudeFile, "claude");
      assert.equal(buildCount(), before + 2);
      assert(exists(oldA) && exists(oldB));
      assert((await detail(app, a, "codex answer")).length > 0);
      if (iteration === 1) for (const src of [codexImage, claudeImage]) assert.equal((await readPicture(app, src, "original")).digest, hash(png));
      const beforeRelease = bytes(root);
      await close(a); await close(b);
      await until("旧版按使用权回收", () => !exists(oldA) && !exists(oldB));
      sizes.push([beforeRelease, bytes(root)]);
      [a, b] = [nextCodex, nextClaude];
      assert.match(JSON.stringify(await detail(app, b, `claude appended ${iteration}`)), new RegExp(`claude appended ${iteration}`));
    }
    const previous = current(root, codex);
    const gate = path.join(layout.control, "gate.json");
    rows(codex, [record("assistant", "old queued version")]);
    write(gate, "late");
    const old = app.api("detailOpen", { filePath: codex, providerId: "codex", requestId: "old" });
    await until("旧建库迟到控制点", () => log().find((item) => item.event === "waiting"));
    rows(codex, [record("assistant", "new current version")]);
    const newer = open(codex, "codex", "new");
    assert.equal(current(root, codex), previous);
    fs.unlinkSync(gate);
    const late = await old; if (late.ok) await close(late.value);
    const newSnapshot = await newer;
    assert.notEqual(current(root, codex), previous);
    assert.match(JSON.stringify(await detail(app, newSnapshot, "new current version")), /new current version/);
    await close(a); a = newSnapshot;
    const stable = current(root, codex);
    rows(codex, [record("assistant", "after interrupted writer")]);
    const interruptPayload = "i".repeat(512 * 1024);
    for (let index = 0; index < 30; index++) rows(codex, [record("assistant", `interruption payload ${index} ${interruptPayload}`)]);
    write(gate, "crash");
    const interrupted = await app.api("detailOpen", { filePath: codex, providerId: "codex", requestId: "crash" });
    assert.equal(interrupted.ok, false);
    assert.equal(current(root, codex), stable);
    assert((await detail(app, a, "new current version")).length > 0);
    const recovery = await open(codex, "codex"); await close(a); a = recovery;
    assert.match(JSON.stringify(await detail(app, recovery, "interrupted writer")), /interrupted writer/);
    const lastPublished = current(root, codex);
    const oldWaits = log().filter((item) => item.event === "waiting").length;
    rows(codex, [record("assistant", "cancelled request fixture")]);
    write(gate, "late");
    const cancelled = app.api("detailOpen", { filePath: codex, providerId: "codex", requestId: "cancelled" });
    await until("构建取消控制点", () => log().filter((item) => item.event === "waiting").length > oldWaits);
    await app.api("detailCancel", { requestId: "cancelled" });
    assert.equal((await cancelled).ok, false);
    await until("后台确认构建取消", () => log().find((item) => item.event === "failed" && item.command === "build" && item.directory === log().filter((entry) => entry.event === "waiting").at(-1).directory));
    fs.unlinkSync(gate);
    assert.equal(current(root, codex), lastPublished);

    // 利用可重建的夹具模拟近两 GiB，随后用真实大会话触发两档建库。
    write(free, 4096);
    for (let index = 0; index < 4; index++) {
      const id = hash(`pressure-version-${index}`), key = hash(`pressure-session-${index}`);
      const dir = path.join(root, id); fs.mkdirSync(dir);
      const file = path.join(dir, "index.sqlite"); fs.writeFileSync(file, ""); fs.truncateSync(file, 510 * MiB);
      write(path.join(dir, "source.json"), key); write(path.join(root, `${key}.latest.json`), id);
      const when = new Date(2024, 0, index + 1); fs.utimesSync(file, when, when);
    }
    const big = path.join(profile, "rollout-large-fixture.jsonl");
    const payload = "q".repeat(900 * 1024);
    rows(big, [{ type: "session_meta", payload: { id: "77508443-7747-45a2-a6cb-d2ea8976274e" } }]);
    for (let index = 0; index < 155; index++) rows(big, [record("assistant", `large ${index} ${payload}`)]);
    const bigStart = performance.now();
    const large = await open(big, "codex");
    assert(large.textSize > 130 * MiB);
    const bigBuilds = log().filter((item) => item.command === "build" && item.directory === path.basename(current(root, big)));
    assert(bigBuilds.some((item) => item.code === "SQLITE_FULL"));
    assert(bigBuilds.some((item) => item.event === "end" && item.indexBytes === 512 * MiB));
    assert(!exists(path.join(root, hash("pressure-version-0"))));
    assert(exists(path.join(root, hash("pressure-version-3"))));
    const bigMs = performance.now() - bigStart;
    const bigHotStart = performance.now();
    const largeHot = await open(big, "codex");
    const bigHotMs = performance.now() - bigHotStart;
    assert.equal(largeHot.version, large.version);
    fs.unlinkSync(free);
    await close(largeHot); await close(large);
    const click = (regex) => app.evaluate(`(() => { const el=[...document.querySelectorAll('button')].find(b=>b.getClientRects().length && ${regex}.test((b.textContent+' '+(b.getAttribute('aria-label')||'')+' '+b.title).trim())); if(!el)return false; el.click();return true; })()`);
    await until("打开设置页", () => click(/^(?:设置|Settings)(?:\s|$)/i));
    await until("打开数据设置", () => click(/^(?:数据与存储|数据管理|Data\b)/i));
    await until("显示历史详情缓存设置", () => app.evaluate(`/History detail cache|历史详情缓存/.test(document.body.innerText)`));
    const beforeClear = bytes(root);
    await until("点击清理历史缓存", () => click(/Clear history cache|清理历史缓存/i));
    assert((await detail(app, b, "after oversized record")).length > 0);
    await until("显示释放量和活跃文件", () => app.evaluate(`/still in use|正在使用/.test(document.body.innerText)`));
    const afterClear = await app.ok("detailCacheInfo");
    assert.equal(afterClear.bytes, bytes(root));
    assert(afterClear.bytes < beforeClear); assert(afterClear.inUseBytes > 0);
    assert((await detail(app, b, "after oversized record")).length > 0);
    await close(a); await close(b);
    await until("设置页刷新延迟清理结果", () => app.evaluate(`/has been cleared|正在使用的缓存已清理/.test(document.body.innerText)`));
    assert.equal(bytes(root), 0);
    console.log(JSON.stringify({ scenario: "cache", os: os.release(), arch: os.arch(), cpu: os.cpus()[0]?.model, memoryBytes: os.totalmem(),
      samplesBytes: [codex, claudeFile, big].map((file) => fs.statSync(file).size), coldMs: Math.round(coldMs), hotMs: Math.round(hotMs), bigMs: Math.round(bigMs), bigHotMs: Math.round(bigHotMs),
      appendBytes: sizes, clearReleasedBytes: beforeClear - afterClear.bytes, pictures: ["codex-local", "codex-embedded-fallback", "claude-embedded"],
      peaks: await until("读取测试期间内存峰值", () => read(path.join(layout.control, "peaks.json"))) }));
  } finally { await app.stop(); }
}

/** 在同卷及独立卷上迁移旧索引并验证正常热开。 */
async function verifyMigration(exe, workspace, secondVolume, resume = false) {
  const layout = { roaming: path.join(workspace, "roaming"), profile: path.join(workspace, "roaming", "CodexFlow"), local: secondVolume || path.join(workspace, "local"), control: path.join(workspace, "control") };
  const source = path.join(workspace, "rollout-upgrade.jsonl");
  const key = hash(source);
  const args = { filePath: source, requestId: "upgrade" };
  let app = await launch(exe, layout);
  let root, snapshot, cachedPictures;
  try {
    root = (await app.ok("detailCacheInfo")).path;
    assert(root.startsWith(path.join(layout.local, "CodexFlow", "history-detail-v2")));
    const image = await fixtureImage(app, 1920, 960);
    const message = record("user", "upgrade fixture");
    message.payload.content.push({ type: "input_image", image_url: `data:image/png;base64,${image.toString("base64")}` });
    rows(source, [message]);
    snapshot = await app.ok("detailOpen", args);
    const src = (await detail(app, snapshot)).find((item) => item.type === "image")?.src;
    cachedPictures = [await readPicture(app, src, "thumb"), await readPicture(app, src, "preview")];
  } finally { await app.stop(); }
  const old = path.join(layout.profile, "history-detail-v1"); fs.mkdirSync(old);
  const dir = current(root, source), id = path.basename(dir);
  const from = path.join(old, id);
  fs.cpSync(dir, from, { recursive: true });
  // 旧版图片元数据保存旧目录的绝对路径，用它验证迁移后从新目录读取。
  const oldImages = path.join(from, "images");
  for (const name of fs.readdirSync(oldImages).filter((file) => file.endsWith(".bin.json"))) {
    const metadata = path.join(oldImages, name);
    write(metadata, { ...read(metadata), path: path.join(oldImages, name.slice(0, -5)) });
  }
  fs.rmSync(path.join(from, "source.json"), { force: true });
  fs.rmSync(dir, { force: true, recursive: true });
  fs.unlinkSync(path.join(root, `${key}.latest.json`)); write(path.join(old, `${key}.latest.json`), id);
  const firstBytes = bytes(old);
  if (resume) {
    // 模拟同卷重命名已成功、应用在发布前退出。
    write(path.join(root, `${key}.move.json`), id);
    fs.renameSync(from, dir);
  }
  app = await launch(exe, layout);
  try {
    const initial = await app.ok("detailCacheInfo");
    if (!resume) assert(initial.legacyBytes === firstBytes || (initial.legacyBytes === 0 && exists(dir)));
    const after = await app.ok("detailOpen", args);
    assert.equal(after.version, snapshot.version);
    const items = await detail(app, after);
    assert.match(JSON.stringify(items), /upgrade fixture/);
    const src = items.find((item) => item.type === "image")?.src;
    const pictureBuilds = () => fs.readFileSync(path.join(layout.control, "events.jsonl"), "utf8").trim().split("\n").map(JSON.parse).filter((item) => item.command === "image" && item.event === "start").length;
    const beforePictures = pictureBuilds();
    assert.deepEqual([await readPicture(app, src, "thumb"), await readPicture(app, src, "preview")], cachedPictures);
    assert.equal(pictureBuilds(), beforePictures);
    await until("旧版占用归零", async () => (await app.ok("detailCacheInfo")).legacyBytes === 0);
    const end = await app.ok("detailCacheInfo");
    assert.equal(end.bytes, bytes(root));
    console.log(JSON.stringify({ scenario: secondVolume ? "cross-volume" : resume ? "same-volume-resume" : "same-volume", legacyBefore: firstBytes, legacyAfter: end.legacyBytes, relocatedBytes: end.bytes, cachedPicturesReused: true }));
  } finally { await app.stop(); }
}

/** 调用 Windows 发行包并在结束时只清理测试临时目录。 */
async function main() {
  const packaged = path.resolve(process.argv[2] || "dist/win-unpacked");
  assert(exists(path.join(packaged, "CodexFlow.exe")), "需要已构建的 Windows 打包目录");
  const workspace = fs.mkdtempSync(path.join(path.dirname(packaged), "history-cache-smoke-"));
  let alternate;
  try {
    const exe = await instrument(packaged, workspace);
    const cacheHome = path.join(workspace, "pressure"); fs.mkdirSync(cacheHome);
    await verifyCache(exe, cacheHome);
    const migrationHome = path.join(workspace, "migration"); fs.mkdirSync(migrationHome);
    await verifyMigration(exe, migrationHome);
    const recoveryHome = path.join(workspace, "resume"); fs.mkdirSync(recoveryHome);
    await verifyMigration(exe, recoveryHome, undefined, true);
    if (process.argv[3]) {
      const other = path.resolve(process.argv[3]);
      assert.notEqual(path.parse(other).root.toLowerCase(), path.parse(workspace).root.toLowerCase());
      alternate = fs.mkdtempSync(path.join(other, "history-cache-cross-"));
      const cross = path.join(workspace, "cross"); fs.mkdirSync(cross);
      await verifyMigration(exe, cross, alternate);
    }
  } finally {
    for (const target of [workspace, alternate].filter(Boolean)) {
      assert(/^history-cache-(?:cross|smoke)-/.test(path.basename(target)));
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
    }
  }
}

main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
