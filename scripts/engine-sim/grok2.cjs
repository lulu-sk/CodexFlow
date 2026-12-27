// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// Grok 2.x：登录归 Cursor 账号，邮箱和额度只能由官方命令给出，应用不提供文件切换。
const fs = require("node:fs");
const path = require("node:path");
const c = require("./common.cjs");

const { check, fails } = c;
const CLIENT = "b1a00492-073a-47ea-816f-4c329264a828", OLD = "https://auth.x.ai::" + CLIENT, NEW = "cursor::session";
const file = path.join(c.engineDir("grok"), "auth.json"), end = Date.parse(c.resetTime);
const api = c.grokAccounts(c.env, () => true);
const isCursor = host => /(^|\.)cursor\.sh$/.test(host);
const users = new Map(), oldUsers = new Map(), leaks = [];
let identityOk = true, usageOk = true, serial = 0;

// 官方额度接口使用二进制协议，这里只编码用到的字段类型。
/** 编码变长整数。 */
function varint(value) {
  const bytes = [];
  for (value = BigInt(value); value > 127n; value >>= 7n) bytes.push(Number(value & 127n) | 128);
  return Buffer.from([...bytes, Number(value)]);
}
const integer = (field, value) => Buffer.concat([varint(field << 3), varint(value)]);
/** 编码双精度数字。 */
function double(field, value) {
  const data = Buffer.alloc(8);
  data.writeDoubleLE(value);
  return Buffer.concat([varint(field << 3 | 1), data]);
}
/** 编码文本或子消息。 */
function message(field, ...parts) {
  const data = Buffer.concat(parts.map(part => Buffer.from(part)));
  return Buffer.concat([varint(field << 3 | 2), varint(data.length), data]);
}

/** 生成登录令牌和共用字段。 */
function entry(user, issuer, email, ttl, claims) {
  const key = c.jwt({ iss: issuer, exp: Math.floor((Date.now() + ttl) / 1000), jti: String(++serial), ...claims });
  return { key, auth_mode: "oidc", create_time: new Date().toISOString(), user_id: "user-" + user, email, refresh_token: "refresh-" + user, expires_at: new Date(Date.now() + ttl).toISOString() };
}
/** 生成 2.x 的登录。 */
function cursorLogin(user) {
  const auth = entry(user, "https://authentication.cursor.sh", user + "@example.test", 5e9, { sub: "auth0|user_" + user, aud: "https://cursor.com", scope: "openid profile email offline_access" });
  users.set(auth.key, user);
  return { ...auth, oidc_issuer: "https://cursor.com" };
}
/** 生成 1.x 的登录。 */
function oldLogin(user) {
  const auth = entry(user, "https://auth.x.ai", user + "@old.example.test", 2e7, { sub: "user-" + user, aud: CLIENT });
  oldUsers.set(auth.key, user);
  return { ...auth, oidc_issuer: "https://auth.x.ai", oidc_client_id: CLIENT };
}
/** 登录文件是否还含有某种登录。 */
const holds = key => fs.existsSync(file) && key in JSON.parse(raw());
const put = value => fs.writeFileSync(file, JSON.stringify(value)), raw = () => fs.readFileSync(file, "utf8");

c.setBackend((host, request) => {
  if (users.has(request.token) ? !isCursor(host) : oldUsers.has(request.token) && !/(^|\.)(x\.ai|grok\.com)$/.test(host)) leaks.push(`${request.via} ${host}${request.path}`);
  if (host === "cli-chat-proxy.grok.com") {
    if (!oldUsers.has(request.token)) return { status: 401 };
    if (request.path.startsWith("/v1/billing")) return { json: { subscriptionTier: "SuperGrok", config: { creditUsagePercent: 20 } } };
    if (request.path.startsWith("/v1/models")) return { json: { object: "list", data: [{ id: "grok-sim", object: "model" }] } };
    return null;
  }
  if (!isCursor(host)) return null;
  const user = users.get(request.token), isA = user === "a", method = request.path.split("/").pop().split("?")[0];
  if (!user) return { status: 401, json: { code: "unauthenticated" } };
  if (method === "GetMe") return identityOk ? { json: { authId: "auth0|" + user, userId: isA ? 101 : 102, email: user + "@example.test", firstName: user } } : { status: 503 };
  if (method === "GetCurrentPeriodUsage") {
    if (!usageOk) return { status: 503 };
    const used = isA ? 500 : 1500, percent = isA ? 25 : 75;
    const plan = message(3, integer(1, used), integer(2, used), integer(4, 2000 - used), integer(5, 2000), double(12, percent), double(13, 0), double(14, percent));
    return { proto: Buffer.concat([integer(1, end - 2_592_000_000), integer(2, end), plan, integer(6, 1)]) };
  }
  if (method === "GetPlanInfo")
    return { proto: message(1, message(1, isA ? "Pro" : "Ultra"), integer(2, 2000), message(3, "$20/mo"), integer(4, end), integer(6, 1), integer(7, end)) };
  // 与账号和额度无关的已知接口，空内容即可。
  if (!/^(BootstrapStatsig|AvailableModels|GetHardLimit|GetManagedSkills|GetUserPrivacyMode|GetTeam\w+OrEmptyIfNotInTeam|grok-build-terms)$/.test(method)) return null;
  return /proto/.test(request.headers.get("content-type") ?? "") ? { proto: Buffer.alloc(0) } : { json: {} };
});

