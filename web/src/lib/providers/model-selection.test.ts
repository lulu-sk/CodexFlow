import { expect, it, vi } from "vitest";
import { canRestoreModel, chooseModel, modelCommand, modelLaunchCommand, modelPromptReady, parseModelChoice, readCodexStatus, readModelStatus } from "./model-selection";
import { agentPromptHasText, agentPromptReady, sendNativeModelCommand } from "./model-terminal";

it.each([
  ["codex", ["──────", "› 还没写完", "──────"], 1],
  ["gemini", ["▄▄▄▄▄", " >   还没写完", "▀▀▀▀▀", "sandbox /model"], 1],
  ["claude", ["──────", "❯ 还没写完", "  续行", "──────", "? for shortcuts"], 2],
  ["grok", ["╭──────╮", "│ ❯ 还没写完 │", "╰── Demo (low) ──╯"], 1],
  ["antigravity", ["──────", "> 还没写完", "──────", "? for shortcuts"], 1],
] as const)("%s 可识别终端中没写完的正文", (provider, lines, cursorAbsY) => {
  const screen = { lines: [...lines], cursorAbsY, startAbsY: 0, cursorX: lines[cursorAbsY].length };
  expect(agentPromptReady(screen, provider)).toBe(false);
  expect(agentPromptHasText(screen, provider)).toBe(true);
  expect(agentPromptHasText({ ...screen, lines: [...lines, "Enter to confirm"] }, provider)).toBe(false);
});

it("Codex 和 Gemini 的原生示例仍按画面判空，不要求光标停在开头", () => {
  const pos = { startAbsY: 0, cursorAbsY: 1, cursorX: 8 };
  expect(agentPromptReady({ ...pos, lines: ["──────", "› Build anything", "──────"] }, "codex")).toBe(true);
  expect(agentPromptReady({ ...pos, lines: ["▄▄▄▄▄", " >   Type your message or @path/to/file", "▀▀▀▀▀", "sandbox /model"] }, "gemini")).toBe(true);
});

it("菜单、暗色建议和未绘制完的提示符不会误报为用户输入", () => {
  for (const lines of [["──────", "❯ 1. Yes", "2. No", "enter to confirm · esc to cancel"], ["", "❯"], ["", "PS >"]])
    expect(agentPromptHasText({ lines, startAbsY: 0, cursorAbsY: 1 }, "claude")).toBe(false);
  expect(agentPromptHasText({ lines: ["──────", "❯ 示例", "──────"], cursorTailDim: true, startAbsY: 0, cursorAbsY: 1 }, "claude")).toBe(false);
});

it.each([true, false])("Claude 隐藏光标时仍须核对空框和原生页脚，全屏 %s", full => {
  const screen = { bufferType: full ? "alternate" : "normal", cursorAbsY: 0, startAbsY: 0,
    lines: ["✻ Working…", "", "──────", "❯ ", "──────", "auto mode on (shift+tab to cycle)" + (full ? "" : " · esc to interrupt")] };
  expect(agentPromptReady(screen, "claude", !full)).toBe(true);
  if (!full) expect(agentPromptReady(screen, "claude")).toBe(false);
  screen.lines[3] = "❯ draft";
  expect(agentPromptReady(screen, "claude", !full)).toBe(false);
  screen.lines[3] = "❯";
  screen.lines[1] = "Do you trust this folder?";
  expect(agentPromptReady(screen, "claude", !full)).toBe(false);
});

it.each([
  ["alternate", 0, "❯", "⏵⏵ bypass permissions on · 2 background tasks · ↓ to manage"],
  ["alternate", 4, "❯", "⏵⏵ bypass permissions on · 2 shells · ← for agents · ↓ to manage"],
  ["alternate", 0, "❯", "⏵⏵ bypass permissions on · 1 background agent · ↓ to manage"],
  ["alternate", 0, ">", "⏸ manual mode on · 2 monitors · ← for agents"],
  ["alternate", 0, "❯", "⏸ manual mode on · 1 MCP task · ↓ to manage"],
  ["alternate", 0, "❯", "⏸ manual mode on · 1 background dynamic workflow · ↓ to manage"],
  ["alternate", 0, ">", "⏸ manual mode on · 2 cloud dynamic workflows · ← for agents"],
  ["alternate", 0, "❯", "⏸ manual mode on · 1 Artifact comment monitor · ↓ to manage"],
  ["normal", 4, ">", "⏸ manual mode on · 1 shell · ← for …"],
] as const)("Claude 后台任务不占用空框，光标在 %s 第 %i 行", (bufferType, cursorAbsY, prompt, footer) => {
  const lines = ["完成", "──────", prompt, "──────", footer];
  const screen = { lines, bufferType, cursorAbsY, startAbsY: 0 };
  expect(agentPromptReady(screen, "claude")).toBe(true);
  for (const [row, text] of [[1, ""], [2, prompt + " 草稿"], [3, ""], [4, "↓ to manage"],
    [4, "⏵⏵ bypass permissions on · 1 shell · esc to…"], [4, footer + " · esc to interrupt"], [4, footer + " · Enter to confirm"]] as const) {
    const copy = lines.slice();
    copy[row] = text;
    expect(agentPromptReady({ ...screen, lines: copy }, "claude")).toBe(false);
  }
});

it("Claude 后台任务的导航提示逐列截断时仍能收信，不能把其他操作当作导航", () => {
  const lines = ["完成", "──────", "❯", "──────", ""];
  const screen = { lines, bufferType: "alternate", cursorAbsY: 0, startAbsY: 0 };
  const prefix = "⏵⏵ bypass permissions on · 1 shell · ";
  lines[4] = prefix + "↓ to mana…      ◯ IDE connected";
  expect(agentPromptReady(screen, "claude")).toBe(true);
  for (const nav of ["↓ to manage", "← for agents"]) {
    for (let end = 1; end < nav.length; end++) {
      lines[4] = prefix + nav.slice(0, end) + "…";
      expect(agentPromptReady(screen, "claude")).toBe(true);
    }
  }
  for (const hint of ["…", "↓ to delete…", "←", "esc t…", "esc to interrupt · ↓ to mana…"]) {
    lines[4] = prefix + hint;
    expect(agentPromptReady(screen, "claude")).toBe(false);
  }
});

