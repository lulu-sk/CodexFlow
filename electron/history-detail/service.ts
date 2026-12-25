// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { app, utilityProcess, protocol, dialog, session } from "electron";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DETAIL_INDEX_BYTES, DETAIL_LARGE_INDEX_BYTES, type DetailProvider, type DetailSnapshot, type DetailQuery, type DetailView, type DetailCacheInfo, type DetailCacheClear } from "./contracts";
import { HistoryDemandQueue } from "./demand-queue";
import { HistoryDiskCache } from "./disk-cache";
import { copyHistoryFile } from "./clipboard";
import { normalizeImageSourceToFilePath } from "../images";
import { uncToWsl } from "../wsl";
import { cacheHash, ensureCacheRoot, historyCacheRoot, readCacheValue, writeCacheValue } from "./cache-layout";
import { HistoryCacheMigration } from "./cache-migration";
import { openCodexHistoryStream } from "../codexRollout";
import { normalizeClaudeHistoryRecord } from "../agentSessions/claude/user-context";

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; abort?: () => void };
type Handle = { token: string; owner: number; source: string; directory: string; snapshot: DetailSnapshot; release: () => void; outputs: number };
const INDEX_FILES = ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm", "index.sqlite-journal"];
const HISTORY_IMAGE_REQUEST_HEADER = "x-codexflow-history-request-id";

/** 旧版和新版共用来源版本标识，便于按需接手迁移。 */
function sourceVersion(key: string, stat: fs.Stats): string {
  if (!stat.isFile()) throw new Error("历史来源不是普通文件");
  return cacheHash(`${key}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`);
}

/** 隔离服务进程并关联每个请求；超时、退出和取消都有明确的失败结果。 */
export class HistoryProcess {
  private child?: Electron.UtilityProcess;
  private pending = new Map<string, Pending>();
  private serial = 0;
  private stopping?: Promise<void>;
  private stopReason?: string;
  /** 保存进程用途，图片和正文使用不同的操作系统进程。 */
  constructor(private name: string, private onExit: () => void = () => {}) {}
  /** 惰性启动服务，不在打开窗口之前预加载大文件或图片库。 */
  private start(): Electron.UtilityProcess {
    if (this.child) return this.child;
    const child = utilityProcess.fork(path.join(__dirname, "../history-detail-worker.cjs"), [], {
      serviceName: this.name, execArgv: ["--max-old-space-size=512"],
      env: { ...process.env, CODEXFLOW_HISTORY_USER_DATA: app.getPath("userData"), CODEXFLOW_HISTORY_APP_PATH: app.getAppPath() },
    });
    this.child = child;
    child.on("message", (message: any) => {
      if (this.stopping) return;
      const request = this.pending.get(message?.id);
      if (!request) return;
      this.pending.delete(message.id);
      clearTimeout(request.timer);
      request.abort?.();
      if (message.ok) request.resolve(message.value);
      else request.reject(Object.assign(new Error(String(message.error || "历史服务读取失败")), { code: message.code }));
    });
    child.on("exit", () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.rejectAll(this.stopReason || "历史服务进程已退出，请重试");
      this.onExit();
    });
    return child;
  }
  /** 取消后立即结束等待，但直到后台确认结束前仍计入队列并保留超时保护。 */
  call(command: string, args: any, signal?: AbortSignal, timeoutMs = 60000, waitForCompletionOnCancel = false): Promise<any> {
    if (signal?.aborted) return Promise.reject(new Error("历史请求已取消"));
    if (this.stopping) return this.stopping.then(() => this.call(command, args, signal, timeoutMs, waitForCompletionOnCancel));
    if (this.pending.size >= 64) return Promise.reject(new Error("历史请求队列已满，请稍后重试"));
    const child = this.start();
    const id = `${++this.serial}`;
    return new Promise((resolve, reject) => {
      let cancelled = false;
      /** 通知后台停止；未确认完成的任务不能提前释放队列额度。 */
      const cancel = () => {
        const request = this.pending.get(id);
        if (!request || cancelled) return;
        cancelled = true;
        signal?.removeEventListener("abort", cancel);
        try { child.postMessage({ command: "cancel", args: { requestId: id, token: args.token } }); } catch {}
        if (!waitForCompletionOnCancel) reject(new Error("历史请求已取消"));
      };
      const timer = setTimeout(() => {
        this.stop("历史服务处理超时，请重试");
      }, timeoutMs);
      this.pending.set(id, { resolve: (value) => cancelled ? reject(new Error("历史请求已取消")) : resolve(value), reject, timer, abort: () => signal?.removeEventListener("abort", cancel) });
      signal?.addEventListener("abort", cancel, { once: true });
      try { child.postMessage({ id, command, args }); }
      catch (error) { this.stop("历史服务通信失败，请重试"); }
    });
  }
  /** 将进程退出或超时传给全部调用者，并清理计时器。 */
  private rejectAll(message: string): void {
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.abort?.(); request.reject(new Error(message)); }
    this.pending.clear();
  }
  /** 停止服务，避免应用退出或异常后残留后台任务。 */
  stop(message = "历史服务已停止"): Promise<void> | undefined {
    const child = this.child;
    if (!child || this.stopping) return this.stopping;
    this.stopReason = message;
    this.stopping = new Promise<void>((resolve) => { child.once("exit", () => resolve()); }).finally(() => { this.stopping = undefined; this.stopReason = undefined; });
    child.kill();
    return this.stopping;
  }

  /** 空闲的维护或建库进程可以退出，已有请求优先完成。 */
  stopIfIdle(): void { if (!this.pending.size) void this.stop(); }
}

