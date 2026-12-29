import { expect, it, vi } from "vitest";
import { EncodedPacket, EncodedPacketSink, InputVideoTrack, type Input } from "mediabunny";
import { exportBitrate, safeCuts, visibleEvents } from "./recording-media";
import { accelerate, applyVolume } from "./recording-audio";
import { arrange, continuousRuns, outputTime, segmentAt, sourceAt, speeds, splitClip, trimClip } from "./recording-edits";
import { activeHints, cueText, isTyping } from "./recording-hints";
import { recordingBitrate } from "../../../../electron/recording/encoding";
import { pinAnchor } from "../../../../electron/captureGeometry";

it("录前估算遵守上下限，导出按实测帧率独立选档", () => {
  expect(recordingBitrate(640, 360, 15)).toBe(1200000);
  expect(recordingBitrate(7680, 4320, 60)).toBe(50000000);
  expect(recordingBitrate(1920, 1080, 60, 45)).toBe(124416000);
  expect(exportBitrate(1920, 1080, 15, "source")).toBe(8294400);
  expect(exportBitrate(1920, 1080, 30, "current")).toBe(8294400);
  expect(exportBitrate(1920, 1080, 30, "middle")).toBe(5702400);
  expect(exportBitrate(1920, 1080, 60, "source")).toBe(6220800);
  expect(exportBitrate(1920, 1080, NaN, "source")).toBe(8294400);
});

it("只保留启用且位于裁剪区间内的提示", () => {
  const style = { color: "red", size: 20, bottom: 10, duration: 500, clicks: false, keys: true };
  const events = ["L", "Ctrl+C", "Ctrl+V"].map((label, time) => ({ label, time, x: 0, y: 0 }));
  expect(visibleEvents(events, [{ start: 0.001, end: 0.002 }], style)).toEqual([events[1]]);
  expect(visibleEvents(events, [{ start: 0, end: 1 }], { ...style, keys: false })).toEqual([]);
  expect(visibleEvents(events, [{ start: 0, end: 0.001 }, { start: 0.002, end: 1 }], { ...style, clicks: true })).toEqual([events[0], events[2]]);
});

it("切开不丢帧，移除后接缝定位到右段，只有跟随整体的片段一起变速", () => {
  const clips = [{ start: 1, end: 3 }, { start: 3, end: 6, speed: 1.5 }, { start: 8, end: 10 }];
  const parts = arrange(clips, 2);
  expect(parts.map(p => [p.offset, p.speed, p.runStart])).toEqual([[0, 2, 1], [1, 1.5, 1], [3, 2, 8]]);
  expect(continuousRuns(parts).map(p => [p.start, p.end])).toEqual([[1, 6], [8, 10]]);
  expect(outputTime(parts[0])).toBe(1);
  expect(outputTime(parts[2])).toBe(4);
  expect(arrange(clips, 4).map(p => p.speed)).toEqual([4, 1.5, 4]);
  expect(segmentAt(parts, 7)).toBe(2);
  expect(sourceAt(parts, -1)).toEqual({ index: 0, time: 1 });
  expect(sourceAt(parts, 3)).toEqual({ index: 2, time: 8 });
  expect(sourceAt(parts, 5)).toEqual({ index: 2, time: 10 });
  for (const time of [1, 1.5, 3, 4.5, 8, 9, 10]) {
    const index = segmentAt(parts, time);
    expect(sourceAt(parts, outputTime(parts[index], time))).toEqual({ index, time });
  }
});

it("连续调整两端可拖回原片，切开后各自保留范围和倍速，最短一帧", () => {
  const original = { start: 0, end: 6, speed: 2 };
  const clip = trimClip(trimClip(original, 1, false, 60), 5, true, 60);
  expect(clip.bounds).toEqual({ start: 0, end: 6 });
  expect(trimClip(trimClip(clip, 0, false, 60), 6, true, 60)).toMatchObject(original);
  const [left, right] = splitClip(clip, 3);
  expect(trimClip(left, 6, true, 60)).toMatchObject({ start: 1, end: 3, speed: 2, bounds: { start: 0, end: 3 } });
  expect(trimClip(right, 0, false, 60)).toMatchObject({ start: 3, end: 5, speed: 2, bounds: { start: 3, end: 6 } });
  expect(trimClip(left, 3, false, 60).start).toBeCloseTo(3 - 1 / 60);
  expect(trimClip(right, 3, true, 60).end).toBeCloseTo(3 + 1 / 60);
});

