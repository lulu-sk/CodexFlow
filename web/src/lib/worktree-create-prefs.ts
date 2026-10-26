// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { BUILT_IN_AGENT_PROVIDER_IDS, isBuiltInAgentProviderId, type BuiltInAgentProviderId } from "@/lib/providers/ids";
import { projectPathKey } from "./project-identity";

/**
 * worktree 创建面板（“从分支创建 worktree”）的轻量持久化。
 *
 * 设计目标
 * - 按 repoProjectId（项目节点 id）隔离保存：每个项目独立记录上次设置；
 * - 仅保存“可跨会话复用”的字段（去除 blob/previewUrl 等运行态字段）；
 * - 初始提示词在“已发送”后会被调用方清空（本模块提供清空接口）。
 */

const WORKTREE_CREATE_PREFS_STORAGE_KEY = "codexflow.worktreeCreatePrefs.v1";
const WORKTREE_CREATE_PREFS_VERSION = 1 as const;

export type GitWorktreeProviderId = BuiltInAgentProviderId;

export type PersistedWorktreePromptChip = {
  chipKind?: "file" | "image" | "rule";
  winPath?: string;
  wslPath?: string;
  fileName?: string;
  isDir?: boolean;
  rulePath?: string;
};

export type WorktreeCreatePrefs = {
  baseBranch: string;
  remarkBaseName: string;
  selectedChildWorktreeIds: string[];
  promptChips: PersistedWorktreePromptChip[];
  promptDraft: string;
  useYolo: boolean;
  useMultipleModels: boolean;
  singleProviderId: GitWorktreeProviderId;
  multiCounts: Record<GitWorktreeProviderId, number>;
};

type PersistedWorktreeCreatePrefsRoot = {
  version: typeof WORKTREE_CREATE_PREFS_VERSION;
  savedAt: number;
  byRepoProjectId: Record<string, WorktreeCreatePrefs>;
  projectPathById?: Record<string, string>;
};

/**
 * 中文说明：安全获取 localStorage（某些环境下可能抛异常）。
 */
function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * 中文说明：将输入转为非空字符串；否则返回空串。
 */
function toNonEmptyString(value: unknown): string {
  const s = typeof value === "string" ? value.trim() : String(value ?? "").trim();
  return s;
}

/**
 * 中文说明：归一化 ProviderId，非内置代理引擎则回退为 codex。
 */
function normalizeProviderId(value: unknown): GitWorktreeProviderId {
  const v = toNonEmptyString(value).toLowerCase();
  if (isBuiltInAgentProviderId(v)) return v;
  return "codex";
}

/**
 * 中文说明：将计数限制在 0..8（与 UI 控件上限一致）。
 */
function clampCount(value: unknown): number {
  const n = Math.floor(Number(value) || 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(8, n));
}

/**
 * 中文说明：归一化 multiCounts，确保内置引擎键齐全。
 */
function normalizeMultiCounts(input: unknown): Record<GitWorktreeProviderId, number> {
  const obj = (input && typeof input === "object") ? (input as any) : {};
  const out = {} as Record<GitWorktreeProviderId, number>;
  for (const providerId of BUILT_IN_AGENT_PROVIDER_IDS)
    out[providerId] = clampCount(obj[providerId]);
  return out;
}

/**
 * 中文说明：归一化字符串数组（去空、去重、保持顺序）。
 */
function normalizeStringArray(input: unknown): string[] {
  const arr = Array.isArray(input) ? input : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const it of arr) {
    const s = toNonEmptyString(it);
    if (!s) continue;
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

/**
 * 中文说明：归一化提示词 chips（仅保留稳定字段）。
 */
function normalizePromptChips(input: unknown): PersistedWorktreePromptChip[] {
  const arr = Array.isArray(input) ? input : [];
  const out: PersistedWorktreePromptChip[] = [];
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const obj = item as any;
    const winPath = toNonEmptyString(obj.winPath);
    const wslPath = toNonEmptyString(obj.wslPath);
    const fileName = toNonEmptyString(obj.fileName);
    const rulePath = toNonEmptyString(obj.rulePath);
    const chipKindRaw = toNonEmptyString(obj.chipKind);
    const chipKind = (chipKindRaw === "file" || chipKindRaw === "image" || chipKindRaw === "rule") ? (chipKindRaw as any) : undefined;
    const isDir = typeof obj.isDir === "boolean" ? obj.isDir : undefined;
    // 至少要有一个可定位的字段，否则丢弃
    if (!winPath && !wslPath && !fileName && !rulePath) continue;
    out.push({ chipKind, winPath: winPath || undefined, wslPath: wslPath || undefined, fileName: fileName || undefined, isDir, rulePath: rulePath || undefined });
  }
  return out;
}

/**
 * 中文说明：归一化单个项目的 worktree 创建面板偏好。
 */
function normalizePrefs(input: unknown): WorktreeCreatePrefs {
  const obj = (input && typeof input === "object") ? (input as any) : {};
  const singleProviderId = normalizeProviderId(obj.singleProviderId);
  const multiCounts = normalizeMultiCounts(obj.multiCounts);
  return {
    baseBranch: toNonEmptyString(obj.baseBranch),
    remarkBaseName: toNonEmptyString(obj.remarkBaseName),
    selectedChildWorktreeIds: normalizeStringArray(obj.selectedChildWorktreeIds),
    promptChips: normalizePromptChips(obj.promptChips),
    promptDraft: String(obj.promptDraft ?? ""),
    useYolo: typeof obj.useYolo === "boolean" ? obj.useYolo : true,
    useMultipleModels: typeof obj.useMultipleModels === "boolean" ? obj.useMultipleModels : false,
    singleProviderId,
    multiCounts,
  };
}

