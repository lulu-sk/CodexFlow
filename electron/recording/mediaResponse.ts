import { createReadStream, promises as fs } from "node:fs";
import { Readable } from "node:stream";

/** 仅供调用方授权后的本地媒体使用，按请求区间流式读取。 */
export async function mediaResponse(req: Request, path: string) {
  const size = (await fs.stat(path).catch(() => null))?.size;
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
  const stream =
    req.method === "HEAD"
      ? null
      : (Readable.toWeb(createReadStream(path, { start, end, signal: req.signal }), {
          strategy: { highWaterMark: 2 },
        }) as ReadableStream<Uint8Array>);
  return new Response(stream, { headers, status: range ? 206 : 200 });
}
