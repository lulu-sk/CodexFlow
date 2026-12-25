// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import type { Stats } from "node:fs";
import { detectRuntimeShell } from "../../history";
import type { Message, RuntimeShell } from "../../history";
import { sha256Hex } from "../shared/crypto";
import { createHistoryImageContent } from "../shared/historyImage";
import { dirKeyFromCwd, dirKeyOfFilePath, tidyPathCandidate } from "../shared/path";
import { isWinOrWslPathLineForPreview } from "../shared/preview";
import { claudeAgentParent } from "../shared/relations";
import { HistoryQuestions } from "../shared/questions";
import { claudeSkillInput, isClaudeSkillInput, normalizeClaudeHistoryRecord, splitClaudeUserContext } from "./user-context";
import type { HistoryLineLocation } from "../../historyLineReader";

export type ClaudeParseOptions = {
  /** 索引阶段仅提取 cwd/preview 等轻量信息，避免完整解析。 */
  summaryOnly?: boolean;
  /** 最大解析行数（防止超大文件导致内存/CPU 激增）。 */
  maxLines?: number;
  /** 单行最大字符数（防止某一行异常巨大导致内存爆炸）。 */
  maxLineChars?: number;
  /** 将正文逐条交给索引器，避免保留会话和工具记录。 */
  onMessage?: (message: Message) => void;
  /** 分页详情可按源字节定位资源，并在每条完整消息产生后外置正文。 */
  detailIndex?: {
    readLines: (visit: (line: string, location: HistoryLineLocation) => boolean) => Promise<void>;
    mapRecord: (record: unknown, location: HistoryLineLocation) => void;
    retainMessage: (message: Message) => void;
  };
  /** 允许取消后台读取。 */
  signal?: AbortSignal;
};

export type ClaudeSessionDetails = {
  providerId: "claude";
  id: string;
  title: string;
  date: number;
  filePath: string;
  messages: Message[];
  skippedLines: number;
  /** 排队正文和附件可能不会出现在文本详情里。 */
  hasUnrenderedContent?: boolean;
  rawDate?: string;
  cwd?: string;
  dirKey: string;
  preview?: string;
  /** Claude Code 的 sessionId（用于 `claude --resume <id>`）。 */
  resumeId?: string;
  runtimeShell?: RuntimeShell;
};

/**
 * Claude Code 会话 JSONL/NDJSON 解析（支持索引阶段 summaryOnly）。
 */
