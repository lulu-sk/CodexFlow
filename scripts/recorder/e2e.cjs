const { app, BrowserWindow, protocol, screen, ipcMain } = require("electron");
const path = require("path"),
  fs = require("fs"),
  assert = require("node:assert/strict");
const root = path.resolve(
    __dirname,
    "../..",
    process.argv.includes("--packaged") ? path.join(process.env.CF_RECORDER_PACK || ".tmp/recorder-pack", "win-unpacked/resources/app.asar") : ".",
  ),
  retryProfile = process.argv.includes("--retry-profile"),
  dir = retryProfile ? path.join(require("os").tmpdir(), process.argv[process.argv.indexOf("--retry-profile") + 1]) : fs.mkdtempSync(path.join(require("os").tmpdir(), "cf-recording-"));
// 托盘文案按应用目录读取，测试入口在脚本目录，需指回仓库根目录。
app.setAppPath(root);
/** 退出前仅清理本次测试产生的媒体，保留进程仍使用的缓存。 */
function clean() {
  for (const name of fs.readdirSync(dir))
    if (/^CodexFlow-(recovered-)?[a-f0-9-]+\.(mp4|m4a)$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
  const data = path.join(dir, ".CodexFlow");
  if (fs.existsSync(data)) fs.rmSync(data, { recursive: true, force: true });
}
const retryStart = process.argv.includes("--retry-start"), diskQuery = process.argv.includes("--disk-query");
const scans = [];
const latePacket = process.argv.includes("--late-packet");
const zeroAction = ["restart", "stop", "discard"].find(op => process.argv.includes("--zero-" + op));
const emptyMux = process.argv.includes("--empty-mux"), firstRegister = process.argv.includes("--first-register");
let speaker, sawPages = false;
const earlyLost = process.argv.includes("--early-lost"), muxTimeline = process.argv.includes("--mux-timeline");
const remuxLow = process.argv.includes("--remux-low"), statfs = fs.promises.statfs;
let starts = 0, scansBeforeClose = 0;
let launches = 0, held = false, blocked = false, longReady = false;
const fixture = process.argv.includes("--fixture"),
  visual = process.argv.includes("--visual"),
  badMix = process.argv.includes("--bad-mix"),
  badStem = process.argv.includes("--bad-stem"),
  direct = process.argv.includes("--direct"),
  full = process.argv.includes("--full"),
  cross = process.argv.includes("--cross"),
  remote = process.argv.includes("--remote"),
  restore = process.argv.includes("--restore"),
  dual = process.argv.includes("--dual"),
  loss = process.argv.includes("--loss"),
  crash = process.argv.includes("--crash"),
  mute = process.argv.includes("--mute"),
  trim = process.argv.includes("--trim");
const mixOnly = process.argv.includes("--mix-only");
const hdr = process.argv.includes("--hdr"), mapped = process.argv.includes("--mapped");
let unavailable = process.argv.includes("--recheck");
if (hdr || mapped) assert(fixture || direct);
let recorder;
if (visual) {
  // 视觉回归只使用受控测试背景和本进程的测试音，禁止监听现场键鼠及麦克风。
  app.commandLine.appendSwitch("force-device-scale-factor", "1");
  require("./visual.cjs").isolate();
}
// 新界面导出后自动复制。除专门的剪贴板计时外，仅记录发往助手的最终路径。
let copiedVideo;
if (!process.argv.includes("--copy-timing")) {
  const cp = require("node:child_process"), { promisify } = require("node:util");
  const { execFile } = cp, execute = promisify(execFile);
  cp.execFile = Object.assign((...args) => execFile(...args), {
    /** 其他助手命令保留真实子进程及标准输入通道。 */
    [promisify.custom](exe, args, ...rest) {
      // 只替换测试实例的显示器报告，录制仍走助手合成入口。
      if ((hdr || mapped) && args?.[0] === "adapter") {
        const job = execute(exe, args, ...rest);
        return Object.assign(job.then(r => ({ ...r, stdout: r.stdout.replace(/^white .+$/m, unavailable ? "white 0.000" : "white 2.000") })), { child: job.child });
      }
      if (args?.[0] !== "copy" || path.basename(exe) !== "recorder.exe") return execute(exe, args, ...rest);
      assert(fs.existsSync(args[1]));
      copiedVideo = args[1];
      return Promise.resolve({ stdout: "", stderr: "" });
    },
  });
}
// 仅在测试进程用助手的合成源替代真实设备，避免自动化测试录入现场声音。
if (fixture || direct) {
  // 初始化失败直接返回给验收脚本，避免 Electron 弹出阻塞对话框。
  process.on("uncaughtException", error => { console.error(error); app.exit(1); });
  // 测试进程不占用桌面快捷键或显示真实托盘。
  const electron = require("electron"), shortcuts = new Set();
  electron.globalShortcut.register = key => !shortcuts.has(key) && !!shortcuts.add(key);
  electron.globalShortcut.isRegistered = key => shortcuts.has(key);
  electron.globalShortcut.unregister = key => shortcuts.delete(key);
  const Module = require("node:module"), load = Module._load;
  const isolated = Object.create(electron, { Tray: { value: class {
    setToolTip() {}
    setContextMenu() {}
    isDestroyed() { return false; }
    displayBalloon() {}
    destroy() {}
  }}});
  // 只替换录屏会话加载的托盘，不修改 Electron 的只读导出。
  Module._load = function (name, parent, ...args) {
    if (name === "electron" && parent?.filename === path.join(root, "dist/electron/recording/session.js")) return isolated;
    return load.call(this, name, parent, ...args);
  };
}
if (fixture || direct || visual) {
  const cp = require("node:child_process"),
    spawn = cp.spawn;
  cp.spawn = (exe, args, opts) => {
    if (args?.[0] === "meter") {
      const { PassThrough } = require("node:stream");
      const proc = Object.assign(new (require("node:events").EventEmitter)(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill() {
          this.stdout.end();
        },
      });
      proc.stdout.write("levels 5 0 5\n");
      return proc;
    }
    if (args?.[0] === "record") assert(!process.argv.includes("--lock-start"));
    if (visual || args?.[0] !== "record") return spawn(exe, args, opts);
    if (process.argv.includes("--cleanup-failure")) {
      const unlink = fs.promises.unlink;
      fs.promises.unlink = async file => {
        if (path.dirname(file) === opts.cwd && ["part.mp4", "part.mp4.undo", "pending", "tracks.mp4.undo"].includes(path.basename(file)))
          throw Error("busy");
        return unlink(file);
      };
    }
    ++launches;
    const child = spawn(exe, ["test"], opts);
    const round = launches, write = child.stdin.write.bind(child.stdin);
    let configured = false, pauseSent = false;
    // 只改测试源和故障输入。录制状态、命令应答和退出均由原生助手产生。
    child.stdin.write = (data, ...args) => {
      const cfg = JSON.parse(data);
      if (!configured) {
        configured = true;
        if (earlyLost || ((retryStart || latePacket) && round === 1) || stall)
          Object.assign(cfg, { controlled: true, paced: true, seconds: 60, waitTarget: earlyLost && round === 1 });
        if ((emptyMux && round === 1) || (retryStart && round === 2)) Object.assign(cfg, { pid: process.pid, birth: "0" });
        if (muxTimeline && round === 1) cfg.badFirstPacket = true;
        if (latePacket && round === 2) cfg.shiftFirst = true;
        if (diskQuery) Object.assign(cfg, { controlled: true, seconds: 600 });
        if (process.argv.includes("--preferences")) {
          const { globalShortcut } = require("electron");
          assert(globalShortcut.isRegistered("F7") && globalShortcut.isRegistered("F8"));
          assert(!globalShortcut.isRegistered("Ctrl+Alt+F10"));
          assert.equal(cfg.fps, 30);
          assert.equal(cfg.gains[2], -1);
          assert.equal(cfg.color, 0);
        }
        cfg.cueTest = fixture;
        cfg.audioFault = remux;
        return write(JSON.stringify(cfg) + "\n", ...args);
      }
      if (cfg.op === "pause") pauseSent = true;
      if (stall && held && (!process.argv.includes("--pause-stall") || pauseSent) && (blocked || cfg.op === "ping")) {
        // 分两次交付命令，让真实助手阻塞在读取中，直到看门狗发出停止。
        if (cfg.op === "stop") return write("}\n" + data, ...args);
        if (blocked) return true;
        blocked = true;
        return write('{"op":"ping"', ...args);
      }
      return write(data, ...args);
    };
    if (earlyLost || stall || retryStart || latePacket || diskQuery) queueMicrotask(() => {
      const lines = require("node:readline").createInterface({ input: child.stdout });
      lines.on("line", line => {
        if (line === "targetReady") speaker.send("exit");
        if (line.startsWith("time ") && Number(line.split(" ")[1]) >= 2000) held = true;
        if (diskQuery && !longReady && line.startsWith("time ") && Number(line.split(" ")[1]) >= 190000) {
          longReady = true;
        }
      });
    });
    if (earlyLost && round === 1) child.once("close", () => { scansBeforeClose = scans.length; });
    if (diskQuery) child.once("close", () => {
      fs.promises.statfs = async () => { throw Error("disk unavailable"); };
    });
    // 显式指定候选时核对实际编码器，避免回退成默认档仍然报通过。
    const expected = process.argv.find((arg) => arg.startsWith("--expect-encoder="))?.slice(17);
    if (expected) {
      let log = "";
      // 主进程接好事件流后再旁听，避免提前消费注入的键鼠事件。
      queueMicrotask(() => child.stdout.on("data", (chunk) => { log += chunk; }));
      child.once("close", () => {
        assert(log.includes(expected), "助手未采用预期编码器");
        console.log("verified", expected);
      });
    }
    if (badMix || badStem) child.once("close", () => {
      // 仅修改合成片音轨的时长表，保留实际编码包和视频。
      const file = path.join(opts.cwd, badMix ? "part.mp4" : "tracks.mp4");
      const data = fs.readFileSync(file);
      for (let i = data.indexOf("tfhd"); i >= 0; i = data.indexOf("tfhd", i + 4)) {
        if (data.readUInt32BE(i + 8) !== 2) continue;
        const run = data.indexOf("trun", i);
        for (let j = 0; j < data.readUInt32BE(run + 8); j++) data.writeUInt32BE(512, run + 16 + j * 16);
      }
      fs.writeFileSync(file, data);
    });
    return child;
  };
}
app.setPath("userData", dir);
app.setPath("videos", dir);
protocol.registerSchemesAsPrivileged([
  {
    scheme: "cfmovie",
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);
ipcMain.handle("i18n.getLocale", () => "zh");
const stall = process.argv.includes("--stall");
const remux = process.argv.includes("--remux");
const restartFailure = process.argv.includes("--restart-failure");
const restartStartFailure = process.argv.includes("--restart-start-failure");
if (crash || remux || restartFailure || restartStartFailure) {
  const cp = require("node:child_process"),
    spawn = cp.spawn;
  cp.spawn = (exe, args, opts) => {
    const p = spawn(exe, args, opts);
    // 只中断第二次启动，验证旧片在新段真正开始前仍可恢复。
    if (restartStartFailure && args?.[0] === "record" && recorder) p.kill();
    if (args?.[0] === "record") recorder = p;
    // 保留真实分片，模拟助手收尾后以非零退出码结束。
    if (restartFailure && args?.[0] === "record") {
      const emit = p.emit;
      p.emit = function (event, ...values) {
        if (event === "close") values[0] = 1;
        return emit.call(this, event, ...values);
      };
    }
    // 注入可跳过的未知扩展块，强制走系统另存路径。
    if (remux && args?.[0] === "record")
      p.once("close", () => {
        if (remuxLow) fs.promises.statfs = async () => ({ bavail: 0, bsize: 4096 });
        fs.appendFileSync(path.join(opts.cwd, "part.mp4"), Buffer.from("0000000878787878", "hex"));
      });
    return p;
  };
}
const sleep = (n) => new Promise((r) => setTimeout(r, n));
const conflict = process.argv.includes("--conflict");
let restoreBar;
if (conflict) {
  const { Menu } = require("electron");
  const build = Menu.buildFromTemplate;
  // 调用真实托盘菜单回调，避免操作用户桌面上的其他托盘图标。
  Menu.buildFromTemplate = function (items) {
    const item = items.find(i => /恢复浮条|Restore toolbar/.test(i.label));
    if (item && item.enabled !== false) restoreBar = item.click;
    return build.call(this, items);
  };
  // 只让测试窗口的排除验证失败，复用真实停止键注册逻辑。
  BrowserWindow.prototype.setContentProtection = () => {};
}
setTimeout(
  () => {
    console.error("timeout");
    app.exit(2);
  },
  full || visual || diskQuery ? 60000 : 30000,
);
app
  .whenReady()
  .then(async () => {
    if (retryProfile) {
      const { recoverRecordings } = require(path.join(root, "dist/electron/recording/session"));
      const [id] = fs.readdirSync(path.join(dir, "recording-pending"));
      const cwd = path.join(dir, ".CodexFlow", id);
      assert((await recoverRecordings())[0]?.message.includes("CodexFlow-recovered-"));
      assert.equal((await recoverRecordings()).length, 0);
      assert(fs.existsSync(path.join(cwd, "part.mp4")));
      assert(!fs.existsSync(path.join(cwd, "pending")));
      console.log("PASS recovery after actual exit");
      app.exit(0);
      return;
    }
    if (process.argv.includes("--speaker")) {
      const sound = new BrowserWindow({
        width: 100,
        height: 80,
        frame: false,
        webPreferences: { backgroundThrottling: false },
      });
      sound.showInactive();
      await sound.loadURL("data:text/html,Test");
      if (process.argv.includes("--silent-target")) {
        assert(sound.isVisible());
        process.on("message", message => { if (message === "exit") app.exit(0); });
        console.log("playing");
        return;
      }
      await sound.webContents.executeJavaScript(
        "window.a=new AudioContext();const o=a.createOscillator(),g=a.createGain();o.frequency.value=880;g.gain.value=.012;o.connect(g).connect(a.destination);o.start();a.resume()",
        true,
      );
      console.log("playing");
      return;
    }
    if (loss || earlyLost) {
      speaker = require("node:child_process").spawn(process.execPath, [__filename, "--speaker", "--user-data-dir=" + path.join(dir, "speaker"), ...(earlyLost ? ["--silent-target"] : [])],
        earlyLost ? { stdio: ["ignore", "pipe", "pipe", "ipc"] } : {});
      process.on("exit", () => {
        if (speaker.exitCode === null && !speaker.killed) speaker.kill();
      });
      speaker.stderr.pipe(process.stderr);
      for await (const line of require("node:readline").createInterface({ input: speaker.stdout }))
        if (line === "playing") break;
      console.log("target ready");
    }
    if (fixture && process.argv.includes("--recover-fixture")) {
      const registry = path.join(dir, "recording-pending");
      fs.mkdirSync(registry);
      const { recoverRecordings } = require(path.join(root, "dist/electron/recording/session"));
      const { finalize } = require(path.join(root, "dist/electron/recording/indexer"));
      for (const stage of ["copy", "index", "published", "unlink", "remux", "remuxPartial", "remuxFull", "empty", "header"]) {
        const id = require("node:crypto").randomUUID();
        const cwd = path.join(dir, ".CodexFlow", id), temp = path.join(cwd, "recover-" + id + ".mp4");
        const dest = path.join(dir, "CodexFlow-recovered-" + id + ".mp4");
        fs.mkdirSync(cwd, { recursive: true });
        fs.writeFileSync(path.join(registry, id), dir);
        fs.writeFileSync(path.join(cwd, "pending"), "0");
        require("node:child_process").execFileSync(path.join(root, "dist/electron/recorder.exe"), ["test"], {
          cwd, windowsHide: true, timeout: 6000,
          input: JSON.stringify({ x: 0, y: 0, w: 640, h: 360, fps: 60, gains: [-1, -1, -1] }) + "\n",
        });
        const original = path.join(cwd, "part.mp4"), raw = fs.readFileSync(original);
        if (stage === "empty" || stage === "header") {
          fs.writeFileSync(original, raw.subarray(0, stage === "empty" ? 0 : raw.indexOf("moof") - 4));
          assert.equal((await recoverRecordings()).length, 0);
          assert(!fs.existsSync(cwd) && !fs.readdirSync(registry).length);
          continue;
        }
        if (stage.startsWith("remux")) {
          fs.appendFileSync(original, Buffer.from("0000000878787878", "hex"));
          fs.writeFileSync(path.join(cwd, "remux.json"), JSON.stringify({ fps: 60, expected: 1, frames: 180, elapsed: 3000 }));
          require("node:child_process").execFileSync(path.join(root, "dist/electron/recorder.exe"), ["remux", "60"],
            { cwd, windowsHide: true, timeout: 10000 });
          if (stage === "remuxPartial") fs.truncateSync(path.join(cwd, "converted.mp4"), 1024);
          if (stage === "remuxFull") {
            fs.unlinkSync(path.join(cwd, "remux.json"));
            fs.writeFileSync(path.join(cwd, "pending"), '0\n{"fps":60,"expected":1,"elapsed":0}');
          }
          const notices = await recoverRecordings();
          assert(notices[0]?.message.includes(dest) && fs.existsSync(dest));
          assert.equal((await recoverRecordings()).length, 0);
          assert(!fs.readdirSync(registry).length);
          for (const name of ["retry.mp4", "pending", "remux.json", "converted.mp4"]) assert(!fs.existsSync(path.join(cwd, name)));
          assert(fs.readFileSync(original).subarray(0, raw.length).equals(raw));
          continue;
        }
        fs.writeFileSync(temp, stage === "copy" ? raw.subarray(0, 1024) : raw);
        if (stage !== "copy") finalize(temp);
        if (stage === "published") fs.linkSync(temp, dest);
        if (stage === "unlink") {
          const unlink = fs.promises.unlink;
          try {
            fs.promises.unlink = async file => {
              if (file === path.join(registry, id)) throw Error("busy");
              return unlink(file);
            };
            await recoverRecordings();
            assert(fs.existsSync(temp) && fs.existsSync(dest));
          } finally { fs.promises.unlink = unlink; }
        }
        const notices = await recoverRecordings();
        assert(notices[0]?.message.includes(dest) && fs.existsSync(dest));
        assert(!fs.readdirSync(registry).length && !fs.readdirSync(cwd).some(n => n.startsWith("recover-")));
        assert(fs.readFileSync(original).equals(raw));
      }
      clean();
      console.log("PASS recovery interruptions");
      app.exit(0);
      return;
    }
    if (process.argv.includes("--recover")) {
      // 只终止本次测试创建的子进程，随后使用它留下的临时登记目录启动恢复。
      const child = require("node:child_process").spawn(process.execPath, [__filename, "--orphan"], {
        windowsHide: true,
      });
      const lines = require("node:readline").createInterface({ input: child.stdout });
      child.stderr.pipe(process.stderr);
      let profile;
      for await (const line of lines) {
        if (!line.startsWith("pending=")) continue;
        profile = line.slice(8);
        child.kill();
        break;
      }
      assert(
        profile && path.dirname(profile) === path.dirname(dir) && /^cf-recording-\w+$/.test(path.basename(profile)),
      );
      const registry = path.join(profile, "recording-pending");
      const [id] = fs.readdirSync(registry);
      const data = path.join(profile, ".CodexFlow", id);
      for (let i = 0; i < 100 && fs.existsSync(path.join(data, "active")); i++) await sleep(100);
      assert(!fs.existsSync(path.join(data, "active")));
      app.setPath("userData", profile);
      const notices = await require(path.join(root, "dist/electron/recording/session")).recoverRecordings();
      assert(fs.existsSync(path.join(data, "part.mp4")) && !fs.readdirSync(registry).length);
      const recovered = path.join(profile, "CodexFlow-recovered-" + id + ".mp4");
      assert.equal(notices.length, 1);
      assert(notices[0].message.includes(recovered) && notices[0].message.includes(path.join(data, "part.mp4")));
      const { Input, MP4, FilePathSource } = require("mediabunny");
      const movie = new Input({ formats: [MP4], source: new FilePathSource(recovered) });
      const duration = await movie.computeDuration();
      movie.dispose();
      assert(duration >= 2);
      fs.unlinkSync(recovered);
      fs.unlinkSync(path.join(data, "part.mp4"));
      console.log("PASS recovered seconds", duration);
      app.exit(0);
      return;
    }
    const primary = screen.getPrimaryDisplay(),
      displays = screen.getAllDisplays();
    const display = process.argv.includes("--secondary") ? displays.find((d) => d.id !== primary.id) : primary;
    assert(display, "missing display");
    const back = new BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: visual ? 1600 : 800,
      height: visual ? 940 : 600,
      frame: false,
      alwaysOnTop: true,
      backgroundColor: "#116699",
      // 隐藏浮条或被准备页盖住时，测试底图仍需按原频率变化。
      webPreferences: { backgroundThrottling: false },
    });
    await back.loadURL(
      'data:text/html,<body style="background:%23116699;color:white"><h1>Recorder test</h1><script>setInterval(()=>document.title=document.querySelector("h1").innerText=String(performance.now()),40)</script>',
    );
    if (cross) {
      const right = displays.find(d => d.bounds.x === primary.bounds.width && d.bounds.y === 0);
      assert(right && right.scaleFactor === primary.scaleFactor, "跨屏用例需要主屏右侧有顶部对齐且同缩放的屏幕");
      back.setBounds({ x: primary.bounds.width - 380, y: 0, width: 800, height: 600 });
      assert.equal(back.getBounds().x, primary.bounds.width - 380);
      // 接缝右侧固定为绿色，左侧继续播放动态底图。
      await back.webContents.executeJavaScript('document.body.style.backgroundImage="linear-gradient(to right, transparent 380px, #00ee40 380px)"');
    }
    const editor = new BrowserWindow({ show: false, webPreferences: full ? { preload: path.join(root, "dist/electron/preload.js") } : {} });
    await editor.loadFile(path.join(root, "web/dist/capture.html"));
    const { openDesktop } = require(path.join(root, "dist/electron/desktop"));
    const { DEFAULT_CAPTURE } = require(path.join(root, "dist/electron/captureSettings"));
    // 恢复测试只需要本进程留下的真实录制分片，直接进入准备页，避免跨进程窗口抢焦点。
    const isolated = visual || process.argv.includes("--orphan") || fixture || direct;
    const result = isolated ? null : openDesktop(
      editor,
      { full: { x: 0, y: 0, w: 800, h: 600 }, units: [], settings: DEFAULT_CAPTURE },
      () => {
        throw Error("image");
      },
      () => {},
    );
    /** 等待窗口真正可用。 */
    async function find(query) {
      for (let i = 0; i < 100; i++) {
        const w = BrowserWindow.getAllWindows().find((w) => w.isVisible() && w.webContents.getURL().includes(query));
        if (w) return w;
        await sleep(60);
      }
      throw Error(query);
    }
    let win;
    const js = (s) => win.webContents.executeJavaScript(s);
    const body = () => js("document.body.innerText");
    if (isolated) {
      const { prepareRecording } = require(path.join(root, "dist/electron/recording/session"));
      const { x, y } = screen.dipToScreenPoint(display.bounds), scale = display.scaleFactor;
      const monitor = { x, y, w: visual ? 1600 : Math.round(display.bounds.width * scale), h: visual ? 940 : Math.round(display.bounds.height * scale) };
      const box = visual ? { x: x + 432, y: y + 132, w: 800, h: 508 }
        : { x: x + Math.round(100 * scale), y: y + Math.round(100 * scale), w: Math.round(440 * scale), h: Math.round(280 * scale) };
      await prepareRecording(editor, [monitor], box, [], () => { starts++; }, editor);
      win = await find("recording=1");
    } else {
      const shot = await find("desktopCapture=1");
      shot.focus();
      await sleep(250);
      const origin = back.getBounds();
      const screens = displays.map((d) => screen.dipToScreenPoint(d.bounds)),
        offset = screen.dipToScreenPoint(origin),
        scale = await shot.webContents.executeJavaScript("devicePixelRatio");
      const project = (a, n) =>
        Math.round((offset[a] - Math.min(...screens.map((s) => s[a])) + n * display.scaleFactor) / scale);
      const input = (e) =>
        shot.webContents.sendInputEvent(
          e.type.startsWith("mouse") ? { ...e, x: project("x", e.x), y: project("y", e.y) } : e,
        );
      // 测试窗覆盖整个桌面，隔离现场滚轮及跨屏指针移动，避免干扰选区拖动。
      await shot.webContents.executeJavaScript(
        `document.addEventListener("wheel", e => e.stopImmediatePropagation(), true);
        for (const type of ["pointerdown", "pointermove", "pointerup"]) {
          document.addEventListener(type, e => {
            if (e.target.closest("[data-capture-tools]")) return;
            const start = Math.abs(e.clientX - ${project("x", 100)}) <= 1 && Math.abs(e.clientY - ${project("y", 100)}) <= 1;
            const end = Math.abs(e.clientX - ${project("x", 540)}) <= 1 && Math.abs(e.clientY - ${project("y", 380)}) <= 1;
            if (!start && !end) e.stopImmediatePropagation();
          }, true);
        }`,
      );
      // 起点和终点各等一次绘制，避免繁忙时模拟拖动被合并成整屏单击。
      for (const [type, x, y] of [
        ["mouseMove", 100, 100],
        ["mouseDown", 100, 100],
        ["mouseMove", 540, 380],
        ["mouseUp", 540, 380],
      ]) {
        input({ type, x, y, button: "left", clickCount: 1, modifiers: type === "mouseMove" && x === 540 ? ["leftButtonDown"] : [] });
        if (type === "mouseMove") await shot.webContents.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => resolve(true)))");
      }
      await sleep(250);
      assert(await shot.webContents.executeJavaScript('!!document.querySelector("[data-capture-tools]")'));
      /** 按屏幕内实际命中的按钮派发鼠标，避免直接调用点击回调绕过遮挡。 */
      async function pressButton(window, title) {
        const point = await window.webContents.executeJavaScript(
          `(() => {
            const button = [...document.querySelectorAll("button")].find(b => b.title === ${JSON.stringify(title)});
            const r = button.getBoundingClientRect();
            const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
            return button.contains(document.elementFromPoint(x,y)) && { x, y };
          })()`,
        );
        assert(point, title);
        for (const type of ["mouseMove", "mouseDown", "mouseUp"])
          window.webContents.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
      }
      await pressButton(shot, "录屏  G");
      win = await find("recording=1");
      await control("back");
      assert(win.isVisible() && win.isAlwaysOnTop() && !win.isContentProtected());
      if (full) {
        await press("size");
        await press("full");
      }
      await press("back");
      await sleep(400);
      assert(shot.isVisible());
      const corners = await shot.webContents.executeJavaScript(
        '[0,4].flatMap(i=>{const r=document.querySelectorAll("[data-capture-handle]")[i].getBoundingClientRect();return [Math.round(r.x+r.width/2), Math.round(r.y+r.height/2)]})',
      );
      assert.deepEqual(corners, full
        ? [project("x", 0), project("y", 0), project("x", display.size.width), project("y", display.size.height)]
        : [project("x", 100), project("y", 100), project("x", 540), project("y", 380)]);
      input({ type: "keyDown", keyCode: "G" });
      win = await find("recording=1");
    }
    /** 等待状态更新，失败时只显示所缺的控件。 */
    async function wait(str) {
      for (let i = 0; i < 60; i++) {
        if ((await body()).includes(str)) return;
        await sleep(100);
      }
      throw Error(str + " " + (await body()).match(/收尾失败|操作失败|指定应用已退出|音视频时间不连续|可用空间不足|录制中断/g));
    }
    /** 以状态和语义控件等待真实加载，兼容只有图标的按钮。 */
    async function control(id, state = "") {
      const selector = '[data-rec="' + id + '"]' + (state ? '[data-phase="' + state + '"]' : '');
      for (let i = 0; i < 160; i++) {
        if (await js(`!!document.querySelector('${selector}:not(:disabled)')`)) return selector;
        await sleep(60);
      }
      throw Error("missing " + selector + " " + await js('Array.from(document.querySelectorAll("[data-rec]"),e=>e.dataset.rec).join(",")'));
    }
    /** 首选鼠标命中检查。后台和被保护窗口用相同按钮的原生点击。 */
    async function press(id) {
      const selector = await control(id);
      const point = await js(`(() => {
        const button=document.querySelector('${selector}');
        if (button.dataset.rec.startsWith("remove-cue-")) button.previousElementSibling.focus();
        button.scrollIntoView({block:"nearest",inline:"nearest"});
        const r=button.getBoundingClientRect(), x=Math.round(r.left+r.width/2), y=Math.round(r.top+r.height/2);
        return button.contains(document.elementFromPoint(x,y)) && { x,y };
      })()`);
      assert(point, "控件被遮挡 " + id);
      if (!win.isFocused() || !win.isVisible()) {
        await js(`document.querySelector('${selector}').click()`);
      } else {
        for (const type of ["mouseMove", "mouseDown", "mouseUp"])
          win.webContents.sendInputEvent({ type, ...point, button: "left", clickCount: 1 });
      }
      await sleep(45);
    }
    /** 通过原生输入事件提交剪辑点和分轨音量。 */
    async function adjust(id, value) {
      const selector = await control(id);
      await js(`(() => {const el=document.querySelector('${selector}');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,${value});
        el.dispatchEvent(new Event("input",{bubbles:true}));})()`);
    }
    let stopBounds;
    /** 直接查询 Windows 会把点击交给谁，不移动鼠标，也不绕过系统投递给渲染页。 */
    async function checkHitTargets(card = false) {
      const ids = card ? ["edit", "desktop"] : ["pause", "stop", "frame"];
      if (loss && !card) ids.push("select");
      const points = await js(`${JSON.stringify(ids)}.map(id => {
        if (id === "desktop") return [200, 200]; // 左上角 800×600 测试底图内。
        const r = document.querySelector(id === "select" ? "select" : "[data-rec=" + id + "]").getBoundingClientRect();
        return [r.x + r.width * (id === "frame" ? .11 : .5), r.y + r.height * (id === "frame" ? .18 : .5)];
      })`);
      const origin = screen.dipToScreenPoint(display.bounds);
      const args = points.map(([x,y]) => [origin.x + Math.round(x * display.scaleFactor), origin.y + Math.round(y * display.scaleFactor)]);
      const script = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class HitTest {
  [DllImport("user32")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("user32")] public static extern IntPtr WindowFromPoint(long point);
  [DllImport("user32")] public static extern IntPtr GetAncestor(IntPtr window, int flag);
  [DllImport("user32")] static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
  // WM_MOUSEACTIVATE 查询左键按下时，窗口会保留点击还是吞掉点击。
  public static long Activation(IntPtr window) {
    return SendMessage(window, 0x21, window, (IntPtr)((0x201 << 16) | 1)).ToInt64();
  }
  // 物理坐标打包为两个有符号整数，兼容负坐标副屏。
  public static long Root(int x, int y) { return GetAncestor(WindowFromPoint(((long)y << 32) | (uint)x), 2).ToInt64(); }
}
'@
[void][HitTest]::SetThreadDpiAwarenessContext(-4)
[HitTest]::Activation(${win.getNativeWindowHandle().readUInt32LE()})
${args.map(([x,y]) => '[HitTest]::Root(' + x + ',' + y + ')').join('\n')}`;
      const { stdout } = await require("node:util").promisify(require("node:child_process").execFile)(
        "powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
        { windowsHide: true, timeout: 5000 });
      const expected = ids.map(id => (id === "frame" || id === "desktop" ? back : win).getNativeWindowHandle().readUInt32LE());
      const [activation, ...targets] = stdout.trim().split(/\s+/).map(Number);
      assert([1, 3].includes(activation), "窗口吞掉鼠标按下消息，WM_MOUSEACTIVATE=" + activation);
      assert.deepEqual(targets, expected, "浮条按钮必须可点，标注下方必须穿透");
      console.log("native hit targets passed");
    }
    await control("back");
    back.setAlwaysOnTop(true, "screen-saver");
    back.moveTop();
    win.moveTop();
    if (visual) {
      await require("./visual.cjs").capture({ win, back, js, control, press, sleep });
      win.destroy();
      await sleep(150);
      clean();
      console.log("PASS visual");
      app.exit(0);
      return;
    }
    await back.webContents.executeJavaScript(
      'setInterval(()=>document.body.style.backgroundColor="rgb("+Math.floor((performance.now()%1000)/5)+",110,170)",40);true',
    );
    if (full) {
      back.setFullScreen(true);
      await sleep(500);
      assert.deepEqual(back.getBounds(), display.bounds);
      win.moveTop();
      await sleep(150);
    }
    await press("settings");
    if (fixture && process.argv.includes("--preferences")) {
      await press("fps-30");
      await press("delay-3");
      await press("hdr");
      await press("settings");
      await press("system");
      await press("system-panel");
      await press("sys-toggle");
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).capture.recording.system, false);
      await press("sys-toggle");
      await press("system-panel");
      await press("mic");
      const stored = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).capture.recording;
      assert.equal(stored.microphone, false);
      assert.equal(stored.system, true);
      assert.equal(stored.fps, 30);
      assert.equal(stored.delay, 3);
      assert.equal(stored.output, "hdr");
      const { getSettings, updateSettings } = require(path.join(root, "dist/electron/settings"));
      const capture = getSettings().capture;
      updateSettings({ capture: { ...capture, shortcuts: { ...capture.shortcuts, pause: "F7", stop: "F8" } } });
      win.destroy();
      const { prepareRecording } = require(path.join(root, "dist/electron/recording/session"));
      const { x, y } = screen.dipToScreenPoint(display.bounds);
      const area = { x, y, w: 640, h: 360 };
      await prepareRecording(editor, [area], area, [], () => { starts++; }, editor);
      win = await find("recording=1");
      await control("start");
      assert.equal(await js('document.querySelector("[data-rec=mic]").getAttribute("aria-pressed")'), "false");
      assert.equal(await js('document.querySelector("[data-rec=system]").getAttribute("aria-pressed")'), "true");
      await press("start");
      if (await js('!!document.querySelector("dialog[open] [data-rec=choose-show]")')) await press("choose-show");
      await control("cancel-delay");
      await control("card");
      await js('new Promise(resolve => {const v = document.querySelector("video"); if (v.readyState) resolve(true); else v.onloadedmetadata = () => resolve(true)})');
      assert.equal(await js('document.querySelector("video").videoWidth'), 640);
      win.destroy();
      clean();
      const { globalShortcut } = require("electron");
      assert(!globalShortcut.isRegistered("F7") && !globalShortcut.isRegistered("F8"));
      console.log("PASS panel preferences and SDR fallback");
      app.exit(0);
      return;
    }
    if (hdr) await press("hdr");
    if (unavailable) {
      // 普通屏幕按 SDR 开录，保留 HDR 偏好以便重新检查屏幕时恢复。
      await wait("本次按普通方式录制");
      await control("start");
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).capture.recording.output, "hdr");
      unavailable = false;
      const list = screen.getAllDisplays;
      screen.getAllDisplays = () => displays.map(d => ({ ...d, id: d.id + 1 }));
      screen.emit("display-metrics-changed", {}, display, ["bounds"]);
      await wait("屏幕已变化");
      screen.getAllDisplays = list;
      screen.emit("display-metrics-changed", {}, display, ["colorSpace"]);
      await control("start");
      const stat = fs.promises.statfs;
      fs.promises.statfs = async () => ({ bavail: 400, bsize: 1048576 });
      screen.emit("display-metrics-changed", {}, display, ["colorSpace"]);
      await control("retry-mode");
      fs.promises.statfs = stat;
      await press("retry-mode");
      await control("start");
      if (!await js('!!document.querySelector("[data-rec=draw]")')) await press("settings");
    }
    if (remote || conflict) {
      await js('(()=>{const el=document.querySelector("[data-rec=remote]");el.value="' + (remote ? "show" : "hide") + '";el.dispatchEvent(new Event("change",{bubbles:true}))})()');
    }
    await press("draw");
    await press("mark-mask");
    win.focus();
    await sleep(100);
    const frame = await js('document.querySelector("[data-rec=frame]").getBoundingClientRect().toJSON()');
    const startX = cross ? primary.bounds.width - 380 : 0;
    assert(
      full
        ? frame.y === 0 && frame.height === display.bounds.height
        // 混合缩放下两个端点各自取整，分别核对四条边，避免误差叠加。
        : Math.abs(frame.x - startX - 100) <= 1 && Math.abs(frame.y - 100) <= 1 &&
          Math.abs(frame.right - startX - 540) <= 1 && Math.abs(frame.bottom - 380) <= 1,
      JSON.stringify({ frame, origin: back.getBounds(), actual: win.getBounds() }),
    );
    for (const [type, x, y] of [
      ["mouseDown", 25, full ? 44 : 25],
      ["mouseMove", 85, 85],
      ["mouseUp", 85, 85],
    ]) {
      win.webContents.sendInputEvent({
        type,
        x: Math.round(frame.left + (x * frame.width) / 440),
        y: Math.round(frame.top + (y * frame.height) / 280),
        button: "left",
        clickCount: 1,
        modifiers: type === "mouseMove" ? ["leftButtonDown"] : [],
      });
    }
    await sleep(200);
    assert(
      await js(
        'Array.from(document.querySelectorAll("svg[viewBox] rect[fill=black]")).some(r=>{const b=r.getBBox(),v=r.ownerSVGElement.viewBox.baseVal;return b.x<v.width*.11 && b.y<v.height*.18 && b.x+b.width>v.width*.11 && b.x+b.width<v.width*.25 && b.y+b.height>v.height*.18 && b.y+b.height<v.height*.35})',
      ),
    );
    await press("mark-done");
    if (process.argv.includes("--app-tone") || loss || dual || earlyLost) {
      await control("start");
      if (!earlyLost) await back.webContents.executeJavaScript(
        "window.a=new AudioContext();const o=a.createOscillator(),g=a.createGain();o.frequency.value=440;g.gain.value=.015;o.connect(g).connect(a.destination);o.start();a.resume()",
        true,
      );
      await press("system-panel");
      await press("app");
      await sleep(120);
      await js(
        '(()=>{const sel=document.querySelector("select[aria-label=指定应用]");sel.value="' +
          (speaker?.pid ?? process.pid) +
          '";sel.dispatchEvent(new Event("change",{bubbles:true}))})()',
      );
      if (dual) {
        await sleep(150);
        await press("sys-toggle");
      }
      if (loss || earlyLost)
        assert.equal(await js('document.querySelector("select[aria-label=指定应用]").value'), String(speaker.pid));
      await press("system-panel");
      if (earlyLost) await control("start");
    }
    if (direct) {
      await press("input-panel");
      await press("clicks");
      await press("direct");
      await press("input-panel");
      await press("start");
      await control("card");
      const folder = path.join(dir, ".CodexFlow");
      for (const item of fs.readdirSync(folder)) assert(!fs.existsSync(path.join(folder, item, "edit.json")));
    } else if (fixture) {
      await press("input");
      if (!earlyLost && !latePacket) await press("system");
      if (!latePacket) await press("mic");
      await sleep(250);
      if (process.argv.includes("--lock-start")) {
        const threads = require("node:worker_threads");
        threads.Worker = class extends threads.Worker {
          constructor(file, options) {
            super(file, options);
            if (options?.workerData?.id) this.once("message", () => require("electron").powerMonitor.emit("lock-screen"));
          }
        };
        await press("start");
        await wait("屏幕已变化");
        await control("start");
        assert.equal(fs.readdirSync(path.join(dir, "recording-pending")).length, 0);
        console.log("PASS lock during startup");
        win.destroy();
        clean();
        app.exit(0);
        return;
      }
      if (diskQuery || earlyLost) {
        const threads = require("node:worker_threads");
        threads.Worker = class extends threads.Worker {
          constructor(file, options) {
            super(file, options);
            const data = options?.workerData;
            const source = data?.recorderFile;
            if (source && fs.existsSync(path.join(path.dirname(source), "pending"))) scans.push(this);
          }
        };
      }
      if (firstRegister) {
        const open = fs.promises.open;
        for (const target of ["pending", "recording-pending"]) {
          let injected = false;
          // 实际独占创建后返回只读句柄，让第一次写入由系统拒绝。
          fs.promises.open = async (file, flags, ...options) => {
            const handle = await open(file, flags, ...options);
            if (flags !== "wx" || (target === "pending" ? path.basename(file) !== target : path.basename(path.dirname(file)) !== target)) return handle;
            await handle.close();
            injected = true;
            return open(file, "r");
          };
          await press("start");
          for (let i = 0; i < 100 && !injected; i++) await sleep(50);
          assert(injected);
          await wait("操作失败");
          await control("start");
          fs.promises.open = open;
          assert.deepEqual(fs.readdirSync(path.join(dir, "recording-pending")), []);
          assert.deepEqual(fs.readdirSync(path.join(dir, ".CodexFlow")), []);
        }
      }
      await press("start");
      if (remuxLow || muxTimeline || emptyMux || firstRegister) {
        if (remuxLow) {
          await wait("可用空间不足");
          fs.promises.statfs = statfs;
          const [id] = fs.readdirSync(path.join(dir, "recording-pending"));
          assert(fs.existsSync(path.join(dir, ".CodexFlow", id, "remux.json")));
          console.log("profile=" + path.basename(dir));
        } else {
          if (!firstRegister) {
            await wait(emptyMux ? "指定应用已退出" : "音视频时间不连续");
            assert.deepEqual(fs.readdirSync(path.join(dir, "recording-pending")), []);
            await press("start");
          }
          await control("card");
          assert.equal(fs.readdirSync(dir).filter(n => n.endsWith(".mp4")).length, 1);
          clean();
        }
        win.destroy();
        console.log("PASS initial failure and retry");
        app.exit(0);
        return;
      }
      if (latePacket) {
        await control("bar", "recording");
        for (let i = 0; i < 100 && !held; i++) await sleep(50);
        assert(held);
        const registry = path.join(dir, "recording-pending"), [prior] = fs.readdirSync(registry);
        await js('window.recorder.call("restart")');
        await wait("音视频时间不连续");
        assert.equal(starts, 2, "必须在第二段首次计时后失败");
        assert(fs.readdirSync(registry).includes(prior));
        const old = path.join(dir, ".CodexFlow", prior, "part.mp4");
        require("node:child_process").execFileSync(path.join(root, "dist/electron/recorder.exe"), ["verify-hdr", old],
          { windowsHide: true, timeout: 10000 });
        win.destroy();
        clean();
        console.log("PASS first encoded packet after timer");
        app.exit(0);
        return;
      }
      if (earlyLost) {
        await control("bar", "paused");
        await wait("指定应用已退出");
        await js('(()=>{const sel=document.querySelector("select[aria-label=指定应用]");sel.value="' + process.pid + '";sel.dispatchEvent(new Event("change",{bubbles:true}))})()');
        for (let i = 0; i < 80 && (await body()).includes("指定应用已退出"); i++) await sleep(50);
        assert(!(await body()).includes("指定应用已退出"));
        if (zeroAction) {
          assert.equal(starts, 0);
          const registry = path.join(dir, "recording-pending"), [prior] = fs.readdirSync(registry);
          await js('window.recorder.call("' + zeroAction + '")');
          if (zeroAction === "restart") {
            await control("bar", "recording");
            await sleep(1300);
            await js('window.recorder.call("stop")');
            await control("card");
            assert.equal(starts, 1);
          } else if (zeroAction === "stop") {
            await wait("未收到有效画面");
            await control("start");
          } else {
            for (let i = 0; i < 100 && !win.isDestroyed(); i++) await sleep(50);
            assert(win.isDestroyed());
          }
          assert(!fs.existsSync(path.join(dir, ".CodexFlow", prior)));
          assert.deepEqual(fs.readdirSync(registry), []);
          if (!win.isDestroyed()) win.destroy();
          clean();
          console.log("PASS zero frames", zeroAction);
          app.exit(0);
          return;
        }
        await js('window.recorder.call("pause")');
        await control("bar", "recording");
        for (let i = 0; i < 100 && !held; i++) await sleep(50);
        assert(held && starts === 1 && scans.length === 2);
        await js('window.recorder.call("pause")');
        await control("bar", "paused");
        await js('window.recorder.call("restart")');
        await control("bar", "recording");
        assert.equal(scansBeforeClose, 2);
        await sleep(1200);
        await js('window.recorder.call("pause")');
        await control("bar", "paused");
        await js('window.recorder.call("pause")');
        await control("bar", "recording");
        await sleep(1200);
        await js('window.recorder.call("stop")');
      }
      if (diskQuery || earlyLost) {
        if (diskQuery) {
          await control("bar", "recording");
          const [id] = fs.readdirSync(path.join(dir, "recording-pending"));
          const cwd = path.join(dir, ".CodexFlow", id);
          for (let i = 0; i < 380 && !longReady; i++) await sleep(100);
          assert(longReady);
          await js('window.recorder.call("pause")');
          await control("bar", "paused");
          for (let i = 0; i < 60 && !sawPages; i++) {
            await sleep(100);
            sawPages = longReady && fs.readdirSync(cwd).some(n => /^tracks[.]mp4[.].+[.]offsets$/.test(n));
          }
          assert(sawPages, "未观察到分轨落盘分页");
          await js('window.recorder.call("stop")');
          await wait("独立音轨写入失败");
          assert(!fs.readdirSync(cwd).some(n => /[.](sizes|offsets|runs|keys|progress)$/.test(n)));
        }
        await control("card");
        for (let i = 0; i < 50 && scans.some(s => s.threadId !== -1); i++) await sleep(50);
        assert.equal(scans.length, earlyLost ? 4 : 2);
        assert.deepEqual(fs.readdirSync(path.join(dir, "recording-pending")), []);
        assert(scans.every(s => s.threadId === -1));
        assert.equal(fs.readdirSync(dir).filter(n => n.endsWith(".mp4")).length, 1);
        win.destroy();
        clean();
        console.log(earlyLost ? "PASS early lost" : "PASS disk query");
        app.exit(0);
        return;
      }
      if (retryStart || process.argv.includes("--pause-stall")) {
        for (let i = 0; i < 100 && !held; i++) await sleep(50);
        assert(held);
        await js('window.recorder.call("pause")');
        await control("bar", "paused");
        if (retryStart) {
          const registry = path.join(dir, "recording-pending"), [prior] = fs.readdirSync(registry);
          await js('window.recorder.call("restart")');
          await wait("上一段已保留");
          assert.deepEqual(fs.readdirSync(registry), [prior]);
          await press("start");
          await control("card");
          assert.deepEqual(fs.readdirSync(registry), [prior]);
          assert(fs.statSync(path.join(dir, ".CodexFlow", prior, "part.mp4")).size > 0);
          win.destroy();
          clean();
          console.log("PASS retry after failed restart");
          app.exit(0);
          return;
        }
      }
      if (stall) {
        await sleep(9000);
        await control("card");
        await wait("编码或写入速度不足");
        win.destroy();
        clean();
        console.log("PASS stall");
        app.exit(0);
        return;
      }
      if (badMix || badStem) {
        await wait(badMix ? "已保留分片" : "独立音轨写入失败");
        if (badMix) await wait("音视频时间不连续");
        assert.equal(fs.readdirSync(dir).filter((a) => a.endsWith(".mp4")).length, Number(badStem));
        if (badMix) {
          const [id] = fs.readdirSync(path.join(dir, "recording-pending"));
          assert(fs.existsSync(path.join(dir, ".CodexFlow", id, "part.mp4")));
        } else {
          await press("edit");
          await control("play");
          assert(await js('!document.querySelector("[data-rec=audio-0]")'));
        }
        win.destroy();
        clean();
        console.log("PASS", badMix ? "bad mix retained" : "bad stem isolated");
        app.exit(0);
        return;
      }
      await control("card");
    } else {
      const rate = process.argv.find((arg) => /^--fps(15|30)$/.test(arg));
      if (rate) {
        await press("settings");
        await press("fps-" + rate.slice(5));
        await press("settings");
        await sleep(250);
      }
      if (conflict) {
        const { globalShortcut } = require("electron");
        assert(globalShortcut.register("Ctrl+Alt+F10", () => {}));
        await press("start");
        await wait("无法排除录屏浮条");
        assert.equal(fs.readdirSync(path.join(dir, "recording-pending")).length, 0);
        assert.equal(fs.readdirSync(path.join(dir, ".CodexFlow")).length, 0);
        globalShortcut.unregister("Ctrl+Alt+F10");
      }
      if (process.argv.includes("--restart") || restartFailure || restartStartFailure || process.argv.includes("--discard")) {
        await press("start");
        await control("bar", "recording");
        await sleep(600);
        await press("pause");
        await control("bar", "paused");
        await press("restart");
        await press("cancel-confirm");
        await control("bar", "paused");
        if (process.argv.includes("--discard")) {
          const closed = new Promise((resolve) => win.once("closed", resolve));
          await press("discard");
          await press("confirm");
          await closed;
          assert.equal(fs.readdirSync(path.join(dir, "recording-pending")).length, 0);
          assert.equal(fs.readdirSync(path.join(dir, ".CodexFlow")).length, 0);
          console.log("PASS discard");
          app.exit(0);
          return;
        }
        const registry = path.join(dir, "recording-pending");
        const [prior] = fs.readdirSync(registry);
        assert(prior);
        const mask = await js('document.querySelector("[data-rec=frame] rect[fill=black]").outerHTML');
        await press("draw");
        await press("mark-rect");
        for (const [type, offset] of [["mouseDown", 130], ["mouseMove", 190], ["mouseUp", 190]]) {
          win.webContents.sendInputEvent({ type, x: Math.round(frame.left + offset), y: Math.round(frame.top + offset),
            button: "left", clickCount: 1, modifiers: type === "mouseMove" ? ["leftButtonDown"] : [] });
          await sleep(60);
        }
        await press("mark-done");
        assert.equal(await js('document.querySelectorAll("[data-rec=frame] rect").length'), 2);
        await press("restart");
        await press("confirm");
        if (restartFailure) {
          await wait("录制中断");
          await control("card");
          assert.equal(fs.readdirSync(dir).filter((a) => a.endsWith(".mp4")).length, 1);
          win.destroy();
          clean();
          console.log("PASS restart failure preserved video");
          app.exit(0);
          return;
        }
        if (restartStartFailure) {
          await wait("上一段已保留");
          await control("start");
          assert(fs.existsSync(path.join(registry, prior)));
          assert(fs.existsSync(path.join(dir, ".CodexFlow", prior, "part.mp4.undo")));
          assert(fs.statSync(path.join(dir, ".CodexFlow", prior, "part.mp4")).size > 0);
          win.destroy();
          clean();
          console.log("PASS restart startup failure retained prior video");
          app.exit(0);
          return;
        }
        await control("bar", "recording");
        assert.equal(await js('document.querySelectorAll("[data-rec=frame] rect").length'), 1);
        assert.equal(await js('document.querySelector("[data-rec=frame] rect[fill=black]").outerHTML'), mask);
        assert.equal(fs.readdirSync(dir).filter((a) => a.endsWith(".mp4")).length, 0);
        for (let i = 0; i < 60 && fs.existsSync(path.join(registry, prior)); i++) await sleep(50);
        assert(!fs.existsSync(path.join(registry, prior)));
        assert.equal(fs.readdirSync(registry).length, 1);
      } else {
        await sleep(500);
        await press("start");
        if (full && !remote) {
          assert(await js('!!document.querySelector("dialog[open]")'));
          await js('document.querySelector("[name=remember]").click()');
          await press("choose-hide");
          assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).capture.recording.toolbar, "hide");
        }
      }
      await control("bar", "recording");
      if (!full) assert(await js('(()=>{const [f,b]=["frame","bar"].map(id=>document.querySelector("[data-rec="+id+"]").getBoundingClientRect());return b.bottom<=f.top || b.top>=f.bottom || b.right<=f.left || b.left>=f.right})()'));
      // 通过主窗口预加载桥发送指令，覆盖浮条在远程端不可见的操作路径。
      const main = code => editor.webContents.executeJavaScript(code);
      if (full) {
        await main('window.host.capture.onRecording(s=>window.statusBar=s);true');
        await sleep(150);
        assert.equal(await main('window.statusBar.paused'), false);
      }
      if (remote || (!full && !conflict)) assert(win.isVisible() && !win.isContentProtected());
      else assert(!win.isVisible() || win.isContentProtected());
      if (conflict) {
        assert(!win.isVisible());
        restoreBar();
        assert(win.isVisible() && !win.isContentProtected());
      }
      if (conflict) {
        await assert.rejects(js('window.recorder.call("gain",{i:99,gain:500})'));
        const second = require("node:child_process").spawnSync(path.join(root, "dist/electron/recorder.exe"), ["record"], {
          cwd: dir, input: "{}\n", windowsHide: true, timeout: 3000, encoding: "utf8",
        });
        assert.equal(second.status, 1);
        assert.match(second.stdout, /error busy/);
      }
      await sleep(1100);
      if (conflict || process.argv.includes("--secondary") || remote || (full && win.isVisible())) await checkHitTargets();
      // 浮条从启动态切换后按实测尺寸重新居中，采样稳定后的坐标。
      if (full) {
        stopBounds = await js('document.querySelector("[data-rec=stop]").getBoundingClientRect().toJSON()');
        assert(stopBounds.bottom <= display.workArea.y - display.bounds.y + display.workArea.height, "停止按钮被任务栏遮挡");
      }
      if (process.argv.includes("--ui-crash")) {
        // 覆盖指令上限、超限暂停和界面重载，确认新遮挡实际写入成片。
        await js(`(async () => {
          const {x,y,width,height} = document.querySelector('svg rect[fill=black]').getBBox();
          const first = {kind:'mask',x,y,u:x+width,v:y+height};
          const next = {kind:'mask',x:110,y:110,u:180,v:180};
          const marks = [first,...Array(4094).fill({kind:'pen',x:1,y:1,u:2,v:2})];
          await window.recorder.call('marks',marks);
          await window.recorder.call('marks',[...marks,next]);
          try { await window.recorder.call('marks',[...marks,next,next]); }
          catch (e) {
            if (!String(e).includes('markFailed')) throw e;
            return window.recorder.call('marks',[first,next]);
          }
          throw Error('accepted 4097 marks');
        })()`);
        await control("bar", "paused");
        await press("pause");
        await control("bar", "recording");
        const loaded = new Promise((r) => win.webContents.once("did-finish-load", r));
        win.webContents.forcefullyCrashRenderer();
        await loaded;
        await control("bar", "recording");
        assert.equal(await js('document.querySelectorAll("svg rect[fill=black]").length'), 2);
      }
      if (process.argv.includes("--copy-timing")) {
        const start = Date.now();
        await js('window.recorder.call("stop")');
        await control("card");
        const ready = Date.now();
        await js('window.recorder.call("copy")');
        const elapsed = Date.now() - start;
        const files = fs.readdirSync(dir).filter((name) => name.endsWith(".mp4"));
        assert.equal(files.length, 1);
        const target = path.join(dir, files[0]);
        require("node:child_process").execFileSync("powershell.exe", ["-NoProfile", "-STA", "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; $items=[Windows.Forms.Clipboard]::GetFileDropList(); " +
          "if ($items.Count -ne 1 -or $items[0] -cne $env:CF_COPY_TARGET) {exit 1}; [Windows.Forms.Clipboard]::Clear()",
        ], { windowsHide: true, timeout: 5000, env: { ...process.env, CF_COPY_TARGET: target } });
        console.log("PASS copy ms", ready - start, elapsed);
        win.destroy();
        clean();
        app.exit(0);
        return;
      }
      if (loss) {
        console.log("testing target exit");
        await press("more");
        await press("tray");
        assert(!win.isVisible());
        speaker.kill();
        await wait("指定应用已退出");
        await sleep(450);
        assert(win.isVisible());
        await checkHitTargets();
        await js('window.recorder.call("target",' + process.pid + ")");
        await sleep(200);
        assert(!(await body()).includes("指定应用已退出"));
      } else if (process.argv.includes("--close")) {
        await js('window.recorder.call("close")');
        await sleep(200);
        assert(await js('!!document.querySelector("[role=alertdialog]")'));
      } else if (full) await main('window.host.capture.recording("pause")');
      else await press("pause");
      await control("bar", "paused");
      await sleep(500);
      if (full) {
        assert.equal(await main('window.statusBar.paused'), true);
        if (restore) {
          await main('window.host.capture.recording("restore")');
          await sleep(150);
          assert(win.isVisible() && !win.isContentProtected());
        }
        await main('window.host.capture.recording("pause")');
      } else await press("pause");
      if (mute) {
        await js('window.recorder.call("gain",{i:1,gain:0})');
        await sleep(1000);
        await js('window.recorder.call("gain",{i:1,gain:100})');
        await sleep(1100);
      } else await sleep(2100);
      const stopped = Date.now();
      if (process.argv.includes("--orphan")) {
        console.log("pending=" + dir);
        await sleep(3000);
        throw Error("parent did not terminate child");
      }
      if (process.argv.includes("--low-space")) {
        // 只改变测试进程读到的磁盘余量，不填满用户磁盘。
        const stat = fs.promises.statfs;
        fs.promises.statfs = async (folder, ...options) =>
          folder === dir ? { bavail: 1, bsize: 4096 } : stat(folder, ...options);
        await wait("可用空间不足");
        fs.promises.statfs = stat;
      } else if (crash) recorder.kill();
      else if (process.argv.includes("--display")) screen.emit("display-removed", {}, display);
      else if (process.argv.includes("--lock")) require("electron").powerMonitor.emit("lock-screen");
      else if (conflict) await js('Promise.all([window.recorder.call("stop"), window.recorder.call("stop")])');
      else if (full) {
        if (!remote && !restore) assert(!win.isVisible() || win.isContentProtected());
        await main('window.host.capture.recording("stop")');
      }
      else await press("stop");
      await control("card");
      if (full) assert.equal(await main('window.statusBar'), null);
      console.log("stop-to-ready ms", Date.now() - stopped);
      if (loss) {
        await sleep(350);
        await press("card-more");
        await press("menu-copy");
        for (let i = 0; i < 40 && !copiedVideo; i++) await sleep(50);
        assert(copiedVideo);
        copiedVideo = undefined;
        await checkHitTargets(true);
        assert(await js('!!document.querySelector("[role=status]")'), "检查桌面穿透时复制提示应仍在显示");
      }
    }
    back.hide();
    assert(!win.isContentProtected());
    win.focus();
    assert.equal(await result, null);
    console.log("recorded", fs.readdirSync(dir).filter((a) => a.endsWith(".mp4")).length);
    await press("edit");
    await control("play");
    await js('(()=>{const v=document.querySelector("video");v.crossOrigin="anonymous";v.load()})()');
    await sleep(600);
    assert(await js('document.querySelector("video").readyState>=2'));
    const pixels = await js(
      '(()=>{const v=document.querySelector("video"),c=document.createElement("canvas");c.width=v.videoWidth;c.height=v.videoHeight;const ctx=c.getContext("2d");ctx.drawImage(v,0,0);return [.11,.75].map(x=>Array.from(ctx.getImageData(c.width*x,c.height*.18,1,1).data).slice(0,3))})()',
    );
    console.log("cover and outside", pixels);
    if (process.argv.includes("--ui-crash")) {
      const max = await js(`new Promise(resolve => {
        const v = document.querySelector('video'), ctx = document.createElement('canvas').getContext('2d');
        v.onseeked = () => {
          ctx.drawImage(v, 140, 140, 1, 1, 0, 0, 1, 1);
          resolve(Math.max(...ctx.getImageData(0, 0, 1, 1).data.slice(0,3)));
        };
        v.currentTime = v.duration - .3;
      })`);
      assert(max < 12, "live mask missing");
      console.log("marks 4095/4096 accepted, 4097 rejected, live mask max RGB", max);
    }
    if (full) {
      // 第一帧仍在启动中，等控制栏切换后再核对成片里的红色停止按钮。
      await js('new Promise(resolve=>{const v=document.querySelector("video");v.onseeked=()=>{v.muted=true;v.play();setTimeout(()=>{v.pause();resolve(true)},180)};v.currentTime=.6})');
      // 新浮条随选区停靠，仅采样当前停止按钮内的红色方块，不把边框和标注计入。
      const countStop = `(() => {
        const v=document.querySelector("video"), c=document.createElement("canvas"), r=${JSON.stringify(stopBounds)};
        const sx=v.videoWidth/innerWidth, sy=v.videoHeight/innerHeight;
        c.width=r.width; c.height=r.height;
        const ctx=c.getContext("2d");
        ctx.drawImage(v,r.x*sx,r.y*sy,r.width*sx,r.height*sy,0,0,c.width,c.height);
        const data=ctx.getImageData(0,0,c.width,c.height).data;
        let count=0;
        for(let i=0;i<data.length;i+=4)if(data[i]>155&&data[i+1]<100&&data[i+2]<110)count++;
        return count;
      })()`;
      const controls = await js(countStop);
      assert.equal(controls > 50, remote, "停止按钮像素 " + controls);
      console.log("stop button pixels", controls);
      if (restore) {
        await js('new Promise(resolve=>{const v=document.querySelector("video");v.onseeked=()=>{v.muted=true;v.play();setTimeout(()=>{v.pause();resolve(true)},180)};v.currentTime=v.duration-.6})');
        const restored = await js(countStop);
        assert(restored > 50, "恢复后未看到停止按钮 " + restored);
        console.log("restored stop pixels", restored);
      }
    }
    const reds = [];
    if (direct && hdr) {
      // HDR 播放器会映射亮度，按半径核对点击前后左侧蓝色半环的覆盖率。
      const coverage = await js(`(async () => {
        const v = document.querySelector("video"), g = document.createElement("canvas").getContext("2d");
        const result = [];
        v.muted = true;
        v.currentTime = 0;
        await v.play();
        // 等解码帧真正送达，定位结束时画布仍可能读到上一帧。
        // 底图的移动色块也可能呈蓝色。点击前取多帧基线，点击后仍要求整段覆盖。
        for (const at of [.06, .19, .32, .7]) {
          let shown = 0;
          do {
            shown = await new Promise(resolve => v.requestVideoFrameCallback((_, info) => resolve(info.mediaTime)));
          } while (shown < at);
          if (shown > Math.min(at + .2, at < .5 ? .49 : 1)) throw Error("late frame " + shown);
          g.drawImage(v, v.videoWidth / 2 - 25 * ${display.scaleFactor}, v.videoHeight / 2 - 25 * ${display.scaleFactor}, 50 * ${display.scaleFactor}, 50 * ${display.scaleFactor}, 0, 0, 50, 50);
          const data = g.getImageData(0, 0, 50, 50).data;
          let blue = 0, total = 0;
          for (let i = 0; i < 2500; i++) {
            const x = i % 50 - 24.5, y = Math.floor(i / 50) - 24.5;
            if (x > -10 || Math.abs(Math.hypot(x, y) - 19) > 1.5) continue;
            if (data[4*i+2] > Math.max(data[4*i], data[4*i+1]) + 35) blue++;
            total++;
          }
          result.push(blue / total);
        }
        v.pause();
        return result;
      })()`);
      assert(coverage[3] > .9 && coverage[3] > Math.min(...coverage.slice(0, 3)) + .1, JSON.stringify(coverage));
    } else if (direct) {
      const blue = await js(
        'new Promise(resolve=>{const v=document.querySelector("video"),c=document.createElement("canvas");c.width=v.videoWidth;c.height=v.videoHeight;v.onseeked=()=>{const g=c.getContext("2d"),s=' + display.scaleFactor + ';g.drawImage(v,0,0);const data=g.getImageData(c.width/2-25*s,c.height/2-25*s,25*s,50*s).data;let count=0;for(let i=0;i<data.length;i+=4)if(data[i+2]>200 && data[i]<130)count++;resolve(count)};v.currentTime=.7})',
      );
      assert(blue > 100, "missing embedded click " + blue);
    }
    assert(
      await js(
        '(()=>{const v=document.querySelector("video");return v.seekable.length&&v.seekable.end(0)>=v.duration-.01})()',
      ),
    );
    assert(
      await js(
        'fetch(document.querySelector("video").src,{headers:{Range:"bytes=20-50"}}).then(r=>r.status===206&&r.headers.get("content-length")==="31")',
      ),
    );
    for (const at of [0.15, 0.6, 1.6, 2.1]) {
      const colors = await js(
        'new Promise(r=>{const v=document.querySelector("video"),c=document.createElement("canvas");c.width=100;c.height=100;const ctx=c.getContext("2d");v.onseeked=()=>{v.muted=true;v.play();setTimeout(()=>{v.pause();ctx.drawImage(v,0,0,100,100);r([11,50,75].map(x=>Array.from(ctx.getImageData(x,18,1,1).data).slice(0,3)))},180)};v.currentTime=' +
          at +
          "})",
      );
      assert(await js('document.querySelector("video").currentTime>=' + at));
      assert(Math.max(...colors[0]) < 12);
      if (cross) assert(colors[2][1] > 190 && colors[2][0] < 50, "缺少右屏绿色区域");
      reds.push(colors[1][0]);
    }
    console.log("motion", reds);
    assert(Math.max(...reds) - Math.min(...reds) > 40);
    assert(Math.max(...pixels[0]) < 12 && Math.max(...pixels[1]) > 50);
    if (process.argv.includes("--app-tone") || loss || dual) {
      const freq = await js(
        'fetch(document.querySelector("video").src).then(r=>r.arrayBuffer()).then(b=>new AudioContext().decodeAudioData(b)).then(a=>{const d=a.getChannelData(0);return d.reduce((n,x,i)=>n+Number(x>0.001&&d[i-1]<=0.001),0)/a.duration})',
      );
      const levels = await js(
        'fetch(document.querySelector("video").src).then(r=>r.arrayBuffer()).then(b=>new AudioContext().decodeAudioData(b)).then(a=>{const d=a.getChannelData(0);return [.4,1.6,2.5].map(t=>[440,880].map(hz=>{let x=0,y=0;for(let j=0;j<a.sampleRate/5;j++){const angle=2*Math.PI*hz*j/a.sampleRate,s=d[Math.floor(t*a.sampleRate)+j];x+=s*Math.sin(angle);y+=s*Math.cos(angle)}return 10*Math.hypot(x,y)/a.sampleRate}))})',
      );
      console.log("tone", freq, levels);
      if (dual) {
        assert(levels.every(([a, b]) => a > 0.007 && a < 0.021 && b > 0.002));
        assert.equal(
          await js(
            'document.querySelectorAll("[data-rec^=audio-]").length',
          ),
          2,
        );
      } else if (loss) {
        assert(levels[0][1] > 0.006 && levels[0][0] < 0.001 && levels[2][0] > 0.007 && levels[2][1] < 0.001);
      } else {
        if (!mute) assert(freq > 390 && freq < 455);
        assert(
          levels.every(([wanted, other], i) => (mute && i === 1 ? wanted < 0.0001 : wanted > 0.007) && other < 0.001),
        );
      }
    }
    const original = fs.readdirSync(dir).find((a) => a.endsWith(".mp4"));
    const { Input, FilePathSource, MP4, EncodedPacketSink } = require("mediabunny");
    if (trim) {
      // 真正按住手柄再松手，才能发现选区被铺满、播放头跟随的问题。
      const readTrim = () => js(`(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const track = document.querySelector('[data-part]').parentElement.getBoundingClientRect();
        return { x: track.x, y: track.y + 20, width: track.width, head: box('[data-rec=playhead]').x,
          left: box('[data-handle="0"]').x + 6, right: box('[data-handle="1"]').x + 6,
          time: document.querySelector('video').currentTime };
      })()`);
      /** 通过窗口输入队列保持按下状态，无须移动系统鼠标。 */
      async function drag(x, to, y) {
        for (const [type, at] of [["mouseMove", x], ["mouseDown", x], ["mouseMove", to], ["mouseUp", to]]) {
          win.webContents.sendInputEvent({ type, x: Math.round(at), y: Math.round(y), button: "left", clickCount: 1,
            modifiers: type === "mouseMove" && at !== x ? ["leftButtonDown"] : [] });
          await sleep(35);
        }
        await control("copy");
        return readTrim();
      }
      const { x, width, y } = await readTrim(), center = x + width / 2;
      const mid = await drag(center, center, y);
      assert(Math.abs(mid.head + 1 - center) < 2);
      const left = await drag(mid.left, mid.left + width / 10, y);
      const both = await drag(left.right, left.right - width / 10, y);
      assert(left.left > mid.left + width / 20 && both.right < mid.right - width / 20);
      const back = await drag(both.left, x, y);
      assert(Math.abs(back.left - mid.left) < 1 && Math.abs(back.right - both.right) < 1);
      for (const state of [left, both, back]) {
        assert(Math.abs(state.head - mid.head) < 0.1);
        assert(Math.abs(state.time - mid.time) < 0.0001);
      }
    }
    await adjust("end", 2.2);
    if (trim) {
      if (hdr) {
        await adjust("from", 2.19);
        await wait("没有安全切点");
        assert(await js('document.querySelector("[data-rec=copy]").disabled'));
        await adjust("from", 0.3);
      } else {
        // 单帧和多帧都要停在选区末尾，不能因起点取整反复跳回同一帧。
        for (const from of [2.19, 1.85]) {
          await adjust("from", from);
          await press("play");
          assert(await js('+document.querySelector("[data-rec=from-time]").value < 2.2'));
          const stopped = 'document.querySelector("video").paused && !document.querySelector("video").seeking';
          for (let i = 0; i < 40 && !await js(stopped); i++) await sleep(50);
          assert(await js(stopped + ' && Math.abs(document.querySelector("video").currentTime - document.querySelector("[data-rec=end-time]").value) < 0.001'));
        }
        // 选回独立帧，后面仍逐包核对无损输出。
        const media = new Input({ formats: [MP4], source: new FilePathSource(path.join(dir, original)) });
        try {
          const packets = new EncodedPacketSink(await media.getPrimaryVideoTrack());
          const key = await packets.getNextKeyPacket(await packets.getPacket(0.3), { verifyKeyPackets: true });
          await adjust("from", key.timestamp);
        } finally { media.dispose(); }
      }
      await control("copy");
    }
    if (fixture) {
      assert.equal(await js('document.querySelector("[data-rec=remove-cue-0]").title'), "0.4s Ctrl+C");
      await press("remove-cue-0");
      await sleep(200);
      assert.equal(await js('document.querySelector("[data-rec=remove-cue-0]").title'), "1.1s L");
      // 点击时间轴提示后停在暂停画面，也要能看到对应的圆环。
      await js('document.querySelector("[data-rec=remove-cue-0]").previousElementSibling.click()');
      await sleep(200);
      assert(await js('(()=>{const c=document.querySelector("canvas.pointer-events-none"),d=c.getContext("2d").getImageData(0,0,c.width,c.height).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i]>200)n++;return n})()') > 100, "missing preview click");
      await press("audio-0");
      for (let i = 0; i < 40 && !fs.readdirSync(dir).some((f) => f.endsWith(".m4a")); i++) await sleep(100);
      assert(fs.readdirSync(dir).some((f) => f.endsWith(".m4a")));
      if (mixOnly) {
        await press("hint-clicks");
        await press("hint-keys");
      }
      await adjust("track-1", 0);
    }
    if (fixture) {
      await assert.rejects(js('window.recorder.call("path","unknown.mp4")'));
      await assert.rejects(js('window.recorder.call("publish")'));
      const before = fs.readFileSync(path.join(dir, original));
      if (remux) {
        const open = fs.promises.open;
        // 导出第一次创建失败后直接重试，不能占住上一次的路径。
        try {
          fs.promises.open = (file, flags, ...args) => flags === "wx" && file.endsWith(".mp4")
            ? open(path.join(file, "missing"), flags) : open(file, flags, ...args);
          await assert.rejects(js('window.recorder.call("create",false)'));
        } finally { fs.promises.open = open; }
      }
      await js('window.recorder.call("create",false)');
      const stat = fs.promises.statfs;
      try {
        fs.promises.statfs = async () => ({ bavail: 0, bsize: 4096 });
        await assert.rejects(js('window.recorder.call("write",{position:0,data:new Uint8Array(1)})'), /space/);
      } finally {
        fs.promises.statfs = stat;
        await js('window.recorder.call("cancel")');
      }
      assert.deepEqual(fs.readFileSync(path.join(dir, original)), before);
    }
    await control("path");
    // 复制路径也必须先生成剪辑版，不能向剪贴板泄露未裁剪的原片。
    let copied;
    require("electron").clipboard.writeText = (value) => { copied = value; };
    if (remux) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "recording-projects", original.slice(10, -4)), "utf8")).audioIssues,
      [{ source: 0, ms: 200 }, { source: 2, ms: 300 }]);
    if (remux) assert(fs.existsSync(path.join(dir, ".CodexFlow", original.slice(10, -4), "part.mp4")));
    if (fixture) {
      await press("copy");
      await press("copy-cancel");
      await control("copy");
      assert(!copiedVideo);
      assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith(".mp4")).length, 1);
      await press("path");
      for (let i = 0; i < 100 && !copied; i++) await sleep(60);
      assert(copied && copied !== path.join(dir, original));
      assert(!copiedVideo);
      copied = undefined;
    }
    await press("copy");
    for (let i = 0; i < 100 && !copiedVideo; i++) await sleep(60);
    assert(copiedVideo, "导出后未调用视频复制");
    const files = fs.readdirSync(dir).filter((a) => a.endsWith(".mp4"));
    assert.equal(files.length, 2);
    await press("path");
    for (let i = 0; i < 20 && !copied; i++) await sleep(50);
    assert.equal(copied, path.join(dir, files.find((f) => f !== original)));
    assert.equal(copiedVideo, copied);
    const source = new Input({ formats: [MP4], source: new FilePathSource(path.join(dir, original)) });
    const output = new Input({
      formats: [MP4],
      source: new FilePathSource(
        path.join(
          dir,
          files.find((f) => f !== original),
        ),
      ),
    });
    try {
      const video = await output.getPrimaryVideoTrack();
      assert(video);
      const rate = process.argv.find((arg) => /^--fps(15|30)$/.test(arg));
      if (rate) assert.equal((await video.computePacketStats()).packetCount, Number(rate.slice(5)) * 2.2);
      const originalTrack = await source.getPrimaryVideoTrack();
      assert.equal(await originalTrack.getCodec(), hdr ? "hevc" : "avc");
      assert.equal(await video.getCodec(), hdr && (direct || mixOnly) ? "hevc" : "avc");
      if (hdr && (direct || mixOnly)) assert.deepEqual((await video.getDecoderConfig()).colorSpace, (await originalTrack.getDecoderConfig()).colorSpace);
      const sourceVideo = new EncodedPacketSink(originalTrack);
      const first = trim
        ? await sourceVideo.getNextKeyPacket(await sourceVideo.getPacket(0.3), { verifyKeyPackets: true })
        : await sourceVideo.getFirstPacket();
      assert(first);
      const start = first.timestamp;
      console.log("kept", start, start + (await video.computeDuration()));
      assert(Math.abs((await video.computeDuration()) + start - 2.2) < 0.025);
      assert.equal(
        (await output.getTracks()).length,
        fixture || loss || dual || process.argv.includes("--app-tone") ? 2 : 1,
      );
      if (!fixture || mixOnly) {
        const iterator = sourceVideo.packets(first);
        for await (const packet of new EncodedPacketSink(video).packets()) {
          const next = await iterator.next();
          assert(!next.done && Buffer.from(next.value.data).equals(packet.data));
        }
        await iterator.return();
        const audio = await output.getPrimaryAudioTrack();
        if (audio && !mixOnly) {
          const originalAudio = new EncodedPacketSink(await source.getPrimaryAudioTrack());
          const expected = [];
          for await (const p of originalAudio.packets())
            if (p.timestamp >= start && p.timestamp + p.duration <= start + (await video.computeDuration()) + 1e-6)
              expected.push(p);
          for await (const p of new EncodedPacketSink(audio).packets()) {
            const before = expected.shift();
            assert(before && Buffer.from(before.data).equals(p.data));
            assert(Math.abs(p.timestamp + start - before.timestamp) < 0.001, "audio offset");
          }
          assert.equal(expected.length, 0);
        }
      }
    } finally {
      output.dispose();
      source.dispose();
    }
    if (hdr && direct) {
      await press("close-review");
      copiedVideo = undefined;
      await press("share-copy");
      for (let i = 0; i < 120 && !copiedVideo; i++) await sleep(60);
      assert(copiedVideo && copiedVideo !== copied);
      const share = new Input({ formats: [MP4], source: new FilePathSource(copiedVideo) });
      try { assert.equal(await (await share.getPrimaryVideoTrack()).getCodec(), "avc"); }
      finally { share.dispose(); }
    }
    if (fixture) {
      const edited = fs
        .readFileSync(
          path.join(
            dir,
            files.find((f) => f !== original),
          ),
        )
        .toString("base64");
      const freq = await js(
        'new AudioContext().decodeAudioData(Uint8Array.from(atob("' +
          edited +
          '"),c=>c.charCodeAt(0)).buffer).then(a=>{const d=a.getChannelData(0);return d.reduce((n,x,i)=>n+Number(x>0.03&&d[i-1]<=0.03),0)/a.duration})',
      );
      console.log("remix Hz", freq);
      assert(Math.abs(freq - 220) < 6);
      // 同名同内容的新文件也不是原先登记的成片。
      const replacement = copied + ".new";
      fs.copyFileSync(copied, replacement);
      fs.renameSync(replacement, copied);
      await assert.rejects(js(`window.recorder.call("path",${JSON.stringify(copied)})`), /missing/);
    }
    if (fixture || direct) {
      const tracks = path.join(dir, ".CodexFlow", original.slice(10, -4), "tracks.mp4");
      assert.equal(fs.existsSync(tracks), fixture);
      win.destroy();
      await sleep(150);
      const relocated = path.join(dir, "moved");
      fs.mkdirSync(relocated);
      const moved = path.join(relocated, original);
      fs.renameSync(path.join(dir, original), moved);
      const host = new BrowserWindow({ show: false });
      await host.loadFile(path.join(root, "web/dist/capture.html"));
      const target = {
        ...screen.dipToScreenPoint(display.bounds),
        w: Math.round(display.bounds.width * display.scaleFactor),
        h: Math.round(display.bounds.height * display.scaleFactor),
      };
      await require(path.join(root, "dist/electron/recording/session")).prepareRecording(
        host,
        [target],
        { x: target.x + 100, y: target.y + 100, w: 400, h: 200 },
        [],
        () => host.destroy(),
      );
      win = await find("recording=1");
      require("electron").dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [moved] });
      await press("settings");
      await press("reopen");
      await control("card");
      if (remux) {
        await wait("0.20 s");
        await wait("0.30 s");
      }
      await press("edit");
      await control("play");
      if (fixture) {
        await control("audio-0");
        assert.equal(await js('document.querySelector("[data-rec=remove-cue-0]").title'), "1.1s L");
      } else {
        await adjust("end", 2.2);
        await sleep(300);
        copiedVideo = undefined;
        await press("copy");
        for (let i = 0; i < 100 && !copiedVideo; i++) await sleep(60);
        assert(copiedVideo && copiedVideo !== moved);
      }
      await js('window.recorder.call("delete")');
      assert(fs.existsSync(moved));
      assert(!fs.existsSync(tracks));
      // 二次确认前取消不删除，替换过的同名文件和页面传入的任意路径也不能回收。
      await press("close-review");
      await press("card-more");
      await press("menu-trash");
      await press("cancel-confirm");
      assert(fs.existsSync(moved));
      await assert.rejects(js('window.recorder.call("trash", "other.mp4")'), /missing/);
      fs.copyFileSync(moved, moved + ".new");
      fs.renameSync(moved + ".new", moved);
      await assert.rejects(js('window.recorder.call("trash")'), /missing/);
      assert(fs.existsSync(moved));
      win.destroy();
      await sleep(100);
      fs.unlinkSync(moved);
      fs.rmdirSync(relocated);
    }
    if (!win.isDestroyed()) win.destroy();
    await sleep(150);
    clean();
    console.log("PASS");
    app.exit(0);
  })
  .catch((e) => {
    console.error(String(e.stack));
    app.exit(1);
  });
