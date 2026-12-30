// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { TerminalThemeId } from "./terminal-theme";
import type { BuiltInSessionProviderId } from "../../../electron/providers/engineRules";
import type { ScheduledMessage, ScheduledMessageInput, ScheduledMessageResult } from "../../../electron/scheduledMessages";
import type { UpdateReply, UpdateSnapshot } from "../../../electron/update/types";
export type { ScheduledMessage, ScheduledMessageInput, ScheduledMessageRepeatEnd } from "../../../electron/scheduledMessages";

export {}; // make this a module

// 与主进程约定的类型（仅做声明，不引入运行时依赖）
export type ThemeSetting = 'light' | 'dark' | 'system';

export type ProviderId = string;

export type TerminalMode = 'wsl' | 'windows' | 'pwsh' | 'cmd';
export type MessageSendShortcut = "enter" | "ctrl_enter";

export type ProviderItem = {
  id: ProviderId;
  displayName?: string;
  iconDataUrl?: string;
  iconDataUrlDark?: string;
  startupCmd?: string;
};

export type ProviderEnv = {
  terminal?: TerminalMode;
  distro?: string;
};

import type { BuiltinIdeId, IdeOpenSettings, ProjectIdePreference } from "../../../electron/editorPreferences";
export type { BuiltinIdeId, IdeOpenSettings, ProjectIdePreference } from "../../../electron/editorPreferences";

export type ClaudeCodeSettings = {
  readAgentHistory?: boolean;
  disableNonessentialTraffic?: boolean;
};

export type CodexErrorHandlingSettings = {
  /** 是否识别 Codex TUI/CLI 输出中的错误文本。 */
  detectionEnabled?: boolean;
  /** 是否在 Codex 仍处于 Reconnecting 阶段时也发送通知。 */
  notifyReconnectErrors?: boolean;
  /** 是否在可恢复错误后自动发送 continue。 */
  autoContinueEnabled?: boolean;
  /** 自动 continue 适用的可恢复错误类型。 */
  autoContinueErrorKinds?: Array<"rateLimited" | "concurrency" | "networkStream" | "badGateway" | "serviceUnavailable" | "highDemand" | "modelCapacity" | "forbidden" | "badRequest" | "payloadTooLarge">;
  /** 自动 continue 错误类型列表版本，用于一次性默认项迁移。 */
  autoContinueErrorKindsVersion?: number;
  /** 自动发送 continue 前等待的秒数。 */
  autoContinueDelaySeconds?: number;
  /** 单个错误连续自动 continue 的最大次数。 */
  autoContinueMaxAttempts?: number;
};

export type OnboardingSettings = {
  /** 是否已经处理过启动时 YOLO 权限模式推荐提示。 */
  yoloPromptHandled?: boolean;
  /** 用户在启动时 YOLO 推荐提示中的明确选择。 */
  yoloPreference?: "enabled" | "disabled";
  /** 是否已经处理过 Antigravity 继承 YOLO 的一次性确认提示。 */
  antigravityYoloPromptHandled?: boolean;
};

export type ProvidersSettings = {
  activeId: ProviderId;
  items: ProviderItem[];
  env: Record<ProviderId, ProviderEnv>;
};

export type EffortAppearance = {
  start: string;
  middle: string;
  end: string;
  motion: "smooth" | "quick" | "off";
  particles: "stars" | "dots" | "none";
  meteor: boolean;
  burst: boolean;
};

import type { TraySettings, TrayTask, TrayCommand, QuitOptions, QuitChoice, LoginStatus } from "../../../electron/trayState";
export type AppSettings = Partial<TraySettings> & {
  capture?: import("../../../electron/captureSettings").CaptureSettings;
  terminal?: TerminalMode;
  terminalTheme?: TerminalThemeId;
  /** 内置终端向 CLI 声明的兼容性与颜色能力，以及输出通道怎么合用。 */
  terminalCapabilities?: import("../../../electron/terminalCapabilities").TerminalCapabilitySettings;
  distro: string;
  codexCmd: string;
  providers?: ProvidersSettings;
  claudeCode?: ClaudeCodeSettings;
  history?: { includeWslRoots?: boolean; wslStartupPromptAnswered?: boolean };
  /** 当前配置已确认的启动选项标识。 */
  confirmedStartupOptions?: string[];
  /** 未配置过的内置引擎是否默认使用 YOLO。 */
  defaultYoloForNewEngines?: boolean;
  aiControl?: boolean;
  aiControlAutoAllow?: import("../../../electron/aiControl/permissions").ControlAutoAllow;
  /** 是否为第三方 API Key 服务的模型清单补上 /ultrafast 菜单。 */
  codexUltrafastMenu?: boolean;
  historyRoot: string;
  sendMode?: 'write_only' | 'write_and_enter';
  messageSendShortcut?: MessageSendShortcut;
  locale?: string;
  projectPathStyle?: 'absolute' | 'relative';
  theme?: ThemeSetting;
  effortAppearance?: EffortAppearance;
  /** 任务完成提醒偏好 */
  notifications?: {
    badge?: boolean;
    system?: boolean;
    sound?: boolean;
    subagent?: boolean;
  };
  /** 网络代理设置 */
  network?: {
    proxyEnabled?: boolean;
    /** 新打开的终端是否继承代理环境变量（默认启用）。 */
    terminalProxyEnabled?: boolean;
    proxyMode?: 'system' | 'custom';
    proxyUrl?: string;
    noProxy?: string;
  };
  /** 拖拽/粘贴等输入相关偏好 */
  dragDrop?: {
    /** 拖拽添加的资源不在当前项目目录时提醒（默认开启） */
    warnOutsideProject?: boolean;
  };
  /** 一次性引导提示状态。 */
  onboarding?: OnboardingSettings;
  /** ChatGPT/Codex 账号相关设置（记录账号、切换备份等） */
  codexAccount?: {
    recordEnabled?: boolean;
    lastSeenSignatureByRuntime?: Record<string, string>;
  };
  /** Codex TUI/CLI 错误识别与自动 continue 设置 */
  codexErrorHandling?: CodexErrorHandlingSettings;
  /** 终端字体栈 */
  terminalFontFamily?: string;
  /** 终端字号，单位为像素。 */
  terminalFontSize?: number;
  /** 实验性功能开关（全局共享，不随 profile 隔离） */
  experimental?: {
    /** 是否启用多实例（Profile）（实验性） */
    multiInstanceEnabled?: boolean;
  };
  /** git worktree 相关设置（仅影响 worktree/Build-Run 等，不影响 Provider/PTY 既有策略） */
  gitWorktree?: {
    /** Git 可执行文件路径；为空表示自动使用 PATH 中的 git */
    gitPath?: string;
    /** 默认外部 Git 工具 */
    externalGitTool?: {
      id?: "rider" | "sourcetree" | "fork" | "gitkraken" | "custom";
      /** 自定义命令（仅当 id=custom 时使用；支持占位符 {path}） */
      customCommand?: string;
    };
    /** “在此目录打开终端/Git Bash”的自定义命令（支持占位符 {path}） */
    terminalCommand?: string;
    /** worktree 自动提交开关（仅对 worktree 生效） */
    autoCommitEnabled?: boolean;
    /** 创建 worktree 时自动拷贝 AI 规则文件 */
    copyRulesOnCreate?: boolean;
  };
  /** 默认 IDE 打开策略（用于“文件定位跳转”链路）。 */
  ideOpen?: IdeOpenSettings;
};

export type Project = {
  id: string;
  name: string;
  winPath: string;
  wslPath: string;
  hasDotCodex: boolean;
  /** worktree 创建/重置后的项目级保留项与命令设置。 */
  worktreePostSetup?: WorktreePostSetupConfig;
  /** 是否已确认存在内置代理引擎（codex/claude/gemini/antigravity）的会话记录。 */
  hasBuiltInSessions?: boolean;
  /** 用户明确添加的目录，即使暂时没有历史会话也保留。 */
  explicitlyAdded?: boolean;
  /** 自定义引擎无法从会话文件反推 cwd 时，用于“保留该目录”的显式记录。 */
  dirRecord?: { kind: "custom_provider"; providerId: string; recordedAt: number };
  createdAt: number;
  lastOpenedAt?: number;
};

export type WorktreePostSetupItem = {
  /** 源项目内的相对路径，使用 / 分隔。 */
  relativePath: string;
  /** 展示名称，通常等于 relativePath。 */
  label?: string;
};

export type WorktreePostSetupConfig = {
  /** 创建 worktree 后复制的项目内保留项。 */
  items?: WorktreePostSetupItem[];
  /** 创建 worktree 后在目标目录执行的命令，留空表示不执行。 */
  command?: string;
  /** 重置后是否重新复制保留项并执行命令；默认开启。 */
  applyAfterReset?: boolean;
};

export type WorktreePostSetupApplyRequest = {
  /** 提供保留项和命令的源项目目录。 */
  sourceDir: string;
  /** 要应用到的目标 worktree 目录。 */
  targetDir: string;
  /** 项目级后置设置。 */
  config?: WorktreePostSetupConfig;
  /** 兼容旧设置：创建时拷贝 AI 规则文件。 */
  copyRules?: boolean;
};

export type WorktreePostSetupApplyResult = {
  ok: boolean;
  copied?: string[];
  warnings?: string[];
  command?: {
    skipped?: boolean;
    command?: string;
    exitCode?: number;
    stdout?: string;
    stderr?: string;
    error?: string;
  };
  error?: string;
};

export type AppWindowMode = "main" | "detached-tab";

export type AppWindowMeta = {
  id: string;
  mode: AppWindowMode;
};

export type AppWindowClosedPayload = {
  windowId: string;
  mode: AppWindowMode;
};

export type AppWindowStatePayload = {
  isMaximized?: boolean;
};

export type AppWindowControlAction = "minimize" | "toggleMaximize" | "close";

