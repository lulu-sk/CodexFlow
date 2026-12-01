import path from "node:path";
import os from "node:os";
import { app } from "electron";
import { disk, readJson, statPath, UpdateFailure, updateFailure, writeJson } from "./files";
import { journalPath } from "./swap";
import { detectEdition, launchHelper, verifyReady } from "./transfer";
import { currentIdentity, ensureWorkspace, isIdentity, liveIdentities, readJob, readReady, readResult, readTransfer, registrationPath, withUpdateLock, workspace, type Workspace } from "./workspace";
import type { ProcessIdentity, UpdateSnapshot } from "./types";

export const startupUpdate: {
  work?: Workspace; identity?: ProcessIdentity; error?: UpdateSnapshot["error"];
  previewFile?: string;
} = {};

/** 在任何正常单实例锁或 profile 初始化之前分配独立预览资料目录。 */
function isolatePreview(file: string): void {
  startupUpdate.previewFile = path.resolve(file);
  const temp = disk.mkdtempSync(path.join(os.tmpdir(), "codexflow-update-preview-"));
  app.commandLine.removeSwitch("user-data-dir");
  app.commandLine.appendSwitch("user-data-dir", temp);
  app.setPath("userData", temp);
  process.env.CODEXFLOW_BASE_USERDATA = temp;
  delete process.env.CODEXFLOW_PROFILE;
  process.on("exit", () => {
    try { disk.rmSync(temp, { recursive: true, force: true }); } catch {}
  });
}

/** 安装目录有待恢复任务时拦截正常启动，否则在短锁内登记本次实例。 */
export async function startNormalApp(): Promise<void> {
  const preview = process.env.CODEXFLOW_UPDATE_PREVIEW?.trim();
  if (preview) {
    isolatePreview(preview);
    require("../main");
    return;
  }
  if (detectEdition() === "portable") {
    const work = workspace(path.dirname(process.execPath), app.getPath("appData"));
    startupUpdate.work = work;
    const registered = await withUpdateLock(work, async () => {
      try {
        ensureWorkspace(work, true);
      } catch (error) {
        if (disk.existsSync(path.join(work.root, "job.json"))) throw error;
        const failure = updateFailure(error, "not_writable");
        startupUpdate.error = { code: failure.code, message: failure.message };
        return true;
      }
      const job = readJob(work);
      const result = readResult(work);
      const reserve = path.join(work.root, "restart.json");
      const reservation = readJson(reserve);
      if (isIdentity(reservation) && liveIdentities([reservation]).length) throw new UpdateFailure("busy", "CodexFlow is restarting / CodexFlow 正在重启");
      if (reservation) disk.rmSync(reserve);
      if (job && result?.taskId !== job.taskId) {
        const transfer = readTransfer(work, job);
        const busy = liveIdentities([job, ...(transfer?.helper ? [transfer.helper] : [])]);
        if (busy.length) throw new UpdateFailure("busy", "CodexFlow update is in progress / CodexFlow 正在更新");
        if (statPath(journalPath(work, job))) {
          const ready = readReady(work);
          if (!ready || ready.taskId !== job.taskId) throw new UpdateFailure("corrupt", "ready.json");
          const stage = await verifyReady(work, ready);
          await launchHelper(work, job, stage.root);
          return false;
        }
        disk.rmSync(path.join(work.root, "job.json"));
        disk.rmSync(path.join(work.root, "transfer.json"), { force: true });
      }
      const id = currentIdentity();
      const record = registrationPath(work, id);
      try {
        writeJson(record, id);
      } catch (error) {
        const failure = updateFailure(error, "not_writable");
        startupUpdate.error = { code: failure.code, message: failure.message };
        return true;
      }
      startupUpdate.identity = id;
      process.on("exit", () => {
        try { if (readJson(record)) disk.rmSync(record); } catch {}
      });
      return true;
    });
    if (!registered) {
      app.exit(0);
      return;
    }
  }
  require("../main");
}
