import type { Cue } from "../../../../electron/recording/region";
import type { Style } from "./recording-media";

// 点击圆环与键帽提示。尺寸、颜色和时间须与录制端 scripts/recorder/hints.h 保持一致。
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** steady 表示接着上一条显示，不重放入场动画。 */
export type Hint = { event: Cue; age: number; count: number; steady: boolean };

/** 快捷键、滚轮和鼠标按键分开处理。 */
function kindOf(label: string) {
  return label.length > 1 ? "keys" : label === "↑" || label === "↓" ? "wheel" : "button";
}
/** 去掉单个字符键用来区分鼠标提示的前缀。 */
export const cueText = (label: string) => label.replace(/^\+/, "");
/** 判断是否为打字产生的按键，鼠标提示、快捷键和功能键除外。 */
export const isTyping = (label: string) => label.length > 1 && !/^(?:(?:Win|Ctrl|Alt)\+|(?:Shift\+)?(?:F\d|Esc))/.test(label);
/** 点击提示比快捷键短，两者随同一个停留设置等比变化。 */
function lifeOf(kind: string, style: Style) {
  return kind === "keys" ? style.duration : style.duration * 760 / 1400;
}
/** 取当前应显示的提示，从新到旧排列。快捷键和滚轮只留最新一条，并统计连续次数。 */
export function activeHints(events: Cue[], style: Style, time: number, start: number): Hint[] {
  const now = time * 1000, from = start * 1000, result: Hint[] = [];
  // 事件按录制时间递增，长片跳转时只遍历当前仍可见的提示。
  let low = 0, high = events.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (events[middle].time <= now) low = middle + 1;
    else high = middle;
  }
  for (let i = low - 1; i >= 0; i--) {
    const event = events[i], age = now - event.time, kind = kindOf(event.label), life = lifeOf(kind, style);
    if (event.time < from || age >= style.duration) break;
    if (age >= life || !(kind === "keys" ? style.keys : style.clicks)) continue;
    let count = 1, steady = false;
    if (kind !== "button") {
      if (result.some(h => kindOf(h.event.label) === kind)) continue;
      for (let j = i - 1, last = event.time; j >= 0 && events[j].time >= from && last - events[j].time < life; j--) {
        if (kindOf(events[j].label) !== kind) continue;
        steady = events[j].label === event.label || steady || isTyping(event.label);
        if (events[j].label !== event.label) break;
        last = events[j].time;
        count++;
      }
    }
    result.push({ event, age, count, steady });
  }
  return result;
}

/** 限制在 0 到 1 之间。 */
const unit = (v: number) => Math.min(1, Math.max(0, v));
/** 先快后慢的进度。 */
const eased = (t: number) => 1 - (1 - unit(t)) ** 3;

/** 圆环亮起的一侧表示按下的键，滚轮在外侧加箭头。 */
export function drawClick(ctx: Context, { event, age, steady }: Hint, style: Style) {
  const { label } = event, life = lifeOf("button", style), wheel = kindOf(label) === "wheel";
  const scale = style.size / 20 * (steady ? 1 : 1 + 0.26 * (1 - eased(age / 170)));
  const alpha = (steady ? 1 : unit(age / 50)) * unit((life - age) / Math.min(260, life / 2));
  /** 按当前线宽和颜色画一段圆弧。 */
  const ring = (width: number, color: string, angle = Math.PI) => {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, 19, -angle, angle);
    ctx.stroke();
  };
  ctx.save();
  ctx.translate(event.x, event.y);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;
  ring(5, "rgba(0,0,0,.28)");
  ring(2, "rgba(255,255,255,.85)");
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.rotate(label === "L" ? Math.PI : label === "↑" ? -Math.PI / 2 : label === "↓" ? Math.PI / 2 : 0);
  ring(5.5, style.color || (label === "L" ? "#3b9cff" : label === "R" ? "#ff9500" : "#30c864"),
    label === "M" ? Math.PI : wheel ? 0.6 : 1.194);
  ctx.lineWidth = 3;
  for (let i = 0; wheel && i < 2; i++) {
    const x = 30 + i * 7;
    ctx.globalAlpha = alpha * (0.45 + 0.55 * unit(Math.sin((event.time + age) / 90 - i * 1.2)));
    ctx.beginPath();
    ctx.moveTo(x - 5, -6);
    ctx.lineTo(x, 0);
    ctx.lineTo(x - 5, 6);
    ctx.stroke();
  }
  ctx.restore();
}

