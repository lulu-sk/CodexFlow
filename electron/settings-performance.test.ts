// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shouldDiscoverWslRoots } from "./wslAccessPolicy";
import type { AppSettings } from "./settings";

const probes = vi.hoisted(() => ({
  sync: vi.fn(),
  async: vi.fn(),
  roots: vi.fn(async (_includeWsl: boolean) => []),
  pwsh: vi.fn(async () => true),
  getPath: vi.fn(),
}));
vi.mock("electron", () => ({ app: { getPath: probes.getPath } }));
vi.mock("./wsl.js", () => ({ listDistros: probes.sync, listDistrosAsync: probes.async, getSessionsRootsFastAsync: probes.roots }));
vi.mock("./shells.js", async (original) => ({ ...await original<typeof import("./shells")>(), hasPwsh: probes.pwsh }));

let dir: string;
beforeEach(() => {
  vi.resetModules();
  probes.sync.mockClear();
  probes.async.mockReset();
  probes.roots.mockClear();
  probes.pwsh.mockReset();
  probes.pwsh.mockResolvedValue(true);
  vi.spyOn(os, "platform").mockReturnValue("win32");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-settings-perf-"));
  probes.getPath.mockReturnValue(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("读取和初始化设置时按需发现 WSL", () => {
  it.each([true, false])("首次运行使用可用的 Windows 终端（有 PowerShell 7=%s）", async (available) => {
    probes.pwsh.mockResolvedValue(available);
    const { ensureFirstRunTerminalSelection, getSettings, updateSettings } = await import("./settings");
    const terminal = available ? "pwsh" : "windows";
    expect((await ensureFirstRunTerminalSelection()).terminal).toBe(terminal);
    expect(getSettings().providers?.env?.grok.terminal).toBe(terminal);
    expect(updateSettings({ locale: "en" }).terminal).toBe(terminal);
    expect(probes.sync).not.toHaveBeenCalled();
    expect(probes.async).not.toHaveBeenCalled();
  });

  it.each(["cmd", "wsl"])("保留已保存的引擎环境 %s 和发行版", async (terminal) => {
    const original = JSON.stringify({ providers: { env: { codex: { terminal, distro: "CustomLinux" } } } });
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, original, "utf8");
    const { ensureFirstRunTerminalSelection } = await import("./settings");
    expect(await ensureFirstRunTerminalSelection()).toMatchObject({ terminal, distro: "CustomLinux" });
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(probes.pwsh).not.toHaveBeenCalled();
    expect(probes.async).not.toHaveBeenCalled();
  });

  it.each<[Partial<AppSettings>, boolean]>([
    [{ terminal: "windows" }, false],
    [{ terminal: "wsl" }, false],
    [{ terminal: "cmd", providers: { activeId: "codex", items: [], env: { grok: { terminal: "wsl", distro: "ExampleLinux" } } } }, false],
    [{ terminal: "pwsh", history: { includeWslRoots: true } }, true],
    [{ terminal: "pwsh", historyRoot: "//wsl.localhost/ExampleLinux/home/example/sessions" }, false],
    [{ terminal: "wsl", wsl: { autoStartPolicy: "lazy" } }, false],
    [{ terminal: "pwsh", wsl: { autoStartPolicy: "eager" } }, true],
    [{ terminal: "pwsh", history: { includeWslRoots: false }, wsl: { autoStartPolicy: "eager" } }, false],
  ])("按设置决定是否发现 WSL 历史目录 %j", (config, includeWsl) => {
    expect(shouldDiscoverWslRoots(config)).toBe(includeWsl);
  });

  it("自动填充历史路径时只查本机目录，开启 WSL 历史也不持久化 WSL 路径", async () => {
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({
      terminal: "pwsh", history: { includeWslRoots: true }, historyRoot: path.join(dir, "missing"),
    }), "utf8");
    const { ensureSettingsAutodetect } = await import("./settings");
    await ensureSettingsAutodetect();
    expect(probes.roots).toHaveBeenCalledOnce();
    expect(probes.roots).toHaveBeenCalledWith(false);
  });

  it("初始化保留旧版 WSL 历史路径，跳过自动探测", async () => {
    const historyRoot = "//wsl.localhost/ExampleLinux/home/example/sessions";
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ historyRoot }), "utf8");
    const { ensureSettingsAutodetect } = await import("./settings");
    expect((await ensureSettingsAutodetect()).historyRoot).toBe(historyRoot);
    expect(probes.roots).not.toHaveBeenCalled();
  });

  it("回答历史提示及切换启动时更新互不覆盖，旧 eager 可以手动关闭", async () => {
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ wsl: { autoStartPolicy: "eager" } }), "utf8");
    const { getSettings, updateSettings } = await import("./settings");
    expect(getSettings().history?.includeWslRoots).toBe(true);
    updateSettings({ history: { wslStartupPromptAnswered: true } });
    expect(updateSettings({ history: { includeWslRoots: false } }).history).toEqual({
      includeWslRoots: false, wslStartupPromptAnswered: true,
    });
    expect(shouldDiscoverWslRoots(getSettings())).toBe(false);
  });
});