it("普通录屏可精剪到两个独立帧之间，连续切开不重复编码，靠近独立帧时仍可无损裁剪", async () => {
  const movie = { getPrimaryVideoTrack: async () => Object.create(InputVideoTrack.prototype) } as Input;
  const key = vi.spyOn(EncodedPacketSink.prototype, "getKeyPacket").mockResolvedValue(new EncodedPacket(new Uint8Array(1), "key", 0, 1 / 60));
  const next = vi.spyOn(EncodedPacketSink.prototype, "getNextKeyPacket").mockResolvedValue(new EncodedPacket(new Uint8Array(1), "key", 1, 1 / 60));
  const packet = vi.spyOn(EncodedPacketSink.prototype, "getPacket").mockImplementation(async time =>
    new EncodedPacket(new Uint8Array(1), "delta", Math.floor(time * 60) / 60, 1 / 60));
  const signal = new AbortController().signal;
  try {
    expect(await safeCuts(movie, [{ start: 0.3, end: 0.4 }, { start: 0.4, end: 0.5 }], signal, true))
      .toEqual([{ start: 0.3, end: 0.4, encode: true }, { start: 0.4, end: 0.5 }]);
    expect(key).toHaveBeenCalledOnce();
    expect(await safeCuts(movie, [{ start: 59 / 60, end: 2, snap: 0.02 }], signal, true)).toEqual([{ start: 1, end: 2 }]);
    expect(await safeCuts(movie, [{ start: 59 / 60, end: 1, snap: 0.02 }], signal, true))
      .toEqual([{ start: 59 / 60, end: 1, encode: true }]);
    // 分片时间戳比标称帧号少一个刻度时，拖回接缝仍应连续。
    expect(await safeCuts(movie, [{ start: 0, end: 0.5 - 1 / 60000 }, { start: 0.5, end: 1 }], signal, true))
      .toEqual([{ start: 0, end: 0.5 }, { start: 0.5, end: 1 }]);
  } finally {
    key.mockRestore();
    next.mockRestore();
    packet.mockRestore();
  }
});

it("无安全切点时不裁掉相连后段，恢复后两段共用一个真实帧边界", async () => {
  const movie = { getPrimaryVideoTrack: async () => Object.create(InputVideoTrack.prototype) } as Input;
  const key = vi.spyOn(EncodedPacketSink.prototype, "getKeyPacket").mockResolvedValueOnce(null)
    .mockResolvedValue(new EncodedPacket(new Uint8Array(1), "key", 1, 0.25));
  const packet = vi.spyOn(EncodedPacketSink.prototype, "getPacket").mockImplementation(async time =>
    new EncodedPacket(new Uint8Array(1), "delta", Math.floor(time * 4) / 4, 0.25));
  const signal = new AbortController().signal;
  const clips = [{ start: 1.3, end: 1.6 }, { start: 1.6, end: 3 }];
  try {
    expect(await safeCuts(movie, clips, signal)).toEqual([null, null]);
    clips[0].start = 1;
    expect(await safeCuts(movie, clips, signal)).toEqual([{ start: 1, end: 1.5 }, { start: 1.5, end: 3 }]);
    expect(key).toHaveBeenCalledTimes(2);
  } finally {
    key.mockRestore();
    packet.mockRestore();
  }
});

it.each(speeds)("%s 倍速按目标采样数收尾，左右声道保留音高和相位", async speed => {
  const samples = 48037, frames = Math.round(samples / speed);
  /** 以录屏音频包的大小生成左右反相的 440 赫兹测试音。 */
  async function* tone() {
    for (let i = 0; i < samples; i += 1024) {
      const data = new Float32Array(Math.min(samples - i, 1024) * 2);
      for (let j = 0; j < data.length; j += 2) {
        data[j] = Math.sin((i + j / 2) * 2 * Math.PI * 440 / 48000);
        data[j + 1] = -data[j];
      }
      yield data;
    }
  }
  let written = 0, crossings = 0, last = 0, error = 0;
  for await (const block of accelerate(tone(), speed, frames)) {
    written += block.length / 2;
    for (let j = 0; j < block.length; j += 2) {
      if (last <= 0 && block[j] > 0) crossings++;
      last = block[j];
      error = Math.max(error, Math.abs(block[j] + block[j + 1]));
    }
  }
  expect(written).toBe(frames);
  expect(error).toBe(0);
  expect(Math.abs(crossings - 440 * frames / 48000)).toBeLessThan(2);
});

it("快捷键和滚轮只显示最新一条并合并连续次数，点击各自显示", () => {
  const style = { color: "", size: 20, bottom: 36, duration: 1400, clicks: true, keys: true };
  const events = ([[0, "Ctrl+Z"], [100, "L"], [200, "Ctrl+Z"], [300, "L"], [400, "↓"], [500, "↓"], [1700, "Ctrl+Z"], [1800, "Ctrl+C"]] as const)
    .map(([time, label]) => ({ time, label, x: 0, y: 0 }));
  /** 列出某一时刻显示的内容与次数。 */
  const at = (time: number, start = 0, patch = {}) =>
    activeHints(events, { ...style, ...patch }, time, start).map(h => h.event.label + h.count);
  expect(at(0.6)).toEqual(["↓2", "L1", "Ctrl+Z2", "L1"]);
  // 点击先于快捷键消失，裁掉的事件不计数。
  expect(at(1.5)).toEqual(["Ctrl+Z2"]);
  expect(at(0.6, 0.15)).toEqual(["↓2", "L1", "Ctrl+Z1"]);
  expect(at(1.75)).toEqual(["Ctrl+Z1"]);
  expect(at(1.85)).toEqual(["Ctrl+C1"]);
  expect(at(0.6, 0, { keys: false })).toEqual(["↓2", "L1", "L1"]);
  expect(at(0.6, 0, { clicks: false })).toEqual(["Ctrl+Z2"]);
  expect(at(3.3)).toEqual([]);
});

