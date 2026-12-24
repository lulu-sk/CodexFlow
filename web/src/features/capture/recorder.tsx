import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  EyeOff,
  GripVertical,
  Hash,
  Loader2,
  Maximize2,
  Mic,
  MicOff,
  Minus,
  MoreHorizontal,
  Pause,
  PenLine,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Type,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { Btn, Confirm, Divider, Kbd, MiniBars, PANEL, Pop, Row, AMBER, RED, Tip } from "./recorder-controls";
import { AppSelect, RecorderOptions, Volume } from "./recorder-options";
import { adjustBox, avoidFrame, fitRatio } from "./recorder-geometry";
import { useRecorderShape } from "./recorder-shape";
import type { Box } from "../../../../electron/desktop";
import type { Config, Mark, Source, Cue, ToolbarMode, RecordingScreen } from "../../../../electron/recording/region";
import { clamp } from "./geometry";
import { recordingBitrate } from "../../../../electron/recording/encoding";
import "./recorder.css";

const Result = React.lazy(() => import("./recording-result"));
const bridge = window.recorder!;
type Init = {
  defaults?: import("../../../../electron/recording/preferences").RecordingPreferences;
  pauseKey?: string | null;
  stopKey?: string | null;
  fps: number;
  work: Box;
  viewport: Box;
  joined?: RecordingScreen[];
  toolbar?: ToolbarMode;
  monitor: Box;
  box: Box;
  folder: string;
  free: number;
  devices: Source[];
  masks: Mark[];
  config?: Config;
  allowed?: { clicks: boolean; keys: boolean };
  status?: Status;
};
export type Status = {
  hidden?: boolean;
  phase: string;
  elapsed: number;
  warning: string;
  stemsFailed?: boolean;
  cueLimit?: boolean;
  keys: string[];
  shortcutsDisabled?: boolean;
  file: string;
  events: Cue[];
  tracks: number[];
  changes?: number[][];
  bytes: number;
  retained?: number;
  audioIssues?: { source: number; ms: number }[];
  url: string;
  free?: number;
  closing?: boolean;
  required?: number;
  converted?: number;
  rate?: number;
  fileBytes?: number;
  fps?: number;
  burned?: boolean;
  hdr?: boolean;
  removed?: number;
  micPeak?: number;
  restartRetained?: boolean;
};
/** 显示扣除暂停后的时间。 */
function clock(ms: number) {
  return [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60].map((v) => String(v).padStart(2, "0")).join(":");
}
const tools = { rect: Square, pen: PenLine, arrow: ArrowUpRight, text: Type, num: Hash, mask: EyeOff };
const handles = {
  nw: [0, 0],
  n: [50, 0],
  ne: [100, 0],
  e: [100, 50],
  se: [100, 100],
  s: [50, 100],
  sw: [0, 100],
  w: [0, 50],
};