export type AppBrandAssets = {
  title?: string;
  iconDataUrl?: string;
};

export type DetachedTabWindowPlacement = {
  x?: number;
  y?: number;
};

export type CreateDetachedTabWindowOptions = DetachedTabWindowPlacement & {
  windowId?: string;
};

export type TabDragPreviewWindowState = {
  windowId?: string;
  tabId?: string;
  tabName?: string;
  providerIconSrc?: string;
  isGitTab?: boolean;
  detachCandidate?: boolean;
};

export type CreateTabDragPreviewWindowOptions = TabDragPreviewWindowState;
export type UpdateTabDragPreviewWindowOptions = TabDragPreviewWindowState & {
  windowId: string;
};
export type CloseTabDragPreviewWindowOptions = {
  windowId?: string;
};

export type GitUpdateExecutionPhase =
  | "repository-graph"
  | "preflight"
  | "tracked-branch-config"
  | "fetch"
  | "updater-selection"
  | "save-if-needed"
  | "root-update"
  | "result-aggregation";

export type GitUpdateRootResultCode =
  | "NOTHING_TO_UPDATE"
  | "SUCCESS"
  | "INCOMPLETE"
  | "CANCEL"
  | "ERROR"
  | "NOT_READY"
  | "SKIPPED";

export type GitUpdateFetchStrategy =
  | "tracked-remote"
  | "default-remote"
  | "all-remotes";

export type GitUpdateFetchStatus =
  | "success"
  | "failed"
  | "skipped"
  | "cancelled";

export type GitUpdateLocalChangesRestorePolicy = "not-applicable" | "restore" | "keep-saved";

export type GitUpdatePreservingStatus =
  | "not-needed"
  | "saved"
  | "restored"
  | "kept-saved"
  | "restore-failed";

export type GitUpdateSkipReasonCode =
  | "requested"
  | "detached-head"
  | "no-tracked-branch"
  | "remote-missing"
  | "parent-failed"
  | "fetch-failed"
  | "updated-by-parent";

export type GitUpdateSubmoduleMode = "branch" | "detached";
export type GitUpdateSubmoduleUpdateStrategy = "root" | "detached-updater" | "updated-by-parent";

export type GitUpdateSessionProgressFetchResult = {
  status: GitUpdateFetchStatus;
  strategy: GitUpdateFetchStrategy;
  remotes: string[];
  fetchedRemotes: string[];
  failedRemotes: Array<{ remote: string; error: string }>;
  upstream?: string;
  trackedRemote?: string;
  skippedReason?: string;
  error?: string;
};

export type GitUpdateSessionProgressUnfinishedState = {
  code: "rebase-in-progress" | "merge-in-progress" | "unmerged-files";
  stage: "preflight" | "update";
  localChangesRestorePolicy: GitUpdateLocalChangesRestorePolicy;
  savedLocalChangesRef?: string;
  message: string;
};

export type GitUpdateSessionProgressPreservingState = {
  saveChangesPolicy: "stash" | "shelve";
  status: GitUpdatePreservingStatus;
  localChangesRestorePolicy: GitUpdateLocalChangesRestorePolicy;
  savedLocalChangesRef?: string;
  savedLocalChangesDisplayName?: string;
  message?: string;
  notRestoredReason?: "unfinished-state" | "restore-failed" | "manual-decision";
};

export type GitUpdateSessionProgressSubmoduleUpdate = {
  mode: GitUpdateSubmoduleMode;
  strategy: GitUpdateSubmoduleUpdateStrategy;
  parentRepoRoot?: string;
  relativePath?: string;
  recursive: boolean;
  detachedHead: boolean;
};

export type GitUpdateSessionProgressSnapshot = {
  requestedRepoRoot: string;
  currentPhase?: GitUpdateExecutionPhase;
  activeRepoRoot?: string;
  activeRootName?: string;
  activePhase?: GitUpdateExecutionPhase;
  cancelled: boolean;
  cancelReason?: string;
  totalRoots: number;
  completedRoots: number;
  runningRoots: number;
  remainingRoots: number;
  multiRoot: boolean;
  roots: Array<{
    repoRoot: string;
    rootName: string;
    kind: "repository" | "submodule";
    currentPhase?: GitUpdateExecutionPhase;
    resultCode?: GitUpdateRootResultCode;
    skippedReason?: string;
    skippedReasonCode?: GitUpdateSkipReasonCode;
    fetchResult?: GitUpdateSessionProgressFetchResult;
    unfinishedState?: GitUpdateSessionProgressUnfinishedState;
    preservingState?: GitUpdateSessionProgressPreservingState;
    submoduleUpdate?: GitUpdateSessionProgressSubmoduleUpdate;
  }>;
};

export type HistorySummary = {
  providerId: "codex" | "claude" | "gemini" | "antigravity" | "grok";
  id: string;
  title: string;
  /** 仅联动查询返回界面标题和少量独有正文命中片段。 */
  controlTitle?: string;
  controlSnippet?: string;
  agentTitle?: string;
  date: number | string; // 主进程用 mtimeMs（number），前端常转成 ISO string
  filePath: string;
  rawDate?: string;
  preview?: string;
  dirKey?: string;
  projectHash?: string;
  resumeMode?: 'modern' | 'legacy' | 'unknown';
  resumeId?: string;
  runtimeShell?: 'wsl' | 'windows' | 'unknown';
  codexRelationship?: {
    nativeParentId?: string;
    childSessionIds?: string[];
    kind: 'main' | 'subagent' | 'unknown';
    parentThreadId?: string;
    agentNickname?: string;
    agentRole?: string;
    agentDepth?: number;
    agentDirKey?: string;
  };
};

export type CodexRelationPlanItem = {
  id: string;
  filePath: string;
  title: string;
  depth: number;
  mtimeMs: number;
  size: number;
  relationship: NonNullable<HistorySummary["codexRelationship"]>;
};

export type CodexRelationDeletePlan = {
  supported: boolean;
  targetId?: string;
  rootId?: string;
  version?: string;
  items: CodexRelationPlanItem[];
  externalReferenceIds: string[];
  reason?: string;
};

export type OrphanedCodexSubagentCandidate = {
  deleteVersion?: string;
  providerId?: string;
  id: string;
  title: string;
  rawDate?: string;
  date: number;
  filePath: string;
  sizeKB?: number;
  parentThreadId: string;
  agentNickname?: string;
  agentRole?: string;
  agentDepth?: number;
};

export type MessageContent = {
  interaction?: "pending" | "question" | "answer" | "cancelled";
  background?: "scheduled" | "task_notification";
  type: string;
  text: string;
  tags?: string[];
  src?: string;
  fallbackSrc?: string;
  localPath?: string;
  mimeType?: string;
  cwd?: string;
  diffSource?: "apply_patch" | "file_change" | "turn_diff";
  patchable?: boolean;
};
export type HistoryMessage = {
  stableId?: string;
  role: string;
  content: MessageContent[];
  turnId?: string;
  phase?: string;
  timestamp?: string;
  durationMs?: number;
};

// ---- Host API 声明 ----
export interface PtyAPI {
  openWSLConsole(args: { admin?: boolean; terminal?: TerminalMode; distro?: string; wslPath?: string; winPath?: string; cols?: number; rows?: number; startupCmd?: string; env?: Record<string, string>; codexPrimaryCmd?: string; codexResumeFile?: string; claudeResumeId?: string; controlId?: string; controlResumeId?: string; aiSession?: "user" | "child" }): Promise<{ id: string; terminal?: TerminalMode; distro?: string; fallbackReason?: string; launchSessionId?: string }>;
  codexTranscriptJump?(id: string): Promise<{ ok: boolean; supported?: boolean; maxPromptPoints?: number }>;
  /** 读取 PTY 的尾部输出缓存（用于渲染进程 reload/HMR 后恢复终端滚动区）。 */
  backlog?: (id: string, args?: { maxChars?: number }) => Promise<{ ok: boolean; data?: string; error?: string }>;
  write(id: string, data: string, user?: boolean): void;
  /** 准备 Windows 终端原生整段粘贴。 */
  draft?: import("../../../electron/promptEditor").DraftTransport;
  beginNativePaste?: (id: string, text: string) => Promise<{ ok: boolean; token?: string; error?: string }>;
  /** 释放对应粘贴的剪贴板租借。 */
  finishNativePaste?: (id: string, token: string) => Promise<{ ok: boolean; error?: string }>;
  /** 通知主进程 xterm.js 已完成双向绑定，并同步当前终端主题色。 */
  ready?: (id: string, colors?: { foreground: string; background: string }) => void;
  resize(id: string, cols: number, rows: number): void;
  close(id: string): void;
  onData(id: string, handler: (data: string, snapshot?: boolean, codexState?: import("../../../electron/terminalProgramStatus").CodexProgramState) => void, includeBacklog?: boolean): () => void;
  onExit?: (handler: (payload: { id: string; exitCode?: number }) => void) => () => void;
  // 可选：为 ConPTY/xterm 重排期间做握手控制
  pause?: (id: string) => void;
  resume?: (id: string) => void;
  clear?: (id: string) => void;
}

export interface ProjectsAPI {
  /** 读取缓存项目列表（不触发扫描） */
  list(): Promise<{ ok: boolean; projects?: Project[]; error?: string }>;
  scan(args?: { roots?: string[] }): Promise<{ ok: boolean; projects?: Project[]; error?: string }>;
  add(args: { winPath: string; dirRecord?: { providerId: string; recordedAt?: number } }): Promise<{ ok: boolean; project?: Project | null; error?: string }>;
  /** 更新项目级 worktree 后置设置。 */
  updateWorktreePostSetup(args: { id: string; config?: WorktreePostSetupConfig | null; expected?: WorktreePostSetupConfig }): Promise<{ ok: boolean; project?: Project | null; error?: string }>;
  /** 移除“自定义引擎目录记录”。若项目已确认存在内置会话，仅清空记录；否则从列表移除该项目。 */
  removeDirRecord(args: { id: string }): Promise<{ ok: boolean; removed: boolean; project?: Project | null; error?: string }>;
  touch(id: string): void;
}

