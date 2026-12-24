import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, Menu, screen } from "electron";
import { CaptureHistory, historyPath, validBox, type PinEntry, type PinState } from "./captureHistory";
import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { DEFAULT_CAPTURE, groups, hdrOptions, scrollShortcuts, type CaptureSettings } from "./captureSettings";
import { checkHdr, desktopSession, type SaveDesktopImage } from "./desktopHdr";
import { PIN_MARGIN, pinAnchor, pixelBox } from "./captureGeometry";

export type Box = { x: number; y: number; w: number; h: number };
export type DesktopLayout = {
  full: Box;
  regions?: Box[];
  dialog?: Box;
  copyOnly?: boolean;
  standalone?: boolean;
  record?: boolean;
  units: Array<{ id: string; box: Box; group: import("./captureSettings").Group; blank?: boolean }>;
  settings: CaptureSettings;
};
export type DesktopFrame = { area: Box; owner: Box; front: number; displays: (Box & { scaleFactor?: number; hdr?: boolean; hdrFailed?: boolean })[]; regions: (Box & { window?: boolean; uncertain?: boolean })[]; pixels: Uint8Array; pointer?: Electron.Point };
export type DesktopResult = { png: Uint8Array; pin: boolean; feedback?: DesktopLayout["units"]; bounds?: Box; original?: Uint8Array } | null;
let historySettings = DEFAULT_CAPTURE;
let store: CaptureHistory | undefined;

/** 所有窗口共用当前实例的读写队列，目录仅从主进程配置解析。 */
export function desktopHistory() {
  if (store) return store;
  try {
    const folder = historyPath(app.getPath("userData"),historySettings.historyFolder);
    return store = [...pins.values()].find(p => p.history.folder === folder)?.history ?? new CaptureHistory(folder);
  } catch (error) {
    // 配置文件中的无效路径只禁用持久化，不把隐私图片改存到其他位置。
    historyError(error);
    return store = new CaptureHistory("");
  }
}

/** 历史不可用时仍允许正常截图、复制和贴图。 */
export function historyError(error: unknown) {
  console.warn("[capture] 无法读写截图历史", error);
}

/** 只在设置变化时切换存储，旧目录中的记录不自动搬移或删除。 */
export function setDesktopHistory(settings: CaptureSettings) {
  const changed = settings.historyFolder !== historySettings.historyFolder;
  const trim = settings.historyMaxMB !== historySettings.historyMaxMB || settings.pinLimit !== historySettings.pinLimit;
  historySettings = settings;
  if (changed) store = undefined;
  if (changed || trim) void desktopHistory().enforce(settings).catch(historyError);
}

