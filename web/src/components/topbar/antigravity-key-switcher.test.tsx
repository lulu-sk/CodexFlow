// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AntigravityKeySwitcher } from "./antigravity-key-switcher";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: unknown) => (typeof options === "string" ? options : key) }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLDivElement;
let keys: Record<"list" | "save" | "remove" | "setActive", ReturnType<typeof vi.fn>>;

const relay = { id: "p1", name: "Relay", baseUrl: "", model: "", keyHint: "••••3456" };

/** 按文本查找并点击按钮或菜单项（菜单与弹窗都渲染到 body）。 */
async function click(text: string) {
  const el = Array.from(document.body.querySelectorAll<HTMLElement>("button, [data-dropdown-menu-content] > div")).find((node) => node.textContent?.trim() === text);
  if (!el) throw new Error(`not found: ${text}`);
  await act(async () => el.click());
}

beforeEach(async () => {
  keys = {
    list: vi.fn(async () => ({ ok: true, state: { activeId: "", profiles: [relay] } })),
    save: vi.fn(async () => ({ ok: true, state: { activeId: "", profiles: [relay] } })),
    remove: vi.fn(),
    setActive: vi.fn(async ({ id }: { id: string }) => ({ ok: true, state: { activeId: id, profiles: [relay] } })),
  };
  (window as any).host = { antigravity: { keys } };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<AntigravityKeySwitcher />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

it("顶栏切换到某个 Key 后显示其名称，并可在弹窗中新增 Key", async () => {
  expect(container.textContent).toContain("官方登录");
  await click("官方登录");
  await click("Relay••••3456");
  expect(keys.setActive).toHaveBeenCalledWith({ id: "p1" });
  expect(container.textContent).toContain("Relay");

  await click("Relay");
  await click("管理 API Key…");
  await click("添加 Key");
  const inputs = document.body.querySelectorAll("input");
  const fill = async (input: HTMLInputElement, value: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
  };
  await fill(inputs[0] as HTMLInputElement, "New relay");
  await fill(inputs[1] as HTMLInputElement, "secret-key");
  await click("保存");
  expect(keys.save).toHaveBeenCalledWith({ name: "New relay", apiKey: "secret-key", baseUrl: "", model: "" });
});
