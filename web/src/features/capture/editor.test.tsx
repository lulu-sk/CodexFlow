// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_CAPTURE } from "../../../../electron/captureSettings";
import { Editor } from "./editor";
import { Pinned } from "./pinned";
import { showDesktop } from "./desktop";
import Session from "./session";
import * as captureImage from "./image";
import { defaultPrivacy } from "./privacy";
import { readMarkOptions } from "./preferences";
import { stitch } from "./scroll";
import { desktopScroll } from "./desktop-scroll";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));

it("长截图取帧卡住也能退出，保存期间保留预览，取消或失败后继续同一次拼接", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.useFakeTimers();
  const host = document.createElement("div"), root = createRoot(host);
  const full = { x:0,y:0,w:800,h:600 }, rect = { x:60,y:90,w:240,h:160 };
  const bitmap = Object.assign(document.createElement("canvas"),{width:800,height:600,close:vi.fn()});
  const initial = { shot:{bitmap,full,regions:[],units:[],desktop:true},rect,shapes:[],native:true,rounded:false,shadow:false,privacy:defaultPrivacy("input",DEFAULT_CAPTURE) };
  const aperture = vi.fn(), strip = vi.fn(() => new Promise(()=>{})), cancel=vi.fn(), copy=vi.fn(), save=vi.fn().mockResolvedValue(false);
  const pin = vi.fn(), ocr = vi.fn().mockResolvedValue("长图文字"), writeText = vi.fn();
  const onScrollShortcut = vi.fn(), unsubscribe = vi.fn();
  onScrollShortcut.mockReturnValue(unsubscribe);
  let cancelSave!: () => void;
  const savePng = vi.fn(async (encode:()=>Promise<Uint8Array>) => {
    await encode();
    return new Promise<boolean>(resolve => { cancelSave=() => resolve(false); });
  });
  vi.stubGlobal("desktopCapture",{scroll:true,aperture,strip,onScrollShortcut,savePng});
  vi.stubGlobal("host",{capture:{copy,save,ocr}});
  vi.stubGlobal("navigator",{clipboard:{writeText}});
  const cropBitmap = vi.fn(async (_canvas:OffscreenCanvas,_x:number,_y:number,width:number,height:number) => ({width,height,close:vi.fn()}));
  vi.stubGlobal("createImageBitmap",cropBitmap);
  const ctx = { clearRect:vi.fn(),drawImage:vi.fn(),strokeRect:vi.fn(),getImageData:()=>({data:new Uint8ClampedArray(rect.w*rect.h*4)}) };
  vi.stubGlobal("OffscreenCanvas",class {
    width = rect.w;
    height = rect.h;
    getContext = () => ctx;
    transferToImageBitmap = () => ({width:rect.w,height:rect.h,close:vi.fn()});
  });
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype,"toDataURL").mockReturnValue("data:image/png;base64,AA==");
  const encode = vi.spyOn(captureImage,"encode").mockResolvedValue(Object.assign(new Blob(),{arrayBuffer:async()=>new ArrayBuffer(1)}));
  /** 同时覆盖工具栏和键盘入口。 */
  const key = (key:string,ctrlKey=false) => window.dispatchEvent(new KeyboardEvent("keydown",{key,ctrlKey}));
  try {
    await act(async () => root.render(<Editor initial={initial} liveDesktop selectedInitially feedback={false} onCancel={cancel} onConfirm={vi.fn()} onPin={pin}/>));
    await act(async () => { key("l"); await vi.advanceTimersByTimeAsync(160); });
    expect(strip).toHaveBeenCalledOnce();
    expect(host.querySelector("[data-scroll-preview] canvas")).toBeTruthy();
    const crop = host.querySelector<HTMLButtonElement>('[data-scroll-capture] [title="crop"]')!;
    await act(async () => { crop.click(); });
    expect(crop.getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[role="group"] [aria-label="trimTop"]')).toBeTruthy();
    expect(host.querySelector('[data-scroll-capture] [title="save"]')).toBeTruthy();
    await act(async () => { crop.click(); });
    await act(async () => { key("a"); });
    expect(host.querySelector('[data-scroll-capture] [title^="scrollPause"]')).toBeTruthy();
    await act(async () => { onScrollShortcut.mock.calls[0][0]("auto"); });
    expect(host.querySelector('[data-scroll-capture] [title^="scrollPlay"]')).toBeTruthy();
    expect(host.querySelector(".cursor-progress")).toBeNull();
    await act(async () => { host.querySelector("[data-capture-editor] .cursor-default")!.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true})); });
    expect(cancel).not.toHaveBeenCalled();
    expect(host.querySelector("[data-capture-tools]")).toBeTruthy();
    await act(async () => { key("l"); await vi.advanceTimersByTimeAsync(160); key("Escape"); });
    expect(cancel).toHaveBeenCalledOnce();
    expect(aperture.mock.calls).toEqual([[rect],[],[rect],[]]);
    await act(async () => { key("l"); });
    const preview = host.querySelector("[data-scroll-preview] canvas");
    await act(async () => { key("a"); });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-scroll-capture] [title="save"]')!.click();
      key("c",true);
    });
    expect(savePng).toHaveBeenCalledOnce();
    expect(cropBitmap).toHaveBeenCalledWith(expect.any(OffscreenCanvas),0,0,rect.w,rect.h);
    expect(save).not.toHaveBeenCalled();
    expect(host.querySelector("[data-capture-tools]")).toBeNull();
    expect(host.querySelector("[data-scroll-capture] button")).toBeNull();
    expect(host.querySelector("[data-scroll-capture] [role=status]")?.textContent).toContain("scrollSaving");
    expect(host.querySelector("[data-scroll-preview] canvas")).toBe(preview);
    expect(host.contains(bitmap)).toBe(true);
    await act(async () => { cancelSave(); });
    expect(host.querySelector("[data-capture-tools]")).toBeNull();
    expect(host.querySelector('[data-scroll-capture] [title^="scrollPlay"]')).toBeTruthy();
    expect(host.querySelector("[data-scroll-preview] canvas")).toBe(preview);
    expect(copy).not.toHaveBeenCalled();
    const result = encode.mock.calls[0][0];
    expect(result.shot.long).toBe(true);
    expect(result.shot.bitmap.close).toHaveBeenCalledOnce();
    savePng.mockRejectedValueOnce(Error("write"));
    await act(async () => { key("s",true); });
    expect(host.querySelector("[data-scroll-capture] [role=status]")?.textContent).toContain("scrollSaveFailed");
    expect(host.querySelector("[data-scroll-preview] canvas")).toBe(preview);
    expect(aperture).toHaveBeenCalledTimes(5);
    await act(async () => { key("c",true); });
    expect(encode.mock.calls[1][0].shot.long).toBe(true);
    expect(copy).toHaveBeenCalledOnce();
    // 撤销长图回到原选区，检查下层窗口获得焦点时传过来的操作。
    await act(async () => { key("z",true); });
    await act(async () => { key("l"); });
    const shortcut = onScrollShortcut.mock.calls[0][0];
    await act(async () => { shortcut("reselect"); });
    expect(host.querySelector("[role=alertdialog]")).toBeTruthy();
    await act(async () => { host.querySelector<HTMLButtonElement>("[role=alertdialog] button:last-child")!.click(); });
    expect(host.querySelector("[data-capture-tools]")).toBeTruthy();
    await act(async () => { key("l"); });
    await act(async () => { shortcut("pin"); shortcut("save"); });
    expect(pin).toHaveBeenCalledOnce();
    expect(pin.mock.calls[0][1].shot.long).toBe(true);
    expect(savePng).toHaveBeenCalledTimes(2);
    await act(async () => { key("z",true); });
    await act(async () => { key("l"); });
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown",{key:"C",shiftKey:true})); });
    expect(ocr).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("长图文字");
    expect(copy).toHaveBeenCalledOnce();
    act(() => root.render(null));
    expect(unsubscribe).toHaveBeenCalledOnce();
  } finally {
    act(()=>root.unmount());vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});

