import path from "node:path";
import { Worker } from "node:worker_threads";
import { UpdateFailure } from "./files";
import type { UpdateErrorCode } from "./types";
import type { UpdateChecks } from "./verificationWorker";

/** 在后台完成同步读盘和摘要检查，结束后释放线程及超时计时器。 */
export function runUpdateCheck<K extends keyof UpdateChecks>(
  command: K, args: Parameters<UpdateChecks[K]>, signal?: AbortSignal,
): Promise<ReturnType<UpdateChecks[K]>> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, "verificationWorker.js"), { workerData: { command, args } });
    let stopping = false;
    /** 校验取消时终止线程，确保暂存清理前已释放文件读句柄。 */
    const abort = () => {
      if (stopping) return;
      stopping = true;
      void worker.terminate().then(() => reject(signal?.reason ?? new UpdateFailure("busy")), reject);
    };
    const timer = setTimeout(abort, 120_000);
    signal?.addEventListener("abort", abort, { once: true });
    worker.once("message", (message: { ok: true; result: ReturnType<UpdateChecks[K]> } | { ok: false; code?: UpdateErrorCode; errno?: string; error: string }) => {
      if (stopping) return;
      if (message.ok) resolve(message.result);
      else reject(message.code ? new UpdateFailure(message.code, message.error) : Object.assign(new Error(message.error), { code: message.errno }));
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (!stopping) reject(new Error(`更新校验线程已退出 (${code})`));
    });
  });
}
