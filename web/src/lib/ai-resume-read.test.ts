// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import type { HistoryAPI, HistoryMessage, HistorySummary } from "@/types/host";
import { readLastHistoryReply } from "./ai-resume-read";

const row: HistorySummary = { providerId: "codex", id: "session", title: "校对", filePath: "session.jsonl", date: 1 };
const answer: HistoryMessage = { role: "assistant", phase: "final_answer", content: [
  { type: "output_text", text: "结论" }, { type: "meta", text: "思考" }, { type: "text", text: "补充" },
  { type: "text", text: "规则", tags: ["developer"] }, { type: "tool_call", text: "命令" },
] };
const ignored: HistoryMessage[] = [
  { ...answer, phase: "commentary" }, { ...answer, phase: "analysis" }, { ...answer, role: "user" },
  { role: "assistant", content: [{ type: "text", text: "后台任务", background: "scheduled" }] },
  { role: "assistant", content: [{ type: "output_text", text: "提问", interaction: "pending" }] },
  { role: "assistant", content: [{ type: "tool_result", text: "工具回执" }] },
];

it.each(["codex", "claude"] as const)("%s 跳过过程消息，按原始序号只取最后一条正文并释放快照", async providerId => {
  const view = { messageKey: "answer", originalIndex: 8, message: answer };
  const placeholder = { ...view, message: { ...answer, bodyPending: true, content: [{ type: "output_text", text: "…" }] } };
  const history = {
    detailOpen: vi.fn().mockResolvedValue({ ok: true, value: { token: "snapshot", id: row.id } }),
    detailQuery: vi.fn().mockResolvedValue({ ok: true, value: { queryId: "query", views: [
      { ...view, originalIndex: 1 }, placeholder, ...ignored.map(message => ({ message })),
    ] } }),
    detailPage: vi.fn().mockResolvedValue({ ok: true, value: [view] }),
    detailClose: vi.fn(),
  };
  expect(await readLastHistoryReply(history as unknown as HistoryAPI, { ...row, providerId })).toEqual({ text: "结论\n补充" });
  expect(history.detailPage).toHaveBeenCalledTimes(1);
  expect(history.detailPage).toHaveBeenCalledWith(expect.objectContaining({ token: "snapshot", queryId: "query", indices: [8] }));
  expect(history.detailClose).toHaveBeenCalledWith({ token: "snapshot" });
});

it("来源变化、旧快照或正文页错位均不返回内容或错误路径", async () => {
  for (const snapshot of [{ id: "other" }, { staleReason: "details.jsonl" }, { skippedLines: 1 }, {}]) {
    const history = {
      detailOpen: vi.fn().mockResolvedValue({ ok: true, value: { token: "snapshot", id: row.id, ...snapshot } }),
      detailQuery: vi.fn().mockResolvedValue({ ok: true, value: { queryId: "query", views: [{ originalIndex: 6, message: answer }] } }),
      detailPage: vi.fn().mockResolvedValue({ ok: true, value: [{ originalIndex: 7, message: answer }] }),
      detailClose: vi.fn(),
    };
    await expect(readLastHistoryReply(history as unknown as HistoryAPI, row)).rejects.toThrow("Cannot verify the last history reply");
    expect(history.detailClose).toHaveBeenCalledTimes(1);
  }
});

it("无分页的引擎强制重读，校验来源，截断时不切开表情", async () => {
  const session = { ...row, providerId: "gemini" as const, resumeId: "original" };
  const read = vi.fn();
  const history = { read } as unknown as HistoryAPI;
  read.mockResolvedValueOnce({ ...session, messages: ignored });
  expect(await readLastHistoryReply(history, session)).toEqual({ text: null });
  expect(read).toHaveBeenCalledWith({ filePath: row.filePath, providerId: "gemini", forceParse: true });
  const prefix = "文".repeat(4095);
  read.mockResolvedValueOnce({ ...session, messages: [{ role: "assistant", content: [{ type: "text", text: prefix + "🌸" }] }, ...ignored] });
  expect(await readLastHistoryReply(history, session)).toEqual({ text: prefix, truncated: true });
  read.mockResolvedValueOnce({ ...session, resumeId: "other", messages: [answer] }).mockRejectedValueOnce(new Error("details.jsonl"));
  await expect(readLastHistoryReply(history, session)).rejects.toThrow("Cannot verify the last history reply");
  await expect(readLastHistoryReply(history, session)).rejects.toThrow(/^Cannot verify the last history reply$/);
});
