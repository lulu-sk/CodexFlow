// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)
import { terminalViews } from "@/features/capture/terminal";

import { showNotice } from "@/lib/message-dialog";
import { Terminal, type IBuffer, type IBufferCell, type ILinkProvider, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { CodexReplayModes, TERM_WRITE_MAX_PENDING_CHARS } from "../../../electron/codex/terminalReplay";
import i18n from "@/i18n/setup";
import { copyTextCrossPlatform, readClipboardFiles, readTextCrossPlatform, snapshotClipboardFiles } from "@/lib/clipboard";
import { bashSingleQuote, cmdArgToken, powerShellArgToken, powerShellSingleQuote, type TerminalMode } from "@/lib/shell";
import { toWSLForInsert } from "@/lib/wsl";
import { isCodexOwnedTranscriptScreen } from "@/lib/codex-tui-screen";
import { isBuiltInAgentProviderId, type BuiltInAgentProviderId } from "@/lib/providers/ids";
import { compactScrollback } from "./terminal-scrollback";
import { parseTerminalProgramStatus, PROGRAM_STATUS_CAPABILITY_REPLY, type TerminalProgramStatus } from "@/lib/terminal-program-status";
import {
  DEFAULT_TERMINAL_FONT_FAMILY,
  getTerminalTheme,
  normalizeTerminalAppearance,
  type TerminalAppearance,
} from "@/lib/terminal-appearance";

export type TerminalScrollToBottomOptions = {
  /** 跨异步输出与尺寸重排持续保持底部，仅在用户主动滚动或终端释放时取消。 */
  followOutput?: boolean;
  /** 诊断来源，仅在终端调试日志中使用。 */
  source?: string;
};

export type TerminalAdapterAPI = {
  /** 读取程序上报的主任务状态，避免依赖终端画面或停止钩子推测。 */
  readProgramStatus?: () => TerminalProgramStatus | null;
  mount: (el: HTMLElement) => { cols: number; rows: number };
  write: (data: string, snapshot?: boolean) => void;
  // 通过 xterm 的粘贴接口注入文本；在启用 Bracketed Paste 模式的应用中可避免逐字清洗
  // 若环境不支持 paste，则回退为 write
  paste: (data: string) => void;
  /** 根据实际鼠标报告模式构造终端内的原生右键粘贴事件，不操作系统鼠标。 */
  readNativePasteSequence?: () => string | null;
  /** 第二个回调参数标明是否来自用户，终端自动应答为 false。 */
  onData: (cb: (data: string, user: boolean) => void, userOnly?: boolean) => () => void;
  resize: () => { cols: number; rows: number };
  /** 只测量当前 DOM 可容纳的终端行列，不改变 xterm 当前行列。 */
  measureResize?: () => { cols: number; rows: number };
  /** 按 Manager 已提交给 PTY 的行列更新本地 xterm，保证输出解析尺寸一致。 */
  resizeTo?: (size: { cols: number; rows: number }, source?: string) => { cols: number; rows: number };
  /** 判断是否仍有 PTY 输出等待写入 xterm。 */
  hasPendingWriteWork?: () => boolean;
  /** 在待写输出全部解析后通知发送方，超时或销毁返回失败。 */
  waitForWriteDrain?: (timeoutMs: number) => Promise<boolean>;
  /** 读取已解析的输出或尺寸变化版本，不读取缓冲区内容。 */
  getScreenRevision?: () => number;
  /** 中文说明：读取当前滚动快照（用于标签切换/隐藏恢复滚动条位置）。 */
  getScrollSnapshot: () => TerminalScrollSnapshot | null;
  /** 中文说明：同步滚动条指示与缓冲区视图；传空则以当前视图执行一次“对齐修复”（不强制滚动内容）。 */
  restoreScrollSnapshot: (snapshot?: TerminalScrollSnapshot | null) => void;
  /** 中文说明：读取光标附近的逻辑文本快照，用于发送后判断输入区是否已真正接住粘贴内容。 */
  readCursorTextSnapshot?: (options?: TerminalCursorTextSnapshotOptions) => TerminalCursorTextSnapshot | null;
  /** 中文说明：通知适配器真实 PTY resize 已排队，resize 锚点需等到 PTY resize 下发或取消后再释放。 */
  notifyPtyResizePending?: (size: { cols: number; rows: number }, source: string) => void;
  /** 中文说明：通知适配器真实 PTY resize 已下发或取消，用于关闭 pending 窗口并重新启动释放检查。 */
  notifyPtyResizeComplete?: (size: { cols: number; rows: number }, source: string, result: "sent" | "skipped" | "failed") => void;
  /** 中文说明：通知适配器宿主布局 resize 已开始，提前保存底部跟随意图，避免浏览器 viewport clamp 污染锚点。 */
  notifyLayoutResizeStart?: (source: string) => void;
  /** 订阅因 pending reset 输出而延后的 resize 重试信号。 */
  onDeferredResizeReady?: (cb: () => void) => () => void;
  focus?: () => void;
  blur?: () => void;
  setAppearance: (appearance: Partial<TerminalAppearance>) => void;
  /** 设置当前 PTY 版本报告的 Codex 首尾跳转能力。 */
  setCodexTranscriptJump?: (supported: boolean | undefined) => void;
  scrollToTop: () => void;
  /** 滚动到底部；可选择跨异步输出与尺寸重排持续跟随，直到用户主动滚动。 */
  scrollToBottom: (options?: TerminalScrollToBottomOptions) => void;
  dispose: () => void;
};

export type TerminalScrollSnapshot = {
  viewportY: number;
  baseY: number;
  isAtBottom: boolean;
};

type TerminalDomScrollState = {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  maxScrollTop: number;
};

type TerminalBufferDebugState = {
  type: string;
  length: number;
  cursorY: number;
};

type ViewportReadAnchor = {
  marker?: IMarker;
  viewportY: number;
  baseY: number;
  cols: number;
  rows: number;
  distanceFromBottom: number;
  ratio: number;
  isAtBottom: boolean;
  createdAt: number;
  source: string;
};

type ViewportResizeMode = "follow-bottom" | "read-anchor";

type ViewportResizeTransaction = {
  id: number;
  mode: ViewportResizeMode;
  anchor: ViewportReadAnchor;
  startedAt: number;
  lastActivityAt: number;
  observedBaseY: number;
  observedBaseYChangedAt: number;
  terminalResetObservedAt: number | null;
  outputAfterResetObservedAt: number | null;
  singleScreenRefreshAt: number | null;
  ptyResizePending: boolean;
  ptyResizePendingAt: number | null;
  ptyResizeCompletedAt: number | null;
  ptyResizeCompletedResult: "sent" | "skipped" | "failed" | null;
  outputObserved: boolean;
  restoreCount: number;
  releaseTimer: number | null;
};

type ViewportBottomFollowRequest = {
  source: string;
  startedAt: number;
  lastActivityAt: number;
  outputObserved: boolean;
  stableChecks: number;
  armed: boolean;
};

export type TerminalCursorTextSnapshotOptions = {
  /** 全宽分隔线会被 ConPTY 标记为折行，识别输入框时按屏幕行读取。 */
  physicalLines?: boolean;
  linesBefore?: number;
  linesAfter?: number;
  maxChars?: number;
};

export type TerminalCursorTextSnapshot = {
  cursorX?: number;
  cursorTailDim?: boolean;
  cursorTailGray?: boolean;
  bufferType: string;
  cursorAbsY: number;
  startAbsY: number;
  endAbsY: number;
  lines: string[];
  text: string;
};

export type TerminalAdapterOptions = {
  appearance?: Partial<TerminalAppearance>;
  /** 按键触发时读取所属标签页的引擎，避免兼容逻辑影响其他终端。 */
  getProviderId?: () => string;
  getTerminalMode?: () => TerminalMode | undefined;
};

// 不同适配器也使用不同版本，标签重绑终端后会重新读屏。
let nextScreenRevision = 0;

/** 使用 xterm 自己的坐标换算，避免字体、缩放和滚动造成偏移。 */
function readTerminalMouseCell(term: Terminal, event: MouseEvent): [number, number] | undefined {
  const core = (term as any)._core;
  const screen = core?.screenElement as HTMLElement | undefined;
  if (!screen || !(event.target instanceof Node) || !screen.contains(event.target)) return undefined;
  return core._mouseService?.getCoords(event, screen, term.cols, term.rows);
}

/** 复用 xterm 对可见网址和 OSC 8 超链接的识别，按右键所在的单元格取目标地址。 */
function readTerminalContextLink(term: Terminal | null, event: MouseEvent): string {
  if (!term || event.button !== 2) return "";
  const coords = readTerminalMouseCell(term, event);
  if (!coords) return "";
  const [column, row] = coords;
  const line = row + term.buffer.active.viewportY;
  const cell = line * term.cols + column;
  const providers: ILinkProvider[] = (term as any)._core?._linkProviderService?.linkProviders ?? [];
  const matches: string[] = [];
  for (const provider of providers) {
    provider.provideLinks(line, (links) => {
      const hit = links?.find(({ range }) =>
        range.start.y * term.cols + range.start.x <= cell && cell <= range.end.y * term.cols + range.end.x);
      if (hit) matches.push(hit.text);
    });
    if (matches.length) return matches[0];
  }
  return "";
}

type NativeMouseSelection = {
  provider: BuiltInAgentProviderId;
  bufferType: IBuffer["type"];
  viewportY: number;
  cols: number;
  rows: number;
  start: number;
  end: number;
  stylesBefore: Int32Array;
};

/** 引擎可用反色或任意主题底色绘制选区，默认底色不算高亮。 */
function nativeSelectionStyle(cell: IBufferCell): number {
  if (cell.isInverse()) return -1;
  return cell.isBgDefault() ? 0 : cell.getBgColorMode() | cell.getBgColor();
}

/** 记下引擎接管左键前已有的高亮，避免把菜单焦点或其它样式当成拖选。 */
function beginNativeMouseSelection(term: Terminal, event: MouseEvent, provider: NativeMouseSelection["provider"], previous: NativeMouseSelection | null): NativeMouseSelection | null {
  const coords = readTerminalMouseCell(term, event);
  if (!coords) return null;
  const buffer = term.buffer.active;
  const { viewportY, type } = buffer;
  const { cols, rows } = term;
  const stylesBefore = new Int32Array(cols * rows);
  const prior = previous?.provider === provider && readNativeMouseSelection(term, previous) ? previous : null;
  const priorFirst = prior ? Math.min(prior.start, prior.end) : -1;
  const priorLast = prior ? Math.max(prior.start, prior.end) : -1;
  const cell = buffer.getNullCell();
  for (let y = 0; y < rows; y++) {
    const line = buffer.getLine(viewportY + y);
    if (!line) continue;
    for (let x = 0; x < cols; x++) {
      const index = y * cols + x;
      // 重选同一段时，旧高亮可能还没擦除，沿用上次拖选前的底色。
      if (prior && index >= priorFirst && index <= priorLast) stylesBefore[index] = prior.stylesBefore[index];
      else if (line.getCell(x, cell)) stylesBefore[index] = nativeSelectionStyle(cell);
    }
  }
  const start = (coords[1] - 1) * cols + coords[0] - 1;
  return { provider, bufferType: type, viewportY, cols, rows, start, end: start, stylesBefore };
}

/** 读取引擎在本次拖动范围内绘制的选区，跳过没有出现新高亮的手势。 */
function readNativeMouseSelection(term: Terminal, selection: NativeMouseSelection): string {
  if (selection.start === selection.end || term.modes.mouseTrackingMode === "none") return "";
  const buffer = term.buffer.active;
  const { viewportY, cols, rows } = selection;
  if (buffer.type !== selection.bufferType || buffer.viewportY !== viewportY || term.cols !== cols || term.rows !== rows) return "";
  const first = Math.min(selection.start, selection.end);
  const last = Math.max(selection.start, selection.end);
  const cell = buffer.getNullCell();
  let text = "";
  for (let y = Math.floor(first / cols); y <= Math.floor(last / cols); y++) {
    const line = buffer.getLine(viewportY + y);
    if (!line) continue;
    let start = -1;
    let end = -1;
    for (let x = Math.max(0, first - y * cols); x <= Math.min(cols - 1, last - y * cols); x++) {
      if (!line.getCell(x, cell)) continue;
      const style = nativeSelectionStyle(cell);
      if (!style || style === selection.stylesBefore[y * cols + x]) continue;
      // 拖选起点落在汉字等双宽字符的后半格时，从字符首格取字。
      if (start < 0) start = cell.getWidth() === 0 ? Math.max(0, x - 1) : x;
      end = x + Math.max(1, cell.getWidth());
    }
    if (start < 0) continue;
    if (text && !line.isWrapped) text += "\n";
    // Claude 跨行高亮会用空格填满整行，保留下一行的缩进和软换行处的空格。
    const segment = line.translateToString(true, start, Math.min(end, cols));
    text += end >= cols && y < Math.floor(last / cols) && !buffer.getLine(viewportY + y + 1)?.isWrapped
      ? segment.trimEnd() : segment;
  }
  return text;
}

export function createTerminalAdapter(options?: TerminalAdapterOptions): TerminalAdapterAPI {
  let screenRevision = ++nextScreenRevision;
  /** xterm 完成解析或调整尺寸后，使旧的屏幕检查失效。 */
  const markScreenChanged = () => { screenRevision = ++nextScreenRevision; };
  let programStatus: TerminalProgramStatus | null = null;
  // 调试辅助：统一配置（preload 注入只读缓存）
  const dbgEnabled = () => { try { return !!(globalThis as any).__cf_term_debug__; } catch { return false; } };
  const dlog = (msg: string) => { if (dbgEnabled()) { try { (window as any).host?.utils?.perfLog?.(msg); } catch {} } };
  // “整行钉死”从统一配置读取
  const pinDisabled = () => { try { return !!(globalThis as any).__cf_disable_pin__; } catch { return false; } };
  const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
  // 说明：部分插件（例如 uTools）会在鼠标侧键上模拟 Ctrl+C，这里以时间窗口识别并阻断“伪 Ctrl+C”
  const AUX_MOUSE_CTRL_TIMEOUT_MS = 600;
  // 研究与工程取舍：
  // - 键击动力学的普通字母对“飞行时间”常见在 80–200ms；但“修饰键+字母”的最短间隔可显著更短。
  // - 为避免误杀真实 Ctrl+C，这里将“可疑 Ctrl→C 间隔”收紧为 30ms，仅倾向命中脚本/模拟注入；
  //   若需要在特定环境进一步调优，可通过 globalThis.__cf_synth_ctrl_c_threshold_ms 覆盖。
  const SYNTH_CTRL_C_THRESHOLD_MS = (() => {
    try {
      const v = Number((globalThis as any).__cf_synth_ctrl_c_threshold_ms);
      return isFinite(v) && v > 0 ? v : 30;
    } catch {
      return 30;
    }
  })();
  const SYNTH_CTRL_C_STALE_MS = 1500;

  let term: Terminal | null = null;
  let fitAddon: FitAddon | null = null;
  let container: HTMLElement | null = null;
  let dprMedia: MediaQueryList | null = null;
  let removeDprListener: (() => void) | null = null;
  let removeKeydownCopyListener: (() => void) | null = null;
  let removeDocKeydownCopyListener: (() => void) | null = null;
  let removeCopyEventListener: (() => void) | null = null;
  let removePasteEventListener: (() => void) | null = null;
  let removeContextMenuListener: (() => void) | null = null;
  let removeWheelListener: (() => void) | null = null;
  let removeCtxMenuOverlay: (() => void) | null = null;
  let removeAppLevelListeners: (() => void) | null = null; // 全局监听清理（用于关闭终端右键菜单）
  let removeAuxMouseListener: (() => void) | null = null;
  let removeTermFocusListener: (() => void) | null = null;
  let removeTermBlurListener: (() => void) | null = null;
  let removeScrollListener: (() => void) | null = null;
  let removeViewportScrollDebugListener: (() => void) | null = null;
  // 防重与抑制：用于避免 Ctrl+V 同时触发 keydown + paste 导致的重复粘贴
  let lastManualPasteAt = -Infinity; // 上次手动触发粘贴时间戳（ms）
  let suppressNativePasteUntil = 0; // 在该时间点之前忽略原生 paste 事件（ms）
  let lastAuxMouseDownAt = 0; // 最近一次检测到鼠标侧键按下（ms）
  let lastCtrlKeydownAt = 0; // 最近一次 Ctrl 键按下（ms）
  let lastViewportScrollLogAt = 0;
  let lastViewportScrollTop: number | null = null;
  let lastViewportScrollMaxTop: number | null = null;
  let lastViewportUserScrollLogAt = 0;
  let lastBufferScrollLogAt = 0;
  let lastBufferViewportY: number | null = null;
  let lastViewportBottomSnapshot: TerminalScrollSnapshot | null = null;
  let lastViewportBottomDom: TerminalDomScrollState | null = null;
  let lastViewportBottomObservedAt = 0;
  let viewportPointerDragActive = false;
  let viewportPointerDragScrolled = false;
  let viewportPointerDragUntil = 0;
  // 低版本 Windows（ConPTY < 21376）降级重排开关与状态
  let legacyWinNeedsReflowHack = false;
  let legacyWinBuild = 0;
  let legacyLastCols = 0;
  let appearance: TerminalAppearance = normalizeTerminalAppearance(options?.appearance);
  let lastScrollSnapshot: TerminalScrollSnapshot | null = null;
  const VIEWPORT_SCROLL_INTENT_WINDOW_MS = 700;
  const VIEWPORT_SCROLLBAR_DRAG_INTENT_WINDOW_MS = 1800;
  const VIEWPORT_POINTER_DRAG_MAX_MS = 8000;
  const VIEWPORT_RECONCILE_FRAMES = 4;
  const VIEWPORT_ROW_TOLERANCE = 1;
  const VIEWPORT_BOTTOM_STRICT_TOLERANCE = 0;
  const VIEWPORT_ANCHOR_RESTORE_FRAMES = 12;
  const VIEWPORT_ANCHOR_TTL_MS = 1800;
  const VIEWPORT_RESIZE_ANCHOR_IDLE_MS = 360;
  const VIEWPORT_RESIZE_FOLLOW_BOTTOM_MIN_HOLD_MS = 900;
  const VIEWPORT_RESIZE_ANCHOR_TTL_MS = 5200;
  const VIEWPORT_RESIZE_RESET_SETTLE_MS = VIEWPORT_RESIZE_ANCHOR_IDLE_MS;
  const VIEWPORT_RESIZE_RESET_SYNC_SETTLE_MS = 32;
  const VIEWPORT_RESIZE_RESET_REFRESH_INTERVAL_MS = 120;
  const VIEWPORT_RESIZE_SKIPPED_COMPLETE_PAINT_SETTLE_MS = 180;
  const VIEWPORT_RESIZE_PENDING_RESET_MAX_DEFER_MS = 240;
  const VIEWPORT_RESIZE_BOTTOM_INTENT_GRACE_MS = 1600;
  const VIEWPORT_RESIZE_LAYOUT_CLAMP_TOLERANCE_ROWS = 2;
  const VIEWPORT_DOM_BOTTOM_TOLERANCE_PX = 2;
  const VIEWPORT_BOTTOM_FOLLOW_QUIET_MS = 900;
  const VIEWPORT_BOTTOM_FOLLOW_STABLE_CHECKS = 3;
  let userViewportScrollUntil = 0;
  let viewportReconcileRaf: number | null = null;
  let viewportReconcilePendingFrames = 0;
  let programmaticViewportScrollAllowance = 0;
  let programmaticViewportScrollAllowanceUntil = 0;
  let viewportReadAnchor: ViewportReadAnchor | null = null;
  let viewportResizeTransaction: ViewportResizeTransaction | null = null;
  let viewportResizeTransactionSeq = 0;
  let viewportBottomFollowRequest: ViewportBottomFollowRequest | null = null;
  let viewportBottomFollowTimer: number | null = null;
  let deferredResizeStartedAt: number | null = null;
  let deferredResizeNotifyRaf: number | null = null;
  const deferredResizeListeners = new Set<() => void>();

  // 输出写入合并：避免在高频输出/多终端并发时把大量小片段直接灌入 xterm，导致写入队列膨胀与 UI 假死。
  const TERM_WRITE_MAX_CHARS_PER_FLUSH = 120_000;
  const TERM_WRITE_IMMEDIATE_CHARS = 256;
  let pendingWriteChunks: string[] = [];
  let pendingWriteChars = 0;
  let pendingWriteDroppedChars = 0;
  let replayAtHead = false;
  let handoffModes: CodexReplayModes | undefined;
  let pendingWriteScheduled: number | null = null;
  let pendingWriteTimer: number | undefined;
  let pendingWriteFlushSeq = 0;
  let pendingWriteDoneSeq = 0;
  let termWriteInFlight = 0;
  const drainListeners = new Set<(ok: boolean) => void>();
  let lastTermWriteDoneAt = 0;

  /**
   * 格式化当前 xterm 写入队列状态，用于排查 resize 与输出分帧是否交错。
   */
  function formatPendingWriteState(): string {
    const writeDoneAgo = lastTermWriteDoneAt > 0 ? Math.round(nowMs() - lastTermWriteDoneAt) : "n/a";
    return `writePending=${Math.max(0, Math.round(pendingWriteChars))} writeChunks=${pendingWriteChunks.length} writeScheduled=${pendingWriteScheduled !== null ? "1" : "0"} writeInFlight=${termWriteInFlight} writeFlushSeq=${pendingWriteFlushSeq} writeDoneSeq=${pendingWriteDoneSeq} writeDoneAgo=${writeDoneAgo}`;
  }

  /**
   * 格式化 resize 重绘事务状态，用于串联 resize、PTY 输出与释放时机。
   * @param tx resize 重绘事务
   */
  function formatViewportResizeTransaction(tx: ViewportResizeTransaction | null | undefined): string {
    if (!tx) return `tx=n/a ${formatPendingWriteState()}`;
    const now = nowMs();
    const resetAgo = tx.terminalResetObservedAt === null ? "n/a" : Math.round(now - tx.terminalResetObservedAt);
    const resetOutAgo = tx.outputAfterResetObservedAt === null ? "n/a" : Math.round(now - tx.outputAfterResetObservedAt);
    const ptyPendingAgo = tx.ptyResizePendingAt === null ? "n/a" : Math.round(now - tx.ptyResizePendingAt);
    const ptyDoneAgo = tx.ptyResizeCompletedAt === null ? "n/a" : Math.round(now - tx.ptyResizeCompletedAt);
    return `tx=${tx.id} mode=${tx.mode} age=${Math.round(now - tx.startedAt)} idle=${Math.round(now - tx.lastActivityAt)} resetAgo=${resetAgo} resetOutAgo=${resetOutAgo} ptyPending=${tx.ptyResizePending ? "1" : "0"} ptyPendingAgo=${ptyPendingAgo} ptyDoneAgo=${ptyDoneAgo} ptyResult=${tx.ptyResizeCompletedResult ?? "n/a"} out=${tx.outputObserved ? "1" : "0"} restores=${tx.restoreCount} obsBase=${Math.round(tx.observedBaseY)} obsIdle=${Math.round(now - tx.observedBaseYChangedAt)} ${formatPendingWriteState()}`;
  }

  /**
   * 读取 xterm active buffer 的诊断字段。
   */
  function readBufferDebugState(): TerminalBufferDebugState | null {
    if (!term) return null;
    try {
      const buf: any = (term as any)?.buffer?.active;
      if (!buf) return null;
      return {
        type: String(buf.type || ""),
        length: Number(buf.length || 0),
        cursorY: Number(buf.cursorY || 0),
      };
    } catch {
      return null;
    }
  }

  /**
   * 判断 CSI 参数列表是否包含指定数字参数。
   * @param params CSI 参数文本
   * @param target 目标数字参数
   */
  function csiParamsContain(params: string, target: number): boolean {
    const normalized = String(params || "").replace(/[?<=>]/g, "");
    return normalized.split(/[;:]/).some((part) => Number(part || 0) === target);
  }

  /**
   * 概括终端输出中的关键控制序列，不记录原始内容，避免日志泄露命令输出。
   * @param payload 即将写入 xterm 的 PTY 输出
   */
  function summarizeTerminalControlSequences(payload: string): string {
    const text = String(payload || "");
    let clearScrollback = 0;
    let clearScreen = 0;
    let cursorHome = 0;
    let altEnter = 0;
    let altExit = 0;
    let fullReset = 0;
    text.replace(/(?:\x1b\[|\u009b)([0-?]*)([ -/]*)([@-~])/g, (_match, params: string, _intermediate: string, final: string) => {
      if (final === "J") {
        if (csiParamsContain(params, 3)) clearScrollback += 1;
        if (csiParamsContain(params, 2)) clearScreen += 1;
      } else if (final === "H" || final === "f") {
        cursorHome += 1;
      } else if (final === "h" && /\?104[79]/.test(params)) {
        altEnter += 1;
      } else if (final === "l" && /\?104[79]/.test(params)) {
        altExit += 1;
      }
      return "";
    });
    fullReset = (text.match(/\x1bc/g) || []).length;
    return `len=${text.length} clearScrollback=${clearScrollback} clearScreen=${clearScreen} cursorHome=${cursorHome} altEnter=${altEnter} altExit=${altExit} fullReset=${fullReset}`;
  }

  /**
   * 判断输出是否包含会语义性清空历史缓冲区的控制序列。
   * @param payload 即将写入 xterm 的 PTY 输出
   */
  function hasTerminalHistoryResetSequence(payload: string): boolean {
    const text = String(payload || "");
    if (text.includes("\x1bc")) return true;
    let found = false;
    text.replace(/(?:\x1b\[|\u009b)([0-?]*)([ -/]*)([@-~])/g, (_match, params: string, _intermediate: string, final: string) => {
      if (final === "J" && csiParamsContain(params, 3)) found = true;
      return "";
    });
    return found;
  }

  /** 撤销已排队的写入，绘制帧和兜底定时器只会有一个生效。 */
  function cancelScheduledWrite(): void {
    if (pendingWriteScheduled !== null) window.cancelAnimationFrame(pendingWriteScheduled);
    window.clearTimeout(pendingWriteTimer);
    pendingWriteScheduled = null;
  }

  /**
   * 中文说明：将待写入数据分帧写入 xterm，避免一次性写入过大导致长帧/白屏。
   */
  const flushPendingWrites = () => {
    cancelScheduledWrite();
    if (!term) return;
    if (pendingWriteChars <= 0 || pendingWriteChunks.length === 0) return;
    // 等待上一批由 xterm 完成解析和绘制，避免外层分帧后又在 xterm 内部形成无界积压。
    if (termWriteInFlight > 0) return;
    const pendingBeforeFlush = pendingWriteChars;
    const chunksBeforeFlush = pendingWriteChunks.length;
    touchViewportResizeTransaction("write.before", true);
    captureViewportReadAnchor("write.before");
    const limit = TERM_WRITE_MAX_CHARS_PER_FLUSH;
    let remaining = limit;
    let wroteLive = false;
    const out: string[] = [];
    while (pendingWriteChunks.length > 0 && remaining > 0) {
      // 快照写完后，每帧只在第一段实时输出前补一次被裁掉的开关。
      if (!replayAtHead && handoffModes && !wroteLive) {
        const prefix = handoffModes.livePrefix();
        if (prefix.length >= remaining) break;
        out.push(prefix);
        remaining -= prefix.length;
        wroteLive = true;
      }
      const chunk = pendingWriteChunks[0] || "";
      if (!chunk) { pendingWriteChunks.shift(); continue; }
      if (chunk.length <= remaining) {
        out.push(chunk);
        pendingWriteChunks.shift();
        replayAtHead = false;
        pendingWriteChars -= chunk.length;
        remaining -= chunk.length;
        continue;
      }
      out.push(chunk.slice(0, remaining));
      pendingWriteChunks[0] = chunk.slice(remaining);
      pendingWriteChars -= remaining;
      remaining = 0;
      break;
    }
    const dropped = pendingWriteDroppedChars;
    pendingWriteDroppedChars = 0;
    if (dropped > 0) {
      try { dlog(`[adapter] write.drop chars=${dropped}`); } catch {}
    }
    const payload = out.join("");
    // 积压未清空时，下一帧前仍可能裁剪。只带上帧尾的半条指令，避免重复补偿。
    if (wroteLive) handoffModes = pendingWriteChars > 0 ? new CodexReplayModes(payload) : undefined;
    if (!pendingWriteFlushSeq && options?.getProviderId?.() === "codex") {
      // xterm 5.5 缩小时会跳过空的备用屏，首次写入前仅校正过大的空缓冲，不动已有行。
      try {
        const lines = (term as any)._core?.buffers?.alt?.lines;
        if (lines?.length === 0 && lines.maxLength > term.rows) lines.maxLength = term.rows;
      } catch {}
    }
    const tx = viewportResizeTransaction;
    const controlSummary = tx && dbgEnabled() ? summarizeTerminalControlSequences(payload) : "";
    const flushSeq = ++pendingWriteFlushSeq;
    if (tx && dbgEnabled()) {
      logScrollDiagnostic(`write.flush.start seq=${flushSeq} payload=${payload.length} pendingBefore=${pendingBeforeFlush} chunksBefore=${chunksBeforeFlush} remaining=${pendingWriteChars} ${formatViewportResizeTransaction(tx)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    }
    const hasHistoryReset = tx ? hasTerminalHistoryResetSequence(payload) : false;
    if (tx && hasHistoryReset) {
      tx.terminalResetObservedAt = nowMs();
      tx.outputAfterResetObservedAt = null;
    } else if (tx && tx.terminalResetObservedAt !== null) {
      tx.outputAfterResetObservedAt = nowMs();
    }
    if (tx && /clearScrollback=[1-9]|clearScreen=[1-9]|cursorHome=[1-9]|altEnter=[1-9]|altExit=[1-9]|fullReset=[1-9]/.test(controlSummary)) {
      logScrollDiagnostic(`write.control source=resize-transaction seq=${flushSeq} ${controlSummary} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    }
    try {
      termWriteInFlight += 1;
      term.write(payload, () => {
        termWriteInFlight = Math.max(0, termWriteInFlight - 1);
        pendingWriteDoneSeq += 1;
        lastTermWriteDoneAt = nowMs();
        touchViewportBottomFollow("write.done", true);
        if (tx && dbgEnabled()) {
          logScrollDiagnostic(`write.done seq=${flushSeq} doneSeq=${pendingWriteDoneSeq} txCurrent=${viewportResizeTransaction === tx ? "1" : "0"} ${formatViewportResizeTransaction(tx)} current=${formatViewportResizeTransaction(viewportResizeTransaction)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
        }
        try { scheduleViewportReconcile("write.done"); } catch {}
        if (deferredResizeStartedAt !== null) scheduleDeferredResizeReady("write.done");
        schedulePendingWrites();
        if (drainListeners.size && !hasPendingTerminalWriteWork())
          for (const done of drainListeners) done(true);
      });
    } catch {
      termWriteInFlight = Math.max(0, termWriteInFlight - 1);
      try { term.write(payload); } catch {}
      schedulePendingWrites();
    }
    scheduleViewportReconcile("write.after");
  };

  /** 短提示、协议询问和滚动反馈不等绘制帧，积压时仍合并输出。 */
  function schedulePendingWrites(scrollUpdate = false): void {
    if (!pendingWriteChars) {
      handoffModes = undefined;
      return;
    }
    if (termWriteInFlight > 0 || pendingWriteScheduled !== null) return;
    if (drainListeners.size || pendingWriteChars <= TERM_WRITE_IMMEDIATE_CHARS || scrollUpdate) {
      flushPendingWrites();
      return;
    }
    try {
      pendingWriteScheduled = window.requestAnimationFrame(flushPendingWrites);
      // 窗口不可见时几乎不画帧，到时直接写入。否则发送会读到旧画面，引擎启动时的询问也得不到及时应答。
      pendingWriteTimer = window.setTimeout(flushPendingWrites, 100);
    } catch {}
  }

  /**
   * 中文说明：追加输出到待写入队列，并触发一次分帧 flush。
   * @param data - PTY 输出片段
   */
  const enqueueWrite = (data: string, snapshot?: boolean) => {
    if (!term) return;
    let s = String(data || "");
    if (!s) return;
    touchViewportBottomFollow("write.enqueue", true);
    const tx = viewportResizeTransaction;
    touchViewportResizeTransaction("write.enqueue", true);
    captureViewportReadAnchor("write.enqueue");
    // 兼容未标记的旧快照，实时单包上限为 28 万，不会超过写入上限。
    const isSnapshot = snapshot ?? (!pendingWriteFlushSeq && s.length > TERM_WRITE_MAX_PENDING_CHARS);
    if (isSnapshot && !pendingWriteChars && options?.getProviderId?.() === "codex") {
      if (s.length > TERM_WRITE_MAX_PENDING_CHARS) {
        const before = s.length;
        s = new CodexReplayModes().trim(s);
        pendingWriteDroppedChars += Math.max(0, before - s.length);
      }
      replayAtHead = true;
      handoffModes = new CodexReplayModes(s);
    }
    pendingWriteChunks.push(s);
    pendingWriteChars += s.length;
    if (tx && dbgEnabled()) {
      logScrollDiagnostic(`write.enqueue len=${s.length} ${formatViewportResizeTransaction(tx)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    }
    // 实时输出仍只保留尾部，不截断 xterm 正在分帧解析的快照。
    if (pendingWriteChars > TERM_WRITE_MAX_PENDING_CHARS) {
      const index = replayAtHead ? 1 : 0;
      let overflow = pendingWriteChars - TERM_WRITE_MAX_PENDING_CHARS - (replayAtHead ? pendingWriteChunks[0].length : 0);
      while (overflow > 0 && pendingWriteChunks.length > index) {
        const first = pendingWriteChunks[index];
        const count = Math.min(first.length, overflow);
        handoffModes?.discard(first.slice(0, count));
        if (count === first.length) pendingWriteChunks.splice(index, 1);
        else pendingWriteChunks[index] = first.slice(count);
        pendingWriteChars -= count;
        pendingWriteDroppedChars += count;
        overflow -= count;
        // 跨裁剪点的指令整条按已裁处理，尾部可能还跨多个实时块。
        if (!overflow && handoffModes) overflow = handoffModes.liveModeTailLength(pendingWriteChunks, index);
      }
    }
    // 全屏工具自己处理滚轮。单批实时回显可直接交给终端，快照和积压仍按帧消化。
    const scrollUpdate = !isSnapshot && pendingWriteChunks.length === 1 && pendingWriteChars <= TERM_WRITE_MAX_CHARS_PER_FLUSH
      && isViewportUserScrollActive() && term.buffer.active.type === "alternate" && term.modes.mouseTrackingMode !== "none";
    schedulePendingWrites(scrollUpdate);
  };

  /**
   * 中文说明：读取 xterm 的滚动快照（以 buffer.active.viewportY/baseY 为准）。
   * 该数据与 DOM 的 scrollTop 解耦，可用于修复“内容位置正确但滚动条指示错误”的偶发不一致。
   */
  const readScrollSnapshot = (): TerminalScrollSnapshot | null => {
    if (!term) return null;
    try {
      const buf: any = (term as any)?.buffer?.active;
      if (!buf) return null;
      const viewportY = Number(buf.viewportY ?? buf.ydisp ?? 0);
      const baseY = Number(buf.baseY ?? buf.ybase ?? 0);
      if (!isFinite(viewportY) || !isFinite(baseY)) return null;
      const isAtBottom = baseY - viewportY <= 1;
      return { viewportY: Math.max(0, viewportY), baseY: Math.max(0, baseY), isAtBottom };
    } catch {
      return null;
    }
  };

  /**
   * 中文说明：写入终端滚动诊断日志；默认关闭，仅在终端前端调试开关开启时进入 perf.log。
   */
  const logScrollDiagnostic = (message: string): void => {
    if (!dbgEnabled()) return;
    try {
      void (window as any).host?.utils?.perfLogCritical?.(`[terminal.scroll-debug adapter] ${message}`);
    } catch {}
  };

  /**
   * 中文说明：读取 xterm DOM viewport 的滚动度量。
   */
  const readDomScrollState = (): TerminalDomScrollState | null => {
    if (!container) return null;
    try {
      const viewport = container.querySelector(".xterm-viewport") as HTMLDivElement | null;
      if (!viewport) return null;
      const scrollTop = Number(viewport.scrollTop || 0);
      const scrollHeight = Number(viewport.scrollHeight || 0);
      const clientHeight = Number(viewport.clientHeight || 0);
      return {
        scrollTop,
        scrollHeight,
        clientHeight,
        maxScrollTop: Math.max(0, scrollHeight - clientHeight),
      };
    } catch {
      return null;
    }
  };

  /**
   * 中文说明：把 buffer 滚动快照压缩成单行日志字段。
   */
  const formatScrollSnapshot = (snapshot: TerminalScrollSnapshot | null | undefined): string => {
    if (!snapshot) return "buf=n/a";
    const debug = readBufferDebugState();
    const suffix = debug ? ` type=${debug.type || "n/a"} len=${Math.round(debug.length)} cy=${Math.round(debug.cursorY)}` : "";
    return `buf=${Math.round(snapshot.viewportY)}/${Math.round(snapshot.baseY)} bottom=${snapshot.isAtBottom ? "1" : "0"}${suffix}`;
  };

  /**
   * 把阅读锚点压缩成单行日志字段。
   * @param anchor 阅读锚点
   */
  function formatViewportReadAnchor(anchor: ViewportReadAnchor | null | undefined): string {
    if (!anchor) return "anchor=n/a";
    return `anchor=${Math.round(anchor.viewportY)}/${Math.round(anchor.baseY)} size=${anchor.cols}x${anchor.rows} dist=${Math.round(anchor.distanceFromBottom)} ratio=${anchor.ratio.toFixed(3)} bottom=${anchor.isAtBottom ? "1" : "0"} src=${anchor.source}`;
  }

  /**
   * 用当前稳定滚动快照创建阅读锚点。
   * @param snapshot 当前 xterm buffer 滚动快照
   * @param source 捕获来源
   */
  function createViewportReadAnchor(
    snapshot: TerminalScrollSnapshot,
    source: string,
    grid?: { cols: number; rows: number },
  ): ViewportReadAnchor {
    return {
      viewportY: snapshot.viewportY,
      baseY: snapshot.baseY,
      cols: grid?.cols ?? term?.cols ?? 0,
      rows: grid?.rows ?? term?.rows ?? 0,
      distanceFromBottom: Math.max(0, snapshot.baseY - snapshot.viewportY),
      ratio: snapshot.baseY > 0 ? Math.max(0, Math.min(1, snapshot.viewportY / snapshot.baseY)) : 0,
      isAtBottom: snapshot.isAtBottom,
      createdAt: nowMs(),
      source,
    };
  }

  /**
   * 把现有阅读锚点提升为明确的底部锚点，避免后续 resize 恢复旧位置。
   * @param anchor 待更新的阅读锚点
   * @param snapshot 当前滚动快照
   * @param source 提升来源
   */
  function pinViewportReadAnchorToBottom(
    anchor: ViewportReadAnchor,
    snapshot: TerminalScrollSnapshot | null,
    source: string,
  ): void {
    const baseY = Math.max(0, Number(snapshot?.baseY ?? anchor.baseY ?? 0));
    anchor.marker?.dispose();
    anchor.viewportY = baseY;
    anchor.baseY = baseY;
    anchor.distanceFromBottom = 0;
    anchor.ratio = 1;
    anchor.isAtBottom = true;
    anchor.createdAt = nowMs();
    anchor.source = source;
  }

  /**
   * 创建并登记 resize 重绘事务。
   * @param anchor resize 前捕获的阅读锚点
   */
  function startViewportResizeTransaction(anchor: ViewportReadAnchor): ViewportResizeTransaction {
    const createdAt = nowMs();
    if (viewportBottomFollowRequest) {
      pinViewportReadAnchorToBottom(
        anchor,
        readScrollSnapshot(),
        `bottom-follow.${viewportBottomFollowRequest.source}.${anchor.source}`,
      );
    }
    // 缩放和后续输出都可能淘汰历史行。只在满历史回看期间跟踪正文，避免每次写入都创建标记。
    if (!anchor.isAtBottom && term && anchor.baseY === term.options.scrollback && term.buffer.active.type === "normal") {
      const buffer = term.buffer.active;
      anchor.marker = term.registerMarker(anchor.viewportY - buffer.baseY - buffer.cursorY);
    }
    viewportReadAnchor = anchor;
    viewportResizeTransaction = {
      id: ++viewportResizeTransactionSeq,
      mode: anchor.isAtBottom ? "follow-bottom" : "read-anchor",
      anchor,
      startedAt: createdAt,
      lastActivityAt: createdAt,
      observedBaseY: anchor.baseY,
      observedBaseYChangedAt: createdAt,
      terminalResetObservedAt: null,
      outputAfterResetObservedAt: null,
      singleScreenRefreshAt: null,
      ptyResizePending: false,
      ptyResizePendingAt: null,
      ptyResizeCompletedAt: null,
      ptyResizeCompletedResult: null,
      outputObserved: false,
      restoreCount: 0,
      releaseTimer: null,
    };
    return viewportResizeTransaction;
  }

  /**
   * 判断滚动快照是否已经严格处于 xterm 底部。
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function isViewportAtStrictBottom(snapshot: TerminalScrollSnapshot | null | undefined): boolean {
    if (!snapshot) return false;
    if (snapshot.baseY <= 0) return false;
    return Math.max(0, snapshot.baseY - snapshot.viewportY) <= VIEWPORT_BOTTOM_STRICT_TOLERANCE;
  }

  /**
   * 判断 DOM viewport 滚动条是否已经位于底部。
   * @param dom 当前 DOM 滚动度量
   */
  function isDomViewportAtBottom(dom: TerminalDomScrollState | null | undefined): boolean {
    if (!dom) return false;
    return Math.max(0, dom.maxScrollTop - dom.scrollTop) <= VIEWPORT_DOM_BOTTOM_TOLERANCE_PX;
  }

  /**
   * 记录最近一次可信的底部状态，用于窗口 resize 时抵抗浏览器 viewport clamp 的短暂污染。
   * @param snapshot 当前 xterm buffer 快照
   * @param dom 当前 DOM viewport 滚动度量
   */
  function rememberViewportBottomEvidence(
    snapshot: TerminalScrollSnapshot | null | undefined,
    dom?: TerminalDomScrollState | null,
  ): void {
    if (!snapshot || snapshot.baseY <= 0 || !snapshot.isAtBottom) return;
    if (isViewportUserScrollActive()) return;
    if (dom && !isDomViewportAtBottom(dom)) return;
    lastViewportBottomSnapshot = {
      viewportY: snapshot.baseY,
      baseY: snapshot.baseY,
      isAtBottom: true,
    };
    lastViewportBottomDom = dom
      ? {
        scrollTop: dom.scrollTop,
        scrollHeight: dom.scrollHeight,
        clientHeight: dom.clientHeight,
        maxScrollTop: dom.maxScrollTop,
      }
      : null;
    lastViewportBottomObservedAt = nowMs();
  }

  /**
   * 判断当前非底部状态是否只是窗口高度变化后浏览器对 scrollTop 的 clamp。
   * @param snapshot 当前 xterm buffer 快照
   * @param dom 当前 DOM viewport 滚动度量
   */
  function isRecentViewportBottomClamp(
    snapshot: TerminalScrollSnapshot | null | undefined,
    dom: TerminalDomScrollState | null | undefined,
  ): boolean {
    if (!snapshot || snapshot.baseY <= 0 || !dom || !lastViewportBottomSnapshot) return false;
    if (!isDomViewportAtBottom(dom)) return false;
    if (nowMs() - lastViewportBottomObservedAt > VIEWPORT_RESIZE_BOTTOM_INTENT_GRACE_MS) return false;
    if (isViewportUserScrollActive()) return false;

    const distanceFromBottom = Math.max(0, snapshot.baseY - snapshot.viewportY);
    const lineHeight = readTerminalLineHeightPx();
    const previousClientHeight = Math.max(0, Number(lastViewportBottomDom?.clientHeight || 0));
    const heightDelta = previousClientHeight > 0
      ? Math.max(0, dom.clientHeight - previousClientHeight)
      : 0;
    const expectedClampRows = lineHeight > 0
      ? Math.ceil(heightDelta / lineHeight) + VIEWPORT_RESIZE_LAYOUT_CLAMP_TOLERANCE_ROWS
      : VIEWPORT_RESIZE_LAYOUT_CLAMP_TOLERANCE_ROWS;
    const baseDelta = Math.abs(snapshot.baseY - lastViewportBottomSnapshot.baseY);
    return baseDelta <= VIEWPORT_ROW_TOLERANCE
      && distanceFromBottom > VIEWPORT_BOTTOM_STRICT_TOLERANCE
      && distanceFromBottom <= Math.max(VIEWPORT_RESIZE_LAYOUT_CLAMP_TOLERANCE_ROWS, expectedClampRows);
  }

  /**
   * 为窗口/布局 resize 解析底部跟随锚点。仅在严格底部或最近底部被 layout clamp 污染时返回。
   * @param snapshot 当前 xterm buffer 快照
   * @param dom 当前 DOM viewport 滚动度量
   */
  function resolveLayoutResizeBottomAnchorSnapshot(
    snapshot: TerminalScrollSnapshot | null | undefined,
    dom: TerminalDomScrollState | null | undefined,
  ): { snapshot: TerminalScrollSnapshot; reason: string } | null {
    if (snapshot && snapshot.baseY > 0 && snapshot.isAtBottom) {
      return {
        snapshot: {
          viewportY: snapshot.baseY,
          baseY: snapshot.baseY,
          isAtBottom: true,
        },
        reason: "strict-bottom",
      };
    }
    if (isRecentViewportBottomClamp(snapshot, dom)) {
      const baseY = Math.max(0, snapshot?.baseY ?? lastViewportBottomSnapshot?.baseY ?? 0);
      return {
        snapshot: {
          viewportY: baseY,
          baseY,
          isAtBottom: true,
        },
        reason: "layout-clamp",
      };
    }
    return null;
  }

  /**
   * 中文说明：把 DOM 滚动度量压缩成单行日志字段。
   */
  const formatDomScrollState = (state: TerminalDomScrollState | null | undefined): string => {
    if (!state) return "dom=n/a";
    return `domTop=${Math.round(state.scrollTop)} domMax=${Math.round(state.maxScrollTop)} domClient=${Math.round(state.clientHeight)} domHeight=${Math.round(state.scrollHeight)}`;
  };

  /**
   * 判断当前是否应接受 DOM scroll 事件回写 xterm buffer 视口。
   */
  function canAcceptViewportDomScroll(): boolean {
    if (isViewportUserScrollActive()) return true;
    if (programmaticViewportScrollAllowance > 0 && nowMs() <= programmaticViewportScrollAllowanceUntil) {
      programmaticViewportScrollAllowance -= 1;
      return true;
    }
    return false;
  }

  /**
   * 判断当前是否仍处在用户主动滚动窗口内。
   */
  function isViewportUserScrollActive(): boolean {
    const now = nowMs();
    return now <= userViewportScrollUntil || isViewportPointerDragActive(now);
  }

  /**
   * 判断终端 viewport 是否仍处在有效的指针拖拽窗口内。
   * @param now 当前时间戳
   */
  function isViewportPointerDragActive(now = nowMs()): boolean {
    if (!viewportPointerDragActive) return false;
    if (now <= viewportPointerDragUntil) return true;
    viewportPointerDragActive = false;
    viewportPointerDragScrolled = false;
    viewportPointerDragUntil = 0;
    return false;
  }

  /**
   * 判断指针是否按在终端滚动条区域。
   * @param event 指针事件
   * @param viewport 终端滚动容器
   */
  function isViewportScrollbarPointer(event: PointerEvent, viewport: HTMLDivElement): boolean {
    try {
      const rect = viewport.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const nativeScrollbarWidth = Math.max(0, rect.width - viewport.clientWidth);
      const hitWidth = Math.max(16, nativeScrollbarWidth + 4);
      return event.clientX >= rect.right - hitWidth && event.clientX <= rect.right + 1;
    } catch {
      return false;
    }
  }

  /**
   * 标记终端 viewport 滚动条拖拽已经开始。
   * @param source 触发来源
   * @param event 指针事件
   * @param viewport 终端滚动容器
   */
  function markViewportPointerDragStart(
    source: string,
    event: PointerEvent,
    viewport: HTMLDivElement,
  ): void {
    if (!isViewportScrollbarPointer(event, viewport)) {
      viewportPointerDragActive = false;
      viewportPointerDragScrolled = false;
      viewportPointerDragUntil = 0;
      logScrollDiagnostic(`viewport.pointer-click source=${source} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      return;
    }
    const now = nowMs();
    viewportPointerDragActive = true;
    viewportPointerDragScrolled = false;
    viewportPointerDragUntil = now + VIEWPORT_POINTER_DRAG_MAX_MS;
    logScrollDiagnostic(`viewport.pointer-drag.start source=${source} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
  }

  /**
   * 标记终端 viewport 指针拖拽已经结束。
   * @param source 触发来源
   */
  function markViewportPointerDragEnd(source: string): void {
    if (!viewportPointerDragActive) return;
    const didScroll = viewportPointerDragScrolled;
    viewportPointerDragActive = false;
    viewportPointerDragScrolled = false;
    viewportPointerDragUntil = 0;
    if (didScroll) {
      userViewportScrollUntil = Math.max(userViewportScrollUntil, nowMs() + VIEWPORT_SCROLL_INTENT_WINDOW_MS);
    }
    logScrollDiagnostic(`viewport.pointer-drag.end source=${source} scrolled=${didScroll ? "1" : "0"} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
  }

  /**
   * 判断 DOM viewport 的 scroll 事件是否应被推断为用户拖动滚动条。
   * @param snapshot 当前 xterm buffer 滚动快照
   * @param state 当前 DOM viewport 滚动度量
   * @param changed 本次 scrollTop 是否有可观测变化
   * @param accepted 是否已经由显式用户意图或程序性豁免接受
   * @param previousTop 上一次 DOM scrollTop
   * @param previousMaxTop 上一次 DOM 最大 scrollTop
   */
  function shouldInferViewportUserScrollFromDom(
    snapshot: TerminalScrollSnapshot | null,
    state: TerminalDomScrollState,
    changed: boolean,
    accepted: boolean,
    previousTop: number | null,
    previousMaxTop: number | null,
  ): boolean {
    if (accepted || !changed) return false;
    if (viewportBottomFollowRequest) return false;
    if (viewportResizeTransaction) return false;
    if (state.maxScrollTop <= 0) return false;
    if (!hasViewportMismatch(snapshot, state)) return false;
    if (snapshot?.isAtBottom) return false;
    if (
      isDomViewportAtBottom(state)
      && previousTop !== null
      && previousMaxTop !== null
      && Math.max(0, previousMaxTop - previousTop) <= VIEWPORT_DOM_BOTTOM_TOLERANCE_PX
    ) return false;
    return true;
  }

  /**
   * 标记一次由用户输入触发的 viewport 滚动窗口。
   * @param source 触发来源
   * @param durationMs 用户滚动意图保留时长
   */
  function markViewportUserScroll(source: string, durationMs = VIEWPORT_SCROLL_INTENT_WINDOW_MS): void {
    cancelViewportBottomFollow(`user.${source}`);
    const now = nowMs();
    userViewportScrollUntil = Math.max(userViewportScrollUntil, now + durationMs);
    viewportReadAnchor = null;
    lastViewportBottomSnapshot = null;
    lastViewportBottomDom = null;
    lastViewportBottomObservedAt = 0;
    if (viewportResizeTransaction) releaseViewportResizeTransaction(`user.${source}`);
    if (now - lastViewportUserScrollLogAt > 300) {
      lastViewportUserScrollLogAt = now;
      logScrollDiagnostic(`viewport.user-scroll source=${source} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    }
  }

  /**
   * 给下一次程序写入 scrollTop 预留通过窗口，避免被非用户 scroll 拦截器吞掉。
   * @param count 允许通过的 scroll 事件数量
   */
  function allowProgrammaticViewportScroll(count = 1): void {
    programmaticViewportScrollAllowance = Math.max(programmaticViewportScrollAllowance, count);
    programmaticViewportScrollAllowanceUntil = nowMs() + 250;
  }

  /**
   * 生成 resize 重绘事务的 idle 释放来源，避免连续等待时不断叠加 idle 前缀。
   * @param source 当前触发来源
   */
  function toViewportResizeIdleSource(source: string): string {
    return source.startsWith("idle.") ? source : `idle.${source}`;
  }

  /**
   * 安排下一次 resize 重绘事务释放检查。
   * @param source 触发来源
   * @param resetExisting 是否重置已经存在的释放计时器
   */
  function scheduleViewportResizeReleaseCheck(source: string, resetExisting: boolean): void {
    const tx = viewportResizeTransaction;
    if (!tx) return;
    if (tx.releaseTimer !== null) {
      if (!resetExisting) return;
      try { window.clearTimeout(tx.releaseTimer); } catch {}
      tx.releaseTimer = null;
    }
    try {
      let timer: number | null = null;
      timer = window.setTimeout(() => {
        if (viewportResizeTransaction === tx && tx.releaseTimer === timer) {
          tx.releaseTimer = null;
        }
        try { releaseViewportResizeTransaction(toViewportResizeIdleSource(source)); } catch {}
      }, VIEWPORT_RESIZE_ANCHOR_IDLE_MS);
      tx.releaseTimer = timer;
    } catch {}
  }

  /**
   * 继续等待 resize 重绘事务恢复，但不刷新真实活动时间。
   * @param source 等待来源
   */
  function waitViewportResizeTransaction(source: string): void {
    scheduleViewportResizeReleaseCheck(source, false);
  }

  /**
   * 标记 resize 重绘事务发生了新活动，并延后释放窗口。
   * @param source 活动来源
   * @param outputObserved 是否观察到 PTY 输出
   */
  function touchViewportResizeTransaction(source: string, outputObserved = false): void {
    const tx = viewportResizeTransaction;
    if (!tx) return;
    const now = nowMs();
    tx.lastActivityAt = now;
    tx.outputObserved = tx.outputObserved || outputObserved;
    scheduleViewportResizeReleaseCheck(source, true);
  }

  /**
   * 记录 resize 重绘事务中观察到的 buffer 高度变化。
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function observeViewportResizeBaseY(snapshot: TerminalScrollSnapshot | null | undefined): void {
    const tx = viewportResizeTransaction;
    if (!tx || !snapshot) return;
    const baseY = Math.max(0, Number(snapshot.baseY || 0));
    if (Math.abs(baseY - tx.observedBaseY) <= VIEWPORT_ROW_TOLERANCE) return;
    tx.observedBaseY = baseY;
    tx.observedBaseYChangedAt = nowMs();
  }

  /**
   * 判断 resize 重绘事务是否已经进入安静窗口。
   * @param tx resize 重绘事务
   */
  function isViewportResizeTransactionIdle(tx: ViewportResizeTransaction): boolean {
    if (tx.ptyResizePending) return false;
    return nowMs() - tx.lastActivityAt >= VIEWPORT_RESIZE_ANCHOR_IDLE_MS;
  }

  /**
   * 判断过期的 resize 重绘事务是否允许作为兜底释放。
   * @param tx resize 重绘事务
   */
  function canExpireViewportResizeTransaction(tx: ViewportResizeTransaction): boolean {
    if (nowMs() - tx.startedAt <= VIEWPORT_RESIZE_ANCHOR_TTL_MS) return false;
    if (tx.ptyResizePending) {
      const pendingAt = tx.ptyResizePendingAt ?? tx.startedAt;
      return nowMs() - pendingAt > VIEWPORT_RESIZE_ANCHOR_TTL_MS;
    }
    return isViewportResizeTransactionIdle(tx);
  }

  /**
   * 判断清历史后的 xterm buffer 是否已经收敛为当前视口内的单屏内容。
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function isResetSingleScreenSnapshot(
    snapshot: TerminalScrollSnapshot | null | undefined,
  ): boolean {
    if (!snapshot) return false;
    if (snapshot.baseY > 0) return false;
    if (snapshot.viewportY > VIEWPORT_ROW_TOLERANCE) return false;
    const debug = readBufferDebugState();
    const rows = Math.max(0, Number(term?.rows || 0));
    if (!debug || rows <= 0) return false;
    return debug.length <= rows + VIEWPORT_ROW_TOLERANCE;
  }

  /**
   * 判断 follow-bottom 事务是否仍处在清历史后的空 buffer 窗口。
   * @param tx resize 重绘事务
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function isFollowBottomResetStillEmpty(
    tx: ViewportResizeTransaction,
    snapshot: TerminalScrollSnapshot | null | undefined,
  ): boolean {
    return tx.mode === "follow-bottom"
      && tx.anchor.isAtBottom
      && isResetSingleScreenSnapshot(snapshot);
  }

  /**
   * 判断 follow-bottom 单屏 reset 是否已有可信稳定窗口。
   * @param tx resize 重绘事务
   */
  function hasFollowBottomResetSingleScreenQuietWindow(tx: ViewportResizeTransaction): boolean {
    if (isViewportResizeTransactionIdle(tx)) return true;
    if (tx.ptyResizePending) return false;
    if (tx.ptyResizeCompletedResult !== "skipped") return false;
    if (tx.ptyResizeCompletedAt === null) return false;
    if (tx.ptyResizeCompletedAt < tx.lastActivityAt - 1) return false;
    return nowMs() - tx.ptyResizeCompletedAt >= VIEWPORT_RESIZE_SKIPPED_COMPLETE_PAINT_SETTLE_MS;
  }

  /**
   * 判断 follow-bottom 模式下清历史后的单屏重绘是否已经稳定。
   * @param tx resize 重绘事务
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function isFollowBottomResetEmptyScreenSettled(
    tx: ViewportResizeTransaction,
    snapshot: TerminalScrollSnapshot | null | undefined,
  ): boolean {
    if (!isFollowBottomResetStillEmpty(tx, snapshot)) return false;
    if (tx.terminalResetObservedAt === null) return false;
    if (tx.outputAfterResetObservedAt === null) return false;
    if (!hasFollowBottomResetSingleScreenQuietWindow(tx)) return false;
    if (hasPendingTerminalWriteWork()) return false;
    if (nowMs() - tx.outputAfterResetObservedAt < VIEWPORT_RESIZE_RESET_SETTLE_MS) return false;
    return true;
  }

  /**
   * 判断 reset 后单屏内容是否已经可先同步 viewport；该判断只用于刷新显示，不释放事务。
   * @param tx resize 重绘事务
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function canSyncFollowBottomResetSingleScreen(
    tx: ViewportResizeTransaction,
    snapshot: TerminalScrollSnapshot | null | undefined,
  ): boolean {
    if (!isFollowBottomResetStillEmpty(tx, snapshot)) return false;
    if (tx.terminalResetObservedAt === null) return false;
    if (tx.outputAfterResetObservedAt === null) return false;
    if (hasPendingTerminalWriteWork()) return false;
    return nowMs() - tx.outputAfterResetObservedAt >= VIEWPORT_RESIZE_RESET_SYNC_SETTLE_MS;
  }

  /**
   * 判断 resize 期间的清历史输出是否已经稳定落地。
   * @param tx resize 重绘事务
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function isViewportResizeTerminalResetSettled(
    tx: ViewportResizeTransaction,
    snapshot: TerminalScrollSnapshot | null | undefined,
  ): boolean {
    if (tx.terminalResetObservedAt === null) return false;
    if (!snapshot) return false;
    const singleScreenSettled = isFollowBottomResetEmptyScreenSettled(tx, snapshot);
    if (!isViewportResizeTransactionIdle(tx) && !singleScreenSettled) return false;
    if (nowMs() - tx.terminalResetObservedAt < VIEWPORT_RESIZE_RESET_SETTLE_MS) return false;
    if (isFollowBottomResetStillEmpty(tx, snapshot) && !singleScreenSettled) return false;
    return true;
  }

  /**
   * 判断 read-anchor 在清历史重绘后旧锚点是否已经被应用输出废弃。
   * @param tx resize 重绘事务
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function isReadAnchorResetAnchorInvalidated(
    tx: ViewportResizeTransaction,
    snapshot: TerminalScrollSnapshot | null | undefined,
  ): boolean {
    if (tx.mode !== "read-anchor" || tx.anchor.isAtBottom) return false;
    if (tx.terminalResetObservedAt === null || tx.outputAfterResetObservedAt === null) return false;
    if (!snapshot) return false;
    if (!isViewportResizeTransactionIdle(tx)) return false;
    if (hasPendingTerminalWriteWork()) return false;
    const now = nowMs();
    if (now - tx.terminalResetObservedAt < VIEWPORT_RESIZE_RESET_SETTLE_MS) return false;
    if (now - tx.outputAfterResetObservedAt < VIEWPORT_RESIZE_RESET_SETTLE_MS) return false;

    const baseY = Math.max(0, Math.round(snapshot.baseY || 0));
    const anchorViewportY = Math.max(0, Math.round(tx.anchor.viewportY || 0));
    return baseY < anchorViewportY - VIEWPORT_ROW_TOLERANCE;
  }

  /**
   * 判断 resize 重绘事务是否已经可以安全释放。
   */
  function canReleaseViewportResizeTransaction(): boolean {
    const tx = viewportResizeTransaction;
    if (!tx) return false;
    const txExpired = canExpireViewportResizeTransaction(tx);
    if (tx.ptyResizePending && !txExpired) {
      logScrollDiagnostic(`resize-anchor.release-check result=hold reason=pty-resize-pending ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      return false;
    }
    if (tx.mode === "follow-bottom" && nowMs() - tx.startedAt < VIEWPORT_RESIZE_FOLLOW_BOTTOM_MIN_HOLD_MS) {
      logScrollDiagnostic(`resize-anchor.release-check result=hold reason=follow-bottom-min-hold ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      return false;
    }
    const snapshot = readScrollSnapshot();
    observeViewportResizeBaseY(snapshot);
    if (!snapshot) {
      logScrollDiagnostic(`resize-anchor.release-check result=hold reason=missing-buffer ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return false;
    }
    if (!isViewportResizeTransactionIdle(tx) && !isFollowBottomResetEmptyScreenSettled(tx, snapshot)) return false;
    if (isReadAnchorResetAnchorInvalidated(tx, snapshot)) {
      logScrollDiagnostic(`resize-anchor.release-check result=release reason=terminal-reset-anchor-invalidated ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return true;
    }
    const anchorWaitReason = getViewportReadAnchorWaitReason(tx.anchor, snapshot);
    if (anchorWaitReason) {
      logScrollDiagnostic(`resize-anchor.release-check result=hold reason=${anchorWaitReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return false;
    }
    if (isViewportResizeTerminalResetSettled(tx, snapshot)) {
      logScrollDiagnostic(`resize-anchor.release-check result=release reason=terminal-reset ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return true;
    }
    const rebuildReason = getViewportResizeRebuildReason(snapshot);
    if (rebuildReason) {
      logScrollDiagnostic(`resize-anchor.release-check result=hold reason=${rebuildReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return false;
    }
    const target = resolveViewportAnchorTarget(tx.anchor, snapshot);
    const restored = isViewportAnchorRestored(tx.anchor, snapshot, target);
    logScrollDiagnostic(`resize-anchor.release-check result=${restored ? "release" : "hold"} target=${target} strictBottom=${isViewportAtStrictBottom(snapshot) ? "1" : "0"} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
    return restored;
  }

  /**
   * 判断当前 buffer 是否仍处于 resize 触发后的清屏/重建中间态。
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function getViewportResizeRebuildReason(snapshot: TerminalScrollSnapshot | null | undefined): string | null {
    const tx = viewportResizeTransaction;
    if (!tx || tx.anchor.baseY <= 0) return null;
    if (!snapshot) return "missing-buffer";
    if (isViewportResizeTerminalResetSettled(tx, snapshot)) return null;
    if (isFollowBottomResetEmptyScreenSettled(tx, snapshot)) return null;
    if (snapshot.baseY <= 0) return "empty-buffer";
    return null;
  }

  /**
   * 判断是否仍有 PTY 输出正在分帧写入 xterm。
   */
  function hasPendingTerminalWriteWork(): boolean {
    return pendingWriteChars > 0
      || pendingWriteScheduled !== null
      || termWriteInFlight > 0;
  }

  /**
   * 判断当前写入队列中是否存在清屏/清历史重绘输出。
   */
  function hasPendingTerminalResetWriteWork(): boolean {
    if (termWriteInFlight > 0 && viewportResizeTransaction && viewportResizeTransaction.terminalResetObservedAt !== null) return true;
    return pendingWriteChunks.some((chunk) => hasTerminalHistoryResetSequence(chunk));
  }

  /**
   * 读取 fit-addon 将要计算出的目标尺寸，但不改变 xterm 当前尺寸。
   */
  function proposeTerminalFitSize(): { cols: number; rows: number } | null {
    try {
      const proposed = (fitAddon as any)?.proposeDimensions?.();
      const cols = Math.max(0, Math.floor(Number(proposed?.cols || 0)));
      const rows = Math.max(0, Math.floor(Number(proposed?.rows || 0)));
      if (!cols || !rows) return null;
      return { cols, rows };
    } catch {
      return null;
    }
  }

  /**
   * 只测量当前宿主 DOM 对应的候选行列，不提交到 xterm。
   */
  function measureTerminalResize(): { cols: number; rows: number } {
    if (!term || !fitAddon || !container?.isConnected) return { cols: 0, rows: 0 };
    const proposed = proposeTerminalFitSize();
    const size = proposed || { cols: term.cols, rows: term.rows };
    try {
      const rect = container.getBoundingClientRect();
      const parentRect = container.parentElement?.getBoundingClientRect() || null;
      const hostWidth = parentRect ? parentRect.width : rect.width;
      const hostHeight = parentRect ? parentRect.height : rect.height;
      logScrollDiagnostic(`adapter.resize.measure size=${size.cols}x${size.rows} host=${Math.round(hostWidth)}x${Math.round(hostHeight)} current=${term.cols}x${term.rows} ${formatPendingWriteState()} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    } catch {}
    return size;
  }

  /**
   * 按已提交给 PTY 的行列更新本地 xterm，避免本地 fit 抢跑真实 resize。
   * @param size 已提交或确认无需下发的 PTY 行列
   * @param source 提交来源
   */
  function commitTerminalResize(
    size: { cols: number; rows: number },
    source: string,
  ): { cols: number; rows: number } {
    if (!term || !container) return { cols: 0, rows: 0 };
    touchViewportBottomFollow(`resize.commit.${source}`);
    promoteViewportResizeTransactionToBottomFollow(`resize.commit.${source}`);
    const cols = Math.max(2, Math.floor(Number(size?.cols || 0)));
    const rows = Math.max(2, Math.floor(Number(size?.rows || 0)));
    if (!cols || !rows) return { cols: term.cols, rows: term.rows };

    const beforeSize = { cols: term.cols, rows: term.rows };
    const beforeSnapshot = readScrollSnapshot();
    const beforeDom = readDomScrollState();
    const hadResizeTransaction = !!viewportResizeTransaction;
    const changed = beforeSize.cols !== cols || beforeSize.rows !== rows;

    if (changed && !viewportResizeTransaction && beforeSnapshot && beforeSnapshot.baseY > 0) {
      const anchor = createViewportReadAnchor(beforeSnapshot, `resize.${source}`, beforeSize);
      viewportResizeTransaction = startViewportResizeTransaction(anchor);
      logScrollDiagnostic(`resize-anchor.capture source=${source} reason=size-commit ${formatViewportResizeTransaction(viewportResizeTransaction)} anchor=${formatViewportReadAnchor(anchor)} beforeSize=${beforeSize.cols}x${beforeSize.rows} afterSize=${cols}x${rows} ${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)}`);
    }

    try {
      if ((container.style.height || "").trim() !== "100%") {
        container.style.height = "100%";
      }
    } catch {}

    try {
      if (changed) term.resize(cols, rows);
    } catch {}

    if (changed) touchViewportResizeTransaction(source);
    else waitViewportResizeTransaction(source);

    try {
      if (legacyWinNeedsReflowHack && term && changed) {
        const need = legacyLastCols !== term.cols;
        if (need) {
          const targetCols = term.cols;
          const prevMode = !!((term as any)?.options?.windowsMode);
          logScrollDiagnostic(`legacy.reflow.try build=${legacyWinBuild} targetCols=${targetCols} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
          try {
            (term as any).options = { windowsMode: false } as any;
            try { (term as any).resize(Math.max(2, targetCols - 1), term.rows); } catch {}
            try { (term as any).resize(targetCols, term.rows); } catch {}
          } catch {} finally {
            try { (term as any).options = { windowsMode: prevMode } as any; } catch {}
          }
          legacyLastCols = targetCols;
        }
      }
    } catch {}

    try { term.refresh(0, Math.max(0, term.rows - 1)); } catch {}
    syncViewportHeight(source);
    tryRestoreViewportReadAnchor(source);
    scheduleViewportReconcile(source);
    logScrollDiagnostic(`adapter.resize.commit source=${source} size=${term.cols}x${term.rows} same=${changed ? "0" : "1"} txBefore=${hadResizeTransaction ? "1" : "0"} txAfter=${viewportResizeTransaction ? "1" : "0"} ${formatViewportResizeTransaction(viewportResizeTransaction)} before=${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)} after=${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    return { cols: term.cols, rows: term.rows };
  }

  /**
   * 通知 Manager 重新执行 resize 测量；只在 reset 输出落地或达到最大等待窗口后触发。
   */
  function scheduleDeferredResizeReady(source: string): void {
    if (deferredResizeNotifyRaf !== null) return;
    const run = () => {
      deferredResizeNotifyRaf = null;
      if (deferredResizeStartedAt === null) return;
      const age = nowMs() - deferredResizeStartedAt;
      if (hasPendingTerminalWriteWork() && age < VIEWPORT_RESIZE_PENDING_RESET_MAX_DEFER_MS) {
        try { deferredResizeNotifyRaf = window.requestAnimationFrame(run); } catch {}
        return;
      }
      deferredResizeStartedAt = null;
      logScrollDiagnostic(`adapter.resize.defer.ready source=${source} age=${Math.round(age)} ${formatPendingWriteState()} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      for (const listener of Array.from(deferredResizeListeners)) {
        try { listener(); } catch {}
      }
    };
    try { deferredResizeNotifyRaf = window.requestAnimationFrame(run); } catch {}
  }

  /**
   * 判断本次本地 xterm resize 是否应等待已排队的 reset 重绘先落地。
   * @param beforeSize resize 前 xterm 尺寸
   * @param proposed fit-addon 计算出的目标尺寸
   */
  function shouldDeferResizeForPendingResetOutput(
    beforeSize: { cols: number; rows: number },
    proposed: { cols: number; rows: number } | null,
  ): boolean {
    if (!proposed) return false;
    if (beforeSize.cols === proposed.cols && beforeSize.rows === proposed.rows) return false;
    if (!hasPendingTerminalResetWriteWork()) return false;
    const startedAt = deferredResizeStartedAt ?? nowMs();
    deferredResizeStartedAt = startedAt;
    if (nowMs() - startedAt >= VIEWPORT_RESIZE_PENDING_RESET_MAX_DEFER_MS) {
      deferredResizeStartedAt = null;
      return false;
    }
    return true;
  }

  /**
   * 判断非底部阅读锚点是否需要等待 buffer 重建后再恢复。
   * @param anchor 阅读锚点
   * @param snapshot 当前 xterm buffer 滚动快照
   */
  function getViewportReadAnchorWaitReason(
    anchor: ViewportReadAnchor,
    snapshot: TerminalScrollSnapshot | null | undefined,
  ): string | null {
    if (anchor.isAtBottom) return null;
    if (!snapshot) return "missing-buffer";

    const baseY = Math.max(0, Number(snapshot.baseY || 0));
    const anchorViewportY = Math.max(0, Math.round(anchor.viewportY));
    const anchorBaseY = Math.max(anchorViewportY, Math.round(anchor.baseY));
    const currentCols = term?.cols || 0;
    const sameCols = !anchor.cols || !currentCols || anchor.cols === currentCols;
    if (!sameCols) return null;

    if (baseY < anchorViewportY - VIEWPORT_ROW_TOLERANCE) return "anchor-beyond-buffer";
    if (hasPendingTerminalWriteWork() && baseY < anchorBaseY - VIEWPORT_ROW_TOLERANCE) return "buffer-rebuilding";
    return null;
  }

  /**
   * 按当前 buffer 强制重绘可见终端行。
   * @param source 触发来源
   * @param clearRenderer 是否先清理 xterm 渲染层缓存
   */
  function refreshVisibleTerminalRows(source: string, clearRenderer = false): void {
    if (!term) return;
    try {
      if (clearRenderer) {
        const core: any = (term as any)?._core;
        try { core?._renderService?.clear?.(); } catch {}
        try { term.clearTextureAtlas?.(); } catch {}
      }
      try { term.refresh(0, Math.max(0, term.rows - 1)); } catch {}
      if (clearRenderer) {
        logScrollDiagnostic(`viewport.render-refresh source=${source} clear=1 ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      }
    } catch {}
  }

  /**
   * 在 follow-bottom 语义已经成立时，只把 DOM 滚动条投影同步到 maxScrollTop。
   * @param source 触发来源
   */
  function syncFollowBottomDomScrollbar(source: string): void {
    if (!term || !container) return;
    const snapshot = readScrollSnapshot();
    if (!isViewportAtStrictBottom(snapshot)) return;
    try {
      const viewport = container.querySelector(".xterm-viewport") as HTMLDivElement | null;
      if (!viewport) return;
      const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      if (Math.abs((viewport.scrollTop || 0) - maxScrollTop) <= VIEWPORT_DOM_BOTTOM_TOLERANCE_PX) return;
      const beforeDom = readDomScrollState();
      allowProgrammaticViewportScroll(1);
      viewport.scrollTop = maxScrollTop;
      logScrollDiagnostic(`scrollbar.bottom-sync source=${source} target=${Math.round(maxScrollTop)} ${formatScrollSnapshot(snapshot)} before=${formatDomScrollState(beforeDom)} after=${formatDomScrollState(readDomScrollState())}`);
    } catch {}
  }

  /**
   * 判断终端视口是否已经挂载且具有可用尺寸，避免在隐藏标签页中提前结束底部跟随。
   */
  function isViewportBottomFollowReady(): boolean {
    if (!container?.isConnected) return false;
    try {
      const viewport = container.querySelector(".xterm-viewport") as HTMLDivElement | null;
      if (!viewport) return false;
      return viewport.clientWidth > 0 && viewport.clientHeight > 0;
    } catch {
      return false;
    }
  }

  /**
   * 让正在进行的 resize 事务服从最新的底部跟随意图，禁止它随后恢复旧阅读锚点。
   * @param source 提升来源
   */
  function promoteViewportResizeTransactionToBottomFollow(source: string): void {
    if (!viewportBottomFollowRequest) return;
    const tx = viewportResizeTransaction;
    if (!tx) {
      viewportReadAnchor = null;
      return;
    }
    if (tx.mode === "follow-bottom" && tx.anchor.isAtBottom) {
      viewportReadAnchor = tx.anchor;
      return;
    }
    const now = nowMs();
    const previousMode = tx.mode;
    pinViewportReadAnchorToBottom(tx.anchor, readScrollSnapshot(), `bottom-follow.${source}`);
    tx.mode = "follow-bottom";
    tx.lastActivityAt = now;
    tx.observedBaseY = tx.anchor.baseY;
    tx.observedBaseYChangedAt = now;
    viewportReadAnchor = tx.anchor;
    scheduleViewportReconcile(`bottom-follow.promote.${source}`);
    scheduleViewportResizeReleaseCheck(`bottom-follow.promote.${source}`, true);
    logScrollDiagnostic(`bottom-follow.promote source=${source} tx=${tx.id} previousMode=${previousMode} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
  }

  /**
   * 取消当前底部跟随请求，并清理其定时器。
   * @param source 取消来源
   */
  function cancelViewportBottomFollow(source: string): void {
    const request = viewportBottomFollowRequest;
    if (viewportBottomFollowTimer !== null) {
      try { window.clearTimeout(viewportBottomFollowTimer); } catch {}
      viewportBottomFollowTimer = null;
    }
    viewportBottomFollowRequest = null;
    if (request) {
      logScrollDiagnostic(`bottom-follow.cancel source=${source} requestSource=${request.source} age=${Math.round(nowMs() - request.startedAt)} output=${request.outputObserved ? "1" : "0"} stable=${request.stableChecks} armed=${request.armed ? "1" : "0"} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    }
  }

  /**
   * 安排下一次底部跟随校准；重复安排时以最新时机为准。
   * @param delayMs 延迟毫秒数
   */
  function scheduleViewportBottomFollow(delayMs = 0): void {
    if (!viewportBottomFollowRequest || typeof window === "undefined") return;
    if (viewportBottomFollowTimer !== null) {
      try { window.clearTimeout(viewportBottomFollowTimer); } catch {}
    }
    viewportBottomFollowTimer = window.setTimeout(() => {
      viewportBottomFollowTimer = null;
      runViewportBottomFollow();
    }, Math.max(0, delayMs));
  }

  /**
   * 记录底部跟随期间的新活动，让稳定判定覆盖完整写入与重排周期。
   * @param source 活动来源
   * @param outputObserved 是否观察到请求发起后的终端输出
   */
  function touchViewportBottomFollow(source: string, outputObserved = false): void {
    const request = viewportBottomFollowRequest;
    if (!request) return;
    request.lastActivityAt = nowMs();
    request.outputObserved = request.outputObserved || outputObserved;
    request.stableChecks = 0;
    request.armed = false;
    logScrollDiagnostic(`bottom-follow.touch source=${source} requestSource=${request.source} output=${request.outputObserved ? "1" : "0"} ${formatPendingWriteState()}`);
    scheduleViewportBottomFollow(0);
  }

  /**
   * 非用户滚动使终端偏离底部时唤醒待命中的底部跟随。
   * @param source 漂移来源
   * @param snapshot 当前 xterm buffer 快照
   * @param dom 当前 DOM viewport 状态
   */
  function wakeViewportBottomFollowOnDrift(
    source: string,
    snapshot: TerminalScrollSnapshot | null = readScrollSnapshot(),
    dom: TerminalDomScrollState | null = readDomScrollState(),
  ): boolean {
    if (!viewportBottomFollowRequest) return false;
    const bufferDrifted = !!snapshot
      && snapshot.baseY > 0
      && !isViewportAtStrictBottom(snapshot);
    const domDrifted = !!dom
      && dom.maxScrollTop > VIEWPORT_DOM_BOTTOM_TOLERANCE_PX
      && !isDomViewportAtBottom(dom);
    if (!bufferDrifted && !domDrifted) return false;
    logScrollDiagnostic(`bottom-follow.drift source=${source} buffer=${bufferDrifted ? "1" : "0"} dom=${domDrifted ? "1" : "0"} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(dom)}`);
    touchViewportBottomFollow(`drift.${source}`);
    return true;
  }

  /**
   * 执行一次底部跟随校准；稳定后进入待命，后续活动会再次唤醒校准。
   */
  function runViewportBottomFollow(): void {
    const request = viewportBottomFollowRequest;
    if (!request) return;
    if (!term || !container) {
      request.stableChecks = 0;
      request.armed = true;
      logScrollDiagnostic(`bottom-follow.park source=${request.source} reason=not-mounted`);
      return;
    }
    const now = nowMs();
    const age = now - request.startedAt;
    if (!isViewportBottomFollowReady()) {
      request.stableChecks = 0;
      request.armed = true;
      logScrollDiagnostic(`bottom-follow.park source=${request.source} reason=not-visible age=${Math.round(age)}`);
      return;
    }

    try {
      promoteViewportResizeTransactionToBottomFollow(request.source);
      allowProgrammaticViewportScroll(4);
      term.scrollToBottom();
      try { syncViewportHeight(`bottom-follow.${request.source}`); } catch {}
      syncFollowBottomDomScrollbar(`bottom-follow.${request.source}`);
    } catch {}

    const snapshot = readScrollSnapshot();
    const dom = readDomScrollState();
    const bufferAtBottom = !!snapshot && (snapshot.baseY <= 0 || isViewportAtStrictBottom(snapshot));
    const domAtBottom = !!dom && (dom.maxScrollTop <= VIEWPORT_DOM_BOTTOM_TOLERANCE_PX || isDomViewportAtBottom(dom));
    const writeBusy = hasPendingTerminalWriteWork();
    const resizeBusy = !!viewportResizeTransaction;
    const stable = bufferAtBottom && domAtBottom && !writeBusy && !resizeBusy;
    request.stableChecks = stable ? request.stableChecks + 1 : 0;

    const quietFor = now - request.lastActivityAt;
    if (
      quietFor >= VIEWPORT_BOTTOM_FOLLOW_QUIET_MS
      && request.stableChecks >= VIEWPORT_BOTTOM_FOLLOW_STABLE_CHECKS
    ) {
      request.armed = true;
      logScrollDiagnostic(`bottom-follow.armed source=${request.source} age=${Math.round(age)} quiet=${Math.round(quietFor)} output=${request.outputObserved ? "1" : "0"} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(dom)}`);
      return;
    }

    const quietRemaining = Math.max(0, VIEWPORT_BOTTOM_FOLLOW_QUIET_MS - quietFor);
    const nextDelay = writeBusy || resizeBusy || request.stableChecks < VIEWPORT_BOTTOM_FOLLOW_STABLE_CHECKS
      ? 32
      : Math.max(16, Math.min(120, quietRemaining));
    scheduleViewportBottomFollow(nextDelay);
  }

  /**
   * 启动可取消的底部跟随请求，用于导航后跨异步输出与尺寸重排定位到最新内容。
   * @param options 底部跟随选项
   */
  function startViewportBottomFollow(options: TerminalScrollToBottomOptions): void {
    cancelViewportBottomFollow("replace");
    const startedAt = nowMs();
    userViewportScrollUntil = 0;
    if (!viewportResizeTransaction) viewportReadAnchor = null;
    viewportBottomFollowRequest = {
      source: String(options.source || "api").trim() || "api",
      startedAt,
      lastActivityAt: startedAt,
      outputObserved: false,
      stableChecks: 0,
      armed: false,
    };
    promoteViewportResizeTransactionToBottomFollow(viewportBottomFollowRequest.source);
    logScrollDiagnostic(`bottom-follow.start source=${viewportBottomFollowRequest.source} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    scheduleViewportBottomFollow(0);
  }

  /**
   * 在释放 resize 事务前强制刷新可见视口，修正 xterm 渲染层与 buffer/DOM 状态偶发脱节。
   * @param anchor 当前 resize 事务锚点
   * @param source 触发来源
   */
  function forceRevealViewportAnchor(anchor: ViewportReadAnchor, source: string): void {
    if (!term) return;
    try {
      allowProgrammaticViewportScroll(2);
      if (anchor.isAtBottom) term.scrollToBottom();
      else term.scrollToLine(resolveViewportAnchorTarget(anchor, readScrollSnapshot() || {
        viewportY: anchor.viewportY,
        baseY: anchor.baseY,
        isAtBottom: anchor.isAtBottom,
      }));
      try { syncViewportHeight(`force-reveal.${source}`); } catch {}
      if (anchor.isAtBottom) syncFollowBottomDomScrollbar(`force-reveal.${source}`);
      refreshVisibleTerminalRows(`force-reveal.${source}`);
      logScrollDiagnostic(`viewport.force-reveal source=${source} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    } catch {}
  }

  /**
   * 在后续渲染帧再次刷新 reset 单屏内容，覆盖 rows 回落和浏览器 scrollTop clamp 的异步边界。
   * @param source 触发来源
   */
  function scheduleFollowBottomResetSingleScreenRefresh(source: string): void {
    const currentTerm = term;
    if (!currentTerm) return;
    let frame = 0;
    const run = () => {
      if (!term || term !== currentTerm) return;
      frame += 1;
      try {
        syncViewportHeight(`terminal-reset-single-screen.${source}.raf${frame}`);
        refreshVisibleTerminalRows(`terminal-reset-single-screen.${source}.raf${frame}`, true);
        logScrollDiagnostic(`viewport.refresh-single-screen.raf frame=${frame} source=${source} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      } catch {}
      if (frame < 2) {
        try { window.requestAnimationFrame(run); } catch {}
      }
    };
    try { window.requestAnimationFrame(run); } catch {}
  }

  /**
   * 刷新 reset 后的单屏 follow-bottom 视图，不主动滚动到底部。
   * @param source 触发来源
   */
  function refreshFollowBottomResetSingleScreen(source: string): void {
    if (!term) return;
    try {
      syncViewportHeight(`terminal-reset-single-screen.${source}`);
      refreshVisibleTerminalRows(`terminal-reset-single-screen.${source}`, true);
      scheduleFollowBottomResetSingleScreenRefresh(source);
      logScrollDiagnostic(`viewport.refresh-single-screen source=${source} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    } catch {}
  }

  /**
   * 在事务仍等待真实 resize settle 时刷新 reset 单屏画面，但不主动滚动也不结束事务。
   * @param tx resize 重绘事务
   * @param source 触发来源
   */
  function refreshFollowBottomResetSingleScreenDuringTransaction(tx: ViewportResizeTransaction, source: string): void {
    if (!term) return;
    const now = nowMs();
    if (tx.singleScreenRefreshAt !== null && now - tx.singleScreenRefreshAt < VIEWPORT_RESIZE_RESET_REFRESH_INTERVAL_MS) return;
    tx.singleScreenRefreshAt = now;
    try {
      refreshVisibleTerminalRows(`terminal-reset-single-screen.tx.${source}`, true);
      logScrollDiagnostic(`viewport.refresh-single-screen.pending source=${source} ${formatViewportResizeTransaction(tx)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    } catch {}
  }

  /**
   * 在宿主布局 resize 刚开始时提前保存底部跟随事务，避免后续 DOM 高度变化把底部污染成 read-anchor。
   * @param source 触发来源
   */
  function notifyViewportLayoutResizeStart(source: string): void {
    if (!term) return;
    if (isViewportUserScrollActive()) return;
    touchViewportBottomFollow(`layout-resize.${source}`);
    promoteViewportResizeTransactionToBottomFollow(`layout-resize.${source}`);
    const snapshot = readScrollSnapshot();
    const dom = readDomScrollState();
    rememberViewportBottomEvidence(snapshot, dom);

    const existing = viewportResizeTransaction;
    if (existing) {
      waitViewportResizeTransaction(`layout-resize.${source}`);
      logScrollDiagnostic(`resize-anchor.keep source=layout-resize.${source} reason=existing ${formatViewportResizeTransaction(existing)} anchor=${formatViewportReadAnchor(existing.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(dom)}`);
      return;
    }

    const resolved = viewportBottomFollowRequest && snapshot
      ? { snapshot, reason: "active-bottom-follow" }
      : resolveLayoutResizeBottomAnchorSnapshot(snapshot, dom);
    if (!resolved) {
      logScrollDiagnostic(`resize-anchor.layout-skip source=${source} reason=no-bottom-intent ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(dom)}`);
      return;
    }

    // 布局变化后的 PTY 重绘可能晚于 resize 事务，需把原有底部意图延续到后续输出。
    if (!viewportBottomFollowRequest) {
      startViewportBottomFollow({
        followOutput: true,
        source: `layout-resize.${source}`,
      });
    }

    const anchor = createViewportReadAnchor(resolved.snapshot, `layout-resize.${source}`, {
      cols: term.cols,
      rows: term.rows,
    });
    anchor.viewportY = anchor.baseY;
    anchor.distanceFromBottom = 0;
    anchor.ratio = 1;
    anchor.isAtBottom = true;
    const tx = startViewportResizeTransaction(anchor);
    scheduleViewportReconcile(`layout-resize.${source}`);
    scheduleViewportResizeReleaseCheck(`layout-resize.${source}`, true);
    logScrollDiagnostic(`resize-anchor.capture source=layout-resize.${source} reason=${resolved.reason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(dom)}`);
  }

  /**
   * 标记真实 PTY resize 已进入 Manager 的延迟下发窗口。
   * @param size Manager 计划下发到 PTY 的目标行列
   * @param source 触发来源
   */
  function notifyViewportPtyResizePending(size: { cols: number; rows: number }, source: string): void {
    touchViewportBottomFollow(`pty-resize.pending.${source}`);
    promoteViewportResizeTransactionToBottomFollow(`pty-resize.pending.${source}`);
    const snapshot = readScrollSnapshot();
    let tx = viewportResizeTransaction;
    if (!tx && snapshot && snapshot.baseY > 0) {
      const anchor = createViewportReadAnchor(snapshot, `pty-resize.${source}`, {
        cols: term?.cols || size.cols || 0,
        rows: term?.rows || size.rows || 0,
      });
      tx = startViewportResizeTransaction(anchor);
      logScrollDiagnostic(`resize-anchor.capture source=pty-resize.pending reason=manager-pending ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(anchor)} targetSize=${size.cols}x${size.rows} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
    }
    if (!tx) return;
    const now = nowMs();
    if (!tx.ptyResizePending) tx.ptyResizePendingAt = now;
    tx.ptyResizePending = true;
    tx.ptyResizeCompletedAt = null;
    tx.ptyResizeCompletedResult = null;
    tx.lastActivityAt = now;
    scheduleViewportResizeReleaseCheck(`pty-resize.pending.${source}`, true);
    logScrollDiagnostic(`resize-anchor.pty-pending source=${source} targetSize=${size.cols}x${size.rows} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
  }

  /**
   * 标记 Manager 的真实 PTY resize 排队窗口已经结束。
   * @param size Manager 最终处理的目标行列
   * @param source 触发来源
   * @param result 下发结果
   */
  function notifyViewportPtyResizeComplete(
    size: { cols: number; rows: number },
    source: string,
    result: "sent" | "skipped" | "failed",
  ): void {
    touchViewportBottomFollow(`pty-resize.${result}.${source}`);
    promoteViewportResizeTransactionToBottomFollow(`pty-resize.${result}.${source}`);
    const tx = viewportResizeTransaction;
    if (!tx) return;
    const now = nowMs();
    tx.ptyResizePending = false;
    tx.ptyResizeCompletedAt = now;
    tx.ptyResizeCompletedResult = result;
    tx.lastActivityAt = now;
    scheduleViewportResizeReleaseCheck(`pty-resize.${result}.${source}`, true);
    scheduleViewportReconcile(`pty-resize.${result}.${source}`);
    logScrollDiagnostic(`resize-anchor.pty-complete source=${source} result=${result} targetSize=${size.cols}x${size.rows} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
  }

  /**
   * 读取当前真实滚动快照。
   *
   * resize 事务只保存恢复意图，不能向外暴露旧锚点快照，否则标签恢复/滚动条同步会把旧 buffer 状态写回 DOM。
   */
  function readStableScrollSnapshot(): TerminalScrollSnapshot | null {
    const snapshot = readScrollSnapshot();
    rememberViewportBottomEvidence(snapshot, readDomScrollState());
    return snapshot;
  }

  /**
   * 结束 resize 重绘事务。
   * @param source 释放来源
   */
  function releaseViewportResizeTransaction(source: string): void {
    const tx = viewportResizeTransaction;
    if (!tx) return;
    const forceRelease = source === "dispose" || source.startsWith("user.");
    const snapshot = readScrollSnapshot();
    const rebuildReason = getViewportResizeRebuildReason(snapshot);
    const txExpired = canExpireViewportResizeTransaction(tx);
    const anchorWaitReason = getViewportReadAnchorWaitReason(tx.anchor, snapshot);
    const readAnchorResetInvalidated = isReadAnchorResetAnchorInvalidated(tx, snapshot);
    const terminalResetSettled = isViewportResizeTerminalResetSettled(tx, snapshot);
    const followBottomMinHold = tx.mode === "follow-bottom" && nowMs() - tx.startedAt < VIEWPORT_RESIZE_FOLLOW_BOTTOM_MIN_HOLD_MS;
    if (!forceRelease && followBottomMinHold) {
      logScrollDiagnostic(`resize-anchor.keep source=${source} reason=follow-bottom-min-hold ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      scheduleViewportReconcile(source);
      waitViewportResizeTransaction(source);
      return;
    }
    if (!forceRelease && tx.ptyResizePending && !txExpired) {
      logScrollDiagnostic(`resize-anchor.keep source=${source} reason=pty-resize-pending ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      scheduleViewportReconcile(source);
      waitViewportResizeTransaction(source);
      return;
    } else if (!forceRelease && tx.ptyResizePending && txExpired) {
      logScrollDiagnostic(`resize-anchor.expire source=${source} reason=pty-resize-pending ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
    }
    if (!forceRelease && rebuildReason && !txExpired) {
      logScrollDiagnostic(`resize-anchor.keep source=${source} reason=${rebuildReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      scheduleViewportReconcile(source);
      waitViewportResizeTransaction(source);
      return;
    } else if (!forceRelease && rebuildReason && txExpired) {
      logScrollDiagnostic(`resize-anchor.expire source=${source} reason=${rebuildReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
    }
    if (!forceRelease && anchorWaitReason && !readAnchorResetInvalidated && !txExpired) {
      logScrollDiagnostic(`resize-anchor.keep source=${source} reason=${anchorWaitReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      scheduleViewportReconcile(source);
      waitViewportResizeTransaction(source);
      return;
    } else if (!forceRelease && anchorWaitReason && !readAnchorResetInvalidated && txExpired) {
      logScrollDiagnostic(`resize-anchor.expire source=${source} reason=${anchorWaitReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      if (!tx.anchor.isAtBottom) {
        if (tx.releaseTimer !== null) {
          try { window.clearTimeout(tx.releaseTimer); } catch {}
        }
        tx.anchor.marker?.dispose();
        viewportResizeTransaction = null;
        if (viewportReadAnchor === tx.anchor) viewportReadAnchor = null;
        try { syncViewportHeight(`expired.${source}`); } catch {}
        logScrollDiagnostic(`resize-anchor.release-expired-unavailable source=${source} reason=${anchorWaitReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
        return;
      }
    }
    if (source.startsWith("idle.") && !txExpired && !canReleaseViewportResizeTransaction()) {
      logScrollDiagnostic(`resize-anchor.keep source=${source} reason=not-restored ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      scheduleViewportReconcile(source);
      waitViewportResizeTransaction(source);
      return;
    }
    if (tx.releaseTimer !== null) {
      try { window.clearTimeout(tx.releaseTimer); } catch {}
    }
    if (forceRelease) {
      logScrollDiagnostic(`resize-anchor.release-without-restore source=${source} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
    } else if (terminalResetSettled && tx.mode === "follow-bottom") {
      if (isFollowBottomResetEmptyScreenSettled(tx, snapshot)) {
        refreshFollowBottomResetSingleScreen(source);
        logScrollDiagnostic(`resize-anchor.release-terminal-reset-bottom-single-screen source=${source} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      } else {
        forceRevealViewportAnchor(tx.anchor, `terminal-reset.${source}`);
        logScrollDiagnostic(`resize-anchor.release-terminal-reset-bottom source=${source} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      }
    } else if (readAnchorResetInvalidated) {
      try { syncViewportHeight(`terminal-reset-invalidated.${source}`); } catch {}
      logScrollDiagnostic(`resize-anchor.release-terminal-reset-invalidated source=${source} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    } else if (terminalResetSettled) {
      try { syncViewportHeight(`terminal-reset.${source}`); } catch {}
      logScrollDiagnostic(`resize-anchor.release-terminal-reset source=${source} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    } else if (tx.mode === "follow-bottom") {
      forceRevealViewportAnchor(tx.anchor, source);
    } else {
      try { syncViewportHeight(`release.${source}`); } catch {}
      const afterSyncSnapshot = readScrollSnapshot();
      const afterSyncDom = readDomScrollState();
      const target = afterSyncSnapshot ? resolveViewportAnchorTarget(tx.anchor, afterSyncSnapshot) : tx.anchor.viewportY;
      // 隐藏后滚动条没有布局，超时后只核对缓冲区的阅读行。
      const drifted = !afterSyncSnapshot
        || !isViewportAnchorRestored(tx.anchor, afterSyncSnapshot, target)
        || ((!txExpired || afterSyncDom?.clientHeight !== 0) && hasViewportMismatch(afterSyncSnapshot, afterSyncDom));
      if (drifted && !forceRelease) {
        logScrollDiagnostic(`resize-anchor.release-read-anchor.post-sync-drift source=${source} target=${target} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(afterSyncSnapshot)} ${formatDomScrollState(afterSyncDom)}`);
        scheduleViewportReconcile(source);
        waitViewportResizeTransaction(source);
        return;
      }
      logScrollDiagnostic(`resize-anchor.release-read-anchor source=${source} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
    }
    tx.anchor.marker?.dispose();
    viewportResizeTransaction = null;
    if (viewportReadAnchor === tx.anchor) viewportReadAnchor = null;
    logScrollDiagnostic(`resize-anchor.release source=${source} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(tx.anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
  }

  /**
   * 依据当前 buffer 视口捕获阅读锚点，用于输出重绘或窗口尺寸变化后恢复用户正在看的位置。
   * @param source 捕获来源
   */
  function captureViewportReadAnchor(source: string): ViewportReadAnchor | null {
    const snapshot = readScrollSnapshot();
    if (viewportResizeTransaction) {
      waitViewportResizeTransaction(source);
      logScrollDiagnostic(`resize-anchor.keep source=${source} reason=locked ${formatViewportResizeTransaction(viewportResizeTransaction)} existing=${formatViewportReadAnchor(viewportResizeTransaction.anchor)} current=${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return viewportResizeTransaction.anchor;
    }
    if (!snapshot || snapshot.baseY <= 0) return null;
    if (
      viewportReadAnchor
      && !viewportReadAnchor.isAtBottom
      && (
        snapshot.viewportY < viewportReadAnchor.viewportY - VIEWPORT_ROW_TOLERANCE
        || snapshot.baseY < viewportReadAnchor.baseY
      )
    ) {
      logScrollDiagnostic(`anchor.keep source=${source} reason=buffer-shrunk existing=${formatViewportReadAnchor(viewportReadAnchor)} current=${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return viewportReadAnchor;
    }
    if (snapshot.isAtBottom) {
      viewportReadAnchor = null;
      return null;
    }
    const anchor = createViewportReadAnchor(snapshot, source);
    viewportReadAnchor = anchor;
    logScrollDiagnostic(`anchor.capture source=${source} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
    return anchor;
  }

  /** 列数未变时，使用随历史淘汰自动前移的正文行号。 */
  function trackedViewportLine(anchor: ViewportReadAnchor): number | undefined {
    if (!anchor.marker || anchor.marker.isDisposed || term?.cols !== anchor.cols || term.buffer.active.type !== "normal") return;
    return anchor.marker.line;
  }

  /** 有准确的正文行号时，即使只缩小一行也要恢复到同一行。 */
  function isViewportAnchorRestored(anchor: ViewportReadAnchor, snapshot: TerminalScrollSnapshot, target: number): boolean {
    if (anchor.isAtBottom) return isViewportAtStrictBottom(snapshot);
    const tolerance = trackedViewportLine(anchor) === undefined ? VIEWPORT_ROW_TOLERANCE : 0;
    return Math.abs(snapshot.viewportY - target) <= tolerance;
  }

  /**
   * 根据当前 buffer 长度计算锚点应恢复到的 viewportY。
   * @param anchor 阅读锚点
   * @param snapshot 当前滚动快照
   */
  function resolveViewportAnchorTarget(
    anchor: ViewportReadAnchor,
    snapshot: TerminalScrollSnapshot,
  ): number {
    const baseY = Math.max(0, snapshot.baseY);
    if (anchor.isAtBottom) return baseY;
    const currentCols = term?.cols || 0;
    if (!anchor.cols || !currentCols || anchor.cols === currentCols) {
      return Math.max(0, Math.min(baseY, trackedViewportLine(anchor) ?? Math.round(anchor.viewportY)));
    }
    return Math.max(0, Math.min(baseY, Math.round(baseY * anchor.ratio)));
  }

  /**
   * 尝试恢复阅读锚点，成功恢复或锚点过期时返回 true。
   * @param source 触发来源
   */
  function tryRestoreViewportReadAnchor(source: string): boolean {
    const anchor = viewportReadAnchor || viewportResizeTransaction?.anchor || null;
    if (!anchor || !term) return false;
    if (viewportResizeTransaction?.anchor === anchor && viewportReadAnchor !== anchor) viewportReadAnchor = anchor;
    if (isViewportUserScrollActive()) return false;
    const tx = viewportResizeTransaction && viewportResizeTransaction.anchor === anchor ? viewportResizeTransaction : null;
    const txExpired = !!tx && nowMs() - tx.startedAt > VIEWPORT_RESIZE_ANCHOR_TTL_MS;
    const txCanExpire = !!tx && canExpireViewportResizeTransaction(tx);
    const age = nowMs() - anchor.createdAt;
    if (age > VIEWPORT_ANCHOR_TTL_MS) {
      if (tx && !txExpired) {
        waitViewportResizeTransaction(source);
      } else if (!tx) {
        logScrollDiagnostic(`anchor.drop source=${source} reason=expired age=${Math.round(age)} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
        viewportReadAnchor = null;
        return true;
      }
    }
    const snapshot = readScrollSnapshot();
    observeViewportResizeBaseY(snapshot);
    if (!snapshot) {
      if (txCanExpire) releaseViewportResizeTransaction(`expired.no-snapshot.${source}`);
      else if (tx) waitViewportResizeTransaction(source);
      return false;
    }
    if (!anchor.isAtBottom && !tx && snapshot.baseY >= anchor.baseY) {
      // 历史满后 xterm 会随淘汰行数前移视口，停滚后写回旧行号反而会挪走正在读的正文。
      const trimmed = snapshot.baseY === term.options.scrollback && snapshot.viewportY < anchor.viewportY
        && term.cols === anchor.cols && term.rows === anchor.rows;
      if (trimmed || Math.abs(snapshot.viewportY - anchor.viewportY) <= VIEWPORT_ROW_TOLERANCE) {
        viewportReadAnchor = null;
        return true;
      }
    }
    const rebuildReason = tx ? getViewportResizeRebuildReason(snapshot) : null;
    if (tx && rebuildReason) {
      if (txCanExpire) {
        logScrollDiagnostic(`resize-anchor.stalled source=${source} reason=${rebuildReason} action=expire ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
        releaseViewportResizeTransaction(`stalled-expired.${source}`);
        return true;
      }
      waitViewportResizeTransaction(source);
      logScrollDiagnostic(`resize-anchor.wait source=${source} reason=${rebuildReason} ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return false;
    }
    if (tx && isViewportResizeTerminalResetSettled(tx, snapshot)) {
      releaseViewportResizeTransaction(`terminal-reset.${source}`);
      return true;
    }
    const anchorWaitReason = getViewportReadAnchorWaitReason(anchor, snapshot);
    if (anchorWaitReason) {
      if (tx && txCanExpire) {
        logScrollDiagnostic(`resize-anchor.stalled source=${source} reason=${anchorWaitReason} action=expire ${formatViewportResizeTransaction(tx)} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
        releaseViewportResizeTransaction(`stalled-expired.${source}`);
        return true;
      }
      if (tx) waitViewportResizeTransaction(source);
      scheduleViewportReconcile(source);
      logScrollDiagnostic(`${tx ? "resize-anchor" : "anchor"}.wait source=${source} reason=${anchorWaitReason} ${tx ? formatViewportResizeTransaction(tx) : formatPendingWriteState()} anchor=${formatViewportReadAnchor(anchor)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return false;
    }
    const target = resolveViewportAnchorTarget(anchor, snapshot);
    const restored = isViewportAnchorRestored(anchor, snapshot, target);
    if (restored) {
      if (anchor.isAtBottom) {
        try { syncFollowBottomDomScrollbar(`anchor-settled.${source}`); } catch {}
      }
      logScrollDiagnostic(`${tx ? "resize-anchor" : "anchor"}.restore.skip source=${source} reason=settled target=${target} diff=${Math.round(Math.abs(snapshot.viewportY - target))} strictBottom=${isViewportAtStrictBottom(snapshot) ? "1" : "0"} ${tx ? formatViewportResizeTransaction(tx) : formatPendingWriteState()} anchor=${formatViewportReadAnchor(anchor)} current=${formatScrollSnapshot(snapshot)} ${formatDomScrollState(readDomScrollState())}`);
      if (tx) {
        if (txExpired && canReleaseViewportResizeTransaction()) releaseViewportResizeTransaction(`settled-expired.${source}`);
        else waitViewportResizeTransaction(source);
        return true;
      }
      viewportReadAnchor = null;
      return true;
    }
    try {
      allowProgrammaticViewportScroll(2);
      if (anchor.isAtBottom) term.scrollToBottom();
      else term.scrollToLine(target);
      try { syncViewportHeight(`anchor.${source}`); } catch {}
      if (anchor.isAtBottom) syncFollowBottomDomScrollbar(`anchor.${source}`);
      const after = readScrollSnapshot();
      logScrollDiagnostic(`${tx ? "resize-anchor" : "anchor"}.restore source=${source} target=${target} ${tx ? formatViewportResizeTransaction(tx) : formatPendingWriteState()} anchor=${formatViewportReadAnchor(anchor)} before=${formatScrollSnapshot(snapshot)} after=${formatScrollSnapshot(after)} ${formatDomScrollState(readDomScrollState())}`);
      if (tx) {
        tx.restoreCount += 1;
        if (txExpired && canReleaseViewportResizeTransaction()) releaseViewportResizeTransaction(`restored-expired.${source}`);
        else waitViewportResizeTransaction(source);
      } else {
        viewportReadAnchor = null;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 读取 xterm 换算滚动位置时使用的行高。
   */
  function readTerminalLineHeightPx(): number {
    try {
      const core: any = (term as any)?._core;
      // CSS 行高由取整后的画布高度反推，长历史下累积误差会把正文推移数行。
      const rowHeight = core?.viewport?._currentRowHeight;
      if (Number.isFinite(rowHeight) && rowHeight > 0) return rowHeight;
      const cellHeight = core?._renderService?.dimensions?.css?.cell?.height;
      if (Number.isFinite(cellHeight) && cellHeight > 0) return cellHeight;
    } catch {}
    const dom = readDomScrollState();
    const snapshot = readScrollSnapshot();
    if (dom && snapshot && snapshot.baseY > 0 && dom.maxScrollTop > 0) {
      const guessed = dom.maxScrollTop / snapshot.baseY;
      if (guessed && isFinite(guessed) && guessed > 0) return guessed;
    }
    return 0;
  }

  /**
   * 判断 DOM 滚动条投影是否已经偏离 xterm buffer 视口。
   * @param snapshot xterm buffer 滚动快照
   * @param dom DOM viewport 滚动度量
   */
  function hasViewportMismatch(
    snapshot: TerminalScrollSnapshot | null | undefined,
    dom: TerminalDomScrollState | null | undefined,
  ): boolean {
    if (!snapshot || !dom) return false;
    const lineHeight = readTerminalLineHeightPx();
    if (!lineHeight || !isFinite(lineHeight) || lineHeight <= 0) return false;
    const domViewportY = Math.round(dom.scrollTop / lineHeight);
    return Math.abs(domViewportY - snapshot.viewportY) > VIEWPORT_ROW_TOLERANCE;
  }

  /**
   * 把 DOM viewport 重新对齐到 xterm 当前 buffer 视口，避免浏览器 clamp 后反向污染 ydisp。
   * @param source 触发来源
   */
  function scheduleViewportReconcile(source: string): void {
    if (!term || !container) return;
    viewportReconcilePendingFrames = Math.max(
      viewportReconcilePendingFrames,
      viewportReadAnchor ? VIEWPORT_ANCHOR_RESTORE_FRAMES : VIEWPORT_RECONCILE_FRAMES,
    );
    if (viewportReconcileRaf !== null) return;
    /**
     * 执行单帧 viewport 对齐。
     */
    const run = () => {
      viewportReconcileRaf = null;
      if (!term || !container || viewportReconcilePendingFrames <= 0) return;
      if (isViewportUserScrollActive()) {
        if (!viewportReadAnchor) {
          viewportReconcilePendingFrames = 0;
          return;
        }
        try { viewportReconcileRaf = window.requestAnimationFrame(run); } catch { viewportReconcileRaf = null; }
        return;
      }
      viewportReconcilePendingFrames -= 1;
      const beforeSnapshot = readScrollSnapshot();
      const beforeDom = readDomScrollState();
      try { syncViewportHeight(`reconcile.${source}`); } catch {}
      const hadAnchor = !!viewportReadAnchor;
      tryRestoreViewportReadAnchor(source);
      const afterSnapshot = readScrollSnapshot();
      const afterDom = readDomScrollState();
      if (!viewportReadAnchor && hasViewportMismatch(afterSnapshot, afterDom)) {
        syncScrollbarToSnapshot(afterSnapshot, `reconcile.${source}`);
      }
      const finalSnapshot = readScrollSnapshot();
      const finalDom = readDomScrollState();
      if (hasViewportMismatch(finalSnapshot, finalDom) || hasDomScrollDelta(beforeDom, finalDom) || hadAnchor) {
        logScrollDiagnostic(`viewport.reconcile source=${source} framesLeft=${viewportReconcilePendingFrames} anchorPending=${viewportReadAnchor ? "1" : "0"} before=${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)} after=${formatScrollSnapshot(finalSnapshot)} ${formatDomScrollState(finalDom)}`);
      }
      // 恢复锚点时可能已同步登记了下一帧。
      if (viewportReconcilePendingFrames > 0 && viewportReconcileRaf === null) {
        try { viewportReconcileRaf = window.requestAnimationFrame(run); } catch { viewportReconcileRaf = null; }
      }
    };
    try { viewportReconcileRaf = window.requestAnimationFrame(run); } catch { viewportReconcileRaf = null; }
  }

  /**
   * 中文说明：判断两次 DOM 滚动度量是否存在值得记录的差异。
   */
  const hasDomScrollDelta = (
    before: TerminalDomScrollState | null | undefined,
    after: TerminalDomScrollState | null | undefined,
  ): boolean => {
    if (!before || !after) return !!before !== !!after;
    return Math.abs(before.scrollTop - after.scrollTop) > 1
      || Math.abs(before.scrollHeight - after.scrollHeight) > 1
      || Math.abs(before.clientHeight - after.clientHeight) > 1
      || Math.abs(before.maxScrollTop - after.maxScrollTop) > 1;
  };

  /**
   * 中文说明：按事件源记录一次当前滚动状态。
   */
  const logCurrentScrollState = (source: string, extra = ""): void => {
    if (!dbgEnabled()) return;
    const suffix = extra ? ` ${extra}` : "";
    logScrollDiagnostic(`${source} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}${suffix}`);
  };

  /**
   * 中文说明：安装 DOM viewport 滚动监听，捕获用户滚动、程序写 scrollTop 与浏览器锚点修正产生的实际结果。
   */
  const installViewportScrollDebugListener = (): void => {
    try { removeViewportScrollDebugListener?.(); } catch {}
    removeViewportScrollDebugListener = null;
    if (!container) return;
    try {
      const viewport = container.querySelector(".xterm-viewport") as HTMLDivElement | null;
      if (!viewport) return;
      const host = container;
      const onUserScrollIntent = () => {
        try { markViewportUserScroll("viewport.input"); } catch {}
        viewportReadAnchor = null;
      };
      const onWheelIntent = (event: WheelEvent) => {
        try { markViewportUserScroll("wheel"); } catch {}
        viewportReadAnchor = null;
        if (!event.deltaY || event.shiftKey || term?.buffer.active.type !== "normal" || term.modes?.mouseTrackingMode !== "none") return;
        const view = (term as any)._core?.viewport;
        // 标记用掉后，新输出仍可能排队刷新滚动条。无待刷新帧时保留同帧前一格的位移。
        if (typeof view?.syncScrollArea !== "function" || (!view._ignoreNextScrollEvent && view._refreshAnimationFrame == null)) return;
        view.syncScrollArea(true);
        view._ignoreNextScrollEvent = false;
      };
      const onPointerDownIntent = (event: PointerEvent) => {
        try { markViewportPointerDragStart("pointerdown", event, viewport); } catch {}
      };
      const onPointerEndIntent = () => {
        try { markViewportPointerDragEnd("pointerup"); } catch {}
      };
      const onPointerCancelIntent = () => {
        try { markViewportPointerDragEnd("pointercancel"); } catch {}
      };
      const onViewportScroll = () => {
        const state = readDomScrollState();
        if (!state) return;
        const now = nowMs();
        const previousTop = lastViewportScrollTop;
        const previousMaxTop = lastViewportScrollMaxTop;
        const changed = previousTop === null || Math.abs(state.scrollTop - previousTop) > 1;
        if (!changed && now - lastViewportScrollLogAt < 160) return;
        lastViewportScrollLogAt = now;
        lastViewportScrollTop = state.scrollTop;
        lastViewportScrollMaxTop = state.maxScrollTop;
        const snapshot = readScrollSnapshot();
        if (changed && isViewportPointerDragActive(now)) {
          viewportPointerDragScrolled = true;
          markViewportUserScroll("pointer-drag", VIEWPORT_SCROLLBAR_DRAG_INTENT_WINDOW_MS);
          logScrollDiagnostic(`dom.scroll.pointer-drag prevTop=${previousTop === null ? "n/a" : Math.round(previousTop)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(state)}`);
          return;
        }
        const accepted = canAcceptViewportDomScroll();
        if (changed && wakeViewportBottomFollowOnDrift("dom.scroll", snapshot, state)) {
          logScrollDiagnostic(`dom.scroll.bottom-follow prevTop=${previousTop === null ? "n/a" : Math.round(previousTop)} accepted=${accepted ? "1" : "0"} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(state)}`);
          return;
        }
        if (viewportResizeTransaction && hasViewportMismatch(snapshot, state)) {
          logScrollDiagnostic(`dom.scroll.ignored prevTop=${previousTop === null ? "n/a" : Math.round(previousTop)} reason=resize-transaction ${formatViewportResizeTransaction(viewportResizeTransaction)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(state)}`);
          return;
        }
        if (!accepted && shouldInferViewportUserScrollFromDom(snapshot, state, changed, accepted, previousTop, previousMaxTop)) {
          markViewportUserScroll("dom.scroll", VIEWPORT_SCROLLBAR_DRAG_INTENT_WINDOW_MS);
          logScrollDiagnostic(`dom.scroll.infer-user prevTop=${previousTop === null ? "n/a" : Math.round(previousTop)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(state)}`);
          return;
        }
        if (!accepted && hasViewportMismatch(snapshot, state)) {
          logScrollDiagnostic(`dom.scroll.ignored prevTop=${previousTop === null ? "n/a" : Math.round(previousTop)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(state)}`);
          return;
        }
        logScrollDiagnostic(`dom.scroll prevTop=${previousTop === null ? "n/a" : Math.round(previousTop)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(state)}`);
      };
      try { host.addEventListener("wheel", onWheelIntent, { passive: true, capture: true }); } catch {}
      viewport.addEventListener("wheel", onUserScrollIntent, { passive: true });
      viewport.addEventListener("pointerdown", onPointerDownIntent, true);
      window.addEventListener("pointerup", onPointerEndIntent, true);
      window.addEventListener("pointercancel", onPointerCancelIntent, true);
      window.addEventListener("blur", onPointerCancelIntent, true);
      viewport.addEventListener("touchstart", onUserScrollIntent, { passive: true });
      viewport.addEventListener("scroll", onViewportScroll, { passive: true });
      removeViewportScrollDebugListener = () => {
        try { host.removeEventListener("wheel", onWheelIntent, true); } catch {}
        try { viewport.removeEventListener("wheel", onUserScrollIntent); } catch {}
        try { viewport.removeEventListener("pointerdown", onPointerDownIntent, true); } catch {}
        try { window.removeEventListener("pointerup", onPointerEndIntent, true); } catch {}
        try { window.removeEventListener("pointercancel", onPointerCancelIntent, true); } catch {}
        try { window.removeEventListener("blur", onPointerCancelIntent, true); } catch {}
        try { viewport.removeEventListener("touchstart", onUserScrollIntent); } catch {}
        try { viewport.removeEventListener("scroll", onViewportScroll); } catch {}
      };
      logCurrentScrollState("dom.scroll.listener-ready");
    } catch {}
  };

  /**
   * 中文说明：记录 xterm buffer 滚动事件，限频避免长输出时 perf.log 被刷爆。
   * 每滚动一行都会触发，返回本次读到的快照供调用方复用，避免重复读取 DOM。
   */
  const logBufferScrollEvent = (): TerminalScrollSnapshot | null => {
    const snapshot = readScrollSnapshot();
    if (!snapshot) return null;
    const dom = readDomScrollState();
    rememberViewportBottomEvidence(snapshot, dom);
    wakeViewportBottomFollowOnDrift("buffer.scroll", snapshot, dom);
    const now = nowMs();
    const previousY = lastBufferViewportY;
    const changed = previousY === null || Math.abs(snapshot.viewportY - previousY) > 0.1;
    if (!changed && now - lastBufferScrollLogAt < 250) return snapshot;
    lastBufferScrollLogAt = now;
    lastBufferViewportY = snapshot.viewportY;
    if (dbgEnabled())
      logScrollDiagnostic(`buffer.scroll prevY=${previousY === null ? "n/a" : Math.round(previousY)} ${formatScrollSnapshot(snapshot)} ${formatDomScrollState(dom)}`);
    scheduleViewportReconcile("buffer.scroll");
    return snapshot;
  };

  /**
   * 中文说明：读取指定绝对行所在的逻辑行，并自动合并 wrap 后续行。
   * @param buf xterm 当前活动缓冲区
   * @param anchorAbsY 逻辑行中的任意绝对行号
   * @returns 逻辑行范围与文本；不可读时返回 null
   */
  const readLogicalLineAt = (
    buf: any,
    anchorAbsY: number,
    physical = false,
  ): { startAbsY: number; endAbsY: number; text: string } | null => {
    try {
      const len = Number(buf?.length || 0);
      if (!(len > 0)) return null;
      let startAbsY = Math.max(0, Math.min(Math.floor(anchorAbsY), len - 1));
      while (!physical && startAbsY > 0) {
        const line = buf.getLine?.(startAbsY);
        if (!line?.isWrapped) break;
        startAbsY -= 1;
      }
      let endAbsY = startAbsY;
      while (!physical && endAbsY + 1 < len) {
        const next = buf.getLine?.(endAbsY + 1);
        if (!next?.isWrapped) break;
        endAbsY += 1;
      }
      let out = "";
      for (let y = startAbsY; y <= endAbsY; y++) {
        const current = buf.getLine?.(y);
        if (!current) continue;
        const next = buf.getLine?.(y + 1);
        const isWrappedNext = !!(next && next.isWrapped);
        // Windows 模式缩窄后仍保留屏外旧单元格，按屏幕行读输入框时只取当前可见列。
        out += current.translateToString(!isWrappedNext, 0, physical ? term?.cols : undefined);
      }
      return { startAbsY, endAbsY, text: out };
    } catch {
      return null;
    }
  };

  /**
   * 中文说明：读取光标附近若干逻辑行的文本快照。
   * @param options.linesBefore 光标所在逻辑行之前额外读取的逻辑行数
   * @param options.linesAfter 光标所在逻辑行之后额外读取的逻辑行数
   * @param options.maxChars 返回文本允许的最大字符数（超出时仅保留尾部）
   * @returns 光标附近的逻辑文本快照；不可读时返回 null
   */
  const readCursorTextSnapshot = (
    options?: TerminalCursorTextSnapshotOptions,
  ): TerminalCursorTextSnapshot | null => {
    if (!term) return null;
    try {
      const buf: any = (term as any)?.buffer?.active;
      if (!buf) return null;
      const len = Number(buf.length || 0);
      if (!(len > 0)) return null;
      const linesBefore = Math.max(0, Math.floor(Number(options?.linesBefore) || 0));
      const linesAfter = Math.max(0, Math.floor(Number(options?.linesAfter) || 0));
      const maxChars = Math.max(64, Math.floor(Number(options?.maxChars) || 4096));
      const cursorAbsY = Math.max(
        0,
        Math.min(Number(buf.baseY || 0) + Number(buf.cursorY || 0), len - 1),
      );
      const current = readLogicalLineAt(buf, cursorAbsY, options?.physicalLines);
      if (!current) return null;

      const entries: Array<{ startAbsY: number; endAbsY: number; text: string }> = [current];
      let probeAbsY = current.startAbsY - 1;
      for (let i = 0; i < linesBefore && probeAbsY >= 0; i++) {
        const previous = readLogicalLineAt(buf, probeAbsY, options?.physicalLines);
        if (!previous) break;
        entries.unshift(previous);
        probeAbsY = previous.startAbsY - 1;
      }
      probeAbsY = current.endAbsY + 1;
      for (let i = 0; i < linesAfter && probeAbsY < len; i++) {
        const next = readLogicalLineAt(buf, probeAbsY, options?.physicalLines);
        if (!next) break;
        entries.push(next);
        probeAbsY = next.endAbsY + 1;
      }

      // 只核对提示符后当前可见行。光标也能被移到真草稿开头，不能单看位置。
      let tailStyle: "dim" | "gray" | undefined;
      const boxed = buf.cursorX === 6 && /^  │ [>❯] \S.*│\s*$/.test(current.text);
      if (options?.physicalLines && (boxed || buf.cursorX === 2 && /^[>❯›»]\s\S/.test(current.text))) {
        const row = buf.getLine(cursorAbsY);
        for (let x = buf.cursorX; x < term.cols; x++) {
          const cell = row.getCell(x);
          if (!cell?.getChars().trim()) continue;
          // Grok 全屏建议全为灰色斜体，右边框不属于正文。
          if (boxed) {
            if (x === term.cols - 3 && cell.getChars() === "│") break;
            if (!cell.isItalic() || !cell.isFgRGB() || cell.getFgColor() !== 0x808080) {
              tailStyle = undefined;
              break;
            }
            tailStyle = "gray";
            continue;
          }
          // Claude 重绘时反色光标会覆盖首字的暗色，余下仍须有可见灰字。
          if (x === buf.cursorX && cell.isInverse()) continue;
          // Antigravity 使用色板 8，不能与 Claude、Codex 的暗色建议混用。
          const style = cell.isDim() ? "dim" : cell.isFgPalette() && cell.getFgColor() === 8 ? "gray" : undefined;
          if (!style || tailStyle && tailStyle !== style) {
            tailStyle = undefined;
            break;
          }
          tailStyle = style;
        }
      }
      const lines = entries.map((entry) => entry.text);
      let text = lines.join("\n");
      if (text.length > maxChars) text = text.slice(-maxChars);
      return {
        bufferType: String(buf.type || ""),
        cursorX: buf.cursorX,
        cursorTailDim: tailStyle === "dim",
        cursorTailGray: tailStyle === "gray",
        cursorAbsY,
        startAbsY: entries[0]?.startAbsY ?? current.startAbsY,
        endAbsY: entries[entries.length - 1]?.endAbsY ?? current.endAbsY,
        lines,
        text,
      };
    } catch {
      return null;
    }
  };

  let codexTranscriptJump: boolean | undefined;

  /** 引擎自管历史时，通过原有输入链路跳转端点，不改变终端输入焦点。 */
  const scrollTranscriptBoundary = (action: "top" | "bottom", allowOtherProviders = true): boolean => {
    const buffer = term?.buffer.active;
    if (!term || buffer?.type !== "alternate") return false;
    const providerId = options?.getProviderId?.();
    if (providerId !== "codex" && providerId !== "claude"
      && (!allowOtherProviders || (providerId !== "gemini" && providerId !== "antigravity"))) return false;
    if (providerId === "codex") {
      if (codexTranscriptJump === false) return false;
      // 界面按屏幕行定位输入框，合并折行会把输入框和上一行的边框拼到一起。
      const lines = Array.from({ length: term.rows }, (_, row) => buffer.getLine(row)?.translateToString(true) ?? "");
      if (!isCodexOwnedTranscriptScreen(
        buffer.type, term.modes.mouseTrackingMode, lines.join("\n"), lines[buffer.cursorY], codexTranscriptJump,
      )) return false;
    }
    markViewportUserScroll(`${providerId}.${action}`);
    term.input(action === "top" ? "\x1b[1;5H" : "\x1b[1;5F", true);
    return true;
  };

  /**
   * 中文说明：将 DOM 滚动条位置与 xterm 缓冲区视图对齐。
   *
   * 设计目标
   * - 修复在 `display:none`/标签切换等场景下，出现“内容位置正确但滚动条滑块位置错误”的偶发不一致。
   *
   * 注意事项
   * - 该函数不调用 `scrollToBottom/scrollToLine`，不主动改变缓冲区视图（避免干扰用户的滚动/拖拽）。
   */
  const syncScrollbarToSnapshot = (snapshot?: TerminalScrollSnapshot | null, tag = "sync") => {
    if (!term || !container) return;
    if (viewportBottomFollowRequest) {
      logScrollDiagnostic(`scrollbar.skip tag=${tag} reason=bottom-follow snapshot=${formatScrollSnapshot(snapshot ?? null)} current=${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      touchViewportBottomFollow(`scrollbar.${tag}`);
      return;
    }
    if (viewportResizeTransaction) {
      logScrollDiagnostic(`scrollbar.skip tag=${tag} reason=resize-transaction snapshot=${formatScrollSnapshot(snapshot ?? null)} current=${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      return;
    }
    const current = readStableScrollSnapshot();
    if (!current || current.baseY <= 0) {
      logScrollDiagnostic(`scrollbar.skip tag=${tag} reason=unstable-current snapshot=${formatScrollSnapshot(snapshot ?? null)} current=${formatScrollSnapshot(current)} last=${formatScrollSnapshot(lastScrollSnapshot)} ${formatDomScrollState(readDomScrollState())}`);
      return;
    }
    const effective = current;
    if (!effective) return;
    const beforeDom = readDomScrollState();

    // 先同步 scrollArea，确保 viewport.scrollHeight 可靠
    try { syncViewportHeight(`scrollbar.${tag}`); } catch {}

    try {
      const viewport = container.querySelector(".xterm-viewport") as HTMLDivElement | null;
      if (!viewport) return;

      const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      const viewportY = Math.max(0, Number(effective.viewportY || 0));
      const perLinePx = readTerminalLineHeightPx();
      if (!perLinePx) return;

      const target = Math.round(viewportY * perLinePx);
      const clamped = Math.max(0, Math.min(target, maxScrollTop));
      // 仅在差异明显时写入，避免频繁写 scrollTop 导致抖动
      if (Math.abs((viewport.scrollTop || 0) - clamped) > 1) {
        logScrollDiagnostic(`scrollbar.write tag=${tag} target=${clamped} perLine=${perLinePx.toFixed(3)} effective=${formatScrollSnapshot(effective)} current=${formatScrollSnapshot(current)} before=${formatDomScrollState(beforeDom)}`);
        allowProgrammaticViewportScroll();
        viewport.scrollTop = clamped;
        logCurrentScrollState(`scrollbar.after-write tag=${tag}`);
      } else if (tag.startsWith("restore")) {
        logScrollDiagnostic(`scrollbar.keep tag=${tag} target=${clamped} effective=${formatScrollSnapshot(effective)} current=${formatScrollSnapshot(current)} before=${formatDomScrollState(beforeDom)} after=${formatDomScrollState(readDomScrollState())}`);
      }
    } catch {}

    lastScrollSnapshot = readStableScrollSnapshot();
  };

  const applyAppearanceToTerminal = (next: TerminalAppearance) => {
    appearance = next;
    if (!term) return;
    const palette = getTerminalTheme(next.theme).palette;
    let fontApplied = false;
    try {
      const setOption = (term as any).setOption;
      if (typeof setOption === "function") {
        setOption.call(term, "fontFamily", appearance.fontFamily);
        setOption.call(term, "fontSize", appearance.fontSize);
        fontApplied = true;
      }
    } catch {}
    if (!fontApplied) {
      try {
        const opts: any = (term as any).options;
        if (opts && typeof opts === "object") {
          opts.fontFamily = appearance.fontFamily;
          opts.fontSize = appearance.fontSize;
        }
      } catch {}
    }
    let themeApplied = false;
    try {
      const setOption = (term as any).setOption;
      if (typeof setOption === "function") {
        setOption.call(term, "theme", palette);
        themeApplied = true;
      }
    } catch {}
    if (!themeApplied) {
      try {
        const opts: any = (term as any).options;
        if (opts && typeof opts === "object") {
          opts.theme = palette;
        }
      } catch {}
    }
    // 字体或字号变化后的行列由 TerminalManager 统一提交，避免本地先于 PTY 重排。
    try { term.refresh(0, term.rows - 1); } catch {}
  };
  const logFocus = (state: "focus" | "blur") => {
    if (!dbgEnabled()) return;
    try { (window as any).host?.utils?.perfLog?.(`[adapter] xterm.${state}`); } catch {}
  };
  // 关键：标签页切换后强制同步滚动区域高度，避免滚轮无法滚至底部
  const syncViewportHeight = (tag: string) => {
    if (!term) return;
    const beforeDom = readDomScrollState();
    const beforeSnapshot = readScrollSnapshot();
    const rebuildReason = getViewportResizeRebuildReason(beforeSnapshot);
    const resizeTx = viewportResizeTransaction;
    const allowResetSingleScreenSync = !!resizeTx
      && rebuildReason === "empty-buffer"
      && canSyncFollowBottomResetSingleScreen(resizeTx, beforeSnapshot);
    if (rebuildReason && resizeTx && !allowResetSingleScreenSync) {
      waitViewportResizeTransaction(tag);
      logScrollDiagnostic(`viewport.sync.skip tag=${tag} reason=${rebuildReason} anchor=${formatViewportReadAnchor(resizeTx.anchor)} before=${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)} after=${formatDomScrollState(readDomScrollState())}`);
      return;
    }
    try {
      const core: any = (term as any)?._core;
      const viewport = core?.viewport;
      if (viewport && typeof viewport.syncScrollArea === "function") {
        viewport.syncScrollArea(true);
        const afterDom = readDomScrollState();
        const afterSnapshot = readScrollSnapshot();
        rememberViewportBottomEvidence(afterSnapshot, afterDom);
        if (hasDomScrollDelta(beforeDom, afterDom) || tag.startsWith("scrollbar") || tag === "fitAndPin") {
          logScrollDiagnostic(`viewport.sync tag=${tag} before=${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)} after=${formatScrollSnapshot(afterSnapshot)} ${formatDomScrollState(afterDom)}`);
        }
        if (allowResetSingleScreenSync && resizeTx) {
          refreshFollowBottomResetSingleScreenDuringTransaction(resizeTx, tag);
        }
        if (dbgEnabled()) {
          try {
            (window as any).host?.utils?.perfLog?.(`[adapter] viewport.sync tag=${tag}`);
          } catch {}
        }
      }
    } catch (err) {
      if (dbgEnabled()) {
        try { (window as any).host?.utils?.perfLog?.(`[adapter] viewport.sync.error tag=${tag} err=${(err as Error)?.message || err}`); } catch {}
      }
    }
  };

  // 精确 fit 并将容器高度钉在“整行像素”，消除半行余数导致的上下偏移
  const fitAndPin = (forceRefresh = true): { cols: number; rows: number } => {
    if (!term || !fitAddon || !container) return { cols: 0, rows: 0 };
    touchViewportBottomFollow("fitAndPin");
    promoteViewportResizeTransactionToBottomFollow("fitAndPin");
    try {
      const rect0 = container.getBoundingClientRect();
      const parentEl = container.parentElement;
      const parentRect0 = parentEl?.getBoundingClientRect() || null;
      // 缩小时以父容器尺寸为准，避免被上一次“钉住高度”干扰
      const hostW0 = parentRect0 ? parentRect0.width : rect0.width;
      const hostH0 = parentRect0 ? parentRect0.height : rect0.height;
      const before = { cols: term.cols, rows: term.rows };
      dlog(
        `[adapter] fit.start hostWH=${Math.round(hostW0)}x${Math.round(hostH0)} before=${before.cols}x${before.rows}`
      );
      logScrollDiagnostic(`fit.start host=${Math.round(hostW0)}x${Math.round(hostH0)} before=${before.cols}x${before.rows} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);

      // 若宿主高度为 0 或被隐藏，则跳过本次 fit/pin，避免产生 11x6 等异常度量
      try {
        const style = window.getComputedStyle(container);
        const hiddenSelf = style.display === "none" || style.visibility === "hidden";
        let hidden = hiddenSelf;
        if (!hidden && parentEl) {
          try {
            const parentStyle = window.getComputedStyle(parentEl);
            hidden = parentStyle.display === "none" || parentStyle.visibility === "hidden";
          } catch {}
        }
        const zero = hostH0 <= 1 || hostW0 <= 1;
        if (hidden || zero) {
          dlog(
            `[adapter] fit.skip hiddenOrZero hidden=${hidden} host=${Math.round(hostW0)}x${Math.round(hostH0)}`
          );
          logScrollDiagnostic(`fit.skip hidden=${hidden ? "1" : "0"} host=${Math.round(hostW0)}x${Math.round(hostH0)} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
          if (forceRefresh) try { term.refresh(0, term.rows - 1); } catch {}
          return { cols: term.cols, rows: term.rows };
        }
      } catch {}
      // 第一次 fit：拿到初步行列与 cell 尺寸
      fitAddon.fit();

      // 读取 cell 高度（CSS 像素）——使用 xterm 内部渲染服务的度量
      // 说明：这里访问 _core 属于非公开属性，但这是目前获取精确 cell 尺寸的稳定方式。
      const core: any = (term as any)?._core;
      const dims = core?._renderService?.dimensions?.css?.cell || {};
      const cellH = Number(dims?.height || 0);
      const cellW = Number(dims?.width || 0);
      if (!cellH || !isFinite(cellH)) {
        dlog(`[adapter] fit.noCellH rows=${term.rows} cols=${term.cols}`);
        logScrollDiagnostic(`fit.noCellH size=${term.cols}x${term.rows} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
        if (forceRefresh) try { term.refresh(0, term.rows - 1); } catch {}
        return { cols: term.cols, rows: term.rows };
      }

      if (pinDisabled()) {
        // 调试开关：禁用“整行钉死”，仅执行常规 fit
        fitAddon.fit();
        dlog(`[adapter] dims cell=${cellW.toFixed(2)}x${cellH.toFixed(2)} dpr=${(window.devicePixelRatio||1).toFixed(2)}`);
        logScrollDiagnostic(`fit.pinDisabled cell=${cellW.toFixed(2)}x${cellH.toFixed(2)} after=${term.cols}x${term.rows} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
        if (forceRefresh) try { term.refresh(0, term.rows - 1); } catch {}
        dlog(`[adapter] fit.pinDisabled after=${term.cols}x${term.rows}`);
        return { cols: term.cols, rows: term.rows };
      }

      // 宿主可用像素高度；取整去掉小数抖动
      const rect = container.getBoundingClientRect();
      const parentRect = parentEl?.getBoundingClientRect() || null;
      // 真正可用的宿主尺寸：优先使用父容器尺寸
      const hostWidth = parentRect ? parentRect.width : rect.width;
      const hostHeight = parentRect ? parentRect.height : rect.height;
      const hostH = Math.max(0, Math.floor(hostHeight));
      
      // 计算整行数，并确保终端容器高度与宿主一致（px -> 100%），再按整数行/列重算
      const rows = Math.max(2, Math.floor(hostH / cellH));
      const pinnedPx = Math.max(0, Math.round(rows * cellH));
      // 旧版本通过将容器直接钉死为 pinnedPx，导致宿主剩余几像素的空隙。这里统一改为 100%，
      // 既保留整数行策略，又让滚动条视觉上贴合底边。
      if ((container.style.height || "").trim() !== "100%") {
        container.style.height = "100%";
      }

      // 第二次 fit：让 xterm 按钉死后的高度重新计算网格
      fitAddon.fit();
      dlog(
        `[adapter] fit.pinned cell=${cellW.toFixed(2)}x${cellH.toFixed(2)} host=${Math.round(hostWidth)}x${hostH} rows=${rows} pinnedPx=${pinnedPx} after=${term.cols}x${term.rows}`
      );
      logScrollDiagnostic(`fit.pinned cell=${cellW.toFixed(2)}x${cellH.toFixed(2)} host=${Math.round(hostWidth)}x${hostH} rows=${rows} pinnedPx=${pinnedPx} after=${term.cols}x${term.rows} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      // 低版本 Windows：尝试一次“临时关闭 windowsMode + 列宽轻抖动”的降级重排
      try {
        if (legacyWinNeedsReflowHack && term && term.cols) {
          const need = legacyLastCols !== term.cols;
          if (need) {
            const targetCols = term.cols;
            const prevMode = !!((term as any)?.options?.windowsMode);
            dlog(`[adapter] legacy.reflow try build=${legacyWinBuild} targetCols=${targetCols}`);
            logScrollDiagnostic(`legacy.reflow.try build=${legacyWinBuild} targetCols=${targetCols} ${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
            try {
              (term as any).options = { windowsMode: false } as any;
              try { (term as any).resize(Math.max(2, targetCols - 1), term.rows); } catch {}
              try { (term as any).resize(targetCols, term.rows); } catch {}
            } catch {} finally {
              try { (term as any).options = { windowsMode: prevMode } as any; } catch {}
            }
            legacyLastCols = targetCols;
          }
        }
      } catch {}
      if (forceRefresh) try { term.refresh(0, term.rows - 1); } catch {}
      syncViewportHeight("fitAndPin");
      tryRestoreViewportReadAnchor("fitAndPin");
      scheduleViewportReconcile("fitAndPin");
      return { cols: term.cols, rows: term.rows };
    } catch {
      try { fitAddon!.fit(); } catch {}
      tryRestoreViewportReadAnchor("fitAndPin.catch");
      scheduleViewportReconcile("fitAndPin.catch");
      return { cols: term!.cols, rows: term!.rows };
    }
  };

  let stopCompaction: (() => void) | undefined;

  const ensure = () => {
    if (!term) {
      // 终端初始化：尽量与成熟 IDE 的稳定配置对齐
      const themePalette = getTerminalTheme(appearance.theme).palette;
      term = new Terminal({
        allowProposedApi: true,
        // 光标闪烁提升输入感知
        cursorBlink: true,
        // 光标样式：使用竖线（更接近编辑器/Windows Terminal 的“插入位”感受）
        cursorStyle: "bar",
        // 内置主题均提供不透明背景；关闭透明画布可降低清屏和软件绘图回退时的合成压力。
        allowTransparency: false,
        // Windows/ConPTY 自行处理 CR/LF，前端不应把 "\n" 强行当作 CRLF
        // 否则会与后端的换行判定叠加，放大错位风险
        convertEol: false,
        // 关键：启用 Windows 模式，禁用前端 reflow，由 ConPTY 负责软换行/重排
        windowsMode: true,
        // 根据用户选择应用终端主题
        theme: themePalette,
        // 与容器 UI 的等宽字体保持一致
        fontFamily: appearance.fontFamily || DEFAULT_TERMINAL_FONT_FAMILY,
        fontSize: appearance.fontSize,
        // 严格网格：行高与字距保持 1，减少测量误差
        lineHeight: 1,
        letterSpacing: 0,
        // 高滚动缓存，避免频繁重绘导致的“伪影残留”误判
        scrollback: 10000,
      });
      term.onWriteParsed(markScreenChanged);
      term.onResize(markScreenChanged);
      stopCompaction = compactScrollback(term);
      // xterm 负责分片和终止符解析；回复能力探测后，Claude 才会开始上报状态。
      term.parser.registerOscHandler(7501, (payload) => {
        if (options?.getProviderId?.() !== "claude") return false;
        if (payload === "?") {
          term!.input(PROGRAM_STATUS_CAPABILITY_REPLY, false);
          return true;
        }
        const status = parseTerminalProgramStatus(payload);
        if (!status || status.id) return true;
        if (status.state === "clear") programStatus = null;
        else if (status.app === "claude-code") programStatus = status;
        return true;
      });
      // 在 Windows + ConPTY 且系统构建号 >= 21376 时，启用 xterm 的 reflow（对滚动缓冲区重排）
      try {
        const queryWin = async () => {
          try {
            const api = (window as any).host?.utils?.getWindowsInfo;
            if (typeof api !== 'function') return;
            const info = await api();
            if (!info || info.ok === false) return;
            if (String(info.platform || '').toLowerCase() !== 'win32') return;
            const build = Number(info.buildNumber || 0);
            if (build >= 21376) {
              try {
                (term as any).options = { windowsPty: { backend: 'conpty', buildNumber: build } } as any;
                // 后台标签还没挂到页面时，直接 fit 会把 80 列误算为 11 列，打乱输入框。
                requestAnimationFrame(() => {
                  if (container?.isConnected) fitAndPin(true);
                });
              } catch {}
            } else {
              // 低版本 Windows：记录需要启用降级重排策略
              legacyWinNeedsReflowHack = true;
              legacyWinBuild = build;
              legacyLastCols = (term as any)?.cols || 0;
            }
          } catch {}
        };
        // 异步查询，尽量不阻塞初始化；结果到达后自动应用
        queryWin();
      } catch {}
      // v5 无 sendFocus 选项：焦点变更由上层 TerminalManager 注入 ESC 序列处理
      fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.loadAddon(new WebLinksAddon());
      // 关键：启用 Unicode-11 宽字符算法，确保 CJK/表情等宽度计算稳定
      try {
        const unicode = new Unicode11Addon();
        term.loadAddon(unicode);
        (term as any).unicode?.activeVersion && ((term as any).unicode.activeVersion = "11");
      } catch { /* 忽略加载失败（兼容旧环境） */ }
      // 保持默认 Canvas 渲染，不主动启用 WebGL，回归最初实现的稳定渲染路径
      // 记录滚动快照：用于标签切换/隐藏后恢复滚动条指示
      try {
        removeScrollListener?.();
      } catch {} finally {
        removeScrollListener = null;
      }
      try {
        const disp = term.onScroll(() => {
          try { lastScrollSnapshot = logBufferScrollEvent(); } catch {}
        });
        removeScrollListener = () => disp.dispose();
      } catch {
        removeScrollListener = null;
      }
    }
  };

  return {
    mount: (el: HTMLElement) => {
      ensure();
      // 先清理上一次 mount 残留的监听与覆盖层，确保幂等
      try { removeDprListener?.(); } catch {} finally { dprMedia = null; removeDprListener = null; }
      try { removeKeydownCopyListener?.(); } catch {} finally { removeKeydownCopyListener = null; }
      try { removeDocKeydownCopyListener?.(); } catch {} finally { removeDocKeydownCopyListener = null; }
      try { removeCopyEventListener?.(); } catch {} finally { removeCopyEventListener = null; }
      try { removePasteEventListener?.(); } catch {} finally { removePasteEventListener = null; }
      try { removeContextMenuListener?.(); } catch {} finally { removeContextMenuListener = null; }
      try { removeWheelListener?.(); } catch {} finally { removeWheelListener = null; }
      try { removeAuxMouseListener?.(); } catch {} finally { removeAuxMouseListener = null; }
      try { removeCtxMenuOverlay?.(); } catch {} finally { removeCtxMenuOverlay = null; }
      try { removeAppLevelListeners?.(); } catch {} finally { removeAppLevelListeners = null; }
      container = el;
      term!.open(el);
      const screen = el.querySelector(".xterm-screen");
      if (screen) terminalViews.set(screen, {
        get rows() { return term?.rows ?? 0; },
        blank: row => {
          const buffer = term?.buffer.active;
          return !!buffer && buffer.getLine(buffer.viewportY + row)?.translateToString(true) === "";
        },
        get revision() { return screenRevision; },
        get top() { return term?.buffer.active.viewportY ?? 0; },
        get bottom() { return term?.buffer.active.baseY ?? 0; },
        scroll: line => term?.scrollToLine(line),
      });
      try { dlog(`[adapter] mount.open dpr=${window.devicePixelRatio || 1}`); } catch {}
      try { installViewportScrollDebugListener(); } catch {}
      try { logCurrentScrollState("mount.open", `dpr=${(window.devicePixelRatio || 1).toFixed(2)}`); } catch {}
      try {
        removeTermFocusListener?.();
      } catch {} finally { removeTermFocusListener = null; }
      try {
        removeTermBlurListener?.();
      } catch {} finally { removeTermBlurListener = null; }
      // xterm v5 无 onFocus/onBlur 事件：保留占位，焦点日志由上层切换时机驱动

      // 复制拦截：若存在选区，Ctrl/Cmd + C => 复制选区并阻止 ^C 透传
      try {
        const copyText = async (text: string) => {
          if (!text) return;
          try { await copyTextCrossPlatform(text, { preferBrowser: true }); } catch {}
        };
        const isCopyCombo = (e: KeyboardEvent) => {
          const key = String(e.key || '').toLowerCase();
          return (
            ((e.ctrlKey || e.metaKey) && key === 'c') ||
            ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'c') ||
            ((e.ctrlKey || e.metaKey) && key === 'insert' && !e.shiftKey)
          );
        };
        const isPasteCombo = (e: KeyboardEvent) => {
          const key = String(e.key || '').toLowerCase();
          return (
            ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'v') ||
            (e.shiftKey && key === 'insert')
          );
        };
        const isStdPasteCombo = (e: KeyboardEvent) => {
          const key = String(e.key || '').toLowerCase();
          return ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'v');
        };
        /**
         * 判断按键是否表达了用户查看历史输出的意图。
         * @param e 键盘事件
         */
        const isHistoryScrollKey = (e: KeyboardEvent): boolean => {
          const key = String(e.key || "").toLowerCase();
          return key === "pageup" || key === "pagedown";
        };
        /**
         * 中文说明：解析终端滚动端点快捷键，仅响应 Ctrl + Home / Ctrl + End。
         */
        const getBoundaryScrollAction = (e: KeyboardEvent): "top" | "bottom" | null => {
          const key = String(e.key || "").toLowerCase();
          if (e.type !== "keydown" || !e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return null;
          if (key === "home") return "top";
          if (key === "end") return "bottom";
          return null;
        };
        /**
         * 中文说明：判断当前终端是否适合处理端点滚动快捷键，避免影响全屏程序等 alternate buffer 场景。
         */
        const canHandleBoundaryScrollAction = (action: "top" | "bottom"): boolean => {
          try {
            const buffer = term?.buffer.active;
            if (!buffer || buffer.type !== "normal") return false;
            const viewportY = Number(buffer.viewportY || 0);
            const baseY = Number(buffer.baseY || 0);
            if (action === "top") return viewportY > 0;
            return baseY > 0 && viewportY < baseY;
          } catch {
            return false;
          }
        };
        /**
         * 中文说明：执行终端滚动端点快捷操作；返回 true 表示事件已被当前终端消费。
         */
        const handleBoundaryScrollAction = (e: KeyboardEvent): boolean => {
          const action = getBoundaryScrollAction(e);
          if (!action) return false;
          if (scrollTranscriptBoundary(action)) return true;
          if (!canHandleBoundaryScrollAction(action)) return false;
          try {
            markViewportUserScroll(`key.${action}`);
            viewportReadAnchor = null;
            if (action === "top") term?.scrollToTop();
            else term?.scrollToBottom();
          } catch {}
          return true;
        };
        let nativeMouseSelection: NativeMouseSelection | null = null;
        /** 菜单、复制快捷键和系统复制事件共用本次选区，优先读取终端本地拖选。 */
        const getCopySelection = (): string => {
          if (!term) return "";
          return term.getSelection() || (nativeMouseSelection && options?.getProviderId?.() === nativeMouseSelection.provider
            ? readNativeMouseSelection(term, nativeMouseSelection) : "");
        };
        const readClipboardText = async (): Promise<string> => {
          try {
            const text = await readTextCrossPlatform({ preferBrowser: true });
            return String(text || '');
          } catch {
            return '';
          }
        };
        /** 按终端环境引用文件路径；禁止控制字符和 CMD 变量展开。 */
        const pasteFilePaths = (paths: string[]) => {
          const mode = options?.getTerminalMode?.();
          if (paths.some((entry) => /[\x00-\x1f\x7f]/.test(entry) || (mode === "cmd" && /[%!]/.test(entry)))) {
            showNotice(i18n.t("common:files.clipboardPathCannotPaste"));
            return;
          }
          const tokens = paths.map((entry) => {
            if (mode === "wsl") return bashSingleQuote(toWSLForInsert(entry));
            if (mode === "cmd") return cmdArgToken(entry);
            return /[\u2018\u2019\u201a\u201b]/.test(entry) ? powerShellArgToken(entry) : powerShellSingleQuote(entry);
          });
          term?.paste(tokens.join(" "));
        };
        /** 手动粘贴共用系统文件列表，原生事件可直接提供文件和文本快照。 */
        const pasteFromClipboard = async (eventData?: { paths: string[]; hasFiles: boolean; text: string }) => {
          try {
            const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
            if (!eventData) {
              // 合并一次按键触发的多个监听器，并抑制随后可能到来的原生事件。
              if (now - lastManualPasteAt < 200) return;
              lastManualPasteAt = now;
              suppressNativePasteUntil = now + 400;
            }
            const target = term;
            const result = eventData?.paths.length
              ? { ok: true as const, paths: eventData.paths }
              : await readClipboardFiles();
            if (!target || target !== term || !container?.isConnected) return;
            if (result.ok && result.paths.length) {
              pasteFilePaths(result.paths);
              return;
            }
            if (!result.ok || eventData?.hasFiles) {
              showNotice(i18n.t(!result.ok && result.error === "read-failed"
                ? "common:files.clipboardReadFailed"
                : "common:files.clipboardPathUnavailable"));
              return;
            }
            const value = eventData?.text ?? await readClipboardText();
            if (value && target === term && container?.isConnected) target.paste(value);
          } catch {}
        };
        const copyAll = async () => {
          try {
            // 使用 xterm 选择 API，可靠处理换行/软换行
            const hadSel = (term as any)?.hasSelection?.() || false;
            (term as any)?.selectAll?.();
            const text = (term as any)?.getSelection?.() || '';
            if (text) await copyText(text);
            // 清理选择（不保留高亮），避免影响后续输入
            if (!hadSel) try { (term as any)?.clearSelection?.(); } catch {}
          } catch {}
        };
        const copyCurrentLogicalLine = async () => {
          try {
            const buf = (term as any)?.buffer?.active as any;
            if (!buf) return;
            const cursorAbsY = Number(buf.baseY || 0) + Number(buf.cursorY || 0);
            const len = Number(buf.length || 0);
            if (!(len > 0)) return;
            let start = Math.max(0, Math.min(cursorAbsY, len - 1));
            let end = start;
            // 向上找到逻辑行起点（首行 isWrapped=false）
            for (let y = start; y > 0; y--) {
              const line = buf.getLine?.(y);
              if (!line) break;
              if (!line.isWrapped) { start = y; break; }
              start = y - 1;
            }
            // 向下合并所有被换行包裹的行
            for (let y = start + 1; y < len; y++) {
              const line = buf.getLine?.(y);
              if (line && line.isWrapped) { end = y; }
              else break;
            }
            let out = '';
            for (let y = start; y <= end; y++) {
              const line = buf.getLine?.(y);
              if (!line) continue;
              // 对被 wrap 的行不裁剪右侧空格，末段裁剪
              const next = buf.getLine?.(y + 1);
              const isWrappedNext = !!(next && next.isWrapped);
              out += line.translateToString(!isWrappedNext);
            }
            if (out) await copyText(out);
          } catch {}
        };
        // 侧键识别：记录最近一次 AUX（前进/后退）鼠标按键，并在一定时间内将其视为“侧键触发”
        const hasRecentAuxMouseGesture = () => {
          try {
            if (lastAuxMouseDownAt <= 0) return false;
            const span = nowMs() - lastAuxMouseDownAt;
            if (!isFinite(span) || span < 0) return false;
            return span <= AUX_MOUSE_CTRL_TIMEOUT_MS;
          } catch {
            return false;
          }
        };
        const consumeAuxMouseGesture = () => {
          const hit = hasRecentAuxMouseGesture();
          if (hit) lastAuxMouseDownAt = 0;
          return hit;
        };
        const isAuxMouseButton = (btn: number, buttons: number | undefined) => {
          if (btn === 3 || btn === 4) return true;
          if (typeof buttons !== "number") return false;
          return (buttons & 8) === 8 || (buttons & 16) === 16;
        };
        const markAuxMouseDown = () => {
          try { lastAuxMouseDownAt = nowMs(); } catch { lastAuxMouseDownAt = Date.now(); }
        };
        // Ctrl+C 判定：若 Ctrl 与 C 在极短时间内连续触发，判定为外部模拟而非用户主动中断
        const consumeSuspiciousCtrlCombo = () => {
          if (lastCtrlKeydownAt <= 0) return false;
          try {
            const span = nowMs() - lastCtrlKeydownAt;
            if (!isFinite(span) || span < 0) {
              lastCtrlKeydownAt = 0;
              return false;
            }
            if (span <= SYNTH_CTRL_C_THRESHOLD_MS) {
              lastCtrlKeydownAt = 0;
              return true;
            }
            if (span >= SYNTH_CTRL_C_STALE_MS) {
              lastCtrlKeydownAt = 0;
            }
            return false;
          } catch {
            lastCtrlKeydownAt = 0;
            return false;
          }
        };
        const maybeMarkCtrlKeydown = (e: KeyboardEvent) => {
          try {
            const key = String(e.key || "").toLowerCase();
            if (key === "control" || key === "ctrl") {
              lastCtrlKeydownAt = nowMs();
            }
          } catch {
            lastCtrlKeydownAt = Date.now();
          }
        };
        const onPointerDownCapture = (e: PointerEvent) => {
          try {
            if (e.pointerType && e.pointerType !== "mouse") return;
            if (isAuxMouseButton(e.button, e.buttons)) markAuxMouseDown();
          } catch {}
        };
        const onMouseDownCapture = (e: MouseEvent) => {
          try {
            if (isAuxMouseButton(e.button, e.buttons)) markAuxMouseDown();
          } catch {}
        };
        // 捕获全局 auxclick：部分浏览器不会在 pointerdown/mousedown 上报侧键，但会触发 auxclick
        const onWindowAuxClickCapture = (e: MouseEvent) => {
          try {
            if (!container) return;
            if (!isAuxMouseButton(e.button, e.buttons)) return;
            const target = e.target as Node | null;
            const active = (document.activeElement as any as Node | null) || null;
            const within = container.contains(target || (null as any)) || container.contains(active || (null as any));
            if (within) markAuxMouseDown();
          } catch {}
        };
        const auxDisposers: (() => void)[] = [];
        try {
          const host = container!;
          host.addEventListener("pointerdown", onPointerDownCapture, true);
          auxDisposers.push(() => {
            try { host.removeEventListener("pointerdown", onPointerDownCapture, true); } catch {}
          });
          host.addEventListener("mousedown", onMouseDownCapture, true);
          auxDisposers.push(() => {
            try { host.removeEventListener("mousedown", onMouseDownCapture, true); } catch {}
          });
        } catch {}
        try {
          window.addEventListener("auxclick", onWindowAuxClickCapture, true);
          auxDisposers.push(() => {
            try { window.removeEventListener("auxclick", onWindowAuxClickCapture, true); } catch {}
          });
        } catch {}
        removeAuxMouseListener = () => {
          while (auxDisposers.length > 0) {
            const dispose = auxDisposers.pop();
            if (!dispose) continue;
            try { dispose(); } catch {}
          }
        };

        term!.attachCustomKeyEventHandler((e: KeyboardEvent) => {
          try {
            // xterm 5.5 会把 Alt + ↑ 改成 Ctrl + ↑；Codex 回答问题需要原始 Alt 编码。
            if (e.type === "keydown" && e.key === "ArrowUp" && e.altKey
              && !e.ctrlKey && !e.shiftKey && !e.metaKey && !e.isComposing && e.keyCode !== 229
              && options?.getProviderId?.() === "codex") {
              e.preventDefault();
              e.stopPropagation();
              term!.input("\x1b[1;3A", true);
              return false;
            }
            maybeMarkCtrlKeydown(e);
            if (!getBoundaryScrollAction(e) && isHistoryScrollKey(e)) markViewportUserScroll("key.history");
            if (handleBoundaryScrollAction(e)) return false;
            if (e.type === "keydown" && isCopyCombo(e)) {
              const sel = getCopySelection();
              if (sel && sel.length > 0) {
                copyText(sel);
                // 阻止交由 xterm 处理，从而避免向 PTY 发送 ^C
                return false;
              }
              if (consumeAuxMouseGesture() || consumeSuspiciousCtrlCombo()) {
                // 无选区且满足“侧键/伪 Ctrl+C”条件，不向 PTY 传递中断信号
                return false;
              }
            }
            if (isPasteCombo(e) || isStdPasteCombo(e)) { pasteFromClipboard(); return false; }
          } catch {}
          return true;
        });

        // 兜底（容器级）：在容器捕获阶段拦截复制快捷键，确保在某些渲染器/浏览器差异下也不会把 ^C 透传给 PTY。
        const onKeydownCapture = (e: KeyboardEvent) => {
          try {
            maybeMarkCtrlKeydown(e);
            if (!getBoundaryScrollAction(e) && isHistoryScrollKey(e)) markViewportUserScroll("key.history");
            if (handleBoundaryScrollAction(e)) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            if (isCopyCombo(e)) {
              const text = getCopySelection();
              if (text && text.length > 0) {
                e.preventDefault(); e.stopPropagation();
                copyText(text);
                try { term!.refresh(0, term!.rows - 1); } catch {}
                return;
              }
              if (consumeAuxMouseGesture() || consumeSuspiciousCtrlCombo()) {
                // 阻止侧键模拟的 Ctrl+C 继续冒泡，保持终端进程不被意外中断
                e.preventDefault();
                e.stopPropagation();
                return;
              }
            }
            if (isPasteCombo(e) || isStdPasteCombo(e)) { e.preventDefault(); e.stopPropagation(); pasteFromClipboard(); return; }
          } catch {}
        };
        const hostForKeydown = container!;
        hostForKeydown.addEventListener('keydown', onKeydownCapture, true);
        removeKeydownCopyListener = () => {
          try { hostForKeydown.removeEventListener('keydown', onKeydownCapture, true); } catch {}
        };

        // 兜底（文档级）：某些情况下事件可能落在隐藏的 textarea 或聚焦跳转，
        // 这里在捕获阶段兜底一次，但仅当事件来源/当前焦点在终端容器内时才处理，避免影响全局。
        const onDocKeydownCapture = (e: KeyboardEvent) => {
          try {
            maybeMarkCtrlKeydown(e);
            const boundaryAction = getBoundaryScrollAction(e);
            if (!(boundaryAction || isHistoryScrollKey(e) || isCopyCombo(e) || isPasteCombo(e) || isStdPasteCombo(e))) return;
            const target = e.target as any as Node | null;
            const active = (document.activeElement as any) as Node | null;
            const within = !!container && (container.contains(target || (null as any)) || container.contains(active || (null as any)));
            if (!within) return;
            if (!boundaryAction && isHistoryScrollKey(e)) markViewportUserScroll("key.history");
            if (handleBoundaryScrollAction(e)) {
              e.preventDefault();
              e.stopPropagation();
            }
            else if (isCopyCombo(e)) {
              const text = getCopySelection();
              if (text && text.length > 0) {
                e.preventDefault(); e.stopPropagation();
                copyText(text);
                try { term!.refresh(0, term!.rows - 1); } catch {}
              }
              else if (consumeAuxMouseGesture() || consumeSuspiciousCtrlCombo()) {
                // 文档捕获层同样屏蔽“伪 Ctrl+C”，避免冒泡至其它快捷键处理器
                e.preventDefault();
                e.stopPropagation();
              }
            } else if (isPasteCombo(e) || isStdPasteCombo(e)) {
              e.preventDefault(); e.stopPropagation();
              pasteFromClipboard();
            }
          } catch {}
        };
        document.addEventListener('keydown', onDocKeydownCapture, true);
        removeDocKeydownCopyListener = () => {
          try { document.removeEventListener('keydown', onDocKeydownCapture, true); } catch {}
        };

        // 处理浏览器级的 copy 事件：当用户触发系统复制（菜单/快捷键）时，将 xterm 选区放入剪贴板。
        const onCopyEvent = async (e: ClipboardEvent) => {
          try {
            const text = getCopySelection();
            if (text && text.length > 0) {
              // 优先使用 ClipboardEvent 接口写入，失败则走主进程兜底
              let wrote = false;
              try {
                if (e.clipboardData) {
                  e.clipboardData.setData('text/plain', text);
                  wrote = true;
                }
              } catch {}
              if (!wrote) {
                try {
                  wrote = await copyTextCrossPlatform(text, { preferBrowser: true });
                } catch {
                  wrote = false;
                }
              }
              if (wrote) {
                e.preventDefault();
                e.stopPropagation();
              }
            }
          } catch {}
        };
        const hostForCopy = container!;
        hostForCopy.addEventListener('copy', onCopyEvent as any);
        removeCopyEventListener = () => {
          try { hostForCopy.removeEventListener('copy', onCopyEvent as any); } catch {}
        };

        // 粘贴事件：直接注入到终端
        const onPasteEvent = (e: ClipboardEvent) => {
          try {
            const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
            // 若刚刚通过 keydown 手动触发了粘贴，则忽略这次原生 paste 事件，避免重复
            if (now < suppressNativePasteUntil) {
              e.preventDefault();
              e.stopPropagation();
              return;
            }
            const { paths, hasFiles, hasImage, hasNonImage } = snapshotClipboardFiles(e.clipboardData);
            const hasFilePayload = hasFiles && (!hasImage || hasNonImage || paths.length > 0);
            const plainText = e.clipboardData?.getData('text/plain') || '';
            e.preventDefault();
            e.stopPropagation();
            if (plainText && !hasFilePayload) term?.paste(plainText);
            else void pasteFromClipboard({ paths, hasFiles: hasFilePayload, text: plainText });
          } catch {}
        };
        const hostForPaste = container!;
        hostForPaste.addEventListener('paste', onPasteEvent, true);
        removePasteEventListener = () => { try { hostForPaste.removeEventListener('paste', onPasteEvent, true); } catch {} };

      // 右键菜单：复制 / 粘贴
      const closeCtxMenu = () => { try { dlog('[adapter] ctxmenu.close'); } catch {}
        try { removeCtxMenuOverlay?.(); } catch {}; removeCtxMenuOverlay = null; };
        /** 根据打开菜单时的选区和链接生成可用的复制操作。 */
        const openCtxMenu = (clientX: number, clientY: number, link: string, selText: string) => {
          closeCtxMenu();
          try { dlog(`[adapter] ctxmenu.open at ${clientX},${clientY}`); } catch {}
          const backdrop = document.createElement('div');
          backdrop.style.position = 'fixed';
          backdrop.style.inset = '0';
          backdrop.style.zIndex = '10000';
          backdrop.style.background = 'transparent';
          const menu = document.createElement('div');
          menu.style.position = 'fixed';
          menu.style.left = `${clientX}px`;
          menu.style.top = `${clientY}px`;
          menu.style.minWidth = '160px';
          menu.style.background = 'rgba(255,255,255,0.95)';
          menu.style.backdropFilter = 'blur(6px)';
          menu.style.border = '1px solid rgba(0,0,0,0.08)';
          menu.style.borderRadius = '8px';
          menu.style.boxShadow = '0 10px 24px rgba(0,0,0,0.16)';
          menu.style.padding = '4px 0';
          menu.style.fontSize = '13px';
          menu.style.color = '#0f172a';
          const mkBtn = (label: string, onClick: () => void, disabled = false) => {
            const btn = document.createElement('button');
            btn.textContent = label;
            btn.style.display = 'block';
            btn.style.width = '100%';
            btn.style.textAlign = 'left';
            btn.style.padding = '8px 12px';
            btn.style.background = 'transparent';
            btn.style.border = 'none';
            btn.style.cursor = disabled ? 'not-allowed' : 'pointer';
            btn.style.color = disabled ? 'rgba(15,23,42,0.35)' : '#0f172a';
            btn.onmouseenter = () => { if (!disabled) btn.style.background = 'rgba(0,0,0,0.05)'; };
            btn.onmouseleave = () => { btn.style.background = 'transparent'; };
            btn.onclick = (ev) => { ev.stopPropagation(); if (disabled) return; try { onClick(); } finally { closeCtxMenu(); } };
            return btn;
          };
          const copyBtn = mkBtn(i18n.t('terminal:ctx.copy'), () => { if (selText) copyText(selText); }, !selText);
          const copyLineBtn = mkBtn(i18n.t('terminal:ctx.copyLine'), () => { copyCurrentLogicalLine(); });
          const copyAllBtn = mkBtn(i18n.t('terminal:ctx.copyAll'), () => { copyAll(); });
          const pasteBtn = mkBtn(i18n.t('terminal:ctx.paste'), () => { pasteFromClipboard(); });
          menu.appendChild(copyBtn);
          if (link) menu.appendChild(mkBtn(i18n.t('terminal:ctx.copyLink'), () => { void copyText(link); }));
          menu.appendChild(copyLineBtn);
          menu.appendChild(copyAllBtn);
          menu.appendChild(pasteBtn);
          backdrop.appendChild(menu);
          const onBackdrop = (ev: MouseEvent) => { ev.preventDefault(); closeCtxMenu(); };
          backdrop.addEventListener('click', onBackdrop);
          backdrop.addEventListener('contextmenu', onBackdrop);
          document.body.appendChild(backdrop);
          removeCtxMenuOverlay = () => {
            try { backdrop.removeEventListener('click', onBackdrop); } catch {}
            try { backdrop.removeEventListener('contextmenu', onBackdrop); } catch {}
            try { document.body.removeChild(backdrop); } catch {}
          };
        };
        let localRightPress = false;
        let rightPressSelection = "";
        /** 复制前会先按下修饰键，只有实际输入或滚动才丢弃拖选记录。 */
        const clearNativeMouseSelection = (e: KeyboardEvent | WheelEvent) => {
          if (e instanceof KeyboardEvent && (isCopyCombo(e) || ["Control", "Meta", "Shift", "Alt"].includes(e.key))) return;
          nativeMouseSelection = null;
          rightPressSelection = "";
        };
        /** 记录引擎原生拖选，有选区或链接时由菜单接管右键，避免引擎清掉选区。 */
        const onContextMouseButton = (e: MouseEvent) => {
          if (e.button === 0 && term) {
            if (e.type === "mousedown") {
              rightPressSelection = "";
              const provider = options?.getProviderId?.();
              nativeMouseSelection = !e.shiftKey && isBuiltInAgentProviderId(provider) && term.modes.mouseTrackingMode !== "none"
                ? beginNativeMouseSelection(term, e, provider, nativeMouseSelection) : null;
            } else if (nativeMouseSelection) {
              const coords = readTerminalMouseCell(term, e);
              if (coords) nativeMouseSelection.end = (coords[1] - 1) * nativeMouseSelection.cols + coords[0] - 1;
              else nativeMouseSelection = null;
            }
            return;
          }
          if (e.button !== 2) return;
          if (e.type === "mousedown") {
            rightPressSelection = getCopySelection();
            localRightPress = !!rightPressSelection || !!readTerminalContextLink(term, e);
          }
          if (!localRightPress) return;
          if (e.type === "mouseup") localRightPress = false;
          e.preventDefault();
          e.stopPropagation();
        };
        /** 全量鼠标上报也会因光标移动清掉选区，保留移动到右键位置的这段本地操作。 */
        const onSelectionMouseMove = (e: MouseEvent) => {
          if (e.buttons === 0 && term?.modes.mouseTrackingMode === "any" && getCopySelection()) e.stopPropagation();
        };
        /** 在 xterm 的原生右键处理之前读取当前选区和链接。 */
        const onContextMenu = (e: MouseEvent) => {
          e.preventDefault();
          e.stopPropagation();
          openCtxMenu(e.clientX, e.clientY, readTerminalContextLink(term, e), rightPressSelection || getCopySelection());
          rightPressSelection = "";
        };
        const hostForContextMenu = container!;
        hostForContextMenu.addEventListener('mousedown', onContextMouseButton, true);
        hostForContextMenu.addEventListener('mouseup', onContextMouseButton, true);
        hostForContextMenu.addEventListener('mousemove', onSelectionMouseMove, true);
        hostForContextMenu.addEventListener('contextmenu', onContextMenu, true);
        hostForContextMenu.addEventListener('keydown', clearNativeMouseSelection, true);
        hostForContextMenu.addEventListener('wheel', clearNativeMouseSelection, true);
        removeContextMenuListener = () => {
          hostForContextMenu.removeEventListener('mousedown', onContextMouseButton, true);
          hostForContextMenu.removeEventListener('mouseup', onContextMouseButton, true);
          hostForContextMenu.removeEventListener('mousemove', onSelectionMouseMove, true);
          hostForContextMenu.removeEventListener('contextmenu', onContextMenu, true);
          hostForContextMenu.removeEventListener('keydown', clearNativeMouseSelection, true);
          hostForContextMenu.removeEventListener('wheel', clearNativeMouseSelection, true);
        };

        // 窗口失焦或页面隐藏时，主动关闭终端右键菜单，避免透明遮罩残留拦截点击
        try {
          const onWindowBlur = () => { try { dlog('[adapter] win.blur -> ctxmenu.close'); removeCtxMenuOverlay?.(); } catch {} };
          const onVisibility = () => { try { if (document.hidden) { dlog('[adapter] doc.hidden -> ctxmenu.close'); removeCtxMenuOverlay?.(); } } catch {} };
          window.addEventListener('blur', onWindowBlur);
          document.addEventListener('visibilitychange', onVisibility);
          removeAppLevelListeners = () => {
            try { window.removeEventListener('blur', onWindowBlur); } catch {}
            try { document.removeEventListener('visibilitychange', onVisibility); } catch {}
          };
        } catch {}
      } catch { /* 忽略复制拦截异常 */ }

      // 移除强制滚轮拦截，回归 xterm 默认滚轮处理（与最初实现一致）
      removeWheelListener = null;

      // 首次渲染采用“双重 fit”：
      // 1) 立即 fitAndPin（保证即时可用且钉死整行）
      // 2) 等字体加载完成后再次精确 fitAndPin 并强制 refresh，消除度量误差引发的光标错位/重叠
      const doFit = () => { try { dlog('[adapter] doFit'); fitAndPin(true); } catch {} };
      doFit();
      try {
        if ((document as any).fonts?.ready) {
          (document as any).fonts.ready.then(() => {
            // 两帧后再 fit 一次，等待布局稳定
            requestAnimationFrame(() => requestAnimationFrame(doFit));
          });
        } else {
          // 兜底再来一次
          setTimeout(doFit, 0);
        }
      } catch { /* noop */ }

      // 监听 DPI 变更（跨显示器/系统缩放），触发重新度量
      try {
        const dppx = window.devicePixelRatio || 1;
        const media = window.matchMedia(`(resolution: ${dppx}dppx)`);
        dprMedia = media;
        const onChange = () => { dlog('[adapter] dppx.change'); setTimeout(doFit, 0); };
        // 兼容旧浏览器 API
        if ((media as any).addEventListener) {
          (media as any).addEventListener("change", onChange);
          removeDprListener = () => (media as any).removeEventListener("change", onChange);
        } else if ((media as any).addListener) {
          (media as any).addListener(onChange);
          removeDprListener = () => (media as any).removeListener(onChange);
        }
      } catch { /* ignore */ }

      // 返回当前可用网格
      const size = { cols: term!.cols, rows: term!.rows };
      touchViewportBottomFollow("mount");
      dlog(`[adapter] mount.done size=${size.cols}x${size.rows}`);
      return size;
    },
    // 在终端中拦截复制快捷键：当存在选区时，Ctrl/Cmd + C 复制文本，不向 PTY 发送 ^C
    // 说明：采用 xterm 的自定义按键处理，在 mount 后即生效。
    // 注意：保持默认行为——无选区时允许 ^C 传递（用于进程中断）。
    // 将逻辑放在 write/onData 之外，避免业务层重复判断。
    write: (data: string, snapshot?: boolean) => {
      if (!term) ensure();
      enqueueWrite(data, snapshot);
    },
    // 粘贴：优先调用 xterm 内置 paste（若目标应用已启用 bracketed paste，将以原子粘贴的方式送入，减少应用层清洗）
    paste: (data: string) => {
      try {
        const anyTerm: any = term as any;
        if (anyTerm && typeof anyTerm.paste === 'function') anyTerm.paste(String(data ?? '')); else term?.write(String(data ?? ''));
      } catch { try { term?.write(String(data ?? '')); } catch {} }
    },
    onData: (cb: (data: string, user: boolean) => void, userOnly = false) => {
      if (!term) ensure();
      // xterm 5.5 在用户数据前同步触发 onUserInput。若升级后内部接口缺失，保守地让所有数据中断投递。
      let userInput = false;
      const source = (term as any)._core?.coreService?.onUserInput?.(() => { userInput = true; });
      const d = term!.onData(data => {
        const user = !source || userInput;
        userInput = false;
        if (user || !userOnly) cb(data, user);
      });
      return () => { d.dispose(); source?.dispose(); };
    },
    /** 仅在应用接管鼠标时报告光标处的右键按下和释放。 */
    readNativePasteSequence: () => {
      if (!term || term.modes.mouseTrackingMode === "none" || term.hasSelection())
        return null;
      const x = Math.min(term.cols, term.buffer.active.cursorX + 1);
      const y = Math.min(term.rows, term.buffer.active.cursorY + 1);
      return `\x1b[<2;${x};${y}M\x1b[<2;${x};${y}m`;
    },
    measureResize: () => {
      if (!term) ensure();
      return measureTerminalResize();
    },
    resizeTo: (size: { cols: number; rows: number }, source = "resizeTo") => {
      if (!term) ensure();
      return commitTerminalResize(size, source);
    },
    getScreenRevision: () => screenRevision,
    // 有待发消息时直接解析已排队的帧。仍按原有分块上限串行写入，后台窗口也不依赖绘制帧。
    waitForWriteDrain: (timeoutMs) => {
      if (!hasPendingTerminalWriteWork()) return Promise.resolve(true);
      const deadline = nowMs() + timeoutMs;
      return new Promise<boolean>(resolve => {
        // 只有最后一批解析完成才能放行，过期回调没有提交权限。
        const done = (ok: boolean) => {
          drainListeners.delete(done);
          window.clearTimeout(timer);
          resolve(ok && nowMs() < deadline);
        };
        const timer = window.setTimeout(() => done(false), timeoutMs);
        drainListeners.add(done);
        if (pendingWriteScheduled !== null) flushPendingWrites();
      });
    },
    hasPendingWriteWork: () => {
      return hasPendingTerminalWriteWork();
    },
    resize: () => {
      // 每次外部要求 resize 时，执行“fit+pin”并强制 refresh
      if (!term || !fitAddon || !container) return { cols: 0, rows: 0 };
      touchViewportBottomFollow("adapter.resize");
      promoteViewportResizeTransactionToBottomFollow("adapter.resize");
      const beforeSize = { cols: term.cols, rows: term.rows };
      const beforeSnapshot = readScrollSnapshot();
      const beforeDom = readDomScrollState();
      const hadResizeTransaction = !!viewportResizeTransaction;
      const proposedSize = proposeTerminalFitSize();
      if (shouldDeferResizeForPendingResetOutput(beforeSize, proposedSize)) {
        scheduleDeferredResizeReady("adapter.resize");
        logScrollDiagnostic(`adapter.resize.defer reason=pending-reset-output target=${proposedSize ? `${proposedSize.cols}x${proposedSize.rows}` : "n/a"} current=${beforeSize.cols}x${beforeSize.rows} txBefore=${hadResizeTransaction ? "1" : "0"} ${formatViewportResizeTransaction(viewportResizeTransaction)} ${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)}`);
        return beforeSize;
      }
      const s = fitAndPin(true);
      const changed = s.cols !== beforeSize.cols || s.rows !== beforeSize.rows;
      if (changed) {
        if (!viewportResizeTransaction && beforeSnapshot && beforeSnapshot.baseY > 0) {
          const anchor = createViewportReadAnchor(beforeSnapshot, "resize.adapter.resize", beforeSize);
          viewportResizeTransaction = startViewportResizeTransaction(anchor);
          logScrollDiagnostic(`resize-anchor.capture source=adapter.resize reason=size-changed ${formatViewportResizeTransaction(viewportResizeTransaction)} anchor=${formatViewportReadAnchor(anchor)} beforeSize=${beforeSize.cols}x${beforeSize.rows} afterSize=${s.cols}x${s.rows} ${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)}`);
        }
        touchViewportResizeTransaction("adapter.resize");
      } else {
        waitViewportResizeTransaction("adapter.resize");
      }
      logScrollDiagnostic(`adapter.resize size=${s.cols}x${s.rows} same=${s.cols === beforeSize.cols && s.rows === beforeSize.rows ? "1" : "0"} txBefore=${hadResizeTransaction ? "1" : "0"} txAfter=${viewportResizeTransaction ? "1" : "0"} ${formatViewportResizeTransaction(viewportResizeTransaction)} before=${formatScrollSnapshot(beforeSnapshot)} ${formatDomScrollState(beforeDom)} after=${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      dlog(`[adapter] resize -> ${s.cols}x${s.rows}`);
      return s;
    },
    notifyPtyResizePending: (size: { cols: number; rows: number }, source: string) => {
      notifyViewportPtyResizePending(size, source);
    },
    notifyPtyResizeComplete: (size: { cols: number; rows: number }, source: string, result: "sent" | "skipped" | "failed") => {
      notifyViewportPtyResizeComplete(size, source, result);
    },
    notifyLayoutResizeStart: (source: string) => {
      notifyViewportLayoutResizeStart(source);
    },
    onDeferredResizeReady: (cb: () => void) => {
      deferredResizeListeners.add(cb);
      return () => {
        deferredResizeListeners.delete(cb);
      };
    },
    getScrollSnapshot: () => {
      if (!term) ensure();
      const snapshot = readStableScrollSnapshot();
      lastScrollSnapshot = snapshot;
      return snapshot;
    },
    restoreScrollSnapshot: (snapshot?: TerminalScrollSnapshot | null) => {
      if (!term) ensure();
      if (viewportBottomFollowRequest) {
        logScrollDiagnostic(`restore.skip reason=bottom-follow snapshot=${formatScrollSnapshot(snapshot ?? null)} current=${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
        promoteViewportResizeTransactionToBottomFollow("restore");
        touchViewportBottomFollow("restore");
        return;
      }
      viewportReadAnchor = null;
      logScrollDiagnostic(`restore.request snapshot=${formatScrollSnapshot(snapshot ?? null)} current=${formatScrollSnapshot(readScrollSnapshot())} ${formatDomScrollState(readDomScrollState())}`);
      try { syncScrollbarToSnapshot(snapshot ?? null, "restore"); } catch {}
      // 二次对齐：用于处理标签刚切回时 DOM 尚未稳定的场景
      try { requestAnimationFrame(() => { try { syncScrollbarToSnapshot(snapshot ?? null, "restore.raf"); logCurrentScrollState("restore.raf.done"); } catch {} }); } catch {}
    },
    readCursorTextSnapshot: (options?: TerminalCursorTextSnapshotOptions) => {
      if (!term) ensure();
      return readCursorTextSnapshot(options);
    },
    readProgramStatus: () => programStatus,
    // 主动聚焦隐藏 textarea，避免切换后输入法合成态残留导致的键位/光标错位
    focus: () => {
      try {
        term?.focus();
      } catch {}
      syncViewportHeight("focus");
    },
    blur: () => {
      try {
        term?.blur();
        logFocus("blur");
      } catch {}
    },
    setAppearance: (partial) => {
      const next = normalizeTerminalAppearance(partial, appearance);
      if (next.fontFamily === appearance.fontFamily && next.fontSize === appearance.fontSize && next.theme === appearance.theme) return;
      applyAppearanceToTerminal(next);
    },
    setCodexTranscriptJump: (supported) => { codexTranscriptJump = supported; },
    scrollToTop: () => {
      try {
        if (scrollTranscriptBoundary("top")) return;
        viewportReadAnchor = null;
        markViewportUserScroll("api.top");
        term?.scrollToTop();
      } catch {}
    },
    scrollToBottom: (options?: TerminalScrollToBottomOptions) => {
      if (scrollTranscriptBoundary("bottom", !options?.followOutput)) return;
      if (options?.followOutput) {
        startViewportBottomFollow(options);
        return;
      }
      try {
        viewportReadAnchor = null;
        markViewportUserScroll("api.bottom");
        term?.scrollToBottom();
      } catch {}
    },
    dispose: () => {
      try { dlog('[adapter] dispose'); if (container) container.style.height = ""; } catch {}
      cancelViewportBottomFollow("dispose");
      // 先取消 pending write，避免在 dispose 后的下一帧仍尝试写入（导致异常或泄漏）。
      try { cancelScheduledWrite(); } catch {}
      try { if (viewportReconcileRaf !== null) cancelAnimationFrame(viewportReconcileRaf); } catch {}
      try { if (deferredResizeNotifyRaf !== null) cancelAnimationFrame(deferredResizeNotifyRaf); } catch {}
      pendingWriteScheduled = null;
      viewportReconcileRaf = null;
      deferredResizeNotifyRaf = null;
      deferredResizeStartedAt = null;
      viewportPointerDragActive = false;
      viewportPointerDragUntil = 0;
      userViewportScrollUntil = 0;
      deferredResizeListeners.clear();
      for (const done of drainListeners) done(false);
      viewportReconcilePendingFrames = 0;
      programmaticViewportScrollAllowance = 0;
      try { releaseViewportResizeTransaction("dispose"); } catch {}
      viewportReadAnchor = null;
      pendingWriteChunks = [];
      pendingWriteChars = 0;
      pendingWriteDroppedChars = 0;
      replayAtHead = false;
      handoffModes = undefined;
      // 先移除所有监听与覆盖层，再置空 container，避免移除阶段拿不到宿主元素
      try { removeDprListener?.(); } catch {}
      dprMedia = null;
      removeDprListener = null;
      try { removeKeydownCopyListener?.(); } catch {}
      removeKeydownCopyListener = null;
      try { removeDocKeydownCopyListener?.(); } catch {}
      removeDocKeydownCopyListener = null;
      try { removeCopyEventListener?.(); } catch {}
      removeCopyEventListener = null;
      try { removePasteEventListener?.(); } catch {}
      removePasteEventListener = null;
      try { removeContextMenuListener?.(); } catch {}
      removeContextMenuListener = null;
      try { removeWheelListener?.(); } catch {}
      removeWheelListener = null;
      try { removeAuxMouseListener?.(); } catch {}
      removeAuxMouseListener = null;
      try { removeCtxMenuOverlay?.(); } catch {}
      try { removeAppLevelListeners?.(); } catch {}
      removeCtxMenuOverlay = null;
      removeAppLevelListeners = null;
      try { removeTermFocusListener?.(); } catch {}
      try { removeTermBlurListener?.(); } catch {}
      removeTermFocusListener = null;
      removeTermBlurListener = null;
      try { removeScrollListener?.(); } catch {}
      removeScrollListener = null;
      try { removeViewportScrollDebugListener?.(); } catch {}
      removeViewportScrollDebugListener = null;
      // 释放终端与引用
      term?.dispose();
      stopCompaction?.();
      stopCompaction = undefined;
      term = null;
      programStatus = null;
      fitAddon = null;
      container = null;
      lastAuxMouseDownAt = 0;
      lastCtrlKeydownAt = 0;
      lastScrollSnapshot = null;
      lastViewportScrollLogAt = 0;
      lastViewportScrollTop = null;
      lastViewportScrollMaxTop = null;
      lastBufferScrollLogAt = 0;
      lastBufferViewportY = null;
    }
  };
}
