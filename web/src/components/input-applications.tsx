// SPDX-License-Identifier: Apache-2.0
import React, { useLayoutEffect } from "react";
import { useVirtualWindow } from "@/features/git/use-virtual-window";
import { applicationInfo, type InputRow } from "./input-resources";

const rowHeight = 48;

/** 只挂载可见的应用行，键盘跳转到未渲染的进程时先移动视口。 */
export function InputApplications({ id, rows, index, label, status, choose }: {
  id: string; rows: InputRow[]; index: number; label: string; status: string; choose(row: InputRow): void;
}) {
  const { containerRef, windowState: { start, end, top, bottom } } = useVirtualWindow(rows.length, rowHeight, 4);
  useLayoutEffect(() => {
    const list = containerRef.current;
    if (!list) return;
    const y = index * rowHeight;
    if (y < list.scrollTop) list.scrollTop = y;
    else if (y + rowHeight > list.scrollTop + list.clientHeight) list.scrollTop = y + rowHeight - list.clientHeight;
  }, [containerRef, index, rows]);
  // 读取、筛选和拾取共用固定高度，避免向上弹出的面板带着准星跳动。
  return <div className="flex h-[336px] min-h-0 flex-col">
    {status && <div role="status" className={"px-3 py-2 text-center text-[var(--cf-panel-secondary)] " + (rows.length ? "text-xs" : "my-auto")}>
      {status}
    </div>}
    <div ref={containerRef} id={id} role="listbox" aria-label={label} className="min-h-0 overflow-y-auto overscroll-contain">
      <div style={{ paddingTop: top, paddingBottom: bottom }}>
        {rows.slice(start, end).map((row, offset) => {
          const item = row.application!, i = start + offset;
          return <button key={item.handle || "p" + item.pid} id={id + i} type="button" role="option" tabIndex={-1} title={applicationInfo(item)}
            aria-selected={index === i} aria-posinset={i + 1} aria-setsize={rows.length} style={{ height: rowHeight }}
            className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 text-left hover:bg-[var(--cf-surface-hover)] aria-selected:bg-[var(--cf-accent-light)]"
            onMouseDown={e => e.preventDefault()} onClick={() => choose(row)}>
            <row.icon size={16} className={index === i ? "shrink-0 text-[var(--cf-panel-selected)]" : "shrink-0 text-[var(--cf-text-secondary)]"}/>
            <span className="min-w-0 flex-1">
              <span className="block truncate leading-5">{row.name}</span>
              <small className="block truncate text-xs text-[var(--cf-panel-secondary)]">{[row.hint, item.path || item.className].filter(Boolean).join(" · ") || "—"}</small>
            </span>
            <small className="shrink-0 text-xs tabular-nums text-[var(--cf-panel-secondary)]">PID {item.pid}</small>
          </button>;
        })}
      </div>
    </div>
  </div>;
}
