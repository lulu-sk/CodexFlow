import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Download, FolderOpen, Headphones, Link2, Loader2, MoreHorizontal, MousePointerClick, Pause, Play, Scissors, Trash2, Volume2, VolumeX, X } from "lucide-react";
import type { Config } from "../../../../electron/recording/region";
import type { Status } from "./recorder";
import { useRecorderShape } from "./recorder-shape";
import { audition, input, overlay, safeCuts, visibleEvents, type Style } from "./recording-media";
import { arrange, outputTime, segmentAt, speeds, splitClip, trimClip, type Clip } from "./recording-edits";

import { Btn, Confirm, Pop, Slider, Switch, Tip } from "./recorder-controls";
import { isTyping } from "./recording-hints";
import Timeline, { clock } from "./recording-timeline";

// 空值表示左键、右键和滚轮各用一种颜色。
const swatches = ["", "#ff5533", "#ffd60a", "#30d158", "#0a84ff", "#ffffff"];
// 播放器按微秒取整，向选区内偏移 0.1 毫秒，避免落在前一帧并反复跳回起点。
const previewInset = 0.0001;
const button = "flex items-center justify-center gap-1.5 rounded-apple-sm bg-white/[0.08] py-1.5 text-xs hover:bg-white/15";
const section = "border-t border-white/[0.07] px-4 py-3";
const heading = "mb-2 flex items-center gap-2 text-[12px] font-apple-semibold text-white/85";
const selectClass = "rounded-apple-sm bg-white/[0.08] px-1.5 py-1 text-xs hover:bg-white/15";
const check = <span className="flex size-5 items-center justify-center rounded-full bg-[#30d158]"><Check size={13} strokeWidth={3} className="text-black" /></span>;

