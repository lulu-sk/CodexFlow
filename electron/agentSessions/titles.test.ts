// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HistorySummary } from "../history";
import { readAgentSessionTitles } from "./titles";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "agent-titles-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

/** 创建去标识化的已索引会话及其标题文件。 */
async function fixture(providerId: HistorySummary["providerId"], content: string, extension = "jsonl"): Promise<HistorySummary> {
  const filePath = providerId === "codex"
    ? path.join(root, "sessions", "2026", "01", "01", "session.jsonl")
    : path.join(root, `session.${extension}`);
  const titlePath = providerId === "codex" ? path.join(root, "session_index.jsonl") : filePath;
  await fs.writeFile(titlePath, content, "utf8");
  return { providerId, id: "indexed-id", resumeId: "session-id", title: "首条消息", filePath, date: 0 };
}

/** 按精确会话编号查询夹具中的标题。 */
async function read(summary: HistorySummary) {
  return readAgentSessionTitles([{ providerId: summary.providerId, sessionId: summary.resumeId }], [summary]);
}

describe("明确会话标题读取", () => {
  it("Codex 从独立索引取最新名称，聊天文件不变也能更新", async () => {
    const summary = await fixture("codex", '\uFEFF{"id":"session-id","thread_name":"初始标题"}\n');
    expect((await read(summary))[0]?.title).toBe("初始标题");
    await fs.appendFile(path.join(root, "session_index.jsonl"), '{"id":"other","thread_name":"不能串线"}\n{"id":"session-id","thread_name":"新标题"}\n{"id":', "utf8");
    expect((await read(summary))[0]?.title).toBe("新标题");
  });

  it("Claude 只认明确标题，手动会话名优先于 AI 标题", async () => {
    const summary = await fixture("claude", [
      { type: "summary", summary: "这是压缩内容" },
      { type: "user", message: { content: "用户提示词" } },
      { type: "custom-title", customTitle: "保留会话名" },
      { type: "ai-title", aiTitle: "自动标题" },
    ].map((line) => JSON.stringify(line)).join("\n"));
    expect((await read(summary))[0]?.title).toBe("保留会话名");
  });

  it.each(["json", "jsonl"])("Gemini 读取 %s 的短摘要元信息", async (extension) => {
    const content = extension === "json"
      ? { sessionId: "session-id", summary: "修复登录" }
      : { $set: { summary: "修复登录" } };
    const summary = await fixture("gemini", JSON.stringify(content), extension);
    expect((await read(summary))[0]?.title).toBe("修复登录");
  });

  it("Grok 优先 generated_title，清理控制字符", async () => {
    const summary = await fixture("grok", JSON.stringify({ generated_title: " 修复\n问题\u0007 ", session_summary: "旧标题" }), "json");
    expect((await read(summary))[0]?.title).toBe("修复 问题");
  });

  it("无明确标题、未索引编号及损坏文件均不使用首条消息兜底", async () => {
    const summary = await fixture("claude", '{"type":"summary","summary":"压缩摘要"}\n');
    expect(await read(summary)).toEqual([]);
    expect(await readAgentSessionTitles([{ providerId: "claude", sessionId: "unknown" }], [summary])).toEqual([]);
    await fs.writeFile(summary.filePath, "{", "utf8");
    expect(await read(summary)).toEqual([]);
  });

  it("大 JSONL 从尾部读取完整标题记录", async () => {
    const summary = await fixture("claude", `${"x".repeat(9 * 1024 * 1024)}\n{"type":"ai-title","aiTitle":"尾部标题"}\n`);
    expect((await read(summary))[0]?.title).toBe("尾部标题");
  });

  it("拒绝非法请求和过大批次", async () => {
    await expect(readAgentSessionTitles([{ providerId: "unknown", sessionId: "id" }], [])).rejects.toThrow();
    await expect(readAgentSessionTitles(new Array(65).fill({ providerId: "codex", sessionId: "id" }), [])).rejects.toThrow();
  });
});