export type DirTreeStore = {
  version: 1;
  /** 项目编号对应的稳定目录键，用于重新扫描后的编号迁移。 */
  projectPathById?: Record<string, string>;
  rootOrder: string[];
  parentById: Record<string, string>;
  childOrderByParent: Record<string, string[]>;
  expandedById: Record<string, boolean>;
  labelById: Record<string, string>;
};

export interface DirTreeAPI {
  get(): Promise<{ ok: boolean; store?: DirTreeStore; error?: string }>;
  set(store: DirTreeStore): Promise<{ ok: boolean; error?: string }>;
}

export type BuildRunBackend =
  | { kind: "system" }
  | { kind: "pwsh" }
  | { kind: "git_bash" }
  | { kind: "wsl"; distro?: string }
  | { kind: "custom"; command: string };

export type EnvRow = { key: string; value: string };

export type BuildRunCommandConfig = {
  mode: "simple" | "advanced";
  commandText?: string;
  cmd?: string;
  args?: string[];
  cwd?: string;
  env?: EnvRow[];
  backend?: BuildRunBackend;
};

export type DirBuildRunConfig = {
  build?: BuildRunCommandConfig;
  run?: BuildRunCommandConfig;
};

export interface BuildRunAPI {
  get(dir: string): Promise<{ ok: boolean; cfg?: DirBuildRunConfig | null; error?: string }>;
  set(dir: string, cfg: DirBuildRunConfig | null, only: "build" | "run", guard: import("../../../electron/stores/buildRunStore").BuildRunGuard): Promise<{ ok: boolean; cfg?: DirBuildRunConfig; error?: string }>;
  exec(args: any): Promise<{ ok: boolean; error?: string }>;
}

export type GitWorktreeListEntry = {
  worktree: string;
  head?: string;
  branch?: string;
  detached?: boolean;
  locked?: boolean;
  prune?: boolean;
};

export type WorktreeMeta = {
  /** 默认操作落点 worktree 路径（通常为主 worktree；若基分支由其他 worktree 持有，则可能为该基 worktree）。 */
  repoMainPath: string;
  baseBranch: string;
  /** 创建时基分支的提交号（用于“按分叉点之后回收”的默认边界）。 */
  baseRefAtCreate?: string;
  wtBranch: string;
  createdAt: number;
};

/** 回收范围：默认仅回收分叉点之后的提交；可选完整回收。 */
export type RecycleWorktreeRange = "since_fork" | "full";

export type RecycleWorktreeErrorCode =
  | "INVALID_ARGS"
  | "META_MISSING"
  | "FORK_POINT_UNAVAILABLE"
  | "FORK_POINT_INVALID"
  | "BASE_WORKTREE_DIRTY"
  | "WORKTREE_DIRTY"
  | "BASE_WORKTREE_IN_PROGRESS"
  | "BASE_WORKTREE_LOCKED"
  | "BASE_WORKTREE_STASH_FAILED"
  | "BASE_WORKTREE_DIRTY_AFTER_STASH"
  | "RECYCLE_FAILED"
  | "UNKNOWN";

export type RecycleWorktreeWarningCode =
  | "BASE_WORKTREE_RESTORE_CONFLICT"
  | "BASE_WORKTREE_RESTORE_FAILED"
  | "BASE_WORKTREE_STASH_DROP_FAILED";

export type RecycleBaseWorktreeStashKind = "staged" | "unstaged";

export type RecycleBaseWorktreeStash = {
  kind: RecycleBaseWorktreeStashKind;
  sha: string;
  message: string;
};

export type RecycleWorktreeDetails = {
  /** 回收实际执行所在的目标 worktree 路径（字段名为兼容历史沿用）。 */
  repoMainPath?: string;
  baseBranch?: string;
  wtBranch?: string;
  originalRef?: { kind: "branch"; name: string } | { kind: "detached"; sha: string };
  stashes?: RecycleBaseWorktreeStash[];
  suggestedRestoreCommand?: string;
  stderr?: string;
  stdout?: string;
  error?: string;
};

export type RecycleWorktreeResult =
  | { ok: true; warningCode?: RecycleWorktreeWarningCode; details?: RecycleWorktreeDetails }
  | { ok: false; errorCode: RecycleWorktreeErrorCode; details?: RecycleWorktreeDetails };

export type ResetWorktreeResult =
  | { ok: true; alreadyAligned?: boolean }
  | { ok: false; needsForce?: boolean; error?: string };

export type IsWorktreeAlignedToMainResult =
  | { ok: true; aligned: boolean }
  | { ok: false; error?: string };

export type CreatedWorktree = {
  providerId: "codex" | "claude" | "gemini" | "antigravity" | "grok";
  /** 默认操作落点 worktree 路径（通常为主 worktree；若基分支由其他 worktree 持有，则可能为该基 worktree）。 */
  repoMainPath: string;
  worktreePath: string;
  baseBranch: string;
  wtBranch: string;
  index: number;
  warnings?: string[];
  postSetupCommandFailure?: { command?: string; exitCode?: number; error: string; stderr?: string };
};

export type WorktreeCreateTaskStatus = "running" | "canceling" | "canceled" | "success" | "error";

export type WorktreeCreateTaskItemStatus = "creating" | "success" | "error" | "canceled";

export type WorktreeCreateTaskItemSnapshot = {
  key: string;
  providerId: "codex" | "claude" | "gemini" | "antigravity" | "grok";
  worktreePath: string;
  wtBranch: string;
  index: number;
  status: WorktreeCreateTaskItemStatus;
  /** 当前正在执行的阶段说明，用于让进度 UI 明确显示慢在哪一步。 */
  detail?: string;
  updatedAt: number;
  error?: string;
  warnings?: string[];
};

export type WorktreeTimeoutEstimate = {
  worktreeCount: number;
  maxParallel: number;
  perWorktreeAddTimeoutMs: number;
  taskTimeoutMs: number;
  metrics: {
    trackedFileCount: number;
    checkoutFileCount: number;
    checkoutBytes: number;
    indexBytes: number;
    looseObjectBytes: number;
    packedObjectBytes: number;
    objectBytes: number;
  };
};

export type WorktreeCreateTaskSnapshot = {
  taskId: string;
  repoDir: string;
  baseBranch: string;
  instances: Array<{ providerId: "codex" | "claude" | "gemini" | "antigravity" | "grok"; count: number }>;
  copyRules: boolean;
  status: WorktreeCreateTaskStatus;
  createdAt: number;
  updatedAt: number;
  logSize: number;
  totalCount: number;
  completedCount: number;
  successCount: number;
  failedCount: number;
  allCompleted: boolean;
  worktreeStates: WorktreeCreateTaskItemSnapshot[];
  timeoutEstimate?: WorktreeTimeoutEstimate;
  error?: string;
  items?: CreatedWorktree[];
};

export type WorktreeRecycleTaskStatus = "running" | "success" | "error";

export type WorktreeRecycleTaskSnapshot = {
  taskId: string;
  worktreePath: string;
  repoMainPath: string;
  baseBranch: string;
  wtBranch: string;
  range: RecycleWorktreeRange;
  /** 可选：手动指定的分叉点引用（提交号/引用），仅在 range=since_fork 时生效。 */
  forkBaseRef?: string;
  mode: "squash" | "rebase";
  autoStashBaseWorktree: boolean;
  status: WorktreeRecycleTaskStatus;
  createdAt: number;
  updatedAt: number;
  logSize: number;
  error?: string;
  result?: RecycleWorktreeResult;
};

export type WorktreeForkPointSource = "recorded" | "merge-base";

export type GitCommitSummary = {
  /** 完整提交号。 */
  sha: string;
  /** 短提交号（用于 UI 辅助展示）。 */
  shortSha: string;
  /** 提交标题（subject，单行）。 */
  subject: string;
  /** 作者时间戳（Unix 秒）。 */
  authorDateUnix: number;
};

export type WorktreeForkPointSnapshot = {
  repoMainPath: string;
  recordedSha?: string;
  recordedCommit?: GitCommitSummary;
  recordedApplies?: boolean;
  sha: string;
  autoCommit?: GitCommitSummary;
  source: WorktreeForkPointSource;
};

export type ResolveWorktreeForkPointResult =
  | { ok: true; forkPoint: WorktreeForkPointSnapshot }
  | { ok: false; error: string; forkPoint?: Partial<WorktreeForkPointSnapshot> };

export type GitDirInfo = {
  dir: string;
  exists: boolean;
  isDirectory: boolean;
  /** WSL 暂时不可访问，允许原地重试。 */
  wslUnavailable?: boolean;
  isInsideWorkTree: boolean;
  repoRoot?: string;
  isRepoRoot: boolean;
  branch?: string;
  detached: boolean;
  /** detached 时返回 canonical HEAD hash；展示层按需自行缩写。 */
  headSha?: string;
  isWorktree: boolean;
  worktrees?: GitWorktreeListEntry[];
  mainWorktree?: string;
  error?: string;
};

export type InitGitRepositoryResult = {
  ok: boolean;
  dir: string;
  repoRoot?: string;
  branch?: string;
  alreadyRepo?: boolean;
  log?: string;
  error?: string;
};

export type WorktreeDirectoryUse = {
  inUse: boolean;
  blockedPath?: string;
  processes: Array<{ pid: number; name: string; terminalId?: string; parentTerminalId?: string }>;
};