it("单独按下的字母不会当成鼠标点击，连续打字时直接换键帽", () => {
  const style = { color: "", size: 20, bottom: 36, duration: 1400, clicks: true, keys: true };
  const events = ([[0, "+L"], [200, "+↑"], [400, "Shift+F"], [600, "Ctrl+C"], [800, "Ctrl+V"]] as const).map(([time, label]) => ({ time, label, x: 0, y: 0 }));
  /** 取某一时刻的提示，确认同一时刻只有一组键帽。 */
  const at = (time: number) => activeHints(events, { ...style, clicks: false }, time, 0).map(h => [cueText(h.event.label), h.steady]);
  expect(at(0.1)).toEqual([["L", false]]);
  expect(at(0.3)).toEqual([["↑", true]]);
  expect(at(0.5)).toEqual([["Shift+F", true]]);
  // 快捷键仍有各自的入场动画。
  expect(at(0.9)).toEqual([["Ctrl+V", false]]);
  expect(activeHints(events, { ...style, keys: false }, 0.3, 0)).toEqual([]);
  // 剪辑页据此提醒录屏含有打字内容，重新打开的录屏也适用。
  expect(["+L", "Enter", "Shift+F", "L", "↑", "Ctrl+C", "Shift+F2", "Esc"].filter(isTyping)).toEqual(["+L", "Enter", "Shift+F"]);
});

it("重混按原时间轴恢复分段音量，裁剪不重置静音", () => {
  const curve = [[0, 100], [1, 20], [2, 0], [3, 100]];
  const data = new Float32Array(384).fill(5);
  applyVolume(data, 2, 0, curve);
  expect([data[95], data[96], data[192], data[288]]).toEqual([5, 1, 0, 5]);
  const clip = new Float32Array(96).fill(5);
  applyVolume(clip, 1, 0.002, curve);
  expect([clip[47], clip[48]]).toEqual([0, 5]);
  const long = Array.from({ length: 100000 }, (_, i) => [i, 50]);
  long.push([99999, 0]);
  applyVolume(clip, 1, 99.999, long);
  expect(clip[95]).toBe(0);
});
import { captureName, normalizeCapture } from "../../../../electron/captureSettings";
import { classify } from "../../../../electron/feedback/ocr";
import { scrollDelta, scrollOffset, scrollRange } from "./desktop-scroll";
import { fitScrollBox, scrollPosition, scrollWindows } from "./scroll-layout";
import { defaults, outlineColor, sequence } from "./options";
import { comparisonRects, splitTranslation, translationRegions, translationRows } from "./translation-image";
import { formulaText, tableText } from "./pin-image";
import { hoverStack, wheelRect, directions, edge, handlesOf, outsideEdge, resize, pinScale } from "./geometry";

it("贴图八个方向等比缩放，拖边忽略平行位移", () => {
  expect(pinAnchor("")).toEqual({x:0,y:0});
  expect(pinAnchor("nw")).toEqual({x:1,y:1});
  expect(pinAnchor("e")).toEqual({x:0,y:0});
  expect(pinAnchor("n")).toEqual({x:0,y:1});
  for (const handle of directions) {
    const dx=handle.includes("w") ? -20 : handle.includes("e") ? 20 : 70;
    const dy=handle.includes("n") ? -10 : handle.includes("s") ? 10 : 70;
    expect(pinScale(handle,200,100,dx,dy)).toBeCloseTo(1.1);
    expect(pinScale(handle,200,100,-dx,-dy)).toBeCloseTo(.9);
  }
});
import { captionLine, hits, constrain, control, handles, textLeader, textRows, translateShape, turnPoint } from "./objects";
import { defaultPrivacy, intersect, isMasked, toggleGroup, type Unit } from "./privacy";

it("长截图的独立预览随方向贴边，浮层和拖动后的工具栏避开穿透区域", () => {
  const area = {x:0,y:0,w:1440,h:900};
  for (const rect of [{x:200,y:250,w:610,h:430},{x:12,y:8,w:1260,h:880},{x:800,y:300,w:640,h:600}]) {
    const panel = scrollPosition(rect,area)!;
    const {bar,slots} = panel;
    const moved = fitScrollBox(slots,{...bar,x:rect.x+40,y:rect.y+50})!;
    expect(intersect(rect,moved)).toBeNull();
    for (const horizontal of [true,false]) {
      const view = {w:horizontal ? 1400 : 610,h:horizontal ? 430 : 900,horizontal};
      const {preview,popup} = scrollWindows(panel,bar,view,{x:bar.x+bar.w/2,y:bar.y+bar.h/2});
      const boxes = [bar,popup!,preview!];
      for (const [i,b] of boxes.entries()) {
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.y).toBeGreaterThanOrEqual(0);
        expect(b.x+b.w).toBeLessThanOrEqual(area.w);
        expect(b.y+b.h).toBeLessThanOrEqual(area.h);
        for (const other of [rect,...boxes.slice(0,i)]) expect(intersect(b,other)).toBeNull();
      }
      if (rect.x===200) {
        if (horizontal) expect(preview!.y+preview!.h).toBeLessThan(rect.y);
        else expect(preview!.x).toBeGreaterThan(rect.x+rect.w);
      }
    }
  }
});
import { decodePixels, dimensions, ordered, protectedLayers, type Capture, type Shape } from "./image";
import { joinScreens, keepScreenEdge, screenAt, screenPieces, shiftPoint, snapJoinedEdge, windowRegion } from "./screen-layout";

