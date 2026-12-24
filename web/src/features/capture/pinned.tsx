import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_CAPTURE } from "../../../../electron/captureSettings";
import { PIN_MARGIN, pinAnchor } from "../../../../electron/captureGeometry";
import { Editor } from "./editor";
import { clamp, directions, pinScale } from "./geometry";
import { Translation } from "./translation";
import { decode, encode, nextPaint, protectedLayers, type Capture } from "./image";
import { defaultPrivacy } from "./privacy";
import type { Box, PinItem } from "../../../../electron/desktop";
import { neutral, processImage, readQr, tableText, formulaText } from "./pin-image";

const shortcuts: Record<string,string> = {selectText:"E",edit:"Space",annotations:"H",shadow:"Y",top:"T",others:"V",thumbnail:"R",pinLock:"L",
  pinTitle:"F2",close:"Escape",destroy:"Shift+Escape",copy:"Ctrl+C",save:"Ctrl+S",newGroup:"G",copyAll:"Shift+C",doc:"Shift+E",table:"Shift+O",
  formula:"Shift+F",qr:"Shift+D",translate:"Ctrl+Q",cw:"1",ccw:"2",flip:"3",vertical:"4",gray:"5",invert:"6",resetImage:"0"};

declare global {
  interface Window {
    capturePin?: {
      (name: "init"): Promise<{ png: Uint8Array; initial: number; original?: Uint8Array; group:number; title:string; size?:Pick<Box,"w"|"h"> }>;
      (name: "ready"): Promise<void>;
      (name: "zoom", value: number): Promise<Box | undefined>;
      (name: "wheel", value: {scale:number;edge:string}): Promise<Box | undefined>;
      (name: "menu", items: PinItem[]): Promise<string>;
      (name: "groups"): Promise<number[]>;
      (name: "panel", show:boolean): Promise<[number,number]>;
      (name: "commit", size: {width:number; height:number; png:Uint8Array; original?:Uint8Array}): Promise<void>;
      (name: "title", value:string): Promise<void>;
      (name: "others", value:"group"): Promise<void>;
      (name: "words", bytes: Uint8Array): Promise<import("../../../../electron/feedback/ocr").PinWord[][]>;
      (name: "lock" | "destroy" | "rotate" | "opacity" | "shadow" | "others" | "through" | "group" | "move" | "top" | "close", value?: number | boolean | { x: number; y: number }): Promise<void>;
    };
  }
}