it.each(["❯", ">"])("Claude 隐藏光标和窄屏中断提示仅允许明确插话，提示符 %s", prompt => {
  for (const footer of ["(shift+tab to cycle) · esc to…", "1 shell · esc to interrupt", "1 shell · esc to…", "1 shell · esc to i…"]) {
    const lines = ["✻ Thinking… (12s…)", "──────", prompt, "──────", "⏵⏵ bypass permissions on · " + footer];
    const screen = { lines, bufferType: "alternate", cursorAbsY: 0, startAbsY: 0 };
    expect(agentPromptReady(screen, "claude")).toBe(false);
    expect(agentPromptReady(screen, "claude", true)).toBe(true);
    lines[0] = "✻ Fixing Esc key… (12s)";
    expect(agentPromptReady(screen, "claude", true)).toBe(true);
    lines[4] += " · Enter to confirm";
    expect(agentPromptReady(screen, "claude", true)).toBe(false);
    lines[4] = "(shift+tab to cycle) · esc to ca…";
    expect(agentPromptReady(screen, "claude", true)).toBe(false);
    lines[0] = "✻ Thinking… (5s · esc to…";
    expect(agentPromptReady(screen, "claude", true)).toBe(false);
  }
});

it("Claude 上轮解释快捷键不影响回信，真正的工作状态和审批仍需等待", () => {
  const lines = ["说明 esc to interrupt 的用法", "──────", "❯", "──────", "⏵⏵ bypass permissions on · 1 shell · ↓ to manage"];
  const screen = { lines, bufferType: "alternate", cursorAbsY: 0, startAbsY: 0 };
  expect(agentPromptReady(screen, "claude")).toBe(true);
  for (const hint of ["✻ Working… (esc to interrupt)", "❯ 1. Allow once", "Enter to confirm"]) {
    lines[0] = hint;
    expect(agentPromptReady(screen, "claude")).toBe(false);
  }
});

it("Claude 光标在输入行时也不能把截断的取消提示当成空闲", () => {
  const lines = ["──────", "❯", "──────", "⏵⏵ bypass permissions on · 1 shell · esc to…"];
  expect(agentPromptReady({ lines, cursorAbsY: 1, startAbsY: 0 }, "claude")).toBe(false);
});

it("WSL Claude 刚粘贴过长文时，灰字下方的展开提示仍属于空框", () => {
  const lines = ["──────", "❯\u00a0ok", "──────", "  paste again to expand"];
  const screen = { lines, bufferType: "alternate", startAbsY: 0, cursorAbsY: 1, cursorX: 2, cursorTailDim: true };
  expect(agentPromptReady(screen, "claude")).toBe(true);
  expect(agentPromptReady({ ...screen, cursorTailDim: false }, "claude")).toBe(false);
  for (const [i, value] of [[0, ""], [2, ""], [3, "paste again to expand text"], [3, "Enter to confirm"]] as const) {
    const copy = lines.slice();
    copy[i] = value;
    expect(agentPromptReady({ ...screen, lines: copy }, "claude")).toBe(false);
  }
});

it("WSL Gemini 光标留在启动提示时，仍严格核对底部输入框、模型栏和草稿", () => {
  const lines = ["Tips for getting started:", "1. Create GEMINI.md files", "2. /help for more information",
    "3. Ask coding questions, edit code or run commands", "4. Be specific for the best results", "✦ ok", "──────",
    " Shift+Tab to accept edits", "", " >   Type your message or @path/to/file", "", " workspace  sandbox  /model",
    " ~/work  no sandbox  gemini-2.5-pro", "", "", ""];
  const screen = { lines, bufferType: "normal", startAbsY: 0, cursorAbsY: 3, cursorX: 0 };
  expect(agentPromptReady(screen, "gemini")).toBe(true);
  expect(agentPromptReady({ ...screen, cursorX: 4 }, "gemini")).toBe(false);
  for (const [i, value] of [[0, ""], [3, "PS >"], [5, "Enter to confirm"], [6, ""], [8, "draft"], [9, "> draft"],
    [10, "draft"], [11, " /model"], [12, "other"], [13, "shell >"]] as const) {
    const copy = lines.slice();
    copy[i] = value;
    expect(agentPromptReady({ ...screen, lines: copy }, "gemini")).toBe(false);
  }
});

it.each(["└─ Grok 4.6 (high) · auto-review─┘", "╰─ Grok 4.6 (high) · auto-revi…─╯"])("Grok 窄屏底框 %s 不挡住空输入行", border => {
  const lines = ["┌──────┐", "│ >   │", border];
  const screen = { lines, cursorAbsY: 1, startAbsY: 0, cursorX: 6 };
  expect(agentPromptReady(screen, "grok")).toBe(true);
  lines[1] = "│ > 草稿 │";
  expect(agentPromptReady(screen, "grok")).toBe(false);
  expect(agentPromptHasText(screen, "grok")).toBe(true);
});

it.each(["Grok 4.6 (high) · auto-…", "grok-4.6 · auto-review · 15 / 500k (0%) · ctrl+…", "auto-review · ctrl+o transcript"])("Grok 简约模式仅在原生空闲提示下接收回信 %s", footer => {
  const lines = ["Press Enter to select an option.", "Worked for 3.8s", "minimal · /help", ">", footer, ""];
  const screen = { lines, bufferType: "normal", cursorAbsY: 3, startAbsY: 0, cursorX: 2 };
  expect(agentPromptReady(screen, "grok")).toBe(true);
  lines[3] = "> Press Enter to select an option.";
  expect(agentPromptReady({ ...screen, cursorTailDim: true }, "grok")).toBe(true);
  expect(agentPromptReady(screen, "grok")).toBe(false);
  lines[3] = ">";
  lines[2] = "- Waiting for response… 0.5s";
  expect(agentPromptReady(screen, "grok")).toBe(false);
  expect(agentPromptReady(screen, "grok", true)).toBe(true);
});

it.each([
  ["minimal · /fullscreen to go back · /help", "Grok 4.6 (high) · auto-review · ctrl+o transcript"],
  ["minimal · /fullsc…", "Grok 4.6 (high) ·…"],
  ["minimal · auto-set on JetBrains/Windows due to JetBrains mouse reporting is…", "auto-review · ctrl+o transcript"],
])("Grok 从全屏切回或自动进入简约模式后仍认原生提示 %s", (tip, footer) => {
  const lines = [tip, ">", footer];
  const screen = { lines, bufferType: "normal", cursorAbsY: 1, startAbsY: 0, cursorX: 2 };
  expect(agentPromptReady(screen, "grok")).toBe(true);
  lines[0] = "minimal · Waiting for response…";
  expect(agentPromptReady(screen, "grok")).toBe(false);
});

