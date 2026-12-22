// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import React from "react";
import { ChevronsUpDown } from "lucide-react";
import { SelectTrigger } from "@/components/ui/select";
import { cn } from "@/lib/utils";

/** 简单选项共用一行，说明与右侧控件分别对齐。 */
export function SettingsRow({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div>
        <div className="font-medium">{label}</div>
        {help && <p>{help}</p>}
      </div>
      {children}
    </div>
  );
}

/** 统一设置页的下拉提示，保留原控件的键盘和弹层行为。 */
export function SettingsSelectTrigger({ className, children, ...props }: React.ComponentProps<typeof SelectTrigger>) {
  return (
    <SelectTrigger {...props} className={cn("settings-select", className)}>
      {children}
      <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-[var(--cf-text-secondary)]" aria-hidden />
    </SelectTrigger>
  );
}
