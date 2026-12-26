// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs, { promises as fsp } from "node:fs";
import { Readable } from "node:stream";
import { setImmediate as yieldToEventLoop, setTimeout as delay } from "node:timers/promises";

export type CodexHistoryDependency = { filePath: string; signature: string };
/** 上次读完时的进度，保留首块、续读位置前一块和当时末尾的原文，用于核对已读内容没有变化。 */
export type CodexHistoryMark = { stat: fs.Stats; size: number; start: number; boundary: number; head: Buffer; tail: Buffer; last: Buffer };
export type CodexHistoryReadOptions = { start?: number; end?: number; requireEnd?: boolean; maxBytes?: number; signal?: AbortSignal; text?: boolean };
/** 明确区分固定读取预算超限与可重试的临时文件错误。 */
export class CodexHistoryReadLimitError extends Error {
  /** 保留既有错误文案，供索引器识别无变化文件的确定性失败。 */
  constructor(message: string) { super(message); this.name = "CodexHistoryReadLimitError"; }
}
const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024;
/** 每次读取都落在这个大小的整块边界上，从中间续读时分块与完整读取一致。 */
export const CODEX_HISTORY_BLOCK_BYTES = 32 * 1024;
let activeDecoders = 0;
const decoderWaiters: Array<() => void> = [];

/** 判断 Codex 历史存储格式，临时文件不参与发现和删除。 */
export function isCodexHistoryFile(filePath: string): boolean {
  return /\.jsonl(?:\.zst)?$/i.test(filePath);
}

/** 同一物理记录只有格式后缀不同，不按逻辑会话编号替换其它版本。 */
export function plainCodexHistoryPath(filePath: string): string {
  return filePath.replace(/(\.jsonl)\.zst$/i, "$1");
}

/** 返回同目录、同文件名的两种表示，普通文件始终优先。 */
export function codexHistoryCandidates(filePath: string): string[] {
  const plain = plainCodexHistoryPath(filePath);
  return isCodexHistoryFile(plain) ? [plain, `${plain}.zst`] : [filePath];
}

/** 只对文件暂时缺失尝试另一种表示，权限和损坏错误不能伪装成缺失。 */
function isMissing(error: unknown): boolean {
  return ["ENOENT", "ENOTDIR"].includes(String((error as NodeJS.ErrnoException)?.code));
}

/** 生成表示相关的签名；压缩保留 mtime 时仍能使旧缓存失效。 */
function fileSignature(filePath: string, stat: fs.Stats, device = stat.dev): string {
  return `${filePath}|${device}|${stat.ino}|${stat.size}|${stat.mtimeMs}|${stat.ctimeMs}`;
}

/** 记录已读取文件的身份与版本，供分页和图片复用同一来源。 */
export function historyFileDependency(filePath: string, stat: fs.Stats): CodexHistoryDependency {
  return { filePath, signature: fileSignature(filePath, stat) };
}

/** 供同步缓存和主进程入口解析当前表示，不改写 Codex 文件。 */
export function resolveCodexHistoryFileSync(filePath: string): { filePath: string; stat: fs.Stats } {
  let missing: unknown;
  for (const candidate of codexHistoryCandidates(filePath)) {
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) throw new Error("Codex 历史路径不是普通文件");
      return { filePath: candidate, stat };
    } catch (error) {
      if (!isMissing(error)) throw error;
      missing = error;
    }
  }
  throw missing;
}

/** 比较同一路径下的文件身份，兼容 Windows 按路径取信息时缺失设备号。 */
export function isSameHistoryFileIdentity(left: Pick<fs.Stats, "ino" | "dev">, right: Pick<fs.Stats, "ino" | "dev">): boolean {
  return left.ino === right.ino && (left.dev === right.dev
    || (process.platform === "win32" && (left.dev === 0 || right.dev === 0)));
}

/** 缓存只有在全部实际依赖仍保持原签名时才可复用。 */
export function areCodexHistoryDependenciesCurrent(dependencies?: readonly CodexHistoryDependency[]): boolean {
  if (!dependencies?.length) return false;
  return dependencies.every((dependency) => {
    try {
      const current = resolveCodexHistoryFileSync(dependency.filePath);
      if (fileSignature(current.filePath, current.stat) === dependency.signature) return true;
      // Windows 按路径取 stat 时设备号可能为 0，仍核对文件编号、大小和时间。
      if (process.platform !== "win32" || current.stat.dev !== 0) return false;
      const deviceStart = current.filePath.length + 1;
      const device = Number(dependency.signature.slice(deviceStart, dependency.signature.indexOf("|", deviceStart)));
      return Number.isSafeInteger(device) && fileSignature(current.filePath, current.stat, device) === dependency.signature;
    } catch { return false; }
  });
}