it("Grok 灰色建议允许接收回信，真实草稿和运行中的停止按钮都必须拦截", () => {
  const lines = ["", "", "  ┌─────────────┐", "  │ > Local t…  │", "  └─ Grok 4.6…─┘"];
  const screen = { lines, cursorAbsY: 3, startAbsY: 0, cursorX: 6, cursorTailGray: true };
  expect(agentPromptReady(screen, "grok")).toBe(true);
  expect(agentPromptReady({ ...screen, cursorTailGray: false }, "grok")).toBe(false);
  lines[0] = "- Waiting for response… 0.4s [stop]";
  expect(agentPromptReady(screen, "grok")).toBe(false);
  expect(agentPromptReady(screen, "grok", true)).toBe(true);
});

it("Antigravity 只认与边框宽度吻合的灰色省略提示，保留移回行首的同名草稿", () => {
  const rule = "─".repeat(48);
  const lines = [rule, "> Accept-edits mode: file edits auto-approve...", rule, "? for shortcuts"];
  const screen = { lines, cursorAbsY: 1, startAbsY: 0, cursorX: 2, cursorTailGray: true };
  expect(agentPromptReady(screen, "antigravity")).toBe(true);
  for (const change of [{ cursorX: 3 }, { cursorTailGray: false }, { lines: [rule, "> Accept-edits mode: ...", rule, lines[3]] },
    { lines: [rule, lines[1], rule + "─", lines[3]] }, { lines: [...lines, "Allow once"] }])
    expect(agentPromptReady({ ...screen, ...change }, "antigravity")).toBe(false);
  expect(agentPromptHasText({ ...screen, cursorTailGray: false }, "antigravity")).toBe(true);
});

it("原生输入框上方的历史警告不等于正在执行，实际运行提示仍阻止回信", () => {
  const lines = ['⎿  "正在运行" is no longer available.', "", "──────", ">", "──────", "? for shortcuts"];
  const screen = { lines, cursorAbsY: 3, startAbsY: 0, cursorX: 2 };
  expect(agentPromptReady(screen, "antigravity")).toBe(true);
  lines[0] = "可以按 esc to cancel 中断操作。";
  expect(agentPromptReady(screen, "antigravity")).toBe(true);
  lines[0] = "Enter to select is a menu shortcut.";
  expect(agentPromptReady(screen, "antigravity")).toBe(true);
  lines[0] = "正在运行 2 个进程。";
  expect(agentPromptReady(screen, "antigravity")).toBe(true);
  for (const status of ["正在运行…", "Allow once", "Do you trust this folder?", "esc to cancel"]) {
    lines[0] = status;
    expect(agentPromptReady(screen, "antigravity")).toBe(false);
    lines[0] = "";
    lines[5] = status;
    expect(agentPromptReady(screen, "antigravity")).toBe(false);
    lines[5] = "? for shortcuts";
  }
});

it("Antigravity 忙时仅在同一轮次的原生空框允许追加", () => {
  const screen = { cursorAbsY: 1, startAbsY: 0, cursorX: 2, lines: ["──────", ">", "──────", "esc to cancel   Gemini"] };
  expect(agentPromptReady(screen, "antigravity")).toBe(false);
  expect(agentPromptReady(screen, "antigravity", true)).toBe(true);
  for (const flag of ["⚑ 1 needs you", "⚑ 2 need you"]) {
    screen.lines[3] = "esc to cancel   Gemini · " + flag + " · alt+[ agents";
    expect(agentPromptReady(screen, "antigravity", true)).toBe(false);
    screen.lines[3] = "? for shortcuts · " + flag;
    expect(agentPromptReady(screen, "antigravity")).toBe(false);
  }
  screen.lines[3] = "Enter to confirm · Esc to cancel";
  expect(agentPromptReady(screen, "antigravity", true)).toBe(false);
});

it("模型或档位失效时不展示一键返回，变体按完整编号验证", () => {
  const model = { id: "test", name: "Test", efforts: ["low", "high"] };
  const saved = { id: "test", effort: "high" };
  expect(canRestoreModel("codex", model, { id: "old" })).toBe(false);
  expect(canRestoreModel("codex", model, { ...saved, effort: "max" })).toBe(false);
  expect(canRestoreModel("grok", model, saved)).toBe(true);
  expect(canRestoreModel("claude", model, saved)).toBe(true);
  expect(canRestoreModel("antigravity", model, saved)).toBe(false);
  expect(canRestoreModel("antigravity", { ...model, variants: { high: "test-high" } }, { ...saved, id: "test-high" })).toBe(true);
  expect(canRestoreModel("gemini", model, { id: "test" })).toBe(true);
});

it("新建应用模型和强度，保留已有参数、自定义命令和历史恢复", () => {
  const pick = { id: "test", effort: "high" };
  expect(modelLaunchCommand("codex", "codex --yolo", pick)).toBe("codex --yolo --model test -c model_reasoning_effort=high");
  expect(modelLaunchCommand("grok", "grok", pick)).toBe("grok --model test --effort high");
  expect(modelLaunchCommand("codex", "codex", { ...pick, speed: "ultrafast" }))
    .toBe("codex --model test -c model_reasoning_effort=high -c service_tier=ultrafast");
  expect(modelLaunchCommand("codex", "codex", { id: "test", speed: "standard" })).toBe("codex --model test -c service_tier=default");
  expect(() => modelLaunchCommand("codex", "codex", { ...pick, speed: "fast; exit" })).toThrow();
  expect(modelLaunchCommand("codex", "codex resume", pick)).toBe("codex resume");
  expect(modelLaunchCommand("claude", "custom", pick)).toBe("custom");
  expect(modelLaunchCommand("gemini", "gemini", { id: "a;exit" })).toBe("gemini");
});

it("Claude 新建会话保护方括号，交互切换原样发送，其他引擎保持校验", () => {
  const pick = { id: "opus[1m]", effort: "high" };
  expect(parseModelChoice(pick, "claude")).toEqual(pick);
  expect(modelLaunchCommand("claude", "claude", pick)).toBe('claude --model "opus[1m]" --effort high');
  expect(modelCommand("claude", pick, false)).toBe("/model opus[1m]");
  for (const provider of ["codex", "grok", "gemini", "antigravity"] as const) {
    const base = provider === "antigravity" ? "agy" : provider;
    expect(parseModelChoice(pick, provider)).toBeUndefined();
    expect(modelLaunchCommand(provider, base, pick)).toBe(base);
    expect(modelCommand(provider, pick, false)).toBe("");
  }
  for (const id of ["opus[1m][1m]", "opus[1m]\r/exit", "opus[other]", 'opus"[1m]']) {
    expect(parseModelChoice({ id }, "claude")).toBeUndefined();
    expect(modelLaunchCommand("claude", "claude", { id })).toBe("claude");
    expect(modelCommand("claude", { id }, false)).toBe("");
  }
});

