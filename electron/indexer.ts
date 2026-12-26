// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { BrowserWindow } from "electron";
import { perfLogger } from "./log";
import { getDebugConfig } from "./debugConfig";
import { getSessionsRootCandidatesFastAsync, type SessionsRootCandidate, type WslProbeFailure } from "./wsl";
export { resolveAccessibleHistoryFilePath } from "./agentSessions/shared/path";
import { safeWindowSend } from "./ipcSafe";
import { sessionEvents } from "./sessionEvents";
import { parseCodexTurnInput, readHistoryTurnInput } from "./historyTurnInput";
import { detectResumeInfo, detectRuntimeShell, detectRuntimeShellFromContent } from "./history";
import type { HistorySummary, Message, MessageContent, RuntimeShell } from "./history";
import settings from "./settings";
import { isWslSharePath, shouldDiscoverWslRoots } from "./wslAccessPolicy";
import { sha256Hex } from "./agentSessions/shared/crypto";
import { antigravityDeleteVersion } from "./antigravity/deleteConversation";
import { loadCodexStateSnapshot } from "./codexStateSnapshot";
import { getClaudeRootCandidatesFastAsync } from "./agentSessions/claude/discovery";
import { claudeAgentParent, findClaudeAgentParentFile, geminiAgentParent, inheritAgentProject, linkAgentSessions } from "./agentSessions/shared/relations";
import { getGeminiRootCandidatesFastAsync } from "./agentSessions/gemini/discovery";
import { getAntigravityHistoryRootCandidatesAsync, getAntigravityLocalHistoryRoots, isAntigravityHistoryPathKey } from "./agentSessions/antigravity/discovery";
import { getGrokRootCandidatesFastAsync, getGrokSessionVisibility } from "./agentSessions/grok/discovery";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { parseGeminiSessionFile, deriveGeminiProjectHashCandidatesFromPath } from "./agentSessions/gemini/parser";
import { parseAntigravitySessionFile } from "./agentSessions/antigravity/parser";
import { resolveAntigravityAnchor } from "./agentSessions/antigravity/transcript";
import { parseGrokSessionFile, readGrokChildren } from "./agentSessions/grok/parser";
import { filterCodexHistoryPreviewText, isWinOrWslPathLineForPreview } from "./agentSessions/shared/preview";
import { estimateHistoryDetailBytes, HISTORY_DETAIL_CACHE_BYTES } from "./agentSessions/shared/detail-cache-budget";
import { isNewerCodexRollout, openCodexHistoryStream, selectCurrentHistorySummaries } from "./codexRollout";
import { isCodexHistoryFile, resolveCodexHistoryFileSync, areCodexHistoryDependenciesCurrent, CODEX_HISTORY_BLOCK_BYTES, CodexHistoryReadLimitError, type CodexHistoryDependency, type CodexHistoryMark } from "./codexHistoryStorage";
import {
  buildCodexRelationDeletePlan,
  extractCodexSessionRelationship,
  type CodexSessionRecord,
  type CodexRelationDeletePlan,
  type CodexRelationPlanItem,
  verifyCodexRelationPlanFiles,
  type CodexSessionRelationship,
} from "./codexSessionRelations";
import { extractTaggedPrefix } from "./agentSessions/shared/taggedPrefix";
import {
  dirKeyFromCwd as dirKeyFromCwdShared,
  dirKeyOfFilePath as dirKeyOfFilePathShared,
  tidyPathCandidate as tidyPathCandidateShared,
} from "./agentSessions/shared/path";

export type ProviderId = "codex" | "claude" | "gemini" | "antigravity" | "grok";
export type FileSig = {
  mtimeMs: number;
  size: number;
  auxMtimeMs?: number;
  auxSize?: number;
  grokChildren?: string[];
  parserRevision?: number;
};
type IndexSummary = HistorySummary & { providerId: ProviderId; dirKey: string; projectHash?: string; codexHistoryResolved?: boolean; codexPreviewRevision?: number; geminiContextOnly?: boolean };
type Details = {
  providerId: ProviderId;
  id: string;
  title: string;
  date: number;
  filePath: string;
  messages: Message[];
  skippedLines?: number;
  rawDate?: string;
  cwd?: string;
  dirKey?: string;
  preview?: string;
  projectHash?: string;
  geminiContextOnly?: boolean;
  resumeMode?: 'modern' | 'legacy' | 'unknown';
  resumeId?: string;
  runtimeShell?: RuntimeShell;
  codexRelationship?: CodexSessionRelationship;
  codexHistoryDependencies?: CodexHistoryDependency[];
  codexInput?: ReturnType<typeof parseCodexTurnInput>;
  codexResumedAt?: number;
};

type PersistIndex = {
  version: string;
  files: Record<string, { sig: FileSig; summary: IndexSummary; resumedAt?: number }>; // filePath -> summary，resumedAt 是从头解析之后第一次续读的时间
  savedAt: number;
};

const codexFileKeysByIndex = new WeakMap<PersistIndex, Map<string, string | Set<string>>>();
const directoryKeysByIndex = new WeakMap<PersistIndex, Map<string, Set<string>>>();

/** 按直接父目录维护路径，避免扫描每个日期目录时都遍历全部会话。 */
function updateDirectoryKeys(directories: Map<string, Set<string>>, key: string, present: boolean): void {
  const prefix = key.slice(0, key.lastIndexOf("/") + 1);
  const keys = directories.get(prefix);
  if (present) {
    if (keys) keys.add(key);
    else directories.set(prefix, new Set([key]));
  } else if (keys?.delete(key) && !keys.size) directories.delete(prefix);
}

/** 首次按目录复核时建立映射，后续增删由写入入口同步。 */
function indexedKeysInDirectory(ix: PersistIndex, prefix: string): Iterable<string> {
  let directories = directoryKeysByIndex.get(ix);
  if (!directories) {
    directories = new Map();
    for (const key in ix.files) updateDirectoryKeys(directories, key, true);
    directoryKeysByIndex.set(ix, directories);
  }
  return directories.get(prefix) ?? [];
}

/** 使用与列表去重一致的会话编号，兼容旧摘要没有引擎字段的情况。 */
function codexIndexId(summary?: IndexSummary): string {
  return summary && (!summary.providerId || summary.providerId === "codex")
    ? String(summary.id || "").trim().toLowerCase() : "";
}

/** 普通会话只保存一个路径键，有多个记录版本时才分配集合。 */
function addCodexFileKey(keys: Map<string, string | Set<string>>, id: string, key: string): void {
  const previous = keys.get(id);
  if (previous instanceof Set) previous.add(key);
  else keys.set(id, previous && previous !== key ? new Set([previous, key]) : key);
}

/** 同步维护文件记录和已建立的目录、会话编号映射。 */
function writeIndexedFile(ix: PersistIndex, key: string, entry?: PersistIndex["files"][string]): void {
  // 聊天追加和启动快照只更新摘要，同一会话保留独立读到的引擎标题。
  const prior = ix.files[key]?.summary;
  if (entry && prior?.agentTitle && prior.providerId === entry.summary.providerId
    && prior.id === entry.summary.id && prior.resumeId === entry.summary.resumeId)
    entry.summary.agentTitle ??= prior.agentTitle;
  const directories = directoryKeysByIndex.get(ix);
  if (directories && !!entry !== !!ix.files[key]) updateDirectoryKeys(directories, key, !!entry);
  const keys = codexFileKeysByIndex.get(ix);
  if (keys) {
    const before = codexIndexId(ix.files[key]?.summary);
    const after = codexIndexId(entry?.summary);
    if (before !== after) {
      const previous = keys.get(before);
      if (previous instanceof Set) {
        previous.delete(key);
        if (previous.size === 1) keys.set(before, previous.values().next().value!);
      } else if (previous === key) keys.delete(before);
      if (after) addCodexFileKey(keys, after, key);
    }
  }
  if (entry) ix.files[key] = entry;
  else {
    delete ix.files[key];
    codexProgress.delete(key);
  }
}

/** 增量事件只查该会话的记录版本，列表真正被读取时再全量排序。 */
function getCurrentIndexedCodexSummary(ix: PersistIndex, id: string): IndexSummary | undefined {
  const normalizedId = String(id || "").trim().toLowerCase();
  if (!normalizedId) return undefined;
  let keys = codexFileKeysByIndex.get(ix);
  if (!keys) {
    keys = new Map();
    for (const key of Object.keys(ix.files)) {
      const indexedId = codexIndexId(ix.files[key]?.summary);
      if (indexedId) addCodexFileKey(keys, indexedId, key);
    }
    codexFileKeysByIndex.set(ix, keys);
  }
  const matches = keys.get(normalizedId);
  let current: IndexSummary | undefined;
  if (typeof matches === "string") current = ix.files[matches]?.summary;
  else if (matches) for (const key of matches) {
    const summary = ix.files[key]?.summary;
    if (summary && (!current || isNewerCodexRollout(summary, current))) current = summary;
  }
  return current && normalizeIndexedSummary(current);
}

type PersistDetails = {
  version: string;
  files: Record<string, { sig: FileSig; details: Details }>;
  savedAt: number;
};

type DirKeyResolutionState = {
  normalizedCwd: string;
  resolvedDirKey: string;
  fallbackDirKey: string;
  hasCwd: boolean;
  usesFallbackDir: boolean;
};

// 单次偏好的详情缓存大小：保留最近查看的几条，防止无限增长
const DETAILS_CACHE_LIMIT = 8;
// 历史首条输入预览的索引长度上限：用于搜索匹配（展示仍由前端自行截断）
const HISTORY_PREVIEW_SEARCH_MAX_CHARS = 240;
const CODEX_PREVIEW_REVISION = 1;

/**
 * 从 Codex 事件中提取 App Server 生成的线程名。
 */
