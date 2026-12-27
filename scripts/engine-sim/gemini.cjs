// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// Gemini：应用用官方安装包里的客户端配置在内存续期，不改登录文件。
const fs = require("node:fs");
const path = require("node:path");
const c = require("./common.cjs");

const { check, fails, env } = c;
const dir = path.join(c.engineDir("gemini"), ".gemini"), file = path.join(dir, "oauth_creds.json"), settings = path.join(dir, "settings.json");
fs.mkdirSync(dir, { recursive: true });
const live = new Map(), renewable = new Map(), agents = new Set(), renewals = [];
let serial = 0, during = null, load = null, emailOk = true, quotaStatus = 200, offline = false;
const query = () => c.readSubscriptionUsage("gemini", env, true, () => true, () => c.getGeminiQuotaSnapshotAsync(env, true));
const history = c.usageHistory("gemini", env);
/** 写入登录。access、refresh 为 false 表示服务器已不认对应令牌。 */
function put(user, { access = true, refresh = true, ttl = 3_600_000 } = {}) {
  const token = `ya29.${user}-${++serial}`, refreshToken = `1//${user}-${serial}`;
  if (access) live.set(token, user);
  if (refresh) renewable.set(refreshToken, user);
  fs.writeFileSync(file, JSON.stringify({ access_token: token, refresh_token: refreshToken, scope: "https://www.googleapis.com/auth/cloud-platform", token_type: "Bearer", expiry_date: Date.now() + ttl }));
}

c.setBackend((host, request) => {
  if (offline) return { offline };
  if (host === "oauth2.googleapis.com" && request.path === "/token") {
    const form = new URLSearchParams(request.body), user = renewable.get(form.get("refresh_token"));
    renewals.push({ via: request.via, client: form.get("client_id") });
    if (!user || !form.get("client_secret")) return { status: 400, json: { error: "invalid_grant", error_description: "Token has been expired or revoked." } };
    const token = `ya29.${user}-${++serial}`;
    live.set(token, user);
    return { json: { access_token: token, expires_in: 3599, token_type: "Bearer" } };
  }
  if (host === "oauth2.googleapis.com" && request.path.startsWith("/tokeninfo")) return { json: { aud: "sim", expires_in: 3000, scope: "https://www.googleapis.com/auth/cloud-platform" } };
  const user = live.get(request.token);
  if (host === "www.googleapis.com" && request.path.startsWith("/oauth2/v2/userinfo"))
    return user && emailOk ? { json: { email: user + "@example.test", verified_email: true } } : { status: 401 };
  if (host !== "cloudcode-pa.googleapis.com") return null;
  if (request.via === "app") agents.add(request.headers.get("user-agent"));
  if (!user) return { status: 401, json: { error: { message: "Invalid credentials" } } };
  if (request.path.endsWith(":loadCodeAssist"))
    return { json: load ?? { currentTier: { id: user === "a" ? "standard-tier" : "free-tier", name: "sim" }, cloudaicompanionProject: "proj-" + user } };
  if (request.path.endsWith(":retrieveUserQuota")) {
    during?.();
    during = null;
    if (quotaStatus !== 200) return { status: quotaStatus, json: { error: { message: "sim" } } };
    if (JSON.parse(request.body).project !== "proj-" + user) return { status: 403 };
    return { json: { buckets: [{ modelId: "gemini-pro", remainingFraction: user === "a" ? 0.8 : 0.3, resetTime: c.resetTime, tokenType: "REQUESTS" }] } };
  }
});

