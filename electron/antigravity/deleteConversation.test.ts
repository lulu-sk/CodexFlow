// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const trashed = vi.hoisted(() => [] as string[]);
vi.mock("electron", () => ({
  shell: {
    trashItem: async (target: string) => {
      trashed.push(target);
      require("node:fs").rmSync(target, { recursive: true, force: true });
    },
  },
}));

import { deleteAntigravityConversation } from "./deleteConversation";
import { resolveAntigravityAnchor } from "../agentSessions/antigravity/transcript";

const Database = require("better-sqlite3") as new (filename: string) => {
  exec(sql: string): void;
  prepare(sql: string): { run(...args: unknown[]): void; all(...args: unknown[]): any[] };
  close(): void;
};

let cli = "";

/**
 * 建立与 agy 一致的数据目录：索引（含全文搜索表）、brain 目录与会话库。
 */
function createConversation(id: string): string {
  fs.mkdirSync(path.join(cli, "brain", id, ".system_generated", "logs"), { recursive: true });
  fs.writeFileSync(path.join(cli, "brain", id, ".system_generated", "logs", "transcript_full.jsonl"), "");
  fs.mkdirSync(path.join(cli, "conversations"), { recursive: true });
  const conversation = new Database(path.join(cli, "conversations", `${id}.db`));
  conversation.exec("CREATE TABLE IF NOT EXISTS steps(idx INTEGER)");
  conversation.close();
  const index = new Database(path.join(cli, "conversation_summaries.db"));
  index.exec("CREATE TABLE IF NOT EXISTS conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT)");
  index.exec("CREATE VIRTUAL TABLE IF NOT EXISTS conversations_fts USING fts5(conversation_id UNINDEXED, title)");
  index.prepare("INSERT INTO conversation_summaries VALUES (?, ?)").run(id, id);
  index.prepare("INSERT INTO conversations_fts VALUES (?, ?)").run(id, id);
  index.close();
  return path.join(cli, "conversations", `${id}.db`);
}

/**
 * 读取索引中剩余的会话 ID。
 */
function indexedIds(): string[] {
  const index = new Database(path.join(cli, "conversation_summaries.db"));
  const ids = [
    ...index.prepare("SELECT conversation_id FROM conversation_summaries").all(),
    ...index.prepare("SELECT conversation_id FROM conversations_fts").all(),
  ].map((row) => row.conversation_id);
  index.close();
  return ids;
}

beforeEach(() => {
  delete (global as any).__antigravityDatabaseCtorForTest;
  trashed.length = 0;
  cli = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-agy-delete-")), ".gemini", "antigravity-cli");
});

afterEach(() => {
  fs.rmSync(path.dirname(path.dirname(cli)), { recursive: true, force: true });
});

it("按 agy 的删除范围删除索引记录、brain 目录和会话库，其它会话不受影响", async () => {
  const target = createConversation("conv-a");
  createConversation("conv-b");

  expect(await deleteAntigravityConversation(resolveAntigravityAnchor(target)!)).toEqual({ ok: true });
  expect(indexedIds()).toEqual(["conv-b", "conv-b"]);
  expect(trashed.map((p) => path.relative(cli, p)).sort()).toEqual([path.join("brain", "conv-a"), path.join("conversations", "conv-a.db")]);
  expect(fs.existsSync(path.join(cli, "brain", "conv-b"))).toBe(true);
});

it("IDE 会话拒绝删除", async () => {
  const ide = path.join(path.dirname(cli), "antigravity", "conversations", "ide-1.pb");
  expect((await deleteAntigravityConversation(resolveAntigravityAnchor(ide)!)).ok).toBe(false);
});

it.runIf(process.platform === "win32")("会话库正被打开时整体放弃，不改索引也不删文件", async () => {
  const target = createConversation("conv-open");
  const holder = new Database(target);
  try {
    const result = await deleteAntigravityConversation(resolveAntigravityAnchor(target)!);
    expect(result.ok).toBe(false);
    expect(indexedIds()).toEqual(["conv-open", "conv-open"]);
    expect(trashed).toEqual([]);
    expect(fs.existsSync(path.join(cli, "brain", "conv-open"))).toBe(true);
  } finally {
    holder.close();
  }
});
