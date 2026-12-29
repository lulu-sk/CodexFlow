// SPDX-License-Identifier: Apache-2.0
import type { HistoryAPI, HistoryMessage, HistorySummary } from "@/types/host";

/** 兼容未标注输出阶段的旧记录，只留普通助手正文。 */
function replyText(message: HistoryMessage): string {
  if (message.role !== "assistant" || message.phase && message.phase !== "final_answer") return "";
  return message.content.filter(item => (item.type === "output_text" || item.type === "text")
    && !item.interaction && !item.background && !item.tags?.includes("developer")).map(item => item.text).join("\n").trim();
}

/** 有分页索引时只取最后一条回复的正文，旧快照和不完整记录不能冒充最新回复。 */
export async function readLastHistoryReply(history: HistoryAPI, row: HistorySummary): Promise<{ text: string | null; truncated?: true }> {
  const { filePath, providerId } = row;
  let text = "";
  try {
    if (providerId === "codex" || providerId === "claude") {
      const opened = await history.detailOpen({ filePath, providerId, requestId: crypto.randomUUID() });
      if (!opened.ok) throw Error();
      const { token, id, staleReason, skippedLines } = opened.value;
      try {
        if (id !== row.id || staleReason || skippedLines) throw Error();
        const result = await history.detailQuery({ token, requestId: crypto.randomUUID(),
          query: { filter: { output_text: true, text: true, developer: false }, search: "", mode: "message" } });
        if (!result.ok) throw Error();
        const { queryId, views } = result.value;
        for (let i = views.length - 1; i >= 0; i--) {
          const view = views[i];
          if (!replyText(view.message)) continue;
          const page = await history.detailPage({ token, queryId, indices: [view.originalIndex], requestId: crypto.randomUUID() });
          const item = page.ok && page.value[0];
          if (!item || item.originalIndex !== view.originalIndex || item.messageKey !== view.messageKey || item.message.bodyPending) throw Error();
          text = replyText(item.message);
          if (!text) throw Error();
          break;
        }
      } finally { await history.detailClose({ token }); }
    } else {
      const details = await history.read({ filePath, providerId, forceParse: true });
      if (details.providerId !== providerId || details.id !== row.id || details.skippedLines
        || "resumeId" in details && details.resumeId !== row.resumeId) throw Error();
      for (let i = details.messages.length - 1; i >= 0 && !text; i--) text = replyText(details.messages[i]);
    }
  } catch {
    throw new Error("Cannot verify the last history reply");
  }
  if (text.length > 4096) return { text: text.slice(0, 4096).replace(/[\ud800-\udbff]$/, ""), truncated: true };
  return { text: text || null };
}
