// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fsp } from "node:fs";
import path from "node:path";
import { BrowserWindow } from "electron";
import { perfLogger } from "../log";
import { uncToWsl, type SessionsRootCandidate } from "../wsl";
import { getClaudeRootCandidatesFastAsync } from "../agentSessions/claude/discovery";
import { requestHistoryFastRefresh } from "../historyReconciler";

const CLAUDE_HOOK_FILENAME = "codexflow_stop_notify.js";
const CLAUDE_HOOK_TIMEOUT_MS = 5000;
const CLAUDE_NOTIFY_FILENAME = "codexflow_after_agent_notify.jsonl";
const CLAUDE_START_NOTIFY_FILENAME = "codexflow_start_notify.jsonl";
const CLAUDE_NOTIFY_POLL_INTERVAL_MS = 1200;
const CLAUDE_NOTIFY_READ_LIMIT_BYTES = 128 * 1024;

const CLAUDE_HOOK_SCRIPT = String.raw`#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/**
 * CodexFlow: Claude Code Stop hook -> 待确认的完成事件桥接
 *
 * 说明：
 * - Claude Code 会捕获 hook 的 stdout 用于解析 JSON（continue/suppressOutput 等）。
 * - 在部分环境下 hook 进程可能没有可用的 controlling TTY（/dev/tty/CONOUT$），直接写 OSC 可能丢失。
 * - 主通道：写入 JSONL 通知文件，供 CodexFlow 主进程轮询读取并转发给渲染进程。
 * - 兜底：当未注入 CodexFlow 环境变量时，尝试写入 OSC 9; 通知到真实终端。
 */
const fs = require("node:fs");
const path = require("node:path");

// 中文说明：诊断日志路径（用于排查 hook 是否执行与写入路径）。
const LOG_PATH = path.join(__dirname, "codexflow_stop_notify.log");
const LOG_MAX_BYTES = 256 * 1024;
const NOTIFY_PATH = path.join(__dirname, "${CLAUDE_NOTIFY_FILENAME}");
const NOTIFY_MAX_BYTES = 512 * 1024;
const ENV_TAB_ID = "CLAUDE_CODEXFLOW_TAB_ID";
const ENV_ENV_LABEL = "CLAUDE_CODEXFLOW_ENV_LABEL";
const ENV_PROVIDER_ID = "CLAUDE_CODEXFLOW_PROVIDER_ID";

/**
 * 中文说明：仅为 OSC 兜底通道压平成单行，避免换行打断终端通知载荷。
 */
function collapsePreviewForOsc(input) {
  const s = String(input || "");
  return s.replace(/\r/g, " ").replace(/\n/g, " ").replace(/\t/g, "  ").replace(/[ ][ ]+/g, " ").trim();
}

/**
 * 中文说明：按 Unicode code point 截断，保留正文中的真实换行与制表。
 */
function clip(input, limit) {
  const s = String(input || "");
  if (!s) return "";
  let out = "";
  let count = 0;
  for (const ch of s) {
    if (count >= limit) return out + "...";
    out += ch;
    count++;
  }
  return out;
}

/**
 * 中文说明：追加诊断日志（带简单截断，避免无限增长）。
 */
function appendLog(message) {
  try {
    const line = "[" + new Date().toISOString() + "] " + String(message || "") + "\n";
    try {
      const st = fs.statSync(LOG_PATH);
      if (st && typeof st.size === "number" && st.size > LOG_MAX_BYTES) {
        fs.writeFileSync(LOG_PATH, "", "utf8");
      }
    } catch {}
    fs.appendFileSync(LOG_PATH, line, "utf8");
  } catch {}
}

/**
 * 中文说明：记录关键流程日志，便于排查 hook 是否执行。
 */
function logInfo(message) {
  appendLog(message);
}

/**
 * 中文说明：追加 CodexFlow 通知 JSONL（供主进程轮询）。
 */
function appendNotifyLine(payload) {
  try {
    // 开始事件单独存放，避免共用配置的旧版程序将它误当作完成。
    const notifyPath = payload.notificationKind === "started" ? path.join(__dirname, "${CLAUDE_START_NOTIFY_FILENAME}") : NOTIFY_PATH;
    const line = JSON.stringify(payload || {}) + "\n";
    try {
      const st = fs.statSync(notifyPath);
      if (st && typeof st.size === "number" && st.size > NOTIFY_MAX_BYTES) {
        fs.writeFileSync(notifyPath, "", "utf8");
      }
    } catch {}
    fs.appendFileSync(notifyPath, line, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * 中文说明：构造 JSONL 事件负载（包含 tabId/环境标签等元数据）。
 */
function buildNotifyPayload(input) {
  const tabId = String(process.env[ENV_TAB_ID] || "").trim();
  const envLabel = String(process.env[ENV_ENV_LABEL] || "").trim();
  const providerId = String(process.env[ENV_PROVIDER_ID] || "claude").trim() || "claude";
  return {
    v: 1,
    eventId: String(process.pid) + "-" + String(Date.now()),
    providerId,
    tabId: tabId || "",
    envLabel: envLabel || "",
    preview: String(input?.preview || ""),
    previewEscapedWhitespace: !!input?.previewEscapedWhitespace,
    timestamp: new Date().toISOString(),
    sessionId: typeof input?.sessionId === "string" ? input.sessionId : "",
    cwd: typeof input?.cwd === "string" ? input.cwd : "",
    transcriptPath: typeof input?.transcriptPath === "string" ? input.transcriptPath : "",
  };
}

/**
 * 中文说明：读取 stdin（Claude Code 会向 hook 的 stdin 写入 JSON）。
 */
function safeReadStdin() {
  try {
    const buf = fs.readFileSync(0);
    return Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf || "");
  } catch {
    return "";
  }
}

/**
 * 中文说明：安全解析 JSON；失败则返回 null。
 */
function safeParseJson(text) {
  try { return JSON.parse(String(text || "")); } catch { return null; }
}

/**
 * 中文说明：移除可能破坏终端状态的控制字符，但保留换行/回车/制表供 JSONL 预览展示。
 */
function stripControlChars(input) {
  const s = String(input || "");
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, " ");
}

/**
 * 中文说明：从 content 中提取可读文本（兼容 string / array / object）。
 */
function extractTextFromContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const p of content) {
      if (typeof p === "string") { parts.push(p); continue; }
      if (p && typeof p === "object") {
        if (typeof p.text === "string") { parts.push(p.text); continue; }
        if (typeof p.content === "string") { parts.push(p.content); continue; }
      }
    }
    return parts.join("\n");
  }
  if (content && typeof content === "object") {
    if (typeof content.text === "string") return content.text;
    if (typeof content.content === "string") return content.content;
    if (Array.isArray(content.content)) return extractTextFromContent(content.content);
  }
  return "";
}

/**
 * 中文说明：判断是否为 Claude/assistant 角色。
 */
function isAssistantRole(role) {
  const v = String(role || "").toLowerCase();
  return v === "assistant" || v === "claude" || v === "ai";
}

/**
 * 中文说明：从单条 JSONL 记录中提取 Claude 回复文本。
 */
function extractPreviewFromEntry(entry) {
  if (!entry || typeof entry !== "object") return "";
  const msg = entry.message && typeof entry.message === "object" ? entry.message : entry;
  const role = msg.role ?? entry.role ?? msg.sender ?? entry.sender ?? msg.type ?? entry.type;
  if (!isAssistantRole(role)) return "";
  const content = msg.content ?? entry.content ?? msg.message ?? "";
  return extractTextFromContent(content);
}

/**
 * 中文说明：从 transcript 的尾部读取最近的 Claude 回复。
 */
function extractPreviewFromTranscript(transcriptPath) {
  const p = typeof transcriptPath === "string" ? transcriptPath.trim() : "";
  if (!p) return "";
  let st;
  try { st = fs.statSync(p); } catch { return ""; }
  if (!st || !st.isFile || !st.isFile()) return "";
  const size = typeof st.size === "number" ? st.size : 0;
  if (size <= 0) return "";
  const maxBytes = 512 * 1024;
  const readSize = Math.min(size, maxBytes);
  let buffer = Buffer.alloc(readSize);
  let fd;
  try { fd = fs.openSync(p, "r"); } catch { return ""; }
  try {
    fs.readSync(fd, buffer, 0, readSize, size - readSize);
  } catch {}
  try { fs.closeSync(fd); } catch {}
  let text = "";
  try { text = buffer.toString("utf8"); } catch { return ""; }
  const lines = text.split(/\r?\n/);
  if (size > readSize && lines.length > 0) lines.shift();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = String(lines[i] || "").trim();
    if (!line) continue;
    const obj = safeParseJson(line);
    if (!obj) continue;
    const preview = extractPreviewFromEntry(obj);
    if (preview && String(preview).trim()) return String(preview);
  }
  return "";
}

/**
 * 中文说明：同步等待指定毫秒，供 hook 在 transcript 落盘稍慢时短暂重试。
 */
function sleepSync(ms) {
  const waitMs = Math.max(0, Number(ms) || 0);
  if (waitMs <= 0) return;
  try {
    if (typeof Atomics === "object" && typeof SharedArrayBuffer === "function") {
      const buf = new SharedArrayBuffer(4);
      const arr = new Int32Array(buf);
      Atomics.wait(arr, 0, 0, waitMs);
      return;
    }
  } catch {}
  const end = Date.now() + waitMs;
  while (Date.now() < end) {}
}

/**
 * 中文说明：从 transcript 中读取回复；若首次为空，短暂重试等待 Claude 写完 JSONL。
 */
function extractPreviewFromTranscriptWithRetry(transcriptPath) {
  const first = extractPreviewFromTranscript(transcriptPath);
  if (first && String(first).trim()) return first;
  const deadline = Date.now() + 1600;
  while (Date.now() < deadline) {
    sleepSync(160);
    const next = extractPreviewFromTranscript(transcriptPath);
    if (next && String(next).trim()) return next;
  }
  return "";
}

/**
 * 中文说明：尝试将 OSC 序列写入真实终端（而非 stdout/stderr）。
 */
function writeOscToControllingTty(oscText) {
  const text = String(oscText || "");
  if (!text) return false;

  if (process.platform === "win32") {
    // 裸 CONOUT$ 在新版 Node.js 中可能被当作普通文件写入当前项目目录。
    const targets = ["\\\\.\\CONOUT$"];
    for (const p of targets) {
      try {
        const fd = fs.openSync(p, "w");
        try { fs.writeSync(fd, text); } finally { try { fs.closeSync(fd); } catch {} }
        return true;
      } catch {}
    }
    return false;
  }

  try {
    const fd = fs.openSync("/dev/tty", "w");
    try { fs.writeSync(fd, text); } finally { try { fs.closeSync(fd); } catch {} }
    return true;
  } catch {
    return false;
  }
}

const raw = safeReadStdin();
const data = safeParseJson(raw) || {};
if (data.hook_event_name === "UserPromptSubmit" || data.hook_event_name === "StopFailure") {
  if (!data.agent_id && !data.agent_type) {
    const notificationKind = data.hook_event_name === "StopFailure" ? "failed" : "started";
    appendNotifyLine({ ...buildNotifyPayload({ sessionId: data.session_id, cwd: data.cwd, transcriptPath: data.transcript_path }), notificationKind });
  }
  try { process.stdout.write(JSON.stringify({ continue: true, suppressOutput: true })); } catch {}
  process.exit(0);
}
if (data.hook_event_name === "Notification" || data.hook_event_name === "PreToolUse") {
  const isQuestion = data.hook_event_name === "PreToolUse" && data.tool_name === "AskUserQuestion";
  const isPrompt = data.hook_event_name === "Notification" && /^(permission_prompt|elicitation_dialog)$/.test(data.notification_type || "");
  if (isQuestion || isPrompt) {
    const questions = Array.isArray(data.tool_input?.questions) ? data.tool_input.questions : [];
    const preview = clip(stripControlChars(isQuestion
      ? questions.map((item) => String(item?.question || "")).filter(Boolean).join("\n") || "Claude needs your response."
      : String(data.message || "Claude needs your approval.")), 240);
    appendNotifyLine({ ...buildNotifyPayload({ preview, sessionId: data.session_id, cwd: data.cwd, transcriptPath: data.transcript_path }), notificationKind: "attention" });
  }
  try { process.stdout.write(JSON.stringify({ continue: true, suppressOutput: true })); } catch {}
  process.exit(0);
}
logInfo("start pid=" + process.pid + " inputBytes=" + raw.length);
const directResponse =
  (typeof data.last_assistant_message === "string" ? data.last_assistant_message : "") ||
  (typeof data.assistant_response === "string" ? data.assistant_response : "") ||
  (typeof data.response === "string" ? data.response : "") ||
  (typeof data.output === "string" ? data.output : "");
const transcriptPath = typeof data.transcript_path === "string" ? data.transcript_path : "";
const fromTranscript = directResponse ? "" : extractPreviewFromTranscriptWithRetry(transcriptPath);
const previewSource = directResponse || fromTranscript;
const preview = clip(stripControlChars(previewSource), 240);

const ESC = "\u001b";
const BEL = "\u0007";
const payload = collapsePreviewForOsc(preview) || "agent-turn-complete";
const osc = ESC + "]9;" + payload + BEL;

const notifyPayload = buildNotifyPayload({
  preview,
  sessionId: typeof data.session_id === "string" ? data.session_id : "",
  cwd: typeof data.cwd === "string" ? data.cwd : "",
  transcriptPath,
});
const notifyOk = appendNotifyLine(notifyPayload);
const hasCodexFlowEnv = !!(String(process.env[ENV_TAB_ID] || "").trim() || String(process.env[ENV_ENV_LABEL] || "").trim() || String(process.env[ENV_PROVIDER_ID] || "").trim());

// 中文说明：当注入了 CodexFlow 环境变量时，优先走 JSONL 桥接，避免 /dev/tty 不可用导致通知丢失。
if (!(notifyOk && hasCodexFlowEnv)) {
  writeOscToControllingTty(osc);
}
logInfo("notify=" + (notifyOk ? "1" : "0") + " hasEnv=" + (hasCodexFlowEnv ? "1" : "0") + " previewLen=" + String(preview || "").length);

try { process.stdout.write(JSON.stringify({ continue: true, suppressOutput: true })); } catch {}
process.exit(0);
`;

