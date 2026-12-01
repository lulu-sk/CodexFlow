import { useId } from "react";
import { ArrowUpRight, CheckCircle2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import appIcon from "../../../../build/icons/icon-64.png";
import type { UpdateLatest, UpdateSnapshot } from "../../../../electron/update/types";
import { localizedNotes, ReleaseNotes } from "./release-notes";
import "./update.css";

type Props = {
  open: boolean; onOpenChange: (value: boolean) => void;
  latest?: UpdateLatest; current: string; state: UpdateSnapshot;
  sessions?: number; restarting?: boolean; language?: string; themeClass?: string; legacy?: boolean;
  download: () => void; restart: () => void; cancel: () => void; skip: () => void; release: () => void;
};

const linkClass = "rounded text-xs text-[var(--cf-text-secondary)] underline-offset-2 hover:text-[var(--cf-text-primary)] hover:underline focus-visible:outline";

/** 以十进制 MB 显示 GitHub 附件和实时速率。 */
function megabytes(bytes: number, locale: string, fraction = 1): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: fraction }).format(bytes / 1_000_000)} MB`;
}

/** 真实更新和隔离预览都使用同一组件，操作由上层传入。 */
export function UpdateDialog(props: Props) {
  const { state, latest, current, language, themeClass, sessions, restarting } = props;
  const { t, i18n } = useTranslation("about", { lng: language });
  const titleId = useId();
  if (!latest) return null;
  const locale = language || i18n.resolvedLanguage || "en";
  const notes = localizedNotes(latest, locale);
  const { version } = latest;
  const phase = state.phase;
  const size = megabytes(state.total ?? 112_000_000, locale);
  const received = state.received ?? 0;
  const speed = state.bytesPerSec ?? 0;
  const seconds = state.total && speed ? Math.max(1, Math.ceil((state.total - received) / speed)) : 0;
  const fallback = state.edition !== "portable" || state.error?.code === "not_writable";
  const preparing = phase === "verifying";
  const downloading = phase === "downloading";
  const ready = phase === "ready";
  const failed = phase === "error";
  const idle = phase === "idle";
  const close = () => props.onOpenChange(false);
  const badge = ready ? t("update.readyTitle") : failed ? t("update.pill.error") : downloading
    ? t("update.downloadingTitle", { version }) : preparing ? t("update.pill.preparing") : t("update.badge");

  if (props.legacy) {
    return <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className={cn("w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden p-0", themeClass)} aria-labelledby={titleId}>
        <div className="bg-slate-900 px-6 py-5 text-white">
          <div className="text-xs uppercase tracking-wide text-slate-300">{t("update.badge")}</div>
          <div className="mt-2 flex flex-wrap items-baseline gap-2">
            <span id={titleId} className="text-xl font-semibold">{t("update.title", { version })}</span>
            <span className="text-xs text-slate-400">{t("update.current", { version: current })}</span>
          </div>
          <div className="mt-3 text-xs text-slate-300/80">{t("update.intro")}</div>
        </div>
        <div className="space-y-4 px-6 py-5">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{t("update.notesTitle")}</div>
          <div className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 p-3 text-sm leading-relaxed text-slate-700">{notes || t("update.notesFallback")}</div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>{t("update.legacyLater")}</Button>
            <Button variant="outline" onClick={props.skip}>{t("update.legacySkip")}</Button>
            <Button onClick={props.release}>{t("update.download")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>;
  }

  return <Dialog open={props.open} onOpenChange={props.onOpenChange}>
    <DialogContent aria-labelledby={titleId} data-cf-dialog-enter-auto-confirm={!!(idle || failed || ready)}
      className={cn("cf-update-dialog w-[440px] max-w-[calc(100vw-2rem)] p-0", themeClass)}>
      <div className="flex items-start gap-3 border-b border-[var(--cf-border)] px-5 py-4">
        <img src={appIcon} className="size-10 rounded-lg" alt="" />
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-[17px] font-semibold">{t("update.title", { version })}</h2>
          <div className="text-xs text-[var(--cf-text-secondary)]">{t("update.subtitle", { current, size })}</div>
        </div>
        <span className={cn("max-w-36 rounded-full px-2 py-1 text-center text-[11px] font-medium",
          ready ? "bg-[var(--cf-green-light)] text-[var(--cf-green-hover)]"
            : failed ? "bg-[var(--cf-red-light)] text-[var(--cf-red-hover)]" : "bg-[var(--cf-accent-light)] text-[var(--cf-accent)]")}>{badge}</span>
      </div>
      <div key={phase} className="cf-update-stage space-y-3 px-5 py-4">
        {ready && <div className="flex items-start gap-2 rounded-lg bg-[var(--cf-green-light)] p-3 text-sm">
          <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[var(--cf-green-hover)]" aria-hidden="true" />
          <p>{t("update.readyHint")}</p>
        </div>}
        {notes ? <ReleaseNotes text={notes} /> : idle && <p className="text-sm text-[var(--cf-text-secondary)]">{t("update.notesFallback")}</p>}
        {idle && fallback && !state.error && <p className="text-xs text-[var(--cf-text-secondary)]">
          {state.edition === "dev" ? t("update.unsupported.dev") : state.edition === "installer" ? t("update.unsupported.installer") : t("update.unsupported.platform")}
        </p>}
        {(downloading || preparing) && <div className="space-y-2" aria-live="polite">
          <progress className="cf-update-progress" max={state.total || 1} value={downloading && state.total ? received : undefined} aria-label={badge} />
          {downloading ? <>
            <div className="text-xs tabular-nums text-[var(--cf-text-secondary)]">
              {state.total && t("update.downloadDetail", {
                received: megabytes(received, locale), total: size, speed: megabytes(speed, locale),
                eta: seconds ? t("update.eta", { seconds }) : "—",
              })}
            </div>
            <p className="text-xs text-[var(--cf-text-secondary)]">{t("update.downloadHint")}</p>
          </> : <p className="text-sm">{t("update.verifying")}</p>}
        </div>}
        {!!sessions && ready && <p role="alert" className="rounded-lg bg-[var(--cf-yellow-light)] p-3 text-sm text-[var(--cf-warning-foreground)]">{t("update.sessionsWarning", { count: sessions })}</p>}
        {state.error && (idle || ready || failed) && <div role="alert" className="rounded-lg bg-[var(--cf-red-light)] p-3 text-sm">
          {t(`update.error.${state.error.code}`)}
          {state.error.code === "file_conflict" && state.error.message && <p className="mt-1 break-all text-xs">{state.error.message}</p>}
        </div>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--cf-border)] px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          {idle && <>
            <button className={linkClass} onClick={props.skip}>{t("update.skip")}</button>
            <button className={cn(linkClass, "inline-flex items-center gap-0.5")} onClick={props.release}>{t("update.viewRelease")} <ArrowUpRight className="size-3" aria-hidden="true" /></button>
          </>}
          {downloading && <button className={linkClass} onClick={props.cancel}>{t("update.cancelDownload")}</button>}
          {ready && state.error && <button className={linkClass} onClick={props.release}>{t("update.browserDownload")}</button>}
        </div>
        <div className="ml-auto flex items-center gap-2">
          {failed && !fallback
            ? <Button size="sm" variant="ghost" onClick={props.release}>{t("update.browserDownload")}</Button>
            : <Button size="sm" variant="ghost" data-cf-dialog-cancel="true" onClick={close}>
              {downloading ? t("update.background") : preparing ? t("update.backgroundPrepare") : t("update.later")}
            </Button>}
          {ready ? <Button size="sm" data-cf-dialog-primary="true" disabled={restarting} onClick={props.restart}>{sessions ? t("update.restartAnyway") : t("update.restartNow")}</Button>
            : (idle || failed) && <Button size="sm" data-cf-dialog-primary="true" onClick={fallback ? props.release : props.download}>
              {fallback ? t(failed ? "update.browserDownload" : "update.download") : t(failed ? "update.retry" : "update.installNow")}
            </Button>}
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
