// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { confirmAction } from "@/lib/message-dialog";
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Check, Info, KeyRound, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { AntigravityKeyProfilesResult, AntigravityKeyProfilesState } from "@/types/host";

type Draft = { id?: string; name: string; apiKey: string; baseUrl: string; model: string };
type Store = { keys: AntigravityKeyProfilesState; manageOpen: boolean; ready: boolean };

const EMPTY_DRAFT: Draft = { name: "", apiKey: "", baseUrl: "", model: "" };

// 顶栏钥匙标记、悬停面板与管理弹窗共用一份状态；弹窗放在悬停面板外，避免面板收起时被一起卸载。
let store: Store = { keys: { activeId: "", profiles: [] }, manageOpen: false, ready: false };
let loaded = false;
const listeners = new Set<() => void>();

/**
 * 更新共享状态并通知订阅者。
 */
function setStore(patch: Partial<Store>): void {
  store = { ...store, ...patch };
  for (const listener of listeners) listener();
}

/**
 * 执行一次主进程 Key 操作并广播结果；成功返回空串，失败返回错误文案。
 */
export async function runAntigravityKeyAction(action: () => Promise<AntigravityKeyProfilesResult>): Promise<string> {
  try {
    const res = await action();
    if (res?.ok && res.state) {
      setStore({ keys: res.state, ready: true });
      return "";
    }
    return String(res?.error || "unknown error");
  } catch (e: any) {
    return String(e?.message || e);
  }
}

/**
 * 订阅共享状态；首次订阅时从主进程读取 Key 列表。
 */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!loaded) {
    loaded = true;
    void runAntigravityKeyAction(() => window.host.antigravity.keys.list()).then(() => {
      if (!store.ready) setStore({ ready: true });
    });
  }
  return () => { listeners.delete(listener); };
}

/**
 * 读取共享状态。
 */
export function useAntigravityKeyStore(): Store {
  return useSyncExternalStore(subscribe, () => store);
}

/**
 * 顶栏 Antigravity 图标旁的钥匙标记：仅在启用 API Key 时显示。
 */
export const AntigravityKeyIndicator: React.FC = () => {
  const { keys } = useAntigravityKeyStore();
  const active = keys.profiles.find((p) => p.id === keys.activeId);
  if (!active) return null;
  return <KeyRound className="h-3 w-3 shrink-0 text-[var(--cf-accent)]" aria-label={active.name} />;
};

/**
 * 用量悬停面板底部的登录方式切换，只影响之后新开的 Antigravity 终端。
 */
export const AntigravityKeySection: React.FC = () => {
  const { keys } = useAntigravityKeyStore();
  const [error, setError] = useState("");

  useEffect(() => {
    // 其它窗口可能已切换，面板展开时重新读取一次。
    void runAntigravityKeyAction(() => window.host.antigravity.keys.list());
  }, []);

  /** 切换启用的 Key；空串表示跟随 CLI 配置。 */
  const select = async (id: string) => setError(await runAntigravityKeyAction(() => window.host.antigravity.keys.setActive({ id })));

  return <AntigravityKeyOptions keys={keys} select={select} error={error} allowManage={Boolean(window.host.antigravity?.keys?.save)} />;
};

/** 顶栏和设置预览共用选择列表，预览只传入脱敏档案和草稿操作。 */
export function AntigravityKeyOptions({ keys, select, error, allowManage }: {
  keys: AntigravityKeyProfilesState;
  select: (id: string) => void;
  error?: string;
  allowManage?: boolean;
}) {
  const { t } = useTranslation(["common"]);
  const options = [
    { id: "", name: t("common:antigravityKeys.cliDefault", "跟随 CLI 配置"), hint: "" },
    ...keys.profiles.map((p) => ({ id: p.id, name: p.name, hint: p.keyHint })),
  ];
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs text-[var(--cf-text-secondary)]">
        <span className="font-apple-medium">{t("common:antigravityKeys.sectionTitle", "新开终端的登录方式")}</span>
        {allowManage && <button
          type="button"
          className="rounded-apple-sm px-1.5 py-0.5 text-[var(--cf-accent)] hover:bg-[var(--cf-surface-hover)]"
          onClick={() => setStore({ manageOpen: true })}
        >
          {t("common:antigravityKeys.manage", "管理")}
        </button>}
      </div>
      {options.map((option) => {
        const selected = option.id === keys.activeId;
        return (
          <button
            key={option.id || "official"}
            type="button"
            role="radio"
            aria-checked={selected}
            className={cn(
              "flex items-center gap-2 rounded-apple-sm px-2 py-1.5 text-left text-xs hover:bg-[var(--cf-surface-hover)]",
              selected ? "text-[var(--cf-text-primary)]" : "text-[var(--cf-text-secondary)]",
            )}
            onClick={() => void select(option.id)}
          >
            <Check className={cn("h-3.5 w-3.5 shrink-0 text-[var(--cf-accent)]", selected ? "opacity-100" : "opacity-0")} />
            <span className="min-w-0 flex-1 truncate">{option.name}</span>
            {option.hint ? <span className="shrink-0 font-mono text-[var(--cf-text-muted)]">{option.hint}</span> : null}
          </button>
        );
      })}
      {error ? <div className="text-xs text-[var(--cf-red)]">{error}</div> : null}
    </div>
  );
}

/**
 * Key 管理弹窗：增删改 Key，由悬停面板里的“管理”打开。
 */
