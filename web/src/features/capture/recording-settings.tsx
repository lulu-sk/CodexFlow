import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FolderOpen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { SettingsRow, SettingsSelectTrigger } from "@/features/settings/settings-layout";
import { formatBytes } from "@/lib/utils";
import { confirmAction } from "@/lib/message-dialog";
import type { CapturePatch, CaptureSettings } from "../../../../electron/captureSettings";
import { defaultRecording, type RecordingPreferences } from "../../../../electron/recording/preferences";

/** 使用设置窗口的草稿，只有保存时才更改下一次录制。 */
export function RecordingSettings({ value, onChange, onError, children }: React.PropsWithChildren<{
  value: CaptureSettings; onChange: (patch: CapturePatch) => void; onError: (message: string) => void;
}>) {
  const { t } = useTranslation("capture");
  const p = value.recording ?? defaultRecording;
  /** 只提交改动的偏好，不覆盖录屏面板刚保存的其他字段。 */
  const change = (recording: Partial<RecordingPreferences>) => onChange({ recording });
  /** 设置下拉菜单按原值类型回写。 */
  function choice<K extends keyof RecordingPreferences>(key: K, label: string, options: [RecordingPreferences[K], string][]) {
    return <SettingsRow label={label}>
      <Select value={String(p[key])} onValueChange={v => change({ [key]: options.find(([id]) => String(id) === v)?.[0] })}>
        <SettingsSelectTrigger aria-label={label}><SelectValue /></SettingsSelectTrigger>
        <SelectContent>{options.map(([id, text]) => <SelectItem key={String(id)} value={String(id)}>{text}</SelectItem>)}</SelectContent>
      </Select>
    </SettingsRow>;
  }
  /** 系统声音和麦克风分开授权。 */
  function toggle(key: "system" | "microphone" | "cursor" | "clicks" | "keys" | "stems", label: string, help?: string) {
    return <SettingsRow label={label} help={help}>
      <input type="checkbox" role="switch" className="justify-self-end" aria-label={label} checked={p[key]} onChange={e => change({ [key]: e.target.checked })}/>
    </SettingsRow>;
  }
  /** 取消选择不改变原路径。 */
  async function choose() {
    try {
      const res = await window.host.utils.chooseFolder({ title: t("recordPrefs.folder"), defaultPath: p.folder || undefined });
      if (res.ok && res.path) change({ folder: res.path });
    } catch { onError(t("folderError")); }
  }
  return <section className="settings-group" data-recording-settings="">
    <h3 className="settings-heading">{t("rec.title")}</h3>
    {choice("fps", t("recordPrefs.fps"), [15,30,60,120].map(n => [n, t("barA.fps", { n })]))}
    {choice("output", t("barA.output"), [["share", t("barA.share")], ["hdr", t("barA.preserve")]])}
    {choice("delay", t("barA.delay"), [0,3,5].map(n => [n, n ? t("barA.seconds", { n }) : t("barA.none")]))}
    {toggle("system", t("rec.system"))}
    {toggle("microphone", t("rec.mic"), t("recordPrefs.micHelp"))}
    {toggle("stems", t("barA.stems"))}
    {toggle("cursor", t("barA.cursor"))}
    {toggle("clicks", t("rec.clicks"))}
    {toggle("keys", t("rec.keys"), t(p.editable ? "barA.editHint" : "barA.directHint"))}
    {choice("editable", t("barA.saveHint"), [[true, t("barA.editable")], [false, t("barA.direct")]])}
    <SettingsRow label={t("recordPrefs.folder")}>
      <div className="flex min-w-0 items-center gap-2">
        <button type="button" className="settings-select flex min-w-0 flex-1 items-center gap-2" title={p.folder} onClick={choose}>
          <FolderOpen size={14} className="shrink-0"/><span className="truncate">{p.folder || t("recordPrefs.videos")}</span>
        </button>
        {p.folder && <button type="button" aria-label={t("recordPrefs.videos")} onClick={() => change({folder:""})}><X size={15}/></button>}
      </div>
    </SettingsRow>
    {choice("toolbar", t("barA.remote"), [["auto", t("barA.autoBar")], ["show", t("barA.showBar")], ["hide", t("barA.hideBar")]])}
    {children}
  </section>;
}

/** 清理使用主进程核对过的快照，页面不能传入删除路径。 */
export function RecordingStorage() {
  const { t } = useTranslation("capture");
  const [info, setInfo] = useState<Awaited<ReturnType<typeof window.host.capture.recordingStorage>>>();
  const [error, setError] = useState(false), [busy, setBusy] = useState(false);
  /** 清理前再次告知范围和不可撤销的影响。 */
  async function refresh(clear = false) {
    if (clear && (!info?.revision || !await confirmAction({ title: t("recordPrefs.clear"), message: t("recordPrefs.confirm"), confirmLabel: t("recordPrefs.clear") }))) return;
    setBusy(true);
    setError(false);
    try { setInfo(await window.host.capture.recordingStorage(clear ? info?.revision : undefined)); }
    catch { setError(true); }
    finally { setBusy(false); }
  }
  useEffect(() => { void refresh(); }, []);
  return <section className="settings-group" data-recording-storage="">
    <h3 className="settings-heading">{t("recordPrefs.storage")}</h3>
    <SettingsRow label={t("recordPrefs.folder")} help={info?.folder}>
      <Button variant="outline" size="sm" disabled={!info} onClick={async () => {
        if (!info) return;
        try {
          if (!(await window.host.utils.pathExists(info.folder, true)).isDirectory || !(await window.host.utils.openPath(info.folder)).ok) setError(true);
        } catch { setError(true); }
      }}>{t("openFolder")}</Button>
    </SettingsRow>
    {(["videosSize", "edits", "recovery"] as const).map(key => <SettingsRow key={key} label={t("recordPrefs." + key)}>
      <span className="justify-self-end tabular-nums">{info ? formatBytes(info[key === "videosSize" ? "videos" : key]) : "—"}</span>
    </SettingsRow>)}
    <div className="flex flex-wrap justify-end gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => refresh()}>{t("recordPrefs.refresh")}</Button>
      <Button size="sm" variant="outline" disabled={busy || !info?.edits} onClick={() => refresh(true)}>{t("recordPrefs.clear")}</Button>
    </div>
    {error && <p role="alert">{t("recordPrefs.storageError")}</p>}
  </section>;
}
