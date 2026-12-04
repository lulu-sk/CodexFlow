// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readHistoryFile, type Message, type MessageContent } from "../history";
import { areCodexHistoryDependenciesCurrent, historyFileDependency, isSameHistoryFileIdentity } from "../codexHistoryStorage";
import { parseClaudeSessionFile } from "../agentSessions/claude/parser";
import { uncToWsl, wslToUNC } from "../wsl";
import { Readable } from "node:stream";
import { readBufferHistoryLines } from "../historyLineReader";
import type { CodexHistoryStream } from "../codexRollout";
import type { HistoryLineLocation } from "../historyLineReader";
import { filterHistoryMessages, keysOfItemCanonical } from "../../web/src/features/history/detail-query";
import { buildHistoryActivityGroups } from "../../web/src/features/history/activity-groups";
import { resolveHistoryInlineImageRenderState, hasVisibleHistoryMessageContent } from "../../web/src/features/history/inline-image-model";
import { buildHistoryUserInputMessageKeys } from "../../web/src/features/history/user-input-anchors";
import { isHistoryDetailTypeVisibleByDefault } from "../../web/src/features/history/detail-type-filter";
import { DETAIL_INDEX_BYTES, DETAIL_MAX_SOURCE_BYTES, DETAIL_MAX_RECORD_BYTES, DETAIL_MAX_PAGE_BYTES, DETAIL_MAX_CATALOGUE_BYTES, type DetailProvider, type DetailSnapshot, type DetailQuery, type DetailQueryResult, type DetailView, type HistoryIndexInspection } from "./contracts";
import { assertHistoryPrefix, assertHistoryResourceVersion } from "./source-version";
import { cacheHash } from "./cache-layout";

type Database = any;
type StoredItem = Omit<MessageContent, "text"> & { bodyId: number; textLength: number };
type StoredMessage = Omit<Message, "content"> & { content: StoredItem[]; stableId: string };
type LocalImageLocator = { id: string; mime: string; localPath: string; pointer?: string };
const SCHEMA = 13;

/** 正文只通过当前记录的访问器读取，已扫描的正文不常驻解析器状态。 */
export class HistoryDetailStore {
  private db: Database;
  private messages: Message[] = [];
  private claudeFilePaths?: Promise<Map<string, string>>;
  private closed = false;
  private queries = new Map<string, { views: any[]; result: DetailQueryResult }>();
  private localResources = new Map<string, LocalImageLocator>();
  private metadata!: Omit<DetailSnapshot, "token">;
  private ordinal = 0;
  private outputOrdinal = 0;
  private location!: HistoryLineLocation;
  private retained = new WeakSet<object>();
  private retainedItems = new WeakSet<object>();
  private retainedCount = 0;
  private insertBody: any;
  private getBody: any;
  private updateBody: any;
  private statements = new Map<string, any>();
  private replaying = false;
  private prefix?: DetailSnapshot["prefix"];
  private rawHash?: crypto.Hash;
  private rawBytes = 0;
  private sourceIdentity?: { filePath: string; dev: number; ino: number };

  /** 打开本地派生数据库；数据库路径由服务端计算，界面不能指定。 */
  constructor(readonly directory: string, readonly sourcePath: string, private previousDirectory?: string, indexBytes = DETAIL_INDEX_BYTES, private provider: DetailProvider = "codex", readonlyMode = false) {
    if (!readonlyMode) fs.mkdirSync(directory, { recursive: true });
    const SQLite = require("better-sqlite3");
    this.db = new SQLite(path.join(directory, "index.sqlite"), { readonly: readonlyMode, fileMustExist: readonlyMode, timeout: 1000 });
    try {
    const prepare = this.db.prepare.bind(this.db);
    /** 复用固定 SQL，避免逐记录创建大量原生语句对象及回收开销。 */
    this.db.prepare = (sql: string) => {
      let statement = this.statements.get(sql);
      if (!statement) { statement = prepare(sql); this.statements.set(sql, statement); }
      return statement;
    };
    this.db.pragma("cache_size = -8192");
    if (readonlyMode) { this.getBody = this.db.prepare("SELECT text FROM bodies WHERE id=?"); return; }
    this.db.pragma("journal_mode = DELETE");
    const pageBytes = this.db.pragma("page_size", { simple: true });
    // 回滚日志每页另有头部，预留一小部分空间使数据库与日志合计不超过两倍预算。
    this.db.pragma(`max_page_count = ${Math.floor(indexBytes * 0.99 / pageBytes)}`);
    this.db.exec("CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE IF NOT EXISTS bodies(id INTEGER PRIMARY KEY,text TEXT NOT NULL); CREATE TABLE IF NOT EXISTS messages(position INTEGER PRIMARY KEY,json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS resources(id TEXT PRIMARY KEY,offset INTEGER,length INTEGER,pointer TEXT,mime TEXT);");
    this.db.exec("CREATE TABLE IF NOT EXISTS records(offset INTEGER PRIMARY KEY,length INTEGER,terminated INTEGER,json TEXT NOT NULL)");
    if (!this.db.prepare("PRAGMA table_info(resources)").all().some((column: any) => column.name === "localPath"))
      this.db.exec("ALTER TABLE resources ADD COLUMN localPath TEXT");
    this.insertBody = this.db.prepare("INSERT INTO bodies(text) VALUES (?)");
    this.getBody = this.db.prepare("SELECT text FROM bodies WHERE id=?");
    this.updateBody = this.db.prepare("UPDATE bodies SET text=? WHERE id=?");
    } catch (error) { this.db.close(); throw error; }
  }

