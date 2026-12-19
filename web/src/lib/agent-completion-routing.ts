import { findBestMatchingProjectScopeKey, normalizePathScopeKey } from "./path-scope";

export type AgentCompletionRoutePayload = {
  tabId?: string;
  providerId?: string;
  envLabel?: string;
  threadId?: string;
  cwd?: string;
  timestamp?: string;
  completionKind?: string;
  hookEventName?: string;
  notificationKind?: string;
  turnId?: string;
  agentId?: string;
  agentType?: string;
};

type CompletionRouteTab = {
  id: string;
  name: string;
  providerId: string;
  historySessionId?: string;
  engineExitCode?: number;
};

type CompletionRouteContext = {
  tabsByProject: Record<string, CompletionRouteTab[]>;
  projects: readonly { id: string; winPath: string; wslPath: string }[];
  sessionIdByTab: Record<string, string>;
  timersByTab: Record<string, { status: string; startedAt: number; manual?: boolean }>;
};

/** 按会话和项目核对通知归属，兼容共享服务继承了其它标签环境变量的情况。 */
export function resolveAgentCompletionTab(
  payload: AgentCompletionRoutePayload,
  context: CompletionRouteContext,
  purpose: "notification" | "local-start" = "notification",
): string | null {
  const direct = String(payload.tabId || "").trim();
  const providerId = String(payload.providerId || "codex").trim().toLowerCase();
  const envLabel = String(payload.envLabel || "").trim();
  const tabs = Object.entries(context.tabsByProject).flatMap(([projectId, list]) =>
    (list || []).filter((tab) => String(tab.providerId || "").trim().toLowerCase() === providerId).map((tab) => ({ tab, projectId })),
  );
  const directTab = tabs.find(({ tab }) => tab.id === direct);
  // 未标记来源的外部终端不能凭项目路径结束应用内任务。
  if (!direct && providerId === "codex") return null;
  const threadId = String(payload.threadId || "").trim().toLowerCase();
  const cwd = normalizePathScopeKey(payload.cwd || "");
  const scopes = context.projects.flatMap((project) => [project.winPath, project.wslPath]).filter(Boolean);
  const bestScope = cwd ? findBestMatchingProjectScopeKey(cwd, scopes) : "";
  const projectIds = new Set(context.projects.filter((project) =>
    bestScope && [project.winPath, project.wslPath].some((scope) => normalizePathScopeKey(scope) === bestScope),
  ).map((project) => project.id));
  const isSubagent = String(payload.completionKind || "").trim().toLowerCase() === "subagent" || payload.hookEventName === "SubagentStop"
    || (providerId !== "codex" && !!(payload.agentId || payload.agentType));
  const eventAt = Date.parse(payload.timestamp || "");
  const candidates = tabs.filter(({ tab, projectId }) => {
    if (tab.engineExitCode || (cwd && (bestScope || providerId === "codex") && !projectIds.has(projectId))) return false;
    const timer = context.timersByTab[tab.id];
    return !(timer?.status === "working" && Number.isFinite(eventAt) && eventAt < timer.startedAt - 2_000);
  });
  /** 优先读取当前运行中的绑定，避免持久化的旧编号覆盖新会话。 */
  const boundSession = ({ tab }: typeof tabs[number]): string =>
    String(context.sessionIdByTab[tab.id] || tab.historySessionId || "").trim().toLowerCase();
  if (purpose === "local-start") {
    // 缺失开始通知时，其他引擎也可以用完成通知唤醒核对。Codex 保留完整的提交事件约束。
    if (!directTab || !threadId || !Number.isFinite(eventAt) || isSubagent || payload.agentId || payload.agentType) return null;
    if (payload.notificationKind && payload.notificationKind !== "started") return null;
    if (providerId === "codex" && (payload.notificationKind !== "started" || payload.hookEventName !== "UserPromptSubmit"
      || !payload.turnId?.trim() || !projectIds.has(directTab.projectId))) return null;
    if (tabs.some((candidate) => boundSession(candidate) === threadId)) return null;
    // 共用标签号的终端可能启动得更晚。只在提交当时已经工作的终端里查找候选。
    const working = candidates.filter(({ tab, projectId }) => {
      const timer = context.timersByTab[tab.id];
      return projectId === directTab.projectId && timer?.status === "working" && !timer.manual && timer.startedAt <= eventAt;
    });
    if (working.some(({ tab }) => tab.id === direct)) return direct;
    // 借用其他标签只为暂存通知，写回前仍须按本轮输入确认唯一归属。
    return working[0]?.tab.id ?? null;
  }
  const sessionMatches = isSubagent || !threadId ? [] : candidates.filter((candidate) => boundSession(candidate) === threadId);
  if (providerId !== "codex") {
    // 旧通知没有标签时仍须满足原有名称约束，不能借会话号放宽入口。
    if (!direct) {
      const matches = tabs.filter(({ tab }) => !envLabel || String(tab.name || "").trim() === envLabel);
      return matches.length === 1 && candidates.includes(matches[0]) && (!sessionMatches.length || sessionMatches.includes(matches[0]))
        ? matches[0].tab.id : null;
    }
    if (sessionMatches.length === 1) {
      const owner = sessionMatches[0];
      // 缺少可识别的目录时只允许在已知的同一项目内纠正。
      if (owner.tab.id === direct) return direct;
      if (!bestScope && owner.projectId !== directTab?.projectId) return null;
      const active = context.timersByTab[owner.tab.id]?.status === "working";
      if (!context.sessionIdByTab[owner.tab.id] && (!Number.isFinite(eventAt) || (!active && payload.notificationKind !== "started"))) return null;
      return owner.tab.id;
    }
    if (sessionMatches.length > 1) return sessionMatches.find(({ tab }) => tab.id === direct)?.tab.id || null;
    // 已知归属与本轮或项目冲突时不能回落到错投标签。缺少证据时仍由原标签处理任务状态。
    if (threadId && !isSubagent && tabs.some((entry) => boundSession(entry) === threadId)) return null;
    return directTab && candidates.includes(directTab) ? direct : null;
  }
  if (sessionMatches.length === 1) return sessionMatches[0].tab.id;
  if (sessionMatches.length > 1) return sessionMatches.find(({ tab }) => tab.id === direct)?.tab.id || null;
  const validDirect = candidates.find(({ tab }) => tab.id === direct);
  if (validDirect && (isSubagent || !threadId || !boundSession(validDirect) || boundSession(validDirect) === threadId))
    return validDirect.tab.id;
  // 缺少已绑定编号时，只恢复同项目唯一正在运行且尚未绑定的标签。
  if (!threadId || !cwd) return null;
  const activeUnbound = candidates.filter((candidate) =>
    context.timersByTab[candidate.tab.id]?.status === "working" && !boundSession(candidate),
  );
  return activeUnbound.length === 1 ? activeUnbound[0].tab.id : null;
}
