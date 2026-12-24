import { clamp } from "./geometry";
import { intersect, type Rect } from "./privacy";

/** 按右、左、上、下列出可摆放窗口的区域，留出穿透边界的取整余量。 */
function outside(a: Rect, r: Rect) {
  const right = r.x+r.w+7, bottom = r.y+r.h+7;
  if (!intersect(a,r)) return [a];
  return [
    {...a,x:right,w:a.x+a.w-right}, {...a,w:r.x-a.x-7},
    {...a,h:r.y-a.y-7}, {...a,y:bottom,h:a.y+a.h-bottom},
  ].filter(b => b.w>0 && b.h>0);
}

/** 吸附到最近的完整可用位置，拖动也不能把退出按钮放进选区。 */
export function fitScrollBox(slots: Rect[], box: Rect) {
  let distance = Infinity, best: Rect | undefined;
  for (const s of slots) {
    if (s.w<box.w || s.h<box.h) continue;
    const x = clamp(box.x,s.x,s.x+s.w-box.w), y = clamp(box.y,s.y,s.y+s.h-box.h);
    const d = (x-box.x)**2+(y-box.y)**2;
    if (d < distance) { best = {...box,x,y}; distance = d; }
  }
  return best;
}

/** 主栏贴齐选区右下角，贴边时先移到上方，再改用侧栏。 */
export function scrollPosition(rect: Rect, area: Rect) {
  const inner = {x:area.x+4,y:area.y+4,w:area.w-8,h:area.h-8};
  // 与主进程要求的最小穿透余量一致，避免贴边拖动时关闭采集。
  const slots = outside(inner,rect).filter(s => s.h>=45);
  const row = {x:rect.x+rect.w-556,y:rect.y+rect.h+7,w:556,h:40};
  const stacked = {x:rect.x+rect.w+7,y:rect.y,w:138,h:205};
  const bar = fitScrollBox(slots.filter(s => s.y>=rect.y+rect.h || s.y+s.h<=rect.y),row) ??
    fitScrollBox(slots,stacked) ?? fitScrollBox(slots,row);
  return bar && {bar,slots,rect,area};
}

/** 菜单贴近剪刀，预览独立贴边，竖图在选区右侧靠下，横图在上方靠右。 */
export function scrollWindows(panel: NonNullable<ReturnType<typeof scrollPosition>>, bar: Rect,
  view: {w:number;h:number;horizontal:boolean}, anchor?: {x:number;y:number}) {
  const {rect:r,slots} = panel;
  const free = slots.flatMap(s => outside(s,bar));
  const side = bar.h>bar.w;
  const popup = anchor && (fitScrollBox(free,{x:side ? bar.x+bar.w+7 : anchor.x-105,y:side ? anchor.y-20 : bar.y-47,w:210,h:40}) ??
    fitScrollBox(free,{x:bar.x,y:bar.y+bar.h+7,w:134,h:74}));
  const space = popup ? free.flatMap(s => outside(s,popup)) : free;
  const {w,h,horizontal} = view;
  let preview: Rect | undefined;
  if (w && h) for (const s of space) {
    const scale = Math.min(1,s.w/w,s.h/h,190/(horizontal ? h : w));
    const pw = w*scale, ph = h*scale;
    const x = s.x>=r.x+r.w ? s.x : clamp(r.x+r.w-pw,s.x,s.x+s.w-pw);
    const y = s.y>=r.y+r.h ? s.y : clamp(r.y+r.h-ph,s.y,s.y+s.h-ph);
    if ((horizontal ? y+ph<=r.y : x>=r.x+r.w) && (horizontal ? ph : pw)>=140) {
      preview = {x,y,w:pw,h:ph};
      break;
    }
    if (!preview || pw>preview.w) preview = {x,y,w:pw,h:ph};
  }
  return {preview,popup};
}
