// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { BUILT_IN_AGENT_PROVIDER_IDS, type BuiltInAgentProviderId } from "./providers/yolo-presets";
import { getDistroHomeSubPathUNCAsync, listDistrosAsync } from "./wsl";

export type InputWindow = { title: string; handle: string; className: string; pid: number; app: string; path: string };
export type InputSkill = { name: string; description: string; project: boolean; disabled: boolean };

/** 独立的窗口信息请求，不启动截图流程。 */
export async function listInputWindows(executable: string): Promise<InputWindow[]> {
  if (process.platform !== "win32") throw new Error("Windows only");
  const { stdout } = await promisify(execFile)(executable, ["applications"], { windowsHide: true, timeout: 5000 });
  return JSON.parse(stdout);
}

/** 解析技能头部的单行元数据，不把正文或任意命令放入候选。 */
export function inputSkill(header: string, fallback: string, provider: BuiltInAgentProviderId, project: boolean): InputSkill | null {
  const text = header.replace(/^\uFEFF/, "");
  const meta = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  // 头部超出读取范围时无法确认手动调用权限，不能按目录名放行。
  if (meta === undefined && /^---\r?\n/.test(text)) return null;
  const fields = meta || "";
  const name = fields.match(/^name:[ \t]*(.*)$/m)?.[1].replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2") ?? fallback;
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,99}$/u.test(name)) return null;
  const description = (fields.match(/^description:[ \t]*(?:[>|]-?\s+)?(.+)$/m)?.[1] || "").trim().replace(/^["']|["']$/g, "");
  const disabled = provider === "antigravity" ? /^disable-slash-command:\s*true\b/im.test(fields)
    : /^(?:user-invocable|user-invokable):\s*false\b/im.test(fields);
  return { name, description, project, disabled };
}

/** 项目优先，个人技能从当前引擎所在系统读取。 */
export async function listInputSkills(args: { provider: BuiltInAgentProviderId; root?: string; distro?: string; wsl?: boolean }, roots: string[]) {
  const { provider, root, distro } = args;
  if (!BUILT_IN_AGENT_PROVIDER_IDS.includes(provider) || (root !== undefined && (typeof root !== "string" || !roots.includes(root))) ||
    (args.wsl !== undefined && typeof args.wsl !== "boolean") ||
    (distro !== undefined && distro !== "" && (typeof distro !== "string" || !/^[\w. -]{1,128}$/.test(distro)))) throw new Error("Invalid input");
  let home = homedir();
  if (args.wsl) {
    const name = distro || (await listDistrosAsync()).find(item => item.isDefault)?.name;
    home = name ? await getDistroHomeSubPathUNCAsync(name, ".") : "";
  }
  const folders = {
    codex: [".agents", ".codex"], claude: [".claude"], gemini: [".agents", ".gemini"],
    antigravity: [".agents", ".agent", ".gemini/antigravity", ".gemini/antigravity-cli"], grok: [".grok", ".agents"],
  }[provider];
  const skills = new Map<string, InputSkill>();
  for (const base of [root, home]) {
    if (!base) continue;
    for (const folder of folders) {
      const dir = path.join(base, folder, "skills");
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const file = await open(path.join(dir, entry.name, "SKILL.md"), "r").catch(() => null);
        if (!file) continue;
        try {
          const { buffer, bytesRead } = await file.read(Buffer.alloc(8192));
          const skill = inputSkill(buffer.toString("utf8", 0, bytesRead), entry.name, provider, base === root);
          if (skill && !skills.has(skill.name)) skills.set(skill.name, skill);
        } finally { await file.close(); }
      }
    }
  }
  return Array.from(skills.values());
}
