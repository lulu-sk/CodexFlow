// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitForStartup, type StartupHold } from "./ai-control-startup";
import { messageDialogs } from "./message-dialog";

const directory = "/sample/project";
const menu = ["Folder access", directory, "Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.",
  "Folder settings can run code automatically, even without a model request. Continue only if you trust these files.",
  "Your trust decision will be saved.", "› 1. Trust and continue", "2. Back to Agent Command Center", "enter continue · esc back · ctrl+c quit"];
const prompt = ["──────", "› Build anything", "──────"];

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  const dialog = messageDialogs.current();
  if (dialog) messageDialogs.finish(dialog, false);
  vi.useRealTimers();
});

/** 仅模拟终端和授权来源，复用实际的菜单、弹窗队列和输入框识别。 */
function start(provider: "codex" | "gemini" = "codex") {
  const view = { screen: { lines: menu, startAbsY: 0, cursorAbsY: 1, cursorX: 2 },
    state: "trust" as string | undefined, busy: false, manual: false, valid: true, automatic: false, hold: undefined as StartupHold | undefined };
  const write = vi.fn();
  const remember = vi.fn(async () => {});
  const result = waitForStartup({ provider, pid: "terminal", startup: { directory }, label: directory, t: key => key,
    read: () => view, valid: async () => view.valid, automatic: () => view.automatic, write, remember, hold: item => { view.hold = item; } });
  return { view, write, remember, result };
}

it("Codex 须有原生信号和稳定菜单，自动信任仅按一次并等空框就绪", async () => {
  const { view, write, result } = start();
  view.automatic = true;
  view.state = undefined;
  await vi.advanceTimersByTimeAsync(1_000);
  view.state = "trust";
  await vi.advanceTimersToNextTimerAsync();
  expect(write).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(write.mock.calls).toEqual([["\r"]]);
  expect(messageDialogs.current()).toBeUndefined();
  view.state = "idle";
  view.screen.lines = prompt;
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(result).resolves.toBe("ready");
});

it.each([[false, true], [true, false], [true, true]])("信任选择 %s、勾选以后自动信任 %s，等待用户不受启动超时影响", async (yes, checked) => {
  const { view, write, remember, result } = start();
  await vi.advanceTimersByTimeAsync(31_000);
  const dialog = messageDialogs.current()!;
  expect(dialog.message).toContain(directory);
  expect(write).not.toHaveBeenCalled();
  messageDialogs.finish(dialog, yes, checked ? [0] : []);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(write).toHaveBeenCalledTimes(yes ? 1 : 0);
  expect(remember).toHaveBeenCalledTimes(yes && checked ? 1 : 0);
  view.state = "idle";
  view.screen.lines = prompt;
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(result).resolves.toBe(yes ? "ready" : "cancelled");
});

it.each(["撤销授权", "接管终端"])("弹窗期间%s，过期确认无效", async reason => {
  const { view, write, remember, result } = start();
  await vi.advanceTimersByTimeAsync(1_000);
  const dialog = messageDialogs.current()!;
  expect(dialog).toBeDefined();
  if (reason === "撤销授权") view.valid = false;
  else view.manual = true;
  await vi.advanceTimersByTimeAsync(1_000);
  expect(messageDialogs.current()).toBeUndefined();
  messageDialogs.finish(dialog, true, [0]);
  if (view.manual) view.hold!.decide(false);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(result).resolves.toBe(view.manual ? "cancelled" : "ended");
  expect(write).not.toHaveBeenCalled();
  expect(remember).not.toHaveBeenCalled();
});

it.each([
  { footer: ["workspace  sandbox  /model", "project   untrusted  Auto"], restricted: true, send: false },
  { footer: ["workspace  sandbox  /model  quota", "project  untrusted  Auto  1%"], restricted: true, send: true },
  { footer: ["workspace  /model", "project  Auto"], restricted: false, send: true },
  { footer: ["workspace  sandbox  /model"], restricted: false, send: false },
])("Gemini 受限或无法确认信任状态时等用户选择是否继续发送 $footer", async ({ footer, restricted, send }) => {
  const { view, write, result } = start("gemini");
  view.state = "idle";
  view.automatic = true;
  view.screen.lines = ["▄▄▄▄▄", " >   Type your message or @path/to/file", "▀▀▀▀▀", ...footer];
  await vi.advanceTimersByTimeAsync(1_000);
  expect(view.hold).toMatchObject({ restricted, ready: true });
  view.hold!.decide(send);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(result).resolves.toBe(send ? "ready" : "cancelled");
  expect(view.hold).toBeUndefined();
  expect(write).not.toHaveBeenCalled();
});

it("启动超时转人工，后续即使出现稳定空框也不自行发送", async () => {
  const { view, write, result } = start();
  view.screen.lines = [];
  await vi.advanceTimersByTimeAsync(31_000);
  expect(view.hold?.ready).toBe(false);
  view.screen.lines = prompt;
  view.state = "idle";
  await vi.advanceTimersByTimeAsync(1_000);
  expect(view.hold?.ready).toBe(true);
  view.hold!.decide(true);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(result).resolves.toBe("ready");
  expect(write).not.toHaveBeenCalled();
});
