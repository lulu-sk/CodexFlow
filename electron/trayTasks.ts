// SPDX-License-Identifier: Apache-2.0
import { states, type TrayTask } from "./trayState";
import type { HistorySummary } from "./history";
import { getHistoryPageCursor } from "./agentSessions/shared/sessionPagination";

/** 标签和会话名称只展示末段，去掉控制符与菜单助记符。 */
export function shortName(text: string) {
  return text.split(/[\\/]/).pop()!.replace(/[\x00-\x1f&]/g, " ").trim().slice(0, 48);
}
/** 只接受已知页面自己的标签，丢弃正文等多余字段。 */
export function readTasks(value: unknown, owns: (tab: string) => boolean) {
  const tasks = new Map<string, TrayTask>();
  if (!Array.isArray(value)) return tasks;
  for (const row of value.slice(0, 4096)) {
    if (!row || !states.includes(row.state) || ![row.tab, row.provider, row.session, row.project, row.name].every(v => typeof v === "string" && v.length <= 512)
      || !row.tab || !row.provider || ![row.turn, row.at, row.unread].every(n => Number.isSafeInteger(n) && n >= 0)
      || [row.clock, row.pausedAt, row.pausedMs, row.elapsedMs].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 0))
      || typeof row.running !== "boolean" || !owns(row.tab)) continue;
    tasks.set(row.tab, { tab: row.tab, turn: row.turn, clock: row.clock, manual: row.manual === true || undefined, timerHidden: row.timerHidden === true || undefined, muted: row.muted === true || undefined,
      elapsedMs: row.elapsedMs, pausedAt: row.pausedAt, pausedMs: row.pausedMs, at: row.at, state: row.state, running: row.running, unread: row.unread,
      name: shortName(row.name), provider: shortName(row.provider), project: shortName(row.project), session: row.session });
  }
  return tasks;
}
/** 分组不改变原来的计时与未读口径。 */
export function taskCounts(tasks: TrayTask[]) {
  let runningCount = 0, completedCount = 0, errorCount = 0;
  for (const t of tasks) {
    if (t.running) runningCount++;
    if (t.state === "failed") errorCount++;
    completedCount += t.unread;
  }
  return { runningCount, completedCount, errorCount };
}
/** 同类按最早待处理时间排序。 */
export function taskGroups(tasks: TrayTask[]) {
  const pending = tasks.filter(t => states.indexOf(t.state) < 4)
    .sort((a, b) => states.indexOf(a.state) - states.indexOf(b.state) || a.at - b.at);
  return { pending, running: tasks.filter(t => t.state === "running"), completed: tasks.filter(t => t.state === "completed") };
}
/** 历史记录可能使用恢复编号，匹配时也要核对引擎。 */
export function matchesTask(t: Pick<TrayTask, "provider" | "session">, item: Pick<HistorySummary, "id" | "resumeId" | "providerId">) {
  return t.provider === item.providerId && !!t.session && (t.session === item.id || t.session === item.resumeId);
}
/** 索引已按日期排序，小缓存只保留补位所需的摘要。 */
export function recentSessions(items: HistorySummary[], tasks: TrayTask[], title: (item: HistorySummary) => string, visible?: (item: HistorySummary) => boolean) {
  const seen = new Set<string>();
  const recent = [];
  for (const item of items) {
    if ((visible && !visible(item)) || item.codexRelationship?.kind === "subagent" || tasks.some(t => t.state !== "idle" && matchesTask(t, item))) continue;
    const { key } = getHistoryPageCursor(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const { providerId, id, resumeId } = item;
    recent.push({ key, providerId, id, resumeId, title: shortName(title(item)) || shortName(id) });
    if (recent.length === 10) break;
  }
  return recent;
}
