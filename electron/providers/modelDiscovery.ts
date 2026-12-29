// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { createHash } from "node:crypto";
import { parse } from "smol-toml";
import type { AgyProfile } from "../antigravity/keyDirectory";
import { codexCatalogArg, quoteShArg } from "../codex/config";
import { execInWslAsync } from "../wsl";
import { readUsageAuthConfig } from "./usageAuth";
import { MODEL_ID, parseCatalog, type ModelCatalog, type ModelListRequest, type ModelListResult } from "./modelCatalog";

type Runtime = ModelListRequest & { cwd: string; env: NodeJS.ProcessEnv; agy?: AgyProfile; codexCatalog?: string };
type Entry = { catalog?: ModelCatalog; expires: number; pending?: Promise<ModelListResult> };
const cache = new Map<string, Entry>();
const names = { codex: "codex", claude: "claude", gemini: "gemini", antigravity: "agy", grok: "grok" };
const clientInfo = { name: "codexflow", version: "1.0.0" };
const agySettings = '{"modelProvider":"gemini"}';
const claudeSettings = '{"disableAllHooks":true}';

/** 显式切换登录时立即丢弃上个账号的列表。 */
export function clearModelCatalogs() {
  cache.clear();
}

/** 只取文件元数据识别更新和账号切换，密钥及网关地址不写入缓存。 */
async function catalogKey(runtime: Runtime, file: string) {
  const { providerId, terminal, distro, cwd, agy, env } = runtime;
  const home = os.homedir();
  const dirs = {
    codex: env.CODEX_HOME || path.join(home, ".codex"),
    claude: env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"),
    grok: env.GROK_HOME || path.join(home, ".grok"),
    gemini: env.GEMINI_HOME || path.join(env.GEMINI_CLI_HOME || home, ".gemini"),
    antigravity: path.join(agy?.dir || path.join(home, ".gemini"), "antigravity-cli"),
  };
  const dir = dirs[providerId];
  const auth = providerId === "claude" ? ".credentials.json" : providerId === "gemini" ? "oauth_creds.json" : "auth.json";
  const config = providerId === "codex" || providerId === "grok" ? "config.toml" : "settings.json";
  const files = terminal === "wsl" ? [] : [file, path.join(dir, auth), path.join(dir, config), path.join(cwd, path.basename(dir), config)];
  if (providerId === "antigravity" && terminal !== "wsl" && !agy?.customKey)
    files.push(path.join(path.dirname(dir), "config", "config.json"));
  const stamps = await Promise.all(files.map(f => fs.stat(f).then(s => [s.size, s.mtimeMs], () => null)));
  const identity = Object.entries(env).filter(([key]) => (providerId === "antigravity" && key.toUpperCase() === "AGY_LLM_GATEWAY_URL")
    || /^(OPENAI|ANTHROPIC|GEMINI|GOOGLE_GEMINI|XAI|GROK)_(API_KEY|BASE_URL|AUTH_TOKEN)$/.test(key));
  return createHash("sha256").update(JSON.stringify([providerId, terminal, distro, cwd, agy, runtime.codexCatalog, file, dir, stamps, identity])).digest("hex");
}

