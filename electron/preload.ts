// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const { contextBridge, ipcRenderer, webUtils } = require('electron');
// preload 层：集中做 IPC 分发与安全封装

import type { BuiltinIdeId, ProjectIdePreference } from "./editorPreferences";
import type { CodexProgramState } from "./terminalProgramStatus";
import type { WorktreePostSetupConfig } from "./projects/worktreePostSetupConfig";
type TerminalMode = 'wsl' | 'windows' | 'pwsh' | 'cmd';
type BuiltInSessionProviderId = import("./providers/engineRules").BuiltInSessionProviderId;
type OpenArgs = { admin?: boolean; terminal?: TerminalMode; distro?: string; wslPath?: string; winPath?: string; cols?: number; rows?: number; startupCmd?: string; env?: Record<string, string>; codexPrimaryCmd?: string; codexResumeFile?: string; claudeResumeId?: string; aiSession?: "user" | "child" };
type OpenResult = { id: string; terminal?: TerminalMode; distro?: string; fallbackReason?: string; launchSessionId?: string };
type TerminalPaletteColors = { foreground: string; background: string };

type PtyDataPayload = { id: string; data: string; codexState?: CodexProgramState };
type PtyDataHandler = (data: string, snapshot?: boolean, codexState?: CodexProgramState) => void;
type PtyExitPayload = { id: string; exitCode?: number };

const PRELOAD_SLOW_INVOKE_WARN_MS = 700;
const RENDERER_LIGHT_MODE_DOM_EVENT = "cf:renderer-light-mode";
const SYM_RENDERER_LIGHT_MODE_LISTENER = Symbol.for("codexflow:rendererLightModeListener");

/**
 * 读取单调时间，用于计算渲染侧 IPC 等待耗时。
 */
function nowMs(): number {
  try { return typeof performance !== 'undefined' ? performance.now() : Date.now(); } catch { return Date.now(); }
}

/**
 * 判断普通诊断日志是否开启，避免默认写入低优先级性能日志。
 */
function isDiagLogEnabled(): boolean {
  try { return !!(globalThis as any).__cf_diag_log__; } catch { return false; }
}

/**
 * 安装渲染侧 IPC invoke 耗时探针。
 */
function installInvokeTimingDiagnostics(): void {
  try {
    const key = Symbol.for("codexflow:ipcInvokeTimingInstalled");
    const g: any = process as any;
    if (g[key]) return;
    g[key] = true;
    const originalInvoke = ipcRenderer.invoke.bind(ipcRenderer);
    (ipcRenderer as any).invoke = async (channel: string, ...args: any[]) => {
      const startedAt = nowMs();
      try {
        const result = await originalInvoke(channel, ...args);
        const durationMs = nowMs() - startedAt;
        if (durationMs >= PRELOAD_SLOW_INVOKE_WARN_MS && isDiagLogEnabled() && channel !== 'utils.perfLog' && channel !== 'utils.perfLogCritical') {
          try { void originalInvoke('utils.perfLog', { text: `[ipc.invoke.slow] channel=${String(channel)} ok=1 durationMs=${Math.round(durationMs)} args=${args.length}` }); } catch {}
        }
        return result;
      } catch (error) {
        const durationMs = nowMs() - startedAt;
        if (durationMs >= PRELOAD_SLOW_INVOKE_WARN_MS && isDiagLogEnabled() && channel !== 'utils.perfLog' && channel !== 'utils.perfLogCritical') {
          const message = String((error as any)?.message || error || "");
          try { void originalInvoke('utils.perfLog', { text: `[ipc.invoke.slow] channel=${String(channel)} ok=0 durationMs=${Math.round(durationMs)} args=${args.length} error=${message.slice(0, 160)}` }); } catch {}
        }
        throw error;
      }
    };
  } catch {}
}

installInvokeTimingDiagnostics();

/**
 * 安装渲染轻量模式桥接器，把主进程恢复策略转为页面内事件。
 */
function ensureRendererLightModeBridge(): void {
  try {
    const g: any = process as any;
    if (g[SYM_RENDERER_LIGHT_MODE_LISTENER]) return;
    const listener = (_: unknown, payload: { reason?: string; durationMs?: number }) => {
      try {
        window.dispatchEvent(new CustomEvent(RENDERER_LIGHT_MODE_DOM_EVENT, {
          detail: {
            reason: String(payload?.reason || "").trim(),
            durationMs: Math.max(5_000, Math.min(120_000, Number(payload?.durationMs) || 60_000)),
          },
        }));
      } catch {}
    };
    g[SYM_RENDERER_LIGHT_MODE_LISTENER] = listener;
    ipcRenderer.on("renderer.lightMode", listener);
  } catch {}
}

ensureRendererLightModeBridge();

// ---- PTY 事件分发（关键性能修复）----
//
// - 旧实现：每次 `window.host.pty.onData(id, cb)` 都会 `ipcRenderer.on('pty:data', ...)` 注册一个监听器；
//   当存在多个终端/多个订阅（例如 xterm 渲染 + 完成通知解析）时，会导致每条输出被重复分发 N 次，
//   在高频输出场景下会显著放大 CPU 开销，并最终表现为页面白屏/渲染进程崩溃（但主进程 PTY 仍在跑）。
// - 新实现：preload 仅注册 **一个** `ipcRenderer` 监听器，然后按 ptyId 分发给订阅者集合，避免 O(N) 放大。

//
// - Electron 渲染进程发生 reload/HMR 时，preload 可能会再次执行；若仍使用“模块级布尔值”防重，容易导致重复安装 ipcRenderer 监听器；
// - 这里将“单例监听器与 handler 容器”挂到 renderer process 的 `process` 上（Symbol.for），确保跨 reload 仍然是单例；
// - 同时在每次 preload 执行时清空旧 handler，避免旧页面闭包被持有导致内存泄漏与重复分发。

const SYM_PTY_DATA_HANDLERS = Symbol.for("codexflow:ptyDataHandlersById");
const SYM_PTY_EXIT_HANDLERS = Symbol.for("codexflow:ptyExitHandlers");
const SYM_PTY_DATA_LISTENER = Symbol.for("codexflow:ptyDataListener");
const SYM_PTY_EXIT_LISTENER = Symbol.for("codexflow:ptyExitListener");

const gProc: any = process as any;
const ptyDataHandlersById: Map<string, Set<PtyDataHandler>> = (gProc[SYM_PTY_DATA_HANDLERS] as any) || new Map();
gProc[SYM_PTY_DATA_HANDLERS] = ptyDataHandlersById;
try { ptyDataHandlersById.clear(); } catch {}

const ptyExitHandlers: Set<(payload: PtyExitPayload) => void> = (gProc[SYM_PTY_EXIT_HANDLERS] as any) || new Set();
gProc[SYM_PTY_EXIT_HANDLERS] = ptyExitHandlers;
try { ptyExitHandlers.clear(); } catch {}

/**
 * 安装 PTY data 分发器（全局仅一次）。
 */
function ensurePtyDataDispatcher(): void {
  const existing = (gProc as any)[SYM_PTY_DATA_LISTENER];
  if (existing) return;
  const listener = (_: unknown, payload: PtyDataPayload) => {
    try {
      const id = String(payload?.id || '');
      if (!id) return;
      const map: Map<string, Set<PtyDataHandler>> = (gProc as any)[SYM_PTY_DATA_HANDLERS] || ptyDataHandlersById;
      const set = map.get(id);
      if (!set || set.size === 0) return;
      const data = typeof payload?.data === 'string' ? payload.data : String(payload?.data ?? '');
      // 对 Set 做快照迭代，避免回调内部增删订阅导致迭代语义不稳定。
      for (const cb of Array.from(set)) {
        try { if (payload.codexState) cb(data, false, payload.codexState); else cb(data); } catch {}
      }
    } catch {}
  };
  (gProc as any)[SYM_PTY_DATA_LISTENER] = listener;
  ipcRenderer.on('pty:data', listener);
}

/**
 * 安装 PTY exit 分发器（全局仅一次）。
 */
function ensurePtyExitDispatcher(): void {
  const existing = (gProc as any)[SYM_PTY_EXIT_LISTENER];
  if (existing) return;
  const listener = (_: unknown, payload: PtyExitPayload) => {
    try {
      const evt: PtyExitPayload = { id: String(payload?.id || ''), exitCode: (payload as any)?.exitCode };
      if (!evt.id) return;
      // 收到 exit 后，自动清理该 PTY 的 data handlers，避免泄漏（即便业务侧忘记 unsubscribe）。
      try {
        const map: Map<string, Set<(data: string) => void>> = (gProc as any)[SYM_PTY_DATA_HANDLERS] || ptyDataHandlersById;
        map.delete(evt.id);
      } catch {}
      // 对 Set 做快照迭代，避免回调内部增删订阅导致迭代语义不稳定。
      const set: Set<(payload: PtyExitPayload) => void> = (gProc as any)[SYM_PTY_EXIT_HANDLERS] || ptyExitHandlers;
      for (const cb of Array.from(set)) {
        try { cb(evt); } catch {}
      }
    } catch {}
  };
  (gProc as any)[SYM_PTY_EXIT_LISTENER] = listener;
  ipcRenderer.on('pty:exit', listener);
}