const full = { x: 0, y: 0, w: 800, h: 600 };

it("自动全屏识别去掉外溢窗口边框，保留真正的跨屏窗口和工作区", () => {
  const right = { x: 1920, y: 0, w: 1920, h: 1080 };
  expect(windowRegion({ x: 1915, y: -5, w: 1925, h: 1090 }, [right])).toEqual(right);
  for (const box of [{ ...right, x: 1700, w: 2140 }, { ...right, h: 1032 }])
    expect(windowRegion(box, [right])).toEqual(box);
});

it("远程双屏按越界方向拼接，接缝对齐且只从各自可见范围取像素", () => {
  const main = {x:0,y:1080,w:3840,h:2160,scaleFactor:1.5};
  const other = {x:1440,y:0,w:1920,h:1080,scaleFactor:1.25};
  const shot = {desktop:true,full:{x:0,y:0,w:3840,h:3240},monitors:[main,other],regions:[main,other],units:[],
    bitmap:{width:3840,height:3240,close:vi.fn()},origin:{x:-300,y:-1080,w:3840,h:3240}};
  const a = {x:3837,y:1623}, b = {x:1447,y:347};
  const joined = joinScreens(shot,main,other,a,b,1,1)!;
  expect(joined.full).toEqual({x:0,y:0,w:5760,h:2160});
  expect(shiftPoint(b,screenAt(joined,b.x,b.y))).toEqual({x:3847,y:543});
  expect(screenAt(joined,1440,1080)?.source).toBe(main);
  expect(screenPieces({x:3800,y:500,w:100,h:100},joined.monitors,true)).toEqual([
    {x:3800,y:1580,w:40,h:100},{x:1440,y:304,w:60,h:100}]);
  expect(dimensions({shot:joined,rect:joined.full,native:false} as Capture)).toMatchObject({width:5760,height:2160});
  expect(joinScreens(shot,other,main,b,a,1,1)?.monitors.reverse()).toEqual(joined.monitors);
  expect(joinScreens(shot,main,other,{x:2000,y:1085},{x:2001,y:1078},1,1)).toBeUndefined();
  expect(joinScreens(shot,main,other,{x:3838,y:1081},{x:1445,y:1078},1,1)).toBeUndefined();
  expect(joinScreens({...shot,monitors:[main,other,full]},main,other,a,b,1,1)).toBeUndefined();
});

it("常规错位左右屏不重排，远程从下沿进入另一屏上沿时支持上下拼接", () => {
  const left = {...full,y:100}, right = {...full,x:800};
  const shot = {desktop:true,full:{x:0,y:0,w:1600,h:700},monitors:[right,left],regions:[],units:[],bitmap:{width:1600,height:700,close:vi.fn()}};
  expect(joinScreens(shot,left,right,{x:792,y:500},{x:802,y:500},1,1)).toBeUndefined();
  expect(joinScreens(shot,left,right,{x:400,y:698},{x:1100,y:3},1,1)?.monitors[1]).toMatchObject({x:100,y:600});
  // 两屏高度错开，斜拖后相对各屏的位置从底部变到顶部，实际垂直坐标仍连续。
  const lower = {...right,y:575};
  expect(joinScreens({...shot,monitors:[full,lower]},full,lower,{x:650,y:590},{x:920,y:588},1,1)).toBeUndefined();
});

it("远程上下拼接时，短屏右沿不跳屏，只在跨屏调宽时补齐长屏", () => {
  const small = {x:0,y:0,w:400,h:600}, big = {...full,x:400};
  const shot = {desktop:true,full:{...full,w:1200},monitors:[small,big],regions:[],units:[],bitmap:{width:1200,height:600,close:vi.fn()}};
  const joined = joinScreens(shot,big,small,{x:750,y:599},{x:250,y:0},1,1)!;
  const raw = {x:400,y:490};
  keepScreenEdge(raw,small,1,1);
  const screen = screenAt(joined,raw.x,raw.y)!;
  expect(shiftPoint(raw,screen)).toEqual({x:499,y:1090});
  const crop = {x:20,y:30,w:479,h:1060};
  expect(snapJoinedEdge({...crop},joined,screen,499,1090,1,1,"se")).toEqual({...crop,w:780});
  expect(snapJoinedEdge({...crop},joined,screen,499,1090,1,1,"s")).toEqual(crop);
  expect(snapJoinedEdge({...crop,x:100,w:399},joined,screen,100,1090,1,1,"w")).toEqual({...crop,x:0,w:499});
});