it("连续小步滚动不等静止帧，慢取图不排队，超过 120 帧仍拼接且到底自动停", async () => {
  vi.useFakeTimers();
  // 让滚轮节流与模拟取图使用同一个时钟。
  vi.spyOn(performance,"now").mockImplementation(()=>Date.now());
  const rect = { x:0,y:0,w:32,h:80 };
  const bitmap = Object.assign(document.createElement("canvas"),{width:rect.w,height:rect.h,close:vi.fn()});
  const controls = { auto:true, reverse:false, autoCrop:false };
  const controller = new AbortController();
  let offset = 0, height = 0, running = 0, peak = 0;
  /** 每行中间一个像素标记原文位置。 */
  function pixels() {
    const data = new Uint8Array(rect.w*rect.h*4);
    for (let i=0; i<rect.h; i++) data[4*(i*rect.w+10)+1] = offset+i;
    return data;
  }
  const ctx = { clearRect:vi.fn(),drawImage:vi.fn(),strokeRect:vi.fn(),getImageData:()=>({data:pixels()}) };
  const wheel = vi.fn().mockResolvedValue(true);
  const strip = vi.fn(async () => {
    peak = Math.max(peak,++running);
    await new Promise(resolve=>setTimeout(resolve,80));
    running--;
    offset = Math.min(125,offset+1);
    return { area:rect,pixels:pixels() };
  });
  vi.stubGlobal("desktopCapture",{ scroll:true,aperture:vi.fn(),wheel,strip });
  vi.stubGlobal("OffscreenCanvas",class {
    constructor(public width:number,public height:number) {}
    getContext = () => ctx;
    transferToImageBitmap = () => bitmap;
  });
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(captureImage,"decodePixels").mockResolvedValue(bitmap as unknown as ImageBitmap);
  try {
    const result = desktopScroll({ shot:{bitmap,full:rect,regions:[],units:[]},rect,shapes:[],native:true,rounded:false,shadow:false,
      privacy:defaultPrivacy("input",DEFAULT_CAPTURE) },rect,view=>{ height=view.h; },controller.signal,controls,vi.fn());
    await vi.advanceTimersByTimeAsync(1000);
    expect(wheel.mock.calls.length).toBeGreaterThan(3);
    expect(strip.mock.calls.length).toBeGreaterThanOrEqual(11);
    await vi.advanceTimersByTimeAsync(11000);
    expect(peak).toBe(1);
    expect(height).toBe(205);
    expect(controls.auto).toBe(false);
    controller.abort("cancel");
    expect(await result).toBeUndefined();
  } finally {
    controller.abort("cancel");vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});

it("反馈长截图取消时恢复原滚动位置和模态框，迟到的画面立即释放", async () => {
  const dialog = document.createElement("dialog"), panel = document.createElement("div");
  dialog.open = true;
  dialog.close = () => { dialog.open = false; };
  dialog.showModal = () => { dialog.open = true; };
  panel.dataset.captureGroup = "history";
  panel.style.overflowY = "auto";
  Object.defineProperties(panel,{scrollHeight:{value:320},clientHeight:{value:160}});
  panel.scrollTop=160;
  panel.scrollTo = vi.fn(options => { panel.scrollTop=options.top; });
  panel.getBoundingClientRect = () => new DOMRect(0,0,240,160);
  const hit = document.elementsFromPoint;
  document.elementsFromPoint = () => dialog.open ? [dialog] : [panel];
  const controller = new AbortController(), close = vi.fn();
  const rect={x:0,y:0,w:240,h:160};
  const bitmap=Object.assign(document.createElement("canvas"),{width:240,height:160,close});
  vi.stubGlobal("OffscreenCanvas",class { getContext = () => ({}); });
  vi.spyOn(captureImage,"nextPaint").mockResolvedValue();
  let deliver!: (frame: ImageBitmap) => void;
  const read = vi.spyOn(captureImage,"readFrame").mockImplementation(()=>new Promise(resolve=>{deliver=resolve;}));
  try {
    const result = stitch({shot:{full:rect,bitmap,regions:[],units:[]},rect,shapes:[],native:true,rounded:false,shadow:false,
      privacy:defaultPrivacy("feedback",DEFAULT_CAPTURE)},controller.signal,dialog);
    await vi.waitFor(()=>expect(read).toHaveBeenCalledOnce());
    expect(dialog.open).toBe(true);
    expect(panel.scrollTop).toBe(0);
    controller.abort("cancel");
    await expect(result).rejects.toBe("cancel");
    expect(panel.scrollTop).toBe(160);
    deliver({close} as unknown as ImageBitmap);
    await Promise.resolve();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    document.elementsFromPoint=hit;vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});

it("取消后新截图共享标注颜色与透明度，分别记忆工具样式，不继承序号和水印正文", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const full = { x:0, y:0, w:800, h:600 };
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({
    clearRect:vi.fn(), drawImage:vi.fn(), strokeRect:vi.fn(), setTransform:vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(captureImage, "drawLayers").mockImplementation(() => {});
  /** 独立挂载另一张底图，避免复用组件状态。 */
  function open(index: number) {
    const bitmap = Object.assign(document.createElement("canvas"), { width:800, height:600, close:vi.fn() });
    act(() => root.render(<Editor key={index} initial={{ shot:{bitmap,full,regions:[],units:[],desktop:true}, rect:full,
      privacy:defaultPrivacy("input",DEFAULT_CAPTURE), shapes:[], native:true, shadow:false, rounded:false }}
      selectedInitially feedback={false} onCancel={vi.fn()} onConfirm={vi.fn()} onPin={vi.fn()}/>));
  }
  /** 快捷键与点击工具栏使用同一入口。 */
  function choose(key: string) {
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key, code:key === "-" ? "Minus" : "", shiftKey:key === "-" })); });
  }
  /** 通过原生输入事件修改选项。 */
  function field(type: string, value?: string) {
    const input = host.querySelector<HTMLInputElement>("[data-capture-options] input[type="+type+"]")!;
    if (value !== undefined) act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,value);
      input.dispatchEvent(new Event("input", {bubbles:true}));
    });
    return input.value;
  }
  try {
    open(1);
    choose("r"); field("number", "11"); field("color", "#135790"); field("range", "67");
    choose("p"); field("number", "8");
    choose("s"); field("color", "#123456");
    choose("n"); field("number", "9");
    choose("-"); field("text", "只留在本图"); field("number", "28"); field("color", "#765432");
    act(() => host.querySelector<HTMLButtonElement>('[title="clear"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('[role="alertdialog"] button:last-child')!.click());
    expect(field("text")).toBe(""); expect(field("color")).toBe("#765432");
    field("text", "只留在本图");
    choose("Escape");
    expect(localStorage.getItem("capture.mark")).not.toContain("只留在本图");
    open(2);
    choose("p"); expect(field("color")).toBe("#135790"); expect(field("number")).toBe("8");
    choose("r"); expect(field("number")).toBe("11"); expect(field("range")).toBe("67");
    choose("s"); expect(field("color")).toBe("#123456");
    choose("n"); expect(field("number")).toBe("1");
    choose("-"); expect(field("text")).toBe(""); expect(field("number")).toBe("28"); expect(field("color")).toBe("#765432");
    localStorage.setItem("capture.mark", JSON.stringify({"rect.width":-5,"text.font":"unknown","text.bold":false,"common.color":"red"}));
    expect(readMarkOptions()).toMatchObject({color:"#ff453a",styles:{rect:{width:3},text:{font:"Microsoft YaHei",bold:false}}});
    localStorage.setItem("capture.mark", "{");
    expect(readMarkOptions().styles.text?.bold).toBe(true);
  } finally {
    act(() => root.unmount());
    localStorage.removeItem("capture.mark");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("回看收起选区的旧图保留原效果，切换阴影不覆盖新图的强度", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div"), root=createRoot(host);
  const full={ x:0,y:0,w:600,h:400 };
  const bitmap=Object.assign(document.createElement("canvas"),{width:600,height:400,close:vi.fn()});
  const confirm=vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({ clearRect:vi.fn(),drawImage:vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(captureImage,"encode").mockResolvedValue(new Blob());
  try {
    localStorage.setItem("capture.mark", JSON.stringify({"effects.strength":24}));
    act(() => root.render(<Editor initial={{ shot:{bitmap,full,regions:[],units:[],desktop:true},rect:full,
      privacy:defaultPrivacy("input",DEFAULT_CAPTURE),shapes:[],native:true,shadow:false,rounded:true,radius:32,strength:8 }}
      selectedInitially={false} feedback={false} onConfirm={confirm} onPin={vi.fn()} onCancel={vi.fn()}/>));
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown",{key:"a",ctrlKey:true})); });
    act(() => host.querySelector<HTMLButtonElement>('[title="shadow"]')!.click());
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter"})); });
    expect(confirm.mock.calls[0][0]).toMatchObject({rounded:true,radius:32,shadow:true,strength:8});
    expect(readMarkOptions().effects).toMatchObject({rounded:false,shadow:true,strength:24});
  } finally {
    act(()=>root.unmount());localStorage.removeItem("capture.mark");vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});

it("贴图原位首帧保留物理尺寸，合并同帧滚轮，拖边沿用当前比例", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div"),root=createRoot(host);
  vi.stubGlobal("devicePixelRatio",1.5);
  const pin=vi.fn(async (name:string) => name==="init" ? {png:new Uint8Array(),initial:1,group:1,title:"",size:{w:1864,h:797}} : {x:.5,y:.5,w:240,h:120});
  vi.stubGlobal("capturePin",pin);
  vi.stubGlobal("URL",class extends URL { static createObjectURL=()=>"blob:pin"; static revokeObjectURL=vi.fn(); });
  vi.useFakeTimers();
  try {
    await act(async () => root.render(<Pinned/>));
    const frame=host.querySelector("[data-pin]")!.parentElement!;
    expect(parseFloat(frame.style.width)*1.5).toBeCloseTo(1864);
    expect(parseFloat(frame.style.height)*1.5).toBeCloseTo(797);
    vi.stubGlobal("devicePixelRatio",1);
    act(() => { window.dispatchEvent(new Event("resize")); });
    expect(frame.style.width).toBe("1864px");
    act(() => {
      for (let i=0;i<2;i++) frame.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:-1}));
    });
    expect(frame.style.width).toBe("1864px");
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(pin).toHaveBeenCalledTimes(2);
    expect(frame.style.width).toBe("240px");
    expect(host.textContent).toContain("120%");
    frame.getBoundingClientRect=()=>new DOMRect(0,0,240,120);
    const handle=host.querySelector<HTMLElement>('[style*="cursor: e-resize"]')!;
    handle.setPointerCapture=vi.fn();
    act(() => {
      handle.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,screenX:240}));
      handle.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,screenX:260}));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(pin).toHaveBeenLastCalledWith("wheel",{edge:"e",scale:expect.closeTo(1.3)});
    expect(host.textContent).not.toContain("%");
  } finally {
    act(()=>root.unmount());vi.useRealTimers();vi.unstubAllGlobals();
  }
});

