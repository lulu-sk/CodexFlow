// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

export type HistoryDomMatch = {
  id: string;
  messageKey: string;
};

export type HistoryFindOptions = {
  /** 高亮查找的根节点（通常为历史详情滚动区域内容根容器）。 */
  root: HTMLElement;
  /** 查找关键字（建议已 trim，大小写策略由 caseSensitive 决定）。 */
  query: string;
  /** 每条消息的容器选择器（需在 DOM 中标记 messageKey）。 */
  messageSelector?: string;
  /** 消息内“可搜索内容域”的选择器（用于避免高亮 UI 文案，如 input/output 标签）。 */
  scopeSelector?: string;
  /** matchId 前缀，用于避免与页面其它 data-match-id 冲突。 */
  matchIdPrefix?: string;
  /** 是否区分大小写。默认 false（与现有历史详情搜索一致）。 */
  caseSensitive?: boolean;
};

const HISTORY_FIND_HIGHLIGHT = "cf-history-find";
const HISTORY_FIND_ACTIVE_HIGHLIGHT = "cf-history-find-active";
const rangesByRoot = new WeakMap<HTMLElement, Map<string, Range>>();

/**
 * 释放当前历史详情的搜索范围与高亮。
 */
export function clearHistoryFindHighlights(root: HTMLElement): void {
  if (!rangesByRoot.delete(root)) return;
  globalThis.CSS?.highlights?.delete(HISTORY_FIND_HIGHLIGHT);
  globalThis.CSS?.highlights?.delete(HISTORY_FIND_ACTIVE_HIGHLIGHT);
}

/**
 * 中文说明：判断是否应跳过该 TextNode（避免高亮输入框、按钮等交互元素内文字）。
 */
function shouldSkipTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  // 说明：防御性跳过，正常情况下我们只扫描 data-history-search-scope 区域
  const skip = parent.closest("button,input,textarea,select,option,[contenteditable='true'],[aria-hidden='true'],[data-history-search-ignore]");
  return !!skip;
}

/**
 * 按页面顺序收集可搜索的文本节点。
 */
function collectSearchableTextNodes(container: HTMLElement): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(
    container,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (n) => {
        const t = n as Text;
        const v = t.nodeValue || "";
        if (!v || !v.trim()) return NodeFilter.FILTER_REJECT;
        if (shouldSkipTextNode(t)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  let cur = walker.nextNode();
  while (cur) {
    nodes.push(cur as Text);
    cur = walker.nextNode();
  }

  return nodes;
}

/**
 * 中文说明：查找所有匹配位置（不支持重叠匹配；与旧版 includes/indexOf 语义一致）。
 */
function findAllIndices(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const out: number[] = [];
  let from = 0;
  while (from <= haystack.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx < 0) break;
    out.push(idx);
    from = idx + needle.length;
  }
  return out;
}

/**
 * 用浏览器原生高亮绘制命中范围，保留 React 管理的文本节点。
 */
export function applyHistoryFindHighlights(options: HistoryFindOptions): HistoryDomMatch[] {
  const {
    root,
    query,
    messageSelector = "[data-history-message-key]",
    scopeSelector = "[data-history-search-scope]",
    matchIdPrefix = "hfind-",
    caseSensitive = false,
  } = options;

  const q = query.trim();
  if (!q) {
    clearHistoryFindHighlights(root);
    return [];
  }

  const needle = caseSensitive ? q : q.toLowerCase();
  const registry = globalThis.CSS?.highlights;
  const highlight = registry ? new Highlight() : undefined;
  const ranges = new Map<string, Range>();
  const messages = Array.from(root.querySelectorAll(messageSelector)) as HTMLElement[];
  const allMatches: HistoryDomMatch[] = [];

  for (const msgEl of messages) {
    const messageKey = String(msgEl.dataset.historyMessageKey || "");
    if (!messageKey) continue;

    const scopes = Array.from(msgEl.querySelectorAll(scopeSelector)) as HTMLElement[];
    const scanRoots = scopes.length > 0 ? scopes : [msgEl];

    let counter = 0;
    for (const scanRoot of scanRoots) {
      const textNodes = collectSearchableTextNodes(scanRoot);
      for (const node of textNodes) {
        const haystack = caseSensitive ? node.data : node.data.toLowerCase();
        for (const start of findAllIndices(haystack, needle)) {
          const id = `${matchIdPrefix}${messageKey}-t${counter++}`;
          const end = start + needle.length;
          if (end > node.length) continue;
          const range = root.ownerDocument.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          ranges.set(id, range);
          highlight?.add(range);
          allMatches.push({ id, messageKey });
        }
      }
    }
  }

  rangesByRoot.set(root, ranges);
  if (registry && highlight) registry.set(HISTORY_FIND_HIGHLIGHT, highlight);
  return allMatches;
}

/**
 * 更新当前命中的高亮，并返回可用于滚动定位的文字范围。
 */
export function setActiveHistoryFindMatch(root: HTMLElement, activeMatchId?: string | null): Range | undefined {
  const registry = globalThis.CSS?.highlights;
  const range = activeMatchId ? rangesByRoot.get(root)?.get(activeMatchId) : undefined;
  if (!range || range.collapsed || !root.contains(range.startContainer)) {
    registry?.delete(HISTORY_FIND_ACTIVE_HIGHLIGHT);
    return undefined;
  }
  if (registry) {
    const active = new Highlight(range);
    active.priority = 1;
    registry.set(HISTORY_FIND_ACTIVE_HIGHLIGHT, active);
  }
  return range;
}
