// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { app } from "electron";
import { expect, it, vi } from "vitest";
import { createEditorResolver, editorArgs, editorCandidates, firstEditorPath, registeredEditorPaths, selectEditor } from "./editorLauncher";
import { normalizeEditorPath, normalizeIdeOpenPrefs, normalizeProjectIdePreference } from "./editorPreferences";
import { getProjectPreferredIde, setProjectPreferredIde, findProjectPreferredIdeForTargetPath } from "./stores/projectIdeStore";
import { getSettings, updateSettings } from "./settings";

vi.mock("./wsl.js", () => ({ listDistrosAsync: async () => [] }));

it("保留旧偏好，只允许已知标识和不带参数的本机程序路径", () => {
  expect(normalizeProjectIdePreference("VSCode")).toEqual({ mode: "builtin", builtinId: "vscode" });
  expect(normalizeProjectIdePreference({ ideId: "rider" })?.builtinId).toBe("rider");
  expect(normalizeIdeOpenPrefs({ customCommand: "my-editor {path}" }).mode).toBe("custom");
  expect(normalizeProjectIdePreference({ mode: "auto", builtinId: "cursor" })).toBeNull();
  expect(normalizeProjectIdePreference({ mode: "builtin", builtinId: "unknown" })).toBeNull();
  expect(normalizeProjectIdePreference({ mode: "builtin", builtinId: "other" })).toBeNull();
  for (const file of ["demo.exe", "\\\\server\\apps\\demo.exe", "X:\\demo.cmd", 'X:\\demo.exe" /c extra.exe', "X:\\demo.exe --flag"])
    expect(normalizeEditorPath(file)).toBe("");
});

it("项目覆盖全局，临时打开复用已存路径，清除绑定与重读不破坏全局默认", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "editor-prefs-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    const global = { mode: "builtin", builtinId: "notepadpp", paths: { notepadpp: "X:\\Apps & Tools\\notepad++.exe" } } as const;
    const project = { mode: "builtin", builtinId: "notepad" } as const;
    updateSettings({ ideOpen: global });
    setProjectPreferredIde(dir, project);
    expect(getSettings().ideOpen).toMatchObject(global);
    expect(getProjectPreferredIde(dir)).toEqual(project);
    expect(findProjectPreferredIdeForTargetPath(path.join(dir, "demo.txt"))).toEqual(project);
    expect(selectEditor(null, project, global)).toEqual(project);
    expect(selectEditor("notepadpp", project, global)).toEqual(global);
    expect(selectEditor("cursor", project, global)).toEqual({ mode: "builtin", builtinId: "cursor" });
    setProjectPreferredIde(dir, null);
    expect(selectEditor(null, getProjectPreferredIde(dir), global)).toEqual(global);
    updateSettings({ ideOpen: project });
    expect(getSettings().ideOpen?.paths?.notepad).toBeUndefined();
    expect(selectEditor("notepadpp", null, getSettings().ideOpen)).toEqual(global);
  } finally {
    getPath.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("空格和特殊字符保持为单一参数，记事本只接收文件路径", () => {
  const file = "示例 & 100%/文件 #1.txt";
  expect(editorArgs("notepadpp", file, 12, 4)).toEqual(["-n12", "-c4", file]);
  expect(editorArgs("notepad", file, 12, 4)).toEqual([file]);
  expect(editorArgs("other", file, 12, 4)).toEqual([file]);
  expect(editorArgs("vscode", file, 12, 4)).toEqual(["--reuse-window", "--goto", file + ":12:4"]);
  expect(editorArgs("rider", file, 12, 4)).toEqual(["--line", "12", file]);
});

it("兼容安装目录、命令目录和注册表改址，不把无关文件或命令行当作程序", () => {
  const env = { ProgramFiles: "X:\\Apps", PATH: '"Y:\\Portable\\bin";.;;\\\\remote\\bin' };
  expect(editorCandidates("vscode", env)).toContain("Y:\\Portable\\Code.exe");
  expect(editorCandidates("notepadpp", env)).toEqual(["X:\\Apps\\Notepad++\\notepad++.exe", "Y:\\Portable\\bin\\notepad++.exe"]);
  const output = '    (默认)    REG_SZ    "Y:\\工具\\notepad++.exe"\r\n    (Default)    REG_SZ    Y:\\Other.exe\r\n    (Default)    REG_SZ    X:\\notepad++.exe /c';
  expect(registeredEditorPaths("notepadpp", output)).toEqual(["Y:\\工具\\notepad++.exe"]);
});

it("按需查询，合并并发并复用结果，程序搬走即重查，手动刷新绕过未命中缓存", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "editor-lookup-"));
  try {
    const old = path.join(dir, "first.exe");
    const next = path.join(dir, "second.exe");
    const discover = vi.fn(() => firstEditorPath([old, next]));
    const resolve = createEditorResolver(discover);
    expect(discover).not.toHaveBeenCalled();
    expect(await resolve("cursor")).toBe("");
    writeFileSync(old, "");
    expect(await resolve("cursor")).toBe("");
    expect(await Promise.all([resolve("cursor", true), resolve("cursor", true)])).toEqual([old, old]);
    expect(await resolve("cursor")).toBe(old);
    expect(discover).toHaveBeenCalledTimes(2);
    renameSync(old, next);
    expect(await resolve("cursor")).toBe(next);
    expect(discover).toHaveBeenCalledTimes(3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
