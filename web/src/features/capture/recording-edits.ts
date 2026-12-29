export type Cut = { start: number; end: number };
export type Clip = Cut & { speed?: number; bounds?: Cut; snap?: number };
export type Segment = Cut & { speed: number; offset: number; runStart: number };
export const speeds = [1, 1.25, 1.5, 2, 3, 4];

/** 手柄只能修改保留范围。切开时才分配新的可调范围，删除时整段移走。 */
export function splitClip(clip: Clip, point: number): Clip[] {
  const { start, end } = clip.bounds ?? clip;
  return [
    { ...clip, end: point, bounds: { start, end: point } },
    { ...clip, start: point, bounds: { start: point, end }, snap: 0 },
  ];
}

/** 鼠标、键盘和时间输入都对齐录制帧，至少留下一个完整画面。 */
export function trimClip(clip: Clip, value: number, end: boolean, fps: number, snap = 0): Clip {
  const bounds = clip.bounds ?? { start: clip.start, end: clip.end };
  const min = Math.round((end ? clip.start : bounds.start) * fps) + Number(end);
  const max = Math.round((end ? bounds.end : clip.end) * fps) - Number(!end);
  const frame = Math.max(min, Math.min(max, Math.round(value * fps)));
  const edge = end ? bounds.end : bounds.start;
  const time = frame === Math.round(edge * fps) ? edge : frame / fps;
  return end ? { ...clip, bounds, end: time } : { ...clip, bounds, start: time, snap };
}

/** 原片坐标不变，成片时间扣除空隙并按各段实际倍速累计。 */
export function arrange(clips: Clip[], speed: number) {
  let offset = 0, runStart = 0;
  return clips.map(({ start, end, speed: rate = speed }, i): Segment => {
    if (!i || start !== clips[i - 1].end) runStart = start;
    const segment = { start, end, speed: rate, offset, runStart };
    offset += (end - start) / rate;
    return segment;
  });
}

/** 原片时间落在已删除的空隙时，定位到下一段。 */
export function segmentAt(parts: Cut[], time: number) {
  let low = 0, high = parts.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (time >= parts[mid].end) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** 将片段内的播放位置换算成成片秒数，默认取片段终点。 */
export function outputTime(part: Segment, time = part.end) {
  return part.offset + (Math.max(part.start, Math.min(time, part.end)) - part.start) / part.speed;
}

/** 从成片时间定位原帧。接缝归右段，跳过已删除的画面。 */
export function sourceAt(parts: Segment[], seconds: number) {
  let low = 0, high = parts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (parts[mid].offset <= seconds) low = mid;
    else high = mid - 1;
  }
  const part = parts[low];
  const time = part.start + Math.max(0, seconds - part.offset) * part.speed;
  return { index: low, time: Math.min(part.end, time) };
}

/** 相邻片段连续读包，避免切开时丢失预测帧或切断跨界音频包。 */
export function continuousRuns(parts: Segment[]) {
  const runs: Segment[] = [];
  for (const part of parts) {
    const last = runs.at(-1);
    if (last && last.end === part.start) last.end = part.end;
    else runs.push({ ...part });
  }
  return runs;
}
