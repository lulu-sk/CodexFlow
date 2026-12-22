import { app, BrowserWindow, globalShortcut } from "electron";
import { randomUUID } from "node:crypto";
import { readFileSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { join } from "node:path";
import type { CaptureSettings } from "../captureSettings";
import { isEditor, isPin, pinOwner } from "../desktop";
import { getBaseUserDataDir, getFeatureFlags } from "../featureFlags";

/** 最近聚焦主窗口或贴图的实例可以在后台响应截图和贴图。 */
export function registerCaptureShortcuts(allowed: (win: BrowserWindow) => boolean, shortcuts: () => CaptureSettings["shortcuts"],
  captureStandalone: (win: BrowserWindow) => void, disabled = () => false, conflicts?: (keys: string[]) => void) {
  const directory = getFeatureFlags().multiInstanceEnabled ? getBaseUserDataDir() : undefined;
  const name = "capture-shortcut-owner";
  let registered = new Set<string>();
  const unresponsive = new WeakMap<BrowserWindow, boolean>();
  let last: BrowserWindow | undefined;
  let token = "";
  let watcher: FSWatcher | undefined;
  let retry: NodeJS.Timeout | undefined;
  let quitting = false;

  /** 每次聚焦使用新标识，崩溃遗留的标识不会被新进程复用。 */
  function claim(win: BrowserWindow) {
    if (disabled()) return;
    last = win;
    if (!directory) return;
    token = randomUUID();
    try { writeFileSync(join(directory, name), token, "utf8"); }
    catch { token = ""; }
  }

  /** 文件不可读时只保留页面内快捷键。 */
  function ownsShortcuts() {
    if (!directory) return true;
    try { return !!token && readFileSync(join(directory, name), "utf8") === token; }
    catch { return false; }
  }

  /** 让出系统按键，同时取消尚未完成的重试。 */
  function release() {
    clearTimeout(retry);
    retry = undefined;
    watcher?.close();
    watcher = undefined;
    for (const key of registered) globalShortcut.unregister(key);
    registered = new Set<string>();
  }

  /** 前台通常只检测占用，页面无响应时由主进程临时接管截图键。 */
  function bind(sender?: BrowserWindow) {
    release();
    if (quitting || disabled() || !ownsShortcuts()) return;
    const { insert, pin, restore, record } = shortcuts();
    const focused = BrowserWindow.getFocusedWindow();
    const stalled = focused && unresponsive.get(focused);
    const pending = new Set((stalled ? [insert] : [pin, insert, restore, record]).filter((key): key is string => !!key));
    const probe = focused && !stalled && !isPin(focused.webContents);
    if (directory && !probe && pending.size) {
      try {
        const current = watch(directory, { persistent: false }, (_, file) => {
          if ((!file || file === name) && !ownsShortcuts()) release();
        });
        watcher = current;
        current.on("error", () => { if (watcher === current) release(); });
      } catch { return; }
    }
    /** 旧实例可能还没收到文件通知，只重试被占用的键。 */
    function attempt(remaining: number) {
      if (quitting || disabled() || !ownsShortcuts()) return release();
      const active = registered;
      for (const key of pending) {
        try {
          if (globalShortcut.register(key, () => {
            // 通知可能晚于按键到达，派发前再核对一次。
            if (registered !== active || !registered.has(key)) return;
            if (quitting || disabled() || !ownsShortcuts()) return release();
            const win = last && !last.isDestroyed() ? last : BrowserWindow.getAllWindows().find(allowed);
            if (!win || win.webContents.isDestroyed()) return;
            if (key === insert && unresponsive.get(win)) return captureStandalone(win);
            win.webContents.send("capture:shortcut", key === record ? "record" : key === restore ? "restore" : key === pin ? "pin" : "input");
          })) {
            registered.add(key);
            pending.delete(key);
          }
        } catch { /* 系统拒绝的键留在待重试列表。 */ }
      }
      if (probe) release();
      if (pending.size && remaining) {
        retry = setTimeout(() => attempt(remaining - 1), 100);
        return;
      }
      retry = undefined;
      conflicts?.([...pending]);
      const win = sender ?? last;
      if ((sender || directory) && win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
        win.webContents.send("capture:conflict", [...pending]);
      }
    }
    attempt(directory ? 3 : 0);
  }

  /** 截图窗口销毁时系统可能直接切回其他应用，不再发失焦事件。 */
  function restoreShortcuts() {
    setImmediate(() => { if (!BrowserWindow.getFocusedWindow() && !registered.size) bind(); });
  }
  app.on("browser-window-focus", (_, win) => {
    if (isPin(win.webContents)) {
      const owner = pinOwner(win.webContents);
      if (owner && !owner.isDestroyed() && allowed(owner)) claim(owner);
      return bind();
    }
    release();
    if (allowed(win)) claim(win);
    if (unresponsive.get(win)) bind();
    if (isEditor(win.webContents) && !win.listeners("closed").includes(restoreShortcuts)) win.once("closed", restoreShortcuts);
  });
  app.on("browser-window-blur", restoreShortcuts);
  app.on("will-quit", () => { quitting = true; release(); });

  /** 首次加载时窗口可能早于主窗口登记获得焦点，后台页面加载不能抢占归属。 */
  return (owner: BrowserWindow) => {
    if (!unresponsive.has(owner)) {
      unresponsive.set(owner, false);
      owner.webContents.on("unresponsive", () => {
        unresponsive.set(owner, true);
        if (owner.isFocused()) bind();
      });
      /** 自动重载也会恢复页面，不能让系统快捷键继续拦截前台按键。 */
      function resume() {
        if (!unresponsive.get(owner)) return;
        unresponsive.set(owner, false);
        if (owner.isFocused()) release();
        else if (owner === last && !BrowserWindow.getFocusedWindow()) bind();
      }
      owner.webContents.on("responsive", resume);
      owner.webContents.on("did-finish-load", resume);
    }
    if (owner.isFocused() && (owner !== last || !ownsShortcuts())) claim(owner);
    last ??= owner;
    bind(owner);
  };
}
