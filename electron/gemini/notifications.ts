// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fsp } from "node:fs";
import path from "node:path";
import { BrowserWindow } from "electron";
import { perfLogger } from "../log";
import { uncToWsl, type SessionsRootCandidate } from "../wsl";
import { getGeminiRootCandidatesFastAsync } from "../agentSessions/gemini/discovery";
import { requestHistoryFastRefresh } from "../historyReconciler";

const GEMINI_HOOK_FILENAME = "codexflow_after_agent_notify.js";
const GEMINI_NOTIFY_FILENAME = "codexflow_after_agent_notify.jsonl";
const GEMINI_START_NOTIFY_FILENAME = "codexflow_start_notify.jsonl";
const GEMINI_HOOK_TIMEOUT_MS = 8000;
const GEMINI_NOTIFY_POLL_INTERVAL_MS = 1200;
const GEMINI_NOTIFY_READ_LIMIT_BYTES = 128 * 1024;

const GEMINI_HOOK_SCRIPT = String.raw`#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/**
 * CodexFlow: Gemini CLI AfterAgent hook -> OSC 9; agent-turn-complete
 *
 * 重要说明：
 * - Gemini CLI 会捕获 hook 的 stdout/stderr（用于 JSON 解析与遥测记录），默认不会把它们透传到终端。
 * - 因此这里不能依赖 stdout/stderr 来触发 CodexFlow 的 PTY 捕获：
 *   - 主通道：写入 JSONL 通知文件，供 CodexFlow 主进程轮询读取。
 *   - 兜底：尝试写入“控制台/TTY”（Windows: CONOUT$ / WSL: /dev/tty）。
 * - stdout 仍输出 JSON（suppressOutput=true），保证 hooks 行为稳定且不污染 transcript。
 */

const fs = require("node:fs");
const path = require("node:path");

// 中文说明：诊断日志路径（用于排查 hook 是否执行与写入路径）。
const LOG_PATH = path.join(__dirname, "codexflow_after_agent_notify.log");
const LOG_MAX_BYTES = 256 * 1024;
const NOTIFY_PATH = path.join(__dirname, "codexflow_after_agent_notify.jsonl");
const NOTIFY_MAX_BYTES = 512 * 1024;
const ENV_TAB_ID = "GEMINI_CLI_CODEXFLOW_TAB_ID";
const ENV_ENV_LABEL = "GEMINI_CLI_CODEXFLOW_ENV_LABEL";
const ENV_PROVIDER_ID = "GEMINI_CLI_CODEXFLOW_PROVIDER_ID";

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
    const notifyPath = payload.notificationKind === "started" ? path.join(__dirname, "${GEMINI_START_NOTIFY_FILENAME}") : NOTIFY_PATH;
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
  const providerId = String(process.env[ENV_PROVIDER_ID] || "gemini").trim() || "gemini";
  const payload = {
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
  return payload;
}

const startTime = Date.now();
logInfo(
  "start pid=" + process.pid +
  " ppid=" + process.ppid +
  " platform=" + process.platform +
  " stdoutTTY=" + (process.stdout && process.stdout.isTTY ? "1" : "0") +
  " stderrTTY=" + (process.stderr && process.stderr.isTTY ? "1" : "0")
);

/**
 * 中文说明：读取 stdin（Gemini CLI 会向 hook 的 stdin 写入 JSON）。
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
 * 中文说明：从 PartListUnion 中提取可读文本（兼容 string / array）。
 */
function extractTextFromPartList(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const p of content) {
    if (typeof p === "string") { parts.push(p); continue; }
    if (p && typeof p === "object") {
      if (typeof p.text === "string") { parts.push(p.text); continue; }
      if (typeof p.output_text === "string") { parts.push(p.output_text); continue; }
      if (typeof p.input_text === "string") { parts.push(p.input_text); continue; }
      if (typeof p.content === "string") { parts.push(p.content); continue; }
    }
  }
  return parts.join("\n");
}

/**
 * 中文说明：归一 Gemini 角色为 user/assistant/system/tool。
 */
function normalizeGeminiRole(raw) {
  const r = String(raw || "").toLowerCase().trim();
  if (r === "user" || r === "human" || r === "input") return "user";
  if (r === "assistant" || r === "model" || r === "gemini" || r === "output") return "assistant";
  if (r === "system") return "system";
  if (r === "tool" || r === "tool_use" || r === "tool_call" || r === "tool_result") return "tool";
  return "";
}

/**
 * 中文说明：从单条 item 中提取可展示文本（尽量容错）。
 */
function extractGeminiText(item) {
  try {
    if (!item) return "";
    if (typeof item === "string") return item.trim();
    const direct = item.text ?? item.content ?? item.message ?? item.input_text ?? item.output_text;
    if (typeof direct === "string") return direct.trim();
    if (Array.isArray(item.content)) return extractTextFromPartList(item.content).trim();
    if (item.content && typeof item.content === "object") {
      const nested = extractTextFromPartList([item.content]);
      if (nested && nested.trim()) return nested.trim();
    }
    return "";
  } catch {
    return "";
  }
}

/**
 * 中文说明：兼容多种 Gemini session JSON 结构，统一抽取 items。
 */
function extractGeminiItems(root) {
  try {
    if (Array.isArray(root)) return root;
    if (root && typeof root === "object") {
      if (Array.isArray(root.messages)) return root.messages;
      if (Array.isArray(root.history)) return root.history;
      if (Array.isArray(root.items)) return root.items;
    }
  } catch {}
  return [];
}

/**
 * 只查看本轮记录。新版逐行写入错误，旧版保留整份 JSON。
 */
function extractPreviewFromTranscript(transcriptPath) {
  const p = typeof transcriptPath === "string" ? transcriptPath.trim() : "";
  if (!p) return "";
  let st;
  try { st = fs.statSync(p); } catch { return ""; }
  if (!st || !st.isFile || !st.isFile()) return "";
  const lines = /\.jsonl$/i.test(p);
  if (!lines && st.size > 5 * 1024 * 1024) return "";
  let items;
  try {
    if (lines) {
      const tail = Buffer.alloc(Math.min(st.size, 128 * 1024));
      const fd = fs.openSync(p, "r");
      try { fs.readSync(fd, tail, 0, tail.length, st.size - tail.length); }
      finally { fs.closeSync(fd); }
      items = tail.toString("utf8").split("\n");
    } else {
      items = extractGeminiItems(safeParseJson(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")));
    }
  } catch { return ""; }
  for (let i = items.length - 1; i >= 0; i--) {
    const it = lines ? safeParseJson(items[i]) : items[i];
    if (it?.type === "error") return null;
    const role = normalizeGeminiRole(String(it?.role ?? it?.type ?? it?.actor ?? ""));
    if (role === "user" || it?.$rewindTo) break;
    if (role !== "assistant") continue;
    const text = extractGeminiText(it);
    if (text && String(text).trim()) return String(text);
  }
  return "";
}

/**
 * 中文说明：尝试向已有 FD 写入 OSC 内容。
 */
function tryWriteFd(fd, text) {
  try {
    if (typeof fd !== "number") return false;
    fs.writeSync(fd, Buffer.from(String(text || ""), "utf8"));
    return true;
  } catch {
    return false;
  }
}

/**
 * 中文说明：尝试向指定路径写入 OSC 内容，并记录失败原因。
 */
function tryWritePath(targetPath, mode, text, errors) {
  try {
    const fd = fs.openSync(targetPath, mode);
    try { fs.writeSync(fd, Buffer.from(String(text || ""), "utf8")); } finally { try { fs.closeSync(fd); } catch {} }
    return true;
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : String(err || "");
    errors.push(targetPath + ":" + mode + ":" + code);
    return false;
  }
}

/**
 * 中文说明：尝试将 OSC 序列写入真正的终端（而非 stdout/stderr 管道）。
 */
function writeOscToControllingTty(oscText) {
  const text = String(oscText || "");
  if (!text) return { ok: false, reason: "empty", errors: [] };

  if (process.stdout && process.stdout.isTTY && tryWriteFd(process.stdout.fd, text)) {
    return { ok: true, reason: "stdout", errors: [] };
  }
  if (process.stderr && process.stderr.isTTY && tryWriteFd(process.stderr.fd, text)) {
    return { ok: true, reason: "stderr", errors: [] };
  }

  const errors = [];
  if (process.platform === "win32") {
    // 裸 CONOUT$ 在新版 Node.js 中可能被当作普通文件写入当前项目目录。
    const targets = ["\\\\.\\CONOUT$"];
    const modes = ["w", "r+"];
    for (const p of targets) {
      for (const mode of modes) {
        if (tryWritePath(p, mode, text, errors)) return { ok: true, reason: "conout", errors };
      }
    }
    return { ok: false, reason: "conout-failed", errors };
  }

  const targets = ["/dev/tty"];
  const modes = ["w", "r+"];
  for (const p of targets) {
    for (const mode of modes) {
      if (tryWritePath(p, mode, text, errors)) return { ok: true, reason: "tty", errors };
    }
  }
  return { ok: false, reason: "tty-failed", errors };
}

const raw = safeReadStdin();
const data = safeParseJson(raw) || {};
if (data.hook_event_name === "BeforeAgent") {
  appendNotifyLine({ ...buildNotifyPayload({ sessionId: data.session_id, cwd: data.cwd, transcriptPath: data.transcript_path }), notificationKind: "started" });
  try { process.stdout.write(JSON.stringify({ continue: true, suppressOutput: true })); } catch {}
  process.exit(0);
}
if (data.hook_event_name === "Notification") {
  if (data.notification_type === "ToolPermission") {
    const preview = clip(stripControlChars(String(data.message || "Gemini needs your response or approval.")), 240);
    appendNotifyLine({ ...buildNotifyPayload({ preview, sessionId: data.session_id, cwd: data.cwd, transcriptPath: data.transcript_path }), notificationKind: "attention" });
  }
  try { process.stdout.write(JSON.stringify({ continue: true, suppressOutput: true })); } catch {}
  process.exit(0);
}
const response = typeof data.prompt_response === "string" ? data.prompt_response : "";
const transcriptPath = typeof data.transcript_path === "string" ? data.transcript_path : "";
logInfo("input bytes=" + raw.length + " responseLen=" + response.length + " transcript=" + (transcriptPath ? "1" : "0"));
const fromTranscript = extractPreviewFromTranscript(transcriptPath);
const failed = fromTranscript === null && (!response || response === "[no response text]");
const previewSource = failed ? "" : fromTranscript || response;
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
if (failed) notifyPayload.notificationKind = "failed";
const notifyOk = appendNotifyLine(notifyPayload);
const hasCodexFlowEnv = !!(String(process.env[ENV_TAB_ID] || "").trim() || String(process.env[ENV_ENV_LABEL] || "").trim() || String(process.env[ENV_PROVIDER_ID] || "").trim());
const writeResult = notifyOk && hasCodexFlowEnv
  ? { ok: true, reason: "jsonl-only", errors: [] }
  : writeOscToControllingTty(osc);
logInfo(
  "write ok=" + (writeResult.ok ? "1" : "0") +
  " reason=" + writeResult.reason +
  " errors=" + (writeResult.errors || []).join("|") +
  " previewLen=" + String(preview || "").length +
  " notify=" + (notifyOk ? "1" : "0") +
  " durMs=" + (Date.now() - startTime)
);

try { process.stdout.write(JSON.stringify({ suppressOutput: true })); } catch {}
process.exit(0);
`;

