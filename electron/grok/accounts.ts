// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { quoteShArg } from "../codex/config";
import { accountId, accountStore } from "../providers/accountStore";
import { readOptionalAuthFile, writeFileAtomic } from "../providers/authFile";
import { publishAuthFile } from "../providers/authReplace";
import type { ProviderRuntimeEnv } from "../providers/runtime";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";
import { execInWslAsync, uncToWsl } from "../wsl";
import { probeGrokLogin, runGrokCli } from "./cli";
import { fetchBillingSnapshotAsync, getGrokUsageSnapshotAsync, grokAuthConfig, grokRuntimeId, isXaiOAuthRecord, parseJsonObject, resolveCredentialState, resolveGrokEnvironmentAsync, withGrokLogin, type GrokRuntimeCheck, type GrokUsageSnapshot } from "./usage";

type SavedLogin = { scope: string; auth: Record<string, unknown> };
type GrokAccountItem = { id: string; email?: string; plan?: string; snapshot?: GrokUsageSnapshot; expired?: boolean };

/** 无法确认订阅登录时，避免把文件内容、令牌或底层错误传给界面。 */
function unavailable(): never {
  throw new Error("GROK_ACCOUNT_UNAVAILABLE");
}

/** 认证文件和配置中的表必须是对象，不能把错误类型解释成空登录。 */
function isTable(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
}

/** 官方工具在未登录时也可能正常退出。只提取明确认证成功的个人邮箱。 */
function readLoginEmail(raw: string | null): string | null {
  const result = raw && parseJsonObject(raw);
  if (!result || result.status !== "authenticated" || result.isAuthenticated !== true || !isTable(result.userInfo)) return null;
  const email = result.userInfo.email;
  return typeof email === "string" && email.length <= 254 && /^[^@\s\x00-\x1f\x7f]+@[^@\s\x00-\x1f\x7f]+$/.test(email) ? email : null;
}

/** 只保存单个官方个人登录条目，其他顶层数据留在原文件中。 */
function identify(file: string, login: SavedLogin) {
  const { scope, auth } = login;
  if (!isTable(auth) || !/^https:\/\/auth\.x\.ai(?:::\S+)?$/.test(scope)
    || (auth.oidc_issuer != null && auth.oidc_issuer !== "https://auth.x.ai" && auth.oidc_issuer !== "https://auth.x.ai/")
    || auth.team_id || auth.team_name || auth.api_key) unavailable();
  const state = resolveCredentialState({ [scope]: auth });
  if (state.kind !== "oauth" || state.credential.isTeam) unavailable();
  return { id: accountId("grok", file, scope, state.credential.userId), login, credential: state.credential };
}

/** 仅个人登录需要选定唯一条目。新版服务可以保留多份旧授权，但不能混用未知来源。 */
function readActive(file: string, data: Record<string, unknown>, service = false) {
  let active: ReturnType<typeof identify> | null = null;
  const loginField = /^(api_key|xai_api_key|key|auth_mode|access_token|refresh_token|oidc_issuer|team_id|team_name)$/i;
  for (const [scope, auth] of Object.entries(data)) {
    if (!scope.includes("::") && scope !== "https://auth.x.ai" && !loginField.test(scope)
      && !(isTable(auth) && Object.keys(auth).some(key => loginField.test(key)))) continue;
    if (active || !isTable(auth)) unavailable();
    if (service) {
      if (!isXaiOAuthRecord(scope, auth)) unavailable();
      continue;
    }
    active = identify(file, { scope, auth });
  }
  return active;
}

