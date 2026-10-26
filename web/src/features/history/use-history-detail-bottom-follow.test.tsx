// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import React, { act, createRef, useImperativeHandle, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHistoryDetailBottomFollow } from "./use-history-detail-bottom-follow";
import { VirtualizedList, type VirtualizedListHandle } from "./virtualized-list";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type FollowController = ReturnType<typeof useHistoryDetailBottomFollow>;
type HarnessProps = {
  controllerRef: React.RefObject<FollowController>;
  viewportKey: string;
  items: string[];
  virtualized?: boolean;
};

const roots: Root[] = [];
const observers: TestResizeObserver[] = [];

/** 提供可触发的尺寸观察器，模拟图片加载和虚拟行测量后的真实布局变化。 */
class TestResizeObserver {
  readonly nodes = new Set<Element>();
  /** 登记观察器，供测试触发当前仍有效的观察关系。 */
  constructor(private callback: ResizeObserverCallback) {
    observers.push(this);
  }
  /** 记录被观察的节点。 */
  observe(node: Element): void { this.nodes.add(node); }
  /** 移除单个被观察的节点。 */
  unobserve(node: Element): void { this.nodes.delete(node); }
  /** 断开观察，验证卸载或切换后不再响应旧布局。 */
  disconnect(): void { this.nodes.clear(); }
  /** 模拟浏览器对指定节点发出的尺寸变化通知。 */
  notify(node: Element): void {
    if (this.nodes.has(node)) this.callback([], this as unknown as ResizeObserver);
  }
}

/** 将底部跟随接入真实滚动容器，可选择使用已有虚拟列表。 */
function FollowHarness({ controllerRef, viewportKey, items, virtualized = false }: HarnessProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<VirtualizedListHandle | null>(null);
  const controller = useHistoryDetailBottomFollow({
    scrollContainerRef: viewportRef,
    contentRef,
    virtualListRef: listRef,
    viewportKey,
    items,
    virtualized,
  });
  useImperativeHandle(controllerRef, () => controller);
  return (
    <div ref={viewportRef} data-testid="viewport" onWheel={controller.stopFollowingBottom}>
      <div ref={contentRef} data-testid="content">
        {virtualized ? (
          <VirtualizedList
            ref={listRef}
            items={items}
            scrollContainerRef={viewportRef}
            viewportKey={viewportKey}
            estimateItemHeight={100}
            overscan={100}
            getItemKey={(item) => item}
            renderItem={(item) => <div data-item={item}>{item}</div>}
          />
        ) : items.map((item) => <div key={item}>{item}</div>)}
      </div>
    </div>
  );
}

/** 构造可控制滚动几何的容器，保留同一组件以覆盖真实的追加和切换场景。 */
function createFixture(virtualized = false) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const controllerRef = createRef<FollowController>();
  let items = Array.from({ length: 10 }, (_, index) => `message-${index}`);
  let viewportKey = "tab-a/session-a";
  let scrollTop = 0;
  let scrollHeight = 1000;
  /** 使用相同组件实例应用消息、会话或布局变化。 */
  function render() {
    act(() => root.render(<FollowHarness {...{ controllerRef, viewportKey, items, virtualized }} />));
  }
  render();
  const viewport = container.querySelector<HTMLDivElement>("[data-testid='viewport']")!;
  const content = container.querySelector<HTMLDivElement>("[data-testid='content']")!;
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, get: () => 100 },
    scrollHeight: { configurable: true, get: () => scrollHeight },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.max(0, Math.min(value, scrollHeight - 100)); },
    },
    scrollTo: { configurable: true, value: ({ top }: ScrollToOptions) => { viewport.scrollTop = top || 0; } },
  });
  return {
    container, viewport, content, controllerRef, root,
    /** 更新消息和物理高度，模拟历史详情读取完成后替换内容。 */
    update(nextItems: string[], height: number) { items = nextItems; scrollHeight = height; render(); },
    /** 在不改变消息数量时改变布局，模拟图片、字体或宽度变化。 */
    resize(height: number) {
      scrollHeight = height;
      act(() => observers.forEach((observer) => observer.notify(content)));
    },
    /** 切换标签、会话或查询身份。 */
    changeScope(key: string) { viewportKey = key; render(); },
  };
}

/** 执行已经排队的浏览器帧，不额外制造尺寸或滚动事件。 */
function flushFrames() {
  act(() => vi.advanceTimersByTime(32));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
});

afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()));
  observers.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("历史详情持续跟随底部", () => {
  it("超过旧校准时限后，追加消息仍跟随末尾；空闲时没有循环帧", () => {
    const fixture = createFixture();
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(900);
    act(() => vi.advanceTimersByTime(5000));
    expect(vi.getTimerCount()).toBe(0);
    fixture.update(Array.from({ length: 11 }, (_, index) => `message-${index}`), 1100);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(1000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("原本就在底部且没有滚动空间时也能开启后续跟随", () => {
    const fixture = createFixture();
    fixture.resize(100);
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(0);
    fixture.resize(800);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(700);
  });

  it("消息数量不变的正文刷新和稍后图片增高都继续跟随", () => {
    const fixture = createFixture();
    fixture.viewport.scrollTop = 900;
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    flushFrames();
    fixture.update(Array.from({ length: 10 }, (_, index) => `updated-${index}`), 1400);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(1300);
    fixture.resize(1700);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(1600);
  });

  it("滚轮离开后不抢回阅读位置，显式再次跳底可恢复", () => {
    const fixture = createFixture();
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    flushFrames();
    act(() => fixture.viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -100 })));
    fixture.viewport.scrollTop = 500;
    fixture.resize(1500);
    fixture.update(["new-message"], 1800);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(500);
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(1700);
  });

  it("停止跟随会取消已排队的跳底，保护搜索和输入锚点定位", () => {
    const fixture = createFixture();
    act(() => {
      fixture.controllerRef.current!.startFollowingBottom();
      fixture.controllerRef.current!.stopFollowingBottom();
    });
    fixture.viewport.scrollTop = 300;
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(300);
  });

  it.each(["tab-b/session-a", "tab-a/session-b", "tab-a/session-a/search"])("切换作用域 %s 不继承跟随或旧帧", (scope) => {
    const fixture = createFixture();
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    fixture.changeScope(scope);
    fixture.viewport.scrollTop = 200;
    fixture.resize(1400);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(200);
  });

  it("虚拟列表追加后挂载最新一项，后续测量改变高度也保持末尾", () => {
    const fixture = createFixture(true);
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    flushFrames();
    expect(fixture.container.querySelector("[data-item='message-9']")).not.toBeNull();
    fixture.update(Array.from({ length: 20 }, (_, index) => `message-${index}`), 2000);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(1900);
    expect(fixture.container.querySelector("[data-item='message-19']")).not.toBeNull();
    fixture.resize(2200);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(2100);
  });

  it("未开启时不自动跳底，卸载后清理排队帧和尺寸监听", () => {
    const fixture = createFixture();
    fixture.resize(1300);
    flushFrames();
    expect(fixture.viewport.scrollTop).toBe(0);
    act(() => fixture.controllerRef.current!.startFollowingBottom());
    act(() => fixture.root.unmount());
    roots.splice(roots.indexOf(fixture.root), 1);
    expect(vi.getTimerCount()).toBe(0);
    expect(observers.every((observer) => observer.nodes.size === 0)).toBe(true);
  });
});
