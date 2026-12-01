import { useState } from "react";
import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { UpdatePhase, UpdatePreview, UpdateResult, UpdateSnapshot } from "../../../../electron/update/types";
import { localizedNotes, splitReleaseNotes } from "./release-notes";
import { UpdateDialog } from "./update-dialog";
import { UpdateDoneToast } from "./update-done-toast";
import { UpdatePill } from "./update-pill";

const stages = ["idle", "downloading", "verifying", "ready", "sessions", "done", "error", "rolledBack"] as const;
type Stage = typeof stages[number];
const selectClass = "rounded border border-[var(--cf-border-strong)] bg-[var(--cf-surface-solid)] px-2 py-1 text-sm";

/** 预览只切换组件状态，完全不调用真实下载、重启和跳过动作。 */
export function UpdatePreviewBar({ preview, current }: { preview: UpdatePreview; current: string }) {
  const [language, setLanguage] = useState<"zh" | "en">("zh");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [legacy, setLegacy] = useState(false);
  const [stage, setStage] = useState<Stage>("idle");
  const [open, setOpen] = useState(true);
  const { t } = useTranslation("about", { lng: language });
  const themeClass = theme === "dark" ? "dark" : "cf-update-preview-light";
  const phase: UpdatePhase = stage === "sessions" ? "ready" : stage === "done" || stage === "rolledBack" ? "idle" : stage;
  const latest = preview.latest;
  const lines = splitReleaseNotes(localizedNotes(latest, language));
  const size = Math.max(0, ...lines.map((line) => [...line.text].length));
  const snapshot: UpdateSnapshot = {
    edition: "portable", phase, total: 112_400_000, received: 47_200_000, bytesPerSec: 4_100_000,
    error: phase === "error" ? { code: "network" } : undefined,
  };
  const result: UpdateResult | undefined = latest && (stage === "done" || stage === "rolledBack")
    ? { taskId: "preview", from: current, to: latest.version, status: stage === "done" ? "success" : "rolledBack" }
    : undefined;

  if (!open) return <div className={cn("fixed right-4 top-2 z-[80]", themeClass)}>
    <button className={selectClass} onClick={() => setOpen(true)}>{t("update.preview.title")}</button>
  </div>;

  return <>
    <section aria-label={t("update.preview.title")} className={cn("fixed inset-x-4 top-2 z-[80] mx-auto max-w-4xl space-y-2 rounded-xl border border-[var(--cf-border-strong)] bg-[var(--cf-surface-solid)] p-3 text-[var(--cf-text-primary)] shadow-apple-xl", themeClass)}>
      <div className="flex items-center gap-2">
        <strong className="text-sm">{t("update.preview.title")} · {preview.name}</strong>
        <span className="ml-auto text-xs text-[var(--cf-text-secondary)]">{t("update.preview.stats", { count: lines.length, size })}</span>
        <button aria-label={t("update.close")} onClick={() => setOpen(false)}><X className="size-4" /></button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select className={selectClass} aria-label={t("update.preview.language")} value={language} onChange={(event) => setLanguage(event.target.value === "en" ? "en" : "zh")}>
          <option value="zh">中文</option><option value="en">English</option>
        </select>
        <select className={selectClass} aria-label={t("update.preview.theme")} value={theme} onChange={(event) => setTheme(event.target.value === "dark" ? "dark" : "light")}>
          <option value="light">{t("update.preview.light")}</option><option value="dark">{t("update.preview.dark")}</option>
        </select>
        <select className={selectClass} aria-label={t("update.preview.style")} value={legacy ? "legacy" : "current"} onChange={(event) => setLegacy(event.target.value === "legacy")}>
          <option value="current">{t("update.preview.current")}</option><option value="legacy">{t("update.preview.legacy")}</option>
        </select>
        <select className={selectClass} aria-label={t("update.preview.stage")} value={stage} disabled={legacy} onChange={(event) => setStage(event.target.value as Stage)}>
          {stages.map((value) => <option key={value} value={value}>{t(`update.preview.stages.${value}`)}</option>)}
        </select>
        {!legacy && <UpdatePill state={snapshot} version={latest?.version} onClick={() => setStage("idle")} language={language} />}
      </div>
      {preview.error && <p role="alert" className="rounded bg-[var(--cf-red-light)] p-2 text-xs text-[var(--cf-red-hover)]">{preview.error}</p>}
    </section>
    <UpdateDialog open={legacy || !result} onOpenChange={setOpen} latest={latest} current={current} state={snapshot}
      sessions={stage === "sessions" ? 3 : undefined} language={language} themeClass={themeClass} legacy={legacy}
      download={() => setStage("downloading")} restart={() => setStage("done")} cancel={() => setStage("idle")}
      skip={() => setOpen(false)} release={() => { if (legacy) setOpen(false); }} />
    {!legacy && <UpdateDoneToast result={result} preview language={language} themeClass={themeClass} onClose={() => setStage("idle")} />}
  </>;
}
