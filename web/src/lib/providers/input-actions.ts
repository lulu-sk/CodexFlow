// SPDX-License-Identifier: Apache-2.0
import type { BuiltInAgentProviderId } from "./ids";

/** 仅允许当前引擎的原生命令，菜单和终端共用此表。 */
export function sessionCommands(provider: BuiltInAgentProviderId) {
  return {
    plan: "/plan",
    status: provider === "codex" ? "/status" : provider === "gemini" ? "/stats" : "/context",
    compact: provider === "gemini" ? "/compress" : "/compact",
    mcp: provider === "grok" ? "/mcps" : "/mcp",
    manage: "/skills",
  };
}

/** 会话命令回车后可能打开交互菜单，正文发送前还需检查输入框。 */
export function isSessionCommand(provider: BuiltInAgentProviderId, command: string) {
  return Object.values(sessionCommands(provider)).includes(command);
}

/** 只匹配独立词首，保留邮件、路径、金额和变量。 */
export function inputTrigger(left: string) {
  const match = left.match(/(?:^|[\s，。！？（、])([@$/])([^\s@$]*)$/u);
  if (!match) return;
  const [, marker, value] = match;
  if (marker === "$" && /^(?:[\d{(]|[A-Z_]+$)/.test(value)) return;
  // 插件和命令子目录使用冒号分隔，普通文件路径仍不触发菜单。
  if (marker === "/" && value && !/^[\p{L}\p{N}_-]+(?::[\p{L}\p{N}_-]*)*$/u.test(value)) return;
  const directory = marker === "@" && value.startsWith("/");
  const page = directory ? "files" : marker === "@" ? "ref" : marker === "$" ? "skills" : "actions";
  return { page, directory, query: directory ? value.slice(1) : value, start: left.length - value.length - 1, end: left.length } as const;
}
