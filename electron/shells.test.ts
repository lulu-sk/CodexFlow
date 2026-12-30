// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", { value: originalPlatform });
});

/** 模拟一次 where 查找的退出状态和输出。 */
function mockWhere(error: Error | null, stdout = ""): void {
  execFile.mockImplementationOnce((_file, _args, _options, callback) => {
    callback(error, stdout, "");
  });
}

it.runIf(originalPlatform === "win32")("npm 安装的 Gemini 原样收到带引号和环境变量占位符的提示词", async () => {
  const { geminiPowerShellCommand } = await import("./shells");
  const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gemini fixture-"));
  try {
    const pkg = path.join(dir, "node_modules", "@google", "gemini-cli");
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(dir, "gemini.cmd"), "@exit /b 91");
    fs.writeFileSync(path.join(dir, "gemini.ps1"), "throw 'wrong entry'");
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@google/gemini-cli", bin: { gemini: "fixture.cjs" } }));
    fs.writeFileSync(path.join(pkg, "fixture.cjs"), "console.log(JSON.stringify(process.argv.slice(2)))");
    const prompts = ['Explain %CF_DEMO% and "file name"', '"a b"', 'last folder\\'];
    const source = ["$ErrorActionPreference='Stop'", "$ProgressPreference='SilentlyContinue'",
      "if ((Get-Command gemini -CommandType Application | Select-Object -First 1).Source -ne (Join-Path $env:USERPROFILE gemini.cmd)) { throw 'wrong path' }",
      ...prompts.map(prompt => geminiPowerShellCommand("& 'gemini' '-i' '" + prompt + "'")),
    ].join("\n");
    const system = process.env.SystemRoot!;
    const shell = path.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const output = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")], {
      cwd: dir, windowsHide: true, timeout: 8000, encoding: "utf8",
      env: { SystemRoot: system, USERPROFILE: dir, Path: dir + ";" + path.dirname(process.execPath), PATHEXT: ".EXE;.CMD", CF_DEMO: "sample" },
    });
    expect(output.trim().split(/\r?\n/).map(line => JSON.parse(line))).toEqual(prompts.map(prompt => ["-i", prompt]));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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

it("where 不退出时也按时保留所选终端，冷却后允许重新探测", async () => {
  const { resolveWindowsShell } = await import("./shells");
  vi.useFakeTimers();
  const pending = resolveWindowsShell("pwsh");
  await vi.advanceTimersByTimeAsync(1500);
  expect(await pending).toEqual({ command: "pwsh.exe", kind: "pwsh" });
  await vi.advanceTimersByTimeAsync(2000);
  mockWhere(null, "fixture-pwsh.exe");
  expect(await resolveWindowsShell("pwsh")).toEqual({ command: "fixture-pwsh.exe", kind: "pwsh" });
  expect(execFile).toHaveBeenCalledTimes(2);
});

it("确认找不到时缓存缺失结果，启动传统 PowerShell", async () => {
  const { detectPwshExecutable, resolveWindowsShell } = await import("./shells");
  mockWhere(Object.assign(new Error("no match"), { code: 1, killed: false }));
  expect(await detectPwshExecutable()).toBeNull();
  expect(await resolveWindowsShell("pwsh")).toEqual({ command: "powershell.exe", kind: "powershell" });
  expect(execFile).toHaveBeenCalledOnce();
});
