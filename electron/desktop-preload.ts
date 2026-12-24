import { contextBridge, ipcRenderer } from "electron";
import type { DesktopFrame, DesktopLayout } from "./desktop";
import type { ScrollShortcut } from "./captureSettings";

// 独立截图窗口无法调用反馈、文件、终端等主窗口接口。
contextBridge.exposeInMainWorld("host", {
  capture: {
    copy: (bytes: Uint8Array) => ipcRenderer.invoke("capture.copy", bytes),
    save: (bytes: Uint8Array) => ipcRenderer.invoke("capture.save", bytes),
    ocr: (bytes: Uint8Array) => ipcRenderer.invoke("capture.ocr", bytes),
    selectWords: (bytes: Uint8Array) => ipcRenderer.invoke("capture.selectWords",bytes),
    translationLocales: () => ipcRenderer.invoke("capture.translationLocales"),
    translate: (value:import("./feedback/translationLanguages").TranslationRequest) => ipcRenderer.invoke("capture.translate",value),
    detect: (bytes: Uint8Array) => ipcRenderer.invoke("capture.detect", bytes),
  },
  i18n: {
    getLocale: () => ipcRenderer.invoke("i18n.getLocale"),
    // 预热的截图窗口也要跟随主窗口切换语言。
    onLocaleChanged: (callback: (payload: { locale: string }) => void) => {
      const listener = (_: unknown, { locale }: { locale: string }) => callback({ locale });
      ipcRenderer.on("i18n:localeChanged", listener);
      return () => { ipcRenderer.off("i18n:localeChanged", listener); };
    },
  },
});
const channel = process.argv.find(arg => arg.startsWith("--capture-pin="))?.split("=")[1];
const recorder=process.argv.find(arg=>arg.startsWith("--recorder="))?.split("=")[1];
if (recorder) {
  contextBridge.exposeInMainWorld("recorder", {
    call:(op:string,value?:unknown)=>ipcRenderer.invoke(recorder,op,value),
    listen:(callback:(state:unknown)=>void)=>{ipcRenderer.on(recorder,(_,state)=>callback(state));},
  });
} else if (channel) {
  // 预载页只等一次分配，图片直接随启动消息到达。
  let assigned: Promise<unknown> | undefined = new Promise(resolve => ipcRenderer.once("pin:start", (_,image) => resolve(image)));
  contextBridge.exposeInMainWorld("capturePin", (action: string, value?: unknown) => {
    if (action !== "init") return ipcRenderer.invoke(channel, action, value);
    // 交给贴图后不再由预加载脚本持有原图和成图。
    const image = assigned;
    assigned = undefined;
    return image;
  });
} else contextBridge.exposeInMainWorld("desktopCapture", {
  init: async (index = 0) => {
    let frame = await start;
    if (index) {
      // 翻页时响应与像素分属不同队列，必须等最后一块像素到达。
      const delivered = new Promise<void>(resolve => ipcRenderer.once("desktop:end",()=>resolve()));
      frame = await ipcRenderer.invoke("desktop.action", "init", index);
      await delivered;
    } else if (frame && process.platform === "win32") {
      // 换屏时像素可能先于窗口尺寸到达，等视口覆盖物理桌面再固定选区坐标。
      const { w, h } = frame.area;
      /** 按窗口当前缩放换算，允许一个逻辑像素的取整误差。 */
      function fits() {
        const scale = window.devicePixelRatio;
        return Math.abs(window.innerWidth - w / scale) <= 1 && Math.abs(window.innerHeight - h / scale) <= 1;
      }
      if (!fits()) await new Promise<void>((resolve, reject) => {
        /** 跨屏可能连续调整尺寸，只接受最终布局。 */
        function resized() {
          if (!fits()) return;
          clearTimeout(timer);
          window.removeEventListener("resize", resized);
          resolve();
        }
        const timer = setTimeout(() => {
          window.removeEventListener("resize", resized);
          reject(Error("layout"));
        }, 1000);
        window.addEventListener("resize", resized);
      });
    }
    if (frame && !frame.pixels.length) {
      if (!pixels || tail.length || offset !== pixels.length || offset !== frame.area.w*frame.area.h*4) throw Error("pixels");
      if (!canvas || !drawn) throw Error("frame");
      canvas.hidden = true;
      canvas.id = "desktop-freeze";
      document.body.appendChild(canvas);
      canvas = undefined;
      pixels = undefined;
    }
    return frame;
  },
  clearHistory: () => ipcRenderer.invoke("desktop.action", "clearHistory"),
  live: () => ipcRenderer.invoke("desktop.action", "live"),
  ready: () => ipcRenderer.invoke("desktop.action", "ready"),
  element: process.platform === "win32" ? (point: Electron.Point) => ipcRenderer.invoke("desktop.action", "element", point) : undefined,
  hdr: (value: unknown) => ipcRenderer.invoke("desktop.action", "hdr", value),
  /** 选择路径与长图编码同时开始，编码失败也要通知主进程结束等待。 */
  savePng: async (encode: () => Promise<Uint8Array>) => {
    let closed = false;
    const saved = ipcRenderer.invoke("desktop.action","savePng").finally(() => { closed=true; });
    const encoded = Promise.resolve().then(encode).catch(() => undefined).then(bytes => {
      // 取消后迟到的图片不能交给下一次保存。
      if (!closed) return ipcRenderer.invoke("desktop.action","png",bytes);
    });
    return Promise.race([saved,encoded.then(() => saved)]);
  },
  finish: (value: unknown) => ipcRenderer.invoke("desktop.action", "finish", value),
  aperture: (box: unknown) => ipcRenderer.invoke("desktop.action", "aperture", box),
  /** 只向编辑器传递操作名，切换页面时移除旧监听。 */
  onScrollShortcut: (callback: (action: ScrollShortcut) => void) => {
    /** 不向页面暴露跨进程事件对象。 */
    const listener = (_: Electron.IpcRendererEvent, action: ScrollShortcut) => callback(action);
    ipcRenderer.on("desktop:scroll",listener);
    return () => { ipcRenderer.off("desktop:scroll",listener); };
  },
  strip: () => ipcRenderer.invoke("desktop.action", "strip"),
  wheel: (direction: string, auto: boolean) => ipcRenderer.invoke("desktop.action", "wheel", direction, auto),
  scroll: process.platform === "win32",
  record: process.platform === "win32" ? (box:unknown,masks:unknown,joined?:unknown) => ipcRenderer.invoke("desktop.action","record",{box,masks,joined}) : undefined,
});
// 在页面脚本执行前订阅，避免冷启动时错过消息。
let pixels: Uint8Array | undefined, offset = 0, tail = new Uint8Array(0);
let canvas: HTMLCanvasElement | undefined, drawn = false;
const start = channel || recorder ? undefined : new Promise<DesktopFrame & {layout:DesktopLayout;count:number}>(resolve => {
  ipcRenderer.on("desktop:size",(_,width: number,height: number) => {
    canvas = document.createElement("canvas");
    canvas.width=width;
    canvas.height=height;
    canvas.getContext("2d",{willReadFrequently:true})!.fillRect(0,0,width,height);
    pixels = new Uint8Array(width*height*4);
    drawn = false;
    offset = 0;
    tail = new Uint8Array(0);
  });
  ipcRenderer.on("desktop:pixels",(_,chunk: Uint8Array) => {
    if (!pixels) return;
    // 管道可能在任意字节分段，交接处最多残留三个字节。
    if (tail.length || chunk.byteOffset % 4) {
      const joined = new Uint8Array(tail.length+chunk.length);
      joined.set(tail);
      joined.set(chunk,tail.length);
      chunk = joined;
    }
    tail = chunk.slice(chunk.length - chunk.length%4);
    const runs = new Uint32Array(chunk.buffer,chunk.byteOffset,Math.floor(chunk.length/4));
    const words = new Uint32Array(pixels.buffer);
    let at = offset/4;
    for (let i=0; i<runs.length; i++) {
      const v = runs[i], end = at+(v>>>24);
      if (!v && at===words.length && i===runs.length-1) break;
      if (end <= at || end > words.length) { pixels = undefined; return; }
      const color = 0xff000000 | ((v & 255)<<16) | (v & 0xff00) | ((v>>>16) & 255);
      if (end-at > 12) { words.fill(color,at,end); at=end; }
      else while (at < end) words[at++] = color;
    }
    offset = at*4;
    if (!drawn && offset === pixels.length && canvas) {
      const image = new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer),canvas.width,canvas.height);
      canvas.getContext("2d")!.putImageData(image,0,0);
      drawn=true;
    }
  });
  ipcRenderer.once("desktop:start", (_,frame) => resolve(frame));
});