let layer: OffscreenCanvas | undefined;
/** 整排键帽在底部居中，先合成再统一淡出，避免透出内部图层。 */
export function drawKeys(ctx: Context, { event, age, count, steady }: Hint, style: Style) {
  layer ??= new OffscreenCanvas(1, 1);
  const g = layer.getContext("2d")!, font = '600 20px "Segoe UI", sans-serif', edge = 24, top = 78;
  g.font = font;
  let total = -8;
  const row = cueText(event.label).split("+").map(name => {
    const x = total + 8, w = Math.max(54, g.measureText(name).width + 40);
    total = x + w;
    return { name, x, w };
  });
  // 画面很矮时同时缩小并贴近上沿，保证键帽和次数完整可见。
  const scale = Math.min(style.size / 20, ctx.canvas.width * 0.9 / total, ctx.canvas.height / 72);
  const base = Math.max(ctx.canvas.height - style.bottom, 66 * scale);
  // 改变尺寸会清空画布和绘图状态。
  layer.width = Math.ceil((total + edge * 2) * scale);
  layer.height = Math.ceil((top + edge) * scale);
  g.setTransform(scale, 0, 0, scale, edge * scale, top * scale);
  g.textAlign = "center";
  /** 填充圆角矩形。 */
  const fill = (x: number, y: number, w: number, h: number, r: number, color: string | CanvasGradient) => {
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
  };
  /** 建立纵向渐变，坐标以整排键帽的底边为零点。 */
  const gradient = (from: string, to: string, end: number) => {
    const paint = g.createLinearGradient(0, -54, 0, end);
    paint.addColorStop(0, from);
    paint.addColorStop(1, to);
    return paint;
  };
  const body = gradient("#ffffff", "#e3e6ec", -6), face = gradient("#eceef3", "#fdfdfe", -10);
  const dy = 4 * Math.sin(unit(age / 220) * Math.PI);
  g.font = font;
  for (const { name, x, w } of row) {
    for (let i = 7; i > 0; i--)
      fill(x - i, -50 - i, w + i * 2, 54 + i * 2, 12 + i, `rgba(0,0,0,${0.0084375 * (8 - i)})`);
    fill(x, -50, w, 50, 12, "#aeb4c0");
    fill(x, -54 + dy, w, 48, 12, body);
    g.strokeStyle = "rgba(90,98,115,.28)";
    g.beginPath();
    g.roundRect(x + 0.5, -53.5 + dy, w - 1, 47, 11.5);
    g.stroke();
    fill(x + 5, -51 + dy, w - 10, 39, 9, face);
    g.fillStyle = "#23262d";
    g.fillText(name, x + w / 2, -23.8 + dy);
  }
  if (count > 1) {
    const text = "×" + count, grow = 1 + 0.25 * (1 - eased(age / 180));
    g.translate(total - 2, -54);
    g.scale(grow, grow);
    g.font = '700 13px "Segoe UI", sans-serif';
    const w = g.measureText(text).width + 14;
    fill(-w / 2, -11, w, 22, 11, "#3b9cff");
    g.fillStyle = "#fff";
    g.fillText(text, 0, 4.7);
  }
  const enter = steady ? 1 : eased(age / 150);
  ctx.save();
  ctx.globalAlpha = (steady ? 1 : unit(age / 80)) * unit((style.duration - age) / Math.min(240, style.duration / 2));
  ctx.drawImage(layer, Math.round((ctx.canvas.width - layer.width) / 2),
    Math.round(base - top * scale + 10 * (1 - enter) * scale));
  ctx.restore();
}
