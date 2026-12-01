import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { disk, readJson, rejectReparsePointsAsync, safeRelative, statPath, UpdateFailure, updateFailure, writeJson } from "./files";
import { OFFICIAL_RELEASES, portableName, UPDATE_VERSION, type UpdateAsset } from "./types";
import { runUpdateCheck } from "./verification";

/** 验证官方仓库、精确标签、附件名称、地址、长度与 SHA-256。 */
export async function resolveAsset(version: string, fetcher = fetch, signal?: AbortSignal): Promise<UpdateAsset> {
  if (!UPDATE_VERSION.test(version)) throw new UpdateFailure("incompatible_package");
  const tag = `v${version}`;
  const api = "https://api.github.com/repos/lulu-sk/CodexFlow/releases";
  const name = portableName(version) + ".zip";
  const url = `${OFFICIAL_RELEASES}/download/${tag}/${name}`;
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetcher(`${api}/tags/${tag}`, {
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new UpdateFailure(response.status === 404 ? "not_found" : "network", String(response.status));
  }
  const release = await response.json();
  const assets = Array.isArray(release?.assets) ? release.assets.filter((asset: any) => asset?.name === name) : [];
  const asset = assets[0];
  if (release?.tag_name !== tag || release?.draft !== false || release?.html_url !== `${OFFICIAL_RELEASES}/tag/${tag}`
    || !release?.url?.startsWith?.(`${api}/`) || assets.length !== 1 || asset.browser_download_url !== url
    || asset.state !== "uploaded" || !Number.isSafeInteger(asset.size) || asset.size <= 0
    || typeof asset.digest !== "string" || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) {
    throw new UpdateFailure("incompatible_package", "GitHub Release");
  }
  return { url, size: asset.size, digest: asset.digest.slice(7).toLowerCase() };
}

/** 人工追踪 HTTPS 重定向，每一跳都限制在 GitHub 官方附件主机。 */
export async function fetchOfficialAttachment(input: string | URL | Request, options?: RequestInit): Promise<Response> {
  let url = new URL(String(input));
  for (let count = 0; count < 5; count++) {
    if (url.protocol !== "https:" || url.port || url.username || url.password
      || !["github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"].includes(url.hostname)) {
      throw new UpdateFailure("incompatible_package", "GitHub attachment redirect");
    }
    const response = await fetch(url, { ...options, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) break;
    url = new URL(location, url);
  }
  throw new UpdateFailure("network", "GitHub attachment redirect");
}

/** 分块读取完整附件，保持事件循环可用并响应下载取消。 */
export async function matchesAsset(file: string, asset: Pick<UpdateAsset, "size" | "digest">, signal?: AbortSignal): Promise<boolean> {
  signal?.throwIfAborted();
  const stat = statPath(file);
  if (!stat?.isFile() || stat.size !== asset.size) return false;
  await rejectReparsePointsAsync([file], signal);
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of disk.createReadStream(file, { highWaterMark: 256 * 1024, signal })) {
    size += chunk.length;
    if (size > asset.size) return false;
    hash.update(chunk);
  }
  signal?.throwIfAborted();
  return size === asset.size && hash.digest("hex") === asset.digest;
}

/** 下载并续传同一官方摘要对应的附件，只有完整校验后才发布 zip。 */
export async function downloadAsset(options: {
  asset: UpdateAsset; zip: string; signal: AbortSignal;
  onProgress?: (received: number, bytesPerSec: number) => void; onVerify?: () => void;
  log?: (line: string) => void; fetcher?: typeof fetch; idleMs?: number; retries?: number;
}): Promise<void> {
  const { asset, zip, signal, onProgress, onVerify, log, fetcher = fetchOfficialAttachment, idleMs = 30_000, retries = 3 } = options;
  const part = zip + ".part";
  const meta = part + ".json";
  await rejectReparsePointsAsync([path.dirname(zip), zip, part, meta], signal);
  if (await matchesAsset(zip, asset, signal)) {
    onVerify?.();
    return;
  }
  disk.rmSync(zip, { force: true });
  const stored = readJson(meta) as UpdateAsset | undefined;
  if (stored?.digest !== asset.digest || stored.size !== asset.size || stored.url !== asset.url) {
    disk.rmSync(part, { force: true });
    writeJson(meta, asset);
  }
  let resetRange = false;
  let attempt = 0;
  while (attempt <= retries) {
    signal.throwIfAborted();
    let start = statPath(part)?.size ?? 0;
    if (start >= asset.size) {
      if (await matchesAsset(part, asset, signal)) break;
      disk.rmSync(part);
      start = 0;
    }
    checkSpace(path.dirname(zip), asset.size - start);
    const idle = new AbortController();
    const activeSignal = AbortSignal.any([signal, idle.signal]);
    let timer: ReturnType<typeof setTimeout>;
    /** 每收到数据就重置空闲计时，允许低速连接继续下载。 */
    function armTimeout() {
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), idleMs);
    }
    armTimeout();
    try {
      log?.(`request attempt=${attempt + 1} offset=${start} size=${asset.size}`);
      const headers: Record<string, string> = { "Accept-Encoding": "identity" };
      if (start) headers.Range = `bytes=${start}-`;
      const response = await fetcher(asset.url, { headers, signal: activeSignal });
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") ?? "");
      const validRange = !!range && start > 0 && Number(range[1]) === start
        && Number(range[2]) === asset.size - 1 && Number(range[3]) === asset.size;
      if (response.status === 416 || (response.status === 206 && !validRange)) {
        await response.body?.cancel();
        if (await matchesAsset(part, asset, signal)) break;
        if (resetRange) throw new UpdateFailure("corrupt");
        resetRange = true;
        disk.rmSync(part, { force: true });
        continue;
      }
      if ((response.status !== 200 && response.status !== 206) || !response.body) {
        await response.body?.cancel();
        throw new UpdateFailure(response.status === 404 ? "not_found" : "network", String(response.status));
      }
      if (response.status === 200) start = 0;
      const file = await disk.promises.open(part, start ? "r+" : "w");
      const reader = response.body.getReader();
      let received = start;
      const begin = Date.now();
      let lastProgress = 0;
      try {
        onProgress?.(received, 0);
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          armTimeout();
          if (received + value.byteLength > asset.size) throw new UpdateFailure("corrupt");
          const { bytesWritten } = await file.write(value, 0, value.byteLength, received);
          if (bytesWritten !== value.byteLength) throw new UpdateFailure("disk_full");
          received += bytesWritten;
          const now = Date.now();
          if (now - lastProgress >= 200) {
            lastProgress = now;
            onProgress?.(received, (received - start) * 1000 / Math.max(1, now - begin));
          }
        }
        await file.sync();
      } finally {
        await file.close();
        void reader.cancel().catch(() => {});
      }
      if (received !== asset.size) throw new UpdateFailure("corrupt");
      log?.(`received=${received} elapsedMs=${Date.now() - begin}`);
      break;
    } catch (error) {
      signal.throwIfAborted();
      const failure = updateFailure(error, "network");
      if (failure.code === "corrupt") disk.rmSync(part, { force: true });
      if (failure.code !== "network" || attempt === retries) throw failure;
      log?.(`retry offset=${statPath(part)?.size ?? 0} idle=${idle.signal.aborted}`);
      await delay(350 * ++attempt, undefined, { signal });
    } finally {
      clearTimeout(timer!);
      idle.abort();
    }
  }
  onVerify?.();
  if (!await matchesAsset(part, asset, signal)) {
    disk.rmSync(part, { force: true });
    throw new UpdateFailure("corrupt");
  }
  signal.throwIfAborted();
  disk.renameSync(part, zip);
  disk.rmSync(meta, { force: true });
}

