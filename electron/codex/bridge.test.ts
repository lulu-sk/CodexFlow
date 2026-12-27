import fs from "node:fs/promises";
import { existsSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const processMocks = vi.hoisted(() => ({ spawn: vi.fn(), execFileSync: vi.fn(), execFile: vi.fn() }));
vi.mock("node:child_process", () => processMocks);
const authPathMock = vi.hoisted(() => ({ resolveCodexAuthJsonPathAsync: vi.fn() }));
vi.mock("./authPath", () => authPathMock);
const environment = vi.hoisted(() => vi.fn());
vi.mock("../windowsPathEnvironment", () => ({ refreshWindowsEnvironment: environment }));
vi.mock("../log", () => ({ perfLogger: { log: vi.fn() } }));
import { CodexAccountReadError, CodexBridge } from "./bridge";
import * as wsl from "../wsl";

let tempRoot: string;
let bridge: CodexBridge;
let child: EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: Writable; killed: boolean; kill: ReturnType<typeof vi.fn> };
let messages: any[];
let respond: (message: any) => any;

/** 生成只含测试身份的 JWT 夹具。 */
function identityToken(overrides: Record<string, unknown> = {}, email?: string): string {
  return `header.${Buffer.from(JSON.stringify({
    "https://api.openai.com/auth": { chatgpt_account_id: "account-test", chatgpt_user_id: "user-test", chatgpt_plan_type: "plus", ...overrides },
    "https://api.openai.com/profile": { email },
  })).toString("base64url")}.signature`;
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-bridge-test-"));
  const binary = path.join(tempRoot, "codex.exe");
  await fs.writeFile(binary, "test", "utf8");
  vi.stubEnv("CODEXFLOW_CODEX_BIN", binary);
  environment.mockReset().mockResolvedValue({});
  authPathMock.resolveCodexAuthJsonPathAsync.mockResolvedValue({ ok: true, authJsonPath: path.join(tempRoot, "auth.json") });
  processMocks.spawn.mockReset();
  processMocks.execFileSync.mockReset();
  processMocks.execFile.mockReset();
  messages = [];
  respond = (message) => message.method === "initialize" ? { userAgent: "test-client" } : {};
  child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), killed: false,
    kill: vi.fn(() => { child.killed = true; child.emit("exit", 0, null); }),
    stdin: new Writable({
      write(chunk, _encoding, callback) {
        const message = JSON.parse(String(chunk));
        messages.push(message);
        if (message.id) {
          const result = respond(message);
          if (result !== undefined) child.stdout.write(JSON.stringify({ id: message.id, ...(result?.rpcError ? { error: result.rpcError } : { result }) }) + "\n");
        }
        callback();
      },
    }),
  });
  processMocks.spawn.mockReturnValue(child);
  bridge = new CodexBridge();
});

