// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import SettingsDialog, { type SettingsDialogProps } from "./settings-dialog";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n/setup", () => ({ listAvailableLanguages: async () => ["en"] }));

it("按栏目探测环境，回显快捷开关，并保留数据与存储各组的操作入口", async () => {
  const storage = {
    getAppDataInfo: vi.fn().mockResolvedValue({ ok: false }),
    listAutoProfiles: vi.fn().mockResolvedValue({ ok: true, items: [] }),
    listWorktreeProfiles: vi.fn().mockResolvedValue({ ok: true, items: [] }),
  };
  const history = {
    findEmptySessions: vi.fn()
      .mockResolvedValueOnce({ ok: true, networkIncomplete: true, candidates: [
        { id: "empty-session", providerId: "gemini", title: "示例空会话", filePath: "/workspace/session-example.jsonl" },
      ] })
      .mockResolvedValue({ ok: false }),
    trashMany: vi.fn(),
    detailCacheInfo: vi.fn().mockResolvedValue({ ok: true, value: { path: "/workspace/cache", bytes: 1024, legacyBytes: 0 } }),
    detailCacheClear: vi.fn().mockResolvedValue({ ok: true, value: { releasedBytes: 1024, inUseBytes: 0 } }),
  };
  const sessionRoots = vi.fn().mockResolvedValue([]);
  const listDistros = vi.fn().mockResolvedValue({ ok: true, distros: ["Ubuntu"] });
  const getHomeDir = vi.fn().mockResolvedValue({ ok: false });
  const detectPwsh = vi.fn()
    .mockResolvedValueOnce({ ok: false, error: "timeout" })
    .mockResolvedValue({ ok: true, available: true, path: "pwsh.exe" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { history, storage, settings: { sessionRoots }, wsl: { listDistros }, utils: { getHomeDir, detectPwsh } });
  const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { value: vi.fn(), configurable: true });
  const root = createRoot(document.createElement("div"));
  const values = { locale: "en" } as SettingsDialogProps["values"];
  values.providers = { activeId: "codex", items: [{ id: "codex" }], env: { codex: { terminal: "pwsh", distro: "ExampleLinux" } } };
  const onChange = vi.fn();
  /** 切换设置的打开状态。 */
  const render = (open: boolean, codexUltrafastMenu = false) => act(async () => root.render(
    <SettingsDialog open={open} values={{ ...values, codexUltrafastMenu }} onOpenChange={onChange} onSave={onChange} />,
  ));
  /** 点击侧栏中的栏目。 */
  const selectSection = (section: string) => act(async () => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>("nav button"))
      .find((item) => item.textContent?.includes(`settings:sections.${section}.title`));
    expect(button).toBeDefined();
    button?.click();
  });
  /** 点击指定范围内唯一的操作按钮。 */
  const clickButton = (label: string, scope: ParentNode = document) => act(async () => {
    const buttons = Array.from(scope.querySelectorAll("button")).filter((button) => button.textContent?.trim() === label);
    expect(buttons).toHaveLength(1);
    buttons[0].click();
  });

  try {
    await render(true);
    const probes = [...Object.values(storage), ...Object.values(history), sessionRoots, listDistros, getHomeDir, detectPwsh];
    for (const probe of probes) expect(probe).not.toHaveBeenCalled();

    await selectSection("providers");
    const ultrafast = Array.from(document.querySelectorAll("label")).find((label) =>
      label.textContent?.includes("settings:providers.codexUltrafast.label"),
    )?.querySelector("input");
    expect(ultrafast?.checked).toBe(false);
    await render(true, true);
    expect(ultrafast?.checked).toBe(true);
    await render(true, false);
    expect(ultrafast?.checked).toBe(false);
    expect(listDistros).not.toHaveBeenCalled();
    expect(detectPwsh).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("settings:terminalMode.pwshUnknown");
    await selectSection("gitWorktree");
    expect(getHomeDir).toHaveBeenCalledOnce();
    await selectSection("providers");
    expect(document.body.textContent).toContain("settings:terminalMode.pwshDetected");
    for (const probe of [...Object.values(storage), sessionRoots]) expect(probe).not.toHaveBeenCalled();

    await selectSection("data");
    expect(sessionRoots).toHaveBeenCalledTimes(5);
    for (const probe of Object.values(storage)) expect(probe).toHaveBeenCalledOnce();
    expect(Array.from(document.querySelectorAll("[aria-labelledby^='settings-storage-'] h3"), (item) => item.textContent)).toEqual([
      "settings:dataStorage.sessionFiles", "settings:appData.label", "settings:dataStorage.instances",
    ]);
    const cache = document.querySelector("[aria-labelledby='settings-storage-cache']")!;
    expect(cache.textContent).toContain("settings:appData.clean");
    expect(cache.textContent).toContain("historyCache.usage");
    await clickButton("historyCache.clean", cache);
    expect(history.detailCacheClear).toHaveBeenCalledOnce();
    expect(history.detailCacheInfo).toHaveBeenCalledTimes(2);
    await clickButton("settings:appData.clean", cache);
    const cacheConfirmation = Array.from(document.querySelectorAll("[data-cf-dialog-content]")).find((item) =>
      item.textContent?.includes("settings:appData.cleanConfirmTitle"),
    );
    expect(cacheConfirmation?.textContent).toContain("settings:appData.preserveSettings.label");
    expect(history.detailCacheClear).toHaveBeenCalledOnce();
    await clickButton("common:cancel", cacheConfirmation!);

    const advanced = Array.from(document.querySelectorAll("details")).find((item) =>
      item.querySelector("summary")?.textContent?.trim() === "settings:dataStorage.advanced",
    );
    expect(advanced?.open).toBe(false);
    expect(advanced?.textContent).toContain("settings:appData.fullPurge");
    expect(cache.textContent).not.toContain("settings:appData.fullPurge");

    await clickButton("settings:historyCleanup.scan");
    const results = document.querySelector("[aria-labelledby='settings-empty-sessions-title']");
    expect(results?.textContent).toContain("providers:items.gemini");
    expect(results?.textContent).toContain("示例空会话");
    expect(results?.textContent).toContain("settings:cleanupConfirm.networkIncomplete");
    expect(history.trashMany).not.toHaveBeenCalled();
    await clickButton("common:cancel", results!);

    await clickButton("settings:historyCleanup.scan");
    expect(document.body.textContent).toContain("settings:historyCleanup.scanFailed");
    expect(document.body.textContent).toContain("settings:historyCleanup.failureTitle");
    expect(document.body.textContent).not.toContain("settings:cleanupConfirm.empty");
    await clickButton("common:ok", Array.from(document.querySelectorAll("[data-cf-dialog-content]")).find((item) =>
      item.textContent?.includes("settings:historyCleanup.scanFailed"),
    )!);

    await selectSection("basic");
    await selectSection("data");
    for (const probe of Object.values(storage)) expect(probe).toHaveBeenCalledOnce();

    await render(false);
    await render(true);
    for (const probe of Object.values(storage)) expect(probe).toHaveBeenCalledOnce();
    await selectSection("data");
    for (const probe of Object.values(storage)) expect(probe).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    vi.unstubAllGlobals();
  }
});
