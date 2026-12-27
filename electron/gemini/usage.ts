// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { readNativeUsageEnv } from "../providers/usageAuth";
import { probeWslLogin } from "../providers/wslLogin";
import { perfLogger } from "../log";
import { resolveGeminiOAuthClientConfigAsync, resolveGeminiUsageUserAgentAsync } from "./oauthClient";

export type GeminiQuotaBucket = {
  remainingAmount?: string;
  remainingFraction?: number;
  resetTime?: string;
  tokenType?: string;
  modelId?: string;
};

export type GeminiQuotaSnapshot = {
  providerId: "gemini";
  collectedAt: number;
  accountEmail?: string;
  projectId?: string | null;
  tierId?: string | null;
  buckets: GeminiQuotaBucket[];
};

type ProviderRuntimeEnv = { terminal: "wsl" | "windows" | "pwsh" | "cmd"; distro?: string };

type GeminiOauthCredsFile = {
  access_token?: string;
  refresh_token?: string;
  expiry_date?: number;
  token_type?: string;
  scope?: string;
  projectHint?: string;
};

type LoadCodeAssistResponse = {
  currentTier?: { id?: string };
  paidTier?: { id?: string };
  cloudaicompanionProject?: string;
  allowedTiers?: Array<{ id?: string; isDefault?: boolean }>;
  ineligibleTiers?: Array<{ reasonCode?: string; reasonMessage?: string; validationUrl?: string }>;
};

type LongRunningOperationResponse = {
  name?: string;
  done?: boolean;
  error?: { code?: number; message?: string };
  response?: { cloudaicompanionProject?: { id?: string } };
};

const GOOGLE_OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
const CODE_ASSIST_ENDPOINT = "https://cloudcode-pa.googleapis.com";
const CODE_ASSIST_API_VERSION = "v1internal";

type GeminiOAuthClientConfig = {
  clientId: string;
  clientSecret: string;
};

/**
 * 解析 Code Assist 的 baseUrl（允许通过环境变量覆盖 endpoint）。
 */
function getCodeAssistBaseUrl(): string {
  const endpoint = String(process.env.CODE_ASSIST_ENDPOINT || CODE_ASSIST_ENDPOINT).trim() || CODE_ASSIST_ENDPOINT;
  const version = String(process.env.CODE_ASSIST_API_VERSION || CODE_ASSIST_API_VERSION).trim() || CODE_ASSIST_API_VERSION;
  return `${endpoint}/${version}`;
}

/**
 * 生成 Code Assist 的 method URL（POST `baseUrl:methodName`）。
 */
function methodUrl(method: string): string {
  return `${getCodeAssistBaseUrl()}:${method}`;
}

/**
 * 生成 Code Assist 的 operation URL（GET `baseUrl/<opName>`）。
 */
function operationUrl(name: string): string {
  return `${getCodeAssistBaseUrl()}/${name}`;
}

/**
 * 带超时的 fetch JSON，避免网络请求无限等待。
 */
async function fetchJsonWithTimeoutAsync(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data: any; raw: string }> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const raw = await res.text().catch(() => "");
    let data: any = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, raw };
  } finally {
    clearTimeout(id);
  }
}

/**
 * 使用 refresh_token 刷新 access_token。
 */
async function refreshAccessTokenAsync(
  refreshToken: string,
  oauth: GeminiOAuthClientConfig,
  timeoutMs: number,
): Promise<{ accessToken: string; expiryDateMs: number }> {
  const body = new URLSearchParams();
  body.set("client_id", oauth.clientId);
  body.set("client_secret", oauth.clientSecret);
  body.set("refresh_token", refreshToken);
  body.set("grant_type", "refresh_token");

  const res = await fetchJsonWithTimeoutAsync(
    GOOGLE_OAUTH_TOKEN_URL,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    },
    timeoutMs,
  );
  if (!res.ok) {
    const msg = String(res.data?.error_description || res.data?.error || res.raw || `HTTP ${res.status}`).trim();
    throw Object.assign(new Error(`Gemini token 刷新失败：${msg}`), { status: res.status, code: res.data?.error });
  }

  const accessToken = String(res.data?.access_token || "").trim();
  const expiresIn = Number(res.data?.expires_in ?? 0);
  if (!accessToken) throw Object.assign(new Error("Gemini token 刷新失败：未返回 access_token"), { status: res.status, code: "missing_access_token" });
  const expiryDateMs = Date.now() + Math.max(60, expiresIn) * 1000;
  return { accessToken, expiryDateMs };
}

