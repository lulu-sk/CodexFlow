// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/** 自定义标题跟随引擎的会话编号；Codex 回退可能更换记录文件。 */
export function historyCustomTitleKey(session: { providerId?: string; id: string }): string {
  const provider = session.providerId || "codex";
  const id = session.id.trim();
  return id ? `${provider}:${provider === "codex" ? id.toLowerCase() : id}` : "";
}

export const HISTORY_CUSTOM_TITLE_MAX_LENGTH = 160;

/** 历史别名优先，其次使用标签已读到的引擎标题，保留原预览供搜索。 */
export function historySessionLabel(session: { title: string; agentTitle?: string; preview?: string }, customTitle?: string): string {
  return customTitle || session.agentTitle || session.preview || session.title;
}
