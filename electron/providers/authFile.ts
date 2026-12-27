// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { execInWslAsync, uncToWsl } from "../wsl";
import { quoteShArg } from "../codex/config";

/** 只有路径不存在才代表无文件，权限不足、目录或读取错误必须阻止切换。 */
export async function readOptionalAuthFile(file: string): Promise<Buffer | null> {
  try {
    return await fsp.readFile(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** 同目录准备私有临时文件，发布失败也只清理本次创建的路径。 */
export async function withAuthTempFile(targetPath: string, data: Buffer | string, publish: (tmp: string, id: string) => Promise<void>) {
  const id = randomUUID();
  const tmp = targetPath + ".tmp-" + id;
  const wsl = uncToWsl(tmp);
  const file = await fsp.open(tmp, "wx", 0o600);
  try {
    try {
      // Windows 通过 WSL 共享路径创建文件时忽略 mode，写入凭据前先在发行版内核实权限。
      if (wsl) {
        const source = quoteShArg(wsl.wslPath);
        const mode = await execInWslAsync(wsl.distro, `chmod 600 -- ${source} && stat -c %a -- ${source}`, { timeoutMs: 5000 });
        if (mode !== "600") throw new Error("无法保护 WSL 认证文件");
      }
      await file.writeFile(data);
    } finally {
      await file.close();
    }
    await publish(tmp, id);
  } finally {
    await fsp.unlink(tmp).catch(() => {});
  }
}

/** 先写入临时文件，再原子发布，避免中途写坏。 */
export async function writeFileAtomic(p: string, data: Buffer | string, expected?: Buffer | null,
  beforePublish?: () => Promise<void>): Promise<void> {
  return withAuthTempFile(p, data, async tmp => {
    // 写临时文件和 WSL 权限校验可能耗时，最后再确认登录授权和文件锁。
    if (beforePublish) await beforePublish();
    if (expected === null) {
      // 退出后首次恢复必须仅在目标仍缺失时发布。硬链接创建是原子的，不覆盖并发登录。
      const wsl = uncToWsl(tmp);
      if (wsl) {
        // Windows 不支持在 WSL 共享路径上创建硬链接。
        const target = uncToWsl(p);
        if (!target || target.distro !== wsl.distro) throw new Error("无法确认 WSL 认证路径");
        const linked = await execInWslAsync(wsl.distro,
          `ln -T -- ${quoteShArg(wsl.wslPath)} ${quoteShArg(target.wslPath)}`, { timeoutMs: 5000 });
        if (linked === null) throw new Error(fs.existsSync(p) ? "CODEX_SWITCH_ACCOUNT_CHANGED" : "无法恢复 WSL 登录");
        return;
      }
      try {
        await fsp.link(tmp, p);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("CODEX_SWITCH_ACCOUNT_CHANGED");
        throw error;
      }
      return;
    }
    // 普通替换只用于应用自己的备份。引擎登录文件必须由 publishAuthFile 核对实际移走的内容。
    if (expected && !(await fsp.readFile(p)).equals(expected))
      throw new Error("CODEX_SWITCH_ACCOUNT_CHANGED");
    await fsp.rename(tmp, p);
  });
}
