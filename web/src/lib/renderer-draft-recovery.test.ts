// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addSavedInput,
  clearRendererDraftRecovery,
  createSavedInput,
  loadRendererDraftRecovery,
  loadSavedInputs,
  SAVED_INPUTS_KEY,
  removeSavedInput,
  restoreRecoveryPathChips,
  saveRendererDraftRecovery,
  serializeRecoveryPathChips,
} from "./renderer-draft-recovery";
import { loadConsoleSession, saveConsoleSession } from "./console-session";

const RENDERER_DRAFT_RECOVERY_STORAGE_KEY = "codexflow.rendererDraftRecovery.v1";

describe("renderer-draft-recovery（渲染刷新草稿恢复）", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    clearRendererDraftRecovery();
    window.localStorage.clear();
  });

  it("旧会话引用迁移后只保留引擎、会话编号和默认标题", () => {
    const historySession = { providerId: "codex" as const, id: "example", title: "构建日志" };
    const saved = serializeRecoveryPathChips([{ wslPath: "/history/example.jsonl", historySession: { ...historySession, iconSrc: "old.svg" } }]);
    expect(restoreRecoveryPathChips(saved)[0].reference).toEqual({ kind: "history", ...historySession });
  });

  it.each(["project", "worktree"] as const)("恢复 %s 引用时保留目录与备注，忽略临时字段", (kind) => {
    const reference = { kind, id: "example", title: "构建脚本" };
    const saved = serializeRecoveryPathChips([{ wslPath: "/examples/example", isDir: true, reference: { ...reference, extra: "临时字段" } }]);
    expect(restoreRecoveryPathChips(saved)[0].reference).toEqual(reference);
    expect(saved[0]).toMatchObject({ wslPath: "/examples/example", isDir: true });
  });

  it("同一 bootId 下可恢复 tab 输入与 worktree 创建面板的图片 chips", () => {
    const chips = serializeRecoveryPathChips([
      {
        chipKind: "image",
        winPath: "C:\\repo\\.gemini\\tmp\\demo\\images\\shot.png",
        wslPath: "/mnt/c/repo/.gemini/tmp/demo/images/shot.png",
        fileName: "shot.png",
        fromPaste: true,
        fingerprint: "image/png|1280x720|2048",
        type: "image/png",
        size: 2048,
      },
    ]);

    saveRendererDraftRecovery({
      version: 1,
      savedAt: Date.now(),
      bootId: "boot-1",
      tabInputsByTab: {
        "tab-1": {
          draft: "继续修这个问题",
          chips,
        },
      },
      worktreeCreateDraftByRepoId: {
        "repo-1": {
          baseBranch: "main",
          remarkBaseName: "需求A",
          selectedChildWorktreeIds: ["wt-1"],
          promptChips: chips,
          promptDraft: "请先看截图",
          useYolo: false,
          useMultipleModels: true,
          singleProviderId: "antigravity",
          multiCounts: { codex: 0, claude: 1, gemini: 2, antigravity: 3, grok: 4 },
        },
      },
    });

    const restored = loadRendererDraftRecovery({ currentBootId: "boot-1" });
    expect(restored?.tabInputsByTab["tab-1"]?.draft).toBe("继续修这个问题");
    expect(restored?.worktreeCreateDraftByRepoId["repo-1"]?.promptDraft).toBe("请先看截图");
    expect(restored?.worktreeCreateDraftByRepoId["repo-1"]?.singleProviderId).toBe("antigravity");
    expect(restored?.worktreeCreateDraftByRepoId["repo-1"]?.multiCounts.antigravity).toBe(3);
    expect(restored?.worktreeCreateDraftByRepoId["repo-1"]?.multiCounts.grok).toBe(4);

    const restoredChips = restoreRecoveryPathChips(restored?.worktreeCreateDraftByRepoId["repo-1"]?.promptChips);
    expect(restoredChips).toHaveLength(1);
    expect(restoredChips[0]).toMatchObject({
      chipKind: "image",
      winPath: "C:\\repo\\.gemini\\tmp\\demo\\images\\shot.png",
      fileName: "shot.png",
      fromPaste: true,
      previewUrl: "",
      type: "image/png",
    });
  });

  it("刷新窗口后只保留异常退出的状态与原会话编号，兼容旧标签", () => {
    const tab = { name: "对话", createdAt: 1, providerId: "codex" };
    saveConsoleSession({ version: 1, savedAt: Date.now(), bootId: "same", ptyByTab: {}, tabsByProject: { project: [
      { ...tab, id: "exited", historySessionId: "original", engineExitCode: -1 },
      { ...tab, id: "normal", engineExitCode: 0 },
      { ...tab, id: "legacy" },
    ] } });
    const tabs = loadConsoleSession({ currentBootId: "same" })!.tabsByProject.project;
    expect(tabs[0].historySessionId).toBe("original");
    expect(tabs.map(item => item.engineExitCode)).toEqual([-1, undefined, undefined]);
  });

  it("重启时丢弃旧终端，按项目保留多份图文草稿且取回后不再出现", () => {
    const base = { version: 1 as const, savedAt: Date.now(), bootId: "old" };
    saveConsoleSession({ ...base, tabsByProject: { project: [
      { id: "a", name: "示例", createdAt: 1, providerId: "codex" },
    ] }, ptyByTab: { a: "dead" } });
    const chips = [{ fromPaste: true, winPath: "C:\\example\\image.png", type: "image/png" }];
    saveRendererDraftRecovery({ ...base, worktreeCreateDraftByRepoId: {}, tabInputsByTab: {
      a: { projectId: "project", tabName: "示例", draft: "上次内容", chips },
      b: { projectId: "project", tabName: "示例", draft: "", chips },
      c: { projectId: "second", draft: "另一个项目", chips: [] },
      legacy: { draft: "缺少项目归属的旧记录", chips: [] },
    } });
    expect(loadConsoleSession({ currentBootId: "old" })?.ptyByTab.a).toBe("dead");
    expect(loadRendererDraftRecovery({ currentBootId: "old" })?.tabInputsByTab.a.draft).toBe("上次内容");
    expect(loadSavedInputs()).toEqual([]);
    expect(loadConsoleSession({ currentBootId: "new" })).toBeNull();
    expect(loadRendererDraftRecovery({ currentBootId: "new" })).toBeNull();
    expect(loadSavedInputs().map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(loadSavedInputs()[0]).toMatchObject({ projectId: "project", draft: "上次内容", chips });
    removeSavedInput("a");
    expect(loadRendererDraftRecovery({ currentBootId: "next" })).toBeNull();
    expect(loadSavedInputs().map((item) => item.id)).toEqual(["b", "c"]);
  });

  it("同一标签可多次存入，恢复原条目不重复，重启自动暂存不覆盖手动记录", () => {
    const source = { projectId: "project", tabName: "示例", draft: "文字", chips: [] };
    const first = createSavedInput(source);
    const second = createSavedInput({ ...source, draft: "", chips: [{ winPath: "/example/image.png", fromPaste: true }] });
    addSavedInput(first);
    addSavedInput(second);
    expect(addSavedInput(second).map((item) => item.id)).toEqual([second.id, first.id]);
    removeSavedInput(second.id);
    addSavedInput(second);
    saveRendererDraftRecovery({
      version: 1, savedAt: 1, bootId: "old", tabInputsByTab: { tab: source }, worktreeCreateDraftByRepoId: {},
    });
    loadRendererDraftRecovery({ currentBootId: "new" });
    expect(loadSavedInputs().map((item) => item.id)).toEqual(["tab", second.id, first.id]);
    expect(loadSavedInputs()[1].chips[0].winPath).toBe("/example/image.png");
  });

  it("空输入和没有落盘的附件不能存入，空间不足时旧内容保持不变", () => {
    const input = { projectId: "project", draft: "正文", chips: [] };
    expect(() => createSavedInput({ ...input, draft: "  " })).toThrow();
    expect(() => createSavedInput({ ...input, chips: [{ fileName: "image.png" }] })).toThrow();
    const first = createSavedInput(input);
    addSavedInput(first);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("空间不足", "QuotaExceededError"); });
    expect(() => addSavedInput(createSavedInput(input))).toThrow();
    expect(loadSavedInputs().map((item) => item.id)).toEqual([first.id]);
  });

  it("本地空间不够同时保存两份时，转存后仍能取回原输入", () => {
    saveRendererDraftRecovery({
      version: 1, savedAt: 1, bootId: "old",
      tabInputsByTab: { a: { projectId: "project", draft: "待取回", chips: [] } },
      worktreeCreateDraftByRepoId: {},
    });
    const save = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === SAVED_INPUTS_KEY && this.getItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY))
        throw new DOMException("空间不足", "QuotaExceededError");
      save.call(this, key, value);
    });
    expect(loadRendererDraftRecovery({ currentBootId: "new" })).toBeNull();
    expect(loadSavedInputs()[0].draft).toBe("待取回");
  });

  it("转存重试仍失败时保留原图文，空间恢复后再次启动能取回", () => {
    const input = { projectId: "project", draft: "待取回", chips: [{ winPath: "/example/image.png", fromPaste: true }] };
    saveRendererDraftRecovery({
      version: 1, savedAt: 1, bootId: "old",
      tabInputsByTab: { a: input }, worktreeCreateDraftByRepoId: {},
    });
    const original = localStorage.getItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY);
    const save = Storage.prototype.setItem;
    const quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === SAVED_INPUTS_KEY) throw new DOMException("空间不足", "QuotaExceededError");
      save.call(this, key, value);
    });
    const onArchiveFailed = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(loadRendererDraftRecovery({ currentBootId: "new", onArchiveFailed })).toBeNull();
    expect(onArchiveFailed).toHaveBeenCalledOnce();
    expect(localStorage.getItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY)).toBe(original);
    quota.mockRestore();
    loadRendererDraftRecovery({ currentBootId: "next" });
    expect(loadSavedInputs()).toMatchObject([input]);
  });

  it("bootId 不匹配时应拒绝恢复并清理旧快照", () => {
    saveRendererDraftRecovery({
      version: 1,
      savedAt: Date.now(),
      bootId: "boot-old",
      tabInputsByTab: {
        "tab-1": {
          draft: "old draft",
          chips: [],
        },
      },
      worktreeCreateDraftByRepoId: {},
    });

    expect(loadRendererDraftRecovery({ currentBootId: "boot-new" })).toBeNull();
    expect(window.localStorage.getItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY)).toBeNull();
  });

  it("快照超过上限时应清理旧快照，避免恢复到陈旧草稿", () => {
    saveRendererDraftRecovery({
      version: 1,
      savedAt: Date.now(),
      bootId: "boot-1",
      tabInputsByTab: {
        "tab-1": {
          draft: "recent draft",
          chips: [],
        },
      },
      worktreeCreateDraftByRepoId: {},
    });

    expect(window.localStorage.getItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY)).not.toBeNull();

    saveRendererDraftRecovery({
      version: 1,
      savedAt: Date.now(),
      bootId: "boot-1",
      tabInputsByTab: {
        "tab-1": {
          draft: "x".repeat(1_300_000),
          chips: [],
        },
      },
      worktreeCreateDraftByRepoId: {},
    });

    expect(window.localStorage.getItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY)).toBeNull();
    expect(loadRendererDraftRecovery({ currentBootId: "boot-1" })).toBeNull();
  });

  it("损坏的快照应在读取时被清理", () => {
    window.localStorage.setItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY, "{broken json");

    expect(loadRendererDraftRecovery({ currentBootId: "boot-1" })).toBeNull();
    expect(window.localStorage.getItem(RENDERER_DRAFT_RECOVERY_STORAGE_KEY)).toBeNull();
  });
});
