// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import path from "node:path";
import { CACHE_FREE, CACHE_ID, CACHE_LIMIT, CHECKPOINT_LIFETIME, POINTER, ensureCacheRoot, readCacheGroup, readCacheValue, writeCacheValue, type CacheGroup } from "./cache-layout";
import type { DetailCacheInfo, DetailCacheClear, HistoryIndexInspection } from "./contracts";

type Scan = { groups: CacheGroup[]; pointers: Map<string, string>; bytes: number; temporary: string[]; failed: boolean };
type Reservation = { target: number; files: Set<string> };

/** 统一串行处理磁盘额度、使用权、发布和整组回收。 */
export class HistoryDiskCache {
  private tail: Promise<unknown> = Promise.resolve();
  private leases = new Map<string, number>();
  private retired = new Set<string>();
  private removalFailures = new Set<string>();
  private reservations = new Set<Reservation>();
  private touched = new Map<string, number>();

  /** 当前配置的所有引擎共享实际占用、在途额度和所在卷的空间。 */
  constructor(readonly root: string, readonly legacy: string, private changed: () => void = () => {}, private limit = CACHE_LIMIT, private minFree = CACHE_FREE) {}

  /** 每次失败只影响当前操作，后续仍可领取使用权或重试。 */
  run<T>(action: () => Promise<T>): Promise<T> {
    const next = this.tail.then(action, action);
    this.tail = next;
    return next;
  }

  /** 领取整组使用权，保证删除期间新的使用者会等到删除完成。 */
  claim(directory: string): Promise<() => void> {
    return this.run(async () => {
      this.leases.set(directory, (this.leases.get(directory) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        void this.run(async () => {
          const count = this.leases.get(directory)! - 1;
          if (count) this.leases.set(directory, count);
          else {
            this.leases.delete(directory);
            if (this.retired.has(directory)) { await this.removeDirectory(directory); this.changed(); }
          }
        }).catch(() => {});
      };
    });
  }

  /** 使用权的查询与变更在同一个串行流程中完成。 */
  isHeld(directory: string): boolean { return this.leases.has(directory); }

  /** 判断手动清理或替换后的版本是否仍不可作为写入目标。 */
  isRetired(directory: string): boolean { return this.retired.has(directory); }

  /** 只更新成功打开的索引访问时间，两分钟内的重复访问合并。 */
  touch(directory: string): void {
    if (Date.now() - (this.touched.get(directory) || 0) < 120000) return;
    void this.run(async () => {
      if (!this.isHeld(directory) || this.retired.has(directory) || Date.now() - (this.touched.get(directory) || 0) < 120000) return;
      const file = path.join(directory, "access");
      const info = await fs.lstat(file).catch((error) => { if (error.code === "ENOENT") return undefined; throw error; });
      if (!info) await fs.writeFile(file, "", { flag: "wx" });
      else if (info.isFile() && !info.isSymbolicLink()) { const now = new Date(); await fs.utimes(file, now, now); }
      this.touched.set(directory, Date.now());
      if (this.touched.size > 1024) this.touched.delete(this.touched.keys().next().value!);
    }).catch(() => {});
  }

  /** 查询上一次成功发布的索引，从不读取链接指向的文件。 */
  async latest(sourceKey: string): Promise<string | undefined> {
    if (!await ensureCacheRoot(this.root)) return undefined;
    const id = await readCacheValue(path.join(this.root, `${sourceKey}.latest.json`));
    return id && path.join(this.root, id);
  }

  /** 同目录原子发布后回收上一个版本，失败保留旧指针。 */
  publish(sourceKey: string, directory: string, current: () => Promise<boolean>): Promise<boolean> {
    return this.run(async () => {
      const previous = await this.latest(sourceKey);
      if (previous === directory || this.retired.has(directory)) return current();
      if (!await writeCacheValue(path.join(this.root, `${sourceKey}.latest.json`), path.basename(directory), current)) return false;
      if (previous) await this.retire(previous);
      this.changed();
      return true;
    });
  }

  /** 标记已被替换或待手动清理的组，最后一个使用者释放后立即回收。 */
  async retire(directory: string): Promise<void> {
    if (!this.isHeld(directory) && await this.removeDirectory(directory)) return;
    this.retired.add(directory);
    try {
      const stat = await fs.lstat(directory);
      if (stat.isDirectory() && !stat.isSymbolicLink()) await fs.writeFile(path.join(directory, "retired"), "", { flag: "wx" });
    } catch {}
  }

  /** 仅删除当前配置内、无使用者且路径结构经过验证的索引组。 */
  async removeDirectory(directory: string, pointers?: Map<string, string>, measure?: (bytes: number) => void): Promise<boolean> {
    if (this.isHeld(directory) || ![this.root, this.legacy].includes(path.dirname(directory)) || !CACHE_ID.test(path.basename(directory))) return false;
    const root = path.dirname(directory);
    try {
      if (!await ensureCacheRoot(root)) { this.removalFailures.delete(directory); return true; }
      const group = await readCacheGroup(directory);
      if (group && !group.safe) return false;
      if (group) await fs.rm(directory, { recursive: true, force: true, maxRetries: 0 });
      this.retired.delete(directory);
      this.removalFailures.delete(directory);
      this.touched.delete(directory);
      const source = group?.source;
      const keys = pointers ? [...pointers].filter(([, value]) => value === directory).map(([key]) => key) : source ? [source] : [];
      let bytes = group?.bytes ?? 0;
      for (const key of keys) {
        const file = path.join(root, `${key}.latest.json`);
        if (await readCacheValue(file) !== path.basename(directory)) continue;
        const stat = await fs.lstat(file).catch(() => undefined);
        if (stat && await fs.unlink(file).then(() => true, () => false)) bytes += stat.size;
      }
      measure?.(bytes);
      return true;
    } catch { this.removalFailures.add(directory); return false; }
  }

  /** 分批统计当前目录，保留失败和未知条目的可见性。 */
  async scan(root: string, signal?: AbortSignal): Promise<Scan> {
    const result: Scan = { groups: [], pointers: new Map(), bytes: 0, temporary: [], failed: false };
    if (!await ensureCacheRoot(root)) return result;
    const children = await fs.readdir(root, { withFileTypes: true });
    for (let offset = 0; offset < children.length; offset += 8) {
      signal?.throwIfAborted();
      await Promise.all(children.slice(offset, offset + 8).map(async (child) => {
        const file = path.join(root, child.name);
        try {
          if (CACHE_ID.test(child.name)) {
            const group = await readCacheGroup(file, signal);
            if (group) { result.groups.push(group); result.bytes += group.bytes; if (!group.safe) result.failed = true; }
            return;
          }
          const stat = await fs.lstat(file);
          if (!stat.isFile() || stat.isSymbolicLink()) { result.failed = true; return; }
          result.bytes += stat.size;
          const pointer = child.name.match(POINTER);
          if (pointer) {
            const id = await readCacheValue(file);
            if (id) result.pointers.set(pointer[1], path.join(root, id)); else result.temporary.push(file);
          } else if (/^[a-f0-9]{64}\.(?:latest|move)\.json\.[a-f0-9-]{36}\.tmp$/.test(child.name)) result.temporary.push(file);
          else if (!/^[a-f0-9]{64}\.move\.json$/.test(child.name)) result.failed = true;
        } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.failed = true; }
      }));
    }
    signal?.throwIfAborted();
    return result;
  }

