import { t as translate } from "i18next";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Check, Grid3x3, PenLine, ShieldCheck, Square, Type, Undo2, X, Eye, EyeOff, Video,
  ArrowUp, ArrowDown, ArrowLeft, ArrowRight, MoveVertical, MoveHorizontal, CircleArrowDown, Pause, Scissors,
  GripVertical, Download, Trash2, Copy, Lock, ScanText, ScrollText, Radius, Blend, Pin, Shield, Languages, MessageSquareText, ChevronDown, Droplet } from "lucide-react";
import { Translation, type TranslationOutput } from "./translation";
import { MASK_GROUPS as GROUPS, intersect, isMasked, toggleGroup, type Group, type Privacy, type Rect, type MaskUnit as Unit } from "./privacy";
import { captureBase, detectText, decode, dimensions, drawLayers, encode, manualCount, positions, type Capture, type Shape, type Tool, type Watermark } from "./image";
import { DEFAULT_CAPTURE, scrollShortcuts, type CaptureSettings, type ScrollShortcut } from "../../../../electron/captureSettings";
import { joinScreens, keepScreenEdge, screenAt, screenPieces, shiftPoint, snapJoinedEdge, type Monitor } from "./screen-layout";
import { clamp, directions, handlesOf, edge, inside, normRect, outsideEdge, resize, unitAt, containsRegion, hitsRegion, hoverStack, wheelRect } from "./geometry";
import { constrain, fitTextTip, handles, hits, labelCaret, labelRect, translateShape } from "./objects";
import { Label, type LabelShape } from "./label";
import { stitch } from "./scroll";
import { useTranslation } from "react-i18next";

import { defaults, Options, type Style } from "./options";
import { readMarkOptions, remember } from "./preferences";
import { desktopScroll, type ScrollControls, type ScrollCommand, type ScrollPreview } from "./desktop-scroll";
import { fitScrollBox, scrollPosition, scrollWindows } from "./scroll-layout";
import { useHdr } from "./hdr";
import { pixelBox } from "../../../../electron/captureGeometry";
/** 用带圈数字区分序号工具与井号。 */
function NumberIcon({ className }: { className?:string }) {
  return <svg className={className} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <circle cx="10" cy="10" r="8.3"/><path d="M7.6 7.8 10.4 6v8" strokeLinejoin="round" strokeLinecap="round"/>
  </svg>;
}
const TOOLS: Array<{ id: Tool; icon: React.ElementType; label: string; key: string; digit?:number }> = [
  { id: "rect", icon: Square, get label() { return translate("capture:rect"); }, key: "R",digit:1 },
  { id: "pen", icon: PenLine, get label() { return translate("capture:pen"); }, key: "P",digit:5 },
  { id: "arrow", icon: ArrowUpRight, get label() { return translate("capture:arrow"); }, key: "A",digit:3 },
  { id: "text", icon: Type, get label() { return translate("capture:text"); }, key: "T",digit:8 },
  { id: "num", icon: NumberIcon, get label() { return translate("capture:num"); }, key: "N",digit:4 },
  { id: "mosaic", icon: Grid3x3, get label() { return translate("capture:mosaic"); }, key: "M",digit:7 },
  { id: "solid", icon: Shield, get label() { return translate("capture:solid"); }, key: "S" },
];
const ACCENT = "#0a84ff";
// 近乎铺满父级的内容区默认保留外框，仍允许用滚轮选取。
const CONTENT_RATIO = .8;
type State = Capture & { selected: boolean; nextNumber?: number };
type Props = {
  liveDesktop?:boolean;
  initial: Capture;
  initialPointer?: Point;
  feedback: boolean;
  copyOnly?: boolean;
  doubleClick?: CaptureSettings["doubleClick"];
  onCancel: () => void;
  onConfirm: (value: Capture, blob?: Blob) => Promise<void>;
  onFeedback?: (value: Capture, blob: Blob, translated: boolean) => Promise<void>;
  selectedInitially?: boolean;
  recordAfterSelection?: boolean;
  areas?: Rect[];
  onClearHistory?: () => Promise<void>;
  onBrowse?: (delta: number, state: State) => Promise<void>;
  onExport?: (state: Capture) => Promise<void>;
  onPin: (blob: Blob, state: Capture, translated?:boolean) => void;
};

type Point = { x: number; y: number };
type Output = "copy" | "pin" | "save";
type ScrollAction = ScrollShortcut | "back";