it("输入文字时拖边移动，拖角缩放仅在松手时记忆字号，取消不写入", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("OffscreenCanvas",class { getContext = () => ({measureText:() => ({width:16})}); });
  const host=document.createElement("div"), root=createRoot(host);
  const full={ x:0,y:0,w:600,h:400 };
  const bitmap=Object.assign(document.createElement("canvas"),{width:600,height:400,close:vi.fn()});
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({ clearRect:vi.fn(),drawImage:vi.fn(),setTransform:vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(captureImage,"drawLayers").mockImplementation(() => {});
  /** 逐帧送入移动和松手事件，确保两次事件之间完成渲染。 */
  function pointer(target:HTMLElement,type:string,x:number) {
    target.setPointerCapture=vi.fn();
    act(() => { target.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:x,clientY:100,pointerId:1})); });
  }
  try {
    act(() => root.render(<Editor initial={{ shot:{bitmap,full,regions:[],units:[],desktop:true},rect:full,
      privacy:defaultPrivacy("input",DEFAULT_CAPTURE),shapes:[],native:true,shadow:false,rounded:false }}
      selectedInitially feedback={false} onConfirm={vi.fn()} onPin={vi.fn()} onCancel={vi.fn()}/>));
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown",{key:"t"})); });
    pointer(host.querySelector("[data-capture-surface]")!,"pointerdown",100);
    const border=host.querySelector<HTMLElement>("[data-label-border]")!;
    const left=parseFloat(border.parentElement!.style.left);
    pointer(border,"pointerdown",100);
    pointer(border,"pointermove",130);
    expect(parseFloat(border.parentElement!.style.left)).toBe(left+30);
    pointer(border,"pointercancel",130);
    expect(parseFloat(border.parentElement!.style.left)).toBe(left);
    pointer(border,"pointerdown",100);
    pointer(border,"pointerup",120);
    expect(parseFloat(border.parentElement!.style.left)).toBe(left+20);
    expect(host.querySelector("[data-label] textarea")).toBeTruthy();
    const handle=host.querySelector<HTMLElement>('[title="scaleText"]')!;
    for (const end of ["pointercancel","pointerup"]) {
      pointer(handle,"pointerdown",100);
      pointer(handle,"pointermove",155);
      expect(localStorage.getItem("capture.mark")).toBeNull();
      pointer(handle,end,155);
      if (end === "pointercancel") expect(localStorage.getItem("capture.mark")).toBeNull();
    }
    expect(readMarkOptions().styles.text?.size).toBeGreaterThan(16);
    const input=host.querySelector<HTMLTextAreaElement>("[data-label] textarea")!;
    act(()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input,"abcd");
      input.dispatchEvent(new Event("input",{bubbles:true}));
    });
    act(()=>{input.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));});
    const surface=host.querySelector<HTMLElement>("[data-capture-surface]")!;
    pointer(surface,"pointerdown",120);
    pointer(surface,"pointermove",180);
    pointer(surface,"pointerup",180);
    const edit=host.querySelector<HTMLTextAreaElement>("[data-label] textarea")!;
    expect([edit.selectionStart,edit.selectionEnd]).toEqual([0,4]);
    expect(parseFloat(edit.parentElement!.style.left)).toBe(left+20);
  } finally {
    act(()=>root.unmount());localStorage.removeItem("capture.mark");vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});

