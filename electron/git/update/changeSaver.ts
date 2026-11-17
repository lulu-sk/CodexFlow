// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)
// 更新时的改动保护参考 IntelliJ Platform 的 Apache-2.0 源码语义，按本项目架构重写。

import { spawnGitStdoutToFileAsync } from "../exec";
import { ShelveChangesManager } from "../shelf/manager";
import type { GitShelfManagerRuntime } from "../shelf/types";
import { ShelvedChangesViewManager } from "../shelf/viewManager";
import { GitStashViewManager } from "../stash/viewManager";
import { VcsShelveChangesSaver } from "../shelf/vcsShelveChangesSaver";
import {
  buildLocalChangesNotRestoredMessage,
  buildPreservingState,
  buildSavedLocalChangesDisplayName,
} from "./conflicts";
import type {
  GitSavedLocalChanges,
  GitUpdatePostAction,
  GitUpdatePreservingState,
  GitUpdateSaveChangesPolicy,
} from "./types";

export type GitChangesSaverLoadResult = Promise<
  | { ok: true; restoredRoots: string[] }
  | {
      ok: false;
      error: string;
      failedRoots: string[];
      restoredRoots: string[];
      conflictRoots?: string[];
      failedShelves?: GitSavedLocalChanges[];
    }
>;

export type GitChangesSaverRuntime = {
  ctx?: {
    gitPath?: string;
    userDataPath?: string;
  };
  userDataPath?: string;
  repoRoot: string;
  runGitExecAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number): Promise<any>;
  runGitSpawnAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number, envPatch?: NodeJS.ProcessEnv): Promise<any>;
  runGitStdoutToFileAsync?(targetRepoRoot: string, argv: string[], targetPath: string, timeoutMs?: number): Promise<any>;
  emitProgress?(targetRepoRoot: string, message: string, detail?: string): void;
  toGitErrorMessage(res: any, fallback: string): string;
};

/**
 * 构建 update preserving 使用的统一保存说明，便于 stash/shelve 两种实现共享展示文本。
 */
function buildUpdatePreservingMessage(reason: string): string {
  return `codexflow update: ${String(reason || "preserve").trim() || "preserve"} @ ${new Date().toISOString()}`;
}

/**
 * 用本次保存说明辨认记录，避免把其他客户端刚加的栈顶条目当成本次备份。
 */
async function findSavedStashEntryAsync(runtime: GitChangesSaverRuntime, repoRoot: string, message: string): Promise<{ ref: string; stashHash: string } | null> {
  const res = await runtime.runGitExecAsync(repoRoot, ["stash", "list", "--format=%gd%x00%H%x00%gs"], 10_000);
  if (!res.ok) return null;
  const [ref, stashHash] = String(res.stdout || "").trim().split(/\r?\n/).map((row) => row.split("\x00"))
    .find(([, , subject]) => subject?.endsWith(`: ${message}`)) || [];
  return ref && stashHash ? { ref, stashHash } : null;
}

/**
 * 把通用 saver runtime 适配为 shelf manager runtime，统一支持单仓与多仓 preserving。
 */
function createShelfManagerRuntime(runtime: GitChangesSaverRuntime): GitShelfManagerRuntime {
  return {
    repoRoot: runtime.repoRoot,
    userDataPath: String(runtime.userDataPath || runtime.ctx?.userDataPath || "").trim(),
    runGitExecAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
      return runtime.runGitExecAsync(targetRepoRoot, argv, timeoutMs);
    },
    runGitSpawnAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number, envPatch?: NodeJS.ProcessEnv) {
      return runtime.runGitSpawnAsync(targetRepoRoot, argv, timeoutMs, envPatch);
    },
    runGitStdoutToFileAsync(targetRepoRoot: string, argv: string[], targetPath: string, timeoutMs?: number) {
      if (runtime.runGitStdoutToFileAsync)
        return runtime.runGitStdoutToFileAsync(targetRepoRoot, argv, targetPath, timeoutMs);
      return spawnGitStdoutToFileAsync({
        gitPath: runtime.ctx?.gitPath,
        cwd: targetRepoRoot,
        argv,
        outFile: targetPath,
        timeoutMs,
      });
    },
    emitProgress(targetRepoRoot: string, message: string, detail?: string) {
      runtime.emitProgress?.(targetRepoRoot, message, detail);
    },
    toGitErrorMessage(res, fallback) {
      return runtime.toGitErrorMessage(res, fallback);
    },
  };
}

