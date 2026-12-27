// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { parse } from "smol-toml";
import { perfLogger } from "../log";
import type { ProviderRuntimeEnv } from "../providers/runtime";
import { hasWslUsageEnv, readNativeUsageEnv } from "../providers/usageAuth";
import { probeWslLogin } from "../providers/wslLogin";
import { readOptionalAuthFile } from "../providers/authFile";
import { accountId } from "../providers/accountStore";
import { probeGrokLogin, runGrokCli } from "./cli";

export type GrokUsageSnapshot = {
  providerId: "grok";
  source: "billing-api" | "billing-cache" | "grok-cli";
  collectedAt: number;
  updatedAt: number;
  accountEmail: string | null;
  accountId?: string;
  runtimeId?: string;
  subscriptionTier: string | null;
  quota: {
    usedPercent: number | null;
    periodType: string | null;
    periodStartAt: number | null;
    periodEndAt: number | null;
    includedUsedCents: number | null;
    includedLimitCents: number | null;
    onDemandEnabled: boolean | null;
    onDemandUsedCents: number | null;
    onDemandCapCents: number | null;
    prepaidBalanceCents: number | null;
    isUnifiedBillingUser: boolean | null;
  };
};

type GrokAuthRecord = {
  key?: unknown;
  auth_mode?: unknown;
  user_id?: unknown;
  email?: unknown;
  team_id?: unknown;
  team_name?: unknown;
  oidc_issuer?: unknown;
  refresh_token?: unknown;
  expires_at?: unknown;
};

type GrokOAuthCredential = {
  scope: string;
  token: string;
  userId: string;
  email: string | null;
  isTeam: boolean;
  canRefresh: boolean;
  expiresAt: number | null;
};

type GrokCredentialState =
  | { kind: "oauth"; credential: GrokOAuthCredential }
  | { kind: "service"; token: string }
  | { kind: "unknown" }
  | { kind: "api-key" }
  | { kind: "missing" };

export const DEFAULT_BILLING_BASE_URL = "https://cli-chat-proxy.grok.com/v1";
const BILLING_REQUEST_TIMEOUT_MS = 15_000;
let lastVerifiedUsage: { identity: string; snapshot: GrokUsageSnapshot } | null = null;

/**
 * 将未知值转换为普通对象。
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * 将未知值转换为去除首尾空白的字符串。
 */
function toTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 将未知值转换为非负有限数。
 */
function toNonNegativeNumber(value: unknown): number | null {
  const normalized = typeof value === "string" ? value.trim() : value;
  if (normalized == null || normalized === "" || (typeof normalized !== "number" && typeof normalized !== "string")) return null;
  const numberValue = typeof normalized === "number" ? normalized : Number(normalized);
  if (!Number.isFinite(numberValue) || numberValue < 0) return null;
  return numberValue;
}

/**
 * 将未知值转换为可选布尔值。
 */
function toOptionalBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/**
 * 将 RFC 3339 时间转换为毫秒时间戳。
 */
function toTimestampMs(value: unknown): number | null {
  const text = toTrimmedString(value);
  if (!text) return null;
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? timestamp : null;
}

/**
 * 判断认证记录是否属于 Grok 官方 OAuth 登录。
 */
export function isXaiOAuthRecord(scope: string, auth: GrokAuthRecord): boolean {
  const mode = toTrimmedString(auth.auth_mode).toLowerCase();
  if (mode !== "oidc") return false;
  const issuer = toTrimmedString(auth.oidc_issuer).replace(/\/$/, "").toLowerCase();
  const normalizedScope = scope.trim().toLowerCase();
  return /^https:\/\/auth\.x\.ai(?:::\S+)?$/.test(normalizedScope) && (!issuer || issuer === "https://auth.x.ai");
}

/**
 * 模型专用 Key 已优先处理，此处解析 Grok 自己保存的登录状态。
 */
