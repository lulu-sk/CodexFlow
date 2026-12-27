// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACCOUNT_USAGE_REFRESH, notifyAccountChange } from "@/lib/providers/account-usage";
import { messageDialogs } from "@/lib/message-dialog";
import { ProviderSwitcher } from "@/components/topbar/provider-switcher";
import { DetachedAccountInstaller } from "@/features/engine-install/install-card";
import type { InstallOptions } from "@/features/engine-install/use-engine-install";
import { INSTALL_NAMES } from "../../../../electron/providers/installPlan";
import { AccountUsage } from "./account-usage";

// 用另一个窗口的入口投递换号消息，并检查接收方不会再次广播。
const channel = vi.hoisted(() => {
  const port = { postMessage: vi.fn(), onmessage: (_event: { data: string }) => {} };
  Object.defineProperty(window, "BroadcastChannel", { configurable: true, value: class { constructor() { return port; } } });
  return port;
});

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string, data?: { value?: string; runtime?: string }) => data?.value ?? data?.runtime ?? key, i18n: { language: "en" } }) }));

const current = { authMode: "chatgpt", email: "first@example.test" };
const target = { ...current, email: "second@example.test", status: "signed_in", id: "0123456789abcdef" };
const grokRuntime = { ok: true, runtimeId: "test-grok" };
const grokLogin = { ok: true, loginTicket: "test-ticket" };
const host = {
  providers: { accounts: vi.fn(), getUsageAuth: vi.fn(), inspectInstall: vi.fn(), install: vi.fn(), onInstallProgress: vi.fn() },
  wsl: { listDistros: vi.fn() },
  codex: { getAccountInfo: vi.fn(), getRateLimit: vi.fn(), getBackupUsage: vi.fn(), listAuthBackups: vi.fn(), applyAuthBackup: vi.fn(),
    beforeLogin: vi.fn(), inspectDaemon: vi.fn(), restartDaemon: vi.fn() },
  claude: { getUsage: vi.fn() },
  gemini: { getUsage: vi.fn() },
  antigravity: { keys: { list: vi.fn() }, getUsage: vi.fn() },
  grok: { getUsage: vi.fn() },
  utils: { openExternalConsole: vi.fn() },
};
let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", host);
  host.providers.getUsageAuth.mockResolvedValue({ ok: true, apiKey: false });
  host.providers.accounts.mockResolvedValue({ ok: true, current: null, items: [] });
  host.antigravity.keys.list.mockResolvedValue({ ok: true, state: { activeId: "" } });
  host.utils.openExternalConsole.mockResolvedValue({ ok: true });
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, info: current });
  host.codex.beforeLogin.mockResolvedValue({ ok: true });
  host.codex.inspectDaemon.mockResolvedValue({ ok: true, ticket: "test-confirmation", runtime: "TestLinux", terminals: ["Test tab"] });
  host.codex.restartDaemon.mockResolvedValue({ ok: true });
  host.codex.listAuthBackups.mockResolvedValue({ ok: true, items: [target] });
  host.codex.getBackupUsage.mockResolvedValue({ ok: true, snapshot: { primary: { usedPercent: 28 } } });
  host.codex.getRateLimit.mockResolvedValue({ ok: true, snapshot: { primary: { usedPercent: 100 } } });
  box = document.createElement("div");
  root = createRoot(box);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

/** 在真实面板里切换引擎，只替换宿主读写。 */
function render(initialProvider: string) {
  return act(async () => root.render(<AccountUsage initialProvider={initialProvider} environments={{}} theme="dark"
    recordEnabled={false} onRecordEnabledChange={vi.fn()} />));
}

/** 点击指定的引擎或操作按钮。 */
function click(key: string) {
  const button = Array.from(box.querySelectorAll("button")).find(b => b.textContent === key);
  expect(button, key).toBeDefined();
  return act(async () => button!.click());
}

/** 挂载真实顶栏和设置面板，用受控清单替代系统命令与实际安装。 */
async function renderWithInstaller({ id = "codex", distro, startupCmd }: { id?: string; distro?: string; startupCmd?: string } = {}) {
  const options: InstallOptions = { gate: { current: null }, useEnvironment: vi.fn(), newAgent: vi.fn(), openProxy: vi.fn(), proxy: "system" };
  const environments = { [id]: distro !== undefined ? { terminal: "wsl" as const, distro } : { terminal: "windows" as const } };
  await act(async () => root.render(<>
    <ProviderSwitcher activeId="terminal" onChange={vi.fn()} providers={[{ id, startupCmd }]} install={options} providerEnvs={environments} />
    <AccountUsage initialProvider={id} environments={environments} theme="dark" installGate={options.gate} openProxy={options.openProxy}
      recordEnabled={false} onRecordEnabledChange={vi.fn()} />
  </>));
  return options;
}

it.each(["codex", "claude", "gemini", "antigravity", "grok"] as const)("未安装 %s 只显示对应环境的安装卡片，不登录或读取额度", async id => {
  host.providers.inspectInstall.mockResolvedValue({ ok: true, inventory: { platform: "windows", distro: "", winget: true, versions: {} } });
  await renderWithInstaller({ id });
  expect(box.textContent).toContain("settings:accounts.experimentalNotice");
  const card = box.querySelector("[data-cf-install]");
  expect(card?.textContent).toContain(INSTALL_NAMES[id]);
  expect(card?.textContent).toContain("missing · Windows");
  expect(card?.textContent).toContain("start");
  expect(box.textContent?.includes("whyGemini")).toBe(id === "gemini");
  expect(box.textContent).not.toContain("settings:accounts.manage");
  expect(box.textContent).not.toContain("settings:accounts.open");
  for (const fn of [host.providers.getUsageAuth, host.codex.getAccountInfo, host.codex.getRateLimit, host.codex.listAuthBackups,
    host.claude.getUsage, host.gemini.getUsage, host.antigravity.keys.list, host.antigravity.getUsage, host.grok.getUsage,
    host.utils.openExternalConsole, host.providers.install]) expect(fn).not.toHaveBeenCalled();
});

it("安装和计费方式检测同时失败时，不绕过密钥判断开放登录", async () => {
  host.providers.inspectInstall.mockRejectedValue(new Error("probe"));
  host.providers.getUsageAuth.mockResolvedValue({ ok: false });
  await renderWithInstaller();
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(box.textContent).not.toContain("settings:accounts.open");
  expect(host.codex.getAccountInfo).not.toHaveBeenCalled();
  expect(host.codex.listAuthBackups).not.toHaveBeenCalled();
});