/**
 * 读取指定仓库当前的未合并文件列表，供 stash/shelve 恢复失败时识别是否进入冲突态。
 */
async function listUnmergedPathsAsync(runtime: GitChangesSaverRuntime, repoRoot: string): Promise<string[]> {
  const res = await runtime.runGitExecAsync(repoRoot, ["diff", "--name-only", "--diff-filter=U"], 10_000);
  if (!res.ok) return [];
  return String(res.stdout || "")
    .split(/\r?\n/)
    .map((item) => String(item || "").trim().replace(/\\/g, "/"))
    .filter(Boolean);
}

/**
 * 把单根更新 runtime 适配为可跨 root 的 saver runtime，兼容旧有单仓 preserving 调用方。
 */
export function adaptSingleRootSaverRuntime(runtime: {
  ctx?: {
    gitPath?: string;
    userDataPath?: string;
  };
  repoRoot: string;
  runGitExecAsync(argv: string[], timeoutMs?: number): Promise<any>;
  runGitSpawnAsync(argv: string[], timeoutMs?: number, envPatch?: NodeJS.ProcessEnv): Promise<any>;
  emitProgress?(message: string, detail?: string): void;
  toGitErrorMessage(res: any, fallback: string): string;
}): GitChangesSaverRuntime {
  return {
    ctx: runtime.ctx,
    userDataPath: runtime.ctx?.userDataPath,
    repoRoot: runtime.repoRoot,
    runGitExecAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
      if (targetRepoRoot !== runtime.repoRoot)
        throw new Error("当前 saver runtime 不支持跨仓读取");
      return runtime.runGitExecAsync(argv, timeoutMs);
    },
    runGitSpawnAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number, envPatch?: NodeJS.ProcessEnv) {
      if (targetRepoRoot !== runtime.repoRoot)
        throw new Error("当前 saver runtime 不支持跨仓执行");
      return runtime.runGitSpawnAsync(argv, timeoutMs, envPatch);
    },
    emitProgress(targetRepoRoot: string, message: string, detail?: string) {
      if (targetRepoRoot !== runtime.repoRoot) return;
      runtime.emitProgress?.(message, detail);
    },
    toGitErrorMessage(res: any, fallback: string) {
      return runtime.toGitErrorMessage(res, fallback);
    },
  };
}

/**
 * 统一更新前保存和更新后恢复本地改动的入口。
 */
export abstract class GitChangesSaver {
  protected readonly runtime: GitChangesSaverRuntime;

  protected readonly saveChangesPolicy: GitUpdateSaveChangesPolicy;

  protected readonly stashMessage: string;

  private savedLocalChanges: GitSavedLocalChanges[] = [];

  /**
   * 初始化 saver 基础上下文，供具体 stash/shelve 实现复用。
   */
  protected constructor(runtime: GitChangesSaverRuntime, saveChangesPolicy: GitUpdateSaveChangesPolicy, stashMessage: string) {
    this.runtime = runtime;
    this.saveChangesPolicy = saveChangesPolicy;
    this.stashMessage = stashMessage;
  }

  /**
   * 按保存策略创建具体 saver，实现 update 主流程与具体保存介质解耦。
   */
  static getSaver(
    runtime: GitChangesSaverRuntime,
    saveChangesPolicy: GitUpdateSaveChangesPolicy,
    stashMessage: string,
  ): GitChangesSaver {
    if (saveChangesPolicy === "shelve")
      return new GitShelveChangesSaver(runtime, stashMessage);
    return new GitStashChangesSaver(runtime, stashMessage);
  }

