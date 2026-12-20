// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { showNotice } from "@/lib/message-dialog";
import { HistoryDetailScrollArea } from "./history-detail-scroll-area";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/lib/message-dialog", () => ({ showNotice: vi.fn() }));
const copyText = vi.fn();
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { utils: { copyText: copyText.mockResolvedValue({ ok: true }) } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(<>
    <aside>侧栏</aside>
    <HistoryDetailScrollArea tabIndex={0}>
      <div data-history-search-scope>
        <p>前文<strong>选中</strong>后文</p>
        <pre><code>{"  first\n  second"}</code></pre>
        <a onContextMenu={event => event.preventDefault()}>文件路径</a>
        <input />
        <p>另一段</p>
      </div>
    </HistoryDetailScrollArea>
  </>));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** 发出真实可取消的右键事件，检查是否由详情接管。 */
function rightClick(selector: string) {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  act(() => { document.querySelector(selector)!.dispatchEvent(event); });
  return event.defaultPrevented;
}

it("在焦点和选区改变后仍按右键时的原文复制，保留换行与缩进", async () => {
  const code = document.querySelector("code")!.firstChild!;
  const selection = document.getSelection()!;
  selection.setBaseAndExtent(code, 10, code, 0);
  expect(rightClick("code")).toBe(true);
  expect(document.activeElement?.textContent).toBe("copyBlock");
  selection.removeAllRanges();
  await act(async () => document.querySelector<HTMLButtonElement>("[role=menuitem]")!.click());
  expect(copyText).toHaveBeenCalledWith("  first\n  ");
  expect(document.querySelector("[role=menu]")).toBeNull();
});

it("全选只扩大到当前段落，跨内容块时仅提供复制", () => {
  const selection = document.getSelection()!;
  selection.selectAllChildren(document.querySelector("strong")!);
  rightClick("strong");
  const items = document.querySelectorAll<HTMLButtonElement>("[role=menuitem]");
  expect(items[1].textContent).toBe("selectBlock");
  act(() => items[1].click());
  expect(selection.toString()).toBe("前文选中后文");
  expect(document.activeElement?.classList.contains("cf-scroll-area")).toBe(true);
  selection.setBaseAndExtent(document.querySelector("strong")!.firstChild!, 0, document.querySelector("p:last-child")!.firstChild!, 1);
  rightClick("strong");
  expect(document.querySelectorAll("[role=menuitem]")).toHaveLength(1);
});

it("无选文、外部选区、输入框和已有右键处理均不弹出正文菜单", () => {
  const selection = document.getSelection()!;
  expect(rightClick("p")).toBe(false);
  selection.selectAllChildren(document.querySelector("aside")!);
  expect(rightClick("p")).toBe(false);
  selection.selectAllChildren(document.querySelector("[data-history-search-scope]")!);
  expect(rightClick("input")).toBe(false);
  rightClick("a");
  expect(document.querySelector("[role=menu]")).toBeNull();
});

it("滚动时关闭菜单", () => {
  document.getSelection()!.selectAllChildren(document.querySelector("strong")!);
  expect(rightClick("strong")).toBe(true);
  act(() => { document.querySelector(".cf-scroll-area")!.dispatchEvent(new Event("scroll")); });
  expect(document.querySelector("[role=menu]")).toBeNull();
});

it("复制失败时给出提示", async () => {
  document.getSelection()!.selectAllChildren(document.querySelector("strong")!);
  copyText.mockResolvedValueOnce({ ok: false });
  rightClick("strong");
  await act(async () => document.querySelector<HTMLButtonElement>("[role=menuitem]")!.click());
  expect(showNotice).toHaveBeenCalledWith("copyTextFailed");
});
