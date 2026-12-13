// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_EFFORT_APPEARANCE } from "@/lib/effort-appearance";
import { modelPreferenceKey } from "@/lib/providers/model-selection";
import { ModelPicker } from "./model-picker";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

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
    await act(async () => { await vi.advanceTimersByTimeAsync(11000); });
    expect(send).toHaveBeenLastCalledWith("/effort medium");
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
    pending: { id: "sonnet", started } }]]);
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
