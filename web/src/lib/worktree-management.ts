import type { DirTreeStore, GitDirInfo, Project } from "@/types/host";
import { isWslSharePath } from "../../../electron/wslAccessPolicy";

/**
 * 提取项目的“最近活跃时间戳”，用于启动阶段优先刷新更可能被立刻操作的项目。
 */
function resolveProjectGitStatusPriorityTimestamp(project: Project | null | undefined): number {
  const lastOpenedAt = Number(project?.lastOpenedAt);
  if (Number.isFinite(lastOpenedAt) && lastOpenedAt > 0) return lastOpenedAt;
  const createdAt = Number(project?.createdAt);
  if (Number.isFinite(createdAt) && createdAt > 0) return createdAt;
  return 0;
}

/**
 * 构建启动阶段的 Git 状态探测队列。
 * - 仅检查目录是否存在也会唤醒 WSL，按需更新时先跳过共享路径；
 * - 按最近活跃时间优先，尽快回填用户更可能先点开的项目；
 * - 同优先级下按路径稳定排序，避免刷新顺序抖动。
 */
export function buildStartupGitStatusQueue(projects: Project[], includeWsl: boolean): Array<{ id: string; dir: string }> {
  const seen = new Set<string>();
  return projects
    .filter((project) => includeWsl || !isWslSharePath(project?.winPath))
    .sort((left, right) => {
      const diff = resolveProjectGitStatusPriorityTimestamp(right) - resolveProjectGitStatusPriorityTimestamp(left);
      if (diff !== 0) return diff;
      return String(left?.winPath || "").localeCompare(String(right?.winPath || ""), undefined, {
        sensitivity: "base",
        numeric: true,
      });
    })
    .flatMap((project) => {
      const id = String(project?.id || "").trim();
      const dir = String(project?.winPath || "").trim();
      if (!id || !dir || seen.has(id)) return [];
      seen.add(id);
      return [{ id, dir }];
    });
}

/** 项目列表和历史归属只隐藏已确认失效的目录。 */
export function isProjectDirectoryMissing(info?: GitDirInfo): boolean {
  return !!info && !info.wslUnavailable && (!info.exists || !info.isDirectory);
}

type WorktreeManagementArgs = {
  projectId: string;
  store: DirTreeStore;
  projects: Project[];
  gitInfoByProjectId: Record<string, GitDirInfo>;
};

/** 项目或 Git 信息尚未恢复完整时，禁止把复用选择判作失效并清空。 */
export function canValidateWorktreeSelection(
  args: Pick<WorktreeManagementArgs, "projectId" | "projects" | "gitInfoByProjectId">,
  selectedIds: readonly string[],
): boolean {
  const ids = new Set(args.projects.map((project) => project.id));
  return [args.projectId, ...selectedIds].every((id) => ids.has(id) && args.gitInfoByProjectId[id]?.exists && args.gitInfoByProjectId[id]?.isDirectory);
}

/**
 * 中文说明：将目录路径标准化为可稳定匹配的 Key（兼容 Windows 大小写不敏感）。
 */
