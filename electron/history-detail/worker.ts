// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import { HistoryDetailStore, inspectHistoryIndex } from "./store";
import { openCodexHistoryStream } from "../codexRollout";
import { isSameHistoryFileIdentity } from "../codexHistoryStorage";
import { DETAIL_MAX_RECORD_BYTES, DETAIL_MAX_SOURCE_BYTES } from "./contracts";
import { fileURLToPath } from "node:url";
import { assertHistoryResourceVersion } from "./source-version";

const port = (process as any).parentPort || {
  /** 允许测试通过真正的 Node 子进程验证同一服务入口。 */
  on: (_event: string, listener: (event: any) => void) => process.on("message", (data) => listener({ data })),
  /** 通过 Node 的进程通道返回测试结果。 */
  postMessage: (data: any) => process.send?.(data),
};
const stores = new Map<string, HistoryDetailStore>();
const controllers = new Map<string, AbortController>();
const cancelled = new Set<string>();
let serial = Promise.resolve();
let activeRequest = "";
const queued = new Set<string>();
let lastRecord: { key: string; record: any } | undefined;
let recordTimer: ReturnType<typeof setTimeout> | undefined;
let logicalCursor: { key: string; stream: any; iterator: AsyncIterator<Buffer>; offset: number; rest: Buffer } | undefined;

/** 保留一个有限读取游标，顺序滚动压缩或继承历史时继续前进，不为每图重解整个前缀。 */
async function readLogicalRecord(source: string, dependencies: any, locator: any): Promise<any> {
  const key = JSON.stringify([source, dependencies]);
  if (!logicalCursor || logicalCursor.key !== key || logicalCursor.offset > locator.offset) {
    logicalCursor?.stream.destroy();
    const stream = await openCodexHistoryStream(source, 64 * 1024, { rawBytes: true, maxBytes: DETAIL_MAX_SOURCE_BYTES });
    logicalCursor = { key, stream, iterator: stream[Symbol.asyncIterator](), offset: 0, rest: Buffer.alloc(0) };
  }
  const cursor = logicalCursor;
  const output = Buffer.allocUnsafe(locator.length);
  let copied = 0;
  while (copied < output.length) {
    if (!cursor.rest.length) {
      const chunk = await cursor.iterator.next();
      if (chunk.done) throw new Error("图片来源记录被截断");
      cursor.rest = chunk.value;
    }
    const skip = Math.min(cursor.rest.length, Math.max(0, locator.offset - cursor.offset));
    cursor.rest = cursor.rest.subarray(skip); cursor.offset += skip;
    if (cursor.offset < locator.offset) continue;
    const count = Math.min(cursor.rest.length, output.length - copied);
    cursor.rest.copy(output, copied, 0, count);
    cursor.rest = cursor.rest.subarray(count); cursor.offset += count; copied += count;
  }
  return JSON.parse(output.toString("utf8").replace(/^\uFEFF/, ""));
}

