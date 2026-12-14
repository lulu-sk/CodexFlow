// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { createConsoleInputStore } from "./console-input-store";
import { isTabOwnedByWindow } from "./tab-window";
import { clearRendererDraftRecovery, loadRendererDraftRecovery, loadSavedInputs, saveRendererDraftRecovery, serializeRecoveryPathChips } from "./renderer-draft-recovery";
import { projectPathKey } from "./project-identity";

/** 提取应用真实保存订阅，验证去掉全局输入状态后仍可恢复草稿。 */
function readRecoveryEffect(): string {
  const source = readFileSync("web/src/App.tsx", "utf8");
  const file = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let result = "";
  /** 仅获取持久化 effect（副作用）的回调，不重写业务逻辑。 */
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "useEffect") {
      const callback = node.arguments[0];
      if (callback && callback.getText(file).includes("inputValuesByTabRef.subscribe(scheduleSave)")) {
        result = callback.getText(file);
        return;
      }
    }
    if (!result) ts.forEachChild(node, visit);
  }
  visit(file);
  if (!result) throw new Error("未找到输入恢复订阅");
  return ts.transpileModule(`const effect = ${result};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

it("不刷新应用也会合并保存最新草稿，清空后删除恢复记录，卸载后停止订阅", () => {
  vi.useFakeTimers();
  const store = createConsoleInputStore({ draftByTab: {}, chipsByTab: {} });
  const save = vi.fn(saveRendererDraftRecovery);
  const clear = vi.fn(clearRendererDraftRecovery);
  const deps = {
    appBootId: "test-boot",
    draftArchiveFailed: false,
    currentWindowId: "main",
    isTabOwnedByWindow,
    projectPathKey,
    projectsById: new Map([["project", { wslPath: "/example" }]]),
    flushDraftsRef: { current: null },
    worktreeCreatePrefsPersistTimersRef: { current: {} },
    inputValuesByTabRef: store,
    rendererDraftRecoverySaveTimerRef: { current: null },
    tabsByProject: { project: [{ id: "example", providerId: "codex", name: "示例" }, { id: "shell", providerId: "terminal" }, { id: "third", providerId: "custom" }] },
    worktreeCreateDraftByRepoIdRef: { current: {} },
    serializeRecoveryPathChips,
    saveRendererDraftRecovery: save,
    clearRendererDraftRecovery: clear,
  };
  const createEffect = new Function(...Object.keys(deps), `${readRecoveryEffect()}\nreturn effect;`);
  const effect = createEffect(...Object.values(deps)) as () => () => void;
  const cleanup = effect();
  store.setDraftByTab({ example: "第一段" });
  vi.advanceTimersByTime(100);
  store.setDraftByTab({ example: "最新草稿" });
  vi.advanceTimersByTime(219);
  expect(save).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ tabInputsByTab: { example: { draft: "最新草稿", chips: [], projectId: "project", projectPath: "/example", tabName: "示例" } } }));
  store.setDraftByTab({});
  vi.advanceTimersByTime(220);
  expect(clear).toHaveBeenCalledTimes(1);
  store.setDraftByTab({ example: "退出前的最后一笔", shell: "命令", third: "自定义" });
  const image = { winPath: "/example/image.png", type: "image/png", fromPaste: true };
  store.setChipsByTab({ third: [{ ...image, id: "image", previewUrl: "", size: 0, blob: new Blob() }] });
  window.dispatchEvent(new Event("pagehide"));
  cleanup();
  expect(loadRendererDraftRecovery({ currentBootId: "next-boot" })).toBeNull();
  expect(loadSavedInputs()).toMatchObject([
    { id: "example", draft: "退出前的最后一笔", projectPath: "/example", tabName: "示例" },
    { id: "shell", draft: "命令", projectPath: "/example" },
    { id: "third", draft: "自定义", projectPath: "/example", chips: [image] },
  ]);
  store.setDraftByTab({ example: "卸载后的变化" });
  vi.advanceTimersByTime(1000);
  expect(save).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);

  // 旧草稿未转存时，启动空页面、编辑和退出都不能写入旧快照。
  const blocked = createEffect(...Object.values({ ...deps, draftArchiveFailed: true }));
  expect(blocked()).toBeUndefined();
  store.setDraftByTab({});
  vi.advanceTimersByTime(220);
  window.dispatchEvent(new Event("pagehide"));
  expect(clear).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledTimes(2);
});
