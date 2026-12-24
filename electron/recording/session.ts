import { recordingWindows } from "./storage";
import { getSettings, updateSettings } from "../settings";
import { DEFAULT_CAPTURE, mergeCapture } from "../captureSettings";
import { defaultRecording, panelPreferences, preserveHdr, type RecordingPreferences } from "./preferences";
import { recordingSave, recordingStep, recordingTray, type RecordingPhase } from "../trayRecording";
import { trayLabels } from "../trayLabels";
import { iconFrames } from "../trayIcon";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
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
import { headerOnly } from "./indexer";
import { fragmentView, mediaResponse } from "./mediaResponse";
import type { Box } from "../desktop";
import { checkVideo, encodingModes, recordingFrameLimit, recordingIssue, probeAccepted, probeDelay, screenModes, selectEncoding } from "./encoding";
import { extent, recordingScreens, region, validConfig, validMarks, type Config, type Mark, type Source, type Cue, type RecordingScreen } from "./region";

/** 将最后一帧的起点换算成系统解码器的百纳秒时间戳。 */
function lastStamp(count: number, seconds: number) {
  return String(Math.round(seconds * (count - 1) / count * 10000000));
}

const helper = join(__dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked"), "../recorder.exe");
const run = promisify(execFile);
const reserve = 256 * 1024 * 1024;
type Encoding = ReturnType<typeof encodingModes>[number];
// 同一应用内重新打开录屏可复用试写，开始时仍重新查询显示器、驱动和磁盘。
const checkedModes = new Map<string, Encoding>();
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
/** 只清理本次独占创建的文件，首写和刷盘都成功后才交给后续流程。 */
async function writeNew(file: string, data: string) {
  const handle = await fs.open(file, "wx");
  try {
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await fs.unlink(file).catch(() => {});
    throw error;
  }
}

/** 线程强制退出时不会执行自身清理。仅移除本段可从原片重建的缓存。 */
async function clearScanCache(dir: string) {
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (/^(?:part|tracks|(?:recover-)?[a-f0-9-]{36})\.mp4\.(?:progress|[a-f0-9-]{36}\.(?:sizes|offsets|runs|keys))$/.test(name))
      await fs.unlink(join(dir, name)).catch(() => {});
  }
}

/** 未产出媒体的启动失败可撤销登记。任何未知文件、分片或回滚记录均保留。 */
async function cleanupEmpty(dir: string, entry: string) {
  const names = await fs.readdir(dir);
  for (const name of names) {
    if (name === "pending") continue;
    if (name !== "part.mp4" && name !== "tracks.mp4") return false;
    const file = join(dir, name), stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 1048576 || !headerOnly(await fs.readFile(file))) return false;
  }
  for (const name of names) if (name !== "pending") await fs.unlink(join(dir, name));
  if (entry) await fs.rm(entry, { force: true });
  await fs.rm(join(dir, "pending"), { force: true });
  await fs.rmdir(dir);
  return true;
}

type RemuxPlan = { fps: number; expected: number; frames?: number; elapsed: number };
/** 正常另存和异常恢复共用轨道、帧数与时长校验。 */
async function convert(dir: string, plan: RemuxPlan, progress?: (ms: number) => void) {
  const { fps, expected, frames, elapsed } = plan;
  if (![15, 30, 50, 60, 120].includes(fps) || ![1, 2].includes(expected)) throw Error("fragment");
  const job = run(helper, [progress ? "remux" : "remux-recover", String(fps)],
    { cwd: dir, windowsHide: true, timeout: 3600000, maxBuffer: 16777216 });
  if (progress) createInterface({ input: job.child.stdout! }).on("line", line => {
    if (line.startsWith("progress ")) progress(Number(line.slice(9)));
  });
  const done = /^converted ([0-9]+) ([0-9]+) ([0-9]+)$/m.exec((await job).stdout);
  if (!done || +done[2] !== expected || !+done[3] || (frames !== undefined &&
      (+done[3] !== frames || +done[3] * 1000 / fps + 1 < elapsed))) throw Error("fragment");
  return { last: lastStamp(+done[3], +done[3] / fps), seconds: +done[1] / 1000 };
}

