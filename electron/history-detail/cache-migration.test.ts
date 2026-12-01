// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cacheHash, historyCacheRoot, readCacheValue, writeCacheValue } from "./cache-layout";
import { HistoryDiskCache } from "./disk-cache";
import { HistoryCacheMigration } from "./cache-migration";

let profile: string;
let cache: HistoryDiskCache;
let migration: HistoryCacheMigration;
const key = cacheHash("session");
const id = cacheHash("version");

beforeEach(async () => {
  profile = await fs.mkdtemp(path.join(os.tmpdir(), "history-migration-"));
  cache = new HistoryDiskCache(path.join(profile, "v2"), path.join(profile, "v1"), () => {}, 1000, 50);
  migration = new HistoryCacheMigration(cache, async (directory) => {
    const complete = await fs.readFile(path.join(directory, "index.sqlite"), "utf8").then((value) => value === "committed", () => false);
    return { complete, valid: complete, deferred: false, resumable: false, source: key };
  }, () => {});
  vi.spyOn(fs, "statfs").mockResolvedValue({ bsize: 1, bavail: 1000 } as Awaited<ReturnType<typeof fs.statfs>>);
});
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(profile, { recursive: true, force: true }); });

/** 准备 legacy 最新索引和已持久化的快照标记。 */
async function legacyIndex() {
  const from = path.join(cache.legacy, id);
  await fs.mkdir(from, { recursive: true });
  await fs.writeFile(path.join(from, "index.sqlite"), "committed");
  await writeCacheValue(path.join(cache.legacy, `${key}.latest.json`), id);
  return from;
}

it("同卷迁移后可热开，旧目录的索引和指针一起清理", async () => {
  const from = await legacyIndex();
  expect((await cache.info()).legacyBytes).toBeGreaterThan(0);
  await migration.open(key, id);
  expect(await cache.latest(key)).toBe(path.join(cache.root, id));
  await expect(fs.stat(from)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await cache.info()).legacyBytes).toBe(0);
});

it("跨卷重新复制不完整的中断暂存，验证后才清理旧库", async () => {
  const from = await legacyIndex();
  const to = path.join(cache.root, id);
  await fs.mkdir(to, { recursive: true });
  await fs.writeFile(path.join(to, "index.sqlite"), "partial");
  await writeCacheValue(path.join(cache.root, `${key}.move.json`), id);
  const rename = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (old, next) => {
    if (old === from && next === to) throw Object.assign(new Error("different volume"), { code: "EXDEV" });
    await rename(old, next);
  });
  await migration.run();
  expect(await fs.readFile(path.join(to, "index.sqlite"), "utf8")).toBe("committed");
  expect(await cache.latest(key)).toBe(to);
  expect((await cache.info()).legacyBytes).toBe(0);
});

it("恢复已移动但未发布的同卷索引，拒绝访问缓存内联接", async () => {
  const from = await legacyIndex();
  const to = path.join(cache.root, id);
  await fs.mkdir(cache.root, { recursive: true });
  await writeCacheValue(path.join(cache.root, `${key}.move.json`), id);
  await fs.rename(from, to);
  const outside = path.join(profile, "outside"); await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "keep"), "source");
  const unsafe = path.join(cache.legacy, cacheHash("junction"));
  await fs.symlink(outside, unsafe, "junction");
  await migration.run();
  expect(await cache.latest(key)).toBe(to);
  expect(await readCacheValue(path.join(cache.root, `${key}.move.json`))).toBeUndefined();
  expect((await cache.clear(true)).failed).toBe(true);
  expect(await fs.readFile(path.join(outside, "keep"), "utf8")).toBe("source");
});

it("显式目录和常规配置分开，配置标识由实际配置路径生成", () => {
  const next = path.join(profile, "other");
  expect(historyCacheRoot(profile, true)).toBe(path.join(profile, "history-detail-v2"));
  expect(historyCacheRoot(profile, false)).not.toBe(historyCacheRoot(next, false));
});
