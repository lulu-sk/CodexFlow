// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import { readFileSync } from "node:fs";
import React, { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type Tab = { id: string; windowId: string; providerId?: string; engineExitCode?: number };
type TabsByProject = Record<string, Tab[]>;
const roots: Root[] = [];

/** 提取应用真实的终端副作用及其依赖数组。 */
function readConsoleEffects(): string {
  const source = readFileSync("web/src/App.tsx", "utf8");
  const file = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = ["restoreConsoleAfterHistory", "reconcileConsolePtyBindings", "observePtyExit"];
  let result = "";
  /** 只定位目标副作用，测试直接执行生产代码。 */
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && node.expression.getText(file) === "useEffect") {
      const callback = node.arguments[0];
      if (callback && ts.isFunctionExpression(callback) && names.includes(callback.name?.text || "")) {
        result += source.slice(node.getStart(file), node.getEnd()) + ";\n";
        return;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!result)
    throw new Error("未找到应用终端同步副作用");
  return ts.transpileModule(result, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

const effectSource = readConsoleEffects();

/** 在真实 React 生命周期中执行应用副作用，观察终端关闭和绑定清理。 */
function createHarness(tabsByProject: TabsByProject, ptyByTab: Record<string, string>) {
  const close = vi.fn();
  const onExit = vi.fn();
  window.host = { pty: { close, onExit } } as any;
  const deps = {
    useEffect,
    centerMode: "console", activeTabId: "first", previousCenterMode: { current: "console" },
    closeConsoleMenus: vi.fn(), dumpOverlayDiagnostics: vi.fn(), scheduleFocusForTab: vi.fn(),
    tabsByProject,
    tabsByProjectRef: { current: tabsByProject },
    setTabsByProject: vi.fn(),
    resolveHistoryTabLookupContext: (id: string) => ({ projectId: "project", tab: tabsByProject.project.find(tab => tab.id === id) }),
    isBuiltInSessionProviderId: (id: string) => id === "codex",
    clearHistoryBindingRetry: vi.fn(),
    clearTerminalHistoryLookup: vi.fn(),
    historyActiveTurnStartedAtByTabRef: { current: {} },
    clearPendingOscCompletion: vi.fn(),
    cancelAgentTurnTimer: vi.fn(),
    ptyByTab,
    currentWindowId: "main",
    inputHeightByTabRef: { current: new Map<string, number>() },
    isTabOwnedByWindow: (tab: Tab, windowId: string) => tab.windowId === windowId,
    ptyByTabRef: { current: { ...ptyByTab } },
    ptyAliveRef: { current: Object.fromEntries(Object.keys(ptyByTab).map((id) => [id, true])) },
    tabExecEnvByTabRef: { current: Object.fromEntries(Object.keys(ptyByTab).map((id) => [id, { terminal: "pwsh" }])) },
    geminiWindowsEditorReadyByTabRef: { current: {} },
    geminiWslEditorReadyByTabRef: { current: {} },
    geminiExternalEditorShortcutByTabRef: { current: {} },
    scheduleHydratedPtyBindings: vi.fn(),
    unregisterPtyListener: vi.fn(),
    clearPendingForTab: vi.fn(),
    unregisterTabProject: vi.fn(),
    tm: { disposeTab: vi.fn(), isPtyBound: vi.fn(() => false) },
    ptyToTabRef: { current: Object.fromEntries(Object.entries(ptyByTab).map(([tabId, ptyId]) => [ptyId, tabId])) },
    ptyListenersRef: { current: Object.fromEntries(Object.values(ptyByTab).map((ptyId) => [ptyId, vi.fn()])) },
    setPtyByTab: (update: (value: Record<string, string>) => Record<string, string>) => {
      deps.ptyByTab = update(deps.ptyByTab);
    },
    setPtyAlive: vi.fn(),
  };
  const runEffect = new Function(...Object.keys(deps), effectSource);
  /** 让 React 根据生产依赖数组决定何时执行同步。 */
  function BindingHarness() {
    runEffect(...Object.values(deps));
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.push(root);
  /** 提交一次渲染并等待副作用执行完毕。 */
  function render(): void {
    act(() => root.render(React.createElement(BindingHarness)));
  }
  return { deps, close, render, onExit };
}

describe("应用终端与标签页的生命周期", () => {
  afterEach(() => {
    for (const root of roots.splice(0))
      act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (window as any).host;
  });

  it("切换标签只关菜单，从历史页返回才释放指针并恢复焦点，快速切走不会抢焦点", () => {
    vi.useFakeTimers();
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const dispatch = vi.spyOn(document, "dispatchEvent");
    const { deps, render } = createHarness({ project: [] }, {});
    render();
    deps.activeTabId = "second";
    render();
    vi.runOnlyPendingTimers();
    expect(deps.closeConsoleMenus).toHaveBeenCalledTimes(2);
    expect(dispatch).not.toHaveBeenCalled();
    expect(deps.scheduleFocusForTab).not.toHaveBeenCalled();
    /** 进入历史，再通过原来的标签返回控制台。 */
    function returnFromHistory() {
      deps.centerMode = "history";
      render();
      deps.centerMode = "console";
      render();
    }
    returnFromHistory();
    vi.runOnlyPendingTimers();
    expect(dispatch.mock.calls.map(([event]) => event.type)).toEqual(["mouseup", "pointerup"]);
    expect(deps.scheduleFocusForTab).toHaveBeenCalledWith("second", { immediate: true, allowDuringRename: true });
    returnFromHistory();
    deps.activeTabId = "first";
    render();
    vi.runOnlyPendingTimers();
    expect(deps.scheduleFocusForTab).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it.each([["codex", 37], ["codex", 0], ["terminal", 37]] as const)("%s 退出码 %s 时解绑并停止计时，仅异常引擎显示恢复入口", (providerId, exitCode) => {
    const tab = { id: "chat", providerId, windowId: "main" };
    const { deps, render, onExit } = createHarness({ project: [tab] }, { chat: "old" });
    render();
    const exit = onExit.mock.calls[0][0];
    exit({ id: "old", exitCode });
    expect(deps.ptyByTab).toEqual({});
    expect(deps.cancelAgentTurnTimer).toHaveBeenCalledWith("chat", "pty-exit");
    expect(deps.clearTerminalHistoryLookup).toHaveBeenCalledWith("chat");
    expect(deps.clearPendingOscCompletion).toHaveBeenCalledWith("chat", "pty-exit");
    expect(deps.tabsByProjectRef.current.project[0].engineExitCode).toBe(providerId === "codex" && exitCode ? exitCode : undefined);
    deps.ptyByTabRef.current.chat = "new";
    exit({ id: "old", exitCode: 42 });
    expect(deps.ptyByTabRef.current.chat).toBe("new");
    expect(deps.cancelAgentTurnTimer).toHaveBeenCalledTimes(1);
  });

  it("恢复快照时关闭幽灵终端，保留其他项目和其他窗口的终端", () => {
    const harness = createHarness({
      project: [{ id: "visible", windowId: "main" }, { id: "detached", windowId: "other" }],
      background: [{ id: "background", windowId: "main" }],
    }, { visible: "pty-visible", detached: "pty-detached", background: "pty-background", orphan: "pty-orphan" });

    harness.render();

    expect(harness.close.mock.calls).toEqual([["pty-orphan"]]);
    expect(harness.deps.ptyByTab).toEqual({ visible: "pty-visible", detached: "pty-detached", background: "pty-background" });
    expect(harness.deps.ptyByTabRef.current).toEqual(harness.deps.ptyByTab);
    expect(harness.deps.ptyAliveRef.current).not.toHaveProperty("orphan");
    expect(harness.deps.tabExecEnvByTabRef.current).not.toHaveProperty("orphan");
    expect(harness.deps.unregisterPtyListener).toHaveBeenCalledWith("pty-orphan", { forgetCodexErrorHistory: true });
    expect(harness.deps.tm.disposeTab).toHaveBeenCalledWith("detached", false);
    expect(harness.deps.scheduleHydratedPtyBindings).toHaveBeenCalledWith([
      { tabId: "visible", ptyId: "pty-visible" },
      { tabId: "background", ptyId: "pty-background" },
    ], "visible-tabs");

    harness.render();
    expect(harness.close).toHaveBeenCalledTimes(1);
  });

  it("关闭未绑定终端的标签也会清除输入区高度，其他项目不受影响", () => {
    const background = [{ id: "second", windowId: "main" }];
    const harness = createHarness({ project: [{ id: "first", windowId: "main" }], background }, {});
    const heights = harness.deps.inputHeightByTabRef.current;
    heights.set("first", 264);
    heights.set("second", 136);
    harness.render();
    expect(heights.size).toBe(2);

    harness.deps.tabsByProject = { project: [], background };
    harness.render();
    expect([...heights]).toEqual([["second", 136]]);
  });

  it("新增标签不让已有终端重新排队；缺少通知监听时仍然修复", () => {
    const harness = createHarness({ project: [{ id: "live", windowId: "main" }] }, { live: "pty-live" });
    harness.deps.tm.isPtyBound.mockReturnValue(true);
    harness.render();
    expect(harness.deps.scheduleHydratedPtyBindings).toHaveBeenLastCalledWith([], "visible-tabs");
    delete harness.deps.ptyListenersRef.current["pty-live"];
    harness.deps.tabsByProject = { project: [...harness.deps.tabsByProject.project, { id: "new", windowId: "main" }] };
    harness.render();
    expect(harness.deps.scheduleHydratedPtyBindings).toHaveBeenLastCalledWith([{ tabId: "live", ptyId: "pty-live" }], "visible-tabs");
  });

  it("标签已关闭后创建结果才返回，也会立即关闭终端", () => {
    const harness = createHarness({ project: [{ id: "opening", windowId: "main" }] }, {});
    harness.render();
    harness.deps.tabsByProject = { project: [] };
    harness.render();

    // 标签集合保持不变，仅终端绑定晚到，必须触发清理。
    harness.deps.ptyByTab = { opening: "pty-late" };
    harness.deps.ptyByTabRef.current = { ...harness.deps.ptyByTab };
    harness.render();

    expect(harness.close.mock.calls).toEqual([["pty-late"]]);
    expect(harness.deps.ptyByTab).toEqual({});
    expect(harness.deps.ptyByTabRef.current).toEqual({});
    expect(harness.deps.unregisterTabProject).toHaveBeenCalledWith("opening");
  });

  it("标签转移到其他窗口时只卸载本窗口界面，不关闭后台终端", () => {
    const harness = createHarness({ project: [{ id: "moving", windowId: "main" }] }, { moving: "pty-moving" });
    harness.render();
    harness.deps.tabsByProject = { project: [{ id: "moving", windowId: "other" }] };
    harness.render();

    expect(harness.close).not.toHaveBeenCalled();
    expect(harness.deps.ptyByTab).toEqual({ moving: "pty-moving" });
    expect(harness.deps.ptyByTabRef.current).toEqual({ moving: "pty-moving" });
    expect(harness.deps.unregisterPtyListener).toHaveBeenCalledWith("pty-moving", { forgetCodexErrorHistory: false });
    expect(harness.deps.tm.disposeTab).toHaveBeenCalledWith("moving", false);
  });
});
