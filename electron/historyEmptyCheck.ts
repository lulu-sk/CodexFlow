// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import { isEmptyAntigravitySession } from "./agentSessions/antigravity/empty";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { isEmptyGeminiSession } from "./agentSessions/gemini/empty";
import { isEmptyGrokSession } from "./agentSessions/grok/empty";
import { hasNonEmptyIOFromMessages } from "./agentSessions/shared/empty";
import { readEmptyCodexHistory } from "./codexHistoryCleanup";
import type { ProviderId } from "./history";
import { codexHistoryCandidates } from "./codexHistoryStorage";

/** 扫描和删除前共用同一套规则。传入实际删除目标，Grok 是目录，其他引擎是文件。 */
export async function isEmptyHistoryTarget(target: string, provider: ProviderId): Promise<boolean> {
  if (provider === "grok") return isEmptyGrokSession(target);
  if (provider === "gemini") return isEmptyGeminiSession(target);
  const stat = await fs.lstat(target);
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return false;
  if (provider === "codex") {
    // 读取器优先选普通文件，不能据此推断同名压缩文件也为空。
    for (const file of codexHistoryCandidates(target)) {
      if (file === target) continue;
      try { await fs.lstat(file); return false; } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return !!await readEmptyCodexHistory(target);
  }
  if (provider === "claude") {
    const parsed = await parseClaudeSessionFile(target, stat, { maxLines: 8000 });
    return !parsed.hasUnrenderedContent && !parsed.skippedLines && !hasNonEmptyIOFromMessages(parsed.messages);
  }
  return provider === "antigravity" && isEmptyAntigravitySession(target);
}
