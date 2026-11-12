// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { OnboardingSettings, ProviderItem } from "@/types/host";
import {
  enableBuiltInYoloPresetItems,
  enableYoloPresetForProvider,
  getNonYoloStartupCmd,
  isAnyBuiltInYoloPresetEnabled,
  isYoloPresetEnabled,
  normalizeCliCommandForCompare,
  shouldPromptAntigravityYoloInheritance,
} from "@/lib/providers/yolo";

export type StartupOptionId = "claudeNonessentialTraffic" | "yolo" | "antigravityYolo";
export type StartupOptionValues = Partial<Record<StartupOptionId, boolean>>;
export type StartupOptions = { values: StartupOptionValues; confirmed: Set<string> };

/** 兼容旧引导记录和现有授权，只列出尚未确认的设置。 */
export function getStartupOptions(
  confirmedIds: readonly string[],
  legacy: OnboardingSettings | undefined,
  items: ProviderItem[],
  claudeNonessentialTraffic: boolean,
): StartupOptions {
  const confirmed = new Set(confirmedIds);
  if (legacy?.yoloPromptHandled || isAnyBuiltInYoloPresetEnabled(items)) confirmed.add("yolo");
  if (legacy?.antigravityYoloPromptHandled || isYoloPresetEnabled("antigravity", items.find((item) => item.id === "antigravity")?.startupCmd))
    confirmed.add("antigravityYolo");

  const values: StartupOptionValues = {};
  if (!confirmed.has("claudeNonessentialTraffic")) values.claudeNonessentialTraffic = claudeNonessentialTraffic;
  if (!confirmed.has("yolo")) {
    // 有自定义启动命令时，由用户主动选择是否用 YOLO 预设替换。
    values.yolo = !items.some(({ id, startupCmd }) => {
      const defaultCmd = getNonYoloStartupCmd(id);
      const current = normalizeCliCommandForCompare(startupCmd ?? "");
      return defaultCmd && current && current !== defaultCmd;
    });
  }
  if (!confirmed.has("antigravityYolo") && shouldPromptAntigravityYoloInheritance(items)) values.antigravityYolo = false;
  return { values, confirmed };
}

/** 将提交的选项换成启动配置；取消勾选时保留已有的启动命令。 */
export function applyStartupOptions(options: StartupOptions, values: StartupOptionValues, items: ProviderItem[]) {
  const confirmed = new Set(options.confirmed);
  for (const id of Object.keys(options.values)) confirmed.add(id);
  if (options.values.yolo !== undefined) confirmed.add("antigravityYolo");
  const nextItems = options.values.yolo !== undefined && values.yolo
    ? enableBuiltInYoloPresetItems(items)
    : options.values.antigravityYolo !== undefined && values.antigravityYolo ? enableYoloPresetForProvider(items, "antigravity") : items;
  return { confirmedStartupOptions: [...confirmed], items: nextItems };
}
