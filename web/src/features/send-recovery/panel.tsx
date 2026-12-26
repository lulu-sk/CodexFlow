// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy, Inbox, Settings2, Trash2 } from "lucide-react";
import type { SavedInput } from "@/lib/renderer-draft-recovery";
import { resolveChipWindowsFullPath } from "@/components/ui/path-chips-input";
import { copyPrompt } from "@/lib/clipboard";
import { useTranslation } from "react-i18next";
import { expire, kept, save, storeCopy, useRecords, validLimits } from "./records";

/** 数量和时间共用快捷选项及自定义正整数输入。 */
function Limit({ label, unit, options, value, onChange }: {
  label: string; unit: string; options: number[]; value: number; onChange: (n: number) => void;
}) {
  const { t } = useTranslation("terminal");
  const [custom, setCustom] = useState(!options.includes(value));
  return <div className="cf-recovery-row cf-recovery-options" role="group" aria-label={label}>
    <strong>{label}</strong>
    <div className="cf-recovery-row cf-recovery-switcher">
      {options.map(n => <button type="button" key={n} aria-pressed={!custom && value === n}
        onClick={() => { setCustom(false); onChange(n); }}>{n} {unit}</button>)}
      <button type="button" aria-pressed={custom} onClick={() => setCustom(true)}>{t("recovery.custom")}</button>
      {custom && <input autoFocus aria-label={t("recovery.customLabel", { label })} type="number" min={1} max={999} step={1}
        value={Number.isNaN(value) ? "" : value} onChange={event => onChange(event.target.valueAsNumber)} />}
    </div>
  </div>;
}

/** 先计算实际影响，再决定是否显示清理确认。 */
function Settings({ close }: { close: () => void }) {
  const { t } = useTranslation("terminal");
  const { items, limits } = useRecords();
  const [next, setNext] = useState(limits);
  const [error, setError] = useState(false);
  const valid = validLimits(next);
  const removed = valid ? items.length - kept(items, next).length : 0;
  return <div className="cf-recovery-settings">
    <label className="cf-settings settings-toggle"><input type="checkbox" role="switch" checked={next.enabled}
      onChange={event => setNext({ ...next, enabled: event.target.checked })} />{t("recovery.record")}</label>
    <p>{next.enabled ? t("recovery.scope") : t("recovery.disabled")}</p>
    <Limit label={t("recovery.count")} unit={t("recovery.itemUnit")} options={[5, 10, 20, 50]} value={next.count} onChange={count => setNext({ ...next, count })} />
    <Limit label={t("recovery.days")} unit={t("recovery.dayUnit")} options={[1, 3, 7, 30]} value={next.days} onChange={days => setNext({ ...next, days })} />
    <p>{t("recovery.cleanup")}<strong>{t("recovery.permanent")}</strong></p>
    <div className="cf-recovery-row cf-recovery-save">
      <span role="status">{error ? t("recovery.saveFailed") : !valid ? t("recovery.invalid") : removed ? t("recovery.remove", { count: removed }) : ""}</span>
      <button type="button" onClick={close}>{t("common:cancel")}</button>
      <button type="button" className={removed ? "cf-recovery-danger" : "cf-recovery-primary"} disabled={!valid} onClick={() => {
        try {
          if (items.length - kept(items, next).length !== removed) {
            setNext({ ...next });
            return;
          }
          save(items, next);
          close();
        } catch { setError(true); }
      }}>{removed ? t("recovery.confirm") : t("common:save")}</button>
    </div>
  </div>;
}

/** 每次打开从手动暂存开始，只有最近发送页面提供清理设置。 */
export function Panel({ saved, hasInput, renderList }: {
  saved: SavedInput[]; hasInput: boolean; renderList: (items: SavedInput[], recent: boolean) => ReactNode;
}) {
  const { t } = useTranslation("terminal");
  const [recent, setRecent] = useState(false);
  const [settings, setSettings] = useState(false);
  const { items, limits } = useRecords();
  useEffect(expire, []);
  return <div className="cf-recovery-panel">
    <div className="cf-recovery-row cf-recovery-tabs">
      <div className="cf-recovery-row cf-recovery-switcher">
        {[t("recovery.manual"), t("recovery.recent")].map((label, i) => <button type="button" aria-pressed={recent === !!i} key={label}
          onClick={() => { setRecent(!!i); setSettings(false); }}>{label}<span>{i ? items.length : saved.length}</span></button>)}
      </div>
      {recent && <button className="cf-recovery-gear" type="button" title={t("recovery.settings")} aria-label={t("recovery.settings")} aria-expanded={settings}
        onClick={() => setSettings(!settings)}><Settings2 size={15} />{limits.enabled ? t("recovery.summary", limits) : t("recovery.off")}</button>}
    </div>
    {settings ? <Settings close={() => setSettings(false)} /> : <>
      <p className="cf-recovery-hint">{recent ? (limits.enabled ? t("recovery.onlyRecent") : t("recovery.offHint")) : t("recovery.permanent")}
        {t(hasInput ? "recovery.append" : "recovery.take")}</p>
      {recent && !items.length ? <div className="cf-recovery-empty"><Inbox size={22} /><strong>{t("recovery.empty")}</strong>
        <p>{limits.enabled ? t("recovery.emptyHint") : t("recovery.enableHint")}</p></div> : renderList(recent ? items : saved, recent)}
    </>}
  </div>;
}

/** 复制只写入剪贴板，存入暂存使用独立副本，取回则复用原来的输入撤销流程。 */
export function Tools({ item, recent, project, chips }: {
  item: SavedInput; recent: boolean; project?: { winPath?: string; wslPath?: string } | null; chips: SavedInput["chips"];
}) {
  const { t } = useTranslation("terminal");
  const [feedback, setFeedback] = useState("");
  const [deleting, setDeleting] = useState(false);
  const { items } = useRecords();
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(""), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);
  /** 和输入框一样复制原文和解析后的图片、附件路径。 */
  async function copy() {
    const paths = chips.map(chip => resolveChipWindowsFullPath(chip, project?.winPath, project?.wslPath) || chip.wslPath || chip.rulePath || "");
    setFeedback(paths.every(Boolean) && await copyPrompt(item.draft, paths) ? t("promptCopied") : t("promptCopyFailed"));
  }
  return <div className="cf-recovery-row cf-recovery-tools">
    {recent && (deleting ? <>
      <button type="button" onClick={() => setDeleting(false)}>{t("common:cancel")}</button>
      <button type="button" className="cf-recovery-danger" onClick={() => {
        try { save(items.filter(row => row.id !== item.id)); } catch { setFeedback(t("recovery.deleteFailed")); }
      }}>{t("recovery.confirmDelete")}</button>
    </> : <button type="button" className="cf-recovery-delete" aria-label={t("recovery.delete")} title={t("recovery.delete")} onClick={() => setDeleting(true)}><Trash2 size={14} /></button>)}
    <span role="status">{feedback}</span>
    {recent && !deleting && <button type="button" onClick={() => {
      try { storeCopy(item); setFeedback(t("recovery.stored")); } catch { setFeedback(t("recovery.storeFailed")); }
    }}><Inbox size={14} />{t("recovery.store")}</button>}
    <button type="button" onClick={copy} title={t(chips.length ? "recovery.copyPaths" : "recovery.copyKeep")}>
      {feedback === t("promptCopied") ? <Check size={14} /> : <Copy size={14} />}{t("copyPrompt")}</button>
  </div>;
}
