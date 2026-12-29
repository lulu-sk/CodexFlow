// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fsp } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { parse, type TomlTable } from "smol-toml";
import { perfLogger } from "../log";
import { getDistroCodexUNCAsync, uncToWsl, execInWslAsync } from "../wsl";
import { resolveWindowsShell } from "../shells";
import { isNotificationHook, legacyNotificationScript, windowsNotificationCommand, type NotificationHook } from "../notificationHook";
import { resolveProviderStartupCmdFromSettings } from "../providers/runtime";
import type { AppSettings } from "../settings";

const REQUIRED_NOTIFICATION = "agent-turn-complete";
const ATTENTION_NOTIFICATIONS = ["approval-requested", "plan-mode-prompt", "async-question"];
const REQUIRED_NOTIFICATION_METHOD = "osc9";
const NOTIFICATIONS_KEY = "notifications";
const NOTIFICATION_METHOD_KEY = "notification_method";
const ROOT_NOTIFY_KEY = "notify";
const DOTTED_TUI_NOTIFICATIONS_KEY = "tui.notifications";
const DOTTED_TUI_NOTIFICATION_METHOD_KEY = "tui.notification_method";
const CODEX_NOTIFY_SH_FILENAME = "codexflow_after_agent_notify.sh";
const CODEX_NOTIFY_PS1_FILENAME = "codexflow_after_agent_notify.ps1";
const CODEX_NOTIFY_JSONL_FILENAME = "codexflow_after_agent_notify.jsonl";
const CODEX_START_NOTIFY_JSONL_FILENAME = "codexflow_start_notify.jsonl";
const CODEX_HOOK_JS_FILENAME = "codexflow_lifecycle_notify.cjs";
const CODEX_NOTIFY_FILE_MAX_BYTES = 512 * 1024;
const CODEX_NOTIFY_ENV_TAB_ID = "CODEXFLOW_NOTIFY_TAB_ID";
const CODEX_NOTIFY_ENV_ENV_LABEL = "CODEXFLOW_NOTIFY_ENV_LABEL";
const CODEX_NOTIFY_ENV_PROVIDER_ID = "CODEXFLOW_NOTIFY_PROVIDER_ID";
const CODEX_NOTIFY_ENV_LEGACY = "CODEXFLOW_NOTIFY_LEGACY";
const CODEX_NOTIFY_LEGACY_ARG = "codexflow-legacy-only";
const CODEX_HOOK_MIN_STOP_VERSION = "0.116.0";
const CODEX_HOOK_MIN_USER_PROMPT_SUBMIT_VERSION = "0.117.0";
const CODEX_HOOK_MIN_SUBAGENT_STOP_VERSION = "0.133.0";
const CODEX_LIFECYCLE_HOOK_EVENT_KEYS = { Stop: "stop", SubagentStop: "subagent_stop", UserPromptSubmit: "user_prompt_submit" } as const;
// 保持同步，确保完成正文先于终端结束信号送达。超时包含 Windows 启动 PowerShell 的时间。
const CODEX_HOOK_TIMEOUT_SECONDS = 15;
const CODEX_HOOK_PREVIOUS_TIMEOUT_SECONDS = 5;
const CODEX_VERSION_PROBE_TIMEOUT_MS = 2500;
const CODEX_VERSION_CACHE_TTL_MS = 60_000;
const CODEX_CONFIG_LOCK_WAIT_MS = 5_000;
const CODEX_CONFIG_LOCK_RETRY_MS = 25;
const CODEX_CONFIG_INVALID_LOCK_STALE_MS = 5_000;
const CODEX_CONFIG_WRITE_MAX_ATTEMPTS = 3;
const ATOMIC_RENAME_MAX_ATTEMPTS = 5;

const CODEX_NOTIFY_SH_SCRIPT = [
  "#!/usr/bin/env sh",
  "# SPDX-License-Identifier: Apache-2.0",
  "# Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)",
  "",
  "# 中文说明：Codex legacy notify hook -> CodexFlow JSONL 完成事件桥接（无论终端焦点如何均写入）。",
  "set -eu",
  "if [ \"${1-}\" = \"" + CODEX_NOTIFY_LEGACY_ARG + "\" ]; then",
  "  [ \"${" + CODEX_NOTIFY_ENV_LEGACY + ":-}\" = \"1\" ] || exit 0",
  "  shift",
  "fi",
  "",
  "SCRIPT_DIR=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)",
  "NOTIFY_DIR=\"${CODEXFLOW_NOTIFY_DIR:-$SCRIPT_DIR}\"",
  "NOTIFY_PATH=\"${NOTIFY_DIR}/" + CODEX_NOTIFY_JSONL_FILENAME + "\"",
  "TAB_ID=\"${" + CODEX_NOTIFY_ENV_TAB_ID + ":-}\"",
  "case \"$TAB_ID\" in *[![:space:]]*) ;; *) exit 0 ;; esac",
  "ENV_LABEL=\"${" + CODEX_NOTIFY_ENV_ENV_LABEL + ":-}\"",
  "PROVIDER_ID=\"${" + CODEX_NOTIFY_ENV_PROVIDER_ID + ":-codex}\"",
  "SQLITE_HOME=\"${CODEX_SQLITE_HOME:-}\"",
  "RAW_PAYLOAD=\"${1-}\"",
  "",
  "json_escape() {",
  "  printf \"%s\" \"$1\" | sed 's/\\\\/\\\\\\\\/g; s/\"/\\\\\"/g'",
  "}",
  "",
  "json_string_field() {",
  "  FIELD=\"$1\"",
  "  printf \"%s\" \"$RAW_PAYLOAD\" | awk -v field=\"$FIELD\" '",
  "    BEGIN { needle = \"\\\"\" field \"\\\"[[:space:]]*:[[:space:]]*\\\"\" }",
  "    match($0, needle) {",
  "      text = substr($0, RSTART + RLENGTH)",
  "      out = \"\"",
  "      escaped = 0",
  "      for (i = 1; i <= length(text); i++) {",
  "        ch = substr(text, i, 1)",
  "        if (escaped) {",
  "          out = out \"\\\\\" ch",
  "          escaped = 0",
  "          continue",
  "        }",
  "        if (ch == \"\\\\\") {",
  "          escaped = 1",
  "          continue",
  "        }",
  "        if (ch == \"\\\"\") {",
  "          print out",
  "          exit",
  "        }",
  "        out = out ch",
  "      }",
  "    }",
  "  ' | head -n 1 || true",
  "}",
  "",
  "PREVIEW=\"\"",
  "PREVIEW_ESCAPED_WHITESPACE=\"false\"",
  "THREAD_ID=\"\"",
  "TURN_ID=\"\"",
  "CWD_VALUE=\"\"",
  "if [ -n \"$RAW_PAYLOAD\" ]; then",
  "  PREVIEW=$(json_string_field \"last-assistant-message\")",
  "  if [ -n \"$PREVIEW\" ]; then",
  "    PREVIEW_ESCAPED_WHITESPACE=\"true\"",
  "  fi",
  "  THREAD_ID=$(json_string_field \"thread-id\")",
  "  TURN_ID=$(json_string_field \"turn-id\")",
  "  CWD_VALUE=$(json_string_field \"cwd\")",
  "fi",
  "PREVIEW=$(printf \"%s\" \"$PREVIEW\" | sed -e '1s/^[[:space:]]*//' -e '$s/[[:space:]]*$//')",
  "if [ -z \"$PREVIEW\" ]; then",
  "  PREVIEW=\"agent-turn-complete\"",
  "  PREVIEW_ESCAPED_WHITESPACE=\"false\"",
  "fi",
  "",
  "mkdir -p -- \"$NOTIFY_DIR\" 2>/dev/null || exit 0",
  "if [ -f \"$NOTIFY_PATH\" ]; then",
  "  SIZE=$(wc -c < \"$NOTIFY_PATH\" 2>/dev/null || echo 0)",
  "  if [ \"${SIZE:-0}\" -gt \"" + String(CODEX_NOTIFY_FILE_MAX_BYTES) + "\" ]; then",
  "    : > \"$NOTIFY_PATH\"",
  "  fi",
  "fi",
  "",
  "EVENT_ID=\"$$-$(date +%s 2>/dev/null || echo 0)\"",
  "TIMESTAMP=\"$(date -u +\"%Y-%m-%dT%H:%M:%SZ\" 2>/dev/null || date +\"%Y-%m-%dT%H:%M:%S%z\" 2>/dev/null || echo \"\")\"",
  "",
  "printf '{\"v\":1,\"eventId\":\"%s\",\"providerId\":\"%s\",\"tabId\":\"%s\",\"envLabel\":\"%s\",\"threadId\":\"%s\",\"turnId\":\"%s\",\"cwd\":\"%s\",\"sqliteHome\":\"%s\",\"preview\":\"%s\",\"previewEscapedWhitespace\":%s,\"timestamp\":\"%s\"}\\n' \\",
  "  \"$(json_escape \"$EVENT_ID\")\" \\",
  "  \"$(json_escape \"$PROVIDER_ID\")\" \\",
  "  \"$(json_escape \"$TAB_ID\")\" \\",
  "  \"$(json_escape \"$ENV_LABEL\")\" \\",
  "  \"$(json_escape \"$THREAD_ID\")\" \\",
  "  \"$(json_escape \"$TURN_ID\")\" \\",
  "  \"$(json_escape \"$CWD_VALUE\")\" \\",
  "  \"$(json_escape \"$SQLITE_HOME\")\" \\",
  "  \"$(json_escape \"$PREVIEW\")\" \\",
  "  \"$PREVIEW_ESCAPED_WHITESPACE\" \\",
  "  \"$(json_escape \"$TIMESTAMP\")\" >> \"$NOTIFY_PATH\" 2>/dev/null || true",
  "",
  "exit 0",
].join("\n") + "\n";

