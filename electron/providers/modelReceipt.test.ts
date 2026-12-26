import { expect, it } from "vitest";
import { parseModelOutput } from "./modelReceipt";

it("Codex 回执支持光标右移分隔、真实档位和速度，不依赖页脚", () => {
  const message = "• \x1b[22mModel\x1b[1Cchanged\x1b[1Cto\x1b[1Cgpt-a\x1b[1Cultra fast for this session only";
  expect(parseModelOutput("codex", message + "\x1b[31;3HAsk anything", 2)).toEqual({ provider: "codex", at: 2, model: "gpt-a", effort: "ultra", speed: "fast" });
  expect(parseModelOutput("codex", message.slice(0, -3), 2)).toBeUndefined();
  expect(parseModelOutput("codex", "• Model changed to gpt-a high batch for this session only", 3)?.speed).toBe("batch");
  expect(parseModelOutput("codex", "• Model changed to gpt-a high for this session only", 3)?.speed).toBeUndefined();
  expect(parseModelOutput("codex", message + "\r\n• Model changed to gpt-b high for this session only", 3)?.model).toBe("gpt-b");
});

it("Gemini、Grok 和 Antigravity 只认各自的切换结果，忽略输入和普通提示", () => {
  expect(parseModelOutput("gemini", "ℹ Model set to auto\x1b[K\r\n", 3)?.model).toBe("auto");
  expect(parseModelOutput("grok", "Switched to Demo 2 (high effort)", 4)).toMatchObject({ model: "Demo 2", effort: "high" });
  expect(parseModelOutput("antigravity", "⎿  \x1b[37mModel set to Demo 4 (XHigh) with a 512K context window", 5))
    .toMatchObject({ model: "Demo 4", effort: "xhigh" });
  expect(parseModelOutput("antigravity", "⎿ Model set to Demo 4 (Medium)\x1b[0m\r\n>", 5))
    .toEqual({ provider: "antigravity", model: "Demo 4", effort: "medium", at: 5 });
  expect(parseModelOutput("antigravity", "⎿ Model set to Demo 4 (Med", 5)).toBeUndefined();
  expect(parseModelOutput("antigravity", "⎿ Model set to Orchestrator: Demo (High) plans, Other (Medium) executes", 5))
    .toEqual({ provider: "antigravity", model: "Orchestrator", at: 5 });
  for (const suffix of [" with a 512K context window", "\r\n>", ""]) {
    expect(parseModelOutput("antigravity", "⎿ Model set to Demo (Preview) (Medium)" + suffix, 5))
      .toMatchObject({ model: "Demo (Preview)", effort: "medium" });
  }
  expect(parseModelOutput("antigravity", "⎿ Model set to Demo (Preview) (Med", 5)).toBeUndefined();
  expect(parseModelOutput("antigravity", "⎿  Effort set to low\r\n", 6)).toEqual({ provider: "antigravity", at: 6, effort: "low" });
  for (const provider of ["gemini", "grok", "antigravity", "codex"] as const)
    expect(parseModelOutput(provider, "> /model set auto\nModel set to auto\nInvalid model\n", 7)).toBeUndefined();
});
