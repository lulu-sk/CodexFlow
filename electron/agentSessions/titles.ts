// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fs } from "node:fs";
import path from "node:path";
import type { HistorySummary } from "../history";

export type AgentTitleRequest = { providerId: string; sessionId: string };
export type AgentSessionTitle = AgentTitleRequest & { title: string };

const MAX_BYTES = 8 * 1024 * 1024;
const cache = new Map<string, { signature: string; titles: Map<string, string> }>();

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

/** 按文件签名缓存标题；读取有上限，文件正写入或不可用时由调用方稍后重试。 */
async function readTitleFile(filePath: string, providerId: string): Promise<Map<string, string>> {
  const file = await fs.open(filePath, "r");
  try {
    const stat = await file.stat();
    const signature = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const key = `${providerId}:${filePath}`;
    const previous = cache.get(key);
    if (previous?.signature === signature) return previous.titles;
    const jsonl = /\.(jsonl|ndjson)$/i.test(filePath);
    if (!jsonl && stat.size > MAX_BYTES) return new Map();
    // shortcut: 超大 JSONL 只检查末尾 8 MiB；标题落在更早位置时保持原标签，需支持时再做增量索引。
    const start = jsonl ? Math.max(0, stat.size - MAX_BYTES) : 0;
    const buffer = Buffer.alloc(Math.min(stat.size, MAX_BYTES));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    let text = buffer.subarray(0, bytesRead).toString("utf8").replace(/^\uFEFF/, "");
    if (start > 0) text = text.includes("\n") ? text.slice(text.indexOf("\n") + 1) : "";
    const titles = new Map<string, string>();
    if (jsonl) {
      for (const line of text.split(/\r?\n/)) {
        if (!/"(?:thread_name|customTitle|aiTitle|summary)"\s*:/.test(line)) continue;
        try { collectTitle(titles, providerId, JSON.parse(line)); } catch { /* 忽略未写完的一行。 */ }
      }
    } else {
      collectTitle(titles, providerId, JSON.parse(text));
    }
    const after = await file.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) return new Map();
    if (cache.size >= 128) cache.delete(cache.keys().next().value!);
    cache.set(key, { signature, titles });
    return titles;
  } finally {
    await file.close();
  }
}

/** 按已索引会话的精确编号读取标题，不接受渲染进程提供文件路径。 */
export async function readAgentSessionTitles(requests: unknown, summaries: readonly HistorySummary[]): Promise<AgentSessionTitle[]> {
  if (!Array.isArray(requests) || requests.length > 64) throw new Error("Invalid title requests");
  const wanted = new Map<string, AgentTitleRequest>();
  for (const item of requests) {
    if (!item || !["codex", "claude", "gemini", "grok"].includes(item.providerId)
      || typeof item.sessionId !== "string" || !item.sessionId.trim() || item.sessionId.length > 256)
      throw new Error("Invalid title request");
    wanted.set(`${item.providerId}:${item.sessionId}`, item);
  }
  const result: AgentSessionTitle[] = [];
  for (const summary of summaries) {
    if (!wanted.size) break;
    const request = wanted.get(`${summary.providerId}:${summary.resumeId || summary.id}`);
    if (!request) continue;
    wanted.delete(`${request.providerId}:${request.sessionId}`);
    try {
      let filePath = summary.filePath;
      if (request.providerId === "codex") {
        const home = filePath.replace(/\\/g, "/").match(/^(.*)\/(?:sessions|archived_sessions)\/.+$/)?.[1];
        if (!home) continue;
        filePath = path.join(home, "session_index.jsonl");
      }
      const titles = await readTitleFile(filePath, request.providerId);
      const title = request.providerId === "codex"
        ? titles.get(request.sessionId)
        : titles.get("custom") || titles.get("auto");
      if (title) result.push({ providerId: request.providerId, sessionId: request.sessionId, title });
    } catch { /* 文件缺失、不可访问或尚未写完时保留现有标签。 */ }
  }
  return result;
}
