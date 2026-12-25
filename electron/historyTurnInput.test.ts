// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readHistoryTurnInput } from "./historyTurnInput";
import { SessionOwnership } from "./sessionOwnership";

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
  const skill = { type: "skill", name: "sample" };
  for (const [thread_id, parts, valid] of [
    ["session", content, true], ["other", content, false], ["session", [...content, { type: "image" }], false],
    ["session", [skill, ...content], true], ["other", [...content, skill], false], ["session", [skill], false],
    ["session", [...content, skill, ...content], false], ["session", [...content, skill, { type: "image" }], false],
  ] as const) {
    const event = { type: "event_msg", timestamp, payload: { type: "item_completed", thread_id, turn_id: "turn",
      item: { type: "UserMessage", content: parts } } };
    await writeFile(filePath, body + JSON.stringify(event) + "\n");
    // 每个用例都重写同一段追加内容，增量读取须从相同位置开始。
    expect(await readHistoryTurnInput(session, valid ? { ...cursor } : undefined)).toEqual(valid ? { at, text: "追加输入", turnId: "turn" } : undefined);
  }
});

it("Codex 尾部回读跳过标明来源的技能说明，保留用户自己写的同形文本", async () => {
  const filePath = path.join(root, "rollout.jsonl");
  const session = { providerId: "codex", filePath, resumeId: "session" };
  const prompt = "$sample 请处理";
  const event = { type: "event_msg", timestamp, payload: { type: "item_completed", thread_id: "session", turn_id: "turn",
    item: { type: "UserMessage", content: [{ type: "text", text: prompt }, { type: "skill", name: "sample" }] } } };
  const instructions = "<skill>示例说明</skill>";
  for (const kind of ["skills.selected_skill_instructions", "user.text"]) {
    const message = { type: "response_item", timestamp, payload: { type: "message", role: "user",
      content: [{ type: "input_text", text: instructions }], internal_chat_message_metadata_passthrough: { content_item_kinds: [kind] } } };
    await writeFile(filePath, [event, message].map(row => JSON.stringify(row)).join("\n"));
    expect(await readHistoryTurnInput(session)).toEqual(kind === "user.text"
      ? { at, text: instructions, turnId: undefined } : { at, text: prompt, turnId: "turn" });
  }
});

it("Claude 首问后有大型请求和附件记录时仍在有限尾部核对正文", async () => {
  const filePath = path.join(root, "session.jsonl");
  const session = { providerId: "claude", filePath, resumeId: "session" };
  const input = { sessionId: "session", type: "user", message: { content: text }, timestamp };
  const attachment = { type: "attachment", content: "x".repeat(68 * 1024) };
  const rows = [input, { type: "api-request-shape", content: "y".repeat(60 * 1024) }, attachment, attachment];
  await writeFile(filePath, rows.map(row => JSON.stringify(row)).join("\n"));
  expect(await readHistoryTurnInput(session, {})).toMatchObject({ text, at });
  await writeFile(filePath, [...rows, attachment].map(row => JSON.stringify(row)).join("\n"));
  expect(await readHistoryTurnInput(session, {})).toBeUndefined();
});

const command = "/sample " + text;
const claudeEcho = "<command-message>sample</command-message>\n<command-name>/sample</command-name>";
const claudeCommand = { type: "user", sessionId: "session", rowSource: "local", promptId: "turn", timestamp,
  turnPromptId: "turn", uuid: "cmd", message: { content: claudeEcho + "\n<command-args>" + text + "</command-args>" } };
const claudeSkill = { type: "user", sessionId: "session", rowSource: "local", promptId: "turn", parentUuid: "cmd",
  isMeta: true, turnCompanion: true, timestamp: new Date(at + 10).toISOString(), message: { content: [{ type: "text", text }] } };
const { rowSource: _rowSource, ...claudeCommandBase } = claudeCommand;
const claudeHumanCommand = { ...claudeCommandBase, origin: { kind: "human" }, turnOrigin: "human" };
it("Claude 首轮只有技能命令时索引保留预览，未配对和工具调用仍不算用户输入", async () => {
  const filePath = path.join(root, "session.jsonl");
  for (const companion of [claudeSkill, { ...claudeSkill, parentUuid: "other" }, { ...claudeSkill, sourceToolUseID: "tool" }]) {
    await writeFile(filePath, [claudeCommand, companion].map(row => JSON.stringify(row)).join("\n"));
    const summary = await parseClaudeSessionFile(filePath, await stat(filePath), { summaryOnly: true });
    expect(summary.preview).toBe(companion === claudeSkill ? command : undefined);
  }
});

