// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_CAPTURE } from "../../../../electron/captureSettings";
import { Editor } from "./editor";
import { showDesktop } from "./desktop";
import Session from "./session";
import * as captureImage from "./image";
import { defaultPrivacy } from "./privacy";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));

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
    area:full, owner:full, regions:[], displays:[full], front:0, pixels:[], count:0,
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
    await act(async () => root.render(<Session request={{ mode:"input", desktop, focus:null, waitForMenu:false }}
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