it.each([undefined, "custom-command"])("指定发行版移除后不在其他环境登录，恢复后可刷新列表（%s）", async startupCmd => {
  host.providers.inspectInstall.mockResolvedValueOnce({ ok: true, inventory: { platform: "windows", distro: "", versions: { grok: "yes" } } })
    .mockResolvedValueOnce({ ok: true, inventory: { platform: "wsl", distro: "Linux", versions: { grok: "yes" } } });
  host.wsl.listDistros.mockResolvedValueOnce({ ok: true, distros: ["Other"] }).mockResolvedValueOnce({ ok: true, distros: ["Linux"] });
  host.grok.getUsage.mockResolvedValue({ ok: false, error: "GROK_USAGE_AUTH_REQUIRED" });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, distro: "Linux", current: null, items: [] });
  await renderWithInstaller({ id: "grok", distro: "Linux", startupCmd });
  expect(box.textContent).toContain("distroMissing");
  expect(box.textContent).not.toContain("settings:accounts.open");
  expect(host.providers.inspectInstall.mock.calls).toEqual([[""]]);
  expect(host.grok.getUsage).not.toHaveBeenCalled();
  expect(host.providers.accounts).not.toHaveBeenCalled();
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
  await click("refreshDistros");
  expect(host.providers.inspectInstall.mock.calls).toEqual(startupCmd ? [[""]] : [[""], ["Linux"]]);
  expect(box.textContent).toContain("settings:accounts.open");
  expect(host.grok.getUsage).toHaveBeenCalledTimes(1);
  expect(host.providers.accounts).toHaveBeenCalledWith({ providerId: "grok", action: "list" });
});

it.each(["", "Linux"])("安装检测无法确认发行版时仍可在已核对的环境登录（%s）", async distro => {
  const resolved = distro || "DefaultLinux";
  host.providers.inspectInstall.mockResolvedValue({ ok: true, inventory: { platform: "windows", distro: "", versions: {} } });
  host.wsl.listDistros.mockResolvedValue({ ok: false, distros: [] });
  host.providers.getUsageAuth.mockResolvedValue({ ok: true, apiKey: false, distro: resolved });
  host.providers.accounts.mockResolvedValue({ ok: true, distro: resolved, items: [] });
  host.claude.getUsage.mockResolvedValue({ ok: false });
  await renderWithInstaller({ id: "claude", distro });
  expect(host.wsl.listDistros).toHaveBeenCalledTimes(distro ? 1 : 0);
  expect(box.textContent).not.toContain("distroMissing");
  await click("settings:accounts.open");
  expect(host.utils.openExternalConsole).toHaveBeenCalledWith(expect.objectContaining({ providerId: "claude", distro: resolved }));
});

it.each(["claude", "gemini", "antigravity"] as const)("%s 无法确认默认 WSL 发行版时不查额度也不开放登录", async id => {
  host.providers.inspectInstall.mockRejectedValue(new Error("probe"));
  await renderWithInstaller({ id, distro: "" });
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(box.textContent).not.toContain("settings:accounts.open");
  expect(host[id].getUsage).not.toHaveBeenCalled();
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
});

it.each(["claude", "gemini", "antigravity"] as const)("%s 选择历史账号时提交所见的默认发行版，主进程拒绝后不显示登录成功", async id => {
  const distro = "LinuxA";
  host.providers.inspectInstall.mockRejectedValue(new Error("probe"));
  host.providers.getUsageAuth.mockResolvedValue({ ok: true, apiKey: false, distro, runtimeId: "observed" });
  host[id].getUsage.mockResolvedValue({ ok: true, distro, snapshot: officialUsage(id, current.email) });
  host.providers.accounts.mockResolvedValue({ ok: true, distro, items: [{ id: "other", email: target.email, snapshot: officialUsage(id, target.email) }] });
  await renderWithInstaller({ id, distro: "" });
  expect(box.textContent).toContain(distro);
  host.utils.openExternalConsole.mockResolvedValueOnce({ ok: false });
  await click("settings:accounts.signInAs");
  expect(host.utils.openExternalConsole).toHaveBeenCalledWith(expect.objectContaining({ providerId: id, loginHint: target.email, distro, runtimeId: "observed" }));
  expect(box.textContent).toContain("settings:accounts.failed");
  expect(box.textContent).not.toContain("settings:accounts.opened");
});

it("目标 WSL 缺少 Codex 时只展示安装清单，安装后回到账户且不切换环境或新建代理", async () => {
  const inventory = { platform: "wsl", distro: "Linux", wslVersion: "2", versions: {} };
  host.wsl.listDistros.mockResolvedValue({ ok: true, distros: ["Linux"] });
  host.providers.inspectInstall.mockResolvedValueOnce({ ok: true, inventory: { platform: "windows", distro: "", versions: { codex: "yes" } } })
    .mockResolvedValueOnce({ ok: true, inventory });
  host.providers.install.mockResolvedValue({ ok: true, inventory: { ...inventory, versions: { codex: "yes" } } });
  const options = await renderWithInstaller({ distro: "linux" });
  expect(host.providers.inspectInstall.mock.calls).toEqual([[""], ["Linux"]]);
  expect(box.querySelector("[data-cf-install]")?.textContent).toContain("missing · WSL · Linux");
  expect(box.querySelector('[role="radiogroup"]')).toBeNull();
  expect(box.textContent).not.toContain("settings:accounts.open");
  for (const fn of [host.providers.getUsageAuth, host.codex.getAccountInfo, host.codex.getRateLimit, host.codex.listAuthBackups,
    host.utils.openExternalConsole, host.providers.install]) expect(fn).not.toHaveBeenCalled();
  await click("start");
  expect(host.providers.install).toHaveBeenCalledWith(expect.objectContaining({ id: "codex", distro: "Linux" }));
  expect(box.querySelector("[data-cf-install]")).toBeNull();
  expect(host.codex.getAccountInfo).toHaveBeenCalledTimes(1);
  expect(host.codex.getRateLimit).toHaveBeenCalledTimes(1);
  expect(host.providers.getUsageAuth).toHaveBeenCalledWith("codex", "settings");
  expect(host.codex.getAccountInfo).toHaveBeenCalledWith("settings");
  expect(host.codex.getRateLimit).toHaveBeenCalledWith("settings");
  expect(options.useEnvironment).not.toHaveBeenCalled();
  expect(options.newAgent).not.toHaveBeenCalled();
});