type HookItem = { type?: string; command?: string; timeout?: number };
type HookGroup = { matcher?: string; hooks?: HookItem[] };
type WriteFileResult = { ok: boolean; changed: boolean };

/**
 * 中文说明：记录 Gemini 通知配置的调试日志。
 */
function logGeminiNotification(message: string) {
  try { perfLogger.log(`[gemini.notify] ${message}`); } catch {}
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
    logGeminiNotification(`write script failed path=${filePath} error=${String(error)}`);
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
    logGeminiNotification(`read settings failed path=${filePath} error=${String(error)}`);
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
    logGeminiNotification(`write settings failed path=${filePath} error=${String(error)}`);
    return false;
  }
}

/**
 * 中文说明：判断 hook 是否已指向 CodexFlow 的 Gemini 通知脚本。
 */
function isGeminiHookCommand(command: unknown): boolean {
  return typeof command === "string" && command.toLowerCase().includes(GEMINI_HOOK_FILENAME);
}

/**
 * 中文说明：构造 Gemini AfterAgent hook 的执行命令（区分 Windows/WSL）。
 */
function buildGeminiHookCommand(rootPath: string, candidate: SessionsRootCandidate): string | null {
  const isWsl = candidate.source === "wsl" || candidate.kind === "unc";
  if (isWsl) {
    const wsl = uncToWsl(rootPath);
    if (!wsl?.wslPath) return null;
    const posixPath = path.posix.join(wsl.wslPath, "hooks", GEMINI_HOOK_FILENAME);
    return `node "${posixPath}"`;
  }
  const winPath = path.join(rootPath, "hooks", GEMINI_HOOK_FILENAME);
  return `node "${winPath}"`;
}

