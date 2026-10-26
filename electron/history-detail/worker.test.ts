// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, expect, it, vi } from "vitest";

const runtime = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));
vi.mock("./store", () => ({ HistoryDetailStore: class { open = runtime.open; close = runtime.close; } }));
vi.mock("../codexRollout", () => ({ openCodexHistoryStream: vi.fn() }));
vi.mock("./source-version", () => ({ assertHistoryResourceVersion: vi.fn() }));

afterEach(() => { Reflect.deleteProperty(process, "parentPort"); vi.resetModules(); vi.restoreAllMocks(); });

it("后台跳过已取消排队请求时仍回复确认，重复关闭保持成功", async () => {
  let receive!: (message: any) => void;
  const postMessage = vi.fn();
  Object.defineProperty(process, "parentPort", { configurable: true, value: { on: (_event: string, listener: any) => { receive = listener; }, postMessage } });
  let complete!: () => void;
  runtime.open.mockImplementation(() => new Promise<void>((resolve) => { complete = resolve; }));
  await import("./worker");
  receive({ data: { id: "open", command: "open", args: { token: "capability" } } });
  await vi.waitFor(() => expect(runtime.open).toHaveBeenCalledOnce());
  receive({ data: { id: "obsolete", command: "diagnostics", args: {} } });
  receive({ data: { command: "cancel", args: { requestId: "obsolete" } } });
  complete();
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ id: "obsolete", ok: false, error: "历史请求已取消" }));
  for (const id of ["close", "close-again"]) receive({ data: { id, command: "close", args: { token: "capability" } } });
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ id: "close-again", ok: true, value: true }));
  expect(runtime.close).toHaveBeenCalledOnce();
});
