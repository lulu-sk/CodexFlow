// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, Info, KeyRound, Pencil, Plus, Settings2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { AntigravityKeyProfilesResult, AntigravityKeyProfilesState } from "@/types/host";

type Draft = { id?: string; name: string; apiKey: string; baseUrl: string; model: string };

const EMPTY_DRAFT: Draft = { name: "", apiKey: "", baseUrl: "", model: "" };

/**
 * Antigravity 登录方式切换：官方登录或某个 API Key，只影响之后新开的 Antigravity 终端。
 */
export const AntigravityKeySwitcher: React.FC = () => {
  const { t } = useTranslation(["common"]);
  const [state, setState] = useState<AntigravityKeyProfilesState>({ activeId: "", profiles: [] });
  const [manageOpen, setManageOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  /** 执行一次主进程操作并同步结果；失败时保留错误文案。 */
  const run = useCallback(async (action: () => Promise<AntigravityKeyProfilesResult>): Promise<boolean> => {
    setBusy(true);
    try {
      const res = await action();
      if (res?.ok && res.state) {
        setState(res.state);
        setError("");
        return true;
      }
      setError(String(res?.error || "unknown error"));
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
    return false;
  }, []);

  useEffect(() => {
    void run(() => window.host.antigravity.keys.list());
  }, [run]);

  const active = state.profiles.find((p) => p.id === state.activeId);
  const officialLabel = t("common:antigravityKeys.official", "官方登录");
  const triggerLabel = active ? active.name : officialLabel;

  /** 保存表单；成功后回到列表。 */
  const saveDraft = async () => {
    if (!draft) return;
    const ok = await run(() => window.host.antigravity.keys.save(draft));
    if (ok) setDraft(null);
  };

  /** 删除前确认，避免误删已保存的 Key。 */
  const removeProfile = (id: string, name: string) => {
    if (!window.confirm(String(t("common:antigravityKeys.confirmRemove", { name }))))
      return;
    void run(() => window.host.antigravity.keys.remove({ id }));
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "h-8 max-w-[168px] gap-1.5 px-2 border border-[var(--cf-border)] text-[var(--cf-text-secondary)] active:scale-100",
              active && "text-[var(--cf-accent)]",
            )}
            title={t("common:antigravityKeys.triggerTitle", { name: triggerLabel })}
            aria-label={t("common:antigravityKeys.triggerTitle", { name: triggerLabel })}
            // 多窗口时其它窗口可能已切换，展开前重新读取一次。
            onClick={() => void run(() => window.host.antigravity.keys.list())}
          >
            <KeyRound className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate text-xs">{triggerLabel}</span>
            <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[240px]">
          <DropdownMenuLabel>{t("common:antigravityKeys.menuTitle", "新开终端使用")}</DropdownMenuLabel>
          <DropdownMenuItem className="gap-2" onClick={() => void run(() => window.host.antigravity.keys.setActive({ id: "" }))}>
            <Check className={cn("h-3.5 w-3.5 shrink-0 text-[var(--cf-accent)]", active ? "opacity-0" : "opacity-100")} />
            <span className="truncate">{t("common:antigravityKeys.officialDetail", "官方登录（Google 账号）")}</span>
          </DropdownMenuItem>
          {state.profiles.map((p) => (
            <DropdownMenuItem key={p.id} className="gap-2" onClick={() => void run(() => window.host.antigravity.keys.setActive({ id: p.id }))}>
              <Check className={cn("h-3.5 w-3.5 shrink-0 text-[var(--cf-accent)]", p.id === state.activeId ? "opacity-100" : "opacity-0")} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <span className="shrink-0 font-mono text-xs text-[var(--cf-text-muted)]">{p.keyHint}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem className="gap-2" onClick={() => { setDraft(null); setError(""); setManageOpen(true); }}>
            <Settings2 className="h-3.5 w-3.5 shrink-0" />
            {t("common:antigravityKeys.manage", "管理 API Key…")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={manageOpen} onOpenChange={(open) => { if (!busy) setManageOpen(open); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("common:antigravityKeys.dialogTitle", "Antigravity API Key")}</DialogTitle>
            <DialogDescription>{t("common:antigravityKeys.dialogDesc", "在顶栏切换后，之后新开的 Antigravity 终端会用选中的 Key 启动。")}</DialogDescription>
          </DialogHeader>

          <div className="mb-4 flex items-start gap-2 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-3 py-2.5 text-xs text-[var(--cf-text-secondary)]">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t("common:antigravityKeys.isolationHint", "Key 只传给 CodexFlow 新开的 agy 进程，不写入任何 Antigravity 配置文件；在其它终端直接运行 agy 仍是官方登录。已打开的终端不受影响。")}</span>
          </div>

          {draft ? (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1.5 text-sm text-[var(--cf-text-secondary)]">
                {t("common:antigravityKeys.fields.name", "名称")}
                <Input value={draft.name} autoFocus placeholder={t("common:antigravityKeys.fields.namePlaceholder", "例如：中转 A")} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1.5 text-sm text-[var(--cf-text-secondary)]">
                API Key
                <Input
                  type="password"
                  autoComplete="off"
                  value={draft.apiKey}
                  placeholder={draft.id ? t("common:antigravityKeys.fields.keyKeep", "留空则保持原 Key") : "GEMINI_API_KEY"}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm text-[var(--cf-text-secondary)]">
                {t("common:antigravityKeys.fields.baseUrl", "接口地址（可选）")}
                <Input value={draft.baseUrl} placeholder={t("common:antigravityKeys.fields.baseUrlPlaceholder", "留空使用 Google 官方接口")} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} />
              </label>
              <label className="flex flex-col gap-1.5 text-sm text-[var(--cf-text-secondary)]">
                {t("common:antigravityKeys.fields.model", "模型（可选）")}
                <Input value={draft.model} placeholder={t("common:antigravityKeys.fields.modelPlaceholder", "agy 里 /model 显示的名称，如 Gemini 3.8 Flash (Low)")} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
              </label>
            </div>
          ) : state.profiles.length === 0 ? (
            <div className="rounded-apple border border-dashed border-[var(--cf-border)] px-3 py-6 text-center text-sm text-[var(--cf-text-muted)]">
              {t("common:antigravityKeys.empty", "还没有保存 API Key")}
            </div>
          ) : (
            <div className="flex max-h-[320px] flex-col gap-2 overflow-y-auto">
              {state.profiles.map((p) => (
                <div key={p.id} className="flex items-center gap-3 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] px-3 py-2.5 shadow-apple-xs">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-apple bg-[var(--cf-surface-hover)] text-xs font-apple-semibold">
                    {(p.name || "?").slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-apple-medium text-[var(--cf-text-primary)]">{p.name}</span>
                      {p.id === state.activeId ? <Badge variant="outline">{t("common:antigravityKeys.inUse", "使用中")}</Badge> : null}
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
                  {t("common:save", "保存")}
                </Button>
              </>
            ) : (
              <>
                <Button variant="outline" className="gap-1.5" onClick={() => { setError(""); setDraft({ ...EMPTY_DRAFT }); }}>
                  <Plus className="h-3.5 w-3.5" />
                  {t("common:antigravityKeys.add", "添加 Key")}
                </Button>
                <Button data-cf-dialog-primary="true" onClick={() => setManageOpen(false)}>
                  {t("common:antigravityKeys.done", "完成")}
                </Button>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
};