export interface GitWorktreeAPI {
  statusBatch(dirs: string[]): Promise<{ ok: boolean; items?: GitDirInfo[]; error?: string }>;
  listBranches(repoDir: string): Promise<{ ok: boolean; repoRoot?: string; branches?: string[]; current?: string; unborn?: boolean; detached?: boolean; headSha?: string; error?: string }>;
  initRepo(args: { dir: string }): Promise<InitGitRepositoryResult>;
  getMeta(worktreePath: string): Promise<{ ok: boolean; meta?: WorktreeMeta | null; error?: string }>;
  create(args: { repoDir: string; baseBranch: string; instances: Array<{ providerId: "codex" | "claude" | "gemini" | "antigravity" | "grok"; count: number }>; copyRules?: boolean; postSetup?: WorktreePostSetupConfig }): Promise<{ ok: boolean; items?: CreatedWorktree[]; error?: string }>;
  createTaskStart(args: { repoDir: string; baseBranch: string; instances: Array<{ providerId: "codex" | "claude" | "gemini" | "antigravity" | "grok"; count: number }>; copyRules?: boolean; postSetup?: WorktreePostSetupConfig }): Promise<{ ok: boolean; taskId?: string; reused?: boolean; error?: string }>;
  createTaskGet(args: { taskId: string; from?: number }): Promise<{ ok: boolean; task?: WorktreeCreateTaskSnapshot; append?: string; error?: string }>;
  createTaskCancel(args: { taskId: string }): Promise<{ ok: boolean; alreadyFinished?: boolean; error?: string }>;
  recycleTaskStart(args: { worktreePath: string; baseBranch: string; wtBranch: string; range?: RecycleWorktreeRange; forkBaseRef?: string; mode: "squash" | "rebase"; commitMessage?: string; autoStashBaseWorktree?: boolean }): Promise<{ ok: boolean; taskId?: string; reused?: boolean; error?: string }>;
  recycleTaskGet(args: { taskId: string; from?: number }): Promise<{ ok: boolean; task?: WorktreeRecycleTaskSnapshot; append?: string; error?: string }>;
  recycle(args: { worktreePath: string; baseBranch: string; wtBranch: string; range?: RecycleWorktreeRange; forkBaseRef?: string; mode: "squash" | "rebase"; commitMessage?: string; autoStashBaseWorktree?: boolean }): Promise<RecycleWorktreeResult>;
  resolveForkPoint(args: { worktreePath: string; baseBranch: string; wtBranch: string }): Promise<ResolveWorktreeForkPointResult>;
  searchForkPointCommits(args: { worktreePath: string; wtBranch: string; query?: string; limit?: number }): Promise<{ ok: boolean; items?: GitCommitSummary[]; error?: string }>;
  validateForkPointRef(args: { worktreePath: string; wtBranch: string; ref: string }): Promise<{ ok: boolean; commit?: GitCommitSummary; error?: string }>;
  remove(args: { worktreePath: string; repoMainPathHint?: string; deleteBranch?: boolean; forceDeleteBranch?: boolean; forceRemoveWorktree?: boolean;
    checkOnly?: boolean; controlId?: string; worktreeIdentity?: string }): Promise<import("../../../electron/git/worktreeOps").RemoveWorktreeResult>;
  inspectDirectoryUse(dir: string): Promise<WorktreeDirectoryUse | null>;
  openDirectoryUseTool(tool: "taskManager" | "resourceMonitor"): Promise<{ ok: boolean }>;
  reset(args: { worktreePath: string; targetRef?: string; force?: boolean }): Promise<ResetWorktreeResult>;
  /** 在已存在 worktree 上应用项目级保留项和命令。 */
  applyPostSetup(args: WorktreePostSetupApplyRequest): Promise<WorktreePostSetupApplyResult>;
  isAlignedToMain(args: { worktreePath: string; targetRef?: string }): Promise<IsWorktreeAlignedToMainResult>;
  autoCommit(args: { worktreePath: string; message: string }): Promise<{ ok: boolean; committed: boolean; error?: string }>;
  openExternalTool(dir: string): Promise<{ ok: boolean; error?: string }>;
  openTerminal(dir: string, admin?: boolean): Promise<{ ok: boolean; error?: string }>;
}

export interface GitFeatureAPI {
  call(args: { action: string; payload?: any; requestId?: number }): Promise<{ ok: boolean; data?: any; error?: string }>;
  onProgress?(handler: (payload: { requestId: number; action: string; repoRoot?: string; message: string; detail?: string; updateSession?: GitUpdateSessionProgressSnapshot; branchPopup?: unknown }) => void): () => void;
}

export interface GitWorkbenchAPI {
  snapshot?: {
    /** 读取同一主进程生命周期内的 Git 工作台热会话快照。 */
    get(args: { tabId: string; repoRoot?: string }): Promise<{ ok: boolean; snapshot?: any | null; repoRoot?: string; updatedAt?: number; error?: string }>;
    /** 写入 Git 工作台热会话快照；仅用于小型结构化状态，不持久化大 diff。 */
    put(args: { tabId: string; repoRoot: string; snapshot: any }): Promise<{ ok: boolean; updatedAt?: number; count?: number; error?: string }>;
    /** 删除指定 Git 工作台热会话快照。 */
    delete(args: { tabId: string; repoRoot: string }): Promise<{ ok: boolean; deleted?: boolean; error?: string }>;
  };
  /**
   * 请求宿主打开 GitWorkbench；可按公共 actionId 触发提交、提交并推送、拉取、获取、推送、更新项目、冲突解决、搁置等入口。
   */
  show(args: {
    actionId?: string;
    projectId?: string;
    projectPath?: string;
    prefillCommitMessage?: string;
    focusCommitMessage?: boolean;
    selectCommitMessage?: boolean;
    requestId?: number;
  }): Promise<{ ok: boolean; error?: string }>;
  /**
   * 监听主进程转发的 GitWorkbench 打开请求，供 App 宿主统一切 tab 并下发到具体工作台实例。
   */
  onShowRequest?(handler: (payload: {
    actionId?: string;
    projectId?: string;
    projectPath?: string;
    prefillCommitMessage?: string;
    focusCommitMessage?: boolean;
    selectCommitMessage?: boolean;
    requestId?: number;
    receivedAt?: number;
  }) => void): () => void;
}

export type HistoryFavoriteEntry = {
  filePath: string;
  providerId?: string;
  id?: string;
  addedAt: number;
};

export type EmptyHistorySessionCandidate = {
  id: string;
  providerId: import("../../../electron/indexer").ProviderId;
  title: string;
  rawDate?: string;
  date: number;
  filePath: string;
  sizeKB?: number;
};