afterEach(async () => {
  await bridge.dispose();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe("Codex 账号与额度协议", () => {
  it("查询共享服务不会重启，用户确认且环境核对通过后才重启并复查", async () => {
    processMocks.execFile.mockImplementation((_file, args, _options, done) => {
      done(null, JSON.stringify({ status: args.at(-1) === "restart" ? "restarted" : "running" }));
    });
    expect(await bridge.checkDaemon()).toBe(true);
    expect(processMocks.execFile.mock.calls.map(call => call[1])).toEqual([["app-server", "daemon", "version"]]);
    expect(await bridge.checkDaemon(async () => false)).toBe(false);
    expect(await bridge.checkDaemon(async () => true)).toBe(true);
    expect(processMocks.execFile.mock.calls.map(call => call[1].at(-1))).toEqual(["version", "version", "version", "restart", "version"]);
    expect(processMocks.spawn).not.toHaveBeenCalled();
  });

  it.each(["", "not JSON", '{"status":"stopped"}', '{}'])("后台不可达或响应不明确时不得尝试重启 %s", async output => {
    processMocks.execFile.mockImplementation((_file, _args, _options, done) => done(output ? null : Error("timeout"), output));
    const guard = vi.fn();
    expect(await bridge.checkDaemon(guard)).toBe(false);
    expect(guard).not.toHaveBeenCalled();
    expect(processMocks.execFile).toHaveBeenCalledTimes(1);
  });

  it("在所选 WSL 发行版内管理服务，重启后无法重新连接不能报成功", async () => {
    vi.stubEnv("CODEXFLOW_CODEX_BIN", "");
    bridge = new CodexBridge({ mode: "wsl", wslDistro: "TestLinux" });
    const responses = ["running", "restarted", "stopped"];
    processMocks.execFile.mockImplementation((_file, _args, _options, done) => done(null, JSON.stringify({ status: responses.shift() })));
    expect(await bridge.checkDaemon(async () => true)).toBe(false);
    expect(processMocks.execFile.mock.calls.map(([file, args]) => [file, args[1], args.at(-1)])).toEqual(
      ["version", "restart", "version"].map(action => ["wsl.exe", "TestLinux", expect.stringContaining("exec codex app-server daemon " + action)]));
  });

  /** 只加载临时 .profile。真正运行生成的脚本，命令搜索路径里只有转换路径和打印目录的替身。 */
  async function isolatedWsl(skip: () => void) {
    const { spawnSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const git = spawnSync("git", ["--exec-path"], { encoding: "utf8", timeout: 3000 }).stdout?.trim();
    const bash = git ? path.resolve(git, "../../..", "bin", "bash.exe") : "";
    if (!existsSync(bash)) skip();
    for (const name of ["CODEXFLOW_CODEX_BIN", "CODEXFLOW_PROXY", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]) vi.stubEnv(name, "");
    const home = path.join(tempRoot, "A's login");
    const profile = path.join(tempRoot, ".profile");
    await fs.mkdir(home);
    await fs.mkdir(path.join(tempRoot, "B"));
    await fs.writeFile(path.join(tempRoot, "wslpath"), '#!/bin/sh\n[ "$1" = -w ] && printf "%s\\n" "$2"\n', { mode: 0o700 });
    await fs.writeFile(path.join(tempRoot, "codex"), '#!/bin/sh\nprintf "%s\\n" "$CODEX_HOME"\n', { mode: 0o700 });
    /** 模拟每次 sh -lc 都重新加载同一份登录配置。 */
    const configure = (change = "") => writeFileSync(profile, 'export CODEX_HOME="$LOGIN_A"\n' + change + "\n");
    configure();
    /** 不运行 WSL，外壳只继承测试变量。 */
    const execute = (script: string) => {
      const result = spawnSync(bash, ["--noprofile", "--norc", "-c", 'export HOME="$PWD" PATH="$PWD"\n. "$HOME/.profile"\n' + script], {
        cwd: tempRoot, env: { SystemRoot: process.env.SystemRoot, HOME: tempRoot, LOGIN_A: home, LOGIN_B: path.join(tempRoot, "B") },
        timeout: 3000, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
      });
      if (result.error) throw result.error;
      return { status: result.status, output: result.stdout.trim() };
    };
    vi.spyOn(wsl, "execInWslAsync").mockImplementation(async (_, script) => {
      const { output } = execute(script);
      // 探测命令和结果都不能携带临时配置里的密钥值。
      expect(script).not.toContain("fixture");
      expect(output).not.toContain("fixture");
      return output;
    });
    const real = await vi.importActual<typeof import("./authPath")>("./authPath");
    authPathMock.resolveCodexAuthJsonPathAsync.mockImplementation(real.resolveCodexAuthJsonPathAsync);
    bridge = new CodexBridge({ mode: "wsl", wslDistro: "TestLinux" }, path.join(home, "auth.json"));
    return { home, configure, execute };
  }

  it.for(["", 'export CODEX_HOME="$LOGIN_B"', "export OPENAI_API_KEY=fixture"])(
    "WSL 最后一次确认后修改 .profile，只有环境未变才执行重启并复查（%s）", { timeout: 15_000 }, async (change, { skip }) => {
      const { home, configure, execute } = await isolatedWsl(skip);
      const calls: string[] = [];
      processMocks.execFile.mockImplementation((_file, args, _options, done) => {
        const { output, status } = execute(args.at(-1));
        if (output) calls.push(output);
        const restart = processMocks.execFile.mock.calls.length === 2;
        if (restart) configure();
        done(status !== 0 ? Error("拒绝执行") : null, JSON.stringify({ status: restart ? "restarted" : "running" }));
      });
      let checks = 0;
      const ok = await bridge.checkDaemon(async () => {
        if (++checks === 2) configure(change);
        return true;
      });
      expect(checks).toBe(2);
      expect(calls).toEqual(change ? [home] : [home, home, home]);
      expect(ok).toBe(!change);
    });

  it.for([
    ["", "", true],
    ["", 'export CODEX_HOME="$LOGIN_B"', false],
    ["", "export OPENAI_API_KEY=fixture", false],
    ["export OPENAI_API_KEY=fixture", "", false],
    ["export OPENAI_API_KEY=fixture", "export CODEX_API_KEY=fixture", false],
    ["export OPENAI_API_KEY=fixture", "export OPENAI_API_KEY=fixture", true],
    ["export OPENAI_API_KEY=fixture", "export OPENAI_API_KEY=fixture-updated", true],
    ["", "export -n CODEX_HOME", false],
    ["", "OPENAI_API_KEY=fixture", true],
  ] as const)("WSL 账号查询只使用已确认的目录和鉴权变量（%s → %s）", { timeout: 10_000 }, async ([before, after, allowed], { skip }) => {
    const { home, configure, execute } = await isolatedWsl(skip);
    configure(before);
    processMocks.spawn.mockImplementationOnce((_file, args) => {
      const script = args.at(-1);
      expect(args.join("\n")).not.toContain("fixture");
      configure(after);
      const { status, output } = execute(script);
      expect(output).toBe(allowed ? home : "");
      if (status !== 0) throw new Error("拒绝执行");
      return child;
    });
    const authMode = before ? "apiKey" : "chatgpt";
    respond = message => message.method === "account/read" ? { account: { type: authMode } } : {};
    if (allowed) await expect(bridge.getAccountInfo()).resolves.toMatchObject({ authMode });
    else await expect(bridge.getAccountInfo()).rejects.toThrow("拒绝执行");
    expect(processMocks.spawn).toHaveBeenCalledOnce();
  });

  it("同一 WSL 目录新增密钥时不复用订阅查询进程，也不允许重启后台", async () => {
    vi.stubEnv("CODEXFLOW_CODEX_BIN", "");
    const authJsonPath = path.join(tempRoot, "auth.json");
    const options = { mode: "wsl", wslDistro: "TestLinux" } as const;
    bridge = new CodexBridge(options, authJsonPath);
    authPathMock.resolveCodexAuthJsonPathAsync.mockResolvedValue({ ok: true, authJsonPath, wslAuth: "" });
    respond = message => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    authPathMock.resolveCodexAuthJsonPathAsync.mockResolvedValue({ ok: true, authJsonPath, wslAuth: "OPENAI_API_KEY" });
    await bridge.getAccountInfo();
    expect(processMocks.spawn).toHaveBeenCalledTimes(2);
    expect(await bridge.checkDaemon(async () => true)).toBe(false);
    expect(processMocks.execFile).not.toHaveBeenCalled();
    const previous = new CodexBridge(options, authJsonPath, "");
    await expect(previous.getRateLimit()).rejects.toThrow("运行环境已变更");
    expect(processMocks.spawn).toHaveBeenCalledTimes(2);
  });

  it("兼容新版令牌中的 user_id 身份字段", async () => {
    respond = (message) => message.method === "account/read" ? { account: { type: "chatgpt", email: null, planType: "plus" } }
      : message.method === "getAuthStatus" ? { authToken: identityToken({ chatgpt_user_id: undefined, user_id: "auth-user-test" }) } : {};
    expect((await bridge.getAccountInfo()).userId).toBe("auth-user-test");
  });

  it("完成初始化握手，通过官方账号接口取得邮箱与套餐，并补齐身份 ID", async () => {
    const fixtures: Record<string, unknown> = {
      initialize: { userAgent: "test-client" },
      "account/read": { account: { type: "chatgpt", email: "user@example.test", planType: "pro" } },
      getAuthStatus: { authToken: identityToken() },
    };
    respond = (message) => fixtures[message.method];
    expect(await bridge.getAccountInfo()).toEqual({ authMode: "chatgpt", email: "user@example.test", plan: "pro", accountId: "account-test", userId: "user-test" });
    expect(messages.slice(0, 3).map((message) => message.method)).toEqual(["initialize", "initialized", "account/read"]);
    expect(messages.find((message) => message.method === "account/read").params.refreshToken).toBe(false);
  });

  it("支持不导出令牌的登录方式，不能误判为未登录", async () => {
    respond = (message) => message.method === "account/read" ? { account: { type: "chatgpt", email: null, planType: "business" } }
      : message.method === "getAuthStatus" ? { authToken: null } : {};
    expect(await bridge.getAccountInfo()).toMatchObject({ authMode: "chatgpt", plan: "business" });
    respond = (message) => message.method === "account/read" ? { account: { type: "apiKey" } } : {};
    expect(await bridge.getAccountInfo()).toMatchObject({ authMode: "apiKey", email: null });
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    expect(await bridge.getAccountInfo()).toMatchObject({ authMode: null, email: null, accountId: null });
  });

  it("两次查询期间换号时不拼接不同账号的邮箱和身份编号", async () => {
    let email = "other@example.test";
    respond = message => message.method === "account/read" ? { account: { type: "chatgpt", email: "user@example.test" } }
      : message.method === "getAuthStatus" ? { authToken: identityToken({}, email) } : {};
    await expect(bridge.getAccountInfo()).rejects.toThrow("无法确认 Codex 登录状态");
    email = "USER@example.test";
    expect(await bridge.getAccountInfo()).toMatchObject({ email: "user@example.test", userId: "user-test" });
  });

  it("选择 Codex 额度桶并转换分钟和绝对重置时间", async () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    respond = (message) => message.method === "account/rateLimits/read" ? {
      rateLimits: { primary: { usedPercent: 99 } },
      rateLimitsByLimitId: { codex: { primary: { usedPercent: 25, windowDurationMins: 300, resetsAt }, secondary: null } },
    } : {};
    const snapshot = await bridge.getRateLimit();
    expect(snapshot.primary).toMatchObject({ usedPercent: 25, limitWindowSeconds: 18_000, resetsAt });
    expect(snapshot.primary?.resetAfterSeconds).toBeGreaterThanOrEqual(3599);
    expect(snapshot.secondary).toBeNull();
  });

  it.each([{}, { account: false }, { account: {} }])("账号响应异常时不当作已退出 %j", async result => {
    respond = message => message.method === "account/read" ? result : {};
    await expect(bridge.getAccountInfo()).rejects.toThrow("无法确认 Codex 登录状态");
  });

  it("普通协议错误直接报错，不能退回旧接口或伪装成已退出登录", async () => {
    respond = (message) => message.method === "account/read" ? { rpcError: { code: -32000, message: "account unavailable" } } : {};
    const query = bridge.getAccountInfo();
    await expect(query).rejects.toBeInstanceOf(CodexAccountReadError);
    await expect(query).rejects.toThrow("account unavailable");
    expect(messages.some((message) => message.method === "getAuthStatus")).toBe(false);
  });

  it("仅旧版不支持新接口时使用历史身份与 HTTP 额度查询", async () => {
    respond = (message) => message.method.startsWith("account/") ? { rpcError: { code: -32601, message: "Method not found" } }
      : message.method === "getAuthStatus" ? { authToken: identityToken() } : {};
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18_000, reset_after_seconds: 600 } } })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await bridge.getAccountInfo()).toMatchObject({ accountId: "account-test", plan: "plus" });
    expect((await bridge.getRateLimit()).primary).toMatchObject({ usedPercent: 10, resetAfterSeconds: 600 });
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("旧版 CLI 查询当前登录时仍可在 401 后刷新一次", async () => {
    respond = message => message.method === "account/rateLimits/read" ? { rpcError: { code: -32601, message: "Method not found" } }
      : message.method === "getAuthStatus" ? { authToken: identityToken() } : { userAgent: "test-client" };
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ rate_limit: { primary_window: { used_percent: 50 } } })));
    vi.stubGlobal("fetch", request);
    expect((await bridge.getRateLimit()).primary?.usedPercent).toBe(50);
    expect(messages.filter(m => m.method === "getAuthStatus").map(m => m.params.refreshToken)).toEqual([false, true]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][1].headers).toMatchObject({ "ChatGPT-Account-Id": "account-test", "User-Agent": "test-client" });
  });

  it("初始化和业务请求均有超时，失败后可结束等待", async () => {
    vi.spyOn(fs, "stat").mockRejectedValue(new Error("missing"));
    vi.useFakeTimers();
    respond = () => undefined;
    const pending = expect(bridge.getAccountInfo()).rejects.toThrow("timed out: initialize");
    await vi.advanceTimersByTimeAsync(20_001);
    await pending;
    expect(child.kill).toHaveBeenCalled();
  });

  it("进程退出时立即拒绝待处理请求", async () => {
    let onAccountRequest: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { onAccountRequest = resolve; });
    respond = (message) => {
      if (message.method === "account/read") {
        onAccountRequest();
        return undefined;
      }
      return {};
    };
    const pending = expect(bridge.getAccountInfo()).rejects.toThrow("CODEX_CLI_EXITED");
    await started;
    child.emit("exit", 1, null);
    await pending;
  });

  it("异步输入断管只拒绝后台查询，后续查询可以重新启动", async () => {
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    const previous = child;
    const pipeError = Object.assign(new Error("write EPIPE"), { code: "EPIPE", syscall: "write" });
    // 模拟检查输入管道后，对端在实际异步写入前关闭的竞态。
    vi.spyOn(child.stdin, "_write").mockImplementation((_chunk, _encoding, callback) => {
      setImmediate(() => callback(pipeError));
    });
    await expect(bridge.getRateLimit()).rejects.toThrow("write EPIPE");
    expect(previous.kill).toHaveBeenCalled();
    expect((bridge as any).requestTimers.size).toBe(0);

    child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(), stderr: new PassThrough(),
      stdin: new Writable({
        /** 让重启后的查询进程正常回应协议请求。 */
        write(chunk, _encoding, callback) {
          const message = JSON.parse(String(chunk));
          const result = message.method === "account/rateLimits/read" ? { rateLimits: {} } : {};
          if (message.id) child.stdout.write(JSON.stringify({ id: message.id, result }) + "\n");
          callback();
        },
      }),
      killed: false, kill: vi.fn(),
    });
    processMocks.spawn.mockReturnValue(child);
    await expect(bridge.getRateLimit()).resolves.toMatchObject({ primary: null, secondary: null });
    // 旧管道迟到的错误不能清理新启动的查询进程。
    previous.stdin.emit("error", pipeError);
    expect((bridge as any).proc).toBe(child);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it("外部凭据文件变化时重新读取登录身份，内容不变时复用进程", async () => {
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    await bridge.getAccountInfo();
    expect(processMocks.spawn).toHaveBeenCalledTimes(1);
    await fs.writeFile(path.join(tempRoot, "auth.json"), JSON.stringify({ tokens: { access_token: "test-token" } }), "utf8");
    await bridge.getAccountInfo();
    expect(child.kill).toHaveBeenCalled();
    expect(processMocks.spawn).toHaveBeenCalledTimes(2);
  });

  it("切换本机主目录时即使两边都未登录，也更新查询和后台检查的目录", async () => {
    respond = message => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    const home = path.join(tempRoot, "second");
    authPathMock.resolveCodexAuthJsonPathAsync.mockResolvedValue({ ok: true, authJsonPath: path.join(home, "auth.json") });
    await bridge.getAccountInfo();
    expect(processMocks.spawn.mock.calls.map(call => call[2].env.CODEX_HOME)).toEqual([tempRoot, home]);
    processMocks.execFile.mockImplementation((_file, _args, _options, done) => done(null, JSON.stringify({ status: "running" })));
    expect(await bridge.checkDaemon()).toBe(true);
    expect(processMocks.execFile.mock.calls[0][2].env.CODEX_HOME).toBe(home);
  });

  it("固定目录后拒绝转到同一账号的其他目录，旧进程不能继续返回身份或额度", async () => {
    bridge = new CodexBridge({}, path.join(tempRoot, "auth.json"));
    respond = message => message.method === "account/read" ? { account: null } : {};
    environment.mockResolvedValue({ codex_home: tempRoot, Path: tempRoot, TEST_VALUE: "refreshed" });
    await bridge.getAccountInfo();
    const { env } = processMocks.spawn.mock.calls[0][2];
    expect(env).toMatchObject({ CODEX_HOME: tempRoot, TEST_VALUE: "refreshed" });
    expect(env.codex_home).toBeUndefined();
    expect(env.PATH).toContain(tempRoot);
    authPathMock.resolveCodexAuthJsonPathAsync.mockResolvedValue({ ok: true, authJsonPath: path.join(tempRoot, "second", "auth.json") });
    await expect(bridge.getAccountInfo(true)).rejects.toThrow("运行环境已变更");
    await expect(bridge.getRateLimit()).rejects.toThrow("运行环境已变更");
    await expect(bridge.checkDaemon()).rejects.toThrow("运行环境已变更");
    expect(processMocks.spawn).toHaveBeenCalledTimes(1);
    expect(processMocks.execFile).not.toHaveBeenCalled();
    expect(messages.filter(m => m.method === "account/read")).toHaveLength(1);
  });

  it("等待后台确认时目录变化，即使没有其他查询也不得重启", async () => {
    processMocks.execFile.mockImplementation((_file, _args, _options, done) => done(null, JSON.stringify({ status: "running" })));
    const restarted = await bridge.checkDaemon(async () => {
      authPathMock.resolveCodexAuthJsonPathAsync.mockResolvedValue({ ok: true, authJsonPath: path.join(tempRoot, "other", "auth.json") });
      return true;
    });
    expect(restarted).toBe(false);
    expect(processMocks.execFile.mock.calls.map(call => call[1].at(-1))).toEqual(["version"]);
  });

  it.each([true, false])("重启及复查只使用最终核验的环境，最后一次刷新新增密钥 %s", async added => {
    processMocks.execFile.mockImplementation((_file, args, _options, done) => {
      done(null, JSON.stringify({ status: args.at(-1) === "restart" ? "restarted" : "running" }));
    });
    environment.mockResolvedValueOnce({}).mockResolvedValue({ TAG: "final", OPENAI_API_KEY: added ? "fixture" : undefined });
    const verify = vi.fn(async (env: NodeJS.ProcessEnv) => !env.OPENAI_API_KEY);
    const ok = await bridge.checkDaemon(verify);
    expect(ok).toBe(!added);
    expect(verify).toHaveBeenNthCalledWith(2, expect.objectContaining({ TAG: "final" }));
    expect(processMocks.execFile.mock.calls.map(call => call[1].at(-1))).toEqual(added ? ["version"] : ["version", "restart", "version"]);
    for (const call of processMocks.execFile.mock.calls.slice(1)) expect(call[2].env).toBe(verify.mock.calls[1][0]);
  });

  it("旧额度请求仍在执行时登录变化，新查询不会被交给旧进程", async () => {
    let started!: (id: string) => void;
    const request = new Promise<string>(resolve => { started = resolve; });
    respond = message => {
      if (message.method === "account/rateLimits/read") {
        started(message.id);
        return undefined;
      }
      return { account: null };
    };
    const pending = bridge.getRateLimit();
    const id = await request;
    await fs.writeFile(path.join(tempRoot, "auth.json"), "{}", "utf8");
    await expect(bridge.getAccountInfo()).rejects.toThrow("登录已变化");
    expect(messages.some(message => message.method === "account/read")).toBe(false);
    expect(child.kill).not.toHaveBeenCalled();
    child.stdout.write(JSON.stringify({ id, result: { rateLimits: {} } }) + "\n");
    await pending;
    await expect(bridge.getAccountInfo()).resolves.toMatchObject({ authMode: null });
    expect(processMocks.spawn).toHaveBeenCalledTimes(2);
  });

  it("业务请求超时后清理计时器，后续请求仍可成功", async () => {
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    vi.spyOn(fs, "stat").mockRejectedValue(new Error("missing"));
    vi.useFakeTimers();
    respond = (message) => message.method === "account/rateLimits/read" ? undefined : {};
    const pending = expect(bridge.getRateLimit()).rejects.toThrow("timed out: account/rateLimits/read");
    await vi.advanceTimersByTimeAsync(20_001);
    await pending;
    expect(vi.getTimerCount()).toBe(0);
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("Windows 可以直接使用 PATH 中的 Codex 可执行文件", async () => {
    vi.stubEnv("CODEXFLOW_CODEX_BIN", "");
    processMocks.execFileSync.mockReturnValue(path.join(tempRoot, "codex.exe"));
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    expect(processMocks.spawn.mock.calls[0][0]).toBe(path.join(tempRoot, "codex.exe"));
  });

  it("macOS/Linux 可以直接使用 PATH 中的 Codex 可执行文件", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    const binary = path.join(tempRoot, "codex");
    await fs.writeFile(binary, "test", "utf8");
    await fs.chmod(binary, 0o755);
    vi.stubEnv("CODEXFLOW_CODEX_BIN", "");
    vi.stubEnv("PATH", tempRoot);
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "linux" });
      await bridge.getAccountInfo();
      expect(processMocks.spawn.mock.calls[0][0]).toBe(binary);
      expect(processMocks.execFileSync).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("WSL 优先使用所选发行版安装的 Codex", async () => {
    vi.stubEnv("CODEXFLOW_CODEX_BIN", "");
    bridge = new CodexBridge({ mode: "wsl", wslDistro: "TestLinux" });
    respond = (message) => message.method === "account/read" ? { account: null } : {};
    await bridge.getAccountInfo();
    expect(processMocks.spawn.mock.calls[0][0]).toBe("wsl.exe");
    expect(processMocks.spawn.mock.calls[0][1]).toEqual(expect.arrayContaining(["TestLinux", expect.stringContaining("exec codex app-server")]));
    expect(processMocks.execFileSync).not.toHaveBeenCalled();
  });
});