export const AntigravityKeyManagerDialog: React.FC = () => {
  const { t } = useTranslation(["common"]);
  const { keys, manageOpen } = useAntigravityKeyStore();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!manageOpen) return;
    setDraft(null);
    setError("");
  }, [manageOpen]);

  /** 执行一次操作并维护忙碌与错误状态。 */
  const run = async (action: () => Promise<AntigravityKeyProfilesResult>): Promise<boolean> => {
    setBusy(true);
    const message = await runAntigravityKeyAction(action);
    setBusy(false);
    setError(message);
    return !message;
  };

  /** 保存表单；成功后回到列表。 */
  const saveDraft = async () => {
    if (draft && await run(() => window.host.antigravity.keys.save(draft)))
      setDraft(null);
  };

  /** 删除前确认，避免误删已保存的 Key。 */
  const removeProfile = async (id: string, name: string) => {
    if (!await confirmAction({ title: t("common:antigravityKeys.confirmRemove", { name }), confirmLabel: t("common:delete") }))
      return;
    void run(() => window.host.antigravity.keys.remove({ id }));
  };

  /** 渲染一个带标签的输入框。 */
  const field = (label: string, key: keyof Omit<Draft, "id">, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="flex flex-col gap-1.5 text-sm text-[var(--cf-text-secondary)]">
      {label}
      <Input value={draft?.[key] || ""} onChange={(e) => setDraft((prev) => (prev ? { ...prev, [key]: e.target.value } : prev))} {...props} />
    </label>
  );

  return (
    <Dialog open={manageOpen} onOpenChange={(open) => { if (!busy) setStore({ manageOpen: open }); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("common:antigravityKeys.dialogTitle", "Antigravity API Key")}</DialogTitle>
          <DialogDescription>{t("common:antigravityKeys.dialogDesc", "添加后自动启用，供新开的终端使用。编辑已有密钥不会切换当前选择。")}</DialogDescription>
        </DialogHeader>

        <div className="mb-4 flex items-start gap-2 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-3 py-2.5 text-xs text-[var(--cf-text-secondary)]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t("common:antigravityKeys.isolationHint", "自定义密钥只在 CodexFlow 新开的终端中生效。要使用 CC Switch 或原有登录方式，请在顶栏选择“跟随 CLI 配置”。")}</span>
        </div>

        {draft ? (
          <div className="flex flex-col gap-3">
            {field(t("common:antigravityKeys.fields.name", "名称"), "name", { autoFocus: true, placeholder: t("common:antigravityKeys.fields.namePlaceholder", "例如：中转 A") })}
            {field("API Key", "apiKey", { type: "password", autoComplete: "off", placeholder: draft.id ? t("common:antigravityKeys.fields.keyKeep", "留空则保持原 Key") : "GEMINI_API_KEY" })}
            {field(t("common:antigravityKeys.fields.baseUrl", "接口地址（可选）"), "baseUrl", { placeholder: t("common:antigravityKeys.fields.baseUrlPlaceholder", "留空使用 Google 官方接口") })}
            {field(t("common:antigravityKeys.fields.model", "模型（可选）"), "model", { placeholder: t("common:antigravityKeys.fields.modelPlaceholder", "agy 里 /model 显示的名称，如 Gemini 3.8 Flash (Low)") })}
          </div>
        ) : keys.profiles.length === 0 ? (
          <div className="rounded-apple border border-dashed border-[var(--cf-border)] px-3 py-6 text-center text-sm text-[var(--cf-text-muted)]">
            {t("common:antigravityKeys.empty", "还没有保存 API Key")}
          </div>
        ) : (
          <div className="flex max-h-[320px] flex-col gap-2 overflow-y-auto">
            {keys.profiles.map((p) => (
              <div key={p.id} className="flex items-center gap-3 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-3 py-2.5 shadow-apple-xs">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-apple-medium text-[var(--cf-text-primary)]">{p.name}</span>
                    {p.id === keys.activeId ? <Badge variant="outline">{t("common:antigravityKeys.inUse", "使用中")}</Badge> : null}
                  </div>
                  <div className="truncate text-xs text-[var(--cf-text-muted)]">
                    {[p.keyHint, p.baseUrl || t("common:antigravityKeys.officialEndpoint", "Google 官方接口"), p.model].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <Button size="icon-sm" variant="ghost" title={t("common:antigravityKeys.edit", "编辑")} onClick={() => { setError(""); setDraft({ id: p.id, name: p.name, apiKey: "", baseUrl: p.baseUrl, model: p.model }); }}>
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                <Button size="icon-sm" variant="ghost" title={t("common:antigravityKeys.remove", "删除")} disabled={busy} onClick={() => removeProfile(p.id, p.name)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}

        {error ? <div className="mt-3 text-xs text-[var(--cf-red)]">{error}</div> : null}

        <div className="mt-5 flex justify-end gap-2">
          {draft ? (
            <>
              <Button variant="outline" data-cf-dialog-cancel="true" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>
                {t("common:cancel", "取消")}
              </Button>
              <Button data-cf-dialog-primary="true" disabled={busy || !draft.name.trim() || (!draft.id && !draft.apiKey.trim())} onClick={() => void saveDraft()}>
                {draft.id ? t("common:save", "保存") : t("common:antigravityKeys.saveAndUse", "保存并启用")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" className="gap-1.5" onClick={() => { setError(""); setDraft({ ...EMPTY_DRAFT }); }}>
                <Plus className="h-3.5 w-3.5" />
                {t("common:antigravityKeys.add", "添加 Key")}
              </Button>
              <Button data-cf-dialog-primary="true" onClick={() => setStore({ manageOpen: false })}>
                {t("common:antigravityKeys.done", "完成")}
              </Button>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
