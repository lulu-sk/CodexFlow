// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { AntigravityUsageSnapshot, ClaudeUsageSnapshot, GrokUsageSnapshot } from "@/types/host";
import { summarizeAccountUsage } from "./account-usage";

const now = Date.parse("2026-01-01T00:00:00Z");
const primary = { usedPercent: 100, limitWindowSeconds: 18000, resetAfterSeconds: 60 };
const secondary = { usedPercent: 20, limitWindowSeconds: 604800, resetAfterSeconds: null, resetsAt: now / 1000 + 3600 };

it("Codex 任一窗口用完即阻塞，绝对时间和倒计时均转成毫秒", () => {
  expect(summarizeAccountUsage("codex", { primary, secondary }, now)).toEqual({
    state: "exhausted",
    windows: [
      { label: "fiveHour", remaining: 0, resetAt: now + 60000 },
      { label: "sevenDay", remaining: 80, resetAt: now + 3600000 },
    ],
  });
  expect(summarizeAccountUsage("codex", { primary: null, secondary }, now).state).toBe("available");
});

it("临时限流未取得快照、引擎不符或读数过期时不能提示用尽", () => {
  expect(summarizeAccountUsage("codex", undefined).state).toBe("unknown");
  expect(summarizeAccountUsage("claude", { primary, secondary }, now).state).toBe("unknown");
  const stale = { ...primary, resetsAt: now / 1000 };
  const summary = summarizeAccountUsage("codex", { primary: stale, secondary }, now);
  expect(summary.state).toBe("unknown");
  expect(summary.windows[0].remaining).toBeNull();
});

it("Claude 区分 Opus 专属上限、共用上限与接口失败后的缓存", () => {
  const available = { usedPercent: 25, remainingPercent: 75 };
  const empty = { usedPercent: 100, remainingPercent: 0 };
  const snapshot: ClaudeUsageSnapshot = {
    providerId: "claude", source: "oauth-api", collectedAt: now,
    windows: { fiveHour: available, sevenDay: available, weekOpus: empty },
  };
  expect(summarizeAccountUsage("claude", snapshot, now).state).toBe("partial");
  snapshot.windows.sevenDay = empty;
  expect(summarizeAccountUsage("claude", snapshot, now).state).toBe("exhausted");
  snapshot.source = "oauth-api-cache";
  expect(summarizeAccountUsage("claude", snapshot, now).state).toBe("unknown");
});

it("Gemini 按项目和模型区分部分耗尽、全部耗尽以及无效快照", () => {
  const pro = { modelId: "Pro", remainingFraction: 0, resetTime: "2026-01-01T01:00:00Z" };
  const flash = { modelId: "Flash", remainingFraction: 0.75 };
  const snapshot = { providerId: "gemini" as const, collectedAt: now, projectId: "sample-app", buckets: [pro, flash] };
  expect(summarizeAccountUsage("gemini", snapshot, now)).toMatchObject({
    state: "partial", project: "sample-app",
    windows: [{ label: "Pro", remaining: 0, resetAt: now + 3600000 }, { label: "Flash", remaining: 75 }],
  });
  flash.remainingFraction = 0;
  expect(summarizeAccountUsage("gemini", snapshot, now).state).toBe("exhausted");
  expect(summarizeAccountUsage("gemini", snapshot, now + 3600000).state).toBe("unknown");
  flash.remainingFraction = Number.NaN;
  expect(summarizeAccountUsage("gemini", snapshot, now).state).toBe("unknown");
});

it("Antigravity 不能把未知模型组当成已用尽", () => {
  const gemini = { label: "Gemini", remainingPercent: 0, usedPercent: 100, usageKnown: true };
  const claude = { label: "Claude", remainingPercent: 80, usedPercent: 20, usageKnown: true };
  const snapshot: AntigravityUsageSnapshot = {
    providerId: "antigravity", collectedAt: now, source: "agy-cli", rawSource: "quota-summary",
    accountEmail: "sample@example.test", planName: "Pro", windows: [gemini, claude],
  };
  expect(summarizeAccountUsage("antigravity", snapshot, now)).toMatchObject({
    state: "partial", email: "sample@example.test", plan: "Pro",
  });
  gemini.usageKnown = false;
  expect(summarizeAccountUsage("antigravity", snapshot, now).state).toBe("unknown");
});

it("Grok 先看套餐，额外预算和预付余额决定是否有付费风险", () => {
  const q: GrokUsageSnapshot["quota"] = {
    usedPercent: 100, periodType: null, periodStartAt: null, periodEndAt: now + 60000,
    includedUsedCents: null, includedLimitCents: null, onDemandEnabled: true,
    onDemandUsedCents: 640, onDemandCapCents: 1000, prepaidBalanceCents: null, isUnifiedBillingUser: null,
  };
  const snapshot: GrokUsageSnapshot = {
    providerId: "grok", collectedAt: now, source: "billing-api", updatedAt: now,
    accountEmail: null, subscriptionTier: "SuperGrok", quota: q,
  };
  expect(summarizeAccountUsage("grok", snapshot, now)).toMatchObject({
    state: "billing", plan: "SuperGrok", windows: [{ label: "plan", remaining: 0 }, { label: "budget", remaining: 36 }],
  });
  q.onDemandUsedCents = 1000;
  expect(summarizeAccountUsage("grok", snapshot, now).state).toBe("exhausted");
  q.onDemandUsedCents = null;
  expect(summarizeAccountUsage("grok", snapshot, now).state).toBe("unknown");
  q.onDemandEnabled = false;
  expect(summarizeAccountUsage("grok", snapshot, now).state).toBe("exhausted");
  q.prepaidBalanceCents = 100;
  expect(summarizeAccountUsage("grok", snapshot, now).state).toBe("billing");
  q.usedPercent = 20;
  expect(summarizeAccountUsage("grok", snapshot, now).state).toBe("available");
  snapshot.source = "billing-cache";
  expect(summarizeAccountUsage("grok", snapshot, now).state).toBe("unknown");
});
