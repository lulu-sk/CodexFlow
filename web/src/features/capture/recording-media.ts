import {
  AudioSample,
  AudioSampleSource,
  canEncodeVideo,
  VideoSample,
  VideoSampleSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP4,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  UrlSource,
  VideoSampleSink,
} from "mediabunny";
import type { Cue } from "../../../../electron/recording/region";
import { recordingBitrate } from "../../../../electron/recording/encoding";
import { activeHints, drawClick, drawKeys } from "./recording-hints";
import { continuousRuns, outputTime, segmentAt, type Clip, type Cut, type Segment } from "./recording-edits";
import { audioChunks } from "./recording-audio";
/** 尺寸为成片像素，颜色留空时按鼠标键区分。 */
export type Style = { color: string; size: number; duration: number; bottom: number; clicks: boolean; keys: boolean };
/** 预览、导出和基准使用同一组可见事件。 */
export function visibleEvents(events: Cue[], cuts: Cut[], style: Style) {
  let i = 0;
  return events.filter(e => {
    while (i < cuts.length && e.time >= cuts[i].end * 1000) i++;
    return i < cuts.length && e.time >= cuts[i].start * 1000 && (e.label.length === 1 ? style.clicks : style.keys);
  });
}
/** 需要重编码时按实际帧率控制目标码率。 */
export function exportBitrate(w: number, h: number, fps: number, mode: "current" | "middle" | "source") {
  const current = Math.max(2000000, w * h * 4);
  if (mode === "current" || !Number.isFinite(fps) || fps <= 15) return current;
  const source = recordingBitrate(w, h, fps);
  return mode === "source" ? source : Math.round((current + source) / 2);
}
/** 共享预览与导出的时间和物理像素坐标。 */
export function overlay(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  events: Cue[],
  style: Style,
  time: number,
  start: number,
) {
  for (const hint of activeHints(events, style, time, start))
    (hint.event.label.length === 1 ? drawClick : drawKeys)(ctx, hint, style);
}
/** 仅读取会话协议分配的文件。 */
export function input(url: string) {
  const source = url.startsWith("cfmovie://") && !url.endsWith("/export") ? url + "?fragments" : url;
  return new Input({ formats: [MP4], source: new UrlSource(source, { getRetryDelay: () => null }) });
}
/** 用成片时钟预排半秒。跨越删除区间时由播放器跳转并重启试听。 */
export async function audition(video: HTMLVideoElement, url: string, gains: number[][][], parts: Segment[], signal: AbortSignal) {
  const enabled = gains.flatMap((curve, i) => curve.some(([, gain]) => gain) ? [i] : []);
  if (!enabled.length) return;
  const movie = input(url), audio = new AudioContext({ sampleRate: 48000 });
  /** 拖动和暂停时同时释放解码器和已预排的声音。 */
  function close() {
    movie.dispose();
    if (audio.state !== "closed") void audio.close();
  }
  signal.addEventListener("abort", close, { once: true });
  try {
    const all = await movie.getAudioTracks();
    if (all.length !== gains.length) throw Error("tracks");
    const tracks = enabled.map(i => all[i]), curves = enabled.map(i => gains[i]);
    const from = video.currentTime, first = segmentAt(parts, from);
    /** 以视频时钟校正解码和调度延迟。 */
    const now = () => outputTime(parts[segmentAt(parts, video.currentTime)], video.currentTime);
    for (let i = first; i < parts.length && parts[i].runStart === parts[first].runStart; i++) {
      const part = i === first ? { ...parts[i], start: Math.max(from, parts[i].start), offset: outputTime(parts[i], from) } : parts[i];
      if (part.end <= part.start) continue;
      for await (const { data, timestamp } of audioChunks(tracks, curves, part, signal)) {
        while (!signal.aborted && timestamp > now() + 0.5) await new Promise(resolve => setTimeout(resolve, 80));
        if (signal.aborted) return;
        const delay = timestamp - now();
        if (delay <= -data.length / 96000) continue;
        const node = audio.createBufferSource(), buffer = audio.createBuffer(2, data.length / 2, 48000);
        for (let c = 0; c < 2; c++) {
          const channel = buffer.getChannelData(c);
          for (let j = 0; j < channel.length; j++) channel[j] = data[j * 2 + c];
        }
        node.buffer = buffer;
        node.connect(audio.destination);
        node.start(audio.currentTime + Math.max(0, delay), Math.max(0, -delay));
      }
    }
  } catch (e) {
    if (!signal.aborted) {
      close();
      throw e;
    }
  }
}
type SafeCut = Cut & { encode?: boolean };

