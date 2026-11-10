// @vitest-environment jsdom

import React, { act, createRef, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VirtualizedList, type VirtualizedListHandle } from "@/features/history/virtualized-list";

// 让 React 在 Vitest/jsdom 下正确识别 act 环境。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type VirtualizedListHarnessProps = {
  listRef: React.RefObject<VirtualizedListHandle>;
  viewportKey?: string;
  prepend?: number;
};

const measuredHeights = new Map<string, number>();
const resizeCallbacks = new Map<Element, () => void>();

/** 控制行尺寸通知，覆盖同一批中多行变高、变矮的情况。 */
class TestResizeObserver {
  private nodes = new Set<Element>();
  /** 保存浏览器回调，不自动制造额外的测量。 */
  constructor(private callback: ResizeObserverCallback) {}
  /** 记录当前仍挂载的节点。 */
  observe(node: Element) {
    this.nodes.add(node);
    resizeCallbacks.set(node, () => this.callback([], this as unknown as ResizeObserver));
  }
  /** 卸载后停止通知。 */
  disconnect() {
    for (const node of this.nodes) resizeCallbacks.delete(node);
  }
}

/**
 * 构造带外部滚动容器的最小虚拟列表，验证程序化跳转后的视口同步。
 */
function VirtualizedListHarness({ listRef, viewportKey, prepend = 0 }: VirtualizedListHarnessProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const items = Array.from({ length: 10 + prepend }, (_, index) => ({ id: `item-${index - prepend}` }));

  return (
    <div ref={scrollContainerRef} data-testid="viewport">
      <VirtualizedList
        ref={listRef}
        items={items}
        scrollContainerRef={scrollContainerRef}
        viewportKey={viewportKey}
        preserveItemPosition
        estimateItemHeight={100}
        overscan={100}
        getItemKey={(item) => item.id}
        renderItem={(item) => <div data-testid={item.id}>{item.id}</div>}
      />
    </div>
  );
}