function extractCodexThreadNameFromRecord(obj: any): string {
  try {
    if (!obj || typeof obj !== "object") return "";
    if (obj.type !== "event_msg") return "";
    const payload = obj.payload;
    if (!payload || payload.type !== "thread_name_updated") return "";
    return String(payload.thread_name || "").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

const g: any = global as any;
if (!g.__indexer) g.__indexer = {};
const PERSIST_DEBOUNCE_MS = 2_000;
const PERSIST_MAX_WAIT_MS = 15_000;
const PERSIST_RETRY_MS = 30_000;

type PersistWriteState = {
  timer: NodeJS.Timeout | null;
  running: boolean;
  pendingIndex: boolean;
  pendingDetails: boolean;
  firstPendingAt: number;
  lastPendingAt: number;
  retryAt: number; // 写入失败后的重试时间，只在没有新变更时用
  index?: PersistIndex;
  details?: PersistDetails;
  waiters: Array<() => void>;
};
type IndexedSummaryCache = {
  index: PersistIndex;
  summaries: IndexSummary[];
};
type HistoryFastRefreshRequest = {
  providerId?: ProviderId | string;
  filePath?: string;
  sourcePath?: string;
  transcriptPath?: string;
  sessionId?: string;
  threadId?: string;
  cwd?: string;
  reason?: string;
};
type HistoryReconcilerRuntimePort = {
  hasPendingCodexWork(): boolean;
  isInitialSweepComplete(): boolean;
  requestFastRefresh(request: HistoryFastRefreshRequest): void;
};
type CodexRelationIndexState = {
  ready: boolean;
};

let historyReconcilerRuntimePort: HistoryReconcilerRuntimePort | null = null;
let historyIndexerLifecycleGeneration = 0;
let historyIndexerStartedAt = 0;
let historyIndexerLifecycleQueue: Promise<void> = Promise.resolve();
let historyRootDiscoveryRetryTimer: NodeJS.Timeout | undefined;
const activeWslHistoryRoots = new Map<string, { providerId: ProviderId; distro: string; isActive: () => boolean }>();
const wslHistoryDiscovery = new Map<string, Promise<void>>();

/**
 * 注册历史协调器的同步窄端口，避免索引器与协调器形成静态循环依赖。
 */
export function registerHistoryReconcilerRuntimePort(port: HistoryReconcilerRuntimePort | null): void {
  historyReconcilerRuntimePort = port;
}

/**
 * 获取 Codex 关系索引的同步状态。
 */
function getCodexRelationIndexState(): CodexRelationIndexState {
  if (!g.__indexer) g.__indexer = {};
  if (!g.__indexer.codexRelationIndexState) {
    g.__indexer.codexRelationIndexState = {
      ready: false,
    } as CodexRelationIndexState;
  }
  return g.__indexer.codexRelationIndexState as CodexRelationIndexState;
}

/**
 * 重置 Codex 关系索引状态；索引器完成首轮扫描前禁止整树删除。
 */
function resetCodexRelationIndexState(): void {
  if (!g.__indexer) g.__indexer = {};
  g.__indexer.codexRelationIndexState = {
    ready: false,
  } as CodexRelationIndexState;
}

/**
 * 设置 Codex 关系索引首轮扫描是否完成。
 */
function setCodexRelationIndexReady(ready: boolean): void {
  getCodexRelationIndexState().ready = ready === true;
}

/**
 * 判断整树删除能否直接使用内存关系快照，不执行确认阶段的全量扫描。
 */
export function isCodexRelationIndexReady(): boolean {
  const state = getCodexRelationIndexState();
  if (!state.ready) return false;
  try { if (historyReconcilerRuntimePort?.hasPendingCodexWork()) return false; } catch {}
  return true;
}

/**
 * 获取索引缓存持久化队列状态。
 */
function getPersistWriteState(): PersistWriteState {
  if (!g.__indexer) g.__indexer = {};
  if (!g.__indexer.persistWriteState) {
    g.__indexer.persistWriteState = {
      timer: null,
      running: false,
      pendingIndex: false,
      pendingDetails: false,
      firstPendingAt: 0,
      lastPendingAt: 0,
      retryAt: 0,
      waiters: [],
    } as PersistWriteState;
  }
  const state = g.__indexer.persistWriteState as PersistWriteState;
  if (!Number.isFinite(state.firstPendingAt)) state.firstPendingAt = 0;
  if (!Number.isFinite(state.lastPendingAt)) state.lastPendingAt = 0;
  return state;
}

/**
 * 将索引缓存写入任务合并到下一轮事件循环，避免同一批变更重复序列化大文件。
 */
function schedulePersistWrite(index?: PersistIndex, details?: PersistDetails): void {
  const state = getPersistWriteState();
  state.lastPendingAt = Date.now();
  if (!state.firstPendingAt) state.firstPendingAt = state.lastPendingAt;
  if (index) {
    state.pendingIndex = true;
    state.index = index;
  }
  if (details) {
    state.pendingDetails = true;
    state.details = details;
  }
  schedulePersistFlush();
}

/**
 * 中文说明：使历史摘要派生缓存失效，确保索引变更后下次读取重新生成。
 */
function invalidateIndexedSummaryCache(): void {
  try { delete g.__indexer.indexedSummaryCache; sessionEvents.historyChanged?.(); } catch {}
}

/** 安排一次缓存持久化队列处理，兼顾空闲去抖与持续写入的最大等待时间。 */
function schedulePersistFlush(): void {
  const state = getPersistWriteState();
  if (state.running || (!state.pendingIndex && !state.pendingDetails)) return;
  const deadline = state.firstPendingAt
    ? Math.min(state.lastPendingAt + PERSIST_DEBOUNCE_MS, state.firstPendingAt + PERSIST_MAX_WAIT_MS)
    : state.retryAt;
  if (state.timer) {
    try { clearTimeout(state.timer); } catch {}
  }
  state.timer = setTimeout(() => {
    state.timer = null;
    void flushPersistWrites();
  }, Math.max(0, deadline - Date.now()));
}

/** 让出一次事件循环，避免缓存序列化连续占用主线程。 */
function yieldPersistSerialization(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}

/** 攒够这么多字符才写一次盘：太碎往返多，太大内存冲高。 */
const PERSIST_CHUNK_CHARS = 32 * 1024;

/** 分段序列化索引缓存，避免对整个大对象执行一次长时间 JSON.stringify。 */
async function* serializeIndexForPersist(index: PersistIndex): AsyncGenerator<string> {
  let part = `{"version":${JSON.stringify(String(index.version || VERSION))},"files":{`;
  const entries = Object.entries(index.files || {});
  let first = true;
  for (let i = 0; i < entries.length; i += 1) {
    const [key, value] = entries[i];
    let serialized = "null";
    try { serialized = JSON.stringify(value) ?? "null"; } catch {}
    part += `${first ? "" : ","}${JSON.stringify(key)}:${serialized}`;
    first = false;
    if ((i + 1) % 32 === 0) {
      if (part.length >= PERSIST_CHUNK_CHARS) {
        yield part;
        part = "";
      }
      await yieldPersistSerialization();
    }
  }
  const savedAt = Number(index.savedAt);
  yield `${part}},"savedAt":${Number.isFinite(savedAt) ? savedAt : 0}}`;
}

/** 分段序列化详情缓存，并在每个条目内移除完整消息正文。 */
async function* serializeDetailsForPersist(details: PersistDetails): AsyncGenerator<string> {
  let part = `{"version":${JSON.stringify(VERSION)},"files":{`;
  const entries = Object.entries(details.files || {});
  let first = true;
  for (let i = 0; i < entries.length; i += 1) {
    const [key, entry] = entries[i];
    if (!entry || !entry.details || !entry.sig) continue;
    const normalizedEntry = { sig: entry.sig, details: stripDetailsForPersist(entry.details) };
    let serialized = "null";
    try { serialized = JSON.stringify(normalizedEntry) ?? "null"; } catch {}
    part += `${first ? "" : ","}${JSON.stringify(key)}:${serialized}`;
    first = false;
    if ((i + 1) % 32 === 0) {
      if (part.length >= PERSIST_CHUNK_CHARS) {
        yield part;
        part = "";
      }
      await yieldPersistSerialization();
    }
  }
  const rawSavedAt = Number(details.savedAt);
  const savedAt = Number.isFinite(rawSavedAt) && rawSavedAt > 0 ? rawSavedAt : Date.now();
  yield `${part}},"savedAt":${savedAt}}`;
}

/** 边序列化边写临时文件，完成后再替换正式文件；中途失败或退出时旧缓存仍然完整。 */
async function writePersistFile(filePath: string, body: AsyncGenerator<string>): Promise<void> {
  const temporary = `${filePath}.tmp`;
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  try {
    await fsp.writeFile(temporary, body, "utf8");
    await fsp.rename(temporary, filePath);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

/**
 * 串行异步写入索引和详情缓存；调用方可等待该函数确保退出前刷盘完成。
 */
async function flushPersistWrites(force = false): Promise<void> {
  const state = getPersistWriteState();
  if (state.running) {
    await new Promise<void>((resolve) => state.waiters.push(resolve));
    if (force && (state.pendingIndex || state.pendingDetails)) await flushPersistWrites(true);
    return;
  }
  if (!state.pendingIndex && !state.pendingDetails) return;
  if (state.timer) {
    try { clearTimeout(state.timer); } catch {}
    state.timer = null;
  }
  state.running = true;
  const writeIndex = state.pendingIndex;
  const writeDetails = state.pendingDetails;
  state.pendingIndex = false;
  state.pendingDetails = false;
  state.firstPendingAt = 0;
  state.lastPendingAt = 0;
  let failed = false;
  /** 写入失败后放回待写队列，隔一段时间再试，避免磁盘已满时反复写盘。来了新变更就按新变更的时间写。 */
  const retryLater = (kind: "pendingIndex" | "pendingDetails") => {
    failed = state[kind] = true;
    state.retryAt = Date.now() + PERSIST_RETRY_MS;
  };
  try {
    // 先让出一次事件循环，确保通知 IPC 和终端输出优先处理。
    await new Promise<void>((resolve) => setImmediate(resolve));
    const tasks: Promise<unknown>[] = [];
    if (writeIndex && state.index) {
      tasks.push(writePersistFile(indexPath(), serializeIndexForPersist(state.index)).catch(() => retryLater("pendingIndex")));
    }
    if (writeDetails && state.details) {
      tasks.push(writePersistFile(detailsPath(), serializeDetailsForPersist(state.details)).catch(() => retryLater("pendingDetails")));
    }
    if (tasks.length > 0) await Promise.all(tasks);
  } finally {
    state.running = false;
    const waiters = state.waiters.splice(0, state.waiters.length);
    for (const resolve of waiters) {
      try { resolve(); } catch {}
    }
  }
  if (state.pendingIndex || state.pendingDetails) {
    if (!force) schedulePersistFlush();
    else if (!failed) await flushPersistWrites(true);
  }
}

/**
 * 保存索引器使用的窗口 getter，供增量刷新路径复用。
 */
function setIndexerWindowGetter(getWindow: (() => BrowserWindow | null) | null): void {
  try {
    if (!g.__indexer) g.__indexer = {};
    (g.__indexer as any).windowGetter = getWindow || null;
  } catch {}
}

/**
 * 读取索引器当前绑定的主窗口。
 */
function getIndexerWindow(): BrowserWindow | null {
  try {
    const getter = (g.__indexer as any)?.windowGetter;
    if (typeof getter !== "function") return null;
    return getter();
  } catch {
    return null;
  }
}

function stripDetailsForPersist(details: Details): Details {
  const { messages, codexInput, codexResumedAt, ...rest } = details;
  return { ...rest, messages: [] };
}

// 工作目录识别规则变更后重建摘要与详情缓存，避免继续复用错误的项目归属。
const VERSION = "v23";

/**
 * 读取 Claude Code 的 Agent 历史开关（默认 false）。
 */
function getClaudeCodeReadAgentHistorySetting(): boolean {
  try {
    return !!(settings.getSettings() as any)?.claudeCode?.readAgentHistory;
  } catch {
    return false;
  }
}

/**
 * 判断是否为 Claude Code 的 Agent 历史文件（agent-*.jsonl）。
 */
function isClaudeAgentHistoryFilePath(filePath: string): boolean {
  try {
    const base = path.basename(String(filePath || "")).toLowerCase();
    return base.startsWith("agent-") && base.endsWith(".jsonl");
  } catch {
    return false;
  }
}

/**
 * 默认过滤：判断 Claude 会话是否应被忽略（不读取/不缓存）。
 */
function shouldIgnoreClaudeSession(details: { filePath?: string; title?: string; preview?: string }, includeAgentHistory: boolean): boolean {
  if (includeAgentHistory || claudeAgentParent(details.filePath || "")) return false;
  try {
    if (isClaudeAgentHistoryFilePath(String(details?.filePath || ""))) return true;
    const preview = typeof details?.preview === "string" ? details.preview.trim() : "";
    if (preview) return false;
    const fp = String(details?.filePath || "");
    const base = fp ? path.basename(fp) : "";
    const title = typeof details?.title === "string" ? details.title : "";
    // 仅当“标题=文件名 且无 preview”时，判定为仅包含助手输出的记录（无用户输入）。
    return !!base && (!title || title === base);
  } catch {
    return false;
  }
}

function getUserDataDir(): string {
  try { const { app } = require("electron"); return app.getPath("userData"); } catch { return process.cwd(); }
}

function indexPath(): string { return path.join(getUserDataDir(), `history.index.${VERSION}.json`); }
function detailsPath(): string { return path.join(getUserDataDir(), `history.details.${VERSION}.json`); }
/**
 * 中文说明：删除当前索引版本以外的旧缓存文件，并返回本次清理掉的文件名。
 */
function purgeLegacyPersistFiles(): string[] {
  const removed: string[] = [];
  try {
    const dir = getUserDataDir();
    const files = fs.readdirSync(dir);
    const currentSuffix = `.${VERSION}.json`;
    for (const fileName of files) {
      if (!/^history\.(?:index|details)\.v\d+\.json$/i.test(fileName)) continue;
      if (fileName.endsWith(currentSuffix)) continue;
      try {
        fs.rmSync(path.join(dir, fileName), { force: true });
        removed.push(fileName);
      } catch {}
    }
  } catch {}
  return removed;
}

// ---- Minimal debug (opt-in) ----
function idxDbgEnabled(): boolean { try { return !!getDebugConfig().indexer.debug; } catch { return false; } }
function idxDbgMatch(fp: string): boolean { try { const sub = String(getDebugConfig().indexer.filter || '').trim(); if (!sub) return true; return String(fp || '').toLowerCase().includes(sub.toLowerCase()); } catch { return true; } }
function idxLog(msg: string) {
  if (!idxDbgEnabled()) return;
  try {
    const line = `${new Date().toISOString()} [INDEXER] ${msg}\n`;
    const { app } = require('electron');
    fs.appendFileSync(path.join(app.getPath('userData'), 'indexer-debug.log'), line, 'utf8');
  } catch {}
}

async function loadIndex(): Promise<PersistIndex> {
  try {
    const p = indexPath();
    const raw = await fsp.readFile(p, "utf8").catch(() => "");
    if (!raw) return { version: VERSION, files: {}, savedAt: 0 };
    const obj = JSON.parse(raw);
    return { version: VERSION, files: obj.files || {}, savedAt: Number(obj.savedAt || 0) } as PersistIndex;
  } catch { return { version: VERSION, files: {}, savedAt: 0 }; }
}

/**
 * 预读持久化历史索引，并让并发请求复用同一次磁盘读取。
 *
 * 该方法只加载列表摘要，不扫描会话目录；因此可在窗口创建前启动，
 * 也可由 history.list 在首次请求时短暂等待，避免错误进入重型回退扫描。
 */
export async function ensureHistoryIndexLoaded(): Promise<void> {
  if (!g.__indexer) g.__indexer = {};
  if (g.__indexer.indexLoaded === true) return;
  if (!g.__indexer.indexLoadPromise) {
    g.__indexer.indexLoadPromise = (async () => {
      g.__indexer.index = await loadIndex();
      invalidateIndexedSummaryCache();
      g.__indexer.indexLoaded = true;
    })().finally(() => {
      g.__indexer.indexLoadPromise = null;
    });
  }
  await g.__indexer.indexLoadPromise;
}

/**
 * 请求异步保存索引缓存，不在当前调用栈执行文件 I/O。
 */
function saveIndex(ix: PersistIndex, bodyChanged = true): void {
  invalidateIndexedSummaryCache();
  if (bodyChanged) bodyIndexChanged?.();
  try { schedulePersistWrite(ix, undefined); } catch {}
}

let bodyIndexChanged: (() => void) | undefined;

/** 只通知正文队列索引有变化，由主进程合并同一批摘要更新。 */
export function setHistoryBodyIndexListener(listener?: () => void): void {
  bodyIndexChanged = listener;
}

async function loadDetails(): Promise<PersistDetails> {
  try {
    const p = detailsPath();
    const raw = await fsp.readFile(p, "utf8").catch(() => "");
    if (!raw) return { version: VERSION, files: {}, savedAt: 0 };
    const obj = JSON.parse(raw) as any;
    const normalized: PersistDetails = { version: VERSION, files: {}, savedAt: Number(obj.savedAt || 0) };
    let trimmed = false;
    const files = (obj && obj.files) ? obj.files as Record<string, { sig: FileSig; details: Details }> : {};
    for (const [k, entry] of Object.entries(files)) {
      if (!entry || !entry.details || !entry.sig) continue;
      if (Array.isArray((entry.details as any).messages) && (entry.details as any).messages.length > 0)
        trimmed = true;
      const slim = stripDetailsForPersist(entry.details);
      normalized.files[k] = { sig: entry.sig, details: slim };
    }
    if (trimmed) {
      // 兼容旧版含正文的缓存：先在内存裁剪，再异步回写，避免每次启动重复读取大正文。
      try { saveDetails(normalized); } catch {}
    }
    return normalized;
  } catch { return { version: VERSION, files: {}, savedAt: 0 }; }
}

/**
 * 请求异步保存详情缓存，并在队列中统一去除消息正文。
 */
function saveDetails(d: PersistDetails): void {
  try { schedulePersistWrite(undefined, d); } catch {}
}

// 并发限制器
function canonicalKey(filePath: string): string {
  try { return path.normalize(filePath).replace(/\\/g, "/").toLowerCase(); } catch { return String(filePath || "").toLowerCase(); }
}

/**
 * 读取当前索引器已探测到的 Provider 根目录。
 */
function getExistingRootsByProvider(): Record<ProviderId, string[]> {
  try {
    const raw = (g.__indexer && (g.__indexer.existingRootsByProvider || g.__indexer.rootsByProvider)) ? (g.__indexer.existingRootsByProvider || g.__indexer.rootsByProvider) : {};
    return {
      codex: Array.isArray(raw?.codex) ? raw.codex : [],
      claude: Array.isArray(raw?.claude) ? raw.claude : [],
      gemini: Array.isArray(raw?.gemini) ? raw.gemini : [],
      antigravity: Array.isArray(raw?.antigravity) ? raw.antigravity : [],
      grok: Array.isArray(raw?.grok) ? raw.grok : [],
    };
  } catch {
    return { codex: [], claude: [], gemini: [], antigravity: [], grok: [] };
  }
}

/**
 * 判断当前是否允许读取 Claude Agent History。
 */
function getIndexedClaudeAgentHistorySetting(): boolean {
  try {
    const cached = (g.__indexer as any)?.claudeCodeReadAgentHistory;
    if (typeof cached === "boolean") return cached;
  } catch {}
  return getClaudeCodeReadAgentHistorySetting();
}

/**
 * 基于已探测 roots 或路径特征推断指定历史文件所属 Provider。
 */
function resolveProviderIdFromRoots(filePath: string, providerHint?: ProviderId): ProviderId {
  if (providerHint === "codex" || providerHint === "claude" || providerHint === "gemini" || providerHint === "antigravity" || providerHint === "grok") return providerHint;
  try {
    const f = canonicalKey(filePath);
    const rootsByProvider = getExistingRootsByProvider();
    let best: { providerId: ProviderId; len: number } | null = null;
    const entries: Array<{ providerId: ProviderId; root: string }> = [
      ...rootsByProvider.codex.map((root) => ({ providerId: "codex" as const, root })),
      ...rootsByProvider.claude.map((root) => ({ providerId: "claude" as const, root })),
      ...rootsByProvider.gemini.map((root) => ({ providerId: "gemini" as const, root })),
      ...rootsByProvider.antigravity.map((root) => ({ providerId: "antigravity" as const, root })),
      ...rootsByProvider.grok.map((root) => ({ providerId: "grok" as const, root })),
    ];
    for (const entry of entries) {
      const rootKey = canonicalKey(entry.root);
      if (!rootKey) continue;
      if (f === rootKey || f.startsWith(rootKey + "/")) {
        if (!best || rootKey.length > best.len) best = { providerId: entry.providerId, len: rootKey.length };
      }
    }
    if (best) return best.providerId;
    if (f.includes("/.claude/")) return "claude";
    if (f.includes("/.grok/sessions/")) return "grok";
    if (isAntigravityHistoryPathKey(f)) return "antigravity";
    if (f.includes("/.gemini/")) return "gemini";
  } catch {}
  return "codex";
}

/**
 * 判断指定 Provider 是否支持索引该历史文件。
 */
function shouldIndexProviderFile(providerId: ProviderId, filePath: string): boolean {
  try {
    const base = path.basename(String(filePath || "")).toLowerCase();
    if (providerId === "codex") return isCodexHistoryFile(base);
    if (providerId === "claude") {
      if (!getIndexedClaudeAgentHistorySetting() && !claudeAgentParent(filePath) && base.startsWith("agent-") && base.endsWith(".jsonl")) return false;
      return base.endsWith(".jsonl") || base.endsWith(".ndjson");
    }
    if (providerId === "gemini") return !!geminiAgentParent(filePath) || base.startsWith("session-") && (base.endsWith(".jsonl") || base.endsWith(".json"));
    if (providerId === "antigravity") return base.endsWith(".db") || !!resolveAntigravityAnchor(String(filePath));
    if (providerId === "grok") return base === "summary.json";
    return false;
  } catch {
    return false;
  }
}

/**
 * 将 Antigravity SQLite sidecar 文件归一到主 DB 文件。
 */
function normalizeAntigravityWatchPath(filePath: string): string {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  if (/\.db-(?:wal|shm)$/i.test(raw)) return raw.replace(/\.db-(?:wal|shm)$/i, ".db");
  return raw;
}

/**
 * 解析指定 Provider 的历史详情（快速刷新场景统一走摘要模式）。
 */
async function parseDetailsForProvider(
  providerId: ProviderId,
  filePath: string,
  stat: fs.Stats,
  effectiveMtimeMs = Number(stat?.mtimeMs || 0),
  childSessionIds?: string[],
): Promise<Details> {
  if (providerId === "claude") return await parseClaudeSessionFile(filePath, stat, { summaryOnly: true, maxLines: getIndexedClaudeAgentHistorySetting() ? 400 : 200 } as any);
  if (providerId === "gemini") {
    const parsed = await parseGeminiSessionFile(filePath, stat, { summaryOnly: true } as any) as Details;
    try {
      const hash = String((parsed as any)?.projectHash || "").toLowerCase();
      const map: Map<string, string> | undefined = (g.__indexer as any)?.geminiHashToCwd;
      if (hash && !String(parsed.cwd || "").trim() && map?.has(hash)) {
        const cwd = String(map.get(hash) || "").trim();
        if (cwd) return { ...parsed, cwd, dirKey: dirKeyFromCwd(cwd) };
      }
    } catch {}
    return parsed;
  }
  if (providerId === "antigravity")
    return await parseAntigravitySessionFile(filePath, stat, { summaryOnly: true, effectiveMtimeMs } as any);
  if (providerId === "grok")
    return await parseGrokSessionFile(filePath, stat, { summaryOnly: true, effectiveMtimeMs, childSessionIds });
  return await parseCodexDetails(filePath, stat, { summaryOnly: true });
}

export type HistoryReconcileResult = "unchanged" | "updated" | "filtered" | "missing" | "retry" | "not-ready";

type HistoryFileObservation = {
  filePath: string;
  stat: fs.Stats;
  signature: FileSig;
  effectiveMtimeMs: number;
};

/**
 * 将 Provider 的任意相关路径归一到索引使用的主文件路径。
 */
export function normalizeHistoryFileAnchor(providerId: ProviderId, filePath: string): string {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  if (providerId === "antigravity") return normalizeAntigravityWatchPath(raw);
  if (providerId === "grok") {
    const base = path.basename(raw).toLowerCase();
    if (base === "summary.json") return raw;
    if (base === "updates.jsonl") return path.join(path.dirname(raw), "summary.json");
    return path.join(path.dirname(raw), "summary.json");
  }
  return raw;
}

/**
 * 比较两份文件签名，兼容旧缓存中尚未包含辅助文件字段的记录。
 */
function isSameFileSignature(left: FileSig | undefined, right: FileSig): boolean {
  if (!left) return false;
  return Number(left.mtimeMs || 0) === Number(right.mtimeMs || 0)
    && Number(left.size || 0) === Number(right.size || 0)
    && Number(left.auxMtimeMs || 0) === Number(right.auxMtimeMs || 0)
    && Number(left.auxSize || 0) === Number(right.auxSize || 0)
    && (left.grokChildren === right.grokChildren || JSON.stringify(left.grokChildren) === JSON.stringify(right.grokChildren))
    && left.parserRevision === right.parserRevision;
}

/**
 * 读取解析器实际依赖的全部文件签名。
 */
export async function observeHistoryFile(
  providerId: ProviderId, filePath: string, isCurrent: () => boolean = () => true,
): Promise<HistoryFileObservation | null> {
  if (!isCurrent()) return null;
  let anchor = normalizeHistoryFileAnchor(providerId, filePath);
  if (providerId === "codex") {
    try { anchor = resolveCodexHistoryFileSync(anchor).filePath; }
    catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(String((error as NodeJS.ErrnoException).code))) return null;
      throw error;
    }
  }
  if (!anchor || !shouldIndexProviderFile(providerId, anchor)) return null;
  const stat = await statOptionalHistoryFile(anchor);
  if (!stat?.isFile() || !isCurrent()) return null;
  let auxMtimeMs = 0;
  let auxSize = 0;
  if (providerId === "antigravity" || providerId === "grok") {
    const auxPath = providerId === "antigravity" ? `${anchor}-wal` : path.join(path.dirname(anchor), "updates.jsonl");
    const auxStat = await statOptionalHistoryFile(auxPath);
    // SQLite 打开旧会话也可能刷新空 WAL 的时间，空日志不参与会话日期或文件签名。
    if (auxStat?.isFile() && (providerId !== "antigravity" || auxStat.size > 0)) {
      auxMtimeMs = Number(auxStat.mtimeMs || 0);
      auxSize = Number(auxStat.size || 0);
    }
  }
  return {
    filePath: anchor,
    stat,
    signature: {
      mtimeMs: Number(stat.mtimeMs || 0),
      size: Number(stat.size || 0),
      auxMtimeMs,
      auxSize,
      // 子目录先建立、meta.json 后落盘时，外层目录时间不变。
      grokChildren: providerId === "grok" ? await readGrokChildren(path.dirname(anchor), path.basename(path.dirname(anchor))) : undefined,
      // 升级代理关系、交互问答和 Claude 技能命令解析，未修改的旧缓存也需重新核对一次。
      parserRevision: providerId === "gemini" || providerId === "claude" ? 3 : providerId !== "codex" ? 2 : undefined,
    },
    effectiveMtimeMs: Math.max(Number(stat.mtimeMs || 0), auxMtimeMs),
  };
}

/** 权限和网络错误需要重试，不能当成文件不存在。 */
async function statOptionalHistoryFile(filePath: string): Promise<fs.Stats | null> {
  try { return await fsp.stat(filePath); }
  catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(String((error as NodeJS.ErrnoException).code))) return null;
    throw error;
  }
}