/** 主片与导出副本始终是不同的文件。 */
export default function Result({ s, c }: { s: Status; c: Config }) {
  const { t } = useTranslation("capture"),
    api = window.recorder!,
    label = (name: string) => t("rec." + name);
  const [editing, edit] = useState(false),
    [note, notify] = useState("");
  const events = s.events;
  // 与录制端一致，默认大小跟随屏幕缩放。
  const [originalStyle] = useState<Style>(() => ({ size: Math.round(20 * devicePixelRatio), color: "", duration: 1400,
    bottom: Math.round(36 * devicePixelRatio), clicks: true, keys: true }));
  const [style, setStyle] = useState<Style>(originalStyle);
  const [time, at] = useState(0), [playing, play] = useState(false);
  const [menu, open] = useState(false), [confirming, setConfirming] = useState<false | "delete" | "trash">(false);
  const [hasMix, foundMix] = useState(false);
  const duration = s.elapsed / 1000, aspect = c.box.w / c.box.h, fps = s.fps || c.fps;
  const mixed = !s.tracks.length && hasMix && !s.stemsFailed && s.warning !== "stems";
  const tracks = useMemo(() => mixed ? [-1] : s.tracks, [s.tracks, mixed]);
  const audio = s.url + (mixed ? "video" : "tracks");
  const full = { start: 0, end: duration };
  const [clips, setClips] = useState<Clip[]>([{ ...full, bounds: full }]),
    [cuts, setCuts] = useState<Awaited<ReturnType<typeof safeCuts>>>(),
    [selected, select] = useState(0), [speed, setSpeed] = useState(1),
    [dragging, setDragging] = useState(false),
    [mix, adjust] = useState<(number | undefined)[]>();
  const invalid = cuts?.indexOf(null) ?? -1, ready = !!cuts && invalid < 0;
  const encode = cuts?.some(cut => cut?.encode);
  const aligned = useMemo(() => clips.map((clip, i) => {
    const cut = cuts?.[i];
    return cut ? { ...clip, start: cut.start, end: cut.end, snap: 0 } : clip;
  }), [clips, cuts]);
  // 刻度保留被裁掉的画面，成片时长和导出只计算保留的部分。
  const view = useMemo(() => arrange(clips.map(clip => ({ ...clip, ...clip.bounds })), speed), [clips, speed]);
  const span = outputTime(view.at(-1)!);
  const parts = useMemo(() => arrange(aligned, speed), [aligned, speed]);
  const part = parts[selected], last = parts.at(-1)!, len = outputTime(last);
  // 仅覆盖实际调过的轨道，其余轨道沿用录制时的音量曲线。
  const curves = useMemo(() => tracks.map((source, i) => {
    if (mix?.[i] !== undefined) return [[0, mix[i]]];
    if (source === -1) return [[0, 100]];
    const steps = (s.changes ?? []).filter(([, id]) => id === source).map(([ms, , gain]) => [ms, gain]);
    return [[0, c.gains[source]], ...steps];
  }), [tracks, s.changes, mix, c.gains]);
  const [progress, setProgress] = useState<number>(),
    [saved, save] = useState({ key: "", path: "", bytes: 0 });
  const video = useRef<HTMLVideoElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    playhead = useRef<HTMLDivElement>(null),
    controller = useRef<AbortController>();
  const movie = useMemo(() => input(s.url + "video"), [s.url]);
  const [solo, listen] = useState<number>();
  const [stageWidth, fit] = useState(560);
  const stage = useRef<HTMLDivElement>(null);
  const reviewPanel = useRef<HTMLDivElement>(null);
  const busy = progress !== undefined;
  // 删除确认期间屏蔽整个剪辑页，包括键盘焦点与辅助功能操作。
  useLayoutEffect(() => {
    if (reviewPanel.current) reviewPanel.current.inert = !!confirming;
  }, [confirming, editing]);
  useLayoutEffect(() => {
    if (!editing || !stage.current) return;
    const observer = new ResizeObserver(([{ contentRect }]) => fit(Math.min(contentRect.width, contentRect.height * aspect)));
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, [editing, aspect]);
  const card = useRecorderShape(true, editing || !!confirming || menu, note);
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => notify(""), 3500);
    return () => clearTimeout(timer);
  }, [note]);
  useEffect(() => {
    let active = true;
    if (!s.tracks.length) void movie.getPrimaryAudioTrack().then(track => { if (active) foundMix(!!track); }).catch(() => {});
    return () => { active = false; };
  }, [s.tracks, movie]);
  useEffect(() => {
    const v = video.current;
    if (!editing || !v || !ready || !tracks.length || (!mix && solo === undefined)) return;
    const gains = solo === undefined ? curves : tracks.map((_, i) => [[0, solo === i ? 100 : 0]]);
    let abort: AbortController | undefined;
    const stop = () => abort?.abort();
    /** 跳转后重新以播放器当前时间为准。 */
    function play() {
      stop();
      if (v!.paused) return;
      abort = new AbortController();
      void audition(v!, audio, gains, parts, abort.signal).catch(() => notify("audio"));
    }
    v.muted = true;
    v.addEventListener("playing", play);
    v.addEventListener("seeking", stop);
    v.addEventListener("pause", stop);
    play();
    return () => {
      stop();
      v.muted = false;
      v.removeEventListener("playing", play);
      v.removeEventListener("seeking", stop);
      v.removeEventListener("pause", stop);
    };
  }, [mix, solo, editing, ready, parts, tracks, curves, audio]);
  useEffect(() => () => movie.dispose(), [movie]);
  useEffect(() => {
    if (!tracks.length) {
      adjust(undefined);
      listen(undefined);
    }
  }, [tracks.length]);
  useEffect(() => {
    if (cuts || dragging) return;
    const abort = new AbortController();
    void safeCuts(movie, clips, abort.signal, !s.hdr).then(value => {
      if (!abort.signal.aborted) setCuts(value);
    }).catch(() => { if (!abort.signal.aborted) notify("failed"); });
    return () => abort.abort();
  }, [movie, clips, dragging, cuts, s.hdr]);
  useEffect(() => {
    const v = video.current, ctx = canvas.current?.getContext("2d");
    if (!v || !ctx || !editing) return;
    let id = 0, held = false;
    /** 连续切点只切换倍速，遇到空隙才跳转，暂停时不持续刷新画布。 */
    function paint() {
      cancelAnimationFrame(id);
      const i = v!.paused ? selected : segmentAt(parts, v!.currentTime);
      const current = parts[i];
      if (ready && !v!.paused) {
        if (i !== selected) select(i);
        if (v!.playbackRate !== current.speed) v!.playbackRate = current.speed;
        if (v!.currentTime < current.start) v!.currentTime = current.start + previewInset;
        else if (v!.currentTime >= current.end) {
          v!.pause();
          v!.currentTime = current.end - previewInset;
        }
        // 只移动播放头，不让音轨和整个面板跟着每帧重绘。
        if (playhead.current) playhead.current.style.left = outputTime(view[i], v!.currentTime) / span * 100 + "%";
      }
      // 播放器会提前合成后续画面。只在跳切前用现有提示层保留一帧，声音和时钟继续走到切点。
      const cut = current.end < (parts[i + 1]?.start ?? duration) - 0.001;
      const hold = ready && cut && !v!.paused && v!.readyState >= 2 && current.end - v!.currentTime <= current.speed * 0.05;
      if (!v!.seeking && !(held && hold)) {
        if (events.length || held) ctx!.clearRect(0, 0, c.box.w, c.box.h);
        if (hold) ctx!.drawImage(v!, 0, 0, c.box.w, c.box.h);
        if (events.length) overlay(ctx!, events, style, v!.currentTime, current.runStart);
        held = hold;
      }
      if (!v!.paused) id = requestAnimationFrame(paint);
    }
    if (!events.length) ctx.clearRect(0, 0, c.box.w, c.box.h);
    paint();
    v.addEventListener("seeked", paint);
    v.addEventListener("play", paint);
    return () => {
      cancelAnimationFrame(id);
      v.removeEventListener("seeked", paint);
      v.removeEventListener("play", paint);
    };
  }, [editing, events, style, ready, parts, selected, c.box, view, span, duration]);
  const visible = useMemo(() => ready ? visibleEvents(events, parts, style) : [], [events, ready, parts, style]);
  // 主进程将原片时长向上取整到毫秒。仅切开、不改内容时可直接使用原片。
  const trimmed = parts[0].start > 0 || duration - last.end >= 0.001 || parts.some((p, i) => i && p.start !== parts[i - 1].end);
  const changed = !!mix || trimmed || parts.some(p => p.speed !== 1);
  const key = useMemo(() => ready ? JSON.stringify({ parts, visible, style, mix }) : "", [ready, parts, visible, style, mix]),
    version = key && saved.key === key ? saved.path : "",
    needsExport = !version && (visible.length > 0 || changed);
  /** 文件丢失和剪贴板被占用均明确提示。 */
  async function action(op: string, value?: string | number) {
    try {
      const ok = await api.call<boolean | void>(op, value);
      notify(op === "copy" || op === "path" ? "copied" : ok === true ? "saved" : "");
    } catch (error) {
      if (value && value === version && /missing$/.test(String(error))) save({ key: "", path: "", bytes: 0 });
      notify(op === "saveAs" || op === "trash" ? "failed" : "missing");
    }
  }
  /** 导出前固定编辑快照，取消后保留原片。 */
  async function generate(solo?: number, after = "copy", share = false) {
    if (!ready || controller.current) return;
    video.current?.pause();
    setProgress(0);
    notify("");
    const abort = (controller.current = new AbortController());
    let worker: Worker | undefined;
    try {
      const job = (worker = new Worker(new URL("./recording-export.worker.ts", import.meta.url), { type: "module" }));
      const path = await new Promise<string>((resolve, reject) => {
        job.onerror = reject;
        job.onmessage = async ({ data }) => {
          if (data.failed) return reject(Error("export"));
          if (data.path) return resolve(data.path);
          if (data.progress !== undefined) return setProgress(data.progress);
          if (!["create", "write", "seal", "publish", "cancel"].includes(data.op)) return reject(Error("invalid"));
          try {
            if (abort.signal.aborted && data.op !== "cancel") throw Error("cancel");
            job.postMessage({ ok: true, value: await api.call(data.op, data.value) });
          } catch {
            job.postMessage({ ok: false });
          }
        };
        abort.signal.onabort = () => job.postMessage({ abort: true });
        job.postMessage({
          op: "start",
          url: s.url,
          parts,
          events: visible,
          style,
          gains: solo === undefined && mix ? curves : undefined,
          solo, mixed, share, encode,
        });
      });
      if (solo !== undefined) notify("saved");
      else {
        const bytes = await api.call<number>("fileBytes", path);
        if (!share) save({ key, path, bytes });
        if (!abort.signal.aborted) await action(after, path);
      }
    } catch {
      await api.call("cancel").catch(() => {});
      if (!abort.signal.aborted) notify("failed");
    } finally {
      controller.current = undefined;
      worker?.terminate();
      setProgress(undefined);
    }
  }
  const source = version || s.file;
  const name = source.split(/[\\/]/).pop();
  const folder = s.file.slice(0, Math.max(s.file.lastIndexOf("/"), s.file.lastIndexOf("\\")));
  const bytes = version ? saved.bytes : s.fileBytes;
  const info = <>{s.hdr && (version && visible.length ? "SDR · H.264 · " : "HDR · HEVC Main 10 · ")}{c.box.w} × {c.box.h}{s.fps && <> · {s.fps} {t("reviewA.frames")}</>}{!!bytes && <> · {(bytes / 1048576).toFixed(1)} MB</>}</>;
  const lanes = useMemo(() => tracks.map((id, i) => {
    const active = c.gains.flatMap((g, j) => g >= 0 ? [j] : []);
    const sourceId = id === -1 && active.length === 1 ? active[0] : id;
    return {
      name: sourceId < 0 ? t("reviewA.mix") : t("rec." + [active.includes(1) ? "other" : "system", "appSound", "mic"][sourceId]),
      gain: curves[i][0][1], curve: curves[i], muted: solo !== undefined && solo !== i,
    };
  }), [tracks, curves, c.gains, solo, t]);
  /** 只在用户实际修改音量时改写录制曲线。 */
  function gain(i: number, value: number) {
    adjust(tracks.map((_, k) => k === i ? value : mix?.[k]));
  }
  /** 只有定位操作改变预览帧，裁剪手柄和播放头互不牵动。 */
  function position(time: number, index: number) {
    const v = video.current;
    if (busy) return;
    v?.pause();
    if (v && Math.abs(v.currentTime - time) > 1e-6) v.currentTime = time;
    at(time);
    select(index);
  }
  /** 端点变动即停用旧导出，松手后再读取真实帧边界。 */
  function update(next: Clip[], index: number, time?: number) {
    if (busy) return;
    setCuts(undefined);
    setClips(next);
    if (time !== undefined) position(time, index);
    else video.current?.pause();
  }
  /** 只改当前段，保留其他片段和倍速。 */
  function trim(value: number, end: boolean, snap = 0) {
    const next = aligned.slice();
    const clip = trimClip(next[selected], value, end, fps, snap);
    if (Math.round(clip.start * fps) === Math.round(part.start * fps) && Math.round(clip.end * fps) === Math.round(part.end * fps)) return;
    next[selected] = clip;
    update(next, selected);
  }
  /** 切开后两侧至少各留一帧。 */
  function canSplit(at: number) {
    const frame = Math.round(at * fps);
    return ready && frame > Math.round(part.start * fps) && frame < Math.round(part.end * fps);
  }
  /** 新片段继承原片段的倍速设置。播放中按实时位置切开。 */
  function split() {
    const point = Math.round((video.current?.currentTime ?? time) * fps) / fps;
    if (!canSplit(point)) return;
    const next = aligned.slice(), clip = next[selected];
    next.splice(selected, 1, ...splitClip(clip, point));
    update(next, selected + 1, point);
  }
  /** 只移除剪辑列表中的片段，不修改原文件。 */
  function removePart() {
    if (parts.length < 2) return;
    const next = aligned.filter((_, i) => i !== selected);
    const index = Math.min(selected, next.length - 1);
    // 只剩一段时让唯一的倍速控件接管现有速度。
    if (next.length === 1 && next[0].speed !== undefined) {
      setSpeed(next[0].speed);
      next[0] = { ...next[0], speed: undefined };
    }
    update(next, index, index === selected ? next[index].start : next[index].end);
  }
  /** 还原时间轴，不影响独立调音和键鼠提示。 */
  function reset() {
    setSpeed(1);
    update([{ ...full, bounds: full }], 0, 0);
  }
  /** 从当前播放头继续，到成片末尾后从首段重播。 */
  function toggle() {
    const v = video.current;
    if (!v || !ready || busy) return;
    if (!v.paused) return v.pause();
    const current = v.currentTime >= last.end - 0.001 ? parts[0] : parts[segmentAt(parts, v.currentTime)];
    // 单帧直接显示保留画面，等待下一次屏幕刷新再暂停会越过终点。
    if (current === last && current.end - current.start <= 1 / fps + previewInset)
      return position(current.end - previewInset, parts.length - 1);
    if (v.currentTime >= last.end - 0.001 || v.currentTime < current.start) v.currentTime = current.start + previewInset;
    v.playbackRate = current.speed;
    void v.play().catch(() => notify("failed"));
  }
  /** 卡片与剪辑窗口共用修改和导出状态，关闭剪辑只停止播放。 */
  function review(on: boolean) {
    video.current?.pause();
    play(false);
    listen(undefined);
    open(false);
    setDragging(false);
    edit(on);
  }
  useEffect(() => {
    /** 键盘操作按弹层、剪辑、卡片顺序逐层退出。 */
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) {
        if (confirming) setConfirming(false);
        else if (menu) open(false);
        else if (editing) review(false);
        else void action("close");
      } else if (editing && !busy && !dragging && !confirming && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
        const command = e.code === "Space" ? toggle : e.code === "Delete" ? removePart : e.ctrlKey && e.code === "KeyB" ? split : undefined;
        if (command) {
          e.preventDefault();
          if (!e.repeat) command();
        }
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  /** 原片始终保留。需要提示或剪辑时先生成，再把实际发布的文件交给复制或另存。 */
  function output(op: "copy" | "saveAs" | "path") {
    open(false);
    if (busy || !ready) return;
    if (needsExport) void generate(undefined, op);
    else void action(op, version);
  }
  const copy = <button data-rec="copy" disabled={busy || !ready} onClick={() => output("copy")}
    className={"primary relative flex items-center justify-center overflow-hidden bg-[var(--cf-accent)] font-apple-medium text-white hover:bg-[var(--cf-accent-hover)] disabled:cursor-default " + (editing ? "h-10 w-full gap-2 rounded-apple text-[14px]" : "h-8 flex-1 gap-1.5 rounded-apple-sm text-[13px]")}>
    {busy ? <><span className="absolute inset-y-0 left-0 bg-white/20" style={{ width: progress * 100 + "%" }} /><Loader2 size={14} className="animate-spin" />{t("reviewA.exporting")} {Math.round(progress * 100)}%</>
      : <><Copy size={editing ? 15 : 14} />{editing && needsExport ? t(changed ? "reviewA.cutCopy" : "reviewA.effectsCopy") : label("copy")}</>}
  </button>;
  const cancel = <button data-rec="copy-cancel" onClick={() => controller.current?.abort()} className="w-full rounded-apple-sm py-1 text-xs text-white/60 hover:bg-white/10">{t("reviewA.cancel")}</button>;
  const warnings = <div className="empty:hidden text-xs text-[#ffb098]">
    {s.hdr && visible.length > 0 && <p role="status">{t("barA.hdrCopy")}</p>}
    {s.cueLimit && <p role="alert">{label("cueLimit")}</p>}
    {s.stemsFailed && s.warning !== "stems" && <p role="alert">{label("stemsError")}</p>}
    {s.warning && <p role="alert">{label(s.warning === "stems" ? "stemsError" : s.warning)}</p>}
    {s.audioIssues?.map(issue => <p key={issue.source} role="alert">{label(["system", "appSound", "mic"][issue.source])} · {(issue.ms / 1000).toFixed(2)} s</p>)}
    {!!s.retained && <button onClick={() => action("retained")}>{label("retained")} · {(s.retained / 1048576).toFixed(2)} MB</button>}
  </div>;
  return <div className="pf-root dark fixed inset-0 select-none text-white antialiased">
    <section ref={card} data-rec="card" aria-hidden={editing} className={"pf-slide absolute bottom-5 right-5 max-h-[calc(100vh-40px)] w-[340px] max-w-[calc(100vw-40px)] overflow-auto rounded-apple-xl border border-white/10 bg-[#1b1c20] " + (editing ? "pointer-events-none" : "pointer-events-auto")}>
      <fieldset className="min-w-0" disabled={editing || busy || !!confirming}>
        <button className="group relative block w-full overflow-hidden bg-black" onClick={() => review(true)} aria-label={label("preview")}>
          <div className="w-[340px] max-w-[calc(100vw-40px)]" style={{ aspectRatio: Math.max(aspect, 1.3) }}>
          {!editing && duration <= 600 && <video muted src={s.url + "video"} className="block size-full object-cover"
            onLoadedMetadata={e => { e.currentTarget.currentTime = (part.start + part.end) / 2; }} />}
          </div>
          <span className="absolute inset-0 flex items-center justify-center bg-black/10 transition-colors group-hover:bg-black/35">
            <span className="flex size-11 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/20 backdrop-blur transition-transform group-hover:scale-110"><Play size={18} fill="currentColor" className="ml-0.5" /></span>
          </span>
          <span className="absolute bottom-2 right-2 rounded bg-black/70 px-1.5 text-[11px] tabular-nums text-white">{clock(len || duration)}</span>
        </button>
        <div className="p-3.5">
          <div className="flex items-center gap-2">{check}
            <span className="flex-1 text-[14px] font-apple-semibold">{t("reviewA.complete")}</span>
            <button data-rec="close" aria-label={t("close")} onClick={() => action("close")} className="rounded-apple-sm p-1 text-white/50 hover:bg-white/10 hover:text-white"><X size={15} /></button>
          </div>
          <div className="mt-1.5 truncate select-text text-xs text-white/75" title={source}>{name}</div>
          <div className="mt-0.5 text-[11px] tabular-nums text-white/45">{info}</div>
          {warnings}
          {s.hdr && !visible.length && <button data-rec="share-copy" className="mt-2 text-xs text-[#4da3ff]" disabled={busy || !ready}
            onClick={() => void generate(undefined, "copy", true)}>{t("barA.share")} · SDR / H.264</button>}
          {needsExport && <div className="mt-2.5 flex items-center gap-1.5 rounded-apple-sm bg-white/[0.05] px-2 py-1.5 text-[11px] text-white/65">
            <MousePointerClick size={13} className="text-[#4da3ff]" />{changed ? t("reviewA.cardChanges") : t("reviewA.cardHints", { total: visible.length })}
          </div>}
          {s.burned && <div className="mt-2.5 text-[11px] text-white/45">{t("reviewA.burned")}</div>}
          <div className="mt-3 flex items-center gap-1.5">
            {!editing && copy}
            <Btn data-rec="edit" tip={label("preview")} onClick={() => review(true)} className="!h-8 bg-white/[0.08] !px-2.5"><Scissors size={14} />{t("reviewA.edit")}</Btn>
            <Btn tip={t("reviewA.reveal")} onClick={() => action("reveal", version)} className="!h-8 bg-white/[0.08]"><FolderOpen size={15} /></Btn>
            <div className="relative">
              <Btn data-rec="card-more" tip={label("more")} active={menu} onClick={() => open(!menu)} className="!h-8 bg-white/[0.08]"><MoreHorizontal size={15} /></Btn>
              <Pop open={menu} onClose={() => open(false)} up align="right" className="w-60 !p-1.5">
                {([[Copy, s.burned ? label("clean") : t("reviewA.original"), "copy"], [Link2, t("reviewA.filePath"), "path"],
                  [Download, t("reviewA.saveAs"), "saveAs"], [Trash2, t("reviewA.removeData"), "delete"],
                  [Trash2, t("reviewA.trash"), "trash"]] as const).map(([Icon, text, op]) =>
                  <button key={op} data-rec={"menu-" + op} disabled={op === "delete" ? !s.bytes : (op === "saveAs" || op === "path") && !ready} onClick={() => {
                    open(false);
                    if (op === "delete" || op === "trash") setConfirming(op);
                    else if (op === "saveAs" || op === "path") output(op);
                    else void action(op);
                  }} className="flex w-full items-center gap-2.5 rounded-apple-sm px-2.5 py-1.5 text-left text-[13px] hover:bg-white/10 disabled:opacity-40"><Icon size={14} className="text-white/60" />{text}</button>)}
              </Pop>
            </div>
          </div>
        </div>
      </fieldset>
      {!editing && busy && cancel}
    </section>
    {editing && <div ref={reviewPanel} data-rec="review" className="pointer-events-auto absolute inset-0 flex items-center justify-center bg-black/55 backdrop-blur-[3px]">
      <div role="dialog" aria-modal aria-label={label("preview")} className="pf-pop flex h-[min(760px,94vh)] w-[min(1180px,96vw)] flex-col overflow-hidden rounded-apple-xl border border-white/10 bg-[#1b1c20] shadow-apple-dark-xl">
        <div className="flex items-center gap-2.5 border-b border-white/[0.07] px-4 py-2.5">
          {check}<span className="text-[14px] font-apple-semibold">{label("preview")}</span><span className="text-xs text-white/40">·</span>
          <span className="min-w-0 flex-1 truncate text-xs text-white/55" title={source}>{name}</span>
          <Tip text={t("close")} kbd="Esc" up={false}><button data-rec="close-review" aria-label={t("close")} onClick={() => review(false)} disabled={busy || !!confirming} className="rounded-apple-sm p-1 text-white/55 hover:bg-white/10 hover:text-white"><X size={16} /></button></Tip>
        </div>
        <div className="flex min-h-0 flex-1 max-[700px]:flex-col max-[700px]:overflow-y-auto">
          <fieldset disabled={busy || !!confirming} className="flex min-w-0 flex-1 flex-col p-4 max-[700px]:min-h-[420px] disabled:pointer-events-none">
            <div ref={stage} className="flex min-h-0 flex-1 items-center justify-center">
              <button className="group relative cursor-pointer overflow-hidden rounded-apple bg-black shadow-apple-dark" aria-label={playing ? label("pause") : t("reviewA.play")} onClick={toggle} style={{ width: stageWidth, aspectRatio: aspect }}>
                <video className="block size-full" ref={video} src={s.url + "video"} onError={() => notify("failed")}
                  onPlay={() => play(true)} onPause={e => { play(false); at(e.currentTarget.currentTime); }} onTimeUpdate={e => at(e.currentTarget.currentTime)}
                  onLoadedMetadata={e => { e.currentTarget.currentTime = time; }} />
                <canvas className="pointer-events-none absolute inset-0 size-full" width={c.box.w} height={c.box.h} ref={canvas} />
                {!playing && <span className="absolute inset-0 flex items-center justify-center"><span className="flex size-14 items-center justify-center rounded-full bg-black/55 ring-1 ring-white/20 backdrop-blur transition-transform group-hover:scale-105"><Play size={24} fill="currentColor" className="ml-1" /></span></span>}
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <Btn data-rec="play" tip={playing ? label("pause") : t("reviewA.play")} kbd={t("reviewA.space")} onClick={toggle} disabled={!ready} className="!rounded-full bg-white/10">{playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}</Btn>
              <span className="tabular-nums text-white/80">{t("reviewA.sourceTime")} {clock(time, true)}<span className="text-white/50"> · {t("reviewA.outputDuration")} {clock(len, true)}</span></span>
              <span className="mx-1 h-4 w-px bg-white/15" />
              <Btn data-rec="split" tip={t("reviewA.split")} kbd="Ctrl+B" onClick={split} disabled={!canSplit(time)} className="!h-7 bg-white/10"><Scissors size={14} />{t("reviewA.split")}</Btn>
              {parts.length > 1 && <Btn data-rec="remove-part" tip={t("reviewA.removePart")} kbd="Delete" className="!h-7 hover:text-[#ff6961]" onClick={removePart}><Trash2 size={14} />{t("reviewA.removePart")}</Btn>}
              <span className="ml-auto flex flex-wrap items-center gap-1">
                <button onClick={() => trim(time, false)} disabled={time === part.start || time >= part.end} className="rounded-apple-sm px-2 py-1 text-white/70 hover:bg-white/10 disabled:opacity-40">[ {t("reviewA.startHere")}</button>
                <button onClick={() => trim(time, true)} disabled={time <= part.start || time === part.end} className="rounded-apple-sm px-2 py-1 text-white/70 hover:bg-white/10 disabled:opacity-40">{t("reviewA.endHere")} ]</button>
                <button data-rec="reset" onClick={reset} disabled={!trimmed && parts.length === 1 && speed === 1 && invalid < 0} className="rounded-apple-sm px-2 py-1 text-[#4da3ff] hover:bg-white/10 disabled:opacity-40">{t("reviewA.reset")}</button>
              </span>
            </div>
            <div className="mt-2 rounded-apple bg-black/25 p-3">
              <Timeline movie={movie} view={view} parts={parts} fps={fps} selected={selected} aspect={aspect} time={time} trim={trim} playhead={playhead}
                dragging={active => { if (active) video.current?.pause(); setDragging(active); }} seek={position} audio={audio} lanes={lanes} events={events} style={style} remove={i => action("removeCue", i)} />
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-white/70">
                <label className="flex items-center gap-1.5">{t("reviewA.speed")}
                  <select data-rec="speed" className={selectClass} value={speed} onChange={e => setSpeed(+e.target.value)}>
                    {speeds.map(v => <option key={v} value={v}>{v}×</option>)}
                  </select>
                </label>
                {parts.length > 1 && <label className="ml-1 flex items-center gap-1.5 border-l border-white/15 pl-3">
                  {t("reviewA.partSpeed", { index: selected + 1 })}
                  <select data-rec="part-speed" className={selectClass} value={clips[selected].speed ?? ""} onChange={e => {
                    const rate = e.target.value;
                    setClips(clips.map((clip, i) => i === selected ? { ...clip, speed: rate ? +rate : undefined } : clip));
                  }}>
                    <option value="">{t("reviewA.inherit")}</option>
                    {speeds.map(v => <option key={v} value={v}>{v}×</option>)}
                  </select>
                </label>}
                <span className="ml-auto flex items-center gap-2 tabular-nums text-white/70">
                  {[part.start, part.end].map((value, i) => <label key={i} className="flex items-center gap-1">
                    {label(i ? "end" : "from")}
                    <input key={selected + ":" + value} data-rec={i ? "end-time" : "from-time"} defaultValue={value.toFixed(3)} inputMode="decimal"
                      className="w-[11ch] rounded bg-white/[0.08] px-1 py-1 text-right text-white" onFocus={e => e.currentTarget.select()}
                      onKeyDown={e => {
                        if (e.key !== "Enter" && e.key !== "Escape") return;
                        e.stopPropagation();
                        if (e.key === "Escape") e.currentTarget.value = value.toFixed(3);
                        e.currentTarget.blur();
                      }} onBlur={e => {
                        const raw = e.currentTarget.value.trim().replace(",", ".");
                        e.currentTarget.value = value.toFixed(3);
                        if (raw && Number.isFinite(+raw) && raw !== value.toFixed(3)) trim(+raw, !!i);
                      }} />s
                  </label>)}
                </span>
                {invalid >= 0 && <span role="alert" className="text-[#ffb098]">{parts.length > 1 ? t("reviewA.invalidPart", { index: invalid + 1 }) : label("short")}</span>}
              </div>
            </div>
          </fieldset>
          <aside className="flex w-[300px] shrink-0 flex-col border-l border-white/[0.07] bg-black/15 max-[700px]:w-full">
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="space-y-2 p-4">
                <div className="text-[11px] tabular-nums text-white/45">{clock(len)} · {info}</div>
                {copy}
                {busy ? cancel : <div className="grid grid-cols-2 gap-1.5">
                  <button onClick={() => action("reveal", version)} className={button}><FolderOpen size={13} />{t("reviewA.folder")}</button>
                  <button data-rec="path" disabled={!ready} onClick={() => output("path")} className={button}><Link2 size={13} />{label("path")}</button>
                </div>}
                {(!!events.length || changed) && <button disabled={busy} onClick={() => action("copy")} className="w-full text-center text-[11px] text-white/45 hover:text-white/80">{events.length ? t("reviewA.clean") : label("clean")}</button>}
                {needsExport && !busy && <div className="rounded-apple-sm bg-[var(--cf-accent)]/10 px-2.5 py-2 text-[11px] leading-4 text-[#8cc4ff]">
                  {t(encode ? "reviewA.preciseCut" : changed ? "reviewA.changed" : "reviewA.hints")}
                  {(changed || !!s.removed || style !== originalStyle) && <button onClick={() => {
                    reset(); adjust(undefined); listen(undefined); setStyle(originalStyle);
                    if (s.removed) void action("restoreCues");
                  }} className="ml-1 underline">{t("reviewA.discard")}</button>}
                </div>}
                {warnings}
              </div>
              <fieldset disabled={busy || !!confirming}>
                {(!!events.length || !!s.removed || s.burned) && <section className={section}>
                  <div className={heading}><MousePointerClick size={14} className="text-white/50" />{t("reviewA.input")}<span className="ml-auto text-[11px] font-normal text-white/45">{!s.burned && t("reviewA.count", { total: visible.length })}</span></div>
                  {s.burned ? <div className="text-[11px] text-white/45">{t("reviewA.burned")}</div> : <>
                    <div className="mb-2 flex items-center gap-4 text-[13px]">
                      {([["clicks", t("reviewA.clicks")], ["keys", t(events.some(e => isTyping(e.label)) ? "barA.allKeys" : "reviewA.keys")]] as const).map(([k, text]) => <label key={k} className="flex items-center gap-2"><Switch id={"hint-" + k} on={style[k]} onChange={v => setStyle({ ...style, [k]: v })} label={text} />{text}</label>)}
                    </div>
                    <div className="mb-2 flex items-center gap-2 text-xs text-white/60"><label className="relative w-14 cursor-pointer">{label("color")}<input type="color" aria-label={label("color")} value={style.color || "#3b9cff"} onChange={e => setStyle({ ...style, color: e.target.value })} className="absolute inset-0 size-full cursor-pointer opacity-0" /></label>
                      {swatches.map(color => <button key={color} title={color ? undefined : t("reviewA.byButton")} aria-label={label("color") + " " + (color || t("reviewA.byButton"))} aria-pressed={style.color === color} onClick={() => setStyle({ ...style, color })}
                        className={"size-5 rounded-full ring-offset-2 ring-offset-[#18191c] " + (style.color === color ? "ring-2 ring-white/80" : "")} style={{ background: color || "conic-gradient(#ff9500 33%, #30c864 0 66%, #3b9cff 0)" }} />)}
                    </div>
                    {([["size", 12, 100, ""], ["duration", 100, 5000, "ms"], ["bottom", 12, c.box.h, "px"]] as const).map(([k, min, max, unit]) => (
                      <label key={k} className="flex items-center gap-2 py-1 text-xs text-white/60"><span className="w-14 shrink-0">{t("reviewA." + k)}</span>
                        <Slider className="min-w-0 flex-1" value={style[k]} min={min} max={max} onChange={v => setStyle({ ...style, [k]: v })} label={t("reviewA." + k)} />
                        <span className="w-12 text-right tabular-nums text-white/45">{style[k]}{unit}</span></label>
                    ))}
                    <div className="mt-1.5 text-[11px] text-white/40">{t("reviewA.removeHint")}{!!s.removed && <button data-rec="restore-cues" className="text-[#4da3ff] hover:underline" onClick={() => action("restoreCues")}>{t("reviewA.restore", { total: s.removed })}</button>}</div>
                  </>}
                </section>}
                <section className={section}>
                  <div className={heading}><Volume2 size={14} className="text-white/50" />{t("reviewA.sound")}<span className="ml-auto text-[11px] font-normal text-white/45">{lanes.length ? t("reviewA.tracks", { total: lanes.length }) : t("reviewA.none")}</span></div>
                  {lanes.length ? lanes.map((lane, i) => <div key={i} className="py-1">
                    <div className="flex items-center gap-1 text-[13px]">
                      <span className="flex-1 truncate">{lane.name}</span>
                      <Btn tip={t("reviewA.solo")} active={solo === i} onClick={() => { listen(solo === i ? undefined : i); if (!playing) toggle(); }}><Headphones size={14} /></Btn>
                      <Btn tip={lane.gain ? label("mute") : t("reviewA.unmute")} onClick={() => gain(i, lane.gain ? 0 : 100)}>{lane.gain ? <Volume2 size={14} /> : <VolumeX size={14} className="text-[#ff6961]" />}</Btn>
                      <Btn data-rec={"audio-" + i} tip={label("audioOnly")} disabled={!ready} onClick={() => generate(i)}><Download size={14} /></Btn>
                    </div>
                    <div className="flex items-center gap-2"><Slider id={"track-" + i} className="min-w-0 flex-1" value={lane.gain} max={200} onChange={v => gain(i, v)} label={lane.name} />
                      <span className="w-9 text-right text-[11px] tabular-nums text-white/45">{lane.gain}%</span></div>
                  </div>) : <div className="text-[11px] text-white/45">{s.stemsFailed || s.warning === "stems" ? label("stemsError") : t("reviewA.noSound")}</div>}
                </section>
              </fieldset>
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] px-4 py-2.5 text-[11px] text-white/40">
              <span className="truncate" title={folder}>{t("reviewA.savedIn", { folder })}</span>
              {!!s.bytes && <button data-rec="delete-data" disabled={busy} onClick={() => setConfirming("delete")} className="shrink-0 hover:text-[#ff6961]">{t("reviewA.delete")}</button>}
            </div>
          </aside>
        </div>
      </div>
    </div>}
    {confirming && <div className="absolute inset-0 z-50 grid place-items-center bg-black/45">
      <div className="rounded-apple-lg border border-white/10 bg-[#1b1c20] p-4 shadow-apple-dark-xl">
        <Confirm text={confirming === "trash" ? t("reviewA.trashConfirm", { file: s.file.slice(folder.length + 1) }) : label("delete") + " · " + (s.bytes / 1048576).toFixed(2) + " MB"} ok={t("reviewA." + confirming)} onCancel={() => setConfirming(false)} onOk={() => {
          video.current?.pause(); setConfirming(false); void action(confirming);
        }} />
      </div>
    </div>}
    {note && <span role="status" className="pointer-events-none absolute left-1/2 top-10 z-50 -translate-x-1/2 rounded-full bg-black/90 px-4 py-2 text-sm shadow-apple-dark">{label(note)}</span>}
  </div>;
}
