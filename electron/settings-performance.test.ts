// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const probes = vi.hoisted(() => ({ sync: vi.fn(() => []), async: vi.fn(), pwsh: vi.fn(async () => true), getPath: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: probes.getPath } }));
vi.mock("./wsl.js", () => ({ listDistros: probes.sync, listDistrosAsync: probes.async }));
vi.mock("./shells.js", async (original) => ({ ...await original<typeof import("./shells")>(), hasPwsh: probes.pwsh }));

let dir: string;
beforeEach(() => {
  vi.resetModules();
  probes.sync.mockClear();
  probes.async.mockReset();
  probes.pwsh.mockClear();
  vi.spyOn(os, "platform").mockReturnValue("win32");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-settings-perf-"));
  probes.getPath.mockReturnValue(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("设置读取不阻塞终端启动", () => {
  it("WSL 探测未完成时立即返回已保存环境，并合并并发探测", async () => {
    let finish!: (value: unknown[]) => void;
    probes.async.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ terminal: "pwsh", distro: "ExampleLinux" }), "utf8");
    const { getSettings } = await import("./settings");
    expect(getSettings()).toMatchObject({ terminal: "pwsh", distro: "ExampleLinux" });
    getSettings();
    expect(probes.sync).not.toHaveBeenCalled();
    expect(probes.async).toHaveBeenCalledTimes(1);
    finish([{ name: "ExampleLinux", isDefault: true }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getSettings().distro).toBe("ExampleLinux");
    expect(probes.async).toHaveBeenCalledTimes(1);
  });

  it("缓存过期后后台刷新，暂时失败时保留上次成功的发行版", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    probes.async.mockResolvedValueOnce([{ name: "ExampleLinux", isDefault: true }]);
    const { getSettings } = await import("./settings");
    getSettings();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getSettings().distro).toBe("ExampleLinux");
    now.mockReturnValue(131_000);
    probes.async.mockRejectedValueOnce(new Error("temporary failure"));
    expect(getSettings().distro).toBe("ExampleLinux");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getSettings().distro).toBe("ExampleLinux");
    expect(probes.async).toHaveBeenCalledTimes(2);
    expect(probes.sync).not.toHaveBeenCalled();
  });

  it.each([true, false])("首次选择环境等待探测结果（有 WSL=%s），不误选终端", async (available) => {
    let finish!: (value: unknown[]) => void;
    probes.async.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const { ensureFirstRunTerminalSelection } = await import("./settings");
    const pending = ensureFirstRunTerminalSelection();
    expect(probes.pwsh).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, "settings.json"))).toBe(false);
    finish(available ? [{ name: "Ubuntu-Example", isDefault: true }] : []);
    expect((await pending).terminal).toBe(available ? "wsl" : "pwsh");
    expect(probes.sync).not.toHaveBeenCalled();
  });

  it("已有引擎环境时保持原选择，后台探测不能改写配置文件", async () => {
    probes.async.mockResolvedValue([{ name: "Ubuntu-Example", isDefault: true }]);
    const original = JSON.stringify({ providers: { env: { codex: { terminal: "cmd", distro: "CustomLinux" } } } });
    const file = path.join(dir, "settings.json");
    fs.writeFileSync(file, original, "utf8");
    const { ensureFirstRunTerminalSelection } = await import("./settings");
    expect((await ensureFirstRunTerminalSelection()).terminal).toBe("cmd");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(probes.pwsh).not.toHaveBeenCalled();
  });
});
