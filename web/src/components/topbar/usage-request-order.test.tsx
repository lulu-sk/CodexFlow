// @vitest-environment jsdom

import React, { act } from "react";
import { createInstance } from "i18next";
import en from "@/locales/en/common.json";
import zh from "@/locales/zh/common.json";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexAccountInline, CodexUsageHoverCard } from "./codex-status";
import { ClaudeUsageHoverCard } from "./claude-status";
import { GeminiUsageHoverCard } from "./gemini-status";
import { GrokUsageHoverCard } from "./grok-status";
import { ProviderSwitcher } from "./provider-switcher";
import { CODEX_AUTH_CHANGED_EVENT, CODEX_RATE_REFRESH_EVENT } from "@/lib/codex-status";
import { CLAUDE_USAGE_REFRESH_EVENT } from "@/lib/claude-status";
import { GEMINI_USAGE_REFRESH_EVENT } from "@/lib/gemini-status";
import { GROK_USAGE_REFRESH_EVENT } from "@/lib/grok-status";

const localization = vi.hoisted(() => ({
  t: (key: string, options?: unknown) => typeof options === "string" ? options : options ? `${key}:${JSON.stringify(options)}` : key,
  i18n: { language: "en" },
}));
vi.mock("react-i18next", () => ({ useTranslation: () => localization }));
const hover = vi.hoisted(() => ({ open: false, onEnter: () => undefined, onLeave: () => undefined }));
vi.mock("./hover-card", () => ({ useHoverCard: () => hover }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type Engine = "codex" | "claude" | "gemini" | "grok";
const cases: Array<{ id: Engine; component: React.ComponentType<any>; event: string }> = [
  { id: "codex", component: CodexUsageHoverCard, event: CODEX_RATE_REFRESH_EVENT },
  { id: "claude", component: ClaudeUsageHoverCard, event: CLAUDE_USAGE_REFRESH_EVENT },
  { id: "gemini", component: GeminiUsageHoverCard, event: GEMINI_USAGE_REFRESH_EVENT },
  { id: "grok", component: GrokUsageHoverCard, event: GROK_USAGE_REFRESH_EVENT },
];
let root: Root;
let container: HTMLDivElement;
let serial = 0;
let query: Record<Engine, ReturnType<typeof vi.fn>>;
let account: ReturnType<typeof vi.fn>;
let usageAuth: ReturnType<typeof vi.fn>;

/** 创建可手动完成的桥接请求，模拟网络返回顺序。 */
function deferred() {
  let resolve!: (value: any) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<any>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** 构建各引擎能显示的最小额度响应。 */
function quotaResult(id: Engine, value: number) {
  const common = { providerId: id, collectedAt: 1000 };
  const snapshot = id === "codex" ? { ...common, primary: { usedPercent: value, windowMinutes: 300 } }
    : id === "claude" ? { ...common, source: "oauth-api", windows: { fiveHour: { usedPercent: value }, sevenDay: { usedPercent: value } } }
      : id === "gemini" ? { ...common, buckets: [{ remainingFraction: 1 - value / 100 }] }
        : { ...common, source: "billing-api", quota: { usedPercent: value }, updatedAt: 1000 };
  return { ok: true, snapshot };
}

/** 挂载或更新实际组件，并完成 React 的同步状态更新。 */
async function render(element: React.ReactElement) {
  await act(async () => root.render(element));
}

/** 用触发器暴露查询状态，不依赖悬浮动画与样式。 */
function renderState(args: any) {
  return <output>{JSON.stringify(args.rateState ?? args.usageState)}</output>;
}

/** 读取实际组件呈现的查询状态。 */
function readState() {
  return JSON.parse(container.querySelector("output")!.textContent!);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  hover.open = false;
  query = {
    codex: vi.fn().mockResolvedValue(quotaResult("codex", 20)),
    claude: vi.fn().mockResolvedValue(quotaResult("claude", 20)),
    gemini: vi.fn().mockResolvedValue(quotaResult("gemini", 20)),
    grok: vi.fn().mockResolvedValue(quotaResult("grok", 20)),
  };
  account = vi.fn().mockResolvedValue({ ok: true, info: { email: "current@example.test", authType: "chatgpt", plan: "plus" } });
  usageAuth = vi.fn().mockResolvedValue({ ok: true, apiKey: false });
  (window as any).host = {
    providers: { getUsageAuth: usageAuth },
    codex: { getAccountInfo: account, getRateLimit: query.codex },
    claude: { getUsage: query.claude },
    gemini: { getUsage: query.gemini },
    grok: { getUsage: query.grok },
  };
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as any).host;
});

it.each([...cases, { id: "antigravity" as const, component: null }])("$id 缓存的错误随界面语言切换，不重复查询", async ({ id, component: Component }) => {
  const i18n = createInstance();
  await i18n.init({ lng: "zh", resources: { zh: { common: zh }, en: { common: en } } });
  const original = localization.t;
  // Antigravity 的缓存不区分运行环境，单独加载模块以免污染其他用例。
  if (id === "antigravity") vi.resetModules();
  const Card: React.ComponentType<any> = Component ?? (await import("./antigravity-status")).AntigravityUsageHoverCard;
  const request = id === "antigravity" ? vi.fn() : query[id];
  if (id === "antigravity") (window as any).host.antigravity = { getUsage: request };
  request.mockResolvedValue({ ok: false, error: "ChatGPT authentication required" });
  const distro = `TestLinux-${++serial}`;
  const props = { loadPolicy: "always", renderTrigger: renderState, ...(id === "antigravity" ? {} : { terminalMode: "wsl", distro }) };
  try {
    localization.t = i18n.getFixedT("zh") as typeof original;
    await render(<Card {...props} />);
    expect(readState().error).toMatch(/[一-龥]/);
    localization.t = i18n.getFixedT("en") as typeof original;
    await render(<Card {...props} />);
    expect(readState().error).toMatch(/^[A-Za-z]/);
    if (id === "codex") {
      await render(<CodexAccountInline terminalMode="wsl" distro={distro} expanded />);
      expect(container.textContent).toContain(en.codexUsage.errorNotLoggedIn);
      localization.t = i18n.getFixedT("zh") as typeof original;
      await render(<CodexAccountInline terminalMode="wsl" distro={distro} expanded />);
      expect(container.textContent).toContain(zh.codexUsage.errorNotLoggedIn);
    }
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    localization.t = original;
  }
});

describe.each(cases)("$id 用量请求顺序", ({ id, component: Component, event }) => {
  it("开发模式重复挂载副作用时仍能完成首次查询", async () => {
    await render(<React.StrictMode><Component terminalMode="wsl" distro={`TestLinux-${++serial}`} loadPolicy="always"
      enableAutoRefreshInterval={false} renderTrigger={renderState} /></React.StrictMode>);
    expect(readState().loading).toBe(false);
    expect(readState().data).not.toBeNull();
  });

  it("切换运行环境后，旧环境晚到的响应不能覆盖状态或缓存", async () => {
    const old = deferred();
    const current = deferred();
    query[id].mockReset().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const distro = `TestLinux-${++serial}`;
    const card = (value: string) => <Component terminalMode="wsl" distro={value} loadPolicy="always" enableAutoRefreshInterval={false} renderTrigger={renderState} />;
    await render(card(distro));
    await render(card(`${distro}-new`));
    expect(query[id]).toHaveBeenCalledTimes(2);
    await act(async () => current.resolve(quotaResult(id, 20)));
    const expected = readState();
    await act(async () => old.resolve(quotaResult(id, 80)));
    expect(readState()).toEqual(expected);
    if (id !== "grok") {
      await render(<span />);
      await render(<Component terminalMode="wsl" distro={distro} loadPolicy="never" renderTrigger={renderState} />);
      expect(readState().data).toBeNull();
    }
  });

  it("同环境的新请求完成后，旧请求失败不能覆盖成功结果", async () => {
    const old = deferred();
    const current = deferred();
    query[id].mockReset().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    await render(<Component terminalMode="wsl" distro={`TestLinux-${++serial}`} loadPolicy="always" enableAutoRefreshInterval={false} renderTrigger={renderState} />);
    await act(async () => window.dispatchEvent(new Event(event)));
    expect(query[id]).toHaveBeenCalledTimes(2);
    await act(async () => current.resolve(quotaResult(id, 20)));
    const expected = readState();
    await act(async () => old.reject(new Error("old request failed")));
    expect(readState()).toEqual(expected);
    expect(readState().error).toBeNull();
  });

  it("用量面板按引擎独立环境刷新，不随无关的全局环境变化", async () => {
    const distro = `TestLinux-${++serial}`;
    const switcher = (globalDistro: string, providerDistro: string) => <ProviderSwitcher activeId={id} providers={[]} onChange={() => undefined}
      terminalMode="wsl" distro={globalDistro} providerEnvs={{ [id]: { terminal: "wsl", distro: providerDistro } }} />;
    await render(switcher("GlobalLinux", distro));
    expect(query[id]).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button[aria-pressed="true"]')?.textContent).toBe("20%");
    await render(switcher("OtherGlobalLinux", distro));
    expect(query[id]).toHaveBeenCalledTimes(1);
    await render(switcher("OtherGlobalLinux", `${distro}-new`));
    expect(query[id]).toHaveBeenCalledTimes(2);
  });
});

it.each(["codex", "claude", "gemini"] as const)("%s 默认发行版变化时不显示上个环境的额度，探测失败也不回退", async id => {
  const first = { ok: true, apiKey: false, distro: `TestLinux-${++serial}` };
  const second = { ...first, distro: `TestLinux-${++serial}` };
  const pending = deferred();
  usageAuth.mockResolvedValue(first);
  await render(<ProviderSwitcher activeId={id} providers={[]} onChange={vi.fn()} terminalMode="wsl" />);
  expectPercentOnly("20%");
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(query[id]).toHaveBeenCalledTimes(1);
  usageAuth.mockResolvedValue(second);
  query[id].mockReturnValueOnce(pending.promise);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expectPercentOnly("");
  await act(async () => pending.resolve(quotaResult(id, 75)));
  expectPercentOnly("75%");
  usageAuth.mockResolvedValueOnce({ ok: false });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expectPercentOnly("");
  expect(query[id]).toHaveBeenCalledTimes(2);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expectPercentOnly("20%");
  expect(query[id]).toHaveBeenCalledTimes(3);
});

it.each(["claude", "gemini"] as const)("%s 额度来自其他发行版时不显示也不写入顶栏缓存", async id => {
  const distro = "TestLinux-" + ++serial;
  const Card = id === "claude" ? ClaudeUsageHoverCard : GeminiUsageHoverCard;
  query[id].mockResolvedValueOnce({ ...quotaResult(id, 75), distro: "OtherLinux" });
  await render(<Card terminalMode="wsl" distro={distro} loadPolicy="always" renderTrigger={renderState} />);
  expect(readState().data).toBeNull();
  await render(<span />);
  await render(<Card terminalMode="wsl" distro={distro} loadPolicy="ifMissing" renderTrigger={renderState} />);
  expect(query[id]).toHaveBeenCalledTimes(2);
  expect(readState().data).not.toBeNull();
});

it("Grok 默认发行版重新聚焦时立即清除旧额度，连续切换不受任务刷新冷却影响", async () => {
  await render(<ProviderSwitcher activeId="grok" providers={[]} onChange={vi.fn()} terminalMode="wsl" />);
  expectPercentOnly("20%");
  await act(async () => window.dispatchEvent(new Event(GROK_USAGE_REFRESH_EVENT)));
  const pending = deferred();
  query.grok.mockReturnValueOnce(pending.promise);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expectPercentOnly("");
  await act(async () => pending.resolve(quotaResult("grok", 75)));
  expectPercentOnly("75%");
  expect(query.grok).toHaveBeenCalledTimes(3);
});

it.each(["codex", "claude", "gemini"] as const)("%s 首次无法确认登录方式时不查订阅，重新聚焦后重试", async id => {
  usageAuth.mockResolvedValueOnce({ ok: false });
  await render(<ProviderSwitcher activeId={id} providers={[]} onChange={vi.fn()} terminalMode="wsl" distro={`TestLinux-${++serial}`} />);
  expect(query[id]).not.toHaveBeenCalled();
  expect(account).not.toHaveBeenCalled();
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(query[id]).toHaveBeenCalledTimes(1);
});

it.each(["codex", "claude", "gemini"] as const)("%s 的 API Key 模式隐藏用量，切回账号后恢复", async (id) => {
  hover.open = true;
  usageAuth.mockResolvedValueOnce({ ok: true, apiKey: true });
  await render(<ProviderSwitcher activeId={id} providers={[]} onChange={() => undefined} terminalMode="wsl" distro={`TestLinux-${++serial}`} />);
  const apiKeyTitle = () => container.querySelector('button[title$="API Key 模式"]');
  expect(apiKeyTitle()).not.toBeNull();
  expect(apiKeyTitle()?.classList.contains("rounded-apple")).toBe(true);
  expect(query[id]).not.toHaveBeenCalled();
  expect(account).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain("刷新");

  usageAuth.mockResolvedValueOnce({ ok: false });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(apiKeyTitle()).not.toBeNull();
  expect(query[id]).not.toHaveBeenCalled();

  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(apiKeyTitle()).toBeNull();
  expect(query[id]).toHaveBeenCalledTimes(1);
});

it.each([true, false])("Codex 图标里的 /ultrafast 开关读取并更新共享设置（API Key：%s）", async (apiKey) => {
  usageAuth.mockResolvedValue({ ok: true, apiKey });
  hover.open = true;
  const onChange = vi.fn();
  const distro = `TestLinux-${++serial}`;
  /** 模拟设置值和保存状态传回顶部栏。 */
  const renderWithSetting = (enabled: boolean, saveState: "idle" | "saving" = "idle") => render(
    <ProviderSwitcher activeId="codex" providers={[]} onChange={vi.fn()} terminalMode="wsl" distro={distro}
      codexUltrafast={{ enabled, saveState, onChange }} />,
  );
  /** 读取实际渲染的快捷开关。 */
  const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!;

  await renderWithSetting(false);
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle().click());
  expect(onChange).toHaveBeenCalledWith(true);

  await renderWithSetting(false, "saving");
  await act(async () => toggle().click());
  expect(onChange).toHaveBeenCalledTimes(1);

  await renderWithSetting(true);
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle().click());
  expect(onChange).toHaveBeenLastCalledWith(false);
  expect(query.codex).toHaveBeenCalledTimes(apiKey ? 0 : 1);
  expect(account).toHaveBeenCalledTimes(apiKey ? 0 : 1);
});

