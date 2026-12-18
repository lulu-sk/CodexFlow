// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { ChildProcess } from "node:child_process";
import { forkHistoryWorker, type SessionBodySearchResult, type SessionIndexBatch, type SessionIndexTask, type SessionSearchSource } from "./historySessionSearch";
import { isWslSharePath } from "./wslAccessPolicy";

/** 大文件单独分批，避免一条慢记录占用普通会话的时间片。 */
function isLarge(source: SessionSearchSource): boolean {
  return Number(source.revision?.split(":")[1]) >= 32 * 1024 * 1024;
}

/** 一个档案只保留一个写入队列。任务按路径去重，运行中更新的版本留到下一批。 */
export class HistoryBodyIndexer {
  private known = new Map<string, SessionSearchSource>();
  private pending = new Set<string>();
  private readonly inherited = new Map<string, string[]>();
  private readonly failed = new Set<string>();
  private readonly retry = new Set<string>();
  private preferred = new Set<string>();
  private reorder = false;
  private catalogue?: string[];
  private complete = false;
  private lowDisk = false;
  private crashes = 0;
  private stopped = false;
  private worker?: ChildProcess;
  private exiting?: Promise<void>;
  private timer?: NodeJS.Timeout;
  private retryTimer?: NodeJS.Timeout;
  private active?: SessionIndexTask;
  private lastNotify = 0;

  /** 只由主进程提供可信的档案路径和共享目录访问策略。 */
  constructor(private readonly dbPath: string, private readonly notify: () => void,
    private readonly accessible: (provider: SessionSearchSource["providerId"], path: string) => boolean) {}

  /** 摘要批量变动后只补新增、换版、重新上线的会话；扫描完成前不清理旧记录。 */
  update(sources: SessionSearchSource[], complete: boolean): void {
    if (this.stopped) return;
    const next = new Map<string, SessionSearchSource>();
    let pathsChanged = this.known.size !== sources.length;
    let changed = false;
    for (const source of sources) {
      const path = source.filePath;
      const old = this.known.get(path);
      if (!old) pathsChanged = true;
      if (old && old.providerId === source.providerId && old.revision === source.revision && old.offline === source.offline) {
        next.set(path, old);
        continue;
      }
      changed = true;
      next.set(path, source);
      this.failed.delete(path);
      this.retry.delete(path);
      if (!source.offline) this.pending.add(path);
      else this.pending.delete(path);
    }
    if (pathsChanged) {
      for (const path of this.known.keys()) {
        if (next.has(path)) continue;
        this.pending.delete(path);
        this.failed.delete(path);
        this.retry.delete(path);
        this.inherited.delete(path);
      }
    }
    if (changed || pathsChanged) {
      for (const [path, parents] of this.inherited) {
        const source = next.get(path);
        if (!source || source.offline || !parents.some((parent) => this.known.get(parent) !== next.get(parent))) continue;
        next.set(path, { ...source });
        this.pending.add(path);
      }
      this.reorder = true;
    }
    this.known = next;
    if (!complete) this.catalogue = undefined;
    else if (!this.complete || pathsChanged) this.catalogue = [...next.keys()];
    this.complete = complete;
    this.schedule();
  }

  /** 优先处理当前项目，命中核验发现的过期文件可绕过摘要版本相同的情况。 */
  reconcile(sources: SessionSearchSource[], result: SessionBodySearchResult): void {
    if (this.stopped) return;
    const scope = sources.length < this.known.size ? sources : [];
    if (scope.length !== this.preferred.size || !scope.every((s) => this.preferred.has(s.filePath))) {
      this.preferred = new Set(scope.map((s) => s.filePath));
      this.reorder = true;
    }
    for (const position of result.stale ?? []) {
      const path = sources[position].filePath;
      if (this.known.has(path) && !this.failed.has(path)) {
        this.pending.add(path);
        this.reorder = true;
      }
    }
    this.schedule();
    if (result.status !== "indexing") return;
    if (this.lowDisk) result.status = "lowDisk";
    else if (this.crashes >= 3 || (!this.active && !this.pending.size && !this.retry.size)) result.status = "partial";
  }