const CODEX_NOTIFY_PS1_SCRIPT = [
  "# SPDX-License-Identifier: Apache-2.0",
  "# Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)",
  "",
  "param(",
  "  [Parameter(ValueFromRemainingArguments=$true)]",
  "  [string[]]$RemainingArgs",
  ")",
  "",
  "$ErrorActionPreference = \"SilentlyContinue\"",
  `if ($RemainingArgs -and $RemainingArgs[0] -eq "${CODEX_NOTIFY_LEGACY_ARG}" -and $env:${CODEX_NOTIFY_ENV_LEGACY} -ne "1") { exit 0 }`,
  "$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path",
  `$NotifyPath = Join-Path $ScriptDir "${CODEX_NOTIFY_JSONL_FILENAME}"`,
  `$TabId = [string]$env:${CODEX_NOTIFY_ENV_TAB_ID}`,
  "if ([string]::IsNullOrWhiteSpace($TabId)) { exit 0 }",
  `$EnvLabel = [string]$env:${CODEX_NOTIFY_ENV_ENV_LABEL}`,
  `$ProviderId = [string]$env:${CODEX_NOTIFY_ENV_PROVIDER_ID}`,
  "if ([string]::IsNullOrWhiteSpace($ProviderId)) { $ProviderId = \"codex\" }",
  "$SqliteHome = [string]$env:CODEX_SQLITE_HOME",
  "",
  "$RawPayload = \"\"",
  "if ($RemainingArgs -and $RemainingArgs.Count -gt 0) {",
  "  $RawPayload = [string]$RemainingArgs[$RemainingArgs.Count - 1]",
  "}",
  "",
  "$PayloadObj = $null",
  "if (-not [string]::IsNullOrWhiteSpace($RawPayload)) {",
  "  try { $PayloadObj = $RawPayload | ConvertFrom-Json -ErrorAction Stop } catch {}",
  "}",
  "",
  "$Preview = \"\"",
  "$PreviewEscapedWhitespace = $false",
  "if (-not [string]::IsNullOrWhiteSpace($RawPayload)) {",
  "  if ($RawPayload -match '\"last-assistant-message\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\"') {",
  "    $Preview = [string]$Matches[1]",
  "    $PreviewEscapedWhitespace = $true",
  "  }",
  "}",
  "if ([string]::IsNullOrWhiteSpace($Preview) -and $null -ne $PayloadObj) {",
  "  try { $Preview = [string]$PayloadObj.\"last-assistant-message\" } catch {}",
  "}",
  "if (-not [string]::IsNullOrWhiteSpace($Preview)) {",
  "  $Preview = $Preview.Trim()",
  "}",
  "if ([string]::IsNullOrWhiteSpace($Preview)) {",
  "  $Preview = \"agent-turn-complete\"",
  "  $PreviewEscapedWhitespace = $false",
  "}",
  "$ThreadId = \"\"",
  "$TurnId = \"\"",
  "$CwdValue = \"\"",
  "if ($null -ne $PayloadObj) {",
  "  try { $ThreadId = [string]$PayloadObj.\"thread-id\" } catch {}",
  "  try { $TurnId = [string]$PayloadObj.\"turn-id\" } catch {}",
  "  try { $CwdValue = [string]$PayloadObj.cwd } catch {}",
  "}",
  "",
  "try {",
  "  if (Test-Path -LiteralPath $NotifyPath) {",
  `    if ((Get-Item -LiteralPath $NotifyPath).Length -gt ${CODEX_NOTIFY_FILE_MAX_BYTES}) {`,
  "      Set-Content -LiteralPath $NotifyPath -Value \"\" -Encoding UTF8",
  "    }",
  "  }",
  "} catch {}",
  "",
  "$LineObj = @{",
  "  v = 1",
  "  eventId = \"${PID}-$([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())\"",
  "  providerId = $ProviderId",
  "  tabId = $TabId",
  "  envLabel = $EnvLabel",
  "  threadId = $ThreadId",
  "  turnId = $TurnId",
  "  cwd = $CwdValue",
  "  sqliteHome = $SqliteHome",
  "  preview = $Preview",
  "  previewEscapedWhitespace = $PreviewEscapedWhitespace",
  "  timestamp = [DateTime]::UtcNow.ToString(\"o\")",
  "}",
  "$Line = $LineObj | ConvertTo-Json -Compress",
  "Add-Content -LiteralPath $NotifyPath -Value $Line -Encoding UTF8",
  "exit 0",
].join("\n") + "\n";

const CODEX_HOOK_JS_SCRIPT = [
  "// SPDX-License-Identifier: Apache-2.0",
  "// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)",
  "",
  "// CodexFlow: Codex lifecycle Stop/SubagentStop hook -> JSONL 完成事件桥接。",
  "const fs = require('node:fs');",
  "const path = require('node:path');",
  "",
  "const maxBytes = " + String(CODEX_NOTIFY_FILE_MAX_BYTES) + ";",
  "const tabId = String(process.env." + CODEX_NOTIFY_ENV_TAB_ID + " || '');",
  "if (!tabId.trim()) {",
  "  try { fs.writeSync(1, JSON.stringify({ continue: true, suppressOutput: true })); } catch {}",
  "  process.exit(0);",
  "}",
  "const envLabel = String(process.env." + CODEX_NOTIFY_ENV_ENV_LABEL + " || '');",
  "const providerId = String(process.env." + CODEX_NOTIFY_ENV_PROVIDER_ID + " || 'codex') || 'codex';",
  "const sqliteHome = String(process.env.CODEX_SQLITE_HOME || '');",
  "",
  "function readStdin() {",
  "  try {",
  "    return fs.readFileSync(0, 'utf8');",
  "  } catch {",
  "    return '';",
  "  }",
  "}",
  "",
  "function trimText(value) {",
  "  return String(value == null ? '' : value).trim();",
  "}",
  "",
  "function stringifyValue(value) {",
  "  if (typeof value === 'string') return value;",
  "  if (value == null) return '';",
  "  try { return JSON.stringify(value); } catch { return String(value); }",
  "}",
  "",
  "function appendNotifyLine(payload) {",
  "  // 开始事件单独存放，避免共用配置的旧版程序将它误当作完成。",
  "  const notifyPath = path.join(process.env.CODEXFLOW_NOTIFY_DIR || __dirname, payload.notificationKind === 'started' ? '" + CODEX_START_NOTIFY_JSONL_FILENAME + "' : '" + CODEX_NOTIFY_JSONL_FILENAME + "');",
  "  let stat;",
  "  try {",
  "    stat = fs.statSync(notifyPath, { throwIfNoEntry: false });",
  "    if (stat && stat.isFile() && stat.size > maxBytes) fs.writeFileSync(notifyPath, '', 'utf8');",
  "  } catch {}",
  "  try {",
  "    if (!stat) fs.mkdirSync(path.dirname(notifyPath), { recursive: true });",
  "    fs.appendFileSync(notifyPath, JSON.stringify(payload) + '\\n', 'utf8');",
  "  } catch {}",
  "}",
  "",
  "const raw = readStdin();",
  "let input = {};",
  "try { input = raw.trim() ? JSON.parse(raw) : {}; } catch { input = {}; }",
  "const hookEventName = trimText(input.hook_event_name || input.hookEventName || 'Stop') || 'Stop';",
  "const isSubagent = hookEventName === 'SubagentStop';",
  "const threadId = trimText(input.session_id || input.sessionId);",
  "const turnId = trimText(input.turn_id || input.turnId);",
  "const cwd = trimText(input.cwd);",
  "const agentType = trimText(input.agent_type || input.agentType);",
  "const agentId = trimText(input.agent_id || input.agentId);",
  "const isStarted = hookEventName === 'UserPromptSubmit';",
  "if (isStarted && (agentId || agentType)) {",
  "  process.stdout.write(JSON.stringify({ continue: true, suppressOutput: true }));",
  "  process.exit(0);",
  "}",
  "const message = trimText(input.last_assistant_message || input.lastAssistantMessage);",
  "const preview = isStarted ? '' : message || (isSubagent ? 'Subagent turn complete' : 'agent-turn-complete');",
  "",
  "appendNotifyLine({",
  "  v: 2,",
  "  eventId: `${process.pid}-${Date.now()}`,",
  "  providerId,",
  "  tabId,",
  "  envLabel,",
  "  threadId,",
  "  turnId,",
  "  cwd,",
  "  sqliteHome,",
  "  preview,",
  "  previewEscapedWhitespace: false,",
  "  timestamp: new Date().toISOString(),",
  "  hookEventName,",
  "  ...(isStarted ? { notificationKind: 'started' } : {}),",
  "  completionKind: isSubagent ? 'subagent' : 'agent',",
  "  agentType,",
  "  agentId,",
  "});",
  "",
  "process.stdout.write(JSON.stringify({ continue: true, suppressOutput: true }));",
].join("\n") + "\n";

type NormalizeResult = { updated: string; changed: boolean };
type CodexNotifyCommandSpec = { scriptPath: string; scriptBody: string; commandArgv: string[] };
type CodexHookCommandSpec = NotificationHook & { scriptBody: string; commandWindows?: string };
type CodexCliHookSupport = { supportsStop: boolean; supportsSubagentStop: boolean; supportsUserPromptSubmit: boolean; version?: string; source: string };
type CodexLifecycleHookEventName = keyof typeof CODEX_LIFECYCLE_HOOK_EVENT_KEYS;
type CodexLifecycleHookEventKey = typeof CODEX_LIFECYCLE_HOOK_EVENT_KEYS[CodexLifecycleHookEventName];
type CodexLifecycleHookStateRef = { eventKey: CodexLifecycleHookEventKey; groupIndex: number };
type ParsedCodexLifecycleHookStateKey = CodexLifecycleHookStateRef & { sourcePath: string; handlerIndex: number };
type CodexLifecycleHookHandler = { type?: string; command?: string; commandWindows?: string; command_windows?: string; timeout?: number; async?: boolean };
type CodexLifecycleHookGroup = { hooks?: CodexLifecycleHookHandler[] };
type CodexLifecycleHookGroups = Partial<Record<CodexLifecycleHookEventName, CodexLifecycleHookGroup[]>>;
type CodexFlowLifecycleHookBlock = CodexLifecycleHookStateRef & { eventName: CodexLifecycleHookEventName; start: number; end: number; group: CodexLifecycleHookGroup };
type CodexConfigTarget = {
  path: string;
  source: string;
  runtime: "windows" | "wsl" | "unknown";
  distro?: string;
  startupCmd?: string;
};
type CodexVersionCommand = { command: string; args: string[]; assumed?: true };
type TextFileSnapshot = { content: string; existed: boolean; mode?: number };
type AtomicTextWriteResult = "written" | "conflict";
type CodexConfigLockLease = { handle: FileHandle; lockPath: string; token: string };

type ArrayScanState = {
  depth: number;
  hasBracket: boolean;
  inSingle: boolean;
  inDouble: boolean;
  escaped: boolean;
  done: boolean;
};

function normalizeLineEndings(input: string): { normalized: string; newline: string; bom: string } {
  const bom = input.startsWith("\uFEFF") ? "\uFEFF" : "";
  const content = input.slice(bom.length);
  const newline = input.includes("\r\n") ? "\r\n" : "\n";
  const normalized = newline === "\n" ? content : content.replace(/\r\n/g, "\n");
  return { normalized, newline, bom };
}

/**
 * 等待指定时长，用于文件锁与 Windows 原子替换的有限重试。
 */
async function waitForFileOperation(delayMs: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, delayMs)));
}

/**
 * 读取文本文件快照；文件不存在时返回明确的未创建状态。
 */
