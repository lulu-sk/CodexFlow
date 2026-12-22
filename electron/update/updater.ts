import path from "node:path";
import { randomBytes } from "node:crypto";
import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import { perfLogger } from "../log";
import { checkSpace, downloadAsset, extractZip, resolveAsset } from "./download";
import { disk, readJson, rejectReparsePointsAsync, statPath, UpdateFailure, updateFailure, writeJson } from "./files";
import { watchPreview } from "./preview";
import { startupUpdate } from "./startup";
import { backupPath } from "./swap";
import { detectEdition, launchHelper, readyForVersion, saveProof, verifyReady } from "./transfer";
import { newerVersion, portableName, UPDATE_TASK, type ApplyJobV1, type ReadyUpdate, type UpdateReply, type UpdateSnapshot } from "./types";
import { isIdentity, readJob, readReady, readResult, readTransfer, registrationPath, stagedRoot, validRelaunchArgs, withUpdateLock, zipPath, type Workspace } from "./workspace";
import { runUpdateCheck } from "./verification";

type UpdateHost = {
  mainWindow: () => BrowserWindow | null;
  isAppWindow: (win: BrowserWindow) => boolean;
  activeSessions: () => number; forceQuit: () => boolean | Promise<boolean>;
  args: () => string[]; locale: () => string;
};

/** 统一记录更新链路的关键事件。 */
function log(message: string): void {
  perfLogger.logAlways(`[update] ${message}`);
}

/** 返回协议响应并保留稳定的错误码。 */
function failed(error: unknown, fallback: NonNullable<UpdateSnapshot["error"]>["code"]): UpdateReply {
  const reason = updateFailure(error, fallback);
  return { ok: false, error: { code: reason.code, message: reason.message } };
}

/** 只清理由当前任务拥有的专用文件，结果单独保留直到主窗口确认。 */
async function cleanTask(work: Workspace, job: ApplyJobV1): Promise<void> {
  const ready = readReady(work);
  if (ready && ready.taskId !== job.taskId) throw new UpdateFailure("busy");
  const proof = path.join(work.proofs, `${job.taskId}.json`);
  const zip = zipPath(work, job.to);
  const download = path.dirname(zip);
  await rejectReparsePointsAsync([download, path.join(work.root, "backup"), path.dirname(work.proofs), work.proofs]);
  statPath(download);
  statPath(path.join(work.root, "backup"));
  for (const dir of [path.join(work.root, `staging-${job.to}`), backupPath(work, job), path.join(work.root, `helper-profile-${job.taskId}`)]) {
    if (statPath(dir)) await runUpdateCheck("removeUpdateTree", [dir]);
  }
  const rootFiles = ["ready.json", "transfer.json", "recovery-required.json", "handoff-error.json", "RECOVERY.txt", "Recover CodexFlow.lnk", "job.json"];
  const files = [zip, proof, ...rootFiles.map((name) => path.join(work.root, name))];
  await rejectReparsePointsAsync(files);
  for (const file of files) {
    statPath(file);
    disk.rmSync(file, { force: true });
  }
}

