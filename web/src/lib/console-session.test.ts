// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { allocateTabNumber, loadConsoleSession, saveConsoleSession } from "./console-session";
import { moveTabBetweenWindows } from "./tab-window";

const base = { version: 1 as const, savedAt: 1, bootId: "first", ptyByTab: {} };
const tab = { id: "a", name: "对话", providerId: "codex", historySessionId: "conversation", createdAt: 1 };

beforeEach(() => {
  // 测试环境没有浏览器锁，按顺序执行临界区。
  vi.stubGlobal("navigator", { locks: { request: (_name: string, allocate: () => number) => allocate() } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

it("旧标签按项目补号，跨窗和重载保留，关闭最高号或全部关闭都不回收", async () => {
  const project = [tab, { ...tab, id: "b", windowId: "second" }];
  window.localStorage.setItem("codexflow.consoleSession.v1", JSON.stringify({ ...base, tabsByProject: { project } }));
  const tabs = loadConsoleSession()!.tabsByProject;
  expect(tabs.project.map(t => t.tabNumber)).toEqual([1, 2]);
  expect(loadConsoleSession()!.tabsByProject).toEqual(tabs);
  const moved = moveTabBetweenWindows(tabs, "a", "second").nextTabsByProject;
  saveConsoleSession({ ...base, tabsByProject: { project: moved.project.reverse() } });
  expect(loadConsoleSession()!.tabsByProject.project.map(t => t.tabNumber)).toEqual([2, 1]);
  saveConsoleSession({ ...base, tabsByProject: { project: [moved.project[1]] } });
  expect(await allocateTabNumber("project")).toBe(3);
  saveConsoleSession({ ...base, tabsByProject: {} });
  expect(await allocateTabNumber("project")).toBe(4);
  expect(await allocateTabNumber("other")).toBe(1);
});

it("标签静音在跨窗和重载后保留，未静音的标签不受影响", () => {
  const moved = moveTabBetweenWindows({ project: [{ ...tab, muted: true }, { ...tab, id: "b" }] }, "a", "second").nextTabsByProject;
  saveConsoleSession({ ...base, tabsByProject: moved });
  expect(loadConsoleSession()!.tabsByProject.project.map(t => t.muted)).toEqual([true, undefined]);
});

it("重启不恢复终端，仅相同项目和引擎的原会话可领回一次编号", async () => {
  const tabNumber = await allocateTabNumber("project");
  saveConsoleSession({ ...base, tabsByProject: { project: [{ ...tab, tabNumber }] } });
  expect(loadConsoleSession({ currentBootId: "second" })).toBeNull();
  expect(await allocateTabNumber("project", { ...tab, providerId: "claude" })).toBe(2);
  expect(await allocateTabNumber("other", tab)).toBe(1);
  expect(await allocateTabNumber("project", tab)).toBe(1);
  expect(await allocateTabNumber("project", tab)).toBe(3);
});

it("同一段历史有多个旧标签时发新号，不能猜测原标签", async () => {
  const project = [
    { ...tab, tabNumber: await allocateTabNumber("project") },
    { ...tab, id: "b", tabNumber: await allocateTabNumber("project") },
  ];
  saveConsoleSession({ ...base, tabsByProject: { project } });
  loadConsoleSession({ currentBootId: "second" });
  expect(await allocateTabNumber("project", tab)).toBe(3);
});
