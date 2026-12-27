// SPDX-License-Identifier: Apache-2.0

import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ exec: vi.fn(), env: vi.fn(), wsl: vi.fn(), closeInput: vi.fn() }));
vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(), execFile: mocks.exec,
}));
vi.mock("../windowsPathEnvironment", () => ({ refreshWindowsEnvironment: mocks.env }));
vi.mock("../wsl", async importOriginal => ({ ...await importOriginal<typeof import("../wsl")>(), execInWslAsync: mocks.wsl }));

import * as authFiles from "../providers/authFile";
import { grokAccounts } from "./accounts";
import { probeGrokLogin, runGrokCli } from "./cli";
import { getGrokUsageSnapshotAsync } from "./usage";

const home = path.join(os.tmpdir(), "grok profile");
const auth = path.join(home, "alternate.json");
const native = { terminal: "pwsh" } as const;
const wsl = { terminal: "wsl", distro: "Fixture" } as const;
const unc = "\\\\wsl.localhost\\Fixture\\tmp\\test dir's $file";
const help = "Options:\n  --leader-socket <PATH>\n\x1b[1mCommands:\x1b[0m\r\n  usage   Plan\r\n  sessions   History\r\n  models   List\r\n";
const usage = '{"status":"ok","usedPercent":25}';

