// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import crypto from "node:crypto";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { execInWslAsync, getSessionsRootsFastAsync, uncToWsl } from "./wsl";
import { isWslSharePath } from "./wslAccessPolicy";
import { isHistoryDeleteStagingName } from "./historyFastDelete";
import { isNewerCodexRollout, parseCodexRolloutFileName } from "./codexRollout";
import { isCodexHistoryFile, openCodexHistorySource, plainCodexHistoryPath } from "./codexHistoryStorage";

export type CodexSessionKind = "main" | "subagent" | "unknown";

export type CodexSessionRelationship = {
  kind: CodexSessionKind;
  /** 其他引擎写入的原始父编号和子会话清单，解析后复用统一的树和删除计划。 */
  nativeParentId?: string;
  childSessionIds?: string[];
  threadSpawn?: boolean;
  parentThreadId?: string;
  agentNickname?: string;
  agentRole?: string;
  agentDepth?: number;
  /** 子代理归入父项目后，用于解析正文相对路径的原始工作目录。 */
  agentDirKey?: string;
  forkedFromId?: string;
  historyBaseThreadId?: string;
};

export type CodexSessionRecord = {
  id: string;
  filePath: string;
  mtimeMs: number;
  size: number;
  relationship: CodexSessionRelationship;
  providerId?: string;
  auxiliaryVersion?: string;
};

export type CodexRelationPlanItem = CodexSessionRecord & {
  title: string;
  depth: number;
};

export type CodexRelationDeletePlan = {
  supported: boolean;
  targetId?: string;
  rootId?: string;
  version?: string;
  items: CodexRelationPlanItem[];
  externalReferenceIds: string[];
  reason?: string;
};

export type CodexRelationPlanFileCheck = {
  ok: boolean;
  reason?: "missing" | "changed";
};

const FIRST_LINE_MAX_BYTES = 128 * 1024;

/**
 * 规范化会话编号，避免因空白或历史数据大小写差异导致关系匹配失败。
 */
function normalizeId(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * 合并 Windows 大小写和 WSL 共享别名，保留 WSL 内部路径的大小写。
 */
export function codexSessionPathKey(filePath: string): string {
  const normalized = String(filePath || "").trim().replace(/\\/g, "/");
  const wsl = /^\/\/(?:\?\/unc\/)?wsl(?:\.localhost|\$)\/+([^/]+)(.*)$/i.exec(normalized);
  return wsl ? `//wsl.localhost/${wsl[1].toLowerCase()}${wsl[2]}` : normalized.toLowerCase();
}

/**
 * 从首条 JSONL 记录提取 Codex 现代会话元数据。
 */
function getSessionMeta(record: unknown): Record<string, any> | null {
  if (!record || typeof record !== "object") return null;
  const source = record as Record<string, any>;
  if (source.type === "session_meta" && source.payload && typeof source.payload === "object")
    return source.payload as Record<string, any>;
  if (source.type === "session_meta") return source;
  return null;
}

/**
 * 从 Codex 的 serde 枚举形状中查找 thread_spawn 载荷。
 */
function findThreadSpawnSource(source: unknown): Record<string, any> | null {
  if (!source || typeof source !== "object") return null;
  const sourceObject = source as Record<string, any>;
  const subagent = sourceObject.subagent ?? sourceObject.sub_agent;
  if (!subagent || typeof subagent !== "object") return null;
  const subagentObject = subagent as Record<string, any>;
  const threadSpawn = subagentObject.thread_spawn ?? subagentObject.threadSpawn;
  return threadSpawn && typeof threadSpawn === "object" ? threadSpawn as Record<string, any> : null;
}

/**
 * 判断会话来源是否由 Codex 子代理产生；review、compact 等内部子代理可能没有 thread_spawn 载荷。
 */
function hasNonRootAgentSource(source: unknown): boolean {
  if (!source || typeof source !== "object") return false;
  const sourceObject = source as Record<string, any>;
  const subagent = sourceObject.subagent ?? sourceObject.sub_agent;
  const internal = sourceObject.internal ?? sourceObject.internal_session;
  const hasVariant = (value: unknown) => typeof value === "string" ? value.trim().length > 0 : !!value && typeof value === "object";
  return hasVariant(subagent) || hasVariant(internal);
}

/**
 * 将 Codex 会话元数据转换为界面与清理逻辑共用的关系描述。
 */
export function extractCodexSessionRelationship(record: unknown): CodexSessionRelationship {
  const meta = getSessionMeta(record);
  if (!meta) return { kind: "unknown" };
  const threadSpawn = findThreadSpawnSource(meta.source);
  const parentThreadId = normalizeId(meta.parent_thread_id ?? threadSpawn?.parent_thread_id);
  const agentDepthRaw = threadSpawn?.depth;
  const agentDepth = typeof agentDepthRaw === "number" && Number.isFinite(agentDepthRaw)
    ? Math.max(0, Math.floor(agentDepthRaw))
    : undefined;
  const forkedFromId = normalizeId(meta.forked_from_id);
  const historyBase = meta.history_base && typeof meta.history_base === "object"
    ? meta.history_base as Record<string, any>
    : null;
  const historyBaseThreadId = normalizeId(historyBase?.thread_id ?? historyBase?.threadId);
  const isSubagent = hasNonRootAgentSource(meta.source);
  const agentNicknameRaw = meta.agent_nickname ?? threadSpawn?.agent_nickname ?? threadSpawn?.agentNickname;
  const agentRoleRaw = meta.agent_role ?? meta.agent_type
    ?? threadSpawn?.agent_role ?? threadSpawn?.agentRole ?? threadSpawn?.agent_type ?? threadSpawn?.agentType;
  return {
    kind: isSubagent ? "subagent" : "main",
    threadSpawn: !!threadSpawn,
    parentThreadId: parentThreadId || undefined,
    agentNickname: typeof agentNicknameRaw === "string" && agentNicknameRaw.trim() ? agentNicknameRaw.trim() : undefined,
    agentRole: typeof agentRoleRaw === "string" && agentRoleRaw.trim() ? agentRoleRaw.trim() : undefined,
    agentDepth,
    forkedFromId: forkedFromId || undefined,
    historyBaseThreadId: historyBaseThreadId || undefined,
  };
}

/**
 * 递归收集指定目录下的 JSONL 会话文件，并忽略符号链接以避免跳出 Codex 数据目录。
 */
async function collectJsonlFiles(root: string, output: string[], coverage?: Map<string, string>): Promise<void> {
  if (coverage) coverage.set(root, await readDirectoryVersion(root));
  const entries = await fsp.readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" && (!coverage || coverage.get(root) === "missing")) return [];
    throw error;
  });
  for (const entry of entries) {
    const itemPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (isHistoryDeleteStagingName(entry.name)) continue;
      await collectJsonlFiles(itemPath, output, coverage);
      continue;
    }
    if (coverage && entry.isSymbolicLink()) throw new Error("Codex 会话目录包含未复核的链接");
    if (entry.isFile() && isCodexHistoryFile(entry.name)) output.push(itemPath);
  }
}

