// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import path from "node:path";
import { setImmediate as yieldToLoop } from "node:timers/promises";
import { CACHE_ID, CHECKPOINT_LIFETIME, ensureCacheRoot, readCacheGroup, readCacheValue, writeCacheValue } from "./cache-layout";
import type { HistoryDiskCache } from "./disk-cache";
import type { HistoryIndexInspection } from "./contracts";

/** 持有应用配置单实例锁时，迁移只访问当前配置的旧缓存。 */
export class HistoryCacheMigration {
  private closed = false;
  private active = new Map<string, Promise<void>>();
  private fallback = new Map<string, string>();

  /** 正文数据库的校验在后台执行，文件转移遵守与回收相同的使用权。 */
  constructor(private disk: HistoryDiskCache, private inspect: (directory: string, normalize?: boolean, verifySource?: boolean) => Promise<HistoryIndexInspection>, private changed: () => void) {}

  /** 已停止后保留迁移记录，下次启动可以继续处理。 */
  stop(): void { this.closed = true; }

  /** 冷开时优先处理目标会话，启动任务与用户打开共用同一份迁移。 */
  open(key: string, hint: string): Promise<void> {
    const running = this.active.get(key);
    if (running) return running;
    const next = this.move(key, hint).finally(() => { this.active.delete(key); });
    this.active.set(key, next);
    return next;
  }

  /** 仅接手与当前来源版本相同、可以继续的旧检查点。 */
  async resume(key: string, version: string): Promise<void> {
    await this.active.get(key);
    await this.move(key, version, true);
  }

  /** 先准备可复用索引，再分批处理旧版孤立目录与残留指针。 */
  async run(): Promise<void> {
    const { root, legacy } = this.disk;
    if (!await ensureCacheRoot(legacy)) return;
    const state = await this.disk.run(() => this.disk.scan(legacy));
    const pointers = new Map([...state.pointers].map(([key, directory]) => [path.basename(directory), key]));
    const current = await this.disk.run(() => this.disk.scan(root));
    const recent = [...state.groups].sort((a, b) => b.time - a.time);
    const ids = new Set([...pointers.keys(), ...current.groups.map((group) => path.basename(group.directory))]);
    for (const group of recent) {
      if (this.closed) return;
      const id = path.basename(group.directory);
      if (!group.safe || ids.has(id) || !group.indexed) continue;
      // 旧指针可能指向最后一次中断，优先发现同源最近的完整版本。
      const item = await this.inspect(group.directory, false, false).catch(() => undefined);
      if (!item?.complete || !item.source) continue;
      for (const key of [item.source, group.source].filter(Boolean) as string[]) if (!this.fallback.has(key)) this.fallback.set(key, id);
      await yieldToLoop();
    }
    const intents = await ensureCacheRoot(root) ? await fs.readdir(root) : [];
    for (const file of intents.filter((name) => /^[a-f0-9]{64}\.move\.json$/.test(name))) {
      if (this.closed) return;
      const id = await readCacheValue(path.join(root, file));
      if (id) await this.open(file.slice(0, 64), id).catch(() => {});
      else await this.disk.run(() => fs.unlink(path.join(root, file)).catch(() => {}));
    }
    for (const [id, key] of pointers) {
      if (this.closed) return;
      await this.open(key, id).catch(() => {});
      await yieldToLoop();
    }
    for (const [key, id] of this.fallback) {
      if (this.closed) return;
      await this.open(key, id).catch(() => {});
      await yieldToLoop();
    }
    const retained = new Set<string>();
    for (const group of recent) {
      if (this.closed) return;
      if (!group.safe) continue;
      const id = path.basename(group.directory);
      await this.disk.run(async () => {
        if (this.disk.isHeld(group.directory) || !await readCacheGroup(group.directory)) return;
        const key = pointers.get(id);
        if (key && await readCacheValue(path.join(root, `${key}.move.json`)) === id) return;
        if (key && Date.now() - group.time < CHECKPOINT_LIFETIME && !retained.has(key)) {
          const meta = await this.inspect(group.directory).catch(() => undefined);
          if (meta?.resumable || meta?.deferred) { retained.add(key); return; }
        }
        if (await this.disk.removeDirectory(group.directory, state.pointers)) this.changed();
      });
      await yieldToLoop();
    }
    await this.disk.run(async () => { await this.disk.removeDangling(legacy, await this.disk.scan(legacy)); });
  }

