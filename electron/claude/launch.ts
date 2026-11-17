// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { NetworkSettings } from "../settings";
import type { TerminalMode } from "../shells";

const PROXY_KEYS = ["https_proxy", "HTTPS_PROXY", "http_proxy", "HTTP_PROXY"] as const;
const APP_PROXY_KEYS = new Set(["codexflow_proxy", "https_proxy", "http_proxy", "no_proxy"]);
const inheritedAppProxy = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => APP_PROXY_KEYS.has(key.toLowerCase())));
const REPORTING_ENV = { DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1" } as const;
const PRIVATE_SESSION_ENV = {
  ...REPORTING_ENV,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_FEEDBACK_COMMAND: "1",
  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY: "1",
} as const;
const WSL_PROXY = "CODEXFLOW_CC_PROXY";
const WSL_NO_PROXY = "CODEXFLOW_CC_NO_PROXY";

export type ClaudeProxyResolver = (url: string) => Promise<string | null>;

/** 去掉主进程给 Codex 写入的代理值，恢复 CodexFlow 启动前继承的值。 */
export function restoreClaudeProxyEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const key of Object.keys(env)) {
    if (APP_PROXY_KEYS.has(key.toLowerCase())) delete env[key];
  }
  return { ...env, ...inheritedAppProxy };
}

/** Claude Code 只接受 HTTP 或 HTTPS 代理地址。 */
function normalizeHttpProxy(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const url = new URL(raw.trim());
    if ((url.protocol === "http:" || url.protocol === "https:") && url.hostname
      && url.pathname === "/" && !url.search && !url.hash) return url.href;
  } catch {}
  return undefined;
}

/** 按 Chromium 的顺序使用第一个可支持的代理，遇到直连就停止。 */
export function selectClaudeSystemProxy(spec: string | null): string | undefined {
  for (const raw of (spec || "").split(";")) {
    const token = raw.trim();
    if (/^DIRECT$/i.test(token)) return undefined;
    const match = /^(PROXY|HTTPS?)\s+(\S+)$/i.exec(token);
    const proxy = match && normalizeHttpProxy((match[1].toUpperCase() === "HTTPS" ? "https://" : "http://") + match[2]);
    if (proxy) return proxy;
  }
  return undefined;
}

/** 使用当前服务地址查询系统代理，未配置网关时使用官方接口。 */
function claudeApiTarget(base: NodeJS.ProcessEnv): string {
  try {
    const url = new URL(base.ANTHROPIC_BASE_URL?.trim() || "");
    if (url.protocol === "https:" || url.protocol === "http:") {
      url.username = "";
      url.password = "";
      url.search = "";
      url.hash = "";
      return url.href;
    }
  } catch {}
  return "https://api.anthropic.com/v1/messages";
}

/** 为子进程选代理；WSL 的环境变量留给发行版内的 shell 优先处理。 */
export async function resolveClaudeProxy(
  network: NetworkSettings | undefined,
  base: NodeJS.ProcessEnv,
  wsl: boolean,
  resolveSystemProxy: ClaudeProxyResolver,
  update = false,
): Promise<{ proxy?: string; noProxy?: string; disabled: boolean; custom: boolean }> {
  const disabled = network?.proxyEnabled === false || network?.terminalProxyEnabled === false;
  const custom = network?.proxyMode === "custom";
  if (disabled) return { disabled, custom };
  const noProxy = (typeof network?.noProxy === "string" ? network.noProxy.trim() : "")
    || (!wsl ? (base.no_proxy || base.NO_PROXY)?.trim() : undefined);
  const proxy = custom
    ? normalizeHttpProxy(network?.proxyUrl)
    : (!wsl ? PROXY_KEYS.map((key) => normalizeHttpProxy(base[key])).find(Boolean) : undefined)
      || selectClaudeSystemProxy(await resolveSystemProxy(update ? "https://downloads.claude.ai/" : claudeApiTarget(wsl ? {} : base)));
  return { proxy, noProxy, disabled, custom };
}

