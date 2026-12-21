/// <reference lib="es2022.intl" />
import type { Shape } from "./image";
import { defaults, type Style } from "./options";
import { handlesOf, inside, normRect } from "./geometry";
import type { Rect } from "./privacy";

type Point = [number,number];
type Line = Extract<Shape, { x1: number }>;
type Label = Extract<Shape, { type: "text" | "num" }>;

/** 用同一字体测量和绘制多行文字。 */
export function fontOf(style: Style) {
  return (style.italic ? "italic " : "") + (style.bold ? "700 " : "400 ") + style.size + "px/1.3 '" + style.font + "', sans-serif";
}

const graphemes = new Intl.Segmenter(undefined,{granularity:"grapheme"});

/** 保留原文偏移，自动换行不向剪贴板或历史插入换行符。 */
export function textRows(text:string,limit:number,width:(s:string)=>number) {
  const rows:{text:string;start:number}[]=[];
  let offset=0;
  for (const line of text.split("\n")) {
    let start=0;
    if (width(line)>limit) {
      for (const {index,segment} of graphemes.segment(line)) {
        if (index>start && width(line.slice(start,index+segment.length))>limit) {
          rows.push({text:line.slice(start,index),start:offset+start});
          start=index;
        }
      }
    }
    rows.push({text:line.slice(start),start:offset+start});
    offset+=line.length+1;
  }
  return rows;
}

const layouts = new WeakMap<Label,{box:Rect;rows:ReturnType<typeof textRows>}>();
/** 编辑框、文字底色、连线和点击区域共用同一份排版。 */
export function labelLayout(s: Label) {
  const cached=layouts.get(s);
  if (cached) return cached;
  const style = s.style ?? defaults;
  const ctx = measure ??= new OffscreenCanvas(1,1).getContext("2d")!;
  ctx.font = fontOf(style);
  const limit=s.type === "text" && s.right !== undefined ? Math.max(style.size,Math.floor(s.right-s.x-4)) : Infinity;
  const rows=textRows(s.type === "text" ? s.text : s.caption ?? "",limit,line=>ctx.measureText(line).width);
  const w=Math.ceil(rows.reduce((n,row)=>Math.max(n,ctx.measureText(row.text).width),Math.min(16,limit)))+8;
  const h=Math.ceil(rows.length*style.size*1.3)+6;
  const [dx,dy]=s.type === "num" ? s.offset ?? [style.size+5,0] : [-4,-3];
  const box={x:s.x+dx,y:s.y+dy-(s.type === "num" ? h/2 : 0),w,h};
  const layout={box,rows};
  layouts.set(s,layout);
  return layout;
}

/** 只需要边界时复用已有排版。 */
export function labelRect(s:Label) {
  return labelLayout(s).box;
}

/** 将旋转后的点击位置换成输入框的字符偏移，连线不进入编辑。 */
export function labelCaret(s:Label,x:number,y:number,extend=false) {
  const {box,rows}=labelLayout(s);
  const [u,v]=turnPoint(box,x,y,s.type === "text" ? -(s.angle ?? 0) : 0);
  if (!extend && !inside(box,u,v)) return;
  const style=s.style ?? defaults;
  const row=rows[Math.max(0,Math.min(rows.length-1,Math.floor((v-box.y-3)/(style.size*1.3))))];
  const ctx=measure!;
  ctx.font=fontOf(style);
  let previous=0;
  for (const {index,segment} of graphemes.segment(row.text)) {
    const next=ctx.measureText(row.text.slice(0,index+segment.length)).width;
    if (u-box.x-4<(previous+next)/2) return row.start+index;
    previous=next;
  }
  return row.start+row.text.length;
}

/** 文字框尺寸改变时同步换算箭头，避免文字增长把箭头吞掉。 */
export function fitTextTip(previous: Label, next: Label): Label {
  if (previous.type !== "text" || next.type !== "text" || !previous.tip || previous.tip !== next.tip) return next;
  const a=labelRect(previous), b=labelRect(next);
  const [x,y]=turnPoint(a,...previous.tip,-(previous.angle ?? 0));
  const dx=x-a.x-a.w/2, dy=y-a.y-a.h/2;
  const ratio=Math.max(Math.abs(dx)/a.w,Math.abs(dy)/a.h)/Math.max(Math.abs(dx)/b.w,Math.abs(dy)/b.h);
  if (!Number.isFinite(ratio)) return next;
  return {...next,tip:turnPoint(b,b.x+b.w/2+dx*ratio,b.y+b.h/2+dy*ratio,next.angle ?? 0)};
}

/** 从圆周连到离圆心最近的下划线端点。 */
export function captionLine(s: Extract<Shape,{type:"num"}>, box: Rect): Point[] {
  const left = box.x + box.w/2 >= s.x;
  const x = left ? box.x : box.x+box.w, y = box.y+box.h;
  const dx = x-s.x, dy = y-s.y;
  const k = Math.min(1,((s.style ?? defaults).size+1)/Math.max(1,Math.hypot(dx,dy)));
  return [[s.x+dx*k,s.y+dy*k],[x,y],[left ? box.x+box.w : box.x,y]];
}

/** 文字绕中心旋转，命中测试用负角度还原指针。 */
export function turnPoint(box: Rect, x:number, y:number, angle:number): Point {
  const cx=box.x+box.w/2, cy=box.y+box.h/2;
  const cos=Math.cos(angle), sin=Math.sin(angle);
  return [cx+(x-cx)*cos-(y-cy)*sin,cy+(x-cx)*sin+(y-cy)*cos];
}

