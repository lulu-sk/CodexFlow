// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

export const HISTORY_SESSION_SEARCH_LIMIT = 300;

/** 匹配会话摘要，保留路径分隔符和末尾斜杠的兼容规则。 */
export function matchesHistorySessionSummary(session: {
  title: string; agentTitle?: string; filePath?: string; preview?: string; rawDate?: string;
  codexRelationship?: { agentNickname?: string; agentRole?: string };
}, query: string, customTitle?: string): boolean {
  const pathQuery = query.replace(/\\/g, "/").replace(/\/+$/, "");
  return [customTitle, session.agentTitle, session.title, session.filePath, session.preview, session.rawDate].some((field) => {
    const text = (field || "").toLowerCase();
    return text.includes(query) || (!!pathQuery && text.replace(/\\/g, "/").includes(pathQuery));
  }) || [session.codexRelationship?.agentNickname, session.codexRelationship?.agentRole]
    .some((field) => field?.toLowerCase().includes(query));
}
