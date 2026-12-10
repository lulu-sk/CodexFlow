// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import type { EmptyHistorySessionCandidate } from "../web/src/types/host";
import { isAntigravityHistoryPathKey } from "./agentSessions/antigravity/discovery";
import { parseAntigravitySessionFile } from "./agentSessions/antigravity/parser";
import { isAntigravityIdeAnchor, resolveAntigravityAnchor } from "./agentSessions/antigravity/transcript";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { parseGeminiSessionFile } from "./agentSessions/gemini/parser";
import { parseGrokSessionFile } from "./agentSessions/grok/parser";
import { hasNonEmptyIOFromMessages } from "./agentSessions/shared/empty";
import { readEmptyCodexHistory } from "./codexHistoryCleanup";
import type { ProviderId } from "./history";
import { MAX_EMPTY_HISTORY_CANDIDATES, type EmptyHistoryScanMessage, type EmptyHistoryScanResult, type EmptyHistoryScanSource, type EmptyHistoryScanTask } from "./historyEmptySessions";
import settings from "./settings";
import { isNetworkPath, wslToUNC } from "./wsl";

const SAFE_MAX_BYTES = 64 * 1024 * 1024;

/** 优先使用索引中的引擎标识，兼容旧记录中只保存路径的情况。 */
function inferProvider(source: EmptyHistoryScanSource): ProviderId {
  const hinted = String(source.providerId || "").trim().toLowerCase();
  if (hinted === "codex" || hinted === "claude" || hinted === "gemini" || hinted === "antigravity" || hinted === "grok") return hinted;
  const normalized = source.filePath.replace(/\\/g, "/").toLowerCase();
  const base = normalized.split("/").at(-1) || "";
  if (normalized.includes("/.grok/sessions/")) return "grok";
  if (normalized.includes("/.claude/")) return "claude";
  if (isAntigravityHistoryPathKey(normalized)) return "antigravity";
  if (normalized.includes("/.gemini/")) return "gemini";
  if (base.endsWith(".ndjson")) return "claude";
  if (base.endsWith(".db")) return "antigravity";
  if (base.startsWith("session-") && /\.jsonl?$/.test(base)) return "gemini";
  return "codex";
}

/** 用一次状态查询确认实际文件，并保持原有的 Windows 和 WSL 路径查找顺序。 */
function resolveSessionFile(filePath: string, distro?: string): { filePath: string; stat: fs.Stats } | undefined {
  const paths: string[] = [];
  if (process.platform === "win32") {
    if (filePath.startsWith("/")) {
      try { paths.push(wslToUNC(filePath, distro)); } catch {}
      const mount = filePath.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
      if (mount) paths.push(`${mount[1].toUpperCase()}:\\${mount[2].replace(/\//g, "\\")}`);
    }
    paths.push(filePath.replace(/\//g, "\\"));
  } else {
    paths.push(filePath);
  }
  for (const candidate of new Set(paths)) {
    if (!candidate) continue;
    try {
      const stat = fs.statSync(candidate, { throwIfNoEntry: false });
      if (stat) return stat.isFile() ? { filePath: candidate, stat } : undefined;
    } catch {}
  }
}

/** 逐个核验候选，沿用各引擎的解析规则、大小上限和摘要顺序。 */
export async function findEmptyHistoryCandidates(
  sources: readonly EmptyHistoryScanSource[],
  onChecked?: (candidate?: EmptyHistorySessionCandidate) => void,
): Promise<EmptyHistorySessionCandidate[]> {
  const candidates: EmptyHistorySessionCandidate[] = [];
  const distro = process.platform === "win32" && sources.some(({ filePath }) => filePath.startsWith("/"))
    ? settings.getSettings().distro || "Ubuntu-24.04" : undefined;
  for (const source of sources) {
    if (candidates.length >= MAX_EMPTY_HISTORY_CANDIDATES) break;
    const { filePath } = source;
    const before = candidates.length;
    try {
      // IDE 会话由 IDE 自己维护，仍不加入清理候选。
      if (isAntigravityIdeAnchor(resolveAntigravityAnchor(filePath))) continue;
      const resolved = resolveSessionFile(filePath, distro);
      if (!resolved || resolved.stat.size > SAFE_MAX_BYTES) continue;
      const providerId = inferProvider(source);
      const candidate: EmptyHistorySessionCandidate = {
        id: String(source.id || ""), providerId, title: String(source.title || ""),
        rawDate: source.rawDate ? String(source.rawDate) : undefined,
        date: Number(source.date || 0), filePath, sizeKB: Math.round(resolved.stat.size / 1024),
      };
      if (resolved.stat.size === 0 && providerId !== "codex") {
        candidates.push(candidate);
        continue;
      }

      const actual = resolved.filePath;
      const { stat } = resolved;
      const parsed = providerId === "claude" ? await parseClaudeSessionFile(actual, stat, { summaryOnly: false, maxLines: 8000 })
        : providerId === "gemini" ? await parseGeminiSessionFile(actual, stat, { summaryOnly: false, maxBytes: SAFE_MAX_BYTES })
        : providerId === "antigravity" ? await parseAntigravitySessionFile(actual, stat, { summaryOnly: false })
        : providerId === "grok" ? await parseGrokSessionFile(actual, stat, { summaryOnly: false, maxBytes: SAFE_MAX_BYTES })
        : await readEmptyCodexHistory(actual);
      if (!parsed || hasNonEmptyIOFromMessages(parsed.messages)) continue;
      // 这三种格式的解析器可能返回部分内容，不能用部分结果判空。
      if (parsed.skippedLines > 0 && (providerId === "claude" || providerId === "antigravity" || providerId === "grok")) continue;
      candidates.push({
        ...candidate,
        id: candidate.id || parsed.id,
        title: candidate.title || parsed.title,
        rawDate: candidate.rawDate || ("rawDate" in parsed ? parsed.rawDate : undefined),
        date: candidate.date || parsed.date,
      });
    } catch {
      // 文件无法读取或解析失败时跳过，避免把有效历史当成空会话。
    } finally {
      onChecked?.(candidates[before]);
    }
  }
  return candidates;
}

/** 单次扫描完成就断开连接，低优先级运行以减少与前台任务竞争。 */
function serveEmptyHistoryScan(): void {
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  process.once("disconnect", () => process.exit());
  process.once("message", async ({ sources }: EmptyHistoryScanTask) => {
    let reply: EmptyHistoryScanResult;
    try {
      const local: EmptyHistoryScanSource[] = [];
      const network: EmptyHistoryScanSource[] = [];
      for (const source of sources) {
        const remote = isNetworkPath(source.filePath) || (process.platform === "win32" && source.filePath.startsWith("/"));
        (remote ? network : local).push(source);
      }
      const candidates = await findEmptyHistoryCandidates(local);
      if (network.length) {
        /** 发送首批结果和网络进度，让主进程在访问卡住时仍能保留已核验的候选。 */
        const progress = (networkProgress: EmptyHistorySessionCandidate[]) => {
          if (process.connected) process.send?.({ networkProgress } satisfies EmptyHistoryScanMessage);
        };
        progress(candidates);
        const remoteCandidates = await findEmptyHistoryCandidates(network, (candidate) => progress(candidate ? [candidate] : []));
        candidates.push(...remoteCandidates);
      }
      reply = { ok: true, candidates };
    }
    catch (error) { reply = { ok: false, error: String(error) }; }
    if (process.connected) process.send?.(reply, () => process.disconnect?.());
  });
}

if (require.main === module) serveEmptyHistoryScan();