export const desktopHelper = path.join(__dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked"), "desktop-capture.exe");
const windows = process.platform === "win32";
const transparentFrames = new WeakSet<BrowserWindow>();
let overlay: BrowserWindow | undefined;

/** 预热进程只定位自己的空窗，窗口释放时随之关闭。 */
function prepareGrab(win: BrowserWindow, pin = false) {
  const args = [pin ? "pin" : "wait",String(win.getNativeWindowHandle().readUInt32LE()),String(process.pid)];
  const child = spawn(desktopHelper,args,{ windowsHide:true, stdio:["pipe","pipe","pipe"] });
  child.stderr.on("error",()=>child.kill());
  child.on("error",() => child.kill());
  child.stdin.on("error",() => child.kill());
  win.once("closed", () => { if (child.exitCode === null) child.kill(); });
  return child;
}

/** 分块传给当前编辑器，避免主进程拼接和重复复制整张桌面。 */
async function streamDesktop(child: ReturnType<typeof prepareGrab>, win: BrowserWindow, chunks: Buffer[]) {
  const timeout = setTimeout(() => child.kill(),8000);
  try {
    let header = Buffer.alloc(0), size = 0, total = 0;
    let complete = false;
    for await (const data of child.stdout) {
      total += data.length;
      if (total > 129000000 || win.isDestroyed()) throw Error("frame");
      let chunk: Buffer = data;
      if (!size) {
        const previous = header.length;
        header = Buffer.concat([header,chunk]);
        if (previous < 16 && header.length >= 16) {
          const width = header.readUInt32LE(8), height = header.readUInt32LE(12);
          if (!width || !height || width*height > 32000000) throw Error("size");
          win.webContents.send("desktop:size",width,height);
          // 只允许已实际合成透明帧的窗口提前显示，首帧未准备好时保持隐藏。
          if (transparentFrames.has(win)) {
            win.setIgnoreMouseEvents(true);
            win.showInactive();
          }
        }
        if (header.length < 44) continue;
        const length = 44+16*(header.readUInt32LE(32)+header.readUInt32LE(36));
        if (length > 1000000) throw Error("header");
        if (header.length < length) continue;
        size = length;
        chunk = header.subarray(size);
        header = header.subarray(0,size);
      }
      if (chunk.length) {
        chunks.push(chunk);
        win.webContents.send("desktop:pixels",chunk);
        // 每个四字节游程的末字节都是长度，零只可能出现在结束标记。
        if ((total-size)%4===0 && !chunk[chunk.length-1]) { complete=true; break; }
      }
    }
    if (!size || !complete) throw Error("header");
    // 展开后的实际像素总数由接收端逐块校验。
    return parseFrame(header,size+header.readUInt32LE(8)*header.readUInt32LE(12)*4);
  } finally { clearTimeout(timeout); }
}

/** 没有常驻助手时使用一次性截图。 */
async function grab(args: string[]): Promise<DesktopFrame> {
  const { stdout } = await promisify(execFile)(desktopHelper, args, { encoding: "buffer", windowsHide: true, timeout: 8000, maxBuffer: 129000000 });
  return parseFrame(stdout,stdout.length);
}

/** 校验实际像素长度和元数据。 */
function parseFrame(stdout: Buffer, total: number): DesktopFrame {
  /** 读取有符号物理坐标，允许副屏位于主屏左侧或上方。 */
  function box(i: number) {
    return { x: stdout.readInt32LE(i), y: stdout.readInt32LE(i+4), w: stdout.readInt32LE(i+8), h: stdout.readInt32LE(i+12) };
  }
  const area = box(0), count = stdout.readUInt32LE(32), screens = stdout.readUInt32LE(36);
  const front = stdout.readUInt32LE(40);
  const offset = 44 + screens * 16;
  if (area.w <= 0 || area.h <= 0 || total !== offset + count * 16 + area.w * area.h * 4) throw Error("frame");
  const displays = Array.from({ length: screens }, (_, i) => {
    const b=box(44+i*16);
    if (b.w<0) return {...b,w:-b.w,hdr:true};
    if (b.h<0) return {...b,h:-b.h,hdrFailed:true};
    return b;
  });
  const regions = Array.from({ length: count }, (_, i) => {
    const b=box(offset + i * 16);
    return b.w<0 ? { ...b,w:-b.w,h:Math.abs(b.h),window:true,uncertain:b.h<0 } : b;
  });
  return { area, owner: box(16), front, displays, regions, pixels: stdout.subarray(offset + count * 16) };
}

/** 其他桌面平台由系统采集显示器，按逻辑坐标拼接。 */
async function portable(owner: BrowserWindow, win: BrowserWindow): Promise<DesktopFrame> {
  const regions = screen.getAllDisplays().map(({ bounds: b }) => ({ x: b.x, y: b.y, w: b.width, h: b.height }));
  const x = Math.min(...regions.map(r => r.x)), y = Math.min(...regions.map(r => r.y));
  const w = Math.max(...regions.map(r => r.x + r.w)) - x, h = Math.max(...regions.map(r => r.y + r.h)) - y;
  if (w * h > 32000000) throw Error("size");
  const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: w, height: h } });
  const pixels = Buffer.alloc(w * h * 4);
  for (const r of regions) {
    const id = screen.getDisplayMatching({ x: r.x, y: r.y, width: r.w, height: r.h }).id;
    const source = sources.find(s => s.display_id === String(id)) ?? (regions.length === 1 ? sources[0] : undefined);
    if (!source || source.thumbnail.isEmpty()) throw Error("display");
    const bytes = source.thumbnail.resize({ width: r.w, height: r.h }).toBitmap();
    for (let row = 0; row < r.h; row++) bytes.copy(pixels, ((r.y - y + row) * w + r.x - x) * 4, row * r.w * 4, (row + 1) * r.w * 4);
  }
  win.setBounds({ x, y, width: w, height: h });
  const b = owner.getContentBounds();
  return { area: { x, y, w, h }, owner: { x: b.x, y: b.y, w: b.width, h: b.height }, front: 0, displays: regions, regions: [], pixels };
}

const pins = new Map<Electron.WebContents, {id:string;group:number;history:CaptureHistory;owner:BrowserWindow}>();
/** 聚焦贴图时由创建它的主窗口接管本实例的快捷键。 */
export function pinOwner(sender: Electron.WebContents) {
  return pins.get(sender)?.owner;
}
/** 从贴图触发恢复时优先使用该组，主窗口可以找回所有组的记录。 */
export function focusedPinGroup() {
  const win = BrowserWindow.getFocusedWindow();
  return win && pins.get(win.webContents)?.group || undefined;
}
/** 只关闭已确认删除的编号，保留磁盘不足等原因未入库的贴图。 */
export function clearOpenPins(history: CaptureHistory, ids: ReadonlySet<string>) {
  for (const [sender,pin] of pins)
    if (pin.history === history && ids.has(pin.id)) BrowserWindow.fromWebContents(sender)?.destroy();
}
const through = new Set<BrowserWindow>();

/** 穿透时贴图接收不到右键，主窗口可以统一恢复操作。 */
export function throughPins(restore: boolean) {
  if (restore) {
    for (const win of through) win.setIgnoreMouseEvents(false);
    through.clear();
  }
  return through.size;
}

export type PinItem = { label:string; action?:string; checked?:boolean; key?:string; items?:PinItem[] };

/** 只允许有限深度的本地菜单，禁用角色、系统命令和全局快捷键。 */
function pinMenu(win: BrowserWindow, items: PinItem[]) {
  return new Promise<string>(resolve => {
    /** 仅向发起贴图返回动作名，窗口大小不限制菜单尺寸。 */
    function build(list: PinItem[],depth=0): Electron.MenuItemConstructorOptions[] {
      if (!Array.isArray(list) || list.length>110 || depth>2) throw Error("menu");
      return list.map(({label,action,checked,key,items}) => {
        if (typeof label !== "string" || label.length>140) throw Error("label");
        if (!label) return { type:"separator" };
        if (items) return { label,submenu:build(items,depth+1) };
        if (typeof action !== "string" || action.length>48) throw Error("action");
        const accelerator = typeof key === "string" && /^(Ctrl\+|Shift\+)?([A-Z0-9]|Space|F2|Escape)$/.test(key) ? key : undefined;
        return { label, type:checked === undefined ? "normal" : "checkbox", checked:checked === true,
          accelerator,registerAccelerator:false,click:() => resolve(action) };
      });
    }
    Menu.buildFromTemplate(build(items)).popup({ window:win,callback:() => setImmediate(() => resolve("")) });
  });
}