async function readTextFileSnapshot(filePath: string): Promise<TextFileSnapshot> {
  try {
    const [content, stat] = await Promise.all([
      fsp.readFile(filePath, "utf8"),
      fsp.stat(filePath),
    ]);
    return {
      content,
      existed: true,
      mode: stat.mode & 0o777,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
      return { content: "", existed: false };
    throw error;
  }
}

/**
 * 判断目标文件是否仍与计算新内容时读取的快照一致。
 */
function isSameTextFileSnapshot(current: TextFileSnapshot, expected: TextFileSnapshot): boolean {
  if (current.existed !== expected.existed)
    return false;
  return !current.existed || current.content === expected.content;
}

/**
 * 判断原子替换失败是否可能由 Windows 的短暂文件占用造成。
 */
function isRetryableAtomicRenameError(error: unknown): boolean {
  const code = String((error as NodeJS.ErrnoException)?.code || "");
  return code === "EACCES" || code === "EBUSY" || code === "EPERM";
}

/**
 * 在不删除旧文件的前提下有限重试原子替换。
 */
async function renameTextFileAtomically(tempPath: string, targetPath: string): Promise<void> {
  for (let attempt = 0; attempt < ATOMIC_RENAME_MAX_ATTEMPTS; attempt++) {
    try {
      await fsp.rename(tempPath, targetPath);
      return;
    } catch (error) {
      if (!isRetryableAtomicRenameError(error) || attempt >= ATOMIC_RENAME_MAX_ATTEMPTS - 1)
        throw error;
      await waitForFileOperation(CODEX_CONFIG_LOCK_RETRY_MS * (attempt + 1));
    }
  }
}

/**
 * 将完整文本写入同目录临时文件，再原子替换仍未变化的目标文件。
 */
async function replaceTextFileAtomically(
  filePath: string,
  content: string,
  expected: TextFileSnapshot,
): Promise<AtomicTextWriteResult> {
  const current = await readTextFileSnapshot(filePath);
  if (!isSameTextFileSnapshot(current, expected))
    return "conflict";

  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tempPath = path.join(dir, `.${path.basename(filePath)}.codexflow-${process.pid}-${randomUUID()}.tmp`);
  let tempHandle: FileHandle | null = null;
  let tempExists = false;
  try {
    tempHandle = await fsp.open(tempPath, "wx", expected.mode ?? 0o600);
    tempExists = true;
    await tempHandle.writeFile(content, "utf8");
    await tempHandle.sync();
    await tempHandle.close();
    tempHandle = null;

    const latest = await readTextFileSnapshot(filePath);
    if (!isSameTextFileSnapshot(latest, expected))
      return "conflict";

    await renameTextFileAtomically(tempPath, filePath);
    tempExists = false;
    return "written";
  } finally {
    if (tempHandle) {
      try { await tempHandle.close(); } catch {}
    }
    if (tempExists) {
      try { await fsp.unlink(tempPath); } catch {}
    }
  }
}

/**
 * 判断文件锁记录的进程是否仍然存在。
 */
function isProcessRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

/**
 * 清理由已退出进程遗留的锁；内容无效的锁仅在超过保护时间后清理。
 */
async function removeStaleCodexConfigLock(lockPath: string): Promise<boolean> {
  try {
    const [body, stat] = await Promise.all([
      fsp.readFile(lockPath, "utf8"),
      fsp.stat(lockPath),
    ]);
    let ownerPid = 0;
    try { ownerPid = Number(JSON.parse(body)?.pid || 0); } catch {}
    if (ownerPid > 0 && isProcessRunning(ownerPid))
      return false;
    if (ownerPid <= 0 && Date.now() - stat.mtimeMs < CODEX_CONFIG_INVALID_LOCK_STALE_MS)
      return false;
    const latestBody = await fsp.readFile(lockPath, "utf8");
    if (latestBody !== body)
      return false;
    await fsp.unlink(lockPath);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT";
  }
}

/**
 * 获取 config.toml 的跨进程独占锁，避免多个 CodexFlow 实例同时改写。
 */
async function acquireCodexConfigLock(configPath: string): Promise<CodexConfigLockLease | null> {
  const dir = path.dirname(configPath);
  await fsp.mkdir(dir, { recursive: true });
  const lockPath = path.join(dir, `.${path.basename(configPath)}.codexflow.lock`);
  const deadline = Date.now() + CODEX_CONFIG_LOCK_WAIT_MS;
  const token = randomUUID();
  const lockBody = `${JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() })}\n`;

  while (true) {
    let handle: FileHandle | null = null;
    try {
      handle = await fsp.open(lockPath, "wx", 0o600);
      await handle.writeFile(lockBody, "utf8");
      return { handle, lockPath, token };
    } catch (error) {
      if (handle) {
        try { await handle.close(); } catch {}
        // 句柄关闭后其他实例可能已接管同一路径，只删除仍属于本次尝试的完整锁内容。
        try {
          const currentBody = await fsp.readFile(lockPath, "utf8");
          if (currentBody === lockBody)
            await fsp.unlink(lockPath);
        } catch {}
      }
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST")
        throw error;
      if (await removeStaleCodexConfigLock(lockPath))
        continue;
      if (Date.now() >= deadline)
        return null;
      const jitterMs = Math.floor(Math.random() * CODEX_CONFIG_LOCK_RETRY_MS);
      await waitForFileOperation(CODEX_CONFIG_LOCK_RETRY_MS + jitterMs);
    }
  }
}

/**
 * 释放本次持有的 config.toml 锁，避免误删其他实例后来创建的锁。
 */
async function releaseCodexConfigLock(lease: CodexConfigLockLease): Promise<void> {
  try { await lease.handle.close(); } catch {}
  try {
    const body = await fsp.readFile(lease.lockPath, "utf8");
    let token = "";
    try { token = String(JSON.parse(body)?.token || ""); } catch {}
    if (token === lease.token)
      await fsp.unlink(lease.lockPath);
  } catch {}
}

function splitInlineComment(line: string): { code: string; comment: string } {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === "#") {
      return { code: line.slice(0, i), comment: line.slice(i).trim() };
    }
  }
  return { code: line, comment: "" };
}

function feedArrayState(state: ArrayScanState, fragment: string): void {
  for (let i = 0; i < fragment.length; i++) {
    const ch = fragment[i];
    if (state.escaped) {
      state.escaped = false;
      continue;
    }
    if (ch === "\\") {
      state.escaped = true;
      continue;
    }
    if (!state.inDouble && ch === "'") {
      state.inSingle = !state.inSingle;
      continue;
    }
    if (!state.inSingle && ch === '"') {
      state.inDouble = !state.inDouble;
      continue;
    }
    if (state.inSingle || state.inDouble) continue;
    if (ch === "[") {
      state.hasBracket = true;
      state.depth += 1;
    } else if (ch === "]") {
      if (state.depth > 0) state.depth -= 1;
      if (state.hasBracket && state.depth === 0) state.done = true;
    }
  }
}

function extractArrayValues(raw: string): string[] {
  const values: string[] = [];
  let current = "";
  let inString = false;
  let quote = '"';
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (!inString) {
      if (ch === '"' || ch === "'") {
        inString = true;
        quote = ch;
        current = "";
      }
      continue;
    }
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      if (quote === '"') {
        escaped = true;
        current += ch;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === quote) {
      let decoded = current;
      if (quote === '"') {
        try {
          decoded = JSON.parse(`"${current.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`);
        } catch {
          decoded = current;
        }
      }
      values.push(decoded);
      current = "";
      inString = false;
      continue;
    }
    current += ch;
  }
  return values;
}

function dedupePreservingOrder<T>(list: T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const item of list) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * 中文说明：解析 shell 风格命令前缀，用于从 Codex 启动命令中提取版本探测命令。
 */
function tokenizeCommandPrefix(commandLine: string): string[] {
  const input = String(commandLine || "").trim().replace(/^&\s+/, "");
  const windowsPath = /^["']?[a-z]:\\/i.test(input);
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | "\"" | "" = "";
  let escaped = false;
  for (const ch of input) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !windowsPath) {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = "";
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "&") {
      if (current) tokens.push(current);
      break;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

/**
 * 中文说明：从 Codex 启动命令中提取可执行的版本探测命令。
 */
function resolveCodexVersionCommand(startupCmd?: string | null): CodexVersionCommand {
  const tokens = tokenizeCommandPrefix(String(startupCmd || "codex"));
  const nonEnvTokens = tokens.filter((token) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(token));
  if (nonEnvTokens.length === 0) return { command: "codex", args: ["--version"] };

  const first = nonEnvTokens[0];
  const firstName = first.replace(/\\/g, "/").split("/").pop()?.toLowerCase() || "";
  if (firstName === "npx" || firstName === "npx.cmd" || firstName === "npm" || firstName === "npm.cmd") {
    const packageIndex = nonEnvTokens.findIndex((token) => /(^|\/)@openai\/codex($|@)/i.test(token) || /^codex($|@)/i.test(token));
    if (packageIndex >= 0)
      return { command: first, args: [...nonEnvTokens.slice(1, packageIndex + 1), "--version"] };
  }

  if (/^codex(?:\.cmd|\.ps1|\.exe)?$/i.test(firstName))
    return { command: first, args: ["--version"] };

  return { command: "codex", args: ["--version"], assumed: true };
}

/** 启动与查询共用清单参数，拒绝能打断引号或触发命令行展开的路径。 */
export function codexCatalogArg(file: string): string | undefined {
  if (!file || /['"$%\x60!\r\n\0]/.test(file)) return;
  return `model_catalog_json='${file}'`;
}

/**
 * 中文说明：将参数转为 cmd.exe 可安全传递的字符串。
 */
function quoteCmdArg(value: string): string {
  const raw = String(value ?? "");
  if (!raw) return "\"\"";
  if (!/[\s"&<>|^]/.test(raw)) return raw;
  return `"${raw.replace(/"/g, "\"\"")}"`;
}

/**
 * 中文说明：将参数转为 POSIX shell 可安全传递的字符串。
 */
export function quoteShArg(value: string): string {
  const raw = String(value ?? "");
  if (!raw) return "''";
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(raw)) return raw;
  return `'${raw.replace(/'/g, "'\\''")}'`;
}

/**
 * 中文说明：以短超时执行命令，返回 stdout/stderr 合并文本。
 */
function execFileText(file: string, args: string[], target?: { cwd?: string; env: NodeJS.ProcessEnv }): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd: target?.cwd,
        env: target?.env,
        encoding: "utf8",
        timeout: CODEX_VERSION_PROBE_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 256 * 1024,
      },
      (error, stdout, stderr) => {
        const output = `${String(stdout || "")}\n${String(stderr || "")}`.trim();
        if (error) {
          const err = new Error(String((error as any)?.message || error));
          (err as any).output = output;
          reject(err);
          return;
        }
        resolve(output);
      },
    );
  });
}

/**
 * 中文说明：从 Codex CLI 版本输出中提取版本号。
 */
function parseCodexCliVersion(output: string): string | null {
  const match = /\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/.exec(String(output || ""));
  return match ? match[1] : null;
}

/**
 * 中文说明：比较语义化版本核心三段号，忽略 prerelease/build 后缀。
 */
