// SPDX-License-Identifier: Apache-2.0

import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { quoteShArg } from "../codex/config";
import type { ProviderRuntimeEnv } from "../providers/runtime";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";
import { execInWslAsync, uncToWsl } from "../wsl";

type Run = (args: string[], timeout: number) => Promise<string | null>;
type Action = "usage" | "refresh" | "whoami";

/** 从用户目录直接启动官方程序，不经过项目目录、命令解释器或自定义启动命令。 */
async function nativeRunner(home: string, authPath: string): Promise<Run | null> {
  for (const value of [home, authPath]) {
    if (!path.isAbsolute(value) || /^[\\/]{2}/.test(value) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(value))) return null;
  }
  const env = { ...await refreshWindowsEnvironment(process.env) };
  // Windows 以大小写不敏感的方式选取同名变量，避免子进程读回其他登录或改用密钥。
  for (const key of Object.keys(env)) {
    if (/^(?:GROK_HOME|GROK_AUTH_PATH|XAI_API_KEY|GROK_API_KEY|CURSOR_API_KEY|NO_COLOR)$/i.test(key)) delete env[key];
  }
  Object.assign(env, { GROK_HOME: home, GROK_AUTH_PATH: authPath, NO_COLOR: "1" });
  return (args, timeout) => new Promise(resolve => {
    const child = execFile(process.platform === "win32" ? "grok.exe" : "grok", args, {
      cwd: os.homedir(), env, encoding: "utf8", timeout, maxBuffer: 512 * 1024, windowsHide: true, shell: false,
    }, (error, stdout) => resolve(error ? null : stdout.trim()));
    child.stdin?.end();
  });
}

/** 在凭据所属的发行版内运行。内部限时负责结束 Linux 子进程，外层限时覆盖 WSL 启动。 */
function wslRunner(distro: string, home: string, authPath: string): Run {
  const script = [
    'cd "$HOME" || exit 1',
    "unset XAI_API_KEY GROK_API_KEY CURSOR_API_KEY",
    `export GROK_HOME=${quoteShArg(home)} GROK_AUTH_PATH=${quoteShArg(authPath)} NO_COLOR=1`,
  ].join("\n");
  return (args, timeout) => execInWslAsync(distro,
    `${script}\nexec /usr/bin/timeout -k 1s ${timeout / 1000}s grok ${args.map(quoteShArg).join(" ")} </dev/null`,
    { timeoutMs: timeout + 2000 });
}

/** 旧版会把未知子命令当成用户提问。只认帮助中的命令列表，忽略选项说明和示例。 */
function commandArgs(help: string, action: Action, home: string): string[] | null {
  const text = stripVTControlCharacters(help);
  const commands = new Set<string>();
  const section = text.split(/^[ \t]*Commands:[ \t]*\r?$/im)[1];
  if (!section) return null;
  for (const line of section.split(/\r?\n/)) {
    if (/^\S/.test(line)) break;
    const name = line.trim().split(/\s+/, 1)[0];
    if (name) commands.add(name);
  }
  if (action === "usage") return commands.has("usage") ? ["usage", "--json"] : null;
  if (action === "whoami") return commands.has("whoami") ? ["whoami", "--format", "json"] : null;
  const args = commands.has("models") ? ["models"] : commands.has("sessions") ? ["sessions", "list"] : null;
  // 续期使用传入目录下的独立连接，避免备用登录复用当前账号的后台。
  if (args && /^[ \t]+--leader-socket(?:\s|=)/m.test(text)) args.push("--leader-socket", home + "/leader-cf-refresh.sock");
  return args;
}

/** 查询仅供当前登录使用。续期不返回模型或会话内容，由调用方重新读取并核验凭据。 */
export async function runGrokCli(
  env: ProviderRuntimeEnv, action: Action, home: string, authPath: string,
  beforeRun?: () => Promise<void>,
): Promise<string | null | undefined> {
  let run: Run | null;
  let args: string[] | null;
  // 共享目录不能启动 Grok，也就无法确认支持 whoami。旧登录仍可直接查询计费接口。
  const unsupported = action === "whoami" ? undefined : null;
  try {
    if (/[\r\n\0]/.test(home + authPath)) return null;
    if (env.terminal === "wsl") {
      const dir = uncToWsl(home);
      const file = uncToWsl(authPath);
      if (!dir || !file) return unsupported;
      if (dir.distro !== file.distro || (env.distro && env.distro !== dir.distro)) return null;
      home = dir.wslPath;
      run = wslRunner(dir.distro, home, file.wslPath);
    } else {
      run = await nativeRunner(home, authPath);
    }
    if (!run) return unsupported;
    args = commandArgs(await run(["--help"], 4000) ?? "", action, home);
    if (!args) return unsupported;
  } catch {
    return unsupported;
  }
  // 帮助查询可能耗时数秒。切换环境后必须阻止原工具续期，并把核对失败传给调用方。
  await beforeRun?.();
  try {
    const result = await run(args, action === "usage" ? 15000 : 8000);
    return result !== null && action === "refresh" ? "" : result;
  } catch {
    return null;
  }
}

/** 未确认支持 whoami 时沿用 xAI 登录。身份命令执行失败或结果不明时，保护现有登录和备份。 */
export async function probeGrokLogin(env: ProviderRuntimeEnv, home: string, authPath: string, beforeRun?: () => Promise<void>) {
  const raw = await runGrokCli(env, "whoami", home, authPath, beforeRun);
  if (raw === undefined) return "legacy";
  if (raw) {
    try {
      const info = JSON.parse(raw.replace(/^\uFEFF/, ""));
      if (info?.status === "unauthenticated" && info.isAuthenticated === false && !info.error && !info.userInfo
        && (info.hasAccessToken ?? false) === false && (info.hasRefreshToken ?? false) === false
        && (info.message === undefined || info.message === "Not logged in")) return "signedOut";
    } catch { /* 命令输出可能带有身份信息，不记录原文。 */ }
  }
  return "unknown";
}
