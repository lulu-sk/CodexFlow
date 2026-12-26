// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import { execGitAsync } from "../git/exec";
import { uncToWsl } from "../wsl";
import { isHistoryDrivePath, type HistoryPathRequest, type HistoryPathResult, type HistoryPathTarget } from "./contracts";

type HistoryPathOptions = {
  /** 批量列出会话工具记录中的同名路径。 */
  findRecorded?: (relativePaths: string[]) => Promise<string[][]>;
  gitPath?: string;
  trackedOnly?: boolean;
};

// 留足 Windows 命令行余量，单批超出时剩余引用不做仓库查找。
const GIT_PATHSPEC_BUDGET = 16_000;

/**
 * 查找历史正文中的路径，只返回唯一且仍存在的文件或目录。
 * 会话目录、同条回复里的目录和工具记录共同给出候选，候选不止一个时放弃，避免打开错文件。
 * Git 按已跟踪文件后缀查找由调用方单独请求，避免拖住已确认的链接。
 */
export async function resolveHistoryRelativePaths(base: string, items: HistoryPathRequest[], options: HistoryPathOptions = {}): Promise<HistoryPathResult[]> {
  if (!items.length) return [];
  const checks = new Map<string, Promise<HistoryPathTarget | undefined>>();
  /** 同一批请求共享磁盘检查，并取真实路径用于去重和显示。 */
  const check = async (target: string, directoryOnly: boolean): Promise<HistoryPathTarget | undefined> => {
    let pending = checks.get(target);
    if (!pending) {
      pending = fs.promises.stat(target).then(async (status) => {
        if (!status.isFile() && !status.isDirectory()) return undefined;
        return { path: await fs.promises.realpath(target).catch(() => target), directory: status.isDirectory() };
      }, () => undefined);
      checks.set(target, pending);
    }
    const found = await pending;
    return found && (found.directory || !directoryOnly) ? found : undefined;
  };
  /** 多个来源指向同一个真实路径时只算一个候选。 */
  const unique = (found: (HistoryPathTarget | undefined)[]): HistoryPathResult => {
    const targets = new Map<string, HistoryPathTarget>();
    for (const target of found) {
      if (!target) continue;
      const wsl = uncToWsl(target.path.replace(/\//g, "\\").replace(/^\\\\\?\\UNC\\/i, "\\\\"));
      const key = wsl ? wsl.distro.toLowerCase() + ":" + wsl.wslPath : process.platform === "win32" ? target.path.toLowerCase() : target.path;
      targets.set(key, target);
    }
    return targets.size > 1 ? null : targets.values().next().value;
  };
  if (options.trackedOnly) {
    const results: HistoryPathResult[] = Array.from({ length: items.length });
    await findTrackedFiles(base, items, results, check, options.gitPath);
    return results.map((target) => target ?? null);
  }
  /** 绝对引用只认原址，不跟随重定向到其他位置的链接。 */
  const checkExact = async (file: string, directoryOnly: boolean) => {
    const target = await check(file, directoryOnly);
    return target && path.win32.normalize(target.path).toLowerCase() === path.win32.normalize(file).toLowerCase() ? target : undefined;
  };
  const localChecks = Promise.all(items.map(async (item) => {
    const relative = item.path.replace(/[\\/]+$/, "");
    const directoryOnly = relative !== item.path;
    if (isHistoryDrivePath(item.path, true)) {
      const target = await checkExact(relative, directoryOnly);
      return target ? [target] : null;
    }
    const hints = item.hints.filter((hint) => hint !== item.path && !isHistoryDrivePath(hint, true));
    const local = await Promise.all([relative, ...hints.map((hint) => path.join(hint, relative))].map((target) => check(path.join(base, target), directoryOnly)));
    // 明确给出绝对目录后列出的文件名，必须在给出的目录中命中，不能退回其他同名文件。
    const folders = !/[\\/]/.test(relative) && !directoryOnly ? item.hints.filter((hint) => isHistoryDrivePath(hint, true)) : [];
    if (folders.length) {
      const children = await Promise.all(folders.map((folder) => checkExact(path.win32.join(folder, relative), false)));
      if (!children.some(Boolean)) return null;
      local.push(...children);
    }
    // 正文先给总目录、再列子目录时，只写文件名也能落到子目录里。
    if (!local.some(Boolean) && !/[\\/]/.test(relative) && hints.length <= 4)
      local.push(...await Promise.all(hints.flatMap((parent, i) => hints.slice(i + 1).map((child) => check(path.join(base, parent, child, relative), directoryOnly)))));
    return local;
  }));
  const relativeItems = items.filter((item) => !isHistoryDrivePath(item.path, true));
  const recordedChecks = relativeItems.length ? options.findRecorded?.(relativeItems.map((item) => item.path)).then(async (recorded) => {
    const matches = await Promise.all(relativeItems.map((item, index) =>
      Promise.all((recorded[index] || []).map((target) => check(target, /[\\/]$/.test(item.path))))));
    return new Map(relativeItems.map((item, index) => [item, matches[index]]));
  }) : undefined;
  const [local, recorded] = await Promise.all([localChecks, recordedChecks]);
  return items.map((item, index) => {
    const candidates = local[index];
    if (!candidates) return null;
    const target = unique([...candidates, ...(recorded?.get(item) || [])]);
    return target === undefined && !canFindTrackedPath(base, item.path) ? null : target;
  });
}

/** 只在本地仓库里模糊查找带扩展名的文件。 */
function canFindTrackedPath(base: string, relativePath: string): boolean {
  return !/^[\\/]{2}/.test(base) && !isHistoryDrivePath(relativePath, true) && /\.[a-z][a-z0-9]*$/i.test(relativePath);
}

/** 其他来源都没有候选时，在会话所在仓库按路径后缀查找唯一的已跟踪文件。 */
async function findTrackedFiles(
  base: string,
  items: HistoryPathRequest[],
  results: HistoryPathResult[],
  check: (target: string, directoryOnly: boolean) => Promise<HistoryPathTarget | undefined>,
  gitPath = "git",
): Promise<void> {
  const pending: { index: number; suffix: string }[] = [];
  const pathspecs: string[] = [];
  let length = 0;
  for (const [index, item] of items.entries()) {
    if (!canFindTrackedPath(base, item.path)) continue;
    const suffix = item.path.replace(/\\/g, "/");
    length += suffix.length * 2 + 20;
    if (length > GIT_PATHSPEC_BUDGET) break;
    pending.push({ index, suffix: suffix.toLowerCase() });
    pathspecs.push(`:(icase)${suffix}`, `:(icase)*/${suffix}`);
  }
  if (!pending.length) return;
  const listed = await execGitAsync({ gitPath, cwd: base, argv: ["ls-files", "-z", "--", ...pathspecs], timeoutMs: 5000 });
  if (!listed.ok) return;
  const files = listed.stdout.split("\0").filter(Boolean).map((file) => [file, file.toLowerCase()] as const);
  await Promise.all(pending.map(async ({ index, suffix }) => {
    const matches = files.filter(([, lower]) => lower === suffix || lower.endsWith("/" + suffix));
    if (matches.length === 1) results[index] = await check(path.join(base, matches[0][0]), false);
  }));
}