/** 仅从宿主 PATH 定位内置命令，避免在项目目录执行同名文件。 */
async function locate(runtime: Runtime): Promise<string> {
  const name = names[runtime.providerId];
  if (process.platform !== "win32" || runtime.terminal === "wsl") return name;
  const dirs = String(runtime.env.Path || runtime.env.PATH || "").split(";").map(dir => dir.replace(/^"|"$/g, ""));
  for (const ext of [".exe", ".cmd"]) {
    for (const dir of dirs) {
      if (!path.isAbsolute(dir) || /[%!"\r\n]/.test(dir)) continue;
      const file = path.join(dir, name + ext);
      if (await fs.access(file).then(() => true, () => false)) return file;
    }
  }
  throw new Error("missing");
}

/** 只运行固定的查询参数。协议进程完成初始化后即退出，不创建对话、不提交输入。 */
function query(runtime: Runtime, file: string, args: string[], protocol = false): Promise<any> {
  const { providerId, distro } = runtime;
  let env = runtime.env;
  let cwd = runtime.cwd;
  const wsl = process.platform === "win32" && runtime.terminal === "wsl";
  const batch = !wsl && file.endsWith(".cmd");
  if (wsl) {
    const prefix = providerId === "antigravity" && runtime.agy?.customKey
      ? 'unset AGY_LLM_GATEWAY_URL; export GEMINI_API_KEY=catalog-only GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:1; ' : "";
    args = [...(distro ? ["-d", distro] : []), "--cd", cwd, "--exec", "bash", "-lc",
      prefix + "exec " + [file, ...args].map(quoteShArg).join(" ")];
    file = "wsl.exe";
    cwd = process.cwd();
  } else if (batch) {
    // 仅转义引擎的固定配置、空工具列表及已校验的会话清单，其他参数仍走白名单。
    args = args.map(arg => {
      if (providerId === "claude" && (arg === claudeSettings || arg === "")) return JSON.stringify(arg);
      if (providerId === "codex" && runtime.codexCatalog && arg === codexCatalogArg(runtime.codexCatalog)) return `"${arg}"`;
      if (providerId === "antigravity" && arg === runtime.agy?.dir) return '"%CODEXFLOW_AGY_DIR%"';
      if (providerId === "antigravity" && arg === agySettings) return JSON.stringify(arg);
      if (!/^[\w.-]+$/.test(arg)) throw new Error("unsupported");
      return arg;
    });
    args = ["/d", "/v:off", "/s", "/c", `""${file}" ${args.join(" ")}"`];
    // npm 启动脚本可能按名称查找 node，不能让项目目录里的同名程序优先执行。
    env = { ...env, NoDefaultCurrentDirectoryInExePath: "1" };
    file = path.join(process.env.SystemRoot!, "System32", "cmd.exe");
  }
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: batch });
    const lines = createInterface({ input: child.stdout });
    // Grok 首次初始化会串行探测网络，离线回退也可能超过十秒。
    const timeout = setTimeout(() => finish(undefined, "timeout"), providerId === "grok" ? 20000 : 9000);
    let done = false;
    let text = "";
    let size = 0;
    let login = false;
    const catalog: { data: unknown[]; disabledFeatures: string[] } = { data: [], disabledFeatures: [] };
    let waitingForFeatures = false;
    let catalogReady = false;
    /** 收敛超时、失败和正常结束，给协议进程留出清理时间。 */
    function finish(value?: unknown, error?: string) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.end();
      child.stdout.destroy();
      child.stderr.destroy();
      if (child.exitCode == null) {
        if (error) child.kill();
        else setTimeout(() => { if (child.exitCode == null) child.kill(); }, 3000).unref();
      }
      if (error) reject(new Error(error));
      else resolve(value);
    }
    /** 按行写入控制消息。 */
    function send(message: unknown) {
      child.stdin.write(JSON.stringify(message) + "\n");
    }
    child.on("error", () => finish(undefined, "unavailable"));
    child.stdin.on("error", () => finish(undefined, "unavailable"));
    child.stderr.on("data", chunk => { if (/please sign in|not logged in/i.test(String(chunk))) login = true; });
    child.stdout.on("data", chunk => { if ((size += chunk.length) > 8 * 1024 * 1024) finish(undefined, "large"); });
    child.on("close", code => {
      if (catalogReady) finish(catalog);
      else if (code === 0 && !protocol) finish(text.trim());
      else finish(undefined, login ? "login" : "unavailable");
    });
    lines.on("line", line => {
      if (done) return;
      if (!protocol) { text += line + "\n"; return; }
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (providerId === "codex" && msg?.id === 3) {
        waitingForFeatures = false;
        const features = msg.result?.data;
        if (Array.isArray(features)) catalog.disabledFeatures = features.filter(f => f?.enabled === false).map(f => f.name);
        if (catalogReady) finish(catalog);
        return;
      }
      if (msg?.error) return finish(undefined, "unavailable");
      if (providerId === "claude" && msg?.type === "control_response" && msg.response?.request_id === "models")
        return finish(msg.response.response);
      if (providerId === "grok" && msg?.id === 1) {
        const state = msg.result?._meta?.modelState ?? msg.result?.meta?.modelState;
        if (state?.availableModels?.length) return finish(state);
        send({ jsonrpc: "2.0", id: 2, method: "_x.ai/models/list", params: {} });
      } else if (providerId === "grok" && msg?.id === 2) return finish(msg.result?.result ?? msg.result);
      if (providerId !== "codex") return;
      if (msg?.id === 1) {
        send({ method: "initialized" });
        // model/list 也会列出已禁用的速度。复用同一后台进程，并行查询两个开关。
        waitingForFeatures = true;
        send({ id: 3, method: "experimentalFeature/list", params: { names: ["fast_mode", "ultrafast_mode"] } });
      } else if (msg?.id === 2 && Array.isArray(msg.result?.data)) {
        catalog.data.push(...msg.result.data);
        if (!msg.result.nextCursor || !msg.result.data.length) {
          if (!waitingForFeatures) return finish(catalog);
          // 老版本可能不回应可选查询，不能因此丢掉当前终端的清单。
          catalogReady = true;
          setTimeout(() => finish(catalog), 50).unref();
          return;
        }
      } else return;
      send({ id: 2, method: "model/list", params: { includeHidden: false, cursor: msg.result?.nextCursor } });
    });
    if (!protocol) child.stdin.end();
    else if (providerId === "claude") send({ type: "control_request", request_id: "models", request: { subtype: "initialize" } });
    else if (providerId === "grok") send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {}, clientInfo } });
    else send({ id: 1, method: "initialize", params: { clientInfo } });
  });
}