export interface HistoryAPI {
  /** 按已索引编号同步历史别名和引擎标题，不生成标题或接收文件路径。 */
  titles(requests: import("../../../electron/agentSessions/titles").AgentTitleRequest[]): Promise<{ ok: boolean; titles?: import("../../../electron/agentSessions/titles").AgentSessionTitle[]; error?: string }>;
  detailOpen(args: { filePath: string; requestId: string; providerId?: import("../../../electron/history-detail/contracts").DetailProvider }): Promise<import("../../../electron/history-detail/contracts").DetailReply<import("../../../electron/history-detail/contracts").DetailSnapshot>>;
  detailPreview(args: { filePath: string; providerId?: import("../../../electron/history-detail/contracts").DetailProvider }): Promise<import("../../../electron/history-detail/contracts").DetailReply<import("../../../electron/history-detail/contracts").DetailView[]>>;
  detailCacheInfo(): Promise<import("../../../electron/history-detail/contracts").DetailReply<import("../../../electron/history-detail/contracts").DetailCacheInfo>>;
  detailCacheClear(): Promise<import("../../../electron/history-detail/contracts").DetailReply<import("../../../electron/history-detail/contracts").DetailCacheClear>>;
  onDetailCacheChanged(callback: () => void): () => void;
  detailQuery(args: { token: string; requestId: string; query: import("../../../electron/history-detail/contracts").DetailQuery }): Promise<import("../../../electron/history-detail/contracts").DetailReply<import("../../../electron/history-detail/contracts").DetailQueryResult>>;
  detailPage(args: { token: string; queryId: string; indices: number[]; requestId: string }): Promise<import("../../../electron/history-detail/contracts").DetailReply<import("../../../electron/history-detail/contracts").DetailView[]>>;
  /** 批量确认历史正文相对引用，确实未找到时可单独查询 Git。 */
  resolvePaths(args: { base: string; token?: string; trackedOnly?: boolean; items: import("../../../electron/history-detail/contracts").HistoryPathRequest[] }): Promise<import("../../../electron/history-detail/contracts").DetailReply<import("../../../electron/history-detail/contracts").HistoryPathResult[]>>;
  /** 用系统默认应用打开当前历史内容块的临时副本。 */
  openMarkdown(text: string): Promise<import("../../../electron/history-detail/contracts").DetailReply<void>>;
  detailOutput(args: { token: string; action: "copy" | "export"; filter: Record<string, boolean>; header: string; filename: string }): Promise<import("../../../electron/history-detail/contracts").DetailReply<{ cancelled: boolean }>>;
  detailCancel(args: { requestId: string }): Promise<{ ok: boolean }>;
  detailClose(args: { token: string }): Promise<{ ok: boolean }>;
  list(args: {
    scope?: "current_project" | "project_group" | "all_sessions";
    projectWslPath?: string;
    projectWinPath?: string;
    groupProjectWslPaths?: string[];
    groupProjectWinPaths?: string[];
    limit?: number;
    offset?: number;
    after?: import("../../../electron/agentSessions/shared/sessionPagination").HistoryPageCursor;
    /** 后台刷新已显示的列表时，未补齐的索引需用磁盘复核。 */
    verifyPage?: boolean;
    /** 首屏可提前返回未补齐的索引，避免被动浏览触发磁盘扫描。 */
    preferIndex?: boolean;
    historyRoot?: string;
    recoveryHint?: {
      providerId?: string;
      threadId?: string;
      sessionId?: string;
      cwd?: string;
      startedAt?: number;
      verifyTurn?: boolean;
    };
    /** 仅返回已收藏的历史（在分页前过滤）。 */
    favoritesOnly?: boolean;
    /** 非空时搜索整个已索引范围，最多返回最近 300 个匹配。 */
    query?: string;
    /** 正文独立查询，摘要结果先返回。 */
    contentSearch?: boolean;
    /** 联动按显示标题或会话编号精确查询，关键词模式按设置补查正文。 */
    controlSearch?: "query" | "title" | "id";
    controlProvider?: HistorySummary["providerId"];
  }): Promise<{ ok: boolean; sessions?: HistorySummary[]; matchedSession?: HistorySummary | null;
    matchedInput?: { at: number; text: string; turnId?: string };
    /** 本页子代理需要的页外父会话，不占用分页名额。 */
    parents?: HistorySummary[];
    nextCursor?: import("../../../electron/agentSessions/shared/sessionPagination").HistoryPageCursor;
    searchLimited?: boolean; summaryPending?: boolean;
    bodyStatus?: import("../../../electron/historySessionSearch").SessionSearchStatus;
    bodyProgress?: import("../../../electron/historySessionSearch").SessionSearchProgress; error?: string }>;
  /** 启停当前档案的正文索引。 */
  setBodySearchEnabled(enabled: boolean): Promise<{ ok: boolean }>;
  /** 正文更新后通知可见搜索刷新。 */
  onBodyIndexUpdated(handler: () => void): () => void;
  /** 读取历史收藏列表。 */
  listFavorites(): Promise<{ ok: boolean; items?: HistoryFavoriteEntry[]; error?: string }>;
  /** 读取本应用内的会话别名。 */
  listCustomTitles(): Promise<{ ok: boolean; items?: [string, string][]; error?: string }>;
  /** 保存会话别名，空字符串恢复自动标题。 */
  renameSession(args: { providerId: string; id: string; title: string }): Promise<{ ok: boolean; key?: string; title?: string; error?: string }>;
  /** 收藏或取消收藏一条历史，返回最新收藏列表。 */
  setFavorite(args: { filePath: string; providerId?: string; id?: string; favorite: boolean }): Promise<{ ok: boolean; items?: HistoryFavoriteEntry[]; error?: string }>;
  read(args: { filePath: string; providerId?: "codex" | "claude" | "gemini" | "antigravity" | "grok"; forceParse?: boolean }): Promise<{ id: string; title: string; date: number; messages: HistoryMessage[]; skippedLines: number; providerId?: "codex" | "claude" | "gemini" | "antigravity" | "grok" }>;
  revertTurnDiff(args: { projectWinPath: string; diffText: string; cwd?: string; operation?: "undo" | "reapply" }): Promise<
    | { ok: true; repoRoot: string }
    | { ok: false; code: "invalid_request" | "project_not_found" | "not_git_repo" | "conflict" | "apply_failed"; error: string }
  >;
  findEmptySessions(): Promise<{ ok: boolean; candidates?: EmptyHistorySessionCandidate[]; networkIncomplete?: true; error?: string }>;
  getCodexRelationPlan(args: { filePath: string }): Promise<{ ok: boolean; plan?: CodexRelationDeletePlan; error?: string }>;
  deleteCodexRelation(args: { filePath: string; version: string; mode: "current" | "tree" }): Promise<{ ok: boolean; code?: "unsupported_plan" | "stale_plan" | "external_references" | "reference_scan_incomplete" | "empty_selection"; plan?: CodexRelationDeletePlan; results?: Array<{ filePath: string; ok: boolean; notFound?: boolean; error?: string }>; summary?: { ok: number; notFound: number; failed: number }; error?: string }>;
  findOrphanedCodexSubagents(): Promise<{ ok: boolean; candidates?: OrphanedCodexSubagentCandidate[]; error?: string }>;
  deleteOrphanedCodexSubagents(args: { filePaths: string[]; versions?: Record<string, string> }): Promise<{ ok: boolean; results?: Array<{ filePath: string; ok: boolean; notFound?: boolean; error?: string }>; summary?: { ok: number; notFound: number; failed: number; skipped: number }; error?: string }>;
  trash(args: { filePath: string }): Promise<{ ok: true; notFound?: boolean } | { ok: false; error: string }>;
  trashMany(args: { filePaths: string[]; scope?: "sessions" | "empty" }): Promise<{ ok: boolean; code?: "stale_plan" | "external_references" | "reference_scan_incomplete"; results?: Array<{ filePath: string; ok: boolean; notFound?: boolean; error?: string }>; summary?: { ok: number; notFound: number; failed: number }; error?: string }>;
  onIndexAdd?(handler: (payload: { items: HistorySummary[] }) => void): () => void;
  onIndexUpdate?(handler: (payload: { item: HistorySummary; titleOnly?: boolean }) => void): () => void;
  onIndexRemove?(handler: (payload: { filePath: string }) => void): () => void;
  onIndexInvalidate?(handler: (payload: { reason?: string }) => void): () => void;
}

export interface SettingsAPI {
  getLoginStatus?(): Promise<{ status: LoginStatus; supported: boolean }>;
  onTray?(handler: (value: TraySettings & Pick<AppSettings, "capture">) => void): () => void;
  get(): Promise<AppSettings>;
  update(partial: Partial<Omit<AppSettings, "capture">> & { capture?: import("../../../electron/captureSettings").CapturePatch }): Promise<AppSettings>;
  resolveRuntimeEnv?(args: { terminal?: TerminalMode; distro?: string }): Promise<{ ok: boolean; terminal?: TerminalMode; distro?: string; changed?: boolean; reason?: string; availableDistros?: string[]; error?: string }>;
  checkRuntimeCli?(args: { terminal?: TerminalMode; distro?: string; startupCmd?: string }): Promise<{ ok: boolean; cli?: string; terminal?: TerminalMode; distro?: string; reason?: string; error?: string }>;
  codexRoots(): Promise<string[]>;
  createGlobalRule(args: { providerId: BuiltInSessionProviderId; root: string }): Promise<{ ok: boolean; error?: string }>;
  sessionRoots?(args: { providerId: BuiltInSessionProviderId }): Promise<string[]>;
}

export interface OnboardingAPI {
  get(): Promise<{ ok: boolean; state?: OnboardingSettings; error?: string }>;
  update(partial: Partial<OnboardingSettings>): Promise<{ ok: boolean; state?: OnboardingSettings; error?: string }>;
}

export interface StorageAPI {
  getAppDataInfo(): Promise<{
    ok: boolean;
    path: string;
    totalBytes: number;
    dirCount: number;
    fileCount: number;
    collectedAt: number;
    error?: string;
  }>;
  clearAppData(args?: { preserveSettings?: boolean }): Promise<{
    ok: boolean;
    path: string;
    bytesBefore: number;
    bytesAfter: number;
    bytesFreed: number;
    removedEntries: number;
    skippedEntries: number;
    errors?: Array<{ name: string; message: string }>;
    error?: string;
    scheduled?: boolean;
    note?: string;
  }>;
  purgeAppDataAndQuit(): Promise<{
    ok: boolean;
    path: string;
    bytesBefore: number;
    bytesAfter: number;
    bytesFreed: number;
    removedEntries: number;
    skippedEntries: number;
    errors?: Array<{ name: string; message: string }>;
    error?: string;
    scheduled?: boolean;
    note?: string;
  }>;
  listAutoProfiles(): Promise<{
    ok: boolean;
    baseUserData: string;
    currentUserData: string;
    count: number;
    totalBytes: number;
    items: Array<{
      profileId: string;
      dirName: string;
      path: string;
      totalBytes: number;
      dirCount: number;
      fileCount: number;
      collectedAt: number;
      isCurrent: boolean;
    }>;
    error?: string;
  }>;
  purgeAutoProfiles(args?: { includeCurrent?: boolean }): Promise<{
    ok: boolean;
    total: number;
    removed: number;
    skipped: number;
    busy: number;
    notFound: number;
    bytesFreed: number;
    errors?: Array<{ profileId: string; path: string; message: string }>;
    error?: string;
  }>;
  listWorktreeProfiles(): Promise<{
    ok: boolean;
    baseUserData: string;
    currentUserData: string;
    count: number;
    totalBytes: number;
    items: Array<{
      profileId: string;
      dirName: string;
      path: string;
      totalBytes: number;
      dirCount: number;
      fileCount: number;
      collectedAt: number;
      isCurrent: boolean;
    }>;
    error?: string;
  }>;
  purgeWorktreeProfiles(args?: { includeCurrent?: boolean }): Promise<{
    ok: boolean;
    total: number;
    removed: number;
    skipped: number;
    busy: number;
    notFound: number;
    bytesFreed: number;
    errors?: Array<{ profileId: string; path: string; message: string }>;
    error?: string;
  }>;
}

export type CodexAccountInfo = {
  authMode?: string | null;
  accountId: string | null;
  userId: string | null;
  email: string | null;
  plan: string | null;
};

export type CodexRateLimitWindow = {
  usedPercent: number | null;
  limitWindowSeconds: number | null;  // 原始字段（秒），UI 层转换为分钟/小时/天
  resetAfterSeconds: number | null;   // 原始字段，统一命名
  resetsAt?: number | null;
};

export type CodexRateLimitSnapshot = {
  primary: CodexRateLimitWindow | null;
  secondary: CodexRateLimitWindow | null;
};

export type CodexAuthBackupItem = {
  id: string;
  createdAt: number;
  updatedAt: number;
  runtimeKey: string;
  signature: string;
  status: "signed_in" | "signed_out";
  accountId: string | null;
  userId: string | null;
  email: string | null;
  plan: string | null;
  reason: string;
};

