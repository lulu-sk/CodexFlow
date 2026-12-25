// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { readHistoryFile } from "./history";
import { hasNonEmptyIOFromMessages } from "./agentSessions/shared/empty";

/** 只有完整且无解析错误的有限历史才能判空；超限、取消和损坏均不进入清理候选。 */
export async function readEmptyCodexHistory(filePath: string, signal?: AbortSignal): Promise<Awaited<ReturnType<typeof readHistoryFile>> | null> {
  try {
    let headerSeen = false;
    let startupOnly = true;
    const result = await readHistoryFile(filePath, {
      maxLines: 80_000, maxBytes: 256 * 1024, signal, cache: false, rejectOversizedSource: true,
      // 网络图片、回退或未知记录可能不产生详情消息，必须检查过滤前的原文。
      mapRecord(record) {
        if (!headerSeen && record?.type === "session_meta" && typeof record.payload?.id === "string" && record.payload.id.trim())
          headerSeen = true;
        else if (!headerSeen || !(record?.type === "turn_context" || (record?.type === "event_msg" && record.payload?.type === "token_count")))
          startupOnly = false;
        return record;
      },
    });
    return headerSeen && startupOnly && result.complete === true && result.skippedLines === 0 && !hasNonEmptyIOFromMessages(result.messages) ? result : null;
  } catch { return null; }
}
