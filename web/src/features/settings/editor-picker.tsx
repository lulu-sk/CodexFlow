// SPDX-License-Identifier: Apache-2.0

import React, { useContext, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Box, Check, ChevronRight, Code2, FolderOpen, MousePointer2, NotebookPen, NotepadText, RefreshCw, Sparkles, SquareTerminal, Wind, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { BUILTIN_EDITORS, normalizeEditorPath, normalizeIdeOpenPrefs, normalizeProjectIdePreference, type BuiltinIdeId, type IdeOpenPrefs } from "../../../../electron/editorPreferences";

export const EditorChanged = React.createContext<((prefs: IdeOpenPrefs) => void) | null>(null);
const windows = typeof navigator === "undefined" || !navigator.platform || /^win/i.test(navigator.platform);
const editors = BUILTIN_EDITORS.filter(id => windows || !["notepad", "notepadpp", "other"].includes(id));
export const quickEditors = editors.filter(id => id !== "other");

const icons: Record<BuiltinIdeId | "auto" | "custom", [LucideIcon, string]> = {
  auto: [Sparkles, "text-[var(--cf-accent)]"],
  vscode: [Code2, "text-sky-500"],
  cursor: [MousePointer2, "text-[var(--cf-text-primary)]"],
  windsurf: [Wind, "text-teal-500"],
  rider: [Box, "text-pink-500"],
  notepadpp: [NotebookPen, "text-green-600 dark:text-green-400"],
  notepad: [NotepadText, "text-blue-500"],
  other: [FolderOpen, "text-amber-500"],
  custom: [SquareTerminal, "text-[var(--cf-text-secondary)]"],
};

type Choice = keyof typeof icons;

/** 三处入口显示相同的图标与应用名称。 */
export function EditorLabel({ id, label }: { id: Choice; label?: string }) {
  const { t } = useTranslation("settings");
  const [Icon, color] = icons[id];
  return <>
    <Icon aria-hidden className={cn("h-4 w-4 shrink-0", color)} />
    <span className="truncate">{label || t("settings:ideOpen." + id)}</span>
  </>;
}

/** 展示当前生效的程序名，隐藏命令参数。 */
function editorName(prefs: IdeOpenPrefs, t: (key: string) => string): string {
  if (prefs.mode === "custom") return prefs.customName || t("settings:ideOpen.custom");
  if (prefs.mode === "auto") return t("settings:ideOpen.auto");
  if (prefs.builtinId === "other" && prefs.paths.other) return prefs.paths.other.split(/[\\/]/).pop() || "";
  return t("settings:ideOpen." + prefs.builtinId);
}

/** 设置页先修改草稿，外层设置确认后才写入磁盘。 */
export function EditorSettingsButton({ value, onChange }: { value: IdeOpenPrefs; onChange: (next: IdeOpenPrefs) => void }) {
  const { t } = useTranslation("settings");
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" variant="outline" aria-haspopup="dialog" aria-label={t("settings:ideOpen.label") + " · " + editorName(value, t)}
      className="h-9 min-w-0 justify-start gap-2 px-3" onClick={() => setOpen(true)}>
      <EditorLabel id={value.mode === "builtin" ? value.builtinId : value.mode} label={editorName(value, t)} />
      <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-[var(--cf-text-secondary)]" />
    </Button>
    {open && <EditorDialog initial={value} onApply={onChange} onClose={() => setOpen(false)} />}
  </>;
}

type EditorDialogProps = {
  projectPath?: string;
  initial?: IdeOpenPrefs;
  onApply?: (value: IdeOpenPrefs) => void;
  onClose: () => void;
  failed?: BuiltinIdeId | true;
};

/** 编辑项目或全局默认值，读取与探测都只在打开选择器后发生。 */
export function EditorDialog({ projectPath, initial, onApply, onClose, failed }: EditorDialogProps) {
  const { t } = useTranslation(["settings", "common"]);
  const changed = useContext(EditorChanged);
  const title = useId();
  const [global, setGlobal] = useState(initial);
  const [project, setProject] = useState<IdeOpenPrefs>();
  const [local, setLocal] = useState(!!projectPath);
  const [draft, setDraft] = useState(() => normalizeIdeOpenPrefs(initial));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [detected, setDetected] = useState<{ file: string; protocol?: boolean; moved?: boolean }>();
  const selected = draft.mode === "builtin" ? draft.builtinId : draft.mode;
  const manual = draft.paths[draft.builtinId];
  const check = windows && draft.mode === "builtin";

  useEffect(() => {
    if (initial) return;
    let active = true;
    /** 仅读取编辑器配置，避免触发完整设置的环境探测。 */
    const load = async () => {
      const result = await window.host.utils.getProjectPreferredIde(projectPath || "");
      if (!active) return;
      if (!result.ok) throw new Error();
      const shared = normalizeIdeOpenPrefs(result.global);
      const config = normalizeProjectIdePreference(result.config ?? result.ideId);
      const current = normalizeIdeOpenPrefs(config);
      const useProject = !!projectPath && (!failed || !!config);
      const value = useProject ? current : shared;
      setGlobal(shared);
      setProject(current);
      setLocal(useProject);
      setDraft(typeof failed === "string" ? { ...value, mode: "builtin", builtinId: failed } : value);
    };
    void load().catch(() => { if (active) setError("loadFailed"); });
    return () => { active = false; };
  }, [projectPath, initial, failed]);

  useEffect(() => {
    if (!check) return;
    let active = true;
    /** 手选地址消失后显示重新找到的路径，用户确认前不修改原设置。 */
    const detect = async () => {
      if (manual && (await window.host.utils.pathExists(manual)).isFile) return { file: manual };
      if (draft.builtinId === "other") return { file: "" };
      const result = await window.host.utils.detectEditor(draft.builtinId, refresh > 0);
      if (!result.ok) throw new Error();
      return { file: result.path || "", protocol: result.protocol, moved: !!manual };
    };
    void detect().then(result => { if (active) setDetected(result); })
      .catch(() => { if (active) setDetected({ file: "" }); });
    return () => { active = false; };
  }, [check, draft.builtinId, manual, refresh, local]);

  /** 切换选择后立即清掉上一项的探测状态。 */
  const choose = (value: IdeOpenPrefs) => {
    setError("");
    setDetected(undefined);
    setRefresh(0);
    setDraft(value);
  };

  /** 系统选择器返回路径，避免用户手填引号、参数或占位符。 */
  const browse = async () => {
    try {
      const label = String(t("settings:ideOpen.browse"));
      const result = await window.host.utils.chooseFiles({ title: label, filters: [{ name: label, extensions: ["exe"] }] });
      if (result.canceled) return;
      const file = normalizeEditorPath(result.paths?.[0]);
      if (!result.ok || !file) throw new Error();
      setError("");
      setDetected(undefined);
      setDraft({ ...draft, paths: { ...draft.paths, [draft.builtinId]: file } });
      setRefresh(n => n + 1);
    } catch { setError("invalidFile"); }
  };

  const unavailable = check && !detected?.file && !detected?.protocol;
  const invalid = unavailable || (selected === "custom" && !draft.customCommand.trim());
  /** 恢复自动查找只清除当前应用的手选路径。 */
  const resetPath = () => {
    const paths = { ...draft.paths };
    delete paths[draft.builtinId];
    return { ...draft, paths };
  };
  /** 区分正在查找、旧路径失效以及手动指定的状态。 */
  const status = () => {
    if (!detected) return t("settings:ideOpen.checking");
    if (unavailable) return t(selected === "other" && !manual ? "settings:ideOpen.pick" : "settings:ideOpen.missing");
    if (detected.moved) return t("settings:ideOpen.moved");
    if (detected.protocol) return t("settings:ideOpen.protocol");
    return t(manual ? "settings:ideOpen.manual" : "settings:ideOpen.found");
  };
  /** 全局与项目分开保存，跟随全局只清除当前项目绑定。 */
  const save = async () => {
    if (!global || invalid || saving) return;
    const value = normalizeIdeOpenPrefs(detected?.moved ? resetPath() : draft);
    setSaving(true);
    try {
      if (onApply) onApply(value);
      else if (local && projectPath) {
        const result = await window.host.utils.setProjectPreferredIde(projectPath, normalizeProjectIdePreference(value));
        if (!result.ok) throw new Error();
      } else {
        const result = await window.host.settings.update({ ideOpen: value });
        const saved = normalizeIdeOpenPrefs(result.ideOpen);
        if (JSON.stringify(saved) !== JSON.stringify(value)) throw new Error();
        changed?.(saved);
      }
      onClose();
    } catch {
      setError("saveFailed");
      setSaving(false);
    }
  };

  const hint = local ? projectPath : project?.mode && project.mode !== "auto"
    ? t("settings:ideOpen.override", { name: editorName(project, t) }) : t("settings:ideOpen.help");
  return (
    <Dialog open onOpenChange={() => { if (!saving) onClose(); }}>
      <DialogContent role="dialog" aria-modal="true" aria-labelledby={title} data-cf-dialog-enter-auto-confirm="false"
        className="cf-panel flex w-[min(480px,calc(100vw-2rem))] flex-col overflow-hidden p-0">
        <div className="min-h-0 overflow-y-auto pb-4">
          <div className="px-5 pt-5">
            <DialogTitle id={title}>{t("settings:ideOpen.label")}</DialogTitle>
            {projectPath && <div className="mt-3 flex gap-1 rounded-apple bg-[var(--cf-surface-muted)] p-1">
              {[true, false].map(isProject => <button key={String(isProject)} type="button" aria-pressed={local === isProject}
                className={cn("flex-1 rounded-apple-sm px-3 py-1.5 font-medium", local === isProject
                  ? "bg-[var(--cf-surface-solid)] shadow-apple-sm" : "text-[var(--cf-text-secondary)] hover:text-[var(--cf-text-primary)]")}
                disabled={!global || saving} onClick={() => {
                  if (isProject === local) return;
                  setLocal(isProject);
                  choose((isProject ? project : global)!);
                }}>{t(isProject ? "settings:ideOpen.project" : "settings:ideOpen.global")}</button>)}
            </div>}
            {global && <p className={cn("cf-panel-note mt-2", local && "truncate")} title={String(hint)}>{hint}</p>}
            {failed && <p className="mt-2 text-xs text-[var(--cf-red)]">{t("settings:ideOpen.failed")}</p>}
          </div>
          {global && <fieldset disabled={saving} className="min-w-0 space-y-3 px-5 pt-3">
            <div className="grid grid-cols-2 gap-2">
              {(["auto", ...editors, "custom"] as const).map(id => {
                const active = selected === id;
                return <label key={id} className={cn("flex min-w-0 cursor-pointer items-center gap-2.5 rounded-apple border px-3 py-2.5 font-medium focus-within:ring-2 focus-within:ring-[var(--cf-accent)]",
                  id === "auto" && "col-span-2", active ? "border-[var(--cf-accent)] bg-[var(--cf-accent-light)] text-[var(--cf-panel-selected)]" : "border-[var(--cf-border)] hover:bg-[var(--cf-surface-hover)]")}>
                  <input type="radio" className="sr-only" name={title} value={id} checked={active} onChange={() => {
                    if (id === "auto" || id === "custom") choose({ ...draft, mode: id });
                    else choose({ ...draft, mode: "builtin", builtinId: id });
                  }} />
                  <EditorLabel id={id} label={id === "auto" && local ? String(t("settings:ideOpen.follow")) : undefined} />
                  {id === "auto" && local && <span className="cf-panel-note truncate">{editorName(global, t)}</span>}
                  {active && <Check aria-hidden className="ml-auto h-4 w-4 shrink-0 text-[var(--cf-accent)]" />}
                </label>;
              })}
            </div>
            {check && <div className="space-y-1.5">
              <div className="flex items-center gap-2 rounded-apple bg-[var(--cf-surface-muted)] p-2 pl-3">
                <div aria-live="polite" className="min-w-0 flex-1 text-xs">
                  <p className={cn("font-medium", unavailable && detected && (selected !== "other" || manual) && "text-[var(--cf-red)]")}>{status()}</p>
                  {(detected?.file || manual) && <p className="cf-panel-note truncate select-text text-left" dir="rtl" title={detected?.file || manual}><bdi>{detected?.file || manual}</bdi></p>}
                </div>
                {selected !== "other" && <Button variant="ghost" size="icon-sm" aria-label={String(t("settings:ideOpen.refresh"))} title={String(t("settings:ideOpen.refresh"))}
                  onClick={() => { setError(""); setDetected(undefined); setRefresh(n => n + 1); setDraft(resetPath()); }}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>}
                <Button variant="outline" size="xs" onClick={browse}>{t("settings:ideOpen.browse")}</Button>
              </div>
              {(selected === "notepad" || selected === "other") && <p className="cf-panel-note">{t("settings:ideOpen.noLine")}</p>}
            </div>}
            {selected === "custom" && <div className="space-y-2">
              <Input aria-label={String(t("settings:ideOpen.customNameLabel"))} placeholder={String(t("settings:ideOpen.customNameLabel"))}
                value={draft.customName} onChange={event => setDraft({ ...draft, customName: event.target.value })} />
              <Input aria-label={String(t("settings:ideOpen.customCommandLabel"))} placeholder={String(t("settings:ideOpen.customCommandLabel"))}
                className="font-mono text-xs" value={draft.customCommand} onChange={event => setDraft({ ...draft, customCommand: event.target.value })} />
              <p className="cf-panel-note select-text">{t("settings:ideOpen.customCommandHint")} <code>{"{path} {line} {column} {project} {pathLineCol} {rawPath} {rawProject} {rawPathLineCol}"}</code></p>
            </div>}
          </fieldset>}
          {error && <p role="alert" className="mx-5 mt-3 text-xs text-[var(--cf-red)]">{t("settings:ideOpen." + error)}</p>}
        </div>
        <footer className="cf-panel-bar flex shrink-0 justify-end gap-2 px-5 py-3">
          <Button size="sm" variant="outline" autoFocus data-cf-dialog-cancel disabled={saving} onClick={onClose}>{t("common:cancel")}</Button>
          <Button size="sm" disabled={!global || invalid || saving} onClick={save}>
            {t(onApply ? "common:ok" : local ? "settings:ideOpen.saveProject" : "settings:ideOpen.saveGlobal")}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
