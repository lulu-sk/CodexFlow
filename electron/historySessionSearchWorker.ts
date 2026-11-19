// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HISTORY_SESSION_SEARCH_LIMIT } from "./agentSessions/shared/sessionSearch";
import { areCodexHistoryDependenciesCurrent, type CodexHistoryDependency } from "./codexHistoryStorage";
import type { SessionBodySearchResult, SessionSearchSource, SessionSearchStatus, SessionSearchTask } from "./historySessionSearch";
import { indexHistoryBodyText, readHistoryBodyVersion } from "./historySessionSearchText";

const ROWS_PER_SOURCE = 2 ** 24;
const MIN_FREE_BYTES = 512 * 1024 * 1024;
const CHUNK_LENGTH = 16 * 1024;
const QUERY_OVERLAP = 512;

type Entry = { id: number; signature: string; dependencies: string | null; partial: number };
type Candidate = { source: SessionSearchSource; checked: boolean; entry?: Entry };

/** 写入前可用空间仍可能变化，识别文件系统和 SQLite 报告的空间不足。 */
function isDiskSpaceError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "SQLITE_FULL" || code === "ENOSPC";
}

/** 按会话增量维护正文索引，只存一份小写正文，三字切分索引不保留词位。 */
export class HistoryBodyIndex {
  private readonly db: any;
  private readonly statements = new Map<string, any>();
  private scope: Candidate[] = [];
  private next = 0;
  private retryFrom = Number.POSITIVE_INFINITY;
  private diskPausedAt = Number.POSITIVE_INFINITY;

