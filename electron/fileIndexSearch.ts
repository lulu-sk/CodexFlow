// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { wordStart } from "./inputSearch";

export type RankedRel = {
  rel: string;
  isDir: boolean;
  score: number;
};

/**
 * 中文说明：对文件/目录相对路径执行轻量模糊匹配并返回 topN。
 *
 * 设计目标：
 * - 避免 “map 全量评分 + sort 全量排序” 带来的 O(N log N) CPU 与海量临时对象分配；
 * - 在大仓库（数十万候选）下仍能稳定工作，避免触发渲染进程 reload/白屏。
 *
 * @param args.files - 文件相对路径列表（使用 "/" 分隔）
 * @param args.dirs - 目录相对路径列表（使用 "/" 分隔）
 * @param args.query - 查询串（允许包含 "\\"，内部会归一化为 "/"）
 * @param args.limit - 返回上限
 */
export function searchFileIndexCandidates(args: {
  files: string[];
  dirs: string[];
  query: string;
  limit: number;
}): RankedRel[] {
  const limit = clampLimit(args.limit);
  if (limit <= 0) return [];
  const q = normalizeQuery(args.query);
  if (!q) {
    // 空查询：不做全量扫描，直接给一个稳定的“前 N 个”种子结果
    const out: RankedRel[] = [];
    for (const d of (Array.isArray(args.dirs) ? args.dirs : [])) {
      if (out.length >= limit) break;
      if (!d) continue;
      out.push({ rel: String(d), isDir: true, score: 0 });
    }
    if (out.length < limit) {
      for (const f of (Array.isArray(args.files) ? args.files : [])) {
        if (out.length >= limit) break;
        if (!f) continue;
        out.push({ rel: String(f), isDir: false, score: 0 });
      }
    }
    return out;
  }

  const scoreRel = fileScorer(q);
  const top: RankedRel[] = [];

  for (const d of (Array.isArray(args.dirs) ? args.dirs : [])) {
    if (!d) continue;
    const rel = String(d);
    const score = scoreRel(rel, true);
    if (score <= 0) continue;
    insertTopK(top, { rel, isDir: true, score }, limit);
  }
  for (const f of (Array.isArray(args.files) ? args.files : [])) {
    if (!f) continue;
    const rel = String(f);
    const score = scoreRel(rel, false);
    if (score <= 0) continue;
    insertTopK(top, { rel, isDir: false, score }, limit);
  }
  return top;
}

/**
 * 中文说明：将 query 归一化为文件索引使用的形式（统一分隔符并 trim）。
 */
function normalizeQuery(query: string): string {
  return String(query || "").trim().replace(/\\/g, "/");
}

/**
 * 中文说明：限制 limit，避免被外部误传大值导致扫描开销放大。
 */
function clampLimit(limit: number): number {
  const n = Number(limit);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(50, Math.floor(n)));
}

/** 普通缩写只扫描词首，避免主进程给每条路径分配回溯状态。 */
function abbreviationScore(rel: string, path: string, needle: string, boundary: boolean[], from: number) {
  let at = from - 1, first = -1, gaps = 0;
  for (let i = 0; i < needle.length; i++) {
    const char = needle[i];
    if (char === " " || char === "*") continue;
    let next = path[at + 1] === char ? at + 1 : path.indexOf(char, at + 1);
    if (next < 0) return 0;
    const contiguous = first >= 0 && next === at + 1 && needle[i - 1] !== " ";
    if (!contiguous && boundary[i] && next !== from && path[next - 1] !== "/") {
      while (next >= 0 && !wordStart(rel, next)) next = path.indexOf(char, next + 1);
      if (next < 0) return 0;
    }
    if (first < 0) first = next;
    else gaps += next - at - 1;
    at = next;
  }
  return (first === from ? 90000 : 9000) - Math.min(gaps, 8000);
}

/** 缩写被中间目录或单词抢走首字母时，按顺序查找完整片段。 */
function matchesParts(path: string, parts: string[], rel?: string) {
  let from = 0;
  for (const part of parts) {
    let at = path.indexOf(part, from);
    if (rel && /[a-z0-9]/.test(part[0])) {
      while (at >= 0 && !wordStart(rel, at)) at = path.indexOf(part, at + 1);
    }
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

/** 连续命中优先，路径和多词查询按完整片段匹配。 */
function fileScorer(query: string) {
  const needle = query.toLowerCase();
  const pathQuery = needle.includes("/");
  const required = needle.replace(/[ *]/g, "");
  if (!required) return () => 0;
  const chars = needle.split("");
  const boundary = chars.map((char, i) => needle[i - 1] !== "*" && /[a-z0-9]/.test(char));
  const loose = !pathQuery && required === needle && needle.length >= 3;
  const parts = pathQuery || required !== needle ? needle.match(/[^ */]+|\//g) ?? [] : [];
  const leafFirst = pathQuery ? required[required.lastIndexOf("/") + 1] : "";
  const retry = parts.length > 1 && parts.some(part => part.length > 1);
  return (rel: string, directory: boolean) => {
    const path = rel.toLowerCase();
    if (path.length < required.length || !path.includes(required[required.length - 1])) return 0;
    if (leafFirst && !path.includes(leafFirst)) return 0;
    const start = path.lastIndexOf("/") + 1;
    let value = 0;
    if (path === needle && (!directory || pathQuery)) value = 500000;
    else if (path.startsWith(needle, start)) value = 400000;
    else if (path.startsWith(needle)) value = 300000;
    else if (path.includes(needle, start)) value = 200000;
    else {
      // 仅宽松缩写需要额外验证字符顺序，路径和多词由下方扫描直接判定。
      if (loose && !matchesParts(path, chars)) return 0;
      if (!pathQuery && path.includes(required[0], start)) value = abbreviationScore(rel, path, needle, boundary, start);
      if (value) value += 100000;
      else if (path.includes(needle)) value = 10000;
      else if (start || pathQuery) value = abbreviationScore(rel, path, needle, boundary, 0);
      // 保留 cfg → config 这类非词首缩写作为末位候选。
      if (!value && (loose || (retry && matchesParts(path, parts, rel)))) value = 0.5;
    }
    return value > 0 ? value + (directory === pathQuery ? 0.25 : 0) : 0;
  };
}

/**
 * 中文说明：插入到 topK 列表（按 score 降序，次级按 rel 长度升序）。
 */
function insertTopK(list: RankedRel[], item: RankedRel, limit: number): void {
  if (limit <= 0) return;
  if (list.length >= limit) {
    const worst = list[list.length - 1];
    if (compareRank(item, worst) >= 0) return;
  }
  let i = 0;
  while (i < list.length && compareRank(list[i], item) <= 0) i++;
  list.splice(i, 0, item);
  if (list.length > limit) list.pop();
}

/**
 * 中文说明：排序比较器（返回 <0 表示 a 更靠前）。
 */
function compareRank(a: RankedRel, b: RankedRel): number {
  if (a.score !== b.score) return b.score - a.score; // score 降序
  const la = a.rel.length;
  const lb = b.rel.length;
  if (la !== lb) return la - lb; // 更短优先
  return a.rel.localeCompare(b.rel);
}

