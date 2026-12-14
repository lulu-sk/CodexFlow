// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearWorktreeCreatePromptPrefs,
  clearWorktreeCreateTransientPrefs,
  loadWorktreeCreatePrefs,
  reconcileWorktreeCreatePrefs,
  saveWorktreeCreatePrefs,
  worktreePromptImagePaths,
  type WorktreeCreatePrefs,
} from "./worktree-create-prefs";

describe("worktree-create-prefs（创建面板偏好持久化）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("旧版面板记录补存目录，重启与分批扫描后迁移项目及复用工作区编号", () => {
    const key = "codexflow.worktreeCreatePrefs.v1";
    window.localStorage.setItem(key, `\uFEFF${JSON.stringify({ version: 1, byRepoProjectId: {
      old: { baseBranch: "release", promptDraft: "尚未发送", selectedChildWorktreeIds: ["child", "absent"], singleProviderId: "claude" },
      other: { promptDraft: "其他项目" },
    } })}`);
    reconcileWorktreeCreatePrefs([
      { id: "old", winPath: "C:/workspace/main" }, { id: "child", winPath: "C:/workspace/child" },
    ]);
    const original = loadWorktreeCreatePrefs("old");
    reconcileWorktreeCreatePrefs([]);
    expect(loadWorktreeCreatePrefs("old")).toEqual(original);
    reconcileWorktreeCreatePrefs([{ id: "new", wslPath: "/mnt/c/workspace/main" }]);
    expect(loadWorktreeCreatePrefs("new")).toEqual(original);
    reconcileWorktreeCreatePrefs([{ id: "new-child", winPath: "c:/WORKSPACE/child/" }]);
    expect(loadWorktreeCreatePrefs("new")).toEqual({ ...original, selectedChildWorktreeIds: ["new-child", "absent"] });
    expect(loadWorktreeCreatePrefs("other")?.promptDraft).toBe("其他项目");
    const saved = window.localStorage.getItem(key);
    reconcileWorktreeCreatePrefs([{ id: "new-child", winPath: "C:/workspace/child" }]);
    expect(window.localStorage.getItem(key)).toBe(saved);
  });

  it("可借目录树保存的旧编号目录找回面板，当前编号设置优先", () => {
    const key = "codexflow.worktreeCreatePrefs.v1";
    window.localStorage.setItem(key, JSON.stringify({ byRepoProjectId: { old: { promptDraft: "旧草稿" } } }));
    reconcileWorktreeCreatePrefs([{ id: "new", winPath: "C:/workspace/main" }], { old: "/mnt/c/workspace/main" });
    expect(loadWorktreeCreatePrefs("new")?.promptDraft).toBe("旧草稿");
    const current = loadWorktreeCreatePrefs("new")!;
    saveWorktreeCreatePrefs("new", { ...current, promptDraft: "用户新草稿" });
    const root = JSON.parse(window.localStorage.getItem(key)!);
    root.byRepoProjectId.old = { promptDraft: "旧副本" };
    window.localStorage.setItem(key, JSON.stringify(root));
    reconcileWorktreeCreatePrefs([{ id: "new", winPath: "C:/workspace/main" }]);
    expect(loadWorktreeCreatePrefs("new")?.promptDraft).toBe("用户新草稿");
  });

  it.each(["{broken", '{"version":2,"byRepoProjectId":{}}'])("无法读取的偏好禁止被新面板覆盖：%s", (raw) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const key = "codexflow.worktreeCreatePrefs.v1";
    window.localStorage.setItem(key, raw);
    expect(loadWorktreeCreatePrefs("new")).toBeNull();
    reconcileWorktreeCreatePrefs([{ id: "new", winPath: "C:/workspace/main" }]);
    saveWorktreeCreatePrefs("new", {} as WorktreeCreatePrefs);
    expect(window.localStorage.getItem(key)).toBe(raw);
  });

  it("clearWorktreeCreatePromptPrefs 仅清空初始提示词字段", () => {
    const repoProjectId = "repo-1";
    const prefs: WorktreeCreatePrefs = {
      baseBranch: "main",
      remarkBaseName: "需求A",
      selectedChildWorktreeIds: ["wt-1"],
      promptChips: [{ chipKind: "file", fileName: "README.md", winPath: "C:/repo/README.md" },
        { type: "image/png", fromPaste: true, winPath: "C:/example/image.png" }],
      promptDraft: "请先阅读 README",
      useYolo: false,
      useMultipleModels: true,
      singleProviderId: "claude",
      multiCounts: { codex: 1, claude: 2, gemini: 0, antigravity: 0, grok: 3 },
    };
    saveWorktreeCreatePrefs(repoProjectId, prefs);
    expect(loadWorktreeCreatePrefs(repoProjectId)?.promptChips).toMatchObject(prefs.promptChips);
    expect(worktreePromptImagePaths()).toContain("C:/example/image.png");

    clearWorktreeCreatePromptPrefs(repoProjectId);
    expect(worktreePromptImagePaths()).not.toContain("C:/example/image.png");

    expect(loadWorktreeCreatePrefs(repoProjectId)).toEqual({
      ...prefs,
      promptChips: [],
      promptDraft: "",
    });
  });

  it("clearWorktreeCreateTransientPrefs 仅保留模型实例相关设置，并支持恢复默认备注", () => {
    const repoProjectId = "repo-2";
    saveWorktreeCreatePrefs(repoProjectId, {
      baseBranch: "release/1.0",
      remarkBaseName: "需求B",
      selectedChildWorktreeIds: ["wt-2", "wt-3"],
      promptChips: [{ chipKind: "rule", rulePath: ".codex/rules.md" }],
      promptDraft: "处理分支问题",
      useYolo: true,
      useMultipleModels: true,
      singleProviderId: "gemini",
      multiCounts: { codex: 0, claude: 1, gemini: 2, antigravity: 1, grok: 3 },
    });

    clearWorktreeCreateTransientPrefs(repoProjectId, { remarkBaseName: "默认备注" });

    expect(loadWorktreeCreatePrefs(repoProjectId)).toEqual({
      baseBranch: "",
      remarkBaseName: "默认备注",
      selectedChildWorktreeIds: [],
      promptChips: [],
      promptDraft: "",
      useYolo: true,
      useMultipleModels: true,
      singleProviderId: "gemini",
      multiCounts: { codex: 0, claude: 1, gemini: 2, antigravity: 1, grok: 3 },
    });
  });
});