type HookItem = { type?: string; command?: string; timeout?: number };
type HookGroup = { matcher?: string; hooks?: HookItem[] };
type WriteFileResult = { ok: boolean; changed: boolean };

/**
 * 中文说明：记录 Claude 通知配置的调试日志。
 */
function logClaudeNotification(message: string) {
  try { perfLogger.log(`[claude.notify] ${message}`); } catch {}
}

/**
 * 中文说明：确保目录存在。
 */
async function ensureDir(dirPath: string): Promise<void> {
  try { await fsp.mkdir(dirPath, { recursive: true }); } catch {}
}

/**
 * 中文说明：仅在内容变化时写入文件，避免无意义覆盖。
 */
async function writeFileIfChanged(filePath: string, content: string): Promise<WriteFileResult> {
  try {
    const current = await fsp.readFile(filePath, "utf8");
    if (current === content) return { ok: true, changed: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") return { ok: false, changed: false };
  }
  try {
    await ensureDir(path.dirname(filePath));
    await fsp.writeFile(filePath, content, "utf8");
    return { ok: true, changed: true };
  } catch (error) {
    logClaudeNotification(`write script failed path=${filePath} error=${String(error)}`);
    return { ok: false, changed: false };
  }
}

/**
 * 中文说明：安全读取 JSON 配置；解析失败则返回 null。
 */
async function readJsonFile(filePath: string): Promise<any | null> {
  try {
    let raw = "";
    try {
      raw = await fsp.readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    }
    return raw.trim() ? JSON.parse(raw) : {};
  } catch (error) {
    logClaudeNotification(`read settings failed path=${filePath} error=${String(error)}`);
    return null;
  }
}

/**
 * 中文说明：将对象写回 JSON 文件（统一 2 空格缩进）。
 */
async function writeJsonFile(filePath: string, data: any): Promise<boolean> {
  try {
    await ensureDir(path.dirname(filePath));
    const body = JSON.stringify(data ?? {}, null, 2) + "\n";
    await fsp.writeFile(filePath, body, "utf8");
    return true;
  } catch (error) {
    logClaudeNotification(`write settings failed path=${filePath} error=${String(error)}`);
    return false;
  }
}

/**
 * 中文说明：判断 hook 是否已指向 CodexFlow 的 Claude 通知脚本。
 */
function isClaudeHookCommand(command: unknown): boolean {
  // 中文说明：兼容历史遗留的 .sh/.ps1 版本：统一识别并替换为当前 .js hook，避免旧 hook 失败或重复触发。
  return typeof command === "string" && command.toLowerCase().includes("codexflow_stop_notify");
}

/**
 * 中文说明：构造 Claude Stop hook 的执行命令（区分 Windows/WSL）。
 */
function buildClaudeHookCommand(rootPath: string, candidate: SessionsRootCandidate): string | null {
  const isWsl = candidate.source === "wsl" || candidate.kind === "unc";
  if (isWsl) {
    const wsl = uncToWsl(rootPath);
    if (!wsl?.wslPath) return null;
    const posixPath = path.posix.join(wsl.wslPath, "hooks", CLAUDE_HOOK_FILENAME);
    return `node "${posixPath}"`;
  }
  const winPath = path.join(rootPath, "hooks", CLAUDE_HOOK_FILENAME);
  return `node "${winPath}"`;
}

/**
 * 按事件匹配条件维护 CodexFlow 通知钩子，保留用户自己的钩子。
 */
function ensureClaudeHooks(groups: HookGroup[], command: string, matcher = ""): { groups: HookGroup[]; changed: boolean } {
  const nextGroups: HookGroup[] = [];
  let changed = false;
  let found = false;

  for (const rawGroup of groups) {
    if (!rawGroup || typeof rawGroup !== "object") {
      nextGroups.push(rawGroup as HookGroup);
      continue;
    }
    const group: HookGroup = { ...rawGroup };
    const rawHooks = Array.isArray(group.hooks) ? group.hooks : [];
    const nextHooks: HookItem[] = [];

    for (const rawHook of rawHooks) {
      if (rawHook && typeof rawHook === "object" && isClaudeHookCommand(rawHook.command)) {
        if (!found && String(group.matcher || "") === matcher) {
          const needsUpdate = rawHook.type !== "command" || rawHook.command !== command || rawHook.timeout !== CLAUDE_HOOK_TIMEOUT_MS;
          const updated: HookItem = { ...rawHook, type: "command", command, timeout: CLAUDE_HOOK_TIMEOUT_MS };
          nextHooks.push(updated);
          if (needsUpdate) changed = true;
          found = true;
        } else {
          changed = true;
        }
        continue;
      }
      nextHooks.push(rawHook);
    }

    if (!Array.isArray(group.hooks)) {
      changed = true;
      group.hooks = nextHooks;
    } else if (nextHooks.length !== rawHooks.length) {
      changed = true;
      group.hooks = nextHooks;
    } else if (nextHooks !== rawHooks) {
      group.hooks = nextHooks;
    }

    // 中文说明：若该 matcher 组内的 hooks 被清理为空（通常是历史遗留的 codexflow_stop_notify.* 重复项），
    // 则不保留空组，避免 Claude Code 侧反复扫描无效 matcher。
    if (rawHooks.length > 0 && nextHooks.length === 0) {
      changed = true;
      continue;
    }

    nextGroups.push(group);
  }

  if (!found) {
    nextGroups.push({
      matcher,
      hooks: [{ type: "command", command, timeout: CLAUDE_HOOK_TIMEOUT_MS }],
    });
    changed = true;
  }

  return { groups: nextGroups, changed };
}

/**
 * 确保 Claude 设置包含开始、完成与等待输入钩子。
 */
function ensureClaudeSettings(raw: any, command: string): { next: any; changed: boolean } {
  const base = raw && typeof raw === "object" ? { ...raw } : {};
  const hooks = base.hooks && typeof base.hooks === "object" ? { ...(base.hooks as any) } : {};
  const stopGroups = Array.isArray(hooks.Stop) ? hooks.Stop as HookGroup[] : [];
  const { groups: nextGroups, changed: hooksChanged } = ensureClaudeHooks(stopGroups, command);

  if (!Array.isArray(hooks.Stop)) hooks.Stop = [];
  hooks.Stop = nextGroups;
  let attentionChanged = false;
  for (const [event, matcher] of [["UserPromptSubmit", ""], ["StopFailure", ""], ["PreToolUse", "^AskUserQuestion$"], ["Notification", "^(permission_prompt|elicitation_dialog)$"]]) {
    const result = ensureClaudeHooks(Array.isArray(hooks[event]) ? hooks[event] : [], command, matcher);
    hooks[event] = result.groups;
    attentionChanged = attentionChanged || result.changed;
  }
  base.hooks = hooks;

  return { next: base, changed: hooksChanged || attentionChanged || !Array.isArray(raw?.hooks?.Stop) };
}

/**
 * 中文说明：对单个 Claude 根目录写入通知 hook 与脚本。
 */
async function ensureClaudeNotificationsAtRoot(candidate: SessionsRootCandidate): Promise<void> {
  const rootPath = String(candidate.path || "").trim();
  if (!rootPath) return;

  const scriptPath = path.join(rootPath, "hooks", CLAUDE_HOOK_FILENAME);
  const settingsPath = path.join(rootPath, "settings.json");
  const command = buildClaudeHookCommand(rootPath, candidate);
  if (!command) return;

  const scriptResult = await writeFileIfChanged(scriptPath, CLAUDE_HOOK_SCRIPT);
  if (!scriptResult.ok) return;
  const scriptChanged = scriptResult.changed;
  const current = await readJsonFile(settingsPath);
  if (current == null) return;

  const { next, changed } = ensureClaudeSettings(current, command);
  const settingsChanged = changed ? await writeJsonFile(settingsPath, next) : false;

  if (scriptChanged || settingsChanged) {
    logClaudeNotification(`ensure notifications root=${rootPath} script=${scriptChanged ? "1" : "0"} settings=${settingsChanged ? "1" : "0"}`);
  }
}

let inflight: Promise<void> | null = null;

/**
 * 中文说明：确保所有 Claude Code 根目录都配置完成通知 hook。
 */
export async function ensureAllClaudeNotifications(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    let roots: SessionsRootCandidate[] = [];
    try {
      roots = await getClaudeRootCandidatesFastAsync(true, undefined, false);
    } catch (error) {
      logClaudeNotification(`list roots failed: ${String(error)}`);
      return;
    }

    for (const root of roots) {
      try { await ensureClaudeNotificationsAtRoot(root); } catch {}
    }
  })().finally(() => { inflight = null; });
  return inflight;
}

