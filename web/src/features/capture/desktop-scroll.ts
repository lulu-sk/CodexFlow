import { pixelBox } from "../../../../electron/captureGeometry";
import { decodePixels, dimensions, type Capture } from "./image";
import { intersect, isMasked, type Rect } from "./privacy";
import { shiftPoint, type Monitor } from "./screen-layout";

export type ScrollCommand = "axis" | "auto" | "previous" | "next" | "trimStart" | "trimEnd" | "autoCrop";
export type ScrollControls = { auto: boolean; reverse: boolean; autoCrop: boolean; command?: (action: ScrollCommand) => void; move?: (target: Rect) => void };
export type ScrollPreview = ScrollControls & { w: number; h: number; horizontal: boolean; position: number; remaining: number;
  rect: Rect; preview?: HTMLCanvasElement; missed?: boolean; conflicts?: string[] };
type ScrollResult = { capture: Capture; issue?: "scrollLimit" | "scrollInterrupted" };

/** 首帧来自冻结画布，后续直接抽样桌面字节，静止时不解码整屏。 */
function signatures(data: Uint8Array | Uint8ClampedArray, width: number, height: number, bgra: boolean, horizontal: boolean) {
  const extent = horizontal ? height : width;
  const rows = new Uint32Array(horizontal ? width : height);
  const red = bgra ? 2 : 0, blue = bgra ? 0 : 2;
  // 横滚时固定页头和页脚的文字会穿过每一列，纵滚时两侧固定栏同理。
  const margin = Math.max(2, Math.floor(extent / 10));
  for (let y = 0; y < rows.length; y++) {
    for (let x = margin; x < extent-margin; x += Math.max(1, Math.floor(extent/160))) {
      const i = 4*(horizontal ? x*width+y : y*width+x);
      rows[y] = Math.imul(rows[y], 31) + data[i+red]*65536 + data[i+1]*256 + data[i+blue];
    }
  }
  return rows;
}

/** 只接受有足够非空内容佐证的向下重叠，停住和重复帧都不追加。 */
export function scrollOffset(before: Uint32Array, after: Uint32Array) {
  const height = before.length;
  if (height !== after.length || before.every((row,i) => row === after[i])) return 0;
  let best = 0, score = 0, second = 0;
  for (let shift = 0; shift < height*.85; shift++) {
    let misses = 0, detail = 0;
    const overlap = height - shift;
    // 固定页头、页脚不参与匹配，接缝也落在中间的可信区域。
    const margin = Math.max(1,Math.floor(overlap/5));
    const tolerance = (overlap-2*margin)*.12;
    for (let i = margin; i < overlap-margin; i++) {
      if (before[i+shift] !== after[i]) {
        if (++misses > tolerance) break;
      } else if (after[i] !== after[i-1]) detail++;
    }
    if (misses > tolerance || detail < 6) continue;
    if (detail > score) {
      second = score;
      best = shift;
      score = detail;
    } else second = Math.max(second,detail);
  }
  // 等高重复条纹会同时对上多个位置，宁可提示回滚也不追加错误的行。
  return second >= score*.85 ? 0 : best;
}

/** 动图或延迟加载会改变整片像素。只让分散在正文中的独有行共同确认位移，零位移也参与判断。 */
export function scrollDelta(before:Uint32Array, after:Uint32Array): number | undefined {
  const size = before.length;
  if (!size || size !== after.length) return;
  const forward = scrollOffset(before,after), backward = scrollOffset(after,before);
  if (forward || backward) return forward && backward ? undefined : forward-backward;
  if (after.reduce((n,row,i) => n + Number(row !== before[i]),0) <= size*.12) return 0;

  const margin = Math.floor(size/10);
  const positions = new Map<number,number>();
  for (let i=margin;i<size-margin;i++) {
    const row = before[i];
    if (row === before[i-1]) continue;
    positions.set(row,positions.has(row) ? -1 : i);
  }
  const votes = new Map<number,{count:number;first:number;last:number}>();
  for (let i=margin;i<size-margin;i++) {
    if (after[i] === after[i-1]) continue;
    const at = positions.get(after[i]);
    if (at === undefined || at < 0 || Math.abs(at-i) > size/2) continue;
    const vote = votes.get(at-i);
    if (vote) { vote.count++; vote.last=i; }
    else votes.set(at-i,{count:1,first:i,last:i});
  }
  let best = 0, score = 0, second = 0;
  for (const [delta,{count}] of votes) {
    if (count > score) { second=score; score=count; best=delta; }
    else second=Math.max(second,count);
  }
  const match = votes.get(best);
  if (!match || score < 8 || second*2 >= score || match.last-match.first < size*.18) return;
  // 页面切换或只有一个小浮窗移动时，其余重叠内容也必须能对上。
  const start = margin+Math.max(0,-best), end = size-margin-Math.max(0,best);
  let same = 0;
  for (let i=start;i<end;i++) if (after[i] === before[i+best]) same++;
  if (same >= (end-start)*.4) return best;
}

