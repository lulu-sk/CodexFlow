import { expect, it, vi } from "vitest";
import { canRestoreModel, chooseModel, modelCommand, modelLaunchCommand, modelPromptReady, readCodexStatus, readModelStatus } from "./model-selection";
import { sendNativeModelCommand } from "./model-terminal";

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
  expect(modelLaunchCommand("codex", "codex resume", pick)).toBe("codex resume");
  expect(modelLaunchCommand("claude", "custom", pick)).toBe("custom");
  expect(modelLaunchCommand("gemini", "gemini", { id: "a;exit" })).toBe("gemini");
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
  expect(readModelStatus("claude", "▝▜██▀  Opus 5.5 · API Usage Billing\n◐ low · /effort", [
    { ...model, id: "default", name: "Default", resolvedModel: "claude-opus-5-5" },
  ])).toEqual({ id: "default", displayName: "Opus", effort: "low", inferred: true });
  expect(readModelStatus("antigravity", "? for shortcuts   Gemini 4 Neon · high", [
    { ...model, name: "Gemini 4 Neon", variants: { high: "neon-high" } },
  ])).toEqual({ id: "neon-high", effort: "high" });
  expect(readModelStatus("gemini", "sandbox /model\nno sandbox   Auto\n\n", [{ ...model, id: "auto", name: "Auto" }])).toEqual({ id: "auto" });
  expect(modelPromptReady("│ > draft │", "╰──── Grok 4.5 (low) ─╯", "grok")).toBe(false);
  expect(modelPromptReady("> draft", "? for shortcuts", "antigravity")).toBe(false);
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

it("宽屏 Gemini 按模型列读值，目录外的当前模型只显示不添加", () => {
  const models = [{ id: "auto", name: "Auto", efforts: [] }];
  const header = " workspace  sandbox  /model  context  memory\n";
  expect(readModelStatus("gemini", header + " demo  no sandbox  Auto  0% used  200 MB", models)).toEqual({ id: "auto" });
  expect(readModelStatus("gemini", header + " demo  no sandbox  gemini-4-argon  0% used  200 MB", models)).toEqual({ id: "gemini-4-argon" });
  expect(models).toHaveLength(1);
  expect(modelPromptReady("* draft", "YOLO Ctrl+Y\n" + header, "gemini")).toBe(false);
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
    for (const mode of ["ready", "draft", "multiline", "left"]) {
      const keys: string[] = [];
      const command = "/model demo high";
      /** 模拟切回后光标落在项目路径下方，用户编辑或切走时中止。 */
      const read = () => {
        if (mode === "left" && keys.length) return null;
        const value = mode === "draft" ? "draft" : keys.length === 1 ? command : "";
        const lines = ["╭──────────╮", "│ ❯ " + value + " │", "╰── Demo (low) ──╯", "Ctrl+x:shortcuts", "project", ""];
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
        const lines = [rule, "› " + input, rule, "GPT-test high · demo", "? for shortcuts",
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

it("Claude 落盘快于界面时，等输入区清掉旧命令再接下一次点击", async () => {
  vi.useFakeTimers();
  try {
    const keys: string[] = [];
    const command = "/model default";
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
