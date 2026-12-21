// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import { promises as fsp } from "node:fs";
import path from "node:path";
import os from "node:os";
import { app } from "electron";
import { wslToUNC, isUNCPath, uncToWsl, getCodexRootsFastAsync, normalizeWinPath } from "./wsl";
import { getClaudeRootCandidatesFastAsync, discoverClaudeSessionFiles } from "./agentSessions/claude/discovery";
import { getGeminiRootCandidatesFastAsync, discoverGeminiSessionFiles } from "./agentSessions/gemini/discovery";
import { getGrokRootCandidatesFastAsync, discoverGrokSessionFiles } from "./agentSessions/grok/discovery";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { parseGeminiSessionFile, extractGeminiProjectHashFromPath } from "./agentSessions/gemini/parser";
import { parseGrokSessionFile } from "./agentSessions/grok/parser";
import { tidyPathCandidate } from "./agentSessions/shared/path";
import { claudeAgentParent, geminiAgentParent } from "./agentSessions/shared/relations";
import { extractCodexSessionRelationship } from "./codexSessionRelations";
import { loadCodexStateSnapshot } from "./codexStateSnapshot";
import { hasCodexConversation } from "./codexConversation";
import { isCodexHistoryFile, parseCodexHistoryHeader, readCodexHistoryPrefix } from "./codexHistoryStorage";
import { perfLogger } from "./log";
import { getDebugConfig } from "./debugConfig";
import settings from "./settings";
import { isWslSharePath, shouldDiscoverWslRoots } from "./wslAccessPolicy";
import { readStoredJson, writeStoredJson } from "./stores/jsonFileStore";
import { canRemoveProjectEntry } from "./projects/removalPolicy";
import {
  mergeProjectWorktreePostSetup,
  normalizeProjectWorktreePostSetup,
  type WorktreePostSetupConfig,
} from "./projects/worktreePostSetupConfig";
export type { WorktreePostSetupConfig, WorktreePostSetupItem } from "./projects/worktreePostSetupConfig";

export type Project = {
  id: string;
  name: string;
  winPath: string;
  wslPath: string;
  hasDotCodex: boolean;
  /** worktree 创建/重置后的项目级保留项与命令设置。 */
  worktreePostSetup?: WorktreePostSetupConfig;
  createdAt: number;
  lastOpenedAt?: number;
  /** 是否已确认存在内置代理引擎（codex/claude/gemini/antigravity/grok）的会话记录。 */
  hasBuiltInSessions?: boolean;
  /** 用户明确添加的目录，即使暂时没有历史会话也保留。 */
  explicitlyAdded?: boolean;
  /** 自定义引擎无法从会话文件反推 cwd 时，用于“保留该目录”的显式记录。 */
  dirRecord?: ProjectDirRecord;
};

export type ProjectDirRecord = {
  /** 目录记录类型：当前仅用于自定义 Provider。 */
  kind: "custom_provider";
  /** 产生该记录的 Provider id（用于诊断与后续扩展）。 */
  providerId: string;
  /** 记录时间（毫秒时间戳）。 */
  recordedAt: number;
};

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * 判断是否为 Windows 盘符路径（如 C:\Users\you）。
 */
function isDriveLetterWinPath(p: string): boolean {
  return /^[A-Za-z]:\\/.test(String(p || ""));
}

/**
 * 若 wslPath 为 /mnt/<drive>/...，推导对应的 Windows 盘符路径。
 */
function winPathFromWslMount(wslPath: string): string {
  try {
    const m = String(wslPath || "").match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
    if (!m) return "";
    return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, "\\")}`;
  } catch {
    return "";
  }
}

/**
 * 选择更适合作为项目展示/启动的 Windows 路径：优先盘符路径，其次从 /mnt 推导，最后回退 UNC。
 */
function pickPreferredWinPath(prevWinPath: string, nextWinPath: string, wslPath: string): string {
  const prev = normalizeWinPath(prevWinPath || "");
  const next = normalizeWinPath(nextWinPath || "");
  const derived = winPathFromWslMount(wslPath || "");
  if (isDriveLetterWinPath(prev)) return prev;
  if (isDriveLetterWinPath(next)) return next;
  if (derived) return derived;
  return prev || next;
}

/**
 * 仅基于规则将 Windows/UNC 路径转换为 WSL 路径（不调用 wsl.exe）。
 */
function ruleWinPathToWslPath(winPath: string): string {
  try {
    const s = normalizeWinPath(winPath || "");
    if (!s) return "";
    if (isUNCPath(s)) {
      const u = uncToWsl(s);
      if (u?.wslPath) return u.wslPath;
    }
    const m = s.match(/^([a-zA-Z]):\\(.*)$/);
    if (m) return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
    return s;
  } catch {
    return String(winPath || "");
  }
}

/**
 * 尝试将 `/mnt/<drive>/...`（含反斜杠变体）转换为 `X:\...`。
 */
function toDrivePathFromMnt(input: string): string {
  try {
    const mnt = String(input || "").match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
    if (!mnt) return "";
    return `${mnt[1].toUpperCase()}:\\${mnt[2].replace(/\//g, "\\")}`;
  } catch {
    return "";
  }
}

