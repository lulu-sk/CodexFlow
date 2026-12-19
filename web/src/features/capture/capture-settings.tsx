import { t as translate } from "i18next";
import React, { useEffect, useRef, useState } from "react";
import { FolderOpen, Keyboard, Pencil, X } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { SettingsRow, SettingsSelectTrigger as SelectTrigger } from "@/features/settings/settings-layout";
import { checkShortcut, shortcutOf } from "./shortcuts";
import { captureName, historyLimits, type CaptureSettings, type Group } from "../../../../electron/captureSettings";
import { GROUPS } from "./privacy";

/** 快捷键录制框：点一下开始录，Esc 取消，Backspace 清除；不合规的组合就地说明原因。 */
function ShortcutRecorder({ id, value, other, onChange, autoFocus }: {
  id: string; value: string | null; other: (string | null)[]; onChange: (v: string | null) => void; autoFocus?: boolean;
}) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (autoFocus) { ref.current?.focus(); setRecording(true); } }, [autoFocus]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!recording || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return void (setRecording(false), setError(""));
    if (e.key === "Backspace" || e.key === "Delete") return void (onChange(null), setRecording(false), setError(""));
    const combo = shortcutOf(e.nativeEvent);
    if (!combo) return;
    const problem = other.includes(combo) ? translate("capture:duplicate") : id === "pin" && combo === "Ctrl+2" ? null : checkShortcut(combo,null);
    if (problem) return void setError(`${combo}：${problem}`);
    onChange(combo);
    setRecording(false);
    setError("");
  };

  return (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5">
        <button ref={ref} id={id} type="button" data-cf-shortcut-recorder={id} data-cf-recording={recording}
          onClick={() => { setRecording(true); setError(""); }} onBlur={() => setRecording(false)} onKeyDown={onKeyDown}
          className={`settings-select flex min-w-0 flex-1 items-center gap-2 ${recording ? "!border-[var(--cf-accent)]" : ""}`}>
          <Keyboard className="h-3.5 w-3.5 shrink-0 text-[var(--cf-text-secondary)]" />
          <span className={`truncate ${value && !recording ? "font-mono text-[var(--cf-text-primary)]" : "text-[var(--cf-text-secondary)]"}`}>
            {recording ? translate("capture:record") : value || translate("capture:blank")}
          </span>
        </button>
        {value && !recording && (
          <button type="button" title={translate("capture:clearKey")} onClick={() => onChange(null)}
            className="rounded p-1 text-[var(--cf-text-secondary)] hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)]">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-[var(--cf-red)]">{error}</p>}
    </div>
  );
}

/** 两个场景 × 五类区域的勾选表。 */
function MaskMatrix({ value, setCapture }: { setCapture: (patch: Partial<CaptureSettings>) => void; value: CaptureSettings["mask"] }) {
  /** 勾选或取消某场景下的某一类。 */
  const toggle = (scene: "feedback" | "input", g: Group) => {
    const list = value[scene];
    setCapture({ mask: { ...value, [scene]: list.includes(g) ? list.filter(x => x !== g) : [...list, g] } });
  };
  return (
    <div className="settings-inset overflow-hidden">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-xs text-[var(--cf-panel-secondary)]">
            <th className="px-3 py-2 text-left font-normal">{translate("capture:area")}</th>
            <th className="w-[120px] px-3 py-2 font-normal">{translate("capture:forFeedback")}</th>
            <th className="w-[120px] px-3 py-2 font-normal">{translate("capture:forAI")}</th>
          </tr>
        </thead>
        <tbody>
          {GROUPS.map(g => (
            <tr key={g.id} className="border-t border-[var(--cf-border)]">
              <td className="px-3 py-1.5 text-[var(--cf-text-primary)]">{g.label}</td>
              {(["feedback", "input"] as const).map(scene => (
                <td key={scene} className="px-3 py-1.5 text-center">
                  <input type="checkbox" aria-label={`${scene === "feedback" ? translate("capture:forFeedback") : translate("capture:forAI")} · ${g.label}`}
                    checked={value[scene].includes(g.id)} onChange={() => toggle(scene, g.id)} className="h-3.5 w-3.5 accent-[var(--cf-accent)]" />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** “截图”栏目正文；focus 为 "shortcut" 时自动进入快捷键录制。 */
export function CaptureSettingsSection({ focus, value: s, onChange }: { focus?: string; value: CaptureSettings; onChange: (value: CaptureSettings) => void }) {
  /** 修改设置页草稿。 */
  const setCapture = (patch: Partial<CaptureSettings>) => onChange({ ...s, ...patch });
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof window.host.capture.storage>>>();
  const [error, setError] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const folder = s.saveFolder || storage?.lastFolder;
  useEffect(() => {
    let active = true;
    void window.host.capture.storage().then(info => {
      if (active) setStorage(info);
    }).catch(() => { if (active) setError(translate("capture:storageError")); });
    return () => { active = false; };
  }, []);
  /** 目录只写入设置草稿，取消选择保留原值。 */
  async function chooseFolder() {
    setError("");
    try {
      const result=await window.host.utils.chooseFolder({title:translate("capture:saveFolder"),defaultPath:folder});
      if (result.ok && result.path) setCapture({saveFolder:result.path});
      else if (!result.canceled) setError(translate("capture:folderError"));
    } catch { setError(translate("capture:folderError")); }
  }
  /** 只打开仍存在的目录，避免把旧路径同名的文件当成程序启动。 */
  async function openFolder(path: string) {
    setError("");
    try {
      const info = await window.host.utils.pathExists(path, true);
      if (!info.isDirectory && path === storage?.attachments && info.ok && !info.isFile)
        return setError(translate("capture:noAttachments"));
      if (!info.isDirectory || !(await window.host.utils.openPath(path)).ok) setError(translate("capture:folderError"));
    } catch { setError(translate("capture:folderError")); }
  }
  /** 清除按钮立即生效，与保存目录和输入框附件无关。 */
  async function clearHistory() {
    if (!storage) return;
    setError("");
    setConfirmClear(false);
    try {
      if (!(await window.host.capture.clearHistory()).ok) throw Error("clear");
      setStorage({ ...storage, historyCount: 0 });
    } catch { setError(translate("capture:storageError")); }
  }
  /** 改某一个快捷键。 */
  const setShortcut = (which: keyof CaptureSettings["shortcuts"], v: string | null) => setCapture({ shortcuts: { ...s.shortcuts, [which]: v } });
  return (
    <div className="space-y-3">
      <section className="settings-group">
        <h3 className="settings-heading">{translate("capture:keys")}</h3>
        <SettingsRow label={translate("capture:toInput")} help={translate("capture:attach")}>
          <ShortcutRecorder id="insert" value={s.shortcuts.insert} other={[s.shortcuts.feedback,s.shortcuts.pin]} onChange={v => setShortcut("insert", v)} autoFocus={focus === "shortcut"} />
        </SettingsRow>
        <SettingsRow label={translate("capture:toFeedback")} help={translate("capture:full")}>
          <ShortcutRecorder id="feedback" value={s.shortcuts.feedback} other={[s.shortcuts.insert,s.shortcuts.pin]} onChange={v => setShortcut("feedback", v)} />
        </SettingsRow>
        <SettingsRow label={translate("capture:pinClip")} help={translate("capture:pinHelp")}>
          <ShortcutRecorder id="pin" value={s.shortcuts.pin} other={[s.shortcuts.insert,s.shortcuts.feedback]} onChange={v => setShortcut("pin",v)} />
        </SettingsRow>
        <p className="mt-2">{translate("capture:instructions")}</p>
      </section>
      <section className="settings-group">
        <h3 className="settings-heading">{translate("capture:privacy")}</h3>
        <p className="mb-2">{translate("capture:maskHelp")}</p>
        <MaskMatrix setCapture={setCapture} value={s.mask} />
      </section>
      <section className="settings-group">
        <h3 className="settings-heading">{translate("capture:picture")}</h3>
        <SettingsRow label={translate("capture:doubleClick")} help={translate("capture:doubleClickHelp")}>
          <Select value={s.doubleClick} onValueChange={v => setCapture({ doubleClick: v === "insert" || v === "copy" ? v : "both" })}>
            <SelectTrigger aria-label={translate("capture:doubleClick")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="both">{translate("capture:insertAndCopy")}</SelectItem>
              <SelectItem value="insert">{translate("capture:insertOnly")}</SelectItem>
              <SelectItem value="copy">{translate("capture:copyOnly")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow label={translate("capture:resolution")} help={translate("capture:resHelp")}>
          <Select value={s.resolution} onValueChange={v => setCapture({ resolution: v === "native" ? "native" : "ui" })}>
            <SelectTrigger aria-label={translate("capture:resolution")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ui">{translate("capture:ui")}</SelectItem>
              <SelectItem value="native">{translate("capture:native")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow label={translate("capture:fileName")} help={translate("capture:fileNameHelp", { name: captureName(s.datedName) })}>
          <Select value={s.datedName?"dated":"fixed"} onValueChange={v=>setCapture({datedName:v==="dated"})}>
            <SelectTrigger aria-label={translate("capture:fileName")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="dated">{translate("capture:datedName")}</SelectItem>
              <SelectItem value="fixed">Capture.png</SelectItem>
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow label={translate("capture:saveFolder")} help={translate("capture:saveFolderHelp")}>
          <div className="flex min-w-0 items-center gap-1">
            <button type="button" className="settings-select flex min-w-0 flex-1 items-center gap-2" title={folder} aria-label={translate("capture:changeFolder")} onClick={chooseFolder}>
              <Pencil className="shrink-0" size={14}/><span className="truncate">{s.saveFolder || translate("capture:systemFolder")}</span>
            </button>
            {folder && <button type="button" className="p-1" title={translate("capture:openFolder")} aria-label={translate("capture:openFolder")} onClick={() => openFolder(folder)}><FolderOpen size={16}/></button>}
            {s.saveFolder && <button type="button" className="p-1" title={translate("capture:systemFolder")} aria-label={translate("capture:systemFolder")} onClick={()=>{setError("");setCapture({saveFolder:""});}}><X size={15}/></button>}
          </div>
        </SettingsRow>
        {folder && <p className="break-all" dir="auto">{folder}</p>}
      </section>
      <section className="settings-group">
        <h3 className="settings-heading">{translate("capture:storage")}</h3>
        <SettingsRow label={translate("capture:historyLimit")} help={translate("capture:historyPrivacy")}>
          <Select value={String(s.historyLimit)} onValueChange={v => setCapture({ historyLimit: historyLimits.find(n => String(n) === v)! })}>
            <SelectTrigger aria-label={translate("capture:historyLimit")}><SelectValue /></SelectTrigger>
            <SelectContent>{historyLimits.map(n => <SelectItem key={n} value={String(n)}>{n ? translate("capture:keepLast", { total: n }) : translate("capture:noHistory")}</SelectItem>)}</SelectContent>
          </Select>
        </SettingsRow>
        {storage && <div className="settings-action">
          <p role="status">{confirmClear ? translate("capture:clearHistoryConfirm") : translate("capture:historyCount", { total: storage.historyCount })}</p>
          <div className="flex gap-3">
            {confirmClear && <button type="button" onClick={() => setConfirmClear(false)}>{translate("capture:cancel")}</button>}
            <button type="button" className="text-[var(--cf-red)] disabled:opacity-50" disabled={!storage.historyCount} onClick={confirmClear ? clearHistory : () => setConfirmClear(true)}>
              {translate(confirmClear ? "capture:clearNow" : "capture:clearHistory")}
            </button>
          </div>
        </div>}
        <SettingsRow label={translate("capture:attachments")} help={translate("capture:png")}>
          <button type="button" className="settings-select flex items-center justify-center gap-2" disabled={!storage} title={storage?.attachments} onClick={() => storage && openFolder(storage.attachments)}>
            <FolderOpen size={15}/>{translate("capture:openAttachments")}
          </button>
        </SettingsRow>
        {error && <p role="alert" className="text-[var(--cf-red)]">{error}</p>}
      </section>
    </div>
  );
}