/** 创建独立、置顶、仅拥有截图能力的窗口。 */
function createSurface(owner: BrowserWindow, channel?: string) {
  const pin = !!channel;
  const win = new BrowserWindow({ frame: false, show: false, skipTaskbar: true, hasShadow: pin, thickFrame: false,
    enableLargerThanScreen: true, alwaysOnTop: true, transparent:pin || windows, resizable:!pin, backgroundColor:"#00000000",
    webPreferences: { sandbox: true, contextIsolation: true, preload: path.join(__dirname, "desktop-preload.js"),
      additionalArguments: channel ? ["--capture-pin=" + channel] : [], backgroundThrottling: false } });
  win.setAlwaysOnTop(true, "screen-saver");
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", e => e.preventDefault());
  const url = new URL("capture.html",owner.webContents.getURL());
  url.search = pin ? "?capturePin=1" : "?desktopCapture=1";
  url.hash = "";
  /** 空窗与发起窗口一起释放，页面崩溃时也不能滞留。 */
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  owner.once("closed",close);
  win.webContents.once("render-process-gone",close);
  win.once("closed",() => {
    owner.off("closed",close);
    if (!owner.isDestroyed()) owner.webContents.off("did-start-loading",close);
    if (standby?.win === win) standby = undefined;
    if (pinStandby?.win === win) pinStandby = undefined;
  });
  owner.webContents.once("did-start-loading",close);
  const child = windows ? prepareGrab(win,pin) : undefined;
  // 贴图助手先校验隐藏窗口，再应答首次定位。不能把两次回执当作同一次。
  const checked = pin && child ? new Promise<boolean>(resolve => {
    child.stdout.once("data",() => resolve(true));
    child.once("close",() => resolve(false));
  }) : Promise.resolve(false);
  return { owner, win, channel, close, loaded: win.loadURL(url.href).catch(close), child, checked };
}

let standby: ReturnType<typeof createSurface> | undefined;
let pinStandby: ReturnType<typeof createSurface> | undefined;
/** 只保留一个未分配的贴图窗口，预热阶段不读取剪贴板或桌面。 */
function preparePin(owner: BrowserWindow) {
  if (pinStandby && pinStandby.owner !== owner) pinStandby.close();
  return pinStandby ??= createSurface(owner,"capture.pin." + randomUUID());
}
/** 页面加载完时合成表面可能还不存在，等下一帧再试，不能把读回失败算作透明。 */
async function surfaceAlpha(win:BrowserWindow) {
  try {
    const image=await win.webContents.capturePage({x:0,y:0,width:1,height:1});
    if (!image.isEmpty()) return image.toBitmap()[3];
  } catch { /* 冷启动或切换显示器时，系统可能暂时没有可读表面。 */ }
  await new Promise(resolve=>setTimeout(resolve,16));
  return -1;
}

/** 在隐藏窗口验证合成器确实画过一帧再清空，不能把尚未绘制的空白当作透明帧。 */
async function primeSurface(win:BrowserWindow) {
  if (standby?.win!==win) return;
  const page=win.webContents;
  const key=await page.insertCSS('html::before{content:"";position:fixed;inset:0;background:rgba(0,0,0,.25)}');
  let painted=false;
  try {
    for (let i=0;i<8 && standby?.win===win;i++) {
      const alpha=await surfaceAlpha(win);
      if (alpha>0 && alpha<255) { painted=true; break; }
    }
  } finally { if (!page.isDestroyed()) await page.removeInsertedCSS(key); }
  for (let i=0;painted && i<8 && standby?.win===win;i++) {
    if (await surfaceAlpha(win)===0 && standby?.win===win) { transparentFrames.add(win); break; }
  }
}

/** 预载空白编辑器，不在按快捷键前读取桌面。 */
export function prepareDesktop(owner: BrowserWindow) {
  if (standby || owner.isDestroyed() || !owner.webContents.getURL()) return;
  standby = createSurface(owner);
  const {win,loaded}=standby;
  if (windows) void loaded.then(()=>primeSurface(win)).catch(()=>{ /* 改为就绪时检查不透明帧。 */ });
  preparePin(owner);
}