/** 注册所有窗口共享的状态、下载操作与退出交接。 */
export function registerUpdateIPC(host: UpdateHost): { sessionEnd: () => void; mainLoaded: () => void } {
  const { work, identity, previewFile } = startupUpdate;
  const version = app.getVersion();
  const edition = detectEdition();
  let state: UpdateSnapshot = { edition, phase: "idle", error: startupUpdate.error };
  let controller: AbortController | undefined;
  let sessionEnding = false;
  let quitting = false;
  let restart: ReadyUpdate | undefined;
  let mainLoaded = false;
  const shown = new Map<number, string>();
  const reserve = work && path.join(work.root, "restart.json");
  const claim = work && path.join(work.root, "download-owner.json");

  /** 只发送已变化的快照，避免空闲轮询打扰渲染进程。 */
  function publish(next: UpdateSnapshot) {
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const win of BrowserWindow.getAllWindows()) {
      if (!host.isAppWindow(win) || win.isDestroyed()) continue;
      try {
        win.webContents.send("update:state", state);
        if (win === host.mainWindow() && state.lastResult) shown.set(win.webContents.id, state.lastResult.taskId);
      } catch {}
    }
  }

  /** 合并跨 profile 持久化就绪状态与未确认结果。 */
  function refresh() {
    if (!work || !identity || quitting || controller) return;
    try {
      const result = readResult(work);
      const matches = result && (result.status === "success" ? result.to : result.from) === version;
      const ready = readyForVersion(work, version);
      const error = readJson(path.join(work.root, "handoff-error.json")) as { taskId?: string; code?: UpdateFailure["code"]; message?: string } | undefined;
      const persisted = error?.taskId === ready?.taskId && error?.code ? { code: error.code, message: error.message } : undefined;
      const lastResult = matches && !result?.acknowledged ? result : undefined;
      if (ready && ready.taskId !== result?.taskId) {
        publish({ edition, phase: "ready", version: ready.version, lastResult, error: persisted ?? (state.phase === "ready" ? state.error : undefined) });
      } else if (state.phase === "ready") {
        publish({ edition, phase: "idle", lastResult });
      } else {
        publish({ ...state, lastResult });
      }
    } catch (error) {
      publish({ edition, phase: "error", error: failed(error, "corrupt").error });
    }
  }

  /** 主窗口已加载后，延迟到 helper 退出再清理结束的任务。 */
  async function cleanFinished() {
    if (!work || !identity || !mainLoaded || quitting || controller) return;
    try {
      const job = readJob(work);
      const result = readResult(work);
      if (!job || !result || job.taskId !== result.taskId || (result.status === "success" ? result.to : result.from) !== version) return;
      await withUpdateLock(work, async () => {
        if (!await runUpdateCheck("ensureWorkspace", [work, false]) || readJob(work)?.taskId !== job.taskId || readResult(work)?.taskId !== job.taskId) return;
        const helper = readTransfer(work, job)?.helper;
        if (helper && (await runUpdateCheck("liveIdentities", [[helper]])).length) return;
        await cleanTask(work, job);
        log(`cleanup task=${job.taskId}`);
      }, 500);
    } catch (error) {
      log(`cleanup pending: ${String(error)}`);
    }
  }

  /** 开启更新，锁只覆盖持久化认领和发布，下载期间允许其他 profile 启动。 */
  async function download(target: unknown): Promise<UpdateReply> {
    if (previewFile || quitting || edition !== "portable" || !work) return failed(new UpdateFailure("incompatible_package"), "incompatible_package");
    if (startupUpdate.error) return { ok: false, error: startupUpdate.error };
    if (!identity || !claim || controller) return failed(new UpdateFailure("busy"), "busy");
    if (typeof target !== "string" || !newerVersion(target, version)) return failed(new UpdateFailure("incompatible_package"), "incompatible_package");
    const signal = new AbortController();
    controller = signal;
    let claimed = false;
    let published: UpdateSnapshot | undefined;
    try {
      await withUpdateLock(work, async () => {
        await runUpdateCheck("ensureWorkspace", [work, true]);
        const previous = readJson(claim);
        if (readJob(work) || readJson(reserve!) || (isIdentity(previous) && (await runUpdateCheck("liveIdentities", [[previous]])).length)) throw new UpdateFailure("busy");
        signal.signal.throwIfAborted();
        const ready = readyForVersion(work, version);
        if (ready && ready.taskId !== readResult(work)?.taskId) throw new UpdateFailure("busy");
        const probe = path.join(work.target, `.cf-update-probe-${randomBytes(8).toString("hex")}`);
        disk.closeSync(disk.openSync(probe, "wx"));
        disk.unlinkSync(probe);
        writeJson(claim, identity);
        claimed = true;
      });
      publish({ edition, phase: "downloading", version: target, lastResult: state.lastResult });
      const zip = zipPath(work, target);
      const folder = path.dirname(zip);
      await rejectReparsePointsAsync([folder], signal.signal);
      if (statPath(folder) && !statPath(folder)?.isDirectory()) throw new UpdateFailure("file_conflict", folder);
      disk.mkdirSync(folder, { recursive: true });
      const prefix = portableName(target) + ".zip";
      const extras = disk.readdirSync(folder).filter((name) =>
        /^CodexFlow-v\d+\.\d+\.\d+-win-x64-portable\.zip(?:\.part(?:\.json)?)?$/.test(name) && !name.startsWith(prefix));
      await rejectReparsePointsAsync(extras.map((name) => path.join(folder, name)), signal.signal);
      for (const name of extras) {
        const file = path.join(folder, name);
        if (statPath(file)?.isFile()) disk.unlinkSync(file);
      }
      checkSpace(folder, 1);
      const asset = await resolveAsset(target, fetch, signal.signal);
      log(`metadata version=${target} size=${asset.size}`);
      await downloadAsset({
        asset, zip, signal: signal.signal, log,
        onProgress: (received, bytesPerSec) => publish({ ...state, phase: "downloading", received, bytesPerSec, total: asset.size }),
        onVerify: () => publish({ ...state, phase: "verifying", received: asset.size, total: asset.size }),
      });
      signal.signal.throwIfAborted();
      const staging = path.join(work.root, `staging-${target}`);
      if (statPath(staging)) await runUpdateCheck("removeUpdateTree", [staging]);
      signal.signal.throwIfAborted();
      const expanded = await runUpdateCheck("inspectZip", [zip], signal.signal);
      checkSpace(folder, expanded * 2);
      disk.mkdirSync(staging);
      await extractZip(zip, staging, signal.signal);
      signal.signal.throwIfAborted();
      const verified = await runUpdateCheck("verifyPackage", [stagedRoot(work, target), target], signal.signal);
      const ready: ReadyUpdate = { version: target, digest: asset.digest, taskId: randomBytes(16).toString("hex") };
      await withUpdateLock(work, async () => {
        if (quitting || signal.signal.aborted) throw new UpdateFailure("busy");
        await saveProof(work, ready, { version: target, size: asset.size, digest: asset.digest, manifest: verified.manifestDigest }, signal.signal);
        if (quitting || signal.signal.aborted) throw new UpdateFailure("busy");
        disk.rmSync(path.join(work.root, "handoff-error.json"), { force: true });
        writeJson(path.join(work.root, "ready.json"), ready);
      });
      log(`ready version=${target} size=${verified.size} task=${ready.taskId}`);
      published = { edition, phase: "ready", version: target, lastResult: state.lastResult };
      return { ok: true };
    } catch (error) {
      if (signal.signal.aborted) {
        published = { edition, phase: "idle", lastResult: state.lastResult };
        return { ok: true };
      }
      const result = failed(error, "network");
      log(`download failed version=${target} code=${result.error?.code} ${result.error?.message}`);
      published = { edition, phase: "error", version: target, error: result.error, lastResult: state.lastResult };
      return result;
    } finally {
      try {
        if (claimed) await withUpdateLock(work, () => disk.rmSync(claim, { force: true }));
      } catch (error) {
        log(`release download claim: ${String(error)}`);
      }
      controller = undefined;
      if (published) publish(published);
    }
  }

  /** 任务参数由已经生效的配置和当前进程身份重建。 */
  function makeJob(ready: ReadyUpdate, relaunch: boolean): ApplyJobV1 {
    const args = host.args();
    if (!work || !identity || !validRelaunchArgs(args)) throw new UpdateFailure("incompatible_package");
    const locale = host.locale();
    return { ...identity, v: 1, target: work.target, taskId: ready.taskId, from: version, to: ready.version, relaunch, args,
      locale: /^[a-zA-Z0-9-]{1,35}$/.test(locale) ? locale : "en" };
  }

  /** 重启前在保留会话的情况下检查实例、文件和本次确认数。 */
  async function requestRestart(confirmed: unknown): Promise<UpdateReply> {
    if (!work || !identity || !reserve || previewFile || quitting || restart) return failed(new UpdateFailure("busy"), "busy");
    if (confirmed !== undefined && (!Number.isSafeInteger(confirmed) || (confirmed as number) < 0)) return { ok: false };
    try {
      return await withUpdateLock(work, async () => {
        if (!await runUpdateCheck("ensureWorkspace", [work, false]) || readJob(work) || quitting || controller) throw new UpdateFailure("busy");
        const ready = readyForVersion(work, version);
        if (!ready || ready.taskId === readResult(work)?.taskId
          || (await runUpdateCheck("liveRegistrations", [work])).some((entry) => entry.pid !== identity.pid)) {
          throw new UpdateFailure("busy");
        }
        const count = host.activeSessions();
        if (count > (Number(confirmed) || 0)) return { ok: false, activeSessions: count };
        const staged = await verifyReady(work, ready);
        checkSpace(work.root, staged.size);
        await runUpdateCheck("preflightSwap", [work, makeJob(ready, true), staged.root]);
        const finalCount = host.activeSessions();
        if (finalCount > (Number(confirmed) || 0)) return { ok: false, activeSessions: finalCount };
        if (quitting || sessionEnding) throw new UpdateFailure("busy");
        writeJson(reserve, { ...identity, taskId: ready.taskId });
        restart = ready;
        if (!await host.forceQuit()) {
          restart = undefined;
          disk.rmSync(reserve, { force: true });
          throw new UpdateFailure("busy");
        }
        return { ok: true };
      });
    } catch (error) {
      return failed(error, "file_conflict");
    }
  }

  /** 只有最后一个正常退出的实例可以提交交接任务。 */
  async function handoff() {
    if (!work || !identity || !reserve || !claim) return;
    await withUpdateLock(work, async () => {
      if (!await runUpdateCheck("ensureWorkspace", [work, false])) return;
      writeJson(registrationPath(work, identity), { ...identity, leaving: true });
      if (restart) disk.rmSync(reserve, { force: true });
      if (sessionEnding || readJob(work) || (await runUpdateCheck("liveRegistrations", [work])).some((entry) => !entry.leaving)) return;
      const ready = readyForVersion(work, version);
      if (!ready || ready.taskId === readResult(work)?.taskId
        || (restart && restart.taskId !== ready.taskId)) return;
      try {
        const staged = await verifyReady(work, ready);
        checkSpace(work.root, staged.size);
        const job = makeJob(ready, !!restart);
        await runUpdateCheck("preflightSwap", [work, job, staged.root]);
        if (sessionEnding) return;
        await launchHelper(work, job, staged.root);
        log(`handoff task=${job.taskId} target=${job.to} relaunch=${job.relaunch}`);
      } catch (error) {
        const failure = updateFailure(error, "file_conflict");
        writeJson(path.join(work.root, "handoff-error.json"), { taskId: ready.taskId, code: failure.code, message: failure.message });
        throw error;
      }
    });
  }

  /** 仅允许受管应用窗口的顶层页面调用更新 IPC。 */
  function sender(event: IpcMainInvokeEvent): BrowserWindow | null {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && host.isAppWindow(win) && event.senderFrame === event.sender.mainFrame ? win : null;
  }

  ipcMain.handle("update.getState", (event) => {
    const win = sender(event);
    if (!win) return { edition: "unsupported", phase: "idle" };
    refresh();
    if (win === host.mainWindow() && state.lastResult) shown.set(event.sender.id, state.lastResult.taskId);
    return state;
  });
  ipcMain.handle("update.download", (event, args) => sender(event) ? download(args?.version) : { ok: false });
  ipcMain.handle("update.restart", (event, args) => sender(event) ? requestRestart(args?.confirmedSessions) : { ok: false });
  ipcMain.handle("update.cancel", (event) => {
    if (!sender(event) || previewFile || state.phase !== "downloading" || !controller) return { ok: false };
    controller.abort();
    return { ok: true };
  });
  ipcMain.handle("update.ackResult", async (event, args) => {
    const win = sender(event);
    const taskId: unknown = args?.taskId;
    if (!work || !identity || !win || win !== host.mainWindow() || typeof taskId !== "string"
      || !UPDATE_TASK.test(taskId) || shown.get(event.sender.id) !== taskId) return { ok: false };
    try {
      await withUpdateLock(work, async () => {
        await runUpdateCheck("ensureWorkspace", [work, false]);
        const result = readResult(work);
        if (result?.taskId === taskId && !result.acknowledged) writeJson(path.join(work.root, "result.json"), { ...result, acknowledged: true });
      });
      refresh();
      return { ok: true };
    } catch (error) {
      return failed(error, "busy");
    }
  });
  if (previewFile) {
    const dispose = watchPreview(previewFile, (preview) => {
      publish({ ...state, preview });
      for (const win of BrowserWindow.getAllWindows()) {
        if (host.isAppWindow(win) && !win.isDestroyed()) win.webContents.send("update:preview", preview);
      }
    });
    app.once("will-quit", dispose);
  } else if (work && identity) {
    refresh();
    const poll = setInterval(() => { refresh(); void cleanFinished(); }, 2_000);
    poll.unref();
    app.on("will-quit", (event) => {
      if (sessionEnding) return;
      event.preventDefault();
      if (quitting) return;
      quitting = true;
      controller?.abort();
      clearInterval(poll);
      void handoff().catch((error) => {
        log(`handoff failed: ${String(error)}`);
        if (restart && !sessionEnding) app.relaunch({ args: host.args() });
      }).finally(() => {
        // 窗口和退出清理已经完成，防止残留的 Chromium 句柄拖住暂存助手。
        setTimeout(() => process.exit(0), 2_000).unref();
        app.exit(0);
      });
    });
  }
  return {
    sessionEnd: () => { sessionEnding = true; },
    mainLoaded: () => { mainLoaded = true; void cleanFinished(); },
  };
}
