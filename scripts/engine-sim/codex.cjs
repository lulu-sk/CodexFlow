// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// Codex：应用备份登录并原子替换 auth.json，真实 Codex 负责识别账号和续期。
const fs = require("node:fs");
const path = require("node:path");
const c = require("./common.cjs");

const { check, distro } = c;
const home = c.engineDir("codex"), file = path.join(home, "auth.json"), backups = path.join(c.tmp, "userData/codex-auth-backups");
const runtimeKey = distro ? "wsl:" + distro : "native", options = distro ? { mode: "wsl", wslDistro: distro } : { mode: "native" };
const revoked = new Set();
const used = { "acc-a": 10, "acc-b": 60 };
let refreshOk = true, usageStatus = 200, offline = false, serial = 0, bridge = null, wslAuth;
const seconds = () => Math.floor(Date.now() / 1000);

/** 生成某个账号的令牌。 */
const token = (account, plan = "plus", exp = seconds() + 86_400) => c.jwt({
  email: account + "@example.test", exp, iat: seconds(), jti: String(++serial), sub: "user-" + account,
  "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_user_id: "user-" + account, user_id: "user-" + account, chatgpt_plan_type: plan },
});
/** 取出令牌所属的账号。 */
const owner = value => JSON.parse(Buffer.from(value.split(".")[1], "base64url"))["https://api.openai.com/auth"].chatgpt_account_id;
/** 生成官方格式的登录内容。 */
function login(account, { plan, exp } = {}) {
  const value = token(account, plan, exp);
  return JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: value, access_token: value, refresh_token: "refresh-" + account, account_id: account }, last_refresh: new Date().toISOString() });
}

c.setBackend((host, request) => {
  if (offline) return { offline };
  if (host === "auth.openai.com" && request.path.startsWith("/oauth/token")) {
    const account = request.body.match(/refresh-(acc-[a-z]+)/)?.[1];
    return refreshOk && account
      ? { json: { id_token: token(account), access_token: token(account), refresh_token: `refresh-${account}-rotated` } }
      : { status: 401, json: { error: { code: "refresh_token_invalidated", message: "revoked" } } };
  }
  if (host !== "chatgpt.com") return null;
  if (revoked.has(request.token)) return { status: 401, json: { error: { code: "token_revoked" } } };
  if (request.path.includes("accounts/check"))
    return { json: { accounts: ["acc-a", "acc-b"].map(id => ({ id, name: id, workspace_backend_origin: "https://chatgpt.com", account_routing_override: "NO_CONSTRAINT" })) } };
  if (request.path.includes("wham/usage")) {
    if (usageStatus !== 200) return { status: usageStatus };
    const id = owner(request.token);
    if (request.headers.get("chatgpt-account-id") !== id) return { status: 403 };
    const primary_window = { used_percent: used[id], limit_window_seconds: 18_000, reset_after_seconds: 900, reset_at: seconds() + 900 };
    return { json: { plan_type: "plus", rate_limit: { allowed: true, limit_reached: false, primary_window } } };
  }
});

/** 关闭连接，下次查询按磁盘上的新登录重连。 */
function reset() {
  bridge?.dispose();
  bridge = null;
}
const open = () => bridge ??= new c.CodexBridge(options, file, wslAuth);
const account = (refresh = false) => open().getAccountInfo(refresh);
/** 按界面的两个入口查额度：当前登录由真实 Codex 查，备份由应用查。查不到时返回空值。 */
async function quota(backupOf) {
  const [backup] = await saved(backupOf);
  const [now, other] = await Promise.all([open().getRateLimit().catch(() => null), c.getCodexAuthBackupUsageAsync(runtimeKey, backup.id)]);
  return [now?.primary?.usedPercent ?? null, other.snapshot?.primary?.usedPercent ?? null].join();
}
const put = text => { fs.writeFileSync(file, text); reset(); };
const disk = () => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
/** 读取磁盘上当前登录的账号编号。 */
const diskAccount = () => { try { return JSON.parse(disk()).tokens?.account_id ?? null; } catch { return null; } };
/** 读取某账号的全部备份及其解密内容。 */
async function saved(id) {
  const items = (await c.listCodexAuthBackupsAsync(runtimeKey)).filter(item => item.accountId === id);
  return items.map(item => {
    const raw = fs.readFileSync(path.join(backups, `auth.${item.id}.json`), "utf8");
    return { id: item.id, reason: item.reason, plain: raw.includes("access_token"), text: Buffer.from(JSON.parse(raw), "base64").reverse().toString("utf8") };
  });
}
/** 把备份内容换成访问令牌已过期的登录。 */
async function expireBackup(id) {
  const [item] = await saved(id);
  fs.writeFileSync(path.join(backups, `auth.${item.id}.json`), JSON.stringify(Buffer.from(login(id, { exp: seconds() - 60 })).reverse().toString("base64")));
}
const read = () => c.readCodexLoginForChange(file, () => account());
/** 与主进程传给登录和切换流程的依赖一致。 */
const guard = expected => ({
  runtimeKey, expected, targetAuthJsonPath: file, isCurrentRuntime: () => true, getAccountInfo: account, resetBridge: reset,
  canUseSubscription: () => c.usesProviderApiKey("codex", c.env, true, file).then(key => !key),
  preserveCurrent: (info, localOnly) => c.preserveCodexAuthBeforeSwitchAsync({ localOnly, runtimeKey, authJsonPath: file, getAccountInfo: async () => info }),
});
/** 写入登录，并走一遍登录前的自动备份。 */
async function store(text) {
  put(text);
  const result = await c.beforeCodexLoginAsync(guard((await read()).info));
  reset();
  if (!result.ok) throw new Error("备份失败 " + result.error);
}
/** 切换到某账号的最新备份。 */
async function apply(id) {
  const { info } = await read(), [backup] = await saved(id);
  return c.applyCodexAuthBackupAsync({ ...guard(info.authMode === null ? null : info), backupId: backup.id });
}

