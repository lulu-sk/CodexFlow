// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAgentSessionTitle, applyHistoryTabTitle, historyTabTitle, useAgentTabTitles } from "./use-agent-tab-titles";
import { loadConsoleSession, saveConsoleSession, type PersistedConsoleTab } from "@/lib/console-session";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const tab: PersistedConsoleTab = { id: "tab", name: "终端", nameSource: "default", providerId: "codex", historySessionId: "session", createdAt: 0 };
const title = { providerId: "codex", sessionId: "session", title: "修复登录" };
let root: Root;
let container: HTMLDivElement;
let setTabs: React.Dispatch<React.SetStateAction<Record<string, PersistedConsoleTab[]>>>;

/** 挂载真实状态更新与轮询，用于覆盖异步改名竞态。 */
function Harness({ editing = null, aliases }: { editing?: string | null; aliases?: ReadonlyMap<string, string> }) {
  const [tabs, update] = useState<Record<string, PersistedConsoleTab[]>>({ project: [tab] });
  setTabs = update;
  useAgentTabTitles(tabs, update, "main", editing, aliases);
  return <span>{tabs.project[0].name}</span>;
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  root = createRoot(container);
  window.localStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("标签自动标题", () => {
  it("只接受相同引擎、相同会话且未手动命名的标签", () => {
    expect(applyAgentSessionTitle(tab, title)).toMatchObject({ name: title.title, nameSource: "agent" });
    for (const changed of [
      { nameSource: "manual" as const }, { nameSource: "history" as const }, { nameSource: undefined }, { kind: "git" as const },
      { providerId: "claude" }, { historySessionId: "another" },
    ]) {
      const protectedTab = { ...tab, ...changed };
      expect(applyAgentSessionTitle(protectedTab, title)).toBe(protectedTab);
    }
  });

  it("历史改名和清除别名只同步到绑定同一会话的非手动标签", () => {
    const session = { providerId: "codex", id: "summary", resumeId: "SESSION", title: "自动标题", preview: "首条消息\n下一行" };
    const renamed = historyTabTitle(session, "历史别名");
    expect(renamed).toBe("历史别名");
    saveConsoleSession({ version: 1, savedAt: 0, tabsByProject: { project: [
      { ...tab, name: renamed, nameSource: "history", windowId: "detached" },
    ] }, ptyByTab: {} });
    const [restored] = loadConsoleSession()!.tabsByProject.project;
    expect(restored).toMatchObject({ name: renamed, nameSource: "history", windowId: "detached" });
    expect(applyAgentSessionTitle(restored, title)).toBe(restored);

    const automatic = historyTabTitle(session, "");
    expect(applyHistoryTabTitle(restored, session, automatic).name).toBe("首条消息 下一行");
    const generated = historyTabTitle({ ...session, agentTitle: "引擎标题" }, "");
    expect(generated).toBe("引擎标题");
    for (const source of ["default", "agent", "history"] as const) {
      const changed = applyHistoryTabTitle({ ...tab, nameSource: source }, session, renamed);
      expect(changed.name).toBe(renamed);
      expect(applyHistoryTabTitle(changed, session, generated).name).toBe(generated);
    }
    for (const other of [{ ...restored, nameSource: "manual" as const }, { ...restored, nameSource: undefined }, { ...restored, historySessionId: "other" }, { ...restored, providerId: "claude" }])
      expect(applyHistoryTabTitle(other, session, automatic)).toBe(other);
  });

  it("保存、刷新和移动窗口后仍保留手动名称标记；旧快照不自动改名", () => {
    saveConsoleSession({ version: 1, savedAt: 0, tabsByProject: { project: [
      { ...tab, name: "我的标签", nameSource: "manual", windowId: "detached" },
      { ...tab, id: "legacy", nameSource: undefined },
    ] }, ptyByTab: {} });
    const restored = loadConsoleSession()!.tabsByProject.project;
    expect(restored[0]).toMatchObject({ name: "我的标签", nameSource: "manual", windowId: "detached", historySessionId: "session" });
    expect(applyAgentSessionTitle(restored[0], title)).toBe(restored[0]);
    expect(applyAgentSessionTitle(restored[1], title)).toBe(restored[1]);
  });

  it("晚到的标题通过轮询更新，后续检查不重复改名", async () => {
    const titles = vi.fn().mockResolvedValueOnce({ ok: true, titles: [] }).mockResolvedValue({ ok: true, titles: [title] });
    Object.defineProperty(window, "host", { configurable: true, value: { history: { titles } } });
    await act(async () => { root.render(<Harness />); });
    expect(container.textContent).toBe("终端");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(container.textContent).toBe("修复登录");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(titles).toHaveBeenCalledTimes(3);
  });

  it("读取途中修改历史别名，过期标题不会覆盖别名", async () => {
    let resolve!: (value: unknown) => void;
    const titles = vi.fn().mockImplementationOnce(() => new Promise((done) => { resolve = done; }))
      .mockResolvedValue({ ok: true, titles: [] });
    Object.defineProperty(window, "host", { configurable: true, value: { history: { titles } } });
    await act(async () => { root.render(<Harness />); });
    await act(async () => {
      setTabs({ project: [applyHistoryTabTitle(tab, { providerId: "codex", id: "session" }, "新别名")] });
      root.render(<Harness aliases={new Map([["codex:session", "新别名"]])} />);
    });
    await act(async () => { resolve({ ok: true, titles: [{ ...title, historyId: "session" }] }); });
    expect(container.textContent).toBe("新别名");
  });

  it("读取途中手动改名，旧响应也不能覆盖", async () => {
    let resolve!: (value: unknown) => void;
    const titles = vi.fn(() => new Promise((done) => { resolve = done; }));
    Object.defineProperty(window, "host", { configurable: true, value: { history: { titles } } });
    await act(async () => { root.render(<Harness />); });
    await act(async () => { setTabs({ project: [{ ...tab, name: "自己写的", nameSource: "manual" }] }); });
    await act(async () => { resolve({ ok: true, titles: [title] }); });
    expect(container.textContent).toBe("自己写的");
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(titles).toHaveBeenCalledTimes(1);
  });

  it("编辑中的标签不请求自动标题", async () => {
    const titles = vi.fn();
    Object.defineProperty(window, "host", { configurable: true, value: { history: { titles } } });
    await act(async () => { root.render(<Harness editing="tab" />); });
    expect(titles).not.toHaveBeenCalled();
  });

  it("名称与无关标签状态变化不重启查询", async () => {
    const titles = vi.fn().mockResolvedValue({ ok: true, titles: [title] });
    Object.defineProperty(window, "host", { configurable: true, value: { history: { titles } } });
    await act(async () => { root.render(<Harness />); });
    expect(container.textContent).toBe(title.title);
    expect(titles).toHaveBeenCalledTimes(1);
    await act(async () => { setTabs((tabs) => ({ ...tabs, other: [{ ...tab, id: "git", kind: "git" }] })); });
    expect(titles).toHaveBeenCalledTimes(1);
  });

  it("切换会话时等待旧请求完成，旧标题不写入新会话", async () => {
    let resolve!: (value: unknown) => void;
    const titles = vi.fn().mockImplementationOnce(() => new Promise((done) => { resolve = done; }))
      .mockResolvedValue({ ok: true, titles: [{ ...title, sessionId: "next", title: "新会话标题" }] });
    Object.defineProperty(window, "host", { configurable: true, value: { history: { titles } } });
    await act(async () => { root.render(<Harness />); });
    await act(async () => { setTabs({ project: [{ ...tab, historySessionId: "next" }] }); });
    expect(titles).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ ok: true, titles: [title] }); });
    expect(titles).toHaveBeenCalledTimes(2);
    expect(container.textContent).toBe("新会话标题");
  });
});