  /** 接受的写入只统计未落盘部分，挂起的图片、导出和建库共用总预算。 */
  reserve(bytes: number, directory: string, filenames: string[], signal?: AbortSignal, accountExisting = false): Promise<() => void> {
    return this.run(async () => {
      signal?.throwIfAborted();
      await ensureCacheRoot(this.root, true);
      const state = await this.scan(this.root, signal);
      const files = new Set(filenames.map((name) => path.join(directory, name)));
      const actual = new Map(state.groups.flatMap((group) => [...group.files]));
      /** 只抵扣此任务所负责的文件，其他文件的增长不能消耗本次预留。 */
      const size = (targets: Set<string>) => [...targets].reduce((sum, file) => sum + (actual.get(file) ?? 0), 0);
      const baseline = size(files);
      const growth = Math.max(0, bytes - (accountExisting ? baseline : 0));
      const pending = this.pendingBytes(size);
      const latest = new Set(state.pointers.values());
      let used = state.bytes;
      let free = await this.freeBytes();
      const need = pending + growth;
      const order = state.groups.sort((a, b) => Number(latest.has(a.directory) && !a.retired && !this.retired.has(a.directory)) - Number(latest.has(b.directory) && !b.retired && !this.retired.has(b.directory)) || a.time - b.time);
      for (const group of order) {
        signal?.throwIfAborted();
        if (used + need <= this.limit && free >= this.minFree + need) break;
        if (group.safe) await this.removeDirectory(group.directory, state.pointers, (bytes) => { used -= bytes; free += bytes; });
      }
      signal?.throwIfAborted();
      if (used + need > this.limit) throw new Error("历史派生缓存空间不足，请关闭其他历史详情后重试");
      if (growth > 0 && await this.freeBytes() < this.minFree + need) throw new Error("历史详情所在磁盘空间不足，请释放空间后重试");
      signal?.throwIfAborted();
      const reservation = { target: accountExisting ? bytes : baseline + bytes, files };
      this.reservations.add(reservation);
      return () => { this.reservations.delete(reservation); };
    });
  }

  /** 扣除在途任务已经落盘的文件，防止空间被重复计入。 */
  private pendingBytes(size: (files: Set<string>) => number): number {
    return [...this.reservations].reduce((sum, reservation) => sum + Math.max(0, reservation.target - size(reservation.files)), 0);
  }

