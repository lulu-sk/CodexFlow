// SPDX-License-Identifier: Apache-2.0
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, promises as fs, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { codexLoginCommand } from "./loginCommand";

// Windows 只用 Git 自带的 Bash，避免系统别名启动真实发行版。
const windows = process.platform === "win32";
const git = windows && spawnSync("git", ["--exec-path"], { encoding: "utf8", timeout: 3000 }).stdout?.trim();
const bash = !windows ? "/bin/bash" : git ? path.resolve(git, "../../..", "bin", "bash.exe") : "";
const config = 'forced_login_method = "chatgpt"\nforced_chatgpt_workspace_id = ["fixture"]\n';
const hash = createHash("sha256").update(config).digest("hex");

/** 替身遇到旧凭据就记录模拟撤销，失败时也留下新凭据，检验清理逻辑。 */
async function installFixture(root: string, posix: boolean) {
  if (!posix) {
    await fs.writeFile(path.join(root, "codex.cmd"), [
      "@echo off", "echo %1>called", 'if exist "%CODEX_HOME%\\auth.json" echo revoked>revoked',
      'if not "%CODEX_HOME%"=="%EXPECTED%" exit /b 1',
      'if exist "%CODEX_HOME%\\config.toml" type "%CODEX_HOME%\\config.toml" >policy',
      'if "%ACTION%"=="cancel" type nul >"%CODEX_HOME%\\cancelled"',
      'if "%ACTION%"=="replace" move "%CODEX_HOME%" "%CODEX_HOME%.old"',
      'if "%ACTION%"=="replace" mkdir "%CODEX_HOME%"',
      'echo B>"%CODEX_HOME%\\auth.json"', "exit /b %RESULT%",
    ].join("\r\n"));
    return;
  }
  // 子进程的命令搜索路径里只放测试替身和指定的系统工具。
  const scripts = {
    wslpath: '[ "$1" = -w ] && printf "mapped:%s\\n" "$2"',
    flock: 'echo "$2" >> locks',
    readlink: 'echo "$RESOLVED"',
    codex: [
      'echo "$1" > called', '[ ! -e "$CODEX_HOME/auth.json" ] || echo revoked > revoked',
      '[ "$CODEX_HOME" = "$EXPECTED" ] || exit 1',
      '[ ! -f "$CODEX_HOME/config.toml" ] || cat "$CODEX_HOME/config.toml" > policy',
      'if [ "$ACTION" = cancel ]; then : > "$CODEX_HOME/cancelled"; fi',
      'if [ "$ACTION" = replace ]; then /usr/bin/mv "$CODEX_HOME" "$CODEX_HOME.old" && mkdir "$CODEX_HOME"; fi',
      'echo B > "$CODEX_HOME/auth.json"', 'exit "$RESULT"',
    ].join("\n"),
    ...Object.fromEntries(["cat", "mkdir", "rm", "sha256sum", "sleep"].map(tool => [tool, 'exec /usr/bin/' + tool + ' "$@"'])),
  };
  await Promise.all(Object.entries(scripts).map(([file, body]) =>
    fs.writeFile(path.join(root, file), "#!/bin/sh\n" + body + "\n", { mode: 0o700 })));
}

for (const shell of ["windows", "cmd", "linux", "wsl"] as const) {
  const posix = shell === "linux" || shell === "wsl";
  const cases = shell === "cmd" ? ["成功"] : ["成功", "取消", "新增密钥", "切换目录", "配置变更", "临时目录已有登录"];
  if (posix) cases.push("目录带尾斜杠");
  if (shell === "wsl") cases.push("Windows 包装器");
  if (shell === "windows" || shell === "linux") cases.push("等待授权时关闭窗口", "目录被替换");
  it.runIf(posix ? existsSync(bash) : windows).each(cases)(shell + " 官方登录隔离旧凭据并清理临时授权（%s）", async action => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cf-command-"));
    const home = path.join(root, "A's login");
    const folder = ".cf-login-test";
    const temp = path.join(home, folder);
    let received: string | undefined;
    let timer: NodeJS.Timeout | undefined;
    try {
      await fs.mkdir(temp, { mode: 0o700, recursive: true });
      await fs.writeFile(path.join(home, "auth.json"), "A");
      if (action === "临时目录已有登录") await fs.writeFile(path.join(temp, "auth.json"), "C");
      if (action !== "取消") await fs.writeFile(path.join(home, "config.toml"), action === "配置变更" ? "" : config);
      await installFixture(root, posix);
      const script = codexLoginCommand(shell === "wsl" ? "mapped:" + home : home, folder, action === "取消" ? null : hash, shell);
      const system = path.join(process.env.SystemRoot || "", "System32");
      const file = posix ? bash : path.join(system, shell === "cmd" ? "cmd.exe" : "WindowsPowerShell/v1.0/powershell.exe");
      const args = posix ? ["--noprofile", "--norc", "-c", 'export PATH="$PWD"\n' + script]
        : shell === "cmd" ? ["/d", "/v:off", "/c", script]
        : ["-NonInteractive", "-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
      const env = {
        SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: root, PATHEXT: ".CMD;.EXE",
        USERPROFILE: root, HOME: root, TEMP: root, TMP: root,
        CODEX_HOME: action === "切换目录" ? root : action === "目录带尾斜杠" ? home + "///" : home,
        EXPECTED: posix ? home + "/" + folder : temp, RESULT: action === "取消" ? "1" : "0",
        ACTION: action === "等待授权时关闭窗口" ? "cancel" : action === "目录被替换" ? "replace" : "",
        RESOLVED: action === "Windows 包装器" ? "/mnt/x/npm/codex" : "/usr/bin/codex",
        OPENAI_API_KEY: action === "新增密钥" ? "fixture-key" : undefined,
      };
      // 只有官方命令成功并持锁后才模拟主进程接收结果。
      timer = setInterval(() => {
        if (received !== undefined || !existsSync(path.join(temp, "success"))) return;
        if (!existsSync(path.join(temp, "confirm"))) writeFileSync(path.join(temp, "confirm"), "");
        if (!existsSync(path.join(temp, "locked"))) return;
        received = readFileSync(path.join(temp, "auth.json"), "utf8").trim();
        writeFileSync(path.join(temp, "applied"), "");
      }, 20);
      await promisify(execFile)(file, args, { cwd: root, env, timeout: 10000, windowsHide: true });
      const signedIn = action === "成功" || action === "目录带尾斜杠";
      const launched = signedIn || action === "取消" || !!env.ACTION;
      expect(existsSync(path.join(root, "called"))).toBe(launched);
      if (launched) {
        expect((await fs.readFile(path.join(root, "called"), "utf8")).trim()).toBe("login");
        if (signedIn) expect(await fs.readFile(path.join(root, "policy"), "utf8")).toBe(config);
        if (action === "目录被替换") expect((await fs.readFile(path.join(temp, "auth.json"), "utf8")).trim()).toBe("B");
        else expect(existsSync(temp)).toBe(false);
      }
      expect(received).toBe(signedIn ? "B" : undefined);
      if (signedIn && posix) expect(await fs.readFile(path.join(root, "locks"), "utf8")).toBe("8\n9\n");
      expect(existsSync(path.join(root, "revoked"))).toBe(false);
      expect(await fs.readFile(path.join(home, "auth.json"), "utf8")).toBe("A");
    } finally {
      clearInterval(timer);
      await fs.rm(root, { recursive: true, force: true, maxRetries: 2 });
    }
  }, 15000);
}
