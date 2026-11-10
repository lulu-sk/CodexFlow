// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { readCcSwitchHistoryBodies } from "./historySessionSearchWorker";
import { HISTORY_SESSION_SEARCH_LIMIT } from "./agentSessions/shared/sessionSearch";

it("按字面查找中英文正文，只接受范围内且签名仍有效的会话", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "history-search-fixture-"));
  try {
    const file = path.join(root, "indexed.jsonl");
    const stale = path.join(root, "stale.jsonl");
    const other = path.join(root, "outside.jsonl");
    const dbPath = path.join(root, "session-index.db");
    const SQLite = require("better-sqlite3");
    const db = new SQLite(dbPath);
    try {
      db.exec(`PRAGMA user_version=2;
        CREATE TABLE indexed_sources(id INTEGER PRIMARY KEY, provider_id TEXT, source_path TEXT, modified_ns INTEGER, len INTEGER);
        CREATE VIRTUAL TABLE message_text USING fts5(text UNINDEXED, normalized, tokenize='trigram case_sensitive 1');`);
      const source = db.prepare("INSERT INTO indexed_sources VALUES (?, 'codex', ?, ?, ?)");
      const message = db.prepare("INSERT INTO message_text(rowid,text,normalized) VALUES (?, ?, ?)");
      for (const [index, filePath] of [other, stale, file].entries()) {
        const id = index + 1;
        fs.writeFileSync(filePath, "{}\n", "utf8");
        const signature = fs.statSync(filePath, { bigint: true });
        source.run(id, filePath, signature.mtimeNs, signature.size);
        const text = '正文短语 example"value';
        message.run(id * 2 ** 24, text, text);
      }
    } finally {
      db.close();
    }
    fs.appendFileSync(stale, "{}\n", "utf8");
    const scope = [stale, file].map((filePath) => ({ providerId: "codex", filePath }));
    expect(readCcSwitchHistoryBodies(dbPath, "正文", scope)).toEqual({ positions: [1], status: "ready" });
    expect(readCcSwitchHistoryBodies(dbPath, 'example"value', scope)).toEqual({ positions: [1], status: "ready" });
    expect(readCcSwitchHistoryBodies(dbPath, "没有命中", scope)).toEqual({ positions: [], status: "ready" });
    expect(readCcSwitchHistoryBodies(dbPath, "正文", [{ providerId: "claude", filePath: file }])).toEqual({ positions: [], status: "unavailable" });
    // 第一条已确认后推进时钟，验证软时限不会丢掉已找到的结果。
    const statSync = fs.statSync;
    let expired = false;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => expired ? 4000 : 1000);
    const statSpy = vi.spyOn(fs, "statSync").mockImplementation(((filePath: string, options: fs.StatOptions) => {
      const result = statSync(filePath, options);
      if (filePath === file) expired = true;
      return result;
    }) as typeof fs.statSync);
    try {
      expect(readCcSwitchHistoryBodies(dbPath, "example", [...scope, { providerId: "codex", filePath: other }]))
        .toEqual({ positions: [1], status: "partial" });
    } finally {
      statSpy.mockRestore();
      clock.mockRestore();
    }
  } finally {
    for (const entry of fs.readdirSync(root)) fs.unlinkSync(path.join(root, entry));
    fs.rmdirSync(root);
  }
});

it.each([false, true])("常见词先核验最新会话，候选扫描超时=%s", (scanTimedOut) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "history-search-common-"));
  const dbPath = path.join(root, "search.db");
  const SQLite = require("better-sqlite3");
  try {
    const db = new SQLite(dbPath);
    const sources = Array.from({ length: 3000 }, (_, index) => ({ providerId: "codex", filePath: `/sessions/${index}.jsonl` }));
    try {
      db.exec(`PRAGMA user_version=2;
        CREATE TABLE indexed_sources(id INTEGER PRIMARY KEY, provider_id TEXT, source_path TEXT, modified_ns INTEGER, len INTEGER);
        CREATE VIRTUAL TABLE message_text USING fts5(text UNINDEXED, normalized, tokenize='trigram case_sensitive 1');`);
      const source = db.prepare("INSERT INTO indexed_sources VALUES (?, 'codex', ?, 1, 3)");
      const message = db.prepare("INSERT INTO message_text(rowid,text,normalized) VALUES (?, 'common', 'common')");
      db.transaction(() => {
        for (const [position, item] of sources.entries()) {
          const id = sources.length - position;
          source.run(id, item.filePath);
          message.run(id * 2 ** 24);
        }
      })();
    } finally {
      db.close();
    }
    let elapsed = 0;
    let clockReads = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => (
      (scanTimedOut && ++clockReads > sources.length + 1500 ? 1501 : 0) + elapsed
    ));
    const stat = fs.statSync;
    const disk = vi.spyOn(fs, "statSync").mockImplementation(((filePath: string, options: fs.StatOptions) => {
      if (!filePath.startsWith("/sessions/")) return stat(filePath, options);
      elapsed++;
      return { isFile: () => true, size: 3n, mtimeNs: 1n };
    }) as typeof fs.statSync);
    try {
      const result = readCcSwitchHistoryBodies(dbPath, "common", sources);
      expect(result).toEqual({
        positions: Array.from({ length: HISTORY_SESSION_SEARCH_LIMIT + 1 }, (_, index) => index),
        status: scanTimedOut ? "partial" : "ready",
      });
      expect(elapsed).toBe(HISTORY_SESSION_SEARCH_LIMIT + 1);
    } finally {
      disk.mockRestore();
      clock.mockRestore();
    }
  } finally {
    fs.unlinkSync(dbPath);
    fs.rmdirSync(root);
  }
});
