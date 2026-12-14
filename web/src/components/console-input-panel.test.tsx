// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ConsoleInputPanel } from "./console-input-panel";

it("拖动和方向键按会话记住高度，切换会话或全屏后保留，双击和回车只重置当前会话", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.id === "console") return 500;
    return Number.parseInt(this.style.height, 10) || (this.querySelector("textarea")?.parentElement?.clientHeight ?? 0);
  });
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "console";
  const root = createRoot(host);
  const heights = new Map<string, number | undefined>();

  /** 用不同的标签标识重建输入区，模拟切换项目时原组件被卸载。 */
  function render(tabId: string, hidden = false, compact = false): void {
    act(() => root.render(
      <ConsoleInputPanel
        key={tabId}
        initialHeight={heights.get(tabId)}
        onHeightChange={(height) => heights.set(tabId, height)}
        hidden={hidden}
        compact={compact}
        label="调整输入区"
      >
        <textarea />
      </ConsoleInputPanel>,
    ));
  }

  /** 切换会话后从新挂载的输入区读取高度。 */
  function inputHeight(): string {
    return host.querySelector("textarea")!.parentElement!.style.height;
  }

  /** 向当前会话的调节手柄发送操作。 */
  function dispatch(event: Event): void {
    act(() => host.querySelector<HTMLElement>("[role=separator]")!.dispatchEvent(event));
  }

  try {
    render("first");
    host.querySelector<HTMLElement>("[role=separator]")!.setPointerCapture = vi.fn();
    expect(inputHeight()).toBe("140px");
    dispatch(new PointerEvent("pointerdown", { isPrimary: true, pointerId: 1, clientY: 360, bubbles: true }));
    act(() => host.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientY: 220, bubbles: true })));
    expect(inputHeight()).toBe("280px");
    expect(heights.get("first")).toBe(280);

    dispatch(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(inputHeight()).toBe("264px");
    render("first", true);
    expect(host.querySelector("textarea")).toBeNull();
    render("first");
    expect(inputHeight()).toBe("264px");

    render("second", false, true);
    expect(inputHeight()).toBe("120px");
    dispatch(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(inputHeight()).toBe("136px");

    render("first");
    expect(inputHeight()).toBe("264px");
    dispatch(new MouseEvent("dblclick", { bubbles: true }));
    expect(inputHeight()).toBe("140px");

    render("second", false, true);
    expect(inputHeight()).toBe("136px");
    dispatch(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(inputHeight()).toBe("120px");
    expect(heights.get("second")).toBeUndefined();
    render("first");
    expect(inputHeight()).toBe("140px");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