it("选区用 Ctrl+Q 翻译，转反馈只预览成图，不重截、不插入、不自动发送", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const full = { x:0, y:0, w:640, h:480 };
  const settings = { ...DEFAULT_CAPTURE, historyLimit: 0 as const };
  const canvas = Object.assign(document.createElement("canvas"), { id:"desktop-freeze", width:640, height:480 });
  document.body.append(canvas);
  const finish = vi.fn(), submit = vi.fn(), frame = vi.fn(), selectWords = vi.fn().mockResolvedValue([]);
  const bytes = Uint8Array.of(1,2,3);
  const blob = Object.assign(new Blob(), { arrayBuffer: async () => bytes.buffer });
  vi.stubGlobal("desktopCapture", { ready:vi.fn(), finish, init: async () => ({
    // 无法确认的窗口及其子控件仍可选取，但不能据此移除终端的隐私遮挡。
    area:full, owner:full, regions:[{...full,h:400},{...full,window:true,uncertain:true}], displays:[full], front:2, pixels:[], count:0,
    layout:{ full, units:[{ id:"terminal:0", group:"terminal", box:full }], settings, copyOnly:true,
      dialog:{ x:0, y:0, w:640, h:240 } },
  }) });
  vi.stubGlobal("host", { capture:{ submit, frame, selectWords, translationLocales:async () => ["en"], info:async () => ({ enabled:true }) } });
  vi.stubGlobal("ImageData", class {});
  const bitmap = { width:640, height:480, close:vi.fn() } as unknown as ImageBitmap;
  vi.stubGlobal("createImageBitmap", async () => bitmap);
  const encode = vi.spyOn(captureImage, "encode").mockResolvedValue(blob);
  vi.spyOn(captureImage, "decode").mockResolvedValue(bitmap);
  vi.spyOn(captureImage, "compose").mockReturnValue({ transferToImageBitmap:vi.fn() } as unknown as OffscreenCanvas);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ transferFromImageBitmap:vi.fn(), clearRect:vi.fn(), drawImage:vi.fn() } as unknown as CanvasRenderingContext2D);
  // jsdom 没有实现原生弹窗的打开和关闭。
  const dialog = HTMLDialogElement.prototype;
  dialog.showModal = function () { this.open = true; };
  dialog.close = function () { this.open = false; };
  /** 只派发编辑器收到的组合键。 */
  const press = (key:string, options:KeyboardEventInit = {}) => act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey:true, ...options }));
  });
  try {
    await act(async () => showDesktop(root));
    expect(host.querySelector("[data-capture-hints]")?.textContent).toContain("windowOnly");
    await press("q");
    await press("a");
    await press("q", { repeat:true });
    await press("q", { shiftKey:true });
    await press("q", { isComposing:true });
    expect(encode).not.toHaveBeenCalled();
    expect(host.querySelector('[title*="Ctrl+Q"]')).toBeTruthy();
    await press("q");
    expect(selectWords).toHaveBeenCalledWith(bytes);
    expect(host.querySelector("[data-translation-view]")).toBeTruthy();
    await press("Escape", { ctrlKey:false });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="feedback"]')!.click());
    const panel = expect.objectContaining({ group:"terminal", box:{ x:0, y:240, w:640, h:240 } });
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({ feedback:[panel], pin:false, png:bytes }));
    const desktop = vi.fn().mockResolvedValue(finish.mock.calls[0][0]);
    const close = vi.fn();
    await act(async () => root.render(<Session dismiss={vi.fn()} request={{ mode:"input", desktop, focus:null, waitForMenu:false }}
      settings={settings} current={() => undefined} close={close} onPin={vi.fn()} />));
    expect(desktop).toHaveBeenCalledOnce();
    expect(host.querySelector("dialog[data-feedback][open] canvas")).toBeTruthy();
    expect(captureImage.compose).toHaveBeenCalledWith(expect.objectContaining({
      privacy:defaultPrivacy("feedback",settings), shot:expect.objectContaining({ units:[panel] }),
    }));
    expect(frame).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    Reflect.deleteProperty(dialog, "showModal");
    Reflect.deleteProperty(dialog, "close");
    canvas.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("选框历史只复用坐标，R 和 Shift+R 连续翻选，清除全屏历史必须确认", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div"), root=createRoot(host);
  const full={ x:0,y:0,w:600,h:400 };
  const areas=[{x:100,y:50,w:250,h:200},{x:20,y:10,w:300,h:100}];
  const bitmap=Object.assign(document.createElement("canvas"),{width:600,height:400,close:vi.fn()});
  const confirm=vi.fn(), clear=vi.fn().mockResolvedValue(undefined);
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({ clearRect:vi.fn(),drawImage:vi.fn(),strokeRect:vi.fn() } as unknown as CanvasRenderingContext2D);
  vi.spyOn(captureImage,"encode").mockResolvedValue(new Blob());
  /** 直接向截图编辑器发送历史快捷键。 */
  const key=(key:string,ctrlKey=false,shiftKey=false) => act(async()=>{window.dispatchEvent(new KeyboardEvent("keydown",{key,ctrlKey,shiftKey}));});
  try {
    act(() => root.render(<Editor initial={{ shot:{bitmap,full,regions:[],units:[],desktop:true},rect:full,privacy:defaultPrivacy("input",DEFAULT_CAPTURE),shapes:[],native:true,shadow:false,rounded:false }}
      areas={areas} feedback={false} onClearHistory={clear} onConfirm={confirm} onPin={vi.fn()} onCancel={vi.fn()}/>));
    await key("Delete",true,true);
    expect(clear).not.toHaveBeenCalled();
    await key("Escape");
    await key("Delete",true,true);
    await act(async()=>host.querySelector<HTMLButtonElement>('[role="alertdialog"] button:last-child')!.click());
    expect(clear).toHaveBeenCalledOnce();
    await key("r"); await key("r"); await key("Enter");
    expect(confirm.mock.calls[0][0].rect).toEqual(areas[1]);
    await key("r",false,true); await key("Enter");
    expect(confirm.mock.calls[1][0].rect).toEqual(areas[0]);
  } finally {
    act(()=>root.unmount());vi.restoreAllMocks();vi.unstubAllGlobals();
  }
});