export type ClaudeUsageWindow = {
  remainingPercent: number | null;
  usedPercent: number | null;
  resetText?: string | null;
  resetAt?: number | null;
};

export type ClaudeUsageSnapshot = {
  providerId: "claude";
  accountEmail?: string;
  planName?: string;
  source: "oauth-api" | "oauth-api-cache" | "ccline-cache" | "tmux-capture";
  collectedAt: number;
  cachedAt?: number | null;
  resetAt?: number | null;
  windows: {
    fiveHour: ClaudeUsageWindow;
    sevenDay: ClaudeUsageWindow;
    weekOpus?: ClaudeUsageWindow | null;
  };
};

export type GeminiQuotaBucket = {
  remainingAmount?: string;
  remainingFraction?: number;
  resetTime?: string;
  tokenType?: string;
  modelId?: string;
};

export type GeminiQuotaSnapshot = {
  providerId: "gemini";
  accountEmail?: string;
  collectedAt: number;
  projectId?: string | null;
  tierId?: string | null;
  buckets: GeminiQuotaBucket[];
};

export type AntigravityUsageWindow = {
  label: string;
  groupName?: string | null;
  bucketId?: string | null;
  modelId?: string | null;
  remainingPercent: number | null;
  usedPercent: number | null;
  resetText?: string | null;
  resetAt?: number | null;
  usageKnown: boolean;
};

export type AntigravityUsageSnapshot = {
  providerId: "antigravity";
  source: "app-local" | "agy-cli" | "ide-local" | "launched-agy" | "local";
  rawSource: "quota-summary" | "user-status" | "command-model-configs";
  collectedAt: number;
  accountEmail?: string | null;
  planName?: string | null;
  windows: AntigravityUsageWindow[];
};

export type GrokUsageSnapshot = {
  providerId: "grok";
  source: "billing-api" | "billing-cache" | "grok-cli";
  accountId?: string;
  collectedAt: number;
  updatedAt: number;
  accountEmail: string | null;
  subscriptionTier: string | null;
  quota: {
    usedPercent: number | null;
    periodType: string | null;
    periodStartAt: number | null;
    periodEndAt: number | null;
    includedUsedCents: number | null;
    includedLimitCents: number | null;
    onDemandEnabled: boolean | null;
    onDemandUsedCents: number | null;
    onDemandCapCents: number | null;
    prepaidBalanceCents: number | null;
    isUnifiedBillingUser: boolean | null;
  };
};

export type SubscriptionAccount = {
  id: string;
  email?: string | null;
  plan?: string | null;
  snapshot?: ClaudeUsageSnapshot | GeminiQuotaSnapshot | AntigravityUsageSnapshot | GrokUsageSnapshot;
  observedAt?: number;
  expired?: boolean;
};

export interface CodexAPI {
  getAccountInfo(source?: "settings"): Promise<{ ok: boolean; info?: CodexAccountInfo; recovery?: CodexAccountInfo; checkDaemon?: boolean; runtimeId?: string; error?: string }>;
  getRateLimit(source?: "settings"): Promise<{ ok: boolean; snapshot?: CodexRateLimitSnapshot; info?: CodexAccountInfo; runtimeId?: string; error?: string }>;
  /** 在后台准备当前项目的 Ultrafast 清单。 */
  warmUltrafastCatalog(args: {
    wslPath?: string; winPath?: string; enabling?: boolean; terminal?: string; distro?: string; startupCmd?: string;
    terminalProxyEnabled?: boolean;
  }): Promise<boolean>;
  listAuthBackups(): Promise<{ ok: boolean; items?: CodexAuthBackupItem[]; error?: string }>;
  getBackupUsage(id: string): Promise<{ ok: boolean; snapshot?: CodexRateLimitSnapshot; expired?: boolean }>;
  inspectDaemon(runtimeId?: string): Promise<{ ok: true; ticket: string; runtime: string; terminals: string[] } | { ok: false }>;
  restartDaemon(ticket: string): Promise<{ ok: boolean }>;
  beforeLogin(args: { expected: CodexAccountInfo | null; runtimeId?: string }): Promise<{ ok: boolean; error?: string }>;
  onLoginComplete(callback: () => void): () => void;
  applyAuthBackup(args: { id: string; expected: CodexAccountInfo | null; runtimeId?: string }): Promise<{ ok: boolean; error?: string }>;
  deleteAuthBackup(args: { id: string }): Promise<{ ok: boolean; error?: string }>;
}

export interface ClaudeAPI {
  getUsage(source?: "settings"): Promise<{ ok: boolean; snapshot?: ClaudeUsageSnapshot; apiKey?: boolean; distro?: string; error?: string }>;
}

export interface GeminiAPI {
  getUsage(source?: "settings"): Promise<{ ok: boolean; snapshot?: GeminiQuotaSnapshot; apiKey?: boolean; distro?: string; error?: string }>;
}

/** Antigravity API Key 配置（不含 Key 本身，只有掩码提示）。 */
export type AntigravityKeyProfile = {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  keyHint: string;
};

/** activeId 为空串表示使用 agy 的官方登录。 */
export type AntigravityKeyProfilesState = {
  activeId: string;
  profiles: AntigravityKeyProfile[];
};

export type AntigravityKeyProfilesResult = { ok: boolean; state?: AntigravityKeyProfilesState; error?: string };

export interface AntigravityAPI {
  getUsage(source?: "settings"): Promise<{ ok: boolean; snapshot?: AntigravityUsageSnapshot; apiKey?: boolean; distro?: string; error?: string }>;
  keys: {
    list(): Promise<AntigravityKeyProfilesResult>;
    /** 编辑时 apiKey 留空表示保留原 Key。 */
    save(input: { id?: string; name: string; apiKey?: string; baseUrl?: string; model?: string }): Promise<AntigravityKeyProfilesResult>;
    remove(args: { id: string }): Promise<AntigravityKeyProfilesResult>;
    setActive(args: { id: string }): Promise<AntigravityKeyProfilesResult>;
  };
}

export interface GrokAPI {
  getUsage(source?: "settings"): Promise<{ ok: boolean; snapshot?: GrokUsageSnapshot; apiKey?: boolean; runtimeId?: string; distro?: string; error?: string }>;
}

export type ProjectPreferredIde = BuiltinIdeId;

export interface NotificationsAPI {
  turn?(id: string, action: "attach" | "release" | "prepare" | "start" | "append" | "finish" | "tray" | "resume" | "cancel", at?: number, value?: string, name?: string): Promise<boolean>;
  setBadgeCount(count: number): void;
  /** 同步任务栏角标状态；错误优先，其次完成数量，最后运行中提示。 */
  setTaskbarBadgeState?(state: { tasks?: TrayTask[]; errorCount?: number; hasError?: boolean; completedCount?: number; runningCount?: number; hasRunningTask?: boolean }): void;
  showAgentCompletion(payload: { tabId: string; turn?: number; provider?: string; session?: string; tabName?: string; projectName?: string; preview?: string; title: string; body: string; appTitle?: string }): void;
  focusTab(tabId: string): void;
  /** 监听外部完成及等待输入通知，通过 notificationKind 区分，复用现有会话路由。 */
  onExternalAgentComplete?(handler: (payload: { inputKind?: "question" | "approval"; notificationKind?: "attention" | "started" | "interrupted" | "failed"; providerId?: "codex" | "gemini" | "claude" | "antigravity" | "grok"; tabId?: string; envLabel?: string; preview?: string; previewEscapedWhitespace?: boolean; timestamp?: string; eventId?: string; hookEventName?: string; completionKind?: "agent" | "subagent"; agentType?: string; agentId?: string; threadId?: string; turnId?: string; cwd?: string; transcriptPath?: string; sqliteHome?: string }) => void): () => void;
  onFocusTab?(handler: (payload: { tabId: string }) => void): () => void;
}

