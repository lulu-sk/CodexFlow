import { promises as fs } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createWslExternalConsole } from "./wslExternalConsole";

it("外部 WSL 终端用本地握手等待通知配置，并跟踪实际进程是否已退出", async () => {
  const mkdtemp = vi.spyOn(fs, "mkdtemp");
  const childPid = 42;
  let running = true;
  const probeProcess = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    expect(pid).toBe(childPid);
    expect(signal).toBe(0);
    if (!running) throw new Error("进程已退出");
    return true;
  });
  const launch = await createWslExternalConsole("wsl.exe", ["-d", "ExampleLinux"], "cd ~", "codex resume example", true);
  const folder = await mkdtemp.mock.results[0].value;
  try {
    const script = Buffer.from(launch.launcherArgs.at(-1)!, "base64").toString("utf16le");
    expect(script).toContain("-NoNewWindow -PassThru");
    expect(script).toContain("[string]$child.Id");
    expect(script).toContain("$child.WaitForExit()");
    expect(script.indexOf('/start-legacy')).toBeLessThan(script.indexOf("codex resume example"));
    expect(script).toContain("CODEXFLOW_NOTIFY_DIR");
    expect(launch.isActive()).toBe(false);
    await fs.writeFile(path.join(folder, "pid"), String(childPid), "utf8");
    await fs.writeFile(path.join(folder, "ready"), "ExampleLinux", "utf8");
    expect(await launch.waitUntilReady()).toBe("ExampleLinux");
    expect(launch.isActive()).toBe(true);
    await expect(fs.stat(path.join(folder, "start-legacy"))).rejects.toMatchObject({ code: "ENOENT" });
    await launch.release(null);
    expect((await fs.stat(path.join(folder, "failed"))).isFile()).toBe(true);
    await fs.unlink(path.join(folder, "failed"));
    await launch.release("1");
    expect((await fs.stat(path.join(folder, "start-legacy"))).isFile()).toBe(true);
    running = false;
    expect(launch.isActive()).toBe(false);
    await launch.release("0");
    await expect(fs.stat(path.join(folder, "start"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    running = false;
    await launch.dispose();
    vi.restoreAllMocks();
  }
});

it.runIf(process.platform === "win32")("真实 PowerShell 启动器保留参数和握手顺序", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-wsl-launch-test-"));
  const shim = path.join(directory, "fake-wsl.cjs");
  const result = path.join(directory, "result");
  const startup = 'codex resume "example with spaces"';
  const fakeWsl = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const assert = require('node:assert/strict');",
    "const [, , result, ...args] = process.argv;",
    "assert.deepEqual(args.slice(0, -1), ['-d','ExampleLinux','--','bash','-lic']);",
    "const shell = args.at(-1);",
    `assert.ok(shell.includes(${JSON.stringify(startup)}));`,
    "const gate = shell.split('\\n').find(line => line.startsWith('cf_gate=$(wslpath -u ')).split(\"'\")[1];",
    "fs.writeFileSync(path.join(gate,'ready'),'ExampleLinux');",
    "const deadline = Date.now() + 5000;",
    "const timer = setInterval(() => {",
    "  if (Date.now() >= deadline) { clearInterval(timer); process.exitCode = 1; return; }",
    "  if (!fs.existsSync(path.join(gate,'start-legacy'))) return;",
    "  clearInterval(timer);",
    "  fs.writeFileSync(result, String(process.pid));",
    "},25);",
  ].join("\n");
  await fs.writeFile(shim, fakeWsl, "utf8");
  const launch = await createWslExternalConsole(process.execPath, [shim, result, "-d", "ExampleLinux"], "cd ~", startup, true);
  const child = spawn("powershell.exe", launch.launcherArgs, { stdio: "ignore", windowsHide: true });
  const exited = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("exit", resolve);
  });
  try {
    expect(await launch.waitUntilReady()).toBe("ExampleLinux");
    expect(launch.isActive()).toBe(true);
    await expect(fs.stat(result)).rejects.toMatchObject({ code: "ENOENT" });
    await launch.release("1");
    expect(await exited).toBe(0);
    expect(Number(await fs.readFile(result, "utf8"))).toBeGreaterThan(0);
    expect(launch.isActive()).toBe(false);
  } finally {
    if (child.exitCode === null) child.kill();
    await launch.dispose();
    await Promise.allSettled([fs.unlink(shim), fs.unlink(result)]);
    await fs.rmdir(directory).catch(() => {});
  }
}, 25_000);
