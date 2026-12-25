// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs, { promises as fsp } from "node:fs";
import type { Stats } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { detectRuntimeShell } from "../../history";
import type { Message, RuntimeShell } from "../../history";
import { dirKeyFromCwd, dirKeyOfFilePath } from "../shared/path";
import { HistoryQuestions } from "../shared/questions";
import { filterHistoryPreviewText } from "../shared/preview";
import type { AntigravityParseOptions, AntigravitySessionDetails } from "./parser";

/**
 * Antigravity 会话锚点：CLI 写 `conversations/<id>.db` 与 `brain/<id>/.system_generated/logs/transcript_full.jsonl`，
 * IDE 只有加密的 `conversations/<id>.pb`（正文不可读，仅能从 `conversation_summaries.db` 索引取摘要）。
 * residual 指正文文件已不在、只剩索引记录和 `brain/<id>` 目录的残留会话，借目录里的 `transcript.jsonl` 定位，便于列出后清理。
 */
export type AntigravityAnchor = {
  kind: "db" | "pb" | "transcript" | "residual";
  /** 含 conversations / brain 的数据目录，例如 `~/.gemini/antigravity-cli`。 */
  dataDir: string;
  conversationId: string;
};

type SummaryRow = {
  title: string;
  preview: string;
  cwd: string;
  lastModifiedMs: number;
  stepCount: number;
};

type TranscriptRecord = {
  parent_conversation_id?: string;
  parent_cascade_id?: string;
  tool_call_id?: string;
  step_index?: number;
  type?: string;
  source?: string;
  content?: string;
  created_at?: string;
  thinking?: string;
  error?: string;
  tool_calls?: unknown;
};

const TRANSCRIPT_FILE_NAME = "transcript_full.jsonl";
const RESIDUAL_FILE_NAME = "transcript.jsonl";

/**
 * 读取 SQLite 构造器；测试可通过 global 注入，生产路径延迟加载 better-sqlite3。
 */
export function getSqliteDatabaseConstructor(): new (filePath: string | Buffer, options?: Record<string, unknown>) => any {
  const injected = (global as any).__antigravityDatabaseCtorForTest;
  if (typeof injected === "function") return injected;
  const mod = require("better-sqlite3");
  return mod.default || mod;
}

/**
 * 将 preview 裁剪为单行短句。
 */
