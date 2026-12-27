// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { quoteShArg } from "../codex/config";
import { execInWslAsync } from "../wsl";

/** 只让新进程展开登录变量，避免误用启动脚本里未导出的局部变量。 */
export function buildWslLoginProbe(script: string): string {
  // HOME 丢失时不能把默认登录目录推到文件系统根目录。
  return "/bin/sh -c " + quoteShArg('[ -n "${HOME:-}" ] || exit 1\n' + script);
}

/** 目录、密钥和用量查询与登录命令使用相同的变量继承规则。 */
export function probeWslLogin(distro: string | undefined, script: string) {
  return execInWslAsync(distro, buildWslLoginProbe(script), { timeoutMs: 5000 });
}
