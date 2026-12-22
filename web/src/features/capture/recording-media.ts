import {
  AudioBufferSink,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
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
export type Style = { color: string; size: number; duration: number; bottom: number; clicks: boolean; keys: boolean };
export type Cut = { start: number; end: number };
/** 预览、导出和基准使用同一组可见事件。 */
export function visibleEvents(events: Cue[], cut: Cut | null | undefined, style: Style) {
  return events.filter((e) =>
    (!cut || (e.time >= cut.start * 1000 && e.time < cut.end * 1000)) &&
    (e.label.length === 1 ? style.clicks : style.keys),
  );
}
/** 提示版按实际帧率控制目标码率，纯剪不参与重编码。 */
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
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = style.color;
  ctx.lineWidth = 3;
  ctx.font = "bold " + style.size + "px Segoe UI";
  let row = 0;
  // 事件按录制时间递增，长片跳转时只遍历当前仍可见的提示。
  let low = 0,
    high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (events[middle].time <= time * 1000) low = middle + 1;
    else high = middle;
  }
  for (let i = low - 1; i >= 0; i--) {
    const e = events[i];
    if (e.time < start * 1000 || time * 1000 - e.time >= style.duration) break;
    if (e.label.length === 1) {
      if (!style.clicks) continue;
      ctx.beginPath();
      ctx.arc(e.x, e.y, style.size * 0.8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillText(e.label, e.x + style.size, e.y);
    } else if (style.keys) {
      const y = ctx.canvas.height - style.bottom - row++ * (style.size + 12);
      ctx.fillStyle = "#17181ddd";
      ctx.fillRect(12, y - style.size, ctx.measureText(e.label).width + 20, style.size + 10);
      ctx.fillStyle = style.color;
      ctx.fillText(e.label, 22, y);
    }
  }
  ctx.restore();
}
/** 仅读取会话协议分配的文件。 */
export function input(url: string) {
  const source = url.startsWith("cfmovie://") && !url.endsWith("/export") ? url + "?fragments" : url;
  return new Input({ formats: [MP4], source: new UrlSource(source, { getRetryDelay: () => null }) });
}
/** 按原始时间轴逐段调音，试听和导出共用同一采样边界。 */
export function applyVolume(data: Float32Array, channels: number, time: number, curve: number[][]) {
  let i = 0, high = curve.length;
  while (i + 1 < high) {
    const mid = (i + high) >>> 1;
    if (curve[mid][0] <= time * 1000) i = mid;
    else high = mid;
  }
  for (let start = 0; start < data.length; i++) {
    const end = i + 1 === curve.length ? data.length :
      Math.min(data.length, Math.round((curve[i + 1][0] - time * 1000) * 48) * channels);
    const scale = curve[i][1] / 100;
    for (; start < end; start++) data[start] *= scale;
  }
}
/** 分轨按同一个回放时钟调度，最多预排半秒，拖动和暂停时关闭音频上下文。 */
export async function audition(
  video: HTMLVideoElement,
  url: string,
  gains: number[][][],
  end: number,
  signal: AbortSignal,
) {
  const movie = input(url),
    audio = new AudioContext({ sampleRate: 48000 });
  const close = () => {
    movie.dispose();
    if (audio.state !== "closed") void audio.close();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    const tracks = await movie.getAudioTracks();
    if (tracks.length !== gains.length) throw Error("tracks");
    await Promise.all(
      tracks.map(async (t, i) => {
        if (gains[i].every(([, gain]) => !gain)) return;
        for await (const { timestamp, buffer, duration } of new AudioBufferSink(t).buffers(video.currentTime, end)) {
          while (!signal.aborted && timestamp > video.currentTime + 0.5)
            await new Promise((resolve) => setTimeout(resolve, 100));
          if (signal.aborted || timestamp + duration > end) return;
          const delay = timestamp - video.currentTime;
          if (delay <= -duration) continue;
          const node = audio.createBufferSource();
          for (let channel = 0; channel < buffer.numberOfChannels; channel++)
            applyVolume(buffer.getChannelData(channel), 1, timestamp, gains[i]);
          node.buffer = buffer;
          node.connect(audio.destination);
          node.start(audio.currentTime + Math.max(0, delay), Math.max(0, -delay));
        }
      }),
    );
  } catch (e) {
    if (!signal.aborted) {
      close();
      throw e;
    }
  }
}
/** 向内选择真实独立帧和完整结束帧。 */
export async function safeCut(movie: Input, from: number, to: number) {
  const track = await movie.getPrimaryVideoTrack();
  if (!track) throw Error("video");
  const sink = new EncodedPacketSink(track),
    verify = { verifyKeyPackets: true };
  let first = await sink.getKeyPacket(from, verify);
  if (first && first.timestamp < from - 1e-7) first = await sink.getNextKeyPacket(first, verify);
  const last = await sink.getPacket(to);
  if (!first || !last) return null;
  const end = last.timestamp + last.duration <= to + 1e-7 ? last.timestamp + last.duration : last.timestamp;
  return end > first.timestamp ? { start: first.timestamp, end } : null;
}
/** 仅复制保留区间内完整数据包。音量改变只重新编码声音。 */
export async function render(
  api: Pick<NonNullable<Window["recorder"]>, "call">,
  url: string,
  cut: Cut,
  events: Cue[],
  style: Style,
  gains: number[][][] | undefined,
  solo: number | undefined,
  signal: AbortSignal,
  progress: (p: number) => void,
  mode: "current" | "middle" | "source" = "source",
  mixed = false,
  share = false,
) {
  const { start, end } = cut,
    source = input(url + "video"),
    stems = gains || solo !== undefined ? input(url + (mixed ? "video" : "tracks")) : undefined;
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: end - start > 600 ? "fragmented" : false }),
    target: new StreamTarget(new WritableStream({ write: (chunk) => api.call("write", chunk) }), {
      chunked: true,
      chunkSize: 1024 * 1024,
    }),
  });
  try {
    const track = (await source.getPrimaryVideoTrack())!,
      sound = solo !== undefined ? (await stems!.getAudioTracks())[solo] : await source.getPrimaryAudioTrack();
    if (solo !== undefined) events = [];
    const codec = await track.getCodec();
    if (codec !== "avc" && codec !== "hevc") throw Error("codec");
    const redraw = !!events.length || (codec === "hevc" && share && solo === undefined);
    const canvas = new OffscreenCanvas(
      redraw ? await track.getDisplayWidth() : 1,
      redraw ? await track.getDisplayHeight() : 1,
    );
    const ctx = canvas.getContext("2d")!;
    const video = redraw
      ? new VideoSampleSource({
          codec: "avc",
          keyFrameInterval: 1,
          bitrate: exportBitrate(canvas.width, canvas.height,
            mode === "current" ? 0 : Math.round((await track.computePacketStats(60)).averagePacketRate), mode),
          hardwareAcceleration: "prefer-hardware",
        })
      : new EncodedVideoPacketSource(codec);
    const audio = gains
      ? new AudioSampleSource({ codec: "aac", bitrate: 128000 })
      : new EncodedAudioPacketSource("aac");
    if (solo === undefined) output.addVideoTrack(video);
    if (sound) output.addAudioTrack(audio);
    await api.call("create", solo !== undefined);
    await output.start();
    // 分片只保留当前段。限制两轨输入进度差，避免快轨积压整段压缩包。
    const positions = [start, start];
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
    /** 画面特效只渲染用户保留的区间。 */
    async function pictures() {
      if (solo !== undefined) return;
      if (video instanceof VideoSampleSource) {
        let next = 0;
        for await (const frame of new VideoSampleSink(track).samples(start, end)) {
          try {
            signal.throwIfAborted();
            if (frame.timestamp < start - 1e-6 || frame.timestamp + frame.duration > end + 1e-6) continue;
            const time = frame.timestamp * 1000, timestamp = Math.max(0, frame.timestamp - start);
            while (next < events.length && events[next].time <= time) next++;
            if (codec === "hevc" || (next && time - events[next - 1].time < style.duration)) {
              frame.draw(ctx, 0, 0);
              overlay(ctx, events, style, frame.timestamp, start);
              const sample = new VideoSample(canvas, { timestamp, duration: frame.duration });
              try {
                await video.add(sample);
              } finally {
                sample.close();
              }
            } else {
              frame.setTimestamp(timestamp);
              await video.add(frame);
            }
            await pace(0, time / 1000);
            progress(timestamp / (end - start));
          } finally {
            frame.close();
          }
        }
      } else {
        const sink = new EncodedPacketSink(track),
          first = await sink.getKeyPacket(start, { verifyKeyPackets: true });
        if (!first || Math.abs(first.timestamp - start) > 1e-7) throw Error("cut");
        const decoderConfig = (await track.getDecoderConfig())!;
        let next = start;
        for await (const p of sink.packets(first)) {
          signal.throwIfAborted();
          if (Math.abs(p.timestamp - next) > 1e-6 || !(p.duration > 0)) throw Error("cut");
          if (p.timestamp + p.duration > end + 1e-7) break;
          next = p.timestamp + p.duration;
          await video.add(p.clone({ timestamp: p.timestamp - start }), { decoderConfig });
          await pace(0, p.timestamp);
          progress((p.timestamp - start) / (end - start));
        }
        if (Math.abs(next - end) > 1e-6) throw Error("cut");
      }
      video.close();
    }
    /** 轨道严格共用同一段时间，边缘包不向外取整。 */
    async function sounds() {
      if (!sound) return;
      if (audio instanceof EncodedAudioPacketSource) {
        const sink = new EncodedPacketSink(sound),
          decoderConfig = (await sound.getDecoderConfig())!;
        for await (const p of sink.packets((await sink.getPacket(start)) ?? undefined)) {
          signal.throwIfAborted();
          if (p.timestamp < start) continue;
          if (p.timestamp + p.duration > end + 1e-7) break;
          await pace(1, p.timestamp);
          await audio.add(p.clone({ timestamp: p.timestamp - start }), { decoderConfig });
        }
      } else {
        const streams = (await stems!.getAudioTracks()).map((t) => new AudioSampleSink(t).samples(start, end));
        if (streams.length !== gains!.length) throw Error("tracks");
        for (;;) {
          signal.throwIfAborted();
          const packets = await Promise.all(streams.map((s) => s.next()));
          if (packets.every((p) => p.done)) break;
          try {
            if (packets.some((p) => p.done)) throw Error("sync");
            const first = packets[0].value!;
            if (first.timestamp < start || first.timestamp + first.duration > end + 1e-7) continue;
            // 工作线程没有 AudioBuffer，直接混合交错的浮点采样。
            const data = new Float32Array(first.numberOfFrames * 2),
              src = new Float32Array(data.length);
            packets.forEach(({ value: p }, i) => {
              if (
                !p ||
                p.numberOfChannels !== 2 ||
                p.sampleRate !== 48000 ||
                p.numberOfFrames !== first.numberOfFrames ||
                Math.abs(p.timestamp - first.timestamp) > 0.00003
              )
                throw Error("sync");
              p.copyTo(src, { format: "f32", planeIndex: 0 });
              applyVolume(src, 2, p.timestamp, gains![i]);
              for (let j = 0; j < data.length; j++) data[j] += src[j];
            });
            for (let j = 0; j < data.length; j++) data[j] = Math.max(-1, Math.min(1, data[j]));
            const sample = new AudioSample({
              data,
              format: "f32",
              sampleRate: 48000,
              numberOfChannels: 2,
              timestamp: first.timestamp - start,
            });
            try {
              await pace(1, first.timestamp);
              await audio.add(sample);
            } finally {
              sample.close();
            }
          } finally {
            packets.forEach((p) => p.value?.close());
          }
        }
      }
      audio.close();
    }
    await Promise.all([pictures().finally(() => pace(0, Infinity)), sounds().finally(() => pace(1, Infinity))]);
    signal.throwIfAborted();
    await output.finalize();
    await api.call("seal");
    const before = !redraw && codec === "hevc" ? await track.getColorSpace() : undefined;
    source.dispose();
    stems?.dispose();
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
        if (!next || next > end - start + (gains ? edge * 2 : 0) + 0.0001 || next < end - start - edge * 2 - 0.0001)
          throw Error("sync");
      }
      if (solo === undefined) {
        const v = (await check.getPrimaryVideoTrack())!,
          sink = new VideoSampleSink(v);
        if (await v.getCodec() !== (redraw ? "avc" : codec)) throw Error("codec");
        if (!redraw && codec === "hevc") {
          const after = await v.getColorSpace();
          if (String(after.transfer) !== "pq" || String(after.primaries) !== "bt2020" || String(after.matrix) !== "bt2020-ncl" ||
            after.fullRange !== false || before?.transfer !== after.transfer) throw Error("color");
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
    stems?.dispose();
  }
}
