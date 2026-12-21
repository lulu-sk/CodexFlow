// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execInWslAsync } from "../wsl";

export type AgyProfile = { dir: string; customKey: boolean };

const shared = ["antigravity-cli", "antigravity", "skills", "commands", "hooks", "GEMINI.md", "config/projects",
  "config/sidecars", "config/skills", "config/plugins", "config/hooks.json", "config/mcp_config.json"];
const preparing = new Map<string, Promise<string>>();

/** 只忽略不存在的可选文件，权限和路径错误必须阻止启动。 */
function missing(error: NodeJS.ErrnoException): undefined {
  if (error.code !== "ENOENT") throw error;
  return undefined;
}

/** 只共享会话和工具，不能链接包含全局网关的整个 config 目录。 */
async function shareEntry(root: string, dir: string, name: string, links: Record<string, string>) {
  const src = path.join(root, name), dst = path.join(dir, name);
  const source = await fs.stat(src, { bigint: true }).catch(missing);
  const target = await fs.lstat(dst, { bigint: true }).catch(missing);
  if (target?.isSymbolicLink()) {
    if (path.resolve(path.dirname(dst), await fs.readlink(dst)) !== src) throw new Error("Unexpected Antigravity link");
    return;
  }
  if (target) {
    const id = String(target.dev) + ":" + target.ino;
    if (source && target.ino === source.ino && target.dev === source.dev) {
      links[name] = id;
      return;
    }
    // 只清除上次创建且未被替换的硬链接。空的工具配置由 Agy 首次启动时生成。
    const emptyToolConfig = source?.isFile() && name === "config/mcp_config.json" && !target.size;
    if (!target.isFile() || (links[name] !== id && !emptyToolConfig)) return;
    await fs.unlink(dst);
    delete links[name];
  }
  if (!source) return;
  if (source.isDirectory()) await fs.symlink(src, dst, "junction");
  else {
    await fs.link(src, dst);
    links[name] = String(source.dev) + ":" + source.ino;
  }
}

/** 恢复 CC Switch 私有会话时只认本机已有账号目录，不接受命令行指定任意写入路径。 */
export async function privateAntigravityDir(command: string) {
  const home = os.homedir();
  if (command.includes("--gemini_dir") || command.includes("FromBase64String")) {
    const profiles = path.join(home, ".cc-switch", "agy");
    for (const entry of await fs.readdir(profiles, { withFileTypes: true }).catch(missing) || []) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(profiles, entry.name);
      const arg = "--gemini_dir=" + dir;
      if (command.includes(arg.replaceAll("'", "''") + "'") || command.includes(arg + '"') || command.includes(arg + " ")
        || command.includes("FromBase64String('" + Buffer.from(arg).toString("base64") + "')")) return dir;
    }
  }
  return undefined;
}

/** 合并同时打开多个终端和预选模型的目录准备工作。 */
export async function prepareAntigravityKeyDirectory(terminal: string, distro?: string, privateDir?: string) {
  const root = terminal === "wsl" && process.platform === "win32" ? "" : privateDir ?? path.join(os.homedir(), ".gemini");
  const key = root || "wsl:" + (distro || "");
  const pending = preparing.get(key);
  if (pending) return pending;
  const task = prepareDirectory(root, distro).finally(() => preparing.delete(key));
  preparing.set(key, task);
  return task;
}

