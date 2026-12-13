// SPDX-License-Identifier: Apache-2.0
import React, { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { EffortAppearance } from "@/lib/effort-appearance";
import "./model-picker.css";

/** 使用终端的英文档位名称。 */
export function levelName(value?: string) {
  if (!value) return "";
  return value === "xhigh" ? "Extra high" : value[0].toUpperCase() + value.slice(1);
}

type Props = {
  levels: string[];
  value: string;
  appearance: EffortAppearance;
  locked?: boolean;
  onPreview: (value?: string) => void;
  onCommit: (value: string) => void;
};

/** 设置预览与终端共用滑杆。按像素跟手，跨过档位才更新文字，松开才提交。 */
export function EffortSlider({ levels, value, appearance, locked, onPreview, onCommit }: Props) {
  const { t } = useTranslation("terminal");
  const track = useRef<HTMLDivElement>(null);
  const bounds = useRef<DOMRect>();
  const gesture = useRef<"key" | {
    id: number; x: number; time: number; next: number; offset: number; thumb: boolean; dragging: boolean;
  }>();
  const [hover, setHover] = useState(-1);
  const index = levels.indexOf(value);
  const last = levels.length - 1;
  const { start, middle, end, motion, particles, meteor, burst } = appearance;

  /** 悬停和点击都按同一组刻度中心计算。 */
  function position(x: number) {
    const rect = bounds.current;
    return rect?.width ? Math.max(0, Math.min(1, (x - rect.left) / rect.width)) : index / last;
  }

  /** 点轨道先选按下的档位，避免快速连点时向下一格移动的动作被当成拖动。 */
  function move(event: React.PointerEvent<HTMLInputElement>) {
    const down = gesture.current;
    if (!event.isPrimary || locked || down === "key") return;
    if (!down) {
      setHover(Math.round(position(event.clientX) * last));
      return;
    }
    if (down.id !== event.pointerId) return;
    if (!down.dragging) {
      if (Math.abs(event.clientX - down.x) < 5 || (!down.thumb && event.timeStamp - down.time < 90)) return;
      down.dragging = true;
      track.current?.style.setProperty("--snap", "0s");
    }
    const progress = position(event.clientX - down.offset);
    track.current?.style.setProperty("--drag", progress * 100 + "%");
    const next = Math.round(progress * last);
    if (next === down.next) return;
    down.next = next;
    onPreview(levels[next]);
  }

  /** 先清空手势，避免释放捕获或失焦时重复提交。 */
  function finish(next?: number) {
    gesture.current = undefined;
    track.current?.style.removeProperty("--snap");
    track.current?.style.removeProperty("--drag");
    setHover(-1);
    onPreview();
    if (next !== undefined && !locked) onCommit(levels[next]);
  }

  return <div className="cf-model-slider" data-motion={motion} data-particles={particles}
    data-peak={index === last} data-burst={burst} data-meteor={meteor}
    style={{ "--position": index / last * 100 + "%", "--start": start, "--middle": middle, "--end": end } as React.CSSProperties}>
    <div ref={track} className="cf-model-track" aria-hidden="true">
      {index >= 0 && <div className="cf-model-fill"><span className="cf-model-sky"/><span className="cf-model-meteor"/></div>}
      {levels.map((e, i) => <i key={e} data-hover={hover === i} data-filled={i < index}/>)}
      {index >= 0 && <div className="cf-model-thumb"/>}
      {hover >= 0 && hover !== index && gesture.current === undefined &&
        <span className="cf-model-hint" style={{ left: hover / last * 100 + "%" }}>{levelName(levels[hover])}</span>}
    </div>
    <input type="range" aria-disabled={locked} aria-label={t("modelPicker.effort")} aria-valuetext={levelName(value) || t("modelPicker.effort")}
      min={0} max={last} value={Math.max(0, index)}
      onPointerEnter={() => {
        if (gesture.current !== undefined) return;
        // 子菜单收起也会触发进入事件，等用户移动鼠标再显示悬停提示。
        bounds.current = track.current?.getBoundingClientRect();
      }}
      onPointerLeave={() => { if (gesture.current === undefined) setHover(-1); }}
      onPointerDown={event => {
        event.preventDefault();
        if (event.button !== 0 || !event.isPrimary || locked || !track.current) return;
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        const rect = track.current.getBoundingClientRect();
        bounds.current = rect;
        const offset = event.clientX - (rect.left + rect.width * index / last);
        const thumb = Math.abs(offset) <= Math.min(14, rect.width / last / 2);
        const next = thumb ? index : Math.round(position(event.clientX) * last);
        gesture.current = { id: event.pointerId, x: event.clientX, time: event.timeStamp, next,
          offset: thumb ? offset : 0, thumb, dragging: false };
        setHover(-1);
        onPreview(levels[next]);
      }}
      onPointerMove={move}
      onPointerUp={event => {
        const down = gesture.current;
        if (down && down !== "key" && down.id === event.pointerId) finish(down.next);
      }}
      onLostPointerCapture={() => { if (gesture.current !== undefined) finish(); }}
      onPointerCancel={() => finish()}
      onKeyDown={event => {
        if (!/^(Arrow|Home|End|Page)/.test(event.key)) return;
        if (locked) event.preventDefault();
        else gesture.current = "key";
      }}
      onKeyUp={event => { if (gesture.current === "key") finish(event.currentTarget.valueAsNumber); }}
      onBlur={() => { if (gesture.current !== undefined) finish(); }}
      onChange={event => {
        if (locked) return;
        const next = event.currentTarget.valueAsNumber;
        if (gesture.current === "key") onPreview(levels[next]);
        else if (gesture.current === undefined) finish(next);
      }}/>
  </div>;
}
