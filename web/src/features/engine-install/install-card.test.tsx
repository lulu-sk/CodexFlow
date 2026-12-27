// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProviderSwitcher } from "@/components/topbar/provider-switcher";
import type { InstallGate, InstallOptions } from "./use-engine-install";
import type { InstallProgress, InstallResult } from "../../../../electron/providers/installPlan";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh" } }) }));
const rootEl = document.createElement("div");
let root: ReturnType<typeof createRoot>;
let options: InstallOptions;
let progress: (event: InstallProgress) => void;
let complete: (result: InstallResult) => void;
const inventory = { platform: "windows" as const, distro: "", winget: true, versions: {} };
const listDistros = vi.fn(async () => ({ ok: true, distros: ["Linux"] }));
const openExternalUrl = vi.fn();
const inspectInstall = vi.fn(async (distro: string): Promise<InstallResult> => ({ ok: true, inventory: distro
  ? { platform: "wsl", distro, wslVersion: "2", versions: { claude: "yes" } } : inventory }));
const install = vi.fn(() => new Promise<InstallResult>(resolve => { complete = resolve; }));

/** 使用真实的顶栏和卡片，只有安装进程及系统探测替换成受控响应。 */
function TopBar({ distro }: { distro?: string }) {
  const [id, setId] = React.useState("codex");
  return <ProviderSwitcher activeId={id} onChange={setId} install={options} providerEnvs={distro ? { claude: { terminal: "wsl", distro } } : { codex: { terminal: "windows", distro: "Ubuntu" } }} providers={[{ id: "grok", startupCmd: "custom-grok" }]} />;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", {
    providers: { inspectInstall, install, getUsageAuth: async () => ({ ok: true, apiKey: true }),
      onInstallProgress: (next: typeof progress) => { progress = next; return () => {}; } },
    wsl: { listDistros }, utils: { openExternalUrl },
  });
  options = { gate: { current: null as InstallGate | null }, newAgent: vi.fn(), useEnvironment: vi.fn(), proxy: "system", openProxy: vi.fn() };
  document.body.append(rootEl);
  root = createRoot(rootEl);
  await act(async () => root.render(<TopBar />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  rootEl.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** 点击浮层中的指定操作，找不到对应按钮时直接失败。 */
async function click(label: string) {
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-cf-install] button")).find(node => node.textContent === label);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it("只给当前缺失引擎显示下载标记，Gemini 先推荐 Antigravity，保留原安装入口", async () => {
  expect(inspectInstall.mock.calls).toEqual([[""]]);
  expect(rootEl.querySelectorAll("button svg")).toHaveLength(1);
  expect(options.gate.current!("terminal")).toBe(false);
  expect(options.gate.current!("grok")).toBe(false);
  const gemini = rootEl.querySelector<HTMLButtonElement>('button[title^="Gemini CLI"]')!;
  await act(async () => gemini.click());
  expect(document.body.textContent).toContain("installAgy");
  expect(document.body.textContent).not.toContain("Node.js");
  await click("anyway");
  expect(document.body.textContent).toContain("Node.js LTS");
  await act(async () => gemini.click());
  await act(async () => gemini.click());
  await click("installAgy");
  expect(document.body.textContent).toContain("Antigravity CLI");
  expect(install).not.toHaveBeenCalled();
});

it("本机检测失败不再拦截新建代理", async () => {
  await act(async () => { expect(await options.gate.current!("codex")).toBe(true); });
  inspectInstall.mockRejectedValueOnce(new Error("timeout"));
  await click("recheck");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(await options.gate.current!("codex")).toBe(false);
  expect(document.querySelector("[data-cf-install]")).toBeNull();
  expect(install).not.toHaveBeenCalled();
});

it("WSL 枚举和命令探测失败保留原启动流程，目标消失或确认缺少命令才拦截", async () => {
  await act(async () => root.render(<TopBar distro="Linux" />));
  listDistros.mockResolvedValueOnce({ ok: false, distros: [] });
  await act(async () => { expect(await options.gate.current!("claude")).toBe(false); });
  expect(inspectInstall.mock.calls).toEqual([[""]]);
  inspectInstall.mockResolvedValueOnce({ ok: false, error: "probe" });
  await act(async () => { expect(await options.gate.current!("claude")).toBe(false); });
  expect(document.querySelector("[data-cf-install]")).toBeNull();
  inspectInstall.mockResolvedValueOnce({ ok: false, error: "invalid" });
  await act(async () => { expect(await options.gate.current!("claude")).toBe(true); });
  expect(document.body.textContent).toContain("refreshDistros");
  inspectInstall.mockResolvedValueOnce({ ok: true, inventory: { platform: "wsl", distro: "Linux", versions: {} } });
  await act(async () => { expect(await options.gate.current!("claude")).toBe(true); });
  expect(document.body.textContent).toContain("start");
  expect(install).not.toHaveBeenCalled();
  expect(options.useEnvironment).not.toHaveBeenCalled();
});

