// SPDX-License-Identifier: Apache-2.0
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { MoreHorizontal } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectValue } from "@/components/ui/select";
import { EffortSlider, levelName } from "@/components/effort-slider";
import { DEFAULT_EFFORT_APPEARANCE, type EffortAppearance } from "@/lib/effort-appearance";
import { SettingsSelectTrigger } from "./settings-layout";

// 仅用于试色，与终端实际支持的档位无关。
const sample = ["low", "medium", "high", "xhigh", "max", "ultra"];
const options = { motion: ["smooth", "quick", "off"], particles: ["stars", "dots", "none"] } as const;
const { start, middle, end } = DEFAULT_EFFORT_APPEARANCE;
const palettes = {
  violet: { start, middle, end },
  mint: { start: "#00a8cb", middle: "#26c6b6", end: "#99f0cd" },
  sunset: { start: "#ff9a18", middle: "#fc496a", end: "#c456e6" },
  silver: { start: "#616167", middle: "#b3b3b8", end: "#fafafa" },
};

/** 在设置草稿中预览滑杆，保存前不改终端配置。 */
export function EffortAppearanceCard({ value, onChange }: { value: EffortAppearance; onChange: (value: EffortAppearance) => void }) {
  const { t } = useTranslation("settings");
  const [level, setLevel] = useState("max");
  const [preview, setPreview] = useState<string>();
  const [custom, setCustom] = useState(false);
  const cell = "flex items-center justify-between gap-2 border-t border-[var(--cf-border)] px-3 py-2";
  return <section className="pb-2">
    <div className="settings-action">
      <div>
        <div className="font-medium">{t("settings:effortStyle.title")}</div>
        <p>{t("settings:effortStyle.help")}</p>
      </div>
      <button type="button" className="text-xs text-[var(--cf-accent)]" onClick={() => onChange(DEFAULT_EFFORT_APPEARANCE)}>
        {t("settings:effortStyle.reset")}
      </button>
    </div>
    <div className="mt-2 rounded-lg border border-[var(--cf-border)]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-t-lg bg-[var(--cf-surface-hover)] px-3 py-2">
        <span className="w-28 text-xs text-[var(--cf-text-secondary)]">
          {t("settings:effortStyle.preview")} · <strong className="text-[var(--cf-accent)]">{levelName(preview ?? level)}</strong>
        </span>
        <div className="min-w-[150px] flex-1 [&>.cf-model-slider]:mt-0">
          <EffortSlider appearance={value} levels={sample} value={preview ?? level} onPreview={setPreview} onCommit={setLevel}/>
        </div>
        <div className="flex items-center gap-2">
          {Object.entries(palettes).map(([name, colors]) => <button key={name} type="button"
            title={t(`settings:effortStyle.${name}`)} aria-label={t(`settings:effortStyle.${name}`)}
            aria-pressed={colors.start === value.start && colors.middle === value.middle && colors.end === value.end}
            className="h-5 w-7 rounded-md border border-[var(--cf-border)] outline-offset-2 aria-pressed:outline aria-pressed:outline-2 aria-pressed:outline-[var(--cf-accent)]"
            style={{ background: `linear-gradient(90deg,${colors.start},${colors.middle},${colors.end})` }}
            onClick={() => onChange({ ...value, ...colors })}/>)}
          <button type="button" className="grid h-5 w-7 place-items-center rounded-md border border-[var(--cf-border)] bg-[var(--cf-panel-field)]"
            aria-expanded={custom} title={t("settings:effortStyle.custom")} aria-label={t("settings:effortStyle.custom")}
            onClick={() => setCustom(!custom)}><MoreHorizontal size={14}/></button>
        </div>
      </div>
      {custom && <div className="flex flex-wrap justify-around gap-2 border-t border-[var(--cf-border)] p-2">
        {(["start", "middle", "end"] as const).map(key => <label key={key} className="flex items-center gap-2">
          <input type="color" className="cf-effort-color !h-6 !p-0" value={value[key]} onChange={event => onChange({ ...value, [key]: event.target.value })}/>
          {t(`settings:effortStyle.${key}`)}
        </label>)}
      </div>}
      <div className="settings-effort-options grid">
        {(["motion", "particles"] as const).map(key => <div key={key} className={cell}>
          <span>{t(`settings:effortStyle.${key}`)}</span>
          <Select value={value[key]} onValueChange={option => onChange({ ...value, [key]: option })}>
            <SettingsSelectTrigger className="max-w-32" aria-label={t(`settings:effortStyle.${key}`)}><SelectValue/></SettingsSelectTrigger>
            <SelectContent>
              {options[key].map(option => <SelectItem key={option} value={option}>{t(`settings:effortStyle.${option}`)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>)}
        {(["meteor", "burst"] as const).map(key => <label key={key} className={cell + " cursor-pointer"}>
          {t(`settings:effortStyle.${key}`)}
          <input type="checkbox" role="switch" checked={value[key]} onChange={event => onChange({ ...value, [key]: event.target.checked })}/>
        </label>)}
      </div>
    </div>
  </section>;
}
