// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { Project } from "../projects.fast";

/** 判断该条目能否单独从项目列表移除，兼容旧版手动添加的目录。 */
export function canRemoveProjectEntry(project: Pick<Project, "hasBuiltInSessions" | "explicitlyAdded" | "dirRecord" | "worktreePostSetup">): boolean {
  return project.hasBuiltInSessions === false && (
    project.explicitlyAdded === true ||
    project.dirRecord?.kind === "custom_provider" ||
    (project.explicitlyAdded === undefined && !project.worktreePostSetup)
  );
}
