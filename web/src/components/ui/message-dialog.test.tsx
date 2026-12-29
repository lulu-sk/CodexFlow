// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { confirmAction, showNotice } from "@/lib/message-dialog";
import { PromptActions } from "../prompt-actions";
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

it("勾选后取消不授权，下一条默认不勾选，确认时只记住选中的操作", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const remember = vi.fn();
  const other = vi.fn();
  const options = { title: "允许联动？", confirmLabel: "允许", checks: [
    { label: "自动回传", onConfirm: remember }, { label: "代审批", onConfirm: other },
  ] };
  try {
    await act(async () => root.render(<MessageDialogHost />));
    await act(async () => { void confirmAction(options); void confirmAction(options); });
    const first = document.querySelector<HTMLInputElement>('[role="alertdialog"] input')!;
    await act(async () => first.click());
    await act(async () => document.querySelector<HTMLButtonElement>("[data-cf-dialog-cancel]")!.click());
    expect(remember).not.toHaveBeenCalled();
    expect(first.checked).toBe(false);
    expect(document.activeElement?.textContent).toBe("cancel");
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement?.textContent).toBe("允许");
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(first);
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(document.activeElement?.textContent).toBe("允许");
    await act(async () => first.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[role="alertdialog"] button:not([data-cf-dialog-cancel])')!.click());
    expect(remember).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("项目确认默认聚焦否，请求失效后自动关闭且不记住勾选", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const controller = new AbortController();
  const remember = vi.fn();
  const options = { title: "信任项目？", confirmLabel: "是", cancelLabel: "否", signal: controller.signal,
    checks: [{ label: "以后自动信任", onConfirm: remember }] };
  try {
    await act(async () => root.render(<MessageDialogHost />));
    let result!: Promise<boolean>;
    await act(async () => { result = confirmAction(options); });
    expect(document.activeElement?.textContent).toBe("否");
    await act(async () => document.querySelector<HTMLInputElement>('[role="alertdialog"] input')!.click());
    await act(async () => controller.abort());
    expect(await result).toBe(false);
    expect(remember).not.toHaveBeenCalled();
    expect(await confirmAction(options)).toBe(false);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("长消息可用键盘展开查看，下一条请求重新折叠", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const text = "任务正文".repeat(100);
  const options = { title: "允许发送？", confirmLabel: "允许", details: [{ label: "查看详情", text, hidePreview: true }] };
  try {
    await act(async () => root.render(<MessageDialogHost />));
    await act(async () => { void confirmAction(options); void confirmAction(options); });
    const details = document.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")?.textContent).toBe("查看详情");
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(details.querySelector("summary"));
    details.querySelector("summary")!.click();
    expect(details.open).toBe(true);
    expect(details.querySelector("div")?.textContent).toBe(text);
    await act(async () => document.querySelector<HTMLButtonElement>("[data-cf-dialog-cancel]")!.click());
    expect(document.querySelector("details")!.open).toBe(false);
    await act(async () => document.querySelector<HTMLButtonElement>("[data-cf-dialog-cancel]")!.click());
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("删除暂存内容先收起列表，取消保留内容，明确确认后才删除", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const item = { id: "sample", savedAt: 1, draft: "待确认内容", chips: [] };
  const onDraft = vi.fn(() => true);
  try {
    await act(async () => root.render(<>
      <PromptActions draft="" chips={[]} saved={[item]} onDraft={onDraft} />
      <MessageDialogHost />
    </>));
    const panel = container.querySelector<HTMLElement>("[popover]")!;
    panel.showPopover = vi.fn();
    panel.hidePopover = vi.fn();
    await act(async () => container.querySelector<HTMLButtonElement>("[popovertarget]")!.click());
    await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="discardDraft"]')!.click());
    expect(panel.hidePopover).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(item.draft);
    await act(async () => document.querySelector<HTMLButtonElement>("[data-cf-dialog-cancel]")!.click());
    expect(onDraft).not.toHaveBeenCalled();
    await act(async () => panel.querySelector<HTMLButtonElement>('[aria-label="discardDraft"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[role="alertdialog"] [data-cf-danger]')!.click());
    expect(onDraft).toHaveBeenCalledOnce();
    expect(onDraft).toHaveBeenCalledWith({ type: "delete", item });
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
