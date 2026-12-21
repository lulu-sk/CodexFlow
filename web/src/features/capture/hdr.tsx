import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { hdrOptions, type HdrSettings } from "../../../../electron/captureSettings";
import { dimensions, drawLayers, protectedLayers, type Capture } from "./image";
import { intersect, isMasked } from "./privacy";
import { shiftPoint } from "./screen-layout";
import { pixelBox } from "../../../../electron/captureGeometry";

type Format = HdrSettings["hdrFormat"] | "png";
/** HDR 仅允许当前单屏的原始像素。遮挡、外图、翻译和透明效果必须走现有安全成图路径。 */
export function hdrSelection(c: Capture, live: boolean, translated: boolean) {
  const {shot,rect}=c;
  if (!live || !shot.desktop || shot.long || shot.external || !shot.hdr) return;
  const screens=shot.monitors?.filter(m=>{
    const overlap=intersect(m,rect);
    return overlap && overlap.w>1e-6 && overlap.h>1e-6;
  }) ?? [];
  if (!screens.some(m=>m.hdr || m.hdrFailed)) return;
  const {sx,sy,w,h}=dimensions(c);
  const m=screens[0];
  // 高动态范围原图保存在系统桌面坐标中，拼接屏需先还原位置。
  const box=pixelBox({...rect,...shiftPoint(rect,m,true)},sx,sy);
  const outside=rect.x<m.x-1e-6 || rect.y<m.y-1e-6 || rect.x+rect.w>m.x+m.w+1e-6 || rect.y+rect.h>m.y+m.h+1e-6;
  const blocked=screens.length!==1 || outside || !m.hdr || translated || c.shadow || c.rounded ||
    w!==box.w || h!==box.h || !!protectedLayers(c.shapes).length ||
    shot.units.some(u=>isMasked(u,c.privacy) && intersect({x:rect.x-2,y:rect.y-2,w:rect.w+4,h:rect.h+4},u.box));
  return { box, blocked, failed:screens.some(m=>m.hdrFailed), ...shot.hdr };
}

/** 标注单独绘制为透明层，只有点击保存时才读回，未标注时不分配。 */
function layers(c: Capture, base: HTMLCanvasElement) {
  if (!c.shapes.length && !c.watermark?.text.trim()) return;
  const {w,h,sx,sy,crop}=dimensions(c);
  const canvas=new OffscreenCanvas(w,h);
  const ctx=canvas.getContext("2d")!;
  ctx.scale(w/crop.w,h/crop.h);
  ctx.translate(-crop.x,-crop.y);
  drawLayers(ctx,c,base,sx,sy);
  return new Uint8Array(ctx.getImageData(0,0,w,h).data.buffer);
}

/** 拖动停止后才查选区亮度。快捷保存若早于判断结果，则等待同一选区的确认。 */
export function useHdr(c: Capture, live: boolean, translated: boolean, base: HTMLCanvasElement) {
  const {t}=useTranslation("capture");
  const selection=hdrSelection(c,live,translated);
  const [choice,choose]=useState<Format | "auto">("auto");
  const [result,set]=useState<{key:string; hdr:boolean}>();
  const key=selection && !selection.blocked ? JSON.stringify(selection.box) : "";
  const detect=selection?.hdrMode==="auto" && choice==="auto";
  useEffect(()=>{
    if (!key || !detect) return;
    let valid=true;
    const timer=setTimeout(()=>{
      void window.desktopCapture!.hdr({box:JSON.parse(key)}).then(hdr=>{if(valid)set({key,hdr});}).catch(()=>{if(valid)set(undefined);});
    },90);
    return ()=>{ valid=false; clearTimeout(timer); };
  },[key,detect]);
  if (!selection) return {};
  const {box,blocked,hdrFormat,hdrMode,failed}=selection;
  const small=Math.min(box.w,box.h)<8;
  const format=choice==="auto" ? hdrFormat : choice;
  const limited=blocked || (small && format==="jpg");
  const detected=result?.key===key ? result.hdr : undefined;
  const useOriginal=choice==="auto" ? hdrMode==="always" || (detect && detected) : choice!=="png";
  const hint=t(failed?"hdr.fallback":blocked?"hdr.limited":"hdr.once");
  const control=blocked ? <span role="status" aria-label={hint} className="px-1 text-xs text-amber-200" title={hint}>SDR ⓘ</span> :
    <select data-hdr aria-label={hint} title={hint} value={choice} onChange={e=>choose(e.target.value as Format | "auto")}
      className="h-7 max-w-32 rounded-md bg-[#292a30] px-1 text-xs text-white">
      <option value="auto">{t("hdr.short")} · {hdrMode==="auto" && detected===undefined ? "…" : (hdrMode==="always" || hdrMode==="auto" && detected) && !(small && hdrFormat==="jpg") ? "HDR" : "SDR"}</option>
      <option value="png">SDR PNG</option>
      {hdrOptions.hdrFormat.map(id=><option key={id} disabled={small && id==="jpg"} value={id}>{t("hdr."+id)}</option>)}
    </select>;
  /** 返回 undefined 表示沿用 PNG，false 表示用户取消，异常保留编辑器。 */
  async function save() {
    if (limited || format==="png") return;
    const hdr=detect && detected===undefined ? await window.desktopCapture!.hdr({box}) : useOriginal;
    if (!hdr) return;
    return window.desktopCapture!.hdr({box,format,overlay:layers(c,base)});
  }
  return {control,save};
}
