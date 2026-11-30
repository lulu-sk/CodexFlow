// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useId, useRef, useState } from "react";
import { Loader2, SlidersHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { StartupOptionId, StartupOptionValues, StartupOptions } from "./startup-options";

/** 集中显示待确认的启动选项，只在点击保存时提交草稿。 */
export function StartupOptionsDialog({ options, onSave, onDefer }: {
  options: StartupOptions;
  onSave: (values: StartupOptionValues) => Promise<void>;
  onDefer: () => void;
}) {
  const { t } = useTranslation("settings");
  const id = useId();
  const [values, setValues] = useState(options.values);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const submitting = useRef(false);

  /** 保存失败时保留草稿，以便重试或调整选项。 */
  async function save() {
    if (submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setFailed(false);
    try {
      await onSave(values);
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog open>
      <DialogContent
        className="w-[calc(100%-2rem)] max-w-[510px] bg-[var(--cf-surface-solid)]"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        data-cf-dialog-enter-auto-confirm="false"
        onKeyDown={(event) => {
          if (event.key !== "Tab") return;
          const controls = event.currentTarget.querySelectorAll<HTMLElement>("input:enabled, button:enabled");
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.target !== (event.shiftKey ? first : last)) return;
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }}
      >
        {/* 图标与标题横排，减少纵向留白 */}
        <DialogHeader className="mb-5 flex items-start gap-3.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-apple-lg bg-[var(--cf-accent)]/10 text-[var(--cf-accent)]">
            <SlidersHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />
          </div>
          <div className="min-w-0 pt-0.5">
            <DialogTitle id={`${id}-title`} className="mb-1 text-lg font-apple-semibold text-[var(--cf-text-primary)]">
              {options.confirmed.size ? t("startupOptions.updateTitle") : t("startupOptions.title")}
            </DialogTitle>
            <DialogDescription id={`${id}-description`}>{t("startupOptions.description")}</DialogDescription>
          </div>
        </DialogHeader>
        <div className="overflow-hidden rounded-apple-lg border border-[var(--cf-border)] divide-y divide-[var(--cf-border)]">
          {(Object.keys(options.values) as StartupOptionId[]).map((key, index) => (
            <label key={key} className="flex cursor-pointer items-center gap-5 px-4 py-3.5 transition-colors hover:bg-[var(--cf-surface-hover)]">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-[var(--cf-text-primary)]" id={`${id}-${key}-label`}>
                  {t(`startupOptions.${key}.label`)}
                  {key !== "codexUltrafast" ? (
                    <span className="rounded-full bg-[var(--cf-accent)]/10 px-2 py-px text-[11px] font-medium leading-4 text-[var(--cf-accent)]">
                      {t("startupOptions.recommended")}
                    </span>
                  ) : null}
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-[var(--cf-text-secondary)]" id={`${id}-${key}-detail`}>
                  {key === "yolo" && !options.applyYoloToExisting ? t("startupOptions.yolo.futureDetail") : t(`startupOptions.${key}.detail`)}
                </span>
              </span>
              {/* 保留原生复选框以维持可访问性与键盘操作，视觉上呈现为开关 */}
              <span className="relative inline-flex shrink-0">
                <input
                  type="checkbox"
                  autoFocus={index === 0}
                  className="peer sr-only"
                  checked={values[key] === true}
                  disabled={saving}
                  aria-labelledby={`${id}-${key}-label`}
                  aria-describedby={`${id}-${key}-detail`}
                  onChange={(event) => setValues({ ...values, [key]: event.currentTarget.checked })}
                />
                <span
                  aria-hidden="true"
                  className="h-5 w-9 rounded-full bg-slate-300 dark:bg-white/20 transition-colors peer-checked:bg-[var(--cf-accent)] peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--cf-accent)]/40 peer-focus-visible:ring-offset-2 peer-disabled:opacity-50"
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
                />
              </span>
            </label>
          ))}
        </div>
        {failed ? <p role="alert" className="mt-3 text-sm text-[var(--cf-red)]">{t("startupOptions.saveError")}</p> : null}
        <div className="mt-5 flex gap-2">
          {failed ? <Button type="button" variant="ghost" data-cf-dialog-cancel="true" onClick={() => onDefer()}>{t("startupOptions.defer")}</Button> : null}
          <Button type="button" className="ml-auto" disabled={saving} onClick={() => void save()}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {saving && values.codexUltrafast ? t("providers.codexUltrafast.preparing") : t("startupOptions.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