function toPathKey(pathValue: string): string {
  try {
    const raw = String(pathValue || "").trim();
    if (!raw) return "";
    const key = raw.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    return key.replace(/^\/\/(?:\?\/unc\/)?wsl(?:\.localhost|\$)\//, "//wsl.localhost/");
  } catch {
    return String(pathValue || "");
  }
}

/** 仅补查当前发行版中已加入项目列表的同仓库工作树，包含被移到根级的工作树。 */
export function relatedWslWorktreeIds(projects: Project[], info: GitDirInfo): string[] {
  if (!isWslSharePath(info.dir) || !info.worktrees?.length) return [];
  const current = toPathKey(info.dir);
  const share = current.match(/^\/\/wsl\.localhost\/[^/]+\//)?.[0];
  if (!share) return [];
  const paths = new Set(info.worktrees.map((entry) => toPathKey(entry.worktree)));
  return projects.flatMap((project) => {
    const key = toPathKey(project.winPath);
    return key !== current && key.startsWith(share) && paths.has(key) ? [project.id] : [];
  });
}

/**
 * 中文说明：按主 worktree 路径查找对应的项目节点。
 */
function findProjectIdByMainWorktreePath(projects: Project[], mainWorktreePath: string): string {
  const targetKey = toPathKey(mainWorktreePath);
  if (!targetKey) return "";
  const matched = projects.find((project) => toPathKey(project?.winPath || "") === targetKey) || null;
  return String(matched?.id || "").trim();
}

/**
 * 中文说明：解析单个项目所属 worktree 组的稳定 Key。
 * - 优先使用 `mainWorktree`，保证同一仓库下的主/子 worktree 可归为一组；
 * - 回退到当前目录路径，兼容异常或信息未完全加载的场景。
 */
function resolveProjectWorktreeGroupKey(project: Project | null | undefined, info: GitDirInfo | null | undefined): string {
  return toPathKey(String(info?.mainWorktree || info?.dir || project?.winPath || ""));
}

/**
 * 中文说明：解析当前管理作用域所属的 worktree 组 Key。
 * - 优先使用管理父节点的组 Key；
 * - 若父节点信息缺失，则回退到当前项目。
 */
function resolveManagedWorktreeGroupKey(args: WorktreeManagementArgs, parentProjectId: string): string {
  const parentId = String(parentProjectId || "").trim();
  const parentProject = args.projects.find((project) => String(project?.id || "").trim() === parentId) || null;
  const parentInfo = parentId ? args.gitInfoByProjectId?.[parentId] : undefined;
  const parentKey = resolveProjectWorktreeGroupKey(parentProject, parentInfo);
  if (parentKey) return parentKey;

  const currentProjectId = String(args.projectId || "").trim();
  const currentProject = args.projects.find((project) => String(project?.id || "").trim() === currentProjectId) || null;
  const currentInfo = currentProjectId ? args.gitInfoByProjectId?.[currentProjectId] : undefined;
  return resolveProjectWorktreeGroupKey(currentProject, currentInfo);
}

/**
 * 中文说明：解析当前项目创建/管理 worktree 时应归属到哪个“主工作区节点”。
 * - 若当前节点已挂在某个父节点下，优先沿用该父节点；
 * - 若当前节点是被提升为根级展示的副 worktree，则尝试按 `mainWorktree` 找回主工作区节点；
 * - 若以上都无法判断，则退回当前节点自身。
 */
export function resolveWorktreeManagementParentProjectId(args: WorktreeManagementArgs): string {
  const projectId = String(args.projectId || "").trim();
  if (!projectId) return "";

  const parentId = String(args.store?.parentById?.[projectId] || "").trim();
  if (parentId) return parentId;

  const info = args.gitInfoByProjectId?.[projectId];
  const currentPathKey = toPathKey(String(info?.dir || ""));
  const mainWorktreePath = String(info?.mainWorktree || "").trim();
  const mainWorktreeKey = toPathKey(mainWorktreePath);
  if (!mainWorktreeKey || (currentPathKey && currentPathKey === mainWorktreeKey)) return projectId;

  const mainProjectId = findProjectIdByMainWorktreePath(args.projects, mainWorktreePath);
  return mainProjectId || projectId;
}

/**
 * 中文说明：获取当前项目所属 worktree 组下、可复用的子 worktree 节点列表。
 * - 先保持目录树中已挂到主节点下的子节点顺序；
 * - 再补入被提升为根级展示、但仍属于同一主 worktree 的副节点；
 * - 返回值始终排除主工作区节点自身。
 */
export function listManagedWorktreeChildIds(args: WorktreeManagementArgs): string[] {
  const parentProjectId = resolveWorktreeManagementParentProjectId(args);
  if (!parentProjectId) return [];
  const groupKey = resolveManagedWorktreeGroupKey(args, parentProjectId);
  const result: string[] = [];
  const seen = new Set<string>();

  /**
   * 中文说明：按既定顺序收集同组副 worktree，自动去重并过滤主节点/异组节点。
   */
  const appendIfMatched = (projectId: string): void => {
    const id = String(projectId || "").trim();
    if (!id || id === parentProjectId || seen.has(id)) return;

    const info = args.gitInfoByProjectId?.[id];
    if (!info?.isWorktree) return;

    const project = args.projects.find((item) => String(item?.id || "").trim() === id) || null;
    const candidateGroupKey = resolveProjectWorktreeGroupKey(project, info);
    if (groupKey && candidateGroupKey !== groupKey) return;

    seen.add(id);
    result.push(id);
  };

  const childIds = Array.isArray(args.store?.childOrderByParent?.[parentProjectId]) ? args.store.childOrderByParent[parentProjectId] : [];
  for (const childId of childIds) {
    appendIfMatched(childId);
  }

  const rootIds = Array.isArray(args.store?.rootOrder) ? args.store.rootOrder : [];
  for (const rootId of rootIds) {
    appendIfMatched(rootId);
  }

  for (const project of Array.isArray(args.projects) ? args.projects : []) {
    appendIfMatched(String(project?.id || ""));
  }

  return result;
}