/**
 * 按事件匹配条件维护 CodexFlow 通知钩子，保留用户自己的钩子。
 */
function ensureGeminiHooks(groups: HookGroup[], command: string, matcher = "*"): { groups: HookGroup[]; changed: boolean } {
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
      if (rawHook && typeof rawHook === "object" && isGeminiHookCommand(rawHook.command)) {
        if (!found && String(group.matcher || "*") === matcher) {
          const needsUpdate = rawHook.type !== "command" || rawHook.command !== command || rawHook.timeout !== GEMINI_HOOK_TIMEOUT_MS;
          const updated: HookItem = { ...rawHook, type: "command", command, timeout: GEMINI_HOOK_TIMEOUT_MS };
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
    nextGroups.push(group);
  }

  if (!found) {
    nextGroups.push({
      matcher,
      hooks: [{ type: "command", command, timeout: GEMINI_HOOK_TIMEOUT_MS }],
    });
    changed = true;
  }

  return { groups: nextGroups, changed };
}

/**
 * 确保 Gemini 设置包含开始、完成与等待输入钩子。
 */
function ensureGeminiSettings(raw: any, command: string): { next: any; changed: boolean } {
  const base = raw && typeof raw === "object" ? { ...raw } : {};
  const rawTools = base.tools;
  const tools = rawTools && typeof rawTools === "object" && !Array.isArray(rawTools) ? { ...(rawTools as any) } : null;
  const rawHooksConfig = base.hooksConfig;
  const hooksConfig = rawHooksConfig && typeof rawHooksConfig === "object" && !Array.isArray(rawHooksConfig) ? { ...(rawHooksConfig as any) } : {};
  const hooks = base.hooks && typeof base.hooks === "object" && !Array.isArray(base.hooks) ? { ...(base.hooks as any) } : {};
  let changed = false;

  // 中文说明：Gemini CLI 新版配置中，hooks 开关位于 hooksConfig.enabled。
  // CodexFlow 旧实现写入了 tools.enableHooks 与 hooks.enabled，会触发 Gemini CLI 的配置校验错误。
  if (hooksConfig.enabled !== true) {
    hooksConfig.enabled = true;
    changed = true;
  }

  // 中文说明：若 hooksConfig.disabled 非 string[]，则清理成符合 schema 的格式，避免触发校验错误。
  if ("disabled" in hooksConfig && !Array.isArray(hooksConfig.disabled)) {
    delete (hooksConfig as any).disabled;
    changed = true;
  }
  if (Array.isArray(hooksConfig.disabled)) {
    const rawList = hooksConfig.disabled;
    const cleaned = rawList.filter((v: unknown) => typeof v === "string");
    const deduped = Array.from(new Set(cleaned));
    if (deduped.length !== rawList.length) {
      hooksConfig.disabled = deduped;
      changed = true;
    }
  }

  // 中文说明：兼容旧字段迁移/清理：
  // - tools.enableHooks：新版 schema 中不存在（tools 也不允许额外字段）
  // - hooks.enabled / hooks.disabled：新版 schema 中 hooks.* 均为 HookDefinitionArray
  if (tools && "enableHooks" in tools) {
    delete (tools as any).enableHooks;
    changed = true;
  }

  if ("enabled" in hooks) {
    delete (hooks as any).enabled;
    changed = true;
  }

  if ("disabled" in hooks) {
    const legacyDisabled = (hooks as any).disabled;
    // 中文说明：若旧字段是 string[]，则迁移到 hooksConfig.disabled。
    if (Array.isArray(legacyDisabled)) {
      const items = legacyDisabled.filter((v: unknown) => typeof v === "string");
      if (items.length) {
        const current = Array.isArray(hooksConfig.disabled) ? hooksConfig.disabled.filter((v: unknown) => typeof v === "string") : [];
        const merged = Array.from(new Set([...current, ...items]));
        if (!Array.isArray(hooksConfig.disabled) || merged.length !== current.length) {
          hooksConfig.disabled = merged;
          changed = true;
        }
      }
    }
    delete (hooks as any).disabled;
    changed = true;
  }

  const afterGroups = Array.isArray(hooks.AfterAgent) ? hooks.AfterAgent as HookGroup[] : [];
  const { groups: nextGroups, changed: hooksChanged } = ensureGeminiHooks(afterGroups, command);
  const attentionHooks = ensureGeminiHooks(Array.isArray(hooks.Notification) ? hooks.Notification : [], command, "ToolPermission");
  hooks.Notification = attentionHooks.groups;
  const startHooks = ensureGeminiHooks(Array.isArray(hooks.BeforeAgent) ? hooks.BeforeAgent : [], command);
  hooks.BeforeAgent = startHooks.groups;

  if (!Array.isArray(hooks.AfterAgent)) changed = true;
  hooks.AfterAgent = nextGroups;
  if (tools) base.tools = tools;
  else if ("tools" in base) {
    // 中文说明：若 tools 非对象（例如 null/boolean/string），会触发 Gemini CLI schema 校验错误；此处直接移除。
    delete (base as any).tools;
    changed = true;
  }
  base.hooksConfig = hooksConfig;
  base.hooks = hooks;

  return { next: base, changed: changed || hooksChanged || attentionHooks.changed || startHooks.changed };
}

/**
 * 中文说明：将 session 根路径转换为 Gemini 配置根路径（去掉 tmp 目录）。
 */
function toGeminiRootCandidate(candidate: SessionsRootCandidate): SessionsRootCandidate | null {
  const rawPath = String(candidate.path || "").trim();
  if (!rawPath) return null;
  const rootPath = path.dirname(rawPath);
  if (!rootPath || rootPath === "." || rootPath === path.sep) return null;
  return { ...candidate, path: rootPath };
}

/**
 * 中文说明：去重 Gemini 配置根路径候选（大小写不敏感）。
 */
function dedupeGeminiRoots(list: SessionsRootCandidate[]): SessionsRootCandidate[] {
  const seen = new Map<string, SessionsRootCandidate>();
  for (const item of list) {
    const key = String(item.path || "").replace(/\\/g, "/").toLowerCase();
    if (!key) continue;
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, item);
      continue;
    }
    if (!prev.exists && item.exists) seen.set(key, item);
  }
  return Array.from(seen.values());
}