/** 自定义密钥模式与终端共用无网关目录，列出内置模型不需要真实密钥。 */
async function agyModels(runtime: Runtime, file: string) {
  const args = runtime.agy?.dir ? ["--gemini_dir", runtime.agy.dir] : [];
  if (runtime.agy?.customKey) args.push("--settings", agySettings);
  const output = await query(runtime, file, [...args, "models"]);
  return parseCatalog("antigravity", output);
}

/** Grok 的协议只返回本地别名，仅读取配置中的目标编号，不把密钥和网关带到界面。 */
async function grokModels(runtime: Runtime, file: string) {
  const catalog = parseCatalog("grok", await query(runtime, file, ["agent", "stdio"], true));
  try {
    const home = runtime.terminal === "wsl"
      ? (await execInWslAsync(runtime.distro, 'wslpath -w "${GROK_HOME:-$HOME/.grok}"', { timeoutMs: 2000 }))?.trim()
      : runtime.env.GROK_HOME || path.join(os.homedir(), ".grok");
    const overrides = parse(await readUsageAuthConfig(home, "config.toml")).model;
    if (overrides && typeof overrides === "object") {
      for (const model of catalog.models) {
        const entry = (overrides as Record<string, { name?: string; model?: string }>)[model.id];
        if (entry?.name && entry.name !== model.name) continue;
        if (typeof entry?.model === "string" && MODEL_ID.test(entry.model) && entry.model !== model.id)
          model.targetId = entry.model;
      }
    }
  } catch {
    // 配置不可读时仍可按协议返回的编号切换。
  }
  return catalog;
}

/** 优先使用引擎按账号筛选的目录，内置目录单独标注。 */
async function discover(runtime: Runtime, file: string): Promise<ModelCatalog> {
  const id = runtime.providerId;
  if (id === "antigravity") return agyModels(runtime, file);
  if (id === "gemini") return parseCatalog(id, JSON.parse(await query(runtime, file, ["models", "list", "--output-format", "json"])));
  if (id === "grok") return grokModels(runtime, file);
  if (id === "claude") return parseCatalog(id, await query(runtime, file, [
    "-p", "--settings", claudeSettings, "--input-format", "stream-json", "--output-format", "stream-json",
    "--verbose", "--no-session-persistence", "--strict-mcp-config", "--tools", "",
  ], true));
  // 会话固定了清单时，内置目录可能包含该终端无法切换的模型。
  const args = ["app-server", "--stdio"];
  if (runtime.codexCatalog) {
    const arg = codexCatalogArg(runtime.codexCatalog);
    if (!arg) throw new Error("unsupported");
    args.unshift("-c", arg);
  }
  try {
    return parseCatalog(id, await query(runtime, file, args, true));
  } catch (error) {
    if (runtime.codexCatalog) throw error;
    return parseCatalog(id, JSON.parse(await query(runtime, file, ["debug", "models", "--bundled"])), true);
  }
}

/** 同一环境合并并发请求。短时缓存只驻留内存，避免把私有网关模型写到磁盘。 */
export async function listModels(runtime: Runtime): Promise<ModelListResult> {
  if (runtime.providerId === "antigravity" && runtime.agy?.dir) {
    const env = { ...runtime.env };
    for (const key of Object.keys(env))
      if (key.toUpperCase() === "CODEXFLOW_AGY_DIR" || (runtime.agy.customKey && /^(AGY_LLM_GATEWAY_URL|GEMINI_API_KEY|GOOGLE_GEMINI_BASE_URL)$/i.test(key))) delete env[key];
    env.CODEXFLOW_AGY_DIR = runtime.agy.dir;
    if (runtime.agy.customKey) {
      env.GEMINI_API_KEY = "catalog-only";
      env.GOOGLE_GEMINI_BASE_URL = "http://127.0.0.1:1";
    }
    runtime = { ...runtime, env };
  }
  const file = await locate(runtime).catch(() => "");
  if (!file) return { ok: false, error: "unavailable" };
  const key = await catalogKey(runtime, file);
  const entry: Entry = cache.get(key) ?? { expires: 0 };
  if (entry.pending) return entry.pending;
  if (!runtime.refresh && entry.expires > Date.now() && entry.catalog) return { ok: true, catalog: entry.catalog };
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  cache.set(key, entry);
  entry.pending = (async (): Promise<ModelListResult> => {
    try {
      const [catalog, version] = await Promise.all([discover(runtime, file), query(runtime, file, ["--version"]).catch(() => "")]);
      catalog.version = String(version).match(/\b\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0];
      entry.catalog = catalog;
      entry.expires = Date.now() + 300_000;
      return { ok: true, catalog };
    } catch (e) {
      if (e instanceof Error && e.message === "login") return { ok: false, error: "login" };
      if (entry.catalog) return { ok: true, catalog: { ...entry.catalog, stale: true } };
      return { ok: false, error: e instanceof Error && e.message === "unsupported" ? "unsupported" : "unavailable" };
    } finally {
      entry.pending = undefined;
    }
  })();
  return entry.pending;
}
