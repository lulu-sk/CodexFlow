// SPDX-License-Identifier: Apache-2.0
import type { ConsoleTab } from "@/app/app-shared";
import type { HistoryAPI, HistorySummary, Project } from "@/types/host";
import { canResumeHistorySession } from "@/features/history/session-tree";
import type { ControlAction } from "../../../electron/aiControl/protocol";

type Resume = Extract<ControlAction, { op: "resume" }>;
type Choice = { row: HistorySummary; project: Project };
export type ResumeRef = Pick<HistorySummary, "providerId" | "filePath" | "id" | "resumeId"> & { owner: string; projectId: string };

/** 短编号只属于发起终端，重新查询时还要核对项目、文件和原生编号。 */
export function resumeReference(refs: Map<string, ResumeRef>, owner: string, id?: string) {
  if (!id?.startsWith("h:")) return;
  const ref = refs.get(id);
  if (!ref || ref.owner !== owner) throw new Error("Unknown or expired history ID. Search again");
  return ref;
}

/** 不允许把缺失或有特殊含义的编号带入各引擎的启动命令。 */
function hasResumeTarget(row: HistorySummary) {
  const id = row.resumeId;
  if (!row.filePath || !id || !canResumeHistorySession(row) || !/^[a-z0-9][a-z0-9_-]{0,159}$/i.test(id) || /^latest$/i.test(id)) return false;
  if (row.providerId === "codex" && row.resumeMode !== "modern") return false;
  return row.providerId === "antigravity" || row.providerId === "gemini"
    || /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id);
}

/** 仅在范围内精确且唯一时选中；关键词、重名和未扫完的标题只供挑选。 */
export async function findResumeHistory(history: HistoryAPI, action: Resume, scope: Parameters<HistoryAPI["list"]>[0],
  ref: ResumeRef | undefined, self: { provider: string; id?: string }, resolve: (row: HistorySummary) => Promise<Project | undefined>) {
  const query = ref?.resumeId || action.id || action.title || action.query!;
  const request = { ...scope, query, controlProvider: action.provider ?? ref?.providerId };
  let result = await history.list({ ...request, controlSearch: action.id ? "id" : action.title ? "title" : "query" });
  let search = !!action.query;
  if (action.title && result.ok && !result.sessions?.length && !result.summaryPending) {
    search = true;
    result = await history.list({ ...request, controlSearch: "query" });
  }
  if (!result.ok || !result.sessions) throw new Error("History lookup failed");
  const rows = result.sessions.filter(row => (!action.provider || row.providerId === action.provider)
    && (!ref || row.providerId === ref.providerId && row.filePath === ref.filePath && row.id === ref.id && row.resumeId === ref.resumeId));
  const matches: Choice[] = [];
  for (const row of rows) {
    if (!hasResumeTarget(row) || row.providerId === self.provider && self.id && [row.id, row.resumeId].includes(self.id)) continue;
    const project = await resolve(row);
    if (!project || ref && ref.projectId !== project.id) continue;
    matches.push({ row, project });
    if (matches.length > 5) break;
  }
  const incomplete = !!(result.summaryPending || result.searchLimited || result.bodyStatus && result.bodyStatus !== "ready");
  // 短编号已逐项核对文件、项目和原生编号，不必等待其他项目完成扫描。
  const target = !search && (!incomplete || ref) && rows.length === 1 && !(action.title && action.scope) ? matches[0] : undefined;
  return { target, matches, incomplete, more: !!result.searchLimited || matches.length > 5,
    body: search ? result.bodyStatus ?? "off" : undefined };
}

/** 只发区分候选所需的字段，不把文件路径或整条消息交给模型。 */
export function resumeCandidates(result: Awaited<ReturnType<typeof findResumeHistory>>, refs: Map<string, ResumeRef>, owner: string,
  source: Project, label: (project: Project) => string) {
  const candidates = result.matches.slice(0, 5).map(({ row, project }) => {
    let key: string;
    do { key = "h:" + crypto.randomUUID().slice(0, 8); } while (refs.has(key));
    const { id, resumeId, providerId, filePath, controlTitle, controlSnippet } = row;
    refs.set(key, { owner, projectId: project.id, id, resumeId, providerId, filePath });
    if (refs.size > 128) refs.delete(refs.keys().next().value!);
    return { id: key, provider: providerId, title: (controlTitle || row.title).slice(0, 80),
      date: new Date(row.date).toISOString().slice(0, 16) + "Z", ...(project.id !== source.id && { project: label(project) }),
      ...(controlSnippet && { snippet: controlSnippet }) };
  });
  return { ok: true, state: "candidates", candidates, ...(result.more && { more: true }),
    ...(result.incomplete && { incomplete: true }), ...(result.body && result.body !== "ready" && { body: result.body }) };
}

/** 包括未联动和其他窗口的标签，绑定不唯一或正在换号时不得另开。 */
export function boundResumeTab({ project, row }: Choice, tabs: Record<string, ConsoleTab[]>, ids: Record<string, string>) {
  let found: ConsoleTab | undefined;
  for (const [projectId, list] of Object.entries(tabs)) {
    for (const tab of list) {
      if (tab.providerId !== row.providerId || ![ids[tab.id], tab.historySessionId].includes(row.resumeId)) continue;
      if (found || projectId !== project.id || (ids[tab.id] || tab.historySessionId) !== row.resumeId)
        throw new Error("Ambiguous or changed binding. Check tabs");
      found = tab;
    }
  }
  return found;
}
