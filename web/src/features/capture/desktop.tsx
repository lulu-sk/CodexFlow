import React, { useLayoutEffect, useRef, useState } from "react";
import type { Root } from "react-dom/client";
import type { Box, DesktopFrame, DesktopLayout, DesktopResult } from "../../../../electron/desktop";
import { Editor } from "./editor";
import { readMarkOptions } from "./preferences";
import { decodePixels, dimensions, encode, protectedLayers, type Capture } from "./image";
import { defaultPrivacy, intersect } from "./privacy";
import { DEFAULT_CAPTURE, type ScrollShortcut } from "../../../../electron/captureSettings";
import { shiftPoint, windowRegion, type Monitor } from "./screen-layout";
import type { HdrRequest } from "../../../../electron/desktopHdr";

declare global {
  interface Window {
    desktopCapture?: {
      init(index?: number): Promise<DesktopFrame & { layout: DesktopLayout; edit?: string; count: number; areas?: Box[] }>;
      clearHistory(): Promise<{pending:boolean}>;
      live():Promise<void>;
      ready(): Promise<void>;
      element?(point: {x:number;y:number}): Promise<Box | undefined>;
      hdr(request: HdrRequest): Promise<boolean>;
      savePng(encode: () => Promise<Uint8Array>): Promise<boolean>;
      finish(value?: Partial<NonNullable<DesktopResult>> & { edit?: string; index?: number; rect?:Box }): Promise<void>;
      aperture(value?: Box): Promise<string[] | undefined>;
      onScrollShortcut(callback: (action: ScrollShortcut) => void): () => void;
      strip(): Promise<Pick<DesktopFrame, "area" | "pixels">>;
      wheel(direction: string, auto: boolean): Promise<boolean>;
      scroll: boolean;
      record?(box:Box,masks:import("../../../../electron/recording/region").Mark[],joined?:Monitor[]):Promise<Box | undefined>;
    };
  }
}

/** 贴入的图片和文字遮挡采样图不能直接序列化，历史中保留无损副本。 */
function snapshot({ shot, ...edit }: Capture) {
  return JSON.stringify({ ...edit, shot }, (key,value) => {
    if (key === "bitmap" && value === shot.bitmap) return;
    if (!(value instanceof ImageBitmap || value instanceof OffscreenCanvas)) return value;
    const canvas = document.createElement("canvas");
    canvas.width=value.width;
    canvas.height=value.height;
    canvas.getContext("2d")!.drawImage(value,0,0);
    return canvas.toDataURL();
  });
}

/** 还原编辑对象时，附加图片只从历史内嵌的数据读取。 */
async function restore(edit: string, bitmap: Capture["shot"]["bitmap"]): Promise<Capture> {
  const state: Capture = JSON.parse(edit);
  state.shot.bitmap = bitmap;
  /** 解码历史中的附加图层。 */
  async function picture(data: unknown) {
    if (typeof data !== "string" || !data.startsWith("data:image/png;base64,")) throw Error("image");
    const image = new Image();
    image.src = data;
    await image.decode();
    return createImageBitmap(image);
  }
  for (const shape of state.shapes) if (shape.type === "image") shape.bitmap = await picture(shape.bitmap);
  for (const unit of state.shot.units) if (unit.pattern) {
    const img = await picture(unit.pattern);
    unit.pattern = new OffscreenCanvas(img.width,img.height);
    unit.pattern.getContext("2d")!.drawImage(img,0,0);
    img.close();
  }
  return state;
}