/** 仅读取目标图片所在记录；普通文件直接定位，压缩或继承源复用统一逻辑流。 */
async function readResource(args: any): Promise<{ buffer: Buffer; mime: string }> {
  const { source, locator, dependencies } = args;
  if (dependencies) await assertHistoryResourceVersion(dependencies, args.prefix);
  if (locator?.localPath) {
    const localPath = /^file:/i.test(locator.localPath) ? fileURLToPath(locator.localPath) : locator.localPath;
    const handle = await fs.promises.open(localPath, "r");
    try {
      const stat = await handle.stat();
      if (locator.fileVersion) {
        const [dev, ino, size, mtimeMs, ctimeMs] = locator.fileVersion;
        if (!isSameHistoryFileIdentity(stat, { dev, ino }) || stat.size !== size || stat.mtimeMs !== mtimeMs || stat.ctimeMs !== ctimeMs)
          throw new Error("本地图片读取前已改变");
      }
      if (!stat.isFile() || stat.size > DETAIL_MAX_RECORD_BYTES) throw new Error("本地图片超过安全读取预算");
      const buffer = Buffer.allocUnsafe(stat.size);
      let read = 0;
      while (read < buffer.length) {
        const result = await handle.read(buffer, read, buffer.length - read, read);
        if (!result.bytesRead) throw new Error("本地图片读取期间被截断");
        read += result.bytesRead;
      }
      const after = await handle.stat();
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw new Error("本地图片读取期间发生改变，请重试");
      return { buffer, mime: locator.mime };
    } finally { await handle.close(); }
  }
  if (!locator || locator.length > DETAIL_MAX_RECORD_BYTES) throw new Error("图片来源或单条记录预算无效");
  let record: any;
  const recordKey = JSON.stringify([source, dependencies, locator.offset, locator.length]);
  if (lastRecord?.key === recordKey) record = lastRecord.record;
  else if (dependencies?.length === 1 && !/\.zst$/i.test(source)) {
    const handle = await fs.promises.open(source, "r");
    try {
      const buffer = Buffer.allocUnsafe(locator.length);
      let read = 0;
      while (read < buffer.length) {
        const result = await handle.read(buffer, read, buffer.length - read, locator.offset + read);
        if (!result.bytesRead) throw new Error("图片来源记录被截断");
        read += result.bytesRead;
      }
      record = JSON.parse(buffer.toString("utf8").replace(/^\uFEFF/, ""));
    } finally { await handle.close(); }
  } else {
    record = await readLogicalRecord(source, dependencies, locator);
  }
  await assertHistoryResourceVersion(dependencies, args.prefix);
  lastRecord = { key: recordKey, record };
  if (recordTimer) clearTimeout(recordTimer);
  recordTimer = setTimeout(() => { lastRecord = undefined; logicalCursor?.stream.destroy(); logicalCursor = undefined; }, 10000);
  recordTimer.unref();
  let value = record;
  for (const key of JSON.parse(locator.pointer)) value = typeof key === "object" && key.json ? JSON.parse(value) : value?.[key];
  if (typeof value !== "string") throw new Error("图片来源内容已改变");
  const match = value.match(/^data:(image\/[^;,]+)[^,]*,(.*)$/is);
  const encoded = match ? match[2] : value;
  const buffer = match && !/;base64,/i.test(value)
    ? Buffer.from(decodeURIComponent(encoded), "utf8") : Buffer.from(encoded, "base64");
  if (!buffer.length) throw new Error("图片资源为空");
  return { buffer, mime: locator.mime };
}