it.each([
  [undefined, false, false, 1, 1],
  ["insert", false, false, 1, 0],
  ["copy", false, false, 0, 1],
  ["insert", true, false, 0, 1],
  [undefined, false, true, 1, 0],
] as const)("双击选区动作 %s，仅复制模式 %s，反馈 %s", async (doubleClick, copyOnly, feedback, inserts, copies) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const full = { x:0, y:0, w:600, h:400 };
  const bitmap = Object.assign(document.createElement("canvas"), { width:600, height:400, close:vi.fn() });
  const copy = vi.fn(), confirm = vi.fn(), cancel = vi.fn();
  vi.stubGlobal("host", { capture: { copy } });
  const blob = Object.assign(new Blob(), { arrayBuffer: vi.fn().mockResolvedValue(Uint8Array.of(1,2,3).buffer) });
  const encode = vi.spyOn(captureImage, "encode").mockResolvedValue(blob);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect:vi.fn(), drawImage:vi.fn(), strokeRect:vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  try {
    act(() => root.render(<Editor initial={{ shot:{ bitmap,full,regions:[],units:[],desktop:true },
      rect:full, privacy:defaultPrivacy("input",DEFAULT_CAPTURE), shapes:[], native:true, shadow:false, rounded:false }}
      selectedInitially doubleClick={doubleClick} copyOnly={copyOnly} feedback={feedback} onCancel={cancel} onConfirm={confirm} onPin={vi.fn()}/>));
    const surface = host.querySelector<HTMLElement>("[data-capture-surface]")!;
    /** 在选区中间双击，避开工具栏和控制点。 */
    const click = () => act(async () => { surface.dispatchEvent(new MouseEvent("dblclick", { bubbles:true, clientX:300, clientY:200 })); });
    if (inserts && copies) {
      copy.mockRejectedValueOnce(new Error("busy"));
      await click();
      expect(host.textContent).toContain("copyFailed");
      expect(confirm).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      vi.clearAllMocks();
    }
    await click();
    expect(encode).toHaveBeenCalledTimes(feedback ? 0 : 1);
    expect(confirm).toHaveBeenCalledTimes(inserts);
    expect(copy).toHaveBeenCalledTimes(copies);
    if (copies) expect(copy).toHaveBeenCalledWith(Uint8Array.of(1,2,3));
    if (inserts && !feedback) expect(confirm).toHaveBeenCalledWith(expect.anything(), blob);
    expect(cancel).toHaveBeenCalledTimes(1 - inserts);
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("双屏混合缩放下，首次悬停、移回和直接单击都选中前方小窗，忽略后方迟到的结果", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div"), root=createRoot(host);
  const area={x:0,y:0,w:3840,h:1080}, left={...area,w:1920,scaleFactor:1.25};
  const win={x:2064,y:224,w:440,h:290,window:true}, back={x:1960,y:24,w:1510,h:1025,window:true};
  const pointer={x:2251,y:355};
  const canvas=Object.assign(document.createElement("canvas"),{id:"desktop-freeze",width:area.w,height:area.h});
  document.body.append(canvas);
  vi.stubGlobal("innerWidth",area.w/left.scaleFactor);
  vi.stubGlobal("innerHeight",area.h/left.scaleFactor);
  vi.stubGlobal("ImageData",class {});
  vi.stubGlobal("createImageBitmap",async ()=>canvas);
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({clearRect:vi.fn(),drawImage:vi.fn(),strokeRect:vi.fn(),
    getImageData:()=>({data:[0,0,0,255]})} as unknown as CanvasRenderingContext2D);
  let resolve!:(box:typeof back)=>void;
  const element=vi.fn().mockResolvedValue(undefined).mockResolvedValueOnce(undefined).mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
  vi.stubGlobal("desktopCapture",{ready:vi.fn(),element,init:async ()=>({area,owner:left,pointer,regions:[win,back],front:2,
    displays:[left,{...left,x:1920,scaleFactor:1.5}],pixels:[],count:0,layout:{full:left,units:[],settings:DEFAULT_CAPTURE}})});
  try {
    await act(async ()=>showDesktop(root));
    const surface=host.querySelector<HTMLElement>("[data-capture-surface]")!;
    surface.setPointerCapture=vi.fn();
    /** 传入截图层坐标，系统指针和窗口边界使用物理像素。 */
    function send(type:string,x=pointer.x) {
      act(()=>{surface.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:Math.round(x/left.scaleFactor),clientY:pointer.y/left.scaleFactor,pointerId:1}));});
    }
    const expected=/^2064, 224 · +440 × 290 px$/;
    expect(surface.nextElementSibling?.textContent).toMatch(expected);
    await act(async ()=>{await vi.advanceTimersByTimeAsync(125);});
    expect(element).toHaveBeenCalledWith(pointer);
    send("pointermove",2900);
    expect(surface.nextElementSibling?.textContent).toContain("1510 × 1025");
    await act(async ()=>{await vi.advanceTimersByTimeAsync(125);});
    send("pointermove");
    await act(async ()=>{resolve({...back,x:2200,y:300,w:750,h:150});});
    await act(async ()=>{await vi.advanceTimersByTimeAsync(350);});
    expect(surface.nextElementSibling?.textContent).toMatch(expected);
    send("pointerdown");
    send("pointerup");
    expect(surface.nextElementSibling?.textContent).toMatch(expected);
  } finally {
    act(()=>root.unmount());canvas.remove();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();
  }
});

