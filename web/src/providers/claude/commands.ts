// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { AppSettings } from "@/types/host";
import { bashSingleQuote, buildCmdCall, buildPowerShellCall, isCmdTerminal, isWindowsLikeTerminal, splitCommandLineToArgv } from "@/lib/shell";

type TerminalMode = NonNullable<AppSettings["terminal"]>;

/**
 * 解析 Claude Code 的启动命令（为空则回退为 `claude`）。
 */
export function resolveClaudeStartupCmd(cmd: string | null | undefined): string {
  const v = String(cmd || "").trim();
  return v.length > 0 ? v : "claude";
}

/**
 * 构造 Claude 的“继续对话”启动命令：
 * - 仅缺少会话编号时使用 `--continue`，运行中崩溃不能切到最近的其他会话。
 * - 适配 WSL（bash）、PowerShell 与 CMD 执行环境
 */
export function buildClaudeResumeStartupCmd(args: {
  cmd: string | null | undefined;
  terminalMode: TerminalMode;
  sessionId: string | null | undefined;
}): string {
  const baseCmdRaw = resolveClaudeStartupCmd(args.cmd);
  const sessionId = String(args.sessionId || "").trim();
  if (isWindowsLikeTerminal(args.terminalMode)) {
    const baseArgv = splitCommandLineToArgv(baseCmdRaw);
    const base = baseArgv.length > 0 ? baseArgv : ["claude"];
    const buildCall = isCmdTerminal(args.terminalMode) ? buildCmdCall : buildPowerShellCall;
    return buildCall([...base, ...(sessionId ? ["--resume", sessionId] : ["--continue"])]);
  }
  return sessionId ? `${baseCmdRaw} --resume ${bashSingleQuote(sessionId)}` : `${baseCmdRaw} --continue`;
}
