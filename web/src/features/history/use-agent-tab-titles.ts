// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { AgentSessionTitle } from "../../../../electron/agentSessions/titles";
import type { PersistedConsoleTab } from "@/lib/console-session";
import { isTabOwnedByWindow } from "@/lib/tab-window";

/** 仅更新自动命名且会话仍匹配的标签；旧版未记录来源的名称也保守保留。 */
export function applyAgentSessionTitle<T extends PersistedConsoleTab>(tab: T, title: AgentSessionTitle): T {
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
): void {
  useEffect(() => {
    const tabs = Object.values(tabsByProject).flat().filter((tab) =>
      tab.kind !== "git" && isTabOwnedByWindow(tab, windowId) && tab.id !== editingTabId
      && (tab.nameSource === "default" || tab.nameSource === "agent") && tab.historySessionId
      && ["codex", "claude", "gemini", "grok"].includes(tab.providerId));
    if (!tabs.length || !window.host?.history?.titles) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** 一次批量查询后再安排下一次，避免慢磁盘造成请求堆积。 */
    const refresh = async () => {
      try {
        const titles: AgentSessionTitle[] = [];
        for (let offset = 0; offset < tabs.length && !cancelled; offset += 64) {
          const reply = await window.host.history.titles(tabs.slice(offset, offset + 64).map((tab) => ({
            providerId: tab.providerId, sessionId: tab.historySessionId!,
          })));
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
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [tabsByProject, setTabsByProject, windowId, editingTabId]);
}