const scenarios = {
  async main() {
    let error = await fails(query());
    check("未登录：明确提示", /未找到 Gemini 登录凭据/.test(error), error);
    put("a");
    let result = await query();
    check("账号 A 的额度、项目、邮箱一致", result.snapshot.accountEmail === "a@example.test" && result.snapshot.projectId === "proj-a" && result.snapshot.buckets[0].remainingFraction === 0.8, result);
    check("请求标识含本机安装的真实版本", [...agents].every(agent => /^GeminiCLI\/\d+\.\d+\.\d+.*CodexFlow \(usage-query\)$/.test(agent)), [...agents]);
    put("b");
    result = await query();
    check("换到 B 后显示 B，A 的历史保留", result.snapshot.accountEmail === "b@example.test" && history.list().length === 2, result);

    put("a", { access: false, ttl: -1000 });
    let raw = fs.readFileSync(file, "utf8");
    result = await query();
    check("访问令牌过期：续期后读到 A", result.snapshot.accountEmail === "a@example.test" && renewals.length === 1 && /apps\.googleusercontent\.com$/.test(renewals[0].client), renewals);
    check("续期只在内存进行，不改官方登录文件", fs.readFileSync(file, "utf8") === raw);
    put("b", { access: false });
    result = await query();
    check("未到期却被拒：续期一次后成功", result.snapshot.accountEmail === "b@example.test" && renewals.length === 2, renewals);
    const before = JSON.stringify(history.list());
    put("a", { access: false, refresh: false, ttl: -1000 });
    raw = fs.readFileSync(file, "utf8");
    error = await fails(query());
    check("续期已吊销：报错，登录与历史不变", /刷新失败/.test(error) && fs.readFileSync(file, "utf8") === raw && JSON.stringify(history.list()) === before, error);

    put("a");
    during = () => put("b");
    error = await fails(query());
    check("查询途中换号：丢弃且不写历史", /已变化/.test(error) && JSON.stringify(history.list()) === before, error);
    put("a");
    quotaStatus = 429;
    error = await fails(query());
    check("被限流：报错且历史不变", error !== "no error" && JSON.stringify(history.list()) === before, error);
    quotaStatus = 200;
    offline = true;
    error = await fails(query());
    check("断网：报错且历史不变", error !== "no error" && JSON.stringify(history.list()) === before, error);
    offline = false;
    emailOk = false;
    result = await query();
    check("邮箱核对失败：显示额度但不归入账号", result.snapshot.buckets.length === 1 && !result.snapshot.accountEmail, result);
    emailOk = true;

    load = { currentTier: { id: "standard-tier" } };
    error = await fails(query());
    check("需要项目：给出可操作提示", /GOOGLE_CLOUD_PROJECT/.test(error), error);
    load = { ineligibleTiers: [{ reasonCode: "VALIDATION_REQUIRED", reasonMessage: "verify", validationUrl: "https://example.test" }] };
    error = await fails(query());
    check("账号需验证：保留服务端原因", /GEMINI_ACCOUNT_VALIDATION_REQUIRED/.test(error), error);
    load = null;

    const requests = c.log.length;
    fs.writeFileSync(settings, '{ // 注释\n "security": { "auth": { "selectedType": "gemini-api-key" } } }');
    result = await query();
    check("密钥模式（带注释配置）：不发订阅请求", result.apiKey === true && c.log.length === requests, result);
    fs.writeFileSync(settings, '{"security":{"auth":{"selectedType":"future-mode"}}}');
    error = await fails(query());
    check("未知登录方式：停止且不发请求", /无法确认登录配置/.test(error) && c.log.length === requests, error);
    fs.unlinkSync(settings);
    const kept = JSON.stringify(history.list());
    fs.writeFileSync(file, '{"access_token":');
    error = await fails(query());
    check("登录文件损坏：报错、不发请求且历史不变", error !== "no error" && c.log.length === requests && JSON.stringify(history.list()) === kept, error);
  },
  /** 真实 Gemini 使用同一份登录文件，核对目录、续期和首个接口是否与应用一致。 */
  async real() {
    put("a", { access: false, ttl: -1000 });
    fs.writeFileSync(settings, JSON.stringify({ security: { auth: { selectedType: "oauth-personal" } }, general: { disableAutoUpdate: true }, privacy: { usageStatisticsEnabled: false } }));
    const cli = await c.cli("gemini", ["-p", "hi"], 35_000);
    const official = renewals.find(item => item.via === "cli")?.client;
    check("真实 Gemini 用官方客户端标识续期", /apps\.googleusercontent\.com$/.test(official ?? ""), cli);
    check("真实 Gemini 走同一 loadCodeAssist 接口", c.log.some(line => line.startsWith("cli") && line.includes(":loadCodeAssist -> 200")), cli);
    fs.unlinkSync(settings);
    put("a", { access: false, ttl: -1000 });
    const result = await query();
    const app = renewals.at(-1);
    check("应用续期的客户端标识与真实 Gemini 相同", result.snapshot.accountEmail === "a@example.test" && app.via === "app" && app.client === official, renewals);
  },
};

c.main(scenarios);