it("分离窗口进入账号页才检测，未安装时复用卡片，安装后显示本机身份", async () => {
  const gate: InstallOptions["gate"] = { current: null };
  const envs = { codex: { terminal: "wsl" as const, distro: "OldLinux" } };
  const installer = <DetachedAccountInstaller providers={[]} envs={envs} themeMode="dark" gate={gate} proxy="direct" />;
  const inventory = { platform: "native", distro: "", versions: {} };
  host.providers.inspectInstall.mockResolvedValue({ ok: true, inventory });
  host.providers.install.mockResolvedValue({ ok: true, inventory: { ...inventory, versions: { codex: "yes" } } });
  await act(async () => root.render(installer));
  expect(host.providers.inspectInstall).not.toHaveBeenCalled();
  expect(gate.current?.("codex")).toBe(false);
  await act(async () => root.render(<>{installer}<AccountUsage initialProvider="codex" environments={envs} theme="dark"
    installGate={gate} openProxy={vi.fn()} recordEnabled={false} onRecordEnabledChange={vi.fn()} /></>));
  expect(host.providers.inspectInstall.mock.calls).toEqual([[""]]);
  expect(box.querySelector("[data-cf-install]")?.textContent).toContain("missing · local");
  expect(host.providers.getUsageAuth).not.toHaveBeenCalled();
  expect(box.textContent).not.toContain("settings:accounts.open");
  await click("start");
  expect(host.providers.install).toHaveBeenCalledWith(expect.objectContaining({ id: "codex", distro: "" }));
  expect(box.textContent).toContain(current.email);
  expect(box.textContent).toContain("install:local");
  expect(box.textContent).not.toContain("OldLinux");
});

it("非 Windows 本机忽略旧 WSL 偏好，外部安装后可重新检测", async () => {
  const inventory = { platform: "native", distro: "", versions: {} };
  host.providers.inspectInstall.mockResolvedValueOnce({ ok: true, inventory })
    .mockResolvedValueOnce({ ok: true, inventory: { ...inventory, versions: { codex: "yes" } } });
  await renderWithInstaller({ distro: "Linux" });
  expect(host.wsl.listDistros).not.toHaveBeenCalled();
  expect(host.codex.getAccountInfo).not.toHaveBeenCalled();
  await click("recheck");
  expect(host.providers.inspectInstall.mock.calls).toEqual([[""], [""]]);
  expect(host.codex.getAccountInfo).toHaveBeenCalledTimes(1);
  expect(box.textContent).toContain("install:local");
  expect(box.textContent).not.toContain("Linux");
  expect(host.providers.install).not.toHaveBeenCalled();
});

it("自定义启动命令不按默认可执行文件判断缺失，密钥模式仍隐藏登录", async () => {
  host.providers.inspectInstall.mockResolvedValue({ ok: true, inventory: { platform: "windows", distro: "", versions: {} } });
  host.providers.getUsageAuth.mockResolvedValue({ ok: true, apiKey: true });
  await renderWithInstaller({ startupCmd: "custom-command" });
  expect(box.querySelector("[data-cf-install]")).toBeNull();
  expect(box.textContent).toContain("common:apiKeyMode");
  expect(box.textContent).not.toContain("settings:accounts.open");
  expect(host.codex.getAccountInfo).not.toHaveBeenCalled();
});

it("安装检测失败且无法读取 Codex 身份时，仍可手动登录，不读额度与备份", async () => {
  host.providers.inspectInstall.mockRejectedValue(new Error("probe"));
  host.codex.getAccountInfo.mockRejectedValue(new Error("offline"));
  await renderWithInstaller();
  expect(box.querySelector("[data-cf-install]")).toBeNull();
  expect(host.codex.getRateLimit).not.toHaveBeenCalled();
  expect(host.codex.listAuthBackups).not.toHaveBeenCalled();
  await click("settings:accounts.open");
  expect(host.utils.openExternalConsole).toHaveBeenCalledWith({ providerId: "codex", startupCmd: "codex login", source: "accountLogin" });
});

it("五引擎密钥模式都隐藏订阅操作，独立密钥档案优先于环境探测", async () => {
  host.providers.getUsageAuth.mockResolvedValue({ ok: true, apiKey: true });
  host.antigravity.keys.list.mockResolvedValue({ ok: true, state: { activeId: "example" } });
  host.grok.getUsage.mockResolvedValue({ ok: true, apiKey: true });
  await render("codex");
  for (const id of ["codex", "claude", "gemini", "antigravity", "grok"]) {
    await click("providers:items." + id);
    expect(box.textContent).toContain("common:apiKeyMode");
    expect(box.textContent).not.toContain("whyGemini");
    expect(box.textContent).not.toContain("settings:accounts.manage");
  }
  expect(host.providers.getUsageAuth.mock.calls).toEqual([["codex", "settings"], ["claude", "settings"], ["gemini", "settings"]]);
  for (const fn of [host.codex.getAccountInfo, host.codex.getRateLimit, host.codex.listAuthBackups,
    host.claude.getUsage, host.gemini.getUsage, host.antigravity.getUsage, host.utils.openExternalConsole,
    host.codex.inspectDaemon, host.codex.restartDaemon, host.codex.beforeLogin])
    expect(fn).not.toHaveBeenCalled();
  expect(host.grok.getUsage).toHaveBeenCalledTimes(1);
  expect(host.providers.accounts).not.toHaveBeenCalled();
  expect(host.codex.getBackupUsage).not.toHaveBeenCalled();
});

it("探测失败不打开登录入口，手动刷新后按当前引擎读数，旧响应不覆盖新结果", async () => {
  host.providers.getUsageAuth.mockResolvedValueOnce({ ok: false });
  let resolve!: (value: unknown) => void;
  host.claude.getUsage.mockReturnValue(new Promise(done => { resolve = done; }));
  host.gemini.getUsage.mockResolvedValue({ ok: true, snapshot: { providerId: "gemini", buckets: [
    { modelId: "Pro", remainingFraction: 0 }, { modelId: "Flash", remainingFraction: 0.002 },
  ] } });
  await render("claude");
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(host.claude.getUsage).not.toHaveBeenCalled();
  expect(host.gemini.getUsage).not.toHaveBeenCalled();
  await click("common:refresh");
  await click("providers:items.gemini");
  await act(async () => resolve({ ok: false, error: "429" }));
  expect(box.textContent).toContain("settings:accounts.status.partial");
  expect(box.textContent).toContain("<1%");
  expect(host.codex.getAccountInfo).not.toHaveBeenCalled();
});