/** 在独立窗口内切换整屏底图，当前截图和未提交的修改均可返回。 */
function Desktop({ initial,layout,count,pointer,areas }: { initial: Capture; layout: DesktopLayout; count: number; pointer?: DesktopFrame["pointer"]; areas?:Box[] }) {
  const { settings, copyOnly } = layout;
  const keepHistory = settings.historyLimit > 0;
  const bridge = window.desktopCapture!;
  const [page,setPage] = useState({ index:0, value:initial, selected:false });
  const edits = useRef(new Map<number,string>());
  const [available,setAvailable] = useState(count);
  useLayoutEffect(() => { void bridge.ready(); }, []);
  /** 只把最终选区和可安全隐藏标注的底图送到贴图窗口。 */
  async function finish(state: Capture, blob?: Blob, target: "insert" | "feedback" | "pin" = "insert", translated=false) {
    // 长图回看时恢复开始滚动前的整屏画面及原选区。
    const scroll = state.shot.scrollSource;
    const source = scroll?.capture ?? state;
    const edit = keepHistory && source.shot.desktop ? snapshot(source) : undefined;
    const history = { edit,index:page.index,rect:settings.areaLimit && source.shot.desktop ? source.rect : undefined };
    if (!blob) return bridge.finish(history);
    const result: NonNullable<DesktopResult> = { png:new Uint8Array(await blob.arrayBuffer()), pin:target === "pin" };
    if (target === "feedback") {
      // 只传选区内的面板位置。手动遮挡已经合成，对照译图的布局不能沿用原坐标。
      const { w,h,pad,crop:rect } = dimensions(state);
      const sx = w/rect.w, sy = h/rect.h;
      result.feedback = translated ? [] : state.shot.units.flatMap(({ id, group, blank, box }) => {
        const r = intersect(box, rect);
        if (!r || group === "detected") return [];
        return [{ id, group, blank, box:{ x:pad+(r.x-rect.x)*sx, y:pad+(r.y-rect.y)*sy, w:r.w*sx, h:r.h*sy } }];
      });
    }
    if (result.pin && source.shot.origin) {
      const { rect } = source;
      const origin = source.shot.origin;
      const { sx,sy } = dimensions(source);
      const { width,height,pad } = dimensions(state);
      const header = new DataView(result.png.buffer,result.png.byteOffset);
      const paired=translated && (header.getUint32(16)!==width || header.getUint32(20)!==height);
      const screen = source.shot.monitors?.find(m => rect.x >= m.x && rect.x+rect.w <= m.x+m.w && rect.y >= m.y && rect.y+rect.h <= m.y+m.h);
      const point = shiftPoint(rect,screen,true);
      const x = Math.round(point.x*sx)-pad, y = Math.round(point.y*sy)-pad;
      // 长图以滚动起点为锚，超出所在屏时按比例缩小。
      const monitor = scroll && (screen?.source ?? screen ?? source.shot.monitors?.find(m => rect.x >= m.x && rect.x < m.x+m.w && rect.y >= m.y && rect.y < m.y+m.h));
      const bottom = Math.round((point.y+rect.h)*sy)+pad;
      const right = Math.round((point.x+rect.w)*sx)+pad;
      const leftward = scroll?.horizontal && scroll.up, upward = !scroll?.horizontal && scroll?.up;
      const room = monitor ? upward ? bottom-monitor.y*sy : (monitor.y+monitor.h)*sy-y : height;
      const across = monitor ? leftward ? right-monitor.x*sx : (monitor.x+monitor.w)*sx-x : width;
      const scale = Math.min(1,room/height,across/width);
      const w = Math.max(1,Math.round(width*scale)), h = Math.max(1,Math.round(height*scale));
      // 拼图尺寸与原选区不同，交给贴图窗口按屏幕适配，避免把两栏压成一栏。
      if (!paired && (!source.shot.sourceFull || screen)) result.bounds = { x:origin.x+(leftward ? right-w : x),y:origin.y+(upward ? bottom-h : y),w,h };
      // 隐藏标注仍须保留所有遮挡和外图，避免复制原图时暴露隐私。
      const protectedShapes = protectedLayers(state.shapes);
      if (!translated && protectedShapes.length !== state.shapes.length) result.original = new Uint8Array(await (await encode({ ...state,shapes:protectedShapes })).arrayBuffer());
    }
    return bridge.finish({ ...result,...history });
  }
  /** 每次只解码要显示的一页，零号页始终是本次按键时冻结的桌面。 */
  async function browse(delta: number,state: Capture & { selected:boolean }) {
    const index = page.index+delta;
    if (index < 0 || index > available) return;
    edits.current.set(page.index,snapshot(state));
    const frame = index ? await readFrame(index) : null;
    if(!index)await bridge.live();
    const value = await restore(edits.current.get(index) ?? frame!.edit!,frame?.bitmap ?? initial.shot.bitmap);
    value.native = initial.native;
    if (page.index) page.value.shot.bitmap.close();
    for (const s of page.value.shapes) if (s.type === "image") s.bitmap.close();
    setPage({ index,value,selected:(value as Capture & { selected:boolean }).selected });
  }
  return <Editor key={page.index} initial={page.value} feedback={false} copyOnly={copyOnly} doubleClick={settings.doubleClick} liveDesktop={!page.index} recordAfterSelection={layout.record && !page.index} selectedInitially={page.selected}
    initialPointer={page.value === initial ? pointer : undefined} areas={areas}
    onBrowse={available ? browse : undefined} onCancel={() => bridge.finish()} onExport={state => finish(state)} onClearHistory={available && !page.index ? async () => {
      const {pending} = await bridge.clearHistory();
      edits.current.clear();
      setAvailable(0);
      if (pending) throw Error("pending");
    } : undefined}
    onFeedback={layout.standalone ? undefined : (state,blob,translated) => finish(state,blob,"feedback",translated)}
    onPin={(blob,state,translated) => finish(state,blob,"pin",translated)} onConfirm={finish} />;
}

