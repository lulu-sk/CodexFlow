// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { CommitSelectionContext, CommitTreeNode } from "./types";

export type GitFileLocationTarget = { path: string; kind: "file" | "folder" };

/** 从实际右键的节点取工作区位置；仓库根目录的相对路径可以为空。 */
export function resolveCommitTreeLocationTarget(node: CommitTreeNode): GitFileLocationTarget | undefined {
  const path = node.workspaceRelativePath ?? node.fullPath;
  if (node.isFile && path) return { path, kind: "file" };
  if (node.kind === "repository" || (path && (node.kind === "directory" || node.kind === "module")))
    return { path, kind: "folder" };
}

export type CommitTreeSharedMenuActionId =
  | "commitFile"
  | "rollback"
  | "move"
  | "showDiff"
  | "showStandaloneDiff"
  | "editSource"
  | "openFileLocation"
  | "delete"
  | "addToVcs"
  | "ignore"
  | "newChangelist"
  | "removeChangelist"
  | "setActiveChangelist"
  | "editChangelist"
  | "createPatch"
  | "copyPatch"
  | "shelve"
  | "refresh"
  | "showHistory"
  | "showWorktrees";

export type CommitTreeSharedMenuNode =
  | {
    kind: "action";
    id: CommitTreeSharedMenuActionId;
    disabled?: boolean;
    shortcut?: string;
    title?: string;
  }
  | {
    kind: "submenu";
    id: "localHistory" | "git";
    disabled?: boolean;
    title?: string;
    children: CommitTreeSharedMenuNode[];
  };

type CommitTreeSharedSelectionSnapshot = Pick<
  CommitSelectionContext,
  | "canCommit"
  | "canRollback"
  | "canMoveToList"
  | "canShowDiff"
  | "canOpenSource"
  | "canDelete"
  | "canAddToVcs"
  | "canIgnore"
  | "canShowHistory"
  | "canShelve"
> & Partial<Pick<
  CommitSelectionContext,
  | "canEditList"
  | "canDeleteList"
  | "canSetActiveList"
  | "changeListsEnabled"
>>;

/**
 * 保持与参考实现一致的提交树共享菜单的删除入口显示规则。
 * 只要当前冻结选区能解析出真实删除目标，就等价于参考实现 DataContext 中存在 VIRTUAL_FILE_ARRAY。
 */
export function shouldShowCommitTreeSharedDeleteAction(args: {
  exactlySelectedFileCount: number;
  selectedDeleteTargetCount?: number;
  singleSelection: boolean;
  selectedNodeKind?: string;
}): boolean {
  if (args.exactlySelectedFileCount > 0) return true;
  if ((args.selectedDeleteTargetCount || 0) > 0) return true;
  if (!args.singleSelection) return false;
  return args.selectedNodeKind === "directory"
    || args.selectedNodeKind === "module"
    || args.selectedNodeKind === "repository";
}

/**
 * 创建标准动作菜单节点，统一收口禁用态、快捷键与提示文案。
 */
function createActionNode(
  id: CommitTreeSharedMenuActionId,
  options?: {
    disabled?: boolean;
    shortcut?: string;
    title?: string;
  },
): CommitTreeSharedMenuNode {
  return {
    kind: "action",
    id,
    disabled: options?.disabled,
    shortcut: options?.shortcut,
    title: options?.title,
  };
}

/**
 * 创建标准子菜单节点，统一收口提交工具窗口共享菜单的层级结构。
 */
function createSubmenuNode(
  id: "localHistory" | "git",
  children: CommitTreeSharedMenuNode[],
  options?: {
    disabled?: boolean;
    title?: string;
  },
): CommitTreeSharedMenuNode {
  return {
    kind: "submenu",
    id,
    disabled: options?.disabled,
    title: options?.title,
    children,
  };
}

/**
 * 按参考实现提交工具窗口 `MultipleLocalChangeListsBrowser` 的结构构建主提交树共享右键菜单。
 * changelist 管理段位于文件删除/添加段之后、补丁与搁置段之前。
 */
export function buildCommitTreeSharedMenuSections(args: {
  selection: CommitTreeSharedSelectionSnapshot;
  singleSelection: boolean;
  showAddToVcs?: boolean;
  showDelete?: boolean;
  showEditSource?: boolean;
  showFileLocation?: boolean;
}): CommitTreeSharedMenuNode[][] {
  const { selection, singleSelection } = args;
  const canShowHistory = selection.canShowHistory && singleSelection;
  const showAddToVcs = args.showAddToVcs ?? selection.canAddToVcs;
  const showDelete = args.showDelete ?? true;
  const showEditSource = args.showEditSource ?? true;
  const showChangeListActions = selection.changeListsEnabled === true;
  const changeListActions = showChangeListActions
    ? [
        createActionNode("newChangelist"),
        ...(selection.canDeleteList ? [createActionNode("removeChangelist")] : []),
        ...(selection.canSetActiveList ? [createActionNode("setActiveChangelist")] : []),
        ...(selection.canEditList ? [createActionNode("editChangelist", { shortcut: "Ctrl+R, R" })] : []),
      ]
    : [];

  return [
    [
      createActionNode("commitFile", { disabled: !selection.canCommit }),
      createActionNode("rollback", { disabled: !selection.canRollback, shortcut: "Ctrl+Alt+Z" }),
      createActionNode("move", { disabled: !selection.canMoveToList, shortcut: "Alt+Shift+M" }),
      createActionNode("showDiff", { disabled: !selection.canShowDiff, shortcut: "Ctrl+D" }),
      createActionNode("showStandaloneDiff", { disabled: !selection.canShowDiff }),
      ...(showEditSource
        ? [createActionNode("editSource", { disabled: !selection.canOpenSource, shortcut: "F4" })]
        : []),
      ...(args.showFileLocation ? [createActionNode("openFileLocation")] : []),
    ],
    [
      ...(showDelete
        ? [createActionNode("delete", { disabled: !selection.canDelete, shortcut: "Delete" })]
        : []),
      ...(showAddToVcs
        ? [createActionNode("addToVcs", { shortcut: "Ctrl+Alt+A" })]
        : []),
      ...(selection.canIgnore
        ? [createActionNode("ignore")]
        : []),
    ],
    ...(changeListActions.length > 0 ? [changeListActions] : []),
    [
      createActionNode("createPatch", { disabled: !selection.canShowDiff }),
      createActionNode("copyPatch", { disabled: !selection.canShowDiff, shortcut: "F24" }),
      createActionNode("shelve", { disabled: !selection.canShelve }),
    ],
    [
      createActionNode("refresh"),
      createSubmenuNode(
        "localHistory",
        [createActionNode("showHistory", { disabled: !canShowHistory })],
        { disabled: !canShowHistory },
      ),
      createSubmenuNode("git", [createActionNode("showWorktrees")]),
    ],
  ];
}
