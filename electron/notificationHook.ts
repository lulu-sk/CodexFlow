// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { splitRuntimeCommandLine } from "./runtimeEnv";

export type NotificationHook = { command: string; scriptPath: string };

/** 只在钩子子进程中启用内置 Node。全局配置在卸载后仍可能被外部终端读取。 */
export function windowsNotificationCommand(scriptPath: string, shell: "powershell" | "bash"): string {
  const escape = shell === "powershell" ? "''" : "'\\''";
  const [app, script] = [process.execPath, scriptPath].map(value => `'${value.replace(/'/g, escape)}'`);
  if (shell === "powershell")
    return `$cfApp=${app}; if ([IO.File]::Exists($cfApp)) { $env:ELECTRON_RUN_AS_NODE='1'; & $cfApp ${script} }`;
  return `cf_app=${app}; if [ -f "$cf_app" ]; then ELECTRON_RUN_AS_NODE=1 "$cf_app" ${script}; fi`;
}

/** 只读取直接调用的脚本路径，不执行配置中的命令。 */
export function legacyNotificationScript(command: string): string {
  const args = splitRuntimeCommandLine(command.trim().replace(/^&\s+/, ""));
  if (args.length < 2) return "";
  const executable = path.win32.basename(args[0]);
  if (executable !== args[0] && !path.win32.isAbsolute(args[0])) return "";
  const script = args[args.length - 1];
  if (args.length === 2 && /^node(?:\.exe)?$/i.test(executable)) return script;
  // Claude 早期版本用同目录下的 PowerShell 或 Shell 脚本。
  if (/\.ps1$/i.test(script) && /^(?:powershell|pwsh)(?:\.exe)?$/i.test(executable) && /^-file$/i.test(args[args.length - 2]))
    return script.replace(/\.ps1$/i, ".js");
  if (args.length === 2 && /\.sh$/i.test(script) && /^(?:ba)?sh(?:\.exe)?$/i.test(executable))
    return script.replace(/\.sh$/i, ".js");
  return "";
}

/** 只迁移本目录的直接调用，保留用户的同名脚本、包装命令及附加参数。 */
export function isNotificationHook(command: unknown, target: NotificationHook): boolean {
  if (typeof command !== "string") return false;
  if (command === target.command) return true;
  // 安装位置变化时，忽略旧命令开头的应用路径，仍须完整匹配后续脚本和执行方式。
  const app = /^(?:\$cfApp='(?:[^']|'')*'|cf_app='(?:[^']|'\\'')*'); /;
  if (app.test(command) && app.test(target.command))
    return command.replace(app, "") === target.command.replace(app, "");

  const script = legacyNotificationScript(command);
  if (!script) return false;
  if (script === path.basename(target.scriptPath)) return true;
  if (process.platform !== "win32" || target.scriptPath.startsWith("/")) return script === target.scriptPath;
  return path.win32.normalize(script).toLowerCase() === path.win32.normalize(target.scriptPath).toLowerCase();
}
