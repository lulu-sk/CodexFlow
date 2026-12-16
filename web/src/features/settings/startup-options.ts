// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { OnboardingSettings, ProviderItem } from "@/types/host";
import {
  enableBuiltInYoloPresetItems,
  getNonYoloStartupCmd,
  isAnyBuiltInYoloPresetEnabled,
  normalizeCliCommandForCompare,
} from "@/lib/providers/yolo";

export type StartupOptionId = "claudeNonessentialTraffic" | "yolo" | "codexUltrafast" | "aiControl";
export type StartupOptionValues = Partial<Record<StartupOptionId, boolean>>;
export type StartupOptions = { values: StartupOptionValues; confirmed: Set<string>; applyYoloToExisting: boolean };

/**
 * 兼容旧引导记录和现有授权，只列出尚未确认的设置。
 * Ultrafast 菜单只在当前 Codex 环境适用时询问，默认不勾选。
 */
export function getStartupOptions(
  confirmedIds: readonly string[],
  legacy: OnboardingSettings | undefined,
  items: ProviderItem[],
  claudeNonessentialTraffic: boolean,
  defaultYoloForNewEngines?: boolean,
  codexUltrafastAvailable = false,
): StartupOptions {
  const confirmed = new Set(confirmedIds);
  const hasExistingYolo = isAnyBuiltInYoloPresetEnabled(items);
  const applyYoloToExisting = defaultYoloForNewEngines === undefined && !hasExistingYolo;
  if (legacy?.yoloPromptHandled || (defaultYoloForNewEngines === undefined && hasExistingYolo)) confirmed.add("yolo");

  const values: StartupOptionValues = {};
  if (!confirmed.has("claudeNonessentialTraffic")) values.claudeNonessentialTraffic = claudeNonessentialTraffic;
  if (!confirmed.has("yolo")) {
    // 有自定义启动命令时，由用户主动选择是否用 YOLO 预设替换。
    values.yolo = defaultYoloForNewEngines ?? !items.some(({ id, startupCmd }) => {
      const defaultCmd = getNonYoloStartupCmd(id);
      const current = normalizeCliCommandForCompare(startupCmd ?? "");
      return defaultCmd && current && current !== defaultCmd;
    });
  }
  if (codexUltrafastAvailable && !confirmed.has("codexUltrafast")) values.codexUltrafast = false;
  // 只在弹窗里预选，用户保存开启选择和确认记录后才允许联动。
  if (!confirmed.has("aiControl")) values.aiControl = true;
  return { values, confirmed, applyYoloToExisting };
}

/** 将提交的选项换成启动配置；取消勾选时保留已有的启动命令。 */
export function applyStartupOptions(options: StartupOptions, values: StartupOptionValues, items: ProviderItem[]) {
  const confirmed = new Set(options.confirmed);
  for (const id of Object.keys(options.values)) confirmed.add(id);
  const defaultYoloForNewEngines = options.values.yolo === undefined ? undefined : values.yolo;
  const nextItems = options.applyYoloToExisting && defaultYoloForNewEngines ? enableBuiltInYoloPresetItems(items) : items;
  return { confirmedStartupOptions: [...confirmed], defaultYoloForNewEngines, items: nextItems };
}