/** 管理当前配置档案的详情能力、请求归属、派生缓存和图片协议。 */
export class HistoryDetailService {
  private reader = new HistoryProcess("CodexFlow history", () => {
    for (const handle of this.handles.values()) handle.release();
    this.handles.clear(); this.imageJobs.cancelPrefix("");
  });
  private writer = new HistoryProcess("CodexFlow history index");
  private maintenance = new HistoryProcess("CodexFlow history cache");
  private imageWorker = new HistoryProcess("CodexFlow history images");
  private handles = new Map<string, Handle>();
  private jobs = new Map<string, AbortController>();
  private imageJobs = new HistoryDemandQueue<any>();
  private builds = new HistoryDemandQueue<void>(1, 24, "历史建库");
  private disk: HistoryDiskCache;
  private migration?: HistoryCacheMigration;
  private timer?: ReturnType<typeof setTimeout>;
  private writerIdle?: ReturnType<typeof setTimeout>;
  private collecting = false;
  private stopped = false;

  /** 配置单实例锁由主进程持有，只有锁的持有者可移动或删除旧文件。 */
  constructor(options: { explicit?: boolean; allowMigration?: boolean; changed?: () => void } = {}) {
    const userData = app.getPath("userData");
    let actual = path.resolve(userData);
    try { actual = fs.realpathSync.native(actual, { encoding: "utf8" }); } catch {}
    const changed = options.changed ?? (() => {});
    this.disk = new HistoryDiskCache(historyCacheRoot(actual, options.explicit ?? true), path.join(actual, "history-detail-v1"), changed);
    if (options.allowMigration) this.migration = new HistoryCacheMigration(this.disk, (directory, normalize, verifySource) => this.maintenance.call("inspect", { directory, normalize, verifySource }), changed);
    this.registerProtocol();
    this.scheduleCollection(3000);
  }

  /** 启动后空闲回收，同时定期重试被占用或无法删除的缓存。 */
  private scheduleCollection(delay: number): void {
    this.timer = setTimeout(() => {
      if (this.stopped || this.collecting) return;
      this.collecting = true;
      void (async () => {
        await this.migration?.run().catch(() => {});
        if (!this.stopped) await this.disk.collect((directory) => this.maintenance.call("inspect", { directory }), () => this.stopped);
      })().catch(() => {}).finally(() => {
        this.collecting = false;
        this.maintenance.stopIfIdle();
        if (!this.stopped) this.scheduleCollection(5 * 60 * 1000);
      });
    }, delay);
    this.timer.unref();
  }

  /** 设置只访问服务自行确定的缓存根。 */
  cacheInfo(): Promise<DetailCacheInfo> { return this.disk.info(); }

  /** 清理当前配置缓存，仍被引用的组将在实际关闭后清理。 */
  clearCache(): Promise<DetailCacheClear> { return this.disk.clear(!!this.migration); }