it("Grok 的 API Key 模式只显示中性提示", async () => {
  hover.open = true;
  query.grok.mockResolvedValue({ ok: true, apiKey: true });
  await render(<ProviderSwitcher activeId="grok" providers={[]} onChange={() => undefined} />);
  expect(container.querySelector('button[title$="API Key 模式"]')).not.toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("刷新");
});

it("Antigravity 选中本地 Key 时仍可在悬停面板切换回命令行配置", async () => {
  hover.open = true;
  const getUsage = vi.fn().mockResolvedValue({ ok: true, snapshot: { windows: [] } });
  const profiles = [{ id: "relay", name: "Relay", keyHint: "••••" }];
  let activeId = "relay";
  const result = () => ({ ok: true, state: { activeId, profiles } });
  (window as any).host.antigravity = {
    getUsage,
    keys: { list: vi.fn(async () => result()), setActive: vi.fn(async () => { activeId = ""; return result(); }) },
  };
  await render(<ProviderSwitcher activeId="antigravity" providers={[]} onChange={() => undefined} />);
  expect(container.textContent).toContain("API Key 模式");
  expect(getUsage).not.toHaveBeenCalled();
  const official = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')).find((button) => button.textContent === "跟随 CLI 配置");
  expect(official).toBeDefined();
  await act(async () => official!.click());
  expect(getUsage).toHaveBeenCalledTimes(1);
  expect(container.textContent).not.toContain("API Key 模式");

  usageAuth.mockResolvedValueOnce({ ok: true, apiKey: true });
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(container.textContent).toContain("API Key 模式");
  expect(container.textContent).toContain("跟随 CLI 配置");
  expect(container.textContent).not.toContain("官方登录");
});

