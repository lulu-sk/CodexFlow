// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/** 临时边界只用于显示缓存，续页前必须从头核对。 */
export type HistoryPageCursor = { date: number; key: string; fallback?: true; provisional?: true };

type HistoryPageSummary = { date: number; providerId?: string; filePath?: string; id: string };

/** 时间相同的会话按来源和路径排序，分页边界不依赖索引插入顺序。 */
export function getHistoryPageCursor(item: HistoryPageSummary): HistoryPageCursor {
  return { date: item.date, key: `${item.providerId || "codex"}:${item.filePath || item.id}` };
}

/** 返回两个边界在历史列表中的先后顺序。 */
export function compareHistoryPageCursors(a: HistoryPageCursor, b: HistoryPageCursor): number {
  return b.date - a.date || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

/** 摘要索引、回退列表和分页使用同一种顺序。 */
export function compareHistorySummaryOrder(a: HistoryPageSummary, b: HistoryPageSummary): number {
  return b.date - a.date || compareHistoryPageCursors(getHistoryPageCursor(a), getHistoryPageCursor(b));
}

/** 找到排在分页边界之后的首条记录，边界文件被删除也不影响结果。 */
export function findHistoryPageStart(items: readonly HistoryPageSummary[], after?: HistoryPageCursor): number {
  if (!after) return 0;
  let left = 0;
  let right = items.length;
  while (left < right) {
    const middle = (left + right) >>> 1;
    if (compareHistoryPageCursors(getHistoryPageCursor(items[middle]), after) <= 0) left = middle + 1;
    else right = middle;
  }
  return left;
}
