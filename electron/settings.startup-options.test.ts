// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { expect, it, vi } from "vitest";
import { getSettings, updateSettings } from "./settings";

vi.mock("./wsl.js", () => ({ listDistrosAsync: async () => [] }));

it("保存发送快捷键，旧设置或无效值沿用 Ctrl+Enter", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-message-shortcut-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    expect(getSettings().messageSendShortcut).toBe("ctrl_enter");
    updateSettings({ messageSendShortcut: "enter" });
    updateSettings({ sendMode: "write_only" });
    expect(getSettings()).toMatchObject({ messageSendShortcut: "enter", sendMode: "write_only" });
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ messageSendShortcut: "invalid" }), "utf8");
    expect(getSettings().messageSendShortcut).toBe("ctrl_enter");
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("启动选项与设置一起保存，后续修改和新增确认不丢失旧确认", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-startup-options-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    expect(getSettings().confirmedStartupOptions).toEqual([]);
    updateSettings({ claudeCode: { readAgentHistory: true } });
    updateSettings({
      claudeCode: { disableNonessentialTraffic: false },
      confirmedStartupOptions: ["claudeNonessentialTraffic", "yolo"],
    });
    expect(getSettings().claudeCode).toEqual({ readAgentHistory: true, disableNonessentialTraffic: false });
    updateSettings({ claudeCode: { disableNonessentialTraffic: true } });
    updateSettings({ confirmedStartupOptions: ["antigravityYolo", "yolo", "bad value"] });
    expect(getSettings()).toMatchObject({
      claudeCode: { readAgentHistory: true, disableNonessentialTraffic: true },
      confirmedStartupOptions: ["claudeNonessentialTraffic", "yolo", "antigravityYolo"],
    });
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it.each([true, false])("新增内置引擎沿用全局 YOLO（%s），保留已有引擎和自定义命令", (defaultYoloForNewEngines) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-yolo-default-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({
      defaultYoloForNewEngines,
      providers: { items: [
        { id: "codex", startupCmd: "codex" },
        { id: "claude", startupCmd: "claude --dangerously-skip-permissions" },
        { id: "custom", startupCmd: "custom-agent --profile example" },
      ] },
    }), "utf8");
    const getCommand = (id: string) => getSettings().providers?.items.find((item) => item.id === id)?.startupCmd;
    expect(getCommand("grok")).toBe(defaultYoloForNewEngines ? "grok --yolo" : undefined);
    expect(getCommand("codex")).toBe("codex");
    expect(getCommand("claude")).toBe("claude --dangerously-skip-permissions");
    expect(getCommand("custom")).toBe("custom-agent --profile example");
    updateSettings({ defaultYoloForNewEngines: !defaultYoloForNewEngines });
    expect(getCommand("grok")).toBe(defaultYoloForNewEngines ? "grok --yolo" : undefined);
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("只将可以确认的旧版全局 YOLO 选择迁移为默认开启", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-yolo-migration-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    const settingsPath = path.join(dir, "settings.json");
    const settings = {
      confirmedStartupOptions: ["yolo"],
      providers: { items: [
        { id: "codex", startupCmd: "codex --yolo" },
        { id: "claude", startupCmd: "claude --dangerously-skip-permissions" },
      ] },
    };
    fs.writeFileSync(settingsPath, JSON.stringify(settings), "utf8");
    expect(getSettings().defaultYoloForNewEngines).toBe(true);
    settings.providers.items[1].startupCmd = "claude";
    fs.writeFileSync(settingsPath, JSON.stringify(settings), "utf8");
    expect(getSettings().defaultYoloForNewEngines).toBe(false);
    expect(getSettings().providers?.items.find((item) => item.id === "grok")?.startupCmd).toBeUndefined();
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