/** 在保留其它终端环境的同时，按 Claude Code 支持的方式覆盖代理。 */
export function applyClaudeProxyEnvironment(
  env: NodeJS.ProcessEnv, plan: Awaited<ReturnType<typeof resolveClaudeProxy>>, windows: boolean,
): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of Object.keys(next)) {
    const lower = key.toLowerCase();
    if (((lower === "http_proxy" || lower === "https_proxy") && (plan.disabled || plan.proxy || !normalizeHttpProxy(next[key])))
      || (plan.disabled && lower === "all_proxy")
      || ((plan.disabled || plan.noProxy) && lower === "no_proxy")) delete next[key];
  }
  if (plan.proxy) {
    next.HTTP_PROXY = next.HTTPS_PROXY = plan.proxy;
    if (!windows) next.http_proxy = next.https_proxy = plan.proxy;
  }
  if (plan.noProxy || plan.disabled) {
    next.NO_PROXY = plan.disabled ? "*" : plan.noProxy;
    if (!windows) next.no_proxy = next.NO_PROXY;
  }
  return next;
}

/** 准备需要跨 Windows 和 WSL 边界传送的值；凭据只出现在环境里。 */
export function getClaudeWslProxyEnvironment(plan: Awaited<ReturnType<typeof resolveClaudeProxy>>): Record<string, string> {
  const extra: Record<string, string> = {};
  if (plan.proxy) extra[WSL_PROXY] = plan.proxy;
  if (plan.noProxy) extra[WSL_NO_PROXY] = plan.noProxy;
  return extra;
}

/** 将新增键加入 WSLENV，同时保留其他进程已配置的转发规则。 */
export function forwardClaudeWslEnvironment(env: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  const keys = new Set(Object.keys(extra));
  if (keys.size === 0) return env;
  const entries = (env.WSLENV || "").split(":").filter(Boolean);
  return {
    ...env, ...extra,
    WSLENV: [...entries.filter((entry) => !keys.has(entry.split("/")[0])), ...[...keys].map((key) => key + "/u")].join(":"),
  };
}

/** 为 POSIX 子 shell 组装代理与隐私变量，保留调用方原来的 shell 环境。 */
export function buildClaudePosixCommand(
  command: string, privacy: "session" | "update" | "off", plan?: Awaited<ReturnType<typeof resolveClaudeProxy>>,
): string {
  const lines: string[] = [];
  if (plan?.disabled) {
    lines.push("unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy",
      "export NO_PROXY='*' no_proxy='*'");
  } else if (plan) {
    if (plan.proxy) {
      const useProxy = 'export HTTP_PROXY="$' + WSL_PROXY + '" HTTPS_PROXY="$' + WSL_PROXY + '"'
        + ' http_proxy="$' + WSL_PROXY + '" https_proxy="$' + WSL_PROXY + '"';
      if (plan.custom) lines.push('[[ -z "$' + WSL_PROXY + '" ]] || ' + useProxy);
      else {
        const host = new URL(plan.proxy).hostname;
        // Windows 的回环代理只有在镜像网络中才与 WSL 共用。
        if (host === "localhost" || host === "[::1]" || host.startsWith("127."))
          lines.push('[[ $(wslinfo --networking-mode 2>/dev/null) == mirrored ]] || unset ' + WSL_PROXY);
        lines.push(
          'cf_proxy="${https_proxy:-${HTTPS_PROXY:-${http_proxy:-${HTTP_PROXY:-}}}}"',
          'if [[ -n "$' + WSL_PROXY + '" && ! "${cf_proxy,,}" =~ ^https?://'
            + (privacy === "update" ? "" : ' && -z "${ANTHROPIC_BASE_URL:-}"') + ' ]]',
          "then " + useProxy,
          "fi",
          "unset cf_proxy",
        );
      }
    }
    if (plan.noProxy) lines.push('[[ -z "$' + WSL_NO_PROXY + '" ]] || export NO_PROXY="$' + WSL_NO_PROXY + '" no_proxy="$' + WSL_NO_PROXY + '"');
    if (plan.proxy || plan.noProxy) lines.push("unset " + WSL_PROXY + " " + WSL_NO_PROXY);
  }
  if (privacy !== "off") {
    const env = privacy === "session" ? PRIVATE_SESSION_ENV : REPORTING_ENV;
    lines.push("export " + Object.entries(env).map(([key, value]) => key + "=" + value).join(" ") + " || exit 1");
  }
  return lines.length ? ["(", ...lines, command, ")"].join("\n") : command;
}

