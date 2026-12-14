// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

const MIN_INPUT_HEIGHT = 80;
const MAX_INPUT_SHARE = 0.7;

/** 每个终端标签独立保留消息输入高度，全屏编辑时暂时隐藏普通输入区。 */
export function ConsoleInputPanel({ initialHeight, onHeightChange, hidden, compact, label, scheduled, children }: {
  initialHeight?: number;
  onHeightChange: (height: number | undefined) => void;
  hidden: boolean;
  compact: boolean;
  label: string;
  scheduled?: ReactNode;
  children: ReactNode;
}) {
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<AbortController>();
  const [height, setHeight] = useState(initialHeight);
  const [maxHeight, setMaxHeight] = useState<number>();
  const defaultHeight = compact ? 120 : 140;
  const max = maxHeight ?? defaultHeight;
  const min = Math.min(MIN_INPUT_HEIGHT, max);

  useLayoutEffect(() => {
    const input = panel.current;
    const section = input?.parentElement;
    const host = section?.parentElement;
    if (!input || !section || !host) return;
    /** 按窗口和定时任务区的实际高度同步拖动范围。 */
    const measure = () => {
      if (!host.clientHeight) return;
      const scheduledHeight = section.clientHeight - input.clientHeight;
      setMaxHeight(Math.max(0, Math.floor(host.clientHeight * MAX_INPUT_SHARE - scheduledHeight)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    observer.observe(section);
    observer.observe(input);
    return () => observer.disconnect();
  }, [hidden]);

  useLayoutEffect(() => () => drag.current?.abort(), [hidden]);

  /** 只记住手动调整的高度，重置后继续跟随当前布局的默认值。 */
  function resize(next: number | undefined): void {
    const value = next === undefined ? undefined : Math.max(min, Math.min(max, next));
    setHeight(value);
    onHeightChange(value);
  }

  if (hidden) return null;
  return (
    <div className="relative z-30 mt-0.5 flex w-full shrink-0 flex-col" style={{ maxHeight: `${MAX_INPUT_SHARE * 100}%` }}>
      <div
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-controls={panelId}
        aria-orientation="horizontal"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.min(max, height ?? defaultHeight)}
        aria-keyshortcuts="Enter"
        title={label}
        className="group/handle absolute -top-1.5 left-1/2 z-40 flex h-3 w-20 -translate-x-1/2 cursor-row-resize touch-none select-none items-center justify-center rounded focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--cf-accent)]"
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || !panel.current) return;
          event.preventDefault();
          const handle = event.currentTarget;
          const { pointerId, clientY } = event;
          const startHeight = panel.current.clientHeight;
          handle.focus({ preventScroll: true });
          try { handle.setPointerCapture(pointerId); } catch {}
          drag.current?.abort();
          const events = new AbortController();
          drag.current = events;
          const options = { capture: true, signal: events.signal };
          /** 光标移入终端或捕获失效时，窗口仍能完成这次拖动。 */
          const track = (pointer: PointerEvent) => {
            if (pointer.pointerId !== pointerId) return;
            if (pointer.type === "pointerup" || (pointer.type === "pointermove" && (pointer.buttons & 1)))
              resize(startHeight + clientY - pointer.clientY);
            if (pointer.type !== "pointermove" || !(pointer.buttons & 1)) events.abort();
          };
          window.addEventListener("pointermove", track, options);
          window.addEventListener("pointerup", track, options);
          window.addEventListener("pointercancel", track, options);
          window.addEventListener("blur", () => events.abort(), options);
        }}
        onDoubleClick={() => resize(undefined)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            resize(undefined);
            return;
          }
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          resize((panel.current?.clientHeight ?? defaultHeight) + (event.key === "ArrowUp" ? 16 : -16));
        }}
      >
        <span aria-hidden="true" className="h-0.5 w-8 rounded-full bg-[var(--cf-border-strong)] group-hover/handle:bg-[var(--cf-accent)] group-focus-visible/handle:bg-[var(--cf-accent)]" />
      </div>
      {scheduled}
      <div ref={panel} id={panelId} className="relative flex min-h-0 w-full flex-col" style={{ height: height ?? defaultHeight }}>
        {children}
      </div>
    </div>
  );
}
