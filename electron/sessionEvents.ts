// SPDX-License-Identifier: Apache-2.0
import type { BrowserWindow } from "electron";
import type { IndexedTurnItem, Notice, SessionOwnership } from "./sessionOwnership";

/** 主进程启动时接通一次，桥重启和 WSL 补注册共用同一路由。 */
export const sessionEvents: {
  ownership?: SessionOwnership;
  historyChanged?: () => void;
  indexed?: (item: IndexedTurnItem, titleOnly?: boolean) => void;
} = {};

/** 独立的外部 WSL 通知没有应用内终端，沿用原显示路径。 */
export function dispatchAgentNotice(win: BrowserWindow, payload: Notice) {
  if (!sessionEvents.ownership || /^wsl-external-[0-9a-f-]{36}$/i.test(payload.tabId || ""))
    win.webContents.send("notifications:externalAgentComplete", payload);
  else sessionEvents.ownership.notify(payload);
}
