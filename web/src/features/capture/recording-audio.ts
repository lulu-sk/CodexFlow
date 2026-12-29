import { AudioSampleSink, type InputAudioTrack } from "mediabunny";
import { outputTime, type Segment } from "./recording-edits";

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

/** 多读一个包以覆盖起点，只让选区内的立体声采样进入变速器。 */
async function* mixAudio(tracks: InputAudioTrack[], gains: number[][][] | undefined, part: Segment, signal: AbortSignal) {
  if (!tracks.length || (gains && tracks.length !== gains.length)) throw Error("tracks");
  const from = Math.round(part.start * 48000), to = Math.round(part.end * 48000);
  const streams = tracks.map(t => new AudioSampleSink(t).samples(Math.max(0, (from - 1024) / 48000), part.end));
  let next = from;
  try {
    for (;;) {
      signal.throwIfAborted();
      const packets = await Promise.all(streams.map(s => s.next()));
      if (packets.every(p => p.done)) break;
      try {
        if (packets.some(p => p.done)) throw Error("sync");
        const first = packets[0].value!;
        const start = Math.round(first.timestamp * 48000);
        const end = Math.min(start + first.numberOfFrames, to);
        if (end <= next) continue;
        if (start > next || (start < next && next > from)) throw Error("sync");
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
          if (gains) applyVolume(src, 2, p.timestamp, gains[i]);
          for (let j = 0; j < data.length; j++) data[j] += src[j];
        });
        for (let j = 0; j < data.length; j++) data[j] = Math.max(-1, Math.min(1, data[j]));
        const block = data.subarray((next - start) * 2, (end - start) * 2);
        next = end;
        yield block;
      } finally {
        packets.forEach(p => p.value?.close());
      }
    }
    // 录制结尾的音轨可能比画面短，缺失过多时拒绝发布。
    if (to - next > 2048) throw Error("sync");
    if (next < to) yield new Float32Array((to - next) * 2);
  } finally {
    await Promise.all(streams.map(s => s.return()));
  }
}

/** 以 20 毫秒为步长，在目标位置附近找最相似的波形交叠，压缩时间并保留音高。 */
export async function* accelerate(blocks: AsyncIterable<Float32Array>, speed: number, frames: number) {
  if (speed === 1) return yield* blocks;
  const hop = 960, overlap = 480, search = 480;
  const buffer = new Float32Array(2 * 8192), tail = new Float32Array(2 * overlap);
  const stream = blocks[Symbol.asyncIterator]();
  let base = 0, size = 0, done = false;
  try {
    for (let written = 0; written < frames; written += hop) {
      const target = Math.round(written * speed);
      const drop = Math.min(size, Math.max(0, target - search - base));
      buffer.copyWithin(0, drop * 2, size * 2);
      base += drop;
      size -= drop;
      while (!done && base + size < target + search + hop + overlap) {
        const chunk = await stream.next();
        if (chunk.done) done = true;
        else {
          buffer.set(chunk.value, size * 2);
          size += chunk.value.length / 2;
        }
      }
      const length = Math.min(hop, frames - written);
      const limit = Math.min(target + search - base, size - length - (frames - written > hop ? overlap : 0));
      let best = Math.max(0, Math.min(target - base, limit)), score = -Infinity;
      // 两个声道共用同一偏移，稀疏取样只用于比对，输出保留完整采样。
      if (written && length >= overlap) for (let pos = Math.max(0, target - search - base); pos <= limit; pos += 2) {
        let dot = 0, power = 1e-9;
        for (let i = 0; i < tail.length; i += 8) {
          const l = buffer[pos * 2 + i], r = buffer[pos * 2 + i + 1];
          dot += tail[i] * l + tail[i + 1] * r;
          power += l * l + r * r;
        }
        const match = dot / Math.sqrt(power);
        if (match > score) { score = match; best = pos; }
      }
      const data = buffer.slice(2 * best, 2 * (best + length));
      if (written) for (let i = 0; i < Math.min(data.length, tail.length); i++)
        data[i] = tail[i] + (data[i] - tail[i]) * Math.floor(i / 2) / overlap;
      tail.set(buffer.subarray(2 * (best + length), 2 * Math.min(size, best + length + overlap)));
      yield data;
    }
  } finally {
    await stream.return?.();
  }
}

/** 试听和导出按绝对采样位置对齐，避免多段分别取整累积误差。 */
export async function* audioChunks(tracks: InputAudioTrack[], gains: number[][][] | undefined, part: Segment, signal: AbortSignal) {
  let frame = Math.round(part.offset * 48000);
  const count = Math.round(outputTime(part) * 48000) - frame;
  for await (const data of accelerate(mixAudio(tracks, gains, part, signal), part.speed, count)) {
    signal.throwIfAborted();
    yield { data, timestamp: frame / 48000 };
    frame += data.length / 2;
  }
}