/** 每张贴图有独立的拖动、缩放、识别和编辑状态。 */
export function Pinned() {
  const pin = window.capturePin!;
  const { t } = useTranslation("capture");
  const [blob, setBlob] = useState<Blob>();
  const [url, setUrl] = useState("");
  const [locked,setLocked] = useState(false);
  const [title,setTitle] = useState("");
  const [naming,setNaming] = useState(false);
  const [adjust,setAdjust] = useState(neutral);
  const base = useRef<Blob>();
  const manipulating = useRef(false);
  const recognizing = useRef(false);
  const [busy,setBusy] = useState(false);
  const [top, setTop] = useState(true);
  const [text, setText] = useState("");
  const [translating,setTranslating] = useState(false);
  const [editing, setEditing] = useState<Capture>();
  const [selection, setSelection] = useState<{ lines: import("../../../../electron/feedback/ocr").PinWord[][]; w:number; h:number }>();
  const original = useRef<Blob>();
  const [hide,setHide] = useState(false);
  const [shadow,setShadow] = useState(true);
  const [others,setOthers] = useState(false);
  const [group,setGroup] = useState(1);
  const [hint,setHint] = useState("");
  const [thumbnail,setThumbnail] = useState(false);
  const opacity = useRef(1);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  /** 比例提示不会截获滚轮和鼠标。 */
  function flash(value: string, duration=850) {
    clearTimeout(timer.current);
    setHint(value);
    timer.current = setTimeout(() => setHint(""),duration);
  }
  const zoom = useRef(1);
  const [native,setNative]=useState(false);
  const [ratio,setRatio]=useState(devicePixelRatio);
  const [preview,setPreview] = useState<Box>();
  const resizing = useRef<{edge:string; x:number; y:number; width:number; height:number; scale:number}>();
  const frameId = useRef<number>();
  const revision = useRef(0);
  /** 先限制图片尺寸，再扩展透明窗口，避免旧画面被瞬间拉满。每帧只提交最后一个比例。 */
  function scheduleZoom(e:React.MouseEvent<HTMLDivElement>, scale:number, handle="") {
    // 小图仍可还原到原尺寸，常规贴图给短边留足再次抓取的空间。
    const img=e.currentTarget.querySelector("img");
    const short=img && Math.min(img.naturalWidth,img.naturalHeight);
    zoom.current=clamp(scale,short ? clamp(32/short,.05,1) : .05,5);
    setThumbnail(false);
    if (!preview) {
      const b=e.currentTarget.getBoundingClientRect();
      const anchor=pinAnchor(handle);
      setPreview({...anchor,w:b.width*devicePixelRatio,h:b.height*devicePixelRatio});
    }
    if (frameId.current !== undefined) cancelAnimationFrame(frameId.current);
    frameId.current=requestAnimationFrame(async () => {
      frameId.current=undefined;
      const id=++revision.current;
      const box=await pin("wheel",{scale:zoom.current,edge:handle});
      if (id===revision.current) setPreview(box);
    });
  }
  /** 使用屏幕坐标，避免窗口左上角移动时重复计入位移。 */
  function resizePin(e:React.PointerEvent<HTMLDivElement>) {
    const d=resizing.current;
    if (!d) return;
    scheduleZoom(e,d.scale*pinScale(d.edge,d.width,d.height,e.screenX-d.x,e.screenY-d.y),d.edge);
  }
  const firstFrame = useRef(true);
  useEffect(() => {
    void pin("init").then(({ png, initial,original:clean,group,title,size }) => {
      setNative(!!size);
      // 分数缩放下视口可能向上取整，多出的一像素不能用来拉伸原图。
      if (size) setPreview({x:0,y:0,...size});
      setGroup(group);
      setTitle(title);
      zoom.current = initial;
      base.current = new Blob([new Uint8Array(png)], { type:"image/png" });
      original.current = clean ? new Blob([new Uint8Array(clean)],{type:"image/png"}) : base.current;
      setBlob(base.current);
    });
    /** 贴图跨屏时按新屏幕的缩放比例保持物理尺寸。 */
    const resize = () => setRatio(devicePixelRatio);
    window.addEventListener("resize",resize);
    return () => window.removeEventListener("resize",resize);
  }, []);
  useEffect(() => {
    if (!blob) return;
    const src = URL.createObjectURL(blob);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [blob]);
  useEffect(() => () => editing?.shot.bitmap.close(), [editing]);
  const showPanel = !!text || naming || translating;
  useEffect(() => {
    if (!showPanel) return;
    // 标题和识别结果在小贴图上也需要足够的输入区域。
    void pin("panel",true);
    return () => { void pin("panel",false); };
  },[showPanel]);
  /** 小贴图编辑完毕后恢复原窗口，避免工具栏挤在图里。 */
  function endEdit() {
    void pin("panel",false);
    setEditing(undefined);
  }
  /** 确认编辑只替换当前贴图。 */
  async function replace(next: Blob, state: Capture, translated=false) {
    // 二次编辑也需把新增的隐私遮挡合成到无标注副本，避免 H 或复制原图露出底图。
    const bitmap = translated ? undefined : await decode(await processImage(original.current!,adjust));
    try {
      const shapes = protectedLayers(state.shapes);
      const safe = bitmap ? await encode({ ...state,shot:{ ...state.shot,bitmap },shapes }) : next;
      const header = new DataView(await next.slice(0,24).arrayBuffer());
      await pin("commit",{ width:header.getUint32(16),height:header.getUint32(20),png:new Uint8Array(await next.arrayBuffer()),
        original:safe === next ? undefined : new Uint8Array(await safe.arrayBuffer()) });
      original.current = safe;
    } finally { bitmap?.close(); }
    base.current = next;
    setPreview(undefined);
    setAdjust(neutral);
    setHide(false);
    setSelection(undefined);
    setBlob(next);
    endEdit();
  }
  /** 浮动菜单使用系统窗口，显示位置由系统按屏幕工作区调整。 */
  async function menu() {
    const groups = await pin("groups");
    const labels: Record<string,string> = {shadow:"pinShadow",copy:"pinCopy",save:"pinSave",others:others ? "restorePins" : "others"};
    const checked: Record<string,boolean> = {top,shadow,annotations:hide,others,thumbnail,selectText:!!selection,pinLock:locked,
      gray:adjust.gray,invert:adjust.invert,flip:adjust.flip,vertical:adjust.vertical};
    /** 菜单与键盘共用动作表。 */
    function item(action:string): PinItem {
      return {action,label:t(labels[action] ?? action),key:shortcuts[action],checked:checked[action]};
    }
    /** 当前值用勾选标示。 */
    function levels(name:string,values:number[],current:number): PinItem {
      return { label:t(name),items:values.map(n => ({label:n+"%",action:name+":"+n,checked:Math.round(current)===n})) };
    }
    const divider = {label:""};
    const action = await pin("menu",[
      item("selectText"),{label:t("recognition"),items:["copyAll","doc","table","formula","qr"].map(item)},item("translate"),divider,
      {label:t("process"),items:[...["cw","ccw","flip","vertical","gray","invert"].map(item),
        levels("opacity",[100,90,80,70,60,50,40,30,20,15],opacity.current*100),
        levels("brightness",[200,150,125,110,100,90,75,50,25],adjust.brightness),item("resetImage")]},
      ...["copy","copyOriginal","save","saveOriginal"].map(item),divider,
      ...["edit","annotations","through","shadow","top","others"].map(item),...(groups.length>1 && !others ? [item("sameGroup")] : []),divider,
      {label:t("group"),items:[...groups.map(n=>({label:t("pinGroup")+" "+n,action:"group:"+n,checked:n===group})),divider,item("newGroup")]},
      ...["thumbnail","pinTitle","pinLock","close","destroy"].map(item)]);
    if (action) await run(action);
  }
  /** 调整透明度只影响窗口，不改变导出的图片。 */
  function setOpacity(value: number) {
    opacity.current=Math.max(.15,Math.min(1,value));
    void pin("opacity",opacity.current);
    flash(t("opacity")+" "+Math.round(opacity.current*100)+"%");
  }
  /** 贴图右键和快捷键复用同一组动作。 */
  async function run(action: string) {
    if (!blob || !original.current || recognizing.current) return;
    if (frameId.current !== undefined) cancelAnimationFrame(frameId.current);
    revision.current++;
    const source = action === "copyOriginal" || action === "saveOriginal" ? original.current : blob;
    // 快速识别无需展开面板，慢任务只显示提示，避免窗口先放大再缩回。
    const reading = ["copyAll","doc","table","formula","qr"].includes(action) || (action === "selectText" && !selection);
    recognizing.current = reading;
    const progress = reading && action !== "copyAll" ? setTimeout(() => setBusy(true),250) : undefined;
    try {
      const [op,arg]=action.split(":");
      if (op === "group" || op === "newGroup") {
        const groups = await pin("groups");
        const n = arg ? Number(arg) : Array.from({length:101},(_,i)=>i+1).find(i=>!groups.includes(i));
        if (!n) return flash(t("failed"));
        await pin("group",n);
        setGroup(n);
        return flash(t("pinGroup")+" "+n);
      }
      if (op === "opacity") return setOpacity(Number(arg)/100);
      if (["flip","gray","cw","ccw","vertical","invert","brightness","resetImage","annotations"].includes(op)) {
        if (manipulating.current || locked) return;
        manipulating.current = true;
        try {
          const next = { ...adjust };
          if (op === "resetImage") { Object.assign(next,neutral); setOpacity(1); }
          else if (op === "cw" || op === "ccw") next.rotation = (adjust.rotation+(op === "cw" ? 1 : 3))%4;
          else if (op === "brightness") next.brightness = Number(arg);
          else if (op === "flip" || op === "gray" || op === "vertical" || op === "invert") next[op]=!next[op];
          const hidden = op === "annotations" ? !hide : hide;
          const image = await processImage(hidden ? original.current : base.current!,next);
          if (adjust.rotation%2 !== next.rotation%2) {
            await pin("rotate",!!(next.rotation%2));
            setPreview(await pin("zoom",thumbnail ? .2 : zoom.current));
          }
          setAdjust(next); setSelection(undefined); setHide(hidden); setBlob(image);
        } finally { manipulating.current=false; }
        return;
      }
      switch (action) {
        case "destroy": return await pin("destroy");
        case "pinLock": await pin("lock",!locked); setLocked(!locked); return;
        case "pinTitle": setNaming(true); return;
        case "close": return await pin("close");
        case "top": await pin("top", !top); setTop(!top); return;
        case "copyOriginal":
        case "copy": return await window.host.capture.copy(new Uint8Array(await source.arrayBuffer()));
        case "saveOriginal":
        case "save": return await window.host.capture.save(new Uint8Array(await source.arrayBuffer()));
        case "shadow": await pin("shadow",!shadow); setShadow(!shadow); return;
        case "through": await pin("through"); flash(t("throughHint"),3500); return;
        case "sameGroup": await pin("others","group"); setOthers(true); return;
        case "others": await pin("others",!others); setOthers(!others); return;
        case "thumbnail": if (locked) return; setPreview(await pin("zoom",thumbnail ? zoom.current : .2)); setThumbnail(!thumbnail); return;
        case "qr": setText(await readQr(source) || t("emptyText")); return;
        case "table": setText(tableText(await pin("words",new Uint8Array(await source.arrayBuffer()))) || t("emptyText")); return;
        case "formula": setText(formulaText(await pin("words",new Uint8Array(await source.arrayBuffer()))) || t("emptyText")); return;
        case "translate": setSelection(undefined);setTranslating(true);return;
        case "copyAll":
        case "doc": {
          const result = await window.host.capture.ocr(new Uint8Array(await source.arrayBuffer()));
          if (!result) return flash(t("emptyText"));
          if (action === "copyAll") return await navigator.clipboard.writeText(result);
          setText(result);
          return;
        }
        case "selectText": {
          if (selection) { setSelection(undefined); return; }
          const bytes = new Uint8Array(await source.arrayBuffer());
          const lines = await window.host.capture.selectWords(bytes);
          if (!lines.length) { setText(t("emptyText")); return; }
          const header = new DataView(bytes.buffer);
          setSelection({ lines,w:header.getUint32(16),h:header.getUint32(20) });
          setText("");
          return;
        }
        case "edit": {
          if (locked || editing || manipulating.current) return;
          const bitmap = await decode(source);
          const [width,height] = await pin("panel",true);
          const scale = Math.min(width/bitmap.width,(height-100)/bitmap.height);
          const full = { x: 0, y: 0, w: bitmap.width*scale, h: bitmap.height*scale };
          setEditing({ shot: { bitmap, full, units: [], regions: [full], external: true }, rect: full, shapes: [],
            rounded: false, shadow: false, native: true, privacy: defaultPrivacy("input",DEFAULT_CAPTURE) });
        }
      }
    } catch { flash(t(reading ? "ocrError" : "failed")); }
    finally {
      if (reading) {
        recognizing.current = false;
        clearTimeout(progress);
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    /** 输入文字或标注期间由子控件处理按键。 */
    function key(e: KeyboardEvent) {
      if (editing || translating || naming || e.isComposing || e.altKey || e.metaKey) return;
      if (text) { if (e.key === "Escape") setText(""); return; }
      if (selection && e.ctrlKey && e.key === "c" && !window.getSelection()?.isCollapsed) return;
      const key = e.key === " " ? "Space" : e.key === "Escape" ? "Escape" : e.key.toUpperCase();
      const combo = (e.ctrlKey ? "Ctrl+" : "")+(e.shiftKey ? "Shift+" : "")+key;
      const action = Object.keys(shortcuts).find(id => shortcuts[id]===combo);
      if (action) { e.preventDefault(); void run(action); }
    }
    window.addEventListener("keydown",key);
    return () => window.removeEventListener("keydown",key);
  });
  if (editing) return <Editor initial={editing} feedback onCancel={endEdit} onPin={replace}
    onConfirm={async (value,image) => replace(image ?? await encode(value),value,!!image)}/>;
  // 以剩余空间的比例定位，窗口收齐时偏移自动归零，避免多缩放一次。
  const frame = preview && !showPanel ? {width:preview.w/ratio,height:preview.h/ratio,
    left:preview.x*100+"%",top:preview.y*100+"%",transform:"translate("+(-preview.x*100)+"%,"+(-preview.y*100)+"%)"} : undefined;
  const margin=showPanel ? 0 : PIN_MARGIN/(native ? ratio : 1);
  const grip=Math.min(7,margin);
  return <div className="fixed pointer-events-none" style={{inset:margin}}>
  <div className="absolute pointer-events-auto max-h-full max-w-full select-none text-white" style={frame ?? {inset:0}}
    onPointerMove={resizePin} onLostPointerCapture={() => { resizing.current=undefined; }}
    onPointerUp={e => { resizePin(e); resizing.current=undefined; }} onContextMenu={e => {
    e.preventDefault();
    if (!showPanel && !recognizing.current) void menu().catch(() => flash(t("failed")));
  }} onWheel={e => {
        if (locked || showPanel || resizing.current || !e.deltaY) return;
        const step = e.deltaY < 0 ? 1 : -1;
        if (e.ctrlKey) {
          setOpacity(opacity.current+step*.05);
          return;
        }
        const current=thumbnail ? .2 : zoom.current;
        scheduleZoom(e,e.altKey ? current+step*.01 : (Math.round(current*10)+step)/10);
        flash(t("zoom")+" "+Math.round(zoom.current*100)+"%");
      }}>
    {url && <img data-pin src={url} draggable={false} className="h-full w-full cursor-move object-contain"
      onError={() => firstFrame.current && void pin("close")}
      onLoad={() => {
        if (!firstFrame.current) return;
        firstFrame.current = false;
        void nextPaint().then(() => pin("ready"));
      }}
      onDoubleClick={() => !locked && run("close")} onPointerDown={e => {
        if (e.button !== 0 || locked) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        void pin("move",{ x:e.clientX,y:e.clientY });
      }} onPointerUp={() => void pin("move")} onLostPointerCapture={() => void pin("move")} />}
    {selection && <svg className="absolute inset-0 h-full w-full cursor-text select-text" viewBox={"0 0 "+selection.w+" "+selection.h}>
      {selection.lines.map((line,i) => <text key={i} fill="transparent" className="select-text selection:bg-blue-400/50">
        {line.map(({text,x,y,w,h},j) => <tspan key={j} x={x} y={y+h*.88} fontSize={h} textLength={w} lengthAdjust="spacingAndGlyphs">{text}</tspan>)}
      </text>)}
    </svg>}
    {url && shadow && <div className="pointer-events-none absolute inset-0 shadow-[0_0_12px_#0007]"/>}
    {(busy || hint) && <span role="status" className="pointer-events-none absolute left-0 top-0 whitespace-nowrap border border-white bg-black/70 px-2 py-1 text-sm leading-4">{busy ? t("busy") : hint}</span>}
    <button title={t("close")} className="absolute right-1 top-1 h-6 w-6 rounded bg-black/60 opacity-0 hover:opacity-100 focus-visible:opacity-100" onClick={() => run("close")}>×</button>
    {url && !locked && !showPanel && directions.map(handle => <div key={handle} className="absolute" onPointerDown={e => {
      if (e.button!==0) return;
      const {width,height}=e.currentTarget.parentElement!.getBoundingClientRect();
      e.currentTarget.setPointerCapture(e.pointerId);
      setHint("");
      resizing.current={edge:handle,x:e.screenX,y:e.screenY,width,height,scale:thumbnail ? .2 : zoom.current};
    }} style={{cursor:handle+"-resize",background:"rgba(0,0,0,.005)",zIndex:handle.length,
      left:handle.includes("e") ? undefined : -grip,right:handle.includes("w") ? undefined : -grip,
      top:handle.includes("s") ? undefined : -grip,bottom:handle.includes("n") ? undefined : -grip,
      width:/[we]/.test(handle) ? grip : undefined,height:/[ns]/.test(handle) ? grip : undefined}}/>)}
    {naming ? <input autoFocus aria-label={t("pinTitle")} defaultValue={title} placeholder={t("pinTitle")} maxLength={120}
      className="absolute left-1 top-1 w-[calc(100%-36px)] rounded bg-black/80 px-1 text-sm" onBlur={e => {
        const value=e.target.value.trim(); setTitle(value); void pin("title",value); setNaming(false);
      }} onKeyDown={e => { e.stopPropagation(); if (e.nativeEvent.isComposing) return; if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") { e.currentTarget.value=title; e.currentTarget.blur(); } }}/>
      : title && !busy && !hint && <span className="pointer-events-none absolute left-1 top-1 max-w-[85%] truncate rounded bg-black/60 px-1 text-sm">{title}</span>}
    {blob && translating && <Translation source={blob} close={()=>setTranslating(false)}/>}
    {text && <div className="absolute inset-0 flex flex-col bg-[#1b1c20] p-2 text-sm"><textarea autoFocus onChange={e => setText(e.target.value)} className="min-h-0 flex-1 select-text bg-transparent" value={text}/>
      <div className="flex justify-around"><button onClick={() => navigator.clipboard.writeText(text)}>{t("copyText")}</button>
      <button onClick={() => setText("")}>{t("done")}</button></div></div>}
  </div></div>;
}
