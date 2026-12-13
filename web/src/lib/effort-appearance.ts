// SPDX-License-Identifier: Apache-2.0
import type { EffortAppearance } from "@/types/host";
export type { EffortAppearance };

export const DEFAULT_EFFORT_APPEARANCE: EffortAppearance = {
  start: "#087aff", middle: "#8055f8", end: "#c183ff",
  motion: "smooth", particles: "stars", meteor: true, burst: true,
};

/** 从设置恢复外观，只允许六位色值和已支持的选项进入样式。 */
export function normalizeEffortAppearance(raw?: Partial<EffortAppearance>): EffortAppearance {
  const defaults = DEFAULT_EFFORT_APPEARANCE;
  /** 分别校验各个色标。 */
  const color = (key: "start" | "middle" | "end") => {
    const value = raw?.[key];
    return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : defaults[key];
  };
  return {
    start: color("start"), middle: color("middle"), end: color("end"),
    motion: raw?.motion === "quick" || raw?.motion === "off" ? raw.motion : defaults.motion,
    particles: raw?.particles === "dots" || raw?.particles === "none" ? raw.particles : defaults.particles,
    meteor: raw?.meteor !== false, burst: raw?.burst !== false,
  };
}