  /** 校验调用者对能力令牌的归属，阻止跨窗口误读与迟到请求串会话。 */
  private handle(owner: number, token: string): Handle {
    const value = this.handles.get(token);
    if (!value || value.owner !== owner) throw new Error("历史详情已关闭或不属于当前窗口");
    return value;
  }

  /** 打开或复用同一来源版本，传入请求号以便界面切换时取消索引。 */
  async open(owner: number, source: string, requestId: string, provider: DetailProvider = "codex"): Promise<DetailSnapshot> {
    if (this.stopped) throw new Error("历史服务已停止");
    const controller = new AbortController();
    const jobKey = `${owner}:${requestId}`;
    this.jobs.set(jobKey, controller);
    try {
      const sourceKey = provider === "codex" ? source : `${provider}:${source}`;
      const key = cacheHash(sourceKey);
      const signal = controller.signal;
      const id = sourceVersion(sourceKey, await fs.promises.stat(source));
      let directory = path.join(this.disk.root, id);
      let latest = await this.disk.latest(key);
      if (!latest) {
        await this.migration?.open(key, id).catch(() => {});
        latest = await this.disk.latest(key);
      }
      for (const target of new Set([latest, directory])) {
        if (!target) continue;
        const ready = await this.read(owner, source, provider, target, signal);
        if (ready) {
          if (latest !== target) await this.publishCurrent(key, target, source, sourceKey, id, signal, ready.dependencies).catch(() => {});
          return ready;
        }
      }
      signal.throwIfAborted();
      await this.migration?.resume(key, id).catch(() => {});
      // 来源的继承依赖可能变化而主文件未变，新的生成目录保留仍在阅读的旧库。
      if (latest === directory || this.disk.isRetired(directory)) directory = path.join(this.disk.root, cacheHash(`${id}:${latest ?? "retired"}`));
      const release = await this.disk.claim(directory);
      try {
        await this.builds.acquire(directory, 0, async (taskSignal) => {
          if (sourceVersion(sourceKey, await fs.promises.stat(source)) !== id) throw new Error("历史来源已更新，请重试");
          const snapshot = await this.build(key, source, provider, directory, taskSignal);
          taskSignal.throwIfAborted();
          if (!await this.publishCurrent(key, directory, source, sourceKey, id, taskSignal, snapshot.dependencies) && !taskSignal.aborted) {
            await this.disk.run(() => this.disk.retire(directory));
          }
        }, signal);
        const ready = await this.read(owner, source, provider, directory, signal, true);
        if (!ready) throw new Error("历史详情已更新，请重试");
        return ready;
      } catch (error) {
        signal.throwIfAborted();
        // 已打开的窗口继续展示原快照。新的窗口可使用已校验的前缀和重试入口。
        if (latest && ![...this.handles.values()].some((handle) => handle.owner === owner && handle.source === source)) {
          const fallback = await this.read(owner, source, provider, latest, signal, true, String((error as Error)?.message || error));
          if (fallback) return fallback;
        }
        throw error;
      } finally { release(); }
    } finally { this.jobs.delete(jobKey); }
  }

  /** 发布前在同一文件流程内复核主来源，较早版本迟到时不会覆盖指针。 */
  private publishCurrent(key: string, directory: string, source: string, sourceKey: string, id: string, signal: AbortSignal, dependencies: DetailSnapshot["dependencies"]): Promise<boolean> {
    return this.disk.publish(key, directory, async () => {
      if (signal.aborted || sourceVersion(sourceKey, await fs.promises.stat(source)) !== id) return false;
      if (dependencies?.length) {
        try { await this.writer.call("validate", { dependencies }, signal, 10000, true); }
        catch { return false; }
      }
      return !signal.aborted;
    });
  }

  /** 检查数据库及附属路径，避免读取或覆盖缓存内的链接。 */
  private async indexExists(directory: string): Promise<boolean> {
    if (!await ensureCacheRoot(directory)) return false;
    const entries = await Promise.all(INDEX_FILES.map((name) => fs.promises.lstat(path.join(directory, name)).catch((error) => { if (error.code === "ENOENT") return undefined; throw error; })));
    if (entries.some((entry) => entry && (!entry.isFile() || entry.isSymbolicLink()))) throw new Error("历史缓存文件必须是普通文件");
    return !!entries[0];
  }

