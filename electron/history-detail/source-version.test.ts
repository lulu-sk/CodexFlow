// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { openCodexHistorySource } from "../codexHistoryStorage";
import { assertHistoryResourceVersion } from "./source-version";

it("旧图仅在原来源或完整前缀未变的追加版本中可用，改写和截断必须拒绝", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-version-test-"));
  try {
    const filePath = path.join(directory, "rollout-test.jsonl");
    const original = Buffer.from("原始来源\n");
    await fs.writeFile(filePath, original);
    const source = await openCodexHistorySource(filePath);
    const dependencies = [source.dependency];
    await source.close();
    const stat = await fs.stat(filePath);
    const prefix = { filePath, size: original.length, dev: stat.dev, ino: stat.ino, hash: crypto.createHash("sha256").update(original).digest("hex") };
    await assertHistoryResourceVersion(dependencies, prefix);
    await fs.appendFile(filePath, "追加正文\n", "utf8");
    await assertHistoryResourceVersion(dependencies, prefix);
    await fs.writeFile(filePath, "改写来源\n追加正文\n", "utf8");
    await expect(assertHistoryResourceVersion(dependencies, prefix)).rejects.toThrow(/前缀已改变/);
    await fs.writeFile(filePath, "短", "utf8");
    await expect(assertHistoryResourceVersion(dependencies, prefix)).rejects.toThrow(/截断/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
