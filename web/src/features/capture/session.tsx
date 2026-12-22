import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CaptureSettings } from "../../../../electron/captureSettings";
import { FeedbackCenter } from "../feedback/center";
import { persistImages } from "@/lib/clipboardImages";
import { defaultPrivacy, type Unit } from "./privacy";
import { freeze, nextPaint, decode, type Capture } from "./image";
import { Editor } from "./editor";
import type { Request } from "./entry";

type Props = { request: Request; settings: CaptureSettings; current: () => string | undefined; onPin: (blob: Blob) => void; close: () => void; dismiss: () => void };
/** 标注、重截和移除共用释放路径，保留新版本仍在用的位图。 */
function release(old?: Capture | null, keep?: Capture | null) {
  if (!old) return;
  if (old.shot.bitmap !== keep?.shot.bitmap) old.shot.bitmap.close();
  for (const shape of old.shapes) if (shape.type === "image" && !keep?.shapes.some(s => s.type === "image" && s.bitmap === shape.bitmap)) shape.bitmap.close();
}

/** 限定在触发窗口的一轮截图或反馈。 */
export default function Session({ request, settings, current, onPin, close, dismiss }: Props) {
  const { t } = useTranslation("capture");
  const [feedback, setFeedback] = useState(request.mode === "feedback");
  const [capture, setCapture] = useState<Capture | null>(null);
  const [editing, setEditing] = useState<Capture>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [hidden, setHidden] = useState(true);
  const version = useRef(0);
  const saved = useRef<Capture | null>(null);
  /** 只有新图片成功才替换旧附件。 */
  function replace(next: Capture | null) {
    release(saved.current, next);
    saved.current = next;
    setCapture(next);
    setError("");
  }
  const pendingImage = useRef<Blob>();
  /** 外部图片和已合成的译图都作为新底图，不重复叠加旧标注。 */
  async function imageCapture(file:Blob, panels:Unit[] = []):Promise<Capture> {
    const bitmap=await decode(file);
    const k=Math.min(innerWidth/bitmap.width,innerHeight/bitmap.height,1);
    const full={x:0,y:0,w:bitmap.width*k,h:bitmap.height*k};
    const units = panels.map(({ box, ...unit }) => ({ ...unit, box:{ x:box.x*k, y:box.y*k, w:box.w*k, h:box.h*k } }));
    return {shot:{bitmap,regions:[full],units,full,external:true},rect:full,shapes:[],
      native:true,shadow:false,rounded:false,privacy:defaultPrivacy("feedback",settings)};
  }
  /** 等待菜单消失，并忽略旧请求。 */
  async function take(file?: Blob) {
    const ticket = ++version.current;
    setLoading(true);
    setHidden(!file);
    try {
      if (!feedback) {
        if (!pendingImage.current) {
          if (request.waitForMenu && document.visibilityState === "visible" && document.hasFocus()) await nextPaint();
          const result = await request.desktop();
          if (ticket !== version.current) return;
          if (result === undefined) throw Error("capture");
          if (!result) return close();
          const blob = new Blob([new Uint8Array(result.png)], { type: "image/png" });
          if (result.feedback) {
            // 只接收已合成的选区，沿用外图预览和手动检查提示，不重截桌面。
            setFeedback(true);
            const next = await imageCapture(blob, result.feedback);
            if (ticket !== version.current) return release(next);
            return replace(next);
          }
          pendingImage.current = blob;
        }
        return await insert(pendingImage.current);
      }
      const next=file ? await imageCapture(file) : await freeze("feedback",settings);
      if (ticket !== version.current) return release(next);
      if (file) setEditing(next);
      else replace(next);
    } catch (error) {
      if (ticket === version.current) setError(t(error instanceof Error && error.message === "layout" ? "layout" : "failed"));
    }
    finally {
      if (ticket === version.current) { setHidden(false); setLoading(false); }
    }
  }
  useEffect(() => {
    // 跳过开发模式下立即卸载的那一次挂载。
    const ticket = version.current;
    queueMicrotask(() => { if (ticket === version.current) void take(); });
    return () => { version.current++; release(saved.current); };
  }, []);
  // 取图失败不能一直占用截图入口。待插入的图片仍保留，供用户重试或明确关闭。
  useEffect(() => {
    if (feedback || loading || !error || pendingImage.current) return;
    const timer = window.setTimeout(dismiss, 10000);
    return () => window.clearTimeout(timer);
  }, [feedback, loading, error]);
  /** 通过已有的附件保存逻辑写入当前草稿。 */
  async function insert(blob: Blob) {
    const target = request.target;
    if (!blob || !target || target.key !== current()) throw Error("target");
    const previewUrl = URL.createObjectURL(blob);
    try {
      const [image] = await persistImages([{ id: crypto.randomUUID(), blob, previewUrl, type: blob.type, size: blob.size }], target.options, true);
      if (!image?.saved || !image.winPath) throw Error("save");
      if (target.key !== current() || !target.input.isConnected) {
        await window.host.images?.trash({ winPath: image.winPath });
        throw Error("target");
      }
      target.append(image);
      close();
      target.input.focus({ preventScroll: true });
    } catch (e) { URL.revokeObjectURL(previewUrl); throw e; }
  }
  return <>
    {feedback && <FeedbackCenter capture={capture} setCapture={replace} loading={loading} error={error} visible={!hidden && !editing}
      retake={() => take()} onClose={close} onImage={take} editShot={() => setEditing(capture ?? undefined)} />}
    {/* 下层可能仍有原生弹窗，标注也要进入顶层才能接收鼠标和键盘。 */}
    {editing && <dialog aria-label={t("edit")} className="border-0 bg-transparent p-0 backdrop:bg-transparent" onCancel={e => e.preventDefault()}
      ref={dialog => { if (dialog && !dialog.open) dialog.showModal(); }}>
      <Editor initial={editing} feedback onPin={blob => {
        onPin(blob);
        release(editing, capture);
        setEditing(undefined);
      }} onConfirm={async (next,image) => {
        if (image) {
          replace(await imageCapture(image));
          release(next,capture);
        } else replace(next);
        setEditing(undefined);
      }}
        onCancel={() => { release(editing, capture); setEditing(undefined); }} />
    </dialog>}
    {!feedback && !loading && error && <div className="fixed left-1/2 top-10 z-[9999] rounded-apple bg-black/90 p-4 text-white">{error} <button onClick={() => take()}>{t("retry")}</button> <button onClick={close}>×</button></div>}
  </>;
}
