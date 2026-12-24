import { describe, expect, it } from "vitest";

import type { DirTreeStore, GitDirInfo, Project } from "@/types/host";

import { buildStartupGitStatusQueue, canValidateWorktreeSelection, isProjectDirectoryMissing, listManagedWorktreeChildIds, relatedWslWorktreeIds, resolveWorktreeManagementParentProjectId } from "./worktree-management";

it("仅隐藏确认失效的目录，未检查或暂时不可访问的 WSL 项目仍可见", () => {
  const missing = createGitInfo("//wsl$/ExampleLinux/repo", { exists: false, isDirectory: false });
  expect(isProjectDirectoryMissing()).toBe(false);
  expect(isProjectDirectoryMissing({ ...missing, wslUnavailable: true })).toBe(false);
  expect(isProjectDirectoryMissing(missing)).toBe(true);
  expect(isProjectDirectoryMissing(createGitInfo("/workspace/file", { isDirectory: false }))).toBe(true);
});

it("启动检查跳过各种 WSL 共享路径，保留本地及普通共享项目的优先顺序", () => {
  const projects = [
    createProject("local", "/workspace/local"),
    createProject("legacy", "//wsl$/ExampleLinux/project"),
    createProject("remote", "\\\\wsl.localhost\\ExampleLinux\\project"),
    createProject("extended", "//?/UNC/WSL.LOCALHOST/ExampleLinux/project"),
    { ...createProject("share", "//server/share/project"), lastOpenedAt: 1 },
  ];
  expect(buildStartupGitStatusQueue(projects, false)).toEqual([
    { id: "share", dir: "//server/share/project" },
    { id: "local", dir: "/workspace/local" },
  ]);
  expect(buildStartupGitStatusQueue(projects, true)).toHaveLength(projects.length);
});

it("从 WSL 主项目或子工作树进入时只补查同发行版、同仓库且已添加的工作树", () => {
  const root = "//wsl.localhost/ExampleLinux/";
  const projects = [
    createProject("main", root + "main"),
    createProject("child", "\\\\wsl$\\ExampleLinux\\child"),
    createProject("promoted", "//?/UNC/WSL.LOCALHOST/ExampleLinux/promoted"),
    createProject("unrelated", root + "other"),
    createProject("other-distro", "//wsl.localhost/ExampleLinux2/child"),
    createProject("local", "/workspace/local"),
  ];
  const worktrees = [root + "main", root + "child", root + "promoted", root + "missing", projects[4].winPath, projects[5].winPath]
    .map((worktree) => ({ worktree }));
  const main = createGitInfo(projects[0].winPath, { worktrees });
  const child = createGitInfo(projects[1].winPath, { worktrees, mainWorktree: root + "main" });
  expect(relatedWslWorktreeIds(projects, main)).toEqual(["child", "promoted"]);
  expect(relatedWslWorktreeIds(projects, child)).toEqual(["main", "promoted"]);
  expect(relatedWslWorktreeIds(projects, createGitInfo(projects[5].winPath, { worktrees }))).toEqual([]);
  expect(relatedWslWorktreeIds(projects, createGitInfo(projects[0].winPath))).toEqual([]);
  const promoted = createGitInfo(projects[2].winPath, { mainWorktree: "//wsl$/ExampleLinux/main" });
  expect(listManagedWorktreeChildIds({ projectId: "main", projects, store: createDirTreeStore(), gitInfoByProjectId: { main, child, promoted } }))
    .toEqual(["child", "promoted"]);
});

it("项目或 Git 信息尚未加载时保留复用选择，加载后才允许校验", () => {
  const projects = [createProject("main", "/workspace/main"), createProject("child", "/workspace/child")];
  const gitInfoByProjectId = { main: createGitInfo("/workspace/main"), child: createGitInfo("/workspace/child") };
  expect(canValidateWorktreeSelection({ projectId: "main", projects: [], gitInfoByProjectId }, ["child"])).toBe(false);
  expect(canValidateWorktreeSelection({ projectId: "main", projects, gitInfoByProjectId: { main: gitInfoByProjectId.main } }, ["child"])).toBe(false);
  expect(canValidateWorktreeSelection({ projectId: "main", projects, gitInfoByProjectId: { ...gitInfoByProjectId, child: { ...gitInfoByProjectId.child, exists: false } } }, ["child"])).toBe(false);
  expect(canValidateWorktreeSelection({ projectId: "main", projects, gitInfoByProjectId }, ["child"])).toBe(true);
});

/**
 * 中文说明：构造目录树测试数据，减少各用例重复样板。
 */
function createDirTreeStore(partial?: Partial<DirTreeStore>): DirTreeStore {
  return {
    version: 1,
    rootOrder: [],
    parentById: {},
    childOrderByParent: {},
    expandedById: {},
    labelById: {},
    ...(partial || {}),
  };
}

/**
 * 中文说明：构造项目测试数据，统一补齐最小必填字段。
 */
function createProject(id: string, winPath: string): Project {
  return {
    id,
    name: id,
    winPath,
    wslPath: winPath,
    hasDotCodex: false,
    createdAt: 0,
  };
}

