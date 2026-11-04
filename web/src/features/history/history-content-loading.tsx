// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React from "react";

/** 正文准备完成前只显示占位，避免用户先看到截断文本或未排版内容。 */
export function HistoryContentLoading({ label, messageKey }: { label: string; messageKey?: string }) {
  return (
    <div role="status" aria-label={label} aria-busy="true" data-history-content-loading data-history-message-key={messageKey} data-history-body-pending={messageKey ? true : undefined} className="min-h-24 animate-pulse rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] p-3">
      <div aria-hidden="true" className="space-y-3">
        <div className="h-3 w-20 rounded bg-[var(--cf-surface-muted)]" />
        <div className="h-3 w-full rounded bg-[var(--cf-surface-muted)]" />
        <div className="h-3 w-2/3 rounded bg-[var(--cf-surface-muted)]" />
      </div>
    </div>
  );
}