type ClaudeNotifyEntry = {
  notificationKind?: "attention" | "started" | "failed";
  v?: number;
  eventId?: string;
  providerId?: string;
  tabId?: string;
  envLabel?: string;
  preview?: string;
  previewEscapedWhitespace?: boolean;
  timestamp?: string;
  sessionId?: string;
  cwd?: string;
  transcriptPath?: string;
};

type ClaudeNotifySource = {
  isActive?: () => boolean;
  filePath: string;
  offset: number;
  remainder: string;
};

const claudeNotifySources = new Map<string, ClaudeNotifySource>();
let claudeNotifyTimer: NodeJS.Timeout | null = null;
let claudeNotifyPolling = false;
let claudeNotifyWindowGetter: (() => BrowserWindow | null) | null = null;
let claudeNotifyBridgeGeneration = 0;

/**
 * 中文说明：列出需要监听的 Claude 通知文件路径（Windows/UNC）。
 */
async function listClaudeNotifyFiles(): Promise<string[]> {
  try {
    const roots = await getClaudeRootCandidatesFastAsync(true, undefined, false);
    return roots.flatMap((root) => [CLAUDE_NOTIFY_FILENAME, CLAUDE_START_NOTIFY_FILENAME].map((name) => path.join(root.path, "hooks", name)));
  } catch (error) {
    logClaudeNotification(`list notify files failed: ${String(error)}`);
    return [];
  }
}

