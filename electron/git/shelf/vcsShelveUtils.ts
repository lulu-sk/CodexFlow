// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { createHash } from "node:crypto";
import { constants as fsConstants, promises as fsp } from "node:fs";
import path from "node:path";
import { ChangeListManagerEx } from "../changelists";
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
      restoreProgress: NonNullable<GitShelvedChangeListMetadata["restoreProgress"]>;
    };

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
 * 读取指定仓库当前的未合并文件列表，供 `doSystemUnshelve` 识别冲突恢复场景。
 */
async function listUnmergedPathsAsync(
  runtime: Pick<GitShelfManagerRuntime, "runGitExecAsync">,
  repoRoot: string,
): Promise<string[]> {
  const res = await runtime.runGitExecAsync(repoRoot, ["diff", "--name-only", "--diff-filter=U"], 10_000);
  if (!res.ok) return [];
  return String(res.stdout || "")
    .split(/\r?\n/)
    .map((item) => String(item || "").trim().replace(/\\/g, "/"))
    .filter(Boolean);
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
 * 找出内容已和补丁一致的未跟踪文件，供恢复暂存区时保留现有文件。
 */
async function findAlreadyPresentPatchPathsAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  patchPath: string,
  includedPaths: string[],
): Promise<Set<string>> {
  const untracked = await runtime.runGitExecAsync(
    repoRoot,
    ["--literal-pathspecs", "ls-files", "--others", "-z", "--", ...includedPaths],
    30_000,
  );
  const untrackedPaths = new Set(untracked.ok ? untracked.stdout.split("\0") : []);
  const alreadyPresent = new Set<string>();
  for (const filePath of includedPaths) {
    if (!untrackedPaths.has(filePath)) continue;
    const args = ["--whitespace=nowarn", patchIncludeArg(filePath), patchPath];
    const reverseCheck = await runtime.runGitSpawnAsync(repoRoot, ["apply", "--reverse", "--check", ...args], 180_000);
    if (!reverseCheck.ok) continue;
    const indexCheck = await runtime.runGitSpawnAsync(repoRoot, ["apply", "--cached", "--check", ...args], 180_000);
    if (indexCheck.ok) alreadyPresent.add(filePath);
  }
  return alreadyPresent;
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
): Promise<{ ok: true; paths: Set<string> } | { ok: false; error: string }> {
  const res = await runtime.runGitExecAsync(
    repoRoot, ["apply", "--numstat", "-z", ...includedPaths.map(patchIncludeArg), patchPath], 30_000,
  );
  if (!res.ok) return { ok: false, error: runtime.toGitErrorMessage(res, "读取搁置补丁路径失败") };
  const paths = res.stdout.split("\0").filter(Boolean).map((line) => line.replace(/^[^\t]+\t[^\t]+\t/, ""));
  return { ok: true, paths: new Set(paths) };
}

/**
 * 分别恢复暂存区与工作区补丁，保持原有的暂存状态。
 */
