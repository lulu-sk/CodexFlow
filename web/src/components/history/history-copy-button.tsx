// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useCallback } from "react";
import { ChevronDown, Copy as CopyIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button, type ButtonProps } from "@/components/ui/button";
import { copyTextCrossPlatform, type CopyTextOptions } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

export const HistoryBlockMenuContext = React.createContext<((trigger: HTMLButtonElement, text: string) => void) | null>(null);

type HistoryCopyButtonProps = {
  text: string | (() => string);
  label?: string;
  labelKey?: string;
  copyOptions?: CopyTextOptions;
  onCopyResult?: (success: boolean) => void;
  iconClassName?: string;
} & Omit<ButtonProps, "children" | "onClick">;

const HistoryCopyButton = React.forwardRef<HTMLButtonElement, HistoryCopyButtonProps>((props, ref) => {
  const { text, label, labelKey, copyOptions, onCopyResult, iconClassName, size, variant, className, ...rest } = props;
  const { t } = useTranslation(["history"]);

  // 统一组装复制提示文字，若未显式传入则默认使用 history:copyBlock
  const labelText = String(label ?? (labelKey ? t(labelKey) : t("history:copyBlock")) ?? "");

  const handleCopy = useCallback(async () => {
    const success = await copyTextCrossPlatform(typeof text === "function" ? text() : text, {
      preferBrowser: true,
      ...(copyOptions ?? {})
    });
    if (onCopyResult) {
      onCopyResult(success);
    }
    return success;
  }, [copyOptions, onCopyResult, text]);

  return (
    <Button
      ref={ref}
      size={size ?? "icon"}
      variant={variant ?? "ghost"}
      className={className}
      title={labelText}
      aria-label={labelText}
      onClick={handleCopy}
      {...rest}
    >
      <CopyIcon className={iconClassName ?? "h-4 w-4"} />
    </Button>
  );
});

HistoryCopyButton.displayName = "HistoryCopyButton";

/** 消息与内嵌代码分别停在第一、第二行，随各自的内容块离开视口。 */
export function HistoryBlockHeader({ text, children, nested, className }: {
  text: string; children?: React.ReactNode; nested?: boolean; className?: string;
}) {
  const { t } = useTranslation("history");
  const openMenu = React.useContext(HistoryBlockMenuContext);
  /** 右键和箭头共用同一入口，始终使用该按钮对应的原文。 */
  function showActions(event: React.MouseEvent<HTMLButtonElement>) {
    if (!openMenu) return;
    event.preventDefault();
    event.stopPropagation();
    openMenu(event.currentTarget, text);
  }

  return <div data-history-search-ignore className={cn(
    "flex h-8 min-w-0 select-none items-center justify-between gap-2 bg-inherit pr-4 text-xs backdrop-blur-apple",
    openMenu && (nested ? "sticky top-8 z-10" : "sticky top-0 z-20"),
    nested ? "border-b border-[var(--cf-border)] pl-3" : "mb-1", className,
  )}>
    <span className="min-w-0 truncate">{children}</span>
    <span className="cf-history-copy-actions flex shrink-0 items-center">
      <HistoryCopyButton type="button" text={text} size="icon-sm" disabled={!text} onContextMenu={showActions} />
      {openMenu && <Button type="button" variant="ghost" size="icon-sm" className="!w-5 !duration-100 motion-reduce:!transition-none" disabled={!text}
        aria-haspopup="menu" aria-expanded={false} title={t("textActions")} aria-label={t("textActions")} onClick={showActions} onContextMenu={showActions}>
        <ChevronDown size={12} strokeWidth={1.75} />
      </Button>}
    </span>
  </div>;
}

export type { HistoryCopyButtonProps };
export default HistoryCopyButton;

