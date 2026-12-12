// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { app, safeStorage } from "electron";
import { readStoredJson, writeStoredJson } from "../stores/jsonFileStore";

/** 渲染进程可见的 Key 配置：不含明文或密文 Key。 */
export type AntigravityKeyProfile = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  keyHint: string;
};

export type AntigravityKeyProfilesState = {
  /** 空串表示使用 agy 自身的官方登录。 */
  activeId: string;
  profiles: AntigravityKeyProfile[];
};

type StoredProfile = AntigravityKeyProfile & {
  /** safeStorage（Windows 为 DPAPI）加密后的 Key，base64。 */
  key: string;
};

type Store = { activeId: string; profiles: StoredProfile[] };

const PROVIDER_ENV_KEY = "ANTIGRAVITY_CODEXFLOW_PROVIDER_ID";
const SETTINGS_ENV_KEY = "CODEXFLOW_AGY_SETTINGS";

/**
 * Key 配置文件位置。
 */
function storePath(): string {
  return path.join(app.getPath("userData"), "antigravity-keys.json");
}

/**
 * 只读查询可回退到空配置，写入前必须确认原有密钥均可保留。
 */
function readStore(forWrite = false): Store {
  try {
    const raw = readStoredJson(storePath(), { profiles: [] }) as Partial<Store> | null;
    if (forWrite && !Array.isArray(raw?.profiles)) throw new Error("Invalid profiles");
    const profiles: StoredProfile[] = (Array.isArray(raw?.profiles) ? raw.profiles : [])
      .filter((p: any) => p && typeof p.id === "string" && typeof p.key === "string")
      .map((p: any) => ({ id: p.id, name: String(p.name || ""), baseUrl: String(p.baseUrl || ""), model: String(p.model || ""), keyHint: String(p.keyHint || ""), key: p.key }));
    if (forWrite && profiles.length !== raw?.profiles?.length) throw new Error("Invalid profile");
    const activeId = profiles.some((p) => p.id === raw?.activeId) ? String(raw?.activeId) : "";
    return { activeId, profiles };
  } catch {
    if (forWrite) throw new Error("Cannot read existing Antigravity key profiles. The file has been preserved.");
    return { activeId: "", profiles: [] };
  }
}

/**
 * 写回配置并返回渲染进程可见的状态。
 */
function writeStore(store: Store): AntigravityKeyProfilesState {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  writeStoredJson(storePath(), store, 0o600);
  return toState(store);
}

/**
 * 去掉密文字段。
 */
function toState(store: Store): AntigravityKeyProfilesState {
  return { activeId: store.activeId, profiles: store.profiles.map(({ key: _key, ...rest }) => rest) };
}

/**
 * 只露出末 4 位，便于区分多个 Key。
 */
function maskKey(key: string): string {
  return key.length > 8 ? `••••${key.slice(-4)}` : "••••";
}

/**
 * 列出全部 Key 配置。
 */
export function listAntigravityKeyProfiles(): AntigravityKeyProfilesState {
  return toState(readStore());
}

/**
 * 新增或更新一个 Key 配置；编辑时 apiKey 留空表示保留原 Key。
 */
export function saveAntigravityKeyProfile(input: { id?: string; name?: string; apiKey?: string; baseUrl?: string; model?: string }): AntigravityKeyProfilesState {
  const name = String(input?.name || "").trim();
  const apiKey = String(input?.apiKey || "").trim();
  const baseUrl = String(input?.baseUrl || "").trim().replace(/\/+$/, "");
  const model = String(input?.model || "").trim();
  if (!name) throw new Error("name is required");
  if (baseUrl && !/^https?:\/\/\S+$/i.test(baseUrl)) throw new Error("base URL must start with http:// or https://");
  const store = readStore(true);
  const existing = store.profiles.find((p) => p.id === input?.id);
  if (!existing && !apiKey) throw new Error("API key is required");
  if (apiKey && !safeStorage.isEncryptionAvailable()) throw new Error("system encryption is unavailable, refusing to store the key in plain text");
  const next: StoredProfile = {
    id: existing?.id || crypto.randomUUID(),
    name,
    baseUrl,
    model,
    key: apiKey ? safeStorage.encryptString(apiKey).toString("base64") : existing!.key,
    keyHint: apiKey ? maskKey(apiKey) : existing!.keyHint,
  };
  store.profiles = existing ? store.profiles.map((p) => (p.id === next.id ? next : p)) : [...store.profiles, next];
  return writeStore(store);
}

/**
 * 删除一个 Key 配置；删除的是当前启用项时回到官方登录。
 */
export function removeAntigravityKeyProfile(id: string): AntigravityKeyProfilesState {
  const store = readStore(true);
  store.profiles = store.profiles.filter((p) => p.id !== id);
  if (store.activeId === id) store.activeId = "";
  return writeStore(store);
}

/**
 * 切换新开 Antigravity 终端使用的 Key；空串表示官方登录。
 */
export function setActiveAntigravityKeyProfile(id: string): AntigravityKeyProfilesState {
  const store = readStore(true);
  store.activeId = store.profiles.some((p) => p.id === id) ? id : "";
  return writeStore(store);
}

/**
 * 为启用了 Key 的 Antigravity 终端补上 Key 环境变量与 `--settings`。
 * agy 只从进程环境读取 Key，`modelProvider` 通过 `--settings` 仅对本次会话生效、不写 settings.json，
 * 所以其它终端里直接运行 agy 仍是官方登录，会话也照常写入默认目录。
 */
export function applyAntigravityKeyToLaunch(args: { terminal: string; startupCmd: string; env?: Record<string, string> }): { startupCmd: string; env?: Record<string, string> } {
  const { terminal, startupCmd, env } = args;
  if (String(env?.[PROVIDER_ENV_KEY] || "").toLowerCase() !== "antigravity" || !startupCmd.trim()) return { startupCmd, env };
  const store = readStore();
  const profile = store.profiles.find((p) => p.id === store.activeId);
  if (!profile) return { startupCmd, env };
  let apiKey = "";
  // 解密失败时 agy 会直接退回命令行，无法发出结束钩子。
  try { apiKey = safeStorage.decryptString(Buffer.from(profile.key, "base64")); } catch {}
  if (!apiKey) throw new Error("Antigravity API key unavailable. Please enter the key again.");
  const settingsJson = JSON.stringify(profile.model ? { modelProvider: "gemini", model: profile.model } : { modelProvider: "gemini" });
  // WSL 由 bash 执行，可直接传 JSON；Windows PowerShell 5.1 / CMD 会破坏参数里的双引号，改传只含设置（不含 Key）的文件路径。
  let settingsValue = settingsJson;
  if (terminal !== "wsl") {
    settingsValue = path.join(app.getPath("userData"), "antigravity-launch", `settings-${profile.id}.json`);
    fs.mkdirSync(path.dirname(settingsValue), { recursive: true });
    fs.writeFileSync(settingsValue, settingsJson, "utf8");
  }
  // 参数值经环境变量中转，命令行里不出现 Key，也避开非 ASCII 路径在 ConPTY 输入时的编码问题。
  const settingsArg = terminal === "cmd" ? `"%${SETTINGS_ENV_KEY}%"` : terminal === "wsl" ? `"$${SETTINGS_ENV_KEY}"` : `$env:${SETTINGS_ENV_KEY}`;
  return {
    startupCmd: `${startupCmd} --settings ${settingsArg}`,
    env: { ...env, GEMINI_API_KEY: apiKey, GOOGLE_GEMINI_BASE_URL: profile.baseUrl, [SETTINGS_ENV_KEY]: settingsValue },
  };
}
