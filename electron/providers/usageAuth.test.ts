// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inspectOfficialLogin, isUsageAuthProvider, usesProviderApiKey, wslEnvProbe } from "./usageAuth";
import { buildWslLoginProbe } from "./wslLogin";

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

it("Codex 严格检查允许明确退出和订阅登录，密钥不因残留登录状态被忽略", async () => {
  const auth = path.join(home, "auth.json");
  expect(await usesProviderApiKey("codex", native, true)).toBe(false);
  await writeFile(path.join(home, "config.toml"), 'model_providers.relay = { env_key = "RELAY_KEY" }');
  for (const content of ["", "{}", '{"auth_mode":"chatgpt","OPENAI_API_KEY":null}']) {
    await writeFile(auth, content);
    expect(await usesProviderApiKey("codex", native, true)).toBe(false);
  }
  mocks.env.mockResolvedValueOnce({ CODEX_HOME: home, OPENAI_API_KEY: "fixture-key" });
  expect(await usesProviderApiKey("codex", native, true)).toBe(true);
  await writeFile(auth, '{"auth_mode":"chatgpt","OPENAI_API_KEY":"fixture-key"}');
  expect(await usesProviderApiKey("codex", native, true)).toBe(true);
  expect(await usesProviderApiKey("codex", native)).toBe(false);
});

it("Codex 严格检查只接受单会话，普通用量和密钥模式保持原判断", async () => {
  const file = path.join(home, "auth.json");
  await writeFile(file, '{"auth_mode":"chatgpt","other_sessions":[]}');
  expect(await usesProviderApiKey("codex", native, true)).toBe(false);
  for (const other_sessions of [[{}], null, {}, ""]) {
    await writeFile(file, JSON.stringify({ auth_mode: "chatgpt", other_sessions }));
    await expect(usesProviderApiKey("codex", native, true)).rejects.toThrow("无法确认");
    expect(await usesProviderApiKey("codex", native)).toBe(false);
  }
  await writeFile(file, '{"OPENAI_API_KEY":"fixture","other_sessions":[{}]}');
  expect(await usesProviderApiKey("codex", native, true)).toBe(true);
});

it("Codex 操作期间主目录变化时停止写入，定位和鉴权使用同一份刷新后的环境", async () => {
  const { resolveCodexAuthJsonPathAsync } = await import("../codex/authPath");
  const file = path.join(home, "auth.json");
  expect(await resolveCodexAuthJsonPathAsync({ key: "native", options: {} })).toEqual({ ok: true, authJsonPath: file });
  expect(await usesProviderApiKey("codex", native, true, file)).toBe(false);
  mocks.env.mockResolvedValueOnce({ CODEX_HOME: path.join(home, "other") });
  // 已刷新过的启动环境不能在严格鉴权时被二次探测覆盖。
  expect(await usesProviderApiKey("codex", native, true, file, { CODEX_HOME: home, CODEX_API_KEY: "fixture" })).toBe(true);
  await expect(usesProviderApiKey("codex", native, true, file)).rejects.toThrow("运行环境已变更");
});

it("Codex 文件切换拒绝非文件存储和外部身份，不影响普通用量识别", async () => {
  const config = path.join(home, "config.toml");
  await writeFile(path.join(home, "auth.json"), '{"auth_mode":"chatgpt"}');
  for (const content of [
    'cli_auth_credentials_store = "auto"', 'cli_auth_credentials_store = "keyring"',
    'cli_auth_credentials_store = "ephemeral"', 'cli_auth_credentials_store = 1',
    'profile = "work"\n[profiles.work]\ncli_auth_credentials_store = "keyring"',
  ]) {
    await writeFile(config, content);
    await expect(usesProviderApiKey("codex", native, true)).rejects.toThrow("无法确认");
    expect(await usesProviderApiKey("codex", native)).toBe(false);
  }
  await writeFile(config, 'cli_auth_credentials_store = "file"');
  expect(await usesProviderApiKey("codex", native, true)).toBe(false);
  for (const name of ["CODEX_ACCESS_TOKEN", "OPENAI_FEDERATION_RULE_ID", "OPENAI_IDENTITY_TOKEN_FILE"]) {
    mocks.env.mockResolvedValueOnce({ CODEX_HOME: home, [name]: "fixture" });
    await expect(usesProviderApiKey("codex", native, true)).rejects.toThrow("无法确认");
  }
});