it.each([["claude", "claude auth login"], ["gemini", "gemini"], ["antigravity", "agy login"], ["grok", "grok login"]] as const)(
  "%s 登录只在主动点击后打开，返回后需重新核对", async (id, startupCmd) => {
    host[id].getUsage.mockResolvedValue({ ok: false, error: "429" });
    if (id === "grok") host.providers.accounts.mockResolvedValue({ ...grokRuntime, current: "a", items: [] });
    await render(id);
    expect(box.textContent).toContain("settings:accounts.status.limited");
    expect(box.textContent?.includes("install:whyGemini")).toBe(id === "gemini");
    expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
    if (id === "grok") host.providers.accounts.mockResolvedValueOnce(grokLogin);
    await click("settings:accounts.open");
    expect(host.utils.openExternalConsole.mock.calls).toEqual([[{ providerId: id, startupCmd, source: "accountLogin",
      ...(id === "grok" ? { loginTicket: grokLogin.loginTicket } : {}) }]]);
    expect(box.textContent).toContain("settings:accounts.opened");
    expect(box.textContent).not.toContain("settings:accounts.changed");
    const refresh = vi.fn();
    window.addEventListener(ACCOUNT_USAGE_REFRESH, refresh, { once: true });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(refresh.mock.calls[0][0].detail).toEqual({ providerId: id });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(channel.postMessage.mock.calls).toEqual([[id]]);
    expect(host[id].getUsage).toHaveBeenCalledTimes(2);
  });

it("另一窗口换号时只刷新对应引擎，旧请求不能回填或重复广播", async () => {
  let resolve!: (value: unknown) => void;
  host.gemini.getUsage.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render("gemini");
  await act(async () => channel.onmessage({ data: "claude" }));
  expect(host.gemini.getUsage).toHaveBeenCalledTimes(1);
  host.gemini.getUsage.mockResolvedValueOnce({ ok: true, snapshot: { providerId: "gemini", accountEmail: target.email, buckets: [] } });
  await act(async () => channel.onmessage({ data: "gemini" }));
  await act(async () => resolve({ ok: true, snapshot: { providerId: "gemini", accountEmail: current.email, buckets: [] } }));
  expect(box.textContent).toContain(target.email);
  expect(box.textContent).not.toContain(current.email);
  expect(channel.postMessage).not.toHaveBeenCalled();
});

it("离开引擎后，延迟返回的鉴权结果不能再启动额度查询", async () => {
  let resolve!: (value: unknown) => void;
  host.providers.getUsageAuth.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render("gemini");
  await click("providers:items.codex");
  await act(async () => resolve({ ok: true, apiKey: false }));
  expect(host.gemini.getUsage).not.toHaveBeenCalled();
  expect(host.codex.getAccountInfo).toHaveBeenCalledTimes(1);
});

it("Codex 获取额度期间同邮箱已切换工作区时不展示错配读数", async () => {
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, info: { ...current, accountId: "first" } });
  host.codex.getRateLimit.mockResolvedValue({ ok: true, info: { ...current, accountId: "second" }, snapshot: { primary: { usedPercent: 22 } } });
  await render("codex");
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(box.textContent).not.toContain("78%");
  expect(host.codex.listAuthBackups).not.toHaveBeenCalled();
});

it.each(["account", "usage"])("Codex 查询 %s 期间登录目录变化，即使邮箱一致也不能组合显示", async stage => {
  host.providers.getUsageAuth.mockResolvedValue({ ok: true, apiKey: false, runtimeId: "first" });
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, runtimeId: stage === "account" ? "other" : "first", info: current });
  host.codex.getRateLimit.mockResolvedValue({ ok: true, runtimeId: "other", info: current, snapshot: { primary: { usedPercent: 12 } } });
  await render("codex");
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(box.textContent).not.toContain("88%");
  expect(host.codex.getRateLimit).toHaveBeenCalledTimes(stage === "account" ? 0 : 1);
  expect(host.codex.listAuthBackups).not.toHaveBeenCalled();
});

it("Codex 登录前提交原目录，其他目录的新账号不能确认此次登录", async () => {
  host.providers.getUsageAuth.mockResolvedValueOnce({ ok: true, apiKey: false, runtimeId: "first" })
    .mockResolvedValue({ ok: true, apiKey: false, runtimeId: "second" });
  host.codex.getAccountInfo.mockResolvedValueOnce({ ok: true, runtimeId: "first", info: current })
    .mockResolvedValue({ ok: true, runtimeId: "second", info: target });
  await render("codex");
  await click("settings:accounts.open");
  expect(host.codex.beforeLogin).toHaveBeenCalledWith({ expected: current, runtimeId: "first" });
  await click("settings:accounts.check");
  expect(box.textContent).not.toContain("settings:accounts.changed");
  expect(box.textContent).not.toContain("settings:accounts.check");
  expect(host.codex.inspectDaemon).not.toHaveBeenCalled();
  expect(channel.postMessage).not.toHaveBeenCalled();
});

it("Codex 仅能读取本地身份时保留备份和登录入口，不查询当前额度或确认已登录", async () => {
  const recovery = { ...current, userId: "user", accountId: "workspace", plan: null };
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, runtimeId: "first", recovery });
  host.codex.applyAuthBackup.mockResolvedValue({ ok: false });
  await render("codex");
  expect(box.textContent).toContain("settings:accounts.status.refreshFailed");
  expect(box.textContent).not.toContain("settings:accounts.status.signedOut");
  expect(box.textContent).toContain(target.email);
  await click("settings:codexAccount.switch.switch");
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(host.codex.applyAuthBackup).toHaveBeenCalledWith({ id: target.id, expected: recovery, runtimeId: "first" });
  await click("settings:accounts.open");
  expect(host.codex.beforeLogin).toHaveBeenCalledWith({ expected: recovery, runtimeId: "first" });
  await click("settings:accounts.check");
  expect(host.codex.getRateLimit).not.toHaveBeenCalled();
  expect(host.codex.inspectDaemon).not.toHaveBeenCalled();
  expect(channel.postMessage).not.toHaveBeenCalled();
});

it("Codex 已退出时仍携带读取身份时的目录标识提交恢复", async () => {
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, runtimeId: "first", info: { authMode: null } });
  host.codex.applyAuthBackup.mockResolvedValue({ ok: false });
  await render("codex");
  await click("settings:codexAccount.switch.switch");
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(host.codex.applyAuthBackup).toHaveBeenCalledWith({ id: target.id, expected: null, runtimeId: "first" });
  expect(channel.postMessage).not.toHaveBeenCalled();
});

