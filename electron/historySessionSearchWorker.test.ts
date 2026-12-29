// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Compressor } from "zstd-napi";
import { HISTORY_SESSION_SEARCH_LIMIT } from "./agentSessions/shared/sessionSearch";
import { HistoryBodyIndex } from "./historySessionSearchWorker";
import * as historyBodyText from "./historySessionSearchText";
import type { SessionSearchSource } from "./historySessionSearch";

let root: string;
let dbPath: string;
let index: HistoryBodyIndex;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "history-search-fixture-"));
  dbPath = path.join(root, "local-index.sqlite");
  index = new HistoryBodyIndex(dbPath);
});

afterEach(() => {
  index.close();
  fs.rmSync(root, { recursive: true });
});

/** 使用各引擎的真实文件布局创建隔离夹具。 */
function records(file: string, values: unknown[]): string {
  const fullPath = path.join(root, file);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, values.map((value) => JSON.stringify(value)).join("\n") + "\n", "utf8");
  return fullPath;
}

/** 生成 Codex 用户或助手的正文记录。 */
function message(text: string, role = "assistant") {
  return { type: "response_item", payload: { type: "message", role, content: [{ type: "text", text }] } };
}

/** 仅在夹具提交变更时驱动后台队列，普通查询只读。 */
async function search(query: string, options?: { sources: SessionSearchSource[]; catalogue?: string[] }) {
  if (options) {
    let offset = 0;
    do {
      const batch = await index.sync({ dbPath, sources: options.sources.slice(offset), catalogue: offset ? undefined : options.catalogue });
      expect(batch.failed).toEqual([]);
      if (options.sources.length) expect(batch.processed).toBeGreaterThan(0);
      offset += batch.processed;
    } while (offset < options.sources.length);
  }
  return index.search({ dbPath, query, sources: options?.sources });
}

it("在空白应用档案自行建索引，按字面匹配长短词、符号和跨块文本", async () => {
  const codex = records("main.jsonl", [
    message("<user_instructions>hidden-context</user_instructions>\n请查项目正文关键词", "user"),
    message('ÉCLAIR example"value literal[?]*'),
    message(`${"内容".repeat(8190)}chunkseam`),
    { type: "response_item", payload: { type: "function_call_output", output: "hidden-tool" } },
    { type: "event_msg", payload: { type: "agent_message", message: "旧版答复" } },
  ]);
  const other = records("other.jsonl", [message("other-scope")]);
  const scope: SessionSearchSource[] = [{ providerId: "codex", filePath: other }, { providerId: "codex", filePath: codex }];
  expect(await search("正文关键词", { sources: scope })).toEqual({ positions: [1], status: "ready" });
  for (const query of ["正文", 'example"value', "éclair", "literal[?]*", "chunkseam", "旧版答复"])
    expect(await search(query)).toEqual({ positions: [1], status: "ready" });
  for (const query of ["hidden-context", "hidden-tool"])
    expect(await search(query)).toEqual({ positions: [], status: "ready" });
  expect(await search("other-scope", { sources: [scope[1]] })).toEqual({ positions: [], status: "ready" });
});

it("联动多词只在同一会话内跨消息匹配，返回围绕命中词的短片段", async () => {
  const sources: SessionSearchSource[] = [
    { providerId: "codex", filePath: records("first.jsonl", [message("输入法")]) },
    { providerId: "codex", filePath: records("second.jsonl", [message("遮挡")]) },
    { providerId: "codex", filePath: records("both.jsonl", [message("遮挡"), message("前".repeat(90) + "输入法" + "后".repeat(90))]) },
  ];
  expect(await search("遮挡 输入法", { sources })).toEqual({ positions: [], status: "ready" });
  const result = index.search({ dbPath, query: { terms: ["输入法", "遮挡"], missing: { 1: ["遮挡"] } } });
  expect(result).toMatchObject({ positions: [1, 2], status: "ready", snippets: { 1: "遮挡", 2: expect.stringContaining("输入法") } });
  expect(result.snippets?.[2].length).toBeLessThanOrEqual(64);
});

it("Codex 超大记录之后的正文仍可搜索，并提示结果不完整", async () => {
  const filePath = records("large.jsonl", [message("前文")]);
  fs.appendFileSync(filePath, Buffer.alloc(32 * 1024 * 1024 + 1, "x"));
  fs.appendFileSync(filePath, "\n" + JSON.stringify(message("后文")) + "\n");
  const sources: SessionSearchSource[] = [{ providerId: "codex", filePath }];
  expect(await search("后文", { sources })).toEqual({ positions: [0], status: "partial" });
});