  /** 热开只在只读进程使用索引，直至后台确认关闭才放开使用权。 */
  private async read(owner: number, source: string, provider: DetailProvider, directory: string, signal: AbortSignal, allowPrefix = false, staleReason?: string): Promise<DetailSnapshot | undefined> {
    const release = await this.disk.claim(directory);
    const token = crypto.randomBytes(24).toString("hex");
    let dispatched = false;
    try {
      signal.throwIfAborted();
      if (!await this.indexExists(directory)) return undefined;
      dispatched = true;
      const value = await this.reader.call("read", { token, source, provider, directory, allowPrefix }, signal, 60000, true);
      signal.throwIfAborted();
      const owned = [...this.handles.values()].filter((item) => item.owner === owner);
      if (owned.length >= 4) this.close(owner, owned[0].token);
      const snapshot = { ...value, token, staleReason };
      this.handles.set(token, { token, owner, source, directory, snapshot, release, outputs: 0 });
      this.disk.touch(directory);
      return snapshot;
    } catch (error) {
      if (!signal.aborted && !/^(?:HISTORY_CACHE_MISS|SQLITE_)/.test((error as NodeJS.ErrnoException).code || "")) throw error;
      signal.throwIfAborted();
      return undefined;
    } finally {
      if (!this.handles.has(token)) {
        if (dispatched && signal.aborted) await this.closeReader(token);
        release();
      }
    }
  }

  /** 合并同版本建库，限制一条写入任务；旧版本作为续建来源时也持有使用权。 */
  private async build(key: string, source: string, provider: DetailProvider, directory: string, signal: AbortSignal): Promise<DetailSnapshot> {
    clearTimeout(this.writerIdle);
    const release = await this.disk.claim(directory);
    let releasePrevious: (() => void) | undefined;
    try {
      const previous = await this.disk.latest(key);
      if (previous && previous !== directory) releasePrevious = await this.disk.claim(previous);
      await this.indexExists(directory);
      const previousDirectory = previous && previous !== directory && await this.indexExists(previous) ? previous : undefined;
      const token = crypto.randomUUID();
      /** 普通档和大库重试分别申请页和实际日志体积对应的额度。 */
      const run = async (indexBytes: number) => {
        const unreserve = await this.disk.reserve(2 * indexBytes, directory, INDEX_FILES, signal, true);
        try {
          signal.throwIfAborted();
          await ensureCacheRoot(directory, true);
          if (await readCacheValue(path.join(directory, "source.json")) !== key) await writeCacheValue(path.join(directory, "source.json"), key);
          return await this.writer.call("build", { token, source, provider, directory, previousDirectory, indexBytes }, signal, 120000, true);
        } finally { unreserve(); }
      };
      try { return await run(DETAIL_INDEX_BYTES); }
      catch (error) {
        if (signal.aborted || (error as NodeJS.ErrnoException).code !== "SQLITE_FULL") throw error;
        try { return await run(DETAIL_LARGE_INDEX_BYTES); }
        catch (retryError) {
          if ((retryError as NodeJS.ErrnoException).code === "SQLITE_FULL") throw new Error("历史详情索引超过缓存容量，或磁盘空间不足");
          throw retryError;
        }
      }
    } finally {
      releasePrevious?.(); release();
      if (!this.stopped) {
        this.writerIdle = setTimeout(() => this.writer.stopIfIdle(), 15000);
        this.writerIdle.unref();
      }
    }
  }

  /** 读取全局查询目录，正文内容不返回界面。 */
  async query(owner: number, token: string, query: DetailQuery, requestId: string): Promise<any> {
    this.handle(owner, token);
    const controller = new AbortController();
    this.jobs.set(`${owner}:${requestId}`, controller);
    try { return await this.reader.call("query", { token, query }, controller.signal); }
    finally { this.jobs.delete(`${owner}:${requestId}`); }
  }

  /** 读取少量完整消息，并允许行卸载后取消尚未完成的请求。 */
  async page(owner: number, args: any): Promise<any> {
    this.handle(owner, args.token);
    if (!Array.isArray(args.indices) || args.indices.length > 16 || args.indices.some((n: any) => !Number.isSafeInteger(n) || n < 0)) throw new Error("历史正文页参数无效");
    const controller = new AbortController();
    this.jobs.set(`${owner}:${args.requestId}`, controller);
    try { return await this.reader.call("page", args, controller.signal, 15000); }
    finally { this.jobs.delete(`${owner}:${args.requestId}`); }
  }

