// SPDX-License-Identifier: Apache-2.0
import React, { useId, useRef } from "react";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

/** 标准速度用空心入口，加速后分别显示单闪电和双闪电。 */
export function SpeedIcon({ speed = "standard" }: { speed?: string }) {
  const double = speed === "ultrafast";
  return <svg width="15" height="14" viewBox="0 0 22 20" aria-hidden="true"
    stroke="currentColor" strokeLinejoin="round" strokeLinecap="round" fill="none">
    <path d="M12.5 2.5 5 12h5l-.5 5.5L17 8h-5z" transform={double ? "translate(-2 0)" : undefined}
      strokeWidth={speed === "standard" ? 1.6 : 1.3} fill={speed === "standard" ? "none" : "currentColor"}/>
    {double && <path d="m14 4.5 1.6-2L15.2 8H20l-7.5 9.5" strokeWidth="1.6"/>}
  </svg>;
}

/** 原生子浮层保留外层滑杆的位置，按当前模型的目录列出可选速度。 */
export function SpeedPicker({ speed, speeds, names, disabled, onSelect }: {
  speed?: string; speeds: string[]; names?: Record<string, string>; disabled: boolean; onSelect: (value: string) => void;
}) {
  const { t } = useTranslation("terminal");
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  /** 终端未确认速度时不预选默认档。 */
  const label = (value: string) => names?.[value] ?? value[0].toUpperCase() + value.slice(1);
  const title = t("modelPicker.speed") + (speed ? " · " + label(speed) : "");
  const options = ["standard", ...speeds];
  return <>
    <button type="button" className="cf-speed-trigger" data-speed={speed} disabled={disabled} title={title}
      aria-label={title} {...{ popovertarget: id }} onClick={event => {
        const popup = menu.current;
        if (!popup) return;
        const rect = event.currentTarget.getBoundingClientRect();
        popup.style.left = Math.max(8, Math.min(rect.right + 6, window.innerWidth - 232)) + "px";
        popup.style.setProperty("--speed-top", Math.max(8, rect.top - 6) + "px");
      }}>
      <SpeedIcon speed={speed}/>
    </button>
    <div ref={menu} id={id} {...{ popover: "auto" }} className="cf-model-panel cf-speed-menu" role="group" aria-label={t("modelPicker.speed")}>
      {options.map(value => <button key={value} type="button" disabled={disabled}
        data-speed={value} aria-pressed={speed === value} onClick={() => {
          menu.current?.hidePopover();
          if (speed !== value) onSelect(value);
        }}>
        <span>{label(value)}{["standard", "fast", "ultrafast"].includes(value) && <small>{t(`modelPicker.speedHint.${value}`)}</small>}</span>
        {speed === value && <Check size={15}/>}
      </button>)}
    </div>
  </>;
}