/**
 * 根据详情对象构造索引摘要，统一各条增量路径的写入结果。
 */
function buildIndexSummary(providerId: ProviderId, filePath: string, details: Details): IndexSummary {
  return {
    providerId,
    id: details.id,
    title: details.title,
    date: details.date,
    filePath,
    rawDate: details.rawDate,
    dirKey: details.dirKey || dirKeyOf(filePath),
    preview: details.preview,
    projectHash: (details as any).projectHash,
    geminiContextOnly: details.geminiContextOnly,
    resumeMode: details.resumeMode,
    resumeId: details.resumeId,
    runtimeShell: details.runtimeShell && details.runtimeShell !== "unknown" ? details.runtimeShell : detectRuntimeShell(filePath),
    codexRelationship: details.codexRelationship ?? (providerId === "codex" ? undefined : {
      kind: providerId === "claude" && claudeAgentParent(filePath) ? "subagent" : "main",
    }),
  } as any;
}

/** 只为子代理补齐项目归属，单条通知不触发全量排序或重读日志。 */
function groupIndexedAgent(ix: PersistIndex, item: IndexSummary): IndexSummary {
  if (item.codexRelationship?.kind !== "subagent") return item;
  if (item.providerId === "codex") {
    return inheritAgentProject(item, (session) => {
      const relation = session.codexRelationship;
      return relation?.kind === "subagent" && relation.parentThreadId
        ? getCurrentIndexedCodexSummary(ix, relation.parentThreadId) : undefined;
    });
  }
  if (item.providerId === "claude") {
    const parent = findClaudeAgentParentFile(item.filePath, (file) => ix.files[canonicalKey(file)]?.summary);
    return parent ? linkAgentSessions([item, parent])[0] : item;
  }
  // Grok 的父编号可能只记录在父会话中，其他引擎也需要检查同来源重名。
  const candidates = [item];
  for (const key in ix.files) {
    const { summary } = ix.files[key];
    if (summary.providerId === item.providerId && summary.filePath !== item.filePath && !summary.geminiContextOnly)
      candidates.push(summary);
  }
  return linkAgentSessions(candidates)[0];
}

/** 父会话入库、移除或换项目后刷新已有子代理。批量删除只检查一次剩余索引。 */
function refreshAgentProjects(ix: PersistIndex, changed: IndexSummary[]): void {
  if (!changed.length || !historyReconcilerRuntimePort?.isInitialSweepComplete()) return;
  const parents = new Set<string>();
  let affected = false;
  for (const item of changed) {
    if (item.codexRelationship?.childSessionIds?.length) {
      affected = true;
      break;
    }
    const id = item.providerId === "codex" ? codexIndexId(item)
      : item.providerId === "claude" ? path.parse(item.filePath).name : item.resumeId;
    if (id) parents.add(item.providerId + ":" + id);
  }
  if (!affected && parents.size) {
    for (const key in ix.files) {
      const { summary } = ix.files[key];
      if (summary.codexRelationship?.kind !== "subagent") continue;
      const parent = summary.providerId === "claude" ? claudeAgentParent(summary.filePath)
        : summary.providerId === "codex" ? summary.codexRelationship.parentThreadId : summary.codexRelationship.nativeParentId;
      if (parent && parents.has(summary.providerId + ":" + parent)) {
        affected = true;
        break;
      }
    }
  }
  if (affected)
    safeWindowSend(getIndexerWindow(), "history:index:invalidate", { reason: "agent-parent" }, { tag: "indexer", suppressMs: 1000 });
}

/**
 * 对单个历史文件执行一次增量 upsert，并在必要时推送前端更新。
 */
async function upsertIndexedFile(
  filePath: string,
  providerHint?: ProviderId,
  isCurrent: () => boolean = () => true,
): Promise<HistoryReconcileResult> {
  const ix: PersistIndex | undefined = g.__indexer?.index;
  const det: PersistDetails | undefined = g.__indexer?.details;
  if (!ix || !det) return "not-ready";
  const rawPath = String(filePath || "").trim();
  if (!rawPath || !isCurrent()) return "retry";
  const providerId = resolveProviderIdFromRoots(rawPath, providerHint);
  const before = await observeHistoryFile(providerId, rawPath, isCurrent);
  if (!isCurrent()) return "retry";
  if (!before) return "missing";
  const k = canonicalKey(before.filePath);
  const sig = before.signature;
  const prev = ix.files[k]?.sig;
  const previousSummary = ix.files[k]?.summary;
  const needsHistoryBase = providerId === "codex" && !!previousSummary?.codexRelationship?.historyBaseThreadId
    && !previousSummary.codexHistoryResolved;
  const needsGeminiContextCheck = providerId === "gemini" && previousSummary && !previousSummary.preview
    && previousSummary.geminiContextOnly === undefined && /\.jsonl$/i.test(before.filePath);
  // 旧解析留下空预览或自动前缀的主会话各重读一次，读完仍无预览也不再重复。
  const needsCodexPreview = providerId === "codex" && previousSummary && previousSummary.codexPreviewRevision !== CODEX_PREVIEW_REVISION
    && previousSummary.codexRelationship?.kind !== "subagent"
    && (!previousSummary.preview || /^<(?:recommended_plugins|image)\b/i.test(previousSummary.preview));
  // 详情可能没写成盘。继承会话缺了来源清单就看不出父会话有没有变，要重新解析。
  const dependencies = det.files[k]?.details.codexHistoryDependencies;
  // 续读只核对首尾，看不出中间被改写。到期就从头核对一次，重启不重新计时，错误摘要不会一直留着。刚启动时先不做，不和启动抢资源。
  const needsReview = isCodexReviewDue(ix.files[k]?.resumedAt) && Math.abs(Date.now() - historyIndexerStartedAt) >= CODEX_REVIEW_STARTUP_MS;
  // 从头核对时文件又变长，摘要这次提交不了，但进度已经是新的，下次接着它读，不会每次都从头来。
  if (needsReview && isCodexReviewDue(codexProgress.get(k)?.resumedAt)) codexProgress.delete(k);
  const upToDate = isSameFileSignature(prev, sig) && !needsHistoryBase && !needsGeminiContextCheck && !needsCodexPreview
    && (providerId !== "codex" || (dependencies ? areCodexHistoryDependenciesCurrent(dependencies) : !previousSummary?.codexRelationship?.historyBaseThreadId));
  if (upToDate && !needsReview) return "unchanged";

  if (providerId === "grok") {
    const visibility = await getGrokSessionVisibility(before.filePath);
    if (visibility === "unavailable") return "retry";
    if (visibility === "hidden") {
      if (!isCurrent()) return "retry";
      const existed = !!ix.files[k] || !!det.files[k];
      try { getDetailsCache().delete(k); } catch {}
      writeIndexedFile(ix, k);
      delete det.files[k];
      if (existed) {
        ix.savedAt = Date.now();
        det.savedAt = Date.now();
        saveIndex(ix);
        saveDetails(det);
        if (previousSummary) refreshAgentProjects(ix, [previousSummary]);
        safeWindowSend(getIndexerWindow(), "history:index:remove", { filePath: before.filePath }, { tag: "indexer", suppressMs: 1000 });
      }
      return "filtered";
    }
  }

  if (!isCurrent()) return "retry";
  const details = await parseDetailsForProvider(providerId, before.filePath, before.stat, before.effectiveMtimeMs, sig.grokChildren);
  const after = await observeHistoryFile(providerId, before.filePath, isCurrent);
  if (!after || after.filePath !== before.filePath || !isSameFileSignature(before.signature, after.signature) || !isCurrent()
    || (providerId === "codex" && !areCodexHistoryDependenciesCurrent(details.codexHistoryDependencies))) return "retry";
  if ((providerId === "claude" && shouldIgnoreClaudeSession(details as any, getIndexedClaudeAgentHistorySetting()))
    || (providerId === "gemini" && geminiAgentParent(before.filePath) && !details.codexRelationship)
    || (providerId === "antigravity" && (details as any).shadowed === true)) {
    const existed = !!ix.files[k] || !!det.files[k];
    try { getDetailsCache().delete(k); } catch {}
    writeIndexedFile(ix, k);
    if (det.files[k]) delete det.files[k];
    if (existed) {
      ix.savedAt = Date.now();
      det.savedAt = Date.now();
      saveIndex(ix);
      saveDetails(det);
      if (previousSummary) refreshAgentProjects(ix, [previousSummary]);
      safeWindowSend(getIndexerWindow(), "history:index:remove", { filePath: before.filePath }, { tag: "indexer", suppressMs: 1000 });
    }
    return "filtered";
  }

  const slimDetails = stripDetailsForPersist(details);
  det.files[k] = { sig, details: slimDetails };
  const summary = buildIndexSummary(providerId, before.filePath, details);
  if (providerId === "codex") Object.assign(summary, { codexHistoryResolved: true, codexPreviewRevision: CODEX_PREVIEW_REVISION });
  writeIndexedFile(ix, k, { sig, summary, resumedAt: details.codexResumedAt });
  ix.savedAt = Date.now();
  det.savedAt = Date.now();
  // 到期核对时文件没动、摘要也没变，只记下已经核对过，不清缓存，也不让界面、托盘和正文索引重新读取。
  const reviewedOnly = upToDate && JSON.stringify(previousSummary) === JSON.stringify(summary);
  if (reviewedOnly) {
    schedulePersistWrite(ix, det);
    return "unchanged";
  }
  try { getDetailsCache().delete(k); } catch {}
  saveIndex(ix);
  saveDetails(det);
  const item = groupIndexedAgent(ix, providerId === "codex"
    ? getCurrentIndexedCodexSummary(ix, details.id) ?? summary
    : summary);
  const current = summary.codexRelationship;
  const prior = previousSummary?.codexRelationship;
  if (!previousSummary || previousSummary.dirKey !== summary.dirKey || previousSummary.projectHash !== summary.projectHash
    || previousSummary.id !== summary.id || previousSummary.resumeId !== summary.resumeId
    || previousSummary.geminiContextOnly !== summary.geminiContextOnly || prior?.parentThreadId !== current?.parentThreadId
    || prior?.nativeParentId !== current?.nativeParentId || prior?.childSessionIds?.join() !== current?.childSessionIds?.join())
    refreshAgentProjects(ix, previousSummary ? [previousSummary, summary] : [summary]);
  if (item?.geminiContextOnly) {
    if (previousSummary && !previousSummary.geminiContextOnly)
      safeWindowSend(getIndexerWindow(), "history:index:remove", { filePath: before.filePath }, { tag: "indexer", suppressMs: 1000 });
  } else if (item) {
    // Windows 持续写入时修改时间可能停在首轮。仅为归属核对补充输入时间，不改变列表排序。
    const input = item.filePath === before.filePath ? details.codexInput : undefined;
    const candidate = input && input.at > item.date ? { ...item, date: input.at } : item;
    // 有明确轮次时复用刚解析的输入，避免长输出把它挤出文件尾部。正文不写入索引或发给窗口。
    void sessionEvents.ownership?.observe([candidate], input?.turnId ? async () => input : readHistoryTurnInput).catch(() => {});
    notifyIndexedSession(item);
  }
  return "updated";
}

