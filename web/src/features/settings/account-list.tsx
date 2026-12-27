// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/lib/message-dialog";
import { codexBackupErrorKey } from "@/lib/codex-status";
import { notifyAccountChange, summarizeAccountUsage, type AccountUsageSummary } from "@/lib/providers/account-usage";
import type { BuiltInSessionProviderId } from "@/lib/providers/builtins";
import { useLatestRequest } from "@/lib/use-latest-request";
import type { CodexAccountInfo, SubscriptionAccount } from "@/types/host";
import { AccountRow } from "./account-row";

type Item = SubscriptionAccount & Partial<CodexAccountInfo> & {
  status?: string; reason?: string; usage?: AccountUsageSummary; reading?: boolean; renewFailed?: boolean; hasCopies?: boolean;
};
type List = { items: Item[]; account?: Item; current?: string | null; runtimeId?: string; loading?: boolean; error?: string; stale?: boolean };

/** 工作区是 Codex 身份的一部分，不能只用邮箱去重。 */
export function accountIdentity(info: Partial<CodexAccountInfo>): string {
  const user = info.userId?.trim() || info.email?.trim().toLowerCase() || "";
  const workspace = info.accountId?.trim() || "";
  return user || workspace ? [user, workspace].join("|") : "";
}

/** 仅靠本地身份保存的副本可能已失效，不能遮住同账号还有的正常备份。 */
function backupPriority(item: Item) {
  if (item.status !== "signed_in") return 0;
  return item.reason === "recovery" ? 1 : 2;
}