  /** 只在调用窗口打开的历史索引内列出工具记录中的同名路径。 */
  async findFileReferences(owner: number, token: string, relativePaths: string[]): Promise<string[][]> {
    const { snapshot } = this.handle(owner, token);
    if (snapshot.staleReason) throw new Error(snapshot.staleReason);
    return this.reader.call("findFileReferences", { token, relativePaths });
  }

  /** 用户取消或切换会话时只取消归属于该窗口的请求。 */
  cancel(owner: number, requestId: string): void { this.jobs.get(`${owner}:${requestId}`)?.abort(new Error("历史请求已取消")); }

  /** 当前页之外的完整文本在服务中生成；复制不截断，导出不经界面搬运全文。 */
  async output(owner: number, args: any): Promise<any> {
    const handle = this.handle(owner, args.token);
    if (handle.snapshot.staleReason) throw new Error(handle.snapshot.staleReason);
    handle.outputs++;
    const requestId = crypto.randomUUID();
    const outputFile = `${requestId}.txt`;
    let unpin: (() => void) | undefined;
    let release: (() => void) | undefined;
    let result: any;
    try {
      unpin = await this.disk.claim(handle.directory);
      release = await this.disk.reserve(256 * 1024 * 1024, handle.directory, [outputFile]);
      result = await this.reader.call("text", { ...args, directory: handle.directory, requestId });
      if (args.action === "copy") {
        await copyHistoryFile(result.path, "text");
        return { cancelled: false };
      }
      const target = await dialog.showSaveDialog({ defaultPath: `${path.basename(String(args.filename || "history"))}.txt`, filters: [{ name: "Text", extensions: ["txt"] }] });
      if (target.canceled || !target.filePath) return { cancelled: true };
      await fs.promises.copyFile(result.path, target.filePath);
      return { cancelled: false };
    } finally {
      try { if (release) await fs.promises.rm(path.join(handle.directory, outputFile), { force: true }); }
      finally {
        unpin?.(); release?.();
        if (!--handle.outputs && !this.handles.has(handle.token)) void this.closeReader(handle.token).finally(handle.release);
      }
    }
  }

  /** 为单张原图或派生图准备受控文件；相同资源复用在途工作。 */
  async image(token: string, id: string, size: string, signal?: AbortSignal): Promise<any> {
    const handle = this.handles.get(token);
    if (!handle || !handle.snapshot) throw new Error("历史图片来源已过期");
    if (!/^[a-f0-9]{64}$/.test(id) || !["thumb", "preview", "original"].includes(size)) throw new Error("历史图片参数无效");
    const release = await this.disk.claim(handle.directory);
    try { return await this.loadImage(handle, id, size, signal); }
    finally { release(); }
  }

  /** 稳定定位资源，在对应索引仍受保护时尝试原图或随记录保存的副本。 */
  private async loadImage(handle: Handle, id: string, size: string, signal?: AbortSignal): Promise<any> {
    const token = handle.token;
    const locator = await this.reader.call("resource", { token, id }, signal);
    if (!locator) throw new Error("历史图片来源不存在");
    if (!locator.localPath) return this.renderImage(handle, locator, id, size, signal);
    let stat: fs.Stats;
    try {
      locator.localPath = normalizeImageSourceToFilePath(locator.localPath, uncToWsl(handle.source)?.distro);
      const local = await fs.promises.open(locator.localPath, "r");
      try { stat = await local.stat(); }
      finally { await local.close(); }
      if (!stat.isFile()) throw Object.assign(new Error("图片路径没有可读取的文件"), { code: "ENOENT" });
    } catch (error) {
      if (!locator.fallback) throw error;
      return this.renderImage(handle, locator.fallback, locator.fallback.id, size, signal);
    }
    locator.fileVersion = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
    const cacheId = crypto.createHash("sha256").update(JSON.stringify([id, locator.localPath, locator.fileVersion])).digest("hex");
    try { return await this.renderImage(handle, locator, cacheId, size, signal); }
    catch (error) {
      if (!locator.fallback || !["ENOENT", "ENOTDIR", "HISTORY_IMAGE_SOURCE"].includes((error as NodeJS.ErrnoException).code || "")) throw error;
      return this.renderImage(handle, locator.fallback, locator.fallback.id, size, signal);
    }
  }