/** 每次操作重新定位实际文件，拒绝跨发行版、远程共享路径或链接文件。 */
async function readLocalState(env: ProviderRuntimeEnv, isCurrent: GrokRuntimeCheck | undefined, expected?: string | null, nativeEnv?: NodeJS.ProcessEnv) {
  try {
    const { home, authPath, hasEnv, hasGrokOrCursorKey, official, external } = await resolveGrokEnvironmentAsync(env, nativeEnv);
    if (!home || !authPath || !official || external || hasGrokOrCursorKey || await hasEnv("XAI_API_KEY")) unavailable();
    let distro = env.distro;
    for (const dir of [home, authPath]) {
      if (!path.isAbsolute(dir) || /[\r\n\0]/.test(dir)) unavailable();
      if (env.terminal === "wsl") {
        const mapped = uncToWsl(dir);
        if (!mapped || (distro && mapped.distro !== distro)) unavailable();
        distro = mapped.distro;
      } else if (/^[\\/]{2}/.test(dir) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(dir))) unavailable();
    }
    const file = path.normalize(authPath);
    const stat = await lstat(file).catch(error => {
      if (error.code !== "ENOENT") unavailable();
      return null;
    });
    if (stat && (!stat.isFile() || stat.nlink > 1)) unavailable();
    const [config, original] = await Promise.all([readOptionalAuthFile(path.join(home, "config.toml")), readOptionalAuthFile(file)]);
    const { key, envKey, custom } = grokAuthConfig(config);
    if (key || envKey || custom) unavailable();
    const data = original === null ? {} : parseJsonObject(original.toString("utf8"));
    if (!data) unavailable();
    // 新版服务可与旧登录共存。仅生成本次登录核对标识，绝不把旧账号当成当前账号覆盖。
    const state = resolveCredentialState(data);
    const service = state.kind === "service";
    if (state.kind === "unknown" || state.kind === "api-key") unavailable();
    const { "cursor::session": _cursor, ...rest } = data;
    const active = readActive(file, rest, service);
    const current = service ? accountId("grok-service", file, state.token) : active?.id ?? null;
    if (expected !== undefined && current !== expected) unavailable();
    if (isCurrent && !await isCurrent()) unavailable();
    return { home, file, original, data, active, current, service, store: accountStore<SavedLogin>("grok", file) };
  } catch {
    unavailable();
  }
}

/** 旧授权可能只是升级残留。核对期间凭据或运行环境变化时，不能同步备份或继续操作。 */
async function readState(env: ProviderRuntimeEnv, isCurrent: GrokRuntimeCheck | undefined, expected?: string | null, nativeEnv?: NodeJS.ProcessEnv) {
  const state = await readLocalState(env, isCurrent, undefined, nativeEnv);
  const { home, file, original } = state;
  let reauth = false;
  if (!state.service && (state.active || state.store.list().length)) {
    /** 探测帮助和身份均可能等待数秒，重新读取同一文件再使用结果。 */
    async function checkSource() {
      const latest = await readLocalState(env, isCurrent, state.current);
      if (latest.home !== home || latest.file !== file || !isDeepStrictEqual(latest.original, original)) unavailable();
    }
    const status = await probeGrokLogin(env, home, file, checkSource);
    if (status === "unknown") unavailable();
    await checkSource();
    reauth = status === "signedOut";
  }
  const current = reauth ? null : state.current;
  if (expected !== undefined && current !== expected) {
    if (reauth) throw new Error("GROK_ACCOUNT_REAUTH");
    unavailable();
  }
  return { ...state, current, active: reauth ? null : state.active, reauth };
}

/** 登录窗口只保留文件摘要，令牌轮换或从无到有都需要重新备份。 */
function fingerprint(data: Buffer | null) {
  return data === null ? null : createHash("sha256").update(data).digest("hex");
}

/** 清缓存不走登录队列，必须从磁盘确认原账号可恢复、目标凭据未被替换。 */
function assertSavedLogins(state: Awaited<ReturnType<typeof readState>>, target?: { id: string; login: SavedLogin }) {
  if (!state.active && !target) return;
  const entries = state.store.list();
  for (const account of [state.active, target]) {
    if (account && !isDeepStrictEqual(entries.find(entry => entry.id === account.id)?.value, account.login)) unavailable();
  }
}

