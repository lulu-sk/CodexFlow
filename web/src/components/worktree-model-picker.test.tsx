// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_EFFORT_APPEARANCE } from "@/lib/effort-appearance";
import { modelLaunchCommand, modelPreferenceKey, readModelChoice } from "@/lib/providers/model-selection";
import { WorktreeModelPicker, worktreeModelQueue, type WorktreeModelPlan } from "./worktree-model-picker";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("Claude 工作区同时恢复项目书签和各实例草稿中的长上下文选择", async () => {
  const key = modelPreferenceKey("demo", "claude", "wsl");
  const home = { id: "opus[1m]" };
  const second = { id: "sonnet[1m]" };
  const models = [home, second].map(({ id }) => ({ id, name: id, efforts: [] }));
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  const plan: WorktreeModelPlan = new Map();
  const root = createRoot(document.createElement("div"));
  try {
    localStorage.setItem(key, JSON.stringify(home));
    localStorage.setItem("worktree." + key, JSON.stringify([null, second]));
    await act(async () => root.render(<WorktreeModelPicker name="Claude" projectId="demo" providerId="claude" terminal="wsl"
      appearance={DEFAULT_EFFORT_APPEARANCE} count={2} plan={plan}/>));
    expect(plan.get("claude")).toEqual([home, second]);
    expect(readModelChoice(key, "claude")).toEqual(home);
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem(key);
    localStorage.removeItem("worktree." + key);
    vi.unstubAllGlobals();
  }
});

it("逐个调档、统一覆盖和恢复书签，复用后新建的实例保留原队列的模型", async () => {
  const key = modelPreferenceKey("demo", "codex", "pwsh");
  const home = { id: "gpt-5", effort: "high" };
  const models = ["gpt-5", "gpt-6"].map(id => ({ id, name: id, efforts: ["low", "high"], defaultEffort: "low" }));
  const listModels = vi.fn().mockResolvedValue({ ok: true, catalog: { models, defaultId: "gpt-6" } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { providers: { listModels } });
  localStorage.setItem(key, JSON.stringify(home));
  const plan: WorktreeModelPlan = new Map([["claude", [{ id: "opus" }]]]);
  const parent = document.createElement("div");
  const root = createRoot(parent);
  const toggle = vi.fn();
  /** 模拟重新打开同一项目或切换环境。 */
  const render = (terminal = "pwsh") => act(async () => root.render(<div onClick={toggle}>
    <WorktreeModelPicker key={terminal} name="Codex" projectId="demo" providerId="codex" terminal={terminal}
      appearance={DEFAULT_EFFORT_APPEARANCE} count={2} plan={plan}/>
  </div>));
  /** 按界面文案选择实例、模型或恢复操作。 */
  const click = (text: string) => act(async () => {
    const button = Array.from(parent.querySelectorAll("button")).find(b => b.textContent === text);
    expect(button).toBeDefined();
    button!.click();
  });
  try {
    await render();
    expect(plan.get("codex")).toEqual([home, home]);
    expect(parent.querySelector(".cf-model-option small")?.textContent).toBe("modelPicker.projectDefault");
    expect(parent.querySelectorAll(".cf-model-option small")).toHaveLength(1);
    await click("#2");
    await click("6");
    const slider = parent.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "1");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const second = { id: "gpt-6", effort: "high" };
    expect(plan.get("codex")).toEqual([home, second]);
    expect(parent.querySelector("[popovertarget]")?.textContent).toBe("modelPicker.mixed");
    expect(readModelChoice(key, "codex")).toEqual(home);
    const queue = worktreeModelQueue(["codex", "codex", "claude"], plan);
    await render("wsl");
    expect(plan.get("codex")).toEqual([undefined, undefined]);
    expect(queue.slice(1)).toEqual([second, { id: "opus" }]);
    expect(modelLaunchCommand("codex", "codex --yolo", queue[1])).toBe("codex --yolo --model gpt-6 -c model_reasoning_effort=high");
    await render();
    expect(plan.get("codex")).toEqual([home, second]);
    await click("6");
    const both = { ...second, effort: "low" };
    expect(plan.get("codex")).toEqual([both, both]);
    await click("modelPicker.resetChoice");
    expect(plan.get("codex")).toEqual([home, home]);
    await click("6");
    await act(async () => parent.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    expect(readModelChoice(key, "codex")).toEqual(both);
    expect(toggle).not.toHaveBeenCalled();
    listModels.mockRejectedValueOnce(new Error("offline"));
    await render("wsl");
    expect(parent.querySelector("[popovertarget]")?.textContent).toBe("modelPicker.default");
    expect(plan.get("codex")).toEqual([undefined, undefined]);
    listModels.mockResolvedValueOnce({ ok: false, error: "unsupported" });
    await render();
    expect(parent.querySelector("[popovertarget]")).toBeNull();
    expect(plan.get("codex")).toEqual([undefined, undefined]);
    listModels.mockRejectedValueOnce(new Error("offline"));
    await render("wsl");
    listModels.mockResolvedValueOnce({ ok: true, catalog: { models: [models[0]] } });
    await render();
    expect(plan.get("codex")).toEqual([undefined, undefined]);
    expect(parent.querySelector(".cf-model-option small")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem(key);
    localStorage.removeItem("worktree." + key);
    vi.unstubAllGlobals();
  }
});