  /**
   * 兼容旧调用方，按默认消息构造 saver。
   */
  static create(runtime: GitChangesSaverRuntime, saveChangesPolicy: GitUpdateSaveChangesPolicy): GitChangesSaver {
    return GitChangesSaver.getSaver(runtime, saveChangesPolicy, buildUpdatePreservingMessage("preserve"));
  }

  /**
   * 保存全部记录，同一个仓库可能按更改列表生成多条搁置。
   */
  protected setSavedLocalChanges(savedItems: GitSavedLocalChanges[]): void {
    this.savedLocalChanges = savedItems.filter((item) => String(item.repoRoot || "").trim());
  }

  /**
   * 把外部已存在的保存记录重新挂回当前 saver，供单仓恢复失败后的 `showSavedChanges` 与通知动作复用。
   */
  rehydrateSavedLocalChanges(savedItems: GitSavedLocalChanges[]): void {
    this.setSavedLocalChanges(savedItems);
  }

  /**
   * 保存指定 roots 的本地改动；空集合直接视为无需保存。
   */
  async saveLocalChanges(rootsToSave: string[]): Promise<void> {
    const normalizedRoots = Array.from(new Set(
      (Array.isArray(rootsToSave) ? rootsToSave : [])
        .map((item) => String(item || "").trim())
        .filter(Boolean),
    ));
    if (normalizedRoots.length <= 0) {
      this.setSavedLocalChanges([]);
      return;
    }
    const saveRes = await this.save(normalizedRoots);
    if (!saveRes.ok) throw new Error(saveRes.error);
    this.setSavedLocalChanges(saveRes.saved);
  }

  /**
   * 保存本地改动并把失败转换为文本错误，方便 preserving process 直接中断主流程。
   */
  async saveLocalChangesOrError(rootsToSave: string[]): Promise<string | null> {
    try {
      await this.saveLocalChanges(rootsToSave);
      return null;
    } catch (error) {
      return String((error as Error)?.message || "保存本地改动失败");
    }
  }

  /**
   * 尝试保存本地改动；成功返回布尔结果，失败时附带可直接展示的错误文本。
   */
  async trySaveLocalChanges(rootsToSave: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
    const errorMessage = await this.saveLocalChangesOrError(rootsToSave);
    if (!errorMessage) return { ok: true };
    return { ok: false, error: errorMessage };
  }

  /**
   * 恢复之前保存的全部本地改动；若此前没有保存任何内容，则直接成功返回。
   */
  async load(): GitChangesSaverLoadResult {
    return await this.loadSavedLocalChangesAsync(this.getSavedLocalChangesList());
  }

  /**
   * 判断当前 saver 是否真的保存过本地改动。
   */
  wereChangesSaved(): boolean {
    return this.savedLocalChanges.length > 0;
  }

  /**
   * 返回第一条保存记录，兼容既有单仓 preserving 调用方。
   */
  getSavedLocalChanges(): GitSavedLocalChanges | null {
    return this.getSavedLocalChangesList()[0] || null;
  }

  /**
   * 返回指定 root 对应的保存记录；未保存时返回 null。
   */
  getSavedLocalChangesForRoot(repoRoot: string): GitSavedLocalChanges | null {
    const saved = this.savedLocalChanges.find((item) => item.repoRoot?.trim() === repoRoot.trim());
    return saved ? { ...saved } : null;
  }

  /**
   * 返回全部保存记录副本，供 preserving 结果回填与通知动作构建复用。
   */
  getSavedLocalChangesList(): GitSavedLocalChanges[] {
    return this.savedLocalChanges.map((item) => ({ ...item }));
  }

