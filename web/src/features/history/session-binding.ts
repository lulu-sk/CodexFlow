// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { PersistedConsoleTab } from "@/lib/console-session";
import { historySessionKey } from "./session-key";

const DEFAULT_SESSION_START_TOLERANCE_MS = 20 * 60_000;
const DEFAULT_ACTIVE_SESSION_START_TOLERANCE_MS = 2_000;

export type HistorySessionBindingCandidate = {
  id: string;
  providerId: string;
  date: string;
  rawDate?: string;
  resumeId?: string;
  filePath?: string;
  codexRelationship?: { kind: string };
};

export type HistorySessionBindingContext = {
  providerId: string;
  threadId?: string;
  tabCreatedAt: number;
  startToleranceMs?: number;
  activeTurnStartedAt?: number;
  activeTurnFinishedAt?: number;
  otherUnboundTurns?: readonly { startedAt: number; finishedAt?: number }[];
  currentSessionId?: string;
  excludedSessionIds?: readonly string[];
  activityStartToleranceMs?: number;
};

export type HistorySessionBindableTab = {
  id: string;
  historySessionId?: string;
  nameSource?: PersistedConsoleTab["nameSource"];
};

export type HistorySessionTabBindingResult<T extends HistorySessionBindableTab> = {
  tabsByProject: Record<string, T[]>;
  projectId: string | null;
  changed: boolean;
};

/**
 * 规整用于会话绑定的标识，消除大小写和首尾空白差异。
 */
function normalizeSessionBindingId(value: unknown): string {
  return String(value || "").trim().toLowerCase();
}

/**
 * 判断历史尚未命中时是否应继续等待已知绑定或正在落盘的新会话。
 */
export function shouldWaitForHistorySessionBinding(
  boundSessionId: unknown,
  activeTurnStartedAt: unknown,
): boolean {
  if (normalizeSessionBindingId(boundSessionId)) return true;
  const startedAt = Number(activeTurnStartedAt);
  return Number.isFinite(startedAt) && startedAt > 0;
}

/**
 * 收集历史记录中可能代表真实会话 ID 的字段和文件名片段。
 */
function collectHistorySessionBindingIds(session: HistorySessionBindingCandidate): Set<string> {
  const ids = new Set<string>();
  for (const value of [session.id, session.resumeId]) {
    const normalized = normalizeSessionBindingId(value);
    if (normalized) ids.add(normalized);
  }
  const filePath = normalizeSessionBindingId(session.filePath).replace(/\\/g, "/");
  const fileName = filePath.split("/").pop()?.replace(/\.(jsonl|ndjson|json)$/i, "") || "";
  if (fileName) ids.add(fileName);
  const uuid = fileName.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
  if (uuid) ids.add(normalizeSessionBindingId(uuid));
  return ids;
}

/**
 * 将可信会话 ID 写入对应标签，同时保持未命中项目和标签的引用不变。
 */
export function bindHistorySessionIdToTabs<T extends HistorySessionBindableTab>(
  tabsByProject: Record<string, T[]>,
  tabId: string,
  sessionId: string,
  projectIdHint?: string,
  fallbackTabName?: string,
): HistorySessionTabBindingResult<T> {
  const safeTabId = String(tabId || "").trim();
  const safeSessionId = String(sessionId || "").trim();
  if (!safeTabId || !safeSessionId)
    return { tabsByProject, projectId: null, changed: false };

  const safeProjectIdHint = String(projectIdHint || "").trim();
  const projectIds = Object.keys(tabsByProject);
  const orderedProjectIds = safeProjectIdHint && projectIds.includes(safeProjectIdHint)
    ? [safeProjectIdHint, ...projectIds.filter((projectId) => projectId !== safeProjectIdHint)]
    : projectIds;
  for (const projectId of orderedProjectIds) {
    const tabs = tabsByProject[projectId] || [];
    const tabIndex = tabs.findIndex((tab) => tab.id === safeTabId);
    if (tabIndex < 0) continue;
    const currentTab = tabs[tabIndex];
    if (normalizeSessionBindingId(currentTab.historySessionId) === normalizeSessionBindingId(safeSessionId))
      return { tabsByProject, projectId, changed: false };
    const nextTabs = [...tabs];
    const boundTab = { ...currentTab, historySessionId: safeSessionId };
    // 切换到另一个会话后，原历史标题不再描述当前标签。
    nextTabs[tabIndex] = (currentTab.nameSource === "history" || currentTab.nameSource === "agent") && fallbackTabName
      ? { ...boundTab, name: fallbackTabName, nameSource: "default" }
      : boundTab;
    return {
      tabsByProject: { ...tabsByProject, [projectId]: nextTabs },
      projectId,
      changed: true,
    };
  }
  return { tabsByProject, projectId: null, changed: false };
}

