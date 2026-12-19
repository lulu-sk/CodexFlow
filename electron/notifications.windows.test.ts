// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import { registerNotificationIPC, unregisterNotificationIPC } from "./notifications";

const hooks = vi.hoisted(() => ({ badge: vi.fn(), active: vi.fn(), shown: vi.fn() }));
vi.mock("./log", () => ({ perfLogger: { log: vi.fn() } }));
vi.mock("./settings", () => ({ default: { getSettings: () => ({ notifications: { system: true, badge: true } }) } }));
vi.mock("./historyReconciler", () => ({ setHistoryReconcilerActiveTaskCount: hooks.active }));
vi.mock("./windowActivation", () => ({ activateWindowPreservingState: () => ({}) }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: { setBadgeCount: hooks.badge, getName: () => "test" }, ipcMain: new EventEmitter(), nativeImage: {},
    Notification: class extends EventEmitter {
      /** 启用测试通知接收端。 */
      static isSupported() { return true; }
      /** 保留通知，供测试模拟稍后点击。 */
      show() { hooks.shown(this); }
      /** 模拟系统回收通知。 */
      close() { this.emit("close"); }
    },
  };
});

it("跨窗口累加角标，关闭后扣除，通知在点击时重新定位", async () => {
  const { ipcMain } = await import("electron");
  const first = new EventEmitter(), second = new EventEmitter();
  const send = vi.fn();
  let owner: BrowserWindow | null = null;
  registerNotificationIPC(() => null, { terminalWindow: () => owner });
  try {
    ipcMain.emit("notifications:setBadge", { sender: first }, { completedCount: 2, runningCount: 2 });
    ipcMain.emit("notifications:setBadge", { sender: second }, { completedCount: 1, runningCount: 1 });
    expect(hooks.badge).toHaveBeenLastCalledWith(3);
    expect(hooks.active).toHaveBeenLastCalledWith(3);
    ipcMain.emit("notifications:agentComplete", { sender: first }, { tabId: "task", preview: "完成" });
    first.emit("destroyed");
    expect(hooks.badge).toHaveBeenLastCalledWith(1);
    expect(hooks.active).toHaveBeenLastCalledWith(1);
    owner = { webContents: { send } } as unknown as BrowserWindow;
    hooks.shown.mock.calls[0][0].emit("click");
    expect(send).toHaveBeenCalledWith("notifications:focus-tab", { tabId: "task" });
  } finally { unregisterNotificationIPC({ closeNotifications: true }); }
});
