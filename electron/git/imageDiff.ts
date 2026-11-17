// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { execFile } from "node:child_process";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp|bmp|ico)$/i;

type ImageSource = { root: string; path: string; ref?: string };
type ImageBytes = Buffer | "missing" | "unavailable" | "tooLarge";

export type GitDiffImageContent = {
  isBinary: true;
  tooLarge?: true;
  image?: { before?: string; after?: string };
};

/** 读取仓库内的普通文件，并限制读取期间增长的文件大小。 */
async function readImageFileAsync(source: ImageSource): Promise<ImageBytes> {
  if (process.platform === "win32" && source.path.includes(":")) return "unavailable";
  const absolute = path.resolve(source.root, source.path);
  try {
    const stat = await fsp.lstat(absolute);
    if (!stat.isFile()) return "unavailable";
    const [root, realPath] = await Promise.all([fsp.realpath(source.root), fsp.realpath(absolute)]);
    const relative = path.relative(root, realPath);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return "unavailable";
    if (stat.size > MAX_IMAGE_BYTES) return "tooLarge";
    const handle = await fsp.open(realPath, "r");
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) return "unavailable";
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of handle.createReadStream({ end: MAX_IMAGE_BYTES, autoClose: false })) {
        size += chunk.length;
        if (size > MAX_IMAGE_BYTES) return "tooLarge";
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, size);
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    return code === "ENOENT" || code === "ENOTDIR" ? "missing" : "unavailable";
  }
}

/** 读取指定 Git 版本的原始字节；空引用指暂存区。 */
async function readImageSourceAsync(
  source: ImageSource | null,
  gitPath: string,
  signal?: AbortSignal,
): Promise<ImageBytes> {
  if (!source) return "missing";
  if (source.ref === undefined) return await readImageFileAsync(source);
  try {
    const result = await execFileAsync(gitPath || "git", ["cat-file", "blob", "--", `${source.ref}:${source.path}`], {
      cwd: source.root,
      env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
      encoding: "buffer",
      maxBuffer: MAX_IMAGE_BYTES,
      timeout: 12_000,
      windowsHide: true,
      signal,
    });
    return result.stdout;
  } catch (error) {
    const failure = error as { code?: string | number; stderr?: Buffer };
    if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return "tooLarge";
    const message = failure.stderr?.toString() ?? "";
    if (failure.code === 128 && (
      /^fatal: path .* (?:does not exist|exists on disk, but not in)\b/s.test(message)
      || (source.ref === "HEAD" && message.startsWith("fatal: invalid object name 'HEAD'"))
    )) return "missing";
    return "unavailable";
  }
}

/** 根据图片字节确认格式，避免把同扩展名的文本或 LFS 指针当成图片。 */
function toImageDataUrl(bytes: Buffer): string | undefined {
  const header = bytes.toString("latin1", 0, 12);
  let mime: string;
  if (header.startsWith("\x89PNG\r\n\x1a\n")) mime = "png";
  else if (header.startsWith("\xff\xd8\xff")) mime = "jpeg";
  else if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) mime = "gif";
  else if (header.startsWith("RIFF") && header.slice(8) === "WEBP") mime = "webp";
  else if (header.startsWith("BM")) mime = "bmp";
  else if (header.startsWith("\x00\x00\x01\x00")) mime = "x-icon";
  else return undefined;
  return `data:image/${mime};base64,${bytes.toString("base64")}`;
}

/** 读取差异两侧；只有真实缺失的一侧才可省略并显示为新增或删除。 */
export async function loadGitDiffImageAsync(
  beforeSource: ImageSource | null,
  afterSource: ImageSource | null,
  gitPath = "git",
  signal?: AbortSignal,
): Promise<GitDiffImageContent | undefined> {
  if (!IMAGE_PATH.test(beforeSource?.path ?? "") && !IMAGE_PATH.test(afterSource?.path ?? "")) return undefined;
  const [left, right] = await Promise.all([
    readImageSourceAsync(beforeSource, gitPath, signal),
    readImageSourceAsync(afterSource, gitPath, signal),
  ]);
  if (left === "tooLarge" || right === "tooLarge") return { isBinary: true, tooLarge: true };
  if (left === "unavailable" || right === "unavailable") return { isBinary: true };
  const before = Buffer.isBuffer(left) ? toImageDataUrl(left) : undefined;
  const after = Buffer.isBuffer(right) ? toImageDataUrl(right) : undefined;
  if (!before && !after) return undefined;
  if ((!before && left !== "missing") || (!after && right !== "missing")) return { isBinary: true };
  return { isBinary: true, image: { before, after } };
}