async function applyShelvedPatchAsync(
  runtime: GitShelfManagerRuntime,
  repoRoot: string,
  patchPath: string,
  withIndex: boolean,
  fallback: string,
  includedPaths?: string[],
): Promise<{ ok: true } | { ok: false; error: string }> {
  const normalizedIncludedPaths = Array.from(new Set(
    (Array.isArray(includedPaths) ? includedPaths : [])
      .map((item) => String(item || "").trim().replace(/\\/g, "/"))
      .filter(Boolean),
  ));
  if (normalizedIncludedPaths.length <= 0) return { ok: true };
  const parsed = await listApplicableShelfPatchPathsAsync(runtime, repoRoot, patchPath, normalizedIncludedPaths);
  if (!parsed.ok) return parsed;
  if (parsed.paths.size !== normalizedIncludedPaths.length || normalizedIncludedPaths.some((item) => !parsed.paths.has(item)))
    return { ok: false, error: `${fallback}：补丁与文件清单不一致，已保留搁置记录` };
  const applyArgs = ["--whitespace=nowarn", ...normalizedIncludedPaths.map(patchIncludeArg), patchPath];
  if (withIndex) {
    const alreadyPresent = await findAlreadyPresentPatchPathsAsync(runtime, repoRoot, patchPath, normalizedIncludedPaths);
    const remaining = normalizedIncludedPaths.filter((item) => !alreadyPresent.has(item));
    if (remaining.length > 0) {
      const res = await runtime.runGitSpawnAsync(
        repoRoot,
        ["apply", "--3way", "--index", "--whitespace=nowarn", ...remaining.map(patchIncludeArg), patchPath],
        180_000,
      );
      if (!res.ok) return { ok: false, error: runtime.toGitErrorMessage(res, fallback) };
    }
    if (alreadyPresent.size > 0) {
      const res = await runtime.runGitSpawnAsync(
        repoRoot,
        ["apply", "--cached", "--whitespace=nowarn", ...Array.from(alreadyPresent, patchIncludeArg), patchPath],
        180_000,
      );
      if (!res.ok) return { ok: false, error: runtime.toGitErrorMessage(res, fallback) };
    }
  } else {
    const direct = await runtime.runGitSpawnAsync(repoRoot, ["apply", ...applyArgs], 180_000);
    if (direct.ok) return { ok: true };

    // 三方应用会写入暂存区；按路径重置暂存内容，避免触发检出钩子。
    const indexTree = await runtime.runGitSpawnAsync(repoRoot, ["write-tree"], 180_000);
    if (!indexTree.ok) return { ok: false, error: runtime.toGitErrorMessage(indexTree, fallback) };
    const merged = await runtime.runGitSpawnAsync(repoRoot, ["apply", "--3way", ...applyArgs], 180_000);
    if (!merged.ok) return { ok: false, error: runtime.toGitErrorMessage(merged, fallback) };
    const restoredIndex = await runtime.runGitSpawnAsync(
      repoRoot,
      ["--literal-pathspecs", "reset", "--quiet", indexTree.stdout.trim(), "--", ...normalizedIncludedPaths],
      180_000,
    );
    if (!restoredIndex.ok) return { ok: false, error: runtime.toGitErrorMessage(restoredIndex, fallback) };
  }
  return { ok: true };
}

/**
 * 恢复单个 root 的未跟踪文件；若目标路径已存在且内容一致则视为已恢复，否则拒绝覆盖，避免静默覆盖用户当前文件。
 */
async function restoreShelvedUntrackedFilesAsync(
  repoRoot: string,
  rootDir: string,
  rootEntry: GitShelvedRootEntry,
  selectedPathSet?: Set<string>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const file of rootEntry.untrackedFiles) {
    const relativePath = String(file.relativePath || "").trim().replace(/\\/g, "/");
    if (!relativePath) continue;
    if (selectedPathSet && selectedPathSet.size > 0 && !selectedPathSet.has(relativePath))
      continue;
    const sourcePath = path.join(rootDir, file.storagePath);
    const targetPath = path.join(repoRoot, relativePath);
    try {
      await checkUntrackedTargetParentsAsync(repoRoot, targetPath);
      if (await pathExistsAsync(targetPath)) {
        if (await hasSameStoredPathContentAsync(sourcePath, targetPath)) continue;
        return { ok: false, error: `恢复 ${relativePath} 失败：目标路径已存在同名文件，且内容不同` };
      }
      await restoreStoredUntrackedPathAsync(sourcePath, targetPath);
    } catch (error) {
      return { ok: false, error: `恢复 ${relativePath} 失败：${String((error as Error)?.message || error)}` };
    }
  }
  return { ok: true };
}

/**
 * 把 changelist 快照回写到各自仓库，用于 unshelve 后恢复文件归属与默认列表。
 */
