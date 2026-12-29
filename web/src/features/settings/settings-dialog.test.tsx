// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act } from "react";
import * as messages from "@/lib/message-dialog";
import { previewAppLanguage } from "@/i18n/setup";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MessageDialogHost } from "@/components/ui/message-dialog";
import SettingsDialog, { type SettingsDialogProps } from "./settings-dialog";
import { TraySection } from "./tray-section";
import { readFileSync } from "node:fs";
import { loadEngineRoots } from "./engine-files";
import { CaptureSettingsSection } from "../capture/capture-settings";
import { normalizeCapture } from "../../../../electron/captureSettings";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n/setup", () => ({ listAvailableLanguages: async () => ["en", "zh"], previewAppLanguage: vi.fn() }));

it("账号页等三秒再确认，只有勾选不再提醒并继续才保存", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const confirmedStartupOptions = ["aiControl", "experimentalAccounts"];
  const getUsageAuth = vi.fn().mockResolvedValue({ ok: false });
  const update = vi.fn(async ({ confirmedStartupOptions: additions }: { confirmedStartupOptions: string[] }) => {
    confirmedStartupOptions.push(...additions);
    return { confirmedStartupOptions };
  });
  vi.stubGlobal("host", {
    settings: { get: vi.fn(async () => ({ confirmedStartupOptions })), update },
    providers: { getUsageAuth },
  });
  const root = createRoot(document.createElement("div"));
  const values = { locale: "en" } as SettingsDialogProps["values"];

  /** 用不同的键重新挂载设置窗口，确认记录来自应用设置。 */
  const render = (key: number) => act(async () => root.render(<>
    <SettingsDialog key={key} open values={values} onOpenChange={vi.fn()} onSave={vi.fn()} />
    <MessageDialogHost />
  </>));
  /** 点击指定栏目。 */
  const select = (name: string) => act(async () => {
    Array.from(document.querySelectorAll<HTMLButtonElement>("nav button"))
      .find(button => button.textContent === "settings:sections." + name + ".title")!.click();
  });
  /** 读取当前栏目。 */
  const active = () => document.querySelector('nav [aria-current="page"]')?.textContent;
  /** 查找设置窗口上方的风险弹窗。 */
  const popup = () => document.querySelector('[role="alertdialog"]');
  /** 读取弹窗中的确认按钮及禁用状态。 */
  const continueButton = () => popup()?.querySelector<HTMLButtonElement>("button:not([data-cf-dialog-cancel])");
  /** 读取弹窗中不再提醒的勾选项。 */
  const dontRemind = () => popup()?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  try {
    await render(1);
    await select("notifications");
    await select("accounts");
    expect(popup()?.textContent).toContain("settings:accounts.experimentalNotice");
    expect(popup()?.textContent).toContain("settings:accounts.experimentalDontRemind");
    expect(dontRemind()?.checked).toBe(false);
    expect(continueButton()?.disabled).toBe(true);
    expect(getUsageAuth).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(2999); });
    expect(continueButton()?.disabled).toBe(true);
    await act(async () => continueButton()!.click());
    expect(update).not.toHaveBeenCalled();
    await act(async () => dontRemind()!.click());
    expect(dontRemind()?.checked).toBe(true);
    await act(async () => popup()!.querySelector<HTMLButtonElement>("[data-cf-dialog-cancel]")!.click());
    expect(popup()).toBeNull();
    expect(active()).toBe("settings:sections.notifications.title");
    expect(getUsageAuth).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();

    await select("accounts");
    expect(continueButton()?.disabled).toBe(true);
    expect(dontRemind()?.checked).toBe(false);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(continueButton()?.disabled).toBe(false);
    await act(async () => continueButton()!.click());
    expect(update).not.toHaveBeenCalled();
    expect(active()).toBe("settings:sections.accounts.title");
    expect(getUsageAuth).toHaveBeenCalled();

    await render(2);
    await select("accounts");
    expect(dontRemind()?.checked).toBe(false);
    await act(async () => dontRemind()!.click());
    await act(async () => { vi.advanceTimersByTime(3000); });
    await act(async () => continueButton()!.click());
    expect(update.mock.calls).toEqual([[{ confirmedStartupOptions: ["experimentalAccountsDontRemind"] }]]);
    expect(active()).toBe("settings:sections.accounts.title");

    await render(3);
    await select("accounts");
    expect(popup()).toBeNull();
    expect(active()).toBe("settings:sections.accounts.title");
    expect(update).toHaveBeenCalledOnce();
  } finally {
    if (popup()) await act(async () => popup()!.querySelector<HTMLButtonElement>("[data-cf-dialog-cancel]")!.click());
    act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("滚动只发生在设置正文，无障碍标题的定位不能逃到弹窗外层", () => {
  const style = document.createElement("style");
  const css = readFileSync("web/src/features/settings/settings-dialog.css", "utf8");
  // jsdom 不解析容器查询，只装载定位和滚动规则。
  style.textContent = css.split("@media")[0];
  const dialog = document.createElement("div");
  dialog.className = "cf-panel cf-settings";
  dialog.innerHTML = '<div class="settings-scroll"><legend class="sr-only"></legend></div>';
  document.head.append(style);
  document.body.append(dialog);
  try {
    expect(getComputedStyle(dialog).overflow).toBe("hidden");
    expect(getComputedStyle(dialog.firstElementChild!).position).toBe("relative");
  } finally { style.remove(); dialog.remove(); }
});

it("停止录屏的快捷键不能清空，暂停键可以", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { capture: { storage: vi.fn().mockRejectedValue(Error("missing")) } });
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const onChange = vi.fn();
  /** 对指定快捷键框按下退格键。 */
  const erase = async (id: string) => {
    const field = box.querySelector<HTMLButtonElement>(`[data-cf-shortcut-recorder="${id}"]`)!;
    await act(async () => field.click());
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true })); });
    return field;
  };
  try {
    await act(async () => root.render(<CaptureSettingsSection value={normalizeCapture()} onChange={onChange} />));
    const stop = await erase("stop");
    expect(onChange).not.toHaveBeenCalled();
    expect(stop.dataset.cfRecording).toBe("false");
    expect(stop.parentElement!.querySelectorAll("button")).toHaveLength(1);
    const pause = await erase("pause");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(pause.parentElement!.querySelectorAll("button")).toHaveLength(2);
  } finally {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
  }
});