it("控制点按可见边居中，普通单屏和连续双屏不改变几何中点或拖动方向", () => {
  const main = {x:0,y:1080,w:3840,h:2160}, other = {x:1440,y:0,w:1920,h:1080};
  const desktop = {x:0,y:0,w:3840,h:3240};
  const nodes = handlesOf(desktop,[main,other]);
  expect(nodes[3]).toEqual([3840,1080+1080]);
  expect(nodes[7]).toEqual([0,1080+1080]);
  expect(nodes[1]).toEqual([2400,0]);
  expect(nodes[5]).toEqual([1920,3240]);
  nodes.forEach(([x,y],i) => expect(edge(desktop,x,y)).toBe(directions[i]));
  expect(handlesOf(full,[full])).toEqual(handlesOf(full));
  const wide = {...full,w:1600};
  expect(handlesOf(wide,[full,{...full,x:800}])).toEqual(handlesOf(wide));
  expect(handlesOf(wide,[full,{...full,x:800,y:150}])[1]).toEqual([400,0]);
  expect(handlesOf({...wide,w:2000},[full,{...full,x:1500,w:500}])[1]).toEqual([400,0]);
});
const rect = { x: 10, y: 20, w: 200, h: 100 };

it("新配置默认按本地时间命名并保留原始像素，已选的固定名称和缩小选项保留",()=>{
  expect(normalizeCapture()).toMatchObject({saveFolder:"",datedName:true,resolution:"native",historyLimit:100,areaLimit:100,pinLimit:100,historyMaxMB:1024,restoreOpenPins:true,pinOrder:"closed",doubleClick:"both"});
  expect(normalizeCapture({ doubleClick: "unknown" as never }).doubleClick).toBe("both");
  for (const doubleClick of ["insert", "copy"] as const)
    expect(normalizeCapture({ doubleClick }).doubleClick).toBe(doubleClick);
  expect(normalizeCapture({datedName:false,resolution:"ui",historyLimit:0})).toMatchObject({datedName:false,resolution:"ui",historyLimit:0});
  expect(normalizeCapture({historyLimit:99,areaLimit:99999,pinLimit:0})).toMatchObject({historyLimit:99,areaLimit:99999,pinLimit:0});
  expect(normalizeCapture({historyLimit:8}).historyLimit).toBe(100);
  expect(normalizeCapture({historyLimit:8,areaLimit:100}).historyLimit).toBe(8);
  expect(normalizeCapture({historyLimit:100000,areaLimit:-1,pinLimit:0.5,historyMaxMB:0})).toMatchObject({historyLimit:100,areaLimit:100,pinLimit:100,historyMaxMB:1024});
  expect(normalizeCapture({saveFolder:"invalid\0folder"}).saveFolder).toBe("");
  expect(captureName(false)).toBe("Capture.png");
  expect(captureName(true,new Date(2026,0,2,3,4,5))).toBe("CodexFlow_2026-01-02_03-04-05.png");
});

it("同一行的识别块按词距组合，保留隔开的栏位和坐标",()=>{
  const word={x:12,y:8,w:30,h:12,text:"File"};
  expect(translationRows([[word,{...word,x:46,text:"path"},{...word,x:120,text:"状态"}]])).toEqual([
    {...word,w:64,text:"File path"},{...word,x:120,text:"状态"}]);
  expect(word.w).toBe(30);
  expect(translationRows([["設定","を","開く","。"].map((text,i)=>({...word,x:i*34,text}))])[0].text).toBe("設定を開く。");
});

it("标号和提示符不合并到正文，同列上下框相交时互不覆盖",()=>{
  const label={x:4,y:10,w:16,h:20,text:"1."};
  const title={...label,x:23,w:90,text:"First"};
  const next={...title,y:26,text:"Second"};
  const side={...title,x:162,text:"Status"};
  const rows=translationRows([[label,title,side],[{...label,y:26,text:">_"},next]]);
  expect(rows.map(r=>r.text)).toEqual(["1.","First","Status",">_","Second"]);
  const regions=translationRegions(rows,300,80);
  expect(regions[1]).toMatchObject({right:162,bottom:28,h:18});
  expect(regions[4]).toMatchObject({top:28,y:28,h:18});
  expect(regions[2].h).toBe(20);
});

it("窄栏优先在词间换行，不拆组合字符或单个长词",()=>{
  expect(splitTranslation("Open the settings")).toEqual(["Open the","settings"]);
  expect(splitTranslation("éclair")).toEqual(["éclair"]);
  expect(splitTranslation("打开设置").join("")).toBe("打开设置");
  expect(splitTranslation("one two three four five six",3).join(" ")).toBe("one two three four five six");
  expect(splitTranslation("打开，重试").some(line=>line.startsWith("，"))).toBe(false);
});

it("对照图优先贴右，靠边改贴左，全屏缩小避让两行工具栏",()=>{
  const bar={top:500,up:true};
  expect(comparisonRects(full,bar,rect)[1].x).toBe(222);
  expect(comparisonRects(full,bar,{...rect,x:600})[1].x).toBe(388);
  const [a,b]=comparisonRects(full,bar,full);
  expect(a.x+a.w).toBeLessThan(b.x);
  expect(b.x+b.w).toBeLessThan(full.w);
  expect(b.y+b.h).toBeLessThan(bar.top-46);
});

it("自动描边跟随字色切换明暗，手选颜色优先", () => {
  expect(outlineColor(defaults,"#ffffff")).toBe("#202020");
  expect(outlineColor(defaults,"#15171c")).toBe("#ffffff");
  expect(outlineColor({...defaults,outlineColor:"#0a84ff"},"#ffffff")).toBe("#0a84ff");
});

