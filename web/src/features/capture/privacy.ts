import { groups, type Group as PanelGroup, type CaptureSettings } from "../../../../electron/captureSettings";
import { terminalViews } from "./terminal";
import i18n from "i18next";

export type Group = PanelGroup | "detected";
export type Rect = { x: number; y: number; w: number; h: number };
export type Unit = { id: string; group: PanelGroup; box: Rect; blank?: boolean };
export type MaskUnit = Omit<Unit, "group"> & { group: Group; pattern?: OffscreenCanvas; match?: string };
export type Mode = "feedback" | "input";
export type Privacy = { groups: Record<Group, boolean>; overrides: Record<string, boolean> };
export const GROUPS = groups.map(id => ({ id, get label() { return i18n.t("capture:" + id); } }));
export const MASK_GROUPS = [...GROUPS, { id: "detected" as const, get label() { return i18n.t("capture:detected"); } }];

/** 每张截图独立保存例外。 */
export function defaultPrivacy(mode: Mode, settings: CaptureSettings): Privacy {
  return { groups: { ...Object.fromEntries(groups.map(id => [id, settings.mask[mode].includes(id)])), detected: mode === "feedback" } as Record<Group, boolean>, overrides: {} };
}

/** 单项决定优先。 */
export function isMasked(unit: MaskUnit, privacy: Privacy) {
  return privacy.overrides[unit.id] ?? privacy.groups[unit.group];
}

/** 部分遮挡时先恢复全遮，并清除组内所有例外。 */
export function toggleGroup(p: Privacy, units: MaskUnit[], group: Group): Privacy {
  const mask = units.some(u => u.group === group && !isMasked(u, p));
  return { groups: { ...p.groups, [group]: mask }, overrides: Object.fromEntries(
    Object.entries(p.overrides).filter(([id]) => !id.startsWith(group + ":"))) };
}

