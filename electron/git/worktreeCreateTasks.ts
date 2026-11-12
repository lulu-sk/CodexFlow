// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { toFsPathAbs, toFsPathKey } from "./pathKey";
import { execGitAsync, spawnGitAsync } from "./exec";
import { createWorktreesAsync, type CreatedWorktree } from "./worktreeOps";
import { readWorktreeListSnapshotAsync } from "./worktreeMetaResolve";
import type { WorktreePostSetupConfig } from "./worktreePostSetup";
import { estimateWorktreeTimeoutAsync, type WorktreeTimeoutEstimate } from "./worktreeTimeout";
import { deleteWorktreeMeta } from "../stores/worktreeMetaStore";
import { isBuiltInAgentProviderId, type BuiltInAgentProviderId } from "../providers/ids";

export type WorktreeCreateTaskStatus = "running" | "canceling" | "canceled" | "success" | "error";

export type WorktreeCreateTaskItemStatus = "creating" | "success" | "error" | "canceled";

export type WorktreeCreateTaskItemSnapshot = {
  /** 条目唯一 key（优先使用 worktreePath 归一化 key）。 */
  key: string;
  providerId: BuiltInAgentProviderId;
  worktreePath: string;
  wtBranch: string;
  index: number;
  status: WorktreeCreateTaskItemStatus;
  /** 当前正在执行的阶段说明，用于让进度 UI 明确显示慢在哪一步。 */
  detail?: string;
  updatedAt: number;
  error?: string;
  warnings?: string[];
};

export type WorktreeCreateTaskSnapshot = {
  taskId: string;
  repoDir: string;
  baseBranch: string;
  instances: Array<{ providerId: BuiltInAgentProviderId; count: number }>;
  copyRules: boolean;
  status: WorktreeCreateTaskStatus;
  createdAt: number;
  updatedAt: number;
  /** 当前已累计日志字符数（用于增量拉取）。 */
  logSize: number;
  totalCount: number;
  completedCount: number;
  successCount: number;
  failedCount: number;
  allCompleted: boolean;
  worktreeStates: WorktreeCreateTaskItemSnapshot[];
  timeoutEstimate?: WorktreeTimeoutEstimate;
  error?: string;
  items?: CreatedWorktree[];
};

type WorktreeCreateTaskState = WorktreeCreateTaskSnapshot & {
  log: string;
  cancelRequested: boolean;
  abortController: AbortController;
  /** 中文说明：已成功创建的 worktree 列表（用于取消时回滚清理）。 */
  createdSoFar: CreatedWorktree[];
  /** 中文说明：创建任务使用的 gitPath（用于取消时清理）。 */
  gitPath?: string;
  /** 创建后应用的项目级保留项与命令。 */
  postSetup?: WorktreePostSetupConfig;
};

/**
 * 中文说明：管理 worktree 创建后台任务（可查询进度与输出日志）。
 *
 * 设计目标：
 * - 创建过程中可关闭 UI；任务继续在主进程后台执行
 * - 重新打开 UI 时可通过 taskId 增量获取日志与状态
 * - 大仓库兼容：git worktree add 使用更长超时 + spawn 流式输出
 */
export class WorktreeCreateTaskManager {
  private readonly tasks = new Map<string, WorktreeCreateTaskState>();
  private readonly runningByRepoKey = new Map<string, string>();
  private readonly maxLogChars: number;
  private readonly cleanupTtlMs: number;

  constructor(args?: { maxLogChars?: number; cleanupTtlMs?: number }) {
    this.maxLogChars = Math.max(32_000, Math.min(50 * 1024 * 1024, Math.floor(Number(args?.maxLogChars ?? 8 * 1024 * 1024))));
    this.cleanupTtlMs = Math.max(10_000, Math.min(6 * 60 * 60_000, Math.floor(Number(args?.cleanupTtlMs ?? 30 * 60_000))));
  }