it("贴边换行保留空行和原始光标位置，不拆开组合字符", () => {
  const input="甲乙丙\n\n🙂é一";
  const rows=textRows(input,2,s=>Array.from(s.normalize()).length);
  expect(rows).toEqual([{text:"甲乙",start:0},{text:"丙",start:2},{text:"",start:4},
    {text:"🙂é",start:5},{text:"一",start:9}]);
  for (const row of rows) expect(input.slice(row.start,row.start+row.text.length)).toBe(row.text);
});

it("旧配置缺项保持反馈全遮、输入框不遮，部分揭开后整类恢复全遮", () => {
  const settings = normalizeCapture();
  expect(settings.shortcuts).toEqual({ insert:null,feedback:null,pin:null,restore:null,record:null,pause:"Ctrl+Alt+F9",stop:"Ctrl+Alt+F10" });
  expect(normalizeCapture({ shortcuts:{ ...settings.shortcuts,pin:"Ctrl+2" } }).shortcuts.pin).toBe("Ctrl+2");
  expect(normalizeCapture({ shortcuts:{ ...settings.shortcuts,pin:null } }).shortcuts.pin).toBeNull();
  expect(normalizeCapture({ shortcuts:{ ...settings.shortcuts,restore:"Ctrl+3" } }).shortcuts.restore).toBe("Ctrl+3");
  expect(normalizeCapture({ shortcuts:{ ...settings.shortcuts,pin:"Ctrl+Alt+F8" } }).shortcuts.pin).toBe("Ctrl+Alt+F8");
  const p = defaultPrivacy("feedback", settings);
  const units: Unit[] = [0, 1].map(i => ({ box: rect, id: "terminal:" + i, group: "terminal" }));
  expect(Object.values(p.groups).every(Boolean)).toBe(true);
  expect(Object.values(defaultPrivacy("input", settings).groups).some(Boolean)).toBe(false);
  p.overrides[units[0].id] = false;
  expect(units.map(u => isMasked(u, p))).toEqual([false, true]);
  const restored = toggleGroup(p, units, "terminal");
  expect(restored.overrides).toEqual({});
  expect(restored.groups.terminal).toBe(true);
  expect(toggleGroup(restored, units, "terminal").groups.terminal).toBe(false);
});

it("拖边和拖角保持对边，锁定比例不越界", () => {
  expect(edge(rect, 10, 70)).toBe("w");
  expect(edge(rect, 210, 120)).toBe("se");
  expect(resize(rect, "w", 5, 60, false, full)).toEqual({ ...rect, x: 5, w: 205 });
  expect(resize(rect, "se", 940, 650, true, full)).toEqual({ ...rect, w: 790, h: 395 });
});

it("每个控制点只移动对应边，越过对边可翻转，外部拖动选取相邻边角", () => {
  const nodes = handlesOf(rect);
  expect(nodes).toEqual([[10,20],[110,20],[210,20],[210,70],[210,120],[110,120],[10,120],[10,70]]);
  nodes.forEach(([x,y],i) => {
    expect(edge(rect,x,y)).toBe(directions[i]);
    expect(resize(rect,directions[i],x,y,false,full)).toEqual(rect);
  });
  expect(resize(rect,"se",240,140,false,full)).toEqual({x:10,y:20,w:230,h:120});
  expect(resize(rect,"w",260,130,false,full)).toEqual({x:210,y:20,w:50,h:100});
  expect(resize(rect,"nw",250,180,true,full)).toEqual({x:210,y:120,w:40,h:20});
  expect(outsideEdge(rect,2,110)).toBe("w");
  expect(outsideEdge(rect,220,140)).toBe("se");
});

it("移动粘贴图和曲线不改变历史，箭头中点与曲线经过的点一致", () => {
  const image: Shape = { type:"image",box:rect,bitmap:{} as ImageBitmap };
  expect(handles(image)).toEqual(handlesOf(rect));
  expect(translateShape(image,5,-5)).toMatchObject({box:{x:15,y:15}});
  expect(image.box.x).toBe(10);
  const arrow: Shape = {type:"arrow",x1:10,y1:10,x2:90,y2:10,bend:[50,40],color:"red"};
  expect(control(arrow)).toEqual([50,70]);
  expect(handles(translateShape(arrow,1,3))).toEqual([[11,13],[51,43],[91,13]]);
  expect(arrow.bend).toEqual([50,40]);
  expect(constrain(10,10,-9,5,true)).toEqual([1,19]);
  expect(constrain(10,10,20,1,false)).toEqual([30,10]);
});

it("分数缩放时原图与录屏均按两端取整，不额外带入左上角像素", () => {
  const input = { rect:{x:1,y:1,w:1279,h:719}, native:true, shot:{desktop:true,
    full:{x:0,y:0,w:1280,h:720}, bitmap:{width:1920,height:1080}} } as Capture;
  const {crop,width,height}=dimensions(input);
  expect([crop.x*1.5,crop.y*1.5,width,height]).toEqual([2,2,1918,1078]);
});

