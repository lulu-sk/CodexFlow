// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { normalizePathScopeKey } from "./path-scope";

/** 生成稳定目录键，兼容盘符与挂载路径，并区分不同 WSL 发行版。 */
export function projectPathKey(project: { winPath?: string; wslPath?: string }): string {
  const winPath = String(project.winPath || "").trim().replace(/\\/g, "/");
  if (/^\/\/(?:wsl\.localhost|wsl\$)\//i.test(winPath))
    return winPath.replace(/^\/\/(?:wsl\.localhost|wsl\$)\//i, "//wsl/").replace(/\/+$/, "").toLowerCase();
  return normalizePathScopeKey(winPath || project.wslPath || "");
}
