// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { describe, expect, it } from "vitest";
import type { DirTreeStore, Project } from "../types/host";
import { normalizeDirTreeStore, removeDirTreeProject } from "./app-shared";

/** 创建不依赖真实磁盘目录的项目记录。 */
function project(id: string, name = id): Project {
  return { id, name, winPath: `C:\\workspace\\${name}`, wslPath: `/mnt/c/workspace/${name}`, hasDotCodex: false, createdAt: 1 };
}

/** 模拟用户已排序、备注并折叠的两级项目列表。 */
function tree(): DirTreeStore {
  return {
    version: 1, rootOrder: ["other", "main"], parentById: { child2: "main", child1: "main" },
    childOrderByParent: { main: ["child2", "child1"] }, expandedById: { main: false }, labelById: { child1: "用户备注" },
  };
}

describe("目录树更新兼容", () => {
  it("空列表和部分扫描不会清除排序、父子关系、折叠与备注", () => {
    const original = tree();
    const empty = normalizeDirTreeStore(original, []);
    expect(empty.next).toMatchObject(original);
    expect(empty.changed).toBe(false);
    const partial = normalizeDirTreeStore(empty.next, [project("child1")]);
    expect(partial.next).toMatchObject(original);
    const recovered = normalizeDirTreeStore(partial.next, [project("main"), project("child1"), project("child2"), project("other")]);
    expect(recovered.next).toMatchObject(original);
  });

  it("目录不变但项目编号改变后，同步恢复全部用户状态", () => {
    const names = ["main", "child1", "child2", "other"];
    const saved = normalizeDirTreeStore(tree(), names.map((name) => project(name))).next;
    const absent = normalizeDirTreeStore(saved, []).next;
    const reloaded = JSON.parse(JSON.stringify(absent));
    const projects = names.map((name) => project(`new-${name}`, name));
    const migrated = normalizeDirTreeStore(reloaded, projects);
    expect(migrated.next).toMatchObject({
      rootOrder: ["new-other", "new-main"], parentById: { "new-child2": "new-main", "new-child1": "new-main" },
      childOrderByParent: { "new-main": ["new-child2", "new-child1"] },
      expandedById: { "new-main": false }, labelById: { "new-child1": "用户备注" },
    });
    expect(Object.keys(migrated.next.projectPathById || {})).toEqual(expect.arrayContaining(projects.map((item) => item.id)));
    expect(normalizeDirTreeStore(migrated.next, projects).changed).toBe(false);
  });

  it("父子目录分批恢复且编号都改变时，关系不会提前断开", () => {
    const saved = normalizeDirTreeStore(tree(), [project("main"), project("child1"), project("child2"), project("other")]).next;
    const childFirst = normalizeDirTreeStore(saved, [project("new-child1", "child1")]).next;
    expect(childFirst.parentById["new-child1"]).toBe("main");
    const recovered = normalizeDirTreeStore(childFirst, [project("new-child1", "child1"), project("new-main", "main")]).next;
    expect(recovered.parentById["new-child1"]).toBe("new-main");
    expect(recovered.childOrderByParent["new-main"]).toEqual(["child2", "new-child1"]);
  });

  it("保留用户将子工作区提为根级或挂到其他项目的自定义关系", () => {
    const original = tree();
    delete original.parentById.child1;
    original.childOrderByParent.main = ["child2"];
    original.rootOrder = ["child1", "other", "main"];
    original.parentById.child2 = "other";
    original.childOrderByParent.main = [];
    original.childOrderByParent.other = ["child2"];
    const projects = ["main", "child1", "child2", "other"].map((name) => project(name));
    const saved = normalizeDirTreeStore(original, projects).next;
    const restored = normalizeDirTreeStore(saved, projects.map((item) => ({ ...item, id: `new-${item.id}` }))).next;
    expect(restored.rootOrder).toEqual(["new-child1", "new-other", "new-main"]);
    expect(restored.parentById).toEqual({ "new-child2": "new-other" });
  });

  it("保留缺席记录的同时仍拒绝自关联、循环和多级嵌套", () => {
    const original = tree();
    original.parentById = { main: "main", child1: "child2", child2: "child1" };
    const result = normalizeDirTreeStore(original, [project("main"), project("child1"), project("child2")]);
    expect(result.next.parentById).toEqual({});
    expect(result.changed).toBe(true);
  });

  it("只有明确移除项目时清理布局，并保留其他缺席节点", () => {
    const saved = normalizeDirTreeStore(tree(), [project("main"), project("child1"), project("child2")]).next;
    const removed = removeDirTreeProject(saved, "main");
    expect(removed.rootOrder).toEqual(["other", "child2", "child1"]);
    expect(removed.parentById).toEqual({});
    expect(removed.projectPathById?.main).toBeUndefined();
    expect(removed.expandedById.main).toBeUndefined();
    expect(removed.labelById.child1).toBe("用户备注");
    expect(saved.rootOrder).toEqual(["other", "main"]);
    expect(saved.parentById.child1).toBe("main");
  });
});
