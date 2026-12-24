import { defaultRecording, recordingPreferences, type RecordingPreferences } from "./recording/preferences";

export const groups = ["projects", "tabs", "terminal", "history", "input"] as const;
// 穿透选区后焦点会转到下层窗口，两处按键入口使用同一套操作。
export const scrollShortcuts = {
  Escape: "cancel", "Ctrl+W": "cancel", L: "reselect", E: "edit",
  "Ctrl+C": "copy", "Shift+C": "copyText", "Ctrl+S": "save", "Ctrl+T": "pin",
  A: "auto", J: "trimStart", K: "trimEnd",
} as const;
export type ScrollShortcut = typeof scrollShortcuts[keyof typeof scrollShortcuts];
export const MAX_HISTORY = 99999;
export const historyKinds = ["screens", "areas", "pins", "openPins"] as const;
export type HistoryKind = typeof historyKinds[number];
export const hdrOptions = {
  hdrMode: ["auto", "always", "sdr"],
  hdrFormat: ["jpg", "jxl", "avif"],
  hdrTone: ["auto", "standard", "cinema"],
} as const;
export type HdrSettings = { [K in keyof typeof hdrOptions]: typeof hdrOptions[K][number] };
export type Group = typeof groups[number];
export type CaptureSettings = HdrSettings & {
  shortcuts: { insert: string | null; feedback: string | null; pin: string | null; restore?: string | null; record?: string | null; pause?: string | null; stop?: string | null };
  recording?: RecordingPreferences;
  /** 两个场景各自默认遮挡哪些区域。 */
  mask: { feedback: Group[]; input: Group[] };
  /** ui：按界面尺寸保存（高分屏缩到 1x）；native：保留原始像素。 */
  resolution: "ui" | "native";
  doubleClick: "both" | "insert" | "copy";
  saveFolder: string;
  datedName: boolean;
  /** 截图、选区和每组已关闭的贴图独立计数，0 表示禁用。 */
  historyLimit: number;
  areaLimit: number;
  pinLimit: number;
  historyFolder: string;
  historyMaxMB: number;
  restoreOpenPins: boolean;
  pinOrder: "closed" | "created";
};


export type CapturePatch = Partial<Omit<CaptureSettings, "shortcuts" | "recording">> & { shortcuts?: Partial<CaptureSettings["shortcuts"]>; recording?: Partial<RecordingPreferences> };

/** 只合并本窗口编辑的字段，保留其他窗口刚保存的按键和录屏偏好。 */
export function mergeCapture<T extends CapturePatch>(current: T, patch: CapturePatch) {
  return { ...current, ...patch, shortcuts: { ...current.shortcuts, ...patch.shortcuts }, recording: { ...current.recording, ...patch.recording } };
}

export const DEFAULT_CAPTURE: CaptureSettings = {
  hdrMode: "auto", hdrFormat: "jpg", hdrTone: "auto",
  shortcuts: { insert: null, feedback: null, pin: null, restore: null, record: null, pause: "Ctrl+Alt+F9", stop: "Ctrl+Alt+F10" },
  recording: defaultRecording,
  mask: { feedback: ["projects", "tabs", "terminal", "history", "input"], input: [] },
  resolution: "native",
  doubleClick: "both",
  saveFolder: "",
  datedName: true,
  historyLimit: 100,
  areaLimit: 100,
  pinLimit: 100,
  historyFolder: "",
  historyMaxMB: 1024,
  restoreOpenPins: true,
  pinOrder: "closed",
};

/** 只接受设置页允许的整数，避免负数或小数意外删除记录。 */
function limit(value: unknown, fallback = 100, min = 0) {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= MAX_HISTORY ? value : fallback;
}

/** 应用和系统已占用的组合，录制时直接拒绝并说明原因。 */
const RESERVED = new Set([
  "Ctrl+Shift+T", "Ctrl+Shift+P", "Ctrl+Shift+W", "Ctrl+Enter",
  "Ctrl+Shift+C", "Ctrl+Shift+V", "Alt+F4", "F5", "F11", "F12",
]);


