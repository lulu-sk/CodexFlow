// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let userDataDir = "";
vi.mock("electron", () => ({ app: { getPath: () => userDataDir } }));
import { loadDirTreeStore, saveDirTreeStore, type DirTreeStore } from "./dirTreeStore";

beforeEach(() => { userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-dir-tree-")); });
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(userDataDir, { recursive: true, force: true });
});

/** 构造包含稳定目录与自定义层级的持久化数据。 */
function fixture(): DirTreeStore {
  return {
    version: 1, rootOrder: ["main"], parentById: { child: "main" }, childOrderByParent: { main: ["child"] },
    expandedById: { main: false }, labelById: { child: "备注" }, projectPathById: { main: "/workspace/main", child: "/workspace/child" },
  };
}

describe("目录树文件安全", () => {
  it("缺失时允许初始化，保存和 BOM 读取均保留目录元数据", () => {
    expect(loadDirTreeStore().rootOrder).toEqual([]);
    const data = fixture();
    saveDirTreeStore(data);
    expect(loadDirTreeStore()).toEqual(data);
    fs.writeFileSync(path.join(userDataDir, "dir-tree.json"), `\uFEFF${JSON.stringify(data)}`, "utf8");
    expect(loadDirTreeStore()).toEqual(data);
  });

  it("损坏或不可读文件会报错，禁止伪装成可回写的空目录树", () => {
    const fp = path.join(userDataDir, "dir-tree.json");
    fs.writeFileSync(fp, "{invalid", "utf8");
    expect(() => loadDirTreeStore()).toThrow();
    expect(fs.readFileSync(fp, "utf8")).toBe("{invalid");
    vi.spyOn(fs, "readFileSync").mockImplementation(() => { throw Object.assign(new Error("access denied"), { code: "EACCES" }); });
    expect(() => loadDirTreeStore()).toThrow("access denied");
  });

  it("替换失败时保留原文件并清理临时文件", () => {
    const original = fixture();
    saveDirTreeStore(original);
    vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("rename failed"); });
    expect(() => saveDirTreeStore({ ...original, rootOrder: ["other"] })).toThrow("rename failed");
    expect(loadDirTreeStore()).toEqual(original);
    expect(fs.readdirSync(userDataDir)).toEqual(["dir-tree.json"]);
  });
});
