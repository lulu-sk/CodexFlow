import type { CodexSessionRelationship } from "../../codexSessionRelations";

type Session = {
  id: string;
  providerId?: string;
  filePath?: string;
  dirKey?: string;
  projectHash?: string;
  resumeId?: string;
  codexRelationship?: CodexSessionRelationship;
};

const CLAUDE_AGENT_PATH = /[\\/]([^\\/]+)([\\/]subagents[\\/]agent-[^\\/]+\.jsonl)$/i;

/** 只识别引擎固定的子目录，散落的 agent 文件仍遵守原有设置。 */
export function claudeAgentParent(file: string): string | undefined {
  return file.match(CLAUDE_AGENT_PATH)?.[1];
}

/** 单条更新和回退分页也只认同一来源、文件名唯一的 Claude 父会话。 */
export function findClaudeAgentParentFile<T>(file: string, lookup: (path: string) => T | undefined): T | undefined {
  const suffix = file.match(CLAUDE_AGENT_PATH)?.[2];
  if (!suffix) return;
  const stem = file.slice(0, -suffix.length);
  const jsonl = lookup(stem + ".jsonl");
  const ndjson = lookup(stem + ".ndjson");
  return jsonl && ndjson ? undefined : jsonl ?? ndjson;
}

/** Gemini 的子目录是完整父会话编号，不能靠主文件名的八位前缀推断。 */
export function geminiAgentParent(file: string): string | undefined {
  return file.replace(/\\/g, "/").match(/\/chats\/([^/]+)\/[^/]+\.jsonl$/i)?.[1];
}

/** 从后续记录补齐本页的上级，保留原始顺序和分页边界，跳过重名项。 */
export function historyPageParents<T extends Session>(page: readonly T[], items: readonly T[]): T[] {
  if (items.length <= page.length || !page.some((item) => item.codexRelationship?.parentThreadId)) return [];
  /** 各引擎独立匹配列表编号。 */
  const key = (item: T, id = item.id) => item.providerId + ":" + String(id || "").trim().toLowerCase();
  const seen = new Set(page.map((item) => key(item)));
  const end = items.indexOf(page[page.length - 1]);
  if (end < 0 || end === items.length - 1) return [];
  if (!page.some((item) => item.codexRelationship?.kind === "subagent" && item.codexRelationship.parentThreadId
    && !seen.has(key(item, item.codexRelationship.parentThreadId)))) return [];
  const byId = new Map<string, T | null>();
  for (const candidate of items) {
    const id = key(candidate);
    byId.set(id, byId.has(id) ? null : candidate);
  }
  const parents = new Set<T>();
  for (const item of page) {
    let child = item;
    while (child.codexRelationship?.kind === "subagent" && child.codexRelationship.parentThreadId) {
      const id = key(child, child.codexRelationship.parentThreadId);
      if (seen.has(id)) break;
      seen.add(id);
      const parent = byId.get(id);
      if (!parent) break;
      parents.add(parent);
      child = parent;
    }
  }
  return parents.size ? items.filter((item, index) => index > end && parents.has(item)) : [];
}

/** 逐级继承已确认的父项目，保留代理自己的工作目录，遇到循环不改归属。 */
export function inheritAgentProject<T extends Session>(session: T, parentOf: (item: T) => T | undefined): T {
  const parent = parentOf(session);
  if (!parent) return session;
  const seen = new Set([session.id]);
  let root = parent;
  while (true) {
    if (seen.has(root.id)) return session;
    seen.add(root.id);
    const next = parentOf(root);
    if (!next) break;
    root = next;
  }
  const dirKey = root.dirKey || session.dirKey;
  const projectHash = root.projectHash || session.projectHash;
  if (dirKey === session.dirKey && projectHash === session.projectHash) return session;
  return { ...session, dirKey, projectHash, codexRelationship: {
    ...session.codexRelationship, agentDirKey: session.codexRelationship?.agentDirKey ?? session.dirKey,
  } };
}

/** 将代理的原生父编号转换为列表编号，缺失、重名、跨引擎或跨来源时不挂接。 */
export function linkAgentSessions<T extends Session>(sessions: readonly T[]): T[] {
  const byNativeId = new Map<string, T | null>();
  const grokParents = new Map<string, string | null>();
  const scope = new Map<T, string>();
  const parents = new Map<T, string>();
  for (const session of sessions) {
    const { providerId: provider, filePath, resumeId, codexRelationship: relation } = session;
    if (provider === "codex") {
      const key = "codex:" + String(session.id || "").trim().toLowerCase();
      byNativeId.set(key, byNativeId.has(key) ? null : session);
      continue;
    }
    if (!provider || !filePath) continue;
    const file = filePath.replace(/\\/g, "/");
    const parts = file.split("/");
    let parent = relation?.nativeParentId;
    let nativeId = resumeId;
    let root: string;
    if (provider === "claude") {
      parent = claudeAgentParent(file);
      root = parts.slice(0, parent ? -3 : -1).join("/");
      nativeId = parts.at(-1)?.replace(/\.(?:jsonl|ndjson)$/i, "");
    } else if (provider === "gemini") {
      if (geminiAgentParent(file) !== parent) continue;
      root = parts.slice(0, parent ? -2 : -1).join("/");
    } else if (provider === "grok") {
      root = parts.slice(0, -3).join("/");
      if (parts.at(-2) !== nativeId) continue;
    } else {
      root = file.replace(/\/(?:conversations\/[^/]+|brain\/[^/]+\/\.system_generated\/logs\/[^/]+)$/i, "");
    }
    const prefix = provider + ":" + root + "/";
    scope.set(session, prefix);
    if (parent) parents.set(session, parent);
    if (nativeId) {
      const key = prefix + nativeId;
      byNativeId.set(key, byNativeId.has(key) ? null : session);
      for (const child of relation?.childSessionIds || []) {
        const previous = grokParents.get(prefix + child);
        grokParents.set(prefix + child, previous === undefined || previous === nativeId ? nativeId : null);
      }
    }
  }
  /** Codex 已有线程编号，其他引擎只在同一数据来源内匹配。 */
  const parentOf = (session: T): T | undefined => {
    const relation = session.codexRelationship;
    if (session.providerId === "codex") {
      const parent = relation?.kind === "subagent" && relation.parentThreadId?.trim().toLowerCase();
      return parent ? byNativeId.get("codex:" + parent) ?? undefined : undefined;
    }
    const prefix = scope.get(session);
    if (!prefix) return;
    const direct = parents.get(session);
    const recorded = session.providerId === "grok" && relation?.kind === "subagent" ? grokParents.get(prefix + session.resumeId) : undefined;
    const parent = direct ?? recorded;
    const target = parent && (recorded === undefined || recorded === parent) ? byNativeId.get(prefix + parent) : undefined;
    return target && target !== session ? target : undefined;
  };
  return sessions.map((session) => {
    const grouped = inheritAgentProject(session, parentOf);
    if (!scope.has(session)) return grouped;
    const direct = parents.get(session);
    const isChild = !!direct || session.codexRelationship?.kind === "subagent";
    return { ...grouped, codexRelationship: {
      ...grouped.codexRelationship, kind: isChild ? "subagent" : "main", nativeParentId: direct,
      parentThreadId: parentOf(session)?.id,
    } };
  });
}