it("Codex 切换后重新读取身份和额度，页面保留确认结果", async () => {
  host.codex.applyAuthBackup.mockResolvedValue({ ok: true });
  await render("codex");
  expect(box.textContent).toContain("settings:accounts.status.exhausted");
  expect(box.querySelector('[data-active="true"]')?.textContent).toContain("0%");
  expect(box.querySelector('[data-active="false"]')?.textContent).toContain("72%");
  await click("settings:codexAccount.switch.switch");
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, info: target });
  host.codex.getRateLimit.mockResolvedValue({ ok: true, snapshot: { primary: { usedPercent: 15 } } });
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(box.textContent).toContain(target.email);
  expect(box.textContent).not.toContain(current.email);
  expect(box.textContent).toContain("85%");
  expect(box.textContent).toContain("settings:codexAccount.switch.switchSuccess");
  expect(host.codex.getAccountInfo).toHaveBeenCalledTimes(2);
  expect(host.codex.inspectDaemon).toHaveBeenCalledTimes(1);
  expect(host.codex.restartDaemon).not.toHaveBeenCalled();
  expect(box.textContent).toContain("settings:accounts.daemon.running");
  await click("settings:accounts.daemon.restart");
  expect(messageDialogs.current()?.message).toContain("Test tab");
  await act(async () => messageDialogs.finish(messageDialogs.current()!, false));
  expect(host.codex.restartDaemon).not.toHaveBeenCalled();
  expect(box.textContent).toContain("settings:accounts.daemon.running");
  await click("settings:accounts.daemon.restart");
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(host.codex.restartDaemon.mock.calls).toEqual([["test-confirmation"]]);
  expect(box.textContent).toContain("settings:accounts.daemon.restarted");
});

it("Codex 登录生效后自动更新当前账号和旧账号，即使打开终端的回执较晚", async () => {
  await render("codex");
  let opened!: (value: { ok: true }) => void;
  host.utils.openExternalConsole.mockReturnValueOnce(new Promise(resolve => { opened = resolve; }));
  await click("settings:accounts.open");
  expect(box.textContent).toContain("settings:accounts.opening");
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, info: target });
  host.codex.listAuthBackups.mockResolvedValue({ ok: true, items: [{ ...current, status: "signed_in", id: "fedcba9876543210" }] });
  host.codex.getRateLimit.mockResolvedValue({ ok: true, snapshot: { primary: { usedPercent: 15 } } });
  await act(async () => notifyAccountChange("codex", "settings-switch"));
  await act(async () => opened({ ok: true }));
  expect(box.querySelector('[data-active="true"]')?.textContent).toContain(target.email);
  expect(box.querySelector('[data-active="false"]')?.textContent).toContain(current.email);
  expect(box.textContent).toContain("85%");
  expect(box.textContent).not.toContain("settings:accounts.check");
  expect(host.codex.inspectDaemon).toHaveBeenCalledOnce();
});

it("暂不重启并离开后，回到同一账号页仍可核对后台，不能自动重启", async () => {
  host.codex.getAccountInfo.mockResolvedValue({ ok: true, info: current, runtimeId: "first", checkDaemon: true });
  host.gemini.getUsage.mockResolvedValue({ ok: false });
  await render("codex");
  await click("settings:accounts.daemon.restart");
  await act(async () => messageDialogs.finish(messageDialogs.current()!, false));
  await click("providers:items.gemini");
  expect(box.textContent).not.toContain("settings:accounts.daemon.running");
  await click("providers:items.codex");
  expect(host.codex.inspectDaemon).toHaveBeenCalledTimes(2);
  expect(host.codex.inspectDaemon).toHaveBeenLastCalledWith("first");
  expect(host.codex.restartDaemon).not.toHaveBeenCalled();
  expect(box.textContent).toContain("settings:accounts.daemon.running");
});

it("官方登录后仅重读一次，邮箱不变时不宣称切换成功", async () => {
  await render("codex");
  await click("settings:accounts.open");
  expect(host.codex.beforeLogin).toHaveBeenCalledWith({ expected: current });
  expect(host.codex.inspectDaemon).not.toHaveBeenCalled();
  await click("settings:accounts.check");
  expect(host.codex.getAccountInfo).toHaveBeenCalledTimes(2);
  expect(box.textContent).toContain("settings:accounts.same");
  expect(host.codex.inspectDaemon).toHaveBeenCalledTimes(1);
});

it("官方登录前无法保护当前凭据时保留原登录，不启动外部窗口", async () => {
  host.codex.beforeLogin.mockResolvedValue({ ok: false, error: "保存当前账号失败" });
  await render("codex");
  await click("settings:accounts.open");
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
  expect(box.textContent).toContain("settings:codexAccount.switch.preserveFailed");
});

it("仅在明确退出时允许从备份恢复，后台状态未知或重启失败时保留提醒", async () => {
  host.codex.getAccountInfo.mockResolvedValueOnce({ ok: true, info: { authMode: null } });
  host.codex.applyAuthBackup.mockResolvedValue({ ok: true });
  host.codex.inspectDaemon.mockResolvedValueOnce({ ok: false });
  host.codex.restartDaemon.mockResolvedValue({ ok: false });
  await render("codex");
  await click("settings:codexAccount.switch.switch");
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(host.codex.applyAuthBackup).toHaveBeenCalledWith({ id: target.id, expected: null });
  expect(box.textContent).toContain("settings:accounts.daemon.unknown");
  await click("settings:accounts.daemon.retry");
  await click("settings:accounts.daemon.restart");
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(box.textContent).toContain("settings:accounts.daemon.failed");
  expect(box.textContent).not.toContain("settings:accounts.daemon.restarted");
});

/** 各引擎用真实的额度结构返回邮箱，避免把无效响应当成身份核验。 */
function officialUsage(providerId: "gemini" | "claude" | "antigravity", accountEmail?: string) {
  const details = { providerId, accountEmail, collectedAt: Date.now() };
  const win = { remainingPercent: 73, usedPercent: 27 };
  if (providerId === "claude") return { ...details, source: "oauth-api", windows: { fiveHour: win, sevenDay: win } };
  if (providerId === "gemini") return { ...details, buckets: [{ remainingFraction: 0.73 }] };
  return { ...details, source: "agy-cli", rawSource: "user-status", windows: [{ ...win, usageKnown: true, label: "Model" }] };
}