/** 在单独进程生成派生图片；并发和输入像素限制在解码前生效。 */
async function image(args: any): Promise<any> {
  const sharp = require("sharp");
  sharp.cache({ memory: 16, files: 0, items: 16 });
  sharp.concurrency(1);
  /** 本地图即使只请求原始字节，也解码首帧以识别有完整文件头的坏图。 */
  async function prepare() {
    const { buffer, mime } = await readResource(args);
    const input = sharp(buffer, { pages: 1, limitInputPixels: 64 * 1024 * 1024, sequentialRead: true, failOn: "error" });
    const metadata = await input.metadata();
    if (!metadata.width || !metadata.height) throw new Error("原图尺寸无效");
    const original = args.size === "original";
    const edge = args.size === "preview" ? 1600 : 160;
    const preview = (!original || args.locator.localPath)
      ? await input.resize(edge, edge, { fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer()
      : undefined;
    const detectedMime = metadata.format === "svg" ? "image/svg+xml" : metadata.format ? `image/${metadata.format}` : mime;
    return { bytes: original ? buffer : preview!, mime: original ? detectedMime : "image/webp", metadata };
  }
  const { bytes, mime, metadata } = await prepare().catch((error) => {
    if (args.locator.localPath && error.code !== "ENOENT" && error.code !== "ENOTDIR")
      throw Object.assign(new Error(String(error.message || error)), { code: "HISTORY_IMAGE_SOURCE" });
    throw error;
  });
  const output = path.join(args.directory, `${args.id}-${args.size}.bin`);
  fs.mkdirSync(args.directory, { recursive: true });
  fs.writeFileSync(`${output}.tmp`, bytes);
  fs.renameSync(`${output}.tmp`, output);
  const result = { path: output, mime, bytes: bytes.length, width: metadata.width, height: metadata.height };
  if (args.size !== "original") fs.writeFileSync(`${output}.json`, JSON.stringify(result));
  return result;
}

/** 处理单个有界请求；正文和图片由不同服务进程接收。 */
async function dispatch(command: string, args: any): Promise<any> {
  if (command === "validate") { await assertHistoryResourceVersion(args.dependencies, args.prefix); return true; }
  if (command === "diagnostics") return { memory: process.memoryUsage(), maxRssKiB: process.resourceUsage().maxRSS, stores: stores.size };
  if (command === "image") return image(args);
  if (command === "inspect") return inspectHistoryIndex(args.directory, args.normalize, args.verifySource);
  if (command === "open" || command === "build" || command === "read") {
    let store = stores.get(args.token);
    const controller = new AbortController();
    controllers.set(args.token, controller);
    try {
      if (!store) store = new HistoryDetailStore(args.directory, args.source, args.previousDirectory, args.indexBytes, args.provider, command === "read");
      const snapshot = command === "read" ? await store.read(args.allowPrefix, controller.signal) : await store.open(controller.signal);
      if (command !== "build") stores.set(args.token, store);
      else {
        store.close(); store = undefined;
        // 发布前用独立只读连接确认提交结果已能读取。
        if (!(await inspectHistoryIndex(args.directory, false, false)).complete) throw new Error("历史索引提交后无法读取");
      }
      return snapshot;
    }
    catch (error) { store?.close(); stores.delete(args.token); throw error; }
    finally { controllers.delete(args.token); }
  }
  const store = stores.get(args.token);
  if (command === "close") { store?.close(); stores.delete(args.token); return true; }
  if (!store) throw new Error("历史服务会话已释放");
  if (command === "query") return store.query(args.query, args.token);
  if (command === "page") return store.page(args.queryId, args.indices, args.token);
  if (command === "findFileReferences") return store.findFileReferences(args.relativePaths);
  if (command === "resource") return store.resource(args.id);
  if (command === "text") {
    const output = path.join(args.directory, `${args.requestId}.txt`);
    const fd = fs.openSync(output, "wx");
    let bytes = Buffer.byteLength(args.header);
    try {
      fs.writeSync(fd, args.header);
      for (const chunk of store.textChunks(args.filter)) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 256 * 1024 * 1024) throw new Error("完整文本输出超过磁盘预算");
        fs.writeSync(fd, chunk);
      }
      return { path: output, bytes: fs.statSync(output).size };
    } catch (error) { fs.closeSync(fd); fs.rmSync(output, { force: true }); throw error; }
    finally { try { fs.closeSync(fd); } catch {} }
  }
  throw new Error("未知的历史服务请求");
}

/** 使用相同的进程协议返回正文和路径查询结果。 */
async function reply(data: any): Promise<void> {
  try { port.postMessage({ id: data.id, ok: true, value: await dispatch(data.command, data.args) }); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    port.postMessage({ id: data.id, ok: false, error: String((error as Error)?.message || error), code });
  }
}

port.on("message", ({ data }: any) => {
  if (data.command === "cancel") {
    if (queued.has(data.args.requestId) || activeRequest === data.args.requestId) cancelled.add(data.args.requestId);
    if (activeRequest === data.args.requestId) controllers.get(data.args.token)?.abort();
    return;
  }
  // 路径查询会主动让出执行机会，避免占住正文的串行队列。
  if (data.command === "findFileReferences") {
    void reply(data);
    return;
  }
  queued.add(data.id);
  serial = serial.then(async () => {
    queued.delete(data.id);
    if (cancelled.delete(data.id)) {
      port.postMessage({ id: data.id, ok: false, error: "历史请求已取消" });
      return;
    }
    activeRequest = data.id;
    try { await reply(data); }
    finally { cancelled.delete(data.id); activeRequest = ""; }
  });
});