function restoreChangeListSnapshots(
  snapshots: GitShelvedChangeListMetadata["changeListSnapshots"],
  userDataPath: string,
): void {
  for (const snapshot of snapshots || [])
    new ChangeListManagerEx({ userDataPath, repoRoot: snapshot.repoRoot }).restoreSnapshot(snapshot);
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
  let targetPaths: string[] = [];
  const selectedPathSet = normalizeRestoreSelectedPaths(options?.selectedPaths);

  for (const rootEntry of metadata.roots) {
    const rootDir = path.join(shelfDir, "roots", buildRootDirectoryName(rootEntry.repoRoot));
    const currentRootProgress = { ...(repoProgress[rootEntry.repoRoot] || {}) };
    if (rootEntry.hasIndexPatch !== (rootEntry.indexPaths.length > 0)
        || rootEntry.hasWorktreePatch !== (rootEntry.worktreePaths.length > 0)) {
      return {
        ok: false,
        error: "搁置补丁与文件清单不一致，已保留搁置记录",
        restoreProgress: { repoProgress },
      };
    }
    const targetedIndexPaths = selectPendingShelfPaths(rootEntry.indexPaths, selectedPathSet, currentRootProgress.indexPaths);
    const targetedWorktreePaths = selectPendingShelfPaths(rootEntry.worktreePaths, selectedPathSet, currentRootProgress.worktreePaths);
    const targetedUntrackedPaths = selectPendingShelfPaths(
      rootEntry.untrackedFiles.map((item) => item.relativePath), selectedPathSet, currentRootProgress.untrackedPaths,
    );

    if (targetedIndexPaths.length > 0) {
      const applyRes = await applyShelvedPatchAsync(
        runtime,
        rootEntry.repoRoot,
        path.join(rootDir, "index.patch"),
        true,
        "恢复已暂存改动失败",
        targetedIndexPaths,
      );
      if (!applyRes.ok) {
        const conflictRepoRoots = (await listUnmergedPathsAsync(runtime, rootEntry.repoRoot)).length > 0
          ? [rootEntry.repoRoot]
          : undefined;
        return {
          ok: false,
          error: applyRes.error,
          conflictRepoRoots,
          restoreProgress: {
            ...(metadata.restoreProgress || {}),
            repoProgress,
          },
        };
      }
      currentRootProgress.indexPaths = [...(currentRootProgress.indexPaths || []), ...targetedIndexPaths];
      repoProgress[rootEntry.repoRoot] = currentRootProgress;
    }

    if (targetedWorktreePaths.length > 0) {
      const applyRes = await applyShelvedPatchAsync(
        runtime,
        rootEntry.repoRoot,
        path.join(rootDir, "worktree.patch"),
        false,
        "恢复工作区改动失败",
        targetedWorktreePaths,
      );
      if (!applyRes.ok) {
        const conflictRepoRoots = (await listUnmergedPathsAsync(runtime, rootEntry.repoRoot)).length > 0
          ? [rootEntry.repoRoot]
          : undefined;
        return {
          ok: false,
          error: applyRes.error,
          conflictRepoRoots,
          restoreProgress: {
            ...(metadata.restoreProgress || {}),
            repoProgress,
          },
        };
      }
      currentRootProgress.worktreePaths = [...(currentRootProgress.worktreePaths || []), ...targetedWorktreePaths];
      repoProgress[rootEntry.repoRoot] = currentRootProgress;
    }

    if (targetedUntrackedPaths.length > 0) {
      const untrackedRes = await restoreShelvedUntrackedFilesAsync(rootEntry.repoRoot, rootDir, rootEntry, new Set(targetedUntrackedPaths));
      if (!untrackedRes.ok) {
        return {
          ok: false,
          error: untrackedRes.error,
          restoreProgress: {
            ...(metadata.restoreProgress || {}),
            repoProgress,
          },
        };
      }
      currentRootProgress.untrackedPaths = [...(currentRootProgress.untrackedPaths || []), ...targetedUntrackedPaths];
      repoProgress[rootEntry.repoRoot] = currentRootProgress;
    }

    if (rootEntry.repoRoot === runtime.repoRoot) {
      targetPaths = Array.from(new Set([
        ...(currentRootProgress.indexPaths || []),
        ...(currentRootProgress.worktreePaths || []),
        ...(currentRootProgress.untrackedPaths || []),
      ])).filter((item) => selectedPathSet.size === 0 || selectedPathSet.has(item));
    }
  }

  restoreChangeListSnapshots(metadata.changeListSnapshots, userDataPath);
  const targetChangeListId = String(options?.targetChangeListId || "").trim();
  if (targetChangeListId) {
    if (targetPaths.length > 0) {
      new ChangeListManagerEx({ userDataPath, repoRoot: runtime.repoRoot }).moveFilesToChangeList(targetPaths, targetChangeListId);
    }
  }
  return {
    ok: true,
    restoreProgress: {
      repoProgress,
      changeListsRestored: true,
    },
  };
}