it("Codex 严格检查拒绝损坏或不可读的文件，不回传解析错误中的敏感内容", async () => {
  const config = path.join(home, "config.toml");
  const auth = path.join(home, "auth.json");
  for (const content of ['{"fixture-key":', '{"auth_mode":"unknown"}']) {
    await writeFile(auth, content);
    await expect(usesProviderApiKey("codex", native, true)).rejects.toThrow(/^无法确认 Codex 登录方式$/);
  }
  await writeFile(auth, "{}");
  await writeFile(config, 'experimental_bearer_token = "fixture-key');
  await expect(usesProviderApiKey("codex", native, true)).rejects.toThrow(/^无法确认 Codex 登录方式$/);
  await rm(config);
  await mkdir(config);
  await expect(usesProviderApiKey("codex", native, true)).rejects.toThrow(/^无法确认 Codex 登录方式$/);
  expect(await usesProviderApiKey("codex", native)).toBe(false);
});

it("WSL 严格检查要求 Codex 主目录可定位且当前配置档的自定义变量可确认", async () => {
  vi.spyOn(os, "platform").mockReturnValue("win32");
  const wsl = { terminal: "wsl", distro: "TestLinux" } as const;
  mocks.wsl.mockResolvedValueOnce("");
  await expect(usesProviderApiKey("codex", wsl, true)).rejects.toThrow();
  await writeFile(path.join(home, "config.toml"), [
    'profile = "work"', 'profiles.work.model_provider = "relay"', 'model_providers.relay = { env_key = "RELAY_KEY" }',
  ].join("\n"));
  for (const result of [null, ""]) {
    mocks.wsl.mockResolvedValueOnce(`home=${home}`).mockResolvedValueOnce(result);
    await expect(usesProviderApiKey("codex", wsl, true)).rejects.toThrow();
  }
  mocks.wsl.mockResolvedValueOnce(`home=${home}`).mockResolvedValueOnce("RELAY_KEY");
  expect(await usesProviderApiKey("codex", wsl, true)).toBe(true);
});

it("WSL 中的 Codex 供应商变量使用指定发行版，子进程只输出变量名", async () => {
  vi.spyOn(os, "platform").mockReturnValue("win32");
  await writeFile(path.join(home, "config.toml"), 'model_provider = "relay"\n[model_providers.relay]\nenv_key = "RELAY_KEY"\n');
  mocks.wsl.mockResolvedValueOnce(`home=${home}`).mockResolvedValueOnce("RELAY_KEY");
  expect(await usesProviderApiKey("codex", { terminal: "wsl", distro: "TestLinux" })).toBe(true);
  expect(mocks.wsl).toHaveBeenLastCalledWith("TestLinux", buildWslLoginProbe(wslEnvProbe("RELAY_KEY")), { timeoutMs: 5000 });
  expect(mocks.env).not.toHaveBeenCalled();
});

it("官方登录复用密钥优先级，WSL 放行只携带目录和生效变量名", async () => {
  vi.spyOn(os, "platform").mockReturnValue("win32");
  const env = { terminal: "wsl", distro: "TestLinux" } as const;
  mocks.wsl.mockResolvedValueOnce("").mockResolvedValueOnce("home=" + home + "\nGEMINI_API_KEY\nEXTRA");
  await expect(inspectOfficialLogin("antigravity", env)).rejects.toThrow("登录目录");
  const source = await inspectOfficialLogin("antigravity", env);
  expect(source).toMatchObject({ apiKey: false, guard: { home, present: ["GEMINI_API_KEY"] } });
  expect(JSON.stringify(source)).not.toContain("EXTRA");
});

it("WSL 中尚未创建配置目录时也能识别环境变量里的 Key", async () => {
  vi.spyOn(os, "platform").mockReturnValue("win32");
  mocks.wsl.mockResolvedValue("ANTHROPIC_API_KEY");
  expect(await usesProviderApiKey("claude", { terminal: "wsl" })).toBe(true);
});