/** 按钮一旦生效就停止等待，迟到的帧不能写入已确认的预览。 */
async function nextStrip(bridge: NonNullable<Window["desktopCapture"]>, signal: AbortSignal, delay: number) {
  let stop!: () => void;
  const stopped = new Promise<void>(resolve => { stop = resolve; });
  signal.addEventListener("abort",stop,{once:true});
  try {
    if (delay > 0) await Promise.race([stopped,new Promise(resolve => setTimeout(resolve,delay))]);
    if (!signal.aborted) return await Promise.race([stopped,bridge.strip()]);
  } finally {
    signal.removeEventListener("abort",stop);
  }
}

/** 同一套区间计算用于上下、左右拼接，回看旧内容时只移动预览框。 */
export function scrollRange(size: number, length: number, position: number, delta: number, trim?: "start" | "end") {
  const current = position + delta;
  const start = trim === "start" ? current : Math.min(0,current);
  const end = trim === "end" ? current+size : Math.max(length,current+size);
  return { start, end, position:current-start, length:end-start };
}

/** 仅缓存一张当前帧和一块按需扩展的拼图，控制器始终操作用户看到的那一帧。 */
export async function desktopScroll(c: Capture, area: Monitor, progress: (view: ScrollPreview) => void,
  signal: AbortSignal, controls: ScrollControls,
  save: (capture: () => Promise<Capture>) => Promise<AbortSignal | undefined>): Promise<ScrollResult | undefined> {
  const bridge = window.desktopCapture!;
  const crop = c.rect;
  if (!bridge.scroll || !intersect(crop, area)) throw Error("crop");
  const box = { ...crop,...shiftPoint(crop,area,true) };
  const { sx, sy, pad } = dimensions(c);
  const { x,y,w,h } = pixelBox(box,sx,sy);
  const masks = c.shot.units.filter(u => isMasked(u,c.privacy));
  let masked = masks.some(u => intersect(u.box,crop));
  let rect = crop, target = crop;
  const preview = document.createElement("canvas");
  const frame = new OffscreenCanvas(w,h);
  const ctx = frame.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(c.shot.bitmap,x,y,w,h,0,0,w,h);
  let last = signatures(ctx.getImageData(0,0,w,h).data,w,h,false,false);
  let current = frame.transferToImageBitmap();
  let canvas = new OffscreenCanvas(w,h);
  canvas.getContext("2d")!.drawImage(current,0,0);
  let horizontal = false, size = h, length = h, offset = 0, position = 0, growth = 0;
  let conflicts: string[] | undefined, missed = false, idle = 0, nextWheel = 0;
  /** 将滚动轴上的一段转成源图或目标图的物理矩形。 */
  function region(at: number, span: number): [number,number,number,number] {
    return horizontal ? [at,0,span,h] : [0,at,w,span];
  }
  /** 缩略图只显示保留区，受保护的图片不绘制任何原始像素。 */
  function snapshot() {
    const [,,width,height] = region(0,length);
    const thumb = preview.getContext("2d")!;
    const scale = Math.min(1,(horizontal ? 1200 : 300)/width,(horizontal ? 300 : 1200)/height);
    const pw = Math.ceil(width*scale), ph = Math.ceil(height*scale);
    if (preview.width !== pw) preview.width = pw;
    if (preview.height !== ph) preview.height = ph;
    thumb.clearRect(0,0,pw,ph);
    if (!masked) thumb.drawImage(canvas,...region(offset,length),0,0,pw,ph);
    const [left,top] = region(position,size);
    thumb.strokeStyle = missed ? "#ffb020" : "#32d74b";
    thumb.lineWidth = 2;
    thumb.strokeRect(left*scale+1,top*scale+1,Math.max(1,w*scale-2),Math.max(1,h*scale-2));
    progress({ w:width,h:height,rect,preview,missed,conflicts,horizontal,position,
      remaining:length-size-position,auto:controls.auto,reverse:controls.reverse,autoCrop:controls.autoCrop });
  }
  /** 只在边界变化时更新拼图，接缝取重叠区域中点，保留当前屏幕的固定栏。 */
  function merge(image: ImageBitmap, delta: number, trim?: "start" | "end") {
    const next = scrollRange(size,length,position,delta,trim);
    const max = Math.min(16000, Math.floor(32000000/((horizontal ? h : w)+2*pad))-2*pad);
    // 流畅滚动时一次滚轮会产生多帧，按实际拼图长度限制，避免小步滚动提前截断。
    if (next.length > max || next.length > size*120) return false;
    // 反向自动裁剪越过起点时，首尾同时变化，整张换成当前帧才能保留两端固定栏。
    if (next.length === size && (next.start || next.end !== length)) {
      canvas.getContext("2d")!.drawImage(image,0,0);
      offset = growth = 0;
      length = size;
    } else if (next.start || next.end !== length) {
      const capacity = horizontal ? canvas.width : canvas.height;
      if (offset+next.start < 0 || offset+next.end > capacity) {
        const span = Math.min(max, Math.max(next.length,Math.ceil(capacity*1.5)));
        const [,,cw,ch] = region(0,span);
        const expanded = new OffscreenCanvas(cw,ch);
        const target = next.start < 0 ? span-length : 0;
        expanded.getContext("2d")!.drawImage(canvas,...region(offset,length),...region(target,length));
        canvas.width = 1;
        canvas = expanded;
        offset = target;
      }
      const start = next.start !== 0;
      const seam = Math.floor((size-Math.abs(delta))/2);
      const first = start ? 0 : seam, span = size-seam;
      offset += next.start;
      canvas.getContext("2d")!.drawImage(image,...region(first,span),...region(offset+next.position+first,span));
      if (next.length > length) growth = start ? -1 : 1;
      length = next.length;
    }
    position = next.position;
    return true;
  }
  // 拖动只保留最后一个目标，穿透窗口和取帧始终按顺序更新。
  controls.move = next => {
    controls.auto = false;
    target = next;
  };
  /** 裁剪和切换轴立即刷新，不等待下一次取帧。 */
  controls.command = action => {
    if (signal.aborted) return;
    if (action === "axis") {
      target = rect;
      horizontal = !horizontal;
      size = length = horizontal ? w : h;
      growth = offset = position = 0;
      missed = controls.auto = controls.reverse = false;
      canvas.width = w;
      canvas.height = h;
      canvas.getContext("2d")!.drawImage(current,0,0);
      ctx.drawImage(current,0,0);
      last = signatures(ctx.getImageData(0,0,w,h).data,w,h,false,horizontal);
    } else if (action === "trimStart" || action === "trimEnd") {
      if (!missed) merge(current,0,action === "trimStart" ? "start" : "end");
    } else if (action === "autoCrop") controls.autoCrop = !controls.autoCrop;
    else if (action === "auto") controls.auto = !controls.auto;
    else {
      controls.reverse = action === "previous";
      if (!controls.auto) void bridge.wheel(direction(),false).catch(() => {});
    }
    idle = nextWheel = 0;
    snapshot();
  };
  /** 正向默认向下或向右。 */
  function direction() {
    return horizontal ? controls.reverse ? "left" : "right" : controls.reverse ? "up" : "down";
  }
  /** 拼接跟得上才继续滚动，静止时留出应用响应时间，移出选区不累计到底次数。 */
  async function advance() {
    const now = performance.now();
    if (!controls.auto || missed || signal.aborted || now < nextWheel) return;
    if (idle >= 3) {
      controls.auto = false;
      snapshot();
      return;
    }
    nextWheel = now + (idle ? 300 : 125);
    const requested = direction();
    const sent = await bridge.wheel(requested,true);
    if (controls.auto && requested === direction()) idle = sent ? idle+1 : 0;
  }
  /** 每次只取一帧，取图和拼接耗时计入间隔。静止时降低采样频率。 */
  async function collect(): Promise<ScrollResult["issue"]> {
    snapshot();
    let nextFrame = performance.now()+50;
    let movingUntil = 0;
    while (!signal.aborted) {
      if (target !== rect) {
        // 快速拖动也要给相邻帧留下足够的重叠内容。
        const axis = horizontal ? "x" : "y", k = horizontal ? sx : sy;
        const delta = (target[axis]-rect[axis])*k, step = Math.floor(size/2);
        const next = Math.abs(delta)>step+0.5 ? {...rect,[axis]:rect[axis]+Math.sign(delta)*step/k} : target;
        await bridge.aperture({...next,...shiftPoint(next,area,true)});
        rect = next;
        masked ||= masks.some(u => intersect(u.box,rect));
        if (signal.aborted) break;
        nextFrame = performance.now()+40;
        snapshot();
      }
      const now = performance.now(), start = Math.max(nextFrame,now);
      const strip = await nextStrip(bridge,signal,start-now);
      if (!strip || signal.aborted) break;
      if (strip.area.w !== w || strip.area.h !== h || strip.pixels.length !== w*h*4) throw Error("frame");
      const axis = horizontal;
      const rows = signatures(strip.pixels,w,h,true,axis);
      const delta = scrollDelta(last,rows);
      if (delta) movingUntil = start+250;
      if (!delta) {
        const changed = delta === undefined;
        if (changed !== missed) { missed = changed; snapshot(); }
        await advance();
        nextFrame = start + (start < movingUntil || (controls.auto && idle === 1) ? 50 : 125);
        continue;
      }
      nextFrame = start+50;
      const next = await decodePixels(strip.pixels,w,h);
      if (signal.aborted || axis !== horizontal) { next.close(); continue; }
      const trim = controls.autoCrop && delta*growth < 0 ? (growth < 0 ? "start" : "end") : undefined;
      if (!merge(next,delta,trim)) { next.close(); return "scrollLimit"; }
      current.close();
      current = next;
      last = rows;
      idle = 0;
      missed = false;
      if (!controls.auto) controls.reverse = delta < 0;
      snapshot();
      await advance();
    }
  }
  /** 导出只读取当前保留区，取消保存时拼图和取帧基准仍在。 */
  async function capture(): Promise<Capture> {
    const [,,width,height] = region(0,length);
    // 直接截取拼图保留区，避免借用采样画布把整张长图读回内存再上传。
    const bitmap = await createImageBitmap(canvas,...region(offset,length));
    const k = Math.min(area.w/width,area.h/height,1);
    const full = { x: 0, y: 0, w: width*k, h: height*k };
    // 长图改变了遮挡坐标，原选区存在遮挡时整图保护。
    const units = masked ? [{ id: "detected:long", group: "detected" as const, box: full }] : [];
    return { ...c, rect: full, shot: { bitmap, full, regions: [full], units, long: true,
      scrollSource:{capture:c,up:growth<0,horizontal} }, privacy: { groups: { ...c.privacy.groups, detected: true }, overrides: {} } };
  }
  let opened = false;
  try {
    conflicts = await bridge.aperture(box);
    opened = true;
    for (;;) {
      const issue = await collect().catch(error => {
        if (length === size) throw error;
        return "scrollInterrupted" as const;
      });
      if (signal.reason === "cancel" || signal.reason === "back") return;
      if (signal.reason !== "save") return { issue, capture:await capture() };
      // 暂停后不再发滚轮，也不追赶之前拖动控制器的目标位置。
      controls.auto = false;
      target = rect;
      const resume = await save(capture);
      if (!resume) return;
      signal = resume;
    }
  } finally {
    controls.command = undefined;
    controls.move = undefined;
    current.close();
    canvas.width = frame.width = 1;
    if (opened) await bridge.aperture();
  }
}
