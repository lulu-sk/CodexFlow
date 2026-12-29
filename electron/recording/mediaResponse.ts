import { createReadStream, promises as fs } from "node:fs";
import { Readable } from "node:stream";

export type FragmentView = { size: number; at: number; header: Buffer; tail?: { at: number; data: Buffer } };

/** 系统分片的跳转表偶尔向下舍入一个刻度。按实际包间隔校正，并限制每轨的查找点数量。 */
async function seekTable(file: fs.FileHandle, size: number, prefix: Buffer, first: number) {
  const footer = Buffer.alloc(16);
  if (size < 16 || (await file.read(footer, 0, 16, size - 16)).bytesRead !== 16 ||
      footer.toString("ascii", 4, 8) !== "mfro") return;
  const at = size - footer.readUInt32BE(12);
  if (at <= first || at > size - 24) return;
  const result = [Buffer.from("000000006d667261", "hex")];
  let cursor = at + 8, track = first, trackHeader = 0, ordinal = 0;
  const page = Buffer.alloc(64000);
  while (cursor < size - 16) {
    const header = Buffer.alloc(24);
    if ((await file.read(header, 0, 24, cursor)).bytesRead !== 24 || header.toString("ascii", 4, 8) !== "tfra" ||
        header.readUInt32BE(8) !== 0x1000000 || header.readUInt32BE(16) !== 1) return { at, data: Buffer.alloc(0) };
    const count = header.readUInt32BE(20), step = Math.max(1, Math.ceil(count / 16384));
    ordinal++;
    if (header.readUInt32BE(0) !== 24 + count * 20 || cursor + 24 + count * 20 > size - 16 || ordinal > 3)
      return { at, data: Buffer.alloc(0) };
    // 纯分轨文件的跳转表按 1、2、3 编号，实际轨号从 2 开始。只修正读取视图。
    trackHeader = prefix.indexOf("tkhd", trackHeader + 4);
    if (trackHeader < 0 || trackHeader + 20 > first || prefix[trackHeader + 4] !== 0) return { at, data: Buffer.alloc(0) };
    const id = prefix.readUInt32BE(trackHeader + 16);
    if (header.readUInt32BE(12) === ordinal) header.writeUInt32BE(id, 12);
    if (!id || header.readUInt32BE(12) !== id) return { at, data: Buffer.alloc(0) };
    // 系统写入器的首个分片按轨排列，trun 第一项给出固定包时长。
    const run = prefix.indexOf("trun", track);
    if (run < 0 || run + 20 > prefix.length || prefix.readUInt32BE(run + 4) !== 0x01000f01) return { at, data: Buffer.alloc(0) };
    track = run + 20 + prefix.readUInt32BE(run + 8) * 16 - 4;
    const delta = BigInt(prefix.readUInt32BE(run + 16));
    if (delta <= 2n) return { at, data: Buffer.alloc(0) };
    const entries = Buffer.alloc(Math.ceil(count / step) * 20);
    cursor += 24;
    let used = 0;
    for (let i = 0; i < count;) {
      const n = Math.min(count - i, page.length / 20);
      if ((await file.read(page, 0, n * 20, cursor)).bytesRead !== n * 20) throw Error("fragment");
      for (let j = 0; j < n; j++, i++) {
        if (i % step) continue;
        const stamp = page.readBigUInt64BE(j * 20);
        if (stamp % delta && (stamp + 1n) % delta) return { at, data: Buffer.alloc(0) };
        entries.writeBigUInt64BE(stamp + (stamp % delta ? 1n : 0n), used);
        page.copy(entries, used + 8, j * 20 + 8, j * 20 + 20);
        used += 20;
      }
      cursor += n * 20;
    }
    header.writeUInt32BE(24 + used);
    header.writeUInt32BE(used / 20, 20);
    result.push(header, entries);
  }
  const data = Buffer.concat([...result, footer]);
  data.writeUInt32BE(data.length);
  data.writeUInt32BE(data.length, data.length - 4);
  return { at, data };
}


/** 还原索引器覆盖的 16 字节，给长片编辑器只读分片视图，避免展开整片的逐包索引。 */
export async function fragmentView(path: string): Promise<FragmentView | undefined> {
  const file = await fs.open(path, "r");
  try {
    const length = (await file.stat()).size;
    const bytes = Buffer.alloc(65536);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    for (const at of [28, 83]) {
      if (bytes.readUInt32BE(at) !== 1 || bytes.toString("ascii", at + 4, at + 8) !== "mdat") continue;
      const size = at + Number(bytes.readBigUInt64BE(at + 8));
      const mvhd = bytes[at + 16] === 1 ? 120 : 108;
      let cursor = at + 8 + mvhd;
      if (size >= length || bytes.toString("ascii", cursor + 4, cursor + 8) !== "trak") continue;
      // 仅接受两种助手确实生成的布局，未知布局不推断偏移。
      while (cursor + 8 <= bytesRead) {
        const kind = bytes.toString("ascii", cursor + 4, cursor + 8), n = bytes.readUInt32BE(cursor);
        if (kind === "moof") {
          const header = Buffer.alloc(16);
          header.writeUInt32BE(cursor - at);
          header.write("moov", 4);
          header.writeUInt32BE(mvhd, 8);
          header.write("mvhd", 12);
          const tail = at === 83 ? await seekTable(file, size, bytes.subarray(0, bytesRead), cursor) : undefined;
          return { size: tail ? tail.at + tail.data.length : size, at, header, tail };
        }
        if (n < 8 || (kind !== "trak" && kind !== "mvex")) break;
        cursor += n;
      }
    }
  } finally { await file.close(); }
}

/** 仅供调用方授权后的本地媒体使用，按请求区间流式读取。 */
export async function mediaResponse(req: Request, path: string, view?: FragmentView) {
  const size = view?.size ?? (await fs.stat(path).catch(() => null))?.size;
  if (!size) return new Response(null, { status: 404 });
  const range = req.headers.get("range"),
    match = range?.match(/^bytes=([0-9]+)-([0-9]*)$/);
  const start = Number(match?.[1] || 0),
    end = Math.min(Number(match?.[2] || size - 1), size - 1);
  if ((range && !match) || start > end)
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  const headers = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    "Accept-Ranges": "bytes",
    "Content-Type": "video/mp4",
    "Content-Length": String(end - start + 1),
    "Access-Control-Expose-Headers": "Content-Length,Content-Range,Accept-Ranges",
  });
  if (range) headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
  const stream = req.method === "HEAD" ? null : createReadStream(path, { start, end, signal: req.signal });
  let position = start;
  const body = stream && Readable.toWeb(stream, { strategy: { highWaterMark: 2 } }) as ReadableStream<Uint8Array> | null;
  const patches = view ? [{ at: view.at, data: view.header }, ...(view.tail ? [view.tail] : [])]
    .filter(p => start < p.at + p.data.length && end >= p.at) : [];
  const result = body && patches.length ? body.pipeThrough(new TransformStream({
    transform(chunk: Uint8Array, controller) {
      for (const { at, data } of patches) {
        const first = Math.max(position, at), last = Math.min(position + chunk.length, at + data.length);
        if (first < last) chunk.set(data.subarray(first - at, last - at), first - position);
      }
      position += chunk.length;
      controller.enqueue(chunk);
    },
  })) : body;
  return new Response(result, { headers, status: range ? 206 : 200 });
}
