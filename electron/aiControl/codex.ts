// SPDX-License-Identifier: Apache-2.0
import { readFile, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execInWslAsync } from "../wsl";
import { quoteShArg } from "../codex/config";

/** 临时覆盖会替换用户指令。只在用户和项目没有设置时使用，否则由输入框按需提示。 */
export async function canHintCodex(cwd: string, distro?: string, home = process.env.CODEX_HOME || path.join(os.homedir(), ".codex")): Promise<boolean> {
  const api = distro === undefined ? path : path.posix;
  if (!api.isAbsolute(cwd)) return false;
  const paths = [];
  for (let dir = api.normalize(cwd); ; dir = api.dirname(dir)) {
    paths.push(api.join(dir, ".codex", "config.toml"));
    if (dir === api.dirname(dir)) break;
  }
  if (distro !== undefined) {
    // 仅返回检测结果，不把配置内容传出发行版。
    const command = [
      'for file in "${CODEX_HOME:-$HOME/.codex}/config.toml" /etc/codex/config.toml ' + paths.map(quoteShArg).join(" ") + '; do',
      '  [ -e "$file" ] || continue',
      '  [ -f "$file" ] && [ -r "$file" ] || exit 1',
      '  grep -q developer_instructions "$file"; [ "$?" = 1 ] || exit 1',
      'done', 'printf clear',
    ].join("\n");
    return await execInWslAsync(distro, command, { timeoutMs: 1500 }) === "clear";
  }
  paths.push(path.join(home, "config.toml"));
  if (process.platform !== "win32") paths.push("/etc/codex/config.toml");
  const checks = await Promise.all(paths.map(async file => {
    try {
      const info = await stat(file);
      return info.isFile() && info.size < 1024 * 1024 && !(await readFile(file, "utf8")).includes("developer_instructions");
    } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
  }));
  return checks.every(Boolean);
}