/**
 * 中文说明：为项目推导展示名称。
 * - 常规目录使用末级目录名；
 * - 盘符根目录回退为小写盘符（如 `C:\` -> `c`），保持侧栏展示稳定。
 */
function deriveProjectDisplayName(winPath: string, wslPath: string): string {
  const winName = path.basename(String(winPath || ""));
  if (winName) return winName;
  const driveRootMatch = String(winPath || "").match(/^([a-zA-Z]):\\?$/);
  if (driveRootMatch) return driveRootMatch[1].toLowerCase();
  const wslName = String(wslPath || "").split("/").filter(Boolean).pop() || "";
  if (wslName) return wslName;
  return "project";
}

/**
 * 尝试修复旧版本把 `/mnt/<drive>/...` 误归一化为 `<cwdDrive>:\mnt\<drive>\...` 的路径。
 * 仅在“旧路径不存在且修复后路径存在”时生效，避免误伤合法目录。
 */
function tryRepairLegacyResolvedMntWinPath(normalizedRaw: string): string {
  try {
    const posixLike = normalizeWinPath(normalizedRaw || "").replace(/\\/g, "/");
    const legacy = posixLike.match(/^[a-zA-Z]:\/mnt\/([a-zA-Z])\/(.*)$/);
    if (!legacy) return "";
    const repaired = normalizeWinPath(path.resolve(`${legacy[1].toUpperCase()}:\\${legacy[2].replace(/\//g, "\\")}`));
    if (!repaired) return "";
    if (normalizedRaw && normalizedRaw.toLowerCase() === repaired.toLowerCase()) return "";
    if (normalizedRaw && fs.existsSync(normalizedRaw)) return "";
    if (!fs.existsSync(repaired)) return "";
    return repaired;
  } catch {
    return "";
  }
}

/**
 * 将输入路径归一化为项目存储使用的 Windows 路径。
 * - Windows 下：兼容 `/mnt/<drive>/...` 与 `\mnt\<drive>\...`，优先转换为 `X:\...`。
 * - 兼容修复旧版本误存储的 `<cwdDrive>:\mnt\<drive>\...`（仅在可安全判定时修复）。
 * - 其它格式保持原有 `path.resolve + normalizeWinPath` 行为。
 */
function normalizeProjectWinPath(input: string): string {
  const raw = String(input || "").trim();
  if (!raw) return "";
  const normalizedRaw = normalizeWinPath(path.resolve(raw));
  if (process.platform !== "win32") return normalizedRaw;

  const posixLike = raw.replace(/\\/g, "/");
  const fromMnt = toDrivePathFromMnt(posixLike);
  if (fromMnt) return normalizeWinPath(path.resolve(fromMnt));

  const repaired = tryRepairLegacyResolvedMntWinPath(normalizedRaw);
  if (repaired) return repaired;

  return normalizedRaw;
}

function getStorePath() { const dir = app.getPath('userData'); return path.join(dir, 'projects.json'); }
/** 读取旧项目列表，读取失败时禁止生成新编号并覆盖原记录。 */
function loadStore(): Project[] {
  const parsed = readStoredJson(getStorePath(), []);
  if (!Array.isArray(parsed) || parsed.some((item) => !item || typeof item !== "object" || !item.id))
    throw new Error("项目列表数据格式无效");
  return parsed as Project[];
}
/** 原子保存项目记录，避免写入中断破坏项目编号与后置设置。 */
function saveStore(list: Project[]): void { writeStoredJson(getStorePath(), list); }
async function pathExists(p: string): Promise<boolean> { try { await fsp.access(p); return true; } catch { return false; } }

/**
 * 快速读取本地缓存的项目列表（不触发扫描）。
 */
export function listProjectsFromStore(): Project[] {
  return loadStore();
}

/**
 * 归一化“目录记录”字段（仅接受 kind=custom_provider 且 providerId 非空）。
 */
function normalizeProjectDirRecord(raw: unknown): ProjectDirRecord | undefined {
  try {
    const obj = raw && typeof raw === "object" ? (raw as any) : null;
    const kind = String(obj?.kind || "").trim();
    const providerId = String(obj?.providerId || "").trim();
    const recordedAtRaw = Number(obj?.recordedAt);
    const recordedAt = Number.isFinite(recordedAtRaw) && recordedAtRaw > 0 ? Math.floor(recordedAtRaw) : Date.now();
    if (kind !== "custom_provider") return undefined;
    if (!providerId) return undefined;
    return { kind: "custom_provider", providerId, recordedAt };
  } catch {
    return undefined;
  }
}

