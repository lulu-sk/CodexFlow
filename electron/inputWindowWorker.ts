// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { parentPort, workerData } from "node:worker_threads";

// 参数仅由主进程按操作构造。保留原生进程的超时和输出上限，失败时不返回部分列表。
const { executable, args } = workerData as { executable: string; args: string[] };
const picking = args[0] === "pick-window";
const child = execFile(executable, args, {
  windowsHide: true, timeout: picking ? 65000 : 5000, maxBuffer: picking ? 1048576 : 4194304,
}, (error, stdout) => {
  if (!error) parentPort?.postMessage(stdout);
  parentPort?.close();
});

// 取消时关闭管道，给原生助手恢复窗口层级的机会。
if (picking) parentPort?.once("message", () => child.stdin?.destroy());
