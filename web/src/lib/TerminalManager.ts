// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import {
  createTerminalAdapter,
  type TerminalAdapterAPI,
  type TerminalCursorTextSnapshot,
  type TerminalCursorTextSnapshotOptions,
  type TerminalScrollSnapshot,
  type TerminalScrollToBottomOptions,
} from '@/adapters/TerminalAdapter';
import { isBuiltInAgentProviderId, type BuiltInAgentProviderId } from "./providers/ids";
import { activeSelection, agentPromptReady, claudeReplyReady, isLegacyGeminiPrompt, modelResponseChecks } from "./providers/model-terminal";
import { CODEX_MENU_TAIL, fillPrompt, planWindowsDraft, wantsEditor } from "./prompt-editor";
import { readClaudeTurnPhase } from "./claude-turn-state";
import { isWindowsLikeTerminal, type TerminalMode } from '@/lib/shell';
import type { CodexProgramState, TerminalProgramStatus } from '@/lib/terminal-program-status';
import {
  getTerminalTheme,
  normalizeTerminalAppearance,
  type TerminalAppearance,
} from '@/lib/terminal-appearance';
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START,
  TerminalPasteError,
  buildBracketedPastePayload,
  getPasteEnterDelayMs,
  getPasteSubmitMinWaitMs,
  isClaudeProvider,
  isCodexProvider,
  isGeminiLikeProvider,
  isGeminiProvider,
  isGrokProvider,
  stripTrailingNewlines,

} from '@/lib/terminal-send';
import { createClaudeFoldCheck, isClaudeLargePaste, readInputBox, showsEnding, stripEcho } from "./send-echo";

type TerminalSendScreenAckMatch = {
  matchedMarker: string;
  stablePolls?: number;
  snapshot: TerminalCursorTextSnapshot;
};

type TerminalSendScreenAckProbe = {
  read: () => TerminalSendScreenAckMatch | null;
  shortEcho?: () => boolean | undefined;
};

type GeminiPasteChunkPlan = {
  chunks: string[];
  dispatchDurationMs: number;
};

type GeminiExternalEditorKind = "wsl";
type GeminiExternalEditorShortcut = "ctrlG" | "ctrlX" | "auto";
export type GeminiExternalEditorShortcutSource = GeminiExternalEditorShortcut | (() => Promise<GeminiExternalEditorShortcut>);

type GeminiExternalEditorTransport = {
  kind: GeminiExternalEditorKind;
  writeSource: (args: { tabId: string; content: string }) => Promise<any>;
  readStatus: (args: { tabId: string }) => Promise<any>;
};

type TerminalSendOptions = {
  onSubmitted?: (at: number) => void;
  /** 联动请求是否仍然有效，放行正文和提交前各确认一次。 */
  authorized?: () => Promise<boolean>;
  scheduled?: boolean;
  valid?: () => boolean;
  providerId?: string | null;
  terminalMode?: TerminalMode | null;
  projectWinRoot?: string;
  projectWslRoot?: string;
  projectName?: string;
  distro?: string;
  hasInputBlocks?: boolean;
  duringTurn?: boolean;
  initial?: boolean;
  requireEmptyPrompt?: boolean;
  geminiWslEditorReady?: boolean;
  geminiExternalEditorShortcut?: GeminiExternalEditorShortcutSource;
  /** Grok 图片附件路径；每个路径必须作为独立 paste 事件发送。 */
  attachmentPaths?: string[];
};

const TERMINAL_OUTPUT_TIMEOUT_MS = 8000;
const TERMINAL_SEND_SCREEN_ACK_POLL_MS = 40;
const TERMINAL_SEND_SCREEN_ACK_STABLE_POLLS = 2;
const TERMINAL_SEND_SCROLLED_STABLE_POLLS = 10;
const CODEX_LARGE_PASTE_CHAR_THRESHOLD = 1000;
const CODEX_WINDOWS_NATIVE_PASTE_CHAR_THRESHOLD = 4096;
const CODEX_WINDOWS_NATIVE_PASTE_TIMEOUT_MS = 4000;
const CODEX_WINDOWS_FAST_SUBMIT_DELAY_MS = 32;
const CODEX_WINDOWS_PASTE_BURST_SETTLE_MS = 140;
const CODEX_WINDOWS_FAST_SUBMIT_MAX_WAIT_MS = 1000;
const GEMINI_LARGE_PASTE_LINE_THRESHOLD = 5;
const GEMINI_LARGE_PASTE_CHAR_THRESHOLD = 500;
const GEMINI_HUGE_PASTE_CHUNK_THRESHOLD = 900;
const GEMINI_HUGE_PASTE_CHUNK_SIZE = 128;
const GEMINI_HUGE_PASTE_CHUNK_MAX_LINES = 1;
const GEMINI_HUGE_PASTE_FINAL_CHUNK_SIZE = 80;
const GEMINI_HUGE_PASTE_CHUNK_DELAY_MS = 96;
const GEMINI_HUGE_PASTE_CHUNK_YIELD_EVERY = 4;
const GEMINI_HUGE_PASTE_CHUNK_YIELD_MS = 384;
const GEMINI_WSL_EDITOR_STATUS_POLL_MS = 40;
const GEMINI_WSL_EDITOR_STATUS_TIMEOUT_MS = 15000;

const GEMINI_WSL_EDITOR_TRIGGER_CHAR_THRESHOLD = 12000;
const GEMINI_WSL_EDITOR_TRIGGER_DISPATCH_THRESHOLD_MS = 2500;
const GROK_PASTE_CHIP_DISPLAY_BYTES = 10_000;
const GROK_PASTE_CHIP_MIN_LINES = 4;
const GROK_ATTACHMENT_PASTE_GAP_MS = 100;
const TERMINAL_PTY_RESIZE_STABLE_DELAY_MS = 220;
const TERMINAL_PTY_RESIZE_MIN_INTERVAL_MS = 320;
const TERMINAL_PTY_RESIZE_MAX_DEFER_MS = 1200;
const TERMINAL_PTY_RESIZE_REPLAY_GUARD_MS = 2500;
const TERMINAL_RESIZE_DEBOUNCE_MS = 150;
const TERMINAL_WINDOW_RESIZE_FAST_DEBOUNCE_MS = 220;
const TERMINAL_WINDOW_RESIZE_STABLE_DEBOUNCE_MS = 1280;
const TERMINAL_WINDOW_RESIZE_STABLE_QUIET_MS = 1600;
const TERMINAL_WINDOW_RESIZE_STABLE_RETRY_MS = 180;
const TERMINAL_WINDOW_RESIZE_STABLE_SAMPLE_COUNT = 2;
const TERMINAL_WINDOW_RESIZE_SESSION_IDLE_MS = 1800;
const TERMINAL_WINDOW_RESIZE_SESSION_MAX_MS = 9000;
const TERMINAL_HOST_LAYOUT_ANCESTOR_LIMIT = 12;
const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/**
 * 渲染进程侧的 PTY 接口抽象，便于将 TerminalManager 从具体的 window.host.pty 解耦以实现复用。
 */
export interface HostPtyAPI {
  draft?: import("../../../electron/promptEditor").DraftTransport;
  /** 查询当前 PTY 的 Codex 首尾跳转能力。 */
  codexTranscriptJump?: (id: string) => Promise<{ ok: boolean; supported?: boolean; maxPromptPoints?: number }>;
  /** 为整段原生粘贴准备和释放剪贴板租借。 */
  beginNativePaste?: (id: string, text: string) => Promise<{ ok: boolean; token?: string; error?: string }>;
  finishNativePaste?: (id: string, token: string) => Promise<{ ok: boolean; error?: string }>;
  onData: (id: string, handler: (data: string, snapshot?: boolean, codexState?: CodexProgramState) => void, includeBacklog?: boolean) => (() => void);
  write: (id: string, data: string, user?: boolean) => void;
  /** 通知主进程 xterm.js 已完成双向绑定，并同步当前终端主题色。 */
  ready?: (id: string, colors?: { foreground: string; background: string }) => void;
  resize: (id: string, cols: number, rows: number) => void;
  close: (id: string) => void;
  // 可选：暂停/恢复数据流及清屏（与 ConPTY 同步）
  pause?: (id: string) => void;
  resume?: (id: string) => void;
  clear?: (id: string) => void;
  /** 中文说明：读取 PTY 的尾部输出缓存（用于渲染进程 reload/HMR 后恢复滚动区）。 */
  backlog?: (id: string, args?: { maxChars?: number }) => Promise<{ ok: boolean; data?: string; error?: string }>;
  onExit?: (handler: (payload: { id: string; exitCode?: number }) => void) => (() => void);
}

type ResizePtyPauseState = {
  ptyId: string;
  source: string;
  since: number;
  cancelResume?: () => void;
};

type TerminalHostRectSnapshot = {
  width: number;
  height: number;
  parentWidth: number;
  parentHeight: number;
};

type WindowResizeDirection = "expand" | "shrink" | "mixed" | "unknown";

type WindowResizeSessionState = {
  startedAt: number;
  lastActivityAt: number;
  source: string;
  lastRect?: TerminalHostRectSnapshot;
  rectChangeCount: number;
  direction: WindowResizeDirection;
};

type WindowResizeStableSample = {
  size?: { cols: number; rows: number };
  rect?: TerminalHostRectSnapshot;
  count: number;
};

/**
 * TerminalManager 负责：
 * - 为每个 tab 创建并持有一个持久化的 DOM container（避免因 React 卸载而销毁 xterm 实例）
 * - 管理 TerminalAdapter 实例的创建、mount、dispose
 * - 负责将 PTY I/O 与对应 adapter 进行桥接（onData / onKey）
 *
 * 设计目标：将和具体 host/pty 实现解耦，便于在未来提取成独立包或在不同宿主上复用。
 */
export default class TerminalManager {
  // 调试辅助：统一配置
  private dbgEnabled(): boolean { try { return !!(globalThis as any).__cf_term_debug__; } catch { return false; } }
  private dlog(msg: string): void { if (this.dbgEnabled()) { try { (window as any).host?.utils?.perfLog?.(`[tm] ${msg}`); } catch {} } }
  /**
   * 中文说明：写入终端滚动链路诊断日志；默认关闭，仅在终端前端调试开关开启时进入 perf.log。
   */
  private logScrollDiagnostic(message: string): void {
    if (!this.dbgEnabled()) return;
    try { void (window as any).host?.utils?.perfLogCritical?.(`[terminal.scroll-debug tm] ${message}`); } catch {}
  }

  /**
   * 中文说明：判断当前元素是否是页面侧可编辑控件，用于避免终端自动聚焦抢走输入框光标。
   */
  private isPageEditableElement(element: Element | null | undefined): boolean {
    if (!element || typeof (element as any).closest !== "function") return false;
    try {
      if ((element as HTMLElement).closest(".xterm, .cf-terminal-chrome")) return false;
      const editable = (element as HTMLElement).closest("input, textarea, select, [contenteditable], [role='textbox']");
      if (!editable) return false;
      if (editable instanceof HTMLInputElement) {
        const type = String(editable.type || "text").toLowerCase();
        return !NON_TEXT_INPUT_TYPES.has(type);
      }
      if (editable instanceof HTMLTextAreaElement || editable instanceof HTMLSelectElement) return true;
      const contentEditable = editable.getAttribute("contenteditable");
      if (contentEditable !== null) {
        const normalizedContentEditable = contentEditable.trim().toLowerCase();
        if (normalizedContentEditable !== "false") return true;
      }
      return editable.getAttribute("role") === "textbox";
    } catch {
      return false;
    }
  }

  /**
   * 中文说明：判断是否应保留现有页面输入焦点；若用户正在输入框中编辑，终端刷新/挂载不能抢焦点。
   */
  private shouldPreserveCurrentEditableFocus(tabId: string): boolean {
    try {
      const active = document.activeElement as HTMLElement | null;
      if (!active || active === document.body || active === document.documentElement) return false;
      const container = this.containers[tabId];
      if (container && container.contains(active)) return false;
      return this.isPageEditableElement(active);
    } catch {
      return false;
    }
  }

