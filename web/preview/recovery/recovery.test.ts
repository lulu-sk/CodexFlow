// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createSavedInput, loadSavedInputs } from "@/lib/renderer-draft-recovery";
import { defaults, expire, kept, records, save, storeCopy, take } from "@/features/send-recovery/records";
import { createInstance } from "i18next";
import { initReactI18next } from "react-i18next";
import terminal from "@/locales/zh/terminal.json";
import { connect, Guide, Notice, send } from "./index";
import { prepare, seed } from "./records";
import { SendNotice } from "@/features/send-recovery/notice";

await createInstance().use(initReactI18next).init({ lng: "zh", resources: { zh: { terminal } } });
const input = { draft: "原文", projectId: "sample", chips: [] };
afterEach(() => {
  localStorage.clear();
  expire();
});

it("两项限制同时生效，只保留最新记录，手动副本独立", () => {
  const now = Date.now();
  const items = [5, 0, 3, 1, 2].map(days => ({ ...createSavedInput(input), savedAt: now - days * 86400000 }));
  expect(kept(items, defaults, now)).toEqual([items[1], items[3], items[4]]);
  expect(kept(items, { ...defaults, count: 2 }, now)).toEqual([items[1], items[3]]);
  storeCopy(items[0]);
  save(items, { ...defaults, count: 1 });
  expect(loadSavedInputs()[0].id).not.toBe(items[0].id);
  expect(loadSavedInputs()[0].draft).toBe(input.draft);
});

it("重置示例保留设置与已存原文，空输入时填入重置后的场景示例", async () => {
  prepare({ id: "sample", winPath: "sample" });
  const item = createSavedInput(input);
  const limits = { enabled: false, count: 1, days: 1 };
  save([item], limits);
  seed();
  expect(records.limits).toEqual(limits);
  expect(records.items).toEqual([item]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const terminal = connect("reset", vi.fn());
  const onDraft = vi.fn(() => true);
  try {
    await act(() => root.render(createElement(Guide, { pid: "reset", onDraft, hasInput: true })));
    const menu = host.querySelector("select")!;
    await act(() => {
      menu.value = "7";
      menu.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(() => root.render(createElement(Guide, { pid: "reset", onDraft, hasInput: false })));
    await act(() => host.querySelector<HTMLButtonElement>('[aria-label="重置示例"]')!.click());
    expect(menu.value).toBe("0");
    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ item: expect.objectContaining({ draft: expect.stringContaining("项目搜索框") }) }));
  } finally {
    await act(() => root.unmount());
    terminal.close();
    vi.unstubAllGlobals();
  }
});

it("取回、撤销、重做只移动同一条最近发送记录", () => {
  const item = createSavedInput(input);
  save([item]);
  const action = take(item);
  if (action.type !== "take") throw new Error("没有取回操作");
  action.transfer!(false);
  expect(records.items).toEqual([]);
  action.transfer!(true);
  expect(records.items).toEqual([item]);
  action.transfer!(false);
  expect(records.items).toEqual([]);
  expect(loadSavedInputs()).toEqual([]);
});

it("选择模型时拦截，用户退出后不自动发送，只记录手动发出的原文", async () => {
  const print = vi.fn();
  const terminal = connect("demo", print);
  const submit = () => send("demo", "拼接过的正文", input, () => true);
  print.mockClear();
  expect(await submit()).toBe(false);
  expect(print).not.toHaveBeenCalled();
  terminal.input("\x1b");
  expect(records.items).toHaveLength(0);
  expect(await submit()).toBe(true);
  expect(records.items.map(row => row.draft)).toEqual([input.draft]);
  save([], { ...defaults, enabled: false });
  expect(await submit()).toBe(true);
  expect(records.items).toHaveLength(0);
  terminal.close();
});

it("可能已填入时提示防止重发，窄屏保留警示且只提供查看操作", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const onAction = vi.fn();
  try {
    for (const fullscreen of [false, true]) {
      await act(() => root.render(createElement(SendNotice, { kind: "partial", fullscreen, onAction, onClose: vi.fn() })));
      expect(host.textContent).toMatch(/正文可能已填入.*原文已保留.*避免重复发送.*查看最新消息/);
      expect(host.textContent).not.toMatch(/消息未发出|找回原文|重试/);
      expect(host.querySelector(".cf-recovery-more")?.textContent).not.toContain("避免重复发送");
      host.querySelector("button")!.click();
    }
    expect(onAction).toHaveBeenCalledTimes(2);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("发送过程保持安静，受阻或送达不明时按输入框状态指引用户查看消息", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const props = { pid: "notice", onDraft: vi.fn() };
  const terminal = connect(props.pid, vi.fn());
  const onTerminal = vi.fn();
  /** 切换输入框显示方式时保留当前发送结果。 */
  const render = (fullscreen: boolean) => act(() => root.render(createElement("div", null,
    createElement(Guide, { ...props, hasInput: true }), createElement(Notice, { ...props, onTerminal, fullscreen }))));
  /** 从实际引导切换场景，再点发送，计时结束前检查提示区。 */
  async function submit(scene: number) {
    const menu = host.querySelector("select")!;
    await act(() => {
      menu.value = String(scene);
      menu.dispatchEvent(new Event("change", { bubbles: true }));
    });
    let result!: Promise<boolean>;
    await act(() => { result = send(props.pid, input.draft, input, () => true); });
    return { result };
  }
  try {
    await render(false);
    expect(await (await submit(0)).result).toBe(false);
    const notice = host.querySelector('[role="status"]')!;
    expect(notice.textContent).toMatch(/^消息未发出.*原文已保留.*选好模型或取消后再发.*查看模型选项/);
    notice.querySelector("button")!.click();
    expect(onTerminal).toHaveBeenCalledOnce();
    for (const scene of [4, 5]) {
      const { result } = await submit(scene);
      expect(host.querySelector('[role="status"]')).toBeNull();
      expect(host.textContent).not.toMatch(/核对|终端|回车/);
      await act(async () => { await vi.advanceTimersByTimeAsync(950); });
      expect(await result).toBe(scene === 5);
      const status = host.querySelector('[role="status"]');
      if (scene === 4) {
        expect(status?.textContent).toMatch(/消息未发出.*原文已保留.*上方消息区的提示/);
        await render(true);
        expect(status?.textContent).not.toMatch(/上方|对话里|查看对话/);
        const view = status!.querySelector("button")!;
        expect(view.textContent).toBe("查看最新消息");
        view.click();
        expect(onTerminal).toHaveBeenCalledTimes(2);
        await render(false);
      } else expect(status).toBeNull();
    }
    expect(await (await submit(1)).result).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    const uncertain = host.querySelector('[role="status"]')!;
    expect(uncertain.textContent).toMatch(/暂未确认送达.*上方消息区.*避免重复发送.*找回原文/);
    await render(true);
    expect(uncertain.textContent).toMatch(/收起输入框.*避免重复发送.*找回原文/);
  } finally {
    await act(() => root.unmount());
    terminal.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
