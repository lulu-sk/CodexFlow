// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

const COLUMNS = {
  left: { initial: 222, min: 210, max: 480 },
  right: { initial: 240, min: 200, max: 640 },
} as const;
const CENTER_MIN_WIDTH = 440;

/** 两侧同时放宽时，各自最多使用中央区以外的一半。 */
function getColumnMax(side: keyof typeof COLUMNS): number {
  const { min, max } = COLUMNS[side];
  return Math.max(min, Math.min(max, Math.floor((document.documentElement.clientWidth - CENTER_MIN_WIDTH) / 2)));
}

/** 用应用级像素宽度记住偏好，窗口缩小只影响当前显示宽度。 */
export function AppSidebarColumn({ side, label, children }: { side: keyof typeof COLUMNS; label: string; children: ReactNode }) {
  const { initial, min, max } = COLUMNS[side];
  const storageKey = `cf.app.sidebar-width.${side}`;
  const [initialWidth] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(stored) && stored >= min && stored <= max) return Math.round(stored);
    } catch { /* 存储不可用时沿用默认宽度。 */ }
    return initial;
  });
  const preferred = useRef(initialWidth);
  const column = useRef<HTMLDivElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; width: number; next: number; max: number; frame: number | null; events: AbortController } | null>(null);
  const direction = side === "left" ? 1 : -1;

  /** 把首选宽度绘制到当前列，同时同步键盘读屏值。 */
  function paint(width: number, limit = getColumnMax(side)): void {
    column.current?.style.setProperty("--cf-sidebar-width", `${width}px`);
    handle.current?.setAttribute("aria-valuenow", String(Math.min(width, limit)));
    handle.current?.setAttribute("aria-valuemax", String(limit));
  }

  /** 只在拖动结束、键盘调节或重置时存储一次。 */
  function commit(width: number): void {
    paint(width);
    if (preferred.current === width) return;
    preferred.current = width;
    try { localStorage.setItem(storageKey, String(width)); } catch { /* 当前窗口仍保留宽度。 */ }
  }

  /** 取消时恢复拖动前的偏好；松手时以最后一个坐标为准。 */
  function finish(pointerId: number, x?: number): void {
    const active = drag.current;
    if (!active || active.id !== pointerId) return;
    drag.current = null;
    active.events.abort();
    if (active.frame !== null) cancelAnimationFrame(active.frame);
    handle.current?.removeAttribute("data-dragging");
    if (handle.current?.hasPointerCapture(pointerId)) handle.current.releasePointerCapture(pointerId);
    const width = x === undefined ? active.width : Math.max(min, Math.min(getColumnMax(side), active.width + direction * (x - active.x)));
    commit(width === active.width ? preferred.current : width);
  }

  /** 离开分隔条仍跟随指针，一帧只改一次样式，避免应用重新渲染。 */
  function move(event: PointerEvent): void {
    const active = drag.current;
    if (!active || event.pointerId !== active.id) return;
    if (event.pointerType === "mouse" && !(event.buttons & 1)) {
      finish(active.id);
      return;
    }
    const next = Math.max(min, Math.min(active.max, active.width + direction * (event.clientX - active.x)));
    if (active.next === next) return;
    active.next = next;
    if (active.frame !== null) return;
    active.frame = requestAnimationFrame(() => {
      active.frame = null;
      paint(active.next, active.max);
    });
  }

  useLayoutEffect(() => {
    /** 窗口变化只重算当前显示范围，保留已存的首选宽度。 */
    const resize = () => {
      if (drag.current) finish(drag.current.id);
      else paint(preferred.current);
    };
    resize();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      drag.current?.events.abort();
      if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame);
    };
  }, [side]);

  return (
    <div ref={column} id={`cf-app-sidebar-${side}`} className="relative h-full min-h-0 min-w-0" style={{
      width: `clamp(${min}px, var(--cf-sidebar-width, ${initialWidth}px), min(${max}px, calc((100vw - ${CENTER_MIN_WIDTH}px) / 2)))`,
    }}>
      {children}
      <div
        ref={handle}
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-controls={`cf-app-sidebar-${side}`}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={initialWidth}
        title={label}
        className={`cf-app-column-handle absolute inset-y-0 z-[41] w-3 cursor-col-resize touch-none select-none outline-none ${side === "left" ? "-right-1.5" : "-left-1.5"}`}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary || drag.current) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 窗口监听仍能处理本次拖动。 */ }
          const max = getColumnMax(side);
          const width = Math.min(preferred.current, max);
          const events = new AbortController();
          const options = { capture: true, signal: events.signal };
          const id = event.pointerId;
          drag.current = { id, x: event.clientX, width, next: width, max, frame: null, events };
          event.currentTarget.dataset.dragging = "";
          // 只在拖动期间切换页面样式，避免终端测字时触发整页样式重算。
          const dragClass = `cf-sidebar-dragging-${side}`;
          document.body.classList.add(dragClass);
          events.signal.addEventListener("abort", () => document.body.classList.remove(dragClass), { once: true });
          window.addEventListener("pointermove", move, options);
          window.addEventListener("pointerup", (pointer) => finish(pointer.pointerId, pointer.clientX), options);
          window.addEventListener("pointercancel", (pointer) => finish(pointer.pointerId), options);
          window.addEventListener("blur", () => finish(id), options);
        }}
        onDoubleClick={() => commit(initial)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && drag.current) {
            event.preventDefault();
            finish(drag.current.id);
            return;
          }
          const max = getColumnMax(side);
          const current = Math.min(preferred.current, max);
          const step = event.shiftKey ? 32 : 8;
          let next: number;
          switch (event.key) {
            case "ArrowLeft": next = current - direction * step; break;
            case "ArrowRight": next = current + direction * step; break;
            case "Home": next = min; break;
            case "End": next = max; break;
            default: return;
          }
          event.preventDefault();
          const width = Math.max(min, Math.min(max, next));
          if (width !== current) commit(width);
        }}
      />
    </div>
  );
}