/**
 * 中文说明：同步通知源列表，保留已有读取偏移。
 */
async function syncClaudeNotifySources(paths: string[], generation = claudeNotifyBridgeGeneration, isActive?: () => boolean): Promise<void> {
  if (generation !== claudeNotifyBridgeGeneration) return;
  const normalized = new Set<string>();
  for (const p of paths) {
    const key = String(p || "").replace(/\\/g, "/").toLowerCase();
    if (key) normalized.add(key);
  }
  for (const [key, source] of Array.from(claudeNotifySources.entries())) {
    if (!isActive && !source.isActive && !normalized.has(key)) {
      claudeNotifySources.delete(key);
      try { logClaudeNotification(`notify source removed path=${source.filePath}`); } catch {}
    }
  }
  await Promise.all(paths.map(async (p) => {
    const key = String(p || "").replace(/\\/g, "/").toLowerCase();
    if (!key || claudeNotifySources.has(key) || isActive?.() === false) return;
    let offset = 0;
    try {
      const st = await fsp.stat(p);
      if (st && st.isFile && st.isFile()) offset = typeof st.size === "number" ? st.size : 0;
    } catch {}
    if (generation !== claudeNotifyBridgeGeneration) return;
    if (isActive?.() !== false) claudeNotifySources.set(key, { filePath: p, offset, remainder: "", isActive });
    try { logClaudeNotification(`notify source added path=${p} offset=${offset}`); } catch {}
  }));
}

