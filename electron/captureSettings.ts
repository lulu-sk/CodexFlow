export const groups = ["projects", "tabs", "terminal", "history", "input"] as const;
export const historyLimits = [0, 1, 3, 8, 20] as const;
export type Group = typeof groups[number];
export type CaptureSettings = {
  /** 所有快捷键默认留空，用户设置后才注册。 */
  shortcuts: { insert: string | null; feedback: string | null; pin: string | null };
  /** 两个场景各自默认遮挡哪些区域。 */
  mask: { feedback: Group[]; input: Group[] };
  /** ui：按界面尺寸保存（高分屏缩到 1x）；native：保留原始像素。 */
  resolution: "ui" | "native";
  doubleClick: "both" | "insert" | "copy";
  saveFolder: string;
  datedName: boolean;
  /** 只保存在本窗口内存中，0 表示禁用。 */
  historyLimit: typeof historyLimits[number];
};


export const DEFAULT_CAPTURE: CaptureSettings = {
  shortcuts: { insert: null, feedback: null, pin: null },
  mask: { feedback: ["projects", "tabs", "terminal", "history", "input"], input: [] },
  resolution: "native",
  doubleClick: "both",
  saveFolder: "",
  datedName: true,
  historyLimit: 8,
};


/** 从旧配置补齐缺项，无效遮挡配置回到安全默认值。 */
export function normalizeCapture(raw?: Partial<CaptureSettings>): CaptureSettings {
  const mask = { ...DEFAULT_CAPTURE.mask };
  for (const mode of ["input", "feedback"] as const) {
    const list = raw?.mask?.[mode];
    if (Array.isArray(list) && list.every(id => groups.includes(id)))
      mask[mode] = groups.filter(id => list.includes(id));
  }
  const shortcuts = { ...DEFAULT_CAPTURE.shortcuts };
  for (const action of ["insert", "feedback", "pin"] as const) {
    const key = raw?.shortcuts?.[action];
    if (key === null) shortcuts[action] = null;
    if (typeof key === "string" && /^(?:(?:Ctrl|Alt|Shift)\+)+(?:[A-Z0-9]|F\d{1,2})$|^F(?:[1-9]|1[0-2])$/.test(key))
      shortcuts[action] = key;
  }
  const saveFolder=typeof raw?.saveFolder==="string" && !/[\x00-\x1f]/.test(raw.saveFolder) ? raw.saveFolder : "";
  return {
    shortcuts, mask, saveFolder,
    resolution: raw?.resolution === "ui" ? "ui" : "native",
    doubleClick: raw?.doubleClick === "insert" || raw?.doubleClick === "copy" ? raw.doubleClick : DEFAULT_CAPTURE.doubleClick,
    datedName: raw?.datedName !== false,
    historyLimit: historyLimits.find(n => n === raw?.historyLimit) ?? DEFAULT_CAPTURE.historyLimit,
  };
}

/** 用本地时间生成易读、可按名称排序的文件名。 */
export function captureName(dated:boolean, now=new Date()) {
  if (!dated) return "Capture.png";
  const [month,day,hour,minute,second]=[now.getMonth()+1,now.getDate(),now.getHours(),now.getMinutes(),now.getSeconds()].map(n=>String(n).padStart(2,"0"));
  return `CodexFlow_${now.getFullYear()}-${month}-${day}_${hour}-${minute}-${second}.png`;
}
