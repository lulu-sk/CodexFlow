// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { Worker } from "node:worker_threads";
import { BUILT_IN_AGENT_PROVIDER_IDS } from "./providers/yolo-presets";
import { discoverInputSkills, type SkillRequest } from "./providers/skillSources";
import type { InputSkill } from "./providers/skillFiles";
export { inputSkill, type InputSkill } from "./providers/skillFiles";

export type InputWindow = { title: string; handle: string; className: string; pid: number; app: string; path: string };

/** 每条记录固定六个以空字符结尾的字段，避免将标题中的换行误作分隔符。 */
export function parseInputWindows(data: string): InputWindow[] {
  const fields = data.split("\0");
  if (fields.pop() !== "" || fields.length % 6) throw Error("Incomplete application list");
  const items: InputWindow[] = [];
  for (let i = 0; i < fields.length; i += 6) {
    const pid = Number(fields[i + 3]);
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error("Invalid process ID");
    items.push({ title: fields[i], handle: fields[i + 1], className: fields[i + 2], pid, app: fields[i + 4], path: fields[i + 5] });
  }
  return items;
}

/** Windows 创建进程本身可能同步阻塞，交给用完即退出的线程，保持主窗口响应。 */
async function runWindowTool(executable: string, args: string[], ipc?: Electron.IpcMain) {
  const worker = new Worker(path.join(__dirname, "inputWindowWorker.js"), { workerData: { executable, args } });
  const cancel = () => worker.postMessage("cancel");
  ipc?.once("utils.cancelInputWindowPick", cancel);
  try {
    const data = await new Promise<string>((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      worker.once("exit", () => reject(Error("Window helper exited without a result")));
    });
    return parseInputWindows(data);
  } finally {
    ipc?.removeListener("utils.cancelInputWindowPick", cancel);
  }
}

let pendingWindows: Promise<InputWindow[]> | undefined;

/** 同时打开多个面板也只枚举一次，完成后不保留应用列表。 */
export async function listInputWindows(executable: string): Promise<InputWindow[]> {
  if (process.platform !== "win32") throw new Error("Windows only");
  return pendingWindows ??= runWindowTool(executable, ["applications"]).finally(() => { pendingWindows = undefined; });
}

let pickingWindow = false;

/** 只允许发起拖动的应用主页面取消拾取，关闭管道让助手先恢复层级再退出。 */
export async function pickInputWindow(executable: string, win: Electron.BrowserWindow) {
  if (process.platform !== "win32" || pickingWindow || !win.isFocused()) throw Error("Unavailable");
  const args = ["pick-window", String(win.getNativeWindowHandle().readUInt32LE()), String(process.pid)];
  pickingWindow = true;
  try {
    return (await runWindowTool(executable, args, win.webContents.mainFrame.ipc))[0];
  } finally {
    pickingWindow = false;
  }
}

const pendingSkills = new Map<string, Promise<InputSkill[]>>();

/** 先验证项目范围，再合并同一环境的并行请求。下次打开时重新读取变动。 */
export async function listInputSkills(args: SkillRequest, roots: string[]) {
  const { provider, root, distro } = args;
  if (!BUILT_IN_AGENT_PROVIDER_IDS.includes(provider) || (root !== undefined && (typeof root !== "string" || !roots.includes(root))) ||
    (args.wsl !== undefined && typeof args.wsl !== "boolean") ||
    (distro !== undefined && distro !== "" && (typeof distro !== "string" || !/^[\w. -]{1,128}$/.test(distro)))) throw new Error("Invalid input");
  const key = JSON.stringify([provider, root, args.wsl, distro]);
  const pending = pendingSkills.get(key);
  if (pending) return pending;
  const result = discoverInputSkills(args).finally(() => pendingSkills.delete(key));
  pendingSkills.set(key, result);
  return result;
}