it("按栏目探测环境，回显快捷开关，并保留数据与存储各组的操作入口", async () => {
  const storage = {
    getAppDataInfo: vi.fn().mockResolvedValue({ ok: true, path: "/profile/data", totalBytes: 0 }),
    listAutoProfiles: vi.fn().mockResolvedValue({ ok: true, items: [] }),
    listWorktreeProfiles: vi.fn().mockResolvedValue({ ok: true, items: [] }),
  };
  const capture = {
    storage: vi.fn().mockResolvedValue({history:{folder:"/example/captures",bytes:3145728,limitBytes:4194304,
      sizes:{screens:786432,pins:262144,openPins:2097152},counts:{screens:1,areas:2,pins:3,openPins:1},revision:"original"}}),
    clearHistory: vi.fn().mockResolvedValue({ok:true}),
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
  const sessionRoots = vi.fn(async ({ providerId }: { providerId: string }) => {
    if (providerId === "codex") return ["/profile/.codex/sessions", "/other/.codex"];
    if (providerId === "antigravity") return ["/profile/.gemini/antigravity-cli/brain"];
    if (providerId === "grok") return ["/profile/.grok/sessions"];
    return [`/profile/.${providerId}`];
  });
  const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
  const createGlobalRule = vi.fn().mockResolvedValue({ ok: true });
  const openPath = vi.fn().mockResolvedValue({ ok: false });
  const reset = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  const pathExists = vi.fn().mockResolvedValue({ ok: true, exists: true, isFile: true });
  const notice = vi.spyOn(messages, "showNotice").mockImplementation(() => {});
  const listDistros = vi.fn().mockResolvedValue({ ok: true, distros: ["Ubuntu"] });
  const getHomeDir = vi.fn().mockResolvedValue({ ok: false });
  const detectPwsh = vi.fn()
    .mockResolvedValueOnce({ ok: false, error: "timeout" })
    .mockResolvedValue({ ok: true, available: true, path: "pwsh.exe" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { history, storage, capture, debug: { reset }, settings: { sessionRoots, createGlobalRule }, wsl: { listDistros }, utils: { getHomeDir, detectPwsh, pathExists, openPathAtPosition, openPath } });
  const root = createRoot(document.createElement("div"));
  const values = { locale: "en" } as SettingsDialogProps["values"];
  values.providers = {
    activeId: "codex",
    items: [{ id: "codex" }, { id: "grok", iconDataUrl: "light.svg", iconDataUrlDark: "dark.svg" }],
    env: { codex: { terminal: "pwsh", distro: "ExampleLinux" } },
  };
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
    const slider = document.querySelector(".cf-model-slider")!;
    expect(slider.getAttribute("data-motion")).toBe("smooth");
    /** 从设置页共用的下拉框选择档位外观。 */
    const chooseStyle = async (current: string, next: string) => {
      await clickButton("settings:effortStyle." + current);
      const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'))
        .find(item => item.textContent === "settings:effortStyle." + next);
      expect(option).toBeDefined();
      await act(async () => option!.click());
    };
    await chooseStyle("smooth", "quick");
    await chooseStyle("stars", "dots");
    const group = slider.closest("section")!;
    await act(async () => group.querySelector<HTMLButtonElement>('[aria-label="settings:effortStyle.mint"]')!.click());
    expect(slider.getAttribute("style")).toContain("#00a8cb");
    await act(async () => group.querySelector<HTMLButtonElement>('[aria-label="settings:effortStyle.custom"]')!.click());
    expect(group.querySelectorAll('input[type="color"]')).toHaveLength(3);
    await act(async () => group.querySelector<HTMLInputElement>('[role="switch"]')!.click());
    expect(slider.getAttribute("data-meteor")).toBe("false");
    expect(slider.getAttribute("data-motion")).toBe("quick");
    expect(slider.getAttribute("data-particles")).toBe("dots");
    await clickButton("settings:effortStyle.reset");
    expect(slider.getAttribute("data-meteor")).toBe("true");
    expect(slider.getAttribute("style")).toContain("#087aff");
    expect(slider.getAttribute("data-motion")).toBe("smooth");
    expect(slider.getAttribute("data-particles")).toBe("stars");
    const probes = [...Object.values(storage), ...Object.values(history), sessionRoots, listDistros, getHomeDir, detectPwsh];
    for (const probe of probes) expect(probe).not.toHaveBeenCalled();

    await selectSection("providers");
    const control = Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="switch"]'))
      .find(button => button.textContent?.includes("settings:startupOptions.aiControl.label"));
    expect(control?.getAttribute("aria-checked")).toBe("false");
    expect(document.body.textContent).not.toContain("settings:controlPermissions.title");
    await act(async () => control!.click());
    expect(control?.getAttribute("aria-checked")).toBe("true");
    expect(document.body.textContent).toContain("settings:controlPermissions.title");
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
    expect(pathExists.mock.calls).toEqual([["/profile/.codex/AGENTS.md"], ["/other/.codex/AGENTS.md"]]);
    await selectSection("gitWorktree");
    expect(getHomeDir).toHaveBeenCalledOnce();
    const gitPath = document.querySelector<HTMLInputElement>('input[aria-label="settings:gitWorktree.gitPath.label"]');
    expect(gitPath?.placeholder).toMatch(/git\.exe$/);
    expect(gitPath?.value).toBe("");
    await selectSection("providers");
    expect(document.body.textContent).toContain("settings:terminalMode.pwshDetected");
    for (const probe of Object.values(storage)) expect(probe).not.toHaveBeenCalled();
    expect(sessionRoots).toHaveBeenCalledOnce();
    expect(sessionRoots).toHaveBeenCalledWith({ providerId: "codex" });
    const otherRule = document.querySelector<HTMLButtonElement>('button[title="/other/.codex/AGENTS.md"]');
    expect(otherRule?.textContent).toContain("AGENTS.md");
    await act(async () => otherRule?.click());
    expect(openPathAtPosition).toHaveBeenCalledWith("/other/.codex/AGENTS.md", { line: 1 });
    await clickButton("providers:items.antigravity");
    expect(document.body.textContent).toContain("engineRoots.sharedHint");
    expect(document.body.textContent).not.toContain("config.toml");
    openPathAtPosition.mockResolvedValueOnce({ ok: false, editorUnavailable: true });
    await clickButton("engineRoots.actions.editConfigsettings.json");
    expect(notice).toHaveBeenCalledWith("ideOpen.failed");
    expect(openPathAtPosition).toHaveBeenLastCalledWith("/profile/.gemini/antigravity-cli/settings.json", { line: 1 });
    expect(createGlobalRule).not.toHaveBeenCalled();
    pathExists.mockResolvedValue({ ok: true, exists: false });
    await clickButton("providers:items.grok");
    const darkIcon = document.querySelector<HTMLInputElement>('[aria-label="settings:providers.fields.iconDarkEnable"]')!;
    expect(darkIcon.checked).toBe(true);
    await act(async () => darkIcon.click());
    expect(darkIcon.checked).toBe(false);
    expect(Array.from(document.querySelectorAll("details img"), (img) => img.getAttribute("src"))).toEqual(["light.svg", "light.svg"]);
    expect(createGlobalRule).not.toHaveBeenCalled();
    await clickButton("engineRoots.actions.editConfigconfig.toml");
    expect(notice).toHaveBeenCalledWith("engineRoots.configMissing");
    expect(createGlobalRule).not.toHaveBeenCalled();
    createGlobalRule.mockResolvedValueOnce({ ok: false });
    await clickButton("engineRoots.actions.addRuleAGENTS.md");
    expect(notice).toHaveBeenCalledWith("engineRoots.createFailed");
    expect(openPathAtPosition).toHaveBeenCalledTimes(2);
    await clickButton("engineRoots.actions.addRuleAGENTS.md");
    expect(createGlobalRule).toHaveBeenLastCalledWith({ providerId: "grok", root: "/profile/.grok" });
    expect(openPathAtPosition).toHaveBeenLastCalledWith("/profile/.grok/AGENTS.md", { line: 1 });
    expect(document.body.textContent).toContain("engineRoots.actions.editRule");
    pathExists.mockResolvedValue({ ok: true, exists: true, isFile: true });
    await clickButton("providers:items.terminal");
    expect(document.body.textContent).not.toContain("engineRoots.actions.editRule");

    await selectSection("data");
    expect(sessionRoots).toHaveBeenCalledTimes(5);
    expect(document.querySelector('details button[title="/profile/.codex/config.toml"]')).toBeTruthy();
    expect(document.body.textContent).toContain("/profile/.grok/sessions");
    expect(document.body.textContent).toContain("/profile/.gemini/antigravity-cli/brain");
    for (const probe of Object.values(storage)) expect(probe).toHaveBeenCalledOnce();
    expect(Array.from(document.querySelectorAll("[aria-labelledby^='settings-storage-'] h3"), (item) => item.textContent)).toEqual([
      "settings:dataStorage.sessionFiles", "settings:appData.label", "settings:dataStorage.instances",
    ]);
    const cache = document.querySelector("[aria-labelledby='settings-storage-cache']")!;
    const records = document.querySelector('[aria-label="capture:instanceHistory"]')!;
    expect(records.textContent).toContain("/example/captures");
    const meter = records.querySelector('[role="meter"]')!;
    expect(meter.getAttribute("aria-valuetext")).toBe("1.00 MB / 4.00 MB");
    expect(meter.getAttribute("aria-valuenow")).toBe("25");
    expect(records.textContent).toContain("25%");
    expect(records.textContent).toContain("768 KB");
    expect(records.textContent).toContain("256 KB");
    expect(records.querySelector('input[type="checkbox"]')).toBeNull();
    await clickButton("capture:clearRecords",records);
    expect(records.querySelectorAll('input:checked')).toHaveLength(0);
    const boxes = records.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes).toHaveLength(4);
    await act(async () => boxes[3].click());
    expect(records.textContent).toContain("capture:removeOpenPins");
    await act(async () => boxes[3].click());
    await act(async () => boxes[1].click());
    await clickButton("capture:clearSelected",records);
    expect(capture.clearHistory).not.toHaveBeenCalled();
    expect(records.textContent).not.toContain("capture:removeOpenPins");
    await clickButton("capture:clearNow",records);
    expect(capture.clearHistory).toHaveBeenCalledWith(["areas"],"original");
    expect(records.querySelectorAll('input:checked')).toHaveLength(0);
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
    await clickButton("settings:debug.open", advanced);
    expect(openPath).toHaveBeenCalledWith("/profile/data/debug.config.jsonc");
    expect(notice).toHaveBeenLastCalledWith("common:files.cannotOpenPath");
    await clickButton("settings:debug.reset", advanced);
    expect(notice).toHaveBeenLastCalledWith("settings:debug.resetFailed");
    await clickButton("settings:debug.reset", advanced);
    expect(notice).toHaveBeenLastCalledWith("settings:debug.resetDone");

    await clickButton("settings:historyCleanup.scan");
    const results = document.querySelector("[aria-labelledby='settings-empty-sessions-title']");
    expect(results?.textContent).toContain("providers:items.gemini");
    expect(results?.textContent).toContain("示例空会话");
    expect(results?.textContent).toContain("settings:cleanupConfirm.networkIncomplete");
    expect(history.trashMany).not.toHaveBeenCalled();
    await clickButton("settings:cleanupConfirm.confirm", results!);
    expect(history.trashMany).not.toHaveBeenCalled();
    history.trashMany.mockResolvedValueOnce({ ok: true, summary: { ok: 1, notFound: 0, failed: 0 } });
    await clickButton("settings:cleanupConfirm.warningConfirm");
    expect(history.trashMany).toHaveBeenCalledWith({ filePaths: ["/workspace/session-example.jsonl"], scope: "empty" });
    await clickButton("common:ok", Array.from(document.querySelectorAll("[data-cf-dialog-content]")).find((item) =>
      item.textContent?.includes("settings:historyCleanup.resultTitle"),
    )!);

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
    notice.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("在启动提示前进入设置，首次开启仍要确认，取消不保存，已选过的用户不重复确认", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { utils: { detectPwsh: vi.fn().mockResolvedValue({ ok: true, available: false }) } });
  const root = createRoot(document.createElement("div"));
  const confirm = vi.spyOn(messages, "confirmAction").mockResolvedValueOnce(false).mockResolvedValue(true);
  const onSave = vi.fn();
  const values = { locale: "zh" } as SettingsDialogProps["values"];
  /** 打开设置或模拟保存后重新进入。 */
  const render = (open: boolean) => act(async () => root.render(<SettingsDialog open={open} values={values} onOpenChange={vi.fn()} onSave={onSave} />));
  /** 使用真实开关和保存按钮。 */
  const click = (key: string) => act(async () => Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes(key))!.click());
  try {
    await render(true);
    await click("settings:sections.providers.title");
    await click("startupOptions.aiControl.label");
    await click("common:save");
    expect(confirm).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    await click("common:save");
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ aiControl: true }));
    await render(false);
    values.aiControl = false;
    await render(true);
    await click("settings:sections.providers.title");
    await click("startupOptions.aiControl.label");
    await click("common:save");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    confirm.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("联动审批可全部询问、恢复默认或只改一项，取消不写入，外部更新不丢失", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { utils: { detectPwsh: vi.fn().mockResolvedValue({ ok: true, available: false }) } });
  const root = createRoot(document.createElement("div"));
  const onSave = vi.fn();
  const values = { locale: "zh", aiControl: true, aiControlAutoAllow: { continuous: true, crossMessage: false, approve: false } } as SettingsDialogProps["values"];
  /** 保留同一窗口并模拟其他窗口更新联动权限。 */
  const render = (open: boolean) => act(async () => root.render(<SettingsDialog open={open} values={values} onOpenChange={vi.fn()} onSave={onSave} />));
  /** 按文案定位按钮和复选框。 */
  const click = (key: string) => act(async () => Array.from(document.querySelectorAll<HTMLElement>("button, label")).find(el => el.textContent?.includes(key))!.click());
  /** 读取联动审批开关的实际状态。 */
  const checked = (key: string) => Array.from(document.querySelectorAll("label")).find(el => el.textContent?.includes("controlPermissions.items." + key))!.querySelector("input")!.checked;
  try {
    await render(true);
    await click("settings:sections.providers.title");
    expect(checked("continuous")).toBe(true);
    expect(checked("crossMessage")).toBe(false);
    expect(checked("approve")).toBe(false);
    expect(checked("trustProject")).toBe(false);
    await click("controlPermissions.items.trustProject");
    expect(checked("trustProject")).toBe(true);
    expect(checked("approve")).toBe(false);
    expect(checked("addProject")).toBe(false);
    expect(checked("remove")).toBe(false);
    expect(checked("forceRemove")).toBe(false);
    await click("controlPermissions.items.remove");
    expect(checked("remove")).toBe(true);
    expect(checked("forceRemove")).toBe(false);
    values.aiControl = false;
    await render(true);
    expect(document.body.textContent).not.toContain("settings:controlPermissions.title");
    values.aiControl = true;
    await render(true);
    expect(checked("crossMessage")).toBe(false);
    await click("controlPermissions.askAll");
    expect(checked("local")).toBe(false);
    expect(checked("continuous")).toBe(false);
    expect(checked("readSettings")).toBe(false);
    expect(checked("create")).toBe(false);
    await click("controlPermissions.reset");
    expect(checked("local")).toBe(true);
    expect(checked("continuous")).toBe(true);
    expect(checked("crossMessage")).toBe(true);
    expect(checked("answer")).toBe(true);
    expect(checked("approve")).toBe(true);
    expect(checked("trustProject")).toBe(false);
    expect(checked("read")).toBe(true);
    expect(checked("readSettings")).toBe(true);
    expect(checked("create")).toBe(true);
    expect(checked("manageSetup")).toBe(false);
    expect(checked("remove")).toBe(false);
    expect(checked("forceRemove")).toBe(false);
    for (const key of ["nested", "readCommand", "readSetup", "setup", "remark", "followUp", "close"])
      expect(document.body.textContent).not.toContain("controlPermissions.items." + key);
    expect(checked("save")).toBe(true);
    expect(checked("admin")).toBe(false);
    await click("common:cancel");
    expect(onSave).not.toHaveBeenCalled();
    await render(false);
    await render(true);
    await click("settings:sections.providers.title");
    expect(checked("continuous")).toBe(true);
    await click("controlPermissions.items.continuous");
    values.aiControlAutoAllow = { continuous: true, crossMessage: true };
    await render(true);
    expect(checked("crossMessage")).toBe(true);
    await click("common:save");
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ aiControlAutoAllow: { continuous: false } }));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("界面语言、配色和终端字号即时预览，取消还原，保存保留所选项", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const onPreviewColors = vi.fn();
  const onSave = vi.fn();
  const onOpenChange = vi.fn();
  const values = { theme: "dark", terminalTheme: "campbell", locale: "en" } as SettingsDialogProps["values"];
  /** 通过原生输入事件验证字号草稿和预览，不依赖本机字体列表。 */
  const editSize = (value: string) => act(async () => {
    const field = document.querySelector<HTMLInputElement>('[aria-label="settings:terminalFont.size"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  /** 读取预览区的实际字号。 */
  const previewSize = () => Array.from(document.querySelectorAll("div")).find(item => item.textContent === "settings:terminalFont.preview")?.style.fontSize;
  /** 用同一份已保存设置模拟关闭和重开。 */
  const render = (open: boolean) => act(async () => root.render(
    <SettingsDialog {...{ open, values, onPreviewColors, onSave, onOpenChange }} />,
  ));
  /** 按翻译键定位栏目或操作按钮。 */
  const click = (key: string) => act(async () => {
    const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes(key));
    expect(button).toBeDefined();
    button?.click();
  });
  try {
    await render(true);
    await act(async () => {
      document.querySelector('[aria-label="settings:language.label"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      document.querySelector('[aria-label="settings:appearance.theme.label"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(previewAppLanguage).toHaveBeenLastCalledWith("zh");
    expect(onPreviewColors).toHaveBeenLastCalledWith({ theme: "light", terminalTheme: "campbell" });
    await click("settings:sections.terminal.title");
    await click("settings:terminalTheme.options.dracula");
    expect(onPreviewColors).toHaveBeenLastCalledWith({ theme: "light", terminalTheme: "dracula" });
    expect(previewSize()).toBe("13px");
    await editSize("18");
    expect(previewSize()).toBe("18px");
    await click("common:cancel");
    expect(previewAppLanguage).toHaveBeenLastCalledWith("en");
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSave).not.toHaveBeenCalled();
    await render(false);
    await render(true);
    expect(document.querySelector('[aria-label="settings:appearance.theme.label"]')?.textContent).toContain("settings:appearance.theme.dark");
    await click("settings:sections.terminal.title");
    await click("settings:terminalTheme.options.catppuccin-latte");
    expect(previewSize()).toBe("13px");
    await editSize("120");
    expect(previewSize()).toBe("100px");
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="settings:terminalFont.resetSize"]')!.click());
    expect(previewSize()).toBe("13px");
    await editSize("16");
    await click("common:save");
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ theme: "dark", terminalTheme: "catppuccin-latte", terminalFontSize: 16 }));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("旧设置默认每 4 个终端合用一条输出通道，改选后随保存提交，只在 Windows 显示", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  const root = createRoot(document.createElement("div"));
  const onSave = vi.fn();
  const values = { locale: "en" } as SettingsDialogProps["values"];
  /** 切换设置的打开状态。 */
  const render = (open: boolean) => act(async () => root.render(<SettingsDialog open={open} values={values} onOpenChange={vi.fn()} onSave={onSave} />));
  /** 按翻译键定位栏目或操作按钮。 */
  const click = (key: string) => act(async () => { Array.from(document.querySelectorAll("button")).find((item) => item.textContent?.includes(key))!.click(); });
  /** 三个选项当前的选中状态。 */
  const options = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[name="settings-terminal-channel"]'));
  try {
    await render(true);
    await click("settings:sections.terminal.title");
    expect(options().map((item) => item.checked)).toEqual([false, true, false]);
    await act(async () => options()[0].click());
    expect(options().map((item) => item.checked)).toEqual([true, false, false]);
    await click("common:save");
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ terminalCapabilities: { normalizeTerm: true, trueColor: false, terminalsPerChannel: 1 } }));
    await render(false);
    platform.mockReturnValue("MacIntel");
    await render(true);
    await click("settings:sections.terminal.title");
    expect(options()).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    platform.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("默认编辑器只在展开后探测，重新查找不保留失效位置，外层取消仍保留旧值", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const detectEditor = vi.fn().mockResolvedValue({ ok: true, path: "X:\\New\\notepad++.exe" });
  const pathExists = vi.fn().mockResolvedValue({ ok: true, isFile: false });
  vi.stubGlobal("host", { utils: { detectEditor, pathExists } });
  const root = createRoot(document.createElement("div"));
  const onSave = vi.fn();
  const values = {
    locale: "en",
    defaultIde: { mode: "builtin", builtinId: "notepadpp", paths: { notepadpp: "X:\\Old\\notepad++.exe" } },
  } as SettingsDialogProps["values"];
  /** 使用同一份持久化设置模拟重新打开。 */
  const render = (open: boolean) => act(async () => root.render(<SettingsDialog open={open} values={values} onOpenChange={vi.fn()} onSave={onSave} />));
  /** 仅在当前弹窗中寻找按钮，避免点到下层设置页。 */
  const click = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  try {
    await render(true);
    const open = '[aria-label^="settings:ideOpen.label"]';
    expect(document.querySelector(open)?.textContent).toContain("settings:ideOpen.notepadpp");
    expect(pathExists).not.toHaveBeenCalled();
    expect(detectEditor).not.toHaveBeenCalled();
    await click(open);
    expect(document.body.textContent).toContain("settings:ideOpen.moved");
    await click('[aria-label="settings:ideOpen.refresh"]');
    expect(detectEditor).toHaveBeenLastCalledWith("notepadpp", true);
    await click('input[value="notepad"]');
    await click('[role="dialog"] footer button:last-child');
    expect(document.querySelector(open)?.textContent).toBe("settings:ideOpen.notepad");
    await click(".cf-settings footer button:first-child");
    expect(onSave).not.toHaveBeenCalled();
    await render(false);
    await render(true);
    expect(document.querySelector(open)?.textContent).toBe("settings:ideOpen.notepadpp");
    await click(open);
    await click('[role="dialog"] footer button:last-child');
    await click(".cf-settings footer button:last-child");
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ defaultIde: expect.objectContaining({ builtinId: "notepadpp", paths: {} }) }));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("没有会话时仍能找到已存在的本机规则目录", async () => {
  const pathExists = vi.fn().mockResolvedValueOnce({ ok: true, isDirectory: true }).mockResolvedValue({ ok: true, exists: false });
  vi.stubGlobal("host", {
    settings: { sessionRoots: vi.fn().mockResolvedValue([]) },
    utils: { getHomeDir: vi.fn().mockResolvedValue({ ok: true, homeDir: "/profile" }), pathExists },
  });
  try {
    expect(await loadEngineRoots("antigravity")).toEqual({ files: ["/profile/.gemini"], sessions: [], missingRules: ["/profile/.gemini/GEMINI.md"] });
    expect(pathExists).toHaveBeenCalledWith("/profile/.gemini", true);
    expect(await loadEngineRoots("claude")).toEqual({
      files: ["/profile/.claude"], sessions: [], missingRoot: "/profile/.claude", missingRules: ["/profile/.claude/CLAUDE.md"],
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("S05 系统禁用的登记可以直接移除或显式恢复", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { settings: { getLoginStatus: async () => ({ supported: true, status: "loginDisabled" }) } });
  const node = document.createElement("div"), root = createRoot(node), change = vi.fn();
  try {
    await act(async () => root.render(<TraySection current={{ launchAtLogin: true }} changes={{}} change={change} open/>));
    const label = Array.from(node.querySelectorAll("label")).find(l => l.textContent?.includes("tray.loginDisabled"))!;
    const input = label.querySelector("input")!;
    expect(input.checked).toBe(true);
    await act(async () => input.click());
    expect(change).toHaveBeenCalledWith({ launchAtLogin: false, hideOnLogin: false });
    await act(async () => Array.from(node.querySelectorAll("button")).find(b => b.textContent === "tray.loginRestore")!.click());
    expect(change).toHaveBeenLastCalledWith({ launchAtLogin: true });
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it.each(["loginOn", "loginDisabled"])("S05 %s 系统有登记但本地未开启时静默选项不误恢复禁用项", async status => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { settings: { getLoginStatus: async () => ({ supported: true, status }) } });
  const node = document.createElement("div"), root = createRoot(node), change = vi.fn();
  try {
    await act(async () => root.render(<TraySection current={{ launchAtLogin: false }} changes={{}} change={change} open/>));
    const input = Array.from(node.querySelectorAll("label")).find(l => l.textContent?.includes("tray.hideOnLogin"))!.querySelector("input")!;
    await act(async () => input.click());
    if (status === "loginOn") expect(change).toHaveBeenCalledWith({ launchAtLogin: true, hideOnLogin: true });
    else expect(change).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});
