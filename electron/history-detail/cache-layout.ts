// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const CACHE_ID = /^[a-f0-9]{64}$/;
export const POINTER = /^([a-f0-9]{64})\.latest\.json$/;
export const CACHE_LIMIT = 2 * 1024 ** 3;
export const CACHE_FREE = 1024 ** 3;
export const CHECKPOINT_LIFETIME = 24 * 60 * 60 * 1000;

/** 从真实配置位置生成稳定标识，默认缓存位置遵守系统约定。 */
export function historyCacheRoot(profile: string, explicit: boolean, platform = process.platform, env = process.env, home = os.homedir()): string {
  if (explicit) return path.join(profile, "history-detail-v2");
  const base = platform === "win32"
    ? path.win32.isAbsolute(env.LOCALAPPDATA || "") ? env.LOCALAPPDATA! : path.join(home, "AppData", "Local")
    : platform === "darwin" ? path.join(home, "Library", "Caches")
    : path.posix.isAbsolute(env.XDG_CACHE_HOME || "") ? env.XDG_CACHE_HOME! : path.join(home, ".cache");
  // 128 位足以区分配置，也为 Windows 上 SQLite 文件和日志路径保留长度余量。
  return path.join(base, "CodexFlow", "history-detail-v2", cacheHash(platform === "win32" ? profile.toLowerCase() : profile).slice(0, 32));
}

/** 统一生成会话及文件版本标识，兼容旧版索引目录。 */
export function cacheHash(value: string): string { return crypto.createHash("sha256").update(value).digest("hex"); }

/** 缓存根及其父目录只接受普通目录，拒绝联接与符号链接。 */
export async function ensureCacheRoot(root: string, create = false): Promise<boolean> {
  const parent = path.dirname(root);
  if (parent !== root && !await ensureCacheRoot(parent, create)) return false;
  try {
    const info = await fs.lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("历史缓存路径必须是普通目录");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (!create) return false;
    await fs.mkdir(root).catch((reason) => { if (reason.code !== "EEXIST") throw reason; });
    const info = await fs.lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("历史缓存路径必须是普通目录");
  }
  return true;
}

/** 只读缓存生成的普通小文件，兼容旧版可能写入的文件头。 */
export async function readCacheValue(file: string): Promise<string | undefined> {
  try {
    const info = await fs.lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 128) return undefined;
    const value = JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    return typeof value === "string" && CACHE_ID.test(value) ? value : undefined;
  } catch { return undefined; }
}

/** 同目录落盘并原子替换，使崩溃或失败保留前一个成功指针。 */
export async function writeCacheValue(file: string, value: string, current?: () => Promise<boolean>): Promise<boolean> {
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  const handle = await fs.open(temporary, "wx", 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(value), "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    if (current && !await current()) return false;
    await fs.rename(temporary, file);
    return true;
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

export type CacheGroup = { directory: string; bytes: number; time: number; safe: boolean; retired: boolean; deferred: boolean; source?: string; indexed: boolean; files: Map<string, number> };

/** 统计整组实际字节，发现陌生文件或链接时禁止移动与删除。 */
export async function readCacheGroup(directory: string, signal?: AbortSignal): Promise<CacheGroup | undefined> {
  const root = await fs.lstat(directory).catch((error) => { if (error.code === "ENOENT") return undefined; throw error; });
  if (!root) return undefined;
  const group: CacheGroup = { directory, bytes: root.isFile() ? root.size : 0, time: root.mtimeMs, safe: root.isDirectory() && !root.isSymbolicLink(), retired: false, deferred: false, indexed: false, files: new Map() };
  if (!group.safe) return group;
  const entries = await fs.readdir(directory, { withFileTypes: true });
  let access: number | undefined;
  let indexTime: number | undefined;
  for (const entry of entries) {
    signal?.throwIfAborted();
    const file = path.join(directory, entry.name);
    const info = await fs.lstat(file).catch((error) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (!info) continue;
    if (entry.name === "images" && info.isDirectory() && !info.isSymbolicLink()) {
      for (const name of await fs.readdir(file)) {
        signal?.throwIfAborted();
        const image = path.join(file, name);
        const stat = await fs.lstat(image).catch((error) => { if (error.code === "ENOENT") return undefined; throw error; });
        if (!stat) continue;
        if (!stat.isFile() || stat.isSymbolicLink() || !/^(?:[a-f0-9]{64}|[a-f0-9-]{36})-(?:thumb|preview|original)\.bin(?:\.tmp|\.json)?$/.test(name)) group.safe = false;
        if (stat.isFile()) { group.bytes += stat.size; group.files.set(image, stat.size); }
      }
      continue;
    }
    if (!info.isFile() || info.isSymbolicLink()) { group.safe = false; continue; }
    group.bytes += info.size;
    group.files.set(file, info.size);
    if (entry.name === "index.sqlite") { group.indexed = true; indexTime = info.mtimeMs; }
    else if (entry.name === "access") access = info.mtimeMs;
    else if (entry.name === "retired") group.retired = true;
    else if (entry.name === "deferred") group.deferred = true;
    else if (entry.name === "source.json") group.source = await readCacheValue(file);
    else if (!/^(?:index\.sqlite-(?:wal|shm|journal)|[a-f0-9-]{36}\.txt|source\.json\.[a-f0-9-]{36}\.tmp)$/.test(entry.name)) group.safe = false;
  }
  group.time = access ?? indexTime ?? root.mtimeMs;
  return group;
}
