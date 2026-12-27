// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from "node:os";
import path from "node:path";
import { parse, type TomlTable } from "smol-toml";
import { stripJsonComments } from "../jsonComments";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";
import { readOptionalAuthFile } from "./authFile";
import { probeWslLogin } from "./wslLogin";
import type { ProviderRuntimeEnv } from "./runtime";

const PROVIDERS = {
  codex: { home: '${CODEX_HOME:-$HOME/.codex}', variables: ["CODEX_API_KEY", "OPENAI_API_KEY"] },
  claude: { home: '${CLAUDE_CONFIG_DIR:-${CLAUDE_HOME:-$HOME/.claude}}', variables: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] },
  gemini: { home: '${GEMINI_HOME:-${GEMINI_CLI_HOME:-$HOME}/.gemini}', variables: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_GCA"] },
  antigravity: { home: '$HOME/.gemini', variables: ["GEMINI_API_KEY", "AGY_LLM_GATEWAY_URL"] },
} as const;

export type UsageAuthProvider = keyof typeof PROVIDERS;
export type WslLoginGuard = { home: string; variables: readonly string[]; present: readonly string[]; homeExpression: string };

// 外部登录不依赖 auth.json，只在文件切换前检查，普通用量判断保持不变。
const CODEX_EXTERNAL_AUTH = ["CODEX_ACCESS_TOKEN", "OPENAI_FEDERATION_RULE_ID", "OPENAI_IDENTITY_TOKEN_FILE"];
export const CODEX_AUTH_VARIABLES = [...PROVIDERS.codex.variables, ...CODEX_EXTERNAL_AUTH];

/** 只允许探测内置且有订阅用量面板的引擎。 */
export function isUsageAuthProvider(value: unknown): value is UsageAuthProvider {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PROVIDERS, value);
}

/** 只有文件缺失时才使用默认值，不能把读取失败当作没有密钥。 */
export async function readUsageAuthConfig(home: string | undefined, ...parts: string[]): Promise<string> {
  if (!home) return "";
  return (await readOptionalAuthFile(path.join(home, ...parts)))?.toString("utf8").replace(/^\uFEFF/, "") ?? "";
}

