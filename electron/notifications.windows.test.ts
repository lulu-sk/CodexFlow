// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import { registerNotificationIPC, unregisterNotificationIPC } from "./notifications";

const hooks = vi.hoisted(() => ({ enabled: true, badge: vi.fn(), active: vi.fn(), shown: vi.fn() }));
vi.mock("./log", () => ({ perfLogger: { log: vi.fn() } }));
vi.mock("./settings", () => ({ default: { getSettings: () => ({ notifications: { system: hooks.enabled, badge: hooks.enabled } }) } }));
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
  const terminalWindow = vi.fn(() => owner);
  registerNotificationIPC(() => null, { terminalWindow });
  try {
    ipcMain.emit("notifications:setBadge", { sender: first }, { completedCount: 2, runningCount: 2 });
    ipcMain.emit("notifications:setBadge", { sender: second }, { completedCount: 1, runningCount: 1 });
    expect(hooks.badge).toHaveBeenLastCalledWith(3);
    expect(hooks.active).toHaveBeenLastCalledWith(3);
    ipcMain.emit("notifications:agentComplete", { sender: first }, { tabId: "task", preview: "完成", turn: 2, provider: "codex", session: "original" });
    first.emit("destroyed");
    expect(hooks.badge).toHaveBeenLastCalledWith(1);
    expect(hooks.active).toHaveBeenLastCalledWith(1);
    owner = { webContents: { send } } as unknown as BrowserWindow;
    hooks.shown.mock.calls[0][0].emit("click");
    expect(terminalWindow).toHaveBeenCalledWith("task", 2, "codex", "original");
    expect(send).toHaveBeenCalledWith("notifications:focus-tab", { tabId: "task" });
  } finally { unregisterNotificationIPC({ closeNotifications: true }); }
});

it("M06 两窗五个运行、三个未读、一个失败，关闭徽标不影响扫描", async () => {
  const { ipcMain } = await import("electron");
  const a = new EventEmitter(), b = new EventEmitter();
  registerNotificationIPC(() => null);
  try {
    ipcMain.emit("notifications:setBadge", { sender: a }, { runningCount: 2, completedCount: 2, errorCount: 1 });
    for (const enabled of [true, false, true]) {
      hooks.enabled = enabled;
      ipcMain.emit("notifications:setBadge", { sender: b }, { runningCount: 3, completedCount: 1 });
      expect(hooks.active).toHaveBeenLastCalledWith(5);
      expect(hooks.badge).toHaveBeenLastCalledWith(Number(enabled));
    }
    b.emit("destroyed"); expect(hooks.active).toHaveBeenLastCalledWith(2);
  } finally { hooks.enabled = true; unregisterNotificationIPC(); }
});

it("M06 托盘汇总优先于页面计数，窗口销毁回调同步扫描", async () => {
  const { ipcMain } = await import("electron");
  let refresh!: (next: { runningCount: number; completedCount: number; errorCount: number }) => void;
  registerNotificationIPC(() => null, { tasks: (_event, _tasks, apply) => {
    refresh = apply; return { runningCount: 5, completedCount: 3, errorCount: 1 };
  } });
  try {
    for (const enabled of [true, false]) {
      hooks.enabled = enabled; ipcMain.emit("notifications:setBadge", {}, { tasks: [], runningCount: 0 });
      expect(hooks.active).toHaveBeenLastCalledWith(5); expect(hooks.badge).toHaveBeenLastCalledWith(Number(enabled));
      refresh({ runningCount: 2, completedCount: 1, errorCount: 0 }); expect(hooks.active).toHaveBeenLastCalledWith(2);
    }
  } finally { hooks.enabled = true; unregisterNotificationIPC(); }
});
