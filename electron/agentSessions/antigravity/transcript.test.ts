// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverAntigravitySessionFiles } from "./discovery";
import { parseAntigravitySessionFile } from "./parser";

const Database = require("better-sqlite3") as new (filename: string) => {
  exec(sql: string): void;
  prepare(sql: string): { run(...args: unknown[]): void };
  close(): void;
};

let home = "";

/**
 * 在临时数据目录写入一个新版 transcript，返回其路径。
 */
function writeTranscript(dataDir: string, id: string, lines: string[]): string {
  const logs = path.join(dataDir, "brain", id, ".system_generated", "logs");
  fs.mkdirSync(logs, { recursive: true });
  const file = path.join(logs, "transcript_full.jsonl");
  fs.writeFileSync(file, lines.join("\n"), "utf8");
  return file;
}

/**
 * 创建与 agy 结构一致的 conversation_summaries 索引。
 */
function writeSummaries(dataDir: string, rows: Array<{ id: string; title?: string; preview?: string; workspace?: string; time?: string; steps?: number }>): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new Database(path.join(dataDir, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, preview TEXT, step_count INTEGER, last_modified_time DATETIME, workspace_uris TEXT)");
  const insert = db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)");
  for (const row of rows)
    insert.run(row.id, row.title || "", row.preview || "", row.steps ?? 3, row.time || "2026-07-09 02:36:39.2286723+00:00", JSON.stringify(row.workspace ? [row.workspace] : []));
  db.close();
}

/**
 * 读取文件 stat 后解析。
 */
async function parse(filePath: string, summaryOnly = false) {
  return await parseAntigravitySessionFile(filePath, fs.statSync(filePath), { summaryOnly });
}

beforeEach(() => {
  delete (global as any).__antigravityDatabaseCtorForTest;
  home = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-agy-transcript-"));
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("Antigravity transcript 与索引会话", () => {
  it("解析新版 transcript：只显示用户输入、同一步骤取最后一条、容忍残缺尾行，并用索引补工作目录", async () => {
    const cli = path.join(home, ".gemini", "antigravity-cli");
    writeSummaries(cli, [{ id: "conv-1", workspace: "file:///C:/work/demo%20app" }]);
    const file = writeTranscript(cli, "conv-1", [
      JSON.stringify({ step_index: 0, type: "USER_INPUT", source: "USER_EXPLICIT", created_at: "2026-10-15T08:00:00Z", content: "<USER_REQUEST>\nfix the build\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nlocal time\n</ADDITIONAL_METADATA>" }),
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", source: "MODEL", content: "draft" }),
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", source: "MODEL", content: "done", thinking: "plan" }),
      JSON.stringify({ step_index: 2, type: "ERROR_MESSAGE", source: "SYSTEM", error: "quota exceeded" }),
      "{\"step_index\":3,",
    ]);

    const details = await parse(file);
    expect(details.shadowed).toBe(false);
    expect(details.id).toBe("antigravity:conv-1");
    expect(details.resumeId).toBe("conv-1");
    expect(details.preview).toBe("fix the build");
    expect(details.cwd).toBe("C:\\work\\demo app");
    expect(details.skippedLines).toBe(1);
    expect(details.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(details.messages[0].content[0].text).toBe("fix the build");
    expect(details.messages[1].content.map((c) => [c.type, c.text])).toEqual([["reasoning", "plan"], ["output_text", "done"]]);
    expect(details.messages[2].content[0].text).toBe("quota exceeded");
  });

  it("同一会话已有旧版 DB 时跳过 transcript；空 transcript 且索引无内容时跳过", async () => {
    const cli = path.join(home, ".gemini", "antigravity-cli");
    fs.mkdirSync(path.join(cli, "conversations"), { recursive: true });
    fs.writeFileSync(path.join(cli, "conversations", "conv-db.db"), "");
    const shadowed = writeTranscript(cli, "conv-db", [JSON.stringify({ step_index: 0, type: "USER_INPUT", content: "hi" })]);
    const empty = writeTranscript(cli, "conv-empty", []);

    expect((await parse(shadowed, true)).shadowed).toBe(true);
    expect((await parse(empty, true)).shadowed).toBe(true);
    expect(await discoverAntigravitySessionFiles(path.join(cli, "brain"))).toEqual([empty]);
  });

  it("IDE 加密 pb 只用 antigravity-cli 索引里的摘要；无索引或空会话时跳过", async () => {
    const gemini = path.join(home, ".gemini");
    writeSummaries(path.join(gemini, "antigravity-cli"), [
      { id: "ide-1", preview: "refactor the parser", workspace: "file:///G:/proj/app", time: "2026-03-16 10:00:00+00:00", steps: 120 },
      { id: "ide-empty", time: "0001-01-01 00:00:00+00:00", steps: 0 },
    ]);
    const conversations = path.join(gemini, "antigravity", "conversations");
    fs.mkdirSync(conversations, { recursive: true });
    for (const id of ["ide-1", "ide-empty", "ide-unknown"]) fs.writeFileSync(path.join(conversations, `${id}.pb`), "encrypted");

    const details = await parse(path.join(conversations, "ide-1.pb"));
    expect(details.shadowed).toBe(false);
    expect(details.preview).toBe("refactor the parser");
    expect(details.cwd).toBe("G:\\proj\\app");
    expect(details.date).toBe(Date.parse("2026-03-16T10:00:00Z"));
    expect(details.messages[0].content[0].text).toContain("conversation_id: ide-1");
    expect((await parse(path.join(conversations, "ide-empty.pb"), true)).shadowed).toBe(true);
    expect((await parse(path.join(conversations, "ide-unknown.pb"), true)).shadowed).toBe(true);
  });
});
