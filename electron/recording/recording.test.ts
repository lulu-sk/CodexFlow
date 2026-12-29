import { describe, expect, it } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  copyFileSync,
  existsSync,
  truncateSync,
  openSync,
  writeSync,
  closeSync,
  statSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { finalize, headerOnly, idr, studio709 } from "./indexer";
import { packetLimit, recordingFrameLimit, recordingIssue, checkVideo, encodingModes, probeAccepted, probeDelay, screenModes, selectEncoding } from "./encoding";
import { fragmentView, mediaResponse } from "./mediaResponse";
import { recordingScreens, region, validConfig, validMarks } from "./region";
import { panelPreferences } from "./preferences";

const monitor = { x: -1920, y: -1080, w: 1920, h: 1080 };
const helper = resolve("dist/electron/recorder.exe");
describe("录屏选区和来源", () => {
  it("新档只接受实际发送且全部成功的关键帧请求", () => {
    for (const log of ["", "force 0 0 00000000", "force 2 1 80004001"]) {
      expect(probeAccepted(log, false)).toBe(false);
      expect(probeAccepted(log, true)).toBe(true);
    }
    expect(probeAccepted("force 1 0 00000000\r\nstats 60", false)).toBe(true);
    expect(probeAccepted("warning audio\nforce 1 0 00000000", false)).toBe(false);
  });
  it("每轨保留排空余量并覆盖 48 小时，低帧率还要限制音频包数", () => {
    for (const fps of [15, 30, 60, 120]) {
      const frames = recordingFrameLimit(fps, true);
      expect(frames).toBeGreaterThan(48 * 3600 * fps);
      expect(frames + fps * 2).toBeLessThanOrEqual(packetLimit);
      expect(Math.ceil(frames / fps * 48000 / 1024) + 2).toBeLessThan(packetLimit);
    }
    expect(recordingFrameLimit(15, false)).toBeGreaterThan(recordingFrameLimit(15, true));
  });
  it("原生错误都有两种语言的文案，未知键只能回退", () => {
    const keys = new Set(["timeline", "recordLimit", "input", "invalid", "source", "stems", "space"]);
    for (const file of ["main.cpp", "native.h", "channel.h", "audio.h", "files.h", "input.h", "media.h", "color.h"]) {
      const source = readFileSync(resolve("scripts/recorder", file), "utf8");
      for (const match of source.matchAll(/(?:throw |, |puts\("warning )"?([a-zA-Z]+)"\)?;/g)) keys.add(match[1]);
    }
    for (const lang of ["zh", "en"]) {
      const rec = JSON.parse(readFileSync(resolve("web/src/locales", lang, "capture.json"), "utf8")).rec;
      for (const key of keys) expect(rec[recordingIssue(key) === "stems" ? "stemsError" : recordingIssue(key)], key).toBeTruthy();
    }
    expect(recordingIssue("timeline")).toBe("timeline");
    expect(recordingIssue("unexpected")).toBe("failed");
  });
  it("仅允许撤销无媒体的启动文件", () => {
    const header = Buffer.from("0000000866747970000000086d6f6f76", "hex");
    expect(headerOnly(Buffer.alloc(0))).toBe(true);
    expect(headerOnly(header)).toBe(true);
    expect(headerOnly(header.subarray(0, 12))).toBe(false);
    expect(headerOnly(Buffer.concat([header, Buffer.from("000000086d6f6f66", "hex")]))).toBe(false);
  });
  it("按区间读取媒体并拒绝越界请求", async () => {
    const dir = mkdtempSync(join(tmpdir(), "recording-"));
    const file = join(dir, "sample.mp4");
    try {
      writeFileSync(file, "0123456789");
      const request = new Request("https://example.invalid/video", { headers: { range: "bytes=3-5" } });
      const response = await mediaResponse(request, file);
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe("bytes 3-5/10");
      expect(await response.text()).toBe("345");
      request.headers.set("range", "bytes=10-");
      expect((await mediaResponse(request, file)).status).toBe(416);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("多屏按试写结果回退，不改变原来可用的编码、单屏、其他显卡和 HDR", async () => {
    const adapter = "white 0.000\nadapter 10de 1b80";
    for (const fps of [15,30,60,120]) {
      const original = encodingModes(fps);
      const modes = screenModes(original,3,adapter);
      expect(modes.slice(0,-1)).toEqual(original);
      expect(screenModes(original,1,adapter)).toBe(original);
      expect(screenModes(original,2,"adapter 8086 10de")).toBe(original);
      const hdr = encodingModes(fps,undefined,2,true);
      expect(screenModes(hdr,2,adapter)).toBe(hdr);
      expect(await selectEncoding(modes,async () => {})).toBe(original[0]);
      const fallback = await selectEncoding(modes,async mode => { if (!mode.hevc) throw Error("hardware"); });
      expect(fallback).toMatchObject({hevc:true,nv:true,color:0,bt709:true,legacy:false});
      await expect(selectEncoding(modes,async () => { throw Error("hardware"); })).rejects.toThrow("hardware");
    }
  });
  it("三屏任意划区按物理偏移合成，竖排和横排共用逻辑，奇数尾边不扩大取像", () => {
    const displays = [{x:-1920,y:0,w:1920,h:1080},{x:0,y:-300,w:2560,h:1440},{x:2560,y:80,w:1920,h:1080}];
    const crop = {x:-1463,y:-21,w:5225,h:903};
    const expected = [
      {x:0,y:-21,w:2560,h:903,left:1463,top:0},
      {x:-1463,y:0,w:1463,h:882,left:0,top:21},
      {x:2560,y:80,w:1202,h:802,left:4023,top:101},
    ];
    /** 交换坐标轴覆盖上下堆叠的三屏。 */
    const rotate = ({x,y,w,h}: typeof crop) => ({x:y,y:x,w:h,h:w});
    expect(region(crop,displays).parts).toEqual(expected);
    expect(region(rotate(crop),displays.map(rotate)).parts).toEqual(expected.map(p => ({...rotate(p),left:p.top,top:p.left})));
    expect(region({x:-100,y:-200,w:4200,h:100},displays)).toMatchObject({screens:displays,parts:[{w:2560,left:100}]});
  });
  it("兼容档不改策略，质量档失败后重试，磁盘和 HDR 错误直接上报", async () => {
    expect(encodingModes(15, "28")).toMatchObject([{ legacy: true, bt709: false, minQP: 0 }]);
    for (const old of ["45", "40", "32", "99"]) expect(encodingModes(60, old)).toEqual(encodingModes(60));
    for (const request of ["28", "30", "nv28", "nv30", "nv16", "icq23", "icq28"]) {
      const modes = encodingModes(60, request);
      expect(modes[0].quality).toBe(0);
      expect(modes[0].look).toBe(request === "nv16" ? 16 : 0);
      expect(modes.slice(1)).toEqual(encodingModes(60, "709"));
      await expect(selectEncoding(modes, async mode => {
        throw Error(mode === modes[0] ? "slow" : "hardware");
      })).resolves.toBe(modes[0]);
      const tried: boolean[] = [];
      expect(await selectEncoding(modes, async (mode) => {
        tried.push(mode.bt709);
        if (!mode.legacy) throw Error("hardware");
      })).toEqual(modes[3]);
      expect(tried).toEqual([true, true, false, false]);
      for (const reason of ["hdr", "space"]) {
        await expect(selectEncoding(modes, async () => { throw Error(reason); })).rejects.toThrow(reason);
      }
    }
  });
  it("保留负坐标和奇数边，拒绝越界、过小和非整数", () => {
    const box = { x: -101, y: -101, w: 101, h: 101 };
    expect(region(box, [monitor]).box).toEqual(box);
    expect(() => region({ ...box, w: 63 }, [monitor])).toThrow("bounds");
    for (const x of [-100, -100.5, NaN]) expect(() => region({ ...box, x }, [monitor])).toThrow();
  });
  it("错位跨屏保留空隙，拒绝只含空白的选区", () => {
    const screens = [monitor, { x: 0, y: -100, w: 1280, h: 720 }];
    const box = { x: -80, y: -150, w: 201, h: 200 };
    expect(region(box, screens)).toEqual({ box, screens, parts: [
      { x: 0, y: -100, w: 121, h: 150, left: 80, top: 50 },
      { x: -80, y: -150, w: 80, h: 150, left: 0, top: 0 },
    ] });
    expect(() => region({ x: 5, y: -400, w: 100, h: 100 }, screens)).toThrow("bounds");
  });
  it("远程双屏按截图接缝分块，只接受真实屏幕的平移", () => {
    const other = { x: -1920, y: 0, w: 1280, h: 720 };
    const joined = [{ ...monitor, source: monitor }, { ...other, x: 0, y: -1000, source: other }];
    const screens = recordingScreens([monitor, other], joined);
    expect(region({ x: -100, y: -980, w: 175, h: 101 }, screens).parts).toEqual([
      { x: -100, y: -980, w: 100, h: 101, left: 0, top: 0 },
      { x: -1920, y: 20, w: 75, h: 101, left: 100, top: 0 },
    ]);
    for (const patch of [{ x: 1 }, { source: monitor }, { source: { ...other, x: 12 } }])
      expect(() => recordingScreens([monitor, other], [joined[0], { ...joined[1], ...patch }])).toThrow("bounds");
  });
  it("不能替换进程身份、扩大来源或越界绘制", () => {
    const config = {
      box: monitor,
      fps: 60,
      clicks: false,
      keys: false,
      editable: true,
      cursor: true,
      stems: true,
      marks: [],
      pid: 1,
      birth: "2",
      gains: [-1, 100, -1],
      device: "",
      mic: "",
    };
    const devices = [{ pid: 1, name: "demo", birth: "2" }];
    expect(validConfig(config, devices)).toBe(true);
    expect(validConfig({ ...config, showControls: true }, devices)).toBe(true);
    expect(validConfig({ ...config, showControls: 1 } as any, devices)).toBe(false);
    // 全部按键可能含密码，不能直接画进视频，也不会存为下次的默认值。
    expect(validConfig({ ...config, editable: true, allKeys: true }, devices)).toBe(true);
    expect(validConfig({ ...config, editable: false, allKeys: true }, devices)).toBe(false);
    expect(validConfig({ ...config, allKeys: 1 } as any, devices)).toBe(false);
    expect(panelPreferences({ allKeys: true })).toEqual({});
    expect(validConfig({ ...config, fps: 120, output: "hdr" }, devices)).toBe(true);
    for (const change of [{ pid: 0 }, { birth: "3" }, { gains: [100, 201, 0] }, { fps: 240 }, { output: "fake" as never }, { mic: "unknown" }])
      expect(validConfig({ ...config, ...change }, devices)).toBe(false);
    expect(validMarks([{ kind: "mask", x: -1, y: 0, u: 5, v: 5 }], monitor)).toBe(false);
    for (const n of [4095, 4096, 4097])
      expect(validMarks(Array(n).fill({ kind: "mask", x: 1, y: 1, u: 5, v: 5 }), monitor)).toBe(n <= 4096);
  });
  it("颜色标记与序列头必须同时匹配，截断或全范围均拒绝", () => {
    const box = Buffer.from("00000033617663430164002affe1001c6764002aac2b403c0113f2e02d4040405000003e80001d4c00f1c2aa01000468ee3cb000000013636f6c726e636c7800010001000100", "hex");
    expect(studio709(box)).toBe(true);
    expect(studio709(box.subarray(0, 22))).toBe(false);
    box[29] |= 0x80;
    expect(studio709(box)).toBe(false);
  });
  it("重复准备合并试录，只缓存成功档位并限制跨窗口缓存大小", async () => {
    const modes = encodingModes(60);
    const cache = { modes:new Map(), pending:new Map(), key:"small" };
    let probes = 0;
    /** 每次调用代表一次实际试写。 */
    async function probe() { probes++; }
    await Promise.all([selectEncoding(modes,probe,cache),selectEncoding(modes,probe,cache)]);
    await selectEncoding(modes,probe,cache);
    expect(probes).toBe(1);
    expect(cache.pending.size).toBe(0);
    cache.key = "large";
    let attempts = 0;
    await expect(selectEncoding(modes,async () => {
      attempts++;
      throw Object.assign(Error("cancel"),{name:"AbortError"});
    },cache)).rejects.toThrow("cancel");
    expect(attempts).toBe(1);
    expect(cache.pending.size).toBe(0);
    await expect(selectEncoding(modes,async () => { throw Error("space"); },cache)).rejects.toThrow("space");
    expect(cache.pending.size).toBe(0);
    await selectEncoding(modes,probe,cache);
    expect(probes).toBe(2);
    for (let i=0;i<16;i++) await selectEncoding(modes,probe,{...cache,key:String(i)});
    expect(cache.modes.size).toBe(16);
    expect(cache.modes.has("small")).toBe(false);
  });
  it("显卡报告超出 AVC 尺寸时先试 HEVC，失败仍尝试兼容档", async () => {
    const modes = screenModes(encodingModes(60),2,"adapter 10de 1b80");
    const tried: boolean[] = [];
    const result = await selectEncoding(modes,async (mode,checkAvc) => {
      tried.push(mode.hevc);
      if (checkAvc) throw Error("avcLimit");
      if (mode.hevc) throw Error("hardware");
    });
    expect(tried).toEqual([false,true,false]);
    expect(result).toBe(modes[0]);
    tried.length = 0;
    const cache = { modes:new Map(), key:"wide" };
    await selectEncoding(modes,async (mode,checkAvc) => {
      tried.push(mode.hevc);
      if (checkAvc) throw Error("avcLimit");
      return 1500;
    },cache);
    expect(tried).toEqual([false,true]);
    expect(cache.modes.get(cache.key)).toBe(modes.at(-1));
  });
  it("全部偏慢选写出且最快的档，超时或降档不污染下次开录", async () => {
    for (const modes of [encodingModes(60), encodingModes(60, undefined, 2), encodingModes(120), encodingModes(60, undefined, 2, true)]) {
      const cache = { modes: new Map(), key: "screen" };
      const timeout = Object.assign(Error("timeout"), { killed: true });
      expect(await selectEncoding(modes, async () => { throw timeout; }, cache)).toBe(modes[0]);
      expect(await selectEncoding(modes, async m => 1800 - modes.indexOf(m) * 100, cache)).toBe(modes.at(-1));
      expect(await selectEncoding(modes, async m => m === modes[0] ? 1550 : 0, cache)).toBe(modes[1] ?? modes[0]);
      expect(cache.modes.size).toBe(0);
      expect(await selectEncoding(modes, async () => 0, cache)).toBe(modes[0]);
      expect(cache.modes.size).toBe(1);
      if (modes.length > 1) expect(await selectEncoding(modes, async m => {
        if (m === modes[0]) throw timeout;
        return 1400;
      })).toBe(modes[1]);
    }
  });
  it("保留高光只能使用十位硬编，禁止伪造或降级", async () => {
    expect(() => encodingModes(60, undefined, 0, true)).toThrow("hdr");
    expect(() => checkVideo({ count: 1, seconds: 1 / 30, maxKeyGap: 1 }, 60, 1)).toThrow("timeline");
    expect(() => checkVideo({ count: 60, seconds: 1, maxKeyGap: 60 }, 60, 120)).toThrow("timeline");
    expect(probeDelay("encodeMs 1000", 120)).toBe(0);
    expect(probeDelay("encodeMs 1200", 120)).toBe(1200);
    const modes = encodingModes(120, "icq23", 2, true);
    expect(modes).toMatchObject([{ color: 2, white: 2, nv: true, legacy: false }]);
    await expect(selectEncoding(modes, async () => { throw Error("hardware"); })).rejects.toThrow("hardware");
    await expect(selectEncoding(modes, async () => { throw Error("slow"); })).resolves.toBe(modes[0]);
    expect(encodingModes(60, undefined, 2).every(m => m.color === 1 && m.bt709)).toBe(true);
    for (const type of [1, 19, 20, 21])
      expect(idr(Uint8Array.of(0, 0, 0, 2, type << 1, 1), true)).toBe(type === 19 || type === 20);
    expect(() => idr(Uint8Array.of(0, 0, 0, 2, 38, 1, 0), true)).toThrow();
  });
  it("忽略非独立帧并拒绝伪造长度", () => {
    expect(idr(Uint8Array.of(0, 0, 0, 1, 1))).toBe(false);
    expect(idr(Uint8Array.of(0, 0, 0, 1, 9, 0, 0, 0, 1, 101))).toBe(true);
    expect(() => idr(Uint8Array.of(0, 0, 0, 2, 5))).toThrow();
  });
});

it.skipIf(process.platform !== "win32" || !existsSync(helper))("缩小索引上限后自动收尾并可从原分片再次恢复", () => {
  const cwd = mkdtempSync(join(tmpdir(), "recording-"));
  try {
    const maxFrames = recordingFrameLimit(60, true, 240);
    const log = execFileSync(helper, ["test"], { cwd, windowsHide: true, timeout: 15000,
      input: JSON.stringify({ x: 0, y: 0, w: 640, h: 360, fps: 60, gains: [100, -1, -1], maxFrames }) + "\n" });
    expect(log.toString()).toContain("warning recordLimit");
    const path = join(cwd, "part.mp4");
    for (let i = 0; i < 2; i++) expect(finalize(path).tracks.find(t => t.video)?.count).toBe(maxFrames);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 20000);

it.skipIf(process.platform !== "win32" || !existsSync(helper))(
  "合成编码、分轨、残片、重复收尾和超过 4 GB 的索引",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), "recording-"));
    const { Input, MP4, FilePathSource, BufferSource, EncodedPacketSink } = await import("mediabunny");
    try {
      const options = { cwd, windowsHide: true, timeout: 20000 };
      execFileSync(helper, ["test"], {
        ...options,
        input: JSON.stringify({ x: 0, y: 0, w: 640, h: 360, fps: 60, gains: [100, 100, 100], stems: true }) + "\n",
      });
      const part = join(cwd, "part.mp4"),
        raw = readFileSync(part),
        broken = join(cwd, "broken.mp4");
      const shifted = Buffer.from(raw), time = shifted.indexOf("trun") + 16;
      shifted.writeUInt32BE(shifted.readUInt32BE(time) + 1, time);
      shifted.writeUInt32BE(shifted.readUInt32BE(time + 16) - 1, time + 16);
      writeFileSync(broken, shifted);
      expect(() => finalize(broken)).toThrow("timeline");
      const duplicate = Buffer.from(raw);
      let secondRun = raw.indexOf("trun");
      while (secondRun > 0 && !raw.readUInt32BE(secondRun + 12)) secondRun = raw.indexOf("trun", secondRun + 4);
      expect(secondRun).toBeGreaterThan(0);
      duplicate.writeUInt32BE(0, secondRun + 12);
      writeFileSync(broken, duplicate);
      expect(() => finalize(broken)).toThrow("fragment");
      for (const source of [part, join(cwd, "tracks.mp4")]) {
        const bytes = readFileSync(source);
        for (let i = bytes.indexOf("tfhd"); i >= 0; i = bytes.indexOf("tfhd", i + 4)) {
          if (bytes.readUInt32BE(i + 8) !== 2) continue;
          const run = bytes.indexOf("trun", i);
          for (let j = 0; j < bytes.readUInt32BE(run + 8); j++) {
            const p = run + 16 + j * 16;
            bytes.writeUInt32BE(bytes.readUInt32BE(p) >>> 1, p);
          }
        }
        writeFileSync(broken, bytes);
        expect(() => finalize(broken)).toThrow("timeline");
      }
      const stems = join(cwd, "tracks.mp4");
      const stemTracks = finalize(stems).tracks;
      expect(stemTracks.map(t => t.id)).toEqual([2, 3, 4]);
      // 编辑器按分片跳转时，三路独立录音都必须能连续读到最后一个包。
      const response = await mediaResponse(new Request("https://example.invalid/tracks"), stems, await fragmentView(stems));
      const audio = new Input({ formats: [MP4], source: new BufferSource(await response.arrayBuffer()) });
      try {
        const tracks = await audio.getAudioTracks();
        expect(tracks).toHaveLength(3);
        for (const [i, track] of tracks.entries()) {
          const sink = new EncodedPacketSink(track);
          for (const from of [0, 1.25]) {
            const first = await sink.getPacket(from);
            expect(first).toBeTruthy();
            let index = Math.floor(from * 48000 / 1024);
            for await (const packet of sink.packets(first!))
              expect(packet.timestamp).toBeCloseTo(index++ * 1024 / 48000, 6);
            expect(index).toBe(stemTracks[i].count);
          }
        }
      } finally { audio.dispose(); }
      execFileSync(helper, ["verify-stems", join(cwd, "tracks.mp4")], options);
      writeFileSync(broken, raw.subarray(0, Math.floor(raw.length * 0.8)));
      const recovered = finalize(broken);
      execFileSync(helper, ["remux"], options);
      execFileSync(helper, ["verify", join(cwd, "converted.mp4")], options);
      expect(readFileSync(part).equals(raw)).toBe(true);
      expect(recovered.seconds).toBeGreaterThan(0);
      expect(recovered.seconds).toBeLessThan(3);
      expect(finalize(broken)).toEqual(recovered);
      execFileSync(helper, ["verify", broken], options);
      const info = finalize(part);
      const view = await fragmentView(part);
      expect(view?.size).toBe(raw.length);
      for (const [start, end] of [[0, 110], [85, 94], [90, 110], [raw.length - 16, raw.length + 8]]) {
        const request = new Request("https://example.invalid/video", { headers: { range: "bytes=" + start + "-" + end } });
        const response = await mediaResponse(request, part, view);
        expect(Buffer.from(await response.arrayBuffer()).equals(raw.subarray(start, end + 1))).toBe(true);
      }
      expect(info.tracks.map((t) => t.count)).toEqual([180, 141]);
      execFileSync(helper, ["verify", part], options);
      // 分别模拟恢复记录、追加索引和切换文件头时中断。
      const finished = readFileSync(part);
      // 系统跳转表前移一刻度时，分片视图必须仍对齐原始包时间。
      const rounded = Buffer.from(finished), table = rounded.indexOf("tfra"), second = table + 40;
      expect(table).toBeGreaterThan(0);
      const step = BigInt(raw.readUInt32BE(raw.indexOf("trun") + 16));
      const stamp = rounded.readBigUInt64BE(second);
      const aligned = (stamp + 1n) / step * step;
      rounded.writeBigUInt64BE(aligned - 1n, second);
      const shiftedFile = join(cwd, "rounded.mp4");
      writeFileSync(shiftedFile, rounded);
      const request = new Request("https://example.invalid/video", { headers: { range: "bytes=" + second + "-" + (second + 7) } });
      const adjusted = await mediaResponse(request, shiftedFile, await fragmentView(shiftedFile));
      expect(Buffer.from(await adjusted.arrayBuffer()).readBigUInt64BE()).toBe(aligned);
      expect(readFileSync(shiftedFile).equals(rounded)).toBe(true);
      for (const stage of ["log", "index", "header"]) {
        const file = join(cwd, stage + ".mp4");
        const bytes = Buffer.from(raw);
        if (stage === "header") finished.copy(bytes, 83, 83, 91);
        writeFileSync(
          file,
          stage === "log" ? bytes : Buffer.concat([bytes, finished.subarray(raw.length, raw.length + 12)]),
        );
        if (stage === "log") writeFileSync(file + ".undo.tmp", Buffer.alloc(8));
        else copyFileSync(part + ".undo", file + ".undo");
        expect(finalize(file)).toEqual(info);
        expect(readFileSync(file).equals(finished)).toBe(true);
      }
      const invalid = join(cwd, "invalid.mp4");
      writeFileSync(invalid, raw.subarray(0, 100));
      expect(() => finalize(invalid)).toThrow();
      // 稀疏文件只分配实际写入的块，把最后一个分片移到 4 GB 之后。
      const large = join(cwd, "large.mp4");
      copyFileSync(part, large);
      truncateSync(large, 0);
      execFileSync("fsutil.exe", ["sparse", "setflag", large], options);
      const at = raw.lastIndexOf("moof") - 4,
        tail = Buffer.from(raw.subarray(at)),
        gap = 0xfffffff0;
      for (let i = tail.indexOf("tfhd"); i !== -1 && i < tail.indexOf("mdat"); i = tail.indexOf("tfhd", i + 4))
        tail.writeBigUInt64BE(tail.readBigUInt64BE(i + 12) + BigInt(gap), i + 12);
      const fd = openSync(large, "r+");
      try {
        writeSync(fd, raw, 0, at, 0);
        writeSync(fd, Buffer.from("fffffff066726565", "hex"), 0, 8, at);
        writeSync(fd, tail, 0, tail.length, at + gap);
      } finally {
        closeSync(fd);
      }
      expect(statSync(large).size).toBeGreaterThan(2 ** 32);
      expect(finalize(large)).toEqual(info);
      expect((await fragmentView(large))?.size).toBe(raw.length + gap);
      // 用稀疏尾部模拟几百兆索引，编辑器不应读取这张表。
      truncateSync(part, raw.length + 350 * 1024 * 1024);
      expect((await fragmentView(part))?.size).toBe(raw.length);
      const movie = new Input({ formats: [MP4], source: new FilePathSource(large) });
      try {
        const track = (await movie.getPrimaryVideoTrack())!;
        expect((await new EncodedPacketSink(track).getPacket(Infinity))!.timestamp).toBeCloseTo(179 / 60, 3);
      } finally {
        movie.dispose();
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  },
  45000,
);