  /** 从已提交的旧索引迁移完整版本，暂存和失败都用同一条迁移记录恢复。 */
  private async move(key: string, hint: string, checkpoint = false): Promise<void> {
    if (this.closed || !CACHE_ID.test(key) || !CACHE_ID.test(hint)) return;
    const { root, legacy } = this.disk;
    if (!await ensureCacheRoot(legacy)) return;
    const pointer = path.join(legacy, `${key}.latest.json`);
    const intent = path.join(root, `${key}.move.json`);
    const resume = await ensureCacheRoot(root) ? await readCacheValue(intent) : undefined;
    const pointed = await readCacheValue(pointer);
    for (const id of new Set(checkpoint ? [hint] : [resume, hint, pointed, this.fallback.get(key)])) {
      if (this.closed || !id) continue;
      const from = path.join(legacy, id);
      const to = path.join(root, id);
      // 迁移与打开共用同一个文件队列，持有数据库连接的目录不会被覆盖。
      const moved = await this.disk.run(async () => {
        const existing = await this.disk.latest(key);
        if (!checkpoint && existing && existing !== to) return false;
        const old = await readCacheGroup(from);
        let staged = resume === id ? await readCacheGroup(to) : undefined;
        if (!old && !staged) {
          if (resume === id) await fs.unlink(intent).catch(() => {});
          return existing === to;
        }
        if (old && (!old.safe || !old.indexed) || staged && !staged.safe) return false;
        if (this.disk.isHeld(from) || this.disk.isHeld(to)) return false;
        const source = old ?? staged!;
        const meta = await this.inspect(source.directory).catch(() => undefined);
        const canMove = (value?: HistoryIndexInspection) => checkpoint ? !!value?.resumable : !!value?.complete && (value.valid || value.deferred);
        if (!canMove(meta)) {
          if (!old && staged && await this.disk.removeDirectory(to)) await fs.unlink(intent).catch(() => {});
          return false;
        }
        if (old && staged && !canMove(await this.inspect(to).catch(() => undefined))) {
          if (!await this.disk.removeDirectory(to)) return false;
          staged = undefined;
        }
        await ensureCacheRoot(root, true);
        if (!staged && await readCacheGroup(to)) return false;
        const current = await this.disk.scan(root);
        const journalBytes = [...(staged ?? source).files].reduce((sum, [file, size]) => sum + (/index\.sqlite-(?:wal|journal)$/.test(file) ? size : 0), 0);
        if (!await this.disk.fitTransfer(current, (staged ? 0 : source.bytes) + journalBytes, journalBytes, to)) {
          if (old && staged && await this.disk.removeDirectory(to)) await fs.unlink(intent).catch(() => {});
          return false;
        }
        await writeCacheValue(intent, id);
        try {
          if (old && !staged) {
            try { await fs.rename(from, to); }
            catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
              if (!await this.disk.fitTransfer(current, source.bytes + journalBytes, source.bytes + journalBytes, to)) { await fs.unlink(intent); return false; }
              await fs.mkdir(to);
              for (const file of source.files.keys()) {
                const dest = path.join(to, path.relative(from, file));
                await fs.mkdir(path.dirname(dest), { recursive: true });
                await fs.copyFile(file, dest, fs.constants.COPYFILE_EXCL);
              }
            }
          }
          const verified = await this.inspect(to, true);
          if (!canMove(verified)) throw new Error("历史缓存迁移后校验失败");
          await writeCacheValue(path.join(to, "source.json"), key);
          if (verified.deferred) await fs.writeFile(path.join(to, "deferred"), "", { flag: "wx" }).catch((error) => { if (error.code !== "EEXIST") throw error; });
          if (!checkpoint) await writeCacheValue(path.join(root, `${key}.latest.json`), id);
          if (old && !await this.disk.removeDirectory(from, new Map([[key, from]]))) return true;
          if (pointed === id) await fs.unlink(pointer).catch(() => {});
          await fs.unlink(intent).catch(() => {});
          this.changed();
          return true;
        } catch (error) {
          // 跨卷中断保留旧库；同卷移动后保留记录和新目录供下次验证。
          if (await readCacheGroup(from) && await this.disk.removeDirectory(to)) await fs.unlink(intent).catch(() => {});
          throw error;
        }
      });
      if (moved) return;
    }
  }
}