/** 系统窗口和显示器可能分别上报同一个矩形。 */
function sameRect(a: Rect, b: Rect) {
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

/** 最后一列和最后一行的鼠标坐标比裁切边界少一个物理像素。 */
function selectionEdge(value: number, end: number, scale: number) {
  return Math.round((end-value)*scale) === 1 ? end : value;
}

/** 两个入口共用冻结图、撤销记录和成图路径。 */
export function Editor({ initial, initialPointer, feedback, copyOnly, doubleClick = DEFAULT_CAPTURE.doubleClick, onCancel, onConfirm, onFeedback, onPin, onBrowse, onClearHistory, onExport, selectedInitially, areas, liveDesktop, recordAfterSelection }: Props) {
  const { t } = useTranslation("capture");
  const [prefs] = useState(readMarkOptions);
  const [current, set] = useState<State>({ ...initial, selected: selectedInitially ?? feedback });
  // 拖动选区、撤销、历史回看时按当前裁切边界重新排版，导出使用同一组对象。
  const right=current.rect.x+current.rect.w;
  const state=useMemo(()=>({...current,shapes:current.shapes.map(s=>s.type === "text" && s.right !== right ? {...s,right} : s)}),[current,right]);
  const { shot, privacy, shapes } = state;
  const rect = state.selected ? state.rect : null;
  const areaPage = useRef(-1);
  const past = useRef<State[]>([]), future = useRef<State[]>([]);
  const [pending, setPending] = useState<boolean | "copyText">(false);
  const [busy,setBusy]=useState(false);
  useEffect(() => {
    if (pending !== true) { setBusy(false); return; }
    // 快速输出时不在成图中间闪过一次进度提示。
    const timer=setTimeout(() => setBusy(true),250);
    return () => clearTimeout(timer);
  },[pending]);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(timer);
  }, [notice]);
  const [ocr, setOcr] = useState<string>();
  const [translation,setTranslation] = useState<Blob>();
  const translated=useRef<TranslationOutput>(null);
  // 仅复用当前成图。移动选区、编辑或修改隐私遮挡都会更换状态。
  const translationSource=useRef<Blob>();
  useLayoutEffect(()=>{ translationSource.current=undefined; },[state]);
  const [lock, setLock] = useState(false);
  const point = useRef<Point>();
  const pointerScreen = useRef<Monitor>();
  const lens = useRef<(p?: Point) => void>();
  const [rgb, setRgb] = useState(true);
  const [relative, setRelative] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // 独立截图窗在主进程取得焦点，重复聚焦会在铺底图前强制布局。
  useLayoutEffect(() => { if (!shot.desktop) root.current?.focus(); }, []);
  const [cursorEdge, setCursorEdge] = useState("");
  const [hidden, setHidden] = useState(false);
  const hasWindows = useMemo(() => shot.regions.some(r => r.window), [shot.regions]);
  const [windowOnly,setWindowOnly] = useState(false);
  const choice = useRef<{base:Rect;rect:Rect;element?:Rect}>();
  const lookup = useRef<number>();
  const [hover, setHover] = useState<Rect | null>(() => initialPointer ? regionAt(initialPointer.x,initialPointer.y).rect : null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [tool, setTool] = useState<Tool | null>(null);
  const [textMenu,setTextMenu]=useState(false);
  const mark:Watermark=state.watermark ?? prefs.watermark;
  const [tints, setTints] = useState({ solid: prefs.solid, common: prefs.color });
  const [opacity, setOpacity] = useState(prefs.opacity);
  const [active, setActive] = useState<number>();
  const selected = active === undefined ? undefined : shapes[active];
  const [smart, setSmart] = useState(prefs.smart);
  const [sync, setSync] = useState(prefs.sync);
  const [moving, setMoving] = useState(false);
  const [floating, setFloating] = useState<{ right: number; top: number; up: boolean }>();
  const [overShape, setOverShape] = useState(false);
  const scrollControls = useRef<ScrollControls>({auto:false,reverse:false,autoCrop:false});
  const [writing,setWriting] = useState<LabelShape>();
  const caret = useRef<number>();
  const [preview,setPreview] = useState<LabelShape>();
  const [hoverLabel,setHoverLabel] = useState<LabelShape>();
  const label = writing ?? preview ?? (selected?.type === "text" || (selected?.type === "num" && selected.caption) ? selected : undefined);
  const [styles, setStyles] = useState(prefs.styles);
  const editing = writing ?? (selected?.type === tool ? selected : undefined);
  const color = tool === "watermark" ? mark.color : editing?.color ?? (tool === "solid" ? tints.solid : tints.common);
  const style = tool === "watermark" ? mark.style : editing?.style ?? { ...(tool && styles[tool] || defaults), opacity };
  const [effect, setEffect] = useState<"radius" | "strength">();
  const [clearing, setClearing] = useState<false | true | "history">(false);
  const [scrolling, setScrolling] = useState<ScrollPreview>();
  const [savingScroll, setSavingScroll] = useState(false);
  const [reselect, setReselect] = useState(false);
  const scrollController = useRef<AbortController>();
  /** 只接受首次操作，立即唤醒正在等待取帧的任务。 */
  function stopScroll(action: ScrollAction) {
    const controller = scrollController.current;
    if (!controller || controller.signal.aborted) return;
    if (action === "auto" || action === "trimStart" || action === "trimEnd") return scrollControls.current.command?.(action);
    if (action === "reselect") {
      if (scrollControls.current.auto) scrollControls.current.command?.("auto");
      return setReselect(true);
    }
    if (action === "save") {
      setReselect(false);
      setNotice("");
      setSavingScroll(true);
    }
    controller.abort(action);
  }
  useEffect(() => () => {
    scrollController.current?.abort("back");
    scrollController.current = undefined;
  }, []);
  useLayoutEffect(() => {
    if (liveDesktop) return window.desktopCapture?.onScrollShortcut?.(stopScroll);
  }, [liveDesktop]);
  // 翻回旧截图时让工具栏和提示回到选区所在屏幕。
  const [monitor, setMonitor] = useState(() => {
    const screens = shot.monitors;
    if (initialPointer) return screenAt(shot,initialPointer.x,initialPointer.y) ?? screens?.[0];
    return (rect && screens?.find(m => inside(m,rect.x+rect.w/2,rect.y+rect.h/2))) ??
      screens?.find(m => m.x === -(shot.origin?.x ?? 0) && m.y === -(shot.origin?.y ?? 0)) ?? screens?.[0];
  });
  const offset = shot.long && monitor ? monitor.source ?? monitor : { x: 0, y: 0, w: innerWidth, h: innerHeight };
  const area = shot.monitors && monitor || { ...offset, x: 0, y: 0 };
  const center = { left: area.x + area.w/2, top: area.y + area.h/2 };
  const nextNumber = state.nextNumber ?? (shapes.reduce((last,s) => s.type === "num" ? s.n : last,0)+1);
  /** 同一工具再点一次退出标注。 */
  function choose(next: Tool) {
    setTranslation(undefined);
    setTextMenu(false);
    setEffect(undefined);
    setTool(tool === next ? null : next);
    // 仅在打开马赛克时为新图重新识别，绝不跨图复用识别区域。
    if (next === "mosaic" && tool !== next && smart) detectIfNeeded();
    setActive(undefined);
    setHoverUnit(null);
    setCursorEdge("");
  }

  /** 识别结果只属于本图，已经识别过的区域可直接复用。 */
  function detectIfNeeded() {
    if (!units.some(u => u.group === "detected")) void perform("detect");
  }

  const [hoverUnit, setHoverUnit] = useState<{ unit: Unit; x: number; y: number } | null>(null);
  const [hoverGroup, setHoverGroup] = useState<Group | null>(null);
  // 切换拼接布局只平移坐标，继续使用已遮挡的原屏底图。识别新增遮挡时会同时更新 privacy。
  const base = useMemo(() => captureBase(shot,privacy), [shot.bitmap,privacy]);
  const hdr=useHdr(state,!!liveDesktop && !!rect,!!translation,base);
  const drag = useRef<{ kind: "new" | "move" | "resize" | "draw" | "adjust" | "object" | "edit" | "mask"; caption?: boolean; node?: number; sx: number; sy: number; start: State; handle?: string; moved?: boolean; last?: Point; from?: Monitor } | null>(null);
  const dpr = devicePixelRatio;
  const vw = shot.full.w, vh = shot.full.h;
  const source = shot.sourceFull ?? shot.full;
  const units = useMemo(() => shot.units.filter(u => !u.blank && (!rect || intersect(u.box, rect))), [shot, rect]);
  const { sx, sy, width, height, pad } = dimensions(shot.desktop ? { ...state,native:true } : state);
  const hints = useRef<HTMLDivElement>(null);
  const clickable = units;
  /** 实色遮挡始终位于其余对象之上。 */
  function hitAt(x: number, y: number) {
    if (!rect || !inside(rect,x,y)) return -1;
    for (const solid of [true,false]) for (let i=shapes.length-1; i>=0; i--)
      if ((shapes[i].type === "solid") === solid && hits(shapes[i],x,y)) return i;
    return -1;
  }
  /** 删除序号时收紧后续编号，撤销可恢复原顺序。 */
  function remove(index: number) {
    const target = shapes[index];
    change({ nextNumber:target.type === "num" && target.n < nextNumber ? nextNumber-1 : nextNumber,
      shapes: shapes.filter((_,i) => i !== index).map((s,i) =>
      target.type === "num" && s.type === "num" && i >= index && s.n > target.n ? { ...s, n: s.n-1 } : s) });
    setActive(undefined);
  }
  /** 手动遮挡上禁止透视与切换底下的自动层。 */
  function targetAt(x: number, y: number) {
    if (shapes.some(s => s.type === "solid" && inside(normRect(s.x1,s.y1,s.x2,s.y2), x, y))) return null;
    return unitAt(clickable.filter(u => isMasked(u,privacy)),x,y) ?? unitAt(clickable,x,y);
  }
  const confirmLabel = t(feedback ? "done" : "insert");
  const extra = useRef(new Set<Capture["shot"]["bitmap"]>());
  const running = useRef(false);
  /** 释放已被撤销历史淘汰的外图。 */
  useEffect(() => {
    const used = new Set<Capture["shot"]["bitmap"]>();
    for (const entry of [state, ...past.current, ...future.current]) {
      used.add(entry.shot.bitmap);
      for (const shape of entry.shapes) if (shape.type === "image") used.add(shape.bitmap);
    }
    for (const image of extra.current) if (!used.has(image)) {
      extra.current.delete(image);
      image.close();
    }
  }, [state]);
  useEffect(() => () => { for (const bitmap of extra.current) bitmap.close(); }, []);
  /** 记录轻量数据，不复制底图。 */
  function change(patch: Partial<State>, start = state) {
    past.current.push(start);
    if (past.current.length > 60) past.current.shift();
    future.current = [];
    set({ ...state, ...patch });
    setHoverUnit(null);
  }
  /** 双向回放一次编辑。 */
  function undo(redo = false) {
    setTranslation(undefined);
    const value = (redo ? future : past).current.pop();
    if (!value) return;
    (redo ? past : future).current.push(state);
    set(value.shot.bitmap === shot.bitmap ? { ...value, rect:state.rect, selected:state.selected } : value);
    setActive(undefined);
    setHover(null);
    setHoverUnit(null);
  }
  /** 保存成功才结束长截图。取消或失败时换一个可响应退出键的取帧信号。 */
  async function saveScroll(capture: () => Promise<Capture>) {
    let bitmap: Capture["shot"]["bitmap"] | undefined;
    try {
      const image = await capture();
      bitmap = image.shot.bitmap;
      const saved = await window.desktopCapture!.savePng(async () => {
        const blob = await encode(image);
        return new Uint8Array(await blob.arrayBuffer());
      });
      if (saved) {
        if (onExport) await onExport(image); else onCancel();
        return;
      }
    } catch { setNotice(t("scrollSaveFailed")); }
    finally { bitmap?.close(); }
    if (!scrollController.current) return;
    setSavingScroll(false);
    scrollController.current = new AbortController();
    return scrollController.current.signal;
  }
  /** 保留外图所有权直到用户确认。 */
  async function perform(action: Output | "ocr" | "copyText" | "translate" | "confirm" | "both" | "feedback" | "long" | "detect" | Blob) {
    if (!rect || running.current) return;
    if (copyOnly && action === "confirm") action = "copy";
    if (action==="translate" && translation) { setTranslation(undefined);return; }
    const outputView=action==="confirm" || action==="both" || action==="feedback" || action==="copy" || action==="pin" || action==="save";
    if (translation && !outputView) setTranslation(undefined);
    running.current = true;
    setPending(action === "copyText" ? "copyText" : true);
    setNotice("");
    try {
      if (action === "long") {
        const controller = new AbortController();
        scrollController.current = controller;
        let next: Capture;
        let output: ScrollAction | undefined;
        if (shot.desktop) {
          scrollControls.current = {auto:false,reverse:false,autoCrop:false};
          setScrolling({ ...scrollControls.current, rect, w:0, h:0, horizontal:false, position:0, remaining:0 });
          const result = await desktopScroll(state, area, setScrolling, controller.signal, scrollControls.current, saveScroll);
          if (!result || !scrollController.current) return;
          next = result.capture;
          output = scrollController.current.signal.reason;
          if (result.issue) setNotice(t(result.issue));
        } else {
          setHidden(true);
          next = await stitch(state,controller.signal,root.current?.closest("dialog"));
        }
        setTool(null);
        setActive(undefined);
        setFloating(undefined);
        extra.current.add(next.shot.bitmap);
        setScrolling(undefined);
        change(next);
        if (output === "copy" || output === "pin" || output === "copyText") {
          try { await exportImage(output,await encode(next),next); }
          catch { setNotice(t(output === "copyText" ? "ocrError" : output === "copy" ? "copyFailed" : "failed")); }
        }
        return;
      }
      if (action === "detect") {
        const result = await detectText(state,base);
        if (result) { change(result); setSmart(true); setActive(undefined); setNotice(t("checkMasks")); }
        else setNotice(t("emptyText"));
        return;
      }
      if (action instanceof Blob) {
        const bitmap = await decode(action);
        const pixels = Array.from(extra.current).reduce((total, image) => total + image.width * image.height, 0);
        if (pixels + bitmap.width * bitmap.height > 32000000) {
          bitmap.close();
          throw Error("size");
        }
        extra.current.add(bitmap);
        const k = Math.min(1, rect.w / bitmap.width, rect.h / bitmap.height);
        const w = bitmap.width * k, h = bitmap.height * k;
        const box = { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h };
        setTool(null);
        setActive(shapes.length);
        change({ shapes: [...shapes, { type: "image", bitmap, box }] });
        setNotice(t("external"));
        return;
      }
      if (action === "translate") {
        setTool(null);setEffect(undefined);setActive(undefined);setTextMenu(false);setHoverLabel(undefined);
        root.current?.focus();
        translationSource.current ??= await encode({...state,native:true},base);
        setTranslation(translationSource.current);
        return;
      }
      if (action==="save" && hdr.save) {
        try {
          const saved=await hdr.save();
          if (saved!==undefined) {
            if (saved) await onExport?.(state);
            return;
          }
        } catch { setNotice(t("hdr.failed")); return; }
      }
      const image=translation && outputView
        ? await translated.current?.image(action==="pin" && shot.desktop ? undefined : dimensions(state).width) : undefined;
      if (action === "feedback") return await onFeedback?.(state, image ?? await encode(state, base), !!image);
      if (action === "confirm" || action === "both") {
        const blob = image ?? (feedback ? undefined : await encode(state, base));
        if (action === "both" && blob) {
          try { await window.host.capture.copy(new Uint8Array(await blob.arrayBuffer())); }
          catch { return setNotice(t("copyFailed")); }
        }
        await onConfirm(state, blob);
        extra.current.delete(shot.bitmap);
        for (const shape of shapes) if (shape.type === "image") extra.current.delete(shape.bitmap);
        return;
      }
      // 原位贴图需要一对一的物理像素，附件和复制仍遵循用户的保存尺寸。
      const output = action === "copy" || action === "save" || (action === "pin" && !shot.desktop) ? state : { ...state,native:true };
      const blob = image ?? await encode(output,base);
      await exportImage(action,blob,output,!!image);
    } catch {
      if (scrollController.current?.signal.aborted) return;
      setNotice(t(action === "ocr" || action === "translate" || action === "detect" ? "ocrError" : action === "long" ? "scrollError" : "failed"));
    } finally {
      const exit = shot.desktop && scrollController.current?.signal.reason === "cancel";
      setScrolling(undefined);
      setSavingScroll(false);
      setReselect(false);
      scrollController.current = undefined;
      running.current = false;
      setHidden(false);
      setPending(false);
      if (exit) onCancel();
    }
  }
  /** 长截图和普通截图共享最终输出。 */
  async function exportImage(action: Output | "copyText" | "ocr", blob: Blob, value: Capture, translated=false) {
    if (action === "pin") return await onPin(blob,value,translated);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (action === "copyText" || action === "ocr") {
      const recognized = await window.host.capture.ocr(bytes);
      if (!recognized) return setNotice(t("emptyText"));
      if (action === "ocr") return setOcr(recognized);
      await navigator.clipboard.writeText(recognized);
    } else if (action === "save") {
      if (!await window.host.capture.save(bytes)) return;
    } else await window.host.capture.copy(bytes);
    if (onExport) await onExport(value); else onCancel();
  }
  /** 控制选区移动，界面和原始像素换算分别处理。 */
  function move(r: Rect, dx: number, dy: number, full = shot.full) {
    return { ...r, x: clamp(r.x + dx, 0, full.w - r.w), y: clamp(r.y + dy, 0, full.h - r.h) };
  }
  /** 粘贴只处理图像，阻止事件落到草稿输入框。 */
  function paste(e: ClipboardEvent) {
    if (translation) return;
    if (writing || ocr !== undefined || clearing || e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const file = e.clipboardData?.files[0];
    if (file) void perform(file);
  }
  useLayoutEffect(() => {
    /** 截图期间由编辑器独占按键。 */
    function key(e: KeyboardEvent) {
      if (scrollController.current) {
        e.stopImmediatePropagation();
        const key = e.key === "Escape" ? "Escape" : (e.ctrlKey ? "Ctrl+" : "") + (e.shiftKey ? "Shift+" : "") + e.key.toUpperCase();
        if (key !== "Escape" && (!liveDesktop || e.metaKey || e.altKey || e.isComposing)) return;
        const action = scrollShortcuts[key as keyof typeof scrollShortcuts];
        if (!action) return;
        e.preventDefault();
        if (action === "cancel" && (!scrolling || savingScroll) && liveDesktop && scrollController.current.signal.aborted) onCancel();
        else if (!e.repeat) stopScroll(action);
        return;
      }
      if (translation || writing || e.isComposing || e.target instanceof HTMLTextAreaElement || (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest("[data-cf-shortcut-recorder]")))) return;
      if (clearing) { if (e.key === "Escape") setClearing(false); return; }
      if (e.target instanceof HTMLSelectElement && e.target.hasAttribute("data-hdr")) {
        // 格式选择框自行处理方向键和回车，保留截图保存、复制快捷键。
        if (!e.ctrlKey || !["s","c"].includes(e.key.toLowerCase())) return;
      } else if ((e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) && !["Escape","Enter"].includes(e.key)) return;
      e.stopImmediatePropagation();
      const k = e.key.toLowerCase();
      if (ocr !== undefined) { if (k === "escape") setOcr(undefined); return; }
      if (textMenu && k === "escape") { setTextMenu(false); return; }
      if (e.target instanceof HTMLInputElement && tool==="watermark") { e.target.blur(); return; }
      if (e.ctrlKey && k === "v") return;
      e.preventDefault();
      if (pending || drag.current) return;
      if (k === "escape") {
        if (active !== undefined) setActive(undefined);
        else onCancel();
      }
      else if (onBrowse && !shot.long && !e.ctrlKey && !e.altKey && [",",".","<",">"].includes(k)) {
        setPending(true);
        void onBrowse(k === "," || k === "<" ? 1 : -1,state).catch(() => setNotice(t("failed"))).finally(() => setPending(false));
      }
      else if (onClearHistory && !rect && e.ctrlKey && e.shiftKey && k === "delete") setClearing("history");
      else if (areas?.length && !shot.long && k === "r" && !e.ctrlKey && !e.altKey && !e.metaKey && (!rect || (areaPage.current >= 0 && sameRect(rect,areas[areaPage.current]) && !tool && !shapes.length))) {
        const next = areaPage.current + (e.shiftKey ? -1 : 1);
        const box = areas[next];
        if (!box || box.x < 0 || box.y < 0 || box.x+box.w > shot.full.w || box.y+box.h > shot.full.h) return;
        areaPage.current = next;
        setFloating(undefined);
        setHover(null);
        set({ ...state,rect:box,selected:true });
      }
      else if (shot.desktop && e.ctrlKey && !e.shiftKey && !e.altKey && k === "a" && !e.repeat) {
        // 首次选择鼠标所在屏，再次全选整个桌面。放大镜隐藏时也沿用最近的指针位置。
        const screen = pointerScreen.current ?? monitor;
        const next = screen && !(rect && sameRect(rect,screen)) ? screen : shot.full;
        if (screen) setMonitor(screen);
        setFloating(undefined);
        setHover(null);
        set({ ...state,rect:next,selected:true });
      }
      else if (k === "delete" && active !== undefined) remove(active);
      else if (rect && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && !e.repeat && k === "q") void perform("translate");
      else if (rect && e.ctrlKey && k === "t") void perform("pin");
      else if (rect && e.shiftKey && !e.ctrlKey && k === "c") void perform("copyText");
      else if (rect && e.shiftKey && !e.ctrlKey && e.code === "Minus") choose("watermark");
      else if (canRecord && k === "g" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) void record();
      else if (canScroll && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.repeat && k === "l") void perform("long");
      else if (e.ctrlKey && k === "s") void perform("save");
      else if (k === "enter") void perform("confirm");
      else if (e.ctrlKey && k === "c") void perform("copy");
      else if (e.ctrlKey && (k === "z" || k === "y")) undo(k === "y" || e.shiftKey);
      else if (k === "tab" && !rect && hasWindows && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.repeat) return;
        setWindowOnly(!windowOnly);
        choice.current=undefined;
        if (point.current) previewRegion(point.current.x,point.current.y,0,!windowOnly);
      }
      else if (k === "tab" || (k === "shift" && point.current && !e.repeat)) setRgb(value => !value);
      else if (k === "p" && point.current && !e.ctrlKey && !e.shiftKey) setRelative(value => !value);
      else if (k === "c" && point.current) void navigator.clipboard.writeText(sample(base, point.current, sx, sy, rgb)).then(onCancel, () => setNotice(t("failed")));
      else if (rect && k.startsWith("arrow")) {
        const dx = k === "arrowleft" ? -1 : k === "arrowright" ? 1 : 0;
        const dy = k === "arrowup" ? -1 : k === "arrowdown" ? 1 : 0;
        const grow = e.ctrlKey ? 1 : e.altKey ? -1 : 0;
        const next = grow ? resize(rect, dx<0 ? "w" : dx>0 ? "e" : dy<0 ? "n" : "s",
          rect.x+(dx>0 ? rect.w : 0)+grow*dx/sx, rect.y+(dy>0 ? rect.h : 0)+grow*dy/sy, lock, shot.full)
          : move(rect, dx / sx, dy / sy);
        set({ ...state, rect: next });
      } else if (rect && !e.ctrlKey && !e.altKey) {
        const hit = TOOLS.find(item => item.key === k.toUpperCase() || (e.shiftKey && item.digit && e.code === "Digit"+item.digit));
        if (hit) choose(hit.id);
      }
    }
    window.addEventListener("keydown", key, true);
    window.addEventListener("paste", paste, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("paste", paste, true);
    };
  });
  // 冻结底图只在遮挡变化时更新，选区移动只需改变裁剪和外层阴影。
  const background = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    base.style.width = "100%";
    base.style.height = "100%";
    background.current!.replaceChildren(base);
  }, [base]);
  const hasLayers = !!(draft || writing || shapes.length || state.watermark?.text || shot.units.some(u => u.group === "detected" && isMasked(u,privacy)));
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, source.w, source.h);
    const edit = writing ?? preview;
    const visible = !edit ? shapes : active === undefined ? [...shapes,edit] : shapes.map((s,i) => i === active ? edit : s);
    const layers = { ...state, shapes: draft ? [...visible,draft] : visible };
    if (!shot.sourceFull) return drawLayers(ctx,layers,base,sx,sy);
    for (const m of shot.monitors!) {
      const part = intersect(m,state.rect);
      if (!part) continue;
      ctx.save();
      ctx.translate(m.source!.x-m.x,m.source!.y-m.y);
      ctx.beginPath();
      ctx.rect(part.x,part.y,part.w,part.h);
      ctx.clip();
      drawLayers(ctx,layers,base,sx,sy);
      ctx.restore();
    }
  }, [base, shapes, draft, writing, preview, active, vw, vh, dpr, state.watermark, state.rect]);
  const outlined = hoverGroup ? units.filter(u => u.group === hoverGroup) : smart && tool === "mosaic"
    ? units.filter(u => u.group === "detected") : hoverUnit ? [hoverUnit.unit] : [];
  /** 放大镜自行刷新，移动时不重建整套工具栏。 */
  function showPoint(p?: Point) {
    point.current = p;
    lens.current?.(p);
  }
  useLayoutEffect(() => { showPoint(); }, [tool, shot.bitmap]);
  // 首帧立即画窗口，细分控件不阻塞截图显示。
  useLayoutEffect(() => {
    if (initialPointer) {
      showPoint(initialPointer);
      if (!rect) previewRegion(initialPointer.x,initialPointer.y);
    }
  }, []);
  useLayoutEffect(() => () => { stopLookup(); choice.current=undefined; }, [shot,!!rect]);

  /** 只在切屏时检查合并事件，找到真正穿过接缝的相邻两点。 */
  function alignDrag(d: NonNullable<typeof drag.current>, to: Monitor, raw: Point, events?: PointerEvent[]) {
    const from = d.from!;
    let a = d.last!, b = raw;
    for (const p of events ?? []) {
      const m = screenAt(shot,p.clientX,p.clientY);
      if (m === from) a = {x:p.clientX,y:p.clientY};
      if (m === to) { b = {x:p.clientX,y:p.clientY}; break; }
    }
    const joined = joinScreens(shot,from,to,a,b,sx,sy);
    if (!joined || shapes.length || shot.units.some(u => u.group === "detected")) return;
    // 不搬动已画的标注；仅改过隐私等选项的撤销记录可共用新布局。
    const history = [...past.current,...future.current];
    if (history.some(s => s.shot !== shot || s.shapes.length)) return;
    const r = d.start.rect;
    const pieces = screenPieces(r,joined.monitors);
    if (d.kind !== "new" && !sameRect(r,shot.full) && pieces.length !== 1) return;
    const start = shiftPoint({x:d.sx,y:d.sy},joined.monitors[0]);
    d.sx = start.x;
    d.sy = start.y;
    d.moved = true;
    d.start = { ...d.start,shot:joined,rect:pieces.length === 1 ? pieces[0] : joined.full };
    for (const entry of history) entry.shot = joined;
    setFloating(undefined);
  }
  /** 统一换算指针、笔迹和松手位置。一次拖动只在离开起始屏时判断布局。 */
  function pointer(e: {clientX:number;clientY:number}, d?: typeof drag.current, native?: PointerEvent) {
    const raw = { x:clamp(e.clientX-offset.x,0,source.w), y:clamp(e.clientY-offset.y,0,source.h) };
    const selecting = d && (d.kind === "new" || d.kind === "resize" || d.kind === "move");
    const previous = pointerScreen.current?.source;
    if (selecting && previous) keepScreenEdge(raw,previous,sx,sy);
    const screen = screenAt(shot,raw.x,raw.y);
    if (selecting && d.from && screen && !shot.sourceFull && shot.monitors?.length === 2) {
      if (d.from === screen) d.last = raw;
      else {
        alignDrag(d,screen,raw,native?.getCoalescedEvents?.());
        d.from = undefined;
      }
    }
    const target = d?.start.shot.sourceFull && d.start.shot !== shot ? screenAt(d.start.shot,raw.x,raw.y) : screen;
    if (target) pointerScreen.current = target;
    return { ...shiftPoint(raw,target),screen:target,raw };
  }
  /** 已经发出的请求也要失效，避免旧结果覆盖拖选或滚轮选择。 */
  function stopLookup() {
    if (lookup.current===undefined) return;
    window.clearTimeout(lookup.current);
    lookup.current=undefined;
  }
  /** 终端等应用的内容区几乎铺满窗口时优先整窗，滚轮仍可选回内容区。 */
  function regionAt(x:number,y:number,only=windowOnly) {
    const stack=hoverStack(shot.regions,shot.full,x,y,screenAt(shot,x,y,true),hasWindows && only);
    const base=stack[0], win=stack.find(r=>r.window);
    const saved=choice.current?.base===base ? choice.current : undefined;
    const element=saved?.element && hitsRegion(saved.element,x,y) ? saved.element : undefined;
    if (element) stack.unshift(element);
    const preferred=win && base.w*base.h>=win.w*win.h*CONTENT_RATIO ? win : base;
    return { stack,base,win,element,rect:saved && hitsRegion(saved.rect,x,y) ? saved.rect : preferred };
  }
  /** 移动时只查冻结的矩形，停稳后再向当前窗口询问一次控件位置。 */
  function previewRegion(x:number,y:number,step=0,only=windowOnly) {
    stopLookup();
    const {stack,base,win,element,rect:next}=regionAt(x,y,only);
    if (step) {
      const picked=stack[clamp(stack.indexOf(next)+step,0,stack.length-1)];
      choice.current={base,rect:picked,element};
      return setHover(picked);
    }
    setHover(next);
    if (choice.current?.base===base && choice.current.rect===next) return;
    choice.current=undefined;
    const find=window.desktopCapture?.element;
    if (!find || !win || only || !liveDesktop || shot.sourceFull) return;
    const id=lookup.current=window.setTimeout(async () => {
      const box=await find({x:Math.floor(x*sx),y:Math.floor(y*sy)}).catch(()=>undefined);
      if (!box || lookup.current!==id || drag.current) return;
      const r={x:box.x/sx,y:box.y/sy,w:box.w/sx,h:box.h/sy};
      if (!hitsRegion(r,x,y) || !containsRegion(base,r) || r.w*r.h>=base.w*base.h*CONTENT_RATIO) return;
      choice.current={base,rect:r,element:r};
      setHover(r);
    },120);
  }
  /** 左右键选中已有对象时同步显示它自己的参数。 */
  function selectShape(hit: number) {
    const s = shapes[hit];
    setActive(hit);
    setTool(s.type === "image" ? null : s.type);
  }
  /** 开始框选、移动或标注。 */
  function onDown(e: React.PointerEvent) {
    if (textMenu) { setTextMenu(false); return; }
    if (e.button || pending) return;
    stopLookup();
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x,y,screen,raw } = pointer(e);
    const start = { sx:x, sy:y, start:state, last:raw, from:screen };
    // 文字工具首次按下就能选字或拖框，切换段落时先保存上一段。
    const hit=hitAt(x,y), target=shapes[hit];
    if (tool==="text" && rect && inside(rect,x,y) && (!target || target.type==="text")) {
      e.preventDefault();
      const removedBefore=writing?.type==="text" && !writing.text.trim() && active!==undefined && active<hit;
      if (writing) commitText(false);
      if (target) {
        setActive(removedBefore ? hit-1 : hit);
        caret.current=labelCaret(target,x,y);
        setWriting(target);
        drag.current={...start,kind:"edit",node:hit};
        return;
      }
    } else if (writing) { drag.current = { ...start,kind:"edit" }; return; }
    if (!rect) {
      if (screen) {
        setMonitor(screen);
        start.sx = selectionEdge(x,screen.x+screen.w,sx);
        start.sy = selectionEdge(y,screen.y+screen.h,sy);
      }
      drag.current = { ...start, kind: "new" };
      return;
    }
    const node = handles(selected).findIndex(([px,py]) => Math.hypot(px-x,py-y) <= 7);
    if (node >= 0) { drag.current = { ...start, kind: "adjust", node }; return; }
    const handle = outsideEdge(rect,x,y) || (!tool ? edge(rect,x,y) : "");
    if (handle) { drag.current = { ...start, kind: "resize", handle }; return; }
    if (smart && tool === "mosaic" && targetAt(x,y)?.group === "detected") {
      drag.current = { ...start, kind: "mask" };
      return;
    }
    if (hit >= 0) {
      selectShape(hit);
      const item=shapes[hit];
      const caption=item.type === "num" && !!item.caption && inside(labelRect(item),x,y);
      drag.current = { ...start, kind: "object", node: hit, caption };
      return;
    }
    setActive(undefined);
    if (tool === "watermark") return;
    if (tool === "text") {
      if (!inside(rect,x,y)) return;
      e.preventDefault();
      setWriting({type:"text",x:Math.max(rect.x+4,Math.min(x,right-style.size-4)),right,
        y:Math.max(rect.y+3,Math.min(y-style.size*.65,rect.y+rect.h-style.size*1.3-3)),text:"",style,color});
      return;
    }
    if (tool === "num") {
      drag.current = { kind:"draw",...start };
      setDraft({ type:"num",color,x,y,style,n:nextNumber });
      return;
    }
    if (tool) {
      if (!inside(rect, x, y)) return;
      drag.current = { kind: "draw", ...start };
      if (tool === "pen") setDraft({ type: "pen", color, style, pts: [[x,y]] });
      else setDraft({ type: tool, color, style, x1: x, y1: y, x2: x, y2: y,
        path: tool === "mosaic" && style.brush ? [[x,y]] : undefined });
      return;
    }
    drag.current = { ...start, kind: "move" };
  }
  /** 松手和移动共用拖动阈值，避免移动事件被合并后误选悬停窗口。 */
  function hasMoved(d: NonNullable<typeof drag.current>, x: number, y: number) {
    return d.moved || Math.abs(x-d.sx) + Math.abs(y-d.sy) > (d.kind === "new" || d.kind === "object" || d.kind === "edit" ? 3 : 0);
  }
  /** 拖动期间始终以按下时的选区和整个桌面计算，换屏不改变锚点。 */
  function dragRect(d: NonNullable<typeof drag.current>, x: number, y: number, shift: boolean, screen?: Monitor) {
    const full = d.start.shot.full;
    if (d.kind === "move") return move(d.start.rect,x-d.sx,y-d.sy,full);
    if (screen) {
      x = selectionEdge(x,screen.x+screen.w,sx);
      y = selectionEdge(y,screen.y+screen.h,sy);
    }
    const fixed = d.kind === "resize" && (lock || shift);
    const next = d.kind === "new" ? normRect(d.sx,d.sy,x,y) : resize(d.start.rect,d.handle!,x,y,fixed,full);
    return screen?.source && !fixed ? snapJoinedEdge(next,d.start.shot,screen,x,y,sx,sy,d.handle) : next;
  }
  /** 更新指针预览，拖过阈值才改变选区。 */
  function onMove(e: React.PointerEvent) {
    const d = drag.current;
    const { x,y,screen,raw } = pointer(e,d,e.nativeEvent);
    const panel=hints.current;
    if (panel) {
      const near=x<area.x+415 && (panel.style.top ? y<area.y+235 : y>area.y+area.h-176);
      panel.style.visibility=near ? "hidden" : "";
    }
    if (screen && screen !== monitor && (!rect || d)) setMonitor(screen);
    const canSample = !shapes.some(s => s.type === "solid" || s.type === "mosaic" || (s.type === "rect" && s.style?.fill));
    showPoint(canSample && (!rect || d?.kind === "resize" || (!tool && !d) || e.altKey) ? raw : undefined);
    if (!d) {
      if (!rect) return previewRegion(x,y);
      const node = handles(selected).findIndex(([px,py]) => Math.hypot(px-x,py-y) <= 7);
      const handle = node >= 0 ? selected?.type === "arrow" || selected?.type === "num" || selected?.type === "text" ? "" : directions[node] : outsideEdge(rect,x,y) || (!tool ? edge(rect,x,y) : "");
      setCursorEdge(handle);
      const u = !handle && (!tool || (smart && tool === "mosaic")) && inside(rect, x, y) ? targetAt(x, y) : null;
      setHoverUnit(previous => previous?.unit === u ? previous : u ? { unit:u,x,y } : null);
      const hit = hitAt(x,y), item=shapes[hit];
      setOverShape(node >= 0 || hit>=0);
      setHoverLabel(item?.type === "text" || (item?.type === "num" && item.caption && inside(labelRect(item),x,y)) ? item : undefined);
      return;
    }
    setHoverUnit(null);
    if (!hasMoved(d,x,y)) return;
    d.moved = true;
    if (d.kind==="edit" && d.node!==undefined && writing?.type==="text") {
      if (caret.current===undefined) {
        const item=translateShape(d.start.shapes[d.node],x-d.sx,y-d.sy);
        if (item.type==="text") setWriting(item);
      } else {
        const a=caret.current,b=labelCaret(writing,x,y,true)!;
        root.current?.querySelector<HTMLTextAreaElement>("[data-label] textarea")?.setSelectionRange(Math.min(a,b),Math.max(a,b),a>b ? "backward" : "forward");
      }
      return;
    }
    if (d.kind === "new") {
      if (d.start.shot !== shot) set(d.start);
      return setHover(dragRect(d,x,y,e.shiftKey,screen));
    }
    if (d.kind === "resize" || d.kind === "move") {
      setMoving(true);
      return set({ ...d.start, rect:dragRect(d,x,y,e.shiftKey,screen) });
    }
    if (d.kind === "object") {
      const item=d.start.shapes[d.node!];
      let next:Shape;
      if (d.caption && item.type === "num") {
        const b=labelRect(item);
        next={...item,offset:[b.x-item.x+x-d.sx,b.y+b.h/2-item.y+y-d.sy]};
      } else next=translateShape(item,x-d.sx,y-d.sy);
      set({ ...state, shapes: shapes.map((s,i) => i === d.node ? next : s) });
    }
    if (d.kind === "adjust" && active !== undefined && d.node !== undefined) {
      const shape = d.start.shapes[active];
      let next: Shape;
      if (shape.type === "image") next = { ...shape, box: resize(shape.box,directions[d.node],x,y,e.shiftKey,shot.full) };
      else if (shape.type === "num") next = { ...shape,tip:numberTip(shape,x,y,e.shiftKey) };
      else if (shape.type === "text") next = {...shape,tip:[x,y]};
      else if (!("x1" in shape)) return;
      else if (shape.type === "arrow") {
        next = d.node === 0 ? { ...shape, x1:x, y1:y } : d.node === 2 ? { ...shape, x2:x, y2:y } : { ...shape, bend:[x,y] };
      } else {
        const box = resize(normRect(shape.x1,shape.y1,shape.x2,shape.y2), directions[d.node], x,y,e.shiftKey,shot.full);
        next = { ...shape, x1: box.x, y1: box.y, x2: box.x+box.w, y2: box.y+box.h };
      }
      set({ ...state, shapes: shapes.map((s,i) => i === active ? next : s) });
    }
    if (d.kind === "draw" && draft) {
      const [u,v] = e.shiftKey ? constrain(d.sx,d.sy,x-d.sx,y-d.sy,draft.type !== "arrow" && draft.type !== "pen" && draft.type !== "num") : [x,y];
      const events = e.nativeEvent.getCoalescedEvents?.();
      if (draft.type === "num") setDraft({ ...draft,tip:numberTip(draft,x,y,e.shiftKey) });
      else if (draft.type === "pen") {
        if (e.shiftKey) return setDraft({ ...draft, pts: [[d.sx,d.sy],[u,v]] });
        for (const p of events?.length ? events : [e]) {
          if (draft.pts.length >= 65536) break;
          const {x,y} = pointer(p);
          draft.pts.push([x,y]);
        }
        setDraft({ ...draft });
      } else if (draft.type === "mosaic" && draft.path) {
        const path = draft.path, r = style.width/2;
        const next = { ...draft };
        for (const p of events?.length ? events : [e]) {
          const {x:a,y:b} = pointer(p);
          const [px,py] = path[path.length-1];
          const steps = Math.ceil(Math.hypot(a-px,b-py)/Math.max(1,style.width/3));
          for (let i=1; i<=steps && path.length<65536; i++) path.push([px+(a-px)*i/steps,py+(b-py)*i/steps]);
          next.x1 = Math.min(next.x1,a-r,px-r); next.y1 = Math.min(next.y1,b-r,py-r);
          next.x2 = Math.max(next.x2,a+r,px+r); next.y2 = Math.max(next.y2,b+r,py+r);
        }
        setDraft(next);
      } else if ("x2" in draft) setDraft({ ...draft, x2: u, y2: v });
    }
  }
  /** 松开时按最终指针确定落点，避免合并移动事件让箭头停在上一帧。 */
  function numberTip(s: Extract<Shape,{type:"num"}>,x:number,y:number,shift:boolean): [number,number] | undefined {
    if (Math.hypot(x-s.x,y-s.y)<=style.size+4) return;
    return shift ? constrain(s.x,s.y,x-s.x,y-s.y,false) : [x,y];
  }
  /** 一次拖动只生成一条撤销记录。 */
  function onUp(e: React.PointerEvent) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setMoving(false);
    const { x,y,screen:release,raw } = pointer(e,d,e.nativeEvent);
    showPoint(!tool && !shapes.length ? raw : undefined);
    const moved = hasMoved(d,x,y);
    if (d.kind === "new" || (moved && (d.kind === "move" || d.kind === "resize"))) {
      // 切屏时移动事件可能被合并，旧悬停框不能替代实际点击的窗口。
      const next = moved ? dragRect(d,x,y,e.shiftKey,release) : regionAt(x,y).rect;
      // 跨屏选区的工具栏跟随松手位置，单屏选区留在对应屏幕。
      const screen = d.start.shot.monitors?.find(m => inside(m,next.x,next.y) && inside(m,next.x+next.w,next.y+next.h))
        ?? release;
      if (screen) setMonitor(screen);
      // 已画过最终选区时不再触发整层标注重绘。
      if (rect && d.start.shot === shot && sameRect(rect,next)) return;
      if (next.w >= 1 && next.h >= 1) set({ ...d.start, rect: next, selected: true });
      setHover(null);
    } else if (d.kind === "draw") {
      if (draft?.type === "num") {
        setActive(shapes.length);
        const tip=numberTip(draft,x,y,e.shiftKey);
        change({ shapes:[...shapes,{ ...draft,tip }],nextNumber:nextNumber+1 });
      } else if (draft && d.moved) {
        if (handles(draft).length) setActive(shapes.length);
        change({ shapes: [...shapes, draft] });
      }
      setDraft(null);
    } else if (d.moved) {
      if (d.kind === "adjust" || d.kind === "object") change({}, d.start);
    } else if (d.kind === "object" || (d.kind === "edit" && !writing)) {
      const index=d.node ?? hitAt(d.sx,d.sy),item=shapes[index];
      if (item?.type === "text" || (item?.type === "num" && item.caption)) {
        caret.current=labelCaret(item,d.sx,d.sy);
        if (caret.current !== undefined) {
          if (d.kind === "edit") selectShape(index);
          setWriting(item);
        }
      }
    } else if (d.kind === "move" || d.kind === "mask") {
      const u = targetAt(x,y);
      if (u && e.detail < 2) {
        const overrides = { ...privacy.overrides };
        for (const item of units) if (item === u || (sync && u.match && item.match === u.match)) overrides[item.id] = !isMasked(u,privacy);
        change({ privacy: { ...privacy, overrides } });
      }
    }
  }
  /** 悬停换层、选框扩缩、标注调粗细，实色遮挡始终不透明。 */
  function wheel(e: React.WheelEvent) {
    if (pending || drag.current || !e.deltaY) return;
    const step = e.deltaY<0 ? 1 : -1;
    if (!rect) {
      const {x,y} = pointer(e);
      previewRegion(x,y,step);
    } else if (!tool) set({ ...state,rect:wheelRect(rect,shot.full,step,sx,sy,lock) });
    else if (tool === "solid" || (e.ctrlKey && tool === "rect" && style.fill)) return;
    else if (tool === "mosaic") {
      if (style.brush && !e.ctrlKey) updateTool({ width:clamp(style.width+step,2,80) });
      else updateTool({ block:clamp(style.block+step,3,48) });
    } else if (e.ctrlKey) {
      const opacity=clamp(style.opacity+step*5,5,100);
      updateTool({ opacity });
      setNotice(t("opacity")+" "+opacity+"%");
    } else if (tool === "text" || tool === "num" || tool === "watermark") updateTool({ size:clamp(style.size+step,8,tool === "num" ? 96 : 120) });
    else updateTool({ width:clamp(style.width+step,1,48) });
  }
  /** 改当前标号不影响其他对象，下一号只在修改末尾时跟随。 */
  function numberChange(patch: Partial<Extract<Shape,{ type:"num" }>>) {
    if (selected?.type !== "num") return;
    const next = { ...selected,...patch };
    change({ shapes:shapes.map((s,i) => i === active ? next : s),nextNumber:selected.n+1 === nextNumber ? next.n+1 : nextNumber });
  }
  /** 同步更新当前图形与下一笔的工具参数。 */
  function updateTool(patch: Partial<Style>, tint?: string) {
    if (!tool) return;
    const value = { ...style, ...patch };
    if (patch.start !== undefined) return change({ nextNumber:patch.start });
    if (tool === "watermark") {
      remember(tool, tint ? { color:tint } : patch);
      return change({watermark:{...mark,style:value,color:tint ?? color}});
    }
    if (tint) {
      const group = tool === "solid" ? "solid" : "common";
      remember(group, { color:tint });
      setTints({ ...tints, [group]:tint });
    } else if (patch.opacity !== undefined) {
      remember("common", patch);
      setOpacity(patch.opacity);
    } else {
      remember(tool, patch);
      setStyles({ ...styles, [tool]: { ...styles[tool] ?? defaults, ...patch } });
    }
    if (writing) {
      setWriting(fitTextTip(writing,{...writing,style:value,color:tint ?? writing.color}));
      return;
    }
    if (selected && selected.type === tool && "color" in selected) {
      const next = { ...selected, style: value, color: tint ?? selected.color };
      const updated = next.type === "text" && selected.type === "text" ? fitTextTip(selected,next) : next;
      change({ shapes: shapes.map((shape,index) => index === active ? updated : shape) });
    }
  }
  /** 拖动只预览，松开时合并为一次可撤销操作。 */
  function updateLabel(value:LabelShape,final=false,resized=false) {
    if (writing) setWriting(value);
    else if (!final) setPreview(value);
    else {
      setPreview(undefined);
      change({shapes:shapes.map((s,i) => i === active ? value : s)});
    }
    if (final && resized && value.style) {
      remember("text", { size:value.style.size });
      setStyles({...styles,text:{ ...styles.text ?? defaults, size:value.style.size }});
    }
  }
  /** 圆角、阴影的开关与强度分别记忆，关闭后仍保留上次的数值。 */
  function updateEffect(patch: Pick<Partial<State>, "rounded" | "radius" | "shadow" | "strength">) {
    remember("effects", patch);
    change(patch.shadow && state.strength === undefined ? { ...patch, strength:8 } : patch);
  }
  /** 调色或拖动滑块后回到原插入点，不重新选中文字。 */
  function focusLabel() {
    root.current?.querySelector<HTMLTextAreaElement>("[data-label] textarea")?.focus({preventScroll:true});
  }
  /** 清空文字删除文字对象，清空说明保留序号。 */
  function commitText(focus=true) {
    if (!writing) return;
    caret.current=undefined;
    setWriting(undefined);
    if (writing.type === "text" && !writing.text.trim()) {
      if (active !== undefined) remove(active);
    } else if (active === undefined) change({shapes:[...shapes,writing]});
    else if (writing !== selected) change({shapes:shapes.map((s,i) => i === active ? writing : s)});
    setActive(undefined);
    setHoverLabel(undefined);
    if (focus) root.current?.focus();
  }
  const sel = scrolling?.rect ?? rect ?? hover;
  const cursor = cursorEdge ? cursorEdge + "-resize" : overShape ? hoverLabel && tool==="text" ? "text" : "move" : !rect ? "crosshair" : tool ? (tool === "text" ? "text" : "crosshair") : hoverUnit ? "pointer" : "move";
  const maskedCount = units.filter(u => isMasked(u, privacy)).length + manualCount(state);
  const canRecord=liveDesktop&&rect&&shot.desktop&&!shot.external&&!shot.long&&!feedback&&!translation&&!writing&&!draft&&!pending&&!scrolling&&!textMenu&&window.desktopCapture?.record;
  /** 固定选区转换为物理坐标，遮挡边缘向外取整。 */
  async function record(){
    if(!canRecord||!rect||!shot.origin)return;
    const origin=shot.origin;
    /** 端点分别取整，让相邻屏在分数缩放下仍共用一条边。 */
    function physical(r:Rect) {
      const {x,y,w,h}=pixelBox(r,sx,sy);
      return {x:origin.x+x,y:origin.y+y,w,h};
    }
    const box=physical(rect), x=box.x-origin.x, y=box.y-origin.y;
    const joined=shot.sourceFull ? shot.monitors!.map(m=>({...physical(m),source:physical(m.source!)})) : undefined;
    const boxes=units.filter(u=>isMasked(u,privacy)).map(({box:b})=>({x:b.x-1,y:b.y-1,w:b.w+2,h:b.h+2}));
    for(const s of shapes){
      if(s.type==="image"||(s.type==="mosaic"&&s.path?.length)){setNotice(t("rec.mask"));return;}
      if(s.type==="solid"||s.type==="mosaic"||(s.type==="rect"&&s.style?.fill)){
        const b=normRect(s.x1,s.y1,s.x2,s.y2),pad=s.type==="rect"?s.style!.width/2:0;
        boxes.push(s.type==="solid"?{x:Math.floor(b.x)-1,y:Math.floor(b.y)-1,w:Math.ceil(b.w)+3,h:Math.ceil(b.h)+3}:
          {x:b.x-pad,y:b.y-pad,w:b.w+pad*2,h:b.h+pad*2});
      }
    }
    const masks=boxes.flatMap(b=>{
      const a=intersect(b,rect);if(!a)return [];
      return [{kind:"mask" as const,x:Math.max(0,Math.floor(a.x*sx)-x),y:Math.max(0,Math.floor(a.y*sy)-y),
        u:Math.min(box.w,Math.ceil((a.x+a.w)*sx)-x),v:Math.min(box.h,Math.ceil((a.y+a.h)*sy)-y)}];
    });
    try{
      const back=await canRecord(box,masks,joined);
      if(!back || sameRect(box,back)) return;
      const next={x:(back.x-origin.x)/sx,y:(back.y-origin.y)/sy,w:back.w/sx,h:back.h/sy};
      const target=screenAt(shot,next.x+next.w/2,next.y+next.h/2,true);
      if(target) setMonitor(target);
      setFloating(undefined);
      set({...state,rect:next});
    }
    catch(e){setNotice(t(String(e).includes("bounds")?"rec.bounds":"rec.helper"));}
  }
  // 快捷键只在首次框选结束后打开准备面板，返回编辑时不重复进入。
  const pendingRecord = useRef(recordAfterSelection);
  useEffect(() => {
    if (!pendingRecord.current || !canRecord || moving) return;
    pendingRecord.current = false;
    void record();
  }, [canRecord, moving]);
  // 选区贴顶时隐私条放到底部；整窗选区上下都占满，就留在顶部。
  const pillAtBottom = !!rect && rect.y < area.y + 110 && rect.y + rect.h < area.y + area.h - 70;
  const bar = rect && !moving ? floating ?? toolbarPos(rect,area) : null;
  const up=bar && (bar.top+140>area.y+area.h || (bar.up && bar.top>area.y+100));
  const radius = state.rounded ? state.radius ?? 12 : 0;
  const scrollPanel = rect && sel && (shot.sourceFull
    ? inside(area,sel.x,sel.y) && inside(area,sel.x+sel.w,sel.y+sel.h) && scrollPosition(sel,area)
    : scrollPosition(sel,area) ?? shot.monitors?.map(m => scrollPosition(sel,m)).find(Boolean));
  const canScroll = !!rect && !shapes.length && !mark.text && !shot.long && !shot.external && !writing && !translation &&
    (!shot.desktop || !!(liveDesktop && window.desktopCapture?.scroll && scrollPanel && rect.w>=24 && rect.h>=48 && intersect(rect,area)));
  const ui = shiftPoint({x:0,y:0},shot.sourceFull ? monitor : undefined,true);
  // 提示和工具栏按拼接图排版，接收鼠标的表面仍覆盖原始系统桌面。
  const bounds = shot.sourceFull ? shot.full : offset;
  const origin = sel && shot.sourceFull ? shiftPoint(sel,screenAt(shot,sel.x,sel.y,true),true) : sel;

  const outline = <>
      {outlined.map(({id,box:b}) => <div key={id} className="pointer-events-none absolute border border-dashed border-yellow-400"
        style={{ left:b.x,top:b.y,width:b.w,height:b.h }}/>) }
      <div className="pointer-events-none absolute" style={{ left:sel?.x ?? 0, top:sel?.y ?? 0, width:sel?.w ?? 0, height:sel?.h ?? 0,
        borderRadius:radius, outline:sel ? "2px " + (rect ? "solid " : "dashed ") + ACCENT : undefined,
        boxShadow: (state.shadow ? "0 4px "+pad+"px #0008, " : "") + "0 0 0 20000px #0008" }}/>
      {rect && !scrolling && !draft && [...handlesOf(rect,shot.monitors), ...handles(writing ? undefined : preview ?? selected)].map(([x,y],i) => <span key={i} data-capture-handle={i}
        className="pointer-events-none absolute h-2.5 w-2.5 border-2 border-white bg-[#0a84ff]"
        style={{left:x-5,top:y-5,borderRadius:i<8 || (selected?.type === "arrow" && i===9) ? "50%" : 1}}/>)}
  </>;
  return (
    <div ref={root} data-capture-editor tabIndex={-1} className="fixed inset-0 z-[9990] select-none bg-[#101114] outline-none" style={{ cursor, left: offset.x, top: offset.y, width: offset.w, height: offset.h, visibility: hidden ? "hidden" : undefined }}>
      {pending && <div className={scrolling ? "absolute inset-0 z-10 cursor-default" : "absolute inset-0 z-30 cursor-progress"}
        onContextMenu={e => { e.preventDefault(); if (scrolling) stopScroll("back"); }}/>}
      <div ref={background} style={{ width:source.w, height:source.h }}/>
      {hasLayers && <canvas ref={canvasRef} width={source.w*dpr} height={source.h*dpr} className="pointer-events-none absolute left-0 top-0"
        style={{ width:source.w, height:source.h, clipPath: rect && !shot.sourceFull ?
          `inset(${rect.y}px ${vw-rect.x-rect.w}px ${vh-rect.y-rect.h}px ${rect.x}px round ${radius}px)` : undefined }}/>}
      {shot.sourceFull ? shot.monitors!.map((m,i) => <div key={i} className="pointer-events-none absolute overflow-hidden"
        style={{left:m.source!.x,top:m.source!.y,width:m.w,height:m.h}}>
        <div className="absolute" style={{left:-m.x,top:-m.y}}>{outline}</div>
      </div>) : outline}
      <div style={shot.sourceFull ? {position:"absolute",left:ui.x,top:ui.y,width:bounds.w,height:bounds.h} : {display:"contents"}}>
      <div className="absolute inset-0" data-capture-surface style={shot.sourceFull ? {left:-ui.x,top:-ui.y,width:offset.w,height:offset.h} : undefined}
        onPointerLeave={() => { stopLookup(); if (!drag.current) showPoint(); setHoverLabel(undefined); }}
        onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); e.stopPropagation(); if (e.dataTransfer.files[0]) void perform(e.dataTransfer.files[0]); }}
        onWheel={wheel}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => { if (drag.current && drag.current.kind !== "edit") set(drag.current.start); drag.current = null; setDraft(null); setMoving(false); }}
        onDoubleClick={e => {
          const {x,y} = pointer(e);
          const index = hitAt(x,y), s = shapes[index];
          if (s?.type === "num" || s?.type === "text") {
            selectShape(index);
            setWriting(s);
          } else if (!s && rect && !tool && inside(rect,x,y) && !unitAt(clickable,x,y)) {
            void perform(feedback || copyOnly || doubleClick === "insert" ? "confirm" : doubleClick);
          }
        }}
        onContextMenu={e => {
          e.preventDefault();
          if (!rect) return onCancel();
          const {x,y} = pointer(e);
          if ((tool || active !== undefined) && inside(rect,x,y)) {
            const hit=hitAt(x,y);
            if (hit >= 0 && hit !== active) selectShape(hit);
            else setActive(undefined);
            return;
          }
          if (effect) return setEffect(undefined);
          // 框外右键只收起选框，重新框选时保留原位置的标注和当前工具。
          setActive(undefined);
          set({ ...state,selected:false });
          setHoverUnit(null); setCursorEdge(""); setHover(null); setFloating(undefined);
        }}
      />
      {sel && origin && !scrolling && (
        <div className="pointer-events-none absolute rounded-apple-sm bg-black/90 px-2 py-1 font-mono text-[13px] text-white"
          style={{ left: clamp(sel.x, area.x+4,area.x+area.w-262), top: Math.max(area.y+4, sel.y - 31) }}>
          {Math.round(origin.x*sx)+(shot.origin?.x ?? 0)}, {Math.round(origin.y*sy)+(shot.origin?.y ?? 0)} · {" "}
          {rect ? width : Math.round(sel.w * (shot.desktop || state.native ? sx : 1))} × {rect ? height : Math.round(sel.h * (shot.desktop || state.native ? sy : 1))} px
        </div>
      )}
      {!translation && !scrolling && !pending && !moving && !draft && !clearing && ocr === undefined && area.w>=430 && area.h>=330 &&
        <div ref={hints} data-capture-hints className="pointer-events-none absolute rounded-lg border border-white/15 bg-black/85 px-3 py-2 text-[13px] leading-6 text-white"
          style={{left:area.x+12,top:rect && rect.x<area.x+370 && rect.y+rect.h>area.y+area.h-146 && rect.y>area.y+170 ? area.y+60 : undefined,
            bottom:bounds.h-area.y-area.h+12,height:"fit-content",maxWidth:area.w-24}}>
          <Hints selected={!!rect} windowOnly={hasWindows ? windowOnly : undefined} tool={tool} writing={!!writing} browse={!!onBrowse && !shot.long} areas={!!areas?.length && !shot.long} clear={!!onClearHistory} style={style}/>
        </div>}
      {!translation && !scrolling && (units.length > 0 || maskedCount > 0 || shot.desktop) && (
        <PrivacyPill privacy={privacy} units={units} masked={maskedCount} onToggle={group => change({ privacy: toggleGroup(privacy, units, group) })} onHover={setHoverGroup}
          style={{ left: center.left, maxWidth: area.w-12, top: area.y + (pillAtBottom ? area.h-60 : 20) }} />
      )}
      {hoverUnit && (
        <div className="pointer-events-none absolute rounded-apple-sm bg-black/80 px-1.5 py-0.5 text-[11px] text-white/90"
          style={{ left: Math.min(hoverUnit.x+14, area.x+area.w-108), top: Math.min(hoverUnit.y+16,area.y+area.h-36) }}>
          {hoverUnit.unit.group === "detected" && smart ? t(isMasked(hoverUnit.unit,privacy) ? "unmaskLine" : "maskLine") :
            isMasked(hoverUnit.unit, privacy) ? translate("capture:show") : translate("capture:hide")}
        </div>
      )}
      {rect && selected?.type === "num" && !writing && !draft && !moving && <div data-number className="absolute text-xs text-white"
        style={{ left:selected.x,top:selected.y }}>
        <div className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 border border-white" style={{width:style.size*2+6,height:style.size*2+6}}/>
        {([[-1,-1,"+","increment"],[-1,0,"−","decrement"],[-1,1,"↗","arrow"],[1,-1,"×","deleteObject"],[1,1,"A","text"]] as const).map(([x,y,label,action]) =>
            <button key={action} title={t(action)} className="absolute h-5 w-5 rounded border border-white bg-blue-600 hover:bg-blue-500"
              style={{left:x*(style.size+7)-10,top:y*(style.size+7)-10,background:label === "×" ? "#d33" : undefined}}
              onClick={() => {
                if (label === "×") remove(active!);
                else if (label === "A") setWriting(selected);
                else if (label === "↗") numberChange({tip:selected.tip ? undefined : [Math.min(vw,selected.x+style.size*4),selected.y]});
                else numberChange({n:clamp(selected.n+(label === "+" ? 1 : -1),1,9999)});
              }}>{label}</button>)}
      </div>}
      {rect && !draft && !moving && (label || (hoverLabel && shapes.includes(hoverLabel))) && <Label label={(label ?? hoverLabel)!} hover={!label}
        editing={!!writing} caret={caret.current} update={updateLabel} commit={commitText} wheel={wheel}
        remove={() => { if (active !== undefined) remove(active); caret.current=undefined; setWriting(undefined); }} />}
      {!translation && rect && bar && !scrolling && <div data-capture-effects className="absolute flex flex-col gap-1 rounded-apple border border-white/10 bg-[#1b1c20]/95 p-1 shadow-apple-dark-lg" style={sidePosition(rect,area,bar.top)}>
          <ToolButton title={t("lock")} active={lock} onClick={() => setLock(!lock)}><Lock size={15}/></ToolButton>
          <ToolButton title={t("rounded")} active={state.rounded} onClick={() => { setTool(null); setEffect(state.rounded ? undefined : "radius"); updateEffect({ rounded: !state.rounded }); }}><Radius size={15}/></ToolButton>
          <ToolButton title={t("shadow")} active={state.shadow} onClick={() => { setTool(null); setEffect(state.shadow ? undefined : "strength"); updateEffect({ shadow: !state.shadow }); }}><Blend size={15}/></ToolButton>
      </div>}
      {rect && bar && !scrolling && (
        <div className="absolute flex max-w-[calc(100vw-8px)] items-center gap-0.5 rounded-apple border border-white/10 bg-[#1b1c20]/95 p-1 shadow-apple-dark-lg backdrop-blur-apple [&_svg]:shrink-0"
          data-capture-tools style={{ right: bounds.w-bar.right, top: bar.top, maxWidth: area.w-8, zIndex:translation?20:undefined }}>
          {textMenu ? <div className="absolute z-10 flex w-44 flex-col gap-1 rounded-lg bg-[#1b1c20] p-2 text-sm text-white shadow-xl"
            style={{left:Math.min(104,area.w-190),top:up ? undefined : 44,bottom:up ? 44 : undefined}}>
            {(["text","watermark"] as const).map(id=><button key={id} className="flex justify-between rounded px-2 py-1 hover:bg-white/15"
              onClick={()=>{if(tool!==id) choose(id);else setTextMenu(false);}}>{t(id)}<kbd>{id==="text" ? "Shift+8" : "Shift+-"}</kbd></button>)}
          </div> : (tool || effect) && <div data-capture-options className="absolute right-0 flex w-max items-center gap-2 overflow-x-auto whitespace-nowrap rounded-apple border border-white/10 bg-[#1b1c20]/95 px-3 py-2 text-xs text-white shadow-lg [&>*]:shrink-0"
            onMouseDown={e => {
              // 色块间隙和面板边缘也属于编辑区，失焦会把后续改动只应用到下一段。
              if (writing && !(e.target as Element).closest("input,select")) e.preventDefault();
            }}
            onClick={e => { if (writing && (e.target as Element).closest("button,input[type=range]")) focusLabel(); }}
            onChange={e => { if (writing && (e.target as Element).matches("select,input[type=color]")) focusLabel(); }}
            onKeyDown={e => {
              if (!writing || e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
              e.preventDefault();
              focusLabel();
            }}
            onBlur={e => { if (writing && !(e.relatedTarget instanceof Element && e.relatedTarget.closest("[data-label],[data-capture-options]"))) commitText(); }}
            style={{ top: up ? undefined : 44, bottom: up ? 44 : undefined, maxWidth: bar.right-area.x-4 }}>
            {tool==="watermark" && <>
              <input autoFocus type="text" maxLength={128} aria-label={t("watermark")} placeholder={t("watermark")} className="w-28 rounded bg-white/10 px-2 py-1"
                value={mark.text} onChange={e=>change({watermark:{...mark,text:e.target.value}})}/>
              <select aria-label={t("markPosition")} className="rounded bg-[#30333a] p-1" value={mark.position}
                onChange={e=>{
                  const position = positions[e.target.selectedIndex];
                  remember("watermark", { position });
                  change({watermark:{...mark,position}});
                }}>
                {positions.map(p=><option value={p} key={p}>{t("mark_"+p)}</option>)}
              </select>
            </>}
            {tool && <Options tool={tool} value={style} next={nextNumber} color={color}
              setColor={tint => updateTool({}, tint)} update={updateTool} />}
            {tool === "mosaic" && <>
              <button onClick={() => choose("solid")}>{t("solid")}</button>
              <label><input type="checkbox" checked={smart} onChange={e => {
                remember("mosaic", { smart:e.target.checked });
                setSmart(e.target.checked);
                if (e.target.checked) detectIfNeeded();
              }}/> {t("smart")}</label>
              {smart && <>
                <label><input type="checkbox" checked={sync} onChange={e => {
                  remember("mosaic", { sync:e.target.checked });
                  setSync(e.target.checked);
                }}/> {t("sync")}</label>
                <ToolButton title={t("detect")} onClick={() => perform("detect")}><ShieldCheck size={15}/></ToolButton>
              </>}
            </>}
            {tool && <ToolButton title={t("clear")} disabled={!shapes.length && !mark.text} onClick={() => setClearing(true)}><Trash2 size={15}/></ToolButton>}
            {effect && <label className="flex items-center gap-2">{t(effect === "radius" ? "opt_radius" : "strength")}
              <input type="range" min={1} max={effect === "radius" ? 120 : 48} value={state[effect] ?? (effect === "radius" ? 12 : 8)}
                onChange={e => updateEffect({ [effect]: e.target.valueAsNumber })} />{state[effect] ?? (effect === "radius" ? 12 : 8)}</label>}
          </div>}
          <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto [&>*]:shrink-0">
          <ToolButton title={t("move")} style={{cursor:"grab"}} onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const top = clamp(bar.top+e.movementY,area.y+4,area.y+area.h-44);
            const right = clamp(bar.right+e.movementX,area.x+e.currentTarget.closest<HTMLElement>("[data-capture-tools]")!.offsetWidth+4,area.x+area.w-4);
            setFloating({ top, right, up:top+100 >= area.y+area.h });
          }}><GripVertical size={15}/></ToolButton>
          {TOOLS.filter(item => item.id !== "solid").map(item => (
            <React.Fragment key={item.id}>
              {item.id === "text" && tool === "watermark" ? <ToolButton active title={t("watermark")+" Shift+-"} onClick={()=>choose("watermark")}><Droplet size={16}/></ToolButton> :
                <ToolButton active={tool === item.id} title={item.label+"  "+item.key+(item.digit ? " · Shift+"+item.digit : "")} onClick={() => choose(item.id)}>
                  <item.icon className="h-4 w-4" />
                </ToolButton>}
              {item.id === "text" && <button title={t("text")+" / "+t("watermark")} className="-ml-1 text-white/75" aria-expanded={textMenu} onClick={()=>{setTranslation(undefined);setTextMenu(!textMenu);}}><ChevronDown size={13}/></button>}
            </React.Fragment>
          ))}
          <Divider />
          <ToolButton title={t("undo")} disabled={!past.current.length} onClick={() => undo()}><Undo2 size={15}/></ToolButton>
          <Divider />
          <ToolButton title={t("long")+"  L"} disabled={!canScroll} onClick={() => perform("long")}><ScrollText size={15}/></ToolButton>
          {canRecord&&<ToolButton title={t("rec.title")+"  G"} onClick={record}><Video size={15}/></ToolButton>}
          <ToolButton title={t("ocr")+" · "+t("copyText")+" Shift+C"} onClick={() => perform("copyText")}><ScanText size={15}/></ToolButton>
          <button className="-ml-1 text-white/75 hover:text-white" title={t("previewText")} onClick={() => perform("ocr")}><ChevronDown size={13}/></button>
          <ToolButton active={!!translation} style={{width:"auto",gap:4,padding:"0 6px"}} aria-label={t(translation ? "exitTranslation" : "translate")} aria-keyshortcuts={translation ? "Escape" : "Control+Q"} title={translation?t("exitTranslation"):t("translate")+"  Ctrl+Q · "+t("translatePrivacy")} onClick={() => perform("translate")}><Languages size={16}/><span className="whitespace-nowrap text-xs">{t(translation ? "exitTranslation" : "translateShort")}</span></ToolButton>
          {onFeedback && <ToolButton title={t("convertToFeedback")} aria-label={t("feedback")} onClick={() => perform("feedback")}><MessageSquareText size={16}/></ToolButton>}
          <ToolButton title={t("pin")+"  Ctrl+T"} onClick={() => perform("pin")}><Pin size={15}/></ToolButton>
          {hdr.control}
          <ToolButton title={t("save")} onClick={() => perform("save")}><Download size={15}/></ToolButton>
          </div>
          <Divider />
          <ToolButton title={translate("capture:escape")} onClick={onCancel}><X className="h-4 w-4" /></ToolButton>
          <ToolButton title={t("copy")} onClick={() => perform("copy")}><Copy size={15}/></ToolButton>
          {!copyOnly && (
            <button onClick={() => perform("confirm")} title="Enter"
              className="ml-0.5 inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-apple-sm bg-[var(--cf-accent)] px-2.5 text-xs font-apple-medium text-white hover:bg-[var(--cf-accent-hover)]">
              <Check className="h-3.5 w-3.5" />{confirmLabel}
            </button>
          )}
        </div>
      )}
      {scrolling && scrollPanel && <ScrollToolbar view={scrolling} panel={scrollPanel} reselect={reselect}
        saving={savingScroll} notice={notice}
        move={target => scrollControls.current.move?.(target)} scale={{x:sx,y:sy}}
        resume={() => setReselect(false)} stop={stopScroll} command={action => scrollControls.current.command?.(action)} />}
      {clearing && <div className="absolute inset-0 z-20 bg-black/40" onClick={() => setClearing(false)}>
        <div role="alertdialog" data-cf-focus-quiet="true" className="absolute -translate-x-1/2 -translate-y-1/2 rounded-apple bg-[#1b1c20] p-4 text-sm text-white shadow-lg" style={center}>
          <p>{t(clearing === "history" ? "clearHistoryConfirm" : "clearConfirm")}</p><div className="mt-4 flex justify-end gap-4">
            <button autoFocus onClick={() => setClearing(false)}>{t("cancel")}</button>
            <button className="rounded bg-red-600 px-3 py-1" onClick={() => {
              setClearing(false);
              if (clearing === "history") {
                void onClearHistory?.().then(() => setNotice(t("historyCleared")),() => setNotice(t("storageError")));
                return;
              }
              past.current = []; future.current = []; setActive(undefined);
              set({ ...state, shapes: [], watermark:state.watermark && { ...mark, text:"" }, nextNumber:1 });
            }}>{t(clearing === "history" ? "clearNow" : "clear")}</button>
          </div>
        </div>
      </div>}
      {!scrolling && (notice || busy || (shot.external && !translation)) && <div role="status" style={center} className="pointer-events-none absolute left-1/2 top-1/2 z-40 -translate-x-1/2 rounded-apple bg-black/80 px-3 py-1 text-xs text-white">{busy ? t("busy") : notice || t("external")}</div>}
      {translation && rect && bar && <Translation ref={translated} source={translation} action={perform} close={()=>setTranslation(undefined)}
        selection={{area,bar:{...bar,up:!!up},rect:{x:rect.x-pad/sx,y:rect.y-pad/sy,w:rect.w+2*pad/sx,h:rect.h+2*pad/sy}}}/>}
      {ocr !== undefined && <div style={center} className="absolute left-1/2 top-1/2 flex w-80 -translate-x-1/2 -translate-y-1/2 flex-col gap-2 rounded-apple bg-[var(--cf-panel-bg)] p-4 shadow-xl">
        <textarea autoFocus rows={9} value={ocr} onChange={e => setOcr(e.target.value)} className="select-text bg-transparent text-sm" />
        <button onClick={() => navigator.clipboard.writeText(ocr)}>{t("copyText")}</button>
        <button onClick={() => setOcr(undefined)}>{t("done")}</button>
      </div>}
      </div>
      <Lens {...{ lens, base, sx, sy, rgb, area }} shot={shot} origin={relative ? rect ?? hover : null} />
    </div>
  );
}
/** 用键帽和说明分列，按当前工具显示实际可用的操作。 */
function Hints({selected,windowOnly,tool,writing,browse,areas,clear,style}: {selected:boolean;windowOnly?:boolean;tool:Tool|null;writing:boolean;browse:boolean;areas:boolean;clear:boolean;style:Style}) {
  const { t }=useTranslation("capture");
  const wheel=t("wheel");
  const rows:string[][]=[];
  if (!selected) {
    rows.push([t("clickDrag"),"select"],[wheel,"hoverLevel"]);
    if (windowOnly!==undefined) rows.push(["Tab",windowOnly ? "detectElements" : "windowOnly"]);
    if (browse) rows.push([", / .","browse"]);
    if (areas) rows.push(["R / Shift+R","browseAreas"]);
    if (clear) rows.push(["Ctrl+Shift+Delete","clearHistory"]);
    rows.push(["Esc","exitCapture"]);
  } else if (writing) rows.push(["Enter","newLine"],["Esc / Ctrl+Enter","finishText"],[wheel,"wheelSize"]);
  else if (!tool) rows.push(["↑ ↓ ← →","moveArea"],["Ctrl / Alt + ↑ ↓ ← →","resizeArea"],[wheel,"growArea"],["Ctrl+T","pin"],["Ctrl+Q","translate"],["Shift+C","copyText"]);
  else {
    if (tool === "num") rows.push([t("clickDrag"),"drawNumber"],[t("captionButton"),"captionHint"]);
    if (tool === "text") rows.push(["T / Shift+8","text"],[t("text"),"editHint"]);
    if (tool === "mosaic") rows.push([style.brush ? "Ctrl + "+wheel : wheel,"adjustBlock"]);
    if (tool !== "solid" && (tool !== "mosaic" || style.brush)) rows.push([wheel,tool === "text" || tool === "num" || tool === "watermark" ? "wheelSize" : "wheelStroke"]);
    if (tool !== "solid" && tool !== "mosaic" && !(tool === "rect" && style.fill)) rows.push(["Ctrl + "+wheel,"opacity"]);
    if (tool === "rect" || tool === "pen" || tool === "arrow") rows.push(["Shift","holdShift"]);
    rows.push([t("rightClick"),"backArea"]);
  }
  return <div className="grid grid-cols-[auto_auto] items-center gap-x-3 gap-y-1">
    {rows.map(([key,name]) => <React.Fragment key={name}>
      <kbd className="justify-self-end rounded bg-white/95 px-1.5 font-sans text-xs font-semibold leading-5 text-black">{key}</kbd>
      <span>{t(name)}</span>
    </React.Fragment>)}
  </div>;
}