  /** 只读打开已提交的快照，续写后的旧版本须通过原始前缀校验。 */
  async read(allowPrefix: boolean, signal?: AbortSignal): Promise<Omit<DetailSnapshot, "token">> {
    const value = this.snapshot();
    if (!value) throw cacheMiss();
    if (path.relative(value.dependencies[0].filePath, this.sourcePath)) throw cacheMiss();
    if (!areCodexHistoryDependenciesCurrent(value.dependencies)) {
      if (!allowPrefix) throw cacheMiss();
      try { await assertHistoryResourceVersion(value.dependencies, value.prefix, signal); }
      catch { throw cacheMiss(); }
    }
    signal?.throwIfAborted();
    this.metadata = value;
    this.loadMessages();
    return value;
  }

  /** 只有当前架构且包含已提交依赖的元数据才视作完整快照。 */
  private snapshot(): Omit<DetailSnapshot, "token"> | undefined {
    const cached = this.db.prepare("SELECT value FROM metadata WHERE key='snapshot'").get();
    if (!cached) return undefined;
    const value = JSON.parse(cached.value);
    return value.schema === SCHEMA && Array.isArray(value.dependencies) && value.dependencies.length && typeof value.version === "string" ? value : undefined;
  }

  /** 校验所有实际来源版本，防止回退、删除或替换后继续提供旧资源。 */
  assertCurrent(): void {
    if (!this.metadata || !areCodexHistoryDependenciesCurrent(this.metadata.dependencies))
      throw new Error("历史来源已更新，请刷新详情");
  }