/** 仅 Codex 的空登录文件等同退出。损坏的设置不能放行订阅查询或登录。 */
async function readJson(home: string | undefined, file: string, allowComments = false) {
  if (!home) return null;
  const content = await readOptionalAuthFile(path.join(home, file));
  if (content === null) return null;
  const text = content.toString("utf8").replace(/^\uFEFF/, "");
  if (file === "auth.json" && !text.trim()) return null;
  try {
    const data = JSON.parse(allowComments ? stripJsonComments(text) : text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch { /* 解析错误可能带有密钥原文。 */ }
  throw new Error("无法确认登录配置");
}

/** 只把环境变量是否有值传出 WSL，布尔开关则要求值确实是 true。 */
export function wslEnvProbe(name: string): string {
  const value = `"\${${name}:-}"`;
  const print = `printf '%s\\n' '${name}'`;
  return name.startsWith("GOOGLE_GENAI_USE_")
    ? `if [ ${value} = true ]; then ${print}; fi`
    : `case ${value} in *[![:space:]]*) ${print} ;; esac`;
}

/** 自定义变量名须先校验，WSL 只返回变量是否有值。 */
export async function hasWslUsageEnv(distro: string | undefined, name: string): Promise<boolean> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return false;
  return await probeWslLogin(distro, wslEnvProbe(name)) === name;
}

/** 与 Windows 终端使用相同的环境，兼容变量名大小写。 */
export async function readNativeUsageEnv(required = false, snapshot?: NodeJS.ProcessEnv): Promise<(name: string) => string | undefined> {
  const env = snapshot ?? await refreshWindowsEnvironment(process.env, required);
  if (os.platform() !== "win32") return (name) => env[name]?.trim();
  const entries = new Map(Object.entries(env).map(([name, value]) => [name.toUpperCase(), value]));
  return (name) => entries.get(name.toUpperCase())?.trim();
}

/** 从 TOML 的根或指定表提取鉴权相关字符串。 */
export function readTomlAuthSection(config: string, ...section: string[]): Map<string, string> {
  // shortcut: 支持常见的独立表和单行字符串，需要读取内联表或多行字符串时接入完整解析器。
  const sections = config.split(/^[ \t]*\[([^\]\r\n]+)\][ \t]*(?:#.*)?\r?$/gm);
  const target = section.join("\0");
  const index = section.length ? sections.findIndex((name, i) => i % 2 === 1 &&
    Array.from(name.matchAll(/"([^"]*)"|'([^']*)'|([\w-]+)/g), ([, basic, literal, bare]) => basic ?? literal ?? bare).join("\0") === target) : -1;
  const body = section.length && index < 0 ? "" : sections[index + 1];
  const assignment = /^[ \t]*(model_provider|env_key|experimental_bearer_token|default|api_key)[ \t]*=[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)')[ \t]*(?:#.*)?\r?$/gm;
  return new Map(Array.from(body.matchAll(assignment), ([, key, basic, literal]) => [key, (basic ?? literal).trim()]));
}

/** 找到 Codex 当前选中的供应商，只检查该供应商的鉴权字段。 */
async function usesCodexKey(home: string | undefined, hasEnv: (name: string) => Promise<boolean>): Promise<boolean> {
  // 顶栏沿用旧版的尽力探测，改写登录前另由严格检查把关。
  const [config, auth] = await Promise.all([readUsageAuthConfig(home, "config.toml").catch(() => ""), readJson(home, "auth.json").catch(() => null)]);
  const root = readTomlAuthSection(config);
  const provider = root.get("model_provider");
  const active = provider ? readTomlAuthSection(config, "model_providers", provider) : root;
  const envKey = active.get("env_key");
  if (envKey) return await hasEnv(envKey);
  if (active.get("experimental_bearer_token") || root.get("experimental_bearer_token") || await hasEnv("CODEX_API_KEY")) return true;
  if (auth?.auth_mode) return auth.auth_mode === "apikey";
  if (auth?.tokens?.access_token) return false;
  return Boolean(typeof auth?.OPENAI_API_KEY === "string" && auth.OPENAI_API_KEY.trim()) || await hasEnv("OPENAI_API_KEY");
}

/** 只解析当前配置档和供应商，引用缺失或类型不符时拒绝切换。 */
function selectedCodexTable(tables: unknown, name: unknown, fallback?: TomlTable): TomlTable {
  if (typeof name !== "string" || !name.trim()) throw new Error();
  if (tables !== undefined && (!tables || typeof tables !== "object" || Array.isArray(tables))) throw new Error();
  const value = (tables as TomlTable | undefined)?.[name];
  if (value === undefined && fallback) return fallback;
  if (!value || typeof value !== "object" || Array.isArray(value) || value instanceof Date) throw new Error();
  return value as TomlTable;
}

/** 官方文件还能携带其他账号的授权，只有缺省或空数组能按单个账号处理。 */
export function assertSingleCodexSession(otherSessions: unknown): void {
  if (otherSessions !== undefined && (!Array.isArray(otherSessions) || otherSessions.length !== 0))
    throw new Error("不支持将多会话登录作为单个账号操作");
}

/** 官方登录和恢复备份共用登录限制。只有退出状态没有待核对的工作区。 */
export function assertCodexLoginPolicy(config: Buffer | null, identity: { accountId?: string | null } | null): void {
  const root = parse(config?.toString("utf8").replace(/^\uFEFF/, "") ?? "");
  const profile = root.profile === undefined ? undefined : selectedCodexTable(root.profiles, root.profile);
  for (const policy of [root, profile]) {
    if (!policy) continue;
    if (policy.forced_login_method !== undefined && policy.forced_login_method !== "chatgpt")
      throw new Error("CODEX_SWITCH_POLICY");
    const allowed = policy.forced_chatgpt_workspace_id;
    if (allowed === undefined) continue;
    const ids = Array.isArray(allowed) ? allowed : [allowed];
    if (!ids.length || !ids.every(id => typeof id === "string" && id.trim())
      || (identity && !ids.some(id => id === identity.accountId))) throw new Error("CODEX_SWITCH_POLICY");
  }
}

/** 仅在改动账号前完整解析配置。探测不全时拒绝操作，避免把配置或密钥带入错误信息。 */
async function usesStrictCodexKey(home: string | undefined, hasEnv: (name: string) => Promise<boolean>): Promise<boolean> {
  try {
    if (!home || !path.isAbsolute(home)) throw new Error();
    const [config, authFile] = await Promise.all([readUsageAuthConfig(home, "config.toml"), readJson(home, "auth.json")]);
    const root = parse(config);
    const profile = root.profile === undefined ? undefined : selectedCodexTable(root.profiles, root.profile);
    // auto 可能选用系统钥匙串，写入文件也无法保证新终端切到目标账号。
    for (const store of [root.cli_auth_credentials_store, profile?.cli_auth_credentials_store]) {
      if (store !== undefined && store !== "file") throw new Error();
    }
    for (const variable of CODEX_EXTERNAL_AUTH) if (await hasEnv(variable)) throw new Error();
    const provider = profile?.model_provider ?? root.model_provider ?? "openai";
    const active = selectedCodexTable(root.model_providers, provider, provider === "openai" ? root : undefined);
    if (active.env_key !== undefined) {
      if (typeof active.env_key !== "string" || !await hasEnv(active.env_key.trim())) throw new Error();
      return true;
    }
    if (active.experimental_bearer_token || root.experimental_bearer_token
      || await hasEnv("CODEX_API_KEY") || await hasEnv("OPENAI_API_KEY")) return true;
    if (active.auth || active.gateway_oauth || active.aws || active.requires_openai_auth === false) throw new Error();
    const auth = authFile ?? {};
    if (auth.auth_mode === "apikey" || auth.OPENAI_API_KEY) return true;
    assertSingleCodexSession(auth.other_sessions);
    if (auth.auth_mode != null && !["chatgpt", "chatgptAuthTokens"].includes(auth.auth_mode)) throw new Error();
    return false;
  } catch {
    throw new Error("无法确认 Codex 登录方式");
  }
}

/** 一次读取子进程可见的目录和变量，登录握手只传递变量名。 */
export async function readAuthEnvironment(provider: UsageAuthProvider, runtime: ProviderRuntimeEnv, strictCodex: boolean, nativeEnv?: NodeJS.ProcessEnv) {
  const { home: wslHome, variables: standard } = PROVIDERS[provider];
  const variables = provider === "codex" && strictCodex ? CODEX_AUTH_VARIABLES : standard;
  let home: string | undefined;
  let guard: WslLoginGuard | undefined;
  let hasEnv: (name: string) => Promise<boolean>;
  if (runtime.terminal === "wsl" && os.platform() === "win32") {
    const script = [`dir=$(wslpath -w "${wslHome}") && printf 'home=%s\\n' "$dir"`, ...variables.map(wslEnvProbe)].join("\n");
    const result = await probeWslLogin(runtime.distro, script);
    if (result === null) throw new Error("WSL 鉴权探测失败");
    const present = result.split(/\r?\n/);
    home = present.find((line) => line.startsWith("home="))?.slice(5);
    if (home) guard = { home, variables, present: variables.filter(name => present.includes(name)), homeExpression: wslHome };
    /** 自定义供应商的变量名须先校验，且只查询是否有值。 */
    hasEnv = async (name) => {
      if (variables.some((variable) => variable === name)) return present.includes(name);
      return await hasWslUsageEnv(runtime.distro, name);
    };
  } else {
    const envValue = await readNativeUsageEnv(provider === "codex" && strictCodex, nativeEnv);
    home = {
      codex: envValue("CODEX_HOME") || path.join(os.homedir(), ".codex"),
      claude: envValue("CLAUDE_CONFIG_DIR") || envValue("CLAUDE_HOME") || path.join(os.homedir(), ".claude"),
      gemini: envValue("GEMINI_HOME") || path.join(envValue("GEMINI_CLI_HOME") || os.homedir(), ".gemini"),
      antigravity: path.join(os.homedir(), ".gemini"),
    }[provider];
    /** 仅读取存在状态，布尔开关按字面值判断。 */
    hasEnv = async (name) => name.startsWith("GOOGLE_GENAI_USE_") ? envValue(name) === "true" : Boolean(envValue(name));
  }

  return { home, hasEnv, guard };
}

/** 订阅用量与登录使用同一套密钥优先级。 */
export async function usesProviderApiKey(provider: UsageAuthProvider, runtime: ProviderRuntimeEnv, strictCodex = false, expectedAuthPath?: string, nativeEnv?: NodeJS.ProcessEnv): Promise<boolean> {
  const { home, hasEnv } = await readAuthEnvironment(provider, runtime, strictCodex, nativeEnv);
  if (provider === "codex") {
    if (expectedAuthPath && (!home || path.join(home, "auth.json") !== expectedAuthPath)) throw new Error("运行环境已变更");
    return strictCodex ? usesStrictCodexKey(home, hasEnv) : usesCodexKey(home, hasEnv);
  }
  return usesOfficialKey(provider, home, hasEnv);
}

/** 登录时无法定位配置目录就停止，避免使用另一套默认凭据。 */
export async function inspectOfficialLogin(provider: Exclude<UsageAuthProvider, "codex">, runtime: ProviderRuntimeEnv, nativeEnv?: NodeJS.ProcessEnv) {
  const { home, hasEnv, guard } = await readAuthEnvironment(provider, runtime, false, nativeEnv);
  if (!home || !path.isAbsolute(home) || /[\r\n\0]/.test(home)) throw new Error("无法确认登录目录");
  return { home, guard, apiKey: await usesOfficialKey(provider, home, hasEnv) };
}

/** 鉴权字段可以省略，类型错误时不能猜测为订阅登录。 */
function checkAuthField(value: unknown, type: "object" | "string" | "boolean") {
  if (value !== undefined && (value === null || Array.isArray(value) || typeof value !== type))
    throw new Error("无法确认登录配置");
}

/** 保留官方配置对密钥或订阅的明确选择。 */
async function usesOfficialKey(provider: Exclude<UsageAuthProvider, "codex">, home: string | undefined, hasEnv: (name: string) => Promise<boolean>) {
  if (provider === "antigravity") {
    const [settings, config] = await Promise.all([readJson(home, "antigravity-cli/settings.json"), readJson(home, "config/config.json")]);
    checkAuthField(config?.gateway, "object");
    checkAuthField(config?.gateway?.enabled, "boolean");
    checkAuthField(settings?.modelProvider, "string");
    if (config?.gateway?.enabled === true || await hasEnv("AGY_LLM_GATEWAY_URL")) return true;
    return settings?.modelProvider === "gemini" && await hasEnv("GEMINI_API_KEY");
  }

  // Gemini 的官方设置加载器允许行注释和块注释。
  const settings = await readJson(home, "settings.json", provider === "gemini");
  if (provider === "claude") {
    const settingsEnv = settings?.env;
    checkAuthField(settingsEnv, "object");
    checkAuthField(settings?.apiKeyHelper, "string");
    for (const name of PROVIDERS.claude.variables) checkAuthField(settingsEnv?.[name], "string");
    return (await Promise.all(PROVIDERS.claude.variables.map(async (name) => await hasEnv(name)
      || (typeof settingsEnv?.[name] === "string" && Boolean(settingsEnv[name].trim()))))).some(Boolean)
      || Boolean(typeof settings?.apiKeyHelper === "string" && settings.apiKeyHelper.trim());
  }

  checkAuthField(settings?.security, "object");
  checkAuthField(settings?.security?.auth, "object");
  const selected = settings?.security?.auth?.selectedType;
  if (selected === "gemini-api-key") return true;
  if (selected === "oauth-personal" || selected === "cloud-shell" || selected === "compute-default-credentials") return false;
  // 只在未指定方式时按环境推断。遇到新版本的未知方式不能直接按订阅读取。
  if (selected !== undefined && selected !== "vertex-ai" && selected !== "gateway") throw new Error("无法确认登录配置");
  const dotenv = await readUsageAuthConfig(home, ".env");
  /** 只检查 Gemini 用户级 .env 中的相关变量，不加载到进程环境。 */
  const geminiEnv = async (name: string) => {
    const entry = dotenv.match(new RegExp(`^[ \\t]*(?:export[ \\t]+)?${name}[ \\t]*=[ \\t]*(?:"([^"\\r\\n]*)"|'([^'\\r\\n]*)'|([^#\\r\\n]*))`, "m"));
    const value = entry?.slice(1).find((part) => part !== undefined)?.trim();
    return await hasEnv(name) || (name.startsWith("GOOGLE_GENAI_USE_") ? value === "true" : Boolean(value));
  };
  if (selected === "vertex-ai") return await geminiEnv("GOOGLE_API_KEY");
  if (selected === "gateway") return await geminiEnv("GEMINI_API_KEY");
  if (await geminiEnv("GOOGLE_GENAI_USE_GCA")) return false;
  return await geminiEnv("GOOGLE_GENAI_USE_VERTEXAI") ? await geminiEnv("GOOGLE_API_KEY") : await geminiEnv("GEMINI_API_KEY");
}