export function resolveCredentialState(store: Record<string, unknown> | null): GrokCredentialState {
  const entries = Object.entries(store || {});
  // 即使新版服务仍有会话，旧授权条目中的密钥也应优先于服务用量和官方登录。
  const hasApiKeyRecord = entries.some(([scope, rawAuth]) => {
    const auth = asRecord(rawAuth);
    return /^(?:xai::api_key|api_key|xai_api_key)$/i.test(scope.trim()) || auth?.api_key || auth?.xai_api_key
      || toTrimmedString(auth?.auth_mode).toLowerCase() === "api_key";
  });
  if (hasApiKeyRecord) return { kind: "api-key" };
  // 新版可能同时保留旧的 xAI 登录，不能把 Cursor 的访问令牌发给旧计费接口。
  if (store && Object.hasOwn(store, "cursor::session")) {
    const session = asRecord(store["cursor::session"]);
    const token = toTrimmedString(session?.key);
    const issuer = toTrimmedString(session?.oidc_issuer).replace(/\/$/, "");
    if (!token || (issuer && issuer !== "https://cursor.com") || (session?.auth_mode && session.auth_mode !== "oidc")
      || session?.team_id || session?.team_name) return { kind: "unknown" };
    return { kind: "service", token };
  }
  let login: GrokCredentialState | undefined;
  for (const [scope, rawAuth] of entries) {
    const auth = asRecord(rawAuth) as GrokAuthRecord | null;
    if (!auth || !isXaiOAuthRecord(scope, auth)) continue;
    const token = toTrimmedString(auth.key);
    const userId = toTrimmedString(auth.user_id);
    // 同一用户也可能有多个授权范围，不能按文件顺序挑选登录。
    if (login || !token || !userId) return { kind: "unknown" };
    login = {
      kind: "oauth",
      credential: {
        scope,
        token,
        userId,
        email: toTrimmedString(auth.email) || null,
        isTeam: Boolean(auth.team_id || auth.team_name),
        canRefresh: Boolean(toTrimmedString(auth.refresh_token)),
        expiresAt: toTimestampMs(auth.expires_at),
      },
    };
  }

  if (login) return login;
  return entries.some(([scope, value]) => scope.includes("::") || scope === "https://auth.x.ai" || /^(key|access_token|refresh_token|auth_mode|api_key)$/i.test(scope)
    || asRecord(value)?.key) ? { kind: "unknown" } : { kind: "missing" };
}

/**
 * 读取 JSON 文本，并兼容文件开头的 UTF-8 BOM。
 */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  try { return asRecord(JSON.parse(raw.replace(/^\uFEFF/, ""))); }
  catch { return null; }
}

/** 只标识实际登录环境，换账号仍可核对原窗口，不向页面公开路径。 */
export function grokRuntimeId(env: ProviderRuntimeEnv, home: string, file: string) {
  return accountId("grok-runtime", env.terminal, env.terminal === "wsl" ? env.distro?.toLowerCase() ?? "" : "", home, path.normalize(file));
}

