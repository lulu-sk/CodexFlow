// SPDX-License-Identifier: Apache-2.0
import type {
  AntigravityUsageSnapshot, ClaudeUsageSnapshot, CodexRateLimitSnapshot, GeminiQuotaSnapshot, GrokUsageSnapshot,
} from "@/types/host";
import { emitCodexAuthChanged } from "@/lib/codex-status";
import { isBuiltInSessionProviderId, type BuiltInSessionProviderId } from "./builtins";

export const ACCOUNT_USAGE_REFRESH = "cf:account-usage-refresh";
// 只广播引擎名，各窗口使用自己的查询流程，不传递身份或登录数据。
const changes = typeof window !== "undefined" && window.BroadcastChannel ? new window.BroadcastChannel(ACCOUNT_USAGE_REFRESH) : null;
if (changes) changes.onmessage = ({ data }) => {
  if (isBuiltInSessionProviderId(data)) notifyAccountChange(data, "remote");
};

/** 通知顶栏和其他窗口刷新，远端事件不再转发。 */
export function notifyAccountChange(providerId: BuiltInSessionProviderId, source: "settings-switch" | "settings-login" | "remote") {
  if (source !== "remote") changes?.postMessage(providerId);
  if (providerId === "codex") emitCodexAuthChanged(source);
  else window.dispatchEvent(new CustomEvent(ACCOUNT_USAGE_REFRESH, { detail: source === "remote" ? { providerId, source } : { providerId } }));
}

export type UsageSnapshot = CodexRateLimitSnapshot | ClaudeUsageSnapshot | GeminiQuotaSnapshot | AntigravityUsageSnapshot | GrokUsageSnapshot;

export type AccountUsageSummary = {
  state: "available" | "exhausted" | "partial" | "unknown" | "billing";
  windows: Array<{ label: string; remaining: number | null; resetAt?: number }>;
  email?: string;
  accountId?: string;
  plan?: string;
  project?: string;
};

/** 已用百分比可能超过套餐上限，缺失值不能当成已用完。 */
function remainingFromUsed(used: number | null): number | null {
  return used != null && Number.isFinite(used) && used >= 0 ? Math.max(0, 100 - used) : null;
}

/** 只按对应引擎的用量快照判断，不从限流或网络错误推测额度。 */
export function summarizeAccountUsage(providerId: string, snapshot: UsageSnapshot | null | undefined, now = Date.now()): AccountUsageSummary {
  const result: AccountUsageSummary = { state: "unknown", windows: [] };
  if (!snapshot || typeof snapshot !== "object") return result;
  const { windows } = result;

  /** 已经过重置时间的读数失效，保留窗口名称供界面提示刷新。 */
  function add(label: string, remaining: number | null, resetAt?: number | null) {
    if (remaining == null || !Number.isFinite(remaining) || remaining < 0 || remaining > 100)
      remaining = null;
    if (resetAt != null && (!Number.isFinite(resetAt) || resetAt <= now))
      remaining = null;
    windows.push({ label, remaining, resetAt: resetAt != null && Number.isFinite(resetAt) && resetAt > now ? resetAt : undefined });
    return remaining;
  }

  if (!("providerId" in snapshot)) {
    if (providerId !== "codex") return result;
    for (const win of [snapshot.primary, snapshot.secondary]) {
      if (!win) continue;
      const duration = win.limitWindowSeconds;
      const label = duration === 5 * 3600 ? "fiveHour" : duration === 7 * 86400 ? "sevenDay"
        : duration ? (duration % 3600 ? duration / 60 + "m" : duration / 3600 + "h") : "plan";
      const resetAt = win.resetsAt != null ? win.resetsAt * 1000
        : win.resetAfterSeconds != null ? now + win.resetAfterSeconds * 1000 : undefined;
      add(label, remainingFromUsed(win.usedPercent), resetAt);
    }
  } else if (providerId !== snapshot.providerId) {
    return result;
  } else if (snapshot.providerId === "claude") {
    if (snapshot.source !== "oauth-api" && snapshot.source !== "tmux-capture") return result;
    result.email = snapshot.accountEmail;
    result.plan = snapshot.planName;
    const { fiveHour, sevenDay, weekOpus } = snapshot.windows;
    add("fiveHour", fiveHour.remainingPercent, fiveHour.resetAt ?? snapshot.resetAt);
    add("sevenDay", sevenDay.remainingPercent, sevenDay.resetAt);
    if (weekOpus) add("weekOpus", weekOpus.remainingPercent, weekOpus.resetAt);
  } else if (snapshot.providerId === "gemini") {
    result.email = snapshot.accountEmail;
    result.project = snapshot.projectId ?? undefined;
    result.plan = snapshot.tierId ?? undefined;
    for (const bucket of snapshot.buckets) {
      const remaining = bucket.remainingFraction == null ? null : bucket.remainingFraction * 100;
      add(bucket.modelId || bucket.tokenType || "plan", remaining, bucket.resetTime ? Date.parse(bucket.resetTime) : undefined);
    }
  } else if (snapshot.providerId === "antigravity") {
    result.email = snapshot.accountEmail ?? undefined;
    result.plan = snapshot.planName ?? undefined;
    for (const win of snapshot.windows) {
      const label = win.groupName && !win.label.includes(win.groupName) ? win.groupName + " · " + win.label : win.label;
      add(label, win.usageKnown ? win.remainingPercent : null, win.resetAt);
    }
  } else {
    if (snapshot.source !== "billing-api" && snapshot.source !== "grok-cli") return result;
    if (snapshot.source === "billing-api") {
      result.email = snapshot.accountEmail ?? undefined;
      result.accountId = snapshot.accountId;
    }
    result.plan = snapshot.subscriptionTier ?? undefined;
    const q = snapshot.quota;
    const plan = add("plan", remainingFromUsed(q.usedPercent), q.periodEndAt);
    const cap = q.onDemandCapCents;
    const used = q.onDemandUsedCents;
    const budget = cap != null && cap > 0 && used != null ? remainingFromUsed(100 * used / cap) : null;
    if (q.onDemandEnabled) add("budget", budget);
    if (plan == null) return result;
    if (plan > 0) result.state = "available";
    else if ((q.prepaidBalanceCents ?? 0) > 0 || (q.onDemandEnabled && budget != null && budget > 0)) result.state = "billing";
    else if (q.onDemandEnabled === false || (q.onDemandEnabled && budget === 0)) result.state = "exhausted";
    return result;
  }

  // Codex 和 Claude 的通用窗口任一归零就会阻塞，其余模型额度相互独立。
  const shared = providerId === "codex" || providerId === "claude";
  const empty = windows.filter(win => win.remaining === 0);
  if (shared && empty.some(win => win.label !== "weekOpus")) result.state = "exhausted";
  else if (!windows.length || windows.some(win => win.remaining == null)) result.state = "unknown";
  else if (empty.length === windows.length) result.state = "exhausted";
  else result.state = empty.length ? "partial" : "available";
  return result;
}