export async function parseClaudeSessionFile(filePath: string, stat: Stats, opts?: ClaudeParseOptions): Promise<ClaudeSessionDetails> {
  const summaryOnly = !!opts?.summaryOnly;
  const maxLines = Math.max(1, Math.min(200_000, Number(opts?.maxLines ?? (summaryOnly ? 400 : 20_000))));
  const maxLineChars = Math.max(8 * 1024, Math.min(2_000_000, Number(opts?.maxLineChars ?? (summaryOnly ? 1_000_000 : 2_000_000))));

  const id = `claude:${sha256Hex(filePath)}`;
  const date = Number(stat?.mtimeMs || 0);
  let rawDate: string | undefined = undefined;
  let cwd: string | undefined = undefined;
  let preview: string | undefined = undefined;
  let resumeId: string | undefined = undefined;
  let runtimeShell: RuntimeShell = "unknown";
  const messages: Message[] = [];
  const readToolPathById = new Map<string, string>();
  const questions = new HistoryQuestions();
  let turnId: string | undefined;
  let timestamp: string | undefined;
  let background: Message["content"][number]["background"];
  let messageError: { error: unknown } | undefined;

  const pushMessage = (msg: Message) => {
    if (summaryOnly) return;
    if (!msg) return;
    if (!Array.isArray(msg.content) || msg.content.length === 0) return;
    if (messageError) return;
    try {
      if (turnId) msg.turnId = turnId;
      if (timestamp) msg.timestamp = timestamp;
      if (opts?.onMessage) opts.onMessage(msg);
      else {
        opts?.detailIndex?.retainMessage(msg);
        messages.push(msg);
      }
    } catch (error) { messageError = { error }; }
  };

  const updatePreviewFromUserText = (text?: string) => {
    if (preview) return;
    const cleaned = cleanClaudeUserPrompt(text);
    if (cleaned) preview = cleaned;
  };

  const trySetCwd = (value?: unknown) => {
    if (cwd) return;
    if (typeof value !== "string") return;
    const candidate = tidyPathCandidate(value);
    if (!candidate) return;
    cwd = candidate;
  };

  const trySetRawDate = (value?: unknown) => {
    if (rawDate) return;
    if (typeof value === "string" && value.trim()) rawDate = value.trim();
    else if (typeof value === "number" && isFinite(value)) rawDate = String(value);
  };

  const trySetResumeId = (value?: unknown) => {
    if (resumeId) return;
    if (typeof value !== "string") return;
    const v = value.trim();
    if (!v) return;
    resumeId = v;
  };

  // 优先从文件名提取（常见：<sessionId>.jsonl / .ndjson）
  try {
    const base = path.basename(filePath).replace(/\.(jsonl|ndjson)$/i, "");
    const m = base.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/);
    if (m?.[0]) resumeId = m[0];
  } catch {}

  let skippedLines = 0;
  let hasUnrenderedContent = false;
  try {
    runtimeShell = detectRuntimeShell(filePath);
  } catch {
    runtimeShell = "unknown";
  }

  await new Promise<void>((resolve, reject) => {
    try {
      let buf = "";
      let lineCount = 0;
      let done = false;
      let skippingLongLine = false;
      let pendingCommand: unknown;
      let stream: fs.ReadStream | undefined;

      /** 停止读取；索引入口需继续等待来源版本核对。 */
      const finish = () => {
        if (done) return;
        done = true;
        try { stream?.close(); } catch {}
        if (!opts?.detailIndex) resolve();
      };

      /** 复用完整详情的分类，索引入口同时保留图片所在记录的位置。 */
      const handleLine = (line: string, location?: HistoryLineLocation) => {
        if (done) return;
        const previous = pendingCommand;
        pendingCommand = undefined;
        if (lineCount >= maxLines) { skippedLines++; finish(); return; }
        if (location?.oversized) { lineCount++; skippedLines++; return; }
        const trimmed = line.trim();
        if (!trimmed) return;
        lineCount++;
        if (line.length > maxLineChars) {
          if (location) location.oversized = true;
          skippedLines++;
          return;
        }
        let obj: any;
        try {
          const record = JSON.parse(trimmed);
          const content = record?.message?.content ?? record?.attachment?.prompt ?? record?.content;
          if (!summaryOnly && !opts?.onMessage && !opts?.detailIndex && content != null) {
            if (typeof content === "string") hasUnrenderedContent ||= record.type === "queue-operation" && !!content.trim();
            else hasUnrenderedContent ||= record.type === "queue-operation" || !Array.isArray(content)
              || content.some((block) => typeof block !== "string" && (block?.type !== "text" || typeof block.text !== "string"));
          }
          obj = normalizeClaudeHistoryRecord(record);
        } catch {
          skippedLines++;
          return;
        }

        if (!obj) return;
        const skillInput = isClaudeSkillInput(obj);
        // 只有技能命令的首轮也需要预览，否则索引会按仅含助手输出过滤掉整个会话。
        if (!preview && skillInput) preview = obj.message.content.split(/\r?\n/, 1)[0].trim();
        if (!preview) {
          // 已确认的斜杠命令不能再按文件路径清洗。
          if (previous) preview = claudeSkillInput(previous, obj)?.split(/\r?\n/, 1)[0].trim();
          if (obj.type === "user" && obj.rowSource === "local" && !obj.isMeta) pendingCommand = obj;
        }
        if (location) {
          // 只缓存重放所需字段，避免复制工具结果的冗余原文、系统快照和调用统计。
          const { type, uuid, timestamp, ts, time, cwd, project, workingDirectory, working_dir, sessionId, session_id, session,
            turnPromptId, turnOrigin, sourceToolAssistantUUID, promptId, message, role, sender, content, text,
            isMeta, isCompactSummary, promptSource, toolUseResult } = obj;
          opts?.detailIndex?.mapRecord({ type, uuid, timestamp, ts, time, cwd, project, workingDirectory, working_dir, sessionId, session_id, session,
            turnPromptId, turnOrigin, sourceToolAssistantUUID, promptId, message, role, sender, content, text,
            isMeta, isCompactSummary, promptSource, skillInput: skillInput || undefined, toolUseResult: toolUseResult?.answers ? { answers: toolUseResult.answers, annotations: toolUseResult.annotations } : undefined }, location);
        }

        trySetRawDate(obj?.timestamp ?? obj?.ts ?? obj?.time);
        trySetCwd(obj?.cwd ?? obj?.project ?? obj?.workingDirectory ?? obj?.working_dir);
        trySetResumeId(obj?.sessionId ?? obj?.session_id ?? obj?.session);
        trySetResumeId(obj?.message?.sessionId ?? obj?.message?.session_id);

        timestamp = typeof obj.timestamp === "string" ? obj.timestamp : undefined;
        if (typeof obj.turnPromptId === "string" && obj.turnPromptId) {
          turnId = obj.turnPromptId;
          background = ["task_notification", "scheduled"].includes(obj.turnOrigin) ? obj.turnOrigin : undefined;
        } else if (obj.type === "user" && !obj.sourceToolAssistantUUID && !(Array.isArray(obj.message?.content) && obj.message.content.some((b: any) => b?.type === "tool_result"))) {
          turnId = obj.promptId || obj.uuid;
          background = undefined;
        }
        // 兼容 Claude JSONL 常见结构：{ message: { role, content } }
        const messageObj = (obj && typeof obj === "object" && obj.message && typeof obj.message === "object") ? obj.message : null;
        const roleRaw = String(messageObj?.role ?? obj?.role ?? obj?.sender ?? obj?.type ?? "").toLowerCase();
        const role = normalizeClaudeRole(roleRaw);

        if (opts?.onMessage && role !== "user" && role !== "assistant") return;
        const { primaryText, toolBlocks, thinkingText } = extractClaudeContent(messageObj ?? obj, !!opts?.onMessage);

        if (role === "user" && primaryText) {
          const content = skillInput ? [{ type: "input_text", text: primaryText }] : splitClaudeUserContext(primaryText, {
            isMeta: obj?.isMeta === true || messageObj?.isMeta === true,
            isCompactSummary: obj?.isCompactSummary === true || messageObj?.isCompactSummary === true,
            promptSource: obj?.promptSource ?? messageObj?.promptSource,
          });
          for (const item of content) {
            if (item.type === "input_text") updatePreviewFromUserText(item.text);
            pushMessage({ role: item.type === "input_text" ? "user" : "system", content: [item] });
          }
        } else if (primaryText) {
          const type = role === "assistant" ? "output_text" : "text";
          const stop = messageObj?.stop_reason;
          const phase = role !== "assistant" ? undefined : stop === "end_turn" ? "final_answer" : stop === "tool_use" ? "commentary" : undefined;
          pushMessage({ role, ...(phase ? { phase } : {}), content: [{ type, text: primaryText, ...(background && role === "assistant" ? { background } : {}) }] });
        }
        const structuredToolMessages = extractClaudeStructuredToolMessages(messageObj ?? obj, readToolPathById, questions, obj.toolUseResult, !!opts?.onMessage);
        if (opts?.onMessage) {
          for (const message of structuredToolMessages) pushMessage(message);
          return;
        }
        if (thinkingText) {
          pushMessage({ role: "assistant", content: [{ type: "meta", text: thinkingText }] });
        }
        if (structuredToolMessages.length > 0) {
          for (const toolMessage of structuredToolMessages) pushMessage(toolMessage);
        } else {
          for (const tb of toolBlocks) {
            if (tb.kind === "tool_call") pushMessage({ role: "assistant", content: [{ type: "tool_call", text: tb.text }] });
            else if (tb.kind === "tool_result") pushMessage({ role: "tool", content: [{ type: "tool_result", text: tb.text }] });
          }
        }

        if (summaryOnly && preview && cwd) {
          finish();
        }
      };

      if (opts?.detailIndex) {
        void opts.detailIndex.readLines((line, location) => {
          handleLine(line, location);
          if (messageError) throw messageError.error;
          return !done;
        }).then(resolve, reject);
        return;
      }

      stream = fs.createReadStream(filePath, { encoding: "utf8", highWaterMark: 256 * 1024, signal: opts?.signal });
      stream.on("data", (chunk: string | Buffer) => {
        if (done) return;
        const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
        // 跳过异常超长行：避免 buf 在“无换行”场景下无限增长导致内存暴涨。
        if (skippingLongLine) {
          const nl = text.indexOf("\n");
          if (nl < 0) return; // 仍在长行内，继续丢弃
          skippingLongLine = false;
          buf = text.slice(nl + 1);
        } else {
          buf += text;
        }

        // 若当前缓冲区仍未出现换行且已超过阈值，则视为“超长行”，丢弃到下一次换行。
        if (!skippingLongLine && buf.length > maxLineChars && buf.indexOf("\n") < 0) {
          lineCount++;
          skippedLines++;
          if (lineCount >= maxLines) { finish(); return; }
          buf = "";
          skippingLongLine = true;
          return;
        }
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          handleLine(line);
          if (messageError) finish();
          if (done) return;
        }

        // 处理完已有换行后，若剩余尾部仍是“无换行超长行”，继续进入丢弃模式。
        if (!done && !skippingLongLine && buf.length > maxLineChars && buf.indexOf("\n") < 0) {
          lineCount++;
          skippedLines++;
          if (lineCount >= maxLines) { finish(); return; }
          buf = "";
          skippingLongLine = true;
        }
      });
      stream.on("end", () => {
        if (done) return;
        if (buf && !skippingLongLine) handleLine(buf);
        finish();
      });
      stream.on("error", (error) => {
        skippedLines++;
        if (opts?.onMessage) messageError = { error };
        finish();
      });
    } catch (error) {
      skippedLines++;
      if (opts?.detailIndex) reject(error);
      else resolve();
    }
  });
  if (messageError) throw messageError.error;

  // 兜底：若文件路径无法推断 shell，则尝试用会话内记录的 cwd 再推断一次（提升跨平台/分隔符兼容性）。
  if (runtimeShell === "unknown" && cwd) {
    try {
      const hint = detectRuntimeShell(cwd);
      if (hint !== "unknown") runtimeShell = hint;
    } catch {}
  }

  const dirKey = cwd ? dirKeyFromCwd(cwd) : dirKeyOfFilePath(filePath);
  const title = preview ? preview : path.basename(filePath);
  return {
    providerId: "claude",
    id,
    title,
    date,
    filePath,
    messages,
    skippedLines,
    hasUnrenderedContent,
    rawDate,
    cwd,
    dirKey,
    preview,
    // 代理日志里的 sessionId 属于父会话，不能用于绑定或恢复代理。
    resumeId: claudeAgentParent(filePath) ? undefined : resumeId,
    runtimeShell,
  };
}

