import type { Box } from "../../../../electron/desktop";
import { clamp } from "./geometry";

/** 在当前屏幕内吸附到最近的空位，四边都放不下时返回空。 */
export function avoidFrame(f: { left: number; top: number; width: number; height: number },
  { w, h }: { w: number; h: number }, left: number, top: number, width: number, height: number, minX = 0, minY = 0) {
  const right = f.left + f.width, bottom = f.top + f.height;
  if (left >= right || top >= bottom || left + w <= f.left || top + h <= f.top) return { left, top };
  const places = [];
  if (bottom + h <= height) places.push({ left, top: Math.min(height - h, bottom + 12) });
  if (f.top >= minY + h) places.push({ left, top: Math.max(minY, f.top - h - 12) });
  if (right + w <= width) places.push({ left: Math.min(width - w, right + 12), top });
  if (f.left >= minX + w) places.push({ left: Math.max(minX, f.left - w - 12), top });
  return places.sort((a, b) => Math.hypot(a.left - left, a.top - top) - Math.hypot(b.left - left, b.top - top))[0];
}

/** 按物理像素约束边界，缩放时固定对边，编码补边不影响选区。 */
export function adjustBox(b: Box, m: Box, dir: string, dx: number, dy: number): Box {
  const right = m.x + m.w,
    bottom = m.y + m.h;
  if (dir === "move") return { ...b, x: clamp(b.x + dx, m.x, right - b.w), y: clamp(b.y + dy, m.y, bottom - b.h) };
  const box = { ...b };
  if (dir.includes("w")) {
    box.w = clamp(b.w - dx, 64, b.x + b.w - m.x);
    box.x = b.x + b.w - box.w;
  }
  if (dir.includes("e")) box.w = clamp(b.w + dx, 64, right - b.x);
  if (dir.includes("n")) {
    box.h = clamp(b.h - dy, 64, b.y + b.h - m.y);
    box.y = b.y + b.h - box.h;
  }
  if (dir.includes("s")) box.h = clamp(b.h + dy, 64, bottom - b.y);
  return box;
}

/** 保持中心和最接近的整数比例，奇数边只在编码时补齐。 */
export function fitRatio(b: Box, m: Box, a: number, d: number): Box {
  if (!a) return { ...m };
  const min = Math.ceil(64 / Math.min(a, d)),
    max = Math.floor(Math.min(m.w / a, m.h / d));
  if (max < min) return b;
  const scale = clamp(Math.round(b.w / a), min, max);
  const w = a * scale,
    h = d * scale;
  return {
    w,
    h,
    x: clamp(Math.round(b.x + (b.w - w) / 2), m.x, m.x + m.w - w),
    y: clamp(Math.round(b.y + (b.h - h) / 2), m.y, m.y + m.h - h),
  };
}
