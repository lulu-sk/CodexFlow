// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { promises as fsp } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { GitExecResult } from "../exec";
import { buildConflictMergeMetadata } from "./conflictMergeMetadata";
import type {
  GitConflictMergeBlockData as GitCommitPanelConflictMergeBlockData,
  GitConflictMergeImportMetadata as GitCommitPanelConflictMergeImportMetadata,
  GitConflictMergeMetadata as GitCommitPanelConflictMergeMetadata,
} from "./conflictMergeShared";

const MAX_CONFLICT_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_CONFLICT_TEXT_LINE_COUNT = 20_000;

export type GitCommitPanelConflictSourceKey = "base" | "ours" | "theirs" | "working";

export type GitCommitPanelConflictRevision = {
  label: string;
  text: string;
  available: boolean;
  isBinary?: boolean;
  tooLarge?: boolean;
};

export type GitCommitPanelConflictMergeSnapshot = {
  path: string;
  reverseSides?: boolean;
  validationToken?: string;
  base: GitCommitPanelConflictRevision;
  ours: GitCommitPanelConflictRevision;
  theirs: GitCommitPanelConflictRevision;
  working: GitCommitPanelConflictRevision;
  merge: GitCommitPanelConflictMergeMetadata;
};

export type {
  GitCommitPanelConflictMergeBlockData,
  GitCommitPanelConflictMergeImportMetadata,
  GitCommitPanelConflictMergeMetadata,
};

export type GitCommitPanelConflictResolverEntry = {
  path: string;
  reverseSides: boolean;
  canOpenMerge: boolean;
  base: Omit<GitCommitPanelConflictRevision, "text">;
  ours: Omit<GitCommitPanelConflictRevision, "text">;
  theirs: Omit<GitCommitPanelConflictRevision, "text">;
  working: Omit<GitCommitPanelConflictRevision, "text">;
};

export type GitCommitPanelConflictRuntime = {
  runGitExecAsync(argv: string[], timeoutMs?: number): Promise<GitExecResult>;
};

export type GitCommitPanelConflictResolverRuntime = GitCommitPanelConflictRuntime & {
  runGitForPathsAsync(argv: string[], paths: string[]): Promise<GitExecResult>;
};

/**
 * 校验并解析仓库内文件的绝对路径，阻止越界访问工作区外部路径。
 */
function resolveRepoFileAbsolutePath(repoRoot: string, relPath: string): string | null {
  const repoAbs = path.resolve(repoRoot);
  const targetAbs = path.resolve(repoAbs, relPath);
  const relative = path.relative(repoAbs, targetAbs).replace(/\\/g, "/");
  if (!relative || relative === ".." || relative.startsWith("../")) return null;
  return targetAbs;
}

/**
 * 按 stage 号映射冲突来源标签，供前端对话框直接复用。
 */
function resolveConflictStageLabel(stage: 1 | 2 | 3, reverse: boolean): string {
  if (stage === 1) return "基线";
  if (stage === 2) return reverse ? "他们的更改" : "你的更改";
  return reverse ? "你的更改" : "他们的更改";
}

/**
 * 构造一个“当前来源不可直接展示文本”的占位结果，统一 binary/tooLarge/missing 三类状态。
 */
function createUnavailableConflictRevision(label: string, patch?: Partial<GitCommitPanelConflictRevision>): GitCommitPanelConflictRevision {
  return {
    label,
    text: "",
    available: false,
    ...patch,
  };
}

/**
 * 统计文本行数；阈值对齐 IDEA `DiffConfig.DELTA_THRESHOLD_SIZE`，用于在进入三路文本 merge 前提前降级超大行数场景。
 */
function countConflictTextLines(text: string): number {
  const value = String(text || "");
  if (!value) return 0;
  let lines = 1;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] === "\n") lines += 1;
  }
  return lines;
}

/**
 * 按当前仓库的文本 merge 保护阈值判断内容是否过大；同时考虑字节体积与 IDEA 行数阈值，避免构建大 diff 时堆内存暴涨。
 */
