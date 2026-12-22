import { getSettings } from "../settings";
import { recordingSave, recordingStep, recordingTray, type RecordingPhase } from "../trayRecording";
import { trayLabels } from "../trayLabels";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  shell,
  Tray,
} from "electron";
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { mediaResponse } from "./mediaResponse";
import type { Box } from "../desktop";
import { encodingModes, probeAccepted, selectEncoding } from "./encoding";
import { extent, recordingScreens, region, validConfig, validMarks, type Config, type Mark, type Source, type Cue, type RecordingScreen } from "./region";

const helper = join(__dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked"), "../recorder.exe");
const run = promisify(execFile);
const reserve = 256 * 1024 * 1024;
let active = "";
/** 移动原片后校验文件长度、开头和索引尾部，防止关联错误的操作记录。 */
async function fingerprint(file: string) {
  const f = await fs.open(file, "r");
  try {
    const { size } = await f.stat(),
      b = Buffer.alloc(Math.min(65536, size));
    const hash = createHash("sha256").update(String(size));
    for (const offset of [0, size - b.length]) {
      if ((await f.read(b, 0, b.length, offset)).bytesRead !== b.length) throw Error("missing");
      hash.update(b);
    }
    return hash.digest("hex");
  } finally {
    await f.close();
  }
}
/** 当前结果窗口内同时校验文件身份与修改时间，拒绝同名替换。 */
async function identity(path: string) {
  const stat = await fs.lstat(path, { bigint: true });
  if (!stat.isFile()) throw Error("missing");
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(":");
}
/** 只检查本实例登记的中断任务，复制后修复，不改写原始分片。 */
export async function recoverRecordings() {
  const notices: { title: string; message: string }[] = [];
  const registry = join(app.getPath("userData"), "recording-pending");
  const zh = app.getLocale().startsWith("zh");
  for (const id of await fs.readdir(registry).catch(() => [])) {
    if (!/^[a-f0-9-]{36}$/.test(id)) continue;
    const entry = join(registry, id);
    let original = "";
    try {
      const folder = await fs.readFile(entry, "utf8"),
        dir = join(folder, ".CodexFlow", id),
        part = join(dir, "part.mp4");
      if (existsSync(join(dir, "active")) || !existsSync(part) || !existsSync(join(dir, "pending"))) continue;
      const pid = Number(await fs.readFile(join(dir, "pending"), "utf8"));
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          continue;
        } catch {
          /* 原进程已退出。 */
        }
      }
      if (!(await fs.lstat(part)).isFile()) continue;
      original = part;
      if ((await space(folder)) < (await fs.stat(part)).size + reserve) throw Error("space");
      const temp = join(dir, randomUUID() + ".mp4"),
        dest = join(folder, "CodexFlow-recovered-" + id + ".mp4");
      try {
        await fs.copyFile(part, temp, 1);
        if (existsSync(part + ".undo")) await fs.copyFile(part + ".undo", temp + ".undo", 1);
        const info = await index(temp);
        await run(helper, ["verify", temp], { windowsHide: true, timeout: 20000 });
        await fs.link(temp, dest);
        await fs.unlink(entry);
        const stems = existsSync(join(dir, "tracks.mp4"));
        notices.push({
          title:
            (zh ? "已恢复主视频，编辑资料可能不完整。" : "Video recovered. Editing data may be incomplete. ") +
            info.seconds.toFixed(2) +
            " s",
          message: [dest, zh ? "保留的原件" : "Retained source", part,
            stems ? (zh ? "分轨已保留，尚未验证。" : "Separate tracks retained but unverified.") :
              (zh ? "未找到分轨。" : "No separate tracks found."),
            zh ? "恢复片不含可编辑提示。" : "Editable hints are unavailable."].join("\n"),
        });
      } finally {
        await fs.rm(temp, { force: true });
        await fs.rm(temp + ".undo", { force: true });
      }
    } catch (error) {
      if (original) notices.push({
        title: (error as Error).message === "space"
          ? (zh ? "恢复空间不足，释放空间后重启重试。" : "Free up space and restart to retry recovery.")
          : (zh ? "恢复未完成，原件已保留，下次启动重试。" : "Recovery incomplete. Source retained for the next launch."),
        message: original,
      });
    }
  }
  return notices;
}
/** 后台只处理本次录制的文件，避免阻塞界面。 */
function index(file: string, worker = watch(file)) {
  return new Promise<ReturnType<typeof import("./indexer").finalize>>(
    (resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", () => reject(Error("fragment")));
      worker.postMessage("finish");
    },
  );
}
/** 录制阶段仅建立索引，收到结束消息后才允许写入。 */
function watch(file: string) {
  const worker = new Worker(join(__dirname, "indexer.js"), { workerData: { recorderFile: file } });
  worker.on("error", () => {});
  return worker;
}
/** 验证本地目录可独占创建文件，拒绝网络共享。 */
async function space(folder: string) {
  if (!/^[a-z]:[\\/]/i.test(folder)) throw Error("folder");
  const disk = await fs.statfs(folder);
  return disk.bavail * disk.bsize;
}
/** 目录选择由主进程持有，渲染页只能使用会话内的文件编号。 */
export async function prepareRecording(
  editor: BrowserWindow,
  displays: Box[],
  initial: Box,
  masks: Mark[],
  finish: () => void,
  owner?: BrowserWindow,
  joined?: RecordingScreen[],
) {
  const { box, parts, screens } = region(initial, recordingScreens(displays, joined));
  const monitor = extent(screens), viewport = extent(screens.map(d => d.source ?? d));
  if (!validMarks(masks, initial) || masks.some((m) => m.kind !== "mask")) throw Error("mask");
  const token = randomUUID(),
    channel = "recording." + token;
  const settings = join(app.getPath("userData"), "recording-folder.txt");
  const preference = join(app.getPath("userData"), "recording-toolbar.txt");
  const saved = await fs.readFile(preference, "utf8").catch(() => "auto");
  let toolbar = saved === "show" || saved === "hide" ? saved : "auto";
  let folder = await fs.readFile(settings, "utf8").catch(() => app.getPath("videos"));
  /** 取交集内部的点，避免共边和负坐标屏的缩放舍入。 */
  function displayAt(p: Box) {
    return screen.getDisplayNearestPoint(screen.screenToDipPoint({ x: p.x + Math.floor(p.w / 2), y: p.y + Math.floor(p.h / 2) }));
  }
  /** 未报告刷新率的屏幕沿用默认档位，跨屏取各屏共同支持的上限。 */
  function maxFps(targets: Electron.Display[]) {
    return Math.min(60, ...targets.map(d => d.displayFrequency > 0 ? Math.round(d.displayFrequency) : 60));
  }
  const targets = parts.map(displayAt);
  const limit = maxFps(targets);
  // 浮条放在选区占比最大的屏幕，任务栏只约束浮条。
  const { bounds, workArea, scaleFactor } = targets[0];
  const corner = screen.dipToScreenPoint(workArea);
  const work = { x: corner.x - viewport.x, y: corner.y - viewport.y,
    w: Math.round(workArea.width * scaleFactor), h: Math.round(workArea.height * scaleFactor) };
  const geometry = { work, box, monitor, viewport, joined: joined ? screens : undefined, fps: limit >= 60 ? 60 : limit >= 30 ? 30 : 15 };
  if (active || editor.isDestroyed() || !existsSync(helper)) throw Error("helper");
  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    // 固定尺寸窗口首次显示时会被还原为工作区高度，覆盖助手设置的物理范围。
    resizable: true,
    maximizable: false,
    thickFrame: false,
    enableLargerThanScreen: true,
    alwaysOnTop: true,
    webPreferences: {
      partition: channel,
      preload: join(__dirname, "../desktop-preload.js"),
      sandbox: true,
      contextIsolation: true,
      additionalArguments: ["--recorder=" + channel],
      backgroundThrottling: false,
    },
  });
  active = token;
  let back: Box | undefined;
  const closed = new Promise<Box | undefined>(resolve => win.once("closed", () => resolve(back)));
  win.setAlwaysOnTop(true, "screen-saver");
  const web = win.webContents;
  // 只在有标注时允许一个无输入的同源空白层。交互窗口裁剪后，标注仍能覆盖选区。
  let ink: BrowserWindow | undefined;
  web.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== "about:blank" || frameName !== "recording-ink" || ink || !child || !win.isVisible()) return { action: "deny" };
    return { action: "allow", overrideBrowserWindowOptions: {
      ...bounds, show: false, frame: false, transparent: true, hasShadow: false, focusable: false,
      resizable: true, thickFrame: false, enableLargerThanScreen: true, skipTaskbar: true,
    } };
  });
  web.on("did-create-window", (layer) => {
    ink = layer;
    layer.once("closed", () => { if (ink === layer) ink = undefined; });
    layer.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    layer.webContents.on("will-navigate", e => e.preventDefault());
    layer.setIgnoreMouseEvents(true);
    layer.setAlwaysOnTop(true, "screen-saver");
    layer.setContentProtection(!config.showControls);
    layer.setBounds(win.getBounds());
    if (win.isVisible()) {
      layer.showInactive();
      win.moveTop();
    }
  });
  web.on("will-navigate", (e) => e.preventDefault());
  let phase: RecordingPhase = "prepare",
    dir = "",
    file = "",
    output = "",
    warning = "",
    elapsed = 0,
    discard = false,
    restart = false;
  let config: Config,
    child: ChildProcessWithoutNullStreams | undefined,
    tray: Tray | undefined,
    timer: NodeJS.Timeout | undefined;
  let devices: Source[] = [],
    events: Cue[] = [],
    ids: number[] = [],
    tracks: number[] = [],
    keys: string[] = [],
    exports = new Map<string, string>();
  let saving: fs.FileHandle | undefined,
    partial = "",
    entry = "";
  const projects = join(app.getPath("userData"), "recording-projects");
  let project = "";
  let updating = false;
  // 只在当前窗口保留可撤销的提示，重开后以磁盘上已删减的列表为准。
  let originalEvents: Cue[] = [];
  let previous: { entry: string; dir: string } | undefined;
  let acknowledge: ((ok: boolean) => void) | undefined;
  let initialGains: number[] = [];
  let initialMarks: Config["marks"] = [];
  let allowed = { clicks: false, keys: false };
  /** 只有经本机登记且与原片匹配的资料可以重开。 */
  async function reopen() {
    const choice = await dialog.showOpenDialog(win, {
      defaultPath: folder,
      properties: ["openFile"],
      filters: [{ name: "MP4", extensions: ["mp4"] }],
    });
    if (choice.canceled) return;
    const source = choice.filePaths[0],
      id = /^CodexFlow-([a-f0-9-]{36})\.mp4$/i.exec(basename(source))?.[1];
    if (!id) throw Error("missing");
    const ref = join(projects, id),
      data = JSON.parse(await fs.readFile(ref, "utf8"));
    if (data.hash !== (await fingerprint(source))) throw Error("missing");
    const target = join(data.folder, ".CodexFlow", id);
    const edit = JSON.parse(await fs.readFile(join(target, "edit.json"), "utf8"));
    if (!Array.isArray(edit.events) || !Array.isArray(edit.tracks) || !Array.isArray(edit.gains))
      throw Error("missing");
    const stems = join(target, "tracks.mp4");
    if (edit.tracks.length && (!existsSync(stems) || (data.stemId && data.stemId !== await identity(stems)))) {
      edit.tracks = [];
      warning = "stems";
    }
    if (phase !== "prepare") return;
    preview();
    dir = target;
    folder = data.folder;
    project = ref;
    file = source;
    elapsed = data.elapsed;
    tracks = edit.tracks;
    if (data.audioIssue) audioIssue = data.audioIssue;
    if (data.stemsFailed) warning = "stems";
    changes = Array.isArray(edit.changes) ? edit.changes : [];
    events = edit.events;
    finish();
    await showResult(data.box, edit.gains, data.fps, data.burned);
  }
  /** 分享与剪辑窗口不阻塞下一次录制。 */
  async function showResult(size: Box, gains: number[], fps?: number, burned?: boolean) {
    phase = recordingStep(phase, "publish");
    active = "";
    win.setAlwaysOnTop(false);
    if (screens.length > 1) win.setBounds(bounds);
    win.show();
    win.focus();
    const bytes =
      (await fs.stat(join(dir, "tracks.mp4")).catch(() => ({ size: 0 }))).size +
      (await fs.stat(join(dir, "edit.json")).catch(() => ({ size: 0 }))).size;
    exports.set(file, await identity(file));
    const retained = (await fs.stat(join(dir, "part.mp4")).catch(() => ({ size: 0 }))).size;
    if (tracks.length) stemId = await identity(join(dir, "tracks.mp4"));
    originalEvents = events;
    const fileBytes = (await fs.stat(file)).size;
    emit({ file, events, tracks, changes, bytes, retained, url: "cfmovie://" + token + "/", size, gains, fileBytes, fps, burned });
  }
  let meter: ChildProcessWithoutNullStreams | undefined;
  let scan: Worker | undefined;
  let stemScan: Worker | undefined;
  let audioIssue: { source: number; ms: number } | undefined;
  let stemId = "";
  let stemsFailed = false;
  let changes: number[][] = [];
  let hiddenOnly = false,
    restoring = false,
    ready = false;
  const bar = win.getNativeWindowHandle().readUInt32LE();
  /** 从独立进程确认系统确实排除了浮条。 */
  async function shield() {
    win.setContentProtection(true);
    return run(helper, ["shield", String(bar)], { windowsHide: true, timeout: 3000 }).then(
      () => true,
      () => false,
    );
  }
  // 仅缓存当前窗口、当前显示器和本次驱动环境下通过实测的配置。
  const checkedModes = new Map<string, ReturnType<typeof encodingModes>[number]>();
  /** 先识别显卡、驱动和颜色模式，再复用同盘试写结果。 */
  async function checkMode(c: Config) {
    if (!ready || !validConfig(c, devices)) throw Error("invalid");
    const { box: size, parts } = region(c.box, screens);
    const targets = parts.map(displayAt);
    if (c.fps > maxFps(targets)) throw Error("refresh");
    const modes = encodingModes(c.fps, process.env.CF_RECORDER_QUALITY);
    const query = run(helper, ["adapter"], { windowsHide: true, timeout: 4000 });
    query.child.stdin?.on("error", () => {});
    query.child.stdin?.end(JSON.stringify({ ...size, parts }) + "\n");
    const adapter = await query.then((r) => r.stdout.trim(), (e) => {
      throw Error(/error hdr/.test(e.stdout) ? "hdr" : "hardware");
    });
    const mode = JSON.stringify([folder, targets.map(d => [d.id,d.displayFrequency]), adapter, size.w, size.h, c.fps, modes]);
    const cached = checkedModes.get(mode);
    if (cached) return cached;
    if ((await space(folder)) < reserve * 2) throw Error("space");
    const selected = await selectEncoding(modes, (encoding) => probeMode({ ...size, parts }, c.fps, encoding));
    checkedModes.set(mode, selected);
    return selected;
  }
  /** 试写、索引和首尾解码全部通过才允许复用策略。 */
  async function probeMode(size: Box & { parts: typeof parts }, fps: number, encoding: ReturnType<typeof encodingModes>[number]) {
    const cwd = join(folder, ".CodexFlow", randomUUID());
    await fs.mkdir(cwd);
    try {
      const probe = run(helper, ["test"], { cwd, windowsHide: true, timeout: 12000 });
      probe.child.stdin?.on("error", () => {});
      // 多写两帧，防止把自然独立的首帧误认为每秒都能裁剪。
      probe.child.stdin?.end(JSON.stringify({ ...size, ...encoding, fps, seconds: 1 + 2 / fps, gains: [-1, -1, -1] }) + "\n");
      const result = await probe.catch((e) => {
        throw Error(/error hdr/.test(e.stdout) ? "hdr" : "hardware");
      });
      if (!probeAccepted(result.stdout, encoding.legacy)) throw Error("hardware");
      const path = join(cwd, "part.mp4");
      const info = await index(path);
      if (info.tracks[0]?.count !== fps + 2 || info.tracks[0].maxKeyGap > fps) throw Error("hardware");
      if (encoding.bt709 && !info.tracks[0].bt709) throw Error("hardware");
      await run(helper, ["verify", path], { windowsHide: true, timeout: 5000 });
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }
  /** 切换来源和开始录制时立即撤销原设备预览。 */
  function preview(c?: Config) {
    meter?.kill();
    meter = undefined;
    if (!c || !validConfig(c, devices) || !c.gains.some((g) => g >= 0)) return;
    const proc = (meter = spawn(helper, ["meter"], { windowsHide: true }));
    proc.stdin.on("error", () => {});
    proc.stderr.resume();
    proc.on("error", () => {});
    proc.stdin.write(JSON.stringify(c) + "\n");
    createInterface({ input: proc.stdout }).on("line", (line) => {
      if (meter !== proc) return;
      if (line.startsWith("levels ")) {
        warning = "";
        emit({ levels: line.split(" ").slice(1).map(Number) });
      }
    });
    proc.once("close", () => {
      if (meter === proc) {
        warning = "audio";
        emit({ levels: null });
      }
    });
  }
  let lastStatus = "";
  /** 主窗口只接收秒级状态，不传递录制内容或文件路径。 */
  function publishStatus(force = false) {
    if (recordingTray.current && recordingTray.current !== controller) return;
    if (!owner || owner.isDestroyed()) return;
    const seconds = Math.floor(elapsed / 1000);
    const state = (phase === "recording" || phase === "paused")
      ? { seconds, paused: phase === "paused", lost: warning === "app", keys } : null;
    const next = JSON.stringify(state);
    if (force || next !== lastStatus) owner.webContents.send("capture.recording", state);
    lastStatus = next;
  }
  /** 同步浮条和主窗口。 */
  function emit(extra: object = {}) {
    publishStatus();
    if (recordingTray.current === controller && lastPhase !== phase && (phase === "recording" || phase === "paused" || phase === "saving")) {
      lastPhase = phase;
      updateTray();
      recordingTray.changed?.();
    }
    if (!win.isDestroyed()) web.send(channel, { phase, elapsed, warning, audioIssue, keys, shortcutsDisabled: recordingTray.disabled, ...extra });
  }
  /** 控制消息只传验证后的字段。 */
  function send(op: string, fields: object = {}) {
    if (child?.stdin.writable) child.stdin.write(JSON.stringify({ op, ...fields }) + "\n");
  }
  /** 停止命令幂等，超时保留完整分片。 */
  function stop() {
    if (!child || phase === "saving") return;
    phase = recordingStep(phase, "stop");
    send("stop");
    emit();
    const pending = child;
    setTimeout(() => {
      if (child === pending) pending.kill();
    }, 20000).unref();
  }
  /** 暂停不改变焦点。 */
  function pause() {
    if (phase !== "recording" && phase !== "paused") return;
    if (warning === "app") return;
    phase = recordingStep(phase, "toggle");
    send(phase === "paused" ? "pause" : "resume");
    emit({ closing: false });
  }
  /** 恢复浮条和标注层的显示顺序，保留当前捕获保护。 */
  function showBar() {
    ink?.showInactive();
    win.showInactive();
    win.moveTop();
  }
  /** 远程端需要解除系统捕获排除，单纯显示窗口无效。 */
  function restoreBar() {
    if (win.isDestroyed() || (phase !== "recording" && phase !== "paused")) return;
    win.setContentProtection(false);
    hiddenOnly = false;
    config.showControls = true;
    ink?.setContentProtection(false);
    send("restoreBar");
    showBar();
    emit({ restored: true, hidden: false });
  }
  /** 只接受发起录制的主窗口顶层页面。 */
  function control(event: Electron.IpcMainEvent, action: unknown) {
    if (!owner || owner.isDestroyed() || event.sender !== owner.webContents || event.senderFrame !== event.sender.mainFrame) return;
    if (action === "status") return publishStatus(true);
    if (phase !== "recording" && phase !== "paused") return;
    if (action === "pause") pause();
    if (action === "stop") stop();
    if (action === "restore") restoreBar();
  }
  let lastPhase = "", published = false;
  let keyConflicts: string[] = [];
  let gate = recordingSave(stop);
  /** 切换按键不会拆除鼠标控制。 */
  function bindKeys() {
    for (const key of keys) globalShortcut.unregister(key);
    keys = [];
    if (recordingTray.disabled || phase === "saving") return reportConflicts([]);
    const activeKeys = keys;
    const conflicts: string[] = [];
    for (const [key, fn] of [["Ctrl+Alt+F10", stop], ["Ctrl+Alt+F9", pause]] as const) {
      try {
        if (!globalShortcut.isRegistered(key) && globalShortcut.register(key, () => {
          if (!recordingTray.disabled && activeKeys === keys && keys.includes(key)) fn();
        })) { keys.push(key); continue; }
      } catch { /* 继续尝试其他键。 */ }
      conflicts.push(key);
    }
    reportConflicts(conflicts);
  }
  /** 录屏冲突独立清除，避免覆盖截图键的提示。 */
  function reportConflicts(conflicts: string[]) {
    if (recordingTray.current && recordingTray.current !== controller) return;
    keyConflicts = conflicts;
    if (owner && !owner.isDestroyed()) owner.webContents.send("capture:conflict", conflicts, "recording");
  }
  /** 两种托盘共用同一份实时控制菜单。 */
  function menu(): Electron.MenuItemConstructorOptions[] {
    const l = recordingTray.labels ?? trayLabels(app.getLocale());
    const active = phase === "paused" || phase === "recording";
    const segment = gate;
    /** 重录沿用窗口，旧菜单只能控制打开菜单时的片段。 */
    const current = (action: () => void) => () => {
      if (segment === gate && recordingTray.current === controller) action();
    };
    // 快捷键由录屏控制器独占注册，菜单只显示实际可用的按键。
    const hint = (suffix: string) => keys.find(key => key.endsWith(suffix));
    return [
      { label: l.stop, accelerator: hint("F10"), registerAccelerator: false, enabled: active, click: current(stop) },
      { label: phase === "paused" ? l.resume : l.pause, accelerator: hint("F9"), registerAccelerator: false, enabled: active && warning !== "app", click: current(pause) },
      ...(warning === "app" ? [{ label: l.reselect, submenu: devices.filter(d => d.pid).map(({ pid, birth, name }) => ({
        label: name + " " + pid, click: current(() => { if (phase === "paused" && warning === "app") send("target", { pid, birth }); }),
      })) }] : []),
      { label: l.toolbar, enabled: active, click: current(restoreBar) },
    ];
  }
  /** 先接通新入口才销毁旧图标。 */
  function updateTray() {
    if (recordingTray.icon && !recordingTray.icon.isDestroyed() || phase === "saving") {
      tray?.destroy();
      tray = undefined;
      return;
    }
    if (!tray || tray.isDestroyed()) {
      const icon = nativeImage.createFromBitmap(Buffer.from([55, 55, 225, 255]), { width: 1, height: 1 });
      tray = new Tray(icon.resize({ width: 16, height: 16 }));
    }
    tray.setToolTip(("CodexFlow ● " + keys.join(" / ")).trim());
    tray.setContextMenu(Menu.buildFromTemplate(menu()));
  }
  /** 保存和加载结果期间仍需等待退出，但不得重新申请录制资源。 */
  function refreshControls(rebind = false) {
    if (phase === "saving" && keys.length && rebind) bindKeys();
    if (recordingStep(phase, "refresh") !== "controls") return;
    if (rebind) bindKeys();
    updateTray();
    emit();
  }
  let controller = {
    phase: () => phase as import("../trayState").TrayPhase,
    seconds: () => Math.floor(elapsed / 1000), menu, conflicts: () => keyConflicts,
    refresh: refreshControls,
    save: gate.save,
  };
  /** 每段录制独立结算，保存期间继续提供退出等待入口。 */
  function controls() {
    published = false;
    gate = recordingSave(() => { restart = false; stop(); });
    controller = { ...controller, save: gate.save };
    recordingTray.current = controller;
    ipcMain.on("capture.recording", control);
    bindKeys();
    updateTray();
  }
  /** 完成后仅解除当前段，不影响重录的新段。 */
  function finishSave(segment: typeof gate, success: boolean) {
    segment.finish(success);
    if (segment === gate && recordingTray.current === controller) {
      recordingTray.current = undefined;
      recordingTray.changed?.();
    }
  }
  /** 释放本会话成功申请的资源。 */
  function release() {
    ipcMain.off("capture.recording", control);
    clearInterval(timer);
    for (const key of keys) globalShortcut.unregister(key);
    keys = [];
    reportConflicts([]);
    tray?.destroy();
    tray = undefined;
    publishStatus();
    screen.off("display-removed", stop);
    screen.off("display-metrics-changed", stop);
    powerMonitor.off("suspend", stop);
    powerMonitor.off("lock-screen", stop);
  }
  /** 取消只移除本次尚未发布的副本。 */
  async function cancel() {
    const path = partial;
    partial = "";
    await saving?.close();
    saving = undefined;
    if (path) await fs.unlink(path).catch(() => {});
  }
  /** 结果页仅能按固定别名读取本次原件和分轨。 */
  web.session.protocol.handle("cfmovie", async (req) => {
    const url = new URL(req.url),
      name = url.pathname;
    const path =
      name === "/video"
        ? file
        : name === "/tracks" && tracks.length
          ? join(dir, "tracks.mp4")
          : name === "/export"
            ? partial
            : "";
    if (url.hostname !== token || phase !== "result" || !path) return new Response(null, { status: 403 });
    return mediaResponse(req, path);
  });
  /** 分轨失败不影响主片，发布前核实轨道数量。 */
  async function complete(error: string) {
    phase = recordingStep(phase, "stop");
    release();
    child = undefined;
    emit();
    const part = join(dir, "part.mp4");
    if (discard) {
      await scan?.terminate();
      await stemScan?.terminate();
      scan = undefined;
      await fs.rm(entry, { force: true });
      await fs.rm(dir, { recursive: true, force: true });
      win.destroy();
      return;
    }
    if (error) warning = error;
    const expected = 1 + Number(config.gains.some((g) => g >= 0));
    let publish = part,
      seconds: number;
    try {
      const result = await index(part, scan?.threadId === -1 ? undefined : scan);
      if (result.tracks.filter((t) => t.video).length !== 1 || result.tracks.length !== expected)
        throw Error("fragment");
      seconds = result.seconds;
    } catch (reason) {
      if ((reason as Error).message === "timeline" || restart) throw reason;
      // 文件头已开始切换时只允许走恢复记录，不再尝试按原始分片读取。
      if (existsSync(part + ".undo")) throw Error("fragment");
      const required = (await fs.stat(part)).size + reserve;
      emit({ required, converted: 0 });
      if ((await space(folder)) < required) throw Error("space");
      publish = join(dir, "converted.mp4");
      const job = run(helper, ["remux"], { cwd: dir, windowsHide: true, timeout: 3600000, maxBuffer: 4194304 });
      createInterface({ input: job.child.stdout! }).on("line", (line) => {
        if (line.startsWith("progress ")) emit({ converted: Number(line.slice(9)) });
      });
      const done = /^converted (\d+) (\d+)$/m.exec((await job).stdout);
      if (!done || +done[2] !== expected || +done[1] < elapsed - 500) throw Error("fragment");
      seconds = +done[1] / 1000;
    }
    scan = undefined;
    await run(helper, ["verify", publish], { windowsHide: true, timeout: 20000 });
    if (restart && !warning && !gate.requested) {
      // 旧段已可播放，保留恢复登记直到新段确实开始。
      await stemScan?.terminate();
      stemScan = undefined;
    }
    // 等待分轨期间可能收到退出请求，此时必须发布当前段。
    if (restart && !warning && !gate.requested) {
      previous = { entry, dir };
      phase = recordingStep(phase, "reset");
      elapsed = 0;
      // 录制中对音量、键鼠和标注的改动只属于旧段。新段沿用开录时的配置。
      const next = { ...config, ...allowed, gains: initialGains.slice(), marks: initialMarks };
      win.showInactive();
      try {
        await start(next);
      } catch (reason) {
        if (child) throw reason;
        warning = reason instanceof Error && /^(space|mask|bounds|protection|hardware|refresh|hdr)$/.test(reason.message)
          ? reason.message : "failed";
        await resetStart();
      }
      return;
    }
    if (ids.length && !stemsFailed)
      try {
        const stem = await index(join(dir, "tracks.mp4"), stemScan?.threadId === -1 ? undefined : stemScan);
        tracks = stem.tracks.map((t) => ids.indexOf(t.id));
        if (
          stem.tracks.some((t, i) => t.video || t.id !== i + 2) || tracks.some((i) => i < 0) ||
          tracks.length !== config.gains.filter((g) => g >= 0).length ||
          stem.tracks.some((t) => Math.abs(t.seconds - seconds) > 0.08)
        )
          throw Error();
        await run(helper, ["verify-stems", join(dir, "tracks.mp4")], { windowsHide: true, timeout: 20000 });
      } catch {
        tracks = [];
        warning = "stems";
      }
    if (stemsFailed) warning = "stems";
    await fs.link(publish, file);
    published = true;
    await fs.unlink(publish);
    if (publish === part) await fs.unlink(part + ".undo");
    await fs.unlink(entry);
    await fs.unlink(join(dir, "pending"));
    elapsed = Math.ceil(seconds * 1000);
    const burned = !config.editable && (allowed.clicks || allowed.keys);
    // 编码器只接受偶数尺寸，预览和导出用补边后的实际帧大小。
    const { w, h } = config.box;
    const size = { x: 0, y: 0, w: w + w % 2, h: h + h % 2 };
    if (events.length || tracks.length || warning === "stems")
      try {
        await fs.writeFile(join(dir, "edit.json"), JSON.stringify({ events, tracks, gains: initialGains, changes }));
        if (tracks.length) await fs.unlink(join(dir, "tracks.mp4.undo"));
        await fs.mkdir(projects, { recursive: true });
        project = join(projects, basename(dir));
        await fs.writeFile(
          project,
          JSON.stringify({
            hash: await fingerprint(file),
            stemId: tracks.length ? await identity(join(dir, "tracks.mp4")) : undefined,
            stemsFailed: warning === "stems",
            audioIssue,
            fps: config.fps,
            burned,
            folder,
            elapsed,
            box: size,
          }),
        );
      } catch {
        warning = "failed";
      }
    await showResult(size, initialGains, config.fps, burned);
  }
  /** 启动失败只撤销本轮空登记，有录制数据时保留恢复入口。 */
  async function cleanupStart(directory: string, registration: string) {
    if (!directory) return;
    const names = await fs.readdir(directory);
    if (names.some((name) => name !== "pending")) return;
    await fs.rm(join(directory, "pending"), { force: true });
    await fs.rmdir(directory);
    if (registration) await fs.rm(registration, { force: true });
  }
  /** 恢复准备页，只清理新段空目录。旧段仍由启动恢复登记保护。 */
  async function resetStart() {
    if (dir !== previous?.dir) await cleanupStart(dir, entry).catch(() => {});
    win.setContentProtection(false);
    win.setIgnoreMouseEvents(false);
    release();
    phase = recordingStep(phase, "reset");
    finishSave(gate, !elapsed && !previous);
    win.show();
    emit({ restartRetained: !!previous });
  }
  /** 每段使用新编号，禁止覆盖同名原片。 */
  async function start(c: Config) {
    if (phase !== "prepare" || !ready || !validConfig(c, devices)) throw Error("invalid");
    const { box: checked, parts } = region(c.box, screens);
    if (
      masks.some((m, i) => JSON.stringify(m) !== JSON.stringify(c.marks[i])) ||
      (masks.length && ["x", "y", "w", "h"].some((k) => checked[k as keyof Box] !== box[k as keyof Box]))
    )
      throw Error("mask");
    phase = recordingStep(phase, "start");
    // 检查设备期间就锁定参数，防止浮条展示的设置和实际录制不一致。
    preview();
    dir = entry = "";
    controls();
    emit({ restartConfig: previous ? c : undefined, restartRetained: false, closing: false });
    const encoding = await checkMode(c);
    warning = "";
    discard = restart = false;
    events = [];
    ids = [];
    tracks = [];
    changes = [];
    audioIssue = undefined;
    stemsFailed = false;
    stemScan = undefined;
    config = c;
    initialGains = c.gains.slice();
    initialMarks = c.marks;
    allowed = { clicks: c.clicks, keys: c.keys };
    if ((await space(folder)) < reserve * 2) throw Error("space");
    const id = randomUUID();
    file = join(folder, "CodexFlow-" + id + ".mp4");
    const directory = join(folder, ".CodexFlow", id);
    const registry = join(app.getPath("userData"), "recording-pending");
    const registration = join(registry, id);
    await fs.mkdir(registry, { recursive: true });
    await fs.mkdir(join(folder, ".CodexFlow"), { recursive: true });
    await fs.mkdir(directory);
    dir = directory;
    await run(helper, ["protect"], { cwd: dir, windowsHide: true, timeout: 5000 });
    await fs.writeFile(join(dir, "pending"), String(process.pid), { flag: "wx" });
    await fs.writeFile(registration, folder, { flag: "wx" });
    entry = registration;
    hiddenOnly = !c.showControls && !(await shield());
    screen.on("display-removed", stop);
    screen.on("display-metrics-changed", stop);
    powerMonitor.on("suspend", stop);
    powerMonitor.on("lock-screen", stop);
    if (hiddenOnly) {
      if (!keys.includes("Ctrl+Alt+F10") && !tray && !recordingTray.icon) throw Error("protection");
      win.hide();
    }
    // Windows 会吞掉不可聚焦窗口的鼠标按下消息，只交还焦点，保留浮条点击。
    win.blur();
    win.setIgnoreMouseEvents(true);
    // 交还输入焦点后，全屏应用可能重新盖住浮条。
    if (!hiddenOnly) win.moveTop();
    const proc = (child = spawn(helper, ["record"], { cwd: dir, windowsHide: true }));
    let error = "", backlogMs = 0, peakRate = 0, previousBytes = 0, previousTime = Date.now();
    proc.stdin.on("error", () => {});
    proc.stderr.resume();
    proc.once("error", () => {
      error = "helper";
    });
    createInterface({ input: proc.stdout }).on("line", (line) => {
      const [op, a, b, d, label] = line.split(" ");
      if (op === "error") error = a;
      if (op === "warning") {
        warning = a;
        if (a === "stems") stemsFailed = true;
        if ((a === "stems" || a === "audio") && b && d) audioIssue = { source: +b, ms: +d };
        emit();
      }
      if (op === "lost" && phase !== "saving") {
        phase = recordingStep(phase, "lost");
        warning = "app";
        if (!hiddenOnly) showBar();
        emit({ hidden: hiddenOnly });
        void run(helper, ["sources"], { windowsHide: true, timeout: 5000 })
          .then((r) => {
            if (child === proc) {
              devices = JSON.parse(r.stdout);
              updateTray();
              const prefs = getSettings().notifications;
              if (hiddenOnly && prefs?.system !== false) (recordingTray.icon ?? tray)?.displayBalloon({ title: "CodexFlow",
                content: (recordingTray.labels ?? trayLabels(app.getLocale())).lost, noSound: prefs?.sound === false });
              emit({ devices });
            }
          })
          .catch(() => {});
      }
      if (op === "selected") {
        warning = "";
        updateTray();
        emit();
      }
      if (op === "track") ids[+a] = +b;
      if (op === "marks") acknowledge?.(true);
      if (op === "gain") {
        config.gains[+b] = +d;
        if (ids.length) changes.push([+a, +b, +d]);
      }
      if (
        op === "event" &&
        c.editable &&
        label &&
        (label.length === 1 ? c.clicks : c.keys) &&
        +a >= 0 &&
        +b >= 0 &&
        +b < c.box.w &&
        +d >= 0 &&
        +d < c.box.h
      )
        events.push({ time: +a, x: +b, y: +d, label });
      if (op === "time") {
        backlogMs = Number(b) || 0;
        if (phase === "starting") {
          phase = recordingStep(phase, "ready");
          emit({ hidden: hiddenOnly });
          if (previous) {
            const old = previous;
            previous = undefined;
            void fs.rm(old.dir, { recursive: true }).then(() => fs.unlink(old.entry)).catch(() => {
              warning = "failed";
              emit();
            });
          }
          scan = watch(join(dir, "part.mp4"));
          if (ids.length) stemScan = watch(join(dir, "tracks.mp4"));
          finish();
          if (gate.requested) stop();
        }
        elapsed = +a;
        emit({ micPeak: Number(d) || 0 });
      }
    });
    proc.once("close", (code) => {
      acknowledge?.(false);
      ink?.destroy();
      win.setShape([]);
      win.setContentProtection(false);
      win.setIgnoreMouseEvents(false);
      if (!elapsed && (error || (previous && phase === "starting"))) {
        child = undefined;
        warning = error || "failed";
        void resetStart();
        return;
      }
      const segment = gate;
      const completedStemScan = stemScan;
      void complete(error || (code !== 0 ? "interrupted" : "")).catch((reason) => {
        phase = recordingStep(phase, "failure");
        warning = reason?.message === "space" ? "space" : "fragment";
        win.show();
        emit({ file: dir });
      }).finally(() => { finishSave(segment, published); void completedStemScan?.terminate(); });
    });
    proc.stdin.write(JSON.stringify({ ...c, ...checked, parts, ...encoding, bar }) + "\n");
    setTimeout(() => {
      if (child === proc && phase === "starting") {
        error = "native";
        proc.kill();
      }
    }, 15000).unref();
    timer = setInterval(async () => {
      send("ping");
      const free = await space(folder).catch(() => 0);
      if (child !== proc) return;
      const bytes =
        (await fs.stat(join(dir, "part.mp4")).catch(() => ({ size: 0 }))).size +
        (ids.length ? (await fs.stat(join(dir, "tracks.mp4")).catch(() => ({ size: 0 }))).size : 0);
      const now = Date.now();
      peakRate = Math.max(peakRate, ((bytes - previousBytes) * 1000) / Math.max(1, now - previousTime));
      previousBytes = bytes;
      previousTime = now;
      // 每包预留 64 位偏移、大小和最坏情况下的独立时长表项。
      const indexBytes = Math.ceil(elapsed / 1000) * (c.fps + (ids.length + 1) * 47) * 24;
      if (free < reserve + indexBytes + peakRate * (5 + backlogMs / 1000)) {
        warning = "space";
        stop();
      } else emit({ free, rate: peakRate });
    }, 2000);
  }
  ipcMain.handle(channel, async (event, op, v) => {
    if (event.sender !== web || event.senderFrame !== web.mainFrame) throw Error("forbidden");
    try {
      if (op === "shape") {
        if (phase !== "recording" && phase !== "paused" && phase !== "result") return;
        if (!Array.isArray(v) || v.length > 10 || !v.every(r => r &&
          [r.x, r.y, r.width, r.height].every(n => Number.isInteger(n) && Math.abs(n) <= 65536) &&
          r.width > 0 && r.height > 0)) throw Error("invalid");
        // 操作系统直接命中按钮，无需等远程鼠标先送来移动事件。
        win.setShape(v.map(({ x, y, width, height }) => ({ x, y, width, height })));
        win.setIgnoreMouseEvents(false);
        return;
      }
      if (op === "close") {
        if (phase === "prepare" && v && !masks.length) {
          // 拖入错位屏空隙后仍可退出，截图保留上次有效选区。
          try { back = region(v, screens).box; } catch { back = undefined; }
        }
        win.close();
        return;
      }
      if (op === "init" && restoring) {
        restoring = false;
        return {
          ...geometry,
          masks,
          folder,
          devices,
          free: await space(folder),
          config,
          allowed,
          status: { phase, elapsed, warning, keys, shortcutsDisabled: recordingTray.disabled, file, events, tracks, changes, hidden: !win.isVisible(), url: "cfmovie://" + token + "/" },
        };
      }
      if (phase === "prepare") {
        if (op === "toolbar" && (v === "auto" || v === "show" || v === "hide")) {
          await fs.writeFile(preference, v);
          toolbar = v;
          return;
        }
        if (op === "checkMode") {
          const mode = await checkMode(v);
          return mode.icq || (mode.nv ? mode.minQP : mode.quality);
        }
        if (op === "reopen") {
          await reopen();
          return;
        }
        if (op === "meter") {
          preview(v);
          return;
        }
        if (op === "init" || op === "folder") {
          ready = false;
          if (op === "folder") {
            const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory"] });
            if (!r.canceled) {
              await space(r.filePaths[0]);
              folder = r.filePaths[0];
              await fs.writeFile(settings, folder);
            }
          }
          if (!/^[a-z]:[\\/]/i.test(folder)) throw Error("folderError");
          await fs.mkdir(folder, { recursive: true });
          await fs.access(folder, 2);
          const probe = join(folder, ".CodexFlow", randomUUID());
          await fs.mkdir(probe, { recursive: true });
          try {
            await run(helper, ["protect"], { cwd: probe, windowsHide: true, timeout: 3000 });
          } finally {
            await fs.rmdir(probe);
          }
          devices = JSON.parse((await run(helper, ["sources"], { windowsHide: true, timeout: 5000 })).stdout);
          const free = await space(folder);
          ready = true;
          return { ...geometry, masks, folder, devices, free, toolbar };
        }
        if (op === "start") {
          await start(v);
          return;
        }
      }
      if (child) {
        if (op === "stop") return stop();
        if (phase !== "paused" && phase !== "recording") throw Error("invalid");
        if (op === "target" && phase === "paused" && warning === "app") {
          const target = devices.find((d) => d.pid && d.pid === v);
          if (!target) throw Error("invalid");
          return send(op, { pid: target.pid, birth: target.birth });
        }
        if (op === "typing" && typeof v === "boolean") {
          if (v) win.focus();
          else win.blur();
          return;
        }
        if (op === "pause") {
          win.blur();
          return pause();
        }
        if (op === "hide") {
          ink?.hide();
          emit({ hidden: true });
          return win.hide();
        }
        if (op === "discard" || op === "restart") {
          if (gate.requested) return;
          discard = op === "discard";
          restart = op === "restart";
          return stop();
        }
        if (op === "marks") {
          if (acknowledge || !child.stdin.writable || !validMarks(v, config.box) ||
              !masks.every((m, i) => JSON.stringify(m) === JSON.stringify(v[i]))) {
            if (phase === "recording") pause();
            throw Error("markFailed");
          }
          return new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => acknowledge?.(false), 3000);
            acknowledge = (ok) => {
              clearTimeout(timeout);
              acknowledge = undefined;
              if (!ok) {
                stop();
                reject(Error("markFailed"));
                return;
              }
              config.marks = v;
              resolve();
            };
            send(op, { marks: v });
          });
        }
        if (
          op === "gain" &&
          Number.isInteger(v.i) &&
          config.gains[v.i] >= 0 &&
          Number.isInteger(v.gain) &&
          v.gain >= 0 &&
          v.gain <= 200
        )
          return send(op, { i: v.i, gain: v.gain });
        if (op === "input") {
          if (typeof v.clicks !== "boolean" || typeof v.keys !== "boolean" ||
              (v.clicks && !allowed.clicks) || (v.keys && !allowed.keys)) throw Error("invalid");
          config.clicks = allowed.clicks && v.clicks === true;
          config.keys = allowed.keys && v.keys === true;
          return send(op, { clicks: config.clicks, keys: config.keys });
        }
        throw Error("invalid");
      }
      if (op === "reveal" && phase === "failed") {
        shell.showItemInFolder(dir);
        return;
      }
      if (phase !== "result") throw Error("invalid");
      if (op === "retained") {
        const source = join(dir, "part.mp4");
        if (!existsSync(source)) throw Error("missing");
        shell.showItemInFolder(source);
        return;
      }
      if (op === "removeCue" || op === "restoreCues") {
        if (updating || partial || (op === "removeCue" ? !Number.isInteger(v) || !events[v] : originalEvents.length <= events.length)) throw Error("invalid");
        updating = true;
        const path = join(dir, "edit.json"),
          temp = join(dir, randomUUID() + ".tmp");
        try {
          const data = JSON.parse(await fs.readFile(path, "utf8"));
          // 另一窗口已改动时拒绝覆盖，避免恢复被删除的提示。
          if (JSON.stringify(data.events) !== JSON.stringify(events)) throw Error("missing");
          if (op === "removeCue") data.events.splice(v, 1);
          else data.events = originalEvents;
          const json = JSON.stringify(data);
          await fs.writeFile(temp, json, { flag: "wx", flush: true });
          await fs.rename(temp, path);
          events = data.events;
          emit({
            events,
            removed: originalEvents.length - events.length,
            bytes: Buffer.byteLength(json) + (await fs.stat(join(dir, "tracks.mp4")).catch(() => ({ size: 0 }))).size,
          });
        } finally {
          updating = false;
          await fs.rm(temp, { force: true });
        }
        return;
      }
      if (op === "delete") {
        if (updating || partial) throw Error("invalid");
        if (project) await fs.rm(project, { force: true });
        for (const name of ["edit.json", "tracks.mp4", "tracks.mp4.undo"])
          await fs.rm(join(dir, name), { force: true });
        tracks = [];
        events = [];
        originalEvents = [];
        emit({ tracks, events, bytes: 0, removed: 0 });
        return;
      }
      if (op === "create" && typeof v === "boolean" && !partial && !updating) {
        if (exports.get(file) !== await identity(file)) throw Error("missing");
        const stems = join(dir, "tracks.mp4");
        if (tracks.length && stemId !== await identity(stems)) throw Error("missing");
        if (await space(folder) < reserve) throw Error("space");
        output = join(folder, "CodexFlow-" + randomUUID() + (v ? ".m4a" : ".mp4"));
        partial = join(dir, randomUUID() + ".mp4");
        saving = await fs.open(partial, "wx");
        return;
      }
      if (
        op === "write" &&
        saving &&
        v.data instanceof Uint8Array &&
        v.data.length <= 16777216 &&
        Number.isSafeInteger(v.position) &&
        v.position >= 0
      ) {
        if ((await space(folder)) < reserve + v.data.length) throw Error("space");
        if ((await saving.write(v.data, 0, v.data.length, v.position)).bytesWritten !== v.data.length)
          throw Error("space");
        return;
      }
      if (op === "seal" && saving) {
        await saving.sync();
        await saving.close();
        saving = undefined;
        return;
      }
      if (op === "publish" && partial && !saving) {
        await fs.link(partial, output);
        exports.set(output, await identity(output));
        await cancel();
        return output;
      }
      if (op === "cancel") {
        await cancel();
        return;
      }
      const path = v || file;
      if (!["reveal", "copy", "path", "saveAs", "fileBytes"].includes(op)) throw Error("invalid");
      if (!exports.has(path) || !existsSync(path) || exports.get(path) !== await identity(path)) throw Error("missing");
      if (op === "fileBytes") return (await fs.stat(path)).size;
      if (op === "saveAs") {
        const choice = await dialog.showSaveDialog(win, {
          defaultPath: join(folder, basename(path, ".mp4") + "-copy.mp4"),
          filters: [{ name: "MP4", extensions: ["mp4"] }],
        });
        if (choice.canceled || !choice.filePath) return false;
        // 对话框可能停留很久。再次核对源文件，且禁止覆盖原片或已有副本。
        if (exports.get(path) !== await identity(path)) throw Error("missing");
        await fs.copyFile(path, choice.filePath, 1);
        return true;
      }
      if (op === "reveal") shell.showItemInFolder(path);
      if (op === "copy") await run(helper, ["copy", path], { windowsHide: true, timeout: 5000 });
      if (op === "path") clipboard.writeText(path);
    } catch (e) {
      if (op === "start" && phase === "starting" && !child && (e as Error).message !== "invalid") {
        await resetStart();
      }
      throw Error(
        e instanceof Error && /^(space|mask|markFailed|missing|bounds|protection|hardware|refresh|hdr)$/.test(e.message)
          ? e.message
          : "failed",
      );
    }
  });
  win.on("close", (e) => {
    if (!published && (child || phase === "saving" || phase === "starting")) {
      e.preventDefault();
      if (phase === "recording") pause();
      if (phase === "paused") emit({ closing: true });
    }
  });
  win.once("closed", () => {
    ink?.destroy();
    if (active === token) active = "";
    finishSave(gate, published);
    ipcMain.removeHandler(channel);
    preview();
    release();
    void cancel();
    if (!editor.isDestroyed()) {
      editor.show();
      editor.focus();
    }
  });
  web.on("render-process-gone", () => {
    ink?.destroy();
    if (!child) {
      if (phase !== "saving") win.destroy();
      return;
    }
    if (restoring) {
      stop();
      return;
    }
    restoring = true;
    web.reload();
    setTimeout(() => {
      if (restoring) stop();
    }, 5000).unref();
  });
  const url = new URL("capture.html", editor.webContents.getURL());
  url.search = "?recording=1";
  url.hash = "";
  try {
    // 复用贴图助手按物理像素定位，绕开系统将无框窗限制到工作区的行为。
    const place = run(
      join(__dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked"), "../desktop-capture.exe"),
      ["pin", String(win.getNativeWindowHandle().readUInt32LE()), String(process.pid)],
      { windowsHide: true, timeout: 3000 },
    );
    place.child.stdin?.on("error", () => {});
    place.child.stdin?.end([viewport.x, viewport.y, viewport.w, viewport.h].join(" ") + "\n");
    await place;
    // 准备菜单必须能在远程桌面和屏幕共享中操作，开录时才排除浮条。
    await win.loadURL(url.href);
    win.show();
    win.moveTop();
    win.focus();
    editor.hide();
    return { closed };
  } catch {
    win.destroy();
    throw Error("helper");
  }
}