/** 当前账号查询和切换共用同一个终端的路径、代理及密钥设置。 */
export async function resolveGrokEnvironmentAsync(env: ProviderRuntimeEnv, nativeEnv?: NodeJS.ProcessEnv) {
  let home: string | undefined;
  let authPath: string | undefined;
  let proxy: string | undefined;
  let external: boolean;
  let hasEnv: (name: string) => Promise<boolean>;
  if (env.terminal === "wsl") {
    const script = [
      'home="${GROK_HOME:-$HOME/.grok}"',
      'dir=$(wslpath -w "$home" 2>/dev/null) && printf "HOME_PATH=%s\\n" "$dir"',
      'file=$(wslpath -w "${GROK_AUTH_PATH:-$home/auth.json}" 2>/dev/null) && printf "AUTH_PATH=%s\\n" "$file"',
      'printf "PROXY=%s\\n" "${GROK_CLI_CHAT_PROXY_BASE_URL:-}"',
      'case "${XAI_API_KEY:-}" in *[![:space:]]*) printf "API_KEY=yes\\n" ;; esac',
      'case "${GROK_API_KEY:-}" in *[![:space:]]*) printf "GROK_KEY=yes\\n" ;; esac',
      'case "${CURSOR_API_KEY:-}" in *[![:space:]]*) printf "CURSOR_KEY=yes\\n" ;; esac',
      'if [ -n "${GROK_OIDC_ISSUER:-}${GROK_OIDC_CLIENT_ID:-}${CURSOR_AUTH_TOKEN:-}" ]; then printf "EXTERNAL=yes\\n"; fi',
    ].join("\n");
    const raw = await probeWslLogin(env.distro, script);
    if (raw == null) throw new Error("GROK_USAGE_AUTH_REQUIRED");
    const lines = raw.split(/\r?\n/);
    /** 子进程只返回路径和鉴权标记，配置文件由主进程按需读取。 */
    const readField = (prefix: string) => lines.find((line) => line.startsWith(prefix))?.slice(prefix.length);
    home = readField("HOME_PATH=");
    authPath = readField("AUTH_PATH=");
    proxy = readField("PROXY=");
    external = readField("EXTERNAL=") === "yes";
    /** 内置变量已有探测结果，自定义变量只查询是否有值。 */
    hasEnv = async (name) => name === "XAI_API_KEY" ? readField("API_KEY=") === "yes"
      : name === "GROK_API_KEY" ? readField("GROK_KEY=") === "yes"
      : name === "CURSOR_API_KEY" ? readField("CURSOR_KEY=") === "yes" : await hasWslUsageEnv(env.distro, name);
  } else {
    const readEnv = await readNativeUsageEnv(true, nativeEnv);
    home = readEnv("GROK_HOME") || path.join(os.homedir(), ".grok");
    authPath = readEnv("GROK_AUTH_PATH") || path.join(home, "auth.json");
    proxy = readEnv("GROK_CLI_CHAT_PROXY_BASE_URL");
    external = Boolean(readEnv("GROK_OIDC_ISSUER") || readEnv("GROK_OIDC_CLIENT_ID") || readEnv("CURSOR_AUTH_TOKEN"));
    /** 密钥环境变量只检查是否有值。 */
    hasEnv = async (name) => Boolean(readEnv(name));
  }
  const baseUrl = resolveBillingBaseUrl(proxy);
  const official = !proxy || proxy.replace(/\/$/, "") === DEFAULT_BILLING_BASE_URL;
  // 这两种密钥优先于订阅，XAI_API_KEY 在旧版个人登录中另有备用语义。
  const hasGrokOrCursorKey = await hasEnv("GROK_API_KEY") || await hasEnv("CURSOR_API_KEY");
  return { home, authPath, baseUrl, hasEnv, hasGrokOrCursorKey, official, external };
}

/** 查额度和写登录共用模型选择逻辑，外部认证交给用户配置的工具处理。 */
export function grokAuthConfig(content: Buffer | null) {
  const config = parse(content?.toString("utf8").replace(/^\uFEFF/, "") ?? "");
  const name = asRecord(config.models)?.default;
  const models = asRecord(config.model);
  const entry = typeof name === "string" ? models?.[name] : undefined;
  const model = asRecord(entry);
  const auth = asRecord(config.auth);
  const custom = config.auth_provider_command || auth?.auth_provider_command || auth?.oidc || asRecord(config.grok_com_config)?.oidc
    || config.base_url || model?.base_url || (config.models !== undefined && !asRecord(config.models))
    || (name !== undefined && (typeof name !== "string" || !name || name.trim() !== name || (config.model !== undefined && !models)))
    || (entry !== undefined && !model);
  return { custom: Boolean(custom), key: Boolean(model?.api_key || config.api_key), envKey: model?.env_key ?? config.env_key };
}