/** 计算两个区域的可见交集。 */
export function intersect(a: Rect, b: Rect) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.w, b.x + b.w) - x, h = Math.min(a.y + a.h, b.y + b.h) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/** 将面板按实际渲染行分段，行间空隙也要覆盖。 */
export function collect() {
  const full = { x: 0, y: 0, w: innerWidth, h: innerHeight };
  const units: Unit[] = [], regions: Rect[] = [];
  const revisions: number[] = [devicePixelRatio, innerWidth, innerHeight];
  const terminalState: number[] = [];
  const activeInput = document.querySelector('[id^="cf-console-input-"]')?.id;
  for (const panel of document.querySelectorAll<HTMLElement>("[data-capture-group]")) {
    const group = panel.dataset.captureGroup as PanelGroup;
    if (panel.parentElement?.closest("[data-capture-group]")) continue;
    const r = panel.getBoundingClientRect();
    let box = intersect(full, { x: r.x, y: r.y, w: r.width, h: r.height });
    if (!box || !panel.checkVisibility()) continue;
    // 全屏输入层覆盖终端，避免一次点击同时命中前后两层。
    if (group === "terminal" && panel.parentElement?.querySelector(':scope > [data-capture-group="input"][data-state]')) continue;
    regions.push(box);
    // 保留固定导航，列表上方有查询内容时一并覆盖。
    const list = panel.querySelector(".cf-project-list-scroll,.history-scroll-area");
    if (list) {
      const search = panel.querySelector("input");
      if (search?.value) {
        const b = search.getBoundingClientRect();
        const field = intersect(box, { x: b.left, y: b.top, w: b.width, h: b.height });
        if (field) units.push({ group, id: group + ":" + units.length, box: field });
      }
      const b = list.getBoundingClientRect();
      box = intersect(box, { x: box.x, y: b.top, w: box.w, h: b.height });
      if (!box) continue;
    }
    for (const el of panel.querySelectorAll(".cf-project-list-scroll,.history-scroll-area,[data-attachment-tray],textarea")) revisions.push(el.scrollTop, el.scrollLeft);
    const screen = panel.querySelector(".xterm-screen");
    const terminal = screen && terminalViews.get(screen);
    const horizontal = group === "tabs";
    const start = horizontal ? box.x : box.y;
    const end = start + (horizontal ? box.w : box.h);
    // 真实行与边缘留白分开处理。留白也覆盖原像素，但不画占位、不计数、不响应点击。
    const rows: Array<{ start: number; end: number; blank?: boolean }> = [];
    if (terminal && terminal.rows && screen) {
      terminalState.push(terminal.revision, terminal.top);
      revisions.push(terminal.rows);
      const bounds = screen.getBoundingClientRect();
      const step = bounds.height / terminal.rows;
      for (let row = 0; row < terminal.rows; row++) {
        rows.push({ start: bounds.top + step * row, end: bounds.top + step * (row + 1), blank: terminal.blank(row) });
      }
    } else if (group === "input") {
      // 让附件和草稿能分别揭开，状态栏、定时消息仍由独立区域保护。
      const tray = panel.querySelector("[data-attachment-tray]");
      if (tray?.childElementCount) {
        const bounds = tray.getBoundingClientRect();
        rows.push({ start, end: bounds.top }, { start: bounds.top, end: bounds.bottom }, { start: bounds.bottom, end });
      }
    } else if (list || horizontal) {
      for (const item of panel.querySelectorAll("[data-cf-project-row-id],[data-cf-tab-id],[data-cf-history-row-id]")) {
        const b = item.getBoundingClientRect();
        if (b.width && b.height) rows.push({ start: horizontal ? b.left : b.top, end: horizontal ? b.right : b.bottom });
      }
    }
    /** 以整个面板宽度盖住折行、路径、副标题及附件。 */
    const append = (from: number, to: number, blank = false) => {
      if (to <= from) return;
      const area = horizontal ? { ...box, x: from, w: to-from } : { ...box, y: from, h: to-from };
      units.push({ id: group + ":" + units.length, group, box: area, blank });
    };
    let cursor = start;
    for (const row of rows.sort((a,b) => a.start - b.start)) {
      const from = Math.max(cursor, row.start), to = Math.min(end, row.end);
      if (to <= from) continue;
      append(cursor, from, true);
      append(from, to, row.blank);
      cursor = to;
    }
    append(cursor, end, rows.length > 0 || !!list);
  }
  return { units, regions, revisions, full, activeInput, terminalState };
}

/** 原始像素坐标向外取整，先覆盖再画占位条，禁止从原文采样。 */
export function renderBase(bitmap: ImageBitmap | HTMLCanvasElement, full: Rect, units: MaskUnit[], privacy: Privacy) {
  if (bitmap instanceof HTMLCanvasElement && !units.some(u => isMasked(u,privacy))) return bitmap;
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const sx = bitmap.width / full.w, sy = bitmap.height / full.h;
  ctx.drawImage(bitmap, 0, 0);
  const dark = document.documentElement.classList.contains("dark");
  for (const { box: b, blank, group } of units.filter(u => isMasked(u, privacy))) {
    const x = Math.floor(b.x * sx) - 1, y = Math.floor(b.y * sy) - 1;
    const w = Math.ceil((b.x + b.w) * sx) + 1 - x, h = Math.ceil((b.y + b.h) * sy) + 1 - y;
    ctx.fillStyle = dark ? (group === "terminal" ? "#101113" : "#171b23") : "#eef1f6";
    ctx.fillRect(x, y, w, h);
    if (group === "detected") continue;
    ctx.fillStyle = dark ? "#373e4a" : "#ccd3de";
    if (!blank && w > 20 && h > 6) {
      ctx.beginPath();
      ctx.roundRect(x + 6, y + Math.max(2, h / 2 - 5 * sy), Math.min(w * .64, 300 * sx), Math.min(h - 4, 10 * sy), 4);
      ctx.fill();
    }
  }
  return canvas;
}