  /**
   * 启动（或复用）指定仓库的创建任务。
   */
  public startOrReuse(args: {
    repoDir: string;
    baseBranch: string;
    instances: Array<{ providerId: BuiltInAgentProviderId; count: number }>;
    gitPath?: string;
    copyRules?: boolean;
    postSetup?: WorktreePostSetupConfig;
  }): { ok: boolean; taskId?: string; reused?: boolean; error?: string } {
    const repoDir = String(args?.repoDir || "").trim();
    const baseBranch = String(args?.baseBranch || "").trim();
    const instancesRaw = Array.isArray(args?.instances) ? args.instances : [];
    const instances = instancesRaw
      .map((x) => ({ providerId: String(x.providerId || "").trim().toLowerCase(), count: Math.max(0, Math.floor(Number(x.count) || 0)) }))
      .filter((x): x is { providerId: BuiltInAgentProviderId; count: number } => isBuiltInAgentProviderId(x.providerId) && x.count > 0);
    if (!repoDir) return { ok: false, error: "missing repoDir" };
    if (!baseBranch) return { ok: false, error: "missing baseBranch" };
    if (instances.length === 0) return { ok: false, error: "missing instances" };

    const repoKey = toFsPathKey(repoDir);
    const existingTaskId = this.runningByRepoKey.get(repoKey);
    if (existingTaskId) {
      const existing = this.tasks.get(existingTaskId);
      // 中文说明：canceling 期间仍视为“仓库任务占用中”，避免并发创建导致 git lock / worktree 状态不一致
      if (existing && (existing.status === "running" || existing.status === "canceling")) {
        return { ok: true, taskId: existingTaskId, reused: true };
      }
      // 异常兜底：清理脏映射
      try { this.runningByRepoKey.delete(repoKey); } catch {}
    }

    const taskId = this.uid();
    const now = Date.now();
    const totalCount = instances.reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.count) || 0)), 0);
    const state: WorktreeCreateTaskState = {
      taskId,
      repoDir,
      baseBranch,
      instances,
      copyRules: args?.copyRules === true,
      status: "running",
      createdAt: now,
      updatedAt: now,
      logSize: 0,
      totalCount,
      completedCount: 0,
      successCount: 0,
      failedCount: 0,
      allCompleted: totalCount <= 0,
      worktreeStates: [],
      timeoutEstimate: undefined,
      log: "",
      cancelRequested: false,
      abortController: new AbortController(),
      createdSoFar: [],
      gitPath: typeof args?.gitPath === "string" ? String(args.gitPath || "").trim() || undefined : undefined,
      postSetup: args?.postSetup,
    };
    this.tasks.set(taskId, state);
    this.runningByRepoKey.set(repoKey, taskId);

    // 后台执行：不阻塞 IPC 回包
    void this.runCreateTask(taskId, { ...args, instances }).catch(() => {});

    return { ok: true, taskId, reused: false };
  }

  /**
   * 获取任务快照，并按 from 偏移增量返回日志 append。
   */
  public get(args: { taskId: string; from?: number }): { ok: boolean; task?: WorktreeCreateTaskSnapshot; append?: string; error?: string } {
    const taskId = String(args?.taskId || "").trim();
    if (!taskId) return { ok: false, error: "missing taskId" };
    const t = this.tasks.get(taskId);
    if (!t) return { ok: false, error: "task not found" };
    const from = Math.max(0, Math.min(Number.isFinite(Number(args?.from)) ? Math.floor(Number(args?.from)) : 0, t.log.length));
    const append = from >= t.log.length ? "" : t.log.slice(from);
    return { ok: true, task: this.snapshot(t), append };
  }

  /**
   * 中文说明：请求取消指定创建任务（会尽快终止 git 子进程，并回滚清理已创建资源）。
   */
  public cancel(args: { taskId: string }): { ok: boolean; alreadyFinished?: boolean; error?: string } {
    const taskId = String(args?.taskId || "").trim();
    if (!taskId) return { ok: false, error: "missing taskId" };
    const t = this.tasks.get(taskId);
    if (!t) return { ok: false, error: "task not found" };
    if (t.status !== "running" && t.status !== "canceling") return { ok: true, alreadyFinished: true };
    if (!t.cancelRequested) {
      t.cancelRequested = true;
      t.status = "canceling";
      this.appendLog(taskId, "\n收到取消请求，正在终止并清理…\n");
      try { t.abortController.abort(); } catch {}
    }
    this.refreshTaskProgress(taskId);
    return { ok: true };
  }

  /**
   * 中文说明：为 worktree 进度条目生成稳定 key（优先使用路径 key，兜底 provider/index/branch）。
   */
  private buildWorktreeItemKey(args: { worktreePath: string; providerId: string; index: number; wtBranch: string }): string {
    const byPath = toFsPathKey(args.worktreePath);
    if (byPath) return byPath;
    const providerId = String(args.providerId || "").trim().toLowerCase() || "unknown";
    const index = Math.max(1, Math.floor(Number(args.index) || 1));
    const branch = String(args.wtBranch || "").trim();
    return `${providerId}#${index}:${branch}`;
  }

  /**
   * 中文说明：插入或更新单个 worktree 的进度状态，并同步汇总计数。
   */
  private upsertWorktreeState(taskId: string, args: {
    providerId: BuiltInAgentProviderId;
    worktreePath: string;
    wtBranch: string;
    index: number;
    status: WorktreeCreateTaskItemStatus;
    detail?: string;
    error?: string;
    warnings?: string[];
  }): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const key = this.buildWorktreeItemKey({
      worktreePath: args.worktreePath,
      providerId: args.providerId,
      index: args.index,
      wtBranch: args.wtBranch,
    });
    const updatedAt = Date.now();
    const nextItem: WorktreeCreateTaskItemSnapshot = {
      key,
      providerId: args.providerId,
      worktreePath: String(args.worktreePath || "").trim(),
      wtBranch: String(args.wtBranch || "").trim(),
      index: Math.max(1, Math.floor(Number(args.index) || 1)),
      status: args.status,
      detail: typeof args.detail === "string" ? String(args.detail || "").trim() || undefined : undefined,
      updatedAt,
      error: typeof args.error === "string" ? String(args.error || "").trim() || undefined : undefined,
      warnings: Array.isArray(args.warnings) ? args.warnings.map((item) => String(item || "").trim()).filter(Boolean) : undefined,
    };

    const index = task.worktreeStates.findIndex((item) => item.key === key);
    if (index >= 0) {
      task.worktreeStates[index] = { ...task.worktreeStates[index], ...nextItem };
    } else {
      task.worktreeStates.push(nextItem);
    }
    task.worktreeStates.sort((left, right) => {
      const byIndex = left.index - right.index;
      if (byIndex !== 0) return byIndex;
      const byProvider = String(left.providerId || "").localeCompare(String(right.providerId || ""));
      if (byProvider !== 0) return byProvider;
      return String(left.worktreePath || "").localeCompare(String(right.worktreePath || ""));
    });
    this.refreshTaskProgress(taskId);
  }

  /**
   * 中文说明：根据当前条目状态刷新任务级统计（总数/完成数/成功数/失败数/是否全部结束）。
   */
  private refreshTaskProgress(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    let successCount = 0;
    let failedCount = 0;
    for (const item of task.worktreeStates) {
      if (item.status === "success") successCount += 1;
      if (item.status === "error" || item.status === "canceled") failedCount += 1;
    }
    const completed = successCount + failedCount;
    const total = Math.max(0, Math.floor(Number(task.totalCount) || 0));
    const status = task.status;
    const terminal = status === "success" || status === "error" || status === "canceled";

    task.successCount = successCount;
    task.failedCount = failedCount;
    task.completedCount = terminal ? total : Math.min(total, completed);
    task.allCompleted = terminal ? true : total > 0 && task.completedCount >= total;
    task.updatedAt = Date.now();
    task.logSize = task.log.length;
  }

  /**
   * 中文说明：在任务终态时，将尚未结束的条目标记为统一状态，避免 UI 悬停在“创建中”。
   */
  private settleUnfinishedStates(taskId: string, status: "error" | "canceled", fallbackError?: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    const now = Date.now();
    const next = task.worktreeStates.map((item) => {
      if (item.status === "creating") {
        return {
          ...item,
          status,
          updatedAt: now,
          error: status === "error" ? (item.error || fallbackError || "创建失败") : item.error,
        };
      }
      return item;
    });
    task.worktreeStates = next;
    this.refreshTaskProgress(taskId);
  }

  /**
   * 中文说明：后台执行创建逻辑，并持续写入日志与状态。
   */
  private async runCreateTask(
    taskId: string,
    args: { repoDir: string; baseBranch: string; instances: Array<{ providerId: BuiltInAgentProviderId; count: number }>; gitPath?: string; copyRules?: boolean; postSetup?: WorktreePostSetupConfig }
  ): Promise<void> {
    const t = this.tasks.get(taskId);
    if (!t) return;

    const repoKey = toFsPathKey(t.repoDir);
    const append = (text: string) => this.appendLog(taskId, text);

    try {
      const res = await createWorktreesAsync({
        repoDir: args.repoDir,
        baseBranch: args.baseBranch,
        instances: args.instances,
        gitPath: args.gitPath,
        copyRules: args.copyRules === true,
        postSetup: args.postSetup,
        onLog: append,
        signal: t.abortController.signal,
        onTimeoutEstimated: (estimate) => {
          t.timeoutEstimate = estimate;
          t.updatedAt = Date.now();
          this.refreshTaskProgress(taskId);
        },
        onItemCreated: (item) => {
          try { t.createdSoFar.push(item); } catch {}
          t.items = [...t.createdSoFar];
          this.upsertWorktreeState(taskId, {
            providerId: item.providerId,
            worktreePath: String(item.worktreePath || "").trim(),
            wtBranch: String(item.wtBranch || "").trim(),
            index: Math.max(1, Math.floor(Number(item.index) || 1)),
            status: "success",
            warnings: Array.isArray(item.warnings) ? item.warnings : undefined,
          });
        },
        onItemFailed: (failed) => {
          this.upsertWorktreeState(taskId, {
            providerId: failed.providerId,
            worktreePath: String(failed.worktreePath || "").trim(),
            wtBranch: String(failed.wtBranch || "").trim(),
            index: Math.max(1, Math.floor(Number(failed.index) || 1)),
            status: "error",
            error: String(failed.error || "").trim() || "创建失败",
          });
        },
        onWorktreePlanned: (p) => {
          const planned = { worktreePath: String(p?.worktreePath || "").trim(), wtBranch: String(p?.wtBranch || "").trim() };
          this.upsertWorktreeState(taskId, {
            providerId: p.providerId,
            worktreePath: planned.worktreePath,
            wtBranch: planned.wtBranch,
            index: Math.max(1, Math.floor(Number(p.index) || 1)),
            status: "creating",
            detail: "等待开始创建",
          });
        },
        onItemProgress: (p) => {
          this.upsertWorktreeState(taskId, {
            providerId: p.providerId,
            worktreePath: String(p.worktreePath || "").trim(),
            wtBranch: String(p.wtBranch || "").trim(),
            index: Math.max(1, Math.floor(Number(p.index) || 1)),
            status: "creating",
            detail: String(p.detail || "").trim() || undefined,
          });
        },
      });

      if (t.cancelRequested) {
        await this.finishAsCanceledAsync(taskId);
        return;
      }

      if (res && res.ok && Array.isArray(res.items)) {
        t.status = "success";
        t.items = res.items as CreatedWorktree[];
        t.error = undefined;
        this.refreshTaskProgress(taskId);
        append(`\n完成：已创建 ${res.items.length} 个 worktree\n`);
      } else {
        t.status = "error";
        t.error = String(res?.error || "create failed");
        this.settleUnfinishedStates(taskId, "error", t.error);
        append(`\n失败：${t.error}\n`);
      }
    } catch (e: any) {
      if (t.cancelRequested) {
        await this.finishAsCanceledAsync(taskId);
        return;
      }
      t.status = "error";
      t.error = String(e?.message || e);
      this.settleUnfinishedStates(taskId, "error", t.error);
      append(`\n失败：${t.error}\n`);
    } finally {
      t.updatedAt = Date.now();
      t.logSize = t.log.length;
      this.refreshTaskProgress(taskId);
      // 清理 running 映射
      try {
        const cur = this.runningByRepoKey.get(repoKey);
        if (cur === taskId) this.runningByRepoKey.delete(repoKey);
      } catch {}
      this.scheduleCleanup(taskId);
    }
  }

  /**
   * 将任务标记为已取消，并清理本次已确认创建的工作树与分支。
   */
  private async finishAsCanceledAsync(taskId: string): Promise<void> {
    const t = this.tasks.get(taskId);
    if (!t) return;

    const append = (text: string) => this.appendLog(taskId, text);
    t.status = "canceling";
    t.items = undefined;
    t.error = undefined;
    t.updatedAt = Date.now();
    this.refreshTaskProgress(taskId);

    const cleanup = await this.cleanupCreatedResourcesAsync({
      repoDir: t.repoDir,
      gitPath: t.gitPath,
      created: t.createdSoFar,
      onLog: append,
    });

    t.status = "canceled";
    t.updatedAt = Date.now();
    t.logSize = t.log.length;
    t.createdSoFar = [];
    this.settleUnfinishedStates(taskId, "canceled");

    if (!cleanup.ok) {
      t.error = cleanup.error || "清理失败";
    }
    this.refreshTaskProgress(taskId);
  }

  /**
   * 只清理本次创建且仍登记在原仓库的工作树；创建计划不能作为删除依据。
   */
  private async cleanupCreatedResourcesAsync(args: {
    repoDir: string;
    gitPath?: string;
    created: CreatedWorktree[];
    onLog: (text: string) => void;
  }): Promise<{ ok: boolean; error?: string }> {
    const repoDirAbs = toFsPathAbs(args.repoDir);
    const gitPath = args.gitPath;
    const log = (text: string) => {
      try { args.onLog(String(text ?? "")); } catch {}
    };

    if (args.created.length === 0) {
      log("\n取消完成：本次没有确认创建成功的工作树。\n");
      return { ok: true };
    }

    const failures: string[] = [];
    log(`\n开始清理（共 ${args.created.length} 项）…\n`);
    const cleanupTimeoutEstimate = await estimateWorktreeTimeoutAsync({
      repoRoot: repoDirAbs,
      gitPath,
      worktreeCount: args.created.length,
      maxParallel: 1,
    });
    const removeTimeoutMs = cleanupTimeoutEstimate.perWorktreeAddTimeoutMs;

    for (const { worktreePath, wtBranch } of args.created) {
      const wt = toFsPathAbs(worktreePath);
      log(`\n[清理] worktree: ${wt}\n`);

      try {
        const current = await readWorktreeListSnapshotAsync({ dir: repoDirAbs, gitPath });
        if (!current.ok || !current.snapshot.worktrees.slice(1).some((entry) => (
          toFsPathKey(entry.worktree) === toFsPathKey(wt) && entry.branch === `refs/heads/${wtBranch}`
        ))) {
          failures.push(`工作树已变更，已保留：${wt}`);
          continue;
        }
        const status = await execGitAsync({ gitPath, argv: ["-C", wt, "status", "--porcelain", "--ignored=matching", "--untracked-files=normal"], timeoutMs: 12_000 });
        if (!status.ok || status.stdout.trim()) {
          failures.push(`工作树中有本地文件或无法确认状态，已保留：${wt}`);
          continue;
        }
        const rm = await spawnGitAsync({
          gitPath,
          argv: ["-C", repoDirAbs, "worktree", "remove", wt],
          timeoutMs: removeTimeoutMs,
          allowLongTimeout: true,
          onStdout: log,
          onStderr: log,
        });

        if (!rm.ok) {
          failures.push(`移除工作树失败：${wt}：${rm.stderr || rm.error || "未知错误"}`);
          continue;
        }

        deleteWorktreeMeta(wt);
        const del = await execGitAsync({ gitPath, argv: ["-C", repoDirAbs, "branch", "-d", "--", wtBranch], timeoutMs: 12_000 });
        if (!del.ok) failures.push(`删除分支失败：${wtBranch}：${del.stderr || del.error || "未知错误"}`);
      } catch (e: any) {
        failures.push(`清理工作树失败：${wt}：${String(e?.message || e)}`);
      }
    }

    if (failures.length > 0) {
      const msg = `已取消，但部分清理失败（可能存在文件占用/权限问题）。\n${failures.slice(0, 8).join("\n")}${failures.length > 8 ? `\n…以及另外 ${failures.length - 8} 条` : ""}`;
      log(`\n${msg}\n`);
      return { ok: false, error: msg };
    }

    log("\n取消完成：已清理所有已创建资源。\n");
    return { ok: true };
  }

  /**
   * 中文说明：追加日志并做尾部裁剪（避免极端情况下内存无限增长）。
   */
  private appendLog(taskId: string, text: string): void {
    const t = this.tasks.get(taskId);
    if (!t) return;
    const chunk = String(text ?? "");
    if (!chunk) return;
    t.log += chunk;
    if (t.log.length > this.maxLogChars) {
      const overflow = t.log.length - this.maxLogChars;
      const prefix = `[输出过长，已截断前 ${overflow} 字符]\n`;
      t.log = prefix + t.log.slice(overflow);
    }
    t.updatedAt = Date.now();
    t.logSize = t.log.length;
  }

  /**
   * 中文说明：构建对外快照（避免暴露内部可变字段）。
   */
  private snapshot(t: WorktreeCreateTaskState): WorktreeCreateTaskSnapshot {
    return {
      taskId: t.taskId,
      repoDir: t.repoDir,
      baseBranch: t.baseBranch,
      instances: t.instances,
      copyRules: t.copyRules,
      status: t.status,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      logSize: t.log.length,
      totalCount: t.totalCount,
      completedCount: t.completedCount,
      successCount: t.successCount,
      failedCount: t.failedCount,
      allCompleted: t.allCompleted,
      worktreeStates: Array.isArray(t.worktreeStates) ? [...t.worktreeStates] : [],
      timeoutEstimate: t.timeoutEstimate,
      error: t.error,
      items: t.items,
    };
  }

  /**
   * 中文说明：任务完成后延迟清理，避免任务积累导致主进程内存增长。
   */
  private scheduleCleanup(taskId: string): void {
    setTimeout(() => {
      try {
        const t = this.tasks.get(taskId);
        if (!t) return;
        // running 任务不清理
        if (t.status === "running") return;
        this.tasks.delete(taskId);
      } catch {}
    }, this.cleanupTtlMs).unref?.();
  }

  /**
   * 中文说明：生成用于任务的轻量唯一 id。
   */
  private uid(): string {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }
}
