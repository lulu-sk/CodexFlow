// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { readStartupFile } from "../shared/empty";

const HEADER_KEYS = new Set(["sessionId", "projectHash", "startTime", "lastUpdated", "kind"]);

/** 仅允许完整的启动上下文和系统通知，保留原始记录中的图片、回退和未识别字段。 */
function isStartupMessage(message: any): boolean {
  if (Object.keys(message).some((key) => !["id", "timestamp", "type", "content"].includes(key))) return false;
  const content = message.content;
  if (typeof message.id !== "string" || !message.id) return false;
  if (["info", "warning", "error"].includes(message.type)) return typeof content === "string";
  if (message.type !== "user") return false;
  const text = Array.isArray(content) && content.length === 1 && Object.keys(content[0]).length === 1
    ? content[0].text : content;
  return typeof text === "string" && text.startsWith("<session_context>") && text.endsWith("</session_context>")
    && text.indexOf("</session_context>") === text.length - "</session_context>".length;
}

/** 逐条核验原文，避免宽容解析、同编号覆盖或回退后看不到原有对话。 */
export async function isEmptyGeminiSession(file: string): Promise<boolean> {
  try {
    const raw = await readStartupFile(file);
    if (!raw) return true;
    const records = file.toLowerCase().endsWith(".jsonl")
      ? raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)) : [JSON.parse(raw)];
    let headerSeen = false;
    let contextSeen = false;
    /** 第二条用户消息即使贴着相同标签也保留。 */
    const acceptMessage = (message: any) => {
      if (!isStartupMessage(message)) return false;
      if (message.type !== "user") return true;
      if (contextSeen) return false;
      contextSeen = true;
      return true;
    };
    for (const record of records) {
      if (record.type) {
        if (!acceptMessage(record)) return false;
      } else if (record.$set) {
        if (Object.keys(record).length !== 1 || Object.keys(record.$set).length !== 1 || typeof record.$set.lastUpdated !== "string") return false;
      } else {
        const { messages, ...header } = record;
        if (headerSeen || !header.sessionId || (header.kind && header.kind !== "main")
          || Object.entries(header).some(([key, value]) => !HEADER_KEYS.has(key) || typeof value !== "string")) return false;
        if (messages !== undefined && (!Array.isArray(messages) || !messages.every(acceptMessage))) return false;
        headerSeen = true;
      }
    }
    return headerSeen || contextSeen;
  } catch {
    return false;
  }
}
