// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from 'node:os';
import { CodexReplayModes, createCodexReplaySnapshot } from './codex/terminalReplay';
import { parseTerminalProgramStatus, type CodexProgramState } from './terminalProgramStatus';
import { parseModelOutput, type ModelReceiptReader } from './providers/modelReceipt';
import type { AgyProfile } from "./antigravity/keyDirectory";
import type { BuiltInAgentProviderId } from './providers/ids';
import settings from './settings.js';
import i18n from './i18n';
import { geminiPowerShellCommand, resolveWindowsShell, type TerminalMode } from './shells.js';
import type { IPty } from 'node-pty';
import * as pty from 'node-pty';
import { BrowserWindow } from 'electron';
import { perfLogger } from './log.js';
import { getDebugConfig } from './debugConfig.js';
import { safeWindowSend } from './ipcSafe';
import {
  applyTerminalCapabilityEnvironment,
  normalizeTerminalCapabilitySettings,
  sanitizeInheritedTerminalColorEnvironment,
} from './terminalCapabilities';
import {
  type TerminalPaletteColors,
} from './wslConpty.js';
import { spawnAdminPty } from './adminTerminal.js';
import { spawnIsolatedWslConpty } from './wslConptyProxy.js';
import { refreshWindowsEnvironment } from './windowsPathEnvironment.js';
import { PROXY_ENV_KEYS, stripTerminalProxyEnvironment } from './proxyEnvironment';
import { readWindowsDesktopVersion } from './windowsDesktopVersion.js';

// 终端日志总开关（主进程）。默认关闭，由统一调试配置控制，也可通过 IPC 置位。
let TERM_DEBUG = (() => { try { return !!(getDebugConfig().terminal.pty.debug); } catch { return false; } })();
export function setTermDebug(flag: boolean) { TERM_DEBUG = !!flag; try { perfLogger.log(`[pty] debugTerm=${TERM_DEBUG ? 'on' : 'off'}`); } catch {} }
const dlog = (msg: string) => { if (TERM_DEBUG) { try { perfLogger.log(msg); } catch {} } };

// PTY 输出尾部缓冲上限（字符数）。
// 说明：用于渲染进程意外 reload/HMR 后恢复“滚动区”内容，避免用户误以为任务丢失。
// 取值策略：与 xterm scrollback(10000) 的量级匹配，避免无限增长占用内存。
const PTY_BACKLOG_MAX_CHARS = 1_200_000;
// PTY 输出合并：将高频碎片输出合并为较少的 IPC 消息，减少主/渲染进程消息队列压力。
// 说明：该值越小越“实时”，但 IPC 次数越多；16ms 约等于 60fps，实践中对 UI/CPU 更友好。
const PTY_IPC_FLUSH_MS = 16;
// 中文说明：单个 PTY 在一次 flush 窗口内允许积累的最大字符数（超过则裁剪旧数据）。
// 目的：避免渲染卡顿/不可见时 IPC 队列与字符串拼接无上限增长，最终导致白屏/崩溃。
const PTY_IPC_MAX_PENDING_CHARS = 280_000;
// 旧渲染进程未发送 ready 时仍允许原生终端启动，避免永久停在空 shell。
const PTY_STARTUP_READY_FALLBACK_MS = 2_000;
// 引擎可能在控制序列中途崩溃。取消残片，退出同步输出、鼠标、焦点、粘贴及备用屏，恢复光标。
const AGENT_EXIT_RESET = "\x18\x1b[?2026l\x1b[?9001;1000;1002;1003;1004;1006;1016;2004;2031l\x1b[?1049l\x1b[0m\x1b[?25h";
// 输出通道断开时，node-pty 补丁会在退出事件里附带 13（SIGPIPE）。Windows 上进程自己退出从不带信号。
const OUTPUT_LOST_SIGNAL = 13;

/**
 * 输出通道断开后留在终端里的说明，否则普通终端看起来只是卡住。
 * 退出备用屏会把没存过的光标放回左上角，所以先到最后一行再换行，不盖住已有内容。程序可能关了自动换行，要先恢复，否则窄窗口里说明会被截断。
 */
function outputLostNotice(): string {
  const text = i18n.getCurrentLocale() === "zh"
    ? "终端输出意外中断，这个终端和里面的命令已经结束，请新建终端继续。"
    : "Terminal output was interrupted. This terminal and its commands have ended. Open a new terminal to continue.";
  return `\x1b[?7h\x1b[r\x1b[999;1H\r\n\x1b[33m${text}\x1b[0m`;
}

/**
 * 将字符串转换为 Bash 单引号安全字面量。
 *
 * 说明：
 * - 主要用于构造 `bash -lc '...'` 的参数；
 * - 避免外层 shell 在双引号中对反引号/`$()` 做命令替换，导致把用户输入当作命令执行。
 */
function bashSingleQuote(value: string): string {
  const s = String(value ?? "");
  if (s.length === 0) return "''";
  return `'${s.replace(/'/g, "'\\''")}'`;
}

/**
 * 中文说明：用于保存 PTY 输出的“尾部环形缓冲”。
 * - 写入为 O(1) 追加；超过上限后仅从头部裁剪；
 * - 读取时按需截取尾部，避免 join 全量导致的额外开销。
 */
class PtyBacklogBuffer {
  private chunks: string[] = [];
  private totalChars = 0;
  private maxChars: number;
  private afterEnter = 0;
  private enteredAt = 0;
  private discardedModes?: CodexReplayModes;
  private pendingStatus = "";
  codexState?: CodexProgramState;

