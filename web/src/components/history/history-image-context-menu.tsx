// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy as CopyIcon, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import { normalizeHistoryImageLocalPath } from "../../../../electron/agentSessions/shared/historyImagePath";
import { copyTextCrossPlatform } from "@/lib/clipboard";

export type HistoryImageContextMenuPayload = {
  src?: string;
  fallbackSrc?: string;
  localPath?: string;
};

type HistoryImageContextMenuState = {
  show: boolean;
  x: number;
  y: number;
};

type HistoryImageContextMenuResult = {
  openContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  contextMenuNode: React.ReactNode;
  runAction: (action: "copyImage" | "copyPath" | "openContaining") => Promise<void>;
  busy: boolean;
  copyError: string;
  copied: boolean;
};

const HISTORY_IMAGE_CONTEXT_MENU_MARGIN = 8;
const HISTORY_IMAGE_CONTEXT_MENU_WIDTH = 188;
const HISTORY_IMAGE_CONTEXT_MENU_HEIGHT = 132;

/**
 * 中文说明：将历史图片右键菜单位置限制在视口内，避免菜单贴边被裁切。
 */
function clampHistoryImageContextMenuPosition(event: React.MouseEvent<HTMLElement>): { x: number; y: number } {
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 0;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 0;
  const nextX = viewportWidth > 0
    ? Math.min(
        Math.max(event.clientX, HISTORY_IMAGE_CONTEXT_MENU_MARGIN),
        Math.max(HISTORY_IMAGE_CONTEXT_MENU_MARGIN, viewportWidth - HISTORY_IMAGE_CONTEXT_MENU_WIDTH),
      )
    : event.clientX;
  const nextY = viewportHeight > 0
    ? Math.min(
        Math.max(event.clientY, HISTORY_IMAGE_CONTEXT_MENU_MARGIN),
        Math.max(HISTORY_IMAGE_CONTEXT_MENU_MARGIN, viewportHeight - HISTORY_IMAGE_CONTEXT_MENU_HEIGHT),
      )
    : event.clientY;
  return { x: nextX, y: nextY };
}

/**
 * 中文说明：复制历史图片到系统剪贴板，优先复用主进程暴露的原生图片能力。
 */
async function copyHistoryImageToClipboard(args: HistoryImageContextMenuPayload): Promise<void> {
  const hostImages = window.host?.images;
  if (!hostImages?.copyToClipboard) throw new Error("图片复制接口不可用");
  const result = await hostImages.copyToClipboard({
    localPath: normalizeHistoryImageLocalPath(args.localPath),
    src: String(args.src || "").trim(),
    fallbackSrc: String(args.fallbackSrc || "").trim(),
  });
  if (!result?.ok) throw new Error(result?.error || "原图复制失败");
}

