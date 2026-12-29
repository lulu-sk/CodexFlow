// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { fork, type ChildProcess, type ForkOptions } from "node:child_process";
import path from "node:path";
import type { ProviderId } from "./history";

export type SessionSearchStatus = "ready" | "indexing" | "unavailable" | "partial" | "lowDisk";
export type SessionSearchSource = { providerId: ProviderId; filePath: string; revision?: string; offline?: boolean };
export type SessionSearchProgress = { processed: number; total: number; upgrading?: boolean; initial?: boolean };
export type SessionBodySearchResult = { positions: number[]; status: SessionSearchStatus; progress?: SessionSearchProgress; stale?: number[]; snippets?: Record<number, string> };
// 界面传原始短语，联动查询按词匹配，部分词已命中摘要的会话只需补查其余词。
export type SessionSearchTask = { dbPath: string; query: string | { terms: string[]; missing: Record<number, string[]> }; sources?: SessionSearchSource[] };
export type SessionIndexTask = { dbPath: string; sources: SessionSearchSource[]; catalogue?: string[] };
export type SessionIndexBatch = {
  processed: number; written: number; failed: number[]; inherited: { index: number; parents: string[] }[]; lowDisk?: boolean;
};

type Request = {
  dbPath: string;
  query: SessionSearchTask["query"];
  sources: SessionSearchSource[];
  resolve: (result: SessionBodySearchResult) => void;
};

let worker: ChildProcess | undefined;
let exiting: Promise<void> | undefined;
let active: Request | undefined;
let queued: Request | undefined;
let timer: NodeJS.Timeout | undefined;
let workerDbPath = "";
let lastScope: SessionSearchSource[] | undefined;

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
  lastScope = undefined;
}

/** 读写各用独立进程，长时间解析、事务和网络文件等待不会挡住查询。 */
export function forkHistoryWorker(dbPath: string): ChildProcess {
  const options: ForkOptions & { windowsHide: boolean } = {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", CODEXFLOW_HISTORY_USER_DATA: path.dirname(dbPath) },
    execArgv: ["--max-old-space-size=256"],
    stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
  };
  return fork(path.join(__dirname, "history-session-search-worker.cjs"), [], options);
}

/** 同一档案的查询复用只读连接，空闲时释放。 */
function startWorker(dbPath: string): ChildProcess {
  const child = forkHistoryWorker(dbPath);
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
    if (result.status === "unavailable" || result.status === "lowDisk" || (result.status === "indexing" && !result.progress)) lastScope = undefined;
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
      return source.providerId === previous.providerId && source.filePath === previous.filePath
        && source.revision === previous.revision && source.offline === previous.offline;
    });
    const task: SessionSearchTask = { dbPath: request.dbPath, query: request.query, sources: sameScope ? undefined : request.sources };
    lastScope = request.sources;
    timer = setTimeout(() => closeWorker(), 12000).unref();
    child.send(task, (error) => { if (error && worker === child) closeWorker(); });
  } catch { closeWorker(); }
}

/** 只查已经提交的正文，不等待写入进程。 */
export async function searchHistoryBodies(
  dbPath: string, query: SessionSearchTask["query"], sources: SessionSearchSource[],
): Promise<SessionBodySearchResult> {
  if (worker && workerDbPath !== dbPath) closeWorker();
  return new Promise((resolve) => {
    queued?.resolve({ positions: [], status: "partial" });
    queued = { dbPath, query, sources, resolve };
    dispatch();
  });
}
