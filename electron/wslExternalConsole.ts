// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { quoteShArg } from "./codex/config";
import { quoteWindowsNativeArgument } from "./shells";

/** 引用 PowerShell 单引号字符串。 */
function quotePowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/** 用 Windows 本地文件握手，记录终端里的实际 wsl.exe PID 并在首条命令前安装通知。 */
export async function createWslExternalConsole(
  wslExe: string, wslArgs: string[], cdCommand: string, startupCmd: string, useCodexNotifications: boolean,
) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-wsl-"));
  const pidFile = path.join(folder, "pid");
  const readyFile = path.join(folder, "ready");
  const startFile = path.join(folder, "start");
  const legacyFile = path.join(folder, "start-legacy");
  const failedFile = path.join(folder, "failed");
  const tabId = `wsl-external-${randomUUID()}`;
  const shell = [
    cdCommand,
    `cf_gate=$(wslpath -u ${quoteShArg(folder)}) || cf_gate=`,
    ...(useCodexNotifications ? ["cf_ready=0"] : []),
    'if [ -n "$cf_gate" ]',
    'then',
    '  printf "%s" "$WSL_DISTRO_NAME" > "$cf_gate/ready"',
    ...(useCodexNotifications ? [
      "  for cf_attempt in {1..100}",
      "  do",
      '    if [ -f "$cf_gate/start-legacy" ]',
      "    then",
      "      export CODEXFLOW_NOTIFY_LEGACY=1",
      "      cf_ready=1",
      "      break",
      '    elif [ -f "$cf_gate/start" ]',
      "    then",
      "      unset CODEXFLOW_NOTIFY_LEGACY",
      "      cf_ready=1",
      "      break",
      '    elif [ -f "$cf_gate/failed" ]',
      "    then",
      "      break",
      "    fi",
      "    sleep 0.25",
      "  done",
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

  /** 通知配置和读取偏移就绪后放行 Codex，并传递旧版回调所需的开关。 */
  async function release(legacy: string | null): Promise<void> {
    if (isActive()) await fs.writeFile(legacy === null ? failedFile : legacy === "1" ? legacyFile : startFile, "", "utf8");
  }

  return { launcherArgs, isActive, waitUntilReady, release, dispose };
}
