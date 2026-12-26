// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execGitAsync } from "../git/exec";
import { resolveHistoryRelativePaths } from "./relative-paths";
import { isHistoryDrivePath, isHistoryLookupPath, isHistoryRelativePath } from "./contracts";

let root = "";
let project = "";

/** 在临时目录下创建空文件，返回其真实路径。 */
async function touch(...parts: string[]): Promise<string> {
  const file = path.join(...parts);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "");
  return await fs.realpath(file);
}

/** 只取结果中的路径，便于整体比对。 */
const paths = (targets: ({ path: string } | null | undefined)[]) => targets.map((target) => target?.path ?? null);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "history-relative-paths-"));
  project = path.join(root, "project");
  await fs.mkdir(project);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

describe("历史相对引用查找", () => {
  it("自动查找拒绝网络、设备、父目录、数据流和会被系统截短的路径", () => {
    expect(isHistoryLookupPath("C:\\workspace\\输出 1\\")).toBe(true);
    for (const input of ["\\\\server\\share\\x", "//server/share", "C:folder", "C:/../a", "C:/bad./a", "C:/nul.txt", "C:/aux", "C:/x:y", "C:/a*", "file:///C:/src", "../file", null])
      expect(isHistoryLookupPath(input)).toBe(false);
  });

  it("明确引用的文件名可带标点，盘符仍只查原址，自动识别不放宽", async () => {
    const name = "报告（终版），a,b&team's.pdf";
    const file = await touch(project, name);
    expect(isHistoryRelativePath(name)).toBe(false);
    expect(isHistoryDrivePath("X:/reports/" + name)).toBe(false);
    expect(isHistoryLookupPath(name)).toBe(true);
    expect(isHistoryLookupPath("X:/reports/" + name)).toBe(true);
    for (const prefix of ["//host/share/", "../", "X:/nul/", "X:/a:data/", "https://example.org/"])
      expect(isHistoryLookupPath(prefix + name)).toBe(false);
    const result = await resolveHistoryRelativePaths(project, [{ path: name, hints: [] }]);
    expect(paths(result)).toEqual([file]);
    if (process.platform === "win32") {
      const findRecorded = vi.fn(async () => []);
      const exact = await resolveHistoryRelativePaths(root, [{ path: file, hints: [] }], { findRecorded });
      expect(paths(exact)).toEqual([file]);
      expect(findRecorded).not.toHaveBeenCalled();
    }
  });

  it("盘符目标只查原址，明确的目录有重名或已失效时不能改开别处的文件", async () => {
    const dir = "C:\\workspace\\产物 1";
    const apk = dir + "\\demo.apk";
    const other = "C:\\workspace\\other";
    const disk = new Map([[dir, true], [apk, false], [other + "\\demo.apk", false], [dir + "\\link", true]]);
    const stat = fs.stat.bind(fs);
    const realpath = fs.realpath.bind(fs);
    vi.spyOn(fs, "stat").mockImplementation(async (file) => disk.has(String(file))
      ? { isFile: () => !disk.get(String(file)), isDirectory: () => !!disk.get(String(file)) } as Awaited<ReturnType<typeof fs.stat>>
      : stat(file));
    vi.spyOn(fs, "realpath").mockImplementation(async (file) => disk.has(String(file))
      ? String(file) === dir + "\\link" ? other : String(file) : realpath(file));
    const findRecorded = vi.fn(async (items: string[]) => items.map(() => []));
    const result = await resolveHistoryRelativePaths(project, [
      { path: dir + "\\", hints: [] },
      { path: apk, hints: [] },
      { path: dir + "\\missing.md", hints: [] },
      { path: dir + "\\link", hints: [] },
      { path: "demo.apk", hints: [dir + "\\"] },
      { path: "demo.apk", hints: [dir + "\\", other + "\\"] },
    ], { findRecorded });
    expect(result.map((target) => target === undefined ? "待查" : target?.path ?? null)).toEqual([dir, apk, null, null, apk, null]);
    expect(findRecorded).toHaveBeenCalledWith(["demo.apk", "demo.apk"]);
    await touch(project, "demo.apk");
    expect(await resolveHistoryRelativePaths(project, [{ path: "demo.apk", hints: [dir + "\\"] }])).toEqual([null]);
    expect(await resolveHistoryRelativePaths(project, [{ path: "demo.apk", hints: [dir + "\\gone\\"] }])).toEqual([null]);
  });

  it("会话目录、正文目录和子目录组合只在唯一存在时返回", async () => {
    const readme = await touch(project, "README.md");
    const video = await touch(project, "Client", "Out", "Demo", "验收 视频.mp4");
    const build = await touch(project, "Client", "Out", "Tools", "Build.cs");
    const hints = ["Client/Out/", "Tools/"];
    const result = await resolveHistoryRelativePaths(project, [
      { path: "README.md", hints: [] },
      { path: "Demo/验收 视频.mp4", hints },
      { path: "Build.cs", hints },
      { path: "Tools/", hints },
      { path: "Demo/missing.mp4", hints },
      { path: "README.md/", hints: [] },
    ]);
    expect(paths(result)).toEqual([readme, video, build, path.dirname(build), null, null]);
    expect(result[3]?.directory).toBe(true);
  });

  it("工具记录与会话目录指向不同文件时放弃，同一文件的不同写法不算歧义", async () => {
    const local = await touch(project, "src", "styles.css");
    const other = await touch(root, "other", "src", "styles.css");
    const moved = await touch(root, "other", "src", "moved.css");
    const recorded = [
      [other, path.join(root, "stale", "src", "styles.css")],
      [local.toUpperCase()],
      [moved, path.join(root, "stale", "moved.css")],
    ];
    const result = await resolveHistoryRelativePaths(project, ["src/styles.css", "styles.css", "moved.css"].map((item) => ({ path: item, hints: [] })), {
      findRecorded: async (items) => items.map((_item, index) => recorded[index]),
    });
    expect(paths(result)).toEqual([null, process.platform === "win32" ? local : null, moved]);
  });

  it("WSL 中仅合并同一路径的两种 UNC 写法，大小写不同的目录仍有歧义", async () => {
    const recorded = "\\\\wsl.localhost\\TestDistro\\home\\Repo\\src\\Demo.ts";
    const alias = "\\\\wsl$\\testdistro\\home\\Repo\\src\\Demo.ts";
    const different = "\\\\wsl.localhost\\TestDistro\\home\\repo\\src\\Demo.ts";
    const remote = new Set([recorded, alias, different]);
    const stat = fs.stat.bind(fs);
    const realpath = fs.realpath.bind(fs);
    vi.spyOn(fs, "stat").mockImplementation(async (target) => remote.has(String(target))
      ? { isFile: () => true, isDirectory: () => false } as Awaited<ReturnType<typeof fs.stat>> : stat(target));
    vi.spyOn(fs, "realpath").mockImplementation(async (target) => remote.has(String(target)) ? String(target) : realpath(target));
    const result = await resolveHistoryRelativePaths(project, [{ path: "Demo.ts", hints: [] }, { path: "src/Demo.ts", hints: [] }], {
      findRecorded: async () => [[recorded, alias], [recorded, different]],
    });
    expect(paths(result)).toEqual([alias, null]);
  });

  it("其他来源都没有时，在仓库里按路径后缀找唯一的已跟踪文件", async () => {
    const init = await execGitAsync({ cwd: project, argv: ["init", "--template=", "-q"], timeoutMs: 20_000 });
    expect(init.ok, init.stderr).toBe(true);
    const app = await touch(project, "web", "src", "App.tsx");
    await touch(project, "a", "index.ts");
    await touch(project, "b", "index.ts");
    await touch(project, "notes", "untracked.md");
    const add = await execGitAsync({ cwd: project, argv: ["add", "web", "a", "b"], timeoutMs: 20_000 });
    expect(add.ok, add.stderr).toBe(true);
    const items = ["App.tsx", "src/app.tsx", "index.ts", "untracked.md", "web"].map((item) => ({ path: item, hints: [] }));
    const local = await resolveHistoryRelativePaths(project, items);
    expect(local).toEqual([undefined, undefined, undefined, undefined, { path: path.dirname(path.dirname(app)), directory: true }]);
    const tracked = await resolveHistoryRelativePaths(project, items.slice(0, 4), { trackedOnly: true });
    expect(paths(tracked)).toEqual([app, app, null, null]);
  });
});
