// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ConsoleInputPanel } from "./console-input-panel";

it("拖动和方向键调整输入框高度，切回普通编辑时保留高度，双击可恢复默认", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    if (this.id === "console") return 500;
    return Number.parseInt(this.style.height, 10) || (this.querySelector("textarea")?.parentElement?.clientHeight ?? 0);
  });
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "console";
  const root = createRoot(host);

  /** 切换全屏状态，保留同一标签的普通输入区。 */
  function render(hidden: boolean, compact = false): void {
    act(() => root.render(<ConsoleInputPanel hidden={hidden} compact={compact} label="调整输入区"><textarea /></ConsoleInputPanel>));
  }

  try {
    render(false);
    const handle = host.querySelector<HTMLElement>("[role=separator]")!;
    handle.setPointerCapture = vi.fn();
    const input = host.querySelector("textarea")!.parentElement!;
    expect(input.style.height).toBe("140px");
    act(() => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { isPrimary: true, pointerId: 1, clientY: 360, bubbles: true }));
      host.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientY: 220, bubbles: true }));
    });
    expect(input.style.height).toBe("280px");

    act(() => handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(input.style.height).toBe("264px");
    render(true);
    expect(host.querySelector("textarea")).toBeNull();
    render(false);
    expect(host.querySelector("textarea")!.parentElement!.style.height).toBe("264px");
    const restoredHandle = host.querySelector<HTMLElement>("[role=separator]")!;
    act(() => restoredHandle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(host.querySelector("textarea")!.parentElement!.style.height).toBe("140px");
    render(false, true);
    expect(host.querySelector("textarea")!.parentElement!.style.height).toBe("120px");
    act(() => restoredHandle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
    expect(host.querySelector("textarea")!.parentElement!.style.height).toBe("136px");
    act(() => restoredHandle.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(host.querySelector("textarea")!.parentElement!.style.height).toBe("120px");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
