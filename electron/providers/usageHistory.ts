// SPDX-License-Identifier: Apache-2.0
import type { AntigravityUsageSnapshot } from "../antigravity/usage";
import type { ClaudeUsageSnapshot } from "../claude/usage";
import type { GeminiQuotaSnapshot } from "../gemini/usage";
import type { ProviderRuntimeEnv } from "./runtime";
import { listDistrosAsync } from "../wsl";
import { accountId, accountStore } from "./accountStore";
import { usesProviderApiKey } from "./usageAuth";

type Snapshot = ClaudeUsageSnapshot | GeminiQuotaSnapshot | AntigravityUsageSnapshot;
type Provider = Snapshot["providerId"];

/** 未绑定、损坏或含有路径分隔符的发行版名不能作为账号来源。 */
function checkedDistro(name?: string): string {
  if (!name || name !== name.trim() || /[\x00-\x1f\x7f\\/\uFFFD]/.test(name)) throw new Error("ACCOUNT_STORE_UNAVAILABLE");
  return name;
}

/** 默认发行版可能改变，按真实名称查询并保存，无法确定时停止访问。 */
export async function resolveUsageRuntime(env: ProviderRuntimeEnv): Promise<ProviderRuntimeEnv> {
  if (env.terminal !== "wsl") return env;
  if (env.distro) return { ...env, distro: checkedDistro(env.distro) };
  const defaults = (await listDistrosAsync()).filter(item => item.isDefault);
  if (defaults.length !== 1) throw new Error("ACCOUNT_STORE_UNAVAILABLE");
  return { ...env, distro: checkedDistro(defaults[0].name) };
}

/** 用最新设置复核已绑定的环境，默认发行版变动或无法确认时丢弃旧请求。 */
export async function isUsageRuntimeCurrent(bound: ProviderRuntimeEnv, current: ProviderRuntimeEnv): Promise<boolean> {
  if (bound.terminal !== current.terminal) return false;
  if (bound.terminal !== "wsl") return true;
  try {
    const { distro } = await resolveUsageRuntime(current);
    return checkedDistro(bound.distro).toLowerCase() === distro?.toLowerCase();
  } catch {
    return false;
  }
}

/** 读取前和返回前均确认仍为同一订阅环境，防止切到密钥后继续查询或写入历史。 */
export async function readSubscriptionUsage(provider: Provider, env: ProviderRuntimeEnv, settingsView: boolean,
  isCurrent: () => boolean | Promise<boolean>, read: () => Promise<Snapshot>) {
  if (env.terminal === "wsl") checkedDistro(env.distro);
  const apiKey = await usesProviderApiKey(provider, env);
  if (!await isCurrent()) return { ok: false };
  if (apiKey) return { ok: true, apiKey: true };
  const snapshot = await read();
  const nowApiKey = await usesProviderApiKey(provider, env);
  if (!await isCurrent() || snapshot.providerId !== provider) return { ok: false };
  if (nowApiKey) return { ok: true, apiKey: true };
  if (settingsView) rememberUsage(env, snapshot);
  return { ok: true, snapshot };
}

/** 同一发行版的历史沿用原来的文件和邮箱标识。 */
function usageScope(env: ProviderRuntimeEnv): string {
  return env.terminal === "wsl" ? "wsl:" + checkedDistro(env.distro).toLowerCase() : "native";
}

/** 界面只收到带来源的标识，切换环境后不能用旧列表删除新环境里的同名账号。 */
export function usageHistory(provider: Provider, env: ProviderRuntimeEnv) {
  const scope = usageScope(env);
  const store = accountStore<Snapshot>(provider, scope);
  /** 不向渲染进程公开内部邮箱标识。 */
  const publicId = (id: string) => accountId(provider, scope, id);
  return {
    /** 返回当前来源的历史用量。 */
    list: () => store.list().map(({ id, value }) => ({ id: publicId(id), value })),
    /** 仅允许从同一来源的列表移除记录。 */
    remove(id: string) {
      const entry = store.list().find(item => publicId(item.id) === id);
      if (!entry) throw new Error("ACCOUNT_ID_INVALID");
      store.remove(entry.id);
    },
  };
}

/** 记录官方结果中的邮箱与额度。同一邮箱的旧请求晚到时不覆盖新结果。 */
export function rememberUsage(env: ProviderRuntimeEnv, snapshot: Snapshot): void {
  const email = snapshot.accountEmail?.trim().toLowerCase();
  if (!email || !email.includes("@") || !Number.isFinite(snapshot.collectedAt)) return;
  if (snapshot.providerId === "claude" && snapshot.source !== "oauth-api") return;
  if (snapshot.providerId === "antigravity" && snapshot.rawSource !== "user-status") return;
  try {
    const store = accountStore<Snapshot>(snapshot.providerId, usageScope(env));
    const id = accountId(email);
    const previous = store.get(id);
    if (!previous || previous.collectedAt < snapshot.collectedAt) store.save(id, snapshot);
  } catch {
    // 系统加密不可用时仍返回本次读数，不降级成明文存储。
  }
}
