// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { execGitAsync, spawnGitAsync } from "./exec";
import { toFsPathAbs, toFsPathKey } from "./pathKey";
import { reserveWorktreeChange } from "./worktreeAccess";
import { pickRepoMainPathFromSnapshot, readLinkedWorktreeSnapshotAsync, resolveRepoMainPathForBranchAsync, resolveRepoMainPathFromWorktreeAsync } from "./worktreeMetaResolve";
import { buildNextWorktreeMeta, getWorktreeMeta, setWorktreeMeta, type WorktreeMeta } from "../stores/worktreeMetaStore";

export type ResetWorktreeResult =
  | { ok: true; alreadyAligned?: boolean }
  | { ok: false; needsForce?: boolean; error?: string };

export type IsWorktreeAlignedToMainResult =
  | { ok: true; aligned: boolean }
  | { ok: false; error?: string };

const resetWorktreeTaskByPathKey = new Map<string, Promise<ResetWorktreeResult>>();

/**
 * 中文说明：解析 reset 目标应回写到元数据中的基分支名。
 * - 若 targetRef 明确指向本地分支，则以该分支作为新的 baseBranch；
 * - 否则回退到调用方提供的 fallbackBaseBranch，保持兼容历史调用。
 */
async function resolveResetBaseBranchAsync(args: {
  repoMainPath: string;
  gitPath?: string;
  targetRef?: string;
  fallbackBaseBranch?: string;
}): Promise<string> {
  const repoMainPath = toFsPathAbs(args.repoMainPath);
  const gitPath = args.gitPath;
  const targetRef = String(args.targetRef || "").trim();
  if (repoMainPath && targetRef) {
    const localBranch = targetRef.startsWith("refs/heads/") ? targetRef.slice("refs/heads/".length) : targetRef;
    if (localBranch) {
      const verify = await execGitAsync({
        gitPath,
        argv: ["-C", repoMainPath, "show-ref", "--verify", "--quiet", `refs/heads/${localBranch}`],
        timeoutMs: 8_000,
      });
      if (verify.ok) return localBranch;
    }
  }
  return String(args.fallbackBaseBranch || "").trim();
}

/**
 * 中文说明：对齐 worktree 到目标分支/目标基线，并恢复为干净状态（保持目录，不删除）。
 *
 * 行为约定：
 * - 以 targetRef 为“目标基线”；若未提供 targetRef，则默认使用基 worktree 的 `HEAD` 提交号（更符合“当前签出的修订版”语义）。
 * - 默认保护本地文件；确认强制重置后才清理未提交和未跟踪的文件。
 * - 若已与目标基线对齐且工作区干净，则直接返回 ok=true + alreadyAligned=true（避免重复执行重置）。
 * - 若 targetRef 指向本地分支，则会同步把 meta.baseBranch / repoMainPath 更新到新的目标分支语义。
 * - 成功后会把 meta.baseRefAtCreate 更新为 targetRef 的最新提交号，确保后续“按分叉点回收”边界正确。
 */
