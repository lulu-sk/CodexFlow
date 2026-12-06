// @vitest-environment jsdom

import React, { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";

import { applyHistoryFindHighlights, clearHistoryFindHighlights, setActiveHistoryFindMatch } from "@/features/history/find/history-find";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => vi.unstubAllGlobals());

describe("历史详情搜索与 React 文本更新", () => {
  it.each([true, false])("保留相邻文本节点，React 可以移除其中一个（先清除高亮：%s）", (clearBeforeUpdate) => {
    const highlights = new Map<string, Set<Range>>();
    vi.stubGlobal("CSS", { highlights });
    vi.stubGlobal("Highlight", class extends Set<Range> {
      /** 模拟浏览器接收待绘制的文本范围。 */
      constructor(...ranges: Range[]) {
        super(ranges);
      }
    });
    const container = document.createElement("div");
    const root = createRoot(container);
    const first = "前缀正文";
    const second = " 后续正文";
    act(() => root.render(<div data-history-message-key="message">{first}{second}</div>));
    const message = container.firstElementChild!;
    const originalNodes = Array.from(message.childNodes);

    const matches = applyHistoryFindHighlights({ root: container, query: "正文" });
    expect(matches.map(({ id }) => id)).toEqual(["hfind-message-t0", "hfind-message-t1"]);
    expect(highlights.get("cf-history-find")?.size).toBe(2);
    const active = setActiveHistoryFindMatch(container, matches[1].id);
    expect(active?.startContainer).toBe(originalNodes[1]);
    expect(active?.toString()).toBe("正文");
    const activeRanges = highlights.get("cf-history-find-active");
    expect(activeRanges?.size).toBe(1);
    expect(activeRanges?.has(active!)).toBe(true);
    expect(message.childNodes).toHaveLength(2);
    expect(message.lastChild).toBe(originalNodes[1]);

    if (clearBeforeUpdate) clearHistoryFindHighlights(container);
    act(() => root.render(<div data-history-message-key="message">{first}{null}</div>));

    expect(message.firstChild).toBe(originalNodes[0]);
    expect(message.textContent).toBe(first);
    expect(setActiveHistoryFindMatch(container, matches[1].id)).toBeUndefined();
    clearHistoryFindHighlights(container);
    expect(highlights.size).toBe(0);
    act(() => root.unmount());
  });
});
