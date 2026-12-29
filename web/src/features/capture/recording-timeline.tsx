import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioBufferSink, CanvasSink, type Input } from "mediabunny";
import { Mouse, MousePointerClick, X } from "lucide-react";
import type { Cue } from "../../../../electron/recording/region";
import { clamp } from "./geometry";
import { input, type Style } from "./recording-media";
import { outputTime, segmentAt, sourceAt, type Segment } from "./recording-edits";
import { cueText } from "./recording-hints";

/** 成片时间显示到分秒，剪辑时保留毫秒以区分短片和空片。 */
export function clock(s: number, fine = s > 0 && s < 1) {
  const ms = Math.max(0, Math.round(s * 1000)), sec = Math.floor(ms / 1000);
  return [Math.floor(sec / 60), sec % 60].map(n => String(n).padStart(2, "0")).join(":") + (fine ? "." + String(ms % 1000).padStart(3, "0") : "");
}

/** 只在剪辑稳定后按成片刻度取样。单纯切开或等比变速时复用已有图像和波形。 */
function useSampleTimes(parts: Segment[], count: number) {
  const [times, setTimes] = useState<number[]>([]);
  useEffect(() => {
    const timer = setTimeout(() => {
      const length = outputTime(parts.at(-1)!);
      const next = Array.from({ length: count }, (_, i) => sourceAt(parts, length * (i + 0.5) / count).time);
      setTimes(old => old.length === count && old.every((v, i) => Math.abs(v - next[i]) < 1e-7) ? old : next);
    }, 100);
    return () => clearTimeout(timer);
  }, [parts, count]);
  return times;
}