  /** 状态可能跨输出块，且会早于画面被裁掉。只留主会话状态，不重播旧通知和正文。 */
  private trackCodexStatus(chunk: string): void {
    const data = this.pendingStatus + chunk;
    const prefix = "\x1b]7501;";
    this.pendingStatus = "";
    if (!data.includes("\x1b")) return;
    for (const match of data.matchAll(/\x1b\]7501;([^\x07\x1b]{1,8192})(?:\x07|\x1b\\)/g)) {
      const status = parseTerminalProgramStatus(match[1]);
      // 目录信任带专用编号，只用于启动检查，不能当成主轮次的工具审批。
      if (status?.id === "startup/trust" && status.app === "codex" && status.state === "blocked" && status.kind === "permission")
        this.codexState = "trust";
      if (status?.id === "startup/trust" && status.state === "clear" && this.codexState === "trust") this.codexState = "clear";
      if (!status || status.id) continue;
      if (status.state === "clear" || status.app === "codex") this.codexState = status.state;
    }
    // 最后一个 ESC 也可能是跨块结束符的前半段。
    const start = data.lastIndexOf(prefix);
    if (start >= 0 && data.length - start <= prefix.length + 8193 && /^[^\x07\x1b]*\x1b?$/.test(data.slice(start + prefix.length)))
      this.pendingStatus = data.slice(start);
    else {
      const tail = data.slice(data.lastIndexOf("\x1b"));
      if (prefix.startsWith(tail)) this.pendingStatus = tail;
    }
  }

  /** 只记本次提交的边界，不保存按键或另存终端输出。 */
  markEnter(): void {
    this.afterEnter = 0;
    this.enteredAt = Date.now();
  }

  /** 只在确认切换时读取回车之后的输出，平时不解析终端内容。 */
  readModelResult() {
    if (!this.provider || this.provider === "claude" || !this.enteredAt || !this.afterEnter) return;
    // 恢复时 Antigravity 会在回执后继续刷历史。按块倒找标记，只解析附近的短片段。
    if (this.provider === "antigravity") {
      let remaining = this.afterEnter;
      for (let i = this.chunks.length - 1; i >= 0 && remaining > 0; i--) {
        const chunk = this.chunks[i];
        remaining -= chunk.length;
        const start = chunk.lastIndexOf("⎿");
        if (start < Math.max(0, -remaining)) continue;
        let output = chunk.slice(start, start + 2048);
        for (let j = i + 1; j < this.chunks.length && output.length < 2048; j++)
          output += this.chunks[j].slice(0, 2048 - output.length);
        return parseModelOutput(this.provider, output, this.enteredAt);
      }
      return;
    }
    return parseModelOutput(this.provider, this.readTail(Math.min(this.afterEnter, 65536)), this.enteredAt);
  }

  /**
   * 创建一个尾部缓冲。
   * @param maxChars - 最大保留字符数（<=0 表示禁用缓冲）。
   */
  constructor(maxChars: number, private readonly provider?: BuiltInAgentProviderId) {
    const n = Number(maxChars);
    this.maxChars = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  }

  /**
   * 追加一段输出。
   */
  append(data: string): void {
    if (!this.maxChars) return;
    const s = String(data || "");
    if (!s) return;
    if (this.provider === "codex") this.trackCodexStatus(s);
    this.chunks.push(s);
    this.afterEnter += s.length;
    this.totalChars += s.length;
    this.trimIfNeeded();
  }

  /**
   * 读取尾部最多 `maxChars` 字符（默认读取缓冲上限）。
   */
  readTail(maxChars?: number): string {
    if (!this.maxChars || this.totalChars <= 0) return "";
    const req = typeof maxChars === "number" && Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : this.maxChars;
    const limit = Math.min(req, this.maxChars, this.totalChars);
    if (limit <= 0) return "";

    let remaining = limit;
    const parts: string[] = [];
    for (let i = this.chunks.length - 1; i >= 0 && remaining > 0; i--) {
      const chunk = this.chunks[i];
      if (!chunk) continue;
      if (chunk.length <= remaining) {
        parts.push(chunk);
        remaining -= chunk.length;
      } else {
        parts.push(chunk.slice(chunk.length - remaining));
        remaining = 0;
      }
    }
    parts.reverse();
    return parts.join("");
  }

  /** 只处理 Codex 的接手快照，原始缓存和实时输出不变。 */
  snapshotForAttach(): string {
    if (this.provider !== "codex") return this.readTail(900_000);
    return createCodexReplaySnapshot(this.readTail(), this.discardedModes);
  }

  /**
   * 清空缓冲（释放内存）。
   */
  clear(): void {
    this.chunks = [];
    this.discardedModes = undefined;
    this.pendingStatus = "";
    this.codexState = undefined;
    this.afterEnter = this.enteredAt = 0;
    this.totalChars = 0;
  }

  /**
   * 按 maxChars 对尾部裁剪（仅裁剪头部）。
   */
  private trimIfNeeded(): void {
    if (!this.maxChars) return;
    if (this.totalChars <= this.maxChars) return;

    while (this.chunks.length > 0 && this.totalChars > this.maxChars) {
      const first = this.chunks[0] || "";
      const overflow = this.totalChars - this.maxChars;
      if (this.provider === "codex")
        (this.discardedModes ??= new CodexReplayModes()).discard(first.slice(0, overflow));
      // 需要裁剪的溢出量小于首块长度：只裁剪首块前缀并结束
      if (overflow < first.length) {
        this.chunks[0] = first.slice(overflow);
        this.totalChars = this.maxChars;
        return;
      }
      // 直接丢弃整块
      this.chunks.shift();
      this.totalChars -= first.length;
    }
    if (this.totalChars < 0) this.totalChars = 0;
  }
}

