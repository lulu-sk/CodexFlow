// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { BrowserWindow } from "electron";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { perfLogger } from "./log";

const runHelper = promisify(execFile);
const WM_LBUTTONDOWN = 0x0201;

/** 恢复前台窗口内页面的键盘焦点，保留页面原有光标和选区。 */
export function recoverWindowInputFocus(win: BrowserWindow, resetStaleFocus = false): boolean {
  try {
    // 原生弹窗会禁用父窗口；后台窗口和开发者工具也不能被抢走焦点。
    if (win.isDestroyed() || !win.isFocused() || !win.isVisible() || !win.isEnabled()) return false;
    const contents = win.webContents;
    if (contents.isDestroyed() || contents.isDevToolsFocused()) return false;
    // 宿主已经认为页面聚焦时，contents.focus() 不会恢复实际失焦的网页。
    if (resetStaleFocus && contents.isFocused()) win.focusOnWebView();
    else contents.focus();
    return contents.isFocused();
  } catch {
    return false;
  }
}

/** 窗口重新激活后补齐页面焦点，关闭窗口时清理尚未执行的恢复。 */
export function installWindowInputFocusRecovery(win: BrowserWindow, desktopHelper: string): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lostKeyboard = false;
  let checking = false;
  /** 等原生窗口完成激活，再恢复仍处于前台的页面。 */
  function onFocus(): void {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = undefined;
      if (!recoverWindowInputFocus(win) || !lostKeyboard || checking) return;
      checking = true;
      try {
        const handle = win.getNativeWindowHandle();
        const hwnd = handle.length === 8 ? handle.readBigInt64LE() : handle.readInt32LE();
        const { stdout } = await runHelper(desktopHelper, ["restore-focus", String(hwnd), String(process.pid)], { windowsHide: true, timeout: 2000 });
        if (stdout === "restored") perfLogger.logAlways("[input-focus] restored Windows keyboard focus");
      } catch {
        perfLogger.log("[input-focus] Windows keyboard focus check failed");
      } finally {
        checking = false;
      }
    }, 0);
  }
  if (process.platform === "win32") {
    // 远程桌面重连时，系统键盘焦点可能清空，而窗口和页面仍报告已聚焦。
    win.hookWindowMessage(0x0008, (next) => { // WM_KILLFOCUS
      lostKeyboard = next.readUInt32LE() === 0;
      if (lostKeyboard) onFocus();
    });
    win.hookWindowMessage(0x0007, () => { lostKeyboard = false; }); // WM_SETFOCUS
    // 锁屏期间无法恢复，解锁后点击再检查。网页子窗口的点击只会通知父窗口。
    win.hookWindowMessage(WM_LBUTTONDOWN, () => { if (lostKeyboard) onFocus(); });
    win.hookWindowMessage(0x0210, (event) => { // WM_PARENTNOTIFY
      if (lostKeyboard && event.readUInt16LE() === WM_LBUTTONDOWN) onFocus();
    });
  }
  win.on("focus", onFocus);
  win.once("closed", () => {
    clearTimeout(timer);
    win.removeListener("focus", onFocus);
  });
}
