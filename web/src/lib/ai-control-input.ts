// SPDX-License-Identifier: Apache-2.0
import type { Answer, InputKind } from "../../../electron/aiControl/protocol";
import type { TerminalProgramStatus } from "./terminal-program-status";

/** 只按引擎的原生事件类型分类，标题和工具内容不能互相冒充。 */
export function controlAttentionKind(provider: string, preview: string, hook?: string, kind?: InputKind): InputKind | undefined {
  if (provider === "gemini") {
    if (kind) return kind;
    if (/^Gemini CLI needs your attention\s*\|\s*Answer requested by agent(?:\s*\||$)/i.test(preview)) return "question";
    if (hook === "Notification" || /^Gemini CLI needs your attention\s*\|/i.test(preview)) return "approval";
  }
  if (provider === "claude") return kind;
  if (provider === "grok") {
    if (hook === "notification") return "approval";
    if (hook === "pre_tool_use" || hook === "pretooluse") return "question";
  }
  if (provider === "codex") return /^(approval requested|codex wants to edit)/i.test(preview) ? "approval" : "question";
}

/** 只截取 Codex 明确报告阻塞、且末尾有完整原生菜单的题面，不发送终端历史。 */
export function codexInput(status: TerminalProgramStatus | null, lines: string[]) {
  if (status?.state !== "blocked" || status.app !== "codex" || status.id) return;
  const kind = status.kind === "permission" ? "approval" : status.kind;
  if (kind !== "question" && kind !== "approval") return;
  const header = kind === "question" ? /^Question \d+\/\d+ \(\d+ unanswered\)$/ : /^Would you like to run the following command\?$/;
  const footer = kind === "question" ? /^tab to add notes \| enter to submit (?:answer|all) \| (?:←\/→ to navigate questions \| )?esc to interrupt$/
    : /^Press enter to confirm or esc to cancel$/;
  let start = lines.length - 1;
  while (start >= 0 && !header.test(lines[start].trim())) start--;
  if (start < 0) return;
  const prompt = lines.slice(start).map(line => line.trimEnd()).join("\n").trim();
  const rows = prompt.split("\n");
  if (!footer.test(rows[rows.length - 1].trim()) || prompt.length > 8192 || /[\x00-\x09\x0b-\x1f\u202a-\u202e\u2066-\u2069]/.test(prompt)) return;
  if (rows.filter(line => /^\s*› \d\. /.test(line)).length !== 1) return;
  const options = [...prompt.matchAll(/^ *(?:› )?(\d)\. (.+)$/gm)];
  if (options.length < 2 || options.some((m, i) => Number(m[1]) !== i + 1)) return;
  if (kind === "approval" && (!/^Yes, proceed \(y\)$/.test(options[0][2]) || !/^No, .*\(esc\)$/.test(options[options.length - 1][2])
    || !/^ *\$ .+/m.test(prompt) || /(?:…|\.\.\.)/.test(prompt))) return;
  return { kind, prompt } as const;
}

/** Gemini 单题的数字会直接提交。只接受完整菜单，排除滚动、多选、填空及自定义选项。 */
export function geminiInput(lines: string[]) {
  const rows = lines.map(line => line.trim()).filter(Boolean);
  if (rows[rows.length - 1]?.includes("/model")) rows.pop();
  if (!/^╰─+╯$/.test(rows.pop() ?? "")) return;
  let start = rows.length - 1;
  while (start >= 0 && !/^│\s*Answer Questions\s*│$/.test(rows[start])) start--;
  if (start < 1 || !/^╭─+╮$/.test(rows[start - 1])) return;
  const body = rows.slice(start + 1);
  if (!body.every(line => /^│[^│]*│$/.test(line))) return;
  const menu = body.map(line => line.slice(1, -1).trim()).filter(Boolean);
  if (menu.pop() !== "Enter to select · ↑/↓ to navigate · Esc to cancel") return;
  const other = /^([3-9])\.\s+Enter a custom value$/.exec(menu.pop() ?? "");
  if (!other || !menu[0] || !/^●\s*1\.\s/.test(menu[1] ?? "")) return;
  const prompt = menu.join("\n");
  if (prompt.length > 8192 || /[▲▼…\x00-\x09\x0b-\x1f\u202a-\u202e\u2066-\u2069]|\.\.\.|Select all that apply/.test(prompt)) return;
  const options = menu.filter(line => /^(?:●\s*)?\d+\./.test(line));
  if (options.length !== Number(other[1]) - 1 || options.some((line, i) => !line.replace(/^●\s*/, "").startsWith((i + 1) + ". "))) return;
  return { kind: "question", prompt: prompt.replace(/^●\s*/m, "").replace(/^(\d)\. +/gm, "$1. ") } as const;
}

/** 只提交单个数字或一次允许、拒绝。禁止透传文本、组合键和永久授权。 */
export function menuAnswerKey(kind: InputKind, prompt: string, answer: Answer) {
  if (kind === "approval") return answer.decision === "allow" ? "y" : answer.decision === "deny" ? "\x1b" : undefined;
  const choice = answer.choice;
  if (!choice || !Number.isInteger(choice) || choice < 1 || choice > 9) return;
  if (prompt.split("\n").some(line => line.trim().replace(/^› /, "").startsWith(choice + ". "))) return String(choice);
}
