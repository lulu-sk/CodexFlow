// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { previewHost, terminalLabel } from "./panel";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: key => key.split(".").at(-1) }) }));

it("切换只影响保存后的新终端，临时限流、过期身份和密钥不能触发订阅切换", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { accountPreview: { Panel, save, cancel }, codex, providers } = previewHost;
  const node = document.createElement("div");
  const root = createRoot(node);
  /** 按设置页展示的操作名称点击按钮。 */
  function click(name) {
    const button = [...node.querySelectorAll("button")].find(item => item.textContent === name);
    act(() => button.click());
  }
  /** 查看预览中选中的新会话账号。 */
  function current() {
    return node.querySelector('[data-active="true"] strong').textContent;
  }
  try {
    act(() => root.render(<Panel theme="dark" />));
    click("codex");
    const first = terminalLabel("codex");
    expect(first).toContain("lin@example.com");
    click("exhaust");
    expect(current()).toBe("lin@example.com");
    click("switch");
    expect(current()).toBe("sky@example.com");
    expect(terminalLabel("codex")).toBe(first);
    cancel();
    act(() => root.render(<Panel key="reopen" theme="dark" />));
    act(() => node.querySelector('[role="switch"]').click());
    click("rateLimit");
    expect(current()).toBe("lin@example.com");
    click("exhaust");
    expect(current()).toBe("sky@example.com");
    save();
    expect(terminalLabel("codex")).toContain("sky@example.com");
    expect((await codex.getRateLimit()).snapshot.primary.usedPercent).toBe(18);
    click("exhaust");
    expect(node.querySelector('[role="status"]').textContent).toBe("none");
    expect(current()).toBe("sky@example.com");
    click("API Key");
    click("rateLimit");
    save();
    expect(node.querySelector('[role="switch"]')).toBeNull();
    expect((await providers.getUsageAuth("codex")).apiKey).toBe(true);
    expect(await codex.getRateLimit()).toEqual({ ok: false });
    expect(terminalLabel("codex")).toContain("API Key");
    expect(terminalLabel("")).toBe("");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("其余引擎分别演示额度用尽、手选账号和密钥，设置与真实顶栏共用示例数据", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { accountPreview: { Panel, save, cancel }, claude, gemini, antigravity, grok } = previewHost;
  const node = document.createElement("div");
  const root = createRoot(node);
  /** 在实际预览组件上按名称选择按钮。 */
  function click(name) {
    const button = [...node.querySelectorAll("button")].find(item => item.textContent === name);
    act(() => button.click());
  }
  const engines = { claude: "claude", gemini: "gemini", antigravity: "agy", grok: "grok" };
  try {
    act(() => root.render(<Panel theme="dark" />));
    for (const [engine, cmd] of Object.entries(engines)) {
      click(engine);
      expect(node.querySelector('[role="switch"]')).toBeNull();
      click(engine === "claude" ? "exhaust" : engine + "Exhaust");
      expect(node.querySelector('[role="status"]').textContent).toBe(engine + "Empty");
      expect(node.querySelector('[data-active="true"] strong').textContent).toBe("lin@example.com");
      click("choose");
      expect(terminalLabel(cmd)).toContain("lin@example.com");
    }
    save();
    expect((await claude.getUsage()).snapshot.windows.fiveHour.usedPercent).toBe(26);
    expect((await gemini.getUsage()).snapshot).toMatchObject({ projectId: "docs-site", buckets: [{ remainingFraction: 0.7 }, { remainingFraction: 0.96 }] });
    expect((await antigravity.getUsage()).snapshot.windows[1].remainingPercent).toBe(77);
    expect((await grok.getUsage()).snapshot.quota).toMatchObject({ usedPercent: 35, onDemandEnabled: true, onDemandUsedCents: 0 });
    for (const [engine, cmd] of Object.entries(engines)) {
      expect(terminalLabel(cmd)).toContain("sky@example.com");
      click(engine);
      click("API Key");
      click("rateLimit");
      expect(node.querySelector('[role="status"]').textContent).toBe("keyLimited");
      expect(node.querySelector(".account-row, input")).toBeNull();
      if (engine === "antigravity") act(() => node.querySelectorAll('[role="radio"]')[2].click());
    }
    save();
    expect(await claude.getUsage()).toEqual({ ok: false });
    expect(await gemini.getUsage()).toEqual({ ok: false });
    expect(await grok.getUsage()).toEqual({ ok: true, apiKey: true });
    expect(terminalLabel("agy")).toContain("Sandbox");
    expect(terminalLabel("agy --model gemini-pro")).toBe(terminalLabel("agy"));
    expect(antigravity.keys.save).toBeUndefined();
    click("antigravity");
    click("cliDefault");
    cancel();
    expect((await antigravity.keys.list()).state.activeId).toBe("sandbox");
    await antigravity.keys.setActive({ id: "" });
    expect(terminalLabel("agy")).toContain("sky@example.com");
    expect(terminalLabel("grok")).toContain("API Key");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("模拟清缓存按勾选项保留五个引擎的账号记录", async () => {
  vi.stubGlobal("location", new URL("https://example.test/preview/?accounts=codex&v1&clearCache"));
  vi.resetModules();
  try {
    const { previewHost, useAccountFixtures } = await import("./panel");
    const host = { ...previewHost, utils: {} };
    useAccountFixtures(host);
    const before = await host.storage.getAppDataInfo();
    const kept = await host.storage.clearAppData({ preserveSettings: true });
    expect(kept.note).toContain("已保留");
    expect((await host.storage.getAppDataInfo()).totalBytes).toBe(before.totalBytes - kept.bytesFreed);
    expect((await host.codex.listAuthBackups()).items).toHaveLength(3);
    for (const providerId of ["claude", "gemini", "antigravity", "grok"])
      expect(await host.providers.accounts({ providerId, action: "list" })).toMatchObject({ current: "lin", items: [{ id: "sky" }] });

    const cleared = await host.storage.clearAppData({ preserveSettings: false });
    expect(cleared.note).toContain("已清除");
    expect((await host.storage.getAppDataInfo()).totalBytes).toBe(before.totalBytes - kept.bytesFreed - cleared.bytesFreed);
    expect((await host.codex.listAuthBackups()).items).toEqual([]);
    for (const providerId of ["claude", "gemini", "antigravity", "grok"])
      expect(await host.providers.accounts({ providerId, action: "list" })).toMatchObject({ current: "lin", items: [] });
  } finally {
    vi.unstubAllGlobals();
  }
});