it("重开后复用未变更会话，更新或删除只影响对应会话", async () => {
  const active = records("active.jsonl", [message(`old message ${"x".repeat(40_000)} old tail`)]);
  const retained = records("retained.jsonl", [message("stable message")]);
  const sources: SessionSearchSource[] = [active, retained].map((filePath) => ({ providerId: "codex", filePath }));
  expect(await search("message", { sources })).toEqual({ positions: [0, 1], status: "ready" });
  index.close();
  index = new HistoryBodyIndex(dbPath);
  const parse = vi.spyOn(historyBodyText, "indexHistoryBodyText");
  try {
    expect(await search("stable", { sources })).toEqual({ positions: [1], status: "ready" });
    expect(parse).not.toHaveBeenCalled();
  } finally { parse.mockRestore(); }
  records("active.jsonl", [message("replacement body")]);
  expect(await search("old message")).toMatchObject({ positions: [], status: "indexing", stale: [0] });
  expect(await search("replacement body", { sources })).toEqual({ positions: [0], status: "ready" });
  expect(await search("old tail")).toEqual({ positions: [], status: "ready" });
  fs.unlinkSync(active);
  expect(await search("replacement body", { sources: [sources[1]], catalogue: [retained] })).toEqual({ positions: [], status: "ready" });
  const SQLite = require("better-sqlite3");
  const db = new SQLite(dbPath, { readonly: true });
  try {
    expect(db.prepare("SELECT path FROM sources").pluck().all()).toEqual([retained]);
    expect(db.prepare("SELECT text FROM body_text").pluck().all()).toEqual(["stable message"]);
  } finally { db.close(); }
});

it.each(["余量不足", "写入时磁盘满"])("%s时仍搜到已索引的会话，腾出空间后继续", async (failure) => {
  const cached: SessionSearchSource = { providerId: "codex", filePath: records("cached.jsonl", [message("已有正文")]) };
  const added: SessionSearchSource = { providerId: "codex", filePath: records("added.jsonl", [message("新增正文")]) };
  const volume = { ...fs.statfsSync(root), bsize: 4096, bavail: 262144 };
  const disk = vi.spyOn(fs, "statfsSync").mockReturnValue(volume);
  const parse = vi.spyOn(historyBodyText, "indexHistoryBodyText");
  try {
    expect(await search("正文", { sources: [cached] })).toEqual({ positions: [0], status: "ready" });
    index.close();
    index = new HistoryBodyIndex(dbPath);
    if (failure === "余量不足") disk.mockReturnValue({ ...volume, bavail: 127999 });
    else parse.mockRejectedValueOnce(Object.assign(new Error("磁盘已满"), { code: "SQLITE_FULL" }));
    const sources = [added, cached];
    expect(await index.sync({ dbPath, sources })).toMatchObject({ processed: 0, lowDisk: true });
    expect(index.search({ dbPath, query: "正文", sources })).toMatchObject({ positions: [1], status: "indexing" });
    disk.mockReturnValue(volume);
    expect(await search("正文", { sources })).toEqual({ positions: [0, 1], status: "ready" });
  } finally {
    disk.mockRestore();
    parse.mockRestore();
  }
});

it("独立连接立即读到队尾缓存，排序变化、写入和重启不让进度归零", async () => {
  const cached: SessionSearchSource = { providerId: "codex", filePath: records("cached.jsonl", [message("缓存命中")]) };
  const newer: SessionSearchSource = { providerId: "codex", filePath: records("new.jsonl", [message("新增命中")]) };
  await index.sync({ dbPath, sources: [cached] });
  const sources = [newer, ...Array.from({ length: 80 }, (_, i) => ({ providerId: "codex" as const, filePath: path.join(root, String(i)) })), cached];
  const reader = new HistoryBodyIndex(dbPath, true);
  const parse = vi.spyOn(historyBodyText, "indexHistoryBodyText");
  try {
    expect(reader.search({ dbPath, query: "缓存命中", sources })).toEqual({
      positions: [81], status: "indexing", progress: { processed: 1, total: 82 },
    });
    expect(reader.search({ dbPath, query: "命中", sources: [cached] })).toEqual({ positions: [0], status: "ready" });
    expect(parse).not.toHaveBeenCalled();
    const write = index.sync({ dbPath, sources: [newer] });
    expect(reader.search({ dbPath, query: "命中", sources })).toMatchObject({ positions: [81] });
    await write;
    expect(reader.search({ dbPath, query: "命中" })).toMatchObject({ positions: [0, 81], progress: { processed: 2, total: 82 } });
    expect(parse).toHaveBeenCalledOnce();
  } finally { parse.mockRestore(); reader.close(); }
});

