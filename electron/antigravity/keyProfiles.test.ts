// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const userData = vi.hoisted(() => ({ dir: "" }));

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
});

afterEach(() => {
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

  it("保存时只落盘加密 Key，渲染进程只拿到掩码；编辑时留空保持原 Key", () => {
    const state = saveAntigravityKeyProfile({ name: "Relay", apiKey: TEST_KEY, baseUrl: "https://relay.example.test/" });
    const id = state.profiles[0].id;
    expect(state.profiles[0]).toEqual({ id, name: "Relay", baseUrl: "https://relay.example.test", model: "", keyHint: "••••3456" });
    expect(JSON.stringify(state)).not.toContain(TEST_KEY);
    expect(fs.readFileSync(path.join(userData.dir, "antigravity-keys.json"), "utf8")).not.toContain(TEST_KEY);

    saveAntigravityKeyProfile({ id, name: "Relay 2", apiKey: "" });
    setActiveAntigravityKeyProfile(id);
    const launch = applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy", env: AGY_ENV });
    expect(launch.env?.GEMINI_API_KEY).toBe(TEST_KEY);
    expect(listAntigravityKeyProfiles().profiles[0].name).toBe("Relay 2");
    expect(() => saveAntigravityKeyProfile({ name: "No key" })).toThrow();
  });

  it("无法解密时阻止启动，避免终端退回命令行后一直计时", () => {
    const id = saveAntigravityKeyProfile({ name: "Relay", apiKey: TEST_KEY }).profiles[0].id;
    setActiveAntigravityKeyProfile(id);
    const file = path.join(userData.dir, "antigravity-keys.json");
    const store = JSON.parse(fs.readFileSync(file, "utf8"));
    store.profiles[0].key = Buffer.from("enc:").toString("base64");
    fs.writeFileSync(file, JSON.stringify(store));
    expect(() => applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy", env: AGY_ENV })).toThrow(/key unavailable/);
  });

  it("只给启用了 Key 的 Antigravity 终端注入，命令行不含 Key，settings 文件不含 Key", () => {
    expect(applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy", env: AGY_ENV })).toEqual({ startupCmd: "agy", env: AGY_ENV });
    const { profiles } = saveAntigravityKeyProfile({ name: "Relay", apiKey: TEST_KEY, model: "Gemini 3.8 Flash (Low)" });
    setActiveAntigravityKeyProfile(profiles[0].id);

    expect(applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "codex", env: {} })).toEqual({ startupCmd: "codex", env: {} });

    const pwsh = applyAntigravityKeyToLaunch({ terminal: "pwsh", startupCmd: "agy --dangerously-skip-permissions", env: AGY_ENV });
    expect(pwsh.startupCmd).toBe("agy --dangerously-skip-permissions --settings $env:CODEXFLOW_AGY_SETTINGS");
    expect(pwsh.startupCmd).not.toContain(TEST_KEY);
    expect(pwsh.env).toMatchObject({ GEMINI_API_KEY: TEST_KEY, GOOGLE_GEMINI_BASE_URL: "" });
    const settingsFile = String(pwsh.env?.CODEXFLOW_AGY_SETTINGS);
    expect(JSON.parse(fs.readFileSync(settingsFile, "utf8"))).toEqual({ modelProvider: "gemini", model: "Gemini 3.8 Flash (Low)" });

    expect(applyAntigravityKeyToLaunch({ terminal: "cmd", startupCmd: "agy", env: AGY_ENV }).startupCmd).toBe("agy --settings \"%CODEXFLOW_AGY_SETTINGS%\"");
    const wsl = applyAntigravityKeyToLaunch({ terminal: "wsl", startupCmd: "agy", env: AGY_ENV });
    expect(wsl.startupCmd).toBe("agy --settings \"$CODEXFLOW_AGY_SETTINGS\"");
    expect(JSON.parse(String(wsl.env?.CODEXFLOW_AGY_SETTINGS))).toEqual({ modelProvider: "gemini", model: "Gemini 3.8 Flash (Low)" });

    removeAntigravityKeyProfile(profiles[0].id);
    expect(listAntigravityKeyProfiles().activeId).toBe("");
  });
});