it("分轴计算原图比例，阴影计入尺寸，实色层压住马赛克", () => {
  const input = { rect, shot: { full, bitmap: { width: 1200, height: 906 } } } as Capture;
  expect(dimensions(input)).toMatchObject({ width: 200, height: 100 });
  expect(dimensions({ ...input, native: true, shadow: true })).toMatchObject({ width: 336, height: 187 });
  const shapes = [{ type: "solid" }, { type: "mosaic" }] as Shape[];
  expect(ordered(shapes)).toEqual([shapes[1], shapes[0]]);
});

it("混合缩放只按选区所在屏幕缩小，跨倍率、原图和长截图保持物理像素", () => {
  const monitors = [{ ...full,scaleFactor:1 }, { ...full,x:full.w,scaleFactor:1.25 }];
  const shot = { full:{...full,w:full.w*2}, bitmap:{width:full.w*2,height:full.h}, monitors };
  const input = { rect:{...rect,x:full.w+10}, shot, native:false } as Capture;
  expect(dimensions(input)).toMatchObject({width:160,height:80});
  expect(dimensions({ ...input,rect })).toMatchObject({width:200,height:100});
  expect(dimensions({ ...input,rect:{...rect,x:full.w-50} })).toMatchObject({width:200,height:100});
  expect(dimensions({ ...input,native:true })).toMatchObject({width:200,height:100});
  expect(dimensions({ ...input,shot:{...input.shot,long:true} })).toMatchObject({width:200,height:100});
});

it("邮箱被拆成多个词时保留标签，只返回位置和遮挡建议", () => {
  const words = ["账号：", "demo", "@", "example.test"].map((text,x) => ({ text,x,y:0,w:1,h:1 }));
  const units = classify(words);
  expect(units.map(u => u.sensitive)).toEqual([false,true,true,true]);
  expect(units[1]).not.toHaveProperty("text");
});

it("横纵向回滚只移动视口，两端裁剪保留当前屏幕，继续向前可重新扩展", () => {
  expect(scrollRange(100,100,0,-30)).toEqual({start:-30,end:100,length:130,position:0});
  expect(scrollRange(100,160,60,-25)).toMatchObject({length:160,position:35});
  expect(scrollRange(100,160,60,-25,"end")).toMatchObject({length:135,position:35});
  expect(scrollRange(100,130,30,-45,"end")).toEqual({start:-15,end:85,length:100,position:0});
  expect(scrollRange(100,130,0,45,"start")).toEqual({start:45,end:145,length:100,position:0});
  expect(scrollRange(100,160,35,0,"start")).toMatchObject({length:125,position:0});
  expect(scrollRange(100,125,0,38)).toMatchObject({length:138,position:38});
});

it("滚动只追加新增高度，重复帧和纯色区域不增长", () => {
  const rows = Uint32Array.from({ length: 160 }, (_,i) => i * 37);
  const before = rows.slice(0,100);
  expect(scrollOffset(before, rows.slice(60))).toBe(60);
  expect(scrollOffset(before,before)).toBe(0);
  expect(scrollOffset(new Uint32Array(100),new Uint32Array(100))).toBe(0);
  const repeating = rows.map((_,i) => i%8);
  expect(scrollOffset(repeating,repeating)).toBe(0);
  // 等高重复条纹错开三行后，同时能匹配多个滚动距离，不能猜测位移。
  expect(scrollOffset(repeating,repeating.map(i=>(i+3)%8))).toBe(0);
  expect(scrollOffset(before,rows.slice(30,120))).toBe(0);
  expect(scrollOffset(rows.slice(60),before)).toBe(0);
});

it("动图改变大片像素时用正文定位，原地播放、正反滚动和无法定位的画面分别处理", () => {
  /** 模拟固定栏、带有重复像素行的正文和滚动中播放的动图。 */
  const page = (offset:number,frame:number) => Uint32Array.from({length:400},(_,i) => {
    const y=i+offset;
    if (i<36 || i>=364) return i;
    return y>=145 && y<290 ? frame*1000+y : 500+Math.floor(y/3);
  });
  const start = page(0,1), moved = page(41,2);
  expect(scrollOffset(start,moved)).toBe(0);
  expect(scrollDelta(start,moved)).toBe(41);
  expect(scrollDelta(moved,start)).toBe(-41);
  expect(scrollDelta(start,page(0,2))).toBe(0);
  expect(scrollDelta(start,page(500,2))).toBeUndefined();
  const stripes = start.map((_,i)=>i%8);
  expect(scrollDelta(stripes,stripes.map(i=>(i+3)%8))).toBeUndefined();
});

it("固定页头页脚不影响正文位移，跳过过远或内容不相关的帧", () => {
  /** 两端各固定十行，中间文档按给定偏移滚动。 */
  const page = (offset:number) => Uint32Array.from({length:100},(_,i) => i<10 || i>=90 ? i : 100+i+offset);
  expect(scrollOffset(page(0),page(37))).toBe(37);
  expect(scrollOffset(page(0),page(95))).toBe(0);
  expect(scrollOffset(page(0),page(300))).toBe(0);
});

