// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fs } from "node:fs";
import path from "node:path";
import type { HistorySummary } from "../history";
import { historyCustomTitleKey, historySessionLabel } from "./shared/sessionLabel";

export type AgentTitleRequest = { providerId: string; sessionId: string };
export type AgentSessionTitle = AgentTitleRequest & { title: string; historyId?: string };

const MAX_BYTES = 8 * 1024 * 1024;
type TitleFileCache = {
  signature: string;
  identity: string;
  size: number;
  offset: number;
  boundary: boolean;
  checkpoint: Buffer;
  titles: Map<string, string>;
};
const cache = new Map<string, TitleFileCache>();
const pendingReads = new Map<string, Promise<Map<string, string>>>();
const summaryLookups = new WeakMap<readonly HistorySummary[], Map<string, HistorySummary>>();

/** 只接受短文本标题，去掉终端控制字符及换行。 */
function cleanTitle(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 160)
    : "";
}

/** 从明确的元信息记录提取标题，不把用户消息、工具标题或压缩摘要当作会话名。 */
function collectTitle(titles: Map<string, string>, providerId: string, record: any): void {
  if (!record || typeof record !== "object") return;
  if (providerId === "codex" && typeof record.id === "string" && typeof record.thread_name === "string") {
    titles.delete(record.id);
    titles.set(record.id, cleanTitle(record.thread_name));
  } else if (providerId === "claude") {
    if (record.type === "custom-title") titles.set("custom", cleanTitle(record.customTitle));
    if (record.type === "ai-title") titles.set("auto", cleanTitle(record.aiTitle));
  } else if (providerId === "gemini") {
    const metadata = record.$set || record;
    if (!record.type && typeof metadata.summary === "string") titles.set("auto", cleanTitle(metadata.summary));
  } else if (providerId === "grok") {
    titles.set("auto", cleanTitle(record.generated_title) || cleanTitle(record.session_summary));
  }
}

/** 合并多个窗口对同一标题文件的在途读取。 */
async function readTitleFile(filePath: string, providerId: string): Promise<Map<string, string>> {
  const key = `${providerId}:${filePath}`;
  const pending = pendingReads.get(key);
  if (pending) return pending;
  const request = readChangedTitleFile(filePath, providerId, key);
  pendingReads.set(key, request);
  try { return await request; }
  finally { pendingReads.delete(key); }
}