/** 校验录到的组合：需要修饰键（F1–F12 可单独用），不能占用保留键。 */
export function shortcutProblem(combo: string) {
  const parts = combo.split("+");
  const key = parts[parts.length - 1];
  if (parts.length === 1 && !/^F([1-9]|1[0-2])$/.test(key)) return "modifier";
  if (parts.includes("Win") || !/^(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(key)) return "letter";
  if (parts.length === 2 && parts[0] === "Ctrl" && key.length === 1) return "conflict";
  if (parts.length === 2 && parts[0] === "Shift" && key.length === 1) return "shift";
  if (RESERVED.has(combo)) return "reserved";
  if (!/^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/.test(combo)) return "letter";
  return null;
}

/** 从旧配置补齐缺项，无效遮挡配置回到安全默认值。 */
export function normalizeCapture(raw?: Partial<CaptureSettings>): CaptureSettings {
  const mask = { ...DEFAULT_CAPTURE.mask };
  for (const mode of ["input", "feedback"] as const) {
    const list = raw?.mask?.[mode];
    if (Array.isArray(list) && list.every(id => groups.includes(id)))
      mask[mode] = groups.filter(id => list.includes(id));
  }
  const shortcuts = { ...DEFAULT_CAPTURE.shortcuts };
  const used = new Set<string>();
  for (const action of ["insert", "feedback", "pin", "restore", "record", "pause", "stop"] as const) {
    const key = raw?.shortcuts?.[action];
    if (key === null) shortcuts[action] = null;
    const special = (action === "pin" && key === "Ctrl+2") || (action === "restore" && key === "Ctrl+3");
    if (typeof key === "string" && (special || !shortcutProblem(key))) shortcuts[action] = key;
    // 旧截图键优先，避免升级后录屏默认键抢占原快捷键。
    const value = shortcuts[action];
    if (value && used.has(value)) shortcuts[action] = null;
    else if (value) used.add(value);
  }
  // 浮条隐藏时要靠停止键结束录制，不能为空。其他快捷键只有六个，候选中总有空闲的。
  shortcuts.stop ??= [10, 11, 12, 8, 7, 6, 5].map(n => "Ctrl+Alt+F" + n).find(key => !used.has(key));
  /** 目录来自配置文件或目录选择器，主进程使用前再检查绝对路径。 */
  const folder = (v: unknown) => typeof v === "string" && !/[\x00-\x1f]/.test(v) ? v : "";
  return {
    shortcuts, recording: recordingPreferences(raw?.recording), mask, saveFolder: folder(raw?.saveFolder), historyFolder: folder(raw?.historyFolder),
    hdrMode: raw?.hdrMode === "always" || raw?.hdrMode === "sdr" ? raw.hdrMode : "auto",
    hdrFormat: raw?.hdrFormat === "avif" || raw?.hdrFormat === "jxl" ? raw.hdrFormat : "jpg",
    hdrTone: raw?.hdrTone === "standard" || raw?.hdrTone === "cinema" ? raw.hdrTone : "auto",
    resolution: raw?.resolution === "ui" ? "ui" : "native",
    doubleClick: raw?.doubleClick === "insert" || raw?.doubleClick === "copy" ? raw.doubleClick : DEFAULT_CAPTURE.doubleClick,
    datedName: raw?.datedName !== false,
    // 旧版默认是每窗口 8 张，升级时仅替换旧默认值，保留已关闭和其他限额。
    historyLimit: raw?.historyLimit === 8 && raw.areaLimit === undefined ? DEFAULT_CAPTURE.historyLimit : limit(raw?.historyLimit),
    areaLimit: limit(raw?.areaLimit),
    pinLimit: limit(raw?.pinLimit),
    historyMaxMB: limit(raw?.historyMaxMB, DEFAULT_CAPTURE.historyMaxMB, 1),
    restoreOpenPins: raw?.restoreOpenPins !== false,
    pinOrder: raw?.pinOrder === "created" ? "created" : "closed",
  };
}

/** 用本地时间生成易读、可按名称排序的文件名。 */
export function captureName(dated:boolean, now=new Date()) {
  if (!dated) return "Capture.png";
  const [month,day,hour,minute,second]=[now.getMonth()+1,now.getDate(),now.getHours(),now.getMinutes(),now.getSeconds()].map(n=>String(n).padStart(2,"0"));
  return `CodexFlow_${now.getFullYear()}-${month}-${day}_${hour}-${minute}-${second}.png`;
}