/** 读取本次终端会用到的登录和项目，WSL 与本机互不回退。 */
async function resolveGeminiOauthCredsAsync(env: ProviderRuntimeEnv): Promise<GeminiOauthCredsFile | null> {
  try {
    let raw: string;
    let projectHint: string | undefined;
    if (env.terminal === "wsl") {
      // 由同一个登录 shell 返回项目和凭据，避免两次调用读到不同的默认环境。
      const script = [
        'printf "project=%s\\n" "${GOOGLE_CLOUD_PROJECT:-$GOOGLE_CLOUD_PROJECT_ID}"',
        'cat "${GEMINI_HOME:-${GEMINI_CLI_HOME:-$HOME}/.gemini}/oauth_creds.json" 2>/dev/null',
      ].join("\n");
      const result = await probeWslLogin(env.distro, script);
      const match = result?.match(/^project=([^\r\n]*)\r?\n([\s\S]+)$/);
      if (!match) return null;
      projectHint = match[1].trim() || undefined;
      raw = match[2];
    } else {
      const readEnv = await readNativeUsageEnv();
      const home = readEnv("GEMINI_HOME") || path.join(readEnv("GEMINI_CLI_HOME") || os.homedir(), ".gemini");
      projectHint = readEnv("GOOGLE_CLOUD_PROJECT") || readEnv("GOOGLE_CLOUD_PROJECT_ID") || undefined;
      raw = await fs.readFile(path.join(home, "oauth_creds.json"), "utf8");
    }
    const data = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return { ...data, projectHint };
  } catch {
    return null;
  }
}

/**
 * 获取可用 access_token：若本地 access_token 即将过期，则尝试用 refresh_token 刷新。
 */
async function resolveValidAccessTokenAsync(creds: GeminiOauthCredsFile, env: ProviderRuntimeEnv, forceRefresh = false): Promise<{ accessToken: string; expiryDateMs: number }> {
  const access = String(creds.access_token || "").trim();
  const refresh = String(creds.refresh_token || "").trim();
  const expiry = Number(creds.expiry_date ?? 0);
  const now = Date.now();
  const safeWindowMs = 90_000;

  if (!forceRefresh && access && (!creds.expiry_date || (Number.isFinite(expiry) && expiry > now + safeWindowMs))) {
    return { accessToken: access, expiryDateMs: expiry };
  }
  if (!refresh) {
    throw new Error("Gemini 未提供 refresh_token，请先在终端重新登录（gemini → Login with Google）");
  }

  const oauth = await resolveGeminiOAuthClientConfigAsync(env);
  if (!oauth) {
    throw new Error(
      "Gemini access_token 已过期，且未能从已安装 CLI 读取 OAuth 客户端配置。" +
      "请在对应运行环境运行 `gemini` 并重新登录以更新 oauth_creds.json，或设置环境变量 " +
      "CODEXFLOW_GEMINI_OAUTH_CLIENT_ID / CODEXFLOW_GEMINI_OAUTH_CLIENT_SECRET 后重试。"
    );
  }
  return refreshAccessTokenAsync(refresh, oauth, 10_000);
}

/**
 * 调用 Code Assist POST 接口。
 */
async function codeAssistPostAsync<T extends object>(
  method: string,
  body: T,
  accessToken: string,
  timeoutMs: number,
  userAgent: string,
): Promise<any> {
  const res = await fetchJsonWithTimeoutAsync(
    methodUrl(method),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessToken}`,
        "User-Agent": userAgent,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
  );
  if (res.ok) return res.data;
  const message =
    String(res.data?.error?.message || res.data?.error || res.raw || "").trim() || `HTTP ${res.status}`;
  throw Object.assign(new Error(`Gemini ${method} 请求失败：HTTP ${res.status} ${message}`), { status: res.status });
}

/**
 * 调用 Code Assist GET 接口（用于轮询 long-running operation）。
 */
async function codeAssistGetAsync(
  url: string,
  accessToken: string,
  timeoutMs: number,
  userAgent: string,
): Promise<any> {
  const res = await fetchJsonWithTimeoutAsync(
    url,
    {
      method: "GET",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessToken}`,
        "User-Agent": userAgent,
      },
    },
    timeoutMs,
  );
  if (res.ok) return res.data;
  const message =
    String(res.data?.error?.message || res.data?.error || res.raw || "").trim() || `HTTP ${res.status}`;
  throw Object.assign(new Error(`Gemini 操作请求失败：HTTP ${res.status} ${message}`), { status: res.status });
}


