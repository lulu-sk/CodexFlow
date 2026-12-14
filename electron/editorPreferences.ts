// SPDX-License-Identifier: Apache-2.0

// 主进程、设置页和历史链接共用同一份名单，不依赖 Node 或浏览器环境。
export const BUILTIN_EDITORS = ["vscode", "cursor", "windsurf", "rider", "notepadpp", "notepad", "other"] as const;
export type BuiltinIdeId = typeof BUILTIN_EDITORS[number];

export type IdeOpenSettings = {
  mode?: "auto" | "builtin" | "custom";
  builtinId?: BuiltinIdeId;
  /** 手选位置按程序分别保存，切换默认项时无需重新定位。 */
  paths?: Partial<Record<BuiltinIdeId, string>>;
  customName?: string;
  customCommand?: string;
};

export type IdeOpenPrefs = Required<IdeOpenSettings>;
export type ProjectIdePreference = IdeOpenSettings & { mode: "builtin" | "custom" };

/** 只接受受支持的编辑器标识，兼容旧版大小写。 */
export function normalizeBuiltinIdeId(raw: unknown): BuiltinIdeId | null {
  const id = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return BUILTIN_EDITORS.find(item => item === id) ?? null;
}

/** 手选程序仅接受本机 Windows 可执行文件，路径不能夹带命令参数。 */
export function normalizeEditorPath(raw: unknown): string {
  const file = typeof raw === "string" ? raw.trim() : "";
  return /^[a-z]:[\\/][^<>"|?*:\x00-\x1f]+\.exe$/i.test(file) ? file : "";
}

/** 兼容只保存了标识或命令的旧配置，过滤未知程序和无效路径。 */
export function normalizeIdeOpenPrefs(raw: unknown): IdeOpenPrefs {
  const obj = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const id = normalizeBuiltinIdeId(obj.builtinId ?? obj.ideId);
  const command = typeof obj.customCommand === "string" ? obj.customCommand.trim() : "";
  const name = typeof obj.customName === "string" ? obj.customName.trim() : "";
  const mode = String(obj.mode || "").trim().toLowerCase() || (command ? "custom" : id ? "builtin" : "auto");
  const custom = mode === "custom" && !!command;
  const paths: IdeOpenPrefs["paths"] = {};
  if (obj.paths && typeof obj.paths === "object") {
    for (const key of BUILTIN_EDITORS) {
      const file = normalizeEditorPath((obj.paths as Record<string, unknown>)[key]);
      if (file) paths[key] = file;
    }
  }
  return {
    mode: custom ? "custom" : mode === "builtin" && id ? "builtin" : "auto",
    builtinId: id ?? "cursor",
    paths,
    customCommand: custom ? command : "",
    customName: custom ? name : "",
  };
}

/** 没有项目偏好表示跟随全局，兼容早期直接存储编辑器标识的项目。 */
export function normalizeProjectIdePreference(raw: unknown): ProjectIdePreference | null {
  const prefs = normalizeIdeOpenPrefs(typeof raw === "string" ? { builtinId: raw } : raw);
  const locations = Object.keys(prefs.paths).length ? { paths: prefs.paths } : {};
  if (prefs.mode === "builtin") {
    if (prefs.builtinId === "other" && !prefs.paths.other) return null;
    return { mode: "builtin", builtinId: prefs.builtinId, ...locations };
  }
  if (prefs.mode === "custom")
    return { mode: "custom", customName: prefs.customName || undefined, customCommand: prefs.customCommand, ...locations };
  return null;
}
