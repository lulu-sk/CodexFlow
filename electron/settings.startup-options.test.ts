// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { expect, it, vi } from "vitest";
import { getSettings, updateSettings } from "./settings";
import { CONTROL_PERMISSIONS } from "./aiControl/permissions";

vi.mock("./wsl.js", () => ({ listDistrosAsync: async () => [] }));

it("账号安装检测收到的五个引擎设置均有明确发行版，旧设置空值与空白使用应用默认值", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "settings-wsl-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    const ids = ["codex", "claude", "gemini", "antigravity", "grok"];
    const env = { codex: { distro: "" }, claude: { distro: "   " }, grok: { distro: "TestLinux" } };
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ terminal: "wsl", distro: "", providers: { env } }), "utf8");
    const saved = getSettings().providers!.env;
    for (const id of ids) expect(saved[id]).toEqual({ terminal: "wsl", distro: id === "grok" ? "TestLinux" : "Ubuntu-24.04" });
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("录屏旧偏好随设置迁移，后续面板写入不受旧文件影响", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "record-preferences-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    fs.writeFileSync(path.join(dir, "recording-folder.txt"), "D:/Videos", "utf8");
    fs.writeFileSync(path.join(dir, "recording-toolbar.txt"), "hide", "utf8");
    expect(getSettings().capture?.recording).toMatchObject({ folder:"D:/Videos", toolbar:"hide" });
    const capture = updateSettings({}).capture!;
    updateSettings({ capture: { ...capture, recording: { ...capture.recording!, folder:"", toolbar:"auto" } } });
    expect(getSettings().capture?.recording).toMatchObject({ folder:"", toolbar:"auto" });
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive:true, force:true });
  }
});

it("旧设置保留 13 像素字号，保存后按整数读取并限制范围", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "terminal-font-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    expect(getSettings().terminalFontSize).toBe(13);
    updateSettings({ terminalFontSize: 17.6 });
    updateSettings({ terminalTheme: "dracula" });
    expect(getSettings().terminalFontSize).toBe(18);
    expect(updateSettings({ terminalFontSize: 1 }).terminalFontSize).toBe(6);
    expect(updateSettings({ terminalFontSize: 101 }).terminalFontSize).toBe(100);
    expect(updateSettings({ terminalFontSize: NaN }).terminalFontSize).toBe(13);
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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

it("联动默认允许跨项目交流、持续回传和代答，已有手动选择和其他设置互不覆盖", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-approvals-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    expect(getSettings().aiControlAutoAllow).toEqual({
      create: true, local: true, readSettings: true, save: true, crossMessage: true, crossCreate: true,
      read: true, history: false, continuous: true, answer: true, approve: true,
      addProject: false, trustProject: false, command: false, manageSetup: false, admin: false, remove: false, forceRemove: false, interrupt: false,
    });
    updateSettings({ aiControlAutoAllow: { addProject: true, approve: true } });
    expect(getSettings().aiControlAutoAllow?.trustProject).toBe(false);
    updateSettings({ aiControlAutoAllow: { trustProject: true } });
    updateSettings({ aiControlAutoAllow: { approve: false } });
    expect(getSettings().aiControlAutoAllow).toMatchObject({ addProject: true, approve: false, trustProject: true });
    updateSettings({ aiControlAutoAllow: { trustProject: false } });
    expect(getSettings().aiControlAutoAllow).toMatchObject({ addProject: true, approve: false, trustProject: false });
    for (const [legacy, create, readSettings] of [
      [{ create: true, nested: false, readCommand: true, readSetup: false }, false, false],
      [{ create: false, nested: true, readCommand: true, readSetup: true }, false, true],
      [{ create: true, nested: true, readCommand: false, readSetup: true }, true, false],
      [{ create: true, nested: true, readCommand: true, readSetup: true, manageSetup: false }, true, true],
      [{ nested: "true", readCommand: true, manageSetup: false }, false, false],
    ] as const) {
      const aiControlAutoAllow = { ...legacy, remark: false, followUp: false, setup: true, close: true };
      fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ aiControlAutoAllow }), "utf8");
      const permissions = getSettings().aiControlAutoAllow!;
      expect(permissions).toMatchObject({ create, readSettings, manageSetup: false, history: false });
      expect(Object.keys(permissions)).toEqual(CONTROL_PERMISSIONS);
    }
    updateSettings({ aiControlAutoAllow: { create: true, readSettings: true } });
    expect(getSettings().aiControlAutoAllow).toMatchObject({ create: true, readSettings: true, manageSetup: false });
    for (const setup of [false, true]) {
      fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ aiControlAutoAllow: { manageSetup: true, setup } }), "utf8");
      expect(getSettings().aiControlAutoAllow?.manageSetup).toBe(setup);
      updateSettings({ aiControlAutoAllow: { manageSetup: true } });
      expect(getSettings().aiControlAutoAllow?.manageSetup).toBe(true);
    }
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ aiControlAutoAllow: { crossMessage: false, answer: false, approve: false } }), "utf8");
    expect(getSettings().aiControlAutoAllow).toMatchObject({ crossMessage: false, answer: false, continuous: true });
    updateSettings({ aiControlAutoAllow: { local: false } });
    updateSettings({ aiControlAutoAllow: { crossMessage: true } });
    updateSettings({ sendMode: "write_only" });
    expect(getSettings().aiControlAutoAllow).toMatchObject({ local: false, continuous: true, crossMessage: true, answer: false, approve: false });
    updateSettings({ aiControlAutoAllow: { continuous: false } });
    expect(getSettings().aiControlAutoAllow).toMatchObject({ continuous: false, crossMessage: true });
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ aiControlAutoAllow: { approve: "true", trustProject: "true", admin: 1, unknown: true } }), "utf8");
    const saved = getSettings().aiControlAutoAllow;
    expect(saved).toMatchObject({ approve: false, trustProject: false, admin: false });
    expect(saved).not.toHaveProperty("unknown");
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("联动只在确认开启后生效，旧版自动写入的开启值、其他选项和无效值都不能授权", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-control-consent-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    const file = path.join(dir, "settings.json");
    expect(getSettings().aiControl).toBe(false);
    fs.writeFileSync(file, JSON.stringify({ aiControl: true, confirmedStartupOptions: ["yolo"] }), "utf8");
    expect(getSettings().aiControl).toBe(false);
    updateSettings({ aiControl: true, confirmedStartupOptions: ["claudeNonessentialTraffic"] });
    expect(getSettings().aiControl).toBe(false);
    updateSettings({ aiControl: true, confirmedStartupOptions: ["aiControl"] });
    expect(getSettings().aiControl).toBe(true);
    updateSettings({ sendMode: "write_only" });
    expect(getSettings().aiControl).toBe(true);
    updateSettings({ aiControl: false });
    expect(getSettings().aiControl).toBe(false);
    expect(getSettings().confirmedStartupOptions).toContain("aiControl");
    fs.writeFileSync(file, JSON.stringify({ aiControl: "true", confirmedStartupOptions: ["aiControl"] }), "utf8");
    expect(getSettings().aiControl).toBe(false);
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
    expect(getSettings().aiControl).toBe(false);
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
      aiControl: false,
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
