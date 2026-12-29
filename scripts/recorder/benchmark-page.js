import { input, overlay, render, visibleEvents } from "../../web/src/features/capture/recording-media";
import { arrange } from "../../web/src/features/capture/recording-edits";
import { VideoSampleSink } from "mediabunny";

const canvas = document.createElement("canvas");
document.body.style = "margin:0;overflow:hidden;background:#171c28";
document.body.append(canvas);
const ctx = canvas.getContext("2d", { willReadFrequently: true });
let raf,
  presented = [];
// 生成绘制和识别校验共用的代码行。
function codeLine(line) {
  return "const item" + line + " = 记录.filter(x => x.count !== 120); // 0O1l {} [] ,.; 细线";
}
// 固定的两列代码和运动轨迹，按编号可以无损重绘任意源帧。
function draw(c, scene, id, fps) {
  const { width: w, height: h } = c.canvas,
    t = id / fps,
    phase = t % 5;
  const offset =
    scene === "C"
      ? Math.floor(Math.min(phase, 2) * 240 + Math.max(0, Math.min(phase - 2, 2)) * 720) + (phase >= 4.25 ? 300 : 0)
      : scene === "B"
        ? Math.floor(Math.min(1, Math.max(0, (phase - 3) * 3)) * 180)
        : 0;
  for (let col = 0; col < 2; col++) {
    const x = (col * w) / 2;
    c.fillStyle = col ? "#f8fafc" : "#171c28";
    c.fillRect(x, 0, w / 2, h);
    c.font = (col ? 12 : 14) + "px Consolas, Microsoft YaHei";
    for (let i = 0; i < h / 20 + 1; i++) {
      const line = i + Math.floor(offset / 20),
        y = 20 * i - (offset % 20) + 17;
      const text = codeLine(line);
      c.fillStyle = line % 4 === 0 ? "#e44454" : line % 4 === 1 ? "#3684ea" : col ? "#1c2334" : "#eaf0ff";
      c.fillText(scene === "B" && i === 8 ? text.slice(0, Math.floor(phase * 35)) : text, x + 12, y);
    }
    c.fillRect(x + 6, 16, 1, h - 32);
  }
  if (Math.floor(t * 2) % 2 === 0) c.fillRect(14, 181, 2, 16);
  if (scene === "B") {
    c.fillStyle = "#57abff66";
    if (phase > 2 && phase < 3) c.fillRect(14, 160, 310, 20);
    if (phase > 1 && phase < 2) {
      c.fillStyle = "#475569";
      c.fillRect(320, 182, 170, 46);
      c.fillStyle = "white";
      c.fillText("filter   find   flat", 330, 207);
    }
    c.beginPath();
    c.arc(70 + phase * 120, 230 + Math.sin(t * 4) * 70, 8, 0, 2 * Math.PI);
    c.fill();
  }
  if (scene === "D") {
    for (let i = 0; i < 3600; i++) {
      c.fillStyle = "hsl(" + ((i * 71 + Math.floor(t / 2) * 130) % 360) + " 75% 55%)";
      c.fillRect(
        (i * 113 + Math.floor(t * (150 + (i % 600)))) % w,
        (i * 59 + Math.floor(t * (90 + (i % 400)))) % h,
        12 + (i % 46),
        8 + (i % 24),
      );
    }
  }
  if (scene !== "A")
    for (let i = 0; i < 24; i++) {
      c.fillStyle = ((id | 0xa00000) >> i) & 1 ? "white" : "black";
      c.fillRect(i * 12, 0, 12, 12);
    }
}
// 只记录实际执行绘制的动画回调，独立统计源端漏号。
export function play({ scene, fps, w, h }) {
  cancelAnimationFrame(raf);
  canvas.width = w;
  canvas.height = h;
  canvas.style.width = w / devicePixelRatio + "px";
  canvas.style.height = h / devicePixelRatio + "px";
  presented = [];
  let start;
  /** 与屏幕刷新同步，跳过已错过的源帧。 */
  function tick(ts) {
    start ??= ts;
    const id = Math.round(((ts - start) * fps) / 1000);
    if (presented.at(-1) !== id) {
      draw(ctx, scene, id, fps);
      presented.push(id);
    }
    raf = requestAnimationFrame(tick);
  }
  raf = requestAnimationFrame(tick);
  return [innerWidth * devicePixelRatio, innerHeight * devicePixelRatio];
}
// 隐藏测试窗口前冻结时间轴。
export function stop() {
  cancelAnimationFrame(raf);
  return presented;
}
// 亮度分块结构相似度，使用原尺寸区域，排除顶部编号。
function similarity(a, b) {
  let total = 0;
  for (let y = 0; y < 128; y += 8)
    for (let x = 0; x < 384; x += 8) {
      let s = 0,
        t = 0,
        ss = 0,
        tt = 0,
        st = 0;
      for (let j = 0; j < 8; j++)
        for (let i = 0; i < 8; i++) {
          const k = ((y + j) * 384 + x + i) * 4;
          const u = 0.299 * a[k] + 0.587 * a[k + 1] + 0.114 * a[k + 2],
            v = 0.299 * b[k] + 0.587 * b[k + 1] + 0.114 * b[k + 2];
          s += u;
          t += v;
          ss += u * u;
          tt += v * v;
          st += u * v;
        }
      s /= 64;
      t /= 64;
      total +=
        ((2 * s * t + 6.5025) * (2 * (st / 64 - s * t) + 58.5225)) /
        ((s * s + t * t + 6.5025) * (ss / 64 + tt / 64 - s * s - t * t + 58.5225));
    }
  return total / 768;
}
const url = "cfbench://local/";
// 离线组逐帧生成相同输入，文件按原生纹理要求使用蓝绿红透明度顺序。
export async function generate({ scene, w, h, fps, seconds }) {
  canvas.width = w;
  canvas.height = h;
  for (let i = 0; i < fps * seconds; i++) {
    draw(ctx, scene, i, fps);
    const bytes = ctx.getImageData(0, 0, w, h).data;
    for (let j = 0; j < bytes.length; j += 4) {
      const r = bytes[j];
      bytes[j] = bytes[j + 2];
      bytes[j + 2] = r;
    }
    const response = await fetch(url + "write/" + i * bytes.length, { method: "POST", body: bytes });
    if (!response.ok) throw Error("source");
  }
}
// 按成片编号重绘源帧，不用采集统计冒充缺帧率。
export async function score({ w, h, fps, scene }) {
  const movie = input(url + "video"),
    ref = new OffscreenCanvas(w, h).getContext("2d", { willReadFrequently: true });
  const ids = [],
    scores = [];
  let bad = 0;
  try {
    const track = await movie.getPrimaryVideoTrack();
    for await (const f of new VideoSampleSink(track).samples()) {
      try {
        f.draw(ctx, 0, 0);
        const strip = ctx.getImageData(0, 2, 288, 8).data;
        let n = 0;
        for (let i = 0; i < 24; i++) {
          let sum = 0;
          for (let y = 0; y < 8; y++) for (let x = 2; x < 10; x++) sum += strip[(288 * y + 12 * i + x) * 4];
          if (sum > 128 * 64) n |= 1 << i;
        }
        if (scene !== "A" && n >>> 20 !== 10) {
          bad++;
          continue;
        }
        const id = scene === "A" ? Math.round(f.timestamp * fps) : n & 0xfffff;
        ids.push([id, f.timestamp]);
        if (w >= 400 && h >= 300) {
          draw(ref, scene, id, fps);
          const roi = [12, 136, 384, 128];
          scores.push(similarity(ref.getImageData(...roi).data, ctx.getImageData(...roi).data));
        }
      } finally {
        f.close();
      }
    }
    return { bad, ids, scores };
  } finally {
    movie.dispose();
  }
}
// 按原像素截取两列红、蓝文字，取离线首帧以固定行号和位置。
export async function textRegions(source) {
  canvas.width = 1920;
  canvas.height = 1080;
  if (source) draw(ctx, "A", 0, 60);
  else {
    const movie = input(url + "video");
    let frame;
    try {
      frame = await new VideoSampleSink(await movie.getPrimaryVideoTrack()).getSample(0);
      frame.draw(ctx, 0, 0);
    } finally {
      frame?.close();
      movie.dispose();
    }
  }
  const area = document.createElement("canvas");
  area.width = 650;
  area.height = 80;
  const crop = area.getContext("2d");
  return [0, 1].flatMap((col) =>
    [4, 5].map((line) => {
      crop.fillStyle = col ? "#f8fafc" : "#171c28";
      crop.fillRect(0, 0, 650, 80);
      crop.drawImage(canvas, col * 960 + 8, line * 20, 630, 20, 10, 30, 630, 20);
      return { col, line, expected: codeLine(line), png: area.toDataURL().split(",")[1] };
    }),
  );
}
// 固定点击、滚轮和快捷键，调用与结果页相同的导出和首尾解码路径。
export async function copy(mode, end) {
  const cut = arrange([{ start: 0, end }], 1),
    style = { color: "#ff563d", size: 20, bottom: 36, duration: 1000, clicks: mode !== "trim", keys: mode !== "trim" };
  const events = visibleEvents(
    ["L", "↑", "Ctrl+C"].map((label, i) => ({ label, x: 960, y: 540, time: 500 + i * 500 })),
    cut,
    style,
  );
  const api = {
    /** 只发送已编码的输出块。 */
    async call(op, value) {
      if (op === "write") {
        const r = await fetch(url + "write/" + value.position, { method: "POST", body: value.data });
        if (!r.ok) throw Error("write");
      }
    },
  };
  await render(
    api,
    url,
    cut,
    events,
    style,
    undefined,
    undefined,
    new AbortController().signal,
    () => {},
    mode === "trim" ? "current" : mode,
  );
  if (mode === "trim") return;
  const source = input(url + "video"),
    output = input(url + "export");
  try {
    const a = new VideoSampleSink(await source.getPrimaryVideoTrack()),
      b = new VideoSampleSink(await output.getPrimaryVideoTrack());
    const ref = new OffscreenCanvas(1920, 1080).getContext("2d", { willReadFrequently: true });
    const actual = new OffscreenCanvas(1920, 1080).getContext("2d", { willReadFrequently: true });
    const scores = [];
    for await (const frame of b.samples()) {
      let original;
      try {
        original = await a.getSample(frame.timestamp + frame.duration / 2);
        if (!original || Math.abs(original.timestamp - frame.timestamp) > 0.0001) throw Error("alignment");
        original.draw(ref, 0, 0);
        overlay(ref, events, style, original.timestamp, 0);
        frame.draw(actual, 0, 0);
        const roi = frame.timestamp < 1.5 ? [900, 490, 384, 128] : [768, 952, 384, 128];
        scores.push(similarity(ref.getImageData(...roi).data, actual.getImageData(...roi).data));
      } finally {
        frame.close();
        original?.close();
      }
    }
    return scores;
  } finally {
    source.dispose();
    output.dispose();
  }
}
