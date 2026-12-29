import { describe, expect, it } from "vitest";
import { parseCatalog } from "./modelCatalog";

describe("模型目录", () => {
  it("Claude 保留当前版本解析的型号，剥离上下文后缀，丢弃非法值", () => {
    const { models } = parseCatalog("claude", { models: [
      { value: "default", resolvedModel: "claude-sonnet-5-5[1m]" },
      { value: "sonnet", resolvedModel: "claude-sonnet-5-5" },
      { value: "other", resolvedModel: "custom\nexit" },
    ] });
    expect(models.map(m => m.resolvedModel)).toEqual(["claude-sonnet-5-5", "claude-sonnet-5-5", undefined]);
  });
  it("仅 Claude 目录允许单个 [1m] 后缀，按原样保留并区分同系列的普通模型", () => {
    const models = ["default", "sonnet", "sonnet[1m]", "opus[1m]", "haiku", "[1m]", "opus[1m][1m]", "opus[other]",
      "opus[1m]\nexit", "opus[1m] --help", "a".repeat(125) + "[1m]"].map(value => ({ value }));
    expect(parseCatalog("claude", { models }).models.map(m => m.id)).toEqual(["default", "sonnet", "sonnet[1m]", "opus[1m]", "haiku"]);
    for (const provider of ["codex", "grok", "gemini", "antigravity"] as const) {
      const raw = provider === "gemini" ? models : provider === "antigravity" ? "default\tDefault\nsonnet[1m]\tSonnet\nsonnet\tSonnet\nhaiku\tHaiku"
        : { models, availableModels: models };
      expect(parseCatalog(provider, raw).models.map(m => m.id)).toEqual(["default", "sonnet", "haiku"]);
    }
  });
  it("速度只认当前模型的原生档位，不把 Ultra 推理或其他服务当成 Ultrafast", () => {
    const { models } = parseCatalog("codex", { data: [
      { model: "one", serviceTiers: [{ id: "priority" }], supportedReasoningEfforts: ["ultra"] },
      { model: "two", serviceTiers: [{ id: "ultrafast" }, { id: "fast" }, { id: "priority" }] },
      { model: "three", serviceTiers: [{ id: "flex" }, { id: "fast\nexit" }] },
    ] });
    expect(models.map(m => m.speeds)).toEqual([["fast"], ["fast", "ultrafast"], undefined]);
    const row = { slug: "test", visibility: "list", service_tiers: [{ id: "priority" }] };
    expect(parseCatalog("codex", { models: [row] }, true).models[0].speeds).toEqual(["fast"]);
  });
  it("Codex 按原生服务档和独立开关显示，保留旧字段兼容，不改原清单", () => {
    const tiers = [{ id: "priority", name: "Fast" }, { id: "ultrafast", name: "Ultrafast" },
      { id: "batch", name: "Slow" }, { id: "default", name: "Standard" }, { id: "bad\nexit", name: "Fast" }];
    const row = { model: "one", serviceTiers: tiers, defaultServiceTier: "priority", isDefault: true };
    const original = structuredClone(row);
    const data = [row, { model: "two", serviceTiers: [], additionalSpeedTiers: ["fast"] },
      { model: "three", additionalSpeedTiers: ["fast"] }];
    const catalog = parseCatalog("codex", { data, disabledFeatures: ["ultrafast_mode"] });
    expect(catalog.models.map(m => m.speeds)).toEqual([["fast", "batch"], undefined, ["fast"]]);
    expect(catalog.models[0].speedNames?.batch).toBe("Slow");
    expect(parseCatalog("codex", { data, disabledFeatures: ["fast_mode"] }).models[0].speeds).toEqual(["ultrafast"]);
    expect(catalog.defaultId).toBe("one");
    expect(row).toEqual(original);
    const legacy = { slug: "old", visibility: "list", additional_speed_tiers: ["fast", "fast"] };
    expect(parseCatalog("codex", { models: [legacy] }, true).models[0].speeds).toEqual(["fast"]);
  });
  it("Claude 只认引擎列出的内置 /fast，不能把同名技能或其他引擎当成速度开关", () => {
    const models = [{ value: "demo", supportsFastMode: true }];
    const commands = [{ name: "fast", builtin: true }];
    expect(parseCatalog("claude", { models, commands }).claudeFast).toBe(true);
    expect(parseCatalog("claude", { models, commands: [{ name: "fast", builtin: false }] }).claudeFast).toBeUndefined();
    expect(parseCatalog("claude", { models }).claudeFast).toBeUndefined();
    expect(parseCatalog("gemini", models).models[0].speeds).toBeUndefined();
  });
  it("Grok 使用档位实际值，尊重禁用标志和旧版原生菜单", () => {
    const reasoningEfforts = [{ id: "balanced", value: "medium" }, { value: "high" }];
    const { models } = parseCatalog("grok", { availableModels: [
      { modelId: "one", meta: { reasoningEfforts, reasoningEffort: "medium", supportsReasoningEffort: true } },
      { modelId: "two", _meta: { reasoningEfforts, supportsReasoningEffort: false } },
      { modelId: "three", _meta: { supportsReasoningEffort: true } },
    ] });
    expect(models.map(m => m.efforts)).toEqual([["medium", "high"], [], ["low", "medium", "high", "xhigh"]]);
    expect(models[0].defaultEffort).toBe("medium");
  });
  it("过滤隐藏、危险选项，保留默认值", () => {
    const catalog = parseCatalog("codex", { data: [
      { model: "hidden", hidden: true }, { model: "unsafe\nexit" },
      { model: "test", isDefault: true, defaultReasoningEffort: "low",
        supportedReasoningEfforts: [{ reasoningEffort: "high" }, { reasoningEffort: "low" }, { reasoningEffort: "bad\nexit" }] },
    ] });
    expect(catalog.models).toEqual([{ id: "test", name: "test", efforts: ["low", "high"], defaultEffort: "low" }]);
    expect(catalog.defaultId).toBe("test");
  });
  it("6.3 Astra 在线及内置目录均保留持续工作与进阶档位", () => {
    const id = "gpt-6.3-astra";
    const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
    const online = { model: id, supportedReasoningEfforts: levels.map(reasoningEffort => ({ reasoningEffort })) };
    const bundled = { slug: id, visibility: "list", supported_reasoning_levels: levels.map(effort => ({ effort })) };
    const expected = ["low", "medium", "high", "xhigh", "persistent", "max", "ultra"];
    expect(parseCatalog("codex", { data: [online] }).models[0].efforts).toEqual(expected);
    expect(parseCatalog("codex", { models: [bundled] }, true).models[0].efforts).toEqual(expected);
  });
  it("不同模型各自使用实际档位，去重并保留新档位", () => {
    const { models } = parseCatalog("codex", { data: [
      { model: "fixed" }, { model: "single", supportedReasoningEfforts: ["high"] },
      { model: "variable", supportedReasoningEfforts: ["medium", "max", "deep", "max"] },
    ] });
    expect(models.map(m => m.efforts)).toEqual([[], ["high"], ["medium", "max", "deep"]]);
  });
  it("区分别名、自动路由和引擎元数据", () => {
    expect(parseCatalog("claude", { models: [{ value: "opus", supportedEffortLevels: ["max", "low"] }] }).models[0].efforts).toEqual(["low", "max"]);
    expect(parseCatalog("gemini", [{ modelId: "auto" }]).defaultId).toBe("auto");
    const grok = parseCatalog("grok", { currentModelId: "g", availableModels: [{ modelId: "g", _meta: { reasoningEfforts: [{ id: "high" }] } }] });
    expect(grok.models[0].efforts).toEqual(["high"]);
    expect(grok.defaultId).toBe("g");
  });
  it("合并实际存在的档位，固定强度模型保持独立", () => {
    const { models } = parseCatalog("antigravity", "test-high\tTest (High)\ntest-low\tTest (Low)\nfixed\tFixed");
    expect(models).toHaveLength(2);
    expect(models[0].variants).toEqual({ high: "test-high", low: "test-low" });
    expect(models[1].efforts).toEqual([]);
    expect(() => parseCatalog("antigravity", "Please sign in")).toThrow();
  });
});
