// SPDX-License-Identifier: Apache-2.0
import { app, shell } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DETAIL_MAX_RECORD_BYTES } from "./contracts";
import { cleanHistoryMarkdownCopies, openHistoryMarkdown } from "./open-markdown";

vi.mock("electron", () => ({ app: { getPath: vi.fn() }, shell: { openPath: vi.fn() } }));
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "history-markdown-"));
  vi.mocked(app.getPath).mockReturnValue(dir);
  vi.mocked(shell.openPath).mockResolvedValue("");
});

afterEach(() => {
  cleanHistoryMarkdownCopies();
  fs.rmSync(dir, { recursive: true, force: true });
  vi.clearAllMocks();
});

it("仅打开独立的临时 Markdown 原文，退出时保留用户编辑过的副本", async () => {
  const text = "# 标题\r\n\n  保留缩进\n";
  await openHistoryMarkdown(text);
  await openHistoryMarkdown(text);
  const [[first], [second]] = vi.mocked(shell.openPath).mock.calls;
  expect(app.getPath).toHaveBeenCalledWith("temp");
  expect(path.dirname(first)).toBe(dir);
  expect(path.extname(first)).toBe(".md");
  expect(first).not.toBe(second);
  expect(fs.readFileSync(first, "utf8")).toBe(text);
  fs.writeFileSync(second, "已修改");
  cleanHistoryMarkdownCopies();
  expect(fs.existsSync(first)).toBe(false);
  expect(fs.readFileSync(second, "utf8")).toBe("已修改");
});

it("系统无法打开时立即移除副本并返回失败", async () => {
  vi.mocked(shell.openPath).mockResolvedValueOnce("没有默认应用");
  await expect(openHistoryMarkdown("正文")).rejects.toThrow("没有默认应用");
  expect(fs.readdirSync(dir)).toEqual([]);
});

it("无效内容和超出字节上限的消息不落盘", async () => {
  for (const value of [null, "", { text: "正文" }, "字".repeat(Math.ceil(DETAIL_MAX_RECORD_BYTES / 3))])
    await expect(openHistoryMarkdown(value)).rejects.toThrow("历史消息内容无效或过大");
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(fs.readdirSync(dir)).toEqual([]);
});