/** 顶部隐私条：每类一个开关，悬停时在画面上框出对应内容。 */
function PrivacyPill({ privacy, units, masked, onToggle, onHover, style }: {
  privacy: Privacy; units: Unit[]; masked: number; onToggle: (g: Group) => void; onHover: (g: Group | null) => void; style: React.CSSProperties;
}) {
  return (
    <div className="absolute left-1/2 flex max-w-[98vw] overflow-x-auto -translate-x-1/2 items-center gap-1 rounded-full border border-white/10 bg-[#1b1c20]/95 py-1 pl-3 pr-1 text-xs shadow-apple-dark-lg backdrop-blur-apple"
      style={style} onPointerDown={e => e.stopPropagation()} onMouseLeave={() => onHover(null)}>
      <ShieldCheck className={`h-3.5 w-3.5 ${masked ? "text-[#32d74b]" : "text-white/40"}`} />
      <span className="mr-1 whitespace-nowrap text-white/70">{masked ? translate("capture:masked", { count: masked }) : translate("capture:none")}</span>
      {GROUPS.filter(g => units.some(u => u.group === g.id)).map(g => {
        const list = units.filter(u => u.group === g.id);
        const n = list.filter(u => isMasked(u, privacy)).length;
        const state = n === 0 ? "off" : n === list.length ? "on" : "part";
        return (
          <button key={g.id} onClick={() => onToggle(g.id)} onMouseEnter={() => onHover(g.id)}
            title={state !== "on" ? translate("capture:mask") : translate("capture:reveal")}
            className={`inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 transition-colors ${state === "off" ? "text-white/45 hover:bg-white/10 hover:text-white/80" : "bg-white/10 text-white/90 hover:bg-white/15"}`}>
            {state === "off" ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            {g.label}{state === "part" && <span className="text-white/45">{n}/{list.length}</span>}
          </button>
        );
      })}
      {units.length > 0 && <span className="hidden xl:block ml-1 mr-2 whitespace-nowrap text-[11px] text-white/35">{translate("capture:single")}</span>}
    </div>
  );
}

/** 标注工具栏里的图标按钮。 */
function ToolButton({ active, children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button {...rest}
      className={`inline-flex h-7 w-7 items-center justify-center rounded-apple-sm transition-colors disabled:opacity-35 ${active ? "bg-[var(--cf-accent)]/20 text-[#4da3ff]" : "text-white/75 hover:bg-white/10 hover:text-white"}`}>
      {children}
    </button>
  );
}

/** 工具栏中的竖向分隔线。 */
function Divider() {
  return <div className="mx-1 h-4 w-px bg-white/15" />;
}

/** 工具栏优先放在选区右下方，放不下就放上方，再不行贴在选区内部底边。 */
function toolbarPos(r: Rect, area: Rect) {
  const bottom = area.y + area.h;
  const below = r.y+r.h+8;
  const top = clamp(below+92 < bottom ? below : r.y-96 >= area.y ? r.y-48 : r.y+r.h-48, area.y+4, bottom-44);
  return { top, up: top+92 >= bottom || top < r.y, right: clamp(r.x+r.w, Math.min(area.x+720, area.x+area.w-4), area.x+area.w-4) };
}

/** 圆角、比例和阴影跟随选区右侧；贴边时切换到左侧或选区内。 */
function sidePosition(r: Rect, area: Rect, bar: number) {
  const end = area.x + area.w;
  const left = r.x+r.w+48 <= end ? r.x+r.w+8 : r.x-48 >= area.x ? r.x-48 : end-48;
  const top = clamp(r.y, area.y+4,area.y+area.h-110);
  return { left, top: top < bar+44 && top+110 > bar ? (bar > area.y+116 ? bar-114 : bar+48) : top };
}

/** 剪刀朝向要保留的边，横纵两轴共用同一套图形。 */
function TrimIcon({angle}: {angle:number}) {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{transform:"rotate("+angle+"deg)"}}>
    <path d="M3 15v5h18v-5M9 8l8 7M15 8l-8 7"/><circle cx="7" cy="6" r="2.5"/><circle cx="17" cy="6" r="2.5"/>
  </svg>;
}