it("非全屏终端优先整窗，停稳后细分，滚轮、Tab 和手动拖选优先于异步结果", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host=document.createElement("div"), root=createRoot(host);
  const full={x:0,y:0,w:800,h:600}, win={x:50,y:60,w:500,h:400,window:true};
  const client={x:50,y:100,w:500,h:360};
  const bitmap=Object.assign(document.createElement("canvas"),{width:1200,height:900,close:vi.fn()});
  const button={x:150,y:165,w:120,h:60};
  const element=vi.fn().mockResolvedValue(button);
  vi.stubGlobal("desktopCapture",{element});
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({clearRect:vi.fn(),drawImage:vi.fn(),strokeRect:vi.fn(),
    getImageData:()=>({data:[0,0,0,255]})} as unknown as CanvasRenderingContext2D);
  try {
    act(()=>root.render(<Editor initial={{shot:{bitmap,full,regions:[client,win],units:[],desktop:true},rect:full,
      privacy:defaultPrivacy("input",DEFAULT_CAPTURE),shapes:[],native:true,shadow:false,rounded:false}}
      liveDesktop initialPointer={{x:110,y:120}} feedback={false} onCancel={vi.fn()} onConfirm={vi.fn()} onPin={vi.fn()}/>));
    const surface=host.querySelector<HTMLElement>("[data-capture-surface]")!;
    surface.setPointerCapture=vi.fn();
    /** 同一位置依次模拟轻微移动、单击和拖框。 */
    function pointer(type:string,clientX=110,clientY=120) {
      act(()=>{surface.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX,clientY,pointerId:1}));});
    }
    /** 悬停和确认都显示原始物理像素尺寸。 */
    function size() { return surface.nextElementSibling?.textContent; }
    /** 按键由编辑器的全局监听器接收。 */
    function tab() { act(()=>{window.dispatchEvent(new KeyboardEvent("keydown",{key:"Tab"}));}); }
    expect(size()).toContain("750 × 600");
    for (let x=100;x<=110;x++) pointer("pointermove",x);
    expect(element).not.toHaveBeenCalled();
    await act(async ()=>{await vi.advanceTimersByTimeAsync(125);});
    expect(element).toHaveBeenCalledOnce();
    expect(element).toHaveBeenCalledWith({x:165,y:180});
    expect(size()).toContain("120 × 60");
    act(()=>{surface.dispatchEvent(new WheelEvent("wheel",{bubbles:true,deltaY:-1,clientX:110,clientY:120}));});
    pointer("pointermove",111);
    expect(size()).toContain("750 × 540");
    tab();
    pointer("pointermove",140);
    await act(async ()=>{await vi.advanceTimersByTimeAsync(250);});
    expect(element).toHaveBeenCalledOnce();
    expect(size()).toContain("750 × 600");
    let finish!:(box:typeof button)=>void;
    element.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    tab();
    await act(async ()=>{await vi.advanceTimersByTimeAsync(125);});
    pointer("pointerdown",140);
    pointer("pointermove",340,320);
    await act(async ()=>{finish(button);});
    expect(size()).toContain("300 × 300");
    pointer("pointerup",340,320);
    expect(size()).toContain("300 × 300");
  } finally {
    act(()=>root.unmount());vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();
  }
});

