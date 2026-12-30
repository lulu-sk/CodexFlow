// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { getKnownPwshExecutable } from "./shells.js";

type WindowsEnvironmentSnapshot = {
  machine: NodeJS.ProcessEnv;
  user: NodeJS.ProcessEnv;
};

let pendingEnvironment: Promise<WindowsEnvironmentSnapshot | null> | null = null;
export const windowsHelperPath = path.join(__dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked"), "windows-environment.exe");

/** 检查目录和子项是否存在删除共享冲突，助手不可用时交由 Git 处理。 */
export async function isWindowsDirectoryInUseAsync(dir: string): Promise<boolean> {
  if (process.platform !== "win32") return false;
  return new Promise((resolve) => {
    execFile(windowsHelperPath, ["--directory-in-use", path.toNamespacedPath(dir)], {
      // shortcut: 大目录检查最多八秒，超时交给 Git 并报告清理结果，实测不足时再调整。
      encoding: "utf8", windowsHide: true, timeout: 8000,
    }, (error, stdout) => resolve(!error && stdout.trim() === "1"));
  });
}

/** 查询目录占用和当前登录会话中能定位的进程，助手不可用时返回空结果状态。 */
export async function inspectWindowsDirectoryUseAsync(dir: string, findTerminal?: (pid: number) => string | undefined): Promise<{
  inUse: boolean;
  blockedPath?: string;
  processes: Array<{ pid: number; name: string; terminalId?: string; parentTerminalId?: string }>;
} | null> {
  if (os.platform() !== "win32") return null;
  return new Promise((resolve) => {
    execFile(windowsHelperPath, ["--directory-owners", path.toNamespacedPath(dir)], {
      encoding: "utf8", windowsHide: true, timeout: 10000, maxBuffer: 256 * 1024,
    }, (error, stdout) => {
      if (error) return resolve(null);
      try {
        const result = JSON.parse(stdout);
        if (typeof result?.inUse !== "boolean" || !Array.isArray(result.processes)) return resolve(null);
        const owners: { pid: number; parentPid?: number; name: string }[] = result.processes.filter((row: any) =>
          Number.isSafeInteger(row?.pid) && row.pid > 0 && typeof row.name === "string" && row.name.length > 0);
        // 只沿同一占用目录内的父子关系寻找终端，保留手动定位时的直接归属。
        const processes = owners.map(({ pid, name, parentPid }) => {
          const terminalId = findTerminal?.(pid);
          for (let i = 0; !terminalId && parentPid && i < owners.length; i++) {
            const parent = owners.find(row => row.pid === parentPid);
            if (!parent) break;
            const parentTerminalId = findTerminal?.(parent.pid);
            if (parentTerminalId) return { pid, name, parentTerminalId };
            parentPid = parent.parentPid;
          }
          return { pid, name, terminalId };
        });
        const blockedPath = result.inUse && typeof result.blockedPath === "string" ? result.blockedPath : undefined;
        resolve({ inUse: result.inUse, processes, ...(blockedPath ? { blockedPath } : {}) });
      } catch {
        resolve(null);
      }
    });
  });
}

/**
 * 优先直接读取 Windows 环境，助手不可用时在同一预算内回退；只共享正在进行的查询。
 */
function readWindowsEnvironment(): Promise<WindowsEnvironmentSnapshot | null> {
  if (pendingEnvironment) return pendingEnvironment;
  const fallbackShell = path.win32.join(
    process.env.SystemRoot || "C:\\Windows",
    "System32", "WindowsPowerShell", "v1.0", "powershell.exe",
  );
  const deadline = Date.now() + 3000;
  pendingEnvironment = (async () => {
    const direct = await queryWindowsEnvironment(windowsHelperPath, [], 750);
    if (direct) return direct;
    const shells = [getKnownPwshExecutable() || "pwsh.exe", fallbackShell];
    const script = [
      "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding",
      "$values = @{ machine = [Environment]::GetEnvironmentVariables('Machine'); user = [Environment]::GetEnvironmentVariables('User') }",
      "ConvertTo-Json -InputObject $values -Depth 3 -Compress",
    ].join("; ");
    for (const shell of shells) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const snapshot = await queryWindowsEnvironment(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], remaining);
      if (snapshot) return snapshot;
    }
    return null;
  })().finally(() => { pendingEnvironment = null; });
  return pendingEnvironment;
}