it.each(["claude", "gemini"] as const)("%s 鉴权、额度和历史来自不同默认发行版时不混合展示，刷新后可恢复", async id => {
  const usage = { ok: true, distro: "LinuxA", snapshot: officialUsage(id, current.email) };
  host.providers.getUsageAuth.mockResolvedValue({ ok: true, apiKey: false, distro: "LinuxA" });
  host[id].getUsage.mockResolvedValueOnce({ ...usage, distro: "LinuxB" }).mockResolvedValue(usage);
  const list = { ok: true, distro: "LinuxB", items: [{ id: "two", email: target.email, snapshot: officialUsage(id, target.email) }] };
  host.providers.accounts.mockResolvedValueOnce(list).mockResolvedValue({ ...list, distro: "linuxa" });
  await render(id);
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(host.providers.accounts).not.toHaveBeenCalled();
  await click("common:refresh");
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(box.querySelectorAll(".quota-row")).toHaveLength(0);
  expect(box.textContent).not.toContain("settings:accounts.open");
  await click("common:refresh");
  expect(box.querySelectorAll(".quota-row")).toHaveLength(2);
});

it("在其他发行版完成登录，不据此确认原发行版换号成功", async () => {
  host.providers.getUsageAuth.mockResolvedValueOnce({ ok: true, apiKey: false, distro: "LinuxA" })
    .mockResolvedValue({ ok: true, apiKey: false, distro: "LinuxB" });
  host.claude.getUsage.mockResolvedValueOnce({ ok: true, distro: "LinuxA", snapshot: officialUsage("claude", current.email) })
    .mockResolvedValue({ ok: true, distro: "LinuxB", snapshot: officialUsage("claude", target.email) });
  host.providers.accounts.mockResolvedValueOnce({ ok: true, distro: "LinuxA", items: [] })
    .mockResolvedValue({ ok: true, distro: "LinuxB", items: [] });
  await render("claude");
  await click("settings:accounts.open");
  await click("settings:accounts.check");
  expect(box.textContent).toContain(target.email);
  expect(box.textContent).not.toContain("settings:accounts.changed");
});

it("Antigravity 的本机服务可能属于其他账号，不能按邮箱变化断言已换号", async () => {
  host.antigravity.getUsage.mockResolvedValueOnce({ ok: true, snapshot: officialUsage("antigravity", current.email) })
    .mockResolvedValueOnce({ ok: true, snapshot: officialUsage("antigravity", target.email) });
  await render("antigravity");
  await click("settings:accounts.open");
  await click("settings:accounts.check");
  expect(box.querySelector('[data-active="true"]')?.textContent).toContain(target.email);
  expect(box.textContent).toContain("settings:accounts.verify");
  expect(box.textContent).not.toContain("settings:accounts.changed");
  expect(host.codex.inspectDaemon).not.toHaveBeenCalled();
});

it.each(["gemini", "claude", "antigravity"] as const)("%s 官方登录遇限流、缺邮箱或选错账号时保留目标，允许继续核对", async id => {
  const snapshot = officialUsage(id, target.email);
  const first = officialUsage(id, current.email);
  host[id].getUsage.mockResolvedValueOnce({ ok: true, snapshot: first })
    .mockResolvedValueOnce({ ok: false, error: "429" })
    .mockResolvedValueOnce({ ok: true, snapshot: officialUsage(id) })
    .mockResolvedValueOnce({ ok: true, snapshot: officialUsage(id, "unrelated@example.test") })
    .mockResolvedValueOnce({ ok: true, snapshot: officialUsage(id, " SECOND@example.test ") });
  host.providers.accounts.mockResolvedValue({ ok: true, items: [
    { id: "one", email: current.email, snapshot: first }, { id: "two", email: target.email, snapshot, observedAt: snapshot.collectedAt },
  ] });
  await render(id);
  expect(box.querySelectorAll(".quota-row")).toHaveLength(2);
  const other = box.querySelector('[data-active="false"]')!;
  expect(other.textContent).toContain(target.email);
  expect(other.textContent).toContain("73%");
  expect(other.textContent).toContain("accounts.observed");
  await click("settings:accounts.signInAs");
  expect(host.utils.openExternalConsole).toHaveBeenCalledWith(expect.objectContaining({ loginHint: target.email, providerId: id }));
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.status.limited");
  expect(box.textContent).not.toContain("settings:accounts.opened");
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.verify");
  await click("settings:accounts.check");
  expect(box.textContent).toContain(id === "antigravity" ? "settings:accounts.verify" : "settings:accounts.mismatch");
  expect(box.textContent).toContain("settings:accounts.target");
  expect(box.textContent).not.toContain("settings:accounts.changed");
  await click("settings:accounts.check");
  expect(box.textContent).toContain(id === "antigravity" ? "settings:accounts.verify" : "settings:accounts.matched");
  expect(box.textContent).not.toContain("settings:accounts.target");
  expect(box.textContent).toContain("common:refresh");
  expect(host.utils.openExternalConsole).toHaveBeenCalledTimes(1);
  expect(host.providers.accounts.mock.calls.every(([request]) => request.action === "list")).toBe(true);
});

it("官方登录提早刷新或无法读取身份后，仍与最初的邮箱比较", async () => {
  host.claude.getUsage.mockResolvedValue({ ok: true, snapshot: officialUsage("claude", current.email) });
  await render("claude");
  await click("settings:accounts.open");
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.same");
  host.providers.getUsageAuth.mockResolvedValueOnce({ ok: false });
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.unavailable");
  host.claude.getUsage.mockResolvedValue({ ok: true, snapshot: officialUsage("claude", target.email) });
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.changed");
  expect(box.textContent).toContain("common:refresh");
});

it("核对期间改用密钥时终止待核对状态，不再读订阅或沿用原登录目标", async () => {
  host.claude.getUsage.mockResolvedValue({ ok: true, snapshot: officialUsage("claude", current.email) });
  host.providers.accounts.mockResolvedValue({ ok: true, items: [{ id: "two", email: target.email, snapshot: officialUsage("claude", target.email) }] });
  await render("claude");
  await click("settings:accounts.signInAs");
  host.providers.accounts.mockClear();
  host.providers.getUsageAuth.mockResolvedValueOnce({ ok: true, apiKey: true });
  await click("settings:accounts.check");
  expect(box.textContent).toContain("common:apiKeyMode");
  expect(host.claude.getUsage).toHaveBeenCalledTimes(1);
  expect(host.providers.accounts).not.toHaveBeenCalled();
  await click("common:refresh");
  expect(box.textContent).not.toContain("settings:accounts.target");
  expect(box.textContent).not.toContain("settings:accounts.mismatch");
});