/** 账号只显示一次。当前读数、备份实时读数和上次查看时间各自独立。 */
export function AccountList({ id, distro, runtimeId, open, currentAccount, signedOut, usage, service, onLogin, onApplied }: {
  id: BuiltInSessionProviderId; distro?: string; runtimeId?: string; open: boolean; currentAccount: CodexAccountInfo | null; signedOut?: boolean;
  service?: { current: string };
  usage?: AccountUsageSummary; onLogin: (email?: string, expected?: string | null, runtimeId?: string) => void; onApplied: () => void;
}) {
  const { t } = useTranslation(["settings", "common", "providers"]);
  const [pending, setPending] = useState<string>();
  const [feedback, setFeedback] = useState<{ ok: boolean; key: string }>();
  const codex = id === "codex";
  const direct = codex || id === "grok";
  const email = currentAccount?.email || usage?.email;
  const currentId = codex ? currentAccount && (!currentAccount.authMode || currentAccount.authMode === "chatgpt")
    ? accountIdentity(currentAccount) : "" : email?.trim().toLowerCase() || "";
  // 身份和列表成组更新，避免切换时把新账号插进上一份列表。
  const account = useMemo<Item | undefined>(() => !signedOut || usage?.windows.length
    ? { ...currentAccount, email, usage, id: currentId } : undefined, [currentAccount, email, usage, currentId, signedOut]);
  const [state, setState] = useState<List>({ items: [], account, loading: true });
  const scope = !open ? "closed" : signedOut ? "signedOut" : currentId;
  const beginList = useLatestRequest(scope);
  const beginConfirmation = useLatestRequest(scope);

  /** 先展示身份，再逐项更新备份读数，已换引擎或已删除的记录不接收旧结果。 */
  const refreshList = useCallback(async () => {
    const isCurrent = beginList();
    setFeedback(prev => prev?.ok ? prev : undefined);
    setState(prev => ({ ...prev, loading: true }));
    try {
      if (id !== "codex") {
        if (service) {
          setState({ account, current: service.current, runtimeId, items: [] });
          return;
        }
        const res = await window.host.providers.accounts({ providerId: id, action: "list" });
        if (!isCurrent()) return;
        // 默认发行版可能在显示额度后改变，旧额度不能和新环境的历史拼在一起。
        if (res.ok && (id === "grok" ? runtimeId && res.runtimeId !== runtimeId : res.distro?.toLowerCase() !== distro?.toLowerCase())) {
          setState({ items: [], stale: true });
          return;
        }
        if (!res.ok || !res.items || (id === "grok" && (!res.runtimeId || res.current === undefined || res.service ||
          Boolean(signedOut) !== (res.current === null) || (usage?.accountId && usage.accountId !== res.current) ||
          (res.currentEmail && currentId && res.currentEmail.trim().toLowerCase() !== currentId)))) throw new Error();
        const others = res.items.filter(item => id === "grok" ? item.id !== res.current : !currentId || item.email?.trim().toLowerCase() !== currentId);
        const shown = account && !account.email && res.currentEmail ? { ...account, email: res.currentEmail } : account;
        setState({ account: shown, current: res.current, runtimeId: res.runtimeId, items: others
          .map(item => ({ ...item, usage: summarizeAccountUsage(id, item.snapshot) })) });
        return;
      }
      const res = await window.host.codex.listAuthBackups();
      if (!isCurrent()) return;
      if (!res.ok || !res.items) throw new Error(res.error);
      // 新旧签名可能指向同一账号，只查询最新的已登录副本，身份不明的记录仍可逐条清理。
      const backups = new Map<string, Item & { updatedAt: number }>();
      for (const item of res.items) {
        const identity = accountIdentity(item);
        const key = identity || item.id;
        const previous = backups.get(key);
        const priority = previous ? backupPriority(previous) - backupPriority(item) : 0;
        const preferPrevious = previous && (priority > 0 || (priority === 0 && previous.updatedAt >= item.updatedAt));
        const selected = preferPrevious ? previous : item;
        backups.set(key, { ...selected, hasCopies: !!previous,
          reading: selected.status === "signed_in" && !!identity && identity !== currentId });
      }
      const items = Array.from(backups.values());
      setState({ items, account });
      // 两个请求共享队列，单个超时不会卡住其余账号，也不一次发出全部请求。
      const queue = items.filter(item => item.reading).values();
      async function readNext() {
        for (const item of queue) {
          if (!isCurrent()) return;
          const result = await window.host.codex.getBackupUsage(item.id).catch(() => null);
          if (!isCurrent()) return;
          const usage = summarizeAccountUsage("codex", result?.ok ? result.snapshot : undefined);
          setState(prev => ({ ...prev, items: prev.items.map(row => row.id === item.id
            ? { ...row, reading: false, usage, expired: result?.expired } : row) }));
        }
      }
      await Promise.all([readNext(), readNext()]);
    } catch (error) {
      if (isCurrent()) {
        setFeedback(undefined);
        setState({ items: [], account: id === "grok" ? undefined : account, error: codex ? codexBackupErrorKey(error, "loadFailed") : "settings:accounts.listFailed" });
      }
    }
  }, [beginList, id, distro, runtimeId, currentId, codex, account, service, signedOut, usage?.accountId]);

  useEffect(() => {
    if (open) void refreshList();
  }, [open, refreshList]);

  if (state.stale) return <p role="alert">{t("settings:accounts.unavailable")}</p>;
  const shown = state.account;
  const changing = shown?.id !== account?.id;
  const busy = !open || state.loading || changing || !!pending;
  const active = codex && shown?.id ? state.items.find(item => accountIdentity(item) === shown.id) : undefined;
  /** 邮箱决定行序，同邮箱再按工作区或账号编号区分，不受登录状态和读数更新时间影响。 */
  function rowKey(item: Item) {
    const address = item.email?.trim().toLowerCase();
    if (codex) return [address, accountIdentity(item) || item.id].join("|");
    if (id === "grok") return [address, item === shown ? state.current : item.id].join("|");
    return address || item.id;
  }
  const rows = state.items.filter(item => item !== active);
  if (shown) rows.push(shown);
  rows.sort((a, b) => rowKey(a).localeCompare(rowKey(b)));
  /** 当前行与备份行使用同一套套餐名称。 */
  function planName(value?: string | null) {
    return codex && value ? t("settings:codexAccount.plan." + value, { defaultValue: value }) : value;
  }

  /** 对话框关闭后再核对一次页面身份，防止把旧操作应用到另一个账号。 */
  async function apply(item: Item, switching: boolean) {
    if (busy) return;
    const isCurrent = beginConfirmation();
    const label = [item.email, item.plan, item.accountId, !item.email && item.userId].filter(Boolean).join(" · ") || item.id;
    const fallback = switching ? "switchFailed" : "deleteFailed";
    setPending(item.id);
    try {
      const confirmed = await confirmAction({
        title: t(switching ? codex ? "settings:codexAccount.switch.switchConfirm" : "settings:accounts.switchGrok"
          : direct ? "settings:codexAccount.switch.deleteConfirm" : "settings:accounts.removeHistory"),
        message: switching ? [label, t("settings:codexAccount.switch.switchWarning")].join("\n\n") : label,
        confirmLabel: t(switching ? "settings:codexAccount.switch.switch" : "common:delete"),
      });
      if (!confirmed) return;
      if (!isCurrent()) {
        setFeedback({ ok: false, key: "settings:codexAccount.switch.accountChanged" });
        return;
      }
      setFeedback(undefined);
      const res = id !== "codex" ? await window.host.providers.accounts({
        providerId: id, action: switching ? "apply" : "remove", id: item.id, expected: state.current, runtimeId: state.runtimeId,
      })
        : switching ? await window.host.codex.applyAuthBackup({ id: item.id, expected: currentAccount, runtimeId })
        : await window.host.codex.deleteAuthBackup({ id: item.id });
      if (!res?.ok && id === "grok" && switching) {
        if (res?.error === "GROK_ACCOUNT_REAUTH") {
          setState(prev => ({ ...prev, items: prev.items.map(row => row.id === item.id ? { ...row, renewFailed: true } : row) }));
          setFeedback({ ok: false, key: "settings:accounts.grokReauth" });
        } else {
          const key = res?.error === "GROK_ACCOUNT_RESTORED" ? "settings:codexAccount.switch.restored"
            : res?.error === "GROK_USAGE_FORBIDDEN" ? "settings:accounts.status.forbidden" : "settings:accounts.grokFailed";
          setFeedback({ ok: false, key });
        }
        return;
      }
      if (!res?.ok) throw new Error(res?.error);
      setFeedback({ ok: true, key: switching ? "settings:codexAccount.switch.switchSuccess"
        : direct ? "settings:codexAccount.switch.deleteSuccess" : "settings:accounts.removed" });
      if (!switching) {
        setState(prev => ({ ...prev, items: prev.items.filter(row => row.id !== item.id) }));
        if (item.hasCopies && isCurrent()) void refreshList();
      } else {
        notifyAccountChange(id, "settings-switch");
        if (!codex) onApplied();
      }
    } catch (error) {
      setFeedback({ ok: false, key: codexBackupErrorKey(error, fallback) });
    } finally {
      setPending(undefined);
    }
  }

  /** 移除的是本机保存的候选账号或历史读数，不执行退出登录。 */
  function removeButton(item: Item) {
    const title = t("settings:codexAccount.switch.delete") + " · " + (item.email || item.id);
    return <Button size="xs" variant="ghost" className="!px-1.5 text-[var(--cf-panel-secondary)]" disabled={busy}
      title={title} aria-label={title} onClick={() => void apply(item, false)}><Trash2 size={14} /></Button>;
  }

  return <div className="space-y-3">
    <div className="quota-list empty:hidden" role="list" aria-label={t("settings:accounts.manage")}>
      {rows.map(item => {
        const key = rowKey(item);
        if (item === shown) return <AccountRow key={key} name={item.email || item.accountId || item.userId || t("providers:items." + id)}
          plan={planName(item.plan) || item.usage?.plan} usage={item.usage} current={!changing}>
          {changing ? t("settings:loading") : <span className="flex items-center gap-1 px-2 text-xs font-semibold text-[var(--cf-panel-selected)]"><Check size={14} />
            {t(id === "antigravity" || service ? "settings:accounts.service" : "settings:accounts.current")}</span>}
          {active && removeButton(active)}
        </AccountRow>;
        const invalid = codex && (item.status !== "signed_in" || !accountIdentity(item));
        const reauth = !direct || item.expired || item.renewFailed;
        const label = item.email || item.accountId || item.userId || item.id;
        const workspace = item.email && item.accountId && rows.some(other => other !== item && other.email === item.email);
        const caption = [planName(item.plan), workspace && item.accountId?.slice(-8)].filter(Boolean).join(" · ");
        const action = t(item.expired || item.renewFailed ? "settings:accounts.reauth" : !direct ? "settings:accounts.signInAs" : "settings:codexAccount.switch.switch");
        return <AccountRow key={key} name={label} plan={caption} usage={item.usage} observedAt={item.observedAt}
          message={invalid ? t("settings:codexAccount.switch.invalidBackup") : item.expired ? t("settings:accounts.expired") : item.reading ? t("settings:loading") : undefined}>
          <Button size="xs" variant="outline" aria-label={action + " · " + label} disabled={busy || invalid || item.reading || (codex && !currentId && !signedOut)}
            onClick={() => reauth ? onLogin(item.email ?? undefined, state.current, state.runtimeId) : void apply(item, true)}>{action}</Button>
          {removeButton(item)}
        </AccountRow>;
      })}
    </div>
    {state.error && <div role="alert" className="text-xs text-[var(--cf-red)]">{t(state.error)}</div>}
    {feedback && <div role={feedback.ok ? "status" : "alert"} className={feedback.ok ? "text-xs" : "text-xs text-[var(--cf-red)]"}>{t(feedback.key)}</div>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="outline" size="sm" className="gap-1.5" disabled={!open || !!pending || (id === "grok" && (!!state.error || state.loading))}
        onClick={() => onLogin(undefined, state.current, state.runtimeId)}><Plus size={14} />{t("settings:accounts.open", { engine: t("providers:items." + id) })}</Button>
      {!direct && <span className="text-xs text-[var(--cf-panel-secondary)]">{t("settings:accounts.historyHint")}</span>}
    </div>
  </div>;
}
