import { decodePixels, type Capture } from "./image";
import { intersect, isMasked, type Rect } from "./privacy";
import { shiftPoint, type Monitor } from "./screen-layout";

/** 对每行抽样，忽略两侧边框、滚动条和鼠标划过的小块变化。 */
function signatures(image: ImageData) {
  const { width, height, data } = image;
  const rows = new Uint32Array(height);
  for (let y = 0; y < height; y++) {
    for (let x = 6; x < width-12; x += Math.max(1, Math.floor(width/160))) {
      const i = 4*(y*width+x);
      rows[y] = Math.imul(rows[y], 31) + data[i]*65536 + data[i+1]*256 + data[i+2];
    }
  }
  return rows;
}

/** 只接受有足够非空内容佐证的向下重叠，停住和重复帧都不追加。 */
export function scrollOffset(before: Uint32Array, after: Uint32Array) {
  const height = before.length;
  if (height !== after.length) return 0;
  let best = 0, score = 0;
  for (let shift = 0; shift < height*.85; shift++) {
    let matches = 0, detail = 0;
    const overlap = height - shift;
    for (let i = 1; i < overlap; i++) {
      if (before[i+shift] === after[i]) {
        matches++;
        if (after[i] !== after[i-1]) detail++;
      }
    }
    if (matches > overlap*.88 && detail >= 6 && detail > score) {
      best = shift;
      score = detail;
    }
  }
  return best;
}

/** 滚轮由真实应用接收。仅在用户进入长截图时轮询选区，完成或取消即封闭窗口。 */
export async function desktopScroll(c: Capture, area: Monitor, progress: (h: number, preview: string) => void,
  decision: Promise<boolean>, direction: () => "up" | "down"): Promise<Capture | undefined> {
  const bridge = window.desktopCapture!;
  const crop = { x: Math.round(c.rect.x), y: Math.round(c.rect.y), w: Math.floor(c.rect.w), h: Math.floor(c.rect.h) };
  if (!bridge.scroll || !intersect(crop, area)) throw Error("crop");
  const parts: ImageBitmap[] = [];
  let last: Uint32Array | undefined;
  let height = 0;
  const preview = document.createElement("canvas");
  preview.width = 112;
  preview.height = 180;
  const frame = new OffscreenCanvas(1,1);
  const ctx = frame.getContext("2d", { willReadFrequently: true })!;
  let finish: boolean | undefined;
  decision.then(accept => { finish = accept; });
  const point = shiftPoint(crop,area,true);
  await bridge.aperture({ ...crop,x:Math.round(point.x),y:Math.round(point.y) });
  try {
    while (finish === undefined) {
      await new Promise(resolve => setTimeout(resolve, 155));
      if (finish === false) break;
      const { pixels, area: { w, h } } = await bridge.strip();
      if (!last) { frame.width = w; frame.height = h; }
      const bitmap = await decodePixels(pixels, w, h);
      ctx.drawImage(bitmap,0,0);
      bitmap.close();
      const rows = signatures(ctx.getImageData(0,0,w,h));
      const up = direction() === "up";
      const delta = last ? (up ? scrollOffset(rows,last) : scrollOffset(last, rows)) : h;
      if (!delta) continue;
      if (height+delta > 16000 || (height+delta)*w > 32000000 || parts.length >= 120) throw Error("size");
      const strip = await createImageBitmap(frame, 0, up ? 0 : h-delta, w, delta);
      if (up) parts.unshift(strip); else parts.push(strip);
      last = rows;
      height += delta;
      const thumb = preview.getContext("2d")!;
      thumb.clearRect(0,0,112,180);
      const factor = Math.min(112/w,180/height);
      let y = 0;
      for (const part of parts) {
        thumb.drawImage(part,0,y,w*factor,part.height*factor);
        y += part.height*factor;
      }
      thumb.strokeStyle = "#0a84ff";
      thumb.lineWidth = 2;
      thumb.strokeRect(1, (up ? 0 : height-h)*factor+1, Math.max(1,w*factor-2), Math.max(1,h*factor-2));
      progress(height,preview.toDataURL());
    }
    if (!finish) return;
    if (!parts.length) throw Error("overlap");
    frame.height = height;
    let y = 0;
    for (const part of parts) { ctx.drawImage(part,0,y); y += part.height; }
    const k = Math.min(area.w/frame.width,area.h/height,1);
    const full = { x: 0, y: 0, w: frame.width*k, h: height*k };
    // 长图已改变行位置，原选区存在遮挡时整图保护，防止旧坐标错位。
    const masked = c.shot.units.some(u => isMasked(u,c.privacy) && intersect(u.box,crop));
    const units = masked ? [{ id: "detected:long", group: "detected" as const, box: full }] : [];
    return { ...c, rect: full, shot: { bitmap: frame.transferToImageBitmap(), full, regions: [full], units, long: true, scrollSource:{capture:c,up:direction() === "up"} },
      privacy: { groups: { ...c.privacy.groups, detected: true }, overrides: {} } };
  } finally {
    parts.forEach(part => part.close());
    frame.width = frame.height = 1;
    await bridge.aperture();
  }
}