export function clampPreview(text: string, max = 96): string {
  const s = String(text || "").replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * 识别会话锚点文件；不是任何锚点时返回 null。
 */
export function resolveAntigravityAnchor(filePath: string): AntigravityAnchor | null {
  const raw = String(filePath || "").trim();
  if (!raw) return null;
  const base = path.basename(raw).toLowerCase();
  if (base === TRANSCRIPT_FILE_NAME || base === RESIDUAL_FILE_NAME) {
    const logsDir = path.dirname(raw);
    const systemDir = path.dirname(logsDir);
    const conversationDir = path.dirname(systemDir);
    const brainDir = path.dirname(conversationDir);
    if (path.basename(logsDir).toLowerCase() !== "logs"
      || path.basename(systemDir).toLowerCase() !== ".system_generated"
      || path.basename(brainDir).toLowerCase() !== "brain") return null;
    return { kind: base === TRANSCRIPT_FILE_NAME ? "transcript" : "residual", dataDir: path.dirname(brainDir), conversationId: path.basename(conversationDir) };
  }
  const kind = base.endsWith(".db") ? "db" : base.endsWith(".pb") ? "pb" : null;
  if (!kind || path.basename(path.dirname(raw)).toLowerCase() !== "conversations") return null;
  return { kind, dataDir: path.dirname(path.dirname(raw)), conversationId: path.basename(raw).slice(0, -3) };
}

/**
 * IDE 会话另登记在 IDE 自己的侧边栏索引里，CodexFlow 无法删干净，只能在 IDE 中删除。
 */
export function isAntigravityIdeAnchor(anchor: AntigravityAnchor | null): boolean {
  return anchor?.kind === "pb" && path.basename(anchor.dataDir).toLowerCase() !== "antigravity-cli";
}

/**
 * 返回同一数据目录下指定类型锚点的路径。
 */
export function antigravityAnchorPath(anchor: AntigravityAnchor, kind: AntigravityAnchor["kind"]): string {
  if (kind === "transcript" || kind === "residual")
    return path.join(anchor.dataDir, "brain", anchor.conversationId, ".system_generated", "logs", kind === "transcript" ? TRANSCRIPT_FILE_NAME : RESIDUAL_FILE_NAME);
  return path.join(anchor.dataDir, "conversations", `${anchor.conversationId}.${kind}`);
}

/** 判空与整组删除共用范围，包括正文目录、会话库和辅助文件。 */
export function listConversationTargets(anchor: AntigravityAnchor): string[] {
  const conversations = path.join(anchor.dataDir, "conversations", anchor.conversationId);
  return [
    path.join(anchor.dataDir, "brain", anchor.conversationId),
    ...[".db", ".db-wal", ".db-shm", ".db-journal", ".pb"].map((ext) => `${conversations}${ext}`),
  ];
}

/**
 * 判断文件是否存在。
 */
async function fileExists(filePath: string): Promise<boolean> {
  try { return (await fsp.stat(filePath)).isFile(); } catch { return false; }
}

const ANCHOR_PRIORITY: AntigravityAnchor["kind"][] = ["db", "transcript", "pb", "residual"];

/**
 * 同一会话的锚点优先级为 db > transcript > pb > residual；被更高优先级锚点覆盖时不再单独索引，保证列表不重复。
 */
export async function isAntigravityAnchorShadowed(anchor: AntigravityAnchor): Promise<boolean> {
  for (const kind of ANCHOR_PRIORITY.slice(0, ANCHOR_PRIORITY.indexOf(anchor.kind)))
    if (await fileExists(antigravityAnchorPath(anchor, kind))) return true;
  return false;
}

/**
 * 将 `file:///G:/x` 形式的工作区 URI 转为本地路径；无法识别时返回空串。
 */
function workspaceUriToPath(uri: string): string {
  try {
    const url = new URL(uri);
    if (url.protocol !== "file:" || url.host) return "";
    const pathname = decodeURIComponent(url.pathname);
    return /^\/[A-Za-z]:/.test(pathname) ? pathname.slice(1).replace(/\//g, "\\") : pathname;
  } catch {
    return "";
  }
}

/**
 * 解析索引里的时间（`2026-07-09 02:36:39.2286723+00:00`）；Go 零值 `0001-01-01` 视为无效。
 */
function parseSummaryTime(value: unknown): number {
  const normalized = String(value || "").trim().replace(" ", "T").replace(/(\.\d{3})\d+/, "$1");
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** IDE 数据目录没有摘要库时，沿用同级 CLI 摘要库。 */
function getSummaryDatabasePaths(anchor: AntigravityAnchor): Set<string> {
  return new Set([
    path.join(anchor.dataDir, "conversation_summaries.db"),
    path.join(path.dirname(anchor.dataDir), "antigravity-cli", "conversation_summaries.db"),
  ]);
}

/** 磁盘分页每次只读取一次摘要库的活动时间，不打开加密会话正文。 */
export function readAntigravityIndexedDate(filePath: string, cache: Map<string, Map<string, number>>): number {
  const anchor = resolveAntigravityAnchor(filePath);
  if (!anchor) return 0;
  for (const dbPath of getSummaryDatabasePaths(anchor)) {
    let dates = cache.get(dbPath);
    if (!dates) {
      dates = new Map();
      cache.set(dbPath, dates);
      let db: any = null;
      try {
        const Database = getSqliteDatabaseConstructor();
        db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 100 });
        for (const row of db.prepare("SELECT conversation_id, last_modified_time FROM conversation_summaries").iterate())
          if (!dates.has(row.conversation_id)) dates.set(row.conversation_id, parseSummaryTime(row.last_modified_time));
      } catch {
      } finally {
        try { db?.close(); } catch {}
      }
    }
    const date = dates.get(anchor.conversationId);
    if (date !== undefined) return date;
  }
  return 0;
}

/** 只读查询 agy 自身维护的会话摘要。 */
export function readAntigravityIndexedSummary(anchor: AntigravityAnchor): SummaryRow | null {
  const Database = getSqliteDatabaseConstructor();
  for (const dbPath of getSummaryDatabasePaths(anchor)) {
    let db: any = null;
    try {
      db = new Database(dbPath, { readonly: true, fileMustExist: true });
      try { db.pragma("busy_timeout = 1000"); } catch {}
      const row = db.prepare("select title, preview, workspace_uris, last_modified_time, step_count from conversation_summaries where conversation_id = ?").get(anchor.conversationId) as any;
      if (!row) continue;
      let cwd = "";
      try {
        const uris = JSON.parse(String(row.workspace_uris || "[]"));
        if (Array.isArray(uris) && typeof uris[0] === "string") cwd = workspaceUriToPath(uris[0]);
      } catch {}
      return {
        title: String(row.title || "").trim(),
        preview: String(row.preview || "").trim(),
        cwd,
        lastModifiedMs: parseSummaryTime(row.last_modified_time),
        stepCount: Number(row.step_count || 0),
      };
    } catch {
    } finally {
      try { db?.close(); } catch {}
    }
  }
  return null;
}

/**
 * agy 把用户输入包在 `<USER_REQUEST>` 中并追加自己的上下文标签，只保留用户实际输入的部分。
 */
export function extractUserRequest(content: string): string {
  const match = String(content || "").match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  const inner = match ? match[1].trim() : "";
  return inner || String(content || "").trim();
}

/**
 * 将一条 transcript 记录转换为 CodexFlow 历史消息。
 */
function convertRecordToMessages(record: TranscriptRecord, questions: HistoryQuestions): Message[] {
  const type = String(record.type || "").toUpperCase();
  const timestamp = typeof record.created_at === "string" ? record.created_at : undefined;
  const content = typeof record.content === "string" ? record.content : "";
  const tag = `antigravity.${type.toLowerCase() || "unknown"}`;
  /** 构造单条消息，统一附带时间戳。 */
  const message = (role: string, items: Message["content"]): Message => ({ role, content: items, timestamp });

  if (type === "USER_INPUT") {
    const text = extractUserRequest(content);
    return text ? [message("user", [{ type: "input_text", text, tags: [tag] }])] : [];
  }
  if (type === "CONVERSATION_HISTORY") return [];
  if (type === "PLANNER_RESPONSE") {
    const items: Message["content"] = [];
    if (record.thinking) items.push({ type: "reasoning", text: String(record.thinking), tags: [tag] });
    if (content) items.push({ type: "output_text", text: content, tags: [tag] });
    const prompts: Message[] = [];
    const calls = Array.isArray(record.tool_calls) ? record.tool_calls.filter((call) => {
      const tool = call?.function ?? call;
      const question = questions.ask(call?.id, tool?.name, tool?.arguments ?? tool?.args);
      if (question) prompts.push({ ...question, timestamp });
      return !question;
    }) : record.tool_calls;
    if (Array.isArray(calls) ? calls.length : calls) items.push({ type: "tool_call", text: JSON.stringify(calls, null, 2), tags: [tag] });
    return items.length > 0 ? [message("assistant", items), ...prompts] : prompts;
  }
  const answer = questions.answer(record.tool_call_id, content, type === "ERROR_MESSAGE");
  if (answer) return [{ ...answer, timestamp }];
  if (type === "ERROR_MESSAGE")
    return [message("tool", [{ type: "tool_result", text: String(record.error || content || type), tags: [tag] }])];
  if (type === "CHECKPOINT") return [message("state", [{ type: "state", text: content || type, tags: [tag] }])];
  if (String(record.source || "").toUpperCase() === "MODEL") {
    return [
      message("assistant", [{ type: "tool_call", text: type, tags: [tag] }]),
      message("tool", [{ type: "tool_result", text: content || type, tags: [tag] }]),
    ];
  }
  // 未识别的步骤保留原始记录，避免静默丢弃将来新增的类型。
  return [message("meta", [{ type: "meta", text: content || JSON.stringify(record, null, 2), tags: [tag] }])];
}

/**
 * 逐行读取 transcript；同一 step 被重写时以最后一条为准，容忍尾部未写完的行。
 * summaryOnly 时读到首条用户输入即停止，避免索引阶段读完整个大文件。
 */
async function readTranscriptRecords(filePath: string, summaryOnly: boolean): Promise<{ records: TranscriptRecord[]; skippedLines: number }> {
  const steps = new Map<number, TranscriptRecord>();
  let skippedLines = 0;
  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let record: TranscriptRecord;
      try { record = JSON.parse(line); } catch { skippedLines += 1; continue; }
      const index = Number(record?.step_index);
      steps.set(Number.isFinite(index) ? index : -1 - steps.size, record);
      if (summaryOnly && String(record.type || "").toUpperCase() === "USER_INPUT") break;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  return { records: Array.from(steps.entries()).sort((a, b) => a[0] - b[0]).map(([, record]) => record), skippedLines };
}

/**
 * 解析 transcript、加密 pb 与残留锚点；被更高优先级锚点覆盖、或 pb/残留不在 agy 索引里时标记 shadowed，由调用方跳过。
 * 空会话与残留会话照常列出（无预览），交给“清理空会话”或手动删除处理。
 */
export async function parseAntigravityAnchorFile(
  anchor: AntigravityAnchor,
  filePath: string,
  stat: Stats,
  opts?: AntigravityParseOptions,
): Promise<AntigravitySessionDetails> {
  const summaryOnly = !!opts?.summaryOnly;
  const conversationId = anchor.conversationId;
  const shadowedByAnchor = await isAntigravityAnchorShadowed(anchor);
  const summary = shadowedByAnchor ? null : readAntigravityIndexedSummary(anchor);
  const messages: Message[] = [];
  let skippedLines = 0;
  let preview = "";
  let nativeParentId: string | undefined;

  if (!shadowedByAnchor && anchor.kind === "transcript") {
    try {
      const result = await readTranscriptRecords(filePath, summaryOnly);
      skippedLines = result.skippedLines;
      const questions = new HistoryQuestions();
      for (const record of result.records) {
        const parent = record.parent_conversation_id || record.parent_cascade_id;
        if (typeof parent === "string" && parent.trim()) nativeParentId ??= parent.trim();
        const converted = convertRecordToMessages(record, questions);
        if (!summaryOnly) messages.push(...converted);
        for (const msg of converted) {
          if (preview || msg.role !== "user") continue;
          preview = clampPreview(filterHistoryPreviewText(msg.content.map((item) => item.text).join("\n")));
        }
      }
    } catch {
      skippedLines += 1;
    }
  }

  const indexed = anchor.kind === "pb" || anchor.kind === "residual";
  if (!summaryOnly && indexed && summary) {
    const lines = [
      `conversation_id: ${conversationId}`,
      summary.title && `title: ${summary.title}`,
      summary.preview && `preview: ${summary.preview}`,
      anchor.kind === "residual" ? "note: only the index record remains; the conversation content is no longer on disk" : "",
    ].filter(Boolean).join("\n");
    messages.push({ role: "meta", content: [{ type: "session_meta", text: lines, tags: ["antigravity.session_meta", "antigravity.index_only"] }] });
  }

  // 只有真实存在的内容才作为预览；空会话与残留会话保持无预览，便于“清理空会话”识别。
  if (!preview && anchor.kind === "pb" && summary && summary.stepCount > 0)
    preview = clampPreview(filterHistoryPreviewText(summary.preview));
  const cwd = summary?.cwd || undefined;
  let runtimeShell: RuntimeShell = detectRuntimeShell(filePath);
  if (runtimeShell === "unknown" && cwd) runtimeShell = detectRuntimeShell(cwd);
  const mtime = Number(opts?.effectiveMtimeMs || stat?.mtimeMs || 0);
  return {
    providerId: "antigravity",
    id: `antigravity:${conversationId}`,
    codexRelationship: nativeParentId ? { kind: "subagent", nativeParentId } : undefined,
    title: summary?.title || preview || clampPreview(summary?.preview || "") || conversationId,
    date: summary?.lastModifiedMs || mtime,
    filePath,
    messages,
    skippedLines,
    cwd,
    dirKey: cwd ? dirKeyFromCwd(cwd) : dirKeyOfFilePath(filePath),
    preview: preview || undefined,
    resumeId: conversationId,
    runtimeShell,
    // 不在 agy 索引里的 pb 与 brain 目录不是 agy 认识的会话（可能属于子代理），不列出也不清理。
    shadowed: shadowedByAnchor || (indexed && !summary),
  };
}