function isConflictTextTooLargeForTextMerge(text: string): boolean {
  const value = String(text || "");
  if (!value) return false;
  if (Buffer.byteLength(value, "utf8") > MAX_CONFLICT_TEXT_BYTES) return true;
  return countConflictTextLines(value) > MAX_CONFLICT_TEXT_LINE_COUNT;
}

/**
 * 解析以空字节分隔的已解决路径，保留 Git 索引中的原始文件名。
 */
export function parseResolvedConflictPaths(stdout: string): string[] {
  const pathSet = new Set<string>();
  for (const record of stdout.split("\0")) {
    const tabIndex = record.indexOf("\t");
    if (tabIndex >= 0 && tabIndex + 1 < record.length) pathSet.add(record.slice(tabIndex + 1));
  }
  return Array.from(pathSet);
}

/**
 * 判断一个 revision 是否仍可作为文本 merge 输入；缺失 stage 允许按空文本继续，而 binary / tooLarge 必须直接降级。
 */
function canUseConflictRevisionInTextMerge(
  revision: GitCommitPanelConflictRevision,
): boolean {
  return !revision.isBinary && !revision.tooLarge;
}

/**
 * 统一判断单文件冲突是否允许进入应用内三方文本 merge，避免 UI 与 action 入口各自散落 binary / tooLarge 规则。
 */
function canOpenConflictTextMerge(args: {
  base: GitCommitPanelConflictRevision;
  ours: GitCommitPanelConflictRevision;
  theirs: GitCommitPanelConflictRevision;
  working: GitCommitPanelConflictRevision;
}): boolean {
  if (!canUseConflictRevisionInTextMerge(args.base)) return false;
  if (!canUseConflictRevisionInTextMerge(args.ours)) return false;
  if (!canUseConflictRevisionInTextMerge(args.theirs)) return false;
  if (!canUseConflictRevisionInTextMerge(args.working)) return false;
  return args.base.available || args.ours.available || args.theirs.available || args.working.available;
}

/**
 * 把完整冲突来源快照裁剪为 resolver 列表所需的轻量元数据，避免列表层持有整段文本。
 */
function toConflictResolverRevisionMeta(
  revision: GitCommitPanelConflictRevision,
): Omit<GitCommitPanelConflictRevision, "text"> {
  return {
    label: revision.label,
    available: revision.available,
    isBinary: revision.isBinary,
    tooLarge: revision.tooLarge,
  };
}

/**
 * 读取工作区文件的轻量冲突元数据；不要求文件仍处于 unmerged，供 resolved conflict 列表复用。
 */
export async function describeConflictWorkingTreeRevisionAsync(args: {
  repoRoot: string;
  relPath: string;
}): Promise<Omit<GitCommitPanelConflictRevision, "text">> {
  const revision = await readWorkingConflictTextAsync(args.repoRoot, args.relPath);
  return toConflictResolverRevisionMeta(revision);
}

/**
 * 把单文件冲突快照转换为 resolver 列表可直接渲染的条目，补齐是否支持应用内 merge 的判定。
 */
function buildConflictResolverEntry(
  snapshot: Pick<GitCommitPanelConflictMergeSnapshot, "path" | "reverseSides" | "base" | "ours" | "theirs" | "working">,
): GitCommitPanelConflictResolverEntry {
  return {
    path: snapshot.path,
    reverseSides: snapshot.reverseSides === true,
    canOpenMerge: canOpenConflictTextMerge({
      base: snapshot.base,
      ours: snapshot.ours,
      theirs: snapshot.theirs,
      working: snapshot.working,
    }),
    base: toConflictResolverRevisionMeta(snapshot.base),
    ours: toConflictResolverRevisionMeta(snapshot.ours),
    theirs: toConflictResolverRevisionMeta(snapshot.theirs),
    working: toConflictResolverRevisionMeta(snapshot.working),
  };
}

/**
 * 读取 Git `resolve-undo` 真值链返回的已解决冲突文件列表，用于给提交树直接打 resolved 标记。
 */
