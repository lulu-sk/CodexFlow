// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { extractGeminiText, isGeminiSessionContextText } from "./agentSessions/gemini/parser";
import { isHiddenFromScrollback, isHostTurnUpdate } from "./agentSessions/grok/parser";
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
    if (!Array.isArray(parts) || parts.length !== 1 || parts[0]?.type !== "text") return null;
    text = parts[0].text;
  } else if (row?.type === "event_msg" && payload?.type === "user_message") {
    text = payload.message;
  } else if (row?.type === "response_item" && payload?.type === "message" && payload.role === "user") {
    const parts = payload.content;
    if (!Array.isArray(parts) || parts.length !== 1 || parts[0]?.type !== "input_text") return null;
    text = parts[0].text;
  } else return;
  const at = Date.parse(row.timestamp);
  if (!Number.isFinite(at) || typeof text !== "string" || text.length > 65536 || !text.trim()) return null;
  const turnId = payload.turn_id || payload.turnId;
  return { at, text: text.trim(), turnId: typeof turnId === "string" ? turnId : undefined };
}

/** 只核对索引已定位的主会话尾部。遇到撤回、截断或无时间的输入，不能倒退取上一轮。 */
export async function readHistoryTurnInput(item: IndexedHistoryRecoveryItem, cursor?: { offset?: number }) {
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
  const tail = await readModelTail(source, 128 * 1024, providerId === "grok" || wholeSession ? undefined : cursor);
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
      if (row.sessionId !== resumeId || row.isSidechain || row.isMeta) return;
      const body = row.message?.content;
      if (Array.isArray(body) && body.every(part => part?.type === "tool_result")) continue;
      text = typeof body === "string" ? body : body?.length === 1 && body[0]?.type === "text" ? body[0].text : "";
    } else if (providerId === "gemini") {
      const session = row?.$set?.sessionId ?? row?.sessionId;
      if (typeof row?.$rewindTo === "string" || row?.$set?.messages || (session && session !== resumeId)) return;
      const input = Array.isArray(row?.messages)
        ? row.messages.findLast((msg: any) => (msg?.type || msg?.role) === "user") : row;
      if ((input?.type || input?.role) !== "user") continue;
      at = Date.parse(input.timestamp);
      text = extractGeminiText(input);
      if (isGeminiSessionContextText(text)) return;
    } else if (providerId === "antigravity") {
      if (row?.parent_conversation_id || row?.parent_cascade_id) return;
      if (row?.type !== "USER_INPUT") continue;
      at = Date.parse(row.created_at);
      // 部分 Antigravity 客户端只记整秒，不能把该秒内的本轮输入误判为上一轮。
      if (typeof row.created_at === "string" && /T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(row.created_at))
        through = at + 999;
      text = extractUserRequest(row.content);
    } else if (providerId === "grok") {
      const { update, sessionId, _meta } = row?.params || row || {};
      if (update?.sessionUpdate === "rewind_marker") return;
      if (update?.sessionUpdate !== "user_message_chunk") continue;
      if (sessionId !== resumeId || row?.method === "_x.ai/session/update" || isHostTurnUpdate(update) || isHiddenFromScrollback(update)) return;
      at = Number(_meta?.turnStartMs || _meta?.agentTimestampMs);
      turnId = _meta?.promptId || update._meta?.promptId;
      text = update.content?.text;
      // 连续分块只在完整轮次号一致时拼接，不能把最后一个片段当成另一标签的整条输入。
      while (i > 0) {
        let previous;
        try { previous = JSON.parse(lines[--i]); } catch { return; }
        const prior = previous?.params || previous;
        const chunk = prior?.update;
        if (chunk?.sessionUpdate !== "user_message_chunk") break;
        if (!turnId || (prior._meta?.promptId || chunk._meta?.promptId) !== turnId || prior.sessionId !== resumeId
          || previous?.method === "_x.ai/session/update" || isHostTurnUpdate(chunk) || isHiddenFromScrollback(chunk)
          || typeof text !== "string" || typeof chunk.content?.text !== "string") return;
        text = chunk.content.text + text;
        if (text.length >= 4096) return;
      }
      if (i === 0 && Buffer.byteLength(tail) >= 128 * 1024) return;
    } else return;
    if (Number.isFinite(at) && typeof text === "string" && text.trim() && text.length <= 65536)
      return { at, ...(through ? { through } : {}), text: text.trim(), turnId: typeof turnId === "string" ? turnId : undefined };
    return;
  }
}
