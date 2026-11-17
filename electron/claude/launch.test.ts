// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { quoteWindowsNativeArgument } from "../shells";
import {
  applyClaudeProxyEnvironment, buildClaudePosixCommand, buildClaudeWindowsCommand,
  forwardClaudeWslEnvironment, getClaudeUpdateEnvironment, getClaudeWslProxyEnvironment,
  prepareClaudeLaunch, resolveClaudeProxy, selectClaudeSystemProxy,
} from "./launch";

/** 查找可运行测试脚本的 Bash，Windows 使用 Git 附带的版本。 */
function findBash(): string | undefined {
  if (process.platform !== "win32") return existsSync("/bin/bash") ? "/bin/bash" : undefined;
  try {
    const git = execFileSync("git", ["--exec-path"], { encoding: "utf8", timeout: 3000 }).trim();
    const bash = path.resolve(git, "..", "..", "..", "bin", "bash.exe");
    return existsSync(bash) ? bash : undefined;
  } catch {
    return undefined;
  }
}

const bash = findBash();
const isWindows = process.platform === "win32";
const shellEnv: NodeJS.ProcessEnv = { ...process.env, DISABLE_TELEMETRY: "outside", DISABLE_FEEDBACK_COMMAND: "outside" };
delete shellEnv.DISABLE_ERROR_REPORTING;
delete shellEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
delete shellEnv.CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY;

describe("Claude 会话代理", () => {
  it("优先使用明确设置的代理，未设置时按实际目的地址查询", async () => {
    const resolve = vi.fn(async () => "PROXY system.example:8080");
    const explicit = await resolveClaudeProxy({ proxyMode: "custom", proxyUrl: "http://explicit.example:8080" }, {
      https_proxy: "http://env.example:8080",
    }, false, resolve);
    expect(explicit.proxy).toBe("http://explicit.example:8080/");
    expect(resolve).not.toHaveBeenCalled();
    const inherited = await resolveClaudeProxy({}, {
      https_proxy: "http://env.example:8080", HTTPS_PROXY: "http://other.example:8080", no_proxy: "internal.example",
    }, false, resolve);
    expect(inherited).toMatchObject({ proxy: "http://env.example:8080/", noProxy: "internal.example" });
    expect(resolve).not.toHaveBeenCalled();
    const system = await resolveClaudeProxy({}, { ANTHROPIC_BASE_URL: "https://gateway.example/api" }, false, resolve);
    expect(system.proxy).toBe("http://system.example:8080/");
    expect(resolve).toHaveBeenLastCalledWith("https://gateway.example/api");
    await resolveClaudeProxy({}, { ANTHROPIC_BASE_URL: "https://host-only.example" }, true, resolve);
    expect(resolve).toHaveBeenLastCalledWith("https://api.anthropic.com/v1/messages");
    await resolveClaudeProxy({}, {}, false, resolve, true);
    expect(resolve).toHaveBeenLastCalledWith("https://downloads.claude.ai/");
  });

  it("遵循系统直连和协议顺序，没找到时不新增变量", async () => {
    expect(selectClaudeSystemProxy("DIRECT; PROXY other.example:8080")).toBeUndefined();
    expect(selectClaudeSystemProxy("SOCKS5 other.example:1080")).toBeUndefined();
    expect(selectClaudeSystemProxy("HTTPS first.example:8080; PROXY second.example:8080")).toBe("https://first.example:8080/");
    const plan = await resolveClaudeProxy({}, {}, false, async () => "DIRECT");
    expect(applyClaudeProxyEnvironment({ PATH: "/usr/bin" }, plan, false)).toEqual({ PATH: "/usr/bin" });
  });

  it.skipIf(!bash)("WSL 使用自己的代理，回环代理在非镜像网络中不覆盖", async () => {
    const proxy = "http://user:password@host.example:8080";
    const plan = await resolveClaudeProxy({ proxyMode: "custom", proxyUrl: proxy }, {}, true, async () => null);
    const cmd = buildClaudePosixCommand('printf "%s" "$https_proxy"', "off", plan);
    expect(cmd).not.toContain("password");
    const env = forwardClaudeWslEnvironment(shellEnv, getClaudeWslProxyEnvironment(plan));
    expect(env.WSLENV).toContain("CODEXFLOW_CC_PROXY/u");
    expect(execFileSync(bash!, ["-c", cmd], { env, encoding: "utf8", timeout: 5000 })).toBe(proxy + "/");

    const automatic = await resolveClaudeProxy({}, {}, true, async () => "PROXY 127.0.0.1:8080");
    const automaticCmd = buildClaudePosixCommand('printf "%s" "$https_proxy"', "off", automatic);
    const wslEnv = { ...shellEnv, ...getClaudeWslProxyEnvironment(automatic) };
    expect(execFileSync(bash!, ["-c", 'wslinfo() { echo nat; }; export https_proxy=http://wsl.example:8080; ' + automaticCmd], {
      env: wslEnv, encoding: "utf8", timeout: 5000,
    })).toBe("http://wsl.example:8080");
    expect(execFileSync(bash!, ["-c", 'wslinfo() { echo nat; }; unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy; ' + automaticCmd], {
      env: wslEnv, encoding: "utf8", timeout: 5000,
    })).toBe("");
  });
});