/** 核对扫描期间目录范围是否发生变化，避免漏掉刚写入的派生会话。 */
async function readDirectoryVersion(root: string): Promise<string> {
  const stat = await fsp.stat(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) return "missing";
  if (!stat.isDirectory()) throw new Error("Codex 会话目录不可用");
  return `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

/**
 * 返回指定范围的会话根目录；归档范围用于补充列表索引未覆盖的引用保护。
 */
async function getCodexSessionRoots(scope: "all" | "archived", includeWsl = true): Promise<string[]> {
  const activeRoots = await getSessionsRootsFastAsync(includeWsl);
  const roots = new Set<string>();
  for (const activeRoot of activeRoots) {
    const normalized = String(activeRoot || "").trim();
    if (!normalized) continue;
    if (scope === "all") roots.add(normalized);
    if (path.basename(normalized).toLowerCase() === "sessions")
      roots.add(path.join(path.dirname(normalized), "archived_sessions"));
  }
  const existing: string[] = [];
  for (const root of roots) {
    try {
      if ((await fsp.stat(root)).isDirectory()) existing.push(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return existing;
}

/**
 * 扫描指定范围内稳定、可解析的会话元数据；默认包含活跃与归档记录。
 */
export async function collectCodexSessionRecords(
  scope: "all" | "archived" = "all", includeWsl = true,
): Promise<CodexSessionRecord[]> {
  return await readCodexSessionRecords(await getCodexSessionRoots(scope, includeWsl));
}

/** 读取关系元数据。明确删除 WSL 历史时，任一未覆盖条目都阻止删除。 */
async function readCodexSessionRecords(roots: Iterable<string>, strict = false): Promise<CodexSessionRecord[]> {
  const filePaths: string[] = [];
  const coverage = strict ? new Map<string, string>() : undefined;
  for (const root of roots) await collectJsonlFiles(root, filePaths, coverage);
  const seenPaths = new Set<string>();
  const records: CodexSessionRecord[] = [];
  for (const filePath of filePaths) {
    const key = codexSessionPathKey(filePath);
    if (!key || seenPaths.has(key)) continue;
    seenPaths.add(key);
    try {
      const source = await openCodexHistorySource(filePath);
      const actualKey = codexSessionPathKey(source.filePath);
      if (actualKey !== key && seenPaths.has(actualKey)) { await source.close(); continue; }
      seenPaths.add(actualKey);
      let record: any;
      try {
        const header = await source.prefix(FIRST_LINE_MAX_BYTES, true);
        if (header.length >= FIRST_LINE_MAX_BYTES) throw new Error("Codex 会话头超过关系扫描上限");
        record = JSON.parse(header.toString("utf8").replace(/^\uFEFF/, ""));
      } finally { await source.close(); }
      const before = source.stat;
      const meta = getSessionMeta(record);
      const id = normalizeId(meta?.id ?? meta?.session_id ?? record?.id ?? record?.session_id);
      if (strict && (!meta || !id)) throw new Error("Codex 会话缺少可校验的元数据");
      if (!id) continue;
      const relationship = extractCodexSessionRelationship(record);
      if (strict && meta?.history_base != null && !relationship.historyBaseThreadId)
        throw new Error("Codex 会话的历史前缀引用不完整");
      const after = await fsp.stat(source.filePath);
      if (before.mtimeMs !== after.mtimeMs || before.size !== after.size) throw new Error("Codex 关系扫描期间文件发生变化，请重试");
      records.push({
        id,
        filePath: source.filePath,
        mtimeMs: after.mtimeMs,
        size: after.size,
        relationship,
      });
    } catch (error) {
      throw new Error(`Codex 关系扫描不完整，无法确认会话引用：${String(error)}`);
    }
  }
  for (const [directory, version] of coverage ?? [])
    if (await readDirectoryVersion(directory) !== version) throw new Error("Codex 会话目录在复核期间发生变化");
  return records;
}

/** 显式删除时只补查目标 WSL 发行版，兼顾目标所在的历史根和当前 CODEX_HOME。 */
export async function collectWslCodexDeletionRecords(filePaths: readonly string[]): Promise<CodexSessionRecord[]> {
  const targets = filePaths.filter(isWslSharePath);
  if (!targets.length) return [];
  const homes = new Set<string>();
  const distros = new Set<string>();
  for (const target of targets) {
    const normalized = path.win32.normalize(plainCodexHistoryPath(target)).replace(/^\\\\\?\\UNC\\/i, "\\\\");
    const distro = uncToWsl(normalized)?.distro;
    const home = /^(.*)\\(?:sessions(?:\\\d{4}\\\d{2}\\\d{2})?|archived_sessions)\\[^\\]+$/i.exec(normalized)?.[1];
    if (!distro || !home) throw new Error("无法确定待删除 WSL 历史的会话根");
    distros.add(distro);
    homes.add(home);
  }
  for (const distro of distros) {
    const home = await execInWslAsync(distro, 'wslpath -w "${CODEX_HOME:-$HOME/.codex}"');
    const normalized = home ? path.win32.normalize(home).replace(/^\\\\\?\\UNC\\/i, "\\\\") : "";
    const homeDistro = uncToWsl(normalized)?.distro.toLowerCase();
    if (!/^[a-z]:\\/i.test(normalized) && homeDistro !== distro.toLowerCase())
      throw new Error("无法确认 WSL Codex 的活跃会话目录");
    homes.add(normalized);
  }
  return await readCodexSessionRecords(Array.from(homes).flatMap((home) =>
    ["sessions", "archived_sessions"].map((directory) => path.win32.join(home, directory)),
  ), true);
}

/**
 * 为关系树选择每个会话的当前版本；实际删除仍需保留所有物理记录。
 */
function uniqueRecordsById(records: readonly CodexSessionRecord[]): CodexSessionRecord[] {
  const byId = new Map<string, CodexSessionRecord>();
  for (const record of records) {
    const previous = byId.get(record.id);
    if (!previous || isNewerCodexRollout(
      { ...record, date: record.mtimeMs }, { ...previous, date: previous.mtimeMs },
    )) byId.set(record.id, record);
  }
  return Array.from(byId.values());
}

/**
 * 根据最新文件元数据计算关联删除树，并检查树外的分叉历史引用。
 */
export function buildCodexRelationDeletePlan(
  targetFilePath: string,
  records: readonly CodexSessionRecord[],
  titleById: ReadonlyMap<string, string>,
): CodexRelationDeletePlan {
  const uniqueRecords = uniqueRecordsById(records);
  const targetKey = codexSessionPathKey(plainCodexHistoryPath(targetFilePath));
  const target = records.find((record) => codexSessionPathKey(plainCodexHistoryPath(record.filePath)) === targetKey);
  if (!target) return { supported: false, items: [], externalReferenceIds: [], reason: "not_found" };
  if (target.relationship.kind === "unknown")
    return { supported: false, items: [], externalReferenceIds: [], reason: "unrecognized" };

  const byId = new Map(uniqueRecords.map((record) => [record.id, record]));
  const filesById = new Map<string, Map<string, CodexSessionRecord>>();
  for (const record of records) {
    const files = filesById.get(record.id) || new Map<string, CodexSessionRecord>();
    files.set(codexSessionPathKey(record.filePath), record);
    filesById.set(record.id, files);
  }
  let root = target;
  const visitedParents = new Set<string>([target.id]);
  while (root.relationship.parentThreadId) {
    const parent = byId.get(root.relationship.parentThreadId);
    if (!parent) break;
    if (visitedParents.has(parent.id))
      return { supported: false, items: [], externalReferenceIds: [], reason: "cycle" };
    visitedParents.add(parent.id);
    root = parent;
  }

  const children = new Map<string, CodexSessionRecord[]>();
  for (const record of uniqueRecords) {
    const parentId = record.relationship.parentThreadId;
    if (!parentId) continue;
    const existing = children.get(parentId) || [];
    existing.push(record);
    children.set(parentId, existing);
  }
  for (const childList of children.values()) childList.sort((a, b) => a.mtimeMs - b.mtimeMs);

  const items: CodexRelationPlanItem[] = [];
  const queued = new Set<string>();
  const queue: Array<{ record: CodexSessionRecord; depth: number }> = [{ record: root, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || queued.has(current.record.id)) continue;
    queued.add(current.record.id);
    for (const record of filesById.get(current.record.id)?.values() || []) {
      items.push({ ...record, title: titleById.get(record.id) || record.id, depth: current.depth });
    }
    for (const child of children.get(current.record.id) || []) queue.push({ record: child, depth: current.depth + 1 });
  }

  const externalReferenceIds = findCodexExternalReferenceIds(items, records);
  const versionSource = [
    ...items.map((item) => `${item.id}|${codexSessionPathKey(item.filePath)}|${item.mtimeMs}|${item.size}|${item.auxiliaryVersion ?? ""}|${item.relationship.parentThreadId ?? ""}`),
    ...externalReferenceIds.map((id) => `external|${id}`),
  ].join("\n");
  return {
    supported: true,
    targetId: target.id,
    rootId: root.id,
    version: crypto.createHash("sha256").update(versionSource).digest("hex"),
    items,
    externalReferenceIds,
  };
}

/** 找出删除范围之外的历史依赖，包括同一逻辑会话中保留的物理版本。 */
export function findCodexExternalReferenceIds(
  items: readonly CodexSessionRecord[],
  records: readonly CodexSessionRecord[],
): string[] {
  const plannedIds = new Set(items.map((item) => item.id));
  const plannedPaths = new Set(items.map((item) => codexSessionPathKey(plainCodexHistoryPath(item.filePath))));
  const plannedRolloutIds = new Set(items.map((item) => parseCodexRolloutFileName(item.filePath)?.rolloutId || item.id));
  return Array.from(new Set(records
    .filter((record) => !plannedPaths.has(codexSessionPathKey(plainCodexHistoryPath(record.filePath))))
    .filter((record) => {
      const relation = record.relationship;
      return !!relation.forkedFromId && plannedIds.has(relation.forkedFromId)
        || !!relation.historyBaseThreadId && plannedRolloutIds.has(relation.historyBaseThreadId);
    })
    .map((record) => record.id)))
    .sort();
}

/**
 * 从关联删除计划中选取仅当前会话或整棵关联树的删除目标。
 */
export function selectCodexRelationDeleteItems(
  plan: CodexRelationDeletePlan,
  mode: "current" | "tree",
): CodexRelationPlanItem[] {
  if (mode === "tree") return plan.items;
  return plan.items.filter((item) => item.id === plan.targetId);
}

/**
 * 仅复核指定文件签名，避免确认删除当前会话时再次扫描全部历史目录。
 * 未传入文件列表时复核整棵计划，用于整树删除的安全校验。
 */
export async function verifyCodexRelationPlanFiles(
  plan: CodexRelationDeletePlan,
  items: readonly CodexRelationPlanItem[] = plan.items,
): Promise<CodexRelationPlanFileCheck> {
  if (!plan.supported || !plan.version || items.length === 0)
    return { ok: false, reason: "missing" };
  return verifyCodexSessionFiles(items);
}

/** 批量删除与关联删除共用文件签名复核，不必为每个选中项重建整棵关系树。 */
export async function verifyCodexSessionFiles(items: readonly CodexSessionRecord[]): Promise<CodexRelationPlanFileCheck> {
  const checks = await Promise.all(items.map(async (item) => {
    try {
      const stat = await fsp.stat(item.filePath);
      return stat.isFile() && stat.mtimeMs === item.mtimeMs && stat.size === item.size;
    } catch {
      return false;
    }
  }));
  return checks.every(Boolean) ? { ok: true } : { ok: false, reason: "changed" };
}
