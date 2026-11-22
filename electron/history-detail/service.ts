// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { app, utilityProcess, protocol, net, dialog } from "electron";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DETAIL_INDEX_BYTES, DETAIL_LARGE_INDEX_BYTES, type DetailSnapshot, type DetailQuery, type DetailView } from "./contracts";
import { HistoryDemandQueue } from "./demand-queue";
import { HistoryDiskCache } from "./disk-cache";
import { copyHistoryFile } from "./clipboard";
import { normalizeImageSourceToFilePath } from "../images";
import { uncToWsl } from "../wsl";

protocol.registerSchemesAsPrivileged([{ scheme: "codexflow-history", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout>; abort?: () => void };
type Handle = { token: string; owner: number; source: string; directory: string; ready: Promise<DetailSnapshot>; snapshot?: DetailSnapshot; controller: AbortController };

/** 隔离服务进程并关联每个请求；超时、退出和取消都有明确的失败结果。 */
export class HistoryProcess {
  private child?: Electron.UtilityProcess;
  private pending = new Map<string, Pending>();
  private serial = 0;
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
      this.rejectAll("历史服务进程已退出，请重试");
      this.onExit();
    });
    return child;
  }
  /** 取消后立即结束等待，但直到后台确认结束前仍计入队列并保留超时保护。 */
  call(command: string, args: any, signal?: AbortSignal, timeoutMs = 60000, waitForCompletionOnCancel = false): Promise<any> {
    if (signal?.aborted) return Promise.reject(new Error("历史请求已取消"));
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
  stop(message = "历史服务已停止"): void {
    const child = this.child;
    this.child = undefined;
    this.rejectAll(message);
    child?.kill();
    this.onExit();
  }
}

/** 管理当前配置档案的详情能力、请求归属、派生缓存和图片协议。 */
export class HistoryDetailService {
  private reader = new HistoryProcess("CodexFlow history", () => {
    for (const handle of this.handles.values()) handle.controller.abort();
    this.handles.clear(); this.imageJobs.cancelPrefix("");
  });
  private imageWorker = new HistoryProcess("CodexFlow history images");
  private handles = new Map<string, Handle>();
  private jobs = new Map<string, AbortController>();
  private imageJobs = new HistoryDemandQueue<any>();
  private openingDirectories = new Map<string, number>();
  private root = path.join(app.getPath("userData"), "history-detail-v1");
  private disk = new HistoryDiskCache(this.root, () => new Set([...this.handles.values()].map((handle) => handle.directory).concat([...this.openingDirectories.keys()])));

  /** 首次创建实例时只创建当前档案的派生缓存目录。 */
  constructor() { fs.mkdirSync(this.root, { recursive: true }); this.registerProtocol(); }

  /** 校验调用者对能力令牌的归属，阻止跨窗口误读与迟到请求串会话。 */
  private handle(owner: number, token: string): Handle {
    const value = this.handles.get(token);
    if (!value || value.owner !== owner) throw new Error("历史详情已关闭或不属于当前窗口");
    return value;
  }