/** 主栏、裁剪浮层和独立预览都避开真正穿透的选区。 */
function ScrollToolbar({view, panel, command, stop, reselect, resume, move, scale, saving, notice}: {
  saving: boolean; notice: string;
  view: ScrollPreview; panel: NonNullable<ReturnType<typeof scrollPosition>>; command: (action: ScrollCommand) => void;
  stop: (action: ScrollAction) => void; reselect: boolean; resume: () => void; move: (r:Rect) => void; scale: Point;
}) {
  const {t} = useTranslation("capture");
  const [menu, setMenu] = useState<"crop" | "axis">();
  const [floating,setFloating] = useState<Rect>();
  const [anchor,setAnchor] = useState<Point>();
  const drag = useRef<{point:Point; start:Rect; moved:boolean}>();
  const thumb = useRef<HTMLDivElement>(null);
  const {horizontal, auto, reverse, missed, rect} = view;
  const {area,slots} = panel;
  const bar = (floating && fitScrollBox(slots,floating)) || panel.bar;
  const side = bar.h>bar.w;
  const confirm = reselect || menu === "axis";
  const crop = !saving && !confirm && menu === "crop";
  const {popup,preview} = scrollWindows(panel,bar,view,crop ? anchor : undefined);
  const Previous = horizontal ? ArrowLeft : ArrowUp, Next = horizontal ? ArrowRight : ArrowDown;
  const direction = horizontal ? -90 : 0;
  const status = t(missed ? "scrollMissed" : auto ? "scrollInside" : "scrolling");
  useLayoutEffect(() => {
    if (view.preview) thumb.current?.replaceChildren(view.preview);
  }, [view.preview,!!preview]);
  useEffect(() => { if (saving) setMenu(undefined); }, [saving]);
  useEffect(() => {
    if (!crop) return;
    /** 点击菜单以外的工具时收起浮层，保留这次点击。 */
    function dismiss(e: PointerEvent) {
      if (!(e.target as Element).closest("[data-scroll-crop]")) setMenu(undefined);
    }
    window.addEventListener("pointerdown",dismiss,true);
    return () => window.removeEventListener("pointerdown",dismiss,true);
  }, [crop]);
  /** 切换轴会以当前画面重新开始，有拼接内容时先确认。 */
  function switchAxis() {
    if (view.position || view.remaining) {
      if (auto) command("auto");
      setMenu("axis");
    } else { setMenu(undefined); command("axis"); }
  }
  /** 控制器按物理像素移动，避免缩放取整改变选区宽高。 */
  function slide(e: React.PointerEvent<HTMLButtonElement>) {
    const d = drag.current;
    if (!d || !e.currentTarget.hasPointerCapture(e.pointerId) || !intersect(area,d.start)) return;
    const axis = horizontal ? "x" : "y", size = horizontal ? "w" : "h";
    const delta = (horizontal ? e.clientX : e.clientY)-d.point[axis];
    if (!d.moved && Math.abs(delta)<3) return;
    d.moved = true;
    const k = scale[axis], start = d.start[axis];
    const shift = clamp(Math.round(delta*k),Math.ceil((area[axis]-start)*k),Math.floor((area[axis]+area[size]-start-rect[size])*k));
    const next = {...d.start,[axis]:start+shift/k};
    if (pixelBox(next,scale.x,scale.y)[size]===pixelBox(rect,scale.x,scale.y)[size] && scrollPosition(next,area)) move(next);
  }
  const surface = "absolute z-40 flex cursor-default items-center justify-evenly rounded-apple border border-white/10 bg-[#1b1c20] text-xs text-white shadow-apple-dark-lg";
  const start = t(horizontal ? "trimLeft" : "trimTop"), end = t(horizontal ? "trimRight" : "trimBottom");
  return <>
    {preview && <div data-scroll-preview role="img" aria-label={t("long")} ref={thumb}
      className="pointer-events-none absolute z-20 bg-[#1b1c20] shadow-apple-dark-lg outline outline-1 outline-[#0a84ff] [&>canvas]:h-full [&>canvas]:w-full"
      style={{left:preview.x,top:preview.y,width:preview.w,height:preview.h}}/>}
    <div data-scroll-capture role="toolbar" aria-label={t("long")} aria-busy={saving} style={{left:bar.x,top:bar.y,width:bar.w,height:bar.h}}
      className={surface+" p-1 "+(side ? "flex-col" : "")}
      onContextMenu={e => {e.preventDefault(); stop("back");}}>
      {saving ? <div role="status" className={"flex items-center gap-2 "+(side ? "flex-col" : "")}>
        <Download size={16}/><span>{t("scrollSaving")}</span>
        <span data-scroll-size className="whitespace-nowrap tabular-nums text-white/75">{view.w} × {view.h} px</span>
      </div> : <>
      {confirm ? <div role="alertdialog" className="flex min-h-0 flex-wrap items-center justify-center gap-2 overflow-auto">
        <span>{t(reselect ? "scrollReselect" : "scrollRestart")}</span>
        <button className="rounded bg-white/10 px-2 py-1" onClick={() => {setMenu(undefined); resume();}}>{t("cancel")}</button>
        <button className="rounded bg-red-600 px-2 py-1" onClick={() => {setMenu(undefined); if (reselect) stop("back"); else command("axis");}}>{t(reselect ? "scrollBack" : "scrollSwitch")}</button>
      </div> : <>
        <div className="flex items-center gap-1">
          <button title={t("move")} className="cursor-grab text-white/50 hover:text-white active:cursor-grabbing"
            onPointerDown={e => {e.currentTarget.setPointerCapture(e.pointerId);drag.current={point:{x:e.clientX,y:e.clientY},start:bar,moved:false};}}
            onPointerMove={e => {
              const d=drag.current;
              if (d && e.currentTarget.hasPointerCapture(e.pointerId)) setFloating(fitScrollBox(slots,{...d.start,x:d.start.x+e.clientX-d.point.x,y:d.start.y+e.clientY-d.point.y}));
            }}><GripVertical size={16}/></button>
          <span data-scroll-size title={status} className="whitespace-nowrap text-[11px] tabular-nums text-white/75">{view.w} × {view.h} px</span>
        </div>
        <div className="flex items-center">
          <ToolButton title={t("scrollSwitch")+" · "+t("scrollDrag")} style={{cursor:horizontal ? "ew-resize" : "ns-resize"}}
            onPointerDown={e => {e.currentTarget.setPointerCapture(e.pointerId);drag.current={point:{x:e.clientX,y:e.clientY},start:rect,moved:false};}}
            onPointerMove={slide} onClick={e => {if (!e.detail || !drag.current?.moved) switchAxis();}}>
            {horizontal ? <MoveHorizontal size={17}/> : <MoveVertical size={17}/>}
          </ToolButton>
          {!side && <Divider/>}
          <select className="h-6 w-[94px] rounded-full bg-white/10 px-2" aria-label={t("direction")} value={horizontal ? "horizontal" : "vertical"} onChange={switchAxis}>
            <option value="vertical">{t("scrollVertical")}</option><option value="horizontal">{t("scrollHorizontal")}</option>
          </select>
        </div>
        <div className="flex items-center">
          <ToolButton title={t(horizontal ? "scrollLeft" : "up")} active={reverse} onClick={() => command("previous")}><Previous size={15}/></ToolButton>
          <ToolButton title={t(auto ? "scrollPause" : "scrollPlay")+"  A"} active={auto} aria-pressed={auto} onClick={() => command("auto")}>
            {auto ? <Pause size={16}/> : <CircleArrowDown size={18} style={{transform:"rotate("+(direction+(reverse ? 180 : 0))+"deg)"}}/>}
          </ToolButton>
          <ToolButton title={t(horizontal ? "scrollRight" : "down")} active={!reverse} onClick={() => command("next")}><Next size={15}/></ToolButton>
          <ToolButton data-scroll-crop title={t("crop")} aria-expanded={crop} active={crop} onClick={e => {
            const b=e.currentTarget.getBoundingClientRect(), parent=e.currentTarget.closest('[role="toolbar"]')!.getBoundingClientRect();
            setAnchor({x:bar.x+b.x-parent.x+b.width/2,y:bar.y+b.y-parent.y+b.height/2});
            setMenu(crop ? undefined : "crop");
          }}><Scissors size={17}/></ToolButton>
        </div>
        <div className="flex">
          <ToolButton title={t("edit")+"  E"} onClick={() => stop("edit")}><PenLine size={16}/></ToolButton>
          <ToolButton title={t("copyText")+"  Shift+C"} onClick={() => stop("copyText")}><ScanText size={16}/></ToolButton>
          <ToolButton title={t("pin")+"  Ctrl+T"} onClick={() => stop("pin")}><Pin size={16}/></ToolButton>
          <ToolButton title={t("save")} onClick={() => stop("save")}><Download size={16}/></ToolButton>
        </div>
        {!side && <Divider/>}
      </>}
      <div className="flex shrink-0 items-center gap-0.5">
        <button className="flex h-7 w-7 items-center justify-center rounded-apple-sm hover:bg-red-500/70" title={t("exitCapture")} aria-label={t("escape")} onClick={() => stop("cancel")}><X size={17}/></button>
        <button className="flex h-7 w-8 items-center justify-center rounded-apple-sm bg-[#0a72df] hover:bg-[#0a84ff]" title={t("copy")} aria-label={t("copy")} onClick={() => stop("copy")}><Copy size={16}/></button>
      </div>
      {crop && anchor && <div data-scroll-crop role="group" aria-label={t("crop")} className={surface+" flex-wrap px-2"}
        style={{left:popup ? popup.x-bar.x-1 : 0,top:popup ? popup.y-bar.y-1 : 0,width:popup?.w ?? (side ? 134 : 210),height:popup?.h ?? (side ? 74 : 40)}}>
        <ToolButton title={start+"  J"} aria-label={start} disabled={missed || !view.position} onClick={() => command("trimStart")}><TrimIcon angle={direction}/></ToolButton>
        <ToolButton title={end+"  K"} aria-label={end} disabled={missed || !view.remaining} onClick={() => command("trimEnd")}><TrimIcon angle={direction+180}/></ToolButton>
        {popup?.h===40 && <Divider/>}
        <label className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap px-1" title={t("scrollCropHint")}><input type="checkbox" checked={view.autoCrop} onChange={() => command("autoCrop")}/>{t("scrollAutoCrop")}</label>
        {popup && anchor.x>popup.x && anchor.x<popup.x+popup.w && <span className="pointer-events-none absolute h-2 w-2 rotate-45 bg-[#1b1c20]" style={{left:anchor.x-popup.x-5,top:popup.y<bar.y ? popup.h-5 : -4}}/>}
      </div>}
      <div role="status" className={"pointer-events-none absolute w-max rounded-md bg-black/85 px-2 py-1 text-[11px] "+(crop && side ? "sr-only " : "")+(notice || missed || view.conflicts?.length ? "text-amber-300" : "text-white/80")}
        style={{left:0,maxWidth:side ? bar.w : 210,...((side || bar.y>=rect.y+rect.h) && bar.y+bar.h+50<area.y+area.h ? {top:bar.h+4} : {bottom:bar.h+4})}}>
        {notice || status}{!!view.conflicts?.length && <> · {t("scrollConflict")} {view.conflicts.join(", ")}</>}
      </div>
      </>}
    </div>
  </>;
}

