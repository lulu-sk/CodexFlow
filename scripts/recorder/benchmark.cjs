// 默认只用合成源，实录必须显式指定副屏模式。
const fs = require("node:fs"),
  path = require("node:path"),
  cp = require("node:child_process"),
  assert = require("node:assert/strict");
const { Input, MP4, FilePathSource, EncodedPacketSink } = require("mediabunny");
const { finalize, idr } = require("../../dist/electron/recording/indexer");
const { probeAccepted, encodingModes } = require("../../dist/electron/recording/encoding");
const root = path.resolve(__dirname, "../.."),
  helper = path.join(root, "dist/electron/recorder.exe");
const out = fs.mkdtempSync(path.join(root, ".tmp/recorder/bench-"));
const build = require("esbuild").buildSync({
  entryPoints: [path.join(root, "web/src/features/capture/recording-media.ts")],
  bundle: true,
  external: ["mediabunny"],
  write: false,
  format: "cjs",
  platform: "node",
});
const media = {};
new Function("exports", "module", "require", build.outputFiles[0].text)(media, media, require);
const { safeCut } = media.exports;
const machine = {
  version: require("../../package.json").version,
  os: require("node:os").release(),
  helper: require("node:crypto").createHash("sha256").update(fs.readFileSync(helper)).digest("hex").slice(0, 12),
  gpu: JSON.parse(
    cp.execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress",
      ],
      { timeout: 15000, windowsHide: true },
    ),
  ),
};
// 按独立帧分别核对相邻跨度、片尾和时间顺序。
async function inspect(file, fps) {
  const input = new Input({ formats: [MP4], source: new FilePathSource(file) });
  try {
    const track = await input.getPrimaryVideoTrack(),
      keys = [],
      digest = require("node:crypto").createHash("sha256");
    let frames = 0,
      video = 0,
      audio = 0,
      keyBytes = 0,
      seconds = 0,
      gap = 0,
      ordered = true, peakBits = 0, rolling = 0;
    const sizes = [];
    for await (const p of new EncodedPacketSink(track).packets()) {
      digest.update(String(p.data.length) + ":").update(p.data);
      if (idr(p.data)) {
        if (keys.length) gap = Math.max(gap, frames - keys.at(-1));
        keys.push(frames);
        keyBytes += p.data.length;
      }
      if (Math.abs(p.timestamp - frames / fps) > 0.00002) ordered = false;
      rolling += p.data.length;
      sizes.push(p.data.length);
      if (sizes.length > fps) rolling -= sizes.shift();
      peakBits = Math.max(peakBits, rolling * 8);
      video += p.data.length;
      frames++;
      seconds = p.timestamp + p.duration;
    }
    for (const t of await input.getAudioTracks())
      for await (const p of new EncodedPacketSink(t).packets()) audio += p.data.length;
    const from = Math.max(0, seconds - 1.3),
      cut = await safeCut(input, from, seconds);
    const bytes = fs.statSync(file).size,
      tail = frames - keys.at(-1);
    return {
      frames,
      seconds,
      bytes,
      mbMin: (bytes * 60) / seconds / 1e6,
      video,
      audio,
      keyBytes,
      peakBits,
      overhead: bytes - video - audio,
      keys,
      gap,
      tail,
      ordered,
      cut,
      packetHash: digest.digest("hex"),
      pass: !!(
        keys[0] === 0 &&
        ordered &&
        gap <= fps &&
        tail <= fps &&
        cut &&
        cut.start >= from - 1e-7 &&
        cut.end <= seconds + 1e-7
      ),
    };
  } finally {
    input.dispose();
  }
}
// 写索引后调用系统解码器核验首尾。
async function finish(dir, cfg, log, stop) {
  const file = path.join(dir, "part.mp4"),
    info = finalize(file).tracks[0];
  cp.execFileSync(helper, ["verify", file], { timeout: 15000, windowsHide: true });
  const stopMs = performance.now() - stop,
    result = await inspect(file, cfg.fps);
  result.pass &&= info.maxKeyGap <= cfg.fps && info.count === result.frames && probeAccepted(log, cfg.legacy);
  if (cfg.bt709) result.pass &&= info.bt709;
  if (cfg.nv) result.pass &&= log.includes("encoder nvenc ");
  if (cfg.icq) result.pass &&= log.includes("encoder icq " + cfg.icq);
  return {
    ...result,
    // 助手上报的是截至当前的最大积压，不能解释成瞬时延迟。
    backlogPeakMs: Array.from(log.matchAll(/^time (\d+) (\d+)/gm), ([, time, peak]) => [+time, +peak]),
    ...(cfg.raw || cfg.scene === undefined || cfg.clicks ? { verifyMs: stopMs } : { stopMs }),
    log: log.split(/\r?\n/).filter((s) => /^(encoder|codec|force|stats|warning|adapter|drain)/.test(s)),
  };
}
// 每条立即落盘，异常中断也保留已测数据。
function save(row) {
  fs.appendFileSync(
    path.join(out, "results.jsonl"),
    JSON.stringify({ ...machine, quality: "未测", missing: "未测", resources: "未测", ...row }) + "\n",
  );
  console.log(row.scene, row.w, row.profile, row.frames, row.gap, row.tail, row.pass, row.error || "");
  if (!row.pass) process.exitCode = 1;
}
// 覆盖变色、非整秒停止和恢复后重新请求关键帧。
async function tailTests() {
  for (const w of [640, 1920])
    for (const seconds of [10, 10.37]) {
      const cfg = {
        x: 0,
        y: 0,
        w,
        h: (w * 9) / 16,
        fps: 60,
        seconds,
        gains: [-1, -1, -1],
        resumeFrame: seconds === 10 ? 0 : 261,
      };
      const dir = fs.mkdtempSync(path.join(out, "tail-"));
      const log = cp.execFileSync(helper, ["test"], {
        cwd: dir,
        input: JSON.stringify(cfg) + "\n",
        encoding: "utf8",
        timeout: 30000,
        windowsHide: true,
      });
      const row = await finish(dir, cfg, log, performance.now());
      save({
        scene: "tail",
        w,
        h: cfg.h,
        fps: 60,
        profile: "default",
        ...row,
        pass: row.pass && row.frames === Math.round(seconds * 60),
      });
    }
}
// 成片必须完整解码，编号必须来自同一轮源记录，损坏时不计画质。
function checkFrames(row, data, presented, cfg) {
  const { fps, scene, raw } = cfg;
  const source = new Set(presented);
  row.bad = data.bad;
  row.decoded = data.ids.length + data.bad;
  const valid =
    row.frames > 0 &&
    !data.bad &&
    data.ids.length === row.frames &&
    data.ids.every(
      ([id, time], i) =>
        Math.abs(time - i / fps) <= 0.00002 &&
        (raw ? id === i : scene === "A" || (source.has(id) && (!i || id >= data.ids[i - 1][0]))),
    );
  row.pass &&= valid;
  if (valid && !cfg.pause && (raw || scene !== "A")) Object.assign(row, metrics(data, presented, fps));
  return valid;
}
// 统计实录成片相对源绘制编号的缺失和冻结，跳过预热与停止后的帧。
function metrics({ ids, bad, scores }, presented, fps) {
  const seen = new Set(ids.map(([id]) => id)),
    first = ids[0]?.[0],
    last = ids.at(-1)?.[0];
  const targets = presented.filter((id) => id >= first && id <= last);
  let frozen = 0,
    since = 0;
  for (let i = 1; i < ids.length; i++) {
    if (ids[i][0] !== ids[i - 1][0]) since = i;
    frozen = Math.max(frozen, (i - since) / fps);
  }
  const sorted = scores.slice().sort((a, b) => a - b);
  return {
    bad,
    sourceMissing: last - first + 1 - targets.length,
    missing: targets.length ? targets.filter((n) => !seen.has(n)).length / targets.length : "未测",
    repeat: ids.length - seen.size,
    frozen,
    drift: (last - first) / fps - (ids.at(-1)?.[1] - ids[0]?.[1]),
    quality: scores.length
      ? {
          mean: scores.reduce((a, b) => a + b, 0) / scores.length,
          p05: sorted[Math.ceil(scores.length * 0.05) - 1],
          worst: ids[scores.indexOf(sorted[0])][0],
        }
      : "未测",
  };
}
// 每秒采样整机负载与助手占用，只保留计数，不保存机器名和进程清单。
function monitor(pid, seconds) {
  const counters = [
    "\\Processor(_Total)\\% Processor Time",
    "\\Memory\\Available Bytes",
    "\\GPU Engine(*)\\Utilization Percentage",
    "\\GPU Process Memory(*)\\Dedicated Usage",
  ];
  if (pid)
    counters.push(
      "\\Process(recorder*)\\ID Process",
      "\\Process(recorder*)\\Working Set - Private",
      "\\Process(recorder*)\\% Processor Time",
    );
  const sampler = cp.spawn("typeperf.exe", [...counters, "-sc", String(Math.ceil(seconds) + 5)], {
    windowsHide: true,
    timeout: seconds * 1000 + 15000,
  });
  const rows = [];
  let names;
  sampler.on("error", () => {});
  sampler.stderr.resume();
  require("node:readline")
    .createInterface({ input: sampler.stdout })
    .on("line", (line) => {
      if (!line.startsWith('"')) return;
      const cells = line.slice(1, -1).split('","');
      if (!names) {
        names = cells;
        return;
      }
      // 性能计数器初次采样可能返回 -1，不能当成负占用。
      const values = cells.map((cell) => cell.trim() && Number(cell) >= 0 ? Number(cell) : undefined);
      const own = names.findIndex((n, i) => n.endsWith("ID Process") && values[i] === pid);
      const prefix = own > 0 ? names[own].slice(0, -10) : null;
      /** 同一物理引擎合并进程负载，不同显卡与引擎分别报告。 */
      const engines = {};
      let vram;
      names.forEach((n, i) => {
        if (values[i] === undefined) return;
        const engine = n.match(/luid_[\da-fx]+_[\da-fx]+_phys_\d+_eng_\d+_engtype_(3D|VideoEncode)/i)?.[0];
        if (engine) engines[engine] = (engines[engine] || 0) + values[i];
        if (n.includes("pid_" + pid + "_") && n.endsWith("Dedicated Usage")) vram = (vram ?? 0) + values[i];
      });
      rows.push({
        cpu: values[1],
        available: values[2],
        engines,
        vram: pid ? vram : undefined,
        privateBytes: prefix ? values[names.indexOf(prefix + "Working Set - Private")] : undefined,
        helperCpu: prefix
          ? values[names.indexOf(prefix + "% Processor Time")] / require("node:os").cpus().length
          : undefined,
      });
    });
  return () => {
    sampler.kill();
    return rows.length ? rows : "未测";
  };
}
// 只在副屏物理边界完整覆盖时录制，不采集音频、指针和键鼠。
async function capture(dir, cfg, win, display) {
  const { screen } = require("electron");
  // 预热可能持续十分钟，启动前重新核实物理区域和主屏边界。
  function covered() {
    if (win.isDestroyed() || !win.isVisible() || !win.isAlwaysOnTop() || win.isMinimized()) return false;
    const rect = screen.dipToScreenRect(win, win.getContentBounds());
    const current = screen.getDisplayMatching(win.getBounds());
    const point = screen.dipToScreenPoint(current.bounds);
    return (
      current.id === display.id &&
      current.id !== screen.getPrimaryDisplay().id &&
      current.scaleFactor === display.scaleFactor &&
      point.x === cfg.x &&
      point.y === cfg.y &&
      current.bounds.width === display.bounds.width &&
      current.bounds.height === display.bounds.height &&
      rect.x === cfg.x &&
      rect.y === cfg.y &&
      rect.width >= cfg.w &&
      rect.height >= cfg.h
    );
  }
  if (!covered()) {
    const d = screen.getDisplayMatching(win.getBounds());
    console.error(
      win.isVisible(),
      win.isAlwaysOnTop(),
      win.isMinimized(),
      d.bounds,
      display.bounds,
      d.scaleFactor,
      display.scaleFactor,
      screen.dipToScreenPoint(d.bounds),
      cfg.x,
      cfg.y,
    );
    throw Error("副屏覆盖失效");
  }
  const proc = cp.spawn(helper, ["record"], { cwd: dir, windowsHide: true, timeout: cfg.seconds * 1000 + 20000 });
  let unsafe = false;
  // 显示器或测试窗口改变时立即中止，关闭文件后丢弃这段录像。
  function abort() {
    unsafe = true;
    proc.kill();
  }
  const watched = [
    [screen, ["display-removed", "display-added", "display-metrics-changed"]],
    [win, ["move", "resize", "hide", "minimize", "closed", "always-on-top-changed"]],
    [win.webContents, ["render-process-gone", "did-start-navigation"]],
  ];
  for (const [target, events] of watched) for (const event of events) target.on(event, abort);
  let log = "",
    stop = 0,
    previous = 0,
    paused = false,
    resumed = false;
  const samples = [],
    endMonitor = monitor(proc.pid, cfg.seconds);
  proc.stderr.resume();
  proc.stdin.on("error", () => {});
  /** 由助手的已录时间驱动停录，不把编码初始化时间计入片长。 */
  function send(op) {
    proc.stdin.write(JSON.stringify({ op }) + "\n");
  }
  if (covered()) proc.stdin.write(JSON.stringify(cfg) + "\n");
  else abort();
  const timer = setInterval(() => {
    if (!covered()) return abort();
    send("heartbeat");
    const file = path.join(dir, "part.mp4"),
      bytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
    const disk = fs.statfsSync(dir);
    if (!stop && disk.bavail * disk.bsize < 536870912 + Math.max(0, bytes - previous) * 6) {
      proc.kill();
      return;
    }
    samples.push(bytes - previous);
    previous = bytes;
  }, 1000);
  const done = new Promise((resolve, reject) => {
    proc.once("close", resolve);
    proc.once("error", reject);
  });
  require("node:readline")
    .createInterface({ input: proc.stdout })
    .on("line", (line) => {
      log += line + "\n";
      const [op, ms] = line.split(" ");
      if (op !== "time" || stop) return;
      if (cfg.pause && !paused && +ms >= cfg.seconds * 430) {
        paused = true;
        send("pause");
        setTimeout(() => {
          resumed = true;
          send("resume");
        }, 500);
      }
      if (+ms >= cfg.seconds * 1000 - 1000 / cfg.fps) {
        stop = performance.now();
        send("stop");
      }
    });
  let resources;
  try {
    const code = await done;
    if (!covered()) unsafe = true;
    assert(!unsafe && code === 0 && stop && (!cfg.pause || resumed), log.slice(-250));
  } finally {
    clearInterval(timer);
    for (const [target, events] of watched) for (const event of events) target.off(event, abort);
    if (unsafe) fs.rmSync(path.join(dir, "part.mp4"), { force: true });
    resources = endMonitor();
  }
  return { log, stop, samples, resources };
}
// 按场景和档位独立保留每轮数据与范围。
function summary() {
  const groups = {};
  for (const line of fs.readFileSync(path.join(out, "results.jsonl"), "utf8").trim().split("\n")) {
    const r = JSON.parse(line),
      k = [r.scene, r.w, r.fps, r.profile].join("-");
    const g = (groups[k] ??= { sizes: [], stop: [], failed: 0 });
    if (!r.pass) g.failed++;
    else {
      g.sizes.push(r.mbMin);
      if (Number.isFinite(r.stopMs)) g.stop.push(r.stopMs);
    }
  }
  for (const g of Object.values(groups)) {
    g.sizes.sort((a, b) => a - b);
    g.stop.sort((a, b) => a - b);
    const n = g.sizes.length;
    if (n) {
      g.median = (g.sizes[Math.floor((n - 1) / 2)] + g.sizes[Math.floor(n / 2)]) / 2;
      g.range = [g.sizes[0], g.sizes.at(-1)];
    }
    if (g.stop.length) g.p95 = g.stop[Math.ceil(g.stop.length * 0.95) - 1];
  }
  for (const [key, g] of Object.entries(groups)) {
    const [scene, w, fps, profile] = key.split("-");
    const baseline = ["source", "middle"].includes(profile) ? "current" : kind === "native" ? "default" : "legacy";
    const base = groups[[scene, w, fps, baseline].join("-")];
    if (base?.median && g.median && !base.failed && !g.failed) {
      g.savings = 1 - g.median / base.median;
      g.sizeGate = g.savings >= -0.05;
    }
  }
  fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(groups, null, 2));
}
// 按已知短行计算编辑距离，保留空格与标点。
function errors(expected, actual) {
  let previous = Array.from({ length: actual.length + 1 }, (_, i) => i);
  for (const char of expected) {
    const next = [previous[0] + 1];
    for (let i = 0; i < actual.length; i++)
      next.push(Math.min(next[i] + 1, previous[i + 1] + 1, previous[i] + Number(char !== actual[i])));
    previous = next;
  }
  return previous.at(-1);
}
// 用隔离协议只读当前测试片，写入只允许落到本轮的新副本。
async function desktop(kind) {
  const { app, BrowserWindow, screen, protocol } = require("electron");
  const { mediaResponse } = require("../../dist/electron/recording/mediaResponse");
  app.setPath("userData", out);
  protocol.registerSchemesAsPrivileged([
    {
      scheme: "cfbench",
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
  ]);
  await app.whenReady();
  const offline = ["offline", "peak", "native", "hints"].includes(kind),
    live = !offline && !["exports", "review", "text"].includes(kind),
    primary = screen.getPrimaryDisplay();
  const display = live ? screen.getAllDisplays().find((d) => d.id !== primary.id) : primary;
  assert(display, "缺少副屏");
  const { bounds, scaleFactor, displayFrequency } = display,
    point = screen.dipToScreenPoint(bounds);
  const w = live ? Math.round(bounds.width * scaleFactor) : 1920,
    h = live ? Math.round(bounds.height * scaleFactor) : 1080;
  const win = new BrowserWindow({
    ...bounds,
    frame: false,
    show: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: { backgroundThrottling: false },
  });
  let video, dest, fd;
  protocol.handle("cfbench", async (req) => {
    const name = new URL(req.url).pathname;
    if (name === "/") return new Response("<body></body>", { headers: { "Content-Type": "text/html" } });
    if (name === "/video" || name === "/export") return mediaResponse(req, name === "/video" ? video : dest);
    if (req.method === "POST" && /^\/write\/\d+$/.test(name) && fd !== undefined) {
      const data = Buffer.from(await req.arrayBuffer());
      assert.equal(fs.writeSync(fd, data, 0, data.length, +name.slice(7)), data.length);
      return new Response("ok");
    }
    return new Response("", { status: 404 });
  });
  await win.loadURL("cfbench://local/");
  const page = require("esbuild").buildSync({
    entryPoints: [path.join(__dirname, "benchmark-page.js")],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "bench",
    platform: "browser",
  });
  await win.webContents.executeJavaScript(page.outputFiles[0].text + ";void 0");
  /** 传入的仅有脚本生成的样本参数。 */
  const call = (op, ...args) => win.webContents.executeJavaScript("bench." + op + "(..." + JSON.stringify(args) + ")");
  if (kind === "text") {
    const batch = process.argv[3];
    assert(/^bench-[a-z0-9]+$/i.test(batch));
    const dir = path.join(root, ".tmp/recorder", batch);
    const plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8"));
    assert(["offline", "native"].includes(plan.kind));
    const { recognize } = require("../../dist/electron/feedback/ocr");
    const rows = fs
      .readFileSync(path.join(dir, "results.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(errors("0O1l", "001l"), 1);
    for (const row of [{ profile: "source" }, ...rows.filter((r) => r.pass && /^[ABC]$/.test(r.scene))]) {
      if (row.dir) {
        assert(/^[ABC]-[a-z0-9-]+$/i.test(row.dir));
        video = path.join(dir, row.dir, "part.mp4");
      }
      const regions = [];
      for (const { col, line, expected, png } of await call("textRegions", !row.dir)) {
        const actual = await recognize(
          path.join(root, "dist/electron/desktop-capture.exe"),
          Buffer.from(png, "base64"),
        );
        regions.push({
          col,
          line,
          cer: actual ? errors(expected, actual) / expected.length : "未测",
          zero: actual.includes("0O"),
          one: actual.includes("1l"),
          punctuation: actual.includes(",.;"),
          han: actual.includes("细线"),
        });
      }
      fs.appendFileSync(
        path.join(out, "text.jsonl"),
        JSON.stringify({ batch, scene: row.scene, profile: row.profile, regions }) + "\n",
      );
      console.log(
        row.scene,
        row.profile,
        regions.map((r) => r.cer),
      );
    }
    return;
  }
  if (kind === "review") {
    const [batch, folder] = process.argv.slice(3);
    assert(/^bench-[a-z0-9]+$/i.test(batch) && /^[ABCD]-[a-z0-9]+-[a-z0-9]+$/i.test(folder));
    const [scene, profile] = folder.split("-"),
      fps = 60;
    video = path.join(root, ".tmp/recorder", batch, folder, "part.mp4");
    await call("play", { scene, w, h, fps });
    await call("stop");
    const row = await inspect(video, fps),
      data = await call("score", { scene, w, h, fps });
    fs.writeFileSync(path.join(out, "frames.json"), JSON.stringify(data));
    const record = path.join(path.dirname(video), "capture.json");
    const source = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, "utf8")) : {};
    checkFrames(row, data, source.presented || [], { scene, fps });
    const plan = path.join(path.dirname(video), "..", "plan.json");
    const original = fs.existsSync(plan)
      ? JSON.parse(fs.readFileSync(plan, "utf8")).machine
      : { helper: "未测", version: "未测", gpu: "未测", os: "未测" };
    save({ ...original, scene, profile, w, h, fps, batch, ...row });
    return;
  }
  const full = kind === "formal",
    rounds = full ? 3 : kind === "stop" ? 20 : 1;
  const seconds = durations[kind];
  assert(seconds);
  const profiles = {
    hints: ["editable", "direct"],
    exports: ["editable", "direct"],
    native: ["default", "709", "28", "30", "nv28", "nv16", "ref26", "icq23", "icq28"],
    peak: ["legacy", "p125", "p150"],
    offline: ["legacy", "default", "709", "28", "30"],
    smoke: ["default", "28", "nv16"],
    pause: ["default", "28", "nv16"],
    formal: ["legacy", "default"],
    flow: ["legacy", "default"],
    short: ["legacy", "30"],
  }[kind] ?? ["default"];
  const scenes = { hints: "C", peak: "D", short: "BCD" }[kind] ?? (full || offline ? "ABCD" : "B");
  Object.assign(machine, { scaleFactor, displayFrequency });
  for (let round = 0; round < rounds; round++)
    for (const scene of scenes)
      for (const fps of live || offline ? [60] : [15, 30, 60])
        for (const profile of round % 2 ? [...profiles].reverse() : profiles) {
          const dir = fs.mkdtempSync(path.join(out, scene + "-" + profile + "-"));
          const cfg = {
            ...point,
            w,
            h,
            fps,
            seconds,
            scene,
            raw: offline,
            paced: offline,
            ...encodingModes(fps, kind === "hints" ? "30" : profile)[0],
            ...(profile === "ref26" ? { nv: true, reference: true, bt709: true } : {}),
            intelTest: offline && profile.startsWith("icq"),
            traceFrames: live && seconds <= 60,
            legacy: profile === "legacy" || fps === 15,
            periodic: true,
            cursor: false,
            clicks: kind === "exports" || kind === "hints",
            keys: kind === "exports" || kind === "hints",
            editable: profile !== "direct",
            gains: [-1, -1, -1],
            pause: kind === "pause",
          };
          const meta = { scene, profile, w, h, fps, round, dir: path.basename(dir) };
          if (kind === "peak" && profile !== "legacy") cfg.peak = Number(profile.slice(1));
          try {
            let row;
            if (live) {
              win.setBounds(bounds);
              win.showInactive();
              const size = await call("play", cfg);
              await new Promise((r) => setTimeout(r, 900));
              const rect = screen.dipToScreenRect(win, win.getContentBounds());
              assert(
                rect.x === point.x &&
                  rect.y === point.y &&
                  rect.width >= w &&
                  rect.height >= h &&
                  size[0] >= w &&
                  size[1] >= h,
              );
              assert(
                screen.getDisplayMatching(win.getBounds()).id === display.id &&
                  display.id !== screen.getPrimaryDisplay().id,
              );
              if (full || kind === "flow") {
                const endMonitor = monitor(0, seconds);
                await new Promise((r) => setTimeout(r, seconds * 1000));
                fs.writeFileSync(path.join(dir, "idle.json"), JSON.stringify(endMonitor()));
                await call("play", cfg);
                await new Promise((r) => setTimeout(r, 900));
              }
              // 合成器送出的帧与网页绘制回调分开记录。只读取测试窗口顶部编号。
              const composited = [];
              const observe = cfg.traceFrames && scene !== "A" && process.argv.includes("--composition");
              if (observe) win.webContents.beginFrameSubscription(false, (image) => {
                if (image.getSize().width < 288) return;
                const pixels = image.crop({ x: 0, y: 0, width: 288, height: 1 }).toBitmap();
                let code = 0;
                for (let i = 0; i < 24; i++) if (pixels[(12 * i + 6) * 4] > 127) code |= 1 << i;
                if (code >>> 20 === 10) composited.push(code & 0xfffff);
              });
              const { log, stop, samples, resources } = await capture(dir, cfg, win, display);
              if (observe) win.webContents.endFrameSubscription();
              const presented = await call("stop");
              if (cfg.traceFrames) fs.writeFileSync(path.join(dir, "frames.log"), log);
              win.hide();
              row = await finish(dir, cfg, log, stop);
              video = path.join(dir, "part.mp4");
              if (kind === "stop" || seconds > 600) {
                save({
                  ...meta,
                  ...row,
                  resources: { writeBytes: samples, counters: resources },
                  pass: row.pass && Math.abs(row.seconds - seconds) < 0.35,
                });
                continue;
              }
              fs.writeFileSync(
                path.join(dir, "capture.json"),
                JSON.stringify({ presented, ...row, resources, samples }),
              );
              const data = await call("score", cfg);
              if (cfg.traceFrames && data.ids.length) {
                const first = data.ids[0][0], last = data.ids.at(-1)[0];
                const drawn = presented.filter((id) => id >= first && id <= last);
                const shown = new Set(composited.filter((id) => id >= first && id <= last));
                const recorded = new Set(data.ids.map(([id]) => id));
                const timeline = log.split("\n").filter((s) => s.startsWith("frame ")).map((s, i) => {
                  const [, frame, arrival, source, due, begin, end] = s.split(" ").map(Number);
                  return { frame, id: data.ids[i]?.[0], arrival, source, due, begin, end };
                });
                assert.equal(timeline.length, row.frames);
                row.delivery = {
                  drawn: drawn.length, sampled: observe ? shown.size : undefined,
                  missingFromSample: observe ? [...shown].filter((id) => !recorded.has(id)).length : undefined,
                  reused: timeline.filter((f, i) => i && f.arrival === timeline[i - 1].arrival).length,
                  maxEncodeMs: Math.max(...timeline.map((f) => f.end - f.begin)) / 10000,
                };
                fs.writeFileSync(path.join(dir, "timeline.json"), JSON.stringify({ composited, timeline }));
              }
              fs.writeFileSync(path.join(dir, "frames.json"), JSON.stringify({ presented, ...data }));
              if (checkFrames(row, data, presented, cfg) && cfg.pause) {
                // 半秒暂停时源继续运动，成片应在暂停位置跨过约三十个源编号。
                const jump = data.ids.findIndex(
                  ([id, t], i) =>
                    i && Math.abs(t - seconds * 0.43) < 0.35 && Math.abs((id - data.ids[i - 1][0]) / fps - 0.5) < 0.15,
                );
                assert(jump > 0, "暂停没有从成片中去掉半秒源画面");
                row.pauseAt = data.ids[jump][1];
                const movie = new Input({ formats: [MP4], source: new FilePathSource(video) });
                try {
                  const before = row.pauseAt - 1.2,
                    after = row.pauseAt + 1.2;
                  row.acrossPause = await safeCut(movie, before, after);
                  assert(row.acrossPause?.start < row.pauseAt && row.acrossPause.end > row.pauseAt);
                  assert(
                    row.acrossPause && row.acrossPause.start >= before - 1e-7 && row.acrossPause.end <= after + 1e-7,
                  );
                } finally {
                  movie.dispose();
                }
              }
              if (kind === "flow") row.pass &&= row.missing <= 0.005 && row.frozen <= 0.1;
              row.resources = { writeBytes: samples, counters: resources };
              row.pass &&= !data.bad && Math.abs(row.seconds - seconds) < 0.35;
            } else {
              if (offline) {
                const raw = path.join(out, scene + ".bgra");
                if (profile === profiles[0]) {
                  const disk = fs.statfsSync(out);
                  assert(disk.bavail * disk.bsize > w * h * 4 * fps * seconds + 536870912, "space");
                  fd = fs.openSync(raw, "wx");
                  try {
                    await call("generate", cfg);
                  } finally {
                    fs.closeSync(fd);
                    fd = undefined;
                  }
                }
                assert.equal(fs.statSync(raw).size, w * h * 4 * fps * seconds);
                fs.linkSync(raw, path.join(dir, "source.bgra"));
              }
              const log = cp.execFileSync(helper, ["test"], {
                cwd: dir,
                input: JSON.stringify(cfg) + "\n",
                timeout: 30000,
                encoding: "utf8",
                windowsHide: true,
              });
              row = await finish(dir, cfg, log, performance.now());
              video = path.join(dir, "part.mp4");
              if (offline) {
                const data = await call("score", cfg);
                fs.writeFileSync(path.join(dir, "frames.json"), JSON.stringify(data));
                checkFrames(
                  row,
                  data,
                  Array.from({ length: fps * seconds }, (_, i) => i),
                  cfg,
                );
                row.pass &&= row.frames === fps * seconds;
                fs.unlinkSync(path.join(dir, "source.bgra"));
                if (profile === profiles.at(-1)) fs.unlinkSync(path.join(out, scene + ".bgra"));
              }
            }
            save({ ...meta, ...row });
            if (profile === "editable")
              for (const mode of ["current", "middle", "source", "trim"]) {
                dest = path.join(dir, mode + ".mp4");
                fd = fs.openSync(dest, "wx");
                const start = performance.now();
                let scores;
                try {
                  scores = await call("copy", mode, row.seconds);
                } finally {
                  fs.closeSync(fd);
                  fd = undefined;
                }
                const elapsed = performance.now() - start;
                const result = await inspect(dest, fps);
                if (mode === "trim") assert.equal(result.packetHash, row.packetHash);
                cp.execFileSync(helper, ["verify", dest], { timeout: 15000, windowsHide: true });
                if (scores) {
                  assert.equal(scores.length, row.frames);
                  fs.writeFileSync(path.join(dir, mode + ".json"), JSON.stringify(scores));
                  result.quality = {
                    mean: scores.reduce((a, b) => a + b, 0) / scores.length,
                    p05: scores.sort((a, b) => a - b)[Math.ceil(scores.length * 0.05) - 1],
                  };
                }
                save({
                  ...meta,
                  profile: mode,
                  ...result,
                  analysisMs: elapsed,
                  pass: result.pass && result.frames === row.frames,
                });
              }
          } catch (e) {
            win.hide();
            save({ ...meta, error: e.code || e.name, pass: false });
            throw e;
          }
        }
}
console.log(path.basename(out));
const kind = process.argv[2];
if (kind && !process.versions.electron) throw Error("副屏和导出基准需要 Electron");
const durations = {
  hints: 5,
  native: 5,
  offline: 5,
  peak: 4,
  smoke: 3,
  short: 20,
  formal: 60,
  flow: 600,
  exports: 4,
  pause: 10.37,
  stop: 60,
  halfHour: 1800,
  twoHours: 7200,
  eightHours: 28800,
};
assert(!kind || ["review", "text"].includes(kind) || Object.hasOwn(durations, kind), "未知基准模式");
fs.writeFileSync(
  path.join(out, "plan.json"),
  JSON.stringify(
    {
      machine,
      kind: kind || "tail",
      seconds: durations[kind],
      reference: "legacy / current",
      scope: "pass 仅表示本项功能核验，画质与发布另判",
      targets: {
        cerIncrease: 0.005,
        p05Drop: 0.01,
        savings: 0.2,
        maxGrowth: 0.05,
        missing: 0.005,
        frozen: 0.1,
        stopP95Ms: 2000,
      },
    },
    null,
    2,
  ),
);
const timeout =
  kind === "flow" ? 3300 : kind === "formal" ? 5400 : kind === "stop" ? 1800 : (durations[kind] || 0) + 480;
const watchdog = setTimeout(() => {
  console.error("timeout");
  process.exit(2);
}, timeout * 1000);
(kind ? desktop(kind) : tailTests())
  .then(() => {
    if (kind !== "text") summary();
  })
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    clearTimeout(watchdog);
    if (process.versions.electron) require("electron").app.exit(process.exitCode || 0);
  });
