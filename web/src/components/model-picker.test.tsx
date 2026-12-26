// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_EFFORT_APPEARANCE } from "@/lib/effort-appearance";
import { modelPreferenceKey } from "@/lib/providers/model-selection";
import { ModelPicker, type ModelSession } from "./model-picker";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("Agy 立即显示加载入口，目录先到可直接查看，打开时也能补齐企业型号", async () => {
  vi.useFakeTimers();
  const models = [{ id: "demo", name: "Demo (High)", efforts: [] }];
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const el = document.createElement("div");
  const root = createRoot(el);
  let screen = "";
  try {
    await act(async () => root.render(<ModelPicker providerId="antigravity" terminal="pwsh" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => screen} send={vi.fn()}/>));
    const trigger = el.querySelector<HTMLButtonElement>(".cf-model-trigger")!;
    expect(el.querySelector('[role="status"]')?.textContent).toBe("modelPicker.loading");
    const panel = el.querySelector(".cf-model-panel")!;
    panel.matches = () => false;
    await act(async () => trigger.click());
    panel.matches = () => true;
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(el.querySelector(".cf-model-option")?.textContent).toBe("Demo (High)");
    screen = "? for shortcuts    auto · Demo (High)";
    await act(async () => { await vi.advanceTimersByTimeAsync(250); });
    expect(trigger.textContent).toBe("Demo (High)");
    expect(el.querySelector('.cf-model-option[aria-pressed="true"]')?.textContent).toBe("Demo (High)");
    expect(el.querySelector('input[type="range"]')).toBeNull();
    expect(listModels).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("一键回到项目书签的模型和档位，保留书签并等待终端确认", async () => {
  vi.useFakeTimers();
  const key = modelPreferenceKey("demo", "codex", "pwsh");
  const saved = JSON.stringify({ id: "gpt-b", effort: "high" });
  localStorage.setItem(key, saved);
  const models = ["a", "b"].map(id => ({
    id: "gpt-" + id, name: id.toUpperCase(), efforts: ["low", "high", "max"], defaultEffort: "low",
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels: async () => ({ ok: true, catalog: { models } }) } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  let screen = "GPT-a max fast · demo";
  /** 获取当前面板中的项目定位按钮。 */
  const restore = () => el.querySelector<HTMLButtonElement>(".cf-model-restore");
  try {
    await act(async () => root.render(<ModelPicker providerId="codex" terminal="pwsh" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => screen} send={send}/>));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(restore()?.title).toBe("modelPicker.restore · B · High");
    await act(async () => restore()!.click());
    expect(restore()?.disabled).toBe(false);
    expect(restore()?.title).toBe("modelPicker.restore · B · High");
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("AMax");
    const button = restore();
    await act(async () => restore()!.click());
    expect(restore()).toBe(button);
    expect(restore()?.title).toBe("modelPicker.back · A · Max");
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith("/model gpt-b --reasoning=high");
    screen = "GPT-b low fast · demo";
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(restore()?.disabled).toBe(true);
    screen = "GPT-b high fast · demo";
    await act(async () => { await vi.advanceTimersByTimeAsync(240); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("BHigh");
    expect(restore()).toBe(button);
    expect(restore()?.title).toBe("modelPicker.back · A · Max");
    await act(async () => restore()!.click());
    expect(restore()?.title).toBe("modelPicker.restore · B · High");
    expect(send).toHaveBeenLastCalledWith("/model gpt-a --reasoning=max");
    screen = "GPT-a max fast · demo";
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("AMax");
    expect(localStorage.getItem(key)).toBe(saved);
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem(key);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("切走再回来保留各自的真实模型，后台不读屏，标题滚走也不回落到默认第一档", async () => {
  vi.useFakeTimers();
  const models = ["default", "fable"].map(id => ({ id, name: id, efforts: ["low", "xhigh"] }));
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { defaultId: "default", models } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const first = vi.fn(() => "▝▜██▀ Fable 5.2 with xhigh effort · API Usage Billing\n❯");
  const second = vi.fn(() => "⎿ Set model to Fable 5.2\n◐ low · /effort");
  const sessions = new Map();
  /** 同一个项目下的两个独立终端轮流进入前台。 */
  const render = (active: number) => act(async () => root.render(
    <ModelPicker key={active} sessions={sessions} ptyId={String(active)} providerId="claude" terminal="pwsh"
      projectId="demo" appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={active ? second : first} send={vi.fn()}/>));
  try {
    await render(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(650); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("fableExtra high");
    expect(second).not.toHaveBeenCalled();
    await render(1);
    first.mockClear().mockReturnValue("⎿ Set model to Opus 5.5 (default)\n◐ low · /effort");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(first).not.toHaveBeenCalled();
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("fableLow");
    await render(0);
    el.querySelector(".cf-model-panel")!.matches = () => false;
    await act(async () => el.querySelector<HTMLButtonElement>(".cf-model-trigger")!.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(first).not.toHaveBeenCalled();
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("fableExtra high");
    expect(listModels).toHaveBeenCalledTimes(2);
    await act(async () => el.querySelector<HTMLButtonElement>(".cf-model-name")!.click());
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="modelPicker.refresh"]')!.click());
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("Default (Opus)Low");
    expect(first).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("恢复会话不采信重放的切换提示，选择默认必须收到本次回执", async () => {
  vi.useFakeTimers();
  const models = ["default", "opus", "sonnet"].map(id => ({ id, name: id, efforts: ["medium"], resolvedModel: "claude-" + id }));
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models } });
  const modelReceipt = vi.fn().mockResolvedValue({ ok: true, receipt: { at: 0, resumedModel: "claude-opus" } });
  const send = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels, modelReceipt } });
  const el = document.createElement("div");
  const root = createRoot(el);
  let screen = "⎿ Set model to Sonnet 5.5 (default)";
  try {
    await act(async () => root.render(<ModelPicker providerId="claude" ptyId="one" resumed terminal="cmd" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => screen} send={send}/>));
    await act(async () => { await vi.advanceTimersByTimeAsync(700); });
    expect(modelReceipt).toHaveBeenCalledWith("one");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("opus");
    screen += "\n◐ medium · /effort";
    el.querySelector(".cf-model-panel")!.matches = () => false;
    await act(async () => el.querySelector<HTMLButtonElement>(".cf-model-trigger")!.click());
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("opusMedium");
    await act(async () => el.querySelector<HTMLButtonElement>(".cf-model-name")!.click());
    await act(async () => el.querySelector<HTMLButtonElement>('[title="default"]')!.click());
    expect(send).toHaveBeenCalledWith("/model default");
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("opusMedium");
    modelReceipt.mockResolvedValue({ ok: true, receipt: { at: Date.now(), model: "Sonnet", followsDefault: true } });
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("Default (Sonnet)Medium");
    // 返回书签要先切模型再调档。两次终端回显可能各自都在八秒以内，合计超过八秒。
    screen = "";
    send.mockImplementation(async (command: string) => {
      if (command.startsWith("/effort")) await new Promise(resolve => setTimeout(resolve, 9500));
      const data = command.startsWith("/effort") ? { effort: "medium" } : { model: "Opus", followsDefault: false };
      modelReceipt.mockResolvedValue({ ok: true, receipt: { at: Date.now(), ...data } });
      return true;
    });
    await act(async () => el.querySelector<HTMLButtonElement>(".cf-model-restore")!.click());
    // 第一条回执使组件进入单独的调档阶段，先让本次渲染完成。
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(send).toHaveBeenLastCalledWith("/effort medium");
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("opusMedium");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("切换途中返回恢复的终端，只补收本次回执，不重复发送", async () => {
  vi.useFakeTimers();
  const models = ["opus", "sonnet"].map(id => ({ id, name: id, efforts: [] }));
  const started = Date.now();
  const sessions = new Map([["one", { catalog: { models }, loadedAt: started, current: { id: "opus" },
    pending: { id: "sonnet", started, sent: Promise.resolve(true), effortOnly: false, deferred: false } }]]);
  const modelReceipt = vi.fn()
    .mockResolvedValueOnce({ ok: true, receipt: { at: started - 1, model: "Sonnet" } })
    .mockResolvedValue({ ok: true, receipt: { at: started + 1, model: "Sonnet" } });
  const send = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { modelReceipt } });
  const el = document.createElement("div");
  const root = createRoot(el);
  try {
    await act(async () => root.render(<ModelPicker providerId="claude" ptyId="one" resumed sessions={sessions} terminal="cmd" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => ""} send={send}/>));
    el.querySelector(".cf-model-panel")!.matches = () => false;
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("opus");
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("sonnet");
    expect(send).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("只读到模型时不冒充第一档，后续只能补全同一模型的实际档位", async () => {
  vi.useFakeTimers();
  const models = ["opus", "fable"].map(id => ({ id, name: id, efforts: ["low", "high"] }));
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const el = document.createElement("div");
  const root = createRoot(el);
  let screen = "▝▜██▀ Fable 5.2 · API Usage Billing";
  try {
    await act(async () => root.render(<ModelPicker providerId="claude" terminal="pwsh" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => screen} send={vi.fn()}/>));
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(el.querySelector(".cf-model-thumb")).toBeNull();
    expect(el.querySelector(".cf-model-name strong")?.textContent).toBe("modelPicker.effort");
    screen = "⎿ Set model to Opus 5.5\n◐ low · /effort";
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("fable");
    screen = "⎿ Set effort level to high";
    await act(async () => { await vi.advanceTimersByTimeAsync(1300); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("fableHigh");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("模型先回显时等待新档位，不把上次的档位记录当作本次确认", async () => {
  vi.useFakeTimers();
  const models = ["opus", "sonnet"].map(id => ({ id, name: id, efforts: ["low", "medium", "high"] }));
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const send = vi.fn().mockResolvedValue(true);
  let screen = "▝▜██▀ Opus 5.5 · API Usage Billing\n⎿ Set effort level to high\n● high · /effort";
  try {
    await act(async () => root.render(<ModelPicker providerId="claude" terminal="pwsh" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => screen} send={send}/>));
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    await act(async () => el.querySelector<HTMLButtonElement>(".cf-model-name")!.click());
    await act(async () => el.querySelector<HTMLButtonElement>('[title="sonnet"]')!.click());
    screen = "⎿ Set effort level to high\n⎿ Set model to Sonnet 5.5";
    await act(async () => { await vi.advanceTimersByTimeAsync(2400); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("opusHigh");
    screen += "\n◐ medium · /effort";
    await act(async () => { await vi.advanceTimersByTimeAsync(450); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("sonnetMedium");
    expect(send).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("速度以终端回显为准，保留推理档位，失败不点亮双闪电", async () => {
  vi.useFakeTimers();
  const model = { id: "gpt-test", name: "Test", efforts: ["low", "high"], speeds: ["fast", "ultrafast"] };
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models: [model] } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const send = vi.fn().mockResolvedValue(true);
  let screen = "GPT-test high · demo";
  /** 等待目录或终端回显。 */
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** 选择弹层中的速度。 */
  const choose = (speed: string) => act(async () => el.querySelector<HTMLButtonElement>(`.cf-speed-menu [data-speed=${speed}]`)!.click());
  try {
    await act(async () => root.render(<ModelPicker providerId="codex" terminal="pwsh" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => screen} send={send}/>));
    await advance(500);
    el.querySelector<HTMLElement>(".cf-speed-menu")!.hidePopover = vi.fn();
    await choose("standard");
    expect(send).not.toHaveBeenCalled();
    await choose("fast");
    expect(send).toHaveBeenCalledWith("/model --speed=fast");
    await advance(100);
    expect(el.querySelector(".cf-speed-badge")).toBeNull();
    screen = "GPT-test high fast · demo";
    await advance(240);
    expect(el.querySelector(".cf-speed-badge")?.getAttribute("aria-label")).toBe("fast");
    await choose("ultrafast");
    await advance(8500);
    expect(el.querySelector(".cf-speed-badge")?.getAttribute("aria-label")).toBe("fast");
    await choose("ultrafast");
    screen = "GPT-test high ultrafast · demo";
    await advance(100);
    expect(el.querySelector(".cf-speed-badge")?.getAttribute("aria-label")).toBe("ultrafast");
    expect(el.querySelector("input")?.value).toBe("1");
    await choose("standard");
    screen = "GPT-test high · demo";
    await advance(100);
    expect(el.querySelector(".cf-speed-badge")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("回复中预选模型和档位只保留最后一次，支持撤销，回到原终端空闲后才提交", async () => {
  vi.useFakeTimers();
  const models = ["a", "b"].map(id => ({
    id: "gpt-" + id, name: id.toUpperCase(), efforts: ["low", "medium", "high"], defaultEffort: "low",
  }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels: async () => ({ ok: true, catalog: { models } }) } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const sessions = new Map();
  const send = vi.fn().mockResolvedValue(true);
  let screen = "GPT-a low · demo";
  /** 模拟切换活动终端及本轮工作状态。 */
  const render = (id: string, busy: boolean) => act(async () => root.render(
    <ModelPicker key={id} sessions={sessions} ptyId={id} providerId="codex" terminal="pwsh" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={busy} screen={() => screen} send={send}/>));
  /** 推进目录加载、提交和回显。 */
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** 点击面板中的操作。 */
  const click = (selector: string) => act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
  /** 模拟滑杆移到指定刻度。 */
  const setLevel = (index: number) => act(async () => {
    const input = el.querySelector("input")!;
    input.valueAsNumber = index;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await render("one", true);
    await advance(500);
    el.querySelector(".cf-model-panel")!.matches = () => true;
    await setLevel(1);
    await advance(1000);
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("AMedium");
    expect(el.querySelector(".cf-model-name span")?.textContent).toBe("modelPicker.deferred");
    await setLevel(0);
    expect(el.querySelector(".cf-model-waiting")).toBeNull();
    await click(".cf-model-name");
    await click('[title="gpt-b"]');
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("BLow");
    await click('[aria-label="modelPicker.cancelDeferred"]');
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("ALow");
    await render("one", false);
    await advance(500);
    expect(send).not.toHaveBeenCalled();

    await render("one", true);
    await click(".cf-model-name");
    await click('[title="gpt-b"]');
    await setLevel(1);
    await setLevel(2);
    await advance(3000);
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("BHigh");
    expect(sessions.get("one").current.id).toBe("gpt-a");
    await render("two", false);
    await advance(1000);
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("ALow");
    await render("one", false);
    await advance(100);
    await render("one", true);
    await advance(1000);
    expect(el.querySelector(".cf-model-waiting")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    await render("one", false);
    await advance(300);
    expect(send).toHaveBeenCalledWith("/model gpt-b --reasoning=high");
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("BHigh");
    expect(sessions.get("one").queued).toBeUndefined();
    expect(el.querySelector(".cf-model-waiting")).toBeTruthy();
    expect(sessions.get("one").current.id).toBe("gpt-a");
    screen = "GPT-b high · demo";
    await advance(1000);
    expect(sessions.get("one").current).toMatchObject({ id: "gpt-b", effort: "high" });
    expect(el.querySelector(".cf-model-waiting")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it.each(["codex", "claude", "gemini"] as const)("%s 切换中离开保留后续操作，失败可重试，无档位时书签跟随预选", async providerId => {
  vi.useFakeTimers();
  const levels = providerId === "gemini" ? [] : ["low", "medium", "high"];
  const ids = providerId === "claude" ? ["opus", "sonnet"] : providerId === "gemini" ? ["auto", "flash"] : ["gpt-a", "gpt-b"];
  const models = ids.map(id => ({ id, name: id, efforts: levels }));
  const sessions = new Map();
  sessions.set("one", { catalog: { models }, loadedAt: Date.now(), current: { id: ids[0], effort: levels[0] } });
  const send = vi.fn().mockResolvedValue(true);
  const modelReceipt = vi.fn().mockResolvedValue({ ok: false });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { modelReceipt } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const key = modelPreferenceKey("demo", providerId, "pwsh");
  /** 模拟离开并重新打开同一终端。 */
  const render = async (busy?: boolean) => {
    await act(async () => root.render(busy === undefined ? null : <ModelPicker sessions={sessions} ptyId="one"
      providerId={providerId} terminal="pwsh" projectId="demo" appearance={DEFAULT_EFFORT_APPEARANCE}
      busy={busy} screen={() => ""} send={send}/>));
    if (busy !== undefined) el.querySelector(".cf-model-panel")!.matches = () => true;
  };
  /** 等待写入或回执轮询。 */
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** 操作当前菜单。 */
  const click = (selector: string) => act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
  /** 提交新刻度。 */
  const level = (index: number) => act(async () => {
    const input = el.querySelector("input")!;
    input.valueAsNumber = index;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await render(true);
    if (providerId === "codex") await level(1);
    else {
      if (providerId === "claude") await click(".cf-model-name");
      await click('[title="' + ids[1] + '"]');
      if (providerId === "claude") await level(2);
      else {
        await click('[aria-label="modelPicker.save"]');
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ id: "flash" });
        send.mockResolvedValueOnce(false);
      }
    }
    await render(false);
    await advance(260);
    if (providerId === "codex") await level(2);
    await render();
    modelReceipt.mockResolvedValue({ ok: true, receipt: { at: Date.now(), ...(providerId === "claude"
      ? { model: "Sonnet" } : { provider: providerId, model: ids[0], effort: "medium" }) } });
    await render(false);
    await advance(1000);
    if (providerId === "gemini") {
      expect(el.querySelector(".cf-model-failed")).toBeTruthy();
      expect(send).toHaveBeenCalledOnce();
      await click(".cf-model-retry button");
    }
    await advance(300);
    const commands = providerId === "claude" ? ["/model sonnet", "/effort high"] : providerId === "codex"
      ? ["/model --reasoning=medium", "/model --reasoning=high"] : ["/model set flash", "/model set flash"];
    expect(send.mock.calls.map(([command]) => command)).toEqual(commands);
    await render();
    modelReceipt.mockResolvedValue({ ok: true, receipt: { at: Date.now(), ...(providerId === "claude" ? { effort: "high" }
      : providerId === "codex" ? { provider: providerId, model: ids[0], effort: "high" } : { provider: providerId, model: "flash" }) } });
    await render(false);
    await advance(1100);
    expect(sessions.get("one").current).toMatchObject({ id: providerId === "codex" ? ids[0] : ids[1], effort: levels[2] });
    expect(el.querySelector(".cf-model-waiting, .cf-model-failed")).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem(key);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("连点合并到最后一次，松手偏移和较早的终端回显都不会覆盖新选择", async () => {
  vi.useFakeTimers();
  const model = { id: "gpt-test", name: "Test", efforts: ["low", "medium", "high", "max"] };
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models: [model] } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const send = vi.fn().mockResolvedValue(true);
  let screen = "GPT-test low · demo";
  /** 等待目录、合并窗口或终端回显。 */
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  try {
    await act(async () => root.render(<ModelPicker providerId="codex" terminal="pwsh" projectId="demo"
      appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={() => screen} send={send}/>));
    await advance(500);
    el.querySelector(".cf-model-panel")!.matches = () => true;
    el.querySelector(".cf-model-track")!.getBoundingClientRect = () => new DOMRect(0, 0, 150, 24);
    const input = el.querySelector("input")!;
    input.setPointerCapture = vi.fn();
    /** 分别观察按下和松手后的界面。 */
    const point = (type: string, clientX: number) => act(async () => {
      input.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerId: 1, isPrimary: true }));
    });
    /** 模拟按下后立刻移向下一格的快速点击。 */
    const tap = async (x: number, end = x) => {
      await point("pointerdown", x);
      await point("pointerup", end);
    };
    await tap(50);
    // 没有书签时，回退可直接撤销合并窗口内的档位变更，无须等待终端。
    const back = el.querySelector<HTMLButtonElement>(".cf-model-restore")!;
    expect(back.title).toBe("modelPicker.back · Test · Low");
    await act(async () => back.click());
    expect(input.value).toBe("0");
    expect(el.querySelector(".cf-model-restore")).toBeNull();
    await tap(50);
    await advance(100);
    await tap(100, 150);
    expect(input.value).toBe("2");
    expect(send).not.toHaveBeenCalled();
    await advance(250);
    expect(send).toHaveBeenCalledWith("/model --reasoning=high");
    const subtitle = el.querySelector(".cf-model-name span span")!;
    // 按住时就要出现提示，松手和旧回显都不能重新挂载文字或闪回模型名。
    for (const type of ["pointerdown", "pointerup"]) {
      await point(type, 150);
      expect(el.querySelector(".cf-model-name span span")).toBe(subtitle);
      expect(subtitle.textContent).toBe("modelPicker.usage");
    }
    screen = "GPT-test high · demo";
    await advance(100);
    expect(input.value).toBe("3");
    expect(subtitle.textContent).toBe("modelPicker.usage");
    await advance(250);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith("/model --reasoning=max");
    screen = "GPT-test max · demo";
    await advance(100);
    expect(el.querySelector(".cf-model-name span")?.textContent).toBe("modelPicker.usage");
    await advance(2600);
    expect(el.querySelector(".cf-model-name span")?.textContent).toBe("Test");
    await tap(50);
    await tap(150);
    await advance(400);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("短暂停留不查询，读到实际档位才显示 Codex，只有引擎默认值时不提供定位", async () => {
  vi.useFakeTimers();
  const listModels = vi.fn().mockResolvedValue({
    ok: true, catalog: { defaultId: "gpt-test", models: [{ id: "gpt-test", name: "Test", efforts: ["low", "high"], defaultEffort: "low" }] },
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const el = document.createElement("div");
  const root = createRoot(el);
  let screen = "GPT-test default · demo";
  /** 切换活动项目，模拟快速跳过一个标签。 */
  const render = (projectId: string) => act(async () => root.render(<ModelPicker key={projectId} providerId="codex"
    terminal="pwsh" projectId={projectId} appearance={DEFAULT_EFFORT_APPEARANCE} busy={false}
    screen={() => screen} send={vi.fn()}/>));
  try {
    await render("one");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    await render("two");
    expect(el.childElementCount).toBe(0);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(listModels).toHaveBeenCalledOnce();
    expect(el.childElementCount).toBe(0);
    screen = "GPT-test high · demo";
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(el.querySelector(".cf-model-trigger")?.textContent).toBe("TestHigh");
    expect(el.querySelector(".cf-model-name strong")?.textContent).toBe("High");
    expect(el.querySelector(".cf-model-restore")).toBeNull();
    expect(el.querySelectorAll(".cf-model-header button")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

const grokModels = [
  { id: "grok-old", name: "Grok Old", efforts: ["low", "high"] },
  { id: "grok-new", name: "Grok New", efforts: ["low", "high"] },
  { id: "alias", name: "Alias", efforts: ["low", "high"] },
];

/** 构造 Grok 原生输入框下边线。 */
const bar = (text: string) => "│ > │\n╰──── " + text + " · auto-review ─╯";

/** 挂载单个终端的选择器，由用例推进画面和会话回执。 */
function startPicker(providerId: "grok" | "codex" | "claude", models: object[], props: Partial<React.ComponentProps<typeof ModelPicker>> = {}, catalog = {}) {
  vi.useFakeTimers();
  const modelReceipt = vi.fn().mockResolvedValue({ ok: false });
  const listModels = vi.fn(async () => ({ ok: true, catalog: { models, ...catalog } }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels, modelReceipt } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const screen = vi.fn(() => "");
  const send = vi.fn().mockResolvedValue(true);
  const sessions = new Map<string, ModelSession>();
  let open = false;
  /** 小步推进，让每次界面更新及时生效，时间线与真实启动一致。 */
  const advance = async (ms: number, watch?: () => void) => {
    for (let i = 0; i < ms; i += 100) {
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      watch?.();
    }
  };
  /** 渲染指定终端，传空值表示切到没有选择器的标签。 */
  const render = async (ptyId?: string) => {
    await act(async () => root.render(ptyId ? <ModelPicker key={ptyId} ptyId={ptyId} sessions={sessions} providerId={providerId} terminal="wsl"
      projectId="demo" appearance={DEFAULT_EFFORT_APPEARANCE} busy={false} screen={screen} send={send} {...props}/> : null));
  };
  return {
    el, listModels, modelReceipt, screen, send, sessions, advance, render,
    label: () => el.querySelector(".cf-model-trigger")?.textContent,
    /** 设置会话回执，模拟引擎写入摘要。 */
    receipt: (model: string, effort?: string) => modelReceipt.mockResolvedValue({ ok: true, receipt: { provider: providerId, at: Date.now(), model, effort } }),
    /** 点击菜单里的操作，打开状态由用例指定。 */
    click: async (selector: string, opened = true) => {
      const panel = el.querySelector(".cf-model-panel");
      if (panel) panel.matches = () => open;
      await act(async () => el.querySelector<HTMLButtonElement>(selector)!.click());
      open = opened;
    },
    stop: async () => {
      await act(async () => root.unmount());
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}

it("Grok 启动选择在目录中有效时直接采用，不读旧画面，也不被空屏和手动操作改写", async () => {
  const p = startPicker("grok", grokModels, { initial: { id: "grok-new", effort: "low" } });
  try {
    p.receipt("grok-old", "high");
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.render("one");
    await p.advance(5000);
    expect(p.label()).toBe("Grok newLow");
    p.screen.mockReturnValue("");
    await p.advance(30_000);
    await p.render();
    await p.render("one");
    await p.advance(30_000);
    expect(p.label()).toBe("Grok newLow");
    expect(p.screen).not.toHaveBeenCalled();
    expect(p.modelReceipt).not.toHaveBeenCalled();
  } finally { await p.stop(); }
});

it("Grok 启动时没指定档位，只从状态栏补同一型号", async () => {
  const p = startPicker("grok", grokModels, { initial: { id: "grok-new" } });
  try {
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.render("one");
    await p.advance(8000);
    expect(p.label()).toBe("Grok new");
    p.screen.mockReturnValue(bar("Grok New (low)"));
    await p.advance(20_000);
    expect(p.label()).toBe("Grok newLow");
  } finally { await p.stop(); }
});

it.each([
  ["型号已下架", { id: "grok-gone", effort: "low" }, {}, "Grok Old (high)", "Grok oldHigh"],
  ["档位不支持", { id: "grok-new", effort: "max" }, {}, "Grok New (max)", "Grok new"],
  ["目录已过期", { id: "grok-new", effort: "low" }, { stale: true }, "Grok Old (high)", "Grok oldHigh"],
])("Grok 启动选择%s时按稳定后的状态栏纠正", async (_, initial, catalog, actual, label) => {
  const p = startPicker("grok", grokModels, { initial }, catalog);
  try {
    const before = initial.id === "grok-gone" ? "grok-goneLow" : initial.effort === "max" ? "Grok newMax" : "Grok newLow";
    await p.render("one");
    // 引擎先显示上次的型号，最长约三秒。
    p.screen.mockReturnValue(bar("Alias (high)"));
    await p.advance(3900);
    expect(p.label()).toBe(before);
    p.screen.mockReturnValue(bar(actual));
    await p.advance(1000);
    expect(p.label()).toBe(before);
    // 切走再回来重新等画面稳定，不沿用失效选择。
    await p.render();
    await p.render("one");
    await p.advance(4600);
    expect(p.label()).toBe(label);
    await p.advance(30_000);
    p.screen.mockClear();
    await p.advance(30_000);
    expect(p.screen).not.toHaveBeenCalled();
    expect(p.label()).toBe(label);
  } finally { await p.stop(); }
});

it("Grok 恢复会话先认有效摘要，不受状态栏里上次的型号影响", async () => {
  const p = startPicker("grok", [...grokModels.slice(0, 2), { ...grokModels[2], targetId: "grok-real" }], { resumed: true });
  try {
    p.receipt("grok-real", "low");
    p.screen.mockReturnValue(bar("Grok Old (low)"));
    await p.render("one");
    await p.advance(500);
    expect(p.label()).toBe("Grok realLow");
    await p.advance(30_000);
    expect(p.label()).toBe("Grok realLow");
  } finally { await p.stop(); }
});

it.each([true, false])("Grok 摘要对不上目录或读不到时，同档位的旧型号不会被认下，有摘要 %s", async hasReceipt => {
  const p = startPicker("grok", grokModels, { resumed: true });
  const labels = new Set<string | null | undefined>();
  /** 推进并记录界面上出现过的型号。 */
  const watch = (ms: number) => p.advance(ms, () => labels.add(p.label()));
  try {
    if (hasReceipt) p.receipt("grok-real", "high");
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.render("one");
    await watch(3900);
    p.screen.mockReturnValue("");
    await watch(300);
    p.screen.mockReturnValue(bar("Alias (high)"));
    // 稳定前切走再回来，从头等待。
    await watch(1500);
    await p.render();
    await p.render("one");
    await watch(4600);
    expect(p.label()).toBe("AliasHigh");
    expect(labels).toEqual(new Set([undefined, "AliasHigh"]));
    p.screen.mockReturnValue("");
    await p.render();
    await p.render("one");
    await p.advance(30_000);
    expect(p.label()).toBe("AliasHigh");
  } finally { await p.stop(); }
});

it("Grok 状态栏中途空屏时重新计时，不与之前的结果合并", async () => {
  const p = startPicker("grok", grokModels, { resumed: true });
  try {
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.render("one");
    await p.advance(2000);
    p.screen.mockReturnValue("");
    await p.advance(2000);
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.advance(5000);
    expect(p.label()).toBe("");
    await p.advance(2000);
    expect(p.label()).toBe("Grok oldHigh");
  } finally { await p.stop(); }
});

it.each(["一致", "已变化", "空屏", "已切走", "已主动切换"])("Grok 最后一次探测才读到结果时只追加一次复核：%s", async mode => {
  const p = startPicker("grok", grokModels, { resumed: true });
  try {
    await p.render("one");
    await p.advance(20_000);
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.advance(6000);
    expect(p.label()).toBe("");
    if (mode === "已变化") p.screen.mockReturnValue(bar("Alias (high)"));
    if (mode === "空屏") p.screen.mockReturnValue("");
    if (mode === "已切走") await p.render();
    if (mode === "已主动切换") {
      await p.click('[title="grok-new"]');
      p.receipt("grok-new", "low");
      await p.advance(1000);
    }
    p.screen.mockClear();
    await p.advance(4000);
    expect(p.label()).toBe(mode === "已切走" ? undefined : { 一致: "Grok oldHigh", 已主动切换: "Grok newLow" }[mode] ?? "");
    if (mode === "已切走" || mode === "已主动切换") expect(p.screen).not.toHaveBeenCalled();
    else expect(p.screen).toHaveBeenCalled();
    p.screen.mockClear();
    await p.advance(60_000);
    expect(p.screen).not.toHaveBeenCalled();
  } finally { await p.stop(); }
});

it("Grok 错过启动探测后，打开面板会重新等画面稳定", async () => {
  const p = startPicker("grok", grokModels, { resumed: true });
  try {
    await p.render("one");
    await p.advance(30_000);
    expect(p.label()).toBe("");
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.click(".cf-model-trigger");
    expect(p.label()).toBe("");
    await p.advance(2000);
    p.screen.mockReturnValue(bar("Alias (high)"));
    await p.advance(3000);
    expect(p.label()).toBe("");
    await p.advance(5100);
    expect(p.label()).toBe("AliasHigh");
    expect(p.el.querySelector(".cf-model-list")).toBeTruthy();
  } finally { await p.stop(); }
});

it("Grok 启动中主动切换不会被后续探测改写，对不上的摘要不算切换成功，手动刷新可纠正", async () => {
  const p = startPicker("grok", grokModels, { initial: { id: "grok-gone" } });
  try {
    p.screen.mockReturnValue(bar("Grok Old (high)"));
    await p.render("one");
    await p.advance(1500);
    await p.click(".cf-model-trigger");
    await p.click('[title="grok-new"]');
    expect(p.send).toHaveBeenLastCalledWith("/model grok-new");
    p.receipt("grok-new", "low");
    await p.advance(1000);
    expect(p.label()).toBe("Grok newLow");
    await p.advance(30_000);
    expect(p.label()).toBe("Grok newLow");
    // 摘要写入了目录外的型号，画面仍是切换前的型号，不能算切换成功。
    await p.click(".cf-model-name");
    await p.click('[title="alias"]');
    p.receipt("grok-real", "low");
    p.screen.mockReturnValue(bar("Grok New (low)"));
    await p.advance(9000);
    expect(p.sessions.get("one")).toMatchObject({ current: { id: "grok-new", effort: "low" }, pending: undefined });
    p.screen.mockReturnValue(bar("Alias (low)"));
    await p.advance(30_000);
    expect(p.label()).toBe("Grok newLow");
    await p.click(".cf-model-name");
    await p.click('[aria-label="modelPicker.refresh"]');
    expect(p.label()).toBe("AliasLow");
    expect(p.send).toHaveBeenCalledTimes(2);
  } finally { await p.stop(); }
});

it("Codex 书签和切档回执都没有速度时仍按当前型号展示闪电，打开时核对页脚", async () => {
  const id = "gpt-6.3-astra";
  const models = [{ id, name: "GPT-6.3 Astra", efforts: ["high", "xhigh"], speeds: ["fast"] }];
  const p = startPicker("codex", models, { initial: { id, effort: "xhigh" } });
  try {
    await p.render("one");
    await p.advance(500);
    expect(p.el.querySelector(".cf-speed-trigger")).not.toBeNull();
    expect(p.el.querySelector(".cf-speed-menu [aria-pressed=true]")).toBeNull();
    expect(p.el.querySelector(".cf-speed-badge")).toBeNull();
    expect(p.screen).not.toHaveBeenCalled();
    p.el.querySelector(".cf-model-panel")!.matches = () => true;
    await act(async () => {
      const input = p.el.querySelector("input")!;
      input.valueAsNumber = 0;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await p.advance(400);
    p.receipt(id, "high");
    await p.advance(500);
    expect(p.sessions.get("one")?.current?.effort).toBe("high");
    expect(p.el.querySelector(".cf-speed-trigger")).not.toBeNull();
    p.screen.mockReturnValue("GPT-6.3 Astra high · Context 100% left · Standard");
    await p.click(".cf-model-trigger", false);
    expect(p.el.querySelector(".cf-speed-menu [aria-pressed=true]")?.getAttribute("data-speed")).toBe("standard");
    p.screen.mockReturnValue("GPT-6.3 Astra high fast · demo");
    await p.click(".cf-model-trigger", false);
    expect(p.el.querySelector(".cf-speed-badge")?.getAttribute("aria-label")).toBe("fast");
    expect(p.listModels).toHaveBeenCalledOnce();
    expect(p.send).toHaveBeenCalledOnce();
  } finally { await p.stop(); }
});

it("Codex 固定推理档位也可以选择速度，不借用其他模型的选项", async () => {
  const p = startPicker("codex", [
    { id: "gpt-one", name: "One", efforts: [], speeds: ["fast", "batch"], speedNames: { batch: "Slow Lane" } },
    { id: "gpt-two", name: "Two", efforts: ["high"], speeds: ["ultrafast"] },
  ], { initial: { id: "gpt-one" } });
  try {
    await p.render("one");
    await p.advance(500);
    const menu = p.el.querySelector<HTMLElement>(".cf-speed-menu")!;
    expect(Array.from(menu.querySelectorAll("button"), b => b.dataset.speed)).toEqual(["standard", "fast", "batch"]);
    expect(menu.textContent).toContain("Slow Lane");
    menu.hidePopover = vi.fn();
    await p.click('[data-speed="batch"]');
    expect(p.send.mock.calls).toEqual([["/model --speed=batch"]]);
  } finally { await p.stop(); }
});

it("Claude 只打开原生快速模式菜单，交给用户确认，不自动开关或改模型", async () => {
  const p = startPicker("claude", [{ id: "demo", name: "Demo", efforts: ["high"] }],
    { initial: { id: "demo", effort: "high" } }, { claudeFast: true });
  try {
    await p.render("one");
    await p.advance(500);
    const panel = p.el.querySelector<HTMLElement>(".cf-model-panel")!;
    panel.hidePopover = vi.fn();
    await p.click(".cf-speed-trigger");
    expect(panel.hidePopover).toHaveBeenCalledOnce();
    expect(p.send.mock.calls).toEqual([["/fast"]]);
    expect(p.el.querySelector(".cf-speed-badge")).toBeNull();
    expect(p.sessions.get("one")?.current).toEqual({ id: "demo", effort: "high" });
  } finally { await p.stop(); }
});

it("Codex 二十五秒内没有结果才在第 40 和 60 秒各补查一次", async () => {
  const models = [{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra", efforts: ["low", "xhigh"] }];
  const p = startPicker("codex", models);
  try {
    await p.render("one");
    await p.advance(30_000);
    p.screen.mockClear();
    await p.advance(9000);
    expect(p.screen).not.toHaveBeenCalled();
    await p.advance(3000);
    expect(p.screen).toHaveBeenCalledOnce();
    p.screen.mockReturnValue("GPT-6.3 Astra xhigh · demo");
    await p.advance(17_000);
    expect(p.label()).toBe("");
    await p.advance(3000);
    expect(p.label()).toBe("6.3 AstraExtra high");
    // 已有结果的终端不再补查，两次都没读到也不会继续轮询。
    await p.render("two");
    await p.advance(1000);
    expect(p.label()).toBe("6.3 AstraExtra high");
    p.screen.mockClear().mockReturnValue("");
    await p.advance(90_000);
    expect(p.screen).not.toHaveBeenCalled();
    await p.render("three");
    await p.advance(65_000);
    p.screen.mockClear();
    await p.advance(300_000);
    expect(p.screen).not.toHaveBeenCalled();
  } finally { await p.stop(); }
});

it("Claude 和 Grok 不增加第 40 和 60 秒的补查", async () => {
  for (const providerId of ["claude", "grok"] as const) {
    const p = startPicker(providerId, grokModels);
    try {
      await p.render("one");
      await p.advance(30_000);
      p.screen.mockClear();
      await p.advance(60_000);
      expect(p.screen).not.toHaveBeenCalled();
    } finally { await p.stop(); }
  }
});
