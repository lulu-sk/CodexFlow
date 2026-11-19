// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { createHash } from "node:crypto";
import { constants as fsConstants, promises as fsp } from "node:fs";
import path from "node:path";
import { ChangeListManagerEx } from "../changelists";
import { toFsPathKey } from "../pathKey";
import { splitGitPathArgs } from "../pathArgs";
import type {
  GitShelfManagerRuntime,
  GitShelveRestoreOptions,
  GitShelvedChangeListMetadata,
  GitShelvedRootEntry,
} from "./types";

export type GitSystemUnshelveResult =
  | {
      ok: true;
      restoreProgress: NonNullable<GitShelvedChangeListMetadata["restoreProgress"]>;
    }
  | {
      ok: false;
      error: string;
      conflictRepoRoots?: string[];
      failedRepoRoots: string[];
      restoreProgress: NonNullable<GitShelvedChangeListMetadata["restoreProgress"]>;
    };

type ShelfPathRestoreResult = { appliedPaths: string[]; error?: string };

/**
 * 确保目标目录存在，供恢复未跟踪文件时安全创建父目录。
 */
async function ensureDirectoryAsync(targetPath: string): Promise<void> {
  await fsp.mkdir(targetPath, { recursive: true });
}

/**
 * 判断目标路径是否已存在，避免 unshelve 恢复未跟踪文件时发生静默覆盖。
 */
