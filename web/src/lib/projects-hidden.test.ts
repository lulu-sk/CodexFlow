// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyHiddenProjectChange,
  createHiddenProjectMatcher,
  loadHiddenProjects,
  reconcileHiddenProjects,
  saveHiddenProjects,
} from "./projects-hidden";

beforeEach(() => { window.localStorage.clear(); loadHiddenProjects(); });

describe("项目隐藏状态兼容", () => {
  it("读取失败后不允许初始空状态覆盖已保存的隐藏记录", () => {
    const key = "codexflow.hiddenProjectIds";
    window.localStorage.setItem(key, '["old"]');
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("unavailable"); });
    expect(loadHiddenProjects()).toEqual([]);
    read.mockRestore();
    saveHiddenProjects([]);
    expect(window.localStorage.getItem(key)).toBe('["old"]');
    expect(loadHiddenProjects()).toEqual([{ id: "old" }]);
    warn.mockRestore();
  });
  it("兼容旧编号数组与 BOM，并清洗空项和重复编号", () => {
    window.localStorage.setItem("codexflow.hiddenProjectIds", '\uFEFF[" old ", "old", "", null, 1]');
    expect(loadHiddenProjects()).toEqual([{ id: "old" }]);
  });

  it("旧记录补存目录，扫描缺项与重启后仍能识别同目录的新编号", () => {
    window.localStorage.setItem("codexflow.hiddenProjectIds", '["old", "absent"]');
    const original = { id: "old", winPath: "C:\\workspace\\project", wslPath: "/mnt/c/workspace/project" };
    const migrated = reconcileHiddenProjects(loadHiddenProjects(), [original]);
    expect(reconcileHiddenProjects(migrated, [])).toBe(migrated);
    saveHiddenProjects(migrated);

    const rediscovered = { id: "new", winPath: "c:/WORKSPACE/project/" };
    const restored = loadHiddenProjects();
    expect(createHiddenProjectMatcher(restored)(rediscovered)).toBe(true);
    const reconciled = reconcileHiddenProjects(restored, [rediscovered]);
    expect(reconciled).toEqual([{ id: "new", pathKey: "/mnt/c/workspace/project" }, { id: "absent" }]);
    expect(reconcileHiddenProjects(reconciled, [rediscovered])).toBe(reconciled);
    expect(applyHiddenProjectChange(reconciled, rediscovered, false)).toEqual([{ id: "absent" }]);
  });

  it("隐藏时直接记录目录，编号变化且尚未完成迁移时也能取消隐藏", () => {
    const entries = applyHiddenProjectChange([], { id: "old", winPath: "C:\\workspace\\project" }, true);
    saveHiddenProjects(entries);
    const restored = loadHiddenProjects();
    const rediscovered = { id: "new", wslPath: "/mnt/c/workspace/project" };
    expect(createHiddenProjectMatcher(restored)(rediscovered)).toBe(true);
    expect(applyHiddenProjectChange(restored, rediscovered, false)).toEqual([]);
    expect(applyHiddenProjectChange(restored, rediscovered, true)).toHaveLength(1);
  });

  it("保留旧版编号数组格式，并尊重旧版本执行的取消隐藏", () => {
    saveHiddenProjects(applyHiddenProjectChange([], { id: "old", winPath: "C:\\workspace\\project" }, true));
    expect(JSON.parse(window.localStorage.getItem("codexflow.hiddenProjectIds") || "null")).toEqual(["old"]);
    window.localStorage.setItem("codexflow.hiddenProjectIds", "[]");
    expect(loadHiddenProjects()).toEqual([]);
  });

  it("目录元数据损坏时仍保留旧版隐藏编号", () => {
    window.localStorage.setItem("codexflow.hiddenProjectIds", '["old"]');
    window.localStorage.setItem("codexflow.hiddenProjects", "{invalid");
    expect(loadHiddenProjects()).toEqual([{ id: "old" }]);
  });

  it("只匹配完整目录，不因同名、父子目录或空路径误隐藏其他项目", () => {
    const entries = applyHiddenProjectChange([{ id: "legacy" }], { id: "old", winPath: "C:\\workspace\\project" }, true);
    const matches = createHiddenProjectMatcher(entries);
    expect(matches({ id: "legacy" })).toBe(true);
    expect(matches({ id: "other" })).toBe(false);
    expect(matches({ id: "other", winPath: "C:\\another\\project" })).toBe(false);
    expect(matches({ id: "child", winPath: "C:\\workspace\\project\\child" })).toBe(false);
    expect(matches({ id: "parent", winPath: "C:\\workspace" })).toBe(false);
  });

  it("兼容 WSL UNC 主机别名，但不混淆不同发行版", () => {
    const entries = applyHiddenProjectChange([], { id: "old", winPath: "\\\\wsl.localhost\\TestDistro\\workspace\\project" }, true);
    const matches = createHiddenProjectMatcher(entries);
    expect(matches({ id: "new", winPath: "\\\\wsl$\\TestDistro\\workspace\\project\\" })).toBe(true);
    expect(matches({ id: "other", winPath: "\\\\wsl.localhost\\OtherDistro\\workspace\\project" })).toBe(false);
  });
});
