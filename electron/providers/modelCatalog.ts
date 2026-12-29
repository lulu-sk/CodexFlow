// SPDX-License-Identifier: Apache-2.0
import type { BuiltInAgentProviderId } from "./ids";

export type AgentModel = {
  id: string;
  name: string;
  targetId?: string;
  resolvedModel?: string;
  efforts: string[];
  defaultEffort?: string;
  variants?: Record<string, string>;
  speeds?: string[];
  speedNames?: Record<string, string>;
};
export type ModelCatalog = {
  models: AgentModel[];
  defaultId?: string;
  version?: string;
  stale?: boolean;
  bundled?: boolean;
  claudeFast?: boolean;
};
export type ModelListRequest = {
  ptyId?: string;
  forLaunch?: boolean;
  providerId: BuiltInAgentProviderId;
  projectId: string;
  terminal: string;
  distro?: string;
  refresh?: boolean;
};
export type ModelListResult = { ok: true; catalog: ModelCatalog } | { ok: false; error: "login" | "unsupported" | "unavailable" };

// CLI 返回的标识还会用于终端输入，只接受单个安全参数。
export const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,127}$/;
// Claude 切换回执和启动横幅可能显示型号原文，也可能显示易读的上下文长度。
export const CLAUDE_LONG_CONTEXT = /\[1m\]|\(1M context\)/i;
// 终端状态栏也按这份档位区分型号名和强度，引擎新增档位时在这里补上。
export const EFFORT_ORDER = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "persistent", "max", "ultra"];

/** 只有 Claude 允许单个长上下文后缀，完整编号仍须满足长度限制。 */
export function isModelIdForProvider(provider: string, id: unknown): id is string {
  if (typeof id !== "string" || id.length > 128) return false;
  return MODEL_ID.test(provider === "claude" && id.endsWith("[1m]") ? id.slice(0, -4) : id);
}

/** Claude 的同一型号在目录与会话里可能带有不同的上下文长度后缀。 */
export function claudeModelId(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const id = value.replace(/\[\w+\]$/, "");
  if (MODEL_ID.test(id)) return id;
}

/** 按原生菜单排序，持续工作模式在进阶档位之前，仅展示引擎实际返回的选项。 */
function levels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.map(v => typeof v === "string" ? v : v?.reasoningEffort ?? v?.effort ?? v?.value ?? v?.id);
  const extra = ids.filter(id => typeof id === "string" && /^[a-z]{1,20}$/.test(id) && !EFFORT_ORDER.includes(id));
  return [...EFFORT_ORDER.filter(level => ids.includes(level)), ...new Set(extra)];
}

/** Codex 的服务编号会进入命令和回执，标准档和快速档各自只保留一个名字。 */
export function codexSpeedId(id: unknown): string | undefined {
  if (typeof id !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/.test(id)) return;
  return id === "priority" ? "fast" : id === "default" ? "standard" : id;
}

/** 按终端的服务档位显示，旧版没有服务字段时才用旧清单，显式空列表同样有效。 */
function readCodexSpeeds(model: AgentModel, row: any, disabled: string[]) {
  const tiers = row.serviceTiers ?? row.service_tiers ?? row.additionalSpeedTiers ?? row.additional_speed_tiers;
  if (!Array.isArray(tiers)) return;
  const speeds = new Set<string>();
  for (const tier of tiers) {
    const id = codexSpeedId(typeof tier === "string" ? tier : tier?.id);
    if (!id || id === "standard" || speeds.has(id)) continue;
    if (id !== "flex" && disabled.includes(id === "ultrafast" ? "ultrafast_mode" : "fast_mode")) continue;
    const name = tier?.name;
    if (typeof name === "string" && /^[^\x00-\x1f\x7f]{1,64}$/.test(name) && name.trim()) {
      (model.speedNames ??= {})[id] = name;
    } else if (id !== "fast" && id !== "ultrafast") continue;
    speeds.add(id);
  }
  if (speeds.delete("fast")) model.speeds = ["fast", ...speeds];
  else if (speeds.size) model.speeds = [...speeds];
}

/** 各引擎的模型目录统一为可展示的数据，不向渲染进程传递原始初始化响应。 */
export function parseCatalog(provider: BuiltInAgentProviderId, raw: any, bundled = false): ModelCatalog {
  const models = new Map<string, AgentModel>();
  let defaultId: string | undefined;
  if (provider === "antigravity") {
    for (const line of String(raw).split(/\r?\n/)) {
      const [slug, label] = line.trim().split(/\t+/);
      if (!MODEL_ID.test(slug) || !label || label.length > 128) continue;
      const split = slug.lastIndexOf("-");
      const suffix = slug.slice(split + 1);
      const level = split > 0 && EFFORT_ORDER.includes(suffix) ? suffix : undefined;
      const id = level ? slug.slice(0, split) : slug;
      const model: AgentModel = models.get(id) ?? { id, name: level ? label.replace(/\s*\([^()]+\)$/, "") : label, efforts: [] };
      if (level) {
        (model.variants ??= {})[level] = slug;
        model.efforts = levels([...model.efforts, level]);
      }
      models.set(id, model);
    }
  } else {
    const rows = provider === "grok" ? raw?.availableModels : provider === "gemini" ? raw : raw?.data ?? raw?.models;
    if (Array.isArray(rows)) for (const row of rows) {
      if (!row || row.hidden || (bundled && row.visibility !== "list")) continue;
      const id = row.modelId ?? row.model ?? row.value ?? row.slug ?? row.id;
      if (!isModelIdForProvider(provider, id)) continue;
      const name = String(row.displayName || row.display_name || row.name || id).slice(0, 100);
      const meta = row._meta ?? row.meta;
      const efforts = levels(row.supportedReasoningEfforts ?? row.supportedEffortLevels ?? meta?.reasoningEfforts ?? row.supported_reasoning_levels);
      if (provider === "grok") {
        if (meta?.supportsReasoningEffort === false) efforts.length = 0;
        // Grok 的旧协议只声明可调，原生菜单此时使用四个内置档位。
        if (meta?.supportsReasoningEffort === true && !efforts.length) efforts.push("low", "medium", "high", "xhigh");
      }
      const level = row.defaultReasoningEffort ?? meta?.reasoningEffort ?? row.default_reasoning_level;
      const model: AgentModel = { id, name, efforts, defaultEffort: efforts.includes(level) ? level : undefined };
      // Claude 的会话记录使用完整型号，菜单使用别名。只用实际型号做匹配，不拿它拼命令。
      if (provider === "claude") model.resolvedModel = claudeModelId(row.resolvedModel);
      if (provider === "codex") readCodexSpeeds(model, row, Array.isArray(raw.disabledFeatures) ? raw.disabledFeatures : []);
      models.set(id, model);
      if (row.isDefault || id === raw?.currentModelId || id === "default" || id === "auto") defaultId = id;
    }
  }
  if (!models.size) throw new Error("empty");
  const catalog: ModelCatalog = { models: [...models.values()], defaultId, bundled };
  // Claude 的 /fast 属于会话菜单，可能要求换型号或确认用量，交回原生界面处理。
  if (provider === "claude" && Array.isArray(raw.commands) && raw.commands.some((c: any) => c?.name === "fast" && c.builtin === true))
    catalog.claudeFast = true;
  return catalog;
}
