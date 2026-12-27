// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// Claude Code：登录归官方管理，应用只读额度并保留历史。
const fs = require("node:fs");
const path = require("node:path");
const c = require("./common.cjs");

const { check, fails, env } = c;
const dir = c.engineDir("claude"), file = path.join(dir, ".credentials.json"), settings = path.join(dir, "settings.json");
let usageStatus = 200, profileStatus = 200, offline = false, during = null, current = true;
/** 与主进程 claude.usage 的调用顺序一致。 */
const query = (settingsView = true) =>
  c.readSubscriptionUsage("claude", env, settingsView, () => current, () => c.getClaudeUsageSnapshotAsync(env, undefined, settingsView));
const history = c.usageHistory("claude", env);
/** 写入官方格式的登录。 */
const put = (user, ttl = 3_600_000) => fs.writeFileSync(file, JSON.stringify({ claudeAiOauth: {
  accessToken: "sk-ant-oat01-" + user, refreshToken: "sk-ant-ort01-" + user, expiresAt: Date.now() + ttl,
  scopes: ["user:inference", "user:profile"], subscriptionType: user === "a" ? "max" : "pro",
} }));

c.setBackend((host, request) => {
  if (host !== "api.anthropic.com") return null;
  if (offline) return { offline };
  const user = request.token.replace("sk-ant-oat01-", ""), isA = user === "a";
  if (request.path === "/api/oauth/usage") {
    const status = usageStatus;
    during?.();
    during = null;
    return status !== 200 ? { status } : { json: {
      five_hour: { utilization: isA ? 12 : 55, resets_at: c.resetTime },
      seven_day: { utilization: isA ? 34 : 88, resets_at: c.resetTime }, seven_day_opus: null,
    } };
  }
  if (request.path === "/api/oauth/profile")
    return profileStatus !== 200 ? { status: profileStatus } : { json: { account: { email: user + "@example.test", has_claude_max: isA, has_claude_pro: !isA }, organization: {} } };
});

// WSL 查询失败后，应用会从当前目录找终端抓取脚本再试一次。测试发行版没有 tmux，报错仍应说明真正的原因。
fs.cpSync(path.resolve(__dirname, "../../build/bin/claude_usage_capture.sh"), path.join(c.tmp, "build/bin/claude_usage_capture.sh"));

const scenarios = {
  async main() {
    let error = await fails(query());
    check("未登录：明确提示先登录", /请先在当前运行环境登录/.test(error), error);
    put("a");
    let result = await query();
    check("账号 A 的额度、邮箱、套餐对应同一令牌", result.snapshot.accountEmail === "a@example.test" && result.snapshot.planName === "Max" && result.snapshot.windows.fiveHour.usedPercent === 12, result);
    const status = await c.cli("claude", ["auth", "status"]);
    check("真实 Claude 认同这份登录", status.code === 0 && /"loggedIn":\s*true/.test(status.out), status);

    usageStatus = 429;
    result = await query(false);
    check("被限流：同一账号回退到短时缓存", result.snapshot?.source === "oauth-api-cache" && result.snapshot.windows.fiveHour.usedPercent === 12, result);
    put("b");
    error = await fails(query());
    check("限流时换到 B：不显示 A 的缓存", /429/.test(error), error);
    usageStatus = 200;
    result = await query();
    check("换到 B 后显示 B", result.snapshot.accountEmail === "b@example.test" && result.snapshot.planName === "Pro" && result.snapshot.windows.fiveHour.usedPercent === 55, result);
    check("A 的历史额度保留，两个账号各一条", history.list().length === 2, history.list());

    const before = JSON.stringify(history.list());
    during = () => put("a");
    error = await fails(query());
    check("查询途中换号：丢弃旧响应且不写历史", /登录已变化/.test(error) && JSON.stringify(history.list()) === before, error);
    put("b");
    offline = true;
    result = await query().catch(reason => ({ error: reason.message }));
    check("断网：报错或显示 B 自己的缓存，历史账号不变", !!result.error || (result.snapshot.source === "oauth-api-cache" && result.snapshot.windows.fiveHour.usedPercent === 55 && history.list().length === 2), result);
    offline = false;
    usageStatus = 401;
    error = await fails(query());
    check("令牌被拒：报错且历史账号不变", /401/.test(error) && history.list().length === 2, error);
    usageStatus = 429;
    error = await fails(query());
    check("被拒后缓存已作废", /429/.test(error), error);
    usageStatus = 200;
    put("b", -1000);
    error = await fails(query());
    check("已过期：提示重新登录", /已过期/.test(error), error);
    fs.writeFileSync(file, '{"claudeAiOauth":');
    error = await fails(query());
    check("登录文件损坏：报错且历史账号不变", error !== "no error" && history.list().length === 2, error);

    put("n");
    profileStatus = 500;
    result = await query();
    check("邮箱查不到：显示额度但不归入任何账号", result.snapshot.windows.fiveHour.usedPercent === 55 && !result.snapshot.accountEmail && history.list().length === 2, result);
    profileStatus = 200;
    const text = c.savedText();
    check("历史已加密，且不含令牌", !text.includes("example.test") && !Buffer.from(JSON.parse(text), "base64").reverse().toString().includes("sk-ant"));

    put("a");
    current = false;
    result = await query();
    check("查询期间切换运行环境：丢弃", result.ok === false, result);
    current = true;
    const requests = c.log.length;
    fs.writeFileSync(settings, JSON.stringify({ env: { ANTHROPIC_API_KEY: "sim" } }));
    result = await query();
    check("设置里有密钥：按密钥模式，不发订阅请求", result.apiKey === true && c.log.length === requests, result);
    check("登录前检查识别密钥模式", (await c.inspectOfficialLogin("claude", env)).apiKey === true);
    fs.unlinkSync(settings);

    history.remove(history.list().find(item => item.value.accountEmail === "b@example.test").id);
    check("移除 B 的记录不影响登录", history.list().length === 1 && fs.existsSync(file), history.list());
    const logout = await c.cli("claude", ["auth", "logout"]);
    error = await fails(query());
    check("真实 claude auth logout 后不再显示额度，历史仍在", logout.code === 0 && /请先在当前运行环境登录/.test(error) && history.list().length === 1, { logout, error });
  },
  /** 终端环境里导出了密钥。 */
  async key() {
    if (c.distro) process.env.SIM_KEY = "1";
    else process.env.ANTHROPIC_API_KEY = "sim";
    put("a");
    const result = await query();
    check("环境变量里有密钥：按密钥模式，不发订阅请求", result.apiKey === true && c.log.length === 0, result);
    check("登录前检查识别密钥模式", (await c.inspectOfficialLogin("claude", env)).apiKey === true);
  },
};

c.main(scenarios);
