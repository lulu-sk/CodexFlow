// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { Message } from "../history";
import type { CodexHistoryDependency } from "../codexHistoryStorage";

export type DetailProvider = "codex" | "claude";
export type DetailMessage = Message & { stableId?: string; textLength?: number; bodyPending?: boolean };
export type DetailView = { bodyVersion?: string; messageKey: string; originalIndex: number; message: DetailMessage; outputFiles?: string[] };
export type DetailQuery = { filter: Record<string, boolean>; search: string; mode: "message" | "occurrence" };
export type DetailSnapshot = {
  token: string; version: string; id: string; title: string; date: number;
  messageCount: number; textSize: number; skippedLines: number;
  types: Record<string, boolean>; dependencies: CodexHistoryDependency[];
  staleReason?: string;
  prefix?: { filePath: string; size: number; dev: number; ino: number; hash: string };
};
export type DetailQueryResult = {
  queryId: string; views: DetailView[];
  matches: { id: string; messageKey: string }[];
  groups: { id: string; anchorIndex: number; messageIndices: number[]; durationMs?: number }[];
  inputKeys: string[];
  inlineImages: { hiddenImageItemKeys: Set<string>; hiddenTextItemKeys: Set<string>; matchesByTextItemKey: Map<string, any[]> };
};
export type DetailReply<T> = { ok: true; value: T } | { ok: false; error: string; code?: string };
export type DetailCacheInfo = { path: string; bytes: number; legacyBytes: number; inUseBytes: number; retiringBytes: number; failed: boolean };
export type DetailCacheClear = { releasedBytes: number; inUseBytes: number; failed: boolean };
export type HistoryIndexInspection = { complete: boolean; valid: boolean; deferred: boolean; resumable: boolean; source?: string };
export const DETAIL_MAX_SOURCE_BYTES = 32 * 1024 * 1024 * 1024;
export const DETAIL_MAX_RECORD_BYTES = 32 * 1024 * 1024;
export const DETAIL_MAX_PAGE_BYTES = 16 * 1024 * 1024;
export const DETAIL_MAX_CATALOGUE_BYTES = 32 * 1024 * 1024;
export const DETAIL_INDEX_BYTES = 256 * 1024 * 1024;
export const DETAIL_LARGE_INDEX_BYTES = 2 * DETAIL_INDEX_BYTES;

/** 历史正文的批量查找条件，盘符路径只查原址，目录提示来自同一条回复。 */
export type HistoryPathRequest = { path: string; hints: string[] };
/** 唯一确认存在的本地目标。 */
export type HistoryPathTarget = { path: string; directory: boolean };
/** undefined 表示现有线索没有命中，可以单独查询 Git。 */
export type HistoryPathResult = HistoryPathTarget | null | undefined;

/** 相对引用只包含普通路径段，避免将协议、盘符或父级跳转当成本地文件。 */
export function isHistoryRelativePath(value: string, explicit = false): boolean {
  if (value.length > 4096) return false;
  // 明确标出的文件名可以带标点。只在字符校验时替换，实际查找仍用原名。
  const candidate = explicit ? value.replace(/[（），,&']/g, "_") : value;
  return /^[\p{L}\p{M}\p{N}_.@%+#(){} -]+(?:[\\/][\p{L}\p{M}\p{N}_.@%+#(){} -]+)*[\\/]?$/u.test(candidate)
    && !value.split(/[\\/]/).some((part) => /[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part));
}

/** 只自动探测普通盘符路径，排除网络共享、设备名、父级跳转和数据流。 */
export function isHistoryDrivePath(value: string, explicit = false): boolean {
  return value.length <= 4096 && /^[a-z]:[\\/]/i.test(value) && isHistoryRelativePath(value.slice(3), explicit);
}

/** 主进程和正文共用同一组可查路径限制。 */
export function isHistoryLookupPath(value: unknown): value is string {
  return typeof value === "string" && (isHistoryRelativePath(value, true) || isHistoryDrivePath(value, true));
}
