// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// Grok 1.x：应用备份登录并替换 auth.json，真实 Grok 负责在临时目录续期。
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const c = require("./common.cjs");

const { check, fails, distro } = c;
const HOUR = 3_600_000, CLIENT = "b1a00492-073a-47ea-816f-4c329264a828", SCOPE = "https://auth.x.ai::" + CLIENT;
// 登录目录放在另一个系统的磁盘上：WSL 读 Windows 目录，或 Windows 读 WSL 目录。
const fromWindows = c.scenario === "sharedFromWindows";
const home = c.scenario === "shared" ? path.join(c.tmp, "grok") : c.engineDir("grok"), file = path.join(home, "auth.json");
fs.mkdirSync(home, { recursive: true });
if (c.scenario === "shared") process.env.SIM_GROK_HOME = home;
if (fromWindows) process.env.GROK_HOME = home;
if (c.scenario === "noProgram") process.env.SIM_NO_GROK = "1";
let current = () => true;
const api = c.grokAccounts(fromWindows ? { terminal: "pwsh" } : c.env, () => current());

const live = new Map(), renewable = new Map();
let offline = false, billingStatus = 200, onBilling = null, serial = 0, renewals = 0;
/** 生成访问令牌。 */
const mint = (user, ttl = 6 * HOUR) => c.jwt({
  iss: "https://auth.x.ai", sub: "user-" + user, aud: CLIENT, client_id: CLIENT, iat: Math.floor(Date.now() / 1000), exp: Math.floor((Date.now() + ttl) / 1000),
  jti: String(++serial), scope: "openid profile email offline_access grok-cli:access api:access",
});
/** 生成官方格式的登录。access、refresh 为 false 表示服务器已不认对应令牌。 */
function login(user, { access = true, refresh = true, ttl = 6 * HOUR } = {}) {
  const key = mint(user, ttl), refreshToken = `refresh-${user}-${++serial}`;
  if (access) live.set(key, user);
  if (refresh) renewable.set(refreshToken, user);
  return {
    key, auth_mode: "oidc", create_time: new Date().toISOString(), user_id: "user-" + user, email: user + "@example.test", first_name: user, last_name: "Sim",
    principal_type: "User", principal_id: "user-" + user, refresh_token: refreshToken, expires_at: new Date(Date.now() + ttl).toISOString(),
    oidc_issuer: "https://auth.x.ai", oidc_client_id: CLIENT,
  };
}
const put = auth => fs.writeFileSync(file, JSON.stringify({ [SCOPE]: auth }, null, 2));
const raw = () => fs.readFileSync(file, "utf8"), read = () => JSON.parse(raw());

c.setBackend(async (host, request) => {
  if (offline) return { offline };
  if (host === "auth.x.ai") {
    const base = "https://auth.x.ai";
    if (request.path.includes("openid-configuration")) return { json: {
      issuer: base, authorization_endpoint: base + "/oauth2/authorize", token_endpoint: base + "/oauth2/token", userinfo_endpoint: base + "/oauth2/userinfo",
      jwks_uri: base + "/jwks", revocation_endpoint: base + "/oauth2/revoke", device_authorization_endpoint: base + "/oauth2/device/code",
      response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["ES256"],
      grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    } };
    if (request.path.includes("/token")) {
      const old = request.body.match(/refresh-[a-z]-\d+/)?.[0], user = renewable.get(old);
      renewals++;
      if (!user) return { status: 400, json: { error: "invalid_grant", error_description: "revoked" } };
      renewable.delete(old);
      const key = mint(user), next = `refresh-${user}-${++serial}`;
      live.set(key, user);
      renewable.set(next, user);
      return { json: { access_token: key, refresh_token: next, token_type: "Bearer", expires_in: 21_600, id_token: key, scope: "openid" } };
    }
    const user = live.get(request.token);
    if (request.path.includes("userinfo")) return user ? { json: { sub: "user-" + user, email: user + "@example.test" } } : { status: 401 };
    return request.path === "/oauth2/revoke" ? { json: {} } : null;
  }
  if (host !== "cli-chat-proxy.grok.com") return null;
  const user = live.get(request.token);
  if (request.path.startsWith("/v1/billing")) {
    const hook = onBilling;
    onBilling = null;
    hook?.();
    if (billingStatus !== 200) return { status: billingStatus };
  }
  if (!user) return { status: 401, json: { error: "unauthenticated" } };
  if (request.path.startsWith("/v1/billing"))
    return { json: { subscriptionTier: user === "a" ? "SuperGrok" : "Heavy", config: { creditUsagePercent: user === "a" ? 20 : 70, currentPeriod: { type: "WEEKLY", end: new Date(Date.now() + 5e8).toISOString() } } } };
  if (request.path.startsWith("/v1/models")) return { json: { object: "list", data: [{ id: "grok-sim", object: "model", owned_by: "xai" }] } };
  if (request.path.startsWith("/v1/user")) return { json: { userId: "user-" + user, email: user + "@example.test" } };
});

