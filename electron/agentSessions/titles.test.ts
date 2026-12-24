// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistorySummary } from "../history";
import { readAgentSessionTitles } from "./titles";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "agent-titles-")); });
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });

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
  it("相同恢复编号按引擎隔离，别名覆盖显示但不写入引擎标题，清空后恢复新标题", async () => {
    const codex = await fixture("codex", '{"id":"session-id","thread_name":"代码标题"}\n');
    const claude = await fixture("claude", '{"type":"ai-title","aiTitle":"对话标题"}\n');
    const requests = [codex, claude].map(({ providerId }) => ({ providerId, sessionId: "session-id" }));
    const saved = vi.fn();
    const aliases = new Map([["claude:indexed-id", "自定义名称"]]);
    const titles = await readAgentSessionTitles(requests, [codex, claude], saved, aliases);
    expect(titles.map((item) => item.title)).toEqual(["代码标题", "自定义名称"]);
    expect(saved.mock.calls).toEqual([[codex, "代码标题"], [claude, "对话标题"]]);
    aliases.clear();
    expect((await readAgentSessionTitles(requests, [codex, claude], saved, aliases))[1].title).toBe("对话标题");
  });

  it("Antigravity 不读取数据库或拿首条消息自动命名", async () => {
    const summary = await fixture("antigravity", "非标题文件", "db");
    summary.preview = "首条消息";
    const opened = vi.spyOn(fs, "open");
    expect(await read(summary)).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
  });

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

  it("Claude 短会话只沿用已索引的预览，生成标题后使用新标题", async () => {
    const summary = await fixture("claude", '{"type":"user","message":{"content":"原文"}}\n');
    summary.preview = "你好\n世界";
    expect((await read(summary))[0]?.title).toBe("你好 世界");
    await fs.appendFile(summary.filePath, '{"type":"ai-title","aiTitle":"回应问候"}\n', "utf8");
    expect((await read(summary))[0]?.title).toBe("回应问候");
  });

  it("无预览、未索引编号及损坏文件均不使用首条消息兜底", async () => {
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

  it("活跃大文件只读取追加字节；未变文件不再打开", async () => {
    const summary = await fixture("claude", `${"x".repeat(9 * 1024 * 1024)}\n{"type":"custom-title","customTitle":"手动会话名"}\n`);
    expect((await read(summary))[0]?.title).toBe("手动会话名");
    let bytesRead = 0;
    const open = fs.open.bind(fs);
    const opened = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const file = await open(...args);
      const originalRead = file.read.bind(file);
      vi.spyOn(file, "read").mockImplementation(async (...readArgs: any[]) => {
        const result = await (originalRead as any)(...readArgs);
        bytesRead += result.bytesRead;
        return result;
      });
      return file;
    });
    await read(summary);
    expect(opened).not.toHaveBeenCalled();
    const appended = '{"type":"ai-title","aiTitle":"新自动标题"}\n';
    await fs.appendFile(summary.filePath, appended, "utf8");
    expect((await read(summary))[0]?.title).toBe("手动会话名");
    expect(bytesRead).toBeLessThanOrEqual(Buffer.byteLength(appended) + 128);
  });

  it("跨轮次补齐半行和多字节字符，不遗漏后续改名", async () => {
    const line = Buffer.from('{"type":"ai-title","aiTitle":"中文标题"}\n');
    const split = line.indexOf(Buffer.from("中")) + 1;
    const summary = await fixture("claude", "");
    await fs.writeFile(summary.filePath, line.subarray(0, split));
    expect(await read(summary)).toEqual([]);
    await fs.appendFile(summary.filePath, line.subarray(split));
    expect((await read(summary))[0]?.title).toBe("中文标题");
  });

  it("文件截断、同大小重写及替换后重新读取标题", async () => {
    const summary = await fixture("claude", '{"type":"custom-title","customTitle":"旧手动会话名"}\n');
    await read(summary);
    await fs.writeFile(summary.filePath, '{"type":"ai-title","aiTitle":"新名"}\n', "utf8");
    expect((await read(summary))[0]?.title).toBe("新名");
    await fs.writeFile(summary.filePath, '{"type":"ai-title","aiTitle":"改名"}\n', "utf8");
    await fs.utimes(summary.filePath, new Date(), new Date(Date.now() + 2000));
    expect((await read(summary))[0]?.title).toBe("改名");
    await fs.rename(summary.filePath, `${summary.filePath}.old`);
    await fs.writeFile(summary.filePath, '{"type":"ai-title","aiTitle":"新文件的标题更长"}\n', "utf8");
    expect((await read(summary))[0]?.title).toBe("新文件的标题更长");
  });

  it("同一批次和并发窗口共享一次 Codex 索引读取", async () => {
    const first = await fixture("codex", '{"id":"session-id","thread_name":"一"}\n{"id":"second","thread_name":"二"}\n');
    const summaries = [first, { ...first, id: "second", resumeId: "second" }];
    const requests = summaries.map((summary) => ({ providerId: summary.providerId, sessionId: summary.resumeId }));
    const opened = vi.spyOn(fs, "open");
    const stat = vi.spyOn(fs, "stat");
    const results = await Promise.all([readAgentSessionTitles(requests, summaries), readAgentSessionTitles(requests, summaries)]);
    expect(results[0].map((item) => item.title)).toEqual(["一", "二"]);
    expect(results[1]).toEqual(results[0]);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(stat).toHaveBeenCalledTimes(1);
  });
});
