// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18next from "i18next";
import GitWorkbench from "./git-workbench";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
  loadDiff: vi.fn(),
  loadConflict: vi.fn(),
  loadThreeWay: vi.fn(),
  translate: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue || _key,
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.translate }) }));
vi.mock("./monaco-git-diff", () => {
  mocks.loadDiff();
  return { default: () => <div data-testid="loaded-diff" /> };
});
vi.mock("./commit-panel/conflict-merge-dialog", () => {
  mocks.loadConflict();
  return { ConflictMergeDialog: () => null };
});
vi.mock("./commit-panel/conflict-merge-three-way-editor", () => {
  mocks.loadThreeWay();
  return { ConflictMergeThreeWayEditor: () => null };
});

describe("Git 工作台首次加载", () => {
  it("切换到另一个仓库时立即保存尚未写入的提交草稿", async () => {
    const previousHost = window.host;
    const call = vi.fn(async ({ action, payload }: { action: string; payload?: { repoPath?: string } }) => {
      if (action === "repo.detect")
        return { ok: true, data: { isRepo: true, repoRoot: payload?.repoPath, branch: "main" } };
      if (action === "status.get")
        return { ok: true, data: {
          repoRoot: payload?.repoPath, branch: "main", entries: [], ignoredEntries: [],
          localChanges: { changeListsEnabled: true, stagingAreaEnabled: false },
          changeLists: { activeListId: "default", lists: [{
            id: "default", name: "Default", isDefault: true,
            comment: payload?.repoPath === "/second-repo" ? "新仓草稿" : "",
          }] },
        } };
      if (action === "changelist.updateData") return { ok: true, data: {} };
      if (action === "log.get")
        return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/first-repo" active />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      const editor = host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input");
      expect(editor).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(editor, "快切前的草稿");
        editor?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(call.mock.calls.some(([request]) => request.action === "changelist.updateData")).toBe(false);

      await act(async () => { root.render(<GitWorkbench repoPath="/second-repo" active />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(call.mock.calls.filter(([request]) => request.action === "changelist.updateData"))
        .toEqual([[expect.objectContaining({ payload: expect.objectContaining({
          repoPath: "/first-repo", id: "default", comment: "快切前的草稿",
        }) })]]);
      expect(host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input")?.value).toBe("新仓草稿");
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("快速切回仓库时保留正在保存的草稿，并在旧写入完成后保存新输入", async () => {
    const previousHost = window.host;
    let releaseFirstSave!: () => void;
    const firstSave = new Promise<void>((resolve) => { releaseFirstSave = resolve; });
    const call = vi.fn(async ({ action, payload }: { action: string; payload?: { repoPath?: string; comment?: string } }) => {
      if (action === "repo.detect")
        return { ok: true, data: { isRepo: true, repoRoot: payload?.repoPath, branch: "main" } };
      if (action === "status.get")
        return { ok: true, data: {
          repoRoot: payload?.repoPath, branch: "main", entries: [], ignoredEntries: [],
          localChanges: { changeListsEnabled: true, stagingAreaEnabled: false },
          changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default", isDefault: true, comment: "旧状态" }] },
        } };
      if (action === "changelist.updateData") {
        if (payload?.comment === "第一版") await firstSave;
        return { ok: true, data: {} };
      }
      if (action === "log.get")
        return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    /** 模拟用户在当前仓库输入提交草稿。 */
    const typeDraft = async (text: string): Promise<void> => {
      await act(async () => {
        const editor = host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input");
        expect(editor).not.toBeNull();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(editor, text);
        editor?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    /** 读取已发给主进程的草稿写入，区分等待中和真正开始的请求。 */
    const savedDrafts = (): Array<string | undefined> => call.mock.calls
      .filter(([request]) => request.action === "changelist.updateData")
      .map(([request]) => request.payload?.comment);
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/first-repo" active />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      await typeDraft("第一版");
      await act(async () => { root.render(<GitWorkbench repoPath="/second-repo" active />); });
      expect(savedDrafts()).toEqual(["第一版"]);
      await act(async () => { root.render(<GitWorkbench repoPath="/first-repo" active />); });
      expect(host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input")?.value).toBe("第一版");

      await typeDraft("第二版");
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(savedDrafts()).toEqual(["第一版"]);
      await act(async () => { releaseFirstSave(); });
      expect(savedDrafts()).toEqual(["第一版", "第二版"]);
      expect(host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input")?.value).toBe("第二版");
    } finally {
      releaseFirstSave();
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it.each([false, true])("恢复失败的草稿时只重试一次且保护别处的更新（冲突：%s）", async (changedElsewhere) => {
    const previousHost = window.host;
    let storedDraft = "磁盘旧稿";
    let attempts = 0;
    const call = vi.fn(async ({ action, payload }: {
      action: string;
      payload?: { repoPath?: string; comment?: string; expected?: { comment: string; data: null } };
    }) => {
      const repoRoot = payload?.repoPath;
      if (action === "repo.detect") return { ok: true, data: { isRepo: true, repoRoot, branch: "main" } };
      if (action === "status.get") return { ok: true, data: {
        repoRoot, branch: "main", entries: [], ignoredEntries: [],
        localChanges: { changeListsEnabled: true, stagingAreaEnabled: false },
        changeLists: { activeListId: "default", lists: [{
          id: "default", name: "Default", isDefault: true, comment: repoRoot === "/draft-repo" ? storedDraft : "",
        }] },
      } };
      if (action === "changelist.updateData") {
        attempts += 1;
        if (attempts === 1) return { ok: false, error: "暂时无法保存" };
        if (payload?.expected?.comment !== storedDraft) return { ok: false, error: "草稿已经在别处更新" };
        storedDraft = payload.comment || "";
        return { ok: true, data: {} };
      }
      if (action === "log.get") return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/draft-repo" active />); });
      const editor = host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input");
      expect(editor?.value).toBe("磁盘旧稿");
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(editor, "未保存的输入");
        editor?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { root.render(<GitWorkbench repoPath="/other-repo" active />); });
      expect(attempts).toBe(1);
      if (changedElsewhere) storedDraft = "别处的新稿";
      await act(async () => { root.render(<GitWorkbench repoPath="/draft-repo" active />); });
      expect(host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input")?.value).toBe("未保存的输入");
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
      expect(attempts).toBe(2);
      expect(storedDraft).toBe(changedElsewhere ? "别处的新稿" : "未保存的输入");
      if (!changedElsewhere) {
        await act(async () => { root.render(<GitWorkbench repoPath="/other-repo" active />); });
        storedDraft = "别处的新稿";
        await act(async () => { root.render(<GitWorkbench repoPath="/draft-repo" active />); });
        expect(host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input")?.value).toBe("别处的新稿");
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("切窗时首屏未读完，接管后应补读分支，不再卡在禁用的拉取按钮上", async () => {
    const previousHost = window.host;
    const repoRoot = "/resume-repo";
    const tabId = "resume-tab";
    const snapshot = { version: 1, tabId, repoRoot, repoPath: repoRoot, isRepo: true, capturedAt: Date.now() };
    const call = vi.fn(async ({ action }: { action: string }) => {
      if (action === "repo.detect") return { ok: true, data: { isRepo: true, repoRoot, branch: "main" } };
      if (action === "branch.popup") return { ok: true, data: {
        currentBranch: "main", remotes: [{ name: "origin" }],
        groups: { local: [], remote: [{ name: "origin/main" }], favorites: [], recent: [] },
      } };
      return { ok: false };
    });
    window.host = {
      gitFeature: { call }, utils: {},
      gitWorkbench: { snapshot: { get: async () => ({ ok: true, snapshot }), put: vi.fn() } },
    } as unknown as typeof window.host;
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => { root.render(<GitWorkbench repoPath={repoRoot} tabId={tabId} active />); });
      expect(call.mock.calls.filter(([request]) => request.action === "branch.popup")).toHaveLength(1);
      expect(host.querySelector<HTMLButtonElement>('button[title="拉取远端分支"]')?.disabled).toBe(false);
    } finally {
      await act(async () => root.unmount());
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("切换项目后应立即加载新仓库，并丢弃旧仓库的检测结果", async () => {
    const previousHost = window.host;
    let releaseDetect!: () => void;
    const detectReady = new Promise<void>((resolve) => { releaseDetect = resolve; });
    const call = vi.fn(async ({ action, payload }: { action: string; payload?: { repoPath?: string } }) => {
      if (action === "repo.detect") {
        if (payload?.repoPath === "/old-repo") await detectReady;
        return { ok: true, data: { isRepo: true, repoRoot: payload?.repoPath, branch: "main" } };
      }
      if (action === "log.get")
        return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/old-repo" active={true} />); });
      await act(async () => { root.render(<GitWorkbench repoPath="/new-repo" active={true} />); });
      // 旧检测仍未返回，新仓库也应开始刷新，不能被旧队列阻塞。
      expect(call.mock.calls.filter(([request]) => request.action === "repo.detect")).toHaveLength(2);
      await act(async () => { releaseDetect(); });
      const statusRequests = call.mock.calls.filter(([request]) => request.action === "status.get");
      expect(statusRequests.map(([request]) => request.payload?.repoPath)).toEqual(["/new-repo"]);
      expect(call.mock.calls.filter(([request]) => request.action === "repo.detect")).toHaveLength(2);
    } finally {
      releaseDetect();
      await act(async () => root.unmount());
      host.remove();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("推送只能提交当前预览，并忽略已关闭、被替代或切仓前的请求", async () => {
    const previousHost = window.host;
    const releasePreview: Array<(subject: string) => void> = [];
    const call = vi.fn(async ({ action, payload }: { action: string; payload?: { repoPath?: string } }) => {
      const repoRoot = payload?.repoPath;
      if (action === "repo.detect")
        return { ok: true, data: { isRepo: true, repoRoot, branch: "main" } };
      if (action === "status.get")
        return { ok: true, data: { repoRoot, branch: "main", entries: [], ignoredEntries: [] } };
      if (action === "log.get")
        return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      if (action === "push.preview" || action === "push.fetchTarget") {
        const subject = await new Promise<string>((resolve) => { releasePreview.push(resolve); });
        const hash = "a".repeat(40);
        return { ok: true, data: {
          branch: "main", remote: "origin", remoteBranch: "main", canPush: true, canFetchTarget: true,
          remoteState: "unknown", commitCount: 1, files: [],
          expectedTarget: { repoRoot, branch: "main", remote: "origin", remoteBranch: "main", sourceTip: hash },
          commits: [{ hash, shortHash: "aaaaaaa", subject, parents: [], files: [] }],
        } };
      }
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    /** 点击工作台工具栏或门户中的弹窗按钮，并等待界面更新。 */
    const click = async (button: HTMLButtonElement | null | undefined): Promise<void> => {
      expect(button).toBeDefined();
      expect(button).not.toBeNull();
      await act(async () => { button?.click(); });
    };
    const toolbar = 'button[title="推送到远端"]';
    const primary = 'button[data-cf-dialog-primary="true"]';
    const cancel = 'button[data-cf-dialog-cancel="true"]';
    const dialog = '[data-cf-dialog-content="true"]';
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/first-repo" active />); });
      await click(host.querySelector<HTMLButtonElement>(toolbar));
      await act(async () => { releasePreview[0]("最初的预览"); });
      expect(document.querySelector(dialog)?.textContent).toContain("最初的预览");
      const fetchButton = Array.from(document.querySelectorAll<HTMLButtonElement>(`${dialog} button`))
        .find((button) => button.textContent?.trim() === "获取远端并刷新预览");
      await click(fetchButton);
      const submit = document.querySelector<HTMLButtonElement>(`${dialog} ${primary}`);
      expect(submit?.disabled).toBe(true);
      await click(submit);
      expect(call.mock.calls.some(([request]) => request.action === "push.execute")).toBe(false);
      await click(document.querySelector<HTMLButtonElement>(`${dialog} ${cancel}`));
      await act(async () => { releasePreview[1]("关闭后的过期结果"); });
      expect(document.querySelector(dialog)).toBeNull();

      await click(host.querySelector<HTMLButtonElement>(toolbar));
      await click(host.querySelector<HTMLButtonElement>(toolbar));
      await act(async () => { releasePreview[3]("第二次打开的预览"); });
      await act(async () => { releasePreview[2]("第一次打开的过期结果"); });
      expect(document.querySelector(dialog)?.textContent).toContain("第二次打开的预览");
      expect(document.querySelector(dialog)?.textContent).not.toContain("第一次打开的过期结果");

      await click(host.querySelector<HTMLButtonElement>(toolbar));
      await act(async () => { root.render(<GitWorkbench repoPath="/second-repo" active />); });
      await click(host.querySelector<HTMLButtonElement>(toolbar));
      await act(async () => { releasePreview[5]("新仓库的预览"); });
      await act(async () => { releasePreview[4]("旧仓库的过期结果"); });
      expect(document.querySelector(dialog)?.textContent).toContain("新仓库的预览");
      expect(document.querySelector(dialog)?.textContent).not.toContain("旧仓库的过期结果");
    } finally {
      await act(async () => { releasePreview.forEach((resolve) => resolve("")); root.unmount(); });
      host.remove();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("新仓库加载期间，旧状态和日志返回不能触发预览或覆盖新界面", async () => {
    const previousHost = window.host;
    const releases: Array<() => void> = [];
    /** 分别控制旧状态、旧日志、新检测和新日志的返回顺序。 */
    const defer = (): Promise<void> => new Promise((resolve) => { releases.push(resolve); });
    const oldStatus = defer();
    const oldLog = defer();
    const newDetect = defer();
    const newLog = defer();
    const call = vi.fn(async ({ action, payload }: { action: string; payload?: { repoPath?: string } }) => {
      const old = payload?.repoPath === "/old-repo";
      if (action === "repo.detect") {
        if (!old) await newDetect;
        return { ok: true, data: { isRepo: true, repoRoot: payload?.repoPath, branch: "main" } };
      }
      if (action === "status.get") {
        if (old) await oldStatus;
        return { ok: true, data: {
          repoRoot: payload?.repoPath, branch: "main", ignoredEntries: [],
          entries: old ? [{
            path: "old-file.txt", x: " ", y: "M", staged: false, unstaged: true,
            untracked: false, ignored: false, renamed: false, deleted: false,
            statusText: "M", changeListId: "default",
          }] : [],
          changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default", isDefault: true }] },
        } };
      }
      if (action === "log.get") {
        await (old ? oldLog : newLog);
        return { ok: true, data: {
          items: old ? [{ hash: "a".repeat(40), shortHash: "aaaaaaa", subject: "过期的旧仓库日志", parents: [], refs: [] }] : [],
          nextCursor: 0, hasMore: false,
        } };
      }
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/old-repo" active={true} />); });
      await act(async () => { root.render(<GitWorkbench repoPath="/new-repo" active={true} />); });
      await act(async () => { releases[0](); releases[1](); });
      await act(async () => { releases[2](); });
      expect(call.mock.calls.filter(([request]) => request.action === "status.get")).toHaveLength(2);
      expect(call.mock.calls.some(([request]) => request.action === "diff.get")).toBe(false);
      expect(host.textContent).not.toContain("old-file.txt");
      expect(host.textContent).not.toContain("过期的旧仓库日志");
    } finally {
      await act(async () => { releases.forEach((release) => release()); });
      await act(async () => root.unmount());
      host.remove();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("空白区不加载编辑器，自动预览文件时才加载；状态较慢时只读取一次日志首屏", async () => {
    const previousHost = window.host;
    let releaseStatus!: () => void;
    const statusReady = new Promise<void>((resolve) => { releaseStatus = resolve; });
    const call = vi.fn(async ({ action }: { action: string }) => {
      if (action === "repo.detect")
        return { ok: true, data: { isRepo: true, repoRoot: "/repo", branch: "main" } };
      if (action === "status.get") {
        await statusReady;
        return { ok: true, data: {
          repoRoot: "/repo", branch: "main", ignoredEntries: [],
          entries: ["sample.txt", "zebra.txt"].map((path) => ({
            path, x: " ", y: "M", staged: false, unstaged: true,
            untracked: false, ignored: false, renamed: false, deleted: false,
            statusText: "M", changeListId: "default",
          })),
          changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default", isDefault: true }] },
        } };
      }
      if (action === "log.get")
        return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      if (action === "diff.get")
        return { ok: true, data: { path: "sample.txt", mode: "working", isBinary: false, leftText: "原文", rightText: "修改" } };
      return { ok: false, error: "测试未提供此数据" };
    });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    window.host = { gitFeature: { call }, utils: { showInFolder } } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    vi.useFakeTimers();
    try {
      await act(async () => {
        root.render(<GitWorkbench repoPath="/repo" active={true} />);
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(call.mock.calls.filter(([request]) => request.action === "log.get")).toHaveLength(1);
      expect(mocks.loadDiff).not.toHaveBeenCalled();
      expect(mocks.loadConflict).not.toHaveBeenCalled();
      expect(mocks.loadThreeWay).not.toHaveBeenCalled();
      expect(host.textContent).toContain("请选择变更文件以查看差异");
      await act(async () => { releaseStatus(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(call.mock.calls.filter(([request]) => request.action === "log.get")).toHaveLength(1);
      // 沿用已有的首文件自动预览行为；真正有比对内容后才应加载编辑器。
      expect(call.mock.calls.some(([request]) => request.action === "diff.get")).toBe(true);
      expect(mocks.loadDiff).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[data-testid="loaded-diff"]')).not.toBeNull();
      const sampleRow = host.querySelector('[data-testid^="commit-node-"][title="sample.txt"]');
      const zebraRow = host.querySelector('[data-testid^="commit-node-"][title="zebra.txt"]');
      for (const [row, ctrlKey] of [[sampleRow, false], [zebraRow, true]] as const)
        await act(async () => { row?.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey })); });
      expect(host.querySelectorAll('[data-testid^="commit-node-"].cf-git-row-selected')).toHaveLength(2);
      await act(async () => { zebraRow?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
      const locationButton = Array.from(document.querySelectorAll<HTMLButtonElement>(".cf-git-menu-item"))
        .find((button) => button.textContent?.trim() === "打开文件所在位置");
      expect(locationButton).toBeDefined();
      await act(async () => { locationButton?.click(); });
      expect(showInFolder).toHaveBeenCalledWith("/repo/zebra.txt");
      const groupRow = host.querySelector('[data-testid^="commit-group-"]');
      expect(groupRow).not.toBeNull();
      await act(async () => { groupRow?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
      expect(document.querySelector('[data-action-group="ChangesViewPopupMenuShared"]')?.textContent)
        .not.toContain("打开文件所在位置");
    } finally {
      releaseStatus();
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("提交与搁置切换时跟随当前选区，忽略较晚返回的旧差异", async () => {
    const previousHost = window.host;
    const pending: Array<() => void> = [];
    /** 暂停几个差异请求，控制返回顺序。 */
    const defer = (): Promise<void> => new Promise((resolve) => { pending.push(resolve); });
    const workingDiff = defer();
    const shelfDiff = defer();
    const standaloneDiff = defer();
    const workPath = "working.txt";
    const shelfPaths = ["first.txt", "second.txt"];
    const shelfRef = "shelf@{1}";
    let workingRequests = 0;
    let firstShelfRequests = 0;
    const call = vi.fn(async ({ action, payload }: { action: string; payload?: { path?: string; mode?: string; shelfRef?: string } }) => {
      if (action === "repo.detect")
        return { ok: true, data: { isRepo: true, repoRoot: "/repo", branch: "main" } };
      if (action === "status.get") return { ok: true, data: {
        repoRoot: "/repo", branch: "main", ignoredEntries: [],
        entries: [{
          path: workPath, x: " ", y: "M", staged: false, unstaged: true,
          untracked: false, ignored: false, renamed: false, deleted: false,
          statusText: "M", changeListId: "default",
        }],
        changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default", isDefault: true }] },
      } };
      if (action === "log.get") return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      if (action === "shelf.list") return { ok: true, data: { items: [{
        ref: shelfRef, repoRoot: "/repo", repoRoots: ["/repo"], message: "示例补丁", displayName: "示例补丁",
        createdAt: "2026-03-26T10:00:00.000Z", source: "manual", saveChangesPolicy: "shelve", state: "saved",
        hasIndexPatch: false, hasWorktreePatch: true, hasUntrackedFiles: false, paths: shelfPaths,
      }] } };
      if (action === "diff.get") {
        const { path, mode } = payload || {};
        if (mode === "working" && ++workingRequests === 1) await workingDiff;
        if (mode === "shelf" && path === shelfPaths[0]) {
          firstShelfRequests += 1;
          if (firstShelfRequests === 2) await shelfDiff;
          if (firstShelfRequests === 4) await standaloneDiff;
        }
        return { ok: true, data: { path, mode, isBinary: false, leftText: "原文", rightText: "修改" } };
      }
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    /** 点击左侧标签，避免命中同名提交按钮。 */
    const selectTab = (label: string): void => {
      Array.from(host.querySelectorAll<HTMLButtonElement>("button[data-state]"))
        .find((button) => button.textContent?.trim() === label)!.click();
    };
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/repo" active={true} />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(workingRequests).toBe(1);

      await act(async () => { selectTab("搁置"); });
      const preview = host.querySelector(".cf-git-diff-panel")!;
      expect(preview.textContent).toContain(shelfPaths[0]);
      expect(preview.textContent).toContain("1/2");
      expect(preview.querySelector('button[title="在更改中定位"]')).toBeNull();
      expect(call).toHaveBeenCalledWith(expect.objectContaining({
        action: "diff.get", payload: expect.objectContaining({ mode: "shelf", shelfRef, path: shelfPaths[0] }),
      }));

      for (const path of shelfPaths)
        await act(async () => { host.querySelector<HTMLButtonElement>(`button[title="${path}"]`)!.click(); });
      expect(firstShelfRequests).toBe(2);
      expect(preview.textContent).toContain(shelfPaths[1]);
      await act(async () => { pending.slice(0, 2).forEach((release) => release()); });
      expect(preview.textContent).toContain(shelfPaths[1]);
      expect(preview.textContent).not.toContain(shelfPaths[0]);
      expect(preview.textContent).not.toContain(workPath);

      await act(async () => { selectTab("提交"); });
      expect(preview.textContent).toContain(workPath);
      expect(preview.textContent).not.toContain(shelfPaths[1]);

      await act(async () => { selectTab("搁置"); });
      await act(async () => { host.querySelector<HTMLButtonElement>(`button[title="${shelfPaths[0]}"]`)!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      const standaloneAction = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-action-group="shelf-browser"] button'))
        .find((button) => button.textContent?.trim() === "在新标签页中显示差异");
      expect(standaloneAction).toBeDefined();
      await act(async () => { standaloneAction?.click(); });
      expect(firstShelfRequests).toBe(4);
      await act(async () => { pending[2](); });
      expect(host.querySelector('button[title="退出全屏 Diff"]')).not.toBeNull();
      expect(host.querySelector(".cf-git-diff-panel-fullscreen")?.textContent).toContain(shelfPaths[0]);
    } finally {
      pending.forEach((release) => release());
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it.each(["继续输入", "切换活动列表", "切换仓库", "清空请求等待期间输入", "原草稿未变"])("提交成功只清理原稿：%s", async (scenario) => {
    const previousHost = window.host;
    let releaseCommit!: () => void;
    let releaseClear!: () => void;
    const commitReady = new Promise<void>((resolve) => { releaseCommit = resolve; });
    const clearReady = new Promise<void>((resolve) => { releaseClear = resolve; });
    const drafts = new Map([["/commit-repo", "本次提交"], ["/next-repo", "另一个草稿"]]);
    let activeListId = "default";
    const call = vi.fn(async ({ action, payload }: { action: string; payload?: { repoPath?: string; id?: string; comment?: string; message?: string } }) => {
      const repo = payload?.repoPath || "";
      if (action === "repo.detect") return { ok: true, data: { isRepo: true, repoRoot: repo, branch: "main" } };
      if (action === "status.get") return { ok: true, data: {
        repoRoot: repo, branch: "main", ignoredEntries: [], defaultCommitAuthor: "Test <test@example.com>",
        entries: [{ path: "sample.txt", x: " ", y: "M", staged: false, unstaged: true, untracked: false,
          ignored: false, renamed: false, deleted: false, statusText: "M", changeListId: "default" }],
        localChanges: { changeListsEnabled: true, stagingAreaEnabled: false },
        changeLists: { activeListId, lists: [
          { id: "default", name: "Default", isDefault: activeListId === "default", comment: drafts.get(repo) },
          { id: "next", name: "下一列表", isDefault: activeListId === "next", comment: "另一列表草稿" },
        ] },
      } };
      if (action === "commit.create") {
        await commitReady;
        return { ok: true, data: { commitHash: "a".repeat(40) } };
      }
      if (action === "changelist.updateData") {
        if (payload?.comment === "") await clearReady;
        drafts.set(repo, payload?.comment || "");
        return { ok: true, data: {} };
      }
      if (action === "changelist.setActive") {
        activeListId = payload?.id || "default";
        return { ok: true, data: {} };
      }
      if (action === "log.get") return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    /** 在当前编辑器输入下一次提交的草稿。 */
    const enterNextDraftAsync = async (): Promise<void> => {
      const editor = host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input");
      expect(editor).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(editor, "下一次提交");
        editor?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/commit-repo" active />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      const checkbox = host.querySelector<HTMLInputElement>('[data-testid^="commit-node-"][title="sample.txt"] input[type="checkbox"]');
      expect(checkbox).not.toBeNull();
      if (!checkbox?.checked) await act(async () => { checkbox?.click(); });
      const editor = host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input");
      const footer = editor?.closest(".cf-git-pane-footer");
      const commit = Array.from(footer?.querySelectorAll("button") || []).find((button) => /^(全部提交|提交)$/.test(button.textContent?.trim() || ""));
      expect(commit?.disabled).toBe(false);
      expect(editor?.value).toBe("本次提交");
      await act(async () => { commit?.click(); });
      expect(call.mock.calls.find(([request]) => request.action === "commit.create")?.[0], host.textContent || "")
        .toMatchObject({ payload: { message: "本次提交" } });

      if (scenario === "继续输入") await enterNextDraftAsync();
      if (scenario === "切换仓库") await act(async () => { root.render(<GitWorkbench repoPath="/next-repo" active />); });
      if (scenario === "切换活动列表") {
        const group = host.querySelector('[data-testid="commit-group-cl:next"]');
        expect(group).not.toBeNull();
        await act(async () => { group?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
        const activate = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes("设为活动更改列表"));
        expect(activate).toBeDefined();
        await act(async () => { activate?.click(); await vi.advanceTimersByTimeAsync(300); });
        expect(activeListId).toBe("next");
      }
      await act(async () => { releaseCommit(); });
      if (scenario === "清空请求等待期间输入") {
        expect(call.mock.calls.some(([request]) => request.action === "changelist.updateData" && request.payload?.comment === "")).toBe(true);
        await enterNextDraftAsync();
        await act(async () => { await vi.advanceTimersByTimeAsync(300); });
        expect(drafts.get("/commit-repo")).toBe("本次提交");
      }
      await act(async () => { releaseClear(); await vi.advanceTimersByTimeAsync(300); });
      const expected = scenario === "原草稿未变" ? "" : scenario === "切换仓库" ? "另一个草稿"
        : scenario === "切换活动列表" ? "另一列表草稿" : "下一次提交";
      const currentRepo = scenario === "切换仓库" ? "/next-repo" : "/commit-repo";
      expect(host.querySelector<HTMLTextAreaElement>("textarea.cf-git-editor-input")?.value).toBe(expected);
      expect(drafts.get(currentRepo)).toBe(scenario === "切换活动列表" ? "本次提交" : expected);
    } finally {
      releaseCommit();
      releaseClear();
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("状态读取失败时显示错误并保留上次列表，刷新成功后恢复", async () => {
    const previousHost = window.host;
    let statusFails = true;
    let entries = [{
      path: "sample.txt", x: " ", y: "M", staged: false, unstaged: true,
      untracked: false, ignored: false, renamed: false, deleted: false,
      statusText: "M", changeListId: "default",
    }];
    const call = vi.fn(async ({ action }: { action: string }) => {
      if (action === "repo.detect") return { ok: true, data: { isRepo: true, repoRoot: "/repo", branch: "main" } };
      if (action === "status.get") return statusFails
        ? { ok: false, error: "状态读取超时" }
        : { ok: true, data: {
          repoRoot: "/repo", branch: "main", entries, ignoredEntries: [],
          changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default", isDefault: true }] },
        } };
      if (action === "log.get") return { ok: true, data: { items: [], hasMore: false } };
      return { ok: false };
    });
    window.host = { gitFeature: { call } } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/repo" active />); });
      const refreshButton = host.querySelector<HTMLButtonElement>('button[title="刷新"]')!;
      const rowSelector = '[data-testid^="commit-node-"][title="sample.txt"]';
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("状态读取超时");
      expect(host.textContent).not.toContain("暂无可提交的变更");

      statusFails = false;
      await act(async () => { refreshButton.click(); });
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.querySelector(rowSelector)).not.toBeNull();

      statusFails = true;
      await act(async () => { refreshButton.click(); });
      expect(host.querySelector('[role="alert"]')?.textContent).toBe("状态读取超时");
      expect(host.querySelector(rowSelector)).not.toBeNull();

      statusFails = false;
      entries = [];
      await act(async () => { refreshButton.click(); });
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.querySelector(rowSelector)).toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it.each([["drafts", false], ["src", true]] as const)("从 %s 目录打开回滚窗口时只勾选选中的已跟踪文件", async (folder, tracked) => {
    const previousHost = window.host;
    let files = ["src/changed.ts", "sibling.ts", "drafts/new.ts"];
    const call = vi.fn(async ({ action }: { action: string }) => {
      if (action === "repo.detect") return { ok: true, data: { isRepo: true, repoRoot: "/repo", branch: "main" } };
      if (action === "status.get") return { ok: true, data: {
        repoRoot: "/repo", entries: files.map((path) => ({
          path, x: " ", y: "M", unstaged: true, untracked: path.startsWith("drafts/"), changeListId: "other",
        })), ignoredEntries: [],
        localChanges: { changeListsEnabled: true, stagingAreaEnabled: false },
        changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default" }, { id: "other", name: "Other" }] },
      } };
      if (action === "log.get") return { ok: true, data: { items: [], hasMore: false } };
      return { ok: false };
    });
    window.host = { gitFeature: { call } } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/repo" active />); });
      const row = host.querySelector<HTMLElement>(`[data-testid^="commit-node-"][title="${folder}"]`);
      expect(row).not.toBeNull();
      await act(async () => { row!.click(); });
      const toolbar = host.querySelector<HTMLButtonElement>('button[title="回滚 Ctrl+Alt+Z"]');
      expect(toolbar?.disabled).toBe(false);
      if (tracked) {
        await act(async () => { toolbar!.click(); });
      } else {
        await act(async () => { row!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })); });
        const rollback = Array.from(document.querySelectorAll<HTMLButtonElement>(".cf-git-menu-item"))
          .find((button) => button.textContent?.includes("回滚"));
        expect(rollback?.disabled).toBe(false);
        await act(async () => { rollback!.click(); });
      }
      const dialog = document.querySelector<HTMLElement>('[data-cf-dialog-content="true"]')!;
      expect(dialog.textContent).toContain("changed.ts");
      expect(dialog.textContent).toContain("sibling.ts");
      expect(dialog.textContent).not.toContain("new.ts");
      const submit = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent === "回滚所选更改");
      expect(submit?.disabled).toBe(!tracked);
      expect(dialog.querySelectorAll('input:checked').length > 0).toBe(tracked);

      files = ["replacement.ts", "sibling.ts", "drafts/new.ts"];
      await act(async () => { dialog.querySelector<HTMLButtonElement>('button[title="刷新"]')!.click(); });
      expect(dialog.textContent).toContain("replacement.ts");
      expect(dialog.textContent).not.toContain("changed.ts");
      expect(dialog.querySelectorAll('input:checked')).toHaveLength(0);
      expect(submit?.disabled).toBe(true);
      expect(call.mock.calls.some(([request]) => request.action === "changes.rollback")).toBe(false);
      const replacement = Array.from(dialog.querySelectorAll("button")).find((button) => button.textContent?.trim() === "replacement.ts");
      const checkbox = replacement?.parentElement?.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(checkbox).toBeTruthy();
      await act(async () => { checkbox!.click(); });
      await act(async () => { submit!.click(); });
      expect(call.mock.calls.filter(([request]) => request.action === "changes.rollback"))
        .toEqual([[expect.objectContaining({ payload: expect.objectContaining({ files: ["replacement.ts"] }) })]]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("未跟踪目录按 Del 使用当前选区，确认后才删除目录", async () => {
    const previousHost = window.host;
    const repoRoot = "/example-repo";
    let paths = ["drafts/a.txt", "drafts/b.txt", "keep.txt"];
    const call = vi.fn(async ({ action }: { action: string }) => {
      if (action === "repo.detect") return { ok: true, data: { isRepo: true, repoRoot, branch: "main" } };
      if (action === "status.get") return { ok: true, data: {
        repoRoot, ignoredEntries: [], entries: paths.map((path) => ({
          path, x: "?", y: "?", staged: false, unstaged: true, untracked: true, changeListId: "default",
        })), changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default" }] },
      } };
      if (action === "log.get") return { ok: true, data: { items: [], hasMore: false } };
      if (action === "changes.delete") {
        paths = ["keep.txt"];
        return { ok: true };
      }
      return { ok: false };
    });
    window.host = { gitFeature: { call } } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    /** 在指定控件发送删除键，模拟普通按键、组合键和长按。 */
    const pressDelete = async (target: Element, options: KeyboardEventInit = {}) => {
      await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, ...options })); });
    };
    try {
      await act(async () => { root.render(<GitWorkbench repoPath={repoRoot} active />); });
      const tree = host.querySelector('[data-testid="commit-tree-scroll"]')!;
      const expand = tree.querySelector<HTMLButtonElement>('[data-testid="commit-group-special:unversioned"] button[title="展开分组"]');
      if (expand) await act(async () => { expand.click(); });
      const folder = tree.querySelector<HTMLElement>('[title="drafts"][data-testid^="commit-node-"]')!;
      expect(folder, tree.textContent || "").not.toBeNull();
      await act(async () => { folder.click(); });
      await pressDelete(host.querySelector("textarea")!);
      await pressDelete(tree, { shiftKey: true });
      await pressDelete(tree, { repeat: true });
      expect(document.querySelector('[data-testid="action-dialog-submit"]')).toBeNull();
      await pressDelete(tree);
      expect(document.querySelector('[data-cf-dialog-content="true"]')?.textContent).toContain("确定删除所选文件夹 'drafts' 吗？");
      await pressDelete(tree);
      await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="action-dialog-cancel"]')!.click(); });
      expect(call.mock.calls.filter(([request]) => request.action === "changes.delete")).toHaveLength(0);
      await pressDelete(tree);
      await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="action-dialog-submit"]')!.click(); });
      expect(call.mock.calls.filter(([request]) => request.action === "changes.delete"))
        .toEqual([[expect.objectContaining({ payload: expect.objectContaining({ repoPath: repoRoot, deleteTargets: ["drafts"] }) })]]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      window.host = previousHost;
      localStorage.clear();
    }
  });

  it("提交面板和提交详情支持 Alt 展开与收起下级目录，普通点击保留下级状态", async () => {
    const previousHost = window.host;
    const files = ["src/root.ts", "src/nested/child.ts", "other/sibling.ts"].map((path) => ({ path, status: "M" }));
    const commit = {
      hash: "abc1234", shortHash: "abc1234", parents: [], subject: "目录树测试",
      authorName: "Author", authorEmail: "author@example.com", authorDate: "2025-01-01", decorations: "",
    };
    const call = vi.fn(async ({ action }: { action: string }) => {
      if (action === "repo.detect")
        return { ok: true, data: { isRepo: true, repoRoot: "/tree-example", branch: "main" } };
      if (action === "status.get")
        return { ok: true, data: {
          repoRoot: "/tree-example", branch: "main", ignoredEntries: [],
          entries: files.map(({ path }) => ({
            path, x: " ", y: "M", staged: false, unstaged: true, changeListId: "default",
          })),
          changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default", isDefault: true }] },
        } };
      if (action === "log.get")
        return { ok: true, data: { items: [commit], nextCursor: 0, hasMore: false } };
      if (action === "log.details")
        return { ok: true, data: { mode: "single", detail: {
          ...commit, body: "", files, lineStats: { additions: 0, deletions: 0 }, branches: [], tags: [],
        } } };
      return { ok: false, error: "测试未提供此数据" };
    });
    window.host = { gitFeature: { call } } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    /** 派发一次真实的点击事件，让面板自行读取 Alt 修饰键。 */
    const click = async (selector: string, altKey = false): Promise<void> => {
      const target = host.querySelector(selector);
      expect(target).not.toBeNull();
      await act(async () => { target?.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey })); });
    };
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(<GitWorkbench repoPath="/tree-example" active />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      await click('[data-log-hash="abc1234"]');
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      for (const [toggle, child, sibling] of [
        ['[data-testid^="commit-node-"][title="src"] [data-tree-toggle="node"]', '[data-testid^="commit-node-"][title="child.ts"]', '[data-testid^="commit-node-"][title="sibling.ts"]'],
        ['button.cf-git-tree-row:has(span[title="src"]) span:is([title="收起"], [title="展开"])', 'button.cf-git-tree-row span[title="child.ts"]', 'button.cf-git-tree-row span[title="sibling.ts"]'],
      ]) {
        expect(host.querySelector(child)).not.toBeNull();
        await click(toggle, true);
        await click(toggle);
        expect(host.querySelector(child)).toBeNull();
        expect(host.querySelector(sibling)).not.toBeNull();
        await click(toggle, true);
        await click(toggle, true);
        expect(host.querySelector(child)).not.toBeNull();
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });
});

describe("Git 工作台变基拉取", () => {
  beforeAll(async () => {
    await i18next.init({ lng: "zh", resources: { zh: { git: {} } } });
  });

  it.each([
    { scenario: "恢复搁置时出现冲突", hasConflict: true },
    { scenario: "恢复搁置失败但没有冲突", hasConflict: false },
  ])("$scenario 时区分分支更新和本地改动恢复", async ({ hasConflict }) => {
    const previousHost = window.host;
    const repoRoot = "/pull-repo";
    const conflictPath = "conflict.txt";
    const conflictTitle = "恢复已保存改动时发现冲突";
    const restoreMessage = hasConflict ? "恢复本地改动时检测到冲突" : "本地改动未恢复，搁置记录已保留";
    const savedChangesLabel = "查看搁置记录";
    const labels = { base: "基础版本", ours: "已保存改动", theirs: "更新后的版本", working: "结果" };
    const conflictEntry = {
      path: conflictPath, fileName: conflictPath, directoryPath: "", conflictState: "unresolved",
      reverseSides: true, canOpenMerge: true, canOpenFile: true, oursState: "modified", theirsState: "modified",
      base: { label: labels.base, available: true }, ours: { label: labels.ours, available: true },
      theirs: { label: labels.theirs, available: true }, working: { label: labels.working, available: true },
    };
    let pulled = false;
    let finishPull!: () => void;
    const pullReady = new Promise<void>((resolve) => { finishPull = resolve; });
    let releaseReads!: () => void;
    const readsReady = new Promise<void>((resolve) => { releaseReads = resolve; });
    const listeners = new Set<(event: unknown) => void>();
    const call = vi.fn(async ({ action, requestId, payload }: { action: string; requestId: number; payload?: Record<string, unknown> }) => {
      if (action === "repo.detect") return { ok: true, data: { isRepo: true, repoRoot, branch: "main" } };
      if (action === "branch.popup") {
        const data = {
          repoRoot, selectedRepoRoot: repoRoot, currentBranch: "main",
          remotes: [{ name: "origin" }],
          groups: { local: [{ name: "main", upstream: "origin/main" }], remote: [{ name: "origin/main" }], favorites: [], recent: [] },
        };
        if (payload?.preview) {
          for (const listener of listeners) listener({ action, requestId, branchPopup: data });
        }
        await readsReady;
        return { ok: true, data };
      }
      if (action === "status.get" || action === "shelf.list") await readsReady;
      if (action === "status.get") return { ok: true, data: {
        repoRoot, branch: "main", operationState: "normal", ignoredEntries: [],
        entries: pulled && hasConflict ? [{
          path: conflictPath, x: "U", y: "U", staged: false, unstaged: true, untracked: false, ignored: false,
          renamed: false, deleted: false, statusText: "UU", conflictState: "conflict", changeListId: "default",
        }] : [],
        changeLists: { activeListId: "default", lists: [{ id: "default", name: "Default", isDefault: true }] },
      } };
      if (action === "log.get") return { ok: true, data: { items: [], nextCursor: 0, hasMore: false } };
      if (action === "pull.options.get") return { ok: true, data: {
        options: { pull: { mode: "rebase", options: [] } },
        pullCapabilities: { noVerify: false },
      } };
      if (action === "update.options.set") return { ok: true };
      if (action === "branch.action") {
        pulled = true;
        if (!hasConflict) await pullReady;
        return { ok: true, data: {
          method: "rebase", upstream: "origin/main", shouldRefresh: true,
          preservingState: {
            status: "restore-failed", saveChangesPolicy: "shelve", message: restoreMessage,
            savedChangesAction: {
              kind: "open-saved-changes", label: savedChangesLabel, repoRoot,
              payload: { saveChangesPolicy: "shelve", ref: "saved-changes" },
            },
            conflictResolverDialog: hasConflict
              ? { title: conflictTitle, description: restoreMessage, repoRoot, reverseMerge: true }
              : undefined,
          },
        } };
      }
      if (action === "changes.conflictResolver.get") return { ok: true, data: {
        reverseSides: true, labels, entries: [conflictEntry], unresolvedEntries: [conflictEntry], resolvedEntries: [],
        unresolvedCount: 1, resolvedCount: 0,
      } };
      return { ok: false, error: "测试未提供此数据" };
    });
    /** 在首轮远端查询结束前推送本地分支信息。 */
    const onProgress = (listener: (event: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    window.host = { gitFeature: { call, onProgress }, utils: {} } as unknown as typeof window.host;
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    vi.useFakeTimers();
    try {
      await act(async () => { root.render(<GitWorkbench repoPath={repoRoot} active />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      const pull = host.querySelector<HTMLButtonElement>('button[title="拉取远端分支"]');
      expect(pull?.disabled).toBe(false);
      await act(async () => { pull?.click(); });
      const submit = document.querySelector<HTMLButtonElement>('[data-testid="git-pull-submit"]');
      expect(submit?.disabled).toBe(false);
      expect(call).toHaveBeenCalledWith(expect.objectContaining({
        action: "pull.options.get", payload: { repoPath: repoRoot },
      }));
      await act(async () => { submit?.click(); });
      expect(pulled).toBe(true);
      await act(async () => { releaseReads(); });
      if (!hasConflict) {
        await act(async () => { root.render(<GitWorkbench repoPath={repoRoot} active={false} />); });
        await act(async () => { finishPull(); });
        expect(call.mock.calls.filter(([request]) => request.action === "repo.detect")).toHaveLength(1);
        const pullRequest = call.mock.calls.find(([request]) => request.action === "branch.action")![0];
        expect(call).not.toHaveBeenCalledWith(expect.objectContaining({
          action: "request.cancel", payload: expect.objectContaining({ targetRequestId: pullRequest.requestId }),
        }));
        await act(async () => { root.render(<GitWorkbench repoPath={repoRoot} active />); });
        expect(call.mock.calls.filter(([request]) => request.action === "repo.detect")).toHaveLength(2);
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });

      expect(call).toHaveBeenCalledWith(expect.objectContaining({
        action: "branch.action",
        payload: expect.objectContaining({ action: "pullRemote", ref: "origin/main", mode: "rebase", repoPath: repoRoot }),
      }));
      const resolverCalls = call.mock.calls.filter(([request]) => request.action === "changes.conflictResolver.get");
      const dialog = document.querySelector('[data-cf-dialog-content="true"]');
      if (hasConflict) {
        expect(dialog?.textContent).toContain(conflictTitle);
        expect(resolverCalls).toContainEqual([expect.objectContaining({
          payload: expect.objectContaining({ repoPath: repoRoot, paths: [conflictPath], reverse: true }),
        })]);
      } else {
        expect(dialog).toBeNull();
        expect(resolverCalls).toHaveLength(0);
        expect(host.textContent).not.toContain("当前没有可处理的冲突文件");
      }
      const notice = host.querySelector(".cf-git-banner-warn");
      expect(notice?.textContent).toContain("已通过");
      expect(notice?.textContent).toContain(hasConflict ? "恢复本地改动时发生冲突" : restoreMessage);
      expect(Array.from(notice?.querySelectorAll("button") || []).some((button) => button.textContent === savedChangesLabel)).toBe(true);
    } finally {
      releaseReads();
      finishPull();
      await act(async () => root.unmount());
      host.remove();
      vi.useRealTimers();
      window.host = previousHost;
      localStorage.clear();
    }
  });
});
