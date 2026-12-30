// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";
import wslHost from "../wsl";
import { cleanInstallLog, inspectInstall, installEngine, parseInventory, validInstallRequest } from "./install";
import { installBlocker, installPlan, type InstallProgress, type Inventory } from "./installPlan";

const probes = vi.hoisted(() => [] as string[]);
const probeOptions = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  spawn: vi.fn(),
  /** 禁止测试触碰真实安装器，按顺序提供安装前后的环境快照。 */
  execFile: (file: string, _args: string[], options: unknown, cb: (error: null, result: { stdout: string }) => void) => {
    probeOptions(file, options);
    cb(null, { stdout: probes.shift() || "cf:end" });
  },
}));
vi.mock("../windowsPathEnvironment", () => ({ refreshWindowsEnvironment: vi.fn() }));
const request = { id: "codex", distro: "", git: false, pwsh: false, node: false };
const windows: Inventory = { platform: "windows", versions: {}, distro: "", winget: true };
const wsl: Inventory = { platform: "wsl", versions: {}, distro: "Linux" };

beforeEach(() => {
  vi.mocked(refreshWindowsEnvironment).mockImplementation(async () => ({
    Path: 'tools;"\\\\wsl$\\Linux\\tools";bin', PSModulePath: "//wsl.localhost/Linux;modules",
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  probes.length = 0;
});

it("不接收任意命令、未知引擎和跨引擎的依赖标志", async () => {
  expect(validInstallRequest(request)).toBe(true);
  for (const patch of [{ id: "constructor" }, { id: "terminal" }, { command: "whoami" }, { git: true }, { node: true }, { pwsh: 1 }])
    expect(validInstallRequest({ ...request, ...patch })).toBe(false);
  const result = await installEngine({ ...request, distro: "--help" }, new AbortController().signal, vi.fn());
  expect(result).toEqual({ ok: false, error: "invalid" });
  expect(spawn).not.toHaveBeenCalled();
});

it.runIf(process.platform === "win32")("本机检测跳过 WSL 共享目录，内部发行版不进入探测", async () => {
  expect((await inspectInstall("")).ok).toBe(true);
  expect(probeOptions).toHaveBeenCalledWith(expect.stringMatching(/powershell\.exe$/i), expect.objectContaining({
    env: { Path: "tools;bin", PSModulePath: "modules" },
  }));
  expect(await inspectInstall("docker-desktop")).toEqual({ ok: false, error: "invalid" });
  expect(probeOptions).toHaveBeenCalledTimes(1);
});

it("登录脚本噪音不影响检测，Node.js 需要版本达标且有 npm", () => {
  const inventory = parseInventory("hello\ncf:agy=0.0.0\ncf:node=22.5.0\ncf:npm.cmd=\ncf:winget=0.0.0\ncf:end", "", "windows");
  expect(inventory.versions).toMatchObject({ antigravity: expect.any(String), node: "22.5.0" });
  expect(inventory.winget).toBe(true);
  expect(parseInventory("cf:node=v18.2.1\ncf:npm=yes\ncf:end", "Linux", "wsl").versions.node).toBeUndefined();
  expect(parseInventory("cf:node=22.5.0\ncf:end", "", "windows").versions.node).toBeUndefined();
  expect(() => parseInventory("error", "", "windows")).toThrow("probe");
});

it("推荐项、已有依赖和目标限制随所选环境变化", () => {
  const claude = installPlan("claude", { ...windows, versions: { git: "2.5" } });
  expect(claude.map(step => step.id)).toEqual(["pwsh", "git", "claude"]);
  expect(claude[1]).toMatchObject({ optional: true, present: "2.5", elevation: true });
  expect(installPlan("gemini", windows).at(-1)?.command).toContain("npm.cmd install -g @google/gemini-cli");
  expect(installPlan("gemini", wsl)[0].command).toContain("nvm install --lts");
  for (const id of ["codex", "claude", "antigravity", "grok"] as const) {
    expect(installPlan(id, wsl)).toHaveLength(1);
    expect(installPlan(id, wsl)[0].command).toContain("install.sh");
    expect(installPlan(id, windows).at(-1)?.command).toContain("install.ps1");
  }
  expect(installBlocker("gemini", { ...windows, build: 22000 })).toBeUndefined();
  expect(installBlocker("gemini", { ...windows, winget: false })).toBe("winget");
  expect(installBlocker("codex", { ...wsl, wslVersion: "1" })).toBe("wsl2");
  expect(installBlocker("codex", wsl)).toBe("wsl2");
  const minimal = parseInventory("cf:end", "Linux", "wsl");
  expect(installBlocker("claude", minimal)).toBe("curl");
  expect(installBlocker("gemini", { ...minimal, versions: { node: "22.5.0" } })).toBeUndefined();
  const ready = parseInventory("cf:curl=yes\ncf:end", "Linux", "wsl");
  expect(installBlocker("codex", { ...ready, wslVersion: "2" })).toBeUndefined();
});

/** 模拟安装器成功退出，实际命令和文件系统都不受影响。 */
function mockSuccess() {
  vi.mocked(spawn).mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => { child.stdout.end("60%"); child.emit("close", 0); });
    return child as unknown as ReturnType<typeof spawn>;
  });
}

