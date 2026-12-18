// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { beforeEach, expect, it, vi } from "vitest";
import { readWindowsClipboardFiles } from "./clipboardFiles";

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile }));

beforeEach(() => { execFile.mockReset(); });

it("普通文本和虚拟附件不启动 Windows 文件读取进程", async () => {
  const clipboard = { has: vi.fn().mockResolvedValue(false) };
  await expect(readWindowsClipboardFiles(clipboard, "powershell.exe")).resolves.toEqual({ ok: true, paths: [] });
  clipboard.has.mockImplementation(async (format) => format === 'electron application/osclipboard;format="FileGroupDescriptorW"');
  await expect(readWindowsClipboardFiles(clipboard, "powershell.exe")).resolves.toEqual({ ok: false, error: "unavailable" });
  expect(execFile).not.toHaveBeenCalled();
});

it.each([
  [["C:\\example\\录屏 01.mp4", "C:\\example\\docs"], { ok: true, paths: ["C:\\example\\录屏 01.mp4", "C:\\example\\docs"] }],
  [[], { ok: false, error: "unavailable" }],
  [["relative.mp4"], { ok: false, error: "read-failed" }],
])("解析 Windows 文件列表 %j", async (paths, expected) => {
  execFile.mockImplementation((_binary, _args, _options, callback) => callback(null, JSON.stringify(paths)));
  const clipboard = { has: async (type: string) => type === "text/uri-list" };
  await expect(readWindowsClipboardFiles(clipboard, "powershell.exe")).resolves.toEqual(expected);
});
