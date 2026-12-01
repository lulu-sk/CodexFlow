// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cacheHash, CHECKPOINT_LIFETIME, readCacheValue, writeCacheValue } from "./cache-layout";
import { HistoryDiskCache } from "./disk-cache";

let profile: string;
let cache: HistoryDiskCache;
let free: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), "history-cache-"));
  cache = new HistoryDiskCache(path.join(profile, "current"), path.join(profile, "old"), () => {}, 1000, 50);
  free = vi.spyOn(fs, "statfs").mockResolvedValue({ bsize: 1, bavail: 2000 } as Awaited<ReturnType<typeof fs.statfs>>);
});
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(profile, { recursive: true, force: true }); });

/** 生成合法的整组缓存文件及独立访问时间。 */
async function group(label: string, size: number, passed = 0, key = cacheHash(label)) {
  const directory = path.join(cache.root, cacheHash(`${label}-version`));
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "index.sqlite"), Buffer.alloc(size));
  await writeCacheValue(path.join(directory, "source.json"), key);
  const access = path.join(directory, "access");
  await fs.writeFile(access, "");
  const date = new Date(Date.now() - passed); await fs.utimes(access, date, date);
  return { directory, key, index: path.join(directory, "index.sqlite") };
}

it("先原子发布新版本，旧版本等所有读者关闭再整组清理", async () => {
  const a = await group("a", 10);
  const b = await group("b", 10, 0, a.key);
  const finishA = await cache.claim(a.directory);
  const finishB = await cache.claim(a.directory);
  await cache.publish(a.key, a.directory, async () => true);
  expect(await cache.publish(a.key, b.directory, async () => false)).toBe(false);
  expect(await cache.latest(a.key)).toBe(a.directory);
  await cache.publish(a.key, b.directory, async () => true);
  expect(await cache.latest(a.key)).toBe(b.directory);
  finishA(); await cache.info();
  expect((await fs.stat(a.index)).size).toBe(10);
  finishB(); await cache.info();
  await expect(fs.stat(a.directory)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await cache.latest(a.key)).toBe(b.directory);
});

it("按索引组淘汰中断版本和最久未打开版本，并保留活跃读者", async () => {
  const interrupted = await group("interrupted", 100);
  const cold = await group("cold", 200, 60000);
  const hot = await group("hot", 300);
  const target = path.join(cache.root, cacheHash("target"));
  for (const { key, directory } of [cold, hot]) await cache.publish(key, directory, async () => true);
  const releaseHot = await cache.claim(hot.directory);
  const release = await cache.reserve(550, target, ["index.sqlite"]);
  await expect(fs.stat(interrupted.index)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await cache.latest(cold.key)).toBeUndefined();
  expect((await fs.stat(hot.index)).size).toBe(300);
  expect(await cache.latest(hot.key)).toBe(hot.directory);
  release(); releaseHot(); await cache.info();
});

it("已有页和在途写入只算一次，仍需保留真实磁盘余量", async () => {
  const a = await group("large", 100);
  const active = await cache.claim(a.directory);
  free.mockResolvedValue({ bsize: 1, bavail: 300 });
  await expect(cache.reserve(400, a.directory, ["index.sqlite"], undefined, true)).rejects.toThrow(/磁盘空间不足/);
  free.mockResolvedValue({ bsize: 1, bavail: 350 });
  const release = await cache.reserve(400, a.directory, ["index.sqlite"], undefined, true);
  await fs.truncate(a.index, 350);
  const target = path.join(cache.root, cacheHash("other"));
  free.mockResolvedValue({ bsize: 1, bavail: 110 });
  await expect(cache.reserve(11, target, ["index.sqlite"])).rejects.toThrow(/磁盘空间不足/);
  (await cache.reserve(10, target, ["index.sqlite"]))();
  release(); active(); await cache.info();
});

it("清理中的新读者等整组删除完成，清理报告只计实际释放的字节", async () => {
  const a = await group("a", 10);
  const b = await group("b", 25);
  const hold = await cache.claim(b.directory);
  const before = (await cache.info()).bytes;
  const remove = fs.rm.bind(fs);
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const mocked = vi.spyOn(fs, "rm").mockImplementation(async (...args) => { if (args[0] === a.directory) await gate; return remove(...args); });
  const clearing = cache.clear(false);
  try {
    await vi.waitFor(() => expect(mocked).toHaveBeenCalled());
    let claimed = false;
    const next = cache.claim(a.directory).then((release) => { claimed = true; return release; });
    await Promise.resolve(); expect(claimed).toBe(false);
    resume();
    const result = await clearing;
    expect(result).toEqual({ releasedBytes: before - (await cache.info()).bytes, inUseBytes: 91, failed: false });
    (await next)(); hold();
    expect((await cache.info()).bytes).toBe(0);
  } finally { resume(); await clearing; }
});

it("空闲只留一份未过期的可续建记录，旧指针和失败文件仍可复查", async () => {
  const a = await group("a", 10);
  const b = await group("b", 11, 1000, a.key);
  const expired = await group("expired", 12, CHECKPOINT_LIFETIME + 1000);
  const unsafe = await group("unsafe", 3);
  await fs.mkdir(path.join(unsafe.directory, "unknown"));
  const invalid = path.join(cache.root, `${cacheHash("invalid")}.latest.json`);
  await writeCacheValue(invalid, cacheHash("missing"));
  await cache.collect(async () => ({ complete: false, valid: false, deferred: false, resumable: true }), () => false);
  expect((await fs.stat(a.index)).size).toBe(10);
  for (const file of [b.index, expired.index, invalid]) await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readCacheValue(path.join(unsafe.directory, "source.json"))).toBe(unsafe.key);
  expect((await cache.info()).failed).toBe(true);
});