/**
 * 根据 notify 文件位置推导对应的会话根目录，尽量缩小快速扫描范围。
 */
export function deriveRefreshRootFromSource(providerId: ProviderId, sourcePath?: string): string {
  try {
    const p = String(sourcePath || "").trim();
    if (!p) return "";
    const dir = path.dirname(p);
    if (providerId === "codex") return path.join(dir, "sessions");
    if ((providerId === "claude" || providerId === "gemini") && path.basename(dir).toLowerCase() === "hooks") return path.dirname(dir);
    if (providerId === "antigravity" && path.basename(dir).toLowerCase() === "hooks") return path.join(path.dirname(dir), "conversations");
    if (providerId === "grok") {
      const normalized = p.replace(/\\/g, "/");
      const marker = normalized.toLowerCase().lastIndexOf("/.grok/");
      if (marker >= 0) return path.join(p.slice(0, marker + "/.grok".length), "sessions");
    }
    return "";
  } catch {
    return "";
  }
}

/**
 * 将通知刷新请求转交给唯一历史校对器；保留此导出以兼容现有测试和外部调用。
 */
export function requestHistoryFastRefresh(req: HistoryFastRefreshRequest): void {
  try {
    historyReconcilerRuntimePort?.requestFastRefresh(req);
  } catch (error) {
    try { perfLogger.log(`[indexer] history reconciler request failed error=${String(error)}`); } catch {}
  }
}

/**
 * 对外暴露稳定的单文件校对端口，供历史校对器复用索引器提交逻辑。
 */
export async function reconcileIndexedHistoryFile(
  filePath: string,
  providerHint?: ProviderId,
  isCurrent: () => boolean = () => true,
): Promise<HistoryReconcileResult> {
  try { return await upsertIndexedFile(filePath, providerHint, isCurrent); } catch { return "retry"; }
}

/** 提取 WSL 共享路径中的发行版名称，兼容扩展 UNC 路径。 */
function historyWslDistro(filePath: string): string | undefined {
  return /^[\\/]{2}(?:\?[\\/]UNC[\\/])?wsl(?:\.localhost|\$)[\\/]+([^\\/]+)/i.exec(filePath.trim())?.[1].toLowerCase();
}

/** 只有常驻扫描根或仍有终端在用的发行版允许后台共享路径 I/O。 */
export function canReconcileHistoryPath(providerId: ProviderId, filePath: string): boolean {
  if (!isWslSharePath(filePath)) return true;
  const distro = historyWslDistro(filePath);
  if (!distro) return false;
  for (const access of activeWslHistoryRoots.values())
    if (access.distro === distro && access.isActive()) return true;
  const roots: string[] = g.__indexer?.rootsByProvider?.[providerId] ?? [];
  return roots.some((root) => historyWslDistro(root) === distro);
}

/**
 * 返回校对器需要的根目录、索引文件和 Codex 关系状态快照。
 */
export function getHistoryReconcileSnapshot(): {
  ready: boolean;
  rootsByProvider: Record<ProviderId, string[]>;
  existingRootsByProvider: Record<ProviderId, string[]>;
  files: Array<{ providerId: ProviderId; id: string; filePath: string; mtimeMs: number }>;
} {
  /** 创建空的 Provider 根目录映射。 */
  const emptyRoots = (): Record<ProviderId, string[]> => ({ codex: [], claude: [], gemini: [], antigravity: [], grok: [] });
  /** 从全局索引状态读取并复制根目录映射。 */
  const readRoots = (raw: any): Record<ProviderId, string[]> => {
    const roots = emptyRoots();
    for (const providerId of Object.keys(roots) as ProviderId[])
      roots[providerId] = Array.isArray(raw?.[providerId]) ? raw[providerId].slice() : [];
    return roots;
  };
  const roots = readRoots(g.__indexer?.rootsByProvider);
  const existingRoots = readRoots(g.__indexer?.existingRootsByProvider);
  for (const [root, { providerId, isActive }] of activeWslHistoryRoots) {
    if (!isActive()) {
      activeWslHistoryRoots.delete(root);
      continue;
    }
    if (!roots[providerId].includes(root)) roots[providerId].push(root);
  }
  const ix: PersistIndex = g.__indexer?.index || { version: VERSION, files: {}, savedAt: 0 };
  let files: ReturnType<typeof getHistoryReconcileSnapshot>["files"] | undefined;
  return {
    ready: getCodexRelationIndexState().ready,
    rootsByProvider: roots,
    existingRootsByProvider: existingRoots,
    /** 只有缺少文件路径的精确查找需要遍历索引。 */
    get files() {
      return files ??= Object.values(ix.files).map(({ sig, summary }) => ({
        providerId: summary?.providerId || "codex",
        id: String(summary?.id || ""),
        filePath: String(summary?.filePath || ""),
        mtimeMs: Number(sig?.mtimeMs || 0),
      })).filter((entry) => entry.filePath);
    },
  };
}

/**
 * 暴露 Provider 文件筛选窄端口，供历史协调器复用 Claude 配置过滤规则。
 */
export function shouldIndexHistoryFile(providerId: ProviderId, filePath: string): boolean {
  return shouldIndexProviderFile(providerId, filePath);
}

/**
 * 返回稳定遍历未观察到的索引文件，Claude 项目容器还核对缺失的整棵目录。
 */
export function listIndexedHistoryFilesForRemovalAfterSweep(
  providerId: ProviderId,
  parentDir: string,
  observedPaths: ReadonlySet<string>,
  reviewChildren = false,
): string[] {
  const ix: PersistIndex | undefined = g.__indexer?.index;
  if (!ix) return [];
  const parentKey = canonicalKey(parentDir).replace(/\/$/, "");
  const prefix = `${parentKey}/`;
  // Antigravity 的 transcript 嵌在 brain/<id>/ 下，整个会话目录被删后不会再遍历到，需在扫描 brain 根时一并复核。
  const nested = providerId === "antigravity" && path.basename(parentKey) === "brain";
  const candidates: string[] = [];
  const keys = nested || reviewChildren ? Object.keys(ix.files) : indexedKeysInDirectory(ix, prefix);
  for (const key of keys) {
    if (!key.startsWith(prefix) || observedPaths.has(key)) continue;
    const { summary } = ix.files[key];
    if ((summary?.providerId || "codex") !== providerId || !summary?.filePath) continue;
    const childEnd = key.indexOf("/", prefix.length);
    if (childEnd < 0 || nested || (reviewChildren && !observedPaths.has(key.slice(0, childEnd))))
      candidates.push(summary.filePath);
  }
  return candidates;
}

/**
 * 提交已经由协调器确认 ENOENT 的索引文件，并发送增量移除事件。
 */
export function commitIndexedHistoryFilesRemovedAfterSweep(
  providerId: ProviderId,
  missingFiles: readonly string[],
  isCurrent: () => boolean = () => true,
): number {
  if (!isCurrent() || missingFiles.length === 0) return 0;
  const ix: PersistIndex | undefined = g.__indexer?.index;
  const det: PersistDetails | undefined = g.__indexer?.details;
  if (!ix || !det) return 0;
  let removed = 0;
  const removedSummaries: IndexSummary[] = [];
  for (const filePath of missingFiles) {
    if (!isCurrent()) break;
    const key = canonicalKey(filePath);
    const summary = ix.files[key]?.summary as IndexSummary | undefined;
    if (String(summary?.providerId || "codex") !== providerId) continue;
    const existed = !!ix.files[key] || !!det.files[key];
    try { getDetailsCache().delete(key); } catch {}
    writeIndexedFile(ix, key);
    delete det.files[key];
    if (existed) {
      if (summary) removedSummaries.push(summary);
      removed++;
      // 格式切换时先前的更新可能仍选中了旧表示，移除后补发当前表示，避免会话从界面消失。
      const replacement = providerId === "codex" && summary
        ? getCurrentIndexedCodexSummary(ix, summary.id)
        : undefined;
      if (replacement) safeWindowSend(getIndexerWindow(), "history:index:update", { item: groupIndexedAgent(ix, replacement) }, { tag: "indexer", suppressMs: 1000 });
      else safeWindowSend(getIndexerWindow(), "history:index:remove", { filePath }, { tag: "indexer", suppressMs: 1000 });
    }
  }
  if (removed > 0) {
    ix.savedAt = Date.now();
    det.savedAt = Date.now();
    saveIndex(ix);
    saveDetails(det);
    refreshAgentProjects(ix, removedSummaries);
  }
  return removed;
}

/** 返回仅保留已按字节计价详情的进程内缓存。 */
function getDetailsCache(): Map<string, { details: Details; bytes: number }> {
  if (!g.__indexer) g.__indexer = {};
  if (!g.__indexer.detailsCache) g.__indexer.detailsCache = new Map();
  return g.__indexer.detailsCache;
}

export function cacheDetails(filePath: string, details: Details): void {
  try {
    if (!details || !Array.isArray(details.messages) || details.messages.length === 0) return;
    const cache = getDetailsCache();
    const key = canonicalKey(filePath);
    cache.delete(key);
    const bytes = estimateHistoryDetailBytes(details.messages);
    if (bytes > HISTORY_DETAIL_CACHE_BYTES) return;
    const shell = details.runtimeShell && details.runtimeShell !== "unknown" ? details.runtimeShell : detectRuntimeShell(filePath);
    const normalized: Details = { ...details, runtimeShell: shell };
    cache.set(key, { details: normalized, bytes });
    let total = Array.from(cache.values()).reduce((sum, entry) => sum + entry.bytes, 0);
    while (cache.size > DETAILS_CACHE_LIMIT || total > HISTORY_DETAIL_CACHE_BYTES) {
      const [oldest, entry] = cache.entries().next().value!;
      total -= entry.bytes;
      cache.delete(oldest);
    }
  } catch {}
}

export function getCachedDetails(filePath: string): Details | null {
  try {
    const cache = getDetailsCache();
    const key = canonicalKey(filePath);
    const entry = cache.get(key);
    if (!entry) return null;
    const hit = entry.details;
    if (hit.providerId === "codex" && !areCodexHistoryDependenciesCurrent(hit.codexHistoryDependencies)) {
      cache.delete(key);
      return null;
    }
    cache.delete(key);
    cache.set(key, entry);
    const shell = hit.runtimeShell && hit.runtimeShell !== "unknown" ? hit.runtimeShell : detectRuntimeShell(filePath);
    return { ...hit, runtimeShell: shell };
  } catch {
    return null;
  }
}

// 规范化/清理从日志中提取的路径候选（例如 <cwd>、"Current working directory:" 行）
function tidyPathCandidate(v?: string): string {
  try {
    if (typeof v !== 'string') return '';
    return tidyPathCandidateShared(v);
  } catch {
    return String(v || '').trim();
  }
}