function uid() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 中文说明：合并额外环境变量，避免空 key 与非字符串值。
 */
function mergeExtraEnv(base: Record<string, string>, extra?: Record<string, string>): Record<string, string> {
  const next = { ...base };
  if (!extra || typeof extra !== "object") return next;
  for (const [key, value] of Object.entries(extra)) {
    const k = String(key || "").trim();
    if (!k) continue;
    if (value === undefined || value === null) continue;
    const v = typeof value === "string" ? value : String(value);
    if (os.platform() === "win32") {
      for (const existing of Object.keys(next)) {
        if (existing !== k && existing.toLowerCase() === k.toLowerCase()) delete next[existing];
      }
    }
    next[k] = v;
  }
  return next;
}

/**
 * 中文说明：将指定环境变量名追加到 WSLENV，确保传递到 WSL。
 */
export function appendWslEnv(existing: string | undefined, keys: string[]): string {
  const list = String(existing || "").split(":").filter(Boolean);
  const seen = new Set<string>();
  for (const item of list) {
    const base = String(item || "").split("/")[0];
    if (base) seen.add(base);
  }
  for (const key of keys) {
    if (!key || seen.has(key)) continue;
    list.push(key);
    seen.add(key);
  }
  return list.join(":");
}

type PtyIpcPendingState = {
  timer: NodeJS.Timeout | null;
  chunks: string[];
  totalChars: number;
  droppedChars: number;
};

type PtyPendingWindowsStartupState = {
  timer: NodeJS.Timeout | null;
  attempt: NodeJS.Immediate | null;
  startupNotice: string;
  startupCmd: string;
  selectStartupCmd?: () => string;
  mode: "windows" | "pwsh" | "cmd";
  frontendReady: boolean;
};

export type PtyOpenResult = {
  id: string;
  terminal: TerminalMode;
  distro?: string;
  fallbackReason?: string;
};

type CodexTerminalCapabilities = { supported: boolean; maxPromptPoints?: number };

export class PTYManager {
  private sessions = new Map<string, IPty>();
  private codexTranscriptJump = new WeakMap<IPty, Promise<CodexTerminalCapabilities | undefined>>();
  private ultrafastCatalogs = new WeakMap<IPty, Promise<string | undefined>>();
  private agyProfiles = new WeakMap<IPty, AgyProfile>();
  private modelReceipts = new WeakMap<IPty, ModelReceiptReader>();
  private bundledWindowsCodexPtys = new WeakSet<IPty>();
  private backlogs = new Map<string, PtyBacklogBuffer>();
  private ipcPendingById = new Map<string, PtyIpcPendingState>();
  private pendingWindowsStartupById = new Map<string, PtyPendingWindowsStartupState>();
  private pausedPtyIds = new Set<string>();
  private getWindows: () => BrowserWindow[];

  constructor(getWindows: () => BrowserWindow[], private readonly onClosed?: (id: string) => void) {
    this.getWindows = getWindows;
  }

  /** 同时记录会话目录和登录方式，私有历史也能跟随原命令行配置。 */
  getAgyProfile(id: string) {
    const session = this.sessions.get(id);
    return session && this.agyProfiles.get(session);
  }

  /** 只允许读取仍绑定在这个终端上的命令回执。 */
  async readModelReceipt(id: string) {
    const session = this.sessions.get(id);
    if (!session) return;
    const receipt = await this.modelReceipts.get(session)?.();
    if (session !== this.sessions.get(id)) return;
    // WSL 和宿主时钟可能有偏差，不能用回车时间让重绘的旧提示覆盖会话文件。
    return receipt ?? this.backlogs.get(id)?.readModelResult();
  }