it.each(["", "null", "[]", '{"apiKeyHelper":"fixture",', '{"apiKeyHelper":true}', '{"env":[]}', '{"env":{"ANTHROPIC_API_KEY":42}}'])(
  "Claude 配置损坏时不放行登录和订阅查询（%s）", async text => {
    const file = path.join(home, "settings.json");
    await writeFile(file, text);
    await expect(inspectOfficialLogin("claude", native)).rejects.toThrow(/^无法确认登录配置$/);
    await expect(usesProviderApiKey("claude", native)).rejects.toThrow(/^无法确认登录配置$/);
  });

it("Claude 设置缺失时允许默认登录，存在但无法读取时停止", async () => {
  expect((await inspectOfficialLogin("claude", native)).apiKey).toBe(false);
  await mkdir(path.join(home, "settings.json"));
  await expect(inspectOfficialLogin("claude", native)).rejects.toThrow();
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

it.each([
  ["gemini", "settings.json", { security: [] }],
  ["gemini", "settings.json", { security: { auth: null } }],
  ["gemini", "settings.json", { security: { auth: { selectedType: ["gemini-api-key"] } } }],
  ["antigravity", ".gemini/config/config.json", { gateway: true }],
  ["antigravity", ".gemini/config/config.json", { gateway: { enabled: "true" } }],
  ["antigravity", ".gemini/antigravity-cli/settings.json", { modelProvider: ["gemini"] }],
] as const)("%s 鉴权字段类型错误时停止查询和登录（%s，%j）", async (provider, name, data) => {
  const file = path.join(home, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(data));
  await expect(usesProviderApiKey(provider, native)).rejects.toThrow(/^无法确认登录配置$/);
  await expect(inspectOfficialLogin(provider, native)).rejects.toThrow(/^无法确认登录配置$/);
});

it.each(["gemini-api-key", "oauth-personal"])("Gemini 设置的注释和字符串内的斜杠不影响鉴权方式 %s", async selectedType => {
  const text = [
    '{ // "security": null,',
    '  "note": "https://example.test/\\\"/*text*/",',
    '  /* 已注释的旧设置 */ "security": {"auth":{"selectedType":"' + selectedType + '"}}',
    '}',
  ].join("\r\n");
  await writeFile(path.join(home, "settings.json"), text);
  expect((await inspectOfficialLogin("gemini", native)).apiKey).toBe(selectedType === "gemini-api-key");
  await expect(inspectOfficialLogin("claude", native)).rejects.toThrow("无法确认登录配置");
});

it.each(['{} /*', '{"security":n/* */ull}', '{"n":1/* */2}'])("Gemini 不把注释旁的损坏配置当作有效登录 %s", async text => {
  await writeFile(path.join(home, "settings.json"), text);
  await expect(usesProviderApiKey("gemini", native)).rejects.toThrow("无法确认登录配置");
});

it.each(["", "unknown-api-key"])("Gemini 指定无法识别的登录方式时不猜测订阅或密钥（%s）", async selectedType => {
  mocks.env.mockResolvedValue({ GEMINI_HOME: home, GEMINI_API_KEY: "fixture-key" });
  await writeFile(path.join(home, "settings.json"), JSON.stringify({ security: { auth: { selectedType } } }));
  await expect(usesProviderApiKey("gemini", native)).rejects.toThrow("无法确认登录配置");
  await expect(inspectOfficialLogin("gemini", native)).rejects.toThrow("无法确认登录配置");
});

it("Gemini 区分 Google 登录、用户 .env 的 Key 和 Vertex API Key", async () => {
  const settings = path.join(home, "settings.json");
  await writeFile(path.join(home, ".env"), "export GEMINI_API_KEY='fixture-key' # comment\nGOOGLE_API_KEY=fixture-vertex-key\n");
  expect(await usesProviderApiKey("gemini", native)).toBe(true);
  for (const selectedType of ["oauth-personal", "cloud-shell", "compute-default-credentials"]) {
    await writeFile(settings, JSON.stringify({ security: { auth: { selectedType } } }));
    expect(await usesProviderApiKey("gemini", native)).toBe(false);
  }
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
