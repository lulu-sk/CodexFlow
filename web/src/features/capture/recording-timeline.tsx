import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AudioBufferSink, CanvasSink, type Input } from "mediabunny";
import { Mouse, MousePointerClick, X } from "lucide-react";
import type { Cue } from "../../../../electron/recording/region";
import { clamp } from "./geometry";
import { input, type Style } from "./recording-media";
import { cueText } from "./recording-hints";

/** 时间轴和卡片都按录制时钟显示分秒。 */
export function clock(s: number, fine = false) {
  const sec = Math.max(0, Math.floor(s));
  return [Math.floor(sec / 60), sec % 60].map(n => String(n).padStart(2, "0")).join(":") + (fine ? "." + Math.floor(s * 10) % 10 : "");
}

/** 长视频也只在可见的时间刻度取样，关闭剪辑时释放解码器。 */
function Strip({ movie, duration, width, aspect }: { movie: Input; duration: number; width: number; aspect: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!width) return;
    let cancelled = false;
    const ctx = canvas.current!.getContext("2d")!;
    /** 按时间递增取帧，相邻缩略图复用解码管线。 */
    async function sample() {
      const track = await movie.getPrimaryVideoTrack();
      if (!track || cancelled) return;
      const stride = clamp(Math.round(46 * aspect), Math.ceil(width / 24), width);
      const times = Array.from({ length: Math.ceil(width / stride) }, (_, i) => duration * Math.min((i + 0.5) * stride / width, 0.999));
      const sink = new CanvasSink(track, { width: stride * 2, height: 92, fit: "cover", poolSize: 1 });
      let index = 0;
      for await (const frame of sink.canvasesAtTimestamps(times)) {
        if (cancelled) break;
        if (frame) ctx.drawImage(frame.canvas, index * stride * 2, 0, stride * 2 - 2, 92);
        index++;
      }
    }
    // 取缩略图失败时仍允许使用播放器和裁剪手柄。
    void sample().catch(() => ctx.clearRect(0, 0, width * 2, 92));
    return () => { cancelled = true; };
  }, [movie, duration, width, aspect]);
  return <canvas ref={canvas} width={width * 2} height={92} className="absolute inset-0 size-full rounded-apple-sm bg-black/40" />;
}

const laneLabel = "pointer-events-none absolute left-1.5 top-0.5 z-[1] rounded bg-black/55 px-1 text-[10px] leading-4 text-white/75";
export type Lane = { name: string; gain: number; muted: boolean; curve: number[][] };

