// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import React, { act, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConsoleInputStore } from "@/lib/console-input-store";
import { ConsoleTabInput } from "./console-tab-input";
import { AgentTurnClock } from "./agent-turn-clock";

let root: Root | undefined;
let container: HTMLDivElement;

/** 挂载真实 React 组件，观察输入更新涉及的组件范围。 */
function mount(children: React.ReactNode): void {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(children));
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  container?.remove();
  vi.useRealTimers();
  delete (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
});

describe("输入和计时刷新隔离", () => {
  it("连续输入只刷新当前标签，父组件和其他标签不随按键刷新", () => {
    const store = createConsoleInputStore({ draftByTab: {}, chipsByTab: {} });
    const renders = { app: 0, first: 0, second: 0 };
    /** 保留应用对附件变化的订阅，验证文字输入不会触发全局更新。 */
    function App() {
      renders.app++;
      useSyncExternalStore(store.subscribe, () => store.current.chipsByTab);
      return <>{(["first", "second"] as const).map((id) => <ConsoleTabInput key={id} store={store} tabId={id}>{({ draftByTab }) => {
        renders[id]++;
        return <textarea aria-label={id} value={draftByTab[id] || ""} onChange={(event) => store.setDraftByTab((current) => ({ ...current, [id]: event.target.value }))} />;
      }}</ConsoleTabInput>)}</>;
    }
    mount(<App />);
    const input = container.querySelector("textarea")!;
    for (const text of ["输", "输入", "输入最新内容"])
      act(() => Simulate.change(input, { target: { value: text } } as any));

    expect(input.value).toBe("输入最新内容");
    expect(store.current.draftByTab.first).toBe(input.value);
    expect(renders).toEqual({ app: 1, first: 4, second: 1 });
    act(() => store.setDraftByTab((current) => ({ ...current, first: "" })));
    expect(input.value).toBe("");
    expect(renders.app).toBe(1);

    act(() => store.setChipsByTab((current) => ({ ...current, first: [] })));
    expect(renders.app).toBe(2);
  });

  it("输入同步通知保存订阅，发送完成不覆盖期间的新文字和附件", () => {
    const store = createConsoleInputStore({ draftByTab: { first: "待发送" }, chipsByTab: { first: [] } });
    const saved = vi.fn();
    const unsubscribe = store.subscribe(() => saved(store.current));
    const sent = store.current;
    store.setDraftByTab((current) => ({ ...current, first: "发送期间的新输入" }));
    store.setChipsByTab((current) => ({ ...current, first: [] }));
    store.setDraftByTab((current) => current.first === sent.draftByTab.first ? { ...current, first: "" } : current);
    store.setChipsByTab((current) => current.first === sent.chipsByTab.first ? { ...current, first: [] } : current);
    expect(saved).toHaveBeenCalledTimes(2);
    expect(saved.mock.lastCall?.[0]).toBe(store.current);
    expect(store.current.draftByTab.first).toBe("发送期间的新输入");
    expect(sent.draftByTab.first).toBe("待发送");
    unsubscribe();
    store.setDraftByTab({});
    expect(saved).toHaveBeenCalledTimes(2);
  });

  it("秒表持续更新，父组件不随时间刷新；隐藏后释放定时器", () => {
    vi.useFakeTimers();
    let parentRenders = 0;
    /** 模拟应用状态栏，时间文本在子组件中计算。 */
    function App({ active }: { active: boolean }) {
      parentRenders++;
      return <AgentTurnClock active={active} working>{() => <span>{Date.now()}</span>}</AgentTurnClock>;
    }
    mount(<App active />);
    const initialText = container.textContent;
    act(() => vi.advanceTimersByTime(3000));
    expect(container.textContent).not.toBe(initialText);
    expect(parentRenders).toBe(1);
    act(() => root!.render(<App active={false} />));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("重试倒计时结束后自动停止刷新", () => {
    vi.useFakeTimers();
    const end = Date.now() + 2000;
    mount(<AgentTurnClock active working={false} scheduledAt={end}>{() => <span>{Math.max(0, end - Date.now())}</span>}</AgentTurnClock>);
    act(() => vi.advanceTimersByTime(2000));
    expect(container.textContent).toBe("0");
    expect(vi.getTimerCount()).toBe(0);
  });
});
