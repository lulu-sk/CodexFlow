import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { UPDATE_DIGEST, UPDATE_EXE, UPDATE_MANIFEST, UPDATE_VERSION, type UpdateErrorCode } from "./types";

export const disk: typeof fs = process.versions.electron ? require("original-fs") : fs;
export type Manifest = { v: 1; files: Record<string, string> };
const UPDATE_QUERY_EXE = path.join(__dirname, "..", "windows-environment.exe").replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked");

export class UpdateFailure extends Error {
  /** 将文件或网络错误映射到界面可以识别的原因。 */
  constructor(readonly code: UpdateErrorCode, message?: string) {
    super(message ?? code);
  }
}

/** 拒绝 Windows 别名、设备名、数据流和不能安全拼接的路径。 */
export function safeRelative(relative: string): boolean {
  return relative.length > 0 && relative.length <= 1024 && relative.split("/").every((part) =>
    part.length > 0 && part.length <= 255 && part !== "." && part !== ".."
    && !/[<>:"\\|?*\x00-\x1f]|[. ]$/.test(part)
    && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:\.|$)/i.test(part)
    && part.toLowerCase() !== ".cf-update");
}

/** 判断两个绝对路径是否指向同一个规范位置。 */
export function samePath(a: string, b: string): boolean {
  const normalize = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
  return normalize(a) === normalize(b);
}

/** 查询真实文件类型，链接和其他特殊文件永远不能参与更新。 */
export function statPath(file: string): fs.Stats | undefined {
  const stat = disk.lstatSync(file, { throwIfNoEntry: false });
  if (stat && ((!stat.isDirectory() && !stat.isFile()) || (stat.isFile() && stat.nlink > 1)
    || !samePath(file, disk.realpathSync.native(file)))) {
    throw new UpdateFailure("file_conflict", file);
  }
  return stat;
}

/** 逐级检查已存在的目录，避免借用用户目录里的链接或文件。 */
export function checkParents(root: string, relative: string): void {
  const parts = relative.split("/");
  parts.pop();
  for (const part of parts) {
    root = path.join(root, part);
    const stat = statPath(root);
    if (!stat) return;
    if (!stat.isDirectory()) throw new UpdateFailure("file_conflict", relative);
  }
}

/** 调用随包已有的 Windows 原生助手，只读取文件属性或进程创建时间。 */
export function windowsUpdateQuery(args: string[], input?: string): string {
  return execFileSync(UPDATE_QUERY_EXE, args, { input, encoding: "utf8", windowsHide: true, timeout: 10_000, stdio: ["pipe", "pipe", "pipe"] }).trim();
}

/** 补查 Node 文件类型无法识别的 Windows 重解析点。 */
export function rejectReparsePoints(files: Iterable<string>): void {
  if (process.platform !== "win32" || !process.versions.electron) return;
  const unsafe = windowsUpdateQuery(["--update-attributes"], [...files].join("\n"));
  if (unsafe) throw new UpdateFailure("file_conflict", unsafe);
}

/** 在界面仍工作时异步核对同一份 Windows 重解析点元数据。 */
export async function rejectReparsePointsAsync(files: string[], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!files.length || process.platform !== "win32" || !process.versions.electron) return;
  const unsafe = await new Promise<string>((resolve, reject) => {
    const child = execFile(UPDATE_QUERY_EXE, ["--update-attributes"], {
      encoding: "utf8", windowsHide: true, timeout: 10_000, signal,
    }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
    child.stdin?.once("error", reject);
    child.stdin?.end(files.join("\n"), "utf8");
  });
  if (unsafe) throw new UpdateFailure("file_conflict", unsafe);
}

