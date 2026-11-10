// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import type { SessionBodySearchResult, SessionSearchSource } from "./historySessionSearch";
import { HISTORY_SESSION_SEARCH_LIMIT } from "./agentSessions/shared/sessionSearch";

const ROWS_PER_SOURCE = 2 ** 24;

/** 仅等价化 Windows 路径写法，保留 POSIX 和 WSL 文件名的大小写。 */
function sourceKey(providerId: string, filePath: string): string {
  let normalized = filePath.replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "");
  if (/^[a-z]:\/|^\/\/(?!wsl[.$])/i.test(normalized)) normalized = normalized.toLowerCase();
  return `${providerId === "agy" ? "antigravity" : providerId}\0${normalized}`;
}

/** 只读查询版本 2 的派生库；只返回能与应用当前历史来源和文件签名对上的命中。 */
export function readCcSwitchHistoryBodies(dbPath: string, query: string, sources: SessionSearchSource[]): SessionBodySearchResult {
  const scanDeadline = performance.now() + 1500;
  const SQLite = require("better-sqlite3");
  const db = new SQLite(dbPath, { readonly: true, fileMustExist: true, timeout: 100 });
  try {
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA mmap_size=0; PRAGMA cache_size=-2048; PRAGMA temp_store=FILE; BEGIN");
    const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type='table' AND name='message_text'").pluck().get();
    if (db.pragma("user_version", { simple: true }) !== 2 || typeof schema !== "string"
      || !/USING\s+fts5\(text UNINDEXED, normalized, tokenize\s*=\s*'trigram case_sensitive 1'\)/i.test(schema))
      return { positions: [], status: "unavailable" };

    const scope = new Map(sources.map((source, position) => [sourceKey(source.providerId, source.filePath), position]));
    const allowed = new Map<number, { position: number; size: number; modified: string | null }>();
    for (const row of db.prepare("SELECT id, provider_id, source_path, len, CAST(modified_ns AS TEXT) AS modified FROM indexed_sources").iterate()) {
      if (performance.now() > scanDeadline) return { positions: [], status: "partial" };
      const position = scope.get(sourceKey(row.provider_id, row.source_path));
      if (position !== undefined) allowed.set(row.id, { position, size: row.len, modified: row.modified });
    }
    if (!allowed.size) return { positions: [], status: "unavailable" };

    const positions: number[] = [];
    /** 只返回仍与外部索引签名一致的文件。 */
    const verify = (candidate: { position: number; size: number; modified: string | null }) => {
      try {
        const stat = fs.statSync(sources[candidate.position].filePath, { bigint: true });
        if (stat.isFile() && Number(stat.size) === candidate.size && String(stat.mtimeNs) === candidate.modified)
          positions.push(candidate.position);
      } catch { /* 文件在查询期间被删除或已无法访问。 */ }
    };
    if (Array.from(query).length >= 3) {
      const phrase = `"${query.replace(/"/g, '""')}"`;
      const matchedIds = new Set<number>();
      let partial = false;
      for (const rowid of db.prepare("SELECT rowid FROM message_text WHERE message_text MATCH ?").pluck().iterate(phrase)) {
        const id = Math.floor(rowid / ROWS_PER_SOURCE);
        if (allowed.has(id)) matchedIds.add(id);
        if (matchedIds.size === allowed.size) break;
        if (performance.now() > scanDeadline) { partial = true; break; }
      }
      // 行号不等于会话时间；全局查找超时后，在各会话区间内从最新往回补查。
      const matchInSource = partial ? db.prepare("SELECT rowid FROM message_text WHERE message_text MATCH ? AND rowid >= ? AND rowid < ? LIMIT 1") : null;
      const ids = partial ? [...allowed.keys()] : [...matchedIds];
      const verifyDeadline = performance.now() + 1500;
      for (const id of ids.sort((a, b) => allowed.get(a)!.position - allowed.get(b)!.position)) {
        if (performance.now() > verifyDeadline) { partial = true; break; }
        if (matchedIds.has(id) || matchInSource?.get(phrase, id * ROWS_PER_SOURCE, (id + 1) * ROWS_PER_SOURCE)) verify(allowed.get(id)!);
        if (positions.length > HISTORY_SESSION_SEARCH_LIMIT) break;
      }
      return { positions, status: partial ? "partial" : "ready" };
    }
    // 版本 2 的影子表使用整数主键。短词按会话区间查正文，避免 FTS 虚表反复全表扫描。
    const shortMatch = db.prepare("SELECT id FROM message_text_content WHERE id >= ? AND id < ? AND instr(c1, ?) > 0 LIMIT 1");
    const deadline = performance.now() + 1500;
    for (const [id, candidate] of [...allowed].sort(([, a], [, b]) => a.position - b.position)) {
      if (performance.now() > deadline) return { positions, status: "partial" };
      if (shortMatch.get(id * ROWS_PER_SOURCE, (id + 1) * ROWS_PER_SOURCE, query)) verify(candidate);
      if (positions.length > HISTORY_SESSION_SEARCH_LIMIT) break;
    }
    return { positions, status: "ready" };
  } finally {
    db.close();
  }
}

/** 只处理一次查询，回复后关闭进程通信通道。 */
function runSearch(task: { dbPath: string; query: string; sources: SessionSearchSource[] }): void {
  let result: SessionBodySearchResult;
  try {
    result = readCcSwitchHistoryBodies(task.dbPath, task.query, task.sources);
  } catch {
    result = { positions: [], status: "unavailable" };
  }
  process.send?.(result, () => { if (process.connected) process.disconnect(); });
}

if (require.main === module) process.once("message", runSearch);
