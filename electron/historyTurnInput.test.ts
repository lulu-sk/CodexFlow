// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readHistoryTurnInput } from "./historyTurnInput";

let root: string;
const timestamp = "2026-01-01T00:00:00Z";
const at = Date.parse(timestamp);
const text = "这次提交";
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "history-input-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("Codex 只读取本轮原始用户事件，长输入保持完整", async () => {
  const filePath = path.join(root, "rollout.jsonl");
  const prompt = text.repeat(2048);
  const rows = [{ type: "turn_context", payload: { turn_id: "turn" } },
    { type: "event_msg", timestamp, payload: { type: "user_message", message: prompt } }];
  await writeFile(filePath, rows.map(row => JSON.stringify(row)).join("\n"));
  expect(await readHistoryTurnInput({ providerId: "codex", filePath, resumeId: "session" })).toEqual({ text: prompt, at, turnId: "turn" });
});

it("Codex 兼容新版用户消息及追加事件，拒绝其他会话和不完整附件", async () => {
  const filePath = path.join(root, "rollout.jsonl");
  const session = { providerId: "codex", filePath, resumeId: "session" };
  const cursor = {};
  const context = { type: "event_msg", payload: { type: "task_started", turn_id: "turn" } };
  const message = { type: "response_item", timestamp, payload: { role: "user", type: "message", content: [{ type: "input_text", text }] } };
  const body = [context, message].map(row => JSON.stringify(row) + "\n").join("");
  await writeFile(filePath, body);
  expect(await readHistoryTurnInput(session, cursor)).toEqual({ at, text, turnId: "turn" });
  const content = [{ type: "text", text: "追加输入" }];
  for (const [thread_id, parts, valid] of [["session", content, true], ["other", content, false], ["session", [...content, { type: "image" }], false]] as const) {
    const event = { type: "event_msg", timestamp, payload: { type: "item_completed", thread_id, turn_id: "turn",
      item: { type: "UserMessage", content: parts } } };
    await writeFile(filePath, body + JSON.stringify(event) + "\n");
    expect(await readHistoryTurnInput(session, valid ? cursor : undefined)).toEqual(valid ? { at, text: "追加输入", turnId: "turn" } : undefined);
  }
});

it("Grok 不把分块末尾、隐藏上下文或无法区分的连续输入当作本轮输入", async () => {
  const filePath = path.join(root, "updates.jsonl");
  const session = { providerId: "grok", filePath, resumeId: "session" };
  /** 按实际通知的轮次号构造一个用户输入片段。 */
  const chunk = (text: string, promptId: string, hidden = false) => JSON.stringify({ method: "session/update", params: {
    sessionId: "session", _meta: { turnStartMs: at, promptId },
    update: { sessionUpdate: "user_message_chunk", content: { text, _meta: { hideFromScrollback: hidden } } },
  } });
  await writeFile(filePath, [chunk("请", "t"), chunk("处理", "t")].join("\n"));
  expect(await readHistoryTurnInput(session)).toEqual({ text: "请处理", at, turnId: "t" });
  for (const first of [chunk("请", "other"), chunk("上下文", "t", true)]) {
    await writeFile(filePath, [first, chunk("处理", "t")].join("\n"));
    expect(await readHistoryTurnInput(session)).toBeUndefined();
  }
});

it("Gemini 多行 JSON 只认完整会话的最后一条用户输入", async () => {
  const filePath = path.join(root, "chat.json");
  const session = { providerId: "gemini", filePath, resumeId: "session" };
  const data = JSON.stringify({ sessionId: session.resumeId, messages: [
    { type: "user", content: "上一轮", timestamp },
    { type: "user", content: [{ text }], timestamp },
    { type: "gemini", content: "回复", timestamp },
  ] }, null, 2);
  await writeFile(filePath, data);
  expect(await readHistoryTurnInput(session, { offset: 10 })).toMatchObject({ text, at });
  expect(await readHistoryTurnInput({ ...session, resumeId: "other" })).toBeUndefined();
  await writeFile(filePath, data.slice(0, -1));
  expect(await readHistoryTurnInput(session)).toBeUndefined();
});

it.each([
  ["gemini", "chat.jsonl", { type: "user", content: [{ text }], timestamp }, { $rewindTo: "first" }],
  ["claude", "session.jsonl", { sessionId: "session", type: "user", message: { content: text }, timestamp }, { type: "user", isSidechain: true }],
  ["grok", "updates.jsonl", { params: { sessionId: "session", _meta: { turnStartMs: at, promptId: "turn" },
    update: { sessionUpdate: "user_message_chunk", content: { text } } } }, { update: { sessionUpdate: "rewind_marker" } }],
  ["antigravity", "brain/session/.system_generated/logs/transcript_full.jsonl",
    { type: "USER_INPUT", content: "<USER_REQUEST>" + text + "</USER_REQUEST>附加内容", created_at: timestamp }, { parent_conversation_id: "parent" }],
] as const)("%s 只用有明确轮次时间的用户输入，撤回、子代理和半行不回退", async (providerId, file, good, bad) => {
  const filePath = path.join(root, file);
  await mkdir(path.dirname(filePath), { recursive: true });
  const session = { providerId, filePath, resumeId: "session" };
  const line = JSON.stringify(good) + "\n";
  await writeFile(filePath, line);
  expect(await readHistoryTurnInput(session)).toMatchObject({ text, at, ...(providerId === "grok" ? { turnId: "turn" } : {}) });
  for (const suffix of [JSON.stringify(bad), '{"type":']) {
    await writeFile(filePath, line + suffix);
    expect(await readHistoryTurnInput(session)).toBeUndefined();
  }
});
