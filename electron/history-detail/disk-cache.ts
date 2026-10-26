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
  reserve(bytes: number): Promise<() => void> {
    const next = this.sequence.catch(() => {}).then(async () => {
      const files: Array<{ file: string; bytes: number; time: number; active: boolean }> = [];
      const directories: string[] = [];
      const active = this.activeDirectories();
      /** 只在应用专用缓存目录下枚举文件，不跟随符号链接。 */
      const walk = async (directory: string): Promise<void> => {
        const entries = await fs.readdir(directory, { withFileTypes: true });
        for (const entry of entries) {
          const file = path.join(directory, entry.name);
          if (entry.isDirectory()) { await walk(file); directories.push(file); }
          else if (entry.isFile()) {
            const stat = await fs.stat(file).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
            if (!stat) continue;
            files.push({ file, bytes: stat.size, time: stat.mtimeMs, active: active.has(path.dirname(file)) });
          }
        }
      };
      await walk(this.root);
      let total = files.reduce((n, file) => n + file.bytes, 0);
      for (const file of files.sort((a, b) => a.time - b.time)) {
        if (total + this.reserved + bytes <= this.maxBytes) break;
        if (file.active || this.pinned.has(file.file)) continue;
        try { await fs.rm(file.file, { force: true }); total -= file.bytes; } catch {}
      }
      for (const directory of directories) {
        if (active.has(directory) || [...this.pinned.keys()].some((file) => path.dirname(file) === directory)) continue;
        // 只移除空目录；并发写入或仍有派生文件时由系统拒绝删除。
        await fs.rmdir(directory).catch(() => {});
      }
      if (total + this.reserved + bytes > this.maxBytes) throw new Error("历史派生缓存空间不足，请关闭其他历史详情后重试");
      this.reserved += bytes;
      let released = false;
      return () => { if (!released) { released = true; this.reserved -= bytes; } };
    });
    this.sequence = next;
    return next;
  }
}