/**
 * 中文说明：对单个 Gemini 根目录写入通知 hook 与脚本。
 */
async function ensureGeminiNotificationsAtRoot(candidate: SessionsRootCandidate): Promise<void> {
  const rootPath = String(candidate.path || "").trim();
  if (!rootPath) return;

  const scriptPath = path.join(rootPath, "hooks", GEMINI_HOOK_FILENAME);
  const settingsPath = path.join(rootPath, "settings.json");
  const command = buildGeminiHookCommand(rootPath, candidate);
  if (!command) return;

  const scriptResult = await writeFileIfChanged(scriptPath, GEMINI_HOOK_SCRIPT);
  if (!scriptResult.ok) return;
  const scriptChanged = scriptResult.changed;
  const current = await readJsonFile(settingsPath);
  if (current == null) return;

  const { next, changed } = ensureGeminiSettings(current, command);
  const settingsChanged = changed ? await writeJsonFile(settingsPath, next) : false;

  if (scriptChanged || settingsChanged) {
    logGeminiNotification(`ensure notifications root=${rootPath} script=${scriptChanged ? "1" : "0"} settings=${settingsChanged ? "1" : "0"}`);
  }
}

let inflight: Promise<void> | null = null;

/**
 * 中文说明：确保所有 Gemini CLI 根目录都配置完成通知 hook。
 */