/** 限制同时解压的数量；等待时也响应取消，避免过期任务继续占用资源。 */
async function acquireDecoder(signal?: AbortSignal): Promise<() => void> {
  signal?.throwIfAborted();
  if (activeDecoders >= 2) {
    await new Promise<void>((resolve, reject) => {
      /** 从等待队列移除已取消任务。 */
      const abort = () => {
        const index = decoderWaiters.indexOf(ready);
        if (index >= 0) decoderWaiters.splice(index, 1);
        reject(signal?.reason || new Error("Codex 历史读取已取消"));
      };
      /** 将释放的解码名额直接交给队首任务。 */
      const ready = () => { signal?.removeEventListener("abort", abort); resolve(); };
      decoderWaiters.push(ready);
      signal?.addEventListener("abort", abort, { once: true });
    });
  } else activeDecoders++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = decoderWaiters.shift();
    if (next) next();
    else activeDecoders--;
  };
}

/** 持有一次打开的实际文件，首行、正文和文件签名不会因路径切换指向不同来源。 */
export class CodexHistorySource {
  readonly dependency: CodexHistoryDependency;
  readonly compressed: boolean;

  /** 保存已打开文件和签名；本对象不拥有任何写权限。 */
  constructor(readonly filePath: string, readonly stat: fs.Stats, private handle: fsp.FileHandle) {
    this.compressed = /\.jsonl\.zst$/i.test(filePath);
    this.dependency = historyFileDependency(filePath, stat);
  }

  /** 首个压缩帧的解压大小只是下界，只用已知超限结果省去完整读取。 */
  async exceedsDecodedSize(limit: number): Promise<boolean> {
    if (!this.compressed) return this.stat.size > limit;
    const header = Buffer.allocUnsafe(18); // Zstandard 帧头最多 18 字节。
    const { bytesRead } = await this.handle.read(header, 0, header.length, 0);
    const binding: typeof import("zstd-napi/binding") = require("zstd-napi/binding");
    try {
      return (binding.getFrameContentSize(header.subarray(0, bytesRead)) ?? 0) > limit;
    } catch {
      return false;
    }
  }

  /** 判断文件在上次打开后没动过，或只追加过内容，读的过程中追加的也算；换了文件、变短、没变长但动过或原文对不上时都要从头读取。 */
  async isAppendedAfter(mark: CodexHistoryMark): Promise<boolean> {
    const { size, mtimeMs, ctimeMs } = this.stat;
    const untouched = size === mark.stat.size && mtimeMs === mark.stat.mtimeMs && ctimeMs === mark.stat.ctimeMs;
    if (this.compressed || size < mark.size || (size <= mark.stat.size && !untouched) || !isSameHistoryFileIdentity(this.stat, mark.stat)) return false;
    for (const [position, expected] of [[0, mark.head], [mark.boundary - mark.tail.length, mark.tail], [mark.boundary, mark.last]] as const) {
      const actual = Buffer.alloc(expected.length);
      await this.handle.read(actual, 0, actual.length, position);
      if (!actual.equals(expected)) return false;
    }
    return true;
  }

  /** 按原始 JSONL 字节读取；start 只用于未压缩文件的续读，end 是有意的前缀边界，maxBytes 是超限即失败的资源上限。 */
  async *chunks(options: CodexHistoryReadOptions = {}): AsyncGenerator<Buffer> {
    const { signal, end, maxBytes = DEFAULT_MAX_BYTES } = options;
    signal?.throwIfAborted();
    if (end === 0) return;
    const release = this.compressed ? await acquireDecoder(signal) : undefined;
    try {
      // Node-API 不依赖 Electron 的模块 ABI，原生库负责帧、校验和及字典错误校验。
      const binding: typeof import("zstd-napi/binding") | undefined = this.compressed ? require("zstd-napi/binding") : undefined;
      const decoder = binding ? new binding.DCtx() : undefined;
      if (decoder && binding) decoder.setParameter(binding.DParameter.windowLogMax, 26);
      let position = options.start ?? 0;
      let decodedBytes = position;
      let frameRemaining = 0;
      let steps = 0;
      let sawInput = false;
      while (true) {
        signal?.throwIfAborted();
        const input = Buffer.allocUnsafe(CODEX_HISTORY_BLOCK_BYTES);
        const { bytesRead } = await this.handle.read(input, 0, input.length - position % input.length, position);
        if (!bytesRead) break;
        sawInput = true;
        position += bytesRead;
        if (position > Math.max(DEFAULT_MAX_BYTES, maxBytes)) throw new CodexHistoryReadLimitError("Codex 历史输入读取量超过上限");
        let remaining = input.subarray(0, bytesRead);
        do {
          signal?.throwIfAborted();
          let output: Buffer;
          if (decoder) {
            const buffer = Buffer.allocUnsafe(64 * 1024);
            const [hint, produced, consumed] = decoder.decompressStream(buffer, remaining);
            frameRemaining = hint;
            remaining = remaining.subarray(consumed);
            output = buffer.subarray(0, produced);
            if (!produced && !consumed && remaining.length) throw new Error("Codex 历史解码未取得进展");
          } else {
            output = remaining;
            remaining = Buffer.alloc(0);
          }
          const allowed = end === undefined ? output.length : Math.min(output.length, end - decodedBytes);
          decodedBytes += allowed;
          if (decodedBytes > maxBytes) throw new CodexHistoryReadLimitError("Codex 历史解压后的读取量超过上限");
          if (allowed) yield output.subarray(0, allowed);
          if (end !== undefined && decodedBytes >= end) return;
          if (++steps % 8 === 0) await yieldToEventLoop(undefined, { signal });
          if (!remaining.length && (!decoder || output.length < 64 * 1024 || frameRemaining === 0)) break;
        } while (true);
      }
      if (decoder && (!sawInput || frameRemaining !== 0)) throw new Error("Codex 历史压缩文件被截断");
      if (options.requireEnd && end !== undefined && decodedBytes < end) throw new Error("Codex 历史前缀文件被截断");
    } finally { release?.(); }
  }