it.runIf(process.platform === "win32").each(["", "Linux"])("检测、安装和复检遵从应用代理设置，目标 %s", async distro => {
  mockSuccess();
  vi.spyOn(wslHost, "listRegisteredWslDistrosAsync").mockResolvedValue(["Linux"]);
  vi.spyOn(wslHost, "listDistrosAsync").mockResolvedValue([{ name: "Linux", version: "2" }]);
  const system = "http://system.example";
  const custom = "http://custom.example";
  const restored = { HTTPS_PROXY: system, All_Proxy: system, NPM_CONFIG_PROXY: system, WSLENV: "TERM/u:Http_Proxy/u" };
  vi.mocked(refreshWindowsEnvironment).mockImplementation(async () => ({ ...restored }));
  for (const mode of ["direct", "system", "custom"] as const) {
    probeOptions.mockClear();
    probes.push("cf:curl=yes\ncf:end", "cf:codex=yes\ncf:end");
    const network = mode === "direct" ? { proxyEnabled: false } : { proxyMode: mode, proxyUrl: custom, noProxy: "local.example" };
    const result = await installEngine({ ...request, distro }, new AbortController().signal, vi.fn(), network);
    expect(result.ok).toBe(true);
    const [, args, options] = vi.mocked(spawn).mock.calls.at(-1)!;
    const script = distro ? args.at(-1)! : Buffer.from(args.at(-1)!, "base64").toString("utf16le");
    expect(script).not.toContain(custom);
    expect(script.includes(distro ? "export NO_PROXY='*'" : "DefaultWebProxy = $null")).toBe(mode === "direct");
    if (distro && mode === "custom") {
      expect(options.env).toMatchObject({ CF_INSTALL_PROXY: custom, CF_INSTALL_NO_PROXY: "local.example",
        WSLENV: "TERM/u:CF_INSTALL_PROXY/u:CF_INSTALL_NO_PROXY/u" });
      expect(script).toContain('https_proxy="$CF_INSTALL_PROXY"');
      expect(script).toContain('no_proxy="$CF_INSTALL_NO_PROXY"');
      expect(script).toContain("unset CF_INSTALL_PROXY CF_INSTALL_NO_PROXY\ncurl -fsSL");
    }
    expect(probeOptions).toHaveBeenCalledTimes(2);
    for (const env of [options.env, ...probeOptions.mock.calls.map(call => call[1].env)]) {
      expect(env.HTTPS_PROXY).toBe(mode === "direct" ? undefined : mode === "system" ? system : custom);
      if (mode !== "system") expect(Object.values(env)).not.toContain(system);
      if (mode === "direct") expect(env).toMatchObject({ NO_PROXY: "*", WSLENV: "TERM/u" });
    }
  }
  expect(restored.HTTPS_PROXY).toBe(system);
});

