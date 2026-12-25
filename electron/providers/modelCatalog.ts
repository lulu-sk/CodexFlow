// SPDX-License-Identifier: Apache-2.0
import type { BuiltInAgentProviderId } from "./ids";

export type CodexSpeed = "standard" | "fast" | "ultrafast";
export type AgentModel = {
  id: string;
  name: string;
  targetId?: string;
  resolvedModel?: string;
  efforts: string[];
  defaultEffort?: string;
  variants?: Record<string, string>;
  speeds?: CodexSpeed[];
};
export type ModelCatalog = {
  models: AgentModel[];
  defaultId?: string;
  version?: string;
  stale?: boolean;
  bundled?: boolean;
};
export type ModelListRequest = {
  ptyId?: string;
  providerId: BuiltInAgentProviderId;
  projectId: string;
  terminal: string;
  distro?: string;
  refresh?: boolean;
};
export type ModelListResult = { ok: true; catalog: ModelCatalog } | { ok: false; error: "login" | "unsupported" | "unavailable" };

// CLI 返回的标识还会用于终端输入，只接受单个安全参数。
export const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.:/+-]{0,127}$/;
// 终端状态栏也按这份档位区分型号名和强度，引擎新增档位时在这里补上。
export const EFFORT_ORDER = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "persistent", "max", "ultra"];

/** Claude 的同一型号在目录与会话里可能带有不同的上下文长度后缀。 */
export function claudeModelId(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const id = value.replace(/\[\w+\]$/, "");
  if (MODEL_ID.test(id)) return id;
}

/** 按原生菜单排序，持续工作模式在进阶档位之前，仅展示引擎实际返回的选项。 */
function levels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw.map(v => typeof v === "string" ? v : v?.reasoningEffort ?? v?.effort ?? v?.id);
  const extra = ids.filter(id => typeof id === "string" && /^[a-z]{1,20}$/.test(id) && !EFFORT_ORDER.includes(id));
  return [...EFFORT_ORDER.filter(level => ids.includes(level)), ...new Set(extra)];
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
      if (typeof id !== "string" || !MODEL_ID.test(id)) continue;
      const name = String(row.displayName || row.display_name || row.name || id).slice(0, 100);
      const efforts = levels(row.supportedReasoningEfforts ?? row.supportedEffortLevels ?? row._meta?.reasoningEfforts ?? row.supported_reasoning_levels);
      const level = row.defaultReasoningEffort ?? row._meta?.reasoningEffort ?? row.default_reasoning_level;
      const model: AgentModel = { id, name, efforts, defaultEffort: efforts.includes(level) ? level : undefined };
      // Claude 的会话记录使用完整型号，菜单使用别名。只用实际型号做匹配，不拿它拼命令。
      if (provider === "claude") model.resolvedModel = claudeModelId(row.resolvedModel);
      if (provider === "codex") {
        const tiers = row.serviceTiers ?? row.service_tiers ?? row.additionalSpeedTiers;
        if (Array.isArray(tiers)) {
          const ids = tiers.map(tier => typeof tier === "string" ? tier : tier?.id);
          const speeds: CodexSpeed[] = [];
          if (ids.includes("priority") || ids.includes("fast")) speeds.push("fast");
          if (ids.includes("ultrafast")) speeds.push("ultrafast");
          if (speeds.length) model.speeds = speeds;
        }
      }
      models.set(id, model);
      if (row.isDefault || id === raw?.currentModelId || id === "default" || id === "auto") defaultId = id;
    }
  }
  if (!models.size) throw new Error("empty");
  return { models: [...models.values()], defaultId, bundled };
}