  /** 迁移持有文件队列直到提交；同卷移动计入预算，跨卷复制另查物理余量。 */
  async fitTransfer(state: Scan, bytes: number, physicalBytes: number, target: string): Promise<boolean> {
    const actual = new Map(state.groups.flatMap((group) => [...group.files]));
    const pending = this.pendingBytes((files) => [...files].reduce((sum, file) => sum + (actual.get(file) ?? 0), 0));
    if (state.groups.some((group) => group.directory === target && !group.safe) || state.bytes + pending + bytes > this.limit) return false;
    return !physicalBytes || await this.freeBytes() >= this.minFree + pending + physicalBytes;
  }

  /** 在实际写入目录所在卷上复核余量，不能依赖仅按文件大小推算。 */
  async freeBytes(): Promise<number> {
    const stat = await fs.statfs(this.root);
    return stat.bavail * stat.bsize;
  }

  /** 即使旧目录或缓存卷暂不可访问，也返回能确认的占用及失败状态。 */
  async info(): Promise<DetailCacheInfo> {
    return this.run(async () => {
      const [current, old] = await Promise.allSettled([this.scan(this.root), this.scan(this.legacy)]);
      const main = current.status === "fulfilled" ? current.value : undefined;
      const legacy = old.status === "fulfilled" ? old.value : undefined;
      return { path: this.root, bytes: (main?.bytes ?? 0) + (legacy?.bytes ?? 0), legacyBytes: legacy?.bytes ?? 0,
        inUseBytes: main?.groups.reduce((sum, group) => sum + (this.isHeld(group.directory) ? group.bytes : 0), 0) ?? 0,
        retiringBytes: main?.groups.reduce((sum, group) => sum + (group.retired || this.retired.has(group.directory) ? group.bytes : 0), 0) ?? 0,
        failed: !main || !legacy || main.failed || legacy.failed || this.removalFailures.size > 0 };
    });
  }

  /** 手动清理与自动回收共用使用关系，返回这次确实减少的字节数。 */
  clear(allowLegacy: boolean): Promise<DetailCacheClear> {
    return this.run(async () => {
      let releasedBytes = 0, inUseBytes = 0, failed = false;
      for (const root of allowLegacy ? [this.root, this.legacy] : [this.root]) {
        try {
          const state = await this.scan(root);
          failed ||= state.failed;
          for (const group of state.groups) {
            if (this.isHeld(group.directory)) { inUseBytes += group.bytes; await this.retire(group.directory); }
            else if (!group.safe || !await this.removeDirectory(group.directory, state.pointers)) failed = true;
          }
          for (const directory of this.leases.keys()) if (path.dirname(directory) === root && !state.groups.some((group) => group.directory === directory)) await this.retire(directory);
          failed = (await this.removeDangling(root, state)) || failed;
          releasedBytes += Math.max(0, state.bytes - (await this.scan(root)).bytes);
        } catch { failed = true; }
      }
      this.changed();
      return { releasedBytes, inUseBytes, failed };
    });
  }

  /** 清理原子写入残留及没有对应索引组的指针。 */
  async removeDangling(root: string, state: Scan): Promise<boolean> {
    let failed = false;
    const targets = state.temporary.slice();
    for (const [key, directory] of state.pointers) {
      if (!this.isHeld(directory) && !await fs.lstat(directory).catch(() => undefined)) targets.push(path.join(root, `${key}.latest.json`));
    }
    for (const file of targets) await fs.unlink(file).catch((error) => { if (error.code !== "ENOENT") failed = true; });
    return failed;
  }

  /** 空闲回收已替换、过期或无法继续的目录，每次只处理一组。 */
  async collect(inspect: (directory: string) => Promise<HistoryIndexInspection>, stopped: () => boolean): Promise<void> {
    const state = await this.run(() => this.scan(this.root));
    const checkpoints = new Set<string>();
    for (const group of state.groups.sort((a, b) => b.time - a.time)) {
      if (stopped()) return;
      if (!group.safe) continue;
      const published = group.source ? await this.latest(group.source) === group.directory : [...state.pointers.values()].includes(group.directory);
      const retired = group.retired || this.retired.has(group.directory);
      if (!retired && group.indexed && published && !group.deferred) continue;
      if (this.isHeld(group.directory)) continue;
      let item: Awaited<ReturnType<typeof inspect>> | undefined;
      if (!retired && group.indexed && (group.deferred || Date.now() - group.time < CHECKPOINT_LIFETIME)) {
        const release = await this.claim(group.directory);
        try { item = await inspect(group.directory); }
        finally { release(); }
      }
      await this.run(async () => {
        if (this.isHeld(group.directory)) return;
        const current = group.source ? await this.latest(group.source) === group.directory : published;
        if (current && group.indexed && !retired) {
          if (!group.deferred || !item || item.deferred) return;
          if (item.valid) { await fs.unlink(path.join(group.directory, "deferred")).catch(() => {}); return; }
        }
        const key = group.source || item?.source;
        if (key && item?.resumable && !checkpoints.has(key)) { checkpoints.add(key); return; }
        if (await this.removeDirectory(group.directory, state.pointers)) this.changed();
      });
    }
    await this.run(async () => { await this.removeDangling(this.root, await this.scan(this.root)); });
  }
}
