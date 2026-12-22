import { t as translate } from "i18next";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Crop, MessageSquareText, Keyboard, Settings2, Pin, MousePointer2, RotateCcw, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { showNotice } from "@/lib/message-dialog";
import { checkShortcut, shortcutOf } from "./shortcuts";
import type { CaptureSettings } from "../../../../electron/captureSettings";
import { collect, type Mode } from "./privacy";
import type { DesktopResult } from "../../../../electron/desktop";
import type { PersistImagesOptions, SavedImage } from "@/lib/clipboardImages";

const Session = React.lazy(() => import("./session"));
const modalSelector = '[aria-modal="true"],[data-cf-dialog-content],dialog[open]';
export type Destination = { key: string; input: HTMLTextAreaElement; options: PersistImagesOptions; append: (image: SavedImage) => void };
export type Request = { mode: Mode; target?: Destination; focus: HTMLElement | null; waitForMenu: boolean; desktop: () => Promise<DesktopResult | undefined> };

/** 应用内入口，快捷键避开终端和输入法。 */
export function useScreenshot(settings: CaptureSettings, target: () => Destination | undefined, openSettings: (focus: string) => void, disabled = false) {
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const { t } = useTranslation("capture");
  const [request, setRequest] = useState<Request>();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [error, displayError] = useState("");
  /** 同一贴图错误反复出现时也要恢复隐藏窗口。 */
  function setError(message: string) {
    displayError(message);
    if (message) window.host.app?.revealCaptureError?.();
  }
  const [captureConflict, setConflict] = useState("");
  const [recordConflict, setRecordConflict] = useState("");
  const conflict = [captureConflict, recordConflict].filter(Boolean).join(", ");

  const current = useRef(target);
  current.current = target;
  const { insert, feedback, pin, restore, record } = settings.shortcuts;
  /** 冻结目标，禁止异步保存串到另一个标签。 */
  function start(mode: Mode, recording = false) {
    if (request) return;
    const modal = Array.from(document.querySelectorAll(modalSelector)).at(-1);
    if (modal && mode === "feedback") return;
    const popovers = document.querySelectorAll<HTMLElement>("[popover]:popover-open");
    const waitForMenu = document.visibilityState === "visible" && document.hasFocus() &&
      (popovers.length > 0 || !!document.querySelector('[role="menu"],[role="tooltip"]'));
    popovers.forEach(el => el.hidePopover());
    // 弹窗下的输入框不可操作，双击只复制，保留原弹窗和草稿。
    const destination = modal ? undefined : current.current();
    setMenu(undefined);
    /** 普通截图从按键或点击直接发起，不等主界面重绘和编辑模块加载。 */
    async function grab() {
      const { units, full, regions } = collect();
      const box = modal?.getBoundingClientRect();
      const dialog = box?.width && box.height ? { x:box.x, y:box.y, w:box.width, h:box.height } : undefined;
      return window.host.capture.desktop({ full, units, regions, dialog, settings, record: recording, copyOnly: !destination });
    }
    let first = mode === "input" && !waitForMenu ? grab().catch(() => undefined) : undefined;
    /** 首次消费已在途的截图，失败后重试才重新取帧。 */
    function desktop() {
      const result = first ?? grab();
      first = undefined;
      return result;
    }
    setRequest({ mode, target: destination, focus: document.activeElement as HTMLElement, waitForMenu, desktop });
  }
  useEffect(() => {
    if (request) return;
    /** 输入法和快捷键录制期间让出按键。 */
    function key(e: KeyboardEvent) {
      if (disabledRef.current || e.isComposing || e.repeat || e.defaultPrevented) return;
      const combo = shortcutOf(e);
      if (!combo || (combo !== insert && combo !== feedback && combo !== pin && combo !== restore && combo !== record)) return;
      if (document.activeElement?.hasAttribute("data-cf-shortcut-recorder")) return;
      if (combo !== insert && document.querySelector(modalSelector)) return;
      const pinAction = combo === pin || combo === restore;
      if (pinAction && e.target instanceof Element && e.target.closest(".xterm")) return;
      if (!pinAction && checkShortcut(combo, combo === insert ? feedback : insert)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (combo === restore) void restorePin();
      else if (combo === pin) void pastePin();
      else if (combo === record) start("input", true);
      else start(combo === insert ? "input" : "feedback");
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [request, settings]);
  useEffect(() => {
    if (insert) void import("./session");
    setConflict("");
    const unsubscribe = window.host.capture.onShortcutConflict((keys, source) => (source === "recording" ? setRecordConflict : setConflict)(keys.join(", ")));
    void window.host.capture.bind();
    return unsubscribe;
  }, [insert,pin,restore,record]);
  useEffect(() => window.host.app?.onTrayCommand?.(({ action }) => {
    if (action === "input") start("input");
    if (action === "pin") void pastePin();
    if (action === "restore") void restorePin();
  }), [request, settings]);
  useEffect(() => window.host.capture.onShortcut(mode => {
    if (disabledRef.current) return;
    // 切回前台前已排队的全局按键也要避开快捷键录制。
    if (document.activeElement?.hasAttribute("data-cf-shortcut-recorder")) return;
    if (mode === "restore") void restorePin();
    else if (mode === "pin") void pastePin(); else start("input", mode === "record");
  }), [request, settings]);
  /** 没有可恢复贴图时不读取剪贴板。 */
  async function restorePin() {
    try { setError((await window.host.capture.restorePin()).ok ? "" : t("noClosedPin")); }
    catch { setError(t("storageError")); }
  }
  /** 已完成截图或剪贴板图片在独立置顶窗口中显示。 */
  async function pastePin(blob?: Blob) {
    try {
      await window.host.capture.pin(blob && new Uint8Array(await blob.arrayBuffer()));
      setError("");
    } catch { setError(t("emptyClip")); }
  }
  return {
    start, setMenu,
    overlay: <>
      <RecordingControls />
      {!disabled && conflict && <button className="fixed bottom-5 left-5 z-[9999] rounded bg-black/90 p-2 text-white" onClick={() => { setConflict(""); setRecordConflict(""); }}>{t("reserved")} {conflict} ×</button>}
      {menu && <CaptureMenu at={menu} pinKey={pin} restoreKey={restore} onRestore={restorePin} insertKey={insert} feedbackKey={feedback} onClose={() => setMenu(undefined)}
        onInsert={() => start("input")} onFeedback={() => start("feedback")} onSettings={focus => openSettings(focus ?? "capture")} onPin={pastePin}/>}
      {error && <button className="fixed bottom-5 left-5 z-[9999] rounded-apple bg-black/80 p-2 text-white" onClick={() => setError("")}>{error} ×</button>}
      {request && <React.Suspense fallback={null}><Session settings={settings} request={request} current={() => current.current()?.key} onPin={pastePin}
        dismiss={() => setRequest(undefined)}
        close={() => { setRequest(undefined); request.focus?.focus({ preventScroll: true }); }} /></React.Suspense>}
    </>,
  };
}

/** 独立订阅秒级状态，避免整个主窗口跟着计时器重绘。 */
function RecordingControls() {
  const { t } = useTranslation("capture");
  const [state, setState] = useState<import("../../../../electron/recording/region").RecordingStatus | null>(null);
  useEffect(() => window.host.capture.onRecording(setState), []);
  useEffect(() => {
    void window.host.capture.takeRecoveryNotices?.().then(notices => notices.forEach(showNotice));
  }, []);
  if (!state) return null;
  const { seconds, paused, lost, keys } = state;
  const time = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
  const { recording } = window.host.capture;
  return <div className="fixed left-1/2 top-2 z-[9999] flex w-max max-w-full -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border border-white/15 bg-zinc-900 px-3 py-1.5 text-xs text-white shadow-lg [-webkit-app-region:no-drag]">
    <span className={paused ? "text-amber-400" : "text-red-400"}>● {t(paused ? "rec.paused" : "barA.recording")}</span>
    <span className="tabular-nums">{time}</span>
    <button className="hover:underline" title={t("barA.remoteDesc")} onClick={() => recording("restore")}>{t("barA.restoreBar")}</button>
    <button className="hover:underline disabled:opacity-50" disabled={lost} title={keys.find(k => k === state.pauseKey)} onClick={() => recording("pause")}>{t(paused ? "rec.resume" : "rec.pause")}</button>
    <button className="rounded-lg bg-red-600 px-2 py-1 hover:bg-red-500" title={keys.find(k => k !== state.pauseKey)} onClick={() => recording("stop")}>{t("rec.stop")}</button>
  </div>;
}

/** 截图按钮的右键菜单。 */
function CaptureMenu({ onPin, pinKey, onRestore, restoreKey, at, insertKey, feedbackKey, onClose, onInsert, onFeedback, onSettings }: {
  onRestore: () => void; restoreKey?: string | null;
  onPin: () => void; at: { x: number; y: number }; pinKey: string | null; insertKey: string | null; feedbackKey: string | null;
  onClose: () => void; onInsert: () => void; onFeedback: () => void; onSettings: (focus?: string) => void;
}) {
  const [through, setThrough] = useState(0);
  useEffect(() => { void window.host.capture.throughPins().then(setThrough); }, []);
  useEffect(() => {
    const close = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.("[data-cf-capture-menu]")) onClose(); };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", onKey); window.removeEventListener("blur", onClose); };
  }, [onClose]);
  const item = "flex w-full items-center gap-2 rounded-apple-sm px-3 py-1.5 text-left text-sm text-[var(--cf-text-primary)] transition-all duration-apple-fast hover:bg-[var(--cf-surface-hover)]";
  /** 执行后关闭菜单。 */
  const run = (fn: () => void) => () => { onClose(); fn(); };
  const W = 228, H = through ? 296 : 260;
  return createPortal(
    <div data-cf-capture-menu role="menu" className="fixed z-[1300] min-w-[228px] rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] p-1.5 shadow-apple-lg backdrop-blur-apple dark:shadow-apple-dark-lg"
      style={{ left: Math.min(at.x, innerWidth - W - 8), top: Math.max(8, Math.min(at.y - H, innerHeight - H - 8)) }}>
      <button role="menuitem" className={item} onClick={run(onInsert)}>
        <Crop className="h-4 w-4 text-[var(--cf-text-muted)]" />{translate("capture:toInput")}
        {insertKey && <span className="ml-auto font-mono text-[11px] text-[var(--cf-text-muted)]">{insertKey}</span>}
      </button>
      <button role="menuitem" className={item} onClick={run(onFeedback)}>
        <MessageSquareText className="h-4 w-4 text-[var(--cf-text-muted)]" />{translate("capture:toFeedback")}
        {feedbackKey && <span className="ml-auto font-mono text-[11px] text-[var(--cf-text-muted)]">{feedbackKey}</span>}
      </button>
      <button role="menuitem" className={item} onClick={run(onPin)}><Pin size={16}/>{translate("capture:pinClip")}<span className="ml-auto text-xs opacity-60">{pinKey}</span></button>
      <button role="menuitem" className={item} onClick={run(onRestore)}><RotateCcw size={16}/>{translate("capture:restorePin")}<span className="ml-auto text-xs opacity-60">{restoreKey}</span></button>
      {through > 0 && <button role="menuitem" className={item} onClick={run(() => void window.host.capture.throughPins(true))}>
        <MousePointer2 size={16}/>{translate("capture:restoreMouse")} ({through})
      </button>}
      <div className="mx-2 my-1 h-px bg-[var(--cf-border)]" />
      <button role="menuitem" className={item} onClick={run(() => onSettings("records"))}><Trash2 size={16}/>{translate("capture:clearRecords")}</button>
      <button role="menuitem" className={item} onClick={run(() => onSettings("shortcut"))}>
        <Keyboard className="h-4 w-4 text-[var(--cf-text-muted)]" />{insertKey ? translate("capture:changeKey") : translate("capture:setKey")}
      </button>
      <button role="menuitem" className={item} onClick={run(() => onSettings())}>
        <Settings2 className="h-4 w-4 text-[var(--cf-text-muted)]" />{translate("capture:openSettings")}
      </button>
    </div>,
    document.body,
  );
}
