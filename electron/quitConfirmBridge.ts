// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { ipcMain, type BrowserWindow } from "electron";
import { perfLogger } from "./log";

export type QuitConfirmRequestPayload = {
  token: string;
  count: number;
};

type Pending = {
  sender: Electron.WebContents;
  resolve: (ok: boolean | null) => void;
  timer: NodeJS.Timeout | null;
};

const pendingByToken = new Map<string, Pending>();

/**
 * 写入退出确认桥接日志。
 */
function logQuitConfirmBridge(message: string): void {
  try { perfLogger.logAlways(`[quitConfirm.bridge] ${message}`); } catch {}
}

function uidToken(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 注册“退出确认”渲染进程回包 IPC。
 */
export function registerQuitConfirmIPC(): void {
  // 只等窗口接收请求。用户阅读和决定的时间不设上限，过期请求不再展示。
  ipcMain.removeHandler("app.quitConfirm.accept");
  ipcMain.handle("app.quitConfirm.accept", (event, token: string) => {
    const pending = pendingByToken.get(token);
    if (!pending?.timer || pending.sender !== event.sender) return { ok: false };
    clearTimeout(pending.timer);
    pending.timer = null;
    return { ok: true };
  });
  try { ipcMain.removeHandler("app.quitConfirm.respond"); } catch {}
  ipcMain.handle("app.quitConfirm.respond", async (event, args: { token: string; ok: boolean }) => {
    try {
      const token = String(args?.token || "");
      const ok = args?.ok === true;
      const p = pendingByToken.get(token);
      if (!p || p.sender !== event.sender || p.timer) {
        logQuitConfirmBridge(`respond token=${token || "empty"} ok=${ok ? 1 : 0} result=not_found`);
        return { ok: false, error: "not_found" };
      }
      p.resolve(ok);
      logQuitConfirmBridge(`respond token=${token} ok=${ok ? 1 : 0}`);
      return { ok: true };
    } catch (e: any) {
      logQuitConfirmBridge(`respond error=${String(e?.message || e)}`);
      return { ok: false, error: String(e) };
    }
  });
}

/**
 * 通过渲染进程弹窗请求用户确认（可自定义 UI 样式）。
 * - 返回 `true/false` 表示用户明确选择
 * - 返回 `null` 表示渲染进程不可用/超时，应回退到原生确认框
 */
export async function requestQuitConfirmFromRenderer(
  win: BrowserWindow | null,
  count: number,
  opts: { timeoutMs?: number } = {},
): Promise<boolean | null> {
  try {
    const target = win && !win.isDestroyed() ? win : null;
    if (!target) {
      logQuitConfirmBridge("skip reason=no-window");
      return null;
    }
    if (!target.webContents || target.webContents.isDestroyed()) {
      logQuitConfirmBridge("skip reason=no-webContents");
      return null;
    }

    const token = uidToken();
    const payload: QuitConfirmRequestPayload = { token, count: Math.max(0, Math.floor(Number(count) || 0)) };
    const timeoutMs = Math.max(1500, Math.min(120_000, Number(opts.timeoutMs) || 30_000));

    const done = await new Promise<boolean | null>((resolve) => {
      const sender = target.webContents;
      /** 原页面消失后不能继续等它的答复。 */
      const unavailable = () => finish(null);
      /** 用户答复、窗口销毁和接收超时共用清理路径。 */
      const finish = (answer: boolean | null) => {
        if (!pendingByToken.delete(token)) return;
        clearTimeout(timer);
        sender.off("destroyed", unavailable);
        sender.off("render-process-gone", unavailable);
        sender.off("did-navigate", unavailable);
        resolve(answer);
      };
      const timer = setTimeout(() => {
        logQuitConfirmBridge(`timeout token=${token} timeoutMs=${timeoutMs}`);
        unavailable();
      }, timeoutMs);
      pendingByToken.set(token, { sender, resolve: finish, timer });
      try {
        sender.once("destroyed", unavailable);
        sender.once("render-process-gone", unavailable);
        sender.once("did-navigate", unavailable);
        logQuitConfirmBridge(`send token=${token} count=${payload.count} timeoutMs=${timeoutMs} loading=${target.webContents.isLoading() ? 1 : 0}`);
        target.webContents.send("app:quitConfirm", payload);
      } catch {
        logQuitConfirmBridge(`send failed token=${token}`);
        unavailable();
      }
    });
    return done;
  } catch {
    logQuitConfirmBridge("request error");
    return null;
  }
}