/** 长视频也只在可见的时间刻度取样，关闭剪辑时释放解码器。 */
function Strip({ movie, parts, width, aspect }: { movie: Input; parts: Segment[]; width: number; aspect: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const times = useSampleTimes(parts, Math.min(24, Math.ceil(width / Math.max(1, 46 * aspect))));
  useEffect(() => {
    if (!width || !times.length) return;
    let cancelled = false;
    const ctx = canvas.current!.getContext("2d")!;
    /** 按时间递增取帧，相邻缩略图复用解码管线。 */
    async function sample() {
      const track = await movie.getPrimaryVideoTrack();
      if (!track || cancelled) return;
      const stride = width * 2 / times.length;
      const sink = new CanvasSink(track, { width: Math.ceil(stride), height: 92, fit: "cover", poolSize: 1 });
      let index = 0;
      for await (const frame of sink.canvasesAtTimestamps(times)) {
        if (cancelled) break;
        ctx.clearRect(index * stride, 0, stride, 92);
        if (frame) ctx.drawImage(frame.canvas, index * stride, 0, stride - 2, 92);
        index++;
      }
    }
    // 取缩略图失败时仍允许使用播放器和裁剪手柄。
    void sample().catch(() => { if (!cancelled) ctx.clearRect(0, 0, width * 2, 92); });
    return () => { cancelled = true; };
  }, [movie, times, width]);
  return <canvas ref={canvas} width={width * 2} height={92} className="absolute inset-0 size-full rounded-apple-sm bg-black/40" />;
}

const laneLabel = "pointer-events-none absolute left-1.5 top-0.5 z-[1] rounded bg-black/55 px-1 text-[10px] leading-4 text-white/75";
export type Lane = { name: string; gain: number; muted: boolean; curve: number[][] };

/** 每个像素段读取真实音频包的峰值，音量变化只重画波形。 */
const Waves = React.memo(function Waves({ url, parts, width, lanes }: { url: string; parts: Segment[]; width: number; lanes: Lane[] }) {
  const [peaks, show] = useState<number[][]>([]);
  const times = useSampleTimes(parts, Math.min(400, Math.ceil(width / 3)));
  useEffect(() => {
    if (!times.length || !lanes.length) return;
    const source = input(url);
    let cancelled = false;
    /** 一次最多解一个轨道，避免长录屏整段读入内存。 */
    async function sample() {
      const tracks = await source.getAudioTracks();
      const rows: number[][] = [];
      for (const track of tracks) {
        const row: number[] = [];
        for await (const data of new AudioBufferSink(track).buffersAtTimestamps(times)) {
          if (cancelled) return;
          let peak = 0;
          if (data) for (let c = 0; c < data.buffer.numberOfChannels; c++) {
            const pcm = data.buffer.getChannelData(c);
            for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
          }
          row.push(Math.sqrt(peak));
        }
        rows.push(row);
      }
      if (!cancelled) show(rows);
    }
    void sample().catch(() => { if (!cancelled) show([]); }).finally(() => source.dispose());
    return () => { cancelled = true; source.dispose(); };
  }, [url, times, lanes.length]);
  return <>{lanes.map(({ name, gain, muted, curve }, i) => {
    let step = 0;
    return <div key={i} className="relative overflow-hidden rounded-apple-sm bg-white/[0.03]">
      <span className={laneLabel}>{name} · {gain}%</span>
      <svg width={width} height={22} className="block">
        {peaks[i]?.map((p, j) => {
          while (step + 1 < curve.length && curve[step + 1][0] <= times[j] * 1000) step++;
          const g = curve[step][1];
          const h = clamp(p * g * 0.22, 1, 22);
          return <rect key={j} x={j * width / peaks[i].length} y={(22 - h) / 2} height={h} width={2} rx={1} fill={muted || !g ? "#ffffff30" : g > 140 ? "#ffb340" : "#5ac8fa"} />;
        })}
      </svg>
    </div>;
  })}</>;
});

type Props = {
  movie: Input; view: Segment[]; fps: number; aspect: number; time: number; parts: Segment[]; selected: number; audio: string; lanes: Lane[];
  events: Cue[]; style: Style; remove: (i: number) => void; seek: (time: number, index: number) => void;
  trim: (value: number, end: boolean, snap?: number) => void; dragging: (active: boolean) => void;
  playhead: React.RefObject<HTMLDivElement>;
};

/** 密集事件合并显示，悬停或键盘聚焦后按时间展开，保留逐条删除入口。 */
function CueLane({ events, style, remove, seek, parts, view, width }: Pick<Props, "events" | "style" | "remove" | "seek" | "parts" | "view"> & { width: number }) {
  const { t } = useTranslation("capture");
  const [active, expand] = useState<number>();
  const groups = useMemo(() => {
    const list: { left: number; indices: number[] }[] = [];
    const length = outputTime(view.at(-1)!);
    let index = 0;
    events.forEach((e, i) => {
      const time = e.time / 1000;
      while (index < parts.length && time >= parts[index].end) index++;
      if (index >= parts.length || time < parts[index].start) return;
      const left = clamp(outputTime(view[index], time) * width / length, 16, width - 16);
      const last = list.at(-1);
      // 剪掉的提示不显示，删除时仍要传回原始事件序号。
      if (last && left - last.left < 48) last.indices.push(i);
      else list.push({ left, indices: [i] });
    });
    return list;
  }, [events, parts, view, width]);
  return <div className="relative h-5 rounded-apple-sm bg-white/[0.03]">
    <span className={laneLabel}>{t("rec.input")}</span>
    {groups.map(({ indices, left }) => {
      const first = indices[0], count = indices.length;
      const open = active === first && count > 1;
      return <div key={first} style={{ left }} onMouseEnter={() => expand(first)} onMouseLeave={() => expand(undefined)}
        onFocus={() => expand(first)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) expand(undefined); }}
        className="absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center hover:z-10 focus-within:z-10">
        <div className={open ? "absolute bottom-[-10px] max-h-36 w-40 overflow-auto rounded-apple-sm border border-white/10 bg-[#2a2c33] p-1 shadow-apple-dark" : ""}
          style={open ? { left: clamp(-80, -left, width - left - 160) } : undefined}>
          {(open ? indices : [first]).map(i => {
            const e = events[i], index = segmentAt(parts, e.time / 1000);
            const click = e.label.length === 1;
            // 越过淡入时间再定位，暂停画面才能看到提示。
            const at = Math.min(parts[index].end, (e.time + Math.min(80, style.duration / 4)) / 1000);
            const text = cueText(e.label), title = e.time / 1000 + "s " + text;
            return <span key={i} className="group/cue relative flex items-center">
              <button onClick={() => seek(at, index)} title={title} aria-label={title} className={(open ? "min-w-0 flex-1 truncate rounded px-1 py-1 text-left text-[11px] hover:bg-white/10 " : "flex items-center gap-0.5 whitespace-nowrap rounded-full border border-white/10 bg-[#2a2c33] px-1 text-[9px] leading-4 text-white/80 ") + (style[click ? "clicks" : "keys"] ? "" : "opacity-30")}>
                {open ? title : click ? (e.label === "L" || e.label === "R" ? <MousePointerClick className="my-[3px]" size={10} /> : <Mouse className="my-[3px]" size={10} />) : text}
                {!open && count > 1 && <span>×{count}</span>}
              </button>
              <button data-rec={"remove-cue-" + i} aria-label={t("reviewA.remove") + " " + title} title={title} onClick={() => remove(i)} className={(open ? "flex" : "absolute -right-2 -top-2 hidden group-hover/cue:flex group-focus-within/cue:flex") + " size-4 items-center justify-center rounded-full bg-[#ff453a] text-white"}><X size={10} /></button>
            </span>;
          })}
        </div>
      </div>;
    })}
  </div>;
}