/** 每次尝试启动和 WSL 放行前都排队核对，Windows 子进程继承刚检查过的同一份环境。 */
function prepareLogin(env: ProviderRuntimeEnv, isCurrent: GrokRuntimeCheck | undefined, home: string, file: string,
  expected: string | null, digest: string | null) {
  return {
    env, home, file,
    /** 核对和启动之间不再等待其他账号操作。 */
    run<T>(launch: (environment?: NodeJS.ProcessEnv) => Promise<T>) {
      return withGrokLogin(async () => {
        const environment = env.terminal === "wsl" ? undefined : { ...await refreshWindowsEnvironment(process.env, true) };
        const latest = await readState(env, isCurrent, expected, environment);
        if (latest.home !== home || latest.file !== file || fingerprint(latest.original) !== digest) unavailable();
        assertSavedLogins(latest);
        // 默认目录也要固定，避免外壳和应用按不同的主目录推导登录文件。
        if (environment) {
          for (const key of Object.keys(environment)) {
            if (/^(GROK_HOME|GROK_AUTH_PATH)$/i.test(key)) delete environment[key];
          }
          Object.assign(environment, { GROK_HOME: home, GROK_AUTH_PATH: file });
        }
        return launch(environment);
      });
    },
  };
}

export type GrokLogin = ReturnType<typeof prepareLogin>;

/** 以每份已保存登录独立查询，网络失败可继续展示账号，不复用当前账号的缓存。 */
async function describeAccount(file: string, id: string, login: SavedLogin): Promise<GrokAccountItem> {
  const account = identify(file, login);
  if (account.id !== id) unavailable();
  const item: GrokAccountItem = { id, email: account.credential.email || undefined };
  try {
    item.snapshot = await fetchBillingSnapshotAsync(account.credential);
    item.plan = item.snapshot.subscriptionTier || undefined;
  } catch (error) {
    if (error instanceof Error && error.message === "GROK_USAGE_AUTH_EXPIRED" && !account.credential.canRefresh) item.expired = true;
  }
  return item;
}

/** 只在用户确认切换且旧令牌被拒时，用私有临时目录续期，避免更改正在使用的登录。 */
async function verifySaved(env: ProviderRuntimeEnv, state: Awaited<ReturnType<typeof readState>>, next: ReturnType<typeof identify>, checkSource: () => Promise<void>) {
  try {
    await fetchBillingSnapshotAsync(next.credential);
    return next.login;
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "GROK_USAGE_AUTH_EXPIRED") throw error;
    if (!next.credential.canRefresh) throw new Error("GROK_ACCOUNT_REAUTH");
  }
  await checkSource();
  await mkdir(state.home, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(state.home, ".cf-login-"));
  const file = path.join(dir, "auth.json");
  try {
    if (env.terminal === "wsl") {
      const mapped = uncToWsl(dir);
      if (!mapped || await execInWslAsync(mapped.distro, "chmod 700 -- " + quoteShArg(mapped.wslPath), { timeoutMs: 5000 }) === null) unavailable();
    }
    await writeFileAtomic(file, JSON.stringify({ [next.login.scope]: next.login.auth }), null);
    await runGrokCli(env, "refresh", dir, file, checkSource);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink > 1) unavailable();
    const data = parseJsonObject((await readOptionalAuthFile(file))?.toString("utf8") ?? "");
    const refreshed = data && readActive(state.file, data);
    if (!refreshed || refreshed.id !== next.id || refreshed.credential.token === next.credential.token)
      throw new Error("GROK_ACCOUNT_REAUTH");
    // 确认仍在同一登录环境后保存轮换的凭据，后续计费接口暂时离线也能恢复。
    await checkSource();
    state.store.save(next.id, refreshed.login);
    await fetchBillingSnapshotAsync(refreshed.credential);
    return refreshed.login;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 });
  }
}