it("Claude 新版真人命令单行即可预览，插件、手写和来源矛盾的同形记录不算", async () => {
  const filePath = path.join(root, "session.jsonl");
  const { turnOrigin: _turnOrigin, ...withoutTurnOrigin } = claudeHumanCommand;
  for (const [record, preview] of [
    [claudeHumanCommand, command], [withoutTurnOrigin, command],
    [{ ...claudeHumanCommand, origin: { kind: "plugin" }, turnOrigin: "system" }, undefined],
    [{ ...claudeHumanCommand, turnOrigin: "system" }, undefined],
    [{ ...claudeHumanCommand, promptSource: "typed" }, undefined],
    [{ ...claudeHumanCommand, rowSource: "harness" }, undefined],
    [{ ...claudeCommand, origin: { kind: "plugin" } }, undefined],
    [{ ...claudeHumanCommand, isSidechain: true }, undefined],
    [{ ...claudeHumanCommand, sourceToolUseID: "tool" }, undefined],
    [{ ...claudeHumanCommand, message: { ...claudeHumanCommand.message, isMeta: true } }, undefined],
    [{ ...claudeHumanCommand, message: { ...claudeHumanCommand.message, promptSource: "system" } }, undefined],
    [claudeCommandBase, undefined],
  ] as const) {
    await writeFile(filePath, JSON.stringify(record) + "\n" + JSON.stringify(claudeSkill));
    expect((await parseClaudeSessionFile(filePath, await stat(filePath), { summaryOnly: true })).preview).toBe(preview);
  }
});

const geminiSkill = { type: "user", timestamp, content: [{ text }], displayContent: [{ text: "/sample " }, { text }] };
const grokInput = { sessionId: "session", _meta: { agentTimestampMs: at }, update: { sessionUpdate: "user_message_chunk",
  _meta: { interjection: true }, content: { type: "text", text: "<user_query>\n" + command + "\n</user_query>", _meta: { displayText: command } } } };

it.each([
  ["claude", "session.jsonl", [claudeCommand, claudeSkill], claudeCommand.message.content],
  ["claude", "session.jsonl", [claudeHumanCommand, claudeSkill], claudeCommand.message.content],
  ["gemini", "chat.jsonl", [geminiSkill], text],
  ["grok", "updates.jsonl", [{ method: "session/update", params: grokInput }], grokInput.update.content.text],
  ["antigravity", "brain/session/.system_generated/logs/transcript_full.jsonl", [{ type: "USER_INPUT", source: "USER_EXPLICIT",
    created_at: timestamp, content: "<USER_REQUEST>" + command + "</USER_REQUEST><skill>" + text + "</skill>" }], text],
] as const)("%s 双开时只关联输入技能命令的标签，另一标签恰好输入了处理后的内容", async (providerId, file, rows, other) => {
  const filePath = path.join(root, file);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, rows.map(row => JSON.stringify(row)).join("\n"));
  const deliveries: number[] = [];
  const ledger = new SessionOwnership((owner, event) => { if (event.binding === "session") deliveries.push(owner); });
  ledger.open("skill", "a", providerId, [root], 1);
  ledger.open("other", "b", providerId, [root], 2);
  ledger.action(1, "skill", "start", at - 1, command);
  ledger.action(2, "other", "start", at - 1, other);
  await ledger.observe([{ providerId, filePath, resumeId: "session", dirKey: root, date: at + 10 }], readHistoryTurnInput);
  expect(deliveries).toEqual([1]);
});

it.each([["旧版", claudeCommand], ["新版", claudeHumanCommand]])("Claude %s只还原同轮配对的技能命令，保留无参数、多行、手写标签和分批落盘的原文", async (_name, claudeCommand) => {
  const filePath = path.join(root, "session.jsonl");
  const session = { providerId: "claude", filePath, resumeId: "session" };
  for (const args of ["", "第一行\n<one> & value"]) {
    const content = claudeEcho + (args && "\n<command-args>" + args + "</command-args>");
    const parent = { ...claudeCommand, message: { content } };
    await writeFile(filePath, JSON.stringify({ ...parent, promptSource: "typed" }));
    expect(await readHistoryTurnInput(session)).toMatchObject({ at, text: content });
    const cursor = {};
    const line = JSON.stringify(parent) + "\n";
    await writeFile(filePath, line);
    expect(await readHistoryTurnInput(session, cursor)).toBeUndefined();
    await writeFile(filePath, line + JSON.stringify(claudeSkill));
    expect(await readHistoryTurnInput(session, cursor)).toEqual({ at, text: ("/sample " + args).trim(), turnId: "turn" });
  }
  for (const invalid of [{ sessionId: "other" }, { isSidechain: true }, { parentUuid: "other" }, { promptId: "other" },
    { turnCompanion: false }, { sourceToolUseID: "tool" }]) {
    await writeFile(filePath, JSON.stringify(claudeCommand) + "\n" + JSON.stringify({ ...claudeSkill, ...invalid }));
    expect(await readHistoryTurnInput(session)).toBeUndefined();
  }
  // 插件命令只写入一半时，也不能把标签原文交给恰好输入同样文字的标签。
  await writeFile(filePath, JSON.stringify({ ...claudeCommand, origin: { kind: "plugin" } }));
  expect(await readHistoryTurnInput(session)).toBeUndefined();
  for (const invalid of [{ promptSource: "typed" }, { turnPromptId: "other" }, { timestamp: undefined }, { isSidechain: true },
    { origin: { kind: "plugin" } }, { turnOrigin: "system" }, { rowSource: "harness" },
    { message: { content: claudeEcho.replace("/sample", "/other") } }]) {
    await writeFile(filePath, JSON.stringify({ ...claudeCommand, ...invalid }) + "\n" + JSON.stringify(claudeSkill));
    expect(await readHistoryTurnInput(session)).toBeUndefined();
  }
});