it("每次只生成一条操作，不将模型名误作提问", () => {
  const pick = { id: "test", effort: "high" };
  expect(modelCommand("codex", pick, true)).toBe("/model --reasoning=high");
  expect(modelCommand("codex", pick, false)).toBe("/model test --reasoning=high");
  expect(modelCommand("claude", pick, true)).toBe("/effort high");
  expect(modelCommand("grok", pick, false)).toBe("/model test high");
  expect(modelCommand("grok", pick, true)).toBe("/model test high");
  expect(modelCommand("gemini", pick, false)).toBe("/model set test");
  const variant = chooseModel({ id: "test", name: "Test", efforts: ["low"], variants: { low: "test-low" } }, "low");
  expect(modelLaunchCommand("antigravity", "agy", variant)).toBe("agy --model test-low");
  expect(modelCommand("antigravity", variant, false)).toBe("/model");
  expect(modelCommand("claude", { id: "test\r/exit" }, false)).toBe("");
});

it("按引擎识别状态，忽略历史里的指令和草稿", () => {
  const model = { id: "sonnet", name: "Sonnet", efforts: ["high", "low"] };
  expect(readModelStatus("claude", "⎿ Set model to Sonnet 5.5\n❯ /model opus\n● high · /effort\n─────\n❯", [model])).toEqual({ id: "sonnet", effort: "high" });
  expect(readModelStatus("claude", "❯ /model sonnet", [model])).toBeUndefined();
  expect(readModelStatus("grok", "╰──── Grok 4.5 (low) ─╯", [{ ...model, id: "grok", name: "Grok 4.5" }])).toEqual({ id: "grok", effort: "low" });
  expect(readModelStatus("grok", "╰──── Grok 4.5 (low) · auto-review ─╯", [{ ...model, id: "grok", name: "Grok 4.5" }])).toEqual({ id: "grok", effort: "low" });
  expect(readModelStatus("grok", "└──── Grok 4.6 (high) · auto-review ─┘", [{ ...model, id: "grok", name: "Grok 4.6" }])).toEqual({ id: "grok", effort: "high" });
  expect(readModelStatus("claude", "▝▜██▀  Opus 5.5 · API Usage Billing\n◐ low · /effort", [
    { ...model, id: "default", name: "Default", resolvedModel: "claude-opus-5-5" },
  ])).toEqual({ id: "default", displayName: "Opus", effort: "low", inferred: true });
  const agy = [{ ...model, name: "Gemini 4 Neon", variants: { high: "neon-high" } }];
  for (const prefix of ["? for shortcuts   ", "  ? for shortcuts   ", "  esc to cancel   ", "   "])
    for (const footer of ["Gemini 4 Neon · high", "auto · Gemini 4 Neon (High)"])
      expect(readModelStatus("antigravity", "⎿ Model set to Gemini 4 Carbon (Medium)\n>\n" + prefix + footer + "\nproject", agy))
        .toEqual({ id: "neon-high", effort: "high" });
  expect(readModelStatus("antigravity", "  ⎿ Model set to Gemini 4 Neon (High)\n> /model", agy)).toBeUndefined();
  expect(readModelStatus("gemini", "sandbox /model\nno sandbox   Auto\n\n", [{ ...model, id: "auto", name: "Auto" }])).toEqual({ id: "auto" });
  expect(modelPromptReady("│ > draft │", "╰──── Grok 4.5 (low) ─╯", "grok")).toBe(false);
  expect(modelPromptReady("> draft", "? for shortcuts", "antigravity")).toBe(false);
});

it("Claude 按回执和横幅区分长上下文、普通及跟随默认，兼容没有单独长上下文选项的版本", () => {
  const models = ["default", "sonnet", "sonnet[1m]"].map(id => ({ id, name: id, efforts: [] }));
  const result = "⎿ Set model to Sonnet 4.6 (1M context)";
  const receipt = { at: 1, model: "Sonnet", followsDefault: false, longContext: true };
  expect(readModelStatus("claude", "", models, undefined, receipt)?.id).toBe("sonnet[1m]");
  expect(readModelStatus("claude", "▝▜██▀ Sonnet 4.6 (1M context) · API Usage Billing", models)?.id).toBe("sonnet[1m]");
  expect(readModelStatus("claude", result, models)?.id).toBe("sonnet[1m]");
  expect(readModelStatus("claude", result + " (default)", models)?.id).toBe("default");
  expect(readModelStatus("claude", result, models, undefined, { at: 2, model: "Sonnet" })?.id).toBe("sonnet");
  expect(readModelStatus("claude", result, models.slice(0, 2))?.id).toBe("sonnet");
});

it("Claude 长上下文回执按完整型号和版本匹配，只在同款候选中优先选本次请求", () => {
  const full = "claude-sonnet-4-6[1m]";
  const models = ["sonnet", "claude-sonnet-4-5[1m]", full].map(id => ({ id, name: id, efforts: [] }));
  const receipt = { at: 1, model: "Sonnet 4.6", longContext: true };
  const header = "▝▜██▀ Sonnet 4.6 (1M context) · API Usage Billing";
  expect(readModelStatus("claude", header, models)?.id).toBe(full);
  expect(readModelStatus("claude", "", models, undefined, receipt)?.id).toBe(full);
  expect(readModelStatus("claude", "⎿ Set model to claude-sonnet-4-6[1m]", models)?.id).toBe(full);
  const alias = { id: "sonnet[1m]", name: "Sonnet (1M context)", resolvedModel: "claude-sonnet-4-6", efforts: [] };
  expect(readModelStatus("claude", header, [alias, ...models], { id: full })?.id).toBe(full);
  expect(readModelStatus("claude", "", [...models, alias], undefined, receipt, false, alias.id)?.id).toBe(alias.id);
  expect(readModelStatus("claude", "", [...models, alias], undefined, receipt, false, models[1].id)?.id).toBe(full);
  expect(readModelStatus("claude", header, [{ ...alias, id: "custom[1m]" }])?.id).toBe("custom[1m]");
});

