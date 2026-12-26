// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { HistoryMessage } from "@/types/host";
import { attachHistoryOutputFiles } from "./file-citations";
type HistorySession = { id: string; messages: HistoryMessage[] };
export type SearchMatch = { id: string; messageKey: string; fieldKey?: string };
export type HistorySearchMatchMode = "occurrence" | "message";
export type HistoryMessageView = { messageKey: string; originalIndex: number; message: HistoryMessage; outputFiles?: string[] };
export type HistoryFilterResult = { messages: HistoryMessageView[]; matches: SearchMatch[] };
/** 复用历史详情既有筛选与命中规则。 */
export function canonicalFilterKey(k?: string): string {
  try {
    const raw = String(k || "").toLowerCase().trim();
    if (!raw) return "";
    // 仅将"解释性子类型"做合并；不合并 message.input_text / message.output_text / message.text
    // 统一"说明"键：session_meta.instructions / session_instructions / instructions / user_instructions / message.user_instructions / user instructions -> instructions
    if (raw === 'session_meta.instructions' || raw === 'session_instructions' || raw === 'instructions' || raw === 'user_instructions' || raw === 'message.user_instructions' || raw === 'user instructions') return 'instructions';
    // 统一"摘要"键：reasoning.summary / summary -> summary
    if (raw === 'reasoning.summary' || raw === 'summary') return 'summary';
    if (raw === "message.user_instructions" || raw === "user_instructions") return "user_instructions";
    if (raw === "message.environment_context" || raw === "environment_context") return "environment_context";
    // 其余保持原样：reasoning.summary / function_call / function_output / session_meta.* / state / git 等
    return raw;
  } catch { return String(k || "").toLowerCase(); }
}

/** 复用历史详情既有筛选与命中规则。 */
export function keysOfItemCanonical(it: any): string[] {
  if (it?.background) return [it.background];
  const out: string[] = [];
  try {
    const ty = canonicalFilterKey(String((it?.type || "")));
    if (ty) out.push(ty);
  } catch {}
  try {
    const tags: string[] = Array.isArray(it?.tags) ? (it.tags as string[]) : [];
    for (const t of tags) {
      const k = canonicalFilterKey(t);
      if (k) out.push(k);
    }
  } catch {}
  return Array.from(new Set(out));
}

/** 复用历史详情既有筛选与命中规则。 */
export function buildHistoryMessageKey(sessionId: string, originalIndex: number): string {
  return `${sessionId}-${originalIndex}`;
}

/** 复用历史详情既有筛选与命中规则。 */
export function filterHistoryMessages(
  session: HistorySession,
  typeFilter: Record<string, boolean>,
  normalizedSearch: string,
  matchMode: HistorySearchMatchMode = "occurrence",
  maxMatches: number = Number.POSITIVE_INFINITY,
): HistoryFilterResult {
  const allowItem = (item: any) => {
    if (!typeFilter) return true;
    const keys = keysOfItemCanonical(item);
    // developer 标签需要显式启用：避免 developer 内容被 input_text 等类型“顺带展示”
    if (keys.includes('developer') && Object.prototype.hasOwnProperty.call(typeFilter, 'developer') && !(typeFilter as any)['developer']) return false;
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(typeFilter, key) && !!(typeFilter as any)[key]) return true;
    }
    return !!(typeFilter as any)["other"];
  };

  const candidateMessages = (session.messages || []).map((m) => ({
    ...m,
    content: (m.content || []).filter((item) => allowItem(item)),
  }));

  const matches: SearchMatch[] = [];
  let matchCounter = 0;
  /** 在添加命中前检查预算，避免极密集搜索先分配无界数组。 */
  const appendMatch = (match: SearchMatch) => {
    if (matches.length >= maxMatches) throw new Error("历史搜索命中超过安全预算，请输入更具体的关键词");
    matches.push(match);
  };

  /**
   * 按消息内的文本顺序分配稳定命中 ID，确保数据层导航与 DOM 高亮可对齐。
   */
  const captureTextMatches = (messageKey: string, value: string, state: { nextTextIndex: number }): boolean => {
    if (!normalizedSearch) return false;
    const lower = String(value).toLowerCase();
    if (!lower) return false;
    let idx = lower.indexOf(normalizedSearch);
    let found = false;
    if (matchMode === "message") return idx !== -1;
    while (idx !== -1) {
      found = true;
      const matchId = `hfind-${messageKey}-t${state.nextTextIndex++}`;
      appendMatch({ id: matchId, messageKey });
      idx = lower.indexOf(normalizedSearch, idx + normalizedSearch.length);
    }
    return found;
  };

  const captureMetaMatch = (messageKey: string, descriptor: string): boolean => {
    if (matchMode === "message") return true;
    const matchId = `${messageKey}-${descriptor}-${matchCounter++}`;
    appendMatch({ id: matchId, messageKey });
    return true;
  };

  const filteredMessages: HistoryMessageView[] = [];
  const searchActive = normalizedSearch.length > 0;
  for (let originalIndex = 0; originalIndex < candidateMessages.length; originalIndex += 1) {
    const message = candidateMessages[originalIndex];
    const hasContent =
      Array.isArray(message.content) && message.content.some((item) => String((item as any)?.text ?? "").trim().length > 0);
    if (!hasContent) continue;

    const messageKey = (message as any).stableId ? `${session.id}-${(message as any).stableId}` : buildHistoryMessageKey(session.id, originalIndex);
    const messageMatchState = { nextTextIndex: 0 };
    if (!searchActive) {
      filteredMessages.push({ messageKey, originalIndex, message });
      continue;
    }
    let hit = false;
    if (message.role) {
      if (captureTextMatches(messageKey, message.role, messageMatchState)) hit = true;
    }
    for (let itemIndex = 0; itemIndex < (message.content || []).length; itemIndex += 1) {
      const item = message.content?.[itemIndex];
      const text = String((item as any)?.text ?? "");
      if (captureTextMatches(messageKey, text, messageMatchState)) hit = true;
      const type = String((item as any)?.type ?? "").toLowerCase();
      if (type && type.includes(normalizedSearch)) {
        hit = captureMetaMatch(messageKey, `type-${itemIndex}`) || hit;
      }
      const tags = Array.isArray((item as any)?.tags) ? (item as any).tags : [];
      for (const tag of tags) {
        if (String(tag ?? "").toLowerCase().includes(normalizedSearch)) {
          hit = captureMetaMatch(messageKey, `tag-${itemIndex}-${tag}`) || hit;
        }
      }
    }
    if (hit) {
      if (searchActive && matchMode === "message") appendMatch({ id: `${messageKey}-message`, messageKey });
      filteredMessages.push({ messageKey, originalIndex, message });
    }
  }

  attachHistoryOutputFiles(filteredMessages);
  return { messages: filteredMessages, matches };
}
