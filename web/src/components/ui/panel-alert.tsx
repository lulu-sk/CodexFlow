// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import * as React from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

const TONES = {
  success: { Icon: CheckCircle2, color: "var(--cf-green)" },
  error: { Icon: AlertCircle, color: "var(--cf-red)" },
};

/** 紧凑提示弹窗：状态图标、标题、说明和底栏按钮，供关于与更新的小弹窗共用。 */
export function PanelAlert({ open, onOpenChange, tone, title, message, detail, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tone?: keyof typeof TONES;
  title: React.ReactNode;
  message: React.ReactNode;
  detail?: React.ReactNode;
  children: React.ReactNode;
}) {
  const mark = tone && TONES[tone];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="cf-panel w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden p-0">
        <div className="flex items-start gap-3 px-5 py-4">
          {mark && <mark.Icon className="mt-px size-5 shrink-0" style={{ color: mark.color }} aria-hidden="true" />}
          <div className="min-w-0 flex-1">
            <DialogTitle className="cf-panel-heading">{title}</DialogTitle>
            <p className="mt-1 text-[var(--cf-panel-secondary)]">{message}</p>
            {detail ? <p className="cf-panel-note mt-2 break-words">{detail}</p> : null}
          </div>
        </div>
        <div className="cf-panel-bar flex justify-end gap-2 px-4 py-2.5">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