it.each(["claude", "gemini", "antigravity", "grok"] as const)("%s 换号后列表慢到、刷新和切回引擎都不挪行", async id => {
  const win = { remainingPercent: 70 };
  const snapshot = { providerId: id, source: id === "grok" ? "billing-api" : "oauth-api", quota: { usedPercent: 30 },
    windows: id === "claude" ? { fiveHour: win, sevenDay: win } : [], buckets: [] };
  const first = { id: "a", email: current.email };
  const second = { id: "b", email: target.email };
  const runtime = id === "grok" ? grokRuntime : { ok: true };
  host[id].getUsage.mockResolvedValue({ ...runtime, snapshot: { ...snapshot, accountEmail: first.email } });
  host.providers.accounts.mockResolvedValue({ ...runtime, current: first.id, items: [second] });
  await render(id);
  const rows = Array.from(box.querySelectorAll('[role="listitem"]'));
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain(first.email);
  let finish!: (value: unknown) => void;
  host[id].getUsage.mockResolvedValue({ ...runtime, snapshot: { ...snapshot, accountEmail: second.email } });
  host.providers.accounts.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click("common:refresh");
  expect(box.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  expect(box.querySelector('[data-active="true"]')).toBeNull();
  expect(rows[0].textContent).toContain(first.email);
  expect(rows[1].textContent).toContain(second.email);
  const next = { ...runtime, current: second.id, items: [first] };
  host.providers.accounts.mockResolvedValue(next);
  await act(async () => finish(next));
  expect(box.querySelector('[data-active="true"]:nth-child(2)')).toBe(rows[1]);
  expect(rows[0].textContent).toContain(first.email);
  await click("common:refresh");
  expect(box.querySelector('[data-active="true"]:nth-child(2)')).toBe(rows[1]);
  await click("providers:items.codex");
  await click("providers:items." + id);
  expect(box.querySelector('[role="listitem"]')?.textContent).toContain(first.email);
  expect(box.querySelector('[data-active="true"]')?.textContent).toContain(second.email);
});

it.each([null, "b"])("Grok 读取列表前已退出或切到同邮箱其他账号时隐藏旧额度（%s）", async active => {
  const snapshot = { providerId: "grok", source: "billing-api", accountId: "a", accountEmail: current.email, quota: { usedPercent: 20 } };
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, current: active, currentEmail: active && current.email, items: [] });
  await render("grok");
  expect(box.textContent).toContain("settings:accounts.listFailed");
  expect(box.textContent).not.toContain("80%");
  expect(box.textContent).not.toContain(current.email);
  await click("settings:accounts.open");
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
});

it("Grok 同邮箱的两个账号按编号保持行序", async () => {
  const snapshot = { providerId: "grok", source: "billing-api", accountEmail: current.email, quota: { usedPercent: 20 } };
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot });
  host.providers.accounts.mockResolvedValueOnce({ ...grokRuntime, current: "a", items: [{ id: "b", email: current.email }] })
    .mockResolvedValueOnce({ ...grokRuntime, current: "b", items: [{ id: "a", email: current.email }] });
  await render("grok");
  const rows = box.querySelectorAll('[role="listitem"]');
  expect(rows).toHaveLength(2);
  expect(rows[0].getAttribute("data-active")).toBe("true");
  await click("common:refresh");
  expect(box.querySelector('[data-active="true"]:nth-child(2)')).toBe(rows[1]);
});

it.each([undefined, "other"])("Grok 额度与账号列表来源不一致或缺失时不允许登录（%s）", async runtimeId => {
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot: { providerId: "grok", source: "billing-api", quota: { usedPercent: 20 } } });
  host.providers.accounts.mockResolvedValue({ ok: true, runtimeId, current: "a", items: [] });
  await render("grok");
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(box.textContent).not.toContain("settings:accounts.open");
  expect(box.textContent).not.toContain("80%");
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
});

it.each([
  ["Claude 用量信息不可用，请先在当前运行环境登录 Claude Code", "settings:accounts.status.signedOut"],
  ["Claude 登录凭据已过期，请先在当前运行环境重新登录 Claude Code", "settings:accounts.expired"],
  ["Claude 用量请求失败：HTTP 429", "settings:accounts.status.limited"],
])("账号页显示 Claude 的实际错误 %s", async (error, status) => {
  host.claude.getUsage.mockResolvedValue({ ok: false, error });
  await render("claude");
  expect(box.textContent).toContain(status);
  if (!error.includes("429")) expect(box.textContent).not.toContain("settings:accounts.current");
});

it("Grok 未登录也必须在列表对应的环境完成备份确认，缺少票据或拒绝启动都不显示已打开", async () => {
  host.grok.getUsage.mockResolvedValue({ ok: false, error: "GROK_USAGE_AUTH_REQUIRED" });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, current: null, items: [] });
  await render("grok");
  host.providers.accounts.mockResolvedValueOnce({ ok: true });
  await click("settings:accounts.open");
  expect(host.providers.accounts).toHaveBeenCalledWith({ providerId: "grok", action: "beforeLogin", expected: null, runtimeId: grokRuntime.runtimeId });
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
  expect(box.textContent).toContain("settings:codexAccount.switch.preserveFailed");
  host.providers.accounts.mockResolvedValueOnce(grokLogin);
  host.utils.openExternalConsole.mockResolvedValueOnce({ ok: false });
  await click("settings:accounts.open");
  expect(host.utils.openExternalConsole).toHaveBeenCalledWith(expect.objectContaining({ loginTicket: grokLogin.loginTicket }));
  expect(box.textContent).toContain("settings:accounts.failed");
  expect(box.textContent).not.toContain("settings:accounts.opened");
  expect(box.textContent).not.toContain("settings:accounts.check");
});

it("Grok 备份期间切换设置页的引擎，迟到的票据不能再打开终端", async () => {
  host.grok.getUsage.mockResolvedValue({ ok: false, error: "GROK_USAGE_AUTH_REQUIRED" });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, current: null, items: [] });
  await render("grok");
  let finish!: (value: unknown) => void;
  host.providers.accounts.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click("settings:accounts.open");
  await click("providers:items.codex");
  await act(async () => finish(grokLogin));
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
});

it.each(["grok-cli", "billing-api"])("Grok 登录后另一个运行环境的邮箱不能确认换号（%s）", async source => {
  const snapshot = { providerId: "grok", source, accountEmail: current.email, quota: { usedPercent: 20 } };
  const list = { ...grokRuntime, service: source === "grok-cli", current: "first", currentEmail: current.email, items: [] };
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot });
  host.providers.accounts.mockResolvedValue(list);
  await render("grok");
  host.providers.accounts.mockResolvedValueOnce(grokLogin);
  await click("settings:accounts.open");
  expect(box.textContent).toContain("settings:accounts.opened");
  host.grok.getUsage.mockResolvedValue({ ok: true, runtimeId: "other", snapshot: { ...snapshot, accountEmail: target.email } });
  host.providers.accounts.mockResolvedValue({ ...list, runtimeId: "other", current: "second", currentEmail: target.email });
  await click("settings:accounts.check");
  expect(box.textContent).not.toContain("settings:accounts.changed");
  expect(box.textContent).not.toContain("settings:accounts.check");
  expect(channel.postMessage).not.toHaveBeenCalled();
});

