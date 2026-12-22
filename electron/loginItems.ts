// SPDX-License-Identifier: Apache-2.0
import { app } from "electron";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import type { LoginStatus } from "./trayState";

/** 只读本用户的批准记录。缺项与权限错误必须区分。 */
export async function startupApproved(name: string) {
  const script = "$ErrorActionPreference='Stop'; $k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'); if($k){$b=$k.GetValue($env:CF_LOGIN_ITEM); if($b){[int]$b[0]}}";
  const { stdout } = await promisify(execFile)(join(process.env.SystemRoot || "", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 5000, env: { ...process.env, CF_LOGIN_ITEM: name } });
  return !stdout.trim() || Number(stdout.trim()) % 2 === 0;
}

/** 登记名和参数只取自主进程已经归一化的实例。 */
export function loginItems(profile: string, supported: boolean, approved = startupApproved) {
  let retryApproval = false;
  const name = "CodexFlow-" + profile;
  const args = ["--profile", profile, "--login-start"];
  /** 同程序的其他参数不代表当前实例。 */
  function find(path: string) {
    return app.getLoginItemSettings({ path, args }).launchItems.find(item => item.name === name && item.scope === "user"
      && item.path.toLowerCase() === path.toLowerCase() && JSON.stringify(item.args) === JSON.stringify(args));
  }
  /** 启动时保留系统禁用决定，只有界面明确开启才重置它。 */
  async function sync(enable?: boolean, previous?: string, explicit = false): Promise<LoginStatus> {
    if (!supported) return "loginOff";
    try {
      const path = process.execPath;
      if (enable !== undefined) {
        const old = find(path) ?? (previous ? find(previous) : undefined);
        retryApproval = enable && !explicit && !old;
        const enabled = !retryApproval || (await approved(name));
        retryApproval = false;
        app.setLoginItemSettings({ name, path, args, openAtLogin: enable, enabled: !enable || explicit || (old?.enabled ?? enabled) });
      }
      const entry = find(path);
      if (entry) { retryApproval = false; return entry.enabled ? "loginOn" : "loginDisabled"; }
      if (enable || previous && find(previous)) return "loginUnknown";
      if (retryApproval) { await approved(name); retryApproval = false; }
      return "loginOff";
    } catch { return "loginUnknown"; }
  }
  return sync;
}
