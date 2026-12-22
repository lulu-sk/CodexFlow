import type { Box } from "../desktop";
export type Mark = {
  kind: "mask" | "rect" | "text" | "num" | "pen" | "arrow";
  x: number;
  y: number;
  u: number;
  v: number;
  label?: string;
};
export type Source = { name: string; id?: string; mic?: boolean; pid?: number; birth?: string };
/** 单个字符是鼠标提示，单独按下的字符键以加号开头，例如 +L。 */
export type Cue = { time: number; x: number; y: number; label: string };
export type ToolbarMode = "auto" | "show" | "hide";
export type RecordingStatus = { seconds: number; paused: boolean; lost: boolean; pauseKey?: string | null; keys: string[] };
export type Config = {
  box: Box;
  fps: number;
  output?: "share" | "hdr";
  cursor: boolean;
  showControls?: boolean;
  clicks: boolean;
  keys: boolean;
  /** 仅对本次录制有效，可能录到密码，只允许与可删除的提示同用。 */
  allKeys?: boolean;
  editable: boolean;
  gains: number[];
  stems: boolean;
  pid: number;
  birth: string;
  device: string;
  mic: string;
  marks: Mark[];
};
export type RecordingScreen = Box & { source?: Box };

/** 远程双屏只允许平移已有屏幕，物理范围始终取主进程的枚举结果。 */
export function recordingScreens(displays: Box[], joined?: RecordingScreen[]): RecordingScreen[] {
  if (joined === undefined) return displays;
  if (!Array.isArray(joined) || joined.length !== 2 || displays.length !== 2) throw Error("bounds");
  const screens = joined.map(m => {
    const source = displays.find(d => d.x === m?.source?.x && d.y === m?.source?.y);
    if (!source || ![m.x, m.y].every(Number.isSafeInteger)) throw Error("bounds");
    return { x: m.x, y: m.y, w: source.w, h: source.h, source };
  });
  const [a, b] = screens;
  const horizontal = (a.x + a.w === b.x || b.x + b.w === a.x) && a.y < b.y + b.h && b.y < a.y + a.h;
  const vertical = (a.y + a.h === b.y || b.y + b.h === a.y) && a.x < b.x + b.w && b.x < a.x + a.w;
  if (a.source === b.source || !(horizontal || vertical) || Math.min(a.x, b.x) !== Math.min(a.source.x, b.source.x) ||
      Math.min(a.y, b.y) !== Math.min(a.source.y, b.source.y)) throw Error("bounds");
  return screens;
}

/** 取屏幕的外接矩形，保留负坐标和错位屏之间的空白。 */
export function extent(screens: Box[]): Box {
  const x = Math.min(...screens.map(d => d.x)), y = Math.min(...screens.map(d => d.y));
  return { x, y, w: Math.max(...screens.map(d => d.x + d.w)) - x, h: Math.max(...screens.map(d => d.y + d.h)) - y };
}

/** 允许选区包含错位屏之间的空白，但不能超出桌面外接矩形。 */
function contains(bounds: Box, b: Box) {
  return b.x >= bounds.x && b.y >= bounds.y && b.x + b.w <= bounds.x + bounds.w && b.y + b.h <= bounds.y + bounds.h;
}

/** 按屏求交，分别给出物理采集位置和在成片内的偏移。 */
export function region(b: Box, displays: RecordingScreen[]) {
  if (!b || ![b.x, b.y, b.w, b.h].every(Number.isSafeInteger) || b.w < 64 || b.h < 64) throw Error("bounds");
  if (!contains(extent(displays), b)) throw Error("bounds");
  const touched: RecordingScreen[] = [];
  const parts = displays.flatMap(d => {
    const x = Math.max(b.x, d.x), y = Math.max(b.y, d.y);
    const w = Math.min(b.x + b.w, d.x + d.w) - x, h = Math.min(b.y + b.h, d.y + d.h) - y;
    if (w <= 0 || h <= 0) return [];
    touched.push(d);
    const source = d.source ?? d;
    return [{ x: source.x + x - d.x, y: source.y + y - d.y, w, h, left: x - b.x, top: y - b.y }];
  }).sort((a, b) => b.w * b.h - a.w * a.h);
  if (!parts.length) throw Error("bounds");
  const screens = contains(extent(touched), b) ? touched : displays;
  return { box: { x: b.x, y: b.y, w: b.w, h: b.h }, parts, screens };
}
/** 限制合成指令数量、坐标和文字，遮挡不允许透明。 */
export function validMarks(m: Mark[], b: Box) {
  return (
    Array.isArray(m) &&
    m.length <= 4096 &&
    m.every(
      (a) =>
        a &&
        ["mask", "rect", "text", "num", "pen", "arrow"].includes(a.kind) &&
        [a.x, a.u].every((x) => Number.isFinite(x) && x >= 0 && x <= b.w) &&
        [a.y, a.v].every((y) => Number.isFinite(y) && y >= 0 && y <= b.h) &&
        (!["text", "num"].includes(a.kind) || (typeof a.label === "string" && a.label.length <= 120)),
    )
  );
}
/** 只允许本次枚举的来源，进程声失败不能扩大为整机。 */
export function validConfig(c: Config, devices: Source[]) {
  return (
    (c.output === undefined || c.output === "share" || c.output === "hdr") &&
    [15, 30, 60, 120].includes(c.fps) &&
    [c.cursor, c.clicks, c.keys, c.editable, c.stems].every((x) => typeof x === "boolean") &&
    (c.allKeys === undefined || c.allKeys === false || (c.allKeys === true && c.editable)) &&
    (c.showControls === undefined || typeof c.showControls === "boolean") &&
    Array.isArray(c.gains) &&
    c.gains.length === 3 &&
    c.gains.every((g) => Number.isInteger(g) && g >= -1 && g <= 200) &&
    (c.gains[1] >= 0 ? devices.some((d) => d.pid && d.pid === c.pid && d.birth === c.birth) : c.pid === 0) &&
    [c.device, c.mic].every((id, i) => id === "" || devices.some((d) => d.id === id && d.mic === !!i)) &&
    validMarks(c.marks, c.box)
  );
}