it("跨屏松手时即使移动事件被合并，框选、调边和移动也以最终落点为准", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const full = { x:0, y:0, w:1200, h:1000 };
  const monitors = [{ x:300, y:0, w:800, h:400, scaleFactor:1.25 }, { ...full, y:400, h:600, scaleFactor:1.5 }];
  const bitmap = Object.assign(document.createElement("canvas"), { width:1800, height:1500, close:vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue({
    clearRect:vi.fn(), drawImage:vi.fn(), strokeRect:vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  // 底图只提供放大镜取色，禁止在拖动期间重绘。
  vi.spyOn(bitmap,"getContext").mockReturnValue({
    getImageData: () => ({ data:[0,0,0,255] }),
  } as unknown as CanvasRenderingContext2D);
  try {
    const panel = { x:20, y:440, w:300, h:200 };
    act(() => root.render(<Editor initial={{ shot:{ bitmap,full,monitors,regions:[panel,{...monitors[1]},...monitors],units:[],desktop:true },
      rect:full, privacy:defaultPrivacy("input",DEFAULT_CAPTURE), shapes:[], native:true, shadow:false, rounded:false }}
      feedback={false} onCancel={vi.fn()} onConfirm={vi.fn()} onPin={vi.fn()}/>));
    const surface = host.querySelector<HTMLElement>("[data-capture-surface]")!;
    surface.setPointerCapture = vi.fn();
    /** 只投递实际到达编辑器的指针事件。 */
    function pointer(type: string, clientX: number, clientY: number) {
      act(() => { surface.dispatchEvent(new PointerEvent(type,{ bubbles:true,clientX,clientY,pointerId:1 })); });
    }
    /** 默认读两个对角，也可以单独检查边框中点。 */
    function corners(indices = [0,4]) {
      return indices.map(i => {
        const { style } = host.querySelector<HTMLElement>(`[data-capture-handle="${i}"]`)!;
        return [parseFloat(style.left)+5,parseFloat(style.top)+5];
      });
    }
    pointer("pointermove",450,600);
    pointer("pointerdown",450,600);
    pointer("pointerup",750,300);
    expect(corners()).toEqual([[450,300],[750,600]]);
    pointer("pointerdown",750,300);
    pointer("pointermove",780,390);
    pointer("pointerup",800,450);
    expect(corners()).toEqual([[450,450],[800,600]]);
    pointer("pointerdown",600,500);
    pointer("pointerup",600,300);
    expect(corners()).toEqual([[450,250],[800,400]]);
    /** 收起选区，再从当前悬停范围开始。 */
    function reset() {
      act(() => { surface.dispatchEvent(new MouseEvent("contextmenu",{ bubbles:true,clientX:10,clientY:600 })); });
    }
    reset();
    pointer("pointermove",450,600);
    pointer("pointerdown",450,600);
    pointer("pointerup",451,601);
    expect(corners()).toEqual([[0,400],[1200,1000]]);
    expect(corners([3,7])).toEqual([[1200,700],[0,700]]);
    /** 通过编辑器的快捷键依次选择当前屏和全部屏幕。 */
    function selectAll() {
      act(() => { window.dispatchEvent(new KeyboardEvent("keydown",{key:"a",ctrlKey:true})); });
    }
    selectAll();
    expect(corners()).toEqual([[0,0],[1200,1000]]);
    expect(corners([3,7])).toEqual([[1200,700],[0,700]]);
    reset();
    pointer("pointermove",500,300);
    selectAll();
    expect(corners()).toEqual([[300,0],[1100,400]]);
    selectAll();
    expect(corners()).toEqual([[0,0],[1200,1000]]);
    reset();
    pointer("pointermove",450,600);
    act(() => { surface.dispatchEvent(new WheelEvent("wheel",{ bubbles:true,deltaY:-1,clientX:450,clientY:600 })); });
    pointer("pointerdown",450,600);
    pointer("pointerup",450,600);
    expect(corners()).toEqual([[0,0],[1200,1000]]);
    reset();
    // 快速跨屏点击时旧悬停框不包含落点。
    pointer("pointermove",500,300);
    pointer("pointerdown",150,500);
    pointer("pointerup",150,500);
    expect(corners()).toEqual([[20,440],[320,640]]);
    reset();
    pointer("pointermove",450,600);
    pointer("pointerdown",450,600);
    pointer("pointerup",450,600);
    // 远程映射从主屏右边跳到上方屏左边，选区从接缝继续向右，回拖不重新估算高度。
    pointer("pointerdown",1200-1/1.5,700);
    pointer("pointermove",1200-1/1.5,650);
    pointer("pointermove",300,220);
    expect(corners()).toEqual([[0,0],[1200,600]]);
    pointer("pointermove",500,240);
    expect(corners()).toEqual([[0,0],[1400,600]]);
    pointer("pointermove",1160,700);
    expect(corners()).toEqual([[0,0],[1160,600]]);
    pointer("pointerup",1100-1/1.5,250);
    expect(corners()).toEqual([[0,0],[2000,600]]);
    expect(corners([3,7])).toEqual([[2000,230],[0,300]]);
    reset();
    pointer("pointerdown",450,600);
    pointer("pointerup",600,310);
    expect(corners()).toEqual([[450,200],[1500,340]]);
    reset();
    // 副屏触底被上报为主屏首行，沿底边横拖和松手都应留在副屏。
    pointer("pointerdown",0,400);
    pointer("pointermove",900,397);
    pointer("pointermove",850,400);
    expect(surface.nextElementSibling?.textContent).toContain("2625 × 900");
    expect(surface.parentElement?.style.width).toBe("2000px");
    expect(host.querySelector<HTMLElement>("[data-capture-hints]")?.style.bottom).toBe("182px");
    pointer("pointermove",850,390);
    expect(surface.nextElementSibling?.textContent).toContain("2625 × 630");
    pointer("pointerup",850,400);
    expect(corners()).toEqual([[0,0],[1750,600]]);
    pointer("pointerdown",850,260);
    pointer("pointerup",1100-1/1.5,397);
    expect(corners()).toEqual([[0,0],[2000,600]]);
    reset();
    // 同一块副屏内仍能精确裁到离底部几行的位置。
    pointer("pointerdown",310,10);
    pointer("pointerup",850,397);
    expect(corners()).toEqual([[1210,40],[1750,427]]);
    reset();
    pointer("pointerdown",850,397);
    pointer("pointerup",0,400);
    expect(corners()).toEqual([[0,0],[1750,600]]);
    expect(host.querySelector("canvas")).toBe(bitmap);
    // 快速新建选区时，最后一个移动事件已经在副屏深处，穿过接缝的点在合并事件中。
    const privacy = defaultPrivacy("input",DEFAULT_CAPTURE);
    privacy.groups.input = true;
    const context = {clearRect:vi.fn(),drawImage:vi.fn(),strokeRect:vi.fn(),fillRect:vi.fn(),getImageData:()=>({data:[0,0,0,255]})};
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(context as unknown as CanvasRenderingContext2D);
    const record = vi.fn().mockResolvedValue({x: 753, y: -372, w: 1683, h: 303});
    vi.stubGlobal("desktopCapture",{record});
    const origin = {x:0,y:-600,w:1800,h:1500};
    act(() => root.render(<Editor key="fast" liveDesktop initial={{ shot:{ bitmap,full,monitors,origin,regions:[],units:[{id:"input:1",group:"input",box:panel,blank:true}],desktop:true },
      rect:full, privacy, shapes:[], native:true, shadow:false, rounded:false }}
      feedback={false} onCancel={vi.fn()} onConfirm={vi.fn()} onPin={vi.fn()}/>));
    const fast = host.querySelector<HTMLElement>("[data-capture-surface]")!;
    fast.setPointerCapture = vi.fn();
    const masked = host.querySelector("canvas");
    expect(masked).not.toBe(bitmap);
    act(() => { fast.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,clientX:500,clientY:550})); });
    const move = new PointerEvent("pointermove",{bubbles:true,clientX:700,clientY:300});
    Object.defineProperty(move,"getCoalescedEvents",{value:()=>[{clientX:1196,clientY:650},{clientX:305,clientY:220}]});
    act(() => { fast.dispatchEvent(move); });
    act(() => { fast.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,clientX:720,clientY:320})); });
    expect(corners()).toEqual([[500,150],[1620,350]]);
    expect(host.querySelector("canvas")).toBe(masked);
    expect(context.fillRect).toHaveBeenCalledTimes(1);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown",{key:"g"})); });
    expect(record).toHaveBeenCalledWith({x:750,y:-375,w:1680,h:300},[],[
      {x:0,y:-600,w:1800,h:900,source:{x:0,y:0,w:1800,h:900}},
      {x:1800,y:-555,w:1200,h:600,source:{x:450,y:-600,w:1200,h:600}},
    ]);
    expect(corners()).toEqual([[502,152],[1624,354]]);
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
