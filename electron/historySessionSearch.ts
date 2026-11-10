// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import path from "node:path";

export type SessionSearchStatus = "ready" | "unavailable" | "partial";
export type SessionSearchSource = { providerId: string; filePath: string };
export type SessionBodySearchResult = { positions: number[]; status: SessionSearchStatus };

let cancelActiveRead: (() => void) | undefined;
let workerExited: Promise<void> | undefined;
let requestId = 0;

/** 仅在请求正文时打开外部索引；隔离原生驱动崩溃，新查询等待旧进程退出。 */
export async function searchCcSwitchHistoryBodies(dbPath: string, query: string, sources: SessionSearchSource[]): Promise<SessionBodySearchResult> {
  const id = ++requestId;
  cancelActiveRead?.();
  if (workerExited) {
    let timer: NodeJS.Timeout | undefined;
    const stopped = await Promise.race([
      workerExited.then(() => true),
      new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 500); }),
    ]);
    clearTimeout(timer);
    if (!stopped) return { positions: [], status: "partial" };
  }
  if (id !== requestId) return { positions: [], status: "partial" };
  let worker: ChildProcess;
  try {
    const options: ForkOptions & { windowsHide: boolean } = {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
    };
    worker = fork(path.join(__dirname, "historySessionSearchWorker.js"), [], options);
  } catch {
    return { positions: [], status: "unavailable" };
  }
  const exited = new Promise<void>((resolve) => worker.once("close", () => resolve()));
  return new Promise((resolve) => {
    let done = false;
    const timeout = setTimeout(() => cancel(), 4000);
    /** 新查询取代旧查询，旧查询仍正常结束并返回状态。 */
    const cancel = () => finish({ positions: [], status: "partial" }, true);
    /** 释放本次查询使用的进程和数据库页。 */
    function finish(result: SessionBodySearchResult, terminate = false) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      cancelActiveRead = undefined;
      workerExited = exited;
      void exited.then(() => { if (workerExited === exited) workerExited = undefined; });
      if (terminate) worker.kill();
      resolve(result);
    }
    cancelActiveRead = cancel;
    worker.once("message", (result: SessionBodySearchResult) => finish(result));
    worker.once("error", () => finish({ positions: [], status: "unavailable" }, true));
    worker.once("exit", () => finish({ positions: [], status: "unavailable" }));
    worker.send({ dbPath, query, sources }, (error) => {
      if (error) finish({ positions: [], status: "unavailable" }, true);
    });
  });
}
