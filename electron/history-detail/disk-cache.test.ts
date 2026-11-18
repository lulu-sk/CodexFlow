// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HistoryDiskCache } from "./disk-cache";

it("续建只预留新增页和日志，同时检查实际可用磁盘空间", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-test-"));
  try {
    const directory = path.join(root, "active");
    await fs.mkdir(directory);
    const index = path.join(directory, "index.sqlite");
    await fs.writeFile(index, Buffer.alloc(10));
    const cache = new HistoryDiskCache(root, () => new Set([directory]), 40);
    const volume = vi.spyOn(fs, "statfs").mockResolvedValue({ bavail: 19, bsize: 1 } as Awaited<ReturnType<typeof fs.statfs>>);
    await expect(cache.reserve(30, undefined, index)).rejects.toThrow(/所在磁盘空间不足/);
    volume.mockResolvedValue({ bavail: 20, bsize: 1 } as Awaited<ReturnType<typeof fs.statfs>>);
    const release = await cache.reserve(30, undefined, index);
    await expect(cache.reserve(1)).rejects.toThrow(/所在磁盘空间不足/);
    release();
    expect((await fs.stat(index)).size).toBe(10);
  } finally { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); }
});

it("容量淘汰保护活跃数据库与多消费者文件，并清理过期空目录", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-test-"));
  try {
    const active = path.join(root, "active"); const old = path.join(root, "old");
    await fs.mkdir(active); await fs.mkdir(old);
    const db = path.join(active, "index.sqlite"); const image = path.join(old, "image.bin");
    await fs.writeFile(db, Buffer.alloc(10)); await fs.writeFile(image, Buffer.alloc(10));
    const cache = new HistoryDiskCache(root, () => new Set([active]), 25);
    const unpinA = cache.pin(image); const unpinB = cache.pin(image);
    unpinA(); await expect(cache.reserve(10)).rejects.toThrow(/空间不足/);
    expect((await fs.stat(image)).size).toBe(10);
    unpinB(); const release = await cache.reserve(10);
    expect((await fs.stat(db)).size).toBe(10);
    await expect(fs.stat(old)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(cache.reserve(10)).rejects.toThrow(/空间不足/);
    release(); (await cache.reserve(10))();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it("缓存检查最多八路并发，容量统计完整且不尝试删除非空目录", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-test-"));
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  let opening: Promise<() => void> | undefined;
  try {
    const directory = path.join(root, "active");
    await fs.mkdir(directory);
    await Promise.all(Array.from({ length: 12 }, (_, index) => fs.writeFile(path.join(directory, `${index}.bin`), Buffer.alloc(10))));
    const stat = fs.stat.bind(fs);
    let running = 0;
    let peak = 0;
    vi.spyOn(fs, "stat").mockImplementation(async (...args: Parameters<typeof fs.stat>) => {
      running++; peak = Math.max(peak, running);
      try { await gate; return await stat(...args); }
      finally { running--; }
    });
    const rmdir = vi.spyOn(fs, "rmdir");
    const cache = new HistoryDiskCache(root, () => new Set([directory]), 120);
    opening = cache.reserve(0);
    await vi.waitFor(() => expect(running).toBe(8));
    resume(); (await opening)();
    expect(peak).toBe(8);
    expect(rmdir).not.toHaveBeenCalled();
    await expect(cache.reserve(1)).rejects.toThrow(/空间不足/);
    expect((await fs.readdir(directory)).length).toBe(12);
  } finally {
    resume(); (await opening?.catch(() => undefined))?.();
    vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true });
  }
});