/**
 * 组装 Code Assist 的 client metadata（尽量保持最小字段以避免后端兼容性问题）。
 */
function coreClientMetadata(projectId?: string): any {
  return {
    ideType: "IDE_UNSPECIFIED",
    platform: "PLATFORM_UNSPECIFIED",
    pluginType: "GEMINI",
    ...(projectId ? { duetProject: projectId } : {}),
  };
}

/**
 * 从 loadCodeAssist 响应中解析默认 tierId（优先 isDefault）。
 */
function getDefaultTierId(loadRes: LoadCodeAssistResponse): string | null {
  const tiers = Array.isArray(loadRes.allowedTiers) ? loadRes.allowedTiers : [];
  const def = tiers.find((t) => t && t.isDefault && t.id);
  if (def?.id) return String(def.id);
  return "legacy-tier";
}

/** 缺少可用项目时，优先保留服务器返回的套餐资格原因。 */
function throwIneligibleOrProjectRequired(loadRes: LoadCodeAssistResponse): never {
  const ineligible = loadRes.ineligibleTiers?.[0];
  if (ineligible) {
    const code = ineligible.reasonCode === "VALIDATION_REQUIRED" ? "GEMINI_ACCOUNT_VALIDATION_REQUIRED" : "GEMINI_TIER_INELIGIBLE";
    throw Object.assign(new Error(`${code}: ${ineligible.reasonMessage || "该账号当前无法使用 Code Assist"}`), { code });
  }
  throw Object.assign(new Error("该账号需要设置 GOOGLE_CLOUD_PROJECT（或 GOOGLE_CLOUD_PROJECT_ID）后才能获取用量"), { code: "project_required" });
}

/**
 * 确保用户已完成 Code Assist onboarding，并返回 projectId/tierId。
 */
async function setupUserProjectAsync(accessToken: string, projectHint: string | undefined, userAgent: string): Promise<{ projectId: string; tierId: string | null }> {
  const loadBody = {
    cloudaicompanionProject: projectHint,
    metadata: coreClientMetadata(projectHint),
  };
  const loadRes = (await codeAssistPostAsync("loadCodeAssist", loadBody, accessToken, 12_000, userAgent)) as LoadCodeAssistResponse;
  if (!loadRes) throw new Error("Gemini loadCodeAssist 未返回账号配置");

  const validationTier = !loadRes.currentTier
    ? loadRes.ineligibleTiers?.find((tier) => tier.reasonCode === "VALIDATION_REQUIRED" && tier.validationUrl)
    : undefined;
  if (validationTier) {
    const code = "GEMINI_ACCOUNT_VALIDATION_REQUIRED";
    throw Object.assign(new Error(`${code}: ${validationTier.reasonMessage || "该账号需要完成验证"}`), { code });
  }

  const currentTierId = loadRes?.currentTier ? String(loadRes.paidTier?.id || loadRes.currentTier.id || "standard-tier") : null;
  const projectFromServer = loadRes?.cloudaicompanionProject ? String(loadRes.cloudaicompanionProject) : null;
  if (currentTierId) {
    if (!projectFromServer) {
      if (projectHint) return { projectId: projectHint, tierId: currentTierId };
      throwIneligibleOrProjectRequired(loadRes);
    }
    return { projectId: projectFromServer, tierId: currentTierId };
  }

  // 未完成 onboarding：选择默认 tier 触发一次 onboard，随后轮询 operation
  const tierId = getDefaultTierId(loadRes);
  if (!tierId) throw Object.assign(new Error("无法确定 Gemini Code Assist Tier"), { code: "tier_unavailable" });

  const onboardBody: any = {
    tierId,
    metadata: coreClientMetadata(projectHint),
  };
  if (tierId !== "free-tier" && tierId !== "FREE") {
    onboardBody.cloudaicompanionProject = projectHint;
    onboardBody.metadata = coreClientMetadata(projectHint);
  } else {
    onboardBody.cloudaicompanionProject = undefined;
    onboardBody.metadata = coreClientMetadata(undefined);
  }

  let op = (await codeAssistPostAsync("onboardUser", onboardBody, accessToken, 20_000, userAgent)) as LongRunningOperationResponse;
  const operationName = op?.name;
  const start = Date.now();
  const maxWaitMs = 60_000;
  while (!op?.done && operationName && Date.now() - start < maxWaitMs) {
    await new Promise((r) => setTimeout(r, 5000));
    op = (await codeAssistGetAsync(operationUrl(operationName), accessToken, 12_000, userAgent)) as LongRunningOperationResponse;
  }
  if (!op?.done) throw new Error("Gemini onboarding 超时，请先在终端完成登录初始化");
  if (op.error) throw new Error(`Gemini onboarding 失败：${op.error.message || op.error.code || "未知错误"}`);

  const fromOp = op?.response?.cloudaicompanionProject?.id ? String(op.response.cloudaicompanionProject.id) : null;
  if (fromOp) return { projectId: fromOp, tierId };
  if (projectHint) return { projectId: projectHint, tierId };
  throwIneligibleOrProjectRequired(loadRes);
}

