// SPDX-License-Identifier: Apache-2.0
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AccountUsageSummary } from "@/lib/providers/account-usage";
import "./account-row.css";

/** 已有正余额时不因向下取整显示成 0%。 */
function remainingText(value: number | null): string {
  return value == null ? "—" : value > 0 && value < 1 ? "<1%" : Math.floor(value) + "%";
}

/** 每行仅使用本账号的读数，历史窗口到期立即隐藏，不能沿用旧百分比。 */
export function AccountRow({ name, plan, usage, current, observedAt, message, children }: {
  name: string; plan?: string; usage?: AccountUsageSummary; current?: boolean; observedAt?: number;
  message?: string; children: React.ReactNode;
}) {
  const { t, i18n } = useTranslation("settings");
  const [time, setTime] = useState(Date.now);
  const now = Math.max(time, Date.now());
  const windows = usage?.windows ?? [];
  const nextReset = Math.min(...windows.map(win => win.resetAt && win.resetAt > now ? win.resetAt : Infinity));
  useEffect(() => {
    if (!Number.isFinite(nextReset)) return;
    const timer = window.setTimeout(() => setTime(Date.now()), Math.min(2147483500, Math.max(0, nextReset - Date.now()) + 50));
    return () => window.clearTimeout(timer);
  }, [nextReset, time]);
  /** 当天只显示时分，跨天时保留日期。 */
  function format(date: number) {
    const stamp = new Date(date);
    const today = stamp.toDateString() === new Date().toDateString();
    return stamp.toLocaleString(i18n.language, { month: today ? undefined : "short", day: today ? undefined : "numeric", hour: "2-digit", minute: "2-digit" });
  }
  const info = [plan || usage?.plan, usage?.project && t("accounts.project", { project: usage.project })].filter(Boolean).join(" · ");
  return <div className="quota-row" role="listitem" data-active={!!current}>
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="quota-avatar" aria-hidden="true">{Array.from(name)[0]?.toUpperCase()}</span>
      <div className="min-w-0">
        <strong className="block truncate text-[13px]" title={name}>{name}</strong>
        {info && <div className="truncate text-xs text-[var(--cf-panel-secondary)]" title={info}>{info}</div>}
        {!!observedAt && <div className="text-[11px] text-[var(--cf-panel-secondary)]">{t("accounts.observed", { time: format(observedAt) })}</div>}
      </div>
    </div>
    <div className="quota-meters">
      {message || !windows.length ? <span className="col-span-full text-xs text-[var(--cf-panel-secondary)]">{message || t("accounts.noUsage")}</span> :
        windows.map(({ label, remaining, resetAt }, index) => {
          const value = resetAt && resetAt <= now ? null : remaining;
          const title = ["fiveHour", "sevenDay", "weekOpus", "plan", "budget"].includes(label) ? t("accounts.window." + label) : label;
          return <div className="min-w-0" key={index}>
            <div className="flex justify-between gap-1 text-xs">
              <span className="truncate" title={title}>{title}</span>
              <strong className="tabular-nums" data-low={value != null && value <= 10}>{remainingText(value)}</strong>
            </div>
            <div className="quota-track" aria-hidden="true"><div data-low={value != null && value <= 10} style={{ width: (value ?? 0) + "%" }} /></div>
            {resetAt && value != null && <div className="mt-1 text-[11px] text-[var(--cf-panel-secondary)]">{t("accounts.reset", { time: format(resetAt) })}</div>}
          </div>;
        })}
    </div>
    <div className="quota-actions">{children}</div>
  </div>;
}
