import { createServer } from "node:net";
import { parentPort, workerData } from "node:worker_threads";
import { Output, FilePathTarget, Mp4OutputFormat, EncodedPacket, EncodedVideoPacketSource, EncodedAudioPacketSource } from "mediabunny";

const { id, file, fps, width, height, sound, hdr = true } = workerData;
// 同一会话只有一条有序管道，写盘跟不上时通过管道反压助手。
const server = createServer(async (socket) => {
  server.close();
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 0 }),
    target: new FilePathTarget(file, { chunked: false }),
  });
  const video = new EncodedVideoPacketSource("hevc");
  const audio = new EncodedAudioPacketSource("aac");
  output.addVideoTrack(video, { frameRate: fps });
  if (sound) output.addAudioTrack(audio);
  await output.start();
  let frames = 0, samples = 0, pending = Buffer.alloc(0), bytes = 0;
  for await (const chunk of socket) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 16) {
      const size = pending.readUInt32LE(), kind = pending.readUInt32LE(4), stamp = Number(pending.readBigInt64LE(8));
      if (!size || size > 16777216 || kind > 2) throw Error("fragment");
      if (pending.length < 16 + size) break;
      const data = new Uint8Array(pending.subarray(16, 16 + size));
      pending = pending.subarray(16 + size);
      if (kind === 2) {
        if (!sound || stamp !== samples) throw Error("timeline");
        await audio.add(new EncodedPacket(data, "key", stamp / 48000, 1024 / 48000), {
          decoderConfig: { codec: "mp4a.40.2", sampleRate: 48000, numberOfChannels: 2, description: Uint8Array.of(0x11, 0x90) },
        });
        samples += 1024;
      } else {
        if (stamp !== frames || (!frames && !kind)) throw Error("timeline");
        if (kind) bytes = 0;
        await video.add(new EncodedPacket(data, kind ? "key" : "delta", stamp / fps, 1 / fps), frames ? undefined : {
          decoderConfig: { codec: hdr ? "hev1.2.4.L123.B0" : "hev1.1.6.L180.B0", codedWidth: width, codedHeight: height,
            colorSpace: hdr ? { primaries: "bt2020", transfer: "pq", matrix: "bt2020-ncl", fullRange: false }
              : { primaries: "bt709", transfer: "bt709", matrix: "bt709", fullRange: false } },
        });
        frames++;
      }
      bytes += size;
      if (bytes > 64 * 1024 * 1024 || (sound && Math.abs(samples / 48000 - frames / fps) > 1)) throw Error("slow");
    }
  }
  // 助手连接后设备初始化也可能失败。空管道没有时间轴可校验。
  if (!frames && !samples && !pending.length) throw Error("fragment");
  if (pending.length || !frames || (sound && Math.abs(samples / 48000 - frames / fps) > 0.08)) throw Error("timeline");
  video.close();
  if (sound) audio.close();
  await output.finalize();
  parentPort.postMessage("done");
});
server.listen("\\\\.\\pipe\\cf-rec-" + id, () => parentPort.postMessage("ready"));
