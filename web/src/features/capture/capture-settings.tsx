import { t as translate } from "i18next";
import { useTranslation } from "react-i18next";
import React, { useEffect, useRef, useState } from "react";
import { FolderOpen, Keyboard, Pencil, Pin, RefreshCw, Scan, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { SettingsRow, SettingsSelectTrigger as SelectTrigger } from "@/features/settings/settings-layout";
import { checkShortcut, shortcutOf } from "./shortcuts";
import { captureName, hdrOptions, historyKinds, MAX_HISTORY, type CapturePatch, type CaptureSettings, type Group, type HistoryKind } from "../../../../electron/captureSettings";
import type { HistoryInfo } from "../../../../electron/captureHistory";
import { formatBytes } from "@/lib/utils";
import { RecordingSettings } from "./recording-settings";
import { GROUPS } from "./privacy";

/** 快捷键录制框：点一下开始录，Esc 取消，Backspace 清除；不合规的组合就地说明原因。 */
function ShortcutRecorder({ id, value, other, onChange, autoFocus, required }: {
  id: string; value: string | null; other: (string | null)[]; onChange: (v: string | null) => void; autoFocus?: boolean; required?: boolean;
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
    if (e.key === "Backspace" || e.key === "Delete") {
      if (!required) onChange(null);
      return void (setRecording(false), setError(""));
    }
    const combo = shortcutOf(e.nativeEvent);
    if (!combo) return;
    const special = (id === "pin" && combo === "Ctrl+2") || (id === "restore" && combo === "Ctrl+3");
    const problem = other.includes(combo) ? translate("capture:duplicate") : special ? null : checkShortcut(combo,null);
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
        {value && !recording && !required && (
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

const historyColors = { screens:"bg-[var(--cf-accent)]", pins:"bg-[var(--cf-purple)]" };

/** 使用已生效的上限，编辑设置草稿时仍显示当前目录的真实用量。 */
function HistoryUsage({ info }: { info: HistoryInfo }) {
  const { t } = useTranslation();
  const { sizes, limitBytes } = info;
  const used = sizes.screens + sizes.pins;
  const percent = 100 * used / limitBytes;
  const usedText = formatBytes(used), limitText = formatBytes(limitBytes);
  return <div className="space-y-2">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <div className="flex flex-wrap items-baseline gap-1.5">
        <span className="text-xs text-[var(--cf-panel-secondary)]">{t("capture:historyUsed")}</span>
        <strong className="text-base font-semibold">{usedText}</strong>
        <span className="text-[var(--cf-panel-secondary)]">/ {limitText}</span>
        <span className="ml-1 text-xs font-semibold text-[var(--cf-panel-selected)]">{percent > 0 && percent < 1 ? "<1" : Math.round(percent)}%</span>
      </div>
      <span className="text-xs text-[var(--cf-panel-secondary)]">{t("capture:historyLeft",{size:formatBytes(limitBytes-used)})}</span>
    </div>
    <div role="meter" aria-label={t("capture:historyMaxMB")} aria-valuenow={Math.min(percent,100)} aria-valuemin={0} aria-valuemax={100}
      aria-valuetext={usedText + " / " + limitText} className="flex h-2 overflow-hidden rounded-full bg-[var(--cf-border)]">
      {(["screens","pins"] as const).map(kind => <span key={kind} className={historyColors[kind]}
        style={{width:(100 * sizes[kind] / limitBytes) + "%"}}/>)}
    </div>
  </div>;
}

/** 截图设置和数据与存储使用同一套统计、选择和确认。 */
export function CaptureRecords({ focus, initial, title }: { focus?:boolean; initial?: Awaited<ReturnType<typeof window.host.capture.storage>>; title?:string }) {
  const { t:translate } = useTranslation();
  const [info,setInfo] = useState(initial?.history);
  const [selected,setSelected] = useState<HistoryKind[] | null>(focus ? [] : null);
  const [confirm,setConfirm] = useState(false);
  const [error,setError] = useState(initial && !initial.history ? translate("capture:storageError") : "");
  const [busy,setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  /** 刷新后取消上次勾选，避免把新增的贴图带入下一次清理。 */
  async function refresh(clear = false) {
    setBusy(true);
    setError("");
    try {
      if (clear && (!info || !selected?.length || !(await window.host.capture.clearHistory(selected,info.revision)).ok)) throw Error("clear");
      const next = await window.host.capture.storage();
      if (!next.history) throw Error("history");
      setInfo(next.history);
    } catch { setError(translate("capture:storageError")); }
    finally { setBusy(false); setConfirm(false); setSelected(null); }
  }
  useEffect(() => { if (!initial) void refresh(); }, []);
  useEffect(() => { if (focus && info) panel.current?.scrollIntoView?.({block:"center"}); },[focus,!!info]);
  /** 只打开已经存在且仍是目录的历史位置。 */
  async function open() {
    if (!info) return;
    try {
      if (!(await window.host.utils.pathExists(info.folder,true)).isDirectory || !(await window.host.utils.openPath(info.folder)).ok) throw Error("folder");
    } catch { setError(translate("capture:folderError")); }
  }
  return <div ref={panel} className="space-y-2 tabular-nums">
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h3 className="settings-subtitle">{title ?? translate("capture:instanceHistory")}</h3>
        {info && <span className="text-xs text-[var(--cf-panel-secondary)]">{translate("capture:totalImages",{size:formatBytes(info.bytes)})}</span>}
      </div>
      <div className="flex items-center gap-2">
        <Button type="button" size="xs" variant="ghost" className="gap-1.5" disabled={busy} onClick={() => refresh()}>
          <RefreshCw size={13} aria-hidden/>{translate(busy ? "settings:appData.refreshing" : "settings:appData.refresh")}
        </Button>
        {info && !selected && <Button type="button" size="xs" variant="outline" className="gap-1.5" disabled={busy || !historyKinds.some(kind => info.counts[kind])} onClick={() => setSelected([])}>
          <Trash2 size={13} aria-hidden/>{translate("capture:clearRecords")}
        </Button>}
      </div>
    </div>
    {info && <>
      <div className="settings-inset space-y-3 px-4 py-3">
        <HistoryUsage info={info}/>
        <fieldset className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,265px),1fr))] gap-x-7 gap-y-2" disabled={busy || confirm}>
          <legend className="sr-only">{translate(selected ? "capture:clearRecords" : "capture:instanceHistory")}</legend>
          {historyKinds.map(kind => <label key={kind} className="flex min-w-0 items-center gap-2 has-[:enabled]:cursor-pointer">
            {selected && <input type="checkbox" className="shrink-0 accent-[var(--cf-accent)]" checked={selected.includes(kind)} disabled={!info.counts[kind]}
              onChange={e => setSelected(e.target.checked ? [...selected,kind] : selected.filter(k => k !== kind))}/>}
            <span aria-hidden className="flex w-3.5 shrink-0 justify-center text-[var(--cf-panel-secondary)]">
              {kind === "areas" ? <Scan size={14}/> : kind === "openPins" ? <Pin size={14}/> : <span className={"h-2 w-2 rounded-full " + historyColors[kind]}/>}
            </span>
            <span>{translate("capture:"+kind)}</span>
            <span className="shrink-0 text-xs text-[var(--cf-panel-secondary)]">{translate(kind === "areas" ? "capture:areaCount" : "capture:imageCount",{n:info.counts[kind]})}</span>
            <span className="ml-auto text-right text-xs font-medium">{kind === "areas" ? translate("capture:onlyCoordinates")
              : kind === "openPins" ? translate("capture:extraUsage",{size:formatBytes(info.sizes.openPins)}) : formatBytes(info.sizes[kind])}</span>
          </label>)}
        </fieldset>
        <div className="flex min-w-0 items-center gap-2 border-t border-[var(--cf-border)] pt-2 text-xs text-[var(--cf-panel-secondary)]">
          <FolderOpen size={14} aria-hidden className="shrink-0"/>
          <span className="flex-1 select-all truncate" title={info.folder} dir="auto">{info.folder}</span>
          <button type="button" className="shrink-0 text-[var(--cf-panel-selected)] hover:underline" onClick={open}>{translate("capture:openHistory")}</button>
        </div>
      </div>
      {info.lowSpace && <p role="status" className="text-[var(--cf-red)]">{translate("capture:lowSpace")}</p>}
      {info.pendingBytes > 0 && <p role="alert" className="text-xs text-[var(--cf-red)]">{translate("capture:pendingRemoval",{size:formatBytes(info.pendingBytes)})}</p>}
      {selected && <>
        <p>{translate("capture:clearScope")}</p>
        {selected.includes("openPins") && <p role="alert" className="text-xs text-[var(--cf-red)]">{translate("capture:removeOpenPins")}</p>}
        {confirm && <p role="alert" className="text-[var(--cf-red)]">{translate("capture:confirmKinds",{kinds:selected.map(k=>translate("capture:"+k)).join(" / ")})}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => confirm ? setConfirm(false) : setSelected(null)}>{translate("capture:cancel")}</Button>
          <Button type="button" size="sm" variant={confirm ? "danger" : "outline"} disabled={!selected.length || busy} onClick={() => confirm ? refresh(true) : setConfirm(true)}>
            {translate(confirm ? "capture:clearNow" : "capture:clearSelected")}
          </Button>
        </div>
      </>}
    </>}
    {error && <p role="alert" className="text-[var(--cf-red)]">{error}</p>}
  </div>;
}

/** “截图”栏目正文；focus 为 "shortcut" 时自动进入快捷键录制。 */
export function CaptureSettingsSection({ focus, value: s, onChange }: { focus?: string; value: CaptureSettings; onChange: (value: CapturePatch) => void }) {
  /** 修改设置页草稿。 */
  const setCapture = onChange;
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof window.host.capture.storage>>>();
  const [error, setError] = useState("");
  const folder = s.saveFolder || storage?.lastFolder;
  useEffect(() => {
    let active = true;
    void window.host.capture.storage().then(info => {
      if (active) setStorage(info);
    }).catch(() => { if (active) setError(translate("capture:storageError")); });
    return () => { active = false; };
  }, []);
  /** 目录只写入设置草稿，取消选择保留原值。 */
  async function chooseFolder(history = false) {
    setError("");
    try {
      const result=await window.host.utils.chooseFolder({title:translate(history ? "capture:historyFolder" : "capture:saveFolder"),defaultPath:history ? s.historyFolder || undefined : folder});
      if (result.ok && result.path) {
        if (history && !(await window.host.capture.historyLocation(result.path)).ok) return setError(translate("capture:unsafeFolder"));
        setCapture(history ? {historyFolder:result.path} : {saveFolder:result.path});
      }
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
  /** 所有截图和录屏快捷键共享冲突检查。 */
  const others = (id: string) => Object.entries(s.shortcuts).filter(([key]) => key !== id).map(([,v]) => v ?? null);
  /** 改某一个快捷键。 */
  const setShortcut = (which: keyof CaptureSettings["shortcuts"], v: string | null) => setCapture({ shortcuts: { [which]: v } });
  return (
    <div className="space-y-3">
      <section className="settings-group">
        <h3 className="settings-heading">{translate("capture:keys")}</h3>
        <SettingsRow label={translate("capture:toInput")} help={translate("capture:attach")}>
          <ShortcutRecorder id="insert" value={s.shortcuts.insert} other={others("insert")} onChange={v => setShortcut("insert", v)} autoFocus={focus === "shortcut"} />
        </SettingsRow>
        <SettingsRow label={translate("capture:toFeedback")} help={translate("capture:full")}>
          <ShortcutRecorder id="feedback" value={s.shortcuts.feedback} other={others("feedback")} onChange={v => setShortcut("feedback", v)} />
        </SettingsRow>
        <SettingsRow label={translate("capture:pinClip")} help={translate("capture:pinHelp")}>
          <ShortcutRecorder id="pin" value={s.shortcuts.pin} other={others("pin")} onChange={v => setShortcut("pin",v)} />
        </SettingsRow>
        <SettingsRow label={translate("capture:restorePin")} help={translate("capture:restoreHelp")}>
          <ShortcutRecorder id="restore" value={s.shortcuts.restore ?? null} other={others("restore")} onChange={v => setShortcut("restore",v)} />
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
        {storage?.hdr && (Object.keys(hdrOptions) as (keyof typeof hdrOptions)[]).map(key => (
          <SettingsRow key={key} label={translate("capture:hdr."+key)} help={translate("capture:hdr."+key+"Help")}>
            <Select value={s[key] ?? hdrOptions[key][0]} onValueChange={v=>setCapture({[key]:v})}>
              <SelectTrigger aria-label={translate("capture:hdr."+key)}><SelectValue /></SelectTrigger>
              <SelectContent>{hdrOptions[key].map(option=><SelectItem key={option} value={option}>
                {translate("capture:hdr."+option)}
              </SelectItem>)}</SelectContent>
            </Select>
          </SettingsRow>
        ))}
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
            <button type="button" className="settings-select flex min-w-0 flex-1 items-center gap-2" title={folder} aria-label={translate("capture:changeFolder")} onClick={() => chooseFolder()}>
              <Pencil className="shrink-0" size={14}/><span className="truncate">{s.saveFolder || translate("capture:systemFolder")}</span>
            </button>
            {folder && <button type="button" className="p-1" title={translate("capture:openFolder")} aria-label={translate("capture:openFolder")} onClick={() => openFolder(folder)}><FolderOpen size={16}/></button>}
            {s.saveFolder && <button type="button" className="p-1" title={translate("capture:systemFolder")} aria-label={translate("capture:systemFolder")} onClick={()=>{setError("");setCapture({saveFolder:""});}}><X size={15}/></button>}
          </div>
        </SettingsRow>
        {folder && <p className="break-all" dir="auto">{folder}</p>}
      </section>
      <section className="settings-group">
        {storage ? <CaptureRecords title={translate("capture:storage")} initial={storage} focus={focus === "records"}/>
          : <h3 className="settings-heading">{translate("capture:storage")}</h3>}
        <p className="my-3">{translate("capture:historyPrivacy")}</p>
        {(["historyLimit","areaLimit","pinLimit","historyMaxMB"] as const).map(key =>
          <SettingsRow key={key} label={translate("capture:"+key)} help={translate("capture:"+key+"Help")}>
            <label className="flex items-center gap-2">
              <input type="number" aria-label={translate("capture:"+key)} aria-describedby={"capture-unit-"+key} min={key === "historyMaxMB" ? 1 : 0} max={MAX_HISTORY} step={1} required
                className="settings-select flex-1 tabular-nums" defaultValue={s[key]} onChange={e => {
                  if (e.currentTarget.validity.valid) setCapture({[key]:e.currentTarget.valueAsNumber});
                }} onBlur={e => { e.currentTarget.value=String(s[key]); }} />
              <span id={"capture-unit-"+key} className="w-11 text-xs text-[var(--cf-panel-secondary)]">{key === "historyMaxMB" ? "MB" : translate(key === "areaLimit" ? "capture:areaUnit" : "capture:imageUnit")}</span>
            </label>
          </SettingsRow>)}
        <SettingsRow label={translate("capture:historyFolder")} help={translate("capture:folderHelp")}>
          <div className="flex min-w-0 items-center gap-1">
            <button type="button" className="settings-select flex min-w-0 flex-1 items-center gap-2" title={s.historyFolder || translate("capture:defaultFolder")} onClick={() => chooseFolder(true)}>
              <Pencil className="shrink-0" size={14}/><span className="truncate">{s.historyFolder || translate("capture:defaultFolder")}</span>
            </button>
            {s.historyFolder && <button type="button" title={translate("capture:defaultFolder")} aria-label={translate("capture:defaultFolder")} onClick={() => setCapture({historyFolder:""})}><X size={15}/></button>}
          </div>
        </SettingsRow>
        <SettingsRow label={translate("capture:pinOrder")} help={translate("capture:orderHelp")}>
          <Select value={s.pinOrder} onValueChange={v => setCapture({pinOrder:v === "created" ? "created" : "closed"})}>
            <SelectTrigger aria-label={translate("capture:pinOrder")}><SelectValue/></SelectTrigger>
            <SelectContent>{["closed","created"].map(v => <SelectItem key={v} value={v}>{translate("capture:order_"+v)}</SelectItem>)}</SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow label={translate("capture:startupPins")} help={translate("capture:startupHelp")}>
          <input type="checkbox" role="switch" className="justify-self-end" aria-label={translate("capture:startupPins")} checked={s.restoreOpenPins} onChange={e => setCapture({restoreOpenPins:e.target.checked})}/>
        </SettingsRow>
        <SettingsRow label={translate("capture:attachments")} help={translate("capture:png")}>
          <button type="button" className="settings-select flex items-center justify-center gap-2" disabled={!storage} title={storage?.attachments} onClick={() => storage && openFolder(storage.attachments)}>
            <FolderOpen size={15}/>{translate("capture:openAttachments")}
          </button>
        </SettingsRow>
      </section>
      <RecordingSettings value={s} onChange={setCapture} onError={setError}>
        {(["record", "pause", "stop"] as const).map(id => (
          <SettingsRow key={id} label={translate("capture:recordPrefs." + id)} help={id === "stop" ? translate("capture:recordPrefs.stopHelp") : undefined}>
            <ShortcutRecorder id={id} value={s.shortcuts[id] ?? null} other={others(id)} onChange={v => setShortcut(id,v)} required={id === "stop"} />
          </SettingsRow>
        ))}
      </RecordingSettings>
      {error && <p role="alert" className="text-[var(--cf-red)]">{error}</p>}
    </div>
  );
}
