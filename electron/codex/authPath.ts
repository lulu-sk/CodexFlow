// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import os from "node:os";
import path from "node:path";
import { readAuthEnvironment, readNativeUsageEnv } from "../providers/usageAuth";
import type { CodexBridgeOptions } from "./bridge";

export type CodexRuntime = { key: string; options: CodexBridgeOptions };
// WSL 只记录有值的鉴权变量名，空串表示未启用环境鉴权。
export type CodexAuthPath = { authJsonPath: string; wslAuth?: string };
export type CodexActionRuntime = CodexRuntime & CodexAuthPath & { runtimeId: string };

/** 按引擎环境定位认证文件，兼容自定义主目录和默认 WSL 发行版。 */
export async function resolveCodexAuthJsonPathAsync(runtime: CodexRuntime, nativeEnv?: NodeJS.ProcessEnv): Promise<({ ok: true } & CodexAuthPath) | { ok: false; error: string }> {
  try {
    const mode = runtime?.options?.mode ?? "native";
    if (mode === "wsl" && os.platform() === "win32") {
      const distro = String(runtime?.options?.wslDistro || "").trim();
      const { guard } = await readAuthEnvironment("codex", { terminal: "wsl", distro: distro || undefined }, true);
      if (!guard) return { ok: false, error: "无法定位 WSL 的 CODEX_HOME" };
      return { ok: true, authJsonPath: path.join(guard.home, "auth.json"), wslAuth: guard.present.join("\n") };
    }
    const codexHome = (await readNativeUsageEnv(true, nativeEnv))("CODEX_HOME") || path.join(os.homedir(), ".codex");
    if (!path.isAbsolute(codexHome)) return { ok: false, error: "无法定位 CODEX_HOME" };
    return { ok: true, authJsonPath: path.join(codexHome, "auth.json") };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}