export type GrokRuntimeCheck = () => boolean | Promise<boolean>;
type RenewedLogin = (id: string, home: string) => Promise<void>;

/** 每个调用方独立核对运行环境，包括等待同一查询的其他窗口。 */
async function checkRuntime(isCurrent?: GrokRuntimeCheck) {
  if (!isCurrent) return;
  try {
    if (await isCurrent()) return;
  } catch { /* 无法确认发行版时丢弃旧结果。 */ }
  throw new Error("GROK_USAGE_ACCOUNT_CHANGED");
}

/** 只在本次终端环境内读取认证，损坏或未知登录不能当作已退出。 */
async function resolveUsageContextAsync(env: ProviderRuntimeEnv, isCurrent?: GrokRuntimeCheck) {
  const runtime = await resolveGrokEnvironmentAsync(env);
  const { home, authPath, hasEnv, external, official } = runtime;
  if (!home || !authPath) throw new Error("GROK_USAGE_AUTH_REQUIRED");
  try {
    if (runtime.hasGrokOrCursorKey) throw new Error("GROK_USAGE_API_KEY_UNSUPPORTED");
    const config = grokAuthConfig(await readOptionalAuthFile(path.join(home, "config.toml")));
    if (config.key || (typeof config.envKey === "string" && await hasEnv(config.envKey)))
      throw new Error("GROK_USAGE_API_KEY_UNSUPPORTED");
    const raw = await readOptionalAuthFile(authPath);
    const data = raw ? parseJsonObject(raw.toString("utf8")) : {};
    if (!data) throw new Error();
    const state = resolveCredentialState(data);
    const envKey = await hasEnv("XAI_API_KEY");
    if (state.kind === "api-key" || (state.kind !== "oauth" && envKey))
      throw new Error("GROK_USAGE_API_KEY_UNSUPPORTED");
    if (external || config.custom) throw new Error();
    if (state.kind === "missing") throw new Error("GROK_USAGE_AUTH_REQUIRED");
    if (state.kind === "unknown") throw new Error();
    if (state.kind === "oauth" && state.credential.isTeam) throw new Error("GROK_USAGE_TEAM_UNSUPPORTED");
    await checkRuntime(isCurrent);
    const allowCli = official && !config.envKey && !envKey;
    return { home, authPath, baseUrl: runtime.baseUrl, state, allowCli };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("GROK_USAGE_")) throw error;
    throw new Error("GROK_USAGE_AUTH_UNKNOWN");
  }
}

/**
 * 读取官方 Cent 对象；字段存在但 val 被 proto3 省略时按 0 处理。
 */
function readCent(config: Record<string, unknown>, key: string): number | null {
  if (!Object.prototype.hasOwnProperty.call(config, key)) return null;
  const cent = asRecord(config[key]);
  if (!cent) return null;
  return Object.prototype.hasOwnProperty.call(cent, "val") ? toNonNegativeNumber(cent.val) : 0;
}

/**
 * 判断额度快照是否包含至少一项可展示的账号信息。
 */
function hasQuotaData(snapshot: GrokUsageSnapshot): boolean {
  const quota = snapshot.quota;
  return snapshot.subscriptionTier != null
    || quota.usedPercent != null
    || quota.includedUsedCents != null
    || quota.includedLimitCents != null
    || quota.onDemandUsedCents != null
    || quota.onDemandCapCents != null
    || quota.prepaidBalanceCents != null;
}

/**
 * 将 Grok 官方 billing 响应解析为稳定的账号额度快照。
 */