/** 模拟带输出的成功、失败和超时，所有用例均不执行真实登录程序。 */
function reply(stdout: string, error: Error | null = null) {
  mocks.exec.mockImplementationOnce((_file, _args, _options, done) => {
    done(error, stdout, "private diagnostic");
    return { stdin: { end: mocks.closeInput } };
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.env.mockResolvedValue({ Path: "fixture-path", grok_home: "old", GroK_Auth_PATh: "old", xai_api_key: "example" });
});

afterEach(() => { vi.restoreAllMocks(); });

describe("Grok 官方命令", () => {
  it("只向当前账号查询额度，忽略自定义启动命令并关闭标准输入", async () => {
    reply(help);
    reply(usage);
    const env = { ...native, startupCmd: "custom" };
    expect(await runGrokCli(env, "usage", home, auth)).toBe(usage);
    expect(mocks.exec.mock.calls.map(call => call[1])).toEqual([["--help"], ["usage", "--json"]]);
    for (const [file, , options] of mocks.exec.mock.calls) {
      expect(file).toBe(process.platform === "win32" ? "grok.exe" : "grok");
      expect(options).toMatchObject({ cwd: os.homedir(), shell: false, windowsHide: true });
      expect(options.env).toEqual({ Path: "fixture-path", GROK_HOME: home, GROK_AUTH_PATH: auth, NO_COLOR: "1" });
      expect(options.timeout).toBeGreaterThan(0);
    }
    expect(mocks.closeInput).toHaveBeenCalledTimes(2);
  });

  it("备用登录优先用模型列表续期，单独指定后台连接，丢弃命令输出", async () => {
    reply(help);
    reply("private model data");
    expect(await runGrokCli(native, "refresh", home, auth)).toBe("");
    const [, args, options] = mocks.exec.mock.calls[1];
    expect(args).toEqual(["models", "--leader-socket", home + "/leader-cf-refresh.sock"]);
    expect(options.timeout).toBe(8000);
  });

  it("读取帮助期间切换运行环境时不启动续期命令", async () => {
    reply(help);
    const changed = vi.fn().mockRejectedValue(new Error("GROK_USAGE_ACCOUNT_CHANGED"));
    await expect(runGrokCli(native, "refresh", home, auth, changed)).rejects.toThrow("GROK_USAGE_ACCOUNT_CHANGED");
    expect(mocks.exec.mock.calls.map(call => call[1])).toEqual([["--help"]]);
  });

  it("只在帮助列出 whoami 后核对登录，旧版不会把参数当成提问", async () => {
    reply(help + "  login    See whoami\nExamples:\n  whoami --format json");
    expect(await probeGrokLogin(native, home, auth)).toBe("legacy");
    expect(mocks.exec).toHaveBeenCalledTimes(1);
    reply(help + "  whoami   Show the account this CLI signs in to\n");
    reply('{"status":"authenticated"}');
    expect(await runGrokCli(native, "whoami", home, auth)).toBe('{"status":"authenticated"}');
    expect(mocks.exec.mock.calls[2][1]).toEqual(["whoami", "--format", "json"]);
    expect(mocks.exec.mock.calls[2][2].env.GROK_AUTH_PATH).toBe(auth);
  });

  it.each([
    ["程序不存在", "", Object.assign(new Error("spawn grok"), { code: "ENOENT" })],
    ["帮助超时", help + "  whoami   Login\n", Object.assign(new Error("timeout"), { killed: true })],
    ["帮助无法识别", "Usage: grok whoami", null],
    ["命令列表没有 whoami", "Commands:\n  login    Sign in", null],
  ] as const)("%s 时沿用旧登录，不执行身份命令", async (_reason, output, error) => {
    reply(output, error);
    expect(await probeGrokLogin(native, home, auth)).toBe("legacy");
    expect(mocks.exec.mock.calls.map(call => call[1])).toEqual([["--help"]]);
  });

  it("WSL 取不到帮助时沿用旧登录，不调用 Windows 程序", async () => {
    mocks.wsl.mockResolvedValueOnce(null);
    expect(await probeGrokLogin(wsl, unc, unc + "\\auth.json")).toBe("legacy");
    expect(mocks.wsl).toHaveBeenCalledTimes(1);
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it("帮助明确列出 whoami 后，只有身份命令确认未登录才要求重新登录", async () => {
    const modern = help + "  whoami   Show login\n";
    const signedOut = JSON.stringify({ status: "unauthenticated", isAuthenticated: false, hasAccessToken: false, hasRefreshToken: false, message: "Not logged in" });
    reply(modern);
    reply(signedOut);
    expect(await probeGrokLogin(native, home, auth)).toBe("signedOut");
    for (const output of ["{invalid", "{}", '{"isAuthenticated":false}', '{"status":"unauthenticated","isAuthenticated":true}',
      '{"status":"unauthenticated","isAuthenticated":false,"message":"offline"}',
      '{"status":"unauthenticated","isAuthenticated":false,"hasAccessToken":true}', '{"status":"authenticated","isAuthenticated":true}']) {
      reply(modern);
      reply(output);
      expect(await probeGrokLogin(native, home, auth)).toBe("unknown");
    }
    reply(modern);
    reply(signedOut, new Error("timeout"));
    expect(await probeGrokLogin(native, home, auth)).toBe("unknown");
    reply(modern);
    reply("", new Error("offline"));
    expect(await probeGrokLogin(native, home, auth)).toBe("unknown");
  });

  it("在 WSL 对应发行版内核对身份，失败不回退到 Windows", async () => {
    mocks.wsl.mockResolvedValueOnce(help + "  whoami   Login\n").mockResolvedValueOnce(null);
    expect(await probeGrokLogin(wsl, unc, unc + "\\auth.json")).toBe("unknown");
    expect(mocks.wsl.mock.calls[1][0]).toBe(wsl.distro);
    expect(mocks.wsl.mock.calls[1][1]).toContain("grok whoami --format json </dev/null");
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it("仅旧版缺少 models 时才使用 sessions list", async () => {
    reply("Commands:\n  sessions   List");
    reply("private history");
    expect(await runGrokCli(native, "refresh", home, auth)).toBe("");
    expect(mocks.exec.mock.calls[1][1]).toEqual(["sessions", "list"]);
  });

  it.each(["", "Usage: grok usage", "Commands:\n  login   Show usage\nExamples:\n  usage --json"])("不把说明或示例当成已支持的命令 %s", async output => {
    reply(output);
    expect(await runGrokCli(native, "usage", home, auth)).toBeNull();
    expect(mocks.exec).toHaveBeenCalledTimes(1);
  });

  it("命令超时不回传错误或输出，也不再尝试备用命令", async () => {
    reply(help);
    reply("private data", new Error("ETIMEDOUT private diagnostic"));
    expect(await runGrokCli(native, "refresh", home, auth)).toBeNull();
    expect(mocks.exec).toHaveBeenCalledTimes(2);
  });

  it("按登录文件的发行版调用，正确转义路径并在 Linux 内部限时", async () => {
    mocks.wsl.mockResolvedValueOnce(help).mockResolvedValueOnce("private data");
    expect(await runGrokCli({ terminal: "wsl" }, "refresh", unc, unc + "\\auth.json")).toBe("");
    const [distro, script, options] = mocks.wsl.mock.calls[1];
    expect(distro).toBe("Fixture");
    expect(script).toContain('cd "$HOME"');
    expect(script).toContain("GROK_HOME='/tmp/test dir'\\''s $file'");
    expect(script).toContain("GROK_AUTH_PATH='/tmp/test dir'\\''s $file/auth.json'");
    expect(script).toContain("timeout -k 1s 8s grok models --leader-socket '/tmp/test dir'\\''s $file/leader-cf-refresh.sock' </dev/null");
    expect(options.timeoutMs).toBeGreaterThan(8000);
    expect(mocks.exec).not.toHaveBeenCalled();
  });

  it.each([
    ["WSL 使用 Windows 挂载目录", wsl, home],
    ["Windows 使用 UNC 共享目录", native, "\\\\fixture.test\\share\\grok"],
  ] as const)("%s 时仍可读取旧版额度，禁止管理账号和启动 Grok", async (_case, env, dir) => {
    const file = path.join(dir, "auth.json");
    mocks.env.mockResolvedValue({ GROK_HOME: dir });
    mocks.wsl.mockResolvedValue("HOME_PATH=" + dir + "\nAUTH_PATH=" + file);
    const login = Buffer.from(JSON.stringify({
      "https://auth.x.ai::test-client": { auth_mode: "oidc", key: "fixture", user_id: "example" },
    }));
    const read = vi.spyOn(authFiles, "readOptionalAuthFile").mockImplementation(async name => name === file ? login : null);
    const billing = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response('{"creditUsagePercent":30}'));

    await expect(grokAccounts(env).list()).rejects.toThrow("GROK_ACCOUNT_UNAVAILABLE");
    expect(read).not.toHaveBeenCalled();
    await expect(getGrokUsageSnapshotAsync(env)).resolves.toMatchObject({ source: "billing-api", quota: { usedPercent: 30 } });
    expect(billing).toHaveBeenCalledTimes(1);
    expect(mocks.exec).not.toHaveBeenCalled();
    for (const [, script] of mocks.wsl.mock.calls) expect(script).toContain("wslpath -w");
  });

  it("发行版不同、共享目录和相对路径都不能触发命令", async () => {
    const other = unc.replace("Fixture", "Other");
    expect(await runGrokCli(wsl, "usage", unc, other + "\\auth.json")).toBeNull();
    expect(await runGrokCli(wsl, "usage", other, other + "\\auth.json")).toBeNull();
    expect(await runGrokCli(wsl, "usage", home, auth)).toBeNull();
    expect(await runGrokCli(native, "refresh", unc, unc + "\\auth.json")).toBeNull();
    expect(await runGrokCli(native, "refresh", home, "auth.json")).toBeNull();
    for (const char of ["\r", "\n", "\0"]) {
      expect(await probeGrokLogin(native, home + char, auth)).toBe("unknown");
      expect(await probeGrokLogin(wsl, unc, unc + char + "\\auth.json")).toBe("unknown");
    }
    expect(mocks.wsl).not.toHaveBeenCalled();
    expect(mocks.exec).not.toHaveBeenCalled();
  });
});