afterEach(() => {
  measuredHeights.clear();
  resizeCallbacks.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("history virtualized list viewport synchronization", () => {
  it.each([
    { label: "上方行变高", scrollTop: 250, changes: { "item-1": 160 }, expected: 310 },
    { label: "上方长正文加载后增高超过缓冲区", scrollTop: 250, changes: { "item-1": 2100 }, expected: 2250 },
    { label: "上方长消息收缩超过缓冲区", scrollTop: 2250, initialHeights: { "item-1": 2100 }, changes: { "item-1": 100 }, expected: 250 },
    { label: "上方行变矮", scrollTop: 250, changes: { "item-1": 40 }, expected: 190 },
    { label: "总高度不变但上方行变高", scrollTop: 250, changes: { "item-1": 160, "item-3": 40 }, expected: 310 },
    { label: "正好位于下一行起点", scrollTop: 200, changes: { "item-1": 160 }, expected: 260 },
    { label: "当前行和下方行变高", scrollTop: 250, changes: { "item-2": 160, "item-3": 160 }, expected: 250 },
    { label: "接近末尾时上方行变矮", scrollTop: 890, changes: { "item-7": 40 }, expected: 830 },
    { label: "滚轮已移动但视口帧尚未同步", scrollTop: 250, manualTop: 340, changes: { "item-2": 160 }, expected: 400 },
  ])("$label 时保留当前消息在视口中的位置", ({ scrollTop: initialTop, manualTop, initialHeights, changes, expected }) => {
    for (const [key, height] of Object.entries(initialHeights || {})) measuredHeights.set(key, height);
    vi.stubGlobal("ResizeObserver", TestResizeObserver);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return measuredHeights.get(this.dataset.historyVirtualKey || "") ?? 100;
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const listRef = createRef<VirtualizedListHandle>();
    act(() => root.render(<VirtualizedListHarness listRef={listRef} />));
    const viewport = container.querySelector<HTMLDivElement>("[data-testid='viewport']")!;
    let scrollTop = 0;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, get: () => 100 },
      scrollHeight: { configurable: true, get: () => parseFloat((viewport.firstElementChild as HTMLElement).style.height) },
      scrollTop: {
        configurable: true,
        // 浏览器会在列表缩短时自动夹取滚动位置。
        get: () => Math.min(scrollTop, viewport.scrollHeight - viewport.clientHeight),
        set: (value: number) => { scrollTop = Math.max(0, Math.min(value, viewport.scrollHeight - viewport.clientHeight)); },
      },
    });
    act(() => { viewport.scrollTop = initialTop; listRef.current?.syncViewport(); });
    if (manualTop !== undefined) viewport.scrollTop = manualTop;
    const readingRow = Array.from(container.querySelectorAll<HTMLElement>("[data-history-virtual-key]"))
      .find((row) => parseFloat(row.style.top) + row.offsetHeight > (manualTop ?? initialTop));
    expect(readingRow).toBeDefined();
    const readingKey = readingRow!.dataset.historyVirtualKey;
    try {
      act(() => {
        for (const [key, height] of Object.entries(changes)) {
          measuredHeights.set(key, height);
          const row = container.querySelector(`[data-history-virtual-key='${key}']`)!;
          expect(row).not.toBeNull();
          resizeCallbacks.get(row)!();
        }
      });
      expect(viewport.scrollTop).toBe(expected);
      expect(container.querySelector(`[data-history-virtual-key='${readingKey}']`)).toBe(readingRow);
    } finally {
      act(() => root.unmount());
    }
  });

  it("跳转到最后一项后立即切换到末尾渲染窗口", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const listRef = createRef<VirtualizedListHandle>();

    act(() => {
      root.render(<VirtualizedListHarness listRef={listRef} />);
    });

    const viewport = container.querySelector("[data-testid='viewport']") as HTMLDivElement;
    let scrollTop = 0;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, get: () => 100 },
      scrollHeight: { configurable: true, get: () => 1000 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => { scrollTop = Number(value) || 0; },
      },
      scrollTo: {
        configurable: true,
        value: ({ top }: ScrollToOptions) => { scrollTop = Number(top) || 0; },
      },
    });

    await act(async () => {
      listRef.current?.syncViewport();
      listRef.current?.scrollToIndex(9, { align: "end", behavior: "auto" });
      await Promise.resolve();
    });

    expect(scrollTop).toBe(900);
    const renderedItemIds = Array.from(container.querySelectorAll("[data-testid^='item-']"))
      .map((element) => element.getAttribute("data-testid"));
    expect(renderedItemIds).toContain("item-9");
    expect(renderedItemIds).not.toContain("item-0");

    act(() => {
      root.unmount();
    });
  });

  it.each([0, 250])("在滚动位置 %s 插入新会话时保留阅读位置，顶部仍显示新行", (initialTop) => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const listRef = createRef<VirtualizedListHandle>();
    act(() => root.render(<VirtualizedListHarness listRef={listRef} />));
    const viewport = container.querySelector<HTMLDivElement>("[data-testid='viewport']")!;
    Object.defineProperties(viewport, {
      clientHeight: { get: () => 100 },
      scrollHeight: { get: () => parseFloat((viewport.firstElementChild as HTMLElement).style.height) },
    });
    try {
      act(() => { viewport.scrollTop = initialTop; listRef.current?.syncViewport(); });
      act(() => root.render(<VirtualizedListHarness listRef={listRef} prepend={3} />));
      expect(viewport.scrollTop).toBe(initialTop === 0 ? 0 : 550);
      expect(container.querySelector(initialTop === 0 ? "[data-testid='item--3']" : "[data-testid='item-2']")).not.toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });

  it("标签页状态键切换后无需滚动事件也会同步真实视口", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const listRef = createRef<VirtualizedListHandle>();

    act(() => {
      root.render(<VirtualizedListHarness listRef={listRef} viewportKey="tab-a" />);
    });

    const viewport = container.querySelector("[data-testid='viewport']") as HTMLDivElement;
    let scrollTop = 0;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, get: () => 100 },
      scrollHeight: { configurable: true, get: () => 1000 },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => { scrollTop = Number(value) || 0; },
      },
      scrollTo: {
        configurable: true,
        value: ({ top }: ScrollToOptions) => { scrollTop = Number(top) || 0; },
      },
    });

    await act(async () => {
      listRef.current?.syncViewport();
      listRef.current?.scrollToIndex(9, { align: "end", behavior: "auto" });
      await Promise.resolve();
    });
    expect(container.querySelector("[data-testid='item-9']")).not.toBeNull();

    scrollTop = 0;
    await act(async () => {
      root.render(<VirtualizedListHarness listRef={listRef} viewportKey="tab-b" />);
      await Promise.resolve();
    });

    expect(container.querySelector("[data-testid='item-0']")).not.toBeNull();
    expect(container.querySelector("[data-testid='item-9']")).toBeNull();

    act(() => {
      root.unmount();
    });
  });
});
