// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { stripAnsiForCodexErrorScan } from "./codex-cli-error-classifier";
import type { TerminalProgramStatus } from "./terminal-program-status";

const IDLE_CONFIRM_MS = 2500;
const COMPOSER_PATTERN = /^\s*[❯>]\s?.*$/u;
const FOOTER_PATTERN = /bypass permissions on|accept edits on|plan mode on/iu;

/** 上方动画和页脚可能同时截断，任何取消或关闭提示都优先按菜单处理。 */
export function claudeTruncatedEscape(text: string) {
  let found = false;
  // 只读独立快捷键，动画里的任务名称也可能以 Esc key… 结尾。
  for (const [, hint] of text.matchAll(/(?:^|[·(])[ \t]*(esc(?: [a-z]*){0,2}…)/gim)) {
    if (!"esc to interrupt".startsWith(hint.slice(0, -1).toLowerCase())) return "menu";
    found = true;
  }
  if (found) return "possible-interrupt";
}

/** 后台任务会替换快捷键。只认原生导航，明确插话时也可用中断提示定位输入框。 */
export function isClaudePromptFooter(text: string, duringTurn = false): boolean {
  if (/\? for shortcuts|shift\s*\+\s*tab to cycle/i.test(text)) return true;
  if (duringTurn && (/\besc to interrupt\b/i.test(text) || claudeTruncatedEscape(text) === "possible-interrupt")) return true;
  const nav = /· \d+ [^·\r\n]+ · ([←↓][^·…\r\n]*…?)/.exec(text)?.[1].trimEnd().toLowerCase();
  if (!nav) return false;
  return ["← for agents", "↓ to manage"].some(full => nav === full || nav.startsWith(full + " ")
    || nav.endsWith("…") && full.startsWith(nav.slice(0, -1)));
}

export type ClaudeTurnProbe = {
  idleScreen?: string;
  idleSince?: number;
  interruptRequestedAt?: number;
  submittedAt?: number;
  hookTail?: string;
};

/** 只从实时空闲帧紧邻的原生拦截提示取原因，不保存命令、正文或关联具体回执。 */
export function readClaudeHookRejection(probe: ClaudeTurnProbe, chunk: string): string | undefined {
  const data = (probe.hookTail || "") + chunk;
  const idle = data.lastIndexOf("\x1b]7501;state=idle:app=claude-code\x07");
  probe.hookTail = data.slice(-2048);
  if (idle < 0) return;
  const frame = stripAnsiForCodexErrorScan(data.slice(idle, idle + 2048));
  const blocked = /^\s*∷ UserPromptSubmit operation blocked by hook:\s*\[[^\n]+\]: ([^\n]{1,240})\s+Original prompt:/.exec(frame);
  return blocked?.[1];
}

/** 以官方主任务状态确认本轮结束；等待输入、停止及旧轮状态都不是成功完成。 */
export function inspectClaudeProgramStatus(
  status: TerminalProgramStatus,
  startedAt: number,
  blocked: boolean,
  now = Date.now(),
  interruptRequestedAt?: number,
): { working: boolean; completed: boolean; interrupted: boolean } {
  return {
    working: !blocked && status.state === "working",
    // 仅接受紧跟本轮中断请求、且保持稳定的原生空闲状态。
    interrupted: !blocked && status.state === "idle" && interruptRequestedAt !== undefined
      && interruptRequestedAt >= startedAt && status.receivedAt >= interruptRequestedAt
      && status.receivedAt - interruptRequestedAt <= IDLE_CONFIRM_MS && now - status.receivedAt >= IDLE_CONFIRM_MS,
    completed: !blocked && status.state === "done" && status.receivedAt >= startedAt
      && now - status.receivedAt >= IDLE_CONFIRM_MS,
  };
}

/** 只识别当前输入框和页脚，避免历史回复中的运行字样影响状态。 */
export function readClaudeTurnPhase(screenText: string): "working" | "idle" | "unknown" {
  const lines = screenText.split(/\r?\n/);
  let composerIndex = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (COMPOSER_PATTERN.test(lines[index])) {
      composerIndex = index;
      break;
    }
  }
  if (composerIndex < 0) return "unknown";
  const footer = lines.slice(composerIndex + 1).filter((line) => line.trim());
  // 对话框、缺失页脚或只读历史画面都不能证明完成。
  if (footer.length > 6 || !footer.some((line) => isClaudePromptFooter(line, true) || FOOTER_PATTERN.test(line))
    || footer.some(line => claudeTruncatedEscape(line) === "menu" || /esc to cancel|enter to (?:select|confirm)/iu.test(line))) return "unknown";
  const beforeComposer = lines.slice(Math.max(0, composerIndex - 8), composerIndex).join("\n");
  if (beforeComposer.includes("running UserPromptSubmit hook")) return "unknown";
  if (/esc to interrupt/iu.test(footer.join("\n"))) return "working";
  if (/^\s*[✢✳✶✻✽*·]\s+[^\n]*(?:…|\.\.\.)\s*\(/mu.test(beforeComposer)) return "working";
  return footer.some(claudeTruncatedEscape) ? "unknown" : "idle";
}

/** Stop 只提供候选；终端明确空闲且持续稳定后，才允许结束计时及发送通知。 */
export function inspectClaudeTurnState(
  probe: ClaudeTurnProbe,
  screenText: string,
  hasCompletionCandidate: boolean,
  blocked: boolean,
  now = Date.now(),
): { probe: ClaudeTurnProbe; working: boolean; completed: boolean } {
  const phase = blocked ? "unknown" : readClaudeTurnPhase(screenText);
  if (phase !== "idle" || !hasCompletionCandidate)
    return { probe: {}, working: phase === "working", completed: false };
  const idleScreen = screenText.trim();
  const idleSince = probe.idleScreen === idleScreen ? probe.idleSince ?? now : now;
  return {
    probe: { idleScreen, idleSince },
    working: false,
    completed: now - idleSince >= IDLE_CONFIRM_MS,
  };
}
