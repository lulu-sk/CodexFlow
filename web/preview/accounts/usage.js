// SPDX-License-Identifier: Apache-2.0

/** 把示例账号的剩余额度换算成各引擎顶栏使用的用量快照。 */
export function usageFor(engine, { id, plan, primary, secondary }) {
  const collectedAt = Date.now();
  const first = { remainingPercent: primary, usedPercent: 100 - primary, resetAt: collectedAt + 2 * 3600_000 };
  const second = { remainingPercent: secondary, usedPercent: 100 - secondary, resetAt: collectedAt + 72 * 3600_000 };
  const accountEmail = id + "@example.com";
  const snapshot = { providerId: engine, collectedAt };
  switch (engine) {
    case "claude":
      snapshot.accountEmail = accountEmail;
      snapshot.planName = plan;
      snapshot.source = "oauth-api";
      snapshot.windows = { fiveHour: first, sevenDay: second };
      break;
    case "gemini":
      snapshot.accountEmail = accountEmail;
      snapshot.projectId = plan;
      snapshot.buckets = [
        { modelId: "Pro", remainingFraction: primary / 100, resetTime: new Date(first.resetAt).toISOString() },
        { modelId: "Flash", remainingFraction: secondary / 100, resetTime: new Date(second.resetAt).toISOString() },
      ];
      break;
    case "antigravity":
      snapshot.source = "agy-cli";
      snapshot.rawSource = "quota-summary";
      snapshot.accountEmail = accountEmail;
      snapshot.planName = plan;
      snapshot.windows = [
        { ...first, groupName: "Gemini", label: "Gemini Pro", usageKnown: true },
        { ...second, groupName: "Claude", label: "Claude Sonnet", usageKnown: true },
      ];
      break;
    case "grok":
      snapshot.source = "billing-api";
      snapshot.updatedAt = collectedAt;
      snapshot.accountEmail = accountEmail;
      snapshot.subscriptionTier = plan;
      snapshot.quota = {
        usedPercent: first.usedPercent, periodType: "USAGE_PERIOD_TYPE_WEEKLY",
        periodStartAt: null, periodEndAt: first.resetAt,
        includedUsedCents: null, includedLimitCents: null,
        onDemandEnabled: true, onDemandUsedCents: Math.round(second.usedPercent * 10), onDemandCapCents: 1000,
        prepaidBalanceCents: null, isUnifiedBillingUser: null,
      };
      break;
    default:
      throw new Error("不支持的示例引擎 " + engine);
  }
  return { ok: true, snapshot };
}
