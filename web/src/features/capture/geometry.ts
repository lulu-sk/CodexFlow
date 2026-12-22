import type { Rect } from "./privacy";

/** 鼠标下最小的可遮挡单元。 */
export function unitAt<T extends { box: Rect }>(units: T[], x: number, y: number): T | null {
  let best: T | null = null;
  for (const u of units) if (inside(u.box, x, y) && (!best || u.box.w * u.box.h < best.box.w * best.box.h)) best = u;
  return best;
}

/** 规范化任意拖动方向，裁剪由画布负责。 */
export function normRect(x1: number, y1: number, x2: number, y2: number): Rect {
  return { x: Math.min(x1,x2), y: Math.min(y1,y2), w: Math.abs(x2-x1), h: Math.abs(y2-y1) };
}
/** 滚轮每格向四边各增减一个物理像素，贴边时不超出桌面。 */
export function wheelRect(r: Rect, full: Rect, step: number, sx: number, sy: number, lock: boolean) {
  const dx=step/sx, dy=lock ? dx*r.h/r.w : step/sy;
  if (r.w+dx*2 < 1/sx || r.h+dy*2 < 1/sy) return r;
  const x=Math.max(0,r.x-dx), y=Math.max(0,r.y-dy);
  const w=Math.min(full.w,r.x+r.w+dx)-x, h=Math.min(full.h,r.y+r.h+dy)-y;
  if (!lock) return { x,y,w,h };
  const factor=Math.min(w/r.w,h/r.h);
  return { x,y,w:r.w*factor,h:r.h*factor };
}

export type Region = Rect & { window?: boolean };

/** 共边归右侧或下侧，悬停、滚轮和松手使用相同规则。 */
export function hitsRegion(r: Rect, x: number, y: number) {
  return x>=r.x && x<r.x+r.w && y>=r.y && y<r.y+r.h;
}

/** 不同缩放下同一条物理边可能有浮点误差。 */
export function containsRegion(outer: Rect, inner: Rect) {
  return outer.x<=inner.x+.001 && outer.y<=inner.y+.001 &&
    outer.x+outer.w>=inner.x+inner.w-.001 && outer.y+outer.h>=inner.y+inner.h-.001;
}

/** 遇到第一个命中窗口就停止，后方窗口即使完整包住它也不是父级。 */
export function hoverStack(regions: Region[], full: Rect, x:number,y:number, screen?: Rect, windowOnly=false) {
  const stack: Region[]=[];
  /** 同一边界只保留一次，优先保留窗口标记。 */
  function add(r: Region) {
    const last=stack.at(-1);
    if (last && !containsRegion(r,last)) return;
    if (!last || !containsRegion(last,r)) stack.push(r);
    else if (r.window) stack[stack.length-1]=r;
  }
  for (const r of regions) {
    if ((windowOnly && !r.window) || !hitsRegion(r,x,y)) continue;
    add(r);
    if (r.window) break;
  }
  if (screen) add(screen);
  add(full);
  return stack;
}
export const directions = ["nw","n","ne","e","se","s","sw","w"];
/** 方向和控制点共用同一顺序。 */
export function handlesOf(r: Rect, screens?: Rect[]): Array<[number, number]> {
  const nodes = directions.map<[number,number]>(d => [r.x + (d.includes("w") ? 0 : d.includes("e") ? r.w : r.w/2),
    r.y + (d.includes("n") ? 0 : d.includes("s") ? r.h : r.h/2)]);
  if (!screens || screens.length < 2) return nodes;
  // 只调整四条边的中点。连续跨屏的边仍整体居中，屏幕间有缺口时优先放在最长可见段。
  for (let i=1; i<8; i+=2) {
    const horizontal = i === 1 || i === 5;
    const axis = horizontal ? "x" : "y", size = horizontal ? "w" : "h";
    const cross = horizontal ? "y" : "x", span = horizontal ? "h" : "w";
    const pos = nodes[i][horizontal ? 1 : 0];
    let start = Infinity, end = -Infinity, total = 0, longest = 0, middle = 0;
    for (const m of screens) {
      // 共边按选区内侧判断，避免把相邻屏的空白也算入边长。
      const lo = m[cross], hi = lo+m[span];
      if (i === 3 || i === 5 ? pos <= lo || pos > hi : pos < lo || pos >= hi) continue;
      const a = Math.max(r[axis],m[axis]), b = Math.min(r[axis]+r[size],m[axis]+m[size]);
      if (b <= a) continue;
      start = Math.min(start,a);
      end = Math.max(end,b);
      total += b-a;
      if (b-a > longest) { longest = b-a; middle = (a+b)/2; }
    }
    if (total) nodes[i][horizontal ? 0 : 1] = end-start > total+.01 ? middle : (start+end)/2;
  }
  return nodes;
}

/** 选区外按下时拖动相邻的边或角。 */
export function outsideEdge(r: Rect, x: number, y: number) {
  return (y < r.y ? "n" : y > r.y+r.h ? "s" : "") + (x < r.x ? "w" : x > r.x+r.w ? "e" : "");
}

/** 点是否在矩形内。 */
export function inside(r: Rect, x: number, y: number) {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

/** 数值夹在区间内。 */
export function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

/** 获取拖动的边或角。 */
export function edge(r: Rect, x: number, y: number) {
  if (!inside({ x: r.x - 6, y: r.y - 6, w: r.w + 12, h: r.h + 12 }, x, y)) return "";
  const h = Math.abs(x - r.x) < 6 ? "w" : Math.abs(x - r.x - r.w) < 6 ? "e" : "";
  const v = Math.abs(y - r.y) < 6 ? "n" : Math.abs(y - r.y - r.h) < 6 ? "s" : "";
  return v + h;
}

/** 将拖动距离投影到贴图的边或对角线，保持原图比例。 */
export function pinScale(handle:string, width:number, height:number, dx:number, dy:number) {
  const x=handle.includes("w") ? -width : handle.includes("e") ? width : 0;
  const y=handle.includes("n") ? -height : handle.includes("s") ? height : 0;
  return 1+(x*dx+y*dy)/Math.max(1,x*x+y*y);
}

/** 对边固定，锁定比例时根据可用空间收缩。 */
export function resize(r: Rect, handle: string, x: number, y: number, lock: boolean, full: Rect) {
  const left = handle.includes("w") ? r.x + r.w : r.x, top = handle.includes("n") ? r.y + r.h : r.y;
  const horizontal = /w|e/.test(handle), vertical = /n|s/.test(handle);
  const west = horizontal && (x < left || (x === left && handle.includes("w")));
  const north = vertical && (y < top || (y === top && handle.includes("n")));
  const maxW = west ? left : full.w - left, maxH = north ? top : full.h - top;
  let w = horizontal ? clamp(Math.abs(x-left), 1, maxW) : r.w;
  let h = vertical ? clamp(Math.abs(y-top), 1, maxH) : r.h;
  if (lock) {
    const ratio = r.w / r.h;
    w = Math.min(/w|e/.test(handle) ? w : h * ratio, maxW, maxH * ratio);
    h = w / ratio;
  }
  return { x: west ? left - w : left, y: north ? top - h : top, w, h };
}
