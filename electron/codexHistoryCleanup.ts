// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { readHistoryFile } from "./history";
import { hasNonEmptyIOFromMessages } from "./agentSessions/shared/empty";

/** 只有完整且无解析错误的有限历史才能判空；超限、取消和损坏均不进入清理候选。 */
export async function readEmptyCodexHistory(filePath: string, signal?: AbortSignal): Promise<Awaited<ReturnType<typeof readHistoryFile>> | null> {
  try {
    const result = await readHistoryFile(filePath, {
      maxLines: 80_000, maxBytes: 256 * 1024, signal, cache: false, rejectOversizedSource: true,
    });
    return result.complete === true && result.skippedLines === 0 && !hasNonEmptyIOFromMessages(result.messages) ? result : null;
  } catch { return null; }
}