it("非 Windows 本机检测失败时不把默认终端误认成 WSL", async () => {
  vi.stubGlobal("navigator", { platform: "Linux x86_64" });
  await act(async () => { await options.gate.current!("codex"); });
  inspectInstall.mockResolvedValueOnce({ ok: false, error: "probe" });
  await click("recheck");
  await act(async () => root.render(<TopBar distro="Linux" />));
  await act(async () => { expect(await options.gate.current!("claude")).toBe(false); });
  expect(listDistros).not.toHaveBeenCalled();
});

it("Windows 安装失败后切到已安装的 WSL，正常新建且顶栏仍能查看旧任务", async () => {
  await act(async () => { await options.gate.current!("claude"); });
  await click("start");
  await act(async () => complete({ ok: false, error: "failed" }));
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await act(async () => root.render(<TopBar distro="Linux" />));
  await act(async () => { expect(await options.gate.current!("claude")).toBe(false); });
  expect(inspectInstall).toHaveBeenLastCalledWith("Linux");
  expect(document.querySelector("[data-cf-install]")).toBeNull();
  await act(async () => rootEl.querySelector<HTMLButtonElement>('button[title^="Claude Code"]')!.click());
  expect(document.body.textContent).toContain("retry");
  expect(install).toHaveBeenCalledTimes(1);
});

it("后台 Windows 安装成功时保留后来选择的 WSL，原目标仍更新检测结果", async () => {
  await act(async () => { await options.gate.current!("claude"); });
  await click("start");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await act(async () => root.render(<TopBar distro="Linux" />));
  await act(async () => { expect(await options.gate.current!("claude")).toBe(false); });
  await act(async () => complete({ ok: true, inventory: { ...inventory, versions: { claude: "yes" } } }));
  expect(options.useEnvironment).not.toHaveBeenCalled();
  expect(document.querySelector("[data-cf-install]")).toBeNull();
  await act(async () => root.render(<TopBar />));
  await act(async () => { expect(options.gate.current!("claude")).toBe(false); });
});

it("切换到另一缺失目标时不重用原失败任务的安装参数", async () => {
  await act(async () => { await options.gate.current!("claude"); });
  await click("start");
  await act(async () => complete({ ok: false, error: "failed" }));
  await act(async () => root.render(<TopBar distro="Linux" />));
  inspectInstall.mockResolvedValueOnce({ ok: true, inventory: { platform: "wsl", distro: "Linux", versions: {} } });
  await act(async () => { expect(await options.gate.current!("claude")).toBe(true); });
  await click("start");
  expect(install).toHaveBeenLastCalledWith({ id: "claude", distro: "Linux", pwsh: false, git: false, node: false });
  await act(async () => complete({ ok: false, error: "cancelled" }));
});

it("打开 Windows 卡片和切换 WSL 只读名称，明确检测后才允许复用", async () => {
  await act(async () => { await options.gate.current!("claude"); });
  await click("recheck");
  expect(listDistros).not.toHaveBeenCalled();
  await click("WSL");
  expect(inspectInstall.mock.calls).toEqual([[""], [""]]);
  expect(document.body.textContent).toContain("Linux");
  await click("checkWsl");
  expect(inspectInstall).toHaveBeenLastCalledWith("Linux");
  expect(options.useEnvironment).not.toHaveBeenCalled();
  await click("use");
  expect(options.useEnvironment).toHaveBeenCalledWith("claude", { terminal: "wsl", distro: "Linux" });
  expect(install).not.toHaveBeenCalled();
});

