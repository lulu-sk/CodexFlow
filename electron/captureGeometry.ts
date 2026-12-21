import type { Box } from "./desktop";

/** 分别取整四边，让截图、录屏和相邻屏共用同一条物理像素边界。 */
export function pixelBox(r: Box, sx: number, sy: number): Box {
  const x = Math.round(r.x * sx), y = Math.round(r.y * sy);
  return { x, y, w: Math.round((r.x + r.w) * sx) - x, h: Math.round((r.y + r.h) * sy) - y };
}
