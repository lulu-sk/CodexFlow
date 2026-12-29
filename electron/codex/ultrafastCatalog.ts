// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fsp, readFileSync, statSync, watch, watchFile, unwatchFile, type Stats, type StatsListener } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawn, type ExecFileOptions } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";
import { app } from "electron";
import { resolveWindowsShell, type TerminalMode } from "../shells";
import { wslToUNC } from "../wsl";
import { codexCatalogArg, quoteShArg } from "./config";

const ULTRAFAST_MODEL_SLUGS: ReadonlySet<string> = new Set(["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.3-astra"]);
const ULTRAFAST_TIER = { id: "ultrafast", name: "Ultrafast", description: "The fastest available responses for latency-sensitive work." };
const EXEC_TIMEOUT_MS = 3_000;
// 批量创建最多八个工作区，另给发起会话和目标主项目留位。
const CACHE_LIMIT = 10;
const RETRY_MS = 10_000;
const REMOTE_CATALOG_REFRESH_MS = 5 * 60_000;
const SAVE_RETRY_MS = 50;
const CATALOG_PREPARE_RETRIES = 2;
const CATALOG_INPUTS_CHANGED = Symbol("清单核对期间输入变化");
const SYNC_CONFIG_LIMIT = 256 * 1024;
const execFileAsync = promisify(execFile);
const CODEX_LAUNCH = /^([ \t]*(?:(?:RUST_LOG=codex_tui=trace|\$env:RUST_LOG='codex_tui=trace';|set "RUST_LOG=codex_tui=trace" &&)[ \t]+)?(?:&[ \t]+)?)("[^"\r\n]+"|'[^'\r\n]+'|[^\s"';&|()]+)([ \t].*)?$/i;
const CODEX_ARGS = /^(?:[ \t]+(?:--(?:yolo|full-auto|dangerously-bypass-approvals-and-sandbox)|(?:-m|--model)[ \t]+[\w.-]+|-c[ \t]+(?:model_reasoning_effort=[a-z]+|service_tier=[a-z][a-z0-9_-]{0,31})))*(?:[ \t]+resume[ \t]+[\da-f-]{36})?[ \t]*$/i;

type Runtime = { terminal: TerminalMode; distro?: string; cwd?: string; env?: NodeJS.ProcessEnv; startupCmd: string };
type Cli = {
  file: string; args: (args: string[]) => string[]; projectDir?: string; options: ExecFileOptions;
  locate: () => Promise<string>;
};
type Catalog = { models: { slug?: string; service_tiers?: { id?: string }[]; default_service_tier?: string }[] };
type ModelProvider = { name?: string; base_url?: unknown; model_catalog_url?: unknown; requires_openai_auth?: unknown; env_key?: unknown;
  experimental_bearer_token?: unknown; auth?: unknown; gateway_oauth?: unknown; aws?: unknown };
type EffectiveConfig = { model_provider?: string; model_providers?: Record<string, ModelProvider>; profile?: unknown;
  model_catalog_json?: unknown; model_catalog_url?: unknown; features?: { ultrafast_mode?: boolean } };
type ConfigLayerSource = { type?: string; file?: string; dotCodexFolder?: string };
type EffectiveConfigResponse = { config?: EffectiveConfig; layers?: { name?: ConfigLayerSource; version?: string }[]; cliVersion?: string };

/** 只补实际清单中已知模型缺的档位；仅支持内置清单时核对其来源。 */
export function buildUltrafastCatalog(effectiveJson: string, bundledJson?: string): string | null {
  let effective: Catalog;
  try {
    effective = JSON.parse(effectiveJson);
    if (!Array.isArray(effective?.models)
      || (bundledJson !== undefined && !isDeepStrictEqual(effective, JSON.parse(bundledJson)))) return null;
  } catch {
    return null;
  }
  let patched = false;
  for (const model of effective.models) {
    if (!ULTRAFAST_MODEL_SLUGS.has(model?.slug ?? "")) continue;
    if (model.default_service_tier === ULTRAFAST_TIER.id) continue;
    const tiers = Array.isArray(model.service_tiers) ? model.service_tiers : [];
    if (tiers.some((tier) => tier?.id === ULTRAFAST_TIER.id)) continue;
    model.service_tiers = [...tiers, ULTRAFAST_TIER];
    patched = true;
  }
  return patched ? JSON.stringify(effective) : null;
}

