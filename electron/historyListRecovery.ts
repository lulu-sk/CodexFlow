// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { requestHistoryFastRefresh, type HistoryRefreshRequest } from "./historyReconciler";

const HISTORY_LIST_PROVIDER_IDS = new Set<HistoryListRecoveryProviderId>([
  "codex",
  "claude",
  "gemini",
  "antigravity",
  "grok",
]);

export type HistoryListRecoveryProviderId = "codex" | "claude" | "gemini" | "antigravity" | "grok";

export type HistoryListRecoveryHint = {
  providerId?: string;
  threadId?: string;
  sessionId?: string;
  cwd?: string;
  startedAt?: number;
  verifyTurn?: boolean;
};

export type IndexedHistoryRecoveryItem = {
  providerId?: string;
  id?: string;
  resumeId?: string;
  filePath?: string;
};

export type HistoryListRecoveryProject = {
  projectWslPath?: string;
  projectWinPath?: string;
};

/**
 * 规范化 IPC 传入的短文本，避免无效值或异常长字符串进入后台调度键。
 */
function normalizeRecoveryText(value: unknown, maxLength: number): string {
  return String(value || "").trim().slice(0, maxLength);
}

/**
 * 将外部 Provider 提示收敛到历史索引支持的固定集合。
 */
function normalizeRecoveryProviderId(value: unknown): HistoryListRecoveryProviderId | null {
  const providerId = normalizeRecoveryText(value, 32).toLowerCase() as HistoryListRecoveryProviderId;
  return HISTORY_LIST_PROVIDER_IDS.has(providerId) ? providerId : null;
}

/**
 * 在项目完整索引中定位目标。null 表示来源冲突，不能退回只查首页或发起补扫。
 */
export function findIndexedHistoryRecoveryTarget<T extends IndexedHistoryRecoveryItem>(
  hint: HistoryListRecoveryHint | undefined,
  items: ReadonlyArray<T>,
): T | null | undefined {
  const providerId = normalizeRecoveryProviderId(hint?.providerId);
  if (!providerId) return undefined;
  const identities = new Set(
    [hint?.threadId, hint?.sessionId].map((value) => normalizeRecoveryText(value, 512).toLowerCase()).filter(Boolean),
  );
  if (identities.size === 0) return undefined;
  let match: T | undefined;
  for (const item of items) {
    if (normalizeRecoveryProviderId(item.providerId) !== providerId) continue;
    const itemIds = [item.id, item.resumeId]
      .map((value) => normalizeRecoveryText(value, 512).toLowerCase())
      .filter(Boolean);
    if (!itemIds.some((identity) => identities.has(identity))) continue;
    if (match && (match.id !== item.id || (providerId !== "codex" && match.filePath !== item.filePath))) return null;
    match ??= item;
  }
  return match;
}

/**
 * 在索引未包含目标会话时提交后台定向恢复；该方法不执行目录扫描，也不等待恢复完成。
 */
export function requestHistoryListRecovery(
  hint: HistoryListRecoveryHint | undefined,
  indexedItems: ReadonlyArray<IndexedHistoryRecoveryItem>,
  project: HistoryListRecoveryProject,
): boolean {
  const providerId = normalizeRecoveryProviderId(hint?.providerId);
  if (!providerId) return false;

  const threadId = normalizeRecoveryText(hint?.threadId, 512);
  const sessionId = normalizeRecoveryText(hint?.sessionId, 512);
  const identities = new Set(
    [threadId, sessionId].map((identity) => identity.toLowerCase()).filter(Boolean),
  );
  const rawStartedAt = Number(hint?.startedAt);
  const startedAt = Number.isFinite(rawStartedAt) && rawStartedAt > 0 ? rawStartedAt : undefined;
  if (identities.size === 0 && !startedAt) return false;
  if (findIndexedHistoryRecoveryTarget(hint, indexedItems) !== undefined) return false;

  const cwd = normalizeRecoveryText(
    hint?.cwd || project.projectWslPath || project.projectWinPath,
    4_096,
  );
  const request: HistoryRefreshRequest = {
    providerId,
    reason: "history-list-index-miss",
  };
  if (threadId) request.threadId = threadId;
  if (sessionId) request.sessionId = sessionId;
  if (cwd) request.cwd = cwd;
  if (startedAt) request.startedAt = startedAt;
  requestHistoryFastRefresh(request);
  return true;
}
