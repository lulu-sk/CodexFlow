// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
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