  /**
   * 构建暂不自动恢复时的提示和备份入口。
   */
  notifyLocalChangesAreNotRestored(operationName: string): GitUpdatePreservingState | null {
    const first = this.getSavedLocalChanges();
    if (!first) return null;
    return buildPreservingState(
      first,
      "kept-saved",
      "keep-saved",
      buildLocalChangesNotRestoredMessage(first, "manual-decision", operationName),
      "manual-decision",
      {
        savedChangesAction: this.showSavedChanges() || undefined,
      },
    );
  }

  /**
   * 为指定保存记录生成“查看已保存改动”动作；多仓场景会优先指向当前 root 对应的记录。
   */
  getSavedChangesAction(_saved?: GitSavedLocalChanges | null): GitUpdatePostAction | null {
    return this.showSavedChanges();
  }

  /**
   * 返回当前保存记录对应的查看动作；在当前宿主环境中由前端据此激活对应视图。
   */
  showSavedChanges(): GitUpdatePostAction | null {
    return null;
  }

  /**
   * 保存当前 roots 的本地改动，并返回每个 root 对应的保存记录。
   */
  abstract save(rootsToSave: string[]): Promise<{ ok: true; saved: GitSavedLocalChanges[] } | { ok: false; error: string }>;

  /**
   * 恢复给定的保存记录集合；失败时返回结构化错误供外层构建 preserving state。
   */
  abstract loadSavedLocalChangesAsync(savedItems: GitSavedLocalChanges[]): GitChangesSaverLoadResult;

  /**
   * 兼容旧调用方，恢复单条保存记录。
   */
  async loadLocalChangesAsync(saved: GitSavedLocalChanges): GitChangesSaverLoadResult {
    return await this.loadSavedLocalChangesAsync([saved]);
  }
}

/**
 * 通过搁置记录保护更新前的本地改动。
 */
class GitShelveChangesSaver extends GitChangesSaver {
  private readonly shelfManager: ShelveChangesManager;

  private readonly shelvedChangesViewManager: ShelvedChangesViewManager;

  private readonly vcsShelveChangesSaver: VcsShelveChangesSaver;

  /**
   * 初始化 shelve saver，并派生统一 shelf manager 与平台级 saver。
   */
  constructor(runtime: GitChangesSaverRuntime, stashMessage: string) {
    super(runtime, "shelve", stashMessage);
    const shelfRuntime = createShelfManagerRuntime(runtime);
    this.shelfManager = new ShelveChangesManager(shelfRuntime);
    this.shelvedChangesViewManager = new ShelvedChangesViewManager(runtime.repoRoot);
    this.vcsShelveChangesSaver = new VcsShelveChangesSaver(shelfRuntime, stashMessage, "system");
  }

  /**
   * 通过平台级 `VcsShelveChangesSaver` 保存当前本地改动。
   */
  async save(rootsToSave: string[]): Promise<{ ok: true; saved: GitSavedLocalChanges[] } | { ok: false; error: string }> {
    try {
      await this.vcsShelveChangesSaver.save(rootsToSave);
      const savedItems = this.vcsShelveChangesSaver.getShelvedLists().flatMap((item) => (
        item.repoRoots.map((repoRoot) => ({
          repoRoot,
          ref: item.ref,
          message: item.message,
          saveChangesPolicy: "shelve" as const,
          displayName: item.displayName,
        }))
      ));
      return {
        ok: true,
        saved: savedItems,
      };
    } catch (error) {
      return {
        ok: false,
        error: String((error as Error)?.message || "保存本地改动失败"),
      };
    }
  }