/**
 * 中文说明：读取指定 repoProjectId 的 worktree 创建面板偏好；不存在则返回 null。
 */
export function loadWorktreeCreatePrefs(repoProjectId: string): WorktreeCreatePrefs | null {
  const repoId = toNonEmptyString(repoProjectId);
  if (!repoId) return null;
  const ls = getLocalStorageSafe();
  if (!ls) return null;
  try {
    const prefsRaw = readPrefsRoot(ls).byRepoProjectId[repoId];
    if (!prefsRaw) return null;
    return normalizePrefs(prefsRaw);
  } catch {
    return null;
  }
}

/** 兼容旧版与 BOM；损坏或未知版本必须阻止后续覆盖。 */
function readPrefsRoot(ls: Storage): PersistedWorktreeCreatePrefsRoot {
  const raw = ls.getItem(WORKTREE_CREATE_PREFS_STORAGE_KEY);
  if (raw === null) return { version: 1, savedAt: Date.now(), byRepoProjectId: {} };
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (!parsed || (parsed.version != null && Number(parsed.version) !== WORKTREE_CREATE_PREFS_VERSION)
    || !parsed.byRepoProjectId || typeof parsed.byRepoProjectId !== "object" || Array.isArray(parsed.byRepoProjectId))
    throw new Error("工作区创建偏好格式或版本无效");
  return { ...parsed, version: 1 };
}

/** 按稳定目录迁移面板归属及复用工作区编号，缺席记录继续保留。 */
export function reconcileWorktreeCreatePrefs(
  projects: readonly { id: string; winPath?: string; wslPath?: string }[],
  previousPaths: Record<string, string> = {},
): void {
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    const root = readPrefsRoot(ls);
    const before = JSON.stringify(root);
    const paths = { ...previousPaths, ...root.projectPathById };
    const currentIds = new Set(projects.map((project) => project.id));
    const byPath = new Map(projects.map((project) => [projectPathKey(project), project.id]));
    /** 只按完整目录迁移缺席编号，不按项目名称猜测。 */
    const migratedId = (id: string): string => currentIds.has(id) ? id : byPath.get(paths[id]) || id;
    const next: Record<string, WorktreeCreatePrefs> = {};
    // 当前编号优先，避免旧编号的副本覆盖用户的新设置。
    for (const [id, prefs] of Object.entries(root.byRepoProjectId).sort(([a], [b]) => Number(currentIds.has(a)) - Number(currentIds.has(b)))) {
      next[migratedId(id)] = {
        ...prefs,
        selectedChildWorktreeIds: normalizeStringArray(prefs.selectedChildWorktreeIds).map(migratedId),
      };
    }
    for (const project of projects) {
      const key = projectPathKey(project);
      if (key) paths[project.id] = key;
    }
    root.byRepoProjectId = next;
    root.projectPathById = paths;
    if (JSON.stringify(root) !== before) {
      root.savedAt = Date.now();
      ls.setItem(WORKTREE_CREATE_PREFS_STORAGE_KEY, JSON.stringify(root));
    }
  } catch (error) { console.warn("worktree prefs migration failed", error); }
}

/**
 * 中文说明：写入指定 repoProjectId 的 worktree 创建面板偏好（覆盖保存）。
 */
export function saveWorktreeCreatePrefs(repoProjectId: string, prefs: WorktreeCreatePrefs): void {
  const repoId = toNonEmptyString(repoProjectId);
  if (!repoId) return;
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    const root = readPrefsRoot(ls);
    root.byRepoProjectId = { ...(root.byRepoProjectId || {}), [repoId]: normalizePrefs(prefs) };
    root.savedAt = Date.now();
    ls.setItem(WORKTREE_CREATE_PREFS_STORAGE_KEY, JSON.stringify(root));
  } catch (error) { console.warn("worktree prefs save failed", error); }
}

/**
 * 中文说明：按 repoProjectId 更新已保存的 worktree 创建面板偏好。
 * - 若当前没有已保存记录，则直接跳过；
 * - 调用方只需关注字段变更规则，底层统一复用 load/save 的归一化逻辑。
 */
function updateWorktreeCreatePrefs(repoProjectId: string, updater: (current: WorktreeCreatePrefs) => WorktreeCreatePrefs): void {
  const repoId = toNonEmptyString(repoProjectId);
  if (!repoId) return;
  const existing = loadWorktreeCreatePrefs(repoId);
  if (!existing) return;
  saveWorktreeCreatePrefs(repoId, updater(existing));
}

/**
 * 中文说明：清空指定 repoProjectId 的“初始提示词记录”（chips + draft），保留其他设置不变。
 */
export function clearWorktreeCreatePromptPrefs(repoProjectId: string): void {
  updateWorktreeCreatePrefs(repoProjectId, (current) => ({ ...current, promptChips: [], promptDraft: "" }));
}

/**
 * 中文说明：清空指定 repoProjectId 的“非模型实例类记忆”，仅保留模型实例相关设置。
 * - 保留：`useYolo`、`useMultipleModels`、`singleProviderId`、`multiCounts`；
 * - 清空：`baseBranch`、`selectedChildWorktreeIds`、`promptChips`、`promptDraft`；
 * - `remarkBaseName` 支持由调用方传入“重置后的默认值”，以便 UI 下次打开时恢复为初始默认备注，而不是空白。
 */
export function clearWorktreeCreateTransientPrefs(repoProjectId: string, options?: { remarkBaseName?: string }): void {
  const nextRemarkBaseName = toNonEmptyString(options?.remarkBaseName);
  updateWorktreeCreatePrefs(repoProjectId, (current) => ({
    ...current,
    baseBranch: "",
    remarkBaseName: nextRemarkBaseName,
    selectedChildWorktreeIds: [],
    promptChips: [],
    promptDraft: "",
  }));
}

