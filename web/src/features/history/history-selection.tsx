// SPDX-License-Identifier: Apache-2.0
import { useLayoutEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Check, ListChecks, Minus, Trash2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { HistorySession } from "@/app/app-shared";

type Row = { kind: "group" } | { kind: "session"; node: { session: HistorySession } };
type Selection = { paths: Set<string>; anchor?: string };

/** 按实际展开的顺序选取会话，滚动离屏不影响勾选，折叠和筛选不会留下隐藏目标。 */
export function useHistorySelection(rows: Row[], scope: string, activeId: string | null,
  requestDelete: (items: HistorySession[], keyboard: boolean) => void) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const items = useMemo(() => rows.flatMap((row) =>
    row.kind === "session" && row.node.session.filePath ? [row.node.session] : []), [rows]);
  const selected = useMemo(() => selection
    ? items.filter((item) => selection.paths.has(item.filePath!)) : [], [items, selection]);
  useLayoutEffect(() => {
    if (!selection || selected.length === selection.paths.size) return;
    const paths = new Set(selected.map((item) => item.filePath!));
    setSelection(paths.size ? { paths, anchor: selection.anchor && paths.has(selection.anchor) ? selection.anchor : undefined } : null);
  }, [selected, selection]);
  useLayoutEffect(() => { setSelection(null); }, [scope]);

  /** 普通点击打开会话，多选时点击整行勾选，Shift 从上次点击处连续选择。 */
  function onRowClick(event: MouseEvent, item: HistorySession, open: () => void) {
    if (!selection && !event.ctrlKey && !event.metaKey && !event.shiftKey) return open();
    const path = item.filePath;
    if (!path) return;
    const paths = new Set(selection?.paths);
    if (event.shiftKey) {
      const anchor = selection?.anchor ?? items.find((entry) => entry.id === activeId)?.filePath;
      const start = items.findIndex((entry) => entry.filePath === anchor);
      const end = items.indexOf(item);
      if (start >= 0 && end >= 0) {
        for (let i = Math.min(start, end); i <= Math.max(start, end); i++) paths.add(items[i].filePath!);
        setSelection({ paths, anchor });
        return;
      }
    }
    if (paths.has(path)) paths.delete(path);
    else paths.add(path);
    setSelection({ paths, anchor: path });
  }

  /** 全选只覆盖本次已加载、已展开的行，不自动勾选后续加载的记录。 */
  function selectAll(checked: boolean) {
    setSelection({ paths: new Set(checked ? items.map((item) => item.filePath!) : []) });
  }

  /** 快捷键只在历史栏生效，保留搜索框自身的编辑操作。 */
  function onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.shiftKey
      || (event.target as HTMLElement).closest("input, textarea, [contenteditable=true], [role=menu], [data-cf-dialog-content]")
      || document.querySelector("[data-cf-dialog-content]")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && items.length) {
      selectAll(true);
    } else if (selection && !event.ctrlKey && !event.metaKey && event.key === "Escape") {
      setSelection(null);
    } else if (selection && !event.ctrlKey && !event.metaKey && event.key === "Delete") {
      if (!event.repeat && selected.length) requestDelete(selected, true);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return {
    selection, selected, total: items.length, onRowClick, onKeyDown, selectAll,
    /** 退出多选时清空勾选。 */
    toggle: () => setSelection(selection ? null : { paths: new Set() }),
    /** 鼠标操作不启用回车快捷确认。 */
    remove: () => requestDelete(selected, false),
  };
}

/** 复用引擎图标的位置，开启多选时保持文字对齐。 */
export function HistoryCheck({ checked }: { checked: boolean | "mixed" }) {
  return <span aria-hidden="true" className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border ${checked
    ? "border-[var(--cf-accent)] bg-[var(--cf-accent)] text-white" : "border-[var(--cf-text-muted)]"}`}>
    {checked === "mixed" ? <Minus size={12} /> : checked && <Check size={12} strokeWidth={3} />}
  </span>;
}

const iconButton = "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-apple-sm transition-colors hover:bg-[var(--cf-surface-hover)] focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] disabled:opacity-40";

/** 多选工具替换原来的标题区域，不挤占会话列表高度。 */
export function HistorySelectionBar({ model }: { model: ReturnType<typeof useHistorySelection> }) {
  const { t } = useTranslation(["history", "common"]);
  const count = model.selected.length;
  const all = count > 0 && count === model.total;
  const label = all ? t("history:deselectAll") : t("history:selectAll");
  return <>
    {model.selection && <>
      <button type="button" role="checkbox" aria-checked={all || (count ? "mixed" : false)}
        aria-label={label} title={all ? label : t("history:selectExpanded")}
        className="flex min-w-0 items-center gap-1.5 rounded py-1 text-xs text-[var(--cf-text-secondary)] hover:text-[var(--cf-accent)]"
        onClick={() => model.selectAll(!all)}>
        <HistoryCheck checked={all || (count ? "mixed" : false)} />
        <span className="truncate tabular-nums" aria-live="polite">{count ? t("history:selectedCount", { count }) : label}</span>
      </button>
      <button type="button" className={`${iconButton} ml-auto text-[var(--cf-red)]`} disabled={!count}
        aria-label={t("history:deleteSelected")} title={t("history:deleteSelected")} onClick={model.remove}>
        <Trash2 size={15} />
      </button>
    </>}
    <button type="button" className={`${iconButton} text-[var(--cf-text-muted)] hover:text-[var(--cf-text-primary)]`}
      disabled={!model.selection && !model.total} onClick={model.toggle}
      aria-label={model.selection ? t("common:cancel") : t("history:multiSelect")}
      title={model.selection ? t("common:cancel") : t("history:multiSelectHint")}>
      {model.selection ? <X size={16} /> : <ListChecks size={16} />}
    </button>
  </>;
}
