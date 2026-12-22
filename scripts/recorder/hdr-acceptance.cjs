// 只使用助手的合成入口和独立 Electron 实例，不读取现场桌面、声音或按键。
const { spawn, execFileSync } = require("node:child_process");
const { Worker } = require("node:worker_threads");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../../dist/electron");
const helper = path.join(root, "recorder.exe");
const { finalize } = require(path.join(root, "recording/indexer.js"));
const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-hdr-"));
console.log("验收目录", temp);

/** 实际压缩、分片、恢复和首尾解码，合成场景不代表真实刷新率。 */
async function pipeline(cwd, fps, sound, w, h, seconds = 3, resumeFrame = 0) {
  const file = path.join(cwd, "part.mp4"), id = randomUUID();
  const worker = new Worker(path.join(root, "recording/mux.js"), { workerData: { file, id, fps, width: w, height: h, sound } });
  const options = { cwd, windowsHide: true, timeout: 90000 };
  try {
    assert.deepEqual(await once(worker, "message", { signal: AbortSignal.timeout(6000) }), ["ready"]);
    const ready = once(worker, "message", { signal: AbortSignal.timeout(100000) });
    ready.catch(() => {});
    const child = spawn(helper, ["test"], options);
    let log = "";
    child.stdout.on("data", b => log += b);
    child.stderr.pipe(process.stderr);
    child.stdin.end(JSON.stringify({ x: 0, y: 0, w, h, parts: [{x:0,y:0,w:64,h:64}], fps, seconds, resumeFrame,
      pipe: id, color: 2, white: 2, nv: true, legacy: false, bt709: true, stems: true,
      gains: sound ? [100, 100, 100] : [-1, -1, -1] }) + "\n");
    const [code] = await once(child, "close");
    console.log(log);
    assert.equal(code, 0);
    assert(!log.includes("warning"));
    assert.deepEqual(await ready, ["done"]);
    const raw = fs.readFileSync(file);
    if (seconds * fps > 8192) {
      // 独占创建后切到只读句柄，实际触发首个分页和首个回滚记录写入失败。
      for (const suffix of [".offsets", ".undo.tmp"]) {
        const open = fs.openSync;
        let failedFile;
        try {
          fs.openSync = (name, mode, ...args) => {
            const fd = open(name, mode, ...args);
            if (!name.endsWith(suffix) || !mode.includes("w")) return fd;
            fs.closeSync(fd);
            failedFile = name;
            return open(name, "r");
          };
          assert.throws(() => finalize(file));
        } finally { fs.openSync = open; }
        assert(failedFile && !fs.existsSync(failedFile));
        assert(fs.readFileSync(file).equals(raw));
      }
    }
    const info = finalize(file);
    console.log(info);
    assert.equal(info.tracks.length, sound ? 2 : 1);
    assert.equal(info.tracks[0].count, seconds * fps);
    assert.equal(info.tracks[0].maxKeyGap, fps);
    assert(info.tracks[0].hevc);
    console.log(execFileSync(helper, ["verify-hdr", file, String(Math.round((seconds - 1 / fps) * 1e7))], options).toString());
    assert.deepEqual(finalize(file), info);
    if (sound) {
      const tracks = path.join(cwd, "tracks.mp4");
      assert.equal(finalize(tracks).tracks.length, 3);
      execFileSync(helper, ["verify-stems", tracks], options);
    }
    const broken = path.join(cwd, "truncated.mp4");
    // 混音有时单独多出一个尾片，分别验证截断音频尾片和视频尾片。
    let videoEnd = 0, last = 0, frames = 0, kept = 0;
    for (let i = 0; i < raw.length;) {
      const size = raw.readUInt32BE(i);
      assert(size >= 8 && i + size <= raw.length);
      if (raw.toString("ascii", i + 4, i + 8) === "moof") {
        const header = raw.indexOf("tfhd", i);
        assert(header > i && header < i + size);
        last = i + size + 20;
        if (raw.readUInt32BE(header + 8) === 1) {
          videoEnd = last;
          kept = frames;
          frames += raw.readUInt32BE(raw.indexOf("trun", header) + 8);
          assert(frames - kept <= fps, "单片超过一秒");
          if (resumeFrame && frames === resumeFrame) {
            const early = path.join(cwd, "early.mp4");
            fs.writeFileSync(early, raw.subarray(0, i + size + raw.readUInt32BE(i + size)));
            assert.equal(finalize(early).tracks[0].count, resumeFrame);
          }
        }
      }
      i += size;
    }
    assert(videoEnd && frames === seconds * fps && frames - kept <= fps && kept > 0);
    if (videoEnd !== last) {
      const tail = path.join(cwd, "audio-tail.mp4");
      fs.writeFileSync(tail, raw.subarray(0, last));
      assert.equal(finalize(tail).tracks[0].count, seconds * fps);
      execFileSync(helper, ["verify-hdr", tail], options);
    }
    fs.writeFileSync(broken, raw.subarray(0, videoEnd));
    assert.equal(finalize(broken).tracks[0].count, kept);
    execFileSync(helper, ["verify-hdr", broken], options);
    if (resumeFrame && !sound) {
      // 前片只有半秒，交换后片前两个包，伪造片首标志，第二包仍是真独立帧。
      const fake = Buffer.from(raw), header = fake.indexOf("tfhd", fake.indexOf("tfhd") + 4);
      const run = fake.indexOf("trun", header), data = fake.indexOf("mdat", run) + 4;
      assert.equal(fake.readUInt32BE(run + 4), 0x01000205);
      const a = fake.readUInt32BE(run + 20), b = fake.readUInt32BE(run + 24);
      fake.writeUInt32BE(0x02000000, header + 20);
      fake.writeUInt32BE(b, run + 20);
      fake.writeUInt32BE(a, run + 24);
      raw.copy(fake, data, data + a, data + a + b);
      raw.copy(fake, data + b, data, data + a);
      const invalid = path.join(cwd, "fake-key.mp4");
      fs.writeFileSync(invalid, fake);
      assert.throws(() => finalize(invalid), /fragment/);
      assert(fs.readFileSync(invalid).equals(fake));
    }
    const start = raw.indexOf("moof") - 4, gap = start + raw.readUInt32BE(start);
    const invalidOffset = path.join(cwd, "gap.mp4");
    fs.writeFileSync(invalidOffset, Buffer.concat([raw.subarray(0, gap), Buffer.from("0000000866726565", "hex"), raw.subarray(gap)]));
    assert.throws(() => finalize(invalidOffset));
    const timing = Buffer.from(raw);
    timing.writeUInt32BE(7, timing.indexOf("tfhd") + 12);
    fs.writeFileSync(invalidOffset, timing);
    assert.throws(() => finalize(invalidOffset), /timeline/);
    fs.unlinkSync(invalidOffset);
    const sps = raw.indexOf(Buffer.from([66, 1, 1]), raw.indexOf("hvcC"));
    assert(sps > 0);
    const damaged = Buffer.from(raw);
    const bits = raw.subarray(sps, sps + raw.readUInt16BE(sps - 2)).toString("hex").split("").map(c => parseInt(c, 16).toString(2).padStart(4, "0")).join("");
    const transfer = bits.indexOf("000010010001000000001001") + 8;
    assert(transfer >= 8);
    damaged[sps + (transfer >> 3)] ^= 128 >> (transfer % 8);
    const invalidSps = path.join(cwd, "sps.mp4");
    fs.writeFileSync(invalidSps, damaged);
    assert.throws(() => finalize(invalidSps), "sps");
    for (const field of ["hvcC", "colr", "tfdt", "tfhd", "trun"]) {
      const bytes = Buffer.from(raw);
      bytes[bytes.indexOf(field) + ({ hvcC: 5, colr: 9, tfdt: 15, tfhd: 11, trun: 12 })[field]] ^= 1;
      // 每份损坏样片独占恢复记录，不继承上一次索引的回滚头。
      const invalid = path.join(cwd, field + ".mp4");
      fs.writeFileSync(invalid, bytes);
      assert.throws(() => finalize(invalid), field);
      assert(fs.readFileSync(invalid).equals(bytes), field);
      fs.unlinkSync(invalid);
    }
  } finally { await worker.terminate(); }
}
/** 不读取管道，让助手触发写入限时。 */
async function blocked(cwd) {
  const id = randomUUID();
  let connection;
  const server = require("node:net").createServer(socket => { connection = socket.pause(); });
  server.listen("\\\\.\\pipe\\cf-rec-" + id);
  await once(server, "listening");
  try {
    const child = spawn(helper, ["test"], { cwd, windowsHide: true, timeout: 12000 });
    let log = "";
    child.stdout.on("data", data => log += data);
    child.stdin.end(JSON.stringify({ x: 0, y: 0, w: 1920, h: 1080, parts: [{ x: 0, y: 0, w: 64, h: 64 }],
      fps: 60, seconds: 10, pipe: id, color: 2, white: 2, nv: true, legacy: false, bt709: true, gains: [-1, -1, -1] }) + "\n");
    const [, signal] = await once(child, "close");
    assert.equal(signal, null);
    assert.match(log, /(?:warning|error) slow/);
  } finally { connection?.destroy(); server.close(); }
}
/** 每个场景独占数据目录，失败不阻断后续场景。 */
async function run() {
  const cases = {
    preferences: ["--fixture", "--preferences"],
    recover: ["--fixture", "--recover-fixture"], slow: [], lock: ["--fixture", "--hdr", "--recheck", "--lock-start"],
    pauseStall: ["--fixture", "--stall", "--pause-stall"], retryStart: ["--fixture", "--retry-start"], diskQuery: ["--fixture", "--disk-query"],
    latePacket: ["--fixture", "--hdr", "--late-packet"],
    zeroRestart: ["--fixture", "--early-lost", "--zero-restart"], zeroStop: ["--fixture", "--early-lost", "--zero-stop"],
    zeroDiscard: ["--fixture", "--early-lost", "--zero-discard"],
    firstRegister: ["--fixture", "--first-register"], emptyMux: ["--fixture", "--hdr", "--empty-mux"],
    remuxLow: ["--fixture", "--remux", "--remux-low"], earlyLost: ["--fixture", "--early-lost"],
    muxTimeline: ["--fixture", "--hdr", "--mux-timeline"],
    remux: ["--fixture", "--remux"], stall: ["--fixture", "--stall"],
    share: ["--fixture", "--cleanup-failure"], direct: ["--direct"], badMix: ["--fixture", "--bad-mix"], badStem: ["--fixture", "--bad-stem"],
    mapped: ["--fixture", "--mapped"], hdrEdit: ["--fixture", "--hdr"], hdrCut: ["--direct", "--hdr", "--trim"], hdrMix: ["--fixture", "--hdr", "--mix-only"],
    resume: [60, true, 640, 360, 3, 30], resumeMute: [60, false, 640, 360, 3, 30],
    pages: [120, false, 320, 180, 140],
    qhd60: [60, true, 2560, 1440], qhd120: [120, true, 2560, 1440],
    uhd60: [60, true, 3840, 2160], uhd120: [120, true, 3840, 2160],
    hdr60: [60, true, 1920, 1080], mute: [60, false, 640, 360], hdr120: [120, true, 1920, 1080],
  };
  const failures = [];
  for (const key of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(cases)) {
    const args = cases[key], cwd = path.join(temp, key);
    assert(Object.hasOwn(cases, key));
    fs.mkdirSync(cwd);
    console.log("开始", key);
    try {
      if (key === "slow") await blocked(cwd);
      else if (typeof args[0] === "number") await pipeline(cwd, ...args);
      else {
        const out = execFileSync(require("electron"), [path.join(__dirname, "e2e.cjs"), "--user-data-dir=" + cwd, ...args], {
          timeout: 65000, windowsHide: true, encoding: "utf8", env: { ...process.env, TEMP: cwd, TMP: cwd },
        });
        console.log(out);
        assert.match(out, /^PASS/m);
        if (key === "remuxLow") {
          const profile = /^profile=(cf-recording-[a-zA-Z0-9]+)$/m.exec(out)?.[1];
          assert(profile);
          const again = execFileSync(require("electron"), [path.join(__dirname, "e2e.cjs"), "--user-data-dir=" + cwd,
            "--fixture", "--retry-profile", profile], {
            timeout: 30000, windowsHide: true, encoding: "utf8", env: { ...process.env, TEMP: cwd, TMP: cwd },
          });
          assert.match(again, /^PASS/m);
        }
      }
      console.log("通过", key);
    } catch (error) {
      console.error("失败", key, error, error.stdout?.toString());
      failures.push(key);
    }
  }
  console.log("失败清单", failures);
  process.exitCode = Number(!!failures.length);
}
run().catch(error => { console.error(error); process.exitCode = 1; });