async function pathExistsAsync(targetPath: string): Promise<boolean> {
  try {
    await fsp.lstat(targetPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * 检查工作区里的上级目录，避免把备份恢复到链接指向的其他位置。
 */
async function checkUntrackedTargetParentsAsync(repoRoot: string, targetPath: string): Promise<void> {
  const root = path.resolve(repoRoot);
  let parent = path.dirname(path.resolve(targetPath));
  while (parent !== root && parent !== path.dirname(parent)) {
    const entry = await fsp.lstat(parent).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (entry && !entry.isDirectory()) throw new Error("上级路径不是普通目录，已保留搁置记录");
    parent = path.dirname(parent);
  }
}

/**
 * 比较搁置和工作区的普通文件及目录内容，不跟随链接。
 */
async function hasSameStoredPathContentAsync(sourcePath: string, targetPath: string): Promise<boolean> {
  try {
    const [sourceStat, targetStat] = await Promise.all([fsp.lstat(sourcePath), fsp.lstat(targetPath)]);
    if (sourceStat.isDirectory() || targetStat.isDirectory()) {
      if (!sourceStat.isDirectory() || !targetStat.isDirectory()) return false;
      const [sourceEntries, targetEntries] = await Promise.all([
        fsp.readdir(sourcePath, { withFileTypes: true }),
        fsp.readdir(targetPath, { withFileTypes: true }),
      ]);
      if (sourceEntries.length !== targetEntries.length) return false;
      const targetEntryMap = new Map(targetEntries.map((entry) => [entry.name, entry]));
      for (const sourceEntry of sourceEntries) {
        const targetEntry = targetEntryMap.get(sourceEntry.name);
        if (!targetEntry) return false;
        if (sourceEntry.isDirectory() !== targetEntry.isDirectory()) return false;
        if (sourceEntry.isFile() !== targetEntry.isFile()) return false;
        const childSourcePath = path.join(sourcePath, sourceEntry.name);
        const childTargetPath = path.join(targetPath, sourceEntry.name);
        if (!(await hasSameStoredPathContentAsync(childSourcePath, childTargetPath))) return false;
      }
      return true;
    }
    if (!sourceStat.isFile() || !targetStat.isFile()) return false;
    if (sourceStat.size !== targetStat.size) return false;
    const [sourceBuffer, targetBuffer] = await Promise.all([fsp.readFile(sourcePath), fsp.readFile(targetPath)]);
    return sourceBuffer.equals(targetBuffer);
  } catch {
    return false;
  }
}

/**
 * 把 shelf 中保存的未跟踪文件或目录复制回工作区，统一兼容普通文件与目录快照。
 */
async function restoreStoredUntrackedPathAsync(sourcePath: string, targetPath: string): Promise<void> {
  const sourceStat = await fsp.lstat(sourcePath);
  if (!sourceStat.isDirectory() && !sourceStat.isFile())
    throw new Error("无法确认搁置中的链接可以安全恢复，已保留搁置记录");
  await ensureDirectoryAsync(path.dirname(targetPath));
  if (sourceStat.isDirectory()) {
    await fsp.cp(sourcePath, targetPath, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true });
    return;
  }
  await fsp.copyFile(sourcePath, targetPath, fsConstants.COPYFILE_EXCL);
}

/**
 * 把目标根目录编码成稳定目录名，和 shelf manager 的根目录布局保持一致。
 */
function buildRootDirectoryName(repoRoot: string): string {
  return createHash("sha1").update(String(repoRoot || "").trim()).digest("hex");
}

/**
 * 读取未合并路径，避免继续向同一文件叠加补丁。
 */
async function listUnmergedPathsAsync(
  runtime: Pick<GitShelfManagerRuntime, "runGitExecAsync">,
  repoRoot: string,
): Promise<Set<string> | undefined> {
  const res = await runtime.runGitExecAsync(repoRoot, ["diff", "--name-only", "--diff-filter=U", "-z"], 10_000);
  return res.ok ? new Set(res.stdout.split("\0").filter(Boolean)) : undefined;
}

/**
 * 规整 restore 选中的路径集合；空集合表示恢复全部文件。
 */
function normalizeRestoreSelectedPaths(selectedPaths?: string[]): Set<string> {
  return new Set(
    (Array.isArray(selectedPaths) ? selectedPaths : [])
      .map((item) => String(item || "").trim().replace(/\\/g, "/"))
      .filter(Boolean),
  );
}

/**
 * 仅处理当前选中且本层尚未恢复的路径，避免一次部分恢复影响其余文件。
 */
function selectPendingShelfPaths(paths: string[], selected: Set<string>, applied?: string[]): string[] {
  const alreadyApplied = new Set(applied);
  return paths.filter((item) => (selected.size === 0 || selected.has(item)) && !alreadyApplied.has(item));
}

/**
 * 确认目标是内容已与补丁一致的未跟踪文件，恢复时只补暂存记录。
 */
async function isAlreadyPresentPatchAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  patchPath: string,
  filePath: string,
): Promise<boolean> {
  const untracked = await runtime.runGitExecAsync(
    repoRoot,
    ["--literal-pathspecs", "ls-files", "--others", "-z", "--", filePath],
    30_000,
  );
  if (!untracked.ok || !untracked.stdout.split("\0").includes(filePath)) return false;
  const args = ["--whitespace=nowarn", patchIncludeArg(filePath), patchPath];
  const reverseCheck = await runtime.runGitSpawnAsync(repoRoot, ["apply", "--reverse", "--check", ...args], 180_000);
  if (!reverseCheck.ok) return false;
  const indexCheck = await runtime.runGitSpawnAsync(repoRoot, ["apply", "--cached", "--check", ...args], 180_000);
  return indexCheck.ok;
}

/**
 * 转义补丁筛选参数里的通配符，确保只匹配选中的文件。
 */
function patchIncludeArg(filePath: string): string {
  return `--include=${filePath.replace(/[*?\[\\]/g, "\\$&")}`;
}

/**
 * 读取 Git 实际识别到的补丁路径，区分未匹配与成功应用。
 */
export async function listApplicableShelfPatchPathsAsync(
  runtime: Pick<GitShelfManagerRuntime, "runGitExecAsync" | "toGitErrorMessage">,
  repoRoot: string,
  patchPath: string,
  includedPaths: string[] = [],
  reverse = false,
): Promise<{ ok: true; paths: Set<string>; orderedPaths: string[] } | { ok: false; error: string }> {
  const orderedPaths: string[] = [];
  const batches = includedPaths.length ? splitGitPathArgs(includedPaths, patchIncludeArg) : [[]];
  for (const paths of batches) {
    const res = await runtime.runGitExecAsync(
      repoRoot, ["apply", "--numstat", "-z", ...(reverse ? ["--reverse"] : []), ...paths.map(patchIncludeArg), patchPath], 30_000,
    );
    if (!res.ok) return { ok: false, error: runtime.toGitErrorMessage(res, "读取搁置补丁路径失败") };
    for (const line of res.stdout.split("\0"))
      if (line) orderedPaths.push(line.replace(/^[^\t]+\t[^\t]+\t/, ""));
  }
  return { ok: true, paths: new Set(orderedPaths), orderedPaths };
}

/**
 * Git 反向应用时会倒序处理补丁，据此配对重命名前后的路径。
 */
async function readShelfPatchOldPathsAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  patchPath: string,
): Promise<{ ok: true; paths: Map<string, Set<string>> } | { ok: false; error: string }> {
  const [after, before] = await Promise.all([
    listApplicableShelfPatchPathsAsync(runtime, repoRoot, patchPath),
    listApplicableShelfPatchPathsAsync(runtime, repoRoot, patchPath, [], true),
  ]);
  if (!after.ok) return after;
  if (!before.ok) return before;
  if (after.orderedPaths.length !== before.orderedPaths.length)
    return { ok: false, error: "无法核对搁置补丁中的原始路径" };
  const paths = new Map<string, Set<string>>();
  for (const [index, afterPath] of after.orderedPaths.entries()) {
    const beforePaths = paths.get(afterPath) || new Set<string>();
    beforePaths.add(before.orderedPaths.at(-index - 1)!);
    paths.set(afterPath, beforePaths);
  }
  return { ok: true, paths };
}

