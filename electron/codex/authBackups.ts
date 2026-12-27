// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { app, safeStorage } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readOptionalAuthFile, writeFileAtomic } from "../providers/authFile";
import { publishAuthFile } from "../providers/authReplace";
import { assertCodexLoginPolicy, assertSingleCodexSession } from "../providers/usageAuth";
import { CodexAccountReadError, fetchCodexUsageWithToken, type CodexAccountInfo, type CodexRateLimitSnapshot } from "./bridge";
import type { CodexActionRuntime } from "./authPath";
export { resolveCodexAuthJsonPathAsync } from "./authPath";

export type CodexAccountStatusKey = "signed_in" | "signed_out";

export type CodexAuthBackupItem = {
  id: string;
  createdAt: number;
  updatedAt: number;
  runtimeKey: string;
  signature: string;
  status: CodexAccountStatusKey;
  accountId: string | null;
  userId: string | null;
  email: string | null;
  plan: string | null;
  reason: string;
};

type CodexAuthBackupMeta = CodexAuthBackupItem & {
  version: 1;
};

/**
 * 生成一个稳定的“账号状态”键：仅用于识别与比对，不参与 UI 文案。
 */
export function resolveCodexAccountStatusKey(info: CodexAccountInfo | null | undefined): CodexAccountStatusKey {
  const accountId = String(info?.accountId || "").trim();
  const userId = String(info?.userId || "").trim();
  const email = String(info?.email || "").trim();
  return (accountId || userId || email) ? "signed_in" : "signed_out";
}

/**
 * 生成“账号身份签名”：用于识别账号变化与备份去重。
 * 说明：
 * - 旧版本仅使用 accountId，部分环境下可能无法区分不同账号；
 * - 同时保留用户与工作区身份，避免同一用户在多个工作区的备份互相覆盖。
 */
export function resolveCodexAccountSignature(info: CodexAccountInfo | null | undefined): {
  status: CodexAccountStatusKey;
  accountId: string | null;
  signature: string;
} {
  const status = resolveCodexAccountStatusKey(info);
  const accountId = status === "signed_in" ? String(info?.accountId || "").trim() || null : null;
  const userId = status === "signed_in" ? String(info?.userId || "").trim() || null : null;
  const email = status === "signed_in" ? String(info?.email || "").trim().toLowerCase() || null : null;
  const identity = [userId || email || "", accountId || ""].join("|");
  const signature = `v3|${status}|${identity}`;
  return { status, accountId, signature };
}

/**
 * 校验备份 ID：避免渲染层注入任意路径读写。
 */
export function isSafeAuthBackupId(id: string): boolean {
  const s = String(id || "").trim().toLowerCase();
  return /^[a-f0-9]{12,64}$/.test(s);
}

/**
 * 获取 CodexFlow 用户数据目录（失败则回退到 ~/.codexflow）。
 */
function getUserDataDir(): string {
  try {
    const p = app.getPath("userData");
    return p || path.join(os.homedir(), ".codexflow");
  } catch {
    return path.join(os.homedir(), ".codexflow");
  }
}

/**
 * 获取 auth.json 备份根目录（全局共享，不随运行环境隔离）。
 */
function getBackupDir(_runtimeKey: string): string {
  return path.join(getUserDataDir(), "codex-auth-backups");
}

const BACKUP_UNAVAILABLE = "保存当前账号失败，未切换账号";
const BACKUP_EXPIRED = "备份账号已过期，请重新登录";