type ClaudeToolBlock = { kind: "tool_call" | "tool_result"; text: string };

/**
 * 中文说明：从 Claude 内容块中提取结构化的工具消息，并为 `Read -> tool_result.image` 建立路径关联。
 */
function extractClaudeStructuredToolMessages(source: any, readToolPathById: Map<string, string>, questions: HistoryQuestions, result: any, textOnly: boolean): Message[] {
  try {
    const content = source?.content;
    if (!Array.isArray(content)) return [];

    const out: Message[] = [];
    for (const block of content) {
      const type = String(block?.type || "").toLowerCase();
      if (type === "tool_use" || type === "tool-use" || type === "tool_call" || type === "tool-call") {
        const question = questions.ask(block.id, block.name, block.input);
        if (question) { out.push(question); continue; }
        if (textOnly) continue;
        const toolCallText = buildClaudeToolUseText(block);
        const toolUseId = typeof block?.id === "string" ? block.id.trim() : "";
        const filePath = typeof block?.input?.file_path === "string" ? tidyPathCandidate(block.input.file_path) : "";
        if (toolUseId && filePath) readToolPathById.set(toolUseId, filePath);
        if (toolCallText) out.push({ role: "assistant", content: [{ type: "tool_call", text: toolCallText }] });
        continue;
      }
      if (type === "tool_result" || type === "tool-result") {
        const answer = questions.answer(block.tool_use_id, result?.answers ? result : block.content, block.is_error === true);
        if (answer) { out.push(answer); continue; }
        if (textOnly) continue;
        const toolResultContent = buildClaudeToolResultContents(block, readToolPathById);
        if (toolResultContent.length > 0) out.push({ role: "tool", content: toolResultContent });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 中文说明：格式化 Claude 的工具调用文本，并保留 `Read.input.file_path` 等关键信息。
 */
function buildClaudeToolUseText(block: any): string {
  try {
    const name = typeof block?.name === "string" ? block.name : (typeof block?.tool === "string" ? block.tool : "");
    const input = block && Object.prototype.hasOwnProperty.call(block, "input") ? safeJsonStringify(block.input) : "";
    return name ? `${name}${input ? `\n${input}` : ""}`.trim() : input.trim();
  } catch {
    return "";
  }
}

/**
 * 中文说明：构造 Claude `tool_result` 的统一内容项。
 * - 文本结果仍保留为 `tool_result`；
 * - 图片结果优先尝试本地路径，不存在时回退到会话内 Base64。
 */
function buildClaudeToolResultContents(block: any, readToolPathById: Map<string, string>): Message["content"] {
  try {
    const rawContent = Array.isArray(block?.content)
      ? block.content
      : (typeof block?.content === "string"
        ? [block.content]
        : (Object.prototype.hasOwnProperty.call(block ?? {}, "output") ? [block.output] : []));
    if (!Array.isArray(rawContent) || rawContent.length === 0) return [];

    const localPath = resolveClaudeToolResultPath(block, readToolPathById);
    const textParts: string[] = [];
    const out: Message["content"] = [];

    for (const part of rawContent) {
      if (typeof part === "string") {
        const text = part.trim();
        if (text) textParts.push(text);
        continue;
      }
      if (!part || typeof part !== "object") continue;

      const type = String(part?.type || "").toLowerCase();
      if (type === "text") {
        const text = typeof part?.text === "string" ? part.text.trim() : "";
        if (text) textParts.push(text);
        continue;
      }
      if (type === "image") {
        const source = part?.source;
        const imageItem = createHistoryImageContent({
          localPath,
          mimeType: resolveClaudeImageMimeType(part),
          dataUrl: typeof source?.data === "string" && /^data:image\//i.test(source.data) ? source.data : undefined,
          base64Data: typeof source?.data === "string" && !/^data:image\//i.test(source.data) ? source.data : undefined,
        });
        if (imageItem) out.push(imageItem);
        continue;
      }

      const text = safeJsonStringify(part).trim();
      if (text) textParts.push(text);
    }

    if (textParts.length > 0) out.unshift({ type: "tool_result", text: textParts.join("\n\n") });
    return out;
  } catch {
    return [];
  }
}

/**
 * 中文说明：按 `tool_use_id -> file_path` 映射解析 Claude 图片对应的原始路径。
 */
function resolveClaudeToolResultPath(block: any, readToolPathById: Map<string, string>): string | undefined {
  try {
    const toolUseId = typeof block?.tool_use_id === "string"
      ? block.tool_use_id.trim()
      : (typeof block?.toolUseId === "string" ? block.toolUseId.trim() : "");
    if (toolUseId && readToolPathById.has(toolUseId)) return readToolPathById.get(toolUseId);
    const direct = typeof block?.file_path === "string" ? block.file_path : (typeof block?.path === "string" ? block.path : "");
    const normalized = tidyPathCandidate(direct);
    return normalized || undefined;
  } catch {
    return undefined;
  }
}

/**
 * 中文说明：从 Claude 图片块中尽力提取 MIME。
 */
function resolveClaudeImageMimeType(part: any): string | undefined {
  try {
    const candidates = [
      part?.mimeType,
      part?.mime_type,
      part?.mediaType,
      part?.media_type,
      part?.source?.mimeType,
      part?.source?.mime_type,
      part?.source?.mediaType,
      part?.source?.media_type,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim().toLowerCase().startsWith("image/")) {
        return candidate.trim();
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * 尝试从 Claude 消息结构中抽取可展示的文本与工具块。
 */
function extractClaudeContent(source: any, textOnly = false): { primaryText: string; toolBlocks: ClaudeToolBlock[]; thinkingText: string } {
  try {
    // Claude 常见：message.content = [{type:"text", text:"..."}, {type:"tool_use", ...}, ...]
    const content = source?.content;
    if (Array.isArray(content)) {
      const textParts: string[] = [];
      const toolBlocks: ClaudeToolBlock[] = [];
      const thinkingParts: string[] = [];
      for (const block of content) {
        const type = String(block?.type || "").toLowerCase();
        if (type === "text") {
          const t = typeof block?.text === "string" ? block.text : "";
          if (t.trim()) textParts.push(t);
          continue;
        }
        if (textOnly) continue;
        if (type === "thinking") {
          const t = typeof block?.thinking === "string" ? block.thinking : "";
          if (t.trim()) thinkingParts.push(t);
          continue;
        }
        if (type === "tool_use" || type === "tool-use" || type === "tool_call" || type === "tool-call") {
          const name = typeof block?.name === "string" ? block.name : (typeof block?.tool === "string" ? block.tool : "");
          const input = block && Object.prototype.hasOwnProperty.call(block, "input") ? safeJsonStringify(block.input) : "";
          const text = name ? `${name}${input ? `\n${input}` : ""}` : input;
          if (text.trim()) toolBlocks.push({ kind: "tool_call", text });
          continue;
        }
        if (type === "tool_result" || type === "tool-result") {
          const output = block && Object.prototype.hasOwnProperty.call(block, "output") ? safeJsonStringify(block.output) : "";
          if (output.trim()) toolBlocks.push({ kind: "tool_result", text: output });
          continue;
        }
      }
      return { primaryText: textParts.join("\n").trim(), toolBlocks, thinkingText: thinkingParts.join("\n").trim() };
    }
    // 兼容：content 直接为字符串
    if (typeof content === "string") {
      return { primaryText: content.trim(), toolBlocks: [], thinkingText: "" };
    }
    // 兜底：常见字段
    const text = typeof source?.text === "string" ? source.text : (typeof source?.message === "string" ? source.message : "");
    return { primaryText: String(text || "").trim(), toolBlocks: [], thinkingText: "" };
  } catch {
    return { primaryText: "", toolBlocks: [], thinkingText: "" };
  }
}

/**
 * 规范化 Claude 角色为 user/assistant/system/tool/meta。
 */
function normalizeClaudeRole(roleRaw: string): string {
  const r = String(roleRaw || "").toLowerCase().trim();
  if (r === "user" || r === "human" || r === "user_input" || r === "input") return "user";
  if (r === "assistant" || r === "model" || r === "response") return "assistant";
  if (r === "system") return "system";
  if (r === "tool" || r === "tool_result") return "tool";
  return r || "assistant";
}

/**
 * Claude 的本地命令 transcript 会混入用户消息中，预览/标题需做一次降噪。
 */
function cleanClaudeUserPrompt(text?: string): string {
  try {
    const raw = String(text || "").trim();
    if (!raw) return "";
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return "";
    const pathFallback = extractClaudePathPreviewFallback(lines);
    const hasCaveat = lines.some((l) => l.toLowerCase().startsWith("caveat:"));
    if (!hasCaveat) {
      for (const l of lines) {
        if (!l) continue;
        if (isWinOrWslPathLineForPreview(l)) continue;
        const stripped = stripXmlLike(l);
        if (!stripped) continue;
        return collapseSpaces(stripped);
      }
      return pathFallback;
    }

    // 取最后一个“看起来像自然语言”的行，跳过 <local-command-*> 片段
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      if (!l) continue;
      if (isWinOrWslPathLineForPreview(l)) continue;
      if (l.startsWith("<") && l.endsWith(">")) continue;
      const stripped = stripXmlLike(l);
      if (!stripped) continue;
      if (stripped.toLowerCase().includes("local-command-stdout")) continue;
      return collapseSpaces(stripped);
    }
    for (const l of lines) {
      if (!l) continue;
      if (isWinOrWslPathLineForPreview(l)) continue;
      const stripped = stripXmlLike(l);
      if (!stripped) continue;
      if (stripped.toLowerCase().includes("local-command-stdout")) continue;
      return collapseSpaces(stripped);
    }
    return pathFallback;
  } catch {
    return String(text || "").trim();
  }
}

/**
 * 当用户输入只有路径/附件引用时，提取一个简短可读的历史预览，避免该会话被误判为“仅助手输出”。
 */
function extractClaudePathPreviewFallback(lines: string[]): string {
  try {
    for (const rawLine of lines) {
      const line = unwrapClaudePreviewLine(rawLine);
      if (!line) continue;
      if (!isWinOrWslPathLineForPreview(line)) continue;
      const normalized = line.replace(/\\/g, "/");
      const base = normalized.split("/").filter(Boolean).pop() || line;
      const name = collapseSpaces(base);
      if (!name) continue;
      if (/\.(png|jpe?g|gif|webp|bmp|svg|ico)$/i.test(name)) return `图片：${name}`;
      return `文件：${name}`;
    }
    return "";
  } catch {
    return "";
  }
}

/**
 * 去掉预览候选行首尾的成对包裹符，兼容 ``path`` / "path" / 'path' 这类纯路径输入。
 */
function unwrapClaudePreviewLine(value: string): string {
  try {
    let text = String(value || "").trim();
    const stripPairs = (ch: string) => {
      if (text.startsWith(ch) && text.endsWith(ch) && text.length >= 2) text = text.slice(1, -1).trim();
    };
    stripPairs("`");
    stripPairs("\"");
    stripPairs("'");
    return text;
  } catch {
    return String(value || "").trim();
  }
}

/**
 * 将 JSON stringify 降级为可展示文本（失败时回退为 String）。
 */
function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value ?? "");
  }
}

/**
 * 去除简单的 XML/标签包裹，避免预览出现 <command-name> 等噪声。
 */
function stripXmlLike(value: string): string {
  try {
    const s = String(value || "");
    return s.replace(/<[^>]+>/g, "").trim();
  } catch {
    return String(value || "").trim();
  }
}

/**
 * 折叠多空格并去除多余换行。
 */
function collapseSpaces(value: string): string {
  return String(value || "").replace(/\s+/g, " ").trim();
}