  /** 小文件和本地来源优先，共享目录单独派发，超时只影响当前来源。 */
  private takeBatch(): SessionSearchSource[] {
    if (this.reorder) {
      const groups: string[][] = [[], [], [], []];
      for (const [path, source] of this.known) {
        if (!this.pending.has(path)) continue;
        const group = isWslSharePath(path) ? 3 : isLarge(source) ? 2 : this.preferred.has(path) ? 0 : 1;
        groups[group].push(path);
      }
      this.pending = new Set(groups.flat());
      this.reorder = false;
    }
    const local: SessionSearchSource[] = [];
    for (const path of this.pending) {
      const source = this.known.get(path)!;
      const remote = isWslSharePath(path);
      if (remote || isLarge(source)) {
        if (local.length) break;
        if (remote && !this.accessible(source.providerId, path)) {
          this.pending.delete(path);
          source.offline = true;
          continue;
        }
        return [source];
      }
      local.push(source);
      if (local.length === 256) break;
    }
    return local;
  }

  /** 每批让出时间，磁盘空间不足时暂停并延后探测。 */
  private schedule(): void {
    if (this.stopped || this.active || this.timer || (!this.pending.size && !this.catalogue)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.dispatch();
    }, this.lowDisk || this.crashes >= 3 ? 60_000 : 40).unref();
  }

  /** 工作进程退出后才可重开连接，避免清缓存时仍占用数据库。 */
  private close(force: boolean): void {
    const child = this.worker;
    this.worker = undefined;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    this.exiting = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    if (!force && child.connected) child.disconnect();
    else child.kill();
  }

  /** 没有前台查询时也持续推进，异常退出时按失败任务处理。 */
  private async dispatch(): Promise<void> {
    await this.exiting;
    if (this.stopped || this.active) return;
    const sources = this.takeBatch();
    if (!sources.length && !this.catalogue) {
      this.close(false);
      this.notify();
      return;
    }
    const task = this.active = { dbPath: this.dbPath, sources, catalogue: this.catalogue };
    this.catalogue = undefined;
    try {
      if (!this.worker) {
        const child = this.worker = forkHistoryWorker(this.dbPath);
        /** 忽略关闭后才到达的旧进程事件。 */
        const failed = () => {
          if (this.worker !== child) return;
          if (this.active) this.finish();
          else this.close(true);
        };
        child.once("exit", failed);
        child.on("error", failed);
        child.on("message", (batch: SessionIndexBatch | SessionBodySearchResult) => {
          if (this.worker === child) this.finish(batch);
        });
      }
      this.timer = setTimeout(() => this.finish(), 30_000).unref();
      this.worker.send(task, (error) => { if (error && this.active === task) this.finish(); });
    } catch { this.finish(); }
  }

  /** 已提交的来源不再入队，失败项在队尾限次重试，避免坏文件反复卡住队首。 */
  private finish(batch?: SessionIndexBatch | SessionBodySearchResult): void {
    const task = this.active;
    if (!task) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.active = undefined;
    const crashed = !batch || "status" in batch;
    this.lowDisk = crashed ? batch?.status === "lowDisk" : !!batch.lowDisk;
    this.crashes = crashed && !this.lowDisk ? this.crashes + 1 : 0;
    if ((crashed || this.lowDisk) && this.complete) this.catalogue ??= task.catalogue;
    const processed = crashed ? (this.lowDisk ? 0 : 1) : batch.processed;
    for (const [index, source] of task.sources.entries()) {
      if (index >= processed) break;
      const path = source.filePath;
      if (this.known.get(path) !== source) continue;
      this.pending.delete(path);
      if (crashed || batch.failed.includes(index)) {
        if (!this.failed.has(path)) this.retry.add(path);
        this.failed.add(path);
      } else {
        this.failed.delete(path);
        this.retry.delete(path);
        this.inherited.delete(path);
      }
    }
    if (!crashed) {
      for (const { index, parents } of batch.inherited) {
        const source = task.sources[index];
        if (this.known.get(source.filePath) === source) this.inherited.set(source.filePath, parents);
      }
    }
    if (this.retry.size && !this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        for (const path of this.retry) this.pending.add(path);
        this.reorder = true;
        this.retry.clear();
        this.schedule();
      }, 5000).unref();
    }
    const idle = !this.pending.size && !this.catalogue;
    if (idle || crashed || this.lowDisk) this.close(crashed);
    if (idle || this.lowDisk || this.crashes === 3 || (!crashed && batch.written && Date.now() - this.lastNotify >= 1000)) {
      this.lastNotify = Date.now();
      this.notify();
    }
    this.schedule();
  }

  /** 关闭开关或清缓存时同步取消所有尚未启动的工作。 */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    this.close(!!this.active);
    this.active = undefined;
    await this.exiting;
  }
}
