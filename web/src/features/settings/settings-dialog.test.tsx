// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import SettingsDialog, { type SettingsDialogProps } from "./settings-dialog";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n/setup", () => ({ listAvailableLanguages: async () => ["en"] }));

it("只在进入对应设置栏目时探测，并在本次打开期间复用目录统计", async () => {
  const storage = {
    getAppDataInfo: vi.fn().mockResolvedValue({ ok: false }),
    listAutoProfiles: vi.fn().mockResolvedValue({ ok: true, items: [] }),
    listWorktreeProfiles: vi.fn().mockResolvedValue({ ok: true, items: [] }),
  };
  const sessionRoots = vi.fn().mockResolvedValue([]);
  const listDistros = vi.fn().mockResolvedValue({ ok: true, distros: ["Ubuntu"] });
  const getHomeDir = vi.fn().mockResolvedValue({ ok: false });
  const detectPwsh = vi.fn()
    .mockResolvedValueOnce({ ok: false, error: "timeout" })
    .mockResolvedValue({ ok: true, available: true, path: "pwsh.exe" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { storage, settings: { sessionRoots }, wsl: { listDistros }, utils: { getHomeDir, detectPwsh } });
  const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { value: vi.fn(), configurable: true });
  const root = createRoot(document.createElement("div"));
  const values = { locale: "en" } as SettingsDialogProps["values"];
  const onChange = vi.fn();
  /** 切换设置的打开状态。 */
  const render = (open: boolean) => act(async () => root.render(
    <SettingsDialog open={open} values={values} onOpenChange={onChange} onSave={onChange} />,
  ));
  /** 点击侧栏中的栏目。 */
  const selectSection = (section: string) => act(async () => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>("nav button"))
      .find((item) => item.textContent?.includes(`settings:sections.${section}.title`));
    expect(button).toBeDefined();
    button?.click();
  });

  try {
    await render(true);
    const probes = [...Object.values(storage), sessionRoots, listDistros, getHomeDir, detectPwsh];
    for (const probe of probes) expect(probe).not.toHaveBeenCalled();

    await selectSection("providers");
    expect(listDistros).toHaveBeenCalledOnce();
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
