// SPDX-License-Identifier: Apache-2.0
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EffortSlider, levelName } from "@/components/effort-slider";
import { DEFAULT_EFFORT_APPEARANCE, type EffortAppearance } from "@/lib/effort-appearance";

// 仅用于试色，与终端实际支持的档位无关。
const sample = ["low", "medium", "high", "xhigh", "max", "ultra"];
const options = { motion: ["smooth", "quick", "off"], particles: ["stars", "dots", "none"] } as const;

/** 在设置草稿中预览滑杆，保存前不改终端配置。 */
export function EffortAppearanceCard({ value, onChange }: { value: EffortAppearance; onChange: (value: EffortAppearance) => void }) {
  const { t } = useTranslation("settings");
  const [level, setLevel] = useState("ultra");
  const [preview, setPreview] = useState<string>();
  return <Card>
    <CardHeader>
      <div className="flex items-center justify-between">
        <CardTitle>{t("settings:effortStyle.title")}</CardTitle>
        <button type="button" className="text-xs text-[var(--cf-accent)]" onClick={() => onChange(DEFAULT_EFFORT_APPEARANCE)}>
          {t("settings:effortStyle.reset")}
        </button>
      </div>
    </CardHeader>
    <CardContent className="space-y-4 text-sm">
      <div className="rounded-xl bg-[var(--cf-surface-hover)] px-5 py-3 text-center">
        <span className="text-xs text-[var(--cf-text-secondary)]">{t("settings:effortStyle.preview")} · {levelName(preview ?? level)}</span>
        <div className="mx-auto max-w-xs">
          <EffortSlider appearance={value} levels={sample} value={preview ?? level} onPreview={setPreview} onCommit={setLevel}/>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {(["start", "middle", "end"] as const).map(key => <label key={key} className="flex items-center gap-2">
          <input type="color" className="cf-effort-color" value={value[key]} onChange={event => onChange({ ...value, [key]: event.target.value })}/>
          {t(`settings:effortStyle.${key}`)}
        </label>)}
      </div>
      {(["motion", "particles"] as const).map(key => <div key={key} className="flex flex-wrap items-center justify-between gap-2">
        <span>{t(`settings:effortStyle.${key}`)}</span>
        <div className="inline-flex rounded-lg bg-[var(--cf-surface-hover)] p-1" role="group" aria-label={t(`settings:effortStyle.${key}`)}>
          {options[key].map(option => <button key={option} type="button" aria-pressed={value[key] === option}
            className="rounded-md px-3 py-1 text-xs aria-pressed:bg-[var(--cf-surface-solid)] aria-pressed:shadow-sm"
            onClick={() => onChange({ ...value, [key]: option })}>{t(`settings:effortStyle.${option}`)}</button>)}
        </div>
      </div>)}
      <div className="flex flex-wrap gap-6">
        {(["meteor", "burst"] as const).map(key => <label key={key} className="flex items-center gap-2">
          <input type="checkbox" checked={value[key]} onChange={event => onChange({ ...value, [key]: event.target.checked })}/>
          {t(`settings:effortStyle.${key}`)}
        </label>)}
      </div>
    </CardContent>
  </Card>;
}
