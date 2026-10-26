// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import path from "node:path";
import { app } from "electron";
import { readStoredJson, writeStoredJson } from "./jsonFileStore";

export type DirTreeStore = {
  version: 1;
  /** 项目编号对应的稳定目录键，用于重新扫描后的编号迁移。 */
  projectPathById?: Record<string, string>;
  /** 根级节点顺序（存 projectId）。 */
  rootOrder: string[];
  /** 子 -> 父（仅允许一层子级；父为空/缺失则视为根）。 */
  parentById: Record<string, string>;
  /** 父 -> 子顺序（父为 projectId）。 */
  childOrderByParent: Record<string, string[]>;
  /** 节点展开状态（父节点用；子节点也可存但可能无效）。 */
  expandedById: Record<string, boolean>;
  /** 节点备注名（仅 UI 展示，不改真实目录名）。 */
  labelById: Record<string, string>;
};

/**
 * 获取目录树存储文件路径（位于 userData，避免写入仓库）。
 */
function getStorePath(): string {
  const dir = app.getPath("userData");
  return path.join(dir, "dir-tree.json");
}

/**
 * 从磁盘读取目录树；读取或解析失败时交由调用方处理，避免空结构覆盖原数据。
 */
export function loadDirTreeStore(): DirTreeStore {
  const parsed = readStoredJson(getStorePath(), {}) as Partial<DirTreeStore>;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || (parsed.version != null && parsed.version !== 1)) throw new Error("目录树数据格式或版本无效");
  return {
    ...parsed,
    version: 1,
    projectPathById: parsed.projectPathById && typeof parsed.projectPathById === "object" ? parsed.projectPathById : {},
    rootOrder: Array.isArray((parsed as any)?.rootOrder) ? ((parsed as any).rootOrder as any[]).map((x) => String(x || "")).filter(Boolean) : [],
    parentById: (parsed as any)?.parentById && typeof (parsed as any).parentById === "object" ? ((parsed as any).parentById as any) : {},
    childOrderByParent: (parsed as any)?.childOrderByParent && typeof (parsed as any).childOrderByParent === "object" ? ((parsed as any).childOrderByParent as any) : {},
    expandedById: (parsed as any)?.expandedById && typeof (parsed as any).expandedById === "object" ? ((parsed as any).expandedById as any) : {},
    labelById: (parsed as any)?.labelById && typeof (parsed as any).labelById === "object" ? ((parsed as any).labelById as any) : {},
  };
}

/**
 * 原子替换目录树，失败时保留原文件并交由调用方报告错误。
 */
export function saveDirTreeStore(next: DirTreeStore): void {
  writeStoredJson(getStorePath(), next);
}

