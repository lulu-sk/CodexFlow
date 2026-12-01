import { parentPort, workerData } from "node:worker_threads";
import { inspectZip } from "./download";
import { inspectTree, removeUpdateTree, UpdateFailure, verifyPackage } from "./files";
import { preflightSwap } from "./swap";
import { ensureWorkspace, liveIdentities, liveRegistrations } from "./workspace";

/** 核对解压目录，不把文件清单复制回主进程。 */
function checkTree(directory: string): void {
  inspectTree(directory);
}

const checks = { inspectZip, verifyPackage, preflightSwap, checkTree, removeUpdateTree, ensureWorkspace, liveIdentities, liveRegistrations };
export type UpdateChecks = typeof checks;
type CheckTask = { [K in keyof UpdateChecks]: { command: K; args: Parameters<UpdateChecks[K]> } }[keyof UpdateChecks];

/** 复用下载和交接的原有校验，保留界面可识别的错误码。 */
function verifyInBackground(): void {
  try {
    const task = workerData as CheckTask;
    const result = Reflect.apply(checks[task.command], undefined, task.args);
    parentPort?.postMessage({ ok: true, result });
  } catch (error) {
    parentPort?.postMessage({
      ok: false, code: error instanceof UpdateFailure ? error.code : undefined,
      errno: (error as NodeJS.ErrnoException)?.code, error: String((error as Error)?.message || error),
    });
  }
}

verifyInBackground();