export interface UtilsAPI {
  inputWindows(): Promise<{ ok: boolean; items?: import("../../../electron/inputTools").InputWindow[] }>;
  pickInputWindow(): Promise<{ ok: boolean; item?: import("../../../electron/inputTools").InputWindow }>;
  cancelInputWindowPick(): void;
  inputSkills(args: Parameters<typeof import("../../../electron/inputTools").listInputSkills>[0]): Promise<{ ok: boolean; items?: import("../../../electron/inputTools").InputSkill[] }>;
  /** 探测当前 Gemini CLI 版本对应的外部编辑器快捷键策略。 */
  resolveGeminiExternalEditorShortcut(args: {
    terminal?: TerminalMode;
    distro?: string;
    startupCmd?: string;
  }): Promise<{
    ok: boolean;
    shortcut?: "ctrlG" | "ctrlX" | "auto";
    version?: string;
    command?: string;
    error?: string;
  }>;
  /**
   * 中文说明：为当前 tab 预创建 Gemini WSL 外部编辑器所需 env 与会话文件。
   * - 仅影响 CodexFlow 打开的当前 PTY；
   * - 仅在超长文本命中阈值时由渲染层启用。
   */
  prepareGeminiWslEditorEnv(args: {
    tabId: string;
    distro: string;
  }): Promise<{ ok: boolean; env?: Record<string, string>; sourcePath?: string; statusPath?: string; error?: string }>;
  /** 写入本次 Gemini WSL 外部编辑器发送使用的 source/status 文件。 */
  writeGeminiWslEditorSource(args: {
    tabId: string;
    distro: string;
    content: string;
  }): Promise<{ ok: boolean; requestId?: string; sourcePath?: string; statusPath?: string; error?: string }>;
  /** 读取指定 tab 的 Gemini WSL 外部编辑器执行状态。 */
  readGeminiWslEditorStatus(args: {
    tabId: string;
    distro: string;
  }): Promise<{
    ok: boolean;
    status?: {
      state?: "idle" | "pending" | "done" | "error";
      requestId?: string;
      bufferPath?: string;
      message?: string;
      updatedAt?: string;
    } | null;
    error?: string;
  }>;
  /** 普通调试日志：受 `global.diagLog` 控制。 */
  perfLog(text: string): Promise<{ ok: boolean; error?: string }>;
  /** 白屏/强制刷新关键日志：受 `global.whiteScreenLog` 控制，默认开启。 */
  perfLogCritical(text: string): Promise<{ ok: boolean; error?: string }>;
  getWindowsInfo(): Promise<{ ok: boolean; platform?: string; buildNumber?: number; backend?: string; conptyAvailable?: boolean; error?: string }>;
  copyText(text: string): Promise<{ ok: boolean; error?: string }>;
  /** 将路径转换为当前系统可直接使用的剪贴板格式。 */
  normalizePathForClipboard(p: string): Promise<{ ok: boolean; path?: string; error?: string }>;
  readText(): Promise<{ ok: boolean; text?: string; error?: string }>;
  /** 获取本地文件的真实路径，内存文件没有路径。 */
  getPathForFile(file: File): string;
  readClipboardFiles(): Promise<{ ok: true; paths: string[] } | { ok: false; error: "unavailable" | "read-failed" }>;
  /** 将指定本地普通文件的 UTF-8 文本内容复制到系统剪贴板。 */
  copyFileContents(p: string): Promise<{ ok: boolean; error?: string }>;
  saveText(content: string, defaultPath?: string): Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
  fetchJson(args: { url: string; timeoutMs?: number; headers?: Record<string, string> }): Promise<{ ok: boolean; status?: number; data?: any; error?: string; raw?: string }>;
  showInFolder(p: string): Promise<{ ok: boolean; openedDir?: string; error?: string }>;
  openPath(p: string): Promise<{ ok: boolean; error?: string }>;
  /** 临时指定编辑器时只接受内置标识，路径取自已保存的设置。 */
  openPathAtPosition(p: string, pos?: { line?: number; column?: number; projectPath?: string; editorOnly?: boolean; builtinId?: BuiltinIdeId }): Promise<{ ok: boolean; fallback?: boolean; editorUnavailable?: boolean; error?: string }>;
  detectEditor(id: BuiltinIdeId, refresh?: boolean): Promise<{ ok: boolean; path?: string; protocol?: boolean; error?: string }>;
  getProjectPreferredIde(projectPath: string): Promise<{ ok: boolean; config?: ProjectIdePreference | null; global?: IdeOpenSettings; ideId?: ProjectPreferredIde | null; error?: string }>;
  /** 设置或清除指定项目根目录的 IDE 绑定（清除时需显式传入 null）。 */
  setProjectPreferredIde(projectPath: string, config: ProjectIdePreference | ProjectPreferredIde | null): Promise<{ ok: boolean; error?: string }>;
  openExternalUrl(url: string): Promise<{ ok: boolean; error?: string }>;
  openExternalConsole(args: { admin?: boolean; terminal?: TerminalMode; wslPath?: string; winPath?: string; distro?: string; startupCmd?: string; title?: string; providerId?: string; source?: "accountLogin"; loginHint?: string; loginTicket?: string; runtimeId?: string }): Promise<{ ok: boolean; error?: string }>;
  // 兼容旧名
  openExternalWSLConsole?(args: { wslPath?: string; winPath?: string; distro?: string; startupCmd?: string }): Promise<{ ok: boolean; error?: string }>;
  pathExists(p: string, dirOnly?: boolean, windowsTerminal?: 'internal' | 'external'): Promise<{ ok: boolean; exists?: boolean; isDirectory?: boolean; isFile?: boolean; error?: string }>;
  /** 获取当前用户主目录路径（轻量）。 */
  getHomeDir(): Promise<{ ok: boolean; homeDir?: string; error?: string }>;
  chooseFolder(args?: {
    title?: string;
    defaultPath?: string;
    multiSelections?: boolean;
  }): Promise<{ ok: boolean; path?: string; paths?: string[]; canceled?: boolean; error?: string }>;
  chooseFiles(args?: {
    title?: string;
    defaultPath?: string;
    multiSelections?: boolean;
    filters?: Array<{ name: string; extensions: string[] }>;
  }): Promise<{ ok: boolean; paths?: string[]; canceled?: boolean; error?: string }>;
  debugTermGet(): Promise<{ ok: boolean; enabled?: boolean; error?: string }>;
  debugTermSet(enabled: boolean): Promise<{ ok: boolean; error?: string }>;
  /** 列出系统已安装字体名称（Windows）。其他平台返回空数组。 */
  listFonts(): Promise<string[]>;
  /** 列出系统字体详情：包含路径与是否等宽（基于字体表元数据判定）。 */
  listFontsDetailed(): Promise<Array<{ name: string; file?: string; monospace: boolean }>>;
  /** 检测系统是否安装 PowerShell 7（pwsh）。仅 Windows 返回可用性与路径。 */
  detectPwsh(): Promise<{ ok: boolean; available?: boolean; path?: string; error?: string }>;
}

// 仅声明渲染层使用到的最小 API（与 preload.ts 暴露保持一致）
export interface WslAPI {
  listDistros(): Promise<{ ok: boolean; distros: string[]; error?: string }>;
}

export interface FileIndexAPI {
  ensureIndex(args: { root: string; excludes?: string[] }): Promise<{ ok: boolean; total?: number; updatedAt?: number; error?: string }>;
  getAllCandidates(root: string): Promise<{ ok: boolean; items?: Array<{ rel: string; isDir: boolean }>; error?: string }>;
  /**
   * 主进程侧 @ 搜索（仅返回 topN）。
   * 目的：避免把全量候选列表跨进程传到渲染层/Worker，导致大仓库下的内存峰值与页面刷新。
   */
  searchAt(args: {
    root: string;
    query: string;
    scope?: "all" | "files" | "dirs" | "rule";
    limit?: number;
    excludes?: string[];
  }): Promise<{
    ok: boolean;
    items?: Array<{
      categoryId: "files" | "rule";
      rel: string;
      isDir: boolean;
      score: number;
      groupKey?: "pinned" | "legacy" | "dynamic";
    }>;
    total?: number;
    updatedAt?: number;
    error?: string;
  }>;
  setActiveRoots(roots: string[]): Promise<{ ok: boolean; closed?: number; remain?: number; trimmed?: number; error?: string }>;
  onChanged?: (handler: (payload: { root: string; reason?: string; adds?: { rel: string; isDir: boolean }[]; removes?: { rel: string; isDir: boolean }[] }) => void) => () => void;
}

export interface GitRepoWatchAPI {
  setActiveRoots(roots: string[]): Promise<{ ok: boolean; opened?: number; closed?: number; remain?: number; error?: string }>;
  onChanged?: (handler: (payload: { repoRoot: string; reason: string; paths: string[] }) => void) => () => void;
}

export interface ImagesAPI {
  saveCapture(args: { bytes: Uint8Array; options: Omit<Parameters<ImagesAPI["saveDataURL"]>[0], "dataURL"> }): ReturnType<ImagesAPI["saveDataURL"]>;
  /** 更新未发送草稿引用的图片路径。 */
  retainDrafts(paths: string[]): void;
  saveDataURL(args: { dataURL: string; projectWinRoot?: string; projectWslRoot?: string; projectName?: string; ext?: string; prefix?: string; providerId?: string; runtimeEnv?: TerminalMode; distro?: string }): Promise<{ ok: boolean; winPath?: string; wslPath?: string; fileName?: string; error?: string }>;
  clipboardHasImage(): Promise<{ ok: boolean; has?: boolean; error?: string }>;
  saveFromClipboard(args: { projectWinRoot?: string; projectWslRoot?: string; projectName?: string; prefix?: string; providerId?: string; runtimeEnv?: TerminalMode; distro?: string }): Promise<{ ok: boolean; winPath?: string; wslPath?: string; fileName?: string; error?: string }>;
  copyToClipboard(args: { localPath?: string; src?: string; fallbackSrc?: string }): Promise<{ ok: boolean; error?: string }>;
  materializePreviewURL(args: { src?: string }): Promise<{ ok: boolean; src?: string; mimeType?: string; error?: string }>;
  trash(args: { winPath: string }): Promise<{ ok: boolean; error?: string }>;
}

export interface AppAPI {
  /**
   * 本次主进程启动的唯一标识（跨 reload 稳定）。
   * 用途：渲染层区分“渲染 reload/HMR”与“应用重启”，避免重启后恢复失效的控制台绑定。
   */
  bootId: string;
  /** 当前渲染窗口的身份信息。 */
  window: AppWindowMeta;
  /** 仅恢复当前前台窗口内页面的键盘焦点。 */
  recoverInputFocus?(): Promise<{ ok: boolean }>;
  getVersion(): Promise<string>;
  getPaths(): Promise<{ licensePath?: string; noticePath?: string }>;
  /** 应用品牌资源，用于自绘标题栏。 */
  getBrandAssets?(): Promise<{ ok: boolean; error?: string } & AppBrandAssets>;
  /** 仅 Windows：设置原生标题栏主题（light/dark） */
  setTitleBarTheme?(theme: { mode: 'light' | 'dark'; source?: ThemeSetting } | 'light' | 'dark'): Promise<{ ok: boolean; error?: string }>;
  /** 控制当前窗口。 */
  controlWindow?(action: AppWindowControlAction): Promise<{ ok: boolean; isMaximized?: boolean; error?: string }>;
  /** 读取当前窗口状态。 */
  getWindowState?(): Promise<{ ok: boolean; isMaximized?: boolean; error?: string }>;
  /** 监听当前窗口状态变化。 */
  onWindowStateChanged?(handler: (payload: AppWindowStatePayload) => void): () => void;
  /** 主进程发起的“退出确认”请求（用于渲染进程自定义弹窗样式） */
  revealCaptureError?(): void;
  trayReady?(): void;
  onTrayCommand?(handler: (command: TrayCommand) => void): () => void;
  reportHistoryScope?(args: import("../../../electron/trayState").TrayHistoryScope): void;
  reportReducedMotion?(value: boolean): void;
  onQuitConfirm?(handler: (payload: QuitOptions & { token: string; count: number }) => void): () => void;
  /** 回复主进程的“退出确认”结果 */
  respondQuitConfirm?(token: string, choice: QuitChoice): Promise<{ ok: boolean; error?: string }>;
  /** 创建一个用于承载独立标签页的新窗口。 */
  createDetachedTabWindow?(options?: CreateDetachedTabWindowOptions): Promise<{ ok: boolean; windowId?: string; error?: string }>;
  /** 创建桌面级标签拖拽预览浮层。 */
  createTabDragPreviewWindow?(options?: CreateTabDragPreviewWindowOptions): Promise<{ ok: boolean; windowId?: string; error?: string }>;
  /** 更新桌面级标签拖拽预览浮层。 */
  updateTabDragPreviewWindow?(options: UpdateTabDragPreviewWindowOptions): Promise<{ ok: boolean; error?: string }>;
  /** 关闭桌面级标签拖拽预览浮层。 */
  closeTabDragPreviewWindow?(options?: CloseTabDragPreviewWindowOptions): Promise<{ ok: boolean; closed?: boolean; error?: string }>;
  /** 监听应用窗口关闭事件。 */
  onWindowClosed?(handler: (payload: AppWindowClosedPayload) => void): () => void;
}

