// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { Message } from "../history";
import type { CodexHistoryDependency } from "../codexHistoryStorage";

export type DetailProvider = "codex" | "claude";
export type DetailMessage = Message & { stableId?: string; textLength?: number; bodyPending?: boolean };
export type DetailView = { messageKey: string; originalIndex: number; message: DetailMessage };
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
