// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

export const PROMPT = /^[›»❯>](?=\s|$)/;
const RULE = /^[─━]{3}/;
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}\p{Emoji_Presentation}]/u;

export type InputBox = { rows: string[]; scrolled: boolean; columns: number; prompt?: { row: number; text: string } };

/** 引擎折行会插入换行和缩进，核对时去掉全部空白。 */
export function stripEcho(value: string): string {
  return value.replace(/\s+/g, "");
}

/** Claude 普通输入框按超过三行或 800 字预判折叠，审批框还受窗口高度影响。 */
export function isClaudeLargePaste(text: string): boolean {
  const normalized = text.replace(/\r\n?/g, "\n");
  return normalized.length > 800 || normalized.split("\n").length > 3;
}

/** 只核对新占位符。没有新标记时继续核对正文，行数不符则禁止凭末尾文字放行。 */
export function createClaudeFoldCheck(text: string, before: string) {
  const breaks = text.split(/\r\n|[\r\n]/).length - 1;
  const complete = new RegExp(breaks ? "\\+" + breaks + "lines?\\]$" : "#\\d+\\]$");
  return (echo: string) => {
    const folds = echo.match(/\[Pastedtext#[1-9]\d*(?:\+[1-9]\d*lines?)?\]/g)?.filter(fold => !before.includes(fold));
    if (!folds?.length) return undefined;
    return folds.find(fold => complete.test(fold)) ?? null;
  };
}

/** 汉字、全角符号和表情占两列，组合符号不占列。 */
function cells(row: string): number {
  return Array.from(row.trimEnd().replace(/[\p{M}\u200d]/gu, "")).reduce((sum, char) => sum + (WIDE.test(char) ? 2 : 1), 0);
}

/** 取出 Codex 或 Claude 输入框的可见行，去掉提示符、边线和滚动标记。 */
export function readInputBox(screen: string | string[], text: string, codex = false): InputBox {
  const lines = typeof screen === "string" ? screen.split("\n") : screen;
  let start = lines.length - 1;
  // Codex 把命令开头的 ! 移到提示符位置，普通输入框仍按原提示符识别。
  while (start >= 0 && !PROMPT.test(lines[start]) && !(codex && /^!(?=\s|$)/.test(lines[start]))) start--;
  // 保留正文内部的空格，只去掉提示符和它占用的两列。命令要还原开头的 !。
  const prompt = start < 0 ? undefined : {
    row: start,
    text: (lines[start].startsWith("!") ? "!" : "") + lines[start].slice(2).trimEnd(),
  };
  const rules = lines.flatMap((line, i) => i > start && RULE.test(line) ? [i] : []);
  const end = rules.length ? rules[rules.length - 1] : lines.length;
  // Claude 滚出后不画提示符，前面的提示符属于历史消息，应取上下边线之间。
  const top = rules.length > 1 ? rules[rules.length - 2] : -1;
  if (top >= 0) start = top + 1;
  const rows = lines.slice(Math.max(0, start), end);
  // 没有边线的界面用空行作边界。
  if (!rules.length && rows.length > 1 && !rows[rows.length - 1].trim()) rows.pop();
  const ruled = rules.length ? cells(lines[end]) : 0;
  // 边线比正文还短时不能当作终端宽度。
  const columns = rows.some((row) => cells(row) > ruled) ? 0 : ruled;
  let first = (rows[0] ?? "").replace(PROMPT, " ").trimEnd();
  // Codex 滚出后在首行最右列画箭头，Claude 写在上边线里。正文自带箭头时才需要按列区分。
  const arrow = first.endsWith("↑") && (!text.includes("↑") || cells(first) === columns);
  if (arrow) first = first.slice(0, -1);
  if (rows.length) rows[0] = first;
  return { rows, columns, prompt: top >= 0 ? undefined : prompt, scrolled: arrow || (top >= 0 && lines[top].includes("↑")) };
}

/** 断开处是否在一个单词或数字中间，只有整行占满才会这样折行。 */
function inWord(before: string, after: string): boolean {
  return /[a-z\d]$/i.test(before) && /^[a-z\d]/i.test(after);
}

/** 从末尾逐行核对画面。正文换行处必须断行，空行必须对应空行；首个可见行可以从一段中间开始。 */
export function showsEnding(text: string, { rows, columns }: InputBox, codex: boolean): boolean {
  const lines = text.split("\n").map((line) => line.trimEnd());
  // 实测右侧留白：Codex 一列，Claude 两列。
  const full = columns - (codex ? 1 : 2);
  // 首个可见行上方的正文看不到，只能按长度判断它的末行能否恰好占满。
  const filled = (hidden: string) => !columns
    || (/^[a-z\d]+$/i.test(hidden) ? cells(hidden) % (full - 2) === 0 : cells(hidden) >= full - 2);
  let line = lines.length - 1;
  let rest = lines[line];
  let below = "";
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = stripEcho(rows[i]);
    const width = cells(rows[i]);
    if (below) {
      if (rest.trim()) {
        // 同一段内折行时，下一个词必须确实放不下。单词中间断开时，上一行必须已占满。
        const gap = rest.slice(rest.trimEnd().length).replace(/\t/g, "        ").length;
        const split = inWord(rest, below);
        if (columns && (split ? width < full : width + gap + cells(/^\S+/.exec(below)![0]) <= full)) return false;
      } else {
        if (--line < 0) return false;
        rest = lines[line];
        below = "";
      }
    }
    if (!row) {
      if (below) return false;
      if (!rest) {
        // 正文里的空行只对应一个可见空行。
        if (--line < 0) return i === 0;
        rest = lines[line];
        continue;
      }
      // Codex 的一行恰好占满时光标另起一行，画面会多出一个空行。
      if (codex && (i ? columns > 0 && cells(rows[i - 1]) === full : filled(rest))) continue;
      return false;
    }
    let from = rest.length;
    for (let k = row.length - 1; k >= 0; k--) {
      while (from > 0 && /\s/.test(rest[from - 1])) from--;
      if (rest[--from] !== row[k]) return false;
    }
    below = rest.slice(from);
    rest = rest.slice(0, from);
  }
  return !inWord(rest, below) || filled(rest);
}