  /** 菜单可能先于启动命令就绪，等终端选定清单，超时也不能猜用全局目录。 */
  async getUltrafastCatalog(id: string): Promise<string | undefined> {
    const session = this.sessions.get(id);
    const catalog = session && this.ultrafastCatalogs.get(session);
    if (!catalog) return;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("终端尚未启动")), 6_000);
    });
    try {
      const file = await Promise.race([catalog, timeout]);
      if (this.sessions.get(id) === session) return file;
    } finally {
      clearTimeout(timer);
    }
  }

  /** 只返回仍在运行的会话的 Codex 首尾跳转能力。 */
  async getCodexTranscriptJump(id: string): Promise<CodexTerminalCapabilities | undefined> {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    const supported = await this.codexTranscriptJump.get(session);
    return this.sessions.get(id) === session ? supported : undefined;
  }

  /**
   * 中文说明：安全向渲染进程发送 PTY 事件。
   * - 渲染进程 reload/导航切换期间 mainFrame 可能暂不可用，此时自动跳过并短暂退避；
   * - 避免控制台刷屏或触发主进程未捕获异常导致崩溃。
   * @param channel - IPC 通道名
   * @param payload - 发送负载
   */
  private sendToRenderer(channel: string, payload: unknown): void {
    const windows = this.getWindows();
    for (const win of windows) {
      safeWindowSend(win, channel, payload, {
        tag: 'pty',
        suppressMs: 800,
        logger: TERM_DEBUG ? dlog : undefined,
      });
    }
  }

  /** 按会话选择随包 ConPTY，加载失败时回退到系统宿主。 */
  private async spawnWindowsPty(file: string, args: string[], options: pty.IWindowsPtyForkOptions, env: Record<string, string> | undefined,
    admin: boolean, checkLaunch: () => void): Promise<IPty> {
    const isClaude = String(env?.CLAUDE_CODEXFLOW_PROVIDER_ID || '').toLowerCase() === 'claude';
    const isWindows10Codex = !isClaude && env?.CODEXFLOW_NOTIFY_PROVIDER_ID === 'codex'
      && await readWindowsDesktopVersion() === 'win10';
    checkLaunch();
    if (admin) {
      const proc = await spawnAdminPty({ file, args, ptyOptions: { ...options, useConptyDll: isClaude || isWindows10Codex } });
      if (isWindows10Codex && proc.backend === "bundled") this.bundledWindowsCodexPtys.add(proc);
      return proc;
    }
    if (isClaude || isWindows10Codex) {
      try {
        const proc = pty.spawn(file, args, { ...options, useConptyDll: true });
        if (isWindows10Codex) this.bundledWindowsCodexPtys.add(proc);
        return proc;
      } catch (error) {
        dlog(`[pty] bundled ConPTY fallback: ${String(error)}`);
      }
    }
    return pty.spawn(file, args, options);
  }

  /**
   * 中文说明：将 PTY 输出合并后再发送到渲染进程，降低高频输出下的 IPC 消息数量。
   *
   * 设计目标：
   * - 多终端并发 + 大量输出场景下，避免主/渲染进程消息队列被淹没；
   * - 避免渲染层因事件分发与 xterm 写入过于频繁而出现“白屏但任务仍在跑”的假死状态。
   *
   * @param id - PTY 会话 id
   * @param data - 本次新增输出片段
   */
  private enqueuePtyData(id: string, data: string): void {
    const key = String(id || "").trim();
    if (!key) return;
    const chunk = String(data || "");
    if (!chunk) return;

    let state = this.ipcPendingById.get(key);
    if (!state) {
      state = { timer: null, chunks: [], totalChars: 0, droppedChars: 0 };
      this.ipcPendingById.set(key, state);
    }

    state.chunks.push(chunk);
    state.totalChars += chunk.length;

    // 过载保护：仅保留尾部，避免 pending 在渲染侧卡顿时无限增长
    if (state.totalChars > PTY_IPC_MAX_PENDING_CHARS) {
      let overflow = state.totalChars - PTY_IPC_MAX_PENDING_CHARS;
      while (overflow > 0 && state.chunks.length > 0) {
        const first = state.chunks[0] || "";
        if (first.length <= overflow) {
          state.chunks.shift();
          overflow -= first.length;
          state.totalChars -= first.length;
          state.droppedChars += first.length;
          continue;
        }
        state.chunks[0] = first.slice(overflow);
        state.totalChars -= overflow;
        state.droppedChars += overflow;
        overflow = 0;
      }
    }

    if (state.timer) return;
    state.timer = setTimeout(() => {
      try { this.flushPtyData(key); } catch {}
    }, PTY_IPC_FLUSH_MS);
    try { (state.timer as any).unref?.(); } catch {}
  }

  /**
   * 中文说明：立刻发送一次合并后的 PTY 输出，并清空 pending。
   * @param id - PTY 会话 id
   */
  private flushPtyData(id: string): void {
    const state = this.ipcPendingById.get(id);
    if (!state) return;
    try {
      if (state.timer) {
        try { clearTimeout(state.timer); } catch {}
      }
    } finally {
      state.timer = null;
    }

    const dropped = state.droppedChars;
    state.droppedChars = 0;
    const data = state.chunks.length > 0 ? state.chunks.join("") : "";
    state.chunks = [];
    state.totalChars = 0;
    this.ipcPendingById.delete(id);

    if (!data && !dropped) return;
    if (dropped > 0) {
      // 中文说明：不把提示字样注入到终端输出流，避免破坏 TUI 的屏幕状态；仅在调试时记录。
      try { dlog(`[pty] ipc.drop id=${id} dropped=${dropped}`); } catch {}
    }
    const codexState = this.getCodexState(id);
    this.sendToRenderer('pty:data', codexState ? { id, data, codexState } : { id, data });
  }

  /**
   * 中文说明：在会话关闭/退出时清理 pending 定时器与缓存，避免泄漏。
   * 注意：此方法不会发送残留数据；需要保留“最后一批输出”的场景应调用 flushPtyData。
   * @param id - PTY 会话 id
   */
  private clearPendingPtyData(id: string): void {
    const state = this.ipcPendingById.get(id);
    if (!state) return;
    try {
      if (state.timer) {
        try { clearTimeout(state.timer); } catch {}
      }
    } catch {} finally {
      this.ipcPendingById.delete(id);
    }
  }

  /**
   * 判断异常是否来自“已退出 PTY 的 resize 请求”。
   *
   * @param error - 捕获到的异常
   * @returns 是否为已退出 PTY 的 resize 异常
   */
  private isExitedPtyResizeError(error: unknown): boolean {
    const message = String((error as any)?.message || error || "");
    return message.includes("Cannot resize a pty that has already exited");
  }

  /**
   * 按退出语义清理 PTY 会话，并通知前端解绑旧 PTY。
   *
   * @param id - PTY 会话 id
   * @param exitCode - 退出码，未知时可省略
   */
  private cleanupExitedSession(id: string, exitCode?: number): void {
    const key = String(id || "").trim();
    if (!key) return;
    const hadSession = this.sessions.has(key);
    // 先 flush，避免短命令最后一段输出卡在合并队列中。
    try { this.flushPtyData(key); } catch {}
    this.clearPendingWindowsStartup(key);
    this.sessions.delete(key);
    this.onClosed?.(key);
    try { this.clearPendingPtyData(key); } catch {}
    try { this.backlogs.get(key)?.clear(); } catch {}
    this.backlogs.delete(key);
    if (hadSession) {
      this.sendToRenderer('pty:exit', { id: key, exitCode });
    }
  }

  /** 登记 Windows 原生终端的启动命令，等待 xterm 双向连接稳定后执行。 */
  private queuePendingWindowsStartup(
    id: string,
    state: Pick<PtyPendingWindowsStartupState, "startupNotice" | "startupCmd" | "selectStartupCmd" | "mode">,
  ): void {
    if (!state.startupNotice && !state.startupCmd)
      return;
    const timer = setTimeout(() => {
      const pending = this.pendingWindowsStartupById.get(id);
      if (!pending)
        return;
      pending.frontendReady = true;
      this.schedulePendingWindowsStartup(id, "fallback");
    }, PTY_STARTUP_READY_FALLBACK_MS);
    try { timer.unref(); } catch {}
    this.pendingWindowsStartupById.set(id, {
      ...state,
      timer,
      attempt: null,
      frontendReady: false,
    });
  }

  /** 在当前一轮 IPC 消息处理完成后尝试释放原生终端启动命令。 */
  private schedulePendingWindowsStartup(id: string, source: "ready" | "resume" | "fallback"): void {
    const pending = this.pendingWindowsStartupById.get(id);
    if (!pending?.frontendReady || pending.attempt)
      return;
    pending.attempt = setImmediate(() => {
      const current = this.pendingWindowsStartupById.get(id);
      if (!current)
        return;
      current.attempt = null;
      if (!current.frontendReady || this.pausedPtyIds.has(id))
        return;
      this.pendingWindowsStartupById.delete(id);
      if (current.timer)
        clearTimeout(current.timer);
      const proc = this.sessions.get(id);
      if (!proc)
        return;
      if (current.startupNotice) {
        try { proc.write(current.startupNotice); } catch {}
      }
      if (!current.startupCmd)
        return;
      proc.write(`${current.selectStartupCmd?.() ?? current.startupCmd}\r`);
      dlog(`[pty] startupCmd executed source=${source} id=${id} shell=${current.mode}`);
    });
    try { pending.attempt.unref(); } catch {}
  }

  /** 清理尚未执行的原生终端启动命令及其计时器。 */
  private clearPendingWindowsStartup(id: string): void {
    const pending = this.pendingWindowsStartupById.get(id);
    if (pending?.timer)
      clearTimeout(pending.timer);
    if (pending?.attempt)
      clearImmediate(pending.attempt);
    this.pendingWindowsStartupById.delete(id);
    this.pausedPtyIds.delete(id);
  }

  /**
   * 获取当前仍处于活跃状态的 PTY 会话数量。
   */
  getActiveSessionCount(): number {
    return this.sessions.size;
  }

  /** 仅对能确认是当前终端宿主进程的进程号返回会话。 */
  findSessionIdByPid(pid: number): string | undefined {
    for (const [id, session] of this.sessions) {
      if (session.pid === pid) return id;
    }
    return undefined;
  }

  /** 判断指定 id 的 PTY 会话是否仍然存活。 */
  hasSession(id: string): boolean {
    return this.sessions.has(id);
  }

  /** 只供主进程核对编辑器所属的终端进程树。 */
  sessionPid(id: string) { return this.sessions.get(id)?.pid; }

  /**
   * 中文说明：读取指定 PTY 的尾部输出缓存（用于渲染进程 reload 后恢复终端内容）。
   * @param id - PTY id
   * @param maxChars - 读取字符上限（不传则使用默认上限）
   */
  getBacklog(id: string, maxChars?: number): string {
    const buf = this.backlogs.get(id);
    if (!buf) return "";
    return buf.readTail(maxChars);
  }

  /** 与终端同生共灭，窗口重接时无需等待下一次状态上报。 */
  getCodexState(id: string): CodexProgramState | undefined {
    return this.backlogs.get(id)?.codexState;
  }

  /** 先分发已合并的输出，再取同一时刻的屏幕快照；此后到达的片段只属于实时流。 */
  snapshotForAttach(id: string): string {
    this.flushPtyData(id);
    return this.backlogs.get(id)?.snapshotForAttach() ?? "";
  }

  /**
   * 打开一个 PTY 会话。
   * - 允许通过 opts.terminal 覆盖全局 settings.terminal，用于实现 Provider 级别环境隔离。
   */
  async openWSLConsole(opts: {
    admin?: boolean;
    authorized?: () => boolean;
    terminal?: TerminalMode; distro?: string; wslPath?: string; winPath?: string; cols?: number; rows?: number;
    startupCmd?: string; env?: Record<string, string>; baseEnvironment?: NodeJS.ProcessEnv;
    probeCodexTranscriptJump?: (target: { terminal: TerminalMode; distro?: string; cwd?: string; env: NodeJS.ProcessEnv }) => Promise<CodexTerminalCapabilities | undefined>;
    readModelReceipt?: ModelReceiptReader;
    modelProvider?: BuiltInAgentProviderId;
    agy?: AgyProfile;
    prepareEditor?: (env: Record<string, string>) => Promise<void>;
    prepareLaunch?: (terminal: TerminalMode, env: NodeJS.ProcessEnv) => Promise<{ startupCmd: string; env: NodeJS.ProcessEnv }>;
    prepareStartupCommand?: (terminal: TerminalMode, env: NodeJS.ProcessEnv, markUltrafast: (file: string) => void) => () => string;
    onWslStarted?: (id: string) => Promise<void> | void;
    onWslStopped?: (id: string) => void;
  }): Promise<PtyOpenResult> {
    const distro = opts.distro || 'Ubuntu-22.04';
    const wslPath = opts.wslPath || '~';
    const winPath = String(opts.winPath || '').trim();
    const cols = opts.cols || 80;
    const rows = opts.rows || 24;
    let startupCmd = opts.startupCmd || '';
    let selectStartupCmd: (() => string) | undefined;
    let startupNotice = "";
    let fallbackReason: string | undefined;

    const id = uid();

    /** 环境探测、提权与回退都可能跨过授权时限，不能再启动过期任务。 */
    const checkLaunch = () => {
      if (opts.authorized && !opts.authorized()) throw new Error("Session ended");
    };

    const terminalProxyEnabled = typeof (settings as any).getTerminalProxyEnabled === "function"
      ? (settings as any).getTerminalProxyEnabled() !== false
      : true;
    const terminalCapabilities = normalizeTerminalCapabilitySettings(
      settings.getTerminalCapabilitySettings(),
    );
    /**
     * 在刷新系统环境后应用会话覆盖、代理开关与终端能力，回退终端也遵循同一规则。
     */
    const prepareEnvironment = async (base: NodeJS.ProcessEnv, terminal: TerminalMode): Promise<Record<string, string>> => {
      const launch = opts.prepareLaunch ? await opts.prepareLaunch(terminal, base) : undefined;
      if (launch) startupCmd = launch.startupCmd;
      const clean = sanitizeInheritedTerminalColorEnvironment((launch?.env ?? base) as Record<string, string>);
      const merged = mergeExtraEnv(clean, opts.env);
      const filtered = terminalProxyEnabled ? merged : stripTerminalProxyEnvironment(merged);
      return applyTerminalCapabilityEnvironment(filtered, terminalCapabilities);
    };
    let termMode = (opts.terminal || settings.getSettings().terminal || 'wsl');
    if (opts.admin && (os.platform() !== "win32" || !["windows", "cmd", "pwsh"].includes(termMode)))
      throw new Error("Administrator terminals require a local Windows shell");
    let baseEnvironment = { ...(opts.baseEnvironment ?? process.env) };
    if (os.platform() === 'win32' && (termMode === 'windows' || termMode === 'pwsh' || termMode === 'cmd'))
      baseEnvironment = await refreshWindowsEnvironment(baseEnvironment);
    let env = await prepareEnvironment(baseEnvironment, termMode);
    const capabilityEnvKeys: string[] = [];
    if (terminalCapabilities.normalizeTerm && String(env.TERM || "").trim())
      capabilityEnvKeys.push("TERM");
    if (
      terminalCapabilities.trueColor
      && !Object.prototype.hasOwnProperty.call(env, "NO_COLOR")
      && String(env.COLORTERM || "").trim()
    )
      capabilityEnvKeys.push("COLORTERM");

    // 根据设置选择 WSL 或 Windows 本地终端
    let proc: IPty;
    let catalogFile: string | undefined;
    /** 仅在终端就绪、真正选定启动命令时记录兼容清单。 */
    const markUltrafast = (file: string) => { catalogFile = file; };
    if (os.platform() !== 'win32') {
      // 在非 Windows 环境使用本地 shell 便于开发调试
      const shell = process.env.SHELL || '/bin/bash';
      const args: string[] = [];
      // 联动指定的项目路径经过宿主路径规范化，在本地 POSIX 终端还原分隔符。
      const projectPath = winPath.replace(/\\/g, "/");
      selectStartupCmd = opts.prepareStartupCommand?.(termMode, env, markUltrafast);
      checkLaunch();
      proc = pty.spawn(shell, args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd: opts.env?.CF_LINK && projectPath.startsWith("/") ? projectPath : undefined,
        env
      });
    } else if (termMode === 'windows' || termMode === 'pwsh' || termMode === 'cmd') {
      // Windows 本地终端（Windows PowerShell / PowerShell 7 / CMD）
      const resolved = await resolveWindowsShell(termMode);
      await opts.prepareEditor?.(env);
      const shell = resolved.command;
      const args: string[] = termMode === 'cmd' ? ['/d', '/v:off'] : ['-NoLogo'];
      const cwd = winPath && winPath.trim().length > 0 ? winPath : undefined;
      selectStartupCmd = opts.prepareStartupCommand?.(termMode, env, markUltrafast);
      proc = await this.spawnWindowsPty(shell, args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env,
        conoutShare: terminalCapabilities.terminalsPerChannel
      }, opts.env, !!opts.admin, checkLaunch);
    } else {
      // WSL 模式
      let shell = 'wsl.exe';
      let args: string[] = [];
      if (os.platform() === 'win32') {
        // 中文说明：打开标签页不预先枚举 WSL 发行版；直接尝试指定 distro，避免点击热路径阻塞。
        args = opts.distro ? ['-d', distro] : [];
        if (opts.wslPath) {
          args.push('--cd', wslPath);
        }
      }
      if (os.platform() === 'win32') {
        const keys = [
          ...Object.keys(opts.env || {}).map(key => key === "CFCTL" ? "CFCTL/p" : key),
          ...capabilityEnvKeys,
        ].map((key) => String(key || "").trim())
          .filter(Boolean)
          .filter((key) => terminalProxyEnabled || !PROXY_ENV_KEYS.has(key.toLowerCase()));
        if (keys.length > 0) env.WSLENV = appendWslEnv(env.WSLENV, keys);
      }
      selectStartupCmd = opts.prepareStartupCommand?.(termMode, env, markUltrafast);
      checkLaunch();
      try {
        const wslPty = await spawnIsolatedWslConpty({
          file: shell,
          args,
          ptyOptions: {
            name: 'xterm-256color',
            cols,
            rows,
            cwd: undefined,
            env,
          },
          onFallback: (reason) => dlog(`[pty] bundled ConPTY fallback to system ConPTY: ${reason}`),
          onDiagnostic: (message) => dlog(`[pty] WSL protocol id=${id} ${message}`),
        });
        proc = wslPty;
        dlog(`[pty] WSL ConPTY backend=${wslPty.backend} host=isolated`);
      } catch (error: any) {
        // Linux 配置路径和启动参数无法用于 PowerShell，不能带着密钥回退。
        if (opts.agy?.customKey) throw error;
        env = await prepareEnvironment(await refreshWindowsEnvironment({ ...(opts.baseEnvironment ?? process.env) }), 'windows');
        const resolved = await resolveWindowsShell('windows');
        termMode = 'windows';
        selectStartupCmd = opts.prepareStartupCommand?.(termMode, env, markUltrafast);
        fallbackReason = 'wsl_spawn_failed';
        startupNotice = `CodexFlow: WSL 环境不可用，已切换到 PowerShell。${error?.message ? ` (${String(error.message)})` : ""}\r\n`;
        proc = await this.spawnWindowsPty(resolved.command, ['-NoLogo'], {
          name: 'xterm-256color',
          cols,
          rows,
          cwd: winPath || undefined,
          env,
          conoutShare: terminalCapabilities.terminalsPerChannel
        }, opts.env, false, checkLaunch);
      }
    }

    this.sessions.set(id, proc);
    if (opts.modelProvider === "antigravity") this.agyProfiles.set(proc, opts.agy ?? { dir: "", customKey: false });
    if (selectStartupCmd && startupCmd) {
      const select = selectStartupCmd;
      this.ultrafastCatalogs.set(proc, new Promise(resolve => {
        // 没有注入清单时也要通知已在等待的菜单使用原生目录。
        selectStartupCmd = () => {
          const command = select();
          resolve(catalogFile);
          return command;
        };
      }));
    }
    if (opts.readModelReceipt) this.modelReceipts.set(proc, opts.readModelReceipt);
    const probe = opts.probeCodexTranscriptJump;
    if (probe) {
      const isWsl = os.platform() === "win32" && termMode === "wsl";
      const target = { terminal: termMode, distro: isWsl ? opts.distro : undefined, cwd: (isWsl ? opts.wslPath : winPath) || undefined, env };
      this.codexTranscriptJump.set(proc, Promise.resolve().then(() => probe(target)).catch(() => undefined));
    }
    // 为该会话建立尾部缓冲，支持渲染进程 reload 后恢复滚动区
    this.backlogs.set(id, new PtyBacklogBuffer(PTY_BACKLOG_MAX_CHARS, opts.modelProvider));

    dlog(`[pty] open id=${id} mode=${os.platform() === 'win32' ? (termMode || 'wsl') : 'posix'} cols=${cols} rows=${rows} winCwd=${winPath || ''} wslCwd=${wslPath || ''}`);

    proc.onData((data: string) => {
      try { this.backlogs.get(id)?.append(data); } catch {}
      this.enqueuePtyData(id, data);
    });

    const agent = !!opts.modelProvider && !!startupCmd.trim();
    proc.onExit((evt: { exitCode: number; signal?: number }) => {
      const exitCode = evt.exitCode || (evt.signal ? 128 + evt.signal : evt.exitCode);
      const outputLost = os.platform() === "win32" && evt.signal === OUTPUT_LOST_SIGNAL;
      if ((outputLost || agent && exitCode) && this.sessions.get(id) === proc)
        this.enqueuePtyData(id, AGENT_EXIT_RESET + (outputLost ? outputLostNotice() : ""));
      this.cleanupExitedSession(id, exitCode);
      if (os.platform() === "win32" && termMode === "wsl") opts.onWslStopped?.(id);
    });
    const wslInitialization = os.platform() === "win32" && termMode === "wsl" && opts.onWslStarted
      ? Promise.resolve().then(() => opts.onWslStarted?.(id)).catch(() => undefined) : undefined;

    // Windows 原生终端等待前端绑定和首次 resize 稳定；WSL 在隔离宿主内独立门控。
    if (startupNotice || startupCmd) {
      const isWin = os.platform() === 'win32';
      const mode = isWin ? (termMode || 'wsl') : 'posix';
      const isWinShell = mode === 'windows' || mode === 'pwsh' || mode === 'cmd';
      // 只在内置引擎失败时让专用 shell 同步退出，避免后续消息落入命令提示符。
      if (isWinShell) {
        if (mode !== 'cmd' && opts.modelProvider === 'gemini')
          startupCmd = geminiPowerShellCommand(startupCmd);
        const onError = mode === 'cmd' ? ' || exit' : '; if (!$? -or $LASTEXITCODE) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }';
        this.queuePendingWindowsStartup(id, {
          startupNotice,
          startupCmd,
          selectStartupCmd: agent ? () => (selectStartupCmd?.() ?? startupCmd) + onError : selectStartupCmd,
          mode,
        });
      } else {
        setImmediate(async () => {
          if (wslInitialization) await wslInitialization;
          const p = this.sessions.get(id);
          if (!p) return;
          if (startupNotice) {
            try { p.write(startupNotice); } catch {}
          }
          if (!startupCmd) return;
          const onError = agent ? ' || exit $?' : '';
          if (isWin) {
            /** WSL 宿主就绪前只保存命令选择器，写入时才选择清单。 */
            const command = () => `bash -lc ${bashSingleQuote(selectStartupCmd?.() ?? startupCmd)}${onError}\r`;
            const frontendAwarePty = p as IPty & { writeWhenFrontendReady?: (data: string | (() => string)) => void };
            if (typeof frontendAwarePty.writeWhenFrontendReady === 'function') {
              frontendAwarePty.writeWhenFrontendReady(selectStartupCmd ? command : command());
              dlog(`[pty] startupCmd queued until frontend ready (wsl) id=${id}`);
            } else {
              p.write(command());
              dlog(`[pty] startupCmd executed (wsl-conpty) id=${id}`);
            }
          } else {
            p.write(`${selectStartupCmd?.() ?? startupCmd}${onError}\r`);
            dlog(`[pty] startupCmd executed (posix) id=${id}`);
          }
        });
      }
    }

    return { id, terminal: termMode as TerminalMode, distro, fallbackReason };
  }

  /**
   * 向指定 PTY 写入数据（等价于用户在终端中输入）。
   * @param id - PTY id
   * @param data - 写入内容
   */
  write(id: string, data: string) {
    const p = this.sessions.get(id);
    if (!p) return;
    // Win10 随包宿主会让 Codex 把前端单独发出的颜色应答当成输入。
    if (this.bundledWindowsCodexPtys.has(p)
      && /^\x1b\](?:10|11);rgb:[\da-f]{4}\/[\da-f]{4}\/[\da-f]{4}(?:\x07|\x1b\\)$/i.test(data)) return;
    if (data === "\r") this.backlogs.get(id)?.markEnter();
    p.write(data);
  }

  /**
   * 通知 PTY：xterm.js 已完成双向绑定；WSL 同步主题色，原生终端释放启动门控。
   * @param id PTY 会话 id
   * @param colors 当前终端主题的前景色与背景色
   */
  ready(id: string, colors?: Partial<TerminalPaletteColors>): void {
    const key = String(id || '').trim();
    const pendingWindowsStartup = this.pendingWindowsStartupById.get(key);
    if (pendingWindowsStartup) {
      pendingWindowsStartup.frontendReady = true;
      this.schedulePendingWindowsStartup(key, "ready");
    }
    const p = this.sessions.get(key) as (
      IPty & { markFrontendReady?: (colors?: Partial<TerminalPaletteColors>) => void }
    ) | undefined;
    if (typeof p?.markFrontendReady !== 'function')
      return;
    p.markFrontendReady(colors);
    dlog(`[pty] frontend ready id=${key} mode=wsl-conpty`);
  }

  /**
   * 调整指定 PTY 的终端尺寸。
   * @param id - PTY id
   * @param cols - 列数
   * @param rows - 行数
   */
  resize(id: string, cols: number, rows: number) {
    const p = this.sessions.get(id);
    if (p) {
      const c = Math.max(2, cols);
      const r = Math.max(2, rows);
      dlog(`[pty] resize id=${id} cols=${c} rows=${r}`);
      try {
        p.resize(c, r);
      } catch (e: any) {
        const message = String(e?.message || e || "");
        // 终端退出和窗口尺寸变化可能同时发生，resize 失败不应拖垮主进程。
        try { perfLogger.log(`[pty] resize failed id=${id} cols=${c} rows=${r} error=${message}`); } catch {}
        if (this.isExitedPtyResizeError(e)) {
          this.cleanupExitedSession(id);
        }
      }
    }
  }

  /**
   * 关闭并清理指定 PTY 会话。
   * @param id - PTY id
   */
  close(id: string) {
    const p = this.sessions.get(id);
    if (p) {
      try { p.kill(); } catch { /* noop */ }
      this.sessions.delete(id);
      this.onClosed?.(id);
    }
    this.clearPendingWindowsStartup(id);
    // 中文说明：关闭时尽量把最后的 pending 输出发送出去，避免 UI 看到“少一截”。
    try { this.flushPtyData(id); } catch {}
    try { this.clearPendingPtyData(id); } catch {}
    try { this.backlogs.get(id)?.clear(); } catch {}
    this.backlogs.delete(id);
  }

  // 可选：在前端重排期间暂停/恢复数据，降低竞态导致的错位/叠字
  /**
   * 暂停指定 PTY 的数据流（若底层实现支持）。
   * @param id - PTY id
   */
  pause(id: string) {
    const p = this.sessions.get(id);
    if (this.pendingWindowsStartupById.has(id))
      this.pausedPtyIds.add(id);
    dlog(`[pty] pause id=${id}`);
    try { p?.pause(); } catch {}
  }

  /**
   * 恢复指定 PTY 的数据流（若底层实现支持）。
   * @param id - PTY id
   */
  resume(id: string) {
    const p = this.sessions.get(id);
    dlog(`[pty] resume id=${id}`);
    try { p?.resume(); } catch {}
    this.pausedPtyIds.delete(id);
    this.schedulePendingWindowsStartup(id, "resume");
  }

  // 与前端清屏同步，通知 ConPTY 清除其内部缓冲（仅 Windows/ConPTY 有效，其他平台为 no-op）
  /**
   * 请求底层 PTY 清理内部缓冲（仅部分实现支持，如 Windows/ConPTY）。
   * @param id - PTY id
   */
  clear(id: string) {
    const p = this.sessions.get(id);
    try { (p as any)?.clear?.(); } catch {}
  }

  // 强制清理所有会话（例如应用退出时调用）
  /**
   * 强制清理所有 PTY 会话（通常用于应用退出流程）。
   */
  disposeAll() {
    for (const [id, p] of Array.from(this.sessions.entries())) {
      try { p.kill(); } catch {}
      this.clearPendingWindowsStartup(id);
      this.sessions.delete(id);
      this.onClosed?.(id);
      // 中文说明：同 close(id)，在全量清理时也尽量 flush 尾部输出。
      try { this.flushPtyData(id); } catch {}
      try { this.clearPendingPtyData(id); } catch {}
      try { this.backlogs.get(id)?.clear(); } catch {}
      this.backlogs.delete(id);
    }
  }
}
