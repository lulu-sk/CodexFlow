// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";
import { stripTerminalProxyEnvironment } from "../proxyEnvironment";
import type { NetworkSettings } from "../settings";
import { invalidateRuntimeCli } from "../runtimeEnv";
import { invalidatePwshCache } from "../shells";
import wsl from "../wsl";
import { BUILT_IN_AGENT_PROVIDER_IDS } from "./ids";
import { installBlocker, installPlan, INSTALL_NAMES, isInstallDistro, type InstallItem, type InstallProgress, type InstallRequest, type InstallResult, type Inventory } from "./installPlan";

const runFile = promisify(execFile);
const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const windows = process.platform === "win32";
const ps = path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
const commands: Record<InstallItem, string> = { codex: "codex", claude: "claude", gemini: "gemini", antigravity: "agy", grok: "grok", node: "node", pwsh: "pwsh", git: "git" };
const items = Object.keys(commands) as InstallItem[];
const names = Object.values(commands).join(" ");

// 在用户目录查询命令，不执行引擎，也不从当前项目加载脚本。
const windowsProbe = `
$names = '${names} winget npm.cmd'.Split(' ')
foreach ($name in $names) {
  $app = Get-Command -Name $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($app) { Write-Output ("cf:" + $name + "=" + $app.Version) }
}
Write-Output 'cf:end'`;
const unixProbe = `
for name in ${names} npm curl; do
  exe=$(command -v "$name") || continue
  case "$exe" in /mnt/[a-zA-Z]/*) continue;; esac
  if [ "$name" = node ]; then echo "cf:node=$(node --version)"; else echo "cf:$name=yes"; fi
done
echo cf:end`;

/** 发行版作为独立参数传给 wsl.exe，仅使用本机注册的名称。 */
async function validTarget(distro: unknown): Promise<boolean> {
  return distro === "" || (windows && typeof distro === "string" && isInstallDistro(distro)
    && (await wsl.listRegisteredWslDistrosAsync()).includes(distro));
}

/** 固定解释器与参数边界，安装和复检使用相同的登录环境。 */
function invocation(distro: string, script: string): [string, string[]] {
  if (distro) return [path.join(system, "wsl.exe"), ["-d", distro, "--cd", "~", "--exec", "bash", "-lc", script]];
  if (!windows) return [process.platform === "darwin" ? "/bin/zsh" : "/bin/bash", ["-lc", script]];
  const source = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new();\n" + script;
  return [ps, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(source, "utf16le").toString("base64")]];
}

/** 只认探测脚本的标记，登录脚本的额外输出或探测中断不能当作缺失。 */
export function parseInventory(output: string, distro: string, platform: Inventory["platform"]): Inventory {
  const lines = output.trim().split(/\r?\n/);
  if (!lines.includes("cf:end")) throw new Error("probe");
  const found = new Map(lines.flatMap(line => {
    const match = /^cf:([\w.]+)=(.*)$/.exec(line);
    return match ? [[match[1], match[2]] as const] : [];
  }));
  const versions: Inventory["versions"] = {};
  for (const item of items) {
    const version = found.get(commands[item]);
    if (version === undefined) continue;
    const number = version.match(/^v?(\d+\.\d+(?:\.\d+)?)/)?.[1];
    if (item === "node" && (!number || parseInt(number, 10) < 20 || !found.has(platform === "windows" ? "npm.cmd" : "npm"))) continue;
    versions[item] = number && number !== "0.0.0" ? number : "yes";
  }
  return { platform, distro, versions, winget: found.has("winget"), curl: found.has("curl"), build: platform === "windows" ? Number(os.release().split(".")[2]) : undefined };
}