/** 从磁盘读取 JSON，兼容可选 UTF-8 BOM。 */
export function readJson(file: string): unknown {
  const stat = statPath(file);
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new UpdateFailure("file_conflict", file);
  return JSON.parse(disk.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}

/** 先刷盘再以同目录改名发布，进程中断时保留上一份完整记录。 */
export function atomicWrite(file: string, content: string): void {
  const temp = `${file}.${randomBytes(8).toString("hex")}.tmp`;
  const fd = disk.openSync(temp, "wx");
  try {
    try {
      disk.writeFileSync(fd, content, "utf8");
      disk.fsyncSync(fd);
    } finally {
      disk.closeSync(fd);
    }
    disk.renameSync(temp, file);
  } finally {
    disk.rmSync(temp, { force: true });
  }
}

/** 原子保存结构化更新记录。 */
export function writeJson(file: string, value: unknown): void {
  atomicWrite(file, JSON.stringify(value));
}

/** 用固定大小的缓冲区计算真实文件摘要，绕开 ASAR 文件系统补丁。 */
export function fileDigest(file: string): string {
  const hash = createHash("sha256");
  const fd = disk.openSync(file, "r");
  try {
    const chunk = Buffer.allocUnsafe(256 * 1024);
    for (let count = disk.readSync(fd, chunk); count > 0; count = disk.readSync(fd, chunk)) {
      hash.update(chunk.subarray(0, count));
    }
    return hash.digest("hex");
  } finally {
    disk.closeSync(fd);
  }
}

/** 读取可更新绿色版的清单并校验路径、摘要和大小写唯一性。 */
export function readManifest(root: string): Manifest {
  const manifest = readJson(path.join(root, UPDATE_MANIFEST)) as Manifest | undefined;
  const keys = new Set<string>();
  if (!manifest || manifest.v !== 1 || !manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
    throw new UpdateFailure("incompatible_package", UPDATE_MANIFEST);
  }
  for (const [name, digest] of Object.entries(manifest.files)) {
    const key = name.toLowerCase();
    if (!safeRelative(name) || key === UPDATE_MANIFEST || typeof digest !== "string" || !UPDATE_DIGEST.test(digest) || keys.has(key)) {
      throw new UpdateFailure("incompatible_package", name);
    }
    keys.add(key);
  }
  if (!keys.has(UPDATE_EXE.toLowerCase()) || !keys.has("resources/app.asar")) {
    throw new UpdateFailure("incompatible_package", UPDATE_MANIFEST);
  }
  return manifest;
}

/** 列出整棵实际目录树，遇到链接或特殊文件即停止。 */
export function inspectTree(root: string): { files: string[]; directories: string[] } {
  const files: string[] = [];
  const directories: string[] = [];
  /** 逐级读取普通目录，保留文件原始大小写。 */
  function walk(dir: string) {
    for (const name of disk.readdirSync(path.join(root, dir))) {
      const relative = dir ? `${dir}/${name}` : name;
      if (!safeRelative(relative)) throw new UpdateFailure("file_conflict", relative);
      if (statPath(path.join(root, relative))?.isDirectory()) {
        directories.push(relative);
        walk(relative);
      } else {
        files.push(relative);
      }
    }
  }
  if (!statPath(root)?.isDirectory()) throw new UpdateFailure("file_conflict", root);
  walk("");
  rejectReparsePoints([root, ...directories.concat(files).map((name) => path.join(root, name))]);
  return { files, directories };
}

/** 核对打包身份、版本、协议和全部受管文件，拒绝多余条目。 */
export function verifyPackage(root: string, version: string, pinnedManifest?: string): { manifestDigest: string; size: number } {
  const { files, directories } = inspectTree(root);
  const manifest = readManifest(root);
  const manifestDigest = fileDigest(path.join(root, UPDATE_MANIFEST));
  if (pinnedManifest && pinnedManifest !== manifestDigest) throw new UpdateFailure("corrupt", UPDATE_MANIFEST);
  const expected = Object.keys(manifest.files);
  if (files.length !== expected.length + 1 || directories.some((dir) => !expected.some((file) => file.startsWith(dir + "/")))) {
    throw new UpdateFailure("incompatible_package", UPDATE_MANIFEST);
  }
  let size = disk.statSync(path.join(root, UPDATE_MANIFEST)).size;
  for (const name of expected) {
    const file = path.join(root, name);
    const stat = statPath(file);
    if (!stat?.isFile() || fileDigest(file) !== manifest.files[name]) throw new UpdateFailure("corrupt", name);
    size += stat.size;
  }
  verifyPackageIdentity(root, version);
  return { manifestDigest, size };
}

/** 直接读取 ASAR 包头与 package.json，避免 Electron 缓存句柄锁住待移动的归档。 */
function readAsarPackage(archive: string): unknown {
  const fd = disk.openSync(archive, "r");
  try {
    const fileSize = disk.fstatSync(fd).size;
    /** 只读取归档内的有限范围，拒绝损坏偏移。 */
    function read(size: number, offset: number): Buffer {
      if (!Number.isSafeInteger(size) || size < 0 || size > 16 * 1024 * 1024
        || !Number.isSafeInteger(offset) || offset < 0 || offset + size > fileSize) throw new Error("Invalid ASAR range");
      const buffer = Buffer.alloc(size);
      if (disk.readSync(fd, buffer, 0, size, offset) !== size) throw new Error("Invalid ASAR range");
      return buffer;
    }
    const prefix = read(8, 0);
    if (prefix.readUInt32LE(0) !== 4) throw new Error("Invalid ASAR prefix");
    const header = read(prefix.readUInt32LE(4), 8);
    const jsonBytes = header.readUInt32LE(4);
    if (header.readUInt32LE(0) !== header.length - 4 || jsonBytes > header.length - 8) throw new Error("Invalid ASAR header");
    const entry = JSON.parse(header.toString("utf8", 8, 8 + jsonBytes))?.files?.["package.json"];
    if (!entry || entry.unpacked || typeof entry.offset !== "string" || !/^\d+$/.test(entry.offset)
      || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > 1024 * 1024) throw new Error("Invalid ASAR package.json");
    return JSON.parse(read(entry.size, 8 + header.length + Number(entry.offset)).toString("utf8"));
  } finally {
    disk.closeSync(fd);
  }
}

/** 验证 ASAR 内版本、应用身份和入口协议。 */
export function verifyPackageIdentity(root: string, version: string): void {
  const archive = path.join(root, "resources", "app.asar");
  checkParents(root, "resources/app.asar");
  rejectReparsePoints([path.join(root, "resources"), archive]);
  if (!statPath(archive)?.isFile()) throw new UpdateFailure("incompatible_package", "resources/app.asar");
  let pkg: { name?: unknown; version?: unknown; main?: unknown; codexflowUpdateProtocol?: unknown };
  try {
    pkg = readAsarPackage(archive) as typeof pkg;
  } catch {
    throw new UpdateFailure("incompatible_package", "resources/app.asar");
  }
  if (!pkg || !UPDATE_VERSION.test(version) || pkg.name !== "codexflow" || pkg.version !== version
    || pkg.main !== "dist/electron/entry.js" || pkg.codexflowUpdateProtocol !== 1) {
    throw new UpdateFailure("incompatible_package");
  }
}

/** 清理前拒绝整棵目录树里的链接和 Windows 重解析点。 */
export function removeUpdateTree(root: string): void {
  if (!statPath(root)) return;
  inspectTree(root);
  disk.rmSync(root, { recursive: true });
}

/** 识别可向用户解释的磁盘错误。 */
export function updateFailure(error: unknown, fallback: UpdateErrorCode): UpdateFailure {
  if (error instanceof UpdateFailure) return error;
  const code = (error as NodeJS.ErrnoException)?.code;
  const message = error instanceof Error ? error.message : String(error);
  if (code === "ENOSPC") return new UpdateFailure("disk_full");
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return new UpdateFailure("not_writable");
  return new UpdateFailure(fallback, message);
}
