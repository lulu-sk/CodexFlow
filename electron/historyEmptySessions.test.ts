// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { appendFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { scanEmptyHistorySessions, type EmptyHistoryScanSource } from "./historyEmptySessions";
import { findEmptyHistoryCandidates } from "./historyEmptySessionsWorker";

vi.mock("node:child_process", async (original) => ({
  ...await original<typeof import("node:child_process")>(),
  fork: vi.fn(),
}));

it("保留后台判空结果的顺序，只返回确认为空的现存会话", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "empty-history-test-"));
  /** 生成无需真实用户数据的索引摘要。 */
  const source = (name: string, providerId: EmptyHistoryScanSource["providerId"]): EmptyHistoryScanSource => ({
    id: name, title: name, filePath: path.join(root, name), providerId, date: 1,
  });
  const emptyGemini = source("session-empty.jsonl", "gemini");
  const nonEmpty = source("session-nonempty.jsonl", "gemini");
  const emptyCodex = source("rollout-2026-01-01T00-00-00-empty.jsonl", "codex");
  const malformed = source("rollout-2026-01-01T00-00-00-broken.jsonl", "codex");
  const missing = source("absent.jsonl", "gemini");
  const directory = source("directory.jsonl", "claude");
  try {
    await Promise.all([
      writeFile(emptyGemini.filePath, JSON.stringify({ id: "context", type: "user", content: [{ text: "<session_context>启动信息</session_context>" }] }) + "\n"),
      writeFile(nonEmpty.filePath, JSON.stringify({ id: "request", type: "user", content: [{ text: "示例请求" }] }) + "\n"),
      writeFile(emptyCodex.filePath, JSON.stringify({ type: "session_meta", payload: { id: "empty", cwd: "/workspace/project", source: "cli" } }) + "\n"),
      writeFile(malformed.filePath, "broken JSON\n"),
      mkdir(directory.filePath),
    ]);

    const candidates = await findEmptyHistoryCandidates([nonEmpty, emptyCodex, missing, emptyGemini, directory, malformed]);
    expect(candidates.map(({ id, providerId }) => [id, providerId])).toEqual([
      [emptyCodex.id, "codex"],
      [emptyGemini.id, "gemini"],
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("Grok 缺少更新日志时仅接受核对过的启动目录，零字节摘要也不能跳过检查", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "empty-grok-"));
  const source = { id: path.basename(root), title: "Grok", providerId: "grok" as const, date: 1, filePath: path.join(root, "summary.json") };
  const summary = { info: { id: source.id }, num_messages: 0, next_trace_turn: 0, chat_format_version: 1, num_chat_messages: 2, session_summary: "" };
  const system = { type: "system", content: "系统提示" };
  const reminder = { type: "user", synthetic_reason: "system_reminder", content: [{ type: "text", text: "<system-reminder>技能</system-reminder>" }] };
  const chat = path.join(root, "chat_history.jsonl");
  /** 在同一目录模拟不同的原始聊天记录。 */
  const writeChat = (second: unknown) => writeFile(chat, [system, second].map((row) => JSON.stringify(row)).join("\n"));
  try {
    await Promise.all([
      writeFile(source.filePath, JSON.stringify(summary)), writeChat(reminder),
      writeFile(path.join(root, "system_prompt.txt"), system.content),
      writeFile(path.join(root, "events.jsonl"), JSON.stringify({ type: "mcp_init_completed" })),
    ]);
    expect(await findEmptyHistoryCandidates([source])).toMatchObject([source]);
    for (const row of [{ type: "user", content: reminder.content }, { type: "assistant", content: "回答" },
      { ...reminder, content: [...reminder.content, { type: "image" }] }, { type: "tool" }]) {
      await writeChat(row);
      expect(await findEmptyHistoryCandidates([source])).toEqual([]);
    }
    await writeChat(reminder);
    for (const content of ["", "{", JSON.stringify({ ...summary, num_messages: 1 }), JSON.stringify({ ...summary, info: { id: "other" } })]) {
      await writeFile(source.filePath, content);
      expect(await findEmptyHistoryCandidates([source])).toEqual([]);
    }
    await writeFile(source.filePath, JSON.stringify(summary));
    const updates = path.join(root, "updates.jsonl");
    await writeFile(updates, "");
    expect(await findEmptyHistoryCandidates([source])).toMatchObject([source]);
    await appendFile(updates, JSON.stringify({ update: { sessionUpdate: "user_message_chunk", _meta: { hideFromScrollback: true } } }));
    expect(await findEmptyHistoryCandidates([source])).toEqual([]);
    await writeFile(updates, "");
    await mkdir(path.join(root, "subagents"));
    expect(await findEmptyHistoryCandidates([source])).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("Gemini 保留启动信息后的正文、图片、损坏行和被回退的消息", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "empty-gemini-"));
  const source = { id: "sample", title: "Gemini", providerId: "gemini" as const, date: 1, filePath: path.join(root, "session-example.jsonl") };
  const text = "<session_context>启动信息</session_context>";
  const context = { type: "user", id: "start", content: [{ text }] };
  const startup = [{ sessionId: "example", kind: "main" }, context, { type: "info", id: "info", content: "初始化" },
    { $set: { lastUpdated: "2026-01-01" } }].map((item) => JSON.stringify(item)).join("\n");
  try {
    await writeFile(source.filePath, startup);
    expect(await findEmptyHistoryCandidates([source])).toMatchObject([source]);
    for (const line of ["{", JSON.stringify(context), JSON.stringify({ ...context, content: text + "请求" }), JSON.stringify({ ...context, displayContent: "请求" }),
      JSON.stringify({ ...context, content: [{ inlineData: { mimeType: "image/png", data: "aGk=" } }] }),
      JSON.stringify({ ...context, content: "请求" }) + '\n{"$rewindTo":"start"}', '{"type":"unknown"}']) {
      await writeFile(source.filePath, startup + "\n" + line);
      expect(await findEmptyHistoryCandidates([source])).toEqual([]);
    }
    const legacy = { ...source, filePath: path.join(root, "session-old.json") };
    await writeFile(legacy.filePath, JSON.stringify({ sessionId: "old", messages: [context, { id: "notice", type: "warning", content: "通知" }] }));
    expect(await findEmptyHistoryCandidates([legacy])).toMatchObject([legacy]);
    await writeFile(legacy.filePath, JSON.stringify({ sessionId: "old", messages: [{ ...context, content: "请求" }] }));
    expect(await findEmptyHistoryCandidates([legacy])).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("Claude 保留摘要、排队正文、图片、工具记录和坏行，Antigravity 保留已有正文的会话", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "empty-check-"));
  const claude = { id: "test", title: "test", date: 1, providerId: "claude" as const, filePath: path.join(root, "test.jsonl") };
  const logs = path.join(root, "brain", "sample", ".system_generated", "logs");
  const agy = { ...claude, providerId: "antigravity" as const, filePath: path.join(logs, "transcript_full.jsonl") };
  try {
    for (const line of ["{", JSON.stringify({ type: "queue-operation", content: "排队正文" }),
      JSON.stringify({ type: "user", isCompactSummary: true, message: { content: "对话摘要" } }),
      ...["image", "tool_use"].map((type) => JSON.stringify({ type: "user", message: { content: [{ type }] } }))]) {
      await writeFile(claude.filePath, line);
      expect(await findEmptyHistoryCandidates([claude])).toEqual([]);
    }
    await mkdir(logs, { recursive: true });
    await writeFile(agy.filePath, "");
    expect(await findEmptyHistoryCandidates([agy])).toMatchObject([agy]);
    await writeFile(agy.filePath, JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", content: "<USER_REQUEST>请求</USER_REQUEST>" }));
    expect(await findEmptyHistoryCandidates([agy])).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("只发送待核验的摘要，重复请求共用一次后台扫描，退出后可重新扫描", async () => {
  const child = Object.assign(new EventEmitter(), { send: vi.fn(), kill: vi.fn() });
  vi.mocked(fork).mockReturnValueOnce(child as unknown as ReturnType<typeof fork>);
  const hidden: EmptyHistoryScanSource = { id: "empty", providerId: "gemini", title: "empty", filePath: "/workspace/empty.jsonl", date: 1 };
  const visible = { ...hidden, id: "visible", filePath: "/workspace/visible.jsonl", preview: "有内容" };
  const summaries = vi.fn(() => [hidden, visible]);
  const duplicate = vi.fn(() => []);

  const first = scanEmptyHistorySessions(summaries, "/workspace/cache");
  expect(scanEmptyHistorySessions(duplicate, "/workspace/cache")).toBe(first);
  expect(duplicate).not.toHaveBeenCalled();
  expect(child.send).toHaveBeenCalledWith({ sources: [hidden] }, expect.any(Function));
  child.emit("message", { ok: true, candidates: [] });
  child.emit("close");
  await expect(first).resolves.toEqual({ ok: true, candidates: [] });

  await expect(scanEmptyHistorySessions(() => [visible], "/workspace/cache")).resolves.toEqual({ ok: true, candidates: [] });
  expect(fork).toHaveBeenCalledTimes(1);
});

it("网络等待超时后返回按原顺序排列的已核验候选，并结束后台进程", async () => {
  vi.useFakeTimers();
  const child = Object.assign(new EventEmitter(), { send: vi.fn(), kill: vi.fn() });
  vi.mocked(fork).mockReturnValueOnce(child as unknown as ReturnType<typeof fork>);
  const remote = { id: "remote", providerId: "gemini" as const, title: "remote", filePath: "//server/share/remote.jsonl", date: 3 };
  const local = { ...remote, id: "local", title: "local", filePath: "/workspace/local.jsonl", date: 2 };
  const waiting = { ...remote, id: "waiting", filePath: "//server/share/waiting.jsonl", date: 1 };

  try {
    const result = scanEmptyHistorySessions(() => [remote, local, waiting], "/workspace/cache");
    child.emit("message", { networkProgress: [local] });
    await vi.advanceTimersByTimeAsync(2000);
    child.emit("message", { networkProgress: [remote] });
    await vi.advanceTimersByTimeAsync(2000);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toEqual({ ok: true, candidates: [remote, local], networkIncomplete: true });
    expect(child.kill).toHaveBeenCalledOnce();
  } finally {
    child.emit("close");
    vi.useRealTimers();
  }
});
