// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { claudeSkillInput } from "./agentSessions/claude/user-context";
import { extractGeminiText, isGeminiSessionContextText } from "./agentSessions/gemini/parser";
import { getUserPromptIndex, isHiddenFromScrollback, isHostTurnUpdate } from "./agentSessions/grok/parser";
import { antigravityAnchorPath, extractUserRequest, resolveAntigravityAnchor } from "./agentSessions/antigravity/transcript";
import { readModelTail } from "./providers/modelReceipt";
import type { IndexedHistoryRecoveryItem } from "./historyListRecovery";

/** 索引和尾部回读使用同一规则。无关记录返回 undefined，不完整的用户消息返回 null 以清除上一条。 */
export function parseCodexTurnInput(row: any, resumeId: string) {
  const payload = row?.payload;
  let text: unknown;
  if (row?.type === "event_msg" && payload?.type === "item_completed" && payload.item?.type === "UserMessage") {
    if (payload.thread_id && payload.thread_id !== resumeId) return null;
    const parts = payload.item.content;
    if (!Array.isArray(parts)) return null;
    // 技能引用随完整原文一起记录，其他附件或多段正文仍不能只取其中一段。
    const body = parts.filter(part => part?.type !== "skill");
    if (body.length !== 1 || body[0]?.type !== "text") return null;
    text = body[0].text;
  } else if (row?.type === "event_msg" && payload?.type === "user_message") {
    text = payload.message;
  } else if (row?.type === "response_item" && payload?.type === "message" && payload.role === "user") {
    const parts = payload.content;
    if (!Array.isArray(parts) || !parts.length) return null;
    // Codex 把自动展开的技能说明也记作用户消息，只按来源标记跳过，保留上一条输入及轮次。
    const kinds = payload.internal_chat_message_metadata_passthrough?.content_item_kinds;
    if (Array.isArray(kinds) && kinds.length === parts.length
      && kinds.every((kind, i) => kind === "skills.selected_skill_instructions" && parts[i]?.type === "input_text")) return;
    if (parts.length !== 1 || parts[0]?.type !== "input_text") return null;
    text = parts[0].text;
  } else return;
  const at = Date.parse(row.timestamp);
  if (!Number.isFinite(at) || typeof text !== "string" || text.length > 65536 || !text.trim()) return null;
  const turnId = payload.turn_id || payload.turnId;
  return { at, text: text.trim(), turnId: typeof turnId === "string" ? turnId : undefined };
}

/** Grok 的每段都要来自当前会话，排除宿主、定时任务、合并队列和非文本内容。 */
function isGrokUserText(row: any, resumeId: string) {
  const { sessionId, update } = row.params || row;
  const content = update.content;
  return sessionId === resumeId && row.method !== "_x.ai/session/update" && !isHostTurnUpdate(update) && !isHiddenFromScrollback(update)
    && typeof content?.text === "string" && !content._meta?.displayAsCron && !content._meta?.combinedDisplayTexts;
}

