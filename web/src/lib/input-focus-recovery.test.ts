// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installInputFocusRecovery } from "./input-focus-recovery";

let dispose: (() => void) | undefined;

/** 安装页面与宿主焦点可独立控制的测试环境。 */
function setup() {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  const recover = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("host", { app: { recoverInputFocus: recover } });
  dispose = installInputFocusRecovery();
  return recover;
}

/** 模拟真实点击的捕获与冒泡过程，并保留浏览器默认行为。 */
function mouseDown(target: Element, button = 0): MouseEvent {
  const event = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => { vi.useFakeTimers(); });

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("输入区域点击后的焦点自愈", () => {
  it("已有文字仍可选中但页面失焦时，请求宿主恢复且保留文字与选区", async () => {
    const recover = setup();
    const input = document.createElement("textarea");
    input.value = "已有草稿文字";
    document.body.append(input);
    input.focus();
    input.setSelectionRange(1, 4);
    const focus = vi.spyOn(input, "focus");
    const event = mouseDown(input);
    expect(recover).not.toHaveBeenCalled();
    await vi.runOnlyPendingTimersAsync();
    expect(recover).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
    expect(input.value).toBe("已有草稿文字");
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 4]);
    expect(focus).not.toHaveBeenCalled();
  });

  it.each(["input", "textarea", "editable", "terminal"])("点击 %s 共用同一恢复入口", async (kind) => {
    const recover = setup();
    const el = document.createElement(kind === "input" || kind === "textarea" ? kind : "div");
    if (kind === "editable") el.setAttribute("contenteditable", "true");
    if (kind === "terminal") el.className = "xterm";
    document.body.append(el);
    mouseDown(el);
    await vi.runOnlyPendingTimersAsync();
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("正常页面焦点、右键、非输入区域、隐藏页面均不请求恢复", async () => {
    const recover = setup();
    const input = document.createElement("input");
    document.body.append(input);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    mouseDown(input);
    vi.mocked(document.hasFocus).mockReturnValue(false);
    mouseDown(input, 2);
    mouseDown(document.body);
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    mouseDown(input);
    await vi.runOnlyPendingTimersAsync();
    expect(recover).not.toHaveBeenCalled();
  });

  it("点击默认行为已恢复焦点时不重置页面，卸载时取消排队的恢复", async () => {
    const recover = setup();
    const input = document.createElement("input");
    document.body.append(input);
    mouseDown(input);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    await vi.runOnlyPendingTimersAsync();
    expect(recover).not.toHaveBeenCalled();
    vi.mocked(document.hasFocus).mockReturnValue(false);
    mouseDown(input);
    dispose?.();
    await vi.runOnlyPendingTimersAsync();
    expect(recover).not.toHaveBeenCalled();
  });

  it("恢复等待期间不重复请求；宿主拒绝后下次点击仍可重试", async () => {
    const recover = setup();
    let reject: (error: Error) => void = () => {};
    recover.mockImplementationOnce(() => new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
    const input = document.createElement("input");
    document.body.append(input);
    mouseDown(input);
    mouseDown(input);
    await vi.advanceTimersByTimeAsync(0);
    expect(recover).toHaveBeenCalledTimes(1);
    reject(new Error("unavailable"));
    await Promise.resolve();
    mouseDown(input);
    await vi.runOnlyPendingTimersAsync();
    expect(recover).toHaveBeenCalledTimes(2);
  });

  it("卸载监听后不再触发恢复", async () => {
    const recover = setup();
    const input = document.createElement("input");
    document.body.append(input);
    dispose?.();
    mouseDown(input);
    await vi.runOnlyPendingTimersAsync();
    expect(recover).not.toHaveBeenCalled();
  });
});