/** 为图片缩略图、大图菜单和工具栏提供相同的原图操作。 */
export function useHistoryImageContextMenu(payload: HistoryImageContextMenuPayload): HistoryImageContextMenuResult {
  const { t } = useTranslation(["history"]);
  const primarySrc = String(payload.src || "").trim();
  const fallbackSrc = String(payload.fallbackSrc || "").trim();
  const localPath = normalizeHistoryImageLocalPath(payload.localPath);
  const [menuState, setMenuState] = useState<HistoryImageContextMenuState>({ show: false, x: 0, y: 0 });
  const [copyError, setCopyError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  /**
   * 中文说明：关闭历史图片右键菜单，避免滚动、外部点击后残留浮层。
   */
  const closeContextMenu = useCallback(() => {
    setMenuState((previous) => (previous.show ? { ...previous, show: false } : previous));
  }, []);

  /**
   * 中文说明：按鼠标位置打开历史图片右键菜单，并限制菜单不会溢出视口。
   */
  const openContextMenu = useCallback((event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    triggerRef.current = event.currentTarget;
    const nextPosition = clampHistoryImageContextMenuPosition(event);
    setCopyError("");
    setMenuState({ show: true, ...nextPosition });
  }, []);

  /** 复用宿主的原图、文本复制和目录定位能力，失败时保留提示以便重试。 */
  const runAction = useCallback(async (action: "copyImage" | "copyPath" | "openContaining") => {
    setBusy(true); setCopyError(""); setCopied(false);
    try {
      if (action === "copyImage") {
        await copyHistoryImageToClipboard({ localPath, src: primarySrc, fallbackSrc });
      } else if (action === "copyPath") {
        if (!localPath || !await copyTextCrossPlatform(localPath)) throw new Error(t("history:imageActionFailed"));
      } else {
        const result = localPath ? await window.host?.utils?.showInFolder?.(localPath) : undefined;
        if (!result?.ok) throw new Error(result?.error || t("history:cannotOpenContaining"));
      }
      setCopied(action !== "openContaining");
      closeContextMenu();
    } catch (error) { setCopyError(String((error as Error)?.message || error)); }
    finally { setBusy(false); }
  }, [closeContextMenu, fallbackSrc, localPath, primarySrc, t]);

  useEffect(() => { setCopyError(""); setCopied(false); closeContextMenu(); }, [primarySrc, fallbackSrc, localPath, closeContextMenu]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!menuState.show) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();

    /**
     * 中文说明：点击菜单外部区域时关闭右键菜单，避免悬浮菜单滞留。
     */
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      closeContextMenu();
    };

    /**
     * 中文说明：按下 Escape 时关闭右键菜单，补齐键盘退出路径。
     */
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeContextMenu();
        triggerRef.current?.focus();
      }
    };

    window.addEventListener("mousedown", handlePointerDown, true);
    window.addEventListener("scroll", closeContextMenu, true);
    window.addEventListener("resize", closeContextMenu);
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown, true);
      window.removeEventListener("scroll", closeContextMenu, true);
      window.removeEventListener("resize", closeContextMenu);
      window.removeEventListener("keydown", handleEscape);
    };
  }, [closeContextMenu, menuState.show]);

  const contextMenuNode = menuState.show && typeof document !== "undefined"
    ? createPortal(
        <div
          className="fixed z-[1300]"
          style={{ left: Math.round(menuState.x), top: Math.round(menuState.y) }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <div
            ref={menuRef}
            role="menu"
            aria-label={t("history:imageActions")}
            onKeyDown={(event) => {
              if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
              buttons[next]?.focus();
            }}
            className="min-w-[168px] rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] p-1.5 shadow-apple-lg backdrop-blur-apple dark:shadow-apple-dark-lg"
          >
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 rounded-apple-sm px-3 py-1.5 text-left text-sm text-[var(--cf-text-primary)] transition-all duration-apple-fast hover:bg-[var(--cf-surface-hover)] disabled:opacity-40"
              onClick={() => void runAction("copyImage")}
              disabled={busy || (!primarySrc && !fallbackSrc && !localPath)}
            >
              <CopyIcon className="h-4 w-4 text-[var(--cf-text-muted)]" />
              <span>{t("history:copyImage")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 rounded-apple-sm px-3 py-1.5 text-left text-sm text-[var(--cf-text-primary)] transition-all duration-apple-fast hover:bg-[var(--cf-surface-hover)] disabled:opacity-40"
              onClick={() => void runAction("copyPath")}
              disabled={busy || !localPath}
            >
              <CopyIcon className="h-4 w-4 text-[var(--cf-text-muted)]" />
              <span>{t("history:copyPath")}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 rounded-apple-sm px-3 py-1.5 text-left text-sm text-[var(--cf-text-primary)] transition-all duration-apple-fast hover:bg-[var(--cf-surface-hover)] disabled:opacity-40"
              onClick={() => void runAction("openContaining")}
              disabled={busy || !localPath}
            >
              <FolderOpen className="h-4 w-4 text-[var(--cf-text-muted)]" />
              <span>{t("history:openContaining")}</span>
            </button>
            {copyError ? <div role="alert" className="max-w-72 p-2 text-xs text-red-500">{copyError}</div> : null}
          </div>
        </div>,
        document.body,
      )
    : null;

  return {
    openContextMenu,
    contextMenuNode,
    runAction,
    busy,
    copyError,
    copied,
  };
}
