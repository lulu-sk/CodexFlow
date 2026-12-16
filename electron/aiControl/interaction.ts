// SPDX-License-Identifier: Apache-2.0
import type { Answer, InputKind } from "./protocol";

type ClaudeQuestion = { question: string; multiSelect?: boolean; options: { label: string; description?: string }[] };
export type Interaction = { kind: InputKind; prompt: string; questions?: ClaudeQuestion[] };

/** 钩子只转发主会话当前的题目或一次授权请求，拒绝截断后无法核实的内容。 */
export function claudeInput(raw: string): Interaction | undefined {
  if (typeof raw !== "string" || raw.length > 8192) return;
  const { event, tool, input } = JSON.parse(raw);
  if (!input || typeof input !== "object" || !tool || typeof tool !== "string") return;
  if (event === "PermissionRequest" && tool !== "AskUserQuestion")
    return { kind: "approval", prompt: JSON.stringify({ tool, input }) };
  const questions: ClaudeQuestion[] = input.questions;
  if (event !== "PreToolUse" || tool !== "AskUserQuestion" || !Array.isArray(questions) || !questions.length || questions.length > 8
    || new Set(questions.map(q => q?.question)).size !== questions.length) return;
  for (const q of questions) {
    if (!q || typeof q.question !== "string" || !q.question || "isSecret" in q || "is_secret" in q
      || !Array.isArray(q.options) || !q.options.length || q.options.some(o => !o || typeof o.label !== "string" || !o.label)) return;
  }
  return { kind: "question", prompt: JSON.stringify({ questions }), questions };
}

/** 只允许本次操作，禁止改写工具参数或增设持久权限。 */
export function claudeDecision(input: Interaction, answer: Answer) {
  if (input.kind === "approval" && answer.decision)
    return { hookEventName: "PermissionRequest", decision: { behavior: answer.decision } };
  const questions = input.questions;
  if (!questions || !answer.answers || questions.length !== answer.answers.length) return;
  const answers: Record<string, string> = Object.create(null);
  for (const [i, q] of questions.entries()) {
    const value = answer.answers[i];
    if (Array.isArray(value)) {
      if (!q.multiSelect || value.some(label => !q.options.some(o => o.label === label))) return;
      answers[q.question] = value.join(", ");
    } else answers[q.question] = value;
  }
  return { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { questions, answers } };
}