it.runIf(process.platform === "win32")("PowerShell 下载按目标绕过代理，通配符关闭下载代理", async () => {
  mockSuccess();
  const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  const proxyUrl = "http://proxy.example:8080";
  const noProxy = "local.example, claude.ai, .downloads.example";
  probes.push("cf:end", "cf:claude=yes\ncf:end");
  await installEngine({ ...request, id: "claude" }, new AbortController().signal, vi.fn(), { proxyMode: "custom", proxyUrl, noProxy });
  const [file, args, options] = vi.mocked(spawn).mock.calls[0];
  // 仅在真实 PowerShell 中运行代理配置，检查请求路由，不发起网络连接。
  const setup = Buffer.from(args.at(-1)!, "base64").toString("utf16le").split("\ntry {")[0];
  expect(setup).not.toMatch(/Invoke-Expression|Invoke-RestMethod -Uri|Invoke-RestMethod:Proxy|winget\.exe/);
  const script = setup + "\nforeach ($domain in 'claude.ai','cdn.downloads.example','notclaude.ai','claude.ai.example') { [Net.WebRequest]::DefaultWebProxy.IsBypassed([uri]('https://' + $domain)) }";
  const output = execFileSync(file, [...args.slice(0, -1), Buffer.from(script, "utf16le").toString("base64")], {
    windowsHide: true, encoding: "utf8", timeout: 10000, env: { SystemRoot: process.env.SystemRoot, ...options.env },
  });
  expect(output.trim().split(/\s+/)).toEqual(["True", "True", "False", "False"]);
  probes.push("cf:winget=yes\ncf:end", "cf:pwsh=yes\ncf:end", "cf:codex=yes\ncf:end");
  await installEngine({ ...request, pwsh: true }, new AbortController().signal, vi.fn(), { proxyMode: "custom", proxyUrl, noProxy: "*" });
  const [, , install] = vi.mocked(spawn).mock.calls;
  expect(install[2].env?.HTTPS_PROXY).toBeUndefined();
  expect(Buffer.from(install[1].at(-1)!, "base64").toString("utf16le")).toContain("DefaultWebProxy = $null");
  expect(Buffer.from(install[1].at(-1)!, "base64").toString("utf16le")).not.toContain("settings export");
});

const proxyUrl = "http://proxy.example:8080";
const custom = { proxyMode: "custom" as const, proxyUrl };
it.runIf(process.platform === "win32").each([
  ["codex", "pwsh", { proxyEnabled: false }, false, ""],
  ["antigravity", "pwsh", { ...custom, noProxy: "*" }, true, " --no-proxy"],
  ["grok", "pwsh", custom, false, ""],
  ["claude", "git", custom, true, " --proxy " + proxyUrl],
  ["gemini", "node", custom, "invalid", ""],
  ["claude", "git", { ...custom, proxyUrl: "http://user:example@proxy.example:8080" }, true, ""],
  ["gemini", "node", { ...custom, noProxy: "local.example" }, true, ""],
] as const)("%s 安装 %s 时按 WinGet 管理设置传代理参数 %#", async (id, item, network, setting, expected) => {
  mockSuccess();
  probes.push("cf:winget=yes\ncf:end", "cf:pwsh=yes\ncf:git=yes\ncf:node=22.0.0\ncf:npm.cmd=yes\ncf:end",
    "cf:" + (id === "antigravity" ? "agy" : id) + "=yes\ncf:end");
  const result = await installEngine({ ...request, id, [item]: true }, new AbortController().signal, vi.fn(), network);
  expect(result.ok).toBe(true);
  const [file, args, options] = vi.mocked(spawn).mock.calls[0];
  const command = installPlan(id, windows).find(step => step.id === item)!.command;
  const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
  expect(script).toContain(command);
  expect(script).not.toContain("proxy.example");
  // 用 PowerShell 函数截获实际参数，不调用真实安装器。
  const settings = setting === "invalid" ? "invalid" : JSON.stringify({ adminSettings: { ProxyCommandLineOptions: setting } });
  const stub = [
    "function winget.exe {",
    "  $global:LASTEXITCODE = 0",
    "  if (($args -join ' ') -eq 'settings export') { return '" + settings + "' }",
    "  $args -join ' '",
    "}",
  ].join("\n");
  const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  const output = execFileSync(file, [...args.slice(0, -1), Buffer.from(stub + "\n" + script, "utf16le").toString("base64")], {
    windowsHide: true, encoding: "utf8", timeout: 10000, env: { SystemRoot: process.env.SystemRoot, ...options.env },
  });
  const lines = output.trim().split(/\r?\n/);
  expect(lines.filter(line => line.startsWith("install "))).toEqual([command.slice("winget.exe ".length) + expected]);
  expect(output.includes("ProxyCommandLineOptions")).toBe(setting !== true);
});