/** 默认只取独立帧。普通录屏允许逐帧裁剪，关键帧离手柄太远时复用已有编码器。 */
export async function safeCut(movie: Input, from: number, to: number, previousEnd?: number, snap?: number): Promise<SafeCut | null> {
  const track = await movie.getPrimaryVideoTrack();
  if (!track) throw Error("video");
  const sink = new EncodedPacketSink(track),
    verify = { verifyKeyPackets: true };
  // 录制分片的帧时间可能与标称帧号相差一个时钟刻度。
  const tolerance = 0.0001;
  const last = await sink.getPacket(to + tolerance, { metadataOnly: true });
  if (!last) return null;
  const end = last.timestamp + last.duration <= to + tolerance ? last.timestamp + last.duration : last.timestamp;
  let start = previousEnd;
  if (start === undefined) {
    let first = await sink.getKeyPacket(from + tolerance, verify);
    if (first && first.timestamp < from - tolerance) first = await sink.getNextKeyPacket(first, verify);
    if (snap !== undefined && (!first || first.timestamp >= end || first.timestamp > from + snap + tolerance)) {
      const frame = await sink.getPacket(from + tolerance, { metadataOnly: true });
      if (!frame) return null;
      start = frame.timestamp < from - tolerance ? frame.timestamp + frame.duration : frame.timestamp;
      return end > start ? { start, end, encode: true } : null;
    }
    if (!first) return null;
    start = first.timestamp;
  }
  return end > start ? { start, end } : null;
}
/** 连续切开的两段共用同一帧边界，只有跳过原片时才需要新的独立帧。 */
export async function safeCuts(movie: Input, clips: Clip[], signal: AbortSignal, precise = false) {
  const cuts: (SafeCut | null)[] = [];
  for (const { start, end, snap = 0 } of clips) {
    signal.throwIfAborted();
    // 拖回接缝时，一侧是实际时间戳，另一侧是按帧号计算的时间。
    const joined = cuts.length > 0 && Math.abs(clips[cuts.length - 1].end - start) < 0.0001;
    // 前段还在修正时保留后段原边界，不能把接缝误当成一次跳切。
    const previous = joined ? cuts.at(-1) : undefined;
    cuts.push(previous === null ? null : await safeCut(movie, start, end, previous?.end, precise ? snap : undefined));
  }
  return cuts;
}
/** 独立帧开头的纯剪和变速保留视频包，精确裁剪、提示和色彩转换共用重绘路径。 */
export async function render(
  api: Pick<NonNullable<Window["recorder"]>, "call">,
  url: string,
  parts: Segment[],
  events: Cue[],
  style: Style,
  gains: number[][][] | undefined,
  solo: number | undefined,
  signal: AbortSignal,
  progress: (p: number) => void,
  mode: "current" | "middle" | "source" = "source",
  mixed = false,
  share = false,
  encode = false,
) {
  const runs = continuousRuns(parts), length = outputTime(parts.at(-1)!),
    // 极短保留区间容不下一个完整的 AAC 包时，按采样点截取，避免丢轨。
    encodeAudio = !!gains || parts.some(p => p.speed !== 1) ||
      runs.some(({ start, end }) => (Math.ceil(start * 48000 / 1024) + 1) * 1024 > end * 48000 + 1e-6),
    source = input(url + "video");
  // 分片文件的并发跳读会互相干扰，音频和视频各用一个读取器。
  let audioSource: Input | undefined;
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: parts.reduce((s, p) => s + p.end - p.start, 0) > 600 ? "fragmented" : false }),
    target: new StreamTarget(new WritableStream({ write: (chunk) => api.call("write", chunk) }), {
      chunked: true,
      chunkSize: 1024 * 1024,
    }),
  });
  try {
    const track = (await source.getPrimaryVideoTrack())!;
    if (gains || solo !== undefined) audioSource = input(url + (mixed ? "video" : "tracks"));
    else if (await source.getPrimaryAudioTrack()) audioSource = input(url + "video");
    const sound = solo !== undefined ? (await audioSource!.getAudioTracks())[solo] : await audioSource?.getPrimaryAudioTrack();
    if (audioSource && !sound) throw Error("tracks");
    if (solo !== undefined) events = [];
    const codec = await track.getCodec();
    if (codec !== "avc" && codec !== "hevc") throw Error("codec");
    const redraw = solo === undefined && (!!events.length || (codec === "hevc" ? share : encode));
    const canvas = new OffscreenCanvas(
      redraw ? await track.getDisplayWidth() : 1,
      redraw ? await track.getDisplayHeight() : 1,
    );
    const ctx = canvas.getContext("2d")!;
    const bitrate = redraw ? exportBitrate(canvas.width, canvas.height,
      mode === "current" ? 0 : Math.round((await track.computePacketStats(60)).averagePacketRate), mode) : 0;
    // 浏览器硬编码能力和原生录制不同，只在需要重绘时探测。
    const options = { width: canvas.width, height: canvas.height, bitrate, hardwareAcceleration: "prefer-hardware" as const };
    let outputCodec: "avc" | "hevc" | "vp9" = "avc";
    if (redraw && !share && !await canEncodeVideo("avc", options))
      outputCodec = await canEncodeVideo("hevc", options) ? "hevc" : "vp9";
    const video = redraw
      ? new VideoSampleSource({
          codec: outputCodec,
          keyFrameInterval: 1,
          bitrate,
          hardwareAcceleration: outputCodec === "vp9" ? "no-preference" : "prefer-hardware",
        })
      : new EncodedVideoPacketSource(codec);
    const audio = encodeAudio
      ? new AudioSampleSource({ codec: "aac", bitrate: 128000 })
      : new EncodedAudioPacketSource("aac");
    if (solo === undefined) output.addVideoTrack(video);
    if (sound) output.addAudioTrack(audio);
    await api.call("create", solo !== undefined);
    await output.start();
    // 分片只保留当前段。限制两轨输入进度差，避免快轨积压整段压缩包。
    const positions = [0, 0];
    let wake: (() => void) | undefined;
    /** 只有领先的一轨会等待，另一轨推进或结束时唤醒它。 */
    function pace(id: number, time: number) {
      positions[id] = time;
      if (time >= positions[1 - id] - 1) {
        wake?.();
        wake = undefined;
      }
      if (time > positions[1 - id] + 1 && Number.isFinite(time))
        return new Promise<void>(resolve => { wake = resolve; });
    }
    /** 连续画面共用一个解码器，提示仍根据原片时间绘制。 */
    async function pictures() {
      if (solo !== undefined) return;
      if (video instanceof VideoSampleSource) {
        const sink = new VideoSampleSink(track);
        let next = 0;
        for (const { start, end } of runs) {
          for await (const frame of sink.samples(start, end)) {
            try {
              signal.throwIfAborted();
              if (frame.timestamp < start - 1e-6 || frame.timestamp + frame.duration > end + 1e-6) continue;
              const part = parts[segmentAt(parts, frame.timestamp + 1e-6)];
              const time = frame.timestamp * 1000, timestamp = outputTime(part, frame.timestamp);
              const duration = frame.duration / part.speed;
              while (next < events.length && events[next].time <= time) next++;
              if (codec === "hevc" || (next && time - events[next - 1].time < style.duration)) {
                frame.draw(ctx, 0, 0);
                overlay(ctx, events, style, frame.timestamp, start);
                const sample = new VideoSample(canvas, { timestamp, duration });
                try {
                  await video.add(sample);
                } finally {
                  sample.close();
                }
              } else {
                frame.setTimestamp(timestamp);
                frame.setDuration(duration);
                await video.add(frame);
              }
              await pace(0, timestamp);
              progress(timestamp / length);
            } finally {
              frame.close();
            }
          }
        }
      } else {
        const sink = new EncodedPacketSink(track), decoderConfig = (await track.getDecoderConfig())!;
        for (const { start, end } of runs) {
          const first = await sink.getKeyPacket(start, { verifyKeyPackets: true });
          if (!first || Math.abs(first.timestamp - start) > 1e-7) throw Error("cut");
          let next = start;
          for await (const p of sink.packets(first)) {
            signal.throwIfAborted();
            if (Math.abs(p.timestamp - next) > 1e-6 || !(p.duration > 0)) throw Error("cut");
            if (p.timestamp + p.duration > end + 1e-7) break;
            next = p.timestamp + p.duration;
            const part = parts[segmentAt(parts, p.timestamp + 1e-7)], timestamp = outputTime(part, p.timestamp);
            await video.add(p.clone({ timestamp, duration: p.duration / part.speed }), { decoderConfig });
            await pace(0, timestamp);
            progress(timestamp / length);
          }
          if (Math.abs(next - end) > 1e-6) throw Error("cut");
        }
      }
      video.close();
    }
    /** 原速只复制完整音频包，调音和变速按采样点裁剪，单轨导出沿用同一时间轴。 */
    async function sounds() {
      if (!sound) return;
      if (audio instanceof EncodedAudioPacketSource) {
        const sink = new EncodedPacketSink(sound), decoderConfig = (await sound.getDecoderConfig())!;
        for (const { start, end, offset } of runs) {
          for await (const p of sink.packets((await sink.getPacket(start)) ?? undefined)) {
            signal.throwIfAborted();
            if (p.timestamp < start) continue;
            if (p.timestamp + p.duration > end + 1e-7) break;
            const timestamp = offset + (p.timestamp - start);
            await pace(1, timestamp);
            await audio.add(p.clone({ timestamp }), { decoderConfig });
            if (solo !== undefined) progress(timestamp / length);
          }
        }
      } else {
        const tracks = gains ? await audioSource!.getAudioTracks() : [sound];
        /** 编码器消费完当前块再读下一块，避免积压整段采样。 */
        const write = async (data: Float32Array, timestamp: number) => {
          const sample = new AudioSample({ data, format: "f32", sampleRate: 48000, numberOfChannels: 2, timestamp });
          try {
            await pace(1, timestamp);
            await audio.add(sample);
            if (solo !== undefined) progress(timestamp / length);
          } finally {
            sample.close();
          }
        };
        for (const part of parts) {
          for await (const { data, timestamp } of audioChunks(tracks, gains, part, signal)) await write(data, timestamp);
        }
        // Windows 的 AAC 编码器至少需要两包才能收尾。只给极短成片补静音，不读取被剪掉的声音。
        const frames = Math.round(length * 48000);
        if (frames < 2048) await write(new Float32Array((2048 - frames) * 2), frames / 48000);
      }
      audio.close();
    }
    await Promise.all([pictures().finally(() => pace(0, Infinity)), sounds().finally(() => pace(1, Infinity))]);
    signal.throwIfAborted();
    await output.finalize();
    await api.call("seal");
    const before = !redraw && codec === "hevc" ? await track.getColorSpace() : undefined;
    source.dispose();
    audioSource?.dispose();
    const check = input(url + "export");
    try {
      let finalStamp = 0;
      const tracks = await check.getTracks();
      if (tracks.length !== Number(solo === undefined) + Number(!!sound)) throw Error("tracks");
      for (const t of tracks) {
        const sink = new EncodedPacketSink(t);
        // 音频两端各允许一个完整 AAC 包的边界舍入，重编码另计末包补零。
        const edge = t.isAudioTrack() ? 1024 / 48000 : 0;
        let next = 0;
        for await (const p of sink.packets(undefined, undefined, { metadataOnly: true })) {
          signal.throwIfAborted();
          if (!(p.duration > 0) || p.timestamp < 0 || Math.abs(p.timestamp - next) > (next ? 0 : edge) + 0.0001)
            throw Error("sync");
          if (t.isVideoTrack()) finalStamp = p.timestamp;
          next = p.timestamp + p.duration;
        }
        if (!next || next > length + (encodeAudio ? edge * 2 : 0) + 0.0001 || next < length - edge * 2 - 0.0001)
          throw Error("sync");
      }
      if (solo === undefined) {
        const v = (await check.getPrimaryVideoTrack())!,
          sink = new VideoSampleSink(v);
        if (await v.getCodec() !== (redraw ? outputCodec : codec)) throw Error("codec");
        if (redraw && (await v.getDisplayWidth() !== canvas.width || await v.getDisplayHeight() !== canvas.height)) throw Error("size");
        if (!redraw && codec === "hevc") {
          const after = await v.getColorSpace();
          if (!before || after.transfer !== before.transfer || after.primaries !== before.primaries ||
            after.matrix !== before.matrix || after.fullRange !== false || before.fullRange !== false) throw Error("color");
        }
        for (const time of [0, finalStamp]) {
          const sample = await sink.getSample(time + 0.000001);
          if (!sample) throw Error("decode");
          const stamp = sample.timestamp;
          sample.close();
          if (Math.abs(stamp - time) > 0.00001) throw Error("decode");
        }
      }
    } finally {
      check.dispose();
    }
    signal.throwIfAborted();
    return await api.call<string>("publish");
  } catch (e) {
    await output.cancel().catch(() => {});
    await api.call("cancel");
    throw e;
  } finally {
    source.dispose();
    audioSource?.dispose();
  }
}
