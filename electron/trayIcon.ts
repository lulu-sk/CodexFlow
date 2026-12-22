// SPDX-License-Identifier: Apache-2.0
import { nativeImage, type NativeImage } from "electron";

export type IconState = "normal" | "running" | "attention" | "recording";
/** 在原图右下角合成带描边的小标记，Windows 位图为预乘 BGRA。 */
export function iconFrames(icon: NativeImage, dark: boolean, scale: number) {
  const width = Math.max(16, Math.round(16 * scale));
  const base = icon.resize({ width, height: width });
  const pixels = base.toBitmap();
  /** 方向只影响蓝色小弧，不旋转品牌图。 */
  function mark(color: number[], frame = -1) {
    const data = Buffer.from(pixels);
    for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
      const dx = (x + .5) * 16 / width - 12, dy = (y + .5) * 16 / width - 12;
      const r = Math.hypot(dx, dy);
      if (r > 4) continue;
      const angle = (Math.atan2(dy, dx) / (2 * Math.PI) + 2 - frame / 16) % 1;
      const ink = r <= 3.25 && (frame < 0 || (r >= 1.5 && angle < .73));
      data.set(ink ? color : dark ? [30, 30, 30, 255] : [255, 255, 255, 255], (y * width + x) * 4);
    }
    return nativeImage.createFromBitmap(data, { width, height: width });
  }
  return { normal: [base], recording: [mark([48, 48, 235, 255])], attention: [mark([0, 137, 255, 255]), mark([63, 185, 255, 255])],
    running: Array.from({ length: 16 }, (_, i) => mark([255, 145, 33, 255], i)) };
}

/** 一个播放时钟，同状态的更新不重置提示。 */
export function iconPlayer(draw: (state: IconState, index: number) => void) {
  let current: IconState | undefined, enabled = false, index = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  /** 停止后即使旧回调已入队也不能影响新状态。 */
  function stop() {
    clearInterval(timer);
    timer = undefined;
  }
  /** 换主题只重绘当前帧。 */
  function update(state: IconState, animate: boolean, repaint = false) {
    const changed = current !== state;
    if (!changed && enabled === animate) {
      if (repaint) draw(state, index);
      return;
    }
    stop();
    current = state;
    enabled = animate;
    index = 0;
    draw(state, index);
    if (!current || !animate || !(state === "running" || changed && state === "attention")) return;
    const end = Date.now() + 3000;
    const clock = timer = setInterval(() => {
      if (clock !== timer) return;
      if (state === "attention" && Date.now() >= end) { index = 0; stop(); }
      else index = (index + 1) % (state === "running" ? 16 : 2);
      draw(state, index);
    }, state === "running" ? 250 : 500);
  }
  return { update, stop() { stop(); current = undefined; } };
}
