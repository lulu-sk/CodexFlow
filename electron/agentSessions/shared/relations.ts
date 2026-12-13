import type { CodexSessionRelationship } from "../../codexSessionRelations";

type Session = {
  id: string;
  providerId?: string;
  filePath?: string;
  resumeId?: string;
  codexRelationship?: CodexSessionRelationship;
};

/** 只识别引擎固定的子目录，散落的 agent 文件仍遵守原有设置。 */
export function claudeAgentParent(file: string): string | undefined {
  return file.replace(/\\/g, "/").match(/\/([^/]+)\/subagents\/agent-[^/]+\.jsonl$/i)?.[1];
}

/** Gemini 的子目录是完整父会话编号，不能靠主文件名的八位前缀推断。 */
export function geminiAgentParent(file: string): string | undefined {
  return file.replace(/\\/g, "/").match(/\/chats\/([^/]+)\/[^/]+\.jsonl$/i)?.[1];
}

/** 将代理的原生父编号转换为列表编号，缺失、重名、跨引擎或跨来源时不挂接。 */
export function linkAgentSessions<T extends Session>(sessions: readonly T[]): T[] {
  const byNativeId = new Map<string, T | null>();
  const grokParents = new Map<string, string | null>();
  const scope = new Map<T, string>();
  const parents = new Map<T, string>();
  for (const session of sessions) {
    const { providerId: provider, filePath, resumeId, codexRelationship: relation } = session;
    if (!provider || provider === "codex" || !filePath) continue;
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
  return sessions.map((session) => {
    const prefix = scope.get(session);
    if (!prefix) return session;
    const relation = session.codexRelationship;
    const direct = parents.get(session);
    const recorded = session.providerId === "grok" && relation?.kind === "subagent" ? grokParents.get(prefix + session.resumeId) : undefined;
    const parent = direct ?? recorded;
    const isChild = !!direct || relation?.kind === "subagent";
    const target = parent && (recorded === undefined || recorded === parent) ? byNativeId.get(prefix + parent) : undefined;
    return { ...session, codexRelationship: {
      ...relation, kind: isChild ? "subagent" : "main", nativeParentId: direct,
      parentThreadId: target && target !== session ? target.id : undefined,
    } };
  });
}
