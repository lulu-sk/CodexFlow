// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { describe, expect, it, vi } from "vitest";
import { createClaudeUpdateScheduler, runClaudeUpdate } from "./update";

const execute = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  execFile: (file: string, args: string[], options: object, done: (error: null) => void) => execute(file, args, options, done),
}));
vi.mock("../windowsPathEnvironment", () => ({
  refreshWindowsEnvironment: async (env: NodeJS.ProcessEnv) => env,
}));

describe("Claude 自动更新", () => {
  it.skipIf(process.platform !== "win32")("原生更新保留选中的命令和隐私设置，只用独立进程升级", async () => {
    execute.mockImplementationOnce((_file, _args, _options, done) => done(null));
    expect(await runClaudeUpdate({ terminal: "cmd", executable: "claude.exe" }, {
      proxyMode: "custom", proxyUrl: "http://proxy.example:8080",
    }, async () => null)).toBe("done");
    const [file, args, options] = execute.mock.calls[0];
    const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
    expect(file).toMatch(/powershell\.exe$/i);
    expect(script).toContain("$cfExecutable = 'claude.exe'");
    expect(script).toContain("& $claude.Source update");
    expect(options.timeout).toBeGreaterThan(0);
    expect(options.env).toMatchObject({
      HTTPS_PROXY: "http://proxy.example:8080/",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
    });
    expect(options.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe(process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC);
  });

  it.skipIf(process.platform !== "win32").each([true, false])("WinGet 便携链接按代理权限更新，允许参数为 %s", async enabled => {
    execute.mockClear();
    execute.mockImplementationOnce((_file, _args, _options, done) => done(null));
    expect(await runClaudeUpdate({ terminal: "windows" }, { proxyEnabled: false }, async () => null)).toBe("done");
    const [file, args, options] = execute.mock.calls[0];
    const setup = [
      "$ProgressPreference = 'SilentlyContinue'",
      "function Get-Process { }",
      "function Get-Command { if ($args[0] -eq 'winget.exe') { @{ Source = 'Test-WinGet' } } else { @{ Source = 'Test-Native' } } }",
      "function Get-Item { @{ Target = '\\example\\WinGet\\Packages\\Anthropic.ClaudeCode_Microsoft.Winget.Source_example\\claude.exe' } }",
      "function Test-WinGet {",
      "  if (($args -join ' ') -eq 'settings export') {",
      "    $global:LASTEXITCODE = 0",
      "    return '{\"adminSettings\":{\"ProxyCommandLineOptions\":" + enabled + "}}'",
      "  }",
      "  $args -join ' '",
      "  $global:LASTEXITCODE = -1978335189",
      "}",
      "function Test-Native { throw 'wrong update channel' }",
    ].join("\n");
    const script = setup + "\n" + Buffer.from(args.at(-1), "base64").toString("utf16le");
    const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const output = execFileSync(file, [...args.slice(0, -1), Buffer.from(script, "utf16le").toString("base64")], {
      env: options.env, encoding: "utf8", timeout: 10_000,
    });
    expect(output.trim().split(/\r?\n/).at(-1)).toBe("upgrade --id Anthropic.ClaudeCode --exact --source winget --scope user --silent --disable-interactivity" + (enabled ? " --no-proxy" : ""));
  });

  it("更新完成后限频，遇到正在运行的会话则较快重试", async () => {
    let now = 1;
    const run = vi.fn<Parameters<typeof createClaudeUpdateScheduler>[0]>()
      .mockResolvedValueOnce("busy").mockResolvedValueOnce("done");
    const tick = createClaudeUpdateScheduler(run, () => now);
    expect(await tick({ terminal: "windows" })).toBe("busy");
    now += 4 * 60_000;
    expect(await tick({ terminal: "pwsh" })).toBeUndefined();
    now += 60_000;
    expect(await tick({ terminal: "cmd" })).toBe("done");
    now += 23 * 60 * 60_000;
    expect(await tick({ terminal: "windows" })).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("上一个更新还没完成时，不启动第二个安装任务", async () => {
    let finish!: () => void;
    const run = vi.fn<Parameters<typeof createClaudeUpdateScheduler>[0]>()
      .mockImplementation(() => new Promise((resolve) => { finish = () => resolve("done"); }));
    const tick = createClaudeUpdateScheduler(run);
    const pending = tick({ terminal: "windows" });
    expect(await tick({ terminal: "wsl", distro: "Example Linux" })).toBeUndefined();
    finish();
    expect(await pending).toBe("done");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
