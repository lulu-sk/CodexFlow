// SPDX-License-Identifier: Apache-2.0
import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, ExternalLink, SquareDashedMousePointer } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ScrollArea } from "@/components/ui/scroll-area";
import { HistoryBlockMenuContext } from "@/components/history/history-copy-button";
import { copyTextCrossPlatform } from "@/lib/clipboard";
import { showNotice } from "@/lib/message-dialog";

type TextMenu = { x: number; y: number; text: string; trigger: HTMLElement } & (
  { kind: "selection"; block: Element | null } | { kind: "block" }
);

/** 在详情滚动区统一处理正文选区，打开菜单时无需重新渲染消息列表。 */
export const HistoryDetailScrollArea = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  function HistoryDetailScrollArea(props, ref) {
    const { t } = useTranslation("history");
    const [menu, setMenu] = useState<TextMenu | null>(null);
    const panel = useRef<HTMLDivElement>(null);

    /** 先保存原始选文，避免菜单获得焦点后丢失选区。 */
    function open(event: React.MouseEvent<HTMLDivElement>) {
      const target = event.target;
      if (event.defaultPrevented || !(target instanceof Element) || target.closest("button, input, textarea, select, [contenteditable]")) return;
      const selection = document.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      const root = range.commonAncestorContainer;
      if (!event.currentTarget.contains(root) || !range.intersectsNode(target)) return;
      const text = selection.toString();
      if (!text) return;
      event.preventDefault();
      event.stopPropagation();
      // 虚拟列表只挂载部分消息，全选限定在包含整个选区的段落或代码块内。
      const block = (root instanceof Element ? root : root.parentElement)?.closest("p, pre, li, td, th, h1, h2, h3, h4, h5, h6") ?? null;
      setMenu({ kind: "selection", x: event.clientX, y: event.clientY, text, block, trigger: event.currentTarget });
    }

    /** 每个详情区只挂一份菜单，长消息只需传入原文和触发按钮。 */
    const openBlockMenu = useCallback((trigger: HTMLButtonElement, text: string) => {
      const bounds = trigger.getBoundingClientRect();
      setMenu(current => current?.trigger === trigger ? null : { kind: "block", x: bounds.right, y: bounds.bottom + 4, text, trigger });
    }, []);

    useLayoutEffect(() => {
      const el = panel.current;
      if (!el || !menu) return;
      const left = menu.kind === "block" ? menu.x - el.offsetWidth : menu.x;
      el.style.left = Math.max(6, Math.min(left, window.innerWidth - el.offsetWidth - 6)) + "px";
      const maxTop = window.innerHeight - el.offsetHeight - 6;
      const top = menu.kind === "block" && menu.y > maxTop ? menu.trigger.getBoundingClientRect().top - el.offsetHeight - 4 : menu.y;
      el.style.top = Math.max(6, Math.min(top, maxTop)) + "px";
      const arrow = menu.trigger.hasAttribute("aria-haspopup") ? menu.trigger : null;
      arrow?.setAttribute("aria-expanded", "true");
      el.querySelector("button")?.focus({ preventScroll: true });
      /** 点击菜单外部或视口变化时关闭，不抢走新目标的焦点。 */
      const dismiss = (event: Event) => {
        if (event.type === "pointerdown" && event.target instanceof Node && arrow?.contains(event.target)) return;
        if (!(event.target instanceof Node) || !el.contains(event.target)) setMenu(null);
      };
      window.addEventListener("pointerdown", dismiss, true);
      window.addEventListener("scroll", dismiss, true);
      window.addEventListener("resize", dismiss);
      return () => {
        arrow?.setAttribute("aria-expanded", "false");
        window.removeEventListener("pointerdown", dismiss, true);
        window.removeEventListener("scroll", dismiss, true);
        window.removeEventListener("resize", dismiss);
      };
    }, [menu]);

    /** 关闭菜单后允许继续在详情中使用键盘。 */
    function close() {
      setMenu(null);
      menu?.trigger.focus({ preventScroll: true });
    }

    /** 仅在用户选择打开时写入副本，原始会话和剪贴板保持不变。 */
    async function openMarkdown(text: string) {
      close();
      try {
        const reply = await window.host.history.openMarkdown(text);
        if (reply.ok) return;
      } catch {}
      showNotice(t("openMarkdownFailed"));
    }

    const item = "flex w-full items-center gap-2.5 rounded-apple-sm px-2.5 py-2 text-left text-[13px] hover:bg-[var(--cf-surface-hover)] focus-visible:bg-[var(--cf-accent-light)] focus-visible:outline-none [&>svg]:h-4 [&>svg]:w-4";
    return <>
      <HistoryBlockMenuContext.Provider value={openBlockMenu}>
        <ScrollArea {...props} ref={ref} onContextMenu={open} />
      </HistoryBlockMenuContext.Provider>
      {menu && createPortal(
        <div ref={panel} role="menu" aria-label={t("textActions")} onMouseDown={event => event.preventDefault()}
          className="fixed z-[1400] min-w-[168px] rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] p-1.5 text-[var(--cf-text-primary)] shadow-apple-lg dark:shadow-apple-dark-lg"
          onContextMenu={event => { event.preventDefault(); close(); }}
          onKeyDown={event => {
            if (event.key === "Escape" || event.key === "Tab") close();
            else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              const buttons = event.currentTarget.querySelectorAll("button");
              (document.activeElement === buttons[0] ? buttons[1] : buttons[0])?.focus();
            } else return;
            event.preventDefault();
            event.stopPropagation();
          }}>
          <button type="button" role="menuitem" className={item} onClick={async () => {
            close();
            if (!await copyTextCrossPlatform(menu.text)) showNotice(t("copyTextFailed"));
          }}><Copy />{t("copyBlock")}</button>
          {menu.kind === "block" ? <button type="button" role="menuitem" className={item} onClick={() => void openMarkdown(menu.text)}>
            <ExternalLink />{t("openMarkdown")}
          </button> : menu.block && <button type="button" role="menuitem" className={item} onClick={() => {
            close();
            if (menu.block?.isConnected) document.getSelection()?.selectAllChildren(menu.block);
          }}><SquareDashedMousePointer />{t("selectBlock")}</button>}
        </div>, document.body,
      )}
    </>;
  },
);