/** 文字箭头从边框向外伸出，终点落在框内时隐藏。 */
export function textLeader(s: Extract<Shape,{type:"text"}>, box:Rect) {
  if (!s.tip) return;
  const [x2,y2] = s.tip;
  const cx=box.x+box.w/2, cy=box.y+box.h/2;
  const [x,y]=turnPoint(box,x2,y2,-(s.angle ?? 0));
  const k=1/Math.max(Math.abs(x-cx)/(box.w/2+4),Math.abs(y-cy)/(box.h/2+4));
  if (k<1) return { x1:cx+(x2-cx)*k, y1:cy+(y2-cy)*k, x2, y2 };
}

/** 线段附近留出少量可抓取空间。 */
function onSegment(x:number,y:number,[a,b]:Point,[c,d]:Point) {
  const dx=c-a, dy=d-b;
  const k=Math.max(0,Math.min(1,((x-a)*dx+(y-b)*dy)/(dx*dx+dy*dy || 1)));
  return Math.hypot(x-a-dx*k,y-b-dy*k)<=6;
}

/** 中点是曲线经过的点，换算成二次曲线控制点。 */
export function control(s: Line): Point {
  const x = (s.x1+s.x2)/2, y = (s.y1+s.y2)/2;
  return s.bend ? [2*s.bend[0]-x,2*s.bend[1]-y] : [x,y];
}

/** 控制点与拖动方向一一对应。 */
export function handles(s?: Shape): Point[] {
  if (!s) return [];
  if (s.type === "num" || s.type === "text") return s.tip ? [s.tip] : [];
  if (s.type === "image") return handlesOf(s.box);
  if (!("x1" in s) || s.path) return [];
  if (s.type === "arrow") return [[s.x1,s.y1], s.bend ?? control(s), [s.x2,s.y2]];
  return handlesOf(normRect(s.x1,s.y1,s.x2,s.y2));
}

/** 只移动坐标，保留位图和历史记录。 */
export function translateShape(s: Shape, dx: number, dy: number): Shape {
  /** 平移一处采样点。 */
  const shift = ([x,y]: Point): Point => [x+dx,y+dy];
  if (s.type === "image") return { ...s, box: { ...s.box, x: s.box.x+dx, y: s.box.y+dy } };
  if (s.type === "pen") return { ...s, pts: s.pts.map(shift) };
  if (s.type === "num" || s.type === "text") return { ...s,x:s.x+dx,y:s.y+dy,tip:s.tip && shift(s.tip) };
  return { ...s, x1: s.x1+dx, y1: s.y1+dy, x2: s.x2+dx, y2: s.y2+dy,
    path: s.path?.map(shift), bend: s.bend && shift(s.bend) };
}

/** 限制为正方形或最接近的 45 度方向。 */
export function constrain(x: number, y: number, dx: number, dy: number, square: boolean): Point {
  if (square) {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return [x+(dx<0 ? -side : side), y+(dy<0 ? -side : side)];
  }
  const angle = Math.round(Math.atan2(dy,dx)*4/Math.PI)*Math.PI/4;
  const length = Math.hypot(dx,dy);
  return [x+Math.round(length*Math.cos(angle)),y+Math.round(length*Math.sin(angle))];
}

/** 画笔通过相邻采样点的中点平滑过渡。 */
export function strokePath(points: Point[]) {
  const path = new Path2D();
  path.moveTo(...points[0]);
  for (let i=1; i<points.length-1; i++) {
    const [x,y] = points[i], [u,v] = points[i+1];
    path.quadraticCurveTo(x,y,(x+u)/2,(y+v)/2);
  }
  path.lineTo(...points[points.length-1]);
  return path;
}

const paths = new WeakMap<Shape, Path2D>();
let measure: OffscreenCanvasRenderingContext2D | null;
/** 空心图形仅命中轮廓，避免挡住内部其他对象。 */
export function hits(s: Shape, x: number, y: number) {
  const style = s.style ?? defaults;
  if (s.type === "image") return inside(s.box,x,y);
  if (s.type === "num") {
    const dx=x-s.x, dy=y-s.y;
    if (Math.hypot(dx,dy) <= style.size) return true;
    if (s.caption) {
      const box=labelRect(s);
      const [a,b,c]=captionLine(s,box);
      if (inside(box,x,y) || onSegment(x,y,a,b) || onSegment(x,y,b,c)) return true;
    }
    return !!s.tip && onSegment(x,y,[s.x,s.y],s.tip);
  }
  if (s.type === "text") {
    const box=labelRect(s), arrow=textLeader(s,box);
    return inside({x:box.x-7,y:box.y-7,w:box.w+14,h:box.h+14},...turnPoint(box,x,y,-(s.angle ?? 0))) || !!arrow && onSegment(x,y,[arrow.x1,arrow.y1],[arrow.x2,arrow.y2]);
  }
  const ctx = measure ??= new OffscreenCanvas(1,1).getContext("2d")!;
  if ("x1" in s && s.type !== "arrow" && !s.path) {
    const r = normRect(s.x1,s.y1,s.x2,s.y2);
    if (s.type !== "rect" || style.fill) return inside(r,x,y);
  }
  let path = paths.get(s);
  if (!path) {
    if (s.type === "pen") path = strokePath(s.pts);
    else if (s.path) path = strokePath(s.path);
    else {
      path = new Path2D();
      if (s.type === "arrow") {
        path.moveTo(s.x1,s.y1);
        path.quadraticCurveTo(...control(s),s.x2,s.y2);
      } else {
        const r = normRect(s.x1,s.y1,s.x2,s.y2);
        path.roundRect(r.x,r.y,r.w,r.h,style.radius);
      }
    }
    paths.set(s,path);
  }
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = style.width+8;
  return ctx.isPointInStroke(path,x,y);
}