function parseBillingSnapshot(
  value: unknown,
  source: GrokUsageSnapshot["source"],
  updatedAt: number,
  accountEmail: string | null,
): GrokUsageSnapshot | null {
  const response = asRecord(value);
  const config = asRecord(response?.config) ?? response;
  if (!response || !config) return null;

  const includedUsedCents = readCent(config, "used");
  const includedLimitCents = readCent(config, "monthlyLimit");
  const reportedPercent = toNonNegativeNumber(config.creditUsagePercent);
  const derivedPercent = includedUsedCents != null && includedLimitCents != null && includedLimitCents > 0
    ? (includedUsedCents / includedLimitCents) * 100
    : null;
  const currentPeriod = asRecord(config.currentPeriod);
  const snapshot: GrokUsageSnapshot = {
    providerId: "grok",
    source,
    collectedAt: Date.now(),
    updatedAt,
    accountEmail,
    subscriptionTier: toTrimmedString(response.subscriptionTier ?? response.subscription_tier ?? config.subscriptionTier) || null,
    quota: {
      usedPercent: reportedPercent ?? derivedPercent,
      periodType: toTrimmedString(currentPeriod?.type) || null,
      periodStartAt: toTimestampMs(currentPeriod?.start) ?? toTimestampMs(config.billingPeriodStart),
      periodEndAt: toTimestampMs(currentPeriod?.end) ?? toTimestampMs(config.billingPeriodEnd),
      includedUsedCents,
      includedLimitCents,
      onDemandEnabled: toOptionalBoolean(response.onDemandEnabled ?? response.on_demand_enabled ?? config.onDemandEnabled),
      onDemandUsedCents: readCent(config, "onDemandUsed"),
      onDemandCapCents: readCent(config, "onDemandCap"),
      prepaidBalanceCents: readCent(config, "prepaidBalance"),
      isUnifiedBillingUser: toOptionalBoolean(config.isUnifiedBillingUser),
    },
  };
  return hasQuotaData(snapshot) ? snapshot : null;
}

/**
 * 解析可选的 Grok 代理地址，仅允许 HTTP(S) 地址。
 */
function resolveBillingBaseUrl(value: unknown): string {
  const configured = toTrimmedString(value).replace(/\/$/, "");
  if (/^https?:\/\//i.test(configured)) return configured;
  return DEFAULT_BILLING_BASE_URL;
}

/**
 * 使用 Grok 官方 OAuth 身份实时获取账号额度。
 */
export async function fetchBillingSnapshotAsync(credential: GrokOAuthCredential, baseUrl?: string): Promise<GrokUsageSnapshot> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BILLING_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${baseUrl ?? DEFAULT_BILLING_BASE_URL}/billing?format=credits`, {
      // 已保存账号不使用当前账号的代理，也不跟随重定向发送凭据。
      redirect: baseUrl ? "follow" : "error",
      method: "GET",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${credential.token}`,
        "X-XAI-Token-Auth": "xai-grok-cli",
        "x-userid": credential.userId,
        "x-grok-client-version": "codexflow",
        "x-grok-client-mode": "interactive",
      },
    });
    const raw = await response.text().catch(() => "");
    if (!response.ok) {
      if (response.status === 401)
        throw new Error("GROK_USAGE_AUTH_EXPIRED");
      if (response.status === 403) throw new Error("GROK_USAGE_FORBIDDEN");
      throw new Error(`GROK_USAGE_REQUEST_FAILED:${response.status}`);
    }
    let parsed: unknown = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      throw new Error("GROK_USAGE_RESPONSE_INVALID");
    }
    const snapshot = parseBillingSnapshot(parsed, "billing-api", Date.now(), credential.email);
    if (!snapshot) throw new Error("GROK_USAGE_NOT_AVAILABLE");
    return snapshot;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError")
      throw new Error("GROK_USAGE_REQUEST_TIMEOUT");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

const pending = new Map<string, Promise<{ identity: string; snapshot: GrokUsageSnapshot }>>();
const renewedAt = new Map<string, number>();
const FIVE_MINUTES = 5 * 60_000;
type UsageContext = Awaited<ReturnType<typeof resolveUsageContextAsync>>;
let loginQueue = Promise.resolve();

/** 官方工具续期和设置页写入同一登录文件，必须排队并在轮到自己时重新核对身份。 */
export function withGrokLogin<T>(action: () => Promise<T>): Promise<T> {
  const next = loginQueue.then(action);
  loginQueue = next.then(() => {}, () => {});
  return next;
}

