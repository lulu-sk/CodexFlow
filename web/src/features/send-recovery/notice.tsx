// SPDX-License-Identifier: Apache-2.0
import { CircleAlert, CircleHelp, Clock3, X } from "lucide-react";
import { useTranslation } from "react-i18next";

type NoticeKind = "model" | "blocked" | "different" | "partial" | "storage" | "uncertain" | "saveError" | "replyWaiting" | "replyPartial" | "sendUnsent" | "sendPartial";

/** 普通输入和全屏输入共用结果栏，查看消息和找回原文都不触发发送。 */
export function SendNotice({ kind, name, fullscreen, onAction, onClose }: {
  kind: NoticeKind; name?: string; fullscreen: boolean; onAction?: () => void; onClose: () => void;
}) {
  const { t } = useTranslation("terminal");
  const linked = kind === "replyWaiting" || kind === "replyPartial" || kind === "sendUnsent" || kind === "sendPartial";
  const recover = kind === "uncertain" || kind === "saveError";
  const partial = kind === "partial" || kind === "different";
  const detail = linked ? t("recovery." + kind + "Detail") : kind === "uncertain" ? t(fullscreen ? "recovery.collapse" : "recovery.check")
    : partial ? t("recovery.checkKept") : kind === "blocked" && fullscreen ? t("recovery.fullscreen") : t("recovery." + kind);
  const Icon = kind === "replyWaiting" ? Clock3 : recover ? CircleHelp : CircleAlert;
  const close = t(kind === "replyWaiting" ? "recovery.dismissReply" : "recovery.close");
  return <div className="cf-recovery-row cf-recovery-notice" data-fullscreen={fullscreen} role="status" aria-atomic="true">
    <Icon size={15} aria-hidden="true" />
    <span className="cf-recovery-notice-copy" title={detail}>
      <strong>{t(recover || partial || linked ? "recovery." + kind : "recovery.unsent", { name })}</strong>
      {linked && detail}
      {(kind === "uncertain" || partial) && <><span className="cf-recovery-more">{detail}</span>{t("recovery.avoid")}</>}
      {!recover && !partial && !linked && <>{t("recovery.kept")}<span className={onAction ? "cf-recovery-more" : undefined}>{detail}</span></>}
    </span>
    {onAction && <button type="button" onClick={onAction}>{t(linked ? "recovery.viewReply" : recover ? "recovery.recover" : kind === "model" ? "recovery.viewModel" : "recovery.view")}</button>}
    <button type="button" aria-label={close} title={close} onClick={onClose}><X size={14} /></button>
  </div>;
}