/** 取直接启动的 Codex 可执行文件。无法确认参数和运行环境时，保留原命令。 */
function matchCodexLaunch(command: string) {
  // shortcut: 只改写能确认执行文件和配置来源的直接命令。需要支持其它包装器时，应先让调用方提供结构化参数。
  const match = CODEX_LAUNCH.exec(command);
  if (!match || /[\r\n]/.test(command)) return null;
  const [, prefix, token, suffix = ""] = match;
  // PowerShell 的历史恢复命令会给每个参数加单引号。只在检查参数时去掉引号。
  const args = suffix.replace(/([ \t])'([\w.-]+)'(?=[ \t]|$)/g, "$1$2");
  if (!CODEX_ARGS.test(args)) return null;
  const executable = token.replace(/^["']|["']$/g, "");
  if (/['"$%\x60!&|<>;()\r\n]/.test(executable)) return null;
  if (!/^(?:(?:[a-z]:[\\/]|\/)[^\r\n]*[\\/])?codex(?:\.exe)?$/i.test(executable)) return null;
  return { prefix, token, executable, suffix, model: /[ \t](?:-m|--model)[ \t]+([\w.-]+)/.exec(args)?.[1] };
}

/** 仅在实际命令位置插入会话参数，保留原有参数和空格。 */
export function injectCodexCatalogArg(command: string, catalogPath: string, modelIds?: string[]): string {
  const launch = matchCodexLaunch(command);
  const arg = codexCatalogArg(catalogPath);
  if (!launch || !arg) return command;
  // 新会话可能指定了服务商刚上线的模型，不能用旧副本挡住它。
  if (launch.model && modelIds && !modelIds.includes(launch.model)) return command;
  return `${launch.prefix}${launch.token} -c "${arg}"${launch.suffix}`;
}

/** 从初始化响应提取版本，预览版也按主、次版本划分。 */
export function readUltrafastCliVersion(userAgent: unknown): string | undefined {
  return typeof userAgent === "string" ? /^[^\s]+\/(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)\s/.exec(userAgent)?.[1] : undefined;
}

/** 确认第三方 API Key 服务是否适用，以及清单是否可能由服务端更新。 */
export function getUltrafastCatalogSource(config: EffectiveConfig | undefined, version: string | undefined): "bundled" | "remote" | undefined {
  const parts = /^(\d+)\.(\d+)\.\d+(?:[-+][\w.+-]+)?$/.exec(version ?? "");
  if (!parts) return;
  const id = config?.model_provider;
  if (!id || id === "openai" || config.profile || config.model_catalog_json
    || config.features?.ultrafast_mode === false) return;
  const provider = config.model_providers?.[id];
  if (!provider || provider.requires_openai_auth !== false || provider.auth || provider.gateway_oauth || provider.aws) return;
  if (provider.name === "OpenAI" && !provider.base_url) return;
  if (![provider.env_key, provider.experimental_bearer_token].some((value) => typeof value === "string" && value.trim())) return;
  let remote = Boolean(provider.model_catalog_url || config.model_catalog_url);
  for (const address of [provider.base_url, provider.model_catalog_url, config.model_catalog_url]) {
    if (address == null) continue;
    if (typeof address !== "string") return;
    try {
      const url = new URL(address);
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      if (url.username || url.password || url.href.includes("#") || !["http:", "https:"].includes(url.protocol)) return;
      if (/(?:^|\.)(?:openai\.com|chatgpt\.com)$/.test(host)) return;
      // 自动发现第三方 HTTPS 清单从 Codex CLI 0.174.0-alpha.6 开始。
      const beforeGatewayDiscovery = /^0\.174\.0-alpha\.[0-5](?:[.+-]|$)/.test(version ?? "");
      const discoversGatewayCatalog = Number(parts[1]) > 0 || (Number(parts[2]) >= 174 && !beforeGatewayDiscovery);
      remote ||= discoversGatewayCatalog && url.protocol === "https:" && !url.href.includes("?");
    } catch {
      return;
    }
  }
  return remote ? "remote" : "bundled";
}

/** 定位与终端相同的 Codex，并使用实际工作目录读取项目配置。 */
async function resolveCli(runtime: Runtime, executable: string): Promise<Cli | null> {
  const options: ExecFileOptions = { env: runtime.env, windowsHide: true };
  if (process.platform === "win32" && runtime.terminal === "wsl") {
    const prefix = [...(runtime.distro ? ["-d", runtime.distro] : []), ...(runtime.cwd ? ["--cd", runtime.cwd] : [])];
    /** 使用登录 shell，和终端的启动环境一致。 */
    const shellArgs = (script: string) => [...prefix, "--exec", "bash", "-lc", script];
    return {
      file: "wsl.exe", projectDir: runtime.cwd?.startsWith("/") ? runtime.cwd : undefined, options,
      args: (args) => shellArgs(`exec ${[executable, ...args].map(quoteShArg).join(" ")}`),
      locate: () => readCliOutput("wsl.exe", shellArgs(
        `[ "$(type -t -- ${quoteShArg(executable)})" = file ] && type -P -- ${quoteShArg(executable)}`), options),
    };
  }
  options.cwd = runtime.cwd;
  const projectDir = runtime.cwd || process.cwd();
  if (process.platform !== "win32") {
    return {
      file: executable, args: (args) => args, projectDir, options,
      locate: () => path.isAbsolute(executable)
        ? Promise.resolve(executable)
        : readCliOutput("/bin/sh", ["-c", 'command -v "$1"', "sh", executable], options),
    };
  }
  if (/[\\/]/.test(executable) && !path.win32.isAbsolute(executable)) return null;
  const shell = await resolveWindowsShell(runtime.terminal === "wsl" ? "windows" : runtime.terminal);
  if (shell.kind === "cmd") {
    options.windowsVerbatimArguments = true;
    return {
      file: shell.command, projectDir, options,
      args: (args) => ["/d", "/v:off", "/s", "/c", `""${executable}" ${args.join(" ")}"`],
      locate: () => path.isAbsolute(executable)
        ? Promise.resolve(executable)
        : readCliOutput("where.exe", [executable], { ...options, windowsVerbatimArguments: false }),
    };
  }
  /** 保持探测和路径定位使用同一个 PowerShell 环境。 */
  const shellArgs = (script: string) => ["-NoLogo", "-NonInteractive", "-EncodedCommand",
    Buffer.from(`[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${script}`, "utf16le").toString("base64")];
  const locate = `(Get-Command -Name '${executable}' -ErrorAction Stop).Path`;
  return {
    file: shell.command, projectDir, options,
    // 让 Codex 直接继承探测进程的输入输出管道，同时保留 PowerShell 配置加载的环境变量。
    args: (args) => shellArgs(`$codex = ${locate}; $child = Start-Process -FilePath $codex -ArgumentList '${args.join(" ")}' -NoNewWindow -Wait -PassThru; exit $child.ExitCode`),
    locate: () => readCliOutput(shell.command, shellArgs(locate), options),
  };
}

/** 用 Codex 自己解析配置，包括项目层和管理员下发的配置。 */
async function readEffectiveConfig(cli: Cli): Promise<EffectiveConfigResponse | undefined> {
  return await new Promise((resolve) => {
    const child = spawn(cli.file, cli.args(["app-server", "--stdio"]), {
      cwd: cli.options.cwd, env: cli.options.env, windowsHide: true, windowsVerbatimArguments: cli.options.windowsVerbatimArguments,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const lines = createInterface({ input: child.stdout });
    const timeout = setTimeout(() => finish(), EXEC_TIMEOUT_MS);
    let done = false;
    let cliVersion: string | undefined;
    /** 只保留本次 RPC 的结果，收到后结束短命探测进程。 */
    function finish(config?: EffectiveConfigResponse) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      lines.close();
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill();
      resolve(config);
    }
    child.once("error", () => finish());
    child.once("exit", () => finish());
    child.stdin.once("error", () => finish());
    lines.on("line", (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.id === 1) {
          if (msg.error) return finish();
          cliVersion = readUltrafastCliVersion(msg.result?.userAgent ?? msg.result?.user_agent);
          if (!cliVersion) return finish();
          const readConfig = { id: 2, method: "config/read", params: { includeLayers: true, cwd: cli.projectDir } };
          child.stdin.write('{"method":"initialized"}\n' + JSON.stringify(readConfig) + "\n");
        } else if (msg.id === 2) {
          if (msg.result) finish({ ...msg.result, cliVersion });
          else finish();
        }
      } catch {}
    });
    child.stdin.write('{"id":1,"method":"initialize","params":{"clientInfo":{"name":"CodexFlow","version":"0.0.0"}}}\n');
  });
}

/** 以同一份运行环境执行有超时的只读 CLI 探测。 */
async function readCliOutput(file: string, args: string[], options: ExecFileOptions): Promise<string> {
  const { stdout } = await execFileAsync(file, args, {
    ...options, encoding: "utf8", timeout: EXEC_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

/** 直接执行脚本，避免 WSL 的外层 shell 提前展开文件路径或变量。 */
async function readWslOutput(distro: string | undefined, script: string): Promise<string> {
  const args = [...(distro ? ["-d", distro] : []), "--exec", "sh", "-c", script];
  return (await readCliOutput("wsl.exe", args, { windowsHide: true })).trim();
}

/** 导出实际清单或随相同版本的 CLI 发布的内置清单。 */
function readModels(cli: Cli, bundled: boolean): Promise<string> {
  return readCliOutput(cli.file, cli.args(["debug", "models", ...(bundled ? ["--bundled"] : [])]), cli.options);
}

/** 项目、运行环境和 CLI 一致时才复用结果。 */
function runtimeKey(runtime: Runtime, shared = false): string | null {
  const launch = matchCodexLaunch(runtime.startupCmd);
  if (!launch) return null;
  const wsl = process.platform === "win32" && runtime.terminal === "wsl";
  const cwd = !shared && runtime.cwd ? (wsl ? path.posix : path).normalize(runtime.cwd.trim()) : "";
  const env = runtime.env;
  // 会话变量及其 WSL 转发标记不参与缓存匹配，终端仍保留原值。
  const entries = env && Object.keys(env).sort().flatMap(name => {
    if (isSessionEnv(name)) return [];
    if (!wsl || name !== "WSLENV") return [[name, env[name]]];
    const forwarded = env[name]?.split(":").filter(item => item && !isSessionEnv(item.split("/")[0])).join(":");
    return forwarded ? [[name, forwarded]] : [];
  });
  return createHash("sha256").update(JSON.stringify([runtime.terminal, wsl ? runtime.distro || "" : "", cwd, launch.executable, entries])).digest("hex");
}

/** 通知、协作、草稿编辑器和颜色变量随终端变化，不影响可用模型。 */
function isSessionEnv(name: string): boolean {
  return /^(?:CODEXFLOW_|CF_LINK$|CFCTL$|CF_DRAFT_|EDITOR$|VISUAL$|TERM$|COLORTERM$|FORCE_COLOR$|NO_COLOR$|CLICOLOR(?:_FORCE)?$)/i.test(name);
}

/** 收集 Codex 返回的配置来源以及管理员配置。 */
function getConfigInputs(pathApi: typeof path.posix, layers: EffectiveConfigResponse["layers"]): string[] {
  const files: string[] = [];
  for (const { name } of layers ?? []) {
    if (name?.file) files.push(name.file);
    if (name?.dotCodexFolder) files.push(pathApi.join(name.dotCodexFolder, "config.toml"));
    if (name?.type === "user" && name.file) files.push(pathApi.join(pathApi.dirname(name.file), "auth.json"));
    if (name?.type === "system" && name.file) {
      const dir = pathApi.dirname(name.file);
      files.push(pathApi.join(dir, "requirements.toml"), pathApi.join(dir, "managed_config.toml"));
    }
  }
  if (!files.every(file => pathApi.isAbsolute(file))) throw new Error("无法确认 Codex 配置路径");
  return files;
}

/** 只有配置来源可监听时才使用后台缓存。 */
function canTrackConfigLayers(layers: EffectiveConfigResponse["layers"]): boolean {
  return !!layers?.some(({ name }) => name?.type === "user" && name.file)
    && !layers.some(({ name }) => name?.type === "mdm" || name?.type === "enterpriseManaged");
}


/** 写完临时文件再替换正式文件，避免中断或并发启动时读到半份清单。 */
async function writeCatalog(content: string): Promise<string> {
  const file = catalogFile(`${createHash("sha256").update(content).digest("hex").slice(0, 16)}.json`);
  if (await fsp.readFile(file, "utf8").catch(() => null) !== content) {
    await writeCacheFile(file, content);
  }
  return file;
}

/** 清单和核对记录都写入应用数据目录。 */
function catalogFile(name: string): string {
  return path.join(app.getPath("userData"), "codex-ultrafast-catalog", name);
}

/** 原子替换后台缓存，避免终端读到未写完的数据。 */
async function writeCacheFile(file: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temp, content, { flag: "wx" });
    await fsp.rename(temp, file);
  } finally {
    await fsp.rm(temp, { force: true }).catch(() => {});
  }
}

type CatalogScope = { wsl: boolean; distro?: string; pathApi: typeof path.posix; projectFiles: string[] };
type CatalogInputs = Record<string, string | null>;
type CatalogRecord = {
  executable: string; cwd: string; launchFile: string; filename: string; inputs: CatalogInputs;
  shared: boolean; refreshAfter?: number; fromServer: boolean; modelIds: string[];
};
type CatalogConfig = ReturnType<typeof catalogConfig>;
type CatalogInput = { file: string; stamp: string | null; config?: CatalogConfig };
type CatalogInputCheck = "same" | "changed" | "unavailable";
type CatalogCacheEntry = {
  record?: CatalogRecord; local?: CatalogInput[]; remote?: CatalogInput[];
  refreshOnFocus?: () => void;
  recordKey?: string; nextAttemptAt: number; dispose?: () => void; done?: Promise<boolean>; refresh?: Promise<boolean>;
};
const catalogCache = new Map<string, CatalogCacheEntry>();
const catalogRefreshes = new Map<string, Promise<CatalogRecord | null | undefined>>();
let cacheGeneration = 0;

/** 回到窗口时只刷新已确认的第三方动态清单，不轮询未安装或官方环境。 */
export function refreshDueUltrafastCatalogs(): void {
  for (const entry of catalogCache.values()) {
    if (Date.now() >= entry.nextAttemptAt) entry.refreshOnFocus?.();
  }
}

/** 收集实际项目及其上级配置，包括链接指向的真实目录。 */
async function getCatalogScope(runtime: Runtime): Promise<CatalogScope> {
  const wsl = process.platform === "win32" && runtime.terminal === "wsl";
  const distro = wsl ? runtime.distro || await readWslOutput(undefined, 'printf "%s" "$WSL_DISTRO_NAME"') : undefined;
  if (wsl && !distro) throw new Error("无法确认 WSL 发行版");
  const pathApi = wsl ? path.posix : path;
  const cwd = pathApi.normalize(runtime.cwd || process.cwd());
  const realCwd = wsl ? await readWslOutput(distro, `realpath -e -- ${quoteShArg(cwd)}`) : await fsp.realpath(cwd);
  if (!realCwd || !pathApi.isAbsolute(realCwd)) throw new Error("无法确认项目目录");
  const files = new Set<string>();
  for (const root of new Set([cwd, realCwd])) {
    for (let dir = root; ; dir = pathApi.dirname(dir)) {
      files.add(pathApi.join(dir, ".codex", "config.toml"));
      if (dir === pathApi.dirname(dir)) break;
    }
  }
  // cmd 会从工作目录查找命令。新增本地同名程序时，已核对的 PATH 结果随之失效。
  if (!wsl && process.platform === "win32" && runtime.terminal === "cmd" && !path.isAbsolute(matchCodexLaunch(runtime.startupCmd)!.executable)) {
    const extensions = (runtime.env?.PATHEXT || process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";");
    for (const extension of ["", ...extensions.filter(ext => /^\.[a-z0-9]+$/i.test(ext))]) {
      files.add(path.join(cwd, `codex${extension}`));
    }
  }
  return { wsl, distro, pathApi, projectFiles: [...files] };
}

/** 记录文件状态和链接目标，兼容不存在的可选配置。 */
async function fingerprint(file: string): Promise<string | null> {
  try {
    const real = await fsp.realpath(file);
    const stat = await fsp.stat(real);
    return JSON.stringify([real, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** 并行读取文件状态，核对过程留在后台。 */
async function snapshot(scope: CatalogScope, files: string[]): Promise<CatalogInputs> {
  const unique = [...new Set(files)];
  if (!scope.wsl) return Object.fromEntries(await Promise.all(unique.map(async file => [file, await fingerprint(file)])));
  // Windows 的 WSL 共享路径无法可靠读取 Windows 挂载盘，使用实际发行版一次核对全部输入。
  const script = [
    `set -- ${unique.map(quoteShArg).join(" ")}`,
    "export LC_ALL=C",
    "for f do",
    "  if stamp=$(stat -Lc '%d:%i:%s:%y:%z' -- \"$f\" 2>&1); then",
    "    resolved=$(realpath -e -- \"$f\") || exit 1",
    "    printf '%s:%s\\n' \"$stamp\" \"$resolved\"",
    "  else",
    "    case \"$stamp\" in *'No such file or directory') printf '%s\\n' - ;; *) exit 1 ;; esac",
    "  fi",
    "done",
  ].join("\n");
  const lines = (await readWslOutput(scope.distro, script)).split("\n");
  if (lines.length !== unique.length) throw new Error("无法核对 WSL 清单文件");
  return Object.fromEntries(unique.map((file, index) => [file, lines[index] === "-" ? null : lines[index]]));
}

/** 从 TOML 中只取会改变模型清单来源、项目配置权限和档位可用性的配置。 */
function catalogConfig(text: string) {
  const { parse } = require("smol-toml") as typeof import("smol-toml");
  const config = parse(text.replace(/^\uFEFF/, ""), { integersAsBigInt: "asNeeded" });
  const features = config.features as Record<string, unknown> | undefined;
  return [
    config.model_provider, config.model_providers, config.model_catalog_json, config.model_catalog_url,
    config.openai_base_url, config.profile, config.profiles, config.projects, config.cli_auth_credentials_store,
    features?.ultrafast_mode, features?.api_key_model_discovery,
  ];
}

/** 用文件身份和元数据跳过普通启动时的文件读入与解析。 */
function catalogInputStamp(stat: Stats | undefined): string | null {
  return stat ? JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]) : null;
}

/** 区分可选文件不存在和保存期间无法读取的情况。 */
async function statCatalogInput(file: string): Promise<string | null> {
  const stat = await fsp.stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  return catalogInputStamp(stat);
}

/** 相同指纹直接复用，配置短暂消失时先等一次原子保存。 */
function classifyCatalogInput(input: CatalogInput, stamp: string | null, afterRetry: boolean): CatalogInputCheck | undefined {
  if (stamp === input.stamp) return "same";
  if (!input.config) return "changed";
  if (stamp === null && !afterRetry) return "unavailable";
}

/** 仅在文件状态稳定且清单相关配置一致时更新指纹。 */
function acceptCatalogConfig(input: CatalogInput, stamp: string | null, verified: string | null, text: string): CatalogInputCheck {
  if (stamp !== verified) return "unavailable";
  if (!isDeepStrictEqual(input.config, catalogConfig(text))) return "changed";
  input.stamp = stamp;
  return "same";
}

/** 记录已核对文件的本地状态，项目可选配置从空配置开始比较。 */
async function captureCatalogInput(file: string, configFile: boolean): Promise<CatalogInput> {
  const stamp = await statCatalogInput(file);
  const config = configFile ? catalogConfig(stamp === null ? "" : await fsp.readFile(file, "utf8")) : undefined;
  if (configFile && stamp !== await statCatalogInput(file)) throw CATALOG_INPUTS_CHANGED;
  return { file, stamp, config };
}

/** 发出命令前只核对本机文件，发生变化时才读取配置。 */
function checkLocalCatalogInputs(inputs: CatalogInput[]): CatalogInputCheck {
  try {
    for (const input of inputs) {
      const stat = statSync(input.file, { throwIfNoEntry: false });
      const stamp = catalogInputStamp(stat);
      const state = classifyCatalogInput(input, stamp, false);
      if (state === "same") continue;
      if (state) return state;
      if (!stat || stat.size > SYNC_CONFIG_LIMIT) return "unavailable";
      const text = readFileSync(input.file, "utf8");
      const verified = catalogInputStamp(statSync(input.file, { throwIfNoEntry: false }));
      const result = acceptCatalogConfig(input, stamp, verified, text);
      if (result !== "same") return result;
    }
    return "same";
  } catch {
    return "unavailable";
  }
}

/** 在后台复用同一份语义核对，网络共享目录也不阻塞主线程。 */
async function checkCatalogInputs(inputs: CatalogInput[], afterRetry = false): Promise<CatalogInputCheck> {
  const states = await Promise.all(inputs.map(async input => {
    try {
      const stamp = await statCatalogInput(input.file);
      const state = classifyCatalogInput(input, stamp, afterRetry);
      if (state) return state;
      const text = stamp === null ? "" : await fsp.readFile(input.file, "utf8");
      return acceptCatalogConfig(input, stamp, await statCatalogInput(input.file), text);
    } catch {
      return "unavailable";
    }
  }));
  if (states.includes("changed")) return "changed";
  return states.includes("unavailable") ? "unavailable" : "same";
}

/** 验证缓存没有更换程序、修改配置或丢失清单。 */
async function validateRecord(record: CatalogRecord, runtime: Runtime, scope: CatalogScope): Promise<CatalogInputs | undefined> {
  if (!record || typeof record.shared !== "boolean" || typeof record.cwd !== "string" || typeof record.fromServer !== "boolean"
    || !Array.isArray(record.modelIds) || !record.modelIds.every(id => typeof id === "string")
    || (record.refreshAfter !== undefined && !Number.isFinite(record.refreshAfter))
    || !/^[a-f0-9]{16}\.json$/.test(record.filename) || !scope.pathApi.isAbsolute(record.executable)
    || typeof record.launchFile !== "string" || !record.inputs?.[record.executable] || !record.inputs[record.launchFile]
    || (!record.shared && record.cwd !== (runtime.cwd ?? ""))) return;
  const files = Object.keys(record.inputs);
  if (!files.every(file => scope.pathApi.isAbsolute(file))) return;
  const [checked, executable] = await Promise.all([
    snapshot(scope, [...files, ...scope.projectFiles]),
    locateCachedExecutable(runtime, scope),
  ]);
  if (scope.pathApi.normalize(executable) !== scope.pathApi.normalize(record.executable)) return;
  if (files.some(file => checked[file] !== record.inputs[file])) return;
  if (record.shared && scope.projectFiles.some(file => checked[file] !== null && checked[file] !== record.inputs[file])) return;
  if (!record.shared && scope.projectFiles.some(file => !Object.prototype.hasOwnProperty.call(record.inputs, file))) return;
  const launchFile = catalogFile(record.filename);
  if (scope.wsl) {
    if (!record.launchFile.startsWith("/") || path.posix.basename(record.launchFile) !== record.filename) return;
  } else if (record.launchFile !== launchFile) return;
  return checked;
}

/** 轻量确认命令解析结果，防止 PATH 上出现新的同名程序。 */
async function locateCachedExecutable(runtime: Runtime, scope: CatalogScope): Promise<string> {
  const launch = matchCodexLaunch(runtime.startupCmd)!;
  if (scope.pathApi.isAbsolute(launch.executable)) return launch.executable;
  if (!scope.wsl && process.platform === "win32") {
    const output = await readCliOutput("where.exe", [launch.executable], {
      cwd: runtime.cwd, env: runtime.env, windowsHide: true,
    });
    return output.trim().split(/\r?\n/)[0];
  }
  const cli = await resolveCli(runtime, launch.executable);
  return (await cli?.locate())?.trim().split(/\r?\n/)[0] ?? "";
}

/** 探测当前环境。null 表示已确认新版服务端清单无需补档，undefined 表示本次未能确认。 */
async function probeCatalog(runtime: Runtime, scope: CatalogScope, previous?: CatalogRecord): Promise<CatalogRecord | null | undefined> {
  const cli = await resolveCli(runtime, matchCodexLaunch(runtime.startupCmd)!.executable);
  if (!cli) return;
  const nativeExecutable = (await cli.locate()).trim().split(/\r?\n/)[0];
  const pathApi = scope.pathApi;
  if (!pathApi.isAbsolute(nativeExecutable)) return;
  const executable = nativeExecutable;
  // shortcut: 只跟踪独立程序。需要支持包装器时，先定位它实际启动的二进制文件。
  if (scope.wsl) {
    const header = await readWslOutput(scope.distro, `od -An -tx1 -N4 -- ${quoteShArg(executable)}`);
    if (header.replace(/\s/g, "") !== "7f454c46") return;
  } else if (process.platform === "win32" && path.extname(executable).toLowerCase() !== ".exe") return;
  const program = (await snapshot(scope, [executable]))[executable];
  if (!program) return;
  const first = await readEffectiveConfig(cli);
  const source = getUltrafastCatalogSource(first?.config, first?.cliVersion);
  if (!source || !canTrackConfigLayers(first?.layers)) return;
  const configFiles = getConfigInputs(pathApi, first?.layers);
  const inputs = await snapshot(scope, [executable, ...configFiles, ...scope.projectFiles]);
  if (inputs[executable] !== program) return;
  const shared = !first?.layers?.some(({ name }) => name?.type === "project")
    && scope.projectFiles.every(file => inputs[file] === null || configFiles.includes(file));
  const [effective, bundled] = await Promise.all([readModels(cli, false), readModels(cli, true)]);
  const parsed = JSON.parse(effective) as Catalog;
  // 显式清单接口出错时，CLI 也可能成功返回空清单。
  if (!Array.isArray(parsed?.models) || !parsed.models.length) return;
  const fromServer = source === "remote" && !isDeepStrictEqual(parsed, JSON.parse(bundled));
  // CLI 拉取失败时也可能正常输出内置清单，不能用它覆盖已确认的服务端清单。
  if (previous?.fromServer && !fromServer) return;
  const content = buildUltrafastCatalog(effective, source === "bundled" ? bundled : undefined);
  if (!content && !fromServer) return;
  const verified = await readEffectiveConfig(cli);
  /** 只比较来源和版本标记，配置内容可能含有凭据。 */
  const versions = (config: EffectiveConfigResponse | undefined) => [
    config?.cliVersion, config?.layers?.map(({ name, version }) => ({ name, version })),
  ];
  if (getUltrafastCatalogSource(verified?.config, verified?.cliVersion) !== source
    || !isDeepStrictEqual(versions(first), versions(verified))) throw CATALOG_INPUTS_CHANGED;
  if (!content) {
    if (!isDeepStrictEqual(inputs, await snapshot(scope, Object.keys(inputs)))) throw CATALOG_INPUTS_CHANGED;
    return null;
  }
  const file = await writeCatalog(content);
  const launchFile = scope.wsl ? await readWslOutput(scope.distro,
    `p=$(wslpath -a ${quoteShArg(file)}) && test -r "$p" && printf '%s\\n' "$p"`) : file;
  if (!launchFile) return;
  const catalogStamp = (await snapshot(scope, [launchFile]))[launchFile];
  if (!catalogStamp) return;
  if (shared) for (const projectFile of scope.projectFiles) {
    if (!configFiles.includes(projectFile)) delete inputs[projectFile];
  }
  inputs[launchFile] = catalogStamp;
  const refreshAfter = source === "remote" ? Date.now() + REMOTE_CATALOG_REFRESH_MS : undefined;
  const modelIds = parsed.models.flatMap(model => typeof model?.slug === "string" ? [model.slug] : []);
  return { executable, cwd: runtime.cwd ?? "", launchFile, filename: path.basename(file), inputs, shared, refreshAfter, fromServer, modelIds };
}

/** 丢弃指定的缓存与监听，避免旧探测清理掉同一项目的新结果。 */
function forgetCatalog(key: string, entry: CatalogCacheEntry): void {
  if (catalogCache.get(key) !== entry) return;
  catalogCache.delete(key);
  entry.dispose?.();
}

/** 文件通知与终端共用一次后台核对，短暂的保存冲突不清除上次结果。 */
function refreshCatalogInputs(runtime: Runtime, key: string, entry: CatalogCacheEntry): Promise<boolean> {
  if (entry.refresh) return entry.refresh;
  const record = entry.record;
  const inputs = [...(entry.local ?? []), ...(entry.remote ?? [])];
  entry.refresh = (async () => {
    let state = await checkCatalogInputs(inputs);
    if (state === "unavailable" && catalogCache.get(key) === entry) {
      await delay(SAVE_RETRY_MS);
      state = await checkCatalogInputs(inputs, true);
    }
    if (catalogCache.get(key) !== entry || entry.record !== record) return false;
    if (state !== "changed") return state === "same";
    forgetCatalog(key, entry);
    return await warmCodexUltrafastCatalog(runtime);
  })().finally(() => { entry.refresh = undefined; });
  return entry.refresh;
}

/** 本地用目录事件跟踪替换。无法可靠提供事件的共享目录改用文件状态监听。 */
function watchCatalogInputs(files: string[], executable: string, invalidate: () => void): () => void {
  const stops: (() => void)[] = [];
  /** 共享路径用文件元数据判断写入、删除和原子替换。 */
  const listener: StatsListener = (current, previous) => {
    if (current.mtimeMs !== previous.mtimeMs || current.ctimeMs !== previous.ctimeMs || current.ino !== previous.ino
      || current.dev !== previous.dev || current.size !== previous.size) invalidate();
  };
  for (const file of files) {
    let watched = false;
    if (file !== executable && !file.startsWith("\\\\")) {
      // 目录还不存在时监听上一级，覆盖首次创建项目配置的情况。
      for (let dir = path.dirname(file); dir !== file; dir = path.dirname(dir)) {
        const target = path.relative(dir, file).split(path.sep)[0];
        try {
          const watcher = watch(dir, { persistent: false }, (event, filename) => {
            const name = process.platform === "win32" ? filename?.toLowerCase() : filename;
            const expected = process.platform === "win32" ? target.toLowerCase() : target;
            const watchedDir = process.platform === "win32" ? path.basename(dir).toLowerCase() : path.basename(dir);
            if (!name || name === expected || (event === "rename" && name === watchedDir)) invalidate();
          });
          watcher.once("error", invalidate);
          stops.push(() => watcher.close());
          watched = true;
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dir === path.dirname(dir)) break;
        }
      }
    }
    if (watched) continue;
    watchFile(file, { interval: 1_000, persistent: false }, listener);
    stops.push(() => unwatchFile(file, listener));
  }
  return () => { for (const stop of stops) stop(); };
}

/** 关闭设置时释放已缓存结果与文件监听。 */
export function clearCodexUltrafastCatalogCache(): void {
  cacheGeneration++;
  for (const [key, entry] of catalogCache) forgetCatalog(key, entry);
  catalogRefreshes.clear();
}

/** 在后台准备清单。负结果短暂复用，避免连续打开终端重复探测。 */
export function warmCodexUltrafastCatalog(runtime: Runtime): Promise<boolean> {
  const key = runtimeKey(runtime);
  const wsl = process.platform === "win32" && runtime.terminal === "wsl";
  if (!key || (wsl && !runtime.cwd?.startsWith("/"))) return Promise.resolve(false);
  const current = catalogCache.get(key);
  if (current?.done) return current.done;
  if (current && Date.now() < current.nextAttemptAt) {
    return current.record ? refreshCatalogInputs(runtime, key, current) : Promise.resolve(false);
  }
  const oldest = catalogCache.entries().next().value;
  if (!current && catalogCache.size >= CACHE_LIMIT && oldest) forgetCatalog(...oldest);
  const entry: CatalogCacheEntry = current ?? { nextAttemptAt: Infinity };
  const previous = entry.record;
  if (previous) entry.nextAttemptAt = Date.now() + REMOTE_CATALOG_REFRESH_MS;
  catalogCache.set(key, entry);
  /** 读取并核对清单，确保终端只使用输入一致的结果。 */
  const prepare = async () => {
    if (catalogCache.get(key) !== entry) return false;
    const scope = await getCatalogScope(runtime);
    const sharedKey = runtimeKey(runtime, true)!;
    const recordKeys = [...new Set([key, sharedKey])];
    let record: CatalogRecord | undefined;
    let checked: CatalogInputs | undefined;
    for (const recordKey of recordKeys) {
      const disk = await fsp.readFile(catalogFile(`v2-${recordKey}.json`), "utf8")
        .then(raw => JSON.parse(raw.replace(/^\uFEFF/, "")) as CatalogRecord).catch(() => undefined);
      if (!disk || (previous && (disk.refreshAfter ?? 0) <= (previous.refreshAfter ?? 0))) continue;
      checked = await validateRecord(disk, runtime, scope).catch(() => undefined);
      if (checked) {
        record = disk;
        break;
      }
    }
    const fromDisk = !!checked;
    if (!fromDisk) {
      // 已共享的清单在不同项目同时启动时只探测一次，结果仍各自核对项目路径。
      const refreshKey = previous ? entry.recordKey : undefined;
      let pending = refreshKey ? catalogRefreshes.get(refreshKey) : undefined;
      if (!pending) {
        pending = probeCatalog(runtime, scope, previous);
        if (refreshKey) {
          const task = pending;
          catalogRefreshes.set(refreshKey, pending);
          /** 清除已经结束的探测，避免旧任务清掉切换环境后发起的新任务。 */
          const release = () => {
            if (catalogRefreshes.get(refreshKey) === task) catalogRefreshes.delete(refreshKey);
          };
          void pending.then(release, release);
        }
      }
      const result = await pending;
      if (catalogCache.get(key) !== entry) return false;
      if (result === null && refreshKey) {
        await fsp.rm(catalogFile(`v2-${refreshKey}.json`), { force: true });
        if (catalogCache.get(key) !== entry) return false;
        for (const [otherKey, other] of catalogCache) {
          if (other !== entry && other.recordKey === refreshKey) forgetCatalog(otherKey, other);
        }
        entry.record = undefined;
        entry.recordKey = undefined;
        return false;
      }
      record = result ?? undefined;
      checked = record && await validateRecord(record, runtime, scope);
      if (record && !checked) throw CATALOG_INPUTS_CHANGED;
    }
    if (!record || !checked) return !!entry.record;
    if (catalogCache.get(key) !== entry) return false;
    const files = Object.keys(checked);
    const windowsPaths = scope.wsl ? await readWslOutput(scope.distro,
      `for f in ${files.map(quoteShArg).join(" ")}; do wslpath -w "$f" || exit 1; done`).catch(() => undefined) : undefined;
    const watched = scope.wsl ? windowsPaths?.split("\n") ?? files.map(file => wslToUNC(file, scope.distro)) : files;
    if (watched.length !== files.length || watched.some(file => !path.isAbsolute(file))) return false;
    const inputs = await Promise.all(watched.map((file, index) =>
      captureCatalogInput(file, scope.pathApi.basename(files[index]).toLowerCase() === "config.toml")));
    // 读取 TOML 期间，确认清单仍对应同一份已验证的输入。
    if (inputs.some((input, index) => (input.stamp === null) !== (checked[files[index]] === null))
      || !isDeepStrictEqual(checked, await snapshot(scope, files))) throw CATALOG_INPUTS_CHANGED;
    if (catalogCache.get(key) !== entry) return false;
    entry.local = inputs.filter(input => process.platform !== "win32" || !input.file.startsWith("\\\\"));
    entry.remote = inputs.filter(input => process.platform === "win32" && input.file.startsWith("\\\\"));
    /** 只有确认清单来源变化后才结束当前缓存。 */
    const refresh = () => {
      if (catalogCache.get(key) === entry) void refreshCatalogInputs(runtime, key, entry);
    };
    entry.dispose?.();
    entry.dispose = watchCatalogInputs(watched, watched[files.indexOf(record.executable)], refresh);
    entry.record = record;
    entry.recordKey = record.shared ? sharedKey : key;
    entry.nextAttemptAt = record.refreshAfter ?? Infinity;
    entry.refreshOnFocus = record.refreshAfter ? () => { void warmCodexUltrafastCatalog(runtime); } : undefined;
    if (!fromDisk) await writeCacheFile(catalogFile(`v2-${entry.recordKey}.json`), JSON.stringify(record)).catch(() => {});
    return catalogCache.get(key) === entry;
  };
  // 启动辅助进程留到下一轮。连续打开终端时，Codex 可能多次保存界面配置。
  entry.done = new Promise<void>(resolve => setImmediate(resolve)).then(async () => {
    for (let retry = 0; ; retry++) {
      try {
        return await prepare();
      } catch (error) {
        if (error !== CATALOG_INPUTS_CHANGED || retry >= CATALOG_PREPARE_RETRIES) throw error;
        await delay(SAVE_RETRY_MS);
      }
    }
  }).catch(() => catalogCache.get(key) === entry && !!entry.record).finally(() => {
    entry.done = undefined;
    if (!entry.record) {
      entry.dispose?.();
      entry.dispose = undefined;
      entry.refreshOnFocus = undefined;
      entry.nextAttemptAt = Date.now() + RETRY_MS;
    } else if (catalogCache.get(key) === entry && Date.now() >= entry.nextAttemptAt) {
      // 磁盘恢复的清单可能早已过期，预热阶段就开始更新。
      void warmCodexUltrafastCatalog(runtime);
    }
  });
  return entry.done;
}

/** 新建前按目标环境等清单核对完成，不能借用发起会话的旧副本。 */
export async function getCodexLaunchCatalog(runtime: Runtime): Promise<string | undefined> {
  const key = runtimeKey(runtime);
  if (!key || !await warmCodexUltrafastCatalog(runtime)) return;
  return catalogCache.get(key)?.record?.launchFile;
}

/** 远程文件与 shell 并行核对，发送命令前轻量确认本机文件。 */
export function prepareCodexUltrafastStartupCommand(runtime: Runtime, primaryCmd?: string, onCatalog?: (file: string) => void): () => string {
  const original = runtime.startupCmd;
  const resumeSeparator = runtime.terminal === "windows" || runtime.terminal === "pwsh"
    ? "; if ($LASTEXITCODE -ne 0) { " : " || ";
  // 只核对主命令，保留已转义的初始提示词与历史恢复的后备命令。
  if (typeof primaryCmd === "string" && (original.startsWith(primaryCmd + " -- ") || original.startsWith(primaryCmd + resumeSeparator))) {
    runtime = { ...runtime, startupCmd: primaryCmd };
  }
  const key = runtimeKey(runtime);
  if (!key) return () => original;
  const generation = cacheGeneration;
  const prepared = catalogCache.get(key);
  const preparedRecord = prepared?.record;
  if (!prepared?.record || Date.now() >= prepared.nextAttemptAt) void warmCodexUltrafastCatalog(runtime);
  let remoteReady = false;
  if (prepared?.remote?.length) {
    void checkCatalogInputs(prepared.remote).then(state => {
      remoteReady = state === "same" && prepared.record === preparedRecord;
      if (catalogCache.get(key) !== prepared) return;
      if (!remoteReady) void refreshCatalogInputs(runtime, key, prepared);
      else if (Date.now() >= prepared.nextAttemptAt) void warmCodexUltrafastCatalog(runtime);
    });
  }
  /** 任何无法核对的文件只影响本次选择，后台继续确认旧缓存是否可用。 */
  return () => {
    const entry = catalogCache.get(key);
    if (generation !== cacheGeneration || !entry?.record || !entry.local) return original;
    if (entry.remote?.length && (entry.record !== preparedRecord || !remoteReady)) return original;
    const state = checkLocalCatalogInputs(entry.local);
    if (state === "same") {
      if (Date.now() >= entry.nextAttemptAt) void warmCodexUltrafastCatalog(runtime);
      // 刷新期间继续使用已核对的副本，模型菜单始终跟随实际启动的清单。
      const command = injectCodexCatalogArg(runtime.startupCmd, entry.record.launchFile, entry.record.modelIds);
      if (command !== runtime.startupCmd) onCatalog?.(entry.record.launchFile);
      return command + original.slice(runtime.startupCmd.length);
    }
    if (state === "changed") {
      forgetCatalog(key, entry);
      void warmCodexUltrafastCatalog(runtime);
    } else {
      void refreshCatalogInputs(runtime, key, entry);
    }
    return original;
  };
}