/** 在刷新系统路径后应用网络设置，避免恢复已关闭的代理或搜索 WSL 共享目录。 */
async function installEnvironment(network?: NetworkSettings) {
  const env = await refreshWindowsEnvironment({ ...process.env });
  if (windows) {
    for (const key of Object.keys(env)) {
      if (!/^(?:path|psmodulepath)$/i.test(key)) continue;
      env[key] = env[key]?.split(";").filter(dir => !wsl.isUNCPath(wsl.normalizeWinPath(dir) + "\\")).join(";");
    }
  }
  const noProxy = network?.noProxy?.trim();
  if (network?.proxyEnabled === false || noProxy?.split(",").some(host => host.trim() === "*"))
    return stripTerminalProxyEnvironment(env);
  const custom = network?.proxyMode === "custom" && network.proxyUrl?.trim();
  if (!custom) {
    if (noProxy) env.NO_PROXY = env.no_proxy = noProxy;
    return env;
  }
  const next = stripTerminalProxyEnvironment(env, noProxy || "");
  next.HTTPS_PROXY = next.HTTP_PROXY = custom;
  if (!windows) next.https_proxy = next.http_proxy = custom;
  return next;
}

/** 一次探测目标内的全部内置命令，WSL 只在明确检测、安装或新建代理时访问。 */
async function probe(distro: string, network?: NetworkSettings): Promise<Inventory> {
  const platform = distro ? "wsl" : windows ? "windows" : "native";
  const [file, args] = invocation(distro, platform === "windows" ? windowsProbe : unixProbe);
  const { stdout } = await runFile(file, args, {
    cwd: os.homedir(), windowsHide: true, timeout: 12000, env: await installEnvironment(network),
  });
  return parseInventory(stdout, distro, platform);
}

/** 校验检测目标，WSL 1 不提供 Codex 安装。 */
export async function inspectInstall(distro: unknown, network?: NetworkSettings): Promise<InstallResult> {
  try {
    if (typeof distro !== "string" || !await validTarget(distro)) return { ok: false, error: "invalid" };
    const inventory = await probe(distro, network);
    if (distro) inventory.wslVersion = (await wsl.listDistrosAsync()).find(entry => entry.name === distro)?.version;
    return { ok: true, inventory };
  } catch { return { ok: false, error: "probe" }; }
}

