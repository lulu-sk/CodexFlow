// SPDX-License-Identifier: Apache-2.0

/** 给出可直接执行的常用命令，复杂参数按需查询。 */
export function controlHint(windows: boolean, terminal?: string, provider?: string): string {
  // Claude 的 Bash 工具与启动 Claude 的 PowerShell 使用不同的环境变量语法。
  const run = !windows ? 'node "$CFCTL"' : terminal === "cmd" ? "the CFCTL env executable"
    : provider === "claude" ? 'in Bash use "$CFCTL"' : terminal === "wsl" ? '"$CFCTL"' : "& $env:CFCTL";
  return "Default to CodexFlow in-app sessions/tabs, workspaces/worktrees, messaging, events, admin terminals and build/run settings unless explicitly external."
    + " No probes. Empty chat: " + run + " session claude (omit or replace claude). With task: session with one JSON argument (provider,task,optional model,effort)."
    + " Existing: 2号 or #2 means tabNumber=2 across project windows. Use index only for explicit positions like 从左数第二个."
    + " Check tabs, then send (JSON tabId,text). 刚才那个/刚新开的 means the same existing chat. Reuse tabId for follow-ups. If gone, report it. Never substitute another tab. Clarify only if ambiguous."
    + " Relay only the exact message. Delegate only the current step. Use names or tab numbers, never adding IDs, headers or progress."
    + " Corrections/context: send timing=now (native Enter, may queue). Known follow-up after completion: session WITHOUT onComplete, then immediately send timing=idle (default, waits automatically) with onComplete=reply for the final answer only."
    + " If you need an answer to decide the next step, include onComplete=reply on that step and end your turn to receive it. Omit it for onward delivery. Never just promise to wait or resend queued/submitted messages."
    + " For worktree retained files (保留项), initialization commands and reset settings use setup directly. Run help setup for edits (add appends paths)."
    + " Other commands: workspace [count] [provider], tabs, status, help [command]. ok confirms creation.";
}

/** 在直接启动命令的程序名后插入静态参数，避免拼到初始任务或恢复参数内。 */
export function withControlHint(command: string, provider: string, windows: boolean, terminal?: string, hooks = !!terminal): string {
  // 保留提示里的变量名给 AI 使用，避免启动时就展开成本机路径。
  const quote = windows && terminal === "cmd" ? '"' : "'";
  const hint = quote + (provider === "codex" ? "developer_instructions=" : "") + controlHint(windows, terminal, provider) + quote;
  if (provider === "claude") {
    const client = !windows || terminal === "wsl" ? "$CFCTL" : terminal === "cmd" ? "%CFCTL%" : "$env:CFCTL";
    const settings = hooks && !command.includes("--settings") ? ' --settings "' + client + '.json"' : "";
    return command.replace(/^(?:&\s+)?['"]?claude['"]?(?=\s|$)/, "$& --append-system-prompt " + hint + settings);
  }
  if (provider === "grok") return command.replace(/^(?:&\s+)?['"]?grok['"]?(?=\s|$)/, "$& --rules " + hint);
  if (provider === "codex" && !command.includes("developer_instructions="))
    return command.replace(/^(?:[^\n]*?RUST_LOG[^\n]*?\s+)?(?:&\s+)?['"]?codex['"]?(?=\s|$)/, "$& -c " + hint);
  return command;
}
