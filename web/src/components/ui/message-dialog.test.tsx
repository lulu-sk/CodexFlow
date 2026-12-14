// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { confirmAction, showNotice } from "@/lib/message-dialog";
import { Dialog, DialogContent } from "./dialog";
import { MessageDialogHost } from "./message-dialog";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("嵌套提示按顺序显示，回车不误删，Esc 只取消顶层并恢复焦点", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const closeParent = vi.fn();
  try {
    await act(async () => root.render(<>
      <Dialog open onOpenChange={closeParent}><DialogContent><button id="source">设置</button></DialogContent></Dialog>
      <MessageDialogHost />
    </>));
    const source = document.getElementById("source")!;
    source.focus();
    let result!: Promise<boolean>;
    await act(async () => {
      showNotice("请检查文件");
      result = confirmAction({ title: "删除文件？", confirmLabel: "删除" });
    });
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("请检查文件");
    await act(async () => (document.activeElement as HTMLButtonElement).click());
    expect(document.activeElement?.textContent).toBe("cancel");
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    source.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("删除文件？");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(await result).toBe(false);
    expect(closeParent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(source);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