/** 缓存和并发请求按终端、认证文件及凭据区分，内存索引不含明文令牌。 */
function usageId(env: ProviderRuntimeEnv, context: UsageContext): string {
  const { state, authPath, home, baseUrl, allowCli } = context;
  const login = state.kind === "service" ? state.token : state.credential;
  return createHash("sha256").update(JSON.stringify([env.terminal, env.distro, home, authPath, baseUrl, allowCli, state.kind, login])).digest("hex");
}

/** 新版命令只报告后台用量，没有可信的账号标识，不关联邮箱或保存为其他账号的历史。 */
function serviceUsage(raw: string | null): GrokUsageSnapshot {
  const data = raw && parseJsonObject(raw);
  if (!data || data.status !== "ok" || typeof data.usedPercent !== "number" || toNonNegativeNumber(data.usedPercent) == null)
    throw new Error("GROK_USAGE_CLI_UNAVAILABLE");
  const period = toTrimmedString(data.period).toUpperCase();
  const snapshot = parseBillingSnapshot({
    subscriptionTier: data.plan, creditUsagePercent: data.usedPercent,
    currentPeriod: { type: period === "WEEKLY" || period === "MONTHLY" ? period : null, end: data.resetsAt },
  }, "grok-cli", Date.now(), null);
  if (!snapshot) throw new Error("GROK_USAGE_CLI_UNAVAILABLE");
  return snapshot;
}

