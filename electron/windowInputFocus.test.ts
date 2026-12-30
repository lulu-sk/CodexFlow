// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installWindowInputFocusRecovery, recoverWindowInputFocus } from "./windowInputFocus";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile }));
vi.mock("./log", () => ({ perfLogger: { logAlways: vi.fn(), log: vi.fn() } }));

/** 构造窗口与页面焦点独立的宿主，模拟鼠标可用但键盘焦点丢失。 */
function createWindow() {
  const messages = new Map<number, (next: Buffer) => void>();
  const contents = {
    isDestroyed: vi.fn(() => false),
    isDevToolsFocused: vi.fn(() => false),
    isFocused: vi.fn(() => false),
    focus: vi.fn(() => { contents.isFocused.mockReturnValue(true); }),
  };
  return Object.assign(new EventEmitter(), {
    isDestroyed: vi.fn(() => false),
    isFocused: vi.fn(() => true),
    isVisible: vi.fn(() => true),
    isEnabled: vi.fn(() => true),
    focusOnWebView: vi.fn(),
    getNativeWindowHandle: () => Buffer.from([42, 0, 0, 0]),
    hookWindowMessage: (id: number, fn: (next: Buffer) => void) => messages.set(id, fn),
    message: (id: number, next = 0) => messages.get(id)?.(Buffer.from([next, next >>> 8, 0, 0])),
    webContents: contents,
  });
}

afterEach(() => { vi.useRealTimers(); execFile.mockReset(); });

describe("页面键盘焦点恢复", () => {
  it("窗口仍在前台而页面失焦时，恢复页面的键盘焦点", () => {
    const win = createWindow();
    expect(recoverWindowInputFocus(win as unknown as BrowserWindow)).toBe(true);
    expect(win.webContents.focus).toHaveBeenCalledTimes(1);
    expect(win.webContents.isFocused()).toBe(true);
  });

  it("页面失焦但宿主认为已聚焦时，点击恢复会重置原生页面焦点", () => {
    const win = createWindow();
    win.webContents.isFocused.mockReturnValue(true);
    expect(recoverWindowInputFocus(win as unknown as BrowserWindow, true)).toBe(true);
    expect(win.focusOnWebView).toHaveBeenCalledOnce();
    expect(win.webContents.focus).not.toHaveBeenCalled();
  });

  it("正常激活窗口或页面确实失焦时，不额外打断输入法", () => {
    const win = createWindow();
    recoverWindowInputFocus(win as unknown as BrowserWindow, true);
    recoverWindowInputFocus(win as unknown as BrowserWindow);
    expect(win.focusOnWebView).not.toHaveBeenCalled();
  });

  it.each(["destroyed", "background", "hidden", "native-dialog", "contents-destroyed", "devtools"])(
    "%s 状态不能被恢复操作抢走焦点", (state) => {
      const win = createWindow();
      if (state === "destroyed") win.isDestroyed.mockReturnValue(true);
      if (state === "background") win.isFocused.mockReturnValue(false);
      if (state === "hidden") win.isVisible.mockReturnValue(false);
      if (state === "native-dialog") win.isEnabled.mockReturnValue(false);
      if (state === "contents-destroyed") win.webContents.isDestroyed.mockReturnValue(true);
      if (state === "devtools") win.webContents.isDevToolsFocused.mockReturnValue(true);
      expect(recoverWindowInputFocus(win as unknown as BrowserWindow, true)).toBe(false);
      expect(win.focusOnWebView).not.toHaveBeenCalled();
      expect(win.webContents.focus).not.toHaveBeenCalled();
    },
  );

  it("宿主聚焦抛错时安全返回失败", () => {
    const win = createWindow();
    win.webContents.focus.mockImplementation(() => { throw new Error("unavailable"); });
    expect(recoverWindowInputFocus(win as unknown as BrowserWindow)).toBe(false);
  });

  it("窗口激活后在下一轮事件中恢复页面，重复事件合并执行", () => {
    vi.useFakeTimers();
    const win = createWindow();
    installWindowInputFocusRecovery(win as unknown as BrowserWindow, "helper");
    win.emit("focus");
    win.emit("focus");
    expect(win.webContents.focus).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(win.webContents.focus).toHaveBeenCalledTimes(1);
  });

  it("延迟恢复前切换到其他窗口时，不能重新抢焦点", () => {
    vi.useFakeTimers();
    const win = createWindow();
    installWindowInputFocusRecovery(win as unknown as BrowserWindow, "helper");
    win.emit("focus");
    win.isFocused.mockReturnValue(false);
    vi.runAllTimers();
    expect(win.webContents.focus).not.toHaveBeenCalled();
  });

  it("关闭窗口后取消未执行的恢复并移除监听", () => {
    vi.useFakeTimers();
    const win = createWindow();
    installWindowInputFocusRecovery(win as unknown as BrowserWindow, "helper");
    win.emit("focus");
    win.emit("closed");
    vi.runAllTimers();
    expect(win.webContents.focus).not.toHaveBeenCalled();
    expect(win.listenerCount("focus")).toBe(0);
  });

  it.runIf(process.platform === "win32")("系统焦点清空时只检查一次，助手失败后点击网页子窗口可重试", async () => {
    vi.useFakeTimers();
    const win = createWindow();
    win.webContents.isFocused.mockReturnValue(true);
    installWindowInputFocusRecovery(win as unknown as BrowserWindow, "helper");
    win.message(0x0008); // WM_KILLFOCUS
    vi.runAllTimers();
    expect(execFile).toHaveBeenCalledWith("helper", ["restore-focus", "42", String(process.pid)],
      expect.objectContaining({ windowsHide: true, timeout: 2000 }), expect.any(Function));
    win.message(0x0201); // WM_LBUTTONDOWN
    vi.runAllTimers();
    expect(execFile).toHaveBeenCalledOnce();
    execFile.mock.calls[0][3](new Error("unavailable"));
    await vi.runAllTimersAsync();
    win.message(0x0210, 0x0204); // 子窗口右键不干预
    await vi.runAllTimersAsync();
    expect(execFile).toHaveBeenCalledOnce();
    execFile.mockImplementationOnce(() => { throw new Error("spawn failed"); });
    win.message(0x0210, 0x0201); // WM_PARENTNOTIFY 转发网页左键
    await vi.runAllTimersAsync();
    expect(execFile).toHaveBeenCalledTimes(2);
    win.message(0x0210, 0x0201);
    vi.runAllTimers();
    expect(execFile).toHaveBeenCalledTimes(3);
    win.message(0x0007); // WM_SETFOCUS
    execFile.mock.calls[2][3](null, { stdout: "restored" });
    await vi.runAllTimersAsync();
    win.message(0x0201);
    vi.runAllTimers();
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(win.focusOnWebView).not.toHaveBeenCalled();
  });

  it.runIf(process.platform === "win32")("正常移交焦点、已自行恢复或窗口转到后台时都不启动助手", () => {
    vi.useFakeTimers();
    const win = createWindow();
    installWindowInputFocusRecovery(win as unknown as BrowserWindow, "helper");
    win.message(0x0008, 12);
    vi.runAllTimers();
    win.message(0x0008);
    win.message(0x0007);
    vi.runAllTimers();
    win.message(0x0008);
    win.isFocused.mockReturnValue(false);
    vi.runAllTimers();
    expect(execFile).not.toHaveBeenCalled();
  });
});