it.runIf(process.platform === "win32")("安装后保留已确认的发行版版本，下个引擎不用再查一次", async () => {
  mockSuccess();
  vi.spyOn(wslHost, "listRegisteredWslDistrosAsync").mockResolvedValue(["Linux"]);
  const versions = vi.spyOn(wslHost, "listDistrosAsync").mockResolvedValue([{ name: "Linux", version: "2" }]);
  probes.push("cf:curl=yes\ncf:end", "cf:curl=yes\ncf:claude=yes\ncf:end");
  const result = await installEngine({ ...request, id: "claude", distro: "Linux" }, new AbortController().signal, vi.fn());
  expect(result.ok && result.inventory.versions.claude).toBe("yes");
  expect(result.ok && installBlocker("codex", result.inventory)).toBeUndefined();
  expect(versions).toHaveBeenCalledTimes(1);
});

it("成功退出仍需复检，复检通过后重试不会重复执行", async () => {
  const events: InstallProgress[] = [];
  mockSuccess();
  const signal = new AbortController().signal;
  await expect(installEngine(request, signal, vi.fn())).resolves.toEqual({ ok: false, error: "verify" });
  probes.push("cf:end", "cf:codex=yes\ncf:end", "cf:codex=yes\ncf:end");
  expect((await installEngine(request, signal, event => events.push(event))).ok).toBe(true);
  expect(events.at(-1)).toMatchObject({ item: "codex", progress: 100 });
  expect((await installEngine(request, signal, vi.fn())).ok).toBe(true);
  expect(spawn).toHaveBeenCalledTimes(2);
});

it("进度和失败日志分流拼行脱敏，截断超长行也不会露出凭据", async () => {
  const events: InstallProgress[] = [];
  let now = 0;
  vi.spyOn(Date, "now").mockImplementation(() => now += 250);
  vi.mocked(spawn).mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      child.stdout.write("https://user:sample-private");
      child.stderr.write("40%\rBea");
      child.stdout.write("@proxy.example/file?signature=sample-private\n");
      child.stderr.write("rer sample-private\n");
      child.stdout.write("//registry.example/:_au");
      child.stderr.write("Basic sample-");
      child.stdout.write("th=sample-private\n");
      child.stderr.write("private\n");
      for (const field of ["token", "password", "api_key", "authorization", "client_secret", "cookie"]) {
        child.stdout.write('{"' + field + '": "sample-');
        child.stdout.write('private"}\n');
      }
      child.stdout.write("token=" + "x".repeat(12001));
      child.stdout.end("sample-private\nfinished");
      child.stderr.end("https://user:sample-private");
      child.emit("close", 1);
    });
    return child as unknown as ReturnType<typeof spawn>;
  });
  expect(await installEngine(request, new AbortController().signal, event => events.push(event))).toEqual({ ok: false, error: "failed" });
  expect(events.some(event => event.progress === 36)).toBe(true);
  expect(events.at(-1)?.log).toContain("proxy.example/file");
  expect(events.at(-1)?.log).toContain("finished");
  for (const event of events) {
    expect(event.log).not.toMatch(/sample-|private/);
    expect(event.log.length).toBeLessThanOrEqual(6000);
  }
});

it("取消后不会启动下一步，日志不泄露代理口令和下载签名", async () => {
  const controller = new AbortController();
  controller.abort();
  expect(await installEngine(request, controller.signal, vi.fn())).toEqual({ ok: false, error: "cancelled" });
  expect(probeOptions).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  const log = cleanInstallLog("\x1b[31mhttps://user:secret@proxy.example/file?signature=secret\nAuthorization: Bearer secret");
  expect(log).toContain("proxy.example/file");
  expect(log).not.toContain("secret");
});