/** 仅在这次启动期间设置隐私变量，兼容 PowerShell 和 CMD 的自定义命令。 */
export function buildClaudeWindowsCommand(command: string, terminal: TerminalMode, privacy: boolean): string {
  if (!command || !privacy) return command;
  const names = Object.keys(PRIVATE_SESSION_ENV);
  if (terminal !== "cmd") {
    const keys = names.map((key) => "'" + key + "'").join(",");
    return "& { $cfSaved = @{}; foreach ($cfKey in " + keys + ") { $cfSaved[$cfKey] = [Environment]::GetEnvironmentVariable($cfKey) }; "
      + "try { " + names.map((key) => "$env:" + key + "='1'").join("; ") + "; " + command
      + " } finally { foreach ($cfKey in $cfSaved.Keys) { if ($null -eq $cfSaved[$cfKey]) { [Environment]::SetEnvironmentVariable($cfKey, [NullString]::Value, 'Process') } "
      + "else { [Environment]::SetEnvironmentVariable($cfKey, $cfSaved[$cfKey], 'Process') } } } }";
  }
  if (/^[A-Za-z0-9_.:/\\-]+(?: +[A-Za-z0-9_.:/\\-]+)*$/.test(command)) {
    const prefix = names.map((key) => "set " + key + "=1").join("&");
    return '"%SystemRoot%\\System32\\cmd.exe" /d /v:off /s /c "' + prefix + "&" + command + '"';
  }
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    "$ErrorActionPreference = 'Stop'",
    "$cfStart = [System.Diagnostics.ProcessStartInfo]::new()",
    "$cfStart.FileName = [IO.Path]::Combine([Environment]::SystemDirectory, 'cmd.exe')",
    "$cfStart.UseShellExecute = $false",
    "$cfStart.Arguments = '/d /v:off /s /c \"" + command.replace(/'/g, "''") + "\"'",
    ...names.map((key) => "$env:" + key + " = '1'"),
    "$cfChild = [Diagnostics.Process]::Start($cfStart)",
    "$cfChild.WaitForExit()",
    "exit $cfChild.ExitCode",
  ].join("\n");
  return "%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -NoLogo -NoProfile -EncodedCommand "
    + Buffer.from(script, "utf16le").toString("base64");
}

/** 仅给更新子进程禁用上报，允许官方命令联网下载更新。 */
export function getClaudeUpdateEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env };
  for (const key of Object.keys(next)) {
    if (Object.keys(REPORTING_ENV).includes(key.toUpperCase())) delete next[key];
  }
  return { ...next, ...REPORTING_ENV };
}

/** 生成内置或外部 Claude 终端使用的命令及独立环境。 */
export async function prepareClaudeLaunch(args: {
  command: string;
  terminal: TerminalMode;
  env: NodeJS.ProcessEnv;
  network?: NetworkSettings;
  privacy: boolean;
  resolveSystemProxy: ClaudeProxyResolver;
}): Promise<{ startupCmd: string; env: NodeJS.ProcessEnv }> {
  const windows = process.platform === "win32";
  const wsl = windows && args.terminal === "wsl";
  const plan = await resolveClaudeProxy(args.network, args.env, wsl, args.resolveSystemProxy);
  if (wsl) return {
    startupCmd: buildClaudePosixCommand(args.command, args.privacy ? "session" : "off", plan),
    env: forwardClaudeWslEnvironment(args.env, getClaudeWslProxyEnvironment(plan)),
  };
  return {
    startupCmd: windows
      ? buildClaudeWindowsCommand(args.command, args.terminal, args.privacy)
      : buildClaudePosixCommand(args.command, args.privacy ? "session" : "off"),
    env: applyClaudeProxyEnvironment(args.env, plan, windows),
  };
}