  /**
   * 逐条恢复搁置，并记录仍需处理的仓库和搁置。
   */
  async loadSavedLocalChangesAsync(savedItems: GitSavedLocalChanges[]): GitChangesSaverLoadResult {
    const itemsByRef = new Map<string, GitSavedLocalChanges[]>();
    for (const item of savedItems) {
      const ref = item.ref.trim();
      if (!ref) continue;
      const items = itemsByRef.get(ref);
      if (items) items.push(item);
      else itemsByRef.set(ref, [item]);
    }
    const failedRoots = new Set<string>();
    const restoredRoots = new Set<string>();
    const conflictRoots = new Set<string>();
    const failedShelves: GitSavedLocalChanges[] = [];
    const errors = new Set<string>();
    for (const [ref, items] of itemsByRef) {
      const result = await this.shelfManager.unshelveChangeListAsync(ref).catch((error: unknown) => ({
        ok: false as const,
        error: String((error as Error)?.message || error),
        failedRepoRoots: undefined,
        conflictRepoRoots: undefined,
      }));
      const failedRepoRoots = result.ok ? [] : result.failedRepoRoots;
      if (!result.ok) {
        errors.add(result.error);
        for (const root of result.conflictRepoRoots || []) conflictRoots.add(root);
      }
      for (const item of items) {
        const repoRoot = String(item.repoRoot || "").trim();
        if (!result.ok && (!failedRepoRoots?.length || failedRepoRoots.includes(repoRoot))) {
          if (repoRoot) failedRoots.add(repoRoot);
          failedShelves.push(item);
        } else if (repoRoot) {
          restoredRoots.add(repoRoot);
        }
      }
    }
    const fullyRestoredRoots = [...restoredRoots].filter((root) => !failedRoots.has(root));
    return errors.size > 0
      ? {
          ok: false,
          error: [...errors].join("\n"),
          failedRoots: [...failedRoots],
          restoredRoots: fullyRestoredRoots,
          conflictRoots: [...conflictRoots],
          failedShelves,
        }
      : { ok: true, restoredRoots: fullyRestoredRoots };
  }

  /**
   * 返回查看当前搁置记录的入口。
   */
  showSavedChanges(): GitUpdatePostAction | null {
    const first = this.vcsShelveChangesSaver.getShelvedLists()[0] || null;
    if (first)
      return this.shelvedChangesViewManager.activateView(first);
    const saved = this.getSavedLocalChanges();
    return saved
      ? this.getSavedChangesAction(saved)
      : null;
  }

  /**
   * 按指定保存记录生成 shelf 视图动作，确保多仓 preserving 的每个 root 都能定位到自己的 system shelf。
   */
  getSavedChangesAction(saved?: GitSavedLocalChanges | null): GitUpdatePostAction | null {
    const target = saved || this.getSavedLocalChanges();
    const ref = String(target?.ref || "").trim();
    const repoRoot = String(target?.repoRoot || "").trim();
    if (!ref || !repoRoot) return null;
    return this.shelvedChangesViewManager.activateView({
      ref,
      repoRoot,
      repoRoots: this.getSavedLocalChangesList()
        .filter((item) => String(item.ref || "").trim() === ref)
        .map((item) => String(item.repoRoot || "").trim())
        .filter(Boolean),
      source: "system",
    });
  }
}

/**
 * 通过 Git 原生暂存保护各仓库更新前的本地改动。
 */
class GitStashChangesSaver extends GitChangesSaver {
  private readonly stashViewManager: GitStashViewManager;

  /**
   * 初始化 stash saver，并固定其保存策略标记为 `stash`。
   */
  constructor(runtime: GitChangesSaverRuntime, stashMessage: string) {
    super(runtime, "stash", stashMessage);
    this.stashViewManager = new GitStashViewManager(runtime.repoRoot);
  }

