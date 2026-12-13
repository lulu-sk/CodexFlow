// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from "node:os";
import { isHistoryDeleteStagingName } from "../../historyFastDelete";
import settings from "../../settings";
import { shouldDiscoverWslRoots } from "../../wslAccessPolicy";
import path from "node:path";
import { promises as fsp } from "node:fs";
import type { SessionsRootCandidate, WslProbeFailure } from "../../wsl";
import { getDistroHomeSubPathUNCAsync, listDistrosAsync } from "../../wsl";

/**
 * 快速判断目录是否存在。
 */
async function directoryExists(p: string): Promise<boolean> {
  try {
    const st = await fsp.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

/**
 * 对根路径候选做去重（大小写不敏感、分隔符统一）。
 */
function dedupeCandidates(list: SessionsRootCandidate[]): SessionsRootCandidate[] {
  const seen = new Map<string, SessionsRootCandidate>();
  for (const item of list) {
    const key = String(item.path || "").replace(/\\/g, "/").toLowerCase();
    if (!key) continue;
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, item);
      continue;
    }
    if (!prev.exists && item.exists) seen.set(key, item);
  }
  return Array.from(seen.values());
}

/**
 * 获取 Gemini CLI 的根路径候选（Windows 本地 + 所有 WSL 发行版 UNC）。
 *
 * 参考：Agent Sessions (macOS) 的 discovery 约定为 `~/.gemini/tmp`。
 */
export async function getGeminiRootCandidatesFastAsync(
  probeExists = true, onWslFailure?: WslProbeFailure, wsl: boolean | string = shouldDiscoverWslRoots(settings.getSettings()),
  isActive?: () => boolean,
): Promise<SessionsRootCandidate[]> {
  const list: SessionsRootCandidate[] = [];
  const push = async (p: string, source: "windows" | "wsl", kind: "local" | "unc", distro?: string) => {
    list.push({ path: p, exists: probeExists ? await directoryExists(p) : true, source, kind, distro });
  };

  // 1) 显式环境变量（优先）：GEMINI_CLI_HOME/GEMINI_HOME 指向 ~/.gemini（则 sessions 在 tmp 下）
  try {
    const envCandidates = [process.env.GEMINI_CLI_HOME, process.env.GEMINI_HOME]
      .map((value) => typeof value === "string" ? value.trim() : "")
      .filter(Boolean);
    for (const env of envCandidates)
      await push(path.join(env, "tmp"), "windows", "local");
  } catch {}

  // 2) 默认位置：~/.gemini/tmp
  try {
    await push(path.join(os.homedir(), ".gemini", "tmp"), "windows", "local");
  } catch {}

  // 3) Windows 下聚合 WSL：\\wsl.localhost\<distro>\home\<user>\.gemini\tmp
  if (os.platform() === "win32" && wsl && isActive?.() !== false) {
    try {
      const distros = typeof wsl === "string" ? [{ name: wsl }] : await listDistrosAsync(onWslFailure);
      await Promise.all(distros.map(async (d) => {
        const unc = await getDistroHomeSubPathUNCAsync(d.name, ".gemini/tmp", onWslFailure);
        if (!unc) return;
        await push(unc, "wsl", "unc", d.name);
      }));
    } catch (error) { onWslFailure?.(error); }
  }

  return dedupeCandidates(list);
}

/**
 * 扫描 Gemini CLI 会话文件：
 * - 新版目录结构：`root/<projectKey>/chats/session-*.jsonl`（优先）
 * - 旧版兼容：`root/<projectKey>/chats/session-*.json` 与 `root/<projectKey>/session-*.json`
 *
 * 说明：
 * - `projectKey` 既可能是旧版 `projectHash`（32~64 hex），也可能是新版可读目录名（如项目名）。
 */
export async function discoverGeminiSessionFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  try {
    const baseRoot = String(root || "").trim();
    if (!baseRoot) return out;
    if (!(await directoryExists(baseRoot))) return out;

    const projects = await fsp.readdir(baseRoot, { withFileTypes: true }).catch(() => [] as import("node:fs").Dirent[]);
    for (const ent of projects) {
      if (!ent.isDirectory()) continue;
      const name = ent.name;
      if (!name) continue;
      const projDir = path.join(baseRoot, name);

      // chats/session-*.jsonl / session-*.json
      const chatsDir = path.join(projDir, "chats");
      if (await directoryExists(chatsDir)) {
        const files = await fsp.readdir(chatsDir, { withFileTypes: true }).catch(() => [] as import("node:fs").Dirent[]);
        for (const f of files) {
          if (f.isDirectory() && !isHistoryDeleteStagingName(f.name)) {
            const nested = path.join(chatsDir, f.name);
            const children = await fsp.readdir(nested, { withFileTypes: true }).catch(() => []);
            for (const child of children)
              if (child.isFile() && child.name.endsWith(".jsonl") && !isHistoryDeleteStagingName(child.name))
                out.push(path.join(nested, child.name));
          }
          if (!f.isFile()) continue;
          const fn = f.name.toLowerCase();
          if (isGeminiSessionFileName(fn)) out.push(path.join(chatsDir, f.name));
        }
      }

      // fallback: project dir session-*.jsonl / session-*.json
      const files2 = await fsp.readdir(projDir, { withFileTypes: true }).catch(() => [] as import("node:fs").Dirent[]);
      for (const f of files2) {
        if (!f.isFile()) continue;
        const fn = f.name.toLowerCase();
        if (isGeminiSessionFileName(fn)) out.push(path.join(projDir, f.name));
      }
    }
  } catch {}
  return out;
}

/**
 * 判断文件名是否为 Gemini CLI 会话文件。
 *
 * @param fileName 小写或原始文件名
 * @returns 是否为 Gemini 会话文件
 */
function isGeminiSessionFileName(fileName: string): boolean {
  const fn = String(fileName || "").toLowerCase();
  return fn.startsWith("session-") && (fn.endsWith(".jsonl") || fn.endsWith(".json"));
}