it("旧版正文在升级完成前不可命中，升级只重写旧版本", async () => {
  const sources: SessionSearchSource[] = ["old", "current"].map((name) => ({
    providerId: "codex", filePath: records(name + ".jsonl", [message("共同关键词")]),
  }));
  await search("共同关键词", { sources });
  const SQLite = require("better-sqlite3");
  const db = new SQLite(dbPath);
  try { db.prepare("UPDATE sources SET signature = 'legacy' WHERE path = ?").run(sources[0].filePath); }
  finally { db.close(); }
  expect(index.search({ dbPath, query: "共同关键词", sources })).toEqual({
    positions: [1], status: "indexing", progress: { processed: 1, total: 2, upgrading: true },
  });
  expect(await index.sync({ dbPath, sources })).toMatchObject({ written: 1 });
  expect(index.search({ dbPath, query: "共同关键词" })).toEqual({ positions: [0, 1], status: "ready" });
});

it("Codex 只索引异步回答正文，排除回执、结构字段和保密答案", async () => {
  const filePath = records("async.jsonl", [
    { type: "response_item", payload: { type: "function_call", name: "request_user_input_async", call_id: "secret",
      arguments: '{"questions":[{"title":"口令","isSecret":true}]}' } },
    { type: "response_item", payload: { type: "function_call_output", call_id: "secret", output: '{"accepted":true}' } },
    message('<send_user_message_question_reply>[{"questionItemId":"secret","question":"口令","answer":"保密内容"},{"questionItemId":"public","question":"选哪项","answer":"公开答复"}]</send_user_message_question_reply>', "user"),
  ]);
  expect(await search("公开答复", { sources: [{ providerId: "codex", filePath }] })).toEqual({ positions: [0], status: "ready" });
  for (const text of ["accepted", "questionItemId", "保密内容"]) expect((await search(text)).positions).toEqual([]);
});

it("Claude 问答可按题目和批注搜索，不收录请求快照或其他工具输出", async () => {
  const filePath = records("questions.jsonl", [
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", name: "AskUserQuestion", id: "q", input: { questions: [{ question: "验收方向" }] } }] } },
    { type: "api-request-v2", message: { role: "assistant", content: "内部记录" } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "q", content: "内部记录" }] },
      toolUseResult: { answers: { q: "继续" }, annotations: { q: { notes: "补充批注" } } } },
  ]);
  expect(await search("验收方向", { sources: [{ providerId: "claude", filePath }] })).toEqual({ positions: [0], status: "ready" });
  expect(await search("补充批注")).toEqual({ positions: [0], status: "ready" });
  expect(await search("内部记录")).toEqual({ positions: [], status: "ready" });
});

it("Claude 技能命令的首行和后续行都能搜到，技能说明不收录，旧版正文会重建", async () => {
  const filePath = records("skill.jsonl", [
    { type: "user", origin: { kind: "human" }, message: { role: "user", content: "<command-message>sample</command-message>\n<command-name>/sample</command-name>\n<command-args>命令首行\n命令末行</command-args>" } },
    { type: "user", isMeta: true, message: { role: "user", content: [{ type: "text", text: "技能说明" }] } },
    { type: "user", origin: { kind: "plugin" }, message: { role: "user", content: "<command-message>sample</command-message>\n<command-name>/sample</command-name>\n<command-args>插件首行\n插件末行</command-args>" } },
  ]);
  const sources: SessionSearchSource[] = [{ providerId: "claude", filePath }];
  expect(await search("/sample 命令首行", { sources })).toEqual({ positions: [0], status: "ready" });
  expect(await search("命令末行")).toEqual({ positions: [0], status: "ready" });
  for (const text of ["技能说明", "command-args", "插件首行", "插件末行"]) expect((await search(text)).positions).toEqual([]);
  const SQLite = require("better-sqlite3");
  const db = new SQLite(dbPath);
  try { db.prepare("UPDATE sources SET signature = replace(signature, 'claude-v3|', 'claude-v2|')").run(); }
  finally { db.close(); }
  expect(index.search({ dbPath, query: "命令首行", sources })).toMatchObject({ positions: [], status: "indexing" });
  expect(await index.sync({ dbPath, sources })).toMatchObject({ written: 1 });
  expect(await search("命令首行")).toEqual({ positions: [0], status: "ready" });
});

