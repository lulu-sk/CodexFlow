// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { it, expect } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HistoryDiskCache } from "./disk-cache";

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
