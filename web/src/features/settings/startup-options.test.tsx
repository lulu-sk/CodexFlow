// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { StartupOptionsDialog } from "./startup-options-dialog";
import { applyStartupOptions, getStartupOptions } from "./startup-options";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("启动选项", () => {
  it("首次推荐并预选两项；取消 YOLO 后保留启动命令，确认过的选项不再询问", () => {
    const items = [{ id: "codex", startupCmd: "codex" }];
    const options = getStartupOptions([], undefined, items, true);
    expect(options.values).toEqual({ claudeNonessentialTraffic: true, yolo: true });
    expect(items[0].startupCmd).toBe("codex");
    expect(applyStartupOptions(options, options.values, items).items[0].startupCmd).toBe("codex --yolo");

    const saved = applyStartupOptions(options, { claudeNonessentialTraffic: true, yolo: false }, items);
    expect(saved.items).toBe(items);
    expect(saved.defaultYoloForNewEngines).toBe(false);
    expect(getStartupOptions(saved.confirmedStartupOptions, undefined, items, true).values).toEqual({});
  });

  it("升级保留旧 YOLO 决定和已关闭的联网限制，不再单独询问 Antigravity", () => {
    const items = [{ id: "codex", startupCmd: "codex --yolo" }, { id: "antigravity", startupCmd: "agy" }];
    const options = getStartupOptions([], { yoloPromptHandled: true }, items, false);
    expect(options.values).toEqual({ claudeNonessentialTraffic: false });
    expect(applyStartupOptions(options, options.values, items).items).toBe(items);
  });

  it("清除引导后回显已保存的全局默认值，确认时保留单个引擎的设置", () => {
    const items = [{ id: "codex", startupCmd: "codex --yolo" }, { id: "antigravity", startupCmd: "agy" }];
    const options = getStartupOptions([], undefined, items, true, true);
    expect(options.values).toEqual({ claudeNonessentialTraffic: true, yolo: true });
    const saved = applyStartupOptions(options, { ...options.values, yolo: false }, items);
    expect(saved.defaultYoloForNewEngines).toBe(false);
    expect(saved.items).toBe(items);
  });

  it("Ultrafast 菜单只在适用时询问、默认不勾选，确认后不再询问", () => {
    const confirmed = ["claudeNonessentialTraffic", "yolo"];
    expect(getStartupOptions(confirmed, undefined, [], true).values).toEqual({});
    const options = getStartupOptions(confirmed, undefined, [], true, undefined, true);
    expect(options.values).toEqual({ codexUltrafast: false });
    const saved = applyStartupOptions(options, { codexUltrafast: true }, []);
    expect(getStartupOptions(saved.confirmedStartupOptions, undefined, [], true, undefined, true).values).toEqual({});
  });

  it("不会预勾选覆盖内置引擎自定义启动命令的 YOLO 选项", () => {
    const items = [{ id: "codex", startupCmd: "codex --profile example" }];
    expect(getStartupOptions([], undefined, items, true).values.yolo).toBe(false);
  });

  it("预勾选不会被全局 Enter 误保存，失败时保留选择并允许重试", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const onSave = vi.fn().mockRejectedValueOnce(new Error("write failed")).mockResolvedValue(undefined);
    const onDefer = vi.fn();
    const options = getStartupOptions([], undefined, [], true);
    try {
      await act(async () => root.render(<StartupOptionsDialog options={options} onSave={onSave} onDefer={onDefer} />));
      const [privacy, yolo] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
      const button = document.querySelector<HTMLButtonElement>('button')!;
      expect(privacy.checked && yolo.checked).toBe(true);
      await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true })));
      expect(onSave).not.toHaveBeenCalled();
      await act(async () => yolo.click());
      await act(async () => button.click());
      expect(onSave).toHaveBeenLastCalledWith({ claudeNonessentialTraffic: true, yolo: false });
      expect(document.querySelector('[role="alert"]')).not.toBeNull();
      expect(yolo.checked).toBe(false);
      await act(async () => document.querySelector<HTMLButtonElement>('[data-cf-dialog-cancel="true"]')?.click());
      expect(onDefer).toHaveBeenCalledOnce();
      await act(async () => button.click());
      expect(onSave).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[role="alert"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
