// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

type DirectoryNode<TNode> = {
  key: string;
  isFile: boolean;
  children: readonly TNode[];
};

/** 设置目录展开状态；递归时也更新当前看不见的子目录。 */
export function setDirectoryExpansion<TNode extends DirectoryNode<TNode>>(
  previous: Record<string, boolean>,
  nodes: readonly TNode[],
  expanded: boolean,
  recursive: boolean,
  canExpand?: (node: TNode) => boolean,
): Record<string, boolean> {
  const changes: Array<[string, boolean]> = [];
  const pending = [...nodes];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.isFile || (expanded && canExpand && !canExpand(node))) continue;
    changes.push([node.key, expanded]);
    if (recursive) {
      for (const child of node.children) pending.push(child);
    }
  }
  return { ...previous, ...Object.fromEntries(changes) };
}

/** 在完整树行中更新指定节点下的分组，遇到同层或上层节点就停止。 */
export function setTreeRowExpansion<TRow extends { key: string; depth?: number }>(
  previous: Record<string, boolean>,
  rows: readonly TRow[],
  rootKey: string,
  expanded: boolean,
  isExpandable: (row: TRow) => boolean,
): Record<string, boolean> {
  const index = rows.findIndex((row) => row.key === rootKey);
  if (index < 0) return previous;
  const depth = rows[index].depth ?? -1;
  const changes: Array<[string, boolean]> = [];
  for (let i = index; i < rows.length; i += 1) {
    const row = rows[i];
    if (i > index && (row.depth ?? -1) <= depth) break;
    if (isExpandable(row)) changes.push([row.key, expanded]);
  }
  return { ...previous, ...Object.fromEntries(changes) };
}
