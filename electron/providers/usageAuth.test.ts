// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isUsageAuthProvider, usesProviderApiKey } from "./usageAuth";

const mocks = vi.hoisted(() => ({ env: vi.fn(), wsl: vi.fn() }));
vi.mock("../windowsPathEnvironment", () => ({ refreshWindowsEnvironment: mocks.env }));
vi.mock("../wsl", () => ({ execInWslAsync: mocks.wsl }));

const native = { terminal: "pwsh" } as const;
let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "provider-usage-auth-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
  mocks.env.mockReset().mockResolvedValue({ CODEX_HOME: home, CLAUDE_CONFIG_DIR: home, GEMINI_HOME: home });
  mocks.wsl.mockReset();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

it("Codex 只采用生效供应商的鉴权配置，兼容旧版 Key 登录和残留订阅账号", async () => {
  const auth = path.join(home, "auth.json");
  const config = path.join(home, "config.toml");
  await writeFile(auth, '{"auth_mode":"chatgpt","OPENAI_API_KEY":"unused-fixture-key"}');
  await writeFile(config, 'model_provider = "openai"\n[model_providers.relay]\nexperimental_bearer_token = "fixture-key"\n');
  expect(await usesProviderApiKey("codex", native)).toBe(false);
  await writeFile(config, 'model_provider = "relay"\n[model_providers."relay"]\nexperimental_bearer_token = "fixture-key" # key\n');
  expect(await usesProviderApiKey("codex", native)).toBe(true);
  await writeFile(config, "");
  await writeFile(auth, '\uFEFF{"OPENAI_API_KEY":"fixture-key"}');
  expect(await usesProviderApiKey("codex", native)).toBe(true);
});

it("WSL 中的 Codex 供应商变量使用指定发行版，子进程只输出变量名", async () => {
  vi.spyOn(os, "platform").mockReturnValue("win32");
  await writeFile(path.join(home, "config.toml"), 'model_provider = "relay"\n[model_providers.relay]\nenv_key = "RELAY_KEY"\n');
  mocks.wsl.mockResolvedValueOnce(`home=${home}`).mockResolvedValueOnce("RELAY_KEY");
  expect(await usesProviderApiKey("codex", { terminal: "wsl", distro: "TestLinux" })).toBe(true);
  expect(mocks.wsl).toHaveBeenLastCalledWith("TestLinux", "case \"${RELAY_KEY:-}\" in *[![:space:]]*) printf '%s\\n' 'RELAY_KEY' ;; esac", { timeoutMs: 5000 });
  expect(mocks.env).not.toHaveBeenCalled();
});

it("WSL 中尚未创建配置目录时也能识别环境变量里的 Key", async () => {
  vi.spyOn(os, "platform").mockReturnValue("win32");
  mocks.wsl.mockResolvedValue("ANTHROPIC_API_KEY");
  expect(await usesProviderApiKey("claude", { terminal: "wsl" })).toBe(true);
});

it("Claude 识别配置和环境变量中的 Key，忽略空值和单独的代理地址", async () => {
  const settings = path.join(home, "settings.json");
  await writeFile(settings, '{"env":{"ANTHROPIC_AUTH_TOKEN":" ","ANTHROPIC_BASE_URL":"https://relay.example.test"}}');
  expect(await usesProviderApiKey("claude", native)).toBe(false);
  await writeFile(settings, '{"env":{"ANTHROPIC_AUTH_TOKEN":"fixture-key"}}');
  expect(await usesProviderApiKey("claude", native)).toBe(true);
  await writeFile(settings, "{}");
  mocks.env.mockResolvedValue({ CLAUDE_CONFIG_DIR: home, ANTHROPIC_API_KEY: "fixture-key" });
  expect(await usesProviderApiKey("claude", native)).toBe(true);
});

it("Gemini 区分 Google 登录、用户 .env 的 Key 和 Vertex API Key", async () => {
  const settings = path.join(home, "settings.json");
  await writeFile(path.join(home, ".env"), "export GEMINI_API_KEY='fixture-key' # comment\nGOOGLE_API_KEY=fixture-vertex-key\n");
  expect(await usesProviderApiKey("gemini", native)).toBe(true);
  await writeFile(settings, '{"security":{"auth":{"selectedType":"oauth-personal"}}}');
  expect(await usesProviderApiKey("gemini", native)).toBe(false);
  await writeFile(settings, '{"security":{"auth":{"selectedType":"vertex-ai"}}}');
  expect(await usesProviderApiKey("gemini", native)).toBe(true);
  await writeFile(settings, '{"security":{"auth":{"selectedType":"gateway"}}}');
  expect(await usesProviderApiKey("gemini", native)).toBe(true);
});

it("Antigravity 的 Gemini Key 只在选中对应模型供应商时生效", async () => {
  const cliHome = path.join(home, ".gemini", "antigravity-cli");
  await mkdir(cliHome, { recursive: true });
  mocks.env.mockResolvedValue({ GEMINI_API_KEY: "fixture-key" });
  expect(await usesProviderApiKey("antigravity", native)).toBe(false);
  await writeFile(path.join(cliHome, "settings.json"), '{"modelProvider":"gemini"}');
  expect(await usesProviderApiKey("antigravity", native)).toBe(true);
  expect(isUsageAuthProvider("__proto__")).toBe(false);
});

it("跟随 Antigravity 网关时不查询个人订阅用量，关闭网关后恢复", async () => {
  const dir = path.join(home, ".gemini", "config");
  await mkdir(dir, { recursive: true });
  for (const enabled of [true, false]) {
    await writeFile(path.join(dir, "config.json"), JSON.stringify({ gateway: { enabled, url: "https://example.test" } }));
    expect(await usesProviderApiKey("antigravity", native)).toBe(enabled);
  }
  mocks.env.mockResolvedValue({ AGY_LLM_GATEWAY_URL: "https://example.test" });
  expect(await usesProviderApiKey("antigravity", native)).toBe(true);
});