type LensProps = { point: { x: number; y: number }; base: HTMLCanvasElement; sx: number; sy: number; rgb: boolean };
/** 从已遮挡的底图读颜色。 */
function sample(base: HTMLCanvasElement, p: LensProps["point"], sx: number, sy: number, rgb: boolean) {
  const data = base.getContext("2d")!.getImageData(Math.floor(p.x * sx), Math.floor(p.y * sy), 1, 1).data;
  const values = Array.from(data.slice(0, 3));
  return rgb ? "rgb(" + values.join(",") + ")" : "#" + values.map(v => v.toString(16).padStart(2,"0")).join("");
}
/** 避开光标显示像素网格。 */
function Lens({ lens, base, sx, sy, rgb, origin, area, shot }: Omit<LensProps,"point"> & { lens: React.MutableRefObject<((p?: Point) => void) | undefined>; origin: Rect | null; area: Rect; shot: Capture["shot"] }) {
  const [point,setPoint] = useState<Point>();
  lens.current = setPoint;
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!point) return;
    const ctx = ref.current!.getContext("2d")!;
    ctx.clearRect(0,0,120,72);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(base, Math.floor(point.x * sx) - 7, Math.floor(point.y * sy) - 4, 15, 9, 0, 0, 120, 72);
    ctx.strokeStyle = ACCENT;
    ctx.strokeRect(56, 32, 8, 8);
  });
  if (!point) return null;
  const screen = screenAt(shot,point.x,point.y);
  area = screen?.source ?? screen ?? area;
  const desktop = shot.origin;
  if (origin) origin = { ...origin,...shiftPoint(origin,screen,true) };
  const tint = sample(base, point, sx, sy, rgb);
  return <div className="pointer-events-none absolute w-[212px] rounded-lg border border-white/30 bg-black/95 p-2 text-[13px] leading-5 text-white"
    style={{ left: point.x > area.x+area.w-236 ? point.x-228 : point.x+16, top:point.y > area.y+area.h-268 ? point.y-258 : point.y+16 }}>
    <canvas ref={ref} width={120} height={72} className="w-full border border-white/60" style={{imageRendering:"pixelated"}}/>
    <div className="mt-1 text-center font-mono text-sm text-green-300">{origin ? "Δ" : ""}{Math.floor((point.x - (origin?.x ?? 0)) * sx) + (origin ? 0 : desktop?.x ?? 0)}, {Math.floor((point.y - (origin?.y ?? 0)) * sy) + (origin ? 0 : desktop?.y ?? 0)}</div>
    <div className="mb-1 flex items-center justify-center gap-2 font-mono text-sm"><span className="h-4 w-4 border" style={{backgroundColor:tint}}/>{tint}</div>
    {[["Shift","lensShift"],["C","lensCopy"],["P","lensPosition"]].map(([key,name]) => <div key={key} className="flex items-center gap-2">
      <kbd className="w-10 rounded bg-white/20 text-center font-sans text-xs font-bold">{key}</kbd>{translate("capture:"+name)}
    </div>)}
  </div>;
}