it("桌面取帧保留字节为零时，快速解码路径也输出不透明像素", async () => {
  const pixels = new Uint8Array([9,8,7,0,6,5,4,10]);
  vi.stubGlobal("VideoFrame",class {
    constructor(readonly bytes: Uint8ClampedArray) {}
    copyTo() {}
    close() {}
  });
  vi.stubGlobal("createImageBitmap",vi.fn().mockResolvedValue({}));
  try {
    await decodePixels(pixels,2,1);
    expect(createImageBitmap).toHaveBeenCalledWith(expect.objectContaining({ bytes:new Uint8ClampedArray([9,8,7,255,6,5,4,255]) }));
  } finally { vi.unstubAllGlobals(); }
});

it("前景窗口截断遮挡链，当前屏与桌面仍可选，共边只命中右侧窗口", () => {
  const win={...rect,window:true};
  const screen={...full,w:400};
  const behind={...screen,h:300,window:true};
  const child={x:30,y:30,w:60,h:30};
  const regions=[child,win,behind];
  expect(hoverStack(regions,full,40,40,screen)).toEqual([child,win,screen,full]);
  expect(hoverStack(regions,full,40,40,screen,true)).toEqual([win,screen,full]);
  expect(hoverStack(regions,full,210,40,screen)).toEqual([behind,screen,full]);
  expect(hoverStack([child,{...full,window:true},win],full,40,40)).toEqual([child,{...full,window:true}]);
});

it("滚轮逐层选择控件，选区按物理像素收放，锁定比例不越界", () => {
  const child={x:30,y:30,w:60,h:30};
  expect(hoverStack([child,child,{...child,x:36},rect],full,40,40)).toEqual([child,rect,full]);
  const grown = wheelRect(rect,full,1,2,2,false);
  expect(grown).toEqual({ x:9.5,y:19.5,w:201,h:101 });
  expect(wheelRect(grown,full,-1,2,2,false)).toEqual(rect);
  expect(wheelRect(full,full,1,1,1,true)).toEqual(full);
  expect(wheelRect(rect,full,1,1,1,true)).toEqual({ x:9,y:19.5,w:202,h:101 });
});

it("序号箭头可单独命中，搬动时保留箭头和原记录", () => {
  const s: Shape = { type:"num",x:20,y:30,n:2,color:"red",tip:[120,30] };
  expect(hits(s,60,30)).toBe(true);
  expect(hits(s,60,50)).toBe(false);
  expect(handles(translateShape(s,5,4))).toEqual([[125,34]]);
  expect(handles(s)).toEqual([[120,30]]);
  expect(handles({...s,tip:undefined})).toEqual([]);
});

it("说明跨过圆心后连接线改接另一端，整体移动不改变相对位置", () => {
  const s:Shape={type:"num",n:1,x:100,y:80,color:"red",caption:"说明",offset:[-70,-30],tip:[160,100]};
  const [start,corner,end]=captionLine(s,{x:30,y:40,w:40,h:20});
  expect(Math.hypot(start[0]-100,start[1]-80)).toBeCloseTo(17);
  expect([corner,end]).toEqual([[70,60],[30,60]]);
  expect(captionLine(s,{x:130,y:90,w:40,h:20}).slice(1)).toEqual([[130,110],[170,110]]);
  expect(translateShape(s,10,-5)).toMatchObject({x:110,y:75,offset:[-70,-30],tip:[170,95]});
});

it("文字旋转后箭头从旋转边框起笔，框内端点不穿字", () => {
  const box={x:0,y:0,w:80,h:20};
  const s:Shape={type:"text",x:4,y:3,text:"说明",color:"red",angle:Math.PI/2,tip:[40,100]};
  const arrow=textLeader(s,box)!;
  expect(arrow.y1).toBeCloseTo(54);
  expect(turnPoint(box,40,100,-Math.PI/2)[0]).toBeCloseTo(130);
  expect(textLeader({...s,tip:[40,30]},box)).toBeUndefined();
  expect(translateShape(s,5,-2)).toMatchObject({x:9,y:1,tip:[45,98]});
});

it("隐藏贴图标注时保留实色、马赛克、填充和粘贴图", () => {
  const layers = [{type:"rect"},{type:"num"},{type:"pen"},{type:"solid"},{type:"mosaic"},
    {type:"rect",style:{fill:true}},{type:"image"}] as Shape[];
  expect(protectedLayers(layers)).toEqual(layers.slice(3));
});

it("公式按识别框位置恢复上下标，普通数字保持原位", () => {
  const x={x:0,y:10,w:10,h:20,text:"x"};
  expect(formulaText([[x,{...x,x:11,y:5,h:10,text:"2"},{...x,text:" = 12"}],
    [x,{...x,x:11,y:24,h:10,text:"i"}]])).toBe("x^{2}=12\nx_{i}");
});

it("表格按行合并并用制表符分隔不同单元格", () => {
  const a={x:10,y:10,w:20,h:10,text:"项目"};
  expect(tableText([[{...a,x:120,text:"数量"}],[a],[{...a,y:50,text:"示例"}]])).toBe("项目\t数量\n示例");
});

it("序号进位，阴影强度决定四边留白", () => {
  expect(sequence(27,"ABC")).toBe("AA");
  const input = { rect, shot: { full, bitmap: { width: 800, height: 600 } }, shadow: true, strength: 8 } as Capture;
  expect(dimensions(input)).toMatchObject({ width: 216, height: 116 });
});