/** 每个像素段读取真实音频包的峰值，音量变化只重画波形。 */
function Waves({ url, duration, width, lanes }: { url: string; duration: number; width: number; lanes: Lane[] }) {
  const [peaks, show] = useState<number[][]>([]);
  const count = Math.min(400, Math.ceil(width / 3));
  useEffect(() => {
    if (!count || !lanes.length) return;
    const source = input(url);
    let cancelled = false;
    /** 一次最多解一个轨道，避免长录屏整段读入内存。 */
    async function sample() {
      const tracks = await source.getAudioTracks();
      const times = Array.from({ length: count }, (_, i) => (i + 0.5) * duration / count);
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
  }, [url, duration, count, lanes.length]);
  return <>{lanes.map(({ name, gain, muted, curve }, i) => {
    let step = 0;
    return <div key={i} className="relative overflow-hidden rounded-apple-sm bg-white/[0.03]">
      <span className={laneLabel}>{name} · {gain}%</span>
      <svg width={width} height={22} className="block">
        {peaks[i]?.map((p, j) => {
          while (step + 1 < curve.length && curve[step + 1][0] <= (j + 0.5) * duration * 1000 / count) step++;
          const g = curve[step][1];
          const h = clamp(p * g * 0.22, 1, 22);
          return <rect key={j} x={j * width / count} y={(22 - h) / 2} height={h} width={2} rx={1} fill={muted || !g ? "#ffffff30" : g > 140 ? "#ffb340" : "#5ac8fa"} />;
        })}
      </svg>
    </div>;
  })}</>;
}

type Props = {
  movie: Input; duration: number; aspect: number; time: number; range: number[]; audio: string; lanes: Lane[];
  events: Cue[]; style: Style; remove: (i: number) => void; seek: (time: number) => void;
  trim: (range: number[], end: boolean) => void;
};

/** 密集事件合并显示，悬停或键盘聚焦后按时间展开，保留逐条删除入口。 */
function CueLane({ events, style, remove, seek, duration, width }: Pick<Props, "events" | "style" | "remove" | "seek" | "duration"> & { width: number }) {
  const { t } = useTranslation("capture");
  const [active, expand] = useState<number>();
  const groups = useMemo(() => {
    const list: { left: number; first: number; count: number }[] = [];
    events.forEach((e, first) => {
      const left = clamp(e.time * width / (1000 * duration), 16, width - 16);
      const last = list.at(-1);
      if (last && left - last.left < 48) last.count++;
      else list.push({ left, first, count: 1 });
    });
    return list;
  }, [events, duration, width]);
  return <div className="relative h-5 rounded-apple-sm bg-white/[0.03]">
    <span className={laneLabel}>{t("rec.input")}</span>
    {groups.map(({ first, left, count }) => {
      const open = active === first && count > 1;
      return <div key={first} style={{ left }} onMouseEnter={() => expand(first)} onMouseLeave={() => expand(undefined)}
        onFocus={() => expand(first)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) expand(undefined); }}
        className="absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center hover:z-10 focus-within:z-10">
        <div className={open ? "absolute bottom-[-10px] max-h-36 w-40 overflow-auto rounded-apple-sm border border-white/10 bg-[#2a2c33] p-1 shadow-apple-dark" : ""}
          style={open ? { left: clamp(-80, -left, width - left - 160) } : undefined}>
          {events.slice(first, first + (open ? count : 1)).map((e, offset) => {
            const i = first + offset;
            const click = e.label.length === 1;
            // 越过淡入时间再定位，暂停画面才能看到提示。
            const at = Math.min(duration, (e.time + Math.min(80, style.duration / 4)) / 1000);
            const text = cueText(e.label), title = e.time / 1000 + "s " + text;
            return <span key={i} className="group/cue relative flex items-center">
              <button onClick={() => seek(at)} title={title} aria-label={title} className={(open ? "min-w-0 flex-1 truncate rounded px-1 py-1 text-left text-[11px] hover:bg-white/10 " : "flex items-center gap-0.5 whitespace-nowrap rounded-full border border-white/10 bg-[#2a2c33] px-1 text-[9px] leading-4 text-white/80 ") + (style[click ? "clicks" : "keys"] ? "" : "opacity-30")}>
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

/** 黄色把手控制申请范围，导出仍取向内收敛的真实独立帧。 */
export default function Timeline({ movie, duration, aspect, time, range, audio, lanes, events, style, remove, seek, trim }: Props) {
  const { t } = useTranslation("capture");
  const track = useRef<HTMLDivElement>(null);
  const grab = useRef(0);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    observer.observe(track.current!);
    return () => observer.disconnect();
  }, []);
  const step = Math.max(duration > 60 ? 15 : duration > 20 ? 5 : 2, Math.ceil(duration * 48 / Math.max(1, width)));
  /** 把秒数转换为轨道坐标。 */
  const x = (s: number) => s * width / duration;
  /** 允许键盘与拖动使用同一裁剪范围检查。 */
  function adjust(i: number, value: number) {
    trim(i ? [range[0], clamp(value, range[0], duration)] : [clamp(value, 0, range[1]), range[1]], !!i);
  }
  /** 指针捕获避免离开手柄后中断拖动。 */
  function move(e: React.PointerEvent) {
    if (!width || !e.isPrimary || (e.type === "pointerdown" ? e.button !== 0 : !e.currentTarget.hasPointerCapture(e.pointerId))) return;
    if (e.type === "pointerdown") e.currentTarget.setPointerCapture(e.pointerId);
    const at = (e.clientX - track.current!.getBoundingClientRect().left) * duration / width;
    const handle = (e.currentTarget as HTMLElement).dataset.handle;
    if (handle !== undefined) {
      e.stopPropagation();
      if (e.type === "pointerdown") grab.current = at - range[+handle];
      else if (Math.abs(at - grab.current - range[+handle]) > 0.000001) adjust(+handle, at - grab.current);
    } else seek(clamp(at, range[0], range[1]));
  }
  return <div className="select-none">
    <div className="relative mb-1 h-4 text-[10px] tabular-nums text-white/35">
      {Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => <span key={i} className="absolute -translate-x-1/2" style={{ left: x(i * step) }}>{clock(i * step)}</span>)}
    </div>
    <div ref={track} className="relative h-[46px] touch-none cursor-pointer" onPointerDown={move} onPointerMove={move} onPointerUp={move}>
      <Strip movie={movie} duration={duration} aspect={aspect} width={width} />
      <div className="absolute inset-y-0 left-0 rounded-l-apple-sm bg-black/65" style={{ width: x(range[0]) }} />
      <div className="absolute inset-y-0 right-0 rounded-r-apple-sm bg-black/65" style={{ width: width - x(range[1]) }} />
      <div className="pointer-events-none absolute inset-y-0 rounded-apple-sm border-y-[3px] border-[#ffd60a]" style={{ left: x(range[0]), width: x(range[1] - range[0]) }} />
      {range.map((value, i) => <label key={i} data-handle={i} onPointerDown={move} onPointerMove={move} onPointerUp={move} title={t(i ? "reviewA.trimEnd" : "reviewA.trimStart")}
        className={"absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center bg-[#ffd60a] focus-within:ring-2 " + (i ? "rounded-r-apple-sm" : "rounded-l-apple-sm")}
        style={{ left: x(value) - (i ? 2 : 10) }}>
        <input className="sr-only" data-rec={i ? "end" : "from"} aria-label={t(i ? "rec.end" : "rec.from")} type="range" value={value} min={0} max={duration} step={0.001} onChange={e => adjust(i, +e.target.value)} />
        <span className="h-4 w-[2px] rounded-full bg-black/45" />
      </label>)}
      <div className="pointer-events-none absolute -bottom-1 -top-1 w-0.5 -translate-x-1/2 rounded-full bg-white shadow-[0_0_0_1px_rgba(0,0,0,.4)]" style={{ left: x(time) }}>
        <span className="absolute -top-1 left-1/2 size-2.5 -translate-x-1/2 rounded-full bg-white" />
      </div>
    </div>
    <div className="relative mt-1.5 space-y-1">
      {!!events.length && <CueLane events={events} style={style} remove={remove} seek={seek} duration={duration} width={width} />}
      <Waves url={audio} duration={duration} width={width} lanes={lanes} />
    </div>
  </div>;
}