/** 用本次额度请求的令牌核对邮箱，避免把旧的 google_accounts.json 缓存当作当前身份。 */
async function getVerifiedAccountEmailAsync(accessToken: string): Promise<string | undefined> {
  try {
    const { ok, data } = await fetchJsonWithTimeoutAsync("https://www.googleapis.com/oauth2/v2/userinfo", {
      method: "GET",
      redirect: "error",
      headers: { authorization: `Bearer ${accessToken}` },
    }, 2500);
    if (!ok || data?.verified_email !== true || typeof data.email !== "string") return undefined;
    const email = data.email.trim();
    return /^[^@\s]+@[^@\s]+$/.test(email) ? email : undefined;
  } catch {
    // 身份信息不可用时，仍展示已拿到的额度。
    return undefined;
  }
}

/**
 * 获取 Gemini CLI（Code Assist）用量快照：从本地 oauth_creds.json 刷新 token 后调用 Code Assist retrieveUserQuota。
 */
export async function getGeminiQuotaSnapshotAsync(env: ProviderRuntimeEnv, includeAccountEmail = false): Promise<GeminiQuotaSnapshot> {
  return perfLogger.time("[gemini] quota snapshot", async () => {
    // 用发起时间判断历史读数的新旧，避免耗时较长的邮箱核对颠倒顺序。
    const collectedAt = Date.now();
    const creds = await resolveGeminiOauthCredsAsync(env);
    if (!creds) throw new Error("未找到 Gemini 登录凭据（oauth_creds.json），请在当前运行环境登录后重试。");

    let { accessToken } = await resolveValidAccessTokenAsync(creds, env);
    const userAgent = await resolveGeminiUsageUserAgentAsync(env);
    const projectHint = creds.projectHint;
    let project: { projectId: string; tierId: string | null };
    let quota: any;
    try {
      project = await setupUserProjectAsync(accessToken, projectHint, userAgent);
      quota = await codeAssistPostAsync("retrieveUserQuota", { project: project.projectId }, accessToken, 12_000, userAgent);
    } catch (error) {
      if ((error as { status?: number })?.status !== 401) throw error;
      ({ accessToken } = await resolveValidAccessTokenAsync(creds, env, true));
      project = await setupUserProjectAsync(accessToken, projectHint, userAgent);
      quota = await codeAssistPostAsync("retrieveUserQuota", { project: project.projectId }, accessToken, 12_000, userAgent);
    }
    const { projectId, tierId } = project;
    const buckets = Array.isArray(quota?.buckets) ? (quota.buckets as GeminiQuotaBucket[]) : [];
    const accountEmail = includeAccountEmail ? await getVerifiedAccountEmailAsync(accessToken) : undefined;
    // 接口可能只在内存续期，需对比请求前后的本地登录和计费项目。
    const current = await resolveGeminiOauthCredsAsync(env);
    if (!current || current.access_token !== creds.access_token || current.refresh_token !== creds.refresh_token
      || current.projectHint !== projectHint) throw new Error("Gemini 登录或项目已变化，请刷新额度");
    return {
      providerId: "gemini",
      collectedAt,
      ...(accountEmail ? { accountEmail } : {}),
      projectId: projectId || null,
      tierId,
      buckets,
    };
  });
}