/** 贴图只能调整自己的大小、位置和置顶状态，源窗口关闭时释放。 */
export async function openPin(owner: BrowserWindow, png: Buffer, words: (bytes: Uint8Array) => Promise<import("./feedback/ocr").PinWord[][]>, validate: (bytes:Uint8Array) => Buffer, bounds?: Box, original?: Uint8Array, restore?: {pin:PinEntry;history:CaptureHistory;startup:boolean}) {
  const restored = restore?.pin;
  const history = restore?.history ?? desktopHistory();
  const id = restored?.id ?? randomUUID();
  const group = restored?.group ?? 1;
  let title = typeof restored?.title === "string" ? restored.title.slice(0,120) : "";
  const surface = preparePin(owner);
  pinStandby = undefined;
  const { win, loaded, close, child } = surface;
  const channel = surface.channel!;
  owner.webContents.off("did-start-loading",close);
  const sender = win.webContents;
  win.setMinimumSize(1,1);
  // Windows 首次显示不可拉伸的窗口时会沿用预热尺寸上限，挤小超过 800×600 的贴图。
  if (windows) win.setMaximumSize(0,0);
  let painted: () => void;
  const ready = new Promise<void>(resolve => { painted = resolve; win.once("closed",resolve); });
  const hidden = new Set<BrowserWindow>();
  /** 只恢复由本贴图隐藏的窗口。 */
  function restorePeers() {
    for (const peer of hidden) if (!peer.isDestroyed()) peer.showInactive();
    hidden.clear();
  }
  let dragging: ReturnType<typeof setInterval> | undefined;
  let follow: (() => void) | undefined;
  /** 松开或失焦后停止跟随。 */
  function stop() {
    clearInterval(dragging);
    dragging = undefined;
    follow = undefined;
  }
  win.on("blur",stop);
  let w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  const origin = bounds && (windows ? screen.screenToDipPoint({ x:bounds.x,y:bounds.y }) : bounds);
  const display = screen.getDisplayNearestPoint(origin ?? screen.getCursorScreenPoint());
  const area = display.workArea;
  let ratio = windows ? display.scaleFactor : 1;
  // 原位贴图按选区物理像素缩放，剪贴板贴图保留原来的逻辑尺寸。
  const fitX = bounds ? bounds.w/w : ratio, fitY = bounds ? bounds.h/h : ratio;
  const initial = bounds ? 1 : Math.min(1,area.width*.8/w,area.height*.8/h);
  let rotated = false, locked = false;
  let beforePanel: Electron.Rectangle | undefined;
  const target = bounds ?? (windows ? { ...screen.dipToScreenPoint({x:area.x+32,y:area.y+32}),
    w:Math.max(1,Math.round(w*initial*ratio)),h:Math.max(1,Math.round(h*initial*ratio)) } : undefined);
  let physical = windows && target ? { ...target } : undefined;
  /** 原生定位不可用时，从窗口边界还原图片边界。 */
  function imageBounds() {
    const b=beforePanel ?? win.getBounds();
    return {x:b.x+PIN_MARGIN,y:b.y+PIN_MARGIN,w:b.width-2*PIN_MARGIN,h:b.height-2*PIN_MARGIN};
  }
  /** 只记录图片窗口的位置，不记编辑面板临时放大的尺寸。 */
  function state(): PinState {
    return {group:pins.get(sender)?.group ?? group, title, bounds:{...pendingZoom ?? physical ?? imageBounds()}};
  }
  /** 关闭前先排队写入状态，连续按恢复键时也能读到刚关闭的图。 */
  function saveState(action: "close" | "destroy" | "update" = "update") {
    void history.updatePin(historySettings,id,state(),action).catch(historyError);
  }
  let positioner: ReturnType<typeof spawn> | undefined;
  let pendingZoom: Box | undefined;
  let settle: ReturnType<typeof setTimeout> | undefined;
  /** 全程保留物理矩形，确保进出编辑和反向缩放不会累计取整误差。 */
  function place(box: Box) {
    if (!positioner?.stdin?.writable) return false;
    physical = box;
    positioner.stdin.write([box.x-PIN_MARGIN,box.y-PIN_MARGIN,box.w+2*PIN_MARGIN,box.h+2*PIN_MARGIN].join(" ")+"\n");
    return true;
  }
  /** 连续滚动结束或开始拖动、编辑时，将系统窗口收齐到贴图四边。 */
  function settleZoom() {
    clearTimeout(settle);
    if (pendingZoom) place(pendingZoom);
    pendingZoom = undefined;
  }
  /** 缩放只改变图片边界，透明窗口的余量不参与计算。 */
  function zoom(scale: number, first=false, wheel=false, edge="") {
    const native = !!physical && !first;
    const factor = native ? scale : scale/ratio;
    const width = Math.max(1, Math.round((rotated ? h*fitY : w*fitX)*factor));
    const height = Math.max(1, Math.round((rotated ? w*fitX : h*fitY)*factor));
    const b = pendingZoom ?? physical ?? imageBounds();
    const {x:fx,y:fy}=pinAnchor(edge);
    const x = first ? origin?.x ?? area.x+32 : b.x+fx*(b.w-width);
    const y = first ? origin?.y ?? area.y+32 : b.y+fy*(b.h-height);
    if (wheel && native && physical && positioner?.stdin?.writable) {
      // 系统窗口逐帧改尺寸会阻塞合成。只在装不下时扩展，透明余量最多留半张图。
      if (x<physical.x || y<physical.y || x+width>physical.x+physical.w || y+height>physical.y+physical.h) {
        const extra = Math.min(.5, Math.max(0,Math.sqrt(16000000/(width*height))-1));
        const dx = Math.floor(width*extra), dy = Math.floor(height*extra);
        place({x:x-Math.round(fx*dx),y:y-Math.round(fy*dy),w:width+dx,h:height+dy});
      }
      clearTimeout(settle);
      pendingZoom = width===physical.w && height===physical.h ? undefined : {x,y,w:width,h:height};
      if (pendingZoom) settle = setTimeout(settleZoom,200);
      // 停止滚动后窗口收缩，剩余空间归零，图片仍在原位。
      return {x:physical.w===width ? fx : (x-physical.x)/(physical.w-width),
        y:physical.h===height ? fy : (y-physical.y)/(physical.h-height),w:width,h:height};
    }
    if (native && place({ x,y,w:width,h:height })) return {x:0,y:0,w:width,h:height};
    win.setBounds({ x:x-PIN_MARGIN,y:y-PIN_MARGIN,width:width+2*PIN_MARGIN,height:height+2*PIN_MARGIN });
  }
  win.once("closed", () => {
    stop();
    through.delete(win);
    clearTimeout(settle);
    pins.delete(sender);
    restorePeers();
    if (![...pins.keys()].some(w => BrowserWindow.fromWebContents(w)?.isVisible()))
      for (const other of pins.keys()) BrowserWindow.fromWebContents(other)?.showInactive();
    ipcMain.removeHandler(channel);
  });
  ipcMain.handle(channel, (e, action, value) => {
    if (e.sender !== sender || e.senderFrame !== sender.mainFrame) throw Error("forbidden");
    if (action !== "wheel" && pendingZoom) settleZoom();
    switch (action) {
      case "ready": return painted();
      case "panel": {
        if (value === true && !beforePanel) {
          beforePanel = win.getBounds();
          const a = screen.getDisplayMatching(beforePanel).workArea;
          const width = Math.min(a.width,Math.max(880,beforePanel.width));
          const height = Math.min(a.height,Math.max(480,beforePanel.height));
          win.setBounds({ width,height,x:Math.max(a.x,Math.min(a.x+a.width-width,beforePanel.x)),
            y:Math.max(a.y,Math.min(a.y+a.height-height,beforePanel.y)) });
        } else if (value === false && beforePanel) {
          if (!physical || !place(physical)) win.setBounds(beforePanel);
          beforePanel = undefined;
        }
        return win.getContentSize();
      }
      case "commit": {
        const image = validate(value?.png);
        const clean = value.original ? validate(value.original) : undefined;
        const {width,height} = value ?? {};
        if (!beforePanel || !Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1 || width*height>32000000) throw Error("size");
        // 编辑时旋转已合入新图，裁剪时按原来的缩放比例恢复窗口。
        const previous=imageBounds();
        beforePanel.width=2*PIN_MARGIN+Math.max(1,Math.round(previous.w*width/(rotated ? h : w)));
        beforePanel.height=2*PIN_MARGIN+Math.max(1,Math.round(previous.h*height/(rotated ? w : h)));
        if (physical) {
          physical.w=Math.max(1,Math.round(physical.w*width/(rotated ? h : w)));
          physical.h=Math.max(1,Math.round(physical.h*height/(rotated ? w : h)));
        }
        w=width; h=height; rotated=false;
        void history.savePin(historySettings,id,state(),image,clean).catch(historyError);
        return;
      }
      case "lock": locked = value === true; if (locked) stop(); return;
      case "title": if (typeof value === "string" && value.length<=120) { title=value; win.setTitle(value); saveState(); } return;
      case "menu": return pinMenu(win,value);
      case "rotate": rotated = value === true; return;
      case "words": return words(value);
      case "wheel":
      case "zoom": {
        const {scale,edge}=action==="wheel" ? value ?? {} : {scale:value,edge:""};
        if (!locked && Number.isFinite(scale) && scale>=.01 && scale<=5 && Math.max(w,h)*scale<=32768 &&
          typeof edge==="string" && /^[ns]?[we]?$/.test(edge)) return zoom(scale,false,action==="wheel",edge);
        return;
      }
      case "top": return win.setAlwaysOnTop(value === true, "screen-saver");
      case "shadow": return win.setHasShadow(value === true);
      case "opacity":
        if (Number.isFinite(value) && value >= .15 && value <= 1) win.setOpacity(value);
        return;
      case "through":
        stop();
        win.setIgnoreMouseEvents(true);
        through.add(win);
        win.blur();
        return;
      case "groups": return [...new Set([1,...Array.from(pins.values(),p=>p.group)])].sort((a,b)=>a-b);
      case "destroy": saveState("destroy"); return close();
      case "group":
        if (Number.isInteger(value) && value>=1 && value<=101) { pins.set(sender,{id,group:value,history,owner}); saveState(); }
        return;
      case "others":
        if (!value) return restorePeers();
        for (const [other,peerPin] of pins) {
          if (other === sender || (value === "group" && peerPin.group !== pins.get(sender)?.group)) continue;
          const peer = BrowserWindow.fromWebContents(other);
          if (peer?.isVisible()) { hidden.add(peer); peer.hide(); }
        }
        return;
      case "move": {
        if (value === undefined && follow) { follow(); saveState(); }
        stop();
        // 125% 和 150% 屏上的指针坐标包含小数，最后交给窗口时才取整。
        if (!Number.isFinite(value?.x) || !Number.isFinite(value?.y) || Math.abs(value.x)+Math.abs(value.y)>32768) return;
        if (locked) return;
        let last = screen.getCursorScreenPoint();
        const start = physical && screen.dipToScreenPoint(last), startBox = physical;
        follow = () => {
          const point = screen.getCursorScreenPoint();
          if (point.x === last.x && point.y === last.y) return;
          last = point;
          if (physical && start && startBox) {
            const pos = screen.dipToScreenPoint(point);
            if (place({ ...startBox,x:startBox.x+pos.x-start.x,y:startBox.y+pos.y-start.y })) return;
          }
          win.setPosition(Math.round(point.x-value.x),Math.round(point.y-value.y));
        };
        dragging = setInterval(follow,1);
        return;
      }
      case "close": saveState("close"); return close();
    }
  });
  const timeout = setTimeout(close,10000);
  try {
    if (child && target) {
      positioner = child;
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => child.kill(),2500);
        /** 原生定位失效时继续使用窗口接口，仍可拖动和关闭。 */
        function fallback() {
          clearTimeout(timer);
          clearTimeout(settle);
          pendingZoom = undefined;
          if (physical && !win.isDestroyed() && !beforePanel) {
            const {x,y,w,h}=physical;
            const b=screen.screenToDipRect(win,{x,y,width:w,height:h});
            win.setBounds({x:b.x-PIN_MARGIN,y:b.y-PIN_MARGIN,width:b.width+2*PIN_MARGIN,height:b.height+2*PIN_MARGIN});
          }
          physical = undefined;
          resolve();
        }
        child.once("error",fallback);
        child.once("exit",fallback);
        void surface.checked.then(valid => {
          if (!valid) return fallback();
          child.stdout.once("data",() => { clearTimeout(timer); resolve(); });
          if (!place(target)) fallback();
        });
      });
      ratio = screen.getDisplayMatching(win.getBounds()).scaleFactor;
    } else {
      child?.kill();
      zoom(initial,true);
    }
    await loaded;
    // 框选期间预热的透明窗口此时才接收鼠标。直接贴图仍在这里首次显示。
    if (windows) win.setIgnoreMouseEvents(false);
    win.showInactive();
    if (title) win.setTitle(title);
    sender.send("pin:start",{png,initial,original,group,title,size:physical && {w:physical.w,h:physical.h}});
    await ready;
    if (win.isDestroyed()) throw Error("pin");
    // 图片加载回调早于窗口合成，只读回一个像素等待这张贴图的首帧提交。
    if (windows) await sender.capturePage({x:0,y:0,width:1,height:1});
    pins.set(sender,{id,group,history,owner});
    if (!restored) void history.savePin(historySettings,id,state(),png,original).catch(historyError);
    // 后台启动恢复只展示贴图，不能抢走其他实例的输入焦点。
    if (!restore?.startup) win.focus();
    if (!overlay) scheduleWarmup(owner);
  } catch (error) { close(); throw error; }
  finally { clearTimeout(timeout); }
}