it.each([
  ["4.5", "claude-sonnet-4-5-20250929"], ["4.6", "us.anthropic.claude-sonnet-4-6"],
  ["4.5", "anthropic.claude-sonnet-4-5-20250929-v1:0"],
])("Claude %s 长上下文回执识别带日期和云平台标记的 %s，保留原编号", (version, resolvedModel) => {
  const regular = { id: "sonnet", name: "Sonnet", efforts: [] };
  const receipt = { at: 1, model: "Sonnet " + version, longContext: true };
  for (const option of [{ id: resolvedModel + "[1m]" }, { id: "sonnet[1m]", resolvedModel }]) {
    const models = [regular, { ...regular, ...option }];
    expect(readModelStatus("claude", "", models, undefined, receipt)?.id).toBe(option.id);
    expect(readModelStatus("claude", `▝▜██▀ Sonnet ${version} (1M context) · API Usage Billing`, models)?.id).toBe(option.id);
  }
});

it("Claude 恢复同一实际型号时尊重长上下文标记，没有标记时优先普通项", () => {
  const resumedModel = "claude-sonnet-4-6";
  const models = ["sonnet[1m]", "sonnet"].map(id => ({ id, name: id, resolvedModel: resumedModel, efforts: [] }));
  expect(readModelStatus("claude", "", models, undefined, { at: 0, resumedModel })?.id).toBe("sonnet");
  expect(readModelStatus("claude", "", [models[1], models[0]], undefined, { at: 0, resumedModel, longContext: true })?.id).toBe("sonnet[1m]");
  const defaults = [models[0], { id: "default", name: "Default", resolvedModel: resumedModel, efforts: [] }];
  expect(readModelStatus("claude", "", defaults, undefined, { at: 0, resumedModel })?.id).toBe("default");
  expect(readModelStatus("claude", "", defaults, undefined, { at: 0, resumedModel, longContext: true })?.id).toBe("sonnet[1m]");
});

it("Claude 默认目标随引擎变化，缺少解析信息时不猜测", () => {
  const alias = { id: "default", name: "Default", efforts: ["low"], resolvedModel: "claude-sonnet-5-5" };
  const header = "▝▜██▀ Sonnet 5.5 · API Usage Billing";
  expect(readModelStatus("claude", header, [alias])).toMatchObject({ id: "default", displayName: "Sonnet" });
  expect(readModelStatus("claude", header.replace("Sonnet", "Opus"), [{ ...alias, resolvedModel: undefined }])).toBeUndefined();
  const models = [alias, { id: "sonnet", name: "Sonnet", efforts: [] }];
  expect(readModelStatus("claude", header, models)?.id).toBe("sonnet");
  expect(readModelStatus("claude", "", models, undefined, { at: 1, model: "Sonnet", followsDefault: true }))
    .toEqual({ id: "default", displayName: "Default (Sonnet)" });
  expect(modelCommand("claude", alias, false)).toBe("/model default");
});

it("Claude 跟随默认和固定同款模型分开显示，调档时保留已确认的默认选择", () => {
  const models = ["default", "opus"].map(id => ({ id, name: id, efforts: ["low", "xhigh"] }));
  const current = readModelStatus("claude", "⎿ Set model to Opus 5.5 (default) and saved as your default for new sessions", models);
  expect(current).toEqual({ id: "default", displayName: "Default (Opus)" });
  expect(readModelStatus("claude", "▝▜██▀ Opus 5.5 with xhigh effort · API Usage Billing", models, current))
    .toEqual({ ...current, effort: "xhigh" });
  expect(readModelStatus("claude", "▝▜██▀ Fable 5.2 with low effort · API Usage Billing", models, current)).toBeUndefined();
  expect(readModelStatus("claude", "⎿ Set model to Opus 5.5 and saved as your default for new sessions", models, current))
    .toEqual({ id: "opus" });
  expect(readModelStatus("claude", "⎿ Set model to Opus 5.5", models, current, { at: 1, effort: "xhigh" }))
    .toEqual({ ...current, effort: "xhigh" });
  expect(readModelStatus("claude", "", models, current, { at: 2, model: "Opus", followsDefault: false }))
    .toEqual({ id: "opus" });
});

it("按回执精确匹配当前引擎的模型和变体，拒绝歧义、未知档位和其他引擎", () => {
  const model = { id: "demo", name: "Demo", efforts: ["low", "high"], variants: { low: "a", high: "b" } };
  const receipt = { provider: "antigravity", at: 1, effort: "high" } as const;
  expect(readModelStatus("antigravity", "", [model], { id: "a" }, receipt)).toEqual({ id: "b", effort: "high" });
  expect(readModelStatus("antigravity", "", [model], undefined, receipt)).toBeUndefined();
  expect(readModelStatus("grok", "", [model], undefined, receipt)).toBeUndefined();
  const grok = { provider: "grok", at: 2, model: "Demo", effort: "high" } as const;
  expect(readModelStatus("grok", "", [model, { ...model, id: "other" }], undefined, grok)).toBeUndefined();
  expect(readModelStatus("grok", "", [model], undefined, { ...grok, effort: "unknown" })).toBeUndefined();
  expect(readModelStatus("gemini", "", [model], undefined, { provider: "gemini", at: 3, model: "demo" })).toEqual({ id: "demo" });
});

it("Agy 企业目录按完整名称区分固定档位和编排模式，不把规划模型当成当前项", () => {
  const models = ["Demo (Medium)", "Demo (High)", "Orchestrator"].map((name, i) => ({ id: String(i), name, efforts: [] }));
  const receipt = { provider: "antigravity", at: 1, model: "Demo", effort: "medium" } as const;
  expect(readModelStatus("antigravity", "", models, undefined, receipt)).toEqual({ id: "0" });
  expect(readModelStatus("antigravity", "", models, undefined, { ...receipt, effort: "low" })).toBeUndefined();
  expect(readModelStatus("antigravity", "", [...models, models[0]], undefined, receipt)).toBeUndefined();
  for (const mode of ["auto", "accept-edits", "plan"]) {
    const prefix = "? for shortcuts    " + mode + " · ";
    expect(readModelStatus("antigravity", prefix + "Demo (High)", models)).toEqual({ id: "1" });
    expect(readModelStatus("antigravity", prefix + "Orchestrator · Demo (High)", models)).toEqual({ id: "2" });
  }
});