/** 检查同卷暂存与目标复制需要的可用空间。 */
export function checkSpace(folder: string, needed: number): void {
  const stat = disk.statfsSync(folder, { bigint: true });
  if (stat.bavail * stat.bsize < BigInt(needed)) throw new UpdateFailure("disk_full");
}

/** 验证可改写的 ZIP 附加属性，拒绝会替换文件名、类型或数据尺寸的扩展。 */
function validExtra(extra: Buffer): boolean {
  for (let pos = 0; pos < extra.length;) {
    if (pos + 4 > extra.length) return false;
    const type = extra.readUInt16LE(pos);
    const size = extra.readUInt16LE(pos + 2);
    if (![0x000a, 0x5455, 0x7875].includes(type) || pos + 4 + size > extra.length) return false;
    pos += 4 + size;
  }
  return true;
}

/** 交叉核对官方 ZIP 的中央目录和本地文件头，在 tar 写入之前拒绝路径和链接。 */
export function inspectZip(zip: string): number {
  const fd = disk.openSync(zip, "r");
  /** 精确读取指定位置的 ZIP 字段，短读视为归档损坏。 */
  const read = (size: number, position: number) => {
    const data = Buffer.alloc(size);
    if (position < 0 || disk.readSync(fd, data, 0, size, position) !== size) throw new UpdateFailure("extract_failed");
    return data;
  };
  try {
    const size = disk.fstatSync(fd).size;
    const tail = read(Math.min(65_557, size), Math.max(0, size - 65_557));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0 || end + 22 > tail.length || end + 22 + tail.readUInt16LE(end + 20) !== tail.length
      || tail.readUInt32LE(end + 4) !== 0) throw new UpdateFailure("extract_failed");
    // shortcut: 绿色发版附件使用单卷标准 ZIP；超过 ZIP32 上限时升级此协议检查。
    const count = tail.readUInt16LE(end + 10);
    const length = tail.readUInt32LE(end + 12);
    const offset = tail.readUInt32LE(end + 16);
    if (!count || count >= 0xffff || count !== tail.readUInt16LE(end + 8) || length > 16 * 1024 * 1024
      || offset + length !== size - tail.length + end) throw new UpdateFailure("extract_failed");
    const central = read(length, offset);
    const entries = new Map<string, boolean>();
    const ranges: [number, number][] = [];
    let total = 0;
    let pos = 0;
    for (let index = 0; index < count; index++) {
      if (pos + 46 > length || central.readUInt32LE(pos) !== 0x02014b50) throw new UpdateFailure("extract_failed");
      const flags = central.readUInt16LE(pos + 8);
      const method = central.readUInt16LE(pos + 10);
      const compressed = central.readUInt32LE(pos + 20);
      const expanded = central.readUInt32LE(pos + 24);
      const nameBytes = central.readUInt16LE(pos + 28);
      const extraBytes = central.readUInt16LE(pos + 30);
      const comment = central.readUInt16LE(pos + 32);
      const attributes = central.readUInt32LE(pos + 38);
      const localOffset = central.readUInt32LE(pos + 42);
      const mode = (attributes >>> 16) & 0xf000;
      const next = pos + 46 + nameBytes + extraBytes + comment;
      const encoded = central.subarray(pos + 46, pos + 46 + nameBytes);
      const raw = encoded.toString("utf8");
      const dir = raw.endsWith("/");
      const name = dir ? raw.slice(0, -1) : raw;
      const key = name.toLowerCase();
      if (next > length || !encoded.equals(Buffer.from(raw, "utf8")) || !safeRelative(name) || entries.has(key)
        || (flags & ~0x80e) || (method !== 0 && method !== 8) || central.readUInt16LE(pos + 34) !== 0
        || (attributes & 0x400) || (mode !== 0 && mode !== (dir ? 0x4000 : 0x8000)) || (!dir && (attributes & 0x10))
        || (dir && expanded !== 0) || !validExtra(central.subarray(pos + 46 + nameBytes, next - comment))) {
        throw new UpdateFailure("extract_failed", name);
      }
      const local = read(30, localOffset);
      const localExtra = local.readUInt16LE(28);
      const dataEnd = localOffset + 30 + nameBytes + localExtra + compressed;
      if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) !== flags
        || local.readUInt16LE(8) !== method || local.readUInt16LE(26) !== nameBytes || dataEnd > offset
        || !read(nameBytes, localOffset + 30).equals(encoded)
        || !validExtra(read(localExtra, localOffset + 30 + nameBytes))) throw new UpdateFailure("extract_failed", name);
      let entryEnd = dataEnd;
      if (flags & 8) {
        const descriptor = read(12, dataEnd);
        const hasSignature = descriptor.readUInt32LE(0) === 0x08074b50;
        const values = hasSignature ? read(12, dataEnd + 4) : descriptor;
        if (values.readUInt32LE(0) !== central.readUInt32LE(pos + 16)
          || values.readUInt32LE(4) !== compressed || values.readUInt32LE(8) !== expanded) throw new UpdateFailure("extract_failed", name);
        entryEnd += hasSignature ? 16 : 12;
      } else if (local.readUInt32LE(14) !== central.readUInt32LE(pos + 16)
        || local.readUInt32LE(18) !== compressed || local.readUInt32LE(22) !== expanded) throw new UpdateFailure("extract_failed", name);
      ranges.push([localOffset, entryEnd]);
      entries.set(key, dir);
      total += expanded;
      pos = next;
    }
    for (const entry of entries.keys()) {
      const parts = entry.split("/");
      for (let n = 1; n < parts.length; n++) {
        if (entries.get(parts.slice(0, n).join("/")) === false) throw new UpdateFailure("extract_failed", entry);
      }
    }
    ranges.sort((a, b) => a[0] - b[0]);
    if (pos !== length || ranges[0][0] !== 0 || ranges.some(([start, endAt], i) => endAt !== (ranges[i + 1]?.[0] ?? offset) || start >= endAt)) {
      throw new UpdateFailure("extract_failed");
    }
    return total;
  } finally {
    disk.closeSync(fd);
  }
}

/** 仅对已通过预检的归档调用 Windows 系统 tar，限时且使用暂存目录相对路径。 */
export async function extractZip(zip: string, staging: string, signal?: AbortSignal): Promise<void> {
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  try {
    await promisify(execFile)(tar, ["-xf", path.relative(staging, zip)], {
      cwd: staging, windowsHide: true, timeout: 300_000, maxBuffer: 512 * 1024, signal,
    });
    await runUpdateCheck("checkTree", [staging], signal);
  } catch (error) {
    throw updateFailure(error, "extract_failed");
  }
}
