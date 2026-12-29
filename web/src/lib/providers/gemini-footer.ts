// SPDX-License-Identifier: Apache-2.0

/** 失焦时核对自动路由或带连字符的模型编号，兼容自定义模型。 */
export function isGeminiFooterModel(value?: string) {
  return /^(?:auto(?: \([^)\r\n]+\))?|[\w.]+-[\w.-]+)$/i.test(value ?? "");
}

/** Vim 占位符前有三个空格，普通输入的同名文字只有一个。 */
export function geminiPromptMode(line: string) {
  if (/^\s*[>*]\s*Type your message or @path\/to\/file\s*$/.test(line)) return "default";
  if (/^\s*[>*]   Press 'Esc' for NORMAL mode\.\s*$/.test(line)) return "INSERT";
  if (/^\s*[>*]   Press 'i' for INSERT mode\.\s*$/.test(line)) return "NORMAL";
}

/** 提示和页脚必须指向同一输入模式。Vim 普通模式的按键会执行命令。 */
export function isGeminiEmptyPrompt(line: string, vim = "default") {
  return vim !== "NORMAL" && geminiPromptMode(line) === vim;
}

/** 旧版沙箱和模型表头之间只有一个空格，目录标题内部的空格不能拆开。 */
export function geminiFooterColumns(heading: string) {
  const columns = heading.trim().split(/\s{2,}/).flatMap(column => column === "sandbox /model" ? ["sandbox", "/model"] : [column]);
  return new Set(columns).size === columns.length ? columns : [];
}

/** Gemini 可以重排列，窄屏会用省略号代替放不下的列。只按同列读取状态。 */
export function geminiFooter(heading = "", value = "") {
  const columns = geminiFooterColumns(heading);
  const values = value.trim().replace(/\s{2,}…$/, "").split(/\s{2,}/);
  // Vim 状态在最左侧独占一列，没有表头。去掉后仍须逐列对应。
  const vim = values[0] === "[INSERT]" ? "INSERT" : values[0] === "[NORMAL]" ? "NORMAL" : undefined;
  if (vim) values.shift();
  if (!columns.length || columns.length !== values.length) return;
  const model = values[columns.indexOf("/model")];
  const sandbox = values[columns.indexOf("sandbox")];
  const compact = /\s{2,}…$/.test(value.trim()) && /^workspace(?: \(\/directory\))?$/.test(columns[0])
    && columns.length > 1 && columns.slice(1).every(column => ["branch", "sandbox", "context", "/model"].includes(column))
    && (!model || isGeminiFooterModel(model))
    && (!sandbox || /^(?:no sandbox|current process|all tools|untrusted)$/.test(sandbox));
  return { model, sandbox, compact, vim } as const;
}