describe("Claude 会话隐私", () => {
  it.skipIf(!bash)("Bash 恢复失败后的回退仍受保护，退出后保留原环境", () => {
    const command = 'false || printf "%s,%s,%s,%s,%s\n" "$DISABLE_TELEMETRY" "$DISABLE_ERROR_REPORTING"'
      + ' "$CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC" "$DISABLE_FEEDBACK_COMMAND" "$CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY"';
    const output = execFileSync(bash!, ["-c", buildClaudePosixCommand(command, "session") + "\n" + command], {
      env: shellEnv, encoding: "utf8", timeout: 5000,
    });
    expect(output).toBe("1,1,1,1,1\noutside,,,outside,\n");
    expect(buildClaudePosixCommand(command, "off")).toBe(command);
  });

  it.skipIf(!isWindows)("PowerShell 在启动失败后恢复原值，并保留原来未设置的变量", () => {
    const printEnv = 'Write-Output "$env:DISABLE_TELEMETRY,$env:DISABLE_ERROR_REPORTING,$env:CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,'
      + '$env:DISABLE_FEEDBACK_COMMAND,$env:CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY"';
    const command = printEnv + '; throw "test"';
    const script = "$ProgressPreference = 'SilentlyContinue'; try { " + buildClaudeWindowsCommand(command, "windows", true)
      + " } catch {}; " + printEnv;
    const output = execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
      env: shellEnv, encoding: "utf8", timeout: 10_000,
    });
    expect(output.trim().split(/\r?\n/)).toEqual(["1,1,1,1,1", "outside,,,outside,"]);
    expect(buildClaudeWindowsCommand(command, "windows", false)).toBe(command);
  });

  it.skipIf(!isWindows)("CMD 普通启动不再拉起 PowerShell，隐私变量不泄漏到外层", () => {
    const scoped = buildClaudeWindowsCommand("set DISABLE_TELEMETRY", "cmd", true);
    expect(scoped).not.toContain("powershell.exe");
    const result = spawnSync("cmd.exe", ["/d", "/s", "/c", '"' + scoped + ' & set DISABLE_TELEMETRY"'], {
      env: shellEnv, encoding: "utf8", timeout: 5000, windowsVerbatimArguments: true,
    });
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/)).toEqual(["DISABLE_TELEMETRY=1", "DISABLE_TELEMETRY=outside"]);
    expect(buildClaudeWindowsCommand("claude --resume sample-id", "cmd", true)).not.toContain("powershell.exe");
    expect(buildClaudeWindowsCommand('claude --resume "a&b"', "cmd", true)).toContain("-EncodedCommand");
  });

  it.skipIf(!isWindows)("CMD 子进程能执行复合命令，退出后原有变量仍在", () => {
    const command = 'if "%DISABLE_ERROR_REPORTING%"=="1" echo "child&value" && echo %CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC%'
      + ",%DISABLE_FEEDBACK_COMMAND%,%CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY%";
    const scoped = buildClaudeWindowsCommand(command, "cmd", true);
    const result = spawnSync("cmd.exe", ["/d", "/s", "/c", '"' + scoped
      + ' & echo %DISABLE_TELEMETRY%,%DISABLE_FEEDBACK_COMMAND% & if defined CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY echo leaked"'], {
      env: shellEnv, encoding: "utf8", timeout: 10_000, windowsVerbatimArguments: true,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/).map((line) => line.trimEnd())).toEqual(['"child&value"', "1,1,1", "outside,outside"]);
    const launched = spawnSync("cmd.exe", ["/d", "/v:off", "/c", scoped], {
      env: shellEnv, encoding: "utf8", timeout: 10_000,
    });
    expect(launched.stderr).toBe("");
    expect(launched.stdout.trim().split(/\r?\n/).map((line) => line.trimEnd())).toEqual(['"child&value"', "1,1,1"]);
    expect(buildClaudeWindowsCommand(command, "cmd", false)).toBe(command);
  });

  it("更新进程只添加两项禁用上报，不改动用户环境", () => {
    const base = { DISABLE_TELEMETRY: "outside", PATH: "/usr/bin" };
    expect(getClaudeUpdateEnvironment(base)).toEqual({
      ...base, DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1",
    });
    expect(base.DISABLE_TELEMETRY).toBe("outside");
  });

  it.skipIf(!isWindows || process.env.CODEXFLOW_TEST_WSL !== "1")("真实 WSL 只为当前命令注入隐私和代理", async () => {
    const launch = await prepareClaudeLaunch({
      command: 'printf "%s,%s,%s,%s,%s\n" "$DISABLE_TELEMETRY" "$CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"'
        + ' "$DISABLE_FEEDBACK_COMMAND" "$CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY" "$https_proxy"',
      terminal: "wsl",
      env: shellEnv,
      privacy: true,
      network: { proxyMode: "custom", proxyUrl: "http://proxy.example:8080" },
      resolveSystemProxy: async () => null,
    });
    const result = execFileSync("wsl.exe", [
      "--cd", "~", "--exec", "/bin/bash", "-c",
      launch.startupCmd + '\nprintf "%s" "${CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:-unset}"',
    ], { env: launch.env, encoding: "utf8", timeout: 10_000 });
    expect(result.trim()).toBe("1,1,1,1,http://proxy.example:8080/\nunset");
  });

  it.skipIf(!isWindows || process.env.CODEXFLOW_TEST_WSL !== "1")("外部 WSL 经 PowerShell 回退时保留选项、引号和换行", () => {
    const command = 'printf "%s\\n" \'spaces, "quotes", $ and \\ stay literal\'\nprintf "%s" "after newline"';
    const args = ["--cd", "~", "--", "bash", "-lc", command]
      .map(quoteWindowsNativeArgument).join(" ").replace(/'/g, "''");
    const script = "$ProgressPreference='SilentlyContinue'; $child = Start-Process -FilePath 'wsl.exe' -ArgumentList '"
      + args + "' -NoNewWindow -Wait -PassThru; exit $child.ExitCode";
    const output = execFileSync("powershell.exe", ["-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], {
      env: shellEnv, encoding: "utf8", timeout: 10_000,
    });
    expect(output.replace(/\r\n/g, "\n").trim()).toBe('spaces, "quotes", $ and \\ stay literal\nafter newline');
  });
});
