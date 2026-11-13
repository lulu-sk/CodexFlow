// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { HISTORY_CUSTOM_TITLE_MAX_LENGTH } from "../../../../electron/agentSessions/shared/sessionLabel";

/** 编辑一条会话的显示名，保存失败时保留输入供重试。 */
export function HistoryRenameDialog({ currentTitle, automaticTitle, onSave, onClose }: {
  currentTitle?: string; automaticTitle: string; onSave: (title: string) => Promise<void>; onClose: () => void;
}) {
  const { t } = useTranslation(["history", "common"]);
  const initialTitle = (currentTitle || automaticTitle).replace(/[\r\n]/g, " ").slice(0, HISTORY_CUSTOM_TITLE_MAX_LENGTH);
  const [title, setTitle] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  /** 保存或恢复自动名称，成功后再关闭弹窗。 */
  async function save(next: string): Promise<void> {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await onSave(next.trim());
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent className="w-[440px] max-w-[calc(100%_-_2rem)]" role="dialog" aria-modal="true" aria-labelledby="cf-history-rename-heading">
        <DialogHeader>
          <DialogTitle id="cf-history-rename-heading">{t("history:renameSession")}</DialogTitle>
        </DialogHeader>
        <Input
          aria-label={t("history:sessionTitle")}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onFocus={(event) => event.target.select()}
          placeholder={automaticTitle}
          maxLength={HISTORY_CUSTOM_TITLE_MAX_LENGTH}
          disabled={saving}
          autoFocus
        />
        {failed && <p role="alert" className="mt-2 text-sm text-[var(--cf-red)]">{t("history:renameSessionFailed")}</p>}
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          {currentTitle && <Button size="sm" variant="ghost" className="mr-auto text-[var(--cf-text-secondary)]" disabled={saving} onClick={() => void save("")}>{t("history:restoreAutomaticTitle")}</Button>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="outline" data-cf-dialog-cancel="true" disabled={saving} onClick={onClose}>{t("common:cancel")}</Button>
            <Button size="sm" data-cf-dialog-primary="true" disabled={saving || !title.trim() || title.trim() === initialTitle.trim()} onClick={() => void save(title)}>{t("common:save")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
