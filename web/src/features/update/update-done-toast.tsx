import { useEffect, useState } from "react";
import { AlertCircle, ArrowUpRight, CheckCircle2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { updateReleaseUrl, type UpdateResult } from "../../../../electron/update/types";

/** 在结果卡片显示后确认任务，悬停或键盘聚焦时暂停收起。 */
export function UpdateDoneToast({ result, preview, language, themeClass, onClose }: {
  result?: UpdateResult; preview?: boolean; language?: string; themeClass?: string; onClose?: () => void;
}) {
  const { t } = useTranslation("about", { lng: language });
  const [visible, setVisible] = useState(result);
  const [paused, setPaused] = useState(false);
  const card = preview ? result : visible;
  useEffect(() => {
    if (!result || preview) return;
    setVisible(result);
    const timer = window.setTimeout(() => {
      void window.host.update.ackResult({ taskId: result.taskId }).catch(() => {});
    }, 400);
    return () => window.clearTimeout(timer);
  }, [result?.taskId, preview]);
  useEffect(() => {
    if (!card || paused || preview) return;
    const timer = window.setTimeout(() => setVisible(undefined), 8000);
    return () => window.clearTimeout(timer);
  }, [card, paused, preview]);
  if (!card) return null;
  const restored = card.status === "rolledBack";
  return <aside role="status" className={cn("fixed bottom-5 right-5 z-[70] flex max-w-sm items-start gap-3 rounded-xl border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] p-4 text-[var(--cf-text-primary)] shadow-apple-xl", themeClass)}
    onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false); }}>
    {restored ? <AlertCircle className="mt-0.5 size-5 shrink-0 text-[var(--cf-warning)]" aria-hidden="true" />
      : <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-[var(--cf-green-hover)]" aria-hidden="true" />}
    <div className="min-w-0">
      <p className="text-sm font-semibold">{restored ? t("update.rolledBack", { version: card.from }) : t("update.done", { version: card.to })}</p>
      {restored && card.error && <p className="mt-1 break-all text-xs text-[var(--cf-text-secondary)]">{card.error}</p>}
      {!restored && <button className="mt-1 inline-flex items-center gap-1 text-xs text-[var(--cf-accent)] hover:underline"
        onClick={() => { if (!preview) void window.host.utils.openExternalUrl(updateReleaseUrl(card.to)); }}>
        {t("update.doneLink")} <ArrowUpRight className="size-3" aria-hidden="true" />
      </button>}
    </div>
    <button className="ml-auto rounded text-[var(--cf-text-muted)] hover:text-[var(--cf-text-primary)]"
      aria-label={t("update.close")} onClick={() => { setVisible(undefined); onClose?.(); }}><X className="size-4" /></button>
  </aside>;
}