it("API Key 引擎和终端共用 Grok 的选中样式，快速切换时只高亮当前按钮", async () => {
  const oldAuth = deferred();
  usageAuth.mockResolvedValue({ ok: true, apiKey: true }).mockReturnValueOnce(oldAuth.promise);
  query.grok.mockResolvedValue({ ok: true, apiKey: true });
  (window as any).host.antigravity = { keys: { list: vi.fn().mockResolvedValue({ ok: true, state: { activeId: "", profiles: [] } }) } };

  /** 用真实点击更新选中引擎，并保留异步鉴权过程。 */
  function Switcher() {
    const [id, setId] = React.useState("grok");
    return <ProviderSwitcher activeId={id} providers={[]} onChange={setId} />;
  }
  /** 按引擎的无障碍名称查找按钮。 */
  function button(id: string) {
    return container.querySelector<HTMLButtonElement>(`button[aria-label^="providers:items.${id}"]`)!;
  }
  /** 切换时校验选中数量，并检查上一项的背景立即恢复透明。 */
  async function select(id: string) {
    const previous = container.querySelector('button[aria-pressed="true"]')!;
    await act(async () => button(id).click());
    expect(Array.from(container.querySelectorAll('button[aria-pressed="true"]'))).toEqual([button(id)]);
    expect(previous.getAttribute("aria-pressed") === "false" || !previous.isConnected).toBe(true);
    expect(Array.from(container.querySelectorAll('button[aria-pressed="false"]')).every((entry) => entry.classList.contains("!bg-transparent"))).toBe(true);
  }

  await render(<Switcher />);
  const grokStyle = button("grok").className;
  expect(button("grok").classList.contains("!transition-none")).toBe(true);
  await select("codex");
  expect(button("codex").className).toBe(grokStyle);
  await select("terminal");
  expect(button("terminal").className).toBe(grokStyle);
  await act(async () => oldAuth.resolve({ ok: true, apiKey: true }));
  expect(button("terminal").getAttribute("aria-pressed")).toBe("true");

  for (const id of ["codex", "claude", "gemini", "antigravity"]) {
    await select(id);
    expect(button(id).className).toBe(grokStyle);
  }
});

