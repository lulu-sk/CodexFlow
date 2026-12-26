// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { isHistoryLookupPath } from "../../../../electron/history-detail/contracts";
import type { ElementContent, Root } from "hast";
import type { HistoryMessageView } from "./detail-query";

export type HistoryFileCitation = {
  index: number;
  raw: string;
  path: string;
  output: boolean;
  label?: string;
  line?: number;
  endLine?: number;
};

const PREFIX = ":codex-file-citation{";
const CITATION = /\\?:codex-file-citation\{(?:[^"'{}\r\n]|"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*')*\}/g;

declare module "hast" {
  interface Data {
    historyCitation?: HistoryFileCitation;
  }
}

/** 避免 Markdown 提前把属性中的网址、反斜杠或文件名解析成链接和格式。 */
export function protectHistoryCitations(segment: string): string {
  if (!segment.includes(PREFIX)) return segment;
  return segment.replace(CITATION, (raw) => {
    const fields = raw.slice(raw.indexOf("{") + 1);
    const literal = fields.replace(/[\\%&<>:@_$*~[\]|.]/g, (char) => "%" + char.charCodeAt(0).toString(16));
    return (raw.startsWith("\\") ? "&#92;" : "") + PREFIX + literal;
  });
}

/** 逐个读带引号的属性，文件名里的空格、反斜杠和右花括号都属于路径。 */
function readHistoryFileCitations(text: string): HistoryFileCitation[] {
  if (!text.includes(PREFIX)) return [];
  const result: HistoryFileCitation[] = [];
  const attribute = /[ \t]*([a-z_]+)[ \t]*=[ \t]*(?:"((?:\\[^\r\n]|[^"\\\r\n])*)"|'((?:\\[^\r\n]|[^'\\\r\n])*)'|(\d+))[ \t]*/y;
  for (const { 0: raw, index } of text.matchAll(CITATION)) {
    if (raw.startsWith("\\") || text[index - 1] === ":") continue;
    let pos = PREFIX.length;
    const fields = new Map<string, string>();
    while (pos < raw.length - 1) {
      attribute.lastIndex = pos;
      const match = attribute.exec(raw);
      if (!match || fields.has(match[1]) || fields.size >= 12) break;
      fields.set(match[1], (match[2] ?? match[3] ?? match[4]).replace(/\\([\\"'])/g, "$1"));
      pos = attribute.lastIndex;
    }
    if (pos !== raw.length - 1) continue;
    const purpose = fields.get("purpose");
    if (purpose && purpose !== "output" && purpose !== "source") continue;
    const path = (fields.get("path") || "").replace(/^\/mnt\/([a-z])\//i, "$1:/").replace(/^\.\//, "");
    const lookup = path.startsWith("/home/") && !path.includes("\\") ? path.slice(1) : path;
    if (!isHistoryLookupPath(lookup) || /[\\/]$/.test(path)) continue;
    const line = Number(fields.get("line_range_start"));
    const end = Number(fields.get("line_range_end"));
    if ((fields.has("line_range_start") && (!Number.isSafeInteger(line) || line < 1))
      || (fields.has("line_range_end") && (!line || !Number.isSafeInteger(end) || end < line))) continue;
    result.push({ index, raw, path, output: purpose === "output",
      label: fields.get("label")?.trim(), line: line || undefined, endLine: end || undefined });
  }
  return result;
}

/** 在图片和普通路径之前处理正文，只创建内部节点，绝不把文件名当作网页或标签解析。 */
export function rehypeHistoryCitations() {
  /** 已有链接、代码和示例保留原样。 */
  function visit(node: ElementContent): ElementContent[] {
    if (node.type === "element" && !["a", "pre", "code"].includes(node.tagName))
      node.children = node.children.flatMap(visit);
    if (node.type !== "text" || !node.value.includes(PREFIX)) return [node];
    // 只还原上一步保护的字符，路径本身的百分号不会被二次解码。
    node.value = node.value.replace(CITATION, (raw) => raw.replace(/%([a-f0-9]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
    const refs = readHistoryFileCitations(node.value);
    if (!refs.length) return [node];
    const parts: ElementContent[] = [];
    let offset = 0;
    for (const ref of refs) {
      if (offset < ref.index) parts.push({ type: "text", value: node.value.slice(offset, ref.index) });
      const name = ref.path.split(/[\\/]/).pop()!;
      parts.push({ type: "element", tagName: "a", properties: {}, data: { historyCitation: ref },
        children: [{ type: "text", value: (!ref.output && ref.label) || name }] });
      offset = ref.index + ref.raw.length;
    }
    if (offset < node.value.length) parts.push({ type: "text", value: node.value.slice(offset) });
    return parts;
  }
  return (tree: Root) => {
    for (const child of tree.children) if (child.type === "element") visit(child);
  };
}

/** 制表符前进到下一个四列边界，列表标记后的空白也按列计算。 */
function historyIndentColumn(prefix: string, column = 0): number {
  for (const char of prefix) column += char === "\t" ? 4 - column % 4 : 1;
  return column;
}

/** 正文和成品清单按同一规则跳过代码。列表内的四格缩进要从当前项的正文起点算起。 */
export function createHistoryCodeLineCheck() {
  const listColumns: number[] = [];
  let fence = "";
  let paragraph = false;
  let emptyItem = false;
  /** 空行结束段落，但已有内容的列表项可以继续写下一段。 */
  return (line: string): boolean => {
    const content = line.replace(/^(?: {0,3}>[ \t]?)+/, "");
    const body = content.trimStart();
    if (fence) {
      if (body.startsWith(fence) && /^(?:~+|\x60+)[ \t]*$/.test(body)) fence = "";
      return true;
    }
    if (!body) {
      if (emptyItem) listColumns.pop();
      emptyItem = paragraph = false;
      return false;
    }
    emptyItem = false;
    const column = historyIndentColumn(content.slice(0, content.length - body.length));
    while (listColumns.length && column < listColumns[listColumns.length - 1]) listColumns.pop();
    if (column >= (listColumns.at(-1) || 0) + 4) return !paragraph;
    const item = /^(?:[-+*]|\d{1,9}[.)])(?:[ \t]+|$)/.exec(body)?.[0];
    if (item) listColumns.push(historyIndentColumn(item, column));
    const text = item ? body.slice(item.length) : body;
    emptyItem = !text;
    fence = /^(?:~{3,}|\x60{3,})/.exec(text)?.[0] || "";
    paragraph = !fence && !!text && !/^(?:#{1,6}(?:\s|$)|(?:-{3,}|\*{3,}|_{3,})\s*$)/.test(text);
    return !!fence;
  };
}

/** 只汇总回复正文明确标为成品的文件，跳过代码示例。正文用原始消息复制和搜索。 */
function collectOutputs(text: string, files: Set<string>): void {
  if (!text.includes(PREFIX)) return;
  const isCodeLine = createHistoryCodeLineCheck();
  for (const line of text.split(/\r?\n/)) {
    if (isCodeLine(line) || !line.includes(PREFIX)) continue;
    const plain = line.replace(/(\x60+)[^\x60]*?\1/g, "");
    for (const ref of readHistoryFileCitations(plain))
      if (ref.output) files.add(ref.path);
  }
}

/** 在正文分页前把清单挂到同轮改动上方。没有改动时，放在该轮最后一条回复下。 */
export function attachHistoryOutputFiles(views: HistoryMessageView[]): void {
  const turns = new Map<string, { files: Set<string>; anchor: HistoryMessageView }>();
  for (const view of views) {
    const { role, turnId, content, phase } = view.message;
    if (role !== "assistant" || phase === "analysis" || phase === "commentary") continue;
    const key = turnId || view.messageKey;
    let group = turns.get(key);
    for (const item of content) {
      if (item.type !== "output_text" && item.type !== "text") continue;
      const text = item.text;
      if (!text?.includes(PREFIX)) continue;
      if (!group) {
        group = { files: new Set(), anchor: view };
        turns.set(key, group);
      }
      collectOutputs(text, group.files);
    }
    if (group) group.anchor = view;
  }
  // 有些记录先写改动，再写最后的回复。按轮次找第一张改动卡，不依赖消息顺序。
  if (!turns.size) return;
  for (const view of views) {
    const { turnId, content } = view.message;
    if (!turnId || !turns.has(turnId) || !content.some((item) => item.type === "turn_diff")) continue;
    const { files } = turns.get(turnId)!;
    if (files.size) view.outputFiles = Array.from(files);
    turns.delete(turnId);
  }
  for (const { files, anchor } of turns.values())
    if (files.size) anchor.outputFiles = Array.from(files);
}