/**
 * 判断某个项目是否带有“自定义引擎目录记录”（用于在 scan 时保留无会话目录）。
 */
function hasCustomDirRecord(p: Project | null | undefined): boolean {
  try {
    const rec = normalizeProjectDirRecord((p as any)?.dirRecord);
    return !!rec;
  } catch {
    return false;
  }
}

// 防抖：短时间内的并发调用合并为一次
let __scanPromise: Promise<Project[]> | null = null;
export async function scanProjectsAsync(_roots?: string[], verbose = false): Promise<Project[]> {
  if (__scanPromise) {
    return __scanPromise;
  }
  __scanPromise = (async () => {
  const logPath = path.join(app.getPath('userData'), 'scan-log.txt');
  const dbgPath = path.join(app.getPath('userData'), 'projects-debug.log');
  const dbgEnabled = () => { try { return !!getDebugConfig().projects.debug; } catch { return false; } };
  const writeLog = async (msg: string) => { if (!verbose) return; try { await fsp.appendFile(logPath, `${new Date().toISOString()} ${msg}\n`, 'utf8'); } catch {} };
  const writeDbg = async (msg: string) => {
    if (!dbgEnabled()) return;
    const line = `${new Date().toISOString()} ${msg}\n`;
    try { await fsp.appendFile(dbgPath, line, 'utf8'); } catch {}
    try { await fsp.appendFile(path.join(process.cwd(), 'projects-debug.log'), line, 'utf8'); } catch {}
  };

  const includeWsl = shouldDiscoverWslRoots(settings.getSettings());
  const rootsInfo = await perfLogger.time('projectsFast.getCodexRootsFastAsync', () => getCodexRootsFastAsync(undefined, includeWsl));
  await writeDbg(`[FAST] windowsSessions='${rootsInfo.windowsSessions}' wslSessions=${rootsInfo.wsl.length}`);
  const sessionRoots: { root: string; distro?: string }[] = [];
  sessionRoots.push({ root: rootsInfo.windowsSessions });
  for (const w of rootsInfo.wsl) sessionRoots.push({ root: w.sessionsUNC, distro: w.distro });

  const projects: Project[] = [];
  const seen = new Set<string>();
  // 显示用：不改变大小写，仅规范分隔符/前后斜杠
  const normWsl = (p?: string): string => {
    if (!p) return '';
    try {
      let s = String(p).replace(/\\/g, '/');
      while (s.includes('//')) s = s.replace(/\/\//g, '/');
      if (!s.startsWith('/')) s = '/' + s;
      if (s.length > 1) s = s.replace(/\/+$/, '');
      return s;
    } catch { return String(p || ''); }
  };
  // 去重键：在 norm 基础上转为小写
  const normWslKey = (p?: string): string => normWsl(p).toLowerCase();
  const canonKey = (winPath?: string, wslPath?: string): string => {
    const wp = winPath ? normalizeWinPath(winPath) : "";
    const w = wslPath && wslPath.trim().length > 0 ? normWslKey(wslPath) : normWslKey(wp ? ruleWinToWsl(wp) : '');
    return w || (wp ? wp.replace(/\\/g, '/').toLowerCase() : '');
  };
  // 仅做真实存在性校验（交给 fs.stat 判定），不过度限制路径格式
  const ensureDirExists = async (p?: string) => {
    if (!p || typeof p !== 'string') return false;
    if (!includeWsl && isWslSharePath(p)) return false;
    try { const st = await fsp.stat(p); return st.isDirectory(); } catch { return false; }
  };
  const limit = (function pLimit(max: number) { let running = 0; const q: (() => void)[] = []; const next = () => { running--; const fn = q.shift(); if (fn) fn(); }; return function<T>(task: () => Promise<T>) { return new Promise<T>((resolve, reject) => { const run = () => { running++; task().then((v) => { next(); resolve(v); }).catch((e) => { next(); reject(e); }); }; if (running < max) run(); else q.push(run); }); }; })(8);
  const ruleWinToWsl = (p: string): string => {
    try {
      const s = normalizeWinPath(p);
      if (isUNCPath(s)) { const u = uncToWsl(s); if (u) return u.wslPath; }
      const m = s.match(/^([a-zA-Z]):\\(.*)$/);
      if (m) return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
      return s;
    } catch {
      return p;
    }
  };

  // 日志降噪：按根目录聚合统计，仅采样少量示例
  const DBG_MAX_SAMPLES = 3;
  type Agg = { root: string; distro?: string; files: number; matched: number; added: number; skippedUnmatched: number; skippedRegex: number; samples: { matched: string[]; added: string[]; skipped: string[] } };
  const dbgAgg: Record<string, Agg> = {};
  const getAgg = (root: string, distro?: string): Agg => {
    const key = `${root}||${distro || ''}`;
    if (!dbgAgg[key]) dbgAgg[key] = { root, distro, files: 0, matched: 0, added: 0, skippedUnmatched: 0, skippedRegex: 0, samples: { matched: [], added: [], skipped: [] } };
    return dbgAgg[key];
  };

  /**
   * 从会话解析得到的 cwd 推导项目并入库（统一去重 + 兼容 WSL/UNC/Windows 路径）。
   */
  const addProjectFromCwd = async (rawCwd: string, ctx: { root: string; distro?: string }) => {
    try {
      let raw = String(rawCwd || '').trim();
      if (!raw) return;
      raw = raw.replace(/^\"|\"$/g, '').trim();
      raw = raw.split(/\r?\n|<\/?[a-zA-Z_:-]+>/)[0].trim();
      raw = tidyPathCandidate(raw);
      if (!raw) return;
      if (/\(\?:/.test(raw) || /\\r\?/.test(raw)) return;
      // 兼容 PowerShell Provider 前缀（如 Microsoft.PowerShell.Core\\FileSystem::C:\\...）
      if (!raw.startsWith('/')) raw = normalizeWinPath(raw);

      let winPathGuess = '';
      let wslPathGuess = '';
      if (/^\//.test(raw)) {
        wslPathGuess = normWsl(raw);
        // 优先识别 /mnt/<drive>/...（可映射回盘符路径，更美观也更通用）
        const mnt = raw.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
        if (mnt) {
          winPathGuess = `${mnt[1].toUpperCase()}:\\${mnt[2].replace(/\//g, '\\')}`;
        } else if (isUNCPath(ctx.root)) {
          const info = uncToWsl(ctx.root);
          const distroName = info?.distro || ctx.distro || 'Ubuntu-24.04';
          winPathGuess = wslToUNC(wslPathGuess, distroName);
        }
      } else if (/^[A-Za-z]:(?:\\.*)?$/.test(raw) || /^\\\\[^\s"'\\]+\\[^\s"'\\]+/.test(raw)) {
        winPathGuess = /^[A-Za-z]:$/.test(raw) ? `${raw}\\` : raw;
        wslPathGuess = normWsl(ruleWinToWsl(raw));
      } else {
        return;
      }

      const cleanWin = normalizeWinPath((winPathGuess || '').trim());
      const cleanWsl = normWsl((wslPathGuess || '').trim());
      if (!cleanWin) return;

      const key = canonKey(cleanWin, cleanWsl);
      if (!key || seen.has(key)) return;
      seen.add(key);

      // 优先接受真实存在的目录；若不存在，也依据会话记录纳入（"会话即真相"）
      await ensureDirExists(cleanWin);

      const name = deriveProjectDisplayName(cleanWin, cleanWsl);
      const hasDot = (includeWsl || !isWslSharePath(cleanWin))
        && ((await pathExists(path.join(cleanWin, '.codex'))) || (await pathExists(path.join(cleanWin, 'codex.json'))));
      projects.push({
        id: uid(),
        name,
        winPath: cleanWin,
        wslPath: cleanWsl,
        hasDotCodex: hasDot,
        createdAt: Date.now(),
        hasBuiltInSessions: true,
      });
    } catch {}
  };

  const snapshot = await loadCodexStateSnapshot(sessionRoots.map((entry) => entry.root));
  const snapshotFiles = new Set(snapshot.map((entry) => path.normalize(entry.summary.filePath).toLowerCase()));
  for (const entry of snapshot) {
    if (entry.summary.codexRelationship?.kind === "subagent") continue;
    await addProjectFromCwd(entry.cwd, { root: rootsInfo.windowsSessions });
  }

  await perfLogger.time('projectsFast.enumerate', async () => {
    await Promise.all(sessionRoots.map(({ root, distro }) => limit(async () => {
      try {
        const years = await fsp.readdir(root, { withFileTypes: true }).then((ds) => ds.filter((d) => d.isDirectory()).map((d) => d.name)).catch(() => [] as string[]);
        for (const y of years) {
          const ydir = path.join(root, y);
          const months = await fsp.readdir(ydir, { withFileTypes: true }).then((ds) => ds.filter((d) => d.isDirectory()).map((d) => d.name)).catch(() => [] as string[]);
          for (const m of months) {
            const mdir = path.join(ydir, m);
            const days = await fsp.readdir(mdir, { withFileTypes: true }).then((ds) => ds.filter((d) => d.isDirectory()).map((d) => d.name)).catch(() => [] as string[]);
            for (const dday of days) {
              const ddir = path.join(mdir, dday);
              const files = await fsp.readdir(ddir).then((fsx) => fsx.filter(isCodexHistoryFile)).catch(() => [] as string[]);
              for (const f of files) {
                const fp = path.join(ddir, f);
                if (snapshotFiles.has(path.normalize(fp).toLowerCase())) continue;
                try {
                  const agg = getAgg(root, distro);
                  agg.files++;
                  const prefix = await readCodexHistoryPrefix(fp, 128 * 1024);
                  let raw = '';
                  let parsedCwd = false;
                  // Codex 新版 JSONL：首行通常为 { type:'session_meta', payload:{ cwd } }（而非顶层 cwd）
                  const obj = await parseCodexHistoryHeader(fp, prefix);
                  if (obj) {
                    if (extractCodexSessionRelationship(obj).kind === "subagent") continue;
                    if (typeof obj?.cwd === 'string') raw = obj.cwd;
                    else if (typeof obj?.payload?.cwd === 'string') raw = obj.payload.cwd;
                    else if (typeof obj?.working_dir === 'string') raw = obj.working_dir;
                    else if (typeof obj?.payload?.working_dir === 'string') raw = obj.payload.working_dir;
                    parsedCwd = !!raw;
                  }
                  if (!raw) {
                    const m1 = (prefix || '').match(/Current\s+working\s+directory:\s*([^\r\n]+)/i); if (m1?.[1]) raw = m1[1];
                    const m2 = (prefix || '').match(/<cwd>\s*([^<]+?)\s*<\/cwd>/i); if (!raw && m2?.[1]) raw = m2[1];
                  }
                  {
                    let s = String(raw || '');
                    s = s.replace(/^\"|\"$/g, '').trim();
                    // 已解析的 cwd 只按实际换行截断；原始 JSON 文本忽略双反斜杠中的 n。
                    s = s.split(parsedCwd ? /\r?\n|<\/?[a-zA-Z_:-]+>/ : /(?<!\\)\\n|\r?\n|<\/?[a-zA-Z_:-]+>/)[0].trim();
                    s = tidyPathCandidate(s);
                    raw = s;
                  }
                  if (!raw) continue;
                  // 兼容 PowerShell Provider 前缀（如 Microsoft.PowerShell.Core\\FileSystem::C:\\...）
                  if (!raw.startsWith('/')) raw = normalizeWinPath(raw);
                  let winPathGuess = '';
                  let wslPathGuess = '';
                  if (/^\//.test(raw)) {
                    wslPathGuess = normWsl(raw);
                    const mnt = raw.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
                    if (mnt) {
                      winPathGuess = `${mnt[1].toUpperCase()}:\\${mnt[2].replace(/\//g, '\\')}`;
                    } else if (isUNCPath(root)) {
                      const info = uncToWsl(root);
                      const distroName = info?.distro || distro || 'Ubuntu-24.04';
                      winPathGuess = wslToUNC(wslPathGuess, distroName);
                    }
                  } else if (/^[A-Za-z]:(?:\\.*)?$/.test(raw) || /^\\\\[^\s"'\\]+\\[^\s"'\\]+/.test(raw)) {
                    winPathGuess = /^[A-Za-z]:$/.test(raw) ? `${raw}\\` : raw;
                    wslPathGuess = normWsl(ruleWinToWsl(raw));
                  } else {
                    // 降噪：仅计数并采样
                    agg.skippedUnmatched++;
                    if (agg.samples.skipped.length < DBG_MAX_SAMPLES) agg.samples.skipped.push(`raw='${raw}' file='${fp}'`);
                    continue;
                  }
                  // 进一步排除明显的正则片段（例如 "(?:" 或 "\r?"），避免误把示例正则当作路径
                  try {
                    if (/\(\?:/.test(raw) || /\\r\?/.test(raw)) {
                      agg.skippedRegex++;
                      if (agg.samples.skipped.length < DBG_MAX_SAMPLES) agg.samples.skipped.push(`regex-like raw='${raw}' file='${fp}'`);
                      continue;
                    }
                  } catch {}
                  // 降噪：计数并采样匹配样本
                  agg.matched++;
                  if (agg.samples.matched.length < DBG_MAX_SAMPLES) agg.samples.matched.push(`file='${fp}' wsl='${wslPathGuess}' win='${winPathGuess}'`);
                  const cleanWin = normalizeWinPath((winPathGuess || '').trim());
                  const cleanWsl = normWsl((wslPathGuess || '').trim());
                  // 优先接受真实存在的目录；若不存在，也依据会话记录纳入（"会话即真相"），避免漏掉历史项目
                  const key = canonKey(cleanWin, cleanWsl);
                  if (seen.has(key)) continue;
                  if (!(await hasCodexConversation(fp, prefix))) continue;
                  seen.add(key);
                  const name = deriveProjectDisplayName(cleanWin, cleanWsl);
                  const hasDot = (includeWsl || !isWslSharePath(cleanWin))
                    && ((await pathExists(path.join(cleanWin, '.codex'))) || (await pathExists(path.join(cleanWin, 'codex.json'))));
                  projects.push({ id: uid(), name, winPath: cleanWin, wslPath: cleanWsl, hasDotCodex: hasDot, createdAt: Date.now() });
                  agg.added++;
                  if (agg.samples.added.length < DBG_MAX_SAMPLES) agg.samples.added.push(`name='${name}' wsl='${cleanWsl}' win='${cleanWin}' dot=${hasDot}`);
                } catch {}
              }
            }
          }
        }
      } catch {}
    })));
  });

  // Claude Code：从会话中提取 cwd 以补全项目列表（Windows + WSL）
  await perfLogger.time('projectsFast.enumerateClaude', async () => {
    try {
      const includeAgentHistory = !!(settings.getSettings() as any)?.claudeCode?.readAgentHistory;
      const roots = (await getClaudeRootCandidatesFastAsync()).filter((c) => c.exists);
      await Promise.all(roots.map(({ path: root, distro }) => limit(async () => {
        try {
          const files = await discoverClaudeSessionFiles(root, { includeAgentHistory });
          for (const fp of files) {
            // 标准子代理的工作目录不代表用户打开过同名项目。
            if (claudeAgentParent(fp)) continue;
            try {
              const stat = await fsp.stat(fp).catch(() => null as any);
              if (!stat) continue;
              const maxLines = includeAgentHistory ? 2000 : 400;
              const det = await parseClaudeSessionFile(fp, stat, { summaryOnly: true, maxLines });
              if (!includeAgentHistory && !det?.preview) continue;
              if (det?.cwd) await addProjectFromCwd(String(det.cwd), { root, distro });
            } catch {}
          }
        } catch {}
      })));
    } catch {}
  });

  // Gemini CLI：尝试从 session JSON 中提取 cwd（若无法解析则跳过）
  await perfLogger.time('projectsFast.enumerateGemini', async () => {
    try {
      const roots = (await getGeminiRootCandidatesFastAsync()).filter((c) => c.exists);
      await Promise.all(roots.map(({ path: root, distro }) => limit(async () => {
        try {
          const files = await discoverGeminiSessionFiles(root);
          const picked: string[] = [];
          const seenHash = new Set<string>();
          const seenProjectKey = new Set<string>();
          for (const fp of files) {
            // 先排除子代理目录，避免它抢占同一项目唯一的扫描名额。
            if (geminiAgentParent(fp)) continue;
            const h = extractGeminiProjectHashFromPath(fp);
            if (h) {
              if (seenHash.has(h)) continue;
              seenHash.add(h);
              picked.push(fp);
              continue;
            }
            // 非 hash 目录（如 root/<projectName>/chats/session-*.json）按项目目录去重，避免被全部跳过。
            const rel = path.relative(root, fp).replace(/\\/g, "/");
            const projectKey = String(rel.split("/").filter(Boolean)[0] || path.dirname(fp)).toLowerCase();
            if (!projectKey || seenProjectKey.has(projectKey)) continue;
            seenProjectKey.add(projectKey);
            picked.push(fp);
          }
          for (const fp of picked) {
            try {
              const stat = await fsp.stat(fp).catch(() => null as any);
              if (!stat) continue;
              const det = await parseGeminiSessionFile(fp, stat, { summaryOnly: true, maxBytes: 2 * 1024 * 1024 });
              if (det?.cwd) await addProjectFromCwd(String(det.cwd), { root, distro });
            } catch {}
          }
        } catch {}
      })));
    } catch {}
  });

  // Grok Build：从 summary.json 中提取官方记录的 cwd 以补全项目列表。
  await perfLogger.time('projectsFast.enumerateGrok', async () => {
    try {
      const roots = (await getGrokRootCandidatesFastAsync()).filter((candidate) => candidate.exists);
      await Promise.all(roots.map(({ path: root, distro }) => limit(async () => {
        try {
          const files = await discoverGrokSessionFiles(root);
          for (const filePath of files) {
            try {
              const stat = await fsp.stat(filePath).catch(() => null as any);
              if (!stat) continue;
              const details = await parseGrokSessionFile(filePath, stat, { summaryOnly: true });
              if (details.codexRelationship?.kind === "subagent") continue;
              if (details?.cwd) await addProjectFromCwd(String(details.cwd), { root, distro });
            } catch {}
          }
        } catch {}
      })));
    } catch {}
  });

  // 输出聚合摘要（一次性、低噪声）
  try {
    const keys = Object.keys(dbgAgg);
    if (keys.length > 0) {
      for (const k of keys) {
        const a = dbgAgg[k];
        await writeDbg(`[FAST:SUMMARY] root='${a.root}' distro='${a.distro || ''}' files=${a.files} matched=${a.matched} added=${a.added} skipped_unmatched=${a.skippedUnmatched} skipped_regex=${a.skippedRegex}`);
        if (a.samples.matched.length > 0) await writeDbg(`[FAST:SAMPLE matched] ${a.samples.matched.join(' | ')}`);
        if (a.samples.added.length > 0) await writeDbg(`[FAST:SAMPLE added] ${a.samples.added.join(' | ')}`);
        if (a.samples.skipped.length > 0) await writeDbg(`[FAST:SAMPLE skipped] ${a.samples.skipped.join(' | ')}`);
      }
    }
  } catch {}

  {
    // 扫描期间用户可能添加或选择目录，合并前重读缓存，避免覆盖最新保留记录。
    const currentStore = loadStore();
    const storeMap = new Map<string, Project>();
    for (const item of currentStore) {
      const key = canonKey(item.winPath, item.wslPath);
      if (key && !storeMap.has(key)) storeMap.set(key, item);
    }
    // 最终再做一次基于规范化 WSL 路径的去重
    const uniqueMap = new Map<string, Project>();
    for (const p of projects) {
      const k = canonKey(p.winPath, p.wslPath);
      if (!k || uniqueMap.has(k)) continue;
      // 规范名称：优先 Windows/UNC 末级，保留大小写
      const fixedName = deriveProjectDisplayName(p.winPath, p.wslPath);
      const prev = storeMap.get(k);
      if (prev) {
        const preservedCreatedAt = typeof prev.createdAt === "number" && !Number.isNaN(prev.createdAt) ? prev.createdAt : p.createdAt;
        const preservedLastOpenedAt = typeof prev.lastOpenedAt === "number" && !Number.isNaN(prev.lastOpenedAt) ? prev.lastOpenedAt : p.lastOpenedAt;
        const merged: Project = {
          ...prev,
          ...p,
          id: prev.id || p.id,
          createdAt: preservedCreatedAt,
          lastOpenedAt: preservedLastOpenedAt,
          name: fixedName || prev.name || p.name,
        };
        // 只要能从会话反推到该项目，就视为“存在内置会话”，不再保留自定义目录记录
        merged.hasBuiltInSessions = true;
        delete (merged as any).dirRecord;
        // 保持展示路径尽量为盘符路径（避免被 UNC 覆盖导致不美观/部分场景不可用）
        merged.winPath = pickPreferredWinPath(prev.winPath, p.winPath, merged.wslPath);
        uniqueMap.set(k, mergeProjectWorktreePostSetup(merged, prev));
        continue;
      }
      uniqueMap.set(k, mergeProjectWorktreePostSetup({
        ...p,
        hasBuiltInSessions: true,
        winPath: pickPreferredWinPath("", p.winPath, p.wslPath),
        name: fixedName || p.name,
      }));
    }

    // 用户目录与后置设置不能因历史缺项或磁盘暂时离线被清除；兼容旧版 add 的 false 标记。
    for (const s of currentStore) {
      try {
        if (!includeWsl && isWslSharePath(s.winPath)) {
          const key = canonKey(s.winPath, s.wslPath);
          if (key && !uniqueMap.has(key)) uniqueMap.set(key, s);
          continue;
        }
        if (s.explicitlyAdded !== true && !hasCustomDirRecord(s) && s.hasBuiltInSessions !== false && !normalizeProjectWorktreePostSetup(s.worktreePostSetup)) continue;
        const cleanWin = normalizeWinPath(s.winPath);
        const cleanWsl = s.wslPath ? normWsl(s.wslPath) : "";
        const k = canonKey(cleanWin, cleanWsl);
        if (!k || uniqueMap.has(k)) continue;
        const fixedName = deriveProjectDisplayName(cleanWin, cleanWsl || s.wslPath);
        uniqueMap.set(k, {
          ...s,
          winPath: pickPreferredWinPath(s.winPath, cleanWin, cleanWsl),
          wslPath: cleanWsl || s.wslPath,
          name: fixedName || s.name,
          hasBuiltInSessions: false,
          dirRecord: normalizeProjectDirRecord((s as any).dirRecord),
        });
      } catch {}
    }
    const unique = Array.from(uniqueMap.values());
    saveStore(unique);
    return unique;
  }
  })();
  try {
    const res = await __scanPromise;
    return res;
  } finally {
    __scanPromise = null;
  }
}

export type AddProjectOptions = {
  /** 目录记录：仅用于自定义 Provider 新建会话时“保留该目录”。 */
  dirRecord?: { providerId: string; recordedAt?: number };
};

/**
 * 将指定目录写入项目列表（用于“打开项目”等场景）。
 *
 * 说明：
 * - 默认行为仅记录项目本身；当提供 dirRecord 时，会写入“自定义引擎目录记录”，用于自定义引擎无法被会话扫描反推 cwd 的场景。
 * - 若该项目已被确认存在内置代理引擎会话（hasBuiltInSessions=true），则不会写入 dirRecord，避免出现“可移除目录记录”误导。
 */
export function addProjectByWinPath(winPath: string, options?: AddProjectOptions): Project | null {
  try {
    const normalized = normalizeProjectWinPath(winPath);
    if (!normalized) return null;
    // 仅规则转换，避免唤起 wsl.exe
    const wslPath = ruleWinPathToWslPath(normalized);
    const store = loadStore();
    const now = Date.now();
    const nextRecord = options?.dirRecord
      ? normalizeProjectDirRecord({
          kind: "custom_provider",
          providerId: String(options.dirRecord.providerId || "").trim(),
          recordedAt: Number.isFinite(Number(options.dirRecord.recordedAt)) ? Number(options.dirRecord.recordedAt) : now,
        })
      : undefined;

    const idx = store.findIndex((s) => {
      if (s.winPath === normalized) return true;
      try {
        const candidateWin = normalizeProjectWinPath(String(s?.winPath || ""));
        if (!candidateWin) return false;
        return ruleWinPathToWslPath(candidateWin) === wslPath;
      } catch {
        return false;
      }
    });
    if (idx >= 0) {
      const exists = store[idx] as Project;
      let changed = exists.explicitlyAdded !== true;
      exists.explicitlyAdded = true;
      if (exists.winPath !== normalized) {
        exists.winPath = normalized;
        changed = true;
      }
      if (exists.wslPath !== wslPath) {
        exists.wslPath = wslPath;
        changed = true;
      }
      // 仅当该目录尚未被确认存在内置会话时，才允许写入“自定义目录记录”
      if (nextRecord && exists.hasBuiltInSessions !== true) {
        exists.dirRecord = nextRecord;
        exists.hasBuiltInSessions = false;
        changed = true;
      }
      if (changed) saveStore(store);
      return exists;
    }
    const proj: Project = {
      id: uid(),
      name: deriveProjectDisplayName(normalized, wslPath),
      winPath: normalized,
      wslPath,
      hasDotCodex: fs.existsSync(path.join(normalized, '.codex')) || fs.existsSync(path.join(normalized, 'codex.json')),
      createdAt: now,
      lastOpenedAt: undefined,
      hasBuiltInSessions: false,
      explicitlyAdded: true,
      dirRecord: nextRecord,
    };
    store.push(proj);
    saveStore(store);
    return proj;
  } catch { return null; }
}

export type RemoveProjectDirRecordResult = {
  ok: boolean;
  /** 是否从项目列表移除了条目。 */
  removed: boolean;
  /** 若项目仍保留在列表中，返回更新后的项目；若已从列表移除，则为 null/undefined。 */
  project?: Project | null;
  error?: string;
};

/** 从项目缓存移除指定的无会话目录，保留磁盘目录。 */
export function removeProjectDirRecordById(id: string): RemoveProjectDirRecordResult {
  try {
    const pid = String(id || "").trim();
    if (!pid) return { ok: false, removed: false, error: "invalid id" };
    const store = loadStore();
    const idx = store.findIndex((s) => s.id === pid);
    if (idx < 0) return { ok: true, removed: false, project: null };
    const cur = store[idx] as Project;
    if (__scanPromise || !canRemoveProjectEntry(cur)) return { ok: true, removed: false, project: cur };

    store.splice(idx, 1);
    saveStore(store);
    return { ok: true, removed: true, project: null };
  } catch (e: any) {
    return { ok: false, removed: false, error: String(e) };
  }
}

export type UpdateProjectWorktreePostSetupResult = {
  ok: boolean;
  project?: Project | null;
  error?: string;
};

/**
 * 更新指定项目的 worktree 后置设置。
 */
export function updateProjectWorktreePostSetupById(id: string, config: WorktreePostSetupConfig | null | undefined, expected?: WorktreePostSetupConfig): UpdateProjectWorktreePostSetupResult {
  try {
    const pid = String(id || "").trim();
    if (!pid) return { ok: false, project: null, error: "invalid id" };
    const store = loadStore();
    const idx = store.findIndex((s) => String(s?.id || "").trim() === pid);
    if (idx < 0) return { ok: false, project: null, error: "project not found" };
    // 对话框或授权等待期间，其他窗口可能已保存了新设置。
    if (expected && JSON.stringify(normalizeProjectWorktreePostSetup(store[idx].worktreePostSetup)) !== JSON.stringify(normalizeProjectWorktreePostSetup(expected)))
      return { ok: false, error: "setup_changed" };
    const normalized = normalizeProjectWorktreePostSetup(config);
    const next: Project = { ...(store[idx] as any) };
    if (normalized) next.worktreePostSetup = normalized;
    else delete (next as any).worktreePostSetup;
    store[idx] = next;
    saveStore(store);
    return { ok: true, project: next };
  } catch (e: any) {
    return { ok: false, project: null, error: String(e?.message || e) };
  }
}

/** 更新打开时间，读取失败时保留原文件并避免未处理异常。 */
export function touchProject(id: string) {
  try {
    const store = loadStore();
    const p = store.find((s) => s.id === id);
    if (p) { p.lastOpenedAt = Date.now(); saveStore(store); }
  } catch (error) { console.warn("projects.touch failed", error); }
}

export default { scanProjectsAsync, addProjectByWinPath, removeProjectDirRecordById, updateProjectWorktreePostSetupById, touchProject, listProjectsFromStore };