/**
 * 工作区三方应用会写入暂存区；合并成功后只还原该路径原先的暂存条目。
 */
async function applyWorktreePatchThreeWayAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  filePaths: string[],
  applyArgs: string[],
  fallback: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const index = await runtime.runGitExecAsync(
    repoRoot, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...filePaths], 30_000,
  );
  if (!index.ok) return { ok: false, error: runtime.toGitErrorMessage(index, fallback) };
  const entries = new Map<string, string>();
  for (const line of index.stdout.split("\0").filter(Boolean)) {
    const entry = /^([0-7]+) ([a-f0-9]+) 0\t/.exec(line);
    const filePath = entry ? line.slice(entry[0].length) : "";
    if (!entry || !filePaths.includes(filePath))
      return { ok: false, error: `${fallback}：无法确认 ${filePaths[0]} 的暂存状态` };
    entries.set(filePath, `${entry[1]},${entry[2]},${filePath}`);
  }

  const merged = await runtime.runGitSpawnAsync(repoRoot, ["apply", "--3way", ...applyArgs], 180_000);
  if (!merged.ok) return { ok: false, error: runtime.toGitErrorMessage(merged, fallback) };
  for (const filePath of filePaths) {
    const entry = entries.get(filePath);
    const restored = await runtime.runGitSpawnAsync(repoRoot, entry
      ? ["update-index", "--add", "--cacheinfo", entry]
      : ["update-index", "--force-remove", "--", filePath], 30_000);
    if (!restored.ok) return {
      ok: false,
      error: `${filePath} 已合并，但原暂存状态未能恢复：${runtime.toGitErrorMessage(restored, fallback)}`,
    };
  }
  return { ok: true };
}

/**
 * 先批量应用；补丁不兼容时拆分，隔离需要三方合并的文件。
 */
async function applyShelvedPatchAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  patchPath: string,
  withIndex: boolean,
  fallback: string,
  includedPaths: string[],
): Promise<ShelfPathRestoreResult> {
  const appliedPaths: string[] = [];
  if (includedPaths.length === 0) return { appliedPaths };
  const included = new Set(includedPaths);
  const batches = splitGitPathArgs(includedPaths, patchIncludeArg);
  let parsed = await listApplicableShelfPatchPathsAsync(runtime, repoRoot, patchPath, batches.length > 1 ? [] : includedPaths);
  if (!parsed.ok) return { appliedPaths, error: parsed.error };
  const wholePatch = batches.length > 1 && parsed.paths.size === included.size && [...parsed.paths].every((file) => included.has(file));
  if (batches.length > 1 && !wholePatch) {
    parsed = await listApplicableShelfPatchPathsAsync(runtime, repoRoot, patchPath, includedPaths);
    if (!parsed.ok) return { appliedPaths, error: parsed.error };
  }
  const mismatch = `${fallback}：补丁与文件清单不一致，已保留搁置记录`;
  if ([...parsed.paths].some((item) => !included.has(item))) return { appliedPaths, error: mismatch };
  let error = parsed.paths.size !== included.size ? mismatch : undefined;
  let oldPaths: Awaited<ReturnType<typeof readShelfPatchOldPathsAsync>> | undefined;

  /** 应用当前批次，只有 Git 拒绝补丁时才缩小范围重试。 */
  async function applyBatchAsync(paths: string[], applyAll = false): Promise<void> {
    if (paths.length === 0) return;
    const applyArgs = ["--whitespace=nowarn", ...(applyAll ? [] : paths.map(patchIncludeArg)), patchPath];
    const direct = await runtime.runGitSpawnAsync(repoRoot, ["apply", ...(withIndex ? ["--index"] : []), ...applyArgs], 180_000);
    if (direct.ok) {
      appliedPaths.push(...paths);
      return;
    }
    if (direct.exitCode !== 1) {
      error ??= runtime.toGitErrorMessage(direct, fallback);
      return;
    }
    if (applyAll) {
      for (const batch of batches) await applyBatchAsync(batch);
      return;
    }
    if (paths.length > 1) {
      const middle = Math.floor(paths.length / 2);
      await applyBatchAsync(paths.slice(0, middle));
      await applyBatchAsync(paths.slice(middle));
      return;
    }
    const filePath = paths[0]!;
    if (withIndex) {
      const alreadyPresent = await isAlreadyPresentPatchAsync(runtime, repoRoot, patchPath, filePath);
      const args = alreadyPresent ? ["--cached"] : ["--3way", "--index"];
      const merged = await runtime.runGitSpawnAsync(repoRoot, ["apply", ...args, ...applyArgs], 180_000);
      if (!merged.ok) {
        error ??= runtime.toGitErrorMessage(merged, fallback);
        return;
      }
    } else {
      oldPaths ??= await readShelfPatchOldPathsAsync(runtime, repoRoot, patchPath);
      if (!oldPaths.ok) {
        error ??= oldPaths.error;
        return;
      }
      const affectedPaths = new Set([filePath, ...(oldPaths.paths.get(filePath) || [])]);
      const merged = await applyWorktreePatchThreeWayAsync(runtime, repoRoot, [...affectedPaths], applyArgs, fallback);
      if (!merged.ok) {
        error ??= merged.error;
        return;
      }
    }
    appliedPaths.push(filePath);
  }

  if (wholePatch) await applyBatchAsync(includedPaths, true);
  else {
    const available = parsed.paths;
    for (const batch of batches) await applyBatchAsync(batch.filter((item) => available.has(item)));
  }
  return { appliedPaths, error };
}