/**
 * 中文说明：解析单行 JSONL，失败则返回 null。
 */
function parseClaudeNotifyLine(line: string): ClaudeNotifyEntry | null {
  const raw = String(line || "").trim();
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return null;
    return obj as ClaudeNotifyEntry;
  } catch {
    return null;
  }
}

/**
 * 中文说明：从通知文件中读取新增内容并解析为事件列表。
 */
async function readClaudeNotifyEntries(source: ClaudeNotifySource): Promise<ClaudeNotifyEntry[]> {
  try {
    const st = await fsp.stat(source.filePath);
    if (!st || !st.isFile || !st.isFile()) return [];
    const size = typeof st.size === "number" ? st.size : 0;
    if (size < source.offset) {
      source.offset = 0;
      source.remainder = "";
    }
    if (size === source.offset) return [];

    let start = source.offset;
    let length = size - start;
    if (length > CLAUDE_NOTIFY_READ_LIMIT_BYTES) {
      start = Math.max(0, size - CLAUDE_NOTIFY_READ_LIMIT_BYTES);
      length = size - start;
      source.remainder = "";
      logClaudeNotification(`notify tail read: path=${source.filePath} len=${length}`);
    }

    const fd = await fsp.open(source.filePath, "r");
    const buf = Buffer.alloc(length);
    let bytesRead = 0;
    try {
      const result = await fd.read(buf, 0, length, start);
      bytesRead = result.bytesRead;
    } finally { try { await fd.close(); } catch {} }
    source.offset = start + bytesRead;

    const text = source.remainder + buf.subarray(0, bytesRead).toString("utf8");
    const lines = text.split(/\r?\n/);
    source.remainder = lines.pop() || "";
    const out: ClaudeNotifyEntry[] = [];
    for (const line of lines) {
      const entry = parseClaudeNotifyLine(line);
      if (entry) out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 中文说明：将 Claude 通知事件转发给渲染进程，并用 transcriptPath 触发精确历史刷新。
 */
function emitClaudeNotify(entry: ClaudeNotifyEntry, sourcePath?: string): void {
  if (entry.notificationKind && !String(entry.tabId || "").trim()) return;
  const win = claudeNotifyWindowGetter ? claudeNotifyWindowGetter() : null;
  try {
    requestHistoryFastRefresh({
      providerId: "claude",
      filePath: entry.transcriptPath,
      sourcePath,
      sessionId: entry.sessionId,
      cwd: entry.cwd,
    });
  } catch {}
  if (!win) return;
  const providerId = String(entry.providerId || "claude").toLowerCase();
  if (providerId && providerId !== "claude") return;
  const payload: {
    notificationKind?: "attention" | "started" | "failed";
    providerId: "claude";
    tabId: string;
    envLabel: string;
    preview: string;
    previewEscapedWhitespace?: boolean;
    timestamp: string;
    eventId: string;
    threadId: string;
  } = {
    providerId: "claude" as const,
    tabId: entry.tabId ? String(entry.tabId) : "",
    envLabel: entry.envLabel ? String(entry.envLabel) : "",
    preview: entry.preview ? String(entry.preview) : "",
    timestamp: entry.timestamp ? String(entry.timestamp) : "",
    eventId: entry.eventId ? String(entry.eventId) : "",
    threadId: String(entry.sessionId || "").trim(),
  };
  if (entry.notificationKind === "attention") payload.notificationKind = "attention";
  if (entry.notificationKind === "started") payload.notificationKind = "started";
  if (entry.notificationKind === "failed") payload.notificationKind = "failed";
  if (typeof entry.previewEscapedWhitespace === "boolean")
    payload.previewEscapedWhitespace = entry.previewEscapedWhitespace;
  try {
    win.webContents.send("notifications:externalAgentComplete", payload);
    logClaudeNotification(`notify event tab=${payload.tabId || "n/a"} previewLen=${payload.preview.length}`);
  } catch (error) {
    logClaudeNotification(`emit notify failed: ${String(error)}`);
  }
}

/**
 * 中文说明：轮询读取 Claude 通知文件，避免依赖不稳定的 /dev/tty/CONOUT$。
 */
async function pollClaudeNotifyFiles(): Promise<void> {
  if (claudeNotifyPolling) return;
  const generation = claudeNotifyBridgeGeneration;
  claudeNotifyPolling = true;
  try {
    for (const [key, source] of Array.from(claudeNotifySources.entries())) {
      if (generation !== claudeNotifyBridgeGeneration) return;
      if (source.isActive?.() === false) {
        claudeNotifySources.delete(key);
        continue;
      }
      const entries = await readClaudeNotifyEntries(source);
      if (generation !== claudeNotifyBridgeGeneration) return;
      if (!entries.length) continue;
      for (const entry of entries) {
        if (generation !== claudeNotifyBridgeGeneration) return;
        emitClaudeNotify(entry, source.filePath);
      }
    }
  } finally {
    if (generation === claudeNotifyBridgeGeneration) claudeNotifyPolling = false;
  }
}

/**
 * 中文说明：启动 Claude 通知桥接（重复调用只刷新源列表）。
 */
export async function startClaudeNotificationBridge(
  getWindow: () => BrowserWindow | null, wsl?: { roots: SessionsRootCandidate[]; isActive: () => boolean },
): Promise<void> {
  const generation = claudeNotifyBridgeGeneration;
  claudeNotifyWindowGetter = getWindow;
  const roots = wsl ? wsl.roots : [];
  if (wsl) {
    for (const root of roots) {
      if (!wsl.isActive()) return;
      try { await ensureClaudeNotificationsAtRoot(root); } catch {}
    }
  }
  const paths = wsl ? roots.flatMap((root) => [CLAUDE_NOTIFY_FILENAME, CLAUDE_START_NOTIFY_FILENAME].map((name) => path.join(root.path, "hooks", name))) : await listClaudeNotifyFiles();
  if (generation !== claudeNotifyBridgeGeneration) return;
  await syncClaudeNotifySources(paths, generation, wsl?.isActive);
  if (generation !== claudeNotifyBridgeGeneration) return;
  if (!wsl) try {
    const watchList = await Promise.all(paths.map(async (p) => {
      try {
        const st = await fsp.stat(p);
        return `${p}${st.isFile() ? "" : " (missing)"}`;
      } catch {
        return `${p} (missing)`;
      }
    }));
    if (generation !== claudeNotifyBridgeGeneration) return;
    logClaudeNotification(`notify bridge watch=${watchList.join(" | ") || "none"}`);
  } catch {}
  if (claudeNotifyTimer) return;
  claudeNotifyTimer = setInterval(() => {
    void pollClaudeNotifyFiles();
  }, CLAUDE_NOTIFY_POLL_INTERVAL_MS);
  try { logClaudeNotification(`notify bridge started sources=${claudeNotifySources.size}`); } catch {}
}

/**
 * 中文说明：停止 Claude 通知桥接。
 */
export function stopClaudeNotificationBridge(): void {
  claudeNotifyBridgeGeneration += 1;
  if (claudeNotifyTimer) {
    try { clearInterval(claudeNotifyTimer); } catch {}
  }
  claudeNotifyTimer = null;
  claudeNotifyPolling = false;
  claudeNotifyWindowGetter = null;
  claudeNotifySources.clear();
}
