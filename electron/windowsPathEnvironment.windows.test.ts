// SPDX-License-Identifier: Apache-2.0
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";

const compiler = path.join(process.env.SystemRoot || "", "Microsoft.NET/Framework/v4.0.30319/csc.exe");

const windowsTest = it.runIf(process.platform === "win32" && fs.existsSync(compiler));

/** 在独立临时目录编译实际使用的占用检查助手。 */
function prepareDirectoryProbe() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "directory-owners-"));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const target = path.join(root, "worktree");
  const helper = path.join(root, "owners.exe");
  fs.mkdirSync(target);
  execFileSync(compiler, ["/nologo", "/out:" + helper, path.resolve("scripts/windows-environment.cs"),
    path.resolve("scripts/windows-process-directory.cs")], { windowsHide: true, timeout: 30000 });
  return { root, target, helper };
}

windowsTest("目录占用归属能跨过工作目录不同的启动器，且不把启动器列为占用者", () => {
  const { root, target, helper } = prepareDirectoryProbe();
  const script = path.join(root, "probe.cjs");
  // 终端和工具占用同一个目录，中间的启动器只在上级目录运行。
  fs.writeFileSync(script, `
    const { execFileSync } = require("node:child_process");
    const [helper, target, stage, terminal] = process.argv.slice(2);
    const options = { windowsHide: true, timeout: 10000, encoding: "utf8", cwd: __dirname };
    if (stage === "tool") {
      const result = JSON.parse(execFileSync(helper, ["--directory-owners", target], options));
      console.log(JSON.stringify({ terminal: Number(terminal), tool: process.pid, owners: result.processes }));
    } else {
      const launch = stage === "launcher";
      if (launch) options.cwd = target;
      process.stdout.write(execFileSync(process.execPath, [__filename, helper, target, launch ? "tool" : "launcher", terminal || String(process.pid)], options));
    }
  `);
  const { terminal, tool, owners } = JSON.parse(execFileSync(process.execPath, [script, helper, target, "terminal"],
    { cwd: target, windowsHide: true, timeout: 15000, encoding: "utf8" }));
  expect(owners).toHaveLength(2);
  expect(owners).toContainEqual(expect.objectContaining({ pid: terminal, parentPid: 0 }));
  expect(owners).toContainEqual(expect.objectContaining({ pid: tool, parentPid: terminal }));
}, 50000);

windowsTest("36 个进程同时占用目录时返回全部进程号", async () => {
  const { target, helper } = prepareDirectoryProbe();
  const shell = path.join(process.env.SystemRoot!, "System32", "cmd.exe");
  const children = Array.from({ length: 36 }, () => spawn(shell, ["/d", "/q", "/k", "echo ready"], {
    cwd: target, windowsHide: true, timeout: 25000,
  }));
  try {
    await Promise.all(children.map(async child => {
      await once(child, "spawn");
      await once(child.stdout, "data", { signal: AbortSignal.timeout(10000) });
    }));
    const output = execFileSync(helper, ["--directory-owners", path.toNamespacedPath(target)], {
      windowsHide: true, timeout: 10000, maxBuffer: 256 * 1024,
    });
    const result = JSON.parse(output.toString("utf8"));
    expect(result.inUse).toBe(true);
    expect(result.processes.map((row: { pid: number }) => row.pid).sort()).toEqual(children.map(child => child.pid).sort());
  } finally {
    await Promise.all(children.map(async child => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      child.stdin.end("exit\r\n");
      await once(child, "close");
    }));
  }
}, 60000);