describe("Codex 账号信息请求顺序", () => {
  it("同一终端切换登录目录时同时隔离账号和额度，旧目录的迟到读数无效", async () => {
    hover.open = true;
    const pending = deferred();
    const first = "first-" + ++serial;
    const second = "second-" + ++serial;
    usageAuth.mockResolvedValue({ ok: true, apiKey: false, runtimeId: first });
    account.mockResolvedValue({ ok: true, runtimeId: first, info: { email: "one@example.test" } });
    query.codex.mockResolvedValue({ ...quotaResult("codex", 20), runtimeId: first });
    await render(<ProviderSwitcher activeId="codex" providers={[]} onChange={vi.fn()} terminalMode="pwsh" />);
    expect(container.textContent).toContain("one@example.test");
    expect(container.textContent).toContain("20%");
    usageAuth.mockResolvedValue({ ok: true, apiKey: false, runtimeId: second });
    account.mockResolvedValue({ ok: true, runtimeId: second, info: { email: "two@example.test" } });
    query.codex.mockReturnValueOnce(pending.promise);
    await act(async () => window.dispatchEvent(new Event("focus")));
    expect(container.textContent).not.toContain("one@example.test");
    expect(container.textContent).not.toContain("20%");
    expect(container.textContent).toContain("two@example.test");
    await act(async () => pending.resolve({ ...quotaResult("codex", 80), runtimeId: first }));
    expect(container.textContent).not.toContain("80%");
    expect(query.codex).toHaveBeenCalledTimes(2);
    expect(account).toHaveBeenCalledTimes(2);
  });

  it("顶栏不接受其他登录目录返回的 Codex 身份", async () => {
    hover.open = true;
    usageAuth.mockResolvedValue({ ok: true, apiKey: false, runtimeId: "active-" + ++serial });
    account.mockResolvedValue({ ok: true, runtimeId: "another", info: { email: "other@example.test" } });
    await render(<ProviderSwitcher activeId="codex" providers={[]} onChange={vi.fn()} terminalMode="pwsh" />);
    expect(account).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("other@example.test");
  });

  it("认证变化会清除其他 Windows 终端模式保存的账号和用量", async () => {
    hover.open = true;
    query.codex.mockResolvedValue(quotaResult("codex", 80));
    account.mockResolvedValue({ ok: true, info: { email: "old@example.test", authMode: "chatgpt" } });
    const card = (terminalMode: "cmd" | "pwsh") => <CodexUsageHoverCard terminalMode={terminalMode} loadPolicy="ifMissing"
      enableAutoRefreshInterval={false} renderTrigger={renderState} />;
    await render(card("cmd"));
    expect(container.textContent).toContain("old@example.test");
    query.codex.mockResolvedValue(quotaResult("codex", 20));
    account.mockResolvedValue({ ok: true, info: { email: "new@example.test", authMode: "chatgpt" } });
    await render(card("pwsh"));
    await act(async () => window.dispatchEvent(new Event(CODEX_AUTH_CHANGED_EVENT)));
    expect(query.codex).toHaveBeenCalledTimes(3);
    expect(account).toHaveBeenCalledTimes(3);
    await render(card("cmd"));
    expect(query.codex).toHaveBeenCalledTimes(4);
    expect(account).toHaveBeenCalledTimes(4);
    expect(readState().data.primary.usedPercent).toBe(20);
    expect(container.textContent).toContain("new@example.test");
    expect(container.textContent).not.toContain("old@example.test");
  });

  it("切换环境后不再显示旧请求返回的账号", async () => {
    const old = deferred();
    const current = deferred();
    account.mockReset().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const distro = `TestLinux-${++serial}`;
    await render(<CodexAccountInline terminalMode="wsl" distro={distro} expanded />);
    await render(<CodexAccountInline terminalMode="wsl" distro={`${distro}-new`} expanded />);
    expect(account).toHaveBeenCalledTimes(2);
    await act(async () => current.resolve({ ok: true, info: { email: "new@example.test", authType: "chatgpt" } }));
    await act(async () => old.resolve({ ok: true, info: { email: "old@example.test", authType: "chatgpt" } }));
    expect(container.textContent).toContain("new@example.test");
    expect(container.textContent).not.toContain("old@example.test");
  });

  it("收到认证变化通知后，旧账号请求失败不能覆盖新账号", async () => {
    const old = deferred();
    const current = deferred();
    account.mockReset().mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    await render(<CodexAccountInline terminalMode="wsl" distro={`TestLinux-${++serial}`} expanded />);
    await act(async () => window.dispatchEvent(new Event(CODEX_AUTH_CHANGED_EVENT)));
    expect(account).toHaveBeenCalledTimes(2);
    await act(async () => current.resolve({ ok: true, info: { email: "new@example.test", authType: "chatgpt" } }));
    await act(async () => old.reject(new Error("old account request failed")));
    expect(container.textContent).toContain("new@example.test");
    expect(container.textContent).not.toContain("账号信息不可用");
  });
});