/** 手柄按各段原有刻度移动，松手后保留暗区，随时可拖回。 */
export default function Timeline({ movie, view, fps, aspect, time, parts, selected, audio, lanes, events, style, remove, seek, trim, dragging, playhead }: Props) {
  const { t } = useTranslation("capture");
  const { start, end } = parts[selected];
  const range = [start, end], current = view[selected];
  const track = useRef<HTMLDivElement>(null);
  const [grab, setGrab] = useState<{ view: Segment[]; clientX: number; value: number }>();
  const samples = grab?.view ?? view, length = outputTime(view.at(-1)!);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    observer.observe(track.current!);
    return () => observer.disconnect();
  }, []);
  // 变速只影响刻度间距，刻度值和输入框、白标一样都读原片时间。
  const ticks = useMemo(() => {
    const marks: { left: number; time: number }[] = [];
    for (const part of samples) {
      const span = length * part.speed;
      const step = span <= 1 ? 0.1 : Math.max(span > 60 ? 15 : span > 20 ? 5 : span > 6 ? 2 : 1,
        Math.ceil(span * 48 / Math.max(1, width)));
      for (let n = Math.ceil(part.start / step); n * step < part.end; n++) {
        const time = n * step, left = outputTime(part, time) * width / length;
        if (!marks.length || left - marks.at(-1)!.left >= 48) marks.push({ left, time });
      }
    }
    return marks;
  }, [samples, width, length]);
  /** 所有轨道与播放头共用同一条显示刻度。 */
  const x = (s: number, i = selected) => outputTime(view[i], s) * width / length;
  // 短片段的手柄向外让出空间，始终可以分开拖动。
  const inset = Math.min(0, (x(end) - x(start) - 28) / 2);
  const handles = [x(start) + inset, x(end) - 12 - inset];
  // 时间轴和音轨共用同一层遮罩，避免裁剪时重新解码波形。
  const shade = parts.map((part, i) => {
    const left = x(view[i].start, i), right = x(view[i].end, i);
    return <React.Fragment key={i}>
      {part.start > view[i].start && <div className="absolute inset-y-0 bg-black/70" style={{ left, width: x(part.start, i) - left }} />}
      {part.end < view[i].end && <div className="absolute inset-y-0 bg-black/70" style={{ left: x(part.end, i), width: right - x(part.end, i) }} />}
    </React.Fragment>;
  });
  /** 指针捕获避免离开手柄后中断拖动。 */
  function move(e: React.PointerEvent) {
    if (!width || !e.isPrimary || (e.type === "pointerdown" ? e.button !== 0 : !e.currentTarget.hasPointerCapture(e.pointerId))) return;
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    const rect = track.current!.getBoundingClientRect();
    const handle = (e.currentTarget as HTMLElement).dataset.handle;
    if (handle !== undefined) {
      e.stopPropagation();
      if (e.type === "pointerdown") {
        e.preventDefault();
        setGrab({ view, clientX: e.clientX, value: range[+handle] });
        dragging(true);
      } else if (grab) {
        const scale = length * current.speed / rect.width;
        // 拖动开头时仅在四个像素内向内吸附独立帧，直接输入时间不吸附。
        trim(grab.value + (e.clientX - grab.clientX) * scale, handle === "1", 4 * scale);
      }
    } else {
      const { time, index } = sourceAt(view, (e.clientX - rect.left) * length / rect.width);
      seek(time, index);
    }
  }
  return <div className="select-none">
    <div className="relative h-6 touch-none cursor-ew-resize text-[10px] tabular-nums text-white/50" onPointerDown={move} onPointerMove={move} onPointerUp={move}>
      {ticks.map(({ left, time }) => <span key={time} className="absolute -translate-x-1/2" style={{ left }}>{clock(time)}</span>)}
    </div>
    <div ref={track} className="relative h-[46px] touch-none cursor-pointer" onPointerDown={move} onPointerMove={move} onPointerUp={move}>
      <Strip movie={movie} parts={samples} aspect={aspect} width={width} />
      <div className="pointer-events-none absolute inset-0">{shade}</div>
      {parts.map((p, i) => {
        const active = i === selected;
        const left = x(p.start, i), right = x(p.end, i);
        const title = t("reviewA.part", { index: i + 1 }) + " · " + p.speed + "×";
        return <button key={i} data-part={i} aria-label={title} aria-pressed={active} onClick={e => { if (!e.detail) seek(p.start, i); }}
          className={"absolute inset-y-0 cursor-pointer overflow-hidden rounded-apple-sm focus-visible:ring-2 " + (active ? "border-y-[3px] border-[#ffd60a]" : "border border-white/50 hover:bg-white/15")}
          style={{ left, width: right - left }}>
          {(view.length > 1 || p.speed !== 1) && <span className={laneLabel + " whitespace-nowrap " + (active ? "!left-4" : "")}>{i + 1}{p.speed !== 1 && " · " + p.speed + "×"}</span>}
        </button>;
      })}
      {range.map((value, i) => <div key={i} data-handle={i} onPointerDown={move} onPointerMove={move} onPointerUp={move} onLostPointerCapture={() => { setGrab(undefined); dragging(false); }} title={t(i ? "reviewA.trimEnd" : "reviewA.trimStart")}
        className={"absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center bg-[#ffd60a] focus-within:ring-2 " + (i ? "rounded-r-apple-sm" : "rounded-l-apple-sm")}
        style={{ left: handles[i] }}>
        <input className="pointer-events-none sr-only" data-rec={i ? "end" : "from"} aria-label={t(i ? "rec.end" : "rec.from")} type="range" value={value} min={i ? start : current.start} max={i ? current.end : end} step={1 / fps} onChange={e => trim(+e.target.value, !!i)} />
        <span className="h-4 w-[2px] rounded-full bg-black/45" />
      </div>)}
      <div ref={playhead} data-rec="playhead" className="pointer-events-none absolute -bottom-1 -top-1.5 z-[2] w-0.5 -translate-x-1/2 rounded-full bg-[#fff] shadow-[0_0_0_1px_rgba(0,0,0,.4)]" style={{ left: x(time) }}>
        <span className="absolute -top-1 left-1/2 size-3 -translate-x-1/2 rounded-t-sm bg-[#fff] [clip-path:polygon(0_0,100%_0,100%_60%,50%_100%,0_60%)]" />
      </div>
    </div>
    <div className="relative mt-1.5 space-y-1">
      {!!events.length && <CueLane events={events} style={style} remove={remove} seek={seek} parts={parts} view={view} width={width} />}
      {!!lanes.length && <div className="relative">
        <div className="space-y-1"><Waves url={audio} parts={samples} width={width} lanes={lanes} /></div>
        <div className="pointer-events-none absolute inset-0">{shade}</div>
      </div>}
    </div>
  </div>;
}