  /** 打开或复用同一来源版本，传入请求号以便界面切换时取消索引。 */
  async open(owner: number, source: string, requestId: string): Promise<DetailSnapshot> {
    const controller = new AbortController();
    const jobKey = `${owner}:${requestId}`;
    this.jobs.set(jobKey, controller);
    const protectedDirectories: string[] = [];
    let token = "";
    try {
      const stat = await fs.promises.stat(source);
      if (controller.signal.aborted) throw new Error("历史请求已取消");
      if (!stat.isFile()) throw new Error("历史来源不是普通文件");
      const signature = `${source}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      if (Array.from(this.handles.values()).filter((item) => item.owner === owner).length >= 4) {
        const oldest = Array.from(this.handles.values()).find((item) => item.owner === owner);
        if (oldest) this.close(owner, oldest.token);
      }
      token = crypto.randomBytes(24).toString("hex");
      const directory = path.join(this.root, crypto.createHash("sha256").update(signature).digest("hex"));
      const pointer = path.join(this.root, crypto.createHash("sha256").update(source).digest("hex") + ".latest.json");
      let previousDirectory = [...this.handles.values()].find((item) => item.source === source && item.snapshot)?.directory;
      if (!previousDirectory) {
        try {
          const previous = JSON.parse((await fs.promises.readFile(pointer, "utf8")).replace(/^\uFEFF/, ""));
          if (/^[a-f0-9]{64}$/.test(previous)) previousDirectory = path.join(this.root, previous);
        } catch {}
      }
      for (const target of new Set([directory, previousDirectory].filter(Boolean) as string[])) {
        protectedDirectories.push(target);
        this.openingDirectories.set(target, (this.openingDirectories.get(target) || 0) + 1);
      }
      const indexPath = path.join(directory, "index.sqlite");
      const handle: Handle = { token, owner, source, directory, controller, ready: Promise.resolve(null as any) };
      /** 按本次索引容量预留新增数据库页及 SQLite 写入日志。 */
      const readIndex = async (indexBytes: number) => {
        const release = await this.disk.reserve(2 * indexBytes, controller.signal, indexPath);
        try {
          await fs.promises.writeFile(pointer, JSON.stringify(path.basename(directory)), "utf8").catch(() => {});
          if (controller.signal.aborted) throw new Error("历史请求已取消");
          this.handles.set(token, handle);
          return await this.reader.call("open", { token, source, directory, previousDirectory, indexBytes }, controller.signal, 60000, true);
        } finally { release(); }
      };
      handle.ready = readIndex(DETAIL_INDEX_BYTES).catch(async (error) => {
        if (controller.signal.aborted || error?.code !== "SQLITE_FULL") throw error;
        try { return await readIndex(DETAIL_LARGE_INDEX_BYTES); }
        catch (retryError) {
          if ((retryError as NodeJS.ErrnoException)?.code === "SQLITE_FULL")
            throw new Error("历史详情索引超过缓存容量，或磁盘空间不足");
          throw retryError;
        }
      }).then(async (snapshot) => {
        const value = { ...snapshot, token };
        handle.snapshot = value;
        await fs.promises.writeFile(pointer, JSON.stringify(path.basename(directory)), "utf8").catch(() => {});
        return value;
      }).catch((error) => {
        // 取消可能与后台成功返回交错，显式关闭才能释放已经创建的数据库连接。
        this.close(owner, token);
        throw error;
      });
      return await handle.ready;
    } finally {
      this.jobs.delete(jobKey);
      for (const target of protectedDirectories) {
        const count = (this.openingDirectories.get(target) || 1) - 1;
        if (count) this.openingDirectories.set(target, count); else this.openingDirectories.delete(target);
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

  /** 用户取消或切换会话时只取消归属于该窗口的请求。 */
  cancel(owner: number, requestId: string): void { this.jobs.get(`${owner}:${requestId}`)?.abort(); }

  /** 当前页之外的完整文本在服务中生成；复制不截断，导出不经界面搬运全文。 */
  async output(owner: number, args: any): Promise<any> {
    const handle = this.handle(owner, args.token);
    const requestId = crypto.randomUUID();
    const unpin = this.disk.pin(path.join(handle.directory, `${requestId}.txt`));
    let release: (() => void) | undefined;
    let result: any;
    try {
      release = await this.disk.reserve(256 * 1024 * 1024);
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
      try { if (result) await fs.promises.rm(result.path, { force: true }); }
      finally { unpin(); release?.(); }
    }
  }

  /** 为单张原图或派生图准备受控文件；相同资源复用在途工作。 */
  async image(token: string, id: string, size: string, signal?: AbortSignal): Promise<any> {
    const handle = this.handles.get(token);
    if (!handle || !handle.snapshot) throw new Error("历史图片来源已过期");
    if (!/^[a-f0-9]{64}$/.test(id) || !["thumb", "preview", "original"].includes(size)) throw new Error("历史图片参数无效");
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
    const unpin = targets.map((target) => this.disk.pin(target));
    let released = false;
    /** 同时处理传输完成和提前取消时的临时原图。 */
    const removeOriginal = () => {
      if (original) for (const target of targets) void fs.promises.rm(target, { force: true }).catch(() => {});
    };
    /** 每个消费者持有自己的文件使用关系，生成结束与开始传输之间也不能被淘汰。 */
    const release = () => { released = true; unpin.forEach((finish) => finish()); removeOriginal(); };
    try {
      const result = await this.imageJobs.acquire(key, size === "original" ? 0 : size === "preview" ? 1 : 2, async (taskSignal) => {
        // 使用者取消后，底层原生处理可能仍在结束；写入保护跟随实际任务生命周期。
        const taskPins = targets.map((target) => this.disk.pin(target));
        try {
          await this.imageWorker.call("validate", { dependencies: handle.snapshot!.dependencies, prefix: handle.snapshot!.prefix }, taskSignal, 30000, true);
          if (!original && fs.existsSync(file) && fs.existsSync(`${file}.json`)) {
            const result = JSON.parse((await fs.promises.readFile(`${file}.json`, "utf8")).replace(/^\uFEFF/, ""));
            const now = new Date(); await fs.promises.utimes(file, now, now);
            return result;
          }
          const releaseReservation = await this.disk.reserve(64 * 1024 * 1024, taskSignal);
          try {
            return await this.imageWorker.call("image", { source: handle.source, locator, dependencies: handle.snapshot!.dependencies, prefix: handle.snapshot!.prefix, directory, id, size }, taskSignal, 30000, true);
          } finally { releaseReservation(); }
        } finally { taskPins.forEach((unpin) => unpin()); if (released) removeOriginal(); }
      }, signal);
      return { ...result, release };
    } catch (error) { release(); throw error; }
  }

  /** 注册二进制图片协议，浏览器只接收单张图片响应。 */
  registerProtocol(): void {
    protocol.handle("codexflow-history", async (request) => {
      try {
        const url = new URL(request.url);
        const result = await this.image(url.hostname, url.pathname.slice(1), url.searchParams.get("size") || "thumb", request.signal);
        if (url.searchParams.get("metadata") === "1") { result.release(); return Response.json({ width: result.width, height: result.height }, { headers: { "Access-Control-Allow-Origin": "*" } }); }
        const release = result.release;
        let response: Response;
        try { response = await net.fetch(require("node:url").pathToFileURL(result.path).href, { signal: request.signal }); }
        catch (error) { release(); throw error; }
        if (!response.body) { release(); throw new Error("历史图片传输为空"); }
        const reader = response.body.getReader();
        const stream = new ReadableStream({
          /** 传输结束后释放磁盘文件使用关系。 */
          async pull(controller) {
            try { const chunk = await reader.read(); if (chunk.done) { release(); controller.close(); } else controller.enqueue(chunk.value); }
            catch (error) { release(); controller.error(error); }
          },
          /** 浏览器离开图片后中止文件传输。 */
          async cancel() { try { await reader.cancel(); } finally { release(); } },
        });
        return new Response(stream, { headers: { "Content-Type": result.mime, "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } });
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
    handle.controller.abort();
    this.handles.delete(token);
    this.imageJobs.cancelPrefix(`${token}:`);
    // 后台确认关闭前仍保护数据库，避免取消后的连接被磁盘淘汰打断。
    const directory = handle.directory;
    this.openingDirectories.set(directory, (this.openingDirectories.get(directory) || 0) + 1);
    void this.reader.call("close", { token }).catch(() => this.reader.stop("历史会话清理失败，请重试")).finally(() => {
      const count = (this.openingDirectories.get(directory) || 1) - 1;
      if (count) this.openingDirectories.set(directory, count); else this.openingDirectories.delete(directory);
    });
  }

  /** 应用退出时结束全部后台服务。 */
  stop(): void { this.reader.stop(); this.imageWorker.stop(); this.handles.clear(); }

  /** 原图复制校验窗口归属，复用图片服务预检后交给隔离进程写剪贴板。 */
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
export async function readHistoryDetailPreview(source: string): Promise<DetailView[]> {
  if (/\.zst$/i.test(source)) return [];
  const handle = await fs.promises.open(source, "r");
  try {
    const stat = await handle.stat();
    const start = Math.max(0, stat.size - 512 * 1024);
    const buffer = Buffer.allocUnsafe(stat.size - start);
    let read = 0;
    while (read < buffer.length) {
      const result = await handle.read(buffer, read, buffer.length - read, start + read);
      if (!result.bytesRead) break;
      read += result.bytesRead;
    }
    const lines = buffer.subarray(0, read).toString("utf8").split(/\r?\n/);
    if (start > 0) lines.shift();
    const views: DetailView[] = [];
    for (const [index, line] of lines.entries()) {
      try {
        const record = JSON.parse(line.replace(/^\uFEFF/, ""));
        const item = record.type === "response_item" ? record.payload : record;
        if (item?.type !== "message" || !["user", "assistant"].includes(item.role)) continue;
        const content = (Array.isArray(item.content) ? item.content : []).filter((part: any) => part && ["input_text", "output_text", "text"].includes(part.type) && part.text).map((part: any) => ({ type: part.type, text: String(part.text) }));
        if (content.length) views.push({ messageKey: `tail-${start}-${index}`, originalIndex: index, message: { role: item.role, content } });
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
  } finally { await handle.close(); }
}
