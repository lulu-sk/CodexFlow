import { app, BrowserWindow, dialog, ipcMain, nativeImage, net, screen, shell } from "electron";
import { readClipboardPNG, writeClipboardPNG } from "../images";
import { stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { captureName, DEFAULT_CAPTURE, historyKinds } from "../captureSettings";
import { historyPath, validBox } from "../captureHistory";
import { hasHdr, type SaveHdr } from "../desktopHdr";
import { release } from "node:os";
import { clearOpenPins, desktopHelper, desktopHistory, focusedPinGroup, historyError, isEditor, openDesktop, openPin, prepareDesktop, setDesktopHistory, throughPins, type DesktopLayout } from "../desktop";
import { registerCaptureShortcuts } from "./captureShortcuts";
import { detect, selectableWords } from "./ocr";
import { recentCapture } from "./recentCapture";
import type { TranslationResult } from "./translationLanguages";
import { prepareReader, readCapture } from "./reader";
import { translateText } from "./translate";

export type Feedback = {
  id: string;
  category: "bug" | "idea" | "other";
  text: string;
  contact: string;
  diagnostics?: { version: string; system: string };
  png?: Uint8Array;
};

/** 可用启动环境覆盖官方地址，空值关闭，地址错误时不回退到公网。 */
function endpoint() {
  try {
    const url = new URL(process.env.CODEXFLOW_FEEDBACK_URL ?? "https://codexflow-feedback.codelukedev.workers.dev/feedback");
    if (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")) return url;
  } catch { return undefined; }
}

/** 只上传最后确认的字段。 */
async function submit(data: Feedback) {
  const url = endpoint();
  if (!url || !data || typeof data.text !== "string" || !data.text.trim() || data.text.length > 4000 ||
    typeof data.contact !== "string" || data.contact.length > 200 || !["bug", "idea", "other"].includes(data.category) ||
    !/^[a-f0-9-]{36}$/.test(data.id)) throw Error("invalid");
  const { id, category, text, contact, diagnostics, png } = data;
  if (png && (!(png instanceof Uint8Array) || png.length > 5 * 1024 ** 2)) throw Error("size");
  const res = await net.fetch(url.href, {
    method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(25000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, category, text, contact,
      diagnostics: diagnostics && { version: diagnostics.version, system: diagnostics.system },
      png: png && Buffer.from(png).toString("base64") }),
  });
  if (res.status === 429) throw Error("feedback.quota");
  if (!res.ok) throw Error("failed");
  const receipt = await res.json() as { id: string; issue: number };
  if (receipt.id !== id || !Number.isSafeInteger(receipt.issue) || receipt.issue < 1) throw Error("receipt");
  return receipt.issue;
}

/** 固定位置失效后回到上次成功保存的目录，首次使用系统图片目录。 */
async function saveLocation(...folders: (string | undefined)[]) {
  for (const folder of new Set(folders)) {
    if (typeof folder !== "string" || !isAbsolute(folder)) continue;
    // 断开的共享盘可能数十秒才报错，不能一直挡住另存为和历史操作。
    const valid = stat(folder).then(s => s.isDirectory(), () => false);
    if (await Promise.race([valid, delay(750, false, { ref: false })])) return folder;
  }
  return app.getPath("pictures");
}

/** 桌面采集仅从主窗口发起，反馈截图固定为调用方的可见页面。 */
export function registerCapture(allowed: (win: BrowserWindow) => boolean, settings: Pick<typeof import("../settings"), "getSettings" | "updateSettings">, disabled = () => false, conflicts?: (keys: string[]) => void) {
  let started = false;
  /** 只识别通过签名、尺寸和体积检查的贴图。 */
  const words = (data: Uint8Array) => selectableWords(desktopHelper,checkImage(data));
  /** 恢复失败时放回已关闭列表，避免下次启动反复打开坏图。 */
  async function restore(owner: BrowserWindow, openId?: string) {
    const config = settings.getSettings().capture ?? DEFAULT_CAPTURE;
    const history = desktopHistory();
    const saved = await history.takePin(config.pinOrder,focusedPinGroup(),openId);
    if (!saved) return {ok:false};
    const {pin,png,original} = saved;
    try {
      const box = pin.bounds;
      const visible = validBox(box) && box.w <= 32768 && box.h <= 32768 && screen.getAllDisplays().some(d => {
        const b = process.platform === "win32" ? screen.dipToScreenRect(null,d.bounds) : d.bounds;
        return box.x < b.x+b.width && box.y < b.y+b.height && box.x+box.w > b.x && box.y+box.h > b.y;
      });
      await openPin(owner,checkImage(png),words,checkImage,visible ? box : undefined,original && checkImage(original),{pin,history,startup:!!openId});
      return {ok:true};
    } catch (error) {
      await history.updatePin(config,pin.id,pin,"close");
      throw error;
    }
  }
  /** 每个实例仅在第一个主窗口就绪后恢复一次。 */
  async function restoreStartup(owner: BrowserWindow) {
    const ids = await desktopHistory().startup(settings.getSettings().capture ?? DEFAULT_CAPTURE);
    for (const id of ids) {
      if (owner.isDestroyed()) break;
      await restore(owner,id).catch(historyError);
    }
  }
  /** 普通截图和无响应时的独立截图共用图片校验和贴图识别。 */
  function desktop(owner: BrowserWindow, layout: DesktopLayout) {
    return openDesktop(owner, layout, checkImage, words, save);
  }
  const bind = registerCaptureShortcuts(allowed, () => (settings.getSettings().capture ?? DEFAULT_CAPTURE).shortcuts, owner => {
    const { capture = DEFAULT_CAPTURE } = settings.getSettings();
    // 无法读取页面布局时，已启用遮挡的用户先保护整个主窗口，可在编辑器中手动揭开。
    const full = { x: 0, y: 0, w: 1, h: 1 };
    const group = capture.mask.input[0];
    const units = group ? [{ id: group + ":window", group, box: full }] : [];
    void desktop(owner, { full, units, settings: capture, copyOnly: true, standalone: true })
      .catch(error => console.warn("[capture] 独立截图失败", error));
  }, disabled, conflicts);
  app.on("browser-window-focus", (_, win) => {
    if (isEditor(win.webContents)) {
      try { prepareReader(); } catch { /* 请求时仍能回退系统识别。 */ }
    }
  });
  const lastTranslation=recentCapture<TranslationResult>();
  /** 先确认保存位置再编码。仅桌面截图会话能递交 HDR 编码请求。 */
  const save = async (
    sender: Electron.WebContents, format: Parameters<SaveHdr>[1] | "png", encode: () => Promise<Buffer>,
  ) => {
    const { capture = DEFAULT_CAPTURE, captureLastSaveFolder } = settings.getSettings();
    const folder = await saveLocation(capture.saveFolder, captureLastSaveFolder);
    const name = captureName(capture.datedName).slice(0,-3)+format;
    const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(sender)!, {
      defaultPath: join(folder,name), filters: [{ name: format==="jpg" ? "Ultra HDR JPEG" : format.toUpperCase(), extensions: [format] }],
    });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath,await encode());
    const savedFolder = dirname(result.filePath);
    if (savedFolder !== captureLastSaveFolder) settings.updateSettings({ captureLastSaveFolder: savedFolder });
    return true;
  };
  const actions = {
    throughPins: (_: Electron.WebContents, restore: unknown) => throughPins(restore === true),
    bind: (sender: Electron.WebContents) => {
      const owner = BrowserWindow.fromWebContents(sender)!;
      setDesktopHistory(settings.getSettings().capture ?? DEFAULT_CAPTURE);
      prepareDesktop(owner);
      bind(owner);
      if (!started) {
        started = true;
        void restoreStartup(owner).catch(historyError);
      }
    },
    recordingStorage: async (_: Electron.WebContents, revision?: unknown) => {
      if (revision !== undefined && typeof revision !== "string") throw Error("invalid");
      const folder = settings.getSettings().capture?.recording?.folder || app.getPath("videos");
      const { recordingStorage } = await import("../recording/storage");
      return recordingStorage(app.getPath("userData"), folder, revision);
    },
    storage: async () => ({
      ok: true,
      lastFolder: await saveLocation(settings.getSettings().captureLastSaveFolder),
      attachments: join(app.getPath("userData"), "assets"),
      history: await desktopHistory().info(settings.getSettings().capture).catch(error => { historyError(error); return undefined; }),
      hdr: await hasHdr(desktopHelper),
    }),
    historyLocation: (_: Electron.WebContents, folder: unknown) => {
      if (typeof folder !== "string" || !isAbsolute(folder)) return {ok:false};
      try { return {ok:true, path:historyPath(app.getPath("userData"),folder)}; }
      catch { return {ok:false}; }
    },
    restorePin: (sender: Electron.WebContents) => restore(BrowserWindow.fromWebContents(sender)!),
    clearHistory: async (_: Electron.WebContents, request: { kinds?:unknown; revision?:unknown }) => {
      const {kinds,revision} = request ?? {};
      if (typeof revision !== "string" || !Array.isArray(kinds) || !kinds.length || kinds.length > historyKinds.length || !kinds.every(k => historyKinds.includes(k))) return {ok:false};
      const history = desktopHistory();
      const {openIds} = await history.clear(kinds,revision);
      if (openIds.size) clearOpenPins(history,openIds);
      return { ok: true };
    },
    save: async (sender: Electron.WebContents, bytes: Uint8Array) => {
      const png = checkImage(bytes);
      return save(sender,"png",async()=>png);
    },
    desktop: async (sender: Electron.WebContents, layout: DesktopLayout) => {
      if (!layout?.full || layout.standalone || !Array.isArray(layout.units) || layout.units.length > 10000) throw Error("layout");
      const owner = BrowserWindow.fromWebContents(sender)!;
      return desktop(owner, layout);
    },
    detect: (_: Electron.WebContents, bytes: Uint8Array) => detect(desktopHelper, checkImage(bytes)),
    frame: async (sender: Electron.WebContents) => {
      const image = await sender.capturePage();
      if (image.isEmpty()) throw Error("empty");
      const scaleFactor = Math.max(...image.getScaleFactors());
      const { width, height } = image.getSize(scaleFactor);
      if (width * height > 32000000) throw Error("size");
      // Windows 大窗口避免同步压缩阻塞主进程，其他平台像素顺序不固定。
      if (process.platform === "win32" && width * height >= 3000000) {
        const bgra = image.toBitmap({ scaleFactor });
        if (bgra.length === width * height * 4) return { width, height, bgra };
      }
      return { png: image.toPNG({ scaleFactor }) };
    },
    info: () => ({ enabled: !!endpoint(), version: app.getVersion(), system: process.platform + " " + release() }),
    submit: (_: Electron.WebContents, value: Feedback) => submit(value),
    issue: (_: Electron.WebContents, id: number) => {
      if (!Number.isSafeInteger(id) || id < 1) throw Error("invalid");
      return shell.openExternal("https://github.com/lulu-sk/CodexFlow/issues/" + id);
    },
    copy: (_: Electron.WebContents, bytes: Uint8Array) => {
      const image = nativeImage.createFromBuffer(checkImage(bytes));
      if (image.isEmpty()) throw Error("empty");
      return writeClipboardPNG(image.toPNG());
    },
    pin: async (sender: Electron.WebContents, bytes?: Uint8Array) => {
      const png = bytes ?? await readClipboardPNG();
      if (!png) throw Error("empty");
      return openPin(BrowserWindow.fromWebContents(sender)!, checkImage(png), words,checkImage);
    },
    ocr: (_: Electron.WebContents, bytes: Uint8Array) => readCapture(desktopHelper, checkImage(bytes),false),
    selectWords: (_: Electron.WebContents, bytes: Uint8Array) => readCapture(desktopHelper, checkImage(bytes),true),
    translationLocales: () => app.getPreferredSystemLanguages(),
    translate: (_: Electron.WebContents, value: Parameters<typeof translateText>[0]) =>
      translateText(value,value?.provider==="google" ? (url,options)=>net.fetch(url,options) : fetch,lastTranslation),
  };
  for (const [name, action] of Object.entries(actions)) {
    ipcMain.handle("capture." + name, (event, value) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const editor = isEditor(event.sender) && ["copy", "save", "ocr", "detect", "selectWords", "translate", "translationLocales"].includes(name);
      if (!win || (!editor && !allowed(win)) || event.senderFrame !== event.sender.mainFrame) throw Error("forbidden");
      return action(event.sender, value as never);
    });
  }
  return bind;
}

/** 检查图片签名和解码上限。 */
export function checkImage(value: Uint8Array) {
  if (!(value instanceof Uint8Array) || value.length < 33 || value.length > 64 * 1024 ** 2) throw Error("size");
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.length);
  if (bytes.toString("hex", 0, 8) !== "89504e470d0a1a0a" || !bytes.readUInt32BE(16) || !bytes.readUInt32BE(20) || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 32000000) throw Error("image");
  return bytes;
}
