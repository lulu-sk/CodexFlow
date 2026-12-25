// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { MessageContent } from "../../history";

/** 只还原命令名一致的完整标签，多行参数原样保留。 */
function skillCommandText(body: unknown): string | undefined {
  if (typeof body !== "string") return;
  const match = /^<command-message>([^<>\s]+)<\/command-message>\r?\n<command-name>\/\1<\/command-name>(?:\r?\n<command-args>([\s\S]*)<\/command-args>)?$/.exec(body);
  if (match) return "/" + match[1] + (match[2] ? " " + match[2] : "");
}

/** 命令记录本身不带这些标记，记录或消息任一层出现都说明另有来源。 */
function hasOtherSource({ isMeta, isCompactSummary, promptSource, message }: any): boolean {
  return !!(isMeta || isCompactSummary || promptSource || message?.isMeta || message?.isCompactSummary || message?.promptSource);
}

/** 旧版真人命令标 rowSource，新版只标 origin。来源不明或互相矛盾时不算用户输入。 */
function isUserCommand(record: any): boolean {
  const { type, isSidechain, sourceToolUseID, rowSource, origin, turnOrigin } = record;
  if (type !== "user" || isSidechain || sourceToolUseID || hasOtherSource(record)
    || (origin && origin.kind !== "human") || (turnOrigin && turnOrigin !== "human")) return false;
  return rowSource === "local" || (rowSource === undefined && !!origin);
}

/** 确认已还原的技能命令。原始日志可能自带同名标记，因此同时核对来源和正文。 */
export function isClaudeSkillInput(record: any): boolean {
  const content = record.message?.content;
  return record.skillInput === true && record.type === "user" && (record.message?.role ?? "user") === "user" && !hasOtherSource(record)
    && typeof content === "string" && /^\/[^<>\s]+(?:\s|$)/.test(content);
}

/** 只在 Claude 的本地命令和技能说明明确配对时还原原文，手写同形标签不做转换。 */
export function claudeSkillInput(command: any, companion: any) {
  if (companion?.type !== "user" || !companion.sessionId || companion.isSidechain || companion.isMeta !== true
    || companion.turnCompanion !== true || companion.rowSource !== "local" || companion.sourceToolUseID) return;
  if (!command || !isUserCommand(command) || command.sessionId !== companion.sessionId
    || typeof command.uuid !== "string" || !command.uuid || command.uuid !== companion.parentUuid
    || typeof command.promptId !== "string" || !command.promptId || command.promptId !== companion.promptId
    || (command.turnPromptId && command.turnPromptId !== command.promptId)) return;
  return skillCommandText(command.message?.content);
}

type ClaudeUserMetadata = {
  isMeta?: boolean;
  isCompactSummary?: boolean;
  promptSource?: string;
};

/** 只认实际投递的用户补充和真人技能命令，跳过队列操作和会重复对话的请求快照。 */
export function normalizeClaudeHistoryRecord(record: any) {
  if (!record || typeof record !== "object" || record.type === "queue-operation" || /^api-request(?:-|$)/i.test(record.type)) return;
  if (record.rowSource === undefined && isUserCommand(record)) {
    const content = skillCommandText(record.message?.content);
    // 标记随详情缓存重放，避免还原后的命令再按标签或文件路径清洗。
    if (content) return { ...record, skillInput: true, message: { ...record.message, content } };
  }
  // 插件触发的命令是自动内容，isMeta 随详情缓存重放，多行参数不会被当成真实输入。
  if (record.type === "user" && record.origin?.kind === "plugin" && !record.promptSource && skillCommandText(record.message?.content)) return { ...record, isMeta: true };
  if (record.type !== "attachment" || record.attachment?.type !== "queued_command") return record;
  const { commandMode, origin, humanTurn, prompt } = record.attachment;
  if (commandMode !== "prompt" || origin?.kind !== "human" || humanTurn === false) return;
  const content = Array.isArray(prompt) ? prompt.filter((part) => part?.type === "text" && typeof part.text === "string") : prompt;
  // 保留 attachment 类型以沿用当前轮次，正文随 message 一起缓存和重放。
  return { ...record, message: { role: "user", content } };
}

/** 拆分用户消息前缀里的自动上下文，保留真实提问及原始系统文本供筛选查看。 */
export function splitClaudeUserContext(text: string, metadata: ClaudeUserMetadata): MessageContent[] {
  let rest = text.trim();
  if (!rest) return [];
  if (metadata.isCompactSummary === true
    || /^This session is being continued from a previous conversation that ran out of context\.\s+The summary below covers the earlier portion of the conversation\.\s+Summary:/i.test(rest))
    return [{ type: "context_summary", text: rest }];
  if (metadata.isMeta === true && skillCommandText(rest)) return [{ type: "local_command", text: rest }];

  const content: MessageContent[] = [];
  const { promptText, transcriptText } = splitClaudeUserTextForLocalCommandTranscript(rest);
  if (transcriptText) content.push({ type: "local_command", text: transcriptText });
  rest = promptText;
  if (metadata.isMeta === true || metadata.promptSource === "system") {
    if (rest) content.push({ type: "system_context", text: rest });
    return content;
  }
  while (rest) {
    const tag = rest.match(/^<(system-reminder|task-notification)\b[^>]*>/i);
    if (tag) {
      const close = `</${tag[1].toLowerCase()}>`;
      const end = rest.toLowerCase().indexOf(close, tag[0].length);
      const length = end < 0 ? rest.length : end + close.length;
      content.push({ type: "system_context", text: rest.slice(0, length) });
      rest = rest.slice(length).trim();
      continue;
    }
    const imageHint = rest.match(/^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\](?:\r?\n|$)/i);
    if (imageHint) {
      content.push({ type: "system_context", text: imageHint[0].trim() });
      rest = rest.slice(imageHint[0].length).trim();
      continue;
    }
    content.push({ type: "input_text", text: rest });
    break;
  }
  return content;
}

/** 判断本地命令记录行，避免将命令回显计入真实用户输入。 */
function isClaudeLocalCommandTranscriptLine(line: string): boolean {
  const lower = line.trim().toLowerCase();
  return lower.startsWith("caveat:")
    || lower.includes("<command-name>")
    || lower.includes("<command-message>")
    || lower.includes("<command-args>")
    || lower.includes("<local-command-")
    || lower.includes("</local-command-");
}

/** 分离本地命令回显与同条消息中的真实提问，保留既有日志格式兼容性。 */
function splitClaudeUserTextForLocalCommandTranscript(text: string): { promptText: string; transcriptText: string } {
  const trimmed = text.trim();
  if (!isClaudeLocalCommandTranscriptLine(trimmed)) return { promptText: trimmed, transcriptText: "" };
  const transcriptLines: string[] = [];
  const promptLines: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (isClaudeLocalCommandTranscriptLine(line)) transcriptLines.push(line);
    else promptLines.push(line);
  }
  return {
    promptText: promptLines.join("\n").trim(),
    transcriptText: promptLines.length === 0 ? trimmed : transcriptLines.join("\n").trim(),
  };
}
