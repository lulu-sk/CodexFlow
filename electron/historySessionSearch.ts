// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import path from "node:path";
import type { ProviderId } from "./history";

export type SessionSearchStatus = "ready" | "indexing" | "unavailable" | "partial" | "lowDisk";
export type SessionSearchSource = { providerId: ProviderId; filePath: string; revision?: string };
export type SessionSearchProgress = { processed: number; total: number };
export type SessionBodySearchResult = { positions: number[]; status: SessionSearchStatus; progress?: SessionSearchProgress };
export type SessionSearchTask = { dbPath: string; query: string; sources?: SessionSearchSource[]; catalogue?: string[] };

type Request = {
  dbPath: string;
  query: string;
  sources: SessionSearchSource[];
  catalogue?: ReadonlyArray<{ filePath: string }>;
  resolve: (result: SessionBodySearchResult) => void;
};

let worker: ChildProcess | undefined;
let exiting: Promise<void> | undefined;
let active: Request | undefined;
let queued: Request | undefined;
let timer: NodeJS.Timeout | undefined;
let workerDbPath = "";
let lastScope: SessionSearchSource[] | undefined;
let lastCatalogue: Request["catalogue"];

/** 中止请求并等待子进程退出，调用方此后才可移除数据库文件。 */
export async function stopHistoryBodySearch(): Promise<void> {
  closeWorker(!active);
  await exiting;
}

/** 退出后重新按需启动，意外中断的会话由 SQLite 回滚。 */
function closeWorker(graceful = false): void {
  clearTimeout(timer);
  const child = worker;
  worker = undefined;
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    exiting = new Promise<void>((resolve) => {
      child.once("exit", () => {
        exiting = undefined;
        resolve();
        dispatch();
      });
    });
    if (graceful && child.connected) child.disconnect();
    else child.kill();
  }
  active?.resolve({ positions: [], status: "unavailable" });
  queued?.resolve({ positions: [], status: "unavailable" });
  active = queued = undefined;
  lastScope = lastCatalogue = undefined;
}

/** 打开隔离原生 SQLite 的后台进程，几秒无请求后释放全部内存。 */
function startWorker(dbPath: string): ChildProcess {
  const options: ForkOptions & { windowsHide: boolean } = {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CODEXFLOW_HISTORY_USER_DATA: path.dirname(dbPath) },
    execArgv: ["--max-old-space-size=256"],
    stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
  };
  const child = fork(path.join(__dirname, "history-session-search-worker.cjs"), [], options);
  worker = child;
  workerDbPath = dbPath;
  /** 后台故障只结束正文请求，由下次搜索重试。 */
  const onExit = () => { if (worker === child) closeWorker(); };
  child.once("error", onExit);
  child.once("exit", onExit);
  child.on("message", (result: SessionBodySearchResult) => {
    if (worker !== child || !active) return;
    clearTimeout(timer);
    const request = active;
    active = undefined;
    if (result.status === "unavailable" || result.status === "lowDisk") lastScope = lastCatalogue = undefined;
    request.resolve(result);
    if (queued) dispatch();
    else timer = setTimeout(() => closeWorker(true), 5000).unref();
  });
  return child;
}

/** 同一时间只派发一批，输入再快也最多留一条新查询。 */
function dispatch(): void {
  if (active || exiting || !queued) return;
  clearTimeout(timer);
  const request = active = queued;
  queued = undefined;
  try {
    const child = worker ?? startWorker(request.dbPath);
    const sameScope = lastScope?.length === request.sources.length && request.sources.every((source, index) => {
      const previous = lastScope![index];
      return source.providerId === previous.providerId && source.filePath === previous.filePath && source.revision === previous.revision;
    });
    const task: SessionSearchTask = { dbPath: request.dbPath, query: request.query, sources: sameScope ? undefined : request.sources };
    if (request.catalogue && request.catalogue !== lastCatalogue)
      task.catalogue = request.catalogue.map(({ filePath }) => filePath);
    lastCatalogue = request.catalogue;
    lastScope = request.sources;
    timer = setTimeout(() => closeWorker(), 12000).unref();
    child.send(task, (error) => { if (error && worker === child) closeWorker(); });
  } catch { closeWorker(); }
}

/** 只在界面请求正文时运行，保留当前档案内可复用的增量索引。 */
export async function searchHistoryBodies(
  dbPath: string, query: string, sources: SessionSearchSource[], catalogue?: Request["catalogue"],
): Promise<SessionBodySearchResult> {
  if (worker && workerDbPath !== dbPath) closeWorker();
  return new Promise((resolve) => {
    queued?.resolve({ positions: [], status: "partial" });
    queued = { dbPath, query, sources, catalogue, resolve };
    dispatch();
  });
}
