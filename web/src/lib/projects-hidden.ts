// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/**
 * 项目隐藏相关的本地持久化（仅渲染层使用）。
 *
 * 说明：
 * - hiddenProjectIds：兼容旧版的隐藏项目编号数组
 * - hiddenProjects：包含稳定目录键的隐藏记录
 * - showHiddenProjects：项目列表是否展示隐藏项目（"1"/"0"）
 */

import { projectPathKey } from "./project-identity";

const HIDDEN_PROJECT_IDS_STORAGE_KEY = "codexflow.hiddenProjectIds";
const HIDDEN_PROJECT_ENTRIES_STORAGE_KEY = "codexflow.hiddenProjects";
const SHOW_HIDDEN_PROJECTS_STORAGE_KEY = "codexflow.showHiddenProjects";
let hiddenProjectsReadFailed = false;

export type HiddenProjectEntry = { id: string; pathKey?: string };
type HiddenProjectTarget = { id: string; winPath?: string; wslPath?: string };

/**
 * 安全获取 localStorage（在某些环境/隐私模式下可能抛异常）。
 */
function getLocalStorageSafe(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * 清洗隐藏记录，兼容旧版编号数组，并保留暂时未被扫描到的项目。
 */
function normalizeHiddenProjects(input: unknown): HiddenProjectEntry[] {
  if (!Array.isArray(input)) return [];
  const out: HiddenProjectEntry[] = [];
  const seen = new Set<string>();
  for (const it of input) {
    const id = typeof it === "string" ? it.trim() : typeof it?.id === "string" ? it.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const pathKey = typeof it?.pathKey === "string" ? it.pathKey.trim() : "";
    out.push(pathKey ? { id, pathKey } : { id });
  }
  return out;
}

/** 按编号或稳定目录识别隐藏项目，项目改名不会影响匹配。 */
export function createHiddenProjectMatcher(entries: readonly HiddenProjectEntry[]): (project: HiddenProjectTarget) => boolean {
  const ids = new Set(entries.map((entry) => entry.id));
  const paths = new Set(entries.map((entry) => entry.pathKey).filter(Boolean));
  return (project) => ids.has(project.id) || paths.has(projectPathKey(project));
}

/** 为旧编号补存目录，并在重新发现同一目录时更新编号；缺项时保留原记录。 */
export function reconcileHiddenProjects(entries: HiddenProjectEntry[], projects: readonly HiddenProjectTarget[]): HiddenProjectEntry[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const byPath = new Map(projects.map((project) => [projectPathKey(project), project]));
  let changed = false;
  const next = entries.map((entry) => {
    const project = byId.get(entry.id) || (entry.pathKey ? byPath.get(entry.pathKey) : undefined);
    if (!project) return entry;
    const pathKey = projectPathKey(project) || entry.pathKey;
    if (entry.id === project.id && entry.pathKey === pathKey) return entry;
    changed = true;
    return pathKey ? { id: project.id, pathKey } : { id: project.id };
  });
  return changed ? normalizeHiddenProjects(next) : entries;
}

/** 隐藏或取消隐藏时同步处理目录别名，避免编号变化后无法取消隐藏。 */
export function applyHiddenProjectChange(entries: readonly HiddenProjectEntry[], project: HiddenProjectTarget, hidden: boolean): HiddenProjectEntry[] {
  const pathKey = projectPathKey(project);
  const rest = entries.filter((entry) => entry.id !== project.id && (!pathKey || entry.pathKey !== pathKey));
  return hidden ? [...rest, pathKey ? { id: project.id, pathKey } : { id: project.id }] : rest;
}

/**
 * 读取隐藏项目记录。
 */
export function loadHiddenProjects(): HiddenProjectEntry[] {
  hiddenProjectsReadFailed = false;
  const ls = getLocalStorageSafe();
  if (!ls) { hiddenProjectsReadFailed = true; return []; }
  try {
    const raw = ls.getItem(HIDDEN_PROJECT_IDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!Array.isArray(parsed)) throw new Error("隐藏项目数据格式无效");
    const entries = normalizeHiddenProjects(parsed);
    try {
      const metadataRaw = ls.getItem(HIDDEN_PROJECT_ENTRIES_STORAGE_KEY);
      if (!metadataRaw) return entries;
      const metadata = normalizeHiddenProjects(JSON.parse(metadataRaw.replace(/^\uFEFF/, "")));
      const byId = new Map(metadata.map((entry) => [entry.id, entry]));
      return entries.map((entry) => entry.pathKey ? entry : byId.get(entry.id) || entry);
    } catch {
      return entries;
    }
  } catch (error) {
    hiddenProjectsReadFailed = true;
    console.warn("hidden projects read failed", error);
    return [];
  }
}

/**
 * 写入隐藏项目记录。
 */
export function saveHiddenProjects(entries: readonly HiddenProjectEntry[]): void {
  if (hiddenProjectsReadFailed) return;
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    const normalized = normalizeHiddenProjects(entries);
    ls.setItem(HIDDEN_PROJECT_ENTRIES_STORAGE_KEY, JSON.stringify(normalized));
    // 保留旧版编号数组格式，使旧版本的取消隐藏仍能被识别。
    ls.setItem(HIDDEN_PROJECT_IDS_STORAGE_KEY, JSON.stringify(normalized.map((entry) => entry.id)));
  } catch {}
}

/**
 * 读取“是否展示隐藏项目”开关。
 */
export function loadShowHiddenProjects(): boolean {
  const ls = getLocalStorageSafe();
  if (!ls) return false;
  try {
    const raw = (ls.getItem(SHOW_HIDDEN_PROJECTS_STORAGE_KEY) || "").trim().toLowerCase();
    return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
  } catch {
    return false;
  }
}

/**
 * 写入“是否展示隐藏项目”开关。
 */
export function saveShowHiddenProjects(value: boolean): void {
  const ls = getLocalStorageSafe();
  if (!ls) return;
  try {
    ls.setItem(SHOW_HIDDEN_PROJECTS_STORAGE_KEY, value ? "1" : "0");
  } catch {}
}