/**
 * 优先使用明确的会话编号。只有 Codex 的首条记录时间能参与新会话查找。
 */
export function findBestHistorySessionForTab<T extends HistorySessionBindingCandidate>(
  sessions: T[],
  context: HistorySessionBindingContext,
): T | null {
  const providerId = normalizeSessionBindingId(context.providerId);
  const providerSessions = sessions.filter((session) => normalizeSessionBindingId(session.providerId) === providerId);
  const currentSessionId = normalizeSessionBindingId(context.currentSessionId);
  // 增量里缺少当前会话也不能改绑；只有经过核对的切换编号能替代它。
  const threadId = normalizeSessionBindingId(context.threadId) || currentSessionId;
  const excludedSessionIds = new Set(
    (context.excludedSessionIds || []).map((sessionId) => normalizeSessionBindingId(sessionId)).filter(Boolean),
  );
  // 候选在通知发出后仍可能被另一标签认领，写回前按所有别名复核。
  const isAvailable = (session: T) => {
    if (session.codexRelationship?.kind === "subagent") return false;
    for (const sessionId of collectHistorySessionBindingIds(session)) {
      if (excludedSessionIds.has(sessionId)) return false;
    }
    return true;
  };
  if (threadId) {
    let exact: T | null = null;
    // 回退后文件名可能仍包含旧编号。只有没有显式命中时才使用文件名别名。
    const named = providerSessions.filter(session => [session.id, session.resumeId].some(id => normalizeSessionBindingId(id) === threadId));
    for (const session of named.length ? named : providerSessions) {
      if (!named.length && providerId !== "codex" && session.resumeId) continue;
      if (!named.length && !collectHistorySessionBindingIds(session).has(threadId)) continue;
      if (session.codexRelationship?.kind === "subagent" || (threadId !== currentSessionId && !isAvailable(session))) return null;
      if (exact && historySessionKey(exact) !== historySessionKey(session)) return null;
      exact = session;
    }
    return exact;
  }

  // 其他引擎的历史时间通常是最后写入时间，无法代表本轮起点。
  if (providerId !== "codex") return null;
  const availableSessions = providerSessions.filter(isAvailable);

  const activeTurnStartedAt = Number(context.activeTurnStartedAt);
  if (Number.isFinite(activeTurnStartedAt) && activeTurnStartedAt > 0) {
    const configuredToleranceMs = Number(
      context.activityStartToleranceMs ?? DEFAULT_ACTIVE_SESSION_START_TOLERANCE_MS,
    );
    const activityStartToleranceMs = Number.isFinite(configuredToleranceMs)
      ? Math.max(0, configuredToleranceMs)
      : DEFAULT_ACTIVE_SESSION_START_TOLERANCE_MS;
    // 索引可能迟到。按首条记录是否在本轮内判断，不用文件修改时间推断旧会话归属。
    const candidates = availableSessions.filter((session) => {
      const startedAt = Date.parse(session.rawDate || session.date);
      // 另一标签也可能在同一时刻首次写入。
      const withinTurn = (start: number, end?: number) => startedAt >= start - activityStartToleranceMs
        && (end === undefined || startedAt <= end);
      return withinTurn(activeTurnStartedAt, context.activeTurnFinishedAt)
        && !context.otherUnboundTurns?.some((turn) => withinTurn(turn.startedAt, turn.finishedAt));
    });
    return candidates.length === 1 ? candidates[0] : null;
  }

  const tabCreatedAt = Number(context.tabCreatedAt);
  if (!Number.isFinite(tabCreatedAt) || tabCreatedAt <= 0) return null;
  const toleranceMs = Math.max(60_000, Number(context.startToleranceMs || DEFAULT_SESSION_START_TOLERANCE_MS));
  const candidates = availableSessions
    .map((session) => ({ session, timestamp: Date.parse(session.date) }))
    .filter((entry) => Number.isFinite(entry.timestamp))
    .map((entry) => ({ ...entry, distance: Math.abs(entry.timestamp - tabCreatedAt) }))
    .filter((entry) => entry.distance <= toleranceMs);
  return candidates.length === 1 ? candidates[0].session : null;
}
