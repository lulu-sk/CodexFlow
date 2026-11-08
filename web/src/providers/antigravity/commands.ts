// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { AppSettings } from "@/types/host";
import { bashSingleQuote, buildCmdCall, buildPowerShellCall, isCmdTerminal, isWindowsLikeTerminal, splitCommandLineToArgv } from "@/lib/shell";

type TerminalMode = NonNullable<AppSettings["terminal"]>;

/**
 * 解析 Antigravity CLI 的启动命令（为空则回退为 `agy`）。
 */
export function resolveAntigravityStartupCmd(cmd: string | null | undefined): string {
  const v = String(cmd || "").trim();
  return v.length > 0 ? v : "agy";
}

/**
 * 会话存放在私有 gemini_dir（如 cc-switch 的 `~/.cc-switch/agy/<id>`）时返回该目录；默认的 `~/.gemini` 返回空串。
 */
export function resolveAntigravityGeminiDir(filePath: string | null | undefined): string {
  const match = String(filePath || "").match(/^(.*?)[\\/]antigravity-cli[\\/](?:conversations|brain)[\\/]/i);
  if (!match || /[\\/]\.gemini$/i.test(match[1])) return "";
  return match[1];
}

/**
 * 构造 Antigravity CLI 的“继续对话”启动命令。
 */
export function buildAntigravityResumeStartupCmd(args: {
  cmd: string | null | undefined;
  terminalMode: TerminalMode;
  conversationId: string | null | undefined;
  /** 会话文件路径；位于私有 gemini_dir 时需要带上 `--gemini_dir` 才能找到会话。 */
  filePath?: string | null;
}): string {
  const baseCmdRaw = resolveAntigravityStartupCmd(args.cmd);
  const conversationId = String(args.conversationId || "").trim();
  if (!conversationId) return baseCmdRaw;
  // 私有目录目前只来自 Windows 侧的 cc-switch，WSL 终端无法直接使用这类路径。
  const geminiDir = isWindowsLikeTerminal(args.terminalMode) ? resolveAntigravityGeminiDir(args.filePath) : "";
  const resumeArgs = [...(geminiDir ? [`--gemini_dir=${geminiDir}`] : []), "--conversation", conversationId];

  if (isCmdTerminal(args.terminalMode)) {
    const baseArgv = splitCommandLineToArgv(baseCmdRaw);
    const base = baseArgv.length > 0 ? baseArgv : ["agy"];
    return buildCmdCall([...base, ...resumeArgs]);
  }

  if (isWindowsLikeTerminal(args.terminalMode)) {
    const baseArgv = splitCommandLineToArgv(baseCmdRaw);
    const base = baseArgv.length > 0 ? baseArgv : ["agy"];
    return buildPowerShellCall([...base, ...resumeArgs]);
  }

  return `${baseCmdRaw} --conversation ${bashSingleQuote(conversationId)}`;
}
