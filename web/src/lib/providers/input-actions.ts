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

/** Codex 的技能名可以包含空格和大写字母，后续引用和斜杠命令优先。 */
export function inputTrigger(left: string, provider?: string) {
  const ref = left.match(/(?:^|[\s\p{Ps}，。！？、])@(?!\s)([^@\r\n]*)$/u)?.[1];
  if (ref != null && !/[\s\p{Ps}，。！？、](?:\$|\/[\p{L}\p{N}\p{M}.:_-]*$)/u.test(ref)) {
    const directory = ref.startsWith("/");
    return { page: directory ? "files" : "ref", directory, query: directory ? ref.slice(1) : ref,
      start: left.length - ref.length - 1, end: left.length } as const;
  }
  if (provider === "codex") {
    const query = left.match(/(?:^|[\s\p{Ps}，。！？、])\$(?!\s)([^$\r\n]*)$/u)?.[1];
    const amount = /^[.,．，]?\p{Nd}[\p{Nd}.,．，]*\s*(?:$|\p{Pe})/u;
    if (query != null && !amount.test(query) && !/[\s\p{Ps}，。！？、](?:@(?!\s)|\/[\p{L}\p{N}\p{M}.:_/\\ -]*$)/u.test(query))
      return { page: "skills", directory: false, query, start: left.length - query.length - 1, end: left.length } as const;
  }
  const match = left.match(/(?:^|[\s\p{Ps}，。！？、])([$/])([^\s@$]*)$/u);
  if (!match) return;
  const [, marker, value] = match;
  if (marker === "$" && (provider === "codex" || /^(?:[\d{(]|[A-Z_]+$)/.test(value))) return;
  // 插件和命令子目录使用冒号分隔，普通文件路径仍不触发菜单。
  if (marker === "/" && value && !/^[\p{L}\p{N}_-]+(?::[\p{L}\p{N}_-]*)*$/u.test(value)) return;
  return { page: marker === "$" ? "skills" : "actions", directory: false, query: value,
    start: left.length - value.length - 1, end: left.length } as const;
}