/** 用户框选时预热下一次采集。只准备一组空窗，旧任务不能抢占下一次截图。 */
function scheduleWarmup(owner:BrowserWindow) {
  const active = overlay;
  setTimeout(() => {
    if (!owner.isDestroyed() && !owner.webContents.isLoading() && overlay === active && (!standby || standby.owner === owner)) {
      prepareDesktop(owner);
      preparePin(owner);
    }
  },active ? 100 : 0);
}

/** 贴图聚焦时仍可发起下一次截图。 */
export function isPin(sender: Electron.WebContents) {
  return pins.has(sender);
}

/** 截图子窗口仅有本次操作需要的权限。 */
export function isEditor(sender: Electron.WebContents) {
  return isPin(sender) || (!!overlay && !overlay.isDestroyed() && overlay.webContents === sender);
}

/** 反馈只接收成图范围内的分区，重新生成标识，不把编辑器的附加数据交给主窗口。 */
function feedbackPanels(value: unknown, png: Buffer): DesktopLayout["units"] {
  if (!Array.isArray(value) || value.length > 10000) throw Error("feedback");
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  return value.map(({ group, box, blank }, index) => {
    const { x,y,w,h } = box;
    if (!groups.includes(group) || ![x,y,w,h].every(Number.isFinite) || x<0 || y<0 || w<=0 || h<=0 ||
      x+w>width+1 || y+h>height+1) throw Error("feedback");
    return { id:group+":"+index, group, box:{ x,y,w,h }, blank:blank === true };
  });
}

