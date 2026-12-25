// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs, { type Stats } from "node:fs";
import path from "node:path";
import { parseAntigravitySessionFile } from "./agentSessions/antigravity/parser";
import { HistoryQuestions } from "./agentSessions/shared/questions";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { parseGeminiSessionFile } from "./agentSessions/gemini/parser";
import { parseGrokSessionFile } from "./agentSessions/grok/parser";
import { extractTaggedPrefix } from "./agentSessions/shared/taggedPrefix";
import { resolveCodexHistoryFileSync, type CodexHistoryDependency } from "./codexHistoryStorage";
import { openCodexHistoryStream } from "./codexRollout";
import type { Message } from "./history";
import { readBufferHistoryLines } from "./historyLineReader";
import type { SessionSearchSource } from "./historySessionSearch";

const MAX_BUFFERED_HISTORY_BYTES = 64 * 1024 * 1024;
const MAX_CODEX_RECORD_BYTES = 32 * 1024 * 1024;
const TEXT_TYPES = new Set(["text", "input_text", "output_text"]);

type SourceVersion = { stat: Stats; signature: string; auxiliarySize: number };

/** 解析规则变化时按来源重建正文，升级前不使用旧版搜索结果。 */
export function historyBodyFormat(provider: SessionSearchSource["providerId"]): string {
  if (provider === "claude") return "claude-v3|";
  return provider === "codex" ? "questions-v2|" : "questions-v1|";
}

/** 用已保存的物理签名对照摘要版本，无需为每次查询逐个读取文件。 */
export function matchesHistoryBodyRevision(signature: string, revision?: string): boolean {
  if (!revision) return true;
  const [, main, aux = ""] = signature.split("|");
  const [, , size, mtime] = main.split(":");
  const [, , auxSize, auxMtime] = aux.split(":");
  return revision === [mtime, size, auxMtime || 0, auxSize || 0].join(":");
}

/** 使用文件身份和修改时间，识别替换、压缩和只写辅助文件的更新。 */
export function readHistoryBodyVersion(source: SessionSearchSource): SourceVersion {
  const { providerId, filePath } = source;
  const main = providerId === "codex" ? resolveCodexHistoryFileSync(filePath) : { filePath, stat: fs.statSync(filePath) };
  if (main.filePath !== filePath || !main.stat.isFile()) throw new Error("历史正文来源已变化");
  const auxiliaryPath = providerId === "grok" ? path.join(path.dirname(filePath), "updates.jsonl")
    : providerId === "antigravity" && /\.db$/i.test(filePath) ? `${filePath}-wal` : undefined;
  const auxiliary = auxiliaryPath ? fs.statSync(auxiliaryPath, { throwIfNoEntry: false }) : undefined;
  const signature = [main.stat, auxiliary].map((stat) => stat && [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":"));
  return { stat: main.stat, signature: historyBodyFormat(providerId) + signature.join("|"), auxiliarySize: auxiliary?.size || 0 };
}

/** 从 Codex 的消息与旧版事件中取出可见文本块，复用详情的上下文分类。 */
function codexBodyText(record: any): string {
  const type = record?.type || record?.record_type;
  const payload = record?.payload;
  const event = type === "event_msg" && (payload?.type === "user_message" || payload?.type === "agent_message");
  const message = type === "message" ? record : type === "response_item" && payload?.type === "message" ? payload : null;
  const role = String(message?.role || message?.actor || message?.from || "").toLowerCase();
  if (!event && role !== "user" && role !== "assistant") return "";
  const content = event ? payload.message : message.content ?? message.input_text ?? message.output_text;
  const parts = Array.isArray(content) ? content : [content];
  return parts.map((part) => {
    let text = typeof part === "string" ? part : TEXT_TYPES.has(String(part?.type || "").toLowerCase()) ? part.text ?? part.code : "";
    if (typeof text !== "string") return "";
    text = text.trim();
    while (text) {
      const { rest, picked } = extractTaggedPrefix(text);
      if (!picked.length || rest === text) break;
      text = rest;
    }
    text = text.replace(/^<codex_internal_context\b[^>]*>[\s\S]*?(?:<\/codex_internal_context>\s*|$)/i, "");
    if (/^#\s*Files mentioned by the user:/i.test(text))
      text = text.split(/^##\s*My request for Codex:?\s*$/im, 2)[1]?.trim() || "";
    if (/^<\/?image>$/i.test(text) || /^(?:<turn_aborted>|Another language model started to solve this problem\b)/i.test(text)) return "";
    return text;
  }).filter(Boolean).join("\n");
}

/** 流式读取逻辑会话，沿用压缩和分叉前缀规则，逐条交付正文。 */
async function readCodexBody(filePath: string, write: (text: string) => void) {
  const stream = await openCodexHistoryStream(filePath, 128 * 1024, { rawBytes: true, signal: AbortSignal.timeout(5000) });
  const questions = new HistoryQuestions();
  let previous = "";
  let partial = false;
  try {
    await readBufferHistoryLines(stream, (line, location) => {
      if (location.oversized) {
        partial = true;
        return true;
      }
      let record: unknown;
      try { record = JSON.parse(line); }
      catch { return true; }
      const interaction = questions.codex(record);
      if (interaction === null) return true;
      const text = interaction?.content[0].text || codexBodyText(record);
      if (text && text !== previous) {
        write(text);
        previous = text;
      }
      return true;
    }, { maxLineBytes: MAX_CODEX_RECORD_BYTES, skipOversizedLines: true });
    return { dependencies: stream.codexHistoryDependencies, partial };
  } finally { stream.destroy(); }
}

/** 只收录用户和助手正文，继续使用各引擎的会话解析与回退规则。 */
export async function indexHistoryBodyText(source: SessionSearchSource, version: SourceVersion, write: (text: string) => void): Promise<{
  dependencies?: CodexHistoryDependency[];
  partial: boolean;
}> {
  const { providerId, filePath } = source;
  if (providerId === "codex") return readCodexBody(filePath, write);
  const { stat, auxiliarySize } = version;
  /** 留下可见的文本块，跳过图片、工具记录、思考和注入上下文。 */
  const collect = (message: Message) => {
    if (message.role !== "user" && message.role !== "assistant") return;
    const text = message.content.filter((item) => TEXT_TYPES.has(item.type)).map((item) => item.text).filter(Boolean).join("\n");
    if (text) write(text);
  };
  if (providerId === "claude") {
    const parsed = await parseClaudeSessionFile(filePath, stat, { maxLines: 200_000, onMessage: collect, signal: AbortSignal.timeout(5000) });
    return { partial: parsed.skippedLines > 0 };
  }
  if (Math.max(stat.size, auxiliarySize) > MAX_BUFFERED_HISTORY_BYTES) return { partial: true };
  const parsed = providerId === "gemini" ? await parseGeminiSessionFile(filePath, stat, { maxBytes: MAX_BUFFERED_HISTORY_BYTES })
    : providerId === "grok" ? await parseGrokSessionFile(filePath, stat, { maxBytes: MAX_BUFFERED_HISTORY_BYTES })
      : await parseAntigravitySessionFile(filePath, stat);
  for (const message of parsed.messages) collect(message);
  return { partial: parsed.skippedLines > 0 };
}