it.each([
  ["Claude 用量信息不可用，请先在当前运行环境登录 Claude Code", "Claude 未登录"],
  ["Claude 登录凭据已过期，请先在当前运行环境重新登录 Claude Code", "登录已过期"],
  ["Claude 用量请求失败：HTTP 429", "请求暂时受限"],
])("Claude 顶栏区分登录和限流提示 %s", async (error, expected) => {
  hover.open = true;
  query.claude.mockResolvedValue({ ok: false, error });
  await render(<ClaudeUsageHoverCard terminalMode="wsl" distro={"TestLinux-" + ++serial} loadPolicy="always" renderTrigger={renderState} />);
  expect(container.textContent).toContain(expected);
  expect(container.textContent).not.toContain("tmux");
});

it("Claude 内存兜底用量标记为缓存", async () => {
  hover.open = true;
  const result = quotaResult("claude", 20);
  (result.snapshot as any).source = "oauth-api-cache";
  query.claude.mockResolvedValue(result);
  await render(<ClaudeUsageHoverCard terminalMode="wsl" distro={`TestLinux-${++serial}`} loadPolicy="always" renderTrigger={renderState} />);
  expect(container.textContent).toContain('common:claudeUsage.source:{"source":"缓存"}');
});

/** 与设置页登录成功后发送的刷新事件一致。 */
async function refreshAccount(providerId: string) {
  await act(async () => {
    window.dispatchEvent(new CustomEvent("cf:account-usage-refresh", { detail: { providerId } }));
  });
}