it("Agy 只允许完整输入框内的原生模式提示，拒绝草稿、审批和多行输入", () => {
  for (const hint of ["Auto mode: edits & safe commands auto-approved", "Accept-edits mode: file edits auto-approved", "Plan mode: research & plan only"]) {
    const line = "> " + hint + " (shift+tab to cycle)";
    const lines = ["──────", line, "──────", "? for shortcuts     auto · Demo (High)"];
    const screen = { lines, startAbsY: 0, cursorAbsY: 1, cursorX: 2 };
    expect(agentPromptReady(screen, "antigravity")).toBe(true);
    expect(agentPromptReady({ ...screen, cursorX: line.length }, "antigravity")).toBe(false);
    lines[1] += " draft";
    expect(agentPromptReady(screen, "antigravity")).toBe(false);
    lines[1] = line;
    lines.push("Allow once");
    expect(agentPromptReady(screen, "antigravity")).toBe(false);
    lines.pop();
    lines.splice(2, 0, "draft");
    expect(agentPromptReady(screen, "antigravity")).toBe(false);
  }
});

it("旧版 Gemini 反向边框只接受原生页脚上方的单行空框", () => {
  const lines = ["Shift+Tab to accept edits", "▀▀▀▀▀", " >   Type your message or @path/to/file", "▄▄▄▄▄", " workspace  sandbox  /model", " demo  no sandbox  gemini-2.5-pro", ""];
  const screen = { lines, startAbsY: 0, cursorAbsY: 6 };
  expect(agentPromptReady(screen, "gemini")).toBe(true);
  expect(agentPromptReady({ ...screen, cursorAbsY: 5 }, "gemini")).toBe(true);
  expect(agentPromptReady({ ...screen, cursorAbsY: 3 }, "gemini")).toBe(false);
  for (const [i, value] of [[0, "Enter to confirm"], [1, ""], [2, "> draft"], [3, ""], [4, " /model"]] as const) {
    const copy = lines.slice();
    copy[i] = value;
    expect(agentPromptReady({ ...screen, lines: copy }, "gemini")).toBe(false);
  }
  lines.splice(3, 0, "draft");
  expect(agentPromptReady(screen, "gemini")).toBe(false);
});

it.each(["▄", "─"])("Gemini 窄屏隐藏模型列时，框线 %s 必须配齐模式栏与沙箱值", edge => {
  const lines = ["完成", "─".repeat(48), " plan Shift+Tab to manual", "", edge.repeat(48), " >   Type your message or @path/to/file",
    (edge === "▄" ? "▀" : edge).repeat(48), " workspace (/directory)       sandbox", " demo                       no sandbox      …", ""];
  for (const cursorAbsY of [5, 8, 9]) {
    const screen = { lines, startAbsY: 0, cursorAbsY };
    expect(agentPromptReady(screen, "gemini")).toBe(true);
    for (const [row, value] of [[0, "Thinking... (esc to cancel, 12s)"], [0, "⠏ Busy (esc to cancel)"], [0, "│ ● 1. Allow once   │"],
      [0, "Enter to confirm"], [2, ""], [4, ""], [5, "> draft"],
      [7, "sandbox"], [8, "demo  other  …"], [9, "PS >"]] as const) {
      const copy = lines.slice();
      copy[row] = value;
      expect(agentPromptReady({ ...screen, lines: copy }, "gemini")).toBe(false);
    }
  }
});

it("Gemini 只从框下读取模型栏，历史里的状态说明不影响空闲判断", () => {
  const lines = ["之前显示正在运行，现在已完成", "使用 /model", "──────", " Shift+Tab to accept edits", "", "▄▄▄▄▄",
    " >   Type your message or @path/to/file", "▀▀▀▀▀", "workspace  sandbox  /model", "demo  no sandbox  Auto (Gemini 3)"];
  const screen = { lines, startAbsY: 0, cursorAbsY: 9 };
  expect(agentPromptReady(screen, "gemini")).toBe(true);
  lines[9] = "demo  no sandbox  my-tuned-model";
  expect(agentPromptReady(screen, "gemini")).toBe(true);
  lines.splice(8);
  expect(agentPromptReady({ ...screen, cursorAbsY: 6 }, "gemini")).toBe(false);
});

it("Gemini Vim 必须同时处于插入模式并显示空框，命令模式和同名草稿不自动回车", () => {
  const lines = [" Shift+Tab to accept edits", "▄▄▄▄▄", " >   Press 'Esc' for NORMAL mode.", "▀▀▀▀▀",
    " workspace (/directory)   sandbox    /model", " [INSERT]    demo    no sandbox    Auto (Gemini 3)"];
  const screen = { lines, startAbsY: 0, cursorAbsY: 5 };
  expect(agentPromptReady(screen, "gemini")).toBe(true);
  expect(agentPromptReady({ ...screen, cursorAbsY: 2, cursorX: 3 }, "gemini")).toBe(true);
  expect(agentPromptReady({ ...screen, cursorAbsY: 2, cursorX: 20 }, "gemini")).toBe(false);
  lines[2] = " > Press 'Esc' for NORMAL mode.";
  expect(agentPromptReady(screen, "gemini")).toBe(false);
  expect(agentPromptHasText(screen, "gemini")).toBe(true);
  lines[2] = " >   Press 'i' for INSERT mode.";
  lines[5] = " [NORMAL]    demo    no sandbox    Auto (Gemini 3)";
  expect(agentPromptReady(screen, "gemini", true)).toBe(false);
  expect(agentPromptHasText(screen, "gemini")).toBe(false);
});

it("Gemini 模型列重排后可失焦，窄屏上移的忙碌状态仍须拦截", () => {
  const lines = ["", "──────", " Shift+Tab to accept edits", "", "▄▄▄▄▄", " >   Type your message or @path/to/file", "▀▀▀▀▀",
    " workspace (/directory)    /model    sandbox    context", " demo    gemini-2.5-pro    no sandbox    0% used"];
  const screen = { lines, startAbsY: 0, cursorAbsY: 8 };
  expect(agentPromptReady(screen, "gemini")).toBe(true);
  lines[0] = "Thinking... (esc to cancel, 12s)";
  expect(agentPromptReady({ ...screen, cursorAbsY: 5 }, "gemini")).toBe(false);
  lines[0] = "";
  lines[8] = " gemini-2.5-pro    other    no sandbox    0% used";
  expect(agentPromptReady(screen, "gemini")).toBe(false);
});

it.each([
  [" workspace (/directory)    branch", " demo    main    …"],
  [" workspace (/directory)    sandbox    context", " demo    no sandbox    0%    …"],
  [" workspace    branch    /model", " demo    main    Auto    …"],
])("Gemini 无真彩时识别空白边框和窄屏 %s，但不能忽略草稿", (header, value) => {
  const lines = ["──────", " auto-accept edits Shift+Tab to plan", "", "", " >   Type your message or @path/to/file", "",
    header, value];
  const screen = { lines, startAbsY: 0, cursorAbsY: 7 };
  expect(agentPromptReady(screen, "gemini")).toBe(true);
  lines[4] = "> draft";
  expect(agentPromptReady(screen, "gemini")).toBe(false);
});