export async function ensureAllGeminiNotifications(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    let roots: SessionsRootCandidate[] = [];
    try {
      const tmpRoots = await getGeminiRootCandidatesFastAsync(true, undefined, false);
      const rootCandidates: SessionsRootCandidate[] = [];
      for (const item of tmpRoots) {
        const root = toGeminiRootCandidate(item);
        if (root) rootCandidates.push(root);
      }
      roots = dedupeGeminiRoots(rootCandidates);
    } catch (error) {
      logGeminiNotification(`list roots failed: ${String(error)}`);
      return;
    }

    for (const root of roots) {
      try { await ensureGeminiNotificationsAtRoot(root); } catch {}
    }
  })().finally(() => { inflight = null; });
  return inflight;
}

type GeminiNotifyEntry = {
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

type GeminiNotifySource = {
  isActive?: () => boolean;
  filePath: string;
  offset: number;
  remainder: string;
};

const geminiNotifySources = new Map<string, GeminiNotifySource>();
let geminiNotifyTimer: NodeJS.Timeout | null = null;
let geminiNotifyPolling = false;
let geminiNotifyWindowGetter: (() => BrowserWindow | null) | null = null;
let geminiNotifyBridgeGeneration = 0;

/**
 * 中文说明：列出需要监听的 Gemini 通知文件路径（Windows/UNC）。
 */
async function listGeminiNotifyFiles(): Promise<string[]> {
  try {
    const tmpRoots = await getGeminiRootCandidatesFastAsync(true, undefined, false);
    const rootCandidates: SessionsRootCandidate[] = [];
    for (const item of tmpRoots) {
      const root = toGeminiRootCandidate(item);
      if (root) rootCandidates.push(root);
    }
    const roots = dedupeGeminiRoots(rootCandidates);
    return roots.flatMap((root) => [GEMINI_NOTIFY_FILENAME, GEMINI_START_NOTIFY_FILENAME].map((name) => path.join(root.path, "hooks", name)));
  } catch (error) {
    logGeminiNotification(`list notify files failed: ${String(error)}`);
    return [];
  }
}

/**
 * 中文说明：同步通知源列表，保留已有读取偏移。
 */
async function syncGeminiNotifySources(paths: string[], generation = geminiNotifyBridgeGeneration, isActive?: () => boolean): Promise<void> {
  if (generation !== geminiNotifyBridgeGeneration) return;
  const normalized = new Set<string>();
  for (const p of paths) {
    const key = String(p || "").replace(/\\/g, "/").toLowerCase();
    if (key) normalized.add(key);
  }
  for (const [key, source] of Array.from(geminiNotifySources.entries())) {
    if (!isActive && !source.isActive && !normalized.has(key)) {
      geminiNotifySources.delete(key);
      try { logGeminiNotification(`notify source removed path=${source.filePath}`); } catch {}
    }
  }
  await Promise.all(paths.map(async (p) => {
    const key = String(p || "").replace(/\\/g, "/").toLowerCase();
    if (!key || geminiNotifySources.has(key) || isActive?.() === false) return;
    let offset = 0;
    try {
      const st = await fsp.stat(p);
      if (st && st.isFile && st.isFile()) offset = typeof st.size === "number" ? st.size : 0;
    } catch {}
    if (generation !== geminiNotifyBridgeGeneration) return;
    if (isActive?.() !== false) geminiNotifySources.set(key, { filePath: p, offset, remainder: "", isActive });
    try { logGeminiNotification(`notify source added path=${p} offset=${offset}`); } catch {}
  }));
}

/**
 * 中文说明：解析单行 JSONL，失败则返回 null。
 */
function parseGeminiNotifyLine(line: string): GeminiNotifyEntry | null {
  const raw = String(line || "").trim();
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return null;
    return obj as GeminiNotifyEntry;
  } catch {
    return null;
  }
}