/** 浮窗关闭时顶栏保留读数，不插入额外的提示文字或按钮。 */
function expectPercentOnly(percent: string) {
  const active = container.querySelector('button[aria-pressed="true"]');
  expect(active?.textContent).toBe(percent);
  expect(active?.parentElement?.textContent).toBe(percent);
  expect(container.querySelector('button:not([aria-pressed]), [role="alert"]')).toBeNull();
}

it.each([
  ["codex", { primary: { usedPercent: 100, limitWindowSeconds: 18000 }, secondary: null }],
  ["claude", { source: "oauth-api", windows: { fiveHour: { usedPercent: 100, remainingPercent: 0 }, sevenDay: { usedPercent: 70, remainingPercent: 30 } } }],
  ["gemini", { buckets: [{ remainingFraction: 0 }, { remainingFraction: 0.5 }] }],
  ["grok", { source: "billing-api", quota: { usedPercent: 100, onDemandEnabled: true, onDemandCapCents: 1000, onDemandUsedCents: 50 } }],
] as const)("%s 额度或部分模型用尽、可能额外扣费时只显示读数，登录后仅刷新选中项", async (id, data) => {
  const snapshot = id === "codex" ? data : { ...data, providerId: id, collectedAt: Date.now() };
  query[id].mockResolvedValueOnce({ ok: true, snapshot });
  await render(<ProviderSwitcher activeId={id} providers={[]} onChange={vi.fn()}
    terminalMode="wsl" distro={`TestLinux-${++serial}`} />);
  expectPercentOnly("100%");
  await refreshAccount("antigravity");
  expect(query[id]).toHaveBeenCalledTimes(1);
  await refreshAccount(id);
  await refreshAccount(id);
  expect(query[id]).toHaveBeenCalledTimes(3);
  expectPercentOnly("20%");
});