  /** 限制内存缓存页，索引是当前应用档案内可重建的数据。 */
  constructor(private readonly dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const SQLite = require("better-sqlite3");
    this.db = new SQLite(dbPath, { timeout: 150 });
    try {
      this.db.exec(`
        PRAGMA auto_vacuum=INCREMENTAL;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL;
        PRAGMA cache_size=-4096;
        PRAGMA journal_size_limit=4194304;
        PRAGMA temp_store=FILE;
        PRAGMA trusted_schema=OFF;
        CREATE TABLE IF NOT EXISTS sources(
          id INTEGER PRIMARY KEY, provider TEXT NOT NULL, path TEXT NOT NULL,
          signature TEXT NOT NULL, dependencies TEXT, partial INTEGER NOT NULL, UNIQUE(provider, path)
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS body_text USING fts5(text, tokenize='trigram case_sensitive 1', detail=none, columnsize=0);
      `);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  /** 释放数据库连接和缓存页，让 SQLite 收尾写入日志。 */
  close(): void {
    this.db.close();
    this.statements.clear();
  }

  /** 每种查询只创建一个原生语句，避免批量索引时反复分配。 */
  private statement(sql: string): any {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  /** 重建或删除一个会话时，用连续行号定位它的所有正文。 */
  private deleteRows(id: number): void {
    this.statement("DELETE FROM body_text WHERE rowid >= ? AND rowid < ?").run(id * ROWS_PER_SOURCE, (id + 1) * ROWS_PER_SOURCE);
  }

  /** 只有摘要扫描完成时才回收消失的会话，避免冷启动误清有效索引。 */
  private prune(paths: string[]): void {
    const live = new Set(paths);
    const removed = this.statement("SELECT id, path FROM sources").all().filter((entry: { path: string }) => !live.has(entry.path));
    if (!removed.length) return;
    this.db.transaction(() => {
      const remove = this.statement("DELETE FROM sources WHERE id=?");
      for (const { id } of removed) {
        this.deleteRows(id);
        remove.run(id);
      }
    })();
    this.db.pragma("incremental_vacuum(64)");
  }

  /** 校验正文读取时对应的物理文件和 Codex 继承前缀。 */
  private current(source: SessionSearchSource, entry: Entry): boolean {
    return readHistoryBodyVersion(source).signature === entry.signature
      && (!entry.dependencies || areCodexHistoryDependenciesCurrent(JSON.parse(entry.dependencies)));
  }

  /** 复用搜索范围时先校验继承前缀，同一父文件版本在本批只查一次。 */
  private invalidateChangedInheritedSources(): void {
    const versions = new Map<string, boolean>();
    for (const [position, candidate] of this.scope.entries()) {
      const saved = candidate.entry?.dependencies;
      if (!saved) continue;
      const dependencies: CodexHistoryDependency[] = JSON.parse(saved);
      if (dependencies.every((dependency) => {
        const cached = versions.get(dependency.signature);
        if (cached !== undefined) return cached;
        const current = areCodexHistoryDependenciesCurrent([dependency]);
        versions.set(dependency.signature, current);
        return current;
      })) continue;
      candidate.entry = undefined;
      candidate.checked = false;
      this.next = Math.min(this.next, position);
    }
  }

  /** 只重建修改过的会话，整个会话成功读完并核验后再提交。 */
  private async syncSource(source: SessionSearchSource, canWrite: () => boolean): Promise<Entry | undefined> {
    const lookup = this.statement("SELECT id, signature, dependencies, partial FROM sources WHERE provider=? AND path=?");
    const previous: Entry | undefined = lookup.get(source.providerId, source.filePath);
    const version = readHistoryBodyVersion(source);
    if (previous?.signature === version.signature
      && (!previous.dependencies || areCodexHistoryDependenciesCurrent(JSON.parse(previous.dependencies)))) return previous;
    if (!canWrite()) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const id: number = previous?.id ?? Number(this.statement(
        "INSERT INTO sources(provider,path,signature,partial) VALUES (?,?,?,0)"
      ).run(source.providerId, source.filePath, version.signature).lastInsertRowid);
      if (previous) this.deleteRows(id);
      let rowid = id * ROWS_PER_SOURCE;
      const insert = this.statement("INSERT INTO body_text(rowid,text) VALUES (?,?)");
      const result = await indexHistoryBodyText(source, version, (text) => {
        const normalized = text.toLowerCase().replace(/\0/g, "\uFFFD");
        // 相邻块保留最长搜索词的重叠量，跨边界的正文仍能命中。
        for (let start = 0; start < normalized.length; start += CHUNK_LENGTH - QUERY_OVERLAP) {
          if (rowid >= (id + 1) * ROWS_PER_SOURCE) throw new Error("会话正文行数超过上限");
          insert.run(rowid++, normalized.slice(start, start + CHUNK_LENGTH));
          if (start + CHUNK_LENGTH >= normalized.length) break;
        }
      });
      const dependencies: CodexHistoryDependency[] | undefined = result.dependencies;
      const entry: Entry = { id, signature: version.signature,
        dependencies: dependencies && dependencies.length > 1 ? JSON.stringify(dependencies.slice(1)) : null,
        partial: Number(result.partial) };
      if (!this.current(source, entry)) throw new Error("索引期间历史正文已变化");
      this.statement("UPDATE sources SET signature=?, dependencies=?, partial=? WHERE id=?")
        .run(entry.signature, entry.dependencies, entry.partial, id);
      this.db.exec("COMMIT");
      return entry;
    } catch (error) {
      if (this.db.inTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** 按现有摘要顺序返回会话级命中，保留短词和符号的精确子串语义。 */
  private find(query: string): SessionBodySearchResult {
    let deadline = performance.now() + 700;
    const useTrigram = Array.from(query).length >= 3 && !/\[|\*|\?/.test(query);
    const pattern = `*${query}*`;
    const positions: number[] = [];
    let incomplete = false;
    let found: Set<number> | undefined;
    if (useTrigram && this.next > 64) {
      found = new Set();
      const allowed = new Set(this.scope.flatMap(({ entry }) => entry ? [entry.id] : []));
      const rows = this.statement("SELECT rowid FROM body_text WHERE text GLOB ?").pluck();
      for (const rowid of rows.iterate(pattern)) {
        const id = Math.floor(rowid / ROWS_PER_SOURCE);
        if (allowed.has(id)) found.add(id);
        if (found.size === allowed.size) break;
        if (performance.now() > deadline) { incomplete = true; break; }
      }
      if (incomplete) deadline = performance.now() + 250;
    }
    const inSource = this.statement(useTrigram
      ? "SELECT rowid FROM body_text WHERE rowid>=? AND rowid<? AND text GLOB ? LIMIT 1"
      : "SELECT id FROM body_text_content WHERE id>=? AND id<? AND instr(c0,?)>0 LIMIT 1");
    for (let position = 0; position < this.scope.length; position++) {
      const candidate = this.scope[position];
      const { source, entry } = candidate;
      if (!entry) continue;
      if (performance.now() > deadline) { incomplete = true; break; }
      const { id } = entry;
      if (!(found ? found.has(id) : inSource.get(id * ROWS_PER_SOURCE, (id + 1) * ROWS_PER_SOURCE, useTrigram ? pattern : query))) continue;
      try {
        if (this.current(source, entry)) {
          positions.push(position);
          if (positions.length > HISTORY_SESSION_SEARCH_LIMIT) break;
          continue;
        }
      } catch { /* 文件可能在查询时被移除。 */ }
      candidate.checked = false;
      candidate.entry = undefined;
      this.retryFrom = Math.min(this.retryFrom, position);
    }
    if (this.next < this.scope.length)
      return { positions, status: "indexing", progress: { processed: this.next, total: this.scope.length } };
    let status: SessionSearchStatus = "ready";
    if (Number.isFinite(this.diskPausedAt)) status = "lowDisk";
    else if (incomplete || Number.isFinite(this.retryFrom)
      || this.scope.some(({ checked, entry }) => checked && (!entry || entry.partial))) status = "partial";
    return { positions, status };
  }

  /** 每次请求只做一小批工作，切换查询词时沿用同一索引进度。 */
  async search({ query, sources, catalogue }: SessionSearchTask): Promise<SessionBodySearchResult> {
    let writeAllowed: boolean | undefined;
    /** 一批只查一次卷余量，缓存命中时跳过这项检查。 */
    const canWrite = () => {
      if (writeAllowed === undefined) {
        try {
          const volume = fs.statfsSync(path.dirname(this.dbPath));
          writeAllowed = volume.bavail * volume.bsize >= MIN_FREE_BYTES;
        } catch {
          // 文件系统未提供卷余量时，仍由实际写入错误判断。
          writeAllowed = true;
        }
      }
      return writeAllowed;
    };
    if (catalogue) {
      try { this.prune(catalogue); }
      catch (error) {
        if (!isDiskSpaceError(error)) throw error;
        writeAllowed = false;
      }
    }
    if (sources) {
      const previous = new Map(this.scope.map((candidate) => [candidate.source.filePath, candidate]));
      this.scope = sources.map((source) => {
        const existing = previous.get(source.filePath);
        return existing?.entry && !existing.entry.dependencies && source.revision !== undefined
          && source.providerId === existing.source.providerId && source.revision === existing.source.revision
          ? existing : { source, checked: false };
      });
      this.next = 0;
      this.diskPausedAt = this.retryFrom = Number.POSITIVE_INFINITY;
    } else {
      if (this.next >= this.scope.length) {
        this.next = Math.min(this.next, this.retryFrom, this.diskPausedAt);
        this.diskPausedAt = Number.POSITIVE_INFINITY;
        this.retryFrom = Number.POSITIVE_INFINITY;
      }
      this.invalidateChangedInheritedSources();
    }
    const deadline = performance.now() + 180;
    while (this.next < this.scope.length && performance.now() < deadline) {
      const position = this.next++;
      const candidate = this.scope[position];
      if (candidate.checked) continue;
      try {
        candidate.entry = await this.syncSource(candidate.source, canWrite);
      } catch (error) {
        if (!isDiskSpaceError(error)) {
          candidate.checked = true;
          continue;
        }
        writeAllowed = false;
      }
      // 暂缓写入时继续检查之后的缓存，下一次查询可以从这里续建。
      if (candidate.entry) candidate.checked = true;
      else this.diskPausedAt = Math.min(this.diskPausedAt, position);
    }
    return this.find(query.replace(/\0/g, "\uFFFD"));
  }
}

/** 主进程只派发一个批次，子进程退出时释放派生索引连接。 */
function serveHistoryBodySearch(): void {
  let index: HistoryBodyIndex | undefined;
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  process.on("message", async (task: SessionSearchTask) => {
    let result: SessionBodySearchResult;
    try {
      index ??= new HistoryBodyIndex(task.dbPath);
      result = await index.search(task);
    } catch (error) {
      result = { positions: [], status: isDiskSpaceError(error) ? "lowDisk" : "unavailable" };
    }
    if (process.connected) process.send?.(result);
  });
  process.once("disconnect", () => { index?.close(); });
}

if (require.main === module) serveHistoryBodySearch();
