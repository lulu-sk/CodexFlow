// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/** 自定义标题跟随引擎的会话编号；Codex 回退可能更换记录文件。 */
export function historyCustomTitleKey(session: { providerId?: string; id: string }): string {
  const provider = session.providerId || "codex";
  const id = session.id.trim();
  return id ? `${provider}:${provider === "codex" ? id.toLowerCase() : id}` : "";
}

export const HISTORY_CUSTOM_TITLE_MAX_LENGTH = 160;

/** 列表默认保留原来的用户预览，日期由单独的时间字段显示。 */
export function historySessionLabel(session: { title: string; preview?: string }, customTitle?: string): string {
  return customTitle || session.preview || session.title;
}
