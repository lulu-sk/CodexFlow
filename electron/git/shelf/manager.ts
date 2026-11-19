// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, promises as fsp } from "node:fs";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { toFsPathKey } from "../pathKey";
import { splitGitPathArgs } from "../pathArgs";
import { doSystemUnshelveAsync, listApplicableShelfPatchPathsAsync } from "./vcsShelveUtils";
import type {
  GitShelfManagerRuntime,
  GitShelveRestoreOptions,
  GitShelfSource,
  GitShelfState,
  GitShelveChangeListDescriptor,
  GitShelvedChangeListItem,
  GitShelvedChangeListMetadata,
  GitShelvedChangeListSavedEntry,
  GitShelvedRootEntry,
} from "./types";

const GIT_SHELF_STORE_VERSION = 2;
const ACTIVE_SHELF_STATES = new Set<GitShelfState>(["saved", "restoring", "restore-failed"]);

/**
 * 为 shelf 记录生成稳定 id，避免不同保存批次相互覆盖。
 */
function createShelfId(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

/**
 * 把内部 id 包装成稳定的 shelf 引用格式。
 */
function buildShelfRef(id: string): string {
  return `shelf@{${id}}`;
}

/**
 * 从 shelf 引用中提取原始 id；格式异常时返回空字符串。
 */
function extractShelfId(ref: string): string {
  const matched = String(ref || "").trim().match(/^shelf@\{(.+)\}$/);
  return matched?.[1] ? matched[1].trim() : "";
}

/**
 * 为统一 shelf 记录构建展示名；优先展示原始 changelist 名称。
 */
export function buildShelvedChangeListDisplayName(ref: string, originalChangeListName?: string): string {
  const listName = String(originalChangeListName || "").trim();
  if (listName) return `搁置记录 ${listName}`;
  const normalizedRef = String(ref || "").trim();
  return normalizedRef ? `搁置记录 ${normalizedRef}` : "搁置记录";
}

/**
 * 返回工作区级 shelf 存储根目录；同一 `userDataPath` 下统一维护一套 shelf 记录。
 */
export function getShelfStoreRoot(userDataPath: string, _repoRoot?: string): string {
  return path.join(userDataPath, "git", "shelves");
}

/**
 * 解析指定 shelf 引用的资源目录。
 */
export function getShelfDirectory(userDataPath: string, ref: string, _repoRoot?: string): string {
  return path.join(getShelfStoreRoot(userDataPath), extractShelfId(ref));
}

/**
 * 确保目标目录存在，供补丁与未跟踪文件快照写入前复用。
 */
async function ensureDirectoryAsync(targetPath: string): Promise<void> {
  await fsp.mkdir(targetPath, { recursive: true });
}

/**
 * 把单条 shelf 元数据写入磁盘，保证状态机变更立即持久化。
 */
async function writeShelfMetadataAsync(shelfDir: string, metadata: GitShelvedChangeListMetadata): Promise<void> {
  await fsp.writeFile(path.join(shelfDir, "metadata.json"), JSON.stringify(metadata, null, 2), "utf8");
}

/**
 * 向运行时广播 shelf 变更，供上层做列表刷新或通知聚合；未注册监听时保持静默。
 */
function emitShelfManagerChange(
  runtime: GitShelfManagerRuntime,
  event: { type: string; ref: string; repoRoot: string; state?: GitShelfState },
): void {
  runtime.onChange?.(event);
}

/**
 * 读取单条 shelf 元数据；仅接受当前版本结构。
 */
async function readShelfMetadataAsync(shelfDir: string): Promise<GitShelvedChangeListMetadata | null> {
  try {
    const raw = await fsp.readFile(path.join(shelfDir, "metadata.json"), "utf8");
    const parsed = JSON.parse(String(raw || "")) as GitShelvedChangeListMetadata;
    if (parsed?.version !== GIT_SHELF_STORE_VERSION) return null;
    if (!parsed?.id || !parsed?.ref || !Array.isArray(parsed?.repoRoots)) return null;
    return {
      ...parsed,
      repoRoots: parsed.repoRoots.map((item) => String(item || "").trim()).filter(Boolean),
      roots: (Array.isArray(parsed.roots) ? parsed.roots : []).map((rootEntry) => {
        const savedPaths = Array.isArray(rootEntry?.savedPaths)
          ? rootEntry.savedPaths.map((item) => String(item || "").trim().replace(/\\/g, "/")).filter(Boolean)
          : [];
        const indexPaths = Array.isArray(rootEntry?.indexPaths)
          ? rootEntry.indexPaths.map((item) => String(item || "").trim().replace(/\\/g, "/")).filter(Boolean)
          : savedPaths;
        const worktreePaths = Array.isArray(rootEntry?.worktreePaths)
          ? rootEntry.worktreePaths.map((item) => String(item || "").trim().replace(/\\/g, "/")).filter(Boolean)
          : savedPaths;
        return {
          ...rootEntry,
          repoRoot: String(rootEntry?.repoRoot || "").trim(),
          savedPaths,
          indexPaths,
          worktreePaths,
          untrackedFiles: Array.isArray(rootEntry?.untrackedFiles) ? rootEntry.untrackedFiles : [],
        };
      }),
      changeListSnapshots: Array.isArray(parsed.changeListSnapshots) ? parsed.changeListSnapshots : [],
    };
  } catch {
    return null;
  }
}

/**
 * 按 ref 读取单条 shelf 元数据，供 Git 面板内的只读预览链路复用同一套归一化结果。
 */
export async function readShelfMetadataByRefAsync(
  userDataPath: string,
  ref: string,
  repoRoot?: string,
): Promise<GitShelvedChangeListMetadata | null> {
  return await readShelfMetadataAsync(getShelfDirectory(userDataPath, ref, repoRoot));
}

/**
 * 把元数据投影成前端可直接消费的 shelf 列表项。
 */
function toShelfListItem(metadata: GitShelvedChangeListMetadata): GitShelvedChangeListItem {
  const paths = Array.from(new Set(
    metadata.roots.flatMap((item) => [
      ...(item.savedPaths || []),
      ...(item.untrackedFiles || []).map((file) => String(file.relativePath || "").trim().replace(/\\/g, "/")),
    ]),
  ));
  return {
    ref: metadata.ref,
    repoRoot: metadata.primaryRepoRoot,
    repoRoots: [...metadata.repoRoots],
    message: metadata.message,
    createdAt: metadata.createdAt,
    source: metadata.source,
    saveChangesPolicy: "shelve",
    state: metadata.state,
    displayName: buildShelvedChangeListDisplayName(metadata.ref, metadata.originalChangeListName),
    hasIndexPatch: metadata.roots.some((item) => item.hasIndexPatch),
    hasWorktreePatch: metadata.roots.some((item) => item.hasWorktreePatch),
    hasUntrackedFiles: metadata.roots.some((item) => item.untrackedFiles.length > 0),
    paths,
    originalChangeListName: metadata.originalChangeListName,
    lastError: String(metadata.lastError || "").trim() || undefined,
  };
}

/**
 * 将 Git 文本输出直接写入补丁文件，并返回是否生成了有效内容。
 */
async function writeGitTextOutputToFileAsync(
  runtime: Pick<GitShelfManagerRuntime, "runGitStdoutToFileAsync" | "toGitErrorMessage">,
  repoRoot: string,
  argv: string[],
  targetPath: string,
  fallback: string,
): Promise<{ ok: true; hasContent: boolean } | { ok: false; error: string }> {
  const res = await runtime.runGitStdoutToFileAsync(repoRoot, argv, targetPath, 10 * 60_000);
  if (!res.ok) {
    return {
      ok: false,
      error: runtime.toGitErrorMessage(res, fallback),
    };
  }
  const stat = await fsp.stat(targetPath).catch(() => null);
  return {
    ok: true,
    hasContent: (stat?.size || 0) > 0,
  };
}

/**
 * 核对要清理的改动确实都写进了补丁；无法确认时保留工作区。
 */
async function verifyShelvedPatchAsync(
  runtime: Pick<GitShelfManagerRuntime, "runGitExecAsync" | "toGitErrorMessage">,
  repoRoot: string,
  diffArgs: string[],
  patchPath: string,
  hasPatch: boolean,
): Promise<{ ok: true; paths: string[] } | { ok: false; error: string }> {
  const res = await runtime.runGitExecAsync(repoRoot, diffArgs, 30_000);
  if (!res.ok) return { ok: false, error: runtime.toGitErrorMessage(res, "确认搁置补丁路径失败") };
  const paths = Array.from(new Set(res.stdout.split("\0").filter(Boolean)));
  if (!hasPatch && paths.length === 0) return { ok: true, paths };

  const parsed = await listApplicableShelfPatchPathsAsync(runtime, repoRoot, patchPath);
  if (!parsed.ok) return parsed;
  if (parsed.paths.size !== paths.length
      || paths.some((item) => item !== item.trim().replace(/\\/g, "/") || !parsed.paths.has(item))) {
    return { ok: false, error: "搁置补丁没有包含全部改动，已保留工作区" };
  }
  return { ok: true, paths };
}

/**
 * 工作区内容经清洗过滤器处理后可能无法从补丁还原，遇到这类文件时停止清理。
 */
async function checkShelveFiltersAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  paths: string[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (paths.length === 0) return { ok: true };
  const config = await runtime.runGitExecAsync(repoRoot, ["config", "--null", "--get-regexp", "^filter\\..*\\.(clean|process)$"], 10_000);
  if (config.exitCode === 1) return { ok: true };
  if (!config.ok) return { ok: false, error: runtime.toGitErrorMessage(config, "检查搁置文件的过滤器失败") };

  const commands = new Map<string, string>();
  for (const entry of config.stdout.split("\0").filter(Boolean)) {
    const separator = entry.indexOf("\n");
    if (separator >= 0) commands.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  const filters = new Set(Array.from(commands)
    .filter(([, command]) => command.trim())
    .map(([key]) => key.slice("filter.".length, key.lastIndexOf("."))));
  if (filters.size === 0) return { ok: true };

  for (const batch of splitGitPathArgs(paths)) {
    const attributes = await runtime.runGitExecAsync(repoRoot, ["check-attr", "-z", "filter", "--", ...batch], 30_000);
    if (!attributes.ok) return { ok: false, error: runtime.toGitErrorMessage(attributes, "读取搁置文件的过滤器失败") };
    const fields = attributes.stdout.split("\0");
    for (let index = 0; index + 2 < fields.length; index += 3) {
      if (filters.has(fields[index + 2]!))
        return { ok: false, error: `无法确认过滤后的补丁能还原 ${fields[index]}，已保留工作区` };
    }
  }
  return { ok: true };
}

/**
 * 把目标根目录与路径集合编码成稳定目录名，避免路径中出现平台相关字符。
 */
function buildRootDirectoryName(repoRoot: string): string {
  return createHash("sha1").update(String(repoRoot || "").trim()).digest("hex");
}

/**
 * 返回指定 shelf 在目标仓根下的资源目录，供 diff/patch 等只读能力定位 patch 与未跟踪文件快照。
 */
export function getShelvedRootDirectory(
  userDataPath: string,
  ref: string,
  targetRepoRoot: string,
  currentRepoRoot?: string,
): string {
  return path.join(
    getShelfDirectory(userDataPath, ref, currentRepoRoot),
    "roots",
    buildRootDirectoryName(targetRepoRoot),
  );
}

/**
 * 为指定 root 写入 index/worktree 补丁文件；路径为空时创建空文件占位，便于后续统一流程处理。
 */
async function writeRootPatchFilesAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  rootDir: string,
  paths: string[],
): Promise<{
  ok: true;
  indexPaths: string[];
  worktreePaths: string[];
} | {
  ok: false;
  error: string;
}> {
  const normalizedPaths = Array.from(new Set(
    (Array.isArray(paths) ? paths : [])
      .map((item) => String(item || "").trim().replace(/\\/g, "/"))
      .filter(Boolean),
  ));
  const indexPatchPath = path.join(rootDir, "index.patch");
  const worktreePatchPath = path.join(rootDir, "worktree.patch");
  if (normalizedPaths.length <= 0) {
    await fsp.writeFile(indexPatchPath, "", "utf8");
    await fsp.writeFile(worktreePatchPath, "", "utf8");
    return {
      ok: true,
      indexPaths: [],
      worktreePaths: [],
    };
  }
  const diffArgs = ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--submodule=short"];
  const batches = splitGitPathArgs(normalizedPaths);
  /** 每批补丁先验证路径，再按原始字节拼接，避免大补丁占满内存。 */
  async function writeBatchesAsync(args: string[], target: string, fallback: string): Promise<{ ok: true; paths: string[] } | { ok: false; error: string }> {
    const saved: string[] = [];
    const part = target + ".part";
    try {
      for (const [index, batch] of batches.entries()) {
        const output = index === 0 ? target : part;
        const patch = await writeGitTextOutputToFileAsync(runtime, repoRoot,
          [...args, "--binary", "--full-index", "--src-prefix=a/", "--dst-prefix=b/", "--", ...batch], output, fallback);
        if (!patch.ok) return patch;
        const verified = await verifyShelvedPatchAsync(runtime, repoRoot, [...args, "--name-only", "-z", "--", ...batch], output, patch.hasContent);
        if (!verified.ok) return verified;
        for (const file of verified.paths) saved.push(file);
        if (index && patch.hasContent) await pipeline(createReadStream(part), createWriteStream(target, { flags: "a" }));
      }
      return { ok: true, paths: saved };
    } finally {
      if (batches.length > 1) await fsp.rm(part, { force: true });
    }
  }
  const [indexPaths, worktreePaths] = await Promise.all([
    writeBatchesAsync([...diffArgs, "--cached"], indexPatchPath, "生成已暂存改动补丁失败"),
    writeBatchesAsync(diffArgs, worktreePatchPath, "生成工作区改动补丁失败"),
  ]);
  if (!indexPaths.ok) return indexPaths;
  if (!worktreePaths.ok) return worktreePaths;
  return {
    ok: true,
    indexPaths: indexPaths.paths,
    worktreePaths: worktreePaths.paths,
  };
}

/**
 * 把未跟踪文件复制进 shelf 目录，并返回恢复时所需的文件清单。
 */
async function copyUntrackedPathToShelfAsync(sourcePath: string, targetPath: string): Promise<void> {
  await ensureDirectoryAsync(path.dirname(targetPath));
  await fsp.cp(sourcePath, targetPath, {
    recursive: true,
    force: false,
    errorOnExist: true,
    /** 检查每一项，避免把目录里的链接当成已备份的文件。 */
    async filter(currentPath) {
      if ((await fsp.lstat(currentPath)).isSymbolicLink())
        throw new Error(`无法安全搁置未跟踪的符号链接 ${path.basename(currentPath)}，已保留工作区`);
      return true;
    },
  });
}

/**
 * 把未跟踪文件或目录复制进 shelf 目录，并返回恢复时所需的文件清单。
 */
async function snapshotUntrackedFilesAsync(
  repoRoot: string,
  rootDir: string,
  files: string[],
): Promise<GitShelvedRootEntry["untrackedFiles"]> {
  const storedFiles: GitShelvedRootEntry["untrackedFiles"] = [];
  for (let index = 0; index < files.length; index += 1) {
    const relativePath = String(files[index] || "").trim().replace(/\\/g, "/");
    if (!relativePath) continue;
    const sourcePath = path.join(repoRoot, relativePath);
    const storagePath = path.join("untracked", String(index));
    const targetPath = path.join(rootDir, storagePath);
    await copyUntrackedPathToShelfAsync(sourcePath, targetPath);
    storedFiles.push({
      relativePath,
      storagePath,
    });
  }
  return storedFiles;
}

/**
 * 写入单条 shelf root 数据，并返回最终元数据片段。
 */
async function createShelvedRootEntryAsync(
  runtime: GitShelfManagerRuntime,
  shelfDir: string,
  rootChangeSet: GitShelveChangeListDescriptor["roots"][number],
): Promise<{ ok: true; entry: GitShelvedRootEntry } | { ok: false; error: string }> {
  const repoRoot = String(rootChangeSet.repoRoot || "").trim();
  const savedPaths = Array.from(new Set(
    (Array.isArray(rootChangeSet.paths) ? rootChangeSet.paths : [])
      .map((item) => String(item || "").trim().replace(/\\/g, "/"))
      .filter(Boolean),
  ));
  const untrackedPaths = Array.from(new Set(
    (Array.isArray(rootChangeSet.untrackedPaths) ? rootChangeSet.untrackedPaths : [])
      .map((item) => String(item || "").trim().replace(/\\/g, "/"))
      .filter(Boolean),
  ));
  const untracked = new Set(untrackedPaths);
  const filters = await checkShelveFiltersAsync(runtime, repoRoot, savedPaths.filter((item) => !untracked.has(item)));
  if (!filters.ok) return filters;
  const rootDir = path.join(shelfDir, "roots", buildRootDirectoryName(repoRoot));
  await ensureDirectoryAsync(rootDir);
  const patchRes = await writeRootPatchFilesAsync(runtime, repoRoot, rootDir, savedPaths);
  if (!patchRes.ok) return patchRes;
  let storedUntrackedFiles: GitShelvedRootEntry["untrackedFiles"];
  try {
    storedUntrackedFiles = await snapshotUntrackedFilesAsync(repoRoot, rootDir, untrackedPaths);
  } catch (error) {
    return { ok: false, error: String((error as Error)?.message || "保存未跟踪文件失败，已保留工作区") };
  }
  return {
    ok: true,
    entry: {
      repoRoot,
      savedPaths,
      indexPaths: patchRes.indexPaths,
      worktreePaths: patchRes.worktreePaths,
      hasIndexPatch: patchRes.indexPaths.length > 0,
      hasWorktreePatch: patchRes.worktreePaths.length > 0,
      untrackedFiles: storedUntrackedFiles,
    },
  };
}

/**
 * 规整导入 patch 中解析出的路径；遇到 rename 简写时优先提取目标路径。
 */
function normalizeImportedPatchPath(rawPath: string): string {
  let nextPath = String(rawPath || "").trim().replace(/\\/g, "/");
  if (!nextPath) return "";
  const braceRenameMatch = nextPath.match(/^(.*)\{(.+?) => (.+?)\}(.*)$/);
  if (braceRenameMatch) {
    nextPath = `${braceRenameMatch[1] || ""}${braceRenameMatch[3] || ""}${braceRenameMatch[4] || ""}`;
  } else {
    const renameMatch = nextPath.match(/^(.+?) => (.+)$/);
    if (renameMatch?.[2]) nextPath = renameMatch[2];
  }
  if ((nextPath.startsWith("\"") && nextPath.endsWith("\"")) || (nextPath.startsWith("'") && nextPath.endsWith("'"))) {
    nextPath = nextPath.slice(1, -1);
  }
  return nextPath.trim();
}

/**
 * 借助 `git apply --numstat --summary` 验证 patch 文件并提取涉及路径，供导入 shelf 元数据复用。
 */
async function listImportedPatchPathsAsync(
  runtime: Pick<GitShelfManagerRuntime, "runGitExecAsync" | "toGitErrorMessage">,
  repoRoot: string,
  patchFilePath: string,
): Promise<{ ok: true; paths: string[] } | { ok: false; error: string }> {
  const res = await runtime.runGitExecAsync(repoRoot, ["apply", "--numstat", "--summary", patchFilePath], 30_000);
  if (!res.ok) {
    return {
      ok: false,
      error: runtime.toGitErrorMessage(res, `解析 Patch 失败：${path.basename(patchFilePath)}`),
    };
  }
  const paths = Array.from(new Set(
    String(res.stdout || "")
      .split(/\r?\n/)
      .map((line) => {
        const segments = line.split("\t");
        return segments.length >= 3 ? normalizeImportedPatchPath(segments[segments.length - 1] || "") : "";
      })
      .filter(Boolean),
  ));
  if (paths.length <= 0) {
    return {
      ok: false,
      error: `未从 ${path.basename(patchFilePath)} 中解析出可恢复的文件路径`,
    };
  }
  return { ok: true, paths };
}

/**
 * 按 patch 文件名生成默认搁置说明，保持导入记录在列表中的可读性。
 */
function buildImportedPatchMessage(filePath: string): string {
  const baseName = path.basename(filePath, path.extname(filePath)).replace(/[_-]+/g, " ").trim();
  return baseName || `导入 Patch @ ${new Date().toISOString()}`;
}

/**
 * 把单个外部 patch 文件导入统一 shelf 平台，复用现有元数据结构，后续仍走同一套 unshelve 链路。
 */
async function importPatchFileAsync(
  runtime: GitShelfManagerRuntime,
  patchFilePath: string,
): Promise<{ ok: true; saved: GitShelvedChangeListSavedEntry } | { ok: false; error: string }> {
  const normalizedPatchFilePath = String(patchFilePath || "").trim();
  if (!normalizedPatchFilePath) return { ok: false, error: "缺少 Patch 文件路径" };
  const patchStat = await fsp.stat(normalizedPatchFilePath).catch(() => null);
  if (!patchStat?.isFile()) {
    return { ok: false, error: `Patch 文件不存在：${normalizedPatchFilePath}` };
  }
  const parsedPathsRes = await listImportedPatchPathsAsync(runtime, runtime.repoRoot, normalizedPatchFilePath);
  if (!parsedPathsRes.ok) return parsedPathsRes;

  const shelfId = createShelfId();
  const ref = buildShelfRef(shelfId);
  const shelfDir = getShelfDirectory(runtime.userDataPath, ref, runtime.repoRoot);
  const rootDir = path.join(shelfDir, "roots", buildRootDirectoryName(runtime.repoRoot));
  await ensureDirectoryAsync(rootDir);
  await Promise.all([
    fsp.writeFile(path.join(rootDir, "index.patch"), "", "utf8"),
    fsp.copyFile(normalizedPatchFilePath, path.join(rootDir, "worktree.patch")),
  ]);

  const message = buildImportedPatchMessage(normalizedPatchFilePath);
  const metadata: GitShelvedChangeListMetadata = {
    version: GIT_SHELF_STORE_VERSION,
    id: shelfId,
    ref,
    message,
    createdAt: new Date(patchStat.mtimeMs || Date.now()).toISOString(),
    source: "manual",
    saveChangesPolicy: "shelve",
    state: "saved",
    primaryRepoRoot: runtime.repoRoot,
    repoRoots: [runtime.repoRoot],
    roots: [{
      repoRoot: runtime.repoRoot,
      savedPaths: parsedPathsRes.paths,
      indexPaths: [],
      worktreePaths: parsedPathsRes.paths,
      hasIndexPatch: false,
      hasWorktreePatch: true,
      untrackedFiles: [],
    }],
    restoreProgress: {
      repoProgress: {},
    },
  };
  await writeShelfMetadataAsync(shelfDir, metadata);
  emitShelfManagerChange(runtime, {
    type: "created",
    ref,
    repoRoot: runtime.repoRoot,
    state: metadata.state,
  });
  return {
    ok: true,
    saved: {
      ref,
      repoRoot: runtime.repoRoot,
      repoRoots: [runtime.repoRoot],
      message,
      source: "manual",
      saveChangesPolicy: "shelve",
      displayName: buildShelvedChangeListDisplayName(ref),
      hasUntrackedFiles: false,
    },
  };
}

/**
 * 更新 shelf 状态机并立即回写磁盘。
 */
async function updateShelfStateAsync(
  shelfDir: string,
  metadata: GitShelvedChangeListMetadata,
  state: GitShelfState,
  patch?: {
    lastError?: string;
    restoreProgress?: GitShelvedChangeListMetadata["restoreProgress"];
  },
): Promise<GitShelvedChangeListMetadata> {
  const nextMetadata: GitShelvedChangeListMetadata = {
    ...metadata,
    state,
    lastError: patch?.lastError,
    restoreProgress: patch?.restoreProgress ?? metadata.restoreProgress,
  };
  await writeShelfMetadataAsync(shelfDir, nextMetadata);
  return nextMetadata;
}

/**
 * 判断当前 shelf 元数据是否仍保留可恢复内容，用于 partial unshelve 后决定保留还是删除条目。
 */
function hasRestorableShelfContent(metadata: GitShelvedChangeListMetadata): boolean {
  return metadata.roots.some((rootEntry) => (
    rootEntry.indexPaths.length > 0
    || rootEntry.worktreePaths.length > 0
    || rootEntry.untrackedFiles.length > 0
  ));
}

/**
 * 按各层实际恢复的路径裁剪元数据，保留未应用的补丁和文件。
 */
function removeAppliedPathsFromMetadata(
  metadata: GitShelvedChangeListMetadata,
  repoProgress: NonNullable<GitShelvedChangeListMetadata["restoreProgress"]>["repoProgress"],
  failedRepoRoots: string[] = [],
): GitShelvedChangeListMetadata {
  const nextRoots = metadata.roots.map((rootEntry) => {
    const progress = repoProgress?.[rootEntry.repoRoot];
    if (!progress) return rootEntry;
    const restoredIndex = new Set(progress.indexPaths);
    const restoredWorktree = new Set(progress.worktreePaths);
    const restoredUntracked = new Set(progress.untrackedPaths);
    const indexPaths = rootEntry.indexPaths.filter((item) => !restoredIndex.has(item));
    const worktreePaths = rootEntry.worktreePaths.filter((item) => !restoredWorktree.has(item));
    const untrackedFiles = rootEntry.untrackedFiles.filter((item) => !restoredUntracked.has(item.relativePath));
    const savedPaths = Array.from(new Set([
      ...indexPaths,
      ...worktreePaths,
      ...untrackedFiles.map((item) => String(item.relativePath || "").trim().replace(/\\/g, "/")),
    ]));
    return {
      ...rootEntry,
      savedPaths,
      indexPaths,
      worktreePaths,
      hasIndexPatch: rootEntry.hasIndexPatch && indexPaths.length > 0,
      hasWorktreePatch: rootEntry.hasWorktreePatch && worktreePaths.length > 0,
      untrackedFiles,
    };
  }).filter((rootEntry) => (
    failedRepoRoots.includes(rootEntry.repoRoot)
    || rootEntry.indexPaths.length > 0
    || rootEntry.worktreePaths.length > 0
    || rootEntry.untrackedFiles.length > 0
  ));
  return {
    ...metadata,
    roots: nextRoots,
    repoRoots: nextRoots.map((item) => item.repoRoot),
    primaryRepoRoot: nextRoots[0]?.repoRoot || metadata.primaryRepoRoot,
  };
}

/**
 * 列出当前仓库关联的 shelf 记录；默认仅返回可恢复的活动记录。
 */
export class ShelveChangesManager {
  private readonly runtime: GitShelfManagerRuntime;

  /**
   * 初始化 shelf 管理器。
   */
  constructor(runtime: GitShelfManagerRuntime) {
    this.runtime = runtime;
  }

  /**
   * 返回当前工作区的 shelf 资源根目录。
   */
  getShelfResourcesDirectory(): string {
    return getShelfStoreRoot(this.runtime.userDataPath, this.runtime.repoRoot);
  }

  /**
   * 列出当前仓库可见的 shelf 记录；多仓记录只要命中当前仓即可展示。
   */
  async listShelvedChangeListsAsync(payload?: {
    includeHidden?: boolean;
    source?: GitShelfSource | "all";
  }): Promise<GitShelvedChangeListItem[]> {
    let entries: string[] = [];
    try {
      entries = await fsp.readdir(this.getShelfResourcesDirectory());
    } catch {
      return [];
    }
    const sourceFilter = payload?.source || "all";
    const repoKey = toFsPathKey(this.runtime.repoRoot);
    return (
      await Promise.all(
        entries.map(async (entry) => await readShelfMetadataAsync(path.join(this.getShelfResourcesDirectory(), entry))),
      )
    )
      .filter((metadata): metadata is GitShelvedChangeListMetadata => !!metadata)
      .filter((metadata) => metadata.repoRoots.some((repoRoot) => toFsPathKey(repoRoot) === repoKey))
      .filter((metadata) => sourceFilter === "all" || metadata.source === sourceFilter)
      .filter((metadata) => payload?.includeHidden === true || ACTIVE_SHELF_STATES.has(metadata.state))
      .map((metadata) => toShelfListItem(metadata))
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  }

  /**
   * 创建一条平台级 shelf 记录；调用方需在成功回滚后再将其标记为 `saved`。
   */
  async createShelvedChangeListAsync(
    descriptor: GitShelveChangeListDescriptor,
  ): Promise<{ ok: true; saved: GitShelvedChangeListSavedEntry | null } | { ok: false; error: string }> {
    const normalizedMessage = String(descriptor.message || "").trim() || `Shelf changes @ ${new Date().toISOString()}`;
    const normalizedRoots = Array.from(new Map(
      (Array.isArray(descriptor.roots) ? descriptor.roots : [])
        .map((item) => [String(item.repoRoot || "").trim(), {
          repoRoot: String(item.repoRoot || "").trim(),
          paths: Array.from(new Set((item.paths || []).map((pathItem) => String(pathItem || "").trim().replace(/\\/g, "/")).filter(Boolean))),
          untrackedPaths: Array.from(new Set((item.untrackedPaths || []).map((pathItem) => String(pathItem || "").trim().replace(/\\/g, "/")).filter(Boolean))),
        }]),
    ).values()).filter((item) => item.repoRoot);
    if (normalizedRoots.length <= 0) return { ok: true, saved: null };

    const shelfId = createShelfId();
    const ref = buildShelfRef(shelfId);
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    await ensureDirectoryAsync(shelfDir);
    this.runtime.emitProgress?.(this.runtime.repoRoot, "正在搁置本地改动", normalizedMessage);

    const rootEntries: GitShelvedRootEntry[] = [];
    for (const rootChangeSet of normalizedRoots) {
      const entryRes = await createShelvedRootEntryAsync(this.runtime, shelfDir, rootChangeSet);
      if (!entryRes.ok) {
        await fsp.rm(shelfDir, { recursive: true, force: true });
        return entryRes;
      }
      const hasSavedContent = entryRes.entry.hasIndexPatch || entryRes.entry.hasWorktreePatch || entryRes.entry.untrackedFiles.length > 0;
      if (hasSavedContent) rootEntries.push(entryRes.entry);
    }

    if (rootEntries.length <= 0) {
      await fsp.rm(shelfDir, { recursive: true, force: true });
      return { ok: true, saved: null };
    }

    const metadata: GitShelvedChangeListMetadata = {
      version: GIT_SHELF_STORE_VERSION,
      id: shelfId,
      ref,
      message: normalizedMessage,
      createdAt: new Date().toISOString(),
      source: descriptor.source,
      saveChangesPolicy: "shelve",
      state: "orphaned",
      primaryRepoRoot: rootEntries[0]!.repoRoot,
      repoRoots: rootEntries.map((item) => item.repoRoot),
      originalChangeListId: String(descriptor.changeListId || "").trim() || undefined,
      originalChangeListName: String(descriptor.changeListName || "").trim() || undefined,
      roots: rootEntries,
      changeListSnapshots: Array.isArray(descriptor.changeListSnapshots) ? descriptor.changeListSnapshots : undefined,
      restoreProgress: {
        repoProgress: {},
      },
    };
    await writeShelfMetadataAsync(shelfDir, metadata);
    emitShelfManagerChange(this.runtime, {
      type: "created",
      ref,
      repoRoot: metadata.primaryRepoRoot,
      state: metadata.state,
    });
    return {
      ok: true,
      saved: {
        ref,
        repoRoot: metadata.primaryRepoRoot,
        repoRoots: [...metadata.repoRoots],
        message: normalizedMessage,
        source: descriptor.source,
        saveChangesPolicy: "shelve",
        displayName: buildShelvedChangeListDisplayName(ref, metadata.originalChangeListName),
        hasUntrackedFiles: metadata.roots.some((item) => item.untrackedFiles.length > 0),
        originalChangeListId: metadata.originalChangeListId,
        originalChangeListName: metadata.originalChangeListName,
      },
    };
  }

  /**
   * 批量导入外部 patch/diff 文件；单文件失败不会回滚其他已成功导入的记录。
   */
  async importPatchFilesAsync(
    filePaths: string[],
  ): Promise<{ imported: GitShelvedChangeListSavedEntry[]; failed: Array<{ path: string; error: string }> }> {
    const normalizedFilePaths = Array.from(new Set(
      (Array.isArray(filePaths) ? filePaths : [])
        .map((item) => String(item || "").trim())
        .filter(Boolean),
    ));
    const imported: GitShelvedChangeListSavedEntry[] = [];
    const failed: Array<{ path: string; error: string }> = [];
    for (const filePath of normalizedFilePaths) {
      const importRes = await importPatchFileAsync(this.runtime, filePath);
      if (!importRes.ok) {
        failed.push({
          path: filePath,
          error: importRes.error,
        });
        continue;
      }
      imported.push(importRes.saved);
    }
    return {
      imported,
      failed,
    };
  }

  /**
   * 把指定 shelf 标记为正常可恢复状态。
   */
  async markChangeListSavedAsync(ref: string): Promise<void> {
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    const metadata = await readShelfMetadataAsync(shelfDir);
    if (!metadata) return;
    const nextMetadata = await updateShelfStateAsync(shelfDir, metadata, "saved", {
      lastError: undefined,
      restoreProgress: {
        repoProgress: {},
      },
    });
    emitShelfManagerChange(this.runtime, {
      type: "saved",
      ref: nextMetadata.ref,
      repoRoot: nextMetadata.primaryRepoRoot,
      state: nextMetadata.state,
    });
  }

  /**
   * 把指定 shelf 标记为孤儿状态，并记录失败原因。
   */
  async markChangeListAsOrphanedAsync(ref: string, lastError: string): Promise<void> {
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    const metadata = await readShelfMetadataAsync(shelfDir);
    if (!metadata) return;
    const nextMetadata = await updateShelfStateAsync(shelfDir, metadata, "orphaned", {
      lastError: String(lastError || "").trim() || "搁置记录处于孤儿状态",
    });
    emitShelfManagerChange(this.runtime, {
      type: "orphaned",
      ref: nextMetadata.ref,
      repoRoot: nextMetadata.primaryRepoRoot,
      state: nextMetadata.state,
    });
  }

  /**
   * 重命名指定 shelf 记录，仅更新列表展示说明与持久化元数据。
   */
  async renameChangeListAsync(ref: string, message: string): Promise<void> {
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    const metadata = await readShelfMetadataAsync(shelfDir);
    if (!metadata) return;
    const nextMetadata = {
      ...metadata,
      message: String(message || "").trim() || metadata.message,
    };
    await writeShelfMetadataAsync(shelfDir, nextMetadata);
    emitShelfManagerChange(this.runtime, {
      type: "renamed",
      ref: nextMetadata.ref,
      repoRoot: nextMetadata.primaryRepoRoot,
      state: nextMetadata.state,
    });
  }

  /**
   * 把指定 shelf 记录移入回收区，供前端在 showRecycled 模式下继续查看与恢复。
   */
  async recycleChangeListAsync(ref: string): Promise<void> {
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    const metadata = await readShelfMetadataAsync(shelfDir);
    if (!metadata) return;
    const nextMetadata = await updateShelfStateAsync(shelfDir, metadata, "recycled", {
      lastError: undefined,
    });
    emitShelfManagerChange(this.runtime, {
      type: "recycled",
      ref: nextMetadata.ref,
      repoRoot: nextMetadata.primaryRepoRoot,
      state: nextMetadata.state,
    });
  }

  /**
   * 把回收区或已删除列表中的 shelf 记录恢复回活动视图。
   */
  async restoreArchivedChangeListAsync(ref: string): Promise<void> {
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    const metadata = await readShelfMetadataAsync(shelfDir);
    if (!metadata) return;
    const nextMetadata = await updateShelfStateAsync(shelfDir, metadata, "saved", {
      lastError: undefined,
    });
    emitShelfManagerChange(this.runtime, {
      type: "restored-to-list",
      ref: nextMetadata.ref,
      repoRoot: nextMetadata.primaryRepoRoot,
      state: nextMetadata.state,
    });
  }

  /**
   * 恢复搁置记录，按实际应用结果保留需要重试的改动。
   */
  async unshelveChangeListAsync(
    ref: string,
    options?: GitShelveRestoreOptions,
  ): Promise<{ ok: true } | { ok: false; error: string; conflictRepoRoots?: string[]; failedRepoRoots?: string[] }> {
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    const metadata = await readShelfMetadataAsync(shelfDir);
    if (!metadata) {
      return { ok: false, error: `未找到 ${ref} 对应的搁置记录` };
    }
    if (metadata.state === "orphaned") {
      return { ok: false, error: metadata.lastError || "该搁置记录处于孤儿状态，无法自动恢复" };
    }

    this.runtime.emitProgress?.(this.runtime.repoRoot, "正在恢复本地改动", metadata.ref);
    let currentMetadata = await updateShelfStateAsync(shelfDir, metadata, "restoring", {
      lastError: undefined,
      restoreProgress: metadata.restoreProgress || { repoProgress: {} },
    });
    const restoreRes = await doSystemUnshelveAsync(this.runtime, this.runtime.userDataPath, shelfDir, currentMetadata, options);
    const removeAppliedFromShelf = options?.removeAppliedFromShelf !== false;
    if (!restoreRes.ok) {
      const remaining = removeAppliedFromShelf
        ? removeAppliedPathsFromMetadata(currentMetadata, restoreRes.restoreProgress.repoProgress, restoreRes.failedRepoRoots)
        : currentMetadata;
      await updateShelfStateAsync(shelfDir, remaining, "restore-failed", {
        lastError: restoreRes.error,
        restoreProgress: removeAppliedFromShelf ? { repoProgress: {} } : restoreRes.restoreProgress,
      });
      emitShelfManagerChange(this.runtime, {
        type: "restore-failed",
        ref: remaining.ref,
        repoRoot: remaining.primaryRepoRoot,
        state: "restore-failed",
      });
      return {
        ok: false,
        error: restoreRes.error,
        conflictRepoRoots: restoreRes.conflictRepoRoots,
        failedRepoRoots: restoreRes.failedRepoRoots,
      };
    }

    currentMetadata = await updateShelfStateAsync(shelfDir, currentMetadata, "restoring", {
      restoreProgress: restoreRes.restoreProgress,
    });
    if (!removeAppliedFromShelf) {
      await updateShelfStateAsync(shelfDir, currentMetadata, "saved", {
        lastError: undefined,
        restoreProgress: {
          repoProgress: {},
        },
      });
      return { ok: true };
    }
    const nextMetadata = removeAppliedPathsFromMetadata(currentMetadata, restoreRes.restoreProgress.repoProgress);
    if (!hasRestorableShelfContent(nextMetadata)) {
      await fsp.rm(shelfDir, { recursive: true, force: true });
      emitShelfManagerChange(this.runtime, {
        type: "removed-after-unshelve",
        ref: metadata.ref,
        repoRoot: metadata.primaryRepoRoot,
      });
      return { ok: true };
    }
    const savedMetadata = await updateShelfStateAsync(shelfDir, nextMetadata, "saved", {
      lastError: undefined,
      restoreProgress: {
        repoProgress: {},
      },
    });
    emitShelfManagerChange(this.runtime, {
      type: "unshelved",
      ref: savedMetadata.ref,
      repoRoot: savedMetadata.primaryRepoRoot,
      state: savedMetadata.state,
    });
    return { ok: true };
  }

  /**
   * 删除指定 shelf 记录；默认先进入 deleted 状态，显式永久删除时才真正移除资源目录。
   */
  async deleteChangeListAsync(ref: string, options?: { permanently?: boolean }): Promise<void> {
    const shelfDir = getShelfDirectory(this.runtime.userDataPath, ref, this.runtime.repoRoot);
    const metadata = await readShelfMetadataAsync(shelfDir);
    if (!metadata) return;
    if (options?.permanently === true) {
      await fsp.rm(shelfDir, {
        recursive: true,
        force: true,
      });
      emitShelfManagerChange(this.runtime, {
        type: "removed",
        ref: metadata.ref,
        repoRoot: metadata.primaryRepoRoot,
      });
      return;
    }
    const nextMetadata = await updateShelfStateAsync(shelfDir, metadata, "deleted", {
      lastError: undefined,
    });
    emitShelfManagerChange(this.runtime, {
      type: "deleted",
      ref: nextMetadata.ref,
      repoRoot: nextMetadata.primaryRepoRoot,
      state: nextMetadata.state,
    });
  }
}
