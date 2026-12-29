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
  const [checked, setChecked] = React.useState<number[]>([]);
  const [remaining, setRemaining] = React.useState(0);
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
    setChecked([]);
    cancel.current?.closest('[role="alertdialog"]')?.querySelectorAll("details").forEach((item, index) => {
      item.open = !!request?.details?.[index]?.expanded;
      item.querySelector("div")?.scrollTo?.(0, 0);
    });
    cancel.current?.focus({ preventScroll: true });
    // 排队等待的时间不计入确认倒计时。
    let seconds = request?.confirmDelaySeconds ?? 0;
    setRemaining(seconds);
    if (!seconds) return;
    const timer = window.setInterval(() => {
      setRemaining(--seconds);
      if (!seconds) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [request]);

  if (!request) return null;
  const { title, message, confirmLabel } = request;
  return (
    <Dialog open onOpenChange={() => messageDialogs.finish(request, false)}>
      <DialogContent role="alertdialog" aria-modal="true" aria-labelledby={id}
        aria-describedby={message ? id + "-body" : undefined} data-cf-dialog-enter-auto-confirm="false"
        className={request.checksLabel ? "cf-panel w-[min(540px,calc(100vw-2rem))] p-5" : "cf-panel w-[min(408px,calc(100vw-2rem))] p-5"}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key !== "Tab") return;
          event.preventDefault();
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled), summary, details[open] [tabindex='0']"));
          const index = items.indexOf(event.target as HTMLElement);
          items[(index + (event.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
        }}>
        <DialogTitle id={id} className="text-base font-semibold leading-6 [overflow-wrap:anywhere]">
          {title || t("notice")}
        </DialogTitle>
        {message && <DialogDescription id={id + "-body"}
          className="mt-2 max-h-[50vh] overflow-y-auto whitespace-pre-wrap text-sm leading-6 text-[var(--cf-panel-secondary)] [overflow-wrap:anywhere]">
          {message}
        </DialogDescription>}
        {request.details?.map(({ label, text, hidePreview }, index) => (
          <details key={index} className="group mt-3 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] px-3 py-2 text-sm">
            <summary className="cursor-pointer font-medium [overflow-wrap:anywhere]">
              {label}
              {!hidePreview && <span className="mt-1 block truncate text-xs font-normal text-[var(--cf-text-secondary)] group-open:hidden">{text.slice(0, 140)}</span>}
            </summary>
            <div tabIndex={0} className="mt-2 max-h-[26vh] select-text overflow-y-auto whitespace-pre-wrap text-sm leading-6 [overflow-wrap:anywhere]">{text}</div>
          </details>
        ))}
        {request.checks?.length ? <fieldset className="mt-4 min-w-0">
          {request.checksLabel && <legend className="mb-1 text-xs text-[var(--cf-text-secondary)]">{request.checksLabel}</legend>}
          {request.checks.map(({ label }, index) => (
            <label key={index} className="flex cursor-pointer items-start gap-2 py-1 text-sm leading-5">
              <input type="checkbox" className="mt-0.5" checked={checked.includes(index)}
                onChange={event => setChecked(event.target.checked ? [...checked, index] : checked.filter(i => i !== index))} />
              {label}
            </label>
          ))}
        </fieldset> : null}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button ref={cancel} data-cf-dialog-cancel="true" variant={confirmLabel ? "outline" : "default"}
            className="h-9 min-w-20" onClick={() => messageDialogs.finish(request, false)}>
            {confirmLabel ? request.cancelLabel ?? t("cancel") : t("close")}
          </Button>
          {request.alternative && <Button variant="outline" className="h-9 min-w-20" disabled={request.alternative.disabled || remaining > 0}
            onClick={() => { request.alternative?.choose(); messageDialogs.finish(request, true, checked); }}>{request.alternative.label}</Button>}
          {confirmLabel && <Button variant={request.checks?.length ? "default" : "danger"} className="h-9 min-w-20 max-w-full truncate"
            disabled={remaining > 0} onClick={() => messageDialogs.finish(request, true, checked)}>
            {remaining > 0 ? t("confirmCountdown", { label: confirmLabel, seconds: remaining }) : confirmLabel}
          </Button>}
        </div>
      </DialogContent>
    </Dialog>
  );
}
