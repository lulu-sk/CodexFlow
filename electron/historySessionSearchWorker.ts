// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HISTORY_SESSION_SEARCH_LIMIT } from "./agentSessions/shared/sessionSearch";
import { areCodexHistoryDependenciesCurrent, type CodexHistoryDependency } from "./codexHistoryStorage";
import type { SessionBodySearchResult, SessionIndexBatch, SessionIndexTask, SessionSearchSource, SessionSearchTask } from "./historySessionSearch";
import { historyBodyFormat, indexHistoryBodyText, matchesHistoryBodyRevision, readHistoryBodyVersion } from "./historySessionSearchText";

const ROWS_PER_SOURCE = 2 ** 24;
const MIN_FREE_BYTES = 512 * 1024 * 1024;
const CHUNK_LENGTH = 16 * 1024;
const QUERY_OVERLAP = 512;

type Entry = { id: number; signature: string; dependencies: string | null; partial: number };
type Candidate = { source: SessionSearchSource; entry?: Entry };

/** 写入前可用空间仍可能变化，识别文件系统和 SQLite 报告的空间不足。 */
function isDiskSpaceError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "SQLITE_FULL" || code === "ENOSPC";
}

/** 按会话增量维护正文索引，只存一份小写正文，三字切分索引不保留词位。 */
export class HistoryBodyIndex {
  private readonly db: any;
  private readonly statements = new Map<string, any>();
  private scope: SessionSearchSource[] = [];
  private readonly entries = new Map<string, Entry & { provider: string }>();
  private dataVersion = -1;

