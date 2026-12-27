import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const wslMocks = vi.hoisted(() => ({
  execInWslAsync: vi.fn(),
}));
const windowsMocks = vi.hoisted(() => ({ refreshWindowsEnvironment: vi.fn() }));
const cli = vi.hoisted(() => vi.fn());
const probe = vi.hoisted(() => vi.fn());

vi.mock("../wsl", () => wslMocks);
vi.mock("../windowsPathEnvironment", () => windowsMocks);
vi.mock("./cli", () => ({ runGrokCli: cli, probeGrokLogin: probe }));

import * as authFiles from "../providers/authFile";
import { wslEnvProbe } from "../providers/usageAuth";
import { buildWslLoginProbe } from "../providers/wslLogin";
import { __grokUsageTest, getGrokUsageSnapshotAsync } from "./usage";

const native = { terminal: "pwsh" } as const;
let tempRoot = "";
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "codexflow-grok-usage-"));
  vi.stubEnv("GROK_AUTH_PATH", "");
  vi.stubEnv("GROK_HOME", tempRoot);
  vi.stubEnv("XAI_API_KEY", "");
  vi.stubEnv("GROK_API_KEY", "");
  vi.stubEnv("CURSOR_API_KEY", "");
  vi.stubEnv("GROK_CLI_CHAT_PROXY_BASE_URL", "");
  cli.mockReset().mockResolvedValue(null);
  probe.mockReset().mockResolvedValue("legacy");
  wslMocks.execInWslAsync.mockReset();
  windowsMocks.refreshWindowsEnvironment.mockReset().mockImplementation(async () => ({
    GROK_HOME: process.env.GROK_HOME,
    GROK_AUTH_PATH: process.env.GROK_AUTH_PATH,
    XAI_API_KEY: process.env.XAI_API_KEY,
    GROK_API_KEY: process.env.GROK_API_KEY,
    CURSOR_API_KEY: process.env.CURSOR_API_KEY,
    GROK_CLI_CHAT_PROXY_BASE_URL: process.env.GROK_CLI_CHAT_PROXY_BASE_URL,
  }));
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await getGrokUsageSnapshotAsync({ terminal: "pwsh" }).catch(() => undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (tempRoot) await fs.promises.rm(tempRoot, { recursive: true, force: true });
});

/**
 * 写入去标识化的 Grok 认证测试夹具。
 */
async function writeAuthFixture(
  home: string,
  mode: "oidc" | "api_key",
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await fs.promises.mkdir(home, { recursive: true });
  const scope = mode === "oidc" ? "https://auth.x.ai::test-client" : "xai::api_key";
  await fs.promises.writeFile(path.join(home, "auth.json"), JSON.stringify({
    [scope]: {
      key: "test-token",
      auth_mode: mode,
      user_id: "test-user",
      email: "user@example.test",
      oidc_issuer: mode === "oidc" ? "https://auth.x.ai" : undefined,
      ...overrides,
    },
  }), "utf8");
}

/**
 * 让模拟 billing 接口返回指定 JSON 数据。
 */
function mockBillingResponse(data: unknown, status = 200): void {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  }));
}

/** 在临时目录写新版登录，按需保留旧版凭据来验证两者的优先级。 */
async function writeServiceFixture(legacy = false) {
  const file = path.join(tempRoot, "auth.json");
  if (legacy) await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
  const store = legacy ? JSON.parse(await fs.promises.readFile(file, "utf8")) : {};
  store["cursor::session"] = { key: "service-token", auth_mode: "oidc", oidc_issuer: "https://cursor.com" };
  await fs.promises.writeFile(file, JSON.stringify(store), "utf8");
}

/**
 * 写入一条 Grok 官方额度缓存日志。
 */
async function writeBillingLogFixture(home: string, ctx: unknown): Promise<void> {
  const logDir = path.join(home, "logs");
  await fs.promises.mkdir(logDir, { recursive: true });
  await fs.promises.writeFile(path.join(logDir, "unified.jsonl"), JSON.stringify({
    ts: "2026-01-02T03:04:05.000Z",
    src: "shell",
    lvl: "info",
    msg: "billing: fetched credits config",
    ctx,
  }) + "\n", "utf8");
}