it("读取各引擎的正文和辅助日志，跳过注入、思考及工具内容", async () => {
  const claude = records("claude.jsonl", [
    { type: "user", message: { role: "user", content: "<system-reminder>internal-only</system-reminder>\nClaude 正文" } },
    { type: "queue-operation", operation: "enqueue", content: "internal-only" },
    { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" }, prompt: "途中补充" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "internal-only" }] } },
  ]);
  const gemini = records("gemini.json", [{ messages: [{ type: "user", content: "Gemini 正文" }] }]);
  const antigravity = records("agy/brain/conversation/.system_generated/logs/transcript_full.jsonl", [
    { index: 0, type: "PLANNER_RESPONSE", content: "Antigravity 正文", thinking: "internal-only" },
  ]);
  const grok = records("grok/summary.json", [{ info: { id: "session" } }]);
  /** 构造组件实际使用的会话更新封装。 */
  const update = (text: string) => ({ method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { text } } } });
  records("grok/updates.jsonl", [update("Grok 正文")]);
  const sources: SessionSearchSource[] = [
    { providerId: "claude", filePath: claude },
    { providerId: "gemini", filePath: gemini },
    { providerId: "antigravity", filePath: antigravity },
    { providerId: "grok", filePath: grok },
  ];
  expect(await search("正文", { sources })).toEqual({ positions: [0, 1, 2, 3], status: "ready" });
  expect(await search("途中补充")).toEqual({ positions: [0], status: "ready" });
  expect(await search("internal-only")).toEqual({ positions: [], status: "ready" });
  records("grok/updates.jsonl", [update("新答复")]);
  expect(await search("新答复", { sources })).toEqual({ positions: [3], status: "ready" });
});

it("支持压缩的 Codex 继承前缀，父文件变化后失效", async () => {
  const parentId = "11111111-1111-4111-8111-111111111111";
  const branchId = "22222222-2222-4222-8222-222222222222";
  const parent = records(`rollout-2026-01-01T00-00-00-${parentId}.jsonl`, [
    { ordinal: 0, type: "session_meta", payload: { id: parentId } },
    { ordinal: 1, ...message("前缀正文中") },
    { ordinal: 2, ...message("分叉后的尾部") },
  ]);
  const body = fs.readFileSync(parent);
  const compressed = `${parent}.zst`;
  const compressor = new Compressor();
  fs.writeFileSync(compressed, compressor.compress(body));
  fs.unlinkSync(parent);
  const branch = records(`rollout-2026-01-01T00-01-00-${branchId}.jsonl`, [
    { type: "session_meta", payload: { id: branchId, history_base: {
      thread_id: parentId, end_byte_offset: body.length, end_ordinal_exclusive: 2,
    } } },
    { ordinal: 2, ...message("分叉自己的正文") },
  ]);
  expect(await search("前缀正文中", { sources: [{ providerId: "codex", filePath: branch }] })).toEqual({ positions: [0], status: "ready" });
  expect(await search("分叉后的尾部")).toEqual({ positions: [], status: "ready" });
  fs.writeFileSync(compressed, compressor.compress(Buffer.from(body.toString().replace("前缀正文中", "替换后前缀"))));
  expect(await search("前缀正文中")).toMatchObject({ positions: [], stale: [0] });
  expect(await search("替换后前缀", { sources: [{ providerId: "codex", filePath: branch }] })).toEqual({ positions: [0], status: "ready" });
  expect(await search("前缀正文中")).toEqual({ positions: [], status: "ready" });
});

it("跨批次保留进度和最近会话顺序，最多返回上限加一个命中", async () => {
  const sources: SessionSearchSource[] = Array.from({ length: HISTORY_SESSION_SEARCH_LIMIT + 6 }, (_, position) => ({
    providerId: "codex",
    filePath: records(`${position}.jsonl`, [message("common needle")]),
  }));
  const clock = vi.spyOn(performance, "now");
  try {
    clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(181);
    await index.sync({ dbPath, sources });
    expect(index.search({ dbPath, query: "needle", sources })).toEqual({
      positions: [0], status: "indexing", progress: { processed: 1, total: sources.length },
    });
    clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(181);
    await index.sync({ dbPath, sources: sources.slice(1) });
    expect(index.search({ dbPath, query: "common" })).toEqual({
      positions: [0, 1], status: "indexing", progress: { processed: 2, total: sources.length },
    });
  } finally {
    clock.mockRestore();
  }
  expect(await search("common", { sources })).toEqual({
    positions: Array.from({ length: HISTORY_SESSION_SEARCH_LIMIT + 1 }, (_, position) => position),
    status: "ready",
  });
  const result = index.search({ dbPath, query: { terms: ["needle", "common"], missing: {} } });
  expect(result.positions).toHaveLength(HISTORY_SESSION_SEARCH_LIMIT + 1);
  expect(Object.values(result.snippets!)).toEqual(Array(10).fill("common needle"));
}, 20000);
