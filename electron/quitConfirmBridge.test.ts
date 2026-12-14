// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { registerQuitConfirmIPC, requestQuitConfirmFromRenderer } from "./quitConfirmBridge";

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>());
vi.mock("electron", () => ({
  ipcMain: { removeHandler: (key: string) => handlers.delete(key), handle: (key: string, fn: any) => handlers.set(key, fn) },
}));
vi.mock("./log", () => ({ perfLogger: { logAlways: vi.fn() } }));

/** 在模拟窗口中捕获主进程发出的确认请求。 */
function request() {
  vi.useFakeTimers();
  registerQuitConfirmIPC();
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, isLoading: () => false, send: vi.fn() });
  const win = { isDestroyed: () => false, webContents: sender } as unknown as BrowserWindow;
  const result = requestQuitConfirmFromRenderer(win, 1, { timeoutMs: 6000 });
  const token = sender.send.mock.calls[0][1].token;
  return { result, sender, token, accept: handlers.get("app.quitConfirm.accept")!, respond: handlers.get("app.quitConfirm.respond")! };
}

afterEach(() => { vi.useRealTimers(); });

it("窗口接收后等待用户选择，不会在六秒后弹出第二个确认框", async () => {
  const { result, sender, token, accept, respond } = request();
  expect(accept({ sender: {} }, token).ok).toBe(false);
  expect(accept({ sender }, token).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect((await respond({ sender: {} }, { token, ok: true })).ok).toBe(false);
  expect((await respond({ sender }, { token, ok: false })).ok).toBe(true);
  expect(await result).toBe(false);
  expect(sender.eventNames()).toHaveLength(0);
});

it("过期请求不能再展示，页面崩溃时释放等待", async () => {
  const first = request();
  await vi.advanceTimersByTimeAsync(6001);
  expect(await first.result).toBeNull();
  expect(first.accept({ sender: first.sender }, first.token).ok).toBe(false);
  const next = request();
  expect(next.accept({ sender: next.sender }, next.token).ok).toBe(true);
  next.sender.emit("render-process-gone");
  expect(await next.result).toBeNull();
  expect(next.sender.eventNames()).toHaveLength(0);
});
