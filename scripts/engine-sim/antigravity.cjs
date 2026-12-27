// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// Antigravity：应用启动真实 agy，从它的本机服务读取额度。
const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const pty = require("node-pty");
const c = require("./common.cjs");

const { check } = c;
// 程序副本换了名字，用户正在运行的 CodexFlow 不会把它当成真实 agy。
const EXE = "sim-agy.exe", program = path.join(c.root, EXE);
const home = path.join(os.homedir(), ".gemini/antigravity-cli"), login = path.join(home, "antigravity-oauth-token");
fs.mkdirSync(home, { recursive: true });
process.env.ANTIGRAVITY_CLI_PATH = program;

let terminal = null, starts = 0, screen = "", expire = null;
const pid = () => terminal?.pid || 0, sleep = ms => new Promise(resolve => delay(resolve, ms));
/** 判断进程是否还在。 */
const alive = id => { try { process.kill(id, 0); return true; } catch { return false; } };

const spawnPty = pty.spawn;
pty.spawn = (...args) => {
  starts++;
  terminal = spawnPty(...args);
  terminal.onData(data => { screen += data; });
  return terminal;
};
// 应用会扫描整台电脑的 agy，这里只返回本场景启动的进程，不接触用户真实的 agy。
const execFile = childProcess.execFile;
childProcess.execFile = (file, args, options, callback) => {
  if (/powershell/i.test(file) && args.at(-1).includes("Win32_Process")) {
    const query = `Get-CimInstance Win32_Process -Filter "Name='${EXE}'" | Where-Object { ${pid()} -ne 0 -and ($_.ProcessId -eq ${pid()} -or $_.ParentProcessId -eq ${pid()}) }`;
    args = [...args.slice(0, -1), `${query} | Select-Object ProcessId,@{n='Name';e={'agy.exe'}},@{n='CommandLine';e={'agy'}} | ConvertTo-Json -Compress`];
  }
  return execFile(file, args, options, callback);
};
// 应用在空闲 45 秒后关闭 agy。拦下这个定时器，由场景决定何时到点。
const delay = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
  if (ms !== 45_000) return delay(callback, ms, ...args);
  expire = () => {
    const now = Date.now;
    Date.now = () => now() + ms;
    try { callback(); } finally { Date.now = now; }
  };
  return undefined;
};

/** 触发空闲关闭，并等待真实进程退出。 */
async function closeIdle() {
  const id = pid();
  if (!expire) throw new Error("没有拦到空闲关闭的定时器，请核对应用里的等待时间");
  expire();
  for (let i = 0; i < 60 && alive(id); i++) await sleep(100);
  return !alive(id);
}

const query = (settingsView = true) =>
  c.readSubscriptionUsage("antigravity", c.env, settingsView, () => true, () => c.getAntigravityUsageSnapshotAsync(settingsView));
/** 查询失败时带上终端画面，便于看出 agy 停在哪一步。 */
const tryQuery = settingsView => query(settingsView).catch(error => ({ error: error.message, screen: screen.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, " ").replace(/\s+/g, " ").slice(-300) }));
const history = c.usageHistory("antigravity", c.env);
const users = new Map(), left = { a: 0.8, b: 0.25 };
let quotaOk = true, renewals = 0;
/** 登记一个访问令牌。 */
function issue(user) {
  const token = `ya29.${user}.${users.size}`;
  users.set(token, user);
  return token;
}
/** 写入登录，并跳过欢迎页和目录信任确认。过期的令牌不登记，后端会拒绝它。 */
function put(user, ttl = 3_600_000) {
  fs.mkdirSync(path.join(home, "cache"), { recursive: true });
  fs.writeFileSync(path.join(home, "cache/onboarding.json"), JSON.stringify({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: true, onboardingComplete: true }));
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ trustedWorkspaces: [os.homedir()], enableTelemetry: false }));
  fs.writeFileSync(login, JSON.stringify({ token: { access_token: ttl > 0 ? issue(user) : "ya29.expired", token_type: "Bearer", refresh_token: "1//" + user, expiry: new Date(Date.now() + ttl).toISOString() }, auth_method: "consumer" }));
}