function compareSemverCore(version: string, baseline: string): number {
  const parse = (value: string) => String(value || "").replace(/^v/i, "").split(/[+-]/)[0].split(".").map((part) => Number(part) || 0);
  const left = parse(version);
  const right = parse(baseline);
  for (let i = 0; i < 3; i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * 中文说明：根据版本号解析 Codex 新 hooks 支持能力。
 */
function resolveCodexHookSupportFromVersion(version: string | null | undefined, source: string): CodexCliHookSupport {
  const normalized = String(version || "").trim();
  if (!normalized) return { supportsStop: false, supportsSubagentStop: false, supportsUserPromptSubmit: false, source };
  return {
    supportsStop: compareSemverCore(normalized, CODEX_HOOK_MIN_STOP_VERSION) >= 0,
    supportsUserPromptSubmit: compareSemverCore(normalized, CODEX_HOOK_MIN_USER_PROMPT_SUBMIT_VERSION) >= 0,
    supportsSubagentStop: compareSemverCore(normalized, CODEX_HOOK_MIN_SUBAGENT_STOP_VERSION) >= 0,
    version: normalized,
    source,
  };
}

const codexVersionProbeCache = new Map<string, { checkedAt: number; support: CodexCliHookSupport }>();

/**
 * 按真实探测命令查缓存，使启动和恢复会话复用同一次版本探测。
 */
function codexVersionProbeKey(runtime: string, distro: string | undefined, command: CodexVersionCommand): string {
  return JSON.stringify([runtime, runtime === "wsl" ? String(distro || "").trim() : "", command]);
}

/**
 * 仅允许已确认使用旧版 CLI 的终端执行共用配置中的旧回调。
 */
export function codexLegacyNotifyEnvironment(terminal: string, distro: string | undefined, startupCmd: string): Record<string, string> {
  const runtime = terminal === "wsl" ? "wsl" : "windows";
  const key = codexVersionProbeKey(runtime, distro, resolveCodexVersionCommand(startupCmd));
  const support = codexVersionProbeCache.get(key)?.support;
  return { [CODEX_NOTIFY_ENV_LEGACY]: support?.version && !support.supportsStop ? "1" : "" };
}

/**
 * 中文说明：探测当前 Codex CLI 版本，并换算 Stop/SubagentStop hook 支持能力。
 */
async function probeCodexCliHookSupport(target: CodexConfigTarget): Promise<CodexCliHookSupport> {
  const runtime = target.runtime === "wsl" ? "wsl" : "windows";
  const versionCommand = resolveCodexVersionCommand(target.startupCmd);
  const cacheKey = codexVersionProbeKey(runtime, target.distro, versionCommand);
  const cached = codexVersionProbeCache.get(cacheKey);
  if (cached && Date.now() - cached.checkedAt < CODEX_VERSION_CACHE_TTL_MS)
    return cached.support;

  const commandLabel = [versionCommand.command, ...versionCommand.args].join(" ");
  try {
    let output = "";
    if (runtime === "wsl" && process.platform === "win32") {
      const commandLine = [versionCommand.command, ...versionCommand.args].map(quoteShArg).join(" ");
      output = await execInWslAsync(target.distro, commandLine, { timeoutMs: CODEX_VERSION_PROBE_TIMEOUT_MS }) || "";
    } else if (process.platform === "win32") {
      const commandLine = [versionCommand.command, ...versionCommand.args].map(quoteCmdArg).join(" ");
      output = await execFileText("cmd.exe", ["/d", "/s", "/c", commandLine]);
    } else {
      output = await execFileText(versionCommand.command, versionCommand.args);
    }
    const version = parseCodexCliVersion(output);
    const support = resolveCodexHookSupportFromVersion(version, commandLabel);
    codexVersionProbeCache.set(cacheKey, { checkedAt: Date.now(), support });
    try {
      perfLogger.log(`[codex.config] version probe source=${target.source} runtime=${runtime} command=${commandLabel} version=${version || "n/a"} supportsStop=${support.supportsStop ? "1" : "0"} supportsSubagentStop=${support.supportsSubagentStop ? "1" : "0"}`);
    } catch {}
    return support;
  } catch (error: any) {
    const output = String(error?.output || "");
    const version = parseCodexCliVersion(output);
    const support = resolveCodexHookSupportFromVersion(version, commandLabel);
    codexVersionProbeCache.set(cacheKey, { checkedAt: Date.now(), support });
    try {
      perfLogger.log(`[codex.config] version probe failed source=${target.source} runtime=${runtime} command=${commandLabel} version=${version || "n/a"} error=${String(error?.message || error)}`);
    } catch {}
    return support;
  }
}

/** Codex 0.156 起提供自管历史首尾跳转，探测失败时交给终端画面判断。 */
export async function probeCodexTranscriptJump(
  startupCmd: string,
  target: { terminal: string; distro?: string; cwd?: string; env: NodeJS.ProcessEnv },
): Promise<{ supported: boolean; maxPromptPoints?: number } | undefined> {
  const { command, args, assumed } = resolveCodexVersionCommand(startupCmd);
  if (assumed || /^[A-Za-z_]\w*=/.test(startupCmd.trim())) return undefined;
  try {
    let output: string;
    if (process.platform === "win32" && target.terminal === "wsl") {
      const distroArgs = target.distro ? ["-d", target.distro] : [];
      const directoryArgs = target.cwd ? ["--cd", target.cwd] : [];
      const commandLine = [command, ...args].map(quoteShArg).join(" ");
      output = await execFileText("wsl.exe", [...distroArgs, ...directoryArgs, "--", "bash", "-lc", commandLine], { env: target.env });
    } else if (process.platform === "win32" && !/^[a-z]:[/\\].*\.exe$/i.test(command)) {
      if (target.terminal === "pwsh" || target.terminal === "windows") {
        const shell = await resolveWindowsShell(target.terminal);
        const commandLine = [command, ...args].map((arg) => "'" + arg.replace(/'/g, "''") + "'").join(" ");
        output = await execFileText(shell.command, ["-NoLogo", "-Command", "& " + commandLine], target);
      } else {
        const commandLine = [command, ...args].map(quoteCmdArg).join(" ");
        output = await execFileText("cmd.exe", ["/d", "/s", "/c", commandLine], target);
      }
    } else {
      output = await execFileText(command, args, target);
    }
    const version = parseCodexCliVersion(output);
    if (!version) return undefined;
    // 只采用同一启动命令已验证的正式版边界，未知、自定义和预发布版本不继承。
    const measured = target.terminal === "wsl" ? version === "0.177.3"
      : ["0.162.1", "0.170.0", "0.174.0", "0.175.0", "0.177.1", "0.177.3", "0.177.4", "0.179.0"].includes(version);
    return { supported: compareSemverCore(version, "0.156.0") >= 0, ...(measured ? { maxPromptPoints: 1_048_576 } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * 中文说明：判断文件中是否存在 [tui] 表头。
 */
function hasTuiTableHeader(lines: string[]): boolean {
  for (const line of lines) {
    const sectionMatch = String(line || "").match(/^(\s*\[([^\]\[]+)\])(\s*)(.*)$/);
    if (!sectionMatch) continue;
    const section = sectionMatch[2].trim().toLowerCase();
    if (section === "tui") return true;
  }
  return false;
}

/**
 * 中文说明：判断文件中是否出现任何 root 级的 tui.* dotted 配置（避免盲目追加 [tui] 导致 TOML 失效）。
 */
function hasRootTuiDottedKeys(lines: string[]): boolean {
  let sawAnySection = false;
  for (const rawLine of lines) {
    const sectionMatch = String(rawLine || "").match(/^(\s*\[([^\]\[]+)\])(\s*)(.*)$/);
    if (sectionMatch) {
      sawAnySection = true;
      continue;
    }
    if (sawAnySection) continue;
    const { code } = splitInlineComment(String(rawLine || ""));
    if (/^\s*tui\.[a-z0-9_.-]+\s*=/i.test(code)) return true;
  }
  return false;
}

type TomlArrayAssignment = {
  indent: string;
  key: string;
  comment: string;
  rawValue: string;
  endIndex: number;
  hasArray: boolean;
};

/**
 * 中文说明：解析一条 TOML 数组赋值（支持跨行与“= 后换行”写法）。
 */
function parseTomlArrayAssignment(lines: string[], startIndex: number, keyRegex: RegExp): TomlArrayAssignment | null {
  const { code, comment } = splitInlineComment(lines[startIndex] ?? "");
  const assignmentMatch = code.match(keyRegex);
  if (!assignmentMatch) return null;

  const indent = assignmentMatch[1] ?? "";
  const key = assignmentMatch[2] ?? "";
  const valueFragment = assignmentMatch[4] ?? "";

  const fragments: string[] = [valueFragment];
  let endIndex = startIndex;
  const state: ArrayScanState = { depth: 0, hasBracket: false, inSingle: false, inDouble: false, escaped: false, done: false };
  feedArrayState(state, valueFragment);

  while (!state.done && state.hasBracket && endIndex + 1 < lines.length) {
    endIndex += 1;
    const { code: nextCode } = splitInlineComment(lines[endIndex] ?? "");
    fragments.push(nextCode);
    feedArrayState(state, nextCode);
  }

  if (!state.hasBracket) {
    const probeFragments: string[] = [];
    const probeState: ArrayScanState = { ...state };
    let probeIndex = endIndex;
    // 中文说明：寻找下一行是否为数组起始，兼容 `key =` 换行写法。
    while (!probeState.done && probeIndex + 1 < lines.length) {
      const nextIndex = probeIndex + 1;
      const { code: nextCode } = splitInlineComment(lines[nextIndex] ?? "");
      const trimmedNext = nextCode.trim();
      if (trimmedNext === "") {
        probeFragments.push(nextCode);
        probeIndex = nextIndex;
        continue;
      }
      if (trimmedNext.startsWith("#")) break;
      probeFragments.push(nextCode);
      feedArrayState(probeState, nextCode);
      probeIndex = nextIndex;
      if (!probeState.hasBracket && !trimmedNext.startsWith("[")) {
        break;
      }
    }

    if (probeState.hasBracket) {
      fragments.push(...probeFragments);
      endIndex = probeIndex;
      Object.assign(state, probeState);
    }
  }

  const rawValue = fragments.join("\n").trim();
  return { indent, key, comment, rawValue, endIndex, hasArray: state.hasBracket };
}

/**
 * 中文说明：序列化为 TOML 的字符串数组（使用 JSON.stringify 保证转义正确）。
 */
function serializeTomlStringArray(values: string[]): string {
  return values.map((value) => JSON.stringify(value)).join(", ");
}

/**
 * 中文说明：将通知列表规范化为“去重 + 保留顺序 + 确保包含 required”。
 */
function normalizeTuiNotifications(values: string[], required: readonly string[]): string[] {
  return dedupePreservingOrder([...(values || []), ...required]);
}

/**
 * 中文说明：移除 root 级的 tui.notifications / tui.notification_method，避免与 [tui] 配置重复导致 TOML 失效。
 * - 会返回从 tui.notifications 读取到的通知列表（用于后续合并到 [tui]）。
 */
function stripRootTuiDottedKeys(lines: string[]): { lines: string[]; changed: boolean; dottedNotifications: string[] } {
  let changed = false;
  const dottedNotifications: string[] = [];
  let sawAnySection = false;

  for (let i = 0; i < lines.length; i++) {
    const sectionMatch = String(lines[i] || "").match(/^(\s*\[([^\]\[]+)\])(\s*)(.*)$/);
    if (sectionMatch) {
      sawAnySection = true;
      continue;
    }
    if (sawAnySection) continue;

    const parsed = parseTomlArrayAssignment(lines, i, /^(\s*)(tui\.notifications)(\s*=\s*)(.*)$/i);
    if (parsed) {
      if (parsed.hasArray) {
        try { dottedNotifications.push(...extractArrayValues(parsed.rawValue)); } catch {}
      }
      lines.splice(i, parsed.endIndex - i + 1);
      i -= 1;
      changed = true;
      continue;
    }

    const { code } = splitInlineComment(String(lines[i] || ""));
    if (/^\s*tui\.notification_method\s*=/i.test(code)) {
      lines.splice(i, 1);
      i -= 1;
      changed = true;
      continue;
    }
  }

  return { lines, changed, dottedNotifications };
}

function findTuiSectionBounds(lines: string[]): { start: number; end: number } {
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) continue;
    const section = trimmed.slice(1, -1).trim().toLowerCase();
    if (section === "tui") {
      start = i;
      continue;
    }
    if (start >= 0) {
      end = i;
      break;
    }
  }
  return { start, end };
}

/** 合并所需原生通知，兼容表格式与点号式配置并保留用户选项。 */
function updateNotificationsSection(normalized: string, required: readonly string[] = [REQUIRED_NOTIFICATION, ...ATTENTION_NOTIFICATIONS]): NormalizeResult {
  const lines = normalized.length > 0 ? normalized.split("\n") : [];
  let changed = false;
  let tuiFound = false;
  let notificationsFound = false;
  let notificationMethodFound = false;

  // 中文说明：兼容 root 级 tui.* dotted 写法：存在 dotted 时，不要盲目追加 [tui]，否则会造成 TOML 解析失败。
  const tuiTableHeaderPresent = hasTuiTableHeader(lines);
  const rootTuiDottedPresent = hasRootTuiDottedKeys(lines);

  // 若存在 [tui] 表头，优先以表头为准，并移除 root 级的重复 dotted keys（避免重复键/表重定义导致配置失效）。
  const dottedMergeFromRoot: string[] = [];
  if (tuiTableHeaderPresent) {
    const stripped = stripRootTuiDottedKeys(lines);
    if (stripped.changed) changed = true;
    dottedMergeFromRoot.push(...stripped.dottedNotifications);
  }

  // 若没有 [tui] 表头但存在 root 级 dotted tui.*，则走 dotted 模式更新（避免追加 [tui]）。
  if (!tuiTableHeaderPresent && rootTuiDottedPresent) {
    let notificationsLineIndex = -1;
    let notificationsIndent = "";
    let notificationsComment = "";
    let notificationsValues: string[] = [];

    let methodLineIndex = -1;
    let methodIndent = "";
    let methodComment = "";

    let sawAnySection = false;
    for (let i = 0; i < lines.length; i++) {
      const sectionMatch = String(lines[i] || "").match(/^(\s*\[([^\]\[]+)\])(\s*)(.*)$/);
      if (sectionMatch) {
        sawAnySection = true;
        continue;
      }
      if (sawAnySection) continue;

      const parsed = parseTomlArrayAssignment(lines, i, /^(\s*)(tui\.notifications)(\s*=\s*)(.*)$/i);
      if (parsed) {
        const originalValues = parsed.hasArray ? extractArrayValues(parsed.rawValue) : [];
        const merged = normalizeTuiNotifications([...notificationsValues, ...originalValues], required);
        const serializedValues = serializeTomlStringArray(merged);
        const rendered = `${parsed.indent}${DOTTED_TUI_NOTIFICATIONS_KEY} = [${serializedValues}]${parsed.comment ? ` ${parsed.comment}` : ""}`;

        if (notificationsLineIndex < 0) {
          notificationsLineIndex = i;
          notificationsIndent = parsed.indent;
          notificationsComment = parsed.comment;
          notificationsValues = merged;
          const originalBlock = lines.slice(i, parsed.endIndex + 1);
          lines.splice(i, parsed.endIndex - i + 1, rendered);
          if (originalBlock.length !== 1 || originalBlock[0] !== rendered) changed = true;
        } else {
          // 中文说明：重复 key 会导致 TOML 解析失败，合并到首条并删除后续重复项。
          notificationsValues = merged;
          lines[notificationsLineIndex] = `${notificationsIndent}${DOTTED_TUI_NOTIFICATIONS_KEY} = [${serializeTomlStringArray(notificationsValues)}]${notificationsComment ? ` ${notificationsComment}` : ""}`;
          lines.splice(i, parsed.endIndex - i + 1);
          i -= 1;
          changed = true;
        }
        tuiFound = true;
        notificationsFound = true;
        continue;
      }

      const { code, comment } = splitInlineComment(lines[i] ?? "");
      const methodMatch = code.match(/^(\s*)(tui\.notification_method)(\s*=\s*)(.*)$/i);
      if (methodMatch) {
        const indent = methodMatch[1] ?? "";
        const rendered = `${indent}${DOTTED_TUI_NOTIFICATION_METHOD_KEY} = "${REQUIRED_NOTIFICATION_METHOD}"${comment ? ` ${comment}` : ""}`;
        if (methodLineIndex < 0) {
          methodLineIndex = i;
          methodIndent = indent;
          methodComment = comment;
          if (lines[i] !== rendered) {
            lines[i] = rendered;
            changed = true;
          }
        } else {
          // 中文说明：重复 key 会导致 TOML 解析失败，保留首条并删除后续重复项。
          lines.splice(i, 1);
          i -= 1;
          changed = true;
        }
        tuiFound = true;
        notificationMethodFound = true;
        continue;
      }
    }

    // 仅当 root 级已经有 tui.* dotted 配置时，才在 root 级补齐缺失项，避免把新 key 插入到某个 section 内。
    const insertIndex = (() => {
      for (let i = 0; i < lines.length; i++) {
        const m = String(lines[i] || "").match(/^(\s*\[([^\]\[]+)\])(\s*)(.*)$/);
        if (m) return i;
      }
      return lines.length;
    })();

    const rootIndent = notificationsLineIndex >= 0 ? notificationsIndent : (methodLineIndex >= 0 ? methodIndent : "");
    const needsBlankBeforeInsert = insertIndex > 0 && lines[insertIndex - 1].trim() !== "";

    if (!notificationsFound) {
      const merged = normalizeTuiNotifications(notificationsValues, required);
      const rendered = `${rootIndent}${DOTTED_TUI_NOTIFICATIONS_KEY} = [${serializeTomlStringArray(merged)}]`;
      const toInsert = needsBlankBeforeInsert ? ["", rendered] : [rendered];
      lines.splice(insertIndex, 0, ...toInsert);
      changed = true;
      tuiFound = true;
      notificationsFound = true;
    }

    if (!notificationMethodFound) {
      const rendered = `${rootIndent}${DOTTED_TUI_NOTIFICATION_METHOD_KEY} = "${REQUIRED_NOTIFICATION_METHOD}"`;
      const idx = (() => {
        // 若刚插入了 notifications，并且 insertIndex 处有空行，则把 method 放在 notifications 后面更直观。
        const base = insertIndex + (needsBlankBeforeInsert ? 1 : 0);
        for (let i = base; i < Math.min(lines.length, base + 6); i++) {
          if (String(lines[i] || "").includes(DOTTED_TUI_NOTIFICATIONS_KEY)) return i + 1;
        }
        return insertIndex;
      })();
      if (idx === insertIndex && needsBlankBeforeInsert && lines[insertIndex] !== "") {
        lines.splice(insertIndex, 0, "");
      }
      lines.splice(idx, 0, rendered);
      changed = true;
      tuiFound = true;
      notificationMethodFound = true;
    }

    return { updated: lines.join("\n"), changed };
  }

  let inTui = false;
  let processedNotificationsInCurrentTui = false;
  let processedMethodInCurrentTui = false;
  let mergedFromRootDotted = false;

  for (let i = 0; i < lines.length; i++) {
    const sectionMatch = lines[i].match(/^(\s*\[([^\]\[]+)\])(\s*)(.*)$/);
    if (sectionMatch) {
      const section = sectionMatch[2].trim().toLowerCase();
      if (section === "tui") {
        tuiFound = true;
        inTui = true;
        processedNotificationsInCurrentTui = false;
        processedMethodInCurrentTui = false;
        mergedFromRootDotted = false;

        const headerPart = sectionMatch[1];
        const suffix = lines[i].slice(headerPart.length);
        const { code: suffixCode } = splitInlineComment(suffix);
        if (suffixCode.trim() !== "") {
          lines[i] = headerPart;
          lines.splice(i + 1, 0, suffix);
          changed = true;
        }
      } else {
        inTui = false;
      }
      continue;
    }

    if (!inTui) continue;

    const { code, comment } = splitInlineComment(lines[i]);

    const notificationsParsed = parseTomlArrayAssignment(lines, i, /^(\s*)(notifications)(\s*=\s*)(.*)$/i);
    if (notificationsParsed) {
      if (processedNotificationsInCurrentTui) {
        lines.splice(i, notificationsParsed.endIndex - i + 1);
        i -= 1;
        changed = true;
        continue;
      }

      processedNotificationsInCurrentTui = true;
      notificationsFound = true;

      const originalValues = notificationsParsed.hasArray ? extractArrayValues(notificationsParsed.rawValue) : [];
      const merged = normalizeTuiNotifications([...originalValues, ...(mergedFromRootDotted ? [] : dottedMergeFromRoot)], required);
      mergedFromRootDotted = true;

      const serializedValues = serializeTomlStringArray(merged);
      const newLine = `${notificationsParsed.indent}${NOTIFICATIONS_KEY} = [${serializedValues}]${notificationsParsed.comment ? ` ${notificationsParsed.comment}` : ""}`;
      const originalBlock = lines.slice(i, notificationsParsed.endIndex + 1);
      lines.splice(i, notificationsParsed.endIndex - i + 1, newLine);
      if (originalBlock.length !== 1 || originalBlock[0] !== newLine) changed = true;
      continue;
    }

    const methodMatch = code.match(/^(\s*)(notification_method)(\s*=\s*)(.*)$/i);
    if (methodMatch) {
      if (processedMethodInCurrentTui) {
        lines.splice(i, 1);
        i -= 1;
        changed = true;
        continue;
      }
      processedMethodInCurrentTui = true;
      notificationMethodFound = true;
      const indent = methodMatch[1] ?? "";
      const rendered = `${indent}${NOTIFICATION_METHOD_KEY} = "${REQUIRED_NOTIFICATION_METHOD}"${comment ? ` ${comment}` : ""}`;
      if (lines[i] !== rendered) {
        lines[i] = rendered;
        changed = true;
      }
      continue;
    }
  }

  if (!tuiFound) {
    const needsLeadingBlank = lines.length > 0 && lines[lines.length - 1].trim() !== "";
    if (needsLeadingBlank) lines.push("");
    lines.push("[tui]");
    lines.push(`${NOTIFICATION_METHOD_KEY} = "${REQUIRED_NOTIFICATION_METHOD}"`);
    lines.push(`${NOTIFICATIONS_KEY} = [${serializeTomlStringArray(required.slice())}]`);
    changed = true;
  } else if (!notificationsFound || !notificationMethodFound) {
    const { start, end } = findTuiSectionBounds(lines);
    if (start >= 0) {
      let insertIndex = start + 1;
      while (insertIndex < end && lines[insertIndex].trim() === "") insertIndex += 1;
      while (insertIndex < end && lines[insertIndex].trim().startsWith("#")) insertIndex += 1;

      let indent = "";
      for (let probe = start + 1; probe < end; probe++) {
        const probeLine = lines[probe];
        if (!probeLine || probeLine.trim() === "" || probeLine.trim().startsWith("#")) continue;
        const matchIndent = probeLine.match(/^\s*/);
        indent = matchIndent ? matchIndent[0] : "";
        break;
      }

      const inserts: string[] = [];
      if (!notificationMethodFound) inserts.push(`${indent}${NOTIFICATION_METHOD_KEY} = "${REQUIRED_NOTIFICATION_METHOD}"`);
      if (!notificationsFound) {
        const merged = normalizeTuiNotifications(dottedMergeFromRoot, required);
        inserts.push(`${indent}${NOTIFICATIONS_KEY} = [${serializeTomlStringArray(merged)}]`);
      }
      if (inserts.length > 0) {
        lines.splice(insertIndex, 0, ...inserts);
        changed = true;
      }
    }
  }

  const updated = lines.join("\n");
  return { updated, changed };
}

/**
 * 中文说明：根据配置路径生成 Codex notify hook 的脚本与命令参数。
 * - Windows 本地目录：写入 .ps1，使用 powershell 执行。
 * - WSL UNC / 非 Windows：写入 .sh，使用 sh 执行。
 */
function resolveCodexNotifyCommandSpec(configPath: string): CodexNotifyCommandSpec | null {
  const safeConfigPath = String(configPath || "").trim();
  if (!safeConfigPath) return null;
  const configDir = path.dirname(safeConfigPath);
  if (!configDir) return null;

  if (process.platform === "win32") {
    const uncInfo = uncToWsl(configDir);
    if (uncInfo?.wslPath) {
      const scriptPath = path.join(configDir, CODEX_NOTIFY_SH_FILENAME);
      const wslScriptPath = path.posix.join(uncInfo.wslPath, CODEX_NOTIFY_SH_FILENAME);
      return {
        scriptPath,
        scriptBody: CODEX_NOTIFY_SH_SCRIPT,
        commandArgv: ["sh", wslScriptPath],
      };
    }
    const scriptPath = path.join(configDir, CODEX_NOTIFY_PS1_FILENAME);
    return {
      scriptPath,
      scriptBody: CODEX_NOTIFY_PS1_SCRIPT,
      commandArgv: ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", scriptPath],
    };
  }

  const scriptPath = path.join(configDir, CODEX_NOTIFY_SH_FILENAME);
  return {
    scriptPath,
    scriptBody: CODEX_NOTIFY_SH_SCRIPT,
    commandArgv: ["sh", scriptPath],
  };
}

/**
 * 中文说明：仅在内容变化时写入文本文件，避免无意义覆盖。
 */
async function writeTextFileIfChanged(filePath: string, content: string): Promise<{ ok: boolean; changed: boolean }> {
  for (let attempt = 0; attempt < CODEX_CONFIG_WRITE_MAX_ATTEMPTS; attempt++) {
    try {
      const snapshot = await readTextFileSnapshot(filePath);
      if (snapshot.existed && snapshot.content === content)
        return { ok: true, changed: false };
      const writeResult = await replaceTextFileAtomically(filePath, content, snapshot);
      if (writeResult === "written")
        return { ok: true, changed: true };
    } catch {
      return { ok: false, changed: false };
    }
  }
  return { ok: false, changed: false };
}

/**
 * 中文说明：确保 Codex notify hook 脚本存在且内容最新。
 */
async function ensureCodexNotifyScript(spec: CodexNotifyCommandSpec, source?: string): Promise<boolean> {
  const result = await writeTextFileIfChanged(spec.scriptPath, spec.scriptBody);
  if (!result.ok) {
    try { perfLogger.log(`[codex.config] write notify script failed path=${spec.scriptPath} source=${source || "n/a"}`); } catch {}
    return false;
  }
  if (result.changed) {
    try { perfLogger.log(`[codex.config] ensure notify script path=${spec.scriptPath} source=${source || "n/a"} changed=1`); } catch {}
  }
  return true;
}

/**
 * 判断根配置是否已结束，数组表同样开始独立的配置范围。
 */
function isCodexConfigTableHeader(line: string): boolean {
  const header = splitInlineComment(line).code.trim();
  if (!header.startsWith("[") || !header.endsWith("]")) return false;
  return readCodexNotificationConfig(header) !== undefined;
}

/**
 * 中文说明：确保 root 级 notify 命令为 CodexFlow 预期值，并清理重复键。
 */
function updateRootNotifyCommand(normalized: string, commandArgv: string[]): NormalizeResult {
  const lines = normalized.length > 0 ? normalized.split("\n") : [];
  const renderedValue = `[${serializeTomlStringArray(commandArgv)}]`;
  let changed = false;
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    if (isCodexConfigTableHeader(lines[i])) break;

    const parsed = parseTomlArrayAssignment(lines, i, /^(\s*)(notify)(\s*=\s*)(.*)$/i);
    if (parsed) {
      const rendered = `${parsed.indent}${ROOT_NOTIFY_KEY} = ${renderedValue}${parsed.comment ? ` ${parsed.comment}` : ""}`;
      if (!found) {
        const originalBlock = lines.slice(i, parsed.endIndex + 1);
        lines.splice(i, parsed.endIndex - i + 1, rendered);
        if (originalBlock.length !== 1 || originalBlock[0] !== rendered) changed = true;
        found = true;
      } else {
        lines.splice(i, parsed.endIndex - i + 1);
        i -= 1;
        changed = true;
      }
      continue;
    }

    const { code, comment } = splitInlineComment(lines[i] ?? "");
    const notifyMatch = code.match(/^(\s*)(notify)(\s*=\s*)(.*)$/i);
    if (!notifyMatch) continue;
    const indent = notifyMatch[1] ?? "";
    const rendered = `${indent}${ROOT_NOTIFY_KEY} = ${renderedValue}${comment ? ` ${comment}` : ""}`;
    if (!found) {
      if (lines[i] !== rendered) {
        lines[i] = rendered;
        changed = true;
      }
      found = true;
    } else {
      lines.splice(i, 1);
      i -= 1;
      changed = true;
    }
  }

  if (!found) {
    const firstTable = lines.findIndex(isCodexConfigTableHeader);
    const insertIndex = firstTable < 0 ? lines.length : firstTable;
    const inserts = [`${ROOT_NOTIFY_KEY} = ${renderedValue}`];
    if (insertIndex < lines.length && lines[insertIndex].trim() !== "") inserts.push("");
    lines.splice(insertIndex, 0, ...inserts);
    changed = true;
  }

  return { updated: lines.join("\n"), changed };
}

/**
 * 中文说明：移除 CodexFlow 旧 root notify，避免新版 Stop hook 与 legacy notify 双触发。
 */
function removeCodexFlowRootNotifyCommand(normalized: string): NormalizeResult {
  const lines = normalized.length > 0 ? normalized.split("\n") : [];
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    if (isCodexConfigTableHeader(lines[i])) break;

    const parsed = parseTomlArrayAssignment(lines, i, /^(\s*)(notify)(\s*=\s*)(.*)$/i);
    if (parsed) {
      const block = lines.slice(i, parsed.endIndex + 1).join("\n");
      if (block.includes(CODEX_NOTIFY_SH_FILENAME) || block.includes(CODEX_NOTIFY_PS1_FILENAME) || block.includes(CODEX_NOTIFY_JSONL_FILENAME)) {
        lines.splice(i, parsed.endIndex - i + 1);
        i -= 1;
        changed = true;
      }
      continue;
    }

    const { code } = splitInlineComment(lines[i] ?? "");
    if (!/^\s*notify\s*=/i.test(code)) continue;
    if (!code.includes(CODEX_NOTIFY_SH_FILENAME) && !code.includes(CODEX_NOTIFY_PS1_FILENAME) && !code.includes(CODEX_NOTIFY_JSONL_FILENAME)) continue;
    lines.splice(i, 1);
    i -= 1;
    changed = true;
  }

  return { updated: lines.join("\n"), changed };
}

/**
 * 中文说明：确保 Codex 新 lifecycle hook 脚本存在且内容最新。
 */
async function ensureCodexHookScript(spec: CodexHookCommandSpec, source?: string): Promise<boolean> {
  const result = await writeTextFileIfChanged(spec.scriptPath, spec.scriptBody);
  if (!result.ok) {
    try { perfLogger.log(`[codex.config] write lifecycle hook script failed path=${spec.scriptPath} source=${source || "n/a"}`); } catch {}
    return false;
  }
  if (result.changed) {
    try { perfLogger.log(`[codex.config] ensure lifecycle hook script path=${spec.scriptPath} source=${source || "n/a"} changed=1`); } catch {}
  }
  return true;
}

/**
 * 中文说明：根据配置路径生成 Codex Stop/SubagentStop hook 的脚本与命令。
 */
function resolveCodexHookCommandSpec(configPath: string): CodexHookCommandSpec | null {
  const safeConfigPath = String(configPath || "").trim();
  if (!safeConfigPath) return null;
  const configDir = path.dirname(safeConfigPath);
  if (!configDir) return null;

  const scriptPath = path.join(configDir, CODEX_HOOK_JS_FILENAME);
  if (process.platform === "win32") {
    const uncInfo = uncToWsl(configDir);
    if (uncInfo?.wslPath) {
      const wslScriptPath = path.posix.join(uncInfo.wslPath, CODEX_HOOK_JS_FILENAME);
      return {
        scriptPath,
        scriptBody: CODEX_HOOK_JS_SCRIPT,
        command: `node ${quoteShArg(wslScriptPath)}`,
      };
    }
    return {
      scriptPath,
      scriptBody: CODEX_HOOK_JS_SCRIPT,
      command: windowsNotificationCommand(scriptPath, "powershell"),
    };
  }

  return {
    scriptPath,
    scriptBody: CODEX_HOOK_JS_SCRIPT,
    command: `node ${quoteShArg(scriptPath)}`,
  };
}

/**
 * 读取标准及带引号的钩子组表头，统一用于扫描和计算状态索引。
 */
function parseCodexLifecycleHookHeader(line: string): { eventName: CodexLifecycleHookEventName; handler: boolean } | null {
  if (!line.startsWith("[[") || !line.endsWith("]]")) return null;
  try {
    const hooks = parse(line).hooks as Record<string, unknown> | undefined;
    for (const eventName of Object.keys(CODEX_LIFECYCLE_HOOK_EVENT_KEYS) as CodexLifecycleHookEventName[]) {
      const entry = hooks?.[eventName];
      if (Array.isArray(entry)) return { eventName, handler: false };
      if (entry && Array.isArray((entry as CodexLifecycleHookGroup).hooks)) return { eventName, handler: true };
    }
  } catch { /* 无法识别的表头按其它配置保留。 */ }
  return null;
}

/**
 * 从合法 TOML 读取全部钩子组，包括用数组直接声明的组。
 */
function readCodexLifecycleHookGroups(content: string): CodexLifecycleHookGroups | undefined {
  const config = readCodexNotificationConfig(content);
  return config ? (config.hooks ?? {}) as CodexLifecycleHookGroups : undefined;
}

/**
 * 读取整份 TOML，仅用于判定配置和校验候选内容。
 */
function readCodexNotificationConfig(content: string): TomlTable | undefined {
  try {
    return parse(content.replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
}

/**
 * 识别由 CodexFlow 安装的通知脚本命令。
 */
function isCodexFlowLifecycleHook(handler: CodexLifecycleHookHandler, spec: CodexHookCommandSpec): boolean {
  return handler?.type === "command" && isNotificationHook(handler.command, spec);
}

/** 仅重建默认通知组，保留自定义匹配条件、超时、平台覆盖和同组用户命令。 */
function isManagedHookGroup(group: CodexLifecycleHookGroup, spec: CodexHookCommandSpec): boolean {
  if (!Array.isArray(group?.hooks) || !group.hooks.length || Object.keys(group).length !== 1) return false;
  return group.hooks.every(hook => {
    if (!isCodexFlowLifecycleHook(hook, spec)) return false;
    const { type, command, timeout = CODEX_HOOK_TIMEOUT_SECONDS, async: background = false, ...other } = hook;
    return (timeout === CODEX_HOOK_TIMEOUT_SECONDS || timeout === CODEX_HOOK_PREVIOUS_TIMEOUT_SECONDS)
      && background === false && Object.keys(other).length === 0;
  });
}

/**
 * 找到 CodexFlow 的钩子组及其原始位置，遇到其它配置表即结束该组。
 */
function* findCodexFlowLifecycleHookGroups(lines: string[], spec: CodexHookCommandSpec): Generator<CodexFlowLifecycleHookBlock> {
  const groupIndices = { stop: 0, subagent_stop: 0, user_prompt_submit: 0 };
  for (let start = 0; start < lines.length; start++) {
    const header = parseCodexLifecycleHookHeader(splitInlineComment(lines[start]).code.trim());
    if (!header || header.handler) continue;

    const { eventName } = header;
    const eventKey = CODEX_LIFECYCLE_HOOK_EVENT_KEYS[eventName];
    const groupIndex = groupIndices[eventKey]++;
    let end = start + 1;
    while (end < lines.length) {
      const code = splitInlineComment(lines[end]).code.trim();
      if (code.startsWith("[")) {
        const next = parseCodexLifecycleHookHeader(code);
        if (!next?.handler || next.eventName !== eventName) break;
      }
      end++;
    }

    const group = readCodexLifecycleHookGroups(lines.slice(start, end).join("\n"))?.[eventName]?.[0];
    if (group && isManagedHookGroup(group, spec)) {
      let blockEnd = end;
      while (blockEnd > start + 1 && !splitInlineComment(lines[blockEnd - 1]).code.trim()) blockEnd--;
      yield { start, end: blockEnd, eventName, eventKey, groupIndex, group };
    }
    start = end - 1;
  }
}

/**
 * 中文说明：探测现有配置中 CodexFlow lifecycle hook 的安装状态。
 */
function detectCodexFlowLifecycleHookSupport(normalized: string, spec: CodexHookCommandSpec): Pick<CodexCliHookSupport, "supportsStop" | "supportsSubagentStop" | "supportsUserPromptSubmit"> {
  const groups = readCodexLifecycleHookGroups(normalized);
  // 从其他用户目录迁来的钩子也能说明版本支持该事件，但不据此改写它。
  const installedHook = (hook: CodexLifecycleHookHandler) => isCodexFlowLifecycleHook(hook, spec) || (
    hook?.type === "command" && typeof hook.command === "string" &&
    path.win32.basename(legacyNotificationScript(hook.command)) === CODEX_HOOK_JS_FILENAME
  );
  const installed = new Set(groups ? Object.keys(CODEX_LIFECYCLE_HOOK_EVENT_KEYS).filter((name) => {
    const eventGroups = groups[name as CodexLifecycleHookEventName];
    return Array.isArray(eventGroups) && eventGroups.some((group) => Array.isArray(group?.hooks) && group.hooks.some(installedHook));
  }) : Array.from(findCodexFlowLifecycleHookGroups(normalized.split("\n"), spec), ({ eventName }) => eventName));
  return {
    supportsStop: installed.has("Stop"),
    supportsSubagentStop: installed.has("SubagentStop"),
    supportsUserPromptSubmit: installed.has("UserPromptSubmit"),
  };
}

/**
 * 移除 CodexFlow 自己写入的生命周期钩子，保留用户其它钩子。
 */
function removeCodexFlowLifecycleHookBlocks(
  lines: string[],
  blocks: CodexFlowLifecycleHookBlock[],
  keep: (block: CodexFlowLifecycleHookBlock) => boolean,
): { lines: string[]; changed: boolean; stateRefs: CodexLifecycleHookStateRef[] } {
  const out: string[] = [];
  const stateRefs: CodexLifecycleHookStateRef[] = [];
  let cursor = 0;
  for (const block of blocks) {
    if (keep(block)) continue;
    out.push(...lines.slice(cursor, block.start));
    stateRefs.push({ eventKey: block.eventKey, groupIndex: block.groupIndex });
    cursor = block.end;
  }
  out.push(...lines.slice(cursor));
  return { lines: out, changed: stateRefs.length > 0, stateRefs };
}

/**
 * 转义正则表达式中的特殊字符。
 */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 解析 hooks.state 表头中的 key，兼容 TOML 单引号原样字符串和双引号字符串。
 */
function parseCodexHookStateTableKey(line: string): string | null {
  const match = line.match(/^\s*\[hooks\.state\.(.+)\]\s*(?:#.*)?$/);
  if (!match) return null;
  const rawKey = String(match[1] || "").trim();
  if (rawKey.startsWith("'") && rawKey.endsWith("'"))
    return rawKey.slice(1, -1);
  if (rawKey.startsWith("\"")) {
    try {
      return JSON.parse(rawKey);
    } catch {
      return null;
    }
  }
  return rawKey;
}

/**
 * 解析当前配置文件的 lifecycle hook 信任状态 key。
 */
function parseCodexLifecycleHookStateKey(key: string, sourcePaths: Set<string>): ParsedCodexLifecycleHookStateKey | null {
  for (const sourcePath of sourcePaths) {
    const match = key.match(new RegExp(`^${escapeRegExp(sourcePath)}:(stop|subagent_stop|user_prompt_submit):(\\d+):(\\d+)$`));
    if (match)
      return {
        sourcePath,
        eventKey: match[1] as CodexLifecycleHookEventKey,
        groupIndex: Number(match[2]),
        handlerIndex: Number(match[3]),
      };
  }
  return null;
}

/**
 * 计算删除 CodexFlow lifecycle hook 后保留 hook 的信任状态索引。
 */
function remapCodexLifecycleHookStateRef(parsed: ParsedCodexLifecycleHookStateKey, removedRefs: CodexLifecycleHookStateRef[]): CodexLifecycleHookStateRef | null {
  if (removedRefs.some((ref) => ref.eventKey === parsed.eventKey && ref.groupIndex === parsed.groupIndex))
    return null;

  let groupIndex = parsed.groupIndex;
  for (const ref of removedRefs) {
    if (ref.eventKey === parsed.eventKey && ref.groupIndex < parsed.groupIndex)
      groupIndex -= 1;
  }
  return { eventKey: parsed.eventKey, groupIndex };
}

/**
 * 移除当前配置文件中已删除 CodexFlow lifecycle hook 对应的信任状态表，并同步重排保留 hook 的索引。
 */
function removeCodexFlowLifecycleHookStateBlocks(lines: string[], configPath: string, removedRefs: CodexLifecycleHookStateRef[]): {
  lines: string[];
  changed: boolean;
  disabledEvents: Set<CodexLifecycleHookEventKey>;
} {
  const out: string[] = [];
  const disabledEvents = new Set<CodexLifecycleHookEventKey>();
  let changed = false;
  if (removedRefs.length <= 0) return { lines, changed, disabledEvents };

  const stateSourcePaths = new Set([configPath, resolveCodexHookStateSourcePath(configPath)]);

  for (let i = 0; i < lines.length;) {
    const line = String(lines[i] || "");
    const stateKey = parseCodexHookStateTableKey(line);
    const parsed = stateKey ? parseCodexLifecycleHookStateKey(stateKey, stateSourcePaths) : null;
    if (!stateKey || !parsed) {
      out.push(lines[i]);
      i += 1;
      continue;
    }

    const remapped = remapCodexLifecycleHookStateRef(parsed, removedRefs);

    let end = i + 1;
    while (end < lines.length) {
      const probe = String(lines[end] || "");
      if (/^\s*\[/.test(probe)) break;
      end += 1;
    }

    if (remapped) {
      const nextKey = codexHookStateKey(parsed.sourcePath, remapped.eventKey, remapped.groupIndex, parsed.handlerIndex);
      if (nextKey !== stateKey) {
        out.push(line.replace(/^(\s*\[hooks\.state\.)(.+)(\]\s*(?:#.*)?$)/, (_match, prefix, _rawKey, suffix) => `${prefix}${JSON.stringify(nextKey)}${suffix}`));
        changed = true;
      } else {
        out.push(lines[i]);
      }
      out.push(...lines.slice(i + 1, end));
    } else {
      if (lines.slice(i + 1, end).some((line) => /^\s*enabled\s*=\s*false\s*(?:#.*)?$/.test(line)))
        disabledEvents.add(parsed.eventKey);
      changed = true;
    }
    i = end;
  }

  return { lines: out, changed, disabledEvents };
}

/**
 * 中文说明：生成 Codex hook 信任状态 key。
 */
function codexHookStateKey(configPath: string, eventKey: CodexLifecycleHookEventKey, groupIndex: number, handlerIndex = 0): string {
  return `${configPath}:${eventKey}:${groupIndex}:${handlerIndex}`;
}

/**
 * 中文说明：生成 Codex 运行时用于 hook state key 的 config.toml 路径。
 */
function resolveCodexHookStateSourcePath(configPath: string): string {
  if (process.platform === "win32") {
    const configDir = path.dirname(configPath);
    const uncInfo = uncToWsl(configDir);
    if (uncInfo?.wslPath)
      return path.posix.join(uncInfo.wslPath, "config.toml");
  }
  return configPath;
}

/**
 * 中文说明：按 Codex `version_for_toml` 的 canonical JSON 规则稳定序列化对象。
 */
function stringifyCanonicalJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((item) => stringifyCanonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => typeof record[key] !== "undefined").sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stringifyCanonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * 中文说明：计算 Codex 新 hook 的 trusted_hash，与 Codex 当前 canonical JSON 逻辑保持一致。
 */
function computeCodexLifecycleHookTrustedHash(eventName: CodexLifecycleHookEventName, spec: CodexHookCommandSpec): string {
  const canonical = {
    event_name: CODEX_LIFECYCLE_HOOK_EVENT_KEYS[eventName],
    hooks: [
      {
        async: false,
        command: spec.command,
        timeout: CODEX_HOOK_TIMEOUT_SECONDS,
        type: "command",
      },
    ],
  };
  const serialized = stringifyCanonicalJson(canonical);
  return `sha256:${createHash("sha256").update(serialized).digest("hex")}`;
}

/**
 * 中文说明：序列化单个 Codex lifecycle hook 块。
 */
function renderCodexLifecycleHookBlock(eventName: CodexLifecycleHookEventName, spec: CodexHookCommandSpec): string[] {
  const lines = [
    `[[hooks.${eventName}]]`,
    `[[hooks.${eventName}.hooks]]`,
    `type = "command"`,
    `command = ${JSON.stringify(spec.command)}`,
    `timeout = ${CODEX_HOOK_TIMEOUT_SECONDS}`,
  ];
  if (spec.commandWindows)
    lines.push(`commandWindows = ${JSON.stringify(spec.commandWindows)}`);
  return lines;
}

/**
 * 保留同一脚本的用户选项及信任状态，只补齐缺失或需迁移的独立钩子。
 */
function appendCodexLifecycleHookBlocks(
  normalized: string,
  configPath: string,
  spec: CodexHookCommandSpec,
  support: CodexCliHookSupport,
): NormalizeResult {
  const rawLines = normalized.length > 0 ? normalized.split("\n") : [];
  const existingGroups = readCodexLifecycleHookGroups(normalized);
  const ownedBlocks = Array.from(findCodexFlowLifecycleHookGroups(rawLines, spec)).filter(({ eventName, groupIndex, group }) =>
    !existingGroups || stringifyCanonicalJson(existingGroups[eventName]?.[groupIndex]) === stringifyCanonicalJson(group));
  const requested = new Set<CodexLifecycleHookEventName>();
  for (const [eventName, enabled] of [["Stop", support.supportsStop], ["SubagentStop", support.supportsSubagentStop], ["UserPromptSubmit", support.supportsUserPromptSubmit]] as const) {
    if (enabled && (support.version || ownedBlocks.some(block => block.eventName === eventName))) requested.add(eventName);
  }
  const tableEvents = new Set(rawLines.flatMap((line) => {
    const header = parseCodexLifecycleHookHeader(splitInlineComment(line).code.trim());
    return header && !header.handler ? [header.eventName] : [];
  }));
  for (const eventName of requested) {
    const groups = existingGroups?.[eventName];
    // 用户用数组值定义事件时不能追加同名的数组表。
    if (Array.isArray(groups) && (!tableEvents.has(eventName) || groups.some((group, groupIndex) =>
      Array.isArray(group?.hooks) && group.hooks.some(hook => isCodexFlowLifecycleHook(hook, spec)) &&
      !ownedBlocks.some((block) => block.eventName === eventName && block.groupIndex === groupIndex))))
      requested.delete(eventName);
  }
  const pending = new Set(requested);
  const stateSourcePath = resolveCodexHookStateSourcePath(configPath);
  const stateCounts = new Map<string, number>();
  for (const line of rawLines) {
    const key = parseCodexHookStateTableKey(line);
    if (key) stateCounts.set(key, (stateCounts.get(key) ?? 0) + 1);
  }
  const removedHooks = removeCodexFlowLifecycleHookBlocks(rawLines, ownedBlocks, ({ eventName, eventKey, groupIndex, group }) => {
    if (!requested.has(eventName)) return true;
    if (!pending.has(eventName) || group.hooks?.length !== 1) return false;
    const handler = group.hooks[0];
    if (handler?.command !== spec.command || (handler.commandWindows ?? handler.command_windows) !== spec.commandWindows
      || handler.timeout === CODEX_HOOK_PREVIOUS_TIMEOUT_SECONDS)
      return false;
    if ([configPath, stateSourcePath].some((source) => (stateCounts.get(codexHookStateKey(source, eventKey, groupIndex)) ?? 0) > 1))
      return false;
    pending.delete(eventName);
    return true;
  });
  const removedStates = removeCodexFlowLifecycleHookStateBlocks(removedHooks.lines, configPath, removedHooks.stateRefs);
  const lines = removedStates.lines;
  let changed = removedHooks.changed || removedStates.changed;
  if (!pending.size) return { updated: lines.join("\n"), changed };
  const remainingGroups = readCodexLifecycleHookGroups(lines.join("\n"));
  if (!remainingGroups) return { updated: normalized, changed: false };

  const blocks: string[] = [];
  const stateLines: string[] = [];
  for (const eventName of pending) {
    const eventKey = CODEX_LIFECYCLE_HOOK_EVENT_KEYS[eventName];
    const groupIndex = remainingGroups[eventName]?.length ?? 0;
    const hash = computeCodexLifecycleHookTrustedHash(eventName, spec);
    blocks.push(...renderCodexLifecycleHookBlock(eventName, spec), "");
    stateLines.push(`[hooks.state.${JSON.stringify(codexHookStateKey(stateSourcePath, eventKey, groupIndex))}]`);
    if (removedStates.disabledEvents.has(eventKey)) stateLines.push("enabled = false");
    stateLines.push(`trusted_hash = ${JSON.stringify(hash)}`);
    stateLines.push("");
  }

  if (blocks.length > 0) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    if (lines.length > 0) lines.push("");
    lines.push(...blocks);
    lines.push(...stateLines);
    while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
    changed = true;
  }

  return { updated: lines.join("\n"), changed };
}

async function ensureNotificationsAtConfigTarget(
  target: CodexConfigTarget, isActive: () => boolean = () => true,
): Promise<boolean> {
  const configPath = target.path;
  const source = target.source;
  if (!configPath || !isActive())
    return false;
  const support = await probeCodexCliHookSupport(target);
  if (!isActive()) return false;
  let lockLease: CodexConfigLockLease | null = null;
  try {
    lockLease = await acquireCodexConfigLock(configPath);
  } catch (error) {
    try { perfLogger.log(`[codex.config] lock failed path=${configPath} source=${source || "n/a"} error=${String(error)}`); } catch {}
    return false;
  }
  if (!lockLease) {
    try { perfLogger.log(`[codex.config] lock timeout path=${configPath} source=${source || "n/a"}`); } catch {}
    return false;
  }

  try {
    for (let attempt = 0; attempt < CODEX_CONFIG_WRITE_MAX_ATTEMPTS; attempt++) {
      if (!isActive()) return false;
      let snapshot: TextFileSnapshot;
      try {
        snapshot = await readTextFileSnapshot(configPath);
      } catch (error) {
        try { perfLogger.log(`[codex.config] read failed path=${configPath} source=${source || "n/a"} error=${String(error)}`); } catch {}
        return false;
      }
      if (!isActive()) return false;

      const { normalized, newline, bom } = normalizeLineEndings(snapshot.content);
      let updated = normalized;
      let changed = false;
      let notifyReady = false;
      let configMode = support.supportsStop ? "hooks" : "legacy";
      const hookSpec = resolveCodexHookCommandSpec(configPath);
      const installedSupport = support.supportsStop || !hookSpec ? null : detectCodexFlowLifecycleHookSupport(updated, hookSpec);
      if (support.supportsStop || installedSupport?.supportsStop) {
        configMode = support.supportsStop ? "hooks" : "hooks-existing";
        const hookScriptReady = hookSpec ? await ensureCodexHookScript(hookSpec, source) : false;
        notifyReady = hookScriptReady;
        if (!isActive()) return false;
        const notifySpec = resolveCodexNotifyCommandSpec(configPath);
        const existingNotify = readCodexNotificationConfig(updated)?.notify;
        const legacyRuntime = Boolean(support.version && !support.supportsStop);
        if (legacyRuntime) notifyReady = false;
        const managedNotify = Array.isArray(existingNotify) && existingNotify.some((arg) =>
          typeof arg === "string" && [CODEX_NOTIFY_SH_FILENAME, CODEX_NOTIFY_PS1_FILENAME].includes(path.win32.basename(arg)));
        const guardedNotify = managedNotify && existingNotify.includes(CODEX_NOTIFY_LEGACY_ARG);
        // 旧回调只供旧版会话使用，新旧实例共用配置时保留同一份回调。
        if (guardedNotify || (legacyRuntime && (existingNotify === undefined || managedNotify))) {
          if (notifySpec && await ensureCodexNotifyScript(notifySpec, source)) {
            if (legacyRuntime) notifyReady = true;
            const result = updateRootNotifyCommand(updated, [...notifySpec.commandArgv, CODEX_NOTIFY_LEGACY_ARG]);
            updated = result.updated;
            changed = changed || result.changed;
          }
        } else if (!legacyRuntime) {
          const result = removeCodexFlowRootNotifyCommand(updated);
          updated = result.updated;
          changed = changed || result.changed;
        }
        const tuiResult = updateNotificationsSection(updated, legacyRuntime ? undefined : ATTENTION_NOTIFICATIONS);
        updated = tuiResult.updated;
        changed = changed || tuiResult.changed;
        if (hookSpec && hookScriptReady && (support.supportsStop || !support.version)) {
          const hookResult = appendCodexLifecycleHookBlocks(updated, configPath, hookSpec, { ...support, ...installedSupport });
          updated = hookResult.updated;
          changed = changed || hookResult.changed;
        }
      } else {
        const notifySpec = resolveCodexNotifyCommandSpec(configPath);
        const notifyScriptReady = notifySpec ? await ensureCodexNotifyScript(notifySpec, source) : false;
        notifyReady = notifyScriptReady;
        const tuiResult = updateNotificationsSection(updated);
        updated = tuiResult.updated;
        changed = changed || tuiResult.changed;
        if (notifySpec && notifyScriptReady) {
          const notifyResult = updateRootNotifyCommand(updated, notifySpec.commandArgv);
          updated = notifyResult.updated;
          changed = changed || notifyResult.changed;
        }
      }
      if (!changed && snapshot.existed)
        return notifyReady;

      let finalContent = updated;
      if (!finalContent.endsWith("\n"))
        finalContent += "\n";
      const serialized = bom + (newline === "\r\n" ? finalContent.replace(/\n/g, "\r\n") : finalContent);
      if (snapshot.existed && serialized === snapshot.content)
        return notifyReady;
      if (!readCodexNotificationConfig(finalContent)) {
        try { perfLogger.log(`[codex.config] skip invalid TOML update path=${configPath} source=${source || "n/a"}`); } catch {}
        return false;
      }

      try {
        if (!isActive()) return false;
        const writeResult = await replaceTextFileAtomically(configPath, serialized, snapshot);
        if (writeResult === "conflict")
          continue;
        try {
          perfLogger.log(`[codex.config] ensure notifications path=${configPath} source=${source || "n/a"} mode=${configMode} version=${support.version || "n/a"} changed=1`);
        } catch {}
        return notifyReady;
      } catch (error) {
        try { perfLogger.log(`[codex.config] write failed path=${configPath} source=${source || "n/a"} error=${String(error)}`); } catch {}
        return false;
      }
    }
    try { perfLogger.log(`[codex.config] concurrent update retry exhausted path=${configPath} source=${source || "n/a"}`); } catch {}
    return false;
  } finally {
    await releaseCodexConfigLock(lockLease);
  }
}

/** 在已经启动的发行版里配置 Codex 通知，返回通知文件所在目录。 */
export async function ensureStartedWslCodexNotifications(
  distro: string, startupCmd: string, isActive: () => boolean,
): Promise<string> {
  if (!isActive()) return "";
  const home = await getDistroCodexUNCAsync(distro);
  if (home && isActive()) {
    const ready = await ensureNotificationsAtConfigTarget({
      path: path.join(home, "config.toml"), source: `wsl:${distro}`, runtime: "wsl", distro, startupCmd,
    }, isActive);
    if (ready) return home;
  }
  return "";
}

// 同一进程中的本地维护请求直接复用，避免重复写入配置。
let inflight: Promise<void> | null = null;

export async function ensureAllCodexNotifications(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    let codexStartupCmd = "codex";
    try {
      const settingsMod = await import("../settings");
      const cfg = settingsMod.getSettings() as AppSettings;
      codexStartupCmd = resolveProviderStartupCmdFromSettings(cfg, "codex") || "codex";
    } catch {}

    try {
      await ensureNotificationsAtConfigTarget({
        path: path.join(os.homedir(), ".codex", "config.toml"),
        source: "windows", runtime: "windows", startupCmd: codexStartupCmd,
      });
    } catch {}
  })().finally(() => { inflight = null; });
  return inflight;
}