/** Agy 先读全局网关再读会话设置。仅给自定义密钥提供去掉网关的配置，保留原历史和工具。 */
async function prepareDirectory(root: string, distro?: string) {
  const wsl = !root;
  let runtimeDir: string;
  if (wsl) {
    // Linux 链接在发行版内创建，Windows 只负责过滤 JSON。
    const result = await execInWslAsync(distro, [
      'set -eu', 'umask 077', 'cd "$HOME"', 'root="$HOME/.gemini"', 'dir="$root/.codexflow-key"',
      'test ! -L "$dir" && test ! -L "$dir/config" || exit 1', 'mkdir -p "$dir/config" "$root/antigravity-cli" "$root/config/projects"',
      'for name in ' + shared.join(" ") + '; do',
      '  if test -L "$dir/$name"; then test "$(readlink "$dir/$name")" = "$root/$name";',
      '  elif test -e "$root/$name" && ! test -e "$dir/$name"; then ln -sT "$root/$name" "$dir/$name"; fi',
      'done', 'wslpath -w "$root"', 'printf "%s\\n" "$dir"',
    ].join("\n"), { timeoutMs: 6000 });
    const lines = result?.split(/\r?\n/);
    root = lines?.at(-2) ?? "";
    runtimeDir = lines?.at(-1) ?? "";
    if (!path.isAbsolute(root) || path.basename(root) !== ".gemini" || !path.posix.isAbsolute(runtimeDir)
      || !runtimeDir.endsWith("/.gemini/.codexflow-key")) throw new Error("Cannot prepare Antigravity WSL profile");
  } else {
    runtimeDir = path.join(root, ".codexflow-key");
    for (const folder of [runtimeDir, path.join(runtimeDir, "config")]) {
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      if ((await fs.lstat(folder)).isSymbolicLink()) throw new Error("Unexpected Antigravity directory link");
    }
    await fs.mkdir(path.join(root, "antigravity-cli"), { recursive: true });
    await fs.mkdir(path.join(root, "config", "projects"), { recursive: true });
  }
  const dir = path.join(root, ".codexflow-key", "config");
  const file = path.join(dir, "config.json");
  const stateFile = path.join(dir, ".codexflow-sync.json");
  const [global, local, state] = await Promise.all([
    readObject(path.join(root, "config", "config.json")), readObject(file), readObject(stateFile),
  ]);
  const links = { ...state.links };
  if (!wsl)
    await Promise.all(shared.map(name => shareEntry(root, runtimeDir, name, links)));
  // 只同步隔离侧未改过的选项。记录摘要即可，不再保存一份原配置或网关凭据。
  const hashes: Record<string, string> = Object.create(null);
  const config = Object.assign(Object.create(null), local);
  for (const key of new Set([...Object.keys(global), ...Object.keys(local)])) {
    if (key.toLowerCase() === "gateway") { delete config[key]; continue; }
    if (Object.hasOwn(global, key)) hashes[key] = fingerprint(global[key]);
    const before = state.hashes?.[key];
    if (Object.hasOwn(local, key) ? fingerprint(local[key]) !== before : before !== undefined) continue;
    if (Object.hasOwn(global, key)) config[key] = global[key];
    else delete config[key];
  }
  // 禁止首次启动从旧配置重新迁入网关。
  await fs.writeFile(path.join(dir, ".migrated"), "", { flag: "wx" }).catch((err) => {
    if (err.code !== "EEXIST") throw err;
  });
  if (!state.hashes || JSON.stringify(local) !== JSON.stringify(config)) await writeObject(file, config);
  const next = { links, hashes };
  if (JSON.stringify(state) !== JSON.stringify(next)) await writeObject(stateFile, next);
  return runtimeDir;
}

/** 仅比较单个选项是否改变，忽略 JSON 文件排版。 */
function fingerprint(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** 不将解析错误中的原文或密钥带到界面。 */
async function readObject(file: string): Promise<Record<string, any>> {
  const raw = await fs.readFile(file, "utf8").catch(missing);
  try {
    const data = JSON.parse(raw?.replace(/^\uFEFF/, "") ?? "{}");
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {}
  throw new Error("Invalid Antigravity configuration");
}

/** 在同一目录原子替换，避免已打开的终端读到半份配置。 */
async function writeObject(file: string, config: object) {
  const temp = file + "." + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify(config), { mode: 0o600, flag: "wx" });
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(missing);
  }
}