  /** 原图只为本次传输临时落盘，缩略图和悬停预览按实际来源版本缓存。 */
  private async renderImage(handle: Handle, locator: any, cacheId: string, size: string, signal?: AbortSignal): Promise<any> {
    if (!this.handles.has(handle.token)) throw new Error("历史图片来源已过期");
    const directory = path.join(handle.directory, "images");
    const original = size === "original";
    const id = original ? crypto.randomUUID() : cacheId;
    const file = path.join(directory, `${id}-${size}.bin`);
    const key = `${handle.token}:${id}:${size}`;
    const targets = [file, `${file}.tmp`, `${file}.json`];
    const unpin = await this.disk.claim(handle.directory);
    let released = false;
    let taskRunning = false;
    let wroteOriginal = false;
    /** 同时处理传输完成和提前取消时的临时原图。 */
    const removeOriginal = async () => {
      if (wroteOriginal) await Promise.allSettled(targets.map((target) => fs.promises.rm(target, { force: true })));
    };
    /** 每个消费者持有自己的文件使用关系，生成结束与开始传输之间也不能被淘汰。 */
    const release = () => {
      if (released) return;
      released = true;
      if (!taskRunning) void removeOriginal().finally(unpin); else unpin();
    };
    try {
      const result = await this.imageJobs.acquire(key, size === "original" ? 0 : size === "preview" ? 1 : 2, async (taskSignal) => {
        // 使用者取消后，底层原生处理可能仍在结束；写入保护跟随实际任务生命周期。
        const taskPin = await this.disk.claim(handle.directory);
        taskRunning = true;
        try {
          await this.imageWorker.call("validate", { dependencies: handle.snapshot!.dependencies, prefix: handle.snapshot!.prefix }, taskSignal, 30000, true);
          if (await ensureCacheRoot(directory)) {
            const entries = await Promise.all(targets.map((target) => fs.promises.lstat(target).catch((error) => { if (error.code === "ENOENT") return undefined; throw error; })));
            if (entries.some((entry) => entry && (!entry.isFile() || entry.isSymbolicLink()))) throw new Error("历史缓存图片必须是普通文件");
          }
          if (!original && fs.existsSync(file) && fs.existsSync(`${file}.json`)) {
            const result = JSON.parse((await fs.promises.readFile(`${file}.json`, "utf8")).replace(/^\uFEFF/, ""));
            return { ...result, path: file };
          }
          const releaseReservation = await this.disk.reserve(64 * 1024 * 1024, handle.directory, targets.map((target) => path.relative(handle.directory, target)), taskSignal);
          try {
            wroteOriginal = original;
            return await this.imageWorker.call("image", { source: handle.source, locator, dependencies: handle.snapshot!.dependencies, prefix: handle.snapshot!.prefix, directory, id, size }, taskSignal, 30000, true);
          } finally { releaseReservation(); }
        } finally { taskRunning = false; if (released) await removeOriginal(); taskPin(); }
      }, signal);
      return { ...result, release };
    } catch (error) { release(); throw error; }
  }

