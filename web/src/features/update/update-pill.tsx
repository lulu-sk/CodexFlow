import { AlertCircle, ArrowUp, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { UpdateSnapshot } from "../../../../electron/update/types";

/** 把已接收字节数转换为适合环形进度的百分比。 */
export function updatePercent(state: UpdateSnapshot): number {
  return state.total ? Math.min(100, Math.floor(100 * (state.received ?? 0) / state.total)) : 0;
}

/** 在顶栏保持更新入口与当前任务状态。 */
export function UpdatePill({ state, version, onClick, language }: {
  state: UpdateSnapshot; version?: string; onClick: () => void; language?: string;
}) {
  const { t } = useTranslation("about", { lng: language });
  if (!version) return null;
  const { phase } = state;
  const percent = updatePercent(state);
  const label = phase === "downloading" ? t("update.pill.downloading", { percent })
    : phase === "verifying" ? t("update.pill.preparing")
      : phase === "ready" ? t("update.pill.ready")
        : state.error && phase === "error" ? t("update.pill.error") : t("update.pill.available", { version });
  const tone = phase === "ready" ? "green" : phase === "error" ? "red" : "accent";
  return (
    <button type="button" data-update-phase={phase} onClick={onClick}
      className="cf-update-pill inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-semibold tabular-nums transition-[padding,background] duration-[160ms] hover:brightness-95 focus-visible:outline focus-visible:outline-2"
      style={{ background: `var(--cf-${tone}-light)`, color: `var(--cf-${tone === "accent" ? tone : tone + "-hover"})` }}>
      {phase === "downloading" ? (
        <span className="inline-block size-3.5 rounded-full p-0.5" style={{ background: `conic-gradient(currentColor ${percent}%, var(--cf-border-strong) 0)` }}>
          <span className="block size-full rounded-full bg-[var(--cf-surface-solid)]" />
        </span>
      ) : phase === "verifying" ? <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
        : phase === "ready" ? <ArrowUp className="size-3.5" aria-hidden="true" />
          : phase === "error" ? <AlertCircle className="size-3.5" aria-hidden="true" />
            : <span className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" aria-hidden="true" />}
      {label}
    </button>
  );
}