  /**
   * 执行 `git stash push` 保存每个 root 的工作区与未跟踪文件，并记录 root -> ref 映射。
   */
  async save(rootsToSave: string[]): Promise<{ ok: true; saved: GitSavedLocalChanges[] } | { ok: false; error: string }> {
    const savedItems: GitSavedLocalChanges[] = [];
    for (const repoRoot of rootsToSave) {
      this.runtime.emitProgress?.(repoRoot, "正在保存本地改动", this.stashMessage);
      const res = await this.runtime.runGitSpawnAsync(repoRoot, ["stash", "push", "--include-untracked", "-m", this.stashMessage], 180_000);
      if (!res.ok)
        return { ok: false, error: this.runtime.toGitErrorMessage(res, "保存本地改动失败") };
      const output = `${String(res.stdout || "")}\n${String(res.stderr || "")}`.toLowerCase();
      if (output.includes("no local changes to save") || output.includes("no local changes"))
        continue;
      const entry = await findSavedStashEntryAsync(this.runtime, repoRoot, this.stashMessage);
      if (!entry)
        return { ok: false, error: "已保存本地改动，但未能确认临时保存记录" };
      savedItems.push({
        repoRoot,
        ...entry,
        message: this.stashMessage,
        saveChangesPolicy: "stash",
        displayName: buildSavedLocalChangesDisplayName({ ref: entry.ref, saveChangesPolicy: "stash" }),
      });
    }
    return {
      ok: true,
      saved: savedItems,
    };
  }

  /**
   * 按保存时的提交号恢复内容；仅在恢复成功且记录仍可确认时移除备份。
   */
  async loadSavedLocalChangesAsync(savedItems: GitSavedLocalChanges[]): GitChangesSaverLoadResult {
    const failedRoots: string[] = [];
    const restoredRoots: string[] = [];
    for (const saved of savedItems) {
      const repoRoot = String(saved.repoRoot || "").trim();
      if (!repoRoot) continue;
      this.runtime.emitProgress?.(repoRoot, "正在恢复本地改动", saved.displayName || saved.ref);
      const current = await findSavedStashEntryAsync(this.runtime, repoRoot, saved.message);
      if (!saved.stashHash || current?.stashHash !== saved.stashHash)
        return { ok: false, error: "未找到原来的暂存记录，已保留其他暂存", failedRoots: [repoRoot], restoredRoots };
      saved.ref = current.ref;
      const restoreRes = await this.runtime.runGitSpawnAsync(repoRoot, ["stash", "apply", "--index", saved.stashHash], 180_000);
      if (!restoreRes.ok) {
        failedRoots.push(repoRoot);
        const conflictRoots = (await listUnmergedPathsAsync(this.runtime, repoRoot)).length > 0 ? [repoRoot] : undefined;
        return {
          ok: false,
          error: this.runtime.toGitErrorMessage(restoreRes, "恢复本地改动失败"),
          failedRoots,
          restoredRoots,
          conflictRoots,
        };
      }
      restoredRoots.push(repoRoot);
      const restored = await findSavedStashEntryAsync(this.runtime, repoRoot, saved.message);
      if (restored?.stashHash === saved.stashHash) {
        const verified = await this.runtime.runGitExecAsync(repoRoot, ["rev-parse", "--verify", restored.ref], 10_000);
        if (verified.ok && String(verified.stdout || "").trim() === saved.stashHash)
          await this.runtime.runGitSpawnAsync(repoRoot, ["stash", "drop", restored.ref], 60_000);
      }
    }
    return { ok: true, restoredRoots };
  }

  /**
   * 返回查看当前原生暂存记录的入口。
   */
  showSavedChanges(): GitUpdatePostAction | null {
    return this.getSavedChangesAction();
  }

  /**
   * 按指定保存记录生成 stash 视图动作，确保多仓 preserving 的 root 卡片能回到对应仓库。
   */
  getSavedChangesAction(saved?: GitSavedLocalChanges | null): GitUpdatePostAction | null {
    const target = saved || this.getSavedLocalChanges();
    const repoRoot = String(target?.repoRoot || "").trim();
    if (!repoRoot) return null;
    return this.stashViewManager.activateView({
      repoRoot,
      ref: target?.ref,
      repoRoots: this.getSavedLocalChangesList()
        .map((item) => item.repoRoot)
        .filter((item): item is string => !!String(item || "").trim()),
    });
  }
}