/** 只允许发起截图的窗口接收最终成图；窗口关闭、崩溃或换屏立即释放原图。 */
export async function openDesktop(owner: BrowserWindow, layout: DesktopLayout, validate: (png: Uint8Array) => Buffer,
  words: Parameters<typeof openPin>[2], saveImage?: SaveDesktopImage): Promise<DesktopResult> {
  if (overlay || owner.isDestroyed()) throw Error("busy");
  if (!owner.isVisible() || owner.isMinimized()) layout = { ...layout, units: [], regions: [], dialog: undefined };
  if (standby && standby.owner !== owner) standby.win.destroy();
  // 连续截图来不及预热时，先启动采集，贴图窗口可在选区就绪后再准备。
  const { win, loaded, child, close: closeSurface } = standby ?? createSurface(owner);
  // 主界面自愈刷新时，保留不依赖该页面的独立选区。
  if (layout.standalone) owner.webContents.off("did-start-loading", closeSurface);
  standby = undefined;
  overlay = win;
  let result: DesktopResult = null;
  const history = desktopHistory();
  let crop: Box | undefined;
  const scrollKeys: string[] = [];
  /** 仅释放本次长截图实际注册的按键，不能覆盖用户已有的快捷键。 */
  function releaseScrollKeys() {
    crop = undefined;
    for (const key of scrollKeys) globalShortcut.unregister(key);
    scrollKeys.length = 0;
  }
  /** 让滚轮直接到选区下的真实窗口，工具条留在选区外。 */
  function aperture(box?: Box) {
    if (!windows) throw Error("platform");
    if (box === undefined) {
      releaseScrollKeys();
      try {
        win.setShape([]);
        win.focus();
      } catch {
        // 无法恢复鼠标区域时不能遗留置顶的半透明窗口。
        closeSurface();
      }
      return;
    }
    const [width, height] = win.getContentSize();
    if (!box || ![box.x,box.y,box.w,box.h].every(Number.isFinite) || box.x < 0 || box.y < 0 || box.w < 24 || box.h < 48 ||
        box.x+box.w > width+1e-6 || box.y+box.h > height+1e-6) throw Error("crop");
    // 拖动控制器只允许沿一个轴平移，不重建快捷键，也不放大原选区。
    if (crop && (crop.w !== box.w || crop.h !== box.h || (crop.x !== box.x && crop.y !== box.y))) throw Error("crop");
    // 窗口穿透区域向外取整，实际截取仍使用原选区的物理边界。
    const x=Math.floor(box.x), y=Math.floor(box.y), w=Math.ceil(box.x+box.w)-x, h=Math.ceil(box.y+box.h)-y;
    if (Math.max(y,height-y-h,x,width-x-w) < 56) throw Error("crop");
    win.setIgnoreMouseEvents(false);
    win.setShape([{ x: 0, y: 0, width, height: y }, { x: 0, y: y+h, width, height: height-y-h },
      { x: 0, y, width: x, height: h }, { x: x+w, y, width: width-x-w, height: h }].filter(b => b.width > 0 && b.height > 0));
    if (crop) {
      crop.x = box.x;
      crop.y = box.y;
      return;
    }
    return registerScrollKeys(box);
  }
  /** 选区不动时可以单独交还系统保存框的按键，取消后恢复。 */
  function registerScrollKeys(box: Box) {
    crop = box;
    for (const [key, action] of Object.entries(scrollShortcuts)) {
      try {
        if (!globalShortcut.isRegistered(key) && globalShortcut.register(key, () => {
          if (crop !== box || win.isDestroyed()) return;
          if (action === "cancel") closeSurface();
          else win.webContents.send("desktop:scroll", action);
        })) scrollKeys.push(key);
      } catch { /* 被占用的键仍可通过窗口内按键或工具栏操作。 */ }
    }
    return Object.keys(scrollShortcuts).filter(key => !scrollKeys.includes(key));
  }
  /** 句柄只由主进程从本地窗口读取。 */
  const handle = (w: BrowserWindow) => String(w.getNativeWindowHandle().readUInt32LE());
  /** 关闭时同步结束待处理的调用。 */
  const close = () => { if (!win.isDestroyed()) win.destroy(); };
  const done = new Promise<void>(resolve => win.once("closed", () => resolve()));
  const timeout = setTimeout(close, 15000);
  screen.on("display-metrics-changed", close);
  screen.on("display-added", close);
  screen.on("display-removed", close);
  try {
    // 先令助手冻结桌面。冷启动时管道暂存首批像素，编辑器装好监听器后再转发。
    const args = [handle(owner),handle(win)];
    const stream = child && child.exitCode === null && child.stdin.writable ? child : windows ? prepareGrab(win) : undefined;
    if (stream) stream.stdin.write([...args,Math.max(0,hdrOptions.hdrTone.indexOf(layout.settings.hdrTone))].join(" ")+"\n");
    await loaded;
    if (win.isDestroyed()) throw Error("window");
    const chunks: Buffer[] = [];
    const frame = stream ? await streamDesktop(stream,win,chunks) : windows ? await grab(args) : await portable(owner,win);
    const { area } = frame;
    const monitors=frame.displays.filter(d=>d.hdr);
    const session=stream && desktopSession(stream,monitors,area);
    const hdr=monitors.length ? session?.hdr : undefined;
    let savingHdr=false, finding=false;
    let providePng: ((bytes?: Uint8Array) => void) | undefined;
    // 全屏窗口只有一个缩放比例，记录各物理屏的比例供选区导出时使用。
    if (windows) for (const display of frame.displays) {
      const center = { x: display.x + Math.floor(display.w / 2), y: display.y + Math.floor(display.h / 2) };
      display.scaleFactor = screen.getDisplayNearestPoint(screen.screenToDipPoint(center)).scaleFactor;
    }
    // 历史盘断开或繁忙时直接进入本次截图，不能拖住快捷键。
    const key = JSON.stringify(frame.displays);
    const empty = {screens:[] as string[],areas:[] as Box[]};
    const pages = await Promise.race([
      history.pages(key,historySettings).catch(error => { historyError(error); return empty; }),
      new Promise<typeof empty>(resolve => setTimeout(resolve,350,empty)),
    ]);
    let viewed: Awaited<ReturnType<CaptureHistory["screen"]>> & {index:number} | undefined;
    let historyShown=false;
    let wheelTime = 0;
    ipcMain.handle("desktop.action", async (event, name, value, auto) => {
      if (win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) throw Error("forbidden");
      switch (name) {
        case "live": historyShown=false;return;
        case "element":
          if (!session || historyShown || crop || savingHdr || finding) return;
          finding=true;
          try { return await session.element(value); } finally { finding=false; }
        case "savePng": {
          if (!saveImage || !crop || savingHdr || providePng) throw Error("save");
          const paused = crop;
          releaseScrollKeys();
          // 文件位置只留在主进程。选好位置后才写入成图，窗口关闭也会结束等待。
          const image = new Promise<Uint8Array | undefined>(resolve => { providePng=resolve; });
          try {
            return await saveImage(event.sender,"png",async () => {
              const bytes = await Promise.race([image,done]);
              if (!bytes || win.isDestroyed()) throw Error("image");
              return validate(bytes);
            });
          } finally {
            providePng=undefined;
            if (!win.isDestroyed()) registerScrollKeys(paused);
          }
        }
        case "png":
          providePng?.(value);
          return;
        case "hdr": {
          if (!hdr || historyShown || crop || savingHdr) throw Error("hdr");
          if (value?.format===undefined) return hdr(value);
          if (!saveImage || providePng || !checkHdr(value,monitors,area)) throw Error("hdr");
          savingHdr=true;
          try {
            return await saveImage(event.sender,value.format,async()=>{
              const data=await hdr(value);
              if (!Buffer.isBuffer(data)) throw Error("hdr");
              return data;
            });
          } finally { savingHdr=false; }
        }
        case "record": {
          if (!windows || crop || historyShown) throw Error("invalid");
          const session = await (await import("./recording/session")).prepareRecording(win,frame.displays,value.box,value.masks,close,owner,value.joined);
          return session.closed;
        }
        case "init": {
          if (!Number.isInteger(value) || value < 1 || value > pages.screens.length || !historySettings.historyLimit) throw Error("index");
          const item = await history.screen(pages.screens[value-1]);
          historyShown = true;
          viewed = { ...item,index:value };
          if (item.chunks.length) {
            win.webContents.send("desktop:size",area.w,area.h);
            for (const chunk of item.chunks) win.webContents.send("desktop:pixels",chunk);
          }
          win.webContents.send("desktop:end");
          return { ...frame,pixels:item.pixels,edit:item.edit };
        }
        case "ready":
          // 空页完全透明，冻结后的桌面不透明。首次读回仍可能拿到空帧。
          if (windows && !transparentFrames.has(win)) {
            while (!win.isDestroyed() && await surfaceAlpha(win)!==255) { /* 超时由截图窗口统一回收。 */ }
            if (win.isDestroyed()) return;
          }
          clearTimeout(timeout);
          // 铺满虚拟桌面后再锁定尺寸，避免系统把贴边框选当成拖动窗口边框。
          win.setResizable(false);
          if (win.isVisible()) win.setIgnoreMouseEvents(false);
          else win.showInactive();
          win.focus();
          // Windows 首次显示窗口会缩放整层。在框选期间先显示穿透的空页，避免贴图文字跟着变糊。
          if (windows && !owner.isDestroyed()) {
            const pin = preparePin(owner);
            void Promise.all([pin.loaded,pin.checked]).then(([,valid]) => {
              if (!valid || pinStandby !== pin || overlay !== win || win.isDestroyed()) return;
              pin.win.setIgnoreMouseEvents(true);
              pin.win.showInactive();
            });
          }
          scheduleWarmup(owner);
          return;
        case "finish": {
          if (value?.png) {
            const png = validate(value.png);
            let bounds: Box | undefined;
            if (value.pin === true && value.bounds) {
              const { x,y,w,h } = value.bounds;
              if (![x,y,w,h].every(Number.isInteger) || w<1 || h<1 || w>area.w+128 || h>area.h+128 ||
                x<area.x-64 || y<area.y-64 || x+w>area.x+area.w+64 || y+h>area.y+area.h+64) throw Error("bounds");
              bounds = { x,y,w,h };
            }
            // 等贴图已绘制且原位显示，再交还桌面。失败时保留编辑器供重试。
            if (value.pin === true) {
              // 跨屏拼图由贴图窗自动适配，没有原位边界时也要保留已遮挡的底图。
              const original = value.original ? validate(value.original) : undefined;
              await openPin(owner,png,words,validate,bounds,original);
              if (win.isDestroyed()) return;
              win.hide();
            } else if (value.feedback !== undefined) {
              if (layout.standalone || owner.isDestroyed()) throw Error("feedback");
              const feedback = feedbackPanels(value.feedback, png);
              // 从其他应用截图转反馈时，草稿所在窗口可能仍在后台。
              if (owner.isMinimized()) owner.restore();
              owner.show();
              result = { png:value.png, pin:false, feedback };
            } else result = { png:value.png, pin:false };
          }
          if (value && (historySettings.historyLimit || historySettings.areaLimit)) {
            const index = value.index ?? 0;
            const source = index === 0 ? { pixels:frame.pixels,chunks } : viewed?.index === index ? viewed : undefined;
            if (source) {
              const image = typeof value.edit === "string" && value.edit && historySettings.historyLimit ? {
                id:randomUUID(),edit:value.edit,pixels:source.pixels,chunks:source.chunks,replaces:pages.screens[index-1],
              } : undefined;
              void history.record(historySettings,key,value.rect,image).catch(historyError);
            }
          }
          close();
          return;
        }
        case "clearHistory": {
          const {pending} = await history.clear(["screens"]);
          pages.screens.length=0;
          viewed=undefined;
          return {pending};
        }
        case "aperture":
          if (providePng || (value !== undefined && (historyShown || savingHdr))) throw Error("invalid");
          return aperture(value);
        case "wheel":
        case "strip": {
          if (!crop) throw Error("crop");
          const [width, height] = win.getContentSize();
          const sx = area.w / width, sy = area.h / height;
          const {x,y,w,h} = pixelBox(crop,sx,sy);
          if (name === "wheel") {
            const step = ["up", "down", "left", "right"].indexOf(value);
            if (step < 0 || typeof auto !== "boolean" || !session || !win.isVisible()) throw Error("wheel");
            if (performance.now() - wheelTime < 100) return false;
            wheelTime = performance.now();
            return session.wheel({ x:area.x+x, y:area.y+y, w, h }, step, auto);
          }
          if (session) {
            try { return await session.strip({ x:area.x+x, y:area.y+y, w, h }); }
            catch (error) {
              // 退出时窗口和管道会立即关闭，丢弃在途帧，正常采集错误仍上报。
              if (!crop || win.isDestroyed()) return;
              throw error;
            }
          }
          return grab([area.x+x,area.y+y,w,h].map(String));
        }
        default: throw Error("invalid");
      }
    });
    // 首次冻结随像素结束标记发出，省去整屏画完后再往返查询一次。
    if (!win.isDestroyed()) {
      const cursor = screen.getCursorScreenPoint();
      const pointer = windows ? screen.dipToScreenPoint(cursor) : cursor;
      // 其他主窗口可能刚刚关掉了历史，按主进程当前配置决定是否需要序列化标注。
      win.webContents.send("desktop:start",{ ...frame,layout: { ...layout, settings:historySettings },count:pages.screens.length,areas:pages.areas,pointer });
    }
    await done;
    return result;
  } finally {
    clearTimeout(timeout);
    releaseScrollKeys();
    ipcMain.removeHandler("desktop.action");
    screen.off("display-metrics-changed", close);
    screen.off("display-added", close);
    screen.off("display-removed", close);
    if (pinStandby?.win.isVisible()) pinStandby.win.hide();
    close();
    overlay = undefined;
    scheduleWarmup(owner);
  }
}
