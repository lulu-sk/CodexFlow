// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { ProviderRuntimeEnv } from "../providers/runtime";
import type { NetworkSettings } from "../settings";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";
import {
  applyClaudeProxyEnvironment, buildClaudePosixCommand, forwardClaudeWslEnvironment,
  getClaudeUpdateEnvironment, getClaudeWslProxyEnvironment, resolveClaudeProxy,
  restoreClaudeProxyEnvironment, type ClaudeProxyResolver,
} from "./launch";

type UpdateResult = "done" | "busy" | "unavailable" | "failed";
type ClaudeUpdateRuntime = ProviderRuntimeEnv & { executable?: "claude" | "claude.exe" | "claude.cmd" };
const UPDATE_TIMEOUT_MS = 615_000;
const RETRY_MS: Record<UpdateResult, number> = {
  done: 24 * 60 * 60_000,
  busy: 5 * 60_000,
  unavailable: 60 * 60_000,
  failed: 60 * 60_000,
};

const WINDOWS_UPDATE = [
  "$ErrorActionPreference = 'Stop'",
  "if (Get-Process -Name claude -ErrorAction SilentlyContinue) { exit 75 }",
  "$claude = Get-Command $cfExecutable -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1",
  "if (!$claude) { exit 127 }",
  "$target = (Get-Item -LiteralPath $claude.Source).Target",
  "if ((@($claude.Source) + @($target) -join ' ') -match '[\\\\/]WinGet[\\\\/]Packages[\\\\/]Anthropic\\.ClaudeCode_(?:Microsoft\\.)?WinGet\\.Source_') {",
  "  $winget = Get-Command winget.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1",
  "  if (!$winget) { exit 127 }",
  "  $proxyArgs = @()",
  "  if ($env:NO_PROXY -eq '*') { $proxyArgs = @('--no-proxy') }",
  "  elseif (!$env:NO_PROXY -and $env:HTTPS_PROXY -and !([uri]$env:HTTPS_PROXY).UserInfo) { $proxyArgs = @('--proxy', $env:HTTPS_PROXY) }",
  "  & $winget.Source upgrade --id Anthropic.ClaudeCode --exact --source winget --scope user --silent --disable-interactivity @proxyArgs",
  "  if ($LASTEXITCODE -eq -1978335189) { exit 0 }", // WinGet：没有适用的升级。
  "} else {",
  "  & $claude.Source update",
  "}",
  "exit $LASTEXITCODE",
].join("\n");

const POSIX_UPDATE = [
  'cd -- "$HOME" || exit 127',
  'cf_update_flags="${DISABLE_UPDATES:-}:${DISABLE_AUTOUPDATER:-}"',
  'if [[ ":$cf_update_flags:" =~ :(1|[Tt][Rr][Uu][Ee]|[Yy][Ee][Ss]|[Oo][Nn]): ]]',
  "then exit 0",
  "fi",
  "if command -v pgrep >/dev/null && pgrep -x claude >/dev/null",
  "then exit 75",
  "fi",
  'cf_claude=$(type -P claude) || exit 127',
  'cf_real=$(realpath "$cf_claude" 2>/dev/null || readlink "$cf_claude" 2>/dev/null || printf "%s" "$cf_claude")',
  'if [[ "$cf_real" == */Caskroom/claude-code/* || "$cf_real" == */Caskroom/claude-code@latest/* ]]',
  "then",
  "  command -v brew >/dev/null || exit 127",
  "  cf_cask=claude-code",
  '  [[ "$cf_real" != */Caskroom/claude-code@latest/* ]] || cf_cask=claude-code@latest',
  "  export HOMEBREW_NO_ANALYTICS=1",
  '  set -- "$(type -P brew)" upgrade --cask "$cf_cask"',
  "else",
  '  set -- "$cf_claude" update',
  "fi",
].join("\n");

/** 按安装所在的系统执行官方更新，隔离代理和上报配置并限制执行时间。 */
export async function runClaudeUpdate(
  runtime: ClaudeUpdateRuntime, network: NetworkSettings | undefined, resolveSystemProxy: ClaudeProxyResolver,
): Promise<UpdateResult> {
  const windows = process.platform === "win32";
  const wsl = windows && runtime.terminal === "wsl";
  const base = restoreClaudeProxyEnvironment(process.env);
  const env = windows && !wsl ? await refreshWindowsEnvironment(base) : base;
  if (!wsl && Object.entries(env).some(([key, value]) =>
    /^(DISABLE_UPDATES|DISABLE_AUTOUPDATER)$/i.test(key) && /^(1|true|yes|on)$/i.test(value || ""))) return "done";
  const plan = await resolveClaudeProxy(network, env, wsl, resolveSystemProxy, true);
  const cwd = os.homedir();
  let file: string;
  let args: string[];
  let childEnv: NodeJS.ProcessEnv;
  if (wsl) {
    file = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "wsl.exe");
    const script = buildClaudePosixCommand(POSIX_UPDATE + '\ncommand -v timeout >/dev/null || exit 127\nexec timeout -k 5s 600s "$@"', "update", plan);
    args = [...(runtime.distro ? ["-d", runtime.distro] : []), "--cd", "~", "--exec", "/bin/bash", "-lc", script];
    childEnv = forwardClaudeWslEnvironment(env, getClaudeWslProxyEnvironment(plan));
  } else {
    file = windows
      ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : "/bin/bash";
    const executable = runtime.executable === "claude.exe" || runtime.executable === "claude.cmd" ? runtime.executable : "claude";
    const windowsScript = "$cfExecutable = '" + executable + "'\n" + WINDOWS_UPDATE;
    args = windows
      ? ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(windowsScript, "utf16le").toString("base64")]
      : ["-lc", POSIX_UPDATE + '\nexec "$@"'];
    childEnv = getClaudeUpdateEnvironment(applyClaudeProxyEnvironment(env, plan, windows));
  }
  return await new Promise((resolve) => {
    execFile(file, args, { cwd, env: childEnv, timeout: UPDATE_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true }, (error) => {
      resolve(!error ? "done" : error.code === 75 ? "busy" : error.code === 127 || error.code === "ENOENT" ? "unavailable" : "failed");
    });
  });
}

/** PowerShell 和 CMD 共享 Windows 安装，WSL 按发行版分别计时。 */
export function getClaudeUpdateRuntimeKey(runtime: ProviderRuntimeEnv): string {
  return process.platform === "win32" && runtime.terminal === "wsl" ? "wsl:" + (runtime.distro || "").toLowerCase() : "native";
}

/** 每个安装环境单独限频，同一进程内不会并发运行更新。 */
export function createClaudeUpdateScheduler(run: (runtime: ClaudeUpdateRuntime) => Promise<UpdateResult>, now = Date.now) {
  const nextAttempts = new Map<string, number>();
  let running = false;
  /** 只在到期时启动一次；忙碌或失败会在稍后再检查。 */
  return async (runtime: ClaudeUpdateRuntime): Promise<UpdateResult | undefined> => {
    const key = getClaudeUpdateRuntimeKey(runtime);
    if (running || (nextAttempts.get(key) ?? 0) > now()) return;
    running = true;
    try {
      const result = await run(runtime).catch((): UpdateResult => "failed");
      nextAttempts.set(key, now() + RETRY_MS[result]);
      return result;
    } finally {
      running = false;
    }
  };
}
