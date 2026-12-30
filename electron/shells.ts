// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import { execFile } from "node:child_process";
import { withProbeTimeout } from "./probeTimeout.js";

export type TerminalMode = "wsl" | "windows" | "pwsh" | "cmd";

export type WindowsShellKind = "powershell" | "pwsh" | "cmd";

export type WindowsShellResolution = {
  command: string;
  kind: WindowsShellKind;
};

// 直接运行 npm 清单声明的入口，避免批处理再次展开提示词中的环境变量和双引号。
const geminiLauncher = [
  "& {",
  "  $app = (Get-Command gemini -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source;",
  "  $dir = Split-Path -LiteralPath $app;",
  "  $pkg = Join-Path $dir 'node_modules/@google/gemini-cli';",
  "  $manifest = Join-Path $pkg 'package.json';",
  "  if ($app -like '*.cmd' -and [IO.File]::Exists($manifest)) {",
  "    $bin = ([IO.File]::ReadAllText($manifest) | ConvertFrom-Json).bin;",
  "    if ($bin -isnot [string]) { $bin = $bin.gemini };",
  "    $args = @((Join-Path $pkg $bin)) + $args;",
  "    $app = Join-Path $dir 'node.exe';",
  "    if (![IO.File]::Exists($app)) { $app = 'node.exe' }",
  "  } elseif ($app -match '\\.(cmd|bat)$' -and $args -match '[%\"&|<>^!\\r\\n]') {",
  "    $app = [IO.Path]::ChangeExtension($app, 'ps1');",
  "  };",
  // 旧版 PowerShell 会拆开整句带引号的参数，显式包裹并转义内部双引号和末尾反斜杠。
  "  if ($app -like '*.exe' -and (Get-Variable PSNativeCommandArgumentPassing -ValueOnly -ErrorAction Ignore) -notin 'Standard','Windows') {",
  "    $args = @(foreach ($arg in $args) { '\"' + ($arg -replace '(\\\\*)\"', '$1$1\"\"' -replace '(\\\\+)$', '$1$1') + '\"' })",
  "  };",
  "  & $app @args",
  "}",
].join(" ");

/** 只替换内置 Gemini 的命令名，保留自定义路径和 PowerShell 参数表达式。 */
export function geminiPowerShellCommand(command: string): string {
  return command.replace(/^(?:gemini|& 'gemini')(?=\s|$)/, () => geminiLauncher);
}

export function normalizeTerminal(raw: unknown): TerminalMode {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (v === "pwsh") return "pwsh";
  if (v === "cmd") return "cmd";
  if (v === "windows") return "windows";
  return "wsl";
}

/** 为 Windows 原生进程保留参数边界；普通选项不能强制加引号。 */
export function quoteWindowsNativeArgument(value: string): string {
  if (value && !/[\s"]/.test(value)) return value;
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

const PWSH_CACHE_TTL_MS = 10_000;
const PWSH_RETRY_DELAY_MS = 2_000;
const PWSH_CANDIDATES = [
  "C:\\Program Files\\PowerShell\\7\\pwsh.exe",
  "C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe",
];
let cachedPwsh: string | null = null;
let cachedPwshCheckedAt = 0;
let pwshRefreshPromise: Promise<string | null> | null = null;
let lastPwshFailure: { error: unknown; retryAt: number } | null = null;

/** 进程终止与查询等待使用同一时限。 */
function execFileAsync(file: string, args: string[]): Promise<string> {
  const timeout = 1_500;
  return withProbeTimeout(new Promise<string>((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: "utf8", windowsHide: true, timeout },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(String(stdout || ""));
      },
    );
  }), timeout);
}

function setPwshCache(value: string | null): string | null {
  cachedPwsh = value;
  cachedPwshCheckedAt = Date.now();
  return value;
}

function cacheFresh(): boolean {
  return cachedPwshCheckedAt > 0 && Date.now() - cachedPwshCheckedAt < PWSH_CACHE_TTL_MS;
}

/** 为有独立超时预算的调用方提供已知路径，不启动额外进程。 */
export function getKnownPwshExecutable(): string | null {
  if (cacheFresh()) return cachedPwsh;
  for (const candidate of PWSH_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) {
        return setPwshCache(candidate);
      }
    } catch {}
  }
  return null;
}

async function refreshPwshCache(): Promise<string | null> {
  if (pwshRefreshPromise) return pwshRefreshPromise;
  if (lastPwshFailure && Date.now() < lastPwshFailure.retryAt) throw lastPwshFailure.error;
  lastPwshFailure = null;
  pwshRefreshPromise = (async () => {
    try {
      const out = await execFileAsync("where.exe", ["pwsh.exe"]);
      const hit = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (hit) return setPwshCache(hit);
      throw new Error("where.exe returned no path for pwsh.exe");
    } catch (error) {
      // where 只有正常退出且返回 1 才表示未找到；超时或启动失败留给下次重试。
      const failure = error as { code?: number; killed?: boolean; signal?: string };
      if (failure.code === 1 && !failure.killed && !failure.signal) return setPwshCache(null);
      lastPwshFailure = { error, retryAt: Date.now() + PWSH_RETRY_DELAY_MS };
      throw error;
    }
  })().finally(() => {
    pwshRefreshPromise = null;
  });
  return pwshRefreshPromise;
}

/** 安装完成后让终端选择立即重新探测 PowerShell。 */
export function invalidatePwshCache(): void {
  cachedPwshCheckedAt = 0;
  lastPwshFailure = null;
}

export async function detectPwshExecutable(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  if (cacheFresh()) return cachedPwsh;
  const fast = getKnownPwshExecutable();
  if (fast) return fast;
  return await refreshPwshCache();
}

export async function hasPwsh(): Promise<boolean> {
  const hit = await detectPwshExecutable();
  return !!hit;
}

/**
 * 选择当前平台可见的 Windows 终端环境。
 */
export async function pickVisibleWindowsTerminalMode(): Promise<TerminalMode> {
  if (process.platform === "win32" && await hasPwsh().catch(() => false))
    return "pwsh";
  return "windows";
}

/** 启动前等待路径查询；探测没有结论时按用户选择直接启动 pwsh.exe。 */
export async function resolveWindowsShell(mode: "windows" | "pwsh" | "cmd"): Promise<WindowsShellResolution> {
  if (mode === "cmd") {
    return { command: "cmd.exe", kind: "cmd" };
  }
  if (mode === "pwsh") {
    const command = await detectPwshExecutable().catch(() => "pwsh.exe");
    if (command) return { command, kind: "pwsh" };
  }
  return { command: "powershell.exe", kind: "powershell" };
}

