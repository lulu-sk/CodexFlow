import {
  closeSync,
  existsSync,
  fdatasyncSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
  writeSync,
  renameSync,
} from "node:fs";
import { parentPort, workerData } from "node:worker_threads";

/** 仅接受 Windows 分片写入器已验证的无重排布局。 */
function check(value: unknown): asserts value {
  if (!value) throw Error("fragment");
}
/** 限制每次读取大小，媒体数据按偏移跳过。 */
function read(fd: number, at: number, size: number) {
  check(size > 0 && size <= 16 * 1024 * 1024 && Number.isSafeInteger(at));
  const b = Buffer.alloc(size);
  check(readSync(fd, b, 0, size, at) === size);
  return b;
}
/** 完整写入后才能更新文件头。 */
function write(fd: number, at: number, b: Buffer) {
  for (let i = 0; i < b.length; ) {
    const n = writeSync(fd, b, i, b.length - i, at + i);
    check(n);
    i += n;
  }
  fdatasyncSync(fd);
}
/** 遍历单层元数据，禁止越过父块。 */
function children(b: Buffer, kind: string) {
  const result: Buffer[] = [];
  for (let i = 8; i < b.length; ) {
    const n = b.readUInt32BE(i);
    check(n >= 8 && i + n <= b.length);
    if (b.toString("ascii", i + 4, i + 8) === kind) result.push(b.subarray(i, i + n));
    i += n;
  }
  return result;
}
/** 必须有唯一的指定子块。 */
function one(b: Buffer, kind: string) {
  const list = children(b, kind);
  check(list.length === 1);
  return list[0];
}
/** 创建普通索引块。 */
function box(kind: string, ...parts: Buffer[]) {
  const b = Buffer.concat([Buffer.alloc(8), ...parts]);
  b.writeUInt32BE(b.length);
  b.write(kind, 4);
  return b;
}
/** 编码大端表项。 */
function words(...values: number[]) {
  const b = Buffer.alloc(4 * values.length);
  values.forEach((x, i) => b.writeUInt32BE(x, 4 * i));
  return b;
}
/** 将旧版时长字段扩为 64 位，保留创建时间和轨道属性。 */
function duration(b: Buffer, ticks: number) {
  const track = b.toString("ascii", 4, 8) === "tkhd";
  if (!b[8]) {
    const at = track ? 28 : 24;
    b = Buffer.concat([
      b.subarray(0, 12),
      words(0),
      b.subarray(12, 16),
      words(0),
      b.subarray(16, at),
      words(0),
      b.subarray(at),
    ]);
    b.writeUInt32BE(b.length);
    b[8] = 1;
  }
  check(b[8] === 1);
  b.writeBigUInt64BE(BigInt(ticks), track ? 36 : 32);
  return b;
}
/** 逐个检查长度前缀，不能将普通帧当成安全起点。 */
export function idr(packet: Uint8Array) {
  const d = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  for (let p = 0; p < packet.length; ) {
    const n = d.getUint32(p);
    check(n && p + 4 + n <= packet.length);
    const type = packet[p + 4] & 31;
    if (type === 1 || type === 5) return type === 5;
    p += 4 + n;
  }
  return false;
}
/** 仅认可本助手的高规格逐行序列头。未知布局只淘汰试验档，不阻止恢复旧片。 */
export function studio709(stsd: Buffer) {
  try {
    const at = stsd.indexOf("avcC");
    if (at < 4 || !stsd.includes(Buffer.from("636f6c726e636c7800010001000100", "hex"))) return false;
    const end = at + 12 + stsd.readUInt16BE(at + 10);
    if (end > stsd.length || end > at - 4 + stsd.readUInt32BE(at - 4) || (stsd[at + 12] & 31) !== 7) return false;
    const raw = stsd.subarray(at + 13, end);
    const data = raw.filter((b, i) => !(b === 3 && i >= 2 && !raw[i - 1] && !raw[i - 2]));
    let offset = 0;
    /** 按最高位优先读取，拒绝截断。 */
    function bits(n: number) {
      check(offset + n <= data.length * 8);
      let value = 0;
      while (n--) {
        value = 2 * value + ((data[offset >> 3] >> (7 - offset % 8)) & 1);
        offset++;
      }
      return value;
    }
    /** 读取无符号指数哥伦布码。 */
    function code() {
      let n = 0;
      while (!bits(1)) check(++n < 31);
      return 2 ** n - 1 + bits(n);
    }
    if (bits(8) !== 100) return false;
    bits(16);
    code();
    if (code() !== 1 || code() || code() || bits(2)) return false;
    code();
    const order = code();
    if (order === 0) code();
    else if (order !== 2) return false;
    code();
    bits(1);
    code();
    code();
    if (!bits(1)) return false;
    bits(1);
    if (bits(1)) for (let i = 0; i < 4; i++) code();
    if (!bits(1)) return false;
    if (bits(1) && bits(8) === 255) bits(32);
    if (bits(1)) bits(1);
    if (!bits(1)) return false;
    bits(3);
    return !bits(1) && !!bits(1) && bits(24) === 0x010101;
  } catch {
    return false;
  }
}
/** 每个分片仅保留紧凑的长度、偏移和连续时长表。 */
class Track {
  header: Buffer;
  media: Buffer;
  info: Buffer;
  scale: number;
  video: boolean;
  id: number;
  sizes: Buffer[] = [];
  offsets: Buffer[] = [];
  keys: number[] = [];
  bt709 = false;
  runs: number[] = [];
  ticks = 0;
  count = 0;
  /** 从原始轨道读取解码参数，不按枚举顺序推断来源。 */
  constructor(trak: Buffer) {
    this.header = one(trak, "tkhd");
    check(!this.header[8]);
    this.id = this.header.readUInt32BE(20);
    this.media = one(trak, "mdia");
    this.info = one(this.media, "minf");
    const md = one(this.media, "mdhd");
    check(!md[8]);
    this.scale = md.readUInt32BE(20);
    check(this.scale);
    const stsd = one(one(this.info, "stbl"), "stsd");
    this.video = stsd.toString("ascii", 20, 24) === "avc1";
    this.bt709 = this.video && studio709(stsd);
    check(this.video ? stsd.includes("avcC") : stsd.toString("ascii", 20, 24) === "mp4a");
  }
  /** 分片时间线必须连续且无显示顺序重排。 */
  append(fd: number, run: Buffer, base: number, end: number) {
    check(run.readUInt32BE(8) === 0x01000f01);
    let pos = base + run.readInt32BE(16);
    const n = run.readUInt32BE(12);
    check(pos >= base && n * 16 + 20 === run.length && this.count + n <= 10000000);
    const sizes = Buffer.alloc(n * 4),
      offsets = Buffer.alloc(n * 8);
    for (let i = 0; i < n; i++) {
      const p = 20 + i * 16,
        dt = run.readUInt32BE(p),
        size = run.readUInt32BE(p + 4);
      if (!this.video && (this.scale !== 48000 || dt !== 1024)) throw Error("timeline");
      check(dt && size && pos + size <= end && !run.readInt32BE(p + 12));
      sizes.writeUInt32BE(size, i * 4);
      offsets.writeBigUInt64BE(BigInt(pos), 8 * i);
      this.count++;
      if (this.video && !(run.readUInt32BE(p + 8) & 65536) && idr(read(fd, pos, size))) this.keys.push(this.count);
      if (this.runs[this.runs.length - 1] === dt) this.runs[this.runs.length - 2]++;
      else this.runs.push(1, dt);
      this.ticks += dt;
      pos += size;
    }
    this.sizes.push(sizes);
    this.offsets.push(offsets);
  }
  /** 每包一个块，使用 64 位绝对位置。 */
  finish(scale: number) {
    check(this.count && (!this.video || this.keys[0] === 1));
    const runs = Buffer.alloc(4 * this.runs.length);
    this.runs.forEach((x, i) => runs.writeUInt32BE(x, i * 4));
    const keys = Buffer.alloc(4 * this.keys.length);
    this.keys.forEach((x, i) => keys.writeUInt32BE(x, i * 4));
    const table = box(
      "stbl",
      one(one(this.info, "stbl"), "stsd"),
      box("stts", words(0, this.runs.length / 2), runs),
      box("stsc", words(0, 1, 1, 1, 1)),
      box("stsz", words(0, 0, this.count), Buffer.concat(this.sizes)),
      box("co64", words(0, this.count), Buffer.concat(this.offsets)),
      this.video ? box("stss", words(0, this.keys.length), keys) : Buffer.alloc(0),
    );
    const info = box("minf", one(this.info, this.video ? "vmhd" : "smhd"), one(this.info, "dinf"), table);
    return box(
      "trak",
      duration(this.header, Math.round((this.ticks * scale) / this.scale)),
      box("mdia", duration(one(this.media, "mdhd"), this.ticks), one(this.media, "hdlr"), info),
    );
  }
}
/** 录制中按完整分片推进，尾块仍在写时留待下一轮。 */
class Scan {
  at = 0;
  head = 0;
  end = 0;
  sequence = 0;
  moov?: Buffer;
  fragment?: Buffer;
  tracks: Track[] = [];
  /** 按文件当前位置增量扫描，不持有写入器的句柄。 */
  scan(fd: number, length: number) {
    let { head, end, sequence, moov, fragment, tracks } = this;
    for (let i = this.at; i + 8 <= length; ) {
      const header = read(fd, i, 8),
        n = header.readUInt32BE(),
        kind = header.toString("ascii", 4);
      if (!n || i + n > length) break;
      check(n >= 8);
      if (kind === "moov") {
        check(!head && i === 83);
        head = i;
        moov = read(fd, i, n);
        tracks = children(moov, "trak").map((t) => new Track(t));
        check(tracks.length && tracks.length <= 3 && new Set(tracks.map((t) => t.id)).size === tracks.length);
      } else if (kind === "moof") {
        check(!fragment && head);
        fragment = read(fd, i, n);
        check(one(fragment, "mfhd").readUInt32BE(12) === ++sequence);
      } else if (kind === "mdat") {
        check(fragment);
        end = i + n;
        const ids = new Set<number>();
        for (const traf of children(fragment, "traf")) {
          const h = one(traf, "tfhd"),
            track = tracks.find((t) => t.id === h.readUInt32BE(12));
          check(track && !ids.has(track.id) && h.readUInt32BE(8) === 1 && Number(h.readBigUInt64BE(16)) === i + 8);
          ids.add(track.id);
          for (const run of children(traf, "trun")) track.append(fd, run, i + 8, end);
        }
        fragment = undefined;
      } else check(["ftyp", "uuid", "pdin", "mfra", "free"].includes(kind));
      i += n;
      this.at = i;
    }
    Object.assign(this, { head, end, sequence, moov, fragment, tracks });
  }
}
/** 只追加索引并切换头部。恢复时先回滚可能中断的头部写入。 */
export function finalize(file: string, scan = new Scan()) {
  const fd = openSync(file, "r+"),
    backup = file + ".undo";
  try {
    if (existsSync(backup)) {
      const b = readFileSync(backup);
      check(b.length === 32 && b.toString("ascii", 20, 24) === "moov");
      const at = Number(b.readBigUInt64BE()),
        length = Number(b.readBigUInt64BE(8));
      check(at === 83 && length >= at + 16 && length <= fstatSync(fd).size);
      write(fd, at, b.subarray(16));
      ftruncateSync(fd, length);
      unlinkSync(backup);
    }
    const length = fstatSync(fd).size;
    scan.scan(fd, length);
    const { head, end, moov, tracks } = scan;
    check(moov && end > head);
    const mv = one(moov, "mvhd"),
      scale = mv.readUInt32BE(mv[8] ? 28 : 20);
    const seconds = Math.max(...tracks.map((t) => t.ticks / t.scale));
    check(scale && seconds > 0);
    if (tracks.some((t) => seconds - t.ticks / t.scale > 0.08)) throw Error("timeline");
    // 读取库按文件顺序编号，写入分轨索引时先按原生编号排好来源。
    if (tracks.every((t) => !t.video)) tracks.sort((a, b) => a.id - b.id);
    const index = box("moov", duration(mv, Math.round(seconds * scale)), ...tracks.map((t) => t.finish(scale)));
    // 恢复记录写到一半断电时原头仍然有效，只有完整刷盘后才发布记录。
    const pending = backup + ".tmp";
    const log = openSync(pending, "w");
    try {
      const b = Buffer.alloc(32);
      b.writeBigUInt64BE(BigInt(head));
      b.writeBigUInt64BE(BigInt(length), 8);
      moov.copy(b, 16, 0, 16);
      write(log, 0, b);
    } finally {
      closeSync(log);
    }
    renameSync(pending, backup);
    write(fd, length, index);
    const mark = Buffer.alloc(16);
    mark.writeUInt32BE(1);
    mark.write("mdat", 4);
    mark.writeBigUInt64BE(BigInt(length - head), 8);
    write(fd, head, mark);
    check(read(fd, length, 8).readUInt32BE() === index.length);
    return { seconds, tracks: tracks.map((t) => ({
      id: t.id, video: t.video, bt709: t.bt709, count: t.count, seconds: t.ticks / t.scale,
      maxKeyGap: t.keys.reduce((gap, key, i) => Math.max(gap, (t.keys[i + 1] ?? t.count + 1) - key), 0),
    })) };
  } finally {
    closeSync(fd);
  }
}
if (parentPort && workerData?.recorderFile) {
  const port = parentPort,
    file = workerData.recorderFile;
  let scan = new Scan();
  let saved = 0;
  const poll = setInterval(() => {
    try {
      const fd = openSync(file, "r");
      try {
        scan.scan(fd, fstatSync(fd).size);
        if (scan.end > saved) {
          const progress = openSync(file + ".progress", "a");
          try {
            const entry = Buffer.alloc(16);
            entry.writeBigUInt64BE(BigInt(scan.end));
            entry.writeBigUInt64BE(BigInt(scan.tracks[0].ticks), 8);
            write(progress, fstatSync(progress).size, entry);
            saved = scan.end;
          } finally {
            closeSync(progress);
          }
        }
      } finally {
        closeSync(fd);
      }
    } catch {
      scan = new Scan();
      clearInterval(poll);
    }
  }, 2000);
  port.once("message", () => {
    clearInterval(poll);
    const info = finalize(file, scan);
    if (saved) unlinkSync(file + ".progress");
    port.postMessage(info);
  });
}