it("宽屏 Gemini 按模型列读值，目录外的当前模型只显示不添加", () => {
  const models = [{ id: "auto", name: "Auto", efforts: [] }];
  const header = " workspace  sandbox  /model  context  memory\n";
  expect(readModelStatus("gemini", header + " demo  no sandbox  Auto  0% used  200 MB", models)).toEqual({ id: "auto" });
  expect(readModelStatus("gemini", header + " demo  no sandbox  gemini-4-argon  0% used  200 MB", models)).toEqual({ id: "gemini-4-argon" });
  expect(models).toHaveLength(1);
  expect(modelPromptReady("* draft", "YOLO Ctrl+Y\n" + header, "gemini")).toBe(false);
});

it("Gemini 点菜单失焦后光标落在模型值行，长候选和无彩色边框也能完成整次提交", async () => {
  vi.useFakeTimers();
  try {
    const keys: string[] = [];
    const id = "gemini-2.5-pro";
    const command = "/model set " + id;
    const draft = "Type your message or @path/to/file";
    let starting = true;
    /** 光标在最后一行，候选展开时输入行会向上移动。 */
    function read() {
      if (starting) return { lines: ["PS > & { ...", "*) ... } --yolo", ""], startAbsY: 0, cursorAbsY: 2 };
      const input = [draft, "/model set ", command, command, draft][keys.length];
      const suggestions = keys.length === 1 ? [...Array(8).fill("gemini-demo"), "▼", "(1/20)"] : keys.length === 2 ? [id] : [];
      const lines = ["YOLO Ctrl+Y", "", "* " + input, "", ...suggestions,
        "workspace  branch  sandbox  /model  context  memory", "project  main  no sandbox  gemini-3-flash-preview  0% used  100 MB"];
      return { lines, startAbsY: 0, cursorAbsY: lines.length - 1 };
    }
    const sent = sendNativeModelCommand("gemini", command, read, key => keys.push(key));
    await vi.advanceTimersByTimeAsync(400);
    expect(keys).toEqual([]);
    starting = false;
    await vi.runAllTimersAsync();
    expect(await sent).toBe(true);
    expect(keys).toEqual(["/model set ", id, "\t", "\r"]);
    const screen = read();
    screen.lines[screen.cursorAbsY] = "PS  >";
    expect(agentPromptReady(screen, "gemini")).toBe(false);
  } finally { vi.useRealTimers(); }
});

it.each([">", "*"])("Gemini 输入符 %s 失焦后只在补全确认后提交，中途切走不再回车", async prefix => {
  vi.useFakeTimers();
  try {
    for (const interrupted of [true, false]) {
      const keys: string[] = [];
      /** 失焦光标在页尾，补全结果在输入框下方。 */
      const read = () => {
        if (interrupted && keys.length === 3) return null;
        const value = ["", "/model set ", "/model set auto", "/model set auto"][keys.length] || "Type your message or @path/to/file";
        const lines = ["─────", "YOLO Ctrl+Y", "▄▄▄▄▄", prefix + " " + value, "▀▀▀▀▀", keys.length === 2 ? "auto" : "", "sandbox /model", "no sandbox test", ""];
        return { lines, startAbsY: 0, cursorAbsY: lines.length - 1 };
      };
      const sent = sendNativeModelCommand("gemini", "/model set auto", read, key => keys.push(key));
      await vi.runAllTimersAsync();
      expect(await sent).toBe(!interrupted);
      expect(keys).toEqual(["/model set ", "auto", "\t", ...interrupted ? [] : ["\r"]]);
    }
  } finally { vi.useRealTimers(); }
});

it("Grok 切回标签后光标留在页脚，只能提交完整单行框里回显的命令", async () => {
  vi.useFakeTimers();
  try {
    for (const mode of ["ready", "draft", "multiline", "left"]) for (const square of [false, true]) {
      const keys: string[] = [];
      const command = "/model demo high";
      /** 模拟切回后光标落在项目路径下方，用户编辑或切走时中止。 */
      const read = () => {
        if (mode === "left" && keys.length) return null;
        const value = mode === "draft" ? "draft" : keys.length === 1 ? command : "";
        const lines = [square ? "┌──────────┐" : "╭──────────╮", "│ ❯ " + value + " │",
          square ? "└── Demo (low) ──┘" : "╰── Demo (low) ──╯", "Ctrl+x:shortcuts", "project", ""];
        if (mode === "multiline") lines.splice(2, 0, "│ draft │");
        return { lines, startAbsY: 0, cursorAbsY: lines.length - 1 };
      };
      const sent = sendNativeModelCommand("grok", command, read, key => keys.push(key));
      await vi.runAllTimersAsync();
      expect(await sent).toBe(mode === "ready");
      expect(keys).toEqual(mode === "ready" ? [command, "\r"] : mode === "left" ? [command] : []);
    }
  } finally { vi.useRealTimers(); }
});

it.each([
  ["GPT-6.3 Astra xhigh · demo", "gpt-6.3-astra", "xhigh", "standard"],
  ["GPT-6.3 Astra High Fast │ demo", "gpt-6.3-astra", "high", "fast"],
  ["GPT-test Ultra high fast · demo", "gpt-test-ultra", "high", "fast"],
  ["GPT-6.3-Astra off · demo", "gpt-6.3-astra", "off", "standard"],
  ["GPT-6.2 Sol low · demo\nGPT-6.3 Astra ultra ultrafast · demo\n  ? for shortcuts", "gpt-6.3-astra", "ultra", "ultrafast"],
])("Codex 型号带空格或连字符都按目录编号识别：%s", (screen, id, effort, speed) => {
  expect(readCodexStatus(screen)).toEqual({ id, effort, speed });
});

it.each(["GPT-6.3 Astra default · demo", "GPT-6.3-Astra default · demo", "GPT-6.3 Astra · demo", "GPT-6.3 Astra fast · demo",
  "GPT-6.3 Astra", "GPT-6.3 Astra high", "GPT-6.3 Astra highs", "GPT-6.3 Astra is high · demo", "gpt-6.3-astra scores very high · demo"])("Codex 最新型号行还不完整时不向上取旧值：%s", row => {
  expect(readCodexStatus(row)).toBeUndefined();
  expect(readCodexStatus("GPT-6.2 Sol low · demo\n" + row)).toBeUndefined();
});

