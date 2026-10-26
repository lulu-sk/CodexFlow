// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");
const { performance } = require("node:perf_hooks");

/** 在真实独立进程中测量新索引，输出只有耗时、规模和内存，不输出会话正文。 */
async function benchmarkHistoryDetail() {
  const source = process.argv[2];
  if (!source || !fs.statSync(source).isFile()) throw new Error("请传入存在的历史文件路径");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-history-benchmark-"));
  const child = fork(path.resolve("dist/electron/history-detail-worker.cjs"), [], { serialization: "advanced", execArgv: ["--max-old-space-size=512"], env: { ...process.env, CODEXFLOW_HISTORY_USER_DATA: directory }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  const pending = new Map();
  let serial = 0;
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  child.on("message", (reply) => {
    const waiter = pending.get(reply.id);
    if (!waiter) return;
    pending.delete(reply.id); clearTimeout(waiter.timer);
    reply.ok ? waiter.resolve(reply.value) : waiter.reject(new Error(reply.error));
  });
  child.on("exit", (code) => { for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error(`服务退出 ${code}`)); } pending.clear(); });
  /** 逐项发送同一个生产服务入口，单项设定明确超时。 */
  const call = (command, args = {}) => new Promise((resolve, reject) => {
    const id = String(++serial);
    const timer = setTimeout(() => { reject(new Error(`服务超时 ${command}`)); child.kill(); }, 120000);
    pending.set(id, { resolve, reject, timer }); child.send({ id, command, args });
  });
  /** 为结果保留毫秒级测量，不把尾读速度当作完整页面速度。 */
  const measure = async (name, action) => {
    const start = performance.now(); const value = await action();
    console.log(JSON.stringify({ name, ms: +(performance.now() - start).toFixed(2) })); return value;
  };
  try {
    const token = "benchmark-capability";
    const snapshot = await measure("cold-index", () => call("open", { source, directory: path.join(directory, "index"), token }));
    const query = await measure("global-query", () => call("query", { token, query: { filter: snapshot.types, search: "", mode: "message" } }));
    const last = query.views.at(-1);
    const page = await measure("last-body-page", () => call("page", { token, queryId: query.queryId, indices: last ? [last.originalIndex] : [] }));
    console.log(JSON.stringify({ sourceBytes: fs.statSync(source).size, messages: snapshot.messageCount, skipped: snapshot.skippedLines, visibleRows: query.views.length, pageBytes: Buffer.byteLength(JSON.stringify(page)), diagnostics: await call("diagnostics") }));
    await call("close", { token });
    await measure("hot-index", () => call("open", { source, directory: path.join(directory, "index"), token }));
    await measure("global-search", () => call("query", { token, query: { filter: snapshot.types, search: "codex", mode: "message" } }));
    console.log(JSON.stringify({ finalDiagnostics: await call("diagnostics") }));
  } finally {
    if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => { child.once("exit", resolve); child.kill(); });
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
benchmarkHistoryDetail().catch((error) => { console.error(error.message); process.exitCode = 1; });