/** 只读查询系统与用户环境；结果仅用于子进程，不写入文件或日志。 */
function queryWindowsEnvironment(file: string, args: string[], timeout: number): Promise<WindowsEnvironmentSnapshot | null> {
  return new Promise<WindowsEnvironmentSnapshot | null>((resolve) => {
    // execFile 超时只会请求终止进程，不能让所有新终端一直等它退出。
    const timer = setTimeout(resolve, timeout, null);
    execFile(file, args, {
      encoding: "utf8",
      windowsHide: true,
      timeout,
      maxBuffer: 1024 * 1024,
    }, (error, stdout) => {
      clearTimeout(timer);
      if (error) return resolve(null);
      try {
        const values = JSON.parse(stdout.replace(/^\uFEFF/, ""));
        if (!values || typeof values !== "object" || Array.isArray(values)) return resolve(null);
        for (const scope of [values.machine, values.user]) {
          if (!scope || typeof scope !== "object" || Array.isArray(scope)) return resolve(null);
        }
        resolve(values);
      } catch {
        resolve(null);
      }
    });
  });
}

/**
 * 保留父进程中已有的普通变量及空值，仅为缺失项补入用户或系统配置。
 * 补入时用户变量优先；PATH 仅追加缺失目录，显式空 PATH 保持不变。
 * 调用方应在此后应用会话覆盖；自动补齐属于终端宿主的兼容处理。
 * 普通终端查询失败沿用原环境，涉及账号写入时不能猜测登录目录。
 */
export async function refreshWindowsEnvironment(env: NodeJS.ProcessEnv, required = false): Promise<NodeJS.ProcessEnv> {
  if (os.platform() !== "win32") return env;
  const snapshot = await readWindowsEnvironment();
  if (!snapshot && required) throw new Error("无法确认 Windows 运行环境");
  if (!snapshot) return env;
  const next = { ...env };
  const names = new Map<string, string>();
  // 与 Node 的 Windows 子进程规则一致，大小写重复时保留排序后的第一个变量。
  for (const key of Object.keys(next).sort()) {
    if (typeof next[key] !== "string") {
      delete next[key];
      continue;
    }
    const name = key.toLowerCase();
    if (names.has(name)) delete next[key];
    else names.set(name, key);
  }
  const inheritedNames = new Set(names.keys());
  const paths: string[] = [];
  for (const scope of [snapshot.machine, snapshot.user]) {
    for (const [key, value] of Object.entries(scope)) {
      if (!key || typeof value !== "string") continue;
      const name = key.toLowerCase();
      if (name === "path") {
        paths.push(value);
        continue;
      }
      if (inheritedNames.has(name)) continue;
      const target = names.get(name) || key;
      names.set(name, target);
      next[target] = value;
    }
  }
  const pathKey = names.get("path") || "Path";
  const current = next[pathKey] || "";
  if (inheritedNames.has("path") && current === "") return next;
  const seen = new Set<string>();
  const additions: string[] = [];
  for (const [index, value] of [current, ...paths].entries()) {
    for (const entry of value.split(";")) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      const key = path.win32.normalize(trimmed.replace(/^"(.*)"$/, "$1")).replace(/[\\/]+$/, "").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (index > 0) additions.push(trimmed);
    }
  }
  if (additions.length > 0)
    next[pathKey] = [current, ...additions].filter(Boolean).join(";");
  return next;
}
