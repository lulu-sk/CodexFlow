import { existsSync, promises as fs } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { resolveCodexAuthJsonPathAsync } from "./codex/authPath";
import { codexLoginCommand } from "./codex/loginCommand";
import { resolveGrokEnvironmentAsync } from "./grok/usage";
import type { WslLoginGuard } from "./providers/usageAuth";
import * as shells from "./shells";
import * as wsl from "./wsl";
import { createWslExternalConsole } from "./wslExternalConsole";

/** 只运行本机 Bash，不经 Windows 的 WSL 启动别名。 */
function findTestBash() {
  if (process.platform !== "win32") return "/bin/bash";
  try {
    const git = execFileSync("git", ["--exec-path"], { encoding: "utf8", timeout: 3000 }).trim();
    return path.resolve(git, "../../..", "bin", "bash.exe");
  } catch { return ""; }
}

const bash = findTestBash();

it.runIf(existsSync(bash))("WSL 探测和登录都只用子进程继承的路径，交互配置变更或主进程拒绝时不执行登录", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wsl-login-test-"));
  const distro = "TestLinux";
  let profile = "";
  // 捕获实际启动脚本，外壳只读测试配置，wslpath 用临时目录里的命令替身。
  const quote = vi.spyOn(shells, "quoteWindowsNativeArgument");
  /** 在隔离环境运行探测或登录脚本。 */
  function run(script: string) {
    const setup = [`export PATH="$PWD:/usr/bin:/bin" HOME=/fixture WSL_DISTRO_NAME=${distro}`, profile];
    return execFileSync(bash, ["--norc", "--noprofile", "-c", [...setup, script].join("\n")], {
      cwd: dir, env: { SystemRoot: process.env.SystemRoot, HOME: dir }, encoding: "utf8", timeout: 3000,
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    }).trim();
  }
  /** 从真正的启动器取出最后一个参数，避免在测试里重写校验逻辑。 */
  async function runLogin(start: string, codex?: string, grok?: { home: string; file: string }, guard?: WslLoginGuard) {
    const gate = await createWslExternalConsole("mock", [], ":", start + "\nexit", false, codex, grok, guard);
    try { return run(quote.mock.calls.at(-1)![0]); }
    finally { await gate.dispose(); }
  }
  try {
    await fs.writeFile(path.join(dir, "wslpath"), '#!/bin/sh\nif [ "$1" = -u ]; then echo "$PWD"; else echo "$2"; fi\n', { mode: 0o700 });
    await fs.writeFile(path.join(dir, "start"), "");
    vi.spyOn(os, "platform").mockReturnValue("win32");
    vi.spyOn(wsl, "execInWslAsync").mockImplementation(async (_, script) => run(script));
    for (const key of ["CODEX_HOME", "GROK_HOME", "GROK_AUTH_PATH"]) {
      const codex = key === "CODEX_HOME";
      const expr = codex ? '${CODEX_HOME:-$HOME/.codex}/auth.json' : '${GROK_AUTH_PATH:-${GROK_HOME:-$HOME/.grok}/auth.json}';
      const start = `/bin/sh -c 'echo "${expr}"'`;
      const local = `${key}="/saved login${key === "GROK_AUTH_PATH" ? "/auth.json" : ""}"`;
      for (const exported of [true, false]) {
        profile = (exported ? "export " : "") + local;
        const expected = exported ? "/saved login/auth.json" : `/fixture/.${codex ? "codex" : "grok"}/auth.json`;
        const login = codex && await resolveCodexAuthJsonPathAsync({ key: "wsl:" + distro, options: { mode: "wsl", wslDistro: distro } });
        const grok = !codex && await resolveGrokEnvironmentAsync({ terminal: "wsl", distro });
        const file = login && login.ok ? login.authJsonPath.replaceAll("\\", "/") : grok && grok.authPath;
        expect(file).toBe(expected);
        const paths = grok ? { home: grok.home!, file: grok.authPath! } : undefined;
        expect(await runLogin(start, codex ? expected : undefined, paths)).toBe(expected);
        if (exported) {
          profile = local;
          expect(await runLogin(start, codex ? expected : undefined, paths)).toBe("");
        }
      }
    }
    profile = "export HOME=";
    expect(await runLogin("echo started", "/.codex/auth.json")).toBe("");
    const guard = { home: "/fixture/.gemini", homeExpression: "$HOME/.gemini", variables: ["GEMINI_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI"], present: [] };
    for (const change of ["export GEMINI_API_KEY=mock", "export GOOGLE_GENAI_USE_VERTEXAI=true", "export HOME=/changed"]) {
      profile = change;
      expect(await runLogin("echo started", undefined, undefined, guard)).toBe("");
    }
    profile = "export GOOGLE_GENAI_USE_VERTEXAI=false";
    expect(await runLogin("echo started", undefined, undefined, guard)).toBe("started");
    await fs.rename(path.join(dir, "start"), path.join(dir, "failed"));
    expect(await runLogin("echo started", undefined, undefined, guard)).toBe("");
  } finally {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
}, 25_000);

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
    expect(script).not.toContain("login environment changed");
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

