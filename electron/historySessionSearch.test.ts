// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { searchHistoryBodies, stopHistoryBodySearch, type SessionIndexBatch, type SessionIndexTask, type SessionSearchSource } from "./historySessionSearch";
import { HistoryBodyIndexer } from "./historyBodyIndexer";

const { fork } = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock("node:child_process", () => ({ fork }));

/** 模拟进程收发和退出，只让测试决定每批何时完成。 */
function writerFixture() {
  const tasks: SessionIndexTask[] = [];
  const child = Object.assign(new EventEmitter(), {
    pid: 2, exitCode: null, signalCode: null, connected: true,
    send: (task: SessionIndexTask) => tasks.push(task),
    kill: vi.fn(() => child.emit("exit")), disconnect: vi.fn(() => child.emit("exit")),
  });
  fork.mockReturnValue(child);
  const notify = vi.fn();
  const indexer = new HistoryBodyIndexer("index.sqlite", notify, () => false);
  /** 让后台完成部分工作，剩余项应保留先后次序。 */
  const finish = (processed: number, changes: Partial<SessionIndexBatch> = {}) =>
    child.emit("message", { processed, written: processed, failed: [], inherited: [], ...changes });
  return { indexer, child, tasks, notify, finish };
}

it("无查询也持续更新，切换范围和列表重排不重跑，活跃文件只补最新版本", async () => {
  vi.useFakeTimers();
  const { indexer, tasks, finish, notify } = writerFixture();
  const sources: SessionSearchSource[] = ["a", "b", "c"].map((filePath) => ({ providerId: "codex", filePath, revision: "v1" }));
  try {
    indexer.update(sources, false);
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[0].catalogue).toBeUndefined();
    expect(tasks[0].sources).toEqual(sources);
    finish(1);
    indexer.update([...sources].reverse(), false);
    indexer.reconcile([sources[2]], { positions: [], status: "indexing" });
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[1].sources).toEqual([sources[2], sources[1]]);
    const latest = { ...sources[1], revision: "v3" };
    indexer.update([sources[0], { ...latest, revision: "v2" }, sources[2]], false);
    indexer.update([sources[0], latest, sources[2]], true);
    finish(2);
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[2]).toMatchObject({ sources: [latest], catalogue: ["a", "b", "c"] });
    finish(1);
    expect(notify).toHaveBeenCalled();
    indexer.update([], true);
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[3]).toMatchObject({ sources: [], catalogue: [] });
    finish(0);
  } finally { await indexer.stop(); vi.useRealTimers(); }
});

it("父文件变化时补齐关联分支，其他会话变化不重复检查分支", async () => {
  vi.useFakeTimers();
  const { indexer, tasks, finish } = writerFixture();
  const sources: SessionSearchSource[] = ["parent", "branch", "other"].map((filePath) => ({ providerId: "codex", filePath, revision: "v1" }));
  try {
    indexer.update(sources, false);
    await vi.advanceTimersByTimeAsync(50);
    finish(3, { inherited: [{ index: 1, parents: ["parent"] }] });
    const other = { ...sources[2], revision: "v2" };
    indexer.update([sources[0], sources[1], other], false);
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[1].sources).toEqual([other]);
    finish(1);
    const parent = { ...sources[0], revision: "v2" };
    indexer.update([parent, sources[1], other], false);
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[2].sources).toEqual([parent, sources[1]]);
    finish(2);
  } finally { await indexer.stop(); vi.useRealTimers(); }
});

it("失败来源只延迟重试一次，不让同一坏文件反复唤起写入进程", async () => {
  vi.useFakeTimers();
  const { indexer, tasks, finish } = writerFixture();
  const sources: SessionSearchSource[] = [{ providerId: "codex", filePath: "bad" }, { providerId: "codex", filePath: "ok" }];
  try {
    indexer.update(sources, true);
    await vi.advanceTimersByTimeAsync(50);
    finish(2, { failed: [0] });
    await vi.advanceTimersByTimeAsync(5100);
    expect(tasks[1].sources).toEqual([sources[0]]);
    finish(1, { failed: [0] });
    indexer.update(sources, true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tasks).toHaveLength(2);
  } finally { await indexer.stop(); vi.useRealTimers(); }
});

it("普通会话先行，离线共享目录不唤醒，关闭开关会取消延迟重试和活动批次", async () => {
  vi.useFakeTimers();
  const { indexer, tasks, child, finish } = writerFixture();
  const big: SessionSearchSource = { providerId: "codex", filePath: "big", revision: "0:67108864:0:0" };
  const small: SessionSearchSource = { providerId: "codex", filePath: "small" };
  try {
    indexer.update([big, { providerId: "codex", filePath: "//wsl.localhost/example/session" }, small], false);
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[0].sources).toEqual([small]);
    finish(1, { failed: [0] });
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[1].sources).toEqual([big]);
    finish(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(tasks).toHaveLength(2);
    indexer.update([big, small, { ...small, filePath: "active" }], false);
    await vi.advanceTimersByTimeAsync(50);
    expect(tasks[2].sources[0].filePath).toBe("active");
    await indexer.stop();
    expect(child.kill).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tasks).toHaveLength(3);
  } finally { await indexer.stop(); vi.useRealTimers(); }
});

it.each([true, false])("停止搜索时等进程退出后再返回，搜索进行中=%s", async (busy) => {
  const child = Object.assign(new EventEmitter(), {
    pid: 1, exitCode: null, signalCode: null, connected: true,
    send: vi.fn(), disconnect: vi.fn(), kill: vi.fn(),
  });
  fork.mockReturnValueOnce(child);
  const search = searchHistoryBodies("history-body.sqlite", "正文", []);
  const ready = { positions: [], status: "ready" };
  if (!busy) child.emit("message", ready);

  const stopped = vi.fn();
  const waits = [stopHistoryBodySearch().then(stopped), stopHistoryBodySearch().then(stopped)];
  try {
    expect(busy ? child.kill : child.disconnect).toHaveBeenCalledOnce();
    expect(await search).toEqual(busy ? { positions: [], status: "unavailable" } : ready);
    child.emit("disconnect");
    await setImmediate();
    expect(stopped).not.toHaveBeenCalled();
  } finally {
    child.emit("exit", 0, null);
  }
  await Promise.all(waits);
  expect(stopped).toHaveBeenCalledTimes(2);
});
