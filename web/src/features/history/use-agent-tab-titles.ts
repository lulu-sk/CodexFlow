// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from "react";
import type { AgentSessionTitle } from "../../../../electron/agentSessions/titles";
import { historyCustomTitleKey, historySessionLabel } from "../../../../electron/agentSessions/shared/sessionLabel";
import type { PersistedConsoleTab } from "@/lib/console-session";
import { isTabOwnedByWindow } from "@/lib/tab-window";

/** 复用历史列表的显示名，并将多行预览压成单行。 */
export function historyTabTitle(session: Parameters<typeof historySessionLabel>[0], customTitle?: string): string {
  return historySessionLabel(session, customTitle).replace(/\s+/g, " ").trim();
}

/** 历史改名只同步仍绑定该会话的非手动标签。 */
export function applyHistoryTabTitle<T extends PersistedConsoleTab>(tab: T, session: { providerId: string; id: string; resumeId?: string }, title: string): T {
  if (tab.kind === "git" || !tab.nameSource || tab.nameSource === "manual" || tab.providerId !== session.providerId
    || !tab.historySessionId || !title || tab.name === title) return tab;
  const key = historyCustomTitleKey({ providerId: tab.providerId, id: tab.historySessionId });
  if (key !== historyCustomTitleKey(session)
    && (!session.resumeId || key !== historyCustomTitleKey({ providerId: session.providerId, id: session.resumeId }))) return tab;
  return { ...tab, name: title, nameSource: "history" };
}

/** 仅更新自动命名且会话仍匹配的标签；旧版未记录来源的名称也保守保留。 */
export function applyAgentSessionTitle<T extends PersistedConsoleTab>(tab: T, title: AgentSessionTitle): T {
  // 只有核对过历史别名的结果才可更新恢复标签，兼容旧主进程只返回引擎标题。
  if (tab.nameSource === "history" && title.historyId && tab.historySessionId === title.sessionId)
    return applyHistoryTabTitle(tab, { providerId: title.providerId, id: title.historyId, resumeId: title.sessionId }, title.title);
  if (tab.kind === "git" || (tab.nameSource !== "default" && tab.nameSource !== "agent")
    || tab.providerId !== title.providerId || tab.historySessionId !== title.sessionId
    || !title.title.trim() || tab.name === title.title) return tab;
  return { ...tab, name: title.title, nameSource: "agent" };
}

/** 检查当前窗口已绑定的会话标题；串行轮询覆盖标题晚于聊天记录落盘的情况。 */
export function useAgentTabTitles<T extends PersistedConsoleTab>(
  tabsByProject: Record<string, T[]>,
  setTabsByProject: Dispatch<SetStateAction<Record<string, T[]>>>,
  windowId: string,
  editingTabId: string | null,
  customTitles?: ReadonlyMap<string, string>,
): void {
  const pendingRequest = useRef<Promise<unknown> | null>(null);
  const requestsKey = useMemo(() => {
    const requests = Object.values(tabsByProject).flat().filter((tab) =>
      tab.kind !== "git" && isTabOwnedByWindow(tab, windowId) && tab.id !== editingTabId
      && tab.nameSource && tab.nameSource !== "manual" && tab.historySessionId
      && ["codex", "claude", "gemini", "grok", "antigravity"].includes(tab.providerId))
      .map((tab) => JSON.stringify({ providerId: tab.providerId, sessionId: tab.historySessionId! }));
    return `[${[...new Set(requests)].sort().join(",")}]`;
  }, [tabsByProject, windowId, editingTabId]);
  useEffect(() => {
    const requests = JSON.parse(requestsKey) as { providerId: string; sessionId: string }[];
    if (!requests.length || !window.host?.history?.titles) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** 一次批量查询后再安排下一次，避免慢磁盘造成请求堆积。 */
    const refresh = async () => {
      try {
        const titles: AgentSessionTitle[] = [];
        for (let offset = 0; offset < requests.length && !cancelled; offset += 64) {
          // 绑定变化不会取消主进程读取，等待旧请求结束，避免快速切换时堆积。
          await pendingRequest.current?.catch(() => {});
          if (cancelled) return;
          const request = window.host.history.titles(requests.slice(offset, offset + 64));
          pendingRequest.current = request;
          const reply = await request;
          if (reply.ok && reply.titles) titles.push(...reply.titles);
        }
        if (cancelled || !titles.length) return;
        const bySession = new Map(titles.map((title) => [`${title.providerId}:${title.sessionId}`, title]));
        setTabsByProject((current) => {
          let next = current;
          for (const [projectId, list] of Object.entries(current)) {
            const updated = list.map((tab) => {
              if (!isTabOwnedByWindow(tab, windowId) || tab.id === editingTabId) return tab;
              const title = bySession.get(`${tab.providerId}:${tab.historySessionId}`);
              return title ? applyAgentSessionTitle(tab, title) : tab;
            });
            if (updated.some((tab, index) => tab !== list[index])) {
              if (next === current) next = { ...current };
              next[projectId] = updated;
            }
          }
          return next;
        });
      } catch { /* 旧主进程或临时读取失败不影响终端使用。 */ }
      finally {
        if (!cancelled) timer = setTimeout(refresh, 5000);
      }
    };
    void refresh();
    // 改历史别名后也要废弃旧请求，避免旧结果覆盖刚保存的名字。
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [requestsKey, setTabsByProject, windowId, editingTabId, customTitles]);
}
