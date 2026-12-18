import type { PinWord } from "../../../../electron/feedback/ocr";
import { decode } from "./image";

export const neutral = { rotation:0, flip:false, vertical:false, gray:false, invert:false, brightness:100 };
export type Adjustments = typeof neutral;

/** 每次从原始图层合成，反复旋转、翻转和调亮度不损失像素。 */
export async function processImage(source: Blob, settings: Adjustments) {
  const { rotation,flip,vertical,gray,invert,brightness } = settings;
  if (!rotation && !flip && !vertical && !gray && !invert && brightness===100) return source;
  const image = await decode(source);
  try {
    const {width:w,height:h} = image;
    const canvas = rotation%2 ? new OffscreenCanvas(h,w) : new OffscreenCanvas(w,h);
    const ctx = canvas.getContext("2d")!;
    ctx.translate(canvas.width/2,canvas.height/2);
    ctx.scale(flip ? -1 : 1,vertical ? -1 : 1);
    ctx.rotate(rotation*Math.PI/2);
    ctx.filter = "grayscale("+Number(gray)+") invert("+Number(invert)+") brightness("+brightness+"%)";
    ctx.drawImage(image,-w/2,-h/2);
    return await canvas.convertToBlob();
  } finally { image.close(); }
}

/** 二维码只在本地解析为可选文本，不自动打开链接。 */
export async function readQr(source: Blob) {
  const {default:jsQR} = await import("jsqr");
  const image = await decode(source);
  try {
    const scale = Math.min(1,2400/Math.max(image.width,image.height));
    const w = Math.max(1,Math.round(image.width*scale)), h = Math.max(1,Math.round(image.height*scale));
    const ctx = new OffscreenCanvas(w,h).getContext("2d")!;
    ctx.drawImage(image,0,0,w,h);
    return jsQR(ctx.getImageData(0,0,w,h).data,w,h)?.data ?? "";
  } finally { image.close(); }
}

/** 从本机识别框的相对高度恢复简单公式的上下标，保留分行。 */
export function formulaText(lines: PinWord[][]) {
  return lines.map(words => {
    let base: PinWord | undefined;
    return words.map(word => {
      const text = word.text.trim();
      if (base && word.h < base.h*.8 && /^[a-z0-9]+$/i.test(text)) {
        const mid = word.y+word.h/2;
        if (mid < base.y+base.h*.35) return "^{"+text+"}";
        if (mid > base.y+base.h*.75) return "_{"+text+"}";
      }
      base = word;
      return text;
    }).join("").replace(/ *([=+*/^−÷×]) */g,"$1");
  }).join("\n");
}

/** 按识别框间距拆列，输出可直接粘贴到表格的制表符文本。 */
export function tableText(lines: PinWord[][]) {
  const rows: PinWord[][] = [];
  for (const word of lines.flat().sort((a,b) => a.y+a.h/2-b.y-b.h/2)) {
    const row=rows.at(-1);
    if (row && Math.abs(row[0].y+row[0].h/2-word.y-word.h/2)<Math.max(row[0].h,word.h)*.6) row.push(word);
    else rows.push([word]);
  }
  return rows.map(row => row.sort((a,b) => a.x-b.x).map(({ x,h,text },i) => {
    const prev=row[i-1];
    if (!prev) return text;
    const gap=x-prev.x-prev.w;
    return (gap>h ? "\t" : gap>h*.2 ? " " : "")+text;
  }).join("")).join("\n");
}
