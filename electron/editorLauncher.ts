// SPDX-License-Identifier: Apache-2.0

import { stat } from "node:fs/promises";
import { win32 } from "node:path";
import { normalizeEditorPath, normalizeProjectIdePreference, type BuiltinIdeId, type IdeOpenSettings, type ProjectIdePreference } from "./editorPreferences";

const installs = {
  vscode: [["Microsoft VS Code", "Code.exe"], ["Microsoft VS Code Insiders", "Code - Insiders.exe"]],
  cursor: [["Cursor", "Cursor.exe"]],
  windsurf: [["Windsurf", "Windsurf.exe"]],
  notepadpp: [["Notepad++", "notepad++.exe"]],
} as const;

type DiscoverableEditor = keyof typeof installs;

/** 只检查明确的文件名，兼容 PATH 指向安装目录、bin 目录和便携版。 */
export function editorCandidates(id: DiscoverableEditor, env: NodeJS.ProcessEnv): string[] {
  const local = env.LOCALAPPDATA;
  const roots = [local && win32.join(local, "Programs"), env.ProgramFiles, env["ProgramFiles(x86)"]];
  const dirs = (env.Path || env.PATH || "").split(";").map(dir => dir.trim().replace(/^"|"$/g, ""));
  const result = new Set<string>();
  for (const [folder, file] of installs[id]) {
    for (const root of roots) if (root) result.add(win32.join(root, folder, file));
    if (local) result.add(win32.join(local, "Microsoft", "WinGet", "Links", file));
    if (env.USERPROFILE) result.add(win32.join(env.USERPROFILE, "scoop", "apps", id === "notepadpp" ? "notepadplusplus" : id, "current", file));
    for (const dir of dirs) {
      if (!/^[a-z]:[\\/]/i.test(dir)) continue;
      result.add(win32.join(dir, file));
      if (id !== "notepadpp" && /[\\/]bin[\\/]?$/i.test(dir))
        result.add(win32.join(dir, "..", file));
      if (/[\\/]resources[\\/]app[\\/]bin[\\/]?$/i.test(dir))
        result.add(win32.join(dir, "../../..", file));
    }
  }
  return [...result].filter(normalizeEditorPath);
}

/** 注册表只采纳当前编辑器对应的本机程序，不执行注册表里的命令行。 */
export function registeredEditorPaths(id: DiscoverableEditor, output: string): string[] {
  const paths: string[] = [];
  for (const match of output.matchAll(/\bREG_(?:EXPAND_)?SZ\s+([^\r\n]+)/gi)) {
    const file = normalizeEditorPath(match[1].trim().replace(/^"|"$/g, "").replace(/%([^%]+)%/g, (token, key) => process.env[key] || token));
    if (file && installs[id].some(([, name]) => name.toLowerCase() === win32.basename(file).toLowerCase()))
      paths.push(file);
  }
  return paths;
}

/** 异步检查程序，避免等待磁盘时阻塞主进程。 */
export async function isFile(file: string): Promise<boolean> {
  return stat(file).then(info => info.isFile(), () => false);
}

/** 按优先级挑选可用程序，常用安装目录命中时不再检查 PATH。 */
export async function firstEditorPath(paths: string[]): Promise<string> {
  for (let index = 0; index < paths.length; index += 12) {
    const batch = paths.slice(index, index + 12);
    const found = (await Promise.all(batch.map(isFile))).indexOf(true);
    if (found >= 0) return batch[found];
  }
  return "";
}

/** 合并同一编辑器的并发探测。缓存只保留一分钟，已移动的程序立即重查。 */
export function createEditorResolver(discover: (id: BuiltinIdeId, refresh: boolean) => Promise<string>) {
  const cache = new Map<BuiltinIdeId, { until: number; file: string }>();
  const pending = new Map<BuiltinIdeId, Promise<string>>();
  return async (id: BuiltinIdeId, refresh = false): Promise<string> => {
    const hit = cache.get(id);
    if (!refresh && hit && hit.until > Date.now()) {
      if (!hit.file || await isFile(hit.file)) return hit.file;
      refresh = true;
    }
    const current = pending.get(id);
    if (current) return current;
    const promise = discover(id, refresh).then(file => {
      cache.set(id, { file, until: Date.now() + 60_000 });
      return file;
    }).finally(() => pending.delete(id));
    pending.set(id, promise);
    return promise;
  };
}

/** 临时打开只复用同一编辑器已保存的路径，不接收临时命令或程序路径。 */
export function selectEditor(once: BuiltinIdeId | null, project: ProjectIdePreference | null, global?: IdeOpenSettings): ProjectIdePreference | null {
  if (!once) return project ?? normalizeProjectIdePreference(global);
  const file = project?.paths?.[once] || global?.paths?.[once];
  return { mode: "builtin", builtinId: once, ...(file ? { paths: { [once]: file } } : {}) };
}

/** 文件路径始终单独传参，记事本等不支持行号的程序只接收文件名。 */
export function editorArgs(id: BuiltinIdeId, target: string, line: number, column: number): string[] {
  switch (id) {
    case "notepad":
    case "other": return [target];
    case "notepadpp": return ["-n" + line, "-c" + column, target];
    case "rider": return ["--line", String(line), target];
    default: return ["--reuse-window", "--goto", target + ":" + line + ":" + column];
  }
}
