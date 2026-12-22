import type { Config, ToolbarMode } from "./region";

export type RecordingPreferences = Pick<Config, "cursor" | "clicks" | "keys" | "editable" | "stems"> & {
  fps: number; output: "share" | "hdr"; delay: number; system: boolean; microphone: boolean;
  folder: string; toolbar: ToolbarMode;
};
export const defaultRecording: RecordingPreferences = {
  fps: 60, output: "share", delay: 0, system: false, microphone: false, cursor: true,
  clicks: false, keys: false, editable: true, stems: true, folder: "", toolbar: "auto",
};

/** 只接受面板能显示的值，旧版目录和浮条仅在尚未迁移时读取。 */
export function recordingPreferences(raw?: Partial<RecordingPreferences>, legacy?: (name: string) => string): RecordingPreferences {
  const folder = raw ? raw.folder : legacy?.("recording-folder.txt");
  const toolbar = raw ? raw.toolbar : legacy?.("recording-toolbar.txt");
  return {
    fps: raw?.fps && [15, 30, 60, 120].includes(raw.fps) ? raw.fps : 60,
    delay: raw?.delay === 3 || raw?.delay === 5 ? raw.delay : 0,
    output: raw?.output === "hdr" ? "hdr" : "share",
    system: raw?.system === true, microphone: raw?.microphone === true,
    cursor: raw?.cursor !== false, clicks: raw?.clicks === true, keys: raw?.keys === true,
    editable: raw?.editable !== false, stems: raw?.stems !== false,
    folder: typeof folder === "string" && /^[a-z]:[\\/]/i.test(folder) && !/[\x00-\x1f]/.test(folder) ? folder : "",
    toolbar: toolbar === "show" || toolbar === "hide" ? toolbar : "auto",
  };
}

/** 只保存用户在准备阶段改动的偏好，忽略临时麦克风、应用和设备标识。 */
export function panelPreferences(patch: Partial<Config> & { delay?: number }) {
  const next: Partial<RecordingPreferences> = {};
  for (const key of ["cursor", "clicks", "keys", "editable", "stems"] as const)
    if (typeof patch[key] === "boolean") next[key] = patch[key];
  if (patch.fps !== undefined) next.fps = patch.fps;
  if (patch.output !== undefined) next.output = patch.output;
  if (patch.delay !== undefined) next.delay = patch.delay;
  if (patch.gains && patch.gains[1] < 0) next.system = patch.gains[0] >= 0;
  return next;
}

/** 输出偏好独立于本次屏幕能力，普通屏幕只改变本次输出。 */
export function preserveHdr(output: Config["output"], white: number) {
  return output === "hdr" && white > 0;
}