/** 使用隔离脚本已经画好的冻结帧，避免跨上下文再复制整屏像素。 */
async function readFrame(index: number) {
  const frame = await window.desktopCapture!.init(index);
  const { area,pixels } = frame;
  if (pixels.length) return { ...frame,bitmap:await decodePixels(pixels,area.w,area.h) };
  const canvas=document.getElementById("desktop-freeze");
  if (!(canvas instanceof HTMLCanvasElement) || canvas.width!==area.w || canvas.height!==area.h) throw Error("frame");
  canvas.remove();
  canvas.removeAttribute("id");
  canvas.hidden=false;
  const bitmap = Object.assign(canvas,{
    /** 切换历史时及时释放像素。 */
    close() { canvas.width=canvas.height=1; }
  });
  return { ...frame,bitmap };
}

/** 桌面原图留在临时窗口，应用内的隐私区域从客户区映射到虚拟桌面。 */
export async function showDesktop(root: Root) {
  const bridge = window.desktopCapture!;
  try {
    // 提前初始化编辑器，但不让空白编辑器进入合成帧。
    const empty = { x:0,y:0,w:1,h:1 };
    const blank = await createImageBitmap(new ImageData(1,1));
    root.render(<div hidden><Editor initial={{ shot:{bitmap:blank,full:empty,regions:[],units:[]},rect:empty,shapes:[],
      rounded:false,shadow:false,native:true,privacy:defaultPrivacy("input",DEFAULT_CAPTURE) }} feedback={false}
      onCancel={() => {}} onPin={() => {}} onConfirm={async () => {}} /></div>);
    const { area,owner,front,regions,displays,layout,bitmap,count,pointer,areas } = await readFrame(0);
    const full = { x: 0, y: 0, w: innerWidth, h: innerHeight };
    const sx = full.w / area.w, sy = full.h / area.h;
    /** 负屏幕坐标先平移再缩放。 */
    function project(r: Box) {
      return intersect(full, { x: (r.x-area.x)*sx, y: (r.y-area.y)*sy, w: r.w*sx, h: r.h*sy });
    }
    const windows = regions.map(r => {
      const box=project(windowRegion(r,displays));
      return box && r.window ? { ...box,window:true } : box;
    });
    // 子控件已在外框内。后备边界和全桌面窗口只用于选区，不能据此移除隐私遮挡。
    const above = windows.slice(0,front);
    const occluders = above.filter((r,i): r is Box => !!r && !!regions[i].window && !regions[i].uncertain);
    /** 将应用面板映射到实际桌面坐标。 */
    function panel(r: Box) {
      const dx = owner.w / layout.full.w, dy = owner.h / layout.full.h;
      return project({ x: owner.x + r.x*dx, y: owner.y + r.y*dy, w: r.w*dx, h: r.h*dy });
    }
    // 让弹窗也能单击选中，底下面板的隐私遮挡不能盖住报错。
    const dialog = layout.dialog && panel(layout.dialog);
    if (dialog) occluders.push(dialog);
    const units = layout.units.flatMap(unit => {
      const box = panel(unit.box);
      if (!box) return [];
      // 其他应用盖住的位置不能按下面的项目或终端行响应点击。
      let visible = [box];
      for (const cover of occluders) visible = visible.flatMap(r => {
        const o = intersect(cover, r);
        if (!o) return [r];
        return [ { ...r, h: o.y-r.y }, { ...r, y: o.y+o.h, h: r.y+r.h-o.y-o.h },
          { ...o, x: r.x, w: o.x-r.x }, { ...o, x: o.x+o.w, w: r.x+r.w-o.x-o.w } ].filter(piece => piece.w>0 && piece.h>0);
      });
      return visible.map((piece,index) => ({ ...unit, id: unit.id + ":" + index, box: piece }));
    });
    const monitors = displays.flatMap(display => {
      const box = project(display);
      return box ? [{ ...box, scaleFactor: display.scaleFactor, hdr: display.hdr, hdrFailed: display.hdrFailed }] : [];
    });
    const {hdrMode,hdrFormat,hdrTone}=layout.settings;
    const shot = { bitmap, units, full, desktop: true, monitors, origin: area, hdr: {hdrMode,hdrFormat,hdrTone},
      regions: [...above, dialog, ...(layout.regions ?? []).map(panel), ...windows.slice(front), ...monitors].filter((r): r is Box => !!r) };
    root.render(<Desktop count={count} layout={layout} areas={areas} pointer={pointer && {x:(pointer.x-area.x)*sx,y:(pointer.y-area.y)*sy}}
      initial={{ shot, rect: full, shapes: [], ...readMarkOptions().effects,
      native: layout.settings.resolution === "native", privacy: defaultPrivacy("input", layout.settings) }} />);
  } catch {
    await bridge.finish();
  }
}