/** 发布校验通过后撤销登记，原件和回滚记录继续保留。 */
async function retireRecovery(dir: string, entry: string) {
  await fs.unlink(entry);
  if (existsSync(join(dir, "remux.json"))) await fs.unlink(join(dir, "converted.mp4")).catch(() => {});
  for (const name of ["pending", "remux.json.tmp", "remux.json"])
    await fs.unlink(join(dir, name)).catch(() => {});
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
      if (existsSync(join(dir, "active")) || !existsSync(join(dir, "pending"))) continue;
      const [owner, fallback] = (await fs.readFile(join(dir, "pending"), "utf8")).split("\n");
      const pid = Number(owner);
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          continue;
        } catch {
          /* 原进程已退出。 */
        }
      }
      await clearScanCache(dir);
      const published = join(folder, "CodexFlow-" + id + ".mp4");
      if (existsSync(published)) {
        const source = existsSync(join(dir, "converted.mp4")) ? join(dir, "converted.mp4") : part;
        if (!existsSync(source) || await identity(source) === await identity(published)) {
          await retireRecovery(dir, entry);
          continue;
        }
      }
      if (await cleanupEmpty(dir, entry)) continue;
      if (!existsSync(part) || !(await fs.lstat(part)).isFile()) continue;
      original = part;
      const plan = join(dir, "remux.json");
      const remux = existsSync(plan);
      let temp = join(dir, remux ? "retry.mp4" : "recover-" + id + ".mp4"),
        dest = join(folder, "CodexFlow-recovered-" + id + ".mp4");
      // 发布后仍有相同的硬链接，说明只差撤销登记，不能重复复制或覆盖成片。
      const linked = existsSync(temp) && existsSync(dest) && await identity(temp) === await identity(dest);
      if (linked) {
        await retireRecovery(dir, entry);
        notices.push({ title: zh ? "已恢复主视频。" : "Video recovered.", message: dest + "\n" + part });
        for (const suffix of ["", ".undo", ".undo.tmp"]) await fs.rm(temp + suffix, { force: true }).catch(() => {});
        continue;
      }
      for (const suffix of ["", ".undo", ".undo.tmp"]) await fs.rm(temp + suffix, { force: true });
      if ((await space(folder)) < (await fs.stat(part)).size + reserve) throw Error("space");
      let publishedCopy = false;
      try {
        let seconds: number, last: string;
        if (remux) {
          // 未验证的另存文件可能只有前半段，按原登记从原件重新生成。
          ({ seconds, last } = await convert(dir, JSON.parse(await fs.readFile(plan, "utf8"))));
        } else {
          await fs.copyFile(part, temp, 1);
          if (existsSync(part + ".undo")) await fs.copyFile(part + ".undo", temp + ".undo", 1);
          try {
            const info = await index(temp);
            const video = info.tracks.find(t => t.video)!;
            seconds = info.seconds;
            last = lastStamp(video.count, video.seconds);
          } catch (reason) {
            // 磁盘写满时可能连另存登记都未落盘。只对启动时登记的普通分片兜底。
            if (!fallback || (reason as Error).message === "timeline" || existsSync(part + ".undo") || existsSync(temp + ".undo")) throw reason;
            await fs.unlink(temp);
            await fs.rm(plan + ".tmp", { force: true });
            await writeNew(plan + ".tmp", fallback);
            await fs.rename(plan + ".tmp", plan);
            temp = join(dir, "retry.mp4");
            ({ seconds, last } = await convert(dir, JSON.parse(fallback)));
          }
        }
        await run(helper, ["verify", temp, last], { windowsHide: true, timeout: 20000 });
        await fs.link(temp, dest);
        publishedCopy = true;
        await retireRecovery(dir, entry);
        const stems = existsSync(join(dir, "tracks.mp4"));
        notices.push({
          title:
            (zh ? "已恢复主视频，编辑资料可能不完整。" : "Video recovered. Editing data may be incomplete. ") +
            seconds.toFixed(2) +
            " s",
          message: [dest, zh ? "保留的原件" : "Retained source", part,
            stems ? (zh ? "分轨已保留，尚未验证。" : "Separate tracks retained but unverified.") :
              (zh ? "未找到分轨。" : "No separate tracks found."),
            zh ? "恢复片不含可编辑提示。" : "Editable hints are unavailable."].join("\n"),
        });
      } finally {
        if (!publishedCopy || !existsSync(entry)) await fs.rm(temp, { force: true }).catch(() => {});
        await fs.rm(temp + ".undo", { force: true }).catch(() => {});
        await fs.rm(temp + ".undo.tmp", { force: true }).catch(() => {});
      }
    } catch (error) {
      if (original) notices.push({
        title: (error as Error).message === "space" || (error as NodeJS.ErrnoException).code === "ENOSPC"
          ? (zh ? "恢复空间不足，释放空间后重启重试。" : "Free up space and restart to retry recovery.")
          : (zh ? "恢复未完成，原件已保留，下次启动重试。" : "Recovery incomplete. Source retained for the next launch."),
        message: original,
      });
    }
  }
  return notices;
}
/** HEVC 独占写入线程。助手退出后等管道排空，超时只保留完整分片。 */
async function openMux(dir: string, size: Box, fps: number, sound: boolean, hdr: boolean) {
  const id = randomUUID();
  const worker = new Worker(join(__dirname, "mux.js"), { workerData: {
    file: join(dir, "part.mp4"), id, fps, sound, hdr, width: size.w + size.w % 2, height: size.h + size.h % 2,
  } });
  let done = false;
  worker.on("message", (msg) => { if (msg === "done") done = true; });
  const result = new Promise<string>(resolve => {
    worker.once("exit", code => resolve(!code && done ? "" : "fragment"));
    worker.once("error", e => resolve(["slow", "timeline"].includes(e.message) ? e.message : (e as NodeJS.ErrnoException).code === "ENOSPC" ? "space" : "fragment"));
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { void worker.terminate(); reject(Error("slow")); }, 5000);
    worker.once("message", () => { clearTimeout(timer); resolve(); });
    void result.then(() => { clearTimeout(timer); reject(Error("hardware")); });
  });
  return {
    id,
    cancel: () => worker.terminate(),
    /** 管道未连接或写入阻塞时也能结束。 */
    async finish() {
      const timeout = setTimeout(() => void worker.terminate(), 5000);
      try { return await result; } finally { clearTimeout(timeout); }
    },
  };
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
  let timer: NodeJS.Timeout | undefined;
  try {
    const disk = await Promise.race([fs.statfs(folder), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error("space")), 5000);
    })]);
    return disk.bavail * disk.bsize;
  } catch {
    throw Error("space");
  } finally { clearTimeout(timer); }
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
  const { recording: defaults = defaultRecording, shortcuts } = getSettings().capture ?? DEFAULT_CAPTURE;
  let toolbar = defaults.toolbar;
  let folder = defaults.folder || app.getPath("videos");
  /** 只合并用户刚改动的字段，保留其他窗口保存的设置。 */
  function remember(patch: Partial<RecordingPreferences>) {
    if (!Object.keys(patch).length) return;
    const saved = updateSettings({ capture: mergeCapture(getSettings().capture ?? DEFAULT_CAPTURE, { recording: patch }) }).capture?.recording;
    if (!saved || Object.keys(patch).some(k => saved[k as keyof RecordingPreferences] !== patch[k as keyof RecordingPreferences])) throw Error("invalid");
  }
  /** 取交集内部的点，避免共边和负坐标屏的缩放舍入。 */
  function displayAt(p: Box) {
    return screen.getDisplayNearestPoint(screen.screenToDipPoint({ x: p.x + Math.floor(p.w / 2), y: p.y + Math.floor(p.h / 2) }));
  }
  /** 未报告刷新率的屏幕沿用默认档位，跨屏取各屏共同支持的上限。 */
  function maxFps(targets: Electron.Display[]) {
    // Windows 可将 59.95 Hz 报成整数 59，和原生同频采集使用同一档。
    return Math.min(120, ...targets.map(d => d.displayFrequency === 59 ? 60 : d.displayFrequency > 0 ? Math.round(d.displayFrequency) : 60));
  }
  // 物理屏幕换位或缩放后旧遮挡坐标不再可靠，需要重新选区。
  function topology() {
    return JSON.stringify(screen.getAllDisplays().map(d => [d.id, d.bounds, d.scaleFactor, d.rotation]).sort());
  }
  const initialLayout = topology();
  const targets = parts.map(displayAt);
  const limit = maxFps(targets);
  // 浮条放在选区占比最大的屏幕，任务栏只约束浮条。
  const { bounds, workArea, scaleFactor } = targets[0];
  const corner = screen.dipToScreenPoint(workArea);
  const work = { x: corner.x - viewport.x, y: corner.y - viewport.y,
    w: Math.round(workArea.width * scaleFactor), h: Math.round(workArea.height * scaleFactor) };
  const geometry = { work, box, monitor, viewport, joined: joined ? screens : undefined, fps: [120, 60, 30, 15].find(f => f <= defaults.fps && f <= limit) ?? 15 };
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
  recordingWindows.add(token);
  let back: Box | undefined;
  const closed = new Promise<Box | undefined>(resolve => win.once("closed", () => resolve(back)));
  // 试写只属于准备窗口，打开旧视频或退出时不能遗留编码进程和临时文件。
  const pendingModes = new Map<string, Promise<Encoding>>();
  const trials = new AbortController();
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
  let config: Config & { hevc: boolean },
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
    const edit = data.gains ? { events: [], tracks: [], gains: data.gains, changes: [] }
      : JSON.parse(await fs.readFile(join(target, "edit.json"), "utf8"));
    if (!Array.isArray(edit.events) || !Array.isArray(edit.tracks) || !Array.isArray(edit.gains))
      throw Error("missing");
    const stems = join(target, "tracks.mp4");
    if (edit.tracks.length && (!existsSync(stems) || (data.stemId && data.stemId !== await identity(stems)))) {
      edit.tracks = [];
      warning = "stems";
    }
    if (phase !== "prepare") return;
    trials.abort();
    preview();
    dir = target;
    folder = data.folder;
    project = ref;
    file = source;
    elapsed = data.elapsed;
    tracks = edit.tracks;
    audioIssues = data.audioIssues ?? (data.audioIssue ? [data.audioIssue] : []);
    cueLimit = !!data.cueLimit;
    if (data.stemsFailed) warning = "stems";
    changes = Array.isArray(edit.changes) ? edit.changes : [];
    events = edit.events;
    finish();
    await showResult(data.box, edit.gains, data.fps, data.burned, data.hdr);
  }
  /** 分享与剪辑窗口不阻塞下一次录制。 */
  async function showResult(size: Box, gains: number[], fps?: number, burned?: boolean, hdr = false) {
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
    emit({ file, events, tracks, changes, stemsFailed, cueLimit, bytes, retained, url: "cfmovie://" + token + "/", size, gains, fileBytes, fps, burned, hdr });
  }
  let meter: ChildProcessWithoutNullStreams | undefined;
  let meterWarning = false;
  let scan: Worker | undefined;
  let stemScan: Worker | undefined;
  let audioIssues: { source: number; ms: number }[] = [];
  let lastProgress = 0;
  let stemId = "";
  let stemsFailed = false, cueLimit = false;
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
  /** 先识别显卡、驱动和颜色模式，再复用同盘试写结果。 */
  async function checkMode(c: Config) {
    if (!ready || !validConfig(c, devices)) throw Error("invalid");
    if (topology() !== initialLayout) throw Error("display");
    const { box: size, parts, screens: covered } = region(c.box, screens);
    const targets = parts.map(displayAt);
    if (c.fps > maxFps(targets)) throw Error("refresh");
    const destination = folder;
    const query = run(helper, ["adapter"], { windowsHide: true, timeout: 4000 });
    query.child.stdin?.on("error", () => {});
    query.child.stdin?.end(JSON.stringify({ ...size, parts }) + "\n");
    const adapter = await query.then((r) => r.stdout.trim(), (e) => {
      throw Error(/error hdr/.test(e.stdout) ? "hdr" : "hardware");
    });
    const levels = Array.from(adapter.matchAll(/^white ([\d.]+)/gm), m => Number(m[1]));
    if (levels.length !== parts.length || levels.some(w => !Number.isFinite(w) || (w && parts.length > 1))) throw Error("hdr");
    const preserve = preserveHdr(c.output, levels[0]);
    const modes = screenModes(encodingModes(c.fps, process.env.CF_RECORDER_QUALITY, levels[0], preserve), covered.length, adapter);
    const gains = c.gains.map(g => g >= 0 ? 100 : -1);
    const stems = c.stems && gains.filter(g => g >= 0).length > 1;
    if ((await space(destination)) < reserve * 2) throw Error("space");
    const key = JSON.stringify([destination, gains, stems, initialLayout, targets.map(d => [d.id,d.displayFrequency]), adapter, size.w, size.h, c.fps, modes]);
    const encoding = await selectEncoding(modes, (mode,checkAvc) => probeMode(destination, { ...size, parts }, c.fps, mode, gains, stems, checkAvc),
      { modes:checkedModes, pending:pendingModes, key }).catch(error => {
      if (preserve && error.message === "hardware") throw Error("hdr");
      throw error;
    });
    if (destination !== folder || topology() !== initialLayout) throw Error("display");
    return { encoding, key };
  }
  /** 试写、索引和首尾解码全部通过才允许复用策略。 */
  async function probeMode(destination: string, size: Box & { parts: typeof parts }, fps: number, encoding: Encoding, gains: number[], stems: boolean, checkAvc: boolean) {
    const { signal } = trials;
    signal.throwIfAborted();
    const cwd = join(destination, ".CodexFlow", randomUUID());
    await fs.mkdir(cwd);
    try {
      const hdr = encoding.color === 2;
      const sound = gains.some(g => g >= 0);
      const mux = encoding.hevc ? await openMux(cwd, size, fps, sound, hdr) : undefined;
      const probe = run(helper, ["test"], { cwd, signal, windowsHide: true, timeout: 12000 });
      probe.child.stdin?.on("error", () => {});
      // 多写两帧，防止把自然独立的首帧误认为每秒都能裁剪。
      probe.child.stdin?.end(JSON.stringify({ ...size, ...encoding, checkAvc, pipe: mux?.id, fps, seconds: 1 + 2 / fps, gains, stems }) + "\n");
      const result = await probe.catch(async (e) => {
        if (signal.aborted) {
          await mux?.cancel();
          throw signal.reason;
        }
        const reason = await mux?.finish();
        if (reason === "space") throw Error(reason);
        if (e.killed) throw Error("slow");
        if (checkAvc && /error avcLimit/.test(e.stdout)) throw Error("avcLimit");
        if (reason === "slow" || reason === "timeline") throw Error(reason);
        if (/warning slow|error slow/.test(e.stdout)) throw Error("slow");
        throw Error(/error hdr/.test(e.stdout) ? "hdr" : "hardware");
      });
      const reason = await mux?.finish();
      if (reason) throw Error(reason);
      // 原生助手安全收尾后可能正常退出，但没有写满试录帧数。
      if (/^warning slow\r?$/m.test(result.stdout)) throw Error("slow");
      if (!probeAccepted(result.stdout, encoding.legacy)) throw Error("hardware");
      const path = join(cwd, "part.mp4");
      const info = await index(path);
      checkVideo(info.tracks[0], fps, fps + 2);
      const video = info.tracks[0];
      if (info.tracks.length !== 1 + Number(sound) || video.hevc !== encoding.hevc || (encoding.bt709 && video.bt709 === hdr)) throw Error("hardware");
      await run(helper, [hdr ? "verify-hdr" : encoding.color ? "verify-mapped" : "verify-color", path, lastStamp(fps + 2, (fps + 2) / fps)], { signal, windowsHide: true, timeout: 5000 });
      if (stems) {
        const file = join(cwd, "tracks.mp4");
        if ((await index(file)).tracks.length !== gains.filter(g => g >= 0).length) throw Error("hardware");
        await run(helper, ["verify-stems", file], { signal, windowsHide: true, timeout: 5000 });
      }
      return probeDelay(result.stdout, fps);
    } finally {
      // Windows 终止进程后可能稍晚才释放试录文件句柄。
      await fs.rm(cwd, { recursive:true, force:true, maxRetries:5 });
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
        // 回到准备页后，电平预览只能撤销自己的告警。
        if (meterWarning && warning === "audio") warning = "";
        meterWarning = false;
        emit({ levels: line.split(" ").slice(1).map(Number) });
      }
    });
    proc.once("close", () => {
      if (meter === proc) {
        if (!warning) {
          warning = "audio";
          meterWarning = true;
        }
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
      ? { seconds, paused: phase === "paused", lost: warning === "app", pauseKey: shortcuts.pause, keys } : null;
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
    if (!win.isDestroyed()) web.send(channel, { phase, elapsed, warning, audioIssues, keys, shortcutsDisabled: recordingTray.disabled, ...extra });
  }
  /** 准备期间屏幕参数可能变化，重新查询当前选区。 */
  function refreshDisplay() {
    if (phase === "prepare") emit({ recheck: true });
  }
  screen.on("display-metrics-changed", refreshDisplay);
  screen.on("display-removed", refreshDisplay);
  screen.on("display-added", refreshDisplay);
  /** 控制消息只传验证后的字段。 */
  function send(op: string, fields: object = {}) {
    if (child?.stdin.writable) child.stdin.write(JSON.stringify({ op, ...fields }) + "\n");
  }
  let cancelled = false;
  /** 停止命令幂等，超时保留完整分片。 */
  function stop() {
    if (phase === "starting" && !child) cancelled = true;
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
    lastProgress = performance.now();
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
    for (const [key, fn] of [[shortcuts.stop, stop], [shortcuts.pause, pause]] as const) {
      if (!key) continue;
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
    const hint = (combo?: string | null) => keys.find(key => key === combo);
    return [
      { label: l.stop, accelerator: hint(shortcuts.stop), registerAccelerator: false, enabled: active, click: current(stop) },
      { label: phase === "paused" ? l.resume : l.pause, accelerator: hint(shortcuts.pause), registerAccelerator: false, enabled: active && warning !== "app", click: current(pause) },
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
      const assets = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), "build");
      let icon = nativeImage.createFromPath(join(assets, "icon.png"));
      if (icon.isEmpty()) icon = nativeImage.createFromPath(join(assets, "icon.ico"));
      if (icon.isEmpty()) return;
      tray = new Tray(iconFrames(icon, nativeTheme.shouldUseDarkColors, screen.getPrimaryDisplay().scaleFactor).recording[0]);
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
  const views = new Map<string, ReturnType<typeof fragmentView>>();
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
    if (name !== "/export" && url.search === "?fragments") {
      if (!views.has(path)) views.set(path, fragmentView(path));
      try {
        return await mediaResponse(req, path, await views.get(path));
      } catch {
        views.delete(path);
        return new Response(null, { status: 404 });
      }
    }
    return mediaResponse(req, path);
  });
  /** 新段校验并交给发布或下一次重录后，才可删除前一段。 */
  async function retirePrevious() {
    if (!previous) return;
    const old = previous;
    previous = undefined;
    await fs.rm(old.dir, { recursive: true }).then(() => fs.unlink(old.entry)).catch(() => { warning = "failed"; });
  }
  /** 空段和有媒体的段使用同一套重录配置和失败回退。 */
  async function restartSegment() {
    phase = recordingStep(phase, "reset");
    elapsed = 0;
    // 录制中对音量、键鼠和标注的改动只属于旧段。新段沿用开录时的配置。
    const next = { ...config, ...allowed, gains: initialGains.slice(), marks: initialMarks };
    win.showInactive();
    try {
      await start(next);
    } catch (reason) {
      if (child) throw reason;
      warning = reason instanceof Error && /^(space|mask|bounds|protection|hardware|refresh|hdr|display|slow)$/.test(reason.message)
        ? reason.message : "failed";
      await resetStart();
    }
  }
  /** 分轨失败不影响主片，发布前核实轨道数量。 */
  async function complete(error: string, frames: number) {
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
      await retirePrevious();
      win.destroy();
      return;
    }
    if (error && !["space", "slow", "display"].includes(warning)) warning = error;
    const expected = 1 + Number(config.gains.some((g) => g >= 0));
    // 分轨与主片同时建索引和解码，分轨失败仍保留主片。
    const stemFile = join(dir, "tracks.mp4");
    // 主片和分轨都可能需要重建分页，空间不足时优先保住主片。
    const enough = !ids.length || (await space(folder).catch(() => 0)) >= reserve + Math.ceil(elapsed / 1000) * (config.fps + (ids.length + 1) * 47) * 48;
    /** 索引并解码分轨，失败时返回空值。 */
    const readStem = () => index(stemFile, stemScan?.threadId === -1 ? undefined : stemScan).then(async stem => {
      await run(helper, ["verify-stems", stemFile], { windowsHide: true, timeout: 20000 });
      return stem;
    }).catch(() => undefined);
    const pendingStem = enough && ids.length && !stemsFailed && !(restart && !warning) ? readStem() : undefined;
    let publish = part,
      last: string, seconds: number;
    try {
      const result = await index(part, scan?.threadId === -1 ? undefined : scan);
      if (result.tracks.filter((t) => t.video).length !== 1 || result.tracks.length !== expected)
        throw Error("fragment");
      const video = result.tracks.find(t => t.video)!;
      checkVideo(video, config.fps, error ? undefined : frames);
      if (!error && video.seconds * 1000 + 1 < elapsed) throw Error("timeline");
      last = lastStamp(video.count, video.seconds);
      seconds = result.seconds;
    } catch (reason) {
      if (config.hevc || (reason as Error).message === "timeline" || restart) throw reason;
      // 文件头已开始切换时只允许走恢复记录，不再尝试按原始分片读取。
      if (existsSync(part + ".undo")) throw Error("fragment");
      const required = (await fs.stat(part)).size + reserve;
      emit({ required, converted: 0 });
      publish = join(dir, "converted.mp4");
      const plan = { fps: config.fps, expected, frames: error ? undefined : frames, elapsed };
      const marker = join(dir, "remux.json");
      await writeNew(marker + ".tmp", JSON.stringify(plan));
      await fs.rename(marker + ".tmp", marker);
      if ((await space(folder)) < required) throw Error("space");
      ({ seconds, last } = await convert(dir, plan, converted => emit({ converted })));
    }
    scan = undefined;
    await run(helper, ["verify", publish, last], { windowsHide: true, timeout: 20000 });
    if (restart && !warning && !gate.requested) {
      await retirePrevious();
      await stemScan?.terminate();
      stemScan = undefined;
    }
    // 等待分轨期间可能收到退出请求，此时必须发布当前段。
    if (restart && !warning && !gate.requested) {
      previous = { entry, dir };
      await restartSegment();
      return;
    }
    if (ids.length && !stemsFailed)
      try {
        // 重录被退出请求取消时，分轨还没开始读取。
        const stem = await (pendingStem ?? (enough ? readStem() : undefined));
        if (!stem) throw Error("stems");
        tracks = stem.tracks.map((t) => ids.indexOf(t.id));
        if (
          stem.tracks.some((t, i) => t.video || t.id !== i + 2) || tracks.some((i) => i < 0) ||
          tracks.length !== config.gains.filter((g) => g >= 0).length ||
          stem.tracks.some((t) => Math.abs(t.seconds - seconds) > 0.08)
        )
          throw Error();
      } catch {
        tracks = [];
        stemsFailed = true;
      }
    if (stemsFailed && !warning) warning = "stems";
    if (!pendingStem) await stemScan?.terminate();
    await clearScanCache(dir);
    await fs.link(publish, file);
    published = true;
    await retirePrevious();
    // 成片已经发布。撤销登记失败时保留源链接，让恢复流程能核对身份。
    if (await fs.unlink(entry).then(() => true, () => false)) {
      await fs.unlink(publish).catch(() => {});
      if (publish !== part) await fs.unlink(join(dir, "remux.json")).catch(() => {});
      if (publish === part) await fs.unlink(part + ".undo").catch(() => {});
      await fs.unlink(join(dir, "pending")).catch(() => {});
    }
    if (!warning) for (const name of ["health-0.log", "health-1.log"])
      await fs.rm(join(dir, name), { force: true }).catch(() => {});
    elapsed = Math.ceil(seconds * 1000);
    const burned = !config.editable && (allowed.clicks || allowed.keys);
    // 编码器只接受偶数尺寸，预览和导出用补边后的实际帧大小。
    const { w, h } = config.box;
    const size = { x: 0, y: 0, w: w + w % 2, h: h + h % 2 };
    const hasEdit = !!(events.length || tracks.length || stemsFailed);
    try {
      if (hasEdit) await writeNew(join(dir, "edit.json"), JSON.stringify({ events, tracks, gains: initialGains, changes }));
      if (tracks.length) await fs.unlink(join(dir, "tracks.mp4.undo")).catch(() => {});
      await fs.mkdir(projects, { recursive: true });
      project = join(projects, basename(dir));
      await writeNew(
        project,
        JSON.stringify({
          hash: await fingerprint(file),
          gains: hasEdit ? undefined : initialGains,
          stemId: tracks.length ? await identity(join(dir, "tracks.mp4")) : undefined,
          stemsFailed, cueLimit,
          audioIssues,
          fps: config.fps,
          hdr: config.output === "hdr",
          burned,
          folder,
          elapsed,
          box: size,
        }),
      );
    } catch {
      warning ||= "failed";
    }
    await showResult(size, initialGains, config.fps, burned, config.output === "hdr");
  }
  /** 恢复准备页，只清理新段空目录。旧段仍由启动恢复登记保护。 */
  async function resetStart() {
    const retained = !!previous;
    // 失败即撤销自动重录的删除权限，下一次普通开始不再拥有旧段。
    const old = previous;
    previous = undefined;
    if (dir !== old?.dir && dir) await cleanupEmpty(dir, entry).catch(() => {});
    // 首帧前失败时可能仍在录制或暂停状态，先结束再回到准备页。
    phase = recordingStep(recordingStep(phase, "stop"), "reset");
    release();
    finishSave(gate, !elapsed && !retained);
    if (win.isDestroyed()) return;
    win.setContentProtection(false);
    win.setIgnoreMouseEvents(false);
    win.show();
    emit({ restartRetained: retained });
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
    cancelled = false;
    screen.on("display-removed", stop);
    screen.on("display-metrics-changed", stop);
    powerMonitor.on("suspend", stop);
    powerMonitor.on("lock-screen", stop);
    // 检查设备期间就锁定参数，防止浮条展示的设置和实际录制不一致。
    preview();
    dir = entry = "";
    controls();
    emit({ restartConfig: restart || previous ? c : undefined, restartRetained: false, closing: false });
    discard = restart = false;
    const id = randomUUID();
    const directory = join(folder, ".CodexFlow", id);
    const registry = join(app.getPath("userData"), "recording-pending");
    const registration = join(registry, id);
    /** 同时准备独占目录，所有检查都结束后才允许写入或清理。 */
    async function protectDirectory() {
      await Promise.all([fs.mkdir(registry, { recursive:true }), fs.mkdir(join(folder, ".CodexFlow"), { recursive:true })]);
      await fs.mkdir(directory);
      dir = directory;
      await run(helper, ["protect"], { cwd:directory, windowsHide:true, timeout:5000 });
    }
    const [mode, protectedDir, barReady] = await Promise.allSettled([checkMode(c), protectDirectory(), c.showControls || shield()]);
    if (mode.status === "rejected") throw mode.reason;
    if (protectedDir.status === "rejected") throw protectedDir.reason;
    if (barReady.status === "rejected") throw barReady.reason;
    const { encoding, key } = mode.value;
    if (cancelled || win.isDestroyed()) throw Error("display");
    warning = "";
    meterWarning = false;
    elapsed = 0;
    events = [];
    ids = [];
    tracks = [];
    changes = [];
    audioIssues = [];
    stemsFailed = cueLimit = false;
    stemScan = undefined;
    config = { ...c, hevc: encoding.hevc, output: encoding.color === 2 ? "hdr" : "share" };
    initialGains = c.gains.slice();
    initialMarks = c.marks;
    allowed = { clicks: c.clicks, keys: c.keys };
    if ((await space(folder)) < reserve * 2) throw Error("space");
    file = join(folder, "CodexFlow-" + id + ".mp4");
    const fallback = encoding.hevc ? "" : "\n" + JSON.stringify({ fps: c.fps, expected: 1 + Number(c.gains.some(g => g >= 0)), elapsed: 0 });
    await writeNew(join(dir, "pending"), process.pid + fallback);
    await writeNew(registration, folder);
    entry = registration;
    hiddenOnly = !barReady.value;
    if (hiddenOnly) {
      if (!keys.includes(shortcuts.stop ?? "") && !tray && !recordingTray.icon) throw Error("protection");
      win.hide();
    }
    // Windows 会吞掉不可聚焦窗口的鼠标按下消息，只交还焦点，保留浮条点击。
    win.blur();
    win.setIgnoreMouseEvents(true);
    // 交还输入焦点后，全屏应用可能重新盖住浮条。
    if (!hiddenOnly) win.moveTop();
    const mux = encoding.hevc ? await openMux(dir, checked, c.fps, c.gains.some(g => g >= 0), encoding.color === 2) : undefined;
    if (cancelled || win.isDestroyed() || topology() !== initialLayout) {
      await mux?.cancel();
      throw Error("display");
    }
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = child = spawn(helper, ["record"], { cwd: dir, windowsHide: true });
    } catch (reason) {
      await mux?.cancel();
      throw reason;
    }
    let logging = false, logged = 0;
    let frames = 0, initialized = false, stoppedEmpty = false;
    const lastChange = [-1, -1, -1];
    let error = "", backlogMs = 0, peakRate = 0, previousBytes = 0, previousTime = Date.now();
    proc.stdin.on("error", () => {});
    proc.stderr.resume();
    proc.once("error", () => {
      error = "helper";
    });
    createInterface({ input: proc.stdout }).on("line", (line) => {
      const [op, a, b, d, label] = line.split(" ");
      if (op === "health" && !logging && /^health(?: -?\d+){6}$/.test(line)) {
        // 每秒采集数、源时间、替换、重复、编码队列、可用显存、累计写盘和积压毫秒。
        logging = true;
        // 只保留最近两批各一小时的诊断数据。
        const log = join(directory, "health-" + (Math.floor(logged / 3600) % 2) + ".log");
        void fs.writeFile(log, line + " " + previousBytes + " " + backlogMs + "\n", { flag: logged++ % 3600 ? "a" : "w" })
          .catch(() => {}).finally(() => { logging = false; });
      }
      if (op === "stoppedEmpty") stoppedEmpty = true;
      if (op === "stats") frames = Number(a);
      if (op === "paused" && phase === "paused") lastProgress = performance.now();
      if (op === "error") error = recordingIssue(a);
      if (op === "warning") {
        if (a === "slow" || a === "hardware") checkedModes.delete(key);
        if (!["space", "slow", "display"].includes(warning)) warning = recordingIssue(a);
        if (a === "stems") stemsFailed = true;
        if (a === "audio" && b && d && !audioIssues.some(issue => issue.source === +b))
          audioIssues.push({ source: +b, ms: +d });
        emit();
      }
      if (op === "lost" && phase !== "saving") {
        phase = recordingStep(phase, "lost");
        lastProgress = performance.now();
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
      if (op === "selected" && phase === "paused" && /^[0-9]+$/.test(a) && /^[0-9]+$/.test(b)) {
        // 只采用助手实际打开的进程，浮条与托盘重选共用这一份身份。
        config.pid = Number(a);
        config.birth = b;
        warning = "";
        updateTray();
        emit();
      }
      if (op === "track") ids[+a] = +b;
      if (op === "marks") acknowledge?.(true);
      if (op === "gain") {
        const source = +b, previous = changes[lastChange[source]];
        if (ids.length && config.gains[source] !== +d) {
          if (previous?.[0] === +a) previous[2] = +d;
          else if (changes.length < 100000) {
            lastChange[source] = changes.length;
            changes.push([+a, source, +d]);
          } else {
            // 主片仍保留实际混音，避免用不完整的曲线重建声音。
            stemsFailed = true;
            warning ||= "stems";
            emit();
          }
        }
        config.gains[source] = +d;
      }
      if (
        op === "event" && !cueLimit &&
        c.editable &&
        label &&
        (label.length === 1 ? c.clicks : c.keys) &&
        +a >= 0 &&
        +b >= 0 &&
        +b < c.box.w &&
        +d >= 0 &&
        +d < c.box.h &&
        !config.marks.some(m => m.kind === "mask" && +b >= Math.min(m.x, m.u) && +b <= Math.max(m.x, m.u) &&
          +d >= Math.min(m.y, m.v) && +d <= Math.max(m.y, m.v))
      ) {
        // 限制结果页事件列表和保存时的序列化峰值，视频仍可继续录制。
        if (events.length >= 100000) {
          cueLimit = true;
          emit({ cueLimit });
        } else events.push({ time: +a, x: +b, y: +d, label });
      }
      if (op === "time") {
        lastProgress = performance.now();
        backlogMs = Number(b) || 0;
        if (!initialized && ["starting", "recording", "paused"].includes(phase)) {
          initialized = true;
          phase = recordingStep(phase, "ready");
          emit({ hidden: hiddenOnly });
          scan = watch(join(dir, "part.mp4"));
          if (ids.length) stemScan = watch(join(dir, "tracks.mp4"));
          finish();
          if (gate.requested) stop();
        }
        elapsed = +a;
        emit({ micPeak: Number(d) || 0 });
      }
    });
    proc.once("close", async (code) => {
      if (mux) {
        const reason = await mux.finish();
        if (reason && (!error || error === "fragment" || reason === "space" || reason === "slow")) error = reason;
      }
      acknowledge?.(false);
      ink?.destroy();
      win.setShape([]);
      win.setContentProtection(false);
      win.setIgnoreMouseEvents(false);
      const segment = gate;
      if (stoppedEmpty && !elapsed && phase === "saving" && !code) {
        child = undefined;
        release();
        if (discard) {
          await cleanupEmpty(dir, entry).catch(() => {});
          await retirePrevious();
          win.destroy();
        } else if (restart && warning !== "app") {
          await cleanupEmpty(dir, entry).catch(() => {});
          // 空段没有内容可存，也要结算，否则退出会一直等待。
          await restartSegment().finally(() => segment.finish(true));
        } else {
          warning = "empty";
          await resetStart();
        }
        return;
      }
      if (!elapsed && (error || code !== 0 || previous || !frames)) {
        checkedModes.delete(key);
        child = undefined;
        warning = error || "failed";
        void resetStart();
        return;
      }
      const completedScan = scan, completedStemScan = stemScan, completedDir = dir;
      void complete(error || (code !== 0 ? "interrupted" : ""), frames).catch((reason) => {
        phase = recordingStep(phase, "failure");
        if (!["space", "slow", "display"].includes(warning)) warning = reason?.message === "space" ? "space" :
          error || (reason?.message === "timeline" ? "timeline" : "fragment");
        win.show();
        emit({ file: dir });
      }).finally(async () => {
        finishSave(segment, published);
        // 重录可能已启动下一段，始终按本轮捕获的句柄收尾。
        await Promise.allSettled([completedScan?.terminate(), completedStemScan?.terminate()]);
        await clearScanCache(completedDir);
      });
    });
    const maxFrames = recordingFrameLimit(c.fps, c.gains.some(g => g >= 0));
    proc.stdin.write(JSON.stringify({ ...c, ...checked, parts, ...encoding, maxFrames, pipe: mux?.id, bar, ownKeys: keys }) + "\n");
    setTimeout(() => {
      if (child === proc && phase === "starting") {
        error = "native";
        proc.kill();
      }
    }, 15000).unref();
    let checkingSpace = false;
    timer = setInterval(async () => {
      if (child !== proc) return;
      // 录制看帧进度，暂停看助手在主循环内对心跳的应答。
      if ((phase === "recording" || phase === "paused") && performance.now() - lastProgress > 10000) {
        warning = "slow";
        stop();
        return;
      }
      send("ping");
      if (checkingSpace || phase === "saving") return;
      checkingSpace = true;
      const free = await space(folder).catch(() => 0);
      if (child !== proc) return;
      const bytes =
        (await fs.stat(join(dir, "part.mp4")).catch(() => ({ size: 0 }))).size +
        (ids.length ? (await fs.stat(join(dir, "tracks.mp4")).catch(() => ({ size: 0 }))).size : 0);
      checkingSpace = false;
      if (child !== proc) return;
      const now = Date.now();
      peakRate = Math.max(peakRate, ((bytes - previousBytes) * 1000) / Math.max(1, now - previousTime));
      previousBytes = bytes;
      previousTime = now;
      // 每包预留 64 位偏移、大小和最坏情况下的独立时长表项。
      const indexBytes = Math.ceil(elapsed / 1000) * (c.fps + (ids.length + 1) * 47) * 48;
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
          pauseKey: shortcuts.pause, stopKey: shortcuts.stop,
          status: { phase, elapsed, warning, audioIssues, keys, shortcutsDisabled: recordingTray.disabled, file, events, tracks, changes, hidden: !win.isVisible(), url: "cfmovie://" + token + "/" },
        };
      }
      if (phase === "prepare") {
        if (op === "toolbar" && (v === "auto" || v === "show" || v === "hide")) {
          remember({ toolbar: v });
          toolbar = v;
          return;
        }
        if (op === "preferences") return remember(panelPreferences(v));
        if (op === "checkMode") {
          const { encoding: mode } = await checkMode(v);
          return { free: await space(folder), quality: mode.color === 2 ? 1 : mode.icq || (mode.nv ? mode.minQP : mode.quality), color: mode.color, hevc: mode.hevc };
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
              remember({ folder });
            }
          }
          const setup = op === "init" && initialSetup ? initialSetup : prepareDevices(folder);
          initialSetup = undefined;
          const [free, sources] = await setup;
          devices = JSON.parse(sources.stdout);
          ready = true;
          return { ...geometry, masks, folder, devices, free, toolbar, defaults, pauseKey: shortcuts.pause, stopKey: shortcuts.stop };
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
          await fs.rm(temp, { force: true }).catch(() => {});
        }
        return;
      }
      if (op === "trash") {
        // 仅回收窗口打开时核验过的原片，不接收页面传来的任意路径。
        if (updating || partial || v !== undefined) throw Error("missing");
        updating = true;
        try {
          if (exports.get(file) !== await identity(file)) throw Error("missing");
          await shell.trashItem(file);
          if (!win.isDestroyed()) win.close();
        } finally { updating = false; }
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
        const target = join(dir, randomUUID() + ".mp4");
        partial = target;
        try {
          saving = await fs.open(target, "wx");
        } catch (error) {
          partial = "";
          throw error;
        }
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
        e instanceof Error && /^(space|mask|markFailed|missing|bounds|protection|hardware|refresh|hdr|display|slow)$/.test(e.message)
          ? e.message
          : "failed",
      );
    }
  });
  win.on("close", (e) => {
    if (phase === "starting") stop();
    if (!published && (child || phase === "saving" || phase === "starting")) {
      e.preventDefault();
      if (phase === "recording") pause();
      if (phase === "paused") emit({ closing: true });
    }
  });
  win.once("closed", () => {
    cancelled = true;
    trials.abort();
    screen.off("display-metrics-changed", refreshDisplay);
    screen.off("display-removed", refreshDisplay);
    screen.off("display-added", refreshDisplay);
    ink?.destroy();
    recordingWindows.delete(token);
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
  /** 目录保护检查与设备枚举互不依赖，和准备窗口同时开始。 */
  async function prepareDevices(destination: string) {
    if (!/^[a-z]:[\\/]/i.test(destination)) throw Error("folderError");
    return Promise.all([checkFolder(destination), run(helper, ["sources"], { windowsHide:true, timeout:5000 })]);
  }
  /** 试验目录必须可安全写入，失败也清理本次空目录。 */
  async function checkFolder(destination: string) {
    await fs.mkdir(destination, { recursive:true });
    await fs.access(destination, 2);
    const probe = join(destination, ".CodexFlow", randomUUID());
    await fs.mkdir(probe, { recursive:true });
    try {
      await run(helper, ["protect"], { cwd:probe, windowsHide:true, timeout:3000 });
    } finally {
      await fs.rmdir(probe);
    }
    return space(destination);
  }
  let initialSetup: ReturnType<typeof prepareDevices> | undefined = prepareDevices(folder);
  // 页面加载失败时可能没有接收者，正常路径由 init 原样处理失败。
  void initialSetup.catch(() => {});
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
    // 准备菜单必须能在远程桌面和屏幕共享中操作，开录时才排除浮条。
    await Promise.all([place,win.loadURL(url.href)]);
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