  /** 限制内存缓存页，索引是当前应用档案内可重建的数据。 */
  constructor(private readonly dbPath: string, readonly = false) {
    if (!readonly) fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const SQLite = require("better-sqlite3");
    this.db = new SQLite(dbPath, { timeout: 150, readonly });
    try {
      this.db.exec("PRAGMA cache_size=-4096; PRAGMA temp_store=FILE; PRAGMA trusted_schema=OFF;");
      if (readonly) return;
      this.db.exec(`
        PRAGMA auto_vacuum=INCREMENTAL;
        PRAGMA journal_mode=WAL;
        PRAGMA synchronous=NORMAL;
        PRAGMA journal_size_limit=4194304;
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

  /** 先从内容表按主键取出分块行号，避免全文虚表在每次删除时做昂贵的范围扫描。 */
  private deleteRows(id: number): void {
    this.statement("DELETE FROM body_text WHERE rowid IN (SELECT id FROM body_text_content WHERE id >= ? AND id < ?)")
      .run(id * ROWS_PER_SOURCE, (id + 1) * ROWS_PER_SOURCE);
  }

  /** 只有摘要扫描完成时才回收消失的会话，避免冷启动误清有效索引。 */
  private prune(paths: string[]): void {
    const live = new Set(paths);
    const removed = this.statement("SELECT id, path FROM sources").all().filter((entry: { path: string }) => !live.has(entry.path));
    if (!removed.length) return;
    const removeBatch = this.db.transaction((entries: { id: number }[]) => {
      const remove = this.statement("DELETE FROM sources WHERE id=?");
      for (const { id } of entries) {
        this.deleteRows(id);
        remove.run(id);
      }
    });
    for (let offset = 0; offset < removed.length; offset += 32) removeBatch(removed.slice(offset, offset + 32));
    this.db.pragma("incremental_vacuum(64)");
    this.dataVersion = -1;
  }

  /** 校验正文读取时对应的物理文件和 Codex 继承前缀。 */
  private current(source: SessionSearchSource, entry: Entry): boolean {
    return readHistoryBodyVersion(source).signature === entry.signature
      && (!entry.dependencies || areCodexHistoryDependenciesCurrent(JSON.parse(entry.dependencies)));
  }

  /** 只重建修改过的会话，整个会话成功读完并核验后再提交。 */
  private async syncSource(source: SessionSearchSource, canWrite: () => boolean, batch: SessionIndexBatch): Promise<Entry | undefined> {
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
      batch.written++;
      this.dataVersion = -1;
      return entry;
    } catch (error) {
      if (this.db.inTransaction) this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** 来源表和命中行使用同一个只读快照，避免并发删除后行号被新会话复用。 */
  search({ query, sources }: SessionSearchTask): SessionBodySearchResult {
    if (sources) this.scope = sources;
    return this.db.transaction(() => this.find(query))();
  }

  /** 只读连接按数据库提交版本复用来源表，范围变化不会清空已建索引。 */
  private find(input: SessionSearchTask["query"]): SessionBodySearchResult {
    const version = this.db.pragma("data_version", { simple: true });
    if (this.dataVersion !== version) {
      this.entries.clear();
      for (const row of this.statement("SELECT * FROM sources").iterate()) this.entries.set(row.path, row);
      this.dataVersion = version;
    }
    let processed = 0;
    let upgrading = false;
    let incomplete = false;
    const scope: Candidate[] = this.scope.map((source) => {
      const entry = this.entries.get(source.filePath);
      if (source.offline) {
        incomplete = true;
        return { source };
      }
      if (!entry || entry.provider !== source.providerId) return { source };
      if (!entry.signature.startsWith(historyBodyFormat(source.providerId))) {
        upgrading = true;
        return { source };
      }
      if (matchesHistoryBodyRevision(entry.signature, source.revision)) processed++;
      if (entry.partial) incomplete = true;
      return { source, entry };
    });
    // 先用最长词缩小范围，其余词允许分布在同一会话的不同消息中。
    const [query, ...rest] = typeof input === "string" ? [input.replace(/\0/g, "\uFFFD")] : input.terms;
    const snippets: Record<number, string> | undefined = typeof input === "string" ? undefined : {};
    const stale: number[] = [];
    let deadline = performance.now() + 700;
    const useTrigram = Array.from(query).length >= 3 && !/\[|\*|\?/.test(query);
    const pattern = `*${query}*`;
    const positions: number[] = [];
    let found: Map<number, number> | undefined;
    if (useTrigram && scope.length > 64) {
      found = new Map();
      const allowed = new Set(scope.flatMap(({ entry }) => entry ? [entry.id] : []));
      const rows = this.statement("SELECT rowid FROM body_text WHERE text GLOB ?").pluck();
      for (const rowid of rows.iterate(pattern)) {
        const id = Math.floor(rowid / ROWS_PER_SOURCE);
        if (allowed.has(id) && !found.has(id)) found.set(id, rowid);
        if (found.size === allowed.size) break;
        if (performance.now() > deadline) { incomplete = true; break; }
      }
      if (performance.now() > deadline) deadline = performance.now() + 250;
    }
    const literal = this.statement("SELECT id FROM body_text_content WHERE id>=? AND id<? AND instr(c0,?)>0 LIMIT 1").pluck();
    const inSource = useTrigram
      ? this.statement("SELECT rowid FROM body_text WHERE rowid>=? AND rowid<? AND text GLOB ? LIMIT 1").pluck()
      : literal;
    for (let position = 0; position < scope.length; position++) {
      const { source, entry } = scope[position];
      if (!entry) continue;
      if (performance.now() > deadline) { incomplete = true; break; }
      const { id } = entry;
      const start = id * ROWS_PER_SOURCE, end = (id + 1) * ROWS_PER_SOURCE;
      const missing = typeof input === "string" ? undefined : input.missing[position];
      const rowid = missing ? literal.get(start, end, missing[0])
        : found ? found.get(id) : inSource.get(start, end, useTrigram ? pattern : query);
      if (!rowid || !(missing ? missing.slice(1) : rest).every(term => literal.get(start, end, term))) continue;
      try {
        if (this.current(source, entry)) {
          if (snippets && positions.length < 10) {
            const text: string = this.statement("SELECT c0 FROM body_text_content WHERE id=?").pluck().get(rowid);
            const offset = Math.max(0, text.indexOf(missing?.[0] ?? query) - 20);
            snippets[position] = text.slice(offset, offset + 64).replace(/\s+/g, " ").trim();
          }
          positions.push(position);
          if (positions.length > HISTORY_SESSION_SEARCH_LIMIT) break;
          continue;
        }
      } catch { /* 文件可能在查询时被移除。 */ }
      stale.push(position);
      if (matchesHistoryBodyRevision(entry.signature, source.revision)) processed--;
    }
    const total = scope.reduce((count, item) => count + Number(!item.source.offline), 0);
    const result: SessionBodySearchResult = { positions, status: incomplete ? "partial" : "ready" };
    if (snippets) result.snippets = snippets;
    if (stale.length) result.stale = stale;
    if (processed < total) {
      result.status = "indexing";
      result.progress = { processed, total };
      if (upgrading) result.progress.upgrading = true;
      else if (!this.entries.size) result.progress.initial = true;
    }
    return result;
  }

  /** 后台按时间片处理队首，单个来源失败不妨碍后面的会话。 */
  async sync({ sources, catalogue }: SessionIndexTask): Promise<SessionIndexBatch> {
    const batch: SessionIndexBatch = { processed: 0, written: 0, failed: [], inherited: [] };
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
    const deadline = performance.now() + 150;
    while (batch.processed < sources.length && performance.now() < deadline) {
      const position = batch.processed;
      try {
        const entry = await this.syncSource(sources[position], canWrite, batch);
        if (!entry) break;
        if (entry.dependencies) {
          const parents: CodexHistoryDependency[] = JSON.parse(entry.dependencies);
          batch.inherited.push({ index: position, parents: parents.map((parent) => parent.filePath) });
        }
      } catch (error) {
        if (isDiskSpaceError(error)) {
          writeAllowed = false;
          break;
        }
        batch.failed.push(position);
      }
      batch.processed++;
    }
    if (writeAllowed === false) batch.lowDisk = true;
    return batch;
  }
}

/** 每个子进程只负责读取或写入，退出时关闭本进程的连接。 */
function serveHistoryBodySearch(): void {
  let index: HistoryBodyIndex | undefined;
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  process.on("message", async (task: SessionSearchTask | SessionIndexTask) => {
    try {
      const read = "query" in task;
      if (read && !index && !fs.existsSync(task.dbPath)) {
        process.send?.({ positions: [], status: "indexing" });
        return;
      }
      index ??= new HistoryBodyIndex(task.dbPath, read);
      const result = read ? index.search(task) : await index.sync(task);
      if (process.connected) process.send?.(result);
    } catch (error) {
      if (process.connected) process.send?.({ positions: [], status: isDiskSpaceError(error) ? "lowDisk" : "unavailable" });
    }
  });
  process.once("disconnect", () => { index?.close(); });
}

if (require.main === module) serveHistoryBodySearch();