  /** 注册二进制图片协议，浏览器只接收单张图片响应。 */
  registerProtocol(): void {
    const requests = new Map<string, AbortController>();
    const webRequest = session.defaultSession.webRequest;
    const filter = { urls: ["codexflow-history://*/*"] };
    // Electron 29 有时只通过 WebRequest 报告取消。用网络请求编号区分同一图片的并发读取。
    webRequest.onBeforeSendHeaders(filter, (details, respond) => {
      const id = String(details.id);
      requests.set(id, new AbortController());
      respond({ requestHeaders: { ...details.requestHeaders, [HISTORY_IMAGE_REQUEST_HEADER]: id } });
    });
    webRequest.onErrorOccurred(filter, ({ id }) => {
      const key = String(id);
      const request = requests.get(key);
      requests.delete(key);
      request?.abort();
    });
    webRequest.onCompleted(filter, ({ id }) => { requests.delete(String(id)); });

    protocol.handle("codexflow-history", async (request) => {
      try {
        const url = new URL(request.url);
        const network = requests.get(request.headers.get(HISTORY_IMAGE_REQUEST_HEADER) ?? "");
        const signal = network ? AbortSignal.any([network.signal, request.signal]) : request.signal;
        const result = await this.image(url.hostname, url.pathname.slice(1), url.searchParams.get("size") || "thumb", signal);
        if (url.searchParams.get("metadata") === "1") { result.release(); return Response.json({ width: result.width, height: result.height }, { headers: { "Access-Control-Allow-Origin": "*" } }); }
        // 直接读文件以支持 Windows 长路径，关闭文件后再释放缓存使用权。
        const file = await fs.promises.open(result.path, "r").catch((error) => { result.release(); throw error; });
        let closing: Promise<void> | undefined;
        let onAbort: (() => void) | undefined;
        /** 文件读完和取消共用一次关文件操作，避免旧版 Node 的流适配器重复关闭。 */
        const close = () => {
          if (onAbort) signal.removeEventListener("abort", onAbort);
          return closing ??= file.close().finally(result.release);
        };
        try {
          const body = new ReadableStream<Uint8Array>({
            /** 请求被中止时停止传输，已发出的磁盘读取由文件句柄关闭流程收尾。 */
            start(controller) {
              onAbort = () => {
                if (closing) return;
                controller.close();
                void close().catch(() => {});
              };
              if (signal.aborted) onAbort();
              else signal.addEventListener("abort", onAbort, { once: true });
            },
            /** 按浏览器需求分块读取，传输取消后丢弃仍在途的读取结果。 */
            async pull(controller) {
              try {
                const chunk = new Uint8Array(64 * 1024);
                const { bytesRead } = await file.read(chunk, 0, chunk.byteLength, null);
                if (closing) return closing;
                if (bytesRead) {
                  controller.enqueue(chunk.subarray(0, bytesRead));
                  return;
                }
                controller.close();
              } catch (error) {
                if (!closing) controller.error(error);
              }
              return close();
            },
            cancel: close,
          }, { highWaterMark: 0 });
          return new Response(body, { headers: { "Content-Type": result.mime, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
        } catch (error) { await close().catch(() => {}); throw error; }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        return new Response(String((error as Error)?.message || error), { status: code === "ENOENT" || code === "ENOTDIR" ? 404 : 422, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "text/plain;charset=utf-8" } });
      }
    });
  }

  /** 关闭会话能力并释放查询；派生索引留在有容量上限的磁盘缓存中。 */
  close(owner: number, token: string): void {
    const handle = this.handles.get(token);
    if (!handle || handle.owner !== owner) return;
    this.handles.delete(token);
    this.imageJobs.cancelPrefix(`${token}:`);
    if (!handle.outputs) void this.closeReader(token).finally(handle.release);
  }

  /** 收到关闭确认或进程退出前，调用者仍保留数据库使用权。 */
  private async closeReader(token: string): Promise<void> {
    if (this.stopped) { await this.reader.stop(); return; }
    try { await this.reader.call("close", { token }); }
    catch { await this.reader.stop("历史会话清理失败，请重试"); }
  }

  /** 应用退出时结束全部后台服务。 */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.writerIdle);
    this.migration?.stop();
    for (const job of this.jobs.values()) job.abort();
    this.builds.cancelPrefix(""); this.imageJobs.cancelPrefix("");
    await Promise.all([this.reader.stop(), this.writer.stop(), this.maintenance.stop(), this.imageWorker.stop()]);
  }