it("Codex 自定义速度只按本型号清单匹配，换型号时不带走旧速度", () => {
  const model = { id: "gpt-one", name: "One", efforts: ["high"], speeds: ["batch"], speedNames: { batch: "Slow Lane" } };
  expect(readCodexStatus("GPT-one high slow lane · demo", [model])?.speed).toBe("batch");
  expect(readCodexStatus("GPT-two high slow lane · demo", [model])).toBeUndefined();
  const before = { id: model.id, effort: "high", speed: "fast" };
  const receipt = { at: 1, provider: "codex", model: model.id, effort: "low" } as const;
  expect(readModelStatus("codex", "", [model], before, receipt)?.speed).toBe("fast");
  expect(readModelStatus("codex", "", [model], before, { ...receipt, model: "gpt-two" })?.speed).toBeUndefined();
});

it("Codex 后台重绘后光标留在标题下方，只提交重新回显的完整命令", async () => {
  vi.useFakeTimers();
  try {
    for (const mode of ["ready", "background", "draft", "approval", "stale"]) {
      const keys: string[] = [];
      const command = "/model demo";
      /** 模拟重绘时启动标题出现在原生状态栏之后。 */
      const read = () => {
        const input = mode === "draft" ? "draft" : keys.length === 1 ? command : "Ask Codex to do anything";
        const rule = mode === "background" ? "" : "──────";
        const lines = [rule, "› " + input, rule, mode === "background" ? "GPT-6.3 Astra high · demo" : "GPT-test high · demo", "? for shortcuts",
          mode === "stale" ? "other output" : ">_ OpenAI Codex (v1)", mode === "approval" ? "Allow once" : "project",
          "• Model changed to gpt-test high for this session only", "", ""];
        return { lines, startAbsY: 0, cursorAbsY: lines.length - 1 };
      };
      const sent = sendNativeModelCommand("codex", command, read, key => keys.push(key));
      await vi.runAllTimersAsync();
      const accepted = mode === "ready" || mode === "background";
      expect(await sent).toBe(accepted);
      expect(keys).toEqual(accepted ? [command, "\r"] : []);
    }
  } finally { vi.useRealTimers(); }
});

it("保护终端草稿、审批和运行中的任务", () => {
  expect(modelPromptReady("› Build anything", "───────")).toBe(true);
  expect(modelPromptReady("» Ask Codex to do anything", "───────")).toBe(true);
  expect(modelPromptReady("» my draft", "───────")).toBe(false);
  expect(modelPromptReady(">", "")).toBe(false);
  expect(readCodexStatus("GPT-6.2-Astra high · demo")).toEqual({ id: "gpt-6.2-astra", effort: "high", speed: "standard" });
  expect(readCodexStatus("GPT-test ultra fast · demo")).toEqual({ id: "gpt-test", effort: "ultra", speed: "fast" });
  expect(readCodexStatus("GPT-test high Ultrafast │ demo")?.speed).toBe("ultrafast");
  expect(readCodexStatus("GPT-old low · demo\nGPT-test high · demo\n\n\n\n\n\n")?.id).toBe("gpt-test");
  expect(readCodexStatus("/model --speed=fast")).toBeUndefined();
  expect(readCodexStatus("/model gpt-6.2-astra --reasoning=high")).toBeUndefined();
  expect(modelPromptReady("❯ my draft", "")).toBe(false);
  expect(modelPromptReady("›", "esc to interrupt")).toBe(false);
  expect(modelPromptReady("❯", "Allow once")).toBe(false);
  expect(modelPromptReady("PS >", "")).toBe(false);
});

it("终端仅允许 Claude 单个模型参数携带长上下文后缀，拒绝附加指令", async () => {
  const read = vi.fn(() => null);
  const write = vi.fn();
  for (const command of ["/model opus[1m][1m]", "/model opus[1m]\r/exit", "/effort opus[1m]", "/model opus[1m] high"])
    expect(await sendNativeModelCommand("claude", command, read, write)).toBe(false);
  expect(await sendNativeModelCommand("codex", "/model opus[1m]", read, write)).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it.each(["/model default", "/model sonnet[1m]"])("Claude 落盘快于界面时，等输入区清掉 %s 再接下一次点击", async command => {
  vi.useFakeTimers();
  try {
    const keys: string[] = [];
    const start = Date.now();
    /** 已提交的命令在慢终端上仍会停留一段时间。 */
    const read = () => ({
      lines: ["──────", "❯ " + (keys.length && Date.now() - start < 1600 ? command : "")], startAbsY: 0, cursorAbsY: 1,
    });
    const done = vi.fn();
    const sent = sendNativeModelCommand("claude", command, read, key => keys.push(key)).then(done);
    await vi.advanceTimersByTimeAsync(1200);
    expect(keys).toEqual([command, "\r"]);
    expect(done).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await sent;
    expect(done).toHaveBeenCalledWith(true);
    expect(keys).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});

it("回车后命令仍滞留时不能当成已完成，也不再补发按键", async () => {
  vi.useFakeTimers();
  try {
    const keys: string[] = [];
    const command = "/model --reasoning=low";
    const sent = sendNativeModelCommand("codex", command, () => ({
      lines: ["──────", "› " + (keys.length ? command : "Build anything")], startAbsY: 0, cursorAbsY: 1,
    }), key => keys.push(key));
    await vi.runAllTimersAsync();
    expect(await sent).toBe(false);
    expect(keys).toEqual([command, "\r"]);
  } finally { vi.useRealTimers(); }
});

it("慢终端等待完整回显，只提交一次，遇到编辑或超时就停止", async () => {
  vi.useFakeTimers();
  try {
    const command = "/model --reasoning=high";
    for (const [echo, delay] of [[command, 7100], [command, 12_000], [command, 16_000], [command + " draft", 3400], ["", 3400]] as const) {
      const start = Date.now();
      const keys: string[] = [];
      /** 模拟未解析完的输出和迟到的命令回显。 */
      const read = () => {
        const ms = Date.now() - start;
        if (ms < 600 || (keys.length && ms < 600 + delay)) return undefined;
        return { lines: ["» " + (keys.length === 1 ? echo : "Build anything"), "───────"], startAbsY: 0, cursorAbsY: 0 };
      };
      const sent = sendNativeModelCommand("codex", command, read, key => keys.push(key));
      await vi.runAllTimersAsync();
      const accepted = echo === command && delay < 15_000;
      expect(await sent).toBe(accepted);
      expect(keys).toEqual(accepted ? [command, "\r"] : [command]);
    }
  } finally { vi.useRealTimers(); }
});
