import {
  closeSync,
  existsSync,
  fdatasyncSync,
  fstatSync,
  statfsSync,
  ftruncateSync,
  openSync,
  readFileSync,
  readSync,
  unlinkSync,
  writeSync,
  renameSync,
} from "node:fs";
import { packetLimit } from "./encoding";
import { randomUUID } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";

/** 只接受本助手在写入首个分片前生成的完整文件头。无法判定时不删除。 */
export function headerOnly(bytes: Buffer) {
  for (let i = 0; i < bytes.length;) {
    if (i + 8 > bytes.length) return false;
    const size = bytes.readUInt32BE(i), type = bytes.toString("ascii", i + 4, i + 8);
    if (size < 8 || size > bytes.length - i || !(i ? ["moov", "uuid", "pdin", "free"].includes(type) : type === "ftyp")) return false;
    i += size;
  }
  return true;
}

/** 仅接受两种分片写入器已验证的无重排布局。 */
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
function write(fd: number, at: number, b: Buffer, flush = true) {
  for (let i = 0; i < b.length; ) {
    const n = writeSync(fd, b, i, b.length - i, at + i);
    check(n);
    i += n;
  }
  if (flush) fdatasyncSync(fd);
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
/** 每张表只保留最后一页，缓存丢失时从原始分片重建。 */
class Pages {
  length = 0;
  private page = Buffer.alloc(65536);
  private used = 0;
  private saved = 0;
  private created = false;
  /** 每轨每表独占临时文件。 */
  constructor(private file: string) {}
  /** 写满一页才需要访问磁盘。 */
  push(data: Buffer) {
    for (let i = 0; i < data.length;) {
      if (this.used === this.page.length) {
        const fd = openSync(this.file, this.created ? "r+" : "wx");
        this.created = true;
        try { write(fd, this.saved, this.page, false); } finally { closeSync(fd); }
        this.saved += this.used;
        this.used = 0;
      }
      const n = data.copy(this.page, this.used, i);
      this.used += n;
      this.length += n;
      i += n;
    }
  }
  /** 按页回放，不拼接整表。 */
  *chunks() {
    if (this.saved) {
      const fd = openSync(this.file, "r");
      try {
        check(fstatSync(fd).size === this.saved);
        for (let i = 0; i < this.saved; i += this.page.length) yield read(fd, i, this.page.length);
      } finally { closeSync(fd); }
    }
    if (this.used) yield this.page.subarray(0, this.used);
  }
  /** 缓存与恢复凭据分开清理。 */
  dispose() {
    if (this.created) try { unlinkSync(this.file); } catch { /* 分页缓存可重建。 */ }
  }
}
type Piece = Buffer | Pages;
/** 先计算父块大小，只构造元数据头。 */
function box(kind: string, ...parts: (Piece | Piece[])[]): Piece[] {
  const body = parts.flat();
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.reduce((n, p) => n + p.length, 8));
  head.write(kind, 4);
  return [head, ...body];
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
export function idr(packet: Uint8Array, hevc = false) {
  const d = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  let key: boolean | undefined;
  for (let p = 0; p < packet.length; ) {
    const n = d.getUint32(p);
    check(n && p + 4 + n <= packet.length);
    check(!hevc || (n >= 2 && !(packet[p + 4] & 128) && (packet[p + 5] & 7)));
    const type = hevc ? (packet[p + 4] >> 1) & 63 : packet[p + 4] & 31;
    if (hevc ? type < 32 : type === 1 || type === 5) {
      const independent = hevc ? type === 19 || type === 20 : type === 5;
      check(key === undefined || key === independent);
      key = independent;
    }
    p += 4 + n;
  }
  return !!key;
}
/** 两种序列头共用防竞争字节和位流边界检查。 */
function sequence(raw: Buffer) {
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
  return { bits, code };
}
/** 同时核对 HEVC 序列和容器的位深、颜色与画面尺寸。 */
function checkHevcSequence(raw: Buffer, width: number, height: number, hdr: boolean) {
  const { bits, code } = sequence(raw);
  check(bits(8) === 1 && (bits(8) & 31) === (hdr ? 2 : 1));
  bits(32); bits(48); bits(8);
  check(code() === 0 && code() === 1);
  let w = code(), h = code();
  if (bits(1)) {
    w -= 2 * (code() + code());
    h -= 2 * (code() + code());
  }
  const depth = hdr ? 2 : 0;
  check(w === width && h === height && code() === depth && code() === depth);
  code(); bits(1); code();
  check(!code());
  code();
  for (let i = 0; i < 6; i++) code();
  check(!bits(1));
  bits(2);
  check(!bits(1));
  // 当前无双向帧配置最多一个短期参考帧集合。
  const sets = code();
  check(sets <= 1);
  if (sets) {
    const refs = code();
    check(refs <= 16 && !code());
    for (let i = 0; i < refs; i++) { code(); bits(1); }
  }
  check(!bits(1));
  bits(2);
  check(bits(1));
  if (bits(1) && bits(8) === 255) bits(32);
  if (bits(1)) bits(1);
  check(bits(1));
  bits(3);
  check(!bits(1) && bits(1) && bits(24) === (hdr ? 0x091009 : 0x010101));
}
/** 仅认可本助手的高规格逐行序列头。未知布局只淘汰试验档，不阻止恢复旧片。 */
export function studio709(stsd: Buffer) {
  try {
    const at = stsd.indexOf("avcC");
    if (at < 4 || !stsd.includes(Buffer.from("636f6c726e636c7800010001000100", "hex"))) return false;
    const end = at + 12 + stsd.readUInt16BE(at + 10);
    if (end > stsd.length || end > at - 4 + stsd.readUInt32BE(at - 4) || (stsd[at + 12] & 31) !== 7) return false;
    const raw = stsd.subarray(at + 13, end);
    const { bits, code } = sequence(raw);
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
/** 只接受四字节长度、4:2:0 和完整的三组参数集。 */
function checkHevc(stsd: Buffer) {
  const entry = stsd.subarray(16);
  check(stsd.readUInt32BE(12) === 1 && entry.readUInt32BE() === entry.length);
  const boxes = entry.subarray(78);
  const h = one(boxes, "hvcC");
  const hdr = (h[9] & 31) === 2, depth = hdr ? 2 : 0;
  check(one(boxes, "colr").subarray(8).equals(Buffer.from(hdr ? "6e636c7800090010000900" : "6e636c7800010001000100", "hex")));
  check(h[8] === 1 && (h[9] & 31) === (hdr ? 2 : 1) && (h[24] & 3) === 1 && (h[25] & 7) === depth && (h[26] & 7) === depth);
  check((h[29] & 3) === 3 && h[30] === 3);
  let at = 31;
  for (const type of [32, 33, 34]) {
    check((h[at] & 63) === type && h.readUInt16BE(at + 1) === 1);
    const n = h.readUInt16BE(at + 3);
    check(n >= 3 && h[at + 5] >> 1 === type && (h[at + 6] & 7));
    if (type === 33) checkHevcSequence(h.subarray(at + 7, at + 5 + n), entry.readUInt16BE(32), entry.readUInt16BE(34), hdr);
    at += 5 + n;
  }
  check(at === h.length);
  return hdr;
}
/** 每个分片仅保留紧凑的长度、偏移和连续时长表。 */
class Track {
  header: Buffer;
  media: Buffer;
  info: Buffer;
  scale: number;
  video: boolean;
  id: number;
  sizes: Pages;
  offsets: Pages;
  keys: Pages;
  runs: Pages;
  lastKey = 0;
  maxKeyGap = 0;
  runCount = 0;
  lastDuration = 0;
  bt709 = false;
  hevc = false;
  ticks = 0;
  count = 0;
  /** 从原始轨道读取解码参数，不按枚举顺序推断来源。 */
  constructor(trak: Buffer, file: string) {
    const prefix = file + "." + randomUUID();
    this.sizes = new Pages(prefix + ".sizes");
    this.offsets = new Pages(prefix + ".offsets");
    this.keys = new Pages(prefix + ".keys");
    this.runs = new Pages(prefix + ".runs");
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
    this.hevc = ["hvc1", "hev1"].includes(stsd.toString("ascii", 20, 24));
    this.video = this.hevc || stsd.toString("ascii", 20, 24) === "avc1";
    this.bt709 = this.hevc ? !checkHevc(stsd) : this.video && studio709(stsd);
    check(this.video ? this.hevc || stsd.includes("avcC") : stsd.toString("ascii", 20, 24) === "mp4a");
  }
  /** 分片时间线必须连续且无显示顺序重排。 */
  append(fd: number, run: Buffer, base: number, end: number) {
    check(run.readUInt32BE(8) === 0x01000f01);
    let pos = base + run.readInt32BE(16);
    const n = run.readUInt32BE(12);
    check(pos >= base && n * 16 + 20 === run.length && n > 0 && this.count + n <= packetLimit);
    const sizes = Buffer.alloc(n * 4),
      offsets = Buffer.alloc(n * 8);
    for (let i = 0; i < n; i++) {
      const p = 20 + i * 16,
        dt = run.readUInt32BE(p),
        size = run.readUInt32BE(p + 4);
      if (this.video && ((this.count && dt !== this.lastDuration) ||
          (!this.count && ![15, 30, 50, 60, 120].includes(this.scale / dt)))) throw Error("timeline");
      if (!this.video && (this.scale !== 48000 || dt !== 1024)) throw Error("timeline");
      check(dt && size && pos + size <= end && !run.readInt32BE(p + 12));
      sizes.writeUInt32BE(size, i * 4);
      offsets.writeBigUInt64BE(BigInt(pos), 8 * i);
      this.count++;
      const independent = this.video && !(run.readUInt32BE(p + 8) & 65536) && idr(read(fd, pos, size), this.hevc);
      if (this.hevc && i === 0) check(independent);
      if (independent) {
        check(this.lastKey || this.count === 1);
        this.maxKeyGap = Math.max(this.maxKeyGap, this.count - this.lastKey);
        this.lastKey = this.count;
        this.keys.push(words(this.count));
      }
      if (this.video && (!this.lastKey || (this.count + 1 - this.lastKey) * dt > this.scale)) throw Error("timeline");
      if (dt !== this.lastDuration) {
        if (this.runCount) this.runs.push(words(this.runCount, this.lastDuration));
        this.runCount = 0;
        this.lastDuration = dt;
      }
      this.runCount++;
      this.ticks += dt;
      pos += size;
    }
    this.sizes.push(sizes);
    this.offsets.push(offsets);
    return pos;
  }
  /** 每包一个块，使用 64 位绝对位置。 */
  finish(scale: number) {
    check(this.count && (!this.video || this.lastKey));
    this.runs.push(words(this.runCount, this.lastDuration));
    if (this.video) this.maxKeyGap = Math.max(this.maxKeyGap, this.count + 1 - this.lastKey);
    const table = box(
      "stbl",
      one(one(this.info, "stbl"), "stsd"),
      box("stts", words(0, this.runs.length / 8), this.runs),
      box("stsc", words(0, 1, 1, 1, 1)),
      box("stsz", words(0, 0, this.count), this.sizes),
      box("co64", words(0, this.count), this.offsets),
      this.video ? box("stss", words(0, this.keys.length / 4), this.keys) : Buffer.alloc(0),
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
  /** 索引缓存只放在本段目录内。 */
  constructor(private file: string) {}
  /** 清理本次扫描创建的页文件。 */
  dispose() {
    for (const t of this.tracks) for (const p of [t.sizes, t.offsets, t.keys, t.runs]) p.dispose();
  }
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
      if (fragment) check(kind === "mdat");
      if (!n || i + n > length) break;
      check(n >= 8);
      if (kind === "moov") {
        check(!head && (i === 83 || i === 28));
        head = i;
        moov = read(fd, i, n);
        tracks = children(moov, "trak").map((t) => new Track(t, this.file));
        this.tracks = tracks;
        check((head === 28) === tracks.some(t => t.hevc));
        check(tracks.every(t => t.id > 0) && tracks.filter(t => t.video).length <= 1);
        check(tracks.length && tracks.length <= 3 && new Set(tracks.map((t) => t.id)).size === tracks.length);
      } else if (kind === "moof") {
        check(!fragment && head);
        fragment = read(fd, i, n);
        check(one(fragment, "mfhd").readUInt32BE(12) === ++sequence);
      } else if (kind === "mdat") {
        check(fragment);
        end = i + n;
        let cursorEnd = i + 8;
        const ids = new Set<number>();
        for (const traf of children(fragment, "traf")) {
          const h = one(traf, "tfhd"),
            track = tracks.find((t) => t.id === h.readUInt32BE(12));
          check(track && !ids.has(track.id));
          ids.add(track.id);
          if (head === 28) {
            // 暂停恢复可让同一片内出现多个独立帧，此时逐包保存标志。
            check(h.readUInt32BE(8) === 0x20038 && h.length === 28);
            const time = one(traf, "tfdt");
            check(time.length === 20 && time.readUInt32BE(8) === 0x1000000 && Number(time.readBigUInt64BE(12)) === track.ticks);
            const src = one(traf, "trun"), flags = src.readUInt32BE(8), count = src.readUInt32BE(12);
            if (track.video && count * h.readUInt32BE(16) > track.scale) throw Error("timeline");
            check(count > 0 && count <= 240 && (flags & ~0x604) === 0x1000001 && (flags & 0x404) !== 0x404);
            let cursor = flags & 4 ? 24 : 20;
            const stride = (flags & 512 ? 4 : 0) + (flags & 1024 ? 4 : 0);
            check(src.length === cursor + stride * count);
            const run = Buffer.alloc(20 + count * 16);
            run.writeUInt32BE(0x01000f01, 8);
            run.writeUInt32BE(count, 12);
            run.writeInt32BE(src.readInt32BE(16) - fragment.length - 8, 16);
            for (let j = 0; j < count; j++) {
              const dest = 20 + j * 16;
              run.writeUInt32BE(h.readUInt32BE(16), dest);
              run.writeUInt32BE(flags & 512 ? src.readUInt32BE(cursor) : h.readUInt32BE(20), dest + 4);
              if (flags & 512) cursor += 4;
              const sample = flags & 1024 ? src.readUInt32BE(cursor) : !j && (flags & 4) ? src.readUInt32BE(20) : h.readUInt32BE(24);
              if (flags & 1024) cursor += 4;
              run.writeUInt32BE(sample, dest + 8);
            }
            check(i + 8 + run.readInt32BE(16) === cursorEnd);
            cursorEnd = track.append(fd, run, i + 8, end);
            continue;
          }
          check((h.length === 24 || (h.length === 28 && h.readUInt32BE(24) === 0)) && h.readUInt32BE(8) === 1 && Number(h.readBigUInt64BE(16)) === i + 8);
          // 系统写入器按轨连续排列，不带单独时间基准。拒绝未识别的时间覆盖和重复引用。
          check(!children(traf, "tfdt").length);
          for (const run of children(traf, "trun")) {
            check(i + 8 + run.readInt32BE(16) === cursorEnd);
            cursorEnd = track.append(fd, run, i + 8, end);
          }
        }
        check(cursorEnd === end);
        fragment = undefined;
      } else check(["ftyp", "uuid", "pdin", "mfra", "free"].includes(kind));
      i += n;
      this.at = i;
    }
    Object.assign(this, { head, end, sequence, moov, fragment, tracks });
  }
}
/** 只追加索引并切换头部。恢复时先回滚可能中断的头部写入。 */
export function finalize(file: string, scan = new Scan(file)) {
  const fd = openSync(file, "r+"),
    backup = file + ".undo";
  try {
    if (existsSync(backup)) {
      const b = readFileSync(backup);
      check(b.length === 32 && b.toString("ascii", 20, 24) === "moov");
      const at = Number(b.readBigUInt64BE()),
        length = Number(b.readBigUInt64BE(8));
      check((at === 83 || at === 28) && length >= at + 16 && length <= fstatSync(fd).size);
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
    const disk = statfsSync(file);
    if (disk.bavail * disk.bsize < index.reduce((n, p) => n + p.length, 0) + 1048576) throw Error("space");
    const pending = backup + ".tmp";
    try {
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
    } catch (error) {
      try { unlinkSync(pending); } catch { /* 原头未切换，恢复时可重新生成。 */ }
      throw error;
    }
    let at = length;
    for (const piece of index) {
      for (const chunk of piece instanceof Pages ? piece.chunks() : [piece]) {
        write(fd, at, chunk, false);
        at += chunk.length;
      }
    }
    fdatasyncSync(fd);
    const mark = Buffer.alloc(16);
    mark.writeUInt32BE(1);
    mark.write("mdat", 4);
    mark.writeBigUInt64BE(BigInt(length - head), 8);
    write(fd, head, mark);
    check(read(fd, length, 8).readUInt32BE() === at - length);
    return { seconds, tracks: tracks.map((t) => ({
      id: t.id, video: t.video, hevc: t.hevc, bt709: t.bt709, count: t.count, seconds: t.ticks / t.scale,
      maxKeyGap: t.maxKeyGap,
    })) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOSPC") throw Error("space");
    throw error;
  } finally {
    closeSync(fd);
    scan.dispose();
  }
}
if (parentPort && workerData?.recorderFile) {
  const port = parentPort,
    file = workerData.recorderFile;
  let scan = new Scan(file);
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
      scan.dispose();
      scan = new Scan(file);
      clearInterval(poll);
    }
  }, 2000);
  port.once("message", () => {
    clearInterval(poll);
    const info = finalize(file, scan);
    if (saved) try { unlinkSync(file + ".progress"); } catch { /* 已完成的索引不依赖进度缓存。 */ }
    port.postMessage(info);
  });
}