  /** 原图复制校验窗口归属，复用图片服务预检后再写剪贴板。 */
  async copyImage(owner: number, sources: string[]): Promise<void> {
    let error: unknown;
    for (const source of sources) {
      if (!/^codexflow-history:\/\//i.test(source)) continue;
      try {
        const url = new URL(source);
        this.handle(owner, url.hostname);
        const result = await this.image(url.hostname, url.pathname.slice(1), "original");
        try { await copyHistoryFile(result.path, "image"); }
        finally { result.release(); }
        return;
      } catch (reason) { error = reason; }
    }
    throw error || new Error("历史原图不存在");
  }

  /** 窗口销毁时撤销全部能力及尚未完成的请求。 */
  closeOwner(owner: number): void {
    for (const handle of [...this.handles.values()]) if (handle.owner === owner) this.close(owner, handle.token);
    for (const [key, job] of this.jobs) if (key.startsWith(`${owner}:`)) job.abort();
  }
}

/** 无索引时只读有限尾部的近期正文，片段不用于搜索计数或文件操作。 */
export async function readHistoryDetailPreview(source: string, provider: DetailProvider = "codex"): Promise<DetailView[]> {
  const tail = await readHistoryPreviewTail(source, provider);
  if (!tail) return [];
  const { start, buffer } = tail;
  const lines = buffer.toString("utf8").split(/\r?\n/);
  if (start > 0) lines.shift();
  const views: DetailView[] = [];
  let turnId: string | undefined;
  for (const [index, line] of lines.entries()) {
    try {
      const raw = JSON.parse(line.replace(/^\uFEFF/, ""));
      const record = provider === "claude" ? normalizeClaudeHistoryRecord(raw) : raw;
      // 技能说明等自动内容在正式详情中归为系统信息，这里不能当成用户输入。
      if (!record || (provider === "claude" && record.isMeta === true)) continue;
      const item = provider === "claude" ? record.message : record.type === "response_item" ? record.payload : record;
      // 只使用用户轮次事件，不把模型内部请求编号当成终端提交编号。
      if (provider === "codex") {
        const event = record.type === "event_msg" ? record.payload?.type : undefined;
        if (event === "task_started" || record.type === "turn_context")
          turnId = String(record.payload?.turn_id || record.payload?.turnId || "").trim() || undefined;
        else if (event === "task_complete" || event === "turn_aborted" || record.type === "session_meta")
          turnId = undefined;
      }
      const role = provider === "claude" ? item?.role || record.type : item?.role;
      if (!item || !["user", "assistant"].includes(role) || (provider === "codex" && item.type !== "message")) continue;
      const parts = typeof item.content === "string" && provider === "claude" ? [{ type: "text", text: item.content }] : item.content;
      const content = (Array.isArray(parts) ? parts : []).filter((part: any) => part && ["input_text", "output_text", "text"].includes(part.type) && typeof part.text === "string" && part.text)
        .map((part: any) => ({ type: provider === "claude" ? (role === "user" ? "input_text" : "output_text") : part.type, text: part.text }));
      const phase = provider === "codex" && item.phase === "final_answer" ? item.phase : undefined;
      if (content.length) views.push({ messageKey: `tail-${start}-${index}`, originalIndex: index, message: { role, content, ...(turnId ? { turnId } : {}), ...(phase ? { phase } : {}) } });
    } catch {}
  }
  let remaining = 24000;
  const recent = views.slice(-3);
  for (const view of [...recent].reverse()) {
    view.message.content = [...view.message.content].reverse().map((part) => {
      const text = remaining > 0 ? part.text.slice(-remaining) : "";
      remaining -= text.length;
      return { ...part, text };
    }).reverse().filter((part) => part.text);
  }
  return recent.filter((view) => view.message.content.length);
}

/** 普通来源只读取尾部，较小的压缩来源在有界解压后获取真正的末尾。 */
async function readHistoryPreviewTail(source: string, provider: DetailProvider): Promise<{ start: number; buffer: Buffer } | undefined> {
  const limit = 512 * 1024;
  if (provider === "codex" && /\.zst$/i.test(source)) {
    const maximum = 8 * 1024 * 1024;
    if ((await fs.promises.stat(source)).size > maximum) return undefined;
    const stream = await openCodexHistoryStream(source, 64 * 1024, { rawBytes: true, maxBytes: maximum, signal: AbortSignal.timeout(2000) });
    const chunks: Buffer[] = [];
    let bytes = 0, retained = 0;
    try {
      for await (const chunk of stream) {
        chunks.push(chunk); bytes += chunk.length; retained += chunk.length;
        while (retained - chunks[0].length >= limit) retained -= chunks.shift()!.length;
      }
      return { start: Math.max(0, bytes - limit), buffer: Buffer.concat(chunks, retained).subarray(Math.max(0, retained - limit)) };
    } catch { return undefined; }
    finally { stream.destroy(); }
  }
  const handle = await fs.promises.open(source, "r");
  try {
    const stat = await handle.stat();
    const start = Math.max(0, stat.size - limit);
    const buffer = Buffer.allocUnsafe(stat.size - start);
    let read = 0;
    while (read < buffer.length) {
      const result = await handle.read(buffer, read, buffer.length - read, start + read);
      if (!result.bytesRead) break;
      read += result.bytesRead;
    }
    return { start, buffer: buffer.subarray(0, read) };
  } finally { await handle.close(); }
}
