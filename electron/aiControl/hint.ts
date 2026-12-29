// SPDX-License-Identifier: Apache-2.0

/** 给出可直接执行的常用命令，复杂参数按需查询。 */
export function controlHint(windows: boolean, terminal?: string, provider?: string, brief = false): string {
  // Claude 的 Bash 工具与启动 Claude 的 PowerShell 使用不同的环境变量语法。
  const run = !windows ? 'node "$CFCTL"' : terminal === "cmd" ? "CFCTL env executable"
    : provider === "claude" ? 'in Bash use "$CFCTL"' : terminal === "wsl" ? '"$CFCTL"' : "& $env:CFCTL";
  const guide = "CodexFlow instance hosting this chat: " + run + " <command>. Never chain calls. help [command]. Report unsupported/denied CodexFlow commands without bypassing them."
    + " New AI tab: session [provider]. History: help resume. Worktrees: workspace [count] [provider], remark, setup (保留项/初始化/重置后), build/run (settings, save:true)."
    + " send, tabs if unclear. 2号/#2=tabNumber 2, 从左数第二个=index 2. Reuse tabId for 刚才那个, never substitute. Relay verbatim."
    + " Never resend queued/submitted. Set onComplete=reply only if asked for the answer, then end turn. Steer: send timing=now without events (reply? help send first).";
  if (brief) return guide;
  return guide + " When drafting for another tab: current step only, no IDs/headers/progress. session JSON: provider,task,model?,effort?,speed? only if asked. status/models/terminal(admin), delete/reset/merge, rename/close/interrupt, latest/watch/answer/cancel.";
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
