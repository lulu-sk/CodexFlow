import type { Box } from "./desktop";

// 图片外侧为阴影和拖动留白，不计入图片尺寸和历史位置。
export const PIN_MARGIN=15;

/** 默认固定左上角，拖左边或上边时固定另一侧。 */
export function pinAnchor(edge:string) {
  return {x:edge.includes("w") ? 1 : 0,y:edge.includes("n") ? 1 : 0};
}

/** 分别取整四边，让截图、录屏和相邻屏共用同一条物理像素边界。 */
export function pixelBox(r: Box, sx: number, sy: number): Box {
  const x = Math.round(r.x * sx), y = Math.round(r.y * sy);
  return { x, y, w: Math.round((r.x + r.w) * sx) - x, h: Math.round((r.y + r.h) * sy) - y };
}