/** 从 A 登录开始，按界面顺序备份 A 后写入 B 的官方登录。 */
async function twoAccounts(a, b) {
  put(a);
  const { current: idA, runtimeId } = await api.list(), ticket = await api.beforeLogin(idA, runtimeId);
  let launched;
  await ticket.run(async env => { launched = env; put(b); });
  const list = await api.list();
  return { idA, idB: list.current, runtimeId: list.runtimeId, list, launched };
}
/** 备份当前账号，返回它的编号。 */
async function backup() {
  const { current: id, runtimeId } = await api.list();
  await api.beforeLogin(id, runtimeId);
  return id;
}
/** 按当前页面状态切换账号。 */
async function apply(id) {
  const { current: from, runtimeId } = await api.list();
  await api.apply(id, from, runtimeId);
}
const checkClean = () => {
  const rest = fs.readdirSync(home).filter(name => name.startsWith(".cf-login") || name.includes(".tmp-"));
  check("没有残留临时文件", rest.length === 0, rest);
};
/** 登录目录在另一个系统上：不提供切换，额度仍应可读。 */
async function shared() {
  put(login("a"));
  const usage = await api.usage().catch(error => ({ error: error.message })), error = await fails(api.list());
  check("额度可读", usage.quota?.usedPercent === 20, usage);
  check("不提供账号切换", error === "GROK_ACCOUNT_UNAVAILABLE", error);
}