/**
 * 中文说明：从通知文件中读取新增内容并解析为事件列表。
 */
async function readGeminiNotifyEntries(source: GeminiNotifySource): Promise<GeminiNotifyEntry[]> {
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
    if (length > GEMINI_NOTIFY_READ_LIMIT_BYTES) {
      start = Math.max(0, size - GEMINI_NOTIFY_READ_LIMIT_BYTES);
      length = size - start;
      source.remainder = "";
      logGeminiNotification(`notify tail read: path=${source.filePath} len=${length}`);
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
    const out: GeminiNotifyEntry[] = [];
    for (const line of lines) {
      const entry = parseGeminiNotifyLine(line);
      if (entry) out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 中文说明：将 Gemini 通知事件转发给渲染进程，并用 transcriptPath 触发精确历史刷新。
 */
function emitGeminiNotify(entry: GeminiNotifyEntry, sourcePath?: string): void {
  if (entry.notificationKind && !String(entry.tabId || "").trim()) return;
  const win = geminiNotifyWindowGetter ? geminiNotifyWindowGetter() : null;
  try {
    requestHistoryFastRefresh({
      providerId: "gemini",
      filePath: entry.transcriptPath,
      sourcePath,
      sessionId: entry.sessionId,
      cwd: entry.cwd,
    });
  } catch {}
  if (!win) return;
  const providerId = String(entry.providerId || "gemini").toLowerCase();
  if (providerId && providerId !== "gemini") return;
  const payload: {
    notificationKind?: GeminiNotifyEntry["notificationKind"];
    providerId: "gemini";
    tabId: string;
    envLabel: string;
    preview: string;
    previewEscapedWhitespace?: boolean;
    timestamp: string;
    eventId: string;
    threadId: string;
  } = {
    providerId: "gemini" as const,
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
    logGeminiNotification(`notify event tab=${payload.tabId || "n/a"} previewLen=${payload.preview.length}`);
  } catch (error) {
    logGeminiNotification(`emit notify failed: ${String(error)}`);
  }
}

/**
 * 中文说明：轮询读取 Gemini 通知文件，避免依赖不稳定的 CONOUT$。
 */
async function pollGeminiNotifyFiles(): Promise<void> {
  if (geminiNotifyPolling) return;
  const generation = geminiNotifyBridgeGeneration;
  geminiNotifyPolling = true;
  try {
    for (const [key, source] of Array.from(geminiNotifySources.entries())) {
      if (generation !== geminiNotifyBridgeGeneration) return;
      if (source.isActive?.() === false) {
        geminiNotifySources.delete(key);
        continue;
      }
      const entries = await readGeminiNotifyEntries(source);
      if (generation !== geminiNotifyBridgeGeneration) return;
      if (!entries.length) continue;
      for (const entry of entries) {
        if (generation !== geminiNotifyBridgeGeneration) return;
        emitGeminiNotify(entry, source.filePath);
      }
    }
  } finally {
    if (generation === geminiNotifyBridgeGeneration) geminiNotifyPolling = false;
  }
}

/**
 * 中文说明：启动 Gemini 通知桥接（重复调用只刷新源列表）。
 */
export async function startGeminiNotificationBridge(
  getWindow: () => BrowserWindow | null, wsl?: { roots: SessionsRootCandidate[]; isActive: () => boolean },
): Promise<void> {
  const generation = geminiNotifyBridgeGeneration;
  geminiNotifyWindowGetter = getWindow;
  const roots = wsl ? dedupeGeminiRoots(wsl.roots.flatMap((item) => toGeminiRootCandidate(item) ?? [])) : [];
  if (wsl) {
    for (const root of roots) {
      if (!wsl.isActive()) return;
      try { await ensureGeminiNotificationsAtRoot(root); } catch {}
    }
  }
  const paths = wsl ? roots.flatMap((root) => [GEMINI_NOTIFY_FILENAME, GEMINI_START_NOTIFY_FILENAME].map((name) => path.join(root.path, "hooks", name))) : await listGeminiNotifyFiles();
  if (generation !== geminiNotifyBridgeGeneration) return;
  await syncGeminiNotifySources(paths, generation, wsl?.isActive);
  if (generation !== geminiNotifyBridgeGeneration) return;
  if (!wsl) try {
    const watchList = await Promise.all(paths.map(async (p) => {
      try {
        const st = await fsp.stat(p);
        return `${p}${st.isFile() ? "" : " (missing)"}`;
      } catch {
        return `${p} (missing)`;
      }
    }));
    if (generation !== geminiNotifyBridgeGeneration) return;
    logGeminiNotification(`notify bridge watch=${watchList.join(" | ") || "none"}`);
  } catch {}
  if (geminiNotifyTimer) return;
  geminiNotifyTimer = setInterval(() => {
    void pollGeminiNotifyFiles();
  }, GEMINI_NOTIFY_POLL_INTERVAL_MS);
  try { logGeminiNotification(`notify bridge started sources=${geminiNotifySources.size}`); } catch {}
}

/**
 * 中文说明：停止 Gemini 通知桥接。
 */
export function stopGeminiNotificationBridge(): void {
  geminiNotifyBridgeGeneration += 1;
  if (geminiNotifyTimer) {
    try { clearInterval(geminiNotifyTimer); } catch {}
  }
  geminiNotifyTimer = null;
  geminiNotifyPolling = false;
  geminiNotifyWindowGetter = null;
  geminiNotifySources.clear();
}
