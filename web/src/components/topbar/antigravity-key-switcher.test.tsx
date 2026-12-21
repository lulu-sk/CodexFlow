// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AntigravityKeyIndicator, AntigravityKeyManagerDialog, AntigravityKeySection } from "./antigravity-key-switcher";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: unknown) => (typeof options === "string" ? options : key) }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let keys: Record<"list" | "save" | "remove" | "setActive", ReturnType<typeof vi.fn>>;

const relay = { id: "p1", name: "Relay", baseUrl: "", model: "", keyHint: "••••3456" };

/** 按文本查找并点击按钮（弹窗渲染到 body）。 */
async function click(text: string) {
  const el = Array.from(document.body.querySelectorAll<HTMLElement>("button")).find((node) => node.textContent?.trim() === text);
  if (!el) throw new Error(`not found: ${text}`);
  await act(async () => el.click());
}

/** 模拟用户输入，触发 React 受控输入框的 onChange。 */
async function fill(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}

beforeEach(async () => {
  let activeId = "";
  keys = {
    list: vi.fn(async () => ({ ok: true, state: { activeId, profiles: [relay] } })),
    save: vi.fn(async () => ({ ok: true, state: { activeId, profiles: [relay] } })),
    remove: vi.fn(),
    setActive: vi.fn(async ({ id }: { id: string }) => { activeId = id; return { ok: true, state: { activeId, profiles: [relay] } }; }),
  };
  (window as any).host = { antigravity: { keys } };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<><span data-testid="indicator"><AntigravityKeyIndicator /></span><AntigravityKeySection /><AntigravityKeyManagerDialog /></>));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

it("悬停面板里切换 Key 后顶栏显示钥匙标记，并可在管理弹窗中新增 Key", async () => {
  const indicator = () => container.querySelector("[data-testid=indicator] svg");
  expect(indicator()).toBeNull();
  await click("Relay••••3456");
  expect(keys.setActive).toHaveBeenCalledWith({ id: "p1" });
  expect(indicator()).not.toBeNull();
  await click("跟随 CLI 配置");
  expect(indicator()).toBeNull();

  await click("管理");
  await click("添加 Key");
  const inputs = document.body.querySelectorAll("input");
  await fill(inputs[0] as HTMLInputElement, "New relay");
  await fill(inputs[1] as HTMLInputElement, "secret-key");
  keys.save.mockResolvedValueOnce({ ok: true, state: { activeId: "p2", profiles: [relay, { ...relay, id: "p2", name: "New relay" }] } });
  await click("保存并启用");
  expect(indicator()?.getAttribute("aria-label")).toBe("New relay");
  expect(document.querySelector('[data-cf-dialog-content="true"]')?.textContent).toContain("New relay使用中");
  expect(container.querySelector('[role="radio"][aria-checked=true]')?.textContent).toContain("New relay");
  expect(keys.setActive).toHaveBeenCalledTimes(2);
  expect(keys.save).toHaveBeenCalledWith({ name: "New relay", apiKey: "secret-key", baseUrl: "", model: "" });
});