export interface TabDragPreviewAPI {
  /** 监听主进程推送的拖拽预览状态。 */
  onUpdate(handler: (payload: TabDragPreviewWindowState) => void): () => void;
}

export interface EnvAPI {
  getMeta(): Promise<{ ok: boolean; isDev?: boolean; devServerUrl?: string | null; protocol?: string; error?: string }>;
}

export interface I18nAPI {
  getLocale(): Promise<{ ok: boolean; locale?: string; error?: string }>;
  setLocale(locale: string): Promise<{ ok: boolean; locale?: string; error?: string }>;
  onLocaleChanged?(handler: (payload: { locale: string }) => void): () => void;
  userLocales?: {
    dir(): Promise<{ ok: boolean; dir?: string; error?: string }>;
    list(): Promise<{ ok: boolean; languages?: string[]; error?: string }>;
    read(lng: string, ns: string): Promise<{ ok: boolean; data?: any; error?: string }>;
  }
}

declare global {
  interface Window {
    recorder?: { call<T=void>(op:string,value?:unknown):Promise<T>; listen(callback:(state:Record<string,unknown>)=>void):void };
    host: {
      aiControl: {
        onSettings(callback: (enabled: boolean, value: import("../../../electron/aiControl/permissions").ControlAutoAllow) => void): () => void;
        onLinks(callback: (ids: string[]) => void): () => void;
        onOffer(callback: (offer: import("../../../electron/aiControl/protocol").ControlOffer) => void): () => void;
        needsHint(ptyId: string): Promise<boolean>;
        sessionInfo(ptyId: string): Promise<import("../../../electron/aiControl/protocol").SessionInfo | undefined>;
        signal(ptyId: string, event: import("../../../electron/aiControl/protocol").TurnSignal): Promise<void>;
        attach(id: string, agent: import("../../../electron/aiControl/protocol").WorkspaceAgent): Promise<import("../../../electron/aiControl/protocol").ControlResult>;
        claim(id: string): Promise<import("../../../electron/aiControl/protocol").ControlRequest | undefined>;
        valid(id: string, selectedTabId?: string): Promise<boolean>;
        finish(id: string, result: import("../../../electron/aiControl/protocol").ControlResult): Promise<void>;
      };
      scheduledMessages: {
        list(): Promise<{ ok: boolean; tasks?: ScheduledMessage[]; error?: string }>;
        save(input: ScheduledMessageInput, id?: string): Promise<ScheduledMessageResult>;
        cancel(id: string): Promise<ScheduledMessageResult>;
        /** 保留原预约，在基准时刻之后新增单次预约。 */
        extend(id: string, delayMs: number, baseScheduledAt: number): Promise<ScheduledMessageResult>;
        /** 撤销或重做预约操作，保持原定时间。 */
        restoreHistory(token: string, direction: "undo" | "redo"): Promise<ScheduledMessageResult>;
        claim(id: string): Promise<ScheduledMessageResult>;
        finish(id: string, success: boolean, reason?: ScheduledMessage["error"]): Promise<ScheduledMessageResult>;
        onChanged(callback: (tasks: ScheduledMessage[]) => void): () => void;
      };
      app: AppAPI;
      update: {
        getState(): Promise<UpdateSnapshot>;
        download(args: { version: string }): Promise<UpdateReply>;
        cancel(): Promise<UpdateReply>;
        restart(args?: { confirmedSessions?: number }): Promise<UpdateReply>;
        ackResult(args: { taskId: string }): Promise<UpdateReply>;
        onState(callback: (value: UpdateSnapshot) => void): () => void;
      };
      env: EnvAPI;
      pty: PtyAPI;
      projects: ProjectsAPI;
      dirTree?: DirTreeAPI;
      buildRun?: BuildRunAPI;
      gitWorktree?: GitWorktreeAPI;
      gitFeature?: GitFeatureAPI;
      gitWorkbench?: GitWorkbenchAPI;
      history: HistoryAPI;
      settings: SettingsAPI;
      onboarding: OnboardingAPI;
      storage: StorageAPI;
      utils: UtilsAPI;
      i18n: I18nAPI;
      providers: {
        inspectInstall(distro: string): Promise<import("../../../electron/providers/installPlan").InstallResult>;
        install(request: import("../../../electron/providers/installPlan").InstallRequest): Promise<import("../../../electron/providers/installPlan").InstallResult>;
        cancelInstall(): Promise<{ ok: boolean }>;
        onInstallProgress(callback: (progress: import("../../../electron/providers/installPlan").InstallProgress) => void): () => void;
        modelReceipt(id: string): Promise<{ ok: true; receipt: import("../../../electron/providers/modelReceipt").ModelReceipt } | { ok: false }>;
        listModels(args: import("../../../electron/providers/modelCatalog").ModelListRequest): Promise<import("../../../electron/providers/modelCatalog").ModelListResult>;
        getUsageAuth(providerId: "codex" | "claude" | "gemini" | "antigravity", source?: "settings"): Promise<{ ok: boolean; apiKey?: boolean; distro?: string; runtimeId?: string }>;
        accounts(request: { providerId: "claude" | "gemini" | "antigravity" | "grok"; action: "list" | "remove" | "beforeLogin" | "apply"; id?: string; expected?: string | null; runtimeId?: string }): Promise<{
          ok: boolean; items?: SubscriptionAccount[]; current?: string | null; currentEmail?: string | null; service?: boolean;
          distro?: string; runtimeId?: string; loginTicket?: string; error?: string;
        }>;
      };
      codex: CodexAPI;
      claude: ClaudeAPI;
      gemini: GeminiAPI;
      antigravity: AntigravityAPI;
      grok: GrokAPI;
      notifications: NotificationsAPI;
      wsl?: WslAPI;
      fileIndex?: FileIndexAPI;
      gitRepoWatch?: GitRepoWatchAPI;
      capture: {
        takeRecoveryNotices(): Promise<{ title: string; message: string }[]>;
        recording(action: "pause" | "stop" | "restore"): void;
        onRecording(callback: (state: import("../../../electron/recording/region").RecordingStatus | null) => void): () => void;
        desktop(layout: import("../../../electron/desktop").DesktopLayout): Promise<import("../../../electron/desktop").DesktopResult>;
        detect(bytes: Uint8Array): Promise<import("../../../electron/feedback/ocr").TextBox[]>;
        frame(): Promise<{ png: Uint8Array } | { bgra: Uint8Array; width: number; height: number }>;
        info(): Promise<{ enabled: boolean; version: string; system: string }>;
        submit(data: import("../../../electron/feedback/client").Feedback): Promise<number>;
        issue(id: number): Promise<void>;
        copy(bytes: Uint8Array): Promise<void>;
        save(bytes: Uint8Array): Promise<boolean>;
        recordingStorage(revision?: string): ReturnType<typeof import("../../../electron/recording/storage").recordingStorage>;
        storage(): Promise<{ ok: boolean; lastFolder: string; attachments: string; hdr?: boolean; history?: import("../../../electron/captureHistory").HistoryInfo }>;
        historyLocation(folder: string): Promise<{ ok: boolean; path?: string }>;
        clearHistory(kinds: import("../../../electron/captureSettings").HistoryKind[], revision: string): Promise<{ ok: boolean }>;
        restorePin(): Promise<{ ok: boolean }>;
        bind(): Promise<void>;
        onShortcutConflict(callback: (keys: string[], source?: "recording") => void): () => void;
        throughPins(restore?: boolean): Promise<number>;
        onShortcut(callback: (mode: "input" | "pin" | "restore" | "record") => void): () => void;
        pin(bytes?: Uint8Array): Promise<void>;
        ocr(bytes: Uint8Array): Promise<string>;
        selectWords(bytes: Uint8Array): Promise<import("../../../electron/feedback/ocr").PinWord[][]>;
        translationLocales(): Promise<string[]>;
        translate(value:import("../../../electron/feedback/translationLanguages").TranslationRequest): Promise<import("../../../electron/feedback/translationLanguages").TranslationResult>;
      };
      images?: ImagesAPI;
      tabDragPreview?: TabDragPreviewAPI;
      debug?: {
        get(): Promise<any>;
        update(partial: any): Promise<any>;
        reset?(): Promise<any>;
        onChanged?(handler: () => void): () => void;
      };
    };
  }
}
