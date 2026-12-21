import { expect, it } from "vitest";
import { adjustBox, avoidFrame, fitRatio } from "./recorder-geometry";

it("拖入选区时贴近最近边缘，展开后改走侧边，全屏没有空位", () => {
  const frame = { left: 0, top: 60, width: 500, height: 540 };
  expect(avoidFrame(frame, { w: 300, h: 48 }, 10, 90, 800, 600)).toEqual({ left: 10, top: 0 });
  expect(avoidFrame(frame, { w: 300, h: 88 }, 10, 90, 800, 600)).toEqual({ left: 500, top: 90 });
  expect(avoidFrame(frame, { w: 301, h: 88 }, 10, 90, 800, 600)).toBeUndefined();
  expect(avoidFrame(frame, { w: 301, h: 48 }, 10, 90, 800, 600, 0, 40)).toBeUndefined();
  expect(avoidFrame({ ...frame, top: 0, width: 800, height: 600 }, { w: 300, h: 44 }, 10, 90, 800, 600)).toBeUndefined();
});

const m = { x: -1921, y: 17, w: 1921, h: 1081 },
  b = { x: -800, y: 500, w: 640, h: 360 };

it("八向缩放固定对边，保留单像素调整且不越过负坐标屏幕", () => {
  expect(adjustBox(b, m, "se", 1, 1)).toEqual({ ...b, w: 641, h: 361 });
  for (const dir of ["nw", "n", "ne", "e", "se", "s", "sw", "w", "move"]) {
    for (const delta of [-3000, 5, 3000]) {
      const box = adjustBox(b, m, dir, delta, delta);
      expect(box.x).toBeGreaterThanOrEqual(m.x);
      expect(box.y).toBeGreaterThanOrEqual(m.y);
      expect(box.x + box.w).toBeLessThanOrEqual(m.x + m.w);
      expect(box.y + box.h).toBeLessThanOrEqual(m.y + m.h);
      expect(Math.min(box.w, box.h)).toBeGreaterThanOrEqual(64);
      if (dir.includes("w")) expect(box.x + box.w).toBe(b.x + b.w);
      if (dir.includes("n")) expect(box.y + box.h).toBe(b.y + b.h);
    }
  }
});

it("全屏保留完整边界，竖版和小选区的预设比例精确", () => {
  expect(fitRatio(b, m, 0, 1)).toEqual(m);
  for (const [a, d] of [
    [9, 16],
    [16, 9],
    [1, 1],
    [4, 3],
  ]) {
    const r = fitRatio({ ...b, w: 64, h: 64 }, m, a, d);
    expect(r.w * d).toBe(r.h * a);
    expect(Math.min(r.w, r.h)).toBeGreaterThanOrEqual(64);
    const exact = { ...b, w: a * 65, h: d * 65, x: m.x, y: m.y };
    expect(fitRatio(exact, m, a, d)).toEqual(exact);
  }
});
