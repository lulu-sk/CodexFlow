// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { quoteShArg } from "./codex/config";
import { DEFAULT_BILLING_BASE_URL } from "./grok/usage";
import { CODEX_AUTH_VARIABLES, wslEnvProbe, type WslLoginGuard } from "./providers/usageAuth";
import { buildWslLoginProbe } from "./providers/wslLogin";
import { quoteWindowsNativeArgument } from "./shells";

/** 引用 PowerShell 单引号字符串。 */
function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** 在交互外壳加载配置后，用登录程序实际继承的目录和鉴权变量复核放行条件。 */
function loginProbe(codexPath?: string, grok?: { home: string; file: string }, guard?: WslLoginGuard) {
  /** 路径转换失败也要停止，不能把空结果当成匹配。 */
  const samePath = (expression: string, expected: string) =>
    `dir=$(wslpath -w "${expression}") && [ "$dir" = ${quoteShArg(expected)} ]`;
  const checks = grok ? [
    samePath('${GROK_HOME:-$HOME/.grok}', grok.home),
    samePath('${GROK_AUTH_PATH:-${GROK_HOME:-$HOME/.grok}/auth.json}', grok.file),
    '[ -z "${XAI_API_KEY:-}${GROK_API_KEY:-}${CURSOR_API_KEY:-}${GROK_OIDC_ISSUER:-}${GROK_OIDC_CLIENT_ID:-}${CURSOR_AUTH_TOKEN:-}" ]',
    '[ -z "${GROK_CLI_CHAT_PROXY_BASE_URL:-}" ] || [ "${GROK_CLI_CHAT_PROXY_BASE_URL%/}" = ' + quoteShArg(DEFAULT_BILLING_BASE_URL) + ' ]',
  ] : codexPath ? [
    samePath('${CODEX_HOME:-$HOME/.codex}/auth.json', codexPath),
    '[ -z "' + CODEX_AUTH_VARIABLES.map(name => '${' + name + ':-}').join("") + '" ]',
  ] : guard ? [
    samePath(guard.homeExpression, guard.home),
    `[ "$(${guard.variables.map(wslEnvProbe).join("\n")})" = ${quoteShArg(guard.present.join("\n"))} ]`,
  ] : [];
  return checks.length ? buildWslLoginProbe(checks.join(" || exit 1\n")) : "";
}

/** 用 Windows 本地文件握手，记录终端里的实际 wsl.exe PID 并在首条命令前安装通知。 */
export async function createWslExternalConsole(
  wslExe: string, wslArgs: string[], cdCommand: string, startupCmd: string, useCodexNotifications: boolean,
  codexLoginAuthPath?: string, grokLogin?: { home: string; file: string }, loginGuard?: WslLoginGuard,
) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-wsl-"));
  const pidFile = path.join(folder, "pid");
  const readyFile = path.join(folder, "ready");
  const startFile = path.join(folder, "start");
  const legacyFile = path.join(folder, "start-legacy");
  const failedFile = path.join(folder, "failed");
  const tabId = `wsl-external-${randomUUID()}`;
  const probe = loginProbe(codexLoginAuthPath, grokLogin, loginGuard);
  const waitForRelease = useCodexNotifications || !!probe;
  const shell = [
    cdCommand,
    `cf_gate=$(wslpath -u ${quoteShArg(folder)}) || cf_gate=`,
    ...(waitForRelease ? ["cf_ready=0"] : []),
    'if [ -n "$cf_gate" ]',
    'then',
    '  printf "%s" "$WSL_DISTRO_NAME" > "$cf_gate/ready"',
    ...(waitForRelease ? [
      "  for cf_attempt in {1..100}",
      "  do",
      ...(useCodexNotifications ? [
        '    if [ -f "$cf_gate/start-legacy" ]',
        "    then",
        "      export CODEXFLOW_NOTIFY_LEGACY=1",
        "      cf_ready=1",
        "      break",
        '    elif [ -f "$cf_gate/start" ]',
        "    then",
        "      unset CODEXFLOW_NOTIFY_LEGACY",
      ] : ['    if [ -f "$cf_gate/start" ]', "    then"]),
      "      cf_ready=1",
      "      break",
      '    elif [ -f "$cf_gate/failed" ]',
      "    then",
      "      break",
      "    fi",
      "    sleep 0.25",
      "  done",
    ] : []),
    ...(useCodexNotifications ? [
      `  export CODEXFLOW_NOTIFY_TAB_ID=${quoteShArg(tabId)}`,
      "  export CODEXFLOW_NOTIFY_PROVIDER_ID=codex",
      `  if CODEXFLOW_NOTIFY_DIR=$(wslpath -u ${quoteShArg(path.join(os.homedir(), ".codex"))})`,
      "  then export CODEXFLOW_NOTIFY_DIR",
      "  else cf_ready=0",
      "  fi",
    ] : []),
    "fi",
    ...(useCodexNotifications ? [
      'if [ "$cf_ready" = 0 ]',
      "then",
      "  printf '%s\\n' 'CodexFlow: notification setup failed. Start Codex manually.' >&2",
      "  exec bash",
      "fi",
    ] : []),
    ...(probe ? [
      'if [ "$cf_ready" != 1 ] || ! ' + probe,
      "then",
      "  printf '%s\\n' 'CodexFlow: login environment changed. Refresh accounts and retry.' >&2",
      "  exec bash || exit 1",
      "fi",
    ] : []),
    startupCmd,
    "exec bash",
  ].join("\n");
  const nativeArgs = [...wslArgs, "--", "bash", "-lic", shell].map(quoteWindowsNativeArgument).join(" ");
  const script = [
    `$child = Start-Process -FilePath ${quotePowerShell(wslExe)} -ArgumentList ${quotePowerShell(nativeArgs)} -NoNewWindow -PassThru`,
    `[IO.File]::WriteAllText(${quotePowerShell(pidFile)}, [string]$child.Id)`,
    "$child.WaitForExit()",
  ].join("\n");
  const launcherArgs = ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
  let pid = 0;
  let cleanup: NodeJS.Timeout | undefined;

  /** 只检查 Windows 进程，关闭窗口后也不会访问 WSL 共享路径。 */
  const isActive = () => {
    if (pid <= 0) return false;
    try { process.kill(pid, 0); return true; } catch { return false; }
  };

  /** 清理这次握手使用的本地文件。 */
  async function dispose(): Promise<void> {
    clearInterval(cleanup);
    pid = 0;
    await Promise.allSettled([pidFile, readyFile, startFile, legacyFile, failedFile].map((file) => fs.unlink(file)));
    await fs.rmdir(folder).catch(() => {});
  }

  /** 等 shell 进入发行版后才执行主进程初始化。 */
  async function waitUntilReady(): Promise<string> {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (!pid) pid = Number(await fs.readFile(pidFile, "utf8").catch(() => "")) || 0;
      if (pid && !isActive()) break;
      const distro = (await fs.readFile(readyFile, "utf8").catch(() => "")).trim();
      if (distro && isActive()) {
        cleanup = setInterval(() => {
          if (isActive()) return;
          void dispose();
        }, 1_000);
        cleanup.unref();
        return distro;
      }
      await delay(200, undefined, { ref: false });
    }
    await dispose();
    return "";
  }

  /** 主进程复核后放行命令，Codex 另需传递旧版回调开关。 */
  async function release(legacy: string | null): Promise<void> {
    if (isActive()) await fs.writeFile(legacy === null ? failedFile : legacy === "1" ? legacyFile : startFile, "", "utf8");
  }

  return { launcherArgs, isActive, waitUntilReady, release, dispose };
}
