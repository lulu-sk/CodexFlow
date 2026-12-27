// SPDX-License-Identifier: Apache-2.0
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { withAuthTempFile, writeFileAtomic } from "./authFile";
import { windowsHelperPath } from "../windowsPathEnvironment";
import { uncToWsl } from "../wsl";

// Linux 和 WSL 用内核交换两个文件名。先给临时文件单独命名，异常退出时外层清理不能误删旧登录。
const posix = [
  "import base64, ctypes, fcntl, hashlib, os, sys",
  "p, tmp, old, mode = sys.argv[1:]",
  "os.umask(0o077)",
  "locks = []",
  "names = {'codex': ('auth.lock', 'auth.json.lock'), 'grok': ('auth.json.lock',), 'codex-login': ()}",
  "for name in names[mode]:",
  "    lock = open(os.path.join(os.path.dirname(p), name), 'ab')",
  "    locks.append(lock)",
  "    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)",
  "    except BlockingIOError: sys.exit(10)",
  "print('locked', flush=True)",
  "request = sys.stdin.readline().strip()",
  "if not request: sys.exit(0)",
  "expected, staged = request.split(':')",
  // 文件内容不离开当前系统，只比较管道传来的摘要。
  "def digest(file):",
  "    with open(file, 'rb') as f: return base64.b64encode(hashlib.sha256(f.read()).digest()).decode()",
  "if digest(p) != expected or (tmp and digest(tmp) != staged): sys.exit(11)",
  "libc = ctypes.CDLL(None)",
  // 原子交换后，旧内容在 old，再交换一次即可撤销。
  "def swap():",
  "    a, b = os.fsencode(p), os.fsencode(old)",
  "    result = libc.renamex_np(a, b, 2) if sys.platform == 'darwin' else libc.renameat2(-100, a, -100, b, 2)",
  "    if result: raise OSError()",
  "if tmp:",
  "    os.rename(tmp, old)",
  "    try: swap()",
  "    except (AttributeError, OSError): os.unlink(old); raise",
  "else: os.rename(p, old)",
  "if digest(old) != expected:",
  "    if not tmp: os.link(old, p)",
  "    elif digest(p) == staged:",
  "        swap()",
  "        if digest(old) != staged: sys.exit(1)",
  "    else: sys.exit(1)",
  "    os.unlink(old)",
  "    sys.exit(11)",
  "os.unlink(old)",
].join("\n");

type AuthWriteMode = "codex" | "codex-login" | "grok";

/** 切换和回滚都取引擎的文件锁，只有 Codex 隔离登录已由终端持锁。 */
async function replaceChecked(mode: AuthWriteMode, file: string, id: string, content: Buffer | null, expected: Buffer | null, check?: () => Promise<void>) {
  const wsl = uncToWsl(file);
  const target = wsl?.wslPath ?? file;
  const staged = id ? target + ".tmp-" + id : "";
  const old = target + ".tmp-" + randomUUID();
  const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const options = { windowsHide: true, timeout: 15000, stdio: ["pipe", "pipe", "ignore"] as ["pipe", "pipe", "ignore"] };
  const args = ["-I", "-S", "-c", posix, target, staged, old, mode];
  const child = wsl ? spawn(path.join(system, "wsl.exe"), ["-d", wsl.distro, "--exec", "/usr/bin/python3", ...args], options)
    : process.platform !== "win32" ? spawn("/usr/bin/python3", args, options)
    : spawn(windowsHelperPath, mode === "codex" ? ["--replace-codex-auth", path.dirname(file), id]
      : [mode === "grok" ? "--replace-grok-auth" : "--replace-auth", file, id], options);
  const closed = new Promise<number | null>(resolve => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  child.stdin.on("error", () => {});
  let code: number | null;
  let approved = false;
  try {
    let reply = "";
    for await (const chunk of child.stdout) {
      reply += chunk;
      if (!reply.includes("\n")) continue;
      if (reply.trim() !== "locked") throw new Error();
      // 首次恢复仍用独占创建，先确认验证失败时具备回滚能力。
      if (expected === null) {
        if (content === null) throw new Error();
        await writeFileAtomic(file, content, null, check);
        return;
      }
      if (check) await check();
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.nlink !== 1 || !(await fs.readFile(file)).equals(expected))
        throw new Error("CODEX_SWITCH_ACCOUNT_CHANGED");
      const original = createHash("sha256").update(expected).digest("base64");
      const next = content ? createHash("sha256").update(content).digest("base64") : "";
      approved = true;
      child.stdin.end(original + ":" + next + "\n");
      break;
    }
  } finally {
    if (!child.stdin.writableEnded) child.stdin.end();
    code = await closed;
  }
  if (code === 10) throw new Error("CODEX_SWITCH_BUSY");
  if (!approved) throw new Error("CODEX_SWITCH_LOCK_UNAVAILABLE");
  if (code === 11) throw new Error("CODEX_SWITCH_ACCOUNT_CHANGED");
  if (code !== 0) throw new Error("CODEX_SWITCH_RECOVERY_REQUIRED");
}

/** 首次恢复用独占创建，替换和回滚都核对实际移走的文件，避免误删外部续期。 */
export async function publishAuthFile(mode: AuthWriteMode, file: string, content: Buffer | null, expected: Buffer | null, check?: () => Promise<void>) {
  if (!path.isAbsolute(file) || (mode !== "grok" && path.basename(file) !== "auth.json")) throw new Error();
  if (!content || !expected) return replaceChecked(mode, file, "", content, expected, check);
  return withAuthTempFile(file, content, (_, id) => replaceChecked(mode, file, id, content, expected, check));
}
