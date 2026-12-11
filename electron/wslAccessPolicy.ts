// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { AppSettings } from "./settings";

/** WSL 共享路径的文件访问也可能唤醒发行版。 */
export function isWslSharePath(value?: string): boolean {
  return typeof value === "string" && /^[\\/]{2}(?:\?[/\\]UNC[/\\])?wsl(?:\.localhost|\$)(?:[/\\]|$)/i.test(value.trim());
}

/** 只有明确启用启动时更新，才在后台发现 WSL 历史目录。 */
export function shouldDiscoverWslRoots(settings: Partial<AppSettings>): boolean {
  return settings.history?.includeWslRoots ?? (settings.wsl?.autoStartPolicy === "eager");
}
