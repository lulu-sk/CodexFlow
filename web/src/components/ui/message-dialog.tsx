// SPDX-License-Identifier: Apache-2.0
import React, { useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { messageDialogs } from "@/lib/message-dialog";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";

/** 每个窗口共用一个消息弹窗。关闭、遮罩和 Esc 都等同于取消。 */
export function MessageDialogHost() {
  const { t } = useTranslation("common");
  const request = useSyncExternalStore(messageDialogs.subscribe, messageDialogs.current);
  const id = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const open = !!request;

  useLayoutEffect(() => {
    if (!open) return;
    // 浏览器顶层浮窗会盖住应用弹窗，退出等外部请求也要先收起它们。
    if ("hidePopover" in HTMLElement.prototype) {
      document.querySelectorAll<HTMLElement>("[popover]:popover-open").forEach((panel) => panel.hidePopover());
    }
    const previous = document.activeElement;
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);

  useLayoutEffect(() => {
    cancel.current?.focus({ preventScroll: true });
  }, [request]);

  if (!request) return null;
  const { title, message, confirmLabel } = request;
  return (
    <Dialog open onOpenChange={() => messageDialogs.finish(request, false)}>
      <DialogContent role="alertdialog" aria-modal="true" aria-labelledby={id}
        aria-describedby={message ? id + "-body" : undefined} data-cf-dialog-enter-auto-confirm="false"
        className="w-[min(408px,calc(100vw-2rem))] p-5"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key !== "Tab") return;
          event.preventDefault();
          const next = event.target === cancel.current && action.current ? action : cancel;
          next.current?.focus();
        }}>
        <DialogTitle id={id} className="text-base font-semibold leading-6 [overflow-wrap:anywhere]">
          {title || t("notice")}
        </DialogTitle>
        {message && <DialogDescription id={id + "-body"}
          className="mt-2 max-h-[50vh] overflow-y-auto whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">
          {message}
        </DialogDescription>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button ref={cancel} data-cf-dialog-cancel="true" variant={confirmLabel ? "outline" : "default"}
            className="h-9 min-w-20" onClick={() => messageDialogs.finish(request, false)}>
            {confirmLabel ? t("cancel") : t("close")}
          </Button>
          {confirmLabel && <Button ref={action} variant="danger" className="h-9 min-w-20 max-w-full truncate"
            onClick={() => messageDialogs.finish(request, true)}>{confirmLabel}</Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
