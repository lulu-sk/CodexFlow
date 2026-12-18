import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, Check, Copy, Download, ImageDown, LoaderCircle, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { isLanguage, languages, systemTarget, type Language, type Provider, type TranslationResult } from "../../../../electron/feedback/translationLanguages";
import type { Rect } from "./privacy";
import { comparisonImage, comparisonRects, paintTranslation, translationRows } from "./translation-image";

type View="sourceText"|"translatedText"|"compareText";
type Reading={rows:ReturnType<typeof translationRows>;text:string;translations:Map<string,TranslationResult>};
type Page=Reading & {bitmap:ImageBitmap;locales:string[]};
// 缓存随成图回收，不落盘，也不在退出翻译后保留大画布。
const readings=new WeakMap<Blob,Reading>();
type Picture=ImageBitmap|OffscreenCanvas;

/** 只在本机记住服务和目标语言，源语言每张图重新检测。 */
function preferences() {
  const to=localStorage.getItem("capture.target");
  const provider:Provider=localStorage.getItem("capture.provider")==="google"?"google":"microsoft";
  return {provider,to:isLanguage(to)?to:undefined};
}

/** 优先猜测与系统同语的常用方向，服务返回检测结果后再校正。 */
function initialTarget(page:Page,source:string) {
  const local=systemTarget(page.locales);
  if (source!=="auto") return systemTarget(page.locales,source);
  const {text}=page;
  const same=local==="ja" ? /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)
    : local==="ko" ? /\p{Script=Hangul}/u.test(text)
    : local==="en" ? !/[^\x00-\x7f]/.test(text) && /\b(the|and|your|please|settings|update|open|retry|cancel|save)\b/i.test(text)
    : local.startsWith("zh") && /\p{Script=Han}/u.test(text) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  return same ? systemTarget(page.locales,local) : local;
}

export type TranslationOutput={image:(width?:number)=>Promise<Blob|undefined>};
type Props={source:Blob;close:()=>void;selection?:{rect:Rect;area:Rect;bar:{top:number;right:number;up:boolean}};
  action?:(name:"pin"|"save"|"copy"|"confirm")=>void};

/** 缩放只影响预览，不会把悬停高亮和工具栏印到文件上。 */
function Preview({image}:{image:Picture}) {
  const ref=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    const canvas=ref.current!;
    const scale=Math.min(1,devicePixelRatio*Math.min(canvas.clientWidth/image.width,canvas.clientHeight/image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));
    canvas.height=Math.max(1,Math.round(image.height*scale));
    const ctx=canvas.getContext("2d")!;
    ctx.imageSmoothingQuality="high";
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
  },[image]);
  return <canvas ref={ref} className="block h-full w-full object-contain"/>;
}

/** 图片等比放进指定空间，原图与译图采用完全相同的坐标系。 */
function fit(image:Picture,space:Rect) {
  const scale=Math.min(space.w/image.width,space.h/image.height);
  const w=image.width*scale,h=image.height*scale;
  return {x:space.x+(space.w-w)/2,y:space.y+(space.h-h)/2,w,h};
}

const button="inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-md px-2 hover:bg-white/10 disabled:opacity-40";
const segment=button+" text-white/65 aria-pressed:bg-white/15 aria-pressed:text-white";
const picker="h-7 max-w-[140px] shrink-0 cursor-pointer truncate rounded-md bg-[#35363c] px-1 [field-sizing:content] hover:bg-[#484950]";

