// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import path from "node:path";
import { toFsPathAbs } from "../pathKey";

/**
 * 将任意路径归一化为仓库内相对路径，统一使用 `/` 分隔符。
 */
export function toRepoRelativePath(repoRoot: string, rawPath: string): string {
  const repoAbs = toFsPathAbs(repoRoot);
  const targetAbs = toFsPathAbs(rawPath);
  const rel = path.relative(repoAbs, targetAbs).replace(/\\/g, "/");
  if (!rel || rel === ".") return "";
  if (rel.startsWith("../") || rel === "..") return rawPath.replace(/\\/g, "/");
  return rel;
}

/**
 * 将输入路径转换为仓库相对路径；写操作可保留文件名中的原始空格。
 */
export function normalizeRepoPaths(repoRoot: string, pathsInput: any, preserveFileName = false): string[] {
  const arr = Array.isArray(pathsInput) ? pathsInput : [];
  const out = new Set<string>();
  for (const raw of arr) {
    const rawPath = String(raw || "");
    const value = preserveFileName ? rawPath : rawPath.trim();
    if (!value || value.includes("\0")) continue;
    if (preserveFileName) {
      const relative = path.isAbsolute(value) ? path.relative(repoRoot, value) : value;
      const clean = path.posix.normalize(process.platform === "win32" ? relative.replace(/\\/g, "/") : relative).replace(/\/$/, "");
      if (clean && clean !== "." && clean !== ".." && !clean.startsWith("../") && !path.isAbsolute(clean)) out.add(clean);
      continue;
    }
    const rel = path.isAbsolute(value) ? toRepoRelativePath(repoRoot, value) : value.replace(/\\/g, "/");
    const clean = rel.replace(/^\.\//, "").replace(/\\/g, "/");
    if (clean) out.add(clean);
  }
  return [...out];
}
