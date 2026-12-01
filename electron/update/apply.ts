import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, dialog } from "electron";
import { atomicWrite, disk, rejectReparsePoints, statPath, UpdateFailure, updateFailure, verifyPackageIdentity, writeJson } from "./files";
import { backupPath, journalPath, restoreInstallDir, swapInstallDir } from "./swap";
import { validateHelper, writeRecoveryShortcut } from "./transfer";
import { UPDATE_EXE, type ApplyJobV1, type UpdateResult } from "./types";
import { currentIdentity, liveIdentities, liveRegistrations, readJob, readResult, readTransfer, withUpdateLock, type Workspace } from "./workspace";

/** 生成帮助窗的纯文本内容，文件路径和错误信息不可成为 HTML。 */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]!));
}

/** 显示独立于正常应用设置的轻量更新窗。 */
async function showProgress(zh: boolean, version: string): Promise<BrowserWindow> {
  await app.whenReady();
  const title = zh ? `正在更新 CodexFlow 至 v${version}…` : `Updating CodexFlow to v${version}…`;
  const win = new BrowserWindow({
    width: 408, height: 152, resizable: false, minimizable: false, maximizable: false,
    closable: false, autoHideMenuBar: true, title: "CodexFlow", center: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const icon = await app.getFileIcon(process.execPath, { size: "normal" }).catch(() => undefined);
  const image = icon ? `<img width="32" height="32" alt="" src="${icon.toDataURL()}">` : "";
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><style>html{color-scheme:light dark}body{font:16px system-ui;margin:22px}header{display:flex;align-items:center;gap:10px}progress{width:100%;margin-top:14px}</style><header>${image}<strong>${escapeHtml(title)}</strong></header><progress aria-label="${escapeHtml(title)}"></progress>`,
  ));
  return win;
}

/** helper 的日志放在受管工作区内，日志写失败时仍继续恢复。 */
function log(work: Workspace, message: string): void {
  try {
    const file = path.join(work.root, "apply.log");
    rejectReparsePoints([file]);
    statPath(file);
    disk.appendFileSync(file, `[${new Date().toISOString()}] [update] ${message}\n`, "utf8");
  } catch {}
}

/** 等待这个任务已登记的旧进程全部退出，创建时间不同的 PID 不算原进程。 */
async function waitForOldProcesses(work: Workspace, job: ApplyJobV1): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (await withUpdateLock(work, () => liveRegistrations(work).length > 0 || liveIdentities([job]).length > 0)) {
    if (Date.now() >= deadline) throw new UpdateFailure("busy");
    await delay(250);
  }
}

/** 先发布最终结果，再消费就绪标记，下次退出不会重复安装。 */
function finishTask(work: Workspace, job: ApplyJobV1, status: UpdateResult["status"], error?: string): void {
  const result: UpdateResult = { taskId: job.taskId, from: job.from, to: job.to, status, error };
  writeJson(path.join(work.root, "result.json"), result);
  try {
    disk.rmSync(path.join(work.root, "ready.json"), { force: true });
    disk.rmSync(path.join(work.root, "recovery-required.json"), { force: true });
  } catch (cleanupError) {
    log(work, `deferred cleanup: ${String(cleanupError)}`);
  }
  log(work, `${job.taskId} ${status}${error ? " " + error : ""}`);
}

/** 写下可能中断的恢复位置，双击快捷方式即可重试。 */
function recoveryDetails(work: Workspace, job: ApplyJobV1, error: unknown): string {
  const link = path.join(work.root, "Recover CodexFlow.lnk");
  const backup = backupPath(work, job);
  const file = String(error instanceof Error ? error.message : error);
  const text = `Failed file / 失败文件: ${file}\nBackup / 备份: ${backup}\nRecovery / 恢复入口: ${link}`;
  writeJson(path.join(work.root, "recovery-required.json"), { taskId: job.taskId, file, backup });
  log(work, `recoveryRequired ${text}`);
  return text;
}

/** 使用仓库约定的参数重启已经核验的安装目录，避免继承 helper 的工作目录。 */
async function relaunch(work: Workspace, job: ApplyJobV1): Promise<void> {
  if (!job.relaunch) return;
  const child = spawn(path.join(work.target, UPDATE_EXE), job.args, {
    cwd: work.target, detached: true, stdio: "ignore", windowsHide: false,
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.on("error", reject);
  });
  child.unref();
}

/** 只在有效的暂存任务中启动更新助手，恢复未完成前保留全部材料。 */
export async function runApplyUpdate(argument: string): Promise<void> {
  const { work, job, stage } = validateHelper(argument);
  const zh = job.locale.toLowerCase().startsWith("zh");
  const profile = path.join(work.root, `helper-profile-${job.taskId}`);
  rejectReparsePoints([profile]);
  if (statPath(profile) && !statPath(profile)?.isDirectory()) throw new UpdateFailure("file_conflict", profile);
  disk.mkdirSync(profile, { recursive: true });
  app.commandLine.removeSwitch("user-data-dir");
  app.commandLine.appendSwitch("user-data-dir", profile);
  app.setPath("userData", profile);
  await withUpdateLock(work, () => {
    if (readJob(work)?.taskId !== job.taskId || readResult(work)?.taskId === job.taskId) throw new UpdateFailure("busy");
    const id = currentIdentity();
    const helper = readTransfer(work, job)?.helper;
    if (helper && helper.pid !== id.pid && liveIdentities([helper]).length) throw new UpdateFailure("busy");
    if (!statPath(journalPath(work, job)) && !helper) throw new UpdateFailure("busy");
    writeJson(path.join(work.root, "transfer.json"), { taskId: job.taskId, helper: id });
  });
  const win = await showProgress(zh, job.to);
  let errorText: string | undefined;
  try {
    await waitForOldProcesses(work, job);
    if (!statPath(journalPath(work, job))) {
      try {
        verifyPackageIdentity(work.target, job.from);
        writeRecoveryShortcut(work, stage);
        atomicWrite(path.join(work.root, "RECOVERY.txt"),
          "如果更新中断，请关闭占用文件的程序，双击 Recover CodexFlow.lnk 恢复旧版本。\n"
          + "If the update was interrupted, close apps using these files and open Recover CodexFlow.lnk.\n");
        await swapInstallDir(work, job, stage);
        verifyPackageIdentity(work.target, job.to);
        await withUpdateLock(work, () => finishTask(work, job, "success"));
      } catch (error) {
        errorText = updateFailure(error, "file_conflict").message;
        if (!statPath(journalPath(work, job))) throw error;
      }
    } else {
      errorText = "Interrupted update / 更新中断";
    }
  } catch (error) {
    if (statPath(journalPath(work, job))) {
      errorText = updateFailure(error, "file_conflict").message;
    } else {
      const failure = updateFailure(error, "busy");
      await withUpdateLock(work, () => {
        disk.rmSync(path.join(work.root, "job.json"), { force: true });
        disk.rmSync(path.join(work.root, "transfer.json"), { force: true });
        writeJson(path.join(work.root, "handoff-error.json"), { taskId: job.taskId, code: failure.code, message: failure.message });
      });
      log(work, `handoff failed: ${failure.message}`);
      if (!liveIdentities([job]).length) {
        verifyPackageIdentity(work.target, job.from);
        await relaunch(work, job);
      }
      app.exit(1);
      return;
    }
  }
  if (errorText) {
    for (;;) {
      try {
        await waitForOldProcesses(work, job);
        await restoreInstallDir(work, job);
        verifyPackageIdentity(work.target, job.from);
        await withUpdateLock(work, () => finishTask(work, job, "rolledBack", errorText));
        break;
      } catch (error) {
        const detail = recoveryDetails(work, job, error);
        const reply = await dialog.showMessageBox(win, {
          type: "error", title: "CodexFlow",
          message: zh ? "更新中断，需要恢复旧版本" : "Update interrupted. Recovery is required.",
          detail, buttons: zh ? ["重试恢复", "关闭"] : ["Retry recovery", "Close"], cancelId: 1,
        });
        if (reply.response !== 0) {
          app.exit(1);
          return;
        }
      }
    }
    const message = zh ? "更新未完成，已恢复旧版本" : "Update not completed. Previous version restored.";
    await win.loadURL("data:text/plain;charset=utf-8," + encodeURIComponent(message));
    await delay(750);
  }
  await relaunch(work, job);
  app.exit(0);
}