/**
 * 恢复单个 root 的未跟踪文件；若目标路径已存在且内容一致则视为已恢复，否则拒绝覆盖，避免静默覆盖用户当前文件。
 */
async function restoreShelvedUntrackedFilesAsync(
  repoRoot: string,
  rootDir: string,
  rootEntry: GitShelvedRootEntry,
  selectedPathSet: Set<string>,
): Promise<ShelfPathRestoreResult> {
  const appliedPaths: string[] = [];
  let error: string | undefined;
  for (const file of rootEntry.untrackedFiles) {
    const relativePath = String(file.relativePath || "").trim().replace(/\\/g, "/");
    if (!selectedPathSet.has(relativePath)) continue;
    const sourcePath = path.join(rootDir, file.storagePath);
    const targetPath = path.join(repoRoot, relativePath);
    try {
      await checkUntrackedTargetParentsAsync(repoRoot, targetPath);
      if (await pathExistsAsync(targetPath)) {
        if (!(await hasSameStoredPathContentAsync(sourcePath, targetPath)))
          throw new Error("目标路径已存在同名文件，且内容不同");
      } else {
        await restoreStoredUntrackedPathAsync(sourcePath, targetPath);
      }
      appliedPaths.push(relativePath);
    } catch (cause) {
      error ??= `恢复 ${relativePath} 失败：${String((cause as Error)?.message || cause)}`;
    }
  }
  return { appliedPaths, error };
}

/**
 * 把 changelist 快照回写到各自仓库，用于 unshelve 后恢复文件归属与默认列表。
 */
function restoreChangeListSnapshots(
  snapshots: GitShelvedChangeListMetadata["changeListSnapshots"],
  userDataPath: string,
  restored: Map<string, Set<string>>,
): void {
  for (const snapshot of snapshots || []) {
    const paths = restored.get(toFsPathKey(snapshot.repoRoot));
    if (!paths?.size) continue;
    const fileToList = Object.fromEntries(Object.entries(snapshot.fileToList || {}).filter(([filePath]) => paths.has(filePath)));
    new ChangeListManagerEx({ userDataPath, repoRoot: snapshot.repoRoot }).restoreSnapshot({ ...snapshot, fileToList });
  }
}

/**
 * 执行系统级 unshelve，统一承接补丁应用、未跟踪文件恢复与 changelist 快照回写。
 */