  /**
   * 中文说明：在不会打断页面输入框编辑时聚焦终端。
   */
  private focusAdapterIfSafe(tabId: string, source: string): boolean {
    if (this.shouldPreserveCurrentEditableFocus(tabId)) {
      this.dlog(`focus.skip tab=${tabId} source=${source} reason=editable-active`);
      this.logScrollDiagnostic(`focus.skip tab=${tabId} source=${source} reason=editable-active`);
      return false;
    }
    try {
      const adapter = this.adapters[tabId];
      if (typeof adapter?.focus !== "function") return false;
      adapter.focus();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 中文说明：格式化当前 tab 的宿主尺寸，辅助判断输入区高度变化是否触发终端 resize。
   */
  private formatHostRect(tabId: string): string {
    if (!this.dbgEnabled()) return "";
    try {
      const host = this.hostElByTab[tabId];
      if (!host) return "host=n/a";
      const r = host.getBoundingClientRect();
      const pr = host.parentElement ? host.parentElement.getBoundingClientRect() : null;
      const style = window.getComputedStyle(host);
      const hidden = style.display === "none" || style.visibility === "hidden";
      return `host=${Math.round(r.width)}x${Math.round(r.height)} parent=${pr ? `${Math.round(pr.width)}x${Math.round(pr.height)}` : "n/a"} hidden=${hidden ? "1" : "0"}`;
    } catch {
      return "host=error";
    }
  }
  private sendTraceSeq = 0;
  /** 助手占用终端期间暂存用户按键，引擎恢复后按原顺序交还。 */
  private heldInput = new Map<string, string[]>();
  private editorRecovery = new Map<string, { pending: boolean; pasteScope?: string }>();
  private sending = new Map<string, () => void>();
  private codexLimits = new Map<string, Promise<number | undefined>>();
  private submittedPtyByTab = new Map<string, string>();
  private pasting = new Set<string>();
  private adapters: Record<string, TerminalAdapterAPI | null> = {};
  private containers: Record<string, HTMLDivElement | null> = {};
  private scrollSnapshotByTab: Record<string, TerminalScrollSnapshot | null> = {};
  private unsubByTab: Record<string, (() => void) | null> = {};
  private inputUnsubByTab: Record<string, (() => void) | null> = {};
  private resizeUnsubByTab: Record<string, (() => void) | null> = {};
  private windowResizeCleanupByTab: Record<string, (() => void) | null> = {};
  private hostResizeObserverByTab: Record<string, ResizeObserver | null> = {};
  private lastSentSizeByTab: Record<string, { cols: number; rows: number } | undefined> = {};
  private pendingTimerByTab: Record<string, number | undefined> = {};
  private pendingSizeByTab: Record<string, { cols: number; rows: number } | undefined> = {};
  private pendingPtyResizeTimerByTab: Record<string, number | undefined> = {};
  private pendingPtyResizeSinceByTab: Record<string, number | undefined> = {};
  private resizePtyPauseByTab: Record<string, ResizePtyPauseState | undefined> = {};
  private lastPtyResizeAtByTab: Record<string, number | undefined> = {};
  private windowResizeSessionByTab: Record<string, WindowResizeSessionState | undefined> = {};
  private lastHostRectByTab: Record<string, TerminalHostRectSnapshot | undefined> = {};
  private isAnimatingByTab: Record<string, boolean> = {};
  private resizeScheduleSeqByTab: Record<string, number | undefined> = {};
  private resizeFlushSeqByTab: Record<string, number | undefined> = {};
  private resizePtySeqByTab: Record<string, number | undefined> = {};
  private adapterResizeReadyUnsubByTab: Record<string, (() => void) | null> = {};
  private hostElByTab: Record<string, HTMLElement | null> = {};
  private boundPtyByTab: Record<string, string | undefined> = {};
  private codexStateByTab: Record<string, CodexProgramState | undefined> = {};
  private lastResumeAllPtyAt = 0;
  private windowResizeStableSampleByTab: Record<string, WindowResizeStableSample | undefined> = {};
  private getPtyId: (tabId: string) => string | undefined;
  private hostPty: HostPtyAPI;
  private appearance: TerminalAppearance = normalizeTerminalAppearance();
  private lastFocusedTabId: string | null = null;

  /**
   * 生成 tab 内递增的 resize 调度序号。
   */
  private nextResizeScheduleSeq(tabId: string): number {
    const next = (this.resizeScheduleSeqByTab[tabId] || 0) + 1;
    this.resizeScheduleSeqByTab[tabId] = next;
    return next;
  }

  /**
   * 生成 tab 内递增的 resize flush 序号。
   */
  private nextResizeFlushSeq(tabId: string): number {
    const next = (this.resizeFlushSeqByTab[tabId] || 0) + 1;
    this.resizeFlushSeqByTab[tabId] = next;
    return next;
  }

  /**
   * 生成 tab 内递增的 PTY resize 序号。
   */
  private nextResizePtySeq(tabId: string): number {
    const next = (this.resizePtySeqByTab[tabId] || 0) + 1;
    this.resizePtySeqByTab[tabId] = next;
    return next;
  }

  /**
   * 获取当前高精度时间戳，用于 resize 防抖与日志。
   */
  private nowMs(): number {
    return typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  /**
   * 格式化 resize 调度状态，用于串联 debounce、flush 与 PTY resize。
   */
  private formatResizeDebugState(tabId: string): string {
    if (!this.dbgEnabled()) return "";
    const last = this.lastSentSizeByTab[tabId];
    const pending = this.pendingSizeByTab[tabId];
    const pause = this.resizePtyPauseByTab[tabId];
    const now = this.nowMs();
    const lastPtyAt = this.lastPtyResizeAtByTab[tabId];
    const windowSession = this.windowResizeSessionByTab[tabId];
    const pendingPtySince = this.pendingPtyResizeSinceByTab[tabId];
    const lastPtyAgo = typeof lastPtyAt === "number" ? Math.round(now - lastPtyAt) : "n/a";
    const windowResizeAgo = windowSession ? Math.round(now - windowSession.lastActivityAt) : "n/a";
    const windowSessionFor = windowSession ? Math.round(now - windowSession.startedAt) : "n/a";
    const windowRectChanges = windowSession ? windowSession.rectChangeCount : "n/a";
    const windowDirection = windowSession ? windowSession.direction : "n/a";
    const pendingPtyFor = typeof pendingPtySince === "number" ? Math.round(now - pendingPtySince) : "n/a";
    const pauseFor = pause ? Math.round(now - pause.since) : "n/a";
    return `schedSeq=${this.resizeScheduleSeqByTab[tabId] || 0} flushSeq=${this.resizeFlushSeqByTab[tabId] || 0} ptySeq=${this.resizePtySeqByTab[tabId] || 0} pendingTimer=${typeof this.pendingTimerByTab[tabId] === "number" ? "1" : "0"} ptyDefer=${typeof this.pendingPtyResizeTimerByTab[tabId] === "number" ? "1" : "0"} ptyPaused=${pause ? "1" : "0"} ptyPausedFor=${pauseFor} lastSent=${last ? `${last.cols}x${last.rows}` : "n/a"} pending=${pending ? `${pending.cols}x${pending.rows}` : "n/a"} anim=${this.isAnimatingByTab[tabId] ? "1" : "0"} lastPtyAgo=${lastPtyAgo} winResizeAgo=${windowResizeAgo} winSessionFor=${windowSessionFor} winRectChanges=${windowRectChanges} winDir=${windowDirection} ptyDeferFor=${pendingPtyFor}`;
  }

  /**
   * 判断两个终端尺寸是否完全一致。
   * @param a 第一个尺寸
   * @param b 第二个尺寸
   */
  private isSameTerminalSize(
    a: { cols: number; rows: number } | undefined,
    b: { cols: number; rows: number } | undefined,
  ): boolean {
    return !!a && !!b && a.cols === b.cols && a.rows === b.rows;
  }

  /**
   * 读取宿主元素和父容器的当前布局尺寸，用于判断窗口 resize 会话是否仍在变化。
   * @param tabId tab 标识
   */
  private readHostRectSnapshot(tabId: string): TerminalHostRectSnapshot | undefined {
    try {
      const host = this.hostElByTab[tabId];
      if (!host) return undefined;
      const r = host.getBoundingClientRect();
      const pr = host.parentElement ? host.parentElement.getBoundingClientRect() : null;
      return {
        width: Math.round(r.width),
        height: Math.round(r.height),
        parentWidth: pr ? Math.round(pr.width) : -1,
        parentHeight: pr ? Math.round(pr.height) : -1,
      };
    } catch {
      return undefined;
    }
  }

  /**
   * 判断两个宿主布局快照是否相同。
   * @param a 第一个宿主布局快照
   * @param b 第二个宿主布局快照
   */
  private isSameHostRectSnapshot(
    a: TerminalHostRectSnapshot | undefined,
    b: TerminalHostRectSnapshot | undefined,
  ): boolean {
    return !!a
      && !!b
      && a.width === b.width
      && a.height === b.height
      && a.parentWidth === b.parentWidth
      && a.parentHeight === b.parentHeight;
  }

  /**
   * 根据前后宿主尺寸判断窗口 resize 的主方向。
   * @param previous 前一个宿主布局快照
   * @param next 下一个宿主布局快照
   */
  private resolveWindowResizeDirection(
    previous: TerminalHostRectSnapshot | undefined,
    next: TerminalHostRectSnapshot | undefined,
  ): WindowResizeDirection {
    if (!previous || !next) return "unknown";
    const widthDelta = next.width - previous.width;
    const heightDelta = next.height - previous.height;
    const meaningfulWidth = Math.abs(widthDelta) > 2;
    const meaningfulHeight = Math.abs(heightDelta) > 2;
    if (!meaningfulWidth && !meaningfulHeight) return "unknown";
    if (widthDelta >= 0 && heightDelta >= 0 && (meaningfulWidth || meaningfulHeight)) return "expand";
    if (widthDelta <= 0 && heightDelta <= 0 && (meaningfulWidth || meaningfulHeight)) return "shrink";
    return "mixed";
  }

  /**
   * 合并窗口 resize 方向，保留多段过程中出现的混合变化信号。
   * @param previous 既有方向
   * @param next 本次方向
   */
  private mergeWindowResizeDirection(
    previous: WindowResizeDirection | undefined,
    next: WindowResizeDirection,
  ): WindowResizeDirection {
    if (!previous || previous === "unknown") return next;
    if (next === "unknown" || next === previous) return previous;
    return "mixed";
  }

  /**
   * 通知 Adapter 宿主布局 resize 已开始，用于提前保存底部跟随锚点。
   * @param tabId tab 标识
   * @param source 触发来源
   */
  private notifyAdapterLayoutResizeStart(tabId: string, source: string): void {
    try {
      this.adapters[tabId]?.notifyLayoutResizeStart?.(source);
    } catch {}
  }

  /**
   * 记录窗口 resize 会话活动，用于把 maximize/restore 及其后续 RO 布局反馈合并到最终尺寸。
   * @param tabId tab 标识
   * @param source 触发来源
   */
  private markWindowResizeActivity(tabId: string, source: string): void {
    const now = this.nowMs();
    const existing = this.getActiveWindowResizeSession(tabId);
    const nextRect = this.readHostRectSnapshot(tabId);
    const previousRect = existing?.lastRect ?? this.lastHostRectByTab[tabId];
    if (source !== "window" && existing && this.isSameHostRectSnapshot(existing.lastRect, nextRect)) {
      if (nextRect) this.lastHostRectByTab[tabId] = nextRect;
      this.notifyAdapterLayoutResizeStart(tabId, source);
      return;
    }
    const rectChanged = !this.isSameHostRectSnapshot(previousRect, nextRect);
    const direction = this.mergeWindowResizeDirection(
      existing?.direction,
      this.resolveWindowResizeDirection(previousRect, nextRect),
    );
    if (rectChanged) {
      delete this.windowResizeStableSampleByTab[tabId];
    }
    this.windowResizeSessionByTab[tabId] = {
      startedAt: existing?.startedAt ?? now,
      lastActivityAt: now,
      source,
      lastRect: nextRect ?? existing?.lastRect,
      rectChangeCount: (existing?.rectChangeCount ?? 0) + (rectChanged ? 1 : 0),
      direction,
    };
    if (nextRect) this.lastHostRectByTab[tabId] = nextRect;
    this.notifyAdapterLayoutResizeStart(tabId, source);
    this.logScrollDiagnostic(`window.resize tab=${tabId} source=${source} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
  }

  /**
   * 获取仍有效的窗口 resize 会话；超出空闲或最大持有时间后自动过期。
   * @param tabId tab 标识
   */
  private getActiveWindowResizeSession(tabId: string): WindowResizeSessionState | undefined {
    const session = this.windowResizeSessionByTab[tabId];
    if (!session) return undefined;
    const now = this.nowMs();
    const sessionAge = now - session.startedAt;
    const idleAge = now - session.lastActivityAt;
    if (
      sessionAge > TERMINAL_WINDOW_RESIZE_SESSION_MAX_MS
      || idleAge > TERMINAL_WINDOW_RESIZE_SESSION_IDLE_MS
    ) {
      delete this.windowResizeSessionByTab[tabId];
      delete this.windowResizeStableSampleByTab[tabId];
      return undefined;
    }
    return session;
  }

  /**
   * 判断当前是否仍处在窗口 resize 会话内。
   * @param tabId tab 标识
   */
  private isWindowResizeSessionActive(tabId: string): boolean {
    return !!this.getActiveWindowResizeSession(tabId);
  }

  /**
   * 判断 PTY 是否正处于缩放或刚完成缩放，用于识别终端全屏重绘产生的历史输出回放。
   * @param tabId tab 标识
   */
  isPtyResizeReplayWindowActive(tabId: string): boolean {
    const id = String(tabId || "").trim();
    if (!id) return false;
    if (this.isWindowResizeSessionActive(id)) return true;
    // 同尺寸的布局复测不会下发缩放，不能在助手写盘后把它误判为终端回放。
    if (typeof this.pendingTimerByTab[id] === "number" && !this.isSameTerminalSize(this.pendingSizeByTab[id], this.lastSentSizeByTab[id])) return true;
    if (typeof this.pendingPtyResizeTimerByTab[id] === "number") return true;
    if (typeof this.pendingPtyResizeSinceByTab[id] === "number") return true;
    if (this.resizePtyPauseByTab[id]) return true;

    const lastPtyResizeAt = this.lastPtyResizeAtByTab[id];
    if (typeof lastPtyResizeAt !== "number") return false;
    return Math.max(0, this.nowMs() - lastPtyResizeAt) <= TERMINAL_PTY_RESIZE_REPLAY_GUARD_MS;
  }

  /** 预约列表刚挂载时，尺寸观察回调可能还没执行。先用当前布局同步测量，再判断能否领取。 */
  canClaimScheduledMessage(tabId: string): boolean {
    if (this.isPtyResizeReplayWindowActive(tabId) || this.hasPendingTerminalOutput(tabId)) return false;
    const adapter = this.adapters[tabId];
    if (adapter?.measureResize && this.hostElByTab[tabId]) {
      const size = this.measureAdapterResize(tabId, adapter, "scheduled");
      if (size && this.shouldSendResize(tabId, size, true)) {
        this.scheduleResizeSync(tabId, true);
        if (this.isPtyResizeReplayWindowActive(tabId)) return false;
      }
    }
    return true;
  }

  /**
   * 判断指定终端是否仍有 PTY 输出等待 xterm 解析。
   * @param tabId tab 标识
   */
  hasPendingTerminalOutput(tabId: string): boolean {
    const id = String(tabId || "").trim();
    return !!id && this.adapterHasPendingWriteWork(id);
  }

  /** 取消后助手可能还在等引擎来领取，退出前发送必然失败，预约应继续等待。 */
  async isEditorClosing(ptyId: string): Promise<boolean> {
    if (!this.editorRecovery.has(ptyId)) return false;
    const state = await this.hostPty.draft?.(ptyId, { op: "capability" }).catch(() => undefined);
    return !!state && !state.ok && !state.error;
  }

  /** 只等待已绑定终端的输出，不把换绑、销毁或超时当成空输入框。 */
  async waitForPromptOutput(tabId: string, deadline = this.nowMs() + TERMINAL_OUTPUT_TIMEOUT_MS): Promise<boolean> {
    const adapter = this.adapters[tabId];
    while (this.hasPendingTerminalOutput(tabId)) {
      const remaining = deadline - this.nowMs();
      if (remaining <= 0) return false;
      if (adapter?.waitForWriteDrain && !await adapter.waitForWriteDrain(remaining)) return false;
      // 无解析通知或排空时又有新帧，按读屏间隔重查，避免连续空转。
      if (this.hasPendingTerminalOutput(tabId)) await this.sleep(Math.min(remaining, TERMINAL_SEND_SCREEN_ACK_POLL_MS));
      if (this.adapters[tabId] !== adapter || this.nowMs() >= deadline) return false;
    }
    return true;
  }

  /** xterm 也把应用自身的同步粘贴和鼠标移动报告为用户输入。 */
  private isUserInput(ptyId: string | null | undefined, data: string): boolean {
    return (!ptyId || !this.pasting.has(ptyId)) && !/^\x1b\[<35;\d+;\d+M$/.test(data);
  }

  /** 检测用户接手终端，及时停止自动命令。 */
  watchTerminalInput(tabId: string, interrupt: () => void): (() => void) | undefined {
    return this.adapters[tabId]?.onData?.(data => {
      if (this.isUserInput(this.getPtyId(tabId), data)) interrupt();
    }, true);
  }

  /** 获取当前适配器的屏幕版本，未提供版本时调用方仍可直接读屏。 */
  getTerminalScreenRevision(tabId: string): number | undefined {
    return this.adapters[tabId]?.getScreenRevision?.();
  }

  /**
   * 读取指定终端光标附近的当前屏幕文本，用于判断 TUI 最终处于运行态还是可输入态。
   * @param tabId tab 标识
   * @param options 屏幕快照读取范围
   */
  readTerminalCursorTextSnapshot(
    tabId: string,
    options?: TerminalCursorTextSnapshotOptions,
  ): TerminalCursorTextSnapshot | null {
    const id = String(tabId || "").trim();
    if (!id) return null;
    const adapter = this.adapters[id];
    if (!adapter || typeof adapter.readCursorTextSnapshot !== "function") return null;
    try {
      return adapter.readCursorTextSnapshot(options);
    } catch {
      return null;
    }
  }

  /** 读取指定标签页的主任务状态；状态随终端适配器释放，不跨标签复用。 */
  readTerminalProgramStatus(tabId: string): TerminalProgramStatus | null {
    return this.adapters[tabId]?.readProgramStatus?.() || null;
  }

  /** 只读当前终端的主会话状态，不能把重接前的完成或审批当成新事件。 */
  readCodexState(tabId: string): CodexProgramState | undefined {
    return this.getPtyId(tabId) === this.boundPtyByTab[tabId] ? this.codexStateByTab[tabId] : undefined;
  }

  /**
   * 判断窗口 resize 会话是否需要等待稳定样本，避免 restore/shrink 中间尺寸逐段下发。
   * @param session 窗口 resize 会话
   */
  private shouldWaitForWindowResizeStability(session: WindowResizeSessionState): boolean {
    return session.direction !== "expand" || session.rectChangeCount > 1;
  }

  /**
   * 获取本轮 resize 测量防抖延迟；窗口 maximize/restore 会话内使用更长窗口合并中间尺寸。
   * @param tabId tab 标识
   */
  private getResizeDebounceDelay(tabId: string): number {
    const session = this.getActiveWindowResizeSession(tabId);
    if (!session) return TERMINAL_RESIZE_DEBOUNCE_MS;
    const shouldWaitForStableRect = this.shouldWaitForWindowResizeStability(session);
    return shouldWaitForStableRect
      ? TERMINAL_WINDOW_RESIZE_STABLE_DEBOUNCE_MS
      : TERMINAL_WINDOW_RESIZE_FAST_DEBOUNCE_MS;
  }

  /**
   * 判断窗口 resize 会话中的 immediate 请求是否应保留既有防抖等待。
   * @param tabId tab 标识
   */
  private shouldKeepPendingDebounceForWindowResizeImmediate(tabId: string): boolean {
    if (typeof this.pendingTimerByTab[tabId] !== "number") return false;
    const session = this.getActiveWindowResizeSession(tabId);
    if (!session) return false;
    return this.shouldWaitForWindowResizeStability(session);
  }

  /**
   * 记录一次窗口 resize 稳定采样，返回连续一致次数。
   * @param tabId tab 标识
   * @param size 当前候选终端行列
   * @param rect 当前宿主布局快照
   */
  private updateWindowResizeStableSample(
    tabId: string,
    size: { cols: number; rows: number } | undefined,
    rect: TerminalHostRectSnapshot | undefined,
  ): number {
    const previous = this.windowResizeStableSampleByTab[tabId];
    const same = this.isSameTerminalSize(previous?.size, size)
      && this.isSameHostRectSnapshot(previous?.rect, rect);
    const next: WindowResizeStableSample = {
      size,
      rect,
      count: same ? (previous?.count || 0) + 1 : 1,
    };
    this.windowResizeStableSampleByTab[tabId] = next;
    return next.count;
  }

  /**
   * 在窗口 resize timer 触发时确认是否可以提交 PTY resize。
   * @param tabId tab 标识
   * @param adapter 终端适配器
   * @param scheduleSeq 关联调度序号
   */
  private canFlushWindowResizeNow(
    tabId: string,
    adapter: TerminalAdapterAPI,
    scheduleSeq: number,
  ): { ok: boolean; reason: string; retryDelay: number } {
    const session = this.getActiveWindowResizeSession(tabId);
    if (!session || !this.shouldWaitForWindowResizeStability(session)) {
      return { ok: true, reason: "not-window-stable-session", retryDelay: 0 };
    }

    const now = this.nowMs();
    const rect = this.readHostRectSnapshot(tabId);
    if (!rect) {
      return { ok: true, reason: "no-host-rect", retryDelay: 0 };
    }
    const rectChanged = !this.isSameHostRectSnapshot(session.lastRect, rect);
    if (rectChanged) {
      const direction = this.mergeWindowResizeDirection(
        session.direction,
        this.resolveWindowResizeDirection(session.lastRect, rect),
      );
      this.windowResizeSessionByTab[tabId] = {
        ...session,
        lastActivityAt: now,
        lastRect: rect ?? session.lastRect,
        rectChangeCount: session.rectChangeCount + 1,
        direction,
      };
      if (rect) this.lastHostRectByTab[tabId] = rect;
      delete this.windowResizeStableSampleByTab[tabId];
      return { ok: false, reason: "rect-changed", retryDelay: TERMINAL_WINDOW_RESIZE_STABLE_RETRY_MS };
    }

    const measured = this.measureAdapterResize(tabId, adapter, `stable-check#${scheduleSeq}`);
    if (measured && measured.cols && measured.rows) {
      this.pendingSizeByTab[tabId] = measured;
    }
    const pendingSize = this.pendingSizeByTab[tabId];
    const sampleCount = this.updateWindowResizeStableSample(tabId, pendingSize, rect);
    const sessionAge = Math.max(0, now - session.startedAt);
    if (sessionAge >= TERMINAL_WINDOW_RESIZE_SESSION_MAX_MS) {
      return { ok: true, reason: "session-max", retryDelay: 0 };
    }

    const idleAge = Math.max(0, now - session.lastActivityAt);
    if (idleAge < TERMINAL_WINDOW_RESIZE_STABLE_QUIET_MS) {
      const remaining = TERMINAL_WINDOW_RESIZE_STABLE_QUIET_MS - idleAge;
      return {
        ok: false,
        reason: `quiet-${Math.round(idleAge)}`,
        retryDelay: Math.max(TERMINAL_WINDOW_RESIZE_STABLE_RETRY_MS, Math.min(remaining, TERMINAL_WINDOW_RESIZE_STABLE_DEBOUNCE_MS)),
      };
    }

    if (sampleCount < TERMINAL_WINDOW_RESIZE_STABLE_SAMPLE_COUNT) {
      return { ok: false, reason: `sample-${sampleCount}`, retryDelay: TERMINAL_WINDOW_RESIZE_STABLE_RETRY_MS };
    }

    if (this.adapterHasPendingWriteWork(tabId)) {
      return { ok: false, reason: "write-pending", retryDelay: Math.min(48, TERMINAL_WINDOW_RESIZE_STABLE_RETRY_MS) };
    }

    if (typeof this.pendingPtyResizeTimerByTab[tabId] === "number") {
      return { ok: false, reason: "pty-defer-pending", retryDelay: Math.min(48, TERMINAL_WINDOW_RESIZE_STABLE_RETRY_MS) };
    }

    return { ok: true, reason: `stable-${sampleCount}`, retryDelay: 0 };
  }

  /**
   * 设置 resize 防抖 timer；触发时先走窗口稳定门槛，未稳定则重排检查。
   * @param tabId tab 标识
   * @param scheduleSeq 关联调度序号
   * @param delay 延迟毫秒
   * @param reason 设置原因
   */
  private setResizeDebounceTimer(tabId: string, scheduleSeq: number, delay: number, reason: string): void {
    const timerId = window.setTimeout(() => {
      if (
        typeof this.pendingTimerByTab[tabId] === "number"
        && this.pendingTimerByTab[tabId] !== timerId
      ) {
        return;
      }
      this.pendingTimerByTab[tabId] = undefined;
      this.logScrollDiagnostic(`schedule.timer.fire tab=${tabId} seq=${scheduleSeq} reason=${reason} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      const adapter = this.adapters[tabId];
      if (!adapter) return;
      const stable = this.canFlushWindowResizeNow(tabId, adapter, scheduleSeq);
      if (!stable.ok) {
        this.logScrollDiagnostic(`schedule.stable.defer tab=${tabId} seq=${scheduleSeq} reason=${stable.reason} retry=${Math.round(stable.retryDelay)} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
        this.setResizeDebounceTimer(tabId, scheduleSeq, stable.retryDelay, `stable.${stable.reason}`);
        return;
      }
      this.logScrollDiagnostic(`schedule.stable.ok tab=${tabId} seq=${scheduleSeq} reason=${stable.reason} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      this.flushResizeIfNeeded(tabId, true);
    }, delay);
    this.pendingTimerByTab[tabId] = timerId;
    this.logScrollDiagnostic(`schedule.timer.set tab=${tabId} seq=${scheduleSeq} delay=${Math.round(delay)} reason=${reason} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
  }

  /**
   * 归一化终端宿主链路的横向约束，避免 xterm 内容最小宽度反向挤压父级布局。
   * @param hostEl 当前可见终端宿主元素
   */
  private normalizeTerminalHostLayout(hostEl: HTMLElement): void {
    try {
      const targets: HTMLElement[] = [];
      let current: HTMLElement | null = hostEl;
      while (current && targets.length < TERMINAL_HOST_LAYOUT_ANCESTOR_LIMIT) {
        targets.push(current);
        current = current.parentElement;
      }
      for (const el of targets) {
        try {
          el.style.minWidth = "0";
          el.style.maxWidth = "100%";
          el.style.boxSizing = "border-box";
        } catch {}
      }
    } catch {}
  }

  /**
   * 只测量 Adapter 当前候选行列，不提交本地 xterm resize。
   * @param tabId tab 标识
   * @param adapter 终端适配器
   * @param source 测量来源
   */
  private measureAdapterResize(
    tabId: string,
    adapter: TerminalAdapterAPI,
    source: string,
  ): { cols: number; rows: number } | undefined {
    try {
      const measured = typeof adapter.measureResize === "function"
        ? adapter.measureResize()
        : adapter.resize();
      if (measured && measured.cols && measured.rows) {
        this.logScrollDiagnostic(`adapter.measure tab=${tabId} source=${source} size=${measured.cols}x${measured.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      }
      return measured;
    } catch {
      this.logScrollDiagnostic(`adapter.measure.error tab=${tabId} source=${source} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return undefined;
    }
  }

  /**
   * 在 PTY resize 已发送或确认无需发送后，按同一行列提交本地 xterm resize。
   * @param tabId tab 标识
   * @param size 已提交给 PTY 的行列
   * @param source 提交来源
   * @param flushSeq 关联的 flush 序号
   */
  private commitAdapterResize(
    tabId: string,
    size: { cols: number; rows: number },
    source: string,
    flushSeq: number,
  ): { cols: number; rows: number } | undefined {
    const adapter = this.adapters[tabId];
    if (!adapter) return undefined;
    try {
      const committed = typeof adapter.resizeTo === "function"
        ? adapter.resizeTo(size, `pty.${source}#${flushSeq}`)
        : adapter.resize();
      this.logScrollDiagnostic(`adapter.commit tab=${tabId} seq=${flushSeq} source=${source} target=${size.cols}x${size.rows} actual=${committed?.cols || 0}x${committed?.rows || 0} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return committed;
    } catch {
      this.logScrollDiagnostic(`adapter.commit.error tab=${tabId} seq=${flushSeq} source=${source} target=${size.cols}x${size.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return undefined;
    }
  }

  /**
   * 判断 Adapter 是否仍有旧 PTY 输出尚未写入本地 xterm。
   * @param tabId tab 标识
   */
  private adapterHasPendingWriteWork(tabId: string): boolean {
    try {
      return !!this.adapters[tabId]?.hasPendingWriteWork?.();
    } catch {
      return false;
    }
  }

  /**
   * 中文说明：保存指定 tab 的滚动快照。
   * 设计目标：在标签页隐藏/切换后，能够恢复“滚动位置 + 滚动条指示”，避免出现内容在底部但滚动条回到顶部的错位。
   */
  private saveScrollSnapshot(tabId: string, source: string): void {
    const adapter = this.adapters[tabId];
    if (!adapter) return;
    try {
      const snapshot = adapter.getScrollSnapshot?.() ?? null;
      if (snapshot) {
        this.scrollSnapshotByTab[tabId] = snapshot;
        this.dlog(`scroll.save tab=${tabId} source=${source} y=${snapshot.viewportY}/${snapshot.baseY} bottom=${snapshot.isAtBottom ? '1' : '0'}`);
        this.logScrollDiagnostic(`scroll.save tab=${tabId} source=${source} y=${Math.round(snapshot.viewportY)}/${Math.round(snapshot.baseY)} bottom=${snapshot.isAtBottom ? "1" : "0"} ${this.formatHostRect(tabId)}`);
      }
    } catch {}
  }

  /**
   * 中文说明：恢复指定 tab 的滚动快照；若无快照，则执行一次“对齐修复”（以当前 buffer 视图为准）。
   */
  private restoreScrollSnapshot(tabId: string, source: string): void {
    const adapter = this.adapters[tabId];
    if (!adapter) return;
    const snapshot = this.scrollSnapshotByTab[tabId] ?? null;
    try {
      adapter.restoreScrollSnapshot?.(snapshot);
      this.dlog(`scroll.restore tab=${tabId} source=${source} has=${snapshot ? '1' : '0'}`);
      this.logScrollDiagnostic(`scroll.restore tab=${tabId} source=${source} has=${snapshot ? "1" : "0"} y=${snapshot ? `${Math.round(snapshot.viewportY)}/${Math.round(snapshot.baseY)}` : "n/a"} ${this.formatHostRect(tabId)}`);
    } catch {}
  }

  /**
   * 中文说明：判断当前发送是否需要生成诊断 traceId；实际写入还受终端前端调试开关控制。
   * 说明：仅对已知有“长文本发送时序问题”的 Provider 开启，避免无关路径产生额外状态。
   * @param providerId providerId
   * @returns 是否生成发送诊断 traceId
   */
  private shouldTraceSendDiagnostics(providerId?: string | null): boolean {
    const normalized = String(providerId || "").trim().toLowerCase();
    return normalized === "codex" || normalized === "gemini" || normalized === "antigravity" || normalized === "grok";
  }

  /**
   * 中文说明：为单次发送生成短 traceId，便于在 perf.log 中串起同一轮发送的关键时序。
   * @param providerId providerId
   * @returns 形如 `codex-mhxxxx-1` 的短 traceId
   */
  private nextSendTraceId(providerId?: string | null): string {
    this.sendTraceSeq += 1;
    const prefix = String(providerId || "unknown").trim().toLowerCase() || "unknown";
    return `${prefix}-${Date.now().toString(36)}-${this.sendTraceSeq.toString(36)}`;
  }

  /**
   * 中文说明：写入单次发送诊断日志；默认关闭，仅在终端前端调试开关开启时进入 perf.log。
   * @param traceId 单次发送 traceId
   * @param message 诊断消息
   */
  private logSendDiagnostic(traceId: string | null | undefined, message: string): void {
    if (!traceId) return;
    if (!this.dbgEnabled()) return;
    try { (window as any).host?.utils?.perfLogCritical?.(`[tm.send ${traceId}] ${message}`); } catch {}
  }

  /**
   * 中文说明：统一规范化发送文本与屏幕快照文本，便于做稳定的局部匹配。
   * @param value 原始文本
   * @returns 统一为 LF 的文本
   */
  private normalizeSendProbeText(value: string): string {
    return String(value ?? "").replace(/\r\n?/g, "\n");
  }

  /**
   * 中文说明：为 Gemini 的超长文本构造分块粘贴计划，降低单次 paste 过大时 CLI 卡顿风险。
   * - 允许输入区逐步出现半截内容；
   * - 但提交键只会在最后一块稳定落到输入区后才发送。
   *
   * @param text 已规范化的待发送文本
   * @returns 分块计划；短文本时仅返回单块
   */
  private createGeminiPasteChunkPlan(text: string, options?: TerminalSendOptions): GeminiPasteChunkPlan {
    const normalized = this.normalizeSendProbeText(text);
    // Grok 全屏在分块间隔过长时会提前结束粘贴，把下一处换行当作提交。
    // Windows 上附件仍独立粘贴，正文和只填草稿都一次写完，避免在粘贴内部等待。
    if (isGrokProvider(options?.providerId) && options?.terminalMode && isWindowsLikeTerminal(options.terminalMode))
      return { chunks: [normalized.replace(/\n/g, "\r")], dispatchDurationMs: 0 };
    const codePoints = Array.from(normalized);
    if (codePoints.length <= GEMINI_HUGE_PASTE_CHUNK_THRESHOLD) {
      return {
        chunks: [normalized],
        dispatchDurationMs: 0,
      };
    }

    const chunks: string[] = [];
    let currentChunk = "";
    let currentChars = 0;
    let currentLines = 1;
    for (const codePoint of codePoints) {
      const shouldSplitByChars = currentChars >= GEMINI_HUGE_PASTE_CHUNK_SIZE;
      const shouldSplitByLines = codePoint === "\n" && currentLines >= GEMINI_HUGE_PASTE_CHUNK_MAX_LINES;
      if (currentChunk && (shouldSplitByChars || shouldSplitByLines)) {
        chunks.push(currentChunk);
        currentChunk = "";
        currentChars = 0;
        currentLines = 1;
      }
      currentChunk += codePoint;
      currentChars += 1;
      if (codePoint === "\n") currentLines += 1;
    }
    if (currentChunk) chunks.push(currentChunk);

    const lastChunk = chunks[chunks.length - 1] || "";
    const lastChunkCodePoints = Array.from(lastChunk);
    if (chunks.length > 0 && lastChunkCodePoints.length > GEMINI_HUGE_PASTE_FINAL_CHUNK_SIZE) {
      const head = lastChunkCodePoints
        .slice(0, lastChunkCodePoints.length - GEMINI_HUGE_PASTE_FINAL_CHUNK_SIZE)
        .join("");
      const tail = lastChunkCodePoints
        .slice(lastChunkCodePoints.length - GEMINI_HUGE_PASTE_FINAL_CHUNK_SIZE)
        .join("");
      if (head) chunks[chunks.length - 1] = head;
      else chunks.pop();
      if (tail) chunks.push(tail);
    }

    const gapCount = Math.max(0, chunks.length - 1);
    const yieldCount = Math.floor(gapCount / GEMINI_HUGE_PASTE_CHUNK_YIELD_EVERY);
    return {
      chunks,
      dispatchDurationMs: gapCount * GEMINI_HUGE_PASTE_CHUNK_DELAY_MS + yieldCount * GEMINI_HUGE_PASTE_CHUNK_YIELD_MS,
    };
  }

  /** 只打开一次括号粘贴，逐块等待真实写入，异常时也闭合边界。 */
  private pasteGeminiChunks(ptyId: string, chunks: string[], adapter: TerminalAdapterAPI | null, mode?: TerminalMode | null): void | Promise<void> {
    if (chunks.length <= 1) return this.pasteOnce(ptyId, adapter, chunks[0] ?? "");
    // 分块绕过了 xterm.paste，Windows 控制台会吞掉裸 LF。按终端粘贴约定传递 CR。
    return this.streamPaste(ptyId, mode && isWindowsLikeTerminal(mode) ? chunks.map(chunk => chunk.replace(/\n/g, "\r")) : chunks);
  }

  /** 每次让出执行权后重新检查终端及用户输入。 */
  private async streamPaste(ptyId: string, chunks: string[]): Promise<void> {
    this.hostPty.write(ptyId, BRACKETED_PASTE_START);
    try {
      for (let i = 0; i < chunks.length; i++) {
        if (i) await this.sleep(GEMINI_HUGE_PASTE_CHUNK_DELAY_MS + (i % GEMINI_HUGE_PASTE_CHUNK_YIELD_EVERY ? 0 : GEMINI_HUGE_PASTE_CHUNK_YIELD_MS));
        this.sending.get(ptyId)?.();
        this.hostPty.write(ptyId, chunks[i]);
      }
    } finally { this.hostPty.write(ptyId, BRACKETED_PASTE_END); }
  }

  /**
   * 中文说明：构造 Codex 大粘贴在输入区中显示的占位符文本。
   * @param text 已规范化的待发送文本
   * @returns 若会折叠为占位符，则返回占位符；否则返回 null
   */
  private buildCodexScreenAckMarker(text: string): string | null {
    const normalized = this.normalizeSendProbeText(text);
    const charCount = Array.from(normalized).length;
    if (charCount <= CODEX_LARGE_PASTE_CHAR_THRESHOLD) return null;
    return `[Pasted Content ${charCount} chars]`;
  }

  /**
   * 中文说明：构造 Gemini 大粘贴在输入区中显示的占位符文本。
   * @param text 已规范化的待发送文本
   * @returns 若会折叠为占位符，则返回占位符；否则返回 null
   */
  private buildGeminiScreenAckMarker(text: string): string | null {
    const normalized = this.normalizeSendProbeText(text);
    const lineCount = normalized.split("\n").length;
    if (lineCount > GEMINI_LARGE_PASTE_LINE_THRESHOLD) return `[Pasted Text: ${lineCount} lines]`;
    if (normalized.length > GEMINI_LARGE_PASTE_CHAR_THRESHOLD) return `[Pasted Text: ${normalized.length} chars]`;
    return null;
  }

  /**
   * 根据 Grok Build 的官方 paste chip 规则构造屏幕确认标记。
   */
  private buildGrokScreenAckMarker(text: string): string | null {
    const normalized = this.normalizeSendProbeText(text);
    const lineCount = normalized.split("\n").length;
    let byteLength = normalized.length;
    try { byteLength = new TextEncoder().encode(normalized).length; } catch {}
    if (byteLength > GROK_PASTE_CHIP_DISPLAY_BYTES) {
      const size = byteLength >= 1_000_000
        ? `${(byteLength / 1_000_000).toFixed(1)} MB`
        : byteLength >= 1000
          ? `${Math.floor(byteLength / 1000)} KB`
          : `${byteLength} bytes`;
      return `[Pasted: ${size}]`;
    }
    if (lineCount >= GROK_PASTE_CHIP_MIN_LINES)
      return `[Pasted: ${lineCount} lines]`;
    return null;
  }

  /** 正文结尾的核对片段。前文出现过同样片段时向前加长到唯一，屏幕只显示到前文不会误判为写完。 */
  private buildSendTail(text: string, prompted: boolean, rows: number): { full: string; tail: string; marker: string } | null {
    const trimmed = this.normalizeSendProbeText(text).trim();
    // 按原长度判断。带空格的短句去空白后很短，也不能退回到任意输出都会回车。
    if (trimmed.length < 8) return null;
    const lines = trimmed.split("\n").map((line) => stripEcho(line)).filter(Boolean);
    const full = lines.join("");
    const last = lines[lines.length - 1];
    const near = last.length >= 8 ? last : lines.slice(-rows).join("");
    // 尾段取短，窄终端折行后仍能整段留在可见区。
    const tail = near.slice(-24);
    // 其他引擎只读光标附近几行，加长后也不能超出原来核对的末行。
    const limit = prompted ? Math.min(1000, full.length) : Math.min(96, near.length);
    let size = tail.length;
    while (size < limit && full.indexOf(full.slice(-size)) < full.length - size) size++;
    return { full, tail, marker: full.slice(-size) };
  }

  /**
   * 中文说明：为当前发送构造“局部屏幕 ACK”匹配标记。
   * @param providerId providerId
   * @param text 已规范化的待发送文本
   * @param tailMarker 正文结尾的核对片段
   * @returns 匹配标记列表；为空表示不启用局部屏幕 ACK
   */
  private buildSendScreenAckMarkers(providerId: string | null | undefined, text: string, tailMarker?: string): string[] {
    const normalized = this.normalizeSendProbeText(text);
    if (!normalized) return [];
    const markers: string[] = [];
    const pushMarker = (value: string | null | undefined) => {
      const marker = String(value || "").trim();
      if (!marker) return;
      if (!markers.includes(marker)) markers.push(marker);
    };

    const provider = String(providerId || "").trim().toLowerCase();
    const placeholderMarkers =
      provider === "codex"
        ? [this.buildCodexScreenAckMarker(normalized)]
        : provider === "grok"
          ? [this.buildGrokScreenAckMarker(normalized)]
        : provider === "gemini" || provider === "antigravity"
          ? [this.buildGeminiScreenAckMarker(normalized)]
          : [];
    placeholderMarkers.forEach((marker) => pushMarker(marker));

    pushMarker(tailMarker);

    return markers;
  }

  /**
   * 中文说明：创建单次发送的局部屏幕 ACK 探针。
   * @param adapter 当前终端适配器
   * @param providerId providerId
   * @param text 已规范化的待发送文本
   * @returns 可执行探针；若当前条件不适合启用，则返回 null
   */
  private createSendScreenAckProbe(
    adapter: TerminalAdapterAPI | null,
    providerId: string | null | undefined,
    text: string,
  ): TerminalSendScreenAckProbe | null {
    if (!adapter || typeof adapter.readCursorTextSnapshot !== "function") return null;
    const prompted = isCodexProvider(providerId) || isClaudeProvider(providerId);
    // Gemini 隐藏光标时光标可能在输入框上方，也可能落在下方的状态栏。
    const linesBefore = prompted ? 32 : providerId === "gemini" ? 12 : isGrokProvider(providerId) ? 6 : 2;
    const ending = this.buildSendTail(text, prompted, linesBefore + 1);
    const markers = this.buildSendScreenAckMarkers(providerId, text, ending?.marker)
      .map((marker) => stripEcho(marker))
      .filter((marker) => marker.length > 0);
    // 忙时持续重绘，短句要核对完整输入行。关闭选择菜单时补的空格不计入正文。
    const shortCodex = isCodexProvider(providerId) && !ending && !/[\r\n]/.test(text) && !!text.trim();
    const claude = isClaudeProvider(providerId) && isClaudeLargePaste(text);
    if (!shortCodex && !claude && !markers.length) return null;
    const readSnapshot = () => {
      return adapter.readCursorTextSnapshot?.({
        linesBefore,
        // Windows 会把全屏边框行标成自动续行，按物理行保留边框分界。
        physicalLines: prompted || isGrokProvider(providerId),
        linesAfter: providerId === "gemini" ? 12 : 1,
        maxChars: prompted ? 8192 : 2048,
      }) ?? null;
    };

    /** 只看当前输入框，上一条相同的消息不能算作本次回显。 */
    const readBox = () => {
      const snapshot = readSnapshot();
      if (!snapshot || !snapshot.text) return null;
      // Grok 全屏把边框和滚动条画进每行，折行时它们会打断同一条回显。
      const framed = isGrokProvider(providerId) && snapshot.bufferType === "alternate";
      const border = /[ \t]*(?:[▁-█] )?│[ \t]*\n[ \t]*│[ \t]*/g;
      const box = prompted ? readInputBox(shortCodex && snapshot.lines ? snapshot.lines : snapshot.text, text, shortCodex) : null;
      return { snapshot, box, haystack: stripEcho(box ? box.rows.join("") : framed ? snapshot.text.replace(border, "") : snapshot.text) };
    };
    const fold = claude ? createClaudeFoldCheck(text, readBox()?.haystack ?? "") : undefined;

    // 无法识别布局时保留静默通道，能识别时只接受光标行完整的本次正文。
    const shortEcho = (screen = readBox()) => {
      if (!screen?.box?.prompt) return undefined;
      const { snapshot, box } = screen;
      return box.prompt?.row === snapshot.cursorAbsY - snapshot.startAbsY && box.rows.length === 1
        && !box.scrolled && box.prompt.text === text.trimEnd().replace(/\t/g, " ");
    };

    return {
      shortEcho: shortCodex ? shortEcho : undefined,
      read: () => {
        const screen = readBox();
        if (!screen?.haystack) return null;
        const { snapshot, box, haystack } = screen;
        if (shortCodex) return shortEcho(screen) ? { matchedMarker: text, snapshot } : null;
        const folded = fold?.(haystack);
        if (folded !== undefined) return folded ? { matchedMarker: folded, snapshot } : null;
        for (const marker of markers) {
          if (haystack.includes(marker)) return { matchedMarker: marker, snapshot };
        }
        if (!box || !ending) return null;
        // 输入框放不下加长后的片段时，须确认开头已滚出，且每个可见行都与正文结尾对得上。
        const scrolled = box.scrolled || (haystack.length >= ending.tail.length && !haystack.startsWith(ending.full.slice(0, ending.tail.length)));
        if (scrolled && showsEnding(this.normalizeSendProbeText(text), box, isCodexProvider(providerId)))
          // 看不到开头时，没写完的画面也可能恰好像结尾，须等输入框静止一段时间。
          return {
            matchedMarker: `${ending.tail}\n${box.rows.join("\n")}`,
            snapshot,
            stablePolls: box.scrolled ? TERMINAL_SEND_SCROLLED_STABLE_POLLS : undefined,
          };
        return null;
      },
    };
  }

  /** 屏幕标记或实时回显稳定后才放行，所有计时器都随本次发送结束。 */
  private sendTextAndEnterAfterPtyQuiet(
    ptyId: string,
    text: string,
    options: {
      allowQuietSubmit?: boolean | (() => boolean);
      providerId?: string | null;
      echoQuietWindowMs?: number;
      hardTimeoutMs?: number;
      minWaitMs?: number;
      screenAckProbe?: TerminalSendScreenAckProbe | null;
      screenAckSettleMs?: number;

      traceId?: string | null;
      strategy?: string;
      terminalMode?: TerminalMode | null;
      triggerSend: (normalizedText: string) => void | Promise<void>;
    }
  ): Promise<void> {
    const started = Date.now();
    const earliest = started + (options.minWaitMs ?? 0);
    const probe = options.screenAckProbe;
    const initial = probe?.read()?.matchedMarker;
    let last = "";
    let stable = 0;
    let changed = !initial;
    let dispatched = false;
    let quiet: number | undefined;
    let screen: number | undefined;
    let deadline: number | undefined;
    let poll: number | undefined;
    let off: (() => void) | undefined;
    return new Promise<void>((resolve, reject) => {
      // 只等本次实际写完后的回显；回放和超时都不能授权提交。
      off = this.hostPty.onData(ptyId, (data, snapshot) => {
        if (!data || snapshot || options.allowQuietSubmit === false || !dispatched) return;
        window.clearTimeout(quiet);
        quiet = window.setTimeout(() => {
          try {
            if (typeof options.allowQuietSubmit !== "function" || options.allowQuietSubmit()) resolve();
          } catch (error) { reject(error); }
        }, Math.max(options.echoQuietWindowMs ?? 32, earliest - Date.now()));
      });
      // 分块未结束时不启动回车倒计时，也不消费旧屏幕标记。
      const listen = (minimumMs = 200) => {
        dispatched = true;
        deadline = window.setTimeout(() => reject(new TerminalPasteError("paste-timeout")),
          Math.max(minimumMs, (options.hardTimeoutMs ?? 1200) - (Date.now() - started), earliest - Date.now() + 200));
        if (!probe) return;
        poll = window.setInterval(() => {
          try {
            const match = probe.read();
            const marker = match?.matchedMarker ?? "";
            if (marker !== initial) changed = true;
            if (marker !== last || !marker) {
              window.clearTimeout(screen);
              screen = undefined;
              stable = 0;
              last = marker;
            }
            if (!changed || !marker || ++stable < (match?.stablePolls ?? TERMINAL_SEND_SCREEN_ACK_STABLE_POLLS) || screen !== undefined) return;
            screen = window.setTimeout(resolve, Math.max(0, options.screenAckSettleMs ?? 0, earliest - Date.now()));
          } catch (error) { reject(error); }
        }, TERMINAL_SEND_SCREEN_ACK_POLL_MS);
      };
      dispatched = true;
      const pending = options.triggerSend(text);
      if (pending) {
        dispatched = false;
        window.clearTimeout(quiet);
        // 慢机分块调度可能超出预计总时长，最后一块写完后仍要给本次回显完整的观察时间。
        pending.then(() => listen(probe ? 3000 : 200), reject);
      } else listen();
    }).finally(() => {
      off?.();
      window.clearTimeout(quiet);
      window.clearTimeout(screen);
      window.clearTimeout(deadline);
      window.clearInterval(poll);
    }).then(() => {
      const delay = getPasteEnterDelayMs(options.providerId);
      if (delay) return this.sleep(delay);
    });
  }

  /** Gemini 和 Antigravity 的兼容粘贴仍保留防误触间隔。 */
  private async sendGeminiTextAndEnter(
    ptyId: string,
    text: string,
    adapter: TerminalAdapterAPI | null,
    options?: TerminalSendOptions,
    traceId?: string | null,
  ): Promise<void> {
    const chunkPlan = this.createGeminiPasteChunkPlan(text, options);
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: options?.providerId, textLength: text.length }) + chunkPlan.dispatchDurationMs;
    // 所有分块共用一对粘贴边界，终端展示的是整段的行数或字数。
    const screenAckProbe = this.createSendScreenAckProbe(adapter, options?.providerId, text);
    const hardTimeoutMs = screenAckProbe ? Math.max(5000, minWaitMs + 3000) : Math.max(2200, minWaitMs);
    return this.sendTextAndEnterAfterPtyQuiet(ptyId, text, {
      allowQuietSubmit: !screenAckProbe,
      providerId: options?.providerId,
      echoQuietWindowMs: 32,
      hardTimeoutMs,
      minWaitMs,
      screenAckProbe,
      traceId,
      strategy: 'gemini-paste-quiet',
      terminalMode: options?.terminalMode,
      triggerSend: () => this.pasteGeminiChunks(ptyId, chunkPlan.chunks, adapter, options?.terminalMode),
    });
  }

  /**
   * 将 Grok 图片路径逐个作为独立 bracketed-paste 事件发送。
   */
  private async sendGrokAttachments(
    ptyId: string,
    adapter: TerminalAdapterAPI | null,
    attachmentPaths: readonly string[] | null | undefined,
    traceId?: string | null,
  ): Promise<number> {
    const paths = Array.from(new Set((Array.isArray(attachmentPaths) ? attachmentPaths : [])
      .map((item) => String(item || "").trim())
      .filter(Boolean)));
    for (const attachmentPath of paths) {
      this.pasteOnce(ptyId, adapter, attachmentPath);
      await new Promise<void>((resolve) => window.setTimeout(resolve, GROK_ATTACHMENT_PASTE_GAP_MS));
    }
    return paths.length;
  }

  /**
   * 中文说明：Codex 在 Windows/PowerShell 短文本场景下，写入正文并依据实际回显自适应提交。
   *
   * 设计背景：
   * - Codex TUI 的 Windows paste-burst 保护会在最后一批正文到达后的短窗口内把 Enter 当作正文换行；
   * - 固定从调用开始计时无法覆盖主进程或 ConPTY 偶发繁忙，因此还需等待 PTY 回显安静或输入区正文稳定；
   * - 所有短文本统一使用显式 bracketed paste，正文换行另编码为 Windows 可识别的 Alt+Enter；
   * - 正常链路仍在原有最小等待时间后提交；只有正文较晚落地时才自适应延后，超时停止。
   *
   * @param ptyId 当前标签页绑定的 PTY id
   * @param text 已规范化的待发送文本（不含尾随换行）
   * @param adapter 当前 tab 绑定的终端适配器
   * @param terminalMode 当前终端类型
   * @param traceId 可选诊断 trace id
   */
  private async sendCodexWindowsFastTextAndEnter(
    ptyId: string,
    text: string,
    adapter: TerminalAdapterAPI | null,
    terminalMode: TerminalMode,
    traceId?: string | null,
    duringTurn = false,
  ): Promise<TerminalSendScreenAckProbe["shortEcho"]> {
    const normalizedText = String(text ?? "");
    const submitDelayMs = Math.max(
      CODEX_WINDOWS_FAST_SUBMIT_DELAY_MS,
      getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode, textLength: normalizedText.length }),
    );
    const screenAckProbe = this.createSendScreenAckProbe(adapter, "codex", normalizedText);
    const shortEcho = duringTurn ? screenAckProbe?.shortEcho : undefined;
    await this.sendTextAndEnterAfterPtyQuiet(ptyId, normalizedText, {
      allowQuietSubmit: !shortEcho || (() => shortEcho() === undefined),
      providerId: "codex",
      echoQuietWindowMs: CODEX_WINDOWS_PASTE_BURST_SETTLE_MS,
      hardTimeoutMs: CODEX_WINDOWS_FAST_SUBMIT_MAX_WAIT_MS,
      minWaitMs: submitDelayMs,
      screenAckProbe,
      screenAckSettleMs: CODEX_WINDOWS_PASTE_BURST_SETTLE_MS,
      traceId,
      strategy: "codex-fast-submit",
      terminalMode,
      triggerSend: (textToSend) => {
        if (this.shouldForceCodexWindowsBracketedPaste("codex", terminalMode, textToSend)) {
          this.logSendDiagnostic(traceId, `trigger.mode=host.bracketed.fast chars=${textToSend.length}`);
          this.hostPty.write(ptyId, buildBracketedPastePayload(textToSend, { providerId: "codex", terminalMode }));
          return;
        }
        this.pasteOnce(ptyId, adapter, textToSend);
      },
    });
    return shortEcho;
  }

  /**
   * 中文说明：Codex 在 Windows/PowerShell 长文本场景下，使用“等待 PTY 回显静默后再回车”的保守提交策略。
   *
   * 设计背景：
   * - 仅监听 xterm 的 outbound 数据，只能说明“前端已把 paste 发出”，不能说明 Codex CLI 已真正消化完成；
   * - 长文本下，PowerShell / ConPTY 链路里常出现“paste 已发出但 CLI 尚未可提交”的时间差；
   * - Windows 输入后端不能仅靠粘贴边界保护换行，因此正文换行另编码为 Alt+Enter，避免丢失或提前提交；
   * - 因此这里优先等待输入区出现 `[Pasted Content ...]` 等局部屏幕 ACK，再补 Enter；屏幕 ACK 缺失时停止。
   *
   * @param ptyId 当前标签页绑定的 PTY id
   * @param text 已规范化的待发送文本（不含尾随换行）
   * @param adapter 当前 tab 绑定的终端适配器
   * @param terminalMode 当前终端类型
   */
  private sendCodexWindowsTextAndEnter(ptyId: string, text: string, adapter: TerminalAdapterAPI | null, terminalMode: TerminalMode, traceId?: string | null): Promise<void> {
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: 'codex', terminalMode, textLength: text.length });
    const screenAckProbe = this.createSendScreenAckProbe(adapter, 'codex', text);
    const hardTimeoutMs = screenAckProbe ? Math.max(4500, minWaitMs + 2800) : Math.max(2200, minWaitMs);
    return this.sendTextAndEnterAfterPtyQuiet(ptyId, text, {
      allowQuietSubmit: !screenAckProbe,
      providerId: 'codex',
      echoQuietWindowMs: CODEX_WINDOWS_PASTE_BURST_SETTLE_MS,
      hardTimeoutMs,
      minWaitMs,
      screenAckProbe,
      screenAckSettleMs: CODEX_WINDOWS_PASTE_BURST_SETTLE_MS,
      traceId,
      strategy: 'codex-paste-quiet',
      terminalMode,
      triggerSend: (normalizedText) => {
        if (this.shouldForceCodexWindowsBracketedPaste('codex', terminalMode, normalizedText)) {
          this.logSendDiagnostic(traceId, `trigger.mode=host.bracketed chars=${normalizedText.length}`);
          this.hostPty.write(ptyId, buildBracketedPastePayload(normalizedText, { providerId: "codex", terminalMode }));
          return;
        }
        this.pasteOnce(ptyId, adapter, normalizedText);
      },
    });
  }

  /** 写入前限时确认授权，超时后即使收到许可也不再写入。 */
  private async checkSendAuthorization(authorized: () => Promise<boolean>, timeoutMs = TERMINAL_OUTPUT_TIMEOUT_MS): Promise<void> {
    let timer: number | undefined;
    const expired = new Promise<false>(resolve => {
      timer = window.setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      if (!await Promise.race([authorized(), expired])) throw new TerminalPasteError("terminal-changed");
    } finally { window.clearTimeout(timer); }
  }

  /** 大文本复用 Codex 原生右键粘贴；完整占位符稳定后才提交，失败不发送正文或兜底回车。 */
  private async sendCodexWindowsNativePaste(
    tabId: string,
    ptyId: string,
    text: string,
    adapter: TerminalAdapterAPI | null,
    beforePaste: () => void,
    authorized?: () => Promise<boolean>,
    traceId?: string | null,
  ): Promise<void> {
    let token: string | undefined;
    try {
      const sequence = adapter?.readNativePasteSequence?.();
      const marker = this.buildCodexScreenAckMarker(text);
      if (!sequence || !marker || !adapter?.readCursorTextSnapshot || !this.hostPty.beginNativePaste || !this.hostPty.finishNativePaste)
        throw new TerminalPasteError("native-paste-unavailable");
      /** 只认可本次完整字符数的占位符，不使用正文尾部或旧回显作兜底。 */
      const readMarker = () => {
        const snapshot = adapter.readCursorTextSnapshot?.({ linesBefore: 2, linesAfter: 1, maxChars: 2048 });
        return !!snapshot?.text.includes(marker);
      };
      if (readMarker())
        throw new TerminalPasteError("native-paste-existing-input");
      const prepareDeadline = Date.now() + TERMINAL_OUTPUT_TIMEOUT_MS;
      const prepared = await this.hostPty.beginNativePaste(ptyId, text);
      token = prepared.token;
      if (!prepared.ok || !token)
        throw new TerminalPasteError(prepared.error || "native-paste-prepare-failed");
      // 等待其他窗口让出剪贴板后，授权、目标和输入框都可能已经变化。
      // 租期内还需核对完整回显并恢复用户内容，避免等待授权耗尽租期。
      if (authorized) await this.checkSendAuthorization(authorized, Math.min(2000, prepareDeadline - Date.now()));
      if (Date.now() >= prepareDeadline || this.getPtyId(tabId) !== ptyId || this.adapters[tabId] !== adapter
        || adapter.readNativePasteSequence?.() !== sequence || readMarker())
        throw new TerminalPasteError("native-paste-terminal-changed");
      this.logSendDiagnostic(traceId, `trigger.mode=codex.native-paste chars=${text.length}`);
      beforePaste();
      this.hostPty.write(ptyId, sequence);
      const deadline = Date.now() + CODEX_WINDOWS_NATIVE_PASTE_TIMEOUT_MS;
      let readyAt: number | null = null;
      while (Date.now() < deadline) {
        if (this.getPtyId(tabId) !== ptyId || this.adapters[tabId] !== adapter)
          throw new TerminalPasteError("native-paste-terminal-changed");
        if (readMarker() && !this.adapterHasPendingWriteWork(tabId)) {
          readyAt ??= Date.now();
          if (Date.now() - readyAt >= CODEX_WINDOWS_PASTE_BURST_SETTLE_MS) {
            const released = await this.hostPty.finishNativePaste(ptyId, token);
            token = undefined;
            if (!released.ok)
              throw new TerminalPasteError(released.error || "native-paste-release-failed");
            if (this.getPtyId(tabId) !== ptyId || this.adapters[tabId] !== adapter || !readMarker())
              throw new TerminalPasteError("native-paste-input-changed");
            return;
          }
        } else {
          readyAt = null;
        }
        await this.sleep(TERMINAL_SEND_SCREEN_ACK_POLL_MS);
      }
      throw new TerminalPasteError("native-paste-timeout");
    } catch (error) {
      this.logSendDiagnostic(traceId, `native-paste.failed reason=${String(error)}`);
      throw error instanceof TerminalPasteError ? error : new TerminalPasteError(String(error));
    } finally {
      if (token && this.hostPty.finishNativePaste)
        await this.hostPty.finishNativePaste(ptyId, token).catch(() => undefined);
    }
  }

  /**
   * 中文说明：Claude 在 Windows / PowerShell 长文本场景下，采用“等待 PTY 回显稳定后再回车”的保守提交策略。
   * 设计背景：
   * - Claude CLI 在长文本 paste 后，输入区常会先显示 `[Pasted text #... +... lines]` 占位符；
   * - 若 Enter 抢跑，CLI 可能仍停留在 paste 占位态，导致文本看似已注入但没有真正提交；
   * - 因此这里复用 PTY 静默与局部屏幕 ACK的组合策略，避免 PowerShell / ConPTY 下的时序抢跑。
   *
   * @param ptyId 当前标签页绑定的 PTY id
   * @param text 已规范化的待发送文本（不含尾随换行）
   * @param adapter 当前 tab 绑定的终端适配器
   * @param terminalMode 当前终端类型
   * @param traceId 可选诊断 trace id
   */
  private sendClaudeWindowsTextAndEnter(ptyId: string, text: string, adapter: TerminalAdapterAPI | null, terminalMode: TerminalMode, traceId?: string | null): Promise<void> {
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "claude", terminalMode, textLength: text.length });
    const screenAckProbe = this.createSendScreenAckProbe(adapter, "claude", text);
    const hardTimeoutMs = screenAckProbe ? Math.max(5000, minWaitMs + 3000) : Math.max(2400, minWaitMs + 400);
    return this.sendTextAndEnterAfterPtyQuiet(ptyId, text, {
      allowQuietSubmit: !screenAckProbe,
      providerId: "claude",
      echoQuietWindowMs: 32,
      hardTimeoutMs,
      minWaitMs,
      screenAckProbe,
      traceId,
      strategy: "claude-paste-quiet",
      terminalMode,
      triggerSend: value => this.pasteOnce(ptyId, adapter, value),
    });
  }

  /**
   * 中文说明：等待指定毫秒数，便于把“轮询状态/短暂 settle”等异步步骤统一封装。
   * @param ms 等待时长（毫秒）
   * @returns 等待完成的 Promise
   */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      try { window.setTimeout(resolve, Math.max(0, Math.floor(ms))); } catch { resolve(); }
    });
  }

  /**
   * 中文说明：根据当前运行环境返回 Gemini 外部编辑器桥接的读写通道。
   * @param kind 外部编辑器桥接类型
   * @param distro WSL 发行版名称（仅 WSL 需要）
   * @returns 已绑定参数的读写通道；不可用时返回空
   */
  private getGeminiExternalEditorTransport(
    kind: GeminiExternalEditorKind,
    distro?: string | null,
  ): GeminiExternalEditorTransport | null {
    const utils = (window as any).host?.utils;
    if (!utils)
      return null;
    const normalizedDistro = String(distro || "").trim();
    if (
      !normalizedDistro
      || typeof utils.writeGeminiWslEditorSource !== "function"
      || typeof utils.readGeminiWslEditorStatus !== "function"
    ) {
      return null;
    }
    return {
      kind,
      writeSource: async (args) => await utils.writeGeminiWslEditorSource({ ...args, distro: normalizedDistro }),
      readStatus: async (args) => await utils.readGeminiWslEditorStatus({ ...args, distro: normalizedDistro }),
    };
  }

  /**
   * 中文说明：轮询 Gemini 外部编辑器的状态文件，直到命中当前 requestId 的 `done/error` 或超时。
   * @param transport 已绑定参数的桥接读写通道
   * @param tabId 标签页 id
   * @param requestId 本次发送 requestId
   * @param traceId 诊断 trace id
   * @param timeoutMs 本次等待超时时间
   * @returns 命中的状态；超时时返回 `timeout`
   */
  private async waitForGeminiExternalEditorStatus(
    transport: GeminiExternalEditorTransport,
    tabId: string,
    requestId: string,
    traceId?: string | null,
    timeoutMs = GEMINI_WSL_EDITOR_STATUS_TIMEOUT_MS,
  ): Promise<{ state: "done" | "error" | "timeout"; message?: string }> {
    const startedAt = Date.now();
    const waitTimeoutMs = Math.max(GEMINI_WSL_EDITOR_STATUS_POLL_MS, Number(timeoutMs) || GEMINI_WSL_EDITOR_STATUS_TIMEOUT_MS);
    while (Date.now() - startedAt < waitTimeoutMs) {
      try {
        const res = await transport.readStatus({ tabId });
        if (res && res.ok) {
          const status = res.status;
          const matchedRequestId = String(status?.requestId || "");
          const state = String(status?.state || "");
          const isMatchingResult = matchedRequestId === requestId && (state === "done" || state === "error");
          const isAnonymousError = !matchedRequestId && state === "error";
          if (isMatchingResult || isAnonymousError) {
            this.logSendDiagnostic(
              traceId,
              `gemini.editor.status kind=${transport.kind} state=${state} requestId=${requestId} elapsedMs=${Math.max(0, Date.now() - startedAt)} message=${String(status?.message || "")}`,
            );
            return {
              state: state as "done" | "error",
              message: String(status?.message || ""),
            };
          }
        }
      } catch (error: any) {
        this.logSendDiagnostic(traceId, `gemini.editor.status.read.error kind=${transport.kind} error=${String(error?.message || error)}`);
      }
      await this.sleep(GEMINI_WSL_EDITOR_STATUS_POLL_MS);
    }

    this.logSendDiagnostic(
      traceId,
      `gemini.editor.status timeout kind=${transport.kind} requestId=${requestId} timeoutMs=${waitTimeoutMs}`,
    );
    return { state: "timeout" };
  }

  /** 只触发一次选定的快捷键，领取状态不明时绝不改用粘贴。 */
  private async fillGeminiEditor(transport: GeminiExternalEditorTransport, tabId: string, ptyId: string,
    text: string, options?: TerminalSendOptions, traceId?: string | null): Promise<void> {
    const source = options?.geminiExternalEditorShortcut;
    const shortcut = typeof source === "function" ? await source() : source;
    this.sending.get(ptyId)?.();
    const deadline = this.nowMs() + GEMINI_WSL_EDITOR_STATUS_TIMEOUT_MS;
    // 写入或回读可能在期限后才返回，计时结束只能停止等待。
    let timer: number | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new TerminalPasteError("editor-timeout")), GEMINI_WSL_EDITOR_STATUS_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([transport.writeSource({ tabId, content: text }), expired]);
      if (this.nowMs() >= deadline) throw new TerminalPasteError("editor-timeout");
      if (!result?.ok || !result.requestId) throw new TerminalPasteError("editor-unavailable");
      this.sending.get(ptyId)?.();
      this.hostPty.write(ptyId, shortcut === "ctrlX" ? "\x18" : "\x07");
      const status = await Promise.race([this.waitForGeminiExternalEditorStatus(transport, tabId, result.requestId, traceId, deadline - this.nowMs()), expired]);
      if (status.state !== "done") throw new TerminalPasteError("editor-" + status.state);
      await Promise.race([this.sleep(getPasteEnterDelayMs(options?.providerId)), expired]);
      if (this.nowMs() >= deadline) throw new TerminalPasteError("editor-timeout");
    } finally {
      window.clearTimeout(timer);
    }
  }

  /**
   * 中文说明：判断当前发送是否应启用 Codex Windows 的保守提交策略。
   * @param providerId providerId
   * @param terminalMode 当前标签页运行终端类型
   * @returns 是否启用“等待 PTY 回显静默后再回车”
   */
  private shouldUseCodexWindowsSubmitStrategy(providerId?: string | null, terminalMode?: TerminalMode | null): boolean {
    return String(providerId || '').trim().toLowerCase() === 'codex'
      && !!terminalMode
      && isWindowsLikeTerminal(terminalMode);
  }

  /**
   * 中文说明：判断 Codex Windows 当前文本是否需要启用屏幕 ACK/静默等待的保守提交策略。
   * 设计目标：多行文本和大文本都可能触发 Codex 的 paste-burst 保护，需等待输入区稳定后再提交。
   * @param providerId providerId
   * @param terminalMode 当前标签页运行终端类型
   * @param text 待发送正文
   * @returns 是否启用保守提交策略
   */
  private shouldUseCodexWindowsQuietSubmitStrategy(providerId?: string | null, terminalMode?: TerminalMode | null, text?: string): boolean {
    if (!this.shouldUseCodexWindowsSubmitStrategy(providerId, terminalMode))
      return false;
    const normalized = this.normalizeSendProbeText(text || "");
    const lineCount = normalized ? normalized.split("\n").length : 0;
    const charCount = Array.from(normalized).length;
    return lineCount > 1 || charCount > CODEX_LARGE_PASTE_CHAR_THRESHOLD;
  }

  /**
   * 中文说明：判断 Codex 在 Windows 终端下是否需要强制走显式 bracketed paste。
   * 设计目标：统一覆盖“发送并回车”与“仅写入正文”，由粘贴构造器编码 Windows 正文换行。
   * @param providerId providerId
   * @param terminalMode 当前标签页运行终端类型
   * @param text 待发送正文
   * @returns 是否强制走显式 bracketed paste
   */
  private shouldForceCodexWindowsBracketedPaste(
    providerId?: string | null,
    terminalMode?: TerminalMode | null,
    text?: string,
  ): boolean {
    return this.shouldUseCodexWindowsSubmitStrategy(providerId, terminalMode)
      && String(text ?? "").length > 0;
  }

  /**
   * 中文说明：判断 Claude 在 Windows / PowerShell 下是否需要启用保守提交策略。
   * @param providerId providerId
   * @param terminalMode 当前标签页运行终端类型
   * @param text 待发送正文
   * @returns 是否启用“等待 PTY 回显稳定后再回车”
   */
  private shouldUseClaudeWindowsSubmitStrategy(providerId?: string | null, terminalMode?: TerminalMode | null, text?: string): boolean {
    if (!isClaudeProvider(providerId) || !terminalMode || !isWindowsLikeTerminal(terminalMode))
      return false;
    return isClaudeLargePaste(text || "");
  }

  /**
   * 中文说明：判断当前 Gemini 发送是否应启用 WSL 外部编辑器策略。
   * - 仅在 WSL 下命中超长文本阈值时启用，避免影响普通短文本发送。
   *
   * @param providerId providerId
   * @param terminalMode 当前标签页运行终端类型
   * @param geminiWslEditorReady 当前 tab 是否已成功注入专用 `EDITOR/VISUAL`
   * @param text 待发送正文
   * @returns 是否启用 `Ctrl+G + 外部编辑器` 发送
   */
  private shouldUseGeminiWslEditorStrategy(
    providerId?: string | null,
    terminalMode?: TerminalMode | null,
    geminiWslEditorReady?: boolean,
    text?: string,
  ): boolean {
    if (
      !isGeminiProvider(providerId)
      || terminalMode !== "wsl"
      || geminiWslEditorReady !== true
    ) {
      return false;
    }

    const normalizedText = String(text || "");
    if (normalizedText.length >= GEMINI_WSL_EDITOR_TRIGGER_CHAR_THRESHOLD)
      return true;

    const chunkPlan = this.createGeminiPasteChunkPlan(normalizedText);
    return chunkPlan.dispatchDurationMs >= GEMINI_WSL_EDITOR_TRIGGER_DISPATCH_THRESHOLD_MS;
  }

  /**
   * 构造函数
   * @param getPtyId - 回调，用于根据 tabId 查询当前绑定的 PTY id（由上层 state 驱动）
   * @param hostPty - 实现 PTY I/O 的宿主接口（默认为 window.host.pty）
   * @param getProviderId - 实时查询标签页引擎，用于隔离终端按键兼容逻辑
   * @param getTerminalMode - 查询当前标签页实际使用的终端环境
   */
  constructor(
    getPtyId?: (tabId: string) => string | undefined,
    hostPty?: HostPtyAPI,
    appearance?: Partial<TerminalAppearance>,
    private readonly getProviderId?: (tabId: string) => string,
    private readonly getTerminalMode?: (tabId: string) => TerminalMode | undefined,
  ) {
    this.getPtyId = getPtyId || (() => undefined);
    // 若未提供 hostPty，则回退到全局 window.host.pty（兼容当前代码库）
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    this.hostPty = hostPty || (window as any).host?.pty as HostPtyAPI;
    this.appearance = normalizeTerminalAppearance(appearance);
  }

  /**
   * 判断宿主元素是否处于不可下发阶段：隐藏、尺寸为 0、正在动画、或窗口不可见
   */
  private isHostInactive(tabId: string): boolean {
    const hostEl = this.hostElByTab[tabId];
    const docHidden = typeof document !== 'undefined' ? document.hidden : false;
    if (!hostEl) return docHidden; // 若无宿主，仅依据文档可见性
    try {
      const rect = hostEl.getBoundingClientRect();
      const style = window.getComputedStyle(hostEl);
      const zero = rect.width === 0 || rect.height === 0;
      // 注意：不再将 opacity:0 视为隐藏，因为布局尺寸已稳定且可参与度量
      const hidden = style.display === 'none' || style.visibility === 'hidden';
      const inactive = docHidden || zero || hidden;
      if (this.dbgEnabled()) {
        try { (window as any).host?.utils?.perfLog?.(`[tm] isHostInactive=${inactive} zero=${zero} hidden=${hidden} docHidden=${docHidden} rect=${Math.round(rect.width)}x${Math.round(rect.height)} disp=${style.display} vis=${style.visibility} op=${style.opacity}`); } catch {}
      }
      return inactive;
    } catch {
      return docHidden;
    }
  }

  /**
   * 根据阈值与去重判断是否需要向 PTY 下发 resize。
   * 规则：Δrows≥1 或 Δcols≥2；并忽略与上次下发相同的值。
   */
  private shouldSendResize(tabId: string, size: { cols: number; rows: number }, force = false): boolean {
    if (!size || !size.cols || !size.rows) return false;
    const last = this.lastSentSizeByTab[tabId];
    if (!last) { this.dlog(`shouldSendResize noLast -> true size=${size.cols}x${size.rows}`); return true; }
    const dCols = Math.abs(size.cols - last.cols);
    const dRows = Math.abs(size.rows - last.rows);
    if (dCols === 0 && dRows === 0) { this.dlog(`shouldSendResize same(${last.cols}x${last.rows}) -> false force=${force}`); return false; } // 完全重复
    // force 模式：用在 mouseup/transitionend/visibilitychange 或防抖“尾触发”，确保最终与 PTY 完全一致
    if (force) { const ok = dRows >= 1 || dCols >= 1; this.dlog(`shouldSendResize force dCols=${dCols} dRows=${dRows} -> ${ok}`); return ok; }
    const ok = dRows >= 1 || dCols >= 2;
    this.dlog(`shouldSendResize dCols=${dCols} dRows=${dRows} last=${last.cols}x${last.rows} now=${size.cols}x${size.rows} -> ${ok}`);
    return ok;
  }

  /**
   * 清理某 tab 的 pending 定时器
   */
  private clearPendingTimer(tabId: string): void {
    const t = this.pendingTimerByTab[tabId];
    if (typeof t === 'number') {
      try { clearTimeout(t); } catch {}
      this.logScrollDiagnostic(`schedule.timer.clear tab=${tabId} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
    }
    this.pendingTimerByTab[tabId] = undefined;
  }

  /**
   * 清理某 tab 延迟下发 PTY resize 的定时器。
   * @param tabId tab 标识
   * @param source 清理来源
   */
  private clearPendingPtyResizeTimer(tabId: string, source: string): void {
    const timer = this.pendingPtyResizeTimerByTab[tabId];
    if (typeof timer === "number") {
      try { clearTimeout(timer); } catch {}
      this.logScrollDiagnostic(`flush.resize-pty.defer.clear tab=${tabId} source=${source} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
    }
    this.pendingPtyResizeTimerByTab[tabId] = undefined;
  }

  /**
   * 在真实 PTY resize 待稳定期间暂停 PTY 数据流，避免输出按旧尺寸生成后写入已 resize 的 xterm。
   * @param tabId tab 标识
   * @param ptyId PTY 标识
   * @param source 触发来源
   * @param flushSeq 关联的 flush 序号
   */
  private pausePtyForResizeSettle(tabId: string, ptyId: string, source: string, flushSeq: number): void {
    const existing = this.resizePtyPauseByTab[tabId];
    if (existing?.ptyId === ptyId) {
      existing.cancelResume?.();
      this.logScrollDiagnostic(`flush.pause.keep tab=${tabId} seq=${flushSeq} source=${source} reason=resize-settle pty=${ptyId} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return;
    }
    if (existing) {
      this.resumePtyForResizeSettle(tabId, existing.ptyId, source, flushSeq, "pty-changed", true);
    }
    this.resizePtyPauseByTab[tabId] = {
      ptyId,
      source,
      since: this.nowMs(),
    };
    try { this.hostPty.pause?.(ptyId); } catch {}
    this.dlog(`pause pty=${ptyId} tab=${tabId} reason=resize-settle`);
    this.logScrollDiagnostic(`flush.pause tab=${tabId} seq=${flushSeq} source=${source} reason=resize-settle pty=${ptyId} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
  }

  /**
   * 尺寸更新后优先等下一帧再恢复输出；窗口停帧时通过计时器放行。
   * @param tabId tab 标识
   * @param ptyId PTY 标识
   * @param source 触发来源
   * @param flushSeq 关联的 flush 序号
   * @param reason 恢复原因
   * @param immediate 是否立即恢复
   */
  private resumePtyForResizeSettle(
    tabId: string,
    ptyId: string,
    source: string,
    flushSeq: number,
    reason: string,
    immediate = false,
  ): void {
    const paused = this.resizePtyPauseByTab[tabId];
    if (!paused || paused.ptyId !== ptyId) return;
    paused.cancelResume?.();
    const resume = () => {
      if (this.resizePtyPauseByTab[tabId] !== paused) return;
      paused.cancelResume?.();
      const heldMs = Math.round(this.nowMs() - paused.since);
      delete this.resizePtyPauseByTab[tabId];
      try { this.hostPty.resume?.(ptyId); } catch {}
      this.dlog(`resume pty=${ptyId} tab=${tabId} reason=${reason}`);
      this.logScrollDiagnostic(`flush.resume tab=${tabId} seq=${flushSeq} source=${source} reason=${reason} held=${heldMs} pty=${ptyId} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
    };
    if (immediate) {
      resume();
      return;
    }
    try {
      const frame = requestAnimationFrame(resume);
      const timer = window.setTimeout(resume, 32);
      paused.cancelResume = () => {
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        paused.cancelResume = undefined;
      };
    } catch {
      resume();
    }
  }

  /**
   * 通知适配器真实 PTY resize 已进入待下发窗口。
   * @param tabId tab 标识
   * @param size 目标行列
   * @param source 触发来源
   * @param flushSeq 关联的 flush 序号
   */
  private notifyAdapterPtyResizePending(
    tabId: string,
    size: { cols: number; rows: number },
    source: string,
    flushSeq: number,
  ): void {
    try {
      this.adapters[tabId]?.notifyPtyResizePending?.(size, `${source}#${flushSeq}`);
    } catch {}
  }

  /**
   * 通知适配器真实 PTY resize 待下发窗口已经结束。
   * @param tabId tab 标识
   * @param size 目标行列
   * @param source 触发来源
   * @param flushSeq 关联的 flush 序号
   * @param result 下发结果
   */
  private notifyAdapterPtyResizeComplete(
    tabId: string,
    size: { cols: number; rows: number },
    source: string,
    flushSeq: number,
    result: "sent" | "skipped" | "failed",
  ): void {
    try {
      this.adapters[tabId]?.notifyPtyResizeComplete?.(size, `${source}#${flushSeq}`, result);
    } catch {}
  }

  /**
   * 立即向 PTY 下发稳定后的终端尺寸，并在下发窗口内短暂停止数据流。
   * @param tabId tab 标识
   * @param ptyId PTY 标识
   * @param size 目标行列
   * @param source 下发来源
   * @param flushSeq 关联的 flush 序号
   */
  private sendPtyResizeNow(
    tabId: string,
    ptyId: string,
    size: { cols: number; rows: number },
    source: string,
    flushSeq: number,
  ): void {
    let resizeSent = false;
    this.pausePtyForResizeSettle(tabId, ptyId, source, flushSeq);

    try {
      const ptySeq = this.nextResizePtySeq(tabId);
      this.hostPty.resize(ptyId, size.cols, size.rows);
      resizeSent = true;
      this.dlog(`resize->pty tab=${tabId} ${size.cols}x${size.rows}`);
      this.lastSentSizeByTab[tabId] = size;
      this.lastPtyResizeAtByTab[tabId] = this.nowMs();
      this.logScrollDiagnostic(`flush.resize-pty tab=${tabId} seq=${flushSeq} source=${source} ptySeq=${ptySeq} size=${size.cols}x${size.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      this.commitAdapterResize(tabId, size, source, flushSeq);
    } catch {
      // 即便失败也尝试恢复数据流。
    } finally {
      this.notifyAdapterPtyResizeComplete(tabId, size, source, flushSeq, resizeSent ? "sent" : "failed");
      this.resumePtyForResizeSettle(tabId, ptyId, source, flushSeq, resizeSent ? "resize-sent" : "resize-failed");
    }
  }

  /**
   * 请求向 PTY 下发 resize；快速布局抖动期间只保留最终稳定尺寸。
   * @param tabId tab 标识
   * @param size 候选行列
   * @param source 请求来源
   * @param flushSeq 关联的 flush 序号
   * @param force 是否按最终同步规则判定
   */
  private requestPtyResize(
    tabId: string,
    size: { cols: number; rows: number },
    source: string,
    flushSeq: number,
    force: boolean,
  ): void {
    const ptyId = this.getPtyId(tabId);
    if (!ptyId) return;
    const previousPendingSize = this.pendingSizeByTab[tabId];
    const hasActivePtyDefer = typeof this.pendingPtyResizeTimerByTab[tabId] === "number";
    const sameActivePendingSize = hasActivePtyDefer && this.isSameTerminalSize(previousPendingSize, size);
    this.pendingSizeByTab[tabId] = size;

    if (!this.shouldSendResize(tabId, size, force)) {
      this.clearPendingPtyResizeTimer(tabId, `${source}.same-size`);
      delete this.pendingPtyResizeSinceByTab[tabId];
      this.commitAdapterResize(tabId, size, source, flushSeq);
      this.notifyAdapterPtyResizeComplete(tabId, size, source, flushSeq, "skipped");
      this.resumePtyForResizeSettle(tabId, ptyId, source, flushSeq, "resize-skipped");
      this.logScrollDiagnostic(`flush.resize-pty.defer.skip tab=${tabId} seq=${flushSeq} source=${source} force=${force ? "1" : "0"} reason=same-size size=${size.cols}x${size.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return;
    }

    if (sameActivePendingSize) {
      this.logScrollDiagnostic(`flush.resize-pty.defer.keep tab=${tabId} seq=${flushSeq} source=${source} force=${force ? "1" : "0"} reason=same-pending size=${size.cols}x${size.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return;
    }

    this.notifyAdapterPtyResizePending(tabId, size, source, flushSeq);
    this.pausePtyForResizeSettle(tabId, ptyId, source, flushSeq);

    if (!this.lastSentSizeByTab[tabId]) {
      this.clearPendingPtyResizeTimer(tabId, `${source}.initial`);
      delete this.pendingPtyResizeSinceByTab[tabId];
      this.sendPtyResizeNow(tabId, ptyId, size, source, flushSeq);
      return;
    }

    const now = this.nowMs();
    if (typeof this.pendingPtyResizeSinceByTab[tabId] !== "number") {
      this.pendingPtyResizeSinceByTab[tabId] = now;
    }
    const pendingSince = this.pendingPtyResizeSinceByTab[tabId] || now;
    const deferFor = Math.max(0, now - pendingSince);
    const lastPtyAt = this.lastPtyResizeAtByTab[tabId];
    const lastPtyAgo = typeof lastPtyAt === "number" ? Math.max(0, now - lastPtyAt) : TERMINAL_PTY_RESIZE_MIN_INTERVAL_MS;
    const stableDelay = Math.max(
      TERMINAL_PTY_RESIZE_STABLE_DELAY_MS,
      TERMINAL_PTY_RESIZE_MIN_INTERVAL_MS - lastPtyAgo,
      0,
    );
    const remainingMaxDelay = Math.max(0, TERMINAL_PTY_RESIZE_MAX_DEFER_MS - deferFor);
    const delay = Math.min(stableDelay, remainingMaxDelay);

    this.clearPendingPtyResizeTimer(tabId, `${source}.reschedule`);
    this.logScrollDiagnostic(`flush.resize-pty.defer tab=${tabId} seq=${flushSeq} source=${source} force=${force ? "1" : "0"} delay=${Math.round(delay)} size=${size.cols}x${size.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
    const fireDeferredResize = () => {
      this.pendingPtyResizeTimerByTab[tabId] = undefined;
      const adapter = this.adapters[tabId];
      if (adapter) {
        const measuredNow = this.measureAdapterResize(tabId, adapter, `defer.fire.${source}`);
        if (measuredNow && measuredNow.cols && measuredNow.rows) {
          this.pendingSizeByTab[tabId] = measuredNow;
        }
      }
      const finalSize = this.pendingSizeByTab[tabId];
      const currentPtyId = this.getPtyId(tabId);
      if (!finalSize || !currentPtyId) {
        delete this.pendingPtyResizeSinceByTab[tabId];
        this.notifyAdapterPtyResizeComplete(tabId, finalSize || size, source, flushSeq, "skipped");
        this.resumePtyForResizeSettle(tabId, ptyId, source, flushSeq, "resize-missing-final");
        return;
      }
      const pendingSinceNow = this.pendingPtyResizeSinceByTab[tabId] || this.nowMs();
      const deferForNow = Math.max(0, this.nowMs() - pendingSinceNow);
      if (this.adapterHasPendingWriteWork(tabId) && deferForNow < TERMINAL_PTY_RESIZE_MAX_DEFER_MS) {
        const waitDelay = Math.max(16, Math.min(48, TERMINAL_PTY_RESIZE_MAX_DEFER_MS - deferForNow));
        this.logScrollDiagnostic(`flush.resize-pty.defer.wait-writes tab=${tabId} seq=${flushSeq} source=${source} delay=${Math.round(waitDelay)} size=${finalSize.cols}x${finalSize.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
        this.pendingPtyResizeTimerByTab[tabId] = window.setTimeout(fireDeferredResize, waitDelay);
        return;
      }
      this.logScrollDiagnostic(`flush.resize-pty.defer.fire tab=${tabId} seq=${flushSeq} source=${source} size=${finalSize.cols}x${finalSize.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      if (this.isHostInactive(tabId)) {
        delete this.pendingPtyResizeSinceByTab[tabId];
        this.notifyAdapterPtyResizeComplete(tabId, finalSize, source, flushSeq, "skipped");
        this.resumePtyForResizeSettle(tabId, currentPtyId, source, flushSeq, "resize-host-inactive");
        this.logScrollDiagnostic(`flush.resize-pty.defer.skip tab=${tabId} seq=${flushSeq} source=${source} reason=host-inactive size=${finalSize.cols}x${finalSize.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
        return;
      }
      if (!this.shouldSendResize(tabId, finalSize, force)) {
        delete this.pendingPtyResizeSinceByTab[tabId];
        this.commitAdapterResize(tabId, finalSize, source, flushSeq);
        this.notifyAdapterPtyResizeComplete(tabId, finalSize, source, flushSeq, "skipped");
        this.resumePtyForResizeSettle(tabId, currentPtyId, source, flushSeq, "resize-same-size-final");
        this.logScrollDiagnostic(`flush.resize-pty.defer.skip tab=${tabId} seq=${flushSeq} source=${source} force=${force ? "1" : "0"} reason=same-size-final size=${finalSize.cols}x${finalSize.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
        return;
      }
      delete this.pendingPtyResizeSinceByTab[tabId];
      this.sendPtyResizeNow(tabId, currentPtyId, finalSize, `deferred.${source}`, flushSeq);
    };
    this.pendingPtyResizeTimerByTab[tabId] = window.setTimeout(fireDeferredResize, delay);
  }

  /**
   * 测量终端尺寸，并把真实 PTY resize 合并到稳定窗口后下发。
   * @param tabId tab 标识
   * @param force 是否由强制同步触发
   */
  private flushResizeIfNeeded(tabId: string, force = false): void {
    const adapter = this.adapters[tabId];
    if (!adapter) return;
    const ptyId = this.getPtyId(tabId);
    if (!ptyId) {
      // 进程退出后仍需重排可见输出；没有独立测量接口时，调度阶段已调用 resize。
      if (adapter.measureResize && this.hostElByTab[tabId] && !this.isHostInactive(tabId)) {
        try { adapter.resize(); } catch {}
      }
      return;
    }
    const flushSeq = this.nextResizeFlushSeq(tabId);
    this.logScrollDiagnostic(`flush.start tab=${tabId} seq=${flushSeq} force=${force ? "1" : "0"} pty=${ptyId} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);

    // 记录宿主与父容器尺寸，并在 0/隐藏 时直接退出，避免 11x6 抖动。
    try {
      const host = this.hostElByTab[tabId];
      if (host) {
        const r = host.getBoundingClientRect();
        const pr = host.parentElement ? host.parentElement.getBoundingClientRect() : null;
        this.dlog(`hostRect tab=${tabId} host=${Math.round(r.width)}x${Math.round(r.height)} parent=${pr ? `${Math.round(pr.width)}x${Math.round(pr.height)}` : 'n/a'}`);
        const style = window.getComputedStyle(host);
        const hidden = style.display === 'none' || style.visibility === 'hidden';
        if (hidden || r.height <= 1 || r.width <= 1) {
          this.dlog(`flush.skip tab=${tabId} hidden=${hidden} rect=${Math.round(r.width)}x${Math.round(r.height)}`);
          this.logScrollDiagnostic(`flush.skip tab=${tabId} seq=${flushSeq} reason=hidden-or-zero ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
          return;
        }
      }
    } catch {}
    // 先只测量候选行列，不提交本地 xterm resize；本地提交必须等 PTY resize 同步完成。
    let measured: { cols: number; rows: number } | undefined;
    measured = this.measureAdapterResize(tabId, adapter, `flush#${flushSeq}`);
    if (!measured) {
      this.logScrollDiagnostic(`flush.skip tab=${tabId} seq=${flushSeq} reason=measure-error ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return;
    }
    this.dlog(`measure tab=${tabId} size=${measured?.cols || 0}x${measured?.rows || 0} force=${force}`);
    this.logScrollDiagnostic(`flush.measure tab=${tabId} seq=${flushSeq} size=${measured?.cols || 0}x${measured?.rows || 0} force=${force ? "1" : "0"} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
    if (!measured || !measured.cols || !measured.rows) {
      this.logScrollDiagnostic(`flush.skip tab=${tabId} seq=${flushSeq} reason=invalid-measure ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return;
    }

    // 若处于不可下发阶段，则不调用 PTY，等待后续 flush 时机。
    if (this.isHostInactive(tabId)) {
      this.dlog(`hostInactive tab=${tabId}`);
      this.logScrollDiagnostic(`flush.skip tab=${tabId} seq=${flushSeq} reason=host-inactive ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return;
    }

    this.requestPtyResize(tabId, measured, force ? "flush.force" : "flush", flushSeq, force);

    // 尾帧校验只更新候选最终尺寸，不在同一帧直接反向下发 PTY resize。
    try {
      requestAnimationFrame(() => {
        try {
          const again = this.measureAdapterResize(tabId, adapter, `tail-measure#${flushSeq}`);
          this.dlog(`tail-measure tab=${tabId} size=${again?.cols || 0}x${again?.rows || 0}`);
          this.logScrollDiagnostic(`flush.tail-measure tab=${tabId} seq=${flushSeq} size=${again?.cols || 0}x${again?.rows || 0} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
          if (again && again.cols && again.rows) {
            this.requestPtyResize(tabId, again, "tail-measure", flushSeq, true);
          }
        } catch {}
      });
    } catch {}
  }

  private blurTab(tabId: string, reason: string): void {
    const adapter = this.adapters[tabId];
    if (!adapter) return;
    if (typeof adapter.blur === "function") {
      try {
        adapter.blur();
        this.dlog(`tabBlur tab=${tabId} reason=${reason}`);
        const pid = this.getPtyId(tabId);
        if (pid) {
          try {
            this.hostPty.write(pid, "\u001b[O");
            this.dlog(`tabBlur.injectFocusLost tab=${tabId} pty=${pid}`);
          } catch (err) {
            this.dlog(`tabBlur.injectFocusLost.error tab=${tabId} pty=${pid} err=${(err as Error)?.message || err}`);
          }
        }
      } catch (err) {
        this.dlog(`tabBlur.error tab=${tabId} reason=${reason} err=${(err as Error)?.message || err}`);
      }
    } else {
      this.dlog(`tabBlur.skip tab=${tabId} reason=${reason}`);
    }
  }

  /**
   * 调度一次 resize 同步：
   * - immediate=true: 立刻尝试 flush。
   * - immediate=false: 150ms 防抖后 flush。
   * 这里只测量候选尺寸；本地 xterm resize 由 PTY resize 提交点统一触发。
   */
  private scheduleResizeSync(tabId: string, immediate: boolean): void {
    const adapter = this.adapters[tabId];
    if (!adapter) return;
    const keepPendingWindowDebounce = immediate && this.shouldKeepPendingDebounceForWindowResizeImmediate(tabId);
    const effectiveImmediate = immediate && !keepPendingWindowDebounce;
    const scheduleSeq = this.nextResizeScheduleSeq(tabId);
    this.logScrollDiagnostic(`schedule.start tab=${tabId} seq=${scheduleSeq} mode=${effectiveImmediate ? "immediate" : "debounce"} requested=${immediate ? "immediate" : "debounce"} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
    // 先判断宿主是否可测量；若为 0 或隐藏，则跳过本轮（避免 11x6 抖动）
    try {
      const host = this.hostElByTab[tabId];
      if (host) {
        const rect = host.getBoundingClientRect();
        const style = window.getComputedStyle(host);
        const hidden = style.display === 'none' || style.visibility === 'hidden';
        if (hidden || rect.height <= 1 || rect.width <= 1) {
          this.dlog(`schedule.skip tab=${tabId} hidden=${hidden} rect=${Math.round(rect.width)}x${Math.round(rect.height)}`);
          this.logScrollDiagnostic(`schedule.skip tab=${tabId} seq=${scheduleSeq} reason=hidden-or-zero ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
          return;
        }
      }
    } catch {}
    const s = this.measureAdapterResize(tabId, adapter, `schedule#${scheduleSeq}`);
    if (s && s.cols && s.rows) {
      this.pendingSizeByTab[tabId] = s;
      this.dlog(`schedule(${effectiveImmediate ? 'immediate' : 'debounce'}) tab=${tabId} measure=${s.cols}x${s.rows}`);
      this.logScrollDiagnostic(`schedule.measure tab=${tabId} seq=${scheduleSeq} mode=${effectiveImmediate ? "immediate" : "debounce"} requested=${immediate ? "immediate" : "debounce"} size=${s.cols}x${s.rows} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
    }

    if (effectiveImmediate) {
      this.clearPendingTimer(tabId);
      this.logScrollDiagnostic(`schedule.flush-now tab=${tabId} seq=${scheduleSeq} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      this.flushResizeIfNeeded(tabId, true);
      return;
    }

    if (keepPendingWindowDebounce) {
      this.logScrollDiagnostic(`schedule.immediate-defer.keep tab=${tabId} seq=${scheduleSeq} reason=window-resize-pending ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
      return;
    }

    this.clearPendingTimer(tabId);
    const delay = this.getResizeDebounceDelay(tabId);
    this.setResizeDebounceTimer(tabId, scheduleSeq, delay, "schedule");
  }

  /**
   * 安装宿主元素相关事件：动画开始/结束、可见性变化、拖动结束等，用于暂停/恢复下发与即时 flush。
   */
  private installHostEventHandlers(tabId: string, hostEl: HTMLElement): () => void {
    const onUp = () => { try { this.scheduleResizeSync(tabId, true); } catch {} };
    const onVisibility = () => { if (!document.hidden) { try { this.scheduleResizeSync(tabId, true); } catch {} } };
    const onAnimStart = (event: Event) => {
      if (event.target !== hostEl) return;
      this.isAnimatingByTab[tabId] = true;
    };
    const onAnimEnd = (event: Event) => {
      if (event.target !== hostEl) return;
      this.isAnimatingByTab[tabId] = false;
      try { this.scheduleResizeSync(tabId, true); } catch {}
    };

    window.addEventListener('mouseup', onUp);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('touchend', onUp);
    document.addEventListener('visibilitychange', onVisibility);
    hostEl.addEventListener('transitionstart', onAnimStart);
    hostEl.addEventListener('transitionrun', onAnimStart);
    hostEl.addEventListener('transitionend', onAnimEnd);
    hostEl.addEventListener('animationstart', onAnimStart);
    hostEl.addEventListener('animationend', onAnimEnd);

    // 返回卸载函数
    return () => {
      try { window.removeEventListener('mouseup', onUp); } catch {}
      try { window.removeEventListener('pointerup', onUp); } catch {}
      try { window.removeEventListener('touchend', onUp); } catch {}
      try { document.removeEventListener('visibilitychange', onVisibility); } catch {}
      try { hostEl.removeEventListener('transitionstart', onAnimStart); } catch {}
      try { hostEl.removeEventListener('transitionrun', onAnimStart); } catch {}
      try { hostEl.removeEventListener('transitionend', onAnimEnd); } catch {}
      try { hostEl.removeEventListener('animationstart', onAnimStart); } catch {}
      try { hostEl.removeEventListener('animationend', onAnimEnd); } catch {}
    };
  }

  /**
   * 确保存在用于 tab 的持久化容器，并在容器上 mount xterm adapter
   * 返回该持久容器以便上层将其 append 到可见 host element
   */
  ensurePersistentContainer(tabId: string, options?: { skipAutoWireUp?: boolean }): HTMLDivElement {
    let container = this.containers[tabId];
    if (!container) {
      container = document.createElement('div');
      container.style.height = '100%';
      container.style.width = '100%';
      container.style.minWidth = '0';
      container.style.maxWidth = '100%';
      container.style.boxSizing = 'border-box';
      container.style.contain = 'inline-size';
      // 终端宿主不应产生滚动条，否则会干扰 xterm 内部滚动度量
      container.style.overflow = 'hidden';
      this.containers[tabId] = container;

      // create adapter and mount into persistent container
      let adapter = this.adapters[tabId];
      if (!adapter) {
        adapter = createTerminalAdapter({
          appearance: this.appearance,
          getProviderId: () => this.getProviderId?.(tabId) || "",
          getTerminalMode: () => this.getTerminalMode?.(tabId),
        });
        this.adapters[tabId] = adapter;
      }
      if (!this.adapterResizeReadyUnsubByTab[tabId]) {
        this.adapterResizeReadyUnsubByTab[tabId] = adapter.onDeferredResizeReady?.(() => {
          this.logScrollDiagnostic(`adapter.resize.defer.ready tab=${tabId} ${this.formatResizeDebugState(tabId)} ${this.formatHostRect(tabId)}`);
          try { this.scheduleResizeSync(tabId, true); } catch {}
        }) ?? null;
      }
      try { adapter.setAppearance(this.appearance); } catch {}
      try { adapter.mount(container); } catch (err) { console.warn('adapter.mount failed', err); }

      // If PTY already exists for this tab, wire up bridges
      const pid = this.getPtyId(tabId);
      if (pid && !options?.skipAutoWireUp) this.wireUp(tabId, pid);
    }

    if (!this.windowResizeCleanupByTab[tabId]) {
      const onResize = () => {
        try { this.markWindowResizeActivity(tabId, "window"); } catch {}
        try { this.scheduleResizeSync(tabId, false); } catch {}
      };
      window.addEventListener('resize', onResize);
      this.windowResizeCleanupByTab[tabId] = () => {
        try { window.removeEventListener('resize', onResize); } catch {}
      };
    }

    const ensured = this.containers[tabId];
    return ensured!;
  }

  setAppearance(appearance: Partial<TerminalAppearance>): void {
    const next = normalizeTerminalAppearance(appearance, this.appearance);
    const fontChanged = next.fontFamily !== this.appearance.fontFamily || next.fontSize !== this.appearance.fontSize;
    const themeChanged = next.theme !== this.appearance.theme;
    if (!fontChanged && !themeChanged) return;
    this.appearance = next;
    for (const [tabId, adapter] of Object.entries(this.adapters)) {
      if (!adapter) continue;
      try { adapter.setAppearance(next); } catch {}
      if (themeChanged) {
        const ptyId = this.getPtyId(tabId);
        if (ptyId) {
          try { this.notifyPtyFrontendReady(ptyId); } catch {}
        }
      }
      if (fontChanged) {
        try { this.scheduleResizeSync(tabId, true); } catch {}
      }
    }
  }

  /** 通知主进程前端已经绑定，并把当前主题的默认前景色与背景色一并同步。 */
  private notifyPtyFrontendReady(ptyId: string): void {
    const palette = getTerminalTheme(this.appearance.theme).palette;
    this.hostPty.ready?.(ptyId, {
      foreground: palette.foreground,
      background: palette.background,
    });
  }

  /**
   * 将指定 tab 的 PTY 与 adapter 做双向绑定：主进程 onData -> adapter.write，adapter.onData -> 主进程 write
   */
  private wireUp(tabId: string, ptyId: string): void {
    this.dlog(`wireUp tab=${tabId} pty=${ptyId}`);
    const adapter = this.adapters[tabId];
    if (!adapter) return;
    try { this.unsubByTab[tabId]?.(); } catch {}
    try { this.inputUnsubByTab[tabId]?.(); } catch {}
    delete this.codexStateByTab[tabId];
    this.unsubByTab[tabId] = this.hostPty.onData(ptyId, (data, snapshot, state) => {
      if (state) this.codexStateByTab[tabId] = state;
      if (snapshot) adapter.write(data, true);
      else adapter.write(data);
    }, true);
    this.inputUnsubByTab[tabId] = adapter.onData((data, user) => {
      const held = user ? this.heldInput.get(ptyId) : undefined;
      if (held) held.push(data);
      else if (user && this.isUserInput(ptyId, data)) this.hostPty.write(ptyId, data, true);
      else this.hostPty.write(ptyId, data);
    });
    this.boundPtyByTab[tabId] = ptyId;
    adapter.setCodexTranscriptJump?.(undefined);
    const limit = this.hostPty.codexTranscriptJump?.(ptyId).then(({ ok, supported, maxPromptPoints }) => {
      if (ok && this.getPtyId(tabId) === ptyId && this.boundPtyByTab[tabId] === ptyId && this.adapters[tabId] === adapter) {
        adapter.setCodexTranscriptJump?.(supported);
        return maxPromptPoints;
      }
    }).catch(() => undefined);
    if (limit) this.codexLimits.set(tabId, limit);
    // 先发出首次 resize 的 pause/resize，再通知 ready；主进程会等对应 resume 后启动原生 Codex。
    try { this.scheduleResizeSync(tabId, true); } catch {}
    try { this.notifyPtyFrontendReady(ptyId); } catch {}
  }

  /**
   * 等待终端输出或当前屏幕出现任一指定文本，用于在全屏 TUI 可输入后再自动发送首条消息。
   *
   * @param tabId 目标标签页 id
   * @param markers 可确认就绪的文本标记
   * @param options 等待超时与输出缓存上限
   */
  async waitForOutputText(
    tabId: string,
    markers: readonly string[],
    options?: { timeoutMs?: number; maxBufferChars?: number },
  ): Promise<boolean> {
    const ptyId = this.getPtyId(tabId);
    const targets = Array.from(new Set((Array.isArray(markers) ? markers : [])
      .map((item) => String(item || "").trim())
      .filter(Boolean)));
    if (!ptyId || targets.length === 0) return false;

    const timeoutMs = Math.max(100, Math.min(120_000, Math.floor(Number(options?.timeoutMs) || 20_000)));
    const maxBufferChars = Math.max(4_096, Math.min(1_000_000, Math.floor(Number(options?.maxBufferChars) || 128_000)));
    const normalizedTargets = targets.map((item) => item.replace(/\s+/g, " ").trim());
    const adapter = this.adapters[tabId];
    let buffer = "";

    const normalizeOutput = (value: string): string => String(value || "")
      .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, " ")
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const containsTarget = (value: string): boolean => {
      const raw = String(value || "");
      if (!raw) return false;
      if (targets.some((target) => raw.includes(target))) return true;
      const normalized = normalizeOutput(raw);
      return !!normalized && normalizedTargets.some((target) => normalized.includes(target));
    };
    const readScreenText = (): string => {
      if (!adapter || typeof adapter.readCursorTextSnapshot !== "function") return "";
      try {
        return String(adapter.readCursorTextSnapshot({
          linesBefore: 80,
          linesAfter: 80,
          maxChars: maxBufferChars,
        })?.text || "");
      } catch {
        return "";
      }
    };

    return await new Promise<boolean>((resolve) => {
      let settled = false;
      let unsubscribe: (() => void) | null = null;
      let pollTimer: number | undefined;
      let timeoutTimer: number | undefined;
      const finish = (matched: boolean) => {
        if (settled) return;
        settled = true;
        try { unsubscribe?.(); } catch {}
        if (pollTimer !== undefined) {
          try { window.clearInterval(pollTimer); } catch {}
        }
        if (timeoutTimer !== undefined) {
          try { window.clearTimeout(timeoutTimer); } catch {}
        }
        resolve(matched);
      };
      const inspect = (chunk?: string) => {
        if (settled) return;
        if (chunk) buffer = `${buffer}${chunk}`.slice(-maxBufferChars);
        if (containsTarget(buffer) || containsTarget(readScreenText())) finish(true);
      };

      try {
        unsubscribe = this.hostPty.onData(ptyId, (data) => inspect(String(data || "")));
      } catch {}
      inspect();
      pollTimer = window.setInterval(() => inspect(), 100);
      timeoutTimer = window.setTimeout(() => finish(false), timeoutMs);

      if (typeof this.hostPty.backlog === "function") {
        void this.hostPty.backlog(ptyId, { maxChars: maxBufferChars })
          .then((result) => {
            if (result?.ok && result.data) inspect(result.data);
          })
          .catch(() => {});
      }
    });
  }

  /** 只记录当前终端是否已提交，避免首条消息被重复放回输入框。 */
  hasSubmitted(tabId: string): boolean {
    const id = this.getPtyId(tabId);
    return !!id && this.submittedPtyByTab.get(tabId) === id;
  }

  /** 只填草稿也要等最后一块写完。 */
  async sendText(tabId: string, text: string, options?: TerminalSendOptions): Promise<void> {
    if (!await this.sendTerminalText(tabId, text, false, options)) throw new TerminalPasteError("terminal-unavailable");
  }

  /** 成功只表示提交键已发出，不能据此认定引擎已处理。 */
  async sendTextAndEnter(tabId: string, raw: string, options?: TerminalSendOptions): Promise<boolean> {
    return this.sendTerminalText(tabId, raw, true, options);
  }

  /** 所有入口共用终端占用、输入抢占和唯一的正文提交点。 */
  private async sendTerminalText(tabId: string, raw: string, submit: boolean, options?: TerminalSendOptions): Promise<boolean> {
    let text = submit ? stripTrailingNewlines(raw) : raw;
    // 补一个空格关闭 Codex 的选择菜单，它提交时会去掉末尾空白，正文不变。
    if (submit && isCodexProvider(options?.providerId) && CODEX_MENU_TAIL.test(text)) text += " ";
    const ptyId = this.getPtyId(tabId);
    if (!ptyId || this.sending.has(ptyId)) return false;
    const adapter = this.adapters[tabId];
    const interruption = new AbortController();
    const stop = this.watchTerminalInput(tabId, () => interruption.abort());
    // 中途换绑、用户接手或标签归属变化后，禁止继续输入。
    const check = () => {
      if (interruption.signal.aborted || this.getPtyId(tabId) !== ptyId || this.adapters[tabId] !== adapter || options?.valid?.() === false)
        throw new TerminalPasteError("terminal-changed");
    };
    const manual = !options?.scheduled && !options?.initial && !options?.authorized && !options?.requireEmptyPrompt;
    // 联动遇到错误也要停止。预约允许在报错后续发，编辑助手仍需等到画面稳定。
    const checkReady = (edited = false) => {
      check();
      if (manual && !edited) return;
      const state = this.readTerminalProgramStatus(tabId)?.state;
      if (state === "blocked" || ((edited || options?.authorized) && state === "error") || (edited && this.isPtyResizeReplayWindowActive(tabId)))
        throw new TerminalPasteError("editor-busy");
    };
    let reply: { kind: "approval" | "question"; before: string[] } | undefined;
    // 选择菜单会把正文中的数字和回车当作操作，只有手动输入可以进入 Claude 的文字回答。
    const checkMenu = (snapshot?: TerminalCursorTextSnapshot, allowReply = false) => {
      check();
      if (!isBuiltInAgentProviderId(options?.providerId)) return;
      const screen = snapshot ?? this.readTerminalCursorTextSnapshot(tabId, { physicalLines: true, linesBefore: 48, linesAfter: 64 });
      if (!screen) return;
      const lines = screen.lines ?? screen.text.split("\n");
      const reason = activeSelection(lines, options.providerId);
      if (allowReply && (reason === "approval" || reason === "question")) {
        if (this.isPtyResizeReplayWindowActive(tabId) || this.editorRecovery.get(ptyId)?.pending) throw new TerminalPasteError("occupied");
        reply = { kind: reason, before: lines };
      } else if (reason) throw new TerminalPasteError(reason === "model-menu" ? reason : "occupied");
    };
    // 审批和提问切换为文字输入后，必须仍能看到本次正文。
    const replyReady = () => {
      if (!reply || this.hasPendingTerminalOutput(tabId) || this.isPtyResizeReplayWindowActive(tabId)) return false;
      const screen = this.readTerminalCursorTextSnapshot(tabId, { physicalLines: true, linesBefore: 48, linesAfter: 64 });
      return screen && claudeReplyReady(screen.lines, reply.kind, text, reply.before);
    };
    let shortEcho: TerminalSendScreenAckProbe["shortEcho"];
    // 只有本轮填写通过核对才能走到这里。
    const finish = async (edited = false) => {
      check();
      const checkOutput = submit && isBuiltInAgentProviderId(options?.providerId);
      const deadline = this.nowMs() + TERMINAL_OUTPUT_TIMEOUT_MS;
      if (checkOutput) {
        if (this.hasPendingTerminalOutput(tabId) && !await this.waitForPromptOutput(tabId, deadline))
          throw new TerminalPasteError("occupied");
        if (reply) {
          // 粘贴输出可能还没到。只等当前选项切换到本次文字，超时不补按、不重发。
          for await (const _ of modelResponseChecks(TERMINAL_PTY_RESIZE_REPLAY_GUARD_MS + 1000)) {
            check();
            if (replyReady()) break;
          }
        }
      }
      // 授权往返期间可能又有新帧。只重试解析和授权，共用一次超时，绝不重写正文。
      if (options?.authorized) {
        let timer: number | undefined;
        const expired = new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => reject(new TerminalPasteError("occupied")), deadline - this.nowMs());
        });
        try {
          while (true) {
            if (!await Promise.race([options.authorized(), expired])) throw new TerminalPasteError("terminal-changed");
            checkReady(edited);
            if (this.nowMs() >= deadline) throw new TerminalPasteError("occupied");
            if (!checkOutput || !this.hasPendingTerminalOutput(tabId)) break;
            if (!await Promise.race([this.waitForPromptOutput(tabId, deadline), expired])) throw new TerminalPasteError("occupied");
            check();
          }
        } finally { window.clearTimeout(timer); }
      } else checkReady(edited);
      // 最后一次授权通过后，同步核对菜单并回车。
      if (submit) {
        if (reply) {
          if (!replyReady()) throw new TerminalPasteError("paste-timeout");
        } else {
          if (!options?.authorized && checkOutput && this.hasPendingTerminalOutput(tabId)) throw new TerminalPasteError("occupied");
          // 静默后排空的新帧可能才显示出未填完的命令。
          if (shortEcho?.() === false) throw new TerminalPasteError("paste-timeout");
          checkMenu();
        }
        const at = Date.now();
        this.hostPty.write(ptyId, "\r");
        options?.onSubmitted?.(at);
        // 只填、粘贴超时和中途接管都不解除空闲限制。成功后仍保留粘贴通道选择。
        const recovery = this.editorRecovery.get(ptyId);
        if (recovery && text) {
          if (edited || !recovery.pasteScope) this.editorRecovery.delete(ptyId);
          else recovery.pending = false;
        }
        if (!options?.scheduled) this.submittedPtyByTab.set(tabId, ptyId);
      }
      return true;
    };
    this.sending.set(ptyId, check);
    // 正文一旦可能进入输入框，之后的失败都不能再说成未发送。
    let touched = false;
    try {
      check();
      const provider = options?.providerId;
      const mode = options?.terminalMode;
      const traceId = this.shouldTraceSendDiagnostics(provider) ? this.nextSendTraceId(provider) : null;
      const draft = this.hostPty.draft;
      const windows = mode && isWindowsLikeTerminal(mode);
      const attachments = !!(options?.hasInputBlocks || options?.attachmentPaths?.length);
      // 原生终端发起的任务没有应用计时器。Claude 普通补充必须同时看到主任务工作状态和当前工作画面。
      const activePrompt = (lines: string[]) => options?.duringTurn
        || (provider === "claude" && !options?.initial && !options?.scheduled && !options?.requireEmptyPrompt
          && this.readTerminalProgramStatus(tabId)?.state === "working" && readClaudeTurnPhase(lines.join("\n")) === "working")
        || (provider === "gemini" && !options?.initial
        && (!options?.requireEmptyPrompt || options.scheduled) && lines.some((line, i) =>
          /Thinking\.\.\. \(esc to cancel, \d+s\)/.test(line) && /^\s*─{5,}\s*$/.test(lines[i + 1])
          && /^\s*Shift\+Tab to /.test(lines[i + 2]) && /^\s*[▄▀]{5,}\s*$/.test(lines[i + 3])
          && /^\s*>\s+Type your message or @path\/to\/file\s*$/.test(lines[i + 4])));
      if (submit && provider === "codex" && text.length > 1_048_576 && this.boundPtyByTab[tabId] === ptyId) {
        const max = await this.codexLimits.get(tabId);
        check();
        if (max) {
          // 按实际提交正文逐个数码点，避免把代理对算两遍或为百万字符分配数组。
          let count = 0;
          for (const _ of text.trimEnd()) if (++count > max) throw new TerminalPasteError("codex-limit");
        }
      }
      // 原生图片在先时无法再次导出，长多行可能被拆成多个粘贴块，末行匹配也不能证明完整。
      if (windows && provider === "grok" && options?.attachmentPaths?.length && /[\r\n]/.test(text) && text.length > 1000)
        throw new TerminalPasteError("grok-picture");
      const planned = windows ? planWindowsDraft(provider, raw) : raw;
      const useEditor = wantsEditor(provider, raw, attachments, options?.requireEmptyPrompt);
      // 回退、预约和联动共用空框核对。仅首次恢复时要求引擎空闲。
      const requirePrompt = (agent: BuiltInAgentProviderId, pasteOnly = false) => {
        check();
        const screen = this.readTerminalCursorTextSnapshot(tabId, { physicalLines: true, linesBefore: 32, linesAfter: agent === "claude" ? 160 : 24 });
        const scope = [ptyId, agent, mode, screen?.bufferType].join(":");
        if (pasteOnly && !this.editorRecovery.get(ptyId)?.pasteScope)
          this.editorRecovery.set(ptyId, { pending: true, pasteScope: scope });
        if (!screen || this.hasPendingTerminalOutput(tabId) || this.isPtyResizeReplayWindowActive(tabId)) throw new TerminalPasteError("occupied");
        checkMenu(screen);
        const active = activePrompt(screen.lines);
        if (!agentPromptReady(screen, agent, active)) throw new TerminalPasteError("occupied");
        if (this.editorRecovery.get(ptyId)?.pending && (active || this.readTerminalProgramStatus(tabId)?.state === "working"))
          throw new TerminalPasteError("editor-busy");
        return { screen, scope };
      };
      // Claude 的审批和提问靠粘贴进入文字输入，不能对着选项启动编辑助手。
      const checkEditor = draft && windows && (useEditor || this.editorRecovery.has(ptyId));
      if (!options?.requireEmptyPrompt && isBuiltInAgentProviderId(provider) && (!checkEditor || provider === "claude")) {
        if (this.hasPendingTerminalOutput(tabId) && !await this.waitForPromptOutput(tabId)) throw new TerminalPasteError("occupied");
        checkMenu(undefined, manual);
      }
      // 旧操作可能留下长草稿，下一条即使很短也要复查同一终端。
      if (!reply && checkEditor && isBuiltInAgentProviderId(provider)) {
        const source = options?.geminiExternalEditorShortcut;
        const needShortcut = provider === "gemini" && (!source || source === "auto");
        const capability = await draft(ptyId, { op: "capability", needShortcut });
        check();
        if (!capability.ok && (capability.error !== "unavailable" || this.editorRecovery.has(ptyId))) throw new TerminalPasteError("editor-busy");
        const shortcut = !capability.ok || capability.pasteOnly ? undefined : provider !== "gemini" ? "ctrlG"
          : typeof source === "function" ? await source() : capability.shortcut ?? source;
        // 查询能力和快捷键时可能发生重绘。无助手的粘贴也要等解析完成后再核对空框。
        if (!await this.waitForPromptOutput(tabId)) throw new TerminalPasteError("occupied");
        if (!capability.ok) requirePrompt(provider);
        else {
          // 核对真实输入框，菜单、用户草稿、重绘和缩放期间均不得启动。
          const current = () => checkReady(true);
          current();
          const { screen, scope } = requirePrompt(provider, capability.pasteOnly);
          const legacy = provider === "gemini" && isLegacyGeminiPrompt(screen);
          if (useEditor && !legacy && (shortcut === "ctrlG" || shortcut === "ctrlX") && this.editorRecovery.get(ptyId)?.pasteScope !== scope) {
            try {
              // Grok 仅全屏使用面板。每次按键后等待当前屏幕完成解析。
              const panel = provider === "grok" && screen.bufferType === "alternate" ? () => {
                if (this.hasPendingTerminalOutput(tabId)) return;
                const view = this.readTerminalCursorTextSnapshot(tabId, { physicalLines: true, linesBefore: 160, linesAfter: 160 });
                if (view?.bufferType !== "alternate") throw new TerminalPasteError("terminal-changed");
                return view.lines;
              } : undefined;
              const match = await fillPrompt({ id: ptyId, provider, draft, panel, signal: interruption.signal, check: current,
                hold: () => {
                  // 只实测过 Codex 和 Claude 在助手拒绝后保留原草稿，其他引擎按可能已写入处理。
                  touched ||= provider !== "codex" && provider !== "claude";
                  return this.holdInput(ptyId, options);
                },
                accept: async () => {
                  if (options?.authorized) await this.checkSendAuthorization(options.authorized);
                  current();
                  touched = true;
                },
                write: key => this.hostPty.write(ptyId, key), subscribe: cb => this.hostPty.onData(ptyId, cb) }, planned,
                shortcut === "ctrlX" ? "\x18" : "\x07");
              if (match !== "paste") {
                this.logSendDiagnostic(traceId, "draft=" + (planned === raw ? match : "formatted"));
                return await finish(true);
              }
            } catch (error) {
              const fallback = error instanceof TerminalPasteError && ["editor-timeout", "editor-unavailable", "unsafe"].includes(error.message);
              this.editorRecovery.set(ptyId, { pending: true, pasteScope: fallback ? scope : undefined });
              throw error;
            }
            // 本次启动失败前未发键，只记住粘贴通道，保留旧操作可能留下的空闲限制。
            this.editorRecovery.set(ptyId, { pending: this.editorRecovery.get(ptyId)?.pending ?? false, pasteScope: scope });
            if (!await this.waitForPromptOutput(tabId)) throw new TerminalPasteError("occupied");
            current();
            requirePrompt(provider);
          }
        }
      }
      if (options?.authorized) await this.checkSendAuthorization(options.authorized);
      if (!manual) {
        checkReady();
        if (!options?.requireEmptyPrompt) checkMenu();
      }
      if (options?.requireEmptyPrompt && isBuiltInAgentProviderId(provider)) requirePrompt(provider);
      if (windows && provider === "antigravity" && /[\u{10000}-\u{10ffff}]/u.test(raw))
        throw new TerminalPasteError("agy-paste");
      const codex = this.shouldUseCodexWindowsSubmitStrategy(provider, mode);
      if (codex && text.length > CODEX_WINDOWS_NATIVE_PASTE_CHAR_THRESHOLD) {
        await this.sendCodexWindowsNativePaste(tabId, ptyId, text, adapter, () => {
          checkReady();
          if (options?.requireEmptyPrompt) requirePrompt("codex");
          else checkMenu();
          touched = true;
        }, options?.authorized, traceId);
        return await finish();
      }
      touched = true;
      if (isGrokProvider(provider)) {
        await this.sendGrokAttachments(ptyId, adapter, options?.attachmentPaths, traceId);
        check();
      }
      if (text && !submit) {
        if (isGeminiLikeProvider(provider)) await this.pasteGeminiChunks(ptyId, this.createGeminiPasteChunkPlan(text, options).chunks, adapter, mode);
        else if (this.shouldForceCodexWindowsBracketedPaste(provider, mode, text)) this.hostPty.write(ptyId, buildBracketedPastePayload(text, options));
        else if (text) this.pasteOnce(ptyId, adapter, text);
      } else if (text && isGeminiLikeProvider(provider)) {
        const transport = this.shouldUseGeminiWslEditorStrategy(provider, mode, options?.geminiWslEditorReady, text)
            ? this.getGeminiExternalEditorTransport("wsl", options?.distro) : null;
        if (transport) await this.fillGeminiEditor(transport, tabId, ptyId, text, options, traceId);
        else {
          try { await this.sendGeminiTextAndEnter(ptyId, text, adapter, options, traceId); }
          catch (error) {
            if (provider === "grok" && options?.attachmentPaths?.length && error instanceof TerminalPasteError && error.message === "paste-timeout")
              throw new TerminalPasteError("grok-picture");
            throw error;
          }
        }
      } else if (!reply && this.shouldUseClaudeWindowsSubmitStrategy(provider, mode, text)) {
        await this.sendClaudeWindowsTextAndEnter(ptyId, text, adapter, mode!, traceId);
      } else if (this.shouldUseCodexWindowsQuietSubmitStrategy(provider, mode, text)) {
        await this.sendCodexWindowsTextAndEnter(ptyId, text, adapter, mode!, traceId);
      } else if (codex) {
        shortEcho = await this.sendCodexWindowsFastTextAndEnter(ptyId, text, adapter, mode!, traceId, options?.duringTurn);
      } else if (text) {
        if (adapter?.paste) await this.waitForOutboundPaste(ptyId, adapter, text);
        else this.hostPty.write(ptyId, buildBracketedPastePayload(text, options));
      }
      return await finish();
    } catch (error) {
      if (error instanceof TerminalPasteError) error.unsent = !touched;
      throw error;
    } finally {
      this.sending.delete(ptyId);
      stop?.();
    }
  }

  /** xterm 会把自身同步发出的粘贴也报告为用户输入。 */
  private pasteOnce(ptyId: string, adapter: TerminalAdapterAPI | null, text: string): void {
    this.sending.get(ptyId)?.();
    if (!adapter?.paste) return this.hostPty.write(ptyId, buildBracketedPastePayload(text));
    this.pasting.add(ptyId);
    try { adapter.paste(text); } finally { this.pasting.delete(ptyId); }
  }

  /** 先订阅再粘贴，等粘贴调用正常返回。超时只能结束等待。 */
  private async waitForOutboundPaste(ptyId: string, adapter: TerminalAdapterAPI, text: string): Promise<void> {
    let idle: number | undefined;
    let limit: number | undefined;
    let stop: (() => void) | undefined;
    try {
      const complete = new Promise<void>((resolve, reject) => {
        let tail = "";
        let bracketed = false;
        stop = adapter.onData(chunk => {
          if (!chunk) return;
          window.clearTimeout(idle);
          const data = tail + chunk;
          bracketed ||= data.includes(BRACKETED_PASTE_START);
          tail = data.slice(-6);
          if (data.endsWith(BRACKETED_PASTE_END)) resolve();
          else if (!bracketed) idle = window.setTimeout(resolve, 24);
        });
        limit = window.setTimeout(() => reject(new TerminalPasteError("paste-timeout")), 800);
      });
      this.pasteOnce(ptyId, adapter, text);
      await complete;
    } finally {
      stop?.();
      window.clearTimeout(idle);
      window.clearTimeout(limit);
    }
  }

  /**
   * 助手占用期间引擎收不到按键，先暂存，结束时交还。
   * 回车和 Ctrl+C 不代按：前者可能提交没核对完的正文，后者在 Claude 恢复前会直接结束进程。鼠标位置已过时，一并去掉。
   */
  private holdInput(ptyId: string, options?: TerminalSendOptions): (ready: boolean) => void {
    const held: string[] = [];
    this.heldInput.set(ptyId, held);
    return ready => {
      this.heldInput.delete(ptyId);
      const keys = held.filter(key => key !== "\r" && key !== "\x03" && !key.startsWith("\x1b[<")
        // 引擎没恢复时不知道按键会落到哪里，只交还普通文字。
        && (ready || !/[\x00-\x1f\x7f]/.test(key)))
        // 占用期间终端可能关闭了粘贴标记，多行粘贴要按引擎重新包装，否则换行会被当成回车。
        .map(key => {
          const paste = key.match(/^\x1b\[200~([^]*)\x1b\[201~$/)?.[1] ?? (key.length > 1 && key[0] !== "\x1b" ? key : "");
          return /[\r\n]/.test(paste) ? buildBracketedPastePayload(paste, options) : key;
        }).join("");
      if (keys) this.hostPty.write(ptyId, keys);
    };
  }

  /** 只认已经接通输入和输出的会话；空面板不算绑定。 */
  isPtyBound(tabId: string, ptyId: string): boolean {
    return this.boundPtyByTab[tabId] === ptyId;
  }

  /** 首次连接即补齐之前的输出，已经连接的标签不再订阅或回放。 */
  setPty(tabId: string, ptyId: string): void {
    if (this.isPtyBound(tabId, ptyId)) return;
    this.ensurePersistentContainer(tabId, { skipAutoWireUp: true });
    this.wireUp(tabId, ptyId);
  }

  /**
   * 通知 manager：某个 tab 已经被激活（变为可见）。
   * 最佳实践：在切换标签页时调用，以便在可见时立刻进行一次精确度量与同步。
   */
  onTabActivated(tabId: string): void {
    this.dlog(`tabActivated tab=${tabId}`);
    this.logScrollDiagnostic(`tab.activate tab=${tabId} ${this.formatHostRect(tabId)}`);
    if (this.lastFocusedTabId && this.lastFocusedTabId !== tabId) {
      this.blurTab(this.lastFocusedTabId, "switch");
    }
    this.lastFocusedTabId = tabId;
    // 先确保所有 PTY 均处于 resume 状态：后台标签仍需接收 OSC 事件以触发完成通知；短时间内去重，避免切换/恢复时放大 IPC 压力。
    try {
      const now = Date.now();
      if (now - this.lastResumeAllPtyAt > 1500) {
        this.lastResumeAllPtyAt = now;
        for (const t of Object.keys(this.adapters)) {
          const pid = this.getPtyId(t);
          if (!pid) continue;
          try { this.hostPty.resume?.(pid); this.dlog(`resume pty=${pid} tab=${t}`); } catch {}
        }
      }
    } catch {}
    // 精确度量并立即同步尺寸
    try { this.scheduleResizeSync(tabId, true); } catch {}
    // 切换后主动聚焦并强制刷新；若用户正在页面输入框中编辑，则保留输入框光标。
    const focusedTerminal = this.focusAdapterIfSafe(tabId, "activated");
    // 关键：恢复（或对齐修复）滚动位置，避免隐藏/显示后滚动条指示错误
    try { this.restoreScrollSnapshot(tabId, "activated"); } catch {}
    const pid = this.getPtyId(tabId);
    if (pid) {
      try {
        this.hostPty.resume?.(pid);
        if (focusedTerminal) {
          this.hostPty.write(pid, "\u001b[I");
          this.dlog(`tabActivate.injectFocusGain tab=${tabId} pty=${pid}`);
        }
      } catch (err) {
        this.dlog(`tabActivate.injectFocusGain.error tab=${tabId} pty=${pid} err=${(err as Error)?.message || err}`);
      }
    }
  }

  onTabDeactivated(tabId: string | null | undefined): void {
    if (!tabId) return;
    this.dlog(`tabDeactivated tab=${tabId}`);
    this.logScrollDiagnostic(`tab.deactivate tab=${tabId} ${this.formatHostRect(tabId)}`);
    if (this.lastFocusedTabId === tabId) {
      this.lastFocusedTabId = null;
    }
    // 切换/隐藏前先记录滚动快照，确保回到该 tab 时能恢复滚动条位置
    try { this.saveScrollSnapshot(tabId, "deactivated"); } catch {}
    this.blurTab(tabId, "deactivate");
  }

  /**
   * 将持久容器挂载到可见的 host element 中（通常在 tab 被激活时调用）
   */
  attachToHost(tabId: string, hostEl: HTMLElement): void {
    // PTY 绑定完成会再次调用挂载；保留同一输入节点，避免打断输入法并重复安装观察器。
    if (this.hostElByTab[tabId] === hostEl && this.containers[tabId]?.parentElement === hostEl) return;
    this.dlog(`attachToHost tab=${tabId}`);
    this.logScrollDiagnostic(`attach.start tab=${tabId} ${this.formatHostRect(tabId)}`);
    // 关键修复：重复挂载时需先清理旧的宿主事件，避免全局监听器累积导致内存泄漏。
    const existingCleanup = this.resizeUnsubByTab[tabId];
    if (typeof existingCleanup === 'function') {
      try { existingCleanup(); } catch {}
    }
    this.resizeUnsubByTab[tabId] = null;
    const prevObserver = this.hostResizeObserverByTab[tabId] || null;
    try { if (prevObserver) prevObserver.disconnect(); } catch {}
    this.hostResizeObserverByTab[tabId] = null;

    const persistent = this.ensurePersistentContainer(tabId);
    try {
      while (hostEl.firstChild) hostEl.removeChild(hostEl.firstChild);
      hostEl.appendChild(persistent);
    } catch (err) { console.warn('attachToHost failed', err); }
    // 记录 hostEl，安装事件以感知动画/可见性变化
    this.hostElByTab[tabId] = hostEl;
    this.normalizeTerminalHostLayout(hostEl);
    this.lastHostRectByTab[tabId] = this.readHostRectSnapshot(tabId);
    delete this.windowResizeStableSampleByTab[tabId];
    this.logScrollDiagnostic(`attach.host-set tab=${tabId} ${this.formatHostRect(tabId)}`);
    const removeHostHandlers = this.installHostEventHandlers(tabId, hostEl);

    // 触发一次同步（立即 flush）
    const adapter = this.adapters[tabId];
    if (!adapter) return;
    try { this.scheduleResizeSync(tabId, true); } catch {}
    this.focusAdapterIfSafe(tabId, "attach");

    // Install a ResizeObserver on the host element to reliably detect layout changes
    // (e.g. window restore/maximize or side panel toggles) and trigger terminal resize.
    try {
      // disconnect any existing observer first
      const oldObserver = this.hostResizeObserverByTab[tabId] ?? null;
      try {
        if (oldObserver && typeof (oldObserver as any).disconnect === 'function') {
          (oldObserver as any).disconnect();
        }
      } catch {}
      const ro = new ResizeObserver(() => {
        try {
          const host = this.hostElByTab[tabId];
          if (host) {
            const r = host.getBoundingClientRect();
            const pr = host.parentElement ? host.parentElement.getBoundingClientRect() : null;
            this.dlog(`ro.cb tab=${tabId} host=${Math.round(r.width)}x${Math.round(r.height)} parent=${pr ? `${Math.round(pr.width)}x${Math.round(pr.height)}` : 'n/a'}`);
            this.logScrollDiagnostic(`ro.cb tab=${tabId} host=${Math.round(r.width)}x${Math.round(r.height)} parent=${pr ? `${Math.round(pr.width)}x${Math.round(pr.height)}` : 'n/a'} ${this.formatHostRect(tabId)}`);
            if (this.isWindowResizeSessionActive(tabId)) {
              this.markWindowResizeActivity(tabId, "ro");
            } else {
              const previousRect = this.lastHostRectByTab[tabId];
              const nextRect = this.readHostRectSnapshot(tabId);
              if (!this.isSameHostRectSnapshot(previousRect, nextRect)) {
                this.notifyAdapterLayoutResizeStart(tabId, "ro-layout");
              }
              if (nextRect) this.lastHostRectByTab[tabId] = nextRect;
            }
          }
        } catch {}
        try {
          // defer to next frame to allow layout to settle
          requestAnimationFrame(() => {
            try { this.scheduleResizeSync(tabId, false); } catch {}
          });
        } catch {}
      });
      try { ro.observe(hostEl); this.dlog(`ro.observe host tab=${tabId}`); } catch {}
      // 关键：同时观察父容器（底部输入区高度变化时，父容器会收缩/扩展）
      try { if (hostEl.parentElement) { ro.observe(hostEl.parentElement); this.dlog(`ro.observe parent tab=${tabId}`); } } catch {}
      this.hostResizeObserverByTab[tabId] = ro;
      this.resizeUnsubByTab[tabId] = () => {
        try { ro.disconnect(); } catch {}
        try { removeHostHandlers(); } catch {}
        this.hostResizeObserverByTab[tabId] = null;
      };
      this.logScrollDiagnostic(`attach.ro-ready tab=${tabId} ${this.formatHostRect(tabId)}`);
    } catch (err) {
      // If ResizeObserver is not available or errors, fall back to window resize (already registered)
      this.logScrollDiagnostic(`attach.ro-fallback tab=${tabId} err=${String((err as Error)?.message || err)} ${this.formatHostRect(tabId)}`);
    }
  }

  /**
   * 销毁某个 tab 的持久化资源；如果 alsoClosePty 为 true，则同时请求关闭关联的 PTY
   */
  disposeTab(tabId: string, alsoClosePty = true): void {
    this.submittedPtyByTab.delete(tabId);
    this.codexLimits.delete(tabId);
    const target = this.getPtyId(tabId);
    if (target) this.editorRecovery.delete(target);
    if (this.lastFocusedTabId === tabId) {
      this.lastFocusedTabId = null;
    }
    try { this.blurTab(tabId, "dispose"); } catch {}
    try { this.resizeUnsubByTab[tabId]?.(); } catch {}
    delete this.resizeUnsubByTab[tabId];
    try { this.windowResizeCleanupByTab[tabId]?.(); } catch {}
    delete this.windowResizeCleanupByTab[tabId];
    // 清理定时器与状态
    try { this.clearPendingTimer(tabId); } catch {}
    try { this.clearPendingPtyResizeTimer(tabId, "dispose"); } catch {}
    const paused = this.resizePtyPauseByTab[tabId];
    if (paused) {
      try { this.resumePtyForResizeSettle(tabId, paused.ptyId, "dispose", this.resizeFlushSeqByTab[tabId] || 0, "dispose", true); } catch {}
    }
    delete this.pendingSizeByTab[tabId];
    delete this.pendingPtyResizeSinceByTab[tabId];
    delete this.resizePtyPauseByTab[tabId];
    delete this.lastPtyResizeAtByTab[tabId];
    delete this.windowResizeSessionByTab[tabId];
    delete this.lastSentSizeByTab[tabId];
    delete this.lastHostRectByTab[tabId];
    delete this.isAnimatingByTab[tabId];
    delete this.resizeScheduleSeqByTab[tabId];
    delete this.resizeFlushSeqByTab[tabId];
    delete this.resizePtySeqByTab[tabId];
    delete this.windowResizeStableSampleByTab[tabId];
    try { this.adapterResizeReadyUnsubByTab[tabId]?.(); } catch {}
    delete this.adapterResizeReadyUnsubByTab[tabId];
    delete this.hostElByTab[tabId];
    try { this.unsubByTab[tabId]?.(); } catch {}
    delete this.unsubByTab[tabId];
    try { this.inputUnsubByTab[tabId]?.(); } catch {}
    delete this.inputUnsubByTab[tabId];

    const adapter = this.adapters[tabId];
    try { adapter?.dispose(); } catch {}
    delete this.adapters[tabId];

    const container = this.containers[tabId];
    try { if (container && container.parentNode) container.parentNode.removeChild(container); } catch {}
    delete this.containers[tabId];
    delete this.scrollSnapshotByTab[tabId];
    delete this.boundPtyByTab[tabId];
    delete this.codexStateByTab[tabId];

    if (alsoClosePty) {
      const pid = this.getPtyId(tabId);
      if (pid) {
        try { this.hostPty.close(pid); } catch {}
      }
    }
  }

  scrollToTop(tabId: string): void {
    const adapter = this.adapters[tabId];
    if (adapter) {
      try { adapter.scrollToTop(); } catch {}
    }
  }

  /** 从输入区跳到当前标签的最新消息，不向程序写入按键。 */
  viewLatestMessage(tabId: string) {
    this.scrollToBottom(tabId);
    this.adapters[tabId]?.focus?.();
  }

  /**
   * 将指定终端滚动到底部；导航场景可持续跟随异步输出与尺寸重排直到稳定。
   * @param tabId 标签页标识
   * @param options 底部跟随选项
   */
  scrollToBottom(tabId: string, options?: TerminalScrollToBottomOptions): void {
    let adapter = this.adapters[tabId];
    if (!adapter && options?.followOutput) {
      try {
        this.ensurePersistentContainer(tabId);
        adapter = this.adapters[tabId];
      } catch {}
    }
    if (adapter) {
      try { adapter.scrollToBottom(options); } catch {}
    }
  }

  /**
   * 清理所有 tab 的资源
   */
  disposeAll(alsoClosePty = true): void {
    for (const tabId of Object.keys({ ...this.adapters })) {
      try { this.disposeTab(tabId, alsoClosePty); } catch {}
    }
  }
}