/** 当前个人登录仅让官方工具续期一次。重新读取身份后才允许继续查询。 */
async function queryUsage(env: ProviderRuntimeEnv, context: UsageContext, identity: string, onRenew?: RenewedLogin, isCurrent?: GrokRuntimeCheck) {
  const { state, home, authPath, baseUrl, allowCli } = context;
  /** 请求和续期期间可能切换环境或登录，缓存读数也必须重新核对。 */
  async function checkCurrent() {
    if (usageId(env, await resolveUsageContextAsync(env, isCurrent)) !== identity)
      throw new Error("GROK_USAGE_ACCOUNT_CHANGED");
  }
  if (state.kind === "service") {
    if (!allowCli) throw new Error("GROK_USAGE_CLI_UNAVAILABLE");
    const raw = await runGrokCli(env, "usage", home, authPath, checkCurrent);
    await checkCurrent();
    return { identity, snapshot: { ...serviceUsage(raw ?? null), runtimeId: grokRuntimeId(env, home, authPath) } };
  }
  let credential = state.credential;
  const currentId = accountId("grok", path.normalize(authPath), credential.scope, credential.userId);
  let attempted = false;
  /** 失败后短暂冷却，避免顶栏轮询反复唤起工具。 */
  async function renew() {
    if (attempted || !credential.canRefresh || !allowCli) return false;
    attempted = true;
    const now = Date.now();
    for (const [id, at] of renewedAt) if (now - at >= FIVE_MINUTES) renewedAt.delete(id);
    if (renewedAt.has(identity)) return false;
    const next = await withGrokLogin(async () => {
      await checkCurrent();
      renewedAt.set(identity, Date.now());
      await runGrokCli(env, "refresh", home, authPath, checkCurrent);
      return resolveUsageContextAsync(env, isCurrent);
    });
    if (!next.allowCli || next.authPath !== authPath || next.home !== home || next.state.kind !== "oauth"
      || next.state.credential.scope !== credential.scope || next.state.credential.userId !== credential.userId)
      throw new Error("GROK_USAGE_ACCOUNT_CHANGED");
    const changed = next.state.credential.token !== credential.token;
    credential = next.state.credential;
    identity = usageId(env, next);
    // 顶栏也会触发续期，不能等用户再次打开设置才同步已有备份。
    if (changed && onRenew) {
      await onRenew(currentId, home).catch(() => {});
      await checkCurrent();
    }
    return changed;
  }
  try {
    // 新版不使用残留的 xAI 凭据，探测结果不明时也不能拿旧额度或触发续期。
    const login = await probeGrokLogin(env, home, authPath, async () => {
      if (!allowCli) throw new Error("GROK_USAGE_AUTH_UNKNOWN");
      await checkCurrent();
    });
    await checkCurrent();
    if (login === "unknown") throw new Error("GROK_USAGE_AUTH_UNKNOWN");
    if (login === "signedOut") throw new Error("GROK_USAGE_AUTH_REQUIRED");
    if (credential.expiresAt != null && credential.expiresAt <= Date.now() + FIVE_MINUTES) await renew();
    const snapshot = await fetchBillingSnapshotAsync(credential, baseUrl).catch(async error => {
      if (error instanceof Error && error.message === "GROK_USAGE_AUTH_EXPIRED" && await renew())
        return fetchBillingSnapshotAsync(credential, baseUrl);
      throw error;
    });
    await checkCurrent();
    // 与账号列表用同一标识核对，兼容同邮箱和没有邮箱的个人账号。
    snapshot.accountId = currentId;
    snapshot.runtimeId = grokRuntimeId(env, home, authPath);
    lastVerifiedUsage = { identity, snapshot };
    return lastVerifiedUsage;
  } catch (error) {
    if (error instanceof Error && /^GROK_USAGE_(AUTH_|FORBIDDEN|ACCOUNT_CHANGED|API_KEY|TEAM)/.test(error.message)) {
      if (lastVerifiedUsage?.identity === identity) lastVerifiedUsage = null;
      if (error.message === "GROK_USAGE_AUTH_EXPIRED" && credential.canRefresh) throw new Error("GROK_USAGE_REFRESH_FAILED");
      throw error;
    }
    const cached = lastVerifiedUsage?.identity === identity ? lastVerifiedUsage.snapshot : null;
    if (cached) {
      await checkCurrent().catch(reason => {
        if (lastVerifiedUsage?.snapshot === cached) lastVerifiedUsage = null;
        throw reason;
      });
      // 核对发行版期间缓存可能已过期，或因另一个请求发现身份变化而失效。
      const now = Date.now();
      if (lastVerifiedUsage?.snapshot === cached && now >= cached.updatedAt && now - cached.updatedAt <= FIVE_MINUTES)
        return { identity, snapshot: { ...cached, source: "billing-cache" as const, collectedAt: now } };
    }
    throw error;
  }
}

/** 顶栏与设置同时刷新时，同一份登录只启动一次查询和续期。 */
export async function getGrokUsageSnapshotAsync(env: ProviderRuntimeEnv, onRenew?: RenewedLogin, isCurrent?: GrokRuntimeCheck): Promise<GrokUsageSnapshot> {
  return perfLogger.time("[grok] account usage snapshot", async () => {
    const previous = lastVerifiedUsage;
    const context = await resolveUsageContextAsync(env, isCurrent).catch(error => {
      if (previous === lastVerifiedUsage) lastVerifiedUsage = null;
      throw error;
    });
    const identity = usageId(env, context);
    if (previous === lastVerifiedUsage && previous?.identity !== identity) lastVerifiedUsage = null;
    const existing = pending.get(identity);
    if (existing) {
      const result = await existing;
      // 合并查询可能已完成续期，等待者也要按最终凭据核对，不能只看终端设置。
      if (usageId(env, await resolveUsageContextAsync(env, isCurrent)) !== result.identity)
        throw new Error("GROK_USAGE_ACCOUNT_CHANGED");
      return result.snapshot;
    }
    const request = queryUsage(env, context, identity, onRenew, isCurrent).finally(() => pending.delete(identity));
    pending.set(identity, request);
    return (await request).snapshot;
  });
}

export const __grokUsageTest = {
  parseBillingSnapshot,
  resolveCredentialState,
};