it("设置页换了未选中的引擎账号，等再次选中才重新查询", async () => {
  const distro = "TestLinux-" + ++serial;
  /** 保持同一运行环境，确认缓存仅因登录事件失效。 */
  const show = (activeId: string) => render(<ProviderSwitcher activeId={activeId} providers={[]} onChange={vi.fn()} terminalMode="wsl" distro={distro} />);
  await show("gemini");
  await show("terminal");
  await refreshAccount("gemini");
  expect(query.gemini).toHaveBeenCalledTimes(1);
  await show("gemini");
  expect(query.gemini).toHaveBeenCalledTimes(2);
});

it("Codex 在设置中切到密钥模式后隐藏读数，不再查询订阅", async () => {
  await render(<ProviderSwitcher activeId="codex" providers={[]} onChange={vi.fn()}
    terminalMode="wsl" distro={`TestLinux-${++serial}`} />);
  expectPercentOnly("20%");
  usageAuth.mockResolvedValue({ ok: true, apiKey: true });
  await refreshAccount("codex");
  expect(query.codex).toHaveBeenCalledTimes(1);
  expect(container.querySelector('button[title$="API Key 模式"]')?.textContent).toBe("");
});

it("Antigravity 切到 WSL 后不沿用本机额度缓存，也不探测 Windows 服务", async () => {
  vi.resetModules();
  const { ProviderSwitcher: Switcher } = await import("./provider-switcher");
  const getUsage = vi.fn().mockResolvedValue({ ok: true, snapshot: { providerId: "antigravity", windows: [{ usedPercent: 73 }] } });
  (window as any).host.antigravity = {
    getUsage, keys: { list: vi.fn().mockResolvedValue({ ok: true, state: { activeId: "", profiles: [] } }) },
  };
  await render(<Switcher activeId="antigravity" providers={[]} onChange={vi.fn()} terminalMode="windows" />);
  expectPercentOnly("73%");
  await render(<Switcher activeId="antigravity" providers={[]} onChange={vi.fn()} terminalMode="wsl" />);
  expect(container.textContent).not.toContain("73%");
  await refreshAccount("antigravity");
  expect(getUsage).toHaveBeenCalledTimes(1);
});

it("Antigravity 主动刷新后只显示新账号读数，不受旧请求影响", async () => {
  vi.resetModules();
  const { ProviderSwitcher: Switcher } = await import("./provider-switcher");
  const old = deferred();
  const snapshot = { providerId: "antigravity", windows: [{ label: "Gemini", usageKnown: true, remainingPercent: 0, usedPercent: 100 }] };
  const getUsage = vi.fn().mockReturnValueOnce(old.promise)
    .mockResolvedValue({ ok: true, snapshot: { ...snapshot, collectedAt: Date.now() } });
  (window as any).host.antigravity = {
    getUsage, keys: { list: vi.fn().mockResolvedValue({ ok: true, state: { activeId: "", profiles: [] } }) },
  };
  await render(<Switcher activeId="antigravity" providers={[]} onChange={vi.fn()} />);
  await refreshAccount("antigravity");
  await act(async () => old.resolve({ ok: false, error: "429" }));
  expect(getUsage).toHaveBeenCalledTimes(2);
  expectPercentOnly("100%");
});
