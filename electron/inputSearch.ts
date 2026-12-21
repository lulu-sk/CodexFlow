// SPDX-License-Identifier: Apache-2.0
const alnum = /[a-z0-9]/i;
const digit = /[0-9]/;
const upper = /\p{Lu}/u;
const lower = /\p{Ll}/u;
const separator = /[\s_:+.\\/-]/;
type Span = [start: number, end: number];

/** 数字、驼峰和连续大写缩写后的新词都能作为跳转点。 */
export function wordStart(text: string, i: number) {
  return i >= 0 && i < text.length && alnum.test(text[i]) && (!i || !alnum.test(text[i - 1]) || digit.test(text[i]) ||
    upper.test(text[i]) && (!upper.test(text[i - 1]) || lower.test(text[i + 1] || "")));
}

/** 按最长连续片段回溯，空格跨词，星号可跨任意字符。 */
function fragments(text: string, pattern: string): Span[] | null {
  if (pattern.length > 100) {
    const literal = pattern.replaceAll("*", "").toLowerCase().replaceAll("ς", "σ");
    const index = text.toLowerCase().replaceAll("ς", "σ").indexOf(literal);
    return index < 0 || (index && !pattern.startsWith("*")) ? null : [[index, index + literal.length]];
  }
  // 先排除字符顺序不符的候选，避免对长路径做无效回溯。
  let next = 0;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === " " || char === "*") continue;
    while (next < text.length && text[next] !== char.toLowerCase() && text[next] !== char.toUpperCase()) next++;
    if (next === text.length) return null;
    next++;
  }
  const failed = new Set<number>();
  const dotted = pattern.includes(".");
  let strict = lower.test(pattern) && /[^* ][\s\S]*\p{Lu}/u.test(pattern);
  /** 在候选词首尝试连续匹配，记住走不通的分支以限制重复搜索。 */
  function find(pos: number, from: number, anchored: boolean): Span[] | null {
    const key = 2 * (pos * (text.length + 1) + from) + Number(anchored);
    if (failed.has(key)) return null;
    const skip = /[* ]/.test(pattern[pos]);
    while (pos < pattern.length && /[* ]/.test(pattern[pos])) pos++;
    if (pos === pattern.length) return [];
    const any = pattern[pos - 1] === "*";
    const boundary = !any && !separator.test(pattern[pos]);
    if (boundary && !anchored && strict && lower.test(pattern[pos]) && !separator.test(pattern[pos - 1])) return null;
    let best = 0;
    for (let i = from; i < text.length; i++) {
      if (anchored && !skip && i !== from) break;
      if (!skip && !anchored && dotted && pattern[pos - 1] !== "." && text[i - 1] === ".") break;
      if (boundary && !anchored && alnum.test(pattern[pos]) && !wordStart(text, i)) continue;
      if ((!anchored || skip) && strict && upper.test(pattern[pos]) && !upper.test(text[i]) && !wordStart(text, i)) continue;
      let size = 0;
      while (i + size < text.length && pos + size < pattern.length) {
        const char = pattern[pos + size], actual = text[i + size];
        if (actual !== char.toLowerCase() && actual !== char.toUpperCase()) {
          if (size && digit.test(char) && digit.test(pattern[pos + size - 1]) && digit.test(actual)) size = 0;
          break;
        }
        size++;
      }
      if (size <= best) continue;
      const middle = any && !/[* ]/.test(pattern[pos + 1] || "") && alnum.test(text[i]) && !wordStart(text, i);
      if (!middle) best = size;
      const min = middle ? 3 : 1;
      for (let k = min; k < size; k++) {
        if (!upper.test(pattern[pos + k]) || pattern[pos + k] === text[i + k]) continue;
        // 大写字母优先尝试下一个对应词首，失败后保留原连续片段。
        let at = i + k;
        while (at < text.length && (!wordStart(text, at) || text[at].toUpperCase() !== pattern[pos + k])) at++;
        if (at === text.length) continue;
        const tail = find(pos + k, at, true);
        if (!tail) continue;
        if (at === i + k) tail[0][0] = i;
        else tail.unshift([i, i + k]);
        return tail;
      }
      if (pos + size === pattern.length) return [[i, i + size]];
      for (let k = size; k > 0; k--) {
        const wildcard = /[* ]/.test(pattern[pos + k]);
        if (k < min && !wildcard) break;
        const tail = find(pos + k, i + k + Number(!wildcard), false);
        if (!tail) continue;
        if (tail[0]?.[0] === i + k) tail[0][0] = i;
        else tail.unshift([i, i + k]);
        return tail;
      }
    }
    failed.add(key);
    return null;
  }
  const result = find(0, 0, true);
  if (result || !strict) return result;
  strict = false;
  failed.clear();
  return find(0, 0, true);
}

/** 首部和词首优先，按大小写、跨过的词数、片段间距和字段长度调整分数。 */
function fieldScore(text: string, pattern: string, basename: string, penalizeGaps: boolean) {
  const value = basename ? text.replace(/[\\/]/g, "\0") : text;
  let spans = fragments(value, pattern);
  if (!spans && basename) {
    pattern = basename;
    spans = fragments(value, pattern);
  }
  if (!spans?.length) return 0;
  const first = spans[0][0], end = spans[spans.length - 1][1];
  let score = (first === 0 ? 10001 : 0) + (end === value.length ? 1 : 0) - spans.length;
  if (!first || wordStart(value, first) && !wordStart(value, first - 1)) score += 1000;
  if (!/[\\/]/.test(value.slice(0, first))) score += 2;
  let gaps = 0, cursor = first, pos = 0, exactUpper = false;
  for (const [start, stop] of spans) {
    gaps += start - cursor;
    for (; cursor < stop; cursor++) {
      const boundary = !cursor || digit.test(value[cursor - 1]) || wordStart(value, cursor);
      if (cursor < start) {
        if (boundary) score -= 10;
        continue;
      }
      const char = value[cursor];
      while (pos < pattern.length && char !== pattern[pos].toUpperCase() && char !== pattern[pos].toLowerCase()) pos++;
      const expected = pattern[pos++] || "";
      if (boundary) exactUpper = char === expected && upper.test(expected);
      if (cursor === start && start !== first && boundary && lower.test(expected)) score -= 10;
      else if (char === expected) score += upper.test(expected) ? 50 : Number(boundary);
      else if (boundary || exactUpper && lower.test(expected) || pattern.length > 100) score--;
    }
  }
  return Math.max(1, score * 10 - text.length) / (penalizeGaps ? (1 + gaps) ** 2 : 1);
}

/** 每次查询只编译一次路径通配符，技能名额外降低跨词间隔较大的结果。 */
export function inputScorer(query: string, skill = false) {
  const term = query.trim();
  const pattern = "*" + term.replace(/[\\/]/g, "*\0*");
  const basename = /[\\/]/.test(term) ? term.split(/[\\/]/).pop() || term : "";
  return (text?: string) => text ? fieldScore(text, pattern, basename, skill && !basename) : 0;
}
