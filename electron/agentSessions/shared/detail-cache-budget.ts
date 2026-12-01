import type { Message } from "../../history";

export const HISTORY_DETAIL_CACHE_BYTES = 24 * 1024 * 1024;

/** 按字符串和对象的大致上界估算详情缓存，避免为计数复制整个会话。 */
export function estimateHistoryDetailBytes(messages: readonly Message[], limit = HISTORY_DETAIL_CACHE_BYTES): number {
  let bytes = 0;
  for (const message of messages) {
    bytes += 96 + 2 * (message.role.length + (message.turnId?.length ?? 0) + (message.timestamp?.length ?? 0));
    for (const item of message.content) {
      bytes += 160;
      for (const value of Object.values(item)) {
        if (typeof value === "string") bytes += value.length * 2;
      }
      for (const tag of item.tags ?? []) bytes += 16 + tag.length * 2;
      if (bytes > limit) return bytes;
    }
    if (bytes > limit) return bytes;
  }
  return bytes;
}