/** 只核对索引已定位的主会话尾部。遇到撤回、截断或无时间的输入，不能倒退取上一轮。 */
export async function readHistoryTurnInput(item: IndexedHistoryRecoveryItem, cursor?: { offset?: number }):
  Promise<{ at: number; through?: number; text: string; turnId?: string } | undefined> {
  const { providerId, filePath, resumeId } = item;
  if (!filePath || !resumeId) return;
  let source = filePath;
  if (providerId === "grok") source = path.join(path.dirname(filePath), "updates.jsonl");
  if (providerId === "antigravity") {
    const anchor = resolveAntigravityAnchor(filePath);
    if (!anchor || anchor.conversationId !== resumeId) return;
    source = antigravityAnchorPath(anchor, "transcript");
  }
  // Grok 连续分块可能跨批次，Gemini 旧版为整份 JSON，两者保留有界回读。
  const wholeSession = providerId === "gemini" && source.endsWith(".json");
  const offset = cursor?.offset;
  // Claude 首问后可能紧跟近 200 KiB 的请求与附件记录，仍只回读有限尾部。
  const limit = (providerId === "claude" ? 256 : 128) * 1024;
  const tail = await readModelTail(source, limit, providerId === "grok" || wholeSession ? undefined : cursor);
  if (!tail) return;
  const lines = wholeSession ? [tail] : tail.trim().split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    let row;
    try { row = JSON.parse(lines[i]); } catch { return; }
    if (providerId === "codex") {
      const input = parseCodexTurnInput(row, resumeId);
      if (input === undefined) continue;
      if (!input) return;
      let turnId = input.turnId;
      // 新版的用户事件通常不重复携带轮次号，向前只找本轮上下文。
      for (let j = i - 1; j >= 0 && !turnId; j--) {
        let prior;
        try { prior = JSON.parse(lines[j]); } catch { break; }
        if (prior.type === "turn_context" || prior.payload?.type === "task_started") {
          turnId = prior.payload?.turn_id || prior.payload?.turnId;
          break;
        }
        if (prior.payload?.type === "task_complete" || prior.payload?.type === "turn_aborted") break;
      }
      return { ...input, turnId: typeof turnId === "string" ? turnId : undefined };
    }
    let text: string;
    let at = Date.parse(row?.timestamp);
    let through: number | undefined;
    let turnId: string | undefined;
    if (providerId === "claude") {
      if (row?.type !== "user") continue;
      if (row.sessionId !== resumeId || row.isSidechain) return;
      if (row.isMeta) {
        // 命令和说明可能分两次写入，仅在增量刚好从说明开始时补读一次尾部。
        if (i === 0) return offset ? readHistoryTurnInput(item) : undefined;
        let command;
        try { command = JSON.parse(lines[i - 1]); } catch { return; }
        text = claudeSkillInput(command, row) || "";
        at = Date.parse(command?.timestamp);
        turnId = command?.promptId;
      } else {
        const body = row.message?.content;
        if (Array.isArray(body) && body.every(part => part?.type === "tool_result")) continue;
        text = typeof body === "string" ? body : body?.length === 1 && body[0]?.type === "text" ? body[0].text : "";
        // 命令未等到配对的说明，或由插件触发时，标签原文不能当成手写输入。
        if ((row.rowSource === "local" || row.origin) && !row.promptSource && typeof text === "string" && /^<command-(message|name)>/.test(text)) return;
      }
    } else if (providerId === "gemini") {
      const session = row?.$set?.sessionId ?? row?.sessionId;
      if (typeof row?.$rewindTo === "string" || row?.$set?.messages || (session && session !== resumeId)) return;
      const input = Array.isArray(row?.messages)
        ? row.messages.findLast((msg: any) => (msg?.type || msg?.role) === "user") : row;
      if ((input?.type || input?.role) !== "user") continue;
      at = Date.parse(input.timestamp);
      // 技能执行后 content 可能只剩参数，原命令在 displayContent 中。片段之间的空白由引擎保留。
      if (Array.isArray(input.content) && input.content.some((part: any) => part?.functionResponse)) return;
      const content = extractGeminiText(input);
      if (isGeminiSessionContextText(content)) return;
      const display = input.displayContent;
      if (Array.isArray(display)) {
        const parts = display.map(part => typeof part === "string" ? part : part?.text);
        if (parts.some(part => typeof part !== "string")) return;
        text = parts.join("");
      } else text = display === undefined ? content : display;
      if (display !== undefined && isGeminiSessionContextText(text)) return;
    } else if (providerId === "antigravity") {
      if (row?.parent_conversation_id || row?.parent_cascade_id) return;
      if (row?.type !== "USER_INPUT") continue;
      at = Date.parse(row.created_at);
      // 部分 Antigravity 客户端只记整秒，不能把该秒内的本轮输入误判为上一轮。
      if (typeof row.created_at === "string" && /T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(row.created_at))
        through = at + 999;
      text = extractUserRequest(row.content);
    } else if (providerId === "grok") {
      const { update, _meta } = row?.params || row || {};
      if (update?.sessionUpdate === "rewind_marker") return;
      if (update?.sessionUpdate !== "user_message_chunk") continue;
      if (!isGrokUserText(row, resumeId)) return;
      at = Number(_meta?.turnStartMs || _meta?.agentTimestampMs);
      turnId = _meta?.promptId || update._meta?.promptId;
      const index = getUserPromptIndex(update);
      const last = i;
      let display = update.content._meta?.displayText;
      text = update.content.text;
      // 连续分块只在完整轮次号一致时拼接，不能把最后一个片段当成另一标签的整条输入。
      while (i > 0) {
        let previous;
        try { previous = JSON.parse(lines[--i]); } catch { return; }
        const prior = previous?.params || previous;
        const chunk = prior?.update;
        if (chunk?.sessionUpdate !== "user_message_chunk") break;
        if (display !== undefined || !isGrokUserText(previous, resumeId) || getUserPromptIndex(chunk) !== index
          || (prior._meta?.promptId || chunk._meta?.promptId) !== turnId) return;
        display = chunk.content._meta?.displayText;
        if (display !== undefined) {
          // 旧版技能只把原文放在首块，下一块是说明。缺少 promptId 时仍须有相同的轮次序号。
          if (i !== last - 1 || (!turnId && index === undefined) || !chunk.content.text.startsWith("<command-name>")) return;
          at = Number(prior._meta?.turnStartMs || prior._meta?.agentTimestampMs);
          continue;
        }
        if (!turnId) return;
        text = chunk.content.text + text;
        if (text.length >= 4096) return;
      }
      if (i === 0 && Buffer.byteLength(tail) >= limit) return;
      if (display !== undefined) text = display;
    } else return;
    if (Number.isFinite(at) && typeof text === "string" && text.trim() && text.length <= 65536)
      return { at, ...(through ? { through } : {}), text: text.trim(), turnId: typeof turnId === "string" ? turnId : undefined };
    return;
  }
}