export async function resetWorktreeAsync(req: {
  worktreePath: string;
  gitPath?: string;
  targetRef?: string;
  force?: boolean;
}): Promise<ResetWorktreeResult> {
  const wt = toFsPathAbs(req.worktreePath);
  const key = toFsPathKey(wt);
  if (!key) return { ok: false, needsForce: false, error: "missing worktreePath" };

  const existing = resetWorktreeTaskByPathKey.get(key);
  if (existing) return await existing;
  using reservation = reserveWorktreeChange(wt);
  if (!reservation) return { ok: false, needsForce: false, error: "WORKTREE_DIRECTORY_IN_USE" };

  const task = (async (): Promise<ResetWorktreeResult> => {
    const gitPath = req.gitPath;
    const linked = await readLinkedWorktreeSnapshotAsync({ dir: wt, gitPath, timeoutMs: 12_000 });
    if (!linked.ok) return { ok: false, needsForce: false, error: linked.error };

    // 1) 读取创建记录；缺失时通过 git worktree 信息推断 repoMainPath/baseBranch/wtBranch
    const existingMeta = getWorktreeMeta(wt);
    const metaWtBranch = String(existingMeta?.wtBranch || "").trim();
    const metaBaseBranch = String(existingMeta?.baseBranch || "").trim();
    let { repoMainPath } = pickRepoMainPathFromSnapshot({
      snapshot: linked.snapshot, branch: metaBaseBranch, fallbackPath: existingMeta?.repoMainPath,
    });

    // worktree 分支：优先以 worktree 当前分支为准；仅在 detached 时回退到元数据（并做 refs/heads 校验，避免元数据异常导致 reset 失败）。
    let wtBranch = "";
    const cur = await execGitAsync({ gitPath, argv: ["-C", wt, "symbolic-ref", "-q", "HEAD"], timeoutMs: 8000 });
    wtBranch = cur.ok ? String(cur.stdout || "").trim().replace(/^refs\/heads\//, "") : "";
    if (!wtBranch && metaWtBranch) {
      const verify = await execGitAsync({ gitPath, argv: ["-C", wt, "rev-parse", "--verify", `refs/heads/${metaWtBranch}`], timeoutMs: 8000 });
      if (verify.ok) wtBranch = metaWtBranch;
    }
    if (!wtBranch) return { ok: false, needsForce: false, error: "无法确定 worktree 当前分支（可能处于 detached HEAD）" };

    // 目标基线：默认对齐到基 worktree 当前 HEAD（而不是创建时记录的 baseBranch，避免分支改名/删除导致 reset 失败）
    const reqTargetRef = String(req.targetRef || "").trim();
    let baseBranchFromMain = "";
    try {
      const br = await execGitAsync({ gitPath, argv: ["-C", repoMainPath, "symbolic-ref", "-q", "HEAD"], timeoutMs: 8000 });
      baseBranchFromMain = br.ok ? String(br.stdout || "").trim().replace(/^refs\/heads\//, "") : "";
    } catch {}

    let targetRef = reqTargetRef;
    if (!targetRef) {
      const head = await execGitAsync({ gitPath, argv: ["-C", repoMainPath, "rev-parse", "HEAD"], timeoutMs: 12_000 });
      targetRef = head.ok ? String(head.stdout || "").trim() : "";
    }
    if (!targetRef) {
      // 兜底：若无法读取基 worktree HEAD，则退回到基分支名（尽量保持可用）
      targetRef = String(baseBranchFromMain || metaBaseBranch).trim();
    }
    if (!targetRef) return { ok: false, needsForce: false, error: "无法确定目标基线（请手动指定 targetRef）" };
    const nextBaseBranch = await resolveResetBaseBranchAsync({
      repoMainPath,
      gitPath,
      targetRef: reqTargetRef,
      fallbackBaseBranch: String(baseBranchFromMain || metaBaseBranch).trim(),
    });
    if (targetRef === nextBaseBranch) targetRef = `refs/heads/${nextBaseBranch}`;
    const targetShaRes = await execGitAsync({ gitPath, argv: ["-C", wt, "rev-parse", "--verify", "--end-of-options", `${targetRef}^{commit}`], timeoutMs: 12_000 });
    const targetSha = targetShaRes.ok ? String(targetShaRes.stdout || "").trim() : "";
    if (!targetSha) return { ok: false, needsForce: false, error: "无法解析目标提交" };
    if (nextBaseBranch) {
      const resolvedRepoMain = await resolveRepoMainPathForBranchAsync({
        dir: wt,
        branch: nextBaseBranch,
        fallbackPath: repoMainPath,
        gitPath,
        timeoutMs: 12_000,
      });
      if (resolvedRepoMain.ok) repoMainPath = resolvedRepoMain.repoMainPath;
    }

    // 2) 写入/更新映射，保证后续 delete/recycle/fork-point 等功能无需依赖“创建时记录”
    let meta: WorktreeMeta = buildNextWorktreeMeta({ existing: existingMeta, repoMainPath, baseBranch: nextBaseBranch, wtBranch });
    try { setWorktreeMeta(wt, meta); } catch {}

    // 1) 检查 worktree 是否有未提交修改（未确认 force 则拒绝）
    const st = await execGitAsync({ gitPath, argv: ["-C", wt, "status", "--porcelain", "--untracked-files=normal"], timeoutMs: 8000 });
    if (!st.ok) return { ok: false, needsForce: false, error: String(st.stderr || st.error || st.stdout || "git status failed").trim() || "git status failed" };
    const isDirty = String(st.stdout || "").trim().length > 0;
    if (!isDirty && targetSha) {
      const wtHeadRes = await execGitAsync({ gitPath, argv: ["-C", wt, "rev-parse", "HEAD"], timeoutMs: 8000 });
      const wtHeadSha = wtHeadRes.ok ? String(wtHeadRes.stdout || "").trim() : "";
      if (wtHeadSha && wtHeadSha === targetSha) {
        meta = buildNextWorktreeMeta({ existing: meta, repoMainPath, baseBranch: meta.baseBranch, wtBranch, baseRefAtCreate: targetSha || meta.baseRefAtCreate });
        try { setWorktreeMeta(wt, meta); } catch {}
        return { ok: true, alreadyAligned: true };
      }
    }
    if (isDirty && req.force !== true) return { ok: false, needsForce: true, error: "检测到未提交修改" };

    // 只有确认强制重置后，才允许清理普通未跟踪文件并放弃跟踪文件的改动。
    const resetTimeoutMs = 15 * 60_000;
    if (req.force === true) {
      const cleanRes = await spawnGitAsync({ gitPath, argv: ["-C", wt, "clean", "-fd"], timeoutMs: resetTimeoutMs });
      if (!cleanRes.ok) return { ok: false, needsForce: false, error: String(cleanRes.stderr || cleanRes.stdout || cleanRes.error || "git clean -fd failed").trim() || "git clean -fd failed" };
      const restoreRes = await spawnGitAsync({ gitPath, argv: ["-C", wt, "restore", "--source=HEAD", "--staged", "--worktree", "--", ":/"], timeoutMs: resetTimeoutMs });
      if (!restoreRes.ok) return { ok: false, needsForce: false, error: String(restoreRes.stderr || restoreRes.stdout || restoreRes.error || "git restore failed").trim() };
    }
    const resetRes = await spawnGitAsync({ gitPath, argv: ["-C", wt, "checkout", "--no-overwrite-ignore", "-B", wtBranch, targetSha], timeoutMs: resetTimeoutMs });
    if (!resetRes.ok) return { ok: false, needsForce: false, error: String(resetRes.stderr || resetRes.stdout || resetRes.error || "git checkout failed").trim() };

    // 3) 更新创建基线（用于后续回收默认边界）
    const sha = targetSha || "";
    meta = buildNextWorktreeMeta({ existing: meta, repoMainPath, baseBranch: meta.baseBranch, wtBranch, baseRefAtCreate: sha || meta.baseRefAtCreate });
    try { setWorktreeMeta(wt, meta); } catch {}
    return { ok: true };
  })();

  resetWorktreeTaskByPathKey.set(key, task);
  try {
    return await task;
  } finally {
    resetWorktreeTaskByPathKey.delete(key);
  }
}

/**
 * 中文说明：检测指定 worktree 是否已与基 worktree 当前基线对齐。
 * - 默认基线为基 worktree `HEAD`（可选 targetRef 覆盖）；
 * - 仅做只读判断，不修改工作区状态。
 */
export async function isWorktreeAlignedToMainAsync(req: {
  worktreePath: string;
  gitPath?: string;
  targetRef?: string;
}): Promise<IsWorktreeAlignedToMainResult> {
  const wt = toFsPathAbs(req.worktreePath);
  const key = toFsPathKey(wt);
  if (!key) return { ok: false, error: "missing worktreePath" };
  const gitPath = req.gitPath;

  const existingMeta = getWorktreeMeta(wt);
  let repoMainPath = toFsPathAbs(String(existingMeta?.repoMainPath || ""));
  const metaBaseBranch = String(existingMeta?.baseBranch || "").trim();
  const preferredRepoMain = await resolveRepoMainPathForBranchAsync({ dir: wt, branch: metaBaseBranch, fallbackPath: repoMainPath, gitPath, timeoutMs: 12_000 });
  if (preferredRepoMain.ok) repoMainPath = preferredRepoMain.repoMainPath;
  if (!repoMainPath) {
    const inferred = await resolveRepoMainPathFromWorktreeAsync({ worktreePath: wt, gitPath, timeoutMs: 12_000 });
    if (!inferred.ok) return { ok: false, error: inferred.error || "missing repoMainPath" };
    repoMainPath = inferred.repoMainPath;
  }

  const reqTargetRef = String(req.targetRef || "").trim();
  let targetRef = reqTargetRef;
  if (!targetRef) {
    const head = await execGitAsync({ gitPath, argv: ["-C", repoMainPath, "rev-parse", "HEAD"], timeoutMs: 12_000 });
    targetRef = head.ok ? String(head.stdout || "").trim() : "";
  }
  if (!targetRef) return { ok: false, error: "无法确定目标基线（请手动指定 targetRef）" };

  const targetShaRes = await execGitAsync({ gitPath, argv: ["-C", wt, "rev-parse", targetRef], timeoutMs: 12_000 });
  if (!targetShaRes.ok) {
    return { ok: false, error: String(targetShaRes.stderr || targetShaRes.error || targetShaRes.stdout || "resolve targetRef failed").trim() || "resolve targetRef failed" };
  }
  const targetSha = String(targetShaRes.stdout || "").trim();
  if (!targetSha) return { ok: false, error: "目标基线提交为空" };

  const wtHeadRes = await execGitAsync({ gitPath, argv: ["-C", wt, "rev-parse", "HEAD"], timeoutMs: 8_000 });
  if (!wtHeadRes.ok) {
    return { ok: false, error: String(wtHeadRes.stderr || wtHeadRes.error || wtHeadRes.stdout || "resolve worktree head failed").trim() || "resolve worktree head failed" };
  }
  const wtHeadSha = String(wtHeadRes.stdout || "").trim();
  if (!wtHeadSha) return { ok: false, error: "worktree 当前提交为空" };

  return { ok: true, aligned: wtHeadSha === targetSha };
}