/** 判断路径候选是否合法，兼容正反斜杠的 Windows 路径和 POSIX 根目录。 */
function isLikelyPath(p?: string): boolean {
  try {
    const s = String(p || '').trim();
    if (!s || s.length > 512) return false;
    if (/[<>\{\};]/.test(s)) return false;
    if (/^[a-zA-Z]:[\\/](?:[^\r\n\t"'<>{}|?*]+)?$/.test(s)) return true; // 盘符（含根目录 C:\）
    if (/^\\\\[^\s"'\\]+\\[^\s"'\\]+/.test(s)) return true; // UNC
    if (/^\/mnt\/[a-zA-Z](?:\/.*)?$/.test(s)) return true; // /mnt/<drive>（含盘根目录）
    if (/^\/[\w._-]+\//.test(s)) return true; // 其他 POSIX 根
    if (s === "/") return true;
    return false;
  } catch { return false; }
}

function dirKeyOf(filePath: string): string {
  try {
    return dirKeyOfFilePathShared(filePath);
  } catch { return filePath; }
}

// 从 CWD 直接计算 dirKey（不降一级）
function dirKeyFromCwd(dirPath: string): string {
  try {
    return dirKeyFromCwdShared(dirPath);
  } catch { return dirPath; }
}

/**
 * 中文说明：统一判断某条历史记录是否仍在使用“文件所在目录”作为项目归属兜底。
 * 这用于：
 * - 决定是否继续重试解析 cwd；
 * - 让诊断日志与实际归属判定保持一致。
 */
function analyzeDirKeyResolution(filePath: string, cwd?: string, dirKey?: string): DirKeyResolutionState {
  const normalizedCwd = tidyPathCandidate(typeof cwd === "string" ? cwd : "");
  const fallbackDirKey = dirKeyOf(filePath);
  const resolvedDirKey = String(dirKey || "").trim() || fallbackDirKey;
  const hasCwd = !!normalizedCwd;
  const usesFallbackDir = !resolvedDirKey || resolvedDirKey === fallbackDirKey;
  return { normalizedCwd, resolvedDirKey, fallbackDirKey, hasCwd, usesFallbackDir };
}

async function readPrefix(fp: string, maxBytes = 128 * 1024): Promise<string> {
  return await new Promise((resolve) => {
    try {
      const rs = fs.createReadStream(fp, { encoding: "utf8", start: 0, end: maxBytes - 1 });
      let buf = "";
      rs.on("data", (c) => { buf += c; if (buf.length >= maxBytes) { try { rs.close(); } catch {} resolve(buf); } });
      rs.on("end", () => resolve(buf));
      rs.on("error", () => resolve(""));
    } catch { resolve(""); }
  });
}

// ------------------------------
// 预览文本过滤：跳过路径或空行，取第一段有效内容（已抽至 shared/preview）
// ------------------------------

function titleFromFilename(filePath: string): string {
  try {
    const base = path.basename(filePath).replace(/\.jsonl(?:\.zst)?$/i, "");
    // 文件名示例：
    //  - rollout-2025-08-27T10-51-11-<uuid>.jsonl （旧格式）
    //  - rollout-2025-09-12T01-47-57-68647426-<uuid>.jsonl （新格式，秒后有额外序列段）
    const m = base.match(/(\d{4}-\d{2}-\d{2})[T_ ](\d{2})[-:](\d{2})[-:](\d{2})/);
    if (m) return `${m[1]} ${m[2]}:${m[3]}:${m[4]}`;
    return base;
  } catch { return path.basename(filePath); }
}

const oversizedCodexReads = new Map<string, { error: CodexHistoryReadLimitError; dependencies: CodexHistoryDependency[] }>();

/** 去掉自动插入的插件推荐和图片占位，只用于列表预览，不改变正文和共享过滤规则。 */
function codexPreviewText(text: string): string {
  const body = text.replace(/^\s*<recommended_plugins>[\s\S]*?<\/recommended_plugins>/i, "").trim();
  return /^<\/?image\b[^>]*>$/i.test(body) ? "" : filterCodexHistoryPreviewText(body);
}

/** 读取其他会话委派给当前会话的任务，忽略当前会话自己派出的任务。 */
function codexDelegatedTask(record: any, sessionId: string): string {
  const { type, namespace, name, output } = (record?.type === "response_item" && record.payload) || {};
  if (type !== "function_call_output" || namespace !== "codex_tui" || typeof output !== "string"
    || (name !== "create_thread" && name !== "send_message_to_thread")) return "";
  const match = /^\s*<codex_delegation>\s*<source_thread_id>([^<]+)<\/source_thread_id>\s*<input>([\s\S]*)<\/input>\s*<\/codex_delegation>\s*$/.exec(output);
  return match && match[1].trim() !== sessionId ? codexPreviewText(match[2]) : "";
}

/** 摘要解析到某个整块边界时的全部状态，未结束的行只记位置，续读时重新读取。 */
type CodexSummaryState = Pick<Details, "id" | "title" | "rawDate" | "preview" | "resumeId" | "codexRelationship" | "codexInput"> & {
  cwd: string; skipped: number; lineIndex: number; prefixAcc: string; resumeMode: 'modern' | 'legacy' | 'unknown'; runtimeShell: RuntimeShell; inputKnown: boolean; fallbackPreview: string;
};
/** 大会话持续追加时从上次的整块边界接着解析，压缩、继承或被改写的历史仍从头解析。resumedAt 是从头解析之后第一次续读的时间。 */
const codexProgress = new Map<string, { mark: CodexHistoryMark; state: CodexSummaryState; resumedAt?: number }>();
const CODEX_PROGRESS_MIN_BYTES = 1024 * 1024;
/** 续读得出的摘要最多隔这么久就从头核对一次。 */
const CODEX_REVIEW_MS = 10 * 60_000;
/** 启动后先空出这么久，再从头核对到期的摘要。 */
const CODEX_REVIEW_STARTUP_MS = 30_000;

/** 续读得出的内容是否已经到了从头核对的期限。 */
function isCodexReviewDue(resumedAt?: number): boolean {
  return !!resumedAt && Math.abs(Date.now() - resumedAt) >= CODEX_REVIEW_MS;
}

/** 解析摘要与详情；未变化的超限来源复用原错误，避免后台反复解压同一大文件。 */
async function parseCodexDetails(fp: string, stat: fs.Stats, opts?: { summaryOnly?: boolean }): Promise<Details> {
  const failureKey = canonicalKey(fp);
  const previousFailure = oversizedCodexReads.get(failureKey);
  if (previousFailure && areCodexHistoryDependenciesCurrent(previousFailure.dependencies)) throw previousFailure.error;
  oversizedCodexReads.delete(failureKey);
  const summaryOnly = !!opts?.summaryOnly; // 索引阶段可跳过完整消息体，降低内存/GC 压力
  let id = path.basename(fp).replace(/\.jsonl(?:\.zst)?$/i, "");
  let title = titleFromFilename(fp);
  const date = stat.mtimeMs || 0;
  const messages: Message[] = [];
  let skipped = 0;
  let rawDate: string | undefined = undefined;
  let cwd: string = "";
  let dirKey: string = "";
  let preview: string | undefined = undefined;
  let fallbackPreview = ""; // 委派任务或仅有路径的输入，整个会话没有其他预览时才使用
  let resumeMode: 'modern' | 'legacy' | 'unknown' = 'unknown';
  let resumeId: string | undefined = undefined;
  let runtimeShell: RuntimeShell = 'unknown';
  let codexRelationship: CodexSessionRelationship | undefined;
  let prefixAcc: string = ""; // 前缀累积用于提取 <cwd> 或 CWD 行
  const chunk = 256 * 1024;
  const saved = summaryOnly ? codexProgress.get(failureKey) : undefined;
  codexProgress.delete(failureKey);
  const historyStream = await openCodexHistoryStream(fp, chunk, { rawBytes: true, after: saved?.mark });
  const resumed = historyStream.codexHistoryStart ? saved : undefined;
  const resumedAt = resumed && (resumed.resumedAt ?? Date.now());
  let tracked = summaryOnly && historyStream.codexHistoryStart !== undefined && historyStream.codexHistoryStat.size >= CODEX_PROGRESS_MIN_BYTES;
  const needsInput = sessionEvents.ownership?.needsTurnInput("codex");
  // 没有标签等待关联时，从头解析不识别输入，省掉逐行的开销。续读的内容很少，始终识别。
  const readsInput = needsInput || !!resumed;
  let inputKnown = readsInput;
  let codexInput: Details["codexInput"];
  let lineIndex = 0;
  if (resumed) ({ id, title, rawDate, preview, resumeId, codexRelationship, codexInput, cwd, skipped, lineIndex, prefixAcc, resumeMode, runtimeShell, inputKnown, fallbackPreview } = resumed.state);
  // 说明类去重：会话头 instructions 与用户 <user_instructions> 可能重复
  const __seenInstructions = new Set<string>();
  const __normInstr = (s: string) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const pushMessage = (msg: Message) => {
    if (!summaryOnly) messages.push(msg);
  };
  /**
   * 生成 Codex 详情标题：没有线程名或显式标题时，用已过滤的首条用户预览替代文件名。
   */
  const resolveCodexDetailsTitle = (): string => {
    const fallbackTitle = titleFromFilename(fp);
    if (preview && (!title || title === fallbackTitle)) {
      return preview.length > 96 ? `${preview.slice(0, 95)}…` : preview;
    }
    return title;
  };
  /**
   * 判断消息内容是否只包含子代理通知。
   */
  const isSubagentNotificationOnlyContent = (contentArr: MessageContent[] | null | undefined): boolean => {
    const items = Array.isArray(contentArr) ? contentArr : [];
    if (items.length === 0) return false;
    return items.every((item) => String(item?.type || "").trim().toLowerCase() === "subagent_notification");
  };
  /**
   * 将纯子代理通知的 Codex 历史角色规整为 notification。
   */
  const normalizeCodexDetailsRoleForContent = (role: unknown, contentArr: MessageContent[]): string => {
    const rawRole = String(role || "").trim() || "user";
    if (rawRole.toLowerCase() === "user" && isSubagentNotificationOnlyContent(contentArr)) return "notification";
    return rawRole;
  };
  return await new Promise<Details>((resolve, reject) => {
    try {
      const rs = historyStream;
      const decoder = new StringDecoder("utf8");
      let buf = "";
      let position = historyStream.codexHistoryStart ?? 0;
      const firstLine = position;
      let lineEnd: { block: Buffer; position: number } | undefined; // 最近一个含换行的分块，记录进度时才用它定位未结束的行
      let head = resumed?.mark.head;
      let tail = resumed?.mark.tail;
      let progress: { mark: Omit<CodexHistoryMark, "size">; state: CodexSummaryState } | undefined;

      const pretty = (v: any) => { try { return JSON.stringify(v, null, 2); } catch { return String(v); } };
      const flushLines = (text: string) => {
        const lines = text.split(/\r?\n/);
        for (const line of lines) {
          if (!line) continue;
          try {
            const obj = JSON.parse(line);
            if (readsInput) {
              const input = parseCodexTurnInput(obj, resumeId || id);
              if (input !== undefined) { codexInput = input; inputKnown = true; }
            }
            const threadName = extractCodexThreadNameFromRecord(obj);
            if (threadName) {
              title = threadName;
              preview = threadName.slice(0, HISTORY_PREVIEW_SEARCH_MAX_CHARS);
            }
            if (!preview && !fallbackPreview) fallbackPreview = codexDelegatedTask(obj, resumeId || id);
            if (runtimeShell === 'unknown') {
              // 数据块到达时已检查过上下文，每行只需补查记录自身。
              const hint = detectRuntimeShellFromContent(obj);
              if (hint !== 'unknown') runtimeShell = hint;
            }
            if (lineIndex === 0) {
              codexRelationship = extractCodexSessionRelationship(obj);
              try {
                const info = detectResumeInfo(obj);
                if (info.mode) resumeMode = info.mode;
                if (info.id) resumeId = info.id;
              } catch {}
              try {
                if ((obj as any).type === 'session_meta' && (obj as any).payload) {
                  const payload = (obj as any).payload || {};
                  if (payload.id) id = String(payload.id);
                  if (Object.prototype.hasOwnProperty.call(obj, 'timestamp')) {
                    try { rawDate = String((obj as any).timestamp); } catch { rawDate = undefined; }
                  } else if (Object.prototype.hasOwnProperty.call(payload, 'timestamp')) {
                    try { rawDate = String(payload.timestamp); } catch { rawDate = undefined; }
                  }
                  // 若首行带 cwd 线索，直接采集
                  try {
                    const cand = tidyPathCandidate(String(payload.cwd || ''));
                    if (cand && isLikelyPath(cand)) cwd = cand;
                  } catch {}
                  if (typeof payload.instructions === 'string' && payload.instructions.trim().length > 0) {
                    const t = String(payload.instructions);
                    const k = __normInstr(t);
                    if (!__seenInstructions.has(k)) {
                      __seenInstructions.add(k);
                      pushMessage({ role: 'system', content: [{ type: 'instructions', text: t, tags: ['session_meta.instructions','session_instructions','instructions'] as any }] });
                    }
                  }
                  if (payload.git) {
                    pushMessage({ role: 'state', content: [{ type: 'git', text: pretty(payload.git), tags: ['session_meta.git'] as any }] });
                  }
                } else {
                  if (obj.id) id = String(obj.id);
                  if ((obj as any).instructions || (obj as any).title) title = String((obj as any).instructions || (obj as any).title);
                  if (Object.prototype.hasOwnProperty.call(obj, 'timestamp')) {
                    try { rawDate = String((obj as any).timestamp); } catch { rawDate = undefined; }
                  }
                  // 若首行带 cwd 线索，直接采集
                  try {
                    const cand = tidyPathCandidate(String((obj as any).cwd || ''));
                    if (cand && isLikelyPath(cand)) cwd = cand;
                  } catch {}
                  if (typeof (obj as any).instructions === 'string' && (obj as any).instructions.trim().length > 0) {
                    const t = String((obj as any).instructions);
                    const k = __normInstr(t);
                    if (!__seenInstructions.has(k)) {
                      __seenInstructions.add(k);
                      pushMessage({ role: 'system', content: [{ type: 'instructions', text: t, tags: ['session_instructions','instructions'] as any }] });
                    }
                  }
                  if ((obj as any).git) {
                    pushMessage({ role: 'state', content: [{ type: 'git', text: pretty((obj as any).git) }] });
                  }
                }
              } catch {}
            }
            // 兼容新旧头格式：不强制要求 instructions 存在
            const isSessionHeader = (
              obj && typeof obj === 'object' &&
              !obj.type && !obj.record_type &&
              Object.prototype.hasOwnProperty.call(obj, 'id') &&
              Object.prototype.hasOwnProperty.call(obj, 'timestamp')
            );
            if (obj.type === 'message' || obj.record_type === 'message' || ((obj as any).type === 'response_item' && (obj as any).payload && (((obj as any).payload.type === 'message') || ((obj as any).payload.record_type === 'message')))) {
              // 目录和预览齐全后，后续消息正文不再参与摘要，仍保留上面的改名和终端识别。
              if (summaryOnly && cwd && preview) continue;
              const src: any = ((obj as any).type === 'response_item' && (obj as any).payload) ? (obj as any).payload : obj;
              const role = String(src.role || src.actor || src.from || 'user');
              const items: { type: string; text: string; tags?: string[] }[] = [];
              if (Array.isArray(src.content)) {
                for (const c of src.content) {
                  if (!c) continue;
                  const t = c?.text ?? c?.code ?? (c?.payload ? pretty(c.payload) : '');
                  if (typeof t !== 'string' || t.trim().length === 0) continue;
                  const ctype = String(c?.type || 'text').toLowerCase();
                  if (ctype === 'input_text' || ctype === 'text') {
                    const { rest, picked } = extractTaggedPrefix(String(t));
                    if (picked.length > 0) {
                      for (const it of picked) {
                        if (String((it as any).type || '').toLowerCase() === 'instructions') {
                          const k = __normInstr(String((it as any).text || ''));
                          if (k && __seenInstructions.has(k)) continue;
                          if (k) __seenInstructions.add(k);
                        }
                        const innerTag = 'message.' + String((it as any).type || 'text').toLowerCase();
                        const containerTag = 'message.' + String(c?.type || 'text').toLowerCase();
                        items.push({ ...(it as any), tags: Array.from(new Set([...(it as any).tags || [], innerTag, containerTag])) } as any);
                      }
                      if (rest.trim().length > 0) items.push({ type: String(c?.type || 'text'), text: rest, tags: ['message.' + String(c?.type || 'text').toLowerCase()] as any });
                    }
                    else items.push({ type: String(c?.type || 'text'), text: String(t), tags: ['message.' + String(c?.type || 'text').toLowerCase()] as any });
                  } else {
                    items.push({ type: String(c?.type || 'text'), text: String(t), tags: ['message.' + String(c?.type || 'text').toLowerCase()] as any });
                  }
                }
              } else if (typeof src.content === 'string') {
                const { rest, picked } = extractTaggedPrefix(String(src.content));
                if (picked.length > 0) {
                  for (const it of picked) {
                    if (String((it as any).type || '').toLowerCase() === 'instructions') {
                      const k = __normInstr(String((it as any).text || ''));
                      if (k && __seenInstructions.has(k)) continue;
                      if (k) __seenInstructions.add(k);
                    }
                    const innerTag = 'message.' + String((it as any).type || 'text').toLowerCase();
                    const containerTag = 'message.text';
                    items.push({ ...(it as any), tags: Array.from(new Set([...(it as any).tags || [], innerTag, containerTag])) } as any);
                  }
                  if (rest.trim().length > 0) items.push({ type: 'text', text: rest, tags: ['message.text'] as any });
                }
                else items.push({ type: 'text', text: String(src.content), tags: ['message.text'] as any });
              }
              if (items.length) {
                // 在构建 items 后，零额外遍历地捕获首条用户 input_text 的预览（排除说明类）
                if (!preview && String(role).toLowerCase() === 'user') {
                  for (const it of items) {
                    const ty = String((it as any)?.type || '').toLowerCase();
                    if (ty === 'instructions' || ty === 'environment_context') continue;
                    if (ty === 'input_text') {
                      const t = String((it as any)?.text || '').trim();
                      if (t) {
                        // 预览行级过滤：跳过路径/空行，直到遇到有效内容
                        const filtered = codexPreviewText(t);
                        if (filtered) { preview = filtered.slice(0, HISTORY_PREVIEW_SEARCH_MAX_CHARS); break; }
                      }
                    }
                  }
                  if (!preview) {
                    for (const it of items) {
                      const ty = String((it as any)?.type || '').toLowerCase();
                      if (ty === 'instructions' || ty === 'environment_context') continue;
                      const t = String((it as any)?.text || '').trim();
                      if (t) {
                        const filtered = codexPreviewText(t);
                        if (filtered) { preview = filtered.slice(0, HISTORY_PREVIEW_SEARCH_MAX_CHARS); break; }
                        const line = t.split(/\r?\n/, 1)[0].trim();
                        if (!fallbackPreview && isWinOrWslPathLineForPreview(line)) fallbackPreview = line.replace(/^[`"']|[`"']$/g, "");
                      }
                    }
                  }
                }
                // 额外：某些 CLI 会把 <cwd> 或 "Current working directory:" 放在 message content 中，优先提取
                if (!cwd) {
                  try {
                    for (const it of items) {
                      const ty = String((it as any)?.type || '').toLowerCase();
                      const text = String((it as any)?.text || '');
                      if (!text) continue;
                      if (ty === 'environment_context' || ty === 'text' || ty === 'input_text') {
                        const mTag = text.match(/<cwd>\s*([^<]+?)\s*<\/cwd>/i);
                        if (mTag && mTag[1]) {
                          const cand = tidyPathCandidate(mTag[1]);
                          if (isLikelyPath(cand)) { cwd = cand; idxLog(`parseDetails: cwd found in message tag='${cand}' file='${fp}'`); break; }
                        }
                        const mLine = text.match(/Current\s+working\s+directory:\s*([^\r\n]+)/i);
                        if (mLine && mLine[1]) {
                          const cand = tidyPathCandidate(mLine[1]);
                          if (isLikelyPath(cand)) { cwd = cand; idxLog(`parseDetails: cwd found in message line='${cand}' file='${fp}'`); break; }
                        }
                      }
                    }
                  } catch {}
                }
                pushMessage({ role: normalizeCodexDetailsRoleForContent(role, items), content: items });
              }
            } else if (summaryOnly) {
              // 摘要不保留正文，跳过仅用于详情展示的构造；元数据提取和记录计数仍正常执行。
            } else if (obj.type === 'function_call' || obj.record_type === 'tool_call' || ((obj as any).type === 'response_item' && (obj as any).payload && (((obj as any).payload.type === 'function_call') || ((obj as any).payload.record_type === 'tool_call')))) {
              const src: any = ((obj as any).type === 'response_item' && (obj as any).payload) ? (obj as any).payload : obj;
              const name = src.name || src.tool || src.function || 'function';
              let argsPretty = '';
              try {
                if (typeof src.arguments === 'string') {
                  try { argsPretty = JSON.stringify(JSON.parse(src.arguments), null, 2); } catch { argsPretty = src.arguments; }
                } else if (src.arguments) {
                  argsPretty = JSON.stringify(src.arguments, null, 2);
                } else if (obj.input) {
                  argsPretty = pretty(obj.input);
                }
              } catch {}
              const text = `name: ${name}\n${argsPretty ? 'arguments:\n' + argsPretty : ''}${(src as any).call_id ? `\ncall_id: ${(src as any).call_id}` : ''}`.trim();
              pushMessage({ role: 'tool', content: [{ type: 'function_call', text, tags: ['function_call'] as any }] });
            } else if (obj.type === 'function_call_output' || ((obj as any).type === 'response_item' && (obj as any).payload && (obj as any).payload.type === 'function_call_output')) {
              let out = '';
              try {
                const src: any = ((obj as any).type === 'response_item' && (obj as any).payload) ? (obj as any).payload : obj;
                if (typeof src.output === 'string') {
                  try { out = JSON.stringify(JSON.parse(src.output), null, 2); } catch { out = src.output; }
                } else if (src.output) { out = JSON.stringify(src.output, null, 2); }
              } catch {}
              const meta = (obj as any).metadata ? `\nmetadata:\n${pretty((obj as any).metadata)}` : '';
              const text = `${out}${meta}`.trim();
              pushMessage({ role: 'tool', content: [{ type: 'function_output', text, tags: ['function_output'] as any }] });
            } else if (obj.type === 'reasoning' || ((obj as any).type === 'response_item' && (obj as any).payload && (obj as any).payload.type === 'reasoning')) {
              const items: { type: string; text: string; tags?: string[] }[] = [];
              try {
                const src: any = ((obj as any).type === 'response_item' && (obj as any).payload) ? (obj as any).payload : obj;
                if (Array.isArray(src.summary)) {
                  for (const s of src.summary) {
                    const t = s?.text ?? s?.summary_text ?? '';
                    if (t && String(t).trim().length > 0) items.push({ type: 'summary', text: String(t), tags: ['reasoning.summary'] as any });
                  }
                }
                if ((src as any).encrypted_content) items.push({ type: 'summary', text: '[encrypted_reasoning omitted]', tags: ['reasoning.summary'] as any });
              } catch {}
              if (items.length) pushMessage({ role: 'reasoning', content: items });
            } else if (obj.type === 'state' || obj.record_type === 'state' || ((obj as any).type === 'response_item' && (obj as any).payload && (((obj as any).payload.type === 'state') || ((obj as any).payload.record_type === 'state')))) {
              const src: any = ((obj as any).type === 'response_item' && (obj as any).payload) ? (obj as any).payload : obj;
              pushMessage({ role: 'state', content: [{ type: 'state', text: JSON.stringify(src), tags: ['state'] as any }] });
            } else if (isSessionHeader) {
              const meta = { id: obj.id, timestamp: obj.timestamp, git: obj.git };
              pushMessage({ role: 'meta', content: [{ type: 'session_meta', text: pretty(meta) }] });
            } else {
              pushMessage({ role: String(obj.role || obj.type || 'unknown'), content: [{ type: String(obj.type || 'unknown'), text: pretty(obj) }] });
            }
          } catch { skipped++; codexInput = undefined; inputKnown = readsInput; }
          finally { lineIndex++; }
        }
      };

      /** 识别一段已解码的正文，并解析其中已经结束的行，返回这一段是否含换行。 */
      const readText = (c: string) => {
        if (!cwd || runtimeShell === 'unknown') {
          prefixAcc += c;
          if (prefixAcc.length > 128 * 1024) prefixAcc = prefixAcc.slice(prefixAcc.length - 128 * 1024);
        }
        if (runtimeShell === 'unknown') {
          const hint = detectRuntimeShellFromContent(undefined, prefixAcc);
          if (hint !== 'unknown') runtimeShell = hint;
        }
        // buf 只含上一块的未结束行，重复搜索它会让大图片记录退化为平方级工作量。
        const i = c.lastIndexOf('\n');
        if (i >= 0) {
          const seg = buf + c.slice(0, i);
          buf = c.slice(i + 1);
          flushLines(seg);
        } else buf += c;
        return i >= 0;
      };

      rs.on('data', (block: Buffer) => {
        const text = decoder.write(block);
        if (resumed && position < resumed.mark.boundary) {
          // 这一段上次已经识别过，只补回当时未结束的行。
          buf += text;
          position += block.length;
          return;
        }
        // 只在末尾附近的整块边界记录。文件边读边长会产生零碎分块，终端识别可能与完整读取不同，此后不再记录。
        tracked &&= position % CODEX_HISTORY_BLOCK_BYTES === 0;
        if (tracked && head && tail && position + CODEX_HISTORY_BLOCK_BYTES >= historyStream.codexHistoryStat.size) progress = {
          mark: { stat: historyStream.codexHistoryStat, start: lineEnd ? lineEnd.position + lineEnd.block.lastIndexOf(10) + 1 : firstLine, boundary: position, head, tail, last: block },
          state: { id, title, rawDate, preview, resumeId, codexRelationship, codexInput, cwd, skipped, lineIndex, prefixAcc: cwd && runtimeShell !== 'unknown' ? "" : prefixAcc, resumeMode, runtimeShell, inputKnown, fallbackPreview: preview ? "" : fallbackPreview.slice(0, HISTORY_PREVIEW_SEARCH_MAX_CHARS) },
        };
        head ??= block;
        tail = block;
        if (text && readText(text)) lineEnd = { block, position };
        position += block.length;
      });
      rs.on('end', () => {
        const rest = decoder.end();
        if (rest) readText(rest);
        if (progress) {
          // 字符串先复制，避免短切片让整段原文常驻。
          codexProgress.set(failureKey, { mark: { ...progress.mark, size: position }, state: structuredClone(progress.state), resumedAt });
          if (codexProgress.size > 16) codexProgress.delete(codexProgress.keys().next().value!);
        }
        if (buf) flushLines(buf);
        if (needsInput && !inputKnown) {
          // 续读的部分没有输入，前面读的时候又没识别，只能从头找一次。
          codexProgress.delete(failureKey);
          resolve(parseCodexDetails(fp, stat, opts));
          return;
        }
        // 从前缀累积中提取 CWD（仅一次正则匹配）
        try {
          if (!cwd) {
            const mTag = (prefixAcc || '').match(/<cwd>\s*([^<]+?)\s*<\/cwd>/i);
            if (mTag && mTag[1]) {
              const cand = tidyPathCandidate(mTag[1]);
              if (isLikelyPath(cand)) cwd = cand;
            }
          }
          if (!cwd) {
            const mLine = (prefixAcc || '').match(/Current\s+working\s+directory:\s*([^\r\n]+)/i);
            if (mLine && mLine[1]) {
              const cand = tidyPathCandidate(mLine[1]);
              if (isLikelyPath(cand)) cwd = cand;
            }
          }
          // 兜底：在已累积的前缀中启发式提取任意绝对路径（Windows 盘符或 /mnt/<drive>），用于匹配项目
          if (!cwd) {
            const reWin = /([a-zA-Z]:\\[^\r\n\t"'<>\{\}|?*]+)/;
            const reMnt = /(\/mnt\/[a-zA-Z]\/[^\s"'<>]+)/;
            const mM = (prefixAcc || '').match(reMnt);
            if (mM && mM[1]) {
              const cand = tidyPathCandidate(mM[1]);
              if (isLikelyPath(cand)) cwd = cand;
            }
            if (!cwd) {
              const mW = (prefixAcc || '').match(reWin);
              if (mW && mW[1]) {
                const cand = tidyPathCandidate(mW[1]);
                if (isLikelyPath(cand)) cwd = cand;
              }
            }
          }
        } catch {}
        if (cwd) dirKey = dirKeyFromCwd(cwd); else dirKey = dirKeyOf(fp);
        if (runtimeShell === 'unknown') runtimeShell = detectRuntimeShell(fp);
        const finalResumeId = resumeId || id;
        preview ||= fallbackPreview.slice(0, HISTORY_PREVIEW_SEARCH_MAX_CHARS) || undefined;
        // 在生成标题前复制短预览，避免 V8 的字符串切片让整条长消息常驻索引。
        if (preview) preview = structuredClone(preview);
        resolve({ providerId: "codex", id, title: resolveCodexDetailsTitle(), date, filePath: fp, messages, skippedLines: skipped, rawDate, cwd, dirKey, preview, resumeMode, resumeId: finalResumeId, runtimeShell, codexRelationship, codexInput: needsInput ? codexInput : undefined, codexResumedAt: resumedAt, codexHistoryDependencies: historyStream.codexHistoryDependencies });
      });
      rs.on('error', (error) => {
        if (error instanceof CodexHistoryReadLimitError) {
          oversizedCodexReads.set(failureKey, { error, dependencies: historyStream.codexHistoryDependencies });
          if (oversizedCodexReads.size > 64) oversizedCodexReads.delete(oversizedCodexReads.keys().next().value!);
        }
        reject(error);
      });
    } catch (error) {
      historyStream.destroy();
      reject(error);
    }
  });
}

// 全局索引状态在文件头部初始化

/** 统一列表与增量通知里的引擎和运行环境。 */
function normalizeIndexedSummary(summary: IndexSummary): IndexSummary {
  const providerId = typeof summary.providerId === "string" ? summary.providerId : "codex";
  const runtimeShell = summary.runtimeShell && summary.runtimeShell !== "unknown" ? summary.runtimeShell : detectRuntimeShell(summary.filePath);
  return { ...summary, providerId, runtimeShell };
}

/** 返回可见的历史摘要，清理入口可以同时读取只含启动上下文的 Gemini 会话。 */
export function getIndexedSummaries(includeGeminiContextOnly = false): IndexSummary[] {
  const ix: PersistIndex = g.__indexer.index || { version: VERSION, files: {}, savedAt: 0 };
  const cached = g.__indexer.indexedSummaryCache as IndexedSummaryCache | undefined;
  if (!includeGeminiContextOnly && cached?.index === ix) return cached.summaries;

  const visible: IndexSummary[] = [];
  for (const key in ix.files) {
    const { summary } = ix.files[key];
    // 冷启动期间旧索引尚未重扫，不能把此前仅按路径猜出的代理交给删除计划。
    if (summary.providerId === "gemini" && geminiAgentParent(summary.filePath) && !summary.codexRelationship?.nativeParentId) continue;
    if (includeGeminiContextOnly || !summary?.geminiContextOnly)
      visible.push(normalizeIndexedSummary(summary));
  }
  const summaries = linkAgentSessions(selectCurrentHistorySummaries(visible));
  if (!includeGeminiContextOnly) g.__indexer.indexedSummaryCache = { index: ix, summaries } as IndexedSummaryCache;
  return summaries;
}

/** 主窗口和会话所在的独立窗口都要区分标题更新与新消息。 */
function notifyIndexedSession(item: HistorySummary, titleOnly = false): void {
  sessionEvents.indexed?.(item, titleOnly);
  safeWindowSend(getIndexerWindow(), "history:index:update", { item, titleOnly }, { tag: "indexer", suppressMs: 1000 });
}

/** 将标签发现的新标题同步到原会话，不改预览、排序时间或正文版本。 */
export function updateIndexedAgentTitle(source: HistorySummary, agentTitle: string): void {
  const ix: PersistIndex | undefined = g.__indexer?.index;
  const entry = ix?.files[canonicalKey(source.filePath)];
  if (!ix || !entry || entry.summary.agentTitle === agentTitle) return;
  const current = entry.summary;
  if (current.providerId !== source.providerId || current.id !== source.id || current.resumeId !== source.resumeId
    || current.date !== source.date || current.agentTitle !== source.agentTitle) return;
  if (source.providerId === "codex" && getCurrentIndexedCodexSummary(ix, source.id)?.filePath !== source.filePath) return;
  entry.summary = { ...current, agentTitle };
  ix.savedAt = Date.now();
  saveIndex(ix, false);
  notifyIndexedSession({ ...source, agentTitle }, true);
}

/** 复用摘要已发现的文件版本，避免正文请求在主进程重新读取文件。 */
export function getIndexedHistoryBodyRevision(filePath: string): string | undefined {
  const signature: FileSig | undefined = g.__indexer?.index?.files[canonicalKey(filePath)]?.sig;
  return signature && `${signature.mtimeMs}:${signature.size}:${signature.auxMtimeMs || 0}:${signature.auxSize || 0}`;
}

/** 回退列表只复用同一物理文件和版本的完整摘要，不跨 Codex 回退版本借标题。 */
export function getIndexedDisplaySummary(item: Pick<HistorySummary, "providerId" | "filePath" | "id" | "date" | "resumeId">): IndexSummary | undefined {
  const index: PersistIndex | undefined = g.__indexer?.index;
  const summary = index?.files[canonicalKey(item.filePath)]?.summary;
  if (!summary || summary.providerId !== item.providerId || summary.id !== item.id || summary.date !== item.date) return;
  if (item.providerId === "codex" && summary.preview) return summary;
  return summary.agentTitle && summary.resumeId === item.resumeId ? summary : undefined;
}

/**
 * 从内存索引生成 Codex 会话关系快照，避免打开删除确认时重新遍历全部 JSONL 文件。
 */
export function getIndexedCodexSessionRecords(): CodexSessionRecord[] {
  const ix: PersistIndex = g.__indexer.index || { version: VERSION, files: {}, savedAt: 0 };
  const records: CodexSessionRecord[] = [];
  for (const entry of Object.values(ix.files)) {
    const summary = entry?.summary as IndexSummary | undefined;
    const providerId = summary?.providerId || "codex";
    const id = String(summary?.id || "").trim().toLowerCase();
    const filePath = String(summary?.filePath || "").trim();
    const relationship = summary?.codexRelationship;
    if (providerId !== "codex" || !id || !filePath || !relationship || relationship.kind === "unknown") continue;
    records.push({
      id,
      filePath,
      mtimeMs: Number(entry.sig?.mtimeMs || 0),
      size: Number(entry.sig?.size || 0),
      relationship,
    });
  }
  return records;
}

/** 非 Codex 会话没有多版本合并语义，重名时只能单独删除选中的文件。 */
export function getIndexedRelationRecords(filePath: string): CodexSessionRecord[] {
  const files: PersistIndex["files"] = g.__indexer.index?.files || {};
  const provider = files[canonicalKey(filePath)]?.summary.providerId;
  if (!provider || provider === "codex") return getIndexedCodexSessionRecords();
  const sessions = getIndexedSummaries(true).filter((item) => item.providerId === provider);
  const seen = new Set<string>();
  const duplicate = new Set<string>();
  for (const { id } of sessions) {
    if (seen.has(id)) duplicate.add(id);
    seen.add(id);
  }
  const records: CodexSessionRecord[] = [];
  for (const session of sessions) {
    const { id, codexRelationship: relation } = session;
    const sig = files[canonicalKey(session.filePath)]?.sig;
    if (!id || !sig || !relation || (duplicate.has(id) && canonicalKey(session.filePath) !== canonicalKey(filePath))) continue;
    const parent = relation.parentThreadId;
    records.push({
      id, filePath: session.filePath, mtimeMs: sig.mtimeMs, size: sig.size,
      relationship: { ...relation, parentThreadId: parent && !duplicate.has(parent) && !duplicate.has(id) ? parent : undefined },
      providerId: provider, auxiliaryVersion: relationVersion(sig),
    });
  }
  return records;
}

/** 只展开本次计划涉及的 Antigravity 目录，避免日常索引扫描全部附件。 */
export async function buildIndexedRelationDeletePlan(filePath: string, records: CodexSessionRecord[], titles: Map<string, string>) {
  const plan = buildCodexRelationDeletePlan(filePath, records, titles);
  if (plan.version && plan.items[0]?.providerId === "antigravity") {
    for (const item of plan.items) {
      const version = await antigravityDeleteVersion(resolveAntigravityAnchor(item.filePath)!);
      item.auxiliaryVersion += ":" + version;
    }
    plan.version = sha256Hex(JSON.stringify([plan.version, plan.items.map((item) => item.auxiliaryVersion)]));
  }
  return plan;
}

/** 清理前再查原生目录。没有明确父编号、来源不可读或父文件尚未入索引时均保留。 */
export async function collectIndexedOrphanedAgents(): Promise<CodexSessionRecord[]> {
  const orphans: CodexSessionRecord[] = [];
  const files: PersistIndex["files"] = g.__indexer.index?.files || {};
  const known = new Map<string, Set<string>>();
  /** 只对确实有未挂接代理的来源列目录，兼顾父会话也是子代理的情况。 */
  const parentFiles = async (provider: ProviderId, file: string): Promise<Set<string>> => {
    const dir = path.dirname(file);
    const root = provider === "antigravity" ? resolveAntigravityAnchor(file)!.dataDir
      : provider === "gemini" ? path.dirname(dir) : path.dirname(path.dirname(dir));
    const key = provider + ":" + root;
    const cached = known.get(key);
    if (cached) return cached;
    const names = new Set<string>();
    const entries = await fsp.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      const name = entry.name.toLowerCase();
      if (provider === "claude") {
        if (/\.(?:jsonl|ndjson)$/.test(name)) names.add(name.split(".")[0]);
      } else if (provider === "antigravity") {
        if (name !== "brain" && name !== "conversations") continue;
        for (const child of await fsp.readdir(path.join(root, entry.name)))
          names.add(child.toLowerCase().replace(/\.(db|pb)$/, ""));
      } else if (entry.isDirectory()) {
        for (const child of await fsp.readdir(path.join(root, entry.name)))
          names.add(child.toLowerCase().replace(/\.jsonl$/, ""));
      } else if (provider === "gemini" && /\.jsonl?$/.test(name)) {
        // 文件名只有父编号前八位；疑似匹配也排除，不能凭短编号确认孤立。
        names.add(name.replace(/\.jsonl?$/, "").split("-").at(-1)!);
      }
    }
    known.set(key, names);
    return names;
  };
  for (const { id, providerId, filePath, codexRelationship: relation } of getIndexedSummaries(true)) {
    const parent = relation?.nativeParentId;
    if (providerId === "codex" || relation?.kind !== "subagent" || relation.parentThreadId || !parent || !/^[a-z0-9_-]+$/i.test(parent)) continue;
    try {
      const names = await parentFiles(providerId, filePath);
      if (names.has(parent.toLowerCase()) || (providerId === "gemini" && names.has(parent.slice(0, 8).toLowerCase()))) continue;
      const current = await observeHistoryFile(providerId, filePath);
      if (!current || !isSameFileSignature(files[canonicalKey(filePath)]?.sig, current.signature)) continue;
      if (providerId === "gemini" && !(await parseGeminiSessionFile(filePath, current.stat, { summaryOnly: true })).codexRelationship) continue;
      const auxiliaryVersion = providerId === "antigravity" ? await antigravityDeleteVersion(resolveAntigravityAnchor(filePath)!) : undefined;
      orphans.push({ id, filePath, auxiliaryVersion, size: current.signature.size, mtimeMs: current.signature.mtimeMs,
        relationship: { ...relation, parentThreadId: parent } });
    } catch { /* 读取失败不能当成父会话消失。 */ }
  }
  return orphans;
}

/** 关联计划额外绑定日志和代理目录，正文时间不能代表这些来源。 */
function relationVersion(sig: FileSig): string {
  return `${sig.auxMtimeMs || 0}:${sig.auxSize || 0}:${JSON.stringify(sig.grokChildren || [])}`;
}

/** 删除前同时复核 Grok 更新日志和 Antigravity 数据库的未合并写入。 */
export async function verifyIndexedRelationFiles(plan: CodexRelationDeletePlan, items: CodexRelationPlanItem[]): Promise<boolean> {
  if (!items[0]?.auxiliaryVersion) return isCodexRelationIndexReady() && (await verifyCodexRelationPlanFiles(plan, items)).ok;
  const checks = await Promise.all(items.map(async (item) => {
    const provider = item.providerId as ProviderId;
    const current = await observeHistoryFile(provider, item.filePath);
    if (!current || current.signature.size !== item.size || current.signature.mtimeMs !== item.mtimeMs) return false;
    if (provider === "gemini" && geminiAgentParent(item.filePath)) {
      const parsed = await parseGeminiSessionFile(item.filePath, current.stat, { summaryOnly: true });
      if (!parsed.codexRelationship || parsed.codexRelationship.nativeParentId !== item.relationship.nativeParentId) return false;
    }
    let version = relationVersion(current.signature);
    if (provider === "antigravity")
      version += ":" + await antigravityDeleteVersion(resolveAntigravityAnchor(item.filePath)!);
    return item.auxiliaryVersion === version;
  }));
  return checks.every(Boolean);
}

export function getIndexedDetails(filePath: string): Details | null {
  const cached = getCachedDetails(filePath);
  if (cached) return cached;
  const det: PersistDetails = g.__indexer.details || { version: VERSION, files: {}, savedAt: 0 };
  const k = canonicalKey(filePath);
  const v = det.files[k]?.details;
  if (!v || !Array.isArray(v.messages) || v.messages.length === 0) return null;
  if (v.providerId === "codex" && !areCodexHistoryDependenciesCurrent(v.codexHistoryDependencies)) return null;
  const shell = v.runtimeShell && v.runtimeShell !== 'unknown' ? v.runtimeShell : detectRuntimeShell(filePath);
  const providerId: ProviderId = (v && typeof (v as any).providerId === "string") ? ((v as any).providerId as ProviderId) : "codex";
  const fp = (v && typeof (v as any).filePath === "string" && String((v as any).filePath).trim()) ? String((v as any).filePath) : filePath;
  return { ...v, providerId, filePath: fp, runtimeShell: shell };
}

/**
 * 创建空的 Provider 根目录映射。
 */
function createEmptyProviderRoots(): Record<ProviderId, string[]> {
  return { codex: [], claude: [], gemini: [], antigravity: [], grok: [] };
}

/**
 * 复制全局状态中的 Provider 根目录映射，避免异步发现结果互相覆盖。
 */
function copyProviderRoots(raw: any): Record<ProviderId, string[]> {
  const roots = createEmptyProviderRoots();
  for (const providerId of Object.keys(roots) as ProviderId[])
    roots[providerId] = Array.isArray(raw?.[providerId]) ? raw[providerId].slice() : [];
  return roots;
}

/**
 * 清理设置为不读取时遗留的 Claude 子代理与空壳历史项。
 */
function purgeIgnoredClaudeHistory(isCurrent: () => boolean): void {
  if (getClaudeCodeReadAgentHistorySetting() || !isCurrent()) return;
  try {
    const ix: PersistIndex = g.__indexer.index;
    const det: PersistDetails = g.__indexer.details;
    let removed = 0;
    for (const [key, entry] of Object.entries(ix.files || {})) {
      if (!isCurrent()) return;
      const summary: any = (entry as any)?.summary;
      if (String(summary?.providerId || "").toLowerCase() !== "claude") continue;
      const filePath = String(summary?.filePath || "");
      const preview = typeof summary?.preview === "string" ? summary.preview.trim() : "";
      const title = typeof summary?.title === "string" ? summary.title : "";
      const base = filePath ? path.basename(filePath) : "";
      const assistantOnly = !preview && !!base && (!title || title === base);
      if (claudeAgentParent(filePath) || (!isClaudeAgentHistoryFilePath(filePath) && !assistantOnly)) continue;
      writeIndexedFile(ix, key);
      delete det.files[key];
      removed++;
    }
    if (removed <= 0 || !isCurrent()) return;
    ix.savedAt = Date.now();
    det.savedAt = Date.now();
    saveIndex(ix);
    saveDetails(det);
    idxLog(`[purge] removed=${removed} (claude agent/assistant-only) because readAgentHistory=false`);
  } catch {}
}

/**
 * 从项目缓存构建 Gemini projectHash 到工作目录的映射。
 */
async function loadGeminiHashToCwd(): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  try {
    const projectsPath = path.join(getUserDataDir(), "projects.json");
    const rawText = (await fsp.readFile(projectsPath, "utf8").catch(() => "")).replace(/^\uFEFF/, "");
    const items: any[] = rawText ? JSON.parse(rawText) : [];
    /** 将一个项目路径登记为 Gemini 可识别的 hash 候选。 */
    const register = (value?: unknown, kind?: "win" | "wsl"): void => {
      if (typeof value !== "string") return;
      const candidate = tidyPathCandidate(value);
      if (!candidate) return;
      for (const hash of deriveGeminiProjectHashCandidatesFromPath(candidate))
        if (hash && !result.has(hash)) result.set(hash, candidate);
      if (kind !== "wsl") return;
      const match = candidate.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
      if (!match) return;
      const windowsPath = `${match[1].toUpperCase()}:\\${match[2].replace(/\//g, "\\")}`;
      for (const hash of deriveGeminiProjectHashCandidatesFromPath(windowsPath))
        if (hash && !result.has(hash)) result.set(hash, windowsPath);
    };
    for (const item of Array.isArray(items) ? items : []) {
      register(item?.wslPath, "wsl");
      register(item?.winPath, "win");
    }
  } catch {}
  return result;
}

/**
 * 启动单个 Provider 的免存在性探测任务，避免 UNC stat 阻塞候选发布。
 */
function getHistoryRootDiscoveryTask(
  providerId: ProviderId, onWslFailure?: WslProbeFailure, wsl: boolean | string = shouldDiscoverWslRoots(settings.getSettings()),
  isActive?: () => boolean,
): Promise<SessionsRootCandidate[]> {
  if (providerId === "codex")
    return getSessionsRootCandidatesFastAsync(false, onWslFailure, wsl, isActive);
  if (providerId === "claude") return getClaudeRootCandidatesFastAsync(false, onWslFailure, wsl, isActive);
  if (providerId === "gemini") return getGeminiRootCandidatesFastAsync(false, onWslFailure, wsl, isActive);
  if (providerId === "antigravity") return getAntigravityHistoryRootCandidatesAsync(false, onWslFailure, wsl, isActive);
  return getGrokRootCandidatesFastAsync(false, onWslFailure, wsl, isActive);
}

/** 刷新本次启动的发行版，内置终端仍在运行时允许周期校对。 */
export function refreshStartedWslHistory(distro: string, isActive: () => boolean): Promise<void> {
  if (!isActive()) return Promise.resolve();
  const key = distro.toLowerCase();
  const existing = wslHistoryDiscovery.get(key);
  if (existing) return existing;
  const operation = (async () => {
    const { requestHistoryFastRefresh } = await import("./historyReconciler");
    if (!isActive()) return;
    const providers: ProviderId[] = ["codex", "claude", "gemini", "antigravity", "grok"];
    await Promise.allSettled(providers.map(async (providerId) => {
      for (const root of await getHistoryRootDiscoveryTask(providerId, undefined, distro, isActive)) {
        if (!isActive()) return;
        if (root.source !== "wsl") continue;
        activeWslHistoryRoots.set(root.path, { providerId, distro: key, isActive });
        bodyIndexChanged?.();
        requestHistoryFastRefresh({ providerId, sweepRoot: root.path, reason: "wsl-session-started" });
      }
    }));
  })().finally(() => wslHistoryDiscovery.delete(key));
  wslHistoryDiscovery.set(key, operation);
  return operation;
}

/**
 * 立即返回本机 Provider 根候选，避免 WSL 根探测阻塞本地历史刷新。
 */
function getImmediateLocalHistoryRootCandidates(providerId: ProviderId): SessionsRootCandidate[] {
  const paths: string[] = [];
  const add = (value?: string): void => {
    const normalized = String(value || "").trim();
    if (normalized) paths.push(normalized);
  };
  if (providerId === "codex") {
    add(path.join(os.homedir(), ".codex", "sessions"));
  } else if (providerId === "claude") {
    add(process.env.CLAUDE_HOME);
    add(process.env.CLAUDE_CONFIG_DIR);
    add(path.join(os.homedir(), ".claude"));
  } else if (providerId === "gemini") {
    const cliHome = String(process.env.GEMINI_CLI_HOME || "").trim();
    const home = String(process.env.GEMINI_HOME || "").trim();
    if (cliHome) add(path.join(cliHome, "tmp"));
    if (home) add(path.join(home, "tmp"));
    add(path.join(os.homedir(), ".gemini", "tmp"));
  } else if (providerId === "antigravity") {
    for (const root of getAntigravityLocalHistoryRoots()) add(root);
  } else {
    const grokHome = String(process.env.GROK_HOME || "").trim();
    if (grokHome) add(path.join(grokHome, "sessions"));
    add(path.join(os.homedir(), ".grok", "sessions"));
  }
  return Array.from(new Set(paths)).map((rootPath) => ({
    path: rootPath,
    exists: true,
    source: "windows",
    kind: "local",
  }));
}

/**
 * 发布单个 Provider 的候选根，并请求协调器开始受限扫描。
 */
function publishHistoryRootCandidates(
  providerId: ProviderId,
  candidates: readonly SessionsRootCandidate[],
  isCurrent: () => boolean,
): boolean {
  if (!isCurrent()) return false;
  const unique = (values: string[]) => Array.from(new Set(values.filter(Boolean)));
  const allRoots = copyProviderRoots(g.__indexer?.rootsByProvider);
  const existingRoots = copyProviderRoots(g.__indexer?.existingRootsByProvider);
  const missingRoots = copyProviderRoots(g.__indexer?.missingRootsByProvider);
  if (candidates.every((candidate) => (candidate.exists ? existingRoots : missingRoots)[providerId].includes(candidate.path))) return false;
  allRoots[providerId] = unique([...allRoots[providerId], ...candidates.map((candidate) => candidate.path)]);
  existingRoots[providerId] = unique([...existingRoots[providerId], ...candidates.filter((candidate) => candidate.exists).map((candidate) => candidate.path)]);
  missingRoots[providerId] = unique([...missingRoots[providerId], ...candidates.filter((candidate) => !candidate.exists).map((candidate) => candidate.path)]);
  g.__indexer.rootsByProvider = allRoots;
  bodyIndexChanged?.();
  g.__indexer.existingRootsByProvider = existingRoots;
  g.__indexer.missingRootsByProvider = missingRoots;
  if (providerId === "codex") {
    g.__indexer.roots = allRoots.codex.slice();
    g.__indexer.existingRoots = existingRoots.codex.slice();
    g.__indexer.missingRoots = missingRoots.codex.slice();
  }
  perfLogger.log(`[roots] ${providerId}.existing=${JSON.stringify(existingRoots[providerId])} ${providerId}.missing=${JSON.stringify(missingRoots[providerId])}`);
  return true;
}

/**
 * 后台发现各 Provider 根目录；迟到结果只有在启动代次仍有效时才允许发布。
 */
function scheduleHistoryRootDiscovery(
  lifecycleGeneration: number,
  reconcilerGeneration: number,
  reconciler: typeof import("./historyReconciler"),
): void {
  const isCurrent = () => historyIndexerLifecycleGeneration === lifecycleGeneration
    && reconciler.isHistoryReconcilerGenerationCurrent(reconcilerGeneration);
  const seededRoots = new Set<string>();
  /** 在后台批量恢复官方摘要，分片合并以免大量记录占住主线程。 */
  const seedCodexRoots = async (candidates: readonly SessionsRootCandidate[]): Promise<void> => {
    const roots = candidates.map((candidate) => candidate.path).filter((root) => !seededRoots.has(root));
    if (!roots.length) return;
    for (const root of roots) seededRoots.add(root);
    const entries = await loadCodexStateSnapshot(roots);
    const ix: PersistIndex | undefined = g.__indexer?.index;
    if (!isCurrent() || !ix) return;
    let added = 0;
    let updated = 0;
    for (let offset = 0; offset < entries.length; offset += 128) {
      if (!isCurrent()) return;
      for (const entry of entries.slice(offset, offset + 128)) {
        const key = canonicalKey(entry.summary.filePath);
        const previous = ix.files[key];
        if (previous) {
          const sameMtime = previous.sig.mtimeMs === entry.sig.mtimeMs;
          // 已完成的解析优先保留；迟到快照不能覆盖本轮刚更新的文件。
          if (previous.sig.mtimeMs > entry.sig.mtimeMs
            || (sameMtime && previous.sig.size > entry.sig.size)
            || (sameMtime && previous.sig.size === entry.sig.size && previous.summary.codexHistoryResolved)) continue;
        }
        writeIndexedFile(ix, key, { sig: entry.sig, summary: { ...entry.summary, dirKey: entry.summary.dirKey || "", codexHistoryResolved: true } });
        if (previous) updated++;
        else added++;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (!isCurrent() || (!added && !updated)) return;
    ix.savedAt = Date.now();
    saveIndex(ix);
    safeWindowSend(getIndexerWindow(), "history:index:invalidate", { reason: "codex-state-snapshot" }, { tag: "indexer", suppressMs: 1000 });
    perfLogger.log(`[indexer] codexStateSnapshot added=${added} updated=${updated}`);
  };
  /** 本机与已成功发现的目录照常索引，只对失败的引擎退避重试。 */
  const discover = async (providers: readonly ProviderId[], retryMs: number): Promise<void> => {
    if (!isCurrent()) return;
    const failed = (await Promise.all(providers.map(async (providerId) => {
      let probeFailed = false;
      /** 标记覆盖未确认，保留同一批探测已找到的目录。 */
      const reportFailure = (error: unknown) => {
        if (!probeFailed && isCurrent()) idxLog(`[roots] provider=${providerId} discovery failed error=${String(error)}`);
        probeFailed = true;
      };
      try {
        const immediate = getImmediateLocalHistoryRootCandidates(providerId);
        if (publishHistoryRootCandidates(providerId, immediate, isCurrent))
          reconciler.requestHistoryReconcileNow(`roots-discovered:${providerId}`);
        const immediateSeed = providerId === "codex" ? seedCodexRoots(immediate).catch(() => {}) : undefined;
        const candidates = await getHistoryRootDiscoveryTask(providerId, reportFailure);
        if (!isCurrent()) return;
        if (publishHistoryRootCandidates(providerId, candidates, isCurrent))
          reconciler.requestHistoryReconcileNow(`roots-discovered:${providerId}`);
        if (providerId === "codex") await Promise.all([immediateSeed, seedCodexRoots(candidates).catch(() => {})]);
      } catch (error) { reportFailure(error); }
      return probeFailed ? providerId : undefined;
    }))).filter((id): id is ProviderId => id !== undefined);
    if (!isCurrent()) return;
    if (failed.length) {
      historyRootDiscoveryRetryTimer = setTimeout(() => {
        historyRootDiscoveryRetryTimer = undefined;
        void discover(failed, Math.min(30_000, retryMs * 2));
      }, retryMs);
      historyRootDiscoveryRetryTimer.unref();
      return;
    }
    reconciler.markHistoryRootDiscoveryComplete(reconcilerGeneration, () => {
      bodyIndexChanged?.();
      safeWindowSend(getIndexerWindow(), "history:index:invalidate", { reason: "initial-sweep-complete" }, { tag: "indexer", suppressMs: 1000 });
    });
  };
  void discover(["codex", "claude", "gemini", "antigravity", "grok"], 2_000);
}

/**
 * 串行启动历史索引器；初始化仅加载本地缓存，目录发现与解析交给协调器后台执行。
 */
export function startHistoryIndexer(getWindow: () => BrowserWindow | null): Promise<void> {
  const lifecycleGeneration = ++historyIndexerLifecycleGeneration;
  clearTimeout(historyRootDiscoveryRetryTimer);
  historyRootDiscoveryRetryTimer = undefined;
  const pauseTask = import("./historyReconciler")
    .then(async (reconciler) => await reconciler.pauseHistoryReconciler())
    .catch(() => 0);
  const operation = historyIndexerLifecycleQueue.catch(() => undefined).then(async () => {
    await pauseTask;
    if (historyIndexerLifecycleGeneration !== lifecycleGeneration) return;

    const reconciler = await import("./historyReconciler");
    const reconcilerGeneration = await reconciler.beginHistoryReconcilerInitialization();
    const isCurrent = () => historyIndexerLifecycleGeneration === lifecycleGeneration
      && reconciler.isHistoryReconcilerGenerationCurrent(reconcilerGeneration);
    if (!isCurrent()) return;

    resetCodexRelationIndexState();
    setIndexerWindowGetter(getWindow);
    await perfLogger.time("indexer.start", async () => {
      const removedLegacyPersistFiles = purgeLegacyPersistFiles();
      if (idxDbgEnabled()) {
        perfLogger.log(`[indexer] cacheVersion=${VERSION} userData=${JSON.stringify(getUserDataDir())}`);
        if (removedLegacyPersistFiles.length > 0)
          perfLogger.log(`[indexer] purgedLegacyCaches=${JSON.stringify(removedLegacyPersistFiles)}`);
      }

      await ensureHistoryIndexLoaded();
      if (!isCurrent()) return;
      const details = await loadDetails();
      if (!isCurrent()) return;
      g.__indexer.details = details;
      try { getDetailsCache().clear(); } catch {}
      codexProgress.clear();
      historyIndexerStartedAt = Date.now();

      const claudeCodeReadAgentHistory = getClaudeCodeReadAgentHistorySetting();
      g.__indexer.claudeCodeReadAgentHistory = claudeCodeReadAgentHistory;
      purgeIgnoredClaudeHistory(isCurrent);
      if (!isCurrent()) return;

      const geminiHashToCwd = await loadGeminiHashToCwd();
      if (!isCurrent()) return;
      g.__indexer.geminiHashToCwd = geminiHashToCwd;
      g.__indexer.roots = [];
      g.__indexer.existingRoots = [];
      g.__indexer.missingRoots = [];
      g.__indexer.rootsByProvider = createEmptyProviderRoots();
      bodyIndexChanged?.();
      g.__indexer.existingRootsByProvider = createEmptyProviderRoots();
      g.__indexer.missingRootsByProvider = createEmptyProviderRoots();

      setCodexRelationIndexReady(true);
      if (!reconciler.markHistoryReconcilerReady(reconcilerGeneration)) {
        resetCodexRelationIndexState();
        return;
      }
      scheduleHistoryRootDiscovery(lifecycleGeneration, reconcilerGeneration, reconciler);
    });
  });
  historyIndexerLifecycleQueue = operation.catch(() => undefined);
  return operation;
}

export function getLastIndexerRoots(): string[] {
  try { const roots: string[] = (g.__indexer && g.__indexer.roots) ? g.__indexer.roots : []; return Array.isArray(roots) ? roots : []; } catch { return []; }
}

/**
 * 获取索引器最近一次探测到的指定 Provider 根目录（优先返回“存在的 roots”）。
 */
export function getLastIndexerRootsByProvider(providerId: string): string[] {
  try {
    const id = String(providerId || "codex").trim().toLowerCase();
    const map = (g.__indexer && (g.__indexer.existingRootsByProvider || g.__indexer.rootsByProvider)) ? (g.__indexer.existingRootsByProvider || g.__indexer.rootsByProvider) : {};
    const roots = map && Object.prototype.hasOwnProperty.call(map, id) ? (map as any)[id] : [];
    return Array.isArray(roots) ? roots : [];
  } catch {
    return [];
  }
}

/**
 * 批量清理索引与详情缓存，避免关联删除时为每个文件重复安排持久化写入。
 */
export function removeFromIndexMany(filePaths: readonly string[]): number {
  try {
    const ix: PersistIndex = g.__indexer.index || { version: VERSION, files: {}, savedAt: 0 };
    const det: PersistDetails = g.__indexer.details || { version: VERSION, files: {}, savedAt: 0 };
    const keys = new Set((filePaths || []).map((filePath) => canonicalKey(String(filePath || ""))).filter(Boolean));
    let removed = 0;
    const removedSummaries: IndexSummary[] = [];
    for (const k of keys) {
      const existed = !!ix.files[k] || !!det.files[k];
      if (ix.files[k]) removedSummaries.push(ix.files[k].summary);
      try { getDetailsCache().delete(k); } catch {}
      writeIndexedFile(ix, k);
      if (det.files[k]) delete det.files[k];
      if (existed) removed++;
    }
    if (removed > 0) {
      ix.savedAt = Date.now();
      det.savedAt = Date.now();
      saveIndex(ix);
      saveDetails(det);
      refreshAgentProjects(ix, removedSummaries);
    }
    return removed;
  } catch { return 0; }
}

// 供主进程在删除文件后主动清理索引与详情缓存，避免切换项目时已删除项回流
export function removeFromIndex(filePath: string): boolean {
  return removeFromIndexMany([filePath]) > 0;
}

/**
 * 立即废弃当前代次，并在串行队列中完成缓存刷盘和窗口引用清理。
 */
export function stopHistoryIndexer(): Promise<void> {
  const lifecycleGeneration = ++historyIndexerLifecycleGeneration;
  clearTimeout(historyRootDiscoveryRetryTimer);
  historyRootDiscoveryRetryTimer = undefined;
  const pauseTask = import("./historyReconciler")
    .then(async (reconciler) => await reconciler.pauseHistoryReconciler())
    .catch(() => 0);
  const operation = historyIndexerLifecycleQueue.catch(() => undefined).then(async () => {
    await pauseTask;
    if (historyIndexerLifecycleGeneration !== lifecycleGeneration) return;
    try { resetCodexRelationIndexState(); } catch {}
    try { await flushPersistWrites(true); } catch {}
    if (historyIndexerLifecycleGeneration !== lifecycleGeneration) return;
    codexProgress.clear();
    g.__indexer.roots = [];
    g.__indexer.existingRoots = [];
    g.__indexer.missingRoots = [];
    g.__indexer.rootsByProvider = createEmptyProviderRoots();
    g.__indexer.existingRootsByProvider = createEmptyProviderRoots();
    g.__indexer.missingRootsByProvider = createEmptyProviderRoots();
    try { setIndexerWindowGetter(null); } catch {}
  });
  historyIndexerLifecycleQueue = operation.catch(() => undefined);
  return operation;
}