/** 安装日志限长并去掉终端控制码、代理凭据及下载签名。 */
export function cleanInstallLog(raw: string): string {
  return raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r+/g, "\n")
    .replace(/(\b[\w+.-]{1,20}:\/\/)[^\s/]*@/gi, "$1***@")
    .replace(/(\b[\w+.-]{1,20}:\/\/)[^\s/:@]+:(?!\d+(?:[/?#\s]|$))[^\s/@]+/gi, "$1***")
    .replace(/\b(Bearer|Basic)[ \t]+\S+/gi, "$1 ***")
    .replace(/(https?:\/\/[^\s?]+)\?\S+/gi, "$1")
    .replace(/((?:token|password|api[_-]?key|authorization|_auth|client[_-]?secret|cookie)["']?\s*[:=]\s*).+/gi, "$1***")
    .replace(/\n{2,}/g, "\n").trim().slice(-6000);
}

/** 两个输出流分别拼行再脱敏，超长行整行丢弃，避免截断后只留下凭据尾部。 */
function readInstallLines(stream: NodeJS.ReadableStream, output: (line: string) => void) {
  let pending = "";
  let overflow = false;
  /** 进程结束时也处理没有换行符的最后一行。 */
  const flush = () => {
    if (pending && !overflow) output(cleanInstallLog(pending));
    pending = "";
    overflow = false;
  };
  stream.setEncoding("utf8").on("data", (chunk: string) => {
    const lines = chunk.split(/[\r\n]/);
    for (const [index, part] of lines.entries()) {
      if (index) flush();
      if (pending.length + part.length > 12000) overflow = true;
      if (!overflow) pending += part;
    }
  });
  return flush;
}

/** 登录脚本可能改写代理。显式设置在登录后生效，凭据只通过环境变量传递。 */
function unixInstallScript(command: string, env: NodeJS.ProcessEnv, distro: string, network?: NetworkSettings): string {
  const lines = ["set -eo pipefail"];
  const direct = env.NO_PROXY === "*";
  const custom = !direct && network?.proxyMode === "custom" && network.proxyUrl?.trim();
  if (direct || custom) {
    lines.push("unset HTTP_PROXY HTTPS_PROXY ALL_PROXY http_proxy https_proxy all_proxy NO_PROXY no_proxy",
      "unset npm_config_proxy npm_config_https_proxy npm_config_noproxy NPM_CONFIG_PROXY NPM_CONFIG_HTTPS_PROXY NPM_CONFIG_NOPROXY");
    if (custom) {
      env.CF_INSTALL_PROXY = custom;
      env.CF_INSTALL_NO_PROXY = network?.noProxy?.trim() || "";
      if (distro) env.WSLENV = [env.WSLENV, "CF_INSTALL_PROXY/u", "CF_INSTALL_NO_PROXY/u"].filter(Boolean).join(":");
      lines.push('export HTTP_PROXY="$CF_INSTALL_PROXY" HTTPS_PROXY="$CF_INSTALL_PROXY" http_proxy="$CF_INSTALL_PROXY" https_proxy="$CF_INSTALL_PROXY"',
        'export NO_PROXY="$CF_INSTALL_NO_PROXY" no_proxy="$CF_INSTALL_NO_PROXY"',
        "unset CF_INSTALL_PROXY CF_INSTALL_NO_PROXY");
    } else lines.push("export NO_PROXY='*' no_proxy='*'");
  } else if (distro) env.WSLENV = [env.WSLENV, "HTTPS_PROXY/u", "HTTP_PROXY/u", "NO_PROXY/u"].filter(Boolean).join(":");
  return [...lines, command].join("\n");
}

// PowerShell 5.1 不读取 NO_PROXY。给本次进程设置带绕过名单的代理，脚本内的后续下载也按目标判断。
const windowsProxy = [
  "if ($env:HTTPS_PROXY) {",
  "  $cfProxy = [Net.WebProxy]::new($env:HTTPS_PROXY)",
  "  $cfProxy.BypassList = @(foreach ($entry in ($env:NO_PROXY -split ',')) {",
  "    $domain = $entry.Trim() -replace '^\\*?\\.', ''",
  "    if ($domain) { '^https?://(?:[^/:]+\\.)*' + [regex]::Escape($domain) + '(?::\\d+)?$' }",
  "  })",
  "  [Net.WebRequest]::DefaultWebProxy = $cfProxy",
  "}",
].join("\n");

/** 子进程只接受清单中的固定脚本。超时或取消时停止整个命令树。 */
async function runStep(distro: string, command: string, signal: AbortSignal, network: NetworkSettings | undefined, output: (text: string) => void): Promise<void> {
  const env = await installEnvironment(network);
  const direct = env.NO_PROXY === "*";
  // WinGet 只接受整次下载的代理参数。沿用更新流程，不将带口令的地址放入进程参数。
  if (command.startsWith("winget.exe ")) {
    if (direct) command += " --no-proxy";
    else if (env.HTTPS_PROXY && !env.NO_PROXY && !env.HTTPS_PROXY.includes("@")) command += " --proxy $env:HTTPS_PROXY";
  }
  // 5.1 的网页解析可能弹出交互提示，安装器只需要原始内容。
  const script = windows && !distro ? [
    "$PSDefaultParameterValues['Invoke-WebRequest:UseBasicParsing']=$true",
    "$PSDefaultParameterValues['Invoke-RestMethod:UseBasicParsing']=$true",
    direct ? "[Net.WebRequest]::DefaultWebProxy = $null" : windowsProxy,
    "try {", command,
    "} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
    "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
  ].join("\n") : unixInstallScript(command, env, distro, network);
  const [file, args] = invocation(distro, script);
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { env, cwd: os.homedir(), windowsHide: true, detached: !windows, stdio: ["ignore", "pipe", "pipe"] });
    let timedOut = false;
    /** 终止脚本及附属的下载程序，保留已经安装完的项目。 */
    const stop = () => {
      if (!child.pid || child.exitCode !== null) return;
      if (windows) {
        execFile(path.join(system, "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, timeout: 5000 }, error => {
          if (error) child.kill();
        });
      } else {
        try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill(); }
      }
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, 10 * 60_000);
    signal.addEventListener("abort", stop, { once: true });
    const flushOut = readInstallLines(child.stdout, output);
    const flushErr = readInstallLines(child.stderr, output);
    child.on("error", reject);
    child.once("close", code => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      flushOut();
      flushErr();
      if (timedOut) reject(new Error("timeout"));
      else if (code !== 0) reject(new Error("exit " + code));
      else resolve();
    });
  });
}

/** 拒绝任意命令、未知引擎及未经确认的依赖。 */
export function validInstallRequest(value: unknown): value is InstallRequest {
  if (!value || typeof value !== "object") return false;
  const req = value as InstallRequest;
  return Object.keys(req).every(key => ["id", "distro", "pwsh", "git", "node"].includes(key))
    && BUILT_IN_AGENT_PROVIDER_IDS.includes(req.id) && typeof req.distro === "string"
    && typeof req.pwsh === "boolean" && typeof req.git === "boolean" && typeof req.node === "boolean"
    && (!req.git || req.id === "claude") && (!req.node || req.id === "gemini") && (!req.distro || (!req.git && !req.pwsh));
}

/** 每次重试都复查目标，只执行仍缺少且已勾选的步骤。进度来自命令输出和复检阶段。 */
export async function installEngine(request: unknown, signal: AbortSignal, send: (event: InstallProgress) => void, network?: NetworkSettings): Promise<InstallResult> {
  if (!validInstallRequest(request)) return { ok: false, error: "invalid" };
  if (signal.aborted) return { ok: false, error: "cancelled" };
  const { id, distro } = request;
  const initial = await inspectInstall(distro, network);
  if (!initial.ok || initial.inventory.versions[id]) return initial;
  let inventory = initial.inventory;
  const block = installBlocker(id, inventory);
  if (block) return { ok: false, error: block };
  let log = "";
  for (const step of installPlan(id, inventory)) {
    const item = step.id;
    if (signal.aborted) return { ok: false, error: "cancelled" };
    if (inventory.versions[item] || (item === "pwsh" || item === "git") && !request[item]) continue;
    if (item === "node" && !request.node) return { ok: false, error: "probe" };
    if (item !== id && inventory.platform === "windows" && !inventory.winget) return { ok: false, error: "winget" };
    log += "\n> " + INSTALL_NAMES[item] + "\n";
    let progress = 5;
    let lastSent = 0;
    /** 合并密集下载输出，避免进度条拖慢整个窗口。 */
    const report = (verifying = false) => {
      lastSent = Date.now();
      send({ id, item, progress, verifying, log: log.trim().slice(-6000) });
    };
    report();
    try {
      await runStep(distro, step.command, signal, network, text => {
        log = (log + text + "\n").slice(-6000);
        const percent = /\b(\d{1,3})(?:\.\d+)?%/.exec(text);
        if (percent) progress = Math.max(progress, Math.min(90, Math.round(Number(percent[1]) * 0.9)));
        if (Date.now() - lastSent >= 200) report();
      });
      if (signal.aborted) return { ok: false, error: "cancelled" };
      progress = 95;
      report(true);
      if (item === "pwsh") invalidatePwshCache();
      invalidateRuntimeCli(commands[item], distro);
      inventory = await probe(distro, network);
      // 复检只查命令，保留本次已确认的版本供同一发行版的其他引擎使用。
      if (distro) inventory.wslVersion = initial.inventory.wslVersion;
      if (signal.aborted) return { ok: false, error: "cancelled" };
      if (!inventory.versions[item]) return { ok: false, error: "verify" };
      progress = 100;
      report();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "failed";
      log += "\n" + cleanInstallLog(reason);
      report();
      return { ok: false, error: signal.aborted ? "cancelled" : reason === "timeout" ? "timeout" : "failed" };
    }
  }
  return { ok: true, inventory };
}
