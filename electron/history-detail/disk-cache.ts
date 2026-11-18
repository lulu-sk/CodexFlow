// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import path from "node:path";

/** 派生文件共享磁盘预算，活跃数据库和正在传输的图片不会被清理。 */
export class HistoryDiskCache {
  private sequence: Promise<unknown> = Promise.resolve();
  private reserved = 0;
  private pinned = new Map<string, number>();
  /** 根目录只能由服务指定；默认最多保留四 GiB 可重建数据。 */
  constructor(private root: string, private activeDirectories: () => Set<string>, private maxBytes = 4 * 1024 ** 3) {}

  /** 引用计数保护同一文件的多个读取者，任何一个结束都不会误删其他人的文件。 */
  pin(file: string): () => void {
    this.pinned.set(file, (this.pinned.get(file) || 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.pinned.get(file) || 1) - 1;
      if (count) this.pinned.set(file, count); else this.pinned.delete(file);
    };
  }

  /** 串行预留本次最大写入空间，容量不足时先淘汰旧派生数据。 */
  reserve(bytes: number, signal?: AbortSignal, existingIndex?: string): Promise<() => void> {
    /** 等当前文件操作完成后再响应取消，释放保护时不留下仍在运行的清理。 */
    const checkCancelled = () => { if (signal?.aborted) throw new Error("历史请求已取消"); };
    const next = this.sequence.catch(() => {}).then(async () => {
      checkCancelled();
      const files: Array<{ file: string; bytes: number; time: number }> = [];
      const directories: string[] = [];
      const entryCounts = new Map<string, number>();
      const active = this.activeDirectories();
      const pending = [{ file: this.root, directory: true }];
      // 文件操作最多八路并发，避免繁忙主进程为每个缓存文件分别等待一轮事件循环。
      for (let cursor = 0; cursor < pending.length;) {
        checkCancelled();
        const batch = pending.slice(cursor, cursor + 8);
        cursor += batch.length;
        await Promise.all(batch.map(async ({ file, directory }) => {
          if (directory) {
            const entries = await fs.readdir(file, { withFileTypes: true });
            entryCounts.set(file, entries.length);
            for (const entry of entries) {
              if (!entry.isDirectory() && !entry.isFile()) continue;
              const child = path.join(file, entry.name);
              pending.push({ file: child, directory: entry.isDirectory() });
              if (entry.isDirectory()) directories.push(child);
            }
          } else {
            const stat = await fs.stat(file).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
            if (stat) files.push({ file, bytes: stat.size, time: stat.mtimeMs });
          }
        }));
      }
      let total = files.reduce((n, file) => n + file.bytes, 0);
      // 已有主库仍计入缓存总量，预留只覆盖新增页和写入日志。
      const indexedBytes = files.find(({ file }) => file === existingIndex)?.bytes || 0;
      const growth = bytes - Math.min(indexedBytes, bytes / 2);
      const volume = growth > 0 ? await fs.statfs(this.root) : undefined;
      let available = volume ? volume.bavail * volume.bsize : Infinity;
      for (const file of files.sort((a, b) => a.time - b.time)) {
        checkCancelled();
        if (total + this.reserved + growth <= this.maxBytes && this.reserved + growth <= available) break;
        // 扫描或淘汰期间可能打开新会话，删除前必须同时检查最新保护关系。
        const parent = path.dirname(file.file);
        if (active.has(parent) || this.activeDirectories().has(parent) || this.pinned.has(file.file)) continue;
        try {
          await fs.rm(file.file, { force: true }); total -= file.bytes; available += file.bytes;
          entryCounts.set(parent, (entryCounts.get(parent) || 1) - 1);
        } catch {}
      }
      for (const directory of directories.reverse()) {
        checkCancelled();
        if (entryCounts.get(directory) || active.has(directory) || this.activeDirectories().has(directory) || [...this.pinned.keys()].some((file) => path.dirname(file) === directory)) continue;
        // 只移除空目录；并发写入或仍有派生文件时由系统拒绝删除。
        try {
          await fs.rmdir(directory);
          const parent = path.dirname(directory);
          entryCounts.set(parent, (entryCounts.get(parent) || 1) - 1);
        } catch {}
      }
      checkCancelled();
      if (total + this.reserved + growth > this.maxBytes) throw new Error("历史派生缓存空间不足，请关闭其他历史详情后重试");
      if (volume) {
        const current = await fs.statfs(this.root);
        checkCancelled();
        if (this.reserved + growth > current.bavail * current.bsize) throw new Error("历史详情所在磁盘空间不足，请释放空间后重试");
      }
      this.reserved += growth;
      let released = false;
      return () => { if (!released) { released = true; this.reserved -= growth; } };
    });
    this.sequence = next;
    return next;
  }
}
