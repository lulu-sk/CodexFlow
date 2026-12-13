// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { DEFAULT_EFFORT_APPEARANCE, normalizeEffortAppearance } from "./effort-appearance";

it("读取外观时只回退无效字段，保留已关闭的效果", () => {
  expect(normalizeEffortAppearance()).toEqual(DEFAULT_EFFORT_APPEARANCE);
  expect(normalizeEffortAppearance({
    start: "#0A9B8F", end: "url(invalid)", particles: "none", motion: "off", burst: false,
  })).toEqual({ ...DEFAULT_EFFORT_APPEARANCE, start: "#0A9B8F", particles: "none", motion: "off", burst: false });
});
