// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { BrowserWindow } from "electron";

/** 恢复前台窗口内页面的键盘焦点，保留页面原有光标和选区。 */
export function recoverWindowInputFocus(win: BrowserWindow, resetStaleFocus = false): boolean {
  try {
    // 原生弹窗会禁用父窗口；后台窗口和开发者工具也不能被抢走焦点。
    if (win.isDestroyed() || !win.isFocused() || !win.isVisible() || !win.isEnabled()) return false;
    const contents = win.webContents;
    if (contents.isDestroyed() || contents.isDevToolsFocused()) return false;
    // 页面报告失焦而宿主仍认为已聚焦时，先重置页面原生焦点，避免 focus() 被当成空操作。
    if (resetStaleFocus && contents.isFocused()) win.blurWebView();
    contents.focus();
    return contents.isFocused();
  } catch {
    return false;
  }
}

/** 窗口重新激活后补齐页面焦点，关闭窗口时清理尚未执行的恢复。 */
export function installWindowInputFocusRecovery(win: BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 等原生窗口完成激活，再恢复仍处于前台的页面。 */
  function onFocus(): void {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      recoverWindowInputFocus(win);
    }, 0);
  }
  win.on("focus", onFocus);
  win.once("closed", () => {
    clearTimeout(timer);
    win.removeListener("focus", onFocus);
  });
}
