// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { filterHistoryMessages as filterIndexedHistoryMessages } from "@/features/history/detail-query";
import { useIndexedHistorySource, useIndexedHistoryQuery } from "@/features/history/use-indexed-history-detail";
import { IndexedHistoryBodyProvider, IndexedHistoryRow } from "@/features/history/indexed-history-body";
import { HistoryContentLoading } from "@/features/history/history-content-loading";
import { AppSidebarColumn } from "@/components/app-sidebar-column";
import { HistoryRenameDialog } from "@/components/history/history-rename-dialog";
import { readHistoryReadingAnchor, saveHistoryReadingAnchor } from "@/features/history/reading-anchor";
import { HistoryDiffStateProvider } from "@/features/history/history-diff-state";
import React, { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Combobox } from "@/components/ui/combobox";
import PathChipsInput, { buildPathChipFromPath, mergePathChips, createPathChipsHistory, recordPathChipsHistoryChange, type PathChip, type PathChipsHistory, type PathChipsValueState } from "@/components/ui/path-chips-input";
import InteractiveImagePreview from "@/components/ui/interactive-image-preview";
import { retainPreviewUrl, releasePreviewUrl } from "@/lib/previewUrlRegistry";
import { retainPastedImage, releasePastedImage, requestTrashWinPath } from "@/lib/imageResourceRegistry";
import { setActiveFileIndexRoot } from "@/lib/atSearch";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  FolderOpen,
  Plus,
  TerminalSquare,
  Settings as SettingsIcon,
  History as HistoryIcon,
  Send,
  Clock3,
  PlugZap,
  CheckCircle2,
  MoreVertical,
  FileClock,
  FileText,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  ChevronLeft,
  ExternalLink,
  Eye,
  EyeOff,
  Trash2,
  X,
  Minus,
  Copy as CopyIcon,
  FilePenLine,
  Info as InfoIcon,
  Maximize2,
  Minimize2,
  Columns2,
  ArrowDownAZ,
  ArrowDown,
  ArrowUp,
  Check,
  Search,
  SlidersHorizontal,
  TriangleAlert,
  Hammer,
  Play,
  GitMerge,
  GitBranch,
  Loader2,
  Download,
  Star,
  StarOff,
} from "lucide-react";
import { useHistoryFavorites } from "@/features/history/useHistoryFavorites";
import AboutSupport from "@/components/about-support";
import { ProviderSwitcher } from "@/components/topbar/provider-switcher";
import { emitCodexRateRefresh } from "@/lib/codex-status";
import { emitClaudeUsageRefresh } from "@/lib/claude-status";
import { emitGeminiUsageRefresh } from "@/lib/gemini-status";
import { emitAntigravityUsageRefresh } from "@/lib/antigravity-status";
import { emitGrokUsageRefresh } from "@/lib/grok-status";
import { checkForUpdate, type UpdateCheckErrorType } from "@/lib/about";
import TerminalManager, { type GeminiExternalEditorShortcutSource } from "@/lib/TerminalManager";
import { TerminalPasteError, isGeminiLikeProvider, isGeminiProvider, writeBracketedPaste, writeBracketedPasteAndEnter } from "@/lib/terminal-send";
import { ScheduleMessageDialog } from "@/features/scheduled-messages/schedule-message-dialog";
import { ScheduledMessageList } from "@/features/scheduled-messages/scheduled-message-list";
import { useScheduledMessages } from "@/features/scheduled-messages/use-scheduled-messages";
import type { MessageSendShortcut, ScheduledMessage, ScheduledMessageInput } from "@/types/host";
import { oscBufferDefaults, trimOscBuffer } from "@/lib/oscNotificationBuffer";
import { collectRetainedAgentTurnTabIds, pruneAgentTurnHistory, pruneAgentTurnTimers } from "@/lib/agent-turn-timer";
import { createConsoleInputStore } from "@/lib/console-input-store";
import { ConsoleTabInput } from "@/components/console-tab-input";
import { AgentTurnClock } from "@/components/agent-turn-clock";
import { resolveAgentCompletionTab } from "@/lib/agent-completion-routing";
import { inspectClaudeProgramStatus, inspectClaudeTurnState, type ClaudeTurnProbe } from "@/lib/claude-turn-state";
import { createCodexTurnCompletionProbe, inspectCodexTurnCompletion, observeCodexTurnCompletionBoundary, type CodexTurnCompletionProbe } from "@/lib/codex-turn-completion";
import {
  classifyCodexCliErrorText,
  detectCodexCliRuntimeStatusText,
  detectCodexCliRuntimeStatusOnScreen,
  getCodexCliErrorKindLabel,
  isCodexCliErrorAutoRetryable,
  shouldDelayCodexCliFinalErrorForReconnect,
  stripAnsiForCodexErrorScan,
  type CodexCliErrorClassification,
  type CodexCliErrorKind,
} from "@/lib/codex-cli-error-classifier";
import {
  completeCodexPtyHistoryReplay,
  classifyCodexFinalErrorOnIdleScreen,
  consumeCodexPtyOutputChunk,
  createCodexPtyOutputFrameState,
  hasCodexCurrentTurnBoundary,
  hasCodexComposerPrompt,
  isCodexRuntimeStatusAfterError,
  rememberCodexErrorReplay,
  resolveCodexErrorReplayDecision,
  shouldTrustCodexRuntimeStatusForCurrentTurn,
  type CodexErrorReplayDecision,
  type CodexErrorReplayRecord,
  type CodexPtyOutputFrame,
  type CodexPtyOutputFrameState,
} from "@/lib/codex-error-replay-guard";
import { isCodexHistoryBrowsingScreen } from "@/lib/codex-tui-screen";
import {
  DEFAULT_CODEX_ERROR_HANDLING_PREFS,
  isCodexAutoContinueErrorKind,
  normalizeCodexErrorHandlingPrefs,
  type CodexErrorHandlingPrefs,
} from "@/lib/codex-error-handling-settings";
import { resolveDirRowDropPosition } from "@/lib/dir-tree-dnd";
import HistoryCopyButton from "@/components/history/history-copy-button";
import { useHistoryImageContextMenu } from "@/components/history/history-image-context-menu";
import { normalizeHistoryImageContent } from "../../electron/agentSessions/shared/historyImagePath";
import { HISTORY_SESSION_SEARCH_LIMIT, matchesHistorySessionSummary } from "../../electron/agentSessions/shared/sessionSearch";
import { historyCustomTitleKey, historySessionLabel } from "../../electron/agentSessions/shared/sessionLabel";
import { compareHistoryPageCursors, getHistoryPageCursor, type HistoryPageCursor } from "../../electron/agentSessions/shared/sessionPagination";
import HistoryPanelToggleButton from "@/components/history/history-panel-toggle-button";
import HistoryTurnDiffCard from "@/features/history/history-turn-diff-card";
import { buildHistoryActivityGroups, resolveHistoryActivityVisibility, type HistoryActivityDisclosureState } from "@/features/history/activity-groups";
import { HistoryActivityDisclosure, useHistoryActivityScrollAnchor } from "@/features/history/history-activity-disclosure";
import { useHistoryDetailBottomFollow } from "@/features/history/use-history-detail-bottom-follow";
import { bindHistorySessionIdToTabs, findBestHistorySessionForTab, shouldWaitForHistorySessionBinding } from "@/features/history/session-binding";
import { applyHistoryTabTitle, historyTabTitle, useAgentTabTitles } from "@/features/history/use-agent-tab-titles";
import { lookupHistoryWithStableContext } from "@/features/history/session-lookup";
import { shouldMergeHistoryPrefetchIntoVisibleList } from "@/features/history/prefetch-visibility";
import {
  getProjectCenterViewState,
  getTabHistoryViewState,
  parseProjectCenterViewStateMap,
  parseTabHistoryViewStateMap,
  PROJECT_CENTER_VIEW_STATE_STORAGE_KEY,
  reconcileHistoryListSelection,
  resolveHistoryDetailLayout,
  resolveTabHistoryViewStateKey,
  shouldApplyHistoryDetailBottomRequest,
  TAB_HISTORY_VIEW_STATE_STORAGE_KEY,
  updateProjectCenterViewState,
  updateTabHistoryViewState,
  updateTabHistoryViewStateByKey,
  type ProjectCenterMode,
  type ProjectCenterViewStateMap,
  type HistoryDetailBottomRequest,
  type HistoryDetailLayoutMode,
  type TabHistoryViewStateMap,
} from "@/features/history/project-view-state";
import {
  resolveHistoryDetailSearchMode,
  shouldEnableHistoryDetailDomHighlights,
  shouldUseVirtualizedHistoryDetail,
} from "@/features/history/detail-virtualization";
import {
  buildHistoryDetailSessionFingerprint,
  shouldReuseHistoryDetailLoad,
  upsertHistoryDetailSessionMessages,
} from "@/features/history/detail-message-cache";
import { isHistoryDetailTypeVisibleByDefault, resolveHistoryDetailTypeFilter } from "@/features/history/detail-type-filter";
import { HistoryMarkdown } from "@/features/history/renderers/history-markdown";
import {
  buildHistoryContentItemKey,
  hasVisibleHistoryMessageContent,
  HistoryTextWithInlineImages,
  resolveHistoryInlineImageRenderState,
  type HistoryInlineImageRenderState,
} from "@/features/history/history-inline-images";
import { VirtualizedList, type VirtualizedListHandle } from "@/features/history/virtualized-list";
import { buildHistoryUserInputMessageKeys } from "@/features/history/user-input-anchors";
import { applyHistoryFindHighlights, clearHistoryFindHighlights, setActiveHistoryFindMatch } from "@/features/history/find/history-find";
import { buildHistorySessionTree, flattenHistorySessionDescendants, historySessionTreeSome, type HistorySessionTreeNode } from "@/features/history/session-tree";
import { historySessionKey } from "@/features/history/session-key";
import { toWSLForInsert } from "@/lib/wsl";
import { probeWinPathKind, type WinPathProbeResult } from "@/lib/dragDrop";
import { extractGeminiProjectHashFromPath, deriveGeminiProjectHashCandidatesFromPath } from "@/lib/gemini-hash";
import { buildGeminiImageAttachmentToken, isGeminiImageChip } from "@/lib/gemini-attachments";
import {
  listManagedWorktreeChildIds as listManagedWorktreeChildIdsFromStore,
  resolveWorktreeManagementParentProjectId as resolveWorktreeManagementParentProjectIdFromStore,
  canValidateWorktreeSelection,
} from "@/lib/worktree-management";
import {
  areProviderEnvironmentsEqual,
  isCurrentProviderEnvironmentRequest,
} from "@/lib/providers/environment";
import { normalizeProvidersSettings } from "@/lib/providers/normalize";
import { isBuiltInSessionProviderId, openaiIconUrl, openaiDarkIconUrl, claudeIconUrl, geminiIconUrl, antigravityIconUrl, grokIconUrl, grokDarkIconUrl } from "@/lib/providers/builtins";
import { BUILT_IN_AGENT_PROVIDER_IDS, isBuiltInAgentProviderId } from "@/lib/providers/ids";
import { resolveProvider } from "@/lib/providers/resolve";
import {
  isYoloPresetEnabled,
  resolveStartupCmdWithYolo,
} from "@/lib/providers/yolo";
import { injectCodexTraceEnv } from "@/providers/codex/commands";
import { buildClaudeResumeStartupCmd } from "@/providers/claude/commands";
import { buildGeminiResumeStartupCmd } from "@/providers/gemini/commands";
import { buildAntigravityResumeStartupCmd } from "@/providers/antigravity/commands";
import { buildGrokResumeStartupCmd } from "@/providers/grok/commands";
import {
  BUILT_IN_RULE_PROVIDER_IDS,
  getProjectRuleFilePath,
  getProviderRuleFileName,
  type BuiltInRuleProviderId,
} from "@/lib/engine-rules";
import { bashSingleQuote, buildCmdCall, buildPowerShellCall, isCmdTerminal, powerShellArgToken, splitCommandLineToArgv } from "@/lib/shell";
import SettingsDialog from "@/features/settings/settings-dialog";
import { StartupOptionsDialog } from "@/features/settings/startup-options-dialog";
import { applyStartupOptions, getStartupOptions, type StartupOptionValues, type StartupOptions } from "@/features/settings/startup-options";
import {
  DEFAULT_TERMINAL_FONT_FAMILY,
  DEFAULT_TERMINAL_THEME_ID,
  getTerminalTheme,
  buildTerminalChromeColors,
  normalizeTerminalFontFamily,
  normalizeTerminalTheme,
  type TerminalThemeDefinition,
} from "@/lib/terminal-appearance";
import { getCachedThemeSetting, useThemeController, writeThemeSettingCache, type ThemeMode, type ThemeSetting } from "@/lib/theme";
import { applyHiddenProjectChange, createHiddenProjectMatcher, loadHiddenProjects, loadShowHiddenProjects, reconcileHiddenProjects, saveHiddenProjects, saveShowHiddenProjects } from "@/lib/projects-hidden";
import { mergeDirTreeRootOrder } from "@/lib/dir-tree-dnd";
import {
  loadConsoleSession,
  saveConsoleSession,
  type PersistedConsoleTab,
  type PersistedWindowUiState,
} from "@/lib/console-session";
import {
  countWindowOwnedTabs,
  findFirstProjectIdForWindowTabs,
  isTabOwnedByWindow,
  MAIN_APP_WINDOW_ID,
  moveTabBetweenProjects,
  moveTabBetweenWindows,
  moveWindowOwnedTabs,
  parseAppWindowContext,
  reorderTabsWithinWindowByInsertIndex,
  resolveTabWindowId,
} from "@/lib/tab-window";

const CONSOLE_SESSION_STORAGE_KEY = "codexflow.consoleSession.v1";
const MESSAGE_SEND_SHORTCUT_STORAGE_KEY = "codexflow.messageSendShortcut";
const HISTORY_DETAIL_LAYOUT_STORAGE_KEY = "codexflow.historyDetailLayout.v1";
import {
  clearRendererDraftRecovery,
  loadRendererDraftRecovery,
  restoreRecoveryPathChips,
  saveRendererDraftRecovery,
  serializeRecoveryPathChips,
  type PersistedRecoveryWorktreeCreateDraft,
} from "@/lib/renderer-draft-recovery";
import { findBestMatchingProjectScopeKey, pathMatchesProjectScope } from "@/lib/path-scope";
import { cn } from "@/lib/utils";
import {
  cloneBuildRunCommandConfig,
  createEmptyBuildRunCommandConfig,
  hasBuildRunCommand,
  normalizeBuildRunCommandDraft,
  removeBuildRunCommandConfig,
  upsertBuildRunCommandConfig,
} from "@/lib/build-run-config";
import {
  clearWorktreeCreateTransientPrefs,
  loadWorktreeCreatePrefs,
  reconcileWorktreeCreatePrefs,
  saveWorktreeCreatePrefs,
  type PersistedWorktreePromptChip,
  type WorktreeCreatePrefs,
} from "@/lib/worktree-create-prefs";
import {
  buildWorktreeRecycleBranchListCandidates,
  resolveWorktreeRecycleRepoMainPath,
} from "@/lib/worktree-recycle";
import {
  loadWorktreeDeletePrefs,
  saveWorktreeDeletePrefs,
} from "@/lib/worktree-delete-prefs";
import { resolveWorktreeDeleteResetTargetBranch } from "@/lib/worktree-delete";
import {
  hasWorktreePostSetupActions,
  isBlockedWorktreePostSetupRelativePath,
  normalizeWorktreePostSetupConfig,
  toProjectRelativeWorktreePostSetupPath,
} from "@/lib/worktree-post-setup";
import {
  createGitWorkbenchHostRequest,
  isGitWorkbenchCommitLikeActionId,
  publishGitWorkbenchHostRequest,
} from "@/features/git/git-workbench-bridge";
import type {
  AppSettings,
  OnboardingSettings,
  BuiltinIdeId,
  BuildRunCommandConfig,
  DirBuildRunConfig,
  DirTreeStore,
  GitDirInfo,
  IdeOpenSettings,
  Project,
  ProviderItem,
  ProviderEnv,
  TabDragPreviewWindowState,
  WorktreePostSetupConfig,
  WorktreeCreateTaskItemSnapshot,
  WorktreeCreateTaskItemStatus,
  WorktreeCreateTaskSnapshot,
  WorktreeCreateTaskStatus,
  WorktreeRecycleTaskSnapshot,
  WorktreeRecycleTaskStatus,
  CodexRelationDeletePlan,
} from "@/types/host";
import type { TerminalThemeId } from "@/types/terminal-theme";

import {
  clampText,
  DEFAULT_COMPLETION_PREFS,
  HISTORY_TITLE_MAX_CHARS,
  HISTORY_UNKNOWN_GROUP_KEY,
  INPUT_FULLSCREEN_TRANSITION_MS,
  MAX_OSC_BUFFER_LENGTH,
  MiniIconButton,
  OSC_BUFFER_SOFT_LIMIT,
  OSC_NOTIFICATION_PREFIX,
  OSC_TAIL_WINDOW,
  OSC_TERMINATOR_BEL,
  OSC_TERMINATOR_ST,
  PROJECT_SORT_STORAGE_KEY,
  StatusDot,
  TAB_FOCUS_DELAY,
  TerminalView,
  WorktreeControlPad,
  areEquivalentCompletionPreviews,
  areStringArraysEqual,
  buildAutoCommitMessage,
  buildProviderNotifyEnv,
  buildProviderItemIndex,
  buildProviderStartupCmdWithInitialPrompt,
  buildWorktreeProviderQueue,
  canonicalFilterKey,
  canonicalizePath,
  collapseWorktreeProviderQueueToInstances,
  compileWorktreePromptText,
  describeRelativeAge,
  fmtIsoDateTime,
  formatAsLocal,
  formatBranchLabel,
  getDir,
  getProviderIconSrc,
  historySessionDate,
  historyTimelineGroupKey,
  hasMeaningfulCompletionPreview,
  inferSessionUuid,
  isAgentCompletionMessage,
  isAgentAttentionMessage,
  isWindowsLike,
  isUuidLike,
  keysOfItemCanonical,
  normDir,
  normalizeCompletionPrefs,
  normalizeCompletionPreview,
  normalizeDirTreeStore,
  removeDirTreeProject,
  normalizeMsToIso,
  normalizeResumeMode,
  normalizeTerminalMode,
  normalizeThemeSetting,
  parseRecycleStashes,
  pickUuidFromString,
  resolveGrokAttachmentPaths,
  resolveHistoryTimelineMeta,
  shouldDedupeCrossSourceCompletion,
  shouldDedupeRepeatedExternalCompletion,
  shouldDelayOscCompletionForExternalFallback,
  startOfLocalDay,
  summarizeForCommitMessage,
  sumWorktreeProviderCounts,
  timeFromFilename,
  toDirKeyForCache,
  toLocalDisplayTime,
  toShellLabel,
  toWorktreePromptRelPath,
  toWindowsResumePath,
  trimSelectedIdsByOrder,
  uid,
} from "@/app/app-shared";
import type {
  BaseWorktreeDirtyDialogState,
  BlockingNotice,
  BuildRunAction,
  BuildRunDialogState,
  CompletionPreferences,
  ConsoleTab,
  DirLabelDialogState,
  ExternalGitToolId,
  ForkPointOption,
  GitActionErrorDialogState,
  GitWorktreeProviderId,
  HistoryMessage,
  HistorySession,
  HistoryTimelineBucket,
  HistoryTimelineGroup,
  HistoryTimelineMeta,
  InputFullscreenCloseOptions,
  LegacyResumePrompt,
  MessageContent,
  NetworkPrefs,
  NoticeDialogState,
  ProjectSortKey,
  ResumeExecutionMode,
  ResumeStartup,
  ResumeStrategy,
  ShellLabel,
  TerminalMode,
  WorktreeCreateDialogState,
  WorktreeCreateProgressState,
  WorktreeDeleteDialogState,
  WorktreePostSetupDialogState,
  WorktreePostRecycleDialogState,
  WorktreeProviderCounts,
  WorktreeRecycleDialogState,
  WorktreeRecycleProgressState,
} from "@/app/app-shared";

let gitWorkbenchModulePromise: Promise<typeof import("@/features/git/git-workbench")> | null = null;

/**
 * 预加载 Git 工作台模块，减少打开或拖出 Git 标签时的 lazy fallback 闪烁。
 */
function preloadGitWorkbenchModule(): void {
  if (!gitWorkbenchModulePromise)
    gitWorkbenchModulePromise = import("@/features/git/git-workbench");
}

const GitWorkbench = React.lazy(async () => {
  if (!gitWorkbenchModulePromise)
    gitWorkbenchModulePromise = import("@/features/git/git-workbench");
  return await gitWorkbenchModulePromise;
});

type GitWorkbenchPublishSnapshotDoneDetail = {
  tabId?: string;
  requestId?: string;
  ok?: boolean;
};

const GIT_WORKBENCH_PUBLISH_SNAPSHOT_EVENT = "cf:git-workbench-publish-snapshot";
const GIT_WORKBENCH_PUBLISH_SNAPSHOT_DONE_EVENT = "cf:git-workbench-publish-snapshot-done";
const GIT_WORKBENCH_PUBLISH_SNAPSHOT_TIMEOUT_MS = 350;

type HistorySearchScope = "current_project" | "project_group" | "all_sessions";

type HistoryScopeOption = {
  value: HistorySearchScope;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  disabled?: boolean;
};

type HistoryScopeDescriptor = {
  requestedScope: HistorySearchScope;
  effectiveScope: HistorySearchScope;
  cacheKey: string;
  projectIds: string[];
  scopeProjects: Project[];
  projectNeedles: string[];
  primaryProject: Project | null;
  /** 仅看收藏：与范围正交，参与缓存键与服务端分页过滤。 */
  favoritesOnly: boolean;
};

type HistoryProjectMatch = {
  projectId: string;
  projectName: string;
  hidden: boolean;
};

type HistoryActionTarget = {
  session?: HistorySession;
  project: Project | null;
  projectMatch: HistoryProjectMatch | null;
};

type ResolveHistoryActionTargetOptions = {
  allowSelectedProjectFallback?: boolean;
};

type AgentTurnTimerStatus = "working" | "done" | "interrupted" | "failed";

type AgentTurnTimerState = {
  status: AgentTurnTimerStatus;
  startedAt: number;
  elapsedMs: number;
  finishedAt?: number;
  reconnectAttempt?: number;
  reconnectMaxAttempts?: number;
  reconnectErrorKind?: CodexCliErrorKind;
  reconnectErrorMessage?: string;
  errorKind?: CodexCliErrorKind;
  errorMessage?: string;
  errorRetryable?: boolean;
  errorAcknowledgedAt?: number;
  autoContinueScheduledAt?: number;
  autoContinueAttempt?: number;
  autoContinueMaxAttempts?: number;
};

type HistoryTabLookupContext = {
  tabId: string;
  projectId: string;
  tab: ConsoleTab;
  project: Project;
  signature: string;
};

type HistoryTabMatchCacheEntry = {
  signature: string;
  sessions: HistorySession[];
  match: HistorySession;
};

type HistoryBindingRetryState = {
  attemptIndex: number;
  timerId: number | null;
  expiresAt: number;
  lastInvalidationRefreshAt: number;
};

type CodexErrorScanState = {
  buffer: string;
  outputFrameState?: CodexPtyOutputFrameState;
  turn: number;
  currentPrompt?: string;
  turnOutputText?: string;
  lastReconnectErrorKey?: string;
  lastFinalErrorKey?: string;
  lastReconnectStatusAt?: number;
  pendingErrorKey?: string;
  pendingErrorKind?: CodexCliErrorKind;
  autoContinueAttempts: number;
  autoContinueTimerId?: number;
  pendingFinalErrorKey?: string;
  pendingFinalErrorKind?: CodexCliErrorKind;
  pendingFinalError?: CodexCliErrorClassification;
  pendingFinalErrorAt?: number;
  pendingFinalErrorTimerId?: number;
  pendingFinalErrorHistoryReplay?: boolean;
  pendingFinalErrorSynchronized?: boolean;
  pendingFinalErrorOutputText?: string;
  pendingFinalScreenCheck?: { errorKey: string; turn: number };
  pendingRuntimeScreenCheck?: { turn: number };
};

/**
 * 创建一份完整的 Codex 错误扫描状态，保证新增的轮次与 PTY 帧字段不会遗漏。
 */
function createCodexErrorScanState(options?: {
  outputFrameState?: CodexPtyOutputFrameState;
  turn?: number;
  currentPrompt?: string;
  turnOutputText?: string;
  autoContinueAttempts?: number;
}): CodexErrorScanState {
  return {
    buffer: "",
    outputFrameState: options?.outputFrameState || createCodexPtyOutputFrameState(),
    turn: Math.max(0, Math.floor(Number(options?.turn) || 0)),
    currentPrompt: options?.currentPrompt,
    turnOutputText: String(options?.turnOutputText || ""),
    autoContinueAttempts: Math.max(0, Math.floor(Number(options?.autoContinueAttempts) || 0)),
  };
}

const CODEX_ERROR_SCAN_MAX_BUFFER_LENGTH = 16 * 1024;
const CODEX_TURN_OUTPUT_MAX_LENGTH = 128 * 1024;
const CODEX_FINAL_ERROR_SCREEN_CONFIRM_RETRY_MS = 40;
const CODEX_FINAL_ERROR_SCREEN_CONFIRM_MAX_CHECKS = 250;
const CODEX_FINAL_ERROR_SCREEN_CONFIRM_STABLE_CHECKS = 3;
const CODEX_RECONNECT_AFTER_ERROR_GRACE_MS = 10_000;
const HISTORY_BINDING_RETRY_DELAYS_MS = [200, 500, 1_000, 2_000, 4_000] as const;
const HISTORY_BINDING_WAIT_TTL_MS = 5 * 60_000;
const HISTORY_BINDING_INVALIDATION_REFRESH_GAP_MS = 10_000;

/**
 * 追加当前轮次的终端输出，并限制内存中只保留最近的可判定片段。
 */
function appendCodexTurnOutput(previous: string | undefined, next: string): string {
  const combined = `${String(previous || "")}${String(next || "")}`;
  return combined.length > CODEX_TURN_OUTPUT_MAX_LENGTH
    ? combined.slice(-CODEX_TURN_OUTPUT_MAX_LENGTH)
    : combined;
}

/**
 * 清除等待最终错误确认的临时字段，但保留轮次、帧聚合和已处理错误历史。
 */
function clearCodexPendingFinalErrorState(state: CodexErrorScanState): CodexErrorScanState {
  return {
    ...state,
    pendingFinalErrorKey: undefined,
    pendingFinalErrorKind: undefined,
    pendingFinalError: undefined,
    pendingFinalErrorAt: undefined,
    pendingFinalErrorTimerId: undefined,
    pendingFinalErrorHistoryReplay: undefined,
    pendingFinalErrorSynchronized: undefined,
    pendingFinalErrorOutputText: undefined,
    pendingFinalScreenCheck: undefined,
  };
}

/**
 * 中文说明：生成 Codex 错误去重键，避免同一段终端输出反复触发处理。
 */
function buildCodexCliErrorKey(classification: CodexCliErrorClassification): string {
  const attempt = classification.reconnectAttempt ? `:${classification.reconnectAttempt}/${classification.reconnectMaxAttempts || "?"}` : "";
  return `${classification.phase}:${classification.kind}${attempt}:${classification.replayFingerprint || classification.matchedText}`;
}

type CompletionEventSource = "osc" | "external" | "screen" | "manual" | "unknown";
type CompletionPreviewNormalizeOptions = {
  previewEscapedWhitespace?: boolean;
};

type ExternalAgentCompletePayload = {
  notificationKind?: "attention" | "started";
  providerId?: string;
  tabId?: string;
  envLabel?: string;
  preview?: string;
  previewEscapedWhitespace?: boolean;
  timestamp?: string;
  eventId?: string;
  hookEventName?: string;
  completionKind?: "agent" | "subagent" | string;
  agentType?: string;
  agentId?: string;
  threadId?: string;
  turnId?: string;
  cwd?: string;
  sqliteHome?: string;
};

type CompletionSnapshot = {
  preview: string;
  ts: number;
  source: CompletionEventSource;
};

type TabPointerDragState = {
  pointerId: number;
  tabId: string;
  tabName: string;
  providerIconSrc: string;
  isGitTab: boolean;
  started: boolean;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  lastInsertIndex: number | null;
};

type GitRepoInitStatus = "running" | "success" | "error";

type GitRepoInitDialogState = {
  open: boolean;
  projectId: string;
  running: boolean;
  error?: string;
};

type GitRepoInitProgressState = {
  open: boolean;
  projectId: string;
  status: GitRepoInitStatus;
  log: string;
  updatedAt: number;
  error?: string;
};

type GitRepoInitProgressSnapshot = {
  status: GitRepoInitStatus;
  log: string;
  updatedAt: number;
  error?: string;
};

type WorktreeCreateDialogDraftRecord = {
  baseBranch: string;
  remarkBaseName: string;
  selectedChildWorktreeIds: string[];
  promptChips: PathChip[];
  promptDraft: string;
  useYolo: boolean;
  useMultipleModels: boolean;
  singleProviderId: GitWorktreeProviderId;
  multiCounts: WorktreeProviderCounts;
};

type WorktreePromptSource = {
  chips: PathChip[];
  draft: string;
  projectWinRoot?: string;
  projectWslRoot?: string;
};

type CloseWorkingTabConfirmState = {
  open: boolean;
  tabId: string | null;
  projectId: string | null;
  tabName: string;
  isWorking: boolean;
  hasPromptInput: boolean;
};

/**
 * 中文说明：读取终端前端诊断日志开关，默认关闭。
 */
function isTerminalFrontendDebugEnabled(): boolean {
  try { return !!(globalThis as any).__cf_term_debug__; } catch { return false; }
}

const STARTUP_GIT_STATUS_BATCH_SIZE = 8;

/**
 * 将 worktree 创建面板的实例数限制到 UI 允许范围。
 */
function clampWorktreeProviderCount(value: unknown): number {
  const n = Math.floor(Number(value) || 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(8, n));
}

/**
 * 归一化 worktree 创建面板的单选引擎。
 */
function normalizeWorktreeProviderId(value: unknown): GitWorktreeProviderId {
  const id = String(value || "").trim().toLowerCase();
  return isBuiltInAgentProviderId(id) ? id : "codex";
}

/**
 * 创建内置引擎计数表，可按需给某个引擎设置默认数量。
 */
function createWorktreeProviderCounts(defaultProviderId?: GitWorktreeProviderId, defaultCount = 0): WorktreeProviderCounts {
  const out = {} as WorktreeProviderCounts;
  for (const providerId of BUILT_IN_AGENT_PROVIDER_IDS)
    out[providerId] = providerId === defaultProviderId ? clampWorktreeProviderCount(defaultCount) : 0;
  return out;
}

/**
 * 归一化 worktree 创建面板的多引擎计数，保证所有内置引擎键齐全。
 */
function normalizeWorktreeProviderCounts(input: unknown): WorktreeProviderCounts {
  const obj = input && typeof input === "object" ? input as any : {};
  const out = {} as WorktreeProviderCounts;
  for (const providerId of BUILT_IN_AGENT_PROVIDER_IDS)
    out[providerId] = clampWorktreeProviderCount(obj[providerId]);
  return out;
}

/**
 * 中文说明：将耗时（毫秒）格式化为带单位文本（如 `2s`、`1m 05s`、`1h 02m 05s`）。
 */
function formatElapsedClock(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(Number(elapsedMs) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    const mm = String(minutes).padStart(2, "0");
    const ss = String(seconds).padStart(2, "0");
    return `${hours}h ${mm}m ${ss}s`;
  }
  if (minutes > 0) {
    const ss = String(seconds).padStart(2, "0");
    return `${minutes}m ${ss}s`;
  }
  return `${seconds}s`;
}

/**
 * 中文说明：计算当前计时状态对应的“展示耗时”（工作中按当前时间实时增长，完成态使用固定耗时）。
 */
function resolveAgentTurnElapsedMs(state?: AgentTurnTimerState): number {
  if (!state) return 0;
  if (state.status === "working") return Math.max(0, Date.now() - state.startedAt);
  return Math.max(0, Number(state.elapsedMs) || 0);
}

/**
 * 中文说明：判断某个 DOM 节点是否位于终端区域内，用于识别“终端内按下 ESC”。
 */
function isNodeInsideTerminal(node: EventTarget | null | undefined): boolean {
  const el = node && typeof (node as any).closest === "function" ? (node as HTMLElement) : null;
  if (!el) return false;
  return !!el.closest(".xterm, .cf-terminal-chrome");
}

/**
 * 判断右键目标是否为可编辑元素，用于避免调试菜单截获系统编辑菜单。
 */
function isEditableContextMenuTarget(node: EventTarget | null | undefined): boolean {
  const el = node && typeof (node as any).closest === "function" ? (node as HTMLElement) : null;
  if (!el) return false;
  return !!el.closest("input, textarea, select, [contenteditable='true']");
}

/**
 * 判断标签指针拖拽是否应被忽略，避免关闭按钮、输入框等交互控件误触发拖拽。
 */
function shouldIgnoreTabPointerDragStart(node: EventTarget | null | undefined): boolean {
  const el = node && typeof (node as any).closest === "function" ? (node as HTMLElement) : null;
  if (!el) return false;
  return !!el.closest("input, textarea, select, a, [contenteditable='true'], [data-cf-no-tab-drag='true']");
}

/**
 * 归一化 worktree 备注基名（去首尾空白，并压缩连续空白为单个空格）。
 */
function normalizeWorktreeRemarkBaseName(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

/**
 * 从 `序号.备注名` 文本中解析序号；不匹配时返回 null。
 */
function parseWorktreeRemarkIndex(label: string, remarkBaseName: string): number | null {
  const text = String(label || "").trim();
  const base = normalizeWorktreeRemarkBaseName(remarkBaseName);
  if (!text || !base) return null;
  const match = /^(\d+)\.(.+)$/.exec(text);
  if (!match) return null;
  if (String(match[2] || "").trim() !== base) return null;
  const value = Number(match[1]);
  if (!Number.isInteger(value) || value <= 0) return null;
  return value;
}

/**
 * 根据当前管理作用域下的副 worktree 备注，计算下一个可用的 worktree 备注序号（最小为 1）。
 */
function resolveNextWorktreeRemarkIndex(args: {
  store: DirTreeStore | null | undefined;
  projects: Project[];
  parentProjectId: string;
  remarkBaseName: string;
  childProjectIds?: string[];
}): number {
  const parentId = String(args.parentProjectId || "").trim();
  const base = normalizeWorktreeRemarkBaseName(args.remarkBaseName);
  if (!parentId || !base) return 1;
  const store = args.store || null;
  if (!store) return 1;
  const children = Array.isArray(args.childProjectIds)
    ? args.childProjectIds.map((item) => String(item || "").trim()).filter(Boolean)
    : (Array.isArray(store.childOrderByParent?.[parentId]) ? store.childOrderByParent[parentId] : []);
  if (children.length === 0) return 1;
  const projectById = new Map<string, Project>();
  for (const item of Array.isArray(args.projects) ? args.projects : []) {
    const id = String(item?.id || "").trim();
    if (!id) continue;
    projectById.set(id, item);
  }
  let maxIndex = 0;
  for (const childIdRaw of children) {
    const childId = String(childIdRaw || "").trim();
    if (!childId) continue;
    const label = String(store.labelById?.[childId] || projectById.get(childId)?.name || "").trim();
    const index = parseWorktreeRemarkIndex(label, base);
    if (index && index > maxIndex) maxIndex = index;
  }
  return maxIndex + 1;
}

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
 * - 仅保留有效项目 id 与目录路径；
 * - 按最近活跃时间优先，尽快回填用户更可能先点开的项目；
 * - 同优先级下按路径稳定排序，避免刷新顺序抖动。
 */
function buildStartupGitStatusQueue(projects: Project[]): Array<{ id: string; dir: string }> {
  const seen = new Set<string>();
  return [...projects]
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

type IdeOpenPrefs = {
  mode: "auto" | "builtin" | "custom";
  builtinId: BuiltinIdeId;
  customName: string;
  customCommand: string;
};

/**
 * 归一化内置 IDE 标识，非法值统一回退到 Cursor。
 */
function normalizeBuiltinIdeId(value: unknown): BuiltinIdeId {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "vscode" || raw === "cursor" || raw === "windsurf" || raw === "rider") return raw as BuiltinIdeId;
  return "cursor";
}

/**
 * 归一化默认 IDE 设置，确保渲染层始终使用稳定结构。
 */
function normalizeIdeOpenPrefs(value: unknown): IdeOpenPrefs {
  const raw = value && typeof value === "object" ? (value as any) : {};
  const modeRaw = String(raw.mode || "").trim().toLowerCase();
  const mode: IdeOpenPrefs["mode"] =
    modeRaw === "builtin" ? "builtin" : modeRaw === "custom" ? "custom" : "auto";
  return {
    mode,
    builtinId: normalizeBuiltinIdeId(raw.builtinId),
    customName: String(raw.customName || ""),
    customCommand: String(raw.customCommand || ""),
  };
}

/** 用原始毫秒值还原分页边界，避免 ISO 转换截断小数。 */
function historySessionPageCursor(session: HistorySession): HistoryPageCursor {
  return getHistoryPageCursor({ providerId: session.providerId, id: session.id, filePath: session.filePath, date: session.pageDate ?? (Date.parse(session.date) || 0) });
}

/** 按列表接口的顺序合并本地页和搜索结果。 */
function compareHistorySessions(a: HistorySession, b: HistorySession): number {
  const dateOrder = (b.pageDate ?? (Date.parse(b.date) || 0)) - (a.pageDate ?? (Date.parse(a.date) || 0));
  return dateOrder || compareHistoryPageCursors(historySessionPageCursor(a), historySessionPageCursor(b));
}

type HistoryBrowsePage = { sessions: HistorySession[]; nextCursor?: HistoryPageCursor; summaryPending?: boolean };
type HistoryIndexChanges = Map<string, HistorySession | null>;

export default function CodexFlowManagerUI() {
  const { t, i18n } = useTranslation(["projects", "history", "terminal", "settings", "common", "about", "git"]);
  const GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH = String((import.meta as any)?.env?.VITE_GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH || "").trim();
  const gitGraphProbeAutoOpenRef = useRef(false);
  const localeForI18n = useMemo(() => {
    const raw = String(i18n.language || "").toLowerCase();
    const base = raw.split("-")[0] || raw;
    return { raw, base };
  }, [i18n.language]);
  const resolveLocalizedText = React.useCallback((locales?: Record<string, string>, fallback?: string) => {
    if (locales && typeof locales === "object") {
      if (localeForI18n.raw && locales[localeForI18n.raw]) return locales[localeForI18n.raw];
      if (localeForI18n.base && locales[localeForI18n.base]) return locales[localeForI18n.base];
      const first = Object.values(locales)[0];
      if (first) return first;
    }
    return fallback || "";
  }, [localeForI18n]);
  // UI 调试开关：改为读取统一调试配置
  const uiDebugEnabled = React.useCallback(() => {
    try { return !!(window as any)?.host?.debug && !!((window as any).__cf_ui_debug_cache__); } catch { return false; }
  }, []);
  // 统一日志（仅在开启时输出）：优先写入主进程 perf.log；回退到 console
  const uiLog = React.useCallback((msg: string) => {
    if (!uiDebugEnabled()) return;
    try { (window as any).host?.utils?.perfLog?.(`[ui] ${msg}`); } catch { try { console.log(`[ui] ${msg}`); } catch {} }
  }, [uiDebugEnabled]);
  /**
   * 写入历史项目归属诊断日志，便于定位“点击历史后落到错误项目”的问题。
   */
  const logHistoryProjectResolution = React.useCallback((message: string) => {
    try { if (!(globalThis as any).__cf_history_debug__) return; } catch {}
    try { (window as any).host?.utils?.perfLog?.(`[history.project] ${message}`); } catch {}
  }, []);
  const notificationsDebugEnabled = React.useCallback(() => {
    try { return !!(window as any).__cf_notif_debug_cache__; } catch { return true; }
  }, []);
  const notifyLog = React.useCallback((msg: string) => {
    if (!notificationsDebugEnabled()) return;
    try { (window as any).host?.utils?.perfLog?.(`[notifications.renderer] ${msg}`); } catch {}
  }, [notificationsDebugEnabled]);
  // 是否显示右键调试菜单：开发环境、UI 调试开关或显式开关
  // 用于触发 memo 重新计算的轻量状态（由 debug.onChanged 事件驱动）
  const [debugRefreshTick, setDebugRefreshTick] = React.useState(0);
  const showNotifDebugMenu = React.useMemo(() => {
    try { const mode = (window as any).__cf_notif_menu_mode__ as 'auto'|'forceOn'|'forceOff'|undefined; if (mode === 'forceOn') return true; if (mode === 'forceOff') return false; } catch {}
    try { if (uiDebugEnabled()) return true; } catch {}
    try { if (notificationsDebugEnabled()) return true; } catch {}
    try { if ((import.meta as any)?.env?.DEV) return true; } catch {}
    return false;
  }, [notificationsDebugEnabled, uiDebugEnabled, debugRefreshTick]);
  useEffect(() => {
    notifyLog(`ctx.menu.toggle enabled=${showNotifDebugMenu ? '1' : '0'}`);
  }, [notifyLog, showNotifDebugMenu]);

  // 统一调试配置变更时，更新本地缓存判断（通过 preload 注入的 onChanged 已刷新全局）
  useEffect(() => {
    const off = (window as any)?.host?.debug?.onChanged?.(() => {
      try { setDebugRefreshTick((prev: number) => prev + 1); } catch {}
    });
    return () => { try { off && off(); } catch {} };
  }, []);
  const [devMeta, setDevMeta] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res: any = await window.host?.env?.getMeta?.();
        if (!active) return;
        if (res && res.ok && typeof res.isDev === 'boolean') setDevMeta(res.isDev);
      } catch {}
    })();
    return () => { active = false; };
  }, []);

  const isDevEnvironment = React.useMemo(() => {
    if (devMeta !== null) return devMeta;
    try {
      if ((import.meta as any)?.env?.DEV) return true;
    } catch {}
    try {
      const loc = window.location;
      const protocol = String(loc?.protocol || '').toLowerCase();
      if (protocol === 'http:' || protocol === 'https:') {
        const host = String(loc?.hostname || '').toLowerCase();
        if (!host || host === 'localhost' || host === '127.0.0.1') return true;
        if (host.endsWith('.localhost')) return true;
        if (protocol === 'http:') return true;
      }
    } catch {}
    try {
      if (uiDebugEnabled()) return true;
    } catch {}
    return false;
  }, [devMeta, uiDebugEnabled, debugRefreshTick]);

  // 诊断：打印当前页面上可能的"覆盖层/遮罩"信息以及活跃元素
  const dumpOverlayDiagnostics = React.useCallback((reason: string) => {
    if (!uiDebugEnabled()) return;
    try {
      const items: string[] = [];
      const all = Array.from(document.querySelectorAll<HTMLElement>('body *'));
      for (const el of all) {
        const cs = window.getComputedStyle(el);
        if (cs.position !== 'fixed') continue;
        const rect = el.getBoundingClientRect();
        const z = cs.zIndex || '';
        const pe = cs.pointerEvents || '';
        const vis = cs.visibility || '';
        const disp = cs.display || '';
        const op = cs.opacity || '';
        // 只输出可能拦截点击的元素（pointer-events 非 none，且有一定尺寸）
        const mayBlock = pe !== 'none' && rect.width >= 8 && rect.height >= 8;
        if (!mayBlock) continue;
        items.push(`fixed[${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}x${Math.round(rect.height)}] z=${z} pe=${pe} vis=${vis} disp=${disp} op=${op} cls=${(el.className||'').toString().slice(0,80)}`);
      }
      const ae = document.activeElement as HTMLElement | null;
      const aeInfo = ae ? `${ae.tagName.toLowerCase()}#${ae.id||''}.${(ae.className||'').toString().split(' ').slice(0,3).join('.')} pe=${(window.getComputedStyle(ae).pointerEvents||'')}` : 'null';
      uiLog(`overlay.dump:${reason} count=${items.length} activeEl=${aeInfo}`);
      for (const line of items) uiLog(`overlay.item ${line}`);
    } catch {}
  }, [uiLog, uiDebugEnabled]);
  // ---------- App State ----------
  const appBootId = useMemo(() => {
    try { return String(window.host?.app?.bootId || "").trim(); } catch { return ""; }
  }, []);
  const appWindowContext = useMemo(() => {
    try {
      const hostWindow = window.host?.app?.window;
      const id = String(hostWindow?.id || "").trim();
      const mode = hostWindow?.mode === "detached-tab" ? "detached-tab" : "main";
      if (id)
        return {
          windowId: id,
          mode,
          isDetachedTabWindow: mode === "detached-tab" && id !== MAIN_APP_WINDOW_ID,
        };
    } catch {}
    return parseAppWindowContext();
  }, []);
  const currentWindowId = appWindowContext.windowId;
  const isDetachedTabWindow = appWindowContext.isDetachedTabWindow;
  const [appBrandIconSrc, setAppBrandIconSrc] = useState("");
  const [detachedWindowMaximized, setDetachedWindowMaximized] = useState(false);
  useEffect(() => {
    if (!isDetachedTabWindow) return;
    let disposed = false;
    void (async () => {
      try {
        const res = await window.host?.app?.getBrandAssets?.();
        const iconSrc = res?.ok ? String(res.iconDataUrl || "").trim() : "";
        if (!disposed && iconSrc) setAppBrandIconSrc(iconSrc);
      } catch {}
    })();
    return () => {
      disposed = true;
    };
  }, [isDetachedTabWindow]);
  useEffect(() => {
    if (!isDetachedTabWindow) return;
    let disposed = false;
    const applyWindowState = (payload?: { isMaximized?: boolean }) => {
      if (!disposed && typeof payload?.isMaximized === "boolean")
        setDetachedWindowMaximized(payload.isMaximized);
    };
    void (async () => {
      try {
        const res = await window.host?.app?.getWindowState?.();
        if (res?.ok) applyWindowState(res);
      } catch {}
    })();
    const off = window.host?.app?.onWindowStateChanged?.(applyWindowState);
    return () => {
      disposed = true;
      try { off?.(); } catch {}
    };
  }, [isDetachedTabWindow]);
  const restoredConsoleSession = useMemo(() => {
    // 若无法获取 bootId，则不做会话恢复，避免跨重启残留无效控制台
    if (!appBootId) return null;
    return loadConsoleSession({ currentBootId: appBootId });
  }, [appBootId]);
  /**
   * 恢复仅在“同一 bootId”内有效的运行态草稿快照，用于补回渲染进程刷新造成的输入丢失。
   */
  const restoredRendererDraftRecovery = useMemo(() => {
    if (!appBootId) return null;
    return loadRendererDraftRecovery({ currentBootId: appBootId });
  }, [appBootId]);
  /**
   * 将恢复快照中的 tab 输入草稿还原为运行态 state 初始值。
   */
  const restoredTabDraftState = useMemo(() => {
    const nextChipsByTab: Record<string, PathChip[]> = {};
    const nextDraftByTab: Record<string, string> = {};
    const source = restoredRendererDraftRecovery?.tabInputsByTab || {};
    for (const [tabIdRaw, item] of Object.entries(source)) {
      const tabId = String(tabIdRaw || "").trim();
      if (!tabId || !item) continue;
      const draft = String(item.draft ?? "");
      const chips = restoreRecoveryPathChips(item.chips) as unknown as PathChip[];
      if (draft) nextDraftByTab[tabId] = draft;
      if (chips.length > 0) nextChipsByTab[tabId] = chips;
    }
    return {
      chipsByTab: nextChipsByTab,
      draftByTab: nextDraftByTab,
    };
  }, [restoredRendererDraftRecovery]);
  /**
   * 将恢复快照中的 worktree 创建草稿还原为内存缓存，保证刷新后仍可找回 fromPaste 图片。
   */
  const restoredWorktreeCreateDraftByRepoId = useMemo<Record<string, WorktreeCreateDialogDraftRecord>>(() => {
    const out: Record<string, WorktreeCreateDialogDraftRecord> = {};
    const source = restoredRendererDraftRecovery?.worktreeCreateDraftByRepoId || {};
    for (const [repoIdRaw, item] of Object.entries(source)) {
      const repoId = String(repoIdRaw || "").trim();
      if (!repoId || !item) continue;
      const multiCounts = normalizeWorktreeProviderCounts(item.multiCounts);
      const singleProviderId = normalizeWorktreeProviderId(item.singleProviderId);
      out[repoId] = {
        baseBranch: String(item.baseBranch || "").trim(),
        remarkBaseName: normalizeWorktreeRemarkBaseName(item.remarkBaseName),
        selectedChildWorktreeIds: Array.isArray(item.selectedChildWorktreeIds) ? item.selectedChildWorktreeIds.map((id) => String(id || "").trim()).filter(Boolean) : [],
        promptChips: restoreRecoveryPathChips(item.promptChips) as unknown as PathChip[],
        promptDraft: String(item.promptDraft ?? ""),
        useYolo: typeof item.useYolo === "boolean" ? item.useYolo : true,
        useMultipleModels: typeof item.useMultipleModels === "boolean" ? item.useMultipleModels : false,
        singleProviderId,
        multiCounts,
      };
    }
    return out;
  }, [restoredRendererDraftRecovery]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectsHydrated, setProjectsHydrated] = useState<boolean>(false);
  const [dirTreeHydrated, setDirTreeHydrated] = useState(false);
  const [dirTreeStore, setDirTreeStore] = useState<DirTreeStore>(() => ({
    version: 1,
    rootOrder: [],
    parentById: {},
    childOrderByParent: {},
    expandedById: {},
    labelById: {},
  }));
  const dirTreeStoreRef = useRef<DirTreeStore | null>(null);
  const [gitInfoByProjectId, setGitInfoByProjectId] = useState<Record<string, GitDirInfo>>({});
  const [buildRunCfgByDirKey, setBuildRunCfgByDirKey] = useState<Record<string, DirBuildRunConfig | null>>({});
  const buildRunCfgByDirKeyRef = useRef<Record<string, DirBuildRunConfig | null>>({});
  const [dirDrag, setDirDrag] = useState<{ draggingId: string; overId?: string; position?: "before" | "after" | "asChild" | "root-end" } | null>(null);
  const [buildRunDialog, setBuildRunDialog] = useState<BuildRunDialogState>(() => ({
    open: false,
    action: "build",
    projectId: "",
    saveScope: "self",
    parentProjectId: undefined,
    draft: createEmptyBuildRunCommandConfig(),
    advanced: false,
  }));
  const [dirLabelDialog, setDirLabelDialog] = useState<DirLabelDialogState>(() => ({ open: false, projectId: "", draft: "" }));
  const [gitWorktreeAutoCommitEnabled, setGitWorktreeAutoCommitEnabled] = useState<boolean>(true);
  const [gitWorktreeCopyRulesOnCreate, setGitWorktreeCopyRulesOnCreate] = useState<boolean>(true);
  const [gitWorktreeGitPath, setGitWorktreeGitPath] = useState<string>("");
	  const [gitWorktreeExternalGitToolId, setGitWorktreeExternalGitToolId] = useState<ExternalGitToolId>("rider");
	  const [gitWorktreeExternalGitToolCustomCommand, setGitWorktreeExternalGitToolCustomCommand] = useState<string>("");
	  const [gitWorktreeTerminalCommand, setGitWorktreeTerminalCommand] = useState<string>("");
		  const [worktreeCreateDialog, setWorktreeCreateDialog] = useState<WorktreeCreateDialogState>(() => ({
		    open: false,
	    repoProjectId: "",
	    branches: [],
	    baseBranch: "",
	    loadingBranches: false,
	    requiresInitialCommit: false,
	    remarkBaseName: "",
	    selectedChildWorktreeIds: [],
	    promptChips: [],
	    promptDraft: "",
    useYolo: true,
    useMultipleModels: false,
    singleProviderId: "codex",
    multiCounts: createWorktreeProviderCounts("codex", 1),
	    creating: false,
	    error: undefined,
	  }));
	  const [worktreeCreatePromptFullscreenOpen, setWorktreeCreatePromptFullscreenOpen] = useState<boolean>(false);
	  /** worktree 创建任务中的 taskId（按同一主工作区的管理作用域复用，避免主/子级并发创建）。 */
	  const worktreeCreateRunningTaskIdByScopeIdRef = useRef<Record<string, string>>({});
	  /** worktree 创建面板的“上次设置”缓存：按 repoProjectId 隔离，避免不同项目互相覆盖。 */
	  const worktreeCreateDraftByRepoIdRef = useRef<Record<string, WorktreeCreateDialogDraftRecord>>(restoredWorktreeCreateDraftByRepoId);
	  /** worktree 创建面板偏好落盘防抖计时器（localStorage，按 repo 隔离）。 */
	  const worktreeCreatePrefsPersistTimersRef = useRef<Record<string, number>>({});
	  /** 回收任务运行中的 taskId（用于“可关闭/可重开”的进度面板）。 */
	  const worktreeRecycleRunningTaskIdByProjectIdRef = useRef<Record<string, string>>({});
	  /** 回收弹窗：分叉点解析的请求序号（用于避免竞态覆盖）。 */
	  const worktreeRecycleForkPointReqIdRef = useRef<number>(0);
	  /** 回收弹窗：分叉点搜索的请求序号（用于避免竞态覆盖）。 */
	  const worktreeRecycleForkPointSearchReqIdRef = useRef<number>(0);

	  /**
	   * worktree 创建面板关闭时，同步关闭“初始提示词大屏编辑”弹窗，避免状态残留导致下次打开直接弹出。
	   */
		  useEffect(() => {
		    if (!worktreeCreateDialog.open) setWorktreeCreatePromptFullscreenOpen(false);
		  }, [worktreeCreateDialog.open]);

		  /**
		   * 将 worktree 创建面板的 PathChip 转为可持久化的最小结构（用于 localStorage）。
		   * - 会过滤 `fromPaste` 的临时图片：这些文件会在应用关闭/下次启动时清理，跨会话持久化没有意义；
		   * - 去除 blob/previewUrl 等运行态字段，避免序列化失败或产生无效数据。
		   */
		  const toPersistedWorktreePromptChips = useCallback((chips: PathChip[]): PersistedWorktreePromptChip[] => {
		    const list = Array.isArray(chips) ? chips : [];
		    const out: PersistedWorktreePromptChip[] = [];
		    for (const chip of list) {
		      if (!chip) continue;
		      if ((chip as any).fromPaste) continue;
		      const winPath = String((chip as any).winPath || "").trim();
		      const wslPath = String((chip as any).wslPath || "").trim();
		      const fileName = String((chip as any).fileName || "").trim();
		      const rulePath = String((chip as any).rulePath || "").trim();
		      const kind = String((chip as any).chipKind || "").trim();
		      const chipKind = (kind === "file" || kind === "image" || kind === "rule") ? (kind as any) : undefined;
		      const isDir = typeof (chip as any).isDir === "boolean" ? (chip as any).isDir : undefined;
		      if (!winPath && !wslPath && !fileName && !rulePath) continue;
		      out.push({
		        chipKind,
		        winPath: winPath || undefined,
		        wslPath: wslPath || undefined,
		        fileName: fileName || undefined,
		        isDir,
		        rulePath: rulePath || undefined,
		      });
		    }
		    return out;
		  }, []);

		  /**
		   * 将持久化的提示词 chips 还原为 PathChip（不恢复预览，仅用于显示与插入路径）。
		   */
		  const restoreWorktreePromptChips = useCallback((chips: PersistedWorktreePromptChip[] | null | undefined): PathChip[] => {
		    const list = Array.isArray(chips) ? chips : [];
		    const out: PathChip[] = [];
		    for (const chip of list) {
		      if (!chip) continue;
		      const winPath = String(chip.winPath || "").trim();
		      const wslPath = String(chip.wslPath || "").trim();
		      const fileName = String(chip.fileName || "").trim();
		      const rulePath = String(chip.rulePath || "").trim();
		      const kind = String(chip.chipKind || "").trim();
		      const chipKind = (kind === "file" || kind === "image" || kind === "rule") ? (kind as any) : undefined;
		      const isDir = typeof chip.isDir === "boolean" ? chip.isDir : undefined;
		      if (!winPath && !wslPath && !fileName && !rulePath) continue;
		      out.push({
		        id: uid(),
		        blob: new Blob(),
		        previewUrl: "",
		        type: chipKind === "rule" ? "text/rule" : "text/path",
		        size: 0,
		        saved: true,
		        fromPaste: false,
		        winPath: winPath || undefined,
		        wslPath: wslPath || undefined,
		        fileName: fileName || (wslPath ? (wslPath.split("/").pop() || "") : "") || undefined,
		        chipKind,
		        rulePath: rulePath || undefined,
		        isDir: isDir as any,
		      } as any);
		    }
		    return out;
		  }, []);

		  /**
		   * 从 worktreeCreateDialog 状态提取可持久化偏好（用于“每个项目独立记录上次设置”）。
		   */
		  const buildWorktreeCreatePrefsFromDialog = useCallback((state: WorktreeCreateDialogState): WorktreeCreatePrefs => {
		    const singleProviderId = normalizeWorktreeProviderId(state.singleProviderId);
		    const multiCounts = normalizeWorktreeProviderCounts(state.multiCounts);
		    return {
		      baseBranch: String(state.baseBranch || "").trim(),
		      remarkBaseName: normalizeWorktreeRemarkBaseName(state.remarkBaseName),
		      selectedChildWorktreeIds: Array.isArray(state.selectedChildWorktreeIds) ? state.selectedChildWorktreeIds.map((x) => String(x || "").trim()).filter(Boolean) : [],
		      promptChips: toPersistedWorktreePromptChips(state.promptChips),
		      promptDraft: String(state.promptDraft ?? ""),
		      useYolo: !!state.useYolo,
		      useMultipleModels: !!state.useMultipleModels,
		      singleProviderId,
		      multiCounts,
		    };
		  }, [toPersistedWorktreePromptChips]);

		  /**
		   * 清理指定 repo 的 worktree 创建偏好防抖计时器，避免旧快照在重置后回写。
		   */
			  const clearWorktreeCreatePrefsPersistTimer = useCallback((repoProjectId: string) => {
			    const repoId = String(repoProjectId || "").trim();
			    if (!repoId) return;
			    try {
			      const timers = worktreeCreatePrefsPersistTimersRef.current;
			      const timerId = timers[repoId];
			      if (typeof timerId !== "number") return;
			      window.clearTimeout(timerId);
			      delete timers[repoId];
			    } catch {}
			  }, []);

			  /**
			   * 在“从分支创建 worktree”首次成功启动实例后，重置非模型实例类记忆。
			   * - 当前需求规则要求：仅保留模型实例相关设置（YOLO、多模型开关、引擎选择与计数）；
			   * - 其余记忆（baseBranch、工作区备注名、复用已有子 worktree、初始提示词）全部清空；
			   * - 这样下次打开面板时，会回到接近初始提示的状态，避免把上一次的分支/复用选择继续带入。
			   */
			  const resetWorktreeCreateTransientRecord = useCallback((repoProjectId: string) => {
			    const repoId = String(repoProjectId || "").trim();
			    if (!repoId) return;
			    const repoProject = projectsRef.current.find((item) => String(item?.id || "").trim() === repoId) || null;
			    const nextRemarkBaseName = repoProject
			      ? (() => {
			          const label = normalizeWorktreeRemarkBaseName(dirTreeStore.labelById[String(repoProject?.id || "").trim()] || "");
			          if (label) return label;
			          return normalizeWorktreeRemarkBaseName(repoProject?.name || "");
			        })()
			      : "";

		    clearWorktreeCreatePrefsPersistTimer(repoId);

		    // 1) 内存缓存：保留模型实例相关设置，清空其余瞬时字段
		    try {
		      const prev = worktreeCreateDraftByRepoIdRef.current[repoId];
		      if (prev) {
		        worktreeCreateDraftByRepoIdRef.current[repoId] = {
		          ...prev,
		          baseBranch: "",
		          remarkBaseName: nextRemarkBaseName,
		          selectedChildWorktreeIds: [],
		          promptChips: [],
		          promptDraft: "",
		        };
		      }
		    } catch {}

		    // 2) localStorage：只保留模型实例相关设置，并将备注恢复为“首次打开时的默认值”
		    try { clearWorktreeCreateTransientPrefs(repoId, { remarkBaseName: nextRemarkBaseName }); } catch {}

		    // 3) 当前 UI：若仍对应同一 repo，则同步清空，避免后续重新打开仍看到旧值
			    setWorktreeCreateDialog((prev) => {
			      if (prev.repoProjectId !== repoId) return prev;
			      if (
			        !String(prev.baseBranch || "").trim()
			        && !normalizeWorktreeRemarkBaseName(prev.remarkBaseName)
			        && (prev.selectedChildWorktreeIds?.length || 0) === 0
			        && (prev.promptChips?.length || 0) === 0
			        && !String(prev.promptDraft || "").trim()
			      ) {
			        return prev;
			      }
			      return {
			        ...prev,
			        baseBranch: "",
			        remarkBaseName: nextRemarkBaseName,
			        selectedChildWorktreeIds: [],
			        promptChips: [],
			        promptDraft: "",
			      };
			    });
			  }, [clearWorktreeCreatePrefsPersistTimer, dirTreeStore.labelById]);

			  /**
			   * worktree 创建面板字段变更时，更新“按项目隔离”的内存缓存，并防抖写入 localStorage。
			   */
			  useEffect(() => {
			    const repoId = String(worktreeCreateDialog.repoProjectId || "").trim();
			    if (!repoId) return;

			    // 内存缓存：保留完整 chips（含 fromPaste），保证“关闭/重新打开面板”时体验一致
			    worktreeCreateDraftByRepoIdRef.current[repoId] = {
			      baseBranch: String(worktreeCreateDialog.baseBranch || "").trim(),
			      remarkBaseName: normalizeWorktreeRemarkBaseName(worktreeCreateDialog.remarkBaseName),
			      selectedChildWorktreeIds: Array.isArray(worktreeCreateDialog.selectedChildWorktreeIds) ? worktreeCreateDialog.selectedChildWorktreeIds : [],
			      promptChips: Array.isArray(worktreeCreateDialog.promptChips) ? worktreeCreateDialog.promptChips : [],
			      promptDraft: String(worktreeCreateDialog.promptDraft ?? ""),
			      useYolo: !!worktreeCreateDialog.useYolo,
			      useMultipleModels: !!worktreeCreateDialog.useMultipleModels,
			      singleProviderId: worktreeCreateDialog.singleProviderId,
			      multiCounts: worktreeCreateDialog.multiCounts,
			    };

				    // localStorage：仅保存可跨会话复用的字段（过滤 fromPaste、去掉运行态字段）
				    try {
				      const timers = worktreeCreatePrefsPersistTimersRef.current;
				      clearWorktreeCreatePrefsPersistTimer(repoId);
				      const snapshot = worktreeCreateDialog;
				      const timer = window.setTimeout(() => {
				        try { saveWorktreeCreatePrefs(repoId, buildWorktreeCreatePrefsFromDialog(snapshot)); } catch {}
				        try { delete worktreeCreatePrefsPersistTimersRef.current[repoId]; } catch {}
				      }, 240);
				      timers[repoId] = timer;
				    } catch {}
				  }, [
			    buildWorktreeCreatePrefsFromDialog,
			    worktreeCreateDialog.baseBranch,
			    worktreeCreateDialog.multiCounts,
			    worktreeCreateDialog.promptChips,
			    worktreeCreateDialog.promptDraft,
			    worktreeCreateDialog.remarkBaseName,
			    worktreeCreateDialog.repoProjectId,
			    worktreeCreateDialog.selectedChildWorktreeIds,
			    worktreeCreateDialog.singleProviderId,
			    worktreeCreateDialog.useMultipleModels,
			    worktreeCreateDialog.useYolo,
			    clearWorktreeCreatePrefsPersistTimer,
			  ]);
			  const [worktreeCreateProgress, setWorktreeCreateProgress] = useState<WorktreeCreateProgressState>(() => ({
			    open: false,
			    repoProjectId: "",
			    taskId: "",
	    status: "running",
	    log: "",
	    logOffset: 0,
	    totalCount: 0,
	    completedCount: 0,
	    successCount: 0,
	    failedCount: 0,
	    allCompleted: false,
	    worktreeStates: [],
	    estimatedTaskTimeoutMs: undefined,
	    postStateByKey: {},
	    updatedAt: 0,
	    error: undefined,
	  }));
	  const [worktreeRecycleProgress, setWorktreeRecycleProgress] = useState<WorktreeRecycleProgressState>(() => ({
	    open: false,
	    projectId: "",
	    taskId: "",
	    status: "running",
	    log: "",
	    logOffset: 0,
	    updatedAt: 0,
	    error: undefined,
	  }));
	  const [noticeDialog, setNoticeDialog] = useState<NoticeDialogState>(() => ({ open: false, title: "", message: "" }));
  const pendingCommandSendByTabRef = useRef(new Set<string>());
	  const [worktreeRecycleDialog, setWorktreeRecycleDialog] = useState<WorktreeRecycleDialogState>(() => ({
	    open: false,
	    projectId: "",
    repoMainPath: "",
    branches: [],
    baseBranch: "",
    wtBranch: "",
    range: "since_fork",
    forkPointValue: "",
    forkPointTouched: false,
    forkPointPinned: [],
    forkPointSearchItems: [],
    forkPointSearchQuery: "",
    forkPointPinnedLoading: false,
    forkPointSearchLoading: false,
    forkPointError: undefined,
    mode: "squash",
    commitMessage: "",
    loading: false,
    running: false,
    error: undefined,
  }));
  const [worktreeDeleteDialog, setWorktreeDeleteDialog] = useState<WorktreeDeleteDialogState>(() => ({
    open: false,
    projectId: "",
    prefsKey: undefined,
    action: "delete",
    afterRecycle: false,
    afterRecycleHint: undefined,
    branches: [],
    resetTargetBranch: "",
    loadingBranches: false,
    branchLoadError: undefined,
    running: false,
    needsForceRemoveWorktree: false,
    needsForceDeleteBranch: false,
    needsForceResetWorktree: false,
    progress: undefined,
    error: undefined,
  }));
  const [worktreePostRecycleDialog, setWorktreePostRecycleDialog] = useState<WorktreePostRecycleDialogState>(() => ({ open: false, projectId: "", hint: undefined }));
  const [worktreePostSetupDialog, setWorktreePostSetupDialog] = useState<WorktreePostSetupDialogState>(() => ({
    open: false,
    projectId: "",
    itemsDraft: "",
    commandDraft: "",
    applyAfterReset: true,
    saving: false,
    error: undefined,
  }));
  const worktreeDeleteInFlightByProjectIdRef = useRef<Record<string, boolean>>({});
  const [worktreeDeleteInFlightByProjectId, setWorktreeDeleteInFlightByProjectId] = useState<Record<string, boolean>>({});
  const [worktreeBlockedDialog, setWorktreeBlockedDialog] = useState<{ open: boolean; count: number }>(() => ({ open: false, count: 0 }));
  const worktreeBlockedDialogResolverRef = useRef<((proceed: boolean) => void) | null>(null);
  const [worktreeRecycleTerminalAgentsDialog, setWorktreeRecycleTerminalAgentsDialog] = useState<{ open: boolean; count: number }>(() => ({ open: false, count: 0 }));
  const worktreeRecycleTerminalAgentsDialogResolverRef = useRef<((proceed: boolean) => void) | null>(null);
  const [baseWorktreeDirtyDialog, setBaseWorktreeDirtyDialog] = useState<BaseWorktreeDirtyDialogState>(() => ({ open: false, repoMainPath: "" }));
  const [gitActionErrorDialog, setGitActionErrorDialog] = useState<GitActionErrorDialogState>(() => ({
    open: false,
    title: "",
    message: "",
    dir: "",
  }));
  const [gitRepoInitDialog, setGitRepoInitDialog] = useState<GitRepoInitDialogState>(() => ({
    open: false,
    projectId: "",
    running: false,
    error: undefined,
  }));
  const [gitRepoInitProgress, setGitRepoInitProgress] = useState<GitRepoInitProgressState>(() => ({
    open: false,
    projectId: "",
    status: "running",
    log: "",
    updatedAt: 0,
    error: undefined,
  }));
  const gitRepoInitRunningByProjectIdRef = useRef<Record<string, boolean>>({});
  const [gitRepoInitRunningByProjectId, setGitRepoInitRunningByProjectId] = useState<Record<string, boolean>>({});
  const gitRepoInitProgressByProjectIdRef = useRef<Record<string, GitRepoInitProgressSnapshot>>({});

  /**
   * 设置某个 worktree 的“删除进行中”标记。
   * - 用于禁用侧栏按钮，避免重复触发删除（尤其是用户关闭弹窗后再次点击）。
   */
  const setWorktreeDeleteInFlight = useCallback((projectId: string, inFlight: boolean) => {
    const pid = String(projectId || "").trim();
    if (!pid) return;
    worktreeDeleteInFlightByProjectIdRef.current[pid] = inFlight;
    setWorktreeDeleteInFlightByProjectId((prev) => {
      const next = { ...(prev || {}) } as Record<string, boolean>;
      if (inFlight) next[pid] = true;
      else delete next[pid];
      return next;
    });
  }, []);
  const [hiddenProjects, setHiddenProjects] = useState(() => loadHiddenProjects());
  const [showHiddenProjects, setShowHiddenProjects] = useState<boolean>(() => loadShowHiddenProjects());
  const [query, setQuery] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => {
    const state = restoredConsoleSession?.windowUiStateById?.[currentWindowId];
    return String(state?.selectedProjectId || "").trim();
  });
  const hiddenProjectIdSet = useMemo(() => new Set(projects.filter(createHiddenProjectMatcher(hiddenProjects)).map((project) => project.id)), [hiddenProjects, projects]);
  const visibleProjects = useMemo(() => {
    if (showHiddenProjects) return projects;
    // 路径检查完成后自动隐藏无效目录，眼睛按钮可显示；不写入手动隐藏列表。
    return projects.filter((p) => {
      const git = gitInfoByProjectId[p.id];
      return !hiddenProjectIdSet.has(p.id) && (!git || (git.exists && git.isDirectory));
    });
  }, [projects, showHiddenProjects, hiddenProjectIdSet, gitInfoByProjectId]);
  const selectedProject = useMemo(
    () => visibleProjects.find((p) => p.id === selectedProjectId) || null,
    [visibleProjects, selectedProjectId]
  );
  const [projectSort, setProjectSort] = useState<ProjectSortKey>(() => {
    if (typeof window === "undefined") return "recent";
    try {
      const saved = window.localStorage?.getItem(PROJECT_SORT_STORAGE_KEY);
      if (saved === "recent" || saved === "name" || saved === "manual") return saved;
    } catch {}
    return "recent";
  });
  useEffect(() => {
    if (typeof window === "undefined") return;
    try { window.localStorage?.setItem(PROJECT_SORT_STORAGE_KEY, projectSort); } catch {}
  }, [projectSort]);
  const sortedProjects = useMemo(() => {
    const list = [...visibleProjects];
    const getRecentTimestamp = (project: Project): number => {
      if (typeof project.lastOpenedAt === "number" && !Number.isNaN(project.lastOpenedAt)) {
        return project.lastOpenedAt;
      }
      if (typeof project.createdAt === "number" && !Number.isNaN(project.createdAt)) {
        return project.createdAt;
      }
      return 0;
    };
    const compareByName = (a: Project, b: Project): number => {
      const nameDiff = (a.name || "").localeCompare(b.name || "", undefined, { sensitivity: "base", numeric: true });
      if (nameDiff !== 0) return nameDiff;
      return (a.winPath || "").localeCompare(b.winPath || "", undefined, { sensitivity: "base", numeric: true });
    };
    if (projectSort === "manual") {
      const rank = new Map<string, number>();
      for (let i = 0; i < dirTreeStore.rootOrder.length; i++) {
        const id = dirTreeStore.rootOrder[i];
        if (id && !rank.has(id)) rank.set(id, i);
      }
      list.sort((a, b) => {
        const ra = rank.has(a.id) ? (rank.get(a.id) as number) : Number.MAX_SAFE_INTEGER;
        const rb = rank.has(b.id) ? (rank.get(b.id) as number) : Number.MAX_SAFE_INTEGER;
        if (ra !== rb) return ra - rb;
        return compareByName(a, b);
      });
      return list;
    }
    list.sort((a, b) => {
      if (projectSort === "name") return compareByName(a, b);
      const recentDiff = getRecentTimestamp(b) - getRecentTimestamp(a);
      if (recentDiff !== 0) return recentDiff;
      return compareByName(a, b);
    });
    return list;
  }, [dirTreeStore.rootOrder, visibleProjects, projectSort]);
  const handleProjectSortChange = useCallback((value: string) => {
    if (value === "recent" || value === "name" || value === "manual") {
      setProjectSort(value);
    }
  }, []);
  const projectSortLabel = useMemo(() => {
    if (projectSort === "manual") return t("projects:sortManual", "手动") as string;
    if (projectSort === "name") return t("projects:sortName") as string;
    return t("projects:sortRecent") as string;
  }, [projectSort, t]);

  useEffect(() => {
    saveHiddenProjects(hiddenProjects);
  }, [hiddenProjects]);

  useEffect(() => {
    saveShowHiddenProjects(showHiddenProjects);
  }, [showHiddenProjects]);

  useEffect(() => {
    // 扫描缺项不代表用户取消隐藏，保留记录并为旧编号补存稳定目录。
    if (!projectsHydrated) return;
    setHiddenProjects((prev) => reconcileHiddenProjects(prev, projects));
  }, [projectsHydrated, projects]);

  // 目录树：保留暂时缺席的项目，并按稳定目录迁移编号。
  useEffect(() => {
    if (!projectsHydrated || !dirTreeHydrated) return;
    reconcileWorktreeCreatePrefs(projects, dirTreeStore.projectPathById);
    const { next, changed } = normalizeDirTreeStore(dirTreeStore, projects);
    if (changed) setDirTreeStore(next);
  }, [dirTreeStore, projects, projectsHydrated, dirTreeHydrated]);

  // 目录树：持久化（轻量防抖，避免拖拽过程中频繁写盘）
  useEffect(() => {
    if (!projectsHydrated || !dirTreeHydrated) return;
    const timer = window.setTimeout(async () => {
      try {
        const result = await (window as any).host?.dirTree?.set?.(dirTreeStore);
        if (result && !result.ok) console.warn("dirTree.set failed", result.error);
      } catch (error) { console.warn("dirTree.set failed", error); }
    }, 200);
    return () => { try { window.clearTimeout(timer); } catch {} };
  }, [dirTreeStore, projectsHydrated, dirTreeHydrated]);

  // Git 状态：项目列表一到位就开始分批刷新，优先回填最近项目，避免启动时长时间看不到 worktree 入口
  useEffect(() => {
    let cancelled = false;
    const orderedPairs = buildStartupGitStatusQueue(projects);
    const activeIds = new Set(orderedPairs.map((item) => item.id));

    setGitInfoByProjectId((prev) => {
      const next: Record<string, GitDirInfo> = {};
      let changed = false;
      for (const [projectId, info] of Object.entries(prev || {})) {
        if (!activeIds.has(projectId)) {
          changed = true;
          continue;
        }
        next[projectId] = info;
      }
      return changed ? next : prev;
    });

    if (orderedPairs.length === 0) {
      return () => { cancelled = true; };
    }

    /**
     * 按批次读取 Git 状态，并将结果增量合并到当前缓存。
     */
    const loadGitInfoBatch = async (batch: Array<{ id: string; dir: string }>): Promise<void> => {
      if (batch.length === 0) return;
      const res: any = await (window as any).host?.gitWorktree?.statusBatch?.(batch.map((item) => item.dir));
      if (cancelled) return;
      if (!(res && res.ok && Array.isArray(res.items))) return;
      const items = res.items as GitDirInfo[];
      setGitInfoByProjectId((prev) => {
        const next = { ...prev };
        let changed = false;
        for (let i = 0; i < batch.length; i++) {
          const projectId = batch[i]?.id;
          const info = items[i];
          if (!projectId || !info) continue;
          next[projectId] = info;
          changed = true;
        }
        return changed ? next : prev;
      });
    };

    (async () => {
      try {
        for (let start = 0; start < orderedPairs.length; start += STARTUP_GIT_STATUS_BATCH_SIZE) {
          await loadGitInfoBatch(orderedPairs.slice(start, start + STARTUP_GIT_STATUS_BATCH_SIZE));
          if (cancelled) return;
        }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [projects]);

  /**
   * 解析当前节点所属 worktree 组的“管理父节点”。
   * - 主工作区返回自身；
   * - 子 worktree 返回其主工作区节点；
   * - 被提升为根级的副 worktree 也会尽量回溯到主工作区节点。
   */
  const resolveWorktreeManagementParentProjectId = useCallback((projectId: string): string => {
    return resolveWorktreeManagementParentProjectIdFromStore({
      projectId,
      store: dirTreeStore,
      projects,
      gitInfoByProjectId,
    });
  }, [dirTreeStore, gitInfoByProjectId, projects]);

  /**
   * 获取当前节点所在 worktree 组下可复用的子 worktree 顺序列表。
   */
  const listManagedWorktreeChildIds = useCallback((projectId: string): string[] => {
    return listManagedWorktreeChildIdsFromStore({
      projectId,
      store: dirTreeStore,
      projects,
      gitInfoByProjectId,
    });
  }, [dirTreeStore, gitInfoByProjectId, projects]);

  // Worktree 创建面板：当实例数/子节点变化时，裁剪“复用子 worktree”的选择，避免超出上限或引用失效
  useEffect(() => {
    if (!worktreeCreateDialog.open) return;
    const repoId = String(worktreeCreateDialog.repoProjectId || "").trim();
    if (!repoId) return;

    const selectedRaw = Array.isArray(worktreeCreateDialog.selectedChildWorktreeIds) ? worktreeCreateDialog.selectedChildWorktreeIds : [];
    if (selectedRaw.length === 0) return;
    if (!projectsHydrated || !dirTreeHydrated || !canValidateWorktreeSelection({ projectId: repoId, projects, gitInfoByProjectId }, selectedRaw)) return;

    const total = worktreeCreateDialog.useMultipleModels ? sumWorktreeProviderCounts(worktreeCreateDialog.multiCounts) : 1;
    const allowedOrder = listManagedWorktreeChildIds(repoId);
    const trimmed = trimSelectedIdsByOrder({ selectedIds: selectedRaw, allowedOrder, limit: total });

    if (areStringArraysEqual(selectedRaw, trimmed)) return;
    setWorktreeCreateDialog((prev) => {
      if (!prev.open || prev.repoProjectId !== repoId) return prev;
      return { ...prev, selectedChildWorktreeIds: trimmed };
    });
  }, [
    listManagedWorktreeChildIds,
    projectsHydrated,
    dirTreeHydrated,
    projects,
    gitInfoByProjectId,
    worktreeCreateDialog.multiCounts,
    worktreeCreateDialog.open,
    worktreeCreateDialog.repoProjectId,
    worktreeCreateDialog.selectedChildWorktreeIds,
    worktreeCreateDialog.useMultipleModels,
  ]);

  useEffect(() => {
    if (!projectsHydrated) return;
    // 如果没有可见项目，清空选择
    if (visibleProjects.length === 0) {
      if (selectedProjectId !== "") setSelectedProjectId("");
      return;
    }
    // 如果当前选中的项目已被隐藏或删除，清空选择（回到首页）
    if (selectedProjectId && !visibleProjects.some((p) => p.id === selectedProjectId)) {
      setSelectedProjectId("");
    }
  }, [projectsHydrated, visibleProjects, selectedProjectId]);

  // 切换项目时：确保/加载文件索引并推送至前端 Worker
  useEffect(() => {
    (async () => {
      try {
        const root = selectedProject?.winPath || '';
        if (root) await setActiveFileIndexRoot(root);
      } catch {}
    })();
  }, [selectedProject?.winPath]);

  // Console tabs per project
  const [tabsByProject, setTabsByProject] = useState<Record<string, ConsoleTab[]>>(() => {
    const out: Record<string, ConsoleTab[]> = {};
    const from = restoredConsoleSession?.tabsByProject || {};
    for (const [projectId, list] of Object.entries(from)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      out[projectId] = list.map((tab) => ({
        id: tab.id,
        name: tab.name,
        nameSource: tab.nameSource,
        kind: tab.kind === "git" ? "git" : "terminal",
        providerId: tab.providerId,
        windowId: resolveTabWindowId(tab),
        historySessionId: tab.historySessionId,
        createdAt: tab.createdAt,
        logs: [],
      }));
    }
    return out;
  });
  const allProjectTabs = tabsByProject[selectedProjectId] || [];
  const tabs = useMemo(() => allProjectTabs.filter((tab) => isTabOwnedByWindow(tab, currentWindowId)), [allProjectTabs, currentWindowId]);
  const hasProjectGitWorkbenchTab = allProjectTabs.some((tab) => tab.kind === "git");
  useEffect(() => {
    if (!Object.values(tabsByProject).some((list) => (list || []).some((tab) => tab.kind === "git"))) return;
    preloadGitWorkbenchModule();
  }, [tabsByProject]);
  const [activeTabId, setActiveTabId] = useState<string | null>(() => {
    const state = restoredConsoleSession?.windowUiStateById?.[currentWindowId];
    return state?.activeTabIdByProject?.[selectedProjectId] || null;
  });
  const activeTabIdRef = useRef<string | null>(null);
  // 记录每个项目的活跃 tab，切换项目时恢复对应的活跃 tab，避免切换关闭控制台
  const [activeTabByProject, setActiveTabByProject] = useState<Record<string, string | null>>(() => {
    const state = restoredConsoleSession?.windowUiStateById?.[currentWindowId];
    return state?.activeTabIdByProject || {};
  });
  const [showHistoryPanel, setShowHistoryPanel] = useState<boolean>(() => {
    const state = restoredConsoleSession?.windowUiStateById?.[currentWindowId];
    return typeof state?.showHistoryPanel === "boolean" ? state.showHistoryPanel : true;
  });
  // 编辑标签名状态
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  useAgentTabTitles(tabsByProject, setTabsByProject, currentWindowId, editingTabId);
  const [renameDraft, setRenameDraft] = useState<string>("");
  const [renameWidth, setRenameWidth] = useState<number | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const tabRenameKeyboardHandledRef = useRef<string | null>(null);
  const tabFocusTimerRef = useRef<number | null>(null);
  const tabFocusNextRef = useRef<{ immediate: boolean; allowDuringRename: boolean; delay?: number }>({ immediate: false, allowDuringRename: false });
  const editingTabIdRef = useRef<string | null>(null);
  // 标签页右键菜单（正式功能始终可见，调试能力按开关附加）
  const [tabCtxMenu, setTabCtxMenu] = useState<{ show: boolean; x: number; y: number; tabId?: string | null }>({ show: false, x: 0, y: 0, tabId: null });
  const closeTabContextMenu = React.useCallback((source: string, targetTabId?: string | null) => {
    const id = targetTabId ?? tabCtxMenu.tabId ?? activeTabId ?? null;
    notifyLog(`ctx.menu.close source=${source} tab=${id || 'none'}`);
    setTabCtxMenu({ show: false, x: 0, y: 0, tabId: null });
  }, [activeTabId, notifyLog, tabCtxMenu.tabId]);
  const openTabContextMenu = React.useCallback((event: React.MouseEvent, tabId: string | null, source: string) => {
    const id = tabId || "none";
    notifyLog(`ctx.menu.request source=${source} tab=${id} enabled=${showNotifDebugMenu ? '1' : '0'}`);
    if (isEditableContextMenuTarget(event.target)) {
      notifyLog(`ctx.menu.editableSkip source=${source} tab=${id}`);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setTabCtxMenu({ show: true, x: event.clientX, y: event.clientY, tabId });
    notifyLog(`ctx.menu.open source=${source} tab=${id} x=${Math.round(event.clientX)} y=${Math.round(event.clientY)}`);
  }, [notifyLog, setTabCtxMenu, showNotifDebugMenu]);
  // Terminal adapters 与 PTY 状态
  const [terminalMode, setTerminalMode] = useState<TerminalMode>('wsl');
  const [terminalFontFamily, setTerminalFontFamily] = useState<string>(DEFAULT_TERMINAL_FONT_FAMILY);
  const [terminalTheme, setTerminalTheme] = useState<TerminalThemeId>(DEFAULT_TERMINAL_THEME_ID);
  const [terminalCapabilities, setTerminalCapabilities] = useState({ normalizeTerm: true, trueColor: false });
  const terminalThemeDef = useMemo(() => getTerminalTheme(terminalTheme), [terminalTheme]);
  const [codexTraceEnabled, setCodexTraceEnabled] = useState(false);
  const initialPtyByTab = useMemo<Record<string, string>>(() => restoredConsoleSession?.ptyByTab || {}, [restoredConsoleSession]);
  const initialPtyAlive = useMemo<Record<string, boolean>>(() => {
    const next: Record<string, boolean> = {};
    for (const tabId of Object.keys(initialPtyByTab)) next[tabId] = true;
    return next;
  }, [initialPtyByTab]);
  const ptyByTabRef = useRef<Record<string, string>>(initialPtyByTab);
  const [ptyByTab, setPtyByTab] = useState<Record<string, string>>(() => initialPtyByTab);
  const ptyAliveRef = useRef<Record<string, boolean>>(initialPtyAlive);
  const [ptyAlive, setPtyAlive] = useState<Record<string, boolean>>(() => initialPtyAlive);
  const tabExecEnvByTabRef = useRef<Record<string, Required<ProviderEnv>>>({});
  useEffect(() => {
    const snapshot = restoredConsoleSession?.tabEnvByTab || {};
    const next: Record<string, Required<ProviderEnv>> = {};
    for (const [tabId, item] of Object.entries(snapshot)) {
      const terminal = normalizeTerminalMode(item?.terminal);
      next[tabId] = {
        terminal,
        distro: String(item?.distro || ""),
      };
    }
    tabExecEnvByTabRef.current = next;
  }, [restoredConsoleSession]);
  const geminiWindowsEditorReadyByTabRef = useRef<Record<string, boolean>>({});
  const geminiWslEditorReadyByTabRef = useRef<Record<string, boolean>>({});
  const geminiExternalEditorShortcutByTabRef = useRef<Record<string, GeminiExternalEditorShortcutSource>>({});
  const terminalManagerRef = useRef<TerminalManager | null>(null);
  if (!terminalManagerRef.current) {
    terminalManagerRef.current = new TerminalManager(
      (tabId: string) => ptyByTabRef.current[tabId],
      undefined,
      { fontFamily: terminalFontFamily, theme: terminalTheme },
      (tabId: string) => resolveTabProviderId(tabId)
    );
  }
  const tm = terminalManagerRef.current;
  const [notificationPrefs, setNotificationPrefs] = useState<CompletionPreferences>(DEFAULT_COMPLETION_PREFS);
  const notificationPrefsRef = useRef<CompletionPreferences>(DEFAULT_COMPLETION_PREFS);
  const [codexErrorHandlingPrefs, setCodexErrorHandlingPrefs] = useState<CodexErrorHandlingPrefs>(DEFAULT_CODEX_ERROR_HANDLING_PREFS);
  const codexErrorHandlingPrefsRef = useRef<CodexErrorHandlingPrefs>(DEFAULT_CODEX_ERROR_HANDLING_PREFS);
  const [pendingCompletions, setPendingCompletions] = useState<Record<string, number>>({});
  const pendingCompletionsRef = useRef<Record<string, number>>({});
  const [agentTurnTimerByTab, setAgentTurnTimerByTab] = useState<Record<string, AgentTurnTimerState>>({});
  const agentTurnTimerByTabRef = useRef<Record<string, AgentTurnTimerState>>({});
  const [agentTurnHistoryByTab, setAgentTurnHistoryByTab] = useState<Record<string, AgentTurnTimerState[]>>({});
  const agentTurnHistoryByTabRef = useRef<Record<string, AgentTurnTimerState[]>>({});
  const agentSessionIdByTabRef = useRef<Record<string, string>>({});
  const historyActiveTurnStartedAtByTabRef = useRef<Record<string, number>>({});
  const openHistoryForTabRef = useRef<((tabId: string) => Promise<void>) | null>(null);
  const prefetchHistoryForTabRef = useRef<((tabId: string, forceRefresh?: boolean) => Promise<HistoryTabMatchCacheEntry | null>) | null>(null);
  const historyMatchByTabRef = useRef<Record<string, HistoryTabMatchCacheEntry>>({});
  const historyPrefetchInFlightRef = useRef<Map<string, Promise<HistoryTabMatchCacheEntry | null>>>(new Map());
  const historyOpenInFlightTabIdsRef = useRef<Set<string>>(new Set());
  const historyFollowTabIdsRef = useRef<Set<string>>(new Set());
  const historyBindingRetryByTabRef = useRef<Map<string, HistoryBindingRetryState>>(new Map());
  const MAX_AGENT_TURN_HISTORY = 200;
  const [agentTurnCtxMenu, setAgentTurnCtxMenu] = useState<{ show: boolean; x: number; y: number; tabId: string | null }>({
    show: false,
    x: 0,
    y: 0,
    tabId: null,
  });
  const agentTurnCtxMenuRef = useRef<HTMLDivElement | null>(null);
  const completionSnapshotRef = useRef<Record<string, CompletionSnapshot>>({});
  const attentionSnapshotRef = useRef<Record<string, { preview: string; ts: number }>>({});
  const codexTurnCompletionProbeByTabRef = useRef<Record<string, { startedAt: number; probe: CodexTurnCompletionProbe }>>({});
  const claudeTurnProbeByTabRef = useRef<Record<string, ClaudeTurnProbe>>({});
  const claudeCompletionCandidateByTabRef = useRef<Record<string, { preview: string; source: CompletionEventSource }>>({});
  const claudeFreshOutputByTabRef = useRef<Record<string, boolean>>({});
  const checkClaudeTurnStateRef = useRef<(() => void) | null>(null);
  const checkCodexTurnCompletionsRef = useRef<(() => void) | null>(null);
  const pendingOscCompletionTimersRef = useRef<Record<string, number>>({});
  const pendingOscCompletionPreviewRef = useRef<Record<string, string>>({});
  const resumeCompletionGuardByTabRef = useRef<Record<string, number>>({});
  const ptyNotificationBuffersRef = useRef<Record<string, string>>({});
  const codexErrorScanByTabRef = useRef<Record<string, CodexErrorScanState>>({});
  const codexHandledErrorKeysByPtyRef = useRef<Record<string, CodexErrorReplayRecord[]>>({});
  const ptyListenersRef = useRef<Record<string, () => void>>({});
  const ptyToTabRef = useRef<Record<string, string>>({});
  const hydratedPtyBindingQueueRef = useRef<Array<{ tabId: string; ptyId: string; windowId: string; source: string }>>([]);
  const hydratedPtyBindingQueuedRef = useRef<Record<string, string>>({});
  const hydratedPtyBindingTimerRef = useRef<number | null>(null);
  const tabProjectRef = useRef<Record<string, string>>({});
  const tabsByProjectRef = useRef<Record<string, ConsoleTab[]>>(tabsByProject);
  const detachedWindowHasOwnedTabsRef = useRef(false);
  const detachedWindowClosingAfterEmptyRef = useRef(false);
  const skipConsoleSessionSaveRef = useRef(false);
  const projectsRef = useRef<Project[]>(projects);
  const audioContextRef = useRef<AudioContext | null>(null);
  const userInputCountByTabIdRef = useRef<Record<string, number>>({});
  const autoCommitQueueByProjectIdRef = useRef<Record<string, Promise<void>>>({});
  const RESUME_COMPLETION_GUARD_MS = 8_000;
  const CODEX_OSC_EXTERNAL_WAIT_MS = 1_500;
  const CODEX_OSC_EXTERNAL_WAIT_NO_DETAIL_MS = 3_000;
  const COMPLETION_DEDUPE_WINDOW_MS = 1_600;
  const COMPLETION_CROSS_SOURCE_WINDOW_MS = 5_000;

  /**
   * 将可信会话 ID 正式绑定到标签并同步内存快照；确认本轮会话后同时结束活动会话发现。
   */
  const bindHistorySessionIdToTab = useCallback((
    tabId: string,
    sessionId: string,
    completeActiveDiscovery: boolean = false,
  ): boolean => {
    const safeTabId = String(tabId || "").trim();
    const safeSessionId = String(sessionId || "").trim();
    if (!safeTabId || !safeSessionId) return false;
    if (completeActiveDiscovery) {
      delete historyActiveTurnStartedAtByTabRef.current[safeTabId];
      delete historyMatchByTabRef.current[safeTabId];
    }
    agentSessionIdByTabRef.current[safeTabId] = safeSessionId;
    const env = tabExecEnvByTabRef.current[safeTabId];
    const result = bindHistorySessionIdToTabs(
      tabsByProjectRef.current,
      safeTabId,
      safeSessionId,
      tabProjectRef.current[safeTabId],
      env?.terminal === "wsl" && env.distro ? env.distro : toShellLabel(env?.terminal ?? "wsl"),
    );
    if (!result.projectId) return false;
    tabProjectRef.current[safeTabId] = result.projectId;
    if (!result.changed) return true;
    tabsByProjectRef.current = result.tabsByProject;
    delete historyMatchByTabRef.current[safeTabId];
    setTabsByProject(result.tabsByProject);
    return true;
  }, []);

  /**
   * 取消指定标签尚未执行的历史绑定重试，并移除等待索引事件的标记。
   */
  const clearHistoryBindingRetry = useCallback((tabId: string): void => {
    const safeTabId = String(tabId || "").trim();
    if (!safeTabId) return;
    const state = historyBindingRetryByTabRef.current.get(safeTabId);
    if (state?.timerId !== null && state?.timerId !== undefined) {
      try { window.clearTimeout(state.timerId); } catch {}
    }
    historyBindingRetryByTabRef.current.delete(safeTabId);
  }, []);

  /**
   * 在完成通知后用有限次数短延迟重查历史；次数耗尽后保留标记，等待索引新增事件恢复。
   */
  const scheduleHistoryBindingRetry = useCallback((tabId: string): void => {
    const safeTabId = String(tabId || "").trim();
    if (!safeTabId) return;
    clearHistoryBindingRetry(safeTabId);
    const state: HistoryBindingRetryState = {
      attemptIndex: 0,
      timerId: null,
      expiresAt: Date.now() + HISTORY_BINDING_WAIT_TTL_MS,
      lastInvalidationRefreshAt: 0,
    };
    historyBindingRetryByTabRef.current.set(safeTabId, state);

    /**
     * 安排下一次查询；成功后停止，全部失败时由历史索引事件继续唤醒。
     */
    const scheduleNextAttempt = (): void => {
      if (historyBindingRetryByTabRef.current.get(safeTabId) !== state) return;
      const delayMs = HISTORY_BINDING_RETRY_DELAYS_MS[state.attemptIndex];
      if (delayMs === undefined) {
        const remainingMs = Math.max(0, state.expiresAt - Date.now());
        if (remainingMs <= 0) {
          clearHistoryBindingRetry(safeTabId);
          return;
        }
        state.timerId = window.setTimeout(() => {
          if (historyBindingRetryByTabRef.current.get(safeTabId) === state)
            clearHistoryBindingRetry(safeTabId);
        }, remainingMs);
        return;
      }
      state.attemptIndex += 1;
      state.timerId = window.setTimeout(() => {
        state.timerId = null;
        if (historyBindingRetryByTabRef.current.get(safeTabId) !== state) return;
        const request = prefetchHistoryForTabRef.current?.(safeTabId, true);
        if (!request) {
          scheduleNextAttempt();
          return;
        }
        void request.then((match) => {
          if (historyBindingRetryByTabRef.current.get(safeTabId) !== state) return;
          if (match && !historyActiveTurnStartedAtByTabRef.current[safeTabId]) clearHistoryBindingRetry(safeTabId);
          else scheduleNextAttempt();
        }).catch(() => {
          if (historyBindingRetryByTabRef.current.get(safeTabId) === state)
            scheduleNextAttempt();
        });
      }, delayMs);
    };

    scheduleNextAttempt();
  }, [clearHistoryBindingRetry]);

  /**
   * 判断待恢复的 tab 是否仍属于指定窗口，避免延迟任务绑定已被移动/关闭的终端。
   */
  function isQueuedTabStillVisible(tabId: string, windowId: string): boolean {
    for (const list of Object.values(tabsByProjectRef.current || {})) {
      for (const tab of list || []) {
        if (tab.id === tabId && isTabOwnedByWindow(tab, windowId))
          return true;
      }
    }
    return false;
  }

  /**
   * 推进 PTY 恢复绑定队列，每次只处理一个 tab，避免 reload 后多个 backlog 同帧写入卡住渲染线程。
   */
  function scheduleHydratedPtyBindingPump(): void {
    if (hydratedPtyBindingTimerRef.current !== null) return;
    hydratedPtyBindingTimerRef.current = window.setTimeout(() => {
      hydratedPtyBindingTimerRef.current = null;
      const next = hydratedPtyBindingQueueRef.current.shift();
      if (!next) return;
      if (hydratedPtyBindingQueuedRef.current[next.tabId] === next.ptyId)
        delete hydratedPtyBindingQueuedRef.current[next.tabId];

      try {
        const currentPtyId = ptyByTabRef.current[next.tabId];
        if (currentPtyId === next.ptyId && isQueuedTabStillVisible(next.tabId, next.windowId)) {
          try { registerPtyForTab(next.tabId, next.ptyId); } catch {}
          try { tm.setPty(next.tabId, next.ptyId); } catch {}
        }
      } catch {}

      if (hydratedPtyBindingQueueRef.current.length > 0)
        scheduleHydratedPtyBindingPump();
    }, 24);
  }

  /**
   * 将 PTY 恢复绑定加入分帧队列，同一 tab+ptyId 的重复请求会合并。
   */
  function scheduleHydratedPtyBindings(entries: Array<{ tabId: string; ptyId: string }>, source: string): void {
    let added = 0;
    for (const entry of entries) {
      const tabId = String(entry?.tabId || "");
      const ptyId = String(entry?.ptyId || "");
      if (!tabId || !ptyId) continue;
      if (hydratedPtyBindingQueuedRef.current[tabId] === ptyId) continue;
      hydratedPtyBindingQueuedRef.current[tabId] = ptyId;
      hydratedPtyBindingQueueRef.current.push({ tabId, ptyId, windowId: currentWindowId, source });
      added += 1;
    }
    if (added > 0) {
      try { uiLog(`ptyBinding.queue source=${source} added=${added} pending=${hydratedPtyBindingQueueRef.current.length}`); } catch {}
      scheduleHydratedPtyBindingPump();
    }
  }

  useEffect(() => { editingTabIdRef.current = editingTabId; }, [editingTabId]);
  useEffect(() => { notificationPrefsRef.current = notificationPrefs; }, [notificationPrefs]);
  useEffect(() => { codexErrorHandlingPrefsRef.current = codexErrorHandlingPrefs; }, [codexErrorHandlingPrefs]);
  useEffect(() => { agentTurnTimerByTabRef.current = agentTurnTimerByTab; }, [agentTurnTimerByTab]);
  useEffect(() => { agentTurnHistoryByTabRef.current = agentTurnHistoryByTab; }, [agentTurnHistoryByTab]);
  useEffect(() => { tabsByProjectRef.current = tabsByProject; }, [tabsByProject]);
  useEffect(() => { projectsRef.current = projects; }, [projects]);
  useEffect(() => { dirTreeStoreRef.current = dirTreeStore; }, [dirTreeStore]);
  useEffect(() => { buildRunCfgByDirKeyRef.current = buildRunCfgByDirKey; }, [buildRunCfgByDirKey]);
  useEffect(() => {
    return () => {
      for (const timerId of Object.values(pendingOscCompletionTimersRef.current)) {
        try { window.clearTimeout(timerId); } catch {}
      }
      pendingOscCompletionTimersRef.current = {};
      pendingOscCompletionPreviewRef.current = {};
      for (const state of Object.values(codexErrorScanByTabRef.current)) {
        if (typeof state?.autoContinueTimerId === "number") {
          try { window.clearTimeout(state.autoContinueTimerId); } catch {}
        }
        if (typeof state?.pendingFinalErrorTimerId === "number") {
          try { window.clearTimeout(state.pendingFinalErrorTimerId); } catch {}
        }
      }
      codexErrorScanByTabRef.current = {};
      codexHandledErrorKeysByPtyRef.current = {};
      for (const state of historyBindingRetryByTabRef.current.values()) {
        if (state.timerId !== null) {
          try { window.clearTimeout(state.timerId); } catch {}
        }
      }
      historyBindingRetryByTabRef.current.clear();
      if (hydratedPtyBindingTimerRef.current !== null) {
        try { window.clearTimeout(hydratedPtyBindingTimerRef.current); } catch {}
        hydratedPtyBindingTimerRef.current = null;
      }
      hydratedPtyBindingQueueRef.current = [];
      hydratedPtyBindingQueuedRef.current = {};
    };
  }, []);

  // 关键修复：渲染进程意外 reload/HMR 后，基于本地快照恢复 tab 与 PTY 绑定，避免“标签页/控制台丢失”。
  const restoredConsoleSessionAppliedRef = useRef(false);
  useEffect(() => {
    if (restoredConsoleSessionAppliedRef.current) return;
    restoredConsoleSessionAppliedRef.current = true;
    const snapshot = restoredConsoleSession;
    if (!snapshot) return;

    // 重建 tabId -> projectId 映射（用于通知聚焦、跨项目定位等）
    try {
      for (const [projectId, list] of Object.entries(snapshot.tabsByProject || {})) {
        for (const tab of list || []) {
          try { registerTabProject(tab.id, projectId); } catch {}
        }
      }
    } catch {}

    // 恢复 PTY 绑定：通知解析监听 + xterm 适配器桥接（含尾部缓冲回放）
    try {
      const knownTabs = new Set<string>();
      for (const list of Object.values(snapshot.tabsByProject || {})) {
        for (const tab of list || []) {
          if (!isTabOwnedByWindow(tab, currentWindowId)) continue;
          knownTabs.add(tab.id);
        }
      }
      const restoreEntries: Array<{ tabId: string; ptyId: string }> = [];
      for (const [tabId, ptyId] of Object.entries(snapshot.ptyByTab || {})) {
        if (!knownTabs.has(tabId)) continue;
        restoreEntries.push({ tabId, ptyId });
      }
      scheduleHydratedPtyBindings(restoreEntries, "snapshot");
    } catch {}
  }, [restoredConsoleSession, tm, currentWindowId]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== CONSOLE_SESSION_STORAGE_KEY || !event.newValue) return;
      try {
        const nextSnapshot = loadConsoleSession({ currentBootId: appBootId });
        if (!nextSnapshot) return;
        skipConsoleSessionSaveRef.current = true;
        const nextTabsByProject: Record<string, ConsoleTab[]> = {};
        for (const [projectId, list] of Object.entries(nextSnapshot.tabsByProject || {})) {
          nextTabsByProject[projectId] = (list || []).map((tab) => ({
            id: tab.id,
            name: tab.name,
            nameSource: tab.nameSource,
            kind: tab.kind === "git" ? "git" : "terminal",
            providerId: tab.providerId,
            windowId: resolveTabWindowId(tab),
            historySessionId: tab.historySessionId,
            createdAt: tab.createdAt,
            logs: [],
          }));
        }
        setTabsByProject(nextTabsByProject);
        setPtyByTab(nextSnapshot.ptyByTab || {});
        ptyByTabRef.current = nextSnapshot.ptyByTab || {};
        const uiState = nextSnapshot.windowUiStateById?.[currentWindowId];
        if (uiState) {
          setActiveTabByProject(uiState.activeTabIdByProject || {});
          setSelectedProjectId(String(uiState.selectedProjectId || "").trim());
          if (typeof uiState.showHistoryPanel === "boolean")
            setShowHistoryPanel(uiState.showHistoryPanel);
        }
        const nextEnvByTab: Record<string, Required<ProviderEnv>> = {};
        for (const [tabId, item] of Object.entries(nextSnapshot.tabEnvByTab || {})) {
          nextEnvByTab[tabId] = {
            terminal: normalizeTerminalMode(item?.terminal),
            distro: String(item?.distro || ""),
          };
        }
        tabExecEnvByTabRef.current = nextEnvByTab;
      } catch {}
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [appBootId, currentWindowId]);

  useEffect(() => {
    const off = window.host.app.onWindowClosed?.((payload) => {
      try {
        const closedWindowId = String(payload?.windowId || "").trim();
        if (!closedWindowId || closedWindowId === MAIN_APP_WINDOW_ID) return;
        if (closedWindowId === currentWindowId && detachedWindowClosingAfterEmptyRef.current) return;
        const latestSnapshot = loadConsoleSession({ currentBootId: appBootId });
        if (latestSnapshot && countWindowOwnedTabs(latestSnapshot.tabsByProject, closedWindowId) <= 0) {
          const nextTabsByProject: Record<string, ConsoleTab[]> = {};
          for (const [projectId, list] of Object.entries(latestSnapshot.tabsByProject || {})) {
            nextTabsByProject[projectId] = (list || []).map((tab) => ({
              id: tab.id,
              name: tab.name,
              nameSource: tab.nameSource,
              kind: tab.kind === "git" ? "git" : "terminal",
              providerId: tab.providerId,
              windowId: resolveTabWindowId(tab),
              historySessionId: tab.historySessionId,
              createdAt: tab.createdAt,
              logs: [],
            }));
          }
          tabsByProjectRef.current = nextTabsByProject;
          setTabsByProject(nextTabsByProject);
          ptyByTabRef.current = latestSnapshot.ptyByTab || {};
          setPtyByTab(latestSnapshot.ptyByTab || {});
          const nextWindowUiStateById = {
            ...(latestSnapshot.windowUiStateById || {}),
          };
          delete nextWindowUiStateById[closedWindowId];
          saveConsoleSession({
            version: 1,
            savedAt: Date.now(),
            bootId: appBootId,
            tabsByProject: latestSnapshot.tabsByProject,
            ptyByTab: latestSnapshot.ptyByTab,
            tabEnvByTab: latestSnapshot.tabEnvByTab,
            windowUiStateById: nextWindowUiStateById,
          });
          return;
        }
        const moved = moveWindowOwnedTabs(tabsByProjectRef.current, closedWindowId, MAIN_APP_WINDOW_ID);
        if (!moved.changed) return;
        setTabsByProject(moved.nextTabsByProject);
        const nextWindowUiStateById = {
          ...(latestSnapshot?.windowUiStateById || {}),
        };
        delete nextWindowUiStateById[closedWindowId];
        saveConsoleSession({
          version: 1,
          savedAt: Date.now(),
          bootId: appBootId,
          tabsByProject: serializeConsoleTabsByProject(moved.nextTabsByProject),
          ptyByTab: ptyByTabRef.current,
          tabEnvByTab: serializeConsoleTabEnvByTab(tabExecEnvByTabRef.current),
          windowUiStateById: nextWindowUiStateById,
        });
      } catch {}
    });
    return () => {
      try { off && off(); } catch {}
    };
  }, [appBootId, currentWindowId]);

  useEffect(() => {
    if (!isDetachedTabWindow) return;
    const ownedCount = countWindowOwnedTabs(tabsByProject, currentWindowId);
    if (ownedCount > 0) {
      detachedWindowHasOwnedTabsRef.current = true;
      return;
    }
    if (!detachedWindowHasOwnedTabsRef.current) return;
    detachedWindowClosingAfterEmptyRef.current = true;
    const timer = window.setTimeout(() => {
      try { window.close(); } catch {}
    }, 0);
    return () => window.clearTimeout(timer);
  }, [currentWindowId, isDetachedTabWindow, tabsByProject]);

  // 将当前控制台会话写入本地，支持 reload/HMR 后恢复
  const consoleSessionSaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (consoleSessionSaveTimerRef.current) {
      window.clearTimeout(consoleSessionSaveTimerRef.current);
      consoleSessionSaveTimerRef.current = null;
    }
    if (skipConsoleSessionSaveRef.current) {
      skipConsoleSessionSaveRef.current = false;
      return;
    }
    consoleSessionSaveTimerRef.current = window.setTimeout(() => {
      try {
        const latestSnapshot = loadConsoleSession({ currentBootId: appBootId });
        const nextWindowUiStateById = {
          ...(latestSnapshot?.windowUiStateById || {}),
          [currentWindowId]: {
            selectedProjectId,
            selectedProjectName: projectsRef.current.find((project) => project.id === selectedProjectId)?.name || "",
            activeTabIdByProject: activeTabByProject,
            showHistoryPanel,
          },
        };
        saveConsoleSession({
          version: 1,
          savedAt: Date.now(),
          bootId: appBootId,
          tabsByProject: serializeConsoleTabsByProject(tabsByProject),
          ptyByTab,
          tabEnvByTab: serializeConsoleTabEnvByTab(tabExecEnvByTabRef.current),
          windowUiStateById: nextWindowUiStateById,
        });
      } catch {}
    }, 250);
    return () => {
      if (consoleSessionSaveTimerRef.current) {
        window.clearTimeout(consoleSessionSaveTimerRef.current);
        consoleSessionSaveTimerRef.current = null;
      }
    };
  }, [selectedProjectId, tabsByProject, activeTabByProject, ptyByTab, appBootId, currentWindowId, showHistoryPanel]);
  useEffect(() => {
    if (!terminalManagerRef.current) return;
    try { terminalManagerRef.current.setAppearance({ fontFamily: terminalFontFamily, theme: terminalTheme }); } catch {}
  }, [terminalFontFamily, terminalTheme]);

  const injectTraceEnv = React.useCallback((cmd: string | null | undefined) => {
    return injectCodexTraceEnv({ cmd, traceEnabled: codexTraceEnabled, terminalMode });
  }, [terminalMode, codexTraceEnabled]);

  // 从统一调试配置读取 Codex TUI trace 开关，并监听热更新
  useEffect(() => {
    let dispose: (() => void) | null = null;
    (async () => {
      try {
        const cfg: any = await (window as any).host?.debug?.get?.();
        if (cfg && cfg.codex) setCodexTraceEnabled(!!cfg.codex.tuiTrace);
      } catch {}
      try {
        dispose = (window as any).host?.debug?.onChanged?.(() => {
          (async () => {
            try {
              const nextCfg: any = await (window as any).host?.debug?.get?.();
              setCodexTraceEnabled(!!(nextCfg && nextCfg.codex && nextCfg.codex.tuiTrace));
            } catch {}
          })();
        });
      } catch {}
    })();
    return () => { try { dispose && dispose(); } catch {} };
  }, []);

  const scheduleFocusForTab = React.useCallback((tabId: string | null | undefined, opts?: { immediate?: boolean; allowDuringRename?: boolean; delay?: number }) => {
    if (!tabId) return;
    if (tabFocusTimerRef.current) {
      window.clearTimeout(tabFocusTimerRef.current);
      tabFocusTimerRef.current = null;
    }
    const allowDuringRename = opts?.allowDuringRename ?? false;
    const delay = typeof opts?.delay === 'number' ? Math.max(0, opts.delay) : (opts?.immediate ? 0 : TAB_FOCUS_DELAY);
    const run = () => {
      if (!allowDuringRename && editingTabIdRef.current === tabId) {
        notifyLog(`tabFocus.skip tab=${tabId} reason=editing`);
        return;
      }
      try {
        notifyLog(`tabFocus.run tab=${tabId} delay=${delay}`);
        terminalManagerRef.current?.onTabActivated(tabId);
      } catch {}
    };
    if (delay === 0) run();
    else tabFocusTimerRef.current = window.setTimeout(run, delay);
  }, [terminalManagerRef, notifyLog]);

  type TabFocusOptions = { focusMode?: 'immediate' | 'defer'; allowDuringRename?: boolean; delay?: number; projectId?: string };

  function startEditTab(id: string, name: string) {
    // 固定为当前标签名宽度，避免输入框出现时布局跳动。
    try {
      const el = document.getElementById(`tab-label-${id}`);
      const w = el ? Math.ceil((el.getBoundingClientRect().width || 80)) : 80;
      setRenameWidth(Math.max(60, w));
    } catch { setRenameWidth(null); }
    tabRenameKeyboardHandledRef.current = null;
    setEditingTabId(id);
    setRenameDraft(name);
  }

  /**
   * 提交标签页名称编辑，并在必要时恢复当前标签页的终端焦点。
   */
  function commitTabRename(tabId: string, fallbackName: string) {
    const projKey = selectedProjectId;
    const newName = String(renameDraft || fallbackName).trim();
    setTabsByProject((m) => {
      const list = (m[projKey] || []).map((x) => x.id === tabId ? { ...x, name: newName, nameSource: "manual" as const } : x);
      return { ...m, [projKey]: list };
    });
    setEditingTabId(null);
    setRenameWidth(null);
    if (activeTabId === tabId) scheduleFocusForTab(tabId, { immediate: true, allowDuringRename: true });
  }

  /**
   * 取消标签页名称编辑，并在必要时恢复当前标签页的终端焦点。
   */
  function cancelTabRename(tabId: string) {
    setEditingTabId(null);
    setRenameWidth(null);
    if (activeTabId === tabId) scheduleFocusForTab(tabId, { immediate: true, allowDuringRename: true });
  }

  // 当开始编辑某个 tab 时，选中文本（只执行一次）
  useEffect(() => {
    if (!editingTabId) return;
    try {
      const el = editInputRef.current;
      if (el) {
        el.focus();
        // defer selection to onFocus handler to ensure it happens only once
      }
    } catch {}
  }, [editingTabId]);

  // 设置活跃 tab 的封装：同时记录到 per-project map，供切换时恢复
  function setActiveTab(id: string | null, options?: TabFocusOptions) {
    const prevId = activeTabIdRef.current;
    if (prevId && prevId !== id) {
      try {
        terminalManagerRef.current?.onTabDeactivated(prevId);
        notifyLog(`tabFocus.deactivate tab=${prevId} next=${id || 'none'}`);
      } catch {}
    }
    activeTabIdRef.current = id ?? null;
    if (id && prevId !== id) {
      try { notifyLog(`tabFocus.activate tab=${id} prev=${prevId || 'none'}`); } catch {}
    } else if (!id && prevId) {
      try { notifyLog(`tabFocus.clear prev=${prevId}`); } catch {}
    }
    setActiveTabId((prev) => (prev === id ? prev : id));
    try {
      const targetProjectId = options?.projectId || selectedProject?.id;
      if (targetProjectId) {
        setActiveTabByProject((m) => {
          const current = m[targetProjectId];
          if (current === id) return m;
          return { ...m, [targetProjectId]: id };
        });
      }
    } catch {}
    tabFocusNextRef.current = {
      immediate: options?.focusMode === 'immediate',
      allowDuringRename: options?.allowDuringRename ?? false,
      delay: options?.delay,
    };
  }
  const tabsListRef = useRef<HTMLDivElement | null>(null);
  const [projectCenterViewStateById, setProjectCenterViewStateById] = useState<ProjectCenterViewStateMap>(() => {
    try { return parseProjectCenterViewStateMap(localStorage.getItem(PROJECT_CENTER_VIEW_STATE_STORAGE_KEY)); }
    catch { return {}; }
  });
  const projectCenterViewStateByIdRef = useRef<ProjectCenterViewStateMap>(projectCenterViewStateById);
  projectCenterViewStateByIdRef.current = projectCenterViewStateById;
  const selectedProjectCenterViewState = getProjectCenterViewState(projectCenterViewStateById, selectedProjectId);
  const centerMode = selectedProjectCenterViewState.mode;

  /**
   * 设置指定项目的中心视图，并持久化到项目独立状态中。
   */
  const setCenterMode = useCallback((mode: ProjectCenterMode, projectId: string = selectedProjectId): void => {
    setProjectCenterViewStateById((current) => updateProjectCenterViewState(current, projectId, { mode }));
  }, [selectedProjectId]);

  useEffect(() => {
    try { localStorage.setItem(PROJECT_CENTER_VIEW_STATE_STORAGE_KEY, JSON.stringify(projectCenterViewStateById)); } catch {}
  }, [projectCenterViewStateById]);
  // 记住用户选择的历史详情布局，方便在分栏与全屏之间快速往返。
  const [historyDetailLayoutMode, setHistoryDetailLayoutMode] = useState<HistoryDetailLayoutMode>(() => {
    try { return localStorage.getItem(HISTORY_DETAIL_LAYOUT_STORAGE_KEY) === "split" ? "split" : "full"; }
    catch { return "full"; }
  });

  useEffect(() => {
    try { localStorage.setItem(HISTORY_DETAIL_LAYOUT_STORAGE_KEY, historyDetailLayoutMode); } catch {}
  }, [historyDetailLayoutMode]);
  const resolvedHistoryDetailLayout = resolveHistoryDetailLayout(historyDetailLayoutMode, tabs);
  const tabPointerDragStateRef = useRef<TabPointerDragState | null>(null);
  const tabDragPreviewRef = useRef<HTMLDivElement | null>(null);
  const tabDragPreviewFrameRef = useRef<number | null>(null);
  const tabDragPreviewWindowIdRef = useRef<string | null>(null);
  const tabDragPreviewSessionRef = useRef(0);
  const tabDragPreviewDetachCandidateRef = useRef<boolean | null>(null);
  const tabPointerClickSuppressUntilRef = useRef(0);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const [tabDragPreview, setTabDragPreview] = useState<{
    tabId: string;
    tabName: string;
    providerIconSrc: string;
    isGitTab: boolean;
  } | null>(null);

  /**
   * 构造单个窗口的轻量 UI 状态快照，供会话持久化与跨窗口同步复用。
   */
  const buildWindowUiStateSnapshot = useCallback((
    selectedProjectIdValue: string,
    activeTabByProjectValue: Record<string, string | null>,
    showHistoryPanelValue: boolean,
    selectedProjectNameValue?: string,
  ): PersistedWindowUiState => ({
    selectedProjectId: String(selectedProjectIdValue || "").trim(),
    selectedProjectName: String(selectedProjectNameValue || "").trim(),
    activeTabIdByProject: { ...(activeTabByProjectValue || {}) },
    showHistoryPanel: !!showHistoryPanelValue,
  }), []);

  /**
   * 立即写入控制台会话快照，确保独立窗口首次加载时就能读到最新标签与窗口状态。
   */
  const persistConsoleSessionSnapshot = useCallback((
    nextTabsByProject: Record<string, ConsoleTab[]>,
    options?: {
      windowUiStateById?: Record<string, PersistedWindowUiState>;
    },
  ) => {
    try {
      const latestSnapshot = loadConsoleSession({ currentBootId: appBootId });
      const currentProjectName = projectsRef.current.find((project) => project.id === selectedProjectId)?.name || "";
      const nextWindowUiStateById = options?.windowUiStateById
        ? { ...options.windowUiStateById }
        : {
            ...(latestSnapshot?.windowUiStateById || {}),
            [currentWindowId]: buildWindowUiStateSnapshot(selectedProjectId, activeTabByProject, showHistoryPanel, currentProjectName),
          };
      saveConsoleSession({
        version: 1,
        savedAt: Date.now(),
        bootId: appBootId,
        tabsByProject: serializeConsoleTabsByProject(nextTabsByProject),
        ptyByTab: ptyByTabRef.current,
        tabEnvByTab: serializeConsoleTabEnvByTab(tabExecEnvByTabRef.current),
        windowUiStateById: nextWindowUiStateById,
      });
    } catch {}
  }, [activeTabByProject, appBootId, buildWindowUiStateSnapshot, currentWindowId, selectedProjectId, showHistoryPanel]);

  /**
   * 把指定标签页迁移到目标窗口宿主，并同步更新当前窗口的激活标签。
   */
  const moveTabToWindow = useCallback((tabId: string, targetWindowId: string) => {
    const safeTabId = String(tabId || "").trim();
    const safeWindowId = String(targetWindowId || "").trim() || MAIN_APP_WINDOW_ID;
    if (!safeTabId) return;
    const previousTabsByProject = tabsByProjectRef.current;
    const moved = moveTabBetweenWindows(previousTabsByProject, safeTabId, safeWindowId);
    if (!moved.changed || !moved.movedProjectId) return;

    const previousActiveTabId = activeTabIdRef.current;
    const nextActiveTabByProject = { ...activeTabByProject };
    if (previousActiveTabId === safeTabId && safeWindowId !== currentWindowId) {
      const remainingTabs = (moved.nextTabsByProject[moved.movedProjectId] || []).filter(
        (tab) => tab.id !== safeTabId && isTabOwnedByWindow(tab, currentWindowId),
      );
      nextActiveTabByProject[moved.movedProjectId] = remainingTabs[0]?.id || null;
    }

    tabsByProjectRef.current = moved.nextTabsByProject;
    setTabsByProject(moved.nextTabsByProject);

    if (safeWindowId === currentWindowId) {
      const nextSelectedProjectId = selectedProjectId || moved.movedProjectId;
      const targetProjectName = projectsRef.current.find((project) => project.id === nextSelectedProjectId)?.name || "";
      setSelectedProjectId((prev) => prev || moved.movedProjectId);
      setActiveTab(safeTabId, { projectId: moved.movedProjectId, focusMode: "immediate", allowDuringRename: true, delay: 0 });
      const latestSnapshot = loadConsoleSession({ currentBootId: appBootId });
      persistConsoleSessionSnapshot(moved.nextTabsByProject, {
        windowUiStateById: {
          ...(latestSnapshot?.windowUiStateById || {}),
          [currentWindowId]: buildWindowUiStateSnapshot(
            nextSelectedProjectId,
            { ...activeTabByProject, [moved.movedProjectId]: safeTabId },
            showHistoryPanel,
            targetProjectName,
          ),
        },
      });
      return;
    }

    if (previousActiveTabId === safeTabId)
      setActiveTab(nextActiveTabByProject[moved.movedProjectId] || null, { projectId: moved.movedProjectId, focusMode: "immediate", allowDuringRename: true, delay: 0 });
    const latestSnapshot = loadConsoleSession({ currentBootId: appBootId });
    const currentProjectName = projectsRef.current.find((project) => project.id === selectedProjectId)?.name || "";
    const targetWindowUiState = latestSnapshot?.windowUiStateById?.[safeWindowId];
    const targetProjectName = projectsRef.current.find((project) => project.id === moved.movedProjectId)?.name || "";
    persistConsoleSessionSnapshot(moved.nextTabsByProject, {
      windowUiStateById: {
        ...(latestSnapshot?.windowUiStateById || {}),
        [currentWindowId]: buildWindowUiStateSnapshot(
          selectedProjectId,
          nextActiveTabByProject,
          showHistoryPanel,
          currentProjectName,
        ),
        [safeWindowId]: buildWindowUiStateSnapshot(
          moved.movedProjectId,
          {
            ...(targetWindowUiState?.activeTabIdByProject || {}),
            [moved.movedProjectId]: safeTabId,
          },
          targetWindowUiState?.showHistoryPanel ?? showHistoryPanel,
          targetProjectName,
        ),
      },
    });
  }, [
    activeTabByProject,
    appBootId,
    buildWindowUiStateSnapshot,
    currentWindowId,
    persistConsoleSessionSnapshot,
    selectedProjectId,
    showHistoryPanel,
  ]);

  /**
   * 计算拖拽分离窗口的建议屏幕坐标，使新窗口尽量出现在鼠标释放点附近。
   */
  const resolveDetachedWindowPlacementFromPoint = useCallback((clientX: number, clientY: number): { x: number; y: number } | null => {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    if (clientX <= 0 && clientY <= 0) return null;
    const screenX = Number(window.screenX ?? (window as any).screenLeft ?? 0);
    const screenY = Number(window.screenY ?? (window as any).screenTop ?? 0);
    return {
      x: Math.round(screenX + clientX - 180),
      y: Math.round(screenY + Math.max(0, clientY - 18)),
    };
  }, []);

  /**
   * 判断当前拖拽指针是否已离开标签条，离开后释放即可按浏览器常见行为分离为新窗口。
   */
  const shouldDetachDraggedTabFromPoint = useCallback((clientX: number, clientY: number): boolean => {
    if (isDetachedTabWindow) return false;
    const listEl = tabsListRef.current;
    if (!listEl) return false;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return false;
    const rect = listEl.getBoundingClientRect();
    const horizontalPadding = 36;
    const verticalPadding = 20;
    const insideHorizontal = clientX >= rect.left - horizontalPadding && clientX <= rect.right + horizontalPadding;
    const insideVertical = clientY >= rect.top - verticalPadding && clientY <= rect.bottom + verticalPadding;
    return !(insideHorizontal && insideVertical);
  }, [isDetachedTabWindow]);

  /**
   * 根据当前拖拽状态构造桌面级预览浮层状态；窗口位置由主进程按系统光标轮询。
   */
  const buildTabDragPreviewWindowState = useCallback((state: TabPointerDragState): TabDragPreviewWindowState => ({
    tabId: state.tabId,
    tabName: state.tabName,
    providerIconSrc: state.providerIconSrc,
    isGitTab: state.isGitTab,
    detachCandidate: shouldDetachDraggedTabFromPoint(state.lastClientX, state.lastClientY),
  }), [shouldDetachDraggedTabFromPoint]);

  /**
   * 将分离候选状态同步给主进程预览浮层；内容不随 pointermove 重复传输。
   */
  const updateTabDragPreviewWindowForState = useCallback((state: TabPointerDragState, options?: { force?: boolean }) => {
    const previewWindowId = tabDragPreviewWindowIdRef.current;
    const updatePreviewWindow = window.host.app.updateTabDragPreviewWindow;
    if (!previewWindowId || !updatePreviewWindow)
      return;
    const payload = buildTabDragPreviewWindowState(state);
    const detachCandidate = payload.detachCandidate === true;
    if (options?.force !== true && tabDragPreviewDetachCandidateRef.current === detachCandidate)
      return;
    tabDragPreviewDetachCandidateRef.current = detachCandidate;
    void updatePreviewWindow({
      windowId: previewWindowId,
      detachCandidate,
    });
  }, [buildTabDragPreviewWindowState]);

  /**
   * 打开跨窗口标签拖拽预览浮层；若拖拽已结束，异步创建完成后立即关闭。
   */
  const openTabDragPreviewWindowForState = useCallback((state: TabPointerDragState) => {
    const createPreviewWindow = window.host.app.createTabDragPreviewWindow;
    if (!createPreviewWindow)
      return;
    const sessionId = ++tabDragPreviewSessionRef.current;
    const initialPayload = buildTabDragPreviewWindowState(state);
    tabDragPreviewWindowIdRef.current = null;
    tabDragPreviewDetachCandidateRef.current = initialPayload.detachCandidate === true;
    void (async () => {
      try {
        const res = await createPreviewWindow(initialPayload);
        const previewWindowId = String(res?.windowId || "").trim();
        if (!res?.ok || !previewWindowId)
          return;
        const currentState = tabPointerDragStateRef.current;
        if (sessionId !== tabDragPreviewSessionRef.current || !currentState?.started || currentState.tabId !== initialPayload.tabId) {
          void window.host.app.closeTabDragPreviewWindow?.({ windowId: previewWindowId });
          return;
        }
        tabDragPreviewWindowIdRef.current = previewWindowId;
        tabDragPreviewDetachCandidateRef.current = null;
        updateTabDragPreviewWindowForState(currentState, { force: true });
      } catch {}
    })();
  }, [buildTabDragPreviewWindowState, updateTabDragPreviewWindowForState]);

  /**
   * 关闭跨窗口标签拖拽预览浮层，并清理本地预览状态缓存。
   */
  const closeTabDragPreviewWindow = useCallback(() => {
    const previewWindowId = tabDragPreviewWindowIdRef.current;
    tabDragPreviewWindowIdRef.current = null;
    tabDragPreviewDetachCandidateRef.current = null;
    const closePreviewWindow = window.host.app.closeTabDragPreviewWindow;
    if (!closePreviewWindow)
      return;
    void closePreviewWindow(previewWindowId ? { windowId: previewWindowId } : undefined);
  }, []);

  /**
   * 依据指针横坐标计算当前窗口标签的目标插入索引，支持拖到末尾时稳定落位。
   */
  const resolveTabInsertIndexFromPoint = useCallback((clientX: number, draggedTabId: string): number | null => {
    const listEl = tabsListRef.current;
    const safeTabId = String(draggedTabId || "").trim();
    if (!listEl || !safeTabId || !Number.isFinite(clientX))
      return null;
    const tabElements = Array.from(listEl.querySelectorAll<HTMLElement>("[data-cf-tab-id]"))
      .filter((element) => String(element.dataset.cfTabId || "").trim().length > 0);
    if (tabElements.length <= 1)
      return 0;
    const otherTabElements = tabElements.filter((element) => String(element.dataset.cfTabId || "").trim() !== safeTabId);
    if (otherTabElements.length <= 0)
      return 0;
    for (let index = 0; index < otherTabElements.length; index += 1) {
      const rect = otherTabElements[index].getBoundingClientRect();
      const centerX = rect.left + (rect.width / 2);
      if (clientX < centerX)
        return index;
    }
    return otherTabElements.length;
  }, []);

  /**
   * 按插入索引重排当前项目里属于当前窗口的标签顺序，仅在索引变化时触发更新。
   */
  const reorderDraggedTabWithinCurrentWindow = useCallback((draggedTabId: string, insertIndex: number) => {
    if (!selectedProjectId)
      return;
    setTabsByProject((prev) => {
      const projectTabs = prev[selectedProjectId] || [];
      const reordered = reorderTabsWithinWindowByInsertIndex(projectTabs, currentWindowId, draggedTabId, insertIndex);
      if (reordered === projectTabs)
        return prev;
      return { ...prev, [selectedProjectId]: reordered };
    });
  }, [currentWindowId, selectedProjectId]);

  /**
   * 同步浮动拖拽预览的位置，避免高频 pointermove 触发整棵 React 树重渲染。
   */
  const syncTabDragPreviewPosition = useCallback(() => {
    if (tabDragPreviewFrameRef.current != null)
      return;
    tabDragPreviewFrameRef.current = window.requestAnimationFrame(() => {
      tabDragPreviewFrameRef.current = null;
      const state = tabPointerDragStateRef.current;
      const previewEl = tabDragPreviewRef.current;
      if (!state || !state.started)
        return;
      const isDetachCandidate = shouldDetachDraggedTabFromPoint(state.lastClientX, state.lastClientY);
      if (previewEl) {
        previewEl.style.transform = `translate3d(${Math.round(state.lastClientX + 14)}px, ${Math.round(state.lastClientY + 12)}px, 0) scale(${isDetachCandidate ? 1.04 : 1})`;
        previewEl.style.opacity = isDetachCandidate ? "0.92" : "1";
      }
      updateTabDragPreviewWindowForState(state);
    });
  }, [shouldDetachDraggedTabFromPoint, updateTabDragPreviewWindowForState]);

  /**
   * 初始化一次标签指针拖拽候选，仅记录起点信息；返回 true 表示本次按下是有效标签交互。
   */
  const beginTabPointerDrag = useCallback((
    event: React.PointerEvent,
    payload: {
      tabId: string;
      tabName: string;
      providerIconSrc: string;
      isGitTab: boolean;
    },
  ) => {
    if (event.button !== 0) return false;
    if (editingTabId === payload.tabId) return false;
    if (shouldIgnoreTabPointerDragStart(event.target)) return false;
    try {
      (event.currentTarget as HTMLElement | null)?.setPointerCapture?.(event.pointerId);
    } catch {}
    tabPointerDragStateRef.current = {
      pointerId: event.pointerId,
      tabId: payload.tabId,
      tabName: payload.tabName,
      providerIconSrc: payload.providerIconSrc,
      isGitTab: payload.isGitTab,
      started: false,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      lastInsertIndex: null,
    };
    return true;
  }, [editingTabId]);

  /**
   * 清理一次标签拖拽过程中的临时状态，避免后续拖拽继承上一次的结果。
   */
  const resetTabDragState = useCallback(() => {
    tabDragPreviewSessionRef.current += 1;
    closeTabDragPreviewWindow();
    tabPointerDragStateRef.current = null;
    if (tabDragPreviewFrameRef.current != null) {
      window.cancelAnimationFrame(tabDragPreviewFrameRef.current);
      tabDragPreviewFrameRef.current = null;
    }
    setDraggingTabId(null);
    setTabDragPreview(null);
  }, [closeTabDragPreviewWindow]);

  /**
   * 请求当前渲染进程里的 Git 工作台立即发布快照，供拖出窗口首帧恢复。
   */
  const requestGitWorkbenchSnapshotPublishAsync = useCallback(async (tabId: string): Promise<void> => {
    const safeTabId = String(tabId || "").trim();
    if (!safeTabId || typeof window === "undefined") return;
    const tab = Object.values(tabsByProjectRef.current || {}).flat().find((item) => item.id === safeTabId) || null;
    if (tab?.kind !== "git") return;
    preloadGitWorkbenchModule();
    const requestId = `git-snapshot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timerId);
        window.removeEventListener(GIT_WORKBENCH_PUBLISH_SNAPSHOT_DONE_EVENT, handleDone);
        resolve();
      };
      const handleDone = (event: Event) => {
        const detail = (event as CustomEvent<GitWorkbenchPublishSnapshotDoneDetail>).detail || {};
        if (String(detail.tabId || "").trim() !== safeTabId) return;
        if (String(detail.requestId || "").trim() !== requestId) return;
        finish();
      };
      const timerId = window.setTimeout(finish, GIT_WORKBENCH_PUBLISH_SNAPSHOT_TIMEOUT_MS);
      window.addEventListener(GIT_WORKBENCH_PUBLISH_SNAPSHOT_DONE_EVENT, handleDone);
      window.dispatchEvent(new CustomEvent(GIT_WORKBENCH_PUBLISH_SNAPSHOT_EVENT, {
        detail: {
          tabId: safeTabId,
          requestId,
        },
      }));
    });
  }, []);

  /**
   * 将标签页分离到新窗口中；先写入快照再开窗，避免新窗口首帧读到“空标签”状态。
   */
  const detachTabToNewWindow = useCallback(async (
    tabId: string,
    placement?: { x?: number; y?: number } | null,
  ) => {
    const safeTabId = String(tabId || "").trim();
    if (!safeTabId || isDetachedTabWindow) return;
    await requestGitWorkbenchSnapshotPublishAsync(safeTabId);
    const nextWindowId = `detached-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const previousTabsByProject = tabsByProjectRef.current;
    const previousSelectedProjectId = selectedProjectId;
    const previousActiveTabByProject = activeTabByProject;
    const previousShowHistoryPanel = showHistoryPanel;
    const previousActiveTabId = activeTabIdRef.current;
    const moved = moveTabBetweenWindows(previousTabsByProject, safeTabId, nextWindowId);
    if (!moved.changed || !moved.movedProjectId) return;

    const remainingTabs = (moved.nextTabsByProject[moved.movedProjectId] || []).filter((tab) => isTabOwnedByWindow(tab, currentWindowId));
    const nextCurrentActiveTabId = previousActiveTabId === safeTabId ? (remainingTabs[0]?.id || null) : previousActiveTabId;
    const nextCurrentActiveTabByProject = previousActiveTabId === safeTabId
      ? { ...previousActiveTabByProject, [moved.movedProjectId]: nextCurrentActiveTabId }
      : { ...previousActiveTabByProject };
    const latestSnapshot = loadConsoleSession({ currentBootId: appBootId });
    const movedProjectName = projectsRef.current.find((project) => project.id === moved.movedProjectId)?.name || "";
    const previousProjectName = projectsRef.current.find((project) => project.id === previousSelectedProjectId)?.name || "";
    const nextWindowUiStateById = {
      ...(latestSnapshot?.windowUiStateById || {}),
      [currentWindowId]: buildWindowUiStateSnapshot(previousSelectedProjectId, nextCurrentActiveTabByProject, previousShowHistoryPanel, previousProjectName),
      [nextWindowId]: buildWindowUiStateSnapshot(moved.movedProjectId, { [moved.movedProjectId]: safeTabId }, previousShowHistoryPanel, movedProjectName),
    };

    persistConsoleSessionSnapshot(moved.nextTabsByProject, { windowUiStateById: nextWindowUiStateById });
    setTabsByProject(moved.nextTabsByProject);
    if (previousActiveTabId === safeTabId) {
      setActiveTab(nextCurrentActiveTabId, {
        projectId: moved.movedProjectId,
        focusMode: "immediate",
        allowDuringRename: true,
        delay: 0,
      });
    }

    const res = await window.host.app.createDetachedTabWindow?.({
      windowId: nextWindowId,
      ...(placement || {}),
    });
    const createdWindowId = String(res?.windowId || "").trim();
    if (res && res.ok && createdWindowId === nextWindowId) return;

    const rollbackWindowUiStateById = {
      ...(latestSnapshot?.windowUiStateById || {}),
      [currentWindowId]: buildWindowUiStateSnapshot(previousSelectedProjectId, previousActiveTabByProject, previousShowHistoryPanel, previousProjectName),
    };
    delete rollbackWindowUiStateById[nextWindowId];
    persistConsoleSessionSnapshot(previousTabsByProject, { windowUiStateById: rollbackWindowUiStateById });
    setTabsByProject(previousTabsByProject);
    setActiveTabByProject(previousActiveTabByProject);
    setSelectedProjectId(previousSelectedProjectId);
    if (previousActiveTabId === safeTabId) {
      setActiveTab(safeTabId, {
        projectId: moved.movedProjectId,
        focusMode: "immediate",
        allowDuringRename: true,
        delay: 0,
      });
    }
  }, [
    activeTabByProject,
    appBootId,
    buildWindowUiStateSnapshot,
    currentWindowId,
    isDetachedTabWindow,
    persistConsoleSessionSnapshot,
    requestGitWorkbenchSnapshotPublishAsync,
    selectedProjectId,
    showHistoryPanel,
  ]);

  /**
   * 将标签页移回主窗口承载。
   */
  const attachTabBackToMainWindow = useCallback((tabId: string) => {
    moveTabToWindow(tabId, MAIN_APP_WINDOW_ID);
  }, [moveTabToWindow]);

  /**
   * 按标签页 id 反查当前 providerId（用于判断是否允许启用计时功能）。
   */
  const resolveTabProviderId = useCallback((tabId: string): string => {
    const id = String(tabId || "").trim();
    if (!id) return "";
    for (const list of Object.values(tabsByProjectRef.current || {})) {
      for (const tab of list || []) {
        if (tab?.id === id) return String(tab.providerId || "").trim();
      }
    }
    return "";
  }, []);
  /**
   * 设置某个项目“创建 Git 仓库”进行中标记（用于按钮禁用与进度面板重入）。
   */
  const setGitRepoInitInFlight = useCallback((projectId: string, inFlight: boolean) => {
    const pid = String(projectId || "").trim();
    if (!pid) return;
    gitRepoInitRunningByProjectIdRef.current[pid] = inFlight;
    setGitRepoInitRunningByProjectId((prev) => {
      const next = { ...(prev || {}) } as Record<string, boolean>;
      if (inFlight) next[pid] = true;
      else delete next[pid];
      return next;
    });
  }, []);

  /**
   * 读取某项目的 Git 初始化进度快照（用于并发任务时恢复对应日志与状态）。
   */
  const getGitRepoInitProgressSnapshot = useCallback((projectId: string): GitRepoInitProgressSnapshot | null => {
    const pid = String(projectId || "").trim();
    if (!pid) return null;
    const snapshot = gitRepoInitProgressByProjectIdRef.current[pid];
    return snapshot ? { ...snapshot } : null;
  }, []);

  /**
   * 写入某项目的 Git 初始化进度快照（覆盖写，用于状态收敛）。
   */
  const setGitRepoInitProgressSnapshot = useCallback((projectId: string, snapshot: GitRepoInitProgressSnapshot): void => {
    const pid = String(projectId || "").trim();
    if (!pid) return;
    gitRepoInitProgressByProjectIdRef.current[pid] = {
      status: snapshot.status,
      log: String(snapshot.log || ""),
      updatedAt: Number(snapshot.updatedAt || Date.now()),
      error: snapshot.error ? String(snapshot.error) : undefined,
    };
  }, []);

  /**
   * 判断某个 provider 是否允许触发“Working/完成计时”功能（仅会话型内置引擎）。
   */
  const shouldEnableAgentTimerForProvider = useCallback((providerId: string): boolean => {
    const pid = String(providerId || "").trim();
    if (!pid) return false;
    return isBuiltInSessionProviderId(pid);
  }, []);

  /**
   * 清理指定标签页待执行的 Codex 自动 continue 定时器。
   */
  const clearCodexErrorAutoContinueTimer = useCallback((tabId: string, source: string): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const state = codexErrorScanByTabRef.current[id];
    if (!state) return;
    if (typeof state.autoContinueTimerId === "number") {
      try { window.clearTimeout(state.autoContinueTimerId); } catch {}
      notifyLog(`codexError.autoContinue.clear tab=${id} source=${source}`);
    }
    codexErrorScanByTabRef.current[id] = {
      ...state,
      autoContinueTimerId: undefined,
      pendingErrorKey: undefined,
      pendingErrorKind: undefined,
    };
  }, [notifyLog]);

  /**
   * 重置指定标签页的 Codex 错误扫描状态；只在明确开始新轮次时递增轮次。
   */
  const resetCodexErrorScanForTab = useCallback((tabId: string, source: string, options?: {
    keepAttempts?: boolean;
    advanceTurn?: boolean;
    prompt?: string;
    clearFrameState?: boolean;
  }): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const state = codexErrorScanByTabRef.current[id] || createCodexErrorScanState();
    if (state && typeof state.autoContinueTimerId === "number") {
      try { window.clearTimeout(state.autoContinueTimerId); } catch {}
      notifyLog(`codexError.scan.resetTimer tab=${id} source=${source}`);
    }
    if (state && typeof state.pendingFinalErrorTimerId === "number") {
      try { window.clearTimeout(state.pendingFinalErrorTimerId); } catch {}
      notifyLog(`codexError.scan.resetPendingFinalTimer tab=${id} source=${source}`);
    }
    const advanceTurn = !!options?.advanceTurn;
    const nextTurn = advanceTurn ? state.turn + 1 : state.turn;
    const nextPrompt = advanceTurn
      ? String(options?.prompt || "").trim().slice(0, 4_096)
      : state.currentPrompt;
    const clearFrameState = !!options?.clearFrameState;
    if (advanceTurn && resolveTabProviderId(id).toLowerCase() === "codex") {
      const snapshot = tm.readTerminalCursorTextSnapshot(id, { linesBefore: 256, linesAfter: 8, maxChars: CODEX_TURN_OUTPUT_MAX_LENGTH });
      codexTurnCompletionProbeByTabRef.current[id] = {
        startedAt: agentTurnTimerByTabRef.current[id]?.startedAt || Date.now(),
        probe: createCodexTurnCompletionProbe(snapshot?.text || ""),
      };
    }
    codexErrorScanByTabRef.current[id] = {
      ...createCodexErrorScanState({
        outputFrameState: clearFrameState ? undefined : state.outputFrameState,
        turn: nextTurn,
        currentPrompt: nextPrompt,
        turnOutputText: advanceTurn ? "" : state.turnOutputText,
        autoContinueAttempts: options?.keepAttempts ? state.autoContinueAttempts : 0,
      }),
      ...(clearFrameState ? {} : {
        outputFrameState: state.outputFrameState || createCodexPtyOutputFrameState(),
      }),
    };
  }, [notifyLog, resolveTabProviderId, tm]);

  /**
   * 静默预取指定标签的历史绑定；预取失败留给用户主动打开时再显示错误。
   */
  const prefetchHistoryForTabSilently = useCallback((tabId: string, forceRefresh: boolean = false): void => {
    const request = prefetchHistoryForTabRef.current?.(String(tabId || "").trim(), forceRefresh);
    if (request) void request.catch(() => {});
  }, []);

  /**
   * 在用户发送消息或手动继续计时时启动计时；若当前标签页已在计时中则保持不变，避免重复启动。
   */
  const startAgentTurnTimer = useCallback((tabId: string) => {
    const id = String(tabId || "").trim();
    if (!id) return;
    if (agentTurnTimerByTabRef.current[id]?.status === "working") {
      prefetchHistoryForTabSilently(id, true);
      return;
    }
    resetCodexErrorScanForTab(id, "timer-start", { keepAttempts: true });
    delete claudeCompletionCandidateByTabRef.current[id];
    delete claudeTurnProbeByTabRef.current[id];
    const now = Date.now();
    const nextState: AgentTurnTimerState = {
      status: "working",
      startedAt: now,
      elapsedMs: 0,
    };
    if (resolveTabProviderId(id).toLowerCase() === "codex") {
      const snapshot = tm.readTerminalCursorTextSnapshot(id, { linesBefore: 256, linesAfter: 8, maxChars: CODEX_TURN_OUTPUT_MAX_LENGTH });
      codexTurnCompletionProbeByTabRef.current[id] = { startedAt: now, probe: createCodexTurnCompletionProbe(snapshot?.text || "") };
    }
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: nextState,
    };
    historyActiveTurnStartedAtByTabRef.current[id] = now;
    delete historyMatchByTabRef.current[id];
    setAgentTurnTimerByTab((prev) => {
      const current = prev[id];
      if (current?.status === "working") return prev;
      return {
        ...prev,
        [id]: nextState,
      };
    });
    scheduleHistoryBindingRetry(id);
    prefetchHistoryForTabSilently(id, true);
    notifyLog(`agentTimer.start tab=${id}`);
  }, [notifyLog, prefetchHistoryForTabSilently, resetCodexErrorScanForTab, resolveTabProviderId, scheduleHistoryBindingRetry, tm]);

  /**
   * 在收到代理完成通知时结束计时，并固化本轮总耗时，同时记入历史。
   */
  const completeAgentTurnTimer = useCallback((tabId: string) => {
    const id = String(tabId || "").trim();
    if (!id) return;
    delete claudeCompletionCandidateByTabRef.current[id];
    delete claudeTurnProbeByTabRef.current[id];
    const now = Date.now();

    // 获取当前状态，避免在 updater 内部执行副作用
    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "working") return;

      const elapsedMs = Math.max(0, now - current.startedAt);
    const finished: AgentTurnTimerState = {
          ...current,
          status: "done",
          elapsedMs,
          finishedAt: now,
      };
    const nextHistory = [finished, ...(agentTurnHistoryByTabRef.current[id] || [])].slice(0, MAX_AGENT_TURN_HISTORY);
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: finished,
    };
    agentTurnHistoryByTabRef.current = {
      ...agentTurnHistoryByTabRef.current,
      [id]: nextHistory,
    };

    setAgentTurnTimerByTab((prev) => ({
      ...prev,
      [id]: finished,
    }));
    setAgentTurnHistoryByTab((hPrev) => ({
      ...hPrev,
      [id]: nextHistory,
    }));

    resetCodexErrorScanForTab(id, "timer-done");
    notifyLog(`agentTimer.done tab=${id}`);
  }, [notifyLog, resetCodexErrorScanForTab]);

  /**
   * 记录 Codex 当前处于 Reconnecting 阶段；计时仍保持 working，不写入历史。
   */
  const markAgentTurnReconnecting = useCallback((tabId: string, classification: CodexCliErrorClassification): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "working") return;
    const nextState: AgentTurnTimerState = {
      ...current,
      reconnectAttempt: classification.reconnectAttempt,
      reconnectMaxAttempts: classification.reconnectMaxAttempts,
      reconnectErrorKind: classification.kind,
      reconnectErrorMessage: classification.matchedText,
    };
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: nextState,
    };
    setAgentTurnTimerByTab((prev) => {
      const latest = prev[id];
      if (!latest || latest.status !== "working") return prev;
      return {
        ...prev,
        [id]: {
          ...latest,
          reconnectAttempt: classification.reconnectAttempt,
          reconnectMaxAttempts: classification.reconnectMaxAttempts,
          reconnectErrorKind: classification.kind,
          reconnectErrorMessage: classification.matchedText,
        },
      };
    });
    notifyLog(`agentTimer.reconnecting tab=${id} kind=${classification.kind} attempt=${classification.reconnectAttempt || "?"}/${classification.reconnectMaxAttempts || "?"}`);
  }, [notifyLog]);

  /**
   * 清理 Codex Reconnecting 附加状态，恢复普通 working 展示。
   */
  const clearAgentTurnReconnecting = useCallback((tabId: string, source: string): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "working") return;
    if (!current.reconnectAttempt && !current.reconnectErrorKind && !current.reconnectErrorMessage) return;
    const nextCurrent: AgentTurnTimerState = {
      ...current,
      reconnectAttempt: undefined,
      reconnectMaxAttempts: undefined,
      reconnectErrorKind: undefined,
      reconnectErrorMessage: undefined,
    };
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: nextCurrent,
    };
    setAgentTurnTimerByTab((prev) => {
      const latest = prev[id];
      if (!latest || latest.status !== "working") return prev;
      return {
        ...prev,
        [id]: {
          ...latest,
          reconnectAttempt: undefined,
          reconnectMaxAttempts: undefined,
          reconnectErrorKind: undefined,
          reconnectErrorMessage: undefined,
        },
      };
    });
    notifyLog(`agentTimer.reconnect.clear tab=${id} source=${source}`);
  }, [notifyLog]);

  /** 手动继续时清除误判残留；正在计时的轮次保留起始时间，也不向终端发送内容。 */
  const resumeAgentTurnTimer = useCallback((tabId: string): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    if (agentTurnTimerByTabRef.current[id]?.status === "working") {
      resetCodexErrorScanForTab(id, "manual-timer-resume", { keepAttempts: true });
      clearAgentTurnReconnecting(id, "manual-timer-resume");
      return;
    }
    startAgentTurnTimer(id);
  }, [clearAgentTurnReconnecting, resetCodexErrorScanForTab, startAgentTurnTimer]);

  /**
   * 当 Codex 后续明确进入 Reconnecting 时，把误落的失败状态恢复为进行中并清理失败残留。
   */
  const restoreFailedAgentTurnToReconnecting = useCallback((tabId: string, classification: CodexCliErrorClassification, source: string): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "failed") return;

    clearCodexErrorAutoContinueTimer(id, `restore-reconnecting:${source}`);
    const restored: AgentTurnTimerState = {
      status: "working",
      startedAt: current.startedAt,
      elapsedMs: 0,
      reconnectAttempt: classification.reconnectAttempt,
      reconnectMaxAttempts: classification.reconnectMaxAttempts,
      reconnectErrorKind: classification.kind,
      reconnectErrorMessage: classification.matchedText,
    };
    const previousHistory = agentTurnHistoryByTabRef.current[id] || [];
    const nextHistory = previousHistory.filter((item, index) => {
      if (index > 0) return true;
      return !(item.status === "failed" && item.startedAt === current.startedAt && item.errorKind === current.errorKind);
    });

    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: restored,
    };
    agentTurnHistoryByTabRef.current = {
      ...agentTurnHistoryByTabRef.current,
      [id]: nextHistory,
    };
    setAgentTurnTimerByTab((prev) => ({
      ...prev,
      [id]: restored,
    }));
    setAgentTurnHistoryByTab((prev) => ({
      ...prev,
      [id]: nextHistory,
    }));
    clearPendingForTab(id);
    notifyLog(`agentTimer.failed.restoreReconnecting tab=${id} kind=${classification.kind} source=${source}`);
  }, [clearCodexErrorAutoContinueTimer, notifyLog]);

  /**
   * 当 Codex 后续明确恢复 Working 时，把误落的失败状态恢复为进行中并清理失败残留。
   */
  const restoreFailedAgentTurnToWorking = useCallback((tabId: string, source: string): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "failed") return;

    clearCodexErrorAutoContinueTimer(id, `restore-working:${source}`);
    const restored: AgentTurnTimerState = {
      status: "working",
      startedAt: current.startedAt,
      elapsedMs: 0,
    };
    const previousHistory = agentTurnHistoryByTabRef.current[id] || [];
    const nextHistory = previousHistory.filter((item, index) => {
      if (index > 0) return true;
      return !(item.status === "failed" && item.startedAt === current.startedAt && item.errorKind === current.errorKind);
    });

    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: restored,
    };
    agentTurnHistoryByTabRef.current = {
      ...agentTurnHistoryByTabRef.current,
      [id]: nextHistory,
    };
    setAgentTurnTimerByTab((prev) => ({
      ...prev,
      [id]: restored,
    }));
    setAgentTurnHistoryByTab((prev) => ({
      ...prev,
      [id]: nextHistory,
    }));
    clearPendingForTab(id);
    notifyLog(`agentTimer.failed.restoreWorking tab=${id} source=${source}`);
  }, [clearCodexErrorAutoContinueTimer, notifyLog]);

  /**
   * 将指定标签页的计时标记为“中断”，并保留当前已耗时（用于终端 ESC 中断场景），同时记入历史。
   */
  const interruptAgentTurnTimer = useCallback((tabId: string, source: string) => {
    const id = String(tabId || "").trim();
    if (!id) return;
    delete claudeCompletionCandidateByTabRef.current[id];
    delete claudeTurnProbeByTabRef.current[id];
    const now = Date.now();

    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "working") return;

      const elapsedMs = Math.max(0, now - current.startedAt);
    const finished: AgentTurnTimerState = {
          ...current,
          status: "interrupted",
          elapsedMs,
          finishedAt: now,
      };
    const nextHistory = [finished, ...(agentTurnHistoryByTabRef.current[id] || [])].slice(0, MAX_AGENT_TURN_HISTORY);
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: finished,
    };
    agentTurnHistoryByTabRef.current = {
      ...agentTurnHistoryByTabRef.current,
      [id]: nextHistory,
    };

    setAgentTurnTimerByTab((prev) => ({
      ...prev,
      [id]: finished,
    }));
    setAgentTurnHistoryByTab((hPrev) => ({
      ...hPrev,
      [id]: nextHistory,
    }));

    // 中断很少发生，保留来源日志以定位无按键中断；不记录输入内容或终端正文。
    try {
      void window.host?.utils?.perfLogCritical?.(
        `[agentTimer.interrupt] tab=${id} source=${source} turn=${codexErrorScanByTabRef.current[id]?.turn || 0} startedAt=${current.startedAt} elapsedMs=${elapsedMs}`,
      );
    } catch {}
    resetCodexErrorScanForTab(id, `timer-interrupt:${source}`);
  }, [resetCodexErrorScanForTab]);

  /**
   * 在识别到 Codex CLI 错误时结束本轮计时，并记录失败原因与自动 continue 计划。
   */
  const failAgentTurnTimer = useCallback((tabId: string, classification: CodexCliErrorClassification, autoContinue?: {
    scheduledAt?: number;
    attempt?: number;
    maxAttempts?: number;
  }) => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const now = Date.now();

    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "working") return;

    const elapsedMs = Math.max(0, now - current.startedAt);
    const failed: AgentTurnTimerState = {
      ...current,
      status: "failed",
      elapsedMs,
      finishedAt: now,
      errorKind: classification.kind,
      errorMessage: classification.matchedText,
      errorRetryable: classification.retryable,
      autoContinueScheduledAt: autoContinue?.scheduledAt,
      autoContinueAttempt: autoContinue?.attempt,
      autoContinueMaxAttempts: autoContinue?.maxAttempts,
    };
    const nextHistory = [failed, ...(agentTurnHistoryByTabRef.current[id] || [])].slice(0, MAX_AGENT_TURN_HISTORY);
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: failed,
    };
    agentTurnHistoryByTabRef.current = {
      ...agentTurnHistoryByTabRef.current,
      [id]: nextHistory,
    };

    setAgentTurnTimerByTab((prev) => ({
      ...prev,
      [id]: failed,
    }));
    setAgentTurnHistoryByTab((hPrev) => ({
      ...hPrev,
      [id]: nextHistory,
    }));

    notifyLog(`agentTimer.failed tab=${id} kind=${classification.kind} retryable=${classification.retryable ? "1" : "0"}`);
  }, [notifyLog]);

  /**
   * 取消指定标签页的计时状态（用于右键手动取消）。
   */
  const cancelAgentTurnTimer = useCallback((tabId: string, source: string) => {
    const id = String(tabId || "").trim();
    if (!id) return;
    delete claudeCompletionCandidateByTabRef.current[id];
    delete claudeTurnProbeByTabRef.current[id];
    delete claudeFreshOutputByTabRef.current[id];
    if (agentTurnTimerByTabRef.current[id]) {
      const nextRef = { ...agentTurnTimerByTabRef.current };
      delete nextRef[id];
      agentTurnTimerByTabRef.current = nextRef;
    }
    setAgentTurnTimerByTab((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    resetCodexErrorScanForTab(id, `timer-cancel:${source}`);
    notifyLog(`agentTimer.cancel tab=${id} source=${source}`);
  }, [notifyLog, resetCodexErrorScanForTab]);

  /**
   * 用户已查看失败标签页后清理任务栏错误角标，当前失败计时状态与自动 continue 倒计时继续展示。
   */
  const acknowledgeAgentTurnFailure = useCallback((tabId: string, source: string): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const current = agentTurnTimerByTabRef.current[id];
    if (!current || current.status !== "failed") return;
    const acknowledged: AgentTurnTimerState = {
      ...current,
      errorAcknowledgedAt: Date.now(),
    };
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: acknowledged,
    };
    setAgentTurnTimerByTab((prev) => {
      if (prev[id]?.status !== "failed") return prev;
      return {
        ...prev,
        [id]: {
          ...prev[id],
          errorAcknowledgedAt: acknowledged.errorAcknowledgedAt,
        },
      };
    });
    try { clearPendingForTab(id); } catch {}
    notifyLog(`agentTimer.failed.ack tab=${id} source=${source}`);
  }, [notifyLog]);

  /**
   * 将 Codex 错误类别转换为状态条可读文案。
   */
  const resolveCodexErrorKindLabel = useCallback((kind: CodexCliErrorKind | undefined): string => {
    return getCodexCliErrorKindLabel(kind);
  }, []);

  /**
   * 生成标签页计时状态展示文本，支持“计时中/中断/失败/已完成”状态。
   */
  const resolveAgentTurnStatusText = useCallback((tabId: string): string => {
    const id = String(tabId || "").trim();
    if (!id) return "";
    const state = agentTurnTimerByTab[id];
    if (!state) return "";
    const elapsed = formatElapsedClock(resolveAgentTurnElapsedMs(state));
    if (state.status === "working") {
      if (state.reconnectAttempt || state.reconnectErrorKind) {
        return t("terminal:agentReconnecting", {
          elapsed,
          attempt: state.reconnectAttempt || "?",
          max: state.reconnectMaxAttempts || "?",
          reason: resolveCodexErrorKindLabel(state.reconnectErrorKind),
        }) as string;
      }
      return t("terminal:agentWorking", { elapsed }) as string;
    }
    if (state.status === "interrupted") return t("terminal:agentInterrupted", { elapsed }) as string;
    if (state.status === "failed") {
      const reason = resolveCodexErrorKindLabel(state.errorKind);
      const scheduledAt = Number(state.autoContinueScheduledAt || 0);
      const remainingSeconds = scheduledAt > Date.now() ? Math.ceil((scheduledAt - Date.now()) / 1000) : 0;
      if (remainingSeconds > 0 && state.autoContinueAttempt && state.autoContinueMaxAttempts) {
        return t("terminal:agentFailedAutoContinue", {
          elapsed,
          reason,
          seconds: remainingSeconds,
          attempt: state.autoContinueAttempt,
          max: state.autoContinueMaxAttempts,
        }) as string;
      }
      return t("terminal:agentFailed", { elapsed, reason }) as string;
    }
    return t("terminal:agentDone", { elapsed }) as string;
  }, [agentTurnTimerByTab, resolveCodexErrorKindLabel, t]);

  /**
   * 打开计时状态的右键菜单，提供“继续计时/取消计时”等操作入口。
   */
  const openAgentTurnContextMenu = useCallback((event: React.MouseEvent, tabId: string) => {
    const id = String(tabId || "").trim();
    if (!id || !agentTurnTimerByTabRef.current[id]) return;
    event.preventDefault();
    event.stopPropagation();
    setAgentTurnCtxMenu({ show: true, x: event.clientX, y: event.clientY, tabId: id });
  }, []);

  /**
   * 渲染输入区上方的计时状态和历史入口；继续会话尚未计时时也保留历史入口。
   */
  const renderAgentTurnStatusBar = useCallback((tabId: string, wrapperClassName: string = "mb-0.5 px-1", historySessionId?: string) => {
    const id = String(tabId || "").trim();
    const state = id ? agentTurnTimerByTab[id] : undefined;
    const hasHistoryBinding = !!String(historySessionId || "").trim();
    if (!state && !hasHistoryBinding) return null;
    const historyVisible = centerMode === "history" && activeTabId === id;
    const historyActionLabel = String(t(historyVisible ? "terminal:hideSessionHistory" : "terminal:viewSessionHistory"));
    const working = state?.status === "working";
    const reconnecting = working && !!(state.reconnectAttempt || state.reconnectErrorKind || state.reconnectErrorMessage);
    const interrupted = state?.status === "interrupted";
    const failed = state?.status === "failed";
    const statusText = state ? resolveAgentTurnStatusText(id) : "";

    // 计算总耗时（包含历史和当前进行中的）
    const historyForTab = agentTurnHistoryByTab[id] || [];
    const totalMs = historyForTab.reduce((acc, curr) => acc + (Number(curr.elapsedMs) || 0), 0) + (working ? resolveAgentTurnElapsedMs(state) : 0);
    const totalText = formatElapsedClock(totalMs);

    return (
      <div className={wrapperClassName}>
        <div className="flex min-w-0 items-center gap-1">
        {state ? <div className="relative group/agent-timer inline-block">
          <div
            className={working
              ? "text-[10px] sm:text-xs text-slate-500/80 dark:text-slate-400/70 px-2 py-0.5 flex items-center gap-2 select-none cursor-default hover:text-slate-600 dark:hover:text-slate-300 transition-colors"
              : "text-[10px] sm:text-xs text-slate-500/80 dark:text-slate-400/70 px-2 py-0.5 flex items-center gap-2 select-none cursor-default transition-colors"}
            onContextMenu={(event) => {
              openAgentTurnContextMenu(event, id);
            }}
            title={failed && state.errorMessage ? state.errorMessage : (reconnecting && state.reconnectErrorMessage ? state.reconnectErrorMessage : (t("terminal:timerContextHint") as string))}
          >
            {working ? (
              <span className={`flex items-center gap-1.5 ${reconnecting ? "text-amber-600 dark:text-amber-400" : ""}`}>
                <span className="relative flex h-1.5 w-1.5">
                  <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${reconnecting ? "bg-amber-400" : "bg-sky-400"}`}></span>
                  <span className={`relative inline-flex rounded-full h-1.5 w-1.5 ${reconnecting ? "bg-amber-500 dark:bg-amber-400" : "bg-sky-500"}`}></span>
                </span>
                {statusText}
              </span>
            ) : interrupted ? (
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 dark:bg-amber-400"></span>
                {statusText}
              </span>
            ) : failed ? (
              <span className="flex items-center gap-1.5 text-red-600 dark:text-red-400">
                <span className="h-1.5 w-1.5 rounded-full bg-red-500 dark:bg-red-400"></span>
                {statusText}
              </span>
            ) : (
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-slate-400 dark:bg-slate-600"></span>
                {statusText}
              </span>
            )}
          </div>

          {/* 悬停历史面板 */}
          <div className="invisible group-hover/agent-timer:visible absolute bottom-full left-0 mb-1 z-50 min-w-[220px] max-w-[360px] rounded-lg border border-slate-200 bg-white/95 p-2 shadow-lg dark:border-slate-700 dark:bg-slate-900/95 animate-in fade-in slide-in-from-bottom-1 duration-200 pointer-events-none group-hover/agent-timer:pointer-events-auto">
            <div className="mb-1.5 flex items-center justify-between border-b border-slate-100 pb-1.5 dark:border-slate-800">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{t("terminal:usageHistory")}</span>
              <span className="text-[10px] font-mono text-slate-500">{t("terminal:totalDuration", { total: totalText })}</span>
            </div>
            <ScrollArea className="max-h-[240px]">
              <div className="space-y-1.5 pr-3">
                {working && (
                  <div className="flex items-center justify-between gap-4 text-[11px] text-sky-600 dark:text-sky-400 font-medium">
                    <span className="flex items-center gap-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-pulse"></span>
                      {t("terminal:timerStatusWorking")}
                    </span>
                    <span className="font-mono">{formatElapsedClock(resolveAgentTurnElapsedMs(state))}</span>
                  </div>
                )}
                {historyForTab.length === 0 && !working ? (
                  <div className="py-2 text-center text-[10px] text-slate-400 italic">{t("terminal:noHistory")}</div>
                ) : (
                  historyForTab.map((h, idx) => {
                    const startTime = new Date(h.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
                    const endTime = h.finishedAt ? new Date(h.finishedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : "--:--:--";
                    return (
                      <div key={idx} className="flex items-center justify-between gap-3 text-[11px] text-slate-600 dark:text-slate-300">
                        <span className="font-mono text-[9px] opacity-60 flex-shrink-0">
                          {startTime} - {endTime}
                        </span>
                        <div className="flex items-center gap-1.5 flex-shrink-0">
                          {h.status === "interrupted" && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title={t("terminal:agentInterrupted", { elapsed: formatElapsedClock(h.elapsedMs) }) as string}></span>}
                          {h.status === "failed" && <span className="h-1.5 w-1.5 rounded-full bg-red-400" title={t("terminal:agentFailed", { elapsed: formatElapsedClock(h.elapsedMs), reason: resolveCodexErrorKindLabel(h.errorKind) }) as string}></span>}
                          <span className="font-mono">{formatElapsedClock(h.elapsedMs)}</span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </ScrollArea>
          </div>
        </div> : null}
        <button
          type="button"
          className="inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] text-slate-500/80 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] dark:text-slate-400/70 dark:hover:bg-slate-800 dark:hover:text-slate-200 sm:text-xs"
          title={historyActionLabel}
          aria-label={historyActionLabel}
          aria-pressed={historyVisible}
          onMouseEnter={() => { prefetchHistoryForTabSilently(id); }}
          onFocus={() => { prefetchHistoryForTabSilently(id); }}
          onClick={() => {
            if (historyVisible) {
              historyFollowTabIdsRef.current.delete(id);
              setCenterMode("console", selectedProjectId);
              requestAnimationFrame(() => scheduleFocusForTab(id, { immediate: true, allowDuringRename: true }));
              return;
            }
            void openHistoryForTabRef.current?.(id);
          }}
        >
          <HistoryIcon className="h-3 w-3" />
          <span>{historyActionLabel}</span>
        </button>
        </div>
      </div>
    );
  }, [activeTabId, agentTurnHistoryByTab, agentTurnTimerByTab, centerMode, openAgentTurnContextMenu, prefetchHistoryForTabSilently, resolveAgentTurnStatusText, scheduleFocusForTab, selectedProjectId, setCenterMode, t]);

  /** 在状态栏内部更新秒表，避免牵动项目列表、历史列表和输入框。 */
  function renderAgentTurnClock(tabId: string, wrapperClassName: string, historySessionId?: string) {
    const state = agentTurnTimerByTab[tabId];
    return <AgentTurnClock active={activeTabId === tabId} working={state?.status === "working"} scheduledAt={state?.autoContinueScheduledAt}>
      {() => renderAgentTurnStatusBar(tabId, wrapperClassName, historySessionId)}
    </AgentTurnClock>;
  }

  /**
   * 判断是否需要继续检测运行中的会话；计时显示由状态栏独立刷新。
   */
  const hasWorkingAgentTimer = useMemo(() => {
    for (const state of Object.values(agentTurnTimerByTab)) {
      if (state?.status === "working") return true;
    }
    return false;
  }, [agentTurnTimerByTab]);

  /** 在本轮完成画面稳定后补齐计时和通知，沿用统一完成事件处理。 */
  function checkCodexTurnCompletions(): void {
    for (const id of Object.keys(codexTurnCompletionProbeByTabRef.current)) {
      if (agentTurnTimerByTabRef.current[id]?.status !== "working")
        delete codexTurnCompletionProbeByTabRef.current[id];
    }
    if (!hasWorkingAgentTimer) return;
    for (const [id, timer] of Object.entries(agentTurnTimerByTabRef.current)) {
      if (timer.status !== "working" || resolveTabProviderId(id).toLowerCase() !== "codex") continue;
      if (timer.reconnectAttempt || timer.reconnectErrorKind || timer.reconnectErrorMessage)
        scheduleCodexRuntimeScreenCheck(id);
      const snapshot = tm.readTerminalCursorTextSnapshot(id, { linesBefore: 256, linesAfter: 8, maxChars: CODEX_TURN_OUTPUT_MAX_LENGTH });
      const screenText = snapshot?.text || "";
      const existing = codexTurnCompletionProbeByTabRef.current[id];
      if (!existing || existing.startedAt !== timer.startedAt) {
        codexTurnCompletionProbeByTabRef.current[id] = { startedAt: timer.startedAt, probe: createCodexTurnCompletionProbe(screenText) };
        continue;
      }
      const scan = codexErrorScanByTabRef.current[id];
      const result = inspectCodexTurnCompletion(
        existing.probe,
        screenText,
        scan?.currentPrompt || "",
        tm.hasPendingTerminalOutput(id) || tm.isPtyResizeReplayWindowActive(id)
          || !!scan?.outputFrameState?.synchronized || !!scan?.outputFrameState?.historyReplay,
      );
      existing.probe = result.probe;
      if (!result.completed) continue;
      // 兜底先结束计时后，迟到的新通知不能被上一轮相同文案误去重。
      if ((completionSnapshotRef.current[id]?.ts ?? Infinity) < timer.startedAt)
        delete completionSnapshotRef.current[id];
      handleAgentCompletion(id, "", "screen");
      notifyLog(`agentTimer.done tab=${id} source=stable-codex-completion-screen`);
    }
  }

  checkCodexTurnCompletionsRef.current = checkCodexTurnCompletions;
  useEffect(() => {
    checkCodexTurnCompletionsRef.current?.();
    if (!hasWorkingAgentTimer) return;
    const timer = window.setInterval(() => checkCodexTurnCompletionsRef.current?.(), 1000);
    return () => window.clearInterval(timer);
  }, [hasWorkingAgentTimer]);

  /** 读取 Claude 当前画面，确认真正完成，并在 goal 自动续跑后开启下一段计时。 */
  function checkClaudeTurnState(): void {
    for (const id of Object.keys(ptyByTabRef.current)) {
      if (resolveTabProviderId(id).toLowerCase() !== "claude") continue;
      const timer = agentTurnTimerByTabRef.current[id];
      const candidate = claudeCompletionCandidateByTabRef.current[id];
      const freshOutput = !!claudeFreshOutputByTabRef.current[id];
      if (!freshOutput && candidate === undefined && timer?.status !== "working") continue;
      const frame = codexErrorScanByTabRef.current[id]?.outputFrameState;
      const blocked = tm.hasPendingTerminalOutput(id) || tm.isPtyResizeReplayWindowActive(id)
        || !!frame?.synchronized;
      const programStatus = tm.readTerminalProgramStatus(id);
      if (programStatus) {
        const result = inspectClaudeProgramStatus(programStatus, timer?.startedAt ?? Infinity, blocked);
        if (result.working && freshOutput && timer?.status === "done"
          && programStatus.receivedAt >= (timer.finishedAt || timer.startedAt)) {
          delete completionSnapshotRef.current[id];
          clearPendingForTab(id);
          startAgentTurnTimer(id);
          notifyLog(`agentTimer.start tab=${id} source=claude-program-status`);
        }
        if (result.completed && timer?.status === "working") {
          delete claudeCompletionCandidateByTabRef.current[id];
          delete claudeTurnProbeByTabRef.current[id];
          delete claudeFreshOutputByTabRef.current[id];
          handleAgentCompletion(id, candidate?.preview || programStatus.message, candidate?.source || "screen",
            { previewEscapedWhitespace: false }, true);
          notifyLog(`agentTimer.done tab=${id} source=claude-program-status`);
        }
        // 已接通协议时，执行中、弹窗、错误和中断状态不能被旧 Stop 或历史画面覆盖。
        continue;
      }
      const snapshot = blocked ? null : tm.readTerminalCursorTextSnapshot(id, { linesBefore: 16, linesAfter: 8, maxChars: 12_000 });
      const result = inspectClaudeTurnState(claudeTurnProbeByTabRef.current[id] || {}, snapshot?.text || "", candidate !== undefined, blocked);
      claudeTurnProbeByTabRef.current[id] = result.probe;
      if (!snapshot) continue;
      delete claudeFreshOutputByTabRef.current[id];
      if (result.working && freshOutput && timer?.status === "done") {
        delete completionSnapshotRef.current[id];
        clearPendingForTab(id);
        startAgentTurnTimer(id);
        // 新轮 Stop 可能先于画面更新到达，保留它供后续真正空闲时确认。
        if (candidate !== undefined) claudeCompletionCandidateByTabRef.current[id] = candidate;
        notifyLog(`agentTimer.start tab=${id} source=claude-auto-resume`);
      }
      if (!result.completed || candidate === undefined) continue;
      delete claudeCompletionCandidateByTabRef.current[id];
      delete claudeTurnProbeByTabRef.current[id];
      handleAgentCompletion(id, candidate.preview, candidate.source, { previewEscapedWhitespace: false }, true);
      notifyLog(`agentTimer.done tab=${id} source=stable-claude-idle-screen`);
    }
  }

  checkClaudeTurnStateRef.current = checkClaudeTurnState;
  const hasClaudeTab = Object.values(tabsByProject).some((list) => list.some((tab) => tab.providerId === "claude"));
  // 完成后也要观察后续输出，才能发现不经过用户发送入口的 goal 续跑。
  useEffect(() => {
    if (!hasClaudeTab) return;
    const timer = window.setInterval(() => checkClaudeTurnStateRef.current?.(), 1000);
    return () => window.clearInterval(timer);
  }, [hasClaudeTab]);

  /**
   * 监听键盘 ESC；当焦点位于终端区域且该标签页计时中时，执行取消计时。
   */
  useEffect(() => {
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (!isNodeInsideTerminal(event.target) && !isNodeInsideTerminal(document.activeElement)) return;
      const tabId = activeTabIdRef.current;
      if (!tabId) return;
      const state = agentTurnTimerByTabRef.current[tabId];
      if (!state || state.status !== "working") return;
      interruptAgentTurnTimer(tabId, "terminal-esc");
    };
    document.addEventListener("keydown", onKeyDownCapture, true);
    return () => { document.removeEventListener("keydown", onKeyDownCapture, true); };
  }, [interruptAgentTurnTimer]);

  /**
   * 当标签集合变化时，清理已不存在标签页的计时状态，防止状态泄漏。
   */
  useEffect(() => {
    const retainedTabIds = collectRetainedAgentTurnTabIds({
      tabsByProject,
      registeredTabIds: Object.keys(tabProjectRef.current),
      hasLiveUnsyncedTab: (tabId) => !!ptyByTabRef.current[String(tabId || "").trim()],
    });
    const trackedTabIdSet = new Set<string>(retainedTabIds);
    for (const list of Object.values(tabsByProject)) {
      for (const tab of list || []) {
        const tabId = String(tab?.id || "").trim();
        if (!tabId) continue;
        trackedTabIdSet.add(tabId);
      }
    }
    setAgentTurnTimerByTab((prev) => {
      const { nextTimerByTab, changed } = pruneAgentTurnTimers({
        timerByTab: prev,
        tabsByProject,
        retainedTabIds,
        shouldEnableTimerForProvider: shouldEnableAgentTimerForProvider,
      });
      if (!changed) return prev;
      agentTurnTimerByTabRef.current = nextTimerByTab;
      return nextTimerByTab;
    });
    setAgentTurnHistoryByTab((prev) => {
      const { nextHistoryByTab, changed } = pruneAgentTurnHistory({
        historyByTab: prev,
        tabsByProject,
        retainedTabIds,
      });
      if (!changed) return prev;
      agentTurnHistoryByTabRef.current = nextHistoryByTab;
      return nextHistoryByTab;
    });
    // 清理已不存在标签页的恢复期完成通知守卫，防止状态泄漏。
    for (const tabId of Object.keys(resumeCompletionGuardByTabRef.current)) {
      if (trackedTabIdSet.has(tabId)) continue;
      delete resumeCompletionGuardByTabRef.current[tabId];
    }
    for (const map of [claudeTurnProbeByTabRef.current, claudeCompletionCandidateByTabRef.current, claudeFreshOutputByTabRef.current, attentionSnapshotRef.current]) {
      for (const tabId of Object.keys(map)) {
        if (!trackedTabIdSet.has(tabId)) delete map[tabId];
      }
    }
    setAgentTurnCtxMenu((prev) => {
      if (!prev.show || !prev.tabId) return prev;
      if (trackedTabIdSet.has(prev.tabId)) return prev;
      return { show: false, x: 0, y: 0, tabId: null };
    });
  }, [shouldEnableAgentTimerForProvider, tabsByProject]);

  function computePendingTotal(map: Record<string, number>): number {
    let total = 0;
    for (const value of Object.values(map)) {
      if (typeof value === 'number' && value > 0) total += value;
    }
    return total;
  }

  /**
   * 统计当前仍处于工作中的任务数量，用于驱动系统任务栏运行中角标。
   */
  function computeRunningTaskTotal(map: Record<string, AgentTurnTimerState>): number {
    let total = 0;
    for (const state of Object.values(map)) {
      if (state?.status === "working") total += 1;
    }
    return total;
  }

  /**
   * 统计当前已失败但尚未被新任务覆盖的任务数量，用于驱动任务栏错误角标。
   */
  function computeFailedTaskTotal(map: Record<string, AgentTurnTimerState>): number {
    let total = 0;
    for (const state of Object.values(map)) {
      if (state?.status === "failed" && !state.errorAcknowledgedAt) total += 1;
    }
    return total;
  }

  /**
   * 同步任务栏角标状态：错误优先，其次完成待查看，最后才显示运行中角标。
   */
  function syncTaskbarBadge(map: Record<string, number>, prefs?: CompletionPreferences) {
    try {
      const effective = prefs ?? notificationPrefsRef.current;
      const rawTotal = computePendingTotal(map);
      const rawFailed = computeFailedTaskTotal(agentTurnTimerByTabRef.current);
      const failed = effective.badge ? rawFailed : 0;
      const total = effective.badge && failed <= 0 ? rawTotal : 0;
      const rawRunning = computeRunningTaskTotal(agentTurnTimerByTabRef.current);
      const running = effective.badge && failed <= 0 && total <= 0 ? rawRunning : 0;
      notifyLog(`syncTaskbarBadge raw=${rawTotal} failedRaw=${rawFailed} runningRaw=${rawRunning} effectiveFailed=${failed} effective=${total} running=${running} enabled=${effective.badge}`);
      if (window.host.notifications?.setTaskbarBadgeState) {
        window.host.notifications.setTaskbarBadgeState({ errorCount: failed, hasError: failed > 0, completedCount: total, runningCount: running, hasRunningTask: running > 0 });
      } else {
        window.host.notifications?.setBadgeCount?.(total);
      }
    } catch {}
  }

  function isAppForeground(): boolean {
    try {
      const visibility = typeof document.visibilityState === 'string' ? document.visibilityState : (document as any)?.visibilityState;
      const visible = typeof visibility === 'string' ? visibility === 'visible' : !(document as any)?.hidden;
      const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
      return !!(visible && focused);
    } catch {
      return true;
    }
  }

  function applyPending(next: Record<string, number>) {
    pendingCompletionsRef.current = next;
    setPendingCompletions(next);
    const entries = Object.entries(next).filter(([_, count]) => typeof count === 'number' && count > 0);
    notifyLog(`applyPending entries=${entries.map(([id, count]) => `${id}:${count}`).join(',') || 'none'}`);
    syncTaskbarBadge(next);
  }

  function clearPendingForTab(tabId: string) {
    if (!tabId) return;
    const current = pendingCompletionsRef.current;
    if (!current[tabId]) return;
    const next = { ...current };
    delete next[tabId];
    applyPending(next);
  }

  function autoClearActiveTabIfForeground(source: string) {
    const tabId = activeTabIdRef.current;
    if (!tabId) return;
    const count = pendingCompletionsRef.current[tabId];
    if (!count || count <= 0) return;
    if (!isAppForeground()) return;
    notifyLog(`autoClearPending source=${source} tab=${tabId} count=${count}`);
    clearPendingForTab(tabId);
  }

  function registerTabProject(tabId: string, projectId: string | null | undefined) {
    if (!tabId || !projectId) return;
    tabProjectRef.current[tabId] = projectId;
  }

  function unregisterTabProject(tabId: string) {
    if (!tabId) return;
    delete tabProjectRef.current[tabId];
  }

  async function playCompletionChime() {
    if (!notificationPrefsRef.current.sound) return;
    try {
      const AudioCtor: typeof AudioContext | undefined =
        (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtor) return;

      let ctx = audioContextRef.current;
      if (!ctx) {
        ctx = new AudioCtor({ latencyHint: "interactive" as any });
        audioContextRef.current = ctx;
      }
      if (ctx.state === "suspended") {
        try { await ctx.resume(); } catch {}
      }

      // 源 -> 高通 -> 低通 -> 压缩 -> 总线，用短包络塑造柔和的提示音。
      const now = ctx.currentTime;
      const start = now + 0.04;

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.setValueAtTime(120, start);
      hp.Q.setValueAtTime(0.7, start);

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(3800, start);
      lp.Q.setValueAtTime(0.9, start);

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-24, start);
      comp.knee.setValueAtTime(24, start);
      comp.ratio.setValueAtTime(3, start);
      comp.attack.setValueAtTime(0.003, start);
      comp.release.setValueAtTime(0.12, start);

      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, start);
      master.gain.exponentialRampToValueAtTime(0.16, start + 0.05);
      master.gain.exponentialRampToValueAtTime(0.0001, start + 0.9);

      hp.connect(lp);
      lp.connect(comp);
      comp.connect(master);
      master.connect(ctx.destination);

      const panL = ctx.createStereoPanner();
      const panR = ctx.createStereoPanner();
      panL.pan.setValueAtTime(-0.18, start);
      panR.pan.setValueAtTime(0.18, start);
      panL.connect(hp);
      panR.connect(hp);

      const blip = (t: number, freq: number, pan: "L" | "R") => {
        const gainNode = ctx!.createGain();
        gainNode.gain.setValueAtTime(0.0001, t);
        gainNode.gain.exponentialRampToValueAtTime(0.9, t + 0.012);
        gainNode.gain.linearRampToValueAtTime(0.22, t + 0.14);
        gainNode.gain.exponentialRampToValueAtTime(0.0001, t + 0.38);

        const sine = ctx!.createOscillator();
        sine.type = "sine";
        sine.frequency.setValueAtTime(freq, t);

        const triangle = ctx!.createOscillator();
        triangle.type = "triangle";
        triangle.frequency.setValueAtTime(freq * 2, t);

        sine.connect(gainNode);
        triangle.connect(gainNode);
        gainNode.connect(pan === "L" ? panL : panR);

        sine.start(t);
        triangle.start(t);
        sine.stop(t + 0.45);
        triangle.stop(t + 0.45);
      };

      const FREQ_E5 = 659;
      const FREQ_GS5 = 831;
      const FREQ_B5 = 988;

      blip(start + 0, FREQ_E5, "L");
      blip(start + 0.08, FREQ_GS5, "R");
      blip(start + 0.16, FREQ_B5, "L");
    } catch {}
  }

  /**
   * 记录最近一次完成通知，用于去重。
   */
  function recordCompletionSnapshot(tabId: string, preview: string, source: CompletionEventSource) {
    const safeId = String(tabId || "").trim();
    if (!safeId) return;
    completionSnapshotRef.current[safeId] = {
      preview: String(preview || ""),
      ts: Date.now(),
      source: source || "unknown",
    };
  }

  /**
   * 清理指定标签页待发送的 OSC 完成通知，避免 external 预览到达后仍回放旧的单行版本。
   */
  function clearPendingOscCompletion(tabId: string, reason: string): void {
    const safeId = String(tabId || "").trim();
    if (!safeId) return;
    const timerId = pendingOscCompletionTimersRef.current[safeId];
    const hadPreview = typeof pendingOscCompletionPreviewRef.current[safeId] === "string";
    if (typeof timerId !== "number" && !hadPreview) return;
    if (typeof timerId === "number") {
      try { window.clearTimeout(timerId); } catch {}
      delete pendingOscCompletionTimersRef.current[safeId];
    }
    delete pendingOscCompletionPreviewRef.current[safeId];
    notifyLog(`pendingOsc.clear tab=${safeId} reason=${reason}`);
  }

  /**
   * 为 Codex 的 OSC 完成事件设置短时缓冲，优先等待更完整的 external 预览。
   */
  function armPendingOscCompletion(tabId: string, preview: string): void {
    const safeId = String(tabId || "").trim();
    if (!safeId) return;
    const pendingPreview = String(preview || "");
    const normalizedPreview = normalizeCompletionPreview(pendingPreview);
    const waitMs = hasMeaningfulCompletionPreview(normalizedPreview)
      ? CODEX_OSC_EXTERNAL_WAIT_MS
      : CODEX_OSC_EXTERNAL_WAIT_NO_DETAIL_MS;
    clearPendingOscCompletion(safeId, "replace");
    pendingOscCompletionPreviewRef.current[safeId] = pendingPreview;
    pendingOscCompletionTimersRef.current[safeId] = window.setTimeout(() => {
      const bufferedPreview = pendingOscCompletionPreviewRef.current[safeId];
      delete pendingOscCompletionTimersRef.current[safeId];
      delete pendingOscCompletionPreviewRef.current[safeId];
      if (typeof bufferedPreview !== "string") return;
      notifyLog(`pendingOsc.flush tab=${safeId} waitMs=${waitMs}`);
      handleAgentCompletion(safeId, bufferedPreview, "osc");
    }, waitMs);
    notifyLog(`pendingOsc.arm tab=${safeId} waitMs=${waitMs} hasDetail=${hasMeaningfulCompletionPreview(normalizedPreview) ? "1" : "0"}`);
  }

  /**
   * 判断两条完成预览是否可视为“同一条完成事件”。
   * - 优先严格相等；
   * - 兼容“一个是另一个前缀”的截断差异（例如 OSC 截断 vs hook 完整预览）。
   */
  function isEquivalentCompletionPreview(leftRaw: string, rightRaw: string): boolean {
    return areEquivalentCompletionPreviews(leftRaw, rightRaw);
  }

  /**
   * 判断是否为短时间内重复通知（支持相似预览去重）。
   */
  function isDuplicateCompletion(
    tabId: string,
    preview: string,
    windowMs: number,
    source: CompletionEventSource,
    hasWorkingTimer: boolean,
  ): boolean {
    const safeId = String(tabId || "").trim();
    if (!safeId) return false;
    const last = completionSnapshotRef.current[safeId];
    if (!last) return false;
    const delta = Date.now() - last.ts;
    if (delta < 0) return false;
    if (hasWorkingTimer) return false;
    // 屏幕兜底已提醒过本轮；迟到的 hook/OSC 即使带完整正文也不重复触发副作用。
    if (last.source === "screen" && delta <= COMPLETION_CROSS_SOURCE_WINDOW_MS
      && (source === "external" || source === "osc")) return true;
    if (
      delta <= windowMs &&
      isEquivalentCompletionPreview(String(last.preview || ""), String(preview || ""))
    ) return true;
    const currentSource = source || "unknown";
    if (last.source === "external" && currentSource === "external")
      return shouldDedupeRepeatedExternalCompletion(
        String(last.preview || ""),
        String(preview || ""),
        delta,
        COMPLETION_CROSS_SOURCE_WINDOW_MS,
        hasWorkingTimer,
      );
    const crossSource =
      (last.source === "osc" && currentSource === "external") ||
      (last.source === "external" && currentSource === "osc");
    if (!crossSource) return false;
    return shouldDedupeCrossSourceCompletion(
      String(last.preview || ""),
      String(preview || ""),
      delta,
      COMPLETION_CROSS_SOURCE_WINDOW_MS,
      hasWorkingTimer,
    );
  }

  /**
   * 为“继续对话”创建的标签页设置短时守卫，避免会话恢复阶段误触发完成通知。
   */
  function armResumeCompletionGuard(tabId: string, providerId: string) {
    const safeId = String(tabId || "").trim();
    if (!safeId) return;
    const pid = String(providerId || "").trim().toLowerCase();
    if (pid !== "codex") return;
    resumeCompletionGuardByTabRef.current[safeId] = Date.now() + RESUME_COMPLETION_GUARD_MS;
    notifyLog(`resumeGuard.arm tab=${safeId} ttlMs=${RESUME_COMPLETION_GUARD_MS}`);
  }

  /**
   * 判断并消费恢复期守卫；命中时返回 true，表示本次完成通知应被抑制。
   * 说明：守卫仅在 Codex 恢复路径中被设置，因此这里不再依赖 providerId，避免标签映射尚未同步时误清除守卫。
   */
  function consumeResumeCompletionGuardIfNeeded(tabId: string, hasWorkingTimer: boolean): boolean {
    const safeId = String(tabId || "").trim();
    if (!safeId) return false;
    const expireAt = Number(resumeCompletionGuardByTabRef.current[safeId] || 0);
    if (!expireAt) return false;
    const now = Date.now();
    if (now > expireAt) {
      delete resumeCompletionGuardByTabRef.current[safeId];
      notifyLog(`resumeGuard.expire tab=${safeId}`);
      return false;
    }
    // 一旦进入真实“working”状态，说明用户已发起新一轮输入，不再拦截完成通知。
    if (hasWorkingTimer) {
      delete resumeCompletionGuardByTabRef.current[safeId];
      notifyLog(`resumeGuard.clear-working tab=${safeId}`);
      return false;
    }
    delete resumeCompletionGuardByTabRef.current[safeId];
    notifyLog(`resumeGuard.hit tab=${safeId}`);
    return true;
  }

  /**
   * 根据外部通知负载推断对应的 tabId。
   */
  function resolveExternalTabId(payload: ExternalAgentCompletePayload): string | null {
    return resolveAgentCompletionTab(payload, {
      tabsByProject: tabsByProjectRef.current,
      projects: projectsRef.current,
      sessionIdByTab: agentSessionIdByTabRef.current,
      timersByTab: agentTurnTimerByTabRef.current,
    });
  }

  /** 复用系统通知及点击跳转，等待输入时使用独立标题。 */
  function showCompletionNotification(tabId: string, preview: string, attention = false) {
    if (!notificationPrefsRef.current.system) {
      notifyLog(`showCompletionNotification skipped tab=${tabId} reason=systemDisabled`);
      return;
    }
    let tabName = '';
    let providerId = '';
    let projectName: string | undefined;
    const currentTabs = tabsByProjectRef.current;
    for (const [pid, list] of Object.entries(currentTabs)) {
      const found = (list || []).find((tab) => tab.id === tabId);
      if (found) {
        tabName = found.name;
        providerId = found.providerId;
        const project = projectsRef.current.find((p) => p.id === pid);
        if (project) projectName = project.name;
        break;
      }
    }
    if (!tabName) tabName = t('common:notifications.untitledTab', 'Agent');
    const appTitle = t('common:app.name', 'CodexFlow') as string;
    const providerLabel = providerId ? getProviderLabel(providerId) : "";
    const header = [providerLabel || appTitle, tabName, attention ? t("common:notifications.inputRequired") : ""].filter(Boolean).join(' · ') || appTitle;
    const normalizedPreview = preview.trim();
    const body = normalizedPreview || (t('common:notifications.openTabHint', '点击查看详情') as string);
    try {
      notifyLog(`showCompletionNotification tab=${tabId} project=${projectName || 'n/a'} title="${header}" bodyPreview="${body.slice(0, 60)}"`);
      window.host.notifications?.showAgentCompletion?.({
        tabId,
        tabName,
        projectName,
        preview: normalizedPreview,
        title: header,
        body,
        appTitle,
      });
    } catch {}
  }

  /**
   * 拖拽预览挂载后立刻同步位置，避免首帧出现在左上角造成额外闪动。
   */
  useLayoutEffect(() => {
    if (!tabDragPreview) return;
    syncTabDragPreviewPosition();
  }, [syncTabDragPreviewPosition, tabDragPreview]);

  /**
   * 标签拖拽期间临时禁止文本选中并统一光标样式，结束后恢复页面原状。
   */
  useEffect(() => {
    if (!draggingTabId) return;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
    };
  }, [draggingTabId]);

  /**
   * 在窗口级别接管标签拖拽生命周期，统一处理开始阈值、排序、分离与取消。
   */
  useEffect(() => {
    const DRAG_THRESHOLD_PX = 6;

    const handlePointerMove = (event: PointerEvent) => {
      const state = tabPointerDragStateRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      state.lastClientX = event.clientX;
      state.lastClientY = event.clientY;

      if (!state.started) {
        const deltaX = event.clientX - state.startClientX;
        const deltaY = event.clientY - state.startClientY;
        const distance = Math.hypot(deltaX, deltaY);
        if (distance < DRAG_THRESHOLD_PX) return;
        state.started = true;
        state.lastInsertIndex = resolveTabInsertIndexFromPoint(event.clientX, state.tabId);
        tabPointerClickSuppressUntilRef.current = Date.now() + 250;
        setDraggingTabId(state.tabId);
        setTabDragPreview({
          tabId: state.tabId,
          tabName: state.tabName,
          providerIconSrc: state.providerIconSrc,
          isGitTab: state.isGitTab,
        });
        openTabDragPreviewWindowForState(state);
        closeTabContextMenu("tab-drag-start", state.tabId);
      }

      syncTabDragPreviewPosition();
      const insertIndex = resolveTabInsertIndexFromPoint(event.clientX, state.tabId);
      if (insertIndex == null || insertIndex === state.lastInsertIndex) return;
      state.lastInsertIndex = insertIndex;
      reorderDraggedTabWithinCurrentWindow(state.tabId, insertIndex);
    };

    const handlePointerUp = (event: PointerEvent) => {
      const state = tabPointerDragStateRef.current;
      if (!state || event.pointerId !== state.pointerId) return;
      const shouldDetach = state.started && shouldDetachDraggedTabFromPoint(event.clientX, event.clientY);
      const placement = shouldDetach ? resolveDetachedWindowPlacementFromPoint(event.clientX, event.clientY) : null;
      if (state.started)
        tabPointerClickSuppressUntilRef.current = Date.now() + 250;
      resetTabDragState();
      if (!shouldDetach) return;
      void detachTabToNewWindow(state.tabId, placement);
    };

    const handlePointerCancel = () => {
      const state = tabPointerDragStateRef.current;
      if (!state) return;
      if (state.started)
        tabPointerClickSuppressUntilRef.current = Date.now() + 250;
      resetTabDragState();
    };

    window.addEventListener("pointermove", handlePointerMove, true);
    window.addEventListener("pointerup", handlePointerUp, true);
    window.addEventListener("pointercancel", handlePointerCancel, true);
    window.addEventListener("blur", handlePointerCancel);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove, true);
      window.removeEventListener("pointerup", handlePointerUp, true);
      window.removeEventListener("pointercancel", handlePointerCancel, true);
      window.removeEventListener("blur", handlePointerCancel);
    };
  }, [
    closeTabContextMenu,
    detachTabToNewWindow,
    openTabDragPreviewWindowForState,
    reorderDraggedTabWithinCurrentWindow,
    resetTabDragState,
    resolveDetachedWindowPlacementFromPoint,
    resolveTabInsertIndexFromPoint,
    shouldDetachDraggedTabFromPoint,
    syncTabDragPreviewPosition,
  ]);

  /**
   * 渲染标签页右键菜单；正式功能始终可见，调试能力仅在显式开关下附加展示。
   */
  function renderTabContextMenu() {
    if (!tabCtxMenu.show) return null;
    const tabId = tabCtxMenu.tabId || activeTabId || null;
    const close = (reason: string = "menu-close") => closeTabContextMenu(reason, tabId);
    const currentTab = tabId
      ? Object.values(tabsByProjectRef.current || {}).flat().find((tab) => tab.id === tabId) || null
      : null;
    const canDetach = !!tabId && !isDetachedTabWindow;
    const canAttachBack = !!tabId && currentTab && resolveTabWindowId(currentTab) !== MAIN_APP_WINDOW_ID;
    const menuItemClass = "flex w-full items-center gap-2 rounded-apple-sm px-2.5 py-1.5 text-left text-[12px] leading-tight text-[var(--cf-text-primary)] transition-colors hover:bg-[var(--cf-surface-hover)]";
    const dangerMenuItemClass = cn(menuItemClass, "text-[var(--cf-red)] hover:bg-[var(--cf-red-light)]");
    const doTestSystemNotification = () => {
      if (!tabId) { close("system-notification-missing-tab"); return; }
      const preview = "这是一条模拟的完成内容片段（mock preview）";
      showCompletionNotification(tabId, preview);
      notifyLog(`ctx.testSystemNotification tab=${tabId}`);
      close("system-notification");
    };
    const doTestBadgePlus = () => {
      const current = { ...pendingCompletionsRef.current };
      const id = tabId || "mock";
      current[id] = (current[id] ?? 0) + 1;
      applyPending(current);
      notifyLog(`ctx.badge.plus id=${id} val=${current[id]}`);
      close("badge-plus");
    };
    const doBadgeClear = () => {
      applyPending({});
      notifyLog("ctx.badge.clear");
      close("badge-clear");
    };
    const doTestChime = () => {
      const prev = { ...notificationPrefsRef.current };
      (notificationPrefsRef as any).current = { ...prev, sound: true };
      void playCompletionChime();
      (notificationPrefsRef as any).current = prev;
      notifyLog("ctx.chime");
      close("chime");
    };
    const doTestOSCChain = () => {
      const id = tabId || activeTabId || "";
      if (!id) { close("osc-chain-missing-tab"); return; }
      const ptyId = ptyByTabRef.current[id];
      const payload = "agent-turn-complete: mock via OSC";
      const chunk = `${OSC_NOTIFICATION_PREFIX}${payload}${OSC_TERMINATOR_BEL}`;
      if (ptyId) {
        try { processPtyNotificationChunk(ptyId, chunk); notifyLog(`ctx.osc.inject pty=${ptyId}`); } catch {}
      } else {
        try { handleAgentCompletion(id, payload, "manual"); notifyLog("ctx.osc.fallback.handle"); } catch {}
      }
      close("osc-chain");
    };
    return (
      <div
        style={{ position: "fixed", left: tabCtxMenu.x, top: tabCtxMenu.y, zIndex: 10000 }}
        className="min-w-[184px] overflow-hidden rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] text-[var(--cf-text-primary)] shadow-apple-lg dark:shadow-apple-dark-lg"
        onClick={(e) => { e.stopPropagation(); e.preventDefault(); }}
      >
        <div className="px-3 py-2 text-[11px] font-apple-medium uppercase tracking-[0.12em] text-[var(--cf-text-muted)]">
          {t("terminal:tabActions", "标签页操作") as string}
        </div>
        <div className="px-1.5 pb-1.5">
          {canDetach ? (
            <button className={menuItemClass} onClick={() => { void detachTabToNewWindow(tabId!); close("detach-tab"); }}>
              <ExternalLink className="h-4 w-4 text-[var(--cf-text-muted)]" />
              {t("terminal:detachTab", "在新窗口中打开") as string}
            </button>
          ) : null}
          {canAttachBack ? (
            <button className={menuItemClass} onClick={() => { attachTabBackToMainWindow(tabId!); close("attach-tab"); }}>
              <Minimize2 className="h-4 w-4 text-[var(--cf-text-muted)]" />
              {t("terminal:attachTabBack", "移回主窗口") as string}
            </button>
          ) : null}
          {tabId ? (
            <button className={dangerMenuItemClass} onClick={() => { requestCloseTab(tabId, "manual"); close("close-tab"); }}>
              <X className="h-4 w-4" />
              {closeTabLabel}
            </button>
          ) : null}
        </div>
        {showNotifDebugMenu ? (
          <>
            <div className="border-t border-[var(--cf-border)] px-3 pt-2 text-[11px] font-apple-medium uppercase tracking-[0.12em] text-[var(--cf-text-muted)]">
              调试菜单
            </div>
            <div className="px-1.5 pb-1.5">
              <button className={menuItemClass} onClick={doTestSystemNotification}>测试系统通知</button>
              <button className={menuItemClass} onClick={doTestOSCChain}>测试整链路（OSC 9;）</button>
              <button className={menuItemClass} onClick={doTestBadgePlus}>徽标 +1</button>
              <button className={menuItemClass} onClick={doBadgeClear}>清空徽标</button>
              <button className={menuItemClass} onClick={doTestChime}>测试完成铃声</button>
            </div>
          </>
        ) : null}
      </div>
    );
  }

  /**
   * 等待输入只提醒，不结束计时、刷新完成状态或触发自动提交。
   */
  function handleAgentAttention(tabId: string, preview: string): void {
    if (!tabId) return;
    const cleanedPreview = preview.replace(/^codexflow-attention:\s*/i, "").trim();
    const now = Date.now();
    const last = attentionSnapshotRef.current[tabId];
    if (last?.preview === cleanedPreview && now - last.ts < 2000) return;
    attentionSnapshotRef.current[tabId] = { preview: cleanedPreview, ts: now };
    if (isAppForeground() && activeTabIdRef.current === tabId) return;
    showCompletionNotification(tabId, cleanedPreview, true);
    void playCompletionChime();
  }

  /**
   * 处理代理完成事件，统一刷新通知、铃声、用量与本轮输入计时状态。
   */
  function handleAgentCompletion(
    tabId: string,
    preview: string,
    source: CompletionEventSource = "unknown",
    normalizeOptions?: CompletionPreviewNormalizeOptions,
    claudeScreenConfirmed = false,
  ) {
    if (!tabId) return;
    if (!claudeScreenConfirmed && resolveTabProviderId(tabId).toLowerCase() === "claude" && source !== "screen" && source !== "manual") {
      // Stop 钩子并行执行，goal 或其它钩子仍可能阻止停止，不能在这里提前完成。
      claudeCompletionCandidateByTabRef.current[tabId] = { preview: normalizeCompletionPreview(preview, normalizeOptions), source };
      delete claudeTurnProbeByTabRef.current[tabId];
      notifyLog(`claudeCompletion.candidate tab=${tabId} source=${source}`);
      return;
    }
    if (source !== "osc")
      clearPendingOscCompletion(tabId, `${source}-handled`);
    const hasWorkingTimer = agentTurnTimerByTabRef.current[String(tabId || "")]?.status === "working";
    const cleanedPreview = normalizeCompletionPreview(preview, normalizeOptions);
    if (isDuplicateCompletion(tabId, cleanedPreview, COMPLETION_DEDUPE_WINDOW_MS, source, hasWorkingTimer)) {
      notifyLog(`handleAgentCompletion dedupe tab=${tabId} source=${source} previewLength=${cleanedPreview.length}`);
      return;
    }
    if (consumeResumeCompletionGuardIfNeeded(tabId, hasWorkingTimer)) {
      recordCompletionSnapshot(tabId, cleanedPreview, source);
      notifyLog(`handleAgentCompletion resume-guard tab=${tabId} source=${source} previewLength=${cleanedPreview.length}`);
      return;
    }
    const providerId = resolveTabProviderId(tabId);
    if (shouldEnableAgentTimerForProvider(providerId)) completeAgentTurnTimer(tabId);
    else cancelAgentTurnTimer(tabId, "provider-not-supported");
    prefetchHistoryForTabSilently(tabId, true);
    scheduleHistoryBindingRetry(tabId);
    recordCompletionSnapshot(tabId, cleanedPreview, source);
    const foreground = isAppForeground();
    const activeMatch = activeTabIdRef.current === tabId;
    notifyLog(`handleAgentCompletion tab=${tabId} source=${source} previewLength=${cleanedPreview.length} sound=${notificationPrefsRef.current.sound} foreground=${foreground ? '1' : '0'} activeMatch=${activeMatch ? '1' : '0'}`);
    const current = pendingCompletionsRef.current;
    if (foreground && activeMatch) {
      notifyLog(`handleAgentCompletion auto-clear tab=${tabId}`);
      autoClearActiveTabIfForeground('agent-complete');
    } else {
      const next = { ...current, [tabId]: (current[tabId] ?? 0) + 1 };
      applyPending(next);
    }
    showCompletionNotification(tabId, cleanedPreview);
    void playCompletionChime();
    // 无论通知开关如何，均请求刷新各内置引擎用量（由顶部栏组件自行做 1 分钟冷却）
    try { emitCodexRateRefresh('agent-complete'); } catch {}
    try { emitClaudeUsageRefresh('agent-complete'); } catch {}
    try { emitGeminiUsageRefresh('agent-complete'); } catch {}
    try { emitAntigravityUsageRefresh('agent-complete'); } catch {}
    try { emitGrokUsageRefresh('agent-complete'); } catch {}

    // worktree 自动提交：每次 agent 完成输出后，若有变更则提交一次（仅对非主 worktree 生效）
    try {
      const projectId = tabProjectRef.current[tabId];
      if (projectId) enqueueAutoCommit(projectId, "agent", cleanedPreview);
    } catch {}
  }

  /**
   * 处理子代理完成通知，只提醒用户，不结束主任务计时、不增加主任务徽标、不触发自动提交。
   */
  function handleSubagentCompletion(
    tabId: string,
    preview: string,
    agentType?: string,
    agentId?: string,
    normalizeOptions?: CompletionPreviewNormalizeOptions,
  ) {
    if (!tabId) return;
    if (!notificationPrefsRef.current.subagent) {
      notifyLog(`subagentCompletion skip tab=${tabId} reason=prefDisabled agentType=${agentType || "n/a"} agentId=${agentId || "n/a"}`);
      return;
    }
    const cleanedPreview = normalizeCompletionPreview(preview, normalizeOptions);
    const agentLabelParts = [String(agentType || "").trim(), String(agentId || "").trim()].filter(Boolean);
    const agentLabel = agentLabelParts.length > 0 ? `（${agentLabelParts.join(" · ")}）` : "";
    const displayPreview = cleanedPreview
      ? `子代理完成${agentLabel}\n${cleanedPreview}`
      : `子代理完成${agentLabel}`;
    clearPendingOscCompletion(tabId, "subagent-external-arrived");
    notifyLog(`subagentCompletion notify tab=${tabId} agentType=${agentType || "n/a"} agentId=${agentId || "n/a"} previewLen=${cleanedPreview.length}`);
    showCompletionNotification(tabId, displayPreview);
    void playCompletionChime();
  }

  /**
   * 记录 PTY 已经实际处理过的 Codex 错误，供后续缩放重绘去重。
   */
  function rememberHandledCodexError(ptyId: string, classification: CodexCliErrorClassification): void {
    const id = String(ptyId || "").trim();
    if (!id) return;
    const tabId = ptyToTabRef.current[id];
    const turn = tabId
      ? codexErrorScanByTabRef.current[tabId]?.turn || 0
      : 0;
    codexHandledErrorKeysByPtyRef.current[id] = rememberCodexErrorReplay(
      codexHandledErrorKeysByPtyRef.current[id],
      classification,
      turn,
    );
  }

  /**
   * 判断当前识别结果应放行、压制、等待屏幕确认，还是只更新重连进度。
   */
  function resolveCodexReplayDecision(
    tabId: string,
    ptyId: string,
    classification: CodexCliErrorClassification,
    frame?: Pick<CodexPtyOutputFrame, "historyReplay" | "synchronized">,
    outputText?: string,
    currentRuntimePhase?: "working" | "reconnecting",
    idleScreenConfirmed = false,
  ): CodexErrorReplayDecision {
    const state = codexErrorScanByTabRef.current[tabId];
    const resizeReplayActive = tm.isPtyResizeReplayWindowActive(tabId);
    const decision = resolveCodexErrorReplayDecision({
      historyReplay: !!frame?.historyReplay,
      synchronized: !!frame?.synchronized,
      resizeReplayActive,
      handledErrors: codexHandledErrorKeysByPtyRef.current[ptyId],
      classification,
      currentTurn: state?.turn || 0,
      currentPrompt: state?.currentPrompt || "",
      outputText: String(outputText || ""),
      currentRuntimePhase,
      idleScreenConfirmed,
    });
    if (decision !== "allow")
      notifyLog(`codexError.replay.decision tab=${tabId} pty=${ptyId} turn=${state?.turn || 0} kind=${classification.kind} phase=${classification.phase} decision=${decision} runtime=${currentRuntimePhase || "unknown"} synchronized=${frame?.synchronized ? "1" : "0"} history=${frame?.historyReplay ? "1" : "0"} resize=${resizeReplayActive ? "1" : "0"}`);
    return decision;
  }

  /**
   * 在确认可输入画面不属于待处理错误后，只清除候选状态，不改变当前计时状态。
   */
  function settleCodexIdleWithoutFinalError(
    tabId: string,
    source: string,
    expectedPendingErrorKey?: string,
  ): void {
    const id = String(tabId || "").trim();
    if (!id) return;
    const state = codexErrorScanByTabRef.current[id];
    if (!state) return;
    if (expectedPendingErrorKey && state.pendingFinalErrorKey !== expectedPendingErrorKey) return;
    if (typeof state.pendingFinalErrorTimerId === "number") {
      try { window.clearTimeout(state.pendingFinalErrorTimerId); } catch {}
    }
    codexErrorScanByTabRef.current[id] = {
      ...clearCodexPendingFinalErrorState(state),
      buffer: "",
      lastReconnectErrorKey: undefined,
      lastReconnectStatusAt: undefined,
    };
    notifyLog(`codexError.idle tab=${id} source=${source}`);
  }

  /**
   * 判断空闲屏幕是否已证明属于当前轮次，避免历史或缩放重放改变当前计时状态。
   */
  function shouldTrustCodexIdleScreenForCurrentTurn(
    tabId: string,
    state: CodexErrorScanState,
    screenText: string,
  ): boolean {
    const replayCandidate = tm.isPtyResizeReplayWindowActive(tabId)
      || !!state.pendingFinalErrorHistoryReplay;
    if (!replayCandidate) return true;
    return hasCodexCurrentTurnBoundary(
      `${state.pendingFinalErrorOutputText || ""}\n${screenText}`,
      state.currentPrompt || "",
    );
  }

  /**
   * 在 xterm 写入队列稳定后，用当前光标附近的真实屏幕状态确认同类最终错误。
   */
  function scheduleCodexPendingFinalIdleScreenCheck(tabId: string, errorKey: string): void {
    const id = String(tabId || "").trim();
    if (!id || !errorKey) return;
    const initialState = codexErrorScanByTabRef.current[id];
    if (!initialState || initialState.pendingFinalErrorKey !== errorKey) return;
    if (initialState.pendingFinalScreenCheck?.errorKey === errorKey
      && initialState.pendingFinalScreenCheck.turn === initialState.turn) return;
    const check = { errorKey, turn: initialState.turn };
    const ptyId = ptyByTabRef.current[id];
    const startedAt = agentTurnTimerByTabRef.current[id]?.startedAt;
    codexErrorScanByTabRef.current[id] = { ...initialState, pendingFinalScreenCheck: check };

    /** 检查结束后释放标记，让后续输出能重新发起确认。 */
    const finish = () => {
      const state = codexErrorScanByTabRef.current[id];
      if (state?.pendingFinalScreenCheck === check)
        codexErrorScanByTabRef.current[id] = { ...state, pendingFinalScreenCheck: undefined };
    };

    /** 只在检查期限内继续等待，期限耗尽不能替代稳定屏幕证据。 */
    const retry = (attempt: number, screenText = "", stableChecks = 0) => {
      if (attempt < CODEX_FINAL_ERROR_SCREEN_CONFIRM_MAX_CHECKS)
        window.setTimeout(() => inspect(attempt + 1, screenText, stableChecks), CODEX_FINAL_ERROR_SCREEN_CONFIRM_RETRY_MS);
      else
        finish();
    };

    /** 回调只能处理同一终端、同一轮次和同一候选，识别关闭后立即失效。 */
    const inspect = (attempt: number, stableScreenText = "", stableScreenChecks = 0) => {
      const state = codexErrorScanByTabRef.current[id];
      if (
        !state ||
        state.pendingFinalScreenCheck !== check || state.turn !== check.turn ||
        ptyByTabRef.current[id] !== ptyId ||
        agentTurnTimerByTabRef.current[id]?.startedAt !== startedAt ||
        agentTurnTimerByTabRef.current[id]?.status !== "working" ||
        !codexErrorHandlingPrefsRef.current.detectionEnabled ||
        resolveTabProviderId(id).toLowerCase() !== "codex" ||
        state.pendingFinalErrorKey !== errorKey ||
        state.pendingFinalError?.phase !== "final" ||
        typeof state.pendingFinalErrorTimerId === "number"
      ) { finish(); return; }

      if (tm.hasPendingTerminalOutput(id)) {
        retry(attempt);
        return;
      }

      const snapshot = tm.readTerminalCursorTextSnapshot(id, {
        linesBefore: 256,
        linesAfter: 4,
        maxChars: CODEX_TURN_OUTPUT_MAX_LENGTH,
      });
      const screenText = String(snapshot?.text || "");
      const screenRuntimePhase = detectCodexCliRuntimeStatusText(screenText)?.phase;
      if (hasCodexComposerPrompt(screenText)) {
        const nextStableScreenChecks = screenText === stableScreenText ? stableScreenChecks + 1 : 1;
        if (
          nextStableScreenChecks < CODEX_FINAL_ERROR_SCREEN_CONFIRM_STABLE_CHECKS
        ) {
          retry(attempt, screenText, nextStableScreenChecks);
          return;
        }
        if (isCodexHistoryBrowsingScreen(screenText)) {
          settleCodexIdleWithoutFinalError(id, "history-browsing-screen", errorKey);
          return;
        }
        if (!shouldTrustCodexIdleScreenForCurrentTurn(id, state, screenText)) {
          retry(attempt, screenText, nextStableScreenChecks);
          return;
        }
        if (classifyCodexFinalErrorOnIdleScreen(screenText, state.currentPrompt || "")) {
          confirmCodexPendingFinalErrorFromIdleScreen(id, errorKey, screenText, "xterm-screen");
          return;
        }
        settleCodexIdleWithoutFinalError(id, "idle-screen-without-final-error", errorKey);
        notifyLog(`codexError.pendingFinal.screen.drop tab=${id} turn=${state.turn} kind=${state.pendingFinalError.kind} screen=composer trusted=1 errorVisible=0`);
        return;
      }
      if (screenRuntimePhase === "working" || screenRuntimePhase === "reconnecting") {
        if (isCodexRuntimeStatusAfterError(
          screenText,
          screenRuntimePhase,
          state.pendingFinalError.matchedText,
        )) {
          codexErrorScanByTabRef.current[id] = clearCodexPendingFinalErrorState(state);
          notifyLog(`codexError.pendingFinal.screen.drop tab=${id} turn=${state.turn} kind=${state.pendingFinalError.kind} runtime=${screenRuntimePhase} errorVisible=0`);
          return;
        }
      }

      retry(attempt);
    };

    window.setTimeout(() => inspect(0), CODEX_FINAL_ERROR_SCREEN_CONFIRM_RETRY_MS);
  }

  /**
   * 判断终端状态是否能够证明属于当前发送轮次，防止历史重放把失败状态错误恢复为进行中。
   */
  function shouldTrustCodexRuntimeStatus(
    tabId: string,
    frame: Pick<CodexPtyOutputFrame, "historyReplay" | "synchronized">,
    outputText: string,
    statusText: string,
    runtimeScreenConfirmed = false,
  ): boolean {
    const state = codexErrorScanByTabRef.current[tabId];
    const trusted = shouldTrustCodexRuntimeStatusForCurrentTurn({
      historyReplay: !!frame.historyReplay,
      synchronized: !!frame.synchronized,
      resizeReplayActive: tm.isPtyResizeReplayWindowActive(tabId),
      currentPrompt: state?.currentPrompt || "",
      outputText,
      statusText,
    });
    if (trusted || !runtimeScreenConfirmed || frame.historyReplay
      || tm.isPtyResizeReplayWindowActive(tabId)
      || agentTurnTimerByTabRef.current[tabId]?.status !== "working"
      || hasCodexCurrentTurnBoundary(outputText, state?.currentPrompt || "")) return trusted;
    // 长任务可能已把输入滚出读取范围；只允许真实活动栏更新进行中的计时，不能撤销失败。
    return !!detectCodexCliRuntimeStatusOnScreen(outputText);
  }

  /** 重连候选和局部重画都要核对稳定屏幕；已有重连在恢复后也由此自动纠正。 */
  function scheduleCodexRuntimeScreenCheck(tabId: string): void {
    const initialState = codexErrorScanByTabRef.current[tabId];
    if (!initialState || initialState.pendingRuntimeScreenCheck?.turn === initialState.turn
      || initialState.outputFrameState?.historyReplay || initialState.outputFrameState?.synchronized
      || tm.isPtyResizeReplayWindowActive(tabId)) return;
    const check = { turn: initialState.turn };
    const ptyId = ptyByTabRef.current[tabId];
    const startedAt = agentTurnTimerByTabRef.current[tabId]?.startedAt;
    codexErrorScanByTabRef.current[tabId] = { ...initialState, pendingRuntimeScreenCheck: check };

    /** 结束检查时仅释放自己的标记，不能改变新轮次的检查。 */
    const finish = () => {
      const state = codexErrorScanByTabRef.current[tabId];
      if (state?.pendingRuntimeScreenCheck === check)
        codexErrorScanByTabRef.current[tabId] = { ...state, pendingRuntimeScreenCheck: undefined };
    };

    /** 写入完成且屏幕连续稳定后，复用现有报错链路处理完整画面。 */
    const inspect = (attempt: number, lastScreenText = "", stableChecks = 0) => {
      const state = codexErrorScanByTabRef.current[tabId];
      const timer = agentTurnTimerByTabRef.current[tabId];
      if (!state || state.pendingRuntimeScreenCheck !== check || state.turn !== check.turn
        || !ptyId || ptyByTabRef.current[tabId] !== ptyId || timer?.startedAt !== startedAt
        || (timer.status !== "working" && timer.status !== "failed")
        || !codexErrorHandlingPrefsRef.current.detectionEnabled
        || resolveTabProviderId(tabId).toLowerCase() !== "codex"
        || state.outputFrameState?.historyReplay || state.outputFrameState?.synchronized
        || tm.isPtyResizeReplayWindowActive(tabId)) { finish(); return; }
      const screenText = tm.hasPendingTerminalOutput(tabId) ? "" : String(tm.readTerminalCursorTextSnapshot(tabId, {
        linesBefore: 256, linesAfter: 4, maxChars: CODEX_TURN_OUTPUT_MAX_LENGTH,
      })?.text || "");
      const nextStableChecks = screenText && screenText === lastScreenText ? stableChecks + 1 : 1;
      if (screenText && nextStableChecks >= CODEX_FINAL_ERROR_SCREEN_CONFIRM_STABLE_CHECKS) {
        finish();
        const runtime = detectCodexCliRuntimeStatusOnScreen(screenText);
        if (isCodexHistoryBrowsingScreen(screenText)) return;
        if (!runtime) {
          if (hasCodexComposerPrompt(screenText)) {
            if (classifyCodexFinalErrorOnIdleScreen(screenText, state.currentPrompt || ""))
              processCodexPtyErrorFrame(ptyId, screenText, { text: screenText, synchronized: true, historyReplay: false }, true);
            else if (timer.status === "working") {
              settleCodexIdleWithoutFinalError(tabId, "runtime-screen-without-reconnect");
              clearAgentTurnReconnecting(tabId, "runtime-screen-without-reconnect");
            }
          }
          return;
        }
        const trusted = shouldTrustCodexRuntimeStatus(tabId,
          { historyReplay: false, synchronized: true }, screenText, runtime.statusText || "Reconnecting...", true);
        if (trusted)
          processCodexPtyErrorFrame(ptyId, screenText, { text: screenText, synchronized: true, historyReplay: false }, true);
        return;
      }
      if (attempt < CODEX_FINAL_ERROR_SCREEN_CONFIRM_MAX_CHECKS)
        window.setTimeout(() => inspect(attempt + 1, screenText, nextStableChecks), CODEX_FINAL_ERROR_SCREEN_CONFIRM_RETRY_MS);
      else
        finish();
    };
    window.setTimeout(() => inspect(0), CODEX_FINAL_ERROR_SCREEN_CONFIRM_RETRY_MS);
  }

  /**
   * 处理已识别的 Codex CLI 错误，统一落计时失败、通知用户并按设置安排自动 continue。
   */
  function handleCodexCliErrorDetected(tabId: string, classification: CodexCliErrorClassification, errorKey: string) {
    const id = String(tabId || "").trim();
    if (!id) return;
    const ptyId = ptyByTabRef.current[id];
    if (ptyId) rememberHandledCodexError(ptyId, classification);
    const autoContinue = scheduleCodexAutoContinue(id, classification, errorKey);
    failAgentTurnTimer(id, classification, autoContinue);

    const reason = resolveCodexErrorKindLabel(classification.kind);
    const elapsed = formatElapsedClock(agentTurnTimerByTabRef.current[id]?.elapsedMs || 0);
    const notificationBody = autoContinue
      ? t("terminal:codexErrorNotificationAutoContinue", {
        reason,
        elapsed,
        detail: classification.matchedText,
        seconds: Math.max(0, Math.ceil((autoContinue.scheduledAt - Date.now()) / 1000)),
        attempt: autoContinue.attempt,
        max: autoContinue.maxAttempts,
      }) as string
      : t("terminal:codexErrorNotification", {
        reason,
        elapsed,
        detail: classification.matchedText,
      }) as string;

    const foreground = isAppForeground();
    const activeMatch = activeTabIdRef.current === id;
    if (foreground && activeMatch) {
      autoClearActiveTabIfForeground("codex-error");
    } else {
      const current = pendingCompletionsRef.current;
      applyPending({ ...current, [id]: (current[id] ?? 0) + 1 });
    }
    showCompletionNotification(id, notificationBody);
    if (foreground && activeMatch)
      acknowledgeAgentTurnFailure(id, "visible-final-error");
    notifyLog(`codexError.detected tab=${id} kind=${classification.kind} retryable=${classification.retryable ? "1" : "0"} auto=${autoContinue ? "1" : "0"}`);
  }

  /**
   * 处理 Codex Reconnecting 阶段的错误详情；默认只更新状态，不结束计时、不驱动任务栏错误角标。
   */
  function handleCodexCliReconnectDetected(tabId: string, classification: CodexCliErrorClassification) {
    const id = String(tabId || "").trim();
    if (!id) return;
    const ptyId = ptyByTabRef.current[id];
    if (ptyId) rememberHandledCodexError(ptyId, classification);
    markAgentTurnReconnecting(id, classification);
    if (!codexErrorHandlingPrefsRef.current.notifyReconnectErrors) {
      notifyLog(`codexError.reconnecting tab=${id} kind=${classification.kind} notify=0`);
      return;
    }

    const reason = resolveCodexErrorKindLabel(classification.kind);
    const elapsed = formatElapsedClock(resolveAgentTurnElapsedMs(agentTurnTimerByTabRef.current[id]));
    const notificationBody = t("terminal:codexReconnectNotification", {
      reason,
      elapsed,
      detail: classification.matchedText,
      attempt: classification.reconnectAttempt || "?",
      max: classification.reconnectMaxAttempts || "?",
    }) as string;
    showCompletionNotification(id, notificationBody);
    notifyLog(`codexError.reconnecting tab=${id} kind=${classification.kind} notify=1`);
  }

  /**
   * 当前 xterm 屏幕同时显示最终错误与可输入提示时，以屏幕上的真实错误确认本轮新失败。
   */
  function confirmCodexPendingFinalErrorFromIdleScreen(
    tabId: string,
    errorKey: string,
    screenText: string,
    source: string,
  ): void {
    const id = String(tabId || "").trim();
    if (!id || !errorKey || !screenText) return;
    if (!codexErrorHandlingPrefsRef.current.detectionEnabled) return;
    const state = codexErrorScanByTabRef.current[id];
    const pendingClassification = state?.pendingFinalError;
    const screenClassification = classifyCodexFinalErrorOnIdleScreen(
      screenText,
      state?.currentPrompt || "",
    );
    if (
      !state ||
      state.pendingFinalErrorKey !== errorKey ||
      pendingClassification?.phase !== "final" ||
      typeof state.pendingFinalErrorTimerId === "number" ||
      !screenClassification
    ) return;

    const confirmedErrorKey = buildCodexCliErrorKey(screenClassification);
    const ptyId = ptyByTabRef.current[id];
    const decision = ptyId
      ? resolveCodexReplayDecision(
        id,
        ptyId,
        screenClassification,
        {
          historyReplay: !!state.pendingFinalErrorHistoryReplay,
          synchronized: !!state.pendingFinalErrorSynchronized,
        },
        `${state.pendingFinalErrorOutputText || ""}\n${screenText}`,
        undefined,
        true,
      )
      : "allow";
    if (decision !== "allow") {
      if (shouldTrustCodexIdleScreenForCurrentTurn(id, state, screenText))
        settleCodexIdleWithoutFinalError(id, "idle-final-error-suppressed", errorKey);
      else
        scheduleCodexPendingFinalIdleScreenCheck(id, errorKey);
      notifyLog(`codexError.pendingFinal.screen.suppress tab=${id} turn=${state.turn} kind=${screenClassification.kind} source=${source} decision=${decision}`);
      return;
    }

    const timerState = agentTurnTimerByTabRef.current[id];
    if (!timerState || timerState.status !== "working") {
      codexErrorScanByTabRef.current[id] = clearCodexPendingFinalErrorState(state);
      notifyLog(`codexError.pendingFinal.screen.drop tab=${id} turn=${state.turn} kind=${screenClassification.kind} source=${source} reason=not-working`);
      return;
    }
    codexErrorScanByTabRef.current[id] = {
      ...clearCodexPendingFinalErrorState(state),
      lastFinalErrorKey: confirmedErrorKey,
    };
    clearAgentTurnReconnecting(id, "idle-final-error-screen");
    notifyLog(`codexError.pendingFinal.screen.confirm tab=${id} turn=${state.turn} kind=${screenClassification.kind} candidateKind=${pendingClassification.kind} source=${source}`);
    handleCodexCliErrorDetected(id, screenClassification, confirmedErrorKey);
  }

  /**
   * 重连等待结束后转入稳定屏幕确认，超时本身不能证明当前轮次失败。
   */
  function flushCodexPendingFinalError(tabId: string, errorKey: string, source: string, expectedTurn?: number) {
    const id = String(tabId || "").trim();
    if (!id || !errorKey) return;
    const state = codexErrorScanByTabRef.current[id];
    if (!state || state.pendingFinalErrorKey !== errorKey || !state.pendingFinalError
      || (expectedTurn !== undefined && state.turn !== expectedTurn)) return;
    if (typeof state.pendingFinalErrorTimerId === "number") {
      try { window.clearTimeout(state.pendingFinalErrorTimerId); } catch {}
    }
    if (!codexErrorHandlingPrefsRef.current.detectionEnabled) {
      codexErrorScanByTabRef.current[id] = clearCodexPendingFinalErrorState(state);
      return;
    }
    const timerState = agentTurnTimerByTabRef.current[id];
    if (!timerState || timerState.status !== "working") {
      codexErrorScanByTabRef.current[id] = clearCodexPendingFinalErrorState(state);
      notifyLog(`codexError.pendingFinal.drop tab=${id} source=${source} reason=not-working`);
      return;
    }
    codexErrorScanByTabRef.current[id] = {
      ...state,
      pendingFinalErrorTimerId: undefined,
    };
    notifyLog(`codexError.pendingFinal.screen.schedule tab=${id} source=${source} kind=${state.pendingFinalError.kind}`);
    scheduleCodexPendingFinalIdleScreenCheck(id, errorKey);
  }

  /**
   * 在已有 PTY 输出流上低成本扫描 Codex CLI 错误文本。
   */
  function processCodexPtyErrorFrame(
    ptyId: string,
    chunk: string,
    frame: CodexPtyOutputFrame = {
      text: chunk,
      synchronized: false,
      historyReplay: false,
    },
    runtimeScreenConfirmed = false,
  ) {
    if (!ptyId || typeof chunk !== "string" || chunk.length === 0) return;
    const prefs = codexErrorHandlingPrefsRef.current;
    const tabId = ptyToTabRef.current[ptyId];
    if (!tabId) return;
    const providerId = resolveTabProviderId(tabId).toLowerCase();
    if (providerId !== "codex") return;
    const timerState = agentTurnTimerByTabRef.current[tabId];
    if (!timerState || (timerState.status !== "working" && timerState.status !== "failed")) return;

    const cleanedChunk = stripAnsiForCodexErrorScan(chunk);
    if (!cleanedChunk) return;
    const previousState = codexErrorScanByTabRef.current[tabId] || createCodexErrorScanState();
    let previous: CodexErrorScanState = {
      ...previousState,
      turnOutputText: appendCodexTurnOutput(previousState.turnOutputText, cleanedChunk),
      pendingFinalErrorOutputText: previousState.pendingFinalError
        ? appendCodexTurnOutput(previousState.pendingFinalErrorOutputText, cleanedChunk)
        : previousState.pendingFinalErrorOutputText,
    };
    codexErrorScanByTabRef.current[tabId] = previous;
    const completionProbe = codexTurnCompletionProbeByTabRef.current[tabId];
    if (completionProbe && completionProbe.startedAt === timerState.startedAt) {
      completionProbe.probe = observeCodexTurnCompletionBoundary(
        completionProbe.probe,
        previous.turnOutputText || "",
        previous.currentPrompt || "",
        frame.historyReplay || tm.isPtyResizeReplayWindowActive(tabId),
      );
    }
    if (!prefs.detectionEnabled) return;
    const frameIsSnapshot = !!frame.synchronized;
    const replayOutputText = frameIsSnapshot
      ? cleanedChunk
      : `${previous.buffer || ""}${cleanedChunk}`.slice(-CODEX_ERROR_SCAN_MAX_BUFFER_LENGTH);
    const now = Date.now();
    const chunkRuntimeStatus = detectCodexCliRuntimeStatusText(chunk);
    const runtimeStatusTrusted = chunkRuntimeStatus?.phase === "working"
      ? shouldTrustCodexRuntimeStatus(tabId, frame, replayOutputText, chunkRuntimeStatus.statusText || "Working", runtimeScreenConfirmed)
      : chunkRuntimeStatus?.phase === "reconnecting"
        ? shouldTrustCodexRuntimeStatus(tabId, frame, replayOutputText, "Reconnecting...", runtimeScreenConfirmed)
        : true;
    if (!runtimeScreenConfirmed
      && (chunkRuntimeStatus?.phase === "reconnecting" || (chunkRuntimeStatus && !runtimeStatusTrusted)
        || timerState.reconnectAttempt || timerState.reconnectErrorKind || timerState.reconnectErrorMessage)
      && !frame.historyReplay
      && !tm.isPtyResizeReplayWindowActive(tabId)) {
      scheduleCodexRuntimeScreenCheck(tabId);
      previous = codexErrorScanByTabRef.current[tabId];
    }
    // 字节片段可能只是旧标题，只有本轮稳定屏幕才能进入或推进重连状态。
    if (chunkRuntimeStatus?.phase === "reconnecting" && !runtimeScreenConfirmed) {
      codexErrorScanByTabRef.current[tabId] = { ...previous, buffer: replayOutputText };
      return;
    }
    if (timerState.status === "failed") {
      if (chunkRuntimeStatus?.phase === "working") {
        if (!runtimeStatusTrusted) return;
        restoreFailedAgentTurnToWorking(tabId, "pty-runtime-status");
        const restoredScanState = codexErrorScanByTabRef.current[tabId] || previous;
        if (typeof restoredScanState.pendingFinalErrorTimerId === "number") {
          try { window.clearTimeout(restoredScanState.pendingFinalErrorTimerId); } catch {}
        }
        codexErrorScanByTabRef.current[tabId] = {
          ...restoredScanState,
          buffer: cleanedChunk.slice(-CODEX_ERROR_SCAN_MAX_BUFFER_LENGTH),
          lastReconnectErrorKey: undefined,
          lastFinalErrorKey: undefined,
          lastReconnectStatusAt: undefined,
          pendingErrorKey: undefined,
          pendingErrorKind: undefined,
          autoContinueTimerId: undefined,
          pendingFinalErrorKey: undefined,
          pendingFinalErrorKind: undefined,
          pendingFinalError: undefined,
          pendingFinalErrorAt: undefined,
          pendingFinalErrorTimerId: undefined,
          pendingFinalErrorHistoryReplay: undefined,
          pendingFinalErrorSynchronized: undefined,
          pendingFinalErrorOutputText: undefined,
        };
        notifyLog(`codexError.failed.working tab=${tabId}`);
        return;
      }
      if (chunkRuntimeStatus?.phase !== "reconnecting") return;
      const nextBuffer = `${frameIsSnapshot ? "" : previous.buffer || ""}${cleanedChunk}`.slice(-CODEX_ERROR_SCAN_MAX_BUFFER_LENGTH);
      const reconnectOutputText = frameIsSnapshot ? cleanedChunk : nextBuffer;
      if (!runtimeStatusTrusted) return;
      const reconnectClassification = classifyCodexCliErrorText(`${cleanedChunk}\n${timerState.errorMessage || ""}`) || {
        kind: timerState.errorKind || previous.pendingErrorKind || previous.pendingFinalErrorKind || "unknownHttp",
        severity: "temporary" as const,
        retryable: true,
        matchedText: timerState.errorMessage || "Reconnecting",
        phase: "reconnecting" as const,
        reconnectAttempt: chunkRuntimeStatus.reconnectAttempt,
        reconnectMaxAttempts: chunkRuntimeStatus.reconnectMaxAttempts,
      };
      const normalizedReconnectClassification: CodexCliErrorClassification = {
        ...reconnectClassification,
        phase: "reconnecting",
        reconnectAttempt: reconnectClassification.reconnectAttempt || chunkRuntimeStatus.reconnectAttempt,
        reconnectMaxAttempts: reconnectClassification.reconnectMaxAttempts || chunkRuntimeStatus.reconnectMaxAttempts,
      };
      const reconnectErrorKey = buildCodexCliErrorKey(normalizedReconnectClassification);
      const replayDecision = resolveCodexReplayDecision(
        tabId,
        ptyId,
        normalizedReconnectClassification,
        frame,
        reconnectOutputText,
        chunkRuntimeStatus.phase,
      );
      if (replayDecision !== "allow") {
        if (typeof previous.pendingFinalErrorTimerId === "number") {
          try { window.clearTimeout(previous.pendingFinalErrorTimerId); } catch {}
        }
        codexErrorScanByTabRef.current[tabId] = {
          ...previous,
          buffer: nextBuffer,
          pendingErrorKey: undefined,
          pendingErrorKind: undefined,
          autoContinueTimerId: undefined,
          pendingFinalErrorKey: undefined,
          pendingFinalErrorKind: undefined,
          pendingFinalError: undefined,
          pendingFinalErrorAt: undefined,
          pendingFinalErrorTimerId: undefined,
          pendingFinalErrorHistoryReplay: undefined,
          pendingFinalErrorSynchronized: undefined,
          pendingFinalErrorOutputText: undefined,
        };
        notifyLog(`codexError.failed.reconnecting.suppress tab=${tabId} kind=${normalizedReconnectClassification.kind} decision=${replayDecision}`);
        return;
      }
      restoreFailedAgentTurnToReconnecting(tabId, normalizedReconnectClassification, "pty-runtime-status");
      const restoredScanState = codexErrorScanByTabRef.current[tabId] || previous;
      if (typeof restoredScanState.pendingFinalErrorTimerId === "number") {
        try { window.clearTimeout(restoredScanState.pendingFinalErrorTimerId); } catch {}
      }
      codexErrorScanByTabRef.current[tabId] = {
        ...restoredScanState,
        buffer: nextBuffer,
        lastReconnectErrorKey: reconnectErrorKey,
        lastReconnectStatusAt: now,
        pendingErrorKey: undefined,
        pendingErrorKind: undefined,
        autoContinueTimerId: undefined,
        pendingFinalErrorKey: undefined,
        pendingFinalErrorKind: undefined,
        pendingFinalError: undefined,
        pendingFinalErrorAt: undefined,
        pendingFinalErrorTimerId: undefined,
        pendingFinalErrorHistoryReplay: undefined,
        pendingFinalErrorSynchronized: undefined,
        pendingFinalErrorOutputText: undefined,
      };
      if (previous.lastReconnectErrorKey !== reconnectErrorKey)
        handleCodexCliReconnectDetected(tabId, normalizedReconnectClassification);
      notifyLog(`codexError.failed.reconnecting tab=${tabId} kind=${normalizedReconnectClassification.kind}`);
      return;
    }
    if (runtimeStatusTrusted && chunkRuntimeStatus?.phase === "working" && typeof previous.pendingFinalErrorTimerId === "number") {
      try { window.clearTimeout(previous.pendingFinalErrorTimerId); } catch {}
      notifyLog(`codexError.pendingFinal.clear tab=${tabId} source=working-output`);
    }
    const baseScanState: CodexErrorScanState = runtimeStatusTrusted && chunkRuntimeStatus?.phase === "working"
      ? {
        ...previous,
        buffer: "",
        lastReconnectErrorKey: undefined,
        lastReconnectStatusAt: undefined,
        pendingFinalErrorKey: undefined,
        pendingFinalErrorKind: undefined,
        pendingFinalError: undefined,
        pendingFinalErrorAt: undefined,
        pendingFinalErrorTimerId: undefined,
        pendingFinalErrorHistoryReplay: undefined,
        pendingFinalErrorSynchronized: undefined,
        pendingFinalErrorOutputText: undefined,
      }
      : previous;
    const nextBuffer = `${frameIsSnapshot ? "" : baseScanState.buffer || ""}${cleanedChunk}`.slice(-CODEX_ERROR_SCAN_MAX_BUFFER_LENGTH);
    const classificationOutputText = frameIsSnapshot ? cleanedChunk : nextBuffer;
    const latestScanState: CodexErrorScanState = runtimeStatusTrusted && chunkRuntimeStatus?.phase === "reconnecting"
      ? { ...baseScanState, lastReconnectStatusAt: now }
      : baseScanState;
    if (runtimeStatusTrusted && chunkRuntimeStatus?.phase === "working")
      clearAgentTurnReconnecting(tabId, "working-output");
    if (
      runtimeStatusTrusted &&
      chunkRuntimeStatus?.phase === "reconnecting" &&
      previous.pendingFinalError &&
      previous.pendingFinalErrorKey &&
      typeof previous.pendingFinalErrorTimerId === "number"
    ) {
      const pendingAgeMs = Math.max(0, now - Number(previous.pendingFinalErrorAt || now));
      if (pendingAgeMs <= CODEX_RECONNECT_AFTER_ERROR_GRACE_MS) {
        const reconnectClassification: CodexCliErrorClassification = {
          ...previous.pendingFinalError,
          phase: "reconnecting",
          reconnectAttempt: chunkRuntimeStatus.reconnectAttempt,
          reconnectMaxAttempts: chunkRuntimeStatus.reconnectMaxAttempts,
        };
        const reconnectErrorKey = buildCodexCliErrorKey(reconnectClassification);
        const replayDecision = resolveCodexReplayDecision(
          tabId,
          ptyId,
          reconnectClassification,
          frame,
          classificationOutputText,
          chunkRuntimeStatus.phase,
        );
        if (replayDecision !== "allow") {
          if (replayDecision === "update-reconnect") markAgentTurnReconnecting(tabId, reconnectClassification);
          if (typeof previous.pendingFinalErrorTimerId === "number") {
            try { window.clearTimeout(previous.pendingFinalErrorTimerId); } catch {}
          }
          codexErrorScanByTabRef.current[tabId] = {
            ...latestScanState,
            buffer: nextBuffer,
            pendingFinalErrorKey: undefined,
            pendingFinalErrorKind: undefined,
            pendingFinalError: undefined,
            pendingFinalErrorAt: undefined,
            pendingFinalErrorTimerId: undefined,
            pendingFinalErrorHistoryReplay: undefined,
            pendingFinalErrorSynchronized: undefined,
            pendingFinalErrorOutputText: undefined,
          };
          notifyLog(`codexError.pendingFinal.reconnecting.suppress tab=${tabId} kind=${reconnectClassification.kind} decision=${replayDecision}`);
          return;
        }
        if (typeof previous.pendingFinalErrorTimerId === "number") {
          try { window.clearTimeout(previous.pendingFinalErrorTimerId); } catch {}
        }
        codexErrorScanByTabRef.current[tabId] = {
          ...latestScanState,
          buffer: nextBuffer,
          pendingFinalErrorKey: undefined,
          pendingFinalErrorKind: undefined,
          pendingFinalError: undefined,
          pendingFinalErrorAt: undefined,
          pendingFinalErrorTimerId: undefined,
          pendingFinalErrorHistoryReplay: undefined,
          pendingFinalErrorSynchronized: undefined,
          pendingFinalErrorOutputText: undefined,
          lastReconnectErrorKey: reconnectErrorKey,
        };
        if (previous.lastReconnectErrorKey !== reconnectErrorKey)
          handleCodexCliReconnectDetected(tabId, reconnectClassification);
        notifyLog(`codexError.pendingFinal.reconnecting tab=${tabId} kind=${reconnectClassification.kind} ageMs=${pendingAgeMs}`);
        return;
      }
    }
    const chunkClassification = classifyCodexCliErrorText(cleanedChunk);
    const bufferClassification = classifyCodexCliErrorText(nextBuffer);
    const classificationRuntimePhase = detectCodexCliRuntimeStatusText(classificationOutputText)?.phase;
    const detectedClassification = chunkClassification?.phase === "final"
      ? chunkClassification
      : bufferClassification;
    const classification = detectedClassification?.phase === "reconnecting" && chunkRuntimeStatus?.phase === "reconnecting"
      ? { ...detectedClassification, reconnectAttempt: chunkRuntimeStatus.reconnectAttempt, reconnectMaxAttempts: chunkRuntimeStatus.reconnectMaxAttempts }
      : detectedClassification;
    if (!classification) {
      codexErrorScanByTabRef.current[tabId] = {
        ...latestScanState,
        buffer: nextBuffer,
      };
      if (runtimeScreenConfirmed && runtimeStatusTrusted && chunkRuntimeStatus?.phase === "reconnecting"
        && timerState.reconnectErrorKind)
        markAgentTurnReconnecting(tabId, {
          kind: timerState.reconnectErrorKind,
          severity: "temporary",
          retryable: isCodexCliErrorAutoRetryable(timerState.reconnectErrorKind),
          matchedText: timerState.reconnectErrorMessage || "Reconnecting...",
          phase: "reconnecting",
          reconnectAttempt: chunkRuntimeStatus.reconnectAttempt,
          reconnectMaxAttempts: chunkRuntimeStatus.reconnectMaxAttempts,
        });
      return;
    }

    if (classification.phase === "reconnecting"
      && (!runtimeScreenConfirmed || !runtimeStatusTrusted || chunkRuntimeStatus?.phase !== "reconnecting")) {
      codexErrorScanByTabRef.current[tabId] = { ...latestScanState, buffer: nextBuffer };
      if (!runtimeScreenConfirmed && !frame.historyReplay && !tm.isPtyResizeReplayWindowActive(tabId))
        scheduleCodexRuntimeScreenCheck(tabId);
      return;
    }

    const errorKey = buildCodexCliErrorKey(classification);
    const replayDecision = resolveCodexReplayDecision(
      tabId,
      ptyId,
      classification,
      frame,
      classificationOutputText,
      classificationRuntimePhase,
    );
    if (replayDecision === "suppress" || replayDecision === "update-reconnect") {
      if (replayDecision === "update-reconnect" && runtimeStatusTrusted)
        markAgentTurnReconnecting(tabId, classification);
      if (typeof previous.pendingFinalErrorTimerId === "number") {
        try { window.clearTimeout(previous.pendingFinalErrorTimerId); } catch {}
      }
      codexErrorScanByTabRef.current[tabId] = {
        ...latestScanState,
        buffer: nextBuffer,
        pendingFinalErrorKey: undefined,
        pendingFinalErrorKind: undefined,
        pendingFinalError: undefined,
        pendingFinalErrorAt: undefined,
        pendingFinalErrorTimerId: undefined,
        pendingFinalErrorHistoryReplay: undefined,
        pendingFinalErrorSynchronized: undefined,
        pendingFinalErrorOutputText: undefined,
      };
      notifyLog(`codexError.replay.suppressed-state tab=${tabId} kind=${classification.kind} phase=${classification.phase}`);
      return;
    }
    if (replayDecision === "await-idle") {
      const delayForReconnect = shouldDelayCodexCliFinalErrorForReconnect(classification);
      const isNewCandidate = previous.pendingFinalErrorKey !== errorKey;
      let pendingFinalErrorTimerId = previous.pendingFinalErrorTimerId;
      if ((isNewCandidate || !delayForReconnect) && typeof pendingFinalErrorTimerId === "number") {
        try { window.clearTimeout(previous.pendingFinalErrorTimerId); } catch {}
        pendingFinalErrorTimerId = undefined;
      }
      if (isNewCandidate && delayForReconnect) {
        pendingFinalErrorTimerId = window.setTimeout(() => {
          flushCodexPendingFinalError(tabId, errorKey, "reconnect-grace-timeout", latestScanState.turn);
        }, CODEX_RECONNECT_AFTER_ERROR_GRACE_MS);
        notifyLog(`codexError.pendingFinal.schedule tab=${tabId} kind=${classification.kind} graceMs=${CODEX_RECONNECT_AFTER_ERROR_GRACE_MS}`);
      }
      codexErrorScanByTabRef.current[tabId] = {
        ...latestScanState,
        buffer: nextBuffer,
        pendingFinalErrorKey: errorKey,
        pendingFinalErrorKind: classification.kind,
        pendingFinalError: classification,
        pendingFinalErrorAt: previous.pendingFinalErrorKey === errorKey
          ? previous.pendingFinalErrorAt
          : now,
        pendingFinalErrorTimerId,
        pendingFinalScreenCheck: isNewCandidate ? undefined : previous.pendingFinalScreenCheck,
        pendingFinalErrorHistoryReplay: previous.pendingFinalErrorKey === errorKey
          ? !!previous.pendingFinalErrorHistoryReplay || frame.historyReplay
          : frame.historyReplay,
        pendingFinalErrorSynchronized: previous.pendingFinalErrorKey === errorKey
          ? !!previous.pendingFinalErrorSynchronized || frame.synchronized
          : frame.synchronized,
        pendingFinalErrorOutputText: previous.pendingFinalErrorKey === errorKey
          ? previous.pendingFinalErrorOutputText || classificationOutputText
          : classificationOutputText,
      };
      if (typeof pendingFinalErrorTimerId !== "number")
        scheduleCodexPendingFinalIdleScreenCheck(tabId, errorKey);
      return;
    }
    if (classification.phase === "reconnecting") {
      if (typeof previous.pendingFinalErrorTimerId === "number") {
        try { window.clearTimeout(previous.pendingFinalErrorTimerId); } catch {}
      }
      codexErrorScanByTabRef.current[tabId] = {
        ...latestScanState,
        buffer: nextBuffer,
        lastReconnectErrorKey: errorKey,
        pendingFinalErrorKey: undefined,
        pendingFinalErrorKind: undefined,
        pendingFinalError: undefined,
        pendingFinalErrorAt: undefined,
        pendingFinalErrorTimerId: undefined,
        pendingFinalErrorHistoryReplay: undefined,
        pendingFinalErrorSynchronized: undefined,
        pendingFinalErrorOutputText: undefined,
      };
      if (previous.lastReconnectErrorKey === errorKey) return;
      handleCodexCliReconnectDetected(tabId, classification);
      return;
    }
  }

  /**
   * 先按 Codex 同步更新边界聚合 PTY 数据，再把完整帧交给错误状态机。
   */
  function processCodexPtyErrorChunk(ptyId: string, chunk: string): void {
    if (!ptyId || typeof chunk !== "string" || chunk.length === 0) return;
    const tabId = ptyToTabRef.current[ptyId];
    if (!tabId) return;
    const previous = codexErrorScanByTabRef.current[tabId] || createCodexErrorScanState();
    const consumed = consumeCodexPtyOutputChunk(previous.outputFrameState, chunk);
    codexErrorScanByTabRef.current[tabId] = {
      ...previous,
      outputFrameState: consumed.state,
    };
    for (const frame of consumed.frames) {
      const stateBeforeFrame = codexErrorScanByTabRef.current[tabId] || previous;
      const boundaryOutputText = frame.synchronized
        ? frame.text
        : `${stateBeforeFrame.buffer || ""}${frame.text}`.slice(-CODEX_ERROR_SCAN_MAX_BUFFER_LENGTH);
      processCodexPtyErrorFrame(ptyId, frame.text, frame);
      const stateAfterFrame = codexErrorScanByTabRef.current[tabId];
      if (
        frame.historyReplay &&
        !frame.synchronized &&
        stateAfterFrame &&
        hasCodexCurrentTurnBoundary(boundaryOutputText, stateAfterFrame.currentPrompt || "")
      ) {
        codexErrorScanByTabRef.current[tabId] = {
          ...stateAfterFrame,
          outputFrameState: completeCodexPtyHistoryReplay(stateAfterFrame.outputFrameState),
        };
      }
    }
  }

  /** 记录当前 Claude 标签的真实新输出，窗口回放不能触发自动续计时。 */
  function processClaudePtyActivity(ptyId: string, chunk: string): void {
    const tabId = ptyToTabRef.current[ptyId];
    if (!tabId || !chunk || resolveTabProviderId(tabId).toLowerCase() !== "claude"
      || tm.isPtyResizeReplayWindowActive(tabId)) return;
    claudeFreshOutputByTabRef.current[tabId] = true;
  }

  function processPtyNotificationChunk(ptyId: string, chunk: string) {
    if (!ptyId || typeof chunk !== 'string' || chunk.length === 0) return;
    const hasOsc = chunk.includes(OSC_NOTIFICATION_PREFIX);
    if (hasOsc || chunk.includes('\u001b')) {
      const snippet = chunk.replace(/\s+/g, ' ').slice(0, 120);
      notifyLog(`ptyChunk pty=${ptyId} len=${chunk.length} hasOSC=${hasOsc} snippet="${snippet}"`);
    }

    // 获取或初始化缓冲区，关键防护：确保总是有有效的字符串
    const existingBuffer = ptyNotificationBuffersRef.current[ptyId];
    if (typeof existingBuffer !== 'string' && existingBuffer !== undefined) {
      console.warn(`[Notification] Invalid buffer type for pty=${ptyId}, resetting`);
      notifyLog(`WARN: Invalid buffer type pty=${ptyId} type=${typeof existingBuffer}`);
      ptyNotificationBuffersRef.current[ptyId] = '';
    }
    let buffer = (ptyNotificationBuffersRef.current[ptyId] || '') + chunk;

    // 增强诊断：记录缓冲区状态，特别是在检测到 OSC 前缀时
    const hadOscBefore = existingBuffer && existingBuffer.includes(OSC_NOTIFICATION_PREFIX);
    if (hasOsc || hadOscBefore) {
      notifyLog(`buffer state pty=${ptyId} before=${existingBuffer?.length || 0} after=${buffer.length} hadOsc=${hadOscBefore} newOsc=${hasOsc}`);
    }

    // 防护：检测异常超长的缓冲区（在处理之前），可能表明 OSC 序列长时间未完成
    if (buffer.length > MAX_OSC_BUFFER_LENGTH * 2) {
      const oscIdx = buffer.lastIndexOf(OSC_NOTIFICATION_PREFIX);
      if (oscIdx >= 0) {
        const pendingLen = buffer.length - oscIdx;
        notifyLog(`WARN: Extremely long buffer pty=${ptyId} total=${buffer.length} pendingOSC=${pendingLen}`);
        console.warn(`[Notification] Potential stuck OSC sequence pty=${ptyId} bufferLen=${buffer.length} pendingLen=${pendingLen}`);
      }
    }

    let processedCount = 0;
    while (true) {
      const start = buffer.indexOf(OSC_NOTIFICATION_PREFIX);
      if (start < 0) break;
      if (start > 0) {
        notifyLog(`OSC prefix found at offset=${start}, trimming pty=${ptyId}`);
        buffer = buffer.slice(start);
      }
      const payload = buffer.slice(OSC_NOTIFICATION_PREFIX.length);
      const belIndex = payload.indexOf(OSC_TERMINATOR_BEL);
      const stIndex = payload.indexOf(OSC_TERMINATOR_ST);
      let terminatorIndex = -1;
      let terminatorLength = 1;
      if (belIndex >= 0 && (stIndex < 0 || belIndex < stIndex)) {
        terminatorIndex = belIndex;
        terminatorLength = 1;
      } else if (stIndex >= 0) {
        terminatorIndex = stIndex;
        terminatorLength = OSC_TERMINATOR_ST.length;
      }
      if (terminatorIndex < 0) {
        // OSC 前缀存在但终止符未到达，记录诊断信息（但只在缓冲区较大时记录，避免日志泛滥）
        if (buffer.length > 1024) {
          notifyLog(`OSC incomplete pty=${ptyId} bufferLen=${buffer.length} payloadLen=${payload.length}`);
        }
        break;
      }
      const message = payload.slice(0, terminatorIndex);
      buffer = payload.slice(terminatorIndex + terminatorLength);
      processedCount++;

      const tabId = ptyToTabRef.current[ptyId];
      if (tabId && isAgentAttentionMessage(message)) {
        handleAgentAttention(tabId, message);
        continue;
      }
      const isCompletion = isAgentCompletionMessage(message);
      if (tabId && isCompletion) {
        const activeMatch = activeTabIdRef.current === tabId;
        const providerId = resolveTabProviderId(tabId);
        notifyLog(`processPtyNotificationChunk hit tab=${tabId} provider=${providerId || "unknown"} active=${activeMatch ? '1' : '0'} message="${message.slice(0, 80)}"`);
        if (shouldDelayOscCompletionForExternalFallback(providerId))
          armPendingOscCompletion(tabId, message);
        else
          handleAgentCompletion(tabId, message, "osc");
      } else if (tabId) {
        notifyLog(`processPtyNotificationChunk ignore tab=${tabId} isCompletion=${isCompletion} message="${message.slice(0, 80)}"`);
      } else {
        // 增强日志：记录映射丢失的情况，便于诊断
        notifyLog(`processPtyNotificationChunk ignoreNoTab pty=${ptyId} isCompletion=${isCompletion} message="${message.slice(0, 80)}" hasMapping=${!!ptyToTabRef.current[ptyId]}`);
        if (!ptyToTabRef.current[ptyId]) {
          console.warn('[Notification] Lost pty-to-tab mapping for notification', { ptyId, messagePreview: message.slice(0, 80) });
        }
      }
    }

    if (processedCount > 0) {
      notifyLog(`processed ${processedCount} OSC sequence(s) pty=${ptyId} remainingBuffer=${buffer.length}`);
    }

    // 软限制警告：在达到硬限制之前提前发现潜在问题
    if (buffer.length > OSC_BUFFER_SOFT_LIMIT && buffer.length <= MAX_OSC_BUFFER_LENGTH) {
      const oscIdx = buffer.lastIndexOf(OSC_NOTIFICATION_PREFIX);
      if (oscIdx >= 0) {
        const pendingLen = buffer.length - oscIdx;
        notifyLog(`SOFT LIMIT: Buffer approaching max pty=${ptyId} len=${buffer.length} limit=${MAX_OSC_BUFFER_LENGTH} pendingOSC=${pendingLen}`);
      } else if (buffer.length > OSC_BUFFER_SOFT_LIMIT * 1.2) {
        // 如果缓冲区较大但没有 OSC 前缀，也记录（可能是异常情况）
        notifyLog(`SOFT LIMIT: Large buffer without OSC pty=${ptyId} len=${buffer.length}`);
      }
    }

    // 专用缓冲裁剪：限制内存占用，同时保留 OSC 起始片段，防止分片导致的通知丢失
    if (buffer.length > MAX_OSC_BUFFER_LENGTH) {
      // 在裁剪前记录完整状态，帮助诊断
      const preCheck = {
        hasPrefix: buffer.includes(OSC_NOTIFICATION_PREFIX),
        lastPrefixIdx: buffer.lastIndexOf(OSC_NOTIFICATION_PREFIX),
        length: buffer.length,
      };
      notifyLog(`buffer trim START pty=${ptyId} len=${preCheck.length} hasPrefix=${preCheck.hasPrefix} lastIdx=${preCheck.lastPrefixIdx}`);

      const { buffer: reducedBuffer, reason, trimmedBytes, partialPrefixLength } = trimOscBuffer(buffer, {
        prefix: OSC_NOTIFICATION_PREFIX,
        maxLength: MAX_OSC_BUFFER_LENGTH,
        tailWindow: OSC_TAIL_WINDOW,
      });

      if (trimmedBytes > 0) {
        const postCheck = {
          hasPrefix: reducedBuffer.includes(OSC_NOTIFICATION_PREFIX),
          lastPrefixIdx: reducedBuffer.lastIndexOf(OSC_NOTIFICATION_PREFIX),
          length: reducedBuffer.length,
        };
        if (reason === "from-prefix") {
          notifyLog(`buffer trimmed from OSC start, trimmed=${trimmedBytes} keep=${reducedBuffer.length} prefixPreserved=${postCheck.hasPrefix}`);
        } else if (reason === "partial-prefix") {
          notifyLog(`buffer trimmed, preserved partial OSC prefix length=${partialPrefixLength} trimmed=${trimmedBytes} keep=${reducedBuffer.length}`);
        } else if (reason === "tail") {
          notifyLog(`buffer trimmed to tail window, trimmed=${trimmedBytes} keep=${reducedBuffer.length}`);
          // 特别警告：如果裁剪前有前缀但裁剪后没有，说明可能丢失了 OSC 序列
          if (preCheck.hasPrefix && !postCheck.hasPrefix) {
            console.warn(`[Notification] OSC prefix lost during tail trimming pty=${ptyId} before=${preCheck.length} after=${postCheck.length}`);
            notifyLog(`CRITICAL: OSC prefix lost in tail trim pty=${ptyId} beforeLen=${preCheck.length} beforeIdx=${preCheck.lastPrefixIdx}`);
          }
        }
      }
      buffer = reducedBuffer;
    }
    ptyNotificationBuffersRef.current[ptyId] = buffer;
  }

  /**
   * 解除 PTY 输出监听；仅在会话确定关闭时清除其错误回放历史。
   */
  function unregisterPtyListener(
    ptyId: string | undefined | null,
    options?: { forgetCodexErrorHistory?: boolean; clearFrameState?: boolean },
  ): void {
    if (!ptyId) return;
    const tabId = ptyToTabRef.current[ptyId];
    const off = ptyListenersRef.current[ptyId];
    if (typeof off === 'function') {
      try { off(); } catch {}
    }
    delete ptyListenersRef.current[ptyId];
    delete ptyNotificationBuffersRef.current[ptyId];
    if (tabId) {
      resetCodexErrorScanForTab(tabId, "pty-unregister", {
        keepAttempts: true,
        clearFrameState: options?.clearFrameState !== false,
      });
    }
    if (options?.forgetCodexErrorHistory)
      delete codexHandledErrorKeysByPtyRef.current[ptyId];
    delete ptyToTabRef.current[ptyId];
    notifyLog(`unregisterPtyListener pty=${ptyId}`);
  }

  function registerPtyForTab(tabId: string, ptyId: string | undefined) {
    if (!ptyId) return;
    const previousTab = ptyToTabRef.current[ptyId];
    const previousListener = ptyListenersRef.current[ptyId];
    const existingBuffer = ptyNotificationBuffersRef.current[ptyId];

    if (previousTab === tabId && typeof previousListener === 'function') {
      notifyLog(`registerPtyForTab reuse tab=${tabId} pty=${ptyId} bufferLen=${existingBuffer?.length || 0}`);
      return;
    }

    notifyLog(`registerPtyForTab BEGIN tab=${tabId} pty=${ptyId} prevTab=${previousTab || 'none'} bufferLen=${existingBuffer?.length || 0}`);

    const shouldResetBuffer = !!previousTab && previousTab !== tabId;

    // 关键诊断：在重置缓冲区前，检查是否有未完成的 OSC 序列
    if (shouldResetBuffer && existingBuffer && existingBuffer.length > 0) {
      const hasOscPrefix = existingBuffer.includes(OSC_NOTIFICATION_PREFIX);
      if (hasOscPrefix) {
        const oscIdx = existingBuffer.lastIndexOf(OSC_NOTIFICATION_PREFIX);
        const pendingLen = existingBuffer.length - oscIdx;
        notifyLog(`WARN: Resetting buffer with pending OSC pty=${ptyId} prevTab=${previousTab} newTab=${tabId} bufferLen=${existingBuffer.length} pendingOSC=${pendingLen}`);
        console.warn(`[Notification] Discarding buffer with OSC sequence during tab reassignment pty=${ptyId} pendingLen=${pendingLen}`);
      } else {
        notifyLog(`Resetting buffer (no OSC) pty=${ptyId} prevTab=${previousTab} newTab=${tabId} bufferLen=${existingBuffer.length}`);
      }
    }

    // 关键：先更新映射，确保此后到达的流量具备正确归属
    ptyToTabRef.current[ptyId] = tabId;
    notifyLog(`registerPtyForTab mapping set tab=${tabId} pty=${ptyId}`);

    let off: (() => void) | undefined;
    try {
      off = window.host.pty.onData(ptyId, (data) => {
        try { processCodexPtyErrorChunk(ptyId, data); } catch (err) { console.warn('processCodexPtyErrorChunk failed', err); }
        processClaudePtyActivity(ptyId, data);
        try { processPtyNotificationChunk(ptyId, data); } catch (err) { console.warn('processPtyNotificationChunk failed', err); }
      });
    } catch (err) {
      console.warn('registerPtyForTab failed', err);
      notifyLog(`registerPtyForTab ERROR: ${String((err as any)?.message || err)} pty=${ptyId}`);
      // 回滚映射
      if (previousTab && previousTab !== tabId) {
        ptyToTabRef.current[ptyId] = previousTab;
      } else if (!previousTab) {
        delete ptyToTabRef.current[ptyId];
      }
      return;
    }

    if (typeof off === 'function') {
      ptyListenersRef.current[ptyId] = off;
      notifyLog(`registerPtyForTab SUCCESS tab=${tabId} pty=${ptyId} listener=${typeof off}`);
    } else {
      console.warn('registerPtyForTab: onData did not return a function', ptyId);
      notifyLog(`registerPtyForTab WARNING: onData returned non-function pty=${ptyId} type=${typeof off}`);
    }

    if (typeof previousListener === 'function') {
      try {
        previousListener();
        notifyLog(`registerPtyForTab unregistered old listener pty=${ptyId}`);
      } catch (err) {
        notifyLog(`registerPtyForTab failed to unregister old listener pty=${ptyId} error=${String(err)}`);
      }
    }

    // 只在确实需要重置时才删除缓冲区，并记录详细信息
    if (shouldResetBuffer) {
      delete ptyNotificationBuffersRef.current[ptyId];
      if (previousTab) resetCodexErrorScanForTab(previousTab, "pty-reassign", { clearFrameState: true, keepAttempts: true });
      resetCodexErrorScanForTab(tabId, "pty-reassign-target", { clearFrameState: true, keepAttempts: true });
      notifyLog(`registerPtyForTab buffer reset pty=${ptyId}`);
    } else if (existingBuffer && existingBuffer.length > 0) {
      // 不需要重置但有缓冲区内容，记录以便跟踪
      notifyLog(`registerPtyForTab keeping existing buffer pty=${ptyId} len=${existingBuffer.length}`);
    }
  }

  // History panel data (fixed sidebar)
  const [historyBrowsePage, setHistoryBrowsePage] = useState<HistoryBrowsePage>({ sessions: [] });
  const { sessions: historySessions, nextCursor: historyNextCursor, summaryPending: historySummaryPending } = historyBrowsePage;
  const historyBrowsePageRef = useRef(historyBrowsePage);
  useLayoutEffect(() => { historyBrowsePageRef.current = historyBrowsePage; }, [historyBrowsePage]);
  /** 详情绑定和删除只修改会话，不移动分页边界。 */
  const setHistorySessions = useCallback((update: (sessions: HistorySession[]) => HistorySession[]) => {
    setHistoryBrowsePage((page) => {
      const sessions = update(page.sessions);
      return sessions === page.sessions ? page : { ...page, sessions };
    });
  }, []);
  const historySessionsRef = useRef<HistorySession[]>(historySessions);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyLoadMoreFailed, setHistoryLoadMoreFailed] = useState(false);
  const historyPageRequestRef = useRef(0);
  const historyRefreshingRef = useRef(false);
  const historyHasMore = !!historyNextCursor;
  const historyPageChangesRef = useRef<{ scopeKey: string; items: HistoryIndexChanges } | null>(null);
  const historyBodyFilesRef = useRef<Map<string, string> | null>(null);
  const historyRemovalRevisionRef = useRef(0);
  const historyLoadingMoreRef = useRef<boolean>(false);
  useEffect(() => { historyLoadingMoreRef.current = historyLoadingMore; }, [historyLoadingMore]);
  const rememberedHistoryTabId = activeTabByProject[selectedProjectId];
  const selectedProjectTabsForHistory = tabs;
  const historySelectionOwnerTabId = rememberedHistoryTabId && selectedProjectTabsForHistory.some((tab) => tab.id === rememberedHistoryTabId)
    ? rememberedHistoryTabId
    : (activeTabId && selectedProjectTabsForHistory.some((tab) => tab.id === activeTabId) ? activeTabId : null);
  const historySelectionOwnerTabIdRef = useRef<string | null>(historySelectionOwnerTabId);
  const historySelectionProjectIdRef = useRef<string>(selectedProjectId);
  const historyDetailBottomRequestSeqRef = useRef(0);
  const [historyDetailBottomRequest, setHistoryDetailBottomRequest] = useState<HistoryDetailBottomRequest | null>(null);
  historySelectionOwnerTabIdRef.current = historySelectionOwnerTabId;
  historySelectionProjectIdRef.current = selectedProjectId;
  const [tabHistoryViewStateByKey, setTabHistoryViewStateByKey] = useState<TabHistoryViewStateMap>(() => {
    try { return parseTabHistoryViewStateMap(localStorage.getItem(TAB_HISTORY_VIEW_STATE_STORAGE_KEY)); }
    catch { return {}; }
  });
  const tabHistoryViewStateByKeyRef = useRef<TabHistoryViewStateMap>(tabHistoryViewStateByKey);
  tabHistoryViewStateByKeyRef.current = tabHistoryViewStateByKey;
  const selectedTabHistoryViewState = getTabHistoryViewState(
    tabHistoryViewStateByKey,
    historySelectionOwnerTabId,
    selectedProjectId,
  );
  const selectedTabHistoryViewStateKey = resolveTabHistoryViewStateKey(historySelectionOwnerTabId, selectedProjectId);
  const selectedHistoryDir = selectedTabHistoryViewState.selectedHistoryDir;
  const selectedHistoryId = selectedTabHistoryViewState.selectedHistoryId;

  useEffect(() => {
    try { localStorage.setItem(TAB_HISTORY_VIEW_STATE_STORAGE_KEY, JSON.stringify(tabHistoryViewStateByKey)); } catch {}
  }, [tabHistoryViewStateByKey]);

  /**
   * 设置指定标签页记住的历史分组；没有标签页时写入项目兜底状态。
   */
  const setSelectedHistoryDir = useCallback((value: string | null, tabId?: string | null, projectId?: string): void => {
    const ownerTabId = tabId === undefined ? historySelectionOwnerTabIdRef.current : tabId;
    const ownerProjectId = projectId === undefined ? historySelectionProjectIdRef.current : projectId;
    /**
     * 生成可同时写入即时引用和 React 状态的分组选择更新。
     */
    const update = (current: TabHistoryViewStateMap) => updateTabHistoryViewState(
      current,
      ownerTabId,
      ownerProjectId,
      { selectedHistoryDir: value },
    );
    // 先同步 ref，避免尚未渲染时到达的异步列表刷新读取到旧选择。
    tabHistoryViewStateByKeyRef.current = update(tabHistoryViewStateByKeyRef.current);
    setTabHistoryViewStateByKey(update);
  }, []);

  /**
   * 设置指定标签页记住的历史会话；没有标签页时写入项目兜底状态。
   */
  const setSelectedHistoryId = useCallback((value: string | null, tabId?: string | null, projectId?: string): void => {
    const ownerTabId = tabId === undefined ? historySelectionOwnerTabIdRef.current : tabId;
    const ownerProjectId = projectId === undefined ? historySelectionProjectIdRef.current : projectId;
    /**
     * 生成可同时写入即时引用和 React 状态的会话选择更新。
     */
    const update = (current: TabHistoryViewStateMap) => {
      const currentState = getTabHistoryViewState(current, ownerTabId, ownerProjectId);
      return updateTabHistoryViewState(current, ownerTabId, ownerProjectId, {
        selectedHistoryId: value,
        detailScrollProgress: currentState.selectedHistoryId === value ? currentState.detailScrollProgress : null,
      });
    };
    // 先同步 ref，避免尚未渲染时到达的异步列表刷新读取到旧选择。
    tabHistoryViewStateByKeyRef.current = update(tabHistoryViewStateByKeyRef.current);
    setTabHistoryViewStateByKey(update);
  }, []);

  /**
   * 保存已解析状态键对应的历史详情滚动百分比，避免异步滚动回调写入新标签页。
   */
  const setHistoryDetailScrollProgress = useCallback((stateKey: string, value: number | null): void => {
    setTabHistoryViewStateByKey((current) => updateTabHistoryViewStateByKey(current, stateKey, {
      detailScrollProgress: value,
    }));
  }, []);

  /**
   * 为终端历史按钮创建一次性滚动到底部请求，不改写历史列表保存的阅读位置。
   */
  const requestHistoryDetailBottom = useCallback((tabId: string, projectId: string, sessionId: string): void => {
    const normalizedSessionId = String(sessionId || "").trim();
    if (!normalizedSessionId) return;
    historyDetailBottomRequestSeqRef.current += 1;
    setHistoryDetailBottomRequest({
      id: historyDetailBottomRequestSeqRef.current,
      scrollStateKey: resolveTabHistoryViewStateKey(tabId, projectId),
      sessionId: normalizedSessionId,
    });
  }, []);

  /**
   * 消费已经执行的一次性底部滚动请求，避免之后从历史列表进入时重复触发。
   */
  const consumeHistoryDetailBottomRequest = useCallback((requestId: number): void => {
    setHistoryDetailBottomRequest((current) => current?.id === requestId ? null : current);
  }, []);
  // 用于在点击项目时抑制自动选中历史的标志
  const suppressAutoSelectRef = useRef(false);
  useEffect(() => { historySessionsRef.current = historySessions; }, [historySessions]);

  const projectRowFocusTimerRef = useRef<number | null>(null);
  const projectRowFocusSeqRef = useRef<number>(0);

  /**
   * 在左侧项目列表中定位并聚焦指定项目：
   * - 若目标为子节点且其父节点处于折叠状态，则自动展开父节点
   * - 通过有限次数重试等待渲染完成，避免因异步渲染导致定位失败
   */
  const revealProjectRowInSidebar = React.useCallback((projectId: string) => {
    const id = String(projectId || "").trim();
    if (!id) return;

    // 先确保“子节点的父级”处于展开状态（否则子节点行不会被渲染出来）
    setDirTreeStore((prev) => {
      const parentId = String(prev.parentById[id] || "").trim();
      if (!parentId) return prev;
      if (prev.expandedById[parentId] !== false) return prev;
      return { ...prev, expandedById: { ...prev.expandedById, [parentId]: true } };
    });

    // 取消上一次尚未完成的聚焦请求，避免多次滚动抢占
    if (projectRowFocusTimerRef.current) {
      try { window.clearTimeout(projectRowFocusTimerRef.current); } catch {}
      projectRowFocusTimerRef.current = null;
    }
    const seq = (projectRowFocusSeqRef.current += 1);
    const maxAttempts = 8;
    const delayMs = 60;

    /**
     * 查找当前 DOM 中的项目行元素（使用 data 属性定位，避免对 id 格式做假设）。
     */
    const findRow = (): HTMLElement | null => {
      try {
        const nodes = document.querySelectorAll<HTMLElement>("[data-cf-project-row-id]");
        for (const node of Array.from(nodes)) {
          if (String(node.getAttribute("data-cf-project-row-id") || "") === id) return node;
        }
      } catch {}
      return null;
    };

    /**
     * 判断目标行是否需要滚动到可视区域（优先以滚动容器 viewport 为基准）。
     */
    const shouldScroll = (el: HTMLElement): boolean => {
      try {
        const rect = el.getBoundingClientRect();
        const container = el.closest(".cf-scroll-area") as HTMLElement | null;
        if (!container) return true;
        const cRect = container.getBoundingClientRect();
        const margin = 48;
        const topLimit = cRect.top + margin;
        const bottomLimit = cRect.bottom - margin;
        return rect.top < topLimit || rect.bottom > bottomLimit;
      } catch {
        return true;
      }
    };

    /**
     * 按次数重试：等待渲染完成后定位元素并滚动聚焦。
     */
    const attemptFocus = (attempt: number) => {
      if (projectRowFocusSeqRef.current !== seq) return;
      const target = findRow();
      if (target) {
        if (!shouldScroll(target)) return;
        try {
          target.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
        } catch {}
        return;
      }
      if (attempt >= maxAttempts) return;
      projectRowFocusTimerRef.current = window.setTimeout(() => attemptFocus(attempt + 1), delayMs);
    };

    // defer：等待 React commit 后再尝试定位元素
    try {
      requestAnimationFrame(() => attemptFocus(0));
    } catch {
      attemptFocus(0);
    }
  }, [setDirTreeStore]);

  /**
   * 从完成通知跳转到指定 Tab：
   * - 自动切换到该 Tab 所属项目
   * - 必要时展开父级并滚动到项目行，确保上下文可见
   */
  const focusTabFromNotification = React.useCallback((tabId: string) => {
    if (!tabId) return;
    let projectId = tabProjectRef.current[tabId];
    if (!projectId) {
      const entries = tabsByProjectRef.current;
      for (const [pid, list] of Object.entries(entries)) {
        if ((list || []).some((tab) => tab.id === tabId)) {
          projectId = pid;
          tabProjectRef.current[tabId] = pid;
          break;
        }
      }
    }
    if (!projectId) return;
    if (projectId !== selectedProjectId) {
      suppressAutoSelectRef.current = true;
      setSelectedProjectId(projectId);
    }
    revealProjectRowInSidebar(projectId);
    setCenterMode('console', projectId);
    setSelectedHistoryDir(null, tabId, projectId);
    setSelectedHistoryId(null, tabId, projectId);
    setActiveTab(tabId, { focusMode: 'immediate', allowDuringRename: true, delay: 0, projectId });
    terminalManagerRef.current?.scrollToBottom(tabId, {
      followOutput: true,
      source: "notification-focus",
    });
    acknowledgeAgentTurnFailure(tabId, "notification-focus");
  }, [acknowledgeAgentTurnFailure, revealProjectRowInSidebar, selectedProjectId, setActiveTab, setCenterMode, setSelectedHistoryDir, setSelectedHistoryId, setSelectedProjectId]);

  const [historyQuery, setHistoryQuery] = useState("");
  const [historyContentSearch, setHistoryContentSearch] = useState(false);
  const [historySearchRevision, setHistorySearchRevision] = useState(0);
  const [historyRemovalRevision, setHistoryRemovalRevision] = useState(0);
  const [historyDetailSearchRequest, setHistoryDetailSearchRequest] = useState<{ sessionId: string; query: string } | null>(null);
  type HistorySearchResult = {
    key: string;
    sessions: HistorySession[];
    bodyStatus?: "ready" | "unavailable" | "partial";
    summaryPending?: boolean;
    searchLimited?: boolean;
    error?: boolean;
  };
  const [historySearchResult, setHistorySearchResult] = useState<HistorySearchResult | null>(null);
  const [historyBodySearchResult, setHistoryBodySearchResult] = useState<HistorySearchResult | null>(null);
  const openedHistorySessionRef = useRef<{ scopeKey: string; session: HistorySession } | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [expandedHistoryAgentTrees, setExpandedHistoryAgentTrees] = useState<Record<string, boolean>>({});
  const [historyCtxMenu, setHistoryCtxMenu] = useState<{ show: boolean; x: number; y: number; item: HistorySession | null; groupKey: string | null }>({ show: false, x: 0, y: 0, item: null, groupKey: null });
  const [historyRenameTarget, setHistoryRenameTarget] = useState<HistorySession | null>(null);
  const [historyCustomTitles, setHistoryCustomTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
  const historyCustomTitlesRef = useRef(historyCustomTitles);
  useEffect(() => {
    let cancelled = false;
    void window.host.history.listCustomTitles?.().then((result) => {
      if (!cancelled && result.ok && result.items) {
        historyCustomTitlesRef.current = new Map(result.items);
        setHistoryCustomTitles(historyCustomTitlesRef.current);
      }
    }).catch((error) => console.warn("history custom titles failed", error));
    return () => { cancelled = true; };
  }, []);

  /** 保存后只更新当前别名和摘要搜索，避免重载分页、正文或虚拟列表。 */
  const renameHistorySession = async (session: HistorySession, title: string): Promise<void> => {
    const result = await window.host.history.renameSession({ providerId: session.providerId, id: session.id, title });
    if (!result.ok || !result.key || result.title === undefined) throw new Error(result.error || "history rename failed");
    const { key, title: savedTitle } = result;
    const titles = new Map(historyCustomTitlesRef.current);
    if (savedTitle) titles.set(key, savedTitle);
    else titles.delete(key);
    historyCustomTitlesRef.current = titles;
    setHistoryCustomTitles(titles);
    const tabTitle = historyTabTitle(session, savedTitle);
    setTabsByProject((current) => {
      let next = current;
      for (const [projectId, list] of Object.entries(current)) {
        const updated = list.map((tab) => applyHistoryTabTitle(tab, session, tabTitle));
        if (updated.some((tab, index) => tab !== list[index])) {
          if (next === current) next = { ...current };
          next[projectId] = updated;
        }
      }
      return next;
    });
    setHistorySearchRevision((revision) => revision + 1);
  };
  const historyCtxMenuRef = useRef<HTMLDivElement | null>(null);
  // 历史删除确认（应用内对话框，替代 window.confirm，避免同步阻塞导致的焦点/指针异常）
  const [confirmDelete, setConfirmDelete] = useState<{
    open: boolean;
    item: HistorySession | null;
    groupKey: string | null;
    deleting: boolean;
    deletingMode: "current" | "tree" | null;
    planning: boolean;
    relationCheckFailed: boolean;
    plan: CodexRelationDeletePlan | null;
  }>({ open: false, item: null, groupKey: null, deleting: false, deletingMode: null, planning: false, relationCheckFailed: false, plan: null });
  // 标签关闭确认：手动关闭 working 标签页或带未发送输入内容的标签页时弹出。
  const [closeWorkingTabConfirm, setCloseWorkingTabConfirm] = useState<CloseWorkingTabConfirmState>({
    open: false,
    tabId: null,
    projectId: null,
    tabName: "",
    isWorking: false,
    hasPromptInput: false,
  });
  // 退出确认（主进程发起，渲染层展示以保持 UI 风格一致）
  const [quitConfirm, setQuitConfirm] = useState<{ open: boolean; token: string | null; count: number }>(() => ({ open: false, token: null, count: 0 }));
  const quitConfirmTokenRef = useRef<string | null>(null);
  useEffect(() => { quitConfirmTokenRef.current = quitConfirm.token; }, [quitConfirm.token]);

  /**
   * 回复主进程的退出确认结果，并关闭对话框。
   */
  const respondQuitConfirm = useCallback(async (ok: boolean, tokenOverride?: string | null) => {
    const token = String(tokenOverride ?? quitConfirmTokenRef.current ?? "").trim();
    // 先清空 token，避免重复回包
    quitConfirmTokenRef.current = null;
    setQuitConfirm({ open: false, token: null, count: 0 });
    if (!token) return;
    try { await window.host.app.respondQuitConfirm?.(token, ok); } catch {}
  }, []);
  // 历史索引失效计数：用于在不切换项目的情况下触发强制刷新。
  const [historyInvalidateNonce, setHistoryInvalidateNonce] = useState<number>(0);
  // 当前详情命中的索引更新版本；仅用于触发当前选中会话重新读取正文。
  const [historyDetailRefreshNonce, setHistoryDetailRefreshNonce] = useState<number>(0);
  const [projectCtxMenu, setProjectCtxMenu] = useState<{ show: boolean; x: number; y: number; project: Project | null }>({ show: false, x: 0, y: 0, project: null });
  type ProjectRuleMenuEntry = {
    providerId: BuiltInRuleProviderId;
    fileName: string;
    filePath: string;
  };
  const [projectCtxRuleEntries, setProjectCtxRuleEntries] = useState<ProjectRuleMenuEntry[]>([]);
  const projectCtxRuleScanSeqRef = useRef<number>(0);
  const [hideProjectConfirm, setHideProjectConfirm] = useState<{ open: boolean; project: Project | null }>({ open: false, project: null });
  const projectCtxMenuRef = useRef<HTMLDivElement | null>(null);
  type HoverProjectShortcutContext = {
    project: Project;
    isHidden: boolean;
    canRemoveDirRecord: boolean;
    canDeleteWorktree: boolean;
  };
  type HoverHistoryShortcutContext = { item: HistorySession; groupKey: string };
  const hoveredProjectShortcutRef = useRef<HoverProjectShortcutContext | null>(null);
  const hoveredHistoryShortcutRef = useRef<HoverHistoryShortcutContext | null>(null);
  // 按设计要求：历史面板默认筛选保持为“当前项目”，待项目恢复后自动生效，不在初始化空档期改写为“全部会话”。
  const [historySearchScope, setHistorySearchScope] = useState<HistorySearchScope>("current_project");
  const [historyFavoritesOnly, setHistoryFavoritesOnly] = useState(false);
  /** 收藏加载或保存失败时展示反馈，避免界面静默回滚。 */
  const reportHistoryFavoriteError = useCallback((error: unknown): void => {
    console.warn("history favorites failed", error);
    setNoticeDialog({ open: true, title: String(t("history:favorite")), message: String(t("history:favoritesFailed")) });
  }, [t]);
  const { isHistoryFavorite, toggleHistoryFavorite, historyFavoritesRevision } = useHistoryFavorites(reportHistoryFavoriteError);
  const historyFavoriteMatcherRef = useRef(isHistoryFavorite);
  useLayoutEffect(() => { historyFavoriteMatcherRef.current = isHistoryFavorite; }, [isHistoryFavorite]);
  // 历史范围缓存：仅保留最近使用的少量视图，避免频繁切换范围导致内存持续增长
  const HISTORY_PROJECT_CACHE_MAX = 6;
  const HISTORY_PAGE_INITIAL_LIMIT = 300;
  const HISTORY_PAGE_SIZE = 200;
  const historyPageCapacityRef = useRef(HISTORY_PAGE_INITIAL_LIMIT);
  const historyLoadedScopeRef = useRef<string | null>(null);
  const historyCacheRef = useRef<Map<string, HistoryBrowsePage>>(new Map());
  /**
   * 读取指定历史范围的缓存，并刷新 LRU 顺序。
   */
  const getHistoryCache = useCallback((projectKey: string): HistoryBrowsePage | undefined => {
    const key = String(projectKey || "").trim();
    if (!key) return undefined;
    const mp = historyCacheRef.current;
    const cached = mp.get(key);
    if (!cached) return undefined;
    mp.delete(key);
    mp.set(key, cached);
    return cached;
  }, []);
  /**
   * 写入指定历史范围的缓存，并控制缓存项目数量上限。
   */
  const setHistoryCache = useCallback((projectKey: string, entry: HistoryBrowsePage): void => {
    const key = String(projectKey || "").trim();
    if (!key) return;
    const mp = historyCacheRef.current;
    mp.delete(key);
    const { nextCursor } = entry;
    const sessions = entry.sessions.slice(0, HISTORY_PAGE_INITIAL_LIMIT + 1);
    if (nextCursor) {
      const outside = sessions.findIndex((session) => compareHistoryPageCursors(historySessionPageCursor(session), nextCursor) > 0);
      if (outside >= 0) sessions.length = outside;
    }
    mp.set(key, sessions.length > HISTORY_PAGE_INITIAL_LIMIT
      ? { ...entry, sessions: sessions.slice(0, HISTORY_PAGE_INITIAL_LIMIT), nextCursor: {
        ...historySessionPageCursor(sessions[HISTORY_PAGE_INITIAL_LIMIT - 1]), fallback: nextCursor?.fallback, provisional: nextCursor?.provisional,
      } }
      : { ...entry, sessions });
    while (mp.size > HISTORY_PROJECT_CACHE_MAX) {
      const oldest = mp.keys().next().value;
      if (!oldest) break;
      mp.delete(String(oldest));
    }
  }, [HISTORY_PAGE_INITIAL_LIMIT]);
  /**
   * 清空全部历史范围缓存。
   */
  const clearHistoryCache = useCallback((): void => {
    historyCacheRef.current.clear();
  }, []);
  // Gemini：为当前历史范围计算 projectHash 候选集合，用于范围过滤。
  const geminiProjectHashNeedlesRef = useRef<Set<string>>(new Set());
  const [projectGeminiHashOwners, setProjectGeminiHashOwners] = useState<Record<string, string[]>>({});
  const projectGeminiHashOwnersRef = useRef<Record<string, string[]>>({});
  const historyOpenResolveSeqRef = useRef<number>(0);
  const projectsById = useMemo(() => {
    const next = new Map<string, Project>();
    for (const item of projects) {
      const id = String(item?.id || "").trim();
      if (!id) continue;
      next.set(id, item);
    }
    return next;
  }, [projects]);
  const historyProjectCandidates = useMemo(() => {
    return projects.map((project) => {
      const pathKeys = Array.from(new Set([
        canonicalizePath(project.wslPath || ""),
        canonicalizePath(project.winPath || ""),
      ].filter(Boolean)));
      return {
        project,
        pathKeys,
        longestPathLength: pathKeys.reduce((max, item) => Math.max(max, item.length), 0),
      };
    });
  }, [projects]);
  /**
   * 判断 child 是否处于 parent 路径边界内（包含完全相同的路径）。
   */
  const pathStartsWithBoundary = useCallback((child: string, parent: string): boolean => {
    return pathMatchesProjectScope(child, parent);
  }, []);
  /**
   * 基于历史 dirKey 解析“最具体”的项目归属。
   * - 若同一会话同时命中父项目与子项目，优先归属到更具体的子项目；
   * - 无命中时返回空，交给后续 hash 与兜底逻辑处理。
   */
  const resolveHistoryProjectByDirKey = useCallback((dirKey?: string): Project | null => {
    const normalizedDirKey = canonicalizePath(dirKey || "");
    if (!normalizedDirKey) return null;
    const bestScopeKey = findBestMatchingProjectScopeKey(
      normalizedDirKey,
      historyProjectCandidates.flatMap((entry) => entry.pathKeys),
    );
    if (!bestScopeKey) return null;
    const target = historyProjectCandidates
      .filter((entry) => entry.pathKeys.includes(bestScopeKey))
      .sort((a, b) => {
        const bCurrent = b.project.id === selectedProjectId ? 1 : 0;
        const aCurrent = a.project.id === selectedProjectId ? 1 : 0;
        if (bCurrent !== aCurrent) return bCurrent - aCurrent;
        return b.longestPathLength - a.longestPathLength;
      })[0];
    return target?.project || null;
  }, [historyProjectCandidates, selectedProjectId]);
  /**
   * 根据当前选中项目与目录树关系，解析历史范围对应的项目集合。
   */
  const resolveHistoryScopeProjectIds = useCallback((projectId: string, scope: HistorySearchScope): string[] => {
    const currentId = String(projectId || "").trim();
    if (!currentId) return [];
    if (scope === "all_sessions") return [];
    if (scope === "current_project") return projectsById.has(currentId) ? [currentId] : [];

    const parentId = String(dirTreeStore.parentById[currentId] || "").trim();
    const rootId = parentId || currentId;
    if (!projectsById.has(rootId)) return [];

    const orderedChildren = Array.isArray(dirTreeStore.childOrderByParent[rootId])
      ? dirTreeStore.childOrderByParent[rootId].map((item) => String(item || "").trim()).filter(Boolean)
      : [];
    const fallbackChildren = Object.entries(dirTreeStore.parentById)
      .filter(([, pid]) => String(pid || "").trim() === rootId)
      .map(([cid]) => String(cid || "").trim())
      .filter(Boolean);
    const dedup = new Set<string>();
    const merged: string[] = [];
    for (const item of [rootId, ...orderedChildren, ...fallbackChildren]) {
      if (!item || dedup.has(item) || !projectsById.has(item)) continue;
      dedup.add(item);
      merged.push(item);
    }
    return merged;
  }, [dirTreeStore.childOrderByParent, dirTreeStore.parentById, projectsById]);
  const historyScopeDescriptor = useMemo<HistoryScopeDescriptor>(() => {
    const requestedScope = historySearchScope;
    // 按设计要求：无当前项目时也保持“请求的筛选项”不被偷偷改写，让默认态继续停留在“当前项目”。
    const effectiveScope: HistorySearchScope = requestedScope;
    const projectIds = selectedProject ? resolveHistoryScopeProjectIds(selectedProject.id, effectiveScope) : [];
    const scopeProjects = projectIds
      .map((id) => projectsById.get(id) || null)
      .filter((item): item is Project => !!item);
    const projectNeedles = Array.from(new Set(scopeProjects.flatMap((project) => [
      canonicalizePath(project.wslPath || ""),
      canonicalizePath(project.winPath || ""),
    ].filter(Boolean))));
    const baseCacheKey = effectiveScope === "all_sessions"
      ? "all_sessions"
      : `${projectIds.join("|")}::${projectNeedles.join("|")}`;
    return {
      requestedScope,
      effectiveScope,
      cacheKey: `${effectiveScope}::${baseCacheKey}${historyFavoritesOnly ? `::favorites:${historyFavoritesRevision}` : ""}`,
      projectIds,
      scopeProjects,
      projectNeedles,
      primaryProject: selectedProject || null,
      favoritesOnly: historyFavoritesOnly,
    };
  }, [historyFavoritesOnly, historyFavoritesRevision, historySearchScope, projectsById, resolveHistoryScopeProjectIds, selectedProject]);
  const historyScopeDescriptorRef = useRef<HistoryScopeDescriptor>(historyScopeDescriptor);
  const selectedHistoryCacheKeyRef = useRef<string>(historyScopeDescriptor.cacheKey);
  const historyScopeProjectIdSet = useMemo(() => new Set(historyScopeDescriptor.projectIds), [historyScopeDescriptor.projectIds]);
  const historyScopeControlValue: HistorySearchScope = historySearchScope;
  useLayoutEffect(() => {
    historyScopeDescriptorRef.current = historyScopeDescriptor;
    selectedHistoryCacheKeyRef.current = historyScopeDescriptor.cacheKey;
  }, [historyScopeDescriptor]);

  /**
   * 使用最新标签页选择校验列表刷新结果，防止旧请求把刚从终端打开的会话清空。
   */
  const reconcileLatestHistorySelection = useCallback((sessions: HistorySession[], scopeKey: string): void => {
    if (selectedHistoryCacheKeyRef.current !== scopeKey) return;

    const ownerTabId = historySelectionOwnerTabIdRef.current;
    const projectId = historySelectionProjectIdRef.current;
    const currentState = getTabHistoryViewState(
      tabHistoryViewStateByKeyRef.current,
      ownerTabId,
      projectId,
    );
    const now = new Date();
    const reconciliation = reconcileHistoryListSelection(
      currentState,
      sessions.map((session) => ({
        id: session.id,
        groupKey: historyTimelineGroupKey(session, now),
      })),
    );
    if (reconciliation.selectedSessionPresent) {
      if (reconciliation.selectedHistoryDir !== currentState.selectedHistoryDir)
        setSelectedHistoryDir(reconciliation.selectedHistoryDir, ownerTabId, projectId);
      return;
    }

    const firstKey = sessions.length > 0 ? historyTimelineGroupKey(sessions[0], now) : null;
    if (!firstKey) return;
    setSelectedHistoryDir(null, ownerTabId, projectId);
    setSelectedHistoryId(null, ownerTabId, projectId);
    setExpandedGroups({ [firstKey]: true });
  }, [setSelectedHistoryDir, setSelectedHistoryId]);

  useEffect(() => {
    projectGeminiHashOwnersRef.current = projectGeminiHashOwners;
  }, [projectGeminiHashOwners]);
  useEffect(() => {
    if (selectedProject || historySearchScope !== "project_group") return;
    setHistorySearchScope("current_project");
  }, [historySearchScope, selectedProject]);

  const monthFormatter = useMemo(() => {
    try {
      return new Intl.DateTimeFormat(i18n.language || undefined, { month: 'short' });
    } catch {
      return new Intl.DateTimeFormat(undefined, { month: 'short' });
    }
  }, [i18n.language]);
  const todayKey = new Date().toDateString();
  const historyNow = useMemo(() => new Date(), [historySessions, todayKey]);
  useEffect(() => {
    let cancelled = false;

    (async () => {
      const next: Record<string, string[]> = {};
      /**
       * 将单个 Gemini projectHash 归属到指定项目。
       */
      const addOwner = (hash: string, projectId: string) => {
        const key = String(hash || "").trim().toLowerCase();
        const ownerId = String(projectId || "").trim();
        if (!key || !ownerId) return;
        const prev = Array.isArray(next[key]) ? next[key] : [];
        if (prev.includes(ownerId)) return;
        next[key] = [...prev, ownerId];
      };
      /**
       * 为单个项目路径补齐 Gemini projectHash 候选。
       */
      const addProjectPathHashes = async (projectId: string, rawPath?: string) => {
        const text = String(rawPath || "").trim();
        if (!text) return;
        try {
          const hashes = await deriveGeminiProjectHashCandidatesFromPath(text);
          for (const hash of hashes) addOwner(hash, projectId);
        } catch {}
      };

      await Promise.all(projects.map(async (project) => {
        const projectId = String(project.id || "").trim();
        if (!projectId) return;
        await Promise.all([
          addProjectPathHashes(projectId, project.wslPath),
          addProjectPathHashes(projectId, project.winPath),
        ]);
      }));

      if (!cancelled) setProjectGeminiHashOwners(next);
    })();

    return () => {
      cancelled = true;
    };
  }, [projects]);
  useEffect(() => {
    let cancelled = false;
    const next = new Set<string>();
    geminiProjectHashNeedlesRef.current = next;
    if (historyScopeDescriptor.effectiveScope === "all_sessions") return;

    (async () => {
      /**
       * 将项目路径加入当前历史范围对应的 Gemini hash 候选集合。
       */
      const addCandidate = async (rawPath?: string) => {
        const text = typeof rawPath === "string" ? rawPath.trim() : "";
        if (!text) return;
        try {
          const hashes = await deriveGeminiProjectHashCandidatesFromPath(text);
          for (const hash of hashes) {
            if (hash) next.add(hash);
          }
        } catch {}
      };
      await Promise.all(historyScopeDescriptor.scopeProjects.flatMap((project) => [
        addCandidate(project.wslPath),
        addCandidate(project.winPath),
      ]));
      if (!cancelled) geminiProjectHashNeedlesRef.current = next;
    })();

    return () => {
      cancelled = true;
    };
  }, [historyScopeDescriptor.cacheKey, historyScopeDescriptor.effectiveScope, historyScopeDescriptor.scopeProjects]);

  /**
   * 将后端 history.list 的单条记录映射为前端会话结构。
   */
  const mapHistoryListItemToSession = useCallback((it: any): HistorySession => {
    return {
      providerId: (it?.providerId === "claude" || it?.providerId === "gemini" || it?.providerId === "antigravity" || it?.providerId === "grok") ? it.providerId : "codex",
      id: String(it?.id || ""),
      title: typeof it?.title === "string" ? it.title : "",
      date: normalizeMsToIso(it?.date),
      pageDate: typeof it?.date === "number" ? it.date : undefined,
      rawDate: (typeof it?.rawDate === "string" ? it.rawDate : undefined),
      preview: (typeof it?.preview === "string" ? String(it.preview) : undefined),
      dirKey: (typeof it?.dirKey === "string" ? String(it.dirKey) : undefined),
      projectHash: (typeof it?.projectHash === "string" ? String(it.projectHash) : undefined),
      messages: [],
      filePath: String(it?.filePath || ""),
      resumeMode: normalizeResumeMode(it?.resumeMode),
      resumeId: typeof it?.resumeId === "string" ? it.resumeId : undefined,
      runtimeShell: it?.runtimeShell === "windows" ? "windows" : (it?.runtimeShell === "wsl" ? "wsl" : "unknown"),
      codexRelationship: it?.codexRelationship && typeof it.codexRelationship === "object"
        && (it.codexRelationship.kind === "main" || it.codexRelationship.kind === "subagent" || it.codexRelationship.kind === "unknown")
        ? {
          kind: it.codexRelationship.kind,
          parentThreadId: typeof it.codexRelationship.parentThreadId === "string" ? it.codexRelationship.parentThreadId : undefined,
          agentNickname: typeof it.codexRelationship.agentNickname === "string" ? it.codexRelationship.agentNickname : undefined,
          agentRole: typeof it.codexRelationship.agentRole === "string" ? it.codexRelationship.agentRole : undefined,
          agentDepth: typeof it.codexRelationship.agentDepth === "number" ? it.codexRelationship.agentDepth : undefined,
        }
        : undefined,
    };
  }, []);
  /**
   * 按会话主键合并历史列表，并按时间倒序返回。
   */
  const mergeHistorySessions = useCallback((base: HistorySession[], incoming: HistorySession[]): HistorySession[] => {
    const mp = new Map<string, HistorySession>();
    for (const it of base) mp.set(historySessionKey(it), it);
    let changed = mp.size !== base.length;
    for (const it of incoming) {
      const key = historySessionKey(it);
      const previous = mp.get(key);
      if (!previous) {
        mp.set(key, it);
        changed = true;
        continue;
      }
      const previousRelationship = previous.codexRelationship;
      const nextRelationship = it.codexRelationship;
      const relationshipEqual = previousRelationship?.kind === nextRelationship?.kind
        && previousRelationship?.parentThreadId === nextRelationship?.parentThreadId
        && previousRelationship?.agentNickname === nextRelationship?.agentNickname
        && previousRelationship?.agentRole === nextRelationship?.agentRole
        && previousRelationship?.agentDepth === nextRelationship?.agentDepth;
      const metadataEqual = previous.providerId === it.providerId
        && previous.id === it.id
        && previous.title === it.title
        && previous.date === it.date
        && previous.pageDate === it.pageDate
        && previous.rawDate === it.rawDate
        && previous.preview === it.preview
        && previous.dirKey === it.dirKey
        && previous.projectHash === it.projectHash
        && previous.filePath === it.filePath
        && previous.resumeMode === it.resumeMode
        && previous.resumeId === it.resumeId
        && previous.runtimeShell === it.runtimeShell
        && relationshipEqual;
      if (metadataEqual) continue;
      mp.set(key, {
        ...previous,
        ...it,
        messages: it.messages.length > 0 || it.filePath !== previous.filePath ? it.messages : previous.messages,
      });
      changed = true;
    }
    if (!changed) return base;
    return Array.from(mp.values()).sort(compareHistorySessions);
  }, []);

  /** 后台补录只填当前页窗口；溢出的历史由用户继续滚动时读取。 */
  const applyHistoryIndexChanges = useCallback((page: HistoryBrowsePage, changes: HistoryIndexChanges, capacity: number): HistoryBrowsePage => {
    if (!changes.size) return page;
    const keys = new Set(page.sessions.map(historySessionKey));
    const incoming: HistorySession[] = [];
    for (const [key, session] of changes) {
      if (session && (keys.has(key) || !page.nextCursor || compareHistoryPageCursors(historySessionPageCursor(session), page.nextCursor) <= 0))
        incoming.push(session);
    }
    const base = page.sessions.some((session) => changes.get(historySessionKey(session)) === null)
      ? page.sessions.filter((session) => changes.get(historySessionKey(session)) !== null) : page.sessions;
    const sessions = mergeHistorySessions(base, incoming);
    if (sessions === page.sessions) return page;
    const limit = Math.max(capacity, page.sessions.length);
    if (sessions.length > limit) {
      const visible = sessions.slice(0, limit);
      const end = historySessionPageCursor(visible[visible.length - 1]);
      const nextCursor = !page.nextCursor || compareHistoryPageCursors(end, page.nextCursor) < 0
        ? { ...end, fallback: page.nextCursor ? page.nextCursor.fallback : true as const, provisional: page.nextCursor?.provisional ?? (page.summaryPending ? true as const : undefined) }
        : page.nextCursor;
      return { ...page, sessions: visible, nextCursor };
    }
    return { ...page, sessions };
  }, [mergeHistorySessions]);
  /**
   * 将项目实体转换为历史归属标签，供列表展示与动作路由复用。
   */
  const createHistoryProjectMatch = useCallback((project: Project): HistoryProjectMatch => {
    const git = gitInfoByProjectId[project.id];
    return {
      projectId: project.id,
      projectName: project.name,
      hidden: hiddenProjectIdSet.has(project.id) || !!(git && (!git.exists || !git.isDirectory)),
    };
  }, [gitInfoByProjectId, hiddenProjectIdSet]);
  /**
   * 缓存单个 Gemini projectHash 的项目归属，避免同一会话重复做异步推断。
   */
  const upsertProjectGeminiHashOwner = useCallback((hash: string, projectId: string): void => {
    const key = String(hash || "").trim().toLowerCase();
    const ownerId = String(projectId || "").trim();
    if (!key || !ownerId) return;
    setProjectGeminiHashOwners((prev) => {
      const current = Array.isArray(prev[key]) ? prev[key] : [];
      if (current.includes(ownerId)) {
        projectGeminiHashOwnersRef.current = prev;
        return prev;
      }
      const next = { ...prev, [key]: [...current, ownerId] };
      projectGeminiHashOwnersRef.current = next;
      return next;
    });
  }, []);
  /**
   * 基于给定的 Gemini 归属缓存推断单条历史记录所属项目，用于同步渲染与快速动作判断。
   */
  const resolveHistorySessionProjectMatchWithOwners = useCallback((session: HistorySession, owners: Record<string, string[]>): HistoryProjectMatch | null => {
    const bestPathMatch = resolveHistoryProjectByDirKey(session.dirKey || "");
    if (bestPathMatch) {
      return createHistoryProjectMatch(bestPathMatch);
    }

    const hash = String(session.projectHash || extractGeminiProjectHashFromPath(String(session.filePath || "")) || "").trim().toLowerCase();
    if (!hash) return null;
    const ownerIds = Array.isArray(owners[hash]) ? owners[hash] : [];
    const target = ownerIds
      .map((projectId) => projectsById.get(projectId) || null)
      .filter((item): item is Project => !!item)
      .sort((a, b) => {
        const bCurrent = b.id === selectedProjectId ? 1 : 0;
        const aCurrent = a.id === selectedProjectId ? 1 : 0;
        if (bCurrent !== aCurrent) return bCurrent - aCurrent;
        const bScoped = historyScopeProjectIdSet.has(b.id) ? 1 : 0;
        const aScoped = historyScopeProjectIdSet.has(a.id) ? 1 : 0;
        if (bScoped !== aScoped) return bScoped - aScoped;
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
      })[0];
    if (!target) return null;
    return createHistoryProjectMatch(target);
  }, [createHistoryProjectMatch, historyScopeProjectIdSet, projectsById, resolveHistoryProjectByDirKey, selectedProjectId]);
  /**
   * 为单条历史记录推断其所属项目，用于跨项目搜索结果跳转与标签展示。
   */
  const resolveHistorySessionProjectMatch = useCallback((session: HistorySession): HistoryProjectMatch | null => {
    return resolveHistorySessionProjectMatchWithOwners(session, projectGeminiHashOwners);
  }, [projectGeminiHashOwners, resolveHistorySessionProjectMatchWithOwners]);
  /**
   * 按需计算 Gemini 会话的项目归属，修复首次点击时 projectHash 映射尚未就绪的竞态。
   */
  const resolveHistorySessionProjectMatchAsync = useCallback(async (session: HistorySession): Promise<HistoryProjectMatch | null> => {
    const immediate = resolveHistorySessionProjectMatchWithOwners(session, projectGeminiHashOwnersRef.current);
    if (immediate) return immediate;

    const hash = String(session.projectHash || extractGeminiProjectHashFromPath(String(session.filePath || "")) || "").trim().toLowerCase();
    if (!hash) return null;

    const orderedProjects = Array.from(projectsById.values()).sort((a, b) => {
      const bCurrent = b.id === selectedProjectId ? 1 : 0;
      const aCurrent = a.id === selectedProjectId ? 1 : 0;
      if (bCurrent !== aCurrent) return bCurrent - aCurrent;
      const bScoped = historyScopeProjectIdSet.has(b.id) ? 1 : 0;
      const aScoped = historyScopeProjectIdSet.has(a.id) ? 1 : 0;
      if (bScoped !== aScoped) return bScoped - aScoped;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
    });

    for (const project of orderedProjects) {
      const [wslHashes, winHashes] = await Promise.all([
        project.wslPath ? deriveGeminiProjectHashCandidatesFromPath(project.wslPath) : Promise.resolve([] as string[]),
        project.winPath ? deriveGeminiProjectHashCandidatesFromPath(project.winPath) : Promise.resolve([] as string[]),
      ]);
      const hashes = new Set([...wslHashes, ...winHashes].map((item) => String(item || "").trim().toLowerCase()).filter(Boolean));
      if (!hashes.has(hash)) continue;
      upsertProjectGeminiHashOwner(hash, project.id);
      return createHistoryProjectMatch(project);
    }
    return null;
  }, [createHistoryProjectMatch, historyScopeProjectIdSet, projectsById, resolveHistorySessionProjectMatchWithOwners, selectedProjectId, upsertProjectGeminiHashOwner]);
  /**
   * 按 filePath 或 id 在当前历史列表中定位单条会话，供同步/异步动作解析复用。
   */
  const findHistorySessionEntry = useCallback((filePath?: string, preferredSession?: HistorySession | null): HistorySession | undefined => {
    if (preferredSession) return preferredSession;
    const key = String(filePath || "").trim();
    if (!key) return undefined;
    return historySessionsRef.current.find((item) => item.filePath === key)
      || historySessionsRef.current.find((item) => item.id === key);
  }, []);
  /**
   * 为历史详情/恢复动作解析目标会话与目标项目；若无法确认归属，则返回空项目，避免误落到错误仓库。
   */
  const resolveHistoryActionTarget = useCallback((
    filePath?: string,
    preferredSession?: HistorySession | null,
    options?: ResolveHistoryActionTargetOptions,
  ): HistoryActionTarget => {
    const session = findHistorySessionEntry(filePath, preferredSession);
    const projectMatch = session ? resolveHistorySessionProjectMatch(session) : null;
    const fallbackProject = options?.allowSelectedProjectFallback
      ? ((selectedProjectId ? (projectsById.get(selectedProjectId) || null) : null) || selectedProject || null)
      : null;
    const project = projectMatch ? (projectsById.get(projectMatch.projectId) || null) : fallbackProject;
    return {
      session: session || undefined,
      project,
      projectMatch,
    };
  }, [findHistorySessionEntry, projectsById, resolveHistorySessionProjectMatch, selectedProject, selectedProjectId]);
  /**
   * 为用户动作异步解析历史目标项目；同步命中失败时再按需补算 Gemini projectHash 归属。
   */
  const resolveHistoryActionTargetAsync = useCallback(async (
    filePath?: string,
    preferredSession?: HistorySession | null,
    options?: ResolveHistoryActionTargetOptions,
  ): Promise<HistoryActionTarget> => {
    const session = findHistorySessionEntry(filePath, preferredSession);
    let projectMatch = session ? resolveHistorySessionProjectMatch(session) : null;
    if (!projectMatch && session) {
      projectMatch = await resolveHistorySessionProjectMatchAsync(session);
    }
    const fallbackProject = options?.allowSelectedProjectFallback
      ? ((selectedProjectId ? (projectsById.get(selectedProjectId) || null) : null) || selectedProject || null)
      : null;
    const project = projectMatch ? (projectsById.get(projectMatch.projectId) || null) : fallbackProject;
    return {
      session: session || undefined,
      project,
      projectMatch,
    };
  }, [findHistorySessionEntry, projectsById, resolveHistorySessionProjectMatch, resolveHistorySessionProjectMatchAsync, selectedProject, selectedProjectId]);
  /**
   * 将侧栏项目选中态同步到历史会话的真实归属，供跨项目跳转与继续会话复用。
   */
  const syncHistoryTargetProjectSelection = useCallback((project: Project | null, projectMatch?: HistoryProjectMatch | null): void => {
    if (!project) return;
    const hidden = !!projectMatch?.hidden;
    if (hidden && !showHiddenProjects) setShowHiddenProjects(true);
    if (project.id !== selectedProjectId) setSelectedProjectId(project.id);
    revealProjectRowInSidebar(project.id);
  }, [revealProjectRowInSidebar, selectedProjectId, showHiddenProjects]);

  /**
   * 将历史详情立即写入目标项目当前窗口的对应标签页。
   */
  const applyHistoryViewSelection = useCallback((
    sessionId: string,
    groupKey: string,
    projectId: string,
    preferredTabId?: string | null,
  ): void => {
    const projectTabs = (tabsByProject[projectId] || []).filter((tab) => isTabOwnedByWindow(tab, currentWindowId));
    const preferredOwnerTabId = preferredTabId && projectTabs.some((tab) => tab.id === preferredTabId)
      ? preferredTabId
      : null;
    const rememberedOwnerTabId = activeTabByProject[projectId];
    const ownerTabId = preferredOwnerTabId
      || (rememberedOwnerTabId && projectTabs.some((tab) => tab.id === rememberedOwnerTabId) ? rememberedOwnerTabId : null);
    setSelectedHistoryDir(groupKey, ownerTabId, projectId);
    setSelectedHistoryId(sessionId, ownerTabId, projectId);
    setCenterMode("history", projectId);
  }, [activeTabByProject, currentWindowId, setCenterMode, setSelectedHistoryDir, setSelectedHistoryId, tabsByProject]);

  /**
   * 打开指定历史记录，并在需要时切换左侧项目到其真实归属。
   */
  const openHistorySession = useCallback(async (
    session: HistorySession,
    groupKey?: string | null,
    historyTabId?: string | null,
  ): Promise<void> => {
    try { suppressAutoSelectRef.current = false; } catch {}
    const nextSeq = historyOpenResolveSeqRef.current + 1;
    historyOpenResolveSeqRef.current = nextSeq;
    const resolvedGroupKey = groupKey || historyTimelineGroupKey(session, new Date());
    const initialOwnerTabId = historyTabId === undefined ? historySelectionOwnerTabIdRef.current : historyTabId;
    if (historyTabId === undefined && initialOwnerTabId)
      historyFollowTabIdsRef.current.delete(initialOwnerTabId);
    const initialOwnerProjectId = String(
      (initialOwnerTabId ? tabProjectRef.current[initialOwnerTabId] : "") || selectedProjectId,
    ).trim();
    logHistoryProjectResolution(`open id=${session.id} file=${String(session.filePath || "")} dirKey=${String(session.dirKey || "")} selectedProjectId=${String(selectedProjectId || "")}`);
    const synchronousTarget = resolveHistoryActionTarget(session.filePath || session.id, session);
    if (synchronousTarget.project && synchronousTarget.projectMatch) {
      applyHistoryViewSelection(session.id, resolvedGroupKey, synchronousTarget.project.id, initialOwnerTabId);
      syncHistoryTargetProjectSelection(synchronousTarget.project, synchronousTarget.projectMatch);
      return;
    }
    if (historyTabId !== undefined && initialOwnerProjectId)
      applyHistoryViewSelection(session.id, resolvedGroupKey, initialOwnerProjectId, initialOwnerTabId);
    const { project, projectMatch } = await resolveHistoryActionTargetAsync(session.filePath || session.id, session);
    if (historyOpenResolveSeqRef.current !== nextSeq) return;
    logHistoryProjectResolution(
      `resolved id=${session.id} dirKey=${String(session.dirKey || "")} matchedProjectId=${String(projectMatch?.projectId || "")} matchedProjectName=${String(projectMatch?.projectName || "")} resolvedProjectPath=${String(project?.winPath || "")} selectedProjectId=${String(selectedProjectId || "")}`,
    );
    if (project && projectMatch) {
      applyHistoryViewSelection(session.id, resolvedGroupKey, project.id, initialOwnerTabId);
      syncHistoryTargetProjectSelection(project, projectMatch);
    }
    else {
      if (historyTabId === undefined && initialOwnerProjectId)
        applyHistoryViewSelection(session.id, resolvedGroupKey, initialOwnerProjectId, initialOwnerTabId);
      logHistoryProjectResolution(`no-match id=${session.id} dirKey=${String(session.dirKey || "")} file=${String(session.filePath || "")}`);
    }
  }, [applyHistoryViewSelection, logHistoryProjectResolution, resolveHistoryActionTarget, resolveHistoryActionTargetAsync, selectedProjectId, syncHistoryTargetProjectSelection]);
  /**
   * 拉取指定历史范围的一页记录。
   */
  const fetchHistoryPage = useCallback(async (descriptor: HistoryScopeDescriptor, limit: number, after?: HistoryPageCursor, verifyPage = false) => {
    const args = {
      scope: descriptor.effectiveScope,
      projectWslPath: descriptor.primaryProject?.wslPath,
      projectWinPath: descriptor.primaryProject?.winPath,
      groupProjectWslPaths: descriptor.scopeProjects.map((project) => String(project.wslPath || "").trim()),
      groupProjectWinPaths: descriptor.scopeProjects.map((project) => String(project.winPath || "").trim()),
      limit,
      after,
      verifyPage,
      preferIndex: !after && !verifyPage,
      favoritesOnly: descriptor.favoritesOnly,
    };
    const changes = { scopeKey: descriptor.cacheKey, items: new Map<string, HistorySession | null>() };
    historyPageChangesRef.current = changes;
    try {
      // 删除可能先于旧快照到达；用原边界重查，避免恢复已删项或跳过这一页。
      for (let attempt = 0; attempt < 2; attempt++) {
        const revision = historyRemovalRevisionRef.current;
        const res = await window.host.history.list(args);
        if (revision !== historyRemovalRevisionRef.current) {
          changes.items.clear();
          continue;
        }
        if (!res?.ok || !Array.isArray(res.sessions)) break;
        const page: HistoryBrowsePage = {
          sessions: res.sessions.map(mapHistoryListItemToSession),
          nextCursor: res.nextCursor,
          summaryPending: res.summaryPending,
        };
        return { page, changes: changes.items };
      }
      throw new Error("history.list failed");
    } finally {
      if (historyPageChangesRef.current === changes) historyPageChangesRef.current = null;
    }
  }, [mapHistoryListItemToSession]);

  const historySearchText = historyQuery.trim().slice(0, 512).toLowerCase();
  const historySearchRefreshOnIndexRef = useRef(false);
  const historySearchRefreshTimerRef = useRef<number | undefined>(undefined);
  const historySearchKey = JSON.stringify([historyScopeDescriptor.cacheKey, historySearchText]);
  const historyBodySearchKey = JSON.stringify([historySearchKey, historyInvalidateNonce, historyRemovalRevision]);
  const activeHistorySearch = historySearchResult?.key === historySearchKey ? historySearchResult : null;
  const activeHistoryBodySearch = historyContentSearch && historyBodySearchResult?.key === historyBodySearchKey ? historyBodySearchResult : null;
  const bodyMatchedHistorySessions = useMemo(() => new Set(activeHistoryBodySearch?.sessions.map((session) => historySessionPageCursor(session).key)), [activeHistoryBodySearch]);

  /** 删除先于异步响应生效，两路搜索都不能重新显示旧快照。 */
  const removeHistorySearchSessions = useCallback((wasDeleted: (session: HistorySession) => boolean) => {
    const revision = ++historyRemovalRevisionRef.current;
    if (historySearchRefreshOnIndexRef.current) setHistoryRemovalRevision(revision);
    clearHistoryCache();
    if (openedHistorySessionRef.current && wasDeleted(openedHistorySessionRef.current.session))
      openedHistorySessionRef.current = null;
    /** 从已经显示的结果中立即移除记录。 */
    const prune = (result: HistorySearchResult | null) => {
      if (!result?.sessions.some(wasDeleted)) return result;
      return { ...result, sessions: result.sessions.filter((session) => !wasDeleted(session)) };
    };
    setHistorySearchResult(prune);
    setHistoryBodySearchResult(prune);
  }, [clearHistoryCache]);

  useLayoutEffect(() => {
    historySearchRefreshOnIndexRef.current = showHistoryPanel && !!historySearchText;
  }, [showHistoryPanel, historySearchText]);
  useEffect(() => () => {
    window.clearTimeout(historySearchRefreshTimerRef.current);
    historySearchRefreshTimerRef.current = undefined;
  }, []);

  /** 合并一批索引更新，切换选中行时仍会刷新正在看的摘要。 */
  const refreshHistorySearch = useCallback(() => {
    if (!historySearchRefreshOnIndexRef.current || historySearchRefreshTimerRef.current !== undefined) return;
    historySearchRefreshTimerRef.current = window.setTimeout(() => {
      historySearchRefreshTimerRef.current = undefined;
      if (historySearchRefreshOnIndexRef.current) setHistorySearchRevision((value) => value + 1);
    }, 800);
  }, []);

  /** 摘要与正文独立请求，索引更新只重查摘要。 */
  const scheduleHistorySearch = useCallback((
    contentSearch: boolean,
    apply: (result: HistorySearchResult) => void,
  ) => {
    const descriptor = historyScopeDescriptorRef.current;
    const revision = historyRemovalRevisionRef.current;
    const key = contentSearch ? historyBodySearchKey : historySearchKey;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const files = contentSearch ? new Map<string, string>() : null;
      if (files) historyBodyFilesRef.current = files;
      try {
        const result = await window.host.history.list({
          scope: descriptor.effectiveScope,
          projectWslPath: descriptor.primaryProject?.wslPath,
          projectWinPath: descriptor.primaryProject?.winPath,
          groupProjectWslPaths: descriptor.scopeProjects.map((project) => String(project.wslPath || "").trim()),
          groupProjectWinPaths: descriptor.scopeProjects.map((project) => String(project.winPath || "").trim()),
          favoritesOnly: descriptor.favoritesOnly,
          query: historySearchText,
          contentSearch,
        });
        if (cancelled || revision !== historyRemovalRevisionRef.current) return;
        if (!result.ok || !result.sessions) throw new Error(result.error || "history search failed");
        const sessions = result.sessions.map(mapHistoryListItemToSession).filter((session) => {
          const currentFile = files?.get(historySessionKey(session));
          return currentFile === undefined || currentFile === session.filePath;
        });
        apply({ key, bodyStatus: result.bodyStatus,
          summaryPending: result.summaryPending, searchLimited: result.searchLimited,
          sessions });
      } catch {
        if (!cancelled && revision === historyRemovalRevisionRef.current)
          apply({ key, sessions: [], ...(contentSearch ? { bodyStatus: "unavailable" } : { error: true }) });
      } finally {
        if (files && historyBodyFilesRef.current === files) historyBodyFilesRef.current = null;
      }
    }, 220);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [historySearchText, historySearchKey, historyBodySearchKey, mapHistoryListItemToSession]);

  useEffect(() => {
    if (!showHistoryPanel || !historySearchText) {
      setHistorySearchResult(null);
      return;
    }
    return scheduleHistorySearch(false, setHistorySearchResult);
  }, [showHistoryPanel, historySearchText, historyInvalidateNonce, historyRemovalRevision, historySearchRevision, scheduleHistorySearch]);

  useEffect(() => {
    setHistoryBodySearchResult(null);
    if (!showHistoryPanel || !historySearchText || !historyContentSearch) return;
    return scheduleHistorySearch(true, setHistoryBodySearchResult);
  }, [showHistoryPanel, historySearchText, historyContentSearch, scheduleHistorySearch]);

  /**
   * 解析终端标签的项目、引擎与线程信息，生成可用于校验预取缓存的稳定上下文。
   */
  const resolveHistoryTabLookupContext = useCallback((tabId: string): HistoryTabLookupContext | null => {
    const safeTabId = String(tabId || "").trim();
    if (!safeTabId) return null;

    let projectId = String(tabProjectRef.current[safeTabId] || "").trim();
    let tab = projectId
      ? (tabsByProjectRef.current[projectId] || []).find((item) => item.id === safeTabId)
      : undefined;
    if (!tab) {
      for (const [candidateProjectId, tabs] of Object.entries(tabsByProjectRef.current)) {
        const candidate = (tabs || []).find((item) => item.id === safeTabId);
        if (!candidate) continue;
        projectId = candidateProjectId;
        tab = candidate;
        break;
      }
    }
    const project = projectsRef.current.find((item) => item.id === projectId) || null;
    if (!tab || !project) return null;
    const activeTurnStartedAt = Number(historyActiveTurnStartedAtByTabRef.current[safeTabId]);
    const hasActiveDiscovery = Number.isFinite(activeTurnStartedAt) && activeTurnStartedAt > 0;
    const threadId = String(agentSessionIdByTabRef.current[safeTabId] || tab.historySessionId || "").trim().toLowerCase();
    const signature = JSON.stringify([
      project.id,
      project.wslPath,
      project.winPath,
      tab.providerId,
      Number(tab.createdAt || 0),
      hasActiveDiscovery ? activeTurnStartedAt : 0,
      threadId,
    ]);
    return { tabId: safeTabId, projectId, tab, project, signature };
  }, []);

  /**
   * 保留正在阅读或由终端绑定的会话，避免分页更新中断详情。
   */
  const retainBoundHistorySessionInList = useCallback((sessions: HistorySession[], scopeKey: string): HistorySession[] => {
    if (selectedHistoryCacheKeyRef.current !== scopeKey) return sessions;

    const ownerTabId = historySelectionOwnerTabIdRef.current;
    const projectId = historySelectionProjectIdRef.current;
    const selectedHistoryId = getTabHistoryViewState(
      tabHistoryViewStateByKeyRef.current,
      ownerTabId,
      projectId,
    ).selectedHistoryId;
    const opened = openedHistorySessionRef.current;
    if (opened?.scopeKey === scopeKey && opened.session.id === selectedHistoryId && !sessions.some((item) => item.id === selectedHistoryId))
      sessions = mergeHistorySessions(sessions, [opened.session]);
    if (!ownerTabId) return sessions;
    const context = resolveHistoryTabLookupContext(ownerTabId);
    const boundEntry = historyMatchByTabRef.current[ownerTabId];
    if (!context || !boundEntry || context.signature !== boundEntry.signature) return sessions;
    if (!shouldMergeHistoryPrefetchIntoVisibleList(context.projectId, historyScopeDescriptorRef.current)) return sessions;
    if (String(boundEntry.match.id || "").trim() !== String(selectedHistoryId || "").trim()) return sessions;
    return mergeHistorySessions(sessions, [boundEntry.match]);
  }, [mergeHistorySessions, resolveHistoryTabLookupContext]);

  /**
   * 收集其他终端标签已经占用的会话 ID，避免并行标签把同一历史记录绑定两次。
   */
  const collectHistorySessionIdsBoundToOtherTabs = useCallback((tabId: string): string[] => {
    const safeTabId = String(tabId || "").trim();
    const sessionIds = new Set<string>();
    for (const tabs of Object.values(tabsByProjectRef.current)) {
      for (const tab of tabs || []) {
        if (tab.id === safeTabId) continue;
        const storedSessionId = String(tab.historySessionId || "").trim();
        const runtimeSessionId = String(agentSessionIdByTabRef.current[tab.id] || "").trim();
        if (storedSessionId) sessionIds.add(storedSessionId);
        if (runtimeSessionId) sessionIds.add(runtimeSessionId);
      }
    }
    return Array.from(sessionIds);
  }, []);

  /**
   * 查看终端历史时跟随晚到的绑定；用户手动选择其他历史后停止跟随。
   */
  const revealPendingHistoryMatch = useCallback((context: HistoryTabLookupContext, match: HistorySession): void => {
    if (historySelectionProjectIdRef.current !== context.projectId) return;
    if (historySelectionOwnerTabIdRef.current !== context.tabId) return;
    if (getProjectCenterViewState(projectCenterViewStateByIdRef.current, context.projectId).mode !== "history") return;
    const viewState = getTabHistoryViewState(
      tabHistoryViewStateByKeyRef.current,
      context.tabId,
      context.projectId,
    );
    if (viewState.selectedHistoryId && !historyFollowTabIdsRef.current.has(context.tabId)) return;
    if (viewState.selectedHistoryId === match.id) return;
    const groupKey = historyTimelineGroupKey(match, new Date());
    setExpandedGroups((current) => ({ ...current, [groupKey]: true }));
    setSelectedHistoryDir(groupKey, context.tabId, context.projectId);
    setSelectedHistoryId(match.id, context.tabId, context.projectId);
    requestHistoryDetailBottom(context.tabId, context.projectId, match.id);
  }, [requestHistoryDetailBottom, setSelectedHistoryDir, setSelectedHistoryId]);

  /**
   * 使用一组已知历史摘要解析并固化指定标签的会话绑定。
   */
  const resolveHistoryBindingForTab = useCallback((
    context: HistoryTabLookupContext,
    sessions: HistorySession[],
    mergeIntoVisibleList: boolean,
  ): HistoryTabMatchCacheEntry | null => {
    const currentContext = resolveHistoryTabLookupContext(context.tabId);
    if (!currentContext || currentContext.signature !== context.signature) return null;
    const currentSessionId = String(
      agentSessionIdByTabRef.current[currentContext.tabId] || currentContext.tab.historySessionId || "",
    ).trim();
    const activeTurnStartedAt = Number(historyActiveTurnStartedAtByTabRef.current[currentContext.tabId]);
    const hasActiveDiscovery = Number.isFinite(activeTurnStartedAt) && activeTurnStartedAt > 0;
    const match = findBestHistorySessionForTab(sessions, {
      providerId: currentContext.tab.providerId,
      threadId: hasActiveDiscovery ? undefined : currentSessionId,
      tabCreatedAt: currentContext.tab.createdAt,
      activeTurnStartedAt: hasActiveDiscovery ? activeTurnStartedAt : undefined,
      currentSessionId,
      excludedSessionIds: collectHistorySessionIdsBoundToOtherTabs(currentContext.tabId),
    });
    if (
      mergeIntoVisibleList
      && shouldMergeHistoryPrefetchIntoVisibleList(currentContext.projectId, historyScopeDescriptorRef.current)
    )
      setHistorySessions((current) => mergeHistorySessions(current, sessions));
    if (!match) {
      const cached = historyMatchByTabRef.current[currentContext.tabId];
      return cached?.signature === currentContext.signature ? cached : null;
    }
    const bindingSessionId = String(
      hasActiveDiscovery
        ? (match.resumeId || match.id || "")
        : (currentSessionId || match.resumeId || match.id || ""),
    ).trim();
    if (!bindingSessionId || !bindHistorySessionIdToTab(
      currentContext.tabId,
      bindingSessionId,
      hasActiveDiscovery && Date.parse(match.date) >= activeTurnStartedAt,
    )) return null;
    const boundContext = resolveHistoryTabLookupContext(currentContext.tabId);
    if (!boundContext) return null;
    const entry: HistoryTabMatchCacheEntry = { signature: boundContext.signature, sessions, match };
    historyMatchByTabRef.current[boundContext.tabId] = entry;
    if (!historyActiveTurnStartedAtByTabRef.current[boundContext.tabId])
      clearHistoryBindingRetry(boundContext.tabId);
    revealPendingHistoryMatch(boundContext, match);
    return entry;
  }, [bindHistorySessionIdToTab, clearHistoryBindingRetry, collectHistorySessionIdsBoundToOtherTabs, mergeHistorySessions, resolveHistoryTabLookupContext, revealPendingHistoryMatch]);

  /**
   * 直接使用索引事件携带的增量摘要绑定等待中的标签，避免再次请求完整历史列表。
   */
  const bindPendingHistoryFromIndexItems = useCallback((items: any[]): void => {
    if (!Array.isArray(items) || items.length === 0) return;
    const sessions = items.map((item) => mapHistoryListItemToSession(item));
    const now = Date.now();
    for (const [tabId, state] of Array.from(historyBindingRetryByTabRef.current.entries())) {
      if (state.expiresAt <= now) {
        clearHistoryBindingRetry(tabId);
        continue;
      }
      const context = resolveHistoryTabLookupContext(tabId);
      if (!context) {
        clearHistoryBindingRetry(tabId);
        continue;
      }
      const candidates = sessions.filter((session) => {
        const projectMatch = resolveHistorySessionProjectMatchWithOwners(
          session,
          projectGeminiHashOwnersRef.current,
        );
        return projectMatch?.projectId === context.projectId;
      });
      if (candidates.length === 0) continue;
      resolveHistoryBindingForTab(context, candidates, false);
    }
  }, [clearHistoryBindingRetry, mapHistoryListItemToSession, resolveHistoryBindingForTab, resolveHistorySessionProjectMatchWithOwners, resolveHistoryTabLookupContext]);

  /**
   * 在后台查找并缓存终端对应的历史会话；相同标签与上下文的并发请求会自动合并。
   */
  const prefetchHistoryForTab = useCallback(async (
    tabId: string,
    forceRefresh: boolean = false,
  ): Promise<HistoryTabMatchCacheEntry | null> => {
    const context = resolveHistoryTabLookupContext(tabId);
    if (!context) return null;
    const cached = historyMatchByTabRef.current[context.tabId];
    if (!forceRefresh && cached?.signature === context.signature) return cached;

    const inFlightKey = `${context.tabId}\n${context.signature}`;
    const existingRequest = historyPrefetchInFlightRef.current.get(inFlightKey);
    if (existingRequest) return existingRequest;

    const request = lookupHistoryWithStableContext({
      getContext: () => resolveHistoryTabLookupContext(tabId),
      load: async (context): Promise<HistorySession[]> => {
        const activeTurnStartedAt = Number(historyActiveTurnStartedAtByTabRef.current[context.tabId]);
        const hasActiveDiscovery = Number.isFinite(activeTurnStartedAt) && activeTurnStartedAt > 0;
        const recoverySessionId = String(agentSessionIdByTabRef.current[context.tabId] || context.tab.historySessionId || "").trim();
        const recoveryHint = hasActiveDiscovery || recoverySessionId
          ? {
              providerId: context.tab.providerId,
              threadId: context.tab.providerId === "codex" ? recoverySessionId || undefined : undefined,
              sessionId: context.tab.providerId === "codex" ? undefined : recoverySessionId || undefined,
              cwd: context.project.wslPath || context.project.winPath,
              startedAt: hasActiveDiscovery ? activeTurnStartedAt : undefined,
            }
          : undefined;
        const result = await window.host.history.list({
          scope: "current_project",
          projectWslPath: context.project.wslPath,
          projectWinPath: context.project.winPath,
          limit: 250,
          offset: 0,
          recoveryHint,
        });
        if (!(result?.ok && Array.isArray(result.sessions))) throw new Error("history.list failed");
        return mergeHistorySessions(
          result.sessions.map((item: any) => mapHistoryListItemToSession(item)),
          result.matchedSession ? [mapHistoryListItemToSession(result.matchedSession)] : [],
        );
      },
      resolve: (context, sessions) => resolveHistoryBindingForTab(context, sessions, true),
    });
    historyPrefetchInFlightRef.current.set(inFlightKey, request);
    try {
      return await request;
    } finally {
      if (historyPrefetchInFlightRef.current.get(inFlightKey) === request)
        historyPrefetchInFlightRef.current.delete(inFlightKey);
    }
  }, [mapHistoryListItemToSession, mergeHistorySessions, resolveHistoryBindingForTab, resolveHistoryTabLookupContext]);

  /**
   * 为指定终端标签查找并打开其对应历史会话，优先使用预取结果实现即时响应。
   */
  const openHistoryForTab = useCallback(async (tabId: string): Promise<void> => {
    const safeTabId = String(tabId || "").trim();
    if (!safeTabId || historyOpenInFlightTabIdsRef.current.has(safeTabId)) return;
    const context = resolveHistoryTabLookupContext(safeTabId);
    if (!context) {
      setNoticeDialog({
        open: true,
        title: String(t("terminal:viewSessionHistory")),
        message: String(t("terminal:historySessionNotFound")),
      });
      return;
    }

    const cached = historyMatchByTabRef.current[safeTabId];
    historyFollowTabIdsRef.current.add(safeTabId);
    historyOpenInFlightTabIdsRef.current.add(safeTabId);
    try {
      if (cached?.signature === context.signature) {
        const groupKey = historyTimelineGroupKey(cached.match, new Date());
        if (shouldMergeHistoryPrefetchIntoVisibleList(context.projectId, historyScopeDescriptorRef.current))
          setHistorySessions((current) => mergeHistorySessions(current, cached.sessions));
        setExpandedGroups((current) => ({ ...current, [groupKey]: true }));
        prefetchHistoryForTabSilently(safeTabId, true);
        await openHistorySession(cached.match, groupKey, safeTabId);
        requestHistoryDetailBottom(safeTabId, context.projectId, cached.match.id);
        return;
      }

      setCenterMode("history", context.projectId);
      setSelectedHistoryDir(null, safeTabId, context.projectId);
      setSelectedHistoryId(null, safeTabId, context.projectId);
      const prefetched = await prefetchHistoryForTab(safeTabId, true);
      if (!historyFollowTabIdsRef.current.has(safeTabId)) return;
      if (!prefetched) {
        const boundSessionId = String(
          agentSessionIdByTabRef.current[safeTabId] || context.tab.historySessionId || "",
        ).trim();
        const activeTurnStartedAt = Number(historyActiveTurnStartedAtByTabRef.current[safeTabId]);
        if (shouldWaitForHistorySessionBinding(boundSessionId, activeTurnStartedAt)) {
          // 新会话文件可能晚于终端启动落盘，保持等待并由索引事件自动选中，避免提前误报未找到。
          scheduleHistoryBindingRetry(safeTabId);
          return;
        }
        setNoticeDialog({
          open: true,
          title: String(t("terminal:viewSessionHistory")),
          message: String(t("terminal:historySessionNotFound")),
        });
        return;
      }

      const groupKey = historyTimelineGroupKey(prefetched.match, new Date());
      setExpandedGroups((current) => ({ ...current, [groupKey]: true }));
      await openHistorySession(prefetched.match, groupKey, safeTabId);
      requestHistoryDetailBottom(safeTabId, context.projectId, prefetched.match.id);
    } catch (error) {
      console.warn("open terminal history failed", error);
      setNoticeDialog({
        open: true,
        title: String(t("terminal:viewSessionHistory")),
        message: String(t("terminal:historySessionLoadFailed")),
      });
    } finally {
      historyOpenInFlightTabIdsRef.current.delete(safeTabId);
    }
  }, [mergeHistorySessions, openHistorySession, prefetchHistoryForTab, prefetchHistoryForTabSilently, requestHistoryDetailBottom, resolveHistoryTabLookupContext, scheduleHistoryBindingRetry, setCenterMode, setSelectedHistoryDir, setSelectedHistoryId, t]);

  useEffect(() => {
    openHistoryForTabRef.current = openHistoryForTab;
    prefetchHistoryForTabRef.current = prefetchHistoryForTab;
    return () => {
      if (openHistoryForTabRef.current === openHistoryForTab)
        openHistoryForTabRef.current = null;
      if (prefetchHistoryForTabRef.current === prefetchHistoryForTab)
        prefetchHistoryForTabRef.current = null;
    };
  }, [openHistoryForTab, prefetchHistoryForTab]);
  /**
   * 续页前先核对临时首屏，避免把稀疏缓存当作完整的分页起点。
   */
  const loadMoreHistorySessions = useCallback(async (): Promise<number> => {
    const { nextCursor: after, summaryPending } = historyBrowsePageRef.current;
    if (!after && !summaryPending) return 0;
    if (historyLoadingMoreRef.current || historyRefreshingRef.current) return 0;
    const descriptor = historyScopeDescriptorRef.current;
    const targetProjectKey = selectedHistoryCacheKeyRef.current;
    if (!targetProjectKey || targetProjectKey !== historyLoadedScopeRef.current) return 0;
    const request = ++historyPageRequestRef.current;
    historyLoadingMoreRef.current = true;
    setHistoryLoadingMore(true);
    setHistoryLoadMoreFailed(false);
    try {
      const capacity = historyPageCapacityRef.current + (after ? HISTORY_PAGE_SIZE : 0);
      const verifyPage = !after || after.provisional === true;
      const { page, changes } = await fetchHistoryPage(descriptor, verifyPage ? capacity : HISTORY_PAGE_SIZE, after, verifyPage);
      if (request !== historyPageRequestRef.current || targetProjectKey !== selectedHistoryCacheKeyRef.current) return 0;
      historyPageCapacityRef.current = capacity;
      if (verifyPage) {
        const verified = applyHistoryIndexChanges(page, changes, capacity);
        const sessions = retainBoundHistorySessionInList(verified.sessions, targetProjectKey);
        setHistoryCache(targetProjectKey, verified);
        setHistoryBrowsePage({ ...verified, sessions });
        reconcileLatestHistorySelection(sessions, targetProjectKey);
        return page.sessions.length;
      }
      const sessions = page.sessions.flatMap((session) => {
        const current = changes.get(historySessionKey(session));
        return current === null ? [] : [current ?? session];
      });
      setHistoryBrowsePage((current) => {
        // 补录挤掉页尾时，仍须从新边界续页，不能跳过被挤掉的记录。
        if (current.nextCursor && compareHistoryPageCursors(current.nextCursor, after) < 0) return current;
        const next = { ...page, sessions: mergeHistorySessions(current.sessions, sessions) };
        setHistoryCache(targetProjectKey, next);
        return next;
      });
      return page.sessions.length;
    } catch (e) {
      console.warn("history.loadMore failed", e);
      if (request === historyPageRequestRef.current) setHistoryLoadMoreFailed(true);
      return 0;
    } finally {
      if (request === historyPageRequestRef.current) {
        historyLoadingMoreRef.current = false;
        setHistoryLoadingMore(false);
      }
    }
  }, [applyHistoryIndexChanges, fetchHistoryPage, HISTORY_PAGE_SIZE, mergeHistorySessions, reconcileLatestHistorySelection, retainBoundHistorySessionInList, setHistoryCache]);

  /** 记录正在打开的会话，避免分页或补录中断详情。 */
  const openHistorySidebarSession = useCallback((session: HistorySession, groupKey?: string) => {
    const bodyMatch = bodyMatchedHistorySessions.has(historySessionPageCursor(session).key);
    setHistoryDetailSearchRequest(bodyMatch ? { sessionId: session.id, query: historySearchText } : null);
    openedHistorySessionRef.current = { scopeKey: selectedHistoryCacheKeyRef.current, session };
    if (historySearchText)
      setHistorySessions((current) => mergeHistorySessions(current, [session]));
    void openHistorySession(session, groupKey);
  }, [bodyMatchedHistorySessions, historySearchText, mergeHistorySessions, openHistorySession]);

  /** 滚到接近末尾时才续页；折叠分组导致列表无法滚动时仍接受向下操作。 */
  const continueHistoryBrowsing = useCallback((element: HTMLDivElement) => {
    if (historySearchText || historyLoadMoreFailed || !historyBrowsePageRef.current.nextCursor) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= 160) void loadMoreHistorySessions();
  }, [historySearchText, historyLoadMoreFailed, loadMoreHistorySessions]);

  // Auto-adjust history context menu position to stay within viewport (pre-paint to avoid visible jump)
  useLayoutEffect(() => {
    if (!historyCtxMenu.show) return;
    const margin = 8;
    const adjust = () => {
      try {
        const el = historyCtxMenuRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        let left = historyCtxMenu.x;
        let top = historyCtxMenu.y;
        const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
        const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
        if (left > maxLeft) left = maxLeft;
        if (top > maxTop) top = maxTop;
        if (left < margin) left = margin;
        if (top < margin) top = margin;
        if (left !== historyCtxMenu.x || top !== historyCtxMenu.y) {
          setHistoryCtxMenu((m) => ({ ...m, x: left, y: top }));
        }
      } catch {}
    };
    adjust();
    const onResize = () => adjust();
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); };
  }, [historyCtxMenu.show, historyCtxMenu.x, historyCtxMenu.y]);

  // 项目右键菜单高度会随项目级规则入口异步变化，需要在菜单项数量变化后重新限制位置。
  useLayoutEffect(() => {
    if (!projectCtxMenu.show) return;
    const margin = 8;
    const adjust = () => {
      try {
        const el = projectCtxMenuRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        let left = projectCtxMenu.x;
        let top = projectCtxMenu.y;
        const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
        const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
        if (left > maxLeft) left = maxLeft;
        if (top > maxTop) top = maxTop;
        if (left < margin) left = margin;
        if (top < margin) top = margin;
        if (left !== projectCtxMenu.x || top !== projectCtxMenu.y) {
          setProjectCtxMenu((m) => ({ ...m, x: left, y: top }));
        }
      } catch {}
    };
    adjust();
    const onResize = () => adjust();
    window.addEventListener('resize', onResize);
    return () => { window.removeEventListener('resize', onResize); };
  }, [projectCtxMenu.show, projectCtxMenu.x, projectCtxMenu.y, projectCtxRuleEntries.length]);

  // Auto-adjust agent timer context menu position to stay within viewport (pre-paint to avoid visible jump)
  useLayoutEffect(() => {
    if (!agentTurnCtxMenu.show) return;
    const margin = 8;
    const adjust = () => {
      try {
        const el = agentTurnCtxMenuRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        let left = agentTurnCtxMenu.x;
        let top = agentTurnCtxMenu.y;
        const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
        const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
        if (left > maxLeft) left = maxLeft;
        if (top > maxTop) top = maxTop;
        if (left < margin) left = margin;
        if (top < margin) top = margin;
        if (left !== agentTurnCtxMenu.x || top !== agentTurnCtxMenu.y) {
          setAgentTurnCtxMenu((m) => ({ ...m, x: left, y: top }));
        }
      } catch {}
    };
    adjust();
    const onResize = () => adjust();
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("resize", onResize); };
  }, [agentTurnCtxMenu.show, agentTurnCtxMenu.x, agentTurnCtxMenu.y]);

  // Settings
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Provider：决定后续“新建/启动”的命令与环境（与设置面板一致，且可扩展）
  const [activeProviderId, setActiveProviderId] = useState<string>("codex");
  const [providerItems, setProviderItems] = useState<ProviderItem[]>([
    { id: "codex" },
    { id: "claude" },
    { id: "gemini" },
    { id: "antigravity" },
    { id: "grok" },
  ]);
  const providerItemById = useMemo(() => buildProviderItemIndex(providerItems), [providerItems]);
  const [providerEnvById, setProviderEnvById] = useState<Record<string, Required<ProviderEnv>>>(() => ({
    codex: { terminal: "wsl", distro: "Ubuntu-24.04" },
    claude: { terminal: "wsl", distro: "Ubuntu-24.04" },
    gemini: { terminal: "wsl", distro: "Ubuntu-24.04" },
    antigravity: { terminal: "wsl", distro: "Ubuntu-24.04" },
    grok: { terminal: "wsl", distro: "Ubuntu-24.04" },
  }));
  const activeProviderIdRef = useRef(activeProviderId);
  const providerItemsRef = useRef(providerItems);
  const providerEnvByIdRef = useRef(providerEnvById);
  const providerSwitchSeqRef = useRef(0);
  const providerSettingsPersistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const [wslDistro, setWslDistro] = useState("Ubuntu-24.04");
  // 基础命令（默认 'codex'），不做 tmux 包装，直接在 WSL 中执行。
  const [codexCmd, setCodexCmd] = useState("codex");
  // Claude Code：是否读取 agent-*.jsonl 等不推荐历史（仅影响历史索引/预览）。
  const [claudeCodeReadAgentHistory, setClaudeCodeReadAgentHistory] = useState<boolean>(false);
  const [claudeCodeDisableNonessentialTraffic, setClaudeCodeDisableNonessentialTraffic] = useState(true);
  const [defaultYoloForNewEngines, setDefaultYoloForNewEngines] = useState<boolean>();
  // 网络代理设置（用于设置对话框初始值与回显）
  const [networkPrefs, setNetworkPrefs] = useState<NetworkPrefs>({ proxyEnabled: true, terminalProxyEnabled: true, proxyMode: "system", proxyUrl: "", noProxy: "" });
  // ChatGPT/Codex：是否启用“记录账号”（用于自动备份与快速切换）
  const [codexAccountRecordEnabled, setCodexAccountRecordEnabled] = useState<boolean>(false);
  // 默认 IDE 打开策略（用于文件“定位打开”链路）。
  const [defaultIdePrefs, setDefaultIdePrefs] = useState<IdeOpenPrefs>(() => normalizeIdeOpenPrefs(undefined));
  // 实验性：是否允许多实例（Profile）（需要重启后生效）
  const [multiInstanceEnabled, setMultiInstanceEnabled] = useState<boolean>(false);
  const [sendMode, setSendMode] = useState<'write_only' | 'write_and_enter'>("write_and_enter");
  const [messageSendShortcut, setMessageSendShortcut] = useState<MessageSendShortcut>("ctrl_enter");
  useEffect(() => {
    /** 已分离的终端窗口也要立即使用同一套发送按键。 */
    const syncShortcut = (event: StorageEvent) => {
      if (event.key === MESSAGE_SEND_SHORTCUT_STORAGE_KEY)
        setMessageSendShortcut(event.newValue === "enter" ? "enter" : "ctrl_enter");
    };
    window.addEventListener("storage", syncShortcut);
    return () => window.removeEventListener("storage", syncShortcut);
  }, []);
  // 项目内路径样式：absolute=全路径；relative=相对路径（默认全路径）
  const [projectPathStyle, setProjectPathStyle] = useState<'absolute' | 'relative'>('absolute');
  // 拖拽：目录外资源提醒（默认开启）
  const [dragDropWarnOutsideProject, setDragDropWarnOutsideProject] = useState<boolean>(true);
  // 界面语言：用于设置面板展示与切换
  const [locale, setLocale] = useState<string>("en");
  const [themeSetting, setThemeSetting] = useState<ThemeSetting>(() => normalizeThemeSetting(getCachedThemeSetting() ?? "system"));
  const [legacyResumePrompt, setLegacyResumePrompt] = useState<LegacyResumePrompt | null>(null);
  const [legacyResumeLoading, setLegacyResumeLoading] = useState(false);
  const pendingResumeRequestKeysRef = useRef<Set<string>>(new Set());
  const [blockingNotice, setBlockingNotice] = useState<BlockingNotice | null>(null);
  const [startupOptions, setStartupOptions] = useState<StartupOptions | null>(null);
  const startupOptionsRef = useRef<StartupOptions | null>(null);
  const confirmedStartupOptionsRef = useRef<string[] | null>(null);
  const startupOptionsCheckedRef = useRef(false);
  const [startupChecksComplete, setStartupChecksComplete] = useState(false);

  const themeMode = useThemeController(themeSetting);

  useEffect(() => {
    activeProviderIdRef.current = activeProviderId;
  }, [activeProviderId]);

  useEffect(() => {
    providerItemsRef.current = providerItems;
  }, [providerItems]);

  useEffect(() => {
    providerEnvByIdRef.current = providerEnvById;
  }, [providerEnvById]);

  useEffect(() => {
    writeThemeSettingCache(themeSetting);
  }, [themeSetting]);

  /**
   * 更新“目录外资源提醒”开关并持久化到主进程设置。
   */
  const updateWarnOutsideProjectDrop = useCallback(async (enabled: boolean) => {
    setDragDropWarnOutsideProject(!!enabled);
    try {
      await window.host.settings.update({ dragDrop: { warnOutsideProject: !!enabled } } as any);
    } catch {}
  }, []);

  /** 根据已保存的选择，只打开一个启动选项弹窗。 */
  const openStartupOptions = useCallback((legacy: OnboardingSettings | undefined) => {
    if (startupOptionsRef.current) return startupOptionsRef.current;
    const confirmed = confirmedStartupOptionsRef.current;
    if (!confirmed) return null;
    const pending = getStartupOptions(confirmed, legacy, providerItemsRef.current, claudeCodeDisableNonessentialTraffic, defaultYoloForNewEngines);
    if (!Object.keys(pending.values).length) return null;
    startupOptionsRef.current = pending;
    setStartupOptions(pending);
    return pending;
  }, [claudeCodeDisableNonessentialTraffic, defaultYoloForNewEngines]);

  /** 关闭弹窗；保存失败时也可先沿用现有设置。 */
  const closeStartupOptions = useCallback((): void => {
    startupOptionsCheckedRef.current = true;
    startupOptionsRef.current = null;
    setStartupOptions(null);
  }, []);

  /** 将选择和确认标识一起保存。 */
  const saveStartupOptions = useCallback(async (values: StartupOptionValues): Promise<void> => {
    const pending = startupOptionsRef.current;
    if (!pending) return;
    await providerSettingsPersistQueueRef.current;
    const currentItems = providerItemsRef.current;
    const { items, confirmedStartupOptions, defaultYoloForNewEngines } = applyStartupOptions(pending, values, currentItems);
    const patch: Partial<AppSettings> = { confirmedStartupOptions };
    if (values.claudeNonessentialTraffic !== undefined)
      patch.claudeCode = { disableNonessentialTraffic: values.claudeNonessentialTraffic };
    if (defaultYoloForNewEngines !== undefined)
      patch.defaultYoloForNewEngines = defaultYoloForNewEngines;
    if (items !== currentItems)
      patch.providers = { activeId: activeProviderIdRef.current, items, env: providerEnvByIdRef.current };

    const saved = await window.host.settings.update(patch);
    if (!confirmedStartupOptions.every((id) => saved.confirmedStartupOptions?.includes(id))
      || (patch.claudeCode && saved.claudeCode?.disableNonessentialTraffic !== values.claudeNonessentialTraffic)
      || (defaultYoloForNewEngines !== undefined && saved.defaultYoloForNewEngines !== defaultYoloForNewEngines)
      || (patch.providers && !BUILT_IN_AGENT_PROVIDER_IDS.every((id) => isYoloPresetEnabled(id, saved.providers?.items.find((item) => item.id === id)?.startupCmd)))) {
      throw new Error("启动选项未保存");
    }

    confirmedStartupOptionsRef.current = saved.confirmedStartupOptions ?? [];
    setDefaultYoloForNewEngines(saved.defaultYoloForNewEngines);
    if (values.claudeNonessentialTraffic !== undefined)
      setClaudeCodeDisableNonessentialTraffic(values.claudeNonessentialTraffic);
    const nextItems = patch.providers ? saved.providers?.items ?? items : currentItems;
    if (nextItems !== currentItems) {
      providerItemsRef.current = nextItems;
      setProviderItems(nextItems);
      setCodexCmd(saved.codexCmd);
    }
    closeStartupOptions();
  }, [closeStartupOptions]);

  /**
   * 统一写入 Provider 设置（同时对 codex 做 legacy 字段双写，保持旧逻辑兼容）。
   */
  const persistProviders = useCallback(async (next: { activeId: string; items: ProviderItem[]; env: Record<string, Required<ProviderEnv>> }) => {
    const codexItem = next.items.find((x) => x.id === "codex");
    const codexResolved = resolveProvider(codexItem ?? { id: "codex" });
    const codexEnv = next.env["codex"] || { terminal: "wsl", distro: wslDistro };
    try {
      await window.host.settings.update({
        providers: next as any,
        terminal: codexEnv.terminal,
        distro: codexEnv.distro,
        codexCmd: codexResolved.startupCmd || "codex",
      } as any);
    } catch (e) {
      console.warn("settings.update providers failed", e);
    }
  }, [wslDistro]);

  /**
   * 排队持久化当前 Provider 状态，避免快速切换时旧写入覆盖新选择。
   */
  const queueProviderSettingsPersist = useCallback((): void => {
    providerSettingsPersistQueueRef.current = providerSettingsPersistQueueRef.current
      .catch(() => {})
      .then(async () => {
        await persistProviders({
          activeId: activeProviderIdRef.current,
          items: providerItemsRef.current,
          env: providerEnvByIdRef.current,
        });
      })
      .catch(() => {});
  }, [persistProviders]);

  /**
   * 获取指定 Provider 的环境（缺失时回退到 codex 或当前状态）。
   */
  const getProviderEnv = useCallback((providerId: string): Required<ProviderEnv> => {
    const envById = providerEnvByIdRef.current;
    const hit = envById[providerId];
    if (hit) return hit;
    const fallback = envById["codex"];
    if (fallback) return fallback;
    return { terminal: terminalMode, distro: wslDistro };
  }, [terminalMode, wslDistro]);

  /**
   * 获取标签页真实执行环境。
   * - 若标签页已实际打开 PTY，则优先使用该 PTY 绑定的环境；
   * - 否则回退到该 Provider 当前配置。
   */
  const getTabExecEnv = useCallback((tabId: string, providerId: string): Required<ProviderEnv> => {
    return tabExecEnvByTabRef.current[tabId] || getProviderEnv(providerId);
  }, [getProviderEnv]);

  /**
   * 执行已排队的 Codex 自动 continue，发送前再次校验标签页、设置与尝试次数。
   */
  const sendCodexAutoContinue = useCallback(async (tabId: string, errorKey: string, expectedTurn?: number): Promise<void> => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const state = codexErrorScanByTabRef.current[id];
    if (!state || state.pendingErrorKey !== errorKey || (expectedTurn !== undefined && state.turn !== expectedTurn)) return;
    if (agentTurnTimerByTabRef.current[id]?.status !== "failed" || state.lastFinalErrorKey !== errorKey) {
      clearCodexErrorAutoContinueTimer(id, "auto-continue-no-longer-failed");
      return;
    }

    const prefs = codexErrorHandlingPrefsRef.current;
    if (!prefs.detectionEnabled || !prefs.autoContinueEnabled) {
      resetCodexErrorScanForTab(id, "auto-continue-disabled");
      return;
    }
    if (!isCodexAutoContinueErrorKind(state.pendingErrorKind) || !prefs.autoContinueErrorKinds.includes(state.pendingErrorKind)) {
      resetCodexErrorScanForTab(id, "auto-continue-kind-disabled");
      return;
    }
    const providerId = resolveTabProviderId(id).toLowerCase();
    if (providerId !== "codex") {
      resetCodexErrorScanForTab(id, "auto-continue-provider-changed");
      return;
    }
    const maxAttempts = Math.max(0, prefs.autoContinueMaxAttempts);
    const previousAttempts = Math.max(0, Number(state.autoContinueAttempts || 0));
    if (previousAttempts >= maxAttempts) {
      clearCodexErrorAutoContinueTimer(id, "auto-continue-attempts-exhausted");
      return;
    }
    const ptyId = ptyByTabRef.current[id];
    if (!ptyId) {
      resetCodexErrorScanForTab(id, "auto-continue-missing-pty");
      return;
    }

    const nextAttempts = previousAttempts + 1;
    if (typeof state.autoContinueTimerId === "number") window.clearTimeout(state.autoContinueTimerId);
    codexErrorScanByTabRef.current[id] = {
      ...state,
      buffer: "",
      outputFrameState: createCodexPtyOutputFrameState(),
      turn: state.turn + 1,
      currentPrompt: "continue",
      turnOutputText: "",
      lastReconnectErrorKey: undefined,
      lastFinalErrorKey: undefined,
      pendingErrorKey: undefined,
      pendingErrorKind: undefined,
      autoContinueTimerId: undefined,
      autoContinueAttempts: nextAttempts,
      pendingFinalErrorKey: undefined,
      pendingFinalErrorKind: undefined,
      pendingFinalError: undefined,
      pendingFinalErrorAt: undefined,
      pendingFinalErrorTimerId: undefined,
      pendingFinalErrorHistoryReplay: undefined,
      pendingFinalErrorSynchronized: undefined,
      pendingFinalErrorOutputText: undefined,
      pendingFinalScreenCheck: undefined,
    };

    const tabEnv = getTabExecEnv(id, "codex");
    notifyLog(`codexError.autoContinue.send tab=${id} attempt=${nextAttempts}/${maxAttempts}`);
    startAgentTurnTimer(id);
    const sentTurn = state.turn + 1;
    try {
      const sent = await tm.sendTextAndEnter(id, "continue", {
        providerId: "codex",
        terminalMode: tabEnv.terminal as any,
        distro: tabEnv.terminal === "wsl" ? tabEnv.distro : undefined,
      });
      if (!sent && codexErrorScanByTabRef.current[id]?.turn === sentTurn && ptyByTabRef.current[id] === ptyId)
        interruptAgentTurnTimer(id, "codex-auto-continue-not-sent");
    } catch (error) {
      notifyLog(`codexError.autoContinue.sendFailed tab=${id} error=${String((error as any)?.message || error)}`);
      if (codexErrorScanByTabRef.current[id]?.turn === sentTurn && ptyByTabRef.current[id] === ptyId)
        interruptAgentTurnTimer(id, "codex-auto-continue-send-failed");
    }
  }, [
    clearCodexErrorAutoContinueTimer,
    getTabExecEnv,
    interruptAgentTurnTimer,
    notifyLog,
    resetCodexErrorScanForTab,
    resolveTabProviderId,
    startAgentTurnTimer,
    tm,
  ]);

  /**
   * 用户从右键菜单立即发送 Codex continue，绕过自动 continue 开关但保留发送前环境校验。
   */
  const sendCodexManualContinue = useCallback(async (tabId: string): Promise<void> => {
    const id = String(tabId || "").trim();
    if (!id) return;
    const providerId = resolveTabProviderId(id).toLowerCase();
    if (providerId !== "codex") return;
    const ptyId = ptyByTabRef.current[id];
    if (!ptyId) {
      notifyLog(`codexError.manualContinue.skip tab=${id} reason=missing-pty`);
      return;
    }

    const state = codexErrorScanByTabRef.current[id] || createCodexErrorScanState();
    if (typeof state.autoContinueTimerId === "number") {
      try { window.clearTimeout(state.autoContinueTimerId); } catch {}
    }
    if (typeof state.pendingFinalErrorTimerId === "number") {
      try { window.clearTimeout(state.pendingFinalErrorTimerId); } catch {}
    }
    const nextAttempts = Math.max(0, Number(state.autoContinueAttempts || 0)) + 1;
    codexErrorScanByTabRef.current[id] = {
      ...state,
      buffer: "",
      outputFrameState: createCodexPtyOutputFrameState(),
      turn: state.turn + 1,
      currentPrompt: "continue",
      turnOutputText: "",
      lastReconnectErrorKey: undefined,
      lastFinalErrorKey: undefined,
      pendingErrorKey: undefined,
      pendingErrorKind: undefined,
      autoContinueTimerId: undefined,
      autoContinueAttempts: nextAttempts,
      pendingFinalErrorKey: undefined,
      pendingFinalErrorKind: undefined,
      pendingFinalError: undefined,
      pendingFinalErrorAt: undefined,
      pendingFinalErrorTimerId: undefined,
      pendingFinalErrorHistoryReplay: undefined,
      pendingFinalErrorSynchronized: undefined,
      pendingFinalErrorOutputText: undefined,
      pendingFinalScreenCheck: undefined,
    };

    const tabEnv = getTabExecEnv(id, "codex");
    notifyLog(`codexError.manualContinue.send tab=${id} attempt=${nextAttempts}`);
    startAgentTurnTimer(id);
    const sentTurn = state.turn + 1;
    try {
      const sent = await tm.sendTextAndEnter(id, "continue", {
        providerId: "codex",
        terminalMode: tabEnv.terminal as any,
        distro: tabEnv.terminal === "wsl" ? tabEnv.distro : undefined,
      });
      if (!sent && codexErrorScanByTabRef.current[id]?.turn === sentTurn && ptyByTabRef.current[id] === ptyId)
        interruptAgentTurnTimer(id, "codex-manual-continue-not-sent");
    } catch (error) {
      notifyLog(`codexError.manualContinue.sendFailed tab=${id} error=${String((error as any)?.message || error)}`);
      if (codexErrorScanByTabRef.current[id]?.turn === sentTurn && ptyByTabRef.current[id] === ptyId)
        interruptAgentTurnTimer(id, "codex-manual-continue-send-failed");
    }
  }, [
    getTabExecEnv,
    interruptAgentTurnTimer,
    notifyLog,
    resolveTabProviderId,
    startAgentTurnTimer,
    tm,
  ]);

  /**
   * 取消指定标签页已安排的 Codex 自动 continue，同时清除状态条倒计时展示。
   */
  const cancelCodexScheduledContinue = useCallback((tabId: string, source: string): void => {
    const id = String(tabId || "").trim();
    if (!id) return;
    clearCodexErrorAutoContinueTimer(id, source);
    const current = agentTurnTimerByTabRef.current[id];
    if (current?.status !== "failed") return;
    const nextState: AgentTurnTimerState = {
      ...current,
      autoContinueScheduledAt: undefined,
      autoContinueAttempt: undefined,
      autoContinueMaxAttempts: undefined,
    };
    agentTurnTimerByTabRef.current = {
      ...agentTurnTimerByTabRef.current,
      [id]: nextState,
    };
    setAgentTurnTimerByTab((prev) => {
      if (prev[id]?.status !== "failed") return prev;
      return {
        ...prev,
        [id]: {
          ...prev[id],
          autoContinueScheduledAt: undefined,
          autoContinueAttempt: undefined,
          autoContinueMaxAttempts: undefined,
        },
      };
    });
    notifyLog(`codexError.autoContinue.cancel tab=${id} source=${source}`);
  }, [clearCodexErrorAutoContinueTimer, notifyLog]);

  /**
   * 按当前设置为可恢复 Codex 错误安排一次自动 continue。
   */
  const scheduleCodexAutoContinue = useCallback((tabId: string, classification: CodexCliErrorClassification, errorKey: string): {
    scheduledAt: number;
    attempt: number;
    maxAttempts: number;
  } | undefined => {
    const id = String(tabId || "").trim();
    if (!id) return undefined;
    const prefs = codexErrorHandlingPrefsRef.current;
    if (!prefs.detectionEnabled || !prefs.autoContinueEnabled || !classification.retryable) return undefined;
    if (!isCodexAutoContinueErrorKind(classification.kind) || !prefs.autoContinueErrorKinds.includes(classification.kind)) return undefined;
    const maxAttempts = Math.max(0, prefs.autoContinueMaxAttempts);
    if (maxAttempts <= 0) return undefined;

    const state = codexErrorScanByTabRef.current[id] || createCodexErrorScanState();
    const previousAttempts = Math.max(0, Number(state.autoContinueAttempts || 0));
    if (previousAttempts >= maxAttempts) return undefined;
    if (typeof state.autoContinueTimerId === "number") {
      try { window.clearTimeout(state.autoContinueTimerId); } catch {}
    }

    const delayMs = Math.max(0, prefs.autoContinueDelaySeconds) * 1000;
    const scheduledAt = Date.now() + delayMs;
    const attempt = previousAttempts + 1;
    const timerId = window.setTimeout(() => {
      void sendCodexAutoContinue(id, errorKey, state.turn);
    }, delayMs);
    codexErrorScanByTabRef.current[id] = {
      ...state,
      pendingErrorKey: errorKey,
      pendingErrorKind: classification.kind,
      autoContinueTimerId: timerId,
    };
    notifyLog(`codexError.autoContinue.schedule tab=${id} kind=${classification.kind} delayMs=${delayMs} attempt=${attempt}/${maxAttempts}`);
    return { scheduledAt, attempt, maxAttempts };
  }, [notifyLog, sendCodexAutoContinue]);

  /**
   * 解析当前机器可见的 Provider 执行环境，并在必要时同步到界面状态。
   *
   * @param providerId Provider 唯一标识
   * @param requestedEnv 请求使用的执行环境
   * @param options 是否把修正后的环境写入 Provider 设置或界面状态
   */
  const resolveVisibleProviderEnv = useCallback(async (
    providerId: string,
    requestedEnv: Required<ProviderEnv>,
    options?: { persist?: boolean; updateState?: boolean },
  ): Promise<Required<ProviderEnv>> => {
    const fallback: Required<ProviderEnv> = {
      terminal: normalizeTerminalMode(requestedEnv?.terminal),
      distro: String(requestedEnv?.distro || wslDistro || "").trim(),
    };
    try {
      const result = await window.host.settings.resolveRuntimeEnv?.({
        terminal: fallback.terminal,
        distro: fallback.distro,
      });
      if (!result?.ok || !result.terminal)
        return fallback;
      const resolved: Required<ProviderEnv> = {
        terminal: normalizeTerminalMode(result.terminal),
        distro: String(result.distro || fallback.distro || "").trim(),
      };
      const changed = resolved.terminal !== fallback.terminal
        || String(resolved.distro || "").toLowerCase() !== String(fallback.distro || "").toLowerCase();
      const shouldUpdateState = options?.updateState !== false;
      if (shouldUpdateState && (changed || options?.persist)) {
        const nextMap = { ...providerEnvByIdRef.current, [providerId]: resolved };
        providerEnvByIdRef.current = nextMap;
        setProviderEnvById(nextMap);
        if (providerId === activeProviderIdRef.current) {
          setTerminalMode(resolved.terminal);
          setWslDistro(resolved.distro);
        }
        if (options?.persist)
          await persistProviders({ activeId: activeProviderIdRef.current, items: providerItemsRef.current, env: nextMap });
      }
      return resolved;
    } catch {
      return fallback;
    }
  }, [persistProviders, wslDistro]);

  /**
   * 按实际执行环境生成终端标签名称。
   *
   * @param env 实际执行环境
   * @param projectId 项目 id
   */
  const buildConsoleTabNameForEnv = useCallback((env: Required<ProviderEnv>, projectId: string): string => {
    return isWindowsLike(env.terminal as any)
      ? toShellLabel(env.terminal as any)
      : (env.distro || `Console ${((tabsByProjectRef.current[projectId] || []).length + 1).toString()}`);
  }, []);

  /**
   * 生成执行环境展示名，用于环境回退与 CLI 缺失提示。
   *
   * @param env 实际执行环境
   */
  const formatProviderEnvLabel = useCallback((env: Required<ProviderEnv>): string => {
    if (env.terminal === "wsl") {
      const distro = String(env.distro || "").trim();
      return distro ? `WSL (${distro})` : "WSL";
    }
    return toShellLabel(env.terminal as any);
  }, []);

  /**
   * 构造某个标签页真正打开 PTY 时使用的环境变量。
   * - 默认始终保留 provider 完成通知链路需要的 env；
   * - `Gemini + Windows/Pwsh` 始终注入 Windows 外部编辑器桥接；
   * - `Gemini + WSL` 预先注入 WSL 外部编辑器桥接，但仅在超长文本命中阈值时才真正启用；
   * - 若准备失败，则保守回退到普通 env，并显式标记当前 tab 不启用对应策略。
   *
   * @param tabId 标签页 id
   * @param providerId providerId
   * @param envLabel 标签展示名
   * @param tabEnv 当前标签页实际执行环境
   * @param startupCmd 当前标签页将执行的启动命令
   * @returns 打开 PTY 时要注入的 env，以及 Gemini Windows/WSL editor 的准备状态
   */
  const buildProviderLaunchEnv = useCallback(async (
    tabId: string,
    providerId: string,
    envLabel: string,
    tabEnv: Required<ProviderEnv>,
    startupCmd?: string,
  ): Promise<{ env: Record<string, string>; geminiWindowsEditorReady: boolean; geminiWslEditorReady: boolean; geminiExternalEditorShortcut: GeminiExternalEditorShortcutSource }> => {
    const baseEnv = buildProviderNotifyEnv(tabId, providerId, envLabel);
    if (!isGeminiProvider(providerId))
      return { env: baseEnv, geminiWindowsEditorReady: false, geminiWslEditorReady: false, geminiExternalEditorShortcut: "auto" };
    /** 只在使用长文本外部编辑器时查版本，不与引擎冷启动争用资源。 */
    const geminiExternalEditorShortcut: GeminiExternalEditorShortcutSource = async () => {
      try {
        const result = await window.host.utils.resolveGeminiExternalEditorShortcut({
          terminal: tabEnv.terminal, distro: tabEnv.terminal === "wsl" ? tabEnv.distro : undefined,
          startupCmd: String(startupCmd || "gemini"),
        });
        return result?.shortcut === "ctrlG" || result?.shortcut === "ctrlX" ? result.shortcut : "auto";
      } catch {
        return "auto";
      }
    };
    try {
      if (tabEnv.terminal === "wsl") {
        const distro = String(tabEnv.distro || "").trim();
        if (!distro)
          return { env: baseEnv, geminiWindowsEditorReady: false, geminiWslEditorReady: false, geminiExternalEditorShortcut };
        const res = await window.host.utils.prepareGeminiWslEditorEnv({ tabId, distro });
        if (res && res.ok && res.env && typeof res.env === "object")
          return { env: { ...baseEnv, ...res.env }, geminiWindowsEditorReady: false, geminiWslEditorReady: true, geminiExternalEditorShortcut };
        try {
          await (window as any).host?.utils?.perfLog?.(
            `[ui] geminiWslEditor.prepareEnv skipped tab=${tabId} distro=${distro} error=${String(res?.error || "unknown")}`,
          );
        } catch {}
        return { env: baseEnv, geminiWindowsEditorReady: false, geminiWslEditorReady: false, geminiExternalEditorShortcut };
      }
      const res = await window.host.utils.prepareGeminiWindowsEditorEnv({ tabId });
      if (res && res.ok && res.env && typeof res.env === "object")
        return { env: { ...baseEnv, ...res.env }, geminiWindowsEditorReady: true, geminiWslEditorReady: false, geminiExternalEditorShortcut };
      try {
        await (window as any).host?.utils?.perfLog?.(
          `[ui] geminiWindowsEditor.prepareEnv skipped tab=${tabId} error=${String(res?.error || "unknown")}`,
        );
      } catch {}
    } catch (error: any) {
      try {
        const prefix = tabEnv.terminal === "wsl" ? "geminiWslEditor" : "geminiWindowsEditor";
        await (window as any).host?.utils?.perfLog?.(
          `[ui] ${prefix}.prepareEnv exception tab=${tabId} error=${String(error?.message || error)}`,
        );
      } catch {}
    }
    return { env: baseEnv, geminiWindowsEditorReady: false, geminiWslEditorReady: false, geminiExternalEditorShortcut };
  }, []);

  /**
   * 构造某个 Provider 的基础启动命令，用于 CLI 可用性检查。
   *
   * @param providerId Provider 唯一标识
   */
  const buildProviderBaseStartupCmd = useCallback((providerId: string): string => {
    const item = providerItems.find((x) => x.id === providerId) ?? { id: providerId };
    const resolved = resolveProvider(item);
    if (providerId === "codex")
      return resolved.startupCmd || codexCmd || "codex";
    return resolved.startupCmd;
  }, [providerItems, codexCmd]);

  /**
   * 使用指定 Provider 配置构造基础启动命令，供启动前刚更新 YOLO 预设的场景使用。
   *
   * @param providerId Provider 唯一标识
   * @param items Provider 配置列表
   */
  const buildProviderBaseStartupCmdFromItems = useCallback((providerId: string, items: readonly ProviderItem[]): string => {
    const item = items.find((x) => x.id === providerId) ?? { id: providerId };
    const resolved = resolveProvider(item);
    if (providerId === "codex")
      return resolved.startupCmd || codexCmd || "codex";
    return resolved.startupCmd;
  }, [codexCmd]);

  /**
   * 构造某个 Provider 的启动命令（Codex 会按调试开关注入 trace 环境变量）。
   *
   * @param providerId Provider 唯一标识
   * @param env 实际执行环境
   */
  const buildProviderStartupCmd = useCallback((providerId: string, env: Required<ProviderEnv>): string => {
    const baseCmd = buildProviderBaseStartupCmd(providerId);
    if (providerId === "codex")
      return injectCodexTraceEnv({ cmd: baseCmd, traceEnabled: codexTraceEnabled, terminalMode: env.terminal as any });
    return baseCmd;
  }, [buildProviderBaseStartupCmd, codexTraceEnabled]);

  /**
   * 使用指定 Provider 配置构造最终启动命令。
   *
   * @param providerId Provider 唯一标识
   * @param env 实际执行环境
   * @param items Provider 配置列表
   */
  const buildProviderStartupCmdFromItems = useCallback((providerId: string, env: Required<ProviderEnv>, items: readonly ProviderItem[]): string => {
    const baseCmd = buildProviderBaseStartupCmdFromItems(providerId, items);
    if (providerId === "codex")
      return injectCodexTraceEnv({ cmd: baseCmd, traceEnabled: codexTraceEnabled, terminalMode: env.terminal as any });
    return baseCmd;
  }, [buildProviderBaseStartupCmdFromItems, codexTraceEnabled]);

  /**
   * 构造 worktree 创建面板用的 Provider 启动命令（可临时覆盖 YOLO，不写入全局设置）。
   */
  const buildProviderStartupCmdForWorktreeCreate = useCallback((args: {
    providerId: GitWorktreeProviderId;
    env: Required<ProviderEnv>;
    useYolo?: boolean;
  }): string => {
    const providerId = args.providerId;
    const env = args.env;
    if (typeof args.useYolo !== "boolean") return buildProviderStartupCmd(providerId, env);

    const raw = buildProviderBaseStartupCmd(providerId);
    const adjusted = resolveStartupCmdWithYolo({ providerId, startupCmd: raw, enabled: args.useYolo });

    if (providerId === "codex") {
      return injectCodexTraceEnv({ cmd: adjusted || raw || codexCmd, traceEnabled: codexTraceEnabled, terminalMode: env.terminal as any });
    }
    return adjusted;
  }, [buildProviderBaseStartupCmd, buildProviderStartupCmd, codexTraceEnabled]);

  /**
   * 按目标 Provider 的真实终端环境，编译 worktree 首次启动要注入的初始提示词。
   * - 项目内路径统一转相对路径，保证不同 worktree 可复用；
   * - 项目外绝对路径保留目标终端对应的 Windows / WSL 样式。
   */
  const buildWorktreePromptForProvider = useCallback((args: {
    providerId: GitWorktreeProviderId;
    prompt?: string;
    promptSource?: WorktreePromptSource;
    envOverride?: Required<ProviderEnv>;
  }): string => {
    const prompt = typeof args.prompt === "string" ? String(args.prompt || "") : "";
    if (prompt) return prompt;
    if (!args.promptSource) return "";
    const env = args.envOverride || getProviderEnv(args.providerId);
    return compileWorktreePromptText({
      chips: args.promptSource.chips,
      draft: args.promptSource.draft,
      projectWinRoot: args.promptSource.projectWinRoot,
      projectWslRoot: args.promptSource.projectWslRoot,
      terminalMode: env.terminal as any,
      excludeImageChips: args.providerId === "grok",
    });
  }, [getProviderEnv]);

  /**
   * 获取 Provider 的展示名称（用于菜单文案与外部终端标题）。
   */
  const getProviderLabel = useCallback((providerId: string): string => {
    const id = String(providerId || "").trim();
    if (!id) return "";
    const resolved = resolveProvider(providerItemById[id] ?? { id });
    if (resolved.labelKey) {
      try { return String(t(resolved.labelKey as any)); } catch {}
    }
    const displayName = String(resolved.displayName || "").trim();
    return displayName || id;
  }, [providerItemById, t]);

  /**
   * 展示环境回退提示，并写入 perf 日志。
   *
   * @param args 环境回退信息
   */
  const notifyRuntimeEnvFallback = useCallback(async (args: {
    providerId?: string;
    from: Required<ProviderEnv>;
    to: Required<ProviderEnv>;
    reason?: string;
    source?: string;
  }) => {
    const fromLabel = formatProviderEnvLabel(args.from);
    const toLabel = formatProviderEnvLabel(args.to);
    if (fromLabel === toLabel && !args.reason) return;
    const provider = args.providerId ? getProviderLabel(args.providerId) : "";
    const reason = String(args.reason || "");
    const title = t("terminal:envFallbackTitle", "已切换运行环境") as string;
    const message = reason === "wsl_spawn_failed"
      ? t("terminal:envFallbackWslStartFailed", "WSL 启动失败，已切换到 {to}。", { to: toLabel }) as string
      : t("terminal:envFallbackMessage", "原 {from} 环境不可用，已切换到 {to}。", { from: fromLabel, to: toLabel }) as string;
    setNoticeDialog({ open: true, title, message });
    try {
      await (window as any).host?.utils?.perfLog?.(
        `[runtime-env] fallback source=${args.source || "ui"} provider=${provider || args.providerId || ""} from=${fromLabel} to=${toLabel} reason=${reason}`,
      );
    } catch {}
  }, [formatProviderEnvLabel, getProviderLabel, t]);

  /**
   * 展示主进程修正设置环境后的提示。
   *
   * @param repair settings.get 返回的一次性修正信息
   */
  const notifyRuntimeEnvRepair = useCallback(async (repair: any): Promise<void> => {
    if (!repair || repair.notify !== true || !Array.isArray(repair.entries) || repair.entries.length <= 0) return;
    const first = repair.entries.find((item: any) => item && item.from && item.to) || null;
    if (!first) return;
    const from: Required<ProviderEnv> = {
      terminal: normalizeTerminalMode(first.from?.terminal),
      distro: String(first.from?.distro || ""),
    };
    const to: Required<ProviderEnv> = {
      terminal: normalizeTerminalMode(first.to?.terminal),
      distro: String(first.to?.distro || ""),
    };
    await notifyRuntimeEnvFallback({
      providerId: String(first.providerId || ""),
      from,
      to,
      reason: String(first.reason || ""),
      source: "settings",
    });
  }, [notifyRuntimeEnvFallback]);

  /**
   * 检查 Provider CLI 是否存在；缺失时提示并阻止打开终端。
   *
   * @param providerId Provider 唯一标识
   * @param env 实际执行环境
   * @param startupCmd 用于检查的基础启动命令
   */
  const checkProviderCliBeforeLaunch = useCallback(async (
    providerId: string,
    env: Required<ProviderEnv>,
    startupCmd?: string,
  ): Promise<boolean> => {
    if (!isBuiltInSessionProviderId(providerId)) return true;
    const checkCmd = String(startupCmd || buildProviderBaseStartupCmd(providerId) || "").trim();
    if (!checkCmd) return true;
    try {
      const result = await window.host.settings.checkRuntimeCli?.({
        terminal: env.terminal,
        distro: env.distro,
        startupCmd: checkCmd,
      });
      if (!result || result.ok) return true;
      const provider = getProviderLabel(providerId);
      const cli = String(result.cli || checkCmd.split(/\s+/)[0] || providerId).trim();
      const envLabel = formatProviderEnvLabel(env);
      setNoticeDialog({
        open: true,
        title: t("terminal:cliMissingTitle", "{provider} CLI 未安装", { provider }) as string,
        message: t("terminal:cliMissingMessage", "{provider} CLI 未安装，当前 {env} 环境无法访问 `{cli}` 命令。", { provider, env: envLabel, cli }) as string,
      });
      try {
        await (window as any).host?.utils?.perfLog?.(
          `[runtime-env] cli-block provider=${providerId} cli=${cli} env=${envLabel}`,
        );
      } catch {}
      return false;
    } catch (error: any) {
      try {
        await (window as any).host?.utils?.perfLog?.(
          `[runtime-env] cli-check exception provider=${providerId} error=${String(error?.message || error)}`,
        );
      } catch {}
      return true;
    }
  }, [buildProviderBaseStartupCmd, formatProviderEnvLabel, getProviderLabel, t]);

  /**
   * 准备 Provider 启动所需的实际环境与命令；检查失败时不创建终端。
   *
   * @param args Provider 启动请求
   */
  const prepareProviderLaunch = useCallback(async (args: {
    providerId: string;
    requestedEnv: Required<ProviderEnv>;
    startupCmd?: string;
    cliCheckCmd?: string;
    persist?: boolean;
    notifyEnvFallback?: boolean;
    source?: string;
  }): Promise<{ ok: true; env: Required<ProviderEnv>; startupCmd: string } | { ok: false; error?: string }> => {
    const requestedEnv: Required<ProviderEnv> = {
      terminal: normalizeTerminalMode(args.requestedEnv?.terminal),
      distro: String(args.requestedEnv?.distro || wslDistro || "").trim(),
    };
    const env = await resolveVisibleProviderEnv(args.providerId, requestedEnv, { persist: args.persist });
    const changed = env.terminal !== requestedEnv.terminal
      || String(env.distro || "").toLowerCase() !== String(requestedEnv.distro || "").toLowerCase();
    if (changed && args.notifyEnvFallback)
      await notifyRuntimeEnvFallback({ providerId: args.providerId, from: requestedEnv, to: env, source: args.source || "prepare" });
    const cliCheckCmd = String(args.cliCheckCmd || buildProviderBaseStartupCmd(args.providerId) || "").trim();
    const cliReady = await checkProviderCliBeforeLaunch(args.providerId, env, cliCheckCmd);
    if (!cliReady) return { ok: false, error: "cli_missing" };
    const startupCmd = String(args.startupCmd ?? buildProviderStartupCmd(args.providerId, env)).trim();
    return { ok: true, env, startupCmd };
  }, [buildProviderBaseStartupCmd, buildProviderStartupCmd, checkProviderCliBeforeLaunch, notifyRuntimeEnvFallback, resolveVisibleProviderEnv, wslDistro]);

  /**
   * 若 PTY 启动阶段发生运行时兜底，则提醒用户。
   *
   * @param args PTY 打开结果
   */
  const notifyPtyFallbackIfNeeded = useCallback(async (args: {
    providerId: string;
    requestedEnv: Required<ProviderEnv>;
    actualEnv: Required<ProviderEnv>;
    fallbackReason?: string;
  }) => {
    const reason = String(args.fallbackReason || "").trim();
    if (!reason) return;
    const changed = args.actualEnv.terminal !== args.requestedEnv.terminal
      || String(args.actualEnv.distro || "").toLowerCase() !== String(args.requestedEnv.distro || "").toLowerCase();
    if (!changed && reason !== "wsl_spawn_failed") return;
    await notifyRuntimeEnvFallback({
      providerId: args.providerId,
      from: args.requestedEnv,
      to: args.actualEnv,
      reason,
      source: "pty",
    });
  }, [notifyRuntimeEnvFallback]);

  /**
   * 切换当前 Provider，并将其环境同步到“当前默认环境”状态（仅影响后续新建/启动）。
   */
  const changeActiveProvider = useCallback((nextId: string) => {
    const id = String(nextId || "").trim();
    if (!id || id === activeProviderIdRef.current) return;
    const requestedEnv = getProviderEnv(id);
    const seq = providerSwitchSeqRef.current + 1;
    providerSwitchSeqRef.current = seq;

    activeProviderIdRef.current = id;
    const optimisticMap = { ...providerEnvByIdRef.current, [id]: requestedEnv };
    providerEnvByIdRef.current = optimisticMap;
    setActiveProviderId(id);
    setProviderEnvById(optimisticMap);
    setTerminalMode(requestedEnv.terminal as any);
    setWslDistro(requestedEnv.distro);
    queueProviderSettingsPersist();

    void (async () => {
      const env = await resolveVisibleProviderEnv(id, requestedEnv, { persist: false, updateState: false });
      if (providerSwitchSeqRef.current !== seq || activeProviderIdRef.current !== id) return;
      const changed = env.terminal !== requestedEnv.terminal
        || String(env.distro || "").toLowerCase() !== String(requestedEnv.distro || "").toLowerCase();
      if (changed)
        await notifyRuntimeEnvFallback({ providerId: id, from: requestedEnv, to: env, source: "providerSwitch" });
      const nextMap = { ...providerEnvByIdRef.current, [id]: env };
      providerEnvByIdRef.current = nextMap;
      setProviderEnvById(nextMap);
      setTerminalMode(env.terminal as any);
      setWslDistro(env.distro);
      queueProviderSettingsPersist();
    })();
  }, [getProviderEnv, notifyRuntimeEnvFallback, queueProviderSettingsPersist, resolveVisibleProviderEnv]);

  /**
   * 用户主动选择左上角环境时，修正不可用环境并提示最终选择。
   *
   * @param requestedEnv 用户请求切换到的环境
   */
  const selectActiveProviderEnv = useCallback(async (requestedEnv: Required<ProviderEnv>): Promise<Required<ProviderEnv>> => {
    const providerId = activeProviderIdRef.current;
    const normalized: Required<ProviderEnv> = {
      terminal: normalizeTerminalMode(requestedEnv.terminal),
      distro: String(requestedEnv.distro || wslDistro || "").trim(),
    };
    const sequence = providerSwitchSeqRef.current + 1;
    providerSwitchSeqRef.current = sequence;

    // 先同步内存状态，确保紧接着的新建终端不会读到切换前的环境。
    const optimisticMap = { ...providerEnvByIdRef.current, [providerId]: normalized };
    providerEnvByIdRef.current = optimisticMap;
    setProviderEnvById(optimisticMap);
    setTerminalMode(normalized.terminal);
    setWslDistro(normalized.distro);

    // 后台校验不直接写状态；只有最后一次用户选择可以提交校验结果。
    const env = await resolveVisibleProviderEnv(providerId, normalized, { persist: false, updateState: false });
    if (!isCurrentProviderEnvironmentRequest(
      { providerId, sequence },
      activeProviderIdRef.current,
      providerSwitchSeqRef.current,
    ))
      return env;

    const changed = !areProviderEnvironmentsEqual(env, normalized);
    if (changed) {
      const resolvedMap = { ...providerEnvByIdRef.current, [providerId]: env };
      providerEnvByIdRef.current = resolvedMap;
      setProviderEnvById(resolvedMap);
      setTerminalMode(env.terminal);
      setWslDistro(env.distro);
    }
    queueProviderSettingsPersist();
    if (changed)
      await notifyRuntimeEnvFallback({ providerId, from: normalized, to: env, source: "envMenu" });
    return env;
  }, [notifyRuntimeEnvFallback, queueProviderSettingsPersist, resolveVisibleProviderEnv, wslDistro]);

  // WSL 发行版列表：供环境下拉与设置面板复用（缓存到内存，避免重复请求）
  const [availableDistros, setAvailableDistros] = useState<string[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const result: any = await (window.host as any).wsl?.listDistros?.();
        if (result && result.ok && Array.isArray(result.distros)) {
          const names = (result.distros as any[])
            .map((item) => (typeof item === "string" ? item : (item && typeof item.name === "string" ? item.name : null)))
            .filter((item): item is string => !!item);
          setAvailableDistros(names);
        }
      } catch {
        setAvailableDistros([]);
      }
    })();
  }, []);

  // 命令输入改为 Chips + 草稿：按 Tab 隔离
  useEffect(() => {
    try {
      (window as any).host?.app?.setTitleBarTheme?.({ mode: themeMode, source: themeSetting });
    } catch {}
  }, [themeMode, themeSetting]);
  const [inputValuesByTabRef] = useState(() => createConsoleInputStore(restoredTabDraftState));
  const { setDraftByTab, setChipsByTab } = inputValuesByTabRef;
  // 附件变化仍驱动资源回收；逐字输入只刷新所属标签。
  const chipsByTab = React.useSyncExternalStore(inputValuesByTabRef.subscribe, () => inputValuesByTabRef.current.chipsByTab);
  const inputHistoryByTabRef = useRef(new Map<string, PathChipsHistory>());
  const [scheduleDialog, setScheduleDialog] = useState<{ input: ScheduledMessageInput; id?: string; draft?: string; chips?: PathChip[] } | null>(null);
  const scheduledMessageTasks = useScheduledMessages((task) => sendCommand(task), (task) => {
    const tab = (tabsByProjectRef.current[task.projectId] || []).find((item) => item.id === task.tabId);
    return !!tab && isTabOwnedByWindow(tab, currentWindowId) && ptyByTabRef.current[task.tabId] === task.ptyId && !pendingCommandSendByTabRef.current.has(task.tabId);
  });
  const [inputFullscreenByTab, setInputFullscreenByTab] = useState<Record<string, boolean>>({});
  const [inputFullscreenClosingTabs, setInputFullscreenClosingTabs] = useState<Record<string, boolean>>({});
  const fullscreenCloseTimersRef = useRef<Record<string, number>>({});
  const chipPreviewUrlsRef = useRef<Set<string>>(new Set());
  const chipResourceRef = useRef<Map<string, PathChip>>(new Map());

  useEffect(() => {
    return () => {
      try {
        const timers = fullscreenCloseTimersRef.current;
        Object.values(timers).forEach((timerId) => {
          if (typeof timerId === 'number') window.clearTimeout(timerId);
        });
      } catch {}
    };
  }, []);


  useEffect(() => {
    const prev = chipPreviewUrlsRef.current;
    const next = new Set<string>();
    const lists = Object.values(chipsByTab);
    for (const list of lists) {
      for (const chip of list) {
        const url = String(chip?.previewUrl || "");
        if (url && url.startsWith("blob:")) next.add(url);
      }
    }
    for (const url of next) {
      if (!prev.has(url)) retainPreviewUrl(url);
    }
    for (const url of prev) {
      if (!next.has(url)) releasePreviewUrl(url);
    }
    chipPreviewUrlsRef.current = next;
  }, [chipsByTab]);

  useEffect(() => () => {
    for (const url of Array.from(chipPreviewUrlsRef.current)) {
      releasePreviewUrl(url);
    }
    chipPreviewUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    const prev = chipResourceRef.current;
    const next = new Map<string, PathChip>();
    const added: PathChip[] = [];
    const removed: PathChip[] = [];
    const lists = Object.values(chipsByTab);
    for (const list of lists) {
      for (const chip of list || []) {
        if (!chip || !chip.id) continue;
        next.set(chip.id, chip);
        if (!prev.has(chip.id)) added.push(chip);
      }
    }
    for (const [chipId, chip] of prev.entries()) {
      if (!next.has(chipId)) removed.push(chip);
    }
    if (added.length > 0) {
      for (const chip of added) {
        if (chip?.fromPaste && chip.winPath) retainPastedImage(chip);
      }
    }
    if (removed.length > 0) {
      for (const chip of removed) {
        if (!chip?.fromPaste || !chip.winPath) continue;
        const result = releasePastedImage(chip);
        if (result.shouldTrash) {
          requestTrashWinPath(result.winPath);
        }
      }
    }
    chipResourceRef.current = next;
  }, [chipsByTab]);

  useEffect(() => () => {
    const prev = chipResourceRef.current;
    chipResourceRef.current = new Map();
    for (const chip of prev.values()) {
      if (!chip?.fromPaste || !chip.winPath) continue;
      const result = releasePastedImage(chip);
      if (result.shouldTrash) {
        requestTrashWinPath(result.winPath);
      }
    }
  }, []);

  /**
   * 将“同一 bootId 内有效”的输入草稿与 worktree 创建草稿写入本地，供渲染刷新后恢复。
   */
  const rendererDraftRecoverySaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!appBootId) return;
    /** 保存时读取最新输入，避免使用父组件上次渲染留下的旧草稿。 */
    const saveSnapshot = () => {
      try {
        const { draftByTab, chipsByTab } = inputValuesByTabRef.current;
        const knownTabIds = new Set<string>();
        for (const list of Object.values(tabsByProject || {})) {
          for (const tab of list || []) {
            if (tab?.id) knownTabIds.add(tab.id);
          }
        }

        const tabInputsByTab: Record<string, { draft: string; chips: ReturnType<typeof serializeRecoveryPathChips> }> = {};
        for (const tabId of knownTabIds) {
          const draft = String(draftByTab[tabId] ?? "");
          const chips = serializeRecoveryPathChips(chipsByTab[tabId] || []);
          if (!draft && chips.length === 0) continue;
          tabInputsByTab[tabId] = { draft, chips };
        }

        const worktreeCreateDraftByRepoId: Record<string, PersistedRecoveryWorktreeCreateDraft> = {};
        for (const [repoIdRaw, draftState] of Object.entries(worktreeCreateDraftByRepoIdRef.current || {})) {
          const repoId = String(repoIdRaw || "").trim();
          if (!repoId || !draftState) continue;
          const singleProviderId = normalizeWorktreeProviderId(draftState.singleProviderId);
          worktreeCreateDraftByRepoId[repoId] = {
            baseBranch: String(draftState.baseBranch || "").trim(),
            remarkBaseName: normalizeWorktreeRemarkBaseName(draftState.remarkBaseName),
            selectedChildWorktreeIds: Array.isArray(draftState.selectedChildWorktreeIds) ? draftState.selectedChildWorktreeIds.map((id) => String(id || "").trim()).filter(Boolean) : [],
            promptChips: serializeRecoveryPathChips(draftState.promptChips || []),
            promptDraft: String(draftState.promptDraft ?? ""),
            useYolo: !!draftState.useYolo,
            useMultipleModels: !!draftState.useMultipleModels,
            singleProviderId,
            multiCounts: normalizeWorktreeProviderCounts(draftState.multiCounts),
          };
        }

        if (Object.keys(tabInputsByTab).length === 0 && Object.keys(worktreeCreateDraftByRepoId).length === 0) {
          clearRendererDraftRecovery();
          return;
        }

        saveRendererDraftRecovery({
          version: 1,
          savedAt: Date.now(),
          bootId: appBootId,
          tabInputsByTab,
          worktreeCreateDraftByRepoId,
        });
      } catch {}
    };
    /** 输入变化只重排保存任务，不刷新整个应用。 */
    const scheduleSave = () => {
      if (rendererDraftRecoverySaveTimerRef.current)
        window.clearTimeout(rendererDraftRecoverySaveTimerRef.current);
      rendererDraftRecoverySaveTimerRef.current = window.setTimeout(saveSnapshot, 220);
    };
    scheduleSave();
    const unsubscribe = inputValuesByTabRef.subscribe(scheduleSave);
    return () => {
      unsubscribe();
      if (rendererDraftRecoverySaveTimerRef.current) {
        window.clearTimeout(rendererDraftRecoverySaveTimerRef.current);
        rendererDraftRecoverySaveTimerRef.current = null;
      }
    };
  }, [
    appBootId,
    chipsByTab,
    inputValuesByTabRef,
    tabsByProject,
    worktreeCreateDialog.baseBranch,
    worktreeCreateDialog.multiCounts,
    worktreeCreateDialog.promptChips,
    worktreeCreateDialog.promptDraft,
    worktreeCreateDialog.remarkBaseName,
    worktreeCreateDialog.repoProjectId,
    worktreeCreateDialog.selectedChildWorktreeIds,
    worktreeCreateDialog.singleProviderId,
    worktreeCreateDialog.useMultipleModels,
    worktreeCreateDialog.useYolo,
  ]);


  // 防御性清理：当视图中心从历史切回控制台、或窗口可见性发生变化时，强制关闭所有全屏遮罩
  useEffect(() => {
    if (centerMode === 'console') {
      dumpOverlayDiagnostics('before-clear-onCenterConsole');
      try { setHistoryCtxMenu((m) => ({ ...m, show: false })); } catch {}
      try { setProjectCtxMenu((m) => ({ ...m, show: false })); } catch {}
      try { setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null })); } catch {}
      // 释放可能残留的指针捕获（例如原生 confirm 期间的鼠标按下未正确收尾）
      try { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
      try { document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true } as any)); } catch {}
      // 小延迟后尝试恢复焦点（处理 confirm 等同步对话框造成的焦点丢失）
      try {
        const id = activeTabId;
        setTimeout(() => {
          try { scheduleFocusForTab(id, { immediate: true, allowDuringRename: true }); } catch {}
          try { (window as any).focus?.(); } catch {}
          dumpOverlayDiagnostics('after-clear-onCenterConsole');
        }, 0);
      } catch {}
    }
  }, [centerMode, scheduleFocusForTab, activeTabId]);

  useEffect(() => {
    const onVisibility = () => {
      try { setHistoryCtxMenu((m) => ({ ...m, show: false })); } catch {}
      try { setProjectCtxMenu((m) => ({ ...m, show: false })); } catch {}
      try { setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null })); } catch {}
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onVisibility);
    window.addEventListener('focus', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onVisibility);
      window.removeEventListener('focus', onVisibility);
    };
  }, []);

  // Ensure an active tab exists when tabs change
  useEffect(() => {
    // 当切换项目或 tabsByProject 变化时，恢复该项目的活跃 tab（若存在），否则选第一个
    const projectTabs = (tabsByProject[selectedProjectId] || []).filter((tab) => isTabOwnedByWindow(tab, currentWindowId));
    if (activeTabId && projectTabs.some((tab) => tab.id === activeTabId)) return;
    const stored = activeTabByProject[selectedProjectId];
    if (stored && projectTabs.some((tab) => tab.id === stored)) {
      setActiveTab(stored, { focusMode: 'immediate', allowDuringRename: true, delay: 0 });
      return;
    }
    if (projectTabs.length > 0) setActiveTab(projectTabs[0].id, { focusMode: 'immediate', allowDuringRename: true, delay: 0 });
    else setActiveTab(null, { focusMode: 'immediate', allowDuringRename: true, delay: 0 });
  }, [selectedProjectId, tabsByProject, activeTabByProject, activeTabId, currentWindowId]);

  useEffect(() => {
    if (!isDetachedTabWindow) return;
    const selectedOwnedTabs = (tabsByProject[selectedProjectId] || []).filter((tab) => isTabOwnedByWindow(tab, currentWindowId));
    if (selectedProjectId && selectedOwnedTabs.length > 0) return;
    const visibleProjectId = findFirstProjectIdForWindowTabs(tabsByProject, currentWindowId);
    if (!visibleProjectId) return;
    if (selectedProjectId === visibleProjectId) return;
    setSelectedProjectId(visibleProjectId);
  }, [currentWindowId, isDetachedTabWindow, selectedProjectId, tabsByProject]);

  // 关键修复：当 activeTabId 通过"程序方式"变化（例如切换项目时恢复活跃 tab）时，
  // 需要显式通知 TerminalManager，触发暂停/恢复数据流、精确度量与聚焦。
  useEffect(() => {
    if (tabFocusTimerRef.current) {
      window.clearTimeout(tabFocusTimerRef.current);
      tabFocusTimerRef.current = null;
    }
    if (!activeTabId) return;
    const opts = tabFocusNextRef.current;
    scheduleFocusForTab(activeTabId, opts);
    tabFocusNextRef.current = { immediate: false, allowDuringRename: false };
    return () => {
      if (tabFocusTimerRef.current) {
        window.clearTimeout(tabFocusTimerRef.current);
        tabFocusTimerRef.current = null;
      }
    };
  }, [activeTabId, scheduleFocusForTab]);

  useEffect(() => {
    activeTabIdRef.current = activeTabId;
    if (!activeTabId) return;
    if (isAppForeground())
      acknowledgeAgentTurnFailure(activeTabId, "active-tab");
    if (!pendingCompletionsRef.current[activeTabId]) return;
    const next = { ...pendingCompletionsRef.current };
    delete next[activeTabId];
    applyPending(next);
  }, [acknowledgeAgentTurnFailure, activeTabId]);

  /** 同步终端绑定；全局已无标签页的终端必须关闭，转移到其他窗口的终端继续保留。 */
  useEffect(function reconcileConsolePtyBindings() {
    const allTabIds = new Set<string>();
    const visibleTabIds = new Set<string>();
    const hydrateEntries: Array<{ tabId: string; ptyId: string }> = [];
    for (const list of Object.values(tabsByProject || {})) {
      for (const tab of list || []) {
        allTabIds.add(tab.id);
        if (!isTabOwnedByWindow(tab, currentWindowId)) continue;
        visibleTabIds.add(tab.id);
        const ptyId = ptyByTabRef.current[tab.id];
        if (!ptyId || (tm.isPtyBound(tab.id, ptyId) && ptyToTabRef.current[ptyId] === tab.id && ptyListenersRef.current[ptyId])) continue;
        hydrateEntries.push({ tabId: tab.id, ptyId });
      }
    }
    scheduleHydratedPtyBindings(hydrateEntries, "visible-tabs");
    const orphanTabIds: string[] = [];
    for (const [tabId, ptyId] of Object.entries(ptyByTab)) {
      if (visibleTabIds.has(tabId)) continue;
      try { unregisterPtyListener(ptyId, { forgetCodexErrorHistory: !allTabIds.has(tabId) }); } catch {}
      try { tm.disposeTab(tabId, false); } catch {}
      if (allTabIds.has(tabId)) continue;
      try { window.host.pty.close(ptyId); } catch {}
      delete ptyByTabRef.current[tabId];
      delete ptyAliveRef.current[tabId];
      delete tabExecEnvByTabRef.current[tabId];
      delete geminiWindowsEditorReadyByTabRef.current[tabId];
      delete geminiWslEditorReadyByTabRef.current[tabId];
      delete geminiExternalEditorShortcutByTabRef.current[tabId];
      clearPendingForTab(tabId);
      unregisterTabProject(tabId);
      orphanTabIds.push(tabId);
    }
    if (orphanTabIds.length === 0) return;
    setPtyByTab((current) => {
      const next = { ...current };
      for (const tabId of orphanTabIds) delete next[tabId];
      return next;
    });
    setPtyAlive((current) => {
      const next = { ...current };
      for (const tabId of orphanTabIds) delete next[tabId];
      return next;
    });
  }, [tabsByProject, ptyByTab, currentWindowId, tm]);

  useEffect(() => {
    const handleFocus = () => {
      try { autoClearActiveTabIfForeground('window-focus'); } catch {}
      try {
        const tabId = activeTabIdRef.current;
        if (tabId && isAppForeground())
          acknowledgeAgentTurnFailure(tabId, "window-focus");
      } catch {}
    };
    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [acknowledgeAgentTurnFailure]);

  useEffect(() => {
    syncTaskbarBadge(pendingCompletionsRef.current, notificationPrefs);
  }, [notificationPrefs]);

  useEffect(() => {
    syncTaskbarBadge(pendingCompletionsRef.current);
  }, [agentTurnTimerByTab]);

  useEffect(() => {
    const aliveTabs = new Set<string>();
    for (const list of Object.values(tabsByProject)) {
      for (const tab of list || []) {
        aliveTabs.add(tab.id);
      }
    }
    const current = pendingCompletionsRef.current;
    let changed = false;
    const next: Record<string, number> = {};
    for (const [tabId, count] of Object.entries(current)) {
      if (aliveTabs.has(tabId) && count > 0) {
        next[tabId] = count;
      } else if (count) {
        changed = true;
      }
    }
    if (changed) {
      applyPending(next);
    }
    const currentMappings = { ...tabProjectRef.current };
    let mappingChanged = false;
    for (const tabId of Object.keys(currentMappings)) {
      if (!aliveTabs.has(tabId)) {
        delete tabProjectRef.current[tabId];
        mappingChanged = true;
      }
    }
    if (mappingChanged) {
      // no further action required; mappingRef 仅用于辅助焦点
    }
  }, [tabsByProject]);

  // Load settings and projects on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const s = await window.host.settings.get();
        if (s) {
          confirmedStartupOptionsRef.current = s.confirmedStartupOptions ?? [];
          setDefaultYoloForNewEngines(s.defaultYoloForNewEngines);
          const legacyTerminal = normalizeTerminalMode((s as any).terminal);
          const legacyDistro = String(s.distro || wslDistro);
          const legacyCodexCmd = String(s.codexCmd || codexCmd);
          const normalizedProviders = normalizeProvidersSettings((s as any).providers, {
            terminal: legacyTerminal,
            distro: legacyDistro,
            codexCmd: legacyCodexCmd,
          });
          setProviderItems(normalizedProviders.items);
          setProviderEnvById(normalizedProviders.env);
          setActiveProviderId(normalizedProviders.activeId);

          const activeEnv = normalizedProviders.env[normalizedProviders.activeId] || { terminal: legacyTerminal, distro: legacyDistro };
          setTerminalMode(activeEnv.terminal);
          setWslDistro(activeEnv.distro);

          const codexItem = normalizedProviders.items.find((x) => x.id === "codex");
          const codexResolved = resolveProvider(codexItem ?? { id: "codex" });
          setCodexCmd(codexResolved.startupCmd || legacyCodexCmd);
          void notifyRuntimeEnvRepair((s as any)._runtimeEnvRepair);
          setSendMode(s.sendMode || 'write_and_enter');
          setMessageSendShortcut(s.messageSendShortcut ?? "ctrl_enter");
          setProjectPathStyle((s as any).projectPathStyle || 'absolute');
          setDragDropWarnOutsideProject(((s as any)?.dragDrop?.warnOutsideProject) !== false);
          const nextThemeSetting = normalizeThemeSetting((s as any).theme);
          setThemeSetting(nextThemeSetting);
          writeThemeSettingCache(nextThemeSetting);
          setNotificationPrefs(normalizeCompletionPrefs((s as any).notifications));
          setCodexErrorHandlingPrefs(normalizeCodexErrorHandlingPrefs((s as any).codexErrorHandling));
          setTerminalFontFamily(normalizeTerminalFontFamily((s as any).terminalFontFamily));
          setTerminalTheme(normalizeTerminalTheme((s as any).terminalTheme));
          setTerminalCapabilities({
            normalizeTerm: (s as any)?.terminalCapabilities?.normalizeTerm !== false,
            trueColor: (s as any)?.terminalCapabilities?.trueColor === true,
          });
          setClaudeCodeReadAgentHistory(!!(s as any)?.claudeCode?.readAgentHistory);
          setClaudeCodeDisableNonessentialTraffic(s.claudeCode?.disableNonessentialTraffic !== false);
          setMultiInstanceEnabled(!!(s as any)?.experimental?.multiInstanceEnabled);
          // git worktree：默认开启自动提交与规则文件复制
          try { setGitWorktreeAutoCommitEnabled(((s as any)?.gitWorktree?.autoCommitEnabled) !== false); } catch {}
          try { setGitWorktreeCopyRulesOnCreate(((s as any)?.gitWorktree?.copyRulesOnCreate) !== false); } catch {}
          try { setGitWorktreeGitPath(String((s as any)?.gitWorktree?.gitPath || "")); } catch {}
          try {
            const id = String((s as any)?.gitWorktree?.externalGitTool?.id || "rider").trim().toLowerCase();
            const normalized = (id === "rider" || id === "sourcetree" || id === "fork" || id === "gitkraken" || id === "custom") ? (id as ExternalGitToolId) : ("rider" as ExternalGitToolId);
            setGitWorktreeExternalGitToolId(normalized);
          } catch {}
          try { setGitWorktreeExternalGitToolCustomCommand(String((s as any)?.gitWorktree?.externalGitTool?.customCommand || "")); } catch {}
          try { setGitWorktreeTerminalCommand(String((s as any)?.gitWorktree?.terminalCommand || "")); } catch {}
          // 同步网络代理偏好
          try {
            const net = (s as any).network || {};
            setNetworkPrefs({
              proxyEnabled: net.proxyEnabled !== false,
              terminalProxyEnabled: net.terminalProxyEnabled !== false,
              proxyMode: net.proxyMode === 'custom' ? 'custom' : 'system',
              proxyUrl: String(net.proxyUrl || ''),
              noProxy: String(net.noProxy || ''),
            });
          } catch {}
          // 同步“记录账号”偏好
          try {
            setCodexAccountRecordEnabled(!!(s as any)?.codexAccount?.recordEnabled);
          } catch {}
          // 同步“默认 IDE”偏好
          try {
            setDefaultIdePrefs(normalizeIdeOpenPrefs((s as any)?.ideOpen));
          } catch {}
          // historyRoot 自动计算，无需显示设置
        }
      } catch (e) {
        console.warn('settings.get failed', e);
      }
      // 初始化语言：优先主进程（已考虑系统语言回退）
      try {
        const res = await (window as any).host?.i18n?.getLocale?.();
        if (res && res.ok && res.locale) setLocale(String(res.locale));
      } catch {}
      // 目录树：读取本地持久化结构（仅 UI 用，不触发扫描）
      try {
        const res: any = await (window as any).host?.dirTree?.get?.();
        if (res && res.ok && res.store) {
          setDirTreeStore(res.store as DirTreeStore);
          setDirTreeHydrated(true);
        } else if (res && !res.ok) {
          console.warn("dirTree.get failed", res.error);
        }
      } catch (error) { console.warn("dirTree.get failed", error); }
      try {
        const res: any = await window.host.projects.list();
        if (res && res.ok && Array.isArray(res.projects)) {
          if (!cancelled) {
            setProjects(res.projects);
            setSelectedProjectId((prev) => (res.projects.some((p: any) => p.id === prev) ? prev : ""));
          }
        } else {
          console.warn('projects.list returned', res);
        }
      } catch (e) {
        console.warn('projects.list failed', e);
      } finally {
        if (!cancelled) setProjectsHydrated(true);
      }
      void (async () => {
        try {
          const res: any = await window.host.projects.scan();
          if (cancelled) return;
          if (res && res.ok && Array.isArray(res.projects)) {
            setProjects(res.projects);
            setSelectedProjectId((prev) => (res.projects.some((p: any) => p.id === prev) ? prev : ""));
          } else {
            console.warn('projects.scan returned', res);
          }
        } catch (e) {
          if (!cancelled) console.warn('projects.scan failed', e);
        }
      })();
      // 启动静默检查更新（仅提示）
      try {
        const cur = await window.host.app.getVersion();
        setAppVersion(cur);
        const skip = String((globalThis as any).__cf_updates_skip__ || '').trim();
        const res = await checkForUpdate(cur, { force: false });
        if (res.status === "update" && res.latest && res.latest.version !== skip) {
          setUpdateDialog({
            show: true,
            current: cur,
            latest: {
              version: res.latest.version,
              notes: res.latest.notes,
              notesLocales: res.latest.notesLocales,
              url: res.latest.url,
            },
          });
        } else if (res.status === "failed" || res.source !== "network") {
          // 静默更新检查的降级路径属于“正常可用但无网络结果”的场景，避免在未开启调试时污染控制台。
          uiLog(`Silent update check fallback: ${String(res.error || res.source || "")}`);
        }
      } catch {}
      finally {
        setStartupChecksComplete(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [uiLog]);

  // 监听主进程语言变更事件，保持本地 locale 状态同步（用于设置面板默认值等）
  useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = (window as any)?.host?.i18n?.onLocaleChanged?.((payload: { locale: string }) => {
        const next = String(payload?.locale || 'en');
        setLocale(next);
      });
    } catch {}
    return () => { try { off && off(); } catch {} };
  }, []);

  useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = window.host.notifications?.onFocusTab?.((payload: { tabId?: string }) => {
        const tabId = typeof payload?.tabId === 'string' ? payload.tabId : '';
        if (!tabId) return;
        focusTabFromNotification(tabId);
      });
    } catch {}
    return () => { try { off && off(); } catch {} };
  }, [focusTabFromNotification]);

  /** 核对外部生命周期事件归属后统一处理；会话编号与项目证据必须参与标签解析。 */
  function handleExternalAgentCompletion(payload: ExternalAgentCompletePayload): void {
    const providerId = String(payload?.providerId || "").trim().toLowerCase();
    if (providerId && providerId !== "codex" && providerId !== "gemini" && providerId !== "claude" && providerId !== "antigravity" && providerId !== "grok") return;
    const preview = String(payload?.preview || "");
    const normalizeOptions: CompletionPreviewNormalizeOptions = {};
    if (typeof payload?.previewEscapedWhitespace === "boolean")
      normalizeOptions.previewEscapedWhitespace = payload.previewEscapedWhitespace;
    const resolvedTabId = resolveExternalTabId({
      ...payload,
      providerId: providerId || "codex",
    });
    if ((providerId || "codex") === "codex" && (payload?.threadId || payload?.cwd)
      && resolvedTabId !== String(payload?.tabId || "").trim()) {
      try {
        void window.host?.utils?.perfLogCritical?.(`[notifications.renderer] externalCompletion.route ${JSON.stringify({
          sourceTab: payload?.tabId, resolvedTab: resolvedTabId, threadId: payload?.threadId,
          cwd: payload?.cwd, timestamp: payload?.timestamp, eventId: payload?.eventId,
        })}`);
      } catch {}
    }
    if (!resolvedTabId) {
      notifyLog(`externalCompletion skip: no tab match provider=${providerId} tab=${String(payload?.tabId || "")} env=${payload?.envLabel || ""}`);
      return;
    }
    const eventAt = Date.parse(payload?.timestamp || "");
    const currentTimer = agentTurnTimerByTabRef.current[resolvedTabId];
    if (payload.notificationKind === "started") {
      if (payload.completionKind === "subagent" || payload.agentId || payload.agentType) return;
      if (Number.isFinite(eventAt) && currentTimer
        && eventAt < (currentTimer.finishedAt || currentTimer.startedAt)) return;
      clearPendingOscCompletion(resolvedTabId, "external-started");
      delete resumeCompletionGuardByTabRef.current[resolvedTabId];
      if (currentTimer?.status !== "working") {
        delete completionSnapshotRef.current[resolvedTabId];
        clearPendingForTab(resolvedTabId);
        resetCodexErrorScanForTab(resolvedTabId, "external-started", { advanceTurn: true, clearFrameState: true });
      }
      startAgentTurnTimer(resolvedTabId);
      return;
    }
    if (providerId === "claude" && currentTimer?.status === "working" && Number.isFinite(eventAt)
      && eventAt < currentTimer.startedAt - 2000) {
      notifyLog(`externalCompletion skip tab=${resolvedTabId} reason=stale-claude-turn`);
      return;
    }
    if (payload.notificationKind === "attention") {
      handleAgentAttention(resolvedTabId, preview);
      return;
    }
    const cleanedPreview = normalizeCompletionPreview(preview, normalizeOptions);
    const hookEventName = String(payload?.hookEventName || "").trim();
    const completionKind = String(payload?.completionKind || "").trim().toLowerCase();
    const isSubagentCompletion = completionKind === "subagent" || hookEventName === "SubagentStop";
    const sessionId = String(payload?.threadId || "").trim();
    // 解析已核对会话和项目归属，不能再用未经核对的环境变量编号固化绑定。
    if (!isSubagentCompletion && sessionId && String(payload?.tabId || "").trim()
      && bindHistorySessionIdToTab(resolvedTabId, sessionId, true)) {
      // 绑定恢复不受完成通知去重或恢复期守卫影响，避免真实编号已到达却没有后续查询。
      prefetchHistoryForTabSilently(resolvedTabId, true);
      scheduleHistoryBindingRetry(resolvedTabId);
    }
    if (isSubagentCompletion) {
      notifyLog(`externalCompletion subagent tab=${resolvedTabId} previewLen=${cleanedPreview.length} agentType=${payload?.agentType || "n/a"} agentId=${payload?.agentId || "n/a"}`);
      handleSubagentCompletion(resolvedTabId, preview, payload?.agentType, payload?.agentId, normalizeOptions);
      return;
    }
    clearPendingOscCompletion(resolvedTabId, "external-arrived");
    notifyLog(`externalCompletion ok tab=${resolvedTabId} previewLen=${cleanedPreview.length}`);
    handleAgentCompletion(resolvedTabId, preview, "external", normalizeOptions);
  }

  // 监听主进程转发的开始、完成与等待输入事件（JSONL 桥接）。
  useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = window.host.notifications?.onExternalAgentComplete?.(handleExternalAgentCompletion);
    } catch {}
    return () => { try { off && off(); } catch {} };
  }, [bindHistorySessionIdToTab, handleAgentCompletion, handleSubagentCompletion, notifyLog, prefetchHistoryForTabSilently, resolveExternalTabId, scheduleHistoryBindingRetry]);

  // 监听主进程“退出确认”请求：用应用内 Dialog 替代原生对话框，保持 UI 风格一致
  useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = window.host.app?.onQuitConfirm?.((payload: { token: string; count: number }) => {
        const token = String(payload?.token || "").trim();
        const count = Math.max(0, Math.floor(Number(payload?.count) || 0));
        if (!token) return;
        const prev = quitConfirmTokenRef.current;
        if (prev && prev !== token) void respondQuitConfirm(false, prev);
        quitConfirmTokenRef.current = token;
        setQuitConfirm({ open: true, token, count });
      });
    } catch {}
    return () => { try { off && off(); } catch {} };
  }, [respondQuitConfirm]);

  // Filtered projects
  const pendingByProject = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [projectId, list] of Object.entries(tabsByProject)) {
      let sum = 0;
      for (const tab of list || []) {
        const pending = pendingCompletions[tab.id];
        if (typeof pending === 'number' && pending > 0) {
          sum += pending;
        }
      }
      if (sum > 0) map[projectId] = sum;
    }
    return map;
  }, [pendingCompletions, tabsByProject]);

  /**
   * 按项目聚合仍处于 working 状态的标签页数量，用于驱动项目行数量徽标的动态提示。
   */
  const workingByProject = useMemo(() => {
    const map: Record<string, number> = {};
    for (const [projectId, list] of Object.entries(tabsByProject)) {
      let sum = 0;
      for (const tab of list || []) {
        if (agentTurnTimerByTab[tab.id]?.status === "working") sum += 1;
      }
      if (sum > 0) map[projectId] = sum;
    }
    return map;
  }, [agentTurnTimerByTab, tabsByProject]);

  /**
   * 将项目列表映射为“最多一级”的目录树行：
   * - 根节点按当前排序（recent/name/manual）输出
   * - 子节点按 childOrderByParent 输出（仅在父节点展开时展示）
   */
  const dirTreeRows = useMemo(() => {
    const byId = new Map<string, Project>();
    for (const p of visibleProjects) {
      if (p?.id) byId.set(p.id, p);
    }
    const projectIds = new Set(projects.map((project) => project.id));
    const isChild = (id: string): boolean => projectIds.has(dirTreeStore.parentById[id]);
    const roots = sortedProjects.filter((p) => p?.id && !isChild(p.id));

    const rows: Array<{ project: Project; depth: 0 | 1; parentId?: string }> = [];
    for (const root of roots) {
      rows.push({ project: root, depth: 0 });
      const childIds = dirTreeStore.childOrderByParent[root.id] || [];
      const expanded = dirTreeStore.expandedById[root.id] !== false;
      if (!expanded) continue;
      for (const cid of childIds) {
        const child = byId.get(cid);
        if (!child) continue;
        rows.push({ project: child, depth: 1, parentId: root.id });
      }
    }
    return rows;
  }, [dirTreeStore.childOrderByParent, dirTreeStore.expandedById, dirTreeStore.parentById, projects, sortedProjects, visibleProjects]);

  const filtered = useMemo(() => {
    if (!query.trim()) return sortedProjects;
    const q = query.toLowerCase();
    return sortedProjects.filter((p) => {
      const id = String(p?.id || "").trim();
      const label = id ? String(dirTreeStore.labelById?.[id] || "") : "";
      return `${p.name} ${p.winPath} ${label}`.toLowerCase().includes(q);
    });
  }, [dirTreeStore.labelById, sortedProjects, query]);

  const tabsForProject = tabsByProject[selectedProjectId] || [];
  const activeTab = useMemo(() => tabsForProject.find((tab) => tab.id === activeTabId) || null, [tabsForProject, activeTabId]);

  // ---------- Actions ----------

  /**
   * 关闭并清理指定项目下的所有控制台/PTY 与关联内存状态。
   *
   * 说明：该方法不修改 projects 列表与隐藏列表，仅做运行态清理，供“隐藏项目/移除目录记录”等场景复用。
   */
  const cleanupProjectRuntime = useCallback((project: Project | null) => {
    if (!project) return;
    const projectTabs = tabsByProject[project.id] || [];
    const tabIds = projectTabs.map((tab) => tab.id);
    for (const tabId of tabIds) {
      const ptyId = ptyByTabRef.current[tabId];
      if (ptyId) {
        try { window.host.pty.close(ptyId); } catch {}
        unregisterPtyListener(ptyId, { forgetCodexErrorHistory: true });
        delete ptyByTabRef.current[tabId];
      }
      delete ptyAliveRef.current[tabId];
      delete tabExecEnvByTabRef.current[tabId];
      delete geminiWindowsEditorReadyByTabRef.current[tabId];
      delete geminiWslEditorReadyByTabRef.current[tabId];
      delete geminiExternalEditorShortcutByTabRef.current[tabId];
      clearPendingForTab(tabId);
      unregisterTabProject(tabId);
      try { tm.disposeTab(tabId, true); } catch (err) { console.warn('tm.disposeTab failed', err); }
    }
    if (tabIds.length > 0) {
      for (const tabId of tabIds) inputHistoryByTabRef.current.delete(tabId);
      setPtyByTab((prev) => {
        const next = { ...prev };
        for (const tabId of tabIds) delete next[tabId];
        return next;
      });
      setPtyAlive((prev) => {
        const next = { ...prev };
        for (const tabId of tabIds) delete next[tabId];
        return next;
      });
      setChipsByTab((prev) => {
        const next = { ...prev };
        for (const tabId of tabIds) delete next[tabId];
        return next;
      });
      setDraftByTab((prev) => {
        const next = { ...prev };
        for (const tabId of tabIds) delete next[tabId];
        return next;
      });
    }
    setTabsByProject((prev) => {
      if (!(project.id in prev)) return prev;
      const next = { ...prev };
      delete next[project.id];
      return next;
    });
    setActiveTabByProject((prev) => {
      if (!(project.id in prev)) return prev;
      const next = { ...prev };
      delete next[project.id];
      return next;
    });
    if (tabIds.includes(activeTabId || "")) {
      setActiveTab(null, { projectId: project.id, focusMode: 'immediate', allowDuringRename: true });
    }
    try { clearHistoryCache(); } catch {}
    setSelectedProjectId((prev) => (prev === project.id ? "" : prev));
    try { suppressAutoSelectRef.current = true; } catch {}
    setTabHistoryViewStateByKey((current) => {
      const next = { ...current };
      for (const tabId of tabIds)
        delete next[resolveTabHistoryViewStateKey(tabId, project.id)];
      delete next[resolveTabHistoryViewStateKey(null, project.id)];
      return next;
    });
    setCenterMode('console', project.id);
  }, [activeTabId, clearHistoryCache, setActiveTab, tabsByProject, tm]);

  /**
   * 隐藏项目：关闭该项目下的所有控制台/PTY，并将其加入隐藏列表（会持久化）。
   */
  const hideProject = useCallback((project: Project | null) => {
    if (!project) return;
    cleanupProjectRuntime(project);
    setHiddenProjects((prev) => applyHiddenProjectChange(prev, project, true));
    setHideProjectConfirm({ open: false, project: null });
    setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
  }, [cleanupProjectRuntime]);

  /**
   * 取消隐藏项目：移除该编号和同目录的隐藏记录。
   */
  const unhideProject = useCallback((project: Project | null) => {
    if (!project) return;
    setHiddenProjects((prev) => applyHiddenProjectChange(prev, project, false));
  }, []);

  /**
   * 将项目从 UI 列表中移除（仅移除记录，不删除磁盘目录），并清理该项目下的运行态资源。
   */
  const removeProjectFromUIList = useCallback((project: Project | null) => {
    if (!project) return;
    cleanupProjectRuntime(project);
    setProjects((prev) => prev.filter((p) => p.id !== project.id));
    setDirTreeStore((prev) => removeDirTreeProject(prev, project.id));
    setHiddenProjects((prev) => applyHiddenProjectChange(prev, project, false));
    setHideProjectConfirm({ open: false, project: null });
    setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
  }, [cleanupProjectRuntime]);

  function markProjectUsed(projectId: string | null | undefined) {
    try { suppressAutoSelectRef.current = true; } catch {}
    if (!projectId) return;
    try {
      const now = Date.now();
      setProjects((prev) => prev.map((x) => (x.id === projectId ? { ...x, lastOpenedAt: now } : x)));
    } catch {}
  }

  /**
   * 用最新项目对象回写到 projects 列表（优先按 id 匹配，winPath 兜底）。
   */
  const upsertProjectInList = useCallback((nextProject: Project) => {
    try {
      const next = nextProject as any;
      const nextId = String(next?.id || "").trim();
      const nextWin = String(next?.winPath || "").replace(/\\/g, "/").toLowerCase();
      if (!nextId && !nextWin) return;
      setProjects((prev) => {
        const byId = nextId ? prev.findIndex((p) => p.id === nextId) : -1;
        if (byId >= 0) {
          const copy = prev.slice();
          copy[byId] = { ...(prev[byId] as any), ...(nextProject as any) };
          return copy;
        }
        if (nextWin) {
          const byPath = prev.findIndex((p) => String(p.winPath || "").replace(/\\/g, "/").toLowerCase() === nextWin);
          if (byPath >= 0) {
            const copy = prev.slice();
            copy[byPath] = { ...(prev[byPath] as any), ...(nextProject as any), id: prev[byPath].id || nextId };
            return copy;
          }
        }
        return [nextProject, ...prev];
      });
    } catch {}
  }, []);

  /**
   * 标记某个项目已开始/存在内置代理引擎会话（用于抑制“移除目录记录”误判）。
   */
  const markProjectHasBuiltInSessions = useCallback((projectId: string) => {
    const id = String(projectId || "").trim();
    if (!id) return;
    setProjects((prev) => prev.map((p) => (p.id === id ? { ...p, hasBuiltInSessions: true, dirRecord: undefined } : p)));
  }, []);

  /**
   * 自定义 Provider 新建会话时记录目录：避免自定义引擎无法被会话扫描反推 cwd，导致该项目在下次扫描时“消失”。
   */
  const recordCustomProviderDirIfNeeded = useCallback(async (project: Project, providerId: string) => {
    try {
      const pid = String(providerId || "").trim();
      if (!pid || isBuiltInSessionProviderId(pid)) return;
      if (project?.hasBuiltInSessions === true) return;
      const existing = (project as any)?.dirRecord;
      if (existing && String(existing.kind || "") === "custom_provider" && String(existing.providerId || "") === pid) return;
      const res: any = await window.host.projects.add({ winPath: project.winPath, dirRecord: { providerId: pid } });
      if (res && res.ok && res.project) {
        upsertProjectInList(res.project as Project);
      }
    } catch {}
  }, [upsertProjectInList]);

  /** 先显示项目终端标签，再异步启动引擎；不在点击路径等待诊断日志。 */
  async function openConsoleForProject(project: Project) {
    if (!project) return;
    const providerId = activeProviderId;
    // 普通新建终端是点击热路径，直接使用已保存环境；环境修复由设置加载/显式切换/PTY 启动兜底承担。
    const env = getProviderEnv(providerId);
    const startupCmd = buildProviderStartupCmdFromItems(providerId, env, providerItemsRef.current);
    const tabName = buildConsoleTabNameForEnv(env, project.id);
    const tab: ConsoleTab = {
      id: uid(),
      name: String(tabName),
      nameSource: "default",
      providerId,
      windowId: currentWindowId,
      logs: [],
      createdAt: Date.now(),
    };
    let ptyId: string | undefined;
    registerTabProject(tab.id, project.id);
    const nextTabsByProject = {
      ...tabsByProjectRef.current,
      [project.id]: [...(tabsByProjectRef.current[project.id] || []), tab],
    };
    tabsByProjectRef.current = nextTabsByProject;
    setTabsByProject(nextTabsByProject);
    setActiveTab(tab.id, { projectId: project.id, focusMode: 'immediate', allowDuringRename: true, delay: 0 });
    try { setCenterMode('console', project.id); } catch {}

    try {
      uiLog(`openNewConsole start project=${project.name}`);
      const launchEnv = await buildProviderLaunchEnv(tab.id, tab.providerId, tab.name, env, startupCmd);
      if (!tabProjectRef.current[tab.id]) return;
      const openRes = await window.host.pty.openWSLConsole({
        terminal: env.terminal,
        distro: env.distro,
        wslPath: project.wslPath,
        winPath: project.winPath,
        cols: 80,
        rows: 24,
        startupCmd,
        env: launchEnv.env,
      });
      if (!tabProjectRef.current[tab.id]) {
        window.host.pty.close(openRes.id);
        return;
      }
      uiLog(`openNewConsole pty=${openRes.id}`);
      const actualEnv: Required<ProviderEnv> = {
        terminal: normalizeTerminalMode(openRes.terminal || env.terminal),
        distro: String(openRes.distro || env.distro || ""),
      };
      if (actualEnv.terminal !== env.terminal || String(actualEnv.distro || "").toLowerCase() !== String(env.distro || "").toLowerCase()) {
        const nextName = buildConsoleTabNameForEnv(actualEnv, project.id);
        tab.name = nextName;
        const renamedTabsByProject = {
          ...tabsByProjectRef.current,
          [project.id]: (tabsByProjectRef.current[project.id] || []).map((item) => item.id === tab.id && item.nameSource === "default" ? { ...item, name: nextName } : item),
        };
        tabsByProjectRef.current = renamedTabsByProject;
        setTabsByProject(renamedTabsByProject);
      }
      void notifyPtyFallbackIfNeeded({ providerId, requestedEnv: env, actualEnv, fallbackReason: openRes.fallbackReason }).catch(console.warn);
      tabExecEnvByTabRef.current[tab.id] = actualEnv;
      geminiWindowsEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWindowsEditorReady;
      geminiWslEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWslEditorReady;
      geminiExternalEditorShortcutByTabRef.current[tab.id] = launchEnv.geminiExternalEditorShortcut;
      ptyId = openRes.id;
    } catch (e) {
      if (!tabProjectRef.current[tab.id]) return;
      console.error('Failed to open PTY for project', e);
      closeTab(tab.id, project.id);
      alert(String(t('terminal:openFailed', { error: String((e as any)?.message || e) })));
      return;
    }

    // 内置代理引擎：即便会话记录落盘存在延迟，也先在 UI 侧标记，避免“自定义目录记录可移除”误判。
    if (isBuiltInSessionProviderId(providerId)) {
      markProjectHasBuiltInSessions(project.id);
    } else {
      void recordCustomProviderDirIfNeeded(project, providerId);
    }

    if (ptyId) {
      ptyByTabRef.current[tab.id] = ptyId;
      setPtyByTab((m) => ({ ...m, [tab.id]: ptyId }));
      ptyAliveRef.current[tab.id] = true;
      setPtyAlive((m) => ({ ...m, [tab.id]: true }));
      registerPtyForTab(tab.id, ptyId);
      try { tm.setPty(tab.id, ptyId); } catch (err) { console.warn('tm.setPty failed', err); }
    }
    try { window.host.projects.touch(project.id); } catch {}
    // 打开控制台后，立即在内存中更新最近使用时间，保证"最近使用优先"实时生效
    markProjectUsed(project.id);
  }
  // 点击"打开项目"：弹出系统选择目录并把选中目录加入项目，随后打开控制台
  async function openProjectPicker() {
    try {
      const res: any = await (window.host.utils as any).chooseFolder();
      if (!(res && res.ok && res.path)) return;
      const winPath = String(res.path || '').trim();
      if (!winPath) return;
      // 若该路径已在项目列表中，行为等同于点击对应项目
      const exists = projects.find((x) => String(x.winPath || '').replace(/\\/g, '/').toLowerCase() === winPath.replace(/\\/g, '/').toLowerCase());
      if (exists) {
        const added = await window.host.projects.add({ winPath });
        const project = added.ok && added.project ? added.project : exists;
        upsertProjectInList(project);
        // 用户显式打开：若该项目处于隐藏状态，自动取消隐藏，避免“已选中但列表不可见”的矛盾状态
        unhideProject(project);
        try { suppressAutoSelectRef.current = true; } catch {}
        setSelectedProjectId(exists.id);
        try { await openConsoleForProject(project); } catch {}
        return;
      }
      const added: any = await window.host.projects.add({ winPath });
      if (added && added.ok && added.project) {
        const p = added.project as Project;
        unhideProject(p);
        // 在选中项目前抑制自动选中历史详情
        try { suppressAutoSelectRef.current = true; } catch {}
        setProjects((s) => [p, ...s]);
        setSelectedProjectId(p.id);
        try { await openConsoleForProject(p); } catch {}
      }
    } catch (e) {
      console.warn('openProjectPicker failed', e);
    }
  }

  const attachTerminal = React.useCallback((tabId: string, el: HTMLDivElement) => {
    try { tm.attachToHost(tabId, el); } catch (err) { console.warn('attachTerminal via tm failed', err); }
  }, [tm]);

  /** 在当前项目新建终端，沿用打开项目时的同一条启动路径。 */
  function openNewConsole() {
    if (selectedProject) return openConsoleForProject(selectedProject);
  }

  /**
   * 按路径解析项目；若当前列表不存在则尝试自动加入项目列表。
   */
  const resolveProjectByPathAsync = useCallback(async (projectPath: string): Promise<Project | null> => {
    const rawPath = String(projectPath || "").trim();
    if (!rawPath) return null;
    const norm = rawPath.replace(/\\/g, "/").toLowerCase();
    let target = projectsRef.current.find((one) => String(one.winPath || "").replace(/\\/g, "/").toLowerCase() === norm) || null;
    if (!target) {
      try {
        const addRes: any = await window.host.projects.add({ winPath: rawPath });
        if (addRes && addRes.ok && addRes.project) {
          target = addRes.project as Project;
          upsertProjectInList(target);
        }
      } catch {}
    }
    return target;
  }, [upsertProjectInList]);

  /**
   * 为指定项目打开（或激活）Git 工作台标签。
   */
  const openGitWorkbenchTabForProjectId = useCallback((projectId: string): void => {
    const id = String(projectId || "").trim();
    if (!id) return;
    preloadGitWorkbenchModule();
    const currentTabsByProject = tabsByProjectRef.current;
    const projectTabs = currentTabsByProject[id] || [];
    const existing = projectTabs.find((tab) => tab.kind === "git" && isTabOwnedByWindow(tab, currentWindowId));
    if (existing) {
      setActiveTab(existing.id, { projectId: id, focusMode: "immediate", allowDuringRename: true, delay: 0 });
      try { setCenterMode("console", id); } catch {}
      markProjectUsed(id);
      return;
    }
    const existingAnyWindow = projectTabs.find((tab) => tab.kind === "git") || null;
    const detachedOwnedGitEntry = isDetachedTabWindow
      ? Object.entries(currentTabsByProject).flatMap(([ownedProjectId, list]) => {
          if (!Array.isArray(list) || list.length <= 0) return [];
          return list
            .filter((tab) => tab.kind === "git" && isTabOwnedByWindow(tab, currentWindowId))
            .map((tab) => ({ projectId: ownedProjectId, tab }));
        })[0] || null
      : null;
    if (isDetachedTabWindow && existingAnyWindow && !isTabOwnedByWindow(existingAnyWindow, currentWindowId)) {
      const returned = detachedOwnedGitEntry
        ? moveTabBetweenWindows(currentTabsByProject, detachedOwnedGitEntry.tab.id, MAIN_APP_WINDOW_ID)
        : { nextTabsByProject: currentTabsByProject, movedProjectId: "", changed: false };
      const moved = moveTabBetweenWindows(returned.nextTabsByProject, existingAnyWindow.id, currentWindowId);
      if (moved.changed) {
        tabsByProjectRef.current = moved.nextTabsByProject;
        setTabsByProject(moved.nextTabsByProject);
        setActiveTabByProject((prev) => {
          const next = { ...prev, [id]: existingAnyWindow.id };
          if (detachedOwnedGitEntry?.projectId && detachedOwnedGitEntry.projectId !== id) {
            const remainingSourceTabs = (moved.nextTabsByProject[detachedOwnedGitEntry.projectId] || []).filter(
              (tab) => isTabOwnedByWindow(tab, currentWindowId),
            );
            next[detachedOwnedGitEntry.projectId] = remainingSourceTabs[0]?.id || null;
          }
          return next;
        });
        setActiveTab(existingAnyWindow.id, { projectId: id, focusMode: "immediate", allowDuringRename: true, delay: 0 });
        try { setCenterMode("console", id); } catch {}
        markProjectUsed(id);
        return;
      }
    }
    if (isDetachedTabWindow && detachedOwnedGitEntry) {
      const moved = moveTabBetweenProjects(currentTabsByProject, detachedOwnedGitEntry.tab.id, id);
      if (moved.changed) {
        tabsByProjectRef.current = moved.nextTabsByProject;
        registerTabProject(detachedOwnedGitEntry.tab.id, id);
        setTabsByProject(moved.nextTabsByProject);
        setActiveTabByProject((prev) => {
          const next = { ...prev, [id]: detachedOwnedGitEntry.tab.id };
          if (moved.sourceProjectId && moved.sourceProjectId !== id) {
            const remainingSourceTabs = (moved.nextTabsByProject[moved.sourceProjectId] || []).filter(
              (tab) => isTabOwnedByWindow(tab, currentWindowId),
            );
            next[moved.sourceProjectId] = remainingSourceTabs[0]?.id || null;
          }
          return next;
        });
        setActiveTab(detachedOwnedGitEntry.tab.id, { projectId: id, focusMode: "immediate", allowDuringRename: true, delay: 0 });
        try { setCenterMode("console", id); } catch {}
        markProjectUsed(id);
        return;
      }
    }
    if (existingAnyWindow) {
      markProjectUsed(id);
      return;
    }
    const tab: ConsoleTab = {
      id: uid(),
      name: String(t("git:workbench.misc.bottomTabs.git", "Git")),
      kind: "git",
      providerId: "git",
      windowId: currentWindowId,
      logs: [],
      createdAt: Date.now(),
    };
    registerTabProject(tab.id, id);
    setTabsByProject((m) => ({ ...m, [id]: [tab, ...(m[id] || [])] }));
    setActiveTab(tab.id, { projectId: id, focusMode: "immediate", allowDuringRename: true, delay: 0 });
    try { setCenterMode("console", id); } catch {}
    markProjectUsed(id);
  }, [currentWindowId, isDetachedTabWindow, markProjectUsed, t]);

  /**
   * 统一处理 Git 工作台打开请求，先切换项目/标签，再把意图广播给具体工作台实例。
   */
  const openGitWorkbenchWithRequestAsync = useCallback(async (
    payload: {
      actionId?: string;
      projectId?: string;
      projectPath?: string;
      prefillCommitMessage?: string;
      focusCommitMessage?: boolean;
      selectCommitMessage?: boolean;
      requestId?: number;
      receivedAt?: number;
    },
    options?: { publishRequest?: boolean },
  ): Promise<boolean> => {
    const requestedProjectId = String(payload?.projectId || "").trim();
    const requestedProjectPath = String(payload?.projectPath || "").trim();
    let target = requestedProjectId
      ? (projectsRef.current.find((one) => String(one.id || "").trim() === requestedProjectId) || null)
      : null;
    if (!target && requestedProjectPath)
      target = await resolveProjectByPathAsync(requestedProjectPath);
    if (!target) return false;
    unhideProject(target);
    try { suppressAutoSelectRef.current = true; } catch {}
    setSelectedProjectId(target.id);
    openGitWorkbenchTabForProjectId(target.id);
    if (options?.publishRequest === false) return true;
    publishGitWorkbenchHostRequest(createGitWorkbenchHostRequest(
      isGitWorkbenchCommitLikeActionId(payload?.actionId)
        || payload?.focusCommitMessage === true
        || payload?.selectCommitMessage === true
        ? "commit"
        : "show",
      {
        actionId: payload?.actionId,
        projectId: target.id,
        projectPath: String(target.winPath || requestedProjectPath || "").trim() || undefined,
        prefillCommitMessage: payload?.prefillCommitMessage,
        focusCommitMessage: payload?.focusCommitMessage === true,
        selectCommitMessage: payload?.selectCommitMessage === true,
        requestId: payload?.requestId,
        receivedAt: payload?.receivedAt,
      },
    ));
    return true;
  }, [openGitWorkbenchTabForProjectId, resolveProjectByPathAsync, unhideProject]);

  /**
   * 按路径在应用内打开目标项目并切换到 Git 标签。
   */
  const openGitWorkbenchForPathAsync = useCallback(async (projectPath: string): Promise<boolean> => {
    return await openGitWorkbenchWithRequestAsync({ projectPath }, { publishRequest: false });
  }, [openGitWorkbenchWithRequestAsync]);

  useEffect(() => {
    if (gitGraphProbeAutoOpenRef.current) return;
    if (!projectsHydrated || !isDevEnvironment) return;
    if (!GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH) return;
    const targetPathKey = GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH.replace(/\\/g, "/").trim().toLowerCase();
    const hasTargetProject = projects.some((project) => String(project.winPath || "").replace(/\\/g, "/").trim().toLowerCase() === targetPathKey);
    if (!hasTargetProject) return;

    let cancelled = false;
    gitGraphProbeAutoOpenRef.current = true;
    void (async () => {
      try {
        const debugConfig = await window.host?.debug?.get?.();
        if (cancelled) return;
        if (!debugConfig?.global?.diagLog) return;
        try { await window.host?.utils?.perfLog?.(`[git-graph-probe] auto-open target=${GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH}`); } catch {}
        const opened = await openGitWorkbenchWithRequestAsync({ projectPath: GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH }, { publishRequest: false });
        if (cancelled) return;
        try { await window.host?.utils?.perfLog?.(`[git-graph-probe] auto-open result=${opened ? "ok" : "miss"} target=${GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH}`); } catch {}
      } catch (error) {
        if (cancelled) return;
        try { await window.host?.utils?.perfLog?.(`[git-graph-probe] auto-open error=${String((error as any)?.message || error || "")}`); } catch {}
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [GIT_GRAPH_RUNTIME_PROBE_PROJECT_PATH, isDevEnvironment, openGitWorkbenchWithRequestAsync, projects, projectsHydrated]);

  useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = window.host.gitWorkbench?.onShowRequest?.((payload: {
        actionId?: string;
        projectId?: string;
        projectPath?: string;
        prefillCommitMessage?: string;
        focusCommitMessage?: boolean;
        selectCommitMessage?: boolean;
        requestId?: number;
        receivedAt?: number;
      }) => {
        void openGitWorkbenchWithRequestAsync(payload);
      });
    } catch {}
    return () => { try { off && off(); } catch {} };
  }, [openGitWorkbenchWithRequestAsync]);

  /**
   * 按路径在应用内打开一个普通终端标签，并执行指定启动命令。
   */
  const openInternalTerminalForPathAsync = useCallback(async (args: {
    projectPath: string;
    startupCmd: string;
    title?: string;
  }): Promise<boolean> => {
    const startupCmd = String(args?.startupCmd || "").trim();
    if (!startupCmd) return false;
    const target = await resolveProjectByPathAsync(String(args?.projectPath || ""));
    if (!target) return false;

    unhideProject(target);
    try { suppressAutoSelectRef.current = true; } catch {}
    setSelectedProjectId(target.id);

    const requestedEnv = getProviderEnv(activeProviderId);
    const env = await resolveVisibleProviderEnv(activeProviderId, requestedEnv, { persist: true });
    const defaultTitle = buildConsoleTabNameForEnv(env, target.id);
    const tab: ConsoleTab = {
      id: uid(),
      name: String(args?.title || "").trim() || defaultTitle,
      nameSource: "manual",
      kind: "terminal",
      providerId: activeProviderId,
      windowId: currentWindowId,
      logs: [],
      createdAt: Date.now(),
    };

    let ptyId: string | undefined;
    try {
      const launchEnv = await buildProviderLaunchEnv(tab.id, tab.providerId, tab.name, env, startupCmd);
      const openRes = await window.host.pty.openWSLConsole({
        terminal: env.terminal,
        distro: env.distro,
        wslPath: target.wslPath,
        winPath: target.winPath,
        cols: 80,
        rows: 24,
        startupCmd,
        env: launchEnv.env,
      });
      const actualEnv: Required<ProviderEnv> = {
        terminal: normalizeTerminalMode(openRes.terminal || env.terminal),
        distro: String(openRes.distro || env.distro || ""),
      };
      if (actualEnv.terminal !== env.terminal || String(actualEnv.distro || "").toLowerCase() !== String(env.distro || "").toLowerCase())
        tab.name = buildConsoleTabNameForEnv(actualEnv, target.id);
      await notifyPtyFallbackIfNeeded({ providerId: activeProviderId, requestedEnv: env, actualEnv, fallbackReason: openRes.fallbackReason });
      tabExecEnvByTabRef.current[tab.id] = actualEnv;
      geminiWindowsEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWindowsEditorReady;
      geminiWslEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWslEditorReady;
      geminiExternalEditorShortcutByTabRef.current[tab.id] = launchEnv.geminiExternalEditorShortcut;
      ptyId = openRes.id;
    } catch {
      return false;
    }

    if (isBuiltInSessionProviderId(activeProviderId))
      markProjectHasBuiltInSessions(target.id);
    else
      void recordCustomProviderDirIfNeeded(target, activeProviderId);
    registerTabProject(tab.id, target.id);
    setTabsByProject((m) => ({ ...m, [target.id]: [...(m[target.id] || []), tab] }));
    setActiveTab(tab.id, { focusMode: "immediate", allowDuringRename: true, delay: 0 });

    if (ptyId) {
      ptyByTabRef.current[tab.id] = ptyId;
      setPtyByTab((m) => ({ ...m, [tab.id]: ptyId }));
      ptyAliveRef.current[tab.id] = true;
      setPtyAlive((m) => ({ ...m, [tab.id]: true }));
      registerPtyForTab(tab.id, ptyId);
      try { tm.setPty(tab.id, ptyId); } catch {}
    }

    try { window.host.projects.touch(target.id); } catch {}
    try { setCenterMode("console", target.id); } catch {}
    markProjectUsed(target.id);
    return true;
  }, [
    activeProviderId,
    buildConsoleTabNameForEnv,
    buildProviderLaunchEnv,
    currentWindowId,
    getProviderEnv,
    markProjectHasBuiltInSessions,
    markProjectUsed,
    notifyPtyFallbackIfNeeded,
    recordCustomProviderDirIfNeeded,
    resolveProjectByPathAsync,
    resolveVisibleProviderEnv,
    tm,
    unhideProject,
  ]);

  /**
   * 打开（或激活）当前项目的 Git 工具标签页。
   */
  function openGitWorkbenchTab() {
    if (!selectedProject) return;
    preloadGitWorkbenchModule();
    openGitWorkbenchTabForProjectId(selectedProject.id);
  }

  // 当历史范围或项目上下文变更时，加载对应范围的历史记录
  useEffect(() => {
    let cancelled = false;
    // 同范围刷新保留已加载的页和滚动锚点；切换范围才重置分页深度。
    const descriptor = historyScopeDescriptorRef.current;
    const projectKey = descriptor.cacheKey;
    const sameScope = historyLoadedScopeRef.current === projectKey;
    const previousPage = historyBrowsePageRef.current;
    const keepVisible = sameScope && previousPage.sessions.length > 0;
    historyLoadedScopeRef.current = projectKey;
    historyPageRequestRef.current++;
    historyLoadingMoreRef.current = false;
    historyRefreshingRef.current = true;
    if (!sameScope) historyPageCapacityRef.current = HISTORY_PAGE_INITIAL_LIMIT;
    const capacity = historyPageCapacityRef.current;
    setHistoryLoadingMore(false);
    setHistoryLoadMoreFailed(false);

    (async () => {
      if (!descriptor.primaryProject && descriptor.effectiveScope !== "all_sessions") {
        setHistoryBrowsePage({ sessions: [] });
        historyRefreshingRef.current = false;
        setSelectedHistoryDir(null);
        setSelectedHistoryId(null);
        setHistoryLoading(false);
        return;
      }
      // 如果是用户刚刚通过点击项目触发的切换，则抑制自动选中历史（保持控制台视图）
      const skipAuto = suppressAutoSelectRef.current;
      const cached = keepVisible ? undefined : getHistoryCache(projectKey);
      if (!keepVisible) {
        const cachedSessions = cached?.sessions || [];
        const visibleCachedSessions = retainBoundHistorySessionInList(cachedSessions, projectKey);
        setHistoryLoading(cachedSessions.length === 0);
        setHistoryBrowsePage({ ...cached, sessions: visibleCachedSessions });
        if (cachedSessions.length && !skipAuto) reconcileLatestHistorySelection(visibleCachedSessions, projectKey);
      }
      try {
        const { page: result, changes } = await fetchHistoryPage(descriptor, capacity, undefined, keepVisible && !previousPage.summaryPending);
        if (cancelled || projectKey !== selectedHistoryCacheKeyRef.current) return;
        if (skipAuto) suppressAutoSelectRef.current = false;
        // 后台补录时，不用不完整的内存摘要覆盖已经核对过的磁盘页。
        if (cached && !cached.summaryPending && result.summaryPending) return;
        const page = applyHistoryIndexChanges(result, changes, capacity);
        const nextSessions = retainBoundHistorySessionInList(page.sessions, projectKey);
        setHistoryBrowsePage({ ...page, sessions: nextSessions });
        setHistoryCache(projectKey, page);
        // 校验并修正当前选择，避免缓存残留导致的空白详情。
        if (!skipAuto) reconcileLatestHistorySelection(nextSessions, projectKey);
      } catch (e) {
        if (!cancelled) console.warn('history.list failed', e);
      } finally {
        if (!cancelled) {
          historyRefreshingRef.current = false;
          setHistoryLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [historyScopeDescriptor.cacheKey, historyScopeDescriptor.effectiveScope, historyInvalidateNonce, getHistoryCache, fetchHistoryPage, HISTORY_PAGE_INITIAL_LIMIT, applyHistoryIndexChanges, reconcileLatestHistorySelection, retainBoundHistorySessionInList, setHistoryCache]);

  // 订阅索引器事件：新增/更新/删除时，若属于当前历史范围则立即更新 UI
  useEffect(() => {
    const projectNeedles = historyScopeDescriptor.projectNeedles;
    const cacheKey = historyScopeDescriptor.cacheKey;
    const belongsToSelected = (item: any): boolean => {
      if (historyScopeDescriptor.favoritesOnly && !historyFavoriteMatcherRef.current(item)) return false;
      if (historyScopeDescriptor.effectiveScope === "all_sessions") return true;
      try {
        const dirKey = String((item && (item.dirKey || '')) || '');
        const ownerProject = resolveHistoryProjectByDirKey(dirKey);
        if (ownerProject) return historyScopeProjectIdSet.has(ownerProject.id);
        const normalizedDirKey = canonicalizePath(dirKey);
        if (normalizedDirKey) return projectNeedles.some((n) => pathStartsWithBoundary(normalizedDirKey, n));
      } catch {}
      try {
        const pid = String(item?.providerId || '').toLowerCase();
        if (pid === 'gemini') {
          const hs = String(item?.projectHash || '').trim().toLowerCase();
          const hp = extractGeminiProjectHashFromPath(String(item?.filePath || ''));
          const h = hs || hp || '';
          if (h && geminiProjectHashNeedlesRef.current.has(h)) return true;
        }
      } catch {}
      return false;
    };
    /** 更新已加载的摘要，并让正文命中跟随当前会话文件。 */
    const upsertSessions = (items: any[]) => {
      if (!Array.isArray(items) || items.length === 0) return;
      refreshHistorySearch();
      const changes: HistoryIndexChanges = new Map();
      const codexFiles = new Map<string, string>();
      const inFlight = historyPageChangesRef.current;
      for (const item of items) {
        const filePath = item?.filePath;
        if (typeof filePath !== "string" || !filePath) continue;
        const session = mapHistoryListItemToSession(item);
        const key = historySessionKey(session);
        const scoped = belongsToSelected(item) ? session : null;
        changes.set(key, scoped);
        if (inFlight?.scopeKey === cacheKey) inFlight.items.set(key, scoped);
        if (session.providerId === "codex") {
          codexFiles.set(key, filePath);
          historyBodyFilesRef.current?.set(key, filePath);
        }
      }
      if (codexFiles.size) {
        /** 只清除被另一份文件替换的正文命中。 */
        const replaced = (session: HistorySession) => {
          const path = codexFiles.get(historySessionKey(session));
          return path !== undefined && path !== session.filePath;
        };
        setHistoryBodySearchResult((result) => result?.sessions.some(replaced)
          ? { ...result, sessions: result.sessions.filter((session) => !replaced(session)) } : result);
      }
      const opened = openedHistorySessionRef.current;
      if (opened?.scopeKey === cacheKey) {
        const current = changes.get(historySessionKey(opened.session));
        if (current !== undefined)
          openedHistorySessionRef.current = current ? { scopeKey: cacheKey, session: current } : null;
      }
      const capacity = historyPageCapacityRef.current + (historyLoadingMoreRef.current ? HISTORY_PAGE_SIZE : 0);
      setHistoryBrowsePage((current) => {
        const next = applyHistoryIndexChanges(current, changes, capacity);
        if (next === current) return current;
        setHistoryCache(cacheKey, next);
        const sessions = retainBoundHistorySessionInList(next.sessions, cacheKey);
        return sessions === next.sessions ? next : { ...next, sessions };
      });
    };
    /**
     * 索引整体失效时限流刷新等待中的标签，作为缺少增量摘要时的兜底。
     */
    const refreshPendingHistoryBindingsAfterInvalidation = (): void => {
      const now = Date.now();
      for (const [tabId, state] of Array.from(historyBindingRetryByTabRef.current.entries())) {
        if (state.expiresAt <= now) {
          clearHistoryBindingRetry(tabId);
          continue;
        }
        if (now - state.lastInvalidationRefreshAt < HISTORY_BINDING_INVALIDATION_REFRESH_GAP_MS) continue;
        state.lastInvalidationRefreshAt = now;
        prefetchHistoryForTabSilently(tabId, true);
      }
    };
    const removeOne = (filePath: string) => {
      if (!filePath) return;
      removeHistorySearchSessions((session) => session.filePath === filePath);
      setHistorySessions((cur) => {
        const next = cur.filter((x) => (x.filePath || x.id) !== filePath);
        if (next.length === cur.length) return cur;
        try {
          setHistoryCache(cacheKey, { ...historyBrowsePageRef.current, sessions: next });
        } catch {}
        // 若当前选中项被移除，选择同组最新一条
        if (selectedHistoryId && !next.some((x) => x.id === selectedHistoryId)) {
          const nowRef = new Date();
          const keyOf = (item?: HistorySession) => historyTimelineGroupKey(item, nowRef);
          const removedSession = cur.find((x) => (x.filePath || x.id) === filePath);
          const key = removedSession ? keyOf(removedSession) : HISTORY_UNKNOWN_GROUP_KEY;
          const restInGroup = next
            .filter((x) => keyOf(x) === key)
            .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
          if (restInGroup.length > 0) setSelectedHistoryId(restInGroup[0].id);
          else {
            const groups = Array.from(new Set(next.map((x) => keyOf(x))));
            const firstKey = groups[0] || null;
            setSelectedHistoryDir(firstKey);
            if (firstKey) {
              const firstInDir = next
                .filter((x) => keyOf(x) === firstKey)
                .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())[0];
              setSelectedHistoryId(firstInDir ? firstInDir.id : null);
            } else {
              setSelectedHistoryId(null);
            }
          }
          setCenterMode('history');
        }
        return next;
      });
    };
    const unsubAdd = window.host.history.onIndexAdd?.((payload: { items: any[] }) => {
      try { upsertSessions(payload?.items || []); } catch {}
      try { bindPendingHistoryFromIndexItems(payload?.items || []); } catch {}
    }) || (() => {});
    const unsubUpd = window.host.history.onIndexUpdate?.((payload: { item: any }) => {
      const item = payload?.item;
      try { upsertSessions([item]); } catch {}
      try {
        const itemId = String(item?.id || "").trim();
        const itemProvider = String(item?.providerId || "").trim().toLowerCase();
        const selected = historySessionsRef.current.find((session) => session.id === selectedHistoryId);
        const selectedProvider = String(selected?.providerId || "").trim().toLowerCase();
        const sameSessionId = !!selectedHistoryId && itemId === selectedHistoryId
          && (!itemProvider || !selectedProvider || itemProvider === selectedProvider);
        const itemPath = String(item?.filePath || "").trim().replace(/\\/g, "/").toLowerCase();
        const selectedPath = String(selected?.filePath || "").trim().replace(/\\/g, "/").toLowerCase();
        const sameSessionPath = itemPath !== "" && itemPath === selectedPath;
        if (sameSessionId || sameSessionPath) setHistoryDetailRefreshNonce((current) => current + 1);
      } catch {}
      try { bindPendingHistoryFromIndexItems(item ? [item] : []); } catch {}
    }) || (() => {});
    const unsubRem = window.host.history.onIndexRemove?.((payload: { filePath: string }) => {
      try { removeOne(String(payload?.filePath || '')); } catch {}
    }) || (() => {});
    const unsubInvalidate = window.host.history.onIndexInvalidate?.((_payload: { reason?: string }) => {
      historyRemovalRevisionRef.current++;
      try {
        clearHistoryCache();
      } catch {}
      try { setHistoryInvalidateNonce((x) => x + 1); } catch {}
      try { refreshPendingHistoryBindingsAfterInvalidation(); } catch {}
    }) || (() => {});
    return () => { try { unsubAdd(); } catch {}; try { unsubUpd(); } catch {}; try { unsubRem(); } catch {}; try { unsubInvalidate(); } catch {}; };
  }, [applyHistoryIndexChanges, bindPendingHistoryFromIndexItems, clearHistoryBindingRetry, clearHistoryCache, HISTORY_PAGE_SIZE, historyScopeDescriptor.cacheKey, historyScopeDescriptor.effectiveScope, historyScopeDescriptor.projectNeedles, historyScopeProjectIdSet, mapHistoryListItemToSession, pathStartsWithBoundary, prefetchHistoryForTabSilently, refreshHistorySearch, removeHistorySearchSessions, resolveHistoryProjectByDirKey, retainBoundHistorySessionInList, selectedHistoryId, setHistoryCache, setHistorySessions]);

  // Subscribe to PTY exit/error events：标记退出并更新计数（不修改标签名）
  useEffect(() => {
    const unsubExit = typeof window.host.pty.onExit === 'function'
      ? window.host.pty.onExit((payload) => {
          const { id } = payload;
          // find tabId
          const tabId = Object.keys(ptyByTabRef.current).find((k) => ptyByTabRef.current[k] === id);
          if (!tabId) return;
          // 标记存活状态为 false，并移除映射，避免后续写入
          try {
            ptyAliveRef.current[tabId] = false;
            setPtyAlive((m) => ({ ...m, [tabId]: false }));
            delete ptyByTabRef.current[tabId];
            setPtyByTab((m) => { const n = { ...m }; delete n[tabId]; return n; });
            unregisterPtyListener(id, { forgetCodexErrorHistory: true });
          } catch {}
        })
      : () => {};

    return () => { try { unsubExit(); } catch {} };
  }, [selectedProjectId]);

  /**
   * 收集 Grok 图片附件的绝对路径；官方 TUI 要求每张图片作为独立粘贴事件发送。
   */
  function collectGrokAttachmentPaths(tabId: string): string[] {
    const { chipsByTab } = inputValuesByTabRef.current;
    const targetTab = tabs.find((tab) => tab.id === tabId) || null;
    if (targetTab?.providerId !== "grok") return [];
    const execEnv = getTabExecEnv(tabId, targetTab.providerId);
    return resolveGrokAttachmentPaths({
      chips: chipsByTab[tabId] || [],
      terminalMode: execEnv.terminal as any,
      projectWinRoot: selectedProject?.winPath,
      projectWslRoot: selectedProject?.wslPath,
    });
  }

  /**
   * 将当前标签页的路径 Chip 与草稿编译为发送正文。
   */
  function compileTextFromChipsAndDraft(tabId: string): string {
    const { draftByTab, chipsByTab } = inputValuesByTabRef.current;
    const targetTab = tabs.find((tab) => tab.id === tabId) || null;
    const isGeminiTab = targetTab?.providerId === "gemini" || targetTab?.providerId === "antigravity";
    const isGrokTab = targetTab?.providerId === "grok";
    const execEnv = targetTab ? getTabExecEnv(tabId, targetTab.providerId) : { terminal: terminalMode, distro: wslDistro };
    const execTerminal = execEnv.terminal as any;
    const chips = chipsByTab[tabId] || [];
    const draft = draftByTab[tabId] || "";
    const parts: string[] = [];
    if (chips.length > 0) {
      const chipText = chips
          .map((c) => {
            if (isGrokTab && isGeminiImageChip(c)) return "";
            if (isGeminiTab && isGeminiImageChip(c)) {
              const geminiPath = isWindowsLike(execTerminal)
                ? String(c.winPath || "").trim()
                : String(c.wslPath || "").trim();
              const token = buildGeminiImageAttachmentToken(geminiPath, execTerminal);
              if (token) return token;
            }
            if (isWindowsLike(execTerminal)) {
              // 优先 Windows 路径；若不存在，则从 WSL 路径推导
              let wp = String(c.winPath || '').trim();
              if (!wp) {
                const wsl = String(c.wslPath || '').trim();
                if (wsl) {
                  const m = wsl.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
                  if (m) {
                    wp = `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
                  } else if (selectedProject && selectedProject.wslPath && selectedProject.winPath) {
                    // 若为绝对 WSL 且在项目内，映射为 Windows 绝对路径
                    const rootW = String(selectedProject.wslPath).replace(/\\/g, '/');
                    const w = wsl.replace(/\\/g, '/');
                    if (w === rootW || w.startsWith(rootW + '/')) {
                      const rel = w.slice(rootW.length).replace(/^\/+/, '').replace(/\//g, '\\');
                      wp = String(selectedProject.winPath).replace(/\/+$/, '') + (rel ? (String(selectedProject.winPath).endsWith('\\') ? '' : '\\') + rel : '');
                    }
                  }
                }
              }
              return wp ? ('`' + wp + '`') : (c.fileName || '');
            }
            // 默认 WSL 模式
            return c.wslPath ? ('`' + c.wslPath + '`') : (c.winPath || c.fileName || '');
          })
          .filter(Boolean)
          .join("\n");
      if (chipText) parts.push(chipText);
    }
    if (draft && draft.trim()) {
      if (parts.length > 0) parts.push("");
      parts.push(draft.trim());
    }
    return parts.join("\n");
  }

  /**
   * 将指定路径作为输入附件追加到当前普通终端标签页，等价于把该路径拖入输入框。
   */
  const referencePathInActiveInput = useCallback(async (args: {
    path?: string | null;
    fileNameFallback?: string;
    noticeTitle?: string;
  }): Promise<boolean> => {
    const rawPath = String(args.path || "").trim();
    if (!rawPath) return false;
    const targetTab = (activeTab && activeTab.kind !== "git")
      ? activeTab
      : (tabsForProject.find((tab) => tab.kind !== "git") || null);
    if (!targetTab) {
      setNoticeDialog({
        open: true,
        title: String(args.noticeTitle || t("history:referenceInSession")),
        message: String(t("history:referenceNoActiveInput")),
      });
      return false;
    }

    let probe: WinPathProbeResult | null = null;
    try {
      probe = await probeWinPathKind(rawPath);
    } catch {}
    const execEnv = getTabExecEnv(targetTab.id, targetTab.providerId);
    const chip = buildPathChipFromPath({
      rawPath,
      probe,
      runEnv: execEnv.terminal as any,
      winRoot: selectedProject?.winPath,
      projectPathStyle,
      fileNameFallback: args.fileNameFallback || "",
    });
    if (!chip) return false;

    setChipsByTab((prev) => ({
      ...prev,
      [targetTab.id]: mergePathChips(prev[targetTab.id] || [], [chip]),
    }));
    try { setCenterMode("console"); } catch {}
    setActiveTab(targetTab.id, { projectId: selectedProjectId, focusMode: "immediate", allowDuringRename: true, delay: 0 });
    try {
      requestAnimationFrame(() => {
        try { scheduleFocusForTab(targetTab.id, { immediate: true, allowDuringRename: true }); } catch {}
      });
    } catch {}
    return true;
  }, [activeTab, getTabExecEnv, projectPathStyle, scheduleFocusForTab, selectedProject?.winPath, selectedProjectId, setActiveTab, tabsForProject, t]);

  /**
   * 将历史会话文件作为输入附件追加到当前普通终端标签页。
   */
  const referenceHistorySessionInActiveInput = useCallback(async (session?: HistorySession | null): Promise<boolean> => {
    return referencePathInActiveInput({
      path: session?.filePath,
      fileNameFallback: session?.title || session?.id || "",
      noticeTitle: String(t("history:referenceInSession")),
    });
  }, [referencePathInActiveInput, t]);

  /**
   * 将项目目录作为输入附件追加到当前普通终端标签页。
   */
  const referenceProjectInActiveInput = useCallback(async (project?: Project | null): Promise<boolean> => {
    return referencePathInActiveInput({
      path: project?.winPath || project?.wslPath,
      fileNameFallback: project?.name || project?.id || "",
      noticeTitle: String(t("projects:ctxReferenceInSession")),
    });
  }, [referencePathInActiveInput, t]);

  const requestInputFullscreenOpen = useCallback((tabId: string) => {
    if (!tabId) return;
    const isClosing = !!inputFullscreenClosingTabs[tabId];
    const stableOpen = !!inputFullscreenByTab[tabId] && !isClosing;
    if (stableOpen) return;
    const timers = fullscreenCloseTimersRef.current;
    if (typeof timers[tabId] === 'number') {
      window.clearTimeout(timers[tabId]);
      delete timers[tabId];
    }
    setInputFullscreenClosingTabs((m) => {
      if (!m[tabId]) return m;
      const next = { ...m };
      delete next[tabId];
      return next;
    });
    setInputFullscreenByTab((m) => {
      if (m[tabId]) return m;
      return { ...m, [tabId]: true };
    });
  }, [inputFullscreenByTab, inputFullscreenClosingTabs]);

  const requestInputFullscreenClose = useCallback((tabId: string, options?: InputFullscreenCloseOptions) => {
    if (!tabId) return;
    const isOpen = !!inputFullscreenByTab[tabId];
    const isClosing = !!inputFullscreenClosingTabs[tabId];
    if (!isOpen && !isClosing) return;
    const timers = fullscreenCloseTimersRef.current;
    if (typeof timers[tabId] === 'number') {
      window.clearTimeout(timers[tabId]);
      delete timers[tabId];
    }
    if (options?.immediate) {
      setInputFullscreenClosingTabs((m) => {
        if (!m[tabId]) return m;
        const next = { ...m };
        delete next[tabId];
        return next;
      });
      setInputFullscreenByTab((m) => {
        if (!m[tabId]) return m;
        const next = { ...m };
        delete next[tabId];
        return next;
      });
      return;
    }
    setInputFullscreenClosingTabs((m) => (m[tabId] ? m : { ...m, [tabId]: true }));
    const timer = window.setTimeout(() => {
      setInputFullscreenClosingTabs((m) => {
        if (!m[tabId]) return m;
        const next = { ...m };
        delete next[tabId];
        return next;
      });
      setInputFullscreenByTab((m) => {
        if (!m[tabId]) return m;
        const next = { ...m };
        delete next[tabId];
        return next;
      });
      delete fullscreenCloseTimersRef.current[tabId];
    }, INPUT_FULLSCREEN_TRANSITION_MS);
    fullscreenCloseTimersRef.current[tabId] = timer;
  }, [inputFullscreenByTab, inputFullscreenClosingTabs]);

  const setInputFullscreenState = useCallback((tabId: string, next: boolean) => {
    if (!tabId) return;
    if (next) requestInputFullscreenOpen(tabId);
    else requestInputFullscreenClose(tabId);
  }, [requestInputFullscreenClose, requestInputFullscreenOpen]);

  const toggleInputFullscreen = useCallback((tabId: string) => {
    if (!tabId) return;
    const isOpen = !!inputFullscreenByTab[tabId];
    const isClosing = !!inputFullscreenClosingTabs[tabId];
    if (isOpen && !isClosing) requestInputFullscreenClose(tabId);
    else requestInputFullscreenOpen(tabId);
  }, [inputFullscreenByTab, inputFullscreenClosingTabs, requestInputFullscreenClose, requestInputFullscreenOpen]);

  /**
   * 将输入区内容发送到当前标签页终端，并在首条发送时启动“Working 计时”。
   */
  async function sendCommand(scheduled?: ScheduledMessage): Promise<boolean> {
    const { draftByTab, chipsByTab } = inputValuesByTabRef.current;
    const targetTab = scheduled
      ? (tabsByProjectRef.current[scheduled.projectId] || []).find((tab) => tab.id === scheduled.tabId)
      : activeTab;
    if (!targetTab || pendingCommandSendByTabRef.current.has(targetTab.id)) return false;
    if (scheduled && (!isTabOwnedByWindow(targetTab, currentWindowId) || targetTab.providerId !== scheduled.providerId || ptyByTabRef.current[targetTab.id] !== scheduled.ptyId)) return false;
    const text = scheduled ? scheduled.text : compileTextFromChipsAndDraft(targetTab.id);
    const attachmentPaths = scheduled ? scheduled.attachmentPaths : collectGrokAttachmentPaths(targetTab.id);
    if (!text.trim() && attachmentPaths.length <= 0) return false;
    const pid = ptyByTabRef.current[targetTab.id];
    if (!pid) return false;
    const targetProject = scheduled
      ? { id: scheduled.projectId, winPath: scheduled.projectWinRoot, wslPath: scheduled.projectWslRoot, name: scheduled.projectName }
      : selectedProject;
    const effectiveSendMode = scheduled ? "write_and_enter" : sendMode;
    const activeEnv = tabExecEnvByTabRef.current[targetTab.id] || getProviderEnv(targetTab.providerId);
    if (isTerminalFrontendDebugEnabled()) {
      try {
        await (window as any).host?.utils?.perfLogCritical?.(
          `[terminal.scroll-debug app] send.start tab=${targetTab.id} provider=${targetTab.providerId} mode=${effectiveSendMode} textLen=${text.length} chips=${(chipsByTab[targetTab.id] || []).length} draftLen=${String(draftByTab[targetTab.id] || "").length}`,
        );
      } catch {}
    }
    // 在异步准备后再次检查，防止对话关闭或被其他发送入口占用。
    if (pendingCommandSendByTabRef.current.has(targetTab.id) || ptyByTabRef.current[targetTab.id] !== pid) return false;
    pendingCommandSendByTabRef.current.add(targetTab.id);
    delete resumeCompletionGuardByTabRef.current[targetTab.id];
    resetCodexErrorScanForTab(targetTab.id, "user-send", { advanceTurn: true, prompt: text, clearFrameState: true });
    if (shouldEnableAgentTimerForProvider(targetTab.providerId)) startAgentTurnTimer(targetTab.id);
    else cancelAgentTurnTimer(targetTab.id, "provider-not-supported");
    try {
      const sendOptions = {
        providerId: targetTab.providerId,
        terminalMode: activeEnv.terminal as any,
        projectWinRoot: targetProject?.winPath,
        projectWslRoot: targetProject?.wslPath,
        projectName: targetProject?.name,
        distro: activeEnv.terminal === "wsl" ? activeEnv.distro : undefined,
        geminiWindowsEditorReady: !!geminiWindowsEditorReadyByTabRef.current[targetTab.id],
        geminiWslEditorReady: !!geminiWslEditorReadyByTabRef.current[targetTab.id],
        geminiExternalEditorShortcut: geminiExternalEditorShortcutByTabRef.current[targetTab.id] || "auto",
        attachmentPaths,
      };
      if (effectiveSendMode === "write_and_enter") {
        const sent = await tm.sendTextAndEnter(targetTab.id, text, sendOptions);
        if (!sent) throw new TerminalPasteError("terminal-unavailable");
      } else await tm.sendText(targetTab.id, text, sendOptions);
    } catch (error) {
      // 定时发送不执行未知失败后的兜底，避免部分粘贴完成后再次写入。
      if (scheduled || error instanceof TerminalPasteError) {
        cancelAgentTurnTimer(targetTab.id, "paste-failed");
        if (!scheduled) setNoticeDialog({ open: true, title: t("terminal:sendFailedTitle") as string, message: t("terminal:sendFailedMessage") as string });
        return false;
      }
      try {
        if (targetTab.providerId === "grok") {
          const write = (data: string) => { try { window.host.pty.write(pid, data); } catch {} };
          for (const attachmentPath of attachmentPaths) writeBracketedPaste(write, attachmentPath);
          if (text) writeBracketedPaste(write, text);
          if (effectiveSendMode === "write_and_enter") write("\r");
        } else if (isGeminiLikeProvider(targetTab.providerId)
          || (targetTab.providerId === "codex" && isWindowsLike(activeEnv.terminal))) {
          const write = (data: string) => { try { window.host.pty.write(pid, data); } catch {} };
          const pasteOptions = { providerId: targetTab.providerId, terminalMode: activeEnv.terminal };
          if (effectiveSendMode === "write_and_enter") writeBracketedPasteAndEnter(write, text, pasteOptions);
          else writeBracketedPaste(write, text, pasteOptions);
        } else {
          try { window.host.pty.write(pid, text); } catch {}
          if (effectiveSendMode === "write_and_enter") { try { window.host.pty.write(pid, "\r"); } catch {} }
        }
      } catch {}
    } finally {
      pendingCommandSendByTabRef.current.delete(targetTab.id);
    }
    if (!scheduled) {
      setChipsByTab((m) => m[targetTab.id] === chipsByTab[targetTab.id] ? ({ ...m, [targetTab.id]: [] }) : m);
      setDraftByTab((m) => m[targetTab.id] === draftByTab[targetTab.id] ? ({ ...m, [targetTab.id]: "" }) : m);
      setInputFullscreenState(targetTab.id, false);
      if (isTerminalFrontendDebugEnabled()) {
        try {
          await (window as any).host?.utils?.perfLogCritical?.(
            `[terminal.scroll-debug app] send.cleared tab=${targetTab.id} provider=${targetTab.providerId} mode=${effectiveSendMode}`,
          );
        } catch {}
      }
    }
    try {
      const projectId = targetProject?.id;
      if (projectId) {
        const nextCount = (userInputCountByTabIdRef.current[targetTab.id] || 0) + 1;
        userInputCountByTabIdRef.current[targetTab.id] = nextCount;
        if (nextCount >= 2) enqueueAutoCommit(projectId, "user", text);
      }
    } catch {}
    return true;
  }

  /** 保存当前内容快照，或打开已有预约的时间编辑。 */
  function openScheduleDialog(tabId: string, task?: ScheduledMessage): void {
    const { draftByTab, chipsByTab } = inputValuesByTabRef.current;
    if (task) { setScheduleDialog({ input: task, id: task.id }); return; }
    const tab = tabs.find((item) => item.id === tabId);
    const ptyId = ptyByTabRef.current[tabId];
    if (!tab || !selectedProject || !ptyId || pendingCommandSendByTabRef.current.has(tabId)) return;
    const text = compileTextFromChipsAndDraft(tabId);
    const attachmentPaths = collectGrokAttachmentPaths(tabId);
    if (!text.trim() && !attachmentPaths.length) return;
    const chips = chipsByTab[tabId] || [];
    setScheduleDialog({
      input: { tabId, tabName: tab.name, providerId: tab.providerId, projectId: selectedProject.id, projectName: selectedProject.name, projectWinRoot: selectedProject.winPath || "", projectWslRoot: selectedProject.wslPath || "", ptyId, text, attachmentPaths, imagePaths: chips.filter(isGeminiImageChip).map((chip) => chip.winPath || "").filter(Boolean), scheduledAt: Date.now() + 10 * 60_000 },
      draft: draftByTab[tabId], chips: chipsByTab[tabId],
    });
  }

  /** 按标签隔离输入历史，在普通输入和全屏输入之间保留撤销顺序。 */
  function getInputHistory(tabId: string): PathChipsHistory {
    let history = inputHistoryByTabRef.current.get(tabId);
    if (!history) { history = createPathChipsHistory(); inputHistoryByTabRef.current.set(tabId, history); }
    return history;
  }

  /** 将预约操作与草稿变化一起写入输入框历史，恢复失败时不移动历史位置。 */
  function recordScheduledMessageChange(tabId: string, token: string | undefined, change?: (current: PathChipsValueState) => PathChipsValueState): void {
    const values = inputValuesByTabRef.current;
    const before = { draft: values.draftByTab[tabId] || "", chips: values.chipsByTab[tabId] || [] };
    const after = change ? change(before) : before;
    if (token) recordPathChipsHistoryChange(getInputHistory(tabId), before, after, {
      /** 由主进程校验任务状态，避免恢复已经开始发送的消息。 */
      async restore(direction) {
        try {
          const result = await window.host.scheduledMessages.restoreHistory(token, direction);
          if (result.ok) return true;
        } catch {}
        setNoticeDialog({ open: true, title: t("terminal:schedule.historyTitle"), message: t("terminal:schedule.historyUnavailable") });
        return false;
      },
    });
    setDraftByTab((current) => ({ ...current, [tabId]: after.draft }));
    setChipsByTab((current) => ({ ...current, [tabId]: after.chips }));
  }

  /** 主进程确认后记录预约与草稿清空，保留保存期间输入的新内容。 */
  async function saveScheduledMessage(input: ScheduledMessageInput) {
    if (!scheduleDialog || !window.host.scheduledMessages) return { ok: false, error: "unavailable" };
    const history = getInputHistory(input.tabId);
    if (history.busy) return { ok: false, error: "unavailable" };
    history.busy = true;
    try {
      const result = await window.host.scheduledMessages.save(input, scheduleDialog.id);
      if (result.ok) {
        recordScheduledMessageChange(input.tabId, result.historyToken, scheduleDialog.id ? undefined : (current) => ({
          draft: current.draft === (scheduleDialog.draft || "") ? "" : current.draft,
          chips: JSON.stringify(current.chips) === JSON.stringify(scheduleDialog.chips || []) ? [] : current.chips,
        }));
        if (!scheduleDialog.id) setInputFullscreenState(input.tabId, false);
      }
      return result;
    } finally { history.busy = false; }
  }

  /** 追加独立预约，并把这一新增操作记录在所属输入框的历史中。 */
  async function appendScheduledMessage(id: string, delayMs: number, baseScheduledAt: number) {
    const task = scheduledMessageTasks.find((item) => item.id === id);
    if (!task) return { ok: false, error: "unavailable" };
    const history = getInputHistory(task.tabId);
    if (history.busy) return { ok: false, error: "unavailable" };
    history.busy = true;
    try {
      const result = await window.host.scheduledMessages.extend(id, delayMs, baseScheduledAt);
      if (result.ok) recordScheduledMessageChange(task.tabId, result.historyToken);
      return result;
    } finally { history.busy = false; }
  }

  /** 取消预约后把正文放回输入框，并追加到已有草稿，避免丢失任何输入。 */
  async function cancelScheduledMessage(id: string) {
    const task = scheduledMessageTasks.find((item) => item.id === id);
    if (!task) return { ok: false };
    const history = getInputHistory(task.tabId);
    if (history.busy) return { ok: false };
    history.busy = true;
    try {
      const result = await window.host.scheduledMessages.cancel(id);
      if (result.ok) {
        const env = tabExecEnvByTabRef.current[task.tabId] || getProviderEnv(task.providerId);
        const attachments = task.attachmentPaths.map((rawPath) => buildPathChipFromPath({ rawPath, runEnv: env.terminal as any, winRoot: task.projectWinRoot, projectPathStyle: "absolute" })).filter((chip): chip is PathChip => !!chip);
        recordScheduledMessageChange(task.tabId, result.historyToken, (current) => ({ draft: [current.draft, task.text].filter(Boolean).join("\n\n"), chips: mergePathChips(current.chips, attachments) }));
      }
      return result;
    } finally { history.busy = false; }
  }

  /**
   * 关闭“进行中标签页关闭确认”弹窗并清空上下文。
   */
  function dismissCloseWorkingTabConfirm() {
    setCloseWorkingTabConfirm({ open: false, tabId: null, projectId: null, tabName: "", isWorking: false, hasPromptInput: false });
  }

  /**
   * 判断标签页输入框是否仍有未发送文本或任意 Chip。
   */
  function hasPendingPromptInputForTab(tabId: string): boolean {
    const { draftByTab, chipsByTab } = inputValuesByTabRef.current;
    const draft = String(draftByTab[tabId] || "").trim();
    const chips = chipsByTab[tabId] || [];
    return draft.length > 0 || chips.length > 0 || scheduledMessageTasks.some((task) => task.tabId === tabId);
  }

  /**
   * 关闭指定标签页，并清理与该标签页关联的 PTY、通知和计时状态。
   */
  function closeTab(id: string, projectIdOverride?: string) {
    const tabId = String(id || "").trim();
    if (!tabId) return;
    const projectId = String(projectIdOverride || selectedProject?.id || "").trim();
    if (!projectId) return;
    const closingTab = (tabsByProjectRef.current[projectId] || []).find((tab) => tab.id === tabId) || null;
    inputHistoryByTabRef.current.delete(tabId);
    if (closingTab?.kind === "git") {
      const projectRoot = String(projectsRef.current.find((project) => project.id === projectId)?.winPath || selectedProject?.winPath || "").trim();
      if (projectRoot) {
        void window.host.gitWorkbench?.snapshot?.delete?.({
          tabId,
          repoRoot: projectRoot,
        });
      }
    }
    const pid = ptyByTabRef.current[tabId];
    if (pid) {
      try { window.host.pty.close(pid); } catch {}
      delete ptyByTabRef.current[tabId];
      unregisterPtyListener(pid, { forgetCodexErrorHistory: true });
    }
    delete tabExecEnvByTabRef.current[tabId];
    delete geminiWindowsEditorReadyByTabRef.current[tabId];
    delete geminiWslEditorReadyByTabRef.current[tabId];
    delete geminiExternalEditorShortcutByTabRef.current[tabId];
    try { delete ptyAliveRef.current[tabId]; setPtyAlive((m) => { const n = { ...m }; delete n[tabId]; return n; }); } catch {}
    // let manager dispose the tab (adapter/container and optionally close PTY)
    try { tm.disposeTab(tabId, true); } catch (err) { console.warn('tm.disposeTab failed', err); }
    const nextTabsByProject = {
      ...tabsByProjectRef.current,
      [projectId]: (tabsByProjectRef.current[projectId] || []).filter((tab) => tab.id !== tabId),
    };
    tabsByProjectRef.current = nextTabsByProject;
    setTabsByProject(nextTabsByProject);
    setPtyByTab((m) => {
      if (!(tabId in m)) return m;
      const next = { ...m };
      delete next[tabId];
      return next;
    });
    setChipsByTab((m) => {
      if (!(tabId in m)) return m;
      const next = { ...m };
      delete next[tabId];
      return next;
    });
    setDraftByTab((m) => {
      if (!(tabId in m)) return m;
      const next = { ...m };
      delete next[tabId];
      return next;
    });
    setTabHistoryViewStateByKey((current) => {
      const key = resolveTabHistoryViewStateKey(tabId, projectId);
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    clearHistoryBindingRetry(tabId);
    historyFollowTabIdsRef.current.delete(tabId);
    delete agentSessionIdByTabRef.current[tabId];
    delete historyActiveTurnStartedAtByTabRef.current[tabId];
    delete historyMatchByTabRef.current[tabId];
    clearPendingForTab(tabId);
    cancelAgentTurnTimer(tabId, "close-tab");
    unregisterTabProject(tabId);
    try { delete userInputCountByTabIdRef.current[tabId]; } catch {}
    setInputFullscreenByTab((m) => {
      if (!m[tabId]) return m;
      const next = { ...m } as Record<string, boolean>;
      delete next[tabId];
      return next;
    });
    const isClosingActiveTab = activeTabIdRef.current === tabId;
    const nextActiveTabByProject = isClosingActiveTab
      ? { ...activeTabByProject, [projectId]: null }
      : activeTabByProject;
    if (isClosingActiveTab) setActiveTab(null, { projectId, focusMode: "immediate", allowDuringRename: true });
    const latestSnapshot = loadConsoleSession({ currentBootId: appBootId });
    const currentProjectName = projectsRef.current.find((project) => project.id === selectedProjectId)?.name || "";
    persistConsoleSessionSnapshot(nextTabsByProject, {
      windowUiStateById: {
        ...(latestSnapshot?.windowUiStateById || {}),
        [currentWindowId]: buildWindowUiStateSnapshot(selectedProjectId, nextActiveTabByProject, showHistoryPanel, currentProjectName),
      },
    });
  }

  /**
   * 请求关闭标签页；若为手动关闭且标签处于 working 状态或输入框有未发送内容，则先弹出确认框。
   */
  function requestCloseTab(id: string, source: "manual" | "auto" = "manual") {
    const tabId = String(id || "").trim();
    if (!tabId) return;
    const projectId = String(tabProjectRef.current[tabId] || selectedProjectId || "").trim();
    if (!projectId) return;
    if (source !== "manual") {
      closeTab(tabId, projectId);
      return;
    }
    const timerState = agentTurnTimerByTabRef.current[tabId];
    const isWorking = timerState?.status === "working";
    const hasPromptInput = hasPendingPromptInputForTab(tabId);
    if (!isWorking && !hasPromptInput) {
      closeTab(tabId, projectId);
      return;
    }
    const tabName = String((tabsByProject[projectId] || []).find((tab) => tab.id === tabId)?.name || "").trim();
    setCloseWorkingTabConfirm({
      open: true,
      tabId,
      projectId,
      tabName,
      isWorking,
      hasPromptInput,
    });
  }

  /**
   * 确认关闭需要二次确认的标签页。
   */
  function confirmCloseWorkingTab() {
    const tabId = String(closeWorkingTabConfirm.tabId || "").trim();
    const projectId = String(closeWorkingTabConfirm.projectId || "").trim();
    dismissCloseWorkingTabConfirm();
    if (!tabId || !projectId) return;
    closeTab(tabId, projectId);
  }

  /**
   * 开始编辑“目录节点备注名”（仅改 UI 显示名，不改真实文件夹名）。
   * 说明：该能力仅通过左键双击触发，不提供右键菜单入口。
   */
  const openDirLabelDialog = useCallback((project: Project) => {
    const pid = String(project?.id || "").trim();
    if (!pid) return;
    const current = String(dirTreeStore.labelById[pid] || "").trim();
    setDirLabelDialog({ open: true, projectId: pid, draft: current });
  }, [dirTreeStore.labelById]);

  /**
   * 结束编辑“目录节点备注名”（不保存）。
   */
  const closeDirLabelDialog = useCallback(() => {
    setDirLabelDialog({ open: false, projectId: "", draft: "" });
  }, []);

  /**
   * 保存目录节点备注名：为空则清空备注并回退默认显示名。
   */
  const submitDirLabelDialog = useCallback((draftOverride?: string) => {
    const dlg = dirLabelDialog;
    if (!dlg.open) return;
    const pid = String(dlg.projectId || "").trim();
    if (!pid) { closeDirLabelDialog(); return; }
    const nextLabel = String(draftOverride ?? dlg.draft ?? "").trim();
    setDirTreeStore((prev) => {
      const next: DirTreeStore = { ...prev, labelById: { ...(prev.labelById || {}) } };
      if (nextLabel) next.labelById[pid] = nextLabel;
      else delete next.labelById[pid];
      return next;
    });
    closeDirLabelDialog();
  }, [closeDirLabelDialog, dirLabelDialog]);

  /**
   * 获取目录节点的展示名：优先使用备注名（仅 UI），否则回退项目名。
   */
  const getDirNodeLabel = useCallback((p: Project): string => {
    const id = String(p?.id || "").trim();
    if (!id) return String(p?.name || "");
    const label = String(dirTreeStore.labelById[id] || "").trim();
    return label || String(p?.name || "");
  }, [dirTreeStore.labelById]);

  /**
   * 解析“创建 worktree”默认备注基名。
   * 优先级：外部显式值（含空串） > 当前项目备注名 > 项目名。
   */
  const resolveDefaultWorktreeRemarkBaseName = useCallback((project: Project, explicitValue?: string): string => {
    if (typeof explicitValue === "string") return normalizeWorktreeRemarkBaseName(explicitValue);
    const fromLabel = normalizeWorktreeRemarkBaseName(getDirNodeLabel(project));
    if (fromLabel) return fromLabel;
    return normalizeWorktreeRemarkBaseName(project?.name || "");
  }, [getDirNodeLabel]);

  /**
   * 判断目录节点是否为子级（仅 UI 结构，与文件系统无关）。
   */
  const isDirChild = useCallback((projectId: string): boolean => {
    const id = String(projectId || "").trim();
    if (!id) return false;
    return !!dirTreeStore.parentById[id];
  }, [dirTreeStore.parentById]);

  /**
   * 判断目录节点是否存在子级（用于展开/折叠与拖拽约束）。
   */
  const hasDirChildren = useCallback((projectId: string): boolean => {
    const id = String(projectId || "").trim();
    if (!id) return false;
    const list = dirTreeStore.childOrderByParent[id] || [];
    return Array.isArray(list) && list.length > 0;
  }, [dirTreeStore.childOrderByParent]);

  /**
   * 切换父节点展开/折叠状态（仅影响 UI，不改变磁盘结构）。
   */
  const toggleDirExpanded = useCallback((projectId: string) => {
    const id = String(projectId || "").trim();
    if (!id) return;
    setDirTreeStore((prev) => {
      const cur = prev.expandedById[id];
      const nextExpanded = { ...prev.expandedById, [id]: cur === false };
      return { ...prev, expandedById: nextExpanded };
    });
  }, []);

  /**
   * 开始拖拽目录节点（仅在非按钮区域触发）。
   */
  const onDirDragStart = useCallback((e: React.DragEvent, projectId: string) => {
    const id = String(projectId || "").trim();
    if (!id) return;
    if (query.trim()) {
      // 搜索模式下禁用拖拽，避免“树结构与筛选结果”冲突
      e.preventDefault();
      return;
    }
    try {
      e.dataTransfer.setData("text/plain", id);
      e.dataTransfer.effectAllowed = "move";
    } catch {}
    setDirDrag({ draggingId: id });
    setProjectSort("manual");
  }, [query]);

  /**
   * 结束拖拽：清理悬浮/落点状态。
   */
  const onDirDragEnd = useCallback(() => {
    setDirDrag(null);
  }, []);

  /**
   * 将一次 drop 应用到目录树：
   * - 根级排序：before/after/root-end（空白区域视为 root-end）
   * - 设为子级：asChild（仅允许拖拽“无子级节点”成为子级）
   */
  const applyDirDrop = useCallback((dragId: string, targetId: string | null, position: "before" | "after" | "asChild" | "root-end") => {
    const src = String(dragId || "").trim();
    const dst = String(targetId || "").trim();
    if (!src) return;
    if (src === dst) return;

    // 以当前“可见根节点顺序”作为基准，保证在 recent/name 排序视图下拖拽也稳定落地为 manual
    const currentRoots = dirTreeRows.filter((row) => row.depth === 0).map((row) => row.project.id);

    setDirTreeStore((prev) => {
      const next: DirTreeStore = {
        ...prev,
        rootOrder: mergeDirTreeRootOrder(prev.rootOrder, currentRoots),
        parentById: { ...prev.parentById },
        childOrderByParent: { ...prev.childOrderByParent },
        expandedById: { ...prev.expandedById },
        labelById: { ...prev.labelById },
      };

      const removeFromArray = (arr: string[], id: string): string[] => arr.filter((x) => x !== id);

      // 先从原父节点移除
      const prevParent = next.parentById[src];
      if (prevParent) {
        const prevList = next.childOrderByParent[prevParent] || [];
        next.childOrderByParent[prevParent] = removeFromArray(prevList, src);
        delete next.parentById[src];
      }
      // 从根级移除（若本来就是根）
      next.rootOrder = removeFromArray(next.rootOrder || [], src);

      if (position === "asChild") {
        // 约束：已拥有子级的节点不能成为别人的子级（避免潜在二级层级）
        const srcHasChildren = (next.childOrderByParent[src] || []).length > 0;
        if (srcHasChildren) {
          // 回退：作为根级追加到末尾
          next.rootOrder = [...next.rootOrder, src];
          return next;
        }
        if (!dst) {
          next.rootOrder = [...next.rootOrder, src];
          return next;
        }
        // 目标必须是根节点；子节点不作为 drop target
        if (next.parentById[dst]) {
          next.rootOrder = [...next.rootOrder, src];
          return next;
        }
        next.parentById[src] = dst;
        const list = next.childOrderByParent[dst] || [];
        next.childOrderByParent[dst] = list.includes(src) ? list : [...list, src];
        next.expandedById[dst] = true;
        return next;
      }

      // 其它：根级放置（before/after/root-end）
      if (!dst || position === "root-end") {
        next.rootOrder = [...next.rootOrder, src];
        return next;
      }
      const idx = next.rootOrder.indexOf(dst);
      if (idx < 0) {
        next.rootOrder = [...next.rootOrder, src];
        return next;
      }
      const insertAt = position === "before" ? idx : idx + 1;
      next.rootOrder = [...next.rootOrder.slice(0, insertAt), src, ...next.rootOrder.slice(insertAt)];
      return next;
    });
  }, [dirTreeRows]);

  /**
   * 读取并缓存某个目录的 Build/Run 配置（Key=目录绝对路径）。
   */
  const ensureBuildRunConfigLoaded = useCallback(async (winPath: string): Promise<DirBuildRunConfig | null> => {
    const dir = String(winPath || "").trim();
    if (!dir) return null;
    const key = toDirKeyForCache(dir);
    if (!key) return null;
    const cached = buildRunCfgByDirKeyRef.current[key];
    if (cached !== undefined) return cached;
    try {
      const res: any = await (window as any).host?.buildRun?.get?.(dir);
      const cfg = res && res.ok ? ((res.cfg as DirBuildRunConfig) || null) : null;
      setBuildRunCfgByDirKey((prev) => ({ ...prev, [key]: cfg }));
      return cfg;
    } catch {
      setBuildRunCfgByDirKey((prev) => ({ ...prev, [key]: null }));
      return null;
    }
  }, []);

  /**
   * 保存某个目录的 Build/Run 配置，并同步更新本地缓存。
   */
  const persistBuildRunConfig = useCallback(async (winPath: string, cfg: DirBuildRunConfig): Promise<boolean> => {
    const dir = String(winPath || "").trim();
    if (!dir) return false;
    const key = toDirKeyForCache(dir);
    if (!key) return false;
    try {
      const res: any = await (window as any).host?.buildRun?.set?.(dir, cfg);
      if (!(res && res.ok)) return false;
      setBuildRunCfgByDirKey((prev) => ({ ...prev, [key]: cfg }));
      return true;
    } catch {
      return false;
    }
  }, []);

  /**
   * 解析某节点在当前动作（Build/Run）下的“生效配置”：
   * - 先读自身配置
   * - 若自身无配置且为子节点，则继承父节点配置
   */
  const resolveEffectiveBuildRunCommand = useCallback(async (project: Project, action: BuildRunAction): Promise<{
    effective: BuildRunCommandConfig | null;
    inherited: boolean;
    parentProjectId?: string;
    defaultSaveScope: "self" | "parent";
  }> => {
    const selfCfg = await ensureBuildRunConfigLoaded(project.winPath);
    const selfCmd = (selfCfg as any)?.[action] as BuildRunCommandConfig | undefined;
    if (hasBuildRunCommand(selfCmd)) return { effective: selfCmd, inherited: false, defaultSaveScope: "self" };

    const parentId = String(dirTreeStore.parentById[project.id] || "").trim();
    if (parentId) {
      const parent = projectsRef.current.find((x) => x.id === parentId) || null;
      if (parent) {
        const parentCfg = await ensureBuildRunConfigLoaded(parent.winPath);
        const parentCmd = (parentCfg as any)?.[action] as BuildRunCommandConfig | undefined;
        if (hasBuildRunCommand(parentCmd)) return { effective: parentCmd, inherited: true, parentProjectId: parentId, defaultSaveScope: "parent" };
        return { effective: null, inherited: false, parentProjectId: parentId, defaultSaveScope: "parent" };
      }
    }
    return { effective: null, inherited: false, defaultSaveScope: "self" };
  }, [dirTreeStore.parentById, ensureBuildRunConfigLoaded]);

  /**
   * 统一使用应用内提示弹窗展示 Build/Run 相关错误，避免原生 alert 破坏弹窗交互与焦点状态。
   */
  const showBuildRunNotice = useCallback((action: BuildRunAction, message: string) => {
    const text = String(message || "").trim();
    if (!text) return;
    setNoticeDialog({
      open: true,
      title: action === "build"
        ? (t("projects:buildCommandTitle", "配置 Build 命令") as string)
        : (t("projects:runCommandTitle", "配置 Run 命令") as string),
      message: text,
    });
  }, [t]);

  /**
   * 解析 worktree 后置设置的配置所属项目。
   */
  const resolveWorktreePostSetupOwnerProject = useCallback((project: Project | null | undefined): Project | null => {
    const pid = String(project?.id || "").trim();
    if (!pid) return null;
    const parentId = resolveWorktreeManagementParentProjectId(pid);
    if (parentId && parentId !== pid) {
      const parent = projectsRef.current.find((item) => item.id === parentId) || null;
      if (parent) return parent;
    }
    return project || null;
  }, [resolveWorktreeManagementParentProjectId]);

  /**
   * 打开项目级 worktree 后置设置对话框。
   */
  const openWorktreePostSetupDialog = useCallback((project: Project | null | undefined) => {
    const owner = resolveWorktreePostSetupOwnerProject(project);
    if (!owner) return;
    const cfg = normalizeWorktreePostSetupConfig((owner as any).worktreePostSetup);
    setWorktreePostSetupDialog({
      open: true,
      projectId: owner.id,
      itemsDraft: (cfg.items || []).map((item) => item.relativePath).join("\n"),
      commandDraft: cfg.command || "",
      applyAfterReset: cfg.applyAfterReset !== false,
      saving: false,
      error: undefined,
    });
  }, [resolveWorktreePostSetupOwnerProject]);

  /**
   * 关闭项目级 worktree 后置设置对话框。
   */
  const closeWorktreePostSetupDialog = useCallback(() => {
    setWorktreePostSetupDialog((prev) => ({ ...prev, open: false, saving: false, error: undefined }));
  }, []);

  /**
   * 将保留项草稿解析为后置设置项。
   */
  const parseWorktreePostSetupItemsDraft = useCallback((itemsDraft: string): NonNullable<WorktreePostSetupConfig["items"]> => {
    const lines = String(itemsDraft || "").split(/\r?\n/);
    const out: NonNullable<WorktreePostSetupConfig["items"]> = [];
    const seen = new Set<string>();
    for (const line of lines) {
      const relativePath = String(line || "").trim().replace(/\\/g, "/");
      if (!relativePath) continue;
      const key = relativePath.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ relativePath, label: relativePath });
    }
    return out;
  }, []);

  /**
   * 保存项目级 worktree 后置设置。
   */
  const saveWorktreePostSetupDialog = useCallback(async () => {
    const dlg = worktreePostSetupDialog;
    if (!dlg.open || dlg.saving) return;
    const project = projectsRef.current.find((item) => item.id === dlg.projectId) || null;
    if (!project) return;

    const config = normalizeWorktreePostSetupConfig({
      items: parseWorktreePostSetupItemsDraft(dlg.itemsDraft),
      command: dlg.commandDraft,
      applyAfterReset: dlg.applyAfterReset,
    });
    const blocked = (config.items || []).find((item) => isBlockedWorktreePostSetupRelativePath(item.relativePath));
    if (blocked) {
      setWorktreePostSetupDialog((prev) => ({ ...prev, error: t("projects:worktreePostSetupBlockedPath", "该路径不适合复制：{path}", { path: blocked.relativePath }) as string }));
      return;
    }

    setWorktreePostSetupDialog((prev) => ({ ...prev, saving: true, error: undefined }));
    try {
      const res: any = await window.host.projects.updateWorktreePostSetup({ id: project.id, config });
      if (!(res && res.ok)) throw new Error(res?.error || "save failed");
      if (res.project) upsertProjectInList(res.project as Project);
      setWorktreePostSetupDialog((prev) => ({ ...prev, open: false, saving: false, error: undefined }));
    } catch (e: any) {
      setWorktreePostSetupDialog((prev) => ({ ...prev, saving: false, error: String(e?.message || e) }));
    }
  }, [parseWorktreePostSetupItemsDraft, t, upsertProjectInList, worktreePostSetupDialog]);

  /**
   * 选择项目内文件/文件夹并追加到保留项草稿。
   */
  const appendWorktreePostSetupPath = useCallback(async (kind: "file" | "folder") => {
    const dlg = worktreePostSetupDialog;
    if (!dlg.open) return;
    const project = projectsRef.current.find((item) => item.id === dlg.projectId) || null;
    if (!project) return;
    try {
      const picked = kind === "folder"
        ? await window.host.utils.chooseFolder({ title: t("projects:worktreePostSetupPickFolder", "选择要保留的文件夹") as string, defaultPath: project.winPath, multiSelections: true })
        : await window.host.utils.chooseFiles({ title: t("projects:worktreePostSetupPickFile", "选择要保留的文件") as string, defaultPath: project.winPath, multiSelections: true });
      if (!picked || picked.canceled) return;
      const pickedPaths = (Array.isArray((picked as any).paths) ? (picked as any).paths : [(picked as any).path])
        .map((item: any) => String(item || "").trim())
        .filter(Boolean);
      const relativePaths: string[] = [];
      const seen = new Set<string>();
      let outsidePath = "";
      let blockedPath = "";
      for (const rawPath of pickedPaths) {
        const relativePath = toProjectRelativeWorktreePostSetupPath(project.winPath, rawPath);
        if (!relativePath) {
          outsidePath = rawPath;
          break;
        }
        if (isBlockedWorktreePostSetupRelativePath(relativePath)) {
          blockedPath = relativePath;
          break;
        }
        const key = relativePath.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        relativePaths.push(relativePath);
      }
      if (outsidePath) {
        setWorktreePostSetupDialog((prev) => ({ ...prev, error: t("projects:worktreePostSetupOutsideProject", "只能选择当前项目目录内的文件或文件夹。") as string }));
        return;
      }
      if (blockedPath) {
        setWorktreePostSetupDialog((prev) => ({ ...prev, error: t("projects:worktreePostSetupBlockedPath", "该路径不适合复制：{path}", { path: blockedPath }) as string }));
        return;
      }
      if (relativePaths.length <= 0) {
        return;
      }
      setWorktreePostSetupDialog((prev) => {
        const items = parseWorktreePostSetupItemsDraft(prev.itemsDraft);
        const existingKeys = new Set(items.map((item) => item.relativePath.toLowerCase()));
        const appendLines = relativePaths.filter((relativePath) => !existingKeys.has(relativePath.toLowerCase()));
        const nextLines = [...items.map((item) => item.relativePath), ...appendLines];
        return { ...prev, itemsDraft: nextLines.join("\n"), error: undefined };
      });
    } catch (e: any) {
      setWorktreePostSetupDialog((prev) => ({ ...prev, error: String(e?.message || e) }));
    }
  }, [parseWorktreePostSetupItemsDraft, t, worktreePostSetupDialog]);

  /**
   * 切换 Build/Run 配置保存范围，并在切回“继承父项目”时同步对齐草稿内容。
   */
  const switchBuildRunDialogSaveScope = useCallback(async (nextScope: "self" | "parent") => {
    const snapshot = buildRunDialog;
    if (!snapshot.open) return;
    if (snapshot.saveScope === nextScope) return;

    const target = projectsRef.current.find((item) => item.id === snapshot.projectId) || null;
    if (!target) return;

    const parentIdFromTree = String(dirTreeStore.parentById[target.id] || "").trim();
    const parentId = String(snapshot.parentProjectId || parentIdFromTree || "").trim();
    const parent = parentId ? (projectsRef.current.find((item) => item.id === parentId) || null) : null;

    if (nextScope === "parent") {
      if (!parentId || !parent) return;
      const parentCfg = await ensureBuildRunConfigLoaded(parent.winPath);
      const parentCmd = (parentCfg as any)?.[snapshot.action] as BuildRunCommandConfig | undefined;
      const nextDraft = hasBuildRunCommand(parentCmd)
        ? cloneBuildRunCommandConfig(parentCmd)
        : createEmptyBuildRunCommandConfig();
      setBuildRunDialog((prev) => {
        if (!prev.open || prev.projectId !== snapshot.projectId || prev.action !== snapshot.action)
          return prev;
        return {
          ...prev,
          saveScope: "parent",
          parentProjectId: parentId,
          draft: nextDraft,
          advanced: nextDraft.mode === "advanced",
        };
      });
      return;
    }

    const selfCfg = await ensureBuildRunConfigLoaded(target.winPath);
    const selfCmd = (selfCfg as any)?.[snapshot.action] as BuildRunCommandConfig | undefined;
    setBuildRunDialog((prev) => {
      if (!prev.open || prev.projectId !== snapshot.projectId || prev.action !== snapshot.action)
        return prev;
      const nextDraft = hasBuildRunCommand(selfCmd) ? cloneBuildRunCommandConfig(selfCmd) : prev.draft;
      return {
        ...prev,
        saveScope: "self",
        parentProjectId: parentId || prev.parentProjectId,
        draft: nextDraft,
        advanced: hasBuildRunCommand(selfCmd) ? nextDraft.mode === "advanced" : prev.advanced,
      };
    });
  }, [buildRunDialog, dirTreeStore.parentById, ensureBuildRunConfigLoaded]);

  /**
   * 触发 Build/Run：
   * - 若无配置：打开配置对话框
   * - 否则：直接外部终端执行
   * - edit=true：强制进入“编辑命令”
   */
  const triggerBuildRun = useCallback(async (project: Project, action: BuildRunAction, edit = false) => {
    const p = project;
    if (!p?.id || !p?.winPath) return;
    const resolved = await resolveEffectiveBuildRunCommand(p, action);
    const effective = resolved.effective;
    if (edit || !effective) {
      const draft = effective ? cloneBuildRunCommandConfig(effective) : createEmptyBuildRunCommandConfig();
      const advanced = draft.mode === "advanced";
      setBuildRunDialog({
        open: true,
        action,
        projectId: p.id,
        saveScope: resolved.defaultSaveScope,
        parentProjectId: resolved.parentProjectId,
        draft,
        advanced,
      });
      return;
    }

    const cwd = String(effective.cwd || "").trim() || p.winPath;
    const title = `${getDirNodeLabel(p)} ${action === "build" ? "Build" : "Run"}`;
    try {
      const res: any = await (window as any).host?.buildRun?.exec?.({ dir: p.winPath, cwd, title, command: effective });
      if (!(res && res.ok)) throw new Error(res?.error || "failed");
    } catch (e: any) {
      showBuildRunNotice(
        action,
        String((t("projects:buildRunFailed", "执行失败：{{error}}") as any) || "").replace("{{error}}", String(e?.message || e)),
      );
    }
  }, [createEmptyBuildRunCommandConfig, getDirNodeLabel, resolveEffectiveBuildRunCommand, showBuildRunNotice]);

  /**
   * 保存 Build/Run 配置对话框的草稿到本地持久化存储。
   */
  const saveBuildRunDialog = useCallback(async () => {
    const dlg = buildRunDialog;
    if (!dlg.open) return;

    const target = projectsRef.current.find((x) => x.id === dlg.projectId) || null;
    if (!target) return;

    const parentIdFromTree = String(dirTreeStore.parentById[target.id] || "").trim();
    const parentId = String(dlg.parentProjectId || parentIdFromTree || "").trim();

    const saveProject = (() => {
      if (dlg.saveScope !== "parent") return target;
      if (!parentId) return target;
      return projectsRef.current.find((x) => x.id === parentId) || target;
    })();

    const nextCmd = normalizeBuildRunCommandDraft(dlg.draft, dlg.advanced);
    const hasCommand = hasBuildRunCommand(nextCmd);
    const selfExisting = (await ensureBuildRunConfigLoaded(target.winPath)) || {};
    const parentExisting = saveProject.id === target.id
      ? selfExisting
      : ((await ensureBuildRunConfigLoaded(saveProject.winPath)) || {});
    const parentCurrentCmd = (parentExisting as any)?.[dlg.action] as BuildRunCommandConfig | undefined;

    if (dlg.saveScope === "self" && !hasCommand) {
      showBuildRunNotice(dlg.action, t("projects:buildRunMissingCmd", "请输入命令") as string);
      return;
    }

    if (dlg.saveScope === "parent" && saveProject.id !== target.id && !hasCommand && hasBuildRunCommand(parentCurrentCmd)) {
      showBuildRunNotice(dlg.action, t("projects:buildRunMissingCmd", "请输入命令") as string);
      return;
    }

    if (dlg.saveScope === "self") {
      const nextCfg = upsertBuildRunCommandConfig(selfExisting, dlg.action, nextCmd);
      const ok = await persistBuildRunConfig(target.winPath, nextCfg);
      if (!ok) {
        showBuildRunNotice(dlg.action, t("projects:buildRunSaveFailed", "保存失败") as string);
        return;
      }
    } else {
      let parentOk = true;
      let selfOk = true;
      if (saveProject.id !== target.id && hasCommand) {
        const nextParentCfg = upsertBuildRunCommandConfig(parentExisting, dlg.action, nextCmd);
        parentOk = await persistBuildRunConfig(saveProject.winPath, nextParentCfg);
      }
      if (saveProject.id !== target.id && parentOk) {
        const nextSelfCfg = removeBuildRunCommandConfig(selfExisting, dlg.action);
        selfOk = await persistBuildRunConfig(target.winPath, nextSelfCfg);
      }
      if (!(parentOk && selfOk)) {
        showBuildRunNotice(dlg.action, t("projects:buildRunSaveFailed", "保存失败") as string);
        return;
      }
    }

    setBuildRunDialog((prev) => ({ ...prev, open: false }));
  }, [buildRunDialog, dirTreeStore.parentById, ensureBuildRunConfigLoaded, persistBuildRunConfig, showBuildRunNotice, t]);

  /**
   * 关闭 Build/Run 配置对话框（不保存）。
   */
  const closeBuildRunDialog = useCallback(() => {
    setBuildRunDialog((prev) => ({ ...prev, open: false }));
  }, []);

  /**
   * 将 child 节点挂载到 parent 作为“一级子级”，并同步 rootOrder/parentById/childOrderByParent。
   * - 仅用于 UI 结构（不代表文件系统父子）
   * - 若 parent 自身是子级，为避免产生二级层级，本次挂载会被忽略
   */
  const attachDirChildToParent = useCallback((parentId: string, childId: string) => {
    const parent = String(parentId || "").trim();
    const child = String(childId || "").trim();
    if (!parent || !child || parent === child) return;
    setDirTreeStore((prev) => {
      // 约束：父节点必须是根级（否则会产生二级层级）
      if (prev.parentById[parent]) return prev;

      const next: DirTreeStore = {
        ...prev,
        rootOrder: [...(prev.rootOrder || [])],
        parentById: { ...(prev.parentById || {}) },
        childOrderByParent: { ...(prev.childOrderByParent || {}) },
        expandedById: { ...(prev.expandedById || {}) },
        labelById: { ...(prev.labelById || {}) },
      };

      const removeFromArray = (arr: string[] | undefined, id: string): string[] => {
        const list = Array.isArray(arr) ? arr : [];
        return list.filter((x) => x !== id);
      };

      // 先从旧父节点移除
      const prevParent = next.parentById[child];
      if (prevParent) {
        next.childOrderByParent[prevParent] = removeFromArray(next.childOrderByParent[prevParent], child);
        delete next.parentById[child];
      }
      // 同时从根级移除（避免重复节点）
      next.rootOrder = removeFromArray(next.rootOrder, child);

      // 写入新父子关系
      next.parentById[child] = parent;
      const list = next.childOrderByParent[parent] || [];
      next.childOrderByParent[parent] = list.includes(child) ? list : [...list, child];
      next.expandedById[parent] = true;
      return next;
    });
  }, []);

  /**
   * 打开“从分支创建 worktree”面板，并加载 baseBranch 下拉的分支列表。
   */
  const openWorktreeCreateDialog = useCallback(async (repoProject: Project) => {
    const repoId = String(repoProject?.id || "").trim();
    if (!repoId) return;
    const taskScopeId = resolveWorktreeManagementParentProjectId(repoId) || repoId;

    // 若该仓库的 worktree 创建任务仍在进行，则优先打开进度面板
    const runningTaskId = String(worktreeCreateRunningTaskIdByScopeIdRef.current[taskScopeId] || "").trim();
	    if (runningTaskId) {
	      setWorktreeCreateProgress((prev) => {
	        if (prev.taskId === runningTaskId) return { ...prev, open: true, repoProjectId: repoId };
	        return {
	          open: true,
	          repoProjectId: repoId,
	          taskId: runningTaskId,
	          status: "running",
	          log: "",
	          logOffset: 0,
	          totalCount: 0,
	          completedCount: 0,
	          successCount: 0,
	          failedCount: 0,
	          allCompleted: false,
	          worktreeStates: [],
	          postStateByKey: {},
	          updatedAt: 0,
	          error: undefined,
	        };
	      });
	      return;
	    }

    // 为 @ 引用准备文件索引根（避免用户未选中该项目时，@ 搜索仍指向旧项目）
    try { await setActiveFileIndexRoot(repoProject.winPath); } catch {}

	    const defaultProvider = normalizeWorktreeProviderId(activeProviderId);

	    // 读取“按项目隔离”的上次设置：优先内存缓存（保留 fromPaste 图片），其次 localStorage（过滤 fromPaste）
	    const cached = worktreeCreateDraftByRepoIdRef.current[repoId] || null;
	    const persisted = loadWorktreeCreatePrefs(repoId);
	    const restored = cached
	      ? ({
	          baseBranch: cached.baseBranch,
	          remarkBaseName: cached.remarkBaseName,
	          selectedChildWorktreeIds: cached.selectedChildWorktreeIds,
	          promptChips: cached.promptChips,
	          promptDraft: cached.promptDraft,
	          useYolo: cached.useYolo,
	          useMultipleModels: cached.useMultipleModels,
	          singleProviderId: cached.singleProviderId,
	          multiCounts: cached.multiCounts,
	        } as const)
	      : (persisted
	          ? ({
	              baseBranch: persisted.baseBranch,
	              remarkBaseName: persisted.remarkBaseName,
	              selectedChildWorktreeIds: persisted.selectedChildWorktreeIds,
	              promptChips: restoreWorktreePromptChips(persisted.promptChips),
	              promptDraft: persisted.promptDraft,
	              useYolo: persisted.useYolo,
	              useMultipleModels: persisted.useMultipleModels,
	              singleProviderId: persisted.singleProviderId as any,
	              multiCounts: (persisted.multiCounts as any) as WorktreeProviderCounts,
	            } as const)
	          : null);

	    const singleProviderId: GitWorktreeProviderId = restored?.singleProviderId || defaultProvider;
	    const multiCountsDefault = createWorktreeProviderCounts(defaultProvider, 1);
	    const multiCountsSource = restored?.multiCounts || multiCountsDefault;
	    const multiCounts = normalizeWorktreeProviderCounts(multiCountsSource);
	    // 兜底：多模型模式若合计为 0，则默认给 singleProviderId 置 1，避免面板打开即不可用
	    if (restored?.useMultipleModels && sumWorktreeProviderCounts(multiCounts) === 0) {
	      multiCounts[singleProviderId] = 1;
	    }
      const remarkBaseName = resolveDefaultWorktreeRemarkBaseName(repoProject, restored?.remarkBaseName);

	    setWorktreeCreateDialog({
	      open: true,
	      repoProjectId: repoId,
	      branches: [],
	      baseBranch: restored?.baseBranch || "",
	      loadingBranches: true,
	      requiresInitialCommit: false,
	      remarkBaseName,
	      selectedChildWorktreeIds: restored?.selectedChildWorktreeIds || [],
	      promptChips: restored?.promptChips || [],
	      promptDraft: restored?.promptDraft || "",
	      useYolo: typeof restored?.useYolo === "boolean" ? restored.useYolo : true,
	      useMultipleModels: typeof restored?.useMultipleModels === "boolean" ? restored.useMultipleModels : false,
	      singleProviderId,
	      multiCounts,
	      creating: false,
	      error: undefined,
	    });

    try {
	      const res: any = await (window as any).host?.gitWorktree?.listBranches?.(repoProject.winPath);
	      if (!(res && res.ok)) throw new Error(res?.error || "failed");
	      const branches = Array.isArray(res.branches) ? res.branches.map((x: any) => String(x || "").trim()).filter(Boolean) : [];
	      const current = String(res.current || "").trim();
	      const unborn = res.unborn === true;
	      setWorktreeCreateDialog((prev) => {
	        if (!prev.open || prev.repoProjectId !== repoId) return prev;
	        const preferred = String(prev.baseBranch || "").trim();
	        const baseBranch = (preferred && branches.includes(preferred)) ? preferred : (current || branches[0] || "");
	        return {
	          ...prev,
	          branches,
	          baseBranch,
          loadingBranches: false,
          requiresInitialCommit: unborn,
          error: unborn
            ? (t("projects:worktreeInitialCommitRequired", "当前仓库尚无首次提交。请先在主工作区完成首次提交，再创建工作树。") as string)
            : (baseBranch ? undefined : (t("projects:worktreeMissingBaseBranch", "未能读取到基分支") as string)),
        };
      });
    } catch (e: any) {
      setWorktreeCreateDialog((prev) => {
        if (!prev.open || prev.repoProjectId !== repoId) return prev;
        return { ...prev, branches: [], baseBranch: "", loadingBranches: false, requiresInitialCommit: false, error: String(e?.message || e) };
      });
    }
	  }, [activeProviderId, resolveDefaultWorktreeRemarkBaseName, resolveWorktreeManagementParentProjectId, restoreWorktreePromptChips, t]);

  /**
   * 关闭 worktree 创建面板（不执行创建）。
   */
  const closeWorktreeCreateDialog = useCallback(() => {
    setWorktreeCreatePromptFullscreenOpen(false);
    setWorktreeCreateDialog((prev) => ({ ...prev, open: false, creating: false, error: undefined }));
  }, []);

  /**
   * 在指定目录中启动 Provider CLI（用于 worktree 创建后的“自动启动引擎实例”）。
   */
  const openProviderConsoleInProject = useCallback(async (args: {
    project: Project;
    providerId: GitWorktreeProviderId;
    startupCmd: string;
    envOverride?: Required<ProviderEnv>;
  }): Promise<{ ok: boolean; tabId?: string; error?: string }> => {
    const project = args.project;
    const providerId = args.providerId;
    if (!project?.id) return { ok: false, error: "missing project" };
    const env = args.envOverride || await resolveVisibleProviderEnv(providerId, getProviderEnv(providerId), { persist: true });

    const tabName = buildConsoleTabNameForEnv(env, project.id);

    const tab: ConsoleTab = {
      id: uid(),
      name: String(tabName),
      nameSource: "default",
      providerId,
      windowId: currentWindowId,
      logs: [],
      createdAt: Date.now(),
    };

    let ptyId: string | undefined;
    try {
      const launchEnv = await buildProviderLaunchEnv(tab.id, tab.providerId, tab.name, env, args.startupCmd);
      const openRes = await window.host.pty.openWSLConsole({
        terminal: env.terminal,
        distro: env.distro,
        wslPath: project.wslPath,
        winPath: project.winPath,
        cols: 80,
        rows: 24,
        startupCmd: args.startupCmd,
        env: launchEnv.env,
      });
      const actualEnv: Required<ProviderEnv> = {
        terminal: normalizeTerminalMode(openRes.terminal || env.terminal),
        distro: String(openRes.distro || env.distro || ""),
      };
      if (actualEnv.terminal !== env.terminal || String(actualEnv.distro || "").toLowerCase() !== String(env.distro || "").toLowerCase())
        tab.name = buildConsoleTabNameForEnv(actualEnv, project.id);
      await notifyPtyFallbackIfNeeded({ providerId, requestedEnv: env, actualEnv, fallbackReason: openRes.fallbackReason });
      tabExecEnvByTabRef.current[tab.id] = actualEnv;
      geminiWindowsEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWindowsEditorReady;
      geminiWslEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWslEditorReady;
      geminiExternalEditorShortcutByTabRef.current[tab.id] = launchEnv.geminiExternalEditorShortcut;
      ptyId = openRes.id;
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }

    // 内置代理引擎：即便会话记录落盘存在延迟，也先在 UI 侧标记，避免“自定义目录记录可移除”误判。
    if (isBuiltInSessionProviderId(providerId)) {
      markProjectHasBuiltInSessions(project.id);
    } else {
      void recordCustomProviderDirIfNeeded(project, providerId);
    }

    registerTabProject(tab.id, project.id);
    setTabsByProject((m) => ({ ...m, [project.id]: [...(m[project.id] || []), tab] }));

    if (ptyId) {
      ptyByTabRef.current[tab.id] = ptyId;
      setPtyByTab((m) => ({ ...m, [tab.id]: ptyId }));
      ptyAliveRef.current[tab.id] = true;
      setPtyAlive((m) => ({ ...m, [tab.id]: true }));
      registerPtyForTab(tab.id, ptyId);
      try { tm.setPty(tab.id, ptyId); } catch {}
    }

    try { window.host.projects.touch(project.id); } catch {}
    markProjectUsed(project.id);
    return { ok: true, tabId: tab.id };
  }, [buildConsoleTabNameForEnv, buildProviderLaunchEnv, currentWindowId, getProviderEnv, markProjectHasBuiltInSessions, notifyPtyFallbackIfNeeded, recordCustomProviderDirIfNeeded, resolveVisibleProviderEnv, tm, markProjectUsed]);

  /**
   * 在指定项目中启动某个引擎实例，并注入初始提示词（worktree 新建/复用共用）。
   * - 支持通过 useYolo 临时覆盖 YOLO 预设（仅本次生效，不写入设置）。
   */
  const startProviderInstanceInProject = useCallback(async (args: {
    project: Project;
    providerId: GitWorktreeProviderId;
    prompt?: string;
    promptSource?: WorktreePromptSource;
    useYolo?: boolean;
  }): Promise<{ ok: boolean; tabId?: string; error?: string }> => {
    try {
      const project = args.project;
      const providerId = args.providerId;
      if (!project?.id) return { ok: false, error: "missing project" };
      const requestedEnv = getProviderEnv(providerId);
      const env = await resolveVisibleProviderEnv(providerId, requestedEnv, { persist: true });
      const baseCmd = buildProviderStartupCmdForWorktreeCreate({ providerId, env, useYolo: args.useYolo });
      const prepared = await prepareProviderLaunch({
        providerId,
        requestedEnv,
        startupCmd: baseCmd,
        cliCheckCmd: baseCmd,
        persist: true,
        notifyEnvFallback: true,
        source: "worktree",
      });
      if (!prepared.ok) return prepared;
      const attachmentPaths = providerId === "grok" && args.promptSource
        ? resolveGrokAttachmentPaths({
            chips: args.promptSource.chips,
            terminalMode: prepared.env.terminal as any,
            projectWinRoot: args.promptSource.projectWinRoot,
            projectWslRoot: args.promptSource.projectWslRoot,
          })
        : [];
      const prompt = buildWorktreePromptForProvider({
        providerId,
        prompt: args.prompt,
        promptSource: args.promptSource,
        envOverride: prepared.env,
      });
      const sendGrokPromptAfterStartup = providerId === "grok" && attachmentPaths.length > 0;
      const startupCmd = sendGrokPromptAfterStartup
        ? prepared.startupCmd
        : buildProviderStartupCmdWithInitialPrompt({ providerId, terminalMode: prepared.env.terminal as any, baseCmd: prepared.startupCmd, prompt });
      const started = await openProviderConsoleInProject({ project, providerId, startupCmd, envOverride: prepared.env });
      const tabId = String(started.tabId || "").trim();
      if (started.ok && tabId && sendGrokPromptAfterStartup) {
        const ready = await tm.waitForOutputText(tabId, ["New worktree", "Build anything", "minimal · /help"], { timeoutMs: 30_000 });
        if (!ready) {
          return {
            ok: false,
            tabId,
            error: t("projects:grokInitialPromptNotReady", "Grok input was not ready; initial attachments were not sent") as string,
          };
        }
        await tm.sendTextAndEnter(tabId, prompt, {
          providerId,
          terminalMode: prepared.env.terminal as any,
          projectWinRoot: project.winPath,
          projectWslRoot: project.wslPath,
          projectName: project.name,
          distro: prepared.env.terminal === "wsl" ? prepared.env.distro : undefined,
          attachmentPaths,
        });
      }
      const hasInitialPrompt = String(prompt || "").trim().length > 0 || attachmentPaths.length > 0;
      if (started.ok && tabId && hasInitialPrompt && shouldEnableAgentTimerForProvider(providerId))
        startAgentTurnTimer(tabId);
      return started;
    } catch (e: any) {
      return { ok: false, error: String(e?.message || e) };
    }
  }, [buildProviderStartupCmdForWorktreeCreate, buildWorktreePromptForProvider, getProviderEnv, openProviderConsoleInProject, prepareProviderLaunch, resolveVisibleProviderEnv, shouldEnableAgentTimerForProvider, startAgentTurnTimer, t, tm]);

  /**
   * 执行创建 worktree，并在每个 worktree 内启动对应引擎 CLI。
   * - 目录结构/复用规则由主进程完成；渲染层负责：避免重复节点、挂载到树、启动引擎
   */
  const createWorktreesAndStartAgents = useCallback(async (args: {
    repoProject: Project;
    baseBranch: string;
    instances: Array<{ providerId: GitWorktreeProviderId; count: number }>;
    prompt?: string;
    promptSource?: WorktreePromptSource;
    /** 新建子 worktree 的备注基名；为空则不自动写入备注。 */
    remarkBaseName?: string;
    /** 是否在本次创建/启动中临时启用 YOLO（不影响全局设置）。 */
    useYolo?: boolean;
    /** 是否在首次成功启动实例后，重置除模型实例设置外的面板记忆。 */
    resetTransientPrefsOnSuccess?: boolean;
    /** 额外警告（用于把“复用已有 worktree 的启动失败”合并到同一份提示里）。 */
    extraWarnings?: string[];
  }) => {
    const repoProject = args.repoProject;
    const repoId = String(repoProject?.id || "").trim();
    if (!repoId) return;
    const managementParentProjectId = resolveWorktreeManagementParentProjectId(repoId) || repoId;
    const taskScopeId = managementParentProjectId || repoId;

    const baseBranch = String(args.baseBranch || "").trim();
    if (!baseBranch) {
      setNoticeDialog({ open: true, title: t("projects:worktreeCreateTitle", "从分支创建 worktree") as string, message: t("projects:worktreeMissingBaseBranch", "未能读取到基分支") as string });
      return;
    }

    const instances = Array.isArray(args.instances)
      ? args.instances.map((item) => ({ providerId: item.providerId, count: Math.max(0, Math.floor(Number(item.count) || 0)) })).filter((item) => item.count > 0)
      : [];
    if (instances.length === 0) return;

    /**
     * 以统一结构重置“创建进度”面板状态，避免字段遗漏导致 UI 状态不一致。
     */
    const createWorktreeProgressInitialState = (nextTaskId: string): WorktreeCreateProgressState => ({
      open: true,
      repoProjectId: repoId,
      taskId: nextTaskId,
      status: "running",
      log: "",
      logOffset: 0,
      totalCount: 0,
      completedCount: 0,
      successCount: 0,
      failedCount: 0,
      allCompleted: false,
      worktreeStates: [],
      estimatedTaskTimeoutMs: undefined,
      postStateByKey: {},
      updatedAt: Date.now(),
      error: undefined,
    });

    // 若该仓库已有创建任务在跑，则直接打开“创建中”面板查看进度，避免重复创建
    const runningTaskId = String(worktreeCreateRunningTaskIdByScopeIdRef.current[taskScopeId] || "").trim();
    if (runningTaskId) {
      setWorktreeCreateProgress((prev) => (prev.taskId === runningTaskId ? { ...prev, open: true, repoProjectId: repoId } : createWorktreeProgressInitialState(runningTaskId)));
      setWorktreeCreateDialog((prev) => (prev.open && prev.repoProjectId === repoId ? { ...prev, open: false, creating: false, error: undefined } : prev));
      return;
    }

    // 启动后台任务（主进程执行 git worktree add，并持续产生日志）
    let taskId = "";
    try {
      const postSetupOwner = resolveWorktreePostSetupOwnerProject(repoProject);
      const postSetup = normalizeWorktreePostSetupConfig((postSetupOwner as any)?.worktreePostSetup);
      const res: any = await (window as any).host?.gitWorktree?.createTaskStart?.({
        repoDir: repoProject.winPath,
        baseBranch,
        instances,
        copyRules: gitWorktreeCopyRulesOnCreate,
        postSetup,
      });
      if (!(res && res.ok && res.taskId)) throw new Error(res?.error || "create task start failed");
      taskId = String(res.taskId || "").trim();
    } catch (e: any) {
      setWorktreeCreateDialog((prev) => (prev.open && prev.repoProjectId === repoId ? { ...prev, creating: false, error: String(e?.message || e) } : prev));
      setNoticeDialog({
        open: true,
        title: t("projects:worktreeCreateTitle", "从分支创建 worktree") as string,
        message: String((t("projects:worktreeCreateFailed", "创建 worktree 失败：{{error}}") as any) || "").replace("{{error}}", String(e?.message || e)),
      });
      return;
    }

    if (!taskId) return;
    worktreeCreateRunningTaskIdByScopeIdRef.current[taskScopeId] = taskId;

    // 进入“创建中”进度面板，并关闭“创建配置”面板
    setWorktreeCreateProgress(createWorktreeProgressInitialState(taskId));
    setWorktreeCreateDialog((prev) => (prev.open && prev.repoProjectId === repoId ? { ...prev, open: false, creating: false, error: undefined } : prev));

    const remarkBaseName = normalizeWorktreeRemarkBaseName(args.remarkBaseName);
    const managedChildProjectIds = listManagedWorktreeChildIds(repoId);
    let nextWorktreeRemarkIndex = resolveNextWorktreeRemarkIndex({
      store: dirTreeStoreRef.current,
      projects: projectsRef.current,
      parentProjectId: managementParentProjectId,
      remarkBaseName,
      childProjectIds: managedChildProjectIds,
    });
    const warningSet = new Set<string>(
      Array.isArray(args.extraWarnings) ? args.extraWarnings.map((item: any) => String(item || "").trim()).filter(Boolean) : []
    );
    const scheduledPostKeys = new Set<string>();
    const postJobs: Promise<void>[] = [];
    let transientRecordReset = false;
    let firstNewProjectId: string | null = null;
    let firstTabId: string | null = null;
    let snapshot: WorktreeCreateTaskSnapshot | null = null;
    let logText = "";
    let logOffset = 0;
    const startedAt = Date.now();
    let waitTimeoutMs = 40 * 60_000;
    let stopPostCreate = false;

    /**
     * 去重追加警告，避免重复提示相同信息。
     */
    const addWarning = (text: string): void => {
      const msg = String(text || "").trim();
      if (!msg) return;
      warningSet.add(msg);
    };

    /**
     * 为新建子 worktree 自动写入 `序号.备注名` 备注；备注基名为空时跳过。
     */
    const assignAutoRemarkLabelForWorktree = (projectId: string): void => {
      const pid = String(projectId || "").trim();
      if (!pid || !remarkBaseName) return;
      const nextLabel = `${nextWorktreeRemarkIndex}.${remarkBaseName}`;
      nextWorktreeRemarkIndex += 1;
      setDirTreeStore((prev) => {
        if (String(prev.labelById?.[pid] || "").trim() === nextLabel) return prev;
        return { ...prev, labelById: { ...(prev.labelById || {}), [pid]: nextLabel } };
      });
    };

    /**
     * 更新单个 worktree 的“后续逻辑”状态（启动中/成功/失败），供进度面板集中展示。
     */
    const updatePostState = (worktreeKey: string, patch: { status: "idle" | "running" | "success" | "error"; error?: string; projectId?: string; tabId?: string }): void => {
      const key = String(worktreeKey || "").trim();
      if (!key) return;
      setWorktreeCreateProgress((prev) => {
        if (prev.taskId !== taskId) return prev;
        const previous = prev.postStateByKey?.[key] || { status: "idle" as const };
        return {
          ...prev,
          postStateByKey: {
            ...(prev.postStateByKey || {}),
            [key]: {
              ...previous,
              ...patch,
              error: typeof patch.error === "string" ? String(patch.error || "").trim() || undefined : previous.error,
            },
          },
        };
      });
    };

    /**
     * 若任务进入取消态，则停止分发/执行后续启动逻辑。
     */
    const stopPostCreateIfCanceled = (taskStatus: WorktreeCreateTaskStatus): void => {
      if (taskStatus === "canceling" || taskStatus === "canceled") {
        stopPostCreate = true;
      }
    };

    /**
     * 当后续流程被取消时，统一将对应条目标记为“已取消”并终止执行。
     */
    const haltPostCreateIfCanceled = (worktreeKey: string, projectId?: string): boolean => {
      if (!stopPostCreate) return false;
      updatePostState(worktreeKey, {
        status: "error",
        error: t("projects:worktreeCreateCanceled", "已取消") as string,
        projectId,
      });
      return true;
    };

    /**
     * 单个 worktree 创建成功后，立即并发执行后续逻辑（入库、挂树、启动对应引擎）。
     */
    const runPostCreateForWorktreeAsync = async (state: WorktreeCreateTaskItemSnapshot): Promise<void> => {
      const worktreeKey = String(state?.key || "").trim();
      if (!worktreeKey) return;
      if (haltPostCreateIfCanceled(worktreeKey)) return;
      updatePostState(worktreeKey, { status: "running", error: undefined });
      try {
        const providerIdRaw = String(state?.providerId || "").trim().toLowerCase();
        const providerId = isBuiltInAgentProviderId(providerIdRaw)
          ? providerIdRaw
          : null;
        const worktreePath = String(state?.worktreePath || "").trim();
        if (!providerId || !worktreePath) {
          const reason = t("projects:worktreeCreatePostMissingInfo", "缺少工作区信息，无法启动后续逻辑") as string;
          updatePostState(worktreeKey, { status: "error", error: reason });
          addWarning(reason);
          return;
        }
        if (haltPostCreateIfCanceled(worktreeKey)) return;

        let wtProject: Project | null = null;
        try {
          const addRes: any = await window.host.projects.add({ winPath: worktreePath });
          if (addRes && addRes.ok && addRes.project) {
            wtProject = addRes.project as Project;
            upsertProjectInList(wtProject);
            unhideProject(wtProject);
          }
        } catch {}

        if (!wtProject) {
          const reason = (t("projects:worktreeCreatePostProjectAttachFailed", "工作区已创建，但加入项目列表失败：{path}") as any).replace("{path}", worktreePath);
          updatePostState(worktreeKey, { status: "error", error: reason });
          addWarning(reason);
          return;
        }
        if (haltPostCreateIfCanceled(worktreeKey, wtProject.id)) return;

        if (!firstNewProjectId) firstNewProjectId = wtProject.id;
        attachDirChildToParent(managementParentProjectId, wtProject.id);
        assignAutoRemarkLabelForWorktree(wtProject.id);

        const started = await startProviderInstanceInProject({
          project: wtProject,
          providerId,
          prompt: args.prompt,
          promptSource: args.promptSource,
          useYolo: args.useYolo,
        });
        if (started.ok && started.tabId) {
          if (!firstTabId) firstTabId = started.tabId;
          if (args.resetTransientPrefsOnSuccess && !transientRecordReset) {
            transientRecordReset = true;
            resetWorktreeCreateTransientRecord(repoId);
          }
          updatePostState(worktreeKey, { status: "success", projectId: wtProject.id, tabId: started.tabId, error: undefined });
        } else {
          const reason = `${providerId}: ${String(started.error || t("projects:worktreeCreatePostStartFailed", "启动实例失败") as string)}`;
          updatePostState(worktreeKey, { status: "error", error: reason, projectId: wtProject.id });
          addWarning(reason);
        }

        for (const warning of Array.isArray(state?.warnings) ? state.warnings : []) {
          const normalized = String(warning || "").trim();
          if (normalized) addWarning(normalized);
        }
      } catch (e: any) {
        const reason = String(e?.message || e || t("projects:worktreeCreatePostStartFailed", "启动实例失败"));
        updatePostState(worktreeKey, { status: "error", error: reason });
        addWarning(reason);
      }
    };

    /**
     * 为新出现的成功项分发后续并发任务（同一 key 只分发一次）。
     */
    const dispatchPostCreateJobs = (states: WorktreeCreateTaskItemSnapshot[]): void => {
      if (stopPostCreate) return;
      for (const state of states) {
        if (!state || state.status !== "success") continue;
        const key = String(state.key || "").trim();
        if (!key || scheduledPostKeys.has(key)) continue;
        scheduledPostKeys.add(key);
        const job = runPostCreateForWorktreeAsync(state).catch(() => {});
        postJobs.push(job);
      }
    };

    // 轮询任务输出（支持关闭 UI 后继续执行；重新打开时可继续看到日志）
    while (true) {
      try {
        const pull: any = await (window as any).host?.gitWorktree?.createTaskGet?.({ taskId, from: logOffset });
        if (pull && pull.ok && pull.task) {
          snapshot = pull.task as WorktreeCreateTaskSnapshot;
          const append = String(pull.append || "");
          if (append) logText += append;
          logOffset = Math.max(logOffset, Math.floor(Number(snapshot.logSize) || 0));
          stopPostCreateIfCanceled(snapshot.status);
          const worktreeStates = Array.isArray(snapshot.worktreeStates) ? snapshot.worktreeStates : [];
          const estimatedTaskTimeoutMs = Math.max(0, Math.floor(Number(snapshot.timeoutEstimate?.taskTimeoutMs) || 0));
          if (estimatedTaskTimeoutMs > 0)
            waitTimeoutMs = estimatedTaskTimeoutMs;
          setWorktreeCreateProgress((prev) => {
            if (prev.taskId !== taskId) return prev;
            return {
              ...prev,
              status: snapshot!.status,
              log: logText,
              logOffset,
              totalCount: Math.max(0, Math.floor(Number(snapshot!.totalCount) || 0)),
              completedCount: Math.max(0, Math.floor(Number(snapshot!.completedCount) || 0)),
              successCount: Math.max(0, Math.floor(Number(snapshot!.successCount) || 0)),
              failedCount: Math.max(0, Math.floor(Number(snapshot!.failedCount) || 0)),
              allCompleted: snapshot!.allCompleted === true,
              worktreeStates,
              estimatedTaskTimeoutMs: estimatedTaskTimeoutMs || prev.estimatedTaskTimeoutMs,
              updatedAt: Math.floor(Number(snapshot!.updatedAt) || Date.now()),
              error: snapshot!.error ? String(snapshot!.error || "") : undefined,
            };
          });
          dispatchPostCreateJobs(worktreeStates);
          if (snapshot.status !== "running" && snapshot.status !== "canceling") break;
        }
      } catch {}

      // 兜底：避免无限等待
      if (Date.now() - startedAt > waitTimeoutMs) {
        setWorktreeCreateProgress((prev) => {
          if (prev.taskId !== taskId) return prev;
          return {
            ...prev,
            status: "error",
            allCompleted: true,
            error: "等待创建任务超时（请重试或在外部终端执行 git worktree add 诊断）",
          };
        });
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    // 创建任务结束：允许再次创建（无论成功或失败）
    try { delete worktreeCreateRunningTaskIdByScopeIdRef.current[taskScopeId]; } catch {}

    if (postJobs.length > 0) {
      await Promise.allSettled(postJobs);
    }

    if (firstNewProjectId) {
      suppressAutoSelectRef.current = true;
      setSelectedProjectId(firstNewProjectId);
      setCenterMode("console", firstNewProjectId);
      setSelectedHistoryDir(null, firstTabId, firstNewProjectId);
      setSelectedHistoryId(null, firstTabId, firstNewProjectId);
      if (firstTabId) {
        setActiveTab(firstTabId, { projectId: firstNewProjectId, focusMode: "immediate", allowDuringRename: true, delay: 0 });
      }
    }

    if (snapshot && snapshot.status === "success") {
      setWorktreeCreateProgress((prev) => (prev.taskId === taskId ? { ...prev, open: false } : prev));
    } else {
      setWorktreeCreateProgress((prev) => (prev.taskId === taskId ? { ...prev, open: true } : prev));
    }

    const warnings = Array.from(warningSet.values());
    if (warnings.length > 0) {
      setNoticeDialog({
        open: true,
        title: t("projects:worktreeCreateTitle", "从分支创建 worktree") as string,
        message: (t("projects:worktreeCreateWarnings", "创建已完成，但存在警告：\n{{warnings}}") as any).replace("{{warnings}}", warnings.join("\n")),
      });
    }
  }, [attachDirChildToParent, gitWorktreeCopyRulesOnCreate, listManagedWorktreeChildIds, resetWorktreeCreateTransientRecord, resolveWorktreeManagementParentProjectId, resolveWorktreePostSetupOwnerProject, setActiveTab, startProviderInstanceInProject, t, unhideProject, upsertProjectInList]);

  /**
   * Ctrl+单击：快速创建（不弹确认/不打开面板）。
   */
  const quickCreateWorktree = useCallback(async (repoProject: Project) => {
    const repoId = String(repoProject?.id || "").trim();
    if (!repoId) return;

    const defaultProvider = normalizeWorktreeProviderId(activeProviderId);

    // 快速创建仍需读取最新分支状态，避免绕过“首次提交”安全检查。
    const git = gitInfoByProjectId[repoId];
    let baseBranch = String(git?.branch || "").trim();
    try {
      const res: any = await (window as any).host?.gitWorktree?.listBranches?.(repoProject.winPath);
      if (res?.unborn === true) {
        await openWorktreeCreateDialog(repoProject);
        return;
      }
      if (!baseBranch) {
        const branches = Array.isArray(res?.branches) ? res.branches.map((x: any) => String(x || "").trim()).filter(Boolean) : [];
        baseBranch = String(res?.current || "").trim() || branches[0] || "";
      }
    } catch {}
    if (!baseBranch) {
      // 无法自动解析基分支时回退到创建面板（保持 UI 风格一致，并让用户可手动选择）
      void openWorktreeCreateDialog(repoProject);
      return;
    }

    await createWorktreesAndStartAgents({
      repoProject,
      baseBranch,
      instances: [{ providerId: defaultProvider, count: 1 }],
      prompt: "",
      remarkBaseName: resolveDefaultWorktreeRemarkBaseName(repoProject),
    });
  }, [activeProviderId, createWorktreesAndStartAgents, gitInfoByProjectId, openWorktreeCreateDialog, resolveDefaultWorktreeRemarkBaseName]);

  /**
   * 打开“Git 操作失败”弹窗（提供外部 Git 工具/终端快捷入口）。
   */
  const showGitActionErrorDialog = useCallback((args: { title: string; message: string; dir: string; hint?: string }) => {
    setGitActionErrorDialog({
      open: true,
      title: String(args.title || "").trim() || (t("projects:gitActionFailed", "Git 操作失败") as string),
      hint: typeof args.hint === "string" ? String(args.hint || "").trim() || undefined : undefined,
      message: String(args.message || "").trim(),
      dir: String(args.dir || "").trim(),
    });
  }, [t]);

  /**
   * 关闭“Git 操作失败”弹窗。
   */
  const closeGitActionErrorDialog = useCallback(() => {
    setGitActionErrorDialog((prev) => ({ ...prev, open: false }));
  }, []);

  /**
   * 主动刷新指定项目的 git 状态（用于 worktree 删除后立即让 UI 降级为普通目录/禁用）。
   */
  const refreshGitInfoForProjectIds = useCallback(async (projectIds: string[]) => {
    const ids = Array.from(new Set((projectIds || []).map((x) => String(x || "").trim()).filter(Boolean)));
    if (ids.length === 0) return;
    const pairs = ids
      .map((id) => {
        const p = projectsRef.current.find((x) => x.id === id) || null;
        return p?.winPath ? { id, dir: p.winPath } : null;
      })
      .filter(Boolean) as Array<{ id: string; dir: string }>;
    if (pairs.length === 0) return;
    try {
      const res: any = await (window as any).host?.gitWorktree?.statusBatch?.(pairs.map((x) => x.dir));
      if (!(res && res.ok && Array.isArray(res.items))) return;
      const items = res.items as GitDirInfo[];
      setGitInfoByProjectId((prev) => {
        const next = { ...prev };
        for (let i = 0; i < pairs.length; i++) {
          const pid = pairs[i].id;
          const info = items[i];
          if (pid && info) next[pid] = info;
        }
        return next;
      });
    } catch {}
  }, []);

  /**
   * 主动探测单个项目的最新 Git 状态，并同步写回缓存（点击主按钮时用于“实时分流”）。
   */
  const probeGitInfoForProject = useCallback(async (project: Project): Promise<GitDirInfo | null> => {
    const pid = String(project?.id || "").trim();
    const dir = String(project?.winPath || "").trim();
    if (!pid || !dir) return null;
    try {
      const res: any = await (window as any).host?.gitWorktree?.statusBatch?.([dir]);
      const info = res && res.ok && Array.isArray(res.items) ? (res.items[0] as GitDirInfo | null) : null;
      if (!info) return gitInfoByProjectId[pid] || null;
      setGitInfoByProjectId((prev) => ({ ...prev, [pid]: info }));
      return info;
    } catch {
      return gitInfoByProjectId[pid] || null;
    }
  }, [gitInfoByProjectId]);

  /**
   * 打开“创建 Git 仓库”弹窗；若该项目已在创建中，则直接打开进度弹窗。
   */
  const openGitRepoInitDialog = useCallback((project: Project) => {
    const pid = String(project?.id || "").trim();
    if (!pid) return;
    const running = !!gitRepoInitRunningByProjectIdRef.current[pid];
    if (running) {
      const snapshot = getGitRepoInitProgressSnapshot(pid);
      setGitRepoInitProgress({
        open: true,
        projectId: pid,
        status: snapshot?.status || "running",
        log: snapshot?.log || "",
        updatedAt: snapshot?.updatedAt || Date.now(),
        error: snapshot?.error,
      });
      return;
    }
    setGitRepoInitDialog({ open: true, projectId: pid, running: false, error: undefined });
  }, [getGitRepoInitProgressSnapshot]);

  /**
   * 关闭“创建 Git 仓库”弹窗（不影响已启动的后台执行）。
   */
  const closeGitRepoInitDialog = useCallback(() => {
    setGitRepoInitDialog((prev) => ({ ...prev, open: false, running: false }));
  }, []);

  /**
   * 追加 Git 初始化进度日志（统一处理换行与空文本）。
   */
  const appendGitRepoInitProgressLog = useCallback((projectId: string, text: string) => {
    const pid = String(projectId || "").trim();
    const line = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (!pid || !line) return;
    const prevSnapshot = getGitRepoInitProgressSnapshot(pid) || {
      status: "running",
      log: "",
      updatedAt: Date.now(),
      error: undefined,
    };
    const left = String(prevSnapshot.log || "").trimEnd();
    const nextSnapshot: GitRepoInitProgressSnapshot = {
      ...prevSnapshot,
      log: left ? `${left}\n${line}` : line,
      updatedAt: Date.now(),
    };
    setGitRepoInitProgressSnapshot(pid, nextSnapshot);
    setGitRepoInitProgress((prev) => (prev.projectId === pid ? { ...prev, ...nextSnapshot } : prev));
  }, [getGitRepoInitProgressSnapshot, setGitRepoInitProgressSnapshot]);

  /**
   * 执行“创建 Git 仓库”流程（与 worktree 创建流程一致：配置弹窗 -> 进度弹窗 -> 状态收敛）。
   */
  const startGitRepoInit = useCallback(async () => {
    const dlg = gitRepoInitDialog;
    if (!dlg.open || dlg.running) return;
    const pid = String(dlg.projectId || "").trim();
    if (!pid) return;
    const project = projectsRef.current.find((x) => x.id === pid) || null;
    if (!project?.winPath) return;
    if (gitRepoInitRunningByProjectIdRef.current[pid]) {
      const snapshot = getGitRepoInitProgressSnapshot(pid);
      setGitRepoInitProgress({
        open: true,
        projectId: pid,
        status: snapshot?.status || "running",
        log: snapshot?.log || "",
        updatedAt: snapshot?.updatedAt || Date.now(),
        error: snapshot?.error,
      });
      return;
    }

    const startSnapshot: GitRepoInitProgressSnapshot = {
      status: "running",
      log: "[START] 创建 Git 仓库",
      updatedAt: Date.now(),
      error: undefined,
    };
    setGitRepoInitProgressSnapshot(pid, startSnapshot);
    setGitRepoInitInFlight(pid, true);
    setGitRepoInitDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, running: true, error: undefined } : prev));
    setGitRepoInitProgress({
      open: true,
      projectId: pid,
      ...startSnapshot,
    });

    try {
      const res: any = await (window as any).host?.gitWorktree?.initRepo?.({ dir: project.winPath });
      const backendLog = String(res?.log || "").trim();
      if (backendLog) appendGitRepoInitProgressLog(pid, backendLog);
      if (!(res && res.ok)) {
        const errMsg = String(res?.error || (t("projects:initRepoFailed", "创建 Git 仓库失败") as string)).trim();
        const errorSnapshot: GitRepoInitProgressSnapshot = {
          ...(getGitRepoInitProgressSnapshot(pid) || startSnapshot),
          status: "error",
          error: errMsg,
          updatedAt: Date.now(),
        };
        setGitRepoInitProgressSnapshot(pid, errorSnapshot);
        setGitRepoInitDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, running: false, error: errMsg } : prev));
        setGitRepoInitProgress((prev) => (prev.projectId === pid ? { ...prev, ...errorSnapshot, open: true } : prev));
        return;
      }

      appendGitRepoInitProgressLog(pid, `[STEP 3/3] ${t("projects:initRepoRefreshStatus", "刷新项目 Git 状态…") as string}`);
      await refreshGitInfoForProjectIds([pid]);
      appendGitRepoInitProgressLog(pid, `[DONE] ${t("projects:initRepoRefreshDone", "项目 Git 状态已刷新") as string}`);
      const successSnapshot: GitRepoInitProgressSnapshot = {
        ...(getGitRepoInitProgressSnapshot(pid) || startSnapshot),
        status: "success",
        error: undefined,
        updatedAt: Date.now(),
      };
      setGitRepoInitProgressSnapshot(pid, successSnapshot);
      setGitRepoInitDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, open: false, running: false, error: undefined } : prev));
      setGitRepoInitProgress((prev) => (prev.projectId === pid ? { ...prev, ...successSnapshot, open: true } : prev));
    } catch (e: any) {
      const errMsg = String(e?.message || e || (t("projects:initRepoFailed", "创建 Git 仓库失败") as string)).trim();
      const errorSnapshot: GitRepoInitProgressSnapshot = {
        ...(getGitRepoInitProgressSnapshot(pid) || startSnapshot),
        status: "error",
        error: errMsg,
        updatedAt: Date.now(),
      };
      setGitRepoInitProgressSnapshot(pid, errorSnapshot);
      setGitRepoInitDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, running: false, error: errMsg } : prev));
      setGitRepoInitProgress((prev) => (prev.projectId === pid ? { ...prev, ...errorSnapshot, open: true } : prev));
    } finally {
      setGitRepoInitInFlight(pid, false);
    }
  }, [appendGitRepoInitProgressLog, getGitRepoInitProgressSnapshot, gitRepoInitDialog, refreshGitInfoForProjectIds, setGitRepoInitInFlight, setGitRepoInitProgressSnapshot, t]);

  /**
   * 目录右侧主按钮入口：每次点击先探测最新 Git 状态，再决定打开“创建 Git 仓库”或“创建工作区”。
   */
  const handleProjectGitPrimaryAction = useCallback(async (args: { project: Project; ctrlKey?: boolean }) => {
    const project = args.project;
    const pid = String(project?.id || "").trim();
    if (!pid) return;
    const info = await probeGitInfoForProject(project);
    if (!info) return;
    const canOperateOnDir = !!info.exists && !!info.isDirectory;
    const isRepoRoot = !!info.isRepoRoot;
    const canCreateWorktree = canOperateOnDir && isRepoRoot;

    if (canCreateWorktree) {
      if (args.ctrlKey) await quickCreateWorktree(project);
      else await openWorktreeCreateDialog(project);
      return;
    }
    if (canOperateOnDir && !info.isInsideWorkTree) {
      openGitRepoInitDialog(project);
      return;
    }
    if (canOperateOnDir && info.isInsideWorkTree && !isRepoRoot) {
      setNoticeDialog({
        open: true,
        title: t("projects:worktreeActionBlockedTitle", "操作不可用") as string,
        message: t("projects:worktreeCreateNeedRepoRoot", "当前目录不是 Git 仓库根目录，无法创建工作区。") as string,
      });
    }
  }, [openGitRepoInitDialog, openWorktreeCreateDialog, probeGitInfoForProject, quickCreateWorktree, t]);

  /**
   * 统计指定项目仍在运行的终端代理数量（以 tab 是否仍绑定 PTY 为准）。
   */
  const countRunningTerminalAgentsByProjectId = useCallback((projectId: string): number => {
    const pid = String(projectId || "").trim();
    if (!pid) return 0;
    let count = 0;
    const tabToProject = tabProjectRef.current;
    const ptyByTab = ptyByTabRef.current;
    for (const tabId of Object.keys(ptyByTab || {})) {
      if (tabToProject[tabId] === pid) count++;
    }
    return count;
  }, []);

  /**
   * 关闭“删除/重置前终端代理提醒”弹窗，并将用户选择回写给等待中的 Promise。
   */
  const resolveWorktreeDeleteResetTerminalAgentsConfirm = useCallback((proceed: boolean) => {
    const resolver = worktreeBlockedDialogResolverRef.current;
    worktreeBlockedDialogResolverRef.current = null;
    setWorktreeBlockedDialog((prev) => ({ ...prev, open: false }));
    if (resolver) resolver(proceed);
  }, []);

  /**
   * 若当前项目仍存在终端代理，则在“删除/重置 worktree”前弹出提醒（取消/继续）。
   * @returns 用户是否选择继续删除/重置
   */
  const confirmWorktreeDeleteAndResetByTerminalAgents = useCallback(async (project: Project): Promise<boolean> => {
    const pid = String(project?.id || "").trim();
    if (!pid) return false;
    const runningCount = countRunningTerminalAgentsByProjectId(pid);
    if (runningCount <= 0) return true;

    // 若上一次确认尚未返回，默认取消，避免悬挂 Promise。
    const prev = worktreeBlockedDialogResolverRef.current;
    if (prev) {
      try { prev(false); } catch {}
      worktreeBlockedDialogResolverRef.current = null;
    }

    return await new Promise<boolean>((resolve) => {
      worktreeBlockedDialogResolverRef.current = resolve;
      setWorktreeBlockedDialog({ open: true, count: runningCount });
    });
  }, [countRunningTerminalAgentsByProjectId]);

  /**
   * 关闭“合并前终端代理提醒”弹窗，并将用户选择回写给等待中的 Promise。
   */
  const resolveWorktreeRecycleTerminalAgentsConfirm = useCallback((proceed: boolean) => {
    const resolver = worktreeRecycleTerminalAgentsDialogResolverRef.current;
    worktreeRecycleTerminalAgentsDialogResolverRef.current = null;
    setWorktreeRecycleTerminalAgentsDialog((prev) => ({ ...prev, open: false }));
    if (resolver) resolver(proceed);
  }, []);

  /**
   * 若当前项目仍存在终端代理，则在“合并(worktree 回收)”前弹出确认（取消/继续）。
   * @returns 用户是否选择继续合并
   */
  const confirmWorktreeRecycleByTerminalAgents = useCallback(async (project: Project): Promise<boolean> => {
    const pid = String(project?.id || "").trim();
    if (!pid) return false;
    const runningCount = countRunningTerminalAgentsByProjectId(pid);
    if (runningCount <= 0) return true;

    // 若上一次确认尚未返回，默认取消，避免悬挂 Promise。
    const prev = worktreeRecycleTerminalAgentsDialogResolverRef.current;
    if (prev) {
      try { prev(false); } catch {}
      worktreeRecycleTerminalAgentsDialogResolverRef.current = null;
    }

    return await new Promise<boolean>((resolve) => {
      worktreeRecycleTerminalAgentsDialogResolverRef.current = resolve;
      setWorktreeRecycleTerminalAgentsDialog({ open: true, count: runningCount });
    });
  }, [countRunningTerminalAgentsByProjectId]);

  /**
   * 计算“删除/重置偏好”的仓库维度 key。
   * - 优先使用主 worktree 路径（同仓库多个子 worktree 共用一份记忆）；
   * - 回退到当前项目路径，保证异常场景下仍可用。
   */
  const resolveWorktreeDeletePrefsKey = useCallback((project: Project | null): string => {
    const pid = String(project?.id || "").trim();
    if (!pid) return "";
    const info = gitInfoByProjectId[pid];
    const mainWorktree = String(info?.mainWorktree || "").trim();
    const fallback = String(project?.winPath || "").trim();
    return toDirKeyForCache(mainWorktree || fallback);
  }, [gitInfoByProjectId]);

  /**
   * 加载删除弹窗里“重置到分支”的可选分支列表，并推断默认目标分支。
   * - 优先使用创建记录中的基分支作为默认值；
   * - 若创建记录缺失，则退回到目标基 worktree 当前分支或首个可选分支；
   * - 加载失败时不阻断“删除”动作，仅禁用“重置”动作并显示提示。
   */
  const loadWorktreeDeleteBranches = useCallback(async (project: Project): Promise<void> => {
    const pid = String(project?.id || "").trim();
    if (!pid) return;

    try {
      const metaRes: any = await (window as any).host?.gitWorktree?.getMeta?.(project.winPath);
      const meta = metaRes && metaRes.ok ? metaRes.meta : null;

      let repoMainPath = String(meta?.repoMainPath || "").trim();
      let fallbackRepoPath = String(project.winPath || "").trim();
      try {
        const st: any = await (window as any).host?.gitWorktree?.statusBatch?.([project.winPath]);
        const info = st && st.ok && Array.isArray(st.items) ? (st.items[0] as any) : null;
        const main = String(info?.mainWorktree || info?.repoRoot || "").trim();
        fallbackRepoPath = main || String(project.winPath || "").trim();
      } catch {}
      if (!repoMainPath) repoMainPath = fallbackRepoPath;

      const branchListCandidates = buildWorktreeRecycleBranchListCandidates({
        repoMainPath,
        fallbackRepoPath,
        projectPath: project.winPath,
      });
      let listRes: any = null;
      let listError = "";
      let branchListPath = "";
      for (const candidatePath of branchListCandidates) {
        const one: any = await (window as any).host?.gitWorktree?.listBranches?.(candidatePath);
        if (one && one.ok) {
          listRes = one;
          branchListPath = candidatePath;
          break;
        }
        listError = String(one?.error || "").trim() || listError;
      }
      if (!(listRes && listRes.ok)) throw new Error(listError || (t("projects:worktreeListBranchesFailed", "读取分支列表失败") as string));

      const repoCurrentBranch =
        branchListPath && branchListPath !== String(project.winPath || "").trim()
          ? String(listRes.current || "").trim()
          : "";
      const branches = Array.from(
        new Set<string>((Array.isArray(listRes.branches) ? listRes.branches : []).map((item: any) => String(item || "").trim()).filter(Boolean))
      );
      const preferredBranch = resolveWorktreeDeleteResetTargetBranch({
        branches,
        recordedBaseBranch: String(meta?.baseBranch || "").trim(),
        repoCurrentBranch,
      });

      setWorktreeDeleteDialog((prev) => {
        if (!prev.open || prev.projectId !== pid) return prev;
        const currentBranch = String(prev.resetTargetBranch || "").trim();
        const nextBranch = currentBranch && branches.includes(currentBranch) ? currentBranch : preferredBranch;
        return {
          ...prev,
          branches,
          resetTargetBranch: nextBranch,
          loadingBranches: false,
          branchLoadError: undefined,
        };
      });
    } catch (e: any) {
      setWorktreeDeleteDialog((prev) => {
        if (!prev.open || prev.projectId !== pid) return prev;
        return {
          ...prev,
          branches: [],
          resetTargetBranch: "",
          loadingBranches: false,
          branchLoadError: String(e?.message || e),
        };
      });
    }
  }, [t]);

  /**
   * 打开“回收 worktree 到基分支”对话框（默认分支来自 worktree 元数据）。
   */
		  const openWorktreeRecycleDialog = useCallback(async (project: Project) => {
		    const pid = String(project?.id || "").trim();
		    if (!pid) return;

	    // 若该 worktree 的回收任务仍在进行，则优先打开进度面板（可关闭/可重开）
	    const runningTaskId = String(worktreeRecycleRunningTaskIdByProjectIdRef.current[pid] || "").trim();
	    if (runningTaskId) {
	      setWorktreeRecycleProgress((prev) => {
	        if (prev.taskId === runningTaskId) return { ...prev, open: true, projectId: pid };
	        return { open: true, projectId: pid, taskId: runningTaskId, status: "running", log: "", logOffset: 0, updatedAt: 0, error: undefined };
	      });
	      return;
	    }
	    setWorktreeRecycleDialog({
	      open: true,
	      projectId: pid,
      repoMainPath: "",
      branches: [],
      baseBranch: "",
      wtBranch: "",
      range: "since_fork",
      forkPointValue: "",
      forkPointTouched: false,
      forkPointPinned: [],
      forkPointSearchItems: [],
      forkPointSearchQuery: "",
      forkPointPinnedLoading: false,
      forkPointSearchLoading: false,
      forkPointError: undefined,
      mode: "squash",
      commitMessage: "",
      loading: true,
      running: false,
      error: undefined,
    });

    try {
      const metaRes: any = await (window as any).host?.gitWorktree?.getMeta?.(project.winPath);
      const meta = metaRes && metaRes.ok ? metaRes.meta : null;

      // 创建记录缺失或路径已失效时，不阻断流程：优先从 git worktree 信息推断可用的默认操作落点，并允许用户手动选择分支。
      let repoMainPath = String(meta?.repoMainPath || "").trim();
      let cachedWtBranch = "";
      let fallbackRepoPath = project.winPath;
      try {
        const st: any = await (window as any).host?.gitWorktree?.statusBatch?.([project.winPath]);
        const info = st && st.ok && Array.isArray(st.items) ? (st.items[0] as any) : null;
        const main = String(info?.mainWorktree || info?.repoRoot || "").trim();
        fallbackRepoPath = main || project.winPath;
        const b = info && info.detached !== true ? String(info.branch || "").trim() : "";
        if (b) cachedWtBranch = b;
      } catch {}
      if (!repoMainPath) repoMainPath = fallbackRepoPath;
      else repoMainPath = String(meta.repoMainPath || project.winPath);

      const branchListCandidates = buildWorktreeRecycleBranchListCandidates({
        repoMainPath,
        fallbackRepoPath,
        projectPath: project.winPath,
      });
      let listRes: any = null;
      let listError = "";
      let branchListPath = "";
      for (const candidatePath of branchListCandidates) {
        const one: any = await (window as any).host?.gitWorktree?.listBranches?.(candidatePath);
        if (one && one.ok) {
          listRes = one;
          branchListPath = candidatePath;
          break;
        }
        listError = String(one?.error || "").trim() || listError;
      }
      if (!(listRes && listRes.ok)) throw new Error(listError || (t("projects:worktreeListBranchesFailed", "读取分支列表失败") as string));
      repoMainPath = resolveWorktreeRecycleRepoMainPath({
        branchListPath,
        fallbackRepoPath,
        projectPath: project.winPath,
      });
      const branchesRaw: string[] = Array.isArray(listRes.branches) ? listRes.branches.map((x: any) => String(x || "").trim()).filter(Boolean) : [];
      const branches: string[] = Array.from(new Set<string>(branchesRaw));
      const branchSet = new Set<string>(branches);

      const metaBaseBranch = String(meta?.baseBranch || "").trim();
      const metaWtBranch = String(meta?.wtBranch || "").trim();
      const currentBranch = String(listRes.current || "").trim();
      const baseBranch =
        (metaBaseBranch && branchSet.has(metaBaseBranch) ? metaBaseBranch : "") ||
        (currentBranch && branchSet.has(currentBranch) ? currentBranch : "") ||
        branches[0] ||
        "";

      // 源分支默认取创建记录；若该分支已不存在，则尝试读取 worktree 当前分支；仍不可用则留空让用户选择。
      let inferredWtBranch = "";
      if (metaWtBranch && !branchSet.has(metaWtBranch)) {
        try {
          const st: any = await (window as any).host?.gitWorktree?.statusBatch?.([project.winPath]);
          const info = st && st.ok && Array.isArray(st.items) ? (st.items[0] as any) : null;
          const b = info && info.detached !== true ? String(info.branch || "").trim() : "";
          if (b && branchSet.has(b)) inferredWtBranch = b;
        } catch {}
      } else if (!metaWtBranch && cachedWtBranch && branchSet.has(cachedWtBranch)) {
        inferredWtBranch = cachedWtBranch;
	      }
	      const wtBranch = metaWtBranch && branchSet.has(metaWtBranch) ? metaWtBranch : inferredWtBranch || "";
	      const commitMessage = "";

      setWorktreeRecycleDialog((prev) => {
        if (!prev.open || prev.projectId !== pid) return prev;
        return { ...prev, repoMainPath, branches, baseBranch, wtBranch, commitMessage, loading: false, error: undefined };
      });
    } catch (e: any) {
      setWorktreeRecycleDialog((prev) => {
        if (!prev.open || prev.projectId !== pid) return prev;
        return { ...prev, loading: false, error: String(e?.message || e) };
      });
    }
  }, [t]);

  /**
   * 关闭“回收 worktree”对话框。
   */
  const closeWorktreeRecycleDialog = useCallback(() => {
    setWorktreeRecycleDialog((prev) => ({ ...prev, open: false, running: false, loading: false }));
  }, []);

  /**
   * 校验并应用用户手动输入的分叉点引用（提交号/引用名）。
   */
  const validateAndSelectForkPointRef = useCallback(async (raw: string) => {
    const dlg = worktreeRecycleDialog;
    if (!dlg.open) return;
    const pid = String(dlg.projectId || "").trim();
    if (!pid) return;
    const project = projectsRef.current.find((x) => x.id === pid) || null;
    if (!project) return;
    const wtBranch = String(dlg.wtBranch || "").trim();
    const ref = String(raw || "").trim();
    if (!wtBranch || !ref) return;

    const requestId = ++worktreeRecycleForkPointReqIdRef.current;
    setWorktreeRecycleDialog((prev) => {
      if (!prev.open || prev.projectId !== pid) return prev;
      return { ...prev, forkPointPinnedLoading: true, forkPointError: undefined };
    });

    try {
      const res: any = await (window as any).host?.gitWorktree?.validateForkPointRef?.({ worktreePath: project.winPath, wtBranch, ref });
      if (worktreeRecycleForkPointReqIdRef.current !== requestId) return;
      if (res && res.ok && res.commit) {
        const sha = String(res.commit.sha || "").trim();
        const subject = String(res.commit.subject || "").trim() || "(no subject)";
        const shortSha = String(res.commit.shortSha || "").trim() || sha.slice(0, 7);
        const tagManual = t("projects:worktreeRecycleForkPointTagManual", "手动") as string;
        const option: ForkPointOption = { value: sha, title: subject, subtitle: shortSha, tag: tagManual };
        setWorktreeRecycleDialog((prev) => {
          if (!prev.open || prev.projectId !== pid) return prev;
          const merged = new Map<string, ForkPointOption>();
          for (const it of prev.forkPointPinned || []) merged.set(it.value, it);
          const existed = merged.get(option.value);
          if (existed) {
            const tags = new Set<string>(String(existed.tag || "").split("/").map((x) => x.trim()).filter(Boolean));
            if (option.tag) tags.add(option.tag);
            merged.set(option.value, { ...existed, tag: Array.from(tags).join(" / ") || undefined });
          } else {
            merged.set(option.value, option);
          }
          return {
            ...prev,
            forkPointPinned: Array.from(merged.values()),
            forkPointValue: option.value,
            forkPointTouched: true,
            forkPointSearchQuery: "",
            forkPointPinnedLoading: false,
            forkPointError: undefined,
          };
        });
        return;
      }
      const msg = String(res?.error || "invalid fork point ref").trim();
      setWorktreeRecycleDialog((prev) => {
        if (!prev.open || prev.projectId !== pid) return prev;
        return { ...prev, forkPointPinnedLoading: false, forkPointError: msg || (t("projects:worktreeRecycleForkPointInvalid", "分叉点无效") as string) };
      });
    } catch (e: any) {
      if (worktreeRecycleForkPointReqIdRef.current !== requestId) return;
      const msg = String(e?.message || e).trim();
      setWorktreeRecycleDialog((prev) => {
        if (!prev.open || prev.projectId !== pid) return prev;
        return { ...prev, forkPointPinnedLoading: false, forkPointError: msg || (t("projects:worktreeRecycleForkPointInvalid", "分叉点无效") as string) };
      });
    }
  }, [t, worktreeRecycleDialog]);

  /**
   * 当选择“仅分叉点之后”回收时，自动解析并置顶展示分叉点候选（创建记录/自动推断）。
   */
  useEffect(() => {
    if (!worktreeRecycleDialog.open) return;
    if (worktreeRecycleDialog.range !== "since_fork") return;
    const pid = String(worktreeRecycleDialog.projectId || "").trim();
    if (!pid) return;

    const project = projectsRef.current.find((x) => x.id === pid) || null;
    if (!project) return;
    const baseBranch = String(worktreeRecycleDialog.baseBranch || "").trim();
    const wtBranch = String(worktreeRecycleDialog.wtBranch || "").trim();
    if (!baseBranch || !wtBranch) return;

    const requestId = ++worktreeRecycleForkPointReqIdRef.current;
    setWorktreeRecycleDialog((prev) => {
      if (!prev.open || prev.projectId !== pid) return prev;
      return { ...prev, forkPointPinnedLoading: true, forkPointError: undefined };
    });

    void (async () => {
      try {
        const res: any = await (window as any).host?.gitWorktree?.resolveForkPoint?.({ worktreePath: project.winPath, baseBranch, wtBranch });
        if (worktreeRecycleForkPointReqIdRef.current !== requestId) return;

        const tagRecorded = t("projects:worktreeRecycleForkPointTagRecorded", "创建记录") as string;
        const tagAuto = t("projects:worktreeRecycleForkPointTagAuto", "自动") as string;

        const build = (commit: any, tag: string): ForkPointOption | null => {
          const sha = String(commit?.sha || "").trim();
          if (!sha) return null;
          const subject = String(commit?.subject || "").trim() || "(no subject)";
          const shortSha = String(commit?.shortSha || "").trim() || sha.slice(0, 7);
          return { value: sha, title: subject, subtitle: shortSha, tag };
        };

        const mergeOptions = (items: Array<ForkPointOption | null | undefined>): ForkPointOption[] => {
          const map = new Map<string, ForkPointOption>();
          for (const it of items) {
            if (!it) continue;
            const existed = map.get(it.value);
            if (!existed) {
              map.set(it.value, it);
              continue;
            }
            const tags = new Set<string>(String(existed.tag || "").split("/").map((x) => x.trim()).filter(Boolean));
            if (it.tag) tags.add(it.tag);
            map.set(it.value, { ...existed, tag: Array.from(tags).join(" / ") || undefined });
          }
          return Array.from(map.values());
        };

        if (res && res.ok && res.forkPoint) {
          const fp = res.forkPoint as any;
          const pinned = mergeOptions([build(fp.recordedCommit, tagRecorded), build(fp.autoCommit, tagAuto)]);
          const recordedApplies = fp.recordedApplies === true;
          const recordedSha = String(fp.recordedCommit?.sha || "").trim();
          const autoSha = String(fp.autoCommit?.sha || "").trim() || String(fp.sha || "").trim();
          const preferred = (recordedApplies && recordedSha) ? recordedSha : (autoSha || recordedSha);

          setWorktreeRecycleDialog((prev) => {
            if (!prev.open || prev.projectId !== pid) return prev;
            const nextValue = prev.forkPointTouched ? prev.forkPointValue : (preferred || prev.forkPointValue || "");
            return { ...prev, forkPointPinned: pinned, forkPointPinnedLoading: false, forkPointValue: nextValue, forkPointError: undefined };
          });
          return;
        }

        const err = String(res?.error || "resolve fork point failed").trim();
        const fp = (res && res.forkPoint) ? res.forkPoint : null;
        const pinned = mergeOptions([build(fp?.recordedCommit, tagRecorded)]);
        setWorktreeRecycleDialog((prev) => {
          if (!prev.open || prev.projectId !== pid) return prev;
          return { ...prev, forkPointPinned: pinned, forkPointPinnedLoading: false, forkPointError: err || undefined };
        });
      } catch (e: any) {
        if (worktreeRecycleForkPointReqIdRef.current !== requestId) return;
        const err = String(e?.message || e).trim();
        setWorktreeRecycleDialog((prev) => {
          if (!prev.open || prev.projectId !== pid) return prev;
          return { ...prev, forkPointPinnedLoading: false, forkPointError: err || undefined };
        });
      }
    })();
  }, [
    t,
    worktreeRecycleDialog.open,
    worktreeRecycleDialog.projectId,
    worktreeRecycleDialog.range,
    worktreeRecycleDialog.baseBranch,
    worktreeRecycleDialog.wtBranch,
  ]);

  /**
   * 加载分叉点候选提交列表（可搜索）。
   */
  useEffect(() => {
    if (!worktreeRecycleDialog.open) return;
    if (worktreeRecycleDialog.range !== "since_fork") return;
    const pid = String(worktreeRecycleDialog.projectId || "").trim();
    if (!pid) return;
    const project = projectsRef.current.find((x) => x.id === pid) || null;
    if (!project) return;
    const wtBranch = String(worktreeRecycleDialog.wtBranch || "").trim();
    if (!wtBranch) return;

    const query = String(worktreeRecycleDialog.forkPointSearchQuery || "");
    const requestId = ++worktreeRecycleForkPointSearchReqIdRef.current;
    setWorktreeRecycleDialog((prev) => {
      if (!prev.open || prev.projectId !== pid) return prev;
      return { ...prev, forkPointSearchLoading: true };
    });

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res: any = await (window as any).host?.gitWorktree?.searchForkPointCommits?.({
            worktreePath: project.winPath,
            wtBranch,
            query: String(query || "").trim() || undefined,
            limit: 200,
          });
          if (worktreeRecycleForkPointSearchReqIdRef.current !== requestId) return;
          if (res && res.ok && Array.isArray(res.items)) {
            const items: ForkPointOption[] = (res.items as any[])
              .map((c) => {
                const sha = String(c?.sha || "").trim();
                if (!sha) return null;
                const subject = String(c?.subject || "").trim() || "(no subject)";
                const shortSha = String(c?.shortSha || "").trim() || sha.slice(0, 7);
                return { value: sha, title: subject, subtitle: shortSha } as ForkPointOption;
              })
              .filter(Boolean) as ForkPointOption[];

            setWorktreeRecycleDialog((prev) => {
              if (!prev.open || prev.projectId !== pid) return prev;
              const pinnedSet = new Set<string>((prev.forkPointPinned || []).map((x) => String(x.value || "").trim()).filter(Boolean));
              const filtered = items.filter((x) => !pinnedSet.has(x.value));
              return { ...prev, forkPointSearchItems: filtered, forkPointSearchLoading: false };
            });
            return;
          }
          setWorktreeRecycleDialog((prev) => {
            if (!prev.open || prev.projectId !== pid) return prev;
            return { ...prev, forkPointSearchItems: [], forkPointSearchLoading: false };
          });
        } catch {
          if (worktreeRecycleForkPointSearchReqIdRef.current !== requestId) return;
          setWorktreeRecycleDialog((prev) => {
            if (!prev.open || prev.projectId !== pid) return prev;
            return { ...prev, forkPointSearchItems: [], forkPointSearchLoading: false };
          });
        }
      })();
    }, 250);
    return () => {
      try { window.clearTimeout(timer); } catch {}
    };
  }, [
    worktreeRecycleDialog.open,
    worktreeRecycleDialog.projectId,
    worktreeRecycleDialog.range,
    worktreeRecycleDialog.wtBranch,
    worktreeRecycleDialog.forkPointSearchQuery,
  ]);

	  /**
	   * 执行“回收 worktree”。
	   */
		  const submitWorktreeRecycle = useCallback(async (opts?: { autoStashBaseWorktree?: boolean }) => {
		    const dlg = worktreeRecycleDialog;
		    if (dlg.running || dlg.loading) return;
		    const project = projectsRef.current.find((x) => x.id === dlg.projectId) || null;
		    if (!project) return;
		    if (!(await confirmWorktreeRecycleByTerminalAgents(project))) return;
		    const baseBranch = String(dlg.baseBranch || "").trim();
		    const wtBranch = String(dlg.wtBranch || "").trim();
		    if (!baseBranch || !wtBranch) return;

		    const range = dlg.range === "full" ? "full" : "since_fork";
		    const forkBaseRef = range === "since_fork" ? String(dlg.forkPointValue || "").trim() || undefined : undefined;
		    if (range === "since_fork" && !forkBaseRef) {
		      setWorktreeRecycleDialog((prev) => ({
		        ...prev,
		        forkPointError: t(
		          "projects:worktreeRecycleForkPointMissing",
		          "无法确定分叉点：请等待自动推断完成，或手动指定分叉点，或切换到“完整回收”。"
		        ) as string,
		        error: undefined,
		      }));
		      return;
		    }

	      // 仅当用户在“主 worktree 脏”弹窗中确认继续时才启用自动 stash/恢复。
	      const autoStashBaseWorktree = opts?.autoStashBaseWorktree === true;

		    setWorktreeRecycleDialog((prev) => ({ ...prev, running: true, error: undefined }));

		    // 与“worktree 自动提交”共用同一串行队列，避免 git lock / index 冲突。
		    const queueKey = String(project.id || "").trim();
		    const prev = (autoCommitQueueByProjectIdRef.current[queueKey] || Promise.resolve());
		    const preCommitMessage = (dlg.mode === "squash" ? String(dlg.commitMessage || "").trim() : "") || `pre-recycle: ${wtBranch} -> ${baseBranch}`;
	      let preCommitted = false;
        let recycleTaskId = "";

		    const kickoff = prev
		      .catch(() => {})
		      .then(async () => {
		        // 回收前：若 worktree 仍有未提交修改，则先提交一次，避免修改丢失/导致 rebase 模式失败。
		        const pre: any = await (window as any).host?.gitWorktree?.autoCommit?.({ worktreePath: project.winPath, message: preCommitMessage });
		        if (!(pre && pre.ok)) throw new Error(pre?.error || (t("projects:worktreeAutoCommitFailed", "worktree 自动提交失败") as string));
		        preCommitted = pre?.committed === true;

            // 启动回收后台任务：主进程执行，并持续产生日志
            const start: any = await (window as any).host?.gitWorktree?.recycleTaskStart?.({
              worktreePath: project.winPath,
              baseBranch,
              wtBranch,
              range,
              forkBaseRef,
              mode: dlg.mode,
              commitMessage: dlg.mode === "squash" ? String(dlg.commitMessage || "").trim() || undefined : undefined,
              autoStashBaseWorktree,
            });
            if (!(start && start.ok && start.taskId)) throw new Error(start?.error || "recycle task start failed");
            recycleTaskId = String(start.taskId || "").trim();
            return { taskId: recycleTaskId, preCommitted };
		      });

			    autoCommitQueueByProjectIdRef.current[queueKey] = kickoff.then(() => {}).catch(() => {});
			    try {
			      const out = await kickoff;
	          const taskId = String(out?.taskId || "").trim();
	        preCommitted = out?.preCommitted === true;

		        const preCommitHint = preCommitted
		          ? `提示：合并前检测到未提交修改，已在分支 ${wtBranch} 自动提交一次（${summarizeForCommitMessage(preCommitMessage, 96)}）。`
		          : undefined;

	          if (!taskId) throw new Error("recycle task id missing");

	          // 回收任务开始：记录 taskId，便于侧栏再次点击“回收”时直接打开进度窗口
	          const wtPid = String(project.id || "").trim();
	          if (wtPid) worktreeRecycleRunningTaskIdByProjectIdRef.current[wtPid] = taskId;

	          // 关闭“配置弹窗”，切换到“进度弹窗”
			      setWorktreeRecycleDialog((prev) => ({ ...prev, open: false, running: false, loading: false }));
	          setWorktreeRecycleProgress({ open: true, projectId: project.id, taskId, status: "running", log: "", logOffset: 0, updatedAt: Date.now(), error: undefined });

          // 轮询任务输出（支持实时日志）
          let snapshot: WorktreeRecycleTaskSnapshot | null = null;
          let logText = "";
          let logOffset = 0;
          const startedAt = Date.now();
          while (true) {
            try {
              const pull: any = await (window as any).host?.gitWorktree?.recycleTaskGet?.({ taskId, from: logOffset });
              if (pull && pull.ok && pull.task) {
                snapshot = pull.task as WorktreeRecycleTaskSnapshot;
                const append = String(pull.append || "");
                if (append) logText += append;
                logOffset = Math.max(logOffset, Math.floor(Number(snapshot.logSize) || 0));
                setWorktreeRecycleProgress((prev) => {
                  if (prev.taskId !== taskId) return prev;
                  return {
                    ...prev,
                    status: snapshot!.status,
                    log: logText,
                    logOffset,
                    updatedAt: Math.floor(Number(snapshot!.updatedAt) || Date.now()),
                    error: snapshot!.error ? String(snapshot!.error || "") : undefined,
                  };
                });
                if (snapshot.status !== "running") break;
              }
            } catch {}

            // 兜底：避免无限等待
            if (Date.now() - startedAt > 40 * 60_000) {
              setWorktreeRecycleProgress((prev) => {
                if (prev.taskId !== taskId) return prev;
                return { ...prev, status: "error", error: "等待合并任务超时（请在外部 Git 工具/终端查看状态并处理）" };
              });
              break;
            }
	            await new Promise((r) => setTimeout(r, 250));
	          }

	          // 回收任务结束：允许再次回收（无论成功或失败）
	          try { delete worktreeRecycleRunningTaskIdByProjectIdRef.current[wtPid]; } catch {}

	          const res: any = snapshot?.result;
	          if (!snapshot || !res) {
	            const msg = snapshot?.error || "合并任务未返回结果（请重试或在外部 Git 工具排查）";
	            setWorktreeRecycleProgress((prev) => (prev.taskId === taskId ? { ...prev, open: true, status: "error", error: msg } : prev));
            showGitActionErrorDialog({
              title: t("projects:worktreeRecycleFailed", "合并 worktree 失败") as string,
              message: `${msg}${preCommitHint ? `\n\n${preCommitHint}` : ""}`,
              dir: dlg.repoMainPath || project.winPath,
            });
            return;
          }

          // BASE_WORKTREE_DIRTY：不直接失败结束，弹窗让用户选择（取消/外部工具/继续）
          if (res && res.ok === false && String(res.errorCode || "") === "BASE_WORKTREE_DIRTY" && !autoStashBaseWorktree) {
            setWorktreeRecycleProgress((prev) => (prev.taskId === taskId ? { ...prev, open: false } : prev));
            setBaseWorktreeDirtyDialog({
              open: true,
              repoMainPath: String(res?.details?.repoMainPath || dlg.repoMainPath || project.winPath),
              preCommitHint,
            });
            return;
          }

          // 其它失败：统一走结构化错误码 + i18n 映射（进度弹窗保留以便查看日志）
          if (!(res && res.ok)) {
            const errorCode = String(res?.errorCode || "").trim();
            const details = res?.details || {};
            const repoMainPath = String(details?.repoMainPath || dlg.repoMainPath || project.winPath);
            const dirForDialog = errorCode === "WORKTREE_DIRTY" ? project.winPath : repoMainPath;
            const stashInfo = parseRecycleStashes(details, t);
            const stashLine = stashInfo.stashLine;
            const hasStash = stashInfo.items.length > 0;
            const restoreCmd = stashInfo.restoreCmd;
            const restoreLine = restoreCmd
              ? (t("projects:worktreeRecycleSuggestedRestore", "待目标 worktree 状态正常后，可手动执行：{cmd}", { cmd: restoreCmd }) as string)
              : "";
            const mapped =
              errorCode === "FORK_POINT_UNAVAILABLE"
                ? (t("projects:worktreeRecycleError_FORK_POINT_UNAVAILABLE", "无法自动确定分叉点。请在回收设置中手动指定分叉点，或切换到“完整回收”。") as string)
                : errorCode === "FORK_POINT_INVALID"
                  ? (t("projects:worktreeRecycleError_FORK_POINT_INVALID", "分叉点无效（需为源分支祖先提交）。请手动指定正确的分叉点，或切换到“完整回收”。") as string)
                  : errorCode === "BASE_WORKTREE_IN_PROGRESS"
                ? (t("projects:worktreeRecycleError_BASE_WORKTREE_IN_PROGRESS", "目标 worktree 存在未完成的 Git 操作或冲突文件。请先在外部工具完成/中止当前操作后再重试。") as string)
                : errorCode === "BASE_WORKTREE_LOCKED"
                  ? (t("projects:worktreeRecycleError_BASE_WORKTREE_LOCKED", "仓库当前被锁定（可能存在 index.lock 或其他 Git 进程正在运行）。请关闭占用进程后重试。") as string)
                  : errorCode === "BASE_WORKTREE_STASH_FAILED"
                    ? (t("projects:worktreeRecycleError_BASE_WORKTREE_STASH_FAILED", "自动暂存目标 worktree 失败。请在外部工具检查 Git 状态并手动处理。") as string)
                    : errorCode === "BASE_WORKTREE_DIRTY_AFTER_STASH"
                      ? (t("projects:worktreeRecycleError_BASE_WORKTREE_DIRTY_AFTER_STASH", "已创建 stash，但目标 worktree 仍然不干净（例如子模块/嵌套仓库修改等 stash 无法覆盖的情况）。请在外部工具处理。") as string)
                      : errorCode === "WORKTREE_DIRTY"
                        ? (t("projects:worktreeRecycleError_WORKTREE_DIRTY", "该 worktree 存在未提交修改。请先提交/暂存或取消修改后再回收。") as string)
                        : errorCode === "RECYCLE_FAILED"
                          ? (hasStash
                              ? (t("projects:worktreeRecycleError_RECYCLE_FAILED_STASHED", "回收过程中失败。为避免把目标 worktree 改动叠加到冲突/中断态，未自动恢复 stash。请先在外部工具中处理回收失败原因后再自行恢复。") as string)
                              : (t("projects:worktreeRecycleError_RECYCLE_FAILED", "回收过程中失败。请在外部工具中查看冲突/中断/hook 等原因并处理后再重试。") as string))
	                          : (String(details?.stderr || details?.error || "").trim() || (t("projects:worktreeRecycleFailed", "合并 worktree 失败") as string));

            const message = [mapped, stashLine, restoreLine, preCommitHint ? `\n${preCommitHint}` : ""].filter((x) => String(x || "").trim()).join("\n\n");
            setWorktreeRecycleProgress((prev) => (prev.taskId === taskId ? { ...prev, status: "error", error: mapped } : prev));
	            showGitActionErrorDialog({
	              title: t("projects:worktreeRecycleFailed", "合并 worktree 失败") as string,
	              message,
	              dir: dirForDialog,
	            });
            return;
          }

          // 成功：关闭进度弹窗，进入“是否删除 worktree”步骤
          setWorktreeRecycleProgress((prev) => (prev.taskId === taskId ? { ...prev, open: false } : prev));
		      const squashHint =
		        dlg.mode === "squash"
		          ? (t("projects:worktreeRecycleSquashAfterHint", "提示：你选择的是“提交压缩（squash）”回收。该方式不会把 worktree 分支的提交历史合并到基分支，所以删除分支时 Git 会判定“未合并”，需要强制删除（不会影响已回收的改动）。") as string)
		          : undefined;

          const warningCode = String(res?.warningCode || "").trim();
          const details = res?.details || {};
          const stashInfo = parseRecycleStashes(details, t);
          const stashMsg = stashInfo.stashMsgForWarning;
          const stashSha = stashInfo.stashShaForWarning;
          const restoreCmd = stashInfo.restoreCmd;
          const warningHint =
            warningCode === "BASE_WORKTREE_RESTORE_CONFLICT"
              ? (t("projects:worktreeRecycleWarning_BASE_WORKTREE_RESTORE_CONFLICT", "提示：回收已完成，但目标 worktree 自动恢复发生冲突。请用外部工具解决冲突；stash 仍保留：{msg} {sha}", { msg: stashMsg || "-", sha: stashSha || "" }) as string)
              : warningCode === "BASE_WORKTREE_RESTORE_FAILED"
                ? (t("projects:worktreeRecycleWarning_BASE_WORKTREE_RESTORE_FAILED", "提示：回收已完成，但目标 worktree 自动恢复失败。stash 仍保留：{msg} {sha}\n你可以手动执行：{cmd}", { msg: stashMsg || "-", sha: stashSha || "", cmd: restoreCmd || (stashSha ? `git stash apply --index ${stashSha}` : "") }) as string)
                : warningCode === "BASE_WORKTREE_STASH_DROP_FAILED"
                  ? (t("projects:worktreeRecycleWarning_BASE_WORKTREE_STASH_DROP_FAILED", "提示：回收已完成且已尝试恢复，但自动清理 stash 失败。你可以稍后手动删除该 stash：{sha}", { sha: stashSha || "" }) as string)
                  : undefined;

          const hint = [preCommitHint, squashHint, warningHint].filter(Boolean).join("\n") || undefined;
          setWorktreePostRecycleDialog({ open: true, projectId: project.id, hint });
		    } catch (e: any) {
			      const preCommitHint = preCommitted
		          ? `\n\n提示：合并前检测到未提交修改，已在分支 ${wtBranch} 自动提交一次（${summarizeForCommitMessage(preCommitMessage, 96)}）。`
		          : "";
		      setWorktreeRecycleDialog((prev) => ({ ...prev, running: false, error: String(e?.message || e) }));
          setWorktreeRecycleProgress((prev) => (prev.taskId && prev.taskId === recycleTaskId ? { ...prev, status: "error", error: String(e?.message || e) } : prev));
			      showGitActionErrorDialog({
			        title: t("projects:worktreeRecycleFailed", "合并 worktree 失败") as string,
			        message: `${String(e?.message || e)}${preCommitHint}`,
			        dir: dlg.repoMainPath || project.winPath,
			      });
		    }
		  }, [confirmWorktreeRecycleByTerminalAgents, showGitActionErrorDialog, t, worktreeRecycleDialog]);

  /**
   * 打开“删除 worktree / 重置到目标分支”对话框。
   */
		  const openWorktreeDeleteDialog = useCallback(async (project: Project, afterRecycle?: boolean, action?: "delete" | "reset", afterRecycleHint?: string) => {
		    const pid = String(project?.id || "").trim();
		    if (!pid) return;

		    // 回收进行中：禁止删除（避免与回收流程并发导致状态不一致）
		    const runningRecycleTaskId = String(worktreeRecycleRunningTaskIdByProjectIdRef.current[pid] || "").trim();
		    if (runningRecycleTaskId) {
		      setNoticeDialog({
		        open: true,
		        title: t("projects:worktreeDeleteTitle", "删除 worktree") as string,
		        message: t(
		          "projects:worktreeDeleteBlockedByRecycling",
		          "该 worktree 正在回收中，暂不可删除。你可以点击“回收”查看进度。"
		        ) as string,
		      });
		      setWorktreeRecycleProgress((prev) => {
		        if (prev.taskId === runningRecycleTaskId) return { ...prev, open: true, projectId: pid };
		        return { open: true, projectId: pid, taskId: runningRecycleTaskId, status: "running", log: "", logOffset: 0, updatedAt: 0, error: undefined };
		      });
		      return;
		    }
		    if (!(await confirmWorktreeDeleteAndResetByTerminalAgents(project))) return;
		    if (worktreeDeleteInFlightByProjectIdRef.current[pid]) {
		      setNoticeDialog({
		        open: true,
	        title: t("projects:worktreeDeleteTitle", "删除 worktree") as string,
	        message: t("projects:worktreeDeleteInProgress", "该 worktree 正在删除中，请勿重复操作。") as string,
	      });
	      return;
	    }
	    const prefsKey = resolveWorktreeDeletePrefsKey(project);
	    const persisted = prefsKey ? loadWorktreeDeletePrefs(prefsKey) : null;
	    const rememberedAction: "delete" | "reset" = persisted?.preferResetToMain ? "reset" : "delete";
	    const nextAction: "delete" | "reset" = action === "reset" ? "reset" : action === "delete" ? "delete" : rememberedAction;
	    if (prefsKey) saveWorktreeDeletePrefs(prefsKey, { preferResetToMain: nextAction === "reset" });
	    setWorktreeDeleteDialog({
	      open: true,
	      projectId: pid,
	      prefsKey: prefsKey || undefined,
	      action: nextAction,
	      afterRecycle: !!afterRecycle,
	      afterRecycleHint: afterRecycleHint || undefined,
	      branches: [],
	      resetTargetBranch: "",
	      loadingBranches: true,
	      branchLoadError: undefined,
	      running: false,
	      needsForceRemoveWorktree: false,
	      needsForceDeleteBranch: false,
	      needsForceResetWorktree: false,
	      progress: undefined,
	      error: undefined,
	    });
	    void loadWorktreeDeleteBranches(project);
	  }, [confirmWorktreeDeleteAndResetByTerminalAgents, loadWorktreeDeleteBranches, resolveWorktreeDeletePrefsKey, t]);

  /**
   * 关闭“删除 worktree / 重置到目标分支”对话框。
   */
		  const closeWorktreeDeleteDialog = useCallback(() => {
		    setWorktreeDeleteDialog((prev) => ({
		      ...prev,
		      open: false,
		      prefsKey: undefined,
		      action: "delete",
		      afterRecycleHint: undefined,
		      branches: [],
		      resetTargetBranch: "",
		      loadingBranches: false,
		      branchLoadError: undefined,
	      running: false,
	      needsForceRemoveWorktree: false,
	      needsForceDeleteBranch: false,
	      needsForceResetWorktree: false,
	      progress: undefined,
	      error: undefined,
	    }));
	  }, []);

  /**
   * 执行“删除 worktree / 重置到目标分支”。
   * - 删除：worktree remove + 删除专用分支；必要时二次强确认。
   * - 重置：保持目录不删除，将该子 worktree 强制更新到所选目标分支并恢复为干净状态；必要时二次强确认。
   */
		  const submitWorktreeDelete = useCallback(async (opts?: { forceRemoveWorktree?: boolean; forceDeleteBranch?: boolean; forceResetWorktree?: boolean }) => {
		    const dlg = worktreeDeleteDialog;
		    if (!dlg.open || dlg.running) return;
		    const project = projectsRef.current.find((x) => x.id === dlg.projectId) || null;
		    if (!project) return;

	    // 回收进行中：禁止删除（避免与回收流程并发导致状态不一致）
	    const pid = String(project.id || "").trim();
		    const runningRecycleTaskId = String(worktreeRecycleRunningTaskIdByProjectIdRef.current[pid] || "").trim();
		    if (runningRecycleTaskId) {
		      setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, running: false, error: t("projects:worktreeDeleteBlockedByRecycling", "该 worktree 正在合并中，暂不可删除。你可以点击“合并”查看进度。") as string } : prev));
		      setWorktreeRecycleProgress((prev) => {
		        if (prev.taskId === runningRecycleTaskId) return { ...prev, open: true, projectId: pid };
		        return { open: true, projectId: pid, taskId: runningRecycleTaskId, status: "running", log: "", logOffset: 0, updatedAt: 0, error: undefined };
		      });
	      return;
	    }
	    // 防重复：即使用户关闭弹窗后再次打开，也不允许重复触发同一 worktree 的删除
	    if (worktreeDeleteInFlightByProjectIdRef.current[String(project.id || "").trim()]) {
      setNoticeDialog({
        open: true,
        title: t("projects:worktreeDeleteTitle", "删除 worktree") as string,
        message: t("projects:worktreeDeleteInProgress", "该 worktree 正在删除中，请勿重复操作。") as string,
      });
      return;
    }

    setWorktreeDeleteInFlight(project.id, true);

    setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? {
      ...prev,
      running: true,
      progress: dlg.action === "reset"
        ? (t("projects:worktreeResetProgressResetting", "正在重置到目标分支…") as string)
        : (t("projects:worktreeDeleteProgressRemoving", "正在移除 worktree…") as string),
      error: undefined,
    } : prev));
    try {
      if (dlg.action === "reset") {
        const targetRef = String(dlg.resetTargetBranch || "").trim();
        if (!targetRef) {
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, running: false, error: t("projects:worktreeDeleteResetBranchRequired", "请选择要重置到的目标分支。") as string } : prev));
          return;
        }
        const res: any = await (window as any).host?.gitWorktree?.reset?.({
          worktreePath: project.winPath,
          targetRef,
          force: opts?.forceResetWorktree === true,
        });
        if (res && res.ok) {
          const owner = resolveWorktreePostSetupOwnerProject(project);
          const postSetup = normalizeWorktreePostSetupConfig((owner as any)?.worktreePostSetup);
          if (owner?.winPath && postSetup.applyAfterReset !== false && hasWorktreePostSetupActions(postSetup)) {
            setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? {
              ...prev,
              progress: t("projects:worktreeResetProgressPostSetup", "正在重新应用保留项与初始化设置…") as string,
            } : prev));
            const postRes: any = await (window as any).host?.gitWorktree?.applyPostSetup?.({
              sourceDir: owner.winPath,
              targetDir: project.winPath,
              config: postSetup,
            });
            const warnings = [
              ...(Array.isArray(postRes?.warnings) ? postRes.warnings.map((item: any) => String(item || "").trim()).filter(Boolean) : []),
              ...(postRes && postRes.ok ? [] : [String(postRes?.error || "").trim()].filter(Boolean)),
            ];
            if (warnings.length > 0) {
              setNoticeDialog({
                open: true,
                title: t("projects:worktreePostSetupWarningTitle", "保留项应用存在警告") as string,
                message: warnings.slice(0, 8).join("\n"),
              });
            }
          }
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? {
            ...prev,
            progress: t("projects:worktreeResetProgressRefreshing", "正在刷新项目状态…") as string,
          } : prev));
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, open: false, running: false } : prev));
          void refreshGitInfoForProjectIds([project.id]);
          return;
        }
        if (res?.needsForce) {
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, running: false, progress: undefined, needsForceResetWorktree: true, error: String(res?.error || "") } : prev));
          return;
        }
        throw new Error(res?.error || "reset failed");
      } else {
        const res: any = await (window as any).host?.gitWorktree?.remove?.({
          worktreePath: project.winPath,
          deleteBranch: true,
          forceRemoveWorktree: opts?.forceRemoveWorktree === true,
          forceDeleteBranch: opts?.forceDeleteBranch === true,
        });
        if (res && res.ok) {
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? {
            ...prev,
            progress: t("projects:worktreeDeleteProgressRefreshing", "正在刷新项目状态…") as string,
          } : prev));
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, open: false, running: false } : prev));
          void refreshGitInfoForProjectIds([project.id]);
          try {
            const exists: any = await (window as any).host?.utils?.pathExists?.(project.winPath, true);
            if (exists && exists.ok && exists.exists) {
              showGitActionErrorDialog({
                title: t("projects:worktreeDeleteManualCleanupTitle", "目录未能自动清理") as string,
                hint: t("projects:worktreeDeleteManualCleanupHint", "通常是文件被其他进程占用；worktree 解绑已完成，请关闭占用后手动删除。") as string,
                message: (t("projects:worktreeDeleteManualCleanupDesc", "已完成 worktree 解绑并删除分支，但目录仍存在：\n{path}\n通常是文件被占用导致无法自动清理。请关闭占用后手动删除。", { path: project.winPath }) as string),
                dir: project.winPath,
              });
            }
          } catch {}
          return;
        }
        if (res?.needsForceRemoveWorktree) {
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid
            ? {
              ...prev,
              running: false,
              progress: undefined,
              needsForceRemoveWorktree: true,
              needsForceDeleteBranch: res?.needsForceDeleteBranch === true || prev.needsForceDeleteBranch === true,
              error: undefined,
            }
            : prev));
          return;
        }
        if (res?.needsForceDeleteBranch) {
          setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid
            ? {
              ...prev,
              running: false,
              progress: undefined,
              needsForceRemoveWorktree: res?.needsForceRemoveWorktree === true || prev.needsForceRemoveWorktree === true,
              needsForceDeleteBranch: true,
              error: undefined,
            }
            : prev));
          return;
        }
        throw new Error(res?.error || "delete failed");
      }
    } catch (e: any) {
      setWorktreeDeleteDialog((prev) => (prev.open && prev.projectId === pid ? { ...prev, running: false, progress: undefined, error: String(e?.message || e) } : prev));
      showGitActionErrorDialog({
        title: dlg.action === "reset" ? (t("projects:worktreeResetFailed", "重置失败") as string) : (t("projects:worktreeDeleteFailed", "删除 worktree 失败") as string),
        message: String(e?.message || e),
        dir: project.winPath,
      });
    } finally {
      setWorktreeDeleteInFlight(project.id, false);
    }
  }, [refreshGitInfoForProjectIds, resolveWorktreePostSetupOwnerProject, setWorktreeDeleteInFlight, showGitActionErrorDialog, t, worktreeDeleteDialog]);

	  /**
	   * 若当前项目满足“worktree 自动提交”条件，则将一次自动提交加入队列（同一项目串行执行，避免 git lock 冲突）。
	   */
	  const enqueueAutoCommit = useCallback((projectId: string, source: "user" | "agent", text: string) => {
	    if (!gitWorktreeAutoCommitEnabled) return;
	    const pid = String(projectId || "").trim();
	    if (!pid) return;
	    const project = projectsRef.current.find((x) => x.id === pid) || null;
	    if (!project?.winPath) return;
	    // 关键修复：不要依赖前端的 git 状态缓存是否已刷新（新建 worktree 后第一轮可能尚未写入 gitInfoByProjectId）。
	    // 是否为“非主 worktree 根目录”的最终判定交由主进程完成，避免首次对话漏触发导致“第二次对话才提交”的体验问题。

	    const message = buildAutoCommitMessage(source, text);
	    if (!message.trim()) return;

	    const key = pid;
	    const prev = autoCommitQueueByProjectIdRef.current[key] || Promise.resolve();
	    autoCommitQueueByProjectIdRef.current[key] = prev
	      .catch(() => {})
	      .then(async () => {
	        try {
	          const res: any = await (window as any).host?.gitWorktree?.autoCommit?.({ worktreePath: project.winPath, message });
	          if (res && res.ok) return;
	          throw new Error(res?.error || "autoCommit failed");
	        } catch (e: any) {
	          showGitActionErrorDialog({
	            title: t("projects:autoCommitFailedTitle", "自动提交失败") as string,
	            message: String(e?.message || e),
	            dir: project.winPath,
	          });
	        }
	      });
	  }, [gitWorktreeAutoCommitEnabled, showGitActionErrorDialog, t]);

  /**
   * 移除项目的“自定义 Provider 目录记录”。
   * - 若该项目仅由目录记录产生，则会从项目列表中移除（等同于“删除该项目条目”）。
   * - 若该项目已存在内置会话，则仅清空目录记录，项目仍保留。
   */
  const removeProjectDirRecord = useCallback(async (target: Project | null) => {
    const project = target;
    if (!project) return;
    // 优先关闭菜单，避免重复触发或遮挡提示
    setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
    try {
      const res: any = await window.host.projects.removeDirRecord({ id: project.id });
      if (res && res.ok && res.removed) {
        if (res.project) upsertProjectInList(res.project as Project);
        else removeProjectFromUIList(project);
      }
    } catch {}
  }, [removeProjectFromUIList, upsertProjectInList]);

  /**
   * 扫描项目目录下存在的项目级规则文件（AGENTS/CLAUDE/GEMINI）。
   */
  const scanProjectRuleEntries = useCallback(async (project: Project | null): Promise<ProjectRuleMenuEntry[]> => {
    const root = String(project?.winPath || "").trim();
    if (!root) return [];
    const out: ProjectRuleMenuEntry[] = [];
    for (const providerId of BUILT_IN_RULE_PROVIDER_IDS) {
      const filePath = getProjectRuleFilePath(providerId, root);
      let exists = false;
      try {
        const stat = await window.host.utils.pathExists(filePath);
        exists = !!(stat && stat.ok && stat.exists && stat.isFile);
      } catch {}
      if (!exists) continue;
      out.push({
        providerId,
        fileName: getProviderRuleFileName(providerId),
        filePath,
      });
    }
    return out;
  }, []);

  /**
   * 打开项目右键菜单，并异步加载“项目级规则文件”可编辑入口。
   */
  const openProjectContextMenu = useCallback((project: Project, x: number, y: number) => {
    setProjectCtxMenu({ show: true, x, y, project });
    setProjectCtxRuleEntries([]);
    const scanSeq = projectCtxRuleScanSeqRef.current + 1;
    projectCtxRuleScanSeqRef.current = scanSeq;
    void (async () => {
      const entries = await scanProjectRuleEntries(project);
      if (projectCtxRuleScanSeqRef.current !== scanSeq) return;
      setProjectCtxRuleEntries(entries);
    })();
  }, [scanProjectRuleEntries]);

  /**
   * 打开项目级规则文件进行编辑（系统默认编辑器）。
   */
  const editProjectRuleFile = useCallback(async (filePath: string) => {
    const target = String(filePath || "").trim();
    if (!target) return;
    try {
      const res: any = await window.host.utils.openPath(target);
      if (!(res && res.ok)) throw new Error(res?.error || "failed");
    } catch {
      alert(String(t("common:files.cannotOpenPath")));
    } finally {
      setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
    }
  }, [t]);

  /**
   * 打开历史记录“删除到回收站”确认弹窗（用于悬停快捷键 Delete/Del）。
   */
  const openHistoryDeleteConfirm = useCallback(async (item: HistorySession | null, groupKey: string | null) => {
    if (!item) return;
    setHistoryCtxMenu((m) => ({ ...m, show: false }));
    const shouldPlan = item.providerId === "codex"
      && !!item.filePath
      && (item.codexRelationship?.kind === "main" || item.codexRelationship?.kind === "subagent");
    setConfirmDelete({ open: true, item, groupKey, deleting: false, deletingMode: null, planning: shouldPlan, relationCheckFailed: false, plan: null });
    if (!shouldPlan || !item.filePath) return;
    try {
      const response = await window.host.history.getCodexRelationPlan({ filePath: item.filePath });
      const plan = response?.ok && response.plan?.supported ? response.plan : null;
      setConfirmDelete((current) => {
        if (!current.open || current.item?.filePath !== item.filePath) return current;
        return { ...current, planning: false, relationCheckFailed: !plan, plan };
      });
    } catch {
      setConfirmDelete((current) => {
        if (!current.open || current.item?.filePath !== item.filePath) return current;
        return { ...current, planning: false, relationCheckFailed: true, plan: null };
      });
    }
  }, []);

  /**
   * 根据主进程返回的真实删除结果更新列表、缓存与当前选中会话。
   */
  const applyDeletedHistoryResults = useCallback((
    results: Array<{ filePath: string; ok: boolean }>,
    fallbackItem: HistorySession,
    groupKey: string,
  ) => {
    const deletedPathKeys = new Set(
      results
        .filter((result) => result.ok)
        .map((result) => String(result.filePath || "").replace(/\\/g, "/").toLowerCase())
        .filter(Boolean),
    );
    if (deletedPathKeys.size === 0) return;
    /** 统一判断批量删除返回的文件路径。 */
    const wasDeleted = (session: HistorySession) => deletedPathKeys.has(String(session.filePath || "").replace(/\\/g, "/").toLowerCase());
    removeHistorySearchSessions(wasDeleted);
    setHistorySessions((current) => {
      const list = current.filter((session) => !wasDeleted(session));
      const projectKey = historyScopeDescriptor.cacheKey;
      if (projectKey) {
        setHistoryCache(projectKey, { ...historyBrowsePageRef.current, sessions: list });
      }
      const selectedWasDeleted = current.some((session) => session.id === selectedHistoryId && wasDeleted(session));
      if (selectedWasDeleted || selectedHistoryId === fallbackItem.id && !list.some((session) => session.id === fallbackItem.id)) {
        const nowRef = new Date();
        const keyOf = (session?: HistorySession) => historyTimelineGroupKey(session, nowRef);
        const restInGroup = list
          .filter((session) => keyOf(session) === groupKey)
          .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
        if (restInGroup.length > 0) {
          setSelectedHistoryId(restInGroup[0].id);
        } else {
          const firstKey = Array.from(new Set(list.map((session) => keyOf(session))))[0] || null;
          setSelectedHistoryDir(firstKey);
          const firstInGroup = firstKey
            ? list.filter((session) => keyOf(session) === firstKey)
              .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())[0]
            : undefined;
          setSelectedHistoryId(firstInGroup?.id || null);
        }
        setCenterMode('history');
      }
      return list;
    });
  }, [historyScopeDescriptor.cacheKey, removeHistorySearchSessions, selectedHistoryId, setHistoryCache]);

  /**
   * 执行普通单会话删除或带版本复核的 Codex 关联删除。
   */
  const executeHistoryDelete = useCallback(async (mode: "current" | "tree") => {
    const item = confirmDelete.item;
    const plan = confirmDelete.plan;
    if (!item?.filePath) {
      setConfirmDelete((current) => ({ ...current, open: false }));
      return;
    }
    const fallbackKey = historyTimelineGroupKey(item, new Date());
    const groupKey = confirmDelete.groupKey || fallbackKey;
    setConfirmDelete((current) => ({ ...current, deleting: true, deletingMode: mode }));
    try {
      const response = plan?.version
        ? await window.host.history.deleteCodexRelation({ filePath: item.filePath, version: plan.version, mode })
        : await window.host.history.trash({ filePath: item.filePath });
      if (!response?.ok) {
        const code = 'code' in response ? response.code : undefined;
        const message = code === "stale_plan"
          ? t('history:relationPlanChanged')
          : code === "external_references"
            ? t('history:externalReferenceBlocked')
            : t('history:cannotDelete', { error: response && 'error' in response ? response.error || 'unknown' : 'unknown' });
        alert(String(message));
        return;
      }
      const results = 'results' in response && Array.isArray(response.results)
        ? response.results
        : [{ filePath: item.filePath, ok: true }];
      applyDeletedHistoryResults(results, item, groupKey);
      const failedCount = results.filter((result) => !result.ok).length;
      if (failedCount > 0) alert(String(t('history:relationPartialFailure', { count: failedCount })));
    } catch (error: any) {
      alert(String(t('history:deleteFailed', { error: String(error) })));
    } finally {
      setConfirmDelete({ open: false, item: null, groupKey: null, deleting: false, deletingMode: null, planning: false, relationCheckFailed: false, plan: null });
      try { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
      try { document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true } as any)); } catch {}
    }
  }, [applyDeletedHistoryResults, confirmDelete.groupKey, confirmDelete.item, confirmDelete.plan, t]);

  /**
   * 判断当前是否存在打开的应用内 Dialog（用于避免悬停快捷键在弹窗期间误触）。
   */
  const hasAnyOpenDialog = useCallback((): boolean => {
    try {
      if (typeof document === "undefined") return false;
      return !!document.querySelector('[data-cf-dialog-content="true"]');
    } catch {
      return false;
    }
  }, []);

  /**
   * 判断键盘事件是否应忽略悬停快捷键（IME/组合键/弹窗打开/指定输入区域等）。
   */
  const shouldIgnoreHoverShortcutEvent = useCallback((event: KeyboardEvent): boolean => {
    if (!event) return true;
    if (event.defaultPrevented) return true;
    if ((event as any).isComposing) return true;
    if (event.repeat) return true;
    if (event.ctrlKey || event.metaKey || event.altKey) return true;
    if (hasAnyOpenDialog()) return true;
    try {
      const el = event.target as any;
      if (el && typeof el.closest === "function" && el.closest('[data-cf-hover-shortcuts-ignore="true"]')) return true;
    } catch {}
    return false;
  }, [hasAnyOpenDialog]);

  useEffect(() => {
    /**
     * 悬停快捷键处理器。
     * - 项目列表：H=隐藏/取消隐藏；D=删除 worktree 或移除目录记录
     * - 历史列表：Delete/Del=删除历史对话（删除到回收站）；F=收藏/取消收藏
     */
    const handler = (event: KeyboardEvent) => {
      const k = String(event?.key || "");
      const code = String((event as any)?.code || "");
      const key = k.toLowerCase();
      const isHistoryDeleteKey = key === "delete" || code === "Delete";
      // 长按不重复切换，避免收藏状态来回闪烁。
      const isHistoryFavoriteKey = key === "f" && !event.repeat;
      if (!isHistoryDeleteKey && !isHistoryFavoriteKey && key !== "h" && key !== "d") return;
      if (shouldIgnoreHoverShortcutEvent(event)) return;

      // 历史项优先：Delete/Del = 删除历史对话（删除到回收站）；F = 收藏/取消收藏
      if (isHistoryDeleteKey || isHistoryFavoriteKey) {
        try {
          const hoverEl = document.querySelector('[data-cf-history-row-id]:hover') as HTMLElement | null;
          if (hoverEl) {
            const hoverId = String(hoverEl.getAttribute("data-cf-history-row-id") || "").trim();
            const hoverGroupKey = String(hoverEl.getAttribute("data-cf-history-group-key") || "").trim();
            if (hoverId && hoverGroupKey) {
              const cached = hoveredHistoryShortcutRef.current;
              const item =
                cached && cached.item && cached.item.id === hoverId && cached.groupKey === hoverGroupKey
                  ? cached.item
                  : (historySessionsRef.current.find((s) => s.id === hoverId) || null);
              if (item) {
                event.preventDefault();
                if (isHistoryFavoriteKey) {
                  void toggleHistoryFavorite(item);
                  return;
                }
                openHistoryDeleteConfirm(item, hoverGroupKey);
                hoveredHistoryShortcutRef.current = null;
                return;
              }
            }
          }
        } catch {}
        if (isHistoryFavoriteKey) return;
      }

      // 项目列表：H = 隐藏/取消隐藏；D = 删除（worktree 删除 或 移除目录记录）
      try {
        const hoverEl = document.querySelector('[data-cf-project-row-id]:hover') as HTMLElement | null;
        if (!hoverEl) return;
        const hoverId = String(hoverEl.getAttribute("data-cf-project-row-id") || "").trim();
        if (!hoverId) return;

        const cached = hoveredProjectShortcutRef.current;
        const project =
          cached && cached.project && cached.project.id === hoverId
            ? cached.project
            : (projectsRef.current.find((p) => p.id === hoverId) || null);
        if (!project) return;

        const isHidden = cached && cached.project && cached.project.id === hoverId ? cached.isHidden : hiddenProjectIdSet.has(project.id);
        const canRemoveDirRecord =
          cached && cached.project && cached.project.id === hoverId
            ? cached.canRemoveDirRecord
            : !!(project.dirRecord && project.dirRecord.kind === "custom_provider" && project.hasBuiltInSessions !== true);
        const canDeleteWorktree =
          cached && cached.project && cached.project.id === hoverId
            ? cached.canDeleteWorktree
            : (() => {
                const git = gitInfoByProjectId[project.id];
                const isWorktreeNode = !!git?.isWorktree && !!git?.isRepoRoot;
                const isMainWorktree =
                  isWorktreeNode &&
                  !!git?.mainWorktree &&
                  toDirKeyForCache(String(git.mainWorktree || "")) === toDirKeyForCache(String(git.dir || ""));
                return isWorktreeNode && !isMainWorktree;
              })();

        if (key === "h") {
          event.preventDefault();
          if (isHidden) unhideProject(project);
          else setHideProjectConfirm({ open: true, project });
          hoveredProjectShortcutRef.current = null;
          return;
        }

        // Delete/Del：在未命中历史项时，退化为项目列表删除快捷键（等同于 D）
        if (key === "d" || isHistoryDeleteKey) {
          if (canDeleteWorktree) {
            event.preventDefault();
            void openWorktreeDeleteDialog(project, false);
            hoveredProjectShortcutRef.current = null;
            return;
          }
          if (canRemoveDirRecord) {
            event.preventDefault();
            void removeProjectDirRecord(project);
            hoveredProjectShortcutRef.current = null;
            return;
          }
        }
      } catch {}
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [gitInfoByProjectId, hiddenProjectIdSet, openHistoryDeleteConfirm, openWorktreeDeleteDialog, removeProjectDirRecord, shouldIgnoreHoverShortcutEvent, toggleHistoryFavorite, unhideProject]);

  // ---------- Renderers ----------

  const Sidebar = (
    <div className="flex h-full min-h-0 min-w-0 flex-col border-r bg-white/50 dark:border-slate-800 dark:bg-slate-900/40">
	      <div className="flex items-center gap-2 px-3 py-3">
	        <DropdownMenu>
	          <DropdownMenuTrigger>
	            <button className="flex items-center gap-2 cursor-pointer select-none" title={t("settings:terminalMode.label") as string}>
	              <Badge variant="secondary" className="gap-2">
	                <PlugZap className="h-4 w-4" /> {toShellLabel(terminalMode)} <StatusDot ok={true} /> <ChevronDown className="h-3.5 w-3.5 opacity-70" />
	              </Badge>
	              {terminalMode === "wsl" ? (
	                <span className="text-xs text-slate-500">{wslDistro}</span>
	              ) : null}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel className="text-xs text-slate-500">
              {t("settings:terminalMode.label")}
            </DropdownMenuLabel>
            <DropdownMenuItem
              className="flex items-center justify-between gap-2"
              onClick={async () => {
                const nextEnv: Required<ProviderEnv> = { ...getProviderEnv(activeProviderId), terminal: "wsl" };
                await selectActiveProviderEnv(nextEnv);
              }}
            >
              <span>{t("settings:terminalMode.wsl")}</span>
              {terminalMode === "wsl" ? <Check className="h-4 w-4 text-slate-600" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              className="flex items-center justify-between gap-2"
              onClick={async () => {
                const nextEnv: Required<ProviderEnv> = { ...getProviderEnv(activeProviderId), terminal: "windows" };
                await selectActiveProviderEnv(nextEnv);
              }}
            >
              <span>{t("settings:terminalMode.windows")}</span>
              {terminalMode === "windows" ? <Check className="h-4 w-4 text-slate-600" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              className="flex items-center justify-between gap-2"
              onClick={async () => {
                const nextEnv: Required<ProviderEnv> = { ...getProviderEnv(activeProviderId), terminal: "pwsh" };
                await selectActiveProviderEnv(nextEnv);
              }}
            >
              <span>{t("settings:terminalMode.pwsh")}</span>
              {terminalMode === "pwsh" ? <Check className="h-4 w-4 text-slate-600" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              className="flex items-center justify-between gap-2"
              onClick={async () => {
                const nextEnv: Required<ProviderEnv> = { ...getProviderEnv(activeProviderId), terminal: "cmd" };
                await selectActiveProviderEnv(nextEnv);
              }}
            >
              <span>{t("settings:terminalMode.cmd")}</span>
              {terminalMode === "cmd" ? <Check className="h-4 w-4 text-slate-600" /> : null}
            </DropdownMenuItem>

            {terminalMode === "wsl" ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-slate-500">{t("settings:wslDistro")}</DropdownMenuLabel>
                {(availableDistros.length > 0 ? availableDistros : [wslDistro]).map((name) => (
                  <DropdownMenuItem
                    key={name}
                    className="flex items-center justify-between gap-2"
                    onClick={async () => {
                      const nextEnv: Required<ProviderEnv> = { ...getProviderEnv(activeProviderId), distro: name };
                      await selectActiveProviderEnv(nextEnv);
                    }}
                  >
                    <span className="truncate">{name}</span>
                    {wslDistro === name ? <Check className="h-4 w-4 text-slate-600" /> : null}
                  </DropdownMenuItem>
                ))}
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="px-3 pb-2">
        <div className="flex items-center gap-2">
          <Input
            placeholder={t('projects:searchPlaceholder') as string}
            value={query}
            onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setQuery((e.target as any).value)}
            className="h-9"
            data-cf-hover-shortcuts-ignore="true"
          />
          <DropdownMenu>
            <DropdownMenuTrigger>
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7 shrink-0"
            title={t('projects:sortTitle', { label: projectSortLabel }) as string}
              >
                <ArrowDownAZ className="h-3.5 w-3.5 text-slate-600" />
                <span className="sr-only">{t('projects:sortLabel') as string}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs text-slate-500">{t('projects:sortLabel')}</DropdownMenuLabel>
              <DropdownMenuItem
                className="flex items-center justify-between gap-2"
                onClick={() => handleProjectSortChange("recent")}
              >
                <span>{t('projects:sortRecent')}</span>
                {projectSort === "recent" ? <Check className="h-4 w-4 text-slate-600" /> : null}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="flex items-center justify-between gap-2"
                onClick={() => handleProjectSortChange("name")}
              >
                <span>{t('projects:sortName')}</span>
                {projectSort === "name" ? <Check className="h-4 w-4 text-slate-600" /> : null}
              </DropdownMenuItem>

            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            size="icon"
            variant="ghost"
            className="h-7 w-7 shrink-0"
            onClick={() => setShowHiddenProjects((prev) => !prev)}
            title={(showHiddenProjects ? t('projects:hideHiddenProjects') : t('projects:showHiddenProjects')) as string}
          >
            {showHiddenProjects ? <Eye className="h-3.5 w-3.5 text-slate-600" /> : <EyeOff className="h-3.5 w-3.5 text-slate-600" />}
            <span className="sr-only">{(showHiddenProjects ? t('projects:hideHiddenProjects') : t('projects:showHiddenProjects')) as string}</span>
          </Button>
          {/* 统一入口：打开项目并自动创建控制台 */}
          <Button
            size="icon"
            variant="secondary"
            className="h-9 w-9 shrink-0"
            onClick={() => openProjectPicker()}
            title={t('projects:openProject') as string}
          >
            <FolderOpen className="h-4 w-4" />
            <span className="sr-only">{t('projects:openProject') as string}</span>
          </Button>
        </div>
      </div>
      <ScrollArea className="cf-project-list-scroll flex-1 min-h-0 pl-2 pr-[5px] pb-6">
        <div
          className="space-y-1 relative"
          onDragOver={(e) => {
            if (!dirDrag?.draggingId) return;
            // 若目标在行内，则由行自身处理，避免 root-end 覆盖 before/after/asChild 的落点判断
            try {
              const el = e.target as any;
              if (el && typeof el.closest === "function" && el.closest("[data-dir-row]")) return;
            } catch {}
            e.preventDefault();
            try { e.dataTransfer.dropEffect = "move"; } catch {}
            // 落到空白区域：视为移动到根级末尾
            if (!dirDrag.overId || dirDrag.position !== "root-end") {
              setDirDrag((prev) => prev ? { ...prev, overId: "", position: "root-end" } : null);
            }
          }}
          onDrop={(e) => {
            const src = dirDrag?.draggingId;
            if (!src) return;
            try {
              const el = e.target as any;
              if (el && typeof el.closest === "function" && el.closest("[data-dir-row]")) return;
            } catch {}
            e.preventDefault();
            applyDirDrop(src, null, "root-end");
            setDirDrag(null);
          }}
        >
          {dirDrag?.draggingId && dirDrag.position === "root-end" && !dirDrag.overId ? (
            <div className="pointer-events-none absolute left-3 right-3 -bottom-1 h-[2px] rounded-full bg-[var(--cf-accent)]/60" />
          ) : null}
          {(query.trim() ? filtered.map((p) => ({ project: p, depth: 0 as const })) : dirTreeRows).map((row) => {
            const p = row.project;
            const depth = row.depth;
            const tabsInProject = tabsByProject[p.id] || [];
            const ownLiveCount = tabsInProject.filter((tab) => !!ptyAlive[tab.id]).length;
            const ownPendingCount = pendingByProject[p.id] ?? 0;
            const ownWorkingCount = workingByProject[p.id] ?? 0;
            const hasChildren = depth === 0 && hasDirChildren(p.id);
            const expanded = hasChildren && dirTreeStore.expandedById[p.id] !== false;

            let childLiveCount = 0;
            let childPendingCount = 0;
            let childWorkingCount = 0;
            if (depth === 0 && !expanded) {
              const childIds = dirTreeStore.childOrderByParent[p.id] || [];
              for (const childId of childIds) {
                const childTabs = tabsByProject[childId] || [];
                childLiveCount += childTabs.filter((tab) => !!ptyAlive[tab.id]).length;
                childPendingCount += pendingByProject[childId] ?? 0;
                childWorkingCount += workingByProject[childId] ?? 0;
              }
            }
            const hasPendingChild = childPendingCount > 0;
            const hasActiveChild = childLiveCount > 0 || hasPendingChild;
            const liveCount = ownLiveCount;
            const pendingCount = ownPendingCount;
            const hasWorkingTab = liveCount > 0 && ownWorkingCount > 0;
            const hasGitTab = tabsInProject.some((tab) => tab.kind === "git");
            const hasWorkingChild = childWorkingCount > 0;
            const isHidden = hiddenProjectIdSet.has(p.id);
            const git = gitInfoByProjectId[p.id];
            const exists = git ? git.exists && git.isDirectory : true;
            const isRepoRoot = !!git?.isRepoRoot;
            const branchFull = git?.branch || "";
            const isDetached = !!git?.detached;
            const branch = formatBranchLabel(branchFull);
            const isMainWorktree = !!git?.isWorktree && !!git?.mainWorktree && toDirKeyForCache(git.mainWorktree) === toDirKeyForCache(git.dir);
            const isWorktreeNode = !!git?.isWorktree && !!git?.isRepoRoot;
            const isSecondaryWorktree = isWorktreeNode && !isMainWorktree;
            const selected = p.id === selectedProjectId;
            const canOperateOnDir = exists;
            const canDrag = !query.trim();
            const isEditingDirLabel = dirLabelDialog.open && dirLabelDialog.projectId === p.id;
            const canInitGitRepo = canOperateOnDir && !!git && !git.isInsideWorkTree;
            const isGitRepoInitRunning = !!gitRepoInitRunningByProjectId[p.id];
            const canRemoveDirRecord = !!(p.dirRecord && p.dirRecord.kind === "custom_provider" && p.hasBuiltInSessions !== true);

            const rowClass = `group relative flex items-center justify-between rounded-lg transition cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 ${isHidden ? "opacity-60" : ""} ${selected ? "bg-slate-100 dark:bg-slate-800/80 dark:text-slate-100" : ""}`;
            const rowPadding = depth === 1 ? "pl-1 pr-2" : "pl-[1px] pr-[7px]";

            return (
              <div
                key={p.id}
                data-dir-row="1"
                data-cf-project-row-id={p.id}
                className={`${rowClass} ${rowPadding} h-14`}
                onMouseEnter={() => {
                  hoveredProjectShortcutRef.current = { project: p, isHidden, canRemoveDirRecord, canDeleteWorktree: isSecondaryWorktree };
                }}
                onMouseLeave={() => {
                  const cur = hoveredProjectShortcutRef.current;
                  if (cur?.project?.id === p.id) hoveredProjectShortcutRef.current = null;
                }}
                onClick={() => {
                  // 项目独立记住控制台/历史状态，切换时恢复上次视图。
                  suppressAutoSelectRef.current = true;
                  setSelectedProjectId(p.id);
                  if (isDetachedTabWindow)
                    openGitWorkbenchTabForProjectId(p.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openProjectContextMenu(p, e.clientX, e.clientY);
                }}
	                onDragOver={(e) => {
	                  const src = dirDrag?.draggingId;
	                  if (!src) return;
	                  if (depth !== 0) {
	                    // 子级不作为 drop target：仅清理落点提示，不允许 drop
	                    setDirDrag((prev) => (prev && prev.draggingId === src ? { draggingId: src } : prev));
	                    return;
	                  }
	                  if (src === p.id) return;
	                  e.preventDefault();
	                  try { e.dataTransfer.dropEffect = "move"; } catch {}
	                  const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
	                  const y = e.clientY - rect.top;
	                  const ratio = rect.height > 0 ? y / rect.height : 0.5;
	                  // 说明：拖到中间区域默认作为子级移动；拖到上下边缘可提升为根级并参与根级排序
	                  const srcHasChildren = hasDirChildren(src);
	                  const allowAsChild = !srcHasChildren && !isDirChild(p.id);
	                  const pos = resolveDirRowDropPosition(ratio, { allowAsChild });
	                  setDirDrag({ draggingId: src, overId: p.id, position: pos });
	                }}
                onDrop={(e) => {
                  const src = dirDrag?.draggingId;
                  const pos = dirDrag?.position;
                  if (!src || !pos) return;
                  e.preventDefault();
                  if (depth !== 0) return;
                  if (src === p.id) return;
                  applyDirDrop(src, p.id, pos === "asChild" ? "asChild" : (pos === "before" ? "before" : "after"));
                  setDirDrag(null);
                }}
              >
                {dirDrag?.draggingId && depth === 0 && dirDrag.overId === p.id ? (
                  <div className="pointer-events-none absolute inset-0">
                    {dirDrag.position === "asChild" ? (
                      <div className="absolute inset-0 rounded-lg ring-2 ring-[var(--cf-accent)]/35" />
                    ) : null}
                    {dirDrag.position === "before" ? (
                      <div className="absolute left-2 right-2 top-0 h-[2px] rounded-full bg-[var(--cf-accent)]/80" />
                    ) : null}
                    {dirDrag.position === "after" ? (
                      <div className="absolute left-2 right-2 bottom-0 h-[2px] rounded-full bg-[var(--cf-accent)]/80" />
                    ) : null}
                  </div>
                ) : null}

                {/* 左侧：展开/收起 + 名称与路径；拖拽仅绑定在名称与路径区域，避免按钮误触 */}
                <div className="flex-1 min-w-0 flex items-start gap-[1px]">
                  <div className="mt-[4px] shrink-0">
                    {hasChildren ? (
                      <MiniIconButton
                        title={expanded ? t("common:collapse", "收起") as string : t("common:expand", "展开") as string}
                        onClick={(e) => { e.stopPropagation(); toggleDirExpanded(p.id); }}
                      >
                        {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      </MiniIconButton>
                    ) : (
                      <span className="block h-[12px] w-[12px]" />
                    )}
                  </div>
                  <div
                    className="flex-1 min-w-0"
                    draggable={canDrag && !isEditingDirLabel}
                    onDragStart={(e) => onDirDragStart(e, p.id)}
                    onDragEnd={onDirDragEnd}
                  >
                    <div className="flex items-center gap-2 font-medium dark:text-[var(--cf-text-primary)]">
                      {isEditingDirLabel ? (
                        <input
                          autoFocus
                          data-cf-hover-shortcuts-ignore="true"
                          onFocus={(e) => { try { (e.target as HTMLInputElement).select(); } catch {} }}
                          onMouseDown={(e) => { e.stopPropagation(); }}
                          className="h-6 flex-1 min-w-0 max-w-[16rem] bg-transparent px-1 -mx-1 rounded-apple-sm border border-transparent outline-none focus:border-[var(--cf-border)] focus:bg-white/60 dark:focus:bg-slate-900/60"
                          value={String(dirLabelDialog.draft || "")}
                          placeholder={String(p.name || "").trim() || (t("projects:renameLabelPlaceholder", "留空表示无备注") as string)}
                          onChange={(e) => setDirLabelDialog((prev) => ({ ...prev, draft: String(e.target.value || "") }))}
                          onBlur={(e) => submitDirLabelDialog((e.target as HTMLInputElement).value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              submitDirLabelDialog((e.target as HTMLInputElement).value);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              closeDirLabelDialog();
                            }
                          }}
                        />
                      ) : (
                        <span
                          className="truncate max-w-[16rem]"
                          title={getDirNodeLabel(p)}
                          onDoubleClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            openDirLabelDialog(p);
                          }}
                        >
                          {getDirNodeLabel(p)}
                        </span>
                      )}
                      {!exists ? (
                        <span className="inline-flex items-center" title={t('terminal:dirMissing') as string}>
                          <TriangleAlert className="h-3.5 w-3.5 text-amber-500" />
                        </span>
                      ) : null}
                      {isHidden ? (
                        <span className="inline-flex items-center" title={t("projects:hiddenTag") as string}>
                          <EyeOff className="h-3.5 w-3.5 text-slate-500 dark:text-[var(--cf-text-muted)]" />
                        </span>
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-[var(--cf-text-muted)] overflow-x-auto no-scrollbar whitespace-nowrap pr-1" title={p.winPath}>
                      {p.winPath}
                    </div>
                  </div>
                </div>

                {/* 右侧：动作区（目录缺失时仍允许选择/展开，仅禁用需要真实目录的操作） */}
                <div className="ml-2 shrink-0 flex items-center gap-1">
		                  {canOperateOnDir ? (
		                    <WorktreeControlPad
		                      mode={isSecondaryWorktree ? "secondary" : isRepoRoot ? "root" : "normal"}
                      normalPrimaryAction={
                        !isRepoRoot && canInitGitRepo
                          ? {
                              text: isGitRepoInitRunning
                                ? (t("projects:initRepoActionCompactBusy", "进行中") as string)
                                : (t("projects:initRepoActionCompact", "Git+") as string),
                              title: isGitRepoInitRunning
                                ? (t("projects:initRepoProgressHint", "创建 Git 仓库进行中：点击可打开进度面板") as string)
                                : (t("projects:initRepoHint", "单击：创建 Git 仓库") as string),
                              disabled: false,
                              onClick: () => {
                                void handleProjectGitPrimaryAction({ project: p, ctrlKey: false });
                              },
                            }
                          : undefined
                      }
		                      deleteDisabledReason={
		                        isSecondaryWorktree && !!worktreeDeleteInFlightByProjectId[p.id]
		                          ? "deleting"
	                          : isSecondaryWorktree && !!String(worktreeRecycleRunningTaskIdByProjectIdRef.current[p.id] || "").trim()
	                            ? "recycling"
	                            : undefined
	                      }
	                      branch={
	                        isSecondaryWorktree || isRepoRoot
	                          ? {
	                              short: branch.short || (isDetached ? "DET" : ""),
                              full: branch.full,
                              isDetached,
                              headSha: git?.headSha,
                              disabled: false,
                              title:
                                isDetached
                                  ? `Detached HEAD ${git?.headSha ? `(${git.headSha})` : ""}`.trim()
                                  : isRepoRoot
                                  ? `${branch.full}\n${t("projects:worktreeCreateBranchHint", "单击：打开创建面板；Ctrl + 左键：快速创建工作区") as string}`
                                  : branch.full,
                            }
                          : undefined
                      }
		                      onBranchClick={(e) => {
		                        e.stopPropagation();
	                        void handleProjectGitPrimaryAction({ project: p, ctrlKey: e.ctrlKey });
		                      }}
	                      onBuild={(isRightClick) => void triggerBuildRun(p, "build", isRightClick)}
	                      onRun={(isRightClick) => void triggerBuildRun(p, "run", isRightClick)}
	                      onRecycle={() => void openWorktreeRecycleDialog(p)}
	                      onDelete={() => void openWorktreeDeleteDialog(p, false)}
	                      t={t}
	                    />
	                  ) : null}

                  {pendingCount > 0 ? (
                    <span
                      className="ml-1 inline-flex h-2.5 w-2.5 rounded-full bg-[var(--cf-red)] ring-2 ring-white dark:ring-slate-900 shadow-md transition-transform"
                      title={t("common:notifications.openTabHint", "点击查看详情") as string}
                    ></span>
                  ) : null}
                {liveCount > 0 ? (
                  <span
                    className={`cf-project-live-badge ml-1 inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold ${hasWorkingTab ? "cf-project-live-badge-working" : ""} ${hasGitTab ? "cf-project-live-badge-git" : ""}`}
                    title={hasGitTab ? (t("projects:gitWorkbenchOpen", "Git 工作台已打开") as string) : undefined}
                  >
                    <span className="relative z-[1]">{liveCount}</span>
                    {hasWorkingTab ? <span aria-hidden="true" className="cf-project-live-badge-ring" /> : null}
                  </span>
                ) : hasGitTab ? (
                  <span
                    className="cf-project-git-badge ml-1 inline-flex h-[18px] min-w-[20px] items-center justify-center rounded-full px-1"
                    title={t("projects:gitWorkbenchOpen", "Git 工作台已打开") as string}
                  >
                    <GitBranch className="h-[11px] w-[11px]" strokeWidth={2.4} />
                  </span>
                ) : null}
              </div>

              {/* 右上角指示器：当项目折叠且子项目有活动项时显示 */}
              {hasActiveChild && !expanded ? (
                <div
                  className={`absolute top-1 right-1 h-[7px] w-[7px] rounded-full ${hasPendingChild ? "bg-[var(--cf-red)]" : "bg-[var(--cf-accent)]"} ring-1 ring-white dark:ring-slate-900 shadow-md animate-in fade-in zoom-in duration-300 ${hasWorkingChild ? "cf-project-child-indicator-working" : ""}`}
                  title={t(hasPendingChild ? "terminal:childTerminalsPending" : "terminal:childTerminalsActive", hasPendingChild ? "子项目有已完成待查看任务" : "子项目有活动项") as string}
                />
              ) : null}
            </div>
          );
        })}
        </div>
      </ScrollArea>
    </div>
  );

  const [projPathExists, setProjPathExists] = useState<boolean | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [updateDialog, setUpdateDialog] = useState<{ show: boolean; latest?: { version: string; notes?: string; notesLocales?: Record<string, string>; url?: string }; current?: string }>(() => ({ show: false }));
  const [noUpdateDialog, setNoUpdateDialog] = useState(false);
  const [updateErrorDialog, setUpdateErrorDialog] = useState<{ show: boolean; reason: UpdateCheckErrorType; message?: string }>({ show: false, reason: "unknown" });
  const latestNotesText = useMemo(
    () => resolveLocalizedText(updateDialog.latest?.notesLocales, updateDialog.latest?.notes),
    [resolveLocalizedText, updateDialog.latest?.notes, updateDialog.latest?.notesLocales]
  );
  const [appVersion, setAppVersion] = useState<string>("");
  const resolvedNoUpdateMessage = useMemo(() => {
    if (appVersion) {
      return t('about:noUpdate.message', { version: `v${appVersion}` });
    }
    return t('about:noUpdate.messageNoVersion');
  }, [appVersion, t]);
  const updateErrorMessage = useMemo(() => {
    if (!updateErrorDialog.show) return "";
    switch (updateErrorDialog.reason) {
      case "timeout":
        return t("about:updateError.timeout");
      case "invalid":
        return t("about:updateError.invalid");
      case "network":
        return t("about:updateError.network");
      default:
        return t("about:updateError.unknown");
    }
  }, [t, updateErrorDialog.reason, updateErrorDialog.show]);
  /** 等主窗口和更新检查就绪后，将未确认的重要选项集中展示一次。 */
  useEffect(() => {
    if (isDetachedTabWindow || !startupChecksComplete || startupOptionsCheckedRef.current || startupOptionsRef.current
      || settingsOpen || updateDialog.show || noUpdateDialog || updateErrorDialog.show || legacyResumePrompt || blockingNotice) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void window.host?.onboarding?.get().then((legacy) => {
        if (cancelled || !legacy.ok || !confirmedStartupOptionsRef.current) return;
        startupOptionsCheckedRef.current = true;
        openStartupOptions(legacy.state);
      }).catch(() => {});
    }, 1800);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [blockingNotice, isDetachedTabWindow, legacyResumePrompt, noUpdateDialog, openStartupOptions, settingsOpen,
    startupChecksComplete, startupOptions, updateDialog.show, updateErrorDialog.show]);

  const closeTabLabel = t('common:close') as string;
  const closeTabConfirmKind = closeWorkingTabConfirm.isWorking
    ? (closeWorkingTabConfirm.hasPromptInput ? "workingInput" : "working")
    : "input";
  const closeTabConfirmTitle = closeTabConfirmKind === "workingInput"
    ? (t("terminal:closeWorkingInputConfirm.title", "确认关闭进行中的标签页？") as string)
    : closeTabConfirmKind === "working"
      ? (t("terminal:closeWorkingConfirm.title", "确认关闭进行中的标签页？") as string)
      : (t("terminal:closeInputConfirm.title", "关闭带未发送内容的标签页？") as string);
  const closeTabConfirmBaseDescription = closeWorkingTabConfirm.tabName
    ? closeTabConfirmKind === "workingInput"
      ? (t("terminal:closeWorkingInputConfirm.desc", { name: closeWorkingTabConfirm.tabName }) as string)
      : closeTabConfirmKind === "working"
        ? (t("terminal:closeWorkingConfirm.desc", { name: closeWorkingTabConfirm.tabName }) as string)
        : (t("terminal:closeInputConfirm.desc", { name: closeWorkingTabConfirm.tabName }) as string)
    : closeTabConfirmKind === "workingInput"
      ? (t("terminal:closeWorkingInputConfirm.descNoName", "该终端标签页仍在进行中，且还有未发送的输入内容或附件。关闭后将中断当前任务/进程，并丢弃这些内容，是否继续？") as string)
      : closeTabConfirmKind === "working"
        ? (t("terminal:closeWorkingConfirm.descNoName", "该终端标签页仍在进行中。关闭后将中断当前任务/进程，是否继续？") as string)
        : (t("terminal:closeInputConfirm.descNoName", "该终端标签页还有未发送的输入内容或附件。关闭后将丢弃这些内容，是否继续？") as string);
  const closeTabConfirmDescription = closeTabConfirmBaseDescription + (scheduledMessageTasks.some((task) => task.tabId === closeWorkingTabConfirm.tabId) ? `\n\n${t("terminal:schedule.closeWarning")}` : "");
  const closeTabConfirmActionLabel = closeTabConfirmKind === "input"
    ? (t("terminal:closeInputConfirm.confirm", "关闭并丢弃") as string)
    : closeTabConfirmKind === "workingInput"
      ? (t("terminal:closeWorkingInputConfirm.confirm", "仍然关闭") as string)
      : (t("terminal:closeWorkingConfirm.confirm", "仍然关闭") as string);
  useEffect(() => {
    (async () => {
      try {
        if (!selectedProject?.winPath) { setProjPathExists(null); return; }
        const res: any = await window.host.utils.pathExists(selectedProject.winPath, true);
        setProjPathExists(!!(res && res.ok && res.exists));
      } catch { setProjPathExists(null); }
    })();
  }, [selectedProject?.winPath]);

	  const TopBar = (
	    <div className="relative z-40 flex items-center justify-between border-b bg-white/70 px-4 py-3 backdrop-blur dark:border-slate-800 dark:bg-slate-900/60">
	      <div className="flex min-w-0 items-center gap-3">
		        <ProviderSwitcher
		          activeId={activeProviderId}
		          providers={providerItems}
		          providerEnvs={providerEnvById}
		          onChange={changeActiveProvider}
		          terminalMode={terminalMode}
		          distro={terminalMode === "wsl" ? wslDistro : undefined}
		          themeMode={themeMode}
		        />
	      </div>
	      <div className={`flex items-center gap-2 ${showHistoryPanel ? "" : "pr-[44px]"}`}>
        {/* 目录缺失提示：若选中项目的 Windows 路径不存在则提示 */}
        {selectedProject?.winPath && (
          <span className="hidden" data-proj-path={selectedProject.winPath}></span>
        )}
        <Button size="sm" variant="secondary" className="whitespace-nowrap" onClick={() => setSettingsOpen(true)}>
          <SettingsIcon className="mr-2 h-4 w-4" /> {t('settings:title')}
        </Button>
        <Button size="sm" variant="secondary" className="whitespace-nowrap" onClick={() => setAboutOpen(true)}>
          <InfoIcon className="mr-2 h-4 w-4" /> {t('about:openButton')}
        </Button>
      </div>
    </div>
  );

  const detachedWindowSnapshotState = restoredConsoleSession?.windowUiStateById?.[currentWindowId];
  const detachedWindowProjectName = selectedProject?.name
    || String(detachedWindowSnapshotState?.selectedProjectName || "").trim()
    || String(detachedWindowSnapshotState?.selectedProjectId || "").trim()
    || (t("terminal:detachedWindowTitle", "独立标签页") as string);
  const detachedWindowTabName = tabs.find((tab) => tab.id === activeTabId)?.name || (t("terminal:detachedWindowHint", "该窗口仅承载一个标签页") as string);
  const attachTabBackLabel = t("terminal:attachTabBack", "移回主窗口") as string;
  const windowMinimizeLabel = t("terminal:windowMinimize", "最小化") as string;
  const windowToggleMaximizeLabel = t("terminal:windowToggleMaximize", "最大化 / 还原") as string;
  const detachedWindowControlButtonClass = "cf-window-no-drag inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-transparent text-[var(--cf-text-secondary)] transition-all duration-apple ease-apple hover:bg-black/[0.055] hover:text-[var(--cf-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--cf-app-bg)] active:scale-[0.96] dark:hover:bg-white/10";
  /**
   * 处理无边框独立窗口的基础窗口控制。
   */
  const controlDetachedWindow = useCallback((action: "minimize" | "toggleMaximize") => {
    void (async () => {
      try {
        const res = await window.host?.app?.controlWindow?.(action);
        if (res?.ok && typeof res.isMaximized === "boolean")
          setDetachedWindowMaximized(res.isMaximized);
      } catch {}
    })();
  }, []);
  const DetachedWindowTopBar = (
    <div className="cf-window-drag relative z-40 flex min-h-[44px] items-center justify-between gap-3 border-b border-black/[0.06] bg-white/82 px-3 py-1.5 shadow-[0_1px_0_rgba(15,23,42,0.035)] backdrop-blur-xl dark:border-white/10 dark:bg-slate-950/72">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/60 shadow-[inset_0_0_0_1px_rgba(15,23,42,0.08),0_1px_2px_rgba(15,23,42,0.06)] dark:bg-white/10 dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.12)]">
          {appBrandIconSrc ? (
            <img src={appBrandIconSrc} className="h-5 w-5 object-contain" alt="CodexFlow" />
          ) : (
            <span className="text-[11px] font-semibold text-[var(--cf-accent)]">C</span>
          )}
        </div>
        <div className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden">
          <span className="min-w-0 truncate text-sm font-semibold text-[var(--cf-text-primary)]" title={detachedWindowProjectName}>
            {detachedWindowProjectName}
          </span>
          <span className="h-1 w-1 shrink-0 rounded-full bg-[var(--cf-text-muted)]/50" />
          <span className="min-w-0 truncate text-xs font-apple-medium text-[var(--cf-text-secondary)]" title={detachedWindowTabName}>
            {detachedWindowTabName}
          </span>
        </div>
      </div>
      <div className="cf-window-no-drag flex shrink-0 items-center gap-1">
        <button
          type="button"
          className={detachedWindowControlButtonClass}
          title={windowMinimizeLabel}
          aria-label={windowMinimizeLabel}
          onClick={() => controlDetachedWindow("minimize")}
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          className={detachedWindowControlButtonClass}
          title={windowToggleMaximizeLabel}
          aria-label={windowToggleMaximizeLabel}
          onClick={() => controlDetachedWindow("toggleMaximize")}
        >
          {detachedWindowMaximized ? (
            <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M6.25 4.25h4.9c.6 0 1.1.5 1.1 1.1v4.9" />
              <rect x="3.75" y="6.25" width="6" height="6" rx="0.9" />
            </svg>
          ) : (
            <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3.75" y="3.75" width="8.5" height="8.5" rx="1" />
            </svg>
          )}
        </button>
        {activeTabId ? (
          <button
            type="button"
            className={detachedWindowControlButtonClass}
            title={attachTabBackLabel}
            aria-label={attachTabBackLabel}
            onClick={() => attachTabBackToMainWindow(activeTabId)}
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>
  );


  const shouldShowGitWorkbenchTabButton = !!selectedProject
    && !isDetachedTabWindow
    && !hasProjectGitWorkbenchTab
    && !(tabs.length === 0 && projPathExists === false);

  const GitWorkbenchTabButton = shouldShowGitWorkbenchTabButton ? (
    <div className="relative z-10 flex shrink-0 items-center pr-[2px]">
      <Button
        variant="ghost"
        size="icon"
        className="relative h-[25px] w-[25px] shrink-0 rounded-full border border-black/5 bg-white p-0 text-slate-700 shadow-apple-sm hover:bg-white hover:text-slate-900 dark:border-white/10 dark:bg-[var(--cf-surface-solid)] dark:text-slate-100 dark:hover:bg-[#36363a] dark:hover:text-white"
        onClick={openGitWorkbenchTab}
        title={t("git:workbench.misc.bottomTabs.git", "Git") as string}
      >
        <GitBranch className="h-3.5 w-3.5" />
      </Button>
    </div>
  ) : null;

  const ConsoleArea = (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-0 p-0">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          {/* 新建代理按钮已移至标签区域（与 Chrome 标签页行为类似） */}
        </div>
      </div>

      <Tabs
        value={activeTabId || undefined}
        onValueChange={(v) => setActiveTab(v ?? null, { focusMode: "immediate", allowDuringRename: true, delay: 0 })}
        className="flex w-full flex-1 min-h-0 min-w-0 flex-col"
      >
        <div className="min-w-0 rounded-md bg-white/90 border border-slate-100 px-2 py-1 dark:border-slate-700 dark:bg-slate-900/90">
          <TabsList ref={tabsListRef} className="w-full min-w-0 h-8 flex items-center justify-start overflow-visible whitespace-nowrap">
            {tabs.length === 0 ? (
              <>
                {GitWorkbenchTabButton}
                {projPathExists === false ? (
                  <Badge variant="outline" className="mx-2">{t('terminal:dirMissing')}</Badge>
                ) : (
                  <div className="px-1">
                    <Button
                      size="sm"
                      variant="default"
                      className="h-[25px] px-2.5 gap-1.5 text-sm font-apple-medium shadow-apple hover:shadow-apple-md transition-all duration-apple opacity-90 hover:opacity-100"
                      onClick={openNewConsole}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t('terminal:newConsole')}</span>
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="flex min-w-0 flex-[0_1_auto] items-center gap-1 overflow-visible">
                  {GitWorkbenchTabButton}
            {tabs.map((tab) => {
              const pendingCount = pendingCompletions[tab.id] ?? 0;
              const hasPending = pendingCount > 0;
              const isWorking = agentTurnTimerByTab[tab.id]?.status === "working";
              const isActiveTab = activeTabId === tab.id;
              const isGitTab = tab.kind === "git";
              const providerIconSrc = isGitTab ? "" : getProviderIconSrc(tab.providerId, providerItemById, themeMode);
              return (
                <div
                  key={tab.id}
                  className={cn(
                    "group/tab relative flex h-6 min-w-[44px] max-w-[10rem] flex-[0_1_auto] items-center select-none",
                    draggingTabId === tab.id ? "opacity-35" : "",
                  )}
                  data-state={isActiveTab ? 'active' : 'inactive'}
                  data-cf-tab-id={tab.id}
                  onClickCapture={(e) => {
                    if (Date.now() < tabPointerClickSuppressUntilRef.current) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }}
                  onPointerDown={(event) => {
                    const shouldActivateTab = beginTabPointerDrag(event, {
                      tabId: tab.id,
                      tabName: tab.name,
                      providerIconSrc,
                      isGitTab,
                    });
                    if (shouldActivateTab && activeTabIdRef.current !== tab.id)
                      setActiveTab(tab.id, { focusMode: "immediate", allowDuringRename: true, delay: 0 });
                  }}
                  onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); startEditTab(tab.id, tab.name); }}
                  onContextMenu={(e) => openTabContextMenu(e, tab.id, "tabs-header")}
                >
                  <TabsTrigger
                    value={tab.id}
                    title={editingTabId === tab.id ? undefined : tab.name}
                    compact
                    className="flex-1 min-w-0 items-center gap-2 px-2 pr-6"
                    onDoubleClick={(e) => { e.preventDefault(); e.stopPropagation(); startEditTab(tab.id, tab.name); }}
                    onContextMenu={(e) => openTabContextMenu(e, tab.id, "tab-trigger")}
                  >
                    {isGitTab ? (
                      <GitBranch className="mr-1.5 h-3.5 w-3.5 text-[var(--cf-text-secondary)] group-data-[state=active]/tab:text-[var(--cf-text-primary)]" />
                    ) : providerIconSrc ? (
                      <img
                        src={providerIconSrc}
                        className="mr-1.5 h-3.5 w-3.5 shrink-0 object-contain"
                        alt={tab.providerId}
                        draggable={false}
                      />
                    ) : (
                      <TerminalSquare className="mr-1.5 h-3.5 w-3.5 text-[var(--cf-text-secondary)] group-data-[state=active]/tab:text-[var(--cf-text-primary)]" />
                    )}
                    {editingTabId === tab.id ? (
                      <input
                        id={`tab-input-${tab.id}`}
                        ref={(el) => { editInputRef.current = el; }}
                        onFocus={(e) => { try { (e.target as HTMLInputElement).select(); } catch {} }}
                        autoFocus
                        onMouseDown={(e) => { e.stopPropagation(); }}
                        style={{ width: renameWidth ? `${renameWidth}px` : undefined }}
                        className="bg-transparent outline-none text-xs"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => {
                          if (tabRenameKeyboardHandledRef.current === tab.id) {
                            tabRenameKeyboardHandledRef.current = null;
                            return;
                          }
                          commitTabRename(tab.id, tab.name);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            tabRenameKeyboardHandledRef.current = tab.id;
                            commitTabRename(tab.id, tab.name);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            tabRenameKeyboardHandledRef.current = tab.id;
                            cancelTabRename(tab.id);
                          }
                        }}
                      />
                    ) : (
                      <span className="flex min-w-0 flex-1 items-center gap-1">
                        <span id={`tab-label-${tab.id}`} className="truncate max-w-[8rem]">{tab.name}</span>
                        {isWorking ? (
                          <span
                            className="cf-project-child-indicator-working ml-0.5 inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--cf-accent)] ring-1 ring-white/10 dark:ring-slate-900 shadow-sm"
                            title={t('common:notifications.workingTabHint', '该标签页代理正在工作中。') as string}
                          ></span>
                        ) : null}
                        {hasPending ? (
                          <span
                            className="ml-0.5 inline-flex h-2 w-2 shrink-0 rounded-full bg-[var(--cf-red)] ring-2 ring-white dark:ring-slate-950 shadow-sm"
                            title={t('common:notifications.openTabHint', '点击查看详情') as string}
                          ></span>
                        ) : null}
                      </span>
                    )}
                  </TabsTrigger>
                  <button
                    type="button"
                    aria-label={closeTabLabel}
                    title={closeTabLabel}
                    data-cf-no-tab-drag="true"
                    className={`pointer-events-auto absolute right-1 top-1/2 inline-flex h-[18px] w-[18px] -translate-y-1/2 items-center justify-center rounded-full border border-transparent text-[var(--cf-text-secondary)] transition-all duration-apple ease-apple opacity-0 scale-90 group-hover/tab:opacity-100 group-hover/tab:scale-100 group-focus-within/tab:opacity-100 group-focus-within/tab:scale-100 hover:bg-[var(--cf-tab-pill-hover)] hover:text-[var(--cf-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--cf-app-bg)] ${isActiveTab ? 'opacity-100 scale-100 bg-[var(--cf-tab-pill-hover)] text-[var(--cf-text-primary)]' : ''}`}
                    onMouseDown={(e) => { e.stopPropagation(); }}
                    onClick={(e) => { e.stopPropagation(); requestCloseTab(tab.id, "manual"); }}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
                </div>
                {/* Tabs 区右侧的紧凑新建按钮 */}
                {!isDetachedTabWindow ? (
                  <div className="flex shrink-0 items-center pl-2">
                    <Button variant="default" size="icon" className="p-0" onClick={openNewConsole} title={t('terminal:newConsole') as string} style={{ height: 24, width: 24, borderRadius: 12, padding: 0 }}>
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </TabsList>
        </div>
        {tabDragPreview ? (
          <div
            ref={tabDragPreviewRef}
            className="pointer-events-none fixed left-0 top-0 z-[10020] max-w-[18rem] rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface)]/96 px-3 py-1.5 text-[12px] text-[var(--cf-text-primary)] shadow-apple-xl backdrop-blur-apple-lg will-change-transform dark:shadow-apple-dark-xl"
            style={{ transform: "translate3d(-9999px,-9999px,0)", opacity: 0 }}
          >
            <div className="flex min-w-0 items-center gap-2">
              {tabDragPreview.isGitTab ? (
                <GitBranch className="h-3.5 w-3.5 shrink-0 text-[var(--cf-text-secondary)]" />
              ) : tabDragPreview.providerIconSrc ? (
                <img
                  src={tabDragPreview.providerIconSrc}
                  alt={tabDragPreview.tabId}
                  draggable={false}
                  className="h-3.5 w-3.5 shrink-0 object-contain"
                />
              ) : (
                <TerminalSquare className="h-3.5 w-3.5 shrink-0 text-[var(--cf-text-secondary)]" />
              )}
              <span className="truncate font-apple-medium">{tabDragPreview.tabName}</span>
            </div>
          </div>
        ) : null}
          {tabs.map((tab) => <ConsoleTabInput key={tab.id} store={inputValuesByTabRef} tabId={tab.id}>{({ draftByTab, chipsByTab }) => {
            if (tab.kind === "git") {
              return (
                <TabsContent
                  key={tab.id}
                  value={tab.id}
                  className="mt-1 flex flex-1 min-h-0 flex-col space-y-1"
                >
                  <Card className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
                    <React.Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-[var(--cf-text-secondary)]">{t("projects:gitModuleLoading", "正在加载 Git 模块...") as string}</div>}>
                      <GitWorkbench
                        tabId={tab.id}
                        repoPath={selectedProject?.winPath || ""}
                        active={activeTabId === tab.id && !!selectedProject}
                        onOpenProjectInApp={openGitWorkbenchForPathAsync}
                        onOpenTerminalInApp={openInternalTerminalForPathAsync}
                      />
                    </React.Suspense>
                  </Card>
                </TabsContent>
              );
            }
            const isInputFullscreen = !!inputFullscreenByTab[tab.id];
            const isInputClosing = !!inputFullscreenClosingTabs[tab.id];
            const showFullscreenInput = isInputFullscreen || isInputClosing;
            const fullscreenState = isInputClosing ? "closing" : "open";
            const inputPlaceholder = `${t("terminal:inputPlaceholder")} ${t(`terminal:inputSendHint.${messageSendShortcut}`)}`;
            const sendLabel = t('terminal:send') as string;
            const scheduleButton = (
              <Button variant="secondary" size="icon" aria-label={t("terminal:schedule.title")} title={t("terminal:schedule.title")} disabled={!(draftByTab[tab.id] || "").trim() && !(chipsByTab[tab.id] || []).length || !ptyByTab[tab.id]} onClick={() => openScheduleDialog(tab.id)} className="h-8 w-8 rounded-full shadow-sm">
                <Clock3 className="h-4 w-4" />
              </Button>
            );
            const tabScheduledTasks = scheduledMessageTasks.filter((task) => task.tabId === tab.id);
            const scheduledList = <ScheduledMessageList tasks={tabScheduledTasks} onEdit={(task) => openScheduleDialog(tab.id, task)} onCancel={cancelScheduledMessage} onExtend={appendScheduledMessage} />;
            const inputStatusBar = renderAgentTurnClock(tab.id, "mb-0.5 px-1", tab.historySessionId);
            const expandLabel = isInputFullscreen ? (t('terminal:collapseInput') as string) : (t('terminal:expandInput') as string);
            const tabExecEnv = getTabExecEnv(tab.id, tab.providerId);

            return (
              <TabsContent
                key={tab.id}
                value={tab.id}
                className="mt-1 flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden space-y-1"
              >
                <Card className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
                  <CardContent className="relative flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden p-0">
                    <div className={`relative flex-1 min-h-0 min-w-0 overflow-hidden transition-opacity ${isInputFullscreen ? 'pointer-events-none select-none opacity-35' : ''}`}>
                      <TerminalView
                        logs={tab.logs}
                        tabId={tab.id}
                        ptyId={ptyByTab[tab.id]}
                        attachTerminal={attachTerminal}
                        onScrollToTop={(tid) => terminalManagerRef.current?.scrollToTop(tid)}
                        onScrollToBottom={(tid) => terminalManagerRef.current?.scrollToBottom(tid)}
                        onContextMenuDebug={showNotifDebugMenu ? (event) => openTabContextMenu(event, tab.id, "terminal-body") : undefined}
                        theme={terminalThemeDef}
                      />
                    </div>

                    {showFullscreenInput ? (
                      <div
                        data-state={fullscreenState}
                        className={`absolute inset-0 z-20 flex flex-col rounded-none overflow-hidden p-0 backdrop-blur-apple shadow-apple-xl transition-all bg-transparent ${isInputClosing ? 'pointer-events-none' : 'pointer-events-auto'} animate-[cfFullscreenOverlayEnter_260ms_cubic-bezier(0.4,0,0.2,1)_both] data-[state=closing]:animate-[cfFullscreenOverlayExit_220ms_cubic-bezier(0.4,0,0.2,1)_forwards]`}
                      >
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/95 via-white/90 to-white/85 dark:from-slate-900/95 dark:via-slate-900/92 dark:to-slate-900/88"
                        ></div>
                        <div className="relative z-10 flex flex-1 p-1">
                          <div
                            data-state={fullscreenState}
                          className="relative flex flex-1 flex-col rounded-[26px] bg-[var(--cf-surface-solid)] shadow-apple-lg animate-[cfFullscreenPanelEnter_260ms_cubic-bezier(0.4,0,0.2,1)_both] data-[state=closing]:animate-[cfFullscreenPanelExit_220ms_cubic-bezier(0.4,0,0.2,1)_forwards]"
                          >
                            <div className="h-5 shrink-0">
                              {renderAgentTurnClock(tab.id, "px-4 pt-0.5 pb-0.5", tab.historySessionId)}
                            </div>
                            {scheduledList}
                            <PathChipsInput
                              history={getInputHistory(tab.id)}
                              placeholder={inputPlaceholder}
                              chips={chipsByTab[tab.id] || []}
                              onChipsChange={(next) => setChipsByTab((m) => ({ ...m, [tab.id]: next }))}
                              draft={draftByTab[tab.id] || ""}
                              onDraftChange={(v) => setDraftByTab((m) => ({ ...m, [tab.id]: v }))}
                              winRoot={selectedProject?.winPath}
                              projectWslRoot={selectedProject?.wslPath}
                              projectName={selectedProject?.name}
                              projectPathStyle={projectPathStyle}
                              providerId={tab.providerId}
                              distro={tabExecEnv.terminal === "wsl" ? tabExecEnv.distro : undefined}
                              warnOutsideProjectDrop={dragDropWarnOutsideProject}
                              onWarnOutsideProjectDropChange={updateWarnOutsideProjectDrop}
                              runEnv={tabExecEnv.terminal}
                              multiline
                               submitShortcut={messageSendShortcut}
                               onSubmitShortcut={() => { void sendCommand(); }}
                              className="flex flex-1 flex-col min-h-[24rem] overflow-auto h-full"
                              balancedScrollbarGutter
                              draftInputClassName="flex-1 min-h-[18rem]"
                            />
                            <div className="pointer-events-auto absolute right-2 bottom-2 flex flex-row gap-2">
                              {scheduleButton}
                              <Button
                                size="icon"
                                aria-label={sendLabel}
                                title={sendLabel}
                                onClick={() => { void sendCommand(); }}
                                className="h-8 w-8 rounded-full shadow-sm"
                              >
                                <Send className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="secondary"
                                size="icon"
                                aria-label={expandLabel}
                                title={expandLabel}
                                onClick={() => toggleInputFullscreen(tab.id)}
                                className="h-8 w-8 rounded-full shadow-sm"
                              >
                                <Minimize2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : null}
                    {!isInputFullscreen ? (
                      <div className="relative z-30 mt-0.5 flex shrink-0 w-full flex-col">
                        {scheduledList}
                        <div className={`relative flex min-h-0 w-full flex-col ${tabScheduledTasks.length && !inputStatusBar ? "h-[7.5rem]" : "h-[8.75rem]"}`}>
                          <div className={`relative z-30 shrink-0 overflow-visible ${tabScheduledTasks.length && !inputStatusBar ? "h-0" : "h-5"}`}>
                            {inputStatusBar}
                          </div>
                          <PathChipsInput
                            history={getInputHistory(tab.id)}
                            placeholder={inputPlaceholder}
                            chips={chipsByTab[tab.id] || []}
                            onChipsChange={(next) => setChipsByTab((m) => ({ ...m, [tab.id]: next }))}
                            draft={draftByTab[tab.id] || ""}
                            onDraftChange={(v) => setDraftByTab((m) => ({ ...m, [tab.id]: v }))}
                            winRoot={selectedProject?.winPath}
                            projectWslRoot={selectedProject?.wslPath}
                            projectName={selectedProject?.name}
                            projectPathStyle={projectPathStyle}
                            providerId={tab.providerId}
                            distro={tabExecEnv.terminal === "wsl" ? tabExecEnv.distro : undefined}
                            warnOutsideProjectDrop={dragDropWarnOutsideProject}
                            onWarnOutsideProjectDropChange={updateWarnOutsideProjectDrop}
                            runEnv={tabExecEnv.terminal}
                            multiline
                             submitShortcut={messageSendShortcut}
                             onSubmitShortcut={() => { void sendCommand(); }}
                            stableLayout
                            className="flex flex-1 min-h-0 flex-col overflow-hidden"
                          />

                          <div className="absolute right-2 bottom-2 flex flex-row gap-2">
                            {scheduleButton}
                            <Button
                              size="icon"
                              aria-label={sendLabel}
                              title={sendLabel}
                              onClick={() => { void sendCommand(); }}
                              className="h-8 w-8 rounded-full shadow-sm"
                            >
                              <Send className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="secondary"
                              size="icon"
                              aria-label={expandLabel}
                              title={expandLabel}
                              onClick={() => toggleInputFullscreen(tab.id)}
                              className="h-8 w-8 rounded-full shadow-sm"
                            >
                              <Maximize2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </TabsContent>
            );
          }}</ConsoleTabInput>)}
      </Tabs>
    </div>
  );

	  /**
	   * 从历史会话中解析出稳定的 ProviderId（避免脏数据导致分支异常）。
	   */
	  const resolveHistoryProviderId = (session?: HistorySession | null): HistorySession["providerId"] => {
	    const id = session?.providerId;
	    if (id === "claude" || id === "gemini" || id === "antigravity" || id === "grok" || id === "codex") return id;
	    return "codex";
	  };

	  /**
	   * 获取“继续对话”应使用的执行环境：始终以该会话所属 Provider 的记忆环境为准。
	   * 说明：这里不读取当前 activeProviderId / terminalMode，避免切换引擎后误用环境。
	   */
	  const resolveResumeEnv = (session?: HistorySession | null): Required<ProviderEnv> => {
	    return getProviderEnv(resolveHistoryProviderId(session));
	  };

	  /**
	   * 获取“继续对话（外部）”按钮显示用的环境文案（保证与实际执行环境一致）。
	   */
	  const resolveResumeShellLabel = (session?: HistorySession | null): ShellLabel => {
	    return toShellLabel(resolveResumeEnv(session).terminal);
	  };

	  /**
	   * 构造“继续对话”的启动命令（按 provider 分流）。
	   * - Codex：优先 resume <id>，失败回退 experimental_resume
	   * - Claude：优先 --resume <sessionId>，失败回退 --continue
	   * - Gemini：优先 --resume <sessionId>，缺失则 --resume latest
	   * - Antigravity：优先 --conversation <conversationId>
	   * - Grok：优先 --resume <sessionId>，缺失则 --continue
	   */
	  const buildResumeStartup = (session: HistorySession, filePath: string, mode: TerminalMode, options?: { forceLegacyCli?: boolean }): ResumeStartup => {
	    const providerId = resolveHistoryProviderId(session);

	    // ---- Claude ----
	    if (providerId === "claude") {
      const baseName = (() => {
        try {
          const raw = String(filePath || "").replace(/\\/g, "/");
          const last = raw.split("/").pop() || "";
          const noExt = last.replace(/\.(jsonl|ndjson)$/i, "");
          return noExt.trim();
        } catch {
          return "";
        }
      })();
      const sessionId = String(session?.resumeId || baseName || "").trim() || null;
      const providerCmd = resolveProvider(providerItemById["claude"] ?? { id: "claude" }).startupCmd || "claude";
      const startupCmd = buildClaudeResumeStartupCmd({ cmd: providerCmd, terminalMode: mode, sessionId });
      return { providerId: "claude", startupCmd, session, sessionId, resumeLabel: sessionId || "continue" };
    }

    // ---- Gemini ----
    if (providerId === "gemini") {
      const sessionId = String(session?.resumeId || "").trim() || null;
      const providerCmd = resolveProvider(providerItemById["gemini"] ?? { id: "gemini" }).startupCmd || "gemini";
      const startupCmd = buildGeminiResumeStartupCmd({ cmd: providerCmd, terminalMode: mode, sessionId });
      return { providerId: "gemini", startupCmd, session, resumeLabel: sessionId || "latest" };
    }

    // ---- Antigravity ----
    if (providerId === "antigravity") {
      const conversationId = String(session?.resumeId || "").trim() || null;
      const providerCmd = resolveProvider(providerItemById["antigravity"] ?? { id: "antigravity" }).startupCmd || "agy";
      const startupCmd = buildAntigravityResumeStartupCmd({ cmd: providerCmd, terminalMode: mode, conversationId, filePath });
      return { providerId: "antigravity", startupCmd, session, resumeLabel: conversationId || "agy" };
    }

    // ---- Grok ----
    if (providerId === "grok") {
      const sessionId = String(session?.resumeId || "").trim() || null;
      const providerCmd = resolveProvider(providerItemById["grok"] ?? { id: "grok" }).startupCmd || "grok";
      const startupCmd = buildGrokResumeStartupCmd({ cmd: providerCmd, terminalMode: mode, sessionId });
      return { providerId: "grok", startupCmd, session, resumeLabel: sessionId || "continue" };
    }

    // ---- Codex ----
    const preferredId = typeof session?.resumeId === 'string' ? session.resumeId : null;
    const guessedId = inferSessionUuid(session, filePath);
    const resumeSessionId = [preferredId, guessedId].find((v) => isUuidLike(v)) || null;
    const resumeModeHintRaw: 'modern' | 'legacy' | 'unknown' = session?.resumeMode || 'unknown';
    const resumeModeHint: 'modern' | 'legacy' = resumeModeHintRaw === 'modern' ? 'modern' : 'legacy';
	    const forceLegacyCli = !!options?.forceLegacyCli;
	    const preferLegacyOnly = forceLegacyCli || resumeModeHint === 'legacy';
	    const cmdRaw = String(codexCmd || 'codex').trim();
	    const baseCmd = cmdRaw.length > 0 ? cmdRaw : 'codex';
	    const injectTrace = (cmd: string | null | undefined) => injectCodexTraceEnv({ cmd, traceEnabled: codexTraceEnabled, terminalMode: mode });
	    if (isWindowsLike(mode)) {
	      const resumePath = toWindowsResumePath(filePath);
	      if (forceLegacyCli) {
	        const escapedResume = resumePath.replace(/"/g, '\"');
	        const startupCmd = `npx --yes @openai/codex@0.31.0 -c experimental_resume="${escapedResume}"`;
        return { providerId: "codex", startupCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy: 'force-legacy-cli', resumeHint: 'legacy', forceLegacyCli: true };
      }
	      const resumeArg = `experimental_resume="${resumePath.replace(/"/g, '\\"')}"`;
	      const baseArgv = splitCommandLineToArgv(baseCmd);
	      const base = baseArgv.length > 0 ? baseArgv : ["codex"];
	      if (isCmdTerminal(mode)) {
	        const fallbackCall = buildCmdCall([...base, "-c", resumeArg]);
	        const fallbackCmd = injectTrace(fallbackCall);
	        if (!preferLegacyOnly && resumeSessionId) {
	          const resumeCall = buildCmdCall([...base, "resume", resumeSessionId]);
	          const resumeCmd = injectTrace(resumeCall);
	          const startupCmd = `${resumeCmd} || ${fallbackCmd}`;
	          return { providerId: "codex", startupCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy: 'resume+fallback', resumeHint: resumeModeHint, forceLegacyCli: false };
	        }
	        const strategy = preferLegacyOnly ? 'legacy-only' : 'experimental_resume';
	        return { providerId: "codex", startupCmd: fallbackCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy, resumeHint: resumeModeHint, forceLegacyCli: false };
	      }
	      const fallbackCall = buildPowerShellCall([...base, "-c", resumeArg]);
	      const fallbackCmd = injectTrace(fallbackCall);
	      if (!preferLegacyOnly && resumeSessionId) {
	        const resumeCall = buildPowerShellCall([...base, "resume", resumeSessionId]);
	        const resumeCmd = injectTrace(resumeCall);
	        const startupCmd = `${resumeCmd}; if ($LASTEXITCODE -ne 0) { ${fallbackCmd} }`;
	        return { providerId: "codex", startupCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy: 'resume+fallback', resumeHint: resumeModeHint, forceLegacyCli: false };
	      }
      const strategy = preferLegacyOnly ? 'legacy-only' : 'experimental_resume';
      return { providerId: "codex", startupCmd: fallbackCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy, resumeHint: resumeModeHint, forceLegacyCli: false };
	    }
	    const resumePath = toWSLForInsert(filePath);
	    if (forceLegacyCli) {
	      const escapedResume = resumePath.replace(/"/g, '\"');
	      const startupCmd = injectTrace(`npx --yes @openai/codex@0.31.0 -c experimental_resume=\"${escapedResume}\"`);
	      return { providerId: "codex", startupCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy: 'force-legacy-cli', resumeHint: 'legacy', forceLegacyCli: true };
	    }
	    const fallbackCmd = injectTrace(`${baseCmd} -c experimental_resume="${resumePath}"`);
	    if (!preferLegacyOnly && resumeSessionId) {
	      const resumeCmd = injectTrace(`${baseCmd} resume ${resumeSessionId}`);
	      // 避免使用 `if ...; then ...; else ...; fi`（包含分号），以兼容 Windows Terminal `wt.exe` 的参数解析。
	      const startupCmd = `${resumeCmd} || ${fallbackCmd}`;
	      return { providerId: "codex", startupCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy: 'resume+fallback', resumeHint: resumeModeHint, forceLegacyCli: false };
	    }
	    const strategy = preferLegacyOnly ? 'legacy-only' : 'experimental_resume';
	    return { providerId: "codex", startupCmd: fallbackCmd, session, resumeLabel: resumePath, sessionId: resumeSessionId, strategy, resumeHint: resumeModeHint, forceLegacyCli: false };
	  };

	  /**
	   * 执行“继续对话”。注意：执行环境必须由调用方显式传入（通常来自会话所属 Provider 的记忆环境）。
	   */
	  const executeResume = async (session: HistorySession, filePath: string, mode: ResumeExecutionMode, execEnv: Required<ProviderEnv>, forceLegacyCli: boolean, targetProject: Project): Promise<boolean> => {
	    try {
	      if (!filePath || !targetProject) return false;
        const requestedExecEnv: Required<ProviderEnv> = {
          terminal: normalizeTerminalMode(execEnv.terminal),
          distro: String(execEnv.distro || wslDistro || "").trim(),
        };
        const resumeProviderId = resolveHistoryProviderId(session);
        const visibleExecEnv = await resolveVisibleProviderEnv(resumeProviderId, requestedExecEnv, { persist: true });
        const envChanged = visibleExecEnv.terminal !== requestedExecEnv.terminal
          || String(visibleExecEnv.distro || "").toLowerCase() !== String(requestedExecEnv.distro || "").toLowerCase();
        if (envChanged)
          await notifyRuntimeEnvFallback({ providerId: resumeProviderId, from: requestedExecEnv, to: visibleExecEnv, source: "historyResume" });
	      const { providerId, startupCmd, sessionId, resumeLabel, strategy, resumeHint, forceLegacyCli: finalForceLegacy } = buildResumeStartup(session, filePath, visibleExecEnv.terminal, { forceLegacyCli });
        const cliReady = await checkProviderCliBeforeLaunch(providerId, visibleExecEnv, buildProviderBaseStartupCmd(providerId));
        if (!cliReady) return false;
	      try {
	        const base = `[ui] history.resume ${mode} provider=${providerId} terminal=${visibleExecEnv.terminal} target=${resumeLabel}`;
	        const extra = providerId === "codex"
	          ? ` strategy=${strategy} resumeHint=${resumeHint} forceLegacy=${finalForceLegacy ? '1' : '0'} sessionId=${sessionId || 'none'} sessionRaw=${session?.id || 'n/a'}`
	          : ` sessionRaw=${session?.id || 'n/a'}`;
	        await (window as any).host?.utils?.perfLog?.(`${base}${extra}`);
	      } catch {}
	      if (mode === 'internal') {
        const tab: ConsoleTab = {
          id: uid(),
          name: buildConsoleTabNameForEnv(visibleExecEnv, targetProject.id),
          nameSource: "default",
          providerId,
          windowId: currentWindowId,
          historySessionId: String(sessionId || session?.resumeId || session?.id || "").trim() || undefined,
          logs: [],
          createdAt: Date.now(),
        };
        let ptyId: string | undefined;
        try {
          await (window as any).host?.utils?.perfLog?.(`[ui] history.resume openWSLConsole start tab=${tab.id}`);
        } catch {}
	        try {
          const launchEnv = await buildProviderLaunchEnv(tab.id, tab.providerId, tab.name, visibleExecEnv, startupCmd);
          const openRes = await window.host.pty.openWSLConsole({
            terminal: visibleExecEnv.terminal as any,
            distro: visibleExecEnv.distro,
            wslPath: targetProject.wslPath,
            winPath: targetProject.winPath,
            cols: 80,
            rows: 24,
            startupCmd,
            env: launchEnv.env,
          });
          try {
            await (window as any).host?.utils?.perfLog?.(`[ui] history.resume pty=${openRes.id} tab=${tab.id} - registering listener`);
          } catch {}
          const actualEnv: Required<ProviderEnv> = {
            terminal: normalizeTerminalMode(openRes.terminal || visibleExecEnv.terminal),
            distro: String(openRes.distro || visibleExecEnv.distro || ""),
          };
          if (actualEnv.terminal !== visibleExecEnv.terminal || String(actualEnv.distro || "").toLowerCase() !== String(visibleExecEnv.distro || "").toLowerCase())
            tab.name = buildConsoleTabNameForEnv(actualEnv, targetProject.id);
          await notifyPtyFallbackIfNeeded({ providerId, requestedEnv: visibleExecEnv, actualEnv, fallbackReason: openRes.fallbackReason });
          tabExecEnvByTabRef.current[tab.id] = actualEnv;
          geminiWindowsEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWindowsEditorReady;
          geminiWslEditorReadyByTabRef.current[tab.id] = launchEnv.geminiWslEditorReady;
          geminiExternalEditorShortcutByTabRef.current[tab.id] = launchEnv.geminiExternalEditorShortcut;
          ptyId = openRes.id;
        } catch (err) {
          console.warn('executeResume failed', err);
          alert(String(t('history:resumeFailed', { error: String((err as any)?.message || err) })));
          return false;
        }
        // 保留发给 CLI 的环境标签，只给界面上的标签页赋历史名称。
        const historyTitle = historyTabTitle(session, historyCustomTitlesRef.current.get(historyCustomTitleKey(session)));
        if (historyTitle) {
          tab.name = historyTitle;
          tab.nameSource = "history";
        }
        if (tab.historySessionId) agentSessionIdByTabRef.current[tab.id] = tab.historySessionId;
        registerTabProject(tab.id, targetProject.id);
        setTabsByProject((m) => ({ ...m, [targetProject.id]: [...(m[targetProject.id] || []), tab] }));
        setActiveTab(tab.id, { projectId: targetProject.id, focusMode: 'immediate', allowDuringRename: true, delay: 0 });
        try {
          setCenterMode('console', targetProject.id);
          requestAnimationFrame(() => {
            try { scheduleFocusForTab(tab.id, { immediate: true, allowDuringRename: true }); } catch {}
          });
        } catch {}
        if (ptyId) {
          ptyByTabRef.current[tab.id] = ptyId;
          setPtyByTab((m) => ({ ...m, [tab.id]: ptyId }));
          ptyAliveRef.current[tab.id] = true;
          setPtyAlive((m) => ({ ...m, [tab.id]: true }));
          armResumeCompletionGuard(tab.id, providerId);
          registerPtyForTab(tab.id, ptyId);
          try {
            await (window as any).host?.utils?.perfLog?.(`[ui] history.resume pty=${ptyId} tab=${tab.id} - listener registered`);
          } catch {}
          try { tm.setPty(tab.id, ptyId); } catch (err) { console.warn('tm.setPty failed', err); }
          tm.scrollToBottom(tab.id, {
            followOutput: true,
            source: "history-resume",
          });
        }
        try { window.host.projects.touch(targetProject.id); } catch {}
        // 内存也更新最近使用时间，并抑制历史面板自动切换
        markProjectUsed(targetProject.id);
        return true;
	      }
	      const res: any = await (window.host.utils as any).openExternalConsole({
	        terminal: visibleExecEnv.terminal,
	        wslPath: targetProject.wslPath,
	        winPath: targetProject.winPath,
	        distro: visibleExecEnv.distro,
	        startupCmd,
	        title: getProviderLabel(providerId),
	        providerId,
	      });
	      if (!(res && res.ok)) throw new Error(res?.error || 'failed');
      return true;
    } catch (err) {
      console.warn('executeResume failed', err);
      try {
        await (window as any).host?.utils?.perfLog?.(`[ui] history.resume ${mode} error ${String((err as any)?.stack || err)}`);
      } catch {}
      alert(String(t('history:resumeFailed', { error: String((err as any)?.message || err) })));
      return false;
    }
	  };

	  const requestResume = async (session: HistorySession, mode: ResumeExecutionMode = 'internal', options?: { skipPrompt?: boolean; forceLegacyCli?: boolean }): Promise<'prompt' | 'ok' | 'blocked-shell' | 'error'> => {
	    const filePath = session.filePath;
	    if (!filePath) return 'error';
      const resumeRequestKey = `${mode}:${options?.forceLegacyCli ? "legacy" : "normal"}:${filePath}`;
      if (pendingResumeRequestKeysRef.current.has(resumeRequestKey))
        return 'ok';
      pendingResumeRequestKeysRef.current.add(resumeRequestKey);
      try {
	    const env = resolveResumeEnv(session);
	    const isLegacy = session.resumeMode === 'legacy';
	    const allowSelectedProjectFallback = historyScopeDescriptor.effectiveScope === 'current_project';
	    const enforceShell = !isLegacy && !options?.forceLegacyCli;
	    if (enforceShell) {
	      const sessionShell = session?.runtimeShell === 'windows' ? 'windows' : (session?.runtimeShell === 'wsl' ? 'wsl' : null);
	      if (sessionShell) {
	        const mismatch = sessionShell === 'wsl' ? env.terminal !== 'wsl' : !isWindowsLike(env.terminal as any);
	        if (mismatch) {
	          const expected = toShellLabel(sessionShell === 'wsl' ? 'wsl' : 'windows');
	          const current = toShellLabel(env.terminal as any);
	          setBlockingNotice({ type: 'shell-mismatch', expected, current });
	          return 'blocked-shell';
	        }
	      }
	    }
	    const needPrompt = !options?.forceLegacyCli && !options?.skipPrompt && isLegacy;
	    if (needPrompt) {
	      setLegacyResumePrompt({ session, mode });
	      return 'prompt';
		    }
	      const { project, projectMatch } = await resolveHistoryActionTargetAsync(filePath, session, {
	        allowSelectedProjectFallback,
	      });
	      if (!project) {
	        alert(String(t('history:resumeFailed', { error: t('history:resumeTargetProjectMissing', '无法定位该会话所属项目') })));
	        return 'error';
	      }
	      if (!projectMatch && !allowSelectedProjectFallback) {
	        alert(String(t('history:resumeFailed', { error: t('history:resumeTargetProjectMissing', '无法定位该会话所属项目') })));
	        return 'error';
	      }
	      if (projectMatch) syncHistoryTargetProjectSelection(project, projectMatch);
	    const useLegacy = !!options?.forceLegacyCli || isLegacy;
	    const ok = await executeResume(session, filePath, mode, env, useLegacy, project);
	    return ok ? 'ok' : 'error';
      } finally {
        pendingResumeRequestKeysRef.current.delete(resumeRequestKey);
      }
	  };

  const cancelLegacyResume = () => {
    if (legacyResumeLoading) return;
    setLegacyResumePrompt(null);
  };

  const confirmLegacyResume = async () => {
    if (!legacyResumePrompt || legacyResumeLoading) return;
    const payload = legacyResumePrompt;
    setLegacyResumeLoading(true);
    try {
      const status = await requestResume(payload.session, payload.mode, { skipPrompt: true, forceLegacyCli: true });
      if (status === 'blocked-shell') return;
	      if (status === 'error') {
	        if (payload.mode === 'external') {
	          const env = resolveResumeShellLabel(payload.session);
	          setBlockingNotice({ type: 'external-console', env });
	        } else {
	          console.warn('legacy resume failed');
	        }
      }
    } finally {
      setLegacyResumeLoading(false);
      setLegacyResumePrompt(null);
    }
  };
  /**
   * 解析当前详情面板所选历史记录，便于在无当前项目时仍提供正确的项目上下文。
   */
  const selectedHistorySessionForDetail = useMemo(() => {
    if (!selectedHistoryId) return null;
    return historySessions.find((item) => item.id === selectedHistoryId) || null;
  }, [historySessions, selectedHistoryId]);
  /**
   * 为历史详情计算项目根路径；当前项目范围下允许回退到已选项目，避免旧会话因归属推断不完整而丢失上下文。
   */
  const selectedHistoryDetailProject = useMemo(() => {
    if (!selectedHistorySessionForDetail) return selectedProject;
    return resolveHistoryActionTarget(
      selectedHistorySessionForDetail.filePath || selectedHistorySessionForDetail.id,
      selectedHistorySessionForDetail,
      { allowSelectedProjectFallback: historyScopeDescriptor.effectiveScope === "current_project" },
    ).project;
  }, [historyScopeDescriptor.effectiveScope, resolveHistoryActionTarget, selectedHistorySessionForDetail, selectedProject]);

  /**
   * 打开当前历史详情实际所属项目的 Git 工作台。
   */
  const openSelectedHistoryGitWorkbench = useCallback((): void => {
    const projectId = selectedHistoryDetailProject?.id;
    if (!projectId) return;
    setSelectedProjectId(projectId);
    openGitWorkbenchTabForProjectId(projectId);
  }, [openGitWorkbenchTabForProjectId, selectedHistoryDetailProject?.id]);

  const matchedHistorySessions = useMemo(
    () => {
      if (!historySearchText) return historySessions;
      const summary = activeHistorySearch?.sessions || [];
      const local = activeHistorySearch?.summaryPending
        ? historySessions.slice(0, HISTORY_PAGE_INITIAL_LIMIT).filter((item) => matchesHistorySessionSummary(item, historySearchText, historyCustomTitles.get(historyCustomTitleKey(item)))) : [];
      if (!activeHistoryBodySearch?.sessions.length && !local.length) return summary;
      const matches = new Map<string, HistorySession>();
      for (const session of activeHistoryBodySearch?.sessions || []) matches.set(historySessionKey(session), session);
      for (const session of local) matches.set(historySessionKey(session), session);
      for (const session of summary) matches.set(historySessionKey(session), session);
      return Array.from(matches.values()).sort(compareHistorySessions);
    },
    [historySessions, historySearchText, activeHistorySearch, activeHistoryBodySearch, HISTORY_PAGE_INITIAL_LIMIT, historyCustomTitles],
  );
  // 仅看收藏时再做一次本地过滤，覆盖取消收藏后的即时移除。
  const visibleHistorySessions = useMemo(
    () => {
      const sessions = historyFavoritesOnly ? matchedHistorySessions.filter(isHistoryFavorite) : matchedHistorySessions;
      return historySearchText ? sessions.slice(0, HISTORY_SESSION_SEARCH_LIMIT) : sessions;
    },
    [historyFavoritesOnly, matchedHistorySessions, historySearchText, isHistoryFavorite],
  );
  const historySessionTree = useMemo(() => buildHistorySessionTree(showHistoryPanel ? visibleHistorySessions : []), [showHistoryPanel, visibleHistorySessions]);

  const timelineGroups = useMemo<HistoryTimelineGroup[]>(() => {
    const baseNow = historyNow;
    const mp = new Map<string, HistoryTimelineGroup>();
    const labelOf = (bucket: HistoryTimelineBucket, anchor: Date | null, count: number): string => {
      switch (bucket) {
        case 'today':
          return t('history:groupToday') as string;
        case 'yesterday':
          return t('history:groupYesterday') as string;
        case 'last7':
          return t('history:groupLast7Days') as string;
        case 'month': {
          const ref = anchor || baseNow;
          const monthText = monthFormatter.format(ref);
          return t('history:groupEarlierInMonth', { month: monthText, year: ref.getFullYear(), count }) as string;
        }
        default:
          return t('history:groupUnknown') as string;
      }
    };
    for (const { session: s } of historySessionTree.roots) {
      const meta = resolveHistoryTimelineMeta(s, baseNow);
      const key = meta.key;
      const group =
        mp.get(key) ||
        { key, label: '', bucket: meta.bucket, anchor: meta.anchor || null, latest: Number.NEGATIVE_INFINITY, sessions: [], latestTitle: undefined, latestRaw: undefined };
      group.anchor = group.anchor || meta.anchor || null;
      group.sessions.push(s);
      const anchor = historySessionDate(s);
      let ts = 0;
      if (anchor && !isNaN(anchor.getTime())) ts = anchor.getTime();
      else if (s.date) {
        const iso = new Date(s.date);
        if (!isNaN(iso.getTime())) ts = iso.getTime();
      }
      if (ts >= group.latest) {
        group.latest = ts;
        group.latestTitle = s.title;
        group.latestRaw = String(s.date || s.rawDate || '');
      }
      mp.set(key, group);
    }
    const sorted = Array.from(mp.values()).sort((a, b) => b.latest - a.latest);
    for (const g of sorted) {
      g.label = labelOf(g.bucket, g.anchor, g.sessions.length);
      g.sessions.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    }
    return sorted;
  }, [historySessionTree, todayKey, monthFormatter, t, historyNow]);

  const historySessionById = useMemo(() => {
    const sessions = new Map<string, HistorySession>();
    for (const session of historySessions) sessions.set(String(session.id || "").trim().toLowerCase(), session);
    return sessions;
  }, [historySessions]);
  const shouldShowHistoryProjectLabel = historyScopeDescriptor.effectiveScope !== "current_project";
  const historyScopeOptions = useMemo<HistoryScopeOption[]>(() => ([
    {
      value: "current_project",
      label: t("history:scopeCurrentProject", "当前项目"),
      Icon: FolderOpen,
    },
    {
      value: "project_group",
      label: t("history:scopeProjectGroup", "项目组"),
      Icon: GitMerge,
      disabled: !selectedProject,
    },
    {
      value: "all_sessions",
      label: t("history:scopeAllSessions", "全部会话"),
      Icon: HistoryIcon,
    },
  ]), [selectedProject, t]);
  const activeHistoryScopeOption = historyScopeOptions.find((item) => item.value === historyScopeControlValue) || historyScopeOptions[historyScopeOptions.length - 1];

  type HistorySidebarRow = { key: string; group: HistoryTimelineGroup } & (
    { kind: "group"; expanded: boolean } |
    { kind: "session"; node: HistorySessionTreeNode<HistorySession>; depth: number; treeExpanded: boolean }
  );
  const historySidebarScrollRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (historySidebarScrollRef.current) historySidebarScrollRef.current.scrollTop = 0;
  }, [historySearchKey, showHistoryPanel]);
  /** 保持行键稳定，让离屏行卸载后仍能复用已测量的高度。 */
  const getHistorySidebarRowKey = useCallback((row: HistorySidebarRow) => row.key, []);
  /** 分组标题和会话行的基础高度不同。 */
  const estimateHistorySidebarRowHeight = useCallback((row: HistorySidebarRow) => row.kind === "group" ? 54 : 34, []);
  const historySidebarRows = useMemo(() => {
    const rows: HistorySidebarRow[] = [];
    for (const group of timelineGroups) {
      const expanded = !!historySearchText || (expandedGroups[group.key] ?? selectedHistoryDir === group.key);
      rows.push({ kind: "group", key: `group:${group.key}`, group, expanded });
      if (!expanded) continue;
      for (const session of group.sessions) {
        const node = historySessionTree.byId.get(String(session.id || "").trim().toLowerCase());
        if (!node) continue;
        const treeKey = String(node.session.id || "").trim().toLowerCase();
        const treeExpanded = !!historySearchText || (expandedHistoryAgentTrees[treeKey] ?? historySessionTreeSome(node, (child) => child.id === selectedHistoryId));
        rows.push({ kind: "session", key: `row:${historySessionKey(node.session)}`, group, node, depth: 0, treeExpanded });
        if (!treeExpanded) continue;
        for (const { node: child, depth } of flattenHistorySessionDescendants(node))
          rows.push({ kind: "session", key: `row:${historySessionKey(child.session)}`, group, node: child, depth, treeExpanded: false });
      }
    }
    return rows;
  }, [timelineGroups, historySearchText, expandedGroups, selectedHistoryDir, historySessionTree, expandedHistoryAgentTrees, selectedHistoryId]);

  const HistorySidebar = (
    <div className="grid h-full min-h-0 min-w-0 grid-rows-[auto_auto_auto_1fr] overflow-hidden border-l bg-white/70 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/60">
      {/* Header with enhanced modern styling */}
      <div className="flex min-w-0 items-center justify-between border-b border-slate-100 pl-3 pr-16 pb-5 pt-3 dark:border-slate-700/50">
        <div className="flex min-w-0 items-center gap-2 font-medium">
          <HistoryIcon className="h-4 w-4 shrink-0" />
          <span className="truncate">{t('history:panelTitle')}</span>
        </div>
      </div>

      {/* 历史搜索工具栏：搜索框与范围切换共用同一条工具栏 */}
      <div className="min-w-0 px-3 py-2">
        <div className="relative flex min-w-0 items-center">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--cf-text-muted)]" />
          <Input
            value={historyQuery}
            maxLength={512}
            onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setHistoryQuery((e.target as any).value)}
            placeholder={t('history:searchPlaceholder') as string}
            title={t('history:searchPlaceholderHint') as string}
            className="h-9 min-w-0 rounded-apple border-[var(--cf-border)] bg-[var(--cf-surface-solid)] pl-9 pr-9 text-[13px] transition-all hover:border-[var(--cf-border-strong)] focus:border-[var(--cf-accent)]/40 focus:ring-4 focus:ring-[var(--cf-accent)]/10 dark:bg-slate-800/40"
            data-cf-hover-shortcuts-ignore="true"
            onKeyDown={(e: React.KeyboardEvent<any>) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && historySearchText && visibleHistorySessions[0])
                openHistorySidebarSession(visibleHistorySessions[0]);
            }}
          />
          <div className="absolute right-1 top-1/2 -translate-y-1/2">
            <DropdownMenu>
              <DropdownMenuTrigger>
                <button
                  type="button"
                  className={cn(
                    "relative flex h-7 w-7 items-center justify-center rounded-apple-sm transition-all hover:bg-[var(--cf-surface-hover)] hover:text-[var(--cf-text-primary)] focus-visible:outline-none active:scale-95",
                    historyFavoritesOnly ? "text-[var(--cf-accent)]" : "text-[var(--cf-text-muted)]",
                  )}
                  title={`${t("history:scopeHint", "选择历史搜索范围") as string}：${activeHistoryScopeOption.label}${historyFavoritesOnly ? ` · ${t("history:favoritesOnly") as string}` : ""}`}
                  aria-label={t("history:scopeHint", "选择历史搜索范围") as string}
                >
                  <SlidersHorizontal className="h-4 w-4" />
                  {historyFavoritesOnly ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--cf-accent)]" /> : null}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="!w-40 p-1 shadow-apple-lg border-[var(--cf-border)] backdrop-blur-apple">
                {historyScopeOptions.map((option) => (
                  <DropdownMenuItem
                    key={option.value}
                    className={cn(
                      "flex items-center gap-2 rounded-apple-sm px-2 py-1.5 text-[12px] leading-tight transition-colors",
                      option.disabled && "pointer-events-none opacity-50",
                      historyScopeControlValue === option.value ? "bg-[var(--cf-accent-light)]" : "hover:bg-[var(--cf-surface-hover)]",
                    )}
                    onClick={() => {
                      if (option.disabled) return;
                      setHistorySearchScope(option.value);
                    }}
                  >
                    <div className="flex h-4 w-4 shrink-0 items-center justify-center">
                      {historyScopeControlValue === option.value ? (
                        <Check className="h-3.5 w-3.5 text-[var(--cf-accent)]" />
                      ) : null}
                    </div>
                    <div
                      className={cn(
                        "flex-1 truncate",
                        historyScopeControlValue === option.value ? "font-apple-medium text-[var(--cf-text-primary)]" : "text-[var(--cf-text-secondary)]",
                      )}
                    >
                      {option.label}
                    </div>
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className={cn(
                    "flex items-center gap-2 rounded-apple-sm px-2 py-1.5 text-[12px] leading-tight transition-colors",
                    historyFavoritesOnly ? "bg-[var(--cf-accent-light)]" : "hover:bg-[var(--cf-surface-hover)]",
                  )}
                  onClick={() => setHistoryFavoritesOnly((v) => !v)}
                >
                  <div className="flex h-4 w-4 shrink-0 items-center justify-center">
                    {historyFavoritesOnly ? <Check className="h-3.5 w-3.5 text-[var(--cf-accent)]" /> : null}
                  </div>
                  <div
                    className={cn(
                      "flex-1 truncate",
                      historyFavoritesOnly ? "font-apple-medium text-[var(--cf-text-primary)]" : "text-[var(--cf-text-secondary)]",
                    )}
                  >
                    {t("history:favoritesOnly")}
                  </div>
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="flex items-center gap-2 px-2 py-1.5 text-[12px]"
                  role="menuitemcheckbox"
                  aria-checked={historyContentSearch}
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      event.currentTarget.click();
                    }
                  }}
                  onClick={() => setHistoryContentSearch((value) => !value)}
                >
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                    {historyContentSearch ? <Check className="h-3.5 w-3.5 text-[var(--cf-accent)]" /> : null}
                  </span>
                  {t("history:searchContent")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
      <ScrollArea ref={historySidebarScrollRef} className="history-scroll-area relative h-full min-h-0 min-w-0 px-2 pb-2"
        tabIndex={0}
        aria-label={t("history:panelTitle") as string}
        onScroll={(event) => {
          // 切换范围时重置滚动条，不代表用户请求复核磁盘。
          if (!historySummaryPending) continueHistoryBrowsing(event.currentTarget);
        }}
        onWheel={(event) => { if (event.deltaY > 0) continueHistoryBrowsing(event.currentTarget); }}
        onKeyDown={(event) => {
          if (event.target === event.currentTarget && ["ArrowDown", "PageDown", "End"].includes(event.key)) continueHistoryBrowsing(event.currentTarget);
        }}
      >
        <div className="min-w-0 space-y-1 pt-2">
          {historySearchText && (
            <div className="space-y-1 px-2 py-1 text-xs text-[var(--cf-text-muted)]" role="status">
              {!activeHistorySearch ? <div>{t("history:searchPending")}</div> : null}
              {activeHistorySearch?.summaryPending ? <div>{t("history:searchSummaryPending")}</div> : null}
              {activeHistorySearch?.error ? <div>{t("history:searchFailed")}</div> : null}
              {historyContentSearch ? (
                <div>{t(`history:searchContentStatus.${activeHistoryBodySearch?.bodyStatus ?? "pending"}`)}</div>
              ) : null}
              {!activeHistorySearch?.summaryPending && (!historyContentSearch || (activeHistoryBodySearch && activeHistoryBodySearch.bodyStatus !== "partial"))
                && (activeHistorySearch?.searchLimited || activeHistoryBodySearch?.searchLimited || matchedHistorySessions.length > HISTORY_SESSION_SEARCH_LIMIT)
                ? <div>{t("history:searchLimited")}</div> : null}
            </div>
          )}
          <div className="[&_[data-history-virtual-key]]:!pb-0.5">
            <VirtualizedList items={historySidebarRows} scrollContainerRef={historySidebarScrollRef}
              viewportKey={historySearchKey} preserveItemPosition getItemKey={getHistorySidebarRowKey} getEstimatedItemHeight={estimateHistorySidebarRowHeight}
              estimateItemHeight={34} overscan={220} renderItem={(row) => {
              const g = row.group;
              if (row.kind === "group") {
                const { expanded } = row;
                const target = g.sessions[0] || null;
                const latestLabel = target ? toLocalDisplayTime(target) : '';
                const isSelectedGroup = selectedHistoryDir === g.key;
                const headerButtonClass = `group flex min-w-0 items-center gap-2 overflow-hidden px-2 py-1.5 w-full text-left border border-transparent outline-none focus:outline-none transition-colors ${
                isSelectedGroup
                  ? 'bg-slate-100 border-slate-200/60 text-[var(--cf-text-primary)] font-medium dark:bg-slate-800/80 dark:border-slate-700 dark:text-[var(--cf-text-primary)]'
                  : 'bg-transparent text-[var(--cf-text-secondary)] hover:bg-slate-100 hover:border-slate-200/40 dark:hover:bg-slate-800/60 dark:hover:border-slate-600/30'
                } rounded-lg`;

                return (
                  <button
                    className={headerButtonClass}
                    disabled={!!historySearchText}
                    aria-expanded={expanded}
                    onClick={() => {
                      setExpandedGroups((m) => ({ ...m, [g.key]: !expanded }));
                    }}
                  >
                    <div
                      className="h-5 w-5 flex items-center justify-center rounded hover:bg-slate-200/50 dark:hover:bg-slate-700/50 shrink-0"
                      aria-label={historySearchText ? undefined : t(expanded ? 'history:collapse' : 'history:expand') as string}
                      onClick={(e) => {
                        if (historySearchText) return;
                        e.stopPropagation();
                        setExpandedGroups((m) => ({ ...m, [g.key]: !expanded }));
                      }}
                    >
                      {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="font-medium max-w-full truncate" title={g.label}>
                        {clampText(g.label, HISTORY_TITLE_MAX_CHARS)}
                      </div>
                      <div className="mt-0 block max-w-full truncate text-[11px] text-slate-500" title={g.latestRaw || latestLabel}>{latestLabel}</div>
                    </div>

                  </button>
                );
              }
              const { node, depth, treeExpanded } = row;
              const s = node.session;
              const projectMatch = resolveHistorySessionProjectMatch(s);
              const anchor = historySessionDate(s);
              const absoluteLabel = anchor ? formatAsLocal(anchor) : timeFromFilename(s.filePath);
              const active = selectedHistoryId === s.id;
              const previewSource = historySessionLabel(s, historyCustomTitles.get(historyCustomTitleKey(s))) || s.filePath || '';
              const providerIconSrc = getProviderIconSrc(s.providerId, providerItemById, themeMode);
              const relativeLabel = describeRelativeAge(anchor, historyNow) || '--';
              const relationship = s.providerId === "codex" ? s.codexRelationship : undefined;
              const relationParts = relationship?.kind === "subagent"
                ? [t('history:subagent'), relationship.agentRole, relationship.agentNickname].filter(Boolean)
                : [];
              const parentId = String(relationship?.parentThreadId || "").trim().toLowerCase();
              const parentSession = parentId ? historySessionById.get(parentId) : undefined;
              const parentLabel = parentSession
                ? (historySessionLabel(parentSession, historyCustomTitles.get(historyCustomTitleKey(parentSession))) || parentSession.id)
                : (parentId ? `…${parentId.slice(-8)}` : "");
              const fromParentText = depth === 0 && relationship?.kind === "subagent" && parentLabel
                ? String(t('history:fromParent', { parent: parentLabel }))
                : "";
              const tooltip = [absoluteLabel, projectMatch?.projectName, previewSource].filter(Boolean).join('  ');
              const itemClass = `min-w-0 flex-1 overflow-hidden rounded px-2 py-0.5 text-left text-xs border outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--cf-accent)] ${
                active
                  ? 'bg-slate-200 border-slate-300 dark:bg-slate-700 dark:border-slate-600 dark:text-slate-100'
                  : 'bg-transparent border-transparent text-slate-800 dark:text-slate-200 hover:bg-slate-100 hover:border-slate-200 dark:hover:bg-slate-900/40 dark:hover:border-slate-700'
              }`;
              const canToggleTree = !historySearchText && depth === 0 && node.descendantCount > 0;
              const treeLabel = treeExpanded ? (t('history:collapse') as string) : (t('history:expand') as string);
              return (
                <div
                  key={s.filePath || s.id}
                  className="flex min-w-0 items-start gap-px pr-2"
                  style={{ paddingLeft: `${8 + (depth > 0 ? 13 + Math.min(depth - 1, 5) * 12 : 0)}px` }}
                >
                  {canToggleTree ? (
                    <button
                      type="button"
                      className="flex h-3 w-3 shrink-0 self-center items-center justify-center rounded p-0 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                      title={treeLabel}
                      aria-label={treeLabel}
                      aria-expanded={treeExpanded}
                      onClick={() => {
                        const key = String(s.id || '').trim().toLowerCase();
                        setExpandedHistoryAgentTrees((current) => ({ ...current, [key]: !treeExpanded }));
                      }}
                    >
                      {treeExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    </button>
                  ) : null}
                  <button
                  data-cf-history-row-id={s.id}
                  data-cf-history-group-key={g.key}
                  onClick={() => openHistorySidebarSession(s, g.key)}
                  onKeyDown={(e) => {
                    if (e.key !== "F2" || e.repeat) return;
                    e.preventDefault();
                    setHistoryRenameTarget(s);
                  }}
                  onContextMenu={(e) => { e.preventDefault(); setHistoryCtxMenu({ show: true, x: e.clientX, y: e.clientY, item: s, groupKey: g.key }); }}
                  onMouseEnter={() => { hoveredHistoryShortcutRef.current = { item: s, groupKey: g.key }; }}
                  onMouseLeave={() => {
                    const cur = hoveredHistoryShortcutRef.current;
                    if (cur?.item?.id === s.id) hoveredHistoryShortcutRef.current = null;
                  }}
                  className={itemClass}
                  title={tooltip}
                >
                  <div className="flex min-w-0 items-center justify-between gap-2 overflow-hidden">
                    <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                      {providerIconSrc ? <img src={providerIconSrc} className="h-3.5 w-3.5 shrink-0 opacity-90" alt={s.providerId} /> : null}
                      <div className="min-w-0 flex-1">
                        <span
                          className={`block min-w-0 truncate text-sm leading-5 ${active ? 'text-slate-900 dark:text-slate-50 font-medium' : 'text-slate-800 dark:text-slate-200'}`}
                          title={previewSource || absoluteLabel || '--'}
                        >
                          {previewSource || absoluteLabel || '--'}
                        </span>
                        {relationParts.length > 0 && (
                          <span className="mt-0.5 inline-block max-w-full truncate rounded border border-slate-200 bg-slate-50 px-1 text-[10px] leading-4 text-slate-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400">
                            {relationParts.join(' · ')}
                          </span>
                        )}
                        {relationship?.kind === "subagent" && fromParentText ? (
                          <span className="block min-w-0 truncate text-[10px] leading-4 text-slate-500 dark:text-slate-400" title={fromParentText}>
                            {fromParentText}
                          </span>
                        ) : null}
                        {shouldShowHistoryProjectLabel && projectMatch?.projectName ? (
                          <span
                            className={`block min-w-0 truncate text-[10px] leading-4 ${active ? 'text-slate-600 dark:text-slate-400' : 'text-slate-500 dark:text-slate-400'}`}
                            title={projectMatch.projectName}
                          >
                            {projectMatch.projectName}
                          </span>
                        ) : null}
                        {bodyMatchedHistorySessions.has(historySessionPageCursor(s).key) ? (
                          <span className="block truncate text-[10px] leading-4 text-[var(--cf-accent)]">{t("history:searchContentMatch")}</span>
                        ) : null}
                      </div>
                    </div>
                    {isHistoryFavorite(s) ? (
                      <Star className="h-3 w-3 shrink-0 fill-current text-slate-400 dark:text-slate-500" aria-label={t('history:favorited') as string} />
                    ) : null}
                    <span
                      className={`max-w-[4.75rem] shrink-0 truncate text-right text-[11px] ${active ? 'text-slate-600 dark:text-slate-400' : 'text-slate-500 dark:text-slate-400'}`}
                      title={relativeLabel}
                    >
                      {relativeLabel}
                    </span>
                  </div>
                </button>
                </div>
              );
            }} />
          </div>
          {!historySearchText && (historyHasMore || historySummaryPending) && (
            <div className="px-2 py-1">
              {historySummaryPending && !historyHasMore && !historyLoadingMore ? (
                <div role="status" className="py-1 text-xs text-[var(--cf-text-muted)]">{t("history:searchSummaryPending")}</div>
              ) : null}
              {!historyLoadingMore && (historyLoadMoreFailed || historySummaryPending) ? (
                <Button variant="outline" className="w-full h-8 text-xs" onClick={() => { void loadMoreHistorySessions(); }}>
                  {t(historyLoadMoreFailed ? "history:retryLoadMore" : "history:loadHistoryNow")}
                </Button>
              ) : <div role="status" className="py-1 text-center text-xs text-[var(--cf-text-muted)]">
                {t(historyLoadingMore ? "history:loading" : "history:scrollForMore")}
              </div>}
            </div>
          )}
          {!historySearchText && visibleHistorySessions.length === 0 && !historyLoading && !historySummaryPending && (
            <div className="px-4 py-8 text-center">
              <div className="mb-3 flex justify-center">
                <div className="p-3 rounded-xl bg-slate-100/60 dark:bg-slate-800/60">
                  {historyFavoritesOnly
                    ? <Star className="h-6 w-6 text-[var(--cf-text-muted)]" />
                    : <FileClock className="h-6 w-6 text-[var(--cf-text-muted)]" />}
                </div>
              </div>
              {/* 按设计要求：当前筛选范围无历史时，统一展示固定提示文案。 */}
              <div className="text-sm text-[var(--cf-text-muted)] font-apple-medium">{historyFavoritesOnly ? t('history:favoritesEmpty') : t('history:empty')}</div>
              {historyFavoritesOnly ? (
                <div className="mt-1 text-xs text-[var(--cf-text-muted)]">{t('history:favoritesEmptyHint')}</div>
              ) : null}
            </div>
          )}
          {historySearchText && activeHistorySearch && !activeHistorySearch.error && !activeHistorySearch.summaryPending
            && (!historyContentSearch || (activeHistoryBodySearch && activeHistoryBodySearch.bodyStatus !== "partial")) && visibleHistorySessions.length === 0 && (
            <div className="px-4 py-8 text-center">
              <div className="mb-3 flex justify-center">
                <div className="p-3 rounded-xl bg-slate-100/60 dark:bg-slate-800/60">
                  <Search className="h-6 w-6 text-[var(--cf-text-muted)]" />
                </div>
              </div>
              <div className="text-sm text-[var(--cf-text-muted)] font-apple-medium">{t('history:noMatch')}</div>
            </div>
          )}
        </div>
      </ScrollArea>

      {/* 退出确认弹窗（优化版：简洁自然） */}
      <Dialog
        open={quitConfirm.open}
        onOpenChange={(open) => {
          if (!open) {
            void respondQuitConfirm(false);
            try { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
            try { document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true } as any)); } catch {}
            return;
          }
          setQuitConfirm((prev) => ({ ...prev, open: true }));
        }}
      >
        <DialogContent className="max-w-[400px] p-6 border border-[var(--cf-border)] bg-[var(--cf-surface)] shadow-2xl sm:rounded-xl">
          <div className="flex flex-col gap-5">
            <div className="flex gap-4 items-start">
              <TriangleAlert className="h-6 w-6 text-[var(--cf-yellow)] mt-0.5 shrink-0" />
              <div className="flex-1">
                <DialogTitle className="text-lg font-semibold leading-none mb-2">
                  {t("common:quitConfirm.title")}
                </DialogTitle>
                <div className="text-sm text-[var(--cf-text-muted)] space-y-1">
                  <p className="leading-normal">{t("common:quitConfirm.message", { count: quitConfirm.count })}</p>
                  <p className="text-xs opacity-70 leading-normal">{t("common:quitConfirm.detail")}</p>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 mt-1">
              <Button variant="outline" className="h-9 px-4 min-w-[80px]" onClick={() => { void respondQuitConfirm(false); }}>
                {t("common:cancel")}
              </Button>
              <Button variant="danger" className="h-9 px-4 min-w-[80px]" onClick={() => { void respondQuitConfirm(true); }}>
                {t("common:quitConfirm.quit")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 历史删除确认弹窗（非阻塞） */}
      <Dialog open={confirmDelete.open} onOpenChange={(v) => {
        if (!v && confirmDelete.deleting) return;
        setConfirmDelete((m) => ({ ...m, open: v }));
        if (!v) {
          try { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
          try { document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true } as any)); } catch {}
        }
      }}>
        <DialogContent className={confirmDelete.plan && confirmDelete.plan.items.length > 1 ? "max-w-lg" : "max-w-sm"}>
          <DialogHeader>
            <DialogTitle>
              {confirmDelete.plan && confirmDelete.plan.items.length > 1 ? t('history:relationDeleteTitle') : t('settings:cleanupConfirm.title')}
            </DialogTitle>
            <DialogDescription>
              {confirmDelete.planning ? (
                <span className="flex items-center gap-2 py-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('history:checkingRelations')}
                </span>
              ) : confirmDelete.relationCheckFailed ? (
                <span className="flex items-start gap-2 py-2 text-amber-700 dark:text-amber-300">
                  <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  {t('history:relationCheckFailed')}
                </span>
              ) : confirmDelete.plan && confirmDelete.plan.items.length > 1 ? (
                <span>{t('history:relationDeleteDesc', { count: confirmDelete.plan.items.length })}</span>
              ) : (
                <span>{t('history:confirmPermanentDelete')}</span>
              )}
              {!confirmDelete.planning && confirmDelete.plan && confirmDelete.plan.items.length > 1 ? (
                <div className="mt-3 space-y-3 text-left">
                  <div className="max-h-64 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-2 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
                    {confirmDelete.plan.items.map((planItem) => {
                      const relation = planItem.relationship;
                      const meta = [relation.agentRole, relation.agentNickname].filter(Boolean).join(' · ');
                      const isTarget = planItem.id === confirmDelete.plan?.targetId;
                      return (
                        <div
                          key={planItem.filePath}
                          className={`flex min-w-0 items-start gap-2 rounded px-2 py-1.5 text-xs ${isTarget ? 'bg-white shadow-sm dark:bg-slate-800' : ''}`}
                          style={{ paddingLeft: `${8 + Math.min(planItem.depth, 6) * 18}px` }}
                        >
                          <span className="mt-0.5 shrink-0 text-slate-400">{planItem.depth === 0 ? '●' : '└'}</span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-[var(--cf-text-primary)]" title={planItem.title}>
                              {planItem.title}
                            </span>
                            <span className="block truncate text-[10px] text-slate-500">
                              {planItem.depth === 0 ? t('history:mainAgent') : t('history:subagent')}
                              {meta ? ` · ${meta}` : ''}
                              {isTarget ? ` · ${t('history:currentSession')}` : ''}
                            </span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {confirmDelete.item?.codexRelationship?.kind === "subagent" ? (
                    <p className="text-xs text-slate-500">{t('history:relationDeleteFromSubagent')}</p>
                  ) : null}
                  {confirmDelete.plan.externalReferenceIds.length > 0 ? (
                    <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
                      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{t('history:externalReferenceWarning', { count: confirmDelete.plan.externalReferenceIds.length })}</span>
                    </div>
                  ) : null}
                </div>
              ) : !confirmDelete.planning && !confirmDelete.relationCheckFailed && confirmDelete.item ? (
                <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)]">
                  <div className="font-semibold text-[var(--cf-text-primary)] mb-1 truncate">
                    {confirmDelete.item.title || t('history:untitledSessionTitle')}
                  </div>
                  {confirmDelete.item.preview && (
                    <div className="line-clamp-3 opacity-80 whitespace-pre-wrap font-mono text-[11px]">
                      {confirmDelete.item.preview}
                    </div>
                  )}
                </div>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button variant="outline" disabled={confirmDelete.deleting} onClick={() => setConfirmDelete((m) => ({ ...m, open: false }))}>
              {t('common:cancel')}
            </Button>
            <Button
              variant="secondary"
              disabled={confirmDelete.deleting || confirmDelete.planning}
              className="border border-red-200 text-red-600 hover:bg-red-50 dark:border-[var(--cf-red-light)] dark:text-[var(--cf-red)] dark:hover:bg-[var(--cf-red-light)]"
              onClick={() => { void executeHistoryDelete('current'); }}
            >
              {confirmDelete.deleting && confirmDelete.deletingMode === 'current' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
              {confirmDelete.deleting && confirmDelete.deletingMode === 'current'
                ? t('history:deletingPermanently')
                : confirmDelete.plan && confirmDelete.plan.items.length > 1 ? t('history:deleteCurrentOnly') : t('settings:cleanupConfirm.confirm')}
            </Button>
            {confirmDelete.plan && confirmDelete.plan.items.length > 1 ? (
              <Button
                data-cf-dialog-primary="true"
                variant="danger"
                disabled={confirmDelete.deleting || confirmDelete.planning || confirmDelete.plan.externalReferenceIds.length > 0}
                onClick={() => { void executeHistoryDelete('tree'); }}
              >
                {confirmDelete.deleting && confirmDelete.deletingMode === 'tree' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
                {confirmDelete.deleting && confirmDelete.deletingMode === 'tree'
                  ? t('history:deletingPermanently')
                  : t('history:deleteRelationTree')}
              </Button>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

    </div>
  );

  return (
    <TooltipProvider>
      {historyRenameTarget && <HistoryRenameDialog
        currentTitle={historyCustomTitles.get(historyCustomTitleKey(historyRenameTarget))}
        automaticTitle={historySessionLabel(historyRenameTarget)}
        onClose={() => setHistoryRenameTarget(null)}
        onSave={(title) => renameHistorySession(historyRenameTarget, title)}
      />}
      {scheduleDialog && <ScheduleMessageDialog key={scheduleDialog.id || scheduleDialog.input.tabId} input={scheduleDialog.input} editing={!!scheduleDialog.id} onClose={() => setScheduleDialog(null)} onSubmit={saveScheduledMessage} />}
      {isDetachedTabWindow ? (
        <div className="grid h-screen min-h-0 grid-rows-[auto_minmax(0,1fr)] overflow-hidden bg-white/60 dark:bg-slate-900/40 dark:text-slate-100">
          {DetachedWindowTopBar}
          <div className="min-h-0 h-full">
            {ConsoleArea}
          </div>
        </div>
      ) : (
        <>
          <div className={`grid h-screen min-h-0 grid-rows-[minmax(0,1fr)] overflow-hidden ${showHistoryPanel ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[auto_minmax(0,1fr)]'}`}>
            <AppSidebarColumn side="left" label={String(t("projects:resizeColumn"))}>{Sidebar}</AppSidebarColumn>
            <div className="grid h-full min-w-0 grid-rows-[auto_1fr] bg-white/60 min-h-0 overflow-hidden dark:bg-slate-900/40 dark:text-slate-100">
              {TopBar}
              {selectedProject || centerMode === 'history' ? (
                <div className="min-h-0 min-w-0 h-full">
                  {centerMode === 'console' ? (
                    ConsoleArea
                  ) : (
                    <div className={cn(
                      "h-full min-h-0 min-w-0",
                      resolvedHistoryDetailLayout.mode === "split" && "grid grid-cols-[minmax(0,1fr)_minmax(320px,1fr)]",
                    )}>
                      {resolvedHistoryDetailLayout.mode === "split" ? (
                        <div key="history-console" className="min-h-0 min-w-0 overflow-hidden border-r border-[var(--cf-border)]">
                          {ConsoleArea}
                        </div>
                      ) : null}
                      <div key="history-detail" className="h-full min-h-0 min-w-0 overflow-hidden">
                    <HistoryDetail
                      sessions={historySessions}
                      selectedHistoryId={selectedHistoryId}
                      searchRequest={historyDetailSearchRequest}
                      historyDetailRefreshNonce={historyDetailRefreshNonce}
                      projectWinPath={selectedHistoryDetailProject?.winPath}
                      onOpenGit={selectedHistoryDetailProject ? openSelectedHistoryGitWorkbench : undefined}
                      layoutMode={resolvedHistoryDetailLayout.mode}
                      canSplitLayout={resolvedHistoryDetailLayout.canSplit}
                      onLayoutModeChange={setHistoryDetailLayoutMode}
                      scrollStateKey={selectedTabHistoryViewStateKey}
                      scrollProgress={selectedTabHistoryViewState.detailScrollProgress}
                      onScrollProgressChange={setHistoryDetailScrollProgress}
                      scrollToBottomRequest={historyDetailBottomRequest}
                      onScrollToBottomRequestHandled={consumeHistoryDetailBottomRequest}
                      onBack={() => {
                  dumpOverlayDiagnostics('onBack.enter');
                  // 返回控制台：先关闭任意可能遗留的全屏遮罩，避免拦截点击/键盘事件
                  try { setHistoryCtxMenu((m) => ({ ...m, show: false })); } catch {}
                  try { setProjectCtxMenu((m) => ({ ...m, show: false })); } catch {}
                  try { setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null })); } catch {}
                  // 释放可能卡死的鼠标捕获：主动派发一次 mouseup/pointerup
                  try { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
                  try { document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true } as any)); } catch {}
                  // 切回控制台视图
                  setCenterMode('console');
                  // 下一帧主动刷新并聚焦活跃终端，修复可能的焦点丢失
                  try {
                    const id = activeTabId;
                    requestAnimationFrame(() => {
                      try { scheduleFocusForTab(id, { immediate: true, allowDuringRename: true }); } catch {}
                      try { (window as any).focus?.(); } catch {}
                      dumpOverlayDiagnostics('onBack.afterFocus');
                    });
                  } catch {}
	                }} onResume={(session) => requestResume(session, 'internal')} getResumeShellLabel={resolveResumeShellLabel} onResumeExternal={async (session) => {
	                  try {
	                    const status = await requestResume(session, 'external');
	                    if (status === 'error') {
	                      const env = resolveResumeShellLabel(session);
	                      setBlockingNotice({ type: 'external-console', env });
	                    }
	                  } catch (e) {
	                    console.warn('resume external panel failed', e);
                  }
                    }} />
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <EmptyState onCreate={() => { try { openProjectPicker(); } catch {} }} />
              )}
            </div>
            {showHistoryPanel && <AppSidebarColumn side="right" label={String(t("history:resizeColumn"))}>{HistorySidebar}</AppSidebarColumn>}
          </div>

          <div className="fixed right-4 top-3 z-40">
            <HistoryPanelToggleButton
              expanded={showHistoryPanel}
              label={String(showHistoryPanel ? t("history:hidePanel") : t("history:showPanel"))}
              onToggle={() => setShowHistoryPanel((v) => !v)}
            />
          </div>
        </>
      )}

      {historyCtxMenu.show && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setHistoryCtxMenu((m) => ({ ...m, show: false }))}
          onContextMenu={(e) => { e.preventDefault(); setHistoryCtxMenu((m) => ({ ...m, show: false })); }}
        >
          <div
            ref={historyCtxMenuRef}
            className="absolute z-50 min-w-[160px] rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] backdrop-blur-apple shadow-apple-lg p-1.5 text-sm text-[var(--cf-text-primary)] dark:shadow-apple-dark-lg"
            style={{ left: historyCtxMenu.x, top: historyCtxMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            {historyCtxMenu.item?.filePath ? (
              <>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                  onClick={async () => {
                    const it = historyCtxMenu.item;
                    setHistoryCtxMenu((m) => ({ ...m, show: false }));
                    if (!it?.filePath) return;
                    try {
                      await requestResume(it, 'internal');
                    } catch (err) {
                      console.warn('resume session failed', err);
                    }
                  }}
                >
                  <Play aria-hidden="true" className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('history:continueConversation')}
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                  onClick={async () => {
                    const it = historyCtxMenu.item;
                    setHistoryCtxMenu((m) => ({ ...m, show: false }));
                    if (!it?.filePath) return;
                    try {
	                      const status = await requestResume(it, 'external');
	                      if (status === 'error') {
	                        const env = resolveResumeShellLabel(it);
	                        setBlockingNotice({ type: 'external-console', env });
	                      }
	                    } catch (e) {
	                      console.warn('resume external failed', e);
                    }
                  }}
	                >
	                  <ExternalLink className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('history:continueExternalWith', { env: resolveResumeShellLabel(historyCtxMenu.item) })}
	                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                  onClick={async () => {
                    try {
                      await referenceHistorySessionInActiveInput(historyCtxMenu.item);
                    } catch (err) {
                      console.warn("reference history session failed", err);
                    }
                    setHistoryCtxMenu((m) => ({ ...m, show: false }));
                  }}
                >
                  <FileText className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t("history:referenceInSession")}
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                  onClick={() => {
                    setHistoryRenameTarget(historyCtxMenu.item);
                    setHistoryCtxMenu((m) => ({ ...m, show: false }));
                  }}
                >
                  <FilePenLine className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t("history:renameSession")} (F2)
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                  onClick={() => {
                    const it = historyCtxMenu.item;
                    setHistoryCtxMenu((m) => ({ ...m, show: false }));
                    void toggleHistoryFavorite(it);
                  }}
                >
                  {isHistoryFavorite(historyCtxMenu.item)
                    ? <StarOff className="h-4 w-4 text-[var(--cf-text-muted)]" />
                    : <Star className="h-4 w-4 text-[var(--cf-text-muted)]" />}
                  {isHistoryFavorite(historyCtxMenu.item) ? t('history:unfavorite') : t('history:favorite')} (F)
                </button>
	              </>
	            ) : null}
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                  onClick={async () => {
                    const f = historyCtxMenu.item?.filePath;
                    if (f) {
                      let copyText = String(f);
                      try {
                        const res: any = await window.host.utils.normalizePathForClipboard(copyText);
                        const normalized = res && res.ok ? String(res.path || "").trim() : "";
                        if (normalized) copyText = normalized;
                      } catch {}
                      try { await window.host.utils.copyText(copyText); } catch {}
                    }
                    setHistoryCtxMenu((m) => ({ ...m, show: false }));
                  }}
                >
              <CopyIcon className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('history:copyPath')}
            </button>
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
              onClick={async () => {
                const f = historyCtxMenu.item?.filePath;
                if (f) {
                  try {
                    const res: any = await window.host.utils.showInFolder(f);
                    if (!(res && res.ok)) throw new Error(res?.error || 'failed');
                  } catch (e) { alert(String(t('history:cannotOpenContaining'))); }
                }
                setHistoryCtxMenu((m) => ({ ...m, show: false }));
              }}
            >
              <FolderOpen className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('history:openContaining')}
            </button>
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
              onClick={async () => {
                const f = historyCtxMenu.item?.filePath;
                if (f) {
                  try {
                    const res: any = await window.host.utils.openPath(f);
                    if (!(res && res.ok)) throw new Error(res?.error || 'failed');
                  } catch (e) { alert(String(t('history:cannotOpenDefault'))); }
                }
                setHistoryCtxMenu((m) => ({ ...m, show: false }));
              }}
            >
              <ExternalLink className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('history:openWithDefault')}
            </button>
            <button
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-red)] rounded-apple-sm hover:bg-[var(--cf-red-light)] transition-all duration-apple-fast"
              onClick={() => {
                const it = historyCtxMenu.item;
                const key = historyCtxMenu.groupKey || (it ? historyTimelineGroupKey(it, new Date()) : HISTORY_UNKNOWN_GROUP_KEY);
                if (!it?.filePath) { setHistoryCtxMenu((m) => ({ ...m, show: false })); return; }
                openHistoryDeleteConfirm(it, key);
              }}
            >
              <Trash2 className="h-4 w-4" /> {t('history:deleteToTrash')} (DEL)
            </button>
          </div>
        </div>
      )}

      {/* 全局项目右键菜单：与历史面板解耦，避免被隐藏 */}
      {projectCtxMenu.show && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setProjectCtxMenu((m) => ({ ...m, show: false }))}
          onContextMenu={(e) => { e.preventDefault(); setProjectCtxMenu((m) => ({ ...m, show: false })); }}
        >
          {(function renderProjectMenu() {
            const menuItems: JSX.Element[] = [];
            const proj = projectCtxMenu.project;
            const projGit = proj ? gitInfoByProjectId[proj.id] : undefined;
            const dirExists = proj ? (projGit ? !!(projGit.exists && projGit.isDirectory) : true) : false;
            const dirRequiredBtnCls = "disabled:opacity-50 disabled:pointer-events-none";
            menuItems.push(
	              <button
                key="show-in-explorer"
                disabled={!dirExists}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast ${dirRequiredBtnCls}`}
                onClick={async () => {
                  if (proj) {
                    try {
                      const res: any = await window.host.utils.showInFolder(proj.winPath);
                      if (!(res && res.ok)) throw new Error(res?.error || 'failed');
                    } catch (e) { alert(String(t('history:cannotOpenContaining'))); }
                  }
                  setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
                }}
              >
                <FolderOpen className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('projects:ctxShowInExplorer')}
              </button>
            );
            menuItems.push(
              <button
                key="reference-in-session"
                disabled={!proj || !dirExists}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast ${dirRequiredBtnCls}`}
                onClick={async () => {
                  try {
                    await referenceProjectInActiveInput(proj);
                  } catch (err) {
                    console.warn("reference project failed", err);
                  }
                  setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
                }}
              >
                <FileText className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t("projects:ctxReferenceInSession")}
              </button>
            );
            menuItems.push(
              <button
                key="open-git-tool"
                disabled={!dirExists}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast ${dirRequiredBtnCls}`}
                onClick={async () => {
                  if (proj) {
                    try { await (window as any).host?.gitWorktree?.openExternalTool?.(proj.winPath); } catch {}
                  }
                  setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
                }}
              >
                <ExternalLink className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t("projects:ctxOpenExternalGitTool", "在外部 Git 工具中打开") as string}
              </button>
            );
            menuItems.push(
              <button
                key="open-git-terminal"
                disabled={!dirExists}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast ${dirRequiredBtnCls}`}
                onClick={async () => {
                  if (proj) {
                    try { await (window as any).host?.gitWorktree?.openTerminal?.(proj.winPath); } catch {}
                  }
                  setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
                }}
              >
                <TerminalSquare className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t("projects:ctxOpenGitTerminal", "在外部终端 / Git Bash 打开") as string}
              </button>
            );
            menuItems.push(
              <button
                key="worktree-post-setup"
                disabled={!proj || !dirExists}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast ${dirRequiredBtnCls}`}
                onClick={() => {
                  openWorktreePostSetupDialog(proj);
                  setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
                }}
              >
                <SettingsIcon className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t("projects:ctxWorktreePostSetup", "工作区保留项设置") as string}
              </button>
            );
            menuItems.push(
              <button
                key="open-external"
                disabled={!dirExists}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast ${dirRequiredBtnCls}`}
                onClick={async () => {
	                  if (proj) {
	                    try {
	                      const requestedEnv = getProviderEnv(activeProviderId);
	                      const prepared = await prepareProviderLaunch({
	                        providerId: activeProviderId,
	                        requestedEnv,
	                        persist: true,
	                        notifyEnvFallback: true,
	                        source: "projectExternal",
	                      });
	                      if (!prepared.ok) return;
	                      const res: any = await (window.host.utils as any).openExternalConsole({
	                        terminal: prepared.env.terminal,
	                        wslPath: proj.wslPath,
	                        winPath: proj.winPath,
	                        distro: prepared.env.distro,
	                        startupCmd: prepared.startupCmd,
	                        title: getProviderLabel(activeProviderId),
	                        providerId: activeProviderId,
	                      });
	                      if (!(res && res.ok)) throw new Error(res?.error || 'failed');
	                    } catch (e) {
	                      const envLabel = toShellLabel(getProviderEnv(activeProviderId).terminal as any);
	                      setBlockingNotice({ type: 'external-console', env: envLabel });
	                    }
	                  }
	                  setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
	                }}
	              >
	                <ExternalLink className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('projects:ctxOpenExternalConsoleWith', { env: toShellLabel(getProviderEnv(activeProviderId).terminal as any), provider: getProviderLabel(activeProviderId) })}
	              </button>
	            );
            if (proj && projectCtxRuleEntries.length > 0) {
              menuItems.push(
                <div
                  key="project-rule-separator"
                  className="my-1 h-px bg-[var(--cf-border)]"
                />,
              );
              for (const ruleEntry of projectCtxRuleEntries) {
                menuItems.push(
                  <button
                    key={`edit-project-rule-${ruleEntry.providerId}`}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                    onClick={() => { void editProjectRuleFile(ruleEntry.filePath); }}
                  >
                    <FilePenLine className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t("projects:ctxEditProjectRule", { file: ruleEntry.fileName })}
                  </button>
                );
              }
            }
            if (proj) {
              const isHidden = hiddenProjectIdSet.has(proj.id);
              if (isHidden) {
                menuItems.push(
                  <button
                    key="unhide-project"
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                    onClick={() => {
                      unhideProject(proj);
                      setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
                    }}
                  >
                    <Eye className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('projects:ctxUnhideProject')} (H)
                  </button>
                );
              } else {
                menuItems.push(
                  <button
                    key="hide-project"
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                    onClick={() => {
                      setHideProjectConfirm({ open: true, project: proj });
                      setProjectCtxMenu((m) => ({ ...m, show: false, project: null }));
                    }}
                  >
                    <EyeOff className="h-4 w-4 text-[var(--cf-text-muted)]" /> {t('projects:ctxHideTemporarily')} (H)
                  </button>
                );
              }
            }
            // “移除目录记录”：仅对自定义引擎记录的目录开放；内置代理引擎会话目录不展示该选项
            if (proj && proj.dirRecord && proj.dirRecord.kind === "custom_provider" && proj.hasBuiltInSessions !== true) {
              menuItems.push(
                <button
                  key="remove-dir-record"
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-red)] rounded-apple-sm hover:bg-[var(--cf-red-light)] transition-all duration-apple-fast"
                  onClick={() => { void removeProjectDirRecord(projectCtxMenu.project); }}
                >
                  <X className="h-4 w-4" /> {t('projects:ctxRemoveDirRecord')} (D)
                </button>
              );
            }
            return (
              <div
                ref={projectCtxMenuRef}
                className="absolute z-50 min-w-[160px] rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] backdrop-blur-apple shadow-apple-lg p-1.5 text-sm text-[var(--cf-text-primary)] dark:shadow-apple-dark-lg"
                style={{
                  left: projectCtxMenu.x,
                  top: projectCtxMenu.y,
                  maxHeight: "calc(100vh - 16px)",
                  overflowY: "auto",
                }}
                onClick={(e) => e.stopPropagation()}
              >
                {menuItems}
              </div>
            );
          })()}
        </div>
      )}

      {agentTurnCtxMenu.show && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null }))}
          onContextMenu={(event) => { event.preventDefault(); setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null })); }}
        >
          {(function renderAgentTimerMenu() {
            const tabId = String(agentTurnCtxMenu.tabId || "").trim();
            const timerState = tabId ? agentTurnTimerByTab[tabId] : undefined;
            if (!tabId || !timerState) return null;
            const canContinueTimer = timerState.status !== "working"
              || !!(timerState.reconnectAttempt || timerState.reconnectErrorKind || timerState.reconnectErrorMessage);
            const isCodexFailed = timerState.status === "failed" && resolveTabProviderId(tabId).toLowerCase() === "codex";
            const hasScheduledCodexContinue = isCodexFailed && (
              Number(timerState.autoContinueScheduledAt || 0) > Date.now() ||
              typeof codexErrorScanByTabRef.current[tabId]?.autoContinueTimerId === "number"
            );
            return (
              <div
                ref={agentTurnCtxMenuRef}
                className="absolute z-50 min-w-[160px] rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] backdrop-blur-apple shadow-apple-lg p-1.5 text-sm text-[var(--cf-text-primary)] dark:shadow-apple-dark-lg"
                style={{ left: agentTurnCtxMenu.x, top: agentTurnCtxMenu.y }}
                onClick={(event) => event.stopPropagation()}
              >
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] disabled:opacity-40 disabled:pointer-events-none transition-all duration-apple-fast"
                  disabled={!canContinueTimer}
                  onClick={() => {
                    if (!canContinueTimer) return;
                    resumeAgentTurnTimer(tabId);
                    setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null }));
                  }}
                >
                  <Play className="h-4 w-4" /> {t("terminal:continueTimer") as string}
                </button>
                {isCodexFailed ? (
                  <>
                    <button
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] transition-all duration-apple-fast"
                      onClick={() => {
                        void sendCodexManualContinue(tabId);
                        setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null }));
                      }}
                    >
                      <Send className="h-4 w-4" /> {t("terminal:sendContinueNow") as string}
                    </button>
                    <button
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-text-primary)] rounded-apple-sm hover:bg-[var(--cf-surface-hover)] disabled:opacity-40 disabled:pointer-events-none transition-all duration-apple-fast"
                      disabled={!hasScheduledCodexContinue}
                      onClick={() => {
                        if (!hasScheduledCodexContinue) return;
                        cancelCodexScheduledContinue(tabId, "context-menu");
                        setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null }));
                      }}
                    >
                      <X className="h-4 w-4" /> {t("terminal:cancelAutoContinue") as string}
                    </button>
                  </>
                ) : null}
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[var(--cf-red)] rounded-apple-sm hover:bg-[var(--cf-red-light)] transition-all duration-apple-fast"
                  onClick={() => {
                    cancelAgentTurnTimer(tabId, "context-menu");
                    setAgentTurnCtxMenu((m) => ({ ...m, show: false, tabId: null }));
                  }}
                >
                  <X className="h-4 w-4" /> {t("terminal:cancelTimer") as string}
                </button>
              </div>
            );
          })()}
        </div>
      )}

      {/* Build/Run 配置对话框（仅影响 Build/Run 的外部终端执行链路） */}
      <Dialog
        open={buildRunDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          closeBuildRunDialog();
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader className="pb-2 border-b border-slate-100 dark:border-slate-800/50">
            <DialogTitle>
              {buildRunDialog.action === "build"
                ? (t("projects:buildCommandTitle", "配置 Build 命令") as string)
                : (t("projects:runCommandTitle", "配置 Run 命令") as string)}
            </DialogTitle>
            <DialogDescription>
              {t("projects:buildRunDialogDesc", "首次配置后将直接执行；右键按钮可随时编辑。") as string}
            </DialogDescription>
          </DialogHeader>
          {(function renderBuildRunDialogBody() {
            const target = projectsRef.current.find((x) => x.id === buildRunDialog.projectId) || null;
            if (!target) return null;
            const parentId = String(buildRunDialog.parentProjectId || dirTreeStore.parentById[target.id] || "").trim();
            const parent = parentId ? (projectsRef.current.find((x) => x.id === parentId) || null) : null;
            const canChooseParent = !!parentId && !!parent;
            const override = buildRunDialog.saveScope === "self";

            const draft = buildRunDialog.draft || ({} as any);
            const envRows = Array.isArray(draft.env) ? (draft.env as any[]) : [];
            const backendKind = String((draft.backend as any)?.kind || "system");
            const wslDistroDraft = String((draft.backend as any)?.distro || "").trim();

            const setDraft = (patch: Partial<BuildRunCommandConfig>) => {
              setBuildRunDialog((prev) => ({ ...prev, draft: { ...(prev.draft as any), ...(patch as any) } }));
            };
            const setEnvRow = (idx: number, next: { key: string; value: string }) => {
              const list = Array.isArray(envRows) ? [...envRows] : [];
              list[idx] = next as any;
              setDraft({ env: list as any });
            };
            const removeEnvRow = (idx: number) => {
              const list = Array.isArray(envRows) ? envRows.filter((_: any, i: number) => i !== idx) : [];
              setDraft({ env: list as any });
            };
            const addEnvRow = () => {
              const list = Array.isArray(envRows) ? [...envRows] : [];
              list.push({ key: "", value: "" });
              setDraft({ env: list as any });
            };

            const labelClass = "text-[10px] font-bold uppercase tracking-wider text-slate-500/80 dark:text-slate-400/80 mb-1 block";
            const cwdHintText = t("projects:buildRunCwdHint", "支持绝对路径与相对路径；相对路径基于当前项目目录。") as string;

            return (
              <div className="flex flex-col max-h-[75vh]">
                <ScrollArea className="flex-1 pr-3">
                  <div className="space-y-4 py-1">
                    {canChooseParent ? (
                      <div
                        className={`rounded-md border px-2.5 py-1.5 transition-colors cursor-pointer flex items-start gap-2.5 ${
                          override
                            ? "border-[var(--cf-accent)]/30 bg-[var(--cf-accent)]/5 dark:border-[var(--cf-accent)]/40 dark:bg-[var(--cf-accent)]/10"
                            : "border-slate-200/70 bg-white/60 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]"
                        }`}
                        onClick={() => {
                            void switchBuildRunDialogSaveScope(override ? "parent" : "self");
                        }}
                      >
                        <div className="pt-0.5 shrink-0">
                           <div className={`h-3.5 w-3.5 rounded-full border flex items-center justify-center transition-colors ${
                              override ? "border-[var(--cf-accent)] bg-[var(--cf-accent)]" : "border-slate-400 bg-transparent"
                           }`}>
                              {override && <Check className="h-2.5 w-2.5 text-white" />}
                           </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-800 dark:text-[var(--cf-text-primary)] leading-none">
                            {t("projects:worktreeOverride", "对此 worktree 覆盖") as string}
                          </div>
                          <p className="text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)] mt-1 leading-tight">
                            {override
                              ? (t("projects:worktreeOverrideOn", "将该命令保存到当前 worktree。") as string)
                              : (t("projects:worktreeOverrideOff", "默认继承父项目命令；保存将写入父项目。") as string)}
                          </p>
                        </div>
                      </div>
                    ) : null}

                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className={labelClass}>
                            {t("projects:buildRunCommandLabel", "命令")}
                          </span>
                          <div className="flex bg-slate-100 dark:bg-slate-800 rounded p-0.5">
                            <button
                              type="button"
                              className={`px-2 py-0.5 text-[10px] font-medium rounded transition-all ${
                                !buildRunDialog.advanced
                                  ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm"
                                  : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                              }`}
                              onClick={() => setBuildRunDialog((prev) => ({ ...prev, advanced: false }))}
                            >
                              {t("projects:buildRunSimple", "简洁") as string}
                            </button>
                            <button
                              type="button"
                              className={`px-2 py-0.5 text-[10px] font-medium rounded transition-all ${
                                buildRunDialog.advanced
                                  ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-sm"
                                  : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                              }`}
                              onClick={() => setBuildRunDialog((prev) => ({ ...prev, advanced: true }))}
                            >
                              {t("projects:buildRunAdvanced", "高级") as string}
                            </button>
                          </div>
                        </div>

                        {!buildRunDialog.advanced ? (
                          <div className="space-y-2">
                            <Input
                              multiline
                              value={String(draft.commandText || "")}
                              onChange={(e: any) => setDraft({ commandText: e.target.value, mode: "simple" } as any)}
                              placeholder={t("projects:buildRunCommandPlaceholder", "例如：npm run build") as string}
                              className="font-mono text-xs min-h-[4rem]"
                            />

                            <details className="group rounded-md border border-slate-200/70 bg-white/50 px-2.5 py-1.5 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
                              <summary className="cursor-pointer select-none text-[11px] font-medium text-slate-600 dark:text-[var(--cf-text-secondary)] flex items-center gap-1 focus:outline-none">
                                <ChevronRight className="h-3 w-3 transition-transform group-open:rotate-90" />
                                {t("projects:buildRunMoreOptions", "更多选项") as string}
                              </summary>
                              <div className="mt-2 space-y-3 pl-3 border-l border-slate-200 dark:border-slate-700 ml-1">
                                <div className="space-y-1">
                                    <label className={labelClass}>{t("projects:buildRunCwd", "工作目录")}</label>
                                    <Input
                                      value={String(draft.cwd || "")}
                                      onChange={(e: any) => setDraft({ cwd: e.target.value } as any)}
                                      placeholder={t("projects:buildRunCwdPlaceholder", "默认为当前节点") as string}
                                      className="font-mono text-xs h-7"
                                    />
                                    <p className="text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)] leading-tight">{cwdHintText}</p>
                                </div>

                                <div className="space-y-1.5">
                                  <div className="flex items-center justify-between">
                                    <label className={labelClass}>
                                      {t("projects:buildRunEnv", "环境变量")}
                                    </label>
                                    <Button size="sm" variant="ghost" className="h-5 px-1.5 text-[10px]" onClick={addEnvRow}>
                                      <Plus className="h-2.5 w-2.5 mr-1" />
                                      {t("common:add", "添加") as string}
                                    </Button>
                                  </div>
                                  {envRows.length === 0 ? (
                                    <div className="text-[10px] text-slate-400 italic px-1">{t("projects:buildRunEnvEmpty", "无自定义环境变量") as string}</div>
                                  ) : (
                                    <div className="space-y-1.5">
                                      {envRows.map((row: any, idx: number) => (
                                        <div key={idx} className="flex gap-1.5">
                                          <Input
                                            value={String(row?.key || "")}
                                            onChange={(e: any) => setEnvRow(idx, { key: e.target.value, value: String(row?.value ?? "") })}
                                            placeholder="KEY"
                                            className="h-7 font-mono text-[10px] flex-1 min-w-0"
                                          />
                                          <Input
                                            value={String(row?.value ?? "")}
                                            onChange={(e: any) => setEnvRow(idx, { key: String(row?.key || ""), value: e.target.value })}
                                            placeholder="VALUE"
                                            className="h-7 font-mono text-[10px] flex-1 min-w-0"
                                          />
                                          <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0 text-slate-400 hover:text-red-500" onClick={() => removeEnvRow(idx)} title={t("common:remove", "移除") as string}>
                                            <X className="h-3 w-3" />
                                          </Button>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </details>
                          </div>
                        ) : (
                          <div className="space-y-3">
                             {/* Advanced Mode: CMD + ARGS */}
                            <div className="space-y-1">
                              <label className={labelClass}>{t("projects:buildRunCmd", "cmd")}</label>
                              <Input
                                value={String(draft.cmd || "")}
                                onChange={(e: any) => setDraft({ cmd: e.target.value, mode: "advanced" } as any)}
                                placeholder="cmd"
                                className="h-8 font-mono text-xs"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className={labelClass}>{t("projects:buildRunArgs", "args（每行一个）")}</label>
                              <Input
                                multiline
                                value={(Array.isArray(draft.args) ? (draft.args as any[]).map((x) => String(x ?? "")).join("\n") : "")}
                                onChange={(e: any) => {
                                  const lines = String(e.target.value || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").map((x) => x.trim()).filter(Boolean);
                                  setDraft({ args: lines, mode: "advanced" } as any);
                                }}
                                placeholder="arg1\narg2"
                                className="font-mono text-xs min-h-[3rem]"
                              />
                            </div>

                            <div className="space-y-1">
                              <div className={labelClass}>{t("projects:buildRunBackend", "终端后端")}</div>
                              <select
                                className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-[var(--cf-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--cf-accent)] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-solid)] dark:text-[var(--cf-text-primary)]"
                                value={backendKind}
                                onChange={(e) => {
                                  const kind = e.target.value;
                                  if (kind === "wsl") setDraft({ backend: { kind: "wsl", distro: wslDistroDraft } as any } as any);
                                  else if (kind === "pwsh") setDraft({ backend: { kind: "pwsh" } as any } as any);
                                  else if (kind === "git_bash") setDraft({ backend: { kind: "git_bash" } as any } as any);
                                  else setDraft({ backend: { kind: "system" } as any } as any);
                                }}
                              >
                                <option value="system">{t("projects:buildRunBackendSystem", "系统默认") as string}</option>
                                <option value="pwsh">{t("projects:buildRunBackendPwsh", "PowerShell 7") as string}</option>
                                <option value="git_bash">{t("projects:buildRunBackendGitBash", "Git Bash") as string}</option>
                                <option value="wsl">{t("projects:buildRunBackendWsl", "WSL") as string}</option>
                              </select>
                              {backendKind === "wsl" ? (
                                <Input
                                  value={wslDistroDraft}
                                  onChange={(e: any) => setDraft({ backend: { kind: "wsl", distro: e.target.value } as any } as any)}
                                  placeholder={t("projects:buildRunWslDistro", "发行版（可选）") as string}
                                  className="h-8 font-mono text-xs mt-1"
                                />
                              ) : null}
                            </div>

                            <div className="space-y-1">
                              <label className={labelClass}>{t("projects:buildRunCwd", "工作目录")}</label>
                              <Input
                                value={String(draft.cwd || "")}
                                onChange={(e: any) => setDraft({ cwd: e.target.value } as any)}
                                placeholder={t("projects:buildRunCwdPlaceholder", "默认为当前节点") as string}
                                className="font-mono text-xs h-8"
                              />
                              <p className="text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)] leading-tight">{cwdHintText}</p>
                            </div>

                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between">
                                <label className={labelClass}>{t("projects:buildRunEnv", "环境变量")}</label>
                                <Button size="sm" variant="ghost" className="h-5 px-1.5 text-[10px]" onClick={addEnvRow}>
                                  <Plus className="h-2.5 w-2.5 mr-1" />
                                  {t("common:add", "添加") as string}
                                </Button>
                              </div>
                              {envRows.length === 0 ? (
                                <div className="text-[10px] text-slate-400 italic px-1">{t("projects:buildRunEnvEmpty", "无自定义环境变量") as string}</div>
                              ) : (
                                <div className="space-y-1.5">
                                  {envRows.map((row: any, idx: number) => (
                                    <div key={idx} className="flex gap-1.5">
                                      <Input
                                        value={String(row?.key || "")}
                                        onChange={(e: any) => setEnvRow(idx, { key: e.target.value, value: String(row?.value ?? "") })}
                                        placeholder="KEY"
                                        className="h-7 font-mono text-[10px] flex-1 min-w-0"
                                      />
                                      <Input
                                        value={String(row?.value ?? "")}
                                        onChange={(e: any) => setEnvRow(idx, { key: String(row?.key || ""), value: e.target.value })}
                                        placeholder="VALUE"
                                        className="h-7 font-mono text-[10px] flex-1 min-w-0"
                                      />
                                      <Button size="icon" variant="ghost" className="h-7 w-7 shrink-0 text-slate-400 hover:text-red-500" onClick={() => removeEnvRow(idx)} title={t("common:remove", "移除") as string}>
                                        <X className="h-3 w-3" />
                                      </Button>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                    </div>
                  </div>
                </ScrollArea>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/50 mt-2 shrink-0">
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={closeBuildRunDialog}>
                    {t("common:cancel", "取消") as string}
                  </Button>
                  <Button variant="secondary" size="sm" className="h-8 text-xs min-w-[4rem]" onClick={() => void saveBuildRunDialog()}>
                    {t("common:save", "保存") as string}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* 非 Git 项目：创建 Git 仓库（git init）配置弹窗 */}
      <Dialog
        open={gitRepoInitDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          closeGitRepoInitDialog();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader className="pb-2">
            <DialogTitle>{t("projects:initRepoTitle", "创建 Git 仓库") as string}</DialogTitle>
            <DialogDescription>
              {t("projects:initRepoDesc", "将在该目录执行 git init，并自动刷新项目状态。") as string}
            </DialogDescription>
          </DialogHeader>
          {(function renderGitRepoInitDialogBody() {
            const project = projectsRef.current.find((x) => x.id === gitRepoInitDialog.projectId) || null;
            return (
              <div className="space-y-3">
                {project ? (
                  <div className="rounded-lg border border-slate-200/70 bg-white/60 px-3 py-2 text-xs text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)] space-y-1">
                    <div className="text-[9px] uppercase font-bold text-slate-400 tracking-wider">Project</div>
                    <div className="font-mono break-all">{project.winPath}</div>
                  </div>
                ) : null}
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)]">
                  <div className="font-semibold mb-1">{t("projects:initRepoFlowTitle", "执行流程") as string}</div>
                  <ol className="list-decimal pl-4 space-y-0.5">
                    <li>{t("projects:initRepoFlowStepCheck", "检查目标目录与 Git 状态") as string}</li>
                    <li>{t("projects:initRepoFlowStepInit", "执行 git init 初始化仓库") as string}</li>
                    <li>{t("projects:initRepoFlowStepRefresh", "刷新项目 Git 状态并更新按钮") as string}</li>
                  </ol>
                </div>
                {gitRepoInitDialog.error ? (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 whitespace-pre-wrap break-words">
                    {gitRepoInitDialog.error}
                  </div>
                ) : null}
                <div className="flex justify-end gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={closeGitRepoInitDialog}
                    disabled={gitRepoInitDialog.running}
                  >
                    {t("common:cancel", "取消") as string}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => void startGitRepoInit()}
                    disabled={gitRepoInitDialog.running}
                  >
                    {gitRepoInitDialog.running
                      ? (t("projects:initRepoRunning", "创建中…") as string)
                      : (t("projects:initRepoStartAction", "创建 Git 仓库") as string)}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* 非 Git 项目：创建 Git 仓库进度（可关闭并通过按钮重新打开） */}
      <Dialog
        open={gitRepoInitProgress.open}
        onOpenChange={(open) => {
          if (open) return;
          setGitRepoInitProgress((prev) => ({ ...prev, open: false }));
        }}
      >
        <DialogContent className="max-w-2xl w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] overflow-hidden flex flex-col">
          <DialogHeader className="pb-2 shrink-0">
            <DialogTitle>{t("projects:initRepoProgressTitle", "创建 Git 仓库（进度）") as string}</DialogTitle>
            <DialogDescription>
              {t("projects:initRepoProgressDesc", "展示创建过程输出；可关闭窗口后通过项目右侧按钮再次打开。") as string}
            </DialogDescription>
          </DialogHeader>
          {(function renderGitRepoInitProgressBody() {
            const project = projectsRef.current.find((x) => x.id === gitRepoInitProgress.projectId) || null;
            const status = gitRepoInitProgress.status;
            const statusLabel =
              status === "running"
                ? (t("projects:initRepoRunning", "创建中…") as string)
                : status === "success"
                ? (t("common:done", "完成") as string)
                : (t("common:failed", "失败") as string);
            const statusIcon =
              status === "running" ? (
                <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
              ) : status === "success" ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : (
                <TriangleAlert className="h-4 w-4 text-red-600" />
              );
            return (
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
                  {project ? (
                    <div className="rounded-lg border border-slate-200/70 bg-white/60 px-3 py-2 text-xs text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)] space-y-1">
                      <div className="text-[9px] uppercase font-bold text-slate-400 tracking-wider">Project</div>
                      <div className="font-mono break-all">{project.winPath}</div>
                    </div>
                  ) : null}
                  <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-[var(--cf-text-primary)]">
                    {statusIcon}
                    <span className="font-semibold">{statusLabel}</span>
                    {gitRepoInitProgress.updatedAt ? (
                      <span className="text-[10px] text-slate-400">
                        {new Date(gitRepoInitProgress.updatedAt).toLocaleTimeString()}
                      </span>
                    ) : null}
                  </div>
                  {gitRepoInitProgress.error ? (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 whitespace-pre-wrap break-words">
                      {gitRepoInitProgress.error}
                    </div>
                  ) : null}
                  <div className="rounded-lg border border-slate-200 bg-slate-50 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] overflow-hidden">
                    <ScrollArea className="h-[min(16rem,38vh)]">
                      <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words p-3 text-slate-700 dark:text-[var(--cf-text-secondary)]">
                        {gitRepoInitProgress.log || ""}
                      </pre>
                    </ScrollArea>
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-1 shrink-0">
                  {status === "success" && project ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={() => {
                        setGitRepoInitProgress((prev) => ({ ...prev, open: false }));
                        void handleProjectGitPrimaryAction({ project, ctrlKey: false });
                      }}
                    >
                      {t("projects:initRepoContinueWorktreeAction", "继续创建工作区") as string}
                    </Button>
                  ) : null}
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => setGitRepoInitProgress((prev) => ({ ...prev, open: false }))}
                  >
                    {t("common:close", "关闭") as string}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={async () => {
                      try { if (project?.winPath) await (window as any).host?.gitWorktree?.openExternalTool?.(project.winPath); } catch {}
                    }}
                    disabled={!project?.winPath}
                  >
                    {t("projects:gitOpenExternalTool", "打开外部 Git 工具") as string}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={async () => {
                      try { if (project?.winPath) await (window as any).host?.gitWorktree?.openTerminal?.(project.winPath); } catch {}
                    }}
                    disabled={!project?.winPath}
                  >
                    {t("projects:gitOpenTerminal", "在外部终端 / Git Bash 打开") as string}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* 从分支创建 worktree：创建后会在对应 worktree 内启动引擎 CLI（不影响 Build/Run 的终端链路） */}
      <Dialog
        open={worktreeCreateDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          closeWorktreeCreateDialog();
        }}
      >
        <DialogContent className="w-[min(96vw,56rem)] max-w-2xl max-h-[calc(100vh-2rem)] overflow-hidden flex flex-col">
          <DialogHeader className="pb-2 shrink-0">
            <div className="flex items-center justify-between gap-3 mb-2">
              <DialogTitle className="!mb-0">{t("projects:worktreeCreateTitle", "从分支创建 worktree") as string}</DialogTitle>
              <Button
                variant="ghost"
                size="icon-sm"
                className="h-8 w-8 shrink-0 rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800/60 dark:hover:text-slate-300 transition-colors"
                disabled={worktreeCreateDialog.creating || !worktreeCreateDialog.repoProjectId}
                aria-label={t("projects:worktreeCreatePostSetupAction", "创建后设置") as string}
                title={t("projects:worktreeCreatePostSetupAction", "创建后设置") as string}
                onClick={() => {
                  const repo = projectsRef.current.find((x) => x.id === worktreeCreateDialog.repoProjectId) || null;
                  openWorktreePostSetupDialog(repo);
                }}
              >
                <SettingsIcon className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
            <DialogDescription>
              {t("projects:worktreeCreateDesc", "每个引擎实例需要一个 worktree，并在控制台中启动对应 CLI。") as string}
            </DialogDescription>
          </DialogHeader>
          {(function renderWorktreeCreateBody() {
            const repo = projectsRef.current.find((x) => x.id === worktreeCreateDialog.repoProjectId) || null;
            if (!repo) return null;

            const providerQueue = buildWorktreeProviderQueue({
              useMultipleModels: worktreeCreateDialog.useMultipleModels,
              singleProviderId: worktreeCreateDialog.singleProviderId,
              multiCounts: worktreeCreateDialog.multiCounts,
            });
            const total = providerQueue.length;
            const tooMany = total > 8;

            const managedParentProjectId = resolveWorktreeManagementParentProjectId(worktreeCreateDialog.repoProjectId) || repo.id;
            const childIds = listManagedWorktreeChildIds(worktreeCreateDialog.repoProjectId);
            const childWorktrees = childIds
              .map((id) => projectsRef.current.find((x) => x.id === id) || null)
              .filter((p): p is Project => !!p);
            const childWorktreeIdsOrdered = childWorktrees.map((p) => p.id);
            const selectedChildIdsOrdered = trimSelectedIdsByOrder({
              selectedIds: worktreeCreateDialog.selectedChildWorktreeIds,
              allowedOrder: childWorktreeIdsOrdered,
              limit: total,
            });
            const reuseCount = selectedChildIdsOrdered.length;
            const createCount = Math.max(0, total - reuseCount);
            const remarkBaseName = normalizeWorktreeRemarkBaseName(worktreeCreateDialog.remarkBaseName);
            const nextRemarkIndex = resolveNextWorktreeRemarkIndex({
              store: dirTreeStore,
              projects,
              parentProjectId: managedParentProjectId,
              remarkBaseName,
              childProjectIds: childWorktreeIdsOrdered,
            });
            const remarkHint = remarkBaseName
              ? (t("projects:worktreeRemarkHintWithName", "新建子 worktree 将自动备注为 {first}、{second}…；创建后可双击项目名称独立编辑。", {
                  first: `${nextRemarkIndex}.${remarkBaseName}`,
                  second: `${nextRemarkIndex + 1}.${remarkBaseName}`,
                }) as string)
              : (t("projects:worktreeRemarkHintEmpty", "填写备注名后，新建子 worktree 会按 1.备注名、2.备注名… 自动命名；创建后可双击项目名称独立编辑。") as string);

            const canSubmit =
              !worktreeCreateDialog.creating &&
              total > 0 &&
              !tooMany &&
              (createCount === 0 ? true : (!worktreeCreateDialog.loadingBranches && !!worktreeCreateDialog.baseBranch && !worktreeCreateDialog.error));

            const setDialog = (patch: Partial<WorktreeCreateDialogState>) => {
              setWorktreeCreateDialog((prev) => ({ ...prev, ...(patch as any) }));
            };

            const setMultiCount = (pid: GitWorktreeProviderId, nextValue: number) => {
              const v = Math.max(0, Math.min(8, Math.floor(Number(nextValue) || 0)));
              setWorktreeCreateDialog((prev) => ({ ...prev, multiCounts: { ...(prev.multiCounts as any), [pid]: v } }));
            };

            const submit = async () => {
              if (!canSubmit) return;
              setDialog({ creating: true, error: undefined });

              const promptSource: WorktreePromptSource = {
                chips: worktreeCreateDialog.promptChips,
                draft: worktreeCreateDialog.promptDraft,
                projectWinRoot: repo.winPath,
                projectWslRoot: repo.wslPath,
              };

              // 1) 优先在已选子 worktree 中启动实例（1:1 分配）
              const extraWarnings: string[] = [];
              let transientRecordReset = false;
              let firstReuseProjectId: string | null = null;
              let firstReuseTabId: string | null = null;
              for (let i = 0; i < selectedChildIdsOrdered.length; i++) {
                const projectId = selectedChildIdsOrdered[i];
                const wtProject = childWorktrees.find((p) => p.id === projectId) || null;
                if (!wtProject) continue;
                const providerId = providerQueue[i] || worktreeCreateDialog.singleProviderId;
                // 用户主动选择：若该 worktree 被隐藏，则自动取消隐藏
                unhideProject(wtProject);
                const started = await startProviderInstanceInProject({
                    project: wtProject,
                    providerId,
                    promptSource,
                    useYolo: worktreeCreateDialog.useYolo,
                  });
                if (started.ok && started.tabId) {
                  if (!firstReuseTabId) firstReuseTabId = started.tabId;
                  if (!transientRecordReset) {
                    transientRecordReset = true;
                    resetWorktreeCreateTransientRecord(repo.id);
                  }
                } else if (!started.ok && started.error) {
                  extraWarnings.push(`${providerId}: ${started.error} (${getDirNodeLabel(wtProject)})`);
                }
                if (!firstReuseProjectId) firstReuseProjectId = wtProject.id;
              }

              // 2) 剩余实例才创建新 worktree
              const remainingQueue = providerQueue.slice(selectedChildIdsOrdered.length);
              const remainingInstances = collapseWorktreeProviderQueueToInstances(remainingQueue);
              if (remainingInstances.length > 0) {
                const baseBranch = String(worktreeCreateDialog.baseBranch || "").trim();
                if (!baseBranch) {
                  setDialog({ creating: false, error: t("projects:worktreeMissingBaseBranch", "未能读取到基分支") as string });
                  return;
                }
                await createWorktreesAndStartAgents({
                  repoProject: repo,
                  baseBranch,
                  instances: remainingInstances,
                  promptSource,
                  remarkBaseName: worktreeCreateDialog.remarkBaseName,
                  useYolo: worktreeCreateDialog.useYolo,
                  resetTransientPrefsOnSuccess: true,
                  extraWarnings,
                });
                return;
              }

              // 仅复用：关闭面板，并将焦点切换到第一个已启动实例
              closeWorktreeCreateDialog();
              if (firstReuseProjectId) {
                suppressAutoSelectRef.current = true;
                setSelectedProjectId(firstReuseProjectId);
                setCenterMode("console", firstReuseProjectId);
                setSelectedHistoryDir(null, firstReuseTabId, firstReuseProjectId);
                setSelectedHistoryId(null, firstReuseTabId, firstReuseProjectId);
                if (firstReuseTabId) {
                  setActiveTab(firstReuseTabId, { projectId: firstReuseProjectId, focusMode: "immediate", allowDuringRename: true, delay: 0 });
                }
              }
              if (extraWarnings.length > 0) {
                setNoticeDialog({
                  open: true,
                  title: t("projects:worktreeCreateTitle", "从分支创建 worktree") as string,
                  message: (t("projects:worktreeCreateWarnings", "创建已完成，但存在警告：\n{{warnings}}") as any).replace("{{warnings}}", extraWarnings.join("\n")),
                });
              }
            };

            const labelClass = "text-[10px] font-bold uppercase tracking-wider text-slate-500/80 dark:text-slate-400/80 mb-1 block";
            const selectedSet = new Set(selectedChildIdsOrdered);
            const assignedProviderByWorktreeId = new Map<string, GitWorktreeProviderId>();
            for (let i = 0; i < selectedChildIdsOrdered.length; i++) {
              const projectId = selectedChildIdsOrdered[i];
              const providerId = providerQueue[i];
              if (projectId && providerId) assignedProviderByWorktreeId.set(projectId, providerId);
            }

            const primaryActionLabel =
              createCount > 0
                ? (reuseCount > 0
                    ? (t("projects:worktreeCreateAndStartAction", "创建并启动") as string)
                    : (t("projects:worktreeCreateAction", "创建") as string))
                : (t("projects:worktreeStartAction", "启动") as string);
            const primaryActionWorkingLabel =
              createCount > 0
                ? (t("projects:worktreeCreating", "创建中…") as string)
                : (t("projects:worktreeStarting", "启动中…") as string);

            /**
             * 切换复用子 worktree 的选中状态（受总实例数限制）。
             */
            const toggleChildWorktree = (projectId: string) => {
              const id = String(projectId || "").trim();
              if (!id) return;
              if (worktreeCreateDialog.creating) return;
              setWorktreeCreateDialog((prev) => {
                if (!prev.open) return prev;
                const cur = Array.isArray(prev.selectedChildWorktreeIds) ? prev.selectedChildWorktreeIds.map((x) => String(x || "").trim()).filter(Boolean) : [];
                if (cur.includes(id)) return { ...prev, selectedChildWorktreeIds: cur.filter((x) => x !== id) };
                const max = buildWorktreeProviderQueue({ useMultipleModels: prev.useMultipleModels, singleProviderId: prev.singleProviderId, multiCounts: prev.multiCounts }).length;
                if (cur.length >= max) return prev;
                return { ...prev, selectedChildWorktreeIds: [...cur, id] };
              });
            };

            /**
             * 清空复用子 worktree 选择。
             */
            const clearChildWorktreeSelection = () => {
              if (worktreeCreateDialog.creating) return;
              setDialog({ selectedChildWorktreeIds: [] });
            };

            return (
              <div className="flex min-h-0 flex-1 flex-col">
                <ScrollArea className="min-h-0 flex-1 pr-1">
                  <div className="space-y-2.5 py-1">
                {worktreeCreateDialog.error ? (
                  <div
                    role="alert"
                    aria-live="polite"
                    className={`rounded-md border px-3 py-1.5 text-[11px] font-medium flex items-center gap-2 ${
                      createCount > 0
                        ? "border-red-200 bg-red-50 text-red-800"
                        : "border-amber-200 bg-amber-50 text-amber-900"
                    }`}
                  >
                    <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="break-words">
                      {worktreeCreateDialog.error}
                      {createCount === 0 ? (t("projects:worktreeCreateErrorCreateOnly", "（仅影响新建）") as string) : null}
                    </span>
                  </div>
                ) : null}

                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className={labelClass}>
                      {t("projects:worktreeBaseBranch", "基分支（baseBranch）")}
                    </label>
                    <select
                      className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-[var(--cf-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--cf-accent)] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-solid)] dark:text-[var(--cf-text-primary)]"
                      value={worktreeCreateDialog.baseBranch}
                      disabled={worktreeCreateDialog.loadingBranches || worktreeCreateDialog.creating || createCount === 0}
                      onChange={(e) => setDialog({ baseBranch: e.target.value })}
                    >
                      {(worktreeCreateDialog.branches.length > 0 ? worktreeCreateDialog.branches : [worktreeCreateDialog.baseBranch]).filter(Boolean).map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className={labelClass}>
                      {t("projects:worktreeRemarkBase", "工作区备注名")}
                    </label>
                    <Input
                      className="h-8 text-xs"
                      value={worktreeCreateDialog.remarkBaseName}
                      maxLength={64}
                      disabled={worktreeCreateDialog.creating}
                      placeholder={t("projects:worktreeRemarkBasePlaceholder", "例如：需求A") as string}
                      onChange={(e: any) => setDialog({ remarkBaseName: String(e?.target?.value || "") })}
                    />
                  </div>
                  <div className="sm:col-span-2 text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)]">
                    {remarkHint}
                  </div>
                </div>

                <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                        <label className={labelClass}>
                            {t("projects:worktreeModelSelection", "模型实例")}
                        </label>
                        <div className="flex items-center gap-3">
                          <label
                            className="flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)] cursor-pointer select-none hover:text-slate-800 dark:hover:text-slate-300 transition-colors"
                            title={t("projects:worktreeYoloHint", "仅对本次操作生效，不会修改全局设置。") as string}
                          >
                            <input
                              type="checkbox"
                              className="h-3 w-3 rounded border-slate-300 text-[var(--cf-accent)] focus:ring-[var(--cf-accent)] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface)]"
                              checked={worktreeCreateDialog.useYolo}
                              onChange={(e) => setDialog({ useYolo: e.target.checked })}
                              disabled={worktreeCreateDialog.creating}
                            />
                            {t("projects:worktreeUseYolo", "yolo（推荐）")}
                          </label>
                          <label className="flex items-center gap-1.5 text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)] cursor-pointer select-none hover:text-slate-800 dark:hover:text-slate-300 transition-colors">
                            <input
                              type="checkbox"
                              className="h-3 w-3 rounded border-slate-300 text-[var(--cf-accent)] focus:ring-[var(--cf-accent)] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface)]"
                              checked={worktreeCreateDialog.useMultipleModels}
                              onChange={(e) => setDialog({ useMultipleModels: e.target.checked })}
                              disabled={worktreeCreateDialog.creating}
                            />
                            {t("projects:worktreeUseMultipleModels", "并行混合模式")}
                          </label>
                        </div>
                    </div>

                    <div className="grid grid-cols-5 gap-2">
                      {BUILT_IN_AGENT_PROVIDER_IDS.map((pid) => {
                          const icon = pid === "codex"
                            ? (themeMode === "dark" ? openaiDarkIconUrl : openaiIconUrl)
                            : pid === "claude"
                              ? claudeIconUrl
                              : pid === "gemini"
                                ? geminiIconUrl
                                : pid === "antigravity"
                                  ? antigravityIconUrl
                                  : (themeMode === "dark" ? grokDarkIconUrl : grokIconUrl);
                          const isMulti = worktreeCreateDialog.useMultipleModels;
                          const count = Math.max(0, Math.floor(Number(worktreeCreateDialog.multiCounts?.[pid]) || 0));
                          const enabledInMulti = count > 0;
                          const selectedInSingle = worktreeCreateDialog.singleProviderId === pid;
                          const isActive = isMulti ? enabledInMulti : selectedInSingle;

                          return (
                              <div
                                  key={pid}
                                  onClick={() => {
                                      if (worktreeCreateDialog.creating) return;
                                      if (isMulti) {
                                          setMultiCount(pid, enabledInMulti ? 0 : 1);
                                      } else {
                                          setDialog({ singleProviderId: pid });
                                      }
                                  }}
                                  className={`group relative cursor-pointer rounded-md border px-2 py-1 transition-all flex flex-col items-center justify-center gap-1 h-14 ${
                                      isActive
                                          ? "border-[var(--cf-accent)] bg-[var(--cf-accent)]/5 ring-1 ring-[var(--cf-accent)] shadow-sm"
                                          : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-solid)] dark:hover:bg-[var(--cf-surface-hover)]"
                                  } ${worktreeCreateDialog.creating ? "opacity-50 pointer-events-none" : ""}`}
                              >
                                  {isMulti && (
                                      <div className="absolute top-1 left-1">
                                          <input
                                              type="checkbox"
                                              className="h-3 w-3 rounded border-slate-300 text-[var(--cf-accent)] focus:ring-[var(--cf-accent)] pointer-events-none"
                                              checked={enabledInMulti}
                                              readOnly
                                          />
                                      </div>
                                  )}

                                  <img
                                      src={icon}
                                      alt={pid}
                                      className={`h-4 w-4 object-contain transition-all ${isActive ? "opacity-100 scale-110" : "opacity-60 grayscale group-hover:opacity-80 group-hover:grayscale-0"}`}
                                  />
                                  <span className={`font-medium text-[10px] ${isActive ? "text-[var(--cf-accent)]" : "text-slate-500 dark:text-[var(--cf-text-secondary)]"}`}>
                                      {getProviderLabel(pid)}
                                  </span>

                                  {isMulti && (
                                      <div
                                          className={`absolute bottom-1 right-1 transition-all ${isActive ? "opacity-100 scale-100" : "opacity-0 scale-90 pointer-events-none"}`}
                                          onClick={(e) => e.stopPropagation()}
                                      >
                                          <div className="flex items-center bg-white dark:bg-slate-800 rounded border border-slate-200 dark:border-slate-700 px-1 h-5 shadow-sm">
                                              <span className="text-[9px] text-slate-400 mr-1 font-bold">x</span>
                                              <input
                                                  type="number"
                                                  min={1}
                                                  max={8}
                                                  value={String(count || "")}
                                                  onChange={(e) => setMultiCount(pid, Number(e.target.value))}
                                                  disabled={!enabledInMulti || worktreeCreateDialog.creating}
                                                  className="cf-number-input w-5 text-center text-[10px] font-mono bg-transparent outline-none p-0 focus:ring-0 leading-none"
                                              />
                                          </div>
                                      </div>
                                  )}
                              </div>
                          );
                      })}
                    </div>

                    {worktreeCreateDialog.useMultipleModels && (
                        <div className="flex items-center justify-end h-3 gap-2">
                          <span className={`text-[10px] font-medium ${tooMany ? "text-red-600" : "text-slate-400"}`}>
                            {t("projects:worktreeTotalCount", "总计：{count} / 8", { count: total }) as string}
                          </span>
                          {tooMany ? <TriangleAlert className="h-3 w-3 text-red-600" /> : null}
                        </div>
                    )}
                </div>

                {childWorktrees.length > 0 ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className={labelClass}>
                        {t("projects:worktreeReuseChildWorktrees", "复用已有子 worktree（可选）")}
                      </label>
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)]">
                          {t("projects:worktreeReuseSelectedCount", "已选：{selected} / {max}", { selected: reuseCount, max: total }) as string}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-[10px]"
                          onClick={clearChildWorktreeSelection}
                          disabled={reuseCount === 0 || worktreeCreateDialog.creating}
                        >
                          {t("projects:worktreeReuseClear", "清空") as string}
                        </Button>
                      </div>
                    </div>

                    <div className="text-[10px] text-slate-500 dark:text-[var(--cf-text-secondary)]">
                      {t("projects:worktreeReuseHint", "默认不勾选任何已有子 worktree。勾选后将优先把引擎实例分配到这些 worktree；剩余实例再新建。") as string}
                    </div>

                    <div className="rounded-md border border-slate-200/70 bg-white/50 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] overflow-hidden">
                      <div className="max-h-36 overflow-auto divide-y divide-slate-100 dark:divide-slate-800/50">
                        {childWorktrees.map((p) => {
                          const checked = selectedSet.has(p.id);
                          const disabled = worktreeCreateDialog.creating || (!checked && reuseCount >= total) || total === 0;
                          const assigned = assignedProviderByWorktreeId.get(p.id);
                          const displayLabel = getDirNodeLabel(p);
                          return (
                            <label
                              key={p.id}
                              className={`flex items-center gap-2 px-2.5 py-2 text-xs ${
                                disabled ? "opacity-60" : "cursor-pointer hover:bg-slate-50 dark:hover:bg-[var(--cf-surface-hover)]"
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="h-3 w-3 rounded border-slate-300 text-[var(--cf-accent)] focus:ring-[var(--cf-accent)] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface)]"
                                checked={checked}
                                disabled={disabled}
                                onChange={() => toggleChildWorktree(p.id)}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-2">
                                  <span className="font-medium text-slate-700 dark:text-[var(--cf-text-primary)] truncate">
                                    {displayLabel}
                                  </span>
                                  {checked && assigned ? (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
                                      {getProviderLabel(assigned)}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="text-[10px] text-slate-400 font-mono truncate">{p.winPath}</div>
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <span className="text-[10px] text-slate-400">
                        {t("projects:worktreeReuseSummary", "复用 {reuse}，新建 {create}", { reuse: reuseCount, create: createCount }) as string}
                      </span>
                    </div>
                  </div>
                ) : null}

                <div className="space-y-1">
                  <div className="text-xs font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
                    {t("projects:worktreeInitialPrompt", "初始提示词") as string}
                  </div>
                  <div className="relative w-full">
                    <PathChipsInput
                      placeholder={`${t("terminal:inputPlaceholder")} ${t("terminal:inputSendHint.ctrl_enter")}`}
                      multiline
                      onSubmitShortcut={() => { void submit(); }}
                      chips={worktreeCreateDialog.promptChips}
                      onChipsChange={(next) => setDialog({ promptChips: next })}
                      draft={worktreeCreateDialog.promptDraft}
                      onDraftChange={(v) => setDialog({ promptDraft: v })}
                      winRoot={repo.winPath}
                      projectWslRoot={repo.wslPath}
                      projectName={repo.name}
                      projectPathStyle={projectPathStyle}
                      warnOutsideProjectDrop={dragDropWarnOutsideProject}
                      onWarnOutsideProjectDropChange={updateWarnOutsideProjectDrop}
                      className="min-h-[3rem] text-xs"
                    />
                    <div className="absolute right-2 bottom-2 flex flex-row gap-2">
                      <Button
                        variant="secondary"
                        size="icon"
                        aria-label={t("terminal:expandInput") as string}
                        title={t("terminal:expandInput") as string}
                        onClick={() => setWorktreeCreatePromptFullscreenOpen(true)}
                        className="h-8 w-8 rounded-full shadow-sm"
                      >
                        <Maximize2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>

                  </div>
                </ScrollArea>

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800/50 mt-2 shrink-0">
                  {worktreeCreateDialog.requiresInitialCommit ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      onClick={async () => {
                        try { await (window as any).host?.gitWorktree?.openExternalTool?.(repo.winPath); } catch {}
                      }}
                    >
                      {t("projects:gitOpenExternalTool", "打开外部 Git 工具") as string}
                    </Button>
                  ) : null}
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={closeWorktreeCreateDialog} disabled={worktreeCreateDialog.creating}>
                    {t("common:cancel", "取消") as string}
                  </Button>
                  <Button variant="secondary" size="sm" className="h-8 text-xs min-w-[4rem]" onClick={() => void submit()} disabled={!canSubmit}>
                    {worktreeCreateDialog.creating ? primaryActionWorkingLabel : primaryActionLabel}
                  </Button>
                </div>

                {/* worktree 创建：初始提示词（展开编辑） */}
                <Dialog
                  open={worktreeCreatePromptFullscreenOpen}
                  onOpenChange={(open) => {
                    if (open) return;
                    setWorktreeCreatePromptFullscreenOpen(false);
                  }}
                >
                  <DialogContent
                    className="max-w-none overflow-hidden"
                    style={{
                      width: "calc(100vw - 48px)",
                      maxWidth: 1080,
                      height: "calc(100vh - 48px)",
                      maxHeight: 820,
                      padding: 0,
                    }}
                  >
                    <div className="flex h-full w-full flex-col">
                      <div className="px-6 pt-5 pb-4 border-b border-slate-100/80 dark:border-slate-800/60">
                        <div className="text-sm font-semibold text-slate-800 dark:text-[var(--cf-text-primary)]">
                          {t("projects:worktreeInitialPrompt", "初始提示词") as string}
                        </div>
                      </div>

                      <div className="flex flex-1 min-h-0 p-4">
                        <div className="relative flex flex-1 min-h-0">
                          <PathChipsInput
                            placeholder={`${t("terminal:inputPlaceholder")} ${t("terminal:inputSendHint.ctrl_enter")}`}
                            multiline
                            onSubmitShortcut={() => { void submit(); }}
                            chips={worktreeCreateDialog.promptChips}
                            onChipsChange={(next) => setDialog({ promptChips: next })}
                            draft={worktreeCreateDialog.promptDraft}
                            onDraftChange={(v) => setDialog({ promptDraft: v })}
                            winRoot={repo.winPath}
                            projectWslRoot={repo.wslPath}
                            projectName={repo.name}
                            projectPathStyle={projectPathStyle}
                            warnOutsideProjectDrop={dragDropWarnOutsideProject}
                            onWarnOutsideProjectDropChange={updateWarnOutsideProjectDrop}
                            className="flex flex-1 flex-col min-h-0 overflow-auto h-full text-sm"
                            balancedScrollbarGutter
                            draftInputClassName="flex-1 min-h-0"
                          />
                          <div className="pointer-events-auto absolute right-2 bottom-2 flex flex-row gap-2">
                            <Button
                              variant="secondary"
                              size="icon"
                              aria-label={t("terminal:collapseInput") as string}
                              title={t("terminal:collapseInput") as string}
                              onClick={() => setWorktreeCreatePromptFullscreenOpen(false)}
                              className="h-8 w-8 rounded-full shadow-sm"
                            >
                              <Minimize2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </DialogContent>
                </Dialog>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* worktree 创建进度：展示主进程执行 git worktree add 的输出，可关闭并重新打开查看进度 */}
      <Dialog
        open={worktreeCreateProgress.open}
        onOpenChange={(open) => {
          if (open) return;
          setWorktreeCreateProgress((prev) => ({ ...prev, open: false }));
        }}
      >
        <DialogContent className="max-w-3xl w-[calc(100vw-2rem)] max-h-[calc(100vh-2rem)] overflow-hidden flex flex-col">
          <DialogHeader className="pb-2 shrink-0">
            <DialogTitle>{t("projects:worktreeCreateProgressTitle", "创建 worktree（进度）") as string}</DialogTitle>
            <DialogDescription>
              {t("projects:worktreeCreateProgressDesc", "你可以随时关闭该窗口；重新点击项目右侧的分支徽标可再次打开查看进度。") as string}
            </DialogDescription>
          </DialogHeader>
          {(function renderWorktreeCreateProgressBody() {
            const repo = projectsRef.current.find((x) => x.id === worktreeCreateProgress.repoProjectId) || null;
            const status = worktreeCreateProgress.status;
            const statusLabel =
              status === "running"
                ? (t("projects:worktreeCreating", "创建中…") as string)
                : status === "canceling"
                ? (t("projects:worktreeCreateCanceling", "取消中…") as string)
                : status === "canceled"
                ? (t("projects:worktreeCreateCanceled", "已取消") as string)
                : status === "success"
                ? (t("common:done", "完成") as string)
                : (t("common:failed", "失败") as string);
            const statusIcon =
              status === "running" || status === "canceling" ? (
                <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
              ) : status === "success" ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : status === "canceled" ? (
                <X className="h-4 w-4 text-slate-500" />
              ) : (
                <TriangleAlert className="h-4 w-4 text-red-600" />
              );
            const totalCount = Math.max(0, Math.floor(Number(worktreeCreateProgress.totalCount) || 0));
            const completedCount = Math.max(0, Math.floor(Number(worktreeCreateProgress.completedCount) || 0));
            const successCount = Math.max(0, Math.floor(Number(worktreeCreateProgress.successCount) || 0));
            const failedCount = Math.max(0, Math.floor(Number(worktreeCreateProgress.failedCount) || 0));
            const runningCount = Math.max(0, totalCount - completedCount);
            const worktreeStates = Array.isArray(worktreeCreateProgress.worktreeStates) ? worktreeCreateProgress.worktreeStates : [];
            const sortedStates = [...worktreeStates].sort((left, right) => {
              const byIndex = Math.max(0, Math.floor(Number(left?.index) || 0)) - Math.max(0, Math.floor(Number(right?.index) || 0));
              if (byIndex !== 0) return byIndex;
              return String(left?.providerId || "").localeCompare(String(right?.providerId || ""));
            });

            /**
             * 将“创建状态”映射为可视化文案。
             */
            const toCreateStatusLabel = (createStatus: WorktreeCreateTaskItemStatus): string => {
              if (createStatus === "creating") return t("projects:worktreeCreating", "创建中…") as string;
              if (createStatus === "success") return t("common:done", "完成") as string;
              if (createStatus === "canceled") return t("projects:worktreeCreateCanceled", "已取消") as string;
              return t("common:failed", "失败") as string;
            };

            /**
             * 将“后续流程状态”映射为可视化文案。
             */
            const toPostStatusLabel = (postStatus: "idle" | "running" | "success" | "error"): string => {
              if (postStatus === "running") return t("projects:worktreeCreatePostStarting", "后续处理中…") as string;
              if (postStatus === "success") return t("projects:worktreeCreatePostStarted", "后续已启动") as string;
              if (postStatus === "error") return t("projects:worktreeCreatePostFailed", "后续失败") as string;
              return t("projects:worktreeCreatePostPending", "等待后续处理") as string;
            };

            /**
             * 按状态返回对应样式类名，便于在并发列表中快速定位异常。
             */
            const toStatusClassName = (value: "creating" | "success" | "error" | "canceled" | "idle" | "running"): string => {
              if (value === "success") return "text-emerald-700 bg-emerald-50 border-emerald-200";
              if (value === "error") return "text-red-700 bg-red-50 border-red-200";
              if (value === "canceled") return "text-slate-700 bg-slate-100 border-slate-200";
              return "text-slate-700 bg-slate-50 border-slate-200";
            };

            return (
              <div className="flex h-full min-h-0 flex-col gap-3">
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
                {repo ? (
                  <div className="rounded-lg border border-slate-200/70 bg-white/60 px-3 py-2 text-xs text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)] space-y-1">
                    <div className="text-[9px] uppercase font-bold text-slate-400 tracking-wider">Repo</div>
                    <div className="font-mono break-all">{repo.winPath}</div>
                    <div className="text-[9px] uppercase font-bold text-slate-400 tracking-wider mt-1">Task</div>
                    <div className="font-mono break-all">{worktreeCreateProgress.taskId}</div>
                  </div>
                ) : null}

                <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-[var(--cf-text-primary)]">
                  {statusIcon}
                  <span className="font-semibold">{statusLabel}</span>
                  <span className="text-[10px] text-slate-400">
                    {worktreeCreateProgress.allCompleted
                      ? (t("projects:worktreeCreateAllCompleted", "全部创建流程已结束") as string)
                      : (t("projects:worktreeCreateInProgressSummary", "已完成 {done}/{total}") as any)
                          .replace("{done}", String(completedCount))
                          .replace("{total}", String(totalCount))}
                  </span>
                  {worktreeCreateProgress.updatedAt ? (
                    <span className="text-[10px] text-slate-400">
                      {new Date(worktreeCreateProgress.updatedAt).toLocaleTimeString()}
                    </span>
                  ) : null}
                </div>

                <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-[11px]">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
                    <div className="text-slate-400">{t("projects:worktreeCreateSummaryTotal", "总数") as string}</div>
                    <div className="font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">{totalCount}</div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
                    <div className="text-slate-400">{t("projects:worktreeCreateSummaryCompleted", "已完成") as string}</div>
                    <div className="font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">{completedCount}</div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1">
                    <div className="text-emerald-500">{t("projects:worktreeCreateSummarySuccess", "成功") as string}</div>
                    <div className="font-semibold text-emerald-700">{successCount}</div>
                  </div>
                  <div className="rounded-lg border border-red-200 bg-red-50 px-2 py-1">
                    <div className="text-red-500">{t("projects:worktreeCreateSummaryFailed", "失败") as string}</div>
                    <div className="font-semibold text-red-700">{failedCount}</div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
                    <div className="text-slate-400">{t("projects:worktreeCreateSummaryRunning", "进行中") as string}</div>
                    <div className="font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">{runningCount}</div>
                  </div>
                </div>

                {sortedStates.length > 0 ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] overflow-hidden">
                    <ScrollArea className="h-[min(15rem,30vh)]">
                      <div className="p-2 space-y-2">
                        {sortedStates.map((state) => {
                          const worktreeKey = String(state?.key || "").trim();
                          const postState = worktreeCreateProgress.postStateByKey?.[worktreeKey] || { status: "idle" as const };
                          const createStatus = (state?.status || "creating") as WorktreeCreateTaskItemStatus;
                          const postStatus = (postState.status || "idle") as "idle" | "running" | "success" | "error";
                          return (
                            <div key={worktreeKey || `${state.providerId}-${state.index}`} className="rounded-md border border-slate-200 bg-white p-2 dark:border-[var(--cf-border)] dark:bg-[var(--cf-bg)] space-y-1">
                              <div className="flex items-center justify-between gap-2 text-[11px]">
                                <div className="font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
                                  {String(state.providerId || "").toUpperCase()} · wt{Math.max(0, Math.floor(Number(state.index) || 0))}
                                </div>
                                <div className="flex items-center gap-1">
                                  <span className={`rounded border px-1.5 py-0.5 ${toStatusClassName(createStatus)}`}>
                                    {(t("projects:worktreeCreateItemStatusCreate", "创建") as string)}：{toCreateStatusLabel(createStatus)}
                                  </span>
                                  <span className={`rounded border px-1.5 py-0.5 ${toStatusClassName(postStatus === "running" ? "running" : postStatus)}`}>
                                    {(t("projects:worktreeCreateItemStatusPost", "后续") as string)}：{toPostStatusLabel(postStatus)}
                                  </span>
                                </div>
                              </div>
                              <div className="text-[11px] text-slate-500 break-all font-mono">{state.worktreePath}</div>
                              <div className="text-[11px] text-slate-500 break-all font-mono">{state.wtBranch}</div>
                              {state.detail && createStatus === "creating" ? (
                                <div className="text-[11px] text-slate-600 dark:text-[var(--cf-text-secondary)]">{state.detail}</div>
                              ) : null}
                              {state.error ? (
                                <div className="text-[11px] text-red-700 whitespace-pre-wrap break-words">{state.error}</div>
                              ) : null}
                              {postState.error ? (
                                <div className="text-[11px] text-red-700 whitespace-pre-wrap break-words">{postState.error}</div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    </ScrollArea>
                  </div>
                ) : null}

                {worktreeCreateProgress.error ? (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 whitespace-pre-wrap break-words">
                    {worktreeCreateProgress.error}
                  </div>
                ) : null}

                <div className="rounded-lg border border-slate-200 bg-slate-50 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] overflow-hidden">
                  <ScrollArea className="h-[min(11rem,24vh)]">
                    <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words p-3 text-slate-700 dark:text-[var(--cf-text-secondary)]">
                      {worktreeCreateProgress.log || ""}
                    </pre>
                  </ScrollArea>
                </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-1 shrink-0">
                  {status === "running" || status === "canceling" ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs"
                      disabled={status !== "running"}
                      onClick={async () => {
                        const taskId = String(worktreeCreateProgress.taskId || "").trim();
                        if (!taskId) return;
                        // 乐观更新，避免用户感觉“点了没反应”
                        setWorktreeCreateProgress((prev) => (prev.taskId === taskId ? { ...prev, status: "canceling" } : prev));
                        try { await (window as any).host?.gitWorktree?.createTaskCancel?.({ taskId }); } catch {}
                      }}
                    >
                      {status === "canceling"
                        ? (t("projects:worktreeCreateCanceling", "取消中…") as string)
                        : (t("projects:worktreeCreateCancelAction", "取消创建") as string)}
                    </Button>
                  ) : null}
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setWorktreeCreateProgress((prev) => ({ ...prev, open: false }))}>
                    {t("common:close", "关闭") as string}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
	      </Dialog>

		      {/* worktree 合并进度：展示主进程执行合并流程的实时输出，可关闭查看 */}
	      <Dialog
	        open={worktreeRecycleProgress.open}
	        onOpenChange={(open) => {
	          if (open) return;
	          setWorktreeRecycleProgress((prev) => ({ ...prev, open: false }));
	        }}
	      >
	        <DialogContent className="max-w-3xl">
	          <DialogHeader className="pb-2">
		            <DialogTitle>{t("projects:worktreeRecycleProgressTitle", "合并 worktree（进度）") as string}</DialogTitle>
		            <DialogDescription>
		              {t("projects:worktreeRecycleProgressDesc", "展示合并过程的实时日志；你可以随时关闭该窗口，合并仍会继续执行。") as string}
		            </DialogDescription>
	          </DialogHeader>
	          {(function renderWorktreeRecycleProgressBody() {
	            const project = projectsRef.current.find((x) => x.id === worktreeRecycleProgress.projectId) || null;
	            const status = worktreeRecycleProgress.status;
	            const statusLabel =
		              status === "running"
		                ? (t("projects:worktreeRecycling", "合并中…") as string)
		                : status === "success"
	                  ? (t("common:done", "完成") as string)
	                  : (t("common:failed", "失败") as string);
	            const statusIcon =
	              status === "running" ? (
	                <Loader2 className="h-4 w-4 animate-spin text-slate-500" />
	              ) : status === "success" ? (
	                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
	              ) : (
	                <TriangleAlert className="h-4 w-4 text-red-600" />
	              );

	            const dirForOpen = String(worktreeRecycleDialog.repoMainPath || project?.winPath || "").trim();

	            return (
	              <div className="space-y-3">
	                {project ? (
	                  <div className="rounded-lg border border-slate-200/70 bg-white/60 px-3 py-2 text-xs text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)] space-y-1">
	                    <div className="text-[9px] uppercase font-bold text-slate-400 tracking-wider">Worktree</div>
	                    <div className="font-mono break-all">{project.winPath}</div>
	                    <div className="text-[9px] uppercase font-bold text-slate-400 tracking-wider mt-1">Task</div>
	                    <div className="font-mono break-all">{worktreeRecycleProgress.taskId}</div>
	                  </div>
	                ) : null}

	                <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-[var(--cf-text-primary)]">
	                  {statusIcon}
	                  <span className="font-semibold">{statusLabel}</span>
	                  {worktreeRecycleProgress.updatedAt ? (
	                    <span className="text-[10px] text-slate-400">
	                      {new Date(worktreeRecycleProgress.updatedAt).toLocaleTimeString()}
	                    </span>
	                  ) : null}
	                </div>

	                {worktreeRecycleProgress.error ? (
	                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 whitespace-pre-wrap break-words">
	                    {worktreeRecycleProgress.error}
	                  </div>
	                ) : null}

	                <div className="rounded-lg border border-slate-200 bg-slate-50 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] overflow-hidden">
	                  <ScrollArea className="h-[22rem]">
	                    <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words p-3 text-slate-700 dark:text-[var(--cf-text-secondary)]">
	                      {worktreeRecycleProgress.log || ""}
	                    </pre>
	                  </ScrollArea>
	                </div>

	                <div className="flex justify-end gap-2 pt-1">
	                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setWorktreeRecycleProgress((prev) => ({ ...prev, open: false }))}>
	                    {t("common:close", "关闭") as string}
	                  </Button>
	                  <Button
	                    variant="secondary"
	                    size="sm"
	                    className="h-8 text-xs"
	                    onClick={async () => {
	                      try { if (dirForOpen) await (window as any).host?.gitWorktree?.openExternalTool?.(dirForOpen); } catch {}
	                    }}
	                    disabled={!dirForOpen}
	                  >
	                    {t("projects:gitOpenExternalTool", "打开外部 Git 工具") as string}
	                  </Button>
	                  <Button
	                    variant="secondary"
	                    size="sm"
	                    className="h-8 text-xs"
	                    onClick={async () => {
	                      try { if (dirForOpen) await (window as any).host?.gitWorktree?.openTerminal?.(dirForOpen); } catch {}
	                    }}
	                    disabled={!dirForOpen}
	                  >
	                    {t("projects:gitOpenTerminal", "在外部终端 / Git Bash 打开") as string}
	                  </Button>
	                </div>
	              </div>
	            );
	          })()}
	        </DialogContent>
	      </Dialog>

		      {/* 将 worktree 变更合并到目标分支（squash/rebase） */}
	      <Dialog
	        open={worktreeRecycleDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          closeWorktreeRecycleDialog();
        }}
      >
        <DialogContent className="max-w-md">
	          <DialogHeader className="pb-2 border-b border-slate-100 dark:border-slate-800/50">
		            <DialogTitle>{t("projects:worktreeRecycleTitle", "将 worktree 变更合并到目标分支") as string}</DialogTitle>
		            <DialogDescription>{t("projects:worktreeRecycleDesc", "将源分支的提交合并到目标分支。若发生冲突，请先解决冲突后再继续；必要时可使用命令行 Git 完成操作。") as string}</DialogDescription>
	          </DialogHeader>
          {(function renderRecycleBody() {
            const project = projectsRef.current.find((x) => x.id === worktreeRecycleDialog.projectId) || null;
            if (!project) return null;
            const branches = Array.isArray(worktreeRecycleDialog.branches) ? worktreeRecycleDialog.branches : [];
            const base = String(worktreeRecycleDialog.baseBranch || "").trim();
            const wt = String(worktreeRecycleDialog.wtBranch || "").trim();
            const branchOptions = Array.from(new Set(branches.map((x) => String(x || "").trim()).filter(Boolean)));
            const forkBaseRefForSubmit = String(worktreeRecycleDialog.forkPointValue || "").trim();
            const canSubmitRecycle =
              !worktreeRecycleDialog.loading &&
              !worktreeRecycleDialog.running &&
              !!base &&
              !!wt &&
              (worktreeRecycleDialog.range !== "since_fork" || !!forkBaseRefForSubmit);

            return (
              <div className="space-y-3">
                {worktreeRecycleDialog.error ? (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-[11px] font-medium text-red-800 flex items-center gap-2">
                    <TriangleAlert className="h-3.5 w-3.5" />
                    {worktreeRecycleDialog.error}
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
	                        {t("projects:worktreeRecycleBaseBranch", "目标分支") as string}
                      </label>
                      <select
                        className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-[var(--cf-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--cf-accent)] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-solid)] dark:text-[var(--cf-text-primary)]"
                        value={base}
                        disabled={worktreeRecycleDialog.loading || worktreeRecycleDialog.running}
                        onChange={(e) =>
                          setWorktreeRecycleDialog((prev) => ({
                            ...prev,
                            baseBranch: e.target.value,
                            forkPointValue: "",
                            forkPointTouched: false,
                            forkPointPinned: [],
                            forkPointSearchItems: [],
                            forkPointSearchQuery: "",
                            forkPointPinnedLoading: false,
                            forkPointSearchLoading: false,
                            forkPointError: undefined,
                            error: undefined,
                          }))
                        }
                      >
                        {!base ? (
                          <option value="" disabled>
                            {t("projects:worktreeRecycleSelectBranchPlaceholder", "请选择") as string}
                          </option>
                        ) : null}
                        {branchOptions.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
                        {t("projects:worktreeRecycleWtBranch", "源分支") as string}
                      </label>
                      <select
                        className="h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-900 focus:border-[var(--cf-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--cf-accent)] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-solid)] dark:text-[var(--cf-text-primary)]"
                        value={wt}
                        disabled={worktreeRecycleDialog.loading || worktreeRecycleDialog.running}
                        onChange={(e) =>
                          setWorktreeRecycleDialog((prev) => ({
                            ...prev,
                            wtBranch: e.target.value,
                            forkPointValue: "",
                            forkPointTouched: false,
                            forkPointPinned: [],
                            forkPointSearchItems: [],
                            forkPointSearchQuery: "",
                            forkPointPinnedLoading: false,
                            forkPointSearchLoading: false,
                            forkPointError: undefined,
                            error: undefined,
                          }))
                        }
                      >
                        {!wt ? (
                          <option value="" disabled>
                            {t("projects:worktreeRecycleSelectBranchPlaceholder", "请选择") as string}
                          </option>
                        ) : null}
                        {branchOptions.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    </div>
                </div>

	                <div className="space-y-1.5">
	                  <div className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
	                    {t("projects:worktreeRecycleRange", "合并范围") as string}
	                  </div>
                  <div className="flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
                    {(["since_fork", "full"] as const).map((r) => {
                      const isSelected = worktreeRecycleDialog.range === r;
                      return (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setWorktreeRecycleDialog((prev) => ({ ...prev, range: r, forkPointError: undefined, error: undefined }))}
                          disabled={worktreeRecycleDialog.loading || worktreeRecycleDialog.running}
                          className={`flex-1 py-1 text-[10px] font-medium rounded transition-all ${
                            isSelected
                              ? "bg-white dark:bg-slate-600 text-slate-900 dark:text-white shadow-sm"
                              : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                          }`}
                        >
	                          {r === "since_fork"
	                            ? (t("projects:worktreeRecycleRangeSinceFork", "仅包含分叉点之后的提交（推荐）") as string)
	                            : (t("projects:worktreeRecycleRangeFull", "包含全部提交") as string)}
	                        </button>
	                      );
	                    })}
	                  </div>
	                  <p className="text-[9px] text-slate-500 px-1 italic">
	                    {worktreeRecycleDialog.range === "since_fork"
	                      ? (t("projects:worktreeRecycleRangeHintSinceFork", "以分叉点（merge-base）为边界，仅纳入后续提交，通常可降低冲突概率。") as string)
	                      : (t("projects:worktreeRecycleRangeHintFull", "纳入源分支的全部提交。") as string)}
	                  </p>
	                </div>

                {worktreeRecycleDialog.range === "since_fork" ? (
                  <div className="space-y-2">
	                    <div className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
	                      {t("projects:worktreeRecycleForkPointTitle", "分叉点（merge-base）") as string}
	                    </div>
                      <p className="text-[9px] text-slate-500 px-1 italic">
                        {t("projects:worktreeRecycleForkPointDesc", "用于确定“分叉点之后”的提交范围。") as string}
                      </p>

	                    <Combobox
	                      showTagInTrigger
	                      value={String(worktreeRecycleDialog.forkPointValue || "").trim()}
	                      onValueChange={(v) =>
	                        setWorktreeRecycleDialog((prev) => ({
	                          ...prev,
	                          forkPointValue: v,
                          forkPointTouched: true,
                          forkPointSearchQuery: "",
                          forkPointError: undefined,
                          error: undefined,
                        }))
                      }
                      groups={[
                        {
                          key: "pinned",
                          label: t("projects:worktreeRecycleForkPointGroupPinned", "推荐") as string,
                          items: (worktreeRecycleDialog.forkPointPinned || []).map((x) => ({
                            value: x.value,
                            title: x.title,
                            subtitle: x.subtitle,
                            tag: x.tag,
                          })),
                        },
                        {
                          key: "history",
                          label: t("projects:worktreeRecycleForkPointGroupHistory", "提交记录") as string,
                          items: (worktreeRecycleDialog.forkPointSearchItems || []).map((x) => ({
                            value: x.value,
                            title: x.title,
                            subtitle: x.subtitle,
                            tag: x.tag,
                          })),
                        },
                      ]}
                      placeholder={t("projects:worktreeRecycleForkPointPlaceholder", "选择分叉点…") as string}
                      searchPlaceholder={t("projects:worktreeRecycleForkPointSearchPlaceholder", "搜索提交信息（支持粘贴提交号/引用并回车校验）") as string}
                      emptyText={t("projects:worktreeRecycleForkPointEmpty", "无匹配提交") as string}
                      disabled={worktreeRecycleDialog.loading || worktreeRecycleDialog.running}
                      loading={worktreeRecycleDialog.forkPointPinnedLoading || worktreeRecycleDialog.forkPointSearchLoading}
                      searchValue={String(worktreeRecycleDialog.forkPointSearchQuery || "")}
                      onSearchValueChange={(q) => setWorktreeRecycleDialog((prev) => ({ ...prev, forkPointSearchQuery: String(q ?? "") }))}
                      customEntry={{
                        title: (ref) => (t("projects:worktreeRecycleForkPointCustomTitle", "使用：{ref}", { ref }) as string),
                        subtitle: () => (t("projects:worktreeRecycleForkPointCustomSubtitle", "校验并使用该引用") as string),
                        tag: t("projects:worktreeRecycleForkPointTagManual", "手动") as string,
                      }}
                      onEnterCustomValue={(raw) => void validateAndSelectForkPointRef(raw)}
                    />

                    {worktreeRecycleDialog.forkPointError ? (
                      <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[10px] text-amber-800 whitespace-pre-wrap break-words">
                        {worktreeRecycleDialog.forkPointError}
                      </div>
                    ) : null}
                  </div>
                ) : null}

	                <div className="space-y-1.5">
	                  <div className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
	                    {t("projects:worktreeRecycleMode", "合并方式") as string}
	                  </div>
                  <div className="flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
                    {(["squash", "rebase"] as const).map((m) => {
                        const isSelected = worktreeRecycleDialog.mode === m;
                        return (
                            <button
                                key={m}
                                type="button"
                                onClick={() => setWorktreeRecycleDialog((prev) => ({ ...prev, mode: m }))}
                                disabled={worktreeRecycleDialog.loading || worktreeRecycleDialog.running}
                                className={`flex-1 py-1 text-[10px] font-medium rounded transition-all ${
                                    isSelected
                                        ? "bg-white dark:bg-slate-600 text-slate-900 dark:text-white shadow-sm"
                                        : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
                                }`}
	                            >
	                                {m === "squash"
	                                    ? t("projects:worktreeRecycleModeSquash", "压缩（Squash，推荐）")
	                                    : t("projects:worktreeRecycleModeRebase", "变基（Rebase）")}
	                            </button>
	                        );
	                    })}
	                  </div>
	                  <p className="text-[9px] text-slate-500 px-1 italic">
	                      {worktreeRecycleDialog.mode === "squash"
	                        ? t("projects:worktreeRecycleSquashHint", "将源分支的所有提交压缩为一个提交，使目标分支历史更整洁。")
	                        : t("projects:worktreeRecycleRebaseHint", "将源分支的提交按顺序重放到目标分支之上，保留每个提交。")}
	                  </p>
	                </div>

                {worktreeRecycleDialog.mode === "squash" ? (
	                  <div className="space-y-1">
	                    <div className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
	                      {t("projects:worktreeRecycleCommitMessage", "提交说明（可选）") as string}
	                    </div>
                    <Input
                      value={String(worktreeRecycleDialog.commitMessage || "")}
                      onChange={(e: any) => setWorktreeRecycleDialog((prev) => ({ ...prev, commitMessage: e.target.value }))}
	                      placeholder={t("projects:worktreeRecycleCommitMessagePlaceholder", "squash: <源分支> -> <目标分支>") as string}
	                      className="h-8 font-mono text-[11px]"
	                      disabled={worktreeRecycleDialog.loading || worktreeRecycleDialog.running}
	                    />
	                  </div>
                ) : null}

                <div className="flex justify-end gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800/50">
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={closeWorktreeRecycleDialog} disabled={worktreeRecycleDialog.running}>
                    {t("common:cancel", "取消") as string}
                  </Button>
	                  <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void submitWorktreeRecycle()} disabled={!canSubmitRecycle}>
	                    {worktreeRecycleDialog.running ? (t("projects:worktreeRecycling", "合并中…") as string) : (t("projects:worktreeRecycleAction", "合并") as string)}
	                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* 工作区保留项设置 */}
      <Dialog
        open={worktreePostSetupDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          closeWorktreePostSetupDialog();
        }}
      >
        <DialogContent className="max-w-[560px] !p-4">
          <DialogHeader className="mb-3 pb-1.5 border-b border-slate-100 dark:border-slate-800/50">
            <DialogTitle className="!mb-1 text-[15px] leading-none">
              {t("projects:worktreePostSetupTitle", "工作区保留项设置") as string}
            </DialogTitle>
            <DialogDescription className="text-[12px] leading-snug">
              {t("projects:worktreePostSetupDesc", "创建子工作区后会复制这些项目内文件/文件夹，并可执行一条初始化命令。") as string}
            </DialogDescription>
          </DialogHeader>
          {(function renderWorktreePostSetupDialog() {
            const project = projectsRef.current.find((item) => item.id === worktreePostSetupDialog.projectId) || null;
            const items = parseWorktreePostSetupItemsDraft(worktreePostSetupDialog.itemsDraft);
            return (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
                      {t("projects:worktreePostSetupItemsLabel", "保留文件/文件夹") as string}
                    </label>
                    <div className="flex items-center gap-1.5">
                      <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={() => void appendWorktreePostSetupPath("file")} disabled={worktreePostSetupDialog.saving || !project}>
                        <FileText className="mr-1 h-3.5 w-3.5" /> {t("projects:worktreePostSetupAddFile", "添加文件") as string}
                      </Button>
                      <Button variant="outline" size="sm" className="h-7 px-2 text-[11px]" onClick={() => void appendWorktreePostSetupPath("folder")} disabled={worktreePostSetupDialog.saving || !project}>
                        <FolderOpen className="mr-1 h-3.5 w-3.5" /> {t("projects:worktreePostSetupAddFolder", "添加文件夹") as string}
                      </Button>
                    </div>
                  </div>
                  <Input
                    multiline
                    value={worktreePostSetupDialog.itemsDraft}
                    onChange={(e: any) => setWorktreePostSetupDialog((prev) => ({ ...prev, itemsDraft: e.target.value, error: undefined }))}
                    placeholder={t("projects:worktreePostSetupItemsPlaceholder", ".env.local\n.config/local") as string}
                    className="min-h-[104px] font-mono text-[11px]"
                    disabled={worktreePostSetupDialog.saving}
                  />
                  <p className="text-[11px] text-slate-500 dark:text-[var(--cf-text-secondary)]">
                    {t("projects:worktreePostSetupItemsHint", "每行一个项目内相对路径；node_modules、.git、dist 不会被复制。") as string}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[11px] font-semibold text-slate-700 dark:text-[var(--cf-text-primary)]">
                    {t("projects:worktreePostSetupCommandLabel", "创建后执行命令") as string}
                  </label>
                  <Input
                    value={worktreePostSetupDialog.commandDraft}
                    onChange={(e: any) => setWorktreePostSetupDialog((prev) => ({ ...prev, commandDraft: e.target.value, error: undefined }))}
                    placeholder={t("projects:worktreePostSetupCommandPlaceholder", "npm ci") as string}
                    className="h-8 font-mono text-[11px]"
                    disabled={worktreePostSetupDialog.saving}
                  />
                  <p className="text-[11px] text-slate-500 dark:text-[var(--cf-text-secondary)]">
                    {t("projects:worktreePostSetupCommandHint", "命令会在新工作区目录内执行；留空则不执行。") as string}
                  </p>
                </div>

                <label className="flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] text-slate-700 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface)] dark:text-[var(--cf-text-primary)]">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-3.5 w-3.5"
                    checked={worktreePostSetupDialog.applyAfterReset}
                    disabled={worktreePostSetupDialog.saving}
                    onChange={(e) => setWorktreePostSetupDialog((prev) => ({ ...prev, applyAfterReset: e.target.checked, error: undefined }))}
                  />
                  <span>
                    {t("projects:worktreePostSetupApplyAfterReset", "重置后重新应用保留项和命令") as string}
                  </span>
                </label>

                {items.length > 0 ? (
                  <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-[11px] dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-solid)]">
                    <div className="mb-1 font-semibold text-slate-600 dark:text-[var(--cf-text-secondary)]">{t("projects:worktreePostSetupPreview", "将保留") as string}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {items.map((item) => (
                        <span key={item.relativePath} className="rounded border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:border-[var(--cf-border)] dark:text-[var(--cf-text-primary)]">
                          {item.relativePath}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}

                {worktreePostSetupDialog.error ? (
                  <div className="rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-[11px] font-medium text-red-800 flex items-center gap-2">
                    <TriangleAlert className="h-3.5 w-3.5" />
                    {worktreePostSetupDialog.error}
                  </div>
                ) : null}

                <div className="flex justify-end gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800/50">
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={closeWorktreePostSetupDialog} disabled={worktreePostSetupDialog.saving}>
                    {t("common:cancel", "取消") as string}
                  </Button>
                  <Button variant="secondary" size="sm" className="h-8 text-xs" onClick={() => void saveWorktreePostSetupDialog()} disabled={worktreePostSetupDialog.saving}>
                    {worktreePostSetupDialog.saving ? (t("common:saving", "保存中…") as string) : (t("common:save", "保存") as string)}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

	      {/* 删除 worktree / 重置到目标分支（必要时强确认） */}
      <Dialog
        open={worktreeDeleteDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          closeWorktreeDeleteDialog();
        }}
      >
        <DialogContent className="max-w-[452px] !p-4">
          <DialogHeader className="mb-3 pb-1.5 border-b border-slate-100 dark:border-slate-800/50">
	            <DialogTitle className="!mb-1 text-[15px] leading-none">
	              {worktreeDeleteDialog.action === "reset"
	                ? (t("projects:worktreeResetTitle", "重置到目标分支") as string)
	                : worktreeDeleteDialog.afterRecycle
	                  ? (t("projects:worktreeDeleteAfterRecycleTitle", "合并成功，是否删除该 worktree？") as string)
	                  : (t("projects:worktreeDeleteTitle", "删除 worktree") as string)}
	            </DialogTitle>
	            <DialogDescription className={`text-[12px] leading-snug ${worktreeDeleteDialog.action === "reset" ? "whitespace-pre-line" : ""}`}>
	              {worktreeDeleteDialog.action === "reset"
	                ? (t("projects:worktreeResetDesc", "将该 worktree 重置到所选分支当前指向的修订版，并清理工作区。未提交修改会被丢弃。") as string)
	                : (t("projects:worktreeDeleteDesc", "将执行 git worktree remove，并删除该 worktree 的专用分支。") as string)}
	            </DialogDescription>
          </DialogHeader>
          {(function renderDeleteBody() {
            const project = projectsRef.current.find((x) => x.id === worktreeDeleteDialog.projectId) || null;
            if (!project) return null;
            const isReset = worktreeDeleteDialog.action === "reset";
            const needForceReset = isReset && worktreeDeleteDialog.needsForceResetWorktree === true;
            const needForceRemove = !isReset && worktreeDeleteDialog.needsForceRemoveWorktree === true;
            const needForceBranch = !isReset && worktreeDeleteDialog.needsForceDeleteBranch === true;
            const selectedResetTargetBranch = String(worktreeDeleteDialog.resetTargetBranch || "").trim();
            const forceHint = needForceReset
              ? (t("projects:worktreeResetForceHint", "检测到未提交修改：强制重置将丢弃这些修改。") as string)
              : needForceRemove
                ? (t("projects:worktreeDeleteForceRemoveHint", "检测到未提交修改：强制移除将丢弃这些修改。") as string)
                : needForceBranch
                  ? (t("projects:worktreeDeleteForceBranchHint", "分支未合并：强制删除将丢失该分支上的提交。") as string)
                  : "";
	            const primaryLabel = isReset
	              ? (needForceReset ? (t("projects:worktreeResetForceAction", "强制重置") as string) : (t("projects:worktreeResetAction", "重置") as string))
	              : needForceRemove || needForceBranch
	                ? (t("projects:worktreeDeleteForceAction", "强制删除") as string)
	                : (t("projects:worktreeDeleteAction", "删除") as string);
	            const runningLabel = isReset ? (t("projects:worktreeResetting", "重置中…") as string) : (t("projects:worktreeDeleting", "删除中…") as string);
            const resetHint = isReset
              ? (t("projects:worktreeDeleteResetHintChecked", "将重置到 {branch} 并清理；不会执行“移除 worktree”。", { branch: selectedResetTargetBranch || (t("projects:worktreeRecycleSelectBranchPlaceholder", "请选择") as string) }) as string)
              : (t("projects:worktreeDeleteResetHint", "保留目录，仅将该 worktree 重置到所选分支并清理；不会执行“移除 worktree”。") as string);
            const doSubmit = () =>
              isReset ? void submitWorktreeDelete({ forceResetWorktree: needForceReset }) : void submitWorktreeDelete({ forceRemoveWorktree: needForceRemove, forceDeleteBranch: needForceBranch });

	            return (
	              <div className="space-y-2">
	                <div className="flex items-center gap-2 rounded-apple border border-slate-200/60 bg-slate-50/60 px-2.5 py-1.5 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
	                  <div className="shrink-0 rounded-full bg-white/85 px-2 py-0.5 text-[9px] font-apple-semibold uppercase tracking-[0.14em] text-slate-500 shadow-apple-inner dark:bg-[var(--cf-surface-solid)] dark:text-[var(--cf-text-muted)]">
	                    {t("projects:worktreePath", "PATH") as string}
	                  </div>
	                  <div className="min-w-0 truncate font-mono text-[10px] leading-tight text-slate-700 dark:text-[var(--cf-text-secondary)]" title={project.winPath}>
	                    {project.winPath}
	                  </div>
	                </div>

                  <div
                    className={`rounded-apple border px-2.5 py-2 transition-all duration-apple ease-apple ${
                      isReset
                        ? "border-[var(--cf-accent)]/15 bg-[var(--cf-surface-solid)]/95 shadow-apple-xs"
                        : "border-[var(--cf-border)] bg-[var(--cf-surface-muted)]/75 hover:border-[var(--cf-border-strong)]"
                    }`}
                  >
                    <label className="group flex cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={worktreeDeleteDialog.action === "reset"}
                        disabled={worktreeDeleteDialog.running}
                        onChange={(e) => {
                          const preferResetToMain = e.target.checked === true;
                          const prefsKey = String(worktreeDeleteDialog.prefsKey || "").trim();
                          if (prefsKey) saveWorktreeDeletePrefs(prefsKey, { preferResetToMain });
                          setWorktreeDeleteDialog((prev) => ({
                            ...prev,
                            action: preferResetToMain ? "reset" : "delete",
                            needsForceRemoveWorktree: false,
                            needsForceDeleteBranch: false,
                            needsForceResetWorktree: false,
                            progress: undefined,
                            error: undefined,
                          }));
                        }}
                      />
                      <span
                        className={`mt-[1px] flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[6px] border transition-all duration-apple ease-apple ${
                          isReset
                            ? "border-[var(--cf-accent)] bg-[var(--cf-accent)] text-white shadow-apple-sm"
                            : "border-[var(--cf-border-strong)] bg-white/80 text-transparent group-hover:border-[var(--cf-accent)]/45 dark:bg-[var(--cf-surface-solid)]"
                        }`}
                      >
                        <Check className={`h-3 w-3 transition-all duration-apple ease-apple ${isReset ? "scale-100 opacity-100" : "scale-75 opacity-0"}`} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-[11px] font-apple-semibold leading-none text-[var(--cf-text-primary)]">
                              {t("projects:worktreeDeleteResetOption", "保留目录并重置") as string}
                            </div>
                            {!isReset ? (
                              <div className="mt-0.5 text-[10px] leading-snug text-[var(--cf-text-secondary)]">
                                {resetHint}
                              </div>
                            ) : null}
                          </div>
                          {isReset && selectedResetTargetBranch ? (
                            <div className="hidden max-w-[42%] shrink-0 items-center gap-1 rounded-full border border-[var(--cf-accent)]/15 bg-[var(--cf-accent)]/7 px-2 py-[3px] text-[10px] font-apple-medium text-[var(--cf-accent)] sm:inline-flex">
                              <GitBranch className="h-[11px] w-[11px] shrink-0" />
                              <span className="truncate">{selectedResetTargetBranch}</span>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </label>

                    <div className={`overflow-hidden transition-all duration-300 ease-apple ${isReset ? "mt-1.5 max-h-24 opacity-100" : "mt-0 max-h-0 opacity-0"}`}>
                      <div className="animate-in fade-in slide-in-from-top-1 duration-300 ease-apple ml-[26px]">
                        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-2">
                          <div className="flex items-center gap-1.5 text-[10px] text-[var(--cf-text-muted)]">
                            <GitBranch className="h-3 w-3 shrink-0" />
                            <span className="uppercase tracking-[0.14em] font-apple-semibold">
                              {t("projects:worktreeDeleteResetBranchLabel", "目标分支") as string}
                            </span>
                          </div>
                          <div className="relative min-w-0">
                            <select
                              className="h-[30px] w-full appearance-none rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] pl-3 pr-10 text-[12px] text-[var(--cf-text-primary)] outline-none shadow-apple-inner transition-all duration-apple ease-apple hover:border-[var(--cf-border-strong)] focus:border-[var(--cf-accent)]/35 focus:ring-2 focus:ring-[var(--cf-accent)]/10 disabled:cursor-not-allowed disabled:opacity-60"
                              value={selectedResetTargetBranch}
                              disabled={worktreeDeleteDialog.running || worktreeDeleteDialog.loadingBranches || worktreeDeleteDialog.branches.length === 0}
                              onChange={(e) =>
                                setWorktreeDeleteDialog((prev) => ({
                                  ...prev,
                                  resetTargetBranch: e.target.value,
                                  needsForceResetWorktree: false,
                                  progress: undefined,
                                  error: undefined,
                                }))
                              }
                            >
                              {!selectedResetTargetBranch ? (
                                <option value="" disabled>
                                  {worktreeDeleteDialog.loadingBranches
                                    ? (t("projects:worktreeDeleteResetBranchLoading", "正在读取分支…") as string)
                                    : worktreeDeleteDialog.branches.length === 0
                                      ? (t("projects:worktreeDeleteResetBranchEmpty", "未找到可选分支") as string)
                                      : (t("projects:worktreeRecycleSelectBranchPlaceholder", "请选择") as string)}
                                </option>
                              ) : null}
                              {worktreeDeleteDialog.branches.map((branch) => (
                                <option key={branch} value={branch}>
                                  {branch}
                                </option>
                              ))}
                            </select>
                            <div className="pointer-events-none absolute inset-y-0 right-1 flex items-center">
                              <div className="flex h-5 w-5 items-center justify-center rounded-full border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] text-[var(--cf-text-muted)] shadow-apple-inner">
                                {worktreeDeleteDialog.loadingBranches ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ChevronDown className="h-3 w-3" />
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                        {worktreeDeleteDialog.branchLoadError ? (
                          <div className="mt-1.5 rounded-apple border border-amber-200/80 bg-amber-50/90 px-2 py-1.5 text-[10px] leading-snug text-amber-800 shadow-apple-inner dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">
                            {worktreeDeleteDialog.branchLoadError}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </div>
	                {worktreeDeleteDialog.afterRecycleHint ? (
	                  <div className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] text-blue-800 whitespace-pre-line">
	                    {worktreeDeleteDialog.afterRecycleHint}
	                  </div>
	                ) : null}
                {forceHint ? (
	                  <div className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 flex gap-2 items-start">
                    <TriangleAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="text-[10px] text-amber-800 leading-normal font-medium">
	                    {forceHint}
	                  </div>
	</div>
                ) : null}
                {worktreeDeleteDialog.running && worktreeDeleteDialog.progress ? (
                  <div className="flex items-center gap-2 rounded-md border border-[var(--cf-border)] bg-[var(--cf-surface-muted)]/75 px-2 py-1.5 text-[10px] leading-snug text-[var(--cf-text-secondary)]">
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--cf-accent)]" />
                    <span className="min-w-0 truncate">{worktreeDeleteDialog.progress}</span>
                  </div>
                ) : null}
                {worktreeDeleteDialog.error ? (
                  <div className="rounded-md border border-red-200 bg-red-50 px-2 py-1.5 text-[10px] font-medium text-red-800 flex items-center gap-2">
                    <TriangleAlert className="h-3.5 w-3.5" />
                    {worktreeDeleteDialog.error}
                  </div>
                ) : null}

                <div className="flex justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/50">
                  <Button variant="outline" size="sm" className="h-7 px-3 text-[11px]" onClick={closeWorktreeDeleteDialog} disabled={worktreeDeleteDialog.running}>
                    {t("common:cancel", "取消") as string}
                  </Button>
                  <Button
                    variant={needForceReset || needForceRemove || needForceBranch ? "danger" : "secondary"}
                    size="sm"
                    className="h-7 px-3 text-[11px]"
                    onClick={doSubmit}
                    disabled={worktreeDeleteDialog.running || (isReset && (worktreeDeleteDialog.loadingBranches || !selectedResetTargetBranch))}
                  >
                    {worktreeDeleteDialog.running ? runningLabel : primaryLabel}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

	      {/* 合并完成后的可选操作：删除 / 重置 / 稍后 */}
      <Dialog
        open={worktreePostRecycleDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          setWorktreePostRecycleDialog((prev) => ({ ...prev, open: false }));
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader className="pb-2 border-b border-slate-100 dark:border-slate-800/50">
	            <DialogTitle>{t("projects:worktreePostRecycleTitle", "合并完成") as string}</DialogTitle>
	            <DialogDescription>
	              {t("projects:worktreePostRecycleDesc", "已将变更合并到目标分支。你可以选择删除该 worktree，或将其重置到目标分支以便复用。") as string}
	            </DialogDescription>
          </DialogHeader>
          {(function renderPostRecycleBody() {
            const project = projectsRef.current.find((x) => x.id === worktreePostRecycleDialog.projectId) || null;
            if (!project) return null;
            const hint = worktreePostRecycleDialog.hint;
            const close = () => setWorktreePostRecycleDialog((prev) => ({ ...prev, open: false }));
            return (
              <div className="space-y-3">
                {hint ? (
                  <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 whitespace-pre-line dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)]">
                    {hint}
                  </div>
                ) : null}

                <div className="flex justify-end gap-2 pt-1 border-t border-slate-100 dark:border-slate-800/50">
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={close}>
                    {t("projects:worktreePostRecycleActionLater", "稍后") as string}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => {
                      close();
                      void openWorktreeDeleteDialog(project, true, "reset", hint);
                    }}
                  >
	                    {t("projects:worktreePostRecycleActionReset", "重置到目标分支") as string}
	                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    className="h-8 text-xs"
                    onClick={() => {
                      close();
                      void openWorktreeDeleteDialog(project, true, "delete", hint);
                    }}
                  >
                    {t("projects:worktreePostRecycleActionDelete", "删除该子 worktree") as string}
                  </Button>
                </div>
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog
        open={worktreeRecycleTerminalAgentsDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          resolveWorktreeRecycleTerminalAgentsConfirm(false);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("projects:worktreeRecycleTerminalAgentsTitle", "终端代理仍在运行") as string}</DialogTitle>
            <DialogDescription>
              {t(
                "projects:worktreeRecycleTerminalAgentsDesc",
                "检测到当前项目存在 {count} 个终端代理仍在运行。继续合并可能影响正在运行的任务/进程。是否继续？",
                { count: worktreeRecycleTerminalAgentsDialog.count }
              ) as string}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => resolveWorktreeRecycleTerminalAgentsConfirm(false)}>
              {t("common:cancel", "取消") as string}
            </Button>
            <Button variant="secondary" onClick={() => resolveWorktreeRecycleTerminalAgentsConfirm(true)}>
              {t("common:continue", "继续") as string}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={worktreeBlockedDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          resolveWorktreeDeleteResetTerminalAgentsConfirm(false);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("projects:worktreeDeleteResetTerminalAgentsTitle", "检测到终端代理仍在运行") as string}</DialogTitle>
            <DialogDescription>
              {t(
                "projects:worktreeDeleteResetTerminalAgentsDesc",
                "当前项目存在 {count} 个终端代理仍在运行。继续删除/重置 worktree 可能影响正在执行的任务。是否继续？",
                { count: worktreeBlockedDialog.count }
              ) as string}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => resolveWorktreeDeleteResetTerminalAgentsConfirm(false)}>
              {t("common:cancel", "取消") as string}
            </Button>
            <Button variant="secondary" onClick={() => resolveWorktreeDeleteResetTerminalAgentsConfirm(true)}>
              {t("common:continue", "继续") as string}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 目标 worktree 不干净：允许用户选择外部处理或“我知道风险，继续（自动 stash/恢复）” */}
      <Dialog
        open={baseWorktreeDirtyDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          setBaseWorktreeDirtyDialog((prev) => ({ ...prev, open: false }));
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("projects:worktreeRecycleBaseDirtyTitle", "目标 worktree 不干净") as string}</DialogTitle>
            <DialogDescription>
              {t("projects:worktreeRecycleBaseDirtyDesc", "回收需要在目标 worktree（通常为基分支当前所在工作区）上执行 checkout/merge 等操作。检测到目标 worktree 存在未提交修改，你可以选择：") as string}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {baseWorktreeDirtyDialog.repoMainPath ? (
              <div className="rounded-lg border border-slate-200/70 bg-white/60 px-3 py-2 text-xs text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)]">
                <div className="font-mono break-all">{baseWorktreeDirtyDialog.repoMainPath}</div>
              </div>
            ) : null}
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 whitespace-pre-line">
              {t(
                "projects:worktreeRecycleBaseDirtyBody",
                "继续将执行以下操作：\n- 创建“事务化快照”，最大化保持目标 worktree 的三态（已暂存/未暂存/未跟踪）：\n  - 执行 `git stash push -u` 保存工作区内容（含未跟踪；不含 ignored）。\n  - 同时对 `.git/index` 做字节级快照，用于 100% 还原 staged 语义。\n- 回收完成后自动恢复：先清空到确定态，再“只覆盖、不合并”回放工作区快照，并原样恢复 index；会做一致性校验。\n- 若恢复/校验失败：stash/快照将保留，你需要用外部 Git 工具手动处理。"
              ) as string}
            </div>
            {baseWorktreeDirtyDialog.preCommitHint ? (
              <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 whitespace-pre-line">
                {baseWorktreeDirtyDialog.preCommitHint}
              </div>
            ) : null}
	            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
	              <Button className="w-full" variant="outline" onClick={() => setBaseWorktreeDirtyDialog((prev) => ({ ...prev, open: false }))}>
	                {t("common:cancel", "取消") as string}
	              </Button>
	              <Button
	                className="w-full !h-auto !whitespace-normal leading-snug"
	                variant="secondary"
	                onClick={async () => {
	                  const dir = String(baseWorktreeDirtyDialog.repoMainPath || "").trim();
		                  try {
	                    const r: any = await (window as any).host?.gitWorktree?.openExternalTool?.(dir);
	                    if (!(r && r.ok)) throw new Error("打开外部 Git 工具失败");
	                  } catch {
	                    try { await (window as any).host?.gitWorktree?.openTerminal?.(dir); } catch {}
	                  }
                  setBaseWorktreeDirtyDialog((prev) => ({ ...prev, open: false }));
	                }}
	                disabled={!baseWorktreeDirtyDialog.repoMainPath}
	              >
	                {t("projects:gitOpenExternalOrTerminal", "打开外部 Git 工具/终端处理") as string}
	              </Button>
	              <Button
	                className="w-full !h-auto !whitespace-normal leading-snug"
	                variant="danger"
	                onClick={() => {
	                  setBaseWorktreeDirtyDialog((prev) => ({ ...prev, open: false }));
	                  void submitWorktreeRecycle({ autoStashBaseWorktree: true });
                }}
                disabled={worktreeRecycleDialog.running}
	              >
	                {t("projects:worktreeRecycleBaseDirtyContinue", "我知道风险，继续") as string}
	              </Button>
	            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Git 失败兜底弹窗：提供外部 Git 工具/终端快捷入口 */}
      <Dialog
        open={gitActionErrorDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          closeGitActionErrorDialog();
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{gitActionErrorDialog.title}</DialogTitle>
            <DialogDescription>
              {String(gitActionErrorDialog.hint || "").trim() ||
                (t("projects:gitActionFailedHint", "请在外部工具中处理冲突/中断/hook 等问题后再重试。") as string)}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {gitActionErrorDialog.dir ? (
              <div className="rounded-lg border border-slate-200/70 bg-white/60 px-3 py-2 text-xs text-slate-600 dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)]">
                <div className="font-mono break-all">{gitActionErrorDialog.dir}</div>
              </div>
            ) : null}
	            {gitActionErrorDialog.message ? (
	              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 whitespace-pre-line">
	                {gitActionErrorDialog.message}
	              </div>
	            ) : null}
            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <Button variant="outline" onClick={closeGitActionErrorDialog}>
                {t("common:close", "关闭") as string}
              </Button>
              <Button
                variant="secondary"
                onClick={async () => {
                  try { if (gitActionErrorDialog.dir) await (window as any).host?.utils?.openPath?.(gitActionErrorDialog.dir); } catch {}
                  closeGitActionErrorDialog();
                }}
                disabled={!gitActionErrorDialog.dir}
              >
                {t("projects:gitOpenFolder", "打开文件夹") as string}
              </Button>
              <Button
                variant="secondary"
                onClick={async () => {
                  try { if (gitActionErrorDialog.dir) await (window as any).host?.gitWorktree?.openExternalTool?.(gitActionErrorDialog.dir); } catch {}
                  closeGitActionErrorDialog();
                }}
                disabled={!gitActionErrorDialog.dir}
              >
                {t("projects:gitOpenExternalTool", "打开外部 Git 工具") as string}
              </Button>
              <Button
                variant="secondary"
                onClick={async () => {
                  try { if (gitActionErrorDialog.dir) await (window as any).host?.gitWorktree?.openTerminal?.(gitActionErrorDialog.dir); } catch {}
                  closeGitActionErrorDialog();
                }}
                disabled={!gitActionErrorDialog.dir}
              >
                {t("projects:gitOpenTerminal", "在外部终端 / Git Bash 打开") as string}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 通用提示弹窗：用于替代 alert，保持应用整体风格一致 */}
      <Dialog
        open={noticeDialog.open}
        onOpenChange={(open) => {
          if (open) return;
          setNoticeDialog((prev) => ({ ...prev, open: false }));
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{noticeDialog.title || (t("common:notice", "提示") as string)}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            {noticeDialog.message ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 whitespace-pre-wrap break-words dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)] dark:text-[var(--cf-text-secondary)]">
                {noticeDialog.message}
              </div>
            ) : null}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="outline" onClick={() => setNoticeDialog((prev) => ({ ...prev, open: false }))}>
                {t("common:close", "关闭") as string}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={closeWorkingTabConfirm.open}
        onOpenChange={(open) => {
          if (open) return;
          dismissCloseWorkingTabConfirm();
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{closeTabConfirmTitle}</DialogTitle>
            <DialogDescription>
              {closeTabConfirmDescription}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={dismissCloseWorkingTabConfirm}>
              {t("common:cancel", "取消") as string}
            </Button>
            <Button variant="danger" data-cf-dialog-primary="true" onClick={confirmCloseWorkingTab}>
              {closeTabConfirmActionLabel}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={hideProjectConfirm.open} onOpenChange={(open) => {
        setHideProjectConfirm((prev) => ({ open, project: open ? prev.project : null }));
        if (!open) {
          try { document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); } catch {}
          try { document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true } as any)); } catch {}
        }
      }}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('projects:hideTemporaryTitle')}</DialogTitle>
            <DialogDescription>
              {t('projects:hideTemporaryDescription')}
              {hideProjectConfirm.project?.name && (
                <div className="mt-4 rounded border border-slate-200 bg-slate-50 p-3 text-center dark:border-[var(--cf-border)] dark:bg-[var(--cf-surface-muted)]">
                  <div className="text-sm font-semibold text-slate-900 dark:text-[var(--cf-text-primary)]">
                    {hideProjectConfirm.project.name}
                  </div>
                  {hideProjectConfirm.project.id && dirTreeStore.labelById[hideProjectConfirm.project.id] && (
                    <div className="mt-1 text-xs text-slate-500 dark:text-[var(--cf-text-muted)] truncate">
                      {dirTreeStore.labelById[hideProjectConfirm.project.id]}
                    </div>
                  )}
                </div>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setHideProjectConfirm({ open: false, project: null })}>{t('common:cancel')}</Button>
            <Button
              variant="secondary"
              onClick={() => hideProject(hideProjectConfirm.project)}
              disabled={!hideProjectConfirm.project}
            >
              {t('projects:hideTemporaryConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {tabCtxMenu.show && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => closeTabContextMenu("backdrop-click")}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); closeTabContextMenu("backdrop-contextmenu"); }}
        >
          <div
            className="absolute z-50"
            style={{ left: tabCtxMenu.x, top: tabCtxMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            {renderTabContextMenu()}
          </div>
        </div>
      )}

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        values={{
          providers: { activeId: activeProviderId, items: providerItems, env: providerEnvById },
          sendMode,
          messageSendShortcut,
          locale,
          projectPathStyle,
          dragDropWarnOutsideProject,
          theme: themeSetting,
          multiInstanceEnabled,
          notifications: notificationPrefs,
          codexErrorHandling: codexErrorHandlingPrefs,
          network: networkPrefs,
          codexAccount: { recordEnabled: codexAccountRecordEnabled },
          defaultIde: defaultIdePrefs,
          terminalFontFamily,
          terminalTheme,
          terminalCapabilities,
          claudeCodeReadAgentHistory,
          claudeCodeDisableNonessentialTraffic,
          defaultYoloForNewEngines,
          gitWorktree: {
            gitPath: gitWorktreeGitPath,
            externalGitToolId: gitWorktreeExternalGitToolId,
            externalGitToolCustomCommand: gitWorktreeExternalGitToolCustomCommand,
            terminalCommand: gitWorktreeTerminalCommand,
            autoCommitEnabled: gitWorktreeAutoCommitEnabled,
            copyRulesOnCreate: gitWorktreeCopyRulesOnCreate,
          },
        }}
        onSave={async (v) => {
          const nextProviders = v.providers as any;
          const nextSend = v.sendMode;
          const nextStyle = v.projectPathStyle || 'absolute';
          const nextLocale = v.locale;
          const nextWarnOutsideProjectDrop = !!(v as any).dragDropWarnOutsideProject;
          const nextNotifications = normalizeCompletionPrefs(v.notifications);
          const nextCodexErrorHandling = normalizeCodexErrorHandlingPrefs((v as any).codexErrorHandling);
          const nextFontFamily = normalizeTerminalFontFamily(v.terminalFontFamily);
          const nextTerminalTheme = normalizeTerminalTheme(v.terminalTheme);
          const nextTerminalCapabilities = {
            normalizeTerm: v.terminalCapabilities?.normalizeTerm !== false,
            trueColor: v.terminalCapabilities?.trueColor === true,
          };
          const nextTheme = normalizeThemeSetting(v.theme);
          const nextClaudeAgentHistory = !!v.claudeCodeReadAgentHistory;
          const nextDefaultIde = normalizeIdeOpenPrefs((v as any).defaultIde);
          const nextMultiInstanceEnabled = !!v.multiInstanceEnabled;
          const nextGitWorktree = (v as any).gitWorktree || {};
          const nextGitWorktreeGitPath = String(nextGitWorktree.gitPath || "");
          const nextExternalGitToolIdRaw = String(nextGitWorktree.externalGitToolId || "rider").trim().toLowerCase();
          const nextExternalGitToolId: ExternalGitToolId =
            (nextExternalGitToolIdRaw === "rider" || nextExternalGitToolIdRaw === "sourcetree" || nextExternalGitToolIdRaw === "fork" || nextExternalGitToolIdRaw === "gitkraken" || nextExternalGitToolIdRaw === "custom")
              ? (nextExternalGitToolIdRaw as ExternalGitToolId)
              : "rider";
          const nextExternalGitToolCustomCommand = String(nextGitWorktree.externalGitToolCustomCommand || "");
          const nextGitWorktreeTerminalCommand = String(nextGitWorktree.terminalCommand || "");
          const nextGitWorktreeAutoCommitEnabled = nextGitWorktree.autoCommitEnabled !== false;
          const nextGitWorktreeCopyRulesOnCreate = nextGitWorktree.copyRulesOnCreate !== false;
          // 先切换语言（内部会写入 settings 并广播），再持久化其它字段
          try { await (window as any).host?.i18n?.setLocale?.(nextLocale); setLocale(nextLocale); } catch {}
          try {
            const codexItem = Array.isArray(nextProviders?.items) ? nextProviders.items.find((x: any) => x && x.id === "codex") : null;
            const codexResolved = resolveProvider(codexItem ?? { id: "codex" });
            const codexEnv = (nextProviders?.env && nextProviders.env.codex) ? nextProviders.env.codex : (providerEnvById.codex || { terminal: "wsl", distro: wslDistro });
            const saved = await window.host.settings.update({
              providers: nextProviders,
              terminal: codexEnv.terminal,
              distro: codexEnv.distro,
              codexCmd: codexResolved.startupCmd || "codex",
              sendMode: nextSend,
              messageSendShortcut: v.messageSendShortcut,
              projectPathStyle: nextStyle,
              dragDrop: { warnOutsideProject: nextWarnOutsideProjectDrop },
              theme: nextTheme,
              experimental: { multiInstanceEnabled: nextMultiInstanceEnabled },
              notifications: nextNotifications,
              codexErrorHandling: nextCodexErrorHandling,
              network: v.network,
              codexAccount: v.codexAccount as any,
              ideOpen: {
                mode: nextDefaultIde.mode,
                builtinId: nextDefaultIde.builtinId,
                customName: nextDefaultIde.customName,
                customCommand: nextDefaultIde.customCommand,
              } as IdeOpenSettings,
              gitWorktree: {
                gitPath: nextGitWorktreeGitPath,
                externalGitTool: { id: nextExternalGitToolId, customCommand: nextExternalGitToolCustomCommand },
                terminalCommand: nextGitWorktreeTerminalCommand,
                autoCommitEnabled: nextGitWorktreeAutoCommitEnabled,
                copyRulesOnCreate: nextGitWorktreeCopyRulesOnCreate,
              },
              terminalFontFamily: nextFontFamily,
              terminalTheme: nextTerminalTheme,
              terminalCapabilities: nextTerminalCapabilities,
              defaultYoloForNewEngines: v.defaultYoloForNewEngines,
              ...(v.defaultYoloForNewEngines !== defaultYoloForNewEngines ? { confirmedStartupOptions: ["yolo"] } : {}),
              claudeCode: {
                readAgentHistory: nextClaudeAgentHistory,
                disableNonessentialTraffic: v.claudeCodeDisableNonessentialTraffic,
              },
            });
            confirmedStartupOptionsRef.current = saved.confirmedStartupOptions ?? [];
            setDefaultYoloForNewEngines(saved.defaultYoloForNewEngines);
            const savedShortcut = saved.messageSendShortcut ?? "ctrl_enter";
            setMessageSendShortcut(savedShortcut);
            try { window.localStorage.setItem(MESSAGE_SEND_SHORTCUT_STORAGE_KEY, savedShortcut); } catch {}
          } catch (e) { console.warn('settings.update failed', e); }
          try {
            const legacyTerminal = normalizeTerminalMode((nextProviders as any)?.env?.codex?.terminal ?? providerEnvById.codex?.terminal ?? terminalMode);
            const legacyDistro = String((nextProviders as any)?.env?.codex?.distro ?? providerEnvById.codex?.distro ?? wslDistro);
            const legacyCodexCmd = String(resolveProvider((nextProviders as any)?.items?.find((x: any) => x && x.id === "codex") ?? { id: "codex" }).startupCmd || codexCmd);
            const normalizedProviders = normalizeProvidersSettings(nextProviders, {
              terminal: legacyTerminal,
              distro: legacyDistro,
              codexCmd: legacyCodexCmd,
            });
            setProviderItems(normalizedProviders.items);
            setProviderEnvById(normalizedProviders.env);
            setActiveProviderId(normalizedProviders.activeId);
            const activeEnv = normalizedProviders.env[normalizedProviders.activeId] || { terminal: legacyTerminal, distro: legacyDistro };
            setTerminalMode(activeEnv.terminal);
            setWslDistro(activeEnv.distro);
            const codexItem = normalizedProviders.items.find((x) => x.id === "codex");
            setCodexCmd(resolveProvider(codexItem ?? { id: "codex" }).startupCmd || legacyCodexCmd);
          } catch {}
          setSendMode(nextSend);
          setProjectPathStyle(nextStyle);
          setDragDropWarnOutsideProject(nextWarnOutsideProjectDrop);
          setThemeSetting(nextTheme);
          writeThemeSettingCache(nextTheme);
          setNotificationPrefs(nextNotifications);
          setCodexErrorHandlingPrefs(nextCodexErrorHandling);
          setNetworkPrefs(v.network);
          setCodexAccountRecordEnabled(!!v.codexAccount?.recordEnabled);
          setDefaultIdePrefs(nextDefaultIde);
          setMultiInstanceEnabled(nextMultiInstanceEnabled);
          setTerminalFontFamily(nextFontFamily);
          setTerminalTheme(nextTerminalTheme);
          setTerminalCapabilities(nextTerminalCapabilities);
          setClaudeCodeReadAgentHistory(nextClaudeAgentHistory);
          setClaudeCodeDisableNonessentialTraffic(v.claudeCodeDisableNonessentialTraffic);
          setGitWorktreeAutoCommitEnabled(nextGitWorktreeAutoCommitEnabled);
          setGitWorktreeCopyRulesOnCreate(nextGitWorktreeCopyRulesOnCreate);
          setGitWorktreeGitPath(nextGitWorktreeGitPath);
          setGitWorktreeExternalGitToolId(nextExternalGitToolId);
          setGitWorktreeExternalGitToolCustomCommand(nextExternalGitToolCustomCommand);
          setGitWorktreeTerminalCommand(nextGitWorktreeTerminalCommand);
        }}
      />

      {/* 关于 & 支持作者 */}
          <Dialog open={aboutOpen} onOpenChange={setAboutOpen}>
            <DialogContent className="max-w-3xl w-[80vw]">
              <DialogHeader>
                <DialogTitle>{t('about:dialogTitle')}</DialogTitle>
              </DialogHeader>
          <AboutSupport onCheckUpdate={({ result, resolvedNotes }) => {
            if (result.status === "update" && result.latest) {
              setUpdateDialog({
                show: true,
                current: result.current || appVersion,
                latest: {
                  version: String(result.latest.version || ""),
                  notes: resolvedNotes ?? result.latest.notes,
                  notesLocales: result.latest.notesLocales,
                  url: result.latest.url
                }
              });
              return;
            }
            if (result.status === "failed" || result.source !== "network") {
              setUpdateErrorDialog({ show: true, reason: result.error?.type ?? "network", message: result.error?.message });
              return;
            }
            setNoUpdateDialog(true);
          }} />
        </DialogContent>
      </Dialog>

      {/* 新版本提示 */}
      <Dialog open={updateDialog.show} onOpenChange={(v) => setUpdateDialog((s) => ({ ...s, show: v }))}>
        <DialogContent className="w-[420px] p-0 overflow-hidden">
          <div className="bg-slate-900 px-6 py-5 text-white">
            <div className="text-xs uppercase tracking-wide text-slate-300">{t('about:update.badge')}</div>
            <div className="mt-2 flex flex-wrap items-baseline gap-2">
              <span className="text-xl font-semibold">{t('about:update.title', { version: updateDialog.latest?.version || '—' })}</span>
              {updateDialog.current ? <span className="text-xs text-slate-400">{t('about:update.current', { version: updateDialog.current })}</span> : null}
            </div>
            <div className="mt-3 text-xs text-slate-300/80">{t('about:update.intro')}</div>
          </div>
          <div className="px-6 py-5 space-y-4">
            {latestNotesText ? (
              <div className="space-y-2">
                <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{t('about:update.notesTitle')}</div>
                <ScrollArea className="max-h-48 rounded border border-slate-200 bg-slate-50">
                  <div className="whitespace-pre-wrap p-3 text-sm leading-relaxed text-slate-700">
                    {latestNotesText}
                  </div>
                </ScrollArea>
              </div>
            ) : (
              <div className="text-sm text-slate-600">{t('about:update.notesFallback')}</div>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button variant="ghost" onClick={() => setUpdateDialog({ show: false })}>{t('about:update.later')}</Button>
              <Button variant="outline" onClick={async () => { try { await (window as any)?.host?.debug?.update?.({ updates: { skipVersion: String(updateDialog.latest?.version || '') } }); } catch {}; setUpdateDialog({ show: false }); }}>{t('about:update.skip')}</Button>
              <Button onClick={() => { try { const u = String(updateDialog.latest?.url || ''); if (u) (window as any).host?.utils?.openExternalUrl?.(u); } catch {}; setUpdateDialog({ show: false }); }}>{t('about:update.download')}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={noUpdateDialog} onOpenChange={setNoUpdateDialog}>
        <DialogContent className="w-[340px] p-0 overflow-hidden">
          <div className="px-6 py-5 text-slate-800">
            <div className="text-sm font-semibold">{t('about:noUpdate.title')}</div>
            <div className="mt-2 text-sm text-slate-600 leading-relaxed">{resolvedNoUpdateMessage}</div>
          </div>
          <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-4 py-3">
            <Button onClick={() => setNoUpdateDialog(false)}>{t('about:noUpdate.confirm')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={updateErrorDialog.show}
        onOpenChange={(open) => {
          if (!open) setUpdateErrorDialog({ show: false, reason: "unknown" });
        }}
      >
        <DialogContent className="w-[340px] p-0 overflow-hidden">
          <div className="px-6 py-5 text-slate-800">
            <div className="text-sm font-semibold">{t('about:updateError.title')}</div>
            <div className="mt-2 text-sm text-slate-600 leading-relaxed">{updateErrorMessage}</div>
            {updateErrorDialog.message ? (
              <div className="mt-3 text-xs text-slate-400 break-words">{updateErrorDialog.message}</div>
            ) : null}
          </div>
          <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-4 py-3">
            <Button onClick={() => setUpdateErrorDialog({ show: false, reason: "unknown" })}>{t('about:updateError.confirm')}</Button>
          </div>
        </DialogContent>
      </Dialog>

      {startupOptions ? <StartupOptionsDialog options={startupOptions} onSave={saveStartupOptions} onDefer={closeStartupOptions} /> : null}

      {blockingNotice ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setBlockingNotice(null);
          }}
        >
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>
                {blockingNotice.type === 'shell-mismatch'
                  ? t('history:resumeShellMismatchTitle')
                  : t('projects:externalConsoleBlockedTitle')}
              </DialogTitle>
              <DialogDescription>
                {blockingNotice.type === 'shell-mismatch'
                  ? t('history:resumeShellMismatch', { expected: blockingNotice.expected, current: blockingNotice.current })
                  : t('projects:externalConsoleBlockedDesc', { env: blockingNotice.env })}
              </DialogDescription>
            </DialogHeader>
            {blockingNotice.type === 'shell-mismatch' ? (
              <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">{t('history:resumeShellMismatchExpectedLabel')}</span>
                  <span className="font-medium">{blockingNotice.expected}</span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-slate-500">{t('history:resumeShellMismatchCurrentLabel')}</span>
                  <span className="font-medium">{blockingNotice.current}</span>
                </div>
              </div>
            ) : (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-slate-700">
                <span>{t('projects:externalConsoleBlockedHint')}</span>
              </div>
            )}
            <div className="flex justify-end gap-2 pt-4">
              <Button onClick={() => setBlockingNotice(null)}>{t('common:ok')}</Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}

      <Dialog
        open={!!legacyResumePrompt}
        onOpenChange={(open) => {
          if (!open && !legacyResumeLoading) setLegacyResumePrompt(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t('history:legacyResumeTitle')}</DialogTitle>
            <DialogDescription>{t('history:legacyResumeDescription')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-sm text-slate-600">
            <p>{t('history:legacyResumeBody')}</p>
            <div className="rounded bg-slate-100 px-3 py-2 font-mono text-xs text-slate-700">npx --yes @openai/codex@0.31.0</div>
	            <p>
	              {legacyResumePrompt?.mode === 'external'
	                ? t('history:legacyResumeExternalHint', { env: resolveResumeShellLabel(legacyResumePrompt?.session) })
	                : t('history:legacyResumeInternalHint')}
	            </p>
	          </div>
          <div className="flex justify-end gap-2 pt-4">
            <Button variant="outline" onClick={cancelLegacyResume} disabled={legacyResumeLoading}>
              {t('history:legacyResumeCancel')}
            </Button>
            <Button onClick={confirmLegacyResume} disabled={legacyResumeLoading}>
              {legacyResumeLoading ? t('history:legacyResumeWorking') : t('history:legacyResumeConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 发送行为说明：当前"发送并确认"仅为文案，逻辑仍为直接写入并回车；如需真正的确认弹窗，后续在此处接入。 */}
    </TooltipProvider>
  );
}

// ---------- Subcomponents ----------

function EmptyState({ onCreate }: { onCreate: () => void }) {
  const { t } = useTranslation(['projects']);
  return (
    <div className="flex h-full flex-col items-center justify-center">
      <TerminalSquare className="mb-3 h-10 w-10 text-slate-400" />
      <div className="text-lg font-medium">{t('projects:selectProjectLeft')}</div>
      <div className="mt-1 text-sm text-slate-500">{t('projects:createOneToStart')}</div>
      <Button className="mt-4" onClick={onCreate}>
        {t('projects:openProject')}
      </Button>
    </div>
  );
}

const HISTORY_DETAIL_VIRTUAL_ESTIMATED_HEIGHT = 240;
const HISTORY_DETAIL_VIRTUAL_OVERSCAN = 1600;
const HISTORY_DETAIL_SEARCH_DEBOUNCE_MS = 120;
const HISTORY_DETAIL_PRE_CLASS_NAME = "mt-2 max-w-full overflow-x-auto whitespace-pre-wrap font-apple-regular";

type HistoryUserInputScrollRequest = {
  id: number;
  messageKey: string;
  messageIndex: number;
  userInputIndex: number;
};

/**
 * 渲染历史详情中的图片块。
 * - 主视图改为“路径 + 小图”紧凑排布，避免历史详情被大图撑开；
 * - 悬停与点击交互统一复用输入框 chips 的图片预览行为。
 */
function HistoryImageContent({ item: rawItem, itemKey }: { item: MessageContent; itemKey: string }) {
  const item = normalizeHistoryImageContent(rawItem);
  const primarySrc = String(item?.src || "").trim();
  const fallbackSrc = String(item?.fallbackSrc || "").trim();
  const localPath = String(item?.localPath || "").trim();
  const metaLines = [
    localPath ? `路径: ${localPath}` : "",
    item.mimeType ? `类型: ${item.mimeType}` : "",
  ].filter((line) => String(line || "").trim().length > 0);
  const fallbackText = String(item?.text || "").trim();
  const labelText = localPath || fallbackText.split(/\r?\n/)[0] || "图片";
  const { openContextMenu: openImageCtxMenu, contextMenuNode } = useHistoryImageContextMenu({
    src: primarySrc,
    fallbackSrc,
    localPath,
  });
  const dialogMeta = metaLines.length > 0 || fallbackSrc
    ? (
        <div className="space-y-1">
          {metaLines.map((line, index) => (
            <div key={`${itemKey}-dialog-meta-${index}`} className="break-all whitespace-pre-wrap">{line}</div>
          ))}
          {fallbackSrc ? <div className="break-all whitespace-pre-wrap">回退: 会话内图片数据</div> : null}
        </div>
      )
    : undefined;

  return (
    <>
      <div key={itemKey} className="min-w-0 overflow-hidden rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] p-2.5 shadow-apple-xs" onContextMenu={openImageCtxMenu}>
        <div className="mb-2 flex min-w-0 items-center justify-between gap-2 text-xs uppercase tracking-wider text-[var(--cf-text-secondary)] font-apple-semibold">
          <span>image</span>
          <HistoryCopyButton text={fallbackText} />
        </div>
        <InteractiveImagePreview
          src={primarySrc}
          fallbackSrc={fallbackSrc}
          localPath={localPath}
          alt={localPath || fallbackText || "history image"}
          dialogTitle={labelText}
          dialogDescription={item.mimeType || undefined}
          dialogMeta={dialogMeta}
        >
          {({ hasPreview, hoverTriggerProps, openDialog, imageProps, isUsingFallback, thumbnailStatus }) => (
            <div
              data-history-search-scope
              className="flex min-w-0 items-start gap-3 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] px-2.5 py-2"
              onMouseEnter={hoverTriggerProps.onMouseEnter}
              onMouseLeave={hoverTriggerProps.onMouseLeave}
              onContextMenu={openImageCtxMenu}
            >
              {hasPreview ? (
                <button
                  type="button"
                  className="relative shrink-0 overflow-hidden rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] transition-transform duration-apple-fast hover:scale-[1.02] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)]/35"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    openDialog();
                  }}
                  onContextMenu={openImageCtxMenu}
                  title="预览图片"
                >
                  <img {...imageProps} className="block h-12 w-12 object-cover" />
                  {thumbnailStatus}
                </button>
              ) : (
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-apple border border-dashed border-[var(--cf-border)] bg-[var(--cf-surface-solid)] text-[10px] text-[var(--cf-text-muted)]">
                  N/A
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="break-all text-xs leading-5 text-[var(--cf-text-primary)] font-apple-medium">
                  {labelText}
                </div>
                {metaLines.length > 0 ? (
                  <div className="mt-1 space-y-0.5 text-[11px] leading-5 text-[var(--cf-text-secondary)]">
                    {metaLines.map((line, index) => (
                      <div key={`${itemKey}-meta-${index}`} className="break-all whitespace-pre-wrap">{line}</div>
                    ))}
                  </div>
                ) : null}
                {isUsingFallback ? (
                  <div className="mt-1 text-[11px] leading-5 text-[var(--cf-text-secondary)]">当前显示: 会话内图片数据</div>
                ) : null}
                {!hasPreview && fallbackText ? (
                  <div className="mt-1 break-words whitespace-pre-wrap text-[11px] leading-5 text-[var(--cf-text-primary)]">{fallbackText}</div>
                ) : null}
              </div>
            </div>
          )}
        </InteractiveImagePreview>
      </div>
      {contextMenuNode}
    </>
  );
}

function ContentRenderer({
  items,
  kprefix,
  projectWinPath,
  onOpenGit,
  inlineImageState,
  skipTypes,
  preview = false,
  pending = false,
}: {
  items: MessageContent[];
  kprefix?: string;
  projectWinPath?: string;
  onOpenGit?: () => void;
  inlineImageState?: HistoryInlineImageRenderState;
  skipTypes?: string[];
  preview?: boolean;
  pending?: boolean;
}) {
  const { t } = useTranslation(["history"]);
  if (pending) return <div role="status" className="min-h-20 animate-pulse rounded-apple bg-[var(--cf-surface-muted)] p-3 text-sm text-[var(--cf-text-secondary)]">{t("history:detailPageLoading")}</div>;
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <div className="min-w-0 space-y-2">
      {items.map((c, i) => {
        const ty = (c?.type || '').toLowerCase();
        const text = String(c?.text ?? '');
        const contentItemKey = buildHistoryContentItemKey(kprefix || "itm", i);
        if (skipTypes?.includes(ty)) return null;
        if (ty === 'image') {
          if (inlineImageState?.hiddenImageItemKeys?.has(contentItemKey)) return null;
          return <HistoryImageContent key={contentItemKey} item={c} itemKey={contentItemKey} />;
        }
        if (ty === 'turn_diff') {
          return (
            <HistoryTurnDiffCard
              key={`${kprefix || 'itm'}-turn-diff-${i}`}
              diffText={text}
              diffSource={c.diffSource}
              projectWinPath={projectWinPath}
              cwd={typeof (c as any).cwd === 'string' ? String((c as any).cwd) : undefined}
              patchable={(c as any).patchable !== false}
              onOpenGit={onOpenGit}
            />
          );
        }
        if (inlineImageState?.hiddenTextItemKeys?.has(contentItemKey)) return null;
        if (ty === 'system_context' || ty === 'context_summary') {
          return (
            <div key={`${kprefix || 'itm'}-context-${i}`} className="min-w-0 overflow-hidden rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-3 text-sm text-[var(--cf-text-primary)]">
              <div className="mb-1 flex min-w-0 items-center justify-between gap-2 text-xs text-[var(--cf-text-secondary)] font-apple-semibold">
                <span>{ty === 'system_context' ? t('history:typeSystemContext') : t('history:typeContextSummary')}</span>
                <HistoryCopyButton text={text} />
              </div>
              {ty === 'system_context' ? (
                <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}><code data-history-search-scope>{text}</code></pre>
              ) : (
                <HistoryMarkdown text={text} projectRootPath={projectWinPath} />
              )}
            </div>
          );
        }
        if (ty === 'user_instructions') {
          // 展开显示 user_instructions（移除折叠）
          return (
            <div key={`${kprefix || 'itm'}-uinst-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-text-secondary)] font-apple-medium">
                <div>user_instructions</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        // 修复：原先误用未定义变量 t，应使用已归一化的小写类型 ty
        if (ty === 'environment_context') {
          // 展开显示 environment_context（移除折叠）
          return (
            <div key={`${kprefix || 'itm'}-env-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-text-secondary)] font-apple-medium">
                <div>environment_context</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'instructions') {
          // 展开显示 instructions（移除折叠）
          return (
            <div key={`${kprefix || 'itm'}-instr-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-text-secondary)] font-apple-medium">
                <div>instructions</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'code') {
          return (
            <div key={`${kprefix || 'itm'}-code-${i}`} className="relative min-w-0">
              <HistoryCopyButton text={text} variant="secondary" className="absolute right-2 top-2" />
              <pre className="max-w-full overflow-x-auto rounded-apple bg-[var(--cf-surface-muted)] border border-[var(--cf-border)] p-3 text-xs text-[var(--cf-text-primary)] font-mono shadow-apple-inner">
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'function_call') {
          // 展开显示 function_call
          return (
            <div key={`${kprefix || 'itm'}-fnc-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-accent-light)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-accent)] font-apple-semibold">
                <div>function_call</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'function_output') {
          // 展开显示 function_output
          return (
            <div key={`${kprefix || 'itm'}-fno-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-teal-light)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-teal)] font-apple-semibold">
                <div>function_output</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'subagent_notification') {
          return (
            <div key={`${kprefix || 'itm'}-subagent-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-text-secondary)] font-apple-semibold">
                <div>subagent_notification</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'summary') {
          return (
            <div key={`${kprefix || 'itm'}-sum-${i}`} className="relative min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-purple-light)] p-2 text-xs text-[var(--cf-text-primary)] font-apple-regular">
              <HistoryCopyButton text={text} className="absolute right-2 top-2" />
              <HistoryTextWithInlineImages
                text={text}
                textItemKey={contentItemKey}
                projectRootPath={projectWinPath}
                inlineImageState={inlineImageState}
                preview={preview}
              />
            </div>
          );
        }
        if (ty === 'git') {
          // 展开显示 git
          return (
            <div key={`${kprefix || 'itm'}-git-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-text-secondary)] font-apple-medium">
                <div>git</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'input_text') {
          return (
            <div key={`${kprefix || 'itm'}-in-${i}`} className="min-w-0 overflow-hidden rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] p-3 text-sm leading-6 text-[var(--cf-text-primary)] shadow-apple-xs">
              <div className="mb-1 flex min-w-0 items-center justify-between gap-2 text-xs uppercase tracking-wider text-[var(--cf-text-secondary)] font-apple-semibold">
                <span>input</span>
                <HistoryCopyButton text={text} />
              </div>
              <HistoryTextWithInlineImages
                text={text}
                textItemKey={contentItemKey}
                projectRootPath={projectWinPath}
                inlineImageState={inlineImageState}
                preview={preview}
              />
            </div>
          );
        }
        if (ty === 'output_text') {
          return (
            <div key={`${kprefix || 'itm'}-out-${i}`} className="min-w-0 overflow-hidden rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] p-3 text-sm leading-6 text-[var(--cf-text-primary)] shadow-apple-xs">
              <div className="mb-1 flex min-w-0 items-center justify-between gap-2 text-xs uppercase tracking-wider text-[var(--cf-text-secondary)] font-apple-semibold">
                <span>output</span>
                <HistoryCopyButton text={text} />
              </div>
              <HistoryTextWithInlineImages
                text={text}
                textItemKey={contentItemKey}
                projectRootPath={projectWinPath}
                inlineImageState={inlineImageState}
                preview={preview}
              />
            </div>
          );
        }
        if (ty === 'state') {
          // 展开显示 state
          return (
            <div key={`${kprefix || 'itm'}-state-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-text-secondary)] font-apple-medium">
                <div>state</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        if (ty === 'session_meta') {
          // 展开显示 session_meta
          return (
            <div key={`${kprefix || 'itm'}-meta-${i}`} className="min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] p-2 text-xs text-[var(--cf-text-primary)]">
              <div className="flex min-w-0 items-center justify-between gap-2 text-[var(--cf-text-secondary)] font-apple-medium">
                <div>session_meta</div>
                <HistoryCopyButton text={text} />
              </div>
              <pre className={HISTORY_DETAIL_PRE_CLASS_NAME}>
                <code data-history-search-scope>{text}</code>
              </pre>
            </div>
          );
        }
        // default: treat as plain text, including input_text/output_text etc.
        return (
          <div key={`${kprefix || 'itm'}-txt-${i}`} className="relative min-w-0">
            <HistoryCopyButton text={text} className="absolute right-0 -top-1" />
            <HistoryTextWithInlineImages
              text={text}
              textItemKey={contentItemKey}
              projectRootPath={projectWinPath}
              inlineImageState={inlineImageState}
              preview={preview}
            />
          </div>
        );
      })}
    </div>
  );
}

type SearchMatch = {
  id: string;
  messageKey: string;
  fieldKey?: string;
};

type HistorySearchMatchMode = "occurrence" | "message";

type HistoryMessageView = {
  /** 稳定的 messageKey：用于 React key、DOM 查找与命中归属。 */
  messageKey: string;
  /** 原始消息序号（基于 session.messages 的索引）。 */
  originalIndex: number;
  /** 过滤后的消息内容（会按 typeFilter 裁剪 content）。 */
  message: HistoryMessage & { bodyPending?: boolean };
};

type HistoryFilterResult = {
  messages: HistoryMessageView[];
  matches: SearchMatch[];
};

type HistoryRenderOptions = {
  preview?: boolean;
  activeMessageKey?: string;
  registerMessageRef?: (key: string, node: HTMLDivElement | null) => void;
  projectWinPath?: string;
  onOpenGit?: () => void;
  inlineImageState?: HistoryInlineImageRenderState;
  activityDisclosures?: ReadonlyMap<number, HistoryActivityDisclosureState>;
  onToggleActivity?: (id: string, trigger: HTMLButtonElement) => void;
  searchActive?: boolean;
};

/** 为虚拟列表提供稳定的取键函数，避免父层刷新时重建全部行高布局。 */
function getHistoryMessageViewKey(view: HistoryMessageView): string {
  return view.messageKey;
}

/**
 * 对高频输入做轻量防抖，避免每次按键都立即触发重型搜索与高亮计算。
 */
function useDebouncedValue<TValue>(value: TValue, delayMs: number): TValue {
  const [debouncedValue, setDebouncedValue] = useState<TValue>(value);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedValue(value);
    }, Math.max(0, delayMs));

    return () => {
      try {
        window.clearTimeout(timer);
      } catch {}
    };
  }, [value, delayMs]);

  return debouncedValue;
}

/**
 * 渲染历史详情头部时间信息。
 */
function renderHistoryHeader(session: HistorySession) {
  if (!session) return null;
  return (
    <h3 className="mb-1.5 max-w-full truncate text-sm font-apple-medium text-[var(--cf-text-secondary)]" title={`${toLocalDisplayTime(session)} ${session.rawDate ? '• ' + session.rawDate : (session.date ? '• ' + session.date : '')}`}>
      {toLocalDisplayTime(session)}
    </h3>
  );
}

/**
 * 渲染单条历史消息卡片。
 * 关键点：必须使用稳定 messageKey 作为 DOM 标识，避免筛选/搜索后的节点复用错位。
 */
function HistoryMessageCard({ view, options }: { view: HistoryMessageView; options?: HistoryRenderOptions }) {
  const group = options?.activityDisclosures?.get(view.originalIndex);
  return (
    <div className="min-w-0">
      {group ? <HistoryActivityDisclosure group={group} onToggle={options?.onToggleActivity} searchActive={options?.searchActive} /> : null}
      <HistoryMessageContentCard view={view} options={options} />
    </div>
  );
}

/** 渲染消息正文，折叠入口独立于正文搜索范围，避免耗时标签干扰命中定位。 */
function HistoryMessageContentCard({ view, options }: { view: HistoryMessageView; options?: HistoryRenderOptions }) {
  const message = view.message;
  const messageKey = view.messageKey;
  if (!hasVisibleHistoryMessageContent(message, messageKey, options?.inlineImageState)) return null;
  const isActive = options?.activeMessageKey === messageKey;
  const turnDiffItems = message.bodyPending ? [] : message.content.filter((item) => String(item?.type || '').toLowerCase() === 'turn_diff');
  const regularItems = message.content.filter((item) => String(item?.type || '').toLowerCase() !== 'turn_diff');
  if (turnDiffItems.length > 0) {
    return (
      <div
        ref={(node) => options?.registerMessageRef?.(messageKey, node)}
        data-history-message-key={options?.preview ? undefined : messageKey}
        data-history-body-pending={message.bodyPending || undefined}
        className={cn("min-w-0 space-y-2", isActive && "rounded-apple-lg ring-2 ring-[var(--cf-accent)]/70")}
      >
        {regularItems.length > 0 ? (
          <div className={cn(
            "min-w-0 overflow-hidden rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] backdrop-blur-apple p-2 shadow-apple-sm text-[var(--cf-text-primary)] transition-all duration-apple hover:shadow-apple dark:shadow-apple-dark-sm dark:hover:shadow-apple-dark",
            isActive && "border-[var(--cf-accent)]/70 bg-[var(--cf-accent)]/5 shadow-apple dark:bg-[var(--cf-accent)]/10",
          )}>
            <div data-history-search-scope className="mb-1 truncate text-xs uppercase tracking-wider font-apple-semibold text-[var(--cf-text-secondary)]">{message.role}</div>
            <ContentRenderer
              items={message.content}
              kprefix={messageKey}
              projectWinPath={options?.projectWinPath}
              onOpenGit={options?.onOpenGit}
              inlineImageState={options?.inlineImageState}
              skipTypes={["turn_diff"]}
              preview={options?.preview}
              pending={message.bodyPending}
            />
          </div>
        ) : null}
        {turnDiffItems.map((item, index) => (
          <HistoryTurnDiffCard
            key={`${messageKey}-turn-diff-${index}`}
            diffText={String(item.text || '')}
            diffSource={item.diffSource}
            projectWinPath={options?.projectWinPath}
            cwd={typeof (item as any).cwd === 'string' ? String((item as any).cwd) : undefined}
            patchable={(item as any).patchable !== false}
            onOpenGit={options?.onOpenGit}
          />
        ))}
      </div>
    );
  }
  return (
    <div
      ref={(node) => options?.registerMessageRef?.(messageKey, node)}
      data-history-message-key={options?.preview ? undefined : messageKey}
      data-history-body-pending={message.bodyPending || undefined}
      className={`min-w-0 overflow-hidden rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface)] backdrop-blur-apple p-2 shadow-apple-sm text-[var(--cf-text-primary)] transition-all duration-apple hover:shadow-apple dark:shadow-apple-dark-sm dark:hover:shadow-apple-dark ${isActive ? 'border-[var(--cf-accent)]/70 bg-[var(--cf-accent)]/5 ring-2 ring-[var(--cf-accent)]/85 shadow-apple dark:bg-[var(--cf-accent)]/10 dark:ring-[var(--cf-accent)]/55' : ''}`}
    >
      <div data-history-search-scope className="mb-1 truncate text-xs uppercase tracking-wider font-apple-semibold text-[var(--cf-text-secondary)]">{message.role}</div>
      <ContentRenderer
        items={message.content}
        kprefix={messageKey}
        projectWinPath={options?.projectWinPath}
        onOpenGit={options?.onOpenGit}
        inlineImageState={options?.inlineImageState}
        preview={options?.preview}
        pending={message.bodyPending}
      />
    </div>
  );
}

/**
 * 渲染非虚拟化的历史消息列表。
 * 用于需要完整 DOM 的场景，保留 DOM 高亮与逐条定位行为。
 */
function renderHistoryMessageList(messages: HistoryMessageView[], options?: HistoryRenderOptions) {
  return (
    <div className="min-w-0 space-y-2">
      {messages.map((view) => (
        <HistoryMessageCard key={view.messageKey} view={view} options={options} />
      ))}
    </div>
  );
}

/**
 * 估算单条历史消息在详情面板中的初始高度。
 * 目的：为虚拟列表提供稳定首帧布局，真实高度会在消息挂载后自动校正。
 */
function estimateHistoryMessageHeight(view: HistoryMessageView): number {
  const items = Array.isArray(view?.message?.content) ? view.message.content : [];
  let textLength = Math.max(24, String(view?.message?.role || "").length);
  let imageBonus = 0;
  if ((view.message as any).bodyPending) textLength += Math.min(24000, Number((view.message as any).textLength || 0));
  for (const item of items)
    textLength += Math.min(12000, String((item as any)?.text || "").length);
  for (const item of items) {
    if (String((item as any)?.type || "").toLowerCase() === "image") imageBonus += 260;
  }
  const lineEstimate = Math.min(56, Math.ceil(textLength / 110));
  const itemBonus = Math.max(0, items.length - 1) * 28;
  return Math.min(2800, Math.max(148, 96 + lineEstimate * 18 + itemBonus + imageBonus));
}

/**
 * 渲染历史详情的消息块列表。
 * 关键点：精确搜索保留完整 DOM；常规浏览与大结果快速搜索可切换为虚拟列表。
 */
function renderHistoryBlocks(session: HistorySession, messages: HistoryMessageView[], options?: HistoryRenderOptions) {
  if (!session) return null;
  return (
    <div className="min-w-0">
      {renderHistoryHeader(session)}
      {renderHistoryMessageList(messages, options)}
    </div>
  );
}

/** 委托共享规则，保证索引服务与传统详情筛选一致。 */
function filterHistoryMessages(
  session: HistorySession,
  typeFilter: Record<string, boolean>,
  normalizedSearch: string,
  matchMode: HistorySearchMatchMode = "occurrence",
): HistoryFilterResult {
  return filterIndexedHistoryMessages(session, typeFilter, normalizedSearch, matchMode);
}

/**
 * 规整 history.read 返回的消息数组，避免异常返回结构让详情加载流程中断。
 */
function normalizeHistoryReadMessages(res: any): HistoryMessage[] {
  const rawMessages = Array.isArray(res?.messages) ? res.messages : [];
  return rawMessages.map((message: any) => ({
    role: String(message?.role || "unknown"),
    turnId: typeof message?.turnId === "string" ? message.turnId : undefined,
    phase: typeof message?.phase === "string" ? message.phase : undefined,
    timestamp: typeof message?.timestamp === "string" ? message.timestamp : undefined,
    durationMs: typeof message?.durationMs === "number" && Number.isFinite(message.durationMs) && message.durationMs >= 0
      ? message.durationMs : undefined,
    content: Array.isArray(message?.content)
      ? message.content.map((item: any) => ({
        ...item,
        cwd: typeof item?.cwd === "string" ? item.cwd : undefined,
        diffSource: item?.diffSource === "apply_patch" || item?.diffSource === "file_change" || item?.diffSource === "turn_diff"
          ? item.diffSource
          : undefined,
        patchable: typeof item?.patchable === "boolean" ? item.patchable : undefined,
      }))
      : [],
  }));
}

/**
 * 将运行时标签页状态压缩为可持久化的轻量结构。
 */
function serializeConsoleTabsByProject(
  tabsByProject: Record<string, ConsoleTab[]>,
): Record<string, PersistedConsoleTab[]> {
  const compactTabsByProject: Record<string, PersistedConsoleTab[]> = {};
  for (const [projectId, list] of Object.entries(tabsByProject || {})) {
    if (!Array.isArray(list) || list.length === 0) continue;
    compactTabsByProject[projectId] = list.map((tab) => ({
      id: tab.id,
      name: tab.name,
      nameSource: tab.nameSource,
      kind: tab.kind === "git" ? "git" : "terminal",
      providerId: tab.providerId,
      windowId: resolveTabWindowId(tab),
      historySessionId: tab.historySessionId,
      createdAt: tab.createdAt,
    }));
  }
  return compactTabsByProject;
}

/**
 * 将标签运行环境压缩为可持久化结构。
 */
function serializeConsoleTabEnvByTab(
  tabEnvByTab: Record<string, Required<ProviderEnv>>,
): Record<string, { terminal?: "wsl" | "windows" | "pwsh" | "cmd"; distro?: string }> {
  return Object.fromEntries(
    Object.entries(tabEnvByTab || {}).map(([tabId, env]) => [
      tabId,
      {
        terminal: env?.terminal,
        distro: String(env?.distro || ""),
      },
    ]),
  );
}

/**
 * 从历史消息内容中构造筛选项状态，默认只展示主对话文本与图片。
 */
function buildHistoryTypeFilter(messages: HistoryMessage[]): Record<string, boolean> {
  const allKeys = new Set<string>();
  for (const message of messages) {
    for (const item of message.content || []) {
      for (const key of keysOfItemCanonical(item)) allKeys.add(key);
    }
  }

  // 去重策略：若同时存在 base 与 message.<base>，则仅保留 base，避免筛选项重复展示。
  const bases = new Set(['input_text','output_text','text','code','json','instructions','environment_context','summary']);
  const filtered: string[] = [];
  for (const key of Array.from(allKeys)) {
    if (key.startsWith('message.')) {
      const tail = key.slice('message.'.length);
      if (bases.has(tail) && allKeys.has(tail)) continue;
    }
    filtered.push(key);
  }
  filtered.sort();

  const next: Record<string, boolean> = {};
  for (const key of filtered) {
    next[key] = isHistoryDetailTypeVisibleByDefault(key);
  }
  return next;
}

/**
 * 合并历史详情类型筛选项：保留用户对既有类型的选择，同时为新增类型应用默认可见性。
 */
function mergeHistoryTypeFilterSelection(current: Record<string, boolean>, defaults: Record<string, boolean>): Record<string, boolean> {
  const currentKeys = Object.keys(current || {});
  if (currentKeys.length === 0) return defaults;

  const next: Record<string, boolean> = {};
  for (const key of Object.keys(defaults || {})) {
    next[key] = Object.prototype.hasOwnProperty.call(current, key) ? !!current[key] : !!defaults[key];
  }
  return next;
}

function HistoryDetail({ sessions, selectedHistoryId, searchRequest, historyDetailRefreshNonce, projectWinPath, onOpenGit, layoutMode, canSplitLayout, onLayoutModeChange, scrollStateKey, scrollProgress, onScrollProgressChange, scrollToBottomRequest, onScrollToBottomRequestHandled, onBack, onResume, onResumeExternal, getResumeShellLabel }: {
  sessions: HistorySession[];
  selectedHistoryId: string | null;
  searchRequest?: { sessionId: string; query: string } | null;
  historyDetailRefreshNonce: number;
  projectWinPath?: string;
  onOpenGit?: () => void;
  layoutMode: HistoryDetailLayoutMode;
  canSplitLayout: boolean;
  onLayoutModeChange: (mode: HistoryDetailLayoutMode) => void;
  scrollStateKey: string;
  scrollProgress: number | null;
  onScrollProgressChange: (stateKey: string, progress: number | null) => void;
  scrollToBottomRequest: HistoryDetailBottomRequest | null;
  onScrollToBottomRequestHandled: (requestId: number) => void;
  onBack?: () => void;
  onResume?: (session: HistorySession) => void;
  onResumeExternal?: (session: HistorySession) => void;
  getResumeShellLabel: (session: HistorySession) => ShellLabel;
}) {
  const { t } = useTranslation(['history', 'common']);
  const MAX_HISTORY_MESSAGE_CACHE = 5;
  const [loaded, setLoaded] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const [localSessions, setLocalSessions] = useState<HistorySession[]>(() => sessions.map((s) => ({ ...s, messages: [] })));
  const messageCacheIdsRef = useRef<string[]>([]);
  const pruneMessages = useCallback((list: HistorySession[], allowed: Set<string>) => {
    if (!Array.isArray(list) || list.length === 0) return list;
    if (allowed.size === 0) return list.map((s) => ({ ...s, messages: [] }));
    return list.map((s) => (allowed.has(s.id) ? s : { ...s, messages: [] }));
  }, []);
  const touchMessageCache = useCallback((id?: string | null) => {
    if (!id) return messageCacheIdsRef.current;
    const next = messageCacheIdsRef.current.filter((x) => x !== id);
    next.unshift(id);
    if (next.length > MAX_HISTORY_MESSAGE_CACHE) next.length = MAX_HISTORY_MESSAGE_CACHE;
    messageCacheIdsRef.current = next;
    return messageCacheIdsRef.current;
  }, [MAX_HISTORY_MESSAGE_CACHE]);
  const [typeFilter, setTypeFilter] = useState<Record<string, boolean>>({});
  const [detailSearchInput, setDetailSearchInput] = useState("");
  const [expandedActivityIds, setExpandedActivityIds] = useState<ReadonlySet<string>>(() => new Set());
  const reqSeq = useRef(0);
  const lastLoadedFingerprintRef = useRef<string>("");
  const lastLoadedHistoryIdRef = useRef<string>("");
  const lastLoadedMessageCountRef = useRef<number | null>(null);
  const selectedSession = useMemo(() => sessions.find((x) => x.id === selectedHistoryId) || null, [sessions, selectedHistoryId]);
  const selectedLocalSession = useMemo(
    () => localSessions.find((x) => x.id === selectedHistoryId) || null,
    [localSessions, selectedHistoryId],
  );
  const selectedSessionFingerprint = useMemo(
    () => buildHistoryDetailSessionFingerprint(selectedSession, historyDetailRefreshNonce),
    [historyDetailRefreshNonce, selectedSession],
  );
  const selectedLocalMessageCount = Array.isArray(selectedLocalSession?.messages)
    ? selectedLocalSession.messages.length
    : 0;

  // 刷新列表时保留已加载的消息内容，避免详情面板闪烁
  useEffect(() => {
    const filteredIds = messageCacheIdsRef.current.filter((id) => sessions.some((s) => s.id === id));
    messageCacheIdsRef.current = filteredIds;
    const allowed = new Set(filteredIds);
    setLocalSessions((cur) => {
      const prevMap = new Map(cur.map((x) => [x.id, x]));
      const merged = sessions.map((s) => {
        const prev = prevMap.get(s.id);
        if (!prev) return allowed.has(s.id) ? s : { ...s, messages: [] };
        const prevMsgs = Array.isArray(prev.messages) ? prev.messages : [];
        const nextMsgs = Array.isArray(s.messages) ? s.messages : [];
        if (allowed.has(s.id) && nextMsgs.length === 0 && prevMsgs.length > 0) return { ...s, messages: prevMsgs };
        if (!allowed.has(s.id)) return { ...s, messages: [] };
        return s;
      });
      return pruneMessages(merged, allowed);
    });
  }, [sessions, pruneMessages]);

  useEffect(() => {
    setDetailSearchInput("");
    setExpandedActivityIds(new Set());
    setTypeFilter({});
  }, [selectedHistoryId]);
  useEffect(() => {
    if (searchRequest && searchRequest.sessionId === selectedHistoryId) setDetailSearchInput(searchRequest.query);
  }, [searchRequest, selectedHistoryId]);

  const detailSession = selectedLocalSession || selectedSession;
  const useIndexedHistory = !!selectedSession && (!selectedSession.providerId || selectedSession.providerId === "codex");
  const indexedSource = useIndexedHistorySource(useIndexedHistory, String(selectedSession?.filePath || ""), selectedSessionFingerprint);
  const [indexedBodyVersion, setIndexedBodyVersion] = useState(0);
  const [indexedActionError, setIndexedActionError] = useState("");
  /** 正文页完成后重试高亮与锚点定位，不要求所有页一起挂载。 */
  const handleIndexedBodyReady = useCallback(() => setIndexedBodyVersion((value) => value + 1), []);
  const defaultTypeFilter = useMemo(() => useIndexedHistory ? indexedSource.snapshot?.types || {} : buildHistoryTypeFilter(detailSession?.messages || []), [useIndexedHistory, indexedSource.snapshot?.types, detailSession?.messages]);
  const effectiveTypeFilter = useMemo(() => resolveHistoryDetailTypeFilter(
    typeFilter,
    defaultTypeFilter,
  ), [defaultTypeFilter, typeFilter]);
  const debouncedDetailSearch = useDebouncedValue(detailSearchInput, HISTORY_DETAIL_SEARCH_DEBOUNCE_MS);
  const deferredDetailSearch = useDeferredValue(debouncedDetailSearch);
  const normalizedDetailSearch = useMemo(() => deferredDetailSearch.trim().toLowerCase(), [deferredDetailSearch]);
  const detailSearchActive = normalizedDetailSearch.length > 0;
  const detailSessionTextSize = useMemo(() => {
    if (useIndexedHistory) return indexedSource.snapshot?.textSize || 0;
    if (!detailSession) return 0;
    return (detailSession.messages || []).reduce((sessionTotal, message) => (
      sessionTotal + (message.content || []).reduce((messageTotal, item) => messageTotal + String(item?.text ?? "").length, 0)
    ), 0);
  }, [detailSession, useIndexedHistory, indexedSource.snapshot?.textSize]);
  const detailSearchMode = useMemo(() => resolveHistoryDetailSearchMode({
    queryLength: normalizedDetailSearch.length,
    messageCount: useIndexedHistory ? indexedSource.snapshot?.messageCount || 0 : detailSession?.messages?.length || 0,
    totalTextSize: detailSessionTextSize,
  }), [normalizedDetailSearch.length, detailSession?.messages?.length, detailSessionTextSize, useIndexedHistory, indexedSource.snapshot?.messageCount]);
  const indexedQuery = useIndexedHistoryQuery(useIndexedHistory ? indexedSource.snapshot : null, {
    filter: effectiveTypeFilter, search: normalizedDetailSearch, mode: detailSearchMode === "message" ? "message" : "occurrence",
  });
  useEffect(() => {
    if (useIndexedHistory && indexedSource.snapshot)
      setTypeFilter((current) => mergeHistoryTypeFilterSelection(current, indexedSource.snapshot!.types));
  }, [useIndexedHistory, indexedSource.snapshot?.version]);
  useEffect(() => {
    if (!useIndexedHistory) return;
    setLoaded(!!indexedSource.snapshot && !!indexedQuery.result);
    if (indexedSource.snapshot && indexedQuery.result) lastLoadedHistoryIdRef.current = selectedHistoryId || "";
    setSkipped(indexedSource.snapshot?.skippedLines || 0);
  }, [useIndexedHistory, indexedSource.snapshot, indexedQuery.result, selectedHistoryId]);
  const domHighlightEnabled = shouldEnableHistoryDetailDomHighlights({
    searchActive: detailSearchActive,
    searchMode: detailSearchMode,
  });

  const filteredHistory = useMemo(() => {
    if (useIndexedHistory) return { messages: indexedQuery.result?.views || [], matches: indexedQuery.result?.matches || [] };
    if (!detailSession) return { messages: [], matches: [] };
    return filterHistoryMessages(
      detailSession,
      effectiveTypeFilter,
      normalizedDetailSearch,
      detailSearchMode === "message" ? "message" : "occurrence",
    );
  }, [selectedHistoryId, detailSession, effectiveTypeFilter, normalizedDetailSearch, detailSearchMode, useIndexedHistory, indexedQuery.result]);

  const inlineImageState = useMemo(() => useIndexedHistory ? indexedQuery.result?.inlineImages || { hiddenImageItemKeys: new Set<string>(), hiddenTextItemKeys: new Set<string>(), matchesByTextItemKey: new Map() } : resolveHistoryInlineImageRenderState(
    filteredHistory.messages.map((view) => ({
      messageKey: view.messageKey,
      message: view.message,
    })),
  ), [filteredHistory.messages, useIndexedHistory, indexedQuery.result]);
  const visibleFilteredHistory = useMemo(() => {
    if (useIndexedHistory) return filteredHistory;
    const messages = filteredHistory.messages.filter((view) => hasVisibleHistoryMessageContent(
      view.message,
      view.messageKey,
      inlineImageState,
    ));
    const visibleMessageKeys = new Set(messages.map((view) => view.messageKey));
    return {
      messages,
      matches: filteredHistory.matches.filter((match) => visibleMessageKeys.has(match.messageKey)),
    };
  }, [filteredHistory, filteredHistory.matches, filteredHistory.messages, inlineImageState, useIndexedHistory]);

  const activityGroups = useMemo(() => useIndexedHistory ? indexedQuery.result?.groups || [] : buildHistoryActivityGroups(detailSession?.messages || []), [detailSession?.messages, useIndexedHistory, indexedQuery.result]);
  const activityVisibility = useMemo(() => resolveHistoryActivityVisibility(
    visibleFilteredHistory.messages, activityGroups, expandedActivityIds, detailSearchActive,
  ), [visibleFilteredHistory.messages, activityGroups, expandedActivityIds, detailSearchActive]);
  const filteredMessages = activityVisibility.messages;
  const showNoMatch = detailSearchActive && filteredMessages.length === 0;
  const detailScrollAreaRef = useRef<HTMLDivElement | null>(null);
  const historyVirtualListRef = useRef<VirtualizedListHandle | null>(null);
  const pendingLayoutScrollProgressRef = useRef<number | null>(null);
  const historyDetailScrollRestoreCleanupRef = useRef<(() => void) | null>(null);
  const historyDetailScrollRestoreActiveRef = useRef(false);
  const historyDetailProgrammaticScrollIgnoreUntilRef = useRef(0);
  const historyDetailScrollSaveTimerRef = useRef(0);
  const pendingHistoryDetailScrollSaveRef = useRef<{ stateKey: string; progress: number } | null>(null);
  const savedHistoryDetailScrollProgressRef = useRef<number | null>(scrollProgress);
  const historyAnchorContextRef = useRef({ useIndexedHistory, indexedQuery, filteredMessages, scrollStateKey, selectedHistoryId });
  historyAnchorContextRef.current = { useIndexedHistory, indexedQuery, filteredMessages, scrollStateKey, selectedHistoryId };
  const historyScrollToTopTitle = t("common:scrollToTopWithShortcut") as string;
  const historyScrollToBottomTitle = t("common:scrollToBottomWithShortcut") as string;
  const detailRenderSession = detailSession || selectedSession;
  // 用展开前的候选规模决定是否虚拟化，避免展开执行过程时切换列表导致滚动位置跳变。
  const filteredMessageTextSize = useMemo(() => visibleFilteredHistory.messages.reduce((total, view) => (
    total + view.message.content.reduce((messageTotal, item) => messageTotal + String(item?.text ?? "").length, 0)
  ), 0), [visibleFilteredHistory.messages]);
  const useVirtualizedHistory = useIndexedHistory || shouldUseVirtualizedHistoryDetail({
    messageCount: visibleFilteredHistory.messages.length,
    totalTextSize: filteredMessageTextSize,
    searchActive: detailSearchActive,
    domHighlightEnabled,
  });
  const historyDetailScrollContentReadyRef = useRef(false);
  historyDetailScrollContentReadyRef.current = (
    filteredMessages.length > 0
    || !selectedHistoryId
    || (loaded && lastLoadedHistoryIdRef.current === selectedHistoryId)
  );
  savedHistoryDetailScrollProgressRef.current = scrollProgress;

  /**
   * 取消历史详情滚动进度恢复任务。
   */
  const cancelHistoryDetailScrollRestore = useCallback(() => {
    const cleanup = historyDetailScrollRestoreCleanupRef.current;
    historyDetailScrollRestoreCleanupRef.current = null;
    if (cleanup) cleanup();
  }, []);

  /**
   * 将待保存的滚动进度提交到触发滚动时对应的标签页状态。
   */
  const flushHistoryDetailScrollProgress = useCallback(() => {
    if (historyDetailScrollSaveTimerRef.current) {
      clearTimeout(historyDetailScrollSaveTimerRef.current);
      historyDetailScrollSaveTimerRef.current = 0;
    }
    const pending = pendingHistoryDetailScrollSaveRef.current;
    pendingHistoryDetailScrollSaveRef.current = null;
    if (pending) onScrollProgressChange(pending.stateKey, pending.progress);
  }, [onScrollProgressChange]);

  /**
   * 合并高频滚动事件，并按标签页保存当前阅读百分比。
   */
  const handleHistoryDetailScroll = useCallback((event: React.UIEvent<HTMLDivElement>) => {
    if (historyDetailScrollRestoreActiveRef.current) return;
    if (Date.now() < historyDetailProgrammaticScrollIgnoreUntilRef.current) return;
    const viewport = event.currentTarget;
    if (useIndexedHistory && !indexedQuery.result) return;
    const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    const progress = maxScrollTop > 0
      ? Math.min(1, Math.max(0, viewport.scrollTop / maxScrollTop))
      : 0;
    pendingHistoryDetailScrollSaveRef.current = { stateKey: scrollStateKey, progress };
    if (useIndexedHistory && selectedHistoryId) saveHistoryReadingAnchor(scrollStateKey, selectedHistoryId, viewport, progress);
    if (historyDetailScrollSaveTimerRef.current)
      clearTimeout(historyDetailScrollSaveTimerRef.current);
    historyDetailScrollSaveTimerRef.current = window.setTimeout(flushHistoryDetailScrollProgress, 120);
  }, [flushHistoryDetailScrollProgress, scrollStateKey, selectedHistoryId, useIndexedHistory, indexedQuery.result]);

  /**
   * 在内容加载和虚拟行测量期间持续恢复同一阅读百分比。
   */
  const restoreHistoryDetailScrollProgress = useCallback((value: number | null) => {
    cancelHistoryDetailScrollRestore();
    const viewport = detailScrollAreaRef.current;
    if (!viewport) return;
    const viewportElement: HTMLDivElement = viewport;
    const context = historyAnchorContextRef.current;
    const anchor = context.useIndexedHistory && context.selectedHistoryId ? readHistoryReadingAnchor(context.scrollStateKey, context.selectedHistoryId) : null;
    let anchorReady = !anchor;
    const numericValue = Number(value);
    const targetProgress = Number.isFinite(numericValue)
      ? Math.min(1, Math.max(0, numericValue))
      : 0;
    let cancelled = false;
    let frameId = 0;
    let attempts = 0;
    let stableFrames = 0;
    let lastMaxScrollTop = -1;
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    historyDetailScrollRestoreActiveRef.current = true;

    /**
     * 结束滚动进度恢复并同步虚拟列表的最终视口。
     */
    function cleanupScrollRestore() {
      cancelled = true;
      if (frameId) {
        cancelAnimationFrame(frameId);
        frameId = 0;
      }
      historyVirtualListRef.current?.syncViewport();
      historyDetailScrollRestoreActiveRef.current = false;
      if (historyDetailScrollRestoreCleanupRef.current === cleanupScrollRestore)
        historyDetailScrollRestoreCleanupRef.current = null;
    }

    /**
     * 根据最新内容高度反复校准滚动位置，直到布局稳定或达到等待上限。
     */
    function calibrateScrollRestore() {
      frameId = 0;
      if (cancelled || detailScrollAreaRef.current !== viewportElement) {
        cleanupScrollRestore();
        return;
      }
      attempts += 1;
      const maxScrollTop = Math.max(0, viewportElement.scrollHeight - viewportElement.clientHeight);
      const latest = historyAnchorContextRef.current;
      const anchorIndex = anchor ? latest.filteredMessages.findIndex((view) => view.messageKey === anchor.messageKey) : -1;
      if (anchor && anchorIndex >= 0) {
        const row = Array.from(viewportElement.querySelectorAll<HTMLElement>("[data-history-message-key]")).find((element) => element.dataset.historyMessageKey === anchor.messageKey);
        if (row) {
          viewportElement.scrollTop += row.getBoundingClientRect().top - viewportElement.getBoundingClientRect().top - anchor.offset;
          anchorReady = !row.hasAttribute("data-history-body-pending");
        } else historyVirtualListRef.current?.scrollToIndex(anchorIndex, { align: "start", behavior: "auto" });
      } else { viewportElement.scrollTop = targetProgress * maxScrollTop; anchorReady = !!latest.indexedQuery.result || !latest.useIndexedHistory; }
      historyVirtualListRef.current?.syncViewport();
      stableFrames = Math.abs(maxScrollTop - lastMaxScrollTop) <= 0.5 ? stableFrames + 1 : 0;
      lastMaxScrollTop = maxScrollTop;
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const contentReady = historyDetailScrollContentReadyRef.current;
      if ((contentReady && anchorReady && attempts >= 4 && stableFrames >= 3 && now - startedAt >= 300) || now - startedAt >= 5000) {
        cleanupScrollRestore();
        return;
      }
      frameId = requestAnimationFrame(calibrateScrollRestore);
    }

    historyDetailScrollRestoreCleanupRef.current = cleanupScrollRestore;
    const maxScrollTop = Math.max(0, viewportElement.scrollHeight - viewportElement.clientHeight);
    viewportElement.scrollTop = targetProgress * maxScrollTop;
    historyVirtualListRef.current?.syncViewport();
    frameId = requestAnimationFrame(calibrateScrollRestore);
  }, [cancelHistoryDetailScrollRestore]);

  /**
   * 切换历史详情布局前记录当前滚动百分比，避免宽度变化后阅读进度发生跳跃。
   */
  const changeHistoryDetailLayoutMode = useCallback((mode: HistoryDetailLayoutMode) => {
    if (mode === "split" && !canSplitLayout) return;
    if (mode === layoutMode) return;
    const viewport = detailScrollAreaRef.current;
    if (viewport) {
      const maxScrollTop = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
      pendingLayoutScrollProgressRef.current = maxScrollTop > 0
        ? Math.min(1, Math.max(0, viewport.scrollTop / maxScrollTop))
        : 0;
    }
    onLayoutModeChange(mode);
  }, [canSplitLayout, layoutMode, onLayoutModeChange]);

  useLayoutEffect(() => {
    const progress = pendingLayoutScrollProgressRef.current;
    if (progress === null) return;
    pendingLayoutScrollProgressRef.current = null;
    restoreHistoryDetailScrollProgress(progress);
  }, [layoutMode, restoreHistoryDetailScrollProgress]);

  useLayoutEffect(() => {
    restoreHistoryDetailScrollProgress(savedHistoryDetailScrollProgressRef.current);
  }, [restoreHistoryDetailScrollProgress, scrollStateKey, selectedHistoryId]);


  useLayoutEffect(() => () => {
    flushHistoryDetailScrollProgress();
  }, [flushHistoryDetailScrollProgress, scrollStateKey]);

  useEffect(() => () => {
    cancelHistoryDetailScrollRestore();
    flushHistoryDetailScrollProgress();
  }, [cancelHistoryDetailScrollRestore, flushHistoryDetailScrollProgress]);

  // DOM 级高亮（用于适配 Markdown 渲染后文本结构变化），并保持与现有“过滤/跳转”能力兼容
  const historyFindRootRef = useRef<HTMLDivElement | null>(null);
  const historyDetailBottomScrollCleanupRef = useRef<(() => void) | null>(null);
  const { startFollowingBottom, stopFollowingBottom, followingRef } = useHistoryDetailBottomFollow({
    scrollContainerRef: detailScrollAreaRef,
    contentRef: historyFindRootRef,
    virtualListRef: historyVirtualListRef,
    viewportKey: JSON.stringify([scrollStateKey, selectedHistoryId, normalizedDetailSearch]),
    items: filteredMessages,
    virtualized: useVirtualizedHistory,
  });
  useLayoutEffect(() => {
    if (useIndexedHistory && indexedQuery.result && !detailSearchActive && !followingRef.current)
      restoreHistoryDetailScrollProgress(savedHistoryDetailScrollProgressRef.current);
  }, [indexedQuery.result?.queryId, useIndexedHistory, detailSearchActive, followingRef, restoreHistoryDetailScrollProgress]);
  const matches = useMemo(() => {
    if (!detailSearchActive || !detailSession) return [];
    return visibleFilteredHistory.matches;
  }, [detailSearchActive, detailSession, visibleFilteredHistory.matches]);
  const messageIndexByKey = useMemo(() => {
    const out = new Map<string, number>();
    for (let index = 0; index < filteredMessages.length; index += 1) {
      const key = String(filteredMessages[index]?.messageKey || "");
      if (key) out.set(key, index);
    }
    return out;
  }, [filteredMessages]);

  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const messageRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const registerMessageRef = useCallback((key: string, node: HTMLDivElement | null) => {
    if (node) {
      messageRefs.current[key] = node;
    } else {
      delete messageRefs.current[key];
    }
  }, []);

  useEffect(() => {
    const aliveKeys = new Set<string>();
    for (const view of filteredMessages) {
      const key = String(view?.messageKey || "");
      if (key) aliveKeys.add(key);
    }
    for (const key of Object.keys(messageRefs.current)) {
      if (!aliveKeys.has(key)) delete messageRefs.current[key];
    }
  }, [detailSession, filteredMessages]);

  useEffect(() => {
    const root = historyFindRootRef.current;
    if (!root) return;

    // 搜索关闭：清理高亮与命中列表
    if (!domHighlightEnabled) {
      try {
        clearHistoryFindHighlights(root);
      } catch {}
      return;
    }

    let raf = 0;
    let disposed = false;
    const observer = new MutationObserver(() => {
      if (disposed) return;
      try {
        if (raf) cancelAnimationFrame(raf);
      } catch {}
      raf = requestAnimationFrame(apply);
    });

    const apply = () => {
      if (disposed) return;
      try { observer.disconnect(); } catch {}
      try { applyHistoryFindHighlights({ root, query: normalizedDetailSearch }); } catch {}
      try {
        if (!disposed) observer.observe(root, { subtree: true, childList: true, characterData: true });
      } catch {}
    };

    try {
      observer.observe(root, { subtree: true, childList: true, characterData: true });
    } catch {}
    raf = requestAnimationFrame(apply);

    return () => {
      disposed = true;
      try { observer.disconnect(); } catch {}
      try {
        if (raf) cancelAnimationFrame(raf);
      } catch {}
    };
  }, [domHighlightEnabled, normalizedDetailSearch, detailSession, filteredMessages.length, indexedBodyVersion]);

  useEffect(() => {
    setActiveMatchIndex(0);
  }, [detailSearchActive, normalizedDetailSearch, selectedHistoryId]);

  useEffect(() => {
    if (matches.length === 0) {
      if (activeMatchIndex !== 0) setActiveMatchIndex(0);
      return;
    }
    if (activeMatchIndex >= matches.length) {
      setActiveMatchIndex(matches.length - 1);
    }
  }, [matches.length, activeMatchIndex]);

  const normalizedMatchIndex = matches.length === 0 ? 0 : Math.min(activeMatchIndex, matches.length - 1);
  const activeMatch = matches[normalizedMatchIndex] || null;
  const historySearchJumpRef = useRef({ key: "", complete: false });
  const historyUserInputCancelledRef = useRef<unknown>(null);
  const userInputMessageKeys = useMemo(
    () => useIndexedHistory ? indexedQuery.result?.inputKeys || [] : buildHistoryUserInputMessageKeys(filteredMessages),
    [filteredMessages, useIndexedHistory, indexedQuery.result],
  );
  const userInputMessageKeySignature = userInputMessageKeys.join("|");
  const [activeUserInputIndex, setActiveUserInputIndex] = useState<number | null>(null);
  const activeUserInputIndexRef = useRef<number | null>(null);
  const userInputScrollRequestIdRef = useRef(0);
  const [activeUserInputScrollRequest, setActiveUserInputScrollRequest] = useState<HistoryUserInputScrollRequest | null>(null);

  /**
   * 取消历史详情底部校准和持续跟随，让用户定位操作优先。
   */
  const cancelHistoryDetailBottomScroll = useCallback(() => {
    stopFollowingBottom();
    const cleanup = historyDetailBottomScrollCleanupRef.current;
    historyDetailBottomScrollCleanupRef.current = null;
    if (cleanup) cleanup();
    historyDetailProgrammaticScrollIgnoreUntilRef.current = 0;
  }, [stopFollowingBottom]);

  useEffect(() => () => {
    cancelHistoryDetailBottomScroll();
  }, [cancelHistoryDetailBottomScroll]);

  useLayoutEffect(() => {
    cancelHistoryDetailBottomScroll();
  }, [cancelHistoryDetailBottomScroll, normalizedDetailSearch, scrollStateKey, selectedHistoryId]);

  useEffect(() => {
    activeUserInputIndexRef.current = null;
    setActiveUserInputIndex(null);
  }, [selectedHistoryId, userInputMessageKeySignature]);

  useEffect(() => {
    if (activeUserInputIndex === null) return;
    if (userInputMessageKeys.length === 0) {
      activeUserInputIndexRef.current = null;
      setActiveUserInputIndex(null);
      return;
    }
    if (activeUserInputIndex >= userInputMessageKeys.length) {
      activeUserInputIndexRef.current = userInputMessageKeys.length - 1;
      setActiveUserInputIndex(userInputMessageKeys.length - 1);
    }
  }, [activeUserInputIndex, userInputMessageKeys.length]);

  useEffect(() => {
    activeUserInputIndexRef.current = activeUserInputIndex;
  }, [activeUserInputIndex]);

  const normalizedUserInputIndex = activeUserInputIndex === null || userInputMessageKeys.length === 0
    ? -1
    : Math.min(activeUserInputIndex, userInputMessageKeys.length - 1);
  const activeUserInputMessageKey = normalizedUserInputIndex < 0 ? null : userInputMessageKeys[normalizedUserInputIndex] || null;

  useEffect(() => {
    const root = historyFindRootRef.current;
    if (!root) return;
    if (!domHighlightEnabled) {
      try { setActiveHistoryFindMatch(root, null); } catch {}
      return;
    }
    try { setActiveHistoryFindMatch(root, activeMatch?.id); } catch {}
  }, [domHighlightEnabled, activeMatch?.id]);

  useEffect(() => {
    if (!detailSearchActive || !activeMatch) return;
    const jumpKey = `${indexedQuery.result?.queryId || selectedHistoryId}:${activeMatch.id}`;
    if (historySearchJumpRef.current.key !== jumpKey) historySearchJumpRef.current = { key: jumpKey, complete: false };
    if (historySearchJumpRef.current.complete) return;
    cancelHistoryDetailBottomScroll();
    cancelHistoryDetailScrollRestore();
    const matchIndex = messageIndexByKey.get(activeMatch.messageKey);
    if (typeof matchIndex === "number") {
      historyVirtualListRef.current?.scrollToIndex(matchIndex, { align: "center", behavior: "smooth" });
    }

    let cancelled = false;
    let attempts = 0;

    /**
     * 等待虚拟列表滚动并完成挂载后，多帧尝试定位当前命中，确保离屏结果也能稳定高亮。
     */
    const tryActivateMatch = () => {
      if (cancelled) return;
      const root = historyFindRootRef.current;
      if (!root) return;
      try { setActiveHistoryFindMatch(root, activeMatch.id); } catch {}

      let target: HTMLElement | null = null;
      try {
        const candidates = Array.from(root.querySelectorAll("[data-match-id]")) as HTMLElement[];
        target = candidates.find((node) => String(node.getAttribute("data-match-id") || "") === activeMatch.id) || null;
      } catch {}
      if (target) {
        historySearchJumpRef.current.complete = true;
        try {
          target.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
        } catch {}
        return;
      }

      const messageNode = messageRefs.current[activeMatch.messageKey];
      if (messageNode) {
        historySearchJumpRef.current.complete = true;
        try {
          messageNode.scrollIntoView({ behavior: "smooth", block: "center" });
        } catch {}
        return;
      }

      attempts += 1;
      if (attempts < 6) requestAnimationFrame(tryActivateMatch);
    };

    const rafId = requestAnimationFrame(tryActivateMatch);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [cancelHistoryDetailBottomScroll, cancelHistoryDetailScrollRestore, detailSearchActive, activeMatch, messageIndexByKey, indexedBodyVersion, indexedQuery.result?.queryId, selectedHistoryId]);

  useEffect(() => {
    const request = activeUserInputScrollRequest;
    if (!request || request === historyUserInputCancelledRef.current || followingRef.current) return;
    cancelHistoryDetailBottomScroll();
    cancelHistoryDetailScrollRestore();
    const { messageKey, messageIndex, userInputIndex } = request;
    historyVirtualListRef.current?.scrollToIndex(messageIndex, { align: "start", behavior: "auto" });

    let cancelled = false;
    let rafId = 0;
    let attempts = 0;
    let resizeVersion = 0;
    let lastResizeVersion = -1;
    let lastDelta: number | null = null;
    let stableFrames = 0;
    const maxAttempts = 120;
    const topPadding = userInputIndex === 0 ? 28 : 8;
    let observedMessageNode: HTMLDivElement | null = null;
    let cleanupTimer = 0;
    let scrollIntentViewport: HTMLDivElement | null = null;

    const scheduleCalibration = () => {
      if (cancelled || rafId || attempts >= maxAttempts) return;
      rafId = requestAnimationFrame(calibrateUserInputAnchor);
    };

    const resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
        resizeVersion += 1;
        stableFrames = 0;
        scheduleCalibration();
      })
      : null;

    /**
     * 移除本次校准期间用于感知用户主动滚动的监听器。
     */
    function detachUserScrollIntentListeners() {
      if (!scrollIntentViewport) return;
      try {
        scrollIntentViewport.removeEventListener("wheel", stopCalibrationForUserScrollIntent, true);
        scrollIntentViewport.removeEventListener("touchstart", stopCalibrationForUserScrollIntent, true);
      } catch {}
      scrollIntentViewport = null;
    }

    /**
     * 停止当前用户输入锚点校准，并清理后续帧与尺寸观察。
     */
    function stopUserInputAnchorCalibration() {
      if (cancelled) return;
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      window.clearTimeout(cleanupTimer);
      try { resizeObserver?.disconnect(); } catch {}
      detachUserScrollIntentListeners();
    }

    /**
     * 用户开始主动滚动历史详情时停止校准，避免跳转后继续抢回滚动位置。
     */
    function stopCalibrationForUserScrollIntent() {
      historyUserInputCancelledRef.current = request;
      stopUserInputAnchorCalibration();
    }

    cleanupTimer = window.setTimeout(() => {
      stopUserInputAnchorCalibration();
    }, 2500);

    try {
      const viewport = detailScrollAreaRef.current;
      const root = historyFindRootRef.current;
      if (resizeObserver && viewport) resizeObserver.observe(viewport);
      if (resizeObserver && root) resizeObserver.observe(root);
    } catch {}

    try {
      const viewport = detailScrollAreaRef.current;
      if (viewport) {
        scrollIntentViewport = viewport;
        viewport.addEventListener("wheel", stopCalibrationForUserScrollIntent, { passive: true, capture: true });
        viewport.addEventListener("touchstart", stopCalibrationForUserScrollIntent, { passive: true, capture: true });
      }
    } catch {}

    /**
     * 持续校准当前 USER Input 锚点，直到目标 DOM 和上方内容高度连续稳定。
     */
    function calibrateUserInputAnchor() {
      rafId = 0;
      if (cancelled) return;
      attempts += 1;

      const viewport = detailScrollAreaRef.current;
      const messageNode = messageRefs.current[messageKey];
      if (viewport && messageNode) {
        try {
          if (resizeObserver && observedMessageNode !== messageNode) {
            if (observedMessageNode) {
              try { resizeObserver.unobserve(observedMessageNode); } catch {}
            }
            resizeObserver.observe(messageNode);
            observedMessageNode = messageNode;
          }
          const viewportRect = viewport.getBoundingClientRect();
          const nodeRect = messageNode.getBoundingClientRect();
          const delta = (nodeRect.top - viewportRect.top) - topPadding;
          const roundedDelta = Math.round(delta * 10) / 10;
          if (Math.abs(delta) > 2) {
            stableFrames = 0;
            lastDelta = roundedDelta;
            lastResizeVersion = resizeVersion;
            const nextTop = Math.max(0, viewport.scrollTop + delta);
            viewport.scrollTo({ top: nextTop, behavior: "auto" });
          } else {
            const deltaStable = lastDelta !== null && Math.abs(roundedDelta - lastDelta) <= 0.5;
            const resizeStable = lastResizeVersion === resizeVersion;
            stableFrames = deltaStable && resizeStable ? stableFrames + 1 : 0;
            lastDelta = roundedDelta;
            lastResizeVersion = resizeVersion;
            if (stableFrames >= 2) return;
          }
        } catch {}
      } else if (attempts % 3 === 0) {
        historyVirtualListRef.current?.scrollToIndex(messageIndex, { align: "start", behavior: "auto" });
      }

      scheduleCalibration();
    }

    scheduleCalibration();
    return () => {
      stopUserInputAnchorCalibration();
    };
  }, [activeUserInputScrollRequest, cancelHistoryDetailBottomScroll, cancelHistoryDetailScrollRestore, indexedBodyVersion]);

  /** 用户主动滚动后停止尚未完成的搜索和输入定位，后续正文到齐也不能抢回视口。 */
  const cancelHistoryDetailNavigation = useCallback(() => {
    historySearchJumpRef.current.complete = true;
    historyUserInputCancelledRef.current = activeUserInputScrollRequest;
    cancelHistoryDetailBottomScroll(); cancelHistoryDetailScrollRestore();
  }, [activeUserInputScrollRequest, cancelHistoryDetailBottomScroll, cancelHistoryDetailScrollRestore]);

  const goToNextMatch = useCallback(() => {
    if (!matches.length) return;
    setActiveUserInputIndex(null);
    setActiveMatchIndex((prev) => (prev + 1) % matches.length);
  }, [matches.length]);
  const goToPrevMatch = useCallback(() => {
    if (!matches.length) return;
    setActiveUserInputIndex(null);
    setActiveMatchIndex((prev) => (prev - 1 + matches.length) % matches.length);
  }, [matches.length]);

  /**
   * 激活指定 USER Input，并把滚动目标快照写入请求，避免滚动 effect 再读取可能滞后的派生状态。
   */
  const activateUserInputIndex = useCallback((nextIndex: number) => {
    const messageKey = userInputMessageKeys[nextIndex];
    if (!messageKey) return;
    const messageIndex = messageIndexByKey.get(messageKey);
    if (typeof messageIndex !== "number") return;
    cancelHistoryDetailBottomScroll();
    cancelHistoryDetailScrollRestore();
    activeUserInputIndexRef.current = nextIndex;
    userInputScrollRequestIdRef.current += 1;
    setActiveUserInputIndex(nextIndex);
    setActiveUserInputScrollRequest({
      id: userInputScrollRequestIdRef.current,
      messageKey,
      messageIndex,
      userInputIndex: nextIndex,
    });
  }, [cancelHistoryDetailBottomScroll, cancelHistoryDetailScrollRestore, messageIndexByKey, userInputMessageKeys]);

  /**
   * 在当前可见的 USER Input 锚点之间循环切换。
   */
  const goToNextUserInput = useCallback(() => {
    if (!userInputMessageKeys.length) return;
    const currentIndex = activeUserInputIndexRef.current;
    const nextIndex = currentIndex === null || currentIndex < 0 || currentIndex >= userInputMessageKeys.length
      ? 0
      : (currentIndex + 1) % userInputMessageKeys.length;
    activateUserInputIndex(nextIndex);
  }, [activateUserInputIndex, userInputMessageKeys.length]);

  /**
   * 在当前可见的 USER Input 锚点之间反向循环切换。
   */
  const goToPrevUserInput = useCallback(() => {
    if (!userInputMessageKeys.length) return;
    const currentIndex = activeUserInputIndexRef.current;
    const nextIndex = currentIndex === null || currentIndex < 0 || currentIndex >= userInputMessageKeys.length
      ? userInputMessageKeys.length - 1
      : (currentIndex - 1 + userInputMessageKeys.length) % userInputMessageKeys.length;
    activateUserInputIndex(nextIndex);
  }, [activateUserInputIndex, userInputMessageKeys.length]);

  const captureHistoryActivityAnchor = useHistoryActivityScrollAnchor({
    messages: filteredMessages,
    scrollContainerRef: detailScrollAreaRef,
    virtualListRef: historyVirtualListRef,
    virtualized: useVirtualizedHistory,
    viewportKey: scrollStateKey,
  });
  /** 保留折叠入口的视口位置，并让详情层保存展开选择以跨越虚拟行卸载。 */
  const toggleHistoryActivity = useCallback((id: string, trigger: HTMLButtonElement) => {
    const group = activityGroups.find((candidate) => candidate.id === id);
    if (!group) return;
    cancelHistoryDetailBottomScroll();
    cancelHistoryDetailScrollRestore();
    captureHistoryActivityAnchor(group, trigger);
    setExpandedActivityIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, [activityGroups, cancelHistoryDetailBottomScroll, cancelHistoryDetailScrollRestore, captureHistoryActivityAnchor]);

  const activeDetailMessageKey = activeUserInputIndex !== null
    ? activeUserInputMessageKey || undefined
    : (detailSearchActive ? activeMatch?.messageKey : undefined);
  const detailRenderOptions = useMemo<HistoryRenderOptions>(() => ({
    activeMessageKey: activeDetailMessageKey,
    registerMessageRef,
    projectWinPath,
    onOpenGit,
    inlineImageState,
    activityDisclosures: activityVisibility.disclosures,
    onToggleActivity: toggleHistoryActivity,
    searchActive: detailSearchActive,
  }), [activeDetailMessageKey, registerMessageRef, projectWinPath, onOpenGit, inlineImageState, activityVisibility.disclosures, toggleHistoryActivity, detailSearchActive]);

  /**
   * 将历史详情滚动区滚动到顶部。
   */
  const scrollHistoryDetailToTop = useCallback(() => {
    cancelHistoryDetailNavigation();
    const viewport = detailScrollAreaRef.current;
    if (!viewport || viewport.scrollTop <= 0) return;
    viewport.scrollTop = 0;
    historyVirtualListRef.current?.syncViewport();
  }, [cancelHistoryDetailNavigation]);

  /**
   * 将历史详情滚动区滚动到底部。
   */
  const scrollHistoryDetailToBottom = useCallback((preserveSavedProgress: boolean = false) => {
    historySearchJumpRef.current.complete = true;
    historyUserInputCancelledRef.current = activeUserInputScrollRequest;
    cancelHistoryDetailBottomScroll();
    cancelHistoryDetailScrollRestore();
    const viewport = detailScrollAreaRef.current;
    if (!viewport) return;
    const viewportElement = viewport;
    // 用户显式跳底后持续跟随；临时跳底请求仍保留原有阅读进度语义。
    if (!preserveSavedProgress) startFollowingBottom();
    const lastMessageIndex = filteredMessages.length - 1;
    const shouldPrimeVirtualEnd = useVirtualizedHistory && lastMessageIndex >= 0;
    let cancelled = false;
    let rafId = 0;
    let attempts = 0;
    let stableFrames = 0;
    let lastMaxScrollTop = -1;
    let resizeVersion = 0;
    let lastResizeVersion = -1;
    let resizeObserver: ResizeObserver | null = null;
    const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    const minHoldMs = shouldPrimeVirtualEnd ? 900 : 450;
    const maxHoldMs = 2500;
    const maxAttempts = 150;
    if (preserveSavedProgress) historyDetailScrollRestoreActiveRef.current = true;

    /**
     * 滚动到当前 DOM 已知的最大底部位置。
     */
    function scrollToCurrentBottom(): number {
      const maxScrollTop = Math.max(0, viewportElement.scrollHeight - viewportElement.clientHeight);
      if (maxScrollTop > 0 && viewportElement.scrollTop < maxScrollTop - 1) {
        viewportElement.scrollTop = maxScrollTop;
      }
      historyVirtualListRef.current?.syncViewport();
      return maxScrollTop;
    }

    /**
     * 结束底部贴靠校准并释放监听。
     */
    function cleanupBottomScroll() {
      cancelled = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      try { resizeObserver?.disconnect(); } catch {}
      resizeObserver = null;
      if (preserveSavedProgress) {
        historyDetailScrollRestoreActiveRef.current = false;
        historyDetailProgrammaticScrollIgnoreUntilRef.current = Date.now() + 100;
      }
      if (historyDetailBottomScrollCleanupRef.current === cleanupBottomScroll) {
        historyDetailBottomScrollCleanupRef.current = null;
      }
    }

    /**
     * 排队执行下一帧底部校准。
     */
    function scheduleBottomCalibration() {
      if (cancelled || rafId || attempts >= maxAttempts) return;
      rafId = requestAnimationFrame(calibrateBottomScroll);
    }

    /**
     * 持续贴靠底部，覆盖虚拟列表测量和图片加载带来的 scrollHeight 延迟变化。
     */
    function calibrateBottomScroll() {
      rafId = 0;
      if (cancelled) return;
      attempts += 1;
      if (shouldPrimeVirtualEnd && attempts <= 4) {
        historyVirtualListRef.current?.scrollToIndex(lastMessageIndex, { align: "end", behavior: "auto" });
      }

      const maxScrollTop = scrollToCurrentBottom();
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      const elapsed = now - startedAt;
      const atBottom = viewportElement.scrollTop >= maxScrollTop - 1;
      const bottomStable = lastMaxScrollTop >= 0 && Math.abs(maxScrollTop - lastMaxScrollTop) <= 0.5;
      const resizeStable = lastResizeVersion === resizeVersion;
      stableFrames = atBottom && bottomStable && resizeStable ? stableFrames + 1 : 0;
      lastMaxScrollTop = maxScrollTop;
      lastResizeVersion = resizeVersion;

      if ((elapsed >= minHoldMs && stableFrames >= 3) || elapsed >= maxHoldMs || attempts >= maxAttempts) {
        cleanupBottomScroll();
        return;
      }
      scheduleBottomCalibration();
    }

    historyDetailBottomScrollCleanupRef.current = cleanupBottomScroll;
    try {
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => {
          resizeVersion += 1;
          stableFrames = 0;
          scheduleBottomCalibration();
        });
        resizeObserver.observe(viewportElement);
        const root = historyFindRootRef.current;
        if (root) resizeObserver.observe(root);
      }
    } catch {}

    if (shouldPrimeVirtualEnd) {
      historyVirtualListRef.current?.scrollToIndex(lastMessageIndex, { align: "end", behavior: "auto" });
    }
    scrollToCurrentBottom();
    scheduleBottomCalibration();
  }, [cancelHistoryDetailBottomScroll, cancelHistoryDetailScrollRestore, filteredMessages.length, startFollowingBottom, useVirtualizedHistory, activeUserInputScrollRequest]);

  useLayoutEffect(() => {
    const request = scrollToBottomRequest;
    if (!request || !shouldApplyHistoryDetailBottomRequest(request, scrollStateKey, selectedHistoryId)) return;
    if (!historyDetailScrollContentReadyRef.current) return;
    scrollHistoryDetailToBottom(true);
    onScrollToBottomRequestHandled(request.id);
  }, [filteredMessages.length, loaded, onScrollToBottomRequestHandled, scrollStateKey, scrollHistoryDetailToBottom, scrollToBottomRequest, selectedHistoryId]);

  /**
   * 点击历史详情正文时让滚动区获得焦点，以便接收快捷键。
   */
  const focusHistoryDetailViewport = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    cancelHistoryDetailNavigation();
    const viewport = detailScrollAreaRef.current;
    if (!viewport) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("button, a, input, textarea, select, [role='button'], [contenteditable='true']")) return;
    try {
      viewport.focus({ preventScroll: true });
    } catch {
      viewport.focus();
    }
  }, [cancelHistoryDetailNavigation]);

  /**
   * 在历史详情滚动区内处理 Ctrl + Home / Ctrl + End 快捷键。
   */
  const handleHistoryDetailBoundaryShortcut = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    const viewport = detailScrollAreaRef.current;
    if (!viewport) return;
    const nativeEvent = event.nativeEvent as KeyboardEvent | undefined;
    const key = String(event.key || "").toLowerCase();
    if (
      key === "arrowup"
      || key === "arrowdown"
      || key === "pageup"
      || key === "pagedown"
      || key === "home"
      || key === "end"
      || key === " "
      || key === "spacebar"
    ) {
      cancelHistoryDetailNavigation();
    }
    if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || nativeEvent?.isComposing) return;
    if (key === "home") {
      if (viewport.scrollTop <= 0) return;
      event.preventDefault();
      event.stopPropagation();
      scrollHistoryDetailToTop();
      return;
    }
    if (key === "end") {
      event.preventDefault();
      event.stopPropagation();
      scrollHistoryDetailToBottom();
    }
  }, [cancelHistoryDetailNavigation, scrollHistoryDetailToBottom, scrollHistoryDetailToTop]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!detailSearchActive || !matches.length) return;
      const key = event.key;
      const isF3 = key === 'F3';
      const isCtrlG = key.toLowerCase() === 'g' && (event.ctrlKey || event.metaKey);
      if (isF3 && !event.shiftKey) {
        event.preventDefault();
        goToNextMatch();
        return;
      }
      if (isF3 && event.shiftKey) {
        event.preventDefault();
        goToPrevMatch();
        return;
      }
      if (isCtrlG && event.shiftKey) {
        event.preventDefault();
        goToPrevMatch();
        return;
      }
      if (isCtrlG && !event.shiftKey) {
        event.preventDefault();
        goToNextMatch();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [detailSearchActive, matches.length, goToNextMatch, goToPrevMatch]);

  // 会话列表刷新会创建新对象；读取只应在稳定指纹或正文数量变化时重新触发。
  useEffect(() => {
    const seq = ++reqSeq.current;

    /**
     * 当前选择变化时立即作废本轮读取，避免旧项目结果写入新项目状态。
     */
    const invalidateRequest = () => {
      if (reqSeq.current === seq) reqSeq.current += 1;
    };

    if (useIndexedHistory || !selectedHistoryId || !selectedSession || !selectedSession.filePath) return invalidateRequest;
    const signature = selectedSessionFingerprint;
    const cachedMessageCount = selectedLocalMessageCount;
    const hasMessages = cachedMessageCount > 0;
    if (shouldReuseHistoryDetailLoad({
      lastLoadedFingerprint: lastLoadedFingerprintRef.current,
      requestedFingerprint: signature,
      lastLoadedMessageCount: lastLoadedMessageCountRef.current,
      cachedMessageCount,
    })) return invalidateRequest;
    const preserveCurrentDetail = lastLoadedHistoryIdRef.current === selectedHistoryId && hasMessages;
    if (!preserveCurrentDetail) {
      setLoaded(false);
      setTypeFilter({});
    }
    (async () => {
      try {
        const filePath = String(selectedSession.filePath || '');
        let res: any = await window.host.history.read({ filePath, providerId: selectedSession.providerId });
        let msgs = normalizeHistoryReadMessages(res);
        if (msgs.length === 0 && filePath) {
          const reparsed: any = await window.host.history.read({ filePath, forceParse: true });
          const reparsedMessages = normalizeHistoryReadMessages(reparsed);
          if (reparsedMessages.length > 0) {
            res = reparsed;
            msgs = reparsedMessages;
          }
        }
        if (seq === reqSeq.current) {
          setLocalSessions((cur) => {
            if (seq !== reqSeq.current) return cur;
            const allowedIds = new Set(touchMessageCache(selectedHistoryId));
            const next = upsertHistoryDetailSessionMessages(cur, selectedSession, msgs);
            return pruneMessages(next, allowedIds);
          });
          setSkipped(res.skippedLines || 0);
          setLoaded(true);
          lastLoadedFingerprintRef.current = signature;
          lastLoadedHistoryIdRef.current = selectedHistoryId;
          lastLoadedMessageCountRef.current = msgs.length;
        }
        try {
          const next = buildHistoryTypeFilter(msgs);
          if (seq === reqSeq.current)
            setTypeFilter((current) => (preserveCurrentDetail ? mergeHistoryTypeFilterSelection(current, next) : next));
        } catch {}
      } catch (e) {
        console.warn('history.read failed', e);
        if (seq === reqSeq.current) setLoaded(true);
      }
    })();
    return invalidateRequest;
  }, [selectedHistoryId, selectedSessionFingerprint, selectedLocalMessageCount, pruneMessages, touchMessageCache, useIndexedHistory]);

  function buildFilteredText(): string {
    if (!selectedHistoryId) return '';
    const s = localSessions.find((x) => x.id === selectedHistoryId);
    if (!s) return '';
    const allowItem = (it: any) => {
      const keys = keysOfItemCanonical(it);
      // developer 标签需要显式启用：避免 developer 内容被 input_text 等类型“顺带展示”
      if (keys.includes('developer') && Object.prototype.hasOwnProperty.call(effectiveTypeFilter, 'developer') && !effectiveTypeFilter['developer']) return false;
      for (const k of keys) { if (Object.prototype.hasOwnProperty.call(effectiveTypeFilter, k) && !!effectiveTypeFilter[k]) return true; }
      return !!effectiveTypeFilter['other'];
    };
    const lines: string[] = [];
    // 导出头部：首行标题保留原有 title；Date 行显示本地时间，并附原始（若有）
    lines.push(`# ${s.title}`);
    const local = toLocalDisplayTime(s);
    const raw = s?.rawDate ? s.rawDate : (s?.date ? String(s.date) : '');
    lines.push(`Date: ${local}${raw ? ` (raw: ${raw})` : ''}`);
    for (const m of (s.messages || [])) {
      const items = (m.content || []).filter((it) => allowItem(it));
      if (items.length === 0) continue;
      lines.push(`\n[${m.role}]`);
      for (const it of items) {
        const header = (it as any)?.type ? `${(it as any).type}:` : '';
        lines.push(header);
        lines.push(String((it as any)?.text ?? ''));
      }
    }
    return lines.join("\n");
  }

  /** 完整复制或导出使用同一类型筛选快照，搜索和折叠不缩小输出范围。 */
  async function outputIndexedHistory(action: "copy" | "export"): Promise<void> {
    if (!indexedSource.snapshot || !detailSession) return;
    setIndexedActionError("");
    const raw = detailSession.rawDate ? detailSession.rawDate : (detailSession.date ? String(detailSession.date) : "");
    const header = `# ${detailSession.title}\nDate: ${toLocalDisplayTime(detailSession)}${raw ? ` (raw: ${raw})` : ""}`;
    try {
      const reply = await window.host.history.detailOutput({ token: indexedSource.snapshot.token, action, filter: effectiveTypeFilter, header, filename: selectedHistoryId || "history" });
      if (!reply.ok) throw new Error(reply.error);
    } catch (reason) { setIndexedActionError(String((reason as Error)?.message || reason)); }
  }

  const [filtersExpanded, setFiltersExpanded] = useState(false);

  return (
    <>
      <div className="grid h-full min-h-0 min-w-0 grid-rows-[auto_auto_1fr] overflow-hidden">
      {/* 紧凑的标题栏 - 减少垂直间距 */}
      <div className="flex min-w-0 flex-nowrap items-center justify-between gap-2 border-b border-[var(--cf-border)] px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          {/* 返回箭头：点击返回到控制台 */}
          <button className="flex min-w-0 items-center gap-2 text-sm font-apple-medium text-[var(--cf-text-secondary)] transition-colors duration-apple hover:text-[var(--cf-text-primary)]" onClick={() => { if (onBack) onBack(); }} aria-label={t('history:detailTitle') as string}>
            {layoutMode === "split"
              ? <ChevronRight className="h-4 w-4 shrink-0" />
              : <ChevronLeft className="h-4 w-4 shrink-0" />}
            <span className="truncate">{t('history:detailTitle')}</span>
          </button>
        </div>
        <div className={cn(
          "ml-auto flex min-w-0 items-center justify-end gap-1.5",
          layoutMode === "split" ? "flex-nowrap" : "flex-wrap",
        )}>
          <Button
            size="icon-sm"
            variant="secondary"
            className="h-7 w-7 shrink-0"
            title={t(!canSplitLayout ? 'history:detailSplitViewUnavailable' : layoutMode === "split" ? 'history:detailFullView' : 'history:detailSplitView') as string}
            aria-label={t(!canSplitLayout ? 'history:detailSplitViewUnavailable' : layoutMode === "split" ? 'history:detailFullView' : 'history:detailSplitView') as string}
            disabled={!canSplitLayout}
            onClick={() => changeHistoryDetailLayoutMode(layoutMode === "split" ? "full" : "split")}
          >
            {layoutMode === "split" ? <Maximize2 className="h-4 w-4" /> : <Columns2 className="h-4 w-4" />}
          </Button>
          {detailSession?.filePath ? (
            <>
              <Button
                size={layoutMode === "split" ? "icon-sm" : "sm"}
                variant="secondary"
                className={layoutMode === "split" ? "h-7 w-7 shrink-0" : undefined}
                title={t('history:continueConversation') as string}
                aria-label={t('history:continueConversation') as string}
                onClick={() => onResume?.(detailSession)}
              >
                <Play aria-hidden="true" className="h-4 w-4" />
                {layoutMode === "split" ? null : t('history:continueConversation')}
              </Button>
              <Button
                size={layoutMode === "split" ? "icon-sm" : "sm"}
                variant="secondary"
                className={layoutMode === "split" ? "h-7 w-7 shrink-0" : undefined}
                title={t('history:continueExternalWith', { env: getResumeShellLabel(detailSession) }) as string}
                aria-label={t('history:continueExternalWith', { env: getResumeShellLabel(detailSession) }) as string}
                onClick={() => onResumeExternal?.(detailSession)}
              >
                {layoutMode === "split"
                  ? <ExternalLink className="h-4 w-4" />
                  : t('history:continueExternalWith', { env: getResumeShellLabel(detailSession) })}
              </Button>
            </>
          ) : null}
          <Button
            size={layoutMode === "split" ? "icon-sm" : "sm"}
            variant="secondary"
            className={layoutMode === "split" ? "h-7 w-7 shrink-0" : undefined}
            title={t('history:copyAll') as string}
            aria-label={t('history:copyAll') as string}
            disabled={useIndexedHistory && !indexedSource.snapshot}
            onClick={async () => {
              if (useIndexedHistory) { await outputIndexedHistory("copy"); return; }
              const text = buildFilteredText();
              try { await window.host.utils.copyText(text); } catch { try { await navigator.clipboard.writeText(text); } catch {} }
            }}
          >
            {layoutMode === "split" ? <CopyIcon className="h-4 w-4" /> : t('history:copyAll')}
          </Button>
          <Button
            size={layoutMode === "split" ? "icon-sm" : "sm"}
            variant="secondary"
            className={layoutMode === "split" ? "h-7 w-7 shrink-0" : undefined}
            title={t('history:export') as string}
            aria-label={t('history:export') as string}
            disabled={useIndexedHistory && !indexedSource.snapshot}
            onClick={async () => {
              if (useIndexedHistory) { await outputIndexedHistory("export"); return; }
              const text = buildFilteredText();
              try { await window.host.utils.saveText(text, `${selectedHistoryId || 'history'}.txt`); } catch {}
            }}
          >
            {layoutMode === "split" ? <Download className="h-4 w-4" /> : t('history:export')}
          </Button>
        </div>
      </div>

      {/* 紧凑的过滤和搜索区域 */}
      <div className="flex flex-col gap-1.5 px-3 py-1.5 text-xs text-[var(--cf-text-secondary)] bg-[var(--cf-bg-secondary)]">
        {/* 第一行：搜索、USER 输入导航和过滤器 */}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
          <div className={cn(
            "flex min-w-0 items-center gap-2",
            layoutMode === "split" ? "col-span-3 w-full justify-self-stretch" : "justify-self-start",
          )}>
            <div className={cn(
              "relative min-w-0 flex-1",
              layoutMode === "split" ? "max-w-none basis-auto" : "max-w-xs basis-[14rem]",
            )}>
              <Input
                value={detailSearchInput}
                onChange={(e) => setDetailSearchInput((e.target as HTMLInputElement).value)}
                placeholder={t('history:detailSearchPlaceholder') as string}
                title={t('history:detailSearchHint') as string}
                aria-label={t('history:detailSearchHint') as string}
                className="pl-8 h-8 text-xs"
              />
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--cf-text-muted)]" />
            </div>

            {detailSearchActive && matches.length > 0 ? (
              <div className="flex shrink-0 items-center gap-1.5">
                <div className="text-[0.65rem] text-[var(--cf-text-muted)] font-apple-medium whitespace-nowrap">
                  {normalizedMatchIndex + 1} / {matches.length}
                </div>
                <div className="flex items-center gap-0.5">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={goToPrevMatch}
                    disabled={matches.length === 0}
                    className="h-6 w-6"
                    title="上一个 (Shift+F3 / Ctrl+Shift+G)"
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    onClick={goToNextMatch}
                    disabled={matches.length === 0}
                    className="h-6 w-6"
                    title="下一个 (F3 / Ctrl+G)"
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            ) : detailSearchActive ? (
              <div className="text-[0.65rem] text-[var(--cf-text-muted)] font-apple-regular whitespace-nowrap">
                {t('history:detailSearchMatches', { count: 0 })}
              </div>
            ) : null}
          </div>

          {userInputMessageKeys.length > 0 ? (
            <div className="col-start-2 flex items-center justify-self-center">
              <div className="relative flex items-center gap-1">
                <div
                  className={cn(
                    "absolute right-full mr-1 w-[3.75rem] whitespace-nowrap text-right text-[0.65rem] font-apple-medium tabular-nums text-[var(--cf-text-muted)]",
                    activeUserInputIndex === null && "invisible",
                  )}
                  aria-hidden={activeUserInputIndex === null}
                >
                  {normalizedUserInputIndex + 1} / {userInputMessageKeys.length}
                </div>
                <button
                  type="button"
                  onClick={goToPrevUserInput}
                  disabled={userInputMessageKeys.length === 0}
                  className="inline-flex h-5 w-5 appearance-none items-center justify-center border-0 bg-transparent p-0 text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text-primary)] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
                  title={t('history:detailUserInputPrev') as string}
                  aria-label={t('history:detailUserInputPrev') as string}
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={goToNextUserInput}
                  disabled={userInputMessageKeys.length === 0}
                  className="inline-flex h-5 w-5 appearance-none items-center justify-center border-0 bg-transparent p-0 text-[var(--cf-text-muted)] transition-colors hover:text-[var(--cf-text-primary)] focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40"
                  title={t('history:detailUserInputNext') as string}
                  aria-label={t('history:detailUserInputNext') as string}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ) : <div className="col-start-2 justify-self-center" />}

          <div className="flex shrink-0 items-center justify-self-end gap-1.5">
            <span className="text-[var(--cf-text-muted)] font-apple-medium whitespace-nowrap">{Object.values(typeFilter).filter(Boolean).length}/{Object.keys(typeFilter).length}</span>
            <Button
              size={layoutMode === "split" ? "icon-sm" : "sm"}
              variant="ghost"
              className={layoutMode === "split" ? "h-7 w-7" : "h-7 px-2 text-xs"}
              title={t('history:filterTypes') as string}
              aria-label={t('history:filterTypes') as string}
              aria-expanded={filtersExpanded}
              onClick={() => setFiltersExpanded(!filtersExpanded)}
            >
              {layoutMode === "split"
                ? <SlidersHorizontal className="h-3.5 w-3.5" />
                : <>{t('history:filterTypes')} {filtersExpanded ? '▼' : '▶'}</>}
            </Button>
          </div>
        </div>

        {/* 可折叠的过滤器区域 - 苹果风格设计 */}
        {filtersExpanded && (
          <div className="animate-in slide-in-from-top-1 duration-300 ease-apple" onClickCapture={cancelHistoryDetailBottomScroll}>
            <div className="mx-2 mt-1 rounded-xl bg-white/5 backdrop-blur-sm border border-white/10 shadow-lg shadow-black/5 p-2">
              {/* 头部：操作按钮组 + 关闭按钮 */}
              <div className="flex items-center justify-between gap-1.5 mb-2">
                <div className="flex items-center gap-2">
                  <Button
                    size="xs"
                    variant="outline"
                    className="h-7 px-2 text-xs font-medium"
                    onClick={() => {
                      const keys = Object.keys(typeFilter);
                      const next: Record<string, boolean> = {};
                      for (const k of keys) next[k] = true;
                      setTypeFilter(next);
                    }}
                  >
                    {t('history:selectAll')}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    className="h-7 px-2 text-xs font-medium"
                    onClick={() => {
                      const keys = Object.keys(typeFilter);
                      const next: Record<string, boolean> = {};
                      for (const k of keys) next[k] = false;
                      setTypeFilter(next);
                    }}
                  >
                    {t('history:deselectAll')}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    className="h-7 px-2 text-xs font-medium"
                    onClick={() => {
                      const keys = Object.keys(typeFilter);
                      setTypeFilter((cur) => {
                        const next: Record<string, boolean> = {};
                        for (const k of keys) next[k] = !cur[k];
                        return next;
                      });
                    }}
                  >
                    {t('history:invertSelection')}
                  </Button>
                </div>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => setFiltersExpanded(false)}
                  className="shrink-0"
                  title={t('common:close') as string}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>

              {/* 紧凑的复选框网格 */}
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-x-1.5 gap-y-1">
                {Object.keys(typeFilter).length > 0 ? (
                  Object.keys(typeFilter).sort().map((k) => (
                    <label
                      key={k}
                      className="flex items-center gap-1 cursor-pointer group hover:bg-white/5 rounded-md px-1 py-0.5 transition-all duration-200 ease-apple"
                    >
                      {/* 紧凑的复选框 */}
                      <div className="relative flex-shrink-0">
                        <input
                          type="checkbox"
                          className="sr-only peer"
                          checked={!!typeFilter[k]}
                          onChange={(e) => setTypeFilter((cur) => ({ ...cur, [k]: e.target.checked }))}
                        />
                        <div className={`w-3.5 h-3.5 rounded border transition-all duration-200 ease-apple ${
                          typeFilter[k]
                            ? 'bg-[var(--cf-accent)] border-[var(--cf-accent)] shadow-sm shadow-[var(--cf-accent)]/20'
                            : 'border-[var(--cf-border)] group-hover:border-[var(--cf-accent)]/50 bg-transparent'
                        }`}>
                          {typeFilter[k] && (
                            <svg
                              className="w-3.5 h-3.5 text-white"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="3"
                              viewBox="0 0 24 24"
                            >
                              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </div>
                      </div>
                      <span className="text-[0.68rem] font-apple-regular text-[var(--cf-text-primary)] truncate leading-tight">
                        {k === "system_context" ? t('history:typeSystemContext') : k === "context_summary" ? t('history:typeContextSummary') : k === "context_compaction" ? t("history:contextCompaction") : k}
                      </span>
                    </label>
                  ))
                ) : (
                  <div className="col-span-full flex items-center justify-center py-2 text-[var(--cf-text-muted)] font-apple-regular text-[0.68rem]">
                    {loaded ? t('history:noFilterOptions') : t('history:loadingFilters')}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="relative group/history-detail flex-1 min-h-0 min-w-0 overflow-hidden">
        {useIndexedHistory && (indexedSource.error || indexedQuery.error || indexedActionError) ? (
          <div role="alert" className="absolute inset-x-2 top-2 z-40 rounded border border-red-400 bg-[var(--cf-bg-secondary)] p-2 text-sm">
            {indexedSource.error || indexedQuery.error || indexedActionError}
            <Button size="xs" onClick={indexedSource.retry}>{t("history:detailRetry")}</Button>
          </div>
        ) : null}
        {useIndexedHistory && (indexedSource.loading || indexedQuery.loading) && indexedQuery.result ? <div role="status" className="pointer-events-none absolute right-3 top-1 z-30 max-w-[80%] rounded bg-[var(--cf-bg-secondary)] px-2 py-1 text-xs text-[var(--cf-text-secondary)]">{t("history:detailIndexing")}</div> : null}
        <HistoryDiffStateProvider key={selectedHistoryId || ""}>
        <IndexedHistoryBodyProvider token={useIndexedHistory ? indexedSource.snapshot?.token || "" : ""} queryId={indexedQuery.result?.queryId || ""}>
        <ScrollArea
          ref={detailScrollAreaRef}
          className="h-full min-h-0 min-w-0 p-2 focus-visible:outline-none"
          tabIndex={0}
          onScroll={handleHistoryDetailScroll}
          onPointerDownCapture={focusHistoryDetailViewport}
          onTouchMoveCapture={() => {
            cancelHistoryDetailNavigation();
          }}
          onWheelCapture={() => {
            cancelHistoryDetailNavigation();
          }}
          onKeyDownCapture={handleHistoryDetailBoundaryShortcut}
        >
          {selectedHistoryId ? (
            useIndexedHistory && !indexedQuery.result ? (
              <div className="min-w-0 space-y-2" role="status">
                {detailRenderSession ? renderHistoryHeader(detailRenderSession) : null}
                <HistoryContentLoading label={t("history:detailIndexing")} />
              </div>
            ) : showNoMatch ? (
              <div className="p-4 text-sm text-[var(--cf-text-secondary)] font-apple-regular">{t('history:noMatch')}</div>
            ) : (
              <div ref={historyFindRootRef} data-history-find-root className="min-w-0 space-y-2">
                {detailRenderSession ? (
                  useVirtualizedHistory ? (
                    <div className="min-w-0">
                      {renderHistoryHeader(detailRenderSession)}
                      <VirtualizedList
                        ref={historyVirtualListRef}
                        key={detailRenderSession.id}
                        items={filteredMessages}
                        scrollContainerRef={detailScrollAreaRef}
                        viewportKey={scrollStateKey}
                        estimateItemHeight={HISTORY_DETAIL_VIRTUAL_ESTIMATED_HEIGHT}
                        getEstimatedItemHeight={estimateHistoryMessageHeight}
                        overscan={HISTORY_DETAIL_VIRTUAL_OVERSCAN}
                        getItemKey={getHistoryMessageViewKey}
                        renderItem={(view) => useIndexedHistory ? <IndexedHistoryRow view={view as any} onReady={handleIndexedBodyReady} onRetry={indexedSource.retry} render={(fullView) => <HistoryMessageCard view={fullView} options={detailRenderOptions} />} /> : <HistoryMessageCard view={view} options={detailRenderOptions} />}
                      />
                    </div>
                  ) : renderHistoryBlocks(detailRenderSession, filteredMessages, detailRenderOptions)
                ) : null}
                {loaded && skipped > 0 && <div className="text-xs text-[var(--cf-text-secondary)] font-apple-regular">{t('history:skippedLines', { count: skipped })}</div>}
              </div>
            )
          ) : (
            <div className="p-4 text-sm text-[var(--cf-text-secondary)] font-apple-regular">{t('history:selectRightToView')}</div>
          )}
        </ScrollArea>
        </IndexedHistoryBodyProvider>
        </HistoryDiffStateProvider>

        <div className="absolute inset-y-0 right-0 z-30 flex flex-col justify-between py-2 px-1 opacity-0 transition-opacity duration-300 group-hover/history-detail:opacity-100 pointer-events-none">
          <button
            type="button"
            className="pointer-events-auto flex h-7 w-7 items-center justify-center rounded-full text-slate-500/40 transition-all hover:bg-slate-500/10 hover:text-slate-600 dark:text-slate-400/30 dark:hover:bg-white/5 dark:hover:text-slate-300"
            title={historyScrollToTopTitle}
            onClick={(e) => {
              e.stopPropagation();
              scrollHistoryDetailToTop();
            }}
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="pointer-events-auto flex h-7 w-7 items-center justify-center rounded-full text-slate-500/40 transition-all hover:bg-slate-500/10 hover:text-slate-600 dark:text-slate-400/30 dark:hover:bg-white/5 dark:hover:text-slate-300"
            title={historyScrollToBottomTitle}
            onClick={(e) => {
              e.stopPropagation();
              scrollHistoryDetailToBottom();
            }}
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      </div>
      </div>
    </>
  );
}

function OpenProjectDialog({ onAdd }: { onAdd: (name: string, winPath: string) => void }) {
  const { t } = useTranslation(['common']);
  // 现在"新建"改为"打开项目"：弹出系统选择目录对话，选中后加入项目并打开控制台
  const [loading, setLoading] = useState(false);
  return (
    <Button
      size="sm"
      variant="secondary"
      onClick={async () => {
        try {
          setLoading(true);
          const res: any = await (window.host.utils as any).chooseFolder();
          if (!(res && res.ok && res.path)) { setLoading(false); return; }
          const winPath = String(res.path || '').trim();
          if (!winPath) { setLoading(false); return; }
          // 调用主进程保存项目记录
          const added: any = await window.host.projects.add({ winPath });
          if (added && added.ok && added.project) {
            const name = added.project.name || (winPath.split(/[/\\]/).pop() || winPath);
            onAdd(name, added.project.winPath || winPath);
          } else if (added && added.project) {
            const name = added.project.name || (winPath.split(/[/\\]/).pop() || winPath);
            onAdd(name, added.project.winPath || winPath);
          }
        } catch (e) {
          console.warn('open project failed', e);
        } finally { setLoading(false); }
      }}
    >
      <Plus className="mr-2 h-4 w-4" /> {t('common:open')}
    </Button>
  );
}