/** 系统密钥库未就绪或仅提供弱保护时，禁止退回明文。 */
function requireBackupEncryption(): void {
  if (!safeStorage.isEncryptionAvailable()
    || (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"))
    throw new Error(BACKUP_UNAVAILABLE);
}

/** 旧版是原始登录对象，新版仅存密文字符串。只读查询不会触发迁移。 */
function openBackup(stored: Buffer) {
  requireBackupEncryption();
  const text = stored.toString("utf8").trim();
  if (text.startsWith("{")) return { content: stored, migrate: true };
  const encoded = JSON.parse(text);
  if (typeof encoded !== "string" || !encoded) throw new Error(BACKUP_UNAVAILABLE);
  const result = safeStorage.decryptString(Buffer.from(encoded, "base64"));
  return { content: Buffer.from(result, "utf8"), migrate: false };
}

/** 只对应用自己的备份加密。临时文件也只写密文，替换前比对上次读取的原始字节。 */
async function writeBackup(file: string, content: Buffer, expected: Buffer | null): Promise<Buffer> {
  requireBackupEncryption();
  const sealed = safeStorage.encryptString(content.toString("utf8"));
  if (!sealed.length) throw new Error(BACKUP_UNAVAILABLE);
  const stored = Buffer.from(JSON.stringify(sealed.toString("base64")), "utf8");
  await writeFileAtomic(file, stored, expected);
  return stored;
}

/**
 * 将签名映射为备份文件 ID（稳定且尽量短）。
 */
function backupIdFromSignature(signature: string, secondary = false): string {
  return createHash("sha256").update(secondary ? "recovery|" + signature : signature, "utf8").digest("hex").slice(0, 16);
}

type AuthIdentity = {
  accountId: string | null;
  userId?: string | null;
  email?: string | null;
};

export type CodexBeforeLoginRequest = { expected: CodexAccountInfo | null; runtimeId?: string };
export type CodexSwitchRequest = CodexBeforeLoginRequest & { id: string };

/** 当前登录、已保存的备份和新授权都在读取身份前排除多会话文件。 */
function parseSingleAuth(content: Buffer) {
  const auth = JSON.parse(content.toString("utf8").replace(/^\uFEFF/, ""));
  assertSingleCodexSession(auth?.other_sessions);
  return auth;
}

/** 只接受明确的空登录；未知字段、损坏的 JSON、残留密钥或令牌一律保留。 */
function isEmptyAuthFile(content: Buffer | null): boolean {
  if (!content || !content.toString("utf8").trim()) return true;
  try {
    const raw = parseSingleAuth(content);
    return !!raw && typeof raw === "object" && !Array.isArray(raw)
      && Object.entries(raw).every(([key, value]) => key === "other_sessions"
        || (["auth_mode", "OPENAI_API_KEY", "tokens", "last_refresh"].includes(key) && value === null));
  } catch {
    return false;
  }
}

/** 令牌声明只用于本地身份比对，是否有效由额度服务校验。 */
function readTokenClaims(token: unknown) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try { return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")); } catch { return null; }
}

/** 从单个令牌提取身份字段，缺失的字段交给其他来源补齐。 */
function tokenIdentity(claims: ReturnType<typeof readTokenClaims>): AuthIdentity {
  const auth = claims?.["https://api.openai.com/auth"];
  return {
    accountId: auth?.chatgpt_account_id || null,
    userId: auth?.chatgpt_user_id || auth?.user_id || null,
    email: claims?.email || claims?.["https://api.openai.com/profile"]?.email || null,
  };
}

/** 核对文件、两份令牌和预期账号，保留访问令牌自身的身份供只读额度查询复核。 */
function readVerifiedAuthContent(content: Buffer, expected: AuthIdentity) {
  const raw = parseSingleAuth(content);
  if (!raw || typeof raw !== "object" || !raw.tokens
    || (raw.auth_mode && !["chatgpt", "chatgptAuthTokens"].includes(raw.auth_mode))
    || raw.OPENAI_API_KEY)
    throw new Error("认证文件不是可备份的 ChatGPT 登录凭据");

  const accessToken = raw.tokens.access_token;
  if (typeof accessToken !== "string" || !accessToken.trim())
    throw new Error("无法确认认证文件的账号身份，未写入备份或覆盖当前凭据");
  const accessClaims = readTokenClaims(accessToken);
  const accessIdentity = tokenIdentity(accessClaims);
  const idIdentity = tokenIdentity(readTokenClaims(raw.tokens.id_token));
  const actual = {
    accountId: raw.tokens.account_id || accessIdentity.accountId || idIdentity.accountId || null,
    userId: accessIdentity.userId || idIdentity.userId || null,
    email: accessIdentity.email || idIdentity.email || null,
  };
  for (const fields of [accessIdentity, idIdentity]) {
    if (fields.accountId || fields.userId || fields.email) assertAuthIdentityMatches(actual, fields);
  }
  assertAuthIdentityMatches(actual, expected);
  const identity: AuthIdentity = { ...actual, email: actual.email || expected.email || null };
  const canRefresh = typeof raw.tokens.refresh_token === "string" && !!raw.tokens.refresh_token.trim();
  const accessExpired = Number.isFinite(accessClaims?.exp) && accessClaims.exp * 1000 <= Date.now();
  return { identity, accessToken, accessIdentity, accessExpired, canRefresh };
}

/** 保存和切换只使用身份字段，避免令牌被带入元信息。 */
function assertAuthContentMatchesAccount(content: Buffer, expected: AuthIdentity): AuthIdentity {
  return readVerifiedAuthContent(content, expected).identity;
}

/** 所有可比对字段都要一致，不能用相同邮箱掩盖不同的工作区。 */
function assertAuthIdentityMatches(actual: AuthIdentity, expected: AuthIdentity): void {
  let matched = false;
  for (const key of ["accountId", "userId", "email"] as const) {
    const requested = String(expected[key] || "").trim();
    if (!requested) continue;
    const found = String(actual[key] || "").trim();
    // 身份 ID 可严格比对；令牌未携带邮箱时以身份 ID 为准。
    if (key === "email" && !found && matched) continue;
    if ((key === "email" ? found.toLowerCase() : found) !== (key === "email" ? requested.toLowerCase() : requested))
      throw new Error("认证文件的账号已变化，未写入备份或覆盖当前凭据，请刷新后重试");
    matched = true;
  }
  if (!matched)
    throw new Error("无法确认认证文件的账号身份，未写入备份或覆盖当前凭据");
}

/**
 * 仅更新指定签名的备份 meta（不重写 auth 文件），用于补齐套餐/邮箱等字段。
 * - 若 auth 备份不存在则返回错误（调用方可降级为 full upsert）。
 */
export async function upsertCodexAuthBackupMetaOnlyAsync(args: {
  secondary?: boolean;
  runtimeKey: string;
  signature: string;
  status: CodexAccountStatusKey;
  accountId: string | null;
  userId?: string | null;
  email?: string | null;
  plan?: string | null;
  reason?: string;
  /** 是否更新时间戳（默认 false，避免仅补齐字段就影响排序） */
  touchUpdatedAt?: boolean;
}): Promise<{ ok: true; item: CodexAuthBackupItem } | { ok: false; error: string }> {
  try {
    const runtimeKey = String(args.runtimeKey || "").trim();
    if (!runtimeKey) return { ok: false, error: "missing runtimeKey" };
    const signature = String(args.signature || "").trim();
    if (!signature) return { ok: false, error: "missing signature" };

    const id = backupIdFromSignature(signature, args.secondary);
    const { authPath, metaPath } = resolveBackupPaths(runtimeKey, id);
    if (!fs.existsSync(authPath)) return { ok: false, error: "backup auth not found" };

    const prev = normalizeMeta(await readJsonSafe(metaPath));
    const now = Date.now();
    const createdAt = prev?.createdAt ?? now;
    const updatedAt = args.touchUpdatedAt ? now : (prev?.updatedAt ?? now);
    const reason = String(args.reason || prev?.reason || "").trim() || "unknown";
    const status: CodexAccountStatusKey = args.status === "signed_in" ? "signed_in" : "signed_out";
    const accountId = args.accountId ? String(args.accountId).trim() || null : null;
    const userId = args.userId != null ? String(args.userId || "").trim() || null : (prev?.userId ?? null);
    const email = args.email != null ? String(args.email || "").trim() || null : (prev?.email ?? null);
    const plan = args.plan != null ? String(args.plan || "").trim() || null : (prev?.plan ?? null);

    const next: CodexAuthBackupMeta = {
      version: 1,
      id,
      createdAt,
      updatedAt,
      runtimeKey,
      signature,
      status,
      accountId,
      userId,
      email,
      plan,
      reason,
    };

    // 若不触碰时间戳且内容无变化，则直接返回，避免无意义写盘
    if (!args.touchUpdatedAt && prev) {
      const same =
        prev.signature === next.signature &&
        prev.status === next.status &&
        (prev.accountId ?? null) === (next.accountId ?? null) &&
        (prev.userId ?? null) === (next.userId ?? null) &&
        (prev.email ?? null) === (next.email ?? null) &&
        (prev.plan ?? null) === (next.plan ?? null) &&
        (prev.reason ?? "") === (next.reason ?? "") &&
        prev.createdAt === next.createdAt &&
        prev.updatedAt === next.updatedAt;
      if (same) return { ok: true, item: prev };
    }

    await writeFileAtomic(metaPath, Buffer.from(JSON.stringify(next, null, 2), "utf8"));
    return { ok: true, item: next };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
}

/**
 * 安全读取 JSON（失败返回 null）。
 */
async function readJsonSafe(filePath: string): Promise<any | null> {
  try {
    const text = await fsp.readFile(filePath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, "") || "null");
  } catch {
    return null;
  }
}

/**
 * 解析并规范化备份 meta（失败返回 null）。
 */
function normalizeMeta(raw: any): CodexAuthBackupMeta | null {
  try {
    if (!raw || typeof raw !== "object") return null;
    if (raw.version !== 1) return null;
    const id = String(raw.id || "").trim().toLowerCase();
    if (!isSafeAuthBackupId(id)) return null;
    const createdAt = Number(raw.createdAt);
    const updatedAt = Number(raw.updatedAt);
    if (!Number.isFinite(createdAt) || createdAt <= 0) return null;
    if (!Number.isFinite(updatedAt) || updatedAt <= 0) return null;
    const runtimeKey = String(raw.runtimeKey || "").trim();
    const signature = String(raw.signature || "").trim();
    const status: CodexAccountStatusKey = raw.status === "signed_in" ? "signed_in" : "signed_out";
    const accountId = raw.accountId != null ? String(raw.accountId || "").trim() || null : null;
    const userId = raw.userId != null ? String(raw.userId || "").trim() || null : null;
    const email = raw.email != null ? String(raw.email || "").trim() || null : null;
    const plan = raw.plan != null ? String(raw.plan || "").trim() || null : null;
    const reason = String(raw.reason || "").trim() || "unknown";
    return {
      version: 1,
      id,
      createdAt,
      updatedAt,
      runtimeKey,
      signature,
      status,
      accountId,
      userId,
      email,
      plan,
      reason,
    };
  } catch {
    return null;
  }
}

/**
 * 返回备份文件路径（auth/meta）。
 */
function resolveBackupPaths(runtimeKey: string, id: string) {
  const dir = getBackupDir(runtimeKey);
  const safeId = String(id || "").trim().toLowerCase();
  return {
    authPath: path.join(dir, `auth.${safeId}.json`),
    metaPath: path.join(dir, `meta.${safeId}.json`),
    deletedPath: path.join(dir, `deleted.${safeId}`),
  };
}

/**
 * 枚举全局 auth.json 备份列表（按更新时间倒序）。
 */
export async function listCodexAuthBackupsAsync(runtimeKey: string): Promise<CodexAuthBackupItem[]> {
  const dir = getBackupDir(runtimeKey);
  try {
    if (!fs.existsSync(dir)) return [];
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const metas = entries
      .filter((e) => e.isFile() && /^meta\.[a-f0-9]{12,64}\.json$/i.test(e.name))
      .map((e) => path.join(dir, e.name));

    const items: CodexAuthBackupItem[] = [];
    for (const metaPath of metas) {
      const raw = await readJsonSafe(metaPath);
      const meta = normalizeMeta(raw);
      if (!meta) continue;
      const { authPath, deletedPath } = resolveBackupPaths(runtimeKey, meta.id);
      if (!fs.existsSync(authPath)) continue;
      // 删除失败留下的文件只允许用户再次清理，不能再查询或切换。
      items.push(fs.existsSync(deletedPath) ? { ...meta, status: "signed_out" } : meta);
    }

    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

// 让删除、自动刷新和手动保存按顺序完成，防止刷新把已删除的备份重新写回来。
let pendingBackupUpdate = Promise.resolve();

/** 只串行化很短的本地备份操作，失败时不影响下一次操作。 */
function queueBackupUpdate<T>(update: () => Promise<T>): Promise<T> {
  const result = pendingBackupUpdate.then(update);
  pendingBackupUpdate = result.then(() => {}, () => {});
  return result;
}

type SaveAuthBackupArgs = {
  runtimeKey: string;
  authJsonPath: string;
  signature: string;
  status: CodexAccountStatusKey;
  accountId: string | null;
  userId?: string | null;
  email?: string | null;
  plan?: string | null;
  reason: string;
  /** 日常刷新时提供，关闭记录后只能同步已有备份。手动切换不受此开关影响。 */
  autoRecord?: () => boolean;
  /** 排队期间可能切换了终端环境，写入前再次确认来源。 */
  isCurrentRuntime?: () => boolean | Promise<boolean>;
};

/** 同一签名只保留最近一次备份，保存前重新检查记录开关和删除标记。 */
export function upsertCodexAuthBackupAsync(args: SaveAuthBackupArgs) {
  return queueBackupUpdate(() => saveAuthBackup(args));
}

/** 凭据变化才写认证文件，纯套餐或邮箱变化只更新元信息。 */
async function saveAuthBackup(args: SaveAuthBackupArgs): Promise<{ ok: true; item: CodexAuthBackupItem } | { ok: false; error: string }> {
  try {
    const runtimeKey = String(args.runtimeKey || "").trim();
    if (!runtimeKey) return { ok: false, error: "missing runtimeKey" };
    const authJsonPath = String(args.authJsonPath || "").trim();
    if (!authJsonPath) return { ok: false, error: "missing authJsonPath" };
    if (!args.signature.trim()) return { ok: false, error: "missing signature" };
    if (args.autoRecord && !args.autoRecord() && !fs.existsSync(getBackupDir(runtimeKey)))
      return { ok: false, error: "未启用账号记录" };
    const content = await fsp.readFile(authJsonPath);
    const verified = readVerifiedAuthContent(content, args);
    const { identity } = verified;
    const signature = resolveCodexAccountSignature({
      accountId: identity.accountId, userId: identity.userId ?? null, email: identity.email ?? null, plan: args.plan ?? null,
    }).signature;
    let { authPath, deletedPath } = resolveBackupPaths(runtimeKey, backupIdFromSignature(signature));
    let stored = await readOptionalAuthFile(authPath);
    let previous = stored && openBackup(stored);
    // 同一账号可能在另一环境仍有可用登录。只有原文件与已有备份不同时才另存一份。
    const secondary = args.reason === "recovery" && !!previous && !previous.content.equals(content);
    if (secondary) {
      ({ authPath, deletedPath } = resolveBackupPaths(runtimeKey, backupIdFromSignature(signature, true)));
      stored = await readOptionalAuthFile(authPath);
      previous = stored && openBackup(stored);
    }
    if (args.isCurrentRuntime && !await args.isCurrentRuntime())
      return { ok: false, error: "运行环境已变更，请刷新账号" };
    const deleted = fs.existsSync(deletedPath);
    if (args.autoRecord && (switchingCodexAccount || deleted || (!stored && !args.autoRecord())))
      return { ok: false, error: "已跳过自动记录" };
    if (previous) assertAuthContentMatchesAccount(previous.content, { ...identity, email: identity.userId ? null : identity.email });
    const changed = !previous?.content.equals(content);
    // 跨环境共用备份。查询进程仍能返回身份时，本地凭据也可能已经失效。
    if (changed && previous && args.reason !== "recovery" && await cannotRestoreLogin(authPath, verified))
      return { ok: false, error: BACKUP_UNAVAILABLE };
    if (changed || previous?.migrate) {
      if (!stored) await fsp.mkdir(path.dirname(authPath), { recursive: true, mode: 0o700 });
      await writeBackup(authPath, content, stored);
    }
    const saved = await upsertCodexAuthBackupMetaOnlyAsync({
      ...args, ...identity, signature, secondary, touchUpdatedAt: changed,
      reason: changed || !args.autoRecord ? args.reason : undefined,
    });
    if (saved.ok && deleted) await fsp.unlink(deletedPath);
    return saved;
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
}

/** 切换前保存现有凭据；无法确认身份或备份失败时阻止覆盖。 */
export async function preserveCodexAuthBeforeSwitchAsync(args: {
  runtimeKey: string;
  authJsonPath: string;
  localOnly?: boolean;
  isCurrentRuntime?: SaveAuthBackupArgs["isCurrentRuntime"];
  getAccountInfo: () => Promise<CodexAccountInfo>;
}): Promise<AuthActionResult> {
  try {
    if (!String(args.authJsonPath || "").trim()) return { ok: false, error: "缺少认证文件路径" };
    try {
      await fsp.stat(args.authJsonPath);
    } catch (error: any) {
      if (error?.code === "ENOENT") return { ok: true };
      throw error;
    }
    const info = await args.getAccountInfo();
    const identity = resolveCodexAccountSignature(info);
    if (identity.status !== "signed_in")
      return { ok: false, error: "无法确认现有认证文件的账号，未覆盖当前凭据" };
    const saved = await upsertCodexAuthBackupAsync({
      runtimeKey: args.runtimeKey,
      authJsonPath: args.authJsonPath,
      isCurrentRuntime: args.isCurrentRuntime,
      ...identity,
      userId: info.userId,
      email: info.email,
      plan: info.plan,
      reason: args.localOnly ? "recovery" : "before-switch",
    });
    if (!saved.ok) return saved;
    return args.localOnly ? { ok: true, recoveryId: saved.item.id } : { ok: true };
  } catch (error) {
    return { ok: false, error: `保存当前账号失败，未切换账号：${String(error)}` };
  }
}

/**
 * 获取单个备份 meta（用于切换后同步更新 settings 等场景）。
 */
export async function readCodexAuthBackupMetaAsync(runtimeKey: string, id: string): Promise<CodexAuthBackupItem | null> {
  try {
    if (!isSafeAuthBackupId(id)) return null;
    const { metaPath, authPath, deletedPath } = resolveBackupPaths(runtimeKey, id);
    if (!fs.existsSync(metaPath) || !fs.existsSync(authPath) || fs.existsSync(deletedPath)) return null;
    const raw = await readJsonSafe(metaPath);
    const meta = normalizeMeta(raw);
    return meta;
  } catch {
    return null;
  }
}

// 标记落盘失败时，本次运行仍不能恢复被拒绝的令牌。
const rejectedTokens = new Set<string>();
const AUTH_BACKUP_FILE = /^auth\.[a-f0-9]{12,64}\.json$/i;
type BackupUsage = { snapshot?: CodexRateLimitSnapshot; expired?: boolean };
const pendingUsage = new Map<string, Promise<BackupUsage>>();
// 文件各自核对身份与续期能力，只有同一访问令牌才共享网络请求。
const pendingTokenUsage = new Map<string, ReturnType<typeof queryBackupUsage>>();
let switchingMarker: string | undefined;

/** 旧签名和新签名可能共用令牌，拒绝记录不能依赖文件名、密文或刷新时间。 */
function rejectionMarker(authPath: string, token: string): string {
  return path.join(path.dirname(authPath), "rejected." + createHash("sha256").update(token).digest("hex"));
}

/** 标记仅读取存在状态，读取错误时不能当作令牌有效。 */
async function isRejectedToken(marker: string): Promise<boolean> {
  return rejectedTokens.has(marker) || await readOptionalAuthFile(marker) !== null;
}

/** 仅在令牌明确失效且无法续期时，认定这份登录不能恢复。 */
async function cannotRestoreLogin(authPath: string, verified: ReturnType<typeof readVerifiedAuthContent>) {
  return !verified.canRefresh && (verified.accessExpired || await isRejectedToken(rejectionMarker(authPath, verified.accessToken)));
}

/** 先阻止仍在读文件的副本再发请求，再等同一令牌已发出的查询完成。 */
async function checkSwitchToken(marker: string): Promise<boolean> {
  switchingMarker = marker;
  await pendingTokenUsage.get(marker);
  return isRejectedToken(marker);
}

/** 只有明确的 401 才写入拒绝记录，限流或断网时保留原有离线切换行为。 */
async function queryBackupUsage(authPath: string, token: string, accountId: string | null) {
  const marker = rejectionMarker(authPath, token);
  if (await isRejectedToken(marker)) return null;
  const snapshot = await fetchCodexUsageWithToken(token, accountId).catch(() => undefined);
  if (snapshot === null) {
    rejectedTokens.add(marker);
    await queueBackupUpdate(async () => {
      // 查询中的旧副本可能已被删除，其他副本仍可能使用该令牌。
      if (fs.existsSync(authPath) || (await fsp.readdir(path.dirname(authPath)).catch(() => [])).some(name => AUTH_BACKUP_FILE.test(name)))
        await writeFileAtomic(marker, "").catch(() => {});
    });
  }
  return snapshot;
}

/** 只查指定备份。即使当前已退出，也不切换本机或 WSL 登录，不刷新或写入任何凭据。 */
export async function getCodexAuthBackupUsageAsync(runtimeKey: string, backupId: string): Promise<BackupUsage> {
  if (!isSafeAuthBackupId(backupId) || switchingCodexAccount) return {};
  const { authPath } = resolveBackupPaths(runtimeKey, backupId);
  const pending = pendingUsage.get(authPath);
  if (pending) return pending;
  const request = readBackupUsage(runtimeKey, backupId);
  pendingUsage.set(authPath, request);
  try { return await request; } finally { pendingUsage.delete(authPath); }
}

/** 先核对备份和访问令牌的身份，再查询指定工作区。 */
async function readBackupUsage(runtimeKey: string, backupId: string): Promise<BackupUsage> {
  try {
    const meta = await readCodexAuthBackupMetaAsync(runtimeKey, backupId);
    if (!meta || meta.id !== backupId || meta.status !== "signed_in") return {};
    if (!meta.accountId || (!meta.userId && !meta.email)) return {};
    const { authPath, deletedPath } = resolveBackupPaths(runtimeKey, backupId);
    const stored = await fsp.readFile(authPath);
    const { content } = openBackup(stored);
    const { identity, accessToken, accessIdentity, accessExpired, canRefresh } = readVerifiedAuthContent(content, meta);
    if (fs.existsSync(deletedPath)) return {};
    // 文件中的工作区或身份令牌不能替代访问令牌自身的身份。
    if (!meta.userId && !accessIdentity.email) return {};
    assertAuthIdentityMatches(accessIdentity, identity);
    // 短期令牌到期不代表整份登录失效，留给用户明确切换后的官方工具处理续期。
    if (accessExpired) return canRefresh ? {} : { expired: true };
    const marker = rejectionMarker(authPath, accessToken);
    if (switchingMarker === marker) return {};
    let request = pendingTokenUsage.get(marker);
    if (!request) {
      request = queryBackupUsage(authPath, accessToken, identity.accountId).finally(() => pendingTokenUsage.delete(marker));
      pendingTokenUsage.set(marker, request);
    }
    const snapshot = await request;
    // 查询期间可能重新登录或删除备份，不能把旧响应挂到新凭据上。
    const current = await readOptionalAuthFile(authPath);
    if (!current || fs.existsSync(deletedPath) || (!current.equals(stored)
      && readVerifiedAuthContent(openBackup(current).content, meta).accessToken !== accessToken)) return {};
    if (snapshot === null) return canRefresh ? {} : { expired: true };
    if (!snapshot) return {};
    if (snapshot.primary?.usedPercent == null && snapshot.secondary?.usedPercent == null) return {};
    return { snapshot };
  } catch {
    // 失败不返回原始错误，避免泄露文件内容或网络鉴权信息。
    return {};
  }
}

// 所有窗口共用备份目录，同一时刻只允许执行一次切换。
let switchingCodexAccount = false;

/** 兼容旧版只返回身份字段的 CLI，明确排除密钥和未登录状态。 */
function isCodexSubscription(info: CodexAccountInfo): boolean {
  return (info.authMode === undefined || info.authMode === "chatgpt")
    && resolveCodexAccountStatusKey(info) === "signed_in";
}

type AuthActionResult = { ok: true; recoveryId?: string } | { ok: false; error: string };

type CodexLoginGuard = CodexBeforeLoginRequest & {
  runtimeKey: string;
  targetAuthJsonPath: string;
  isCurrentRuntime: () => boolean | Promise<boolean>;
  canUseSubscription: () => Promise<boolean>;
  getAccountInfo: (refreshToken?: boolean) => Promise<CodexAccountInfo>;
  preserveCurrent: (info: CodexAccountInfo, localOnly: boolean) => Promise<{ ok: boolean; recoveryId?: string }>;
};

/** 登录和恢复共用互斥保护，不能把凭据或原始系统错误传给界面。 */
async function runCodexAuthAction(action: () => Promise<AuthActionResult>): Promise<AuthActionResult> {
  if (switchingCodexAccount) return { ok: false, error: "CODEX_SWITCH_BUSY" };
  switchingCodexAccount = true;
  try {
    // 先等已进入队列的删除、续期落盘，防止恢复刚被删除或已被替换的旧副本。
    await pendingBackupUpdate;
    return await action();
  } catch (error) {
    return { ok: false, error: error instanceof Error && ["CODEX_SWITCH_ACCOUNT_CHANGED", "CODEX_SWITCH_POLICY",
      "CODEX_SWITCH_BUSY", "CODEX_SWITCH_LOCK_UNAVAILABLE", "CODEX_SWITCH_RECOVERY_REQUIRED", BACKUP_UNAVAILABLE, BACKUP_EXPIRED].includes(error.message)
      ? error.message : "切换账号失败" };
  } finally {
    switchingMarker = undefined;
    switchingCodexAccount = false;
  }
}

/** 授权失效时只用本地个人身份保护原登录，不能据此确认目标账号、额度或后台状态。 */
export async function readCodexLoginForChange(file: string, query: CodexLoginGuard["getAccountInfo"], original?: Buffer | null) {
  let missingPlan = false;
  const info = await query().catch(error => {
    if (!(error instanceof CodexAccountReadError)) throw error;
    missingPlan = error.missingPlan;
    return null;
  });
  if (info && (info.authMode !== null || info.plan || resolveCodexAccountStatusKey(info) !== "signed_out"))
    return { info, localOnly: false };
  let identity: AuthIdentity | null;
  try {
    const content = original === undefined ? await readOptionalAuthFile(file) : original;
    identity = checkPersonalCodexLogin(content, false);
    // 只兼容服务明确拒绝的空对象，超时、缺文件或含未知字段时不能推断已经退出。
    if (missingPlan && !identity && content?.toString("utf8").trim())
      return { info: { authMode: null, accountId: null, userId: null, email: null, plan: null }, localOnly: false };
  } catch {
    // JSON 解析错误可能包含登录文件片段，不能传给界面。
    throw new Error("无法确认个人订阅登录");
  }
  if (!identity) {
    if (!info) throw new Error("无法确认 Codex 登录状态");
    return { info, localOnly: false };
  }
  const { accountId, userId, email } = identity;
  if (typeof accountId !== "string" || !accountId.trim() || typeof userId !== "string" || !userId.trim()
    || (email != null && typeof email !== "string")) throw new Error("无法确认个人订阅登录");
  return { info: { authMode: "chatgpt", accountId, userId, email: email ?? null, plan: null }, localOnly: true };
}

/** 只有界面、查询进程和认证文件一致确认退出时才跳过备份，不能把查询失败当退出。 */
async function checkAndPreserveLogin(args: CodexLoginGuard, targetSignature?: string): Promise<
  { ok: true; original: Buffer | null; currentAccount: CodexAccountInfo | null; recoveryId?: string; alreadyActive?: boolean } | { ok: false; error: string }
> {
  const subscriptionRequired = { ok: false, error: "CODEX_SWITCH_SUBSCRIPTION_REQUIRED" } as const;
  const environmentChanged = { ok: false, error: "运行环境已变更，请重新切换账号" } as const;
  const accountChanged = { ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" } as const;
  if (!await args.isCurrentRuntime()) return environmentChanged;
  if (!await args.canUseSubscription().catch(() => false)) return subscriptionRequired;
  const original = await readOptionalAuthFile(args.targetAuthJsonPath);
  if (!original && args.expected !== null) return subscriptionRequired;
  const login = await readCodexLoginForChange(args.targetAuthJsonPath, args.getAccountInfo, original).catch(() => null);
  if (!login || login.info.authMode === "apiKey") return subscriptionRequired;
  const { info: current, localOnly } = login;
  if (!await args.isCurrentRuntime()) return environmentChanged;
  let currentAccount: CodexAccountInfo | null = null;
  let recoveryId: string | undefined;
  if (args.expected === null) {
    if (current.authMode !== null || current.plan || resolveCodexAccountStatusKey(current) !== "signed_out" || !isEmptyAuthFile(original))
      return accountChanged;
  } else {
    if (!original || !isCodexSubscription(current)) return subscriptionRequired;
    if (localOnly && (!args.expected.accountId?.trim() || !args.expected.userId?.trim())) return accountChanged;
    try {
      currentAccount = { ...current, ...assertAuthContentMatchesAccount(original, current) };
      assertAuthIdentityMatches(currentAccount, args.expected);
    } catch {
      return accountChanged;
    }
    // 已经是目标账号时，不用可能已过期的备份覆盖当前登录。
    if (resolveCodexAccountSignature(currentAccount).signature === targetSignature)
      return localOnly ? accountChanged : { ok: true, original, currentAccount, alreadyActive: true };
    const saved = await args.preserveCurrent(currentAccount, localOnly);
    if (!saved.ok || (localOnly && !saved.recoveryId))
      return { ok: false, error: BACKUP_UNAVAILABLE };
    if (localOnly) recoveryId = saved.recoveryId;
  }
  if (!await args.canUseSubscription().catch(() => false)) return subscriptionRequired;
  return { ok: true, original, currentAccount, recoveryId };
}

/** 官方登录只处理单个个人订阅，不能拆开官方多账号文件或接管受管工作区。 */
export function checkPersonalCodexLogin(content: Buffer | null, fresh: boolean) {
  if (!fresh && isEmptyAuthFile(content)) return null;
  if (!content) throw new Error("登录文件缺失");
  const auth = parseSingleAuth(content);
  const claims = readTokenClaims(auth?.tokens?.id_token);
  const identity = tokenIdentity(claims);
  const verified = readVerifiedAuthContent(content, identity);
  const personal = ["free", "go", "plus", "pro", "prolite", "pro_lite", "promax"];
  const id = claims?.["https://api.openai.com/auth"];
  const access = readTokenClaims(verified.accessToken)?.["https://api.openai.com/auth"];
  if ((auth.auth_mode != null && auth.auth_mode !== "chatgpt") || auth.personal_access_token || auth.bedrock_api_key
    || auth.bedrock_access_keys || auth.agent_identity
    || !identity.accountId || !identity.userId || !personal.includes(id?.chatgpt_plan_type)
    || (access?.chatgpt_plan_type && !personal.includes(access.chatgpt_plan_type))
    || id.chatgpt_account_is_fedramp || access?.chatgpt_account_is_fedramp
    || (fresh && (verified.accessExpired || !verified.canRefresh)))
    throw new Error("无法确认个人订阅登录");
  assertAuthIdentityMatches(verified.accessIdentity, { accountId: identity.accountId, userId: identity.userId });
  return verified.identity;
}

/** 只读复核原账号的恢复条件，不能用内存中的旧凭据补回刚被删除的备份。 */
async function assertPreservedBackup(runtimeKey: string, original: Buffer | null, identity: AuthIdentity | null, recoveryId?: string) {
  if (!identity && isEmptyAuthFile(original)) return;
  try {
    if (!identity || !original) throw new Error();
    const { signature } = resolveCodexAccountSignature({ ...identity, userId: identity.userId ?? null, email: identity.email ?? null, plan: null });
    const id = recoveryId ?? backupIdFromSignature(signature);
    const { authPath, deletedPath } = resolveBackupPaths(runtimeKey, id);
    const meta = await readCodexAuthBackupMetaAsync(runtimeKey, id);
    if (!meta || meta.id !== id || meta.status !== "signed_in" || meta.signature !== signature
      || resolveCodexAccountSignature(meta).signature !== signature) throw new Error();
    const verified = readVerifiedAuthContent(original, meta);
    // 已失效的原登录仍须逐字节备份，不能要求它先恢复有效才允许重新登录。
    if (!recoveryId && await cannotRestoreLogin(authPath, verified)) throw new Error();
    const backup = openBackup(await fsp.readFile(authPath));
    if (backup.migrate || !backup.content.equals(original) || fs.existsSync(deletedPath)) throw new Error();
  } catch {
    throw new Error(BACKUP_UNAVAILABLE);
  }
}

/** 官方登录先确认终端仍持锁，再复核旧备份，避免等待回执期间备份失效。 */
export function commitCodexLogin(runtime: CodexActionRuntime, original: Buffer | null, content: Buffer, check: () => Promise<void>, recoveryId?: string) {
  return runCodexAuthAction(async () => {
    const identity = checkPersonalCodexLogin(original, false);
    await publishAuthFile("codex-login", runtime.authJsonPath, content, original, async () => {
      await check();
      await assertPreservedBackup(runtime.key, original, identity, recoveryId);
    });
    return { ok: true };
  });
}

/** 后台重启只认查询进程和登录文件一致的账号，允许同一账号正常续期。 */
export async function getCodexLoginSignature(file: string, info: CodexAccountInfo | null): Promise<string | null> {
  if (info?.authMode !== "chatgpt" || resolveCodexAccountStatusKey(info) !== "signed_in") return null;
  const content = await readOptionalAuthFile(file);
  if (!content) return null;
  const identity = assertAuthContentMatchesAccount(content, info);
  return resolveCodexAccountSignature({ ...info, ...identity }).signature;
}

/** 启动官方登录前也保护当前账号，只把检查结果返回界面。 */
export function beforeCodexLoginAsync(args: CodexLoginGuard): Promise<AuthActionResult> {
  return runCodexAuthAction(async () => {
    const checked = await checkAndPreserveLogin(args);
    if (!checked.ok) return checked;
    if (!await args.isCurrentRuntime()) return { ok: false, error: "运行环境已变更，请重新切换账号" };
    const latest = await readOptionalAuthFile(args.targetAuthJsonPath);
    if (checked.original === null ? latest !== null : !latest?.equals(checked.original))
      return { ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" };
    await assertPreservedBackup(args.runtimeKey, checked.original, checked.currentAccount, checked.recoveryId);
    return checked.recoveryId ? { ok: true, recoveryId: checked.recoveryId } : { ok: true };
  });
}

/** 先核对当前订阅与目标身份，替换后重新查询。验证失败仅回滚本次写入。 */
export function applyCodexAuthBackupAsync(args: CodexLoginGuard & {
  backupId: string;
  resetBridge: () => void;
}): Promise<AuthActionResult> {
  return runCodexAuthAction(async () => {
    const runtimeKey = String(args.runtimeKey || "").trim();
    const backupId = String(args.backupId || "").trim().toLowerCase();
    if (!runtimeKey) return { ok: false, error: "missing runtimeKey" };
    if (!isSafeAuthBackupId(backupId)) return { ok: false, error: "invalid backupId" };

    const { authPath, deletedPath } = resolveBackupPaths(runtimeKey, backupId);
    if (!fs.existsSync(authPath)) return { ok: false, error: "backup auth not found" };

    const target = String(args.targetAuthJsonPath || "").trim();
    if (!target) return { ok: false, error: "missing targetAuthJsonPath" };

    // 同一文件的查询可能还在读取身份，尚未登记令牌。
    await pendingUsage.get(authPath);
    let stored: Buffer = await fsp.readFile(authPath);
    const meta = await readCodexAuthBackupMetaAsync(runtimeKey, backupId);
    if (!meta || meta.id !== backupId || meta.status !== "signed_in")
      return { ok: false, error: "无法确认备份账号，请重新记录账号" };
    let backup: ReturnType<typeof openBackup>;
    try { backup = openBackup(stored); } catch { return { ok: false, error: BACKUP_UNAVAILABLE }; }
    const { content } = backup;
    let verified: ReturnType<typeof readVerifiedAuthContent>;
    try {
      verified = readVerifiedAuthContent(content, meta);
    } catch {
      return { ok: false, error: "备份账号已变化，请重新记录账号" };
    }

    const marker = rejectionMarker(authPath, verified.accessToken);
    const rejected = await checkSwitchToken(marker);
    if ((rejected || verified.accessExpired) && !verified.canRefresh)
      return { ok: false, error: BACKUP_EXPIRED };
    const targetIdentity = verified.identity;
    const policyFile = path.join(path.dirname(target), "config.toml");
    assertCodexLoginPolicy(await readOptionalAuthFile(policyFile), targetIdentity);
    const targetSignature = resolveCodexAccountSignature({ ...meta, ...targetIdentity }).signature;
    const checked = await checkAndPreserveLogin(args, targetSignature);
    if (!checked.ok) return checked;
    if (checked.alreadyActive) return { ok: true };
    const { original } = checked;
    if (original === null) {
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    } else {
      // 原子替换会断开用户自行建立的共享链接，不能让多个终端静默分用两份登录。
      const stat = await fsp.lstat(target);
      if (!stat.isFile() || stat.nlink > 1) return { ok: false, error: "无法安全替换认证文件路径" };
    }
    try {
      if (backup.migrate) stored = await writeBackup(authPath, content, stored);
    } catch {
      return { ok: false, error: BACKUP_UNAVAILABLE };
    }
    if (!await args.isCurrentRuntime()) return { ok: false, error: "运行环境已变更，请重新切换账号" };
    // WSL 权限检查可能耗时，发布前重新核对两个账号的备份及删除状态。
    await publishAuthFile("codex", target, content, original, async () => {
      await assertPreservedBackup(runtimeKey, original, checked.currentAccount, checked.recoveryId);
      if (!rejected && await isRejectedToken(marker)) throw new Error(BACKUP_EXPIRED);
      const latestMeta = await readCodexAuthBackupMetaAsync(runtimeKey, backupId);
      const latestStored = await readOptionalAuthFile(authPath);
      if (JSON.stringify(latestMeta) !== JSON.stringify(meta) || !latestStored?.equals(stored) || fs.existsSync(deletedPath))
        throw new Error("CODEX_SWITCH_ACCOUNT_CHANGED");
      assertCodexLoginPolicy(await readOptionalAuthFile(policyFile), targetIdentity);
    });
    let written = content;
    try {
      args.resetBridge();
      const actual = await args.getAccountInfo(verified.accessExpired || rejected).catch(() => null);
      // 即使查询在续期后失败，也先保存已核实的同一账号新凭据，再尝试恢复原登录。
      const updated = await fsp.readFile(target);
      const latest = readVerifiedAuthContent(updated, targetIdentity);
      if (latest.accessToken !== verified.accessToken && await checkSwitchToken(rejectionMarker(authPath, latest.accessToken)))
        throw new Error("登录已变为被拒绝的令牌");
      if (!updated.equals(content)) {
        if (latest.accessToken !== verified.accessToken) assertAuthIdentityMatches(latest.accessIdentity, targetIdentity);
        if (await cannotRestoreLogin(authPath, latest)) throw new Error(BACKUP_EXPIRED);
        await writeBackup(authPath, updated, stored);
        written = updated;
      }
      if (latest.accessExpired || (latest.accessToken === verified.accessToken && await isRejectedToken(marker))) throw new Error("目标登录未续期");
      // 确认被拒绝后换回的新令牌没有再次被服务拒绝，失败时仍保留已轮换的刷新凭据。
      if (rejected && await queryBackupUsage(authPath, latest.accessToken, latest.identity.accountId) === null)
        throw new Error("目标登录已失效");
      // 查询期间可能改用密钥或切换目录，确认订阅和目标文件仍与本次写入一致。
      if (!actual || !isCodexSubscription(actual) || !await args.canUseSubscription() || !await args.isCurrentRuntime())
        throw new Error("目标账号未生效");
      assertCodexLoginPolicy(await readOptionalAuthFile(policyFile), latest.identity);
      // 核验目标账号期间可能清掉或损坏原备份，此时仍可安全撤销本次写入。
      await assertPreservedBackup(runtimeKey, original, checked.currentAccount, checked.recoveryId);
      if (!(await fsp.readFile(target)).equals(updated)) throw new Error("登录已变化");
      assertAuthIdentityMatches(latest.identity, actual);
      return { ok: true };
    } catch {
      try {
        await publishAuthFile("codex", target, original, written);
        return { ok: false, error: "CODEX_SWITCH_RESTORED" };
      } catch {
        return { ok: false, error: "CODEX_SWITCH_RECOVERY_REQUIRED" };
      } finally {
        args.resetBridge();
      }
    }
  });
}

/** 删除与日常同步排队，避免刚删除的账号被并发刷新重新记录。 */
export function deleteCodexAuthBackupAsync(args: { runtimeKey: string; backupId: string }): Promise<AuthActionResult> {
  if (switchingCodexAccount) return Promise.resolve({ ok: false, error: "CODEX_SWITCH_BUSY" });
  return queueBackupUpdate(() => removeAuthBackup(args));
}

/** 删除凭据与元信息，只留下不含账号内容的空标记，手动切换时才可重新保存。 */
async function removeAuthBackup(args: { runtimeKey: string; backupId: string }): Promise<AuthActionResult> {
  try {
    const runtimeKey = String(args.runtimeKey || "").trim();
    if (!runtimeKey) return { ok: false, error: "missing runtimeKey" };
    const backupId = String(args.backupId || "").trim().toLowerCase();
    if (!isSafeAuthBackupId(backupId)) return { ok: false, error: "invalid backupId" };

    const removeFile = async (p: string): Promise<void> => {
      try {
        await fsp.unlink(p);
      } catch (e: any) {
        if (e && typeof e === "object" && (e as any).code === "ENOENT") return;
        throw e;
      }
    };
    const { authPath, metaPath, deletedPath } = resolveBackupPaths(runtimeKey, backupId);
    if (fs.existsSync(authPath) || fs.existsSync(metaPath)) await writeFileAtomic(deletedPath, "");
    await removeFile(authPath);
    await removeFile(metaPath);
    // 最后一份备份删除后，一并清理不含账号内容的拒绝标记。
    const dir = path.dirname(authPath);
    const files = fs.existsSync(dir) ? await fsp.readdir(dir) : [];
    if (!files.some(file => AUTH_BACKUP_FILE.test(file))) {
      for (const file of files) if (/^rejected\.[a-f0-9]{64}$/.test(file)) await removeFile(path.join(dir, file));
      for (const marker of rejectedTokens) if (path.dirname(marker) === dir) rejectedTokens.delete(marker);
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
}
