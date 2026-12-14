// SPDX-License-Identifier: Apache-2.0
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";

/** 只扫描应用图片缓存中的项目子目录，跳过链接、草稿引用和本次启动新写入的文件。 */
export async function cleanupPreviousImages(root: string, retained: ReadonlySet<string>, bootTime: number): Promise<void> {
  try {
    if (!(await lstat(root)).isDirectory()) return;
    for (const dir of await readdir(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      const folder = path.join(root, dir.name);
      for (const file of await readdir(folder, { withFileTypes: true })) {
        if (!file.isFile()) continue;
        const fullPath = path.join(folder, file.name);
        if (retained.has(fullPath)) continue;
        const stat = await lstat(fullPath).catch(() => null);
        if (stat?.isFile() && stat.mtimeMs < bootTime)
          await rm(fullPath, { force: true }).catch(() => {});
      }
    }
  } catch {
    // 首次启动或缓存目录暂时不可用，下一次启动再尝试。
  }
}