const scenarios = {
  async main() {
    put({ [NEW]: cursorLogin("a") });
    let list = await api.list(), usage = await api.usage().catch(error => ({ error: error.message }));
    check("识别为 Cursor 登录，邮箱来自真实 whoami", list.service === true && list.currentEmail === "a@example.test" && list.items.length === 0, list);
    check("读到真实 usage 的额度、套餐和重置时间", usage.source === "grok-cli" && usage.quota?.usedPercent === 25 && usage.subscriptionTier === "Pro" && usage.quota.periodEndAt === end, usage);
    check("服务额度不冒充任何邮箱", usage.accountEmail === null && !usage.accountId, usage);
    put({ [NEW]: cursorLogin("b") });
    list = await api.list();
    usage = await api.usage().catch(error => ({ error: error.message }));
    check("换到 B 后邮箱和额度都更新", list.currentEmail === "b@example.test" && usage.quota?.usedPercent === 75 && usage.subscriptionTier === "Ultra", { list, usage });
    const official = await c.cli("grok", ["logout"]);
    list = await api.list();
    check("真实 grok logout 成功并清掉登录，应用显示未登录", official.code === 0 && !holds(NEW) && list.current === null && !list.service, { list, official });
  },
  async guard() {
    const both = { [NEW]: cursorLogin("a"), [OLD]: oldLogin("o") };
    put(both);
    const text = raw();
    let list = await api.list();
    check("两种登录并存：以 Cursor 为准，不提供文件切换", list.service === true && list.items.length === 0 && list.currentEmail === "a@example.test", list);
    let error = await fails(api.apply("0".repeat(32), list.current, list.runtimeId));
    check("强行切换被拒，登录逐字节不变", error === "GROK_ACCOUNT_UNAVAILABLE" && raw() === text, error);
    const ticket = await api.beforeLogin(list.current, list.runtimeId);
    put({ ...both, [NEW]: cursorLogin("b") });
    error = await fails(ticket.run(async () => {}));
    check("准备登录后被别处换号：登录停止", error === "GROK_ACCOUNT_UNAVAILABLE", error);
    identityOk = false;
    list = await api.list();
    check("身份接口故障：不猜邮箱，页面仍可用", list.service === true && list.currentEmail === null, list);
    identityOk = true;
    usageOk = false;
    error = await fails(api.usage());
    check("额度接口故障：明确报错", error === "GROK_USAGE_CLI_UNAVAILABLE", error);
  },
  /** 升级到 2.x 后还没重新登录，文件里只有 1.x 的登录。 */
  async oldLogin() {
    put({ [OLD]: oldLogin("o") });
    const text = raw(), list = await api.list(), error = await fails(api.usage());
    check("只有旧登录：显示未登录，不列出旧账号", list.current === null && !list.currentEmail && list.items.length === 0, list);
    check("只有旧登录：额度提示需要登录，文件不变", error === "GROK_USAGE_AUTH_REQUIRED" && raw() === text, error);
  },
  /** 旧版已保存两个账号，随后升级到 2.x，再退回旧版。 */
  async upgrade() {
    const pathName = Object.keys(process.env).find(name => /^path$/i.test(name)), newPath = process.env[pathName];
    const useOld = old => { process.env[pathName] = old ? process.env.SIM_GROK_OLD + ";" + newPath : newPath; };
    useOld(true);
    put({ [OLD]: oldLogin("o") });
    let list = await api.list();
    const idA = list.current, ticket = await api.beforeLogin(idA, list.runtimeId);
    await ticket.run(async () => put({ [OLD]: oldLogin("p") }));
    list = await api.list();
    const idB = list.current;
    check("升级前：两个账号正常", !!list.currentEmail && list.items.length === 1 && list.items[0].id === idA, list);
    useOld(false);
    const before = raw();
    list = await api.list();
    check("升级后：不再显示旧账号，也不列出可切换项", list.current === null && !list.currentEmail && list.items.length === 0, list);
    let error = await fails(api.usage());
    check("升级后：额度提示需要登录", error === "GROK_USAGE_AUTH_REQUIRED", error);
    error = await fails(api.apply(idA, null, list.runtimeId));
    check("升级后：切换旧备份被拒并提示重新登录", error === "GROK_ACCOUNT_REAUTH", error);
    error = await fails(api.apply(idA, idB, list.runtimeId));
    check("升级后：用旧页面状态切换也被拒，登录不变", error === "GROK_ACCOUNT_REAUTH" && raw() === before, error);
    await (await api.beforeLogin(null, list.runtimeId)).run(async () => put({ ...JSON.parse(raw()), [NEW]: cursorLogin("a") }));
    list = await api.list();
    check("重新登录后显示 Cursor 账号，旧登录仍在文件中", list.service && list.currentEmail === "a@example.test" && !!JSON.parse(raw())[OLD], list);
    put({ [OLD]: JSON.parse(raw())[OLD] });
    useOld(true);
    list = await api.list();
    check("退回旧版：旧账号和备份都还能用", list.current === idB && list.items.length === 1 && list.items[0].id === idA, list);
  },
};

for (const [name, body] of Object.entries(scenarios)) scenarios[name] = async () => {
  // 每个场景都是全新目录，2.x 首次启动要先解包，约需 10 秒。先跑一次，免得占用应用查询的 15 秒时限。
  put({ [NEW]: cursorLogin("a") });
  const first = await c.cli("grok", ["usage", "--json"]);
  check("真实 Grok 首次启动正常", first.code === 0, first);
  await body();
  check("两种登录的令牌都没有发给对方的服务", leaks.length === 0, leaks);
};

c.main(scenarios);