it.runIf(process.platform === "win32").each(['codex resume "example with spaces"', "codex login", "grok login"])("真实 PowerShell 启动器保留参数和握手顺序 %s", async startup => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-wsl-launch-test-"));
  const shim = path.join(directory, "fake-wsl.cjs");
  const result = path.join(directory, "result");
  const authPath = startup === "codex login" ? path.join(directory, "login folder", "auth.json") : undefined;
  const command = authPath ? codexLoginCommand(path.dirname(authPath), ".cf-login-test", null, "wsl") : startup;
  const grokLogin = startup === "grok login" ? { home: path.join(directory, "grok folder"), file: path.join(directory, "alternate.json") } : undefined;
  const fakeWsl = [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const assert = require('node:assert/strict');",
    "const [, , result, ...args] = process.argv;",
    "assert.deepEqual(args.slice(0, -1), ['-d','ExampleLinux','--','bash','-lic']);",
    "const shell = args.at(-1);",
    ...(authPath ? [
      "assert.ok(shell.includes('wslpath -w') && shell.includes('CODEX_HOME') && shell.includes('OPENAI_API_KEY'));",
      "assert.ok(shell.includes(path.join(path.dirname(result), 'login folder', 'auth.json')));",
      "assert.ok(!shell.includes('CODEXFLOW_NOTIFY_') && !shell.includes('start-legacy'));",
      "assert.ok(shell.includes('login environment changed') && shell.indexOf('login environment changed') < shell.indexOf('.cf-login-test'));",
    ] : grokLogin ? [
      "assert.ok(!shell.includes('CODEXFLOW_NOTIFY_') && !shell.includes('start-legacy'));",
      "assert.ok(shell.includes('/start') && shell.includes('/failed') && shell.includes('cf_ready'));",
      "assert.ok(shell.includes(path.join(path.dirname(result), 'grok folder')) && shell.includes(path.join(path.dirname(result), 'alternate.json')));",
      "for (const name of ['GROK_HOME','GROK_AUTH_PATH','XAI_API_KEY','GROK_API_KEY','CURSOR_API_KEY','CURSOR_AUTH_TOKEN','GROK_OIDC_ISSUER','GROK_OIDC_CLIENT_ID','GROK_CLI_CHAT_PROXY_BASE_URL']) assert.ok(shell.includes(name));",
      "assert.ok(shell.indexOf('/start') < shell.indexOf('login environment changed') && shell.indexOf('login environment changed') < shell.indexOf('grok login'));",
    ] : []),
    `assert.ok(shell.includes(${JSON.stringify(command)}));`,
    "const gate = shell.split('\\n').find(line => line.startsWith('cf_gate=$(wslpath -u ')).split(\"'\")[1];",
    "fs.writeFileSync(path.join(gate,'ready'),'ExampleLinux');",
    "const deadline = Date.now() + 5000;",
    "const timer = setInterval(() => {",
    "  if (Date.now() >= deadline) { clearInterval(timer); process.exitCode = 1; return; }",
    "  if (!fs.existsSync(path.join(gate, shell.includes('CODEXFLOW_NOTIFY_') ? 'start-legacy' : 'start'))) return;",
    "  clearInterval(timer);",
    "  fs.writeFileSync(result, String(process.pid));",
    "},25);",
  ].join("\n");
  await fs.writeFile(shim, fakeWsl, "utf8");
  const launch = await createWslExternalConsole(process.execPath, [shim, result, "-d", "ExampleLinux"], "cd ~", command, !authPath && !grokLogin, authPath, grokLogin);
  const child = spawn("powershell.exe", launch.launcherArgs, { stdio: "ignore", windowsHide: true });
  const exited = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("exit", resolve);
  });
  try {
    expect(await launch.waitUntilReady()).toBe("ExampleLinux");
    expect(launch.isActive()).toBe(true);
    await expect(fs.stat(result)).rejects.toMatchObject({ code: "ENOENT" });
    await launch.release(authPath || grokLogin ? "0" : "1");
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
