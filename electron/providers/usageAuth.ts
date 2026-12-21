// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execInWslAsync } from "../wsl";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";
import type { ProviderRuntimeEnv } from "./runtime";

const PROVIDERS = {
  codex: { home: '${CODEX_HOME:-$HOME/.codex}', variables: ["CODEX_API_KEY", "OPENAI_API_KEY"] },
  claude: { home: '${CLAUDE_CONFIG_DIR:-${CLAUDE_HOME:-$HOME/.claude}}', variables: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] },
  gemini: { home: '${GEMINI_HOME:-${GEMINI_CLI_HOME:-$HOME}/.gemini}', variables: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_GCA"] },
  antigravity: { home: '$HOME/.gemini', variables: ["GEMINI_API_KEY", "AGY_LLM_GATEWAY_URL"] },
} as const;

export type UsageAuthProvider = keyof typeof PROVIDERS;

/** 只允许探测内置且有订阅用量面板的引擎。 */
export function isUsageAuthProvider(value: unknown): value is UsageAuthProvider {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(PROVIDERS, value);
}

/** 配置文件缺失或暂时不可读时按空文件处理。 */
export async function readUsageAuthConfig(home: string | undefined, ...parts: string[]): Promise<string> {
  if (!home) return "";
  return (await readFile(path.join(home, ...parts), "utf8").catch(() => "")).replace(/^\uFEFF/, "");
}

/** 仅读取鉴权判断所需的配置字段，解析失败不传播文件内容。 */
async function readJson(home: string | undefined, ...parts: string[]) {
  try { return JSON.parse(await readUsageAuthConfig(home, ...parts)); } catch { return null; }
}

/** 只把环境变量是否有值传出 WSL，布尔开关则要求值确实是 true。 */
function wslEnvProbe(name: string): string {
  const value = `"\${${name}:-}"`;
  const print = `printf '%s\\n' '${name}'`;
  return name.startsWith("GOOGLE_GENAI_USE_")
    ? `if [ ${value} = true ]; then ${print}; fi`
    : `case ${value} in *[![:space:]]*) ${print} ;; esac`;
}

/** 自定义变量名须先校验，WSL 只返回变量是否有值。 */
export async function hasWslUsageEnv(distro: string | undefined, name: string): Promise<boolean> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return false;
  return await execInWslAsync(distro, wslEnvProbe(name), { timeoutMs: 5000 }) === name;
}

/** 与 Windows 终端使用相同的环境，兼容变量名大小写。 */
export async function readNativeUsageEnv(): Promise<(name: string) => string | undefined> {
  const env = await refreshWindowsEnvironment(process.env);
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
  const [config, auth] = await Promise.all([readUsageAuthConfig(home, "config.toml"), readJson(home, "auth.json")]);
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

/** 根据引擎自身的用户配置辨识 API Key 模式，只返回布尔值。 */
export async function usesProviderApiKey(provider: UsageAuthProvider, runtime: ProviderRuntimeEnv): Promise<boolean> {
  const { home: wslHome, variables } = PROVIDERS[provider];
  let home: string | undefined;
  let hasEnv: (name: string) => Promise<boolean>;
  if (runtime.terminal === "wsl" && os.platform() === "win32") {
    const script = [`dir=$(wslpath -w "${wslHome}") && printf 'home=%s\\n' "$dir"`, ...variables.map(wslEnvProbe)].join("\n");
    const result = await execInWslAsync(runtime.distro, script, { timeoutMs: 5000 });
    if (result === null) throw new Error("WSL 鉴权探测失败");
    const present = result.split(/\r?\n/);
    home = present.find((line) => line.startsWith("home="))?.slice(5);
    /** 自定义供应商的变量名须先校验，且只查询是否有值。 */
    hasEnv = async (name) => {
      if (variables.some((variable) => variable === name)) return present.includes(name);
      return await hasWslUsageEnv(runtime.distro, name);
    };
  } else {
    const envValue = await readNativeUsageEnv();
    home = {
      codex: envValue("CODEX_HOME") || path.join(os.homedir(), ".codex"),
      claude: envValue("CLAUDE_CONFIG_DIR") || envValue("CLAUDE_HOME") || path.join(os.homedir(), ".claude"),
      gemini: envValue("GEMINI_HOME") || path.join(envValue("GEMINI_CLI_HOME") || os.homedir(), ".gemini"),
      antigravity: path.join(os.homedir(), ".gemini"),
    }[provider];
    /** 仅读取存在状态，布尔开关按字面值判断。 */
    hasEnv = async (name) => name.startsWith("GOOGLE_GENAI_USE_") ? envValue(name) === "true" : Boolean(envValue(name));
  }

  if (provider === "codex") return await usesCodexKey(home, hasEnv);
  if (provider === "antigravity") {
    const [settings, config] = await Promise.all([readJson(home, "antigravity-cli", "settings.json"), readJson(home, "config", "config.json")]);
    if (config?.gateway?.enabled === true || await hasEnv("AGY_LLM_GATEWAY_URL")) return true;
    return settings?.modelProvider === "gemini" && await hasEnv("GEMINI_API_KEY");
  }

  const settings = await readJson(home, "settings.json");
  if (provider === "claude") {
    const settingsEnv = settings?.env;
    return (await Promise.all(variables.map(async (name) => await hasEnv(name)
      || (typeof settingsEnv?.[name] === "string" && Boolean(settingsEnv[name].trim()))))).some(Boolean)
      || Boolean(typeof settings?.apiKeyHelper === "string" && settings.apiKeyHelper.trim());
  }

  const selected = settings?.security?.auth?.selectedType;
  if (selected === "gemini-api-key") return true;
  if (selected && selected !== "vertex-ai" && selected !== "gateway") return false;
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
