// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { BUILT_IN_AGENT_PROVIDER_IDS } from "./providers/yolo-presets";
import { discoverInputSkills, type SkillRequest } from "./providers/skillSources";
import type { InputSkill } from "./providers/skillFiles";
export { inputSkill, type InputSkill } from "./providers/skillFiles";

export type InputWindow = { title: string; handle: string; className: string; pid: number; app: string; path: string };

/** 独立的窗口信息请求，不启动截图流程。 */
export async function listInputWindows(executable: string): Promise<InputWindow[]> {
  if (process.platform !== "win32") throw new Error("Windows only");
  const { stdout } = await promisify(execFile)(executable, ["applications"], { windowsHide: true, timeout: 5000 });
  return JSON.parse(stdout);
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