export async function listResolvedConflictPathsAsync(
  runtime: GitCommitPanelConflictRuntime,
): Promise<string[]> {
  const result = await runtime.runGitExecAsync(["ls-files", "--resolve-undo", "-z"], 10_000);
  if (!result.ok) return [];
  return parseResolvedConflictPaths(result.stdout);
}

/**
 * 读取指定 stage 的文本内容；stage 缺失时返回不可用状态而不是抛错，便于 UI 按来源降级展示。
 */
async function readConflictStageTextAsync(
  runtime: GitCommitPanelConflictRuntime,
  relPath: string,
  stage: 1 | 2 | 3,
  reverse: boolean,
): Promise<GitCommitPanelConflictRevision> {
  const label = resolveConflictStageLabel(stage, reverse);
  const sizeResult = await runtime.runGitExecAsync(["cat-file", "-s", `:${stage}:${relPath}`], 8_000);
  if (!sizeResult.ok) return createUnavailableConflictRevision(label);
  const size = Math.max(0, Number.parseInt(String(sizeResult.stdout || "").trim(), 10) || 0);
  if (size > MAX_CONFLICT_TEXT_BYTES) {
    return createUnavailableConflictRevision(label, { tooLarge: true });
  }
  const result = await runtime.runGitExecAsync(["show", `:${stage}:${relPath}`], 12_000);
  if (!result.ok) return createUnavailableConflictRevision(label);
  const text = String(result.stdout || "");
  if (text.includes("\u0000")) {
    return createUnavailableConflictRevision(label, { isBinary: true });
  }
  if (isConflictTextTooLargeForTextMerge(text)) {
    return createUnavailableConflictRevision(label, { tooLarge: true });
  }
  return {
    label,
    text,
    available: true,
  };
}

/**
 * 读取工作区当前文件文本，沿用 Diff 侧的体积与二进制保护阈值。
 */