export async function doSystemUnshelveAsync(
  runtime: GitShelfManagerRuntime,
  userDataPath: string,
  shelfDir: string,
  metadata: GitShelvedChangeListMetadata,
  options?: GitShelveRestoreOptions,
): Promise<GitSystemUnshelveResult> {
  const repoProgress = { ...(metadata.restoreProgress?.repoProgress || {}) };
  const restored = new Map<string, Set<string>>();
  const failedRepoRoots = new Set<string>();
  const conflictRepoRoots = new Set<string>();
  let error: string | undefined;
  const selectedPathSet = normalizeRestoreSelectedPaths(options?.selectedPaths);

  for (const rootEntry of metadata.roots) {
    const { repoRoot } = rootEntry;
    const rootDir = path.join(shelfDir, "roots", buildRootDirectoryName(repoRoot));
    const currentRootProgress = { ...(repoProgress[repoRoot] || {}) };
    if (rootEntry.hasIndexPatch !== (rootEntry.indexPaths.length > 0)
        || rootEntry.hasWorktreePatch !== (rootEntry.worktreePaths.length > 0)) {
      error ??= "搁置补丁与文件清单不一致，已保留搁置记录";
      failedRepoRoots.add(repoRoot);
      continue;
    }
    const targetedIndexPaths = selectPendingShelfPaths(rootEntry.indexPaths, selectedPathSet, currentRootProgress.indexPaths);
    const targetedWorktreePaths = selectPendingShelfPaths(rootEntry.worktreePaths, selectedPathSet, currentRootProgress.worktreePaths);
    const targetedUntrackedPaths = selectPendingShelfPaths(
      rootEntry.untrackedFiles.map((item) => item.relativePath), selectedPathSet, currentRootProgress.untrackedPaths,
    );

    const trackedPaths = new Set([...targetedIndexPaths, ...targetedWorktreePaths]);
    const unmerged = trackedPaths.size > 0 ? await listUnmergedPathsAsync(runtime, repoRoot) : new Set<string>();
    let rootError: string | undefined;
    if (!unmerged) {
      rootError = "无法读取当前冲突状态，已保留未恢复的补丁";
    } else {
      const existingConflict = [...unmerged].find((item) => trackedPaths.has(item));
      if (existingConflict) {
        rootError = `请先处理 ${existingConflict} 的冲突`;
        conflictRepoRoots.add(repoRoot);
      }
    }
    const index = await applyShelvedPatchAsync(runtime, repoRoot, path.join(rootDir, "index.patch"), true,
      "恢复已暂存改动失败", unmerged ? targetedIndexPaths.filter((item) => !unmerged.has(item)) : []);
    const appliedIndex = new Set(index.appliedPaths);
    // 工作区补丁依赖同路径的暂存补丁，只跳过前一层还没应用的路径。
    const pendingIndex = new Set(targetedIndexPaths.filter((item) => !appliedIndex.has(item)));
    const worktree = await applyShelvedPatchAsync(runtime, repoRoot, path.join(rootDir, "worktree.patch"), false,
      "恢复工作区改动失败", unmerged ? targetedWorktreePaths.filter((item) => !unmerged.has(item) && !pendingIndex.has(item)) : []);
    if (index.error || worktree.error) {
      const conflicts = await listUnmergedPathsAsync(runtime, repoRoot);
      if (conflicts && [...conflicts].some((item) => trackedPaths.has(item))) conflictRepoRoots.add(repoRoot);
    }
    const untracked = await restoreShelvedUntrackedFilesAsync(repoRoot, rootDir, rootEntry, new Set(targetedUntrackedPaths));
    rootError ??= index.error ?? worktree.error ?? untracked.error;
    if (rootError) {
      error ??= rootError;
      failedRepoRoots.add(repoRoot);
    }
    const paths = new Set([...index.appliedPaths, ...worktree.appliedPaths, ...untracked.appliedPaths]);
    if (paths.size === 0) continue;
    restored.set(toFsPathKey(repoRoot), paths);
    repoProgress[repoRoot] = {
      indexPaths: [...(currentRootProgress.indexPaths || []), ...index.appliedPaths],
      worktreePaths: [...(currentRootProgress.worktreePaths || []), ...worktree.appliedPaths],
      untrackedPaths: [...(currentRootProgress.untrackedPaths || []), ...untracked.appliedPaths],
    };
  }

  restoreChangeListSnapshots(metadata.changeListSnapshots, userDataPath, restored);
  const targetChangeListId = String(options?.targetChangeListId || "").trim();
  const targetPaths = restored.get(toFsPathKey(runtime.repoRoot));
  if (targetChangeListId && targetPaths?.size)
    new ChangeListManagerEx({ userDataPath, repoRoot: runtime.repoRoot }).moveFilesToChangeList([...targetPaths], targetChangeListId);
  const restoreProgress = { repoProgress };
  return error ? {
    ok: false,
    error: restored.size > 0 ? `已恢复可应用的改动，剩余改动仍保留在搁置中。\n${error}` : error,
    conflictRepoRoots: conflictRepoRoots.size > 0 ? [...conflictRepoRoots] : undefined,
    failedRepoRoots: [...failedRepoRoots],
    restoreProgress,
  } : { ok: true, restoreProgress };
}
