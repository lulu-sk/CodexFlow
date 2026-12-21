import type { Shot } from "./image";
import { intersect, type Rect } from "./privacy";

export type Monitor = Rect & { scaleFactor?: number; source?: Rect };
type Point = { x: number; y: number };

/** 只修正自动识别的全屏窗口外框，手动跨屏拖选不吸附。 */
export function windowRegion(r: Rect, displays: Rect[]) {
  return displays.find(d => r.x <= d.x && r.y <= d.y && r.x+r.w >= d.x+d.w && r.y+r.h >= d.y+d.h &&
    d.x-r.x <= 8 && d.y-r.y <= 8 && r.x+r.w-d.x-d.w <= 8 && r.y+r.h-d.y-d.h <= 8) ?? r;
}

/** 共边像素属于右侧或下方屏幕，指针来自系统桌面，选区来自拼接图。 */
export function screenAt(shot: Shot, x: number, y: number, joined = false) {
  return shot.monitors?.find(m => {
    const r = joined ? m : m.source ?? m;
    return x >= r.x && x < r.x+r.w && y >= r.y && y < r.y+r.h;
  });
}

/** 远程拖动压到系统共边时，落点可能恰好被报到邻屏的首行或首列。 */
export function keepScreenEdge(raw: Point, previous: Rect, sx: number, sy: number) {
  const right = previous.x+previous.w, bottom = previous.y+previous.h;
  if (raw.x >= previous.x && raw.x <= right && Math.abs(raw.y-bottom)*sy < .5)
    raw.y = bottom-1/sy;
  if (raw.y >= previous.y && raw.y < bottom && Math.abs(raw.x-right)*sx < .5)
    raw.x = right-1/sx;
}

/** 跨屏选区拖到短屏外沿时补齐长屏，保留接缝位置和两屏原始像素。 */
export function snapJoinedEdge(r: Rect, shot: Shot, m: Monitor, x: number, y: number, sx: number, sy: number, handle?: string) {
  const [a,b] = shot.monitors!;
  const horizontal = a.w+b.w === shot.full.w;
  const along = horizontal ? "x" : "y", span = horizontal ? "w" : "h";
  const seam = Math.max(a[along],b[along]);
  if (r[along] >= seam-.01 || r[along]+r[span] <= seam+.01) return r;
  if (handle && !(horizontal ? /[ns]/ : /[we]/).test(handle)) return r;

  // 远程指针触底时仍可能差几行。新框选可反向起拖，调边时固定另一端。
  const axis = horizontal ? "y" : "x", size = horizontal ? "h" : "w";
  const value = horizontal ? y : x, margin = 8/(horizontal ? sy : sx);
  const forward = value > r[axis]+r[size]/2;
  const anchor = handle ? undefined : m === a ? b : a;
  const start = forward ? anchor : m, end = forward ? m : anchor;
  const far = r[axis]+r[size];
  if (start && Math.abs(r[axis]-start[axis]) <= margin) r[axis] = 0;
  r[size] = (end && Math.abs(far-end[axis]-end[size]) <= margin ? shot.full[size] : far)-r[axis];
  return r;
}

/** 在系统桌面和拼接图之间平移，保留每块屏的原始像素密度。 */
export function shiftPoint(p: Point, m?: Monitor, reverse = false) {
  if (!m?.source) return p;
  const sign = reverse ? -1 : 1;
  return { x:p.x+sign*(m.x-m.source.x), y:p.y+sign*(m.y-m.source.y) };
}

/** 分屏裁剪后再平移，避免把系统桌面空白或另一块屏的像素带进来。 */
export function screenPieces(r: Rect, screens: Monitor[], reverse = false) {
  return screens.flatMap(m => {
    const part = intersect(r,reverse ? m : m.source!);
    return part ? [{ ...part,...shiftPoint(part,m,reverse) }] : [];
  });
}

/** 只接受明显越过相对两边的双屏跳转，靠近系统共边时优先相信系统布局。 */
export function joinScreens(shot: Shot, from: Monitor, to: Monitor, a: Point, b: Point, sx: number, sy: number) {
  if (!shot.desktop || shot.sourceFull || shot.monitors?.length !== 2 || from === to) return;
  const horizontal = from.y+from.h <= to.y+.01 || to.y+to.h <= from.y+.01;
  const axis = horizontal ? "x" : "y", size = horizontal ? "w" : "h";
  const cross = horizontal ? "y" : "x", span = horizontal ? "h" : "w";
  const u = (a[axis]-from[axis])/from[size], v = (b[axis]-to[axis])/to[size];
  if (!(u > .95 && v < .05 || u < .05 && v > .95)) return;
  // 错位屏幕的相对位置也可能从底部变成顶部，只有绝对坐标明显回跳才重排。
  const jump = u > v ? a[axis]-b[axis] : b[axis]-a[axis];
  if (jump < Math.min(from[size],to[size])*.25) return;
  if (Math.abs(a[cross]-b[cross]) < Math.min(from[span],to[span])*.25) return;
  // 对齐接缝两侧的行或列，偏移取整到物理像素，回拖时不再重新估算。
  const scale = horizontal ? sy : sx;
  const delta = Math.round(((a[cross]-from[cross])-(b[cross]-to[cross]))*scale)/scale;
  const first = { ...from, source:from, [axis]:u>v ? 0 : to[size], [cross]:Math.max(0,-delta) };
  const second = { ...to, source:to, [axis]:u>v ? from[size] : 0, [cross]:Math.max(0,delta) };
  const monitors = [first,second];
  const full = { x:0,y:0,w:Math.max(first.x+first.w,second.x+second.w),h:Math.max(first.y+first.h,second.y+second.h) };
  const regions = shot.regions.flatMap(r => screenPieces(r,monitors));
  const units = shot.units.flatMap(unit => screenPieces(unit.box,monitors).map(box => ({...unit,box})));
  return { ...shot,sourceFull:shot.full,full,monitors,regions,units };
}
