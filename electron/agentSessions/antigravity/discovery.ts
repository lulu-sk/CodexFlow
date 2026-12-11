// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from "node:os";
import settings from "../../settings";
import { shouldDiscoverWslRoots } from "../../wslAccessPolicy";
import path from "node:path";
import fs, { promises as fsp } from "node:fs";
import type { SessionsRootCandidate, WslProbeFailure } from "../../wsl";
import { getDistroHomeSubPathUNCAsync, listDistrosAsync } from "../../wsl";
import { isAntigravityAnchorShadowed, resolveAntigravityAnchor } from "./transcript";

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
 * 对根路径候选做去重，优先保留存在的路径。
 */
function dedupeCandidates(list: SessionsRootCandidate[]): SessionsRootCandidate[] {
  const seen = new Map<string, SessionsRootCandidate>();
  for (const item of list) {
    const key = String(item.path || "").replace(/\\/g, "/").toLowerCase();
    if (!key) continue;
    const prev = seen.get(key);
    if (!prev || (!prev.exists && item.exists)) seen.set(key, item);
  }
  return Array.from(seen.values());
}

/**
 * 获取 Antigravity CLI conversation DB 根路径候选（Windows 本地 + WSL UNC）。
 */
export async function getAntigravityRootCandidatesFastAsync(
  probeExists = true, wsl: boolean | string = shouldDiscoverWslRoots(settings.getSettings()),
): Promise<SessionsRootCandidate[]> {
  const list: SessionsRootCandidate[] = [];
  const push = async (p: string, source: "windows" | "wsl", kind: "local" | "unc", distro?: string) => {
    list.push({ path: p, exists: probeExists ? await directoryExists(p) : true, source, kind, distro });
  };

  try {
    const envRoot = typeof process.env.ANTIGRAVITY_HOME === "string" ? process.env.ANTIGRAVITY_HOME.trim() : "";
    if (envRoot) await push(path.join(envRoot, "conversations"), "windows", "local");
  } catch {}

  try {
    const geminiHome = typeof process.env.GEMINI_HOME === "string" ? process.env.GEMINI_HOME.trim() : "";
    if (geminiHome) await push(path.join(geminiHome, "antigravity-cli", "conversations"), "windows", "local");
  } catch {}

  try {
    await push(path.join(os.homedir(), ".gemini", "antigravity-cli", "conversations"), "windows", "local");
  } catch {}

  if (os.platform() === "win32" && wsl) {
    try {
      const distros = typeof wsl === "string" ? [{ name: wsl }] : await listDistrosAsync();
      await Promise.all(distros.map(async (d) => {
        const unc = await getDistroHomeSubPathUNCAsync(d.name, ".gemini/antigravity-cli/conversations");
        if (!unc) return;
        await push(unc, "wsl", "unc", d.name);
      }));
    } catch {}
  }

  return dedupeCandidates(list);
}

/**
 * 按小写、正斜杠形式的路径判断是否属于 Antigravity 会话存储（CLI / IDE / cc-switch 私有目录）。
 */
export function isAntigravityHistoryPathKey(key: string): boolean {
  return key.includes("/antigravity-cli/") || key.includes("/.gemini/antigravity/");
}

/**
 * 列出本机 Antigravity CLI 数据目录（含 cc-switch 用 `--gemini_dir` 启动时的私有目录）。
 */
function listLocalAntigravityDataDirs(): string[] {
  const dirs: string[] = [];
  const envRoot = String(process.env.ANTIGRAVITY_HOME || "").trim();
  if (envRoot) dirs.push(envRoot);
  const geminiHome = String(process.env.GEMINI_HOME || "").trim();
  if (geminiHome) dirs.push(path.join(geminiHome, "antigravity-cli"));
  dirs.push(path.join(os.homedir(), ".gemini", "antigravity-cli"));
  try {
    const profilesRoot = path.join(os.homedir(), ".cc-switch", "agy");
    for (const ent of fs.readdirSync(profilesRoot, { withFileTypes: true }))
      if (ent.isDirectory()) dirs.push(path.join(profilesRoot, ent.name, "antigravity-cli"));
  } catch {}
  return dirs;
}

/**
 * 本机历史扫描根：各数据目录的 conversations（旧版 DB）与 brain（新版 transcript），以及 IDE 的 conversations（加密 pb）。
 */
export function getAntigravityLocalHistoryRoots(): string[] {
  const roots: string[] = [];
  for (const dir of listLocalAntigravityDataDirs())
    roots.push(path.join(dir, "conversations"), path.join(dir, "brain"));
  roots.push(path.join(os.homedir(), ".gemini", "antigravity", "conversations"));
  return Array.from(new Set(roots));
}

/**
 * 获取历史索引用的 Antigravity 根路径候选（本机 + WSL UNC）。
 * 与 `getAntigravityRootCandidatesFastAsync` 分开：后者还用于定位 hooks 配置根，不能混入 brain 等目录。
 */
export async function getAntigravityHistoryRootCandidatesAsync(
  probeExists = true, onWslFailure?: WslProbeFailure, wsl: boolean | string = shouldDiscoverWslRoots(settings.getSettings()),
  isActive?: () => boolean,
): Promise<SessionsRootCandidate[]> {
  const list: SessionsRootCandidate[] = [];
  const push = async (p: string, source: "windows" | "wsl", kind: "local" | "unc", distro?: string) => {
    list.push({ path: p, exists: probeExists ? await directoryExists(p) : true, source, kind, distro });
  };
  await Promise.all(getAntigravityLocalHistoryRoots().map((p) => push(p, "windows", "local")));
  if (os.platform() === "win32" && wsl && isActive?.() !== false) {
    try {
      const distros = typeof wsl === "string" ? [{ name: wsl }] : await listDistrosAsync(onWslFailure);
      await Promise.all(distros.flatMap((d) => ["conversations", "brain"].map(async (sub) => {
        const unc = await getDistroHomeSubPathUNCAsync(d.name, `.gemini/antigravity-cli/${sub}`, onWslFailure);
        if (unc) await push(unc, "wsl", "unc", d.name);
      })));
    } catch (error) { onWslFailure?.(error); }
  }
  return dedupeCandidates(list);
}

/**
 * 扫描 Antigravity 会话锚点文件：conversations 下的 DB / pb，brain 下的 transcript_full.jsonl（没有时用残留的 transcript.jsonl）；
 * 同一会话只保留优先级最高的锚点。
 */
export async function discoverAntigravitySessionFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  try {
    const baseRoot = String(root || "").trim();
    if (!baseRoot || !(await directoryExists(baseRoot))) return out;
    const entries = await fsp.readdir(baseRoot, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
    const isBrain = path.basename(baseRoot).toLowerCase() === "brain";
    for (const ent of entries) {
      const name = ent.name;
      const lower = name.toLowerCase();
      if (isBrain) {
        if (!ent.isDirectory()) continue;
        for (const fileName of ["transcript_full.jsonl", "transcript.jsonl"]) {
          const transcript = path.join(baseRoot, name, ".system_generated", "logs", fileName);
          if (!(await fsp.stat(transcript).then((st) => st.isFile(), () => false))) continue;
          out.push(transcript);
          break;
        }
        continue;
      }
      if (!ent.isFile()) continue;
      if (lower.endsWith(".db") || lower.endsWith(".pb")) out.push(path.join(baseRoot, name));
    }
  } catch {}
  const shadowed = await Promise.all(out.map(async (filePath) => {
    const anchor = resolveAntigravityAnchor(filePath);
    return !!anchor && await isAntigravityAnchorShadowed(anchor);
  }));
  return out.filter((_, index) => !shadowed[index]);
}