c.setBackend((host, request) => {
  if (host === "play.googleapis.com") return request.path === "/log" ? { json: {} } : null;
  if (host === "oauth2.googleapis.com" && request.path === "/token") {
    const form = new URLSearchParams(request.body), user = form.get("refresh_token")?.slice(3) ?? (form.get("code") && "a");
    renewals += form.has("refresh_token");
    return { json: user ? { access_token: issue(user), expires_in: 3599, token_type: "Bearer", refresh_token: "1//" + user, scope: "https://www.googleapis.com/auth/cloud-platform" } : {} };
  }
  if (!["www.googleapis.com", "businessaicode.googleapis.com", "daily-cloudcode-pa.googleapis.com"].includes(host)) return null;
  const user = users.get(request.token), isA = user === "a", { resetTime } = c;
  if (!user) return { status: 401, json: { error: { code: 401, message: "Invalid credentials", status: "UNAUTHENTICATED" } } };
  if (host === "www.googleapis.com") return request.path !== "/oauth2/v2/userinfo" ? null : { json: { id: "1" + user, sub: "1" + user, email: user + "@example.test", verified_email: true, email_verified: true, name: "Sim " + user } };
  if (request.path.endsWith(":loadCodeAssist")) return { json: {
    currentTier: { id: "standard-tier", name: "Sim" }, allowedTiers: [{ id: "standard-tier", name: "Sim", isDefault: true }], cloudaicompanionProject: "proj-" + user,
    paidTier: isA ? { id: "g1-pro-tier", name: "Google AI Pro" } : { id: "g1-ultra-tier", name: "Google AI Ultra" },
  } };
  if (/uotaSummary$/.test(request.path)) return quotaOk
    ? { json: { groups: [{ displayName: "Gemini Models", buckets: [{ bucketId: "gemini-5h", displayName: "5h", window: "5h", remainingFraction: left[user], resetTime }] }] } }
    : { status: 503 };
  if (request.path.endsWith(":fetchAvailableModels")) return { json: {
    models: { "gemini-3-pro": { displayName: "Gemini Pro", model: "MODEL_PLACEHOLDER_M1", recommended: true, quotaInfo: { remainingFraction: left[user], resetTime }, maxTokens: 1_000_000, modelProvider: "MODEL_PROVIDER_GOOGLE", apiProvider: "API_PROVIDER_GOOGLE_GEMINI" } },
    defaultAgentModelId: "gemini-3-pro", agentModelSorts: [{ displayName: "Recommended", groups: [{ modelIds: ["gemini-3-pro"] }] }],
  } };
  // 与账号和额度无关的已知接口，空内容即可。
  return /[:/](fetchUserInfo|fetchAdminControls|listExperiments|cascadeNuxes|fetchLicenses)$/.test(request.path) ? { json: {} } : null;
});

const scenarios = {
  async live() {
    put("a");
    let result = await tryQuery();
    check("应用启动真实 agy 后读到 A 的邮箱和额度", result.snapshot?.accountEmail === "a@example.test" && Math.round(result.snapshot.windows[0].usedPercent) === 20, result);
    result = await tryQuery(false);
    check("顶栏读到真实 agy 的分组额度", result.snapshot?.rawSource === "quota-summary" && Math.round(result.snapshot.windows[0].usedPercent) === 20, result);
    check("两次查询只启动一次", starts === 1, starts);
    check("空闲后真实 agy 已退出", await closeIdle());
    put("b");
    result = await tryQuery();
    check("换登录后显示 B，A 的历史保留", result.snapshot?.accountEmail === "b@example.test" && Math.round(result.snapshot.windows[0].usedPercent) === 75 && history.list().length === 2, result);
  },
  async expired() {
    put("a", -60_000);
    const result = await tryQuery();
    check("登录过期：真实 agy 续期后，用新令牌读到 A 的额度", renewals > 0 && result.snapshot?.accountEmail === "a@example.test" && Math.round(result.snapshot.windows[0].usedPercent) === 20, { renewals, result });
  },
  /** 新用户只在终端跑过官方登录，从未打开过 agy 界面。 */
  async fresh() {
    let output = "", step = 0, code = null;
    const official = spawnPty(program, ["login", "--no-browser"], { cols: 200, rows: 40, cwd: os.homedir(), env: process.env });
    official.onExit(event => { code = event.exitCode; });
    official.onData(data => {
      output += data;
      if (step === 0 && /accounts\.google\.com/.test(output) && /code/i.test(output)) { step = 1; delay(() => official.write("4/sim-code\r"), 800); }
      if (step === 1 && /plan number/i.test(output)) { step = 2; delay(() => official.write("1\r"), 500); }
    });
    for (let i = 0; i < 200 && code === null; i++) await sleep(100);
    if (code === null) official.kill();
    check("真实 agy login 在模拟后端完成登录，且登录存在临时目录", code === 0 && fs.readdirSync(home).some(name => name.startsWith("antigravity-oauth-token")), { code: code ?? "超时", output: output.slice(-600) });
    const result = await tryQuery();
    check("首次登录后（未走过欢迎页）应用能读到额度", result.snapshot?.accountEmail === "a@example.test", result);
  },
  async outage() {
    put("a");
    await query();
    quotaOk = false;
    const result = await tryQuery(false);
    check("额度接口故障：不显示错误的额度", !!result.error || !result.snapshot?.windows?.length || Math.round(result.snapshot.windows[0].usedPercent) === 20, result);
    check("额度接口故障：历史仍是一条", history.list().length === 1, history.list());
  },
};

c.main(scenarios, () => { if (pid() && alive(pid())) process.kill(pid()); });
