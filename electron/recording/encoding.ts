/** 每轨索引的硬上限，声音按每包 1024 个采样计数。 */
export const packetLimit = 22000000;

/** 留两秒给编码器排空和音频末包补齐，帧数由助手在写入循环中限制。 */
export function recordingFrameLimit(fps: number, audio: boolean, limit = packetLimit) {
  return Math.floor(Math.min(limit, audio ? limit * 1024 * fps / 48000 : Infinity)) - 2 * fps;
}

/** 只向界面传递已翻译的录制错误。 */
export function recordingIssue(code: string) {
  switch (code) {
    case "invalid": return "failed";
    case "input": return "inputError";
    case "source": return "display";
    case "clipboard": return "failed";
    case "stems": case "busy": case "audio": case "app": case "fragment": case "slow": case "timeline":
    case "folderError": case "hdr": case "empty": case "hardware": case "native": case "bounds": case "display":
    case "protection": case "recordLimit": case "space": return code;
    default: return "failed";
  }
}

/** 原片请求值与原生助手一致，质量模式只用于保守估算。 */
export function recordingBitrate(w: number, h: number, fps: number, quality = 0) {
  // 1080p 高动态质量档已测到约 68 Mbps，不能套用平均码率的 50 Mbps 上限。
  return quality
    ? Math.max(100000000, w * h * fps)
    : Math.min(50000000, Math.max(1200000, Math.floor((w * h * fps) / 20)));
}

/** 实验参数只由主进程选择，兼容档始终沿用旧策略。 */
export function encodingModes(fps: number, requested?: string, white = 0, preserve = false) {
  if (preserve && !white) throw Error("hdr");
  const base = { white, color: preserve ? 2 : white ? 1 : 0, hevc: preserve, quality: 0, legacy: false, periodic: true, bt709: false, minQP: 0, nv: false, look: 0, icq: 0 };
  const legacy = { ...base, legacy: true };
  const color = { ...base, bt709: true };
  if (preserve) return [{ ...color, nv: true }];
  if (white || fps === 120) return [color, { ...color, nv: true, minQP: 28 }];
  if (fps !== 30 && fps !== 60) return [legacy];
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
    default: return fallback;
  }
}

/** 正常停止必须收齐助手报告的全部视频帧，恢复时才允许保留较短前缀。 */
export function checkVideo(track: { count: number; seconds: number; maxKeyGap: number }, fps: number, frames?: number) {
  if (Math.abs(track.seconds * fps - track.count) > 0.001 || track.maxKeyGap > fps ||
      (frames !== undefined && track.count !== frames)) throw Error("timeline");
}

/** 首次初始化后计入排空时间，留出少量线程调度余量。 */
export function probeDelay(log: string, fps: number) {
  const ms = Number(/^encodeMs (\d+)\r?$/m.exec(log)?.[1] ?? Infinity);
  return ms <= (fps + 1) * 1050 / fps ? 0 : ms;
}

/** 首帧可能自然独立，新档还须确认强制关键帧请求成功。 */
export function probeAccepted(log: string, legacy: boolean) {
  return !log.includes("warning") && (legacy || /^force [1-9]\d* 0 [\da-f]{8}\r?$/im.test(log));
}

type Encoding = ReturnType<typeof encodingModes>[number];
type Probe = (mode: Encoding, checkAvc: boolean) => Promise<number | void>;

/** 多屏沿用原档位，实际选区试写失败或过慢时，才试同尺寸的八位 HEVC。 */
export function screenModes(modes: Encoding[], screens: number, adapter: string) {
  if (screens < 2 || modes[0].color || !/^adapter 10de /im.test(adapter)) return modes;
  return [...modes, { ...modes[0], hevc: true, nv: true, bt709: true, legacy: false, minQP: 28, icq: 0, look: 0 }];
}

/** 速度只影响本次排序。完整验证过的档优先，只有超时结果时仍允许实录。 */
export async function selectEncoding(
  modes: Encoding[],
  probe: Probe,
  cache?: { modes: Map<string, Encoding>; key: string; pending?: Map<string, Promise<Encoding>> },
) {
  const cached = cache?.modes.get(cache.key);
  if (cached) return cached;
  const pending = cache?.pending?.get(cache.key);
  if (pending) return pending;
  const task = chooseEncoding(modes, probe, cache);
  cache?.pending?.set(cache.key,task);
  try { return await task; }
  finally { cache?.pending?.delete(cache.key); }
}

/** 只复用完成了试写和解码校验的档位，启动失败或实录积压时由会话移除。 */
async function chooseEncoding(modes: Encoding[], probe: Probe,
  cache?: { modes: Map<string, Encoding>; key: string }) {
  let fastest: Encoding | undefined, timedOut: Encoding | undefined, best = Infinity;
  const candidates = modes.slice();
  let avcLimit = false;
  while (candidates.length) {
    const mode = candidates.shift()!;
    try {
      const delay = await probe(mode, !avcLimit && mode === modes[0] && !mode.hevc && candidates.some(m => m.hevc));
      // 超出硬件 AVC 上限时，HEVC 即便试写偏慢也没有更快的同尺寸硬编可比较。
      if (!delay || (avcLimit && mode.hevc)) {
        if (cache && !fastest && !timedOut) {
          if (cache.modes.size >= 16) cache.modes.delete(cache.modes.keys().next().value!);
          cache.modes.set(cache.key,mode);
        }
        return mode;
      }
      if (!fastest || delay < best) {
        fastest = mode;
        best = delay;
      }
    } catch (error) {
      if ((error as Error)?.name === "AbortError") throw error;
      // 首次试写前已确认超出显卡的 AVC 尺寸，优先试同尺寸 HEVC，失败仍可回到兼容档。
      if (!avcLimit && error instanceof Error && error.message === "avcLimit") {
        avcLimit = true;
        const index = candidates.findIndex(m => m.hevc);
        // 能力查询发生在实际试写之前。保留原首选，尤其是仅有一个 AVC 档的低帧率模式。
        if (index >= 0) candidates.unshift(...candidates.splice(index,1),mode);
      }
      if (error instanceof Error && ["space", "hdr"].includes(error.message)) throw error;
      if ((error instanceof Error && error.message === "slow") || (error as { killed?: boolean })?.killed)
        timedOut ??= mode;
    }
  }
  if (fastest) return fastest;
  if (timedOut) return timedOut;
  throw Error("hardware");
}