it("空目录按子目录到父目录清理，非空目录及根目录保留", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-test-"));
  try {
    const empty = path.join(root, "empty");
    const retained = path.join(root, "retained");
    await fs.mkdir(path.join(empty, "nested", "leaf"), { recursive: true });
    await fs.mkdir(retained);
    await fs.writeFile(path.join(retained, "data.bin"), Buffer.alloc(10));
    const cache = new HistoryDiskCache(root, () => new Set(), 20);
    (await cache.reserve(10))();
    await expect(fs.stat(empty)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fs.stat(path.join(retained, "data.bin"))).size).toBe(10);
    expect((await fs.stat(root)).isDirectory()).toBe(true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it("取消扫描只等待当前批次结束，队列中的取消请求不再扫描或占用预留", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-test-"));
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const requests: Array<Promise<unknown>> = [];
  try {
    const directory = path.join(root, "active");
    await fs.mkdir(directory);
    await Promise.all(Array.from({ length: 12 }, (_, index) => fs.writeFile(path.join(directory, `${index}.bin`), Buffer.alloc(10))));
    const stat = fs.stat.bind(fs);
    const reading = vi.spyOn(fs, "stat").mockImplementation(async (...args: Parameters<typeof fs.stat>) => {
      await gate; return stat(...args);
    });
    const remove = vi.spyOn(fs, "rm");
    const cache = new HistoryDiskCache(root, () => new Set([directory]), 120);
    const scanning = new AbortController(); const queued = new AbortController();
    let settled = false;
    const first = cache.reserve(0, scanning.signal).finally(() => { settled = true; });
    requests.push(first);
    const firstResult = first.catch((error) => error);
    await vi.waitFor(() => expect(reading).toHaveBeenCalledTimes(8));
    const second = cache.reserve(0, queued.signal);
    requests.push(second);
    const secondResult = second.catch((error) => error);
    const next = cache.reserve(0); requests.push(next);
    scanning.abort(); queued.abort();
    await Promise.resolve(); expect(settled).toBe(false);
    resume();
    expect(await firstResult).toMatchObject({ message: "历史请求已取消" });
    expect(await secondResult).toMatchObject({ message: "历史请求已取消" });
    (await next)();
    expect(reading).toHaveBeenCalledTimes(20);
    expect(remove).not.toHaveBeenCalled();
    await expect(cache.reserve(1)).rejects.toThrow(/空间不足/);
    (await cache.reserve(0))();
    const before = reading.mock.calls.length;
    await expect(cache.reserve(0, queued.signal)).rejects.toThrow(/取消/);
    expect(reading).toHaveBeenCalledTimes(before);
  } finally {
    resume(); await Promise.allSettled(requests);
    vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true });
  }
});

it("淘汰期间新打开的目录不能按旧的活跃状态删除", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-test-"));
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  let reservation: Promise<() => void> | undefined;
  try {
    const old = path.join(root, "old"); const opening = path.join(root, "opening");
    await fs.mkdir(old); await fs.mkdir(opening);
    const oldFile = path.join(old, "data.bin"); const database = path.join(opening, "index.sqlite");
    await fs.writeFile(oldFile, Buffer.alloc(10)); await fs.utimes(oldFile, new Date(0), new Date(0));
    await fs.writeFile(database, Buffer.alloc(10));
    const active = new Set<string>();
    const cache = new HistoryDiskCache(root, () => new Set(active), 10);
    const rm = fs.rm.bind(fs);
    let deleting = false;
    vi.spyOn(fs, "rm").mockImplementation(async (...args: Parameters<typeof fs.rm>) => {
      if (args[0] === oldFile) { deleting = true; await gate; }
      return rm(...args);
    });
    reservation = cache.reserve(1);
    const rejected = expect(reservation).rejects.toThrow(/空间不足/);
    await vi.waitFor(() => expect(deleting).toBe(true));
    active.add(opening); resume(); await rejected;
    expect((await fs.stat(database)).size).toBe(10);
    await expect(fs.stat(old)).rejects.toMatchObject({ code: "ENOENT" });
    (await cache.reserve(0))();
  } finally {
    resume(); (await reservation?.catch(() => undefined))?.();
    vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true });
  }
});