/** 供主进程在当前引擎运行环境内管理订阅，接口不返回任何登录凭据。 */
export function grokAccounts(env: ProviderRuntimeEnv, isCurrent?: GrokRuntimeCheck) {
  /** 同一份登录文件也可能由不同目录或终端共用，写操作必须匹配页面确认的来源。 */
  async function readConfirmed(expected: string | null, runtimeId: string) {
    const state = await readState(env, isCurrent, expected);
    if (runtimeId !== grokRuntimeId(env, state.home, state.file)) unavailable();
    return state;
  }

  /** 只更新原先已保存的账号，不因查看用量或官方工具续期而新增备份。 */
  function syncSaved(expected?: string, expectedHome?: string) {
    return withGrokLogin(async () => {
      const { current, active, store, file, home, service, reauth } = await readState(env, isCurrent, expected);
      if (expectedHome !== undefined && home !== expectedHome) unavailable();
      if (service || reauth) return { current, currentEmail: null, file, home, others: [], service };
      const entries = store.list();
      if (active && entries.some(item => item.id === current)) store.save(active.id, active.login);
      return { current, currentEmail: active?.credential.email ?? null, file, home, others: entries.filter(item => item.id !== current), service };
    });
  }

  return {
    /** 续期时同步本机备份，实时查询不依赖系统密钥库。 */
    usage: () => getGrokUsageSnapshotAsync(env, async (id, home) => { await syncSaved(id, home); }, isCurrent),

    /** 用各自的登录查询其他账号，服务用量不推断个人身份。 */
    async list() {
      const { current, currentEmail, file, home, others, service } = await syncSaved();
      const runtimeId = grokRuntimeId(env, home, file);
      if (service) {
        /** 帮助探测和查询身份期间都可能换号或新增密钥。 */
        async function checkService() {
          const latest = await readLocalState(env, isCurrent, current);
          if (!latest.service || latest.home !== home || latest.file !== file) unavailable();
        }
        const raw = await runGrokCli(env, "whoami", home, file, checkService);
        await checkService();
        return { current, currentEmail: readLoginEmail(raw ?? null), items: [], service, runtimeId };
      }
      const items = await Promise.all(others.map(item => describeAccount(file, item.id, item.value)));
      if (others.length) {
        const latest = await readLocalState(env, isCurrent, current);
        if (latest.home !== home || latest.file !== file) unavailable();
      }
      return { current, currentEmail, items, runtimeId };
    },

    /** 仅在明确请求登录时保存当前账号，无法安全保存就停止登录。 */
    beforeLogin(expected: string | null, runtimeId: string) {
      return withGrokLogin(async () => {
        const { active, store, home, file, original, service } = await readConfirmed(expected, runtimeId);
        if (!service && active) store.save(active.id, active.login);
        return prepareLogin(env, isCurrent, home, file, expected, fingerprint(original));
      });
    },

    /** 先验证目标仍可用，再复核当前环境和身份，仅替换当前登录对应的条目。 */
    apply(id: string, expected: string | null, runtimeId: string) {
      return withGrokLogin(async () => {
        const state = await readConfirmed(expected, runtimeId);
        if (state.reauth) throw new Error("GROK_ACCOUNT_REAUTH");
        if (state.service) unavailable();
        const saved = state.store.get(id);
        if (!saved || id === state.current) unavailable();
        const next = identify(state.file, saved);
        if (next.id !== id || (state.active && state.active.login.scope !== saved.scope)) unavailable();
        if (state.active) state.store.save(state.active.id, state.active.login);
        const { file, home, data, original } = state;
        /** 等待计费或官方工具时，发行版、登录目录和同一用户的凭据都可能变化。 */
        async function checkSource(login = next.login) {
          const latest = await readLocalState(env, isCurrent, expected);
          if (latest.service || latest.home !== home || latest.file !== file
            || (original === null ? latest.original !== null : !latest.original?.equals(original))) unavailable();
          assertSavedLogins(state, { id, login });
        }
        const verifiedLogin = await verifySaved(env, state, next, checkSource);
        if (!original) {
          await checkSource(verifiedLogin);
          await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        }
        const updated = Buffer.from(JSON.stringify({ ...data, [verifiedLogin.scope]: verifiedLogin.auth }, null, 2));
        await publishAuthFile("grok", file, updated, original, () => checkSource(verifiedLogin)).catch(unavailable);
        try {
          const verified = await readState(env, isCurrent, id);
          if (verified.file !== file || verified.home !== home) unavailable();
          assertSavedLogins(state, { id, login: verifiedLogin });
        } catch {
          await publishAuthFile("grok", file, original, updated).catch(unavailable);
          throw new Error("GROK_ACCOUNT_RESTORED");
        }
      });
    },

    /** 移除已保存的非当前账号，不触发引擎退出。 */
    remove(id: string, expected: string | null, runtimeId: string) {
      return withGrokLogin(async () => {
        const { current, store, service, reauth } = await readConfirmed(expected, runtimeId);
        if (service || reauth || id === current || !store.get(id)) unavailable();
        store.remove(id);
      });
    },
  };
}