async function readWorkingConflictTextAsync(
  repoRoot: string,
  relPath: string,
  includeDigest = false,
): Promise<GitCommitPanelConflictRevision & { contentDigest?: string }> {
  const targetAbs = resolveRepoFileAbsolutePath(repoRoot, relPath);
  if (!targetAbs) return createUnavailableConflictRevision("结果");
  try {
    const stats = includeDigest ? await fsp.lstat(targetAbs) : await fsp.stat(targetAbs);
    if (includeDigest && !stats.isFile()) return createUnavailableConflictRevision("结果");
    if (stats.size > MAX_CONFLICT_TEXT_BYTES) {
      return createUnavailableConflictRevision("结果", { tooLarge: true });
    }
    const buffer = await fsp.readFile(targetAbs);
    if (buffer.includes(0)) {
      return createUnavailableConflictRevision("结果", { isBinary: true });
    }
    const text = buffer.toString("utf8");
    if (isConflictTextTooLargeForTextMerge(text)) {
      return createUnavailableConflictRevision("结果", { tooLarge: true });
    }
    return {
      label: "结果",
      text,
      available: true,
      contentDigest: includeDigest ? createHash("sha256").update(buffer).digest("hex") : undefined,
    };
  } catch (error) {
    return {
      ...createUnavailableConflictRevision("结果"),
      contentDigest: includeDigest && (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : undefined,
    };
  }
}

/**
 * 批量读取单文件冲突的四路 revision 元数据；供完整 snapshot 与 resolver 轻量列表共用，避免列表层重复构建整套 merge metadata。
 */
async function readConflictMergeRevisionsAsync(args: {
  runtime: GitCommitPanelConflictRuntime;
  repoRoot: string;
  relPath: string;
  reverse: boolean;
}): Promise<{
  base: GitCommitPanelConflictRevision;
  ours: GitCommitPanelConflictRevision;
  theirs: GitCommitPanelConflictRevision;
  working: GitCommitPanelConflictRevision;
}> {
  const [base, ours, theirs, working] = await Promise.all([
    readConflictStageTextAsync(args.runtime, args.relPath, 1, args.reverse),
    readConflictStageTextAsync(args.runtime, args.relPath, 2, args.reverse),
    readConflictStageTextAsync(args.runtime, args.relPath, 3, args.reverse),
    readWorkingConflictTextAsync(args.repoRoot, args.relPath),
  ]);
  return {
    base,
    ours,
    theirs,
    working,
  };
}

/** 读取一次冲突索引，按 Git 的原始文件名查找指定路径。 */
async function readRequestedConflictStagesAsync(
  runtime: GitCommitPanelConflictRuntime,
  relPaths: string[],
): Promise<{ ok: true; stages: Map<string, Map<string, string>> } | { ok: false; error: string }> {
  const index = await runtime.runGitExecAsync(["ls-files", "--unmerged", "-z"], 30_000);
  if (!index.ok) return { ok: false, error: index.stderr || index.error || "读取冲突文件索引失败" };
  const requested = new Set(relPaths);
  const stages = new Map<string, Map<string, string>>();
  for (const entry of String(index.stdout || "").split("\0")) {
    const match = entry.match(/^(\d+ [a-f0-9]+) ([123])\t([\s\S]+)$/i);
    if (!match) continue;
    const stage = match[2]!;
    const indexPath = match[3]!;
    if (!requested.has(indexPath)) continue;
    const fileStages = stages.get(indexPath) ?? new Map<string, string>();
    fileStages.set(stage, match[1]!);
    stages.set(indexPath, fileStages);
  }
  return { ok: true, stages };
}

type ConflictMergeSnapshotInput = {
  runtime: GitCommitPanelConflictRuntime;
  repoRoot: string;
  relPath: string;
  reverse?: boolean;
  operationIdentity?: string;
};

/** 用当前操作、索引阶段和工作区字节确认单文件冲突，无需再次读取版本内容。 */
export async function readConflictMergeValidationAsync(args: ConflictMergeSnapshotInput): Promise<{
  ok: true;
  path: string;
  working: GitCommitPanelConflictRevision;
  contentDigest: string;
  validationToken: string;
  tokenForDigest: (digest: string) => string;
} | { ok: false; error: string }> {
  const relPath = args.relPath;
  if (!relPath) return { ok: false, error: "缺少冲突文件路径" };
  const [unmerged, { contentDigest, ...working }] = await Promise.all([
    readRequestedConflictStagesAsync(args.runtime, [relPath]),
    readWorkingConflictTextAsync(args.repoRoot, relPath, true),
  ]);
  if (!unmerged.ok) return unmerged;
  if (!unmerged.stages.has(relPath)) return { ok: false, error: "冲突文件状态已变化，请刷新后重试" };
  if (!contentDigest) {
    return { ok: false, error: working.isBinary || working.tooLarge
      ? "当前冲突文件过大或包含二进制内容，无法在应用内合并"
      : "当前工作区文件无法安全读取，请使用外部工具处理该冲突" };
  }
  const seed = JSON.stringify([
    args.repoRoot, relPath, args.operationIdentity, args.reverse === true, [...unmerged.stages.get(relPath)!],
  ]);
  /** 暂存失败后只接受本次实际写入的工作区内容。 */
  const tokenForDigest = (digest: string): string => createHash("sha256").update(seed).update(digest).digest("hex");
  return { ok: true, path: relPath, working, contentDigest, validationToken: tokenForDigest(contentDigest), tokenForDigest };
}

/** 读取冲突的三份版本和工作区内容，准备应用内合并。 */
export async function getConflictMergeSnapshotAsync(args: ConflictMergeSnapshotInput): Promise<
  { ok: true; snapshot: GitCommitPanelConflictMergeSnapshot } | { ok: false; error: string }
> {
  const validation = await readConflictMergeValidationAsync(args);
  if (!validation.ok) return validation;
  const { path: relPath, working, validationToken } = validation;
  const reverse = args.reverse === true;
  const [base, ours, theirs] = await Promise.all([
    readConflictStageTextAsync(args.runtime, relPath, 1, reverse),
    readConflictStageTextAsync(args.runtime, relPath, 2, reverse),
    readConflictStageTextAsync(args.runtime, relPath, 3, reverse),
  ]);
  if (!canOpenConflictTextMerge({ base, ours, theirs, working })) {
    return { ok: false, error: "当前冲突文件过大或包含二进制内容，无法在应用内合并" };
  }
  const merge = buildConflictMergeMetadata({
    path: relPath,
    baseText: base.text,
    oursText: ours.text,
    theirsText: theirs.text,
  });

  return {
    ok: true,
    snapshot: {
      path: relPath,
      reverseSides: reverse,
      validationToken,
      base,
      ours,
      theirs,
      working,
      merge,
    },
  };
}

/**
 * 批量读取 resolver 列表所需的冲突元数据，让前端能一次性展示 binary/过大/可否应用内 merge。
 */
export async function describeConflictResolverEntriesAsync(args: {
  runtime: GitCommitPanelConflictRuntime;
  repoRoot: string;
  relPaths: string[];
  reverse?: boolean;
}): Promise<GitCommitPanelConflictResolverEntry[]> {
  const relPaths = Array.from(new Set(args.relPaths.filter(Boolean)));
  if (relPaths.length <= 0) return [];
  const unmerged = await readRequestedConflictStagesAsync(args.runtime, relPaths);
  if (!unmerged.ok) return [];
  const reverse = args.reverse === true;
  return await Promise.all(relPaths.filter((relPath) => unmerged.stages.has(relPath)).map(async (relPath) => {
    const revisions = await readConflictMergeRevisionsAsync({
      runtime: args.runtime,
      repoRoot: args.repoRoot,
      relPath,
      reverse,
    });
    return buildConflictResolverEntry({
      path: relPath,
      reverseSides: reverse,
      base: revisions.base,
      ours: revisions.ours,
      theirs: revisions.theirs,
      working: revisions.working,
    });
  }));
}

/**
 * 把 UI 语义的 ours/theirs 解析为真实 Git checkout stage 选项，兼容 rebase 的 sides 反转语义。
 */
function resolveConflictCheckoutFlag(
  side: "ours" | "theirs",
  reverse: boolean,
): "--ours" | "--theirs" {
  if (side === "ours") return reverse ? "--theirs" : "--ours";
  return reverse ? "--ours" : "--theirs";
}

/**
 * 批量采用选定的冲突版本，并将对应文件标记为已解决。
 */
export async function applyConflictResolverSideAsync(args: {
  runtime: GitCommitPanelConflictResolverRuntime;
  repoRoot: string;
  relPaths: string[];
  side: "ours" | "theirs";
  reverse?: boolean;
}): Promise<{ ok: true; appliedPaths: string[] } | { ok: false; error: string }> {
  const relPaths = Array.from(new Set(args.relPaths.filter(Boolean)));
  if (relPaths.length <= 0) return { ok: false, error: "缺少冲突文件路径" };
  const checkoutFlag = resolveConflictCheckoutFlag(args.side, args.reverse === true);
  const selectedStage = checkoutFlag === "--ours" ? "2" : "3";
  const unmerged = await readRequestedConflictStagesAsync(args.runtime, relPaths);
  if (!unmerged.ok) return unmerged;
  if (relPaths.some((filePath) => !unmerged.stages.has(filePath))) {
    return { ok: false, error: "冲突文件状态已变化，请刷新后重试" };
  }
  const kept = relPaths.filter((filePath) => unmerged.stages.get(filePath)?.has(selectedStage));
  const removed = relPaths.filter((filePath) => !unmerged.stages.get(filePath)?.has(selectedStage));
  if (kept.length > 0) {
    const checkout = await args.runtime.runGitForPathsAsync(["checkout", checkoutFlag], kept);
    if (!checkout.ok) return { ok: false, error: checkout.stderr || checkout.error || `采用 ${args.side} 失败` };
    const add = await args.runtime.runGitForPathsAsync(["add"], kept);
    if (!add.ok) return { ok: false, error: add.stderr || add.error || "标记冲突为已解决失败" };
  }
  if (removed.length > 0) {
    const rm = await args.runtime.runGitForPathsAsync(["rm"], removed);
    if (!rm.ok) return { ok: false, error: rm.stderr || rm.error || "采用删除版本失败" };
  }
  return {
    ok: true,
    appliedPaths: relPaths,
  };
}
