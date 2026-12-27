import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getClaudeUsageSnapshotAsync } from "./usage";

const runtime = vi.hoisted(() => ({ wsl: vi.fn(), env: vi.fn(), exec: vi.fn() }));
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(), execFile: runtime.exec }));
vi.mock("../wsl", () => ({ execInWslAsync: runtime.wsl, winToWslAsync: async () => "/tmp/usage.sh" }));
vi.mock("../windowsPathEnvironment", () => ({ refreshWindowsEnvironment: runtime.env }));

let tempRoot: string;
let fetchMock: ReturnType<typeof vi.fn>;

/** 写入带可选 BOM 的去标识化 Claude 凭据或缓存。 */
async function writeFixture(relativePath: string, value: unknown): Promise<void> {
  const target = path.join(tempRoot, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "\uFEFF" + JSON.stringify(value), "utf8");
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-claude-usage-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", tempRoot);
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
  runtime.wsl.mockReset();
  runtime.env.mockReset().mockImplementation(async () => process.env);
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await getClaudeUsageSnapshotAsync({ terminal: "windows" }).catch(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await fs.rm(tempRoot, { recursive: true, force: true });
});

describe("Claude 用量", () => {
  it.each([
    ["", "请先在当前运行环境登录"],
    [JSON.stringify({ claudeAiOauth: { accessToken: "fixture", expiresAt: 1 } }), "登录凭据已过期"],
    ["token=fixture", "HTTP 429"],
  ])("WSL 缺少 tmux 仍报告原始原因 %s", async (credential, error) => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    runtime.wsl.mockResolvedValue(credential);
    fetchMock.mockResolvedValue(new Response("{}", { status: 429 }));
    runtime.exec.mockImplementationOnce((_file, _args, _options, done) =>
      done(new Error("exit 1"), JSON.stringify({ ok: false, error: "tmux_not_found", hint: "install tmux" }), ""));
    await expect(getClaudeUsageSnapshotAsync({ terminal: "wsl", distro: "Fixture" })).rejects.toThrow(error);
  });

  it("WSL 仍可通过 tmux 获取用量，保留初始化错误", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    runtime.wsl.mockResolvedValue("");
    runtime.exec.mockImplementationOnce((_file, _args, _options, done) => done(null, '{"ok":true,"session_5h":{"pct_left":58}}', ""))
      .mockImplementationOnce((_file, _args, _options, done) => done(null, '{"ok":false,"error":"manual_setup_required"}', ""));
    const env = { terminal: "wsl", distro: "Fixture" } as const;
    await expect(getClaudeUsageSnapshotAsync(env)).resolves.toMatchObject({ source: "tmux-capture", windows: { fiveHour: { remainingPercent: 58 } } });
    await expect(getClaudeUsageSnapshotAsync(env)).rejects.toThrow("manual_setup_required");
  });

  it("刷新登录期间切换账号，拒绝把旧邮箱和额度当成当前读数", async () => {
    runtime.env.mockResolvedValueOnce({ CLAUDE_CODE_OAUTH_TOKEN: "first-token" })
      .mockResolvedValueOnce({ CLAUDE_CODE_OAUTH_TOKEN: "second-token" });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ five_hour: { utilization: 25 } })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ account: { email: "first@example.test" } })));
    await expect(getClaudeUsageSnapshotAsync({ terminal: "pwsh" }, undefined, true)).rejects.toThrow("登录已变化");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer first-token");
  });

  it("WSL 查询和复核均使用指定发行版，不读取本机登录", async () => {
    runtime.env.mockClear();
    runtime.wsl.mockResolvedValueOnce("token=sample-token").mockResolvedValueOnce("");
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ five_hour: { utilization: 25 } })));
    await expect(getClaudeUsageSnapshotAsync({ terminal: "wsl", distro: "TestLinux" })).rejects.toThrow("登录已变化");
    expect(runtime.wsl.mock.calls.map(args => args[0])).toEqual(["TestLinux", "TestLinux"]);
    expect(runtime.env).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer sample-token");
  });

  it("损坏的凭据文本不能作为访问令牌发送", async () => {
    await fs.writeFile(path.join(tempRoot, ".credentials.json"), "unrecognized content");
    await expect(getClaudeUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("用量信息不可用");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("账号页用同一令牌核实邮箱，身份接口失败时仍保留额度", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "demo-token");
    const usage = JSON.stringify({ five_hour: { utilization: 18 } });
    fetchMock.mockResolvedValueOnce(new Response(usage))
      .mockResolvedValueOnce(new Response(JSON.stringify({ account: { email: "user@example.test", has_claude_pro: true } })))
      .mockResolvedValueOnce(new Response(usage)).mockResolvedValueOnce(new Response("{}", { status: 403 }));
    const first = await getClaudeUsageSnapshotAsync({ terminal: "pwsh" }, undefined, true);
    expect(first).toMatchObject({ accountEmail: "user@example.test", planName: "Pro" });
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.anthropic.com/api/oauth/profile");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ redirect: "error", headers: { Authorization: fetchMock.mock.calls[0][1].headers.Authorization } });
    const second = await getClaudeUsageSnapshotAsync({ terminal: "pwsh" }, undefined, true);
    expect(second.accountEmail).toBeUndefined();
    expect(second.windows.fiveHour.remainingPercent).toBe(82);
  });
  it("Windows 使用官方接口，分别保留五小时与周窗口的重置时间", async () => {
    await writeFixture(".credentials.json", { claudeAiOauth: { accessToken: "test-token", expiresAt: Date.now() + 60_000 } });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({
      five_hour: { utilization: 20, resets_at: "2026-02-01T10:00:00Z" },
      seven_day: { utilization: 30, resets_at: "2026-02-05T10:00:00Z" },
      seven_day_opus: null,
    })));
    const result = await getClaudeUsageSnapshotAsync({ terminal: "pwsh" });
    expect(result.source).toBe("oauth-api");
    expect(result.windows.fiveHour).toMatchObject({ usedPercent: 20, remainingPercent: 80, resetAt: Date.parse("2026-02-01T10:00:00Z") });
    expect(result.windows.sevenDay.resetAt).toBe(Date.parse("2026-02-05T10:00:00Z"));
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.anthropic.com/api/oauth/usage");
    expect(fetchMock.mock.calls[0][1].headers["anthropic-beta"]).toBe("oauth-2025-04-20");
  });

  it("缺失或 null 的百分比保持未知，不显示零消耗", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "test-token");
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ five_hour: null, seven_day: { utilization: 0 } })));
    const result = await getClaudeUsageSnapshotAsync({ terminal: "cmd" });
    expect(result.windows.fiveHour.usedPercent).toBeNull();
    expect(result.windows.sevenDay.usedPercent).toBe(0);
  });

  it("不能把没有账号归属的 ccline 缓存认作当前账号用量", async () => {
    await writeFixture("ccline/.api_usage_cache.json", { five_hour_utilization: 15, cached_at: new Date().toISOString() });
    await expect(getClaudeUsageSnapshotAsync({ terminal: "windows" })).rejects.toThrow("用量信息不可用");
  });

  it("网络瞬断只复用同一凭据五分钟内的成功用量", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "test-token");
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ five_hour: { utilization: 15 } })));
    const fresh = await getClaudeUsageSnapshotAsync({ terminal: "windows" });
    fetchMock.mockRejectedValue(new Error("offline"));
    const cached = await getClaudeUsageSnapshotAsync({ terminal: "windows" });
    expect(cached).toMatchObject({ source: "oauth-api-cache", cachedAt: fresh.collectedAt, windows: { fiveHour: { usedPercent: 15 }, sevenDay: { usedPercent: null } } });
    vi.spyOn(Date, "now").mockReturnValue(fresh.collectedAt + 6 * 60_000);
    await expect(getClaudeUsageSnapshotAsync({ terminal: "windows" })).rejects.toThrow("offline");
  });

  it.each([200, 401])("旧请求晚到（HTTP %i）不能覆盖或清除新用量缓存", async status => {
    const env = { terminal: "pwsh" } as const;
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "test-token");
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    fetchMock.mockImplementationOnce(async () => {
      clock.mockReturnValue(2000);
      await getClaudeUsageSnapshotAsync(env);
      clock.mockReturnValue(3000);
      return new Response(JSON.stringify({ five_hour: { utilization: 10 } }), { status });
    }).mockResolvedValueOnce(new Response(JSON.stringify({ five_hour: { utilization: 80 } })))
      .mockRejectedValue(new Error("offline"));
    const older = getClaudeUsageSnapshotAsync(env);
    if (status === 401) await expect(older).rejects.toThrow("HTTP 401");
    else expect((await older).collectedAt).toBe(1000);
    expect(await getClaudeUsageSnapshotAsync(env)).toMatchObject({
      source: "oauth-api-cache", cachedAt: 2000, windows: { fiveHour: { usedPercent: 80 } },
    });
  });

  it("切换凭据或登录失效不能复用旧账号的成功用量", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "first-token");
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ five_hour: { utilization: 15 } })));
    await getClaudeUsageSnapshotAsync({ terminal: "windows" });
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 401 }));
    await expect(getClaudeUsageSnapshotAsync({ terminal: "windows" })).rejects.toThrow("HTTP 401");
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(getClaudeUsageSnapshotAsync({ terminal: "windows" })).rejects.toThrow("offline");
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "second-token");
    await expect(getClaudeUsageSnapshotAsync({ terminal: "windows" })).rejects.toThrow("offline");
  });

  it("已过期凭据不能被未绑定的磁盘缓存掩盖", async () => {
    await writeFixture(".credentials.json", { claudeAiOauth: { accessToken: "expired-token", expiresAt: Date.now() - 1 } });
    await writeFixture("ccline/.api_usage_cache.json", { five_hour_utilization: 15, cached_at: new Date().toISOString() });
    await expect(getClaudeUsageSnapshotAsync({ terminal: "windows" })).rejects.toThrow("登录凭据已过期");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("接口错误或无有效额度不能返回成功", async () => {
    vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "test-token");
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 401 }));
    await expect(getClaudeUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("HTTP 401");
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ five_hour: { utilization: null }, seven_day: null })));
    await expect(getClaudeUsageSnapshotAsync({ terminal: "pwsh" })).rejects.toThrow("未返回有效额度");
  });
});