/** 独立透明窗口，只在浮条和标注期间接管输入。 */
export function Recorder() {
  const { t } = useTranslation("capture");
  const [caption, setCaption] = useState(""),
    [revision, recheck] = useState(0),
    [checked, setChecked] = useState(""),
    [color, setColor] = useState(0),
    [hevc, setHevc] = useState(false),
    [quality, setQuality] = useState(0),
    [modeError, setModeError] = useState(""),
    [levels, level] = useState<number[] | null>();
  const [init, setInit] = useState<Init>(),
    [s, set] = useState<Status>({
      phase: "prepare",
      elapsed: 0,
      keys: [],
      events: [],
      tracks: [],
      bytes: 0,
      url: "",
      warning: "",
      file: "",
    });
  const [c, update] = useState<Config>({
    fps: 60,
    cursor: true,
    gains: [-1, -1, -1],
    editable: true,
    clicks: false,
    keys: false,
    device: "",
    mic: "",
    pid: 0,
    birth: "",
    stems: true,
    marks: [],
    box: { x: 0, y: 0, w: 64, h: 64 },
  });
  const [panel, open] = useState(""),
    [modeBar, setModeBar] = useState<ToolbarMode>("auto"),
    [size, measure] = useState({ w: 560, h: 44 }),
    [notice, notify] = useState(""),
    [tool, choose] = useState<Mark["kind"]>(),
    [delay, count] = useState(0),
    [remaining, tick] = useState(0),
    [error, fail] = useState("");
  const [position, move] = useState<{ left: number; top: number }>(),
    [draft, draw] = useState<Mark[]>([]);
  const ink = useRef<Window | null>(null),
    overlap = useRef<HTMLDialogElement>(null),
    visibleBar = useRef(true),
    marking = useRef(false),
    strokes = useRef<number[]>([]),
    launching = useRef(false),
    checkedOnce = useRef(false),
    allowed = useRef({ clicks: false, keys: false });
  const ready = s.phase === "prepare" && !remaining,
    live = s.phase === "recording" || s.phase === "paused",
    paused = s.phase === "paused";
  const bar = useRecorderShape(live && !s.hidden, !!tool || !!panel, position, size);
  /** 操作失败时保留选区。 */
  async function call(op: string, value?: unknown) {
    // 启动失败回到准备阶段会自动重开音量表，不能清掉刚收到的失败原因。
    if (op !== "meter" && op !== "preferences") fail("");
    try {
      await bridge.call(op, value);
    } catch (e) {
      if (op === "start" && /(?:space|display|hdr|refresh)$/.test(String(e))) recheck(n => n + 1);
      fail(String(e).match(/(protection|missing|space|bounds|mask|hardware|hdr|refresh|audio|busy|slow|display)$/)?.[1] ?? "failed");
    }
  }
  /** 刷新目标盘和可用设备。 */
  async function load(op: string) {
    try {
      const info = await bridge.call<Init>(op);
      setInit(info);
      if (info.toolbar) setModeBar(info.toolbar);
      if (info.status && info.config) {
        visibleBar.current = !!info.config.showControls;
        set(info.status);
        update(info.config);
        allowed.current = info.allowed ?? info.config;
      } else if (op === "init" || !init) {
        const p = info.defaults;
        if (p) count(p.delay);
        update(v => ({ ...v, box: info.box, marks: info.masks, fps: info.fps,
          ...(p && { cursor: p.cursor, clicks: p.clicks, keys: p.keys, editable: p.editable, stems: p.stems,
            output: p.output, gains: [p.system ? 100 : -1, -1, p.microphone ? 100 : -1] }) }));
      }
      fail("");
    } catch {
      fail("folderError");
    }
  }
  useEffect(() => {
    bridge.listen((data) => {
      if (data.recheck) recheck(n => n + 1);
      if (data.restored) {
        visibleBar.current = true;
        open("");
        choose(undefined);
        move(undefined);
      }
      if (data.restartConfig) {
        const original = data.restartConfig as Config;
        strokes.current = strokes.current.filter((index) => index < original.marks.length);
        allowed.current = { clicks: original.clicks, keys: original.keys };
        update(original);
        fail("");
      }
      if ("levels" in data) level(data.levels as number[] | null);
      if (data.devices) setInit((v) => v && { ...v, devices: data.devices as Source[] });
      if (data.size && data.gains) update((old) => ({ ...old, box: data.size as Box, gains: data.gains as number[] }));
      set((v) => ({ ...v, ...data }));
    });
    void load("init");
  }, []);
  const selected = c.gains.map((g) => g >= 0).join();
  const mode = [revision, selected, c.stems, c.pid, c.birth, init?.folder, c.box.x, c.box.y, c.box.w, c.box.h, c.fps, c.output].join("|");
  useEffect(() => {
    if (!init || s.phase !== "prepare" || mode === checked || (c.gains[1] >= 0 && !c.pid)) return;
    let active = true;
    setModeError("");
    // 首次打开直接检查，只有后续拖动选区、切换参数才合并连续变化。
    const timer = setTimeout(() => {
      checkedOnce.current = true;
      void bridge.call<{ quality: number; color: number; free: number; hevc: boolean }>("checkMode", { ...c, device: "", mic: "", marks: [] }).then(
        (value) => {
          if (active) {
            fail("");
            set(v => ({ ...v, free: value.free }));
            setQuality(value.quality);
            setColor(value.color);
            setHevc(value.hevc);
            if (!value.color && c.output === "hdr") notify(t("recordPrefs.fallback"));
            setChecked(mode);
          }
        },
        (e) => {
          if (active) setModeError(String(e).match(/(hardware|refresh|hdr|space|bounds|slow|display)$/)?.[1] ?? "failed");
        },
      );
    }, checkedOnce.current ? 150 : 0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, s.phase]);
  useEffect(() => {
    if (!init || s.phase !== "prepare") return;
    level(undefined);
    void call("meter", c.gains.some((g) => g >= 0) && (c.gains[1] < 0 || c.pid) ? c : undefined);
  }, [selected, c.device, c.mic, c.pid, s.phase, init?.folder]);
  useLayoutEffect(() => {
    if (!live) {
      ink.current = null;
      return;
    }
    if (s.hidden || tool || panel || !c.marks.length) {
      ink.current?.document.body.replaceChildren();
      return;
    }
    // 系统会裁掉按钮以外的像素，已确认的标注单独显示在完全穿透的空白窗。
    const frames = document.querySelectorAll<HTMLElement>('[data-rec="frame"]');
    const layer = ink.current ??= window.open("about:blank", "recording-ink");
    if (!layer) return;
    layer.document.body.replaceChildren(...Array.from(frames, frame => {
      const clip = frame.parentElement!.cloneNode(false) as HTMLElement;
      const svg = frame.querySelector("svg")!.cloneNode(true) as SVGSVGElement;
      svg.style.cssText = frame.style.cssText;
      svg.style.position = "absolute";
      svg.style.font = getComputedStyle(frame).font;
      clip.append(svg);
      return clip;
    }));
  }, [live, tool, panel, c.marks, s.hidden]);
  useEffect(() => {
    if (!live) return;
    // 仅标注、弹窗操作需要焦点，完成后立即交还给录制目标。
    void bridge.call("typing", !!tool || !!panel).catch(() => {});
  }, [live, !!tool || !!panel]);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const observer = new ResizeObserver(() => measure({ w: el.offsetWidth, h: el.offsetHeight }));
    observer.observe(el);
    return () => observer.disconnect();
  }, [!!init]);
  useEffect(() => {
    if (!live) choose(undefined);
    open("");
    notify("");
  }, [s.phase]);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => notify(""), 2500);
    return () => window.clearTimeout(id);
  }, [notice]);
  /** 记录本段授权类别。 */
  function begin() {
    if (launching.current) return;
    launching.current = true;
    allowed.current = { clicks: c.clicks, keys: c.keys };
    open("");
    choose(undefined);
    void call("start", { ...c, showControls: visibleBar.current }).finally(() => {
      launching.current = false;
    });
  }
  useEffect(() => {
    if (!remaining) return;
    const timer = setTimeout(() => {
      tick(remaining - 1);
      if (remaining === 1 && canStart) begin();
    }, 1000);
    return () => clearTimeout(timer);
  }, [remaining, levels != null]);
  useEffect(() => {
    /** 键盘操作与点击共用启动校验，退出按弹层、标注、倒计时、准备页依次处理。 */
    function key(e: KeyboardEvent) {
      if (e.repeat || e.isComposing || e.defaultPrevented || overlap.current?.open) return;
      if (e.key === "Escape") {
        if (panel) open("");
        else if (tool) choose(undefined);
        else if (remaining) tick(0);
        else if (ready) void call("close", c.box);
        return;
      }
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.ctrlKey && e.key.toLowerCase() === "z" && tool) undo();
      if (e.key === "Enter" && init && ready && !tool && !panel && !(e.target instanceof HTMLButtonElement)) start();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (!init)
    return (
      <div className="rec-panel fixed left-1/3 top-1/2">
        {t(error ? "rec.folderError" : "busy")}
        <button onClick={() => load("folder")}>{t("rec.folder")}</button>
        <button onClick={() => call("close")}>
          <X />
        </button>
      </div>
    );
  const { monitor: m, devices, masks, viewport, joined } = init, b = c.box;
  const scale = devicePixelRatio;
  const work = { left: init.work.x / scale, top: init.work.y / scale, width: init.work.w / scale, height: init.work.h / scale };
  // 普通桌面共用一个框。远程双屏按截图的平移量分别裁出同一个框的可见部分。
  const views = (joined ?? [m]).map((d: RecordingScreen) => {
    const source = d.source ?? d;
    const left = (source.x - viewport.x) / scale, top = (source.y - viewport.y) / scale;
    const clip = { left, top, width: d.w / scale, height: d.h / scale };
    const frame = { left: left + (b.x - d.x) / scale, top: top + (b.y - d.y) / scale, width: b.w / scale, height: b.h / scale };
    return { clip, frame };
  });
  const frame = (views.find(({clip}) => work.left >= clip.left && work.left < clip.left + clip.width &&
    work.top >= clip.top && work.top < clip.top + clip.height) ?? views[0]).frame;
  /** 只在拼接布局下按指针所在的物理屏切换坐标。 */
  function point(e: {clientX: number; clientY: number}) {
    const {clientX:x, clientY:y} = e;
    const f = views.find(({clip:c}) => x >= c.left && x < c.left+c.width && y >= c.top && y < c.top+c.height)?.frame ?? frame;
    return { x: (x-f.left)*scale, y: (y-f.top)*scale };
  }
  const active = c.gains.filter((g) => g >= 0).length;
  const seconds = Math.floor(
    (((s.free ?? init.free) - (ready ? 536870912 : 268435456)) * 8) /
      ((live && s.rate ? s.rate * 8 : 0) ||
        recordingBitrate(b.w, b.h, c.fps, quality) +
          (active ? 128000 : 0) +
          (active > 1 && c.stems ? active * 128000 : 0)),
  );
  /** 按物理屏幕边界约束移动与缩放。 */
  function drag(e: React.PointerEvent, mode: string) {
    e.preventDefault();
    e.stopPropagation();
    const x = e.clientX,
      y = e.clientY,
      start = point(e),
      r = bar.current!.getBoundingClientRect();
    /** 按起点计算偏移以免累积舍入误差。 */
    function change(p: PointerEvent) {
      const u = p.clientX - x,
        v = p.clientY - y;
      if (mode === "bar") {
        move({ left: clamp(r.left + u, 0, innerWidth - r.width), top: clamp(r.top + v, 0, innerHeight - r.height) });
        return;
      }
      const end = point(p);
      const box = adjustBox(b, m, mode, Math.round(end.x - start.x), Math.round(end.y - start.y));
      update({ ...c, box });
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    window.addEventListener("pointermove", change);
    // 快速拖动时最后一次移动可能被合并，松手坐标才是最终边界。
    window.addEventListener("pointerup", change, { once: true });
    e.currentTarget.addEventListener("lostpointercapture", () => {
      window.removeEventListener("pointermove", change);
      window.removeEventListener("pointerup", change);
    }, { once: true });
  }
  /** 撤销只影响后续画面。 */
  async function marks(next: Mark[]) {
    if (marking.current) {
      fail("markFailed");
      return;
    }
    marking.current = true;
    try {
      if (live) await bridge.call("marks", next);
      if (next.length > 4096) throw Error("markFailed");
      if (next.length > c.marks.length) strokes.current.push(c.marks.length);
      else strokes.current = strokes.current.filter((index) => index < next.length);
      update((old) => ({ ...old, marks: next }));
      fail("");
    } catch {
      fail("markFailed");
    } finally {
      marking.current = false;
    }
  }
  /** 逐笔撤销，不可移除从截图界面带入的遮挡。 */
  function undo() {
    if (init && c.marks.length > init.masks.length) void marks(c.marks.slice(0, strokes.current.at(-1) ?? -1));
  }
  /** 保持标注工具，整笔确认后再修改已提交图层。 */
  function paint(e: React.PointerEvent) {
    if (e.button !== 0 || draft.length) return;
    if (!tool) {
      if (ready && !locked) drag(e, "move");
      return;
    }
    if (marking.current) {
      fail("markFailed");
      return;
    }
    if (tool === "text" && !caption.trim()) return notify(t("barA.textHint"));
    const kind = tool, start = point(e),
      x = clamp(Math.round(start.x), 0, b.w),
      y = clamp(Math.round(start.y), 0, b.h);
    const list: Mark[] = [];
    let mark: Mark = { kind, x, y, u: x, v: y };
    if (kind === "num") mark.label = String(1 + c.marks.filter((a) => a.kind === "num").length);
    if (kind === "text") mark.label = caption;
    /** 画笔按连续线段保存。 */
    function change(p: PointerEvent) {
      const end = point(p);
      mark = {
        ...mark,
        u: clamp(Math.round(end.x), 0, b.w),
        v: clamp(Math.round(end.y), 0, b.h),
      };
      if (kind === "pen" && c.marks.length + list.length < 4095) {
        list.push(mark);
        mark = { ...mark, x: mark.u, y: mark.v };
      }
      draw([...list, mark]);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    window.addEventListener("pointermove", change);
    /** 快速拖动时系统可能合并移动事件，始终以实际抬起位置为准。 */
    function up(p: PointerEvent) {
      change(p);
      void marks([...c.marks, ...list, mark]);
    }
    window.addEventListener("pointerup", up, { once: true });
    e.currentTarget.addEventListener(
      "lostpointercapture",
      () => {
        window.removeEventListener("pointermove", change);
        window.removeEventListener("pointerup", up);
        draw([]);
      },
      { once: true },
    );
  }
  /** 音量为零时同时清空分轨缓存。 */
  function gain(i: number, value: number) {
    const gains = c.gains.slice();
    gains[i] = value;
    update({ ...c, gains });
    if (live) void call("gain", { i, gain: value });
  }
  /** 复用现有录屏文案。 */
  const label = (name: string) => t("rec." + name);
  if (s.phase === "result")
    return (
      <React.Suspense fallback={null}>
        <Result s={s} c={c} />
      </React.Suspense>
    );
  if (s.phase === "failed")
    return (
      <div className="rec-panel fixed left-1/4 top-1/2">
        {s.warning === "timeline" && label("timeline")} {label(s.warning === "timeline" ? "fragment" : s.warning || "fragment")} {s.required ? Math.ceil(s.required / 1048576) + " MB" : ""} {s.file}
        <button onClick={() => call("reveal")}>{label("reveal")}</button>
        <button onClick={() => call("close")}>
          <X />
        </button>
      </div>
    );
  const locked = c.marks.length > 0,
    canUndo = c.marks.length > masks.length;
  const canStart = mode === checked && seconds > 0 && (!active || !!levels) && (c.gains[1] < 0 || !!c.pid);
  const idle = s.phase === "prepare",
    busy = s.phase === "starting";
  const under = frame.top + frame.height + 12,
    above = frame.top - 12 - size.h;
  const right = Math.min(innerWidth, work.left + work.width), bottom = Math.min(innerHeight, work.top + work.height);
  const up = under + size.h >= bottom - 8;
  const x = clamp(position?.left ?? frame.left + (frame.width - size.w) / 2, work.left + 8, right - size.w - 8);
  const y = clamp(
    position?.top ?? (up ? (above > work.top + 8 ? above : under - size.h - 24) : under),
    work.top + 8,
    bottom - size.h - 8,
  );
  const outside = avoidFrame(frame, size, x, y, right, bottom, work.left, work.top);
  const { left, top } = outside ?? { left: x, top: y };
  const popUp = live && outside && (top >= frame.top + frame.height || top + size.h <= frame.top)
    ? top + size.h <= frame.top : top + size.h + 380 > bottom;
  const space = t("barA.space", {
    h: Math.max(0, Math.floor(seconds / 3600)),
    m: Math.max(0, Math.floor(seconds / 60) % 60),
  });
  /** 同一时刻只打开一个弹层。 */
  const toggle = (id: string) => open(panel === id ? "" : id);
  /** 按当前配置合并单项改动。 */
  const setConfig = (patch: Partial<Config>) => update((old) => ({ ...old, ...patch }));
  const audio = c.gains[0] < 0 && c.gains[1] >= 0 ? 1 : 0;
  const progress =
    s.required && s.elapsed ? clamp(Math.round(((s.converted ?? 0) * 100) / s.elapsed), 0, 100) : undefined;
  /** 设置与重叠询问共用同一份偏好。 */
  function setToolbar(mode: ToolbarMode) {
    setModeBar(mode);
    void call("toolbar", mode);
  }
  /** 只有智能模式且四边都放不下时才询问。 */
  function start() {
    if (!ready || !canStart || marking.current || draft.length) return;
    open("");
    choose(undefined);
    if (modeBar === "auto" && !outside) return overlap.current?.showModal();
    launch(modeBar !== "hide");
  }
  /** 倒计时和立即开始共享本次决定。 */
  function launch(show: boolean) {
    visibleBar.current = show;
    if (delay) tick(delay);
    else begin();
  }
  /** 录制时只能静音和恢复已有音轨。 */
  function mute(i: number) {
    if (c.gains[i] < 0) return notify(t(i === 2 ? "barA.micOff" : "barA.sysOff"));
    gain(i, c.gains[i] ? 0 : 100);
  }
  /** 开录时未授权的提示不能中途开启。 */
  function input(id: "clicks" | "keys", value: boolean) {
    const next = { clicks: c.clicks, keys: c.keys, [id]: value };
    setConfig(next);
    void call("input", next);
  }
  /** 录制、暂停两种状态都须显式二次确认。 */
  function confirmAction(id: "restart" | "discard") {
    const discard = id === "discard",
      Icon = discard ? Trash2 : RotateCcw;
    return (
      <div className="relative">
        <Btn
          data-rec={id}
          tip={t(discard ? "barA.discard" : "barA.restart")}
          up={!popUp}
          active={panel === id}
          style={discard && panel === id ? { background: "#ff453a33", color: "#ff8a80" } : undefined}
          onClick={() => toggle(id)}
          className={discard ? "!px-2 hover:!bg-[#ff453a]/20 hover:!text-[#ff8a80]" : "!px-2"}
        >
          <Icon size={14} />
          {label(id)}
        </Btn>
        <Pop open={panel === id} onClose={() => open("")} up={popUp} align="center">
          <Confirm
            text={t(discard ? "rec.confirm" : "barA.restartAsk")}
            ok={label(id)}
            onOk={() => {
              open("");
              void call(id);
            }}
            onCancel={() => open("")}
          />
        </Pop>
      </div>
    );
  }
  const toolbar = tool && (ready || live) && (
    <div className={"pf-in flex max-w-full flex-wrap items-center gap-0.5 self-center rounded-[12px] p-1 " + PANEL}>
      {(Object.keys(tools) as Mark["kind"][]).map((id) => {
        const Icon = tools[id];
        return (
          <Btn
            key={id}
            data-rec={"mark-" + id}
            tip={id === "mask" ? t("barA.mask") : t(id)}
            up={!up}
            active={tool === id}
            onClick={() => choose(id)}
          >
            <Icon size={15} />
          </Btn>
        );
      })}
      {tool === "text" && (
        <input
          autoFocus
          value={caption}
          maxLength={120}
          onChange={(e) => setCaption(e.target.value)}
          placeholder={t("barA.textHint")}
          aria-label={t("text")}
          className="ml-1 h-7 w-36 rounded-apple-sm bg-white/10 px-2 text-xs text-white outline-none placeholder:text-white/35 focus:ring-1 focus:ring-[var(--cf-accent)]"
        />
      )}
      <Divider />
      <Btn data-rec="mark-undo" tip={t("barA.undo")} up={!up} disabled={!canUndo} onClick={undo}>
        <Undo2 size={15} />
      </Btn>
      <Btn
        data-rec="mark-clear"
        tip={t("barA.clear")}
        up={!up}
        disabled={!canUndo}
        onClick={() => marks(c.marks.slice(0, masks.length))}
      >
        <Trash2 size={15} />
      </Btn>
      <button
        data-rec="mark-done"
        onClick={() => choose(undefined)}
        className="ml-1 h-7 rounded-apple-sm bg-white/10 px-2.5 text-xs text-white hover:bg-white/20"
      >
        {t("barA.done")}
      </button>
    </div>
  );
  const warning =
    error ||
    (ready && c.gains[1] >= 0 && !c.pid ? "choose" : ready && mode !== checked && modeError) ||
    (s.warning === "stems" ? "stemsError" : s.warning === "audio" && ready && !active ? "" : s.warning);
  const low = live && seconds < 300;
  const warnings = (
    <>
      {paused && s.closing && (
        <div
          role="alertdialog"
          aria-label={label("stop")}
          className={"flex flex-wrap justify-center gap-2 rounded-apple p-1 " + PANEL}
        >
          <Btn tone="red" onClick={() => call("stop")}>
            {label("stop")}
          </Btn>
          <Btn disabled={s.warning === "app"} onClick={() => call("pause")}>
            {label("resume")}
          </Btn>
          <Btn onClick={() => open("discard")}>{label("discard")}</Btn>
        </div>
      )}
      {s.cueLimit && <span role="alert">{label("cueLimit")}</span>}
      {(warning || s.restartRetained || low || (live && !s.shortcutsDisabled && s.keys.length < Number(!!init?.pauseKey) + Number(!!init?.stopKey)) || !!s.audioIssues?.length || (ready && seconds <= 0)) && (
        <div
          role="alert"
          className={
            "pf-in flex max-w-[min(90vw,550px)] flex-wrap items-center gap-2 rounded-apple px-3 py-1.5 text-xs " +
            PANEL +
            (warning ? " !border-[#ff453a]/40" : " !border-[#ff9f0a]/40")
          }
        >
          <AlertTriangle size={14} className={warning ? "text-[#ff6961]" : "text-[#ff9f0a]"} />
          <span className="flex-1 whitespace-normal">
            {s.restartRetained && t("barA.restartRetained")} {" "}
            {warning && label(warning)}{" "}
            {s.audioIssues?.map(issue => label(["system", "appSound", "mic"][issue.source]) + " · " + clock(issue.ms)).join(" / ")}
            {live && !s.shortcutsDisabled && s.keys.length < Number(!!init?.pauseKey) + Number(!!init?.stopKey) && label("keyConflict")} {(low || (ready && seconds <= 0)) && label("space")}
          </span>
          {ready && ((modeError && mode !== checked) || seconds <= 0) && (
            <Btn data-rec="retry-mode" onClick={() => recheck(n => n + 1)}>{t("retry")}</Btn>
          )}
          {paused && s.warning === "app" && (
            <div className="w-40">
              <AppSelect
                devices={devices}
                pid={0}
                select={(d) => {
                  setConfig({ pid: d.pid, birth: d.birth });
                  void call("target", d.pid);
                }}
              />
            </div>
          )}
          {low && (
            <button onClick={() => call("stop")} className="rounded-apple-sm bg-white/10 px-2 py-0.5 hover:bg-white/20">
              {t("barA.finishNow")}
            </button>
          )}
        </div>
      )}
    </>
  );
  return (
    <div
      className="pf-root dark fixed inset-0 select-none overflow-hidden text-white antialiased"
      style={{ background: idle || tool || panel ? "#00000001" : "transparent" }}
    >
      {views.map(({clip, frame}, index) => <div key={index} style={{ ...clip, position: "absolute", overflow: "hidden", pointerEvents: "none" }}>
      <div
        data-rec="frame"
        className="pointer-events-auto absolute"
        style={{
          ...frame,
          left: frame.left - clip.left,
          top: frame.top - clip.top,
          cursor: tool ? "crosshair" : ready && !locked ? "move" : "default",
          boxShadow: idle ? "0 0 0 200vmax rgba(0,0,0," + (ready ? 0.35 : 0.5) + ")" : undefined,
        }}
        onPointerDown={paint}
      >
        <div
          className={"pointer-events-none absolute " + (ready ? "-inset-px pf-ants" : "-inset-[3px]")}
          style={{
            border: ready ? undefined : "2px solid " + (paused ? AMBER : RED),
            boxShadow: !ready && !paused && !visibleBar.current ? "0 0 0 1px #ff453a33, 0 0 18px #ff453a55" : undefined,
          }}
        />
        <svg
          width="100%"
          height="100%"
          viewBox={"0 0 " + b.w + " " + b.h}
          preserveAspectRatio="none"
          stroke={RED}
          strokeWidth={3}
          fill="none"
        >
          <defs>
            <marker id="tip" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
              <path d="M0,0 L8,4 L0,8 Z" fill={RED} stroke="none" />
            </marker>
          </defs>
          {[...c.marks, ...draft].map(({ kind, x, y, u, v, label }, i) =>
            kind === "rect" || kind === "mask" ? (
              <rect
                key={i}
                x={Math.min(x, u)}
                y={Math.min(y, v)}
                width={Math.abs(x - u)}
                height={Math.abs(y - v)}
                rx={kind === "rect" ? 3 : 0}
                fill={kind === "mask" && i < c.marks.length ? "black" : "none"}
                stroke={kind === "mask" && i < c.marks.length ? "none" : undefined}
              />
            ) : label ? (
              <text key={i} x={x} y={y + 24} fontSize={24} fill={RED} stroke="none">
                {label}
              </text>
            ) : (
              <line key={i} x1={x} y1={y} x2={u} y2={v} markerEnd={kind === "arrow" ? "url(#tip)" : undefined} />
            ),
          )}
        </svg>

        {ready &&
          !tool &&
          !locked &&
          Object.entries(handles).map(([dir, [l, v]]) => (
            <span
              key={dir}
              onPointerDown={(e) => drag(e, dir)}
              className="absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-black/55 bg-white shadow"
              style={{ left: l + "%", top: v + "%", cursor: dir + "-resize" }}
            />
          ))}
      </div>
      </div>)}
      {ready && (
        <div
          className="absolute"
          style={{ left: clamp(frame.left, work.left, right - 310), top: clamp(frame.top > work.top + 36 ? frame.top - 34 : frame.top + 6, work.top, bottom - 34) }}
        >
          <button
            data-rec="size"
            disabled={locked || !!tool}
            title={locked ? t("barA.locked") : t("barA.adjust")}
            onClick={() => toggle("size")}
            className={
              "flex h-7 items-center gap-1.5 rounded-apple-sm px-2 text-xs tabular-nums hover:bg-[#25262b] " + PANEL
            }
          >
            <Maximize2 size={12} className="text-white/55" />
            {b.w} × {b.h}
            {mode === checked && <span className="text-white/70">{color === 2 ? "HDR · HEVC Main 10" : color === 1 ? "HDR → SDR · H.264" : hevc ? "SDR · HEVC" : "SDR · H.264"}</span>}
            <ChevronDown size={12} className="text-white/45" />
          </button>
          <Pop open={panel === "size"} onClose={() => open("")} className="w-56 !p-1.5">
            {[
              [0, 1],
              [16, 9],
              [4, 3],
              [1, 1],
              [9, 16],
            ].map(([a, d]) => (
              <button
                key={a}
                data-rec={a ? "ratio-" + a : "full"}
                onClick={() => {
                  setConfig({ box: fitRatio(b, m, a, d) });
                  open("");
                }}
                className="flex w-full items-center rounded-apple-sm px-2.5 py-1.5 text-left text-xs text-white/85 hover:bg-white/10"
              >
                {a ? a + " : " + d + (a === 9 ? " " + t("barA.vertical") : "") : label("full")}
              </button>
            ))}
            <div className="mt-1 border-t border-white/10 px-2.5 pb-1 pt-2 text-[11px] leading-4 text-white/45">
              {t("barA.adjust")}
            </div>
          </Pop>
        </div>
      )}
      {tool && (!live || !visibleBar.current) && (
        <div
          className="pf-in pointer-events-none absolute flex -translate-x-1/2 items-center gap-2 rounded-full bg-black/75 px-3 py-1 text-xs text-white/90"
          style={{ left: frame.left + frame.width / 2, top: frame.top + 10 }}
        >
          <PenLine size={12} />
          {t("barA.marking")}
          <Kbd>Esc</Kbd>
          {t("barA.end")}
        </div>
      )}
      <dialog ref={overlap} aria-labelledby="bar-choice" style={{left:work.left,top:work.top,right:innerWidth-right,bottom:innerHeight-bottom}} className={"m-auto w-96 rounded-2xl p-5 text-sm text-white backdrop:bg-black/40 " + PANEL}>
        <h2 id="bar-choice" className="mb-2 text-base font-semibold">{t("barA.overlap")}</h2>
        <p className="text-white/70">{t("barA.remoteDesc")} {t("barA.hiddenDesc")}</p>
        <p className="mt-2 text-white/70">{t("barA.recovery")}</p>
        <form className="mt-4" onSubmit={e => {
          e.preventDefault();
          const show = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "show";
          if (new FormData(e.currentTarget).has("remember")) setToolbar(show ? "show" : "hide");
          overlap.current?.close();
          launch(show);
        }}>
          <label className="flex items-center gap-2 text-xs"><input name="remember" type="checkbox" />{t("barA.remember")}</label>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => overlap.current?.close()}>{t("cancel")}</button>
            <button data-rec="choose-show" value="show" className="rounded-lg bg-blue-600 px-3 py-2">{t("barA.visible")}</button>
            <button data-rec="choose-hide" value="hide" className="rounded-lg bg-white/10 px-3 py-2">{t("barA.excluded")}</button>
          </div>
        </form>
      </dialog>
      {remaining > 0 && (
        <div className="absolute inset-0" onPointerDown={() => tick(0)}>
          <div className="absolute flex flex-col items-center justify-center gap-3" style={frame}>
            <div
              key={remaining}
              className="pf-count flex size-28 shrink-0 items-center justify-center rounded-full bg-black/55 text-6xl font-apple-semibold tabular-nums text-white shadow-apple-dark-xl ring-1 ring-white/15 backdrop-blur-apple"
            >
              {remaining}
            </div>
            <div className="whitespace-nowrap rounded-full bg-black/55 px-3 py-1 text-xs text-white/80">
              {t("barA.cancel")} <Kbd>Esc</Kbd> {t("cancel")}
            </div>
          </div>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className={
            "pf-in pointer-events-none fixed left-1/2 top-6 z-50 -translate-x-1/2 rounded-full px-4 py-1.5 text-[13px] " +
            PANEL
          }
        >
          {notice}
        </div>
      )}
      <div
        ref={bar}
        data-rec="bar"
        data-phase={remaining ? "countdown" : s.phase}
        className="absolute flex max-w-[calc(100vw-16px)] flex-col gap-1.5"
        style={{ left, top }}
      >
        {up && (
          <>
            {toolbar}
            {warnings}
          </>
        )}
        <div
          className={
            "flex flex-wrap items-center gap-1 whitespace-nowrap rounded-[14px] p-1.5 transition-[border-color] duration-apple " +
            PANEL +
            (paused ? " !border-[#ff9f0a]/40" : "")
          }
        >
          <span
            onPointerDown={(e) => drag(e, "bar")}
            className="flex h-8 w-4 cursor-grab items-center justify-center text-white/35 hover:text-white/70"
          >
            <GripVertical size={14} />
          </span>
          {idle && (
            <>
              <Btn
                data-rec="back"
                tip={t("barA.back")}
                kbd="Esc"
                up={!popUp}
                onClick={() => call("close", b)}
                disabled={!ready}
              >
                <ArrowLeft size={16} />
              </Btn>
              <Divider />
              <fieldset disabled={!ready} className={ready ? "contents" : "pointer-events-none contents"}>
                <RecorderOptions
                  toolbar={modeBar}
                  setToolbar={setToolbar}
                  c={c}
                  gain={gain}
                  levels={levels}
                  devices={devices}
                  folder={init.folder}
                  space={space}
                  delay={delay}
                  up={popUp}
                  panel={panel}
                  open={open}
                  set={patch => {
                    setConfig(patch);
                    void call("preferences", patch);
                  }}
                  count={delay => { count(delay); void call("preferences", { delay }); }}
                  draw={() => {
                    open("");
                    choose("rect");
                  }}
                  pick={() => load("folder")}
                  reopen={() => {
                    open("");
                    void call("reopen");
                  }}
                />
              </fieldset>
              {ready ? (
                <Tip
                  text={
                    mode !== checked
                      ? modeError
                        ? label(modeError)
                        : t("busy")
                      : c.gains[1] >= 0 && !c.pid
                        ? label("choose")
                        : space
                  }
                  kbd="Enter"
                  up={!popUp}
                >
                  <button
                    data-rec="start"
                    disabled={!canStart}
                    onClick={start}
                    className="ml-0.5 flex h-8 items-center gap-2 rounded-apple-sm bg-white/[0.1] px-3 text-[13px] font-apple-medium text-white transition-colors duration-apple-fast hover:bg-white/[0.16] active:bg-white/[0.08] disabled:opacity-50"
                  >
                    <span className="size-2 rounded-full bg-[#ff453a]" />
                    {t("barA.start")}
                  </button>
                </Tip>
              ) : (
                <button
                  data-rec="cancel-delay"
                  onClick={() => tick(0)}
                  className="ml-1 flex h-8 items-center gap-2 rounded-apple-sm bg-white/10 px-3 text-[13px] text-white hover:bg-white/15"
                >
                  {t("barA.cancelDelay", { n: remaining })}
                </button>
              )}
            </>
          )}
          {live && (
            <>
              <div className="flex h-8 items-center gap-2 px-2">
                <span
                  className={"size-2.5 rounded-full " + (paused ? "" : "pf-dot")}
                  style={{ background: paused ? AMBER : RED }}
                />
                <span className="min-w-[44px] font-apple-semibold tabular-nums">{clock(s.elapsed)}</span>
                {paused && <span className="text-xs text-[#ff9f0a]">{label("paused")}</span>}
              </div>
              <Divider />
              <Btn
                data-rec="pause"
                tone={paused ? "blue" : undefined}
                disabled={s.warning === "app"}
                tip={label(paused ? "resume" : "pause")}
                kbd={s.keys.find((k) => k === init?.pauseKey)}
                up={!popUp}
                onClick={() => call("pause")}
                className={paused ? "!px-2.5" : ""}
              >
                {paused ? (
                  <>
                    <Play size={14} fill="currentColor" />
                    {label("resume")}
                  </>
                ) : (
                  <Pause size={16} fill="currentColor" />
                )}
              </Btn>
              <Btn
                data-rec="stop"
                tip={label("stop")}
                kbd={s.keys.find((k) => k !== init?.pauseKey)}
                up={!popUp}
                onClick={() => call("stop")}
                className="!px-2.5 !text-white hover:!bg-[#ff453a]/25"
              >
                <span className="size-3 rounded-[3px] bg-[#ff453a]" />
                {t("barA.done")}
              </Btn>
              <Divider />
              {confirmAction("restart")}
              {confirmAction("discard")}
              <Divider />
              <Btn
                data-rec="draw"
                tip={t(tool ? "barA.endDraw" : "barA.draw")}
                up={!popUp}
                active={!!tool}
                onClick={() => choose(tool ? undefined : "rect")}
              >
                <PenLine size={15} />
              </Btn>
              <Btn
                data-rec="live-mic"
                tip={t(c.gains[2] > 0 ? "barA.muteMic" : "barA.openMic")}
                up={!popUp}
                tone={c.gains[2] > 0 ? undefined : "off"}
                onClick={() => mute(2)}
              >
                {c.gains[2] > 0 ? (
                  <>
                    <Mic size={15} />
                    <MiniBars level={paused ? 0 : Math.min(1, ((s.micPeak ?? 0) * c.gains[2]) / 10000)} on />
                  </>
                ) : (
                  <MicOff size={15} />
                )}
              </Btn>
              <Btn
                data-rec="live-system"
                tip={t(c.gains[audio] > 0 ? "barA.muteSys" : "barA.openSys")}
                up={!popUp}
                tone={c.gains[audio] > 0 ? undefined : "off"}
                onClick={() => mute(audio)}
              >
                {c.gains[audio] > 0 ? <Volume2 size={15} /> : <VolumeX size={15} />}
              </Btn>
              <div className="relative">
                <Btn
                  data-rec="more"
                  tip={label("more")}
                  up={!popUp}
                  active={panel === "live"}
                  onClick={() => toggle("live")}
                >
                  <MoreHorizontal size={16} />
                </Btn>
                <Pop open={panel === "live"} onClose={() => open("")} up={popUp} align="right" className="w-64 !p-1.5">
                  <button
                    data-rec="tray"
                    className="flex w-full items-center gap-2.5 rounded-apple-sm px-2.5 py-1.5 text-left text-[13px] hover:bg-white/10"
                    onClick={() => {
                      open("");
                      choose(undefined);
                      void call("hide");
                    }}
                  >
                    <Minus size={14} className="text-white/60" />
                    {t("barA.hide")}
                    <span className="ml-auto text-[11px] text-white/40">{t("barA.restore")}</span>
                  </button>
                  <div className="mx-2 my-1 h-px bg-white/10" />
                  <div className="px-2.5 py-1">
                    {(["clicks", "keys"] as const).map((id) => (
                      <Row
                        key={id}
                        id={id}
                        title={id === "keys" && c.allKeys ? t("barA.allKeys") : label(id)}
                        disabled={!allowed.current[id]}
                        on={c[id]}
                        onChange={(v) => input(id, v)}
                      />
                    ))}
                    {c.gains.map((g, i) =>
                      g < 0 ? null : (
                        <div key={i} className="mb-2 text-xs text-white/70">
                          {label([c.pid ? "other" : "system", "appSound", "mic"][i])}
                          <Volume c={c} gain={gain} i={i} name={label(["system", "appSound", "mic"][i])} />
                        </div>
                      ),
                    )}
                  </div>
                  <div className="mx-2 mb-1 mt-0.5 rounded-apple-sm bg-white/[0.04] px-2.5 py-2 text-[11px] leading-5 text-white/50">
                    {t("barA.shortcuts")}
                    {s.keys.map((key) => (
                      <div key={key}>
                        <Kbd>{key}</Kbd>{" "}
                        {key === init?.pauseKey ? label("pause") + " / " + label("resume") : t("barA.done")}
                      </div>
                    ))}
                  </div>
                </Pop>
              </div>
            </>
          )}
          {(busy || s.phase === "saving") && (
            <div className="flex h-8 min-w-64 items-center gap-2.5 px-2 text-[13px]">
              <Loader2 size={15} className="animate-spin text-white/70" />
              <span>{t(busy ? "barA.starting" : "barA.saving")}</span>
              {busy && <span className="whitespace-normal text-xs">{s.keys.map(k => label(k !== init?.pauseKey ? "stop" : "pause") + " " + k + " · ")}{t("barA.recovery")}</span>}
              <div
                role="progressbar"
                aria-valuenow={progress}
                className="h-1 flex-1 overflow-hidden rounded-full bg-white/10"
              >
                <div
                  className={
                    "h-full rounded-full bg-[var(--cf-accent)] transition-[width] " +
                    (progress === undefined ? "animate-pulse" : "")
                  }
                  style={{ width: (progress ?? 100) + "%" }}
                />
              </div>
              {progress !== undefined && (
                <span className="w-8 text-right text-xs tabular-nums text-white/55">{progress}%</span>
              )}
            </div>
          )}
        </div>
        {!up && (
          <>
            {warnings}
            {toolbar}
          </>
        )}
        {s.phase === "saving" && !!s.required && (
          <span className={"rounded-apple p-2 text-xs " + PANEL}>
            {label("remux")} {Math.ceil(s.required / 1048576)} MB · {clock(s.converted ?? 0)} / {clock(s.elapsed)}
          </span>
        )}
      </div>
    </div>
  );
}
