import { createHash } from "node:crypto";
import { promises as fs, unlinkSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";

// 包含正在保存及打开剪辑窗口的会话，清理不能与它们交错。
export const recordingWindows = new Set<string>();
const projectId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const editable = new Set(["edit.json", "tracks.mp4", "tracks.mp4.undo"]);

/** 不跟随链接，目录不存在时视为尚未产生资料。 */
async function entries(path: string) {
  try {
    if (!(await fs.lstat(path)).isDirectory()) return [];
    return await fs.readdir(path, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** 只统计当前目录下本实例登记的资料，清理仅接受刚才展示过的同一批文件。 */
export async function recordingStorage(profile: string, folder: string, revision?: string) {
  const projects = join(profile, "recording-projects"), pending = join(profile, "recording-pending");
  const root = join(folder, ".CodexFlow");
  const candidates: string[] = [];
  const digest = createHash("sha256").update(folder);
  let videos = 0, edits = 0, recovery = 0;
  for (const file of await entries(folder)) {
    if (!file.isFile() || !/^CodexFlow-(?:recovered-)?[\da-f-]{36}\.(mp4|m4a)$/i.test(file.name)) continue;
    videos += (await fs.lstat(join(folder, file.name))).size;
  }
  /** Windows 目录比较忽略大小写和末尾分隔符。 */
  const matches = (path: unknown) => typeof path === "string" && isAbsolute(path) && relative(folder, path) === "";
  const registrations = new Map((await entries(pending)).map(f => [f.name, f]));
  const registered = new Set((await entries(projects)).filter(f => f.isFile()).map(f => f.name));
  for (const sub of await entries(root)) {
    const id = sub.name;
    if (!sub.isDirectory() || !projectId.test(id)) continue;
    const dir = join(root, id), ref = join(projects, id), marker = join(pending, id);
    const files = await entries(dir);
    if (files.some(f => f.name === "active")) continue;
    if (files.some(f => f.name === "pending") || registrations.has(id)) {
      if (!registrations.get(id)?.isFile() || !matches(await fs.readFile(marker, "utf8"))) continue;
      for (const f of files) if (f.isFile()) recovery += (await fs.lstat(join(dir, f.name))).size;
      continue;
    }
    if (!registered.has(id)) continue;
    let data;
    // 单条登记损坏时跳过，不影响其他资料的统计和清理。
    try { data = JSON.parse(await fs.readFile(ref, "utf8")); } catch { continue; }
    if (!matches(data?.folder) || typeof data.hash !== "string") continue;
    const start = candidates.length;
    for (const f of files) {
      if (!f.isFile() || !editable.has(f.name)) continue;
      const path = join(dir, f.name);
      const stat = await fs.lstat(path, { bigint: true });
      if (!stat.isFile()) continue;
      if (f.name === "tracks.mp4" && data.stemId !== [stat.dev, stat.ino, stat.size, stat.mtimeNs].join(":")) continue;
      edits += Number(stat.size);
      digest.update(JSON.stringify([path, String(stat.ino), String(stat.mtimeNs), String(stat.size)]));
      candidates.push(path);
    }
    if (candidates.length > start) {
      const stat = await fs.lstat(ref, { bigint: true });
      if (!stat.isFile()) throw Error("busy");
      digest.update(JSON.stringify([ref, String(stat.ino), String(stat.mtimeNs), data]));
      candidates.push(ref);
    }
  }
  const key = digest.digest("hex");
  if (revision !== undefined) {
    if (revision !== key || recordingWindows.size) throw Error("busy");
    for (const path of candidates) unlinkSync(path);
    return { folder, videos, edits: 0, recovery, revision: "" };
  }
  return { folder, videos, edits, recovery, revision: key };
}