it("Grok 单段技能读原文，不能拿定时任务、合并队列或残缺原文来匹配", async () => {
  const filePath = path.join(root, "updates.jsonl");
  const session = { providerId: "grok", filePath, resumeId: "session" };
  const skill = { displayText: command, displayAsSkill: true };
  for (const [extra, expected] of [[{}, command], [{ displayText: "" }, undefined], [{ displayAsCron: true }, undefined],
    [{ combinedDisplayTexts: [command, text] }, undefined]] as const) {
    const content = { type: "text", text: "展开的说明", _meta: { ...skill, ...extra } };
    await writeFile(filePath, JSON.stringify({ ...grokInput, update: { sessionUpdate: "user_message_chunk", content } }));
    expect((await readHistoryTurnInput(session))?.text).toBe(expected);
  }
});

it("Grok 旧版技能说明只配对同一轮次的命令，保留命令时间且不混入正文", async () => {
  const filePath = path.join(root, "updates.jsonl");
  const session = { providerId: "grok", filePath, resumeId: "session" };
  const first = { ...grokInput, update: { sessionUpdate: "user_message_chunk", _meta: { promptIndex: 0 },
    content: { type: "text", text: "<command-name>sample</command-name>\n<command-message>/sample</command-message>\n<command-args>" + text + "</command-args>",
      _meta: { displayText: command, displayAsSkill: true } } } };
  const second = { ...first, _meta: { agentTimestampMs: at + 10 }, update: { ...first.update, content: { type: "text", text } } };
  await writeFile(filePath, [first, second].map(row => JSON.stringify(row)).join("\n"));
  expect(await readHistoryTurnInput(session)).toMatchObject({ at, text: command });
  for (const invalid of [{ sessionId: "other" }, { method: "_x.ai/session/update" }, { _meta: { promptId: "other", agentTimestampMs: at } }]) {
    await writeFile(filePath, JSON.stringify({ ...first, ...invalid }) + "\n" + JSON.stringify(second));
    expect(await readHistoryTurnInput(session)).toBeUndefined();
  }
  for (const invalid of [{ _meta: { promptIndex: 1 } }, { _meta: { promptIndex: 0, hostTurn: true } },
    { _meta: { promptIndex: 0, hideFromScrollback: true } }, { content: grokInput.update.content }, { content: { type: "image" } }]) {
    await writeFile(filePath, JSON.stringify(first) + "\n" + JSON.stringify({ ...second, update: { ...second.update, ...invalid } }));
    expect(await readHistoryTurnInput(session)).toBeUndefined();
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

it("Gemini 优先用技能调用原文，残缺回显、工具结果和自动上下文都不能改用展开后的正文", async () => {
  const filePath = path.join(root, "chat.json");
  const session = { providerId: "gemini", filePath, resumeId: "session" };
  const record = { ...geminiSkill, displayContent: "/sample", content: "Use the skill sample" };
  await writeFile(filePath, JSON.stringify({ sessionId: "session", messages: [record] }));
  expect(await readHistoryTurnInput(session)).toMatchObject({ at, text: "/sample" });
  for (const invalid of [{ displayContent: "" }, { displayContent: ["/sample", { inlineData: {} }] },
    { content: [{ functionResponse: {} }] }, { content: "<session_context>自动</session_context>" },
    { displayContent: "<session_context>自动</session_context>" }]) {
    await writeFile(filePath, JSON.stringify({ messages: [record, { ...record, ...invalid }] }));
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
