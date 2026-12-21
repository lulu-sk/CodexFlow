/** 原片请求值与原生助手一致，质量模式只用于保守估算。 */
export function recordingBitrate(w: number, h: number, fps: number, quality = 0) {
  // 1080p 高动态质量档已测到约 68 Mbps，不能套用平均码率的 50 Mbps 上限。
  return quality
    ? Math.max(100000000, w * h * fps)
    : Math.min(50000000, Math.max(1200000, Math.floor((w * h * fps) / 20)));
}

/** 实验参数只由主进程选择，兼容档始终沿用旧策略。 */
export function encodingModes(fps: number, requested?: string) {
  const base = { quality: 0, legacy: false, periodic: true, bt709: false, minQP: 0, nv: false, look: 0, icq: 0 };
  const legacy = { ...base, legacy: true };
  if (fps !== 30 && fps !== 60) return [legacy];
  const color = { ...base, bt709: true };
  const fallback = [color, base, legacy];
  switch (requested) {
    case "709": return fallback;
    case "28":
    case "30": return [{ ...color, minQP: Number(requested) }, ...fallback];
    case "nv28":
    case "nv30":
    case "nv16": return [{ ...color, nv: true, minQP: requested === "nv30" ? 30 : 28, look: requested === "nv16" ? 16 : 0 }, ...fallback];
    case "icq23":
    case "icq28": return [{ ...color, icq: Number(requested.slice(3)) }, ...fallback];
    default: return [base, legacy];
  }
}

/** 首帧可能自然独立，新档还须确认强制关键帧请求成功。 */
export function probeAccepted(log: string, legacy: boolean) {
  return !log.includes("warning") && (legacy || /^force [1-9]\d* 0 [\da-f]{8}\r?$/im.test(log));
}

/** 每个候选使用独立试写目录，实录开始后不再重试。 */
export async function selectEncoding(
  modes: ReturnType<typeof encodingModes>,
  probe: (mode: (typeof modes)[number]) => Promise<void>,
) {
  for (const mode of modes) {
    try {
      await probe(mode);
      return mode;
    } catch (error) {
      if (mode.legacy || (error instanceof Error && ["space", "hdr"].includes(error.message))) throw error;
    }
  }
  throw Error("hardware");
}
