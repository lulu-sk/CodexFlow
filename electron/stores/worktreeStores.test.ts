// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toFsPathKey } from "../git/pathKey";

let userDataDir = "";
vi.mock("electron", () => ({ app: { getPath: () => userDataDir } }));
import { getWorktreeMeta, setWorktreeMeta } from "./worktreeMetaStore";
import { getDirBuildRunConfig, setDirBuildRunConfig } from "./buildRunStore";

beforeEach(() => { userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-worktree-stores-")); });
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

it("单独保存构建或运行只更新指定动作，不覆盖另一个窗口刚保存的值", () => {
  const dir = path.join(userDataDir, "project");
  const build = { mode: "simple" as const, commandText: "build" };
  const run = { mode: "advanced" as const, cmd: "start", args: ["--example"] };
  setDirBuildRunConfig(dir, { run });
  expect(setDirBuildRunConfig(dir, { build }, "build")).toEqual({ build, run });
  setDirBuildRunConfig(dir, { run, build: { ...build, commandText: "old" } }, "run");
  expect(getDirBuildRunConfig(dir)).toEqual({ build, run });
});

it("同一命令有冲突时不写入，父子项目同时更新且保留另一动作", () => {
  const parent = path.join(userDataDir, "parent");
  const child = path.join(userDataDir, "child");
  const run = { mode: "simple" as const, commandText: "serve" };
  const build = { mode: "simple" as const, commandText: "compile" };
  setDirBuildRunConfig(child, { build, run });
  const guard = { expected: null, clearOverride: { dir: child, expected: null } };
  expect(() => setDirBuildRunConfig(parent, { build }, "build", guard)).toThrow("command_changed");
  expect(getDirBuildRunConfig(parent)).toBeNull();
  expect(getDirBuildRunConfig(child)).toEqual({ build, run });
  setDirBuildRunConfig(parent, { build }, "build", { expected: null, clearOverride: { dir: child, expected: build } });
  expect(getDirBuildRunConfig(child)).toEqual({ run });
  expect(() => setDirBuildRunConfig(parent, null, "build", { expected: null })).toThrow("command_changed");
  expect(getDirBuildRunConfig(parent)).toEqual({ build });
  setDirBuildRunConfig(child, null, "run", { expected: run });
  expect(getDirBuildRunConfig(child)).toEqual({});
});

describe.each([
  { file: "worktree-meta.json", get: getWorktreeMeta, set: setWorktreeMeta, value: { repoMainPath: "/workspace/main", baseBranch: "main", wtBranch: "feature", createdAt: 1 } },
  { file: "build-run.json", get: getDirBuildRunConfig, set: setDirBuildRunConfig, value: { run: { mode: "simple" as const, commandText: "npm run dev" } } },
])("工作区状态文件 $file", ({ file, get, set, value }) => {
  // 两种存储复用同一组跨条目安全断言。
  const save = set as (dir: string, data: typeof value) => void;

  it("兼容缺少版本和分叉点的 BOM 旧数据，更新其他目录不会丢失原记录", () => {
    const first = path.join(userDataDir, "first");
    const second = path.join(userDataDir, "second");
    const fp = path.join(userDataDir, file);
    expect(get(first)).toBeNull();
    fs.writeFileSync(fp, `\uFEFF${JSON.stringify({ items: { [toFsPathKey(first)]: value }, extra: "保留" })}`, "utf8");
    expect(get(first)).toEqual(value);
    save(second, value);
    expect(get(first)).toEqual(value);
    expect(get(second)).toEqual(value);
    expect(JSON.parse(fs.readFileSync(fp, "utf8")).extra).toBe("保留");
  });

  it.each(["{broken", '{"version":2,"items":{}}', '{"version":1,"items":[]}'])("损坏或未知结构禁止覆盖：%s", (raw) => {
    const fp = path.join(userDataDir, file);
    fs.writeFileSync(fp, raw, "utf8");
    expect(() => save(path.join(userDataDir, "new"), value)).toThrow();
    expect(fs.readFileSync(fp, "utf8")).toBe(raw);
  });

  it("读取权限错误与原子替换失败都保留原文件", () => {
    const dir = path.join(userDataDir, "first");
    const fp = path.join(userDataDir, file);
    save(dir, value);
    const original = fs.readFileSync(fp, "utf8");
    const read = vi.spyOn(fs, "readFileSync").mockImplementation(() => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
    expect(() => save(dir, value)).toThrow("denied");
    read.mockRestore();
    vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("rename failed"); });
    expect(() => save(dir, value)).toThrow("rename failed");
    expect(fs.readFileSync(fp, "utf8")).toBe(original);
    expect(fs.readdirSync(userDataDir)).toEqual([file]);
  });
});
