// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { searchHistoryBodies, stopHistoryBodySearch } from "./historySessionSearch";

const { fork } = vi.hoisted(() => ({ fork: vi.fn() }));
vi.mock("node:child_process", () => ({ fork }));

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