/**
 * 中文说明：构造 Git 状态测试数据，并允许按需覆盖字段。
 */
function createGitInfo(dir: string, partial?: Partial<GitDirInfo>): GitDirInfo {
  return {
    dir,
    exists: true,
    isDirectory: true,
    isInsideWorkTree: true,
    repoRoot: dir,
    isRepoRoot: true,
    detached: false,
    isWorktree: true,
    ...(partial || {}),
  };
}

describe("worktree-management（worktree 管理父节点解析）", () => {
  it("子 worktree 优先沿用目录树中的父节点", () => {
    const projects = [
      createProject("main", "C:/repo"),
      createProject("wt-a", "C:/repo_wt/repo_wt1"),
      createProject("wt-b", "C:/repo_wt/repo_wt2"),
    ];
    const store = createDirTreeStore({
      parentById: { "wt-a": "main", "wt-b": "main" },
      childOrderByParent: { main: ["wt-a", "wt-b"] },
    });
    const gitInfoByProjectId = {
      main: createGitInfo("C:/repo", { isWorktree: true, mainWorktree: "C:/repo" }),
      "wt-a": createGitInfo("C:/repo_wt/repo_wt1", { mainWorktree: "C:/repo", branch: "feature/a" }),
      "wt-b": createGitInfo("C:/repo_wt/repo_wt2", { mainWorktree: "C:/repo", branch: "feature/b" }),
    };

    expect(resolveWorktreeManagementParentProjectId({ projectId: "wt-a", store, projects, gitInfoByProjectId })).toBe("main");
    expect(listManagedWorktreeChildIds({ projectId: "wt-a", store, projects, gitInfoByProjectId })).toEqual(["wt-a", "wt-b"]);
  });

  it("被提升为根级的副 worktree 仍可回溯到主工作区节点", () => {
    const projects = [
      createProject("main", "C:/repo"),
      createProject("wt-a", "C:/repo_wt/repo_wt1"),
    ];
    const store = createDirTreeStore({
      rootOrder: ["main", "wt-a"],
    });
    const gitInfoByProjectId = {
      main: createGitInfo("C:/repo", { isWorktree: true, mainWorktree: "C:/repo" }),
      "wt-a": createGitInfo("C:/repo_wt/repo_wt1", { mainWorktree: "C:/repo", branch: "feature/a" }),
    };

    expect(resolveWorktreeManagementParentProjectId({ projectId: "wt-a", store, projects, gitInfoByProjectId })).toBe("main");
    expect(listManagedWorktreeChildIds({ projectId: "wt-a", store, projects, gitInfoByProjectId })).toEqual(["wt-a"]);
  });

  it("同组的根级副 worktree 会补入复用列表且不混入其他仓库", () => {
    const projects = [
      createProject("main", "C:/repo"),
      createProject("wt-a", "C:/repo_wt/repo_wt1"),
      createProject("wt-b", "C:/repo_wt/repo_wt2"),
      createProject("other-main", "D:/other"),
      createProject("other-wt", "D:/other_wt/other_wt1"),
    ];
    const store = createDirTreeStore({
      rootOrder: ["main", "wt-b", "other-main"],
      parentById: { "wt-a": "main", "other-wt": "other-main" },
      childOrderByParent: { main: ["wt-a"], "other-main": ["other-wt"] },
    });
    const gitInfoByProjectId = {
      main: createGitInfo("C:/repo", { isWorktree: true, mainWorktree: "C:/repo" }),
      "wt-a": createGitInfo("C:/repo_wt/repo_wt1", { mainWorktree: "C:/repo", branch: "feature/a" }),
      "wt-b": createGitInfo("C:/repo_wt/repo_wt2", { mainWorktree: "C:/repo", branch: "feature/b" }),
      "other-main": createGitInfo("D:/other", { isWorktree: true, mainWorktree: "D:/other" }),
      "other-wt": createGitInfo("D:/other_wt/other_wt1", { mainWorktree: "D:/other", branch: "feature/c" }),
    };

    expect(listManagedWorktreeChildIds({ projectId: "main", store, projects, gitInfoByProjectId })).toEqual(["wt-a", "wt-b"]);
    expect(listManagedWorktreeChildIds({ projectId: "wt-b", store, projects, gitInfoByProjectId })).toEqual(["wt-a", "wt-b"]);
  });

  it("缺少主工作区节点时回退到当前项目自身", () => {
    const projects = [createProject("wt-a", "C:/repo_wt/repo_wt1")];
    const store = createDirTreeStore({
      rootOrder: ["wt-a"],
    });
    const gitInfoByProjectId = {
      "wt-a": createGitInfo("C:/repo_wt/repo_wt1", { mainWorktree: "C:/repo", branch: "feature/a" }),
    };

    expect(resolveWorktreeManagementParentProjectId({ projectId: "wt-a", store, projects, gitInfoByProjectId })).toBe("wt-a");
    expect(listManagedWorktreeChildIds({ projectId: "wt-a", store, projects, gitInfoByProjectId })).toEqual([]);
  });
});