it.each([true, false])("新版 Grok 只标注后台额度，取数成功与否都可走官方登录（%s）", async available => {
  const snapshot = { providerId: "grok", source: "grok-cli", accountEmail: current.email, quota: { usedPercent: 28 } };
  host.grok.getUsage.mockResolvedValue(available ? { ...grokRuntime, snapshot } : { ok: false, error: "GROK_USAGE_CLI_UNAVAILABLE" });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, service: true, current: "service", items: [] });
  await render("grok");
  expect(box.textContent).toContain(available ? "72%" : "settings:accounts.status.serviceUnavailable");
  expect(box.textContent).toContain("settings:accounts.service");
  expect(box.textContent).not.toContain(current.email);
  expect(box.textContent).not.toContain("settings:codexAccount.switch.switch");
  host.providers.accounts.mockResolvedValueOnce(grokLogin);
  await click("settings:accounts.open");
  expect(host.providers.accounts).toHaveBeenCalledWith({ providerId: "grok", action: "beforeLogin", expected: "service", runtimeId: grokRuntime.runtimeId });
  expect(host.utils.openExternalConsole).toHaveBeenCalledWith(expect.objectContaining({ startupCmd: "grok login", loginTicket: grokLogin.loginTicket }));
  await click("settings:accounts.check");
  expect(box.textContent).not.toContain("settings:accounts.changed");
});

it("Grok 登录返回后只自动核对一次，邮箱不变可重试，换号与后台额度分开核实", async () => {
  const snapshot = { providerId: "grok", source: "grok-cli", quota: { usedPercent: 28 } };
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, service: true, current: "first", currentEmail: current.email, items: [] });
  await render("grok");
  expect(box.textContent).toContain("settings:accounts.grokLogin");
  expect(box.querySelector('[role="listitem"]')?.textContent).not.toContain(current.email);
  expect(host.providers.accounts).toHaveBeenCalledTimes(1);
  host.providers.accounts.mockResolvedValueOnce(grokLogin);
  await click("settings:accounts.open");
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(box.textContent).toContain("settings:accounts.same");
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(host.grok.getUsage).toHaveBeenCalledTimes(2);
  host.grok.getUsage.mockResolvedValue({ ok: false, error: "GROK_USAGE_CLI_UNAVAILABLE" });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, service: true, current: "second", currentEmail: target.email, items: [] });
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.changed");
  expect(box.textContent).toContain("settings:accounts.status.serviceUnavailable");
  expect(box.textContent).not.toContain("72%");
  expect(box.textContent).not.toContain("settings:accounts.check");
});

it("Grok 只轮换令牌、未核实邮箱时保留重试，不能宣称切换成功", async () => {
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot: { providerId: "grok", source: "grok-cli", quota: { usedPercent: 18 } } });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, service: true, current: "first", currentEmail: current.email, items: [] });
  await render("grok");
  host.providers.accounts.mockResolvedValueOnce(grokLogin);
  await click("settings:accounts.open");
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, service: true, current: "second", currentEmail: null, items: [] });
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.verify");
  expect(box.textContent).toContain("settings:accounts.check");
  expect(box.textContent).not.toContain("settings:accounts.changed");
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, current: "legacy", items: [] });
  await click("settings:accounts.check");
  expect(box.textContent).toContain("settings:accounts.unavailable");
  expect(box.textContent).not.toContain("82%");
});

it("Grok 续期失败保留原账号，提供目标重新登录，不把权限不足误报为退出", async () => {
  host.grok.getUsage.mockResolvedValue({ ok: false, error: "GROK_USAGE_FORBIDDEN" });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, current: "a", currentEmail: current.email, items: [{ id: "b", email: target.email }] });
  await render("grok");
  expect(box.textContent).toContain("settings:accounts.status.forbidden");
  expect(box.textContent).not.toContain("settings:accounts.status.signedOut");
  expect(box.querySelector('[data-active="true"]')?.textContent).toContain(current.email);
  await click("settings:codexAccount.switch.switch");
  host.providers.accounts.mockResolvedValueOnce({ ok: false, error: "GROK_ACCOUNT_REAUTH" });
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(box.textContent).toContain("settings:accounts.grokReauth");
  expect(host.utils.openExternalConsole).not.toHaveBeenCalled();
  host.providers.accounts.mockResolvedValueOnce(grokLogin);
  await click("settings:accounts.reauth");
  expect(host.providers.accounts).toHaveBeenCalledWith({ providerId: "grok", action: "beforeLogin", expected: "a", runtimeId: grokRuntime.runtimeId });
  expect(host.utils.openExternalConsole).toHaveBeenCalledWith(expect.objectContaining({ loginHint: target.email, startupCmd: "grok login", loginTicket: grokLogin.loginTicket }));
});

it("Grok 使用列表里的当前身份确认切换，切换前不改登录，团队和身份冲突时禁用", async () => {
  const snapshot = { providerId: "grok", source: "billing-api", accountEmail: current.email, quota: { usedPercent: 80 } };
  const other = { id: "b", email: target.email, snapshot: { ...snapshot, accountEmail: target.email, quota: { usedPercent: 12 } } };
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot });
  host.providers.accounts.mockResolvedValue({ ...grokRuntime, current: "a", currentEmail: current.email, items: [other] });
  await render("grok");
  expect(box.textContent).toContain("88%");
  await click("settings:codexAccount.switch.switch");
  expect(host.providers.accounts).toHaveBeenCalledTimes(1);
  host.grok.getUsage.mockResolvedValue({ ...grokRuntime, snapshot: other.snapshot });
  await act(async () => messageDialogs.finish(messageDialogs.current()!, true));
  expect(host.providers.accounts).toHaveBeenCalledWith({ providerId: "grok", action: "apply", expected: "a", id: "b", runtimeId: grokRuntime.runtimeId });
  expect(box.textContent).toContain("settings:accounts.listFailed");
  expect(box.querySelector('button[aria-label^="settings:codexAccount.switch.switch"]')).toBeNull();
  host.grok.getUsage.mockResolvedValue({ ok: false, error: "GROK_USAGE_TEAM_UNSUPPORTED" });
  await click("common:refresh");
  expect(box.textContent).toContain("settings:accounts.status.team");
  expect(box.textContent).not.toContain("settings:accounts.open");
});