/** 未变文件只检查状态；JSONL 校验旧尾部后只读取新增部分，截断或替换则重新读取。 */
async function readChangedTitleFile(filePath: string, providerId: string, key: string): Promise<Map<string, string>> {
  const observed = await fs.stat(filePath);
  const previous = cache.get(key);
  if (previous?.signature === `${observed.size}:${observed.mtimeMs}:${observed.ctimeMs}`) return previous.titles;
  const file = await fs.open(filePath, "r");
  try {
    const stat = await file.stat();
    const signature = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`;
    const jsonl = /\.(jsonl|ndjson)$/i.test(filePath);
    if (!jsonl && stat.size > MAX_BYTES) return new Map();
    let append = jsonl && !!previous && previous.identity === identity && stat.size > previous.size;
    if (append && previous) {
      const checkpoint = Buffer.alloc(previous.checkpoint.length);
      await file.read(checkpoint, 0, checkpoint.length, previous.size - checkpoint.length);
      append = checkpoint.equals(previous.checkpoint);
    }
    // shortcut: 首次读取或新增数据超过 8 MiB 时只检查末尾；范围外标题保持原名，需支持时再扩展扫描。
    const start = jsonl ? Math.max(append ? previous!.offset : 0, stat.size - MAX_BYTES) : 0;
    const boundary = start === 0 || (append && start === previous!.offset && previous!.boundary);
    const buffer = Buffer.alloc(stat.size - start);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    if (bytesRead !== buffer.length) return new Map();
    let text = buffer.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/, "");
    if (!boundary) text = text.includes("\n") ? text.slice(text.indexOf("\n") + 1) : "";
    const titles = new Map<string, string>(append ? previous!.titles : []);
    if (jsonl) {
      for (const line of text.split(/\r?\n/)) {
        if (!/"(?:thread_name|customTitle|aiTitle|summary)"\s*:/.test(line)) continue;
        try { collectTitle(titles, providerId, JSON.parse(line)); } catch { /* 忽略未写完的一行。 */ }
      }
    } else {
      collectTitle(titles, providerId, JSON.parse(text));
    }
    const after = await file.stat();
    // 允许读取期间继续追加，下次从本次快照末尾补读；重写中的 JSON 不缓存。
    if (after.size < stat.size || (after.mtimeMs !== stat.mtimeMs && (!jsonl || after.size === stat.size))) return new Map();
    const newline = buffer.lastIndexOf(10);
    const offset = newline >= 0 ? start + newline + 1 : boundary ? start : stat.size;
    const checkpoint = Buffer.alloc(Math.min(64, stat.size));
    await file.read(checkpoint, 0, checkpoint.length, stat.size - checkpoint.length);
    cache.delete(key);
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    while (titles.size > 50_000) titles.delete(titles.keys().next().value!);
    cache.set(key, { signature, identity, size: stat.size, offset, boundary: newline >= 0 || boundary, checkpoint, titles });
    return titles;
  } finally {
    await file.close();
  }
}

/** 同一索引快照只建立一次编号映射，后续查询不再遍历全部历史。 */
function getSummaryLookup(summaries: readonly HistorySummary[]): Map<string, HistorySummary> {
  const cached = summaryLookups.get(summaries);
  if (cached) return cached;
  const lookup = new Map<string, HistorySummary>();
  for (const summary of summaries) {
    const key = historyCustomTitleKey({ providerId: summary.providerId, id: summary.resumeId || summary.id });
    if (!lookup.has(key)) lookup.set(key, summary);
  }
  summaryLookups.set(summaries, lookup);
  return lookup;
}

/** 复用同批文件读取，只解析引擎明确写出的标题。 */
async function readIndexedTitle(summary: HistorySummary, reads: Map<string, Promise<Map<string, string>>>): Promise<string | undefined> {
  const { providerId } = summary;
  // Antigravity 只同步历史别名，不将数据库或加密记录当作标题文件。
  if (providerId === "antigravity") return;
  let filePath = summary.filePath;
  if (providerId === "codex") {
    const home = filePath.replace(/\\/g, "/").match(/^(.*)\/(?:sessions|archived_sessions)\/.+$/)?.[1];
    if (!home) return;
    filePath = path.join(home, "session_index.jsonl");
  }
  const fileKey = `${providerId}:${filePath}`;
  let read = reads.get(fileKey);
  if (!read) {
    read = readTitleFile(filePath, providerId);
    reads.set(fileKey, read);
  }
  const titles = await read;
  return providerId === "codex" ? titles.get(summary.resumeId || summary.id) : titles.get("custom") || titles.get("auto");
}

/** 按已索引会话的精确编号读取标题，不接受渲染进程提供文件路径。 */
export async function readAgentSessionTitles(
  requests: unknown, summaries: readonly HistorySummary[],
  onTitle?: (summary: HistorySummary, title: string) => void,
  customTitles?: ReadonlyMap<string, string>,
): Promise<AgentSessionTitle[]> {
  if (!Array.isArray(requests) || requests.length > 64) throw new Error("Invalid title requests");
  const wanted = new Map<string, AgentTitleRequest>();
  for (const item of requests) {
    if (!item || !["codex", "claude", "gemini", "grok", "antigravity"].includes(item.providerId)
      || typeof item.sessionId !== "string" || !item.sessionId.trim() || item.sessionId.length > 256)
      throw new Error("Invalid title request");
    wanted.set(`${item.providerId}:${item.sessionId}`, item);
  }
  const result: AgentSessionTitle[] = [];
  if (!wanted.size) return result;
  const lookup = getSummaryLookup(summaries);
  const reads = new Map<string, Promise<Map<string, string>>>();
  for (const request of wanted.values()) {
    const summary = lookup.get(historyCustomTitleKey({ providerId: request.providerId, id: request.sessionId }));
    if (!summary) continue;
    const agentTitle = await readIndexedTitle(summary, reads).catch(() => undefined);
    if (agentTitle && agentTitle !== summary.agentTitle) onTitle?.(summary, agentTitle);
    // 只有明确的引擎标题写入索引，Claude 短会话仍可临时使用预览。
    const title = historySessionLabel({ title: "", agentTitle: agentTitle || summary.agentTitle }, customTitles?.get(historyCustomTitleKey(summary)))
      || (request.providerId === "claude" ? cleanTitle(summary.preview) : "");
    if (title) result.push({ providerId: request.providerId, sessionId: request.sessionId, historyId: summary.id, title });
  }
  return result;
}
