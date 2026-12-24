import { collect, defaultPrivacy, intersect, isMasked, renderBase, type Mode, type Privacy, type Rect, type MaskUnit as Unit } from "./privacy";
import type { CaptureSettings, HdrSettings } from "../../../../electron/captureSettings";
import { screenPieces, shiftPoint, type Monitor } from "./screen-layout";
import { pixelBox } from "../../../../electron/captureGeometry";
import type { Region } from "./geometry";

import { defaults, outlineColor, sequence, type Style } from "./options";
import { captionLine, control, fontOf, labelLayout, labelRect, textLeader, strokePath } from "./objects";

export type Tool = "solid" | "rect" | "arrow" | "pen" | "mosaic" | "text" | "num" | "watermark";
export type Shape = { style?: Style } & (
  | { type: "image"; bitmap: ImageBitmap; box: Rect }
  | { type: "solid" | "rect" | "arrow" | "mosaic"; color: string; x1: number; y1: number; x2: number; y2: number; bend?: [number, number]; path?: Array<[number, number]> }
  | { type: "pen"; color: string; pts: Array<[number, number]> }
  | { type: "text"; color: string; x: number; y: number; text: string; right?:number; angle?: number; tip?: [number,number] }
  | { type: "num"; color: string; x: number; y: number; n: number; tip?: [number,number]; caption?: string; offset?: [number,number] });
export type Shot = { bitmap: ImageBitmap | (HTMLCanvasElement & { close(): void }); full: Rect; sourceFull?: Rect; units: Unit[]; regions: Region[]; monitors?: (Monitor & { hdr?: boolean; hdrFailed?: boolean })[]; hdr?: HdrSettings; origin?: Rect; desktop?: boolean; external?: boolean; long?: boolean; scrollSource?: { capture: Capture; up: boolean; horizontal: boolean } };
export const positions=["tile","bottomRight","bottomLeft","topRight","topLeft","topCenter","bottomCenter","center"] as const;
export type Watermark={text:string;position:typeof positions[number];style:Style;color:string};
export type Edit = { rect: Rect; shapes: Shape[]; privacy: Privacy; rounded: boolean; shadow: boolean; radius?: number; strength?: number; watermark?:Watermark };
export type Capture = Edit & { shot: Shot; native: boolean };