  /** 在保持协议形状的前提下把图片文本替换为定位引用，不预提取原图。 */
  private mapRecord(record: any, location: HistoryLineLocation): any {
    this.location = location;
    this.ordinal += 1;
    this.outputOrdinal = 0;
    if (this.replaying) return record;
    const insert = this.db.prepare("INSERT OR IGNORE INTO resources(id,offset,length,pointer,mime) VALUES (?,?,?,?,?)");
    /** 遍历对象和工具输出中的嵌套 JSON，定位路径显式标记二次解码。 */
    const visit = (value: any, pointer: any[], depth: number, claudeImageSource = false): void => {
      if (!value || typeof value !== "object") return;
      if (depth > 64) throw new Error("历史记录嵌套层数超过安全预算");
      for (const key of Object.keys(value)) {
        const child = value[key];
        const nextPointer = [...pointer, key];
        const claudeImage = claudeImageSource && key === "data" && typeof child === "string" && !!child.trim();
        const match = typeof child === "string" && (this.provider === "codex" || claudeImage) ? child.match(/^data:(image\/[^;,]+)[^,]*,/i) : null;
        const rawImage = this.provider === "codex" && Array.isArray(value) && pointer[pointer.length - 1] === "images" && typeof child === "string" && child.length > 64 && /^[A-Za-z0-9+/\r\n]+={0,2}$/.test(child);
        if (match || rawImage || claudeImage) {
          const declaredMime = claudeImage && typeof value.media_type === "string" && /^image\/[\w.+-]+$/i.test(value.media_type) ? value.media_type : "";
          const mime = match?.[1] || declaredMime || "image/png";
          // 相同原始图片使用同一占位内容，保留原解析器跨记录的重复输入去重语义。
          const resourceId = crypto.createHash("sha256").update(match ? child : `data:${mime};base64,${child}`).digest("hex");
          insert.run(resourceId, location.offset, location.length, JSON.stringify(nextPointer), mime);
          // 裸编码继续走原解析器的裸编码分支，不能凭占位地址额外推断 MIME 或改写图片说明。
          value[key] = match || claudeImage ? `data:${mime};codexflow-ref=${resourceId};base64,` : `;codexflow-ref=${resourceId};`;
        } else if (child && typeof child === "object") {
          visit(child, nextPointer, depth + 1, this.provider === "claude" && key === "source" && value.type === "image");
        } else if (this.provider === "codex" && typeof child === "string" && /^[\s]*[\[{]/.test(child) && /data:image\//i.test(child)) {
          let parsed: any;
          try { parsed = JSON.parse(child); } catch { continue; }
          visit(parsed, [...nextPointer, { json: true }], depth + 1);
          value[key] = JSON.stringify(parsed);
        }
      }
    };
    visit(record, [], 0);
    if (this.provider === "codex")
      this.db.prepare("INSERT OR REPLACE INTO records(offset,length,terminated,json) VALUES (?,?,?,?)").run(location.offset, location.length, Number(location.terminated), JSON.stringify(record));
    return record;
  }

  /** 重放轻量记录恢复全部跨记录状态，普通文件从最后已提交记录继续读取。 */
  private async readIndexedLines(stream: CodexHistoryStream, onLine: (line: string, location: HistoryLineLocation) => boolean, signal?: AbortSignal): Promise<void> {
    await this.seedAppend(stream, signal);
    const journal = this.db.prepare("SELECT value FROM metadata WHERE key='journal'").get();
    const valid = journal && JSON.parse(journal.value).schema === SCHEMA && areCodexHistoryDependenciesCurrent(JSON.parse(journal.value).dependencies);
    if (!valid) this.db.exec("DELETE FROM records; DELETE FROM resources;");
    this.db.prepare("INSERT OR REPLACE INTO metadata VALUES ('journal',?)").run(JSON.stringify({ schema: SCHEMA, dependencies: stream.codexHistoryDependencies }));
    const last = this.db.prepare("SELECT offset FROM records ORDER BY offset DESC LIMIT 1").get();
    let resumeOffset = last?.offset || 0;
    const ordinary = stream.codexHistoryDependencies.length === 1 && !/\.zst$/i.test(stream.codexHistoryFilePath);
    if (ordinary) {
      const proofRow = this.db.prepare("SELECT value FROM metadata WHERE key='proof'").get();
      const proof = valid && proofRow ? JSON.parse(proofRow.value) : undefined;
      try { this.rawHash = await this.replayHash(stream.codexHistoryFilePath, resumeOffset, proof, signal); }
      catch (error) {
        if (signal?.aborted) throw error;
        this.db.exec("DELETE FROM records; DELETE FROM resources; DELETE FROM metadata WHERE key='proof'");
        resumeOffset = 0;
        this.rawHash = crypto.createHash("sha256");
      }
      this.rawBytes = resumeOffset;
      this.sourceIdentity = { filePath: stream.codexHistoryFilePath, dev: stream.codexHistoryStat.dev, ino: stream.codexHistoryStat.ino };
    }
    this.replaying = true;
    try {
      let cursor = -1;
      while (true) {
        const rows = this.db.prepare("SELECT * FROM records WHERE offset > ? AND offset < ? ORDER BY offset LIMIT 32").all(cursor, resumeOffset);
        if (!rows.length) break;
        for (const row of rows) {
          signal?.throwIfAborted();
          if (!onLine(row.json, { offset: row.offset, length: row.length, terminated: !!row.terminated })) return;
          cursor = row.offset;
        }
      }
    } finally { this.replaying = false; }
    let source: Readable = stream;
    if (ordinary) {
      stream.destroy();
      source = resumeOffset < stream.codexHistoryStat.size ? fs.createReadStream(stream.codexHistoryFilePath, { start: resumeOffset, end: stream.codexHistoryStat.size - 1, highWaterMark: 128 * 1024, signal }) : Readable.from([]);
    } else if (resumeOffset > 0) {
      /** 非可寻址源仅跳过字节，不再次解析或保留前缀图片。 */
      async function* remaining() {
        let skipped = 0;
        for await (const chunk of stream) {
          const buffer = chunk as Buffer;
          const begin = Math.max(0, resumeOffset - skipped);
          skipped += buffer.length;
          if (begin < buffer.length) yield buffer.subarray(begin);
        }
      }
      source = Readable.from(remaining(), { objectMode: false, signal });
    }
    try {
      const hash = this.rawHash;
      const owner = this;
      /** 直接对实际读取字节计算校验，不依赖 JSON 重编码或文件增长推断。 */
      async function* checkedBytes() {
        for await (const chunk of source) {
          if (ordinary && hash) { hash.update(chunk); owner.rawBytes += (chunk as Buffer).length; }
          yield chunk;
        }
      }
      await readBufferHistoryLines(Readable.from(checkedBytes(), { objectMode: false, signal }), (line, location) => {
        const original = { ...location, offset: location.offset + resumeOffset };
        // 损坏行也保存位置，恢复后的跳过计数与原解析器一致。
        const proceed = onLine(line, original);
        if (!this.db.prepare("SELECT 1 FROM records WHERE offset=?").get(original.offset))
          this.db.prepare("INSERT INTO records(offset,length,terminated,json) VALUES (?,?,?,?)").run(original.offset, original.length, Number(original.terminated), line);
        return proceed;
      }, { maxLineBytes: DETAIL_MAX_RECORD_BYTES });
      if (ordinary) {
        const digest = this.rawHash!.copy().digest("hex");
        if (this.rawBytes !== stream.codexHistoryStat.size || digest !== await this.hashPrefix(stream.codexHistoryFilePath, stream.codexHistoryStat.size, signal)) throw new Error("历史读取期间来源前缀发生改变，请重试");
        this.prefix = { filePath: stream.codexHistoryFilePath, size: stream.codexHistoryStat.size, dev: stream.codexHistoryStat.dev, ino: stream.codexHistoryStat.ino, hash: digest };
        this.db.prepare("INSERT OR REPLACE INTO metadata VALUES ('prefix',?)").run(JSON.stringify(this.prefix));
      }
    } finally { source.destroy(); }
  }

  /** 在同一字节遍历中校验提交证据，并恢复继续计算所需的哈希状态。 */
  private async replayHash(source: string, resume: number, proof: any, signal?: AbortSignal): Promise<crypto.Hash> {
    if (!resume) return crypto.createHash("sha256");
    if (!proof || proof.size < resume) throw new Error("历史恢复检查点缺少完整字节证据");
    const hash = crypto.createHash("sha256");
    let checkpoint: crypto.Hash | undefined;
    let position = 0;
    for await (const chunk of fs.createReadStream(source, { start: 0, end: proof.size - 1, highWaterMark: 256 * 1024, signal })) {
      const buffer = chunk as Buffer;
      const count = Math.max(0, Math.min(buffer.length, resume - position));
      if (!checkpoint && position + buffer.length >= resume) {
        hash.update(buffer.subarray(0, count)); checkpoint = hash.copy(); hash.update(buffer.subarray(count));
      } else hash.update(buffer);
      position += buffer.length;
    }
    if (position !== proof.size || hash.digest("hex") !== proof.hash || !checkpoint) throw new Error("历史恢复检查点对应的来源前缀已改变");
    return checkpoint;
  }

  /** 完整核验旧前缀，不能仅凭文件变大推断为追加；读取只占固定缓冲区。 */
  private async hashPrefix(source: string, bytes: number, signal?: AbortSignal): Promise<string> {
    const hash = crypto.createHash("sha256");
    if (bytes > 0) for await (const chunk of fs.createReadStream(source, { start: 0, end: bytes - 1, highWaterMark: 256 * 1024, signal })) hash.update(chunk);
    return hash.digest("hex");
  }

  /** 逐条落盘完整 Claude 消息，并在追加期间只发布已核对的旧前缀。 */
  private async readClaudeHistory(mapRecord: (record: unknown, location: HistoryLineLocation) => void, signal?: AbortSignal) {
    const file = this.sourcePath;
    const stat = await fs.promises.stat(file);
    if (!stat.isFile() || stat.size > DETAIL_MAX_SOURCE_BYTES) throw new Error("历史来源超过安全读取预算");
    const dependency = historyFileDependency(file, stat);
    const hash = crypto.createHash("sha256");
    let bytes = 0;
    /** 为图片记录提供真实字节位置，并记录此次已经读取的源前缀。 */
    async function* scan() {
      if (stat.size === 0) return;
      const stream = fs.createReadStream(file, { end: stat.size - 1, highWaterMark: 128 * 1024, signal });
      try {
        for await (const chunk of stream) {
          hash.update(chunk);
          bytes += chunk.length;
          yield chunk;
        }
      } finally { stream.destroy(); }
    }
    const parsed = await parseClaudeSessionFile(file, stat, {
      maxLines: 50_000, signal,
      detailIndex: {
        readLines: (visit) => readBufferHistoryLines(Readable.from(scan(), { objectMode: false, signal }), visit, {
          maxLineBytes: DETAIL_MAX_RECORD_BYTES, skipOversizedLines: true,
        }),
        mapRecord, retainMessage: (message) => this.retainMessage(message),
      },
    });
    signal?.throwIfAborted();
    const digest = hash.digest("hex");
    const current = await fs.promises.stat(file);
    if (!isSameHistoryFileIdentity(current, stat) || current.size < stat.size) throw new Error("历史来源已被替换或截断");
    if (historyFileDependency(file, current).signature !== dependency.signature
      && (current.size === stat.size || bytes !== stat.size || await this.hashPrefix(file, stat.size, signal) !== digest))
      throw new Error("历史读取期间来源前缀发生改变，请重试");
    if (bytes === stat.size) this.prefix = { filePath: file, size: stat.size, dev: stat.dev, ino: stat.ino, hash: digest };
    return { ...parsed, codexHistoryDependencies: [dependency] };
  }

  /** 只有完整旧前缀一致的普通单源追加才重用轻量记录；其他版本重新建索引。 */
  private async seedAppend(stream: CodexHistoryStream, signal?: AbortSignal): Promise<void> {
    if (!this.previousDirectory || this.previousDirectory === this.directory || stream.codexHistoryDependencies.length !== 1 || /\.zst$/i.test(stream.codexHistoryFilePath)
      || this.db.prepare("SELECT 1 FROM records LIMIT 1").get()) return;
    let previous: Database;
    try { previous = new (require("better-sqlite3"))(path.join(this.previousDirectory, "index.sqlite"), { readonly: true, fileMustExist: true }); }
    catch { return; }
    try {
      const snapshot = previous.prepare("SELECT value FROM metadata WHERE key='snapshot'").get();
      const prefix = previous.prepare("SELECT value FROM metadata WHERE key IN ('prefix','proof') ORDER BY key LIMIT 1").get();
      const journal = previous.prepare("SELECT value FROM metadata WHERE key='journal'").get();
      if (!prefix || !(snapshot ? JSON.parse(snapshot.value).schema === SCHEMA : journal && JSON.parse(journal.value).schema === SCHEMA)) return;
      const old = JSON.parse(prefix.value);
      const stat = stream.codexHistoryStat;
      if (!(stat.size >= old.size) || stat.dev !== old.dev || stat.ino !== old.ino || await this.hashPrefix(stream.codexHistoryFilePath, old.size, signal) !== old.hash) return;
      this.db.prepare("ATTACH DATABASE ? AS previous").run(path.join(this.previousDirectory, "index.sqlite"));
      this.db.exec("INSERT INTO records(offset,length,terminated,json) SELECT offset,length,terminated,json FROM previous.records; INSERT INTO resources(id,offset,length,pointer,mime,localPath) SELECT id,offset,length,pointer,mime,localPath FROM previous.resources;");
      this.db.prepare("INSERT OR REPLACE INTO metadata VALUES ('journal',?)").run(JSON.stringify({ schema: SCHEMA, dependencies: stream.codexHistoryDependencies }));
      this.db.prepare("INSERT OR REPLACE INTO metadata VALUES ('proof',?)").run(JSON.stringify(old));
    } finally { previous.close(); }
  }

  /** 外置消息正文并保留可更新访问器，使后续差异合并和耗时补充仍使用原对象。 */
  private retainMessage(message: Message): void {
    if (!this.retained.has(message)) {
      this.retained.add(message);
      if (++this.retainedCount > 100000) throw new Error("历史消息目录超过安全预算");
      (message as any).stableId = `r${this.ordinal}m${this.outputOrdinal++}`;
    }
    for (const item of message.content) {
      if (this.retainedItems.has(item)) continue;
      this.retainedItems.add(item);
      const text = String(item.text || "");
      const bodyId = Number(this.insertBody.run(text).lastInsertRowid);
      Object.defineProperty(item, "text", {
        enumerable: true, configurable: true,
        /** 按需读当前正文，不把历史全部正文重新物化到内存。 */
        get: () => String(this.getBody.get(bodyId)?.text || ""),
        /** 差异更新写回同一正文位置，保留原合并优先级。 */
        set: (value: string) => { this.updateBody.run(String(value || ""), bodyId); },
      });
      Object.defineProperty(item, "bodyId", { value: bodyId, enumerable: true });
    }
  }

  /** 加载已有有效索引，或复用原解析器逐条建立可分页的正文索引。 */
  async open(signal?: AbortSignal): Promise<Omit<DetailSnapshot, "token">> {
    const value = this.snapshot();
    if (value && areCodexHistoryDependenciesCurrent(value.dependencies)) {
        this.metadata = value;
        this.loadMessages();
        return this.metadata;
    }
    this.db.exec("DELETE FROM metadata WHERE key='snapshot'; DELETE FROM messages; DELETE FROM bodies;");
    if (this.provider === "claude") this.db.exec("DELETE FROM resources;");
    this.db.exec("BEGIN");
    let batch = 0;
    try {
      /** 按固定批次提交，以有界事务写入正文和图片位置。 */
      const mapRecord = (record: unknown, location: HistoryLineLocation) => {
          if (++batch % 128 === 0) {
            if (this.rawHash && this.sourceIdentity) this.db.prepare("INSERT OR REPLACE INTO metadata VALUES ('proof',?)").run(JSON.stringify({ ...this.sourceIdentity, size: this.rawBytes, hash: this.rawHash.copy().digest("hex") }));
            this.db.exec("COMMIT; BEGIN");
          }
          return this.mapRecord(record, location);
      };
      const parsed = this.provider === "claude" ? await this.readClaudeHistory(mapRecord, signal) : await readHistoryFile(this.sourcePath, {
        cache: false, maxLines: 0, maxBytes: DETAIL_MAX_SOURCE_BYTES, maxLineBytes: DETAIL_MAX_RECORD_BYTES, signal,
        mapRecord, retainMessage: (message) => this.retainMessage(message),
        readLines: (stream, onLine) => this.readIndexedLines(stream, onLine, signal),
      });
      const types: Record<string, boolean> = {};
      let textSize = 0;
      let catalogueBytes = 0;
      const insert = this.db.prepare("INSERT INTO messages VALUES (?,?)");
      for (let index = 0; index < parsed.messages.length; index++) {
        if (index && index % 128 === 0) { signal?.throwIfAborted(); this.db.exec("COMMIT; BEGIN"); }
        const message = parsed.messages[index];
        // 近邻用户消息合并可能后补内容，最终目录落盘前补齐这些内容的正文访问器。
        this.retainMessage(message);
        const content = message.content.map((item) => {
          const length = item.text.length;
          textSize += length;
          for (const key of keysOfItemCanonical(item)) types[key] = isHistoryDetailTypeVisibleByDefault(key);
          const { text, ...rest } = item;
          return { ...rest, textLength: length };
        });
        const json = JSON.stringify({ ...message, content });
        catalogueBytes += Buffer.byteLength(json);
        if (catalogueBytes > DETAIL_MAX_CATALOGUE_BYTES) throw new Error("历史轻量目录超过安全预算");
        insert.run(index, json);
      }
      this.metadata = { schema: SCHEMA, version: crypto.randomUUID(), id: parsed.id, title: parsed.title, date: parsed.date,
        messageCount: parsed.messages.length, textSize, skippedLines: parsed.skippedLines,
        types: this.normalizeTypes(types), dependencies: parsed.codexHistoryDependencies || [], prefix: this.prefix } as any;
      if (!this.prefix) this.assertCurrent();
      else {
        const current = fs.statSync(this.sourcePath);
        if (!isSameHistoryFileIdentity(current, this.prefix) || current.size < this.prefix.size) throw new Error("历史来源已被替换或截断");
      }
      signal?.throwIfAborted();
      this.db.prepare("INSERT INTO metadata VALUES ('snapshot',?)").run(JSON.stringify(this.metadata));
      this.db.exec("COMMIT");
      if (this.db.prepare("PRAGMA database_list").all().some((item: any) => item.name === "previous")) this.db.exec("DETACH DATABASE previous");
      this.messages = parsed.messages;
      return this.metadata;
    } catch (error) { if (this.db.inTransaction) this.db.exec("ROLLBACK"); throw error; }
  }

  /** 与界面保持相同的父类型去重，不改变用户已熟悉的筛选选项。 */
  private normalizeTypes(types: Record<string, boolean>): Record<string, boolean> {
    for (const key of Object.keys(types))
      if (key.startsWith("message.") && Object.hasOwnProperty.call(types, key.slice(8))
        && ["input_text", "output_text", "text", "code", "json", "instructions", "environment_context", "summary"].includes(key.slice(8))) delete types[key];
    return types;
  }

  /** 从持久化目录恢复正文访问器，热打开不再扫描源文件或加载图片。 */
  private loadMessages(): void {
    this.messages = [];
    for (const row of this.db.prepare("SELECT json FROM messages ORDER BY position").iterate()) {
      const message: StoredMessage = JSON.parse(row.json);
      for (const item of message.content) Object.defineProperty(item, "text", {
        enumerable: true,
        /** 已建索引正文从数据库按条读取。 */
        get: () => String(this.getBody.get(item.bodyId)?.text || ""),
      });
      this.messages.push(message as unknown as Message);
    }
  }

  /** 批量匹配现有工具记录，耗时较长时让正文查询和分页先处理。 */
  async findFileReferences(relativePaths: string[]): Promise<string[][]> {
    if (this.provider !== "claude" || !relativePaths.length) return relativePaths.map(() => []);
    const files = await (this.claudeFilePaths ??= this.collectClaudeFilePaths());
    const results: string[][] = [];
    let nextYield = performance.now() + 8;
    for (const relativePath of relativePaths) {
      const suffix = "/" + relativePath.replace(/\\/g, "/").replace(/\/$/, "");
      const lowerSuffix = suffix.toLowerCase();
      const targets = new Map<string, string>();
      for (const [key, absolute] of files) {
        const ending = key.startsWith("/") && !key.startsWith("//") ? suffix : lowerSuffix;
        // 记录的文件本身或其上级目录都可能是引用目标。
        const index = key.endsWith(ending) ? key.length - ending.length : key.lastIndexOf(ending + "/");
        if (index < 0) continue;
        const end = index + ending.length;
        targets.set(key.slice(0, end), absolute.slice(0, absolute.length - key.length + end));
      }
      results.push([...targets.values()]);
      if (performance.now() < nextYield) continue;
      await this.yieldFileReferenceLookup();
      nextYield = performance.now() + 8;
    }
    return results;
  }

  /** 仅在首次查链接时读取现有工具正文，同时给分页留下处理机会。 */
  private async collectClaudeFilePaths(): Promise<Map<string, string>> {
    const files = new Map<string, string>();
    let nextYield = performance.now() + 8;
    for (const message of this.messages) {
      if (performance.now() >= nextYield) {
        await this.yieldFileReferenceLookup();
        nextYield = performance.now() + 8;
      }
      for (const item of message.content) {
        if (item.type !== "tool_call") continue;
        const text = item.text;
        const input = text.slice(text.indexOf("\n") + 1);
        if (!input.startsWith("{") || !input.includes('"file_path":')) continue;
        try {
          const recorded = JSON.parse(input).file_path;
          if (typeof recorded !== "string" || recorded.length > 4096 || recorded.includes("\0")) continue;
          const file = this.normalizeClaudeFilePath(recorded);
          if (file) files.set(file.key, file.path);
        } catch {}
      }
    }
    return files;
  }

  /** 切换会话后停止读取已经释放的正文。 */
  private async yieldFileReferenceLookup(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (this.closed) throw new Error("历史服务会话已释放");
  }

  /** 保留 WSL 路径大小写，并用会话来源确定发行版。 */
  private normalizeClaudeFilePath(recorded: string): { key: string; path: string } | undefined {
    const wsl = uncToWsl(recorded.replace(/\//g, "\\"));
    const raw = (wsl?.wslPath || recorded).replace(/\\/g, "/");
    if (/^[a-z]:\//i.test(raw) || /^\/\/[^?.\/][^/]*\/[^/]+\//.test(raw)) {
      const absolute = path.win32.normalize(raw);
      return { key: absolute.replace(/\\/g, "/").toLowerCase(), path: absolute };
    }
    if (!raw.startsWith("/") || raw.startsWith("//")) return;
    const absolute = path.posix.normalize(raw);
    if (process.platform !== "win32") return { key: absolute, path: absolute };
    const mount = /^\/mnt\/([a-z])\/(.+)$/i.exec(absolute);
    if (mount) return this.normalizeClaudeFilePath(`${mount[1]}:/${mount[2]}`);
    const distro = wsl?.distro || uncToWsl(this.sourcePath)?.distro;
    if (distro) return { key: `/${distro.toLowerCase()}${absolute}`, path: wslToUNC(absolute, distro) };
  }

  /** 生成全局查询和导航目录；大正文仍留在数据库，页面加载与全局语义解耦。 */
  query(args: DetailQuery, token: string): DetailQueryResult {
    const session: any = { id: this.metadata.id, messages: this.messages };
    const filtered = filterHistoryMessages(session, args.filter, args.search.trim().toLowerCase(), args.mode, 100000);
    const inlineImages = resolveHistoryInlineImageRenderState(filtered.messages as any, 50000, true, this.messages);
    const views = filtered.messages.filter((view) => hasVisibleHistoryMessageContent(view.message, view.messageKey, inlineImages));
    const visibleKeys = new Set(views.map((view) => view.messageKey));
    const result: DetailQueryResult = {
      queryId: crypto.randomUUID(),
      views: views.map((view) => this.lightView(view, token)),
      matches: filtered.matches.filter((match) => visibleKeys.has(match.messageKey)),
      groups: buildHistoryActivityGroups(this.messages as any).map((group) => ({ ...group, id: `${this.messages[group.anchorIndex].turnId || "legacy"}:${(this.messages[group.anchorIndex] as any).stableId}` })),
      inputKeys: buildHistoryUserInputMessageKeys(views as any),
      inlineImages,
    };
    for (const matches of inlineImages.matchesByTextItemKey.values())
      for (const match of matches) match.image = this.resourceURLs({ ...match.image }, token, match.path);
    if (Buffer.byteLength(JSON.stringify(result, (_key, value) => value instanceof Map ? [...value] : value instanceof Set ? [...value] : value)) > DETAIL_MAX_CATALOGUE_BYTES)
      throw new Error("历史查询目录超过安全预算，请缩小筛选范围");
    this.queries.set(result.queryId, { views, result });
    while (this.queries.size > 3) this.queries.delete(this.queries.keys().next().value!);
    return result;
  }

  /** 输出轻量占位视图；可见正文由独立页面请求读取，不用摘要参与搜索或文件操作。 */
  private lightView(view: any, token: string): DetailView {
    return { ...view, message: { ...view.message, bodyPending: true, textLength: view.message.content.reduce((n: number, item: any) => n + item.text.length, 0),
      content: view.message.content.map((item: any) => {
        const { text, ...rest } = item;
        return this.resourceURLs({ ...rest, text: text.trim() ? "…" : "" }, token);
      }) } };
  }

  /** 图片配对完成后，为本地图与内嵌图发放同一个资源地址。 */
  private resourceURLs(item: any, token: string, linkedPath?: string): any {
    if (item.type !== "image") return item;
    const sources = [item.src, item.fallbackSrc].map((value) => String(value || ""));
    const embedded = sources.map((value) => value.match(/;codexflow-ref=([a-f0-9]{64});/)?.[1]).find(Boolean);
    const local = linkedPath || item.localPath || sources.find((value) => /^file:\/\//i.test(value));
    const id = local ? this.registerLocalResource(local, item.mimeType, embedded) : embedded;
    if (id) {
      item.src = `codexflow-history://${token}/${id}`;
      delete item.fallbackSrc;
    }
    return item;
  }

  /** 本地图配对由当前查询产生，定位随详情连接释放，保留已显示图片的地址且无需改写索引。 */
  private registerLocalResource(source: string, mime?: string, fallback?: string): string {
    const id = crypto.createHash("sha256").update(JSON.stringify([source, fallback])).digest("hex");
    if (!this.localResources.has(id)) this.localResources.set(id, { id, mime: mime || "image/png", localPath: source, pointer: fallback });
    return id;
  }

  /** 按原始序号读取当前查询的完整消息正文，控制单次跨进程传输。 */
  page(queryId: string, indices: number[], token: string): DetailView[] {
    const query = this.queries.get(queryId);
    if (!query) throw new Error("历史查询已过期，请重试");
    const wanted = new Set(indices);
    const output: DetailView[] = [];
    let bytes = 0;
    for (const view of query.views) {
      if (!wanted.has(view.originalIndex)) continue;
      const content = view.message.content.map((item: any) => this.resourceURLs({ ...item }, token));
      const value = { ...view, message: { ...view.message, content } };
      bytes += Buffer.byteLength(JSON.stringify(value));
      if (bytes > DETAIL_MAX_PAGE_BYTES) throw new Error("历史正文页超过安全传输预算");
      output.push(value as any);
    }
    return output;
  }

  /** 完整输出仅应用类型筛选，保持复制和导出的既有格式及范围。 */
  *textChunks(filter: Record<string, boolean>): Generator<string> {
    for (const message of this.messages) {
      const items = message.content.filter((item) => {
        const keys = keysOfItemCanonical(item);
        if (keys.includes("developer") && Object.hasOwnProperty.call(filter, "developer") && !filter.developer) return false;
        return keys.some((key) => Object.hasOwnProperty.call(filter, key) && filter[key]) || !!filter.other;
      });
      if (!items.length) continue;
      yield `\n\n[${message.role}]`;
      for (const item of items) yield `\n${item.type ? `${item.type}:` : ""}\n${item.text}`;
    }
  }

  /** 返回单张图片在逻辑源记录中的位置，不返回整套图片或任意文件路径。 */
  resource(id: string): any {
    const lookup = this.db.prepare("SELECT * FROM resources WHERE id=?");
    const locator = this.localResources.get(id) ?? lookup.get(id);
    if (locator?.localPath && locator.pointer) return { ...locator, fallback: lookup.get(locator.pointer) };
    return locator;
  }

  /** 释放查询、正文访问器及数据库连接。 */
  close(): void { this.closed = true; this.queries.clear(); this.localResources.clear(); this.messages = []; this.db.close(); }
}

/** 未命中时交回主进程决定是否写入恢复、建库或保留旧版本。 */
function cacheMiss(): Error { return Object.assign(new Error("历史详情索引需要重建"), { code: "HISTORY_CACHE_MISS" }); }

/** 在后台从已提交元数据判断快照和中断记录是否值得迁移或保留。 */
export async function inspectHistoryIndex(directory: string, normalize = false, verifySource = true): Promise<HistoryIndexInspection> {
  const result: HistoryIndexInspection = { complete: false, valid: false, deferred: false, resumable: false };
  let db: Database;
  try {
    db = new (require("better-sqlite3"))(path.join(directory, "index.sqlite"), { readonly: !normalize, fileMustExist: true, timeout: 1000 });
    if (normalize && db.pragma("journal_mode = DELETE", { simple: true }) !== "delete") throw new Error("历史索引需要恢复写入日志");
    const entries = new Map(db.prepare("SELECT key,value FROM metadata WHERE key IN ('snapshot','journal','prefix','proof')").all().map((row: any) => [row.key, JSON.parse(row.value)]));
    const snapshot = entries.get("snapshot") as DetailSnapshot & { schema?: number } | undefined;
    const journal = entries.get("journal") as { schema: number; dependencies: DetailSnapshot["dependencies"] } | undefined;
    result.complete = snapshot?.schema === SCHEMA && typeof snapshot.version === "string" && !!snapshot.dependencies?.length;
    const deps = result.complete ? snapshot!.dependencies : journal?.schema === SCHEMA ? journal.dependencies : undefined;
    if (!deps?.length) return result;
    const proof = (entries.get(result.complete ? "prefix" : "proof") || snapshot?.prefix) as DetailSnapshot["prefix"];
    const source = proof?.filePath ?? deps[0].filePath;
    result.source = cacheHash(result.complete && !journal ? `claude:${source}` : source);
    if (result.complete) db.prepare("SELECT position,json FROM messages ORDER BY position LIMIT 1").get();
    if (!verifySource) return result;
    const accessible = await Promise.all(deps.map(({ filePath }) => fs.promises.stat(filePath).then(() => true, () => false)));
    const current = areCodexHistoryDependenciesCurrent(deps);
    result.deferred = !current && accessible.includes(false);
    const prefixValid = proof && !result.deferred && (!result.complete || !current) && await assertHistoryPrefix(proof).then(() => true, () => false);
    if ((result.complete ? current || (deps.length === 1 && prefixValid) : proof ? prefixValid : current)) {
      result.valid = result.complete;
      result.resumable = !result.complete && (proof ? !!db.prepare("SELECT 1 FROM records LIMIT 1").get() : current && !!db.prepare("SELECT 1 FROM records LIMIT 1").get());
    }
    return result;
  } catch (error) { if (normalize) throw error; return { complete: false, valid: false, deferred: false, resumable: false }; }
  finally { db?.close(); }
}