it("多发行版不猜测 Ubuntu，选择时不启动，检测和安装只使用确认的目标", async () => {
  listDistros.mockResolvedValueOnce({ ok: true, distros: ["docker-desktop", "Ubuntu", "Debian"] });
  await act(async () => { await options.gate.current!("codex"); });
  await click("WSL");
  const select = document.querySelector<HTMLSelectElement>("[data-cf-install] select")!;
  expect(Array.from(select.options, option => option.value)).toEqual(["", "Ubuntu", "Debian"]);
  await click("checkWsl");
  await act(async () => { select.value = "Debian"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(inspectInstall.mock.calls).toEqual([[""]]);
  await click("checkWsl");
  await click("start");
  expect(inspectInstall.mock.calls).toEqual([[""], ["Debian"]]);
  expect(install).toHaveBeenCalledWith({ id: "codex", distro: "Debian", pwsh: false, node: false, git: false });
  await act(async () => complete({ ok: false, error: "cancelled" }));
  expect(inspectInstall.mock.calls).toEqual([[""], ["Debian"]]);
  expect(document.body.textContent).toContain("start");
  expect(options.useEnvironment).not.toHaveBeenCalled();
});

it("原发行版消失时不改用唯一候选或 Windows，刷新也不唤醒 WSL", async () => {
  await act(async () => root.render(<TopBar distro="Debian" />));
  await act(async () => { expect(await options.gate.current!("claude")).toBe(true); });
  expect(document.body.textContent).toContain("distroMissing");
  expect(document.querySelector<HTMLSelectElement>("[data-cf-install] select")?.value).toBe("");
  listDistros.mockResolvedValueOnce({ ok: true, distros: [] });
  await click("refreshDistros");
  await click("guide");
  expect(openExternalUrl).toHaveBeenCalledWith(expect.stringContaining("setup-wsl-codex.zh-CN.md"));
  expect(inspectInstall.mock.calls).toEqual([[""]]);
  expect(install).not.toHaveBeenCalled();
  expect(options.useEnvironment).not.toHaveBeenCalled();
});

it("切换已配置 WSL 的引擎不启动发行版，主动新建代理才检测指定环境", async () => {
  await act(async () => root.render(<TopBar distro="Linux" />));
  await act(async () => rootEl.querySelector<HTMLButtonElement>('button[title="providers:items.claude"]')!.click());
  expect(document.querySelector("[data-cf-install]")).toBeNull();
  expect(listDistros).not.toHaveBeenCalled();
  expect(inspectInstall.mock.calls).toEqual([[""]]);
  await act(async () => { expect(await options.gate.current!("claude")).toBe(false); });
  await act(async () => { expect(await options.gate.current!("claude")).toBe(false); });
  expect(inspectInstall.mock.calls).toEqual([[""], ["Linux"]]);
  expect(install).not.toHaveBeenCalled();
});

it("枚举发行版过程中换了引擎，旧请求不能继续启动或改写新卡片", async () => {
  await act(async () => root.render(<TopBar distro="Linux" />));
  let respond!: (value: Awaited<ReturnType<typeof listDistros>>) => void;
  listDistros.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  const stale = options.gate.current!("claude");
  await act(async () => { await options.gate.current!("codex"); });
  await act(async () => { respond({ ok: true, distros: ["Linux"] }); expect(await stale).toBe(true); });
  expect(inspectInstall.mock.calls).toEqual([[""]]);
  expect(document.querySelector("[data-cf-install]")?.textContent).toContain("Codex CLI");
});

it("失败后复检超时保留日志与重试，再次检测到已安装时不重复安装", async () => {
  await act(async () => { await options.gate.current!("codex"); });
  await click("start");
  await act(async () => progress({ id: "codex", item: "codex", progress: 40, log: "network failure" }));
  await act(async () => complete({ ok: false, error: "failed" }));
  inspectInstall.mockResolvedValueOnce({ ok: false, error: "probe" });
  await click("recheck");
  expect(document.querySelector("[data-cf-install] [role=alert]")?.textContent).toContain("errors.probe");
  expect(document.body.textContent).toContain("retry");
  await click("log");
  expect(document.body.textContent).toContain("network failure");
  inspectInstall.mockResolvedValueOnce({ ok: true, inventory: { ...inventory, versions: { codex: "yes" } } });
  await click("recheck");
  expect(document.body.textContent).toContain("ready");
  expect(install).toHaveBeenCalledTimes(1);
});

it("失败和多次重试都保留已完成的依赖、总进度和终端选择", async () => {
  await act(async () => { await options.gate.current!("codex"); });
  await click("start");
  const partial = { ...inventory, versions: { pwsh: "7" } };
  for (let retry = 0; retry < 2; retry++) {
    await act(async () => progress({ id: "codex", item: "codex", progress: 40, log: "" }));
    inspectInstall.mockResolvedValueOnce({ ok: true, inventory: partial });
    await act(async () => complete({ ok: false, error: "failed" }));
    expect(document.querySelector("[data-cf-install] li")?.textContent).toContain("PowerShell 7");
    expect(document.querySelectorAll("[data-cf-install] li .cf-install-pop")).toHaveLength(1);
    await click("retry");
    expect(rootEl.textContent).toContain("50%");
    expect(install).toHaveBeenLastCalledWith(expect.objectContaining({ pwsh: true }));
  }
  await act(async () => complete({ ok: true, inventory: { ...inventory, versions: { pwsh: "7", codex: "yes" } } }));
  expect(options.useEnvironment).toHaveBeenCalledWith("codex", expect.objectContaining({ terminal: "pwsh" }));
  expect(document.querySelectorAll(".cf-install-pop")).toHaveLength(2);
});

it("从新建入口关闭卡片后继续，完成提示沿用发起引擎和权限", async () => {
  await act(async () => { expect(options.gate.current!("codex", rootEl, true)).toBe(true); });
  expect(document.body.textContent).toContain("before");
  await act(async () => document.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
  await click("start");
  expect(install).toHaveBeenCalledWith({ id: "codex", distro: "", pwsh: false, git: false, node: false });
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await act(async () => progress({ id: "codex", item: "codex", progress: 42, log: "" }));
  expect(rootEl.textContent).toContain("42%");
  await act(async () => complete({ ok: true, inventory: { ...inventory, versions: { codex: "yes" } } }));
  await click("terminal:adminAgent");
  expect(options.newAgent).toHaveBeenCalledWith("codex", true);
  await act(async () => { expect(options.gate.current!("codex")).toBe(false); });
});
