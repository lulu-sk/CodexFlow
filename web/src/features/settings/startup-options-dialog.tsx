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
        <DialogHeader>
          <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-apple bg-[var(--cf-surface-hover)] text-[var(--cf-text-secondary)]">
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          </div>
          <DialogTitle id={`${id}-title`}>
            {options.confirmed.size ? t("startupOptions.updateTitle") : t("startupOptions.title")}
          </DialogTitle>
          <DialogDescription id={`${id}-description`}>{t("startupOptions.description")}</DialogDescription>
        </DialogHeader>
        <div className="divide-y divide-[var(--cf-border)] rounded-apple-lg border border-[var(--cf-border)]">
          {(Object.keys(options.values) as StartupOptionId[]).map((key, index) => (
            <label key={key} className="flex cursor-pointer items-center gap-4 rounded-apple px-3.5 py-3 transition-colors hover:bg-[var(--cf-surface-hover)]">
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium" id={`${id}-${key}-label`}>
                  {t(`startupOptions.${key}.label`)}
                  <span className="rounded-md bg-[var(--cf-surface-hover)] px-1.5 py-0.5 text-xs font-normal text-[var(--cf-text-secondary)]">
                    {t("startupOptions.recommended")}
                  </span>
                </span>
                <span className="mt-1 block text-xs leading-relaxed text-[var(--cf-text-secondary)]" id={`${id}-${key}-detail`}>
                  {key === "yolo" && !options.applyYoloToExisting ? t("startupOptions.yolo.futureDetail") : t(`startupOptions.${key}.detail`)}
                </span>
              </span>
              <input
                type="checkbox"
                autoFocus={index === 0}
                className="h-4 w-4 shrink-0 accent-[var(--cf-accent)]"
                checked={values[key] === true}
                disabled={saving}
                aria-labelledby={`${id}-${key}-label`}
                aria-describedby={`${id}-${key}-detail`}
                onChange={(event) => setValues({ ...values, [key]: event.currentTarget.checked })}
              />
            </label>
          ))}
        </div>
        {failed ? <p role="alert" className="mt-3 text-sm text-[var(--cf-red)]">{t("startupOptions.saveError")}</p> : null}
        <div className="mt-5 flex gap-2">
          {failed ? <Button type="button" variant="ghost" data-cf-dialog-cancel="true" onClick={() => onDefer()}>{t("startupOptions.defer")}</Button> : null}
          <Button type="button" className="ml-auto" disabled={saving} onClick={() => void save()}>
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            {t("startupOptions.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
