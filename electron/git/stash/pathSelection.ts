// SPDX-License-Identifier: Apache-2.0

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

/** 生成从仓库根匹配的字面属性规则，依次转义通配符和 Git 的双引号格式。 */
function quoteAttributePath(file: string, descendants: boolean): string {
  const pattern = "/" + file.replace(/[\\*?\[]/g, "\\$&") + (descendants ? "/**" : "");
  return '"' + pattern.replace(/["\\\x00-\x1f\x7f]/g, (ch) => ch === '"' || ch === "\\"
    ? "\\" + ch : "\\" + ch.charCodeAt(0).toString(8).padStart(3, "0")) + '"';
}

/** 用命令私有的属性文件标记选区，避免 stash 再次展开路径时超出子进程参数上限。 */
export async function withStashPathSelection<T>(
  repoRoot: string, globalAttributes: string, files: string[], run: (gitConfig: string, attribute: string) => Promise<T>,
): Promise<T> {
  const attribute = "codexflow-stash-" + randomUUID();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-stash-"));
  const attrs = path.join(temp, "attributes");
  try {
    if (globalAttributes) {
      try {
        await fs.copyFile(path.resolve(repoRoot, globalAttributes), attrs);
        await fs.chmod(attrs, 0o600);
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    const rules = files.map((file) => `${quoteAttributePath(file, false)} ${attribute}\n${quoteAttributePath(file, true)} ${attribute}\n`);
    await fs.appendFile(attrs, "\n" + rules.join(""), "utf8");
    return await run("core.attributesFile=" + attrs, attribute);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
}
