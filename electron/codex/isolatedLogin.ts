// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readOptionalAuthFile } from "../providers/authFile";
import { assertCodexLoginPolicy } from "../providers/usageAuth";
import { execInWslAsync, uncToWsl } from "../wsl";
import { checkPersonalCodexLogin, commitCodexLogin } from "./authBackups";
import type { CodexActionRuntime } from "./authPath";
import { quoteShArg } from "./config";
import { codexLoginCommand } from "./loginCommand";

export type CodexLoginSource = { fingerprint: string | null; configHash: string | null; recoveryId?: string };

/** 等待浏览器授权时只保留摘要。 */
function digest(content: Buffer | null) {
  return content && createHash("sha256").update(content).digest("hex");
}

/** 共享登录文件和无法安全移入临时目录的配置都不能默默忽略。 */
async function readLoginDirectory(home: string, fresh = false) {
  const files = await fs.readdir(home, { withFileTypes: true }).catch(error => {
    if (error.code === "ENOENT" && !fresh) return [];
    throw error;
  });
  for (const file of files) {
    if (/^(?:\.env|requirements\.toml|managed_config\.toml|cloud-config-bundle-cache\.json|managed-config-.*\.json)$/i.test(file.name)
      || (/^(auth\.json|config\.toml)$/i.test(file.name) && (!file.isFile() || (await fs.lstat(path.join(home, file.name))).nlink > 1)))
      throw new Error("不支持此登录配置");
  }
  const [content, config] = await Promise.all(["auth.json", "config.toml"].map(name => readOptionalAuthFile(path.join(home, name))));
  const identity = checkPersonalCodexLogin(content, fresh);
  assertCodexLoginPolicy(config, identity);
  return { content, configHash: digest(config) };
}

/** 登录窗口、启动回退和最终提交必须使用同一份原登录与策略。 */
export async function codexLoginSource(file: string): Promise<CodexLoginSource> {
  const { content, configHash } = await readLoginDirectory(path.dirname(file));
  return { fingerprint: digest(content), configHash };
}

/** 仅让官方命令读临时目录，退出码成功且原目录仍匹配时才允许发布新登录。 */
export async function createIsolatedCodexLogin(runtime: CodexActionRuntime, source: CodexLoginSource,
  shell: Parameters<typeof codexLoginCommand>[3]) {
  const home = path.dirname(runtime.authJsonPath);
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(path.join(home, ".cf-login-"));
  const success = path.join(dir, "success");
  const created = await fs.lstat(dir);
  let terminalWillClean = false;
  /** 外部移动或替换目录后，不能再读取或删除同名目录里的文件。 */
  async function ownsDirectory() {
    const current = await fs.lstat(dir).catch(() => null);
    return current?.isDirectory() && current.dev === created.dev && current.ino === created.ino;
  }
  /** 终端异常关闭或启动失败时，由主进程兜底清理本次随机目录。 */
  async function dispose() {
    if (!terminalWillClean && await ownsDirectory()) await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    if (shell === "wsl") {
      const mapped = uncToWsl(dir);
      const protect = (mapped ? 'd=' + quoteShArg(mapped.wslPath) : 'd=$(wslpath -u ' + quoteShArg(dir) + ')')
        + ' && chmod 700 -- "$d" && stat -c %a -- "$d"';
      if (!runtime.options.wslDistro || (mapped && mapped.distro.toLowerCase() !== runtime.options.wslDistro.toLowerCase())
        || await execInWslAsync(runtime.options.wslDistro, protect, { timeoutMs: 5000 }) !== "700")
        throw new Error("无法保护 WSL 登录目录");
    }
    const command = codexLoginCommand(home, path.basename(dir), source.configHash, shell);
    const deadline = Date.now() + 15 * 60_000;
    /** 只等本次终端持锁发出的成功信号，写了一半或非零退出时绝不导入。 */
    async function wait(active: () => boolean) {
      while (active() && Date.now() < deadline) {
        const entries = await fs.readdir(dir);
        if (entries.includes("success")) return entries.includes("running") && await ownsDirectory();
        // 终端被强制关闭时可能没有机会执行清理，也不能让无成功回执的授权久留。
        if (entries.includes("auth.json") && Date.now() - (await fs.lstat(path.join(dir, "auth.json"))).mtimeMs > 30_000) return false;
        await delay(250, undefined, { ref: false });
      }
      // 官方程序等待浏览器时仍会重新建目录。先取消交接，让仍在运行的终端在命令退出时清理。
      if (await ownsDirectory()) {
        const entries = await fs.readdir(dir);
        if (entries.includes("running") && !entries.includes("success") && !entries.includes("auth.json")) {
          await fs.writeFile(path.join(dir, "cancelled"), "", { flag: "wx" });
          terminalWillClean = true;
        }
      }
      return false;
    }
    /** 成功文件可能来自已被强制关闭的终端，必须再收到持锁进程的现场回执。 */
    async function confirmLock() {
      const locked = path.join(dir, "locked");
      if (await readOptionalAuthFile(locked)) throw new Error("登录回执已失效");
      await fs.writeFile(path.join(dir, "confirm"), "", { flag: "wx" });
      for (let i = 0; i < 40; i++) {
        await delay(50, undefined, { ref: false });
        if ((await fs.readdir(dir)).includes("locked")) return;
      }
      throw new Error("登录终端已关闭");
    }
    /** 再次核对目录、身份和策略，在终端的锁有效期内提交。 */
    async function commit(check: () => Promise<unknown>) {
      const marker = await fs.lstat(success);
      if (!marker.isFile() || marker.size) return false;
      const [old, next] = await Promise.all([readLoginDirectory(home), readLoginDirectory(dir, true)]);
      if (!next.content || digest(old.content) !== source.fingerprint || old.configHash !== source.configHash
        || next.configHash !== source.configHash || !await ownsDirectory()) return false;
      await fs.unlink(path.join(dir, "auth.json"));
      const result = await commitCodexLogin(runtime, old.content, next.content, async () => {
        await confirmLock();
        await check();
        const current = await fs.lstat(success);
        if (Date.now() >= Math.min(deadline, marker.mtimeMs + 25_000) || current.ino !== marker.ino || !await ownsDirectory())
          throw new Error("登录已取消");
      }, source.recoveryId);
      return result.ok;
    }
    /** 已发布后通知终端释放文件锁，给终端留出读取回执的时间。 */
    async function acknowledge() {
      await fs.writeFile(path.join(dir, "applied"), "", { flag: "wx" });
      await delay(1000, undefined, { ref: false });
    }
    return { command, wait, commit, acknowledge, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
