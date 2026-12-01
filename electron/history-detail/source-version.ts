// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import crypto from "node:crypto";
import { areCodexHistoryDependenciesCurrent, isSameHistoryFileIdentity } from "../codexHistoryStorage";
import type { DetailSnapshot } from "./contracts";

const validated = new Set<string>();

/** 原始资源只有来源未变或完整旧前缀通过校验时才能继续使用。 */
export async function assertHistoryResourceVersion(dependencies: DetailSnapshot["dependencies"], prefix?: DetailSnapshot["prefix"], signal?: AbortSignal): Promise<void> {
  if (areCodexHistoryDependenciesCurrent(dependencies)) return;
  if (!prefix || dependencies.length !== 1) throw new Error("历史图片来源已更新，请刷新详情");
  await assertHistoryPrefix(prefix, signal);
}

/** 对可续建的普通文件逐块验证落盘检查点。 */
export async function assertHistoryPrefix(prefix: NonNullable<DetailSnapshot["prefix"]>, signal?: AbortSignal): Promise<void> {
  const stat = await fs.promises.stat(prefix.filePath);
  if (!isSameHistoryFileIdentity(stat, prefix) || stat.size < prefix.size) throw new Error("历史图片来源已被替换或截断");
  const key = JSON.stringify([prefix, stat.size, stat.mtimeMs, stat.ctimeMs]);
  if (validated.has(key)) return;
  const hash = crypto.createHash("sha256");
  if (prefix.size > 0) for await (const chunk of fs.createReadStream(prefix.filePath, { end: prefix.size - 1, highWaterMark: 256 * 1024, signal })) hash.update(chunk);
  if (hash.digest("hex") !== prefix.hash) throw new Error("历史图片来源前缀已改变，请刷新详情");
  const after = await fs.promises.stat(prefix.filePath);
  if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
    throw new Error("历史图片校验期间来源仍在更新，请重试");
  validated.add(key);
  while (validated.size > 8) validated.delete(validated.values().next().value!);
}
