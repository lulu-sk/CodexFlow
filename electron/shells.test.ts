// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile }));

const originalPlatform = process.platform;
beforeEach(() => {
  vi.resetModules();
  Object.defineProperty(process, "platform", { value: "win32" });
  vi.spyOn(fs, "existsSync").mockReturnValue(false);
  execFile.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", { value: originalPlatform });
});

/** 模拟一次 where 查找的退出状态和输出。 */
function mockWhere(error: Error | null, stdout = ""): void {
  execFile.mockImplementationOnce((_file, _args, _options, callback) => {
    callback(error, stdout, "");
  });
}

it("超时后立即启动不会重复查找，稍后可以重新查到 PowerShell 7", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(10_000);
  const { detectPwshExecutable, resolveWindowsShell } = await import("./shells");
  const timeout = Object.assign(new Error("timeout"), { code: 1, killed: true });
  mockWhere(timeout);
  await expect(detectPwshExecutable()).rejects.toBe(timeout);
  expect(await resolveWindowsShell("pwsh")).toEqual({ command: "pwsh.exe", kind: "pwsh" });
  expect(execFile).toHaveBeenCalledOnce();
  now.mockReturnValue(12_000);
  const command = "X:\\Tools\\pwsh.exe";
  mockWhere(null, command + "\r\n");
  expect(await resolveWindowsShell("pwsh")).toEqual({ command, kind: "pwsh" });
  expect(await detectPwshExecutable()).toBe(command);
  expect(execFile).toHaveBeenCalledTimes(2);
});

it("确认找不到时缓存缺失结果，启动传统 PowerShell", async () => {
  const { detectPwshExecutable, resolveWindowsShell } = await import("./shells");
  mockWhere(Object.assign(new Error("no match"), { code: 1, killed: false }));
  expect(await detectPwshExecutable()).toBeNull();
  expect(await resolveWindowsShell("pwsh")).toEqual({ command: "powershell.exe", kind: "powershell" });
  expect(execFile).toHaveBeenCalledOnce();
});