/** 截图与贴图共用翻译层，只在手动开启时读取已遮挡的成图。 */
export const Translation=React.forwardRef<TranslationOutput,Props>(function Translation({source,close,selection,action},ref) {
  const {t,i18n}=useTranslation("capture");
  const [page,setPage]=useState<Page>();
  const [{provider,to},setPreferences]=useState(preferences);
  const [origin,setOrigin]=useState("auto");
  const [view,setView]=useState<View>("translatedText");
  const [peek,setPeek]=useState(false);
  const [hover,setHover]=useState(-1);
  const [status,setStatus]=useState("busy");
  const [retry,setRetry]=useState(0);
  const [result,setResult]=useState<{image:OffscreenCanvas;lines:string[];detected?:Language;target:Language}>();
  const [layout,setLayout]=useState<"verticalPair"|"horizontalPair">();
  const [notice,setNotice]=useState("");
  const [size,setSize]=useState({x:0,y:0,w:innerWidth,h:innerHeight});
  const area=selection?.area ?? size;
  const bar=selection?.bar ?? {top:area.h-102,right:area.w/2,up:false};
  const shown=peek || !result ? "sourceText" : view;
  const dual=shown==="compareText";
  const names=React.useMemo(()=>new Intl.DisplayNames(i18n.language,{type:"language"}),[i18n.language]);
  const options=React.useMemo(()=>languages.map(lang=><option key={lang} value={lang}>{names.of(lang)}</option>),[names]);
  const target=names.of(result?.target ?? to ?? (page?initialTarget(page,origin):"en"));
  const from=origin!=="auto" ? names.of(origin) : result?.detected ? names.of(result.detected) : t("autoLanguage");
  /** 下拉框切换后回到译文，释放焦点以恢复预览快捷键。 */
  function choose(e:React.ChangeEvent<HTMLSelectElement>) {
    const {name,value}=e.target;
    if (name==="source") setOrigin(value);
    else {
      localStorage.setItem("capture."+name,value);
      setPreferences(preferences());
    }
    setView("translatedText");
    e.target.blur();
  }
  useEffect(()=>{
    if (selection) return;
    const resize=()=>setSize({x:0,y:0,w:innerWidth,h:innerHeight});
    resize();
    window.addEventListener("resize",resize);
    return ()=>window.removeEventListener("resize",resize);
  },[!!selection]);
  useEffect(()=>{
    if (!notice) return;
    const timer=setTimeout(()=>setNotice(""),1800);
    return ()=>clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    let active=true,bitmap:ImageBitmap|undefined;
    /** 与解码、查询语言并行执行，退出后不再发起识别。 */
    async function readSource() {
      let reading=readings.get(source);
      if (!reading) {
        const bytes=new Uint8Array(await source.arrayBuffer());
        if (!active) return;
        const rows=translationRows(await window.host.capture.selectWords(bytes));
        if (!active) return;
        const text=rows.map(row=>row.text).join("\n");
        if (!text || text.length>10000) {
          setStatus(text?"translationLimit":"emptyText");
          return;
        }
        reading={rows,text,translations:new Map()};
        readings.set(source,reading);
      }
      return reading;
    }
    void Promise.all([readSource(),createImageBitmap(source).then(image=>{
      if (!active) image.close();
      else bitmap=image;
      return image;
    }),window.host.capture.translationLocales().catch(()=>navigator.languages.slice())]).then(([reading,image,locales])=>{
      if (active && reading) setPage({...reading,bitmap:image,locales});
    }).catch(()=>{if(active)setStatus("ocrError");});
    return ()=>{active=false;bitmap?.close();};
  },[source]);
  useEffect(()=>{
    if (!page) return;
    let active=true;
    setStatus("busy");
    setResult(undefined);
    void (async()=>{
      /** 切换服务或手动指定源语言时，不混用其他方向的结果。 */
      const read=async (target:Language)=>{
        const key=[provider,origin,target].join(":");
        const translated=page.translations.get(key) ?? await window.host.capture.translate({text:page.text,to:target,from:origin,provider});
        page.translations.set(key,translated);
        return translated;
      };
      let target=to ?? initialTarget(page,origin);
      let response=await read(target);
      if (!active) return;
      if (!to && origin==="auto" && response.detected) {
        const preferred=systemTarget(page.locales,response.detected);
        if (preferred!==target) {
          target=preferred;
          response=await read(target);
        }
      }
      if (!active) return;
      const lines=response.text.split("\n");
      if (lines.length!==page.rows.length) throw Error("lines");
      const image=paintTranslation(page.bitmap,page.rows,lines,target);
      setResult({image,lines,target,detected:response.detected});
      setStatus("");
    })().catch(()=>{if(active)setStatus("translationError");});
    return ()=>{active=false;};
  },[page,to,origin,provider,retry]);
  /** 保存预览、复制和最终成图共用同一张拼图。 */
  const pair=React.useMemo(()=>page && result && layout ? comparisonImage(page.bitmap,result.image,layout==="verticalPair",
    [t("sourceText")+" · "+from,t("translatedText")+" · "+target]):undefined,[page,result,layout,from,target,t]);
  /** 普通工具栏按当前视图输出，贴图及对照图保留原生像素。 */
  async function image(width?:number) {
    if (!page || !result || shown==="sourceText") return;
    const picture=dual?comparisonImage(page.bitmap,result.image,false,[t("sourceText")+" · "+from,t("translatedText")+" · "+target]):result.image;
    if (!width || width>=page.bitmap.width) return picture.convertToBlob();
    const scale=width/page.bitmap.width;
    const small=new OffscreenCanvas(Math.max(1,Math.round(picture.width*scale)),Math.max(1,Math.round(picture.height*scale)));
    const ctx=small.getContext("2d")!;
    ctx.imageSmoothingQuality="high";
    ctx.drawImage(picture,0,0,small.width,small.height);
    return small.convertToBlob();
  }
  useImperativeHandle(ref,()=>({image}));
  /** 贴图窗口的图片操作不替换原始贴图，保存取消时保留预览。 */
  async function send(save:boolean,preview?:OffscreenCanvas) {
    try {
      const blob=preview ? await preview.convertToBlob() : await image() ?? source;
      const bytes=new Uint8Array(await blob.arrayBuffer());
      if (save) {
        if (await window.host.capture.save(bytes)) setLayout(undefined);
      } else { await window.host.capture.copy(bytes);setNotice("copied"); }
    } catch { setNotice("failed"); }
  }
  useEffect(()=>{
    /** 只在本次翻译中接管切换键，不注册全局快捷键。 */
    function key(e:KeyboardEvent) {
      if (e.isComposing || e.altKey || e.metaKey) return;
      if (e.key==="Escape") { if (layout) setLayout(undefined);else close(); }
      else if (layout) return;
      else if (e.key==="Tab" && !e.ctrlKey && !e.shiftKey && result) {
        if (!e.repeat) setView(v=>v==="translatedText"?"sourceText":"translatedText");
      } else if (e.target instanceof HTMLSelectElement) return;
      else if (e.key===" " && !e.ctrlKey) setPeek(true);
      else if (e.ctrlKey && ["c","s"].includes(e.key.toLowerCase())) {
        const save=e.key.toLowerCase()==="s";
        if (action) action(save?"save":"copy"); else void send(save);
      } else if (action && e.ctrlKey && e.key.toLowerCase()==="t") action("pin");
      else if (action && e.key==="Enter" && !(e.target instanceof HTMLButtonElement)) action("confirm");
      else return;
      e.preventDefault();e.stopImmediatePropagation();
    }
    const release=()=>setPeek(false);
    const up=(e:KeyboardEvent)=>{if(e.key===" ")release();};
    window.addEventListener("keydown",key,true);window.addEventListener("keyup",up);window.addEventListener("blur",release);
    return ()=>{window.removeEventListener("keydown",key,true);window.removeEventListener("keyup",up);window.removeEventListener("blur",release);};
  });
  const slots=dual?comparisonRects(area,bar,selection?.rect):[selection?.rect ?? {...area,x:12,y:12,w:area.w-24,h:area.h-82}];
  const detached=!selection || slots[0]!==selection.rect;
  const statusText=status && t(status);
  const top=selection ? bar.up?bar.top-52:bar.top+44 : area.h-55;
  return <>
    <div className="absolute inset-0 z-10 cursor-default" data-translation-view={shown}
      onContextMenu={e=>{e.preventDefault();close();}} onPointerDown={e=>{if(selection && e.target===e.currentTarget)close();}}>
      {detached && page && <div className="pointer-events-none absolute bg-[#101114]" style={{left:area.x,top:area.y,width:area.w,height:area.h}}/>}
      {page && slots.map((slot,i)=>{
        const translated=(dual?i===1:shown==="translatedText") && result;
        const box=detached?fit(page.bitmap,slot):slot;
        return <div key={i} data-translation-page={translated?"target":"source"} onMouseLeave={()=>setHover(-1)}
          className={"absolute "+(dual?"rounded-sm ring-1 ring-blue-400/75 shadow-xl":"")}
          style={{left:box.x,top:box.y,width:box.w,height:box.h}}>
          <Preview key={dual?"pair":"single"} image={translated?translated.image:page.bitmap}/>
          {dual && (detached || i===1) && <span className="pointer-events-none absolute right-1 rounded bg-blue-600/95 px-1.5 py-0.5 text-[10px] text-white"
            style={{top:box.y-area.y>25?-23:4}}>{t(i?"translatedText":"sourceText")}</span>}
          {page.rows.map((row,j)=>{
            const prev=page.rows[j-1],next=page.rows[j+1];
            const left=prev && prev.y+prev.h>row.y+row.h/2 && prev.x<row.x ? row.x : 0;
            const right=next && next.y<row.y+row.h/2 && next.x>row.x ? next.x : page.bitmap.width;
            return <div key={j} data-translation-row={j} title={translated?translated.lines[j]:row.text}
              onMouseEnter={()=>dual && setHover(j)} onMouseLeave={()=>setHover(-1)}
              className={"absolute "+(dual && hover===j?"bg-blue-400/25 ring-1 ring-inset ring-blue-300/50":"")}
              style={{top:row.y*100/page.bitmap.height+"%",height:row.h*100/page.bitmap.height+"%",left:left*100/page.bitmap.width+"%",
                width:(right-left)*100/page.bitmap.width+"%"}}/>;
          })}
        </div>;
      })}
    </div>
    <div data-translation className="absolute z-20 flex w-max cursor-default items-center gap-1.5 overflow-x-auto whitespace-nowrap rounded-apple border border-white/10 bg-[#1b1c20]/95 px-2 py-1.5 text-xs text-white shadow-apple-dark-lg backdrop-blur-apple"
      style={{top,maxWidth:selection?bar.right-area.x-4:area.w-12,...(selection?{left:bar.right,transform:"translateX(-100%)"}:{left:"50%",transform:"translateX(-50%)"})}}
      onMouseDown={e=>{if(!(e.target instanceof HTMLSelectElement))e.preventDefault();}}>
      {page && <><select name="provider" aria-label={t("translationProvider")} aria-description={t("translatePrivacy")} className={picker} value={provider} onChange={choose}>
          <option value="microsoft">{t("microsoft")}</option><option value="google">Google</option>
        </select>
        <select name="source" aria-label={t("sourceLanguage")} className={picker} value={origin} onChange={choose}>
          <option value="auto">{origin==="auto" && result?.detected ? t("detectedLanguage",{lang:from}):t("autoLanguage")}</option>{options}
        </select><ArrowRight size={13} className="shrink-0 text-white/50"/>
        <select name="target" aria-label={t("targetLanguage")} className={picker} value={to ?? "system"} onChange={choose}>
          <option value="system">{to?t("followSystem"):t("systemLanguage",{lang:target})}</option>{options}
        </select></>}
      {status ? <div role="status" className="flex items-center gap-2 px-1 text-white/80">
        {status==="busy" && <LoaderCircle className="animate-spin" size={15}/>}{statusText}
        {status==="translationError" && <button className={button+" text-blue-300"} onClick={()=>setRetry(n=>n+1)}>{t("retry")}</button>}
      </div> : result && page && <>
        <div className="flex items-center rounded-lg bg-black/30 p-0.5" title={t("translationKeys")}>
          {(["sourceText","translatedText","compareText"] as const).map(v=><button key={v} className={segment} aria-pressed={shown===v}
            onClick={()=>{setHover(-1);setView(v);}}>{t(v)}</button>)}
        </div>
        <span className="h-4 w-px shrink-0 bg-white/15"/>
        <button className={button} aria-label={t("copyTranslation")} title={t("copyTranslation")} onClick={()=>navigator.clipboard.writeText(result.lines.join("\n")).then(()=>setNotice("translationCopied"),()=>setNotice("failed"))}>
          {notice==="translationCopied"?<Check className="text-green-400" size={15}/>:<Copy size={15}/>}</button>
        <button className={button+" bg-white/[.07]"} onClick={()=>setLayout(page.bitmap.width>=page.bitmap.height?"verticalPair":"horizontalPair")}><ImageDown size={15}/>{t("savePair")}</button>
        {!selection && <><button className={button} title={t("pinCopy")} onClick={()=>send(false)}><Copy size={15}/>{t("pinCopy")}</button>
          <button className={button} title={t("pinSave")} onClick={()=>send(true)}><Download size={15}/></button></>}
      </>}
      {(!selection || status) && <button title={t("exitTranslation")} className={button} onClick={close}><X size={15}/></button>}
    </div>
    {pair && <div className="absolute inset-0 z-30 cursor-default bg-black/55" onMouseDown={e=>{if(e.target===e.currentTarget)setLayout(undefined);}}>
      <div role="dialog" aria-modal="true" aria-label={t("savePair")} className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-xl border border-white/15 bg-[#1c1d22] p-4 text-sm text-white shadow-2xl"
        style={{left:area.x+area.w/2,top:area.y+area.h/2,width:Math.min(area.w-24,780),height:Math.min(area.h-24,590)}}>
        <div className="flex items-center justify-between"><strong>{t("savePair")}</strong>
          <div className="flex rounded-lg bg-black/30 p-0.5 text-xs">{(["verticalPair","horizontalPair"] as const).map(v=>
            <button key={v} className={segment} aria-pressed={v===layout} onClick={()=>setLayout(v)}>{t(v)}</button>)}</div></div>
        <div className="min-h-0 flex-1 rounded-md bg-black/25 p-2"><Preview image={pair}/></div>
        <div className="flex flex-wrap items-center justify-end gap-2 text-xs"><span className="mr-auto text-white/55">{pair.width} × {pair.height} px</span>
          <button className={button} onClick={()=>setLayout(undefined)}>{t("cancel")}</button>
          <button className={button+" bg-white/10"} onClick={()=>send(false,pair)}><Copy size={14}/>{t("pinCopy")}</button>
          <button className={button+" bg-blue-600 hover:bg-blue-500"} onClick={()=>send(true,pair)}><Download size={14}/>{t("pinSave")}</button></div>
      </div>
    </div>}
    {notice && <div role="status" className="pointer-events-none absolute z-40 -translate-x-1/2 rounded-lg bg-black/90 px-3 py-1.5 text-xs text-white" style={{left:area.x+area.w/2,top:area.y+20}}>{t(notice)}</div>}
  </>;
});