const scenarios = {
  async switch() {
    await store(login("acc-b"));
    const original = login("acc-a");
    put(original);
    const before = await quota("acc-b"), result = await apply("acc-b"), [backup] = await saved("acc-a");
    check("切换前：当前显示 A 的额度，备份显示 B 的额度", before === "10,60", before);
    check("切换成功，磁盘登录变为 B", result.ok && diskAccount() === "acc-b", result);
    check("原登录 A 已完整备份且不是明文", backup.text === original && !backup.plain);
    check("真实 Codex 识别切换后的账号", (await account()).accountId === "acc-b", await account());
    const after = await quota("acc-a");
    check("切换后：两边的额度跟着账号对调", after === "60,10", after);
  },
  async renew() {
    await store(login("acc-b"));
    await expireBackup("acc-b");
    put(login("acc-a"));
    const result = await apply("acc-b"), [backup] = await saved("acc-b");
    check("目标过期：真实 Codex 续期后切换成功", result.ok && diskAccount() === "acc-b" && disk().includes("rotated"), result);
    check("备份同步为续期后的令牌", backup.text === disk());
  },
  async revoked() {
    await store(login("acc-b"));
    await expireBackup("acc-b");
    refreshOk = false;
    const original = login("acc-a");
    put(original);
    const result = await apply("acc-b");
    check("目标已吊销：切换失败，原登录逐字节恢复", !result.ok && disk() === original, result);
  },
  async currentRevoked() {
    await store(login("acc-b"));
    await store(login("acc-a"));
    const [good] = await saved("acc-a"), bad = login("acc-a");
    revoked.add(JSON.parse(bad).tokens.access_token);
    refreshOk = false;
    put(bad);
    const result = await apply("acc-b"), all = await saved("acc-a");
    check("当前登录已失效：仍可切到 B", diskAccount() === "acc-b", result);
    check("可用备份未被失效登录覆盖", all.some(item => item.text === good.text), all.map(item => item.reason));
    check("失效登录另存为恢复备份", all.some(item => item.text === bad && item.reason === "recovery"), all.map(item => item.reason));
  },
  async empty() {
    await store(login("acc-b"));
    put("{}");
    const opened = await c.beforeCodexLoginAsync(guard(null));
    reset();
    const result = await apply("acc-b");
    check("登录内容为空：可打开登录，也可切到 B", opened.ok && result.ok && diskAccount() === "acc-b", { opened, result });
  },
  async missing() {
    await store(login("acc-b"));
    fs.unlinkSync(file);
    reset();
    const result = await apply("acc-b");
    check("登录文件缺失：可切到 B", result.ok && diskAccount() === "acc-b", result);
  },
  async broken() {
    await store(login("acc-b"));
    const damaged = '{"tokens":';
    put(damaged);
    const result = await apply("acc-b").catch(error => ({ ok: false, error: error.message }));
    check("登录文件损坏：切换成功，或停止且原文件不变", result.ok ? diskAccount() === "acc-b" : disk() === damaged, result);
    check("B 的备份仍在", (await saved("acc-b")).length === 1);
  },
  async plan() {
    await store(login("acc-b", { plan: "promax" }));
    put(login("acc-a", { plan: "promax" }));
    const source = await c.codexLoginSource(file), result = await apply("acc-b");
    check("不认识的新套餐不影响登录识别和切换", !!source.fingerprint && result.ok && diskAccount() === "acc-b", result);
  },
  async logout() {
    await store(login("acc-b"));
    await store(login("acc-a"));
    const official = await c.cli("codex", ["logout"]);
    reset();
    const result = await apply("acc-b");
    check("真实 codex logout 后可恢复 B", official.code === 0 && result.ok && diskAccount() === "acc-b", { official, result });
  },
  async outage() {
    await store(login("acc-b"));
    const original = login("acc-a");
    put(original);
    offline = true;
    let shown = await quota("acc-b"), result = await apply("acc-b");
    check("断网：两边都不显示额度", shown === ",", shown);
    check("断网：切换失败且登录不变", !result.ok && disk() === original, result);
    offline = false;
    usageStatus = 429;
    reset();
    shown = await quota("acc-b");
    check("被限流：两边都不显示额度", shown === ",", shown);
    result = await apply("acc-b");
    check("被限流：切换成功，或停止且登录不变", result.ok ? diskAccount() === "acc-b" : disk() === original, result);
    check("两个账号的备份都在", (await saved("acc-a")).length > 0 && (await saved("acc-b")).length > 0);
  },
};
for (const [name, body] of Object.entries(scenarios)) scenarios[name] = async () => {
  if (distro) {
    const target = await c.resolveCodexAuthJsonPathAsync({ key: runtimeKey, options });
    check("应用定位到临时登录文件", target.ok && path.normalize(target.authJsonPath) === path.normalize(file), target);
    wslAuth = target.wslAuth;
  }
  await body();
  if (distro && name !== "broken") {
    const mode = await c.cli("stat", ["-c", "%a", '"$CODEX_HOME/auth.json"']);
    check("登录文件仅本人可读写", mode.code === 0 && mode.out.trim() === "600", mode);
  }
  const rest = fs.readdirSync(home).filter(item => /tmp-|cf-login/.test(item));
  check("没有残留临时文件", rest.length === 0, rest);
};

c.main(scenarios, reset);