const scenarios = {
  async switch() {
    const a = { ...login("a"), future_field: { keep: 1 } }, b = login("b"), state = await twoAccounts(a, b);
    const [item] = state.list.items;
    check("登录 B 后列表各归各号", state.idA !== state.idB && state.list.currentEmail === "b@example.test" && state.list.items.length === 1 && item.email === "a@example.test" && item.snapshot.quota.usedPercent === 20, state.list);
    if (distro) {
      const mode = await c.cli("stat", ["-c", "%a", '"$GROK_HOME/auth.json"']);
      check("登录文件仅本人可读写", mode.code === 0 && mode.out.trim() === "600", mode);
    } else check("登录子进程固定到同一登录文件", state.launched.GROK_HOME === home && state.launched.GROK_AUTH_PATH === file, state.launched.GROK_HOME);
    const text = c.savedText();
    check("备份里没有明文令牌和邮箱", text.length > 100 && ![a.key, a.refresh_token, "example.test"].some(secret => text.includes(secret)));
    await api.apply(state.idA, state.idB, state.runtimeId);
    check("切回 A 后登录逐字段一致，含应用不认识的字段", JSON.stringify(read()[SCOPE]) === JSON.stringify(a));
    const usage = await api.usage();
    check("额度跟随当前账号 A", usage.accountEmail === "a@example.test" && usage.quota.usedPercent === 20 && usage.accountId === state.idA, usage);
    const models = await c.cli("grok", ["models"]);
    check("真实 Grok 接受切换后的登录", models.code === 0 && /You are logged in/.test(models.out + models.err), models);
    await apply(state.idB);
    check("再切到 B", read()[SCOPE].user_id === "user-b" && (await api.usage()).quota.usedPercent === 70);
    const list = await api.list();
    await api.remove(state.idA, list.current, list.runtimeId);
    check("移除 A 后列表为空且登录不变", (await api.list()).items.length === 0 && read()[SCOPE].key === b.key);
    checkClean();
  },
  async renew() {
    const state = await twoAccounts(login("a", { access: false, ttl: -HOUR }), login("b")), before = renewals;
    await api.apply(state.idA, state.idB, state.runtimeId);
    const renewed = read()[SCOPE];
    check("目标过期：真实 Grok 续期一次后切换成功", renewed.user_id === "user-a" && live.get(renewed.key) === "a" && renewals === before + 1, { renewals, before });
    check("续期后的令牌仍可再次续期", renewable.has(renewed.refresh_token));
    await apply(state.idB);
    await apply(state.idA);
    check("往返切换不再重复续期", renewals === before + 1 && read()[SCOPE].key === renewed.key, renewals);
    checkClean();
  },
  async revoked() {
    const state = await twoAccounts(login("a", { access: false, refresh: false, ttl: -HOUR }), login("b")), before = raw();
    const error = await fails(api.apply(state.idA, state.idB, state.runtimeId));
    check("目标已吊销：提示重新登录，当前登录逐字节不变", error === "GROK_ACCOUNT_REAUTH" && raw() === before, error);
    check("失效备份未被删除", (await api.list()).items.length === 1);
    checkClean();
  },
  async expiring() {
    const old = login("a", { ttl: 60_000 });
    put(old);
    const id = await backup(), usage = await api.usage(), renewed = read()[SCOPE];
    check("当前账号临近过期：真实 Grok 续期后读到额度", usage.quota.usedPercent === 20 && renewed.key !== old.key && renewals === 1, { usage, renewals });
    put(login("b"));
    live.delete(old.key);
    await apply(id);
    check("备份已同步为续期后的令牌", read()[SCOPE].key === renewed.key && renewals === 1, renewals);
  },
  async dead() {
    const good = login("a");
    put(good);
    const id = await backup();
    put(login("b", { access: false, refresh: false, ttl: -HOUR }));
    let error = await fails(api.usage());
    // 续期失败后，真实 Grok 可能会自己清掉登录，两种提示都要求重新登录。
    check("当前账号已吊销：额度提示重新登录", /^GROK_USAGE_(REFRESH_FAILED|AUTH_REQUIRED)$/.test(error), error);
    const list = await api.list().catch(reason => ({ error: reason.message }));
    check("页面仍列出另一个账号", list.items?.length === 1, list);
    error = await fails(apply(id));
    check("可从失效账号切到可用账号", error === "no error" && read()[SCOPE].key === good.key, error);
  },
  async locked() {
    const state = await twoAccounts(login("a"), login("b")), before = raw();
    const flock = "import fcntl,sys;f=open(sys.argv[1],'ab');fcntl.flock(f,fcntl.LOCK_EX);print(1,flush=True);sys.stdin.read()";
    const [program, args] = distro
      ? ["wsl.exe", ["-d", distro, "--exec", "python3", "-c", flock, process.env.SIM_DIR + "/grok/auth.json.lock"]]
      : [path.join(c.root, "app/windows-environment.exe"), ["--replace-grok-auth", file, ""]];
    const holder = childProcess.spawn(program, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    await new Promise((resolve, reject) => holder.once("exit", () => reject(new Error("没有拿到官方锁"))).stdout.once("data", resolve));
    const error = await fails(api.apply(state.idA, state.idB, state.runtimeId));
    check("官方锁被占用：切换停止且登录不变", error === "GROK_ACCOUNT_UNAVAILABLE" && raw() === before, error);
    holder.stdin.end();
    await new Promise(resolve => holder.once("close", resolve));
    await api.apply(state.idA, state.idB, state.runtimeId);
    check("锁释放后可切换", read()[SCOPE].user_id === "user-a");
  },
  async logout() {
    const a = login("a");
    put(a);
    const id = await backup(), official = await c.cli("grok", ["logout"]), list = await api.list();
    check("真实 grok logout 后显示未登录，备份仍在", official.code === 0 && list.current === null && list.items.length === 1, { official, list });
    await api.apply(id, null, list.runtimeId);
    check("从已退出状态恢复 A", read()[SCOPE].key === a.key && (await api.usage()).quota.usedPercent === 20);
  },
  async rollback() {
    const state = await twoAccounts(login("a"), login("b")), before = raw();
    current = () => read()[SCOPE].user_id === "user-b";
    const error = await fails(api.apply(state.idA, state.idB, state.runtimeId));
    check("写入后环境变化：自动撤销并说明已恢复", error === "GROK_ACCOUNT_RESTORED" && raw() === before, error);
  },
  async outage() {
    const state = await twoAccounts(login("a"), login("b")), before = raw();
    billingStatus = 429;
    let error = await fails(api.usage());
    check("被限流：额度明确报错", error !== "no error", error);
    error = await fails(api.apply(state.idA, state.idB, state.runtimeId));
    check("被限流：切换成功，或停止且登录不变", error === "no error" ? read()[SCOPE].user_id === "user-a" : raw() === before, error);
    put(login("b"));
    const kept = raw();
    offline = true;
    const list = await api.list();
    check("断网：仍列出账号，不误报过期", list.items.some(item => item.id === state.idA && !item.expired), list);
    error = await fails(apply(state.idA));
    check("断网：切换失败且登录不变", error !== "no error" && raw() === kept, error);
  },
  async broken() {
    put(login("a"));
    const id = await backup(), damaged = '{"' + SCOPE + '":';
    fs.writeFileSync(file, damaged);
    const usage = await fails(api.usage()), error = await fails(apply(id));
    check("登录文件损坏：额度报错", usage !== "no error", usage);
    check("登录文件损坏：切换成功，或停止且原文件不变", error === "no error" ? read()[SCOPE].user_id === "user-a" : raw() === damaged, error);
  },
  async race() {
    const state = await twoAccounts(login("a"), login("b")), fresh = login("b");
    onBilling = () => put(fresh);
    const error = await fails(api.apply(state.idA, state.idB, state.runtimeId));
    check("切换途中终端已续期 B：放弃切换并保留新令牌", error === "GROK_ACCOUNT_UNAVAILABLE" && read()[SCOPE].key === fresh.key, error);
  },
  /** 登录有效，但应用直接调用不到程序，例如只装了 npm 的 grok.cmd。 */
  async noProgram() {
    const execFile = childProcess.execFile;
    childProcess.execFile = (program, args, options, callback) => {
      if (!/^grok(\.exe)?$/.test(program)) return execFile(program, args, options, callback);
      setImmediate(callback, Object.assign(new Error("spawn grok.exe ENOENT"), { code: "ENOENT" }), "", "");
      return { stdin: { end() {} } };
    };
    put(login("a"));
    const list = await api.list().catch(error => ({ error: error.message })), usage = await api.usage().catch(error => ({ error: error.message }));
    check("账号列表可用", list.currentEmail === "a@example.test", list);
    check("额度可读", usage.quota?.usedPercent === 20, usage);
  },
  shared,
  sharedFromWindows: shared,
};

c.main(scenarios);