  /** 读取有限前缀；主动提前停止不代表已经校验整个文件。 */
  async prefix(maxBytes: number, firstLine = false, signal?: AbortSignal): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of this.chunks({ signal })) {
      const lineEnd = firstLine ? chunk.indexOf(10) : -1;
      const count = Math.min(chunk.length, maxBytes - size, lineEnd < 0 ? chunk.length : lineEnd);
      parts.push(chunk.subarray(0, count));
      size += count;
      if (lineEnd >= 0 || size >= maxBytes) break;
    }
    return Buffer.concat(parts, size);
  }

  /** 释放文件句柄，兼容流取消与异常清理重复调用。 */
  async close(): Promise<void> { await this.handle.close(); }
}

/** 优先打开普通表示，仅在缺失时有限重试；返回后一直持有该文件。 */
export async function openCodexHistorySource(filePath: string, signal?: AbortSignal): Promise<CodexHistorySource> {
  for (let attempt = 0; ; attempt++) {
    let missing: unknown;
    for (const candidate of codexHistoryCandidates(filePath)) {
      signal?.throwIfAborted();
      let handle: fsp.FileHandle | undefined;
      try {
        handle = await fsp.open(candidate, "r");
        const stat = await handle.stat();
        if (!stat.isFile()) throw new Error("Codex 历史路径不是普通文件");
        return new CodexHistorySource(candidate, stat, handle);
      } catch (error) {
        await handle?.close();
        if (!isMissing(error)) throw error;
        missing = error;
      }
    }
    if (attempt >= 3) throw missing;
    await delay(25, undefined, { signal });
  }
}

/** 打开拥有来源生命周期的字节流，提前销毁和异常都释放同一个句柄。 */
export async function openCodexFileStream(filePath: string, options: CodexHistoryReadOptions = {}): Promise<Readable> {
  const source = await openCodexHistorySource(filePath, options.signal);
  const controller = new AbortController();
  /** 将来源生命周期绑定到消费者，停止读取时立即释放文件。 */
  async function* read(): AsyncGenerator<Buffer> {
    try { yield* source.chunks({ ...options, signal: controller.signal }); }
    finally { await source.close(); }
  }
  const stream = Readable.from(read(), { objectMode: false, highWaterMark: 64 * 1024, signal: options.signal });
  abortCodexHistoryReadOnDestroy(stream, controller);
  if (options.text) stream.setEncoding("utf8");
  stream.once("close", () => { void source.close().catch(() => {}); });
  return stream;
}

/** 销毁流时先取消正在等待的读取，再由原流实现回收迭代器和文件句柄。 */
export function abortCodexHistoryReadOnDestroy(stream: Readable, controller: AbortController): void {
  const destroy = stream._destroy;
  stream._destroy = function (error, callback) {
    controller.abort();
    destroy.call(this, error, callback);
  };
}

/** 读取统一格式的前缀，用于摘要、线程名和项目匹配。 */
export async function readCodexHistoryPrefix(filePath: string, maxBytes: number, firstLine = false): Promise<string> {
  const source = await openCodexHistorySource(filePath);
  try { return (await source.prefix(maxBytes, firstLine)).toString("utf8").replace(/^\uFEFF/, ""); }
  finally { await source.close(); }
}

/** 首行可能包含很长的指令，摘要前缀截断时只补读首行，不扩大缓存。 */
export async function parseCodexHistoryHeader(filePath: string, prefix: string) {
  const first = prefix.split(/\r?\n/).find(Boolean)?.trim();
  if (!first) return null;
  try { return JSON.parse(first); } catch {
    if (prefix.includes("\n")) return null;
    try { return JSON.parse(await readCodexHistoryPrefix(filePath, 1024 * 1024, true)); }
    catch { return null; }
  }
}
