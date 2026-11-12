// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const YOLO_PRESETS = {
  codex: "codex --yolo",
  claude: "claude --dangerously-skip-permissions",
  gemini: "gemini --yolo",
  antigravity: "agy --dangerously-skip-permissions",
  grok: "grok --yolo",
};

export type BuiltInAgentProviderId = keyof typeof YOLO_PRESETS;
export const BUILT_IN_AGENT_PROVIDER_IDS: readonly BuiltInAgentProviderId[] = Object.keys(YOLO_PRESETS) as BuiltInAgentProviderId[];

/** 判断引擎是否有内置 YOLO 预设。 */
export function isBuiltInAgentProviderId(value: unknown): value is BuiltInAgentProviderId {
  return Object.prototype.hasOwnProperty.call(YOLO_PRESETS, String(value ?? "").trim().toLowerCase());
}

/** 返回内置引擎的 YOLO 启动命令。 */
export function getYoloPresetStartupCmd(id: string): string | null {
  return Object.prototype.hasOwnProperty.call(YOLO_PRESETS, id) ? YOLO_PRESETS[id as BuiltInAgentProviderId] : null;
}

/** 忽略多余空格，统一主进程和设置页对 YOLO 的识别。 */
export function isYoloPresetEnabled(id: string, startupCmd: string | null | undefined): boolean {
  return getYoloPresetStartupCmd(id) === String(startupCmd ?? "").trim().replace(/\s+/g, " ");
}