/** 等两帧，确保浮层已从画面上消失。 */
export function nextPaint(): Promise<void> {
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

/** Windows 窗口截图为不透明 BGRA，复用消息缓冲区交换红蓝通道。 */
export async function readFrame() {
  const frame = await window.host.capture.frame();
  if ("png" in frame) return decode(new Blob([new Uint8Array(frame.png)], { type: "image/png" }));
  return decodePixels(frame.bgra, frame.width, frame.height);
}

/** 桌面像素的第四个通道未定义，转换时固定为不透明。 */
export function decodePixels(bgra: Uint8Array, width: number, height: number) {
  const bytes = new Uint8ClampedArray(bgra.buffer as ArrayBuffer, bgra.byteOffset, bgra.byteLength);
  if (typeof VideoFrame !== "undefined" && typeof VideoFrame.prototype.copyTo === "function") {
    // 部分桌面帧的保留字节为零，转成位图后仍会被浏览器当作透明度。
    for (let i = 3; i < bytes.length; i += 4) bytes[i] = 255;
    const frame = new VideoFrame(bytes, { format: "BGRX", codedWidth: width, codedHeight: height, timestamp: 0 });
    try { return createImageBitmap(frame); } finally { frame.close(); }
  }
  for (let i = 0; i < bytes.length; i += 4) {
    const blue = bytes[i];
    bytes[i] = bytes[i + 2];
    bytes[i + 2] = blue;
    bytes[i + 3] = 255;
  }
  return createImageBitmap(new ImageData(bytes, width, height));
}

/** 采集期间如果无法保证遮挡坐标与源图一致，反馈退回纯文字。 */
export async function freeze(mode: Mode, settings: CaptureSettings): Promise<Capture> {
  await nextPaint();
  const before = collect();
  const bitmap = await readFrame();
  const after = collect();
  if (!before.units.length || before.full.w !== innerWidth || before.full.h !== innerHeight || before.revisions[0] !== devicePixelRatio) {
    bitmap.close();
    throw Error("layout");
  }
  const { full, regions } = before;
  const privacy = defaultPrivacy(mode, settings);
  const unknown = Array.from(document.querySelectorAll('[role="menu"], [data-cf-dialog-content], [popover]:popover-open, [role="tooltip"]')).some(el => el.checkVisibility());
  // 终端正在输出时行内容会变，整行覆盖仍然有效，隐藏所有行的空白状态。
  const { terminalState: oldTerminal, units, ...layout } = before;
  const { terminalState: newTerminal, units: currentUnits, ...currentLayout } = after;
  if (String(oldTerminal) !== String(newTerminal)) {
    for (const unit of [...units, ...currentUnits]) if (unit.group === "terminal") unit.blank = false;
    if (mode === "feedback") privacy.groups.terminal = true;
  }
  const unstable = unknown || JSON.stringify(layout) !== JSON.stringify(currentLayout) ||
    JSON.stringify(units) !== JSON.stringify(currentUnits) || Math.abs(bitmap.width / full.w - bitmap.height / full.h) > .01;
  if (unstable && (mode === "feedback" || settings.mask.input.length)) {
    bitmap.close();
    throw Error("layout");
  }
  return { shot: { bitmap, full, regions, units }, rect: full, shapes: [], privacy, native: settings.resolution === "native", rounded: false, shadow: false };
}

/** 限制外图格式、文件和解码后的尺寸。 */
export async function decode(file: Blob) {
  if (!file.size || file.size > 64 * 1024 ** 2 || !/^image\/(png|jpeg|webp)$/.test(file.type)) throw Error("image");
  const signature = new DataView(await file.slice(0, 24).arrayBuffer());
  if (signature.byteLength < 24 || !(signature.getUint32(0) === 0x89504e47 || signature.getUint16(0) === 0xffd8 || signature.getUint32(8) === 0x57454250)) throw Error("format");
  const bitmap = await createImageBitmap(file);
  if (bitmap.width * bitmap.height > 32000000 || Math.max(bitmap.width, bitmap.height) > 16384) {
    bitmap.close();
    throw Error("size");
  }
  return bitmap;
}

const samples = new WeakMap<Shape, { src: CanvasImageSource; tiny: OffscreenCanvas }>();

/** 底图保持系统排列，遮挡也先投回原屏再取色、导出。 */
export function captureBase(shot: Shot, privacy: Privacy) {
  const units = shot.sourceFull ? shot.units.flatMap(u => screenPieces(u.box,shot.monitors!,true).map(box => ({...u,box}))) : shot.units;
  return renderBase(shot.bitmap,shot.sourceFull ?? shot.full,units,privacy);
}

/** 只在输出或取样时按屏裁切，拖动选框不复制底图。 */
function drawCrop(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, base: CanvasImageSource,
  r: Rect, sx: number, sy: number, w: number, h: number, pad: number, shot?: Shot) {
  if (!shot?.sourceFull) return ctx.drawImage(base,r.x*sx,r.y*sy,r.w*sx,r.h*sy,pad,pad,w,h);
  for (const m of shot.monitors!) {
    const part = intersect(r,m);
    if (!part) continue;
    const source = shiftPoint(part,m,true);
    ctx.drawImage(base,source.x*sx,source.y*sy,part.w*sx,part.h*sy,
      pad+(part.x-r.x)*w/r.w,pad+(part.y-r.y)*h/r.h,part.w*w/r.w,part.h*h/r.h);
  }
}

/** 把一个标注画到画布上，坐标为视口坐标；马赛克从已遮挡的底图取样，避免漏出原文。 */
export function drawShape(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, s: Shape, src: CanvasImageSource, scale: number, scaleY = scale, shot?: Shot) {
  ctx.save();
  if (s.type === "image") {
    const { x, y, w, h } = s.box;
    ctx.drawImage(s.bitmap, x, y, w, h);
    ctx.restore();
    return;
  }
  ctx.strokeStyle = ctx.fillStyle = s.color;
  const style = s.style ?? defaults;
  if (s.type !== "solid" && s.type !== "mosaic" && !(s.type === "rect" && style.fill)) ctx.globalAlpha = (style.opacity ?? 100)/100;
  ctx.lineWidth = style.width;
  if (style.dash === "┄┄┄") ctx.setLineDash([style.width*3, style.width*2]);
  if (style.dash === "······") ctx.setLineDash([.1, style.width*2]);
  ctx.lineCap = ctx.lineJoin = "round";
  if (s.type === "solid") {
    ctx.fillStyle = s.style ? s.color : "#15171c";
    ctx.fillRect(Math.floor(Math.min(s.x1, s.x2)) - 1, Math.floor(Math.min(s.y1, s.y2)) - 1, Math.ceil(Math.abs(s.x2 - s.x1)) + 3, Math.ceil(Math.abs(s.y2 - s.y1)) + 3);
  } else if (s.type === "rect") {
    ctx.beginPath();
    ctx.roundRect(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.abs(s.x2 - s.x1), Math.abs(s.y2 - s.y1), style.radius);
    if (style.fill) ctx.fill();
    ctx.stroke();
  } else if (s.type === "arrow") {
    const [cx,cy] = control(s);
    const angle = Math.atan2(s.y2-cy,s.x2-cx), reverse = Math.atan2(s.y1-cy,s.x1-cx);
    const head = Math.min(Math.hypot(s.x2-s.x1, s.y2-s.y1) * .5, 8 + style.width * 2);
    const start = ["←","↔","⇔"].includes(style.heads), end = style.heads !== "←" && style.heads !== "—" && style.heads !== "—●";
    const open = ["⇒","⇔"].includes(style.heads);
    const trim = open ? 0 : head*.8;
    ctx.beginPath();
    ctx.moveTo(s.x1 - (start ? Math.cos(reverse)*trim : 0), s.y1 - (start ? Math.sin(reverse)*trim : 0));
    ctx.quadraticCurveTo(cx,cy,s.x2 - (end ? Math.cos(angle)*trim : 0), s.y2 - (end ? Math.sin(angle)*trim : 0));
    ctx.stroke();
    /** 按样式画空心或实心箭头。 */
    function tip(x: number, y: number, a: number) {
      ctx.beginPath();
      ctx.setLineDash([]);
      ctx.moveTo(x - head*Math.cos(a-.45), y - head*Math.sin(a-.45));
      ctx.lineTo(x, y);
      ctx.lineTo(x - head*Math.cos(a+.45), y - head*Math.sin(a+.45));
      if (open) ctx.stroke(); else ctx.fill();
    }
    if (style.heads === "—●" || style.heads === "●→") {
      ctx.beginPath();
      const dotAtEnd = style.heads === "—●";
      ctx.arc(dotAtEnd ? s.x2 : s.x1,dotAtEnd ? s.y2 : s.y1,style.width*1.4,0,Math.PI*2);
      ctx.fill();
    }
    if (start) tip(s.x1, s.y1, reverse);
    if (end) tip(s.x2, s.y2, angle);
  } else if (s.type === "pen") {
    ctx.stroke(strokePath(s.pts));
  } else if (s.type === "mosaic") {
    const x = Math.min(s.x1, s.x2), y = Math.min(s.y1, s.y2), w = Math.abs(s.x2 - s.x1), h = Math.abs(s.y2 - s.y1);
    if (w > 2 && h > 2) {
      const block = style.block;
      if (s.path) {
        ctx.beginPath();
        for (const [px, py] of s.path) {
          ctx.moveTo(px + style.width/2, py);
          ctx.arc(px, py, style.width/2, 0, Math.PI*2);
        }
        ctx.clip();
      }
      const cached = samples.get(s);
      let tiny = cached?.src === src ? cached.tiny : undefined;
      if (!tiny) {
        tiny = new OffscreenCanvas(Math.max(1, Math.ceil(w / block)), Math.max(1, Math.ceil(h / block)));
        drawCrop(tiny.getContext("2d")!,src,{x,y,w,h},scale,scaleY,tiny.width,tiny.height,0,shot);
        samples.set(s,{ src, tiny });
      }
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(tiny, x, y, w, h);
    }
  } else if (s.type === "text") {
    const {box,rows}=labelLayout(s), arrow=textLeader(s,box);
    if (arrow) drawShape(ctx,{type:"arrow",...arrow,color:s.color,style:{...style,width:Math.max(2,style.size/5)}},src,scale,scaleY);
    if (s.angle) {
      const cx=box.x+box.w/2, cy=box.y+box.h/2;
      ctx.translate(cx,cy);
      ctx.rotate(s.angle);
      ctx.translate(-cx,-cy);
    }
    if (style.background) {
      ctx.save();
      ctx.globalAlpha=(style.backgroundOpacity ?? 85)/100;
      ctx.fillStyle=style.backgroundColor ?? "#202020";
      ctx.beginPath();
      ctx.roundRect(box.x,box.y,box.w,box.h,4);
      ctx.fill();
      ctx.restore();
    }
    drawLabel(ctx,rows,s.x,s.y,style,s.color);
  } else if (s.type === "num") {
    if (s.tip) {
      const dx=s.tip[0]-s.x, dy=s.tip[1]-s.y, length=Math.hypot(dx,dy);
      const inset=(style.size+4)/length;
      if (inset<1) drawShape(ctx,{type:"arrow",x1:s.x+dx*inset,y1:s.y+dy*inset,x2:s.tip[0],y2:s.tip[1],color:s.color,
        style:{...style,width:Math.max(2,style.size/4)}},src,scale,scaleY);
    }
    if (s.caption) {
      const box=labelRect(s);
      const [from,corner,end]=captionLine(s,box);
      ctx.beginPath();
      ctx.moveTo(...from);
      ctx.lineTo(...corner);
      ctx.lineTo(...end);
      ctx.lineWidth=Math.max(1,style.size/9);
      ctx.stroke();
      drawLabel(ctx,labelLayout(s).rows,box.x+4,box.y+3,style,s.color);
    }
    ctx.beginPath();
    ctx.arc(s.x, s.y, style.size, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = s.color === "#ffffff" || s.color === "#ffd60a" ? "#111" : "#fff";
    ctx.font = "700 " + style.size * .82 + "px 'Segoe UI', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(sequence(s.n, style.format), s.x, s.y + 0.5,style.size*1.7);
  }
  ctx.restore();
}


/** 按同一行高绘制标号说明和文字，浅色文字改用深色描边。 */
function drawLabel(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, rows:{text:string}[], x:number, y:number, style:Style, color:string) {
  ctx.font=fontOf(style);
  ctx.textBaseline="middle";
  ctx.lineWidth=style.outlineWidth || Math.max(2,style.size*.22);
  ctx.strokeStyle=outlineColor(style,color);
  rows.forEach(({text:line},i) => {
    const baseline=y+style.size*1.3*(i+.5);
    if (style.outline) ctx.strokeText(line,x,baseline);
    ctx.fillText(line,x,baseline);
  });
}

/** 预览和最终成图使用同一套尺寸和图层顺序。 */
export function dimensions({ shot, rect, native, shadow, strength }: Capture) {
  const source = shot.sourceFull ?? shot.full;
  const sx = shot.bitmap.width / source.w, sy = shot.bitmap.height / source.h;
  // 混合缩放时只按选区覆盖的屏幕计算。跨不同倍率的选区保留原图，避免接缝和变形。
  let outputX = sx, outputY = sy;
  if (!native && !shot.long) {
    const scales = shot.monitors?.filter(m => intersect(m, rect)).map(m => m.scaleFactor);
    const scale = scales?.some(s => s !== scales[0]) || (shot.sourceFull && scales && scales.length > 1) ? 1 : scales?.[0];
    outputX = scale ? sx / scale : Math.min(1, sx);
    outputY = scale ? sy / scale : Math.min(1, sy);
  }
  const pixels = shot.desktop ? pixelBox(rect,sx,sy) : undefined;
  const crop = pixels && pixels.w > 0 && pixels.h > 0
    ? { x:pixels.x/sx, y:pixels.y/sy, w:pixels.w/sx, h:pixels.h/sy } : rect;
  const w = Math.max(1, Math.round(crop.w * outputX));
  const h = Math.max(1, Math.round(crop.h * outputY));
  const pad = shadow ? strength ?? 18 : 0;
  return { sx, sy, crop, w, h, pad, width: w + pad * 2, height: h + pad * 2 };
}

/** 在原始遮挡底图上合成，手动实色层总在最上方。 */
export function compose(c: Capture, base: CanvasImageSource = c.shot.long && !c.shot.units.length ? c.shot.bitmap : captureBase(c.shot,c.privacy)) {
  const { sx, sy, crop: r, w, h, pad, width, height } = dimensions(c);
  if (width * height > 32000000) throw Error("size");
  const output = new OffscreenCanvas(width, height);
  const ctx = output.getContext("2d")!;
  ctx.beginPath();
  ctx.roundRect(pad, pad, w, h, c.rounded ? (c.radius ?? 12) * w/r.w : 0);
  if (c.shadow) {
    ctx.shadowBlur = pad;
    ctx.shadowOffsetY = Math.round(pad/4);
    ctx.shadowColor = "#0008";
    ctx.fill();
    ctx.shadowColor = "transparent";
  }
  ctx.clip();
  ctx.imageSmoothingQuality = "high";
  drawCrop(ctx,base,r,sx,sy,w,h,pad,c.shot);
  ctx.translate(pad, pad);
  ctx.scale(w / r.w, h / r.h);
  ctx.translate(-r.x, -r.y);
  drawLayers(ctx, c, base, sx, sy);
  return output;
}

/** 水印随选区定位，平铺按文字宽度留空，预览和成图共用。 */
function drawWatermark(ctx:CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D,r:Rect,mark:Watermark) {
  const {style,color,text,position}=mark;
  ctx.save();
  ctx.font=fontOf(style);
  ctx.globalAlpha=style.opacity/100;
  ctx.fillStyle=color;
  const width=ctx.measureText(text).width;
  if (position==="tile") {
    const step=width+style.size*4;
    const span=Math.hypot(r.w,r.h);
    ctx.translate(r.x+r.w/2,r.y+r.h/2);
    ctx.rotate(-Math.PI/6);
    for (let i=-Math.ceil(span/(step*2));i<=span/(step*2);i++)
      for (let j=-Math.ceil(span/(style.size*8));j<=span/(style.size*8);j++)
        drawLabel(ctx,[{text}],i*step-width/2,j*style.size*4-style.size*.65,style,color);
  } else {
    const x=position.endsWith("Left") ? 10 : position.endsWith("Right") ? r.w-width-10 : (r.w-width)/2;
    const y=position.startsWith("top") ? 10 : position.startsWith("bottom") ? r.h-style.size*1.3-10 : r.h/2-style.size*.65;
    drawLabel(ctx,[{text}],r.x+Math.max(0,x),r.y+Math.max(0,y),style,color);
  }
  ctx.restore();
}

/** 识别出的敏感文字可能位于粘贴图中，预览和输出都要盖在图层之上。 */
export function drawLayers(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, c: Capture, base: CanvasImageSource, sx: number, sy: number) {
  const shapes = ordered(c.shapes);
  for (const shape of shapes) if (shape.type !== "solid") drawShape(ctx,shape,base,sx,sy,c.shot);
  if (c.watermark?.text.trim()) drawWatermark(ctx,c.rect,c.watermark);
  ctx.fillStyle = document.documentElement.classList.contains("dark") ? "#171b23" : "#eef1f6";
  for (const u of c.shot.units) {
    if (u.group !== "detected" || !isMasked(u,c.privacy)) continue;
    const b = u.box;
    if (c.shot.desktop && u.pattern) {
      ctx.save();
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(u.pattern,b.x-1,b.y-1,b.w+2,b.h+2);
      ctx.restore();
    }
    else ctx.fillRect(b.x-1,b.y-1,b.w+2,b.h+2);
  }
  for (const shape of shapes) if (shape.type === "solid") drawShape(ctx,shape,base,sx,sy);
}

/** 仅统计实际出现在选区内的手动遮挡。 */
export function manualCount(c: Capture) {
  return c.shapes.filter(s => s.type === "solid" && intersect(c.rect, {
    x: Math.min(s.x1,s.x2), y: Math.min(s.y1,s.y2), w: Math.abs(s.x1-s.x2), h: Math.abs(s.y1-s.y2),
  })).length;
}

/** 实色遮挡不能被后画的马赛克覆盖。 */
export function ordered(shapes: Shape[]) {
  return [...shapes.filter(s => s.type !== "solid"), ...shapes.filter(s => s.type === "solid")];
}

/** 隐藏普通标注时始终保留外图和手动遮挡。 */
export function protectedLayers(shapes: Shape[]) {
  return shapes.filter(s => s.type === "image" || s.type === "solid" || s.type === "mosaic" || (s.type === "rect" && s.style?.fill));
}

/** 仅确认时编码。 */
export async function encode(c: Capture, base?: HTMLCanvasElement) {
  const out = compose(c, base);
  try { return await out.convertToBlob({ type: "image/png" }); }
  finally { out.width = out.height = 1; }
}

/** 只识别当前选区。合并同一行中被拆开的敏感字块，保留其他文字供单击加遮。 */
export async function detectText(c: Capture, base: HTMLCanvasElement) {
  const { sx, sy, crop: r } = dimensions(c);
  const scale = Math.min(1, 3800/Math.max(r.w*sx,r.h*sy));
  const out = new OffscreenCanvas(Math.max(1,Math.round(r.w*sx*scale)), Math.max(1,Math.round(r.h*sy*scale)));
  const ctx = out.getContext("2d")!;
  drawCrop(ctx,base,r,sx,sy,out.width,out.height,0,c.shot);
  ctx.scale(out.width/r.w,out.height/r.h);
  ctx.translate(-r.x,-r.y);
  drawLayers(ctx,c,base,sx,sy);
  const bytes = new Uint8Array(await (await out.convertToBlob()).arrayBuffer());
  const boxes = await window.host.capture.detect(bytes);
  const dx = r.w/out.width, dy = r.h/out.height;
  const units: Unit[] = [];
  const overrides = { ...c.privacy.overrides };
  for (const b of boxes) {
    const box = { x: r.x + (b.x-2)*dx, y: r.y + (b.y-2)*dy, w: (b.w+4)*dx, h: (b.h+4)*dy };
    // 重复识别保留已确认的单项选择。
    if (c.shot.units.some(u => {
      if (u.group !== "detected") return false;
      const overlap = intersect(u.box,box);
      return overlap && overlap.w*overlap.h > box.w*box.h*.8;
    })) continue;
    const last = units.at(-1);
    if (last && overrides[last.id] === b.sensitive && Math.abs(box.y-last.box.y) < box.h*.6 && box.x >= last.box.x && box.x-last.box.x-last.box.w < box.h) {
      const end = Math.max(last.box.y+last.box.h, box.y+box.h);
      last.box.y = Math.min(last.box.y,box.y);
      last.box.h = end-last.box.y;
      last.box.w = Math.max(last.box.w, box.x+box.w-last.box.x);
      continue;
    }
    const id = "detected:" + (c.shot.units.length + units.length);
    overrides[id] = b.sensitive;
    units.push({ group: "detected", id, box, match: b.match && c.shot.units.length + ":" + b.match });
  }
  if (!units.length) return null;
  // 从识别时的合成图取色，避免移动粘贴图后从底层重新采样。
  if (c.shot.desktop) for (const unit of units) {
    const b = unit.box;
    const pattern = new OffscreenCanvas(Math.max(1, Math.ceil(b.w/9)), Math.max(1, Math.ceil(b.h/9)));
    const sample = pattern.getContext("2d", { alpha: false })!;
    sample.imageSmoothingQuality = "high";
    sample.drawImage(out,(b.x-r.x)/dx,(b.y-r.y)/dy,b.w/dx,b.h/dy,0,0,pattern.width,pattern.height);
    unit.pattern = pattern;
  }
  return { shot: { ...c.shot, units: [...c.shot.units, ...units] }, privacy: { ...c.privacy, overrides } };
}