/**
 * 从 preload 启动参数中读取窗口级上下文。
 */
function readArgValue(prefix: string): string {
  try {
    const hit = process.argv.find((arg) => typeof arg === "string" && arg.startsWith(prefix));
    return hit ? String(hit.slice(prefix.length) || "").trim() : "";
  } catch {
    return "";
  }
}

const APP_BOOT_ID = readArgValue("--codexflow-app-boot-id=");
const APP_WINDOW_ID = readArgValue("--codexflow-app-window-id=");
const APP_WINDOW_MODE = readArgValue("--codexflow-app-window-mode=").toLowerCase() === "detached-tab"
  ? "detached-tab"
  : "main";

contextBridge.exposeInMainWorld('host', {
  update: {
    getState: () => ipcRenderer.invoke("update.getState"),
    download: (args: { version: string }) => ipcRenderer.invoke("update.download", args),
    cancel: () => ipcRenderer.invoke("update.cancel"),
    restart: (args?: { confirmedSessions?: number }) => ipcRenderer.invoke("update.restart", args),
    ackResult: (args: { taskId: string }) => ipcRenderer.invoke("update.ackResult", args),
    onState: (callback: (value: unknown) => void) => {
      const listener = (_event: unknown, value: unknown) => callback(value);
      ipcRenderer.on("update:state", listener);
      return () => ipcRenderer.removeListener("update:state", listener);
    },
  },
  aiControl: {
    /** 同步各窗口保存后的总开关和权限。 */
    onSettings(callback: (enabled: boolean, value: import("./aiControl/permissions").ControlAutoAllow) => void) {
      const listener = (_: unknown, enabled: boolean, value: import("./aiControl/permissions").ControlAutoAllow) => callback(enabled, value);
      ipcRenderer.on("aiControl.settings", listener);
      return () => ipcRenderer.removeListener("aiControl.settings", listener);
    },
    /** 新窗口先订阅再请求当前连接，避免漏掉启动期间的变化。 */
    onLinks(callback: (ids: string[]) => void) {
      const listener = (_: unknown, ids: string[]) => callback(ids);
      ipcRenderer.on("aiControl.links", listener);
      ipcRenderer.send("aiControl.requestLinks");
      return () => ipcRenderer.removeListener("aiControl.links", listener);
    },
    /** 只公开领取和回报接口，终端授权始终留在主进程。 */
    onOffer(callback: (offer: import("./aiControl/protocol").ControlOffer) => void) {
      const listener = (_: unknown, offer: import("./aiControl/protocol").ControlOffer) => callback(offer);
      ipcRenderer.on("aiControl.offer", listener);
      return () => ipcRenderer.removeListener("aiControl.offer", listener);
    },
    needsHint: (ptyId: string) => ipcRenderer.invoke("aiControl.needsHint", ptyId),
    /** 查询已授权终端的实际联动能力和主轮次。 */
    sessionInfo: (ptyId: string) => ipcRenderer.invoke("aiControl.sessionInfo", ptyId),
    /** 只上报主任务的轮次变化，不转发终端输出流。 */
    signal: (ptyId: string, event: import("./aiControl/protocol").TurnSignal) => ipcRenderer.invoke("aiControl.signal", ptyId, event),
    /** 仅允许领取批量请求的页面绑定刚启动的会话。 */
    attach: (id: string, agent: import("./aiControl/protocol").WorkspaceAgent) => ipcRenderer.invoke("aiControl.attach", id, agent),
    claim: (id: string) => ipcRenderer.invoke("aiControl.claim", id),
    valid: (id: string, tabId?: string) => ipcRenderer.invoke("aiControl.valid", id, tabId),
    finish: (id: string, result: import("./aiControl/protocol").ControlResult) => ipcRenderer.invoke("aiControl.finish", id, result),
  },
  scheduledMessages: {
    /** 读取本次应用运行中的预约列表。 */
    list: () => ipcRenderer.invoke("scheduledMessages.list"),
    /** 新增预约或更新发送时间。 */
    save: (input: import("./scheduledMessages").ScheduledMessageInput, id?: string) => ipcRenderer.invoke("scheduledMessages.save", { input, id }),
    /** 取消待发送预约或移除失败记录。 */
    cancel: (id: string) => ipcRenderer.invoke("scheduledMessages.cancel", { id }),
    /** 保留原预约，在基准时刻之后新增单次预约。 */
    extend: (id: string, delayMs: number, baseScheduledAt: number) => ipcRenderer.invoke("scheduledMessages.extend", { id, delayMs, baseScheduledAt }),
    /** 恢复输入框历史中的预约操作和绝对时间。 */
    restoreHistory: (token: string, direction: "undo" | "redo") => ipcRenderer.invoke("scheduledMessages.restoreHistory", { token, direction }),
    /** 原子领取预约，防止多窗口重复发送。 */
    claim: (id: string) => ipcRenderer.invoke("scheduledMessages.claim", { id }),
    /** 回报发送结果，失败时保留快照。 */
    finish: (id: string, success: boolean, reason?: string) => ipcRenderer.invoke("scheduledMessages.finish", { id, success, reason }),
    /** 订阅队列状态，并返回解绑入口。 */
    onChanged: (callback: (tasks: import("./scheduledMessages").ScheduledMessage[]) => void) => {
      const listener = (_event: unknown, tasks: import("./scheduledMessages").ScheduledMessage[]) => callback(tasks);
      ipcRenderer.on("scheduledMessages.changed", listener);
      return () => ipcRenderer.removeListener("scheduledMessages.changed", listener);
    },
  },
  app: {
    bootId: APP_BOOT_ID,
    window: {
      id: APP_WINDOW_ID || "main",
      mode: APP_WINDOW_MODE,
    },
    /** 仅恢复当前前台窗口内页面的键盘焦点。 */
    recoverInputFocus: (): Promise<{ ok: boolean }> => ipcRenderer.invoke("app.recoverInputFocus"),
    getVersion: async (): Promise<string> => {
      try { const res = await ipcRenderer.invoke('app.getVersion'); return (res && res.ok) ? String(res.version || '') : ''; } catch { return ''; }
    },
    getPaths: async (): Promise<{ licensePath?: string; noticePath?: string }> => {
      try { const res = await ipcRenderer.invoke('app.getPaths'); if (res && res.ok) return { licensePath: res.licensePath, noticePath: res.noticePath }; return {}; } catch { return {}; }
    },
    /**
     * 读取应用品牌资源，供自绘标题栏展示。
     */
    getBrandAssets: async (): Promise<{ ok: boolean; title?: string; iconDataUrl?: string; error?: string }> => {
      try { return await ipcRenderer.invoke("app.getBrandAssets"); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    setTitleBarTheme: async (theme: { mode: 'light' | 'dark'; source?: 'light' | 'dark' | 'system' } | 'light' | 'dark'): Promise<{ ok: boolean; error?: string }> => {
      try {
        const payload = typeof theme === 'string' ? { mode: theme } : theme;
        return await ipcRenderer.invoke('app.setTitleBarTheme', payload);
      } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    /**
     * 控制当前渲染进程所属窗口。
     */
    controlWindow: async (action: "minimize" | "toggleMaximize" | "close"): Promise<{ ok: boolean; isMaximized?: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke("app.controlWindow", action); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    /**
     * 读取当前窗口状态。
     */
    getWindowState: async (): Promise<{ ok: boolean; isMaximized?: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke("app.getWindowState"); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    /**
     * 监听当前窗口状态变化。
     */
    onWindowStateChanged: (handler: (payload: { isMaximized?: boolean }) => void) => {
      const listener = (_: unknown, payload: { isMaximized?: boolean }) => handler(payload);
      ipcRenderer.on("app:windowStateChanged", listener);
      return () => ipcRenderer.removeListener("app:windowStateChanged", listener);
    },
    /**
     * 监听主进程发起的“退出确认”请求（用于渲染进程自定义弹窗样式）。
     */
    revealCaptureError: () => ipcRenderer.send("app.revealCaptureError"),
    trayReady: () => ipcRenderer.send("tray.ready"),
    onTrayCommand: (handler: (command: import("./trayState").TrayCommand) => void) => {
      const listener = (_: unknown, command: import("./trayState").TrayCommand) => {
        if (["settings", "history", "project", "notice", "input", "pin", "restore"].includes(command?.action)) handler(command);
      };
      ipcRenderer.on("tray:command", listener);
      return () => ipcRenderer.off("tray:command", listener);
    },
    reportHistoryScope: (args: import("./trayState").TrayHistoryScope) => ipcRenderer.send("tray.historyScope", args),
    reportReducedMotion: (value: boolean) => ipcRenderer.send("app.reportReducedMotion", value),
    onQuitConfirm: (handler: (payload: import("./quitConfirmBridge").QuitConfirmRequestPayload) => void) => {
      const listener = async (_: unknown, payload: import("./quitConfirmBridge").QuitConfirmRequestPayload) => {
        try {
          if (payload.flushOnly) return await handler(payload);
          const result = await ipcRenderer.invoke("app.quitConfirm.accept", payload.token);
          if (result?.ok) await handler(payload);
        } catch {
          await ipcRenderer.invoke("app.quitConfirm.respond", { token: payload.token, action: "cancel" }).catch(() => {});
        }
      };
      ipcRenderer.on('app:quitConfirm', listener);
      return () => ipcRenderer.removeListener('app:quitConfirm', listener);
    },
    /**
     * 监听任意应用窗口关闭事件。
     */
    onWindowClosed: (handler: (payload: { windowId: string; mode: "main" | "detached-tab" }) => void) => {
      const listener = (_: unknown, payload: { windowId: string; mode: "main" | "detached-tab" }) => handler(payload);
      ipcRenderer.on("app:windowClosed", listener);
      return () => ipcRenderer.removeListener("app:windowClosed", listener);
    },
    /**
     * 回复主进程的“退出确认”结果。
     */
    respondQuitConfirm: async (token: string, choice: import("./trayState").QuitChoice): Promise<{ ok: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke('app.quitConfirm.respond', { token, ...choice }); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    createDetachedTabWindow: async (options?: { windowId?: string; x?: number; y?: number }): Promise<{ ok: boolean; windowId?: string; error?: string }> => {
      try { return await ipcRenderer.invoke("app.createDetachedTabWindow", options || null); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    /**
     * 创建桌面级标签拖拽预览浮层。
     */
    createTabDragPreviewWindow: async (options?: { windowId?: string; tabId?: string; tabName?: string; providerIconSrc?: string; isGitTab?: boolean; detachCandidate?: boolean }): Promise<{ ok: boolean; windowId?: string; error?: string }> => {
      try { return await ipcRenderer.invoke("app.createTabDragPreviewWindow", options || null); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    /**
     * 更新桌面级标签拖拽预览浮层。
     */
    updateTabDragPreviewWindow: async (options: { windowId?: string; tabId?: string; tabName?: string; providerIconSrc?: string; isGitTab?: boolean; detachCandidate?: boolean }): Promise<{ ok: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke("app.updateTabDragPreviewWindow", options || null); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    /**
     * 关闭桌面级标签拖拽预览浮层。
     */
    closeTabDragPreviewWindow: async (options?: { windowId?: string }): Promise<{ ok: boolean; closed?: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke("app.closeTabDragPreviewWindow", options || null); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
  },
  tabDragPreview: {
    /**
     * 监听主进程推送的拖拽预览状态。
     */
    onUpdate: (handler: (payload: { windowId?: string; tabId?: string; tabName?: string; providerIconSrc?: string; isGitTab?: boolean; detachCandidate?: boolean }) => void) => {
      const listener = (_: unknown, payload: { windowId?: string; tabId?: string; tabName?: string; providerIconSrc?: string; isGitTab?: boolean; detachCandidate?: boolean }) => handler(payload);
      ipcRenderer.on("app:tabDragPreviewUpdate", listener);
      return () => ipcRenderer.removeListener("app:tabDragPreviewUpdate", listener);
    },
  },
  debug: {
    get: async (): Promise<any> => {
      try { return await ipcRenderer.invoke('debug.get'); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    update: async (partial: any): Promise<any> => {
      try { return await ipcRenderer.invoke('debug.update', partial); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    reset: async (): Promise<any> => {
      try { return await ipcRenderer.invoke('debug.reset'); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    onChanged: (handler: () => void) => {
      const listener = () => handler();
      ipcRenderer.on('debug:changed', listener);
      return () => ipcRenderer.removeListener('debug:changed', listener);
    }
  },
  env: {
    getMeta: async (): Promise<{ ok: boolean; isDev?: boolean; devServerUrl?: string | null; protocol?: string; error?: string }> => {
      try { return await ipcRenderer.invoke('app.getEnvMeta'); } catch (e) { return { ok: false, error: String(e) } as any; }
    }
  },
  i18n: {
    getLocale: async (): Promise<{ ok: boolean; locale?: string; error?: string }> => {
      try { return await ipcRenderer.invoke('i18n.getLocale'); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    setLocale: async (locale: string): Promise<{ ok: boolean; locale?: string; error?: string }> => {
      try { return await ipcRenderer.invoke('i18n.setLocale', { locale }); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    onLocaleChanged: (handler: (payload: { locale: string }) => void) => {
      const listener = (_: unknown, payload: { locale: string }) => handler(payload);
      ipcRenderer.on('i18n:localeChanged', listener);
      return () => ipcRenderer.removeListener('i18n:localeChanged', listener);
    },
    userLocales: {
      dir: async (): Promise<{ ok: boolean; dir?: string; error?: string }> => {
        try { return await ipcRenderer.invoke('i18n.userLocales.dir'); } catch (e) { return { ok: false, error: String(e) } as any; }
      },
      list: async (): Promise<{ ok: boolean; languages?: string[]; error?: string }> => {
        try { return await ipcRenderer.invoke('i18n.userLocales.list'); } catch (e) { return { ok: false, error: String(e) } as any; }
      },
      read: async (lng: string, ns: string): Promise<{ ok: boolean; data?: any; error?: string }> => {
        try { return await ipcRenderer.invoke('i18n.userLocales.read', { lng, ns }); } catch (e) { return { ok: false, error: String(e) } as any; }
      }
    }
  },
  pty: {
    draft: (id: string, req: import("./promptEditor").DraftRequest) => ipcRenderer.invoke("pty:draft", id, req),
    openWSLConsole: async (args: OpenArgs): Promise<OpenResult> => {
      const result = await ipcRenderer.invoke('pty:open', args);
      if (result?.ok === false) throw new Error(result.error);
      return result;
    },
    /** 查询已启动的 Codex 终端是否支持原生历史跳转。 */
    codexTranscriptJump: (id: string): Promise<{ ok: boolean; supported?: boolean; maxPromptPoints?: number }> => ipcRenderer.invoke('pty:codexTranscriptJump', id),
    /**
     * 读取指定 PTY 的尾部输出缓存（用于渲染进程 reload/HMR 后恢复滚动区）。
     */
    backlog: async (id: string, args?: { maxChars?: number }): Promise<{ ok: boolean; data?: string; error?: string }> => {
      try { return await ipcRenderer.invoke('pty:backlog', { id, maxChars: args?.maxChars }); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    write: (id: string, data: string, user?: boolean) => {
      ipcRenderer.send('pty:write', { id, data, user });
    },
    /** 为指定终端准备原生粘贴，正文不会拆成控制台按键。 */
    beginNativePaste: (id: string, text: string) => ipcRenderer.invoke("pty:beginNativePaste", { id, text }),
    /** 释放本次原生粘贴的剪贴板租借。 */
    finishNativePaste: (id: string, token: string) => ipcRenderer.invoke("pty:finishNativePaste", { id, token }),
    ready: (id: string, colors?: TerminalPaletteColors) => {
      ipcRenderer.send('pty:ready', { id, colors });
    },
    resize: (id: string, cols: number, rows: number) => {
      ipcRenderer.send('pty:resize', { id, cols, rows });
    },
    close: (id: string) => {
      ipcRenderer.send('pty:close', { id });
    },
    // 可选：在 resize 期间“暂停-同步-恢复”，以及与 ConPTY 同步清屏
    pause: (id: string) => { ipcRenderer.send('pty:pause', { id }); },
    resume: (id: string) => { ipcRenderer.send('pty:resume', { id }); },
    clear: (id: string) => { ipcRenderer.send('pty:clear', { id }); },
    onData: (id: string, handler: PtyDataHandler, includeBacklog = false) => {
      ensurePtyDataDispatcher();
      const key = String(id || '');
      if (!key) return () => {};
      let disposed = false;
      /** 旧片段已包含在快照中，从这个消息之后再接实时输出，不影响通知等现有订阅者。 */
      const subscribe = (_event?: unknown, snapshot?: string, codexState?: CodexProgramState) => {
        if (disposed) return;
        let set = ptyDataHandlersById.get(key);
        if (!set) ptyDataHandlersById.set(key, set = new Set());
        set.add(handler);
        try {
          if (codexState) handler(snapshot ?? "", true, codexState);
          else if (snapshot) handler(snapshot, true);
        } catch {}
      };
      let channel = "";
      if (includeBacklog) {
        const ticket = globalThis.crypto.getRandomValues(new Uint32Array(4)).join("-");
        channel = "pty:snapshot:" + ticket;
        ipcRenderer.once(channel, subscribe);
        void ipcRenderer.invoke("pty:attach", { id: key, ticket }).catch(() => {
          ipcRenderer.removeListener(channel, subscribe);
          subscribe();
        });
      } else {
        subscribe();
      }
      return () => {
        disposed = true;
        if (channel) ipcRenderer.removeListener(channel, subscribe);
        try {
          const cur = ptyDataHandlersById.get(key);
          if (!cur) return;
          cur.delete(handler);
          if (cur.size === 0) ptyDataHandlersById.delete(key);
        } catch {}
      };
    },
    onExit: (handler: (payload: { id: string; exitCode?: number }) => void) => {
      ensurePtyExitDispatcher();
      ptyExitHandlers.add(handler as any);
      return () => {
        try { ptyExitHandlers.delete(handler as any); } catch {}
      };
    },
  },
  fileIndex: {
    ensureIndex: async (args: { root: string; excludes?: string[] }) => {
      return await ipcRenderer.invoke('fileIndex.ensure', args);
    },
    getAllCandidates: async (root: string) => {
      return await ipcRenderer.invoke('fileIndex.candidates', { root });
    },
    /**
     * 主进程侧 @ 搜索（仅返回 topN，避免全量候选跨进程搬运）。
     */
    searchAt: async (args: { root: string; query: string; scope?: 'all' | 'files' | 'dirs' | 'rule'; limit?: number; excludes?: string[] }) => {
      return await ipcRenderer.invoke('fileIndex.searchAt', args);
    },
    setActiveRoots: async (roots: string[]) => {
      return await ipcRenderer.invoke('fileIndex.activeRoots', { roots });
    },
    // 订阅文件索引变更：用于前端热刷新 @ 搜索候选
    onChanged: (handler: (payload: { root: string; reason?: string; adds?: { rel: string; isDir: boolean }[]; removes?: { rel: string; isDir: boolean }[] }) => void) => {
      const listener = (_: unknown, payload: any) => handler(payload);
      ipcRenderer.on('fileIndex:changed', listener);
      return () => ipcRenderer.removeListener('fileIndex:changed', listener);
    },
  },
  gitRepoWatch: {
    /**
     * 声明当前窗口活跃的 Git 仓库根集合，主进程会合并后统一管理 `.git` 元数据 watcher。
     */
    setActiveRoots: async (roots: string[]) => {
      return await ipcRenderer.invoke('gitRepoWatch.activeRoots', { roots });
    },
    /**
     * 订阅 `.git` 元数据变更事件，供 Git 工作台触发统一自动刷新。
     */
    onChanged: (handler: (payload: { repoRoot: string; reason: string; paths: string[] }) => void) => {
      const listener = (_: unknown, payload: any) => handler(payload);
      ipcRenderer.on('gitRepoWatch:changed', listener);
      return () => ipcRenderer.removeListener('gitRepoWatch:changed', listener);
    },
  },
  projects: {
    /** 读取缓存项目列表（不触发扫描） */
    list: async () => {
      return await ipcRenderer.invoke('projects.list');
    },
    scan: async (args: { roots?: string[] } = {}) => {
      return await ipcRenderer.invoke('projects.scan', args);
    },
    add: async (args: { winPath: string; dirRecord?: { providerId: string; recordedAt?: number } }) => {
      return await ipcRenderer.invoke('projects.add', args);
    },
    updateWorktreePostSetup: async (args: { id: string; config?: WorktreePostSetupConfig | null; expected?: WorktreePostSetupConfig }) => {
      return await ipcRenderer.invoke('projects.updateWorktreePostSetup', args);
    },
    removeDirRecord: async (args: { id: string }) => {
      return await ipcRenderer.invoke('projects.removeDirRecord', args);
    },
    touch: (id: string) => {
      ipcRenderer.send('projects.touch', { id });
    }
  },
  dirTree: {
    /** 读取目录树（仅 UI 结构持久化，不触发扫描）。 */
    get: async () => {
      return await ipcRenderer.invoke("dirTree.get");
    },
    /** 写入目录树（整包覆盖）。 */
    set: async (store: any) => {
      return await ipcRenderer.invoke("dirTree.set", { store });
    },
  },
  buildRun: {
    /** 读取某目录的 Build/Run 配置（Key=目录绝对路径）。 */
    get: async (dir: string) => {
      return await ipcRenderer.invoke("buildRun.get", { dir });
    },
    /** 写入目录配置，指定动作时保留另一条命令。 */
    set: async (dir: string, cfg: any, only: "build" | "run", guard: import("./stores/buildRunStore").BuildRunGuard) => {
      return await ipcRenderer.invoke("buildRun.set", { dir, cfg, only, guard });
    },
    /** 在外部终端执行 Build/Run（硬性：不走内置 PTY）。 */
    exec: async (args: any) => {
      return await ipcRenderer.invoke("buildRun.exec", args);
    },
  },
  gitWorktree: {
    /** 批量读取 git 状态（仓库/工作树识别、分支、detached）。 */
    statusBatch: async (dirs: string[]) => {
      return await ipcRenderer.invoke("gitWorktree.statusBatch", { dirs });
    },
    /** 读取分支列表（仅本地分支）。 */
    listBranches: async (repoDir: string) => {
      return await ipcRenderer.invoke("gitWorktree.listBranches", { repoDir });
    },
    /** 在指定目录初始化 Git 仓库（`git init`）。 */
    initRepo: async (args: { dir: string }) => {
      return await ipcRenderer.invoke("gitWorktree.initRepo", args);
    },
    /** 读取 worktree 的创建元数据（用于回收/删除等默认分支选择）。 */
    getMeta: async (worktreePath: string) => {
      return await ipcRenderer.invoke("gitWorktree.getMeta", { worktreePath });
    },
    /** 从分支创建 worktree（支持多实例）。 */
    create: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.create", args);
    },
    /** 启动（或复用）worktree 创建后台任务（用于进度 UI）。 */
    createTaskStart: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.createTaskStart", args);
    },
    /** 获取 worktree 创建任务状态，并按偏移增量返回日志。 */
    createTaskGet: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.createTaskGet", args);
    },
    /** 请求取消 worktree 创建任务（并回滚清理已创建资源）。 */
    createTaskCancel: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.createTaskCancel", args);
    },
    /** 启动（或复用）worktree 回收后台任务（用于进度 UI）。 */
    recycleTaskStart: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.recycleTaskStart", args);
    },
    /** 获取 worktree 回收任务状态，并按偏移增量返回日志。 */
    recycleTaskGet: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.recycleTaskGet", args);
    },
    /** 回收 worktree 变更到基分支（squash/rebase）。 */
    recycle: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.recycle", args);
    },
    /** 解析 worktree 的分叉点（用于“仅分叉点之后回收”的 UI 展示与手动校验）。 */
    resolveForkPoint: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.resolveForkPoint", args);
    },
    /** 搜索可用作“分叉点”的提交列表（用于下拉框搜索）。 */
    searchForkPointCommits: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.searchForkPointCommits", args);
    },
    /** 校验用户手动输入的分叉点引用（提交号/引用名），并返回提交摘要。 */
    validateForkPointRef: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.validateForkPointRef", args);
    },
    /** 删除 worktree（可选同时删除分支）。 */
    remove: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.remove", args);
    },
    /** 查询目录占用和进程。 */
    inspectDirectoryUse: async (dir: string) => {
      return await ipcRenderer.invoke("gitWorktree.inspectDirectoryUse", { dir });
    },
    /** 打开 Windows 占用排查工具。 */
    openDirectoryUseTool: async (tool: "taskManager" | "resourceMonitor") => {
      return await ipcRenderer.invoke("gitWorktree.openDirectoryUseTool", { tool });
    },
    /** 对齐 worktree 到主工作区当前基线，并恢复为干净状态（保持目录，不删除）。 */
    reset: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.reset", args);
    },
    /** 在已存在 worktree 上应用项目级保留项和命令。 */
    applyPostSetup: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.applyPostSetup", args);
    },
    /** 检测 worktree 是否已与主工作区当前基线对齐（只读，不修改状态）。 */
    isAlignedToMain: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.isAlignedToMain", args);
    },
    /** worktree 自动提交（有变更才提交）。 */
    autoCommit: async (args: any) => {
      return await ipcRenderer.invoke("gitWorktree.autoCommit", args);
    },
    /** 在外部 Git 工具打开目录。 */
    openExternalTool: async (dir: string) => {
      return await ipcRenderer.invoke("gitWorktree.openExternalTool", { dir });
    },
    /** 在该目录打开终端（Windows 优先 Git Bash）。 */
    openTerminal: async (dir: string, admin = false) => {
      return await ipcRenderer.invoke("gitWorktree.openTerminal", { dir, admin });
    },
  },
  gitFeature: {
    /** Git 功能统一调用入口。 */
    call: async (args: { action: string; payload?: any; requestId?: number }) => {
      return await ipcRenderer.invoke("gitFeature.call", args);
    },
    /** Git 长操作过程消息（fetch/update/push 等）。 */
    onProgress: (handler: NonNullable<import("./git/featureService").GitFeatureActionArgs["emitProgress"]>) => {
      const listener = (_: unknown, payload: Parameters<typeof handler>[0]) => handler(payload);
      ipcRenderer.on("gitFeature.progress", listener);
      return () => ipcRenderer.removeListener("gitFeature.progress", listener);
    },
  },
  gitWorkbench: {
    snapshot: {
      get: async (args: { tabId: string; repoRoot?: string }) => {
        return await ipcRenderer.invoke("gitWorkbench.snapshot.get", args);
      },
      put: async (args: { tabId: string; repoRoot: string; snapshot: any }) => {
        return await ipcRenderer.invoke("gitWorkbench.snapshot.put", args);
      },
      delete: async (args: { tabId: string; repoRoot: string }) => {
        return await ipcRenderer.invoke("gitWorkbench.snapshot.delete", args);
      },
    },
    /** 请求宿主打开 Git 工作台，并可按公共 actionId 触发提交、提交并推送、更新、拉取、获取、推送、冲突解决与搁置入口。 */
    show: async (args: {
      actionId?: string;
      projectId?: string;
      projectPath?: string;
      prefillCommitMessage?: string;
      focusCommitMessage?: boolean;
      selectCommitMessage?: boolean;
      requestId?: number;
    }) => {
      return await ipcRenderer.invoke("gitWorkbench.show", args);
    },
    /** 监听主进程转发的 Git 工作台打开请求。 */
    onShowRequest: (handler: (payload: {
      actionId?: string;
      projectId?: string;
      projectPath?: string;
      prefillCommitMessage?: string;
      focusCommitMessage?: boolean;
      selectCommitMessage?: boolean;
      requestId?: number;
      receivedAt?: number;
    }) => void) => {
      const listener = (_: unknown, payload: {
        actionId?: string;
        projectId?: string;
        projectPath?: string;
        prefillCommitMessage?: string;
        focusCommitMessage?: boolean;
        selectCommitMessage?: boolean;
        requestId?: number;
        receivedAt?: number;
      }) => handler(payload);
      ipcRenderer.on("gitWorkbench:show", listener);
      return () => ipcRenderer.removeListener("gitWorkbench:show", listener);
    },
  },
  history: {
    /** 批量读取已绑定会话的标题。 */
    titles: (requests: unknown) => ipcRenderer.invoke("history.titles", requests),
    list: async (args: {
      scope?: "current_project" | "project_group" | "all_sessions";
      projectWslPath?: string;
      projectWinPath?: string;
      groupProjectWslPaths?: string[];
      groupProjectWinPaths?: string[];
      limit?: number;
      offset?: number;
      after?: import("./agentSessions/shared/sessionPagination").HistoryPageCursor;
      verifyPage?: boolean;
      preferIndex?: boolean;
      historyRoot?: string;
      recoveryHint?: {
        providerId?: string;
        threadId?: string;
        sessionId?: string;
        cwd?: string;
        startedAt?: number;
        verifyTurn?: boolean;
      };
      favoritesOnly?: boolean;
      query?: string;
      contentSearch?: boolean;
      controlSearch?: "query" | "title" | "id";
      controlProvider?: import("./history").ProviderId;
    }) => {
      return await ipcRenderer.invoke('history.list', args);
    },
    /** 正文索引跟随开关，不受搜索面板显隐影响。 */
    setBodySearchEnabled: (enabled: boolean) => ipcRenderer.invoke("history.setBodySearchEnabled", enabled),
    /** 正文发生提交或本轮结束后刷新可见查询。 */
    onBodyIndexUpdated: (handler: () => void) => {
      const listener = () => handler();
      ipcRenderer.on("history:body:updated", listener);
      return () => ipcRenderer.removeListener("history:body:updated", listener);
    },
    read: async (args: { filePath: string; providerId?: "codex" | "claude" | "gemini" | "antigravity" | "grok"; forceParse?: boolean }) => {
      return await ipcRenderer.invoke('history.read', args);
    },
    /** 打开独立历史服务，保留原完整读取接口的契约。 */
    detailOpen: (args: unknown) => ipcRenderer.invoke("history.detailOpen", args),
    /** 在完整索引完成前取得有界近期正文。 */
    detailPreview: (args: unknown) => ipcRenderer.invoke("history.detailPreview", args),
    detailCacheInfo: () => ipcRenderer.invoke("history.detailCacheInfo"),
    detailCacheClear: () => ipcRenderer.invoke("history.detailCacheClear"),
    /** 缓存后台回收时刷新用量。 */
    onDetailCacheChanged: (callback: () => void) => {
      /** 只通知变化，不向界面传递 IPC 事件对象。 */
      const listener = () => callback();
      ipcRenderer.on("history.detailCacheChanged", listener);
      return () => ipcRenderer.removeListener("history.detailCacheChanged", listener);
    },
    /** 查询全局筛选、命中及轮次目录。 */
    detailQuery: (args: unknown) => ipcRenderer.invoke("history.detailQuery", args),
    /** 读取当前窗口所需的完整消息。 */
    detailPage: (args: unknown) => ipcRenderer.invoke("history.detailPage", args),
    /** 批量确认历史正文相对引用的唯一本地目标。 */
    resolvePaths: (args: unknown) => ipcRenderer.invoke("history.resolvePaths", args),
    /** 用系统默认应用打开当前历史内容块的临时副本。 */
    openMarkdown: (text: string) => ipcRenderer.invoke("history.openMarkdown", text),
    /** 完整复制或导出，不经过界面已加载页拼接。 */
    detailOutput: (args: unknown) => ipcRenderer.invoke("history.detailOutput", args),
    /** 取消当前窗口发起的详情请求。 */
    detailCancel: (args: unknown) => ipcRenderer.invoke("history.detailCancel", args),
    /** 释放当前窗口的详情能力。 */
    detailClose: (args: unknown) => ipcRenderer.invoke("history.detailClose", args),
    /** 通过主进程读取当前 profile 的收藏列表。 */
    listFavorites: async () => {
      return await ipcRenderer.invoke('history.listFavorites');
    },
    listCustomTitles: () => ipcRenderer.invoke("history.listCustomTitles"),
    renameSession: (args: { providerId: string; id: string; title: string }) => ipcRenderer.invoke("history.renameSession", args),
    /** 通过主进程保存收藏开关并返回确认后的列表。 */
    setFavorite: async (args: { filePath: string; providerId?: string; id?: string; favorite: boolean }) => {
      return await ipcRenderer.invoke('history.setFavorite', args);
    },
    revertTurnDiff: async (args: { projectWinPath: string; diffText: string; cwd?: string; operation?: 'undo' | 'reapply' }) => {
      return await ipcRenderer.invoke('history.revertTurnDiff', args);
    },
    findEmptySessions: async () => {
      return await ipcRenderer.invoke('history.findEmptySessions');
    },
    getCodexRelationPlan: async (args: { filePath: string }) => {
      return await ipcRenderer.invoke('history.codexRelationPlan', args);
    },
    deleteCodexRelation: async (args: { filePath: string; version: string; mode: "current" | "tree" }) => {
      return await ipcRenderer.invoke('history.deleteCodexRelation', args);
    },
    findOrphanedCodexSubagents: async () => {
      return await ipcRenderer.invoke('history.findOrphanedCodexSubagents');
    },
    deleteOrphanedCodexSubagents: async (args: { filePaths: string[]; versions?: Record<string, string> }) => {
      return await ipcRenderer.invoke('history.deleteOrphanedCodexSubagents', args);
    },
    trash: async (args: { filePath: string }) => {
      return await ipcRenderer.invoke('history.trash', args);
    },
    trashMany: async (args: { filePaths: string[]; scope?: "sessions" | "empty" }) => {
      return await ipcRenderer.invoke('history.trashMany', args);
    },
    onIndexAdd: (handler: (payload: { items: any[] }) => void) => {
      const listener = (_: unknown, payload: { items: any[] }) => handler(payload);
      ipcRenderer.on('history:index:add', listener);
      return () => ipcRenderer.removeListener('history:index:add', listener);
    },
    onIndexUpdate: (handler: (payload: { item: any; titleOnly?: boolean }) => void) => {
      const listener = (_: unknown, payload: { item: any; titleOnly?: boolean }) => handler(payload);
      ipcRenderer.on('history:index:update', listener);
      return () => ipcRenderer.removeListener('history:index:update', listener);
    },
    onIndexRemove: (handler: (payload: { filePath: string }) => void) => {
      const listener = (_: unknown, payload: { filePath: string }) => handler(payload);
      ipcRenderer.on('history:index:remove', listener);
      return () => ipcRenderer.removeListener('history:index:remove', listener);
    },
    onIndexInvalidate: (handler: (payload: { reason?: string }) => void) => {
      const listener = (_: unknown, payload: { reason?: string }) => handler(payload || {} as any);
      ipcRenderer.on('history:index:invalidate', listener);
      return () => ipcRenderer.removeListener('history:index:invalidate', listener);
    },
    
  },
  settings: {
    getLoginStatus: () => ipcRenderer.invoke("settings.loginStatus"),
    onTray: (handler: (value: import("./trayState").TraySettings & { capture?: import("./captureSettings").CaptureSettings }) => void) => {
      const listener = (_: unknown, value: import("./trayState").TraySettings & { capture?: import("./captureSettings").CaptureSettings }) => handler(value);
      ipcRenderer.on("tray:settings", listener);
      return () => ipcRenderer.off("tray:settings", listener);
    },
    get: async () => {
      return await ipcRenderer.invoke('settings.get');
    },
    update: async (partial: any) => {
      return await ipcRenderer.invoke('settings.update', partial);
    },
    resolveRuntimeEnv: async (args: { terminal?: TerminalMode; distro?: string }) => {
      return await ipcRenderer.invoke('settings.resolveRuntimeEnv', args || {});
    },
    checkRuntimeCli: async (args: { terminal?: TerminalMode; distro?: string; startupCmd?: string }) => {
      return await ipcRenderer.invoke('settings.checkRuntimeCli', args || {});
    },
    codexRoots: async () => {
      const res = await ipcRenderer.invoke('settings.codexRoots');
      if (res && res.ok && Array.isArray(res.roots)) return res.roots as string[];
      return [] as string[];
    },
    createGlobalRule: (args: { providerId: BuiltInSessionProviderId; root: string }) => ipcRenderer.invoke("settings.createGlobalRule", args),
    sessionRoots: async (args: { providerId: BuiltInSessionProviderId }) => {
      const res = await ipcRenderer.invoke('settings.sessionRoots', args);
      if (res && res.ok && Array.isArray(res.roots)) return res.roots as string[];
      return [] as string[];
    },
  },
  onboarding: {
    get: async () => {
      return await ipcRenderer.invoke("onboarding.get");
    },
    update: async (partial: { yoloPromptHandled?: boolean; yoloPreference?: "enabled" | "disabled"; antigravityYoloPromptHandled?: boolean }) => {
      return await ipcRenderer.invoke("onboarding.update", partial);
    },
  },
  storage: {
    getAppDataInfo: async () => {
      return await ipcRenderer.invoke('storage.appData.info');
    },
    clearAppData: async (args?: { preserveSettings?: boolean }) => {
      return await ipcRenderer.invoke('storage.appData.clear', args);
    },
    purgeAppDataAndQuit: async () => {
      return await ipcRenderer.invoke('storage.appData.purgeAndQuit');
    },
    listAutoProfiles: async () => {
      return await ipcRenderer.invoke('storage.autoProfiles.info');
    },
    purgeAutoProfiles: async (args?: { includeCurrent?: boolean }) => {
      return await ipcRenderer.invoke('storage.autoProfiles.purge', args);
    },
    listWorktreeProfiles: async () => {
      return await ipcRenderer.invoke('storage.worktreeProfiles.info');
    },
    purgeWorktreeProfiles: async (args?: { includeCurrent?: boolean }) => {
      return await ipcRenderer.invoke('storage.worktreeProfiles.purge', args);
    },
  },
  wsl: {
    listDistros: async () => {
      const res = await ipcRenderer.invoke('wsl.listDistros');
      if (res && res.ok && Array.isArray(res.distros)) return res as { ok: true; distros: string[] };
      return { ok: false, distros: [] } as any;
    }
  }
  , providers: {
    inspectInstall: (distro: string) => ipcRenderer.invoke("providers.inspectInstall", distro),
    install: (request: import("./providers/installPlan").InstallRequest) => ipcRenderer.invoke("providers.install", request),
    cancelInstall: () => ipcRenderer.invoke("providers.cancelInstall"),
    onInstallProgress(callback: (progress: import("./providers/installPlan").InstallProgress) => void) {
      const listener = (_: unknown, progress: import("./providers/installPlan").InstallProgress) => callback(progress);
      ipcRenderer.on("providers:installProgress", listener);
      return () => ipcRenderer.removeListener("providers:installProgress", listener);
    },
    /** 按终端编号读取最近的原生命令结果。 */
    modelReceipt: (id: string) => ipcRenderer.invoke("providers.modelReceipt", id),
    /** 查询内置引擎的模型和推理档位。 */
    listModels: (args: import("./providers/modelCatalog").ModelListRequest) => ipcRenderer.invoke("providers.models", args),
    getUsageAuth: (providerId: string, source?: "settings") => ipcRenderer.invoke("providers.usageAuth", providerId, source),
    accounts: (request: unknown) => ipcRenderer.invoke("providers.accounts", request),
  }
  , codex: {
    getAccountInfo: (source?: "settings") => ipcRenderer.invoke("codex.accountInfo", source),
    getRateLimit: (source?: "settings") => ipcRenderer.invoke("codex.rateLimit", source),
    /** 在后台准备当前项目的 Ultrafast 清单。 */
    warmUltrafastCatalog: async (args: { wslPath?: string; winPath?: string; enabling?: boolean; terminal?: string; distro?: string; startupCmd?: string; terminalProxyEnabled?: boolean }) => {
      return await ipcRenderer.invoke('codex.warmUltrafastCatalog', args);
    },
    // 只允许检查已保存环境的后台，重启前主进程会再核对一次。
    inspectDaemon: (runtimeId?: string) => ipcRenderer.invoke("codex.daemon.inspect", runtimeId),
    restartDaemon: (ticket: string) => ipcRenderer.invoke("codex.daemon.restart", ticket),
    beforeLogin: (args: import("./codex/authBackups").CodexBeforeLoginRequest) => ipcRenderer.invoke("codex.authBackups.beforeLogin", args),
    /** 订阅已生效的官方登录，不转发身份或凭据。 */
    onLoginComplete(callback: () => void) {
      const listener = () => callback();
      ipcRenderer.on("codex:loginComplete", listener);
      return () => ipcRenderer.removeListener("codex:loginComplete", listener);
    },
    getBackupUsage: (id: string) => ipcRenderer.invoke("codex.authBackups.usage", id),
    listAuthBackups: async () => {
      return await ipcRenderer.invoke('codex.authBackups.list');
    },
    applyAuthBackup: async (args: import("./codex/authBackups").CodexSwitchRequest) => {
      return await ipcRenderer.invoke('codex.authBackups.apply', args);
    },
    deleteAuthBackup: async (args: { id: string }) => {
      return await ipcRenderer.invoke('codex.authBackups.delete', args);
    }
  }
  , claude: {
    getUsage: (source?: "settings") => ipcRenderer.invoke("claude.usage", source),
  }
  , gemini: {
    getUsage: (source?: "settings") => ipcRenderer.invoke("gemini.usage", source),
  }
  , antigravity: {
    getUsage: (source?: "settings") => ipcRenderer.invoke("antigravity.usage", source),
    keys: {
      list: async () => await ipcRenderer.invoke('antigravity.keys.list'),
      save: async (input: { id?: string; name: string; apiKey?: string; baseUrl?: string; model?: string }) => await ipcRenderer.invoke('antigravity.keys.save', input),
      remove: async (args: { id: string }) => await ipcRenderer.invoke('antigravity.keys.remove', args),
      setActive: async (args: { id: string }) => await ipcRenderer.invoke('antigravity.keys.setActive', args),
    },
  }
  , grok: {
    getUsage: (source?: "settings") => ipcRenderer.invoke("grok.usage", source),
  }
  , notifications: {
    // 轮次上报与联动功能无关，完成前由主进程确认只消费一次。
    turn: (id: string, action: string, at = 0, value?: string, name?: string): Promise<boolean> =>
      ipcRenderer.invoke("notifications.turn", id, action, at, value, name),
    setBadgeCount: (count: number) => {
      ipcRenderer.send('notifications:setBadge', { count });
    },
    // 同步任务栏角标状态，错误优先，其次完成数量，最后运行中提示。
    setTaskbarBadgeState: (state: { tasks?: import("./trayState").TrayTask[]; errorCount?: number; hasError?: boolean; completedCount?: number; runningCount?: number; hasRunningTask?: boolean }) => {
      ipcRenderer.send('notifications:setBadge', state);
    },
    showAgentCompletion: (payload: { tabId: string; turn?: number; provider?: string; session?: string; tabName?: string; projectName?: string; preview?: string; title: string; body: string; appTitle?: string }) => {
      ipcRenderer.send('notifications:agentComplete', payload);
    },
    /** 查看联动回复的原标签，窗口归属由主进程核对。 */
    focusTab: (tabId: string) => ipcRenderer.send("notifications.focusTab", tabId),
    // 监听外部完成及等待输入通知（各引擎 hook -> JSONL 桥接）。
    onExternalAgentComplete: (handler: (payload: any) => void) => {
      const listener = (_: unknown, payload: any) => handler(payload);
      ipcRenderer.on('notifications:externalAgentComplete', listener);
      return () => ipcRenderer.removeListener('notifications:externalAgentComplete', listener);
    },
    onFocusTab: (handler: (payload: { tabId: string }) => void) => {
      const listener = (_: unknown, payload: { tabId: string }) => handler(payload);
      ipcRenderer.on('notifications:focus-tab', listener);
      return () => ipcRenderer.removeListener('notifications:focus-tab', listener);
    }
  }
  , utils: {
    inputWindows: () => ipcRenderer.invoke("utils.inputWindows"),
    pickInputWindow: () => ipcRenderer.invoke("utils.pickInputWindow"),
    cancelInputWindowPick: () => ipcRenderer.send("utils.cancelInputWindowPick"),
    inputSkills: (args: unknown) => ipcRenderer.invoke("utils.inputSkills", args),
    /** 只解析用户拖入或粘贴的本地文件，内存文件返回空串。 */
    getPathForFile: (file: File): string => webUtils.getPathForFile(file),
    /**
     * 中文说明：普通调试日志。
     * - 受 `global.diagLog` 控制；
     * - 适用于临时排障与低优先级诊断。
     */
    perfLog: async (text: string) => {
      try { return await ipcRenderer.invoke('utils.perfLog', { text }); } catch (e) { return { ok: false, error: String(e) }; }
    },
    /**
     * 中文说明：白屏/强制刷新关键日志。
     * - 不受 `global.diagLog` 影响；
     * - 仅受 `global.whiteScreenLog` 统一控制。
     */
    perfLogCritical: async (text: string) => {
      try { return await ipcRenderer.invoke('utils.perfLogCritical', { text }); } catch (e) { return { ok: false, error: String(e) }; }
    },
    getWindowsInfo: async (): Promise<{ ok: boolean; platform?: string; buildNumber?: number; backend?: string; conptyAvailable?: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke('utils.getWindowsInfo'); } catch (e) { return { ok: false, error: String(e) } as any; }
    },
    // 主进程 PTY 日志开关：默认关闭；可在控制台调用 setDebugTerm(true/false)
    debugTermGet: async (): Promise<{ ok: boolean; enabled?: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke('utils.debugTerm.get'); } catch (e) { return { ok: false, error: String(e) }; }
    },
    debugTermSet: async (enabled: boolean): Promise<{ ok: boolean; error?: string }> => {
      try { return await ipcRenderer.invoke('utils.debugTerm.set', { enabled }); } catch (e) { return { ok: false, error: String(e) }; }
    },
    copyText: async (text: string) => {
      return await ipcRenderer.invoke('utils.copyText', { text });
    },
    readClipboardFiles: () => ipcRenderer.invoke('utils.readClipboardFiles'),
    /**
     * 将路径转换为当前系统可直接使用的格式（如 Windows 盘符路径）。
     */
    normalizePathForClipboard: async (p: string) => {
      return await ipcRenderer.invoke('utils.normalizePathForClipboard', { path: p });
    },
    readText: async () => {
      return await ipcRenderer.invoke('utils.readText');
    },
    /**
     * 将指定本地普通文件的 UTF-8 文本内容复制到系统剪贴板。
     */
    copyFileContents: async (p: string) => {
      return await ipcRenderer.invoke('utils.copyFileContents', { path: p });
    },
    saveText: async (content: string, defaultPath?: string) => {
      return await ipcRenderer.invoke('utils.saveText', { content, defaultPath });
    },
    /**
     * 中文说明：探测当前 Gemini CLI 版本对应的外部编辑器快捷键策略。
     */
    resolveGeminiExternalEditorShortcut: async (args: {
      terminal?: TerminalMode;
      distro?: string;
      startupCmd?: string;
    }) => {
      return await ipcRenderer.invoke('utils.gemini.versionShortcut', args);
    },
    /**
     * 中文说明：为 WSL 下的 Gemini 会话准备专用外部编辑器 env。
     * - 仅影响 CodexFlow 打开的当前 PTY；
     * - 仅在超长文本命中阈值时由渲染层启用。
     */
    prepareGeminiWslEditorEnv: async (args: {
      tabId: string;
      distro: string;
    }) => {
      return await ipcRenderer.invoke('utils.geminiWslEditor.prepareEnv', args);
    },
    /**
     * 中文说明：写入本次 Gemini WSL 外部编辑器发送使用的 source/status 文件。
     */
    writeGeminiWslEditorSource: async (args: {
      tabId: string;
      distro: string;
      content: string;
    }) => {
      return await ipcRenderer.invoke('utils.geminiWslEditor.writeSource', args);
    },
    /**
     * 中文说明：读取指定 tab 的 Gemini WSL 外部编辑器执行状态。
     */
    readGeminiWslEditorStatus: async (args: {
      tabId: string;
      distro: string;
    }) => {
      return await ipcRenderer.invoke('utils.geminiWslEditor.readStatus', args);
    },
    fetchJson: async (args: { url: string; timeoutMs?: number; headers?: Record<string, string> }) => {
      try { return await ipcRenderer.invoke('utils.fetchJson', args); } catch (e) { return { ok: false, error: String(e) }; }
    },
    showInFolder: async (p: string) => {
      return await ipcRenderer.invoke('utils.showInFolder', { path: p });
    },
    openPath: async (p: string) => {
      return await ipcRenderer.invoke('utils.openPath', { path: p });
    },
    openPathAtPosition: async (p: string, pos?: { line?: number; column?: number; projectPath?: string; editorOnly?: boolean; builtinId?: BuiltinIdeId }) => {
      return await ipcRenderer.invoke('utils.openPathAtPosition', { path: p, line: pos?.line, column: pos?.column, projectPath: pos?.projectPath, editorOnly: pos?.editorOnly, builtinId: pos?.builtinId });
    },
    detectEditor: async (id: BuiltinIdeId, refresh = false) => {
      return await ipcRenderer.invoke("utils.detectEditor", { id, refresh });
    },
    getProjectPreferredIde: async (projectPath: string) => {
      return await ipcRenderer.invoke("utils.projectIde.get", { projectPath });
    },
    // 设置或清除项目绑定的 IDE（兼容旧版 ideId 字符串与新版结构化 config）。
    // - 清除绑定请显式传入 null，避免遗漏参数导致误清除。
    setProjectPreferredIde: async (
      projectPath: string,
      config: ProjectIdePreference | BuiltinIdeId | null,
    ) => {
      if (typeof config === "string" || config === null) {
        return await ipcRenderer.invoke("utils.projectIde.set", { projectPath, ideId: config ?? null });
      }
      return await ipcRenderer.invoke("utils.projectIde.set", { projectPath, config });
    },
    openExternalUrl: async (url: string) => {
      return await ipcRenderer.invoke('utils.openExternalUrl', { url });
    },
    openExternalConsole: async (args: { admin?: boolean; terminal?: TerminalMode; wslPath?: string; winPath?: string; distro?: string; startupCmd?: string; title?: string; providerId?: string; source?: "accountLogin"; loginHint?: string; loginTicket?: string; runtimeId?: string }) => {
      return await ipcRenderer.invoke('utils.openExternalConsole', args);
    },
    // 兼容旧调用名
    openExternalWSLConsole: async (args: { terminal?: TerminalMode; wslPath?: string; winPath?: string; distro?: string; startupCmd?: string; title?: string }) => {
      return await ipcRenderer.invoke('utils.openExternalConsole', args);
    },
    pathExists: async (p: string, dirOnly?: boolean, windowsTerminal?: 'internal' | 'external') => {
      return await ipcRenderer.invoke('utils.pathExists', { path: p, dirOnly, windowsTerminal });
    }
    /** 获取当前用户主目录路径（轻量）。 */
    , getHomeDir: async () => {
      return await ipcRenderer.invoke('utils.getHomeDir');
    }
    , chooseFolder: async (args?: { title?: string; defaultPath?: string; multiSelections?: boolean }) => {
      return await ipcRenderer.invoke('utils.chooseFolder', args || {});
    }
    , chooseFiles: async (args?: { title?: string; defaultPath?: string; multiSelections?: boolean; filters?: Array<{ name: string; extensions: string[] }> }) => {
      return await ipcRenderer.invoke('utils.chooseFiles', args || {});
    }
    , listFonts: async (): Promise<string[]> => {
      try { const res = await ipcRenderer.invoke('utils.listFonts'); if (res && res.ok && Array.isArray(res.fonts)) return res.fonts as string[]; return []; } catch { return []; }
    }
    , listFontsDetailed: async (): Promise<Array<{ name: string; file?: string; monospace: boolean }>> => {
      try {
        const res = await ipcRenderer.invoke('utils.listFontsDetailed');
        if (res && res.ok && Array.isArray(res.fonts)) return res.fonts as Array<{ name: string; file?: string; monospace: boolean }>;
        return [];
      } catch { return []; }
    }
    , detectPwsh: async (): Promise<{ ok: boolean; available?: boolean; path?: string; error?: string }> => {
      try { return await ipcRenderer.invoke('utils.detectPwsh'); } catch (e: any) { return { ok: false, available: false, error: String(e) }; }
    }
  }
  , capture: {
    desktop: (layout: unknown) => ipcRenderer.invoke("capture.desktop", layout),
    detect: (bytes: Uint8Array) => ipcRenderer.invoke("capture.detect", bytes),
    frame: () => ipcRenderer.invoke("capture.frame"),
    info: () => ipcRenderer.invoke("capture.info"),
    submit: (data: unknown) => ipcRenderer.invoke("capture.submit", data),
    issue: (id: number) => ipcRenderer.invoke("capture.issue", id),
    copy: (bytes: Uint8Array) => ipcRenderer.invoke("capture.copy", bytes),
    save: (bytes: Uint8Array) => ipcRenderer.invoke("capture.save", bytes),
    recordingStorage: (revision?: string) => ipcRenderer.invoke("capture.recordingStorage", revision),
    storage: () => ipcRenderer.invoke("capture.storage"),
    historyLocation: (folder: string) => ipcRenderer.invoke("capture.historyLocation", folder),
    clearHistory: (kinds: string[], revision: string) => ipcRenderer.invoke("capture.clearHistory", { kinds, revision }),
    restorePin: () => ipcRenderer.invoke("capture.restorePin"),
    bind: () => ipcRenderer.invoke("capture.bind"),
    takeRecoveryNotices: () => ipcRenderer.invoke("capture.takeRecoveryNotices"),
    recording: (action: "pause" | "stop" | "restore") => ipcRenderer.send("capture.recording", action),
    onRecording: (callback: (value: import("./recording/region").RecordingStatus | null) => void) => {
      // 重新加载主窗口时补取当前录制状态。
      const listener = (_: Electron.IpcRendererEvent, value: import("./recording/region").RecordingStatus | null) => callback(value);
      ipcRenderer.on("capture.recording", listener);
      ipcRenderer.send("capture.recording", "status");
      return () => { ipcRenderer.off("capture.recording", listener); };
    },
    onShortcutConflict: (callback: (keys: string[], source?: "recording") => void) => {
      /** 只向页面传递最终注册失败的组合键。 */
      const listener = (_: Electron.IpcRendererEvent, keys: string[], source?: "recording") => callback(keys, source);
      ipcRenderer.on("capture:conflict", listener);
      return () => { ipcRenderer.off("capture:conflict", listener); };
    },
    throughPins: (restore = false) => ipcRenderer.invoke("capture.throughPins", restore),
    onShortcut: (callback: (mode: "input" | "pin" | "restore" | "record") => void) => {
      /** 只传递已知操作，不暴露事件对象。 */
      const listener = (_: Electron.IpcRendererEvent, mode: "input" | "pin" | "restore" | "record") => callback(mode);
      ipcRenderer.on("capture:shortcut",listener);
      return () => { ipcRenderer.off("capture:shortcut",listener); };
    },
    pin: (bytes?: Uint8Array) => ipcRenderer.invoke("capture.pin", bytes),
    ocr: (bytes: Uint8Array) => ipcRenderer.invoke("capture.ocr", bytes),
    selectWords: (bytes: Uint8Array) => ipcRenderer.invoke("capture.selectWords",bytes),
    translationLocales: () => ipcRenderer.invoke("capture.translationLocales"),
    translate: (value:import("./feedback/translationLanguages").TranslationRequest) => ipcRenderer.invoke("capture.translate",value),
  }
  , images: {
    saveCapture: (args: unknown) => ipcRenderer.invoke("images.saveCapture", args),
    /** 仅通知主进程保留草稿正在使用的图片。 */
    retainDrafts: (paths: string[]) => ipcRenderer.send("images.retainDrafts", paths),
    saveDataURL: async (args: { dataURL: string; projectWinRoot?: string; projectWslRoot?: string; projectName?: string; ext?: string; prefix?: string; providerId?: string; runtimeEnv?: TerminalMode; distro?: string }) => {
      return await ipcRenderer.invoke('images.saveDataURL', args);
    },
    clipboardHasImage: async () => {
      return await ipcRenderer.invoke('images.clipboardHasImage');
    },
    saveFromClipboard: async (args: { projectWinRoot?: string; projectWslRoot?: string; projectName?: string; prefix?: string; providerId?: string; runtimeEnv?: TerminalMode; distro?: string }) => {
      return await ipcRenderer.invoke('images.saveFromClipboard', args);
    },
    copyToClipboard: async (args: { localPath?: string; src?: string; fallbackSrc?: string }) => {
      return await ipcRenderer.invoke('images.copyToClipboard', args);
    },
    materializePreviewURL: async (args: { src?: string }) => {
      return await ipcRenderer.invoke('images.materializePreviewURL', args);
    },
    trash: async (args: { winPath: string }) => {
      return await ipcRenderer.invoke('images.trash', args);
    }
  }
});

// 确保预加载脚本以 CommonJS 导出，避免打包后在非模块环境使用 import 失败
module.exports = {};

// ---- 统一调试配置：同步关键项到全局只读缓存（供渲染层直接读取，避免多次 IPC）----
function __applyDebugGlobals(cfg: any) {
  try {
    (globalThis as any).__cf_diag_log__ = !!(cfg?.global?.diagLog);
    (globalThis as any).__cf_ui_debug_cache__ = !!(cfg?.renderer?.uiDebug);
    (globalThis as any).__cf_notif_debug_cache__ = !!(cfg?.renderer?.notifications?.debug);
    (globalThis as any).__cf_notif_menu_mode__ = String(cfg?.renderer?.notifications?.menu || 'auto');
    (globalThis as any).__cf_term_debug__ = !!(cfg?.terminal?.frontend?.debug);
    (globalThis as any).__cf_disable_pin__ = !!(cfg?.terminal?.frontend?.disablePin);
    (globalThis as any).__cf_at_debug__ = !!(cfg?.renderer?.atSearchDebug);
    (globalThis as any).__cf_history_debug__ = !!(cfg?.history?.debug);
    (globalThis as any).__cf_updates_skip__ = String(cfg?.updates?.skipVersion || '');
  } catch {}
}

async function __refreshDebugGlobals() {
  try { const cfg = await ipcRenderer.invoke('debug.get'); __applyDebugGlobals(cfg); } catch {}
}

try { __refreshDebugGlobals(); } catch {}
ipcRenderer.on('debug:changed', () => { try { __refreshDebugGlobals(); } catch {} });

// ---- 渲染进程诊断日志 ----
try {
  (async () => {
    let DIAG = false;
    let WHITE_SCREEN_DIAG = true;
    try {
      const cfg = await ipcRenderer.invoke('debug.get');
      DIAG = !!(cfg && cfg.global && cfg.global.diagLog);
      WHITE_SCREEN_DIAG = !cfg || !cfg.global || cfg.global.whiteScreenLog !== false;
    } catch {}
    if (WHITE_SCREEN_DIAG) {
      window.addEventListener('error', (e) => {
        try { ipcRenderer.invoke('utils.perfLogCritical', { text: `[renderer:error] ${e?.message} at ${e?.filename}:${e?.lineno}:${e?.colno}` }); } catch {}
      });
      window.addEventListener('unhandledrejection', (e) => {
        try {
          const reason = (e as any)?.reason;
          const msg = typeof reason === 'string' ? reason : (reason && (reason.stack || reason.message)) || String(reason);
          ipcRenderer.invoke('utils.perfLogCritical', { text: `[renderer:unhandledrejection] ${msg}` });
        } catch {}
      });
    }
    if (DIAG) {
      const _err = console.error.bind(console);
      console.error = (...args: any[]) => {
        try { ipcRenderer.invoke('utils.perfLog', { text: `[console.error] ${args.map((x) => (typeof x === 'string' ? x : (x && (x.stack || x.message)) || JSON.stringify(x))).join(' ')}` }); } catch {}
        try { _err(...args); } catch {}
      };
      const _warn = console.warn.bind(console);
      console.warn = (...args: any[]) => {
        try { ipcRenderer.invoke('utils.perfLog', { text: `[console.warn] ${args.map((x) => (typeof x === 'string' ? x : (x && (x.stack || x.message)) || JSON.stringify(x))).join(' ')}` }); } catch {}
        try { _warn(...args); } catch {}
      };
    }
  })();
} catch {}
