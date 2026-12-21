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
import { finalize, idr, studio709 } from "./indexer";
import { encodingModes, probeAccepted, selectEncoding } from "./encoding";
import { mediaResponse } from "./mediaResponse";
import { recordingScreens, region, validConfig, validMarks } from "./region";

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
  it("兼容档不改策略，质量档失败后重试，磁盘和 HDR 错误直接上报", async () => {
    expect(encodingModes(15, "28")).toMatchObject([{ legacy: true, bt709: false, minQP: 0 }]);
    for (const old of ["45", "40", "32", "99"]) expect(encodingModes(60, old)).toEqual(encodingModes(60));
    for (const request of ["28", "30", "nv28", "nv30", "nv16", "icq23", "icq28"]) {
      const modes = encodingModes(60, request);
      expect(modes[0].quality).toBe(0);
      expect(modes[0].look).toBe(request === "nv16" ? 16 : 0);
      expect(modes.slice(1)).toEqual(encodingModes(60, "709"));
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
    for (const change of [{ pid: 0 }, { birth: "3" }, { gains: [100, 201, 0] }, { fps: 120 }, { mic: "unknown" }])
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
  it("忽略非独立帧并拒绝伪造长度", () => {
    expect(idr(Uint8Array.of(0, 0, 0, 1, 1))).toBe(false);
    expect(idr(Uint8Array.of(0, 0, 0, 1, 9, 0, 0, 0, 1, 101))).toBe(true);
    expect(() => idr(Uint8Array.of(0, 0, 0, 2, 5))).toThrow();
  });
});

it.skipIf(process.platform !== "win32" || !existsSync(helper))(
  "合成编码、分轨、残片、重复收尾和超过 4 GB 的索引",
  async () => {
    const cwd = mkdtempSync(join(tmpdir(), "recording-"));
    const { Input, MP4, FilePathSource, EncodedPacketSink } = await import("mediabunny");
    try {
      const options = { cwd, windowsHide: true, timeout: 20000 };
      execFileSync(helper, ["test"], {
        ...options,
        input: JSON.stringify({ x: 0, y: 0, w: 640, h: 360, fps: 60, gains: [100, 100, 100], stems: true }) + "\n",
      });
      const part = join(cwd, "part.mp4"),
        raw = readFileSync(part),
        broken = join(cwd, "broken.mp4");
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
      expect(finalize(join(cwd, "tracks.mp4")).tracks.map((t) => t.id)).toEqual([2, 3, 4]);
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
      expect(info.tracks.map((t) => t.count)).toEqual([180, 141]);
      execFileSync(helper, ["verify", part], options);
      // 分别模拟恢复记录、追加索引和切换文件头时中断。
      const finished = readFileSync(part);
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