describe("getGrokUsageSnapshotAsync", () => {
  it.each([["signedOut", "AUTH_REQUIRED"], ["unknown", "AUTH_UNKNOWN"]])("新版只有旧登录且核对结果为 %s 时不查计费、续期或使用旧缓存", async (status, code) => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    mockBillingResponse({ creditUsagePercent: 30 });
    await getGrokUsageSnapshotAsync(native);
    fetchMock.mockClear();
    probe.mockResolvedValue(status);
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_" + code);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cli).not.toHaveBeenCalled();
  });

  it("使用 Grok 官方支持的自定义认证文件", async () => {
    const authHome = path.join(tempRoot, "custom-auth");
    await writeAuthFixture(authHome, "oidc");
    vi.stubEnv("GROK_AUTH_PATH", path.join(authHome, "auth.json"));
    mockBillingResponse({ config: { creditUsagePercent: 10 } });
    expect((await getGrokUsageSnapshotAsync({ terminal: "pwsh" })).quota.usedPercent).toBe(10);
  });

  it("登录失效时不能用历史额度掩盖认证错误", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    await writeBillingLogFixture(tempRoot, { config: { creditUsagePercent: 10 } });
    mockBillingResponse({}, 401);
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_AUTH_EXPIRED");
    expect(cli).not.toHaveBeenCalled();
  });

  it.each(["401", "临近过期"])("%s 时由官方工具续期，重新读取同一账号的新令牌后查询", async reason => {
    const expires_at = new Date(Date.now() + (reason === "401" ? 60 : 1) * 60_000).toISOString();
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh", expires_at });
    cli.mockImplementationOnce(async () => {
      await writeAuthFixture(tempRoot, "oidc", { key: "fresh-token", refresh_token: "next-refresh" });
      return "";
    });
    if (reason === "401") fetchMock.mockResolvedValueOnce(new Response("", { status: 401 }));
    mockBillingResponse({ config: { creditUsagePercent: 12 } });
    expect((await getGrokUsageSnapshotAsync(native)).quota.usedPercent).toBe(12);
    expect(cli.mock.calls).toEqual([[native, "refresh", tempRoot, path.join(tempRoot, "auth.json"), expect.any(Function)]]);
    expect(fetchMock.mock.calls.map(([, request]) => request.headers.Authorization)).toEqual(
      reason === "401" ? ["Bearer test-token", "Bearer fresh-token"] : ["Bearer fresh-token"]);
  });

  it("并发刷新只查询一次，续期未更新令牌时冷却五分钟", async () => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    const auth = path.join(tempRoot, "auth.json");
    const bytes = await fs.promises.readFile(auth);
    // 让两个调用在同一轮拿到登录，排除磁盘读取速度对并发顺序的影响。
    vi.spyOn(authFiles, "readOptionalAuthFile").mockImplementation(async file => file === auth ? bytes : null);
    mockBillingResponse({}, 401);
    /** 当前令牌仍未更新，不能误报已登录或复用缓存。 */
    const query = () => expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_REFRESH_FAILED");
    await Promise.all([query(), query()]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await query();
    expect(cli).toHaveBeenCalledTimes(1);
    const later = Date.now() + 5 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await query();
    expect(cli).toHaveBeenCalledTimes(2);
  });

  it("续期期间改为另一个用户时不再重试，不能把新账号的额度归给原账号", async () => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    mockBillingResponse({}, 401);
    cli.mockImplementationOnce(async () => {
      await writeAuthFixture(tempRoot, "oidc", { key: "other-token", user_id: "other-user" });
      return "";
    });
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_ACCOUNT_CHANGED");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["test-user", "other-user"])("旧版计费请求返回前登录令牌变化，丢弃迟到的额度（%s）", async user_id => {
    await writeAuthFixture(tempRoot, "oidc");
    fetchMock.mockImplementationOnce(async () => {
      await writeAuthFixture(tempRoot, "oidc", { user_id, key: "other-token" });
      return new Response(JSON.stringify({ config: { creditUsagePercent: 50 } }));
    });
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_ACCOUNT_CHANGED");
    expect(cli).not.toHaveBeenCalled();
  });

  it.each([true, false])("等待计费结果时改用密钥，不能返回订阅额度或旧缓存（实时成功 %s）", async success => {
    await writeAuthFixture(tempRoot, "oidc");
    mockBillingResponse({ config: { creditUsagePercent: 10 } });
    await getGrokUsageSnapshotAsync(native);
    fetchMock.mockImplementationOnce(async () => {
      await fs.promises.writeFile(path.join(tempRoot, "config.toml"), 'api_key = "fixture"');
      if (!success) throw new Error("offline");
      return new Response(JSON.stringify({ creditUsagePercent: 25 }));
    });
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
  });

  it.each([
    ["home", "ACCOUNT_CHANGED"], ["file", "ACCOUNT_CHANGED"], ["scope", "ACCOUNT_CHANGED"],
    ["team", "TEAM_UNSUPPORTED"], ["key", "API_KEY_UNSUPPORTED"], ["mixed", "AUTH_UNKNOWN"],
    ["runtime", "ACCOUNT_CHANGED"], ["root-key", "API_KEY_UNSUPPORTED"], ["GROK_API_KEY", "API_KEY_UNSUPPORTED"],
  ].flatMap(([change, reason]) => [true, false].map(success => ({ change, reason, success }))))(
    "同一用户和令牌的 $change 变化时丢弃原额度（实时成功 $success）", async ({ change, reason, success }) => {
      await writeAuthFixture(tempRoot, "oidc");
      mockBillingResponse({ creditUsagePercent: 10 });
      await getGrokUsageSnapshotAsync(native);
      const auth = path.join(tempRoot, "auth.json");
      const other = path.join(tempRoot, "other");
      let current = true;
      fetchMock.mockImplementationOnce(async () => {
        if (change === "runtime") current = false;
        else if (change === "GROK_API_KEY") vi.stubEnv(change, "fixture");
        else if (change === "home" || change === "file") {
          await writeAuthFixture(other, "oidc");
          if (change === "home") vi.stubEnv("GROK_HOME", other);
          vi.stubEnv("GROK_AUTH_PATH", change === "home" ? auth : path.join(other, "auth.json"));
        } else if (change === "team") await writeAuthFixture(tempRoot, "oidc", { team_id: success ? 123 : "test-team" });
        else {
          const original = JSON.parse(await fs.promises.readFile(auth, "utf8"));
          const next = change === "scope" ? {} : original;
          if (change === "key") next["xai::api_key"] = { key: "fixture" };
          else if (change === "root-key") next.api_key = "fixture";
          else next["https://auth.x.ai::other"] = original["https://auth.x.ai::test-client"];
          await fs.promises.writeFile(auth, JSON.stringify(next));
        }
        if (success) return new Response(JSON.stringify({ creditUsagePercent: 20 }));
        throw new Error("offline");
      });
      await expect(getGrokUsageSnapshotAsync(native, undefined, async () => current)).rejects.toThrow("GROK_USAGE_" + reason);
    });

  it("两个窗口合并查询时，后返回的窗口也核对最新授权", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    const auth = path.join(tempRoot, "auth.json");
    const bytes = await fs.promises.readFile(auth);
    let reads = 0;
    vi.spyOn(authFiles, "readOptionalAuthFile").mockImplementation(async file => {
      if (file !== auth) return null;
      // 两次发起、帮助探测及首个窗口复核后，授权切换成密钥。
      return ++reads <= 4 ? bytes : Buffer.from('{"xai::api_key":{"key":"fixture"}}');
    });
    mockBillingResponse({ creditUsagePercent: 15 });
    const first = getGrokUsageSnapshotAsync(native);
    const second = getGrokUsageSnapshotAsync(native);
    await expect(first).resolves.toMatchObject({ quota: { usedPercent: 15 } });
    await expect(second).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("旧请求迟到的权限错误不会清除新账号的有效缓存", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    mockBillingResponse({ creditUsagePercent: 23 });
    fetchMock.mockImplementationOnce(async () => {
      await writeAuthFixture(tempRoot, "oidc", { user_id: "next", key: "next-token" });
      await getGrokUsageSnapshotAsync(native);
      return new Response("", { status: 403 });
    });
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_FORBIDDEN");
    fetchMock.mockRejectedValue(new Error("offline"));
    expect(await getGrokUsageSnapshotAsync(native)).toMatchObject({ source: "billing-cache", quota: { usedPercent: 23 } });
  });

  it("复核环境期间缓存被另一个窗口清除时，不返回已失效的旧额度", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    mockBillingResponse({ creditUsagePercent: 22 });
    await getGrokUsageSnapshotAsync(native);
    let checkingCache = false;
    fetchMock.mockImplementationOnce(async () => {
      checkingCache = true;
      throw new Error("offline");
    });
    await expect(getGrokUsageSnapshotAsync(native, undefined, async () => {
      if (checkingCache) {
        vi.stubEnv("CURSOR_API_KEY", "fixture");
        await getGrokUsageSnapshotAsync(native).catch(() => {});
        vi.stubEnv("CURSOR_API_KEY", "");
      }
      return true;
    })).rejects.toThrow("offline");
  });

  it("官方工具续期时切换发行版，不更新备份或重试计费", async () => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    let current = true;
    const onRenew = vi.fn();
    mockBillingResponse({}, 401);
    cli.mockImplementationOnce(async () => {
      await writeAuthFixture(tempRoot, "oidc", { key: "fresh" });
      current = false;
    });
    await expect(getGrokUsageSnapshotAsync(native, onRenew, async () => current)).rejects.toThrow("GROK_USAGE_ACCOUNT_CHANGED");
    expect(onRenew).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("403 无权限时不续期并清除此前确认成功的额度缓存", async () => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    mockBillingResponse({ config: { creditUsagePercent: 10 } });
    await getGrokUsageSnapshotAsync({ terminal: "pwsh" });
    mockBillingResponse({}, 403);
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_FORBIDDEN");
    expect(cli).not.toHaveBeenCalled();
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(getGrokUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("offline");
  });

  it.each([["{invalid", "RESPONSE_INVALID"], ["{}", "NOT_AVAILABLE"]])("旧版计费响应不可用时不触发续期 %s", async (body, error) => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    fetchMock.mockResolvedValueOnce(new Response(body));
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_" + error);
    expect(cli).not.toHaveBeenCalled();
  });

  it("通过官方 OAuth 接口读取新版账号额度", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    mockBillingResponse({
      config: {
        creditUsagePercent: 42.5,
        currentPeriod: {
          type: "USAGE_PERIOD_TYPE_WEEKLY",
          start: "2026-01-01T00:00:00Z",
          end: "2026-01-08T00:00:00Z",
        },
        onDemandCap: { val: 2500 },
        onDemandUsed: { val: 350 },
        prepaidBalance: { val: 1200 },
        isUnifiedBillingUser: true,
      },
      onDemandEnabled: true,
      subscriptionTier: "SuperGrok",
    });

    const snapshot = await getGrokUsageSnapshotAsync({ terminal: "pwsh" });

    expect(snapshot).toMatchObject({
      providerId: "grok",
      source: "billing-api",
      accountEmail: "user@example.test",
      subscriptionTier: "SuperGrok",
      quota: {
        usedPercent: 42.5,
        periodType: "USAGE_PERIOD_TYPE_WEEKLY",
        periodStartAt: Date.parse("2026-01-01T00:00:00Z"),
        periodEndAt: Date.parse("2026-01-08T00:00:00Z"),
        onDemandEnabled: true,
        onDemandCapCents: 2500,
        onDemandUsedCents: 350,
        prepaidBalanceCents: 1200,
        isUnifiedBillingUser: true,
      },
    });
    const request = fetchMock.mock.calls[0];
    expect(request[0]).toBe("https://cli-chat-proxy.grok.com/v1/billing?format=credits");
    expect(request[1].headers).toMatchObject({
      Authorization: "Bearer test-token",
      "X-XAI-Token-Auth": "xai-grok-cli",
      "x-userid": "test-user",
      "x-grok-client-mode": "interactive",
    });
  });

  it("兼容旧版金额字段并计算账号额度百分比", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    mockBillingResponse({
      config: {
        monthlyLimit: { val: 2000 },
        used: { val: 500 },
        billingPeriodStart: "2026-02-01T00:00:00Z",
        billingPeriodEnd: "2026-03-01T00:00:00Z",
      },
    });

    const snapshot = await getGrokUsageSnapshotAsync({ terminal: "windows" });

    expect(snapshot.quota).toMatchObject({
      usedPercent: 25,
      includedUsedCents: 500,
      includedLimitCents: 2000,
      periodStartAt: Date.parse("2026-02-01T00:00:00Z"),
      periodEndAt: Date.parse("2026-03-01T00:00:00Z"),
    });
  });

  it("WSL 模式读取指定发行版自己的认证路径与代理设置", async () => {
    const wslHome = path.join(tempRoot, "wsl-home");
    await writeAuthFixture(wslHome, "oidc");
    wslMocks.execInWslAsync.mockResolvedValue(`HOME_PATH=${wslHome}\nAUTH_PATH=${path.join(wslHome, "auth.json")}\nPROXY=https://proxy.example.test/v1`);
    mockBillingResponse({ config: { creditUsagePercent: 10 } });

    const snapshot = await getGrokUsageSnapshotAsync({ terminal: "wsl", distro: "TestDistro" });

    expect(snapshot.quota.usedPercent).toBe(10);
    expect(wslMocks.execInWslAsync).toHaveBeenCalledWith("TestDistro", expect.stringContaining('wslpath -w "${GROK_AUTH_PATH:-$home/auth.json}"'), { timeoutMs: 5000 });
    expect(fetchMock.mock.calls[0][0]).toBe("https://proxy.example.test/v1/billing?format=credits");
  });

  it("未指定发行版时让 WSL 使用系统默认发行版，不能借用 Windows 凭据", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    wslMocks.execInWslAsync.mockResolvedValue("PROXY=\nAPI_KEY=\n");
    await expect(getGrokUsageSnapshotAsync({ terminal: "wsl" })).rejects.toThrow("GROK_USAGE_AUTH_REQUIRED");
    expect(wslMocks.execInWslAsync.mock.calls[0][0]).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("API Key 登录明确返回账号额度不受支持", async () => {
    await writeAuthFixture(tempRoot, "api_key");

    await expect(getGrokUsageSnapshotAsync({ terminal: "cmd" }))
      .rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("只认生效模型的内联 Key，有 Key 时跳过已保存账号的用量查询", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    const config = path.join(tempRoot, "config.toml");
    const model = '[model."relay/grok-4.5"]\napi_key = "fixture-relay-key"\n';
    await fs.promises.writeFile(config, `[models]\ndefault = "relay/grok-4.5"\n${model}`, "utf8");
    await expect(getGrokUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(fetchMock).not.toHaveBeenCalled();

    await fs.promises.writeFile(config, `[models]\ndefault = "official"\n${model}`, "utf8");
    vi.stubEnv("XAI_API_KEY", "fixture-fallback-key");
    mockBillingResponse({ config: { creditUsagePercent: 12 } });
    expect((await getGrokUsageSnapshotAsync({ terminal: "pwsh" })).quota.usedPercent).toBe(12);
  });

  it("Windows 按终端环境识别当前模型引用的密钥变量，兼容变量名大小写", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    windowsMocks.refreshWindowsEnvironment.mockResolvedValue({ grok_home: tempRoot, relay_key: "fixture-key" });
    await writeAuthFixture(tempRoot, "oidc");
    await fs.promises.writeFile(path.join(tempRoot, "config.toml"), '[models]\ndefault = "relay"\n[model.relay]\nenv_key = "RELAY_KEY"\n', "utf8");
    await expect(getGrokUsageSnapshotAsync({ terminal: "cmd" })).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("WSL 只在指定发行版检查模型引用的变量是否有值", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    await fs.promises.writeFile(path.join(tempRoot, "config.toml"), '[models]\ndefault = "relay"\n[model.relay]\nenv_key = "RELAY_KEY"\n', "utf8");
    wslMocks.execInWslAsync.mockResolvedValueOnce(`HOME_PATH=${tempRoot}\nAUTH_PATH=${path.join(tempRoot, "auth.json")}`).mockResolvedValueOnce("RELAY_KEY");
    await expect(getGrokUsageSnapshotAsync({ terminal: "wsl", distro: "TestDistro" })).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(wslMocks.execInWslAsync).toHaveBeenLastCalledWith("TestDistro", buildWslLoginProbe(wslEnvProbe("RELAY_KEY")), { timeoutMs: 5000 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("团队 OAuth 登录遵循官方规则隐藏消费者额度", async () => {
    await writeAuthFixture(tempRoot, "oidc", { team_id: "test-team" });

    await expect(getGrokUsageSnapshotAsync({ terminal: "pwsh" }))
      .rejects.toThrow("GROK_USAGE_TEAM_UNSUPPORTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("实时请求失败时只复用相同凭据五分钟内的成功用量", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    mockBillingResponse({
      config: {
        creditUsagePercent: 67,
        currentPeriod: { type: "USAGE_PERIOD_TYPE_MONTHLY", end: "2026-04-01T00:00:00Z" },
        prepaidBalance: {},
      },
      subscriptionTier: "SuperGrok Heavy",
    });
    const fresh = await getGrokUsageSnapshotAsync({ terminal: "pwsh" });
    fetchMock.mockRejectedValue(new Error("offline"));

    const snapshot = await getGrokUsageSnapshotAsync({ terminal: "pwsh" });

    expect(snapshot).toMatchObject({
      source: "billing-cache",
      updatedAt: fresh.updatedAt,
      subscriptionTier: "SuperGrok Heavy",
      quota: {
        usedPercent: 67,
        periodType: "USAGE_PERIOD_TYPE_MONTHLY",
        prepaidBalanceCents: 0,
      },
    });
    vi.spyOn(Date, "now").mockReturnValue(fresh.updatedAt + 6 * 60_000);
    await expect(getGrokUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("offline");
  });

  it("不能将没有账号归属的官方历史日志认作当前账号额度", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    await writeBillingLogFixture(tempRoot, { config: { creditUsagePercent: 67 } });
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(getGrokUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("offline");
  });

  it("切换账号后网络失败不能回退到之前账号的用量", async () => {
    await writeAuthFixture(tempRoot, "oidc");
    mockBillingResponse({ config: { creditUsagePercent: 10 } });
    await getGrokUsageSnapshotAsync({ terminal: "pwsh" });
    await writeAuthFixture(tempRoot, "oidc", { user_id: "other-user", key: "other-token" });
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(getGrokUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("offline");
  });

  it.each(["{invalid", "[]", '{"cursor::session":{}}', '{"unknown::login":{"key":"fixture"}}'])("损坏或未知登录不能视作已退出 %s", async raw => {
    await fs.promises.writeFile(path.join(tempRoot, "auth.json"), raw, "utf8");
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_AUTH_UNKNOWN");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cli).not.toHaveBeenCalled();
  });

  it.each([false, true])("新版登录只取官方工具的服务额度，不使用旧令牌或绑定邮箱（保留旧版登录 %s）", async legacy => {
    await writeServiceFixture(legacy);
    const resetsAt = "2026-06-01T12:00:00Z";
    cli.mockResolvedValue(JSON.stringify({ status: "ok", plan: "Test", usedPercent: 25, period: "weekly", resetsAt, email: "other@example.test" }));
    expect(await getGrokUsageSnapshotAsync(native)).toMatchObject({
      source: "grok-cli", accountEmail: null, subscriptionTier: "Test",
      quota: { usedPercent: 25, periodType: "WEEKLY", periodEndAt: Date.parse(resetsAt) },
    });
    expect(cli.mock.calls).toEqual([[native, "usage", tempRoot, path.join(tempRoot, "auth.json"), expect.any(Function)]]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([null, "{invalid", '{"status":"error","usedPercent":0}', '{"status":"ok","usedPercent":"1"}', '{"status":"ok","usedPercent":-1}'])(
    "新版命令不支持或结果不可信时不回退旧账号 %s", async output => {
      await writeServiceFixture(true);
      cli.mockResolvedValue(output);
      await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_CLI_UNAVAILABLE");
      expect(fetchMock).not.toHaveBeenCalled();
    });

  it.each(["file", "XAI_API_KEY", "GROK_API_KEY", "CURSOR_API_KEY"])("新版服务与密钥共存时保留密钥路径，不启动官方命令 %s", async source => {
    await writeServiceFixture();
    cli.mockResolvedValue('{"status":"ok","usedPercent":17}');
    if (source === "file") {
      const file = path.join(tempRoot, "auth.json");
      const data = JSON.parse(await fs.promises.readFile(file, "utf8"));
      await fs.promises.writeFile(file, JSON.stringify({ ...data, "xai::api_key": { key: "fixture" } }));
    } else vi.stubEnv(source, "fixture");
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(cli).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["CURSOR", "GROK"])("WSL 已配 %s 密钥时不会使用残留的个人登录", async source => {
    await writeAuthFixture(tempRoot, "oidc");
    wslMocks.execInWslAsync.mockResolvedValue(["HOME_PATH=" + tempRoot, "AUTH_PATH=" + path.join(tempRoot, "auth.json"), source + "_KEY=yes"].join("\n"));
    await expect(getGrokUsageSnapshotAsync({ terminal: "wsl" })).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(wslMocks.execInWslAsync.mock.calls[0][1]).toContain(source + "_API_KEY");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cli).not.toHaveBeenCalled();
  });

  it.each(["已有密钥", "计费被拒", "正在续期"])("旧版个人登录在%s时发现 GROK_API_KEY，不重试计费或同步登录", async phase => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    const onRenew = vi.fn();
    if (phase === "已有密钥") vi.stubEnv("GROK_API_KEY", "fixture");
    fetchMock.mockImplementationOnce(async () => {
      if (phase === "计费被拒") vi.stubEnv("GROK_API_KEY", "fixture");
      return new Response(null, { status: 401 });
    });
    cli.mockImplementationOnce(async () => {
      await writeAuthFixture(tempRoot, "oidc", { key: "rotated" });
      vi.stubEnv("GROK_API_KEY", "fixture");
    });
    await expect(getGrokUsageSnapshotAsync(native, onRenew)).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(fetchMock).toHaveBeenCalledTimes(phase === "已有密钥" ? 0 : 1);
    expect(cli).toHaveBeenCalledTimes(phase === "正在续期" ? 1 : 0);
    expect(onRenew).not.toHaveBeenCalled();
  });

  it.each([true, false])("服务命令期间新增 GROK_API_KEY，阻止启动或舍弃额度（启动前 %s）", async before => {
    await writeServiceFixture();
    const usage = vi.fn(() => '{"status":"ok","usedPercent":17}');
    cli.mockImplementationOnce(async (_env, _action, _home, _file, checkCurrent) => {
      if (before) vi.stubEnv("GROK_API_KEY", "fixture");
      await checkCurrent();
      const result = usage();
      vi.stubEnv("GROK_API_KEY", "fixture");
      return result;
    });
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_API_KEY_UNSUPPORTED");
    expect(usage).toHaveBeenCalledTimes(before ? 0 : 1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("新版命令返回前登录已变化，丢弃本次服务读数", async () => {
    await writeServiceFixture();
    cli.mockImplementationOnce(async () => {
      await writeAuthFixture(tempRoot, "oidc");
      return '{"status":"ok","usedPercent":20}';
    });
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_ACCOUNT_CHANGED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['api_key = "fixture"\nauth_provider_command = "fixture-tool"', "API_KEY_UNSUPPORTED"],
    ['auth_provider_command = "fixture-tool"', "AUTH_UNKNOWN"],
    ['[auth.oidc]\nissuer = "https://example.test"', "AUTH_UNKNOWN"],
  ])("密钥或外部登录存在时不动本地登录 %s", async (config, error) => {
    await writeServiceFixture(true);
    await fs.promises.writeFile(path.join(tempRoot, "config.toml"), config, "utf8");
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_" + error);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cli).not.toHaveBeenCalled();
  });

  it("外部认证环境不能借用本地旧账号", async () => {
    await writeAuthFixture(tempRoot, "oidc", { refresh_token: "fixture-refresh" });
    windowsMocks.refreshWindowsEnvironment.mockResolvedValue({ GROK_HOME: tempRoot, CURSOR_AUTH_TOKEN: "fixture" });
    await expect(getGrokUsageSnapshotAsync(native)).rejects.toThrow("GROK_USAGE_AUTH_UNKNOWN");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cli).not.toHaveBeenCalled();
  });
});

describe("__grokUsageTest", () => {
  it("兼容接口返回的蛇形套餐字段，异常金额不能变成零", () => {
    const snapshot = __grokUsageTest.parseBillingSnapshot({
      subscription_tier: "SuperGrok", on_demand_enabled: false,
      config: { creditUsagePercent: 10, used: { val: "invalid" }, prepaidBalance: {} },
    }, "billing-api", 1, null);
    expect(snapshot).toMatchObject({ subscriptionTier: "SuperGrok", quota: { onDemandEnabled: false, includedUsedCents: null, prepaidBalanceCents: 0 } });
  });

  it("新版百分比优先于旧版金额推导结果", () => {
    const snapshot = __grokUsageTest.parseBillingSnapshot({
      config: {
        creditUsagePercent: 12,
        used: { val: 900 },
        monthlyLimit: { val: 1000 },
      },
    }, "billing-api", 1, null);

    expect(snapshot?.quota.usedPercent).toBe(12);
  });
});
