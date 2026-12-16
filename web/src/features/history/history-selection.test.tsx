// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HistorySession } from "@/app/app-shared";
import { HistorySelectionBar, useHistorySelection } from "./history-selection";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const sessions: HistorySession[] = ["first", "middle", "last", "extra"].map((id) => ({
  id, title: id, filePath: "/examples/" + id, date: "", providerId: "claude", messages: [],
}));
const open = vi.fn();
const remove = vi.fn();
let root: ReturnType<typeof createRoot>;

/** 测试勾选和工具栏共用的状态，分组行本身不可删除。 */
function Sidebar({ items, scope }: { items: HistorySession[]; scope: string }) {
  const model = useHistorySelection([{ kind: "group" }, ...items.map((session) =>
    ({ kind: "session" as const, node: { session } }))], scope, "first", remove);
  return <div onKeyDown={model.onKeyDown}>
    <HistorySelectionBar model={model} />
    <input />
    {items.map((item) => <button id={item.id} key={item.id}
      aria-pressed={!!model.selection?.paths.has(item.filePath!)}
      onContextMenu={() => model.onRowContextMenu(item)}
      onClick={(event) => model.onRowClick(event, item, () => open(item))}>{item.title}</button>)}
  </div>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

/** 保留组件实例以模拟展开、滚动加载与切换项目。 */
function render(items = sessions, scope = "project") {
  act(() => root.render(<Sidebar items={items} scope={scope} />));
}

/** 发送一次带可选修饰键的鼠标点击。 */
function click(selector: string, options: MouseEventInit = {}) {
  act(() => { document.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { ...options, bubbles: true })); });
}

/** 在指定行触发右键菜单。 */
function rightClick(selector: string) {
  act(() => { document.querySelector(selector)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2 })); });
}

/** 从指定元素发出键盘操作。 */
function key(selector: string, key: string, ctrlKey = false) {
  act(() => { document.querySelector(selector)!.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true })); });
}

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("普通单击打开历史，Ctrl 点选、Shift 连选和整行取消勾选不会打开会话", () => {
  render();
  click("#first");
  click("#middle", { ctrlKey: true });
  click("#extra", { shiftKey: true });
  click("#last");
  expect(open).toHaveBeenCalledOnce();
  key("#last", "Delete");
  expect(remove).toHaveBeenCalledWith([sessions[1], sessions[3]], true);
  key("#middle", "Escape");
  expect(document.querySelector("[aria-pressed=true]")).toBeNull();
  expect(document.querySelector('[aria-label="history:multiSelect"]')).toBeTruthy();
});

it("右键已选行保留整组，右键未选行只选该行，顶部不再出现删除按钮", () => {
  render();
  rightClick("#first");
  expect(document.querySelector('[aria-label="history:multiSelect"]')).toBeTruthy();
  click("#last", { ctrlKey: true });
  click("#first");
  rightClick("#last");
  expect(document.querySelector('[aria-label="history:deleteSelected"]')).toBeNull();
  key("#last", "Delete");
  expect(remove).toHaveBeenCalledWith([sessions[0], sessions[2]], true);
  rightClick("#middle");
  key("#middle", "Delete");
  expect(remove).toHaveBeenLastCalledWith([sessions[1]], true);
  expect(open).not.toHaveBeenCalled();
});

it("全选不自动追加新页，折叠项退出选择，部分删除后只保留失败项", () => {
  render(sessions.slice(0, 3));
  click('[aria-label="history:multiSelect"]');
  click('[aria-label="history:selectAll"]');
  render();
  expect(document.querySelector("#extra")?.getAttribute("aria-pressed")).toBe("false");
  render(sessions.slice(1));
  key("#middle", "Delete");
  expect(remove).toHaveBeenCalledWith(sessions.slice(1, 3), true);
  render(sessions.slice(2));
  key("#last", "Delete");
  expect(remove).toHaveBeenLastCalledWith([sessions[2]], true);
  render(sessions.slice(3));
  expect(document.querySelector('[aria-label="history:multiSelect"]')).toBeTruthy();
});

it("搜索框保留自身快捷键，切换项目或搜索范围清空选择", () => {
  render();
  key("input", "a", true);
  expect(document.querySelector("[aria-pressed=true]")).toBeNull();
  key("#first", "a", true);
  key("input", "Delete");
  expect(remove).not.toHaveBeenCalled();
  expect(document.querySelectorAll("[aria-pressed=true]")).toHaveLength(4);
  render(sessions.slice(0, 2), "other");
  expect(document.querySelector("[aria-pressed=true]")).toBeNull();
});
