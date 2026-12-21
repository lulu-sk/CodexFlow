// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const userData = vi.hoisted(() => ({ dir: "" }));

const wsl = vi.hoisted(() => vi.fn());
vi.mock("../wsl", () => ({ execInWslAsync: wsl }));
vi.mock("electron", () => ({
  app: { getPath: () => userData.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(`enc:${text}`, "utf8"),
    decryptString: (buf: Buffer) => buf.toString("utf8").replace(/^enc:/, ""),
  },
}));

import { applyAntigravityKeyToLaunch, listAntigravityKeyProfiles, removeAntigravityKeyProfile, saveAntigravityKeyProfile, setActiveAntigravityKeyProfile } from "./keyProfiles";

const TEST_KEY = "仅供测试使用-3456";
const AGY_ENV = { ANTIGRAVITY_CODEXFLOW_PROVIDER_ID: "antigravity" };

beforeEach(() => {
  userData.dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-agy-keys-"));
  vi.spyOn(os, "homedir").mockReturnValue(userData.dir);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(userData.dir, { recursive: true, force: true });
});

describe("Antigravity API Key 配置", () => {
  it.each(["{", "{}", '{"profiles":[{}]}'])("读取已有配置失败时，三个写入入口都保留原文件 (%s)", (contents) => {
    const file = path.join(userData.dir, "antigravity-keys.json");
    fs.writeFileSync(file, contents, "utf8");
    expect(() => saveAntigravityKeyProfile({ name: "Relay", apiKey: TEST_KEY })).toThrow();
    expect(() => setActiveAntigravityKeyProfile("")).toThrow();
    expect(() => removeAntigravityKeyProfile("missing")).toThrow();
    expect(fs.readFileSync(file, "utf8")).toBe(contents);
  });

  it("连续新增默认使用最新项，编辑、保存失败和删除其他项不切换", () => {
    const first = saveAntigravityKeyProfile({ name: "a", apiKey: TEST_KEY }).activeId;
    const second = saveAntigravityKeyProfile({ name: "b", apiKey: TEST_KEY }).activeId;
    expect(first).toBeTruthy();
    expect(second).not.toBe(first);
    expect(saveAntigravityKeyProfile({ id: first, name: "c" }).activeId).toBe(second);
    expect(() => saveAntigravityKeyProfile({ name: "invalid" })).toThrow();
    expect(() => saveAntigravityKeyProfile({ id: "missing", name: "gone", apiKey: TEST_KEY })).toThrow();
    expect(listAntigravityKeyProfiles().activeId).toBe(second);
    expect(removeAntigravityKeyProfile(first).activeId).toBe(second);
    expect(removeAntigravityKeyProfile(second).activeId).toBe("");
  });

  it("并行启动和再次启动都排除全局网关，保留历史和工具，跟随命令行时原样启动", async () => {
    const root = path.join(userData.dir, ".gemini");
    const global = path.join(root, "config", "config.json");
    fs.mkdirSync(path.dirname(global), { recursive: true });
    const raw = '\uFEFF{"gateway":{"enabled":true,"apiKey":"global"},"language":"zh"}';
    fs.writeFileSync(global, raw);
    fs.writeFileSync(path.join(root, "GEMINI.md"), "instructions");
    const args = { terminal: "pwsh", env: { ...AGY_ENV, AGY_LLM_GATEWAY_URL: "https://example.test" }, startupCmd: "agy" };
    saveAntigravityKeyProfile({ name: "demo", apiKey: TEST_KEY });
    const launches = await Promise.all(Array.from({ length: 16 }, () => applyAntigravityKeyToLaunch(args)));
    const dir = launches[0].agy?.dir!;
    expect(launches.every(item => item.agy?.dir === dir && item.env?.AGY_LLM_GATEWAY_URL === "")).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "config", "config.json"), "utf8"))).toEqual({ language: "zh" });
    fs.writeFileSync(path.join(dir, "antigravity-cli", "history"), "fixture");
    expect(fs.readFileSync(path.join(root, "antigravity-cli", "history"), "utf8")).toBe("fixture");
    expect(fs.readFileSync(path.join(dir, "GEMINI.md"), "utf8")).toBe("instructions");
    expect((await applyAntigravityKeyToLaunch(args)).agy?.dir).toBe(dir);
    expect(fs.readFileSync(global, "utf8")).toBe(raw);
    setActiveAntigravityKeyProfile("");
    expect(await applyAntigravityKeyToLaunch(args)).toEqual({ startupCmd: "agy", env: args.env });
  });

  it("移除失效钩子，保留隔离侧独立文件和个人修改，只同步未改过的配置", async () => {
    const root = path.join(userData.dir, ".gemini", "config");
    fs.mkdirSync(root, { recursive: true });
    const config = path.join(root, "config.json"), hooks = path.join(root, "hooks.json");
    fs.writeFileSync(config, JSON.stringify({ language: "en", theme: "day" }));
    fs.writeFileSync(hooks, "old");
    saveAntigravityKeyProfile({ name: "demo", apiKey: TEST_KEY });
    const args = { terminal: "pwsh", startupCmd: "agy", env: AGY_ENV };
    const dir = path.join((await applyAntigravityKeyToLaunch(args)).agy!.dir, "config");
    const local = path.join(dir, "config.json"), localHooks = path.join(dir, "hooks.json");
    fs.writeFileSync(local, JSON.stringify({ language: "zh", theme: "day", plugins: { demo: true }, gateway: { enabled: true } }));
    fs.writeFileSync(config, JSON.stringify({ language: "fr", theme: "night", gateway: { enabled: true } }));
    fs.unlinkSync(hooks);
    await applyAntigravityKeyToLaunch(args);
    expect(fs.existsSync(localHooks)).toBe(false);
    expect(JSON.parse(fs.readFileSync(local, "utf8"))).toEqual({ language: "zh", theme: "night", plugins: { demo: true } });
    fs.writeFileSync(hooks, "new");
    await applyAntigravityKeyToLaunch(args);
    expect(fs.readFileSync(localHooks, "utf8")).toBe("new");
    fs.writeFileSync(localHooks + ".tmp", "local");
    fs.renameSync(localHooks + ".tmp", localHooks);
    await applyAntigravityKeyToLaunch(args);
    expect(fs.readFileSync(localHooks, "utf8")).toBe("local");
    expect(fs.readFileSync(hooks, "utf8")).toBe("new");
  });

  it("恢复私有会话沿用对应历史，拒绝被重定向的隔离目录", async () => {
    saveAntigravityKeyProfile({ name: "demo", apiKey: TEST_KEY });
    const root = path.join(userData.dir, ".cc-switch", "agy", "demo");
    fs.mkdirSync(root, { recursive: true });
    const args = { terminal: "pwsh", startupCmd: "agy '--gemini_dir=" + root + "' --conversation demo", env: AGY_ENV };
    expect((await applyAntigravityKeyToLaunch(args)).agy?.dir).toBe(path.join(root, ".codexflow-key"));
    setActiveAntigravityKeyProfile("");
    expect((await applyAntigravityKeyToLaunch(args)).agy).toEqual({ dir: root, customKey: false });
    setActiveAntigravityKeyProfile(listAntigravityKeyProfiles().profiles[0].id);
    const home = path.join(userData.dir, ".gemini");
    fs.mkdirSync(home);
    fs.symlinkSync(root, path.join(home, ".codexflow-key"), "junction");
    await expect(applyAntigravityKeyToLaunch({ ...args, startupCmd: "agy" })).rejects.toThrow(/link/);
  });

  it("保存时只落盘加密 Key，渲染进程只拿到掩码；编辑时留空保持原 Key", async () => {
    const state = saveAntigravityKeyProfile({ name: "Relay", apiKey: TEST_KEY, baseUrl: "https://relay.example.test/" });
    const id = state.profiles[0].id;
    expect(state.profiles[0]).toEqual({ id, name: "Relay", baseUrl: "https://relay.example.test", model: "", keyHint: "••••3456" });
    expect(JSON.stringify(state)).not.toContain(TEST_KEY);
    expect(fs.readFileSync(path.join(userData.dir, "antigravity-keys.json"), "utf8")).not.toContain(TEST_KEY);

    saveAntigravityKeyProfile({ id, name: "Relay 2", apiKey: "" });
    expect(state.activeId).toBe(id);
    const launch = await applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy", env: AGY_ENV });
    expect(launch.env?.GEMINI_API_KEY).toBe(TEST_KEY);
    expect(listAntigravityKeyProfiles().profiles[0].name).toBe("Relay 2");
    expect(() => saveAntigravityKeyProfile({ name: "No key" })).toThrow();
  });

  it("无法解密时阻止启动，避免终端退回命令行后一直计时", async () => {
    const id = saveAntigravityKeyProfile({ name: "Relay", apiKey: TEST_KEY }).profiles[0].id;
    setActiveAntigravityKeyProfile(id);
    const file = path.join(userData.dir, "antigravity-keys.json");
    const store = JSON.parse(fs.readFileSync(file, "utf8"));
    store.profiles[0].key = Buffer.from("enc:").toString("base64");
    fs.writeFileSync(file, JSON.stringify(store));
    await expect(applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy", env: AGY_ENV })).rejects.toThrow(/key unavailable/);
  });

  it("只给启用了 Key 的 Antigravity 终端注入，命令行不含 Key，settings 文件不含 Key", async () => {
    expect(await applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy", env: AGY_ENV })).toEqual({ startupCmd: "agy", env: AGY_ENV });
    const { profiles } = saveAntigravityKeyProfile({ name: "Relay", apiKey: TEST_KEY, model: "Gemini 3.8 Flash (Low)" });
    setActiveAntigravityKeyProfile(profiles[0].id);

    expect(await applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "codex", env: {} })).toEqual({ startupCmd: "codex", env: {} });

    const pwsh = await applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy --dangerously-skip-permissions", env: AGY_ENV });
    expect(pwsh.startupCmd).toBe("agy --dangerously-skip-permissions --gemini_dir $env:CODEXFLOW_AGY_DIR --settings $env:CODEXFLOW_AGY_SETTINGS");
    expect(pwsh.startupCmd).not.toContain(TEST_KEY);
    expect(pwsh.env).toMatchObject({ GEMINI_API_KEY: TEST_KEY, GOOGLE_GEMINI_BASE_URL: "" });
    const settingsFile = String(pwsh.env?.CODEXFLOW_AGY_SETTINGS);
    expect(JSON.parse(fs.readFileSync(settingsFile, "utf8"))).toEqual({ modelProvider: "gemini", model: "Gemini 3.8 Flash (Low)" });

    const cmd = await applyAntigravityKeyToLaunch({ terminal: "cmd", startupCmd: "agy", env: AGY_ENV });
    expect(cmd.startupCmd).toBe('agy --gemini_dir "%CODEXFLOW_AGY_DIR%" --settings "%CODEXFLOW_AGY_SETTINGS%"');
    wsl.mockResolvedValueOnce(path.join(userData.dir, ".gemini") + "\n/home/demo/.gemini/.codexflow-key");
    const linux = await applyAntigravityKeyToLaunch({ terminal: "wsl", distro: "demo", startupCmd: "agy", env: AGY_ENV });
    expect(linux.startupCmd).toContain('agy --gemini_dir "$CODEXFLOW_AGY_DIR" --settings "$CODEXFLOW_AGY_SETTINGS"');
    expect(JSON.parse(String(linux.env?.CODEXFLOW_AGY_SETTINGS))).toEqual({ modelProvider: "gemini", model: "Gemini 3.8 Flash (Low)" });
    if (process.platform === "win32") expect(linux.agy?.dir).toBe("/home/demo/.gemini/.codexflow-key");

    removeAntigravityKeyProfile(profiles[0].id);
    expect(listAntigravityKeyProfiles().activeId).toBe("");
  });
});
