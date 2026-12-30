// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { app, BrowserWindow, ipcMain, dialog, clipboard, shell, Menu, screen, session, nativeTheme, nativeImage, powerMonitor } from 'electron';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { listInputSkills, listInputWindows, pickInputWindow } from "./inputTools";
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { ProxyAgent, setGlobalDispatcher, Agent } from 'undici';
import { PTYManager, appendWslEnv, setTermDebug } from "./pty";
import { stripTerminalProxyEnvironment } from "./proxyEnvironment";
import { readWindowsDesktopVersion } from "./windowsDesktopVersion";
import { TerminalClipboardPasteManager } from "./terminalClipboardPaste";
import { readWindowsClipboardFiles } from "./clipboardFiles";
import { ScheduledMessageQueue } from "./scheduledMessages";
import { ControlBridge } from "./aiControl/bridge";
import { withControlHint } from "./aiControl/hint";
import { canHintCodex } from "./aiControl/codex";
import opentype from 'opentype.js';
import iconv from 'iconv-lite';
import projects, { IMPLEMENTATION_NAME as PROJECTS_IMPL } from "./projects/index";
import type { Project } from "./projects.fast";
import history, { purgeHistoryCacheIfOutdated } from "./history";
import { HistoryDetailService, readHistoryDetailPreview } from "./history-detail/service";
import { cleanHistoryMarkdownCopies, openHistoryMarkdown } from "./history-detail/open-markdown";
import { isHistoryLookupPath } from "./history-detail/contracts";
import { resolveHistoryRelativePaths } from "./history-detail/relative-paths";
import { revertHistoryTurnDiff } from "./history/revertTurnDiff";
import { ensureHistoryIndexLoaded, startHistoryIndexer, refreshStartedWslHistory, getIndexedSummaries, getIndexedHistoryBodyRevision, getIndexedDisplaySummary, updateIndexedAgentTitle, getIndexedCodexSessionRecords, getIndexedRelationRecords, buildIndexedRelationDeletePlan, verifyIndexedRelationFiles, collectIndexedOrphanedAgents, getIndexedDetails, getLastIndexerRoots, getLastIndexerRootsByProvider, stopHistoryIndexer, cacheDetails, getCachedDetails, removeFromIndexMany, isCodexRelationIndexReady, observeHistoryFile } from "./indexer";
import { scanEmptyHistorySessions, stopEmptyHistoryScan } from "./historyEmptySessions";
import { selectCurrentHistorySummaries } from "./codexRollout";
import { findClaudeAgentParentFile, geminiAgentParent, historyPageParents, linkAgentSessions } from "./agentSessions/shared/relations";
import { isHistoryInitialSweepComplete, pauseHistoryReconciler } from "./historyReconciler";
import { findIndexedHistoryRecoveryTarget, requestHistoryListRecovery, type HistoryListRecoveryHint } from "./historyListRecovery";
import { readHistoryTurnInput } from "./historyTurnInput";
import { SessionOwnership } from "./sessionOwnership";
import { sessionEvents } from "./sessionEvents";
import { getSessionsRootsFastAsync } from "./wsl";
import { getDefaultEngineRoot, getGlobalRuleFilePath, isRuleProvider, normalizeEngineRootPaths } from "./providers/engineRules";
import { isWslSharePath, shouldDiscoverWslRoots } from "./wslAccessPolicy";
import { getClaudeRootCandidatesFastAsync, discoverClaudeSessionFiles } from "./agentSessions/claude/discovery";
import { getGeminiRootCandidatesFastAsync, discoverGeminiSessionFiles } from "./agentSessions/gemini/discovery";
import { getAntigravityRootCandidatesFastAsync, getAntigravityHistoryRootCandidatesAsync, discoverAntigravitySessionFiles, isAntigravityHistoryPathKey } from "./agentSessions/antigravity/discovery";
import { getGrokRootCandidatesFastAsync, discoverGrokSessionFiles } from "./agentSessions/grok/discovery";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { parseGeminiSessionFile, extractGeminiProjectHashFromPath, deriveGeminiProjectHashCandidatesFromPath } from "./agentSessions/gemini/parser";
import { parseAntigravitySessionFile } from "./agentSessions/antigravity/parser";
import { readAntigravityIndexedDate, resolveAntigravityAnchor } from "./agentSessions/antigravity/transcript";
import { deleteAntigravityConversation } from "./antigravity/deleteConversation";
import { parseGrokSessionFile, readGrokSummaryDate } from "./agentSessions/grok/parser";
import { isEmptyHistoryTarget } from "./historyEmptyCheck";
import { readAgentSessionTitles } from "./agentSessions/titles";
import { historyCustomTitleKey, historySessionLabel } from "./agentSessions/shared/sessionLabel";
import { createHistoryCustomTitleStore, HISTORY_CUSTOM_TITLES_FILE } from "./historyCustomTitles";
import { normalizeDirKeyScopeValue } from "./agentSessions/shared/path";
import { expandHistoryDeleteCandidates } from "./historyDelete";
import {
  cleanupDetachedHistoryPath,
  detachHistoryPath,
  readHistoryDeleteQueue,
  type HistoryDeleteTarget,
} from "./historyFastDelete";
import { createHistoryScopeMatcher } from "./historyScope";
import { isCodexHistoryFile, resolveCodexHistoryFileSync, plainCodexHistoryPath } from "./codexHistoryStorage";
import { parseCodexRolloutFileName } from "./codexRollout";
import { createHistoryFavoriteMatcher, listHistoryFavorites, setHistoryFavorite } from "./historyFavorites";
import { HISTORY_SESSION_SEARCH_LIMIT, matchesHistorySessionSummary } from "./agentSessions/shared/sessionSearch";
import { compareHistoryPageCursors, findHistoryPageStart, getHistoryPageCursor, type HistoryPageCursor } from "./agentSessions/shared/sessionPagination";
import { searchHistoryBodies, stopHistoryBodySearch, type SessionSearchSource } from "./historySessionSearch";
import { HistoryBodyIndexer } from "./historyBodyIndexer";
import { canReconcileHistoryPath, setHistoryBodyIndexListener } from "./indexer";
import { safeWindowSend } from "./ipcSafe";
import {
  buildCodexRelationDeletePlan,
  codexSessionPathKey,
  collectCodexSessionRecords,
  collectWslCodexDeletionRecords,
  findCodexExternalReferenceIds,
  selectCodexRelationDeleteItems,
  verifyCodexRelationPlanFiles,
  verifyCodexSessionFiles,
  type CodexSessionRelationship,
} from "./codexSessionRelations";
import { perfLogger } from "./log";
import { registerUpdateIPC } from "./update/updater";
import { startupUpdate } from "./update/startup";
import { detectEdition } from "./update/transfer";
import settings, { ensureSettingsAutodetect, ensureFirstRunTerminalSelection, hasSavedRuntimeEnvSelection, type ThemeSetting as SettingsThemeSetting, type AppSettings } from "./settings";
import { getOnboardingState, updateOnboardingState, type OnboardingState } from "./onboarding";
import { openAdminExternal } from "./adminTerminal";
import { geminiPowerShellCommand, normalizeTerminal, quoteWindowsNativeArgument, resolveWindowsShell, detectPwshExecutable, type TerminalMode } from "./shells";
import { checkRuntimeCli, extractRuntimeCliName, resolveVisibleRuntimeEnv, type ResolvedRuntimeEnv } from "./runtimeEnv";
import { isBuiltInAgentProviderId } from "./providers/ids";
import { createClaudeModelSession } from "./claude/modelReceipt";
import { createGrokModelSession } from "./grok/modelReceipt";
import { createCodexModelReader } from "./codex/modelReceipt";
import { clearModelCatalogs, listModels } from "./providers/modelDiscovery";
import type { ModelListRequest, ModelListResult } from "./providers/modelCatalog";
import { resolveActiveProviderId, resolveProviderRuntimeEnvFromSettings, resolveProviderStartupCmdFromSettings, type ProviderRuntimeEnv } from "./providers/runtime";
import { inspectOfficialLogin, isUsageAuthProvider, usesProviderApiKey } from "./providers/usageAuth";
import { isUsageRuntimeCurrent, readSubscriptionUsage, resolveUsageRuntime, usageHistory } from "./providers/usageHistory";
import { grokAccounts, type GrokLogin } from "./grok/accounts";
import { getCodexAuthBackupUsageAsync, getCodexLoginSignature, readCodexLoginForChange } from "./codex/authBackups";
import { codexLoginSource, createIsolatedCodexLogin, type CodexLoginSource } from "./codex/isolatedLogin";
import { inspectInstall, installEngine } from "./providers/install";
import i18n from "./i18n";
import wsl from "./wsl";
import fileIndex from "./fileIndex";
import images from "./images";
import { checkImage, registerCapture } from "./feedback/client";
import { desktopHelper, setDesktopHistory } from "./desktop";
import { cleanupPreviousImages } from "./draftImages";
import { historyImageTransport, isHistoryImageReference } from "./history-image-transport";
import { normalizePathOpenCandidate } from "./pathOpen";
import { installInputContextMenu } from "./contextMenu";
import { installRendererResponseSecurityHeaders } from "./security/rendererHeaders";
import { getQuitConfirmDialogTextForLocale } from "./locales/quitConfirm";
import { registerQuitConfirmIPC, requestQuitConfirmFromRenderer } from "./quitConfirmBridge";
import { CodexBridge, type CodexAccountInfo } from "./codex/bridge";
import type { CodexActionRuntime, CodexRuntime as CodexBridgeDescriptor } from "./codex/authPath";
import { accountId } from "./providers/accountStore";
import { applyCodexAuthBackupAsync, beforeCodexLoginAsync, deleteCodexAuthBackupAsync, isSafeAuthBackupId, listCodexAuthBackupsAsync, preserveCodexAuthBeforeSwitchAsync, readCodexAuthBackupMetaAsync, resolveCodexAccountSignature, resolveCodexAuthJsonPathAsync, upsertCodexAuthBackupAsync, type CodexBeforeLoginRequest, type CodexSwitchRequest } from "./codex/authBackups";
import { codexLegacyNotifyEnvironment, ensureAllCodexNotifications, ensureStartedWslCodexNotifications, probeCodexTranscriptJump } from "./codex/config";
import { startCodexNotificationBridge, stopCodexNotificationBridge } from "./codex/notifications";
import { createWslExternalConsole } from "./wslExternalConsole";
import type { CodexStateCleanupResult } from "./codexStateCleanup";
import type { CleanupWorkerTask } from "./codexStateCleanupWorker";
import { ensureAllClaudeNotifications, startClaudeNotificationBridge, stopClaudeNotificationBridge } from "./claude/notifications";
import { getClaudeUsageSnapshotAsync } from "./claude/usage";
import { prepareClaudeLaunch, restoreClaudeProxyEnvironment } from "./claude/launch";
import { clearCodexUltrafastCatalogCache, getCodexLaunchCatalog, prepareCodexUltrafastStartupCommand, refreshDueUltrafastCatalogs, warmCodexUltrafastCatalog } from "./codex/ultrafastCatalog";
import { createClaudeUpdateScheduler, getClaudeUpdateRuntimeKey, runClaudeUpdate } from "./claude/update";
import { inspectWindowsDirectoryUseAsync, refreshWindowsEnvironment } from "./windowsPathEnvironment";
import { ensureAllGeminiNotifications, startGeminiNotificationBridge, stopGeminiNotificationBridge } from "./gemini/notifications";
import { ensureAllAntigravityNotifications, startAntigravityNotificationBridge, stopAntigravityNotificationBridge } from "./antigravity/notifications";
import { ensureAllGrokNotifications, startGrokNotificationBridge, stopGrokNotificationBridge } from "./grok/notifications";
import { getAntigravityUsageSnapshotAsync } from "./antigravity/usage";
import { prepareAntigravityKeyDirectory, type AgyProfile } from "./antigravity/keyDirectory";
import {
  applyAntigravityKeyToLaunch,
  listAntigravityKeyProfiles,
  removeAntigravityKeyProfile,
  saveAntigravityKeyProfile,
  setActiveAntigravityKeyProfile,
  type AntigravityKeyProfilesState,
} from "./antigravity/keyProfiles";
import { preparePromptEditor, type PromptEditor, type DraftRequest } from "./promptEditor";
import geminiWslEditor from "./gemini/wslEditor";
import { resolveGeminiExternalEditorShortcut } from "./gemini/version";
import { getGeminiQuotaSnapshotAsync } from "./gemini/usage";
import storage from "./storage";
import { registerNotificationIPC, unregisterNotificationIPC } from "./notifications";
import { loginItems } from "./loginItems";
import { createTray } from "./tray";
import { recordingTray, closePlan, recordingStep } from "./trayRecording";
import { trayLabels } from "./trayLabels";
import { mergeCapture } from "./captureSettings";
import { traySettings, type TrayHistoryScope, type QuitOptions, type QuitChoice, type TrayTask } from "./trayState";
import { matchesTask, readTasks, taskCounts } from "./trayTasks";
import { parseProfileFromArgv, applyInstanceProfile, normalizeProfileId, resolveProfileUserDataDir } from "./instance";
import { getBaseUserDataDir, getFeatureFlags, updateFeatureFlags } from "./featureFlags";
import { readDebugConfig, getDebugConfig, onDebugChanged, watchDebugConfig, updateDebugConfig, resetDebugConfig, unwatchDebugConfig } from "./debugConfig";
import { getGitDirInfoBatchAsync, invalidateGitDirInfoCache } from "./git/status";
import * as repoWatch from "./git/repoWatch";
import { initGitRepositoryAsync } from "./git/repoInit";
import { activateWindowPreservingState } from "./windowActivation";
import { installWindowInputFocusRecovery, recoverWindowInputFocus } from "./windowInputFocus";
import { dispatchGitFeatureAction, gitFeatureRequestKey } from "./git/featureService";
import { installMainEventLoopDiagnostics, installMainIpcTimingDiagnostics } from "./runtimeDiagnostics";
import { autoCommitWorktreeIfDirtyAsync, createWorktreesAsync, listLocalBranchesAsync, recycleWorktreeAsync, removeWorktreeAsync } from "./git/worktreeOps";
import { releaseTerminalAccess, reserveTerminalOpen, reserveWorktreeChange } from "./git/worktreeAccess";
import { applyWorktreePostSetupAsync, normalizeWorktreePostSetupConfig } from "./git/worktreePostSetup";
import { isWorktreeAlignedToMainAsync, resetWorktreeAsync } from "./git/worktreeReset";
import { resolveWorktreeForkPointAsync, searchForkPointCommitsAsync, validateForkPointRefAsync } from "./git/worktreeForkPoint";
import { WorktreeCreateTaskManager } from "./git/worktreeCreateTasks";
import { WorktreeRecycleTaskManager } from "./git/worktreeRecycleTasks";
import { loadDirTreeStore, saveDirTreeStore } from "./stores/dirTreeStore";
import { getDirBuildRunConfig, setDirBuildRunConfig, type BuildRunGuard } from "./stores/buildRunStore";
import { getWorktreeMeta } from "./stores/worktreeMetaStore";
import { buildRiderExecutableCandidates, parseRiderRegistryInstallLocations } from "./riderPaths";
import {
  findProjectPreferredIdeForTargetPath,
  getProjectPreferredIde,
  setProjectPreferredIde,
} from "./stores/projectIdeStore";
import { normalizeBuiltinIdeId, normalizeProjectIdePreference, type BuiltinIdeId, type ProjectIdePreference } from "./editorPreferences";
import { createEditorResolver, editorArgs, editorCandidates, firstEditorPath, isFile, registeredEditorPaths, selectEditor } from "./editorLauncher";

// 使用 CommonJS 编译输出时，运行时环境会提供 `__dirname`，直接使用即可

let codexStateRepairStarted = false;
let codexStateCleanupWorkerChain: Promise<void> = Promise.resolve();
let historyDeleteCleanupChain: Promise<void> = Promise.resolve();
let historyDeleteMetadataChain: Promise<void> = Promise.resolve();

try { installMainIpcTimingDiagnostics(); } catch {}

/**
 * 汇总 Codex sqlite 清理结果，便于主进程日志快速定位问题。
 */
function summarizeCodexStateCleanup(result: CodexStateCleanupResult): string {
  return [
    `ok=${result.ok}`,
    `sqlite=${result.sqliteAvailable}`,
    `dbs=${result.scannedDbPaths.length}`,
    `threads=${result.deletedThreadRows}`,
    `aux=${result.deletedAuxRows}`,
    `stale=${result.repairedStaleRows}`,
    `errors=${result.errors.length}`,
  ].join(" ");
}

/**
 * 记录 Codex sqlite 清理结果；成功且无变更时保持安静。
 */
function logCodexStateCleanupResult(reason: string, result: CodexStateCleanupResult): void {
  const changed = result.deletedThreadRows > 0 || result.deletedAuxRows > 0 || result.repairedStaleRows > 0;
  if (changed || !result.ok) {
    try { perfLogger.log(`[CODEX_STATE_CLEANUP] ${reason} ${summarizeCodexStateCleanup(result)}`); } catch {}
  }
  if (result.errors.length > 0) {
    try { console.warn(`codex state cleanup ${reason} had errors`, result.errors.slice(0, 5)); } catch {}
  }
}

/**
 * 使用 worker thread 执行 Codex sqlite 清理，避免 better-sqlite3 同步调用阻塞 Electron 主事件循环。
 */
function runCodexStateCleanupWorker(
  task: CleanupWorkerTask,
  timeoutMs = 60_000,
): Promise<CodexStateCleanupResult> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let worker: Worker | null = null;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      try { clearTimeout(timer); } catch {}
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => {
        try { worker?.terminate().catch(() => {}); } catch {}
        reject(new Error(`Codex sqlite cleanup worker timeout after ${timeoutMs}ms`));
      });
    }, Math.max(5000, timeoutMs));
    try { (timer as any).unref?.(); } catch {}

    try {
      worker = new Worker(path.join(__dirname, "codexStateCleanupWorker.js"), {
        workerData: task,
      });
      worker.on("message", (message: any) => {
        finish(() => {
          if (message?.ok && message.result) {
            resolve(message.result as CodexStateCleanupResult);
            return;
          }
          reject(new Error(String(message?.error || "Codex sqlite cleanup worker failed")));
        });
      });
      worker.on("error", (error) => {
        finish(() => reject(error));
      });
      worker.on("exit", (code) => {
        if (settled) return;
        finish(() => reject(new Error(`Codex sqlite cleanup worker exited with code ${code}`)));
      });
    } catch (error) {
      finish(() => reject(error as Error));
    }
  });
}

/**
 * 串行执行 Codex sqlite 清理 worker，避免多个 worker 同时争用同一批 sqlite DB。
 */
async function enqueueCodexStateCleanupWorker(
  task: CleanupWorkerTask,
): Promise<CodexStateCleanupResult> {
  let resolveTask: (value: CodexStateCleanupResult) => void;
  let rejectTask: (reason?: unknown) => void;
  const promise = new Promise<CodexStateCleanupResult>((resolve, reject) => {
    resolveTask = resolve;
    rejectTask = reject;
  });
  codexStateCleanupWorkerChain = codexStateCleanupWorkerChain
    .catch(() => {})
    .then(async () => {
      try {
        const result = await runCodexStateCleanupWorker(task);
        resolveTask(result);
      } catch (error) {
        rejectTask(error);
      }
    });
  return promise;
}

/**
 * 安全清理本次已删除历史路径对应的 Codex sqlite 状态。
 */
async function cleanupCodexStateForDeletedPathsSafely(filePaths: string[], reason: string): Promise<void> {
  const paths = Array.from(new Set(filePaths.filter((item) => typeof item === "string" && item.trim())));
  if (paths.length === 0) return;
  try {
    const result = await enqueueCodexStateCleanupWorker({ kind: "cleanupDeleted", filePaths: paths });
    logCodexStateCleanupResult(reason, result);
  } catch (error) {
    try { console.warn(`codex state cleanup ${reason} failed`, error); } catch {}
  }
}

/**
 * 启动一次独立的 Codex sqlite 残留修复任务，避免要求用户手动跑 SQL。
 */
function startCodexStateRepairOnce(reason: string): void {
  if (codexStateRepairStarted) return;
  codexStateRepairStarted = true;
  const timer = setTimeout(() => {
    void enqueueCodexStateCleanupWorker({ kind: "repairMissing", includeWsl: shouldDiscoverWslRoots(settings.getSettings()) })
      .then((result) => logCodexStateCleanupResult(reason, result))
      .catch((error) => {
        try { console.warn(`codex state repair ${reason} failed`, error); } catch {}
      });
  }, 10_000);
  try { (timer as any).unref?.(); } catch {}
}

/**
 * 中文说明：本次主进程启动的唯一标识，用于让渲染层区分：
 * - 同一主进程生命周期内的渲染 reload/HMR（PTY 仍存活，可安全恢复 tabId->ptyId 绑定）
 * - 应用重启（PTY 已销毁，若继续恢复会导致“残留无效控制台”）
 *
 * 每次主进程独立生成，随窗口参数传递，避免重启或子进程继承旧值。
 */
const CODEXFLOW_APP_BOOT_ID = randomUUID();

let mainWindow: BrowserWindow | null = null;
let DIAG = false;
let quitConfirmed = false;
let systemEnding = false;
let hiddenToTray = false, pendingManualOpen = false;
let systemTray: ReturnType<typeof createTray> | undefined;
let updateLifecycle: ReturnType<typeof registerUpdateIPC> | undefined;
let gpuFallbackActive = false;

type SettingsMaintenanceRequest = {
  configureProxy: boolean;
  notifications: boolean;
  restartIndexer: boolean;
  refreshCodexAccount: boolean;
};

let pendingSettingsMaintenance: SettingsMaintenanceRequest | null = null;
let settingsMaintenanceTimer: NodeJS.Timeout | null = null;
let settingsMaintenanceRunning = false;
let settingsMaintenanceStopping = false;
const MAIN_APP_WINDOW_ID = "main";
const appWindowMetaByWindow = new WeakMap<BrowserWindow, { windowId: string; windowMode: AppWindowMode }>();
const rendererRecoveryClosingWindows = new WeakSet<BrowserWindow>();
let rendererRecoveryRecreateDepth = 0;

type AppWindowMode = "main" | "detached-tab";

type TabDragPreviewWindowPayload = {
  tabId?: string;
  tabName?: string;
  providerIconSrc?: string;
  isGitTab?: boolean;
  detachCandidate?: boolean;
};

type TabDragPreviewWindowEntry = {
  windowId: string;
  ownerWindowId: string;
  win: BrowserWindow;
  payload: TabDragPreviewWindowPayload;
  loaded: boolean;
  cursorTimer: ReturnType<typeof setInterval> | null;
  lastBounds: Electron.Rectangle | null;
};

type GitWorkbenchSnapshotEntry = {
  key: string;
  tabId: string;
  repoRoot: string;
  snapshot: any;
  updatedAt: number;
  lastAccessedAt: number;
};

type RendererRecoveryReason = "render-process-gone" | "did-fail-load" | "unresponsive-timeout" | "gpu-process-gone";
type RendererRecoveryAction = "reload" | "recreate";
type RendererRecoveryState = {
  attempts: number[];
  unresponsiveTimer: ReturnType<typeof setTimeout> | null;
  cancelReload: (() => void) | null;
};
type MainTaskPriority = "ui" | "git-read" | "git-write" | "background";

const TAB_DRAG_PREVIEW_MIN_WIDTH = 144;
const TAB_DRAG_PREVIEW_MAX_WIDTH = 228;
const TAB_DRAG_PREVIEW_HEIGHT = 36;
const TAB_DRAG_PREVIEW_CURSOR_OFFSET_X = 12;
const TAB_DRAG_PREVIEW_CURSOR_OFFSET_Y = 10;
const GIT_WORKBENCH_SNAPSHOT_MAX_ENTRIES = 3;
const GIT_WORKBENCH_SNAPSHOT_IDLE_TTL_MS = 2 * 60 * 60 * 1000;
const GIT_WORKBENCH_SNAPSHOT_TRIM_INTERVAL_MS = 5 * 60 * 1000;
const GIT_WORKBENCH_SNAPSHOT_DELETE_TOMBSTONE_MS = 30 * 1000;
const GIT_FEATURE_READ_CONCURRENCY = 3;
const GIT_FEATURE_READ_QUEUE_LIMIT = 24;
const GIT_FEATURE_READ_QUEUE_TIMEOUT_MS = 15_000;
const tabDragPreviewWindowsById = new Map<string, TabDragPreviewWindowEntry>();
const tabDragPreviewWindowIdByOwner = new Map<string, string>();
const gitWorkbenchSnapshotsByKey = new Map<string, GitWorkbenchSnapshotEntry>();
const gitWorkbenchSnapshotDeletedTabIds = new Map<string, number>();
const gitFeatureReadActions = new Set<string>([
  "branch.popup",
  "changes.conflictMerge.get",
  "changes.conflictResolver.get",
  "changes.ignoreTargets",
  "console.get",
  "diff.get",
  "diff.openPath",
  "diff.patch",
  "log.availability",
  "log.details",
  "log.details.availability",
  "log.get",
  "log.messageDraft",
  "log.rebasePlan.get",
  "log.resolveFileHistoryPath",
  "push.preview",
  "repo.detect",
  "shelf.list",
  "stash.list",
  "status.get",
  "status.getIgnored",
  "update.options.get",
  "update.resetPreview",
  "update.trackedBranchPreview",
  "worktree.list",
]);
let gitFeatureReadRunning = 0;
const gitFeatureReadQueue: Array<{
  action: string;
  requestKey: string;
  enqueuedAt: number;
  timeout: ReturnType<typeof setTimeout>;
  reject: (error: Error) => void;
  run: () => void;
}> = [];
let cachedAppBrandIconDataUrl: string | null | undefined;

/**
 * 判定 Git 动作所属任务优先级，用于把高频读取限制在后台队列里。
 */
function resolveGitFeatureTaskPriority(action: string): MainTaskPriority {
  // 拉取窗口只读选项和命令能力，不能排在首屏的状态、日志、分支查询后面。
  if (action === "pull.options.get") return "ui";
  return gitFeatureReadActions.has(action) ? "git-read" : "git-write";
}

/**
 * 调度排队中的 Git 读取任务，限制并发，避免快速切换页面时堆出大量 Git 子进程。
 */
function pumpGitFeatureReadQueue(): void {
  while (gitFeatureReadRunning < GIT_FEATURE_READ_CONCURRENCY && gitFeatureReadQueue.length > 0) {
    const item = gitFeatureReadQueue.shift();
    if (!item) continue;
    gitFeatureReadRunning += 1;
    item.run();
  }
}

/**
 * 取消尚未开始的 Git 读取任务，避免过期请求稍后才启动。
 */
function cancelQueuedGitFeatureReadRequest(requestKey: string, reason?: string): boolean {
  if (!requestKey) return false;
  const index = gitFeatureReadQueue.findIndex((item) => item.requestKey === requestKey);
  if (index < 0) return false;
  const [item] = gitFeatureReadQueue.splice(index, 1);
  if (!item) return false;
  try { clearTimeout(item.timeout); } catch {}
  item.reject(new Error(String(reason || "").trim() || "Git 读取请求已取消"));
  return true;
}

/**
 * 在主进程侧限制 Git 读取请求并发；写操作不排队，保证提交/推送等用户命令不被读任务拖住。
 */
async function runGitFeatureWithScheduler<T>(action: string, requestKey: string, task: () => Promise<T>): Promise<T> {
  if (resolveGitFeatureTaskPriority(action) !== "git-read")
    return await task();
  if (gitFeatureReadRunning < GIT_FEATURE_READ_CONCURRENCY) {
    gitFeatureReadRunning += 1;
    try {
      return await task();
    } finally {
      gitFeatureReadRunning = Math.max(0, gitFeatureReadRunning - 1);
      pumpGitFeatureReadQueue();
    }
  }
  if (gitFeatureReadQueue.length >= GIT_FEATURE_READ_QUEUE_LIMIT) {
    const dropped = gitFeatureReadQueue.shift();
    if (dropped) {
      try { clearTimeout(dropped.timeout); } catch {}
      dropped.reject(new Error("Git 读取请求已被更新的请求替换"));
    }
    logWhiteScreenDiagnostic(`[git.scheduler] drop stale read action=${clampLogValue(dropped?.action || "", 80)} queue=${gitFeatureReadQueue.length}`);
  }
  return await new Promise<T>((resolve, reject) => {
    let started = false;
    const timeout = setTimeout(() => {
      if (started) return;
      const index = gitFeatureReadQueue.findIndex((item) => item.run === run);
      if (index >= 0) gitFeatureReadQueue.splice(index, 1);
      reject(new Error("Git 读取请求排队超时，请稍后重试"));
    }, GIT_FEATURE_READ_QUEUE_TIMEOUT_MS);
    try { (timeout as any).unref?.(); } catch {}
    const run = () => {
      started = true;
      clearTimeout(timeout);
      void task()
        .then(resolve, reject)
        .finally(() => {
          gitFeatureReadRunning = Math.max(0, gitFeatureReadRunning - 1);
          pumpGitFeatureReadQueue();
        });
    };
    gitFeatureReadQueue.push({
      action,
      requestKey,
      enqueuedAt: Date.now(),
      timeout,
      reject,
      run,
    });
    pumpGitFeatureReadQueue();
  });
}

/**
 * 构造 Git 工作台热会话缓存键，按 tab 与仓库根隔离跨窗口快照。
 */
function buildGitWorkbenchSnapshotKey(tabId: string, repoRoot: string): string {
  const safeTabId = String(tabId || "").trim();
  const safeRepoRoot = String(repoRoot || "").trim().replace(/\\/g, "/").toLowerCase();
  if (!safeTabId || !safeRepoRoot) return "";
  return `${safeTabId}\n${safeRepoRoot}`;
}

/**
 * 清理过期或超出数量预算的 Git 工作台热会话快照。
 */
function trimGitWorkbenchSnapshots(now: number = Date.now()): void {
  for (const [tabId, deletedAt] of Array.from(gitWorkbenchSnapshotDeletedTabIds.entries())) {
    if (now - deletedAt > GIT_WORKBENCH_SNAPSHOT_DELETE_TOMBSTONE_MS)
      gitWorkbenchSnapshotDeletedTabIds.delete(tabId);
  }
  for (const [key, entry] of Array.from(gitWorkbenchSnapshotsByKey.entries())) {
    if (now - entry.lastAccessedAt > GIT_WORKBENCH_SNAPSHOT_IDLE_TTL_MS)
      gitWorkbenchSnapshotsByKey.delete(key);
  }
  const entries = Array.from(gitWorkbenchSnapshotsByKey.entries())
    .sort((a, b) => a[1].lastAccessedAt - b[1].lastAccessedAt);
  while (entries.length > GIT_WORKBENCH_SNAPSHOT_MAX_ENTRIES) {
    const [key] = entries.shift()!;
    gitWorkbenchSnapshotsByKey.delete(key);
  }
}

/**
 * 读取指定 Git 工作台热会话；repoRoot 未命中时回退到同 tabId 的最近快照，支撑拖出窗口首帧恢复。
 */
function resolveGitWorkbenchSnapshotEntry(tabId: string, repoRoot: string): GitWorkbenchSnapshotEntry | null {
  const safeTabId = String(tabId || "").trim();
  if (!safeTabId) return null;
  const key = buildGitWorkbenchSnapshotKey(safeTabId, repoRoot);
  if (key) {
    const entry = gitWorkbenchSnapshotsByKey.get(key);
    if (entry) return entry;
  }
  const candidates = Array.from(gitWorkbenchSnapshotsByKey.values())
    .filter((entry) => entry.tabId === safeTabId)
    .sort((a, b) => b.lastAccessedAt - a.lastAccessedAt);
  return candidates[0] || null;
}

const gitWorkbenchSnapshotTrimTimer = setInterval(() => {
  trimGitWorkbenchSnapshots();
}, GIT_WORKBENCH_SNAPSHOT_TRIM_INTERVAL_MS);
try { (gitWorkbenchSnapshotTrimTimer as any).unref?.(); } catch {}

type CreateWindowOptions = {
  restoreBounds?: Electron.Rectangle;
  startMaximized?: boolean;
  startFullScreen?: boolean;
  recoveryReason?: string;
  windowId?: string;
  windowMode?: AppWindowMode;
};

/**
 * 读取窗口元信息；未登记时回退为主窗口上下文。
 */
function getAppWindowMeta(win: BrowserWindow): { windowId: string; windowMode: AppWindowMode } {
  return appWindowMetaByWindow.get(win) || { windowId: MAIN_APP_WINDOW_ID, windowMode: "main" };
}

/**
 * 判断窗口是否正由渲染恢复流程关闭。
 */
function isRendererRecoveryClosingWindow(win: BrowserWindow): boolean {
  try { return rendererRecoveryClosingWindows.has(win); } catch { return false; }
}

/**
 * 判断当前是否处于渲染恢复的窗口重建阶段。
 */
function isRendererRecoveryRecreateInFlight(): boolean {
  return rendererRecoveryRecreateDepth > 0;
}

/**
 * 标记渲染恢复开始重建窗口。
 */
function beginRendererRecoveryWindowRecreate(win: BrowserWindow, reason: string): void {
  try { rendererRecoveryClosingWindows.add(win); } catch {}
  rendererRecoveryRecreateDepth += 1;
  logWhiteScreenDiagnostic(`[RECOVERY] recreate begin reason=${clampLogValue(reason, 160)}`);
}

/**
 * 标记渲染恢复窗口重建结束，并清理旧窗口的关闭标记。
 */
function finishRendererRecoveryWindowRecreate(win: BrowserWindow): void {
  try { rendererRecoveryClosingWindows.delete(win); } catch {}
  rendererRecoveryRecreateDepth = Math.max(0, rendererRecoveryRecreateDepth - 1);
  logWhiteScreenDiagnostic(`[RECOVERY] recreate end depth=${rendererRecoveryRecreateDepth}`);
}

/**
 * 向其余存活窗口广播“某窗口已关闭”，用于渲染层回收独立标签页。
 */
function broadcastWindowClosed(sourceWin: BrowserWindow, payload: { windowId: string; mode: AppWindowMode }): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win === sourceWin || win.isDestroyed()) continue;
      try { win.webContents.send("app:windowClosed", payload); } catch {}
    }
  } catch {}
}

/**
 * 向指定窗口同步当前窗口状态，供无边框窗口切换控制按钮图标。
 */
function sendWindowStateChanged(win: BrowserWindow): void {
  try {
    if (!win || win.isDestroyed()) return;
    win.webContents.send("app:windowStateChanged", { isMaximized: win.isMaximized() });
  } catch {}
}

/**
 * 将拖拽预览文本压缩到安全长度，避免异常 payload 撑大 IPC 与浮层渲染。
 */
function normalizeTabDragPreviewString(value: unknown, fallback: string, maxLength: number): string {
  const text = String(value ?? fallback ?? "").trim();
  const safe = text || fallback || "";
  return safe.length > maxLength ? safe.slice(0, maxLength) : safe;
}

/**
 * 归一化标签拖拽预览 payload；缺省字段沿用上一次状态。
 */
function normalizeTabDragPreviewPayload(input: unknown, fallback: TabDragPreviewWindowPayload = {}): TabDragPreviewWindowPayload {
  const obj = input && typeof input === "object" ? input as Record<string, unknown> : {};
  return {
    tabId: normalizeTabDragPreviewString(obj.tabId, fallback.tabId || "", 160),
    tabName: normalizeTabDragPreviewString(obj.tabName, fallback.tabName || "Tab", 160),
    providerIconSrc: normalizeTabDragPreviewString(obj.providerIconSrc, fallback.providerIconSrc || "", 65536),
    isGitTab: typeof obj.isGitTab === "boolean" ? obj.isGitTab : fallback.isGitTab === true,
    detachCandidate: typeof obj.detachCandidate === "boolean" ? obj.detachCandidate : fallback.detachCandidate === true,
  };
}

/**
 * 生成拖拽预览浮层的轻量 HTML，避免为一个小预览加载完整 React 应用。
 */
function buildTabDragPreviewHtml(): string {
  return [
    "<!doctype html>",
    "<html>",
    "<head>",
    "<meta charset='utf-8'>",
    "<meta name='viewport' content='width=device-width, initial-scale=1'>",
    "<style>",
    "html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;color-scheme:light dark;}",
    "body{font-family:'Segoe UI Variable','Segoe UI','Microsoft YaHei UI',sans-serif;user-select:none;-webkit-user-select:none;-webkit-font-smoothing:antialiased;}",
    ".card{position:absolute;inset:1px;display:flex;align-items:center;gap:6px;box-sizing:border-box;border-radius:999px;padding:0 9px;border:1px solid rgba(25,33,44,.12);background:rgba(255,255,255,.98);box-shadow:0 8px 16px rgba(15,23,42,.1);color:#1f2937;transform:scale(1);transition:transform 90ms ease,border-color 90ms ease,background 90ms ease,box-shadow 90ms ease;overflow:hidden;}",
    ".card[data-detach='true']{transform:scale(1.015);border-color:rgba(50,116,214,.38);box-shadow:0 10px 18px rgba(37,99,235,.12);}",
    ".icon{width:16px;height:16px;border-radius:999px;display:flex;align-items:center;justify-content:center;flex:0 0 auto;background:rgba(30,41,59,.06);color:#334155;font-size:8.5px;font-weight:700;letter-spacing:-.02em;overflow:hidden;}",
    ".icon img{width:12px;height:12px;object-fit:contain;display:block;}",
    ".title{min-width:0;flex:1 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;font-weight:600;line-height:1.1;letter-spacing:-.01em;}",
    "@media (prefers-color-scheme: dark){.card{border-color:rgba(255,255,255,.1);background:rgba(28,34,44,.97);box-shadow:0 10px 18px rgba(0,0,0,.26);color:#f3f6fb}.card[data-detach='true']{border-color:rgba(105,156,255,.48);box-shadow:0 10px 20px rgba(0,0,0,.34)}.icon{background:rgba(255,255,255,.08);color:#d8dee9}}",
    "</style>",
    "</head>",
    "<body>",
    "<div id='card' class='card' data-detach='false'>",
    "<div id='icon' class='icon'><span id='fallbackIcon'>&gt;</span><img id='providerIcon' alt='' hidden></div>",
    "<div id='title' class='title'>Tab</div>",
    "</div>",
    "<script>",
    "(() => {",
    "  const card = document.getElementById('card');",
    "  const title = document.getElementById('title');",
    "  const icon = document.getElementById('providerIcon');",
    "  const fallbackIcon = document.getElementById('fallbackIcon');",
    "  const normalizeText = (value, fallback) => {",
    "    const text = String(value || '').trim();",
    "    return text || fallback;",
    "  };",
    "  const showFallbackIcon = (text) => {",
    "    icon.hidden = true;",
    "    icon.removeAttribute('src');",
    "    fallbackIcon.hidden = false;",
    "    fallbackIcon.textContent = text;",
    "  };",
    "  const apply = (payload) => {",
    "    const next = payload || {};",
    "    title.textContent = normalizeText(next.tabName, 'Tab');",
    "    card.dataset.detach = next.detachCandidate ? 'true' : 'false';",
    "    const src = normalizeText(next.providerIconSrc, '');",
    "    if (next.isGitTab) {",
    "      showFallbackIcon('G');",
    "    } else if (src) {",
    "      fallbackIcon.hidden = true;",
    "      icon.hidden = false;",
    "      if (icon.getAttribute('src') !== src) icon.src = src;",
    "    } else {",
    "      showFallbackIcon('>');",
    "    }",
    "  };",
    "  icon.addEventListener('error', () => showFallbackIcon('>'));",
    "  window.host?.tabDragPreview?.onUpdate?.(apply);",
    "})();",
    "</script>",
    "</body>",
    "</html>",
  ].join("");
}

/**
 * 计算拖拽预览浮层窗口的屏幕边界，并约束在当前显示器工作区内。
 */
function resolveTabDragPreviewBounds(payload: TabDragPreviewWindowPayload = {}): Electron.Rectangle {
  const cursor = screen.getCursorScreenPoint();
  const rawX = cursor.x + TAB_DRAG_PREVIEW_CURSOR_OFFSET_X;
  const rawY = cursor.y + TAB_DRAG_PREVIEW_CURSOR_OFFSET_Y;
  const display = screen.getDisplayNearestPoint({ x: Math.round(rawX), y: Math.round(rawY) });
  const workArea = display.workArea;
  const margin = 6;
  const tabName = normalizeTabDragPreviewString(payload.tabName, "Tab", 160).trim() || "Tab";
  const visibleCharCount = Math.min(Array.from(tabName).length, 24);
  const textWidth = Math.max(56, Math.round(visibleCharCount * 7));
  const width = Math.max(TAB_DRAG_PREVIEW_MIN_WIDTH, Math.min(TAB_DRAG_PREVIEW_MAX_WIDTH, textWidth + 42));
  const minX = workArea.x + margin;
  const minY = workArea.y + margin;
  const maxX = Math.max(minX, workArea.x + workArea.width - width - margin);
  const maxY = Math.max(minY, workArea.y + workArea.height - TAB_DRAG_PREVIEW_HEIGHT - margin);
  return {
    x: Math.min(Math.max(Math.round(rawX), minX), maxX),
    y: Math.min(Math.max(Math.round(rawY), minY), maxY),
    width,
    height: TAB_DRAG_PREVIEW_HEIGHT,
  };
}

/**
 * 将最新状态推送给拖拽预览浮层页面。
 */
function sendTabDragPreviewPayload(entry: TabDragPreviewWindowEntry): void {
  if (!entry.loaded || entry.win.isDestroyed()) return;
  try { entry.win.webContents.send("app:tabDragPreviewUpdate", { windowId: entry.windowId, ...entry.payload }); } catch {}
}

/**
 * 根据系统光标位置更新预览浮层窗口位置；相同边界不重复调用原生窗口移动。
 */
function syncTabDragPreviewWindowBounds(entry: TabDragPreviewWindowEntry): void {
  if (entry.win.isDestroyed()) return;
  const bounds = resolveTabDragPreviewBounds(entry.payload);
  const prev = entry.lastBounds;
  if (prev && prev.x === bounds.x && prev.y === bounds.y && prev.width === bounds.width && prev.height === bounds.height)
    return;
  entry.lastBounds = bounds;
  try { entry.win.setBounds(bounds, false); } catch {}
}

/**
 * 清理拖拽预览浮层引用与轮询计时器。
 */
function disposeTabDragPreviewWindowEntry(entry: TabDragPreviewWindowEntry): void {
  if (entry.cursorTimer) {
    clearInterval(entry.cursorTimer);
    entry.cursorTimer = null;
  }
  if (tabDragPreviewWindowsById.get(entry.windowId) === entry)
    tabDragPreviewWindowsById.delete(entry.windowId);
  if (tabDragPreviewWindowIdByOwner.get(entry.ownerWindowId) === entry.windowId)
    tabDragPreviewWindowIdByOwner.delete(entry.ownerWindowId);
}

/**
 * 按预览窗口标识关闭桌面级拖拽预览浮层。
 */
function closeTabDragPreviewWindowById(windowId: string): boolean {
  const safeWindowId = String(windowId || "").trim();
  if (!safeWindowId) return false;
  const entry = tabDragPreviewWindowsById.get(safeWindowId);
  if (!entry) return false;
  disposeTabDragPreviewWindowEntry(entry);
  try {
    if (!entry.win.isDestroyed()) entry.win.close();
  } catch {}
  return true;
}

/**
 * 按源应用窗口关闭其当前拖拽预览浮层。
 */
function closeTabDragPreviewWindowByOwner(ownerWindowId: string): boolean {
  const safeOwnerWindowId = String(ownerWindowId || "").trim();
  if (!safeOwnerWindowId) return false;
  const windowId = tabDragPreviewWindowIdByOwner.get(safeOwnerWindowId);
  return windowId ? closeTabDragPreviewWindowById(windowId) : false;
}

/**
 * 更新预览浮层状态，并把内容变更同步到轻量页面。
 */
function updateTabDragPreviewWindowEntry(entry: TabDragPreviewWindowEntry, payload: unknown): void {
  entry.payload = normalizeTabDragPreviewPayload(payload, entry.payload);
  syncTabDragPreviewWindowBounds(entry);
  sendTabDragPreviewPayload(entry);
}

/**
 * 创建桌面级标签拖拽预览浮层；主进程轮询系统光标以保证窗口外仍能跟随。
 */
function createTabDragPreviewWindow(ownerWindow: BrowserWindow | null, ownerWindowId: string, payload: unknown): { ok: true; windowId: string } {
  const safeOwnerWindowId = String(ownerWindowId || "").trim() || MAIN_APP_WINDOW_ID;
  closeTabDragPreviewWindowByOwner(safeOwnerWindowId);

  const windowId = `tab-drag-preview-${safeOwnerWindowId.replace(/[^a-zA-Z0-9_-]+/g, "-")}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const initialPayload = normalizeTabDragPreviewPayload(payload);
  const initialBounds = resolveTabDragPreviewBounds(initialPayload);
  const parentWindow = ownerWindow && !ownerWindow.isDestroyed() ? ownerWindow : undefined;
  const win = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    show: false,
    hasShadow: false,
    parent: parentWindow,
    backgroundColor: "#00000000",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
      backgroundThrottling: false,
      devTools: false,
    },
  });
  const entry: TabDragPreviewWindowEntry = {
    windowId,
    ownerWindowId: safeOwnerWindowId,
    win,
    payload: initialPayload,
    loaded: false,
    cursorTimer: null,
    lastBounds: initialBounds,
  };
  tabDragPreviewWindowsById.set(windowId, entry);
  tabDragPreviewWindowIdByOwner.set(safeOwnerWindowId, windowId);

  try { win.setIgnoreMouseEvents(true, { forward: true }); } catch {}
  try { win.setAlwaysOnTop(true); } catch {}
  win.on("closed", () => disposeTabDragPreviewWindowEntry(entry));
  if (parentWindow) {
    parentWindow.once("closed", () => {
      closeTabDragPreviewWindowById(windowId);
    });
  }
  win.webContents.once("did-finish-load", () => {
    entry.loaded = true;
    syncTabDragPreviewWindowBounds(entry);
    sendTabDragPreviewPayload(entry);
    try { win.showInactive(); } catch { try { win.show(); } catch {} }
  });
  entry.cursorTimer = setInterval(() => {
    if (win.isDestroyed()) {
      disposeTabDragPreviewWindowEntry(entry);
      return;
    }
    syncTabDragPreviewWindowBounds(entry);
  }, 16);
  try { (entry.cursorTimer as any).unref?.(); } catch {}

  const html = buildTabDragPreviewHtml();
  void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {
    closeTabDragPreviewWindowById(windowId);
  });
  return { ok: true, windowId };
}

type GpuRecoverySnapshot = {
  lastCrashAt: number;
  crashCount: number;
  disableUntil: number;
};

const RENDERER_RECOVERY_WINDOW_MS = 120_000;
const RENDERER_RECOVERY_MAX_RELOADS = 2;
const RENDERER_UNRESPONSIVE_TIMEOUT_MS = 7_000;
const RENDERER_RECOVERY_IN_FLIGHT_TIMEOUT_MS = 15_000;
const RENDERER_LIGHT_MODE_DURATION_MS = 60_000;

const GPU_RECOVERY_FILE = "gpu-recovery.json";
const GPU_RECOVERY_WINDOW_MS = 30 * 60_000;
const GPU_RECOVERY_FORCE_DISABLE_MS = 24 * 60 * 60_000;
const GPU_RECOVERY_TRIGGER_COUNT = 2;
function applyDebugGlobalsFromConfig(): void {
  try {
    const cfg = getDebugConfig();
    DIAG = !!(cfg?.global?.diagLog);
  } catch { DIAG = false; }
}

/**
 * 中文说明：裁剪日志字段长度，避免路径/命令过长导致 perf.log 难以阅读。
 */
function clampLogValue(value: unknown, maxLen = 260): string {
  const text = String(value ?? "");
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 3))}...`;
}

/**
 * 中文说明：判断是否启用“白屏/强制刷新/渲染恢复”诊断日志。
 * 该开关默认开启，避免用户遇到白屏时无日志可查。
 */
function isWhiteScreenLogEnabled(): boolean {
  try { return getDebugConfig()?.global?.whiteScreenLog !== false; } catch { return true; }
}

/**
 * 中文说明：写入白屏相关关键诊断日志。
 * - 不受 `global.diagLog` 影响；
 * - 仅在 `global.whiteScreenLog !== false` 时记录。
 */
function logWhiteScreenDiagnostic(message: string): void {
  if (!isWhiteScreenLogEnabled()) return;
  try { perfLogger.logAlways(message); } catch {}
}

/**
 * 中文说明：写入 IDE 打开链路诊断日志。
 * - 默认关闭；仅在 debug.config.jsonc 开启 global.diagLog 时记录。
 */
function logIdeOpenTrace(message: string): void {
  if (!DIAG) return;
  const line = `[ide.open] ${String(message || "")}`;
  try { perfLogger.log(line); } catch {}
}

const RIDER_EXECUTABLE_PATHS_CACHE_TTL_MS = 60_000;
let riderExecutablePathsCache: { paths: string[]; expiresAt: number } | null = null;
let riderExecutablePathsPromise: Promise<string[]> | null = null;

type RuntimeEnvRepairEntry = {
  providerId?: string;
  scope: "legacy" | "provider";
  from: { terminal: TerminalMode; distro: string };
  to: { terminal: TerminalMode; distro: string };
  reason?: string;
};

const APP_USER_MODEL_ID = 'com.codexflow.app';
const DEV_APP_USER_MODEL_ID = 'com.codexflow.app.dev';
const PROTOCOL_SCHEME = 'codexflow';
// 从另一个实例的子进程打开应用时，不让旧授权流入无关终端。
if (process.env.CF_LINK?.slice(64).includes("cf-")) {
  delete process.env.CF_LINK;
  delete process.env.CFCTL;
}
/** 在发送时定位当前持有页面，不保留已关闭的窗口对象。 */
function terminalWindow(tab: string, turn?: number) {
  const id = ownership.owner(tab);
  const win = BrowserWindow.getAllWindows().find(win => !win.isDestroyed() && win.webContents.id === id);
  const row = win && ownership.tasks().find(task => task.tab === tab);
  if (!win || !row || turn !== undefined && row.turn !== turn) return null;
  return win;
}
/** 只接受索引里的会话，不从通知协议读取文件路径。 */
async function openNotificationHistory(provider: string, session: string) {
  try {
    await ensureHistoryIndexLoaded();
    const item = getIndexedSummaries().find(row => matchesTask({ provider, session }, row));
    if (item) {
      openMainWindow();
      pendingCommands.push({ action: "history", item });
      deliverProject();
      return;
    }
  } catch {}
  trayError(trayLabels(i18n.getCurrentLocale()).expired);
}
/** 仅关闭的标签回看历史，仍在使用的标签必须严格匹配轮次。 */
function notificationWindow(tab: string, turn?: number, provider?: string, session?: string) {
  const win = terminalWindow(tab, turn);
  if (!win) {
    systemTray?.refreshRecent();
    if (provider && session && !ownership.tasks().some(task => task.tab === tab)) void openNotificationHistory(provider, session);
    else trayError(trayLabels(i18n.getCurrentLocale()).expired);
  }
  return win;
}
const ownership = new SessionOwnership((owner, message) => {
  const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.webContents.id === owner);
  safeWindowSend(win, "notifications:externalAgentComplete", message);
}, () => {
  if (!quitConfirmed) refreshTaskCounts?.(aggregateTasks());
}, (id, previous, next) => aiBridge.replaceTurn(id, previous, next));
sessionEvents.ownership = ownership;
sessionEvents.indexed = (item, titleOnly) => {
  const owners = ownership.historyOwners(item);
  owners.delete(mainWindow?.webContents.id ?? -1);
  if (!owners.size) return;
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && owners.has(win.webContents.id)) safeWindowSend(win, "history:index:update", { item, titleOnly });
  }
};
const promptEditors = new Map<string, PromptEditor>();
// 终端输出只发给应用窗口，截图、贴图、录屏和拖动预览窗口用不到。
const ptyManager: PTYManager = new PTYManager(() => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed() && appWindowMetaByWindow.has(win)), id => {
  releaseTerminalAccess(id);
  ownership.close(id);
  aiBridge.revoke(id);
  promptEditors.get(id)?.close();
  promptEditors.delete(id);
});

ipcMain.handle("pty:draft", async (event, id: string, req: DraftRequest) => {
  const editor = promptEditors.get(id);
  const owner = event.sender.id;
  const pid = ptyManager.sessionPid(id);
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!editor || !pid || !win || !appWindowMetaByWindow.has(win) || event.senderFrame !== event.sender.mainFrame)
    return { ok: false, error: "unavailable" };
  const target = ownership.draftTarget(id, owner, editor.provider);
  if (!target) return { ok: false, error: "moved" };
  try {
    return await editor.request(req, pid, owner, () => {
      const current = ownership.draftTarget(id, owner, editor.provider);
      return !event.sender.isDestroyed() && promptEditors.get(id) === editor && current?.tab === target.tab
        && (!target.session || current.session === target.session);
    });
  } catch { return { ok: false, error: "unavailable" }; }
});
ipcMain.handle("notifications.turn", (event, id, action, at, value, name) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !appWindowMetaByWindow.has(win) || event.senderFrame !== event.sender.mainFrame
    || typeof id !== "string" || id.length > 128 || !ptyManager.hasSession(id)) return false;
  return ownership.action(event.sender.id, id, action, at, value, name);
});
/** 只向应用窗口同步联动状态和请求，排除预览窗口。 */
function broadcastAiControl(channel: string, ...args: unknown[]) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!appWindowMetaByWindow.has(win) || win.isDestroyed()) continue;
    try { win.webContents.send(channel, ...args); } catch {}
  }
}
const aiBridge = new ControlBridge(id => ptyManager.hasSession(id),
  offer => broadcastAiControl("aiControl.offer", offer), ids => broadcastAiControl("aiControl.links", ids));
ipcMain.on("aiControl.requestLinks", event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && appWindowMetaByWindow.has(win) && event.senderFrame === event.sender.mainFrame)
    event.sender.send("aiControl.links", aiBridge.linkedPtyIds());
});
app.on("will-quit", () => aiBridge.stop());
for (const method of ["claim", "valid", "finish", "attach", "needsHint", "signal", "sessionInfo"] as const) {
  ipcMain.handle("aiControl." + method, (event, id, result) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !appWindowMetaByWindow.has(win) || event.senderFrame !== event.sender.mainFrame || typeof id !== "string") return;
    if (method === "signal") return aiBridge.signal(id, result, event.sender.id);
    if (method === "sessionInfo") return aiBridge.sessionInfo(id);
    if (method === "needsHint") return aiBridge.needsHint(id);
    if (method === "attach") return aiBridge.attach(id, event.sender.id, result);
    if (method === "finish") return aiBridge.finish(id, event.sender.id, result);
    return method === "valid" ? aiBridge.valid(id, event.sender.id, result) : aiBridge.claim(id, event.sender.id);
  });
}
const wslPtySessions = new Map<string, Set<string>>();
let defaultWslPtyDistro: string | undefined;
const wslExternalSessions = new Map<string, Set<() => boolean>>();
const wslProviderNotifications = {
  claude: {
    env: "CLAUDE_CODEXFLOW_PROVIDER_ID",
    roots: (distro: string) => getClaudeRootCandidatesFastAsync(false, undefined, distro),
    start: startClaudeNotificationBridge,
  },
  gemini: {
    env: "GEMINI_CLI_CODEXFLOW_PROVIDER_ID",
    roots: (distro: string) => getGeminiRootCandidatesFastAsync(false, undefined, distro),
    start: startGeminiNotificationBridge,
  },
  antigravity: {
    env: "ANTIGRAVITY_CODEXFLOW_PROVIDER_ID",
    roots: (distro: string) => getAntigravityRootCandidatesFastAsync(false, distro),
    start: startAntigravityNotificationBridge,
  },
  grok: {
    env: "GROK_CODEXFLOW_PROVIDER_ID",
    roots: (distro: string) => getGrokRootCandidatesFastAsync(false, undefined, distro),
    start: startGrokNotificationBridge,
  },
};

/** 只有正在使用的内置 WSL 终端才允许自动查询账号、用量和通知。 */
function canQueryWslRuntime(terminal: string, distro?: string): boolean {
  if (terminal !== "wsl" || process.platform !== "win32") return true;
  // 其他发行版有终端，不代表默认发行版也在使用。
  const key = distro?.trim().toLowerCase() || defaultWslPtyDistro;
  if (!key) return false;
  const sessions = wslPtySessions.get(key);
  if (!sessions) return false;
  if ([...sessions].some((id) => ptyManager.hasSession(id))) return true;
  wslPtySessions.delete(key);
  if (key === defaultWslPtyDistro) defaultWslPtyDistro = undefined;
  return false;
}

/** 关闭已经没有会话在使用的 WSL 账号查询进程。 */
function releaseWslPtySession(id: string): void {
  for (const [name, sessions] of wslPtySessions) {
    if (!sessions.delete(id) || canQueryWslRuntime("wsl", name)) continue;
    for (const [key, bridge] of codexBridges) {
      if (key.toLowerCase() !== `wsl:${name}`) continue;
      codexBridges.delete(key);
      void bridge.dispose().catch(() => {});
    }
  }
}

/** 内置终端和外部实际 WSL 进程共用历史和通知来源。 */
function isWslSessionActive(distro: string): boolean {
  const key = distro.toLowerCase();
  const external = wslExternalSessions.get(key);
  for (const isActive of external ?? []) {
    if (!isActive()) external?.delete(isActive);
  }
  if (external?.size === 0) wslExternalSessions.delete(key);
  return canQueryWslRuntime("wsl", distro) || !!external?.size;
}

/** 仅在本次终端仍运行时安装通知，已注册来源由该发行版的所有终端共用。 */
async function prepareWslSessionNotifications(
  distro: string, isActive: () => boolean, codexCommand?: string,
  notify?: typeof wslProviderNotifications[keyof typeof wslProviderNotifications],
  useLocalNotify = false,
): Promise<boolean> {
  if (!isActive()) return false;
  const isDistroActive = () => isWslSessionActive(distro);
  void refreshStartedWslHistory(distro, isDistroActive).catch(() => {});
  if (codexCommand) {
    const home = await ensureStartedWslCodexNotifications(distro, codexCommand, isActive);
    if (!home || !isActive()) return false;
    await startCodexNotificationBridge(() => mainWindow, useLocalNotify ? undefined : { home, isActive: isDistroActive });
  } else if (notify) {
    const roots = (await notify.roots(distro)).filter((root) => root.source === "wsl");
    if (isActive()) await notify.start(() => mainWindow, { roots, isActive: isDistroActive });
  }
  return isActive();
}

/** 确认终端真正进入发行版后，才读取该发行版的历史或安装通知。 */
async function prepareStartedWslSession(
  distro: string, id: string, codexCommand?: string, notify?: typeof wslProviderNotifications[keyof typeof wslProviderNotifications],
): Promise<void> {
  if (process.platform !== "win32") return;
  const name = distro.trim() || (await wsl.listDistrosAsync()).find((item) => item.isDefault)?.name;
  if (!name) return;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!ptyManager.hasSession(id)) return;
    if (await wsl.isWslDistroRunningAsync(name)) {
      if (!ptyManager.hasSession(id)) return;
      const key = name.toLowerCase();
      if (!distro.trim()) defaultWslPtyDistro = key;
      const sessions = wslPtySessions.get(key) ?? new Set<string>();
      sessions.add(id);
      wslPtySessions.set(key, sessions);
      await prepareWslSessionNotifications(name, () => ptyManager.hasSession(id), codexCommand, notify);
      return;
    }
    if (attempt < 3) await new Promise<void>((resolve) => setTimeout(resolve, 250));
  }
}
const terminalClipboardPaste = new TerminalClipboardPasteManager(clipboard, id => ptyManager.hasSession(id));
app.once("will-quit", (event) => {
  const restoring = terminalClipboardPaste.dispose();
  if (!restoring) return;
  event.preventDefault();
  void Promise.race([restoring, new Promise(resolve => setTimeout(resolve, 3000))]).finally(() => app.quit());
});
const scheduledMessages = new ScheduledMessageQueue((id) => ptyManager.hasSession(id), () => {
  const tasks = scheduledMessages.list();
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    try { win.webContents.send("scheduledMessages.changed", tasks); } catch {}
  }
});
const scheduledMessagesTimer = setInterval(() => scheduledMessages.tick(), 1000);
scheduledMessagesTimer.unref();
app.on("will-quit", () => clearInterval(scheduledMessagesTimer));

/** 注册预约操作，只允许应用窗口的主页面访问，并统一返回可处理的结果。 */
function registerScheduledMessageHandler(action: string, handler: (senderId: number, args: any) => unknown): void {
  ipcMain.handle(`scheduledMessages.${action}`, (event, args) => {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) return { ok: false, error: "unavailable" };
    try { return handler(event.sender.id, args); }
    catch { return { ok: false, error: "unavailable" }; }
  });
}
registerScheduledMessageHandler("list", () => ({ ok: true, tasks: scheduledMessages.list() }));
registerScheduledMessageHandler("save", (_senderId, args) => {
  if (args?.id !== undefined && (typeof args.id !== "string" || args.id.length > 200)) return { ok: false, error: "invalid" };
  return scheduledMessages.save(args?.input, args?.id);
});
registerScheduledMessageHandler("cancel", (_senderId, args) => typeof args?.id === "string" ? scheduledMessages.cancel(args.id) : { ok: false, error: "invalid" });
registerScheduledMessageHandler("extend", (_senderId, args) => typeof args?.id === "string" && args.id.length <= 200 && typeof args?.delayMs === "number" && typeof args?.baseScheduledAt === "number" ? scheduledMessages.extend(args.id, args.delayMs, args.baseScheduledAt) : { ok: false, error: "invalid" });
registerScheduledMessageHandler("restoreHistory", (_senderId, args) => typeof args?.token === "string" && args.token.length <= 200 && (args?.direction === "undo" || args?.direction === "redo") ? scheduledMessages.restoreHistory(args.token, args.direction) : { ok: false, error: "invalid" });
registerScheduledMessageHandler("claim", (senderId, args) => typeof args?.id === "string" ? scheduledMessages.claim(args.id, senderId) : { ok: false, error: "invalid" });
registerScheduledMessageHandler("finish", (senderId, args) => typeof args?.id === "string" && typeof args?.success === "boolean" ? scheduledMessages.finish(args.id, senderId, args.success, args.reason) : { ok: false, error: "invalid" });

/**
 * 解析请求环境，确保返回一个当前机器可见的终端环境。
 * @param input 请求使用的终端环境
 */
async function resolveVisibleRuntimeEnvForMain(input: { terminal?: TerminalMode; distro?: string }, probeWsl = true): Promise<ResolvedRuntimeEnv> {
  const terminal = normalizeTerminal(input?.terminal);
  const distro = String(input?.distro || "").trim();
  if (!probeWsl && terminal === "wsl")
    return { terminal, distro, changed: false, availableDistros: [] };
  return await resolveVisibleRuntimeEnv({
    terminal,
    distro,
  });
}

/**
 * 判断两个运行环境是否一致。
 * @param left 左侧环境
 * @param right 右侧环境
 */
function isSameRuntimeEnv(left: { terminal?: TerminalMode; distro?: string }, right: { terminal?: TerminalMode; distro?: string }): boolean {
  return normalizeTerminal(left?.terminal) === normalizeTerminal(right?.terminal)
    && String(left?.distro || "").trim().toLowerCase() === String(right?.distro || "").trim().toLowerCase();
}

/**
 * 将可见环境修正写回设置，避免下次启动重复修复同一个不可用环境。
 * @param cfg 已完成修正的设置快照
 */
function persistVisibleRuntimeEnvRepairs(cfg: any): void {
  const patch: any = {
    terminal: normalizeTerminal(cfg?.terminal),
    distro: String(cfg?.distro || ""),
  };
  if (cfg?.providers && typeof cfg.providers === "object")
    patch.providers = cfg.providers;
  const saved = settings.updateSettings(patch) as any;
  cfg.terminal = normalizeTerminal(saved?.terminal);
  cfg.distro = String(saved?.distro || cfg.distro || "");
  if (saved?.providers && typeof saved.providers === "object")
    cfg.providers = saved.providers;
}

/**
 * 修正设置中的 legacy/provider 环境，避免 UI 显示或启动到不可用环境。
 * @param cfg 当前设置快照
 * @param options 是否需要把修正信息暴露给渲染进程
 */
async function resolveVisibleSettingsRuntimeEnvs(cfg: any, options?: { notifyWhenChanged?: boolean }): Promise<any> {
  const next = { ...(cfg || {}) };
  const repairs: RuntimeEnvRepairEntry[] = [];
  const legacy = await resolveVisibleRuntimeEnvForMain({
    terminal: next.terminal,
    distro: next.distro,
  }, false);
  const legacyFrom = {
    terminal: normalizeTerminal(next.terminal),
    distro: String(next.distro || ""),
  };
  const legacyTo = {
    terminal: legacy.terminal,
    distro: legacy.distro || String(next.distro || ""),
  };
  if (!isSameRuntimeEnv(legacyFrom, legacyTo)) {
    repairs.push({
      scope: "legacy",
      from: legacyFrom,
      to: legacyTo,
      reason: legacy.reason,
    });
  }
  next.terminal = legacy.terminal;
  next.distro = legacy.distro || String(next.distro || "");

  const providers = next.providers && typeof next.providers === "object" ? { ...next.providers } : undefined;
  if (providers) {
    const envInput = providers.env && typeof providers.env === "object" ? providers.env : {};
    const envNext: Record<string, any> = {};
    const entries = Object.entries(envInput);
    for (const [id, value] of entries) {
      const raw = value && typeof value === "object" ? value as any : {};
      const from = {
        terminal: normalizeTerminal(raw.terminal),
        distro: String(raw.distro || next.distro || ""),
      };
      const resolved = await resolveVisibleRuntimeEnvForMain({
        terminal: raw.terminal,
        distro: raw.distro || next.distro,
      }, false);
      const to = {
        terminal: resolved.terminal,
        distro: resolved.distro || raw.distro || next.distro || "",
      };
      if (!isSameRuntimeEnv(from, to)) {
        repairs.push({
          scope: "provider",
          providerId: String(id || ""),
          from,
          to,
          reason: resolved.reason,
        });
      }
      envNext[id] = {
        ...raw,
        terminal: resolved.terminal,
        distro: resolved.distro || raw.distro || next.distro || "",
      };
    }
    providers.env = envNext;
    next.providers = providers;
  }
  if (repairs.length > 0) {
    try {
      persistVisibleRuntimeEnvRepairs(next);
    } catch (e: any) {
      try { perfLogger.log(`[runtime-env] settings repair persist failed error=${String(e?.message || e)}`); } catch {}
    }
    next._runtimeEnvRepair = {
      changed: true,
      notify: options?.notifyWhenChanged === true,
      entries: repairs,
    };
    try {
      perfLogger.log(`[runtime-env] settings repaired notify=${options?.notifyWhenChanged ? "1" : "0"} entries=${JSON.stringify(repairs)}`);
    } catch {}
  }
  return next;
}
// worktree 创建后台任务：用于“创建中”进度 UI（可关闭/可重新打开查看输出）
const worktreeCreateTasks = new WorktreeCreateTaskManager();
// worktree 回收后台任务：用于“回收中”进度 UI（可查看实时日志）
const worktreeRecycleTasks = new WorktreeRecycleTaskManager();
// 会话期粘贴图片（保存后的 Windows 路径），用于退出时统一清理
const sessionPastedImages = new Set<string>();
let draftImagePaths: Set<string> | undefined;
const imagesBootTime = Date.now();
const codexBridges = new Map<string, CodexBridge>();

// 注册“退出确认”渲染进程回包 IPC（用于自定义 UI 风格的确认弹窗）
try { registerQuitConfirmIPC(); } catch {}

// 记录每个渲染进程声明的活跃根集合，统一合并后再驱动 fileIndex，避免多窗口互相清空 watcher
const activeRootsBySender = new Map<number, Set<string>>();
const activeRootsSenderHooked = new Set<number>();
const activeRepoRootsBySender = new Map<number, Set<string>>();
const activeRepoRootsSenderHooked = new Set<number>();

function applyMergedActiveRoots(): { closed: number; remain: number; trimmed: number } {
  const merged = new Set<string>();
  for (const roots of activeRootsBySender.values()) {
    for (const r of roots) merged.add(r);
  }
  const mergedList = Array.from(merged);
  return (fileIndex as any).setActiveRoots ? (fileIndex as any).setActiveRoots(mergedList) : { closed: 0, remain: 0, trimmed: 0 };
}

/**
 * 合并所有渲染进程声明的活跃 Git 仓库根，并同步 repo watcher。
 */
async function applyMergedGitRepoRootsAsync(): Promise<{ opened: number; closed: number; remain: number }> {
  const merged = new Set<string>();
  for (const roots of activeRepoRootsBySender.values()) {
    for (const root of roots) merged.add(root);
  }
  return await repoWatch.setActiveRepoRootsAsync(Array.from(merged));
}

/**
 * 当仍有终端会话未关闭时，弹出确认框；返回用户是否选择“退出”。
 */
async function confirmQuitWithActiveTerminals(win: BrowserWindow | null, count: number, options: QuitOptions): Promise<QuitChoice> {
  const cancel: QuitChoice = { action: "cancel", remember: false };
  if (win && !win.isDestroyed()) activateWindowPreservingState(win);
  // 分离窗口依次落盘，避免同时改写共用的草稿快照。只有主窗口弹确认框。
  for (const peer of BrowserWindow.getAllWindows()) {
    if (peer.isDestroyed() || appWindowMetaByWindow.get(peer)?.windowMode !== "detached-tab") continue;
    const result = await requestQuitConfirmFromRenderer(peer, 0, { timeoutMs: 1500, options: { ...options, flushOnly: true } });
    if (!result?.draftSaved) options.draftFailed = true;
    if (systemEnding) return cancel;
  }
  const choice = await requestQuitConfirmFromRenderer(win, count, { timeoutMs: 6000, options });
  if (choice) return choice;
  if (systemEnding) return cancel;
  const locale = i18n.getCurrentLocale();
  const l = getQuitConfirmDialogTextForLocale(locale, count), labels = trayLabels(locale);
  const recording = options.phase === "recording" || options.phase === "paused";
  const box: Electron.MessageBoxOptions = {
    type: "warning", title: l.title, message: count ? l.message : labels.saveBeforeQuit,
    detail: [count && labels.draftFailed, count && recording && labels.saveBeforeQuit].filter(Boolean).join("\n"),
    buttons: [l.cancel, ...(options.canHide ? [labels.hide] : []), labels.quit],
    checkboxLabel: options.ask ? labels.remember : undefined, defaultId: 0, cancelId: 0, noLink: true,
  };
  const result = win && !win.isDestroyed() ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box);
  if (!result.response) return cancel;
  return { action: options.canHide && result.response === 1 ? "hide" : "quit", remember: !!result.checkboxChecked };
}

/** 仅恢复主窗口，分离窗口和贴图保持原状。 */
function openMainWindow() {
  hiddenToTray = false;
  if (mainWindow && !mainWindow.isDestroyed()) activateWindowPreservingState(mainWindow);
}
/** 错误在主窗口内提示。页面正在加载或无响应时先排队，恢复后补发。 */
function trayError(message: string) {
  openMainWindow();
  pendingCommands.push({ action: "notice", message });
  deliverProject();
}
/** 所有正常退出先锁定决议，保存成功后再让 before-quit 做清理。 */
async function requestInstanceQuit(source: QuitOptions["source"]) {
  const phase = recordingTray.current?.phase() ?? "idle";
  if (systemEnding || quitConfirmed || isRendererRecoveryRecreateInFlight()) return false;
  const cfg = settings.getSettings(), prefs = traySettings(cfg);
  const count = ptyManager.getActiveSessionCount();
  const plan = closePlan(source, prefs.closeAction, count, phase, recordingTray.mode);
  if (plan === "ignore") return false;
  recordingTray.beginExit();
  try {
    const l = trayLabels(i18n.getCurrentLocale());
    if (source === "close" && prefs.closeAction === "hide" && !systemTray?.available()) {
      // 此次关窗只恢复安全默认值，不能把用户的收起操作变成退出。
      const saved = settings.updateSettings({ closeAction: "ask" });
      applyTraySettings(saved);
      trayError(saved.closeAction === "ask" ? l.unavailable : l.settingsFailed);
      return false;
    }
    const ask = source === "close" && prefs.closeAction === "ask";
    const choice: QuitChoice = plan === "confirm" ? await confirmQuitWithActiveTerminals(mainWindow, count,
      { phase, source, ask, canHide: ask && !!systemTray?.available() }) : { action: plan, remember: false };
    const decision = recordingStep(recordingTray.current?.phase() ?? "idle", choice.action === "quit" ? "accept" : choice.action === "hide" ? "minimize" : "cancel", recordingTray.mode);
    if (decision === "abort" || decision === "ignore" || systemEnding) return false;
    if (decision === "hide") {
      if (!systemTray?.available() || !mainWindow) { trayError(l.unavailable); return false; }
      if (choice.remember && !saveTrayChoice("hide")) return false;
      hiddenToTray = true;
      mainWindow.hide();
      if (!prefs.trayHintShown && cfg.notifications?.system !== false) {
        recordingTray.icon?.displayBalloon({ title: "CodexFlow", content: l.hint, noSound: cfg.notifications?.sound === false });
        settings.updateSettings({ trayHintShown: true });
      }
      return false;
    }
    if (!await recordingTray.saveForExit()) {
      if (!systemEnding) trayError(l.saveFailed);
      return false;
    }
    if (systemEnding || isRendererRecoveryRecreateInFlight()) return false;
    if (choice.remember && !saveTrayChoice("quit")) return false;
    quitConfirmed = true;
    app.quit();
    return true;
  } catch {
    quitConfirmed = false;
    if (!systemEnding) trayError(trayLabels(i18n.getCurrentLocale()).saveFailed);
    return false;
  } finally { recordingTray.endExit(); }
}
/** 记住选择必须以落盘结果为准。 */
function saveTrayChoice(action: "quit" | "hide") {
  const saved = settings.updateSettings({ closeAction: action });
  applyTraySettings(saved);
  if (saved.closeAction === action) return true;
  trayError(trayLabels(i18n.getCurrentLocale()).settingsFailed);
  return false;
}

/**
 * 外部控制台启动的短时间去重（防止重复点击/重复触发导致瞬间弹出多个窗口）。
 */
const externalConsoleLaunchGuard = new Map<string, number>();

/**
 * 判断是否需要跳过本次外部控制台启动（命中去重窗口则返回 true）。
 */
function shouldSkipExternalConsoleLaunch(key: string, windowMs: number = 1200): boolean {
  const now = Date.now();
  const win = Math.max(200, Math.min(10_000, Number(windowMs) || 0));
  const prev = externalConsoleLaunchGuard.get(key);
  if (typeof prev === "number" && now - prev >= 0 && now - prev < win) return true;
  externalConsoleLaunchGuard.set(key, now);
  // 轻量清理：避免 key 无限增长
  if (externalConsoleLaunchGuard.size > 500) {
    const threshold = now - 10 * 60_000;
    for (const [k, ts] of externalConsoleLaunchGuard.entries()) {
      if (ts < threshold) externalConsoleLaunchGuard.delete(k);
    }
    if (externalConsoleLaunchGuard.size > 800) externalConsoleLaunchGuard.clear();
  }
  return false;
}

/**
 * 解析 Windows 系统目录中的可执行文件路径，避免 PATH 缺失导致找不到。
 */
function resolveSystemBinary(bin: string): string {
  if (process.platform !== "win32") return bin;
  const root = process.env.SystemRoot || process.env.WINDIR || "C:\\Windows";
  const full = path.join(root, "System32", bin);
  try {
    if (fs.existsSync(full)) return full;
  } catch {}
  return bin;
}

type SpawnDetachedSafeOptions = {
  timeoutMs?: number;
  detached?: boolean;
  windowsHide?: boolean;
  shell?: boolean;
  /** 进程工作目录（可选）。 */
  cwd?: string;
  /** 额外环境变量（会与当前进程 env 合并）。 */
  env?: NodeJS.ProcessEnv;
  /** 已准备好的完整子进程环境。 */
  environment?: NodeJS.ProcessEnv;
  minAliveMs?: number;
  acceptExit0BeforeMinAliveMs?: boolean;
};

/**
 * 启动外部进程，并用 spawn/exit/error 判断是否真正启动成功。
 * - 若进程存活超过 minAliveMs，视为成功
 * - 若提前退出且 exitCode !== 0，视为失败
 * - 必须有超时，避免极端情况下 promise 悬挂
 */
function spawnDetachedSafe(file: string, argv: string[], options?: SpawnDetachedSafeOptions): Promise<boolean> {
  const timeoutMs = Math.max(200, Math.min(5000, Number(options?.timeoutMs ?? 1200)));
  const detached = options?.detached ?? true;
  const windowsHide = options?.windowsHide ?? true;
  const cwd = typeof options?.cwd === "string" && options.cwd.trim().length > 0 ? options.cwd : undefined;
  const env = options?.environment ?? (options?.env ? { ...process.env, ...options.env } : undefined);
  const minAliveMs = Math.max(0, Math.min(2000, Number(options?.minAliveMs ?? 200)));
  const acceptExit0BeforeMinAliveMs = options?.acceptExit0BeforeMinAliveMs ?? true;
  return new Promise<boolean>((resolve) => {
    let done = false;
    let spawned = false;
    let aliveSatisfied = minAliveMs <= 0;
    let aliveTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      if (aliveTimer) clearTimeout(aliveTimer);
      resolve(ok);
    };

    let child: ReturnType<typeof spawn> | null = null;
    try {
      child = spawn(file, argv, { detached, stdio: "ignore", windowsHide, cwd, env, shell: options?.shell });
    } catch {
      finish(false);
      return;
    }

    const timer = setTimeout(() => finish(false), timeoutMs);
    try { (timer as any).unref?.(); } catch {}

    try {
      child.once("spawn", () => {
        spawned = true;
        try { child?.unref(); } catch {}
        if (minAliveMs <= 0) {
          aliveSatisfied = true;
          finish(true);
          return;
        }
        aliveTimer = setTimeout(() => {
          aliveSatisfied = true;
          finish(true);
        }, minAliveMs);
        try { (aliveTimer as any).unref?.(); } catch {}
      });
      child.once("error", () => {
        try { child?.unref(); } catch {}
        finish(false);
      });
      child.once("exit", (code) => {
        if (!spawned) {
          finish(false);
          return;
        }
        if (code === 0) {
          if (aliveSatisfied || acceptExit0BeforeMinAliveMs) finish(true);
          else finish(false);
          return;
        }
        finish(false);
      });
    } catch {
      try { child?.unref(); } catch {}
      finish(false);
    }
  });
}

/**
 * 命令解释器启动并不代表命令可用，等待快速失败的退出码后再决定是否尝试下一项。
 */
function spawnDetachedShellSafe(commandLine: string, options?: { timeoutMs?: number; windowsHide?: boolean }): Promise<boolean> {
  const cmd = String(commandLine || "").trim();
  return spawnDetachedSafe(cmd, [], { ...options, shell: true });
}

/**
 * 从 argv 中移除 profile 参数，避免“从当前实例继承 profile”。
 */
function stripProfileArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--profile") {
      i += 1;
      continue;
    }
    if (typeof arg === "string" && arg.startsWith("--profile=")) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * 从 argv 中移除实例隔离相关参数（--profile / --user-data-dir），避免“从当前实例继承隔离参数”导致冲突。
 */
function stripInstanceIsolationArgs(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--profile") {
      i += 1;
      continue;
    }
    if (typeof arg === "string" && arg.startsWith("--profile=")) {
      continue;
    }
    if (arg === "--user-data-dir") {
      i += 1;
      continue;
    }
    if (typeof arg === "string" && arg.startsWith("--user-data-dir=")) {
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * 从 argv 中解析渲染层开发服务器 URL（支持：--dev-server-url <url> / --dev-server-url=<url>）。
 * 说明：需要放在 argv 中的原因是，`second-instance` 转发场景下无法直接获取“二次启动”的环境变量。
 */
function parseDevServerUrlFromArgv(argv: readonly string[]): string | null {
  try {
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if (arg === "--dev-server-url") {
        const next = argv[i + 1];
        if (typeof next === "string" && next.trim()) return next.trim();
      }
      if (typeof arg === "string" && arg.startsWith("--dev-server-url=")) {
        const val = arg.slice("--dev-server-url=".length);
        if (val.trim()) return val.trim();
      }
    }
  } catch {}
  return null;
}

/**
 * 获取渲染层开发服务器 URL：
 * - 优先使用 argv 的 --dev-server-url（适配多 worktree/多实例转发）
 * - 其次使用环境变量 DEV_SERVER_URL（兼容旧脚本）
 */
function resolveDevServerUrl(argv: readonly string[]): string | null {
  try {
    const fromArgv = String(parseDevServerUrlFromArgv(argv) || "").trim();
    if (fromArgv && /^https?:/i.test(fromArgv)) return fromArgv;

    const fromEnv = String(process.env.DEV_SERVER_URL || "").trim();
    if (fromEnv && /^https?:/i.test(fromEnv)) return fromEnv;

    return null;
  } catch {
    return null;
  }
}

/**
 * 生成一个自动 profileId（用于“一键打开新实例”）。
 */
/** 自动 profile 槽位数量：用于复用数据目录，避免每次双击都生成新目录导致磁盘无限增长。 */
const AUTO_PROFILE_POOL_SIZE = 4;
/** 自动 profile 下次优先尝试的槽位（轮询），减少反复探测同一槽位导致的“唤醒旧窗口”干扰。 */
let autoProfileNextSlot = 1;

/**
 * 生成一个固定槽位的自动 profileId（用于复用 userData 目录）。
 * 说明：同一槽位在不同启动间会复用同一份数据；并发占用时会尝试下一个槽位。
 */
function generateAutoProfileIdForSlot(slot: number): string {
  const n = Math.max(1, Math.min(64, Math.floor(Number(slot) || 1)));
  return `auto-${n}`;
}

/**
 * 构建自动多开时的 profile 候选列表：
 * - 优先尝试固定槽位 `auto-1...auto-N`（减少无意义的数据目录膨胀）
 * - 槽位都被占用时回退随机 profile，保证仍可继续多开
 */
function buildAutoProfileCandidates(): string[] {
  const ids: string[] = [];
  const total = Math.max(1, Math.min(64, Math.floor(Number(AUTO_PROFILE_POOL_SIZE) || 1)));
  const start = Math.max(1, Math.min(total, Math.floor(Number(autoProfileNextSlot) || 1)));
  autoProfileNextSlot = (start % total) + 1;
  for (let offset = 0; offset < total; offset++) {
    const slot = ((start - 1 + offset) % total) + 1;
    ids.push(normalizeProfileId(generateAutoProfileIdForSlot(slot)));
  }
  const fallback = normalizeProfileId(`auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`);
  if (!ids.includes(fallback)) ids.push(fallback);
  return ids;
}

// Windows Terminal 启动参数：禁用隐藏，适度延长超时以兼容冷启动
const WT_VISIBLE_SPAWN_OPTS: SpawnDetachedSafeOptions = { windowsHide: false, timeoutMs: 3000, minAliveMs: 400 };

function deriveCodexBridgeDescriptor(cfg: AppSettings): CodexBridgeDescriptor {
  try {
    const { terminal, distro: raw } = resolveProviderRuntimeEnvFromSettings(cfg, "codex");
    if (terminal === "wsl" && process.platform === "win32") {
      const distro = raw ? String(raw) : undefined;
      return { key: `wsl:${distro ?? ""}`, options: { mode: "wsl", wslDistro: distro } };
    }
  } catch {}
  return { key: "native", options: { mode: "native" } };
}

function disposeCodexBridgesExcept(activeKey: string) {
  if (codexBridges.size === 0) return;
  for (const [key, bridge] of Array.from(codexBridges.entries())) {
    if (key === activeKey) continue;
    try {
      bridge.dispose();
    } catch (e) {
      if (DIAG) {
        try { perfLogger.log(`[codex] dispose (stale) failed (${key}): ${String(e)}`); } catch {}
      }
    } finally {
      codexBridges.delete(key);
    }
  }
}

// 字体枚举缓存：避免每次打开设置都在主进程做大量同步 I/O/CPU 密集解析
let __fontsDetailedCache: Array<{ name: string; file?: string; monospace: boolean }> | null = null;
let __fontsDetailedCacheAt = 0;
let __fontsDetailedPending: Promise<{ ok: boolean; fonts: Array<{ name: string; file?: string; monospace: boolean }> }> | null = null;

const decodeRegOutput = (stdout: Buffer | string): string => {
  // 兼容性解码：优先识别 UTF-16LE，其次 UTF-8，最后回退到 GBK（常见于中文系统）
  try {
    if (Buffer.isBuffer(stdout)) {
      const buf = stdout as Buffer;
      // 带 BOM 的 UTF-16LE
      if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
        return iconv.decode(buf.slice(2), 'utf16le');
      }
      // 启发式判断 UTF-16LE：存在较多的 0x00 空字节
      const sample = buf.subarray(0, Math.min(buf.length, 512));
      let nullCount = 0;
      for (let i = 0; i < sample.length; i++) if (sample[i] === 0x00) nullCount++;
      if (nullCount > (sample.length / 8)) {
        return iconv.decode(buf, 'utf16le');
      }
      // 优先尝试 UTF-8（保证 ASCII 关键字如 REG_SZ 可识别），但若出现替换字符则回退
      const utf8Text = iconv.decode(buf, 'utf8');
      const utf8LooksValid = /\bREG_\w+\b/i.test(utf8Text) && !utf8Text.includes('\uFFFD');
      if (utf8LooksValid) {
        return utf8Text;
      }
      // 回退到 GBK（简体中文常见代码页），确保中文字体名称不被乱码
      const gbkText = iconv.decode(buf, 'gbk');
      const gbkLooksValid = /\bREG_\w+\b/i.test(gbkText) && !gbkText.includes('\uFFFD');
      if (gbkLooksValid) {
        return gbkText;
      }
      // 若两者均存在替换字符，优先返回结构更完整的 GBK 结果
      return gbkText.length >= utf8Text.length ? gbkText : utf8Text;
    }
    // 非 Buffer 情况：直接返回字符串
    return String(stdout || '');
  } catch {
    try {
      return Buffer.isBuffer(stdout) ? (stdout as Buffer).toString('utf8') : String(stdout || '');
    } catch {
      return '';
    }
  }
};

function disposeAllPtys() {
  try { ptyManager.disposeAll(); } catch (e) { /* noop */ }
}

function disposeCodexBridges() {
  if (codexBridges.size === 0) return;
  for (const [key, bridge] of codexBridges.entries()) {
    try {
      bridge.dispose();
    } catch (e) {
      if (DIAG) {
        try { perfLogger.log(`[codex] dispose failed (${key}): ${String(e)}`); } catch {}
      }
    } finally {
      codexBridges.delete(key);
    }
  }
}

/** 只删除应用生成且没有未发送草稿引用的图片。 */
async function cleanupPastedImages(purge = false) {
  try {
    if (!purge && !draftImagePaths) return;
    const toTrash = Array.from(sessionPastedImages).filter((file) => purge || !draftImagePaths?.has(file));
    sessionPastedImages.clear();
    for (const p of toTrash) {
      try {
        if (fs.existsSync(p)) {
          // 彻底删除粘贴的临时图片（无回收站回退）
          try { await fsp.rm(p, { force: true }); } catch {}
        }
      } catch {}
    }
  } catch {}
}

// 渲染层只能声明保留项。等待首次读取草稿，避免启动时误删仍被引用的图片。
ipcMain.on("images.retainDrafts", (event, paths: unknown) => {
  if (event.sender !== mainWindow?.webContents || !Array.isArray(paths) || paths.length > 20000
    || !paths.every((p) => typeof p === "string" && p.length <= 32767 && path.isAbsolute(p))) return;
  const first = !draftImagePaths;
  draftImagePaths = new Set(paths);
  if (first)
    void cleanupPreviousImages(path.join(app.getPath("userData"), "assets"), draftImagePaths, imagesBootTime);
});

function resolveCodexBridgeTarget(): CodexBridgeDescriptor {
  return deriveCodexBridgeDescriptor(settings.getSettings());
}

/** 按请求开始时确定的环境获取查询进程，避免异步操作中途串环境。 */
function ensureCodexBridge(runtime: CodexActionRuntime): CodexBridge {
  const { key, options } = runtime;
  let bridge = codexBridges.get(key);
  if (!bridge || bridge.expectedAuthPath !== runtime.authJsonPath || bridge.expectedWslAuth !== runtime.wslAuth) {
    if (bridge) void bridge.dispose();
    bridge = new CodexBridge(options, runtime.authJsonPath, runtime.wslAuth);
    codexBridges.set(key, bridge);
  }
  return bridge;
}

/** 固定本次操作的实际发行版和登录文件，后续检查不得切到另一份登录。 */
async function resolveCodexActionRuntime(runtime = resolveCodexBridgeTarget(), nativeEnv?: NodeJS.ProcessEnv): Promise<CodexActionRuntime> {
  if (runtime.key === "wsl:" && !runtime.options.wslDistro)
    runtime.options.wslDistro = (await resolveUsageRuntime({ terminal: "wsl" })).distro;
  const result = await resolveCodexAuthJsonPathAsync(runtime, nativeEnv);
  if (!result.ok || runtime.key !== resolveCodexBridgeTarget().key) throw new Error("无法确认 Codex 运行环境");
  // 界面只拿到来源标识，不能传入或获知本机路径。
  const runtimeId = accountId("codex", runtime.key, runtime.options.wslDistro || "", result.authJsonPath);
  return { ...runtime, runtimeId, authJsonPath: result.authJsonPath, wslAuth: result.wslAuth };
}

/** 顶栏只查询已在使用的发行版，默认值改变时不能自动唤醒另一套环境。 */
async function resolveCodexQueryRuntime(allowInactive = false) {
  const target = resolveCodexBridgeTarget();
  if (!allowInactive && !canQueryWslRuntime(target.options.mode ?? "native", target.options.wslDistro)) return null;
  if (target.key === "wsl:") {
    target.options.wslDistro = (await resolveUsageRuntime({ terminal: "wsl" })).distro;
    if (!allowInactive && !canQueryWslRuntime("wsl", target.options.wslDistro)) return null;
  }
  return resolveCodexActionRuntime(target);
}

/** 配置、默认发行版和 Windows 用户环境都可能在等待期间改变。 */
async function isCurrentCodexRuntime(runtime: CodexActionRuntime): Promise<boolean> {
  try {
    if (runtime.key !== resolveCodexBridgeTarget().key) return false;
    if (runtime.key === "wsl:" && (await resolveUsageRuntime({ terminal: "wsl" })).distro !== runtime.options.wslDistro) return false;
    const result = await resolveCodexAuthJsonPathAsync(runtime);
    return result.ok && runtime.authJsonPath === result.authJsonPath && runtime.wslAuth === result.wslAuth
      && runtime.key === resolveCodexBridgeTarget().key;
  }
  catch { return false; }
}

/** 账号页由用户主动打开，不要求先新建终端。顶栏自动查询仍限已在使用的发行版。 */
function canReadAccount(event: Electron.IpcMainInvokeEvent, source: unknown, terminal: string, distro?: string): boolean {
  return canQueryWslRuntime(terminal, distro) || (source === "settings" && isAppWindowRequest(event));
}

/** 未打开内置 WSL 终端时，查询结束就释放临时进程，避免让发行版常驻。 */
async function queryCodex<T>(runtime: CodexActionRuntime, query: (bridge: CodexBridge) => Promise<T>): Promise<T> {
  const temporary = runtime.key === "wsl:" || !canQueryWslRuntime(runtime.options.mode ?? "native", runtime.options.wslDistro);
  const bridge = temporary ? new CodexBridge(runtime.options, runtime.authJsonPath, runtime.wslAuth) : ensureCodexBridge(runtime);
  try {
    const result = await query(bridge);
    if (!await isCurrentCodexRuntime(runtime)) throw new Error("运行环境已变更");
    return result;
  } finally { if (temporary) await bridge.dispose(); }
}

/** 订阅操作和用量面板使用同一鉴权判断，探测异常时由调用方停止操作。 */
async function canUseCodexSubscription(runtime: CodexActionRuntime, nativeEnv?: NodeJS.ProcessEnv): Promise<boolean> {
  if (runtime.wslAuth || runtime.key !== resolveCodexBridgeTarget().key) return false;
  const env = await resolveUsageRuntime(resolveProviderRuntimeEnv("codex"));
  if (runtime.options.mode === "wsl" && env.distro !== runtime.options.wslDistro) return false;
  return !await usesProviderApiKey("codex", env, true, runtime.authJsonPath, nativeEnv) && runtime.key === resolveCodexBridgeTarget().key;
}

/** 关闭自动记录时只同步已有备份，凭据相同不重复写盘，也无需持久保存最近登录签名。 */
async function maybeAutoBackupCodexAuthJsonOnAccountRefresh(info: CodexAccountInfo, runtime: CodexActionRuntime): Promise<void> {
  if (runtime.key !== resolveCodexBridgeTarget().key || (info.authMode !== undefined && info.authMode !== "chatgpt")) return;
  const identity = resolveCodexAccountSignature(info);
  if (identity.status !== "signed_in" || !await canUseCodexSubscription(runtime)) return;
  await upsertCodexAuthBackupAsync({
    runtimeKey: runtime.key,
    authJsonPath: runtime.authJsonPath,
    isCurrentRuntime: () => isCurrentCodexRuntime(runtime),
    ...identity,
    userId: info.userId,
    email: info.email,
    plan: info.plan,
    reason: "auto-record",
    autoRecord: () => settings.getSettings().codexAccount?.recordEnabled === true && runtime.key === resolveCodexBridgeTarget().key,
  });
}

/**
 * 合并设置变更后的后台维护请求，避免连续保存设置时重复探测 WSL 和重启索引器。
 */
function scheduleSettingsMaintenance(request: Partial<SettingsMaintenanceRequest> = {}): void {
  if (settingsMaintenanceStopping || isolatedStartup) return;
  const previous = pendingSettingsMaintenance || {
    configureProxy: false,
    notifications: false,
    restartIndexer: false,
    refreshCodexAccount: false,
  };
  pendingSettingsMaintenance = {
    configureProxy: previous.configureProxy || request.configureProxy === true,
    notifications: previous.notifications || request.notifications === true,
    restartIndexer: previous.restartIndexer || request.restartIndexer === true,
    refreshCodexAccount: previous.refreshCodexAccount || request.refreshCodexAccount === true,
  };
  if (settingsMaintenanceTimer || settingsMaintenanceRunning) return;
  settingsMaintenanceTimer = setTimeout(() => {
    settingsMaintenanceTimer = null;
    void flushSettingsMaintenance();
  }, 0);
}

/**
 * 停止接收设置维护任务，并清除尚未开始的后台工作。
 */
function stopSettingsMaintenance(): void {
  settingsMaintenanceStopping = true;
  pendingSettingsMaintenance = null;
  if (!settingsMaintenanceTimer) return;
  try { clearTimeout(settingsMaintenanceTimer); } catch {}
  settingsMaintenanceTimer = null;
}

/**
 * 在后台执行代理、通知桥和索引器维护，不让 settings IPC 等待外部文件或 WSL 操作。
 */
async function flushSettingsMaintenance(): Promise<void> {
  if (settingsMaintenanceStopping) return;
  if (settingsMaintenanceRunning) return;
  if (!pendingSettingsMaintenance) return;
  settingsMaintenanceRunning = true;
  try {
    while (pendingSettingsMaintenance && !settingsMaintenanceStopping) {
      const request = pendingSettingsMaintenance;
      pendingSettingsMaintenance = null;
      if (request.configureProxy) {
        try { await configureOrUpdateProxy(); } catch {}
      }
      if (request.notifications && !settingsMaintenanceStopping) {
        await Promise.allSettled([
          ensureAllCodexNotifications(),
          ensureAllClaudeNotifications(),
          ensureAllGeminiNotifications(),
          ensureAllAntigravityNotifications(),
          ensureAllGrokNotifications(),
        ]);
        if (!settingsMaintenanceStopping) {
          await Promise.allSettled([
            startCodexNotificationBridge(() => mainWindow),
            startClaudeNotificationBridge(() => mainWindow),
            startGeminiNotificationBridge(() => mainWindow),
            startAntigravityNotificationBridge(() => mainWindow),
            startGrokNotificationBridge(() => mainWindow),
          ]);
        }
      }
      if (request.refreshCodexAccount && !settingsMaintenanceStopping) {
        try {
          const runtime = await resolveCodexQueryRuntime();
          if (runtime) {
            const info = await queryCodex(runtime, bridge => bridge.getAccountInfo());
            await maybeAutoBackupCodexAuthJsonOnAccountRefresh(info, runtime);
          }
        } catch {}
      }
      if (request.restartIndexer && !settingsMaintenanceStopping) {
        try {
          await startHistoryIndexer(() => mainWindow);
          if (settingsMaintenanceStopping) {
            await stopHistoryIndexer();
          } else {
            try { mainWindow?.webContents.send("history:index:invalidate", { reason: "settings" }); } catch {}
          }
        } catch {}
      }
    }
  } finally {
    settingsMaintenanceRunning = false;
    if (pendingSettingsMaintenance && !settingsMaintenanceStopping) scheduleSettingsMaintenance();
  }
}

// 统一配置/更新全局代理（支持：自定义/系统代理；并同步给 CLI 及 WSL 环境变量）
let appliedProxySig = "";
function redactProxy(uri: string): string {
  try {
    const u = new URL(uri);
    const auth = u.username || u.password ? "***@" : "";
    return `${u.protocol}//${auth}${u.hostname}${u.port ? `:${u.port}` : ""}`;
  } catch {
    return uri.replace(/\/\/([^@]+)@/, "//***@");
  }
}

function chooseFromElectronProxyString(spec: string): string | null {
  // 参考 Chromium 语法：
  // 返回形如 "DIRECT"、"PROXY host:port; DIRECT"、"SOCKS5 host:port; PROXY ..."
  const parts = String(spec || "").split(";").map((s) => s.trim().toUpperCase());
  // 优先 SOCKS5/SOCKS
  for (const p of parts) {
    const m = p.match(/^SOCKS5\s+([^;\s]+)$/) || p.match(/^SOCKS\s+([^;\s]+)$/);
    if (m && m[1]) return `socks5://${m[1]}`;
  }
  // 再尝试 HTTP 代理（PROXY）
  for (const p of parts) {
    const m = p.match(/^PROXY\s+([^;\s]+)$/);
    if (m && m[1]) return `http://${m[1]}`;
  }
  return null;
}

/**
 * 为 Promise 添加超时保护：超时或失败返回 null，避免启动阶段因系统代理解析等操作无限期等待。
 */
async function promiseWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  const ms = Math.max(200, Math.min(10_000, Number(timeoutMs) || 0));
  return await new Promise<T | null>((resolve) => {
    let done = false;
    const finish = (value: T | null) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), ms);
    try { (timer as any).unref?.(); } catch {}
    promise.then((v) => { try { clearTimeout(timer); } catch {} finish(v); }).catch(() => { try { clearTimeout(timer); } catch {} finish(null); });
  });
}

async function detectSystemProxyUrl(): Promise<string | null> {
  try {
    const spec = await resolveSystemProxySpec('https://chatgpt.com');
    if (!spec) return null;
    const uri = chooseFromElectronProxyString(spec);
    return uri;
  } catch {
    return null;
  }
}

/** 按实际目标解析系统代理，避免跨服务误用自动代理规则。 */
async function resolveSystemProxySpec(url: string): Promise<string | null> {
  try {
    const s = session.defaultSession;
    return s ? await promiseWithTimeout(s.resolveProxy(url), 1500) : null;
  } catch {
    return null;
  }
}

const claudeUpdateRuntimes = new Map<string, ProviderRuntimeEnv>();
const checkClaudeUpdate = createClaudeUpdateScheduler((runtime) =>
  runClaudeUpdate(runtime, settings.getSettings().network, resolveSystemProxySpec));

/** 只登记实际启动成功的 Claude 运行环境。 */
function rememberClaudeRuntime(runtime: ProviderRuntimeEnv): void {
  claudeUpdateRuntimes.set(getClaudeUpdateRuntimeKey(runtime), runtime);
}

/** 会话内置更新被隐私选项关闭时，才由应用在后台补上。 */
async function tickClaudeUpdate(): Promise<void> {
  const cfg = settings.getSettings();
  if (cfg.claudeCode?.disableNonessentialTraffic === false) return;
  // shortcut: 自定义启动器可能指向不同的安装；只有能确认其对应标准命令时才自动更新。
  const cli = extractRuntimeCliName(resolveProviderStartupCmdFromSettings(cfg, "claude"));
  const executable = process.platform === "win32" ? cli.toLowerCase() : cli;
  if (executable !== "claude" && executable !== "claude.exe" && executable !== "claude.cmd") return;
  const runtimes = claudeUpdateRuntimes.size
    ? claudeUpdateRuntimes.values()
    : resolveActiveProviderId(cfg) === "claude" ? [resolveProviderRuntimeEnvFromSettings(cfg, "claude")] : [];
  for (const runtime of runtimes) {
    if (!canQueryWslRuntime(runtime.terminal, runtime.distro)) continue;
    if ((process.platform !== "win32" || runtime.terminal === "wsl") && cli !== "claude") continue;
    const result = await checkClaudeUpdate({ ...runtime, executable });
    if (result === "failed") perfLogger.log("[claude] background update failed; will retry");
    if (result) return;
  }
}

async function configureOrUpdateProxy(): Promise<void> {
  try {
    const cfg = settings.getSettings() as any;
    const net = (cfg && cfg.network) ? cfg.network : {};
    let uri: string | null = null;
    let noProxy = String(net.noProxy || process.env.NO_PROXY || '').trim();

    if (net.proxyEnabled === false) {
      // 显式关闭代理
      setGlobalDispatcher(new Agent());
      delete (process as any).env.CODEXFLOW_PROXY;
      delete (process as any).env.HTTPS_PROXY;
      delete (process as any).env.HTTP_PROXY;
      if (noProxy) (process as any).env.NO_PROXY = noProxy; else delete (process as any).env.NO_PROXY;
      const sig = `off|${noProxy}`;
      if (sig !== appliedProxySig) {
        appliedProxySig = sig;
        try { perfLogger.log(`[codex] Proxy disabled`); } catch {}
      }
      return;
    }

    const mode = (net.proxyMode as 'system' | 'custom') || 'system';
    if (mode === 'custom') {
      const raw = String(net.proxyUrl || '').trim();
      if (raw) {
        try { uri = new URL(raw).toString(); } catch { uri = raw; }
      }
    }
    if (!uri) {
      // 环境变量回退
      const envRaw = (process.env.CODEXFLOW_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim();
      if (envRaw) uri = envRaw;
    }
    if (!uri && mode === 'system') {
      uri = await detectSystemProxyUrl();
    }

    if (!uri) {
      // 未检测到代理：使用直连
      setGlobalDispatcher(new Agent());
      const sig = `direct|${noProxy}`;
      if (sig !== appliedProxySig) {
        appliedProxySig = sig;
        try { perfLogger.log(`[codex] Proxy: DIRECT`); } catch {}
      }
      return;
    }

    // 应用代理并同步环境变量（供子进程与 WSL 使用）
    setGlobalDispatcher(new ProxyAgent(uri));
    (process as any).env.CODEXFLOW_PROXY = uri;
    (process as any).env.HTTPS_PROXY = uri;
    (process as any).env.HTTP_PROXY = uri;
    if (noProxy) (process as any).env.NO_PROXY = noProxy; else delete (process as any).env.NO_PROXY;

    const sig = `${uri}|${noProxy}`;
    if (sig !== appliedProxySig) {
      appliedProxySig = sig;
      try { perfLogger.log(`[codex] Using proxy: ${redactProxy(uri)}${noProxy ? ` (NO_PROXY=${noProxy})` : ''}`); } catch {}
    }
  } catch (err) {
    try { perfLogger.log(`[codex] Proxy setup failed: ${err instanceof Error ? err.message : String(err)}`); } catch {}
  }
}

function rectsOverlap(a: Electron.Rectangle, b: Electron.Rectangle): boolean {
  const horizontal = a.x < b.x + b.width && a.x + a.width > b.x;
  const vertical = a.y < b.y + b.height && a.y + a.height > b.y;
  return horizontal && vertical;
}

/**
 * 确保窗口落在可见屏幕范围内（多显示器/分辨率变更后，窗口可能跑到屏幕外）。
 */
function ensureWindowInView(win: BrowserWindow): void {
  try {
    const bounds = win.getBounds();
    const displays = screen.getAllDisplays();
    const visible = displays.some((d) => rectsOverlap(bounds, d.workArea));
    if (visible) return;

    const workArea = screen.getPrimaryDisplay().workArea;
    const width = Math.min(Math.max(bounds.width || 1280, 640), workArea.width);
    const height = Math.min(Math.max(bounds.height || 800, 480), workArea.height);
    const x = workArea.x + Math.floor((workArea.width - width) / 2);
    const y = workArea.y + Math.floor((workArea.height - height) / 2);
    win.setBounds({ x, y, width, height });
    try { perfLogger.log(`[WIN] ensureInView moved bounds=${JSON.stringify({ x, y, width, height })}`); } catch {}
  } catch {}
}

/**
 * 强制显示并聚焦窗口：处理 Windows “从快捷方式以最小化启动”或“未抢到前台”的情况。
 */
function forceShowWindow(win: BrowserWindow, reason: string): void {
  if (win === mainWindow && hiddenToTray && systemTray?.available()) return;
  try {
    const activation = activateWindowPreservingState(win);
    try { perfLogger.log(`[WIN] forceShow reason=${reason} minimized=${activation.wasMinimized ? 1 : 0} visible=${activation.wasVisible ? 1 : 0} fullscreen=${activation.wasFullScreen ? 1 : 0}`); } catch {}
  } catch {}
}

const rendererRecoveryStateByWindow = new WeakMap<BrowserWindow, RendererRecoveryState>();

/**
 * 中文说明：读取窗口恢复状态（按窗口实例隔离），用于控制自动恢复节流与防重入。
 */
function getRendererRecoveryState(win: BrowserWindow): RendererRecoveryState {
  const existing = rendererRecoveryStateByWindow.get(win);
  if (existing) return existing;
  const created: RendererRecoveryState = { attempts: [], unresponsiveTimer: null, cancelReload: null };
  rendererRecoveryStateByWindow.set(win, created);
  return created;
}

/**
 * 中文说明：清理窗口级“无响应超时器”，避免重复触发恢复。
 */
function clearWindowUnresponsiveTimer(win: BrowserWindow): void {
  try {
    const state = rendererRecoveryStateByWindow.get(win);
    if (!state?.unresponsiveTimer) return;
    clearTimeout(state.unresponsiveTimer);
    state.unresponsiveTimer = null;
  } catch {}
}

/**
 * 中文说明：清理窗口恢复状态，防止窗口销毁后残留计时器与闭包引用。
 */
function clearRendererRecoveryState(win: BrowserWindow): void {
  try {
    const state = rendererRecoveryStateByWindow.get(win);
    if (state?.unresponsiveTimer) {
      try { clearTimeout(state.unresponsiveTimer); } catch {}
      state.unresponsiveTimer = null;
    }
    state?.cancelReload?.();
    rendererRecoveryStateByWindow.delete(win);
  } catch {}
}

/**
 * 通知渲染层短时降级重任务，先尝试让页面恢复响应，再进入 reload/recreate 兜底。
 */
function requestRendererLightMode(win: BrowserWindow, reason: string): void {
  try {
    if (win.isDestroyed()) return;
    const wc = win.webContents;
    if (!wc || wc.isDestroyed()) return;
    wc.send("renderer.lightMode", {
      reason: clampLogValue(reason, 160),
      durationMs: RENDERER_LIGHT_MODE_DURATION_MS,
    });
  } catch {}
}

/**
 * 中文说明：裁剪恢复尝试记录，仅保留最近时间窗内的数据。
 */
function pruneRendererRecoveryAttempts(state: RendererRecoveryState, now: number): void {
  const keepAfter = now - RENDERER_RECOVERY_WINDOW_MS;
  state.attempts = state.attempts.filter((ts) => ts >= keepAfter);
}

/**
 * 中文说明：记录一次恢复尝试并返回当前时间窗内的序号（从 1 开始）。
 */
function recordRendererRecoveryAttempt(state: RendererRecoveryState, now: number): number {
  pruneRendererRecoveryAttempts(state, now);
  state.attempts.push(now);
  return state.attempts.length;
}

/**
 * 中文说明：执行渲染层自愈恢复。
 * - 前几次优先 reload（保留 PTY 与当前主进程会话）
 * - 连续失败后重建窗口（处理可能的渲染进程僵死态）
 */
function recoverWindowRenderer(win: BrowserWindow, reason: RendererRecoveryReason, detail?: string): void {
  try {
    if (quitConfirmed) return;
    if (win.isDestroyed() || isRendererRecoveryClosingWindow(win)) return;
    const wc = win.webContents;
    if (!wc || wc.isDestroyed()) return;

    const state = getRendererRecoveryState(win);
    if (state.cancelReload) {
      // 渲染进程退出或页面加载失败，说明这次刷新已经失败，可以立即继续恢复。
      if (reason !== "render-process-gone" && reason !== "did-fail-load") return;
      state.cancelReload();
    }
    clearWindowUnresponsiveTimer(win);

    const now = Date.now();
    const attempt = recordRendererRecoveryAttempt(state, now);
    const action: RendererRecoveryAction = attempt <= RENDERER_RECOVERY_MAX_RELOADS ? "reload" : "recreate";
    const detailText = detail ? ` detail=${clampLogValue(detail, 320)}` : "";
    logWhiteScreenDiagnostic(`[RECOVERY] trigger=${reason} action=${action} attempt=${attempt}${detailText}`);

    if (action === "recreate") {
      recreateWindowForRecovery(win, reason);
      return;
    }

    /** 清除本次刷新自己的监听和计时器。 */
    const release = () => {
      if (state.cancelReload !== release) return;
      state.cancelReload = null;
      clearTimeout(timeout);
      wc.removeListener("did-finish-load", release);
    };
    const timeout = setTimeout(release, RENDERER_RECOVERY_IN_FLIGHT_TIMEOUT_MS);
    timeout.unref();
    state.cancelReload = release;
    wc.once("did-finish-load", release);

    try { wc.reload(); } catch {
      release();
      recreateWindowForRecovery(win, `${reason}:reload-failed`);
    }
  } catch {}
}

/**
 * 在恢复失败时重建窗口，并尽量保留原窗口的几何状态与宿主身份。
 */
function recreateWindowForRecovery(win: BrowserWindow, reason: string): void {
  let recreateStarted = false;
  try {
    const restoreBounds = (() => { try { return win.getBounds(); } catch { return undefined; } })();
    const startMaximized = (() => { try { return win.isMaximized(); } catch { return false; } })();
    const startFullScreen = (() => { try { return win.isFullScreen(); } catch { return false; } })();
    const { windowId, windowMode } = getAppWindowMeta(win);
    logWhiteScreenDiagnostic(`[RECOVERY] recreate reason=${reason}`);
    beginRendererRecoveryWindowRecreate(win, reason);
    recreateStarted = true;
    clearRendererRecoveryState(win);
    try { win.removeAllListeners("close"); } catch {}
    try { win.removeAllListeners("closed"); } catch {}
    try { win.destroy(); } catch {}
    if (mainWindow === win) { mainWindow = null; }
    createWindow({ restoreBounds, startMaximized, startFullScreen, recoveryReason: reason, windowId, windowMode });
  } catch (e) {
    logWhiteScreenDiagnostic(`[RECOVERY] recreate failed reason=${reason} err=${String(e)}`);
  } finally {
    if (recreateStarted) finishRendererRecoveryWindowRecreate(win);
  }
}

/**
 * 中文说明：安装主窗口自愈监听器，覆盖崩溃/卡死/加载失败三类白屏来源。
 */
function installMainWindowSelfHealHooks(win: BrowserWindow): void {
  try {
    const wc = win.webContents;
    const isDevServerMode = !!resolveDevServerUrl(process.argv);
    wc.on("render-process-gone", (_event, details) => {
      const d: any = details as any;
      const crashReason = String(d?.reason || "");
      const exitCode = Number(d?.exitCode ?? 0);
      logWhiteScreenDiagnostic(`[WC] render-process-gone reason=${crashReason} exitCode=${exitCode}`);
      // 渲染进程退出时不会执行 React 的卸载清理，旧详情占用由主进程回收。
      historyDetailService?.closeOwner(wc.id);
      if (crashReason === "clean-exit") return;
      recoverWindowRenderer(win, "render-process-gone", `reason=${crashReason} exit=${exitCode}`);
    });
    wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      const mainFrame = typeof isMainFrame === "boolean" ? isMainFrame : true;
      logWhiteScreenDiagnostic(`[WC] did-fail-load code=${errorCode} desc=${errorDescription} url=${validatedURL} main=${mainFrame ? 1 : 0}`);
      if (!mainFrame) return;
      if (errorCode === -3) return;
      if (isDevServerMode) return;
      const url = String(validatedURL || "");
      if (url.startsWith("devtools://")) return;
      recoverWindowRenderer(win, "did-fail-load", `code=${errorCode} desc=${errorDescription}`);
    });
    wc.on("unresponsive", () => {
      logWhiteScreenDiagnostic("[WC] unresponsive");
      requestRendererLightMode(win, "webContents.unresponsive");
      const state = getRendererRecoveryState(win);
      if (state.unresponsiveTimer) return;
      state.unresponsiveTimer = setTimeout(() => {
        state.unresponsiveTimer = null;
        recoverWindowRenderer(win, "unresponsive-timeout");
      }, RENDERER_UNRESPONSIVE_TIMEOUT_MS);
      try { (state.unresponsiveTimer as any).unref?.(); } catch {}
    });
    wc.on("responsive", () => {
      logWhiteScreenDiagnostic("[WC] responsive");
      clearWindowUnresponsiveTimer(win);
      if (win === mainWindow) deliverProject();
    });
    win.on("closed", () => {
      clearRendererRecoveryState(win);
    });
  } catch {}
}

/**
 * 中文说明：归一化恢复窗口的初始几何信息，避免越界与异常尺寸。
 */
function normalizeRestoreBounds(bounds?: Electron.Rectangle): Electron.Rectangle | null {
  if (!bounds) return null;
  try {
    const width = Math.max(640, Math.min(8000, Math.floor(Number(bounds.width || 0))));
    const height = Math.max(480, Math.min(8000, Math.floor(Number(bounds.height || 0))));
    const x = Math.floor(Number(bounds.x || 0));
    const y = Math.floor(Number(bounds.y || 0));
    if (!isFinite(width) || !isFinite(height) || !isFinite(x) || !isFinite(y)) return null;
    return { x, y, width, height };
  } catch {
    return null;
  }
}

function ensureDetachedDevtoolsInView(): void {
  const wc = mainWindow?.webContents;
  if (!wc) return;
  const devtools = wc.devToolsWebContents;
  if (!devtools) return;
  const devtoolsWindow = BrowserWindow.fromWebContents(devtools);
  if (!devtoolsWindow || devtoolsWindow === mainWindow) return;

  const currentBounds = devtoolsWindow.getBounds();
  const displays = screen.getAllDisplays();
  const visible = displays.some((display) => rectsOverlap(currentBounds, display.workArea));

  if (!visible) {
    const workArea = screen.getPrimaryDisplay().workArea;
    const width = Math.min(Math.max(currentBounds.width || 900, 600), workArea.width);
    const height = Math.min(Math.max(currentBounds.height || 700, 480), workArea.height);
    const x = workArea.x + Math.floor((workArea.width - width) / 2);
    const y = workArea.y + Math.floor((workArea.height - height) / 2);
    devtoolsWindow.setBounds({ x, y, width, height });
  }

  devtoolsWindow.show();
  devtoolsWindow.focus();
}

function resolveAppIcon(): string | undefined {
  try {
    const iconName = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
    if (app.isPackaged) {
      const packagedIcon = path.join(process.resourcesPath, iconName);
      if (fs.existsSync(packagedIcon)) return packagedIcon;
    } else {
      const devIcon = path.join(process.cwd(), 'build', iconName);
      if (fs.existsSync(devIcon)) return devIcon;
    }
    const packagedFallback = path.join(process.resourcesPath, 'icon.png');
    if (app.isPackaged && fs.existsSync(packagedFallback)) return packagedFallback;
    const devFallback = path.join(process.cwd(), 'build', 'icon.png');
    if (!app.isPackaged && fs.existsSync(devFallback)) return devFallback;
  } catch {}
  return undefined;
}

/**
 * 读取应用图标并转为渲染层可直接展示的数据地址。
 */
function resolveAppBrandIconDataUrl(): string | undefined {
  if (cachedAppBrandIconDataUrl !== undefined) return cachedAppBrandIconDataUrl || undefined;
  let dataUrl = "";
  try {
    const iconPath = resolveAppIcon();
    if (iconPath) {
      const image = nativeImage.createFromPath(iconPath);
      const sized = image.isEmpty() ? image : image.resize({ width: 32, height: 32 });
      dataUrl = sized.isEmpty() ? "" : sized.toDataURL();
    }
  } catch {}
  cachedAppBrandIconDataUrl = dataUrl || null;
  return dataUrl || undefined;
}

function resolveRendererEntry(): string {
  const appPath = app.getAppPath();
  const dirBasedHtml = path.join(__dirname, '..', '..', 'web', 'dist', 'index.html');
  const packagedHtml = path.join(appPath, 'web', 'dist', 'index.html');
  const unpackedHtml = path.join(process.resourcesPath, 'app.asar.unpacked', 'web', 'dist', 'index.html');
  const resourcesHtml = path.join(process.resourcesPath, 'web', 'dist', 'index.html');
  const projectHtml = path.join(process.cwd(), 'web', 'dist', 'index.html');
  const candidates = app.isPackaged
    ? [packagedHtml, dirBasedHtml, unpackedHtml, resourcesHtml, projectHtml]
    : [projectHtml, dirBasedHtml, packagedHtml, resourcesHtml];
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate; } catch {}
  }
  // 缺省返回候选列表首项，即便缺失也能让 loadFile 给出明确错误
  return candidates[0] || projectHtml;
}

function ensureWindowsDevShortcut(appUserModelId: string, iconPath?: string) {
  try {
    const startMenuRoot = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const shortcutDir = path.join(startMenuRoot, 'CodexFlow');
    const shortcutPath = path.join(shortcutDir, 'CodexFlow Dev.lnk');
    try { fs.mkdirSync(shortcutDir, { recursive: true }); } catch {}
    const target = process.execPath;
    const cwd = path.dirname(target);
    let current: Electron.ShortcutDetails | null = null;
    try { current = shell.readShortcutLink(shortcutPath); } catch {}
    const shortcutDetails: Electron.ShortcutDetails = {
      appUserModelId,
      target,
      cwd,
      description: 'CodexFlow (Dev)',
    };
    if (iconPath) {
      shortcutDetails.icon = iconPath;
      shortcutDetails.iconIndex = 0;
    }
    const needsUpdate = !current
      || current.target !== shortcutDetails.target
      || current.appUserModelId !== shortcutDetails.appUserModelId
      || (!!shortcutDetails.icon && current.icon !== shortcutDetails.icon);
    if (needsUpdate) {
      const mode: 'create' | 'update' | 'replace' = current ? 'update' : 'create';
      shell.writeShortcutLink(shortcutPath, mode, shortcutDetails);
      try { perfLogger.log(`[notifications] ensure dev shortcut mode=${mode} path=${shortcutPath}`); } catch {}
    }
  } catch (error) {
    try { perfLogger.log(`[notifications] ensure dev shortcut failed: ${String(error)}`); } catch {}
  }
}

function ensureWindowsUserShortcut(appUserModelId: string, iconPath?: string) {
  try {
    const startMenuRoot = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
    const shortcutDir = path.join(startMenuRoot, 'CodexFlow');
    const shortcutPath = path.join(shortcutDir, 'CodexFlow.lnk');
    try { fs.mkdirSync(shortcutDir, { recursive: true }); } catch {}
    const target = process.execPath;
    const cwd = path.dirname(target);
    let current: Electron.ShortcutDetails | null = null;
    try { current = shell.readShortcutLink(shortcutPath); } catch {}
    // 便携测试包退出后可能被删除，不能让它接管仍有效的正式通知入口。
    if (current?.appUserModelId === appUserModelId && current.target && current.target !== target
      && fs.existsSync(current.target)) return;
    const shortcutDetails: Electron.ShortcutDetails = {
      appUserModelId,
      target,
      cwd,
      description: 'CodexFlow',
    };
    if (iconPath) {
      shortcutDetails.icon = iconPath;
      shortcutDetails.iconIndex = 0;
    }
    const needsUpdate = !current
      || current.target !== shortcutDetails.target
      || current.appUserModelId !== shortcutDetails.appUserModelId
      || (!!shortcutDetails.icon && current.icon !== shortcutDetails.icon);
    if (needsUpdate) {
      const mode: 'create' | 'update' | 'replace' = current ? 'update' : 'create';
      shell.writeShortcutLink(shortcutPath, mode, shortcutDetails);
      try { perfLogger.log(`[notifications] ensure user shortcut mode=${mode} path=${shortcutPath}`); } catch {}
    }
  } catch (error) {
    try { perfLogger.log(`[notifications] ensure user shortcut failed: ${String(error)}`); } catch {}
  }
}

function setupWindowsNotifications(): string | undefined {
  if (process.platform !== 'win32') return undefined;
  const appUserModelId = app.isPackaged ? APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
  try { app.setAppUserModelId(appUserModelId); } catch (error) {
    try { perfLogger.log(`[notifications] setAppUserModelId failed: ${String(error)}`); } catch {}
  }
  const iconPath = resolveAppIcon();
  if (!startupUpdate.previewFile) {
    if (!app.isPackaged) ensureWindowsDevShortcut(appUserModelId, iconPath);
    else if (detectEdition() !== "installer") ensureWindowsUserShortcut(appUserModelId, iconPath || process.execPath);
  }
  return appUserModelId;
}

/** 注册通知点击协议，开发模式使用实际应用路径，避免把调试参数误当入口。 */
function registerProtocol(): void {
  try {
    let registered = false;
    if (app.isPackaged) {
      registered = app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
    } else {
      registered = app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [app.getAppPath()]);
    }
    // 与通知模块的 toastXml 保持同一协议，避免后续改动导致 Windows Action Center 无法激活
    try { perfLogger.log(`[notifications] protocol ${PROTOCOL_SCHEME} registered=${registered}`); } catch {}
  } catch (error) {
    try { perfLogger.log(`[notifications] protocol register failed: ${String(error)}`); } catch {}
  }
}

function extractProtocolUrl(argv: string[] | readonly string[] | undefined | null): string | null {
  try {
    if (!argv) return null;
    const prefix = `${PROTOCOL_SCHEME.toLowerCase()}://`;
    for (const arg of argv) {
      if (typeof arg !== 'string') continue;
      if (arg.toLowerCase().startsWith(prefix)) return arg;
    }
  } catch {}
  return null;
}

/** 跨窗口查看原文与通知点击共用已有的标签定位。 */
ipcMain.on("notifications.focusTab", (event, tab) => {
  if (!isAppWindowRequest(event) || typeof tab !== "string" || !tab || tab.length > 512) return;
  const win = terminalWindow(tab);
  if (!win) return;
  activateWindowPreservingState(win);
  safeWindowSend(win, "notifications:focus-tab", { tabId: tab });
});

function focusTabFromProtocol(rawUrl?: string | null) {
  if (!rawUrl) return;
  try {
    const parsed = new URL(rawUrl);
    const intent = parsed.hostname || parsed.pathname.replace(/^\//, '');
    if (intent !== 'focus-tab') return;
    const tabId = parsed.searchParams.get('tabId') ?? parsed.searchParams.get('tab') ?? parsed.searchParams.get('id');
    if (!tabId) return;
    const profile = parsed.searchParams.get("profile");
    if (profile && profile !== instanceProfile.profileId) return;
    const turn = parsed.searchParams.get("turn");
    const win = notificationWindow(tabId, turn === null ? undefined : Number(turn),
      parsed.searchParams.get("provider") ?? undefined, parsed.searchParams.get("session") ?? undefined);
    if (!win) return;
    activateWindowPreservingState(win);
    safeWindowSend(win, "notifications:focus-tab", { tabId });
  } catch (error) {
    try { perfLogger.log(`[notifications] protocol focus failed: ${String(error)}`); } catch {}
  }
}


/**
 * 中文说明：创建主窗口（支持恢复场景下复用原窗口几何状态）。
 */
function createWindow(options?: CreateWindowOptions): void {
  // 图片协议必须先于窗口注册，否则首次打开历史时 Chromium 会报未知协议。
  getHistoryDetailService();
  const windowIcon = resolveAppIcon();
  const restored = normalizeRestoreBounds(options?.restoreBounds);
  const restoreTag = options?.recoveryReason ? ` recovery=${clampLogValue(options.recoveryReason, 80)}` : "";
  const windowId = String(options?.windowId || "").trim() || MAIN_APP_WINDOW_ID;
  const windowMode: AppWindowMode = options?.windowMode === "detached-tab" ? "detached-tab" : "main";
  const isMainAppWindow = windowMode === "main" || windowId === MAIN_APP_WINDOW_ID;
  const useNativeWindowFrame = isMainAppWindow;
  const silent = isMainAppWindow && hiddenToTray && systemTray?.available();
  const deferShowUntilReady = !isMainAppWindow || !!silent;
  try { perfLogger.log(`[WIN] create pid=${process.pid} userData=${app.getPath('userData')}${restoreTag}`); } catch {}

  const win = new BrowserWindow({
    width: restored?.width ?? 1376,
    height: restored?.height ?? 860,
    x: restored?.x,
    y: restored?.y,
    minWidth: 1216,
    minHeight: 760,
    icon: windowIcon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#22272e' : '#ffffff',
    // 主窗口保留系统标题栏；独立标签页由页面顶部栏承载拖动区域。
    frame: useNativeWindowFrame,
    autoHideMenuBar: !useNativeWindowFrame,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      disableDialogs: true,
      preload: path.join(__dirname, 'preload.js'),
      backgroundThrottling: false,
      additionalArguments: [
        `--codexflow-app-boot-id=${CODEXFLOW_APP_BOOT_ID}`,
        `--codexflow-app-window-id=${windowId}`,
        `--codexflow-app-window-mode=${windowMode}`,
      ],
      // 显式允许开发者工具（默认即为 true，此处明确写出以避免歧义）
      devTools: true
    },
    show: !deferShowUntilReady
  });
  appWindowMetaByWindow.set(win, { windowId, windowMode });
  const pageId = win.webContents.id;
  win.webContents.once("destroyed", () => ownership.releaseWindow(pageId));
  if (isMainAppWindow) {
    mainWindow = win;
    win.on("show", () => { hiddenToTray = false; });
    win.on("query-session-end", () => {
      // 其他应用可能取消关机，只有 session-end 才能永久放行退出。
      recordingTray.system("query");
    });
    win.on("session-end", () => { systemEnding = quitConfirmed = recordingTray.system("end"); updateLifecycle?.sessionEnd(); });
    win.webContents.once("did-finish-load", () => updateLifecycle?.mainLoaded());
  }
  const page = win.webContents;
  /** 重载后需重新收到监听就绪和当前页面的标签摘要。 */
  function resetTrayPage() {
    ownership.releaseWindow(pageId);
    trayPages.delete(page);
    staleTasks.add(page);
  }
  page.on("did-start-navigation", event => {
    if (event.isMainFrame && !event.isSameDocument) resetTrayPage();
  });
  page.on("render-process-gone", resetTrayPage);
  page.on("did-stop-loading", () => {
    if (isMainAppWindow) deliverProject();
    flushTrayFocus();
  });
  installWindowInputFocusRecovery(win, desktopHelper);
  try {
    win.on("maximize", () => sendWindowStateChanged(win));
    win.on("unmaximize", () => sendWindowStateChanged(win));
    win.on("enter-full-screen", () => sendWindowStateChanged(win));
    win.on("leave-full-screen", () => sendWindowStateChanged(win));
  } catch {}

  try {
    if (!silent && options?.startMaximized) win.maximize();
    if (!silent && options?.startFullScreen) win.setFullScreen(true);
  } catch {}

  win.webContents.on('devtools-opened', () => {
    setTimeout(() => { try { ensureDetachedDevtoolsInView(); } catch {} }, 0);
  });

  // 安装输入框右键菜单（撤销/重做/剪切/复制/粘贴/全选，支持多语言）
  try { installInputContextMenu(win.webContents); } catch {}

  // 通过响应头补齐部分 CSP 指令（例如 frame-ancestors），避免 meta 方式被 Chromium 忽略
  try { installRendererResponseSecurityHeaders(win.webContents.session); } catch {}
  // 安装渲染崩溃/挂起自愈机制：避免运行中白屏后只能手动重启
  try { installMainWindowSelfHealHooks(win); } catch {}

  // 窗口可见性兜底：避免多开实例“只有进程没窗口”的误感知
  try {
    win.once('ready-to-show', () => {
      try { ensureWindowInView(win); } catch {}
      try { forceShowWindow(win, 'ready-to-show'); } catch {}
      try { sendWindowStateChanged(win); } catch {}
    });
    const t = setTimeout(() => {
      if (deferShowUntilReady) {
        try { forceShowWindow(win, 'delayed-timeout'); } catch {}
        return;
      }
      try { ensureWindowInView(win); } catch {}
      try { forceShowWindow(win, 'timeout'); } catch {}
    }, deferShowUntilReady ? 3000 : 800);
    try { (t as any).unref?.(); } catch {}
  } catch {}

  // 初始按系统主题设置原生主题与标题栏颜色（避免启动阶段因同步设置/WSL 探测阻塞而不出窗口）
  try {
    const fallbackMode: 'light' | 'dark' = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    applyTitleBarTheme(fallbackMode, 'system');
  } catch {}

  const devUrl = resolveDevServerUrl(process.argv);
  const rendererUrl = (() => {
    try {
      if (devUrl) {
        const url = new URL(devUrl);
        url.searchParams.set("windowId", windowId);
        url.searchParams.set("windowMode", windowMode);
        return url.toString();
      }
      return undefined;
    } catch {
      return devUrl;
    }
  })();
  if (DIAG) { try { perfLogger.log(`[WIN] create BrowserWindow devUrl=${devUrl || ''}`); } catch {} }
  if (rendererUrl) {
    if (DIAG) { try { perfLogger.log(`[WIN] loadURL ${rendererUrl}`); } catch {} }
    win.loadURL(rendererUrl);
  } else {
    const entryFile = resolveRendererEntry();
    const search = `windowId=${encodeURIComponent(windowId)}&windowMode=${encodeURIComponent(windowMode)}`;
    if (DIAG) { try { perfLogger.log(`[WIN] loadFile ${entryFile}?${search}`); } catch {} }
    win.loadFile(entryFile, { search: `?${search}` });
  }
  try {
    const cfg = getDebugConfig();
    if (isMainAppWindow && !silent && (!!devUrl || cfg?.global?.openDevtools))
      win.webContents.openDevTools({ mode: 'detach' });
  } catch {}

  // 渲染进程白屏/刷新诊断钩子：默认开启，保证问题发生后 perf.log 可查
  try {
    const wc = win.webContents;
    wc.on('did-start-loading', () => { logWhiteScreenDiagnostic('[WC] did-start-loading'); });
    wc.on('dom-ready', () => { logWhiteScreenDiagnostic('[WC] dom-ready'); });
    wc.on('did-finish-load', () => {
      logWhiteScreenDiagnostic(`[WC] did-finish-load window=${windowId} main=${process.pid} renderer=${wc.getOSProcessId()} electron=${process.versions.electron} chrome=${process.versions.chrome}`);
    });
    wc.on('did-frame-finish-load', (_e, isMain) => { logWhiteScreenDiagnostic(`[WC] did-frame-finish-load main=${isMain}`); });
    wc.on('did-navigate', (_e, url) => { logWhiteScreenDiagnostic(`[WC] did-navigate url=${url}`); });
    wc.on('did-navigate-in-page', (_e, url) => { logWhiteScreenDiagnostic(`[WC] did-navigate-in-page url=${url}`); });
    if (DIAG) {
      wc.on('console-message', ({ level, message, lineNumber: line, sourceId }) => {
        try { perfLogger.log(`[WC.console] level=${level} ${sourceId}:${line} ${message}`); } catch {}
      });
    }
  } catch {}
  try {
    const wc = win.webContents;
    const ownerId = wc.id;
    wc.on("render-process-gone", () => aiBridge.releaseOwner(ownerId));
    wc.once("destroyed", () => aiBridge.releaseOwner(ownerId));
    wc.on("did-start-navigation", ({ url, isSameDocument: isInPlace, isMainFrame }) => {
      if (isMainFrame && !isInPlace) aiBridge.releaseOwner(ownerId);
      if (!isMainFrame) return;
      logWhiteScreenDiagnostic(`[WC] did-start-navigation url=${url} inPlace=${isInPlace ? 1 : 0}`);
    });
    wc.on("will-navigate", ({ url }) => {
      logWhiteScreenDiagnostic(`[WC] will-navigate url=${url}`);
    });
  } catch {}

  // 关闭窗口/退出应用前：若仍有终端会话未关闭，弹窗确认（避免误关导致任务中断）
  win.on("close", (event) => {
    try {
      if (!isMainAppWindow) return;
      if (isRendererRecoveryClosingWindow(win)) {
        logWhiteScreenDiagnostic("[RECOVERY] skip close quit confirm during window recreate");
        return;
      }
      if (quitConfirmed || systemEnding) return;
      event.preventDefault();
      void requestInstanceQuit("close");
    } catch {}
  });

  win.on('closed', () => {
    const meta = getAppWindowMeta(win);
    appWindowMetaByWindow.delete(win);
    if (!quitConfirmed && meta.windowMode === "detached-tab" && meta.windowId !== MAIN_APP_WINDOW_ID) {
      broadcastWindowClosed(win, { windowId: meta.windowId, mode: meta.windowMode });
    }
    if (mainWindow === win) mainWindow = null;
  });
}

// 统一应用标题栏主题色（Windows）
function applyTitleBarTheme(mode: 'light' | 'dark', source?: SettingsThemeSetting) {
  try {
    // 截图、贴图和拖动预览依赖透明背景，换主题时只为应用主窗口着色。
    const windows = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed() && appWindowMetaByWindow.has(win));
    if (windows.length <= 0) return;
    const themeSource: SettingsThemeSetting | undefined = (source === 'light' || source === 'dark' || source === 'system') ? source : undefined;
    if (themeSource) {
      try { nativeTheme.themeSource = themeSource; } catch {}
    }
    const effectiveMode: 'light' | 'dark' = (() => {
      if (themeSource === 'light' || themeSource === 'dark') return themeSource;
      if (themeSource === 'system') {
        return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
      }
      return mode === 'dark' ? 'dark' : 'light';
    })();
    const isDark = effectiveMode === 'dark';
    // 与 web/src/index.css 中的 --cf-app-bg 完全一致（GitHub Primer 配色）
    const bar = isDark ? '#22272e' : '#ffffff';
    const symbols = isDark ? '#adbac7' : '#24292f';
    // 1) 统一系统主题（影响原生菜单/对话框/窗口框架）
    if (!themeSource) {
      try { nativeTheme.themeSource = isDark ? 'dark' : 'light'; } catch {}
    }
    for (const win of windows) {
      // 2) 若启用了 overlay（未来可能切换），也同步覆盖色
      try { (win as any).setTitleBarOverlay?.({ color: bar, symbolColor: symbols, height: 32 }); } catch {}
      // 3) 背景色尽量保持一致（对默认框架影响有限，但无副作用）
      try { win.setBackgroundColor(bar); } catch {}
    }
  } catch {}
}

// IPC: 渲染层请求同步标题栏主题
ipcMain.handle('app.setTitleBarTheme', async (_e, payload: { mode?: string; source?: string } | string) => {
  try {
    let mode: 'light' | 'dark' = 'light';
    let source: SettingsThemeSetting | undefined;
    if (typeof payload === 'string') {
      mode = payload === 'dark' ? 'dark' : 'light';
    } else if (payload && typeof payload === 'object') {
      mode = payload.mode === 'dark' ? 'dark' : 'light';
      if (payload.source === 'light' || payload.source === 'dark' || payload.source === 'system') {
        source = payload.source;
      }
    }
    applyTitleBarTheme(mode, source);
    return { ok: true } as any;
  } catch (e: any) {
    return { ok: false, error: String(e) } as any;
  }
});

/**
 * 创建一个用于承载独立标签页的新窗口，并返回其窗口标识。
 */
ipcMain.handle("app.createDetachedTabWindow", async (_event, placement?: { x?: number; y?: number } | null) => {
  try {
    const requestedWindowId = String((placement as any)?.windowId || "").trim();
    const windowId = requestedWindowId || `detached-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const x = Number((placement as any)?.x);
    const y = Number((placement as any)?.y);
    const restoreBounds = Number.isFinite(x) && Number.isFinite(y)
      ? { x: Math.round(x), y: Math.round(y), width: 1376, height: 860 }
      : undefined;
    createWindow({ windowId, windowMode: "detached-tab", restoreBounds });
    return { ok: true, windowId } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

/**
 * 创建桌面级标签拖拽预览浮层，用于跨出当前应用窗口后继续显示拖拽反馈。
 */
ipcMain.handle("app.createTabDragPreviewWindow", async (event, payload?: unknown) => {
  try {
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const ownerWindowId = ownerWindow ? getAppWindowMeta(ownerWindow).windowId : MAIN_APP_WINDOW_ID;
    return createTabDragPreviewWindow(ownerWindow, ownerWindowId, payload);
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

/**
 * 更新桌面级标签拖拽预览浮层状态。
 */
ipcMain.handle("app.updateTabDragPreviewWindow", async (event, payload?: unknown) => {
  try {
    const obj = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const requestedWindowId = String(obj.windowId || "").trim();
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const ownerWindowId = ownerWindow ? getAppWindowMeta(ownerWindow).windowId : MAIN_APP_WINDOW_ID;
    const fallbackWindowId = tabDragPreviewWindowIdByOwner.get(ownerWindowId) || "";
    const entry = tabDragPreviewWindowsById.get(requestedWindowId || fallbackWindowId);
    if (!entry) return { ok: false, error: "preview-not-found" } as const;
    updateTabDragPreviewWindowEntry(entry, payload);
    return { ok: true } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

/**
 * 关闭桌面级标签拖拽预览浮层。
 */
ipcMain.handle("app.closeTabDragPreviewWindow", async (event, payload?: unknown) => {
  try {
    const obj = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const requestedWindowId = String(obj.windowId || "").trim();
    if (requestedWindowId)
      return { ok: true, closed: closeTabDragPreviewWindowById(requestedWindowId) } as const;
    const ownerWindow = BrowserWindow.fromWebContents(event.sender);
    const ownerWindowId = ownerWindow ? getAppWindowMeta(ownerWindow).windowId : MAIN_APP_WINDOW_ID;
    return { ok: true, closed: closeTabDragPreviewWindowByOwner(ownerWindowId) } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

/**
 * 中文说明：获取 GPU 恢复快照文件路径（按 profile 隔离）。
 */
function getGpuRecoveryFilePath(userDataDir: string): string {
  return path.join(userDataDir, GPU_RECOVERY_FILE);
}

/**
 * 中文说明：读取 GPU 恢复快照；文件缺失或损坏时返回默认值。
 */
function readGpuRecoverySnapshot(userDataDir: string): GpuRecoverySnapshot {
  const fallback: GpuRecoverySnapshot = { lastCrashAt: 0, crashCount: 0, disableUntil: 0 };
  try {
    const p = getGpuRecoveryFilePath(userDataDir);
    if (!fs.existsSync(p)) return fallback;
    const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<GpuRecoverySnapshot>;
    const lastCrashAt = Math.max(0, Number(raw?.lastCrashAt || 0));
    const crashCount = Math.max(0, Number(raw?.crashCount || 0));
    const disableUntil = Math.max(0, Number(raw?.disableUntil || 0));
    if (!isFinite(lastCrashAt) || !isFinite(crashCount) || !isFinite(disableUntil)) return fallback;
    return { lastCrashAt, crashCount, disableUntil };
  } catch {
    return fallback;
  }
}

/**
 * 中文说明：写入 GPU 恢复快照，用于跨重启持久化降级状态。
 */
function writeGpuRecoverySnapshot(userDataDir: string, snapshot: GpuRecoverySnapshot): void {
  try {
    const p = getGpuRecoveryFilePath(userDataDir);
    try { fs.mkdirSync(path.dirname(p), { recursive: true }); } catch {}
    fs.writeFileSync(p, JSON.stringify(snapshot, null, 2), "utf8");
  } catch {}
}

/**
 * 中文说明：记录一次 GPU 崩溃并更新降级状态（连续崩溃将触发“下次启动禁用 GPU”）。
 */
function markGpuCrashAndPersist(userDataDir: string, now = Date.now()): GpuRecoverySnapshot {
  const prev = readGpuRecoverySnapshot(userDataDir);
  const withinWindow = prev.lastCrashAt > 0 && (now - prev.lastCrashAt) >= 0 && (now - prev.lastCrashAt) <= GPU_RECOVERY_WINDOW_MS;
  const crashCount = withinWindow ? prev.crashCount + 1 : 1;
  const disableUntil = crashCount >= GPU_RECOVERY_TRIGGER_COUNT
    ? Math.max(prev.disableUntil, now + GPU_RECOVERY_FORCE_DISABLE_MS)
    : (prev.disableUntil > now ? prev.disableUntil : 0);
  const next: GpuRecoverySnapshot = {
    lastCrashAt: now,
    crashCount: Math.min(99, Math.max(1, crashCount)),
    disableUntil,
  };
  writeGpuRecoverySnapshot(userDataDir, next);
  return next;
}

/**
 * 中文说明：若历史记录命中降级窗口，则在启动早期禁用硬件加速，降低跨屏全屏白屏风险。
 */
function applyGpuFallbackIfArmed(userDataDir: string): void {
  try {
    const byArg = process.argv.some((arg) => String(arg || "").trim().toLowerCase() === "--disable-gpu");
    if (byArg) {
      gpuFallbackActive = true;
      try { perfLogger.log("[GPU] disable-gpu by argv"); } catch {}
      return;
    }
    const snapshot = readGpuRecoverySnapshot(userDataDir);
    const now = Date.now();
    if (!snapshot.disableUntil || snapshot.disableUntil <= now) return;
    try { app.disableHardwareAcceleration(); } catch {}
    try { app.commandLine.appendSwitch("disable-gpu"); } catch {}
    gpuFallbackActive = true;
    const remainMs = Math.max(0, snapshot.disableUntil - now);
    try { perfLogger.log(`[GPU] fallback enabled remainMs=${remainMs}`); } catch {}
  } catch {}
}

/**
 * 中文说明：安装 GPU 进程异常监听，统一记录并触发渲染层自愈恢复。
 */
function installGpuProcessRecoveryHooks(userDataDir: string): void {
  app.on("child-process-gone", (_event, details) => {
    try {
      const d: any = details as any;
      const type = String(d?.type || "").toLowerCase();
      if (type !== "gpu") return;
      const reason = String(d?.reason || "");
      const exitCode = Number(d?.exitCode ?? 0);
      try { perfLogger.log(`[GPU] child-process-gone reason=${reason} exitCode=${exitCode}`); } catch {}
      if (reason === "clean-exit") return;
      const snap = markGpuCrashAndPersist(userDataDir);
      if (snap.disableUntil > Date.now() && !gpuFallbackActive) {
        try { perfLogger.log(`[GPU] fallback armed until=${snap.disableUntil}`); } catch {}
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        recoverWindowRenderer(mainWindow, "gpu-process-gone", `reason=${reason} exit=${exitCode}`);
      }
    } catch {}
  });
}

// Single instance lock
const startupOptionsTestMode = !app.isPackaged && process.env.CODEXFLOW_STARTUP_OPTIONS_TEST === '1';
const isolatedStartup = startupOptionsTestMode || !!startupUpdate.previewFile;
const instanceProfile = applyInstanceProfile();
const loginSupported = app.isPackaged && process.platform === "win32" && !isolatedStartup;
const syncLogin = loginItems(instanceProfile.profileId, loginSupported);
let refreshTaskCounts: ((counts: ReturnType<typeof taskCounts>) => void) | undefined;
/** 标签迁移或重载期间没有持有页面，仍按存活终端统计。 */
function aggregateTasks() {
  const tasks = ownership.tasks();
  systemTray?.tasks(tasks);
  return taskCounts(tasks);
}
/** 主框架以外的页面不参与任务计数。 */
function reportTasks(event: Electron.IpcMainEvent, value: unknown, refresh: (counts: ReturnType<typeof taskCounts>) => void) {
  const page = event.sender;
  if (page.isDestroyed() || !isAppWindowRequest(event) || !Array.isArray(value)) return null;
  refreshTaskCounts = refresh;
  const rows = readTasks(value, tab => ownership.owner(tab) === page.id);
  ownership.rememberTray(page.id, rows);
  staleTasks.delete(page);
  flushTrayFocus();
  if (page === mainWindow?.webContents) deliverProject();
  return aggregateTasks();
}
/** 应用持久化结果并同步所有应用窗口，不向截图页面泄露设置。 */
function applyTraySettings(cfg: AppSettings) {
  const prefs = traySettings(cfg);
  if (!prefs.trayEnabled && hiddenToTray) openMainWindow();
  const changed = recordingTray.disabled !== prefs.shortcutsDisabled;
  systemTray?.configure(prefs, cfg.capture?.shortcuts);
  recordingTray.disabled = prefs.shortcutsDisabled;
  if (changed && mainWindow) {
    const focused = BrowserWindow.getFocusedWindow();
    bindCapture(focused && appWindowMetaByWindow.has(focused) ? focused : mainWindow);
  }
  for (const win of BrowserWindow.getAllWindows()) if (appWindowMetaByWindow.has(win)) safeWindowSend(win, "tray:settings", { ...prefs, capture: cfg.capture });
}
/** 只在正常实例拿锁后接入原生托盘。 */
function setupTray() {
  const cfg = settings.getSettings();
  recordingTray.disabled = !!cfg.shortcutsDisabled;
  if (process.platform !== "win32") return;
  systemTray = createTray({
    icon: resolveAppIcon() || "", profile: instanceProfile.profileId !== "default" || getFeatureFlags().multiInstanceEnabled ? instanceProfile.profileId : "",
    locale: i18n.getCurrentLocale(), open: openMainWindow, quit: () => void requestInstanceQuit("quit"), error: trayError,
    toggle() {
      const shortcutsDisabled = !settings.getSettings().shortcutsDisabled;
      const saved = settings.updateSettings({ shortcutsDisabled });
      applyTraySettings(saved);
      if (saved.shortcutsDisabled !== shortcutsDisabled) trayError(trayLabels(i18n.getCurrentLocale()).settingsFailed);
    },
    focus(row) {
      if (!terminalWindow(row.tab, row.turn)) return false;
      pendingFocus = row;
      flushTrayFocus();
      return true;
    },
    command(command) {
      if (command.action === "settings" || command.action === "history") openMainWindow();
      pendingCommands.push(command);
      deliverProject();
    },
    history: () => getIndexedSummaries(),
    async titles() {
      const titles = await historyCustomTitles.read();
      return item => titles.get(historyCustomTitleKey(item)) || item.agentTitle || item.title;
    },
  });
  sessionEvents.historyChanged = systemTray.refreshRecent;
  i18n.onLocaleChanged(systemTray.locale);
  applyTraySettings(cfg);
  hiddenToTray = !pendingProject && !pendingManualOpen && loginStart && !!cfg.launchAtLogin && !!cfg.hideOnLogin && systemTray.available();
}
ipcMain.on("app.revealCaptureError", event => {
  if (!isAppWindowRequest(event)) return;
  const target = BrowserWindow.fromWebContents(event.sender);
  if (target && (!target.isVisible() || target.isMinimized())) activateWindowPreservingState(target);
});
ipcMain.on("tray.historyScope", (event, args: TrayHistoryScope) => {
  if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame || !systemTray) return;
  try {
    if (!args || !["current_project", "project_group", "all_sessions"].includes(args.scope ?? "")
      || typeof args.favoritesOnly !== "boolean" || ![args.projectWinPath, args.projectWslPath].every(p => p == null || typeof p === "string")
      || ![args.groupProjectWinPaths, args.groupProjectWslPaths].every(paths => Array.isArray(paths) && paths.every(p => typeof p === "string"))) return;
    systemTray.historyScope(historyVisibility(args)?.belongsToScope);
  } catch { systemTray.historyScope(); }
});
ipcMain.on("app.reportReducedMotion", (event, value) => {
  if (event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame && typeof value === "boolean") systemTray?.motion(value);
});
ipcMain.handle("settings.loginStatus", async event => {
  if (!isAppWindowRequest(event)) throw Error("forbidden");
  return { supported: loginSupported, status: await syncLogin(undefined, settings.getSettings().loginPath) };
});
/** 只转发显式指定的项目目录，不从外部参数执行终端命令。 */
function projectArgument(argv: readonly string[]) {
  const index = argv.indexOf("--project");
  const value = index >= 0 ? argv[index + 1] : argv.find(v => v.startsWith("--project="))?.slice(10);
  return value && path.isAbsolute(value) ? path.normalize(value) : undefined;
}
let pendingProject = projectArgument(process.argv);
const pendingCommands: import("./trayState").TrayCommand[] = [];
const trayPages = new WeakSet<Electron.WebContents>();
const staleTasks = new WeakSet<Electron.WebContents>();
let pendingFocus: TrayTask | undefined;
/** 重载期间只保留最后一次定位，发送前重新核验当前窗口与轮次。 */
function flushTrayFocus() {
  if (!pendingFocus) return;
  const { tab, turn } = pendingFocus;
  const win = terminalWindow(tab, turn);
  const page = win?.webContents;
  if (page && (!trayPages.has(page) || staleTasks.has(page) || page.isLoading() || page.isCrashed())) return;
  pendingFocus = undefined;
  if (win) {
    activateWindowPreservingState(win);
    if (safeWindowSend(win, "notifications:focus-tab", { tabId: tab })) return;
  }
  systemTray?.refreshRecent();
  trayError(trayLabels(i18n.getCurrentLocale()).expired);
}
ipcMain.on("tray.ready", event => {
  if (!isAppWindowRequest(event)) return;
  trayPages.add(event.sender);
  if (event.sender === mainWindow?.webContents) deliverProject();
  flushTrayFocus();
});
/** 页面装载期间收到的打开请求在主窗注册监听后依次送达。 */
function deliverProject() {
  if (!mainWindow || mainWindow.isDestroyed() || !trayPages.has(mainWindow.webContents) || isRendererRecoveryClosingWindow(mainWindow) || mainWindow.webContents.isLoading() || mainWindow.webContents.isCrashed()
    || rendererRecoveryStateByWindow.get(mainWindow)?.unresponsiveTimer) return;
  if (pendingProject && safeWindowSend(mainWindow, "tray:command", { action: "project", path: pendingProject })) pendingProject = undefined;
  while (pendingCommands.length && safeWindowSend(mainWindow, "tray:command", pendingCommands[0])) pendingCommands.shift();
}
const loginStart = process.argv.includes("--login-start");
const ignoredLogin = loginStart && normalizeProfileId(parseProfileFromArgv(process.argv)) !== instanceProfile.profileId;
const gotLock = !ignoredLogin && app.requestSingleInstanceLock({ profileId: instanceProfile.profileId } as any);
try { perfLogger.log(`[INSTANCE] pid=${process.pid} profile=${instanceProfile.profileId} userData=${instanceProfile.userDataDir} gotLock=${gotLock ? 1 : 0}`); } catch {}
if (!gotLock) {
  // 锁获取失败：必须尽快退出
  // - 避免残留为无窗口后台进程
  // - 避免被“自动多开”探测误判为成功（否则会只唤醒已有实例，无法继续打开第三/第四个实例）
  try { perfLogger.log(`[INSTANCE] lock denied -> quitting pid=${process.pid}`); } catch {}
  // 立即强制退出（app.quit 在少数环境下可能被句柄拖住）
  try { app.exit(0); } catch {}
  try {
    const t = setTimeout(() => {
      try { process.exit(0); } catch {}
    }, 200);
    try { (t as any).unref?.(); } catch {}
  } catch {}
  try { app.quit(); } catch {}
} else {
  updateLifecycle = registerUpdateIPC({
    mainWindow: () => mainWindow,
    isAppWindow: (win) => appWindowMetaByWindow.has(win),
    activeSessions: () => ptyManager.getActiveSessionCount(),
    args: () => ["--profile", instanceProfile.profileId, "--user-data-dir", instanceProfile.userDataDir],
    locale: () => i18n.getCurrentLocale() || app.getLocale() || "en",
    forceQuit: () => requestInstanceQuit("update"),
  });
  // 启动早期应用 GPU 回退策略（必须在 app.ready 前执行）
  try { applyGpuFallbackIfArmed(instanceProfile.userDataDir); } catch {}
  // 监听 GPU 子进程异常：记录并触发窗口自愈
  try { installGpuProcessRecoveryHooks(instanceProfile.userDataDir); } catch {}
  /**
   * 处理“二次启动”：
   * - 优先处理协议激活（如 Windows 通知点击）
   * - 若启用实验性多实例：当二次启动未指定 `--profile` 时，自动拉起一个新的 profile 实例
   * - 否则聚焦现有窗口（保持单实例体验）
   */
  async function handleSecondInstance(argv: readonly string[], workingDirectory?: string): Promise<void> {
    if (argv.includes("--login-start")) return;
    const url = extractProtocolUrl(argv as any);
    if (url) {
      focusTabFromProtocol(url);
      return;
    }
    try {
      const flags = getFeatureFlags();
      const enabled = !!flags.multiInstanceEnabled;
      if (enabled) {
        const hasProfileArg = stripProfileArgs(argv).length !== argv.length;
        if (!hasProfileArg) {
          // 使用“二次启动”的 argv/cwd 来拉起新实例，避免始终复用首实例的可执行文件/工作目录/资源。
          // 场景：开发者同时保留旧实例运行，再启动新构建版本；若仍用首实例参数拉起，会导致后续实例仍运行旧界面与逻辑。
          const incomingExecPath = (() => {
            try {
              const p = (argv as any)?.[0];
              if (typeof p === "string" && p.trim()) return p.trim();
            } catch {}
            return process.execPath;
          })();
          const execCandidates = (() => {
            const list = [incomingExecPath];
            if (process.execPath && process.execPath !== incomingExecPath) list.push(process.execPath);
            return list;
          })();
          const baseArgs = stripInstanceIsolationArgs((argv as any)?.slice?.(1) || []);
          const spawnCwd = typeof workingDirectory === "string" && workingDirectory.trim().length > 0 ? workingDirectory : undefined;
          const baseUserDataDir = getBaseUserDataDir();
          const candidates = buildAutoProfileCandidates();
          for (const profileId of candidates) {
            const userDataDir = resolveProfileUserDataDir(baseUserDataDir, profileId);
            const spawnArgs = [...baseArgs, "--profile", profileId, "--user-data-dir", userDataDir];
            for (const execPath of execCandidates) {
              try { perfLogger.log(`[INSTANCE] spawn file=${execPath} cwd=${spawnCwd || ""} profile=${profileId} userData=${userDataDir}`); } catch {}
              const launched = await spawnDetachedSafe(execPath, spawnArgs, { timeoutMs: 2000, minAliveMs: 250, windowsHide: true, acceptExit0BeforeMinAliveMs: false, cwd: spawnCwd });
              if (launched) {
                try { perfLogger.log(`[INSTANCE] spawn ok profile=${profileId}`); } catch {}
                return;
              }
            }
            try { perfLogger.log(`[INSTANCE] spawn failed profile=${profileId}`); } catch {}
          }
        }
      }
    } catch {}
    pendingProject = projectArgument(argv) ?? pendingProject;
    deliverProject();
    if (!mainWindow) pendingManualOpen = true;
    openMainWindow();
  }

  app.on("second-instance", (_event, argv, workingDirectory) => {
    void handleSecondInstance(argv as any, workingDirectory);
  });

  app.whenReady().then(async () => {
    void readWindowsDesktopVersion();
    // 恢复可能早于界面加载完成，等主窗口就绪后一次性领取提示。
    const recovery = !isolatedStartup && process.platform === "win32"
      ? import("./recording/session").then(m => m.recoverRecordings()) : Promise.resolve([]);
    ipcMain.handle("capture.takeRecoveryNotices", async event => {
      if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) return [];
      const notices = await recovery;
      if (event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) return [];
      return notices.splice(0);
    });
    if (!isolatedStartup) {
      app.on("browser-window-focus", refreshDueUltrafastCatalogs);
      const claudeUpdateTimer = setInterval(() => void tickClaudeUpdate().catch(() => {}), 60_000);
      claudeUpdateTimer.unref();
      app.once("will-quit", () => clearInterval(claudeUpdateTimer));
    }
    // 加载统一调试配置并建立监听
    try { readDebugConfig(); applyDebugGlobalsFromConfig(); watchDebugConfig(); } catch {}
    try { installMainEventLoopDiagnostics(); } catch {}
    let historySuspendTask: Promise<number> | null = null;
    powerMonitor.on("suspend", () => {
      if (isolatedStartup) return;
      historySuspendTask = pauseHistoryReconciler().catch(() => -1);
    });
    powerMonitor.on("resume", () => {
      if (isolatedStartup) return;
      const pending = historySuspendTask || Promise.resolve(-1);
      historySuspendTask = null;
      void pending.then(async () => await startHistoryIndexer(() => mainWindow)).catch(() => {});
    });
    // Windows：尽早设置 AUMID（建议在创建窗口前完成）
    try {
      if (process.platform === 'win32') {
        const appUserModelId = app.isPackaged ? APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
        if (appUserModelId) app.setAppUserModelId(appUserModelId);
      }
    } catch {}
    try {
      onDebugChanged(() => {
        try { applyDebugGlobalsFromConfig(); } catch {}
        // 主进程 PTY 调试开关热更新
        try { setTermDebug(!!getDebugConfig().terminal.pty.debug); } catch {}
        // 广播给所有窗口
        try { for (const win of BrowserWindow.getAllWindows()) { win.webContents.send('debug:changed'); } } catch {}
        // 仅主窗口响应调试配置自动打开 DevTools，避免独立标签页被调试窗打断。
        try { const cfg = getDebugConfig(); if (cfg?.global?.openDevtools) mainWindow?.webContents.openDevTools({ mode: 'detach' }); } catch {}
      });
    } catch {}
    try { i18n.registerI18nIPC(); } catch {}
    // 构建应用菜单（包含 Toggle Developer Tools）
    try { setupAppMenu(); } catch {}
    // 尽早预读持久化历史摘要；不等待结果，避免延迟窗口创建。
    const startup = settings.getSettings();
    if (loginSupported && startup.launchAtLogin) {
      const status = await syncLogin(true, startup.loginPath);
      if (status === "loginOn" || status === "loginDisabled") settings.updateSettings({ loginPath: process.execPath });
    }
    try { setupTray(); } catch { hiddenToTray = false; trayError(trayLabels(i18n.getCurrentLocale()).unavailable); }
    void ensureHistoryIndexLoaded().then(() => systemTray?.refreshRecent()).catch(() => undefined);
    const appUserModelId = isolatedStartup ? undefined : setupWindowsNotifications();
    try { registerNotificationIPC(() => mainWindow, { tasks: reportTasks, terminalWindow: notificationWindow, appUserModelId, protocolScheme: PROTOCOL_SCHEME, profileId: instanceProfile.profileId }); } catch {}
    try { createWindow(); } catch (e) { if (DIAG) { try { perfLogger.log(`[BOOT] createWindow error: ${String(e)}`); } catch {} } }
    void resumeHistoryDeleteCleanup();
    focusTabFromProtocol(extractProtocolUrl(process.argv));
    // 启动时的耗时初始化放到后台执行：避免新实例因外部命令/代理探测阻塞而“无窗口常驻后台”
    void (async () => {
      // 引导测试只使用隔离的数据目录，不注册通知协议，也不写入真实引擎配置。
      if (isolatedStartup) return;
      try { perfLogger.log(`[BOOT] background init start pid=${process.pid}`); } catch {}
      // 一次性迁移：旧版 settings.json 中的 codexTraceEnabled -> debug.config.jsonc.codex.tuiTrace
      try {
        const s = settings.getSettings() as any;
        if (s.codexUltrafastMenu === true) setImmediate(() => void warmConfiguredCodexUltrafastCatalog({}, s));
        if (Object.prototype.hasOwnProperty.call(s, 'codexTraceEnabled')) {
          const wanted = !!s.codexTraceEnabled;
          const cur = getDebugConfig();
          if (!!cur?.codex?.tuiTrace !== wanted) {
            try { updateDebugConfig({ codex: { tuiTrace: wanted } } as any); } catch {}
          }
          // 清理旧字段：通过将其置为 undefined 来覆盖并从 JSON 中移除
          try { settings.updateSettings({ codexTraceEnabled: undefined } as any); } catch {}
        }
      } catch {}
      // 统一配置/更新全局代理（支持 Codex、fetch 等所有 undici 请求）
      try { await configureOrUpdateProxy(); } catch {}
      try { perfLogger.log(`[BOOT] proxy ready`); } catch {}

      // 通知读取不依赖脚本安装和其它引擎初始化，先并发启动以接收已有会话的完成事件。
      void Promise.allSettled([
        startCodexNotificationBridge(() => mainWindow),
        startClaudeNotificationBridge(() => mainWindow),
        startGeminiNotificationBridge(() => mainWindow),
        startAntigravityNotificationBridge(() => mainWindow),
        startGrokNotificationBridge(() => mainWindow),
      ]);
      registerProtocol();
      try { perfLogger.log(`[BOOT] Using projects implementation: ${PROJECTS_IMPL}`); } catch {}
      if (DIAG) { try { perfLogger.log(`[BOOT] userData=${app.getPath('userData')}`); } catch {} }
      // 首次运行：优先选择 WSL/Ubuntu，其次 PowerShell（不提示安装）
      try { await ensureFirstRunTerminalSelection(); } catch {}
      try { await ensureSettingsAutodetect(); } catch {}
      try { await ensureAllCodexNotifications(); } catch {}
      try { await ensureAllClaudeNotifications(); } catch {}
      try { await ensureAllGeminiNotifications(); } catch {}
      try { await ensureAllAntigravityNotifications(); } catch {}
      try { await ensureAllGrokNotifications(); } catch {}
      if (DIAG) { try { perfLogger.log(`[BOOT] Locale: ${i18n.getCurrentLocale?.()}`); } catch {} }
      // 启动时静默检查更新由渲染进程完成（仅提示，不下载）
      try { setTermDebug(!!getDebugConfig().terminal.pty.debug); } catch {}
      // 启动历史索引器：后台并发解析、缓存、监听变更
      try { purgeHistoryCacheIfOutdated(); } catch {}
      try { await startHistoryIndexer(() => mainWindow); } catch (e) { console.warn('indexer start failed', e); }
      try { startCodexStateRepairOnce('boot'); } catch {}
      // 启动后立刻触发一次 UI 强制刷新，确保首次 ready 后显示索引内容
      try { mainWindow?.webContents.send('history:index:add', { items: [] }); } catch {}
      try { perfLogger.log(`[BOOT] background init done`); } catch {}
    })();
  });

  let indexerStopPromise: Promise<void> | null = null;

  /** 复用同一个索引器停止任务，确保退出流程等待异步缓存刷盘完成。 */
  const stopIndexerAndWait = (): Promise<void> => {
    if (!indexerStopPromise) {
      try {
        indexerStopPromise = stopHistoryIndexer().catch(() => {});
      } catch {
        indexerStopPromise = Promise.resolve();
      }
    }
    return indexerStopPromise;
  };

  const tryStopIndexer = () => {
    void stopIndexerAndWait();
  };

  app.on('before-quit', (event) => {
    try {
      if (isRendererRecoveryRecreateInFlight()) {
        logWhiteScreenDiagnostic("[RECOVERY] skip before-quit terminal confirm during window recreate");
        event.preventDefault();
        return;
      }
      if (!quitConfirmed && !systemEnding) {
        event.preventDefault();
        void requestInstanceQuit("quit");
        return;
      }
    } catch { event.preventDefault(); return; }
    stopSettingsMaintenance();
    disposeAllPtys();
    disposeCodexBridges();
    try { unregisterNotificationIPC({ closeNotifications: true }); } catch {}
    try { stopAntigravityNotificationBridge(); } catch {}
    try { stopGrokNotificationBridge(); } catch {}
    // 主动关闭文件索引 watcher，避免退出阶段残留句柄
    try { (fileIndex as any).setActiveRoots?.([]); } catch {}
    tryStopIndexer();
    try { unwatchDebugConfig(); } catch {}
  });

  app.on('will-quit', () => {
    systemTray?.destroy(true);
    stopSettingsMaintenance();
    try { stopCodexNotificationBridge(); } catch {}
    try { stopClaudeNotificationBridge(); } catch {}
    try { stopGeminiNotificationBridge(); } catch {}
    try { stopAntigravityNotificationBridge(); } catch {}
    try { stopGrokNotificationBridge(); } catch {}
    disposeAllPtys();
    cleanupPastedImages().catch(() => {});
    disposeCodexBridges();
    try { unregisterNotificationIPC({ closeNotifications: true }); } catch {}
    // 主动关闭文件索引 watcher，避免退出阶段残留句柄
    try { (fileIndex as any).setActiveRoots?.([]); } catch {}
    tryStopIndexer();
    try { unwatchDebugConfig(); } catch {}
  });

  // Also hook process-level events so that when Node receives termination signals we attempt cleanup.
  process.on('exit', () => { stopSettingsMaintenance(); disposeAllPtys(); disposeCodexBridges(); try { unregisterNotificationIPC({ closeNotifications: true }); } catch {}; tryStopIndexer(); try { unwatchDebugConfig(); } catch {}; });
  process.on('SIGINT', () => {
    stopSettingsMaintenance();
    disposeAllPtys();
    cleanupPastedImages().catch(() => {});
    disposeCodexBridges();
    try { unregisterNotificationIPC({ closeNotifications: true }); } catch {}
    try { unwatchDebugConfig(); } catch {}
    void stopIndexerAndWait().finally(() => process.exit(0));
  });
  process.on('SIGTERM', () => {
    stopSettingsMaintenance();
    disposeAllPtys();
    cleanupPastedImages().catch(() => {});
    disposeCodexBridges();
    try { unregisterNotificationIPC({ closeNotifications: true }); } catch {}
    try { unwatchDebugConfig(); } catch {}
    void stopIndexerAndWait().finally(() => process.exit(0));
  });
  process.on('uncaughtException', (err) => {
    const pipeError = err as NodeJS.ErrnoException;
    // 对端关闭后的异步写入失败只影响该管道，不能连带关闭全部终端。
    if (pipeError?.code === 'EPIPE' && pipeError.syscall === 'write') {
      try { perfLogger.logAlways(`[PROC] brokenPipe.write ${String(err?.stack || err)}`); } catch {}
      return;
    }
    try { console.error('uncaughtException', err); } catch {}
    try { perfLogger.logAlways(`[PROC] uncaughtException ${String(err?.stack || err)}`); } catch {}
    stopSettingsMaintenance();
    disposeAllPtys();
    disposeCodexBridges();
    try { unregisterNotificationIPC({ closeNotifications: true }); } catch {}
    try { unwatchDebugConfig(); } catch {}
    // 为避免再次被当前监听器拦截，移除所有 uncaughtException 监听后等待缓存刷盘再抛出
    try { process.removeAllListeners('uncaughtException'); } catch {}
    void stopIndexerAndWait().finally(() => {
      try { setImmediate(() => { throw err; }); } catch {}
    });
  });
  if (DIAG) process.on('unhandledRejection', (reason: any) => {
    try { perfLogger.log(`[PROC] unhandledRejection ${String((reason as any)?.stack || reason)}`); } catch {}
  });

  app.on('window-all-closed', () => {
    // On Windows & Linux, quit on all closed
    if (isRendererRecoveryRecreateInFlight()) {
      logWhiteScreenDiagnostic("[RECOVERY] skip app quit during window recreate");
      return;
    }
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

// 应用菜单：显式提供 View -> Toggle Developer Tools，避免依赖平台默认菜单
function setupAppMenu() {
  try {
    const isMac = process.platform === 'darwin';
    const template: Electron.MenuItemConstructorOptions[] = [
      // macOS 标准应用菜单
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
    ];
    // 打包版 Windows/Linux 不保留菜单栏；开发期或 macOS 仍保留调试入口
    if (!app.isPackaged || isMac) {
      template.push(
        {
          label: 'View',
          submenu: [
            { role: 'reload' },
            { role: 'forceReload' },
            { type: 'separator' },
            { role: 'toggleDevTools', accelerator: isMac ? 'Alt+Command+I' : 'Ctrl+Shift+I' },
          ],
        },
        {
          label: 'Window',
          submenu: [
            { role: 'minimize' },
            { role: 'close' },
          ],
        },
        {
          label: 'Help',
          submenu: [
            {
              label: 'Open Perf Log Folder',
              click: () => {
                try { shell.showItemInFolder(path.join(app.getPath('userData'), 'perf.log')); } catch {}
              },
            },
          ],
        },
      );
    }
    if (template.length === 0) {
      Menu.setApplicationMenu(null);
    } else {
      Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    }
  } catch {}
}

/** 安装和提权只接受本应用窗口的主框架请求。 */
function isAppWindowRequest(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean {
  const win = BrowserWindow.fromWebContents(event.sender);
  return !!win && appWindowMetaByWindow.has(win) && event.senderFrame === event.sender.mainFrame;
}

/** 提权仅支持本地 Windows 终端。 */
function allowAdminTerminal(event: Electron.IpcMainInvokeEvent, terminal: TerminalMode): boolean {
  return process.platform === "win32" && ["cmd", "windows", "pwsh"].includes(terminal) && isAppWindowRequest(event);
}

// -------- IPC: PTY bridge (I/O only) --------
ipcMain.handle('pty:open', async (_event, args: {
  admin?: boolean;
  terminal?: TerminalMode; distro?: string; wslPath?: string; winPath?: string; cols?: number; rows?: number; startupCmd?: string; env?: Record<string, string>;
  codexPrimaryCmd?: string; codexResumeFile?: string; claudeResumeId?: string;
  aiSession?: "user" | "child";
  controlId?: string; controlResumeId?: string;
}) => {
  const { controlId, controlResumeId } = args;
  /** 只接受原页面领取、仍由活动终端发起的联动启动。 */
  const authorized = controlId === undefined ? undefined : () => typeof controlId === "string"
    && !_event.sender.isDestroyed() && isAppWindowRequest(_event) && aiBridge.valid(controlId, _event.sender.id);
  if (authorized && !authorized()) return { ok: false, error: "Session ended" };
  // 直接按请求环境启动，Codex 只读取已在后台准备好的清单。
  const requestedTerminal = args?.terminal ? normalizeTerminal(args.terminal) : undefined;
  const requestedDistro = String(args?.distro || "").trim();
  // Antigravity 启用 API Key 时由主进程注入，Key 不经过渲染进程。
  const launch = await applyAntigravityKeyToLaunch({
    terminal: requestedTerminal || settings.getSettings().terminal || 'wsl',
    distro: requestedDistro,
    startupCmd: args?.startupCmd ?? '',
    env: args?.env,
  });
  const isClaude = launch.env?.CLAUDE_CODEXFLOW_PROVIDER_ID === "claude" && !!launch.startupCmd.trim();
  const cfg = isClaude ? settings.getSettings() : undefined;
  const claudeWsl = process.platform === "win32" && (requestedTerminal ?? cfg?.terminal) === "wsl";
  const claudeSession = isClaude ? createClaudeModelSession(launch.startupCmd,
    claudeWsl ? args.wslPath : args.winPath, claudeWsl, requestedDistro, args.claudeResumeId) : undefined;
  const isCodex = !isClaude && launch.env?.CODEXFLOW_NOTIFY_PROVIDER_ID === "codex" && !!launch.startupCmd.trim();
  const codexUltrafast = isCodex && settings.getSettings().codexUltrafastMenu === true;
  const codexCommand = args?.codexPrimaryCmd || launch.startupCmd;
  const notification = !isCodex && launch.startupCmd.trim()
    ? Object.entries(wslProviderNotifications).find(([id, { env }]) => launch.env?.[env] === id) : undefined;
  const wslNotify = notification?.[1];
  const provider = isCodex ? "codex" : notification?.[0];
  if (controlResumeId !== undefined) {
    if (!authorized || !isBuiltInAgentProviderId(provider) || typeof controlResumeId !== "string"
      || !/^[a-z0-9][a-z0-9_-]{0,159}$/i.test(controlResumeId)) return { ok: false, error: "Invalid resume target" };
    if (ownership.tasks().some(task => task.provider === provider && task.session === controlResumeId))
      return { ok: false, error: "Session already open" };
  }
  using access = reserveTerminalOpen(args.winPath || "", controlResumeId && provider + ":" + controlResumeId, authorized);
  if (!access) return { ok: false, error: controlResumeId ? "Session or directory in use" : "WORKTREE_DIRECTORY_IN_USE" };
  const grokWsl = process.platform === "win32" && requestedTerminal === "wsl";
  const grokSession = provider === "grok" ? createGrokModelSession(launch.startupCmd,
    grokWsl ? args.wslPath : args.winPath, grokWsl, requestedDistro) : undefined;
  const admin = args?.admin === true;
  if (admin && !allowAdminTerminal(_event, requestedTerminal ?? "wsl"))
    return { ok: false, error: "Administrator terminal unavailable" };
  const frame = admin ? _event.senderFrame : null;
  const windows = process.platform === "win32";
  const client = path.join(__dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked"), windows ? "cfctl.exe" : "aiControl/client.js");
  const source = BrowserWindow.fromWebContents(_event.sender);
  const control = (args.aiSession === "user" || args.aiSession === "child") && source && appWindowMetaByWindow.has(source)
    && _event.senderFrame === _event.sender.mainFrame && isBuiltInAgentProviderId(provider)
    && settings.getSettings().aiControl === true && fs.existsSync(client)
    ? await aiBridge.prepare(args.aiSession === "child", provider).catch(() => undefined) : undefined;
  let allowHint = !isCodex;
  /** 启动检查、模型回执和清单匹配仍使用原始命令。 */
  const withHint = (cmd: string, terminal?: string) => {
    if (!control || !provider || !allowHint) return cmd;
    // 缺少随包脚本时仍可启动 Claude，保留原生交互和已有通知。
    const hooks = provider === "claude" && !!terminal && fs.existsSync(client + ".json") && fs.existsSync(client + ".cjs");
    const result = withControlHint(cmd, provider, windows, terminal ?? requestedTerminal, hooks);
    if (result !== cmd) control.markHinted(!cmd.includes("--settings") && result.includes("--settings"));
    return result;
  };
  let editor: PromptEditor | undefined;
  const opened = await ptyManager.openWSLConsole({
    admin,
    authorized,
    prepareEditor: windows && !admin && source && isBuiltInAgentProviderId(provider) ? async env => {
      const manual = env.VISUAL || env.EDITOR ? "" : await manualPromptEditor(args.winPath || "").catch(() => "");
      editor = preparePromptEditor(provider, env, manual);
      // 渲染窗口刷新会丢失快捷键查询函数，仍按这个终端启动时的命令识别版本。
      if (editor && provider === "gemini")
        editor.resolveShortcut = async () => (await resolveGeminiExternalEditorShortcut({ terminal: requestedTerminal, startupCmd: launch.startupCmd })).shortcut;
    } : undefined,
    terminal: requestedTerminal,
    distro: requestedDistro,
    wslPath: args?.wslPath,
    winPath: args?.winPath,
    cols: args?.cols ?? 80,
    rows: args?.rows ?? 24,
    startupCmd: withHint(grokSession?.command ?? launch.startupCmd),
    agy: launch.agy,
    env: control ? { ...launch.env, CFCTL: client, CF_LINK: control.link } : launch.env,
    modelProvider: isBuiltInAgentProviderId(provider) ? provider : undefined,
    probeCodexTranscriptJump: isCodex ? (target) => probeCodexTranscriptJump(codexCommand, target) : undefined,
    readModelReceipt: isCodex ? createCodexModelReader(codexCommand, args?.codexResumeFile) : claudeSession?.read ?? grokSession?.read,
    baseEnvironment: cfg ? restoreClaudeProxyEnvironment(process.env) : undefined,
    prepareLaunch: cfg ? (terminal, env) => prepareClaudeLaunch({
      command: withHint(claudeSession?.command ?? launch.startupCmd, terminal), terminal, env,
      network: cfg.network, privacy: cfg.claudeCode?.disableNonessentialTraffic !== false,
      resolveSystemProxy: resolveSystemProxySpec,
    }) : isCodex ? async (terminal, env) => {
      if (control && (!windows || terminal !== "wsl"))
        allowHint = await canHintCodex(args.winPath || "").catch(() => false);
      const notifyEnv = codexLegacyNotifyEnvironment(terminal, requestedDistro, codexCommand);
      const launchEnv = { ...env, ...notifyEnv };
      if (terminal === "wsl")
        launchEnv.WSLENV = appendWslEnv(env.WSLENV, Object.keys(notifyEnv));
      return { startupCmd: launch.startupCmd, env: launchEnv };
    } : undefined,
    onWslStopped: releaseWslPtySession,
    onWslStarted: (id) => {
      const init = Promise.all([
        prepareStartedWslSession(requestedDistro, id, isCodex ? codexCommand : undefined, wslNotify).catch(() => {}),
        control && isCodex ? canHintCodex(args.wslPath || "", requestedDistro).then(ok => { allowHint = ok; }).catch(() => {}) : undefined,
      ]).then(() => {});
      if (!isCodex && !wslNotify) {
        void init;
        return;
      }
      // 避免 WSL 通知文件不可访问时一直等待启动命令。
      return Promise.race([init, new Promise<void>((resolve) => setTimeout(resolve, 5_000).unref())]);
    },
    prepareStartupCommand: isCodex ? (terminal, env, markUltrafast) => {
      const cwd = process.platform !== "win32" ? process.cwd() : terminal === "wsl" ? args?.wslPath : args?.winPath;
      const select = codexUltrafast ? prepareCodexUltrafastStartupCommand({
        terminal, distro: requestedDistro, cwd, env, startupCmd: launch.startupCmd,
      }, args?.codexPrimaryCmd, markUltrafast) : () => launch.startupCmd;
      return () => {
        const original = select();
        const command = withHint(original, terminal);
        if (process.platform !== "win32" || terminal !== "wsl") return command;
        const { CODEXFLOW_NOTIFY_LEGACY } = codexLegacyNotifyEnvironment(terminal, requestedDistro, codexCommand);
        return `export CODEXFLOW_NOTIFY_LEGACY=${CODEXFLOW_NOTIFY_LEGACY}\n${command}`;
      };
    } : undefined,
  }).catch((error: Error) => ({ ok: false as const, error: error.message }));
  if ("ok" in opened) return opened;
  if (authorized && !authorized() || admin && (_event.sender.isDestroyed() || frame !== _event.sender.mainFrame)) {
    ptyManager.close(opened.id);
    return { ok: false, error: authorized ? "Session ended" : "Window closed" };
  }
  if (ptyManager.hasSession(opened.id)) access.bind(opened.id);
  if (provider && source && isBuiltInAgentProviderId(provider) && ptyManager.hasSession(opened.id)) {
    const key = provider === "codex" ? "CODEXFLOW_NOTIFY_TAB_ID" : wslProviderNotifications[provider].env.replace(/PROVIDER_ID$/, "TAB_ID");
    const paths = [args.winPath || "", args.wslPath || ""];
    ownership.open(opened.id, launch.env?.[key] || "", provider, paths, source.webContents.id,
      claudeSession?.id ?? grokSession?.id, provider === "gemini" ? paths.flatMap(deriveGeminiProjectHashCandidatesFromPath) : []);
  }
  if (editor && ptyManager.hasSession(opened.id)) promptEditors.set(opened.id, editor);
  control?.bind(opened.id, ((opened.terminal || requestedTerminal) === "wsl" ? args.wslPath : args.winPath) || "");
  if (isClaude) rememberClaudeRuntime({ terminal: opened.terminal, distro: opened.distro });
  return {
    id: opened.id,
    launchSessionId: claudeSession?.id ?? grokSession?.id,
    terminal: opened.terminal || requestedTerminal,
    distro: opened.distro || requestedDistro,
    fallbackReason: opened.fallbackReason,
  };
});

ipcMain.handle('pty:codexTranscriptJump', async (_e, id: unknown) => {
  const supported = typeof id === "string" && id.length <= 128 ? await ptyManager.getCodexTranscriptJump(id) : undefined;
  return { ok: !!supported, ...supported };
});

/**
 * 中文说明：读取指定 PTY 的尾部输出缓存，用于渲染进程意外 reload/HMR 后恢复终端滚动区。
 * - 若会话不存在返回 ok=false；
 * - maxChars 会被夹紧，避免一次性传输过大导致渲染进程卡顿。
 */
ipcMain.handle('pty:backlog', async (_e, args: { id: string; maxChars?: number }) => {
  try {
    const id = String(args?.id || "").trim();
    if (!id) return { ok: false, error: "missing id" };
    if (!ptyManager.hasSession(id)) return { ok: false, error: "not found" };
    const rawLimit = typeof args?.maxChars === "number" ? args.maxChars : undefined;
    const limit = typeof rawLimit === "number" && Number.isFinite(rawLimit) ? Math.max(0, Math.min(1_200_000, Math.floor(rawLimit))) : undefined;
    const data = ptyManager.getBacklog(id, limit);
    return { ok: true, data: String(data || "") };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/** 快照和实时输出按同一帧的 IPC 顺序送达，只有请求接线的视图接收快照。 */
ipcMain.handle('pty:attach', (event, args: { id?: unknown; ticket?: unknown }) => {
  if (typeof args?.ticket !== "string" || !/^\d{1,10}(?:-\d{1,10}){3}$/.test(args.ticket) || typeof args.id !== "string" || !args.id || args.id.length > 128)
    throw new Error("invalid terminal subscription");
  if (!event.senderFrame) throw new Error("terminal frame unavailable");
  event.senderFrame.send("pty:snapshot:" + args.ticket, ptyManager.snapshotForAttach(args.id), ptyManager.getCodexState(args.id));
});

ipcMain.on('pty:write', (_e, { id, data, user }: { id: string; data: string; user?: boolean }) => {
  if (user) aiBridge.userInput(id, data);
  ptyManager.write(id, data);
});

/** 校验真实终端和文本后，准备一次 Windows 原生整段粘贴。 */
ipcMain.handle("pty:beginNativePaste", (_e, args: { id?: unknown; text?: unknown }) => {
  if (process.platform !== "win32" || typeof args?.id !== "string" || typeof args?.text !== "string" || !ptyManager.hasSession(args.id))
    return { ok: false, error: "invalid-terminal" };
  return terminalClipboardPaste.begin(args.id, args.text);
});

/** 粘贴确认、取消或失败后释放租借，避免覆盖其它终端或用户的新复制。 */
ipcMain.handle("pty:finishNativePaste", (_e, args: { id?: unknown; token?: unknown }) => {
  if (typeof args?.id !== "string" || typeof args?.token !== "string")
    return { ok: false, error: "invalid-paste" };
  return terminalClipboardPaste.finish(args.id, args.token);
});

ipcMain.on('pty:ready', (_e, payload: {
  id?: unknown;
  colors?: { foreground?: unknown; background?: unknown };
}) => {
  const id = String(payload?.id || "").trim();
  const colors = {
    foreground: typeof payload?.colors?.foreground === "string"
      ? payload.colors.foreground.slice(0, 32)
      : undefined,
    background: typeof payload?.colors?.background === "string"
      ? payload.colors.background.slice(0, 32)
      : undefined,
  };
  ptyManager.ready(id, colors);
});

ipcMain.on('pty:resize', (_e, { id, cols, rows }: { id: string; cols: number; rows: number }) => {
  ptyManager.resize(id, cols, rows);
});

ipcMain.on('pty:close', (_e, { id }: { id: string }) => {
  scheduledMessages.cancelForPty(id);
  ptyManager.close(id);
  releaseWslPtySession(id);
});

// 可选：在 resize 期间暂停/恢复数据流，以及与 ConPTY 同步清屏
ipcMain.on('pty:pause', (_e, { id }: { id: string }) => {
  try { ptyManager.pause(id); } catch {}
});
ipcMain.on('pty:resume', (_e, { id }: { id: string }) => {
  try { ptyManager.resume(id); } catch {}
});
ipcMain.on('pty:clear', (_e, { id }: { id: string }) => {
  try { ptyManager.clear(id); } catch {}
});

// File Index API（Windows 侧枚举，结果缓存于内存+磁盘）
ipcMain.handle('fileIndex.ensure', async (_e, { root, excludes }: { root: string; excludes?: string[] }) => {
  try {
    const res = await fileIndex.ensureIndex({ root, excludes });
    return { ok: true, total: res.total, updatedAt: res.updatedAt };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 为外部终端准备 Claude 的单次启动，避免从当前引擎猜测恢复会话的类型。 */
async function prepareExternalClaudeLaunch(command: string, terminal: TerminalMode, cfg: AppSettings, required = false) {
  const base = restoreClaudeProxyEnvironment(process.env);
  return await prepareClaudeLaunch({
    command, terminal, env: terminal === "wsl" ? base : await refreshWindowsEnvironment(base, required),
    network: cfg.network, privacy: cfg.claudeCode?.disableNonessentialTraffic !== false,
    resolveSystemProxy: resolveSystemProxySpec,
  });
}

/** 页面只持有来源标识，实际登录目录及密钥探测结果留在主进程。 */
async function officialLoginSource(provider: "claude" | "gemini" | "antigravity", env: ProviderRuntimeEnv, nativeEnv?: NodeJS.ProcessEnv) {
  const { home, guard, apiKey } = await inspectOfficialLogin(provider, env, nativeEnv);
  if (!await isUsageRuntimeCurrent(env, resolveProviderRuntimeEnv(provider))) throw new Error("登录环境已变更");
  const runtimeId = accountId(provider, env.terminal, env.terminal === "wsl" ? env.distro || "" : "", home);
  return { runtimeId, guard, apiKey: apiKey || (provider === "antigravity" && !!listAntigravityKeyProfiles().activeId) };
}

// 每个设置窗口只保留最近一次登录确认，页面只拿到随机的一次性凭证。
const preparedGrokLogins = new WeakMap<Electron.WebContents, GrokLogin & { ticket: string; expiresAt: number }>();

// 打开外部控制台（根据设置选择 WSL 或 Windows 终端）
ipcMain.handle('utils.openExternalConsole', async (_e, args: { admin?: boolean; terminal?: TerminalMode; wslPath?: string; winPath?: string; distro?: string; startupCmd?: string; title?: string; providerId?: string; source?: "accountLogin"; loginHint?: string; loginTicket?: string; runtimeId?: string }) => {
  let disposeUnopened: (() => Promise<void>) | undefined;
  let isolated: Awaited<ReturnType<typeof createIsolatedCodexLogin>> | undefined;
  try {
    const platform = process.platform;
    const cfg = settings.getSettings();
    const activeProviderId = typeof args?.providerId === "string" ? args.providerId : resolveActiveProviderId(cfg);
    const activeEnv = resolveProviderRuntimeEnvFromSettings(cfg, activeProviderId);
    const defaultStartupCmd = resolveProviderStartupCmdFromSettings(cfg, activeProviderId);

    const terminal = normalizeTerminal((args as any)?.terminal ?? activeEnv.terminal ?? cfg.terminal ?? "wsl");
    const command = String((typeof args?.startupCmd === "string" ? args.startupCmd : defaultStartupCmd) ?? "").trim();
    const codexLogin = args?.source === "accountLogin" && activeProviderId === "codex";
    const prepared = codexLogin ? preparedCodexLogin : undefined;
    if (codexLogin) {
      if (!prepared || prepared.consumed || !isAppWindowRequest(_e) || prepared.senderId !== _e.sender.id
        || prepared.expiresAt <= Date.now() || codexActionBusy || terminal !== activeEnv.terminal
        || (platform === "win32" && terminal !== prepared.terminal) || command !== "codex login" || args.admin) return { ok: false };
      // 同步占用一次性授权，等待期间新备份或换号会替换它。
      prepared.consumed = true;
    }
    const grokLogin = args?.source === "accountLogin" && activeProviderId === "grok";
    const grok = grokLogin ? preparedGrokLogins.get(_e.sender) : undefined;
    if (grokLogin) {
      if (!isAppWindowRequest(_e) || !grok || grok.ticket !== args.loginTicket) return { ok: false };
      preparedGrokLogins.delete(_e.sender);
      if (grok.expiresAt <= Date.now() || command !== "grok login" || args.admin || args.winPath || args.wslPath || args.distro
        || (platform === "win32" && (terminal !== grok.env.terminal || !await isUsageRuntimeCurrent(grok.env, activeEnv)))) return { ok: false };
    }
    // 只信任主进程解析的发行版，页面传回的名称仅用于发现跨环境的旧操作。
    const official = args?.source === "accountLogin" && (activeProviderId === "claude" || activeProviderId === "gemini" || activeProviderId === "antigravity")
      ? activeProviderId : undefined;
    const bound = official && await resolveUsageRuntime(resolveProviderRuntimeEnv(official));
    const loginDistro = bound?.terminal === "wsl" ? bound.distro : grok?.env.terminal === "wsl" ? grok.env.distro : prepared?.runtime.options.wslDistro;
    if (official && bound && (!isAppWindowRequest(_e) || args.admin || args.winPath || args.wslPath || !args.runtimeId
      || command !== { claude: "claude auth login", gemini: "gemini", antigravity: "agy login" }[official]
      || loginDistro !== args.distro || (platform === "win32" && terminal !== bound.terminal))) return { ok: false };

    /** 每次启动、回退和 WSL 放行都检查页面所见来源，失败直接中止。 */
    async function checkOfficialLogin(snapshot?: NodeJS.ProcessEnv) {
      if (!official || !bound) return;
      const source = await officialLoginSource(official, bound, snapshot);
      if (source.apiKey || source.runtimeId !== args.runtimeId || !isAppWindowRequest(_e)) throw new Error("登录环境已变更");
      return source.guard;
    }
    // 仅对官方 Claude 登录预填普通邮箱，特殊字符地址留给用户在登录页输入。
    const rawStartupCmd = args?.source === "accountLogin" && activeProviderId === "claude" && command === "claude auth login"
      && typeof args.loginHint === "string" && args.loginHint.length <= 254 && /^[a-zA-Z0-9][a-zA-Z0-9._+-]*@[a-zA-Z0-9.-]+$/.test(args.loginHint)
      ? command + " --email " + args.loginHint : command;
    const requestedDistro = (() => {
      if (args?.source === "accountLogin") return loginDistro || activeEnv.distro || "";
      const raw = (typeof args?.distro === "string" && args.distro.trim().length > 0)
        ? args.distro
        : (activeEnv.distro || cfg.distro || "Ubuntu-24.04");
      return String(raw || "").trim() || "Ubuntu-24.04";
    })();
    const title = (() => {
      const explicit = String((args as any)?.title || "").trim();
      if (explicit) return explicit;
      if (activeProviderId === "codex") return "Codex";
      if (activeProviderId === "claude") return "Claude";
      if (activeProviderId === "gemini") return "Gemini";
      if (activeProviderId === "terminal") return "Terminal";
      return activeProviderId || "Codex";
    })();

    const extLog = (msg: string) => {
      // 默认关闭：仅在 debug.config.jsonc 启用 global.diagLog 时记录
      if (!DIAG) return;
      try { perfLogger.log(msg); } catch {}
    };
    try {
      const rawWin = String(args?.winPath ?? '');
      const rawWsl = String(args?.wslPath ?? '');
      extLog(`[external] openExternalConsole req platform=${platform} terminal=${terminal} distro=${requestedDistro} title=${title} provider=${activeProviderId} winPath='${rawWin}' wslPath='${rawWsl}' startupLen=${rawStartupCmd.length}`);
    } catch {}

    const admin = args?.admin === true;
    if (admin && !allowAdminTerminal(_e, terminal)) return { ok: false, error: "Administrator terminal unavailable" };
    const guardKey = [
      admin,
      platform,
      terminal,
      requestedDistro,
      String(args?.wslPath || ''),
      String(args?.winPath || ''),
      title,
      rawStartupCmd,
      prepared?.runtime.runtimeId,
    ].join("|");
    if (!prepared && !grok && !official && shouldSkipExternalConsoleLaunch(guardKey)) return { ok: true, skipped: true } as const;
    const launch = activeProviderId === "claude" && rawStartupCmd
      ? await prepareExternalClaudeLaunch(rawStartupCmd, terminal, cfg, !!official) : undefined;
    // Linux 官方登录始终交给 Bash，即使旧设置里仍选了 PowerShell。
    if (prepared) {
      await checkCodexLogin(prepared);
      const shell = platform !== "win32" ? "linux" : terminal === "wsl" || terminal === "cmd" ? terminal : "windows";
      isolated = await createIsolatedCodexLogin(prepared.runtime, prepared.source, shell);
    }
    const startupCmd = isolated?.command ?? (activeProviderId === "gemini" && (terminal === "windows" || terminal === "pwsh") && !(official && platform === "linux")
      ? geminiPowerShellCommand(rawStartupCmd) : launch?.startupCmd ?? rawStartupCmd);
    // 外部终端也要能找到本次新装的引擎，保留 Claude 已准备好的环境。
    const environment = launch?.env ?? (!prepared && !grok && platform === "win32" && terminal !== "wsl" && rawStartupCmd && isBuiltInAgentProviderId(activeProviderId)
      ? await refreshWindowsEnvironment(process.env, !!official) : undefined);
    const loginGuard = official && await checkOfficialLogin(environment);
    const wtOptions = environment ? { ...WT_VISIBLE_SPAWN_OPTS, environment } : WT_VISIBLE_SPAWN_OPTS;
    /** 登录目录、密钥探测和子进程共用本次启动的环境，文件读取后再检查授权是否仍有效。 */
    async function checkCodexLogin(login: NonNullable<typeof prepared>, completing = false) {
      const env = platform === "win32" && terminal !== "wsl" ? await refreshWindowsEnvironment(process.env, true) : undefined;
      const runtime = await resolveCodexActionRuntime(deriveCodexBridgeDescriptor(cfg), env);
      if (runtime.runtimeId !== login.runtime.runtimeId || !await canUseCodexSubscription(runtime, env))
        throw new Error("登录环境已变更");
      const source = await codexLoginSource(runtime.authJsonPath);
      if (source.fingerprint !== login.source.fingerprint || source.configHash !== login.source.configHash
        || preparedCodexLogin !== login || (!completing && (codexActionBusy || login.expiresAt <= Date.now())) || !isAppWindowRequest(_e)
        || resolveProviderRuntimeEnv("codex").terminal !== login.terminal || resolveCodexBridgeTarget().key !== runtime.key)
        throw new Error("登录授权或运行环境已变更");
      return env;
    }
    let attempted = false;
    /** 只有启动器失败才允许回退，授权失效时直接结束整个请求。 */
    const spawnConsole: typeof spawnDetachedSafe = async (file, argv, options) => {
      /** Bash -c 仍会读取 BASH_ENV，只从本次登录的最终环境副本中移除它。 */
      function spawnLogin(env?: NodeJS.ProcessEnv) {
        if (platform === "linux") {
          env = { ...(env ?? process.env) };
          delete env.BASH_ENV;
        }
        return spawnDetachedSafe(file, argv, { ...options, environment: env });
      }
      if (grok) return grok.run(env => {
        if (grok.expiresAt <= Date.now()) throw new Error("GROK_ACCOUNT_UNAVAILABLE");
        return spawnLogin(env);
      });
      if (prepared) {
        const env = await checkCodexLogin(prepared);
        if (!attempted && shouldSkipExternalConsoleLaunch(guardKey)) throw new Error("请勿重复打开登录窗口");
        attempted = true;
        return spawnLogin(env);
      }
      if (official) {
        const env = loginGuard ? environment : official === "claude"
          ? (await prepareExternalClaudeLaunch(rawStartupCmd, terminal, cfg, true)).env
          : await refreshWindowsEnvironment(process.env, true);
        await checkOfficialLogin(env);
        if (!attempted && shouldSkipExternalConsoleLaunch(guardKey)) throw new Error("请勿重复打开登录窗口");
        attempted = true;
        return spawnLogin(env);
      }
      return spawnDetachedSafe(file, argv, options);
    };
    let launchedDistro: string | undefined;
    /** 仅在成功打开终端后，登记这一套 Claude 安装。 */
    const opened = () => {
      if (launch) rememberClaudeRuntime({ terminal, distro: launchedDistro });
      if (prepared && isolated) {
        const session = isolated;
        isolated = undefined;
        // 浏览器授权期间不占用账号操作锁。新的登录、切换或关闭窗口都会取消本次提交。
        void (async () => {
          if (!await session.wait(() => preparedCodexLogin === prepared && !_e.sender.isDestroyed()) || codexActionBusy) return;
          codexActionBusy = true;
          try {
            if (!await session.commit(() => checkCodexLogin(prepared, true))) return;
            resetCodexAccountBridge(prepared.runtime);
            inspectedCodexDaemons = new WeakMap();
            pendingDaemonChecks.add(prepared.runtime.runtimeId);
          } finally { codexActionBusy = false; }
          // 只有主进程确认新登录已生效，才通知界面更新。
          try { _e.sender.send("codex:loginComplete"); } catch {}
          await session.acknowledge();
        })().finally(async () => {
          if (preparedCodexLogin === prepared) preparedCodexLogin = undefined;
          await session.dispose();
        }).catch(() => {});
      }
      return { ok: true } as const;
    };

    if (platform === 'win32' && (terminal === 'windows' || terminal === 'pwsh' || terminal === 'cmd')) {
      // 计算工作目录：优先使用 winPath，其次从 wslPath 推导
      let cwd = String(args?.winPath || '').trim();
      const wslPathRaw = String(args?.wslPath || '').trim();
      if (!cwd && wslPathRaw) {
        const m = wslPathRaw.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
        if (m) cwd = `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
        if (!cwd) { try { cwd = wsl.wslToUNC(wslPathRaw, requestedDistro); } catch {} }
      }
      try { cwd = wsl.normalizeWinPath(cwd); } catch {}
      if (!cwd) { try { cwd = require('node:os').homedir(); } catch { cwd = process.cwd(); } }
      extLog(`[external] windows-shell cwd='${cwd}'`);

      if (terminal === 'cmd') {
        const resolvedShell = await resolveWindowsShell('cmd');
        const hasStartupCmd = startupCmd.trim().length > 0;
        const cmdArgs = hasStartupCmd ? ['/d', '/v:off', '/k', startupCmd] : ['/d', '/v:off'];
        if (admin) {
          const result = await openAdminExternal(resolvedShell.command, cmdArgs, cwd, environment);
          return result.ok ? opened() : result;
        }
        const wtArgs = ['-w', '0', 'new-tab', '--title', title, '--startingDirectory', cwd, '--', resolvedShell.command, ...cmdArgs];
        {
          const ok = await spawnConsole('wt.exe', wtArgs, wtOptions);
          extLog(`[external] launch wt.exe(cmd) ok=${ok ? 1 : 0}`);
          if (ok) return opened();
        }
        {
          const ok = await spawnConsole('WindowsTerminal.exe', wtArgs, wtOptions);
          extLog(`[external] launch WindowsTerminal.exe(cmd) ok=${ok ? 1 : 0}`);
          if (ok) return opened();
        }
        {
          const cmdExe = resolveSystemBinary('cmd.exe');
          const ok = await spawnConsole(cmdExe, ['/c', 'start', '', resolvedShell.command, ...cmdArgs], { windowsHide: false, cwd, environment });
          extLog(`[external] launch cmd.exe(start cmd.exe) ok=${ok ? 1 : 0}`);
          if (ok) return opened();
        }
        return { ok: false, error: 'failed to launch external CMD console' } as const;
      }

      // 优先 Windows Terminal
      const resolvedShell = await resolveWindowsShell(terminal === 'pwsh' ? 'pwsh' : 'windows');
      // PowerShell 字符串经常包含引号与分号；为彻底避免转义问题，改用 -EncodedCommand（UTF-16LE -> Base64）
      const toPsEncoded = (s: string) => Buffer.from(s, 'utf16le').toString('base64');
      const hasStartupCmd = startupCmd.trim().length > 0;
      // 使用 Windows Terminal：指定起始目录，由 WT 负责切换目录；PowerShell 仅执行命令
      // 必须加入 `--`，将后续命令行完整传入新标签，而不被 wt 解析
      // 打包版从资源管理器启动时没有父控制台，需要显式禁用 windowsHide 确保 WT 窗口可见
      const shellArgs = ['-NoExit', '-NoProfile'];
      if (hasStartupCmd) shellArgs.push('-EncodedCommand', toPsEncoded(startupCmd));
      if (admin) {
        const result = await openAdminExternal(resolvedShell.command, shellArgs, cwd, environment);
        return result.ok ? opened() : result;
      }
      const wtArgs = ['-w', '0', 'new-tab', '--title', title, '--startingDirectory', cwd, '--', resolvedShell.command, ...shellArgs];
      {
        const ok = await spawnConsole('wt.exe', wtArgs, wtOptions);
        extLog(`[external] launch wt.exe ok=${ok ? 1 : 0}`);
        if (ok) return opened();
      }
      {
        const ok = await spawnConsole('WindowsTerminal.exe', wtArgs, wtOptions);
        extLog(`[external] launch WindowsTerminal.exe ok=${ok ? 1 : 0}`);
        if (ok) return opened();
      }
      // 回退：cmd /c start 一个 PowerShell 窗口，使用 -EncodedCommand，先切换目录再执行
      const psScript = hasStartupCmd
        ? `Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'; ${startupCmd}`
        : `Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'`;
      const psEncoded = toPsEncoded(psScript);
      // 注意：cmd 的 start 需要显式传入“窗口标题”参数；最稳妥的方式是传空标题 `""`，避免把第一个参数当作命令执行。
      // 例如：start Codex wsl.exe ... 会错误地执行 codex，并把后续参数（含 -d）传给 codex。
      {
        const cmdExe = resolveSystemBinary('cmd.exe');
        const ok = await spawnConsole(cmdExe, ['/c', 'start', '', resolvedShell.command, '-NoExit', '-NoProfile', '-EncodedCommand', psEncoded], { windowsHide: false, environment });
        extLog(`[external] launch cmd.exe(start ${resolvedShell.command}) ok=${ok ? 1 : 0}`);
        if (ok) return opened();
      }
      return { ok: false, error: 'failed to launch external Windows console' } as const;
    }

    // 否则：WSL 路径与逻辑（优先使用 wsl.exe --cd，参考“新建代理”的定位策略）
    let wslCwd = "";
    let wslCwdSource = "";
    const rawWinPath = String(args?.winPath || "").trim().replace(/\\n/g, "").replace(/\r?\n/g, "").replace(/^"|"$/g, "").trim();
    const rawWslPath = String(args?.wslPath || "").trim().replace(/\\n/g, "").replace(/\r?\n/g, "").replace(/^"|"$/g, "").trim();
    const normalizedWinPath = platform === "win32" ? wsl.normalizeWinPath(rawWinPath) : rawWinPath;
    const normalizedWslWinLike = (platform === "win32" && rawWslPath && !rawWslPath.startsWith("/")) ? wsl.normalizeWinPath(rawWslPath) : rawWslPath;

    if (rawWslPath && rawWslPath.startsWith("/")) {
      wslCwd = rawWslPath;
      wslCwdSource = "args.wslPath(posix)";
    } else if (rawWslPath === "~") {
      wslCwd = "~";
      wslCwdSource = "args.wslPath(~)";
    } else if (platform === "win32") {
      // 兼容：wslPath 误填入 Windows/UNC/PowerShell 路径
      try {
        const fromWslArg = rawWslPath ? wsl.winToWsl(normalizedWslWinLike, requestedDistro) : "";
        if (fromWslArg && fromWslArg.startsWith("/")) {
          wslCwd = fromWslArg;
          wslCwdSource = "args.wslPath(winToWsl)";
        }
      } catch {}
      if (!wslCwd && normalizedWinPath) {
        try {
          const fromWinArg = wsl.winToWsl(normalizedWinPath, requestedDistro);
          if (fromWinArg && fromWinArg.startsWith("/")) {
            wslCwd = fromWinArg;
            wslCwdSource = "args.winPath(winToWsl)";
          }
        } catch {}
      }
    } else {
      // 非 Windows：保持原样（主要用于开发调试）
      if (rawWslPath) { wslCwd = rawWslPath; wslCwdSource = "args.wslPath(raw)"; }
      else if (normalizedWinPath) { wslCwd = normalizedWinPath; wslCwdSource = "args.winPath(raw)"; }
    }
    if (!wslCwd) { wslCwd = "~"; wslCwdSource = "fallback(~)"; }

    // 注意：避免在这里拼接 `;`，否则 Windows Terminal `wt.exe` 可能把 `;` 当作命令分隔符解析。
    // 同时：即使 `--cd` 未生效，也要通过 bash 内部再次 `cd`，避免落在应用工作目录。
    const cdCmd = (wslCwd && wslCwd !== '~')
      ? `cd -- '${wslCwd.replace(/'/g, "'\\''")}' 2>/dev/null || cd ~`
      : 'cd ~';
    // 关键：不要把 cd 放在 `(...)` 子 shell 中，否则目录切换不会影响后续命令
    // 使用换行分隔命令，避免引入 `;`（Windows Terminal 可能把 `;` 当作分隔符解析）
    const bashScript = startupCmd ? `${cdCmd}\n${startupCmd}\nexec bash` : `${cdCmd}\nexec bash`;
    extLog(`[external] wsl-shell cwd='${wslCwd}' source=${wslCwdSource}`);

    if (platform === 'win32') {
      const hasDistro = requestedDistro && (() => { try { return wsl.distroExists(requestedDistro); } catch { return false; } })();
      if (args?.source === "accountLogin" && requestedDistro && !hasDistro)
        return { ok: false, error: "WSL 发行版不可用" } as const;
      launchedDistro = hasDistro ? requestedDistro : undefined;
      const distroArgv = hasDistro ? ['-d', requestedDistro] as string[] : [];
      // 若 Windows 侧目录不存在，则不传 --cd，避免 WSL 输出 chdir failed 噪声；目录切换由 bashScript 兜底
      const shouldUseCdArgv = (() => {
        try {
          if (!wslCwd || wslCwd === '~') return false;
          if (!normalizedWinPath) return true; // 无法校验，保守传入
          // 仅对盘符路径做存在性校验
          if (!/^[A-Za-z]:\\/.test(normalizedWinPath)) return true;
          return fs.existsSync(normalizedWinPath);
        } catch {
          return true;
        }
      })();
      const cdArgv = shouldUseCdArgv ? ['--cd', wslCwd] as string[] : [];
      const wslExe = resolveSystemBinary('wsl.exe');
      const powershellExe = resolveSystemBinary('powershell.exe');
      // 官方登录不安装会修改原 config.toml 的会话通知，仍使用发行版和登录环境握手。
      const codexCommand = activeProviderId === "codex" && !prepared ? startupCmd : "";
      const external = await createWslExternalConsole(wslExe, [...distroArgv, ...cdArgv], cdCmd, startupCmd, !!codexCommand, prepared?.runtime.authJsonPath, grok, loginGuard);
      if (grok || prepared || official) disposeUnopened = external.dispose;
      /** 终端提供运行中的进程和发行版后，注册历史与通知并放行首条命令。 */
      const openedWsl = async () => {
        const handshake = external.waitUntilReady();
        if (grok || loginGuard || prepared) {
          try {
            const distro = await handshake;
            if (distro.toLowerCase() !== loginDistro?.toLowerCase() || !external.isActive()) throw new Error();
            /** 只给仍在等待本次登录的进程放行。 */
            const release = async () => {
              if (!external.isActive() || (grok && grok.expiresAt <= Date.now())) throw new Error();
              await external.release("0");
            };
            if (grok) await grok.run(release);
            else {
              if (prepared) await checkCodexLogin(prepared);
              else await checkOfficialLogin();
              await release();
            }
          } catch {
            await external.release(null);
            return { ok: false } as const;
          }
        }
        void (async () => {
          const distro = await handshake;
          if (!distro || !external.isActive()) return;
          const key = distro.toLowerCase();
          const sessions = wslExternalSessions.get(key) ?? new Set<() => boolean>();
          sessions.add(external.isActive);
          wslExternalSessions.set(key, sessions);
          let ready = false;
          try {
            ready = await prepareWslSessionNotifications(distro, external.isActive, codexCommand, undefined, true);
          } finally {
            if (codexCommand) {
              const { CODEXFLOW_NOTIFY_LEGACY } = codexLegacyNotifyEnvironment("wsl", distro, codexCommand);
              await external.release(ready ? CODEXFLOW_NOTIFY_LEGACY : null);
            }
          }
        })().catch(() => {});
        return opened();
      };
      // 同理：禁用 windowsHide，避免 WT 在 GUI 场景下被隐藏
      const wtArgs = ['-w', '0', 'new-tab', '--title', title, '--', powershellExe, ...external.launcherArgs];
      for (const terminalExe of ['wt.exe', 'WindowsTerminal.exe']) {
        const ok = await spawnConsole(terminalExe, wtArgs, wtOptions);
        extLog(`[external] launch ${terminalExe}(wsl) ok=${ok ? 1 : 0}`);
        if (ok) return await openedWsl();
      }
      const psArgumentLine = external.launcherArgs
        .map(quoteWindowsNativeArgument).join(" ").replace(/'/g, "''");
      const psExe = powershellExe.replace(/'/g, "''");
      const psCmd = `Start-Process -FilePath '${psExe}' -ArgumentList '${psArgumentLine}' -WindowStyle Normal`;
      {
        const psEncoded = Buffer.from(psCmd, 'utf16le').toString('base64');
        const ok = await spawnConsole(powershellExe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', psEncoded], { windowsHide: false, environment });
        extLog(`[external] launch powershell.exe(Start-Process wsl) ok=${ok ? 1 : 0}`);
        if (ok) return await openedWsl();
      }
      // cmd start 同样需要显式传入空标题 `""`，避免把第一个参数当作命令执行
      {
        const cmdExe = resolveSystemBinary('cmd.exe');
        const ok = await spawnConsole(cmdExe, ['/c', 'start', '', powershellExe, ...external.launcherArgs], { windowsHide: false, environment });
        extLog(`[external] launch cmd.exe(start wsl.exe) ok=${ok ? 1 : 0}`);
        if (ok) return await openedWsl();
      }
      await external.dispose();
      return { ok: false, error: 'failed to launch external WSL console' } as const;
    }

    // 官方登录沿用已核对的环境，避免登录脚本再次覆盖目录或加载密钥。
    const shellMode = prepared || grok || official ? "-c" : "-lc";
    const candidates: Array<{ cmd: string; args: string[] }> = [
      { cmd: 'x-terminal-emulator', args: ['-e', 'bash', shellMode, bashScript] },
      { cmd: 'gnome-terminal', args: ['--', 'bash', shellMode, bashScript] },
      { cmd: 'konsole', args: ['-e', 'bash', shellMode, bashScript] },
      { cmd: 'xterm', args: ['-e', 'bash', shellMode, bashScript] },
    ];
    for (const c of candidates) {
      if (await spawnConsole(c.cmd, c.args, { cwd: process.env.HOME, environment })) return opened();
    }
    return { ok: false, error: 'no terminal available' } as const;
  } catch (e: any) {
    await disposeUnopened?.();
    if (args?.source === "accountLogin" && (args.providerId === "grok" || args.providerId === "codex")) return { ok: false } as const;
    return { ok: false, error: String(e?.message || e) } as const;
  } finally {
    await isolated?.dispose().catch(() => {});
  }
});
ipcMain.handle('fileIndex.candidates', async (_e, { root }: { root: string }) => {
  try {
    const items = fileIndex.getAllCandidates(root);
    return { ok: true, items };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

// @ 搜索：主进程侧只返回 topN，避免把全量候选传到渲染进程导致卡顿/崩溃
ipcMain.handle('fileIndex.searchAt', async (_e, args: { root: string; query: string; scope?: 'all' | 'files' | 'dirs' | 'rule'; limit?: number; excludes?: string[] }) => {
  try {
    const root = String((args as any)?.root || '').trim();
    if (!root) return { ok: true, items: [], total: 0, updatedAt: Date.now() };
    const query = String((args as any)?.query || '');
    const scope = (args as any)?.scope;
    const limit = (args as any)?.limit;
    const excludes = Array.isArray((args as any)?.excludes) ? (args as any).excludes : undefined;
    const res = await (fileIndex as any).searchAt({ root, query, scope, limit, excludes });
    return { ok: true, ...res };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('fileIndex.activeRoots', async (event, { roots }: { roots: string[] }) => {
  try {
    const list = Array.isArray(roots) ? roots.filter((x) => typeof x === 'string') : [];
    const senderId = (event as any)?.sender?.id;
    if (typeof senderId !== 'number') {
      const res = (fileIndex as any).setActiveRoots ? (fileIndex as any).setActiveRoots(list) : { closed: 0, remain: 0, trimmed: 0 };
      return { ok: true, ...res };
    }

    // 记录当前窗口的活跃根集合，并在窗口销毁时自动移除，避免跨窗口互相“清空” watcher
    activeRootsBySender.set(senderId, new Set(list));
    if (!activeRootsSenderHooked.has(senderId)) {
      activeRootsSenderHooked.add(senderId);
      try {
        (event as any)?.sender?.once?.('destroyed', () => {
          activeRootsBySender.delete(senderId);
          activeRootsSenderHooked.delete(senderId);
          try { applyMergedActiveRoots(); } catch {}
        });
      } catch {}
    }

    const res = applyMergedActiveRoots();
    return { ok: true, ...res };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('gitRepoWatch.activeRoots', async (event, { roots }: { roots: string[] }) => {
  try {
    const list = Array.isArray(roots) ? roots.filter((x) => typeof x === 'string') : [];
    const senderId = (event as any)?.sender?.id;
    if (typeof senderId !== 'number')
      return { ok: true, ...(await applyMergedGitRepoRootsAsync()) };

    activeRepoRootsBySender.set(senderId, new Set(list));
    if (!activeRepoRootsSenderHooked.has(senderId)) {
      activeRepoRootsSenderHooked.add(senderId);
      try {
        (event as any)?.sender?.once?.('destroyed', () => {
          activeRepoRootsBySender.delete(senderId);
          activeRepoRootsSenderHooked.delete(senderId);
          void applyMergedGitRepoRootsAsync();
        });
      } catch {}
    }

    return { ok: true, ...(await applyMergedGitRepoRootsAsync()) };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

// Projects API
/** 快速读取项目缓存列表（不触发扫描） */
ipcMain.handle('projects.list', async () => {
  try {
    const res = projects.listProjectsFromStore();
    return { ok: true, projects: res };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('projects.scan', async (_e, { roots }: { roots?: string[] }) => {
  try {
    const res = await projects.scanProjectsAsync(roots, true);
    return { ok: true, projects: res };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('projects.add', async (_e, { winPath, dirRecord }: { winPath: string; dirRecord?: { providerId: string; recordedAt?: number } }) => {
  try {
    const p = projects.addProjectByWinPath(winPath, { dirRecord });
    return { ok: true, project: p };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('projects.updateWorktreePostSetup', async (_e, { id, config, expected }: { id: string; config?: Project["worktreePostSetup"] | null; expected?: Project["worktreePostSetup"] }) => {
  try {
    return projects.updateProjectWorktreePostSetupById(id, config, expected);
  } catch (e: any) {
    return { ok: false, project: null, error: String(e?.message || e) };
  }
});

ipcMain.handle('projects.removeDirRecord', async (_e, { id }: { id: string }) => {
  try {
    const res = projects.removeProjectDirRecordById(id);
    return res;
  } catch (e: any) {
    return { ok: false, removed: false, error: String(e) };
  }
});

ipcMain.on('projects.touch', (_e, { id }: { id: string }) => {
  projects.touchProject(id);
});

// ---- Dir Tree / Build-Run / Git Worktree ----

/**
 * 目录树：读取（仅 UI 结构持久化，不涉及磁盘扫描）。
 */
ipcMain.handle("dirTree.get", async () => {
  try {
    const store = loadDirTreeStore();
    return { ok: true, store };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * 目录树：写入（整包覆盖；由渲染层保证约束与去重）。
 */
ipcMain.handle("dirTree.set", async (_e, args: { store: any }) => {
  try {
    const store = args?.store as any;
    if (!store || typeof store !== "object") return { ok: false, error: "invalid store" };
    saveDirTreeStore(store as any);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Build/Run：读取指定目录的持久化配置（Key=目录绝对路径）。
 */
ipcMain.handle("buildRun.get", async (_e, args: { dir: string }) => {
  try {
    const dir = String(args?.dir || "").trim();
    if (!dir) return { ok: false, error: "missing dir" };
    const cfg = getDirBuildRunConfig(dir);
    return { ok: true, cfg: cfg || null };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Build/Run：可只更新指定动作，避免跨窗口保存时覆盖另一条命令。
 */
ipcMain.handle("buildRun.set", async (_e, args: { dir: string; cfg: any; only: "build" | "run"; guard: BuildRunGuard }) => {
  try {
    const dir = String(args?.dir || "").trim();
    if (!dir) return { ok: false, error: "missing dir" };
    const { cfg, only, guard } = args;
    const clear = guard?.clearOverride;
    if ((only !== "build" && only !== "run") || guard?.expected === undefined
      || (clear !== undefined && (typeof clear?.dir !== "string" || !clear.dir.trim() || clear.expected === undefined))
      || (cfg !== null && (!cfg?.[only] || typeof cfg[only] !== "object" || Array.isArray(cfg[only]))))
      return { ok: false, error: "invalid action" };
    return { ok: true, cfg: setDirBuildRunConfig(dir, cfg, only, guard) };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Build/Run：判断是否为“无需按项目目录补全”的绝对路径。
 * - Windows：盘符路径 / UNC / 以 `/` 开头（兼容 WSL 绝对路径）
 * - 非 Windows：使用 Node 的绝对路径判定
 */
function isBuildRunAbsoluteCwd(input: string): boolean {
  const value = String(input || "").trim();
  if (!value) return false;
  if (process.platform === "win32") {
    if (/^[a-zA-Z]:[\\/]/.test(value)) return true;
    if (/^\\\\/.test(value)) return true;
    if (value.startsWith("/")) return true;
    return false;
  }
  return path.isAbsolute(value);
}

/**
 * Build/Run：将工作目录解析为可执行路径。
 * - 空值：回退到项目目录
 * - 相对路径：按项目目录解析
 * - 绝对路径：保持输入语义（Windows 下会做分隔符规范化）
 */
function resolveBuildRunCwd(baseDir: string, cwdInput: string): string {
  const base = String(baseDir || "").trim();
  const raw = String(cwdInput || "").trim();
  if (!base && !raw) return "";
  if (!raw) return base;
  if (isBuildRunAbsoluteCwd(raw)) {
    if (process.platform !== "win32") return raw;
    if (raw.startsWith("/")) return raw;
    return wsl.normalizeWinPath(raw);
  }
  try {
    const resolved = path.resolve(base || process.cwd(), raw);
    return process.platform === "win32" ? wsl.normalizeWinPath(resolved) : resolved;
  } catch {
    return raw;
  }
}

/**
 * Build/Run：解析 WSL 后端使用的工作目录。
 * - 若用户直接填写 `/...`，按 WSL 绝对路径直接使用
 * - 否则基于已解析的 Windows 路径执行 win->wsl 转换
 * - 转换失败回退为 `~`
 */
function resolveBuildRunWslCwd(resolvedHostCwd: string, rawCwdInput: string, distro?: string): string {
  const raw = String(rawCwdInput || "").trim();
  if (raw.startsWith("/")) return raw;
  try {
    const winCwd = wsl.normalizeWinPath(String(resolvedHostCwd || "").trim());
    const converted = wsl.winToWsl(winCwd, distro);
    if (converted && converted.startsWith("/")) return converted;
  } catch {}
  return "~";
}

/**
 * Build/Run：在外部终端执行（硬性要求：不走内置 PTY）。
 * - 默认只按 OS 环境选择终端（不跟随 Provider/全局终端切换器）
 * - WSL 仅在该命令显式选择或用户命令显式写 wsl.exe 时进入
 */
ipcMain.handle("buildRun.exec", async (_e, args: any) => {
  try {
    const dir = String(args?.dir || "").trim();
    const title = String(args?.title || "").trim() || "Build/Run";
    const command = args?.command && typeof args.command === "object" ? (args.command as any) : null;
    if (!dir) return { ok: false, error: "missing dir" };
    if (!command) return { ok: false, error: "missing command" };

    const mode = String(command.mode || "").trim();
    const rawCwdInput = String(args?.cwd || "").trim();
    const cwd = resolveBuildRunCwd(dir, rawCwdInput);
    const backend = (command.backend && typeof command.backend === "object") ? command.backend : (args?.backend && typeof args.backend === "object" ? args.backend : { kind: "system" });
    const backendKind = String(backend?.kind || "system").trim();

    const envRows = Array.isArray(command.env) ? command.env : (Array.isArray(args?.env) ? args.env : []);
    const envMap: Record<string, string> = {};
    for (const row of envRows) {
      const k = String((row as any)?.key || "").trim();
      const v = String((row as any)?.value ?? "");
      if (!k) continue;
      envMap[k] = v;
    }

    const quotePs = (s: string) => `'${String(s ?? "").replace(/'/g, "''")}'`;
    const quoteBash = (s: string) => `'${String(s ?? "").replace(/'/g, `'\"'\"'`)}'`;

    const buildCmdText = (): { ps: string; bash: string } => {
      if (mode === "advanced") {
        const cmd = String(command.cmd || "").trim();
        const argv = Array.isArray(command.args) ? (command.args as any[]).map((x: any) => String(x ?? "")) : [];
        const ps = cmd ? `& ${quotePs(cmd)} ${argv.map((a) => quotePs(a)).join(" ")}`.trim() : "";
        const bash = cmd ? `${quoteBash(cmd)} ${argv.map((a) => quoteBash(a)).join(" ")}`.trim() : "";
        return { ps, bash };
      }
      const text = String(command.commandText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      return { ps: text, bash: text };
    };

    const { ps: cmdPsBody, bash: cmdBashBody } = buildCmdText();
    if (!cmdPsBody.trim() && !cmdBashBody.trim()) return { ok: false, error: "empty command" };

    if (process.platform === "win32") {
      // Windows：system/pwsh 使用 PowerShell 执行脚本；git_bash 使用 Git Bash；wsl 使用 wsl.exe
      const toPsEncoded = (s: string) => Buffer.from(String(s || ""), "utf16le").toString("base64");
      const resolvedShell = await resolveWindowsShell(backendKind === "pwsh" ? "pwsh" : "windows");

      if (backendKind === "git_bash") {
        const bashCandidates = [
          "C:\\\\Program Files\\\\Git\\\\bin\\\\bash.exe",
          "C:\\\\Program Files\\\\Git\\\\usr\\\\bin\\\\bash.exe",
          "C:\\\\Program Files (x86)\\\\Git\\\\bin\\\\bash.exe",
          "C:\\\\Program Files (x86)\\\\Git\\\\usr\\\\bin\\\\bash.exe",
        ];
        const bashExe = bashCandidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
        if (!bashExe) return { ok: false, error: "Git Bash 未检测到（bash.exe not found）" };
        const bashScriptLines: string[] = [];
        bashScriptLines.push(`cd ${quoteBash(cwd)} 2>/dev/null || cd ~`);
        for (const [k, v] of Object.entries(envMap)) bashScriptLines.push(`export ${k}=${quoteBash(v)}`);
        bashScriptLines.push(cmdBashBody);
        bashScriptLines.push("exec bash");
        const bashScript = bashScriptLines.join("\n");
        const cmdExe = resolveSystemBinary("cmd.exe");
        const ok = await spawnDetachedSafe(cmdExe, ["/c", "start", "", bashExe, "-lc", bashScript], { windowsHide: false });
        if (ok) return { ok: true };
        return { ok: false, error: "failed to launch Git Bash" };
      }

      if (backendKind === "wsl") {
        const distro = String(backend?.distro || "").trim();
        const hasDistro = (() => { try { return distro ? wsl.distroExists(distro) : false; } catch { return false; } })();
        const distroArgv = hasDistro ? ["-d", distro] : [];
        const wslCwd = resolveBuildRunWslCwd(cwd, rawCwdInput, hasDistro ? distro : undefined);
        const bashLines: string[] = [];
        bashLines.push(`cd ${quoteBash(wslCwd)} 2>/dev/null || cd ~`);
        for (const [k, v] of Object.entries(envMap)) bashLines.push(`export ${k}=${quoteBash(v)}`);
        bashLines.push(cmdBashBody);
        bashLines.push("exec bash");
        const bashScript = bashLines.join("\n");
        const wslExe = resolveSystemBinary("wsl.exe");
        const cmdExe = resolveSystemBinary("cmd.exe");
        const ok = await spawnDetachedSafe(cmdExe, ["/c", "start", "", wslExe, ...distroArgv, ...(wslCwd && wslCwd !== "~" ? ["--cd", wslCwd] : []), "--", "bash", "-lic", bashScript], { windowsHide: false });
        if (ok) return { ok: true };
        return { ok: false, error: "failed to launch WSL" };
      }

      // system/pwsh：PowerShell 编码脚本
      const psLines: string[] = [];
      psLines.push(`$Host.UI.RawUI.WindowTitle = ${quotePs(title)}`);
      psLines.push(`Set-Location -Path ${quotePs(cwd)}`);
      for (const [k, v] of Object.entries(envMap)) psLines.push(`$env:${k} = ${quotePs(v)}`);
      psLines.push(cmdPsBody);
      const psScript = psLines.join("\n");
      const psEncoded = toPsEncoded(psScript);
      const cmdExe = resolveSystemBinary("cmd.exe");
      const ok = await spawnDetachedSafe(cmdExe, ["/c", "start", "", resolvedShell.command, "-NoExit", "-NoProfile", "-EncodedCommand", psEncoded], { windowsHide: false });
      if (ok) return { ok: true };
      return { ok: false, error: "failed to launch external PowerShell" };
    }

    // macOS / Linux：尽量使用系统终端打开，并在其中执行 bash 脚本
    const bashLines: string[] = [];
    bashLines.push(`cd ${quoteBash(cwd)} 2>/dev/null || cd ~`);
    for (const [k, v] of Object.entries(envMap)) bashLines.push(`export ${k}=${quoteBash(v)}`);
    bashLines.push(cmdBashBody);
    bashLines.push("exec bash");
    const bashScript = bashLines.join("\n");

    if (process.platform === "darwin") {
      // macOS：使用 AppleScript 打开 Terminal 并执行脚本（失败则回退无提示）
      const esc = (s: string) => String(s || "").replace(/\\/g, "\\\\").replace(/\"/g, "\\\"");
      const osa = `tell application \"Terminal\"\nactivate\ndo script \"bash -lc \\\"${esc(bashScript)}\\\"\"\nend tell`;
      try {
        const ok = await spawnDetachedSafe("osascript", ["-e", osa], { windowsHide: true, timeoutMs: 3000, minAliveMs: 0 });
        if (ok) return { ok: true };
      } catch {}
      return { ok: false, error: "failed to launch Terminal.app" };
    }

    const candidates: Array<{ cmd: string; args: string[] }> = [
      { cmd: "x-terminal-emulator", args: ["-e", "bash", "-lc", bashScript] },
      { cmd: "gnome-terminal", args: ["--", "bash", "-lc", bashScript] },
      { cmd: "konsole", args: ["-e", "bash", "-lc", bashScript] },
      { cmd: "xterm", args: ["-e", "bash", "-lc", bashScript] },
    ];
    for (const c of candidates) {
      try {
        const child = spawn(c.cmd, c.args, { detached: true, stdio: "ignore", cwd: process.env.HOME });
        child.on("error", () => {});
        child.unref();
        return { ok: true };
      } catch {}
    }
    return { ok: false, error: "no terminal available" };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：批量读取目录 git 状态（仓库/工作树识别、分支、detached）。
 */
ipcMain.handle("gitWorktree.statusBatch", async (_e, args: { dirs: string[] }) => {
  try {
    const dirs = Array.isArray(args?.dirs) ? args.dirs.map((x) => String(x || "")).filter(Boolean) : [];
    if (dirs.length === 0) return { ok: true, items: [] };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    const items = await getGitDirInfoBatchAsync({ dirs, gitPath, cacheTtlMs: 1200, timeoutMs: 2500, concurrency: 6 });
    return { ok: true, items };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：统一功能入口（提交/日志/分支/差异/搁置/worktree 等）。
 */
ipcMain.handle("gitFeature.call", async (event, args: { action: string; payload?: any; requestId?: number }) => {
  try {
    const action = String(args?.action || "").trim();
    if (!action) return { ok: false, error: "missing action" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    const requestId = Math.max(0, Math.floor(Number(args?.requestId) || 0));
    const requestScope = `${event.sender.id}:${event.processId}:${event.frameId}`;
    if (action === "request.cancel") {
      const targetRequestId = Math.max(0, Math.floor(Number(args?.payload?.targetRequestId ?? args?.payload?.requestId) || 0));
      const queuedCancelled = cancelQueuedGitFeatureReadRequest(gitFeatureRequestKey(requestScope, targetRequestId), String(args?.payload?.reason || "").trim());
      if (queuedCancelled) {
        return {
          ok: true,
          data: {
            targetRequestId,
            cancelled: true,
          },
        };
      }
    }
    return await runGitFeatureWithScheduler(action, gitFeatureRequestKey(requestScope, requestId), async () => {
      return await dispatchGitFeatureAction({
        action,
        payload: args?.payload,
        gitPath,
        userDataPath: app.getPath("userData"),
        requestScope,
        requestId,
        emitProgress: (payload) => {
          try {
            event.sender.send("gitFeature.progress", payload);
          } catch {}
        },
      });
    });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git 工作台热会话：写入跨窗口内存快照。
 */
ipcMain.handle("gitWorkbench.snapshot.put", async (_event, args: { tabId?: string; repoRoot?: string; snapshot?: any }) => {
  try {
    const tabId = String(args?.tabId || "").trim();
    const repoRoot = String(args?.repoRoot || "").trim();
    const key = buildGitWorkbenchSnapshotKey(tabId, repoRoot);
    if (!key) return { ok: false, error: "missing tabId or repoRoot" };
    const now = Date.now();
    trimGitWorkbenchSnapshots(now);
    if (gitWorkbenchSnapshotDeletedTabIds.has(tabId))
      return { ok: true, ignored: true, count: gitWorkbenchSnapshotsByKey.size } as const;
    gitWorkbenchSnapshotsByKey.set(key, {
      key,
      tabId,
      repoRoot,
      snapshot: args?.snapshot && typeof args.snapshot === "object" ? args.snapshot : {},
      updatedAt: now,
      lastAccessedAt: now,
    });
    trimGitWorkbenchSnapshots(now);
    return { ok: true, updatedAt: now, count: gitWorkbenchSnapshotsByKey.size } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

/**
 * Git 工作台热会话：读取跨窗口内存快照。
 */
ipcMain.handle("gitWorkbench.snapshot.get", async (_event, args: { tabId?: string; repoRoot?: string }) => {
  try {
    const tabId = String(args?.tabId || "").trim();
    if (!tabId) return { ok: false, error: "missing tabId" };
    trimGitWorkbenchSnapshots();
    const entry = resolveGitWorkbenchSnapshotEntry(tabId, String(args?.repoRoot || ""));
    if (!entry) return { ok: true, snapshot: null } as const;
    entry.lastAccessedAt = Date.now();
    return { ok: true, snapshot: entry.snapshot, repoRoot: entry.repoRoot, updatedAt: entry.updatedAt } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

/**
 * Git 工作台热会话：删除指定快照，通常用于标签关闭后的资源回收。
 */
ipcMain.handle("gitWorkbench.snapshot.delete", async (_event, args: { tabId?: string; repoRoot?: string }) => {
  try {
    const tabId = String(args?.tabId || "").trim();
    const repoRoot = String(args?.repoRoot || "").trim();
    if (!tabId) return { ok: false, error: "missing tabId" };
    const key = buildGitWorkbenchSnapshotKey(tabId, repoRoot);
    let deletedCount = 0;
    if (key) {
      if (gitWorkbenchSnapshotsByKey.delete(key)) deletedCount += 1;
    } else {
      for (const [entryKey, entry] of Array.from(gitWorkbenchSnapshotsByKey.entries())) {
        if (entry.tabId !== tabId) continue;
        gitWorkbenchSnapshotsByKey.delete(entryKey);
        deletedCount += 1;
      }
    }
    gitWorkbenchSnapshotDeletedTabIds.set(tabId, Date.now());
    trimGitWorkbenchSnapshots();
    const deleted = deletedCount > 0;
    return { ok: true, deleted } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

/**
 * 把 Git 工作台打开请求投递到目标窗口；窗口加载中时延后到页面就绪后再发送。
 */
function dispatchGitWorkbenchShowRequest(target: BrowserWindow, payload: {
  actionId?: string;
  projectId?: string;
  projectPath?: string;
  prefillCommitMessage?: string;
  focusCommitMessage?: boolean;
  selectCommitMessage?: boolean;
  requestId?: number;
  receivedAt?: number;
}): void {
  if (target.isMinimized()) {
    try { target.restore(); } catch {}
  }
  try { target.show(); target.focus(); } catch {}
  const wc = target.webContents;
  const dispatch = () => {
    try {
      wc.send("gitWorkbench:show", {
        ...payload,
        actionId: String(payload?.actionId || "").trim() || "Git.Show.Stage",
        projectId: String(payload?.projectId || "").trim() || undefined,
        projectPath: String(payload?.projectPath || "").trim() || undefined,
        prefillCommitMessage: typeof payload?.prefillCommitMessage === "string"
          ? payload.prefillCommitMessage.replace(/\r\n?/g, "\n")
          : undefined,
        focusCommitMessage: payload?.focusCommitMessage === true,
        selectCommitMessage: payload?.selectCommitMessage === true,
        requestId: Math.max(1, Math.floor(Number(payload?.requestId) || Date.now())),
        receivedAt: Number(payload?.receivedAt) > 0 ? Number(payload?.receivedAt) : Date.now(),
      });
    } catch {}
  };
  if (wc.isDestroyed()) return;
  if (wc.isLoading())
    wc.once("did-finish-load", dispatch);
  else
    dispatch();
}

/**
 * Git 工作台：统一打开 Git 公共动作入口。
 */
ipcMain.handle("gitWorkbench.show", async (event, args: {
  actionId?: string;
  projectId?: string;
  projectPath?: string;
  prefillCommitMessage?: string;
  focusCommitMessage?: boolean;
  selectCommitMessage?: boolean;
  requestId?: number;
}) => {
  try {
    const target = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!target) return { ok: false, error: "窗口不可用" };
    dispatchGitWorkbenchShowRequest(target, {
      actionId: args?.actionId,
      projectId: args?.projectId,
      projectPath: args?.projectPath,
      prefillCommitMessage: args?.prefillCommitMessage,
      focusCommitMessage: args?.focusCommitMessage === true,
      selectCommitMessage: args?.selectCommitMessage === true,
      requestId: args?.requestId,
    });
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e || "gitWorkbench.show failed") };
  }
});

/**
 * Git：读取分支列表（仅本地分支，用于 baseBranch 下拉）。
 */
ipcMain.handle("gitWorktree.listBranches", async (_e, args: { repoDir: string }) => {
  try {
    const repoDir = String(args?.repoDir || "").trim();
    if (!repoDir) return { ok: false, error: "missing repoDir" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await listLocalBranchesAsync({ repoDir, gitPath, timeoutMs: 8000 });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：在指定目录执行 `git init`（用于“非 Git 项目 -> 创建 Git 仓库”流程）。
 */
ipcMain.handle("gitWorktree.initRepo", async (_e, args: { dir: string }) => {
  try {
    const dir = String(args?.dir || "").trim();
    if (!dir) return { ok: false, dir: "", error: "missing dir", log: "" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    const res = await initGitRepositoryAsync({ dir, gitPath, timeoutMs: 15_000 });
    if (res.ok) {
      try {
        invalidateGitDirInfoCache({ dirs: [dir, String(res.repoRoot || "").trim()].filter(Boolean) });
      } catch {}
    }
    return res;
  } catch (e: any) {
    return { ok: false, dir: String(args?.dir || "").trim(), error: String(e?.message || e), log: "" };
  }
});

/**
 * Git：读取 worktree 元数据（用于回收/删除等默认分支选择）。
 */
ipcMain.handle("gitWorktree.getMeta", async (_e, args: { worktreePath: string }) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    if (!worktreePath) return { ok: false, error: "missing worktreePath" };
    const meta = getWorktreeMeta(worktreePath);
    return { ok: true, meta: meta || null };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：从分支创建 worktree（统一上级目录管理，支持多实例）。
 */
ipcMain.handle("gitWorktree.create", async (_e, args: { repoDir: string; baseBranch: string; instances: any[]; copyRules?: boolean; postSetup?: any }) => {
  try {
    const repoDir = String(args?.repoDir || "").trim();
    const baseBranch = String(args?.baseBranch || "").trim();
    const instancesRaw = Array.isArray(args?.instances) ? args.instances : [];
    if (!repoDir) return { ok: false, error: "missing repoDir" };
    if (!baseBranch) return { ok: false, error: "missing baseBranch" };
    const instances = instancesRaw
      .map((x: any) => ({ providerId: String(x?.providerId || "").trim().toLowerCase(), count: Math.max(0, Math.floor(Number(x?.count) || 0)) }))
      .filter((x: any) => isBuiltInAgentProviderId(x.providerId) && x.count > 0) as any;
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    const copyRules = args?.copyRules === true;
    const postSetup = normalizeWorktreePostSetupConfig(args?.postSetup);
    return await createWorktreesAsync({ repoDir, baseBranch, instances, gitPath, copyRules, postSetup });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：启动（或复用）worktree 创建后台任务，并返回 taskId（用于进度 UI）。
 */
ipcMain.handle("gitWorktree.createTaskStart", async (_e, args: { repoDir: string; baseBranch: string; instances: any[]; copyRules?: boolean; postSetup?: any }) => {
  try {
    const repoDir = String(args?.repoDir || "").trim();
    const baseBranch = String(args?.baseBranch || "").trim();
    const instancesRaw = Array.isArray(args?.instances) ? args.instances : [];
    if (!repoDir) return { ok: false, error: "missing repoDir" };
    if (!baseBranch) return { ok: false, error: "missing baseBranch" };
    const instances = instancesRaw
      .map((x: any) => ({ providerId: String(x?.providerId || "").trim().toLowerCase(), count: Math.max(0, Math.floor(Number(x?.count) || 0)) }))
      .filter((x: any) => isBuiltInAgentProviderId(x.providerId) && x.count > 0) as any;
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    const copyRules = args?.copyRules === true;
    const postSetup = normalizeWorktreePostSetupConfig(args?.postSetup);
    return worktreeCreateTasks.startOrReuse({ repoDir, baseBranch, instances, gitPath, copyRules, postSetup });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：读取 worktree 创建后台任务状态，并按偏移增量返回日志（用于可关闭/可重开的进度 UI）。
 */
ipcMain.handle("gitWorktree.createTaskGet", async (_e, args: { taskId: string; from?: number }) => {
  try {
    return worktreeCreateTasks.get({ taskId: String(args?.taskId || "").trim(), from: args?.from });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：请求取消 worktree 创建后台任务（并回滚清理已创建资源）。
 */
ipcMain.handle("gitWorktree.createTaskCancel", async (_e, args: { taskId: string }) => {
  try {
    return worktreeCreateTasks.cancel({ taskId: String(args?.taskId || "").trim() });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：启动（或复用）worktree 回收后台任务，并返回 taskId（用于进度 UI）。
 */
ipcMain.handle("gitWorktree.recycleTaskStart", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    const baseBranch = String(args?.baseBranch || "").trim();
    const wtBranch = String(args?.wtBranch || "").trim();
    const range = args?.range === "full" ? "full" : "since_fork";
    const forkBaseRef = typeof args?.forkBaseRef === "string" ? String(args.forkBaseRef).trim() : undefined;
    const mode = String(args?.mode || "").trim();
    const commitMessage = typeof args?.commitMessage === "string" ? args.commitMessage : undefined;
    const autoStashBaseWorktree = args?.autoStashBaseWorktree === true;
    if (!worktreePath || !baseBranch || !wtBranch) return { ok: false, error: "missing args" };
    if (mode !== "squash" && mode !== "rebase") return { ok: false, error: "invalid mode" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return worktreeRecycleTasks.startOrReuse({ worktreePath, baseBranch, wtBranch, range, forkBaseRef, mode: mode as any, gitPath, commitMessage, autoStashBaseWorktree });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：读取 worktree 回收后台任务状态，并按偏移增量返回日志（用于可关闭/可重开的进度 UI）。
 */
ipcMain.handle("gitWorktree.recycleTaskGet", async (_e, args: { taskId: string; from?: number }) => {
  try {
    return worktreeRecycleTasks.get({ taskId: String(args?.taskId || "").trim(), from: args?.from });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：回收 worktree 变更到基分支（squash/rebase）。
 */
ipcMain.handle("gitWorktree.recycle", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    const baseBranch = String(args?.baseBranch || "").trim();
    const wtBranch = String(args?.wtBranch || "").trim();
    const range = args?.range === "full" ? "full" : "since_fork";
    const forkBaseRef = typeof args?.forkBaseRef === "string" ? String(args.forkBaseRef).trim() : undefined;
    const mode = String(args?.mode || "").trim();
    const commitMessage = typeof args?.commitMessage === "string" ? args.commitMessage : undefined;
    const autoStashBaseWorktree = args?.autoStashBaseWorktree === true;
    if (!worktreePath || !baseBranch || !wtBranch) return { ok: false, errorCode: "INVALID_ARGS", details: { worktreePath, baseBranch, wtBranch } };
    if (mode !== "squash" && mode !== "rebase") return { ok: false, errorCode: "INVALID_ARGS", details: { mode } };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await recycleWorktreeAsync({ worktreePath, baseBranch, wtBranch, range, forkBaseRef, mode, gitPath, commitMessage, autoStashBaseWorktree });
  } catch (e: any) {
    return { ok: false, errorCode: "UNKNOWN", details: { error: String(e?.message || e) } };
  }
});

/**
 * Git：删除 worktree（可选同时删除分支；未合并需强确认）。
 */
ipcMain.handle("gitWorktree.remove", async (event, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    if (!worktreePath) return { ok: false, removedWorktree: false, removedBranch: false, error: "missing worktreePath" };
    const repoMainPathHint = typeof args?.repoMainPathHint === "string" ? args.repoMainPathHint.trim() : undefined;
    const deleteBranch = args?.deleteBranch === true;
    const forceDeleteBranch = args?.forceDeleteBranch === true;
    const forceRemoveWorktree = args?.forceRemoveWorktree === true;
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    const controlId = args?.controlId;
    const checkOnly = args?.checkOnly === true;
    const force = forceRemoveWorktree || forceDeleteBranch;
    /** 预检和目录占用检查可能很慢，在真正删除前再按最新设置确认。 */
    const canRemove = () => {
      if (!aiBridge.validRemoval(controlId, event.sender.id, force ? args.worktreeIdentity : undefined)) return false;
      const permissions = settings.getSettings().aiControlAutoAllow;
      return permissions?.forceRemove === true || (!force && permissions?.remove === true);
    };
    if (controlId !== undefined && (typeof controlId !== "string" || !aiBridge.validRemoval(controlId, event.sender.id)
      || (!checkOnly && typeof args.worktreeIdentity !== "string")))
      return { ok: false, removedWorktree: false, removedBranch: false, error: "Invalid deletion request" };
    return await removeWorktreeAsync({ worktreePath, repoMainPathHint, gitPath, deleteBranch, forceDeleteBranch, forceRemoveWorktree, checkOnly,
      ...(controlId && { worktreeIdentity: args.worktreeIdentity, canRemove }) });
  } catch (e: any) {
    return { ok: false, removedWorktree: false, removedBranch: false, outcomeUnknown: !!args?.controlId && !args?.checkOnly, error: String(e?.message || e) };
  }
});

/** 仅检查 Windows 目录占用，并标出当前应用可定位的终端。 */
ipcMain.handle("gitWorktree.inspectDirectoryUse", async (_e, args: { dir?: unknown }) => {
  if (process.platform !== "win32" || typeof args?.dir !== "string" || args.dir.length > 32760 || /\0/.test(args.dir)) return null;
  const dir = args.dir.trim();
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^?.\\/][^\\/]*[\\/][^\\/]+)/i.test(dir)) return null;
  return await inspectWindowsDirectoryUseAsync(path.resolve(dir), pid => ptyManager.findSessionIdByPid(pid));
});

/** 打开用于定位占用的 Windows 自带工具。 */
ipcMain.handle("gitWorktree.openDirectoryUseTool", async (_e, args: { tool?: unknown }) => {
  if (process.platform !== "win32") return { ok: false };
  const exe = args?.tool === "taskManager" ? "Taskmgr.exe" : args?.tool === "resourceMonitor" ? "resmon.exe" : "";
  if (!exe) return { ok: false };
  const file = path.join(process.env.SystemRoot || "C:\\Windows", "System32", exe);
  return { ok: await spawnDetachedSafe(file, [], { windowsHide: false, minAliveMs: 0 }) };
});

/**
 * Git：对齐 worktree 到主工作区当前基线，并恢复为干净状态（保持目录，不删除）。
 */
ipcMain.handle("gitWorktree.reset", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    if (!worktreePath) return { ok: false, needsForce: false, error: "missing worktreePath" };
    const targetRef = typeof args?.targetRef === "string" ? String(args.targetRef).trim() : undefined;
    const force = args?.force === true;
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await resetWorktreeAsync({ worktreePath, targetRef, force, gitPath });
  } catch (e: any) {
    return { ok: false, needsForce: false, error: String(e?.message || e) };
  }
});

/**
 * Git：对已存在 worktree 应用项目级保留项与命令（用于 reset 后重新应用）。
 */
ipcMain.handle("gitWorktree.applyPostSetup", async (_e, args: any) => {
  try {
    const sourceDir = String(args?.sourceDir || "").trim();
    const targetDir = String(args?.targetDir || "").trim();
    if (!sourceDir || !targetDir) return { ok: false, error: "missing sourceDir or targetDir" };
    using reservation = reserveWorktreeChange(targetDir);
    if (!reservation) return { ok: false, error: "WORKTREE_DIRECTORY_IN_USE" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await applyWorktreePostSetupAsync({
      sourceDir,
      targetDir,
      config: normalizeWorktreePostSetupConfig(args?.config),
      copyRules: args?.copyRules === true,
      gitPath,
    });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：检测 worktree 是否已与主工作区当前基线对齐（只读，不修改状态）。
 */
ipcMain.handle("gitWorktree.isAlignedToMain", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    if (!worktreePath) return { ok: false, error: "missing worktreePath" };
    const targetRef = typeof args?.targetRef === "string" ? String(args.targetRef).trim() : undefined;
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await isWorktreeAlignedToMainAsync({ worktreePath, targetRef, gitPath });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：解析 worktree 的分叉点（用于“仅分叉点之后回收”的 UI 展示与手动校验）。
 */
ipcMain.handle("gitWorktree.resolveForkPoint", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    const baseBranch = String(args?.baseBranch || "").trim();
    const wtBranch = String(args?.wtBranch || "").trim();
    if (!worktreePath || !baseBranch || !wtBranch) return { ok: false, error: "missing args" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await resolveWorktreeForkPointAsync({ worktreePath, baseBranch, wtBranch, gitPath });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：搜索可用作“分叉点”的提交列表（用于分叉点下拉框搜索）。
 */
ipcMain.handle("gitWorktree.searchForkPointCommits", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    const wtBranch = String(args?.wtBranch || "").trim();
    const query = typeof args?.query === "string" ? String(args.query || "").trim() : undefined;
    const limit = Number.isFinite(Number(args?.limit)) ? Math.floor(Number(args.limit)) : undefined;
    if (!worktreePath || !wtBranch) return { ok: false, error: "missing args" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await searchForkPointCommitsAsync({ worktreePath, wtBranch, query, limit, gitPath });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：校验用户手动输入的分叉点引用（提交号/引用名），并返回提交摘要。
 */
ipcMain.handle("gitWorktree.validateForkPointRef", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    const wtBranch = String(args?.wtBranch || "").trim();
    const ref = String(args?.ref || "").trim();
    if (!worktreePath || !wtBranch || !ref) return { ok: false, error: "missing args" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await validateForkPointRefAsync({ worktreePath, wtBranch, ref, gitPath });
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：worktree 自动提交（有变更才提交）。
 */
ipcMain.handle("gitWorktree.autoCommit", async (_e, args: any) => {
  try {
    const worktreePath = String(args?.worktreePath || "").trim();
    const message = String(args?.message || "").trim();
    if (!worktreePath || !message) return { ok: false, committed: false, error: "missing args" };
    const cfg = settings.getSettings() as any;
    const gitPath = String(cfg?.gitWorktree?.gitPath || "").trim() || "git";
    return await autoCommitWorktreeIfDirtyAsync({ worktreePath, gitPath, message, timeoutMs: 12_000 });
  } catch (e: any) {
    return { ok: false, committed: false, error: String(e?.message || e) };
  }
});

/**
 * Git：在外部 Git 工具中打开指定目录（失败则回退到文件管理器打开）。
 */
ipcMain.handle("gitWorktree.openExternalTool", async (_e, args: { dir: string }) => {
  try {
    const dir = String(args?.dir || "").trim();
    if (!dir) return { ok: false, error: "missing dir" };
    const cfg = settings.getSettings() as any;
    const toolId = String(cfg?.gitWorktree?.externalGitTool?.id || "").trim().toLowerCase();
    const customCmd = String(cfg?.gitWorktree?.externalGitTool?.customCommand || "").trim();

    const trySpawn = async (file: string, argv: string[]) => {
      const ok = await spawnDetachedSafe(file, argv, { windowsHide: false });
      return ok;
    };

    const platform = process.platform;
    let launched = false;

    if (toolId === "custom" && customCmd) {
      const cmd = customCmd.replace(/\{path\}/g, dir);
      launched = await spawnDetachedShellSafe(cmd, { windowsHide: false });
    } else if (toolId === "rider") {
      if (platform === "darwin") launched = await trySpawn("open", ["-a", "Rider", dir]);
      else if (platform === "win32") {
        for (const executable of await getRiderExecutablePaths()) {
          if (await trySpawn(executable, [dir])) {
            launched = true;
            break;
          }
        }
      }
      else launched = await trySpawn("rider", [dir]);
    } else if (toolId === "sourcetree") {
      if (platform === "darwin") launched = await trySpawn("open", ["-a", "SourceTree", dir]);
      else if (platform === "win32") launched = (await trySpawn("SourceTree.exe", ["-f", dir])) || (await trySpawn("sourcetree.exe", ["-f", dir]));
      else launched = await trySpawn("sourcetree", [dir]);
    } else if (toolId === "fork") {
      if (platform === "darwin") launched = await trySpawn("open", ["-a", "Fork", dir]);
      else if (platform === "win32") launched = (await trySpawn("Fork.exe", [dir])) || (await trySpawn("fork.exe", [dir]));
      else launched = await trySpawn("fork", [dir]);
    } else if (toolId === "gitkraken") {
      if (platform === "darwin") launched = await trySpawn("open", ["-a", "GitKraken", dir]);
      else if (platform === "win32") launched = (await trySpawn("gitkraken.exe", ["-p", dir])) || (await trySpawn("gitkraken.exe", [dir]));
      else launched = (await trySpawn("gitkraken", ["-p", dir])) || (await trySpawn("gitkraken", [dir]));
    }

    if (launched) return { ok: true };
    // 回退：文件管理器打开目录
    try { await shell.openPath(dir); } catch {}
    return { ok: true, fallback: true };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

/**
 * Git：在该目录打开终端（Windows 优先 Git Bash；其它系统用默认终端）。
 */
ipcMain.handle("gitWorktree.openTerminal", async (_e, args: { dir: string; admin?: boolean }) => {
  try {
    const dir = String(args?.dir || "").trim();
    if (!dir) return { ok: false, error: "missing dir" };
    const cfg = settings.getSettings() as any;
    const customCmd = String(cfg?.gitWorktree?.terminalCommand || "").trim();
    const admin = args?.admin === true;
    if (admin && (customCmd || !allowAdminTerminal(_e, "cmd")))
      return { ok: false, error: "Administrator terminal unavailable" };

    if (customCmd) {
      const cmd = customCmd.replace(/\{path\}/g, dir);
      const ok = await spawnDetachedShellSafe(cmd, { windowsHide: false });
      return ok ? { ok: true } : { ok: false, error: "failed to launch custom terminal" };
    }

    // 默认：按 OS 策略
    if (process.platform === "win32") {
      // 优先尝试 Git Bash（mintty），并通过 CHERE_INVOKING + cwd 实现“在此处打开”
      try {
        const userProfile = String(process.env.USERPROFILE || "").trim();
        const gitBashCandidates = [
          "C:\\\\Program Files\\\\Git\\\\git-bash.exe",
          "C:\\\\Program Files (x86)\\\\Git\\\\git-bash.exe",
          userProfile ? path.join(userProfile, "AppData", "Local", "Programs", "Git", "git-bash.exe") : "",
        ].filter(Boolean);
        const gitBashExe = gitBashCandidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
        if (gitBashExe) {
          if (admin) return await openAdminExternal(gitBashExe, [], dir, { ...process.env, CHERE_INVOKING: "1" });
          const ok = await spawnDetachedSafe(gitBashExe, [], { windowsHide: false, cwd: dir, env: { CHERE_INVOKING: "1" } });
          if (ok) return { ok: true };
        }
      } catch (error) {
        if (admin) throw error;
      }

      const bashCandidates = [
        "C:\\\\Program Files\\\\Git\\\\bin\\\\bash.exe",
        "C:\\\\Program Files\\\\Git\\\\usr\\\\bin\\\\bash.exe",
        "C:\\\\Program Files (x86)\\\\Git\\\\bin\\\\bash.exe",
        "C:\\\\Program Files (x86)\\\\Git\\\\usr\\\\bin\\\\bash.exe",
      ];
      const bashExe = bashCandidates.find((p) => { try { return fs.existsSync(p); } catch { return false; } });
      const cmdExe = resolveSystemBinary("cmd.exe");
      if (admin) return await openAdminExternal(bashExe || cmdExe, bashExe ? ["-i"] : ["/d"], dir);
      if (bashExe) {
        const quoteBash = (s: string) => `'${String(s ?? "").replace(/'/g, `'\"'\"'`)}'`;
        // 说明：Git Bash 更偏好 `/` 或 `C:/...` 风格路径；直接使用 Windows 反斜杠路径可能导致 cd 失败。
        const dirForBash = dir.replace(/\\/g, "/");
        // 说明：避免在 Windows 命令行参数中携带换行符，防止 start/batch 解析异常导致窗口一闪而过。
        const bashScript = `cd ${quoteBash(dirForBash)} 2>/dev/null || cd ~; exec bash -i`;
        const ok = await spawnDetachedSafe(cmdExe, ["/c", "start", "", bashExe, "-lc", bashScript], { windowsHide: false });
        if (ok) return { ok: true };
      }
      // 回退：cmd 打开目录
      const ok = await spawnDetachedSafe(cmdExe, ["/c", "start", "", "cmd.exe", "/k", `cd /d \"${dir}\"`], { windowsHide: false });
      return ok ? { ok: true } : { ok: false, error: "failed to launch terminal" };
    }

    if (process.platform === "darwin") {
      const esc = (s: string) => String(s || "").replace(/\\/g, "\\\\").replace(/\"/g, "\\\"");
      const osa = `tell application \"Terminal\"\nactivate\ndo script \"cd \\\"${esc(dir)}\\\"; exec bash\"\nend tell`;
      const ok = await spawnDetachedSafe("osascript", ["-e", osa], { windowsHide: true, timeoutMs: 3000, minAliveMs: 0 });
      return ok ? { ok: true } : { ok: false, error: "failed to launch Terminal.app" };
    }

    const candidates: Array<{ cmd: string; args: string[] }> = [
      { cmd: "x-terminal-emulator", args: ["-e", "bash", "-lc", `cd \"${dir.replace(/\"/g, "\\\"")}\" 2>/dev/null || cd ~\nexec bash`] },
      { cmd: "gnome-terminal", args: ["--", "bash", "-lc", `cd \"${dir.replace(/\"/g, "\\\"")}\" 2>/dev/null || cd ~\nexec bash`] },
      { cmd: "konsole", args: ["-e", "bash", "-lc", `cd \"${dir.replace(/\"/g, "\\\"")}\" 2>/dev/null || cd ~\nexec bash`] },
      { cmd: "xterm", args: ["-e", "bash", "-lc", `cd \"${dir.replace(/\"/g, "\\\"")}\" 2>/dev/null || cd ~\nexec bash`] },
    ];
    for (const c of candidates) {
      try { const child = spawn(c.cmd, c.args, { detached: true, stdio: "ignore", cwd: process.env.HOME }); child.on("error", () => {}); child.unref(); return { ok: true }; } catch {}
    }
    return { ok: false, error: "no terminal available" };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
});

// History API
const historyCustomTitles = createHistoryCustomTitleStore(path.join(app.getPath("userData"), HISTORY_CUSTOM_TITLES_FILE));
const historyBodyIndexPath = path.join(app.getPath("userData"), "history-body-index-v1.sqlite");
let historyBodySearchRevision = 0;
let historyBodySearchPauseCount = 0;
let historyBodyIndexer: HistoryBodyIndexer | undefined;
let historyBodyRefresh: NodeJS.Timeout | undefined;
let historyBodyStopping = Promise.resolve();
let historyBodyEnabled = false;

/** 查询和写入都遵守同一套共享路径访问规则。 */
function historyBodySource({ providerId, filePath }: SessionSearchSource): SessionSearchSource {
  return { providerId, filePath, revision: getIndexedHistoryBodyRevision(filePath),
    ...(!canReconcileHistoryPath(providerId, filePath) && { offline: true }) };
}

/** 订阅全部已发现的会话，搜索范围只影响展示和优先级。 */
function startHistoryBodyIndex(): void {
  if (!historyBodyEnabled || historyBodySearchPauseCount || historyBodyIndexer) return;
  const indexer = historyBodyIndexer = new HistoryBodyIndexer(historyBodyIndexPath,
    () => safeWindowSend(mainWindow, "history:body:updated", null), canReconcileHistoryPath);
  /** 合并连续写入的摘要，避免每条通知都重新整理列表。 */
  const refresh = () => {
    historyBodyRefresh = undefined;
    if (historyBodyIndexer === indexer) indexer.update(getIndexedSummaries().map(historyBodySource), isHistoryInitialSweepComplete());
  };
  setHistoryBodyIndexListener(() => { historyBodyRefresh ??= setTimeout(refresh, 1500).unref(); });
  refresh();
}

/** 清缓存和关开关都要等待读写进程彻底退出。 */
function stopHistoryBodyIndex(): Promise<void> {
  setHistoryBodyIndexListener();
  clearTimeout(historyBodyRefresh);
  historyBodyRefresh = undefined;
  const indexer = historyBodyIndexer;
  historyBodyIndexer = undefined;
  historyBodyStopping = Promise.all([historyBodyStopping, stopHistoryBodySearch(), indexer?.stop()]).then(() => {});
  return historyBodyStopping;
}

app.on("will-quit", () => { historyBodyEnabled = false; void stopHistoryBodyIndex(); });
app.on("will-quit", stopEmptyHistoryScan);

/** 清理期间等正文索引释放文件并拦住重建，清理并退出成功后保持暂停。 */
async function withHistoryBodySearchPaused<T extends { ok: boolean }>(cleanup: () => Promise<T>, untilQuit = false): Promise<T> {
  historyBodySearchPauseCount++;
  historyBodySearchRevision++;
  let keepPaused = false;
  try {
    await stopHistoryBodyIndex();
    const result = await cleanup();
    keepPaused = untilQuit && result.ok;
    return result;
  } finally {
    if (!keepPaused) {
      historyBodySearchPauseCount--;
      historyBodySearchRevision++;
    }
  }
}

ipcMain.handle("history.setBodySearchEnabled", async (event, enabled: unknown) => {
  if (event.sender !== mainWindow?.webContents || typeof enabled !== "boolean") return { ok: false };
  historyBodyEnabled = enabled;
  const revision = ++historyBodySearchRevision;
  if (!enabled) await stopHistoryBodyIndex();
  else {
    await Promise.all([historyBodyStopping, ensureHistoryIndexLoaded()]);
    if (revision === historyBodySearchRevision) startHistoryBodyIndex();
  }
  return { ok: true };
});

/** 列表与托盘共用同一套项目归属、Gemini 哈希及收藏过滤。 */
function historyVisibility(args: TrayHistoryScope) {
  const scope = args?.scope === 'project_group' || args?.scope === 'all_sessions' ? args.scope : 'current_project';
  // 尝试优先使用索引器（不阻塞 UI）
  const canon = (p?: string): string => {
    if (!p) return '';
    try {
      let s = String(p).replace(/\\\\+/g, '\\').replace(/^"|"$/g, '');
      if (/^\\\\wsl\.localhost\\/i.test(s)) {
        // UNC -> WSL
        const info = require('./wsl').uncToWsl(s);
        if (info) return info.wslPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      }
      const m = s.match(/^([a-zA-Z]):\\(.*)$/);
      if (m) return (`/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`).replace(/\/+$/, '').toLowerCase();
      return normalizeDirKeyScopeValue(s);
    } catch { return String(p || '').toLowerCase(); }
  };
  /**
   * 中文说明：将当前项目 / 项目组请求参数归一化为一组唯一项目路径对。
   */
  const buildProjectPairs = (): Array<{ wslPath?: string; winPath?: string }> => {
    if (scope === 'all_sessions') return [];
    const fromGroupWsl = Array.isArray(args?.groupProjectWslPaths) ? args.groupProjectWslPaths : [];
    const fromGroupWin = Array.isArray(args?.groupProjectWinPaths) ? args.groupProjectWinPaths : [];
    const rawPairs: Array<{ wslPath?: string; winPath?: string }> = [];
    if (scope === 'project_group' && (fromGroupWsl.length > 0 || fromGroupWin.length > 0)) {
      const total = Math.max(fromGroupWsl.length, fromGroupWin.length);
      for (let i = 0; i < total; i++) {
        rawPairs.push({
          wslPath: String(fromGroupWsl[i] || '').trim() || undefined,
          winPath: String(fromGroupWin[i] || '').trim() || undefined,
        });
      }
    } else {
      rawPairs.push({
        wslPath: String(args?.projectWslPath || '').trim() || undefined,
        winPath: String(args?.projectWinPath || '').trim() || undefined,
      });
    }
    const seen = new Set<string>();
    const pairs: Array<{ wslPath?: string; winPath?: string }> = [];
    for (const pair of rawPairs) {
      const key = [canon(pair.wslPath), canon(pair.winPath)].filter(Boolean).join('|');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      pairs.push(pair);
    }
    return pairs;
  };
  const projectPairs = buildProjectPairs();
  const needles = Array.from(new Set(projectPairs.flatMap((pair) => [canon(pair.wslPath), canon(pair.winPath)].filter(Boolean))));
  const allProjectNeedles = Array.from(new Set([
    ...needles,
    ...projects.listProjectsFromStore().flatMap((project) => [canon(project?.wslPath), canon(project?.winPath)].filter(Boolean)),
  ]));
  if (scope !== 'all_sessions' && projectPairs.length === 0) return null;

  /**
   * 兼容 Gemini 的 projectHash：部分会话缺失 cwd 时，需用项目路径反推 hash 来做归属过滤。
   */
  const geminiHashNeedles = new Set<string>();
  /**
   * 从 Windows 盘符路径推导 WSL 的 /mnt/<drive>/...（仅规则转换）。
   */
  const deriveWslFromWinPath = (p?: string): string => {
    try {
      const s = String(p || '').trim();
      if (!s) return '';
      const m = s.match(/^([a-zA-Z]):\\(.*)$/);
      if (!m) return '';
      return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}`;
    } catch {
      return '';
    }
  };
  /**
   * 从 WSL 的 /mnt/<drive>/... 推导 Windows 盘符路径（仅规则转换）。
   */
  const deriveWinFromWslMountPath = (p?: string): string => {
    try {
      const s = String(p || "").trim();
      if (!s) return "";
      const m = s.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
      if (!m) return "";
      return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, "\\")}`;
    } catch {
      return "";
    }
  };
  /**
   * 将项目路径加入 Gemini projectHash 候选集合（兼容分隔符/盘符大小写差异）。
   */
  const addGeminiHashCandidate = (p?: string) => {
    try {
      const raw = typeof p === "string" ? p.trim() : "";
      if (!raw) return;
      const hashes = deriveGeminiProjectHashCandidatesFromPath(raw);
      for (const h of hashes) {
        if (h) geminiHashNeedles.add(h);
      }
    } catch {}
  };
  for (const pair of projectPairs) {
    addGeminiHashCandidate(pair.wslPath);
    addGeminiHashCandidate(pair.winPath);
    addGeminiHashCandidate(deriveWslFromWinPath(pair.winPath));
    addGeminiHashCandidate(deriveWinFromWslMountPath(pair.wslPath));
  }
  /**
   * 中文说明：判断单条历史摘要是否属于当前请求范围。
   */
  const historyScopeMatcher = createHistoryScopeMatcher({
    scope,
    currentProjectNeedles: needles,
    allProjectNeedles,
    geminiHashNeedles,
    extractGeminiProjectHashFromPath,
  });
  // 仅看收藏时在分页前过滤，保证收藏不会因位于未加载的分页而缺失。
  const favoriteMatcher = args?.favoritesOnly === true ? createHistoryFavoriteMatcher(listHistoryFavorites()) : null;
  /** 在范围判断前匹配收藏，供索引与回退扫描共用分页前过滤规则。 */
  const belongsToScope = (item: Pick<import("./history").HistorySummary, 'providerId' | 'dirKey' | 'projectHash' | 'filePath'> & { id?: string }): boolean => {
    if (favoriteMatcher && !favoriteMatcher(item)) return false;
    return historyScopeMatcher({
      providerId: item.providerId,
      dirKey: item.dirKey,
      projectHash: item.projectHash,
      filePath: item.filePath,
    });
  };
  return { scope, needles, favoriteMatcher, belongsToScope };
}

ipcMain.handle('history.list', async (_e, args: TrayHistoryScope & {
  limit?: number;
  offset?: number;
  after?: HistoryPageCursor;
  verifyPage?: boolean;
  preferIndex?: boolean;
  historyRoot?: string;
  recoveryHint?: HistoryListRecoveryHint;
  query?: string;
  contentSearch?: boolean;
  controlSearch?: "query" | "title" | "id";
  controlProvider?: SessionSearchSource["providerId"];
}) => {
  const mode = args?.controlSearch;
  const bodyRevision = args?.contentSearch === true || mode === "query" ? historyBodySearchRevision : undefined;
  try {
    const input = typeof args?.query === "string" ? args.query.trim() : "";
    if (mode !== undefined && (!["query", "title", "id"].includes(mode) || !input || input.length > 512))
      return { ok: false, error: "Invalid history search" };
    // 首次列表请求只等待持久化摘要索引，不等待后台目录扫描。
    // 这样应用重开后可立即显示上次缓存，再由索引器增量修正。
    await ensureHistoryIndexLoaded();
    const visibility = historyVisibility(args);
    if (!visibility) return { ok: true, sessions: [] };
    const { scope, needles, favoriteMatcher, belongsToScope } = visibility;
    const prefRoot = typeof args.historyRoot === 'string' && args.historyRoot.trim().length > 0 ? args.historyRoot : settings.getSettings().historyRoot;
    const includeClaudeAgentHistory = settings.getSettings().claudeCode?.readAgentHistory === true;
    const requestedCursor = args.after;
    if (requestedCursor !== undefined && (!requestedCursor || !Number.isFinite(requestedCursor.date)
      || typeof requestedCursor.key !== "string" || !requestedCursor.key || requestedCursor.key.length > 32780
      || (requestedCursor.fallback !== undefined && requestedCursor.fallback !== true)
      || (requestedCursor.provisional !== undefined && requestedCursor.provisional !== true)))
      return { ok: false, error: "Invalid history page cursor" };
    const verifyPage = args.verifyPage === true || requestedCursor?.provisional === true;
    const after = requestedCursor?.provisional ? undefined : requestedCursor;
    const requestedOffset = requestedCursor?.provisional ? 0 : Math.max(0, Number(args.offset || 0));
    const fallbackPageLimit = Math.max(1, Number(args.limit || 0) || 300);
    const fallbackTargetCount = Math.max(1, requestedOffset + fallbackPageLimit + 32);
    type FallbackHistorySummary = {
      providerId: 'codex' | 'claude' | 'gemini' | 'antigravity' | 'grok';
      id: string;
      title: string;
      agentTitle?: string;
      date: number;
      filePath: string;
      rawDate?: string;
      preview?: string;
      dirKey?: string;
      projectHash?: string;
      resumeMode?: 'modern' | 'legacy' | 'unknown';
      resumeId?: string;
      runtimeShell?: 'wsl' | 'windows' | 'unknown';
      codexRelationship?: CodexSessionRelationship;
    };
    type DiscoveredHistoryFile = {
      filePath: string;
      stat: fs.Stats;
      date: number;
      effectiveMtimeMs: number;
    };
    /**
     * 中文说明：对回退路径的历史摘要统一分页，避免不同 scope 出现分页语义漂移。
     */
    const paginate = <T extends FallbackHistorySummary>(items: T[]) => {
      const offset = after ? findHistoryPageStart(items, after) : requestedOffset;
      const end = args.limit ? offset + Number(args.limit) : undefined;
      const sessions = items.slice(offset, end);
      const nextCursor = end !== undefined && end < items.length && sessions.length ? getHistoryPageCursor(sessions[sessions.length - 1]) : undefined;
      const parents = nextCursor && !favoriteMatcher ? historyPageParents(sessions, items) : [];
      return { sessions, nextCursor, parents };
    };
    /**
     * 中文说明：将不同来源的历史摘要规整为渲染端一致使用的结构。
     */
    const normalizeHistorySummary = (item: any): FallbackHistorySummary => ({
      providerId: item?.providerId === 'claude' || item?.providerId === 'gemini' || item?.providerId === 'antigravity' || item?.providerId === 'grok' ? item.providerId : 'codex',
      id: String(item?.id || ''),
      title: String(item?.title || ''),
      agentTitle: typeof item?.agentTitle === 'string' ? item.agentTitle : undefined,
      date: Number(item?.date || 0),
      filePath: String(item?.filePath || ''),
      rawDate: typeof item?.rawDate === 'string' ? item.rawDate : undefined,
      preview: typeof item?.preview === 'string' ? item.preview : undefined,
      dirKey: typeof item?.dirKey === 'string' ? item.dirKey : undefined,
      projectHash: typeof item?.projectHash === 'string' ? item.projectHash : undefined,
      resumeMode: item?.resumeMode === 'modern' || item?.resumeMode === 'legacy' || item?.resumeMode === 'unknown' ? item.resumeMode : undefined,
      resumeId: typeof item?.resumeId === 'string' ? item.resumeId : undefined,
      runtimeShell: item?.runtimeShell === 'windows' || item?.runtimeShell === 'wsl' || item?.runtimeShell === 'unknown' ? item.runtimeShell : undefined,
      codexRelationship: item?.codexRelationship,
    });
    /**
     * 按 Codex 会话编号和其它提供方的文件路径合并回退结果，分页前移除旧版本。
     */
    const dedupeSortHistorySummaries = (items: FallbackHistorySummary[]): FallbackHistorySummary[] => {
      return selectCurrentHistorySummaries(items);
    };
    /**
     * 按会话实际排序时间预排序文件，命中足够条目后可提前停止解析。
     */
    const sortDiscoveredHistoryFiles = async (files: string[], providerId: FallbackHistorySummary["providerId"]): Promise<DiscoveredHistoryFile[]> => {
      const unique = Array.from(new Set(files.map((item) => String(item || "").trim()).filter(Boolean)));
      if (unique.length === 0) return [];
      const results: DiscoveredHistoryFile[] = [];
      const antigravityDates = new Map<string, Map<string, number>>();
      let cursor = 0;
      const workerCount = Math.min(8, Math.max(1, unique.length));
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          const index = cursor++;
          if (index >= unique.length) return;
          try {
            const observed = await observeHistoryFile(providerId, unique[index]);
            if (!observed) continue;
            const { filePath, stat, effectiveMtimeMs } = observed;
            let date = effectiveMtimeMs;
            if (providerId === "grok") date = await readGrokSummaryDate(filePath, date);
            if (providerId === "antigravity") date = readAntigravityIndexedDate(filePath, antigravityDates) || date;
            results.push({ filePath, stat, date, effectiveMtimeMs });
          } catch {}
        }
      });
      await Promise.all(workers);
      return results.sort((a, b) => b.date - a.date || (a.filePath < b.filePath ? -1 : a.filePath > b.filePath ? 1 : 0));
    };
    /**
     * 中文说明：采集 Codex 的回退历史；按 scope 选择单次扫描策略，避免项目组/全部会话重复全量遍历。
     */
    const collectCodexFallbackSummaries = async (): Promise<FallbackHistorySummary[]> => {
      const project = scope === "current_project" ? { wslPath: args.projectWslPath, winPath: args.projectWinPath } : {};
      // 当前项目的目录前缀也会命中独立子项目，必须在精确归属过滤后再分页。
      const limit = scope === "all_sessions" && !favoriteMatcher ? fallbackTargetCount : undefined;
      const items = await history.listHistory(project, { historyRoot: prefRoot, limit, after, includeAgentParents: true });
      return items.map(normalizeHistorySummary).filter(belongsToScope);
    };
    /**
     * 中文说明：采集 Claude/Gemini 的回退历史，并按分页预算提前截止，避免先解析完整个 Provider。
     */
    const collectNonCodexFallbackSummaries = async (providerId: 'claude' | 'gemini' | 'antigravity' | 'grok'): Promise<FallbackHistorySummary[]> => {
      const roots = providerId === 'claude'
        ? (await getClaudeRootCandidatesFastAsync()).filter((item) => item.exists).map((item) => item.path)
        : providerId === 'gemini'
          ? (await getGeminiRootCandidatesFastAsync()).filter((item) => item.exists).map((item) => item.path)
          : providerId === 'antigravity'
            ? (await getAntigravityHistoryRootCandidatesAsync()).filter((item) => item.exists).map((item) => item.path)
            : (await getGrokRootCandidatesFastAsync()).filter((item) => item.exists).map((item) => item.path);
      const files: string[] = [];
      for (const root of roots) {
        try {
          const discovered = providerId === 'claude'
            ? await discoverClaudeSessionFiles(root, { includeAgentHistory: includeClaudeAgentHistory })
            : providerId === 'gemini'
              ? await discoverGeminiSessionFiles(root)
              : providerId === 'antigravity'
                ? await discoverAntigravitySessionFiles(root)
                : await discoverGrokSessionFiles(root);
          files.push(...discovered);
        } catch {}
      }
      const sortedFiles = await sortDiscoveredHistoryFiles(files, providerId);
      if (sortedFiles.length === 0) return [];
      const claudeFiles = providerId === "claude" ? new Map(sortedFiles.map((file) => [file.filePath, file])) : undefined;
      const claudeReads = new Map<string, Promise<FallbackHistorySummary>>();
      /** 父会话可能在另一页，同一次扫描里的兄弟代理共用一次读取。 */
      const readClaude = (file: DiscoveredHistoryFile) => {
        let pending = claudeReads.get(file.filePath);
        if (!pending) {
          pending = parseClaudeSessionFile(file.filePath, file.stat, { summaryOnly: true });
          claudeReads.set(file.filePath, pending);
        }
        return pending;
      };
      const results: FallbackHistorySummary[] = [];
      const skipped: DiscoveredHistoryFile[] = [];
      let matched = 0;
      const workerCount = Math.min(4, Math.max(1, sortedFiles.length));
      /** 项目匹配与分页边界均以归组后的摘要为准。 */
      const matchesPage = (summary: FallbackHistorySummary) => belongsToScope(summary)
        && (!after || compareHistoryPageCursors(getHistoryPageCursor(summary), after) > 0);
      /** 排除隐藏记录，Claude 可通过日志路径直接找到父文件。 */
      const readSummary = async (file: DiscoveredHistoryFile) => {
        const { filePath, stat, effectiveMtimeMs } = file;
        const parsed = providerId === "claude" ? await readClaude(file)
          : providerId === "gemini" ? await parseGeminiSessionFile(filePath, stat, { summaryOnly: true })
          : providerId === "antigravity" ? await parseAntigravitySessionFile(filePath, stat, { summaryOnly: true, effectiveMtimeMs })
          : await parseGrokSessionFile(filePath, stat, { summaryOnly: true, effectiveMtimeMs });
        if ("shadowed" in parsed && parsed.shadowed) return;
        if ("geminiContextOnly" in parsed && parsed.geminiContextOnly) return;
        if (parsed.providerId === "gemini" && geminiAgentParent(filePath) && !parsed.codexRelationship) return;
        const summary = normalizeHistorySummary(parsed);
        if (!claudeFiles) return summary;
        const parentFile = findClaudeAgentParentFile(filePath, (key) => claudeFiles.get(key));
        const parent = parentFile && await readClaude(parentFile).catch(() => undefined);
        const [item, owner] = linkAgentSessions(parent ? [summary, normalizeHistorySummary(parent)] : [summary]);
        if (owner) results.push(owner);
        return item;
      };
      /** 先按页读取，只有缺父记录时才回查页外的摘要。 */
      const readBatch = async (batch: DiscoveredHistoryFile[], fillParents = false) => {
        let cursor = 0;
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (cursor < batch.length && (fillParents || matched < fallbackTargetCount)) {
            const currentFile = batch[cursor++];
            if (!fillParents && after && compareHistoryPageCursors(getHistoryPageCursor({ ...currentFile, providerId, id: "" }), after) <= 0) {
              skipped.push(currentFile);
              continue;
            }
            const summary = await readSummary(currentFile).catch(() => undefined);
            if (!summary) continue;
            results.push(summary);
            if (!fillParents && (claudeFiles || summary.codexRelationship?.kind !== "subagent") && matchesPage(summary)) matched++;
          }
        }));
        return cursor;
      };
      const cursor = await readBatch(sortedFiles);
      let linked = claudeFiles ? results : linkAgentSessions(results);
      if (!claudeFiles && (skipped.length || cursor < sortedFiles.length)
        && linked.some((item) => item.codexRelationship?.kind === "subagent" && !item.codexRelationship.parentThreadId)) {
        await readBatch(skipped.concat(sortedFiles.slice(cursor)), true);
        linked = linkAgentSessions(results);
      }
      return linked.filter(matchesPage);
    };
    /**
     * 中文说明：统一回退到跨 Provider 扫描，并在合并后再做排序/分页。
     */
    const collectFallbackSummaries = async (): Promise<FallbackHistorySummary[]> => {
      const [codexItems, claudeItems, geminiItems, antigravityItems, grokItems] = await Promise.all([
        collectCodexFallbackSummaries(),
        collectNonCodexFallbackSummaries('claude'),
        collectNonCodexFallbackSummaries('gemini'),
        collectNonCodexFallbackSummaries('antigravity'),
        collectNonCodexFallbackSummaries('grok'),
      ]);
      return [...codexItems, ...claudeItems, ...geminiItems, ...antigravityItems, ...grokItems];
    };
    // 精确续聊须先拿到别名再核对当前索引，不能在别名读取失败时退回旧标题。
    const titles = mode ? await historyCustomTitles.read() : undefined;
    const all = getIndexedSummaries();
    const indexComplete = isHistoryInitialSweepComplete();
    const provider = mode && args.controlProvider;
    const filtered = scope === 'all_sessions' && !favoriteMatcher && !provider
      ? all
      : all.filter((summary) => (!provider || provider === summary.providerId) && belongsToScope(summary));
    const query = input.slice(0, 512).toLowerCase().slice(0, 512);
    if (query) {
      const terms = mode === "query" ? [...new Set(query.trim().replace(/\0/g, "\uFFFD").split(/\s+/))].sort((a, b) => b.length - a.length) : [];
      const missing: Record<number, string[]> = {};
      const remaining: typeof all = [];
      const matches: (typeof all[number] & { controlTitle?: string; controlSnippet?: string })[] = [];
      const exact = mode === "id" || mode === "title";
      if (mode || args.contentSearch !== true) {
        const customTitles = titles ?? await historyCustomTitles.read().catch(() => undefined);
        for (const summary of filtered) {
          const customTitle = customTitles?.size ? customTitles.get(historyCustomTitleKey(summary)) : undefined;
          const controlTitle = mode ? historySessionLabel(summary, customTitle).trim() : undefined;
          if (mode === "title" && controlTitle !== input) continue;
          if (mode === "id" && summary.id !== input && summary.resumeId !== input) continue;
          if (!mode && !matchesHistorySessionSummary(summary, query, customTitle)) continue;
          if (mode === "query") {
            // 摘要已命中的会话不再搜正文；只有部分词命中时，只补查缺失的词。
            const rest = terms.filter(term => !matchesHistorySessionSummary(summary, term, customTitle));
            if (rest.length) {
              if (rest.length !== terms.length) missing[remaining.length] = rest;
              remaining.push(summary);
              continue;
            }
          }
          matches.push(mode ? { ...summary, controlTitle } : summary);
          if (!exact && matches.length > HISTORY_SESSION_SEARCH_LIMIT) break;
        }
        const includeBody = mode === "query" && historyBodyEnabled && args.contentSearch !== false;
        if (!includeBody || matches.length > HISTORY_SESSION_SEARCH_LIMIT)
          return { ok: true, sessions: exact ? matches : matches.slice(0, HISTORY_SESSION_SEARCH_LIMIT),
            searchLimited: !exact && matches.length > HISTORY_SESSION_SEARCH_LIMIT, summaryPending: !indexComplete,
            ...(includeBody && { bodyStatus: "partial" }) };
      }
      const pending = mode ? { summaryPending: !indexComplete } : {};
      if (historyBodyEnabled && !historyBodySearchPauseCount && bodyRevision === historyBodySearchRevision) await historyBodyStopping;
      if (!historyBodyEnabled || historyBodySearchPauseCount > 0 || bodyRevision !== historyBodySearchRevision)
        return { ok: true, sessions: matches, bodyStatus: "partial", ...pending };
      startHistoryBodyIndex();
      const candidates = mode ? remaining : filtered;
      const sources = candidates.map(historyBodySource);
      const body = sources.length ? await searchHistoryBodies(historyBodyIndexPath, mode ? { terms, missing } : query, sources) : undefined;
      if (bodyRevision !== historyBodySearchRevision) return { ok: true, sessions: matches, bodyStatus: "partial", ...pending };
      if (body) historyBodyIndexer?.reconcile(sources, body);
      const latest = getIndexedSummaries();
      // 正文核验期间，同一 Codex 会话可能已经换成另一份文件。
      const bySource = latest !== all && body?.positions.length ? new Map(latest.map(item => [getHistoryPageCursor(item).key, item])) : undefined;
      for (const position of body?.positions ?? []) {
        const match = candidates[position];
        const session = bySource ? bySource.get(getHistoryPageCursor(match).key) : match;
        if (!session || session.id !== match.id || (bySource && !belongsToScope(session))) continue;
        matches.push(mode ? { ...session, controlTitle: historySessionLabel(session, titles?.get(historyCustomTitleKey(session))).trim(),
          controlSnippet: body?.snippets?.[position] } : session);
      }
      return { ok: true, sessions: matches.slice(0, HISTORY_SESSION_SEARCH_LIMIT), ...pending,
        searchLimited: (!!mode || indexComplete && body?.status === "ready") && matches.length > HISTORY_SESSION_SEARCH_LIMIT,
        bodyStatus: body?.status ?? "ready", bodyProgress: body?.progress };
    }
    if (scope === "current_project" && args.recoveryHint?.startedAt)
      void ownership.observe(filtered, readHistoryTurnInput).catch(() => {});
    // 精确目标独立于列表分页返回，避免较旧会话已在索引中却永远落不到首屏。
    const matchedSession = scope === 'current_project'
      ? findIndexedHistoryRecoveryTarget(args?.recoveryHint, filtered)
      : undefined;
    // 只读索引提供的路径，通知携带的文件名不能用于读取。输入仅用于本轮核对，不写入缓存。
    const matchedInput = matchedSession && matchedSession.providerId !== "codex" && args.recoveryHint?.verifyTurn === true && matchedSession.codexRelationship?.kind !== "subagent"
      ? await readHistoryTurnInput(matchedSession).catch(() => undefined) : undefined;
    const recoveryRequested = scope === 'current_project' && matchedSession === undefined
      ? requestHistoryListRecovery(args?.recoveryHint, filtered, {
          projectWslPath: args?.projectWslPath,
          projectWinPath: args?.projectWinPath,
        })
      : false;
    // Minimal probe logging (opt-in): only when CODEX_HISTORY_DEBUG=1
    const dbg = () => { try { return !!getDebugConfig().history.debug; } catch { return false; } };
    const dbgFile = (() => { try { return String(getDebugConfig().history.filter || '').trim().toLowerCase(); } catch { return ''; } })();
    const indexedPage = paginate(filtered);
    // 被动浏览只读索引，避免切换项目时和后台索引器重复扫描历史源。
    if (indexComplete || (!after && !requestedOffset && !verifyPage && (args.preferIndex === true || indexedPage.sessions.length > 0))) {
      try {
        if (dbg()) {
          const foundIdx = dbgFile ? all.some((x: any) => String(x.filePath || '').toLowerCase().includes(dbgFile)) : false;
          const foundFiltered = dbgFile ? filtered.some((x: any) => String(x.filePath || '').toLowerCase().includes(dbgFile)) : false;
          perfLogger.log(`[history:list:probe] needles=${JSON.stringify(needles)} all=${all.length} filtered=${filtered.length} foundIdx=${foundIdx} foundFiltered=${foundFiltered}`);
        }
      } catch {}
      const mapped = indexedPage.sessions.map((x) => ({
        providerId: (x as any).providerId || "codex",
        id: x.id,
        title: x.title,
        agentTitle: x.agentTitle,
        date: x.date,
        filePath: x.filePath,
        rawDate: x.rawDate,
        preview: (x as any).preview,
        dirKey: (x as any).dirKey,
        projectHash: (x as any).projectHash,
        resumeMode: (x as any).resumeMode,
        resumeId: (x as any).resumeId,
        runtimeShell: (x as any).runtimeShell,
        codexRelationship: (x as any).codexRelationship,
      }));
      const last = indexedPage.sessions[indexedPage.sessions.length - 1];
      const nextCursor = !indexComplete && args.limit && last
        ? { ...getHistoryPageCursor(last), fallback: true as const, provisional: true as const }
        : indexedPage.nextCursor;
      return { ok: true, sessions: mapped, parents: indexedPage.parents.map(normalizeHistorySummary), matchedSession, matchedInput, nextCursor, summaryPending: !indexComplete };
    }
    // 终端绑定预取由协调器异步恢复，避免索引为空时在 IPC 内同步扫描全部历史目录。
    if (recoveryRequested) return { ok: true, sessions: [] };
    const fallback = await perfLogger.time('history.list.fallback', async () => await collectFallbackSummaries());
    const page = paginate(dedupeSortHistorySummaries([
      ...fallback, ...filtered.filter(({ filePath }) => isWslSharePath(filePath)),
    ]));
    // 磁盘补页只读取有限的前缀；同一文件版本已有完整摘要时，保留它的标题和预览。
    const sessions = page.sessions.map((item) => {
      const indexed = getIndexedDisplaySummary(item);
      return indexed ? { ...item, title: indexed.title, agentTitle: indexed.agentTitle, preview: indexed.preview || item.preview } : item;
    });
    return { ok: true, sessions, parents: page.parents, matchedSession, matchedInput, nextCursor: page.nextCursor && { ...page.nextCursor, fallback: true as const } };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 读取本应用的历史别名，不访问会话文件。 */
ipcMain.handle("history.listCustomTitles", async () => {
  try {
    return { ok: true, items: Array.from(await historyCustomTitles.read()) };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

/** 仅更新当前实例自己的历史别名文件。 */
ipcMain.handle("history.renameSession", async (_event, args: Parameters<typeof historyCustomTitles.rename>[0]) => {
  try {
    const result = await historyCustomTitles.rename(args);
    systemTray?.refreshRecent();
    return { ok: true, ...result };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

/** 标题查询只允许按已索引会话编号读取，避免暴露任意路径读取能力。 */
ipcMain.handle("history.titles", async (_event, requests: unknown) => {
  try {
    const customTitles = await historyCustomTitles.read();
    return { ok: true, titles: await readAgentSessionTitles(requests, getIndexedSummaries(), updateIndexedAgentTitle, customTitles) };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

/** 读取当前 profile 的历史收藏，不向渲染进程开放文件系统。 */
ipcMain.handle('history.listFavorites', async () => {
  try {
    return { ok: true, items: listHistoryFavorites() };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 校验收藏目标和开关，只写入当前 profile 的固定收藏文件。 */
ipcMain.handle('history.setFavorite', async (_e, args: { filePath?: string; providerId?: string; id?: string; favorite?: boolean }) => {
  try {
    const filePath = typeof args?.filePath === 'string' ? args.filePath.trim() : '';
    if (!filePath) return { ok: false, error: 'missing filePath' };
    if (typeof args?.favorite !== 'boolean') return { ok: false, error: 'invalid favorite' };
    const items = setHistoryFavorite(
      {
        filePath,
        providerId: typeof args?.providerId === 'string' ? args.providerId : undefined,
        id: typeof args?.id === 'string' ? args.id : undefined,
      },
      args.favorite,
    );
    return { ok: true, items };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

type HistoryReadProviderId = "codex" | "claude" | "gemini" | "antigravity" | "grok";

/**
 * 中文说明：规范化 history.read 的 provider hint，避免无效字符串影响路径推断。
 */
function normalizeHistoryReadProviderHint(providerHint?: string): HistoryReadProviderId | null {
  const hint = String(providerHint || "").trim().toLowerCase();
  if (hint === "codex" || hint === "claude" || hint === "gemini" || hint === "antigravity" || hint === "grok") return hint;
  return null;
}

/**
 * 中文说明：根据文件路径特征判断会话所属 Provider，路径特征优先于外部 hint。
 */
function inferHistoryReadProviderFromPath(filePath?: string): HistoryReadProviderId | null {
  const fp = String(filePath || "").replace(/\\/g, "/").toLowerCase();
  if (!fp) return null;
  const base = fp.split("/").pop() || "";
  if (fp.includes("/.codex/")) return "codex";
  if (fp.includes("/.grok/sessions/")) return "grok";
  if (fp.includes("/.claude/")) return "claude";
  if (isAntigravityHistoryPathKey(fp)) return "antigravity";
  if (fp.includes("/.gemini/")) return "gemini";
  if (base.endsWith(".ndjson")) return "claude";
  if (base.endsWith(".db") && !base.endsWith(".db-wal") && !base.endsWith(".db-shm")) return "antigravity";
  if (base.startsWith("session-") && (base.endsWith(".jsonl") || base.endsWith(".json"))) return "gemini";
  return null;
}

/**
 * 中文说明：生成 history.read 可尝试的文件系统路径，兼容 Windows 侧读取 WSL/POSIX 路径。
 */
function buildHistoryReadPathCandidates(filePath: string): string[] {
  const raw = String(filePath || "").trim();
  const candidates: string[] = [];
  /**
   * 中文说明：按优先级加入候选路径，并保持去重后的稳定顺序。
   */
  const push = (value?: string) => {
    const next = String(value || "").trim();
    if (next && !candidates.includes(next)) candidates.push(next);
  };
  if (!raw) return candidates;

  if (process.platform === "win32") {
    if (/^\//.test(raw)) {
      const mnt = raw.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
      if (mnt?.[1]) push(`${mnt[1].toUpperCase()}:\\${String(mnt[2] || "").replace(/\//g, "\\")}`);
      try { push(wsl.wslToUNC(raw, settings.getSettings().distro || "Ubuntu-24.04")); } catch {}
    }
    try { push(wsl.normalizeWinPath(raw)); } catch {}
  }

  push(raw);
  return candidates;
}

/**
 * 中文说明：选择第一个当前进程可直接读取的历史文件路径。
 */
function resolveHistoryReadFilePath(filePath: string, providerHint?: string): string {
  const candidates = buildHistoryReadPathCandidates(filePath);
  for (const candidate of candidates) {
    try {
      if (isCodexHistoryFile(candidate) && inferHistoryReadProviderId([candidate], providerHint) === "codex")
        return resolveCodexHistoryFileSync(candidate).filePath;
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {}
  }
  return candidates[0] || String(filePath || "").trim();
}

/**
 * 中文说明：从缓存或索引详情中读取非空历史详情，支持原始路径与解析路径双 key 查询。
 */
function getHistoryReadCachedDetails(filePaths: string[]): any | null {
  const candidates = Array.from(new Set(filePaths.map((item) => String(item || "").trim()).filter(Boolean)));
  for (const candidate of candidates) {
    try {
      const cached = getCachedDetails(candidate);
      if (cached) return cached;
    } catch {}
  }
  for (const candidate of candidates) {
    try {
      const det = getIndexedDetails(candidate);
      if (det) return det;
    } catch {}
  }
  return null;
}

/**
 * 中文说明：把解析出的详情写入原始路径与解析路径两个缓存 key，避免下次重复全量解析。
 */
function cacheHistoryReadDetails(filePaths: string[], details: any): void {
  const candidates = Array.from(new Set(filePaths.map((item) => String(item || "").trim()).filter(Boolean)));
  for (const candidate of candidates) {
    try { cacheDetails(candidate, details); } catch {}
  }
}

/**
 * 中文说明：综合路径、索引摘要和外部 hint 推断 history.read 应使用的 Provider 解析器。
 */
function inferHistoryReadProviderId(filePaths: string[], providerHint?: string): HistoryReadProviderId {
  for (const candidate of filePaths) {
    const byPath = inferHistoryReadProviderFromPath(candidate);
    if (byPath) return byPath;
  }
  try {
    const candidates = new Set(filePaths.map((item) => String(item || "").trim()).filter(Boolean));
    const found = getIndexedSummaries().find((summary: any) => candidates.has(String(summary?.filePath || "").trim()));
    const indexed = normalizeHistoryReadProviderHint(String((found as any)?.providerId || ""));
    if (indexed) return indexed;
  } catch {}
  return normalizeHistoryReadProviderHint(providerHint) || "codex";
}

let historyDetailService: HistoryDetailService | undefined;
const historyDetailOwners = new Set<number>();
/** 窗口创建前登记详情协议，正文及图片进程仍按需启动。 */
function getHistoryDetailService(): HistoryDetailService {
  if (!historyDetailService) {
    const standard = path.join(app.getPath("appData"), app.getName());
    const profile = instanceProfile.profileId === "default" ? standard : `${standard}-profile-${instanceProfile.profileId}`;
    historyDetailService = new HistoryDetailService({
      explicit: !!path.relative(profile, app.getPath("userData")), allowMigration: gotLock,
      changed: () => { for (const window of BrowserWindow.getAllWindows()) if (!window.webContents.isDestroyed()) window.webContents.send("history.detailCacheChanged"); },
    });
  }
  return historyDetailService;
}
// 退出确认可能被取消，只有确定退出后才能停止历史服务。
app.on("will-quit", () => {
  cleanHistoryMarkdownCopies();
  void historyDetailService?.stop().catch(() => perfLogger.logAlways("[history.detail] stop failed"));
});

/** 统一验证详情请求并返回可展示的错误，不把异常穿透界面。 */
async function historyDetailReply(action: () => Promise<any>): Promise<any> {
  try { return { ok: true, value: await action() }; }
  catch (error) { return { ok: false, error: String((error as Error)?.message || error) }; }
}
ipcMain.handle("history.detailOpen", (event, args) => historyDetailReply(async () => {
  if (!args || typeof args.filePath !== "string" || typeof args.requestId !== "string" || args.requestId.length > 128) throw new Error("历史详情参数无效");
  const provider = args.providerId ?? "codex";
  if (provider !== "claude" && provider !== "codex") throw new Error("不支持的历史详情引擎");
  const source = resolveHistoryReadFilePath(args.filePath, provider);
  const supported = provider === "claude" ? /\.(?:jsonl|ndjson)$/i : /\.jsonl(?:\.zst)?$/i;
  if (!supported.test(source)) throw new Error("不支持的历史详情格式");
  if (!historyDetailOwners.has(event.sender.id)) {
    historyDetailOwners.add(event.sender.id);
    const owner = event.sender.id;
    event.sender.once("destroyed", () => { historyDetailOwners.delete(owner); historyDetailService?.closeOwner(owner); });
  }
  return getHistoryDetailService().open(event.sender.id, source, args.requestId, provider);
}));
ipcMain.handle("history.detailPreview", (_event, args) => historyDetailReply(async () => {
  if (!args || typeof args.filePath !== "string") throw new Error("历史预览参数无效");
  const provider = args.providerId ?? "codex";
  if (provider !== "codex" && provider !== "claude") throw new Error("不支持的历史详情引擎");
  const source = resolveHistoryReadFilePath(args.filePath, provider);
  if (!(provider === "claude" ? /\.(?:jsonl|ndjson)$/i : /\.jsonl(?:\.zst)?$/i).test(source)) throw new Error("不支持的历史详情格式");
  return readHistoryDetailPreview(source, provider);
}));
ipcMain.handle("history.detailCacheInfo", () => historyDetailReply(() => getHistoryDetailService().cacheInfo()));
ipcMain.handle("history.detailCacheClear", () => historyDetailReply(() => getHistoryDetailService().clearCache()));
ipcMain.handle("history.detailQuery", (event, args) => historyDetailReply(async () => {
  if (typeof args?.token !== "string" || !args.query || typeof args.query.search !== "string" || args.query.search.length > 4096 || !["message", "occurrence"].includes(args.query.mode) || typeof args.query.filter !== "object" || !args.query.filter) throw new Error("历史查询参数无效");
  if (typeof args.requestId !== "string" || args.requestId.length > 128) throw new Error("历史查询请求号无效");
  return getHistoryDetailService().query(event.sender.id, args.token, args.query, args.requestId);
}));
ipcMain.handle("history.detailPage", (event, args) => historyDetailReply(async () => {
  if (typeof args?.token !== "string" || typeof args.queryId !== "string" || typeof args.requestId !== "string" || args.requestId.length > 128) throw new Error("历史正文页参数无效");
  return getHistoryDetailService().page(event.sender.id, args);
}));
ipcMain.handle("history.resolvePaths", (event, args) => historyDetailReply(async () => {
  const { base, token, items, trackedOnly } = args || {};
  if (typeof base !== "string" || base.length > 4096 || !path.isAbsolute(base) || (token !== undefined && typeof token !== "string")
    || (trackedOnly !== undefined && typeof trackedOnly !== "boolean")
    || !Array.isArray(items) || items.length > 200 || items.some((item: any) => !isHistoryLookupPath(item?.path)
      || !Array.isArray(item.hints) || item.hints.length > 8 || item.hints.some((hint: unknown) => !isHistoryLookupPath(hint) || !/[\\/]$/.test(hint))))
    throw new Error("历史文件引用参数无效");
  const cfg = settings.getSettings() as any;
  return resolveHistoryRelativePaths(base, items.map((item: any) => ({ path: item.path, hints: item.hints })), {
    trackedOnly,
    findRecorded: token && !trackedOnly ? (relativePaths) => getHistoryDetailService().findFileReferences(event.sender.id, token, relativePaths) : undefined,
    gitPath: String(cfg?.gitWorktree?.gitPath || "").trim() || "git",
  });
}));
ipcMain.handle("history.openMarkdown", (_event, text: unknown) => historyDetailReply(() => openHistoryMarkdown(text)));
ipcMain.handle("history.detailOutput", (event, args) => historyDetailReply(async () => {
  if (typeof args?.token !== "string" || !["copy", "export"].includes(args.action) || typeof args.header !== "string" || args.header.length > 65536 || !args.filter || typeof args.filter !== "object") throw new Error("历史完整输出参数无效");
  return getHistoryDetailService().output(event.sender.id, args);
}));
ipcMain.handle("history.detailCancel", (event, args) => { if (typeof args?.requestId === "string") historyDetailService?.cancel(event.sender.id, args.requestId); return { ok: true }; });
ipcMain.handle("history.detailClose", (event, args) => { if (typeof args?.token === "string") historyDetailService?.close(event.sender.id, args.token); return { ok: true }; });

ipcMain.handle('history.read', async (_e, args: { filePath: string; providerId?: string; forceParse?: boolean }) => {
  const requestedFilePath = String(args?.filePath || '').trim();
  const filePath = resolveHistoryReadFilePath(requestedFilePath, args?.providerId);
  const lookupPaths = Array.from(new Set([requestedFilePath, filePath].filter(Boolean)));
  const providerHint = String(args?.providerId || '').trim().toLowerCase();
  const forceParse = !!args?.forceParse;
  if (!forceParse) {
    const cached = getHistoryReadCachedDetails(lookupPaths);
    if (cached) {
      cacheHistoryReadDetails(lookupPaths, cached);
      return historyImageTransport.prepareDetails(cached);
    }
  }

  const providerId = inferHistoryReadProviderId(lookupPaths, providerHint);

  if (providerId === "claude") {
    const stat = await fsp.stat(filePath);
    const parsed = await parseClaudeSessionFile(filePath, stat, { summaryOnly: false, maxLines: 50_000 });
    cacheHistoryReadDetails(lookupPaths, parsed as any);
    return historyImageTransport.prepareDetails(parsed as any);
  }
  if (providerId === "gemini") {
    const stat = await fsp.stat(filePath);
    const parsed = await parseGeminiSessionFile(filePath, stat, { summaryOnly: false, maxBytes: 64 * 1024 * 1024 });
    cacheHistoryReadDetails(lookupPaths, parsed as any);
    return historyImageTransport.prepareDetails(parsed as any);
  }
  if (providerId === "antigravity") {
    const stat = await fsp.stat(filePath);
    const parsed = await parseAntigravitySessionFile(filePath, stat, { summaryOnly: false });
    cacheHistoryReadDetails(lookupPaths, parsed as any);
    return historyImageTransport.prepareDetails(parsed as any);
  }
  if (providerId === "grok") {
    const stat = await fsp.stat(filePath);
    const parsed = await parseGrokSessionFile(filePath, stat, { summaryOnly: false, maxBytes: 64 * 1024 * 1024 });
    cacheHistoryReadDetails(lookupPaths, parsed as any);
    return historyImageTransport.prepareDetails(parsed as any);
  }

  const parsed = await history.readHistoryFile(filePath, { maxLines: 0 });
  const withMeta = { ...(parsed as any), providerId: "codex", filePath };
  cacheHistoryReadDetails(lookupPaths, withMeta as any);
  return historyImageTransport.prepareDetails(withMeta);
});

ipcMain.handle('history.revertTurnDiff', async (_e, args: { projectWinPath?: string; diffText?: string; cwd?: string; operation?: 'undo' | 'reapply' }) => {
  if (args?.cwd !== undefined && typeof args.cwd !== 'string')
    return { ok: false, code: 'invalid_request', error: '历史工作目录类型无效。' };
  return await revertHistoryTurnDiff({
    projectWinPath: String(args?.projectWinPath || ''),
    diffText: String(args?.diffText || ''),
    cwd: typeof args?.cwd === 'string' ? args.cwd : undefined,
    operation: args?.operation === 'reapply' ? 'reapply' : 'undo',
  });
});

/** 使用当前摘要顺序，后台核验待清理的空会话。 */
ipcMain.handle("history.findEmptySessions", async () => {
  try {
    return await scanEmptyHistorySessions(() => getIndexedSummaries(true), app.getPath("userData"));
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

/**
 * 获取历史后台删除队列目录。
 */
function getHistoryDeleteQueueDirectory(): string {
  return path.join(app.getPath("userData"), "history-delete-queue");
}

/**
 * 恢复上次运行尚未完成的物理删除，不阻塞窗口创建或历史列表加载。
 */
async function resumeHistoryDeleteCleanup(): Promise<void> {
  try {
    const targets = await readHistoryDeleteQueue(getHistoryDeleteQueueDirectory());
    enqueueHistoryDeleteCleanup(targets);
  } catch (error) {
    try { perfLogger.log(`[history.delete] resume cleanup failed error=${String(error)}`); } catch {}
  }
}

/**
 * 将已摘除的历史文件排入后台物理清理队列，避免 IPC 请求等待递归删除。
 */
function enqueueHistoryDeleteCleanup(targets: readonly HistoryDeleteTarget[]): void {
  const uniqueTargets = new Map<string, HistoryDeleteTarget>();
  for (const target of targets || []) {
    const filePath = String(target?.filePath || "").trim();
    if (!filePath) continue;
    const key = `${filePath.replace(/\\/g, "/").toLowerCase()}|${target.recursive ? "dir" : "file"}`;
    const existing = uniqueTargets.get(key);
    if (!existing) {
      uniqueTargets.set(key, {
        filePath,
        recursive: target.recursive === true,
        queueRecordPath: target.queueRecordPath,
      });
    } else if (!existing.queueRecordPath && target.queueRecordPath) {
      existing.queueRecordPath = target.queueRecordPath;
    }
  }
  if (uniqueTargets.size === 0) return;
  historyDeleteCleanupChain = historyDeleteCleanupChain
    .catch(() => {})
    .then(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await Promise.all(Array.from(uniqueTargets.values()).map(async (target) => {
        try {
          await cleanupDetachedHistoryPath(target);
        } catch (error) {
          try { perfLogger.log(`[history.delete] background cleanup failed path=${target.filePath} error=${String(error)}`); } catch {}
        }
      }));
    })
    .catch(() => {});
}

/**
 * 延后清理历史列表缓存；该函数内部包含同步读写，不能放在删除 IPC 的等待链路中。
 */
function enqueueHistoryDeleteMetadataCleanup(filePaths: readonly string[]): void {
  const paths = Array.from(new Set((filePaths || []).map((item) => String(item || "").trim()).filter(Boolean)));
  if (paths.length === 0) return;
  historyDeleteMetadataChain = historyDeleteMetadataChain
    .catch(() => {})
    .then(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      try { await history.removePathsFromCache(paths); } catch {}
    })
    .catch(() => {});
}

/**
 * 批量彻底删除历史文件，并同步清理索引、解析缓存及 Codex SQLite 状态。
 *
 * 删除动作先通过同目录改名把目标从历史目录摘除，改名后的内容再由后台递归清理。
 */
async function trashHistoryFilesMany(filePaths: string[], scope: "files" | "sessions" | "empty" = "files") {
  try {
    const list = Array.isArray(filePaths) ? filePaths.slice() : [];
    const codexTargets = list.filter((filePath) => !!parseCodexRolloutFileName(filePath));
    if (codexTargets.length) {
      await ensureHistoryIndexLoaded();
      if (!isCodexRelationIndexReady()) return { ok: false, code: "stale_plan" };
      const activeRecords = getIndexedCodexSessionRecords();
      /** 压缩前后以及不同共享路径指向同一份物理记录。 */
      const pathKey = (value: string) => codexSessionPathKey(plainCodexHistoryPath(value));
      const requestedKeys = new Set(codexTargets.map(pathKey));
      // 项目历史的一行代表一个会话，和单条删除一样包含其回退版本，不扩展到父子会话。
      if (scope === "sessions") {
        const ids = new Set(activeRecords.filter((record) => requestedKeys.has(pathKey(record.filePath))).map((record) => record.id));
        for (const record of activeRecords) {
          if (!ids.has(record.id) || requestedKeys.has(pathKey(record.filePath))) continue;
          requestedKeys.add(pathKey(record.filePath));
          codexTargets.push(record.filePath);
          list.push(record.filePath);
        }
      }
      // WSL 的后台索引可能未扫描活跃会话，明确删除时必须补查目标发行版。
      const wslTargets = codexTargets.filter(isWslSharePath);
      const archives = await collectCodexSessionRecords("archived", wslTargets.length !== codexTargets.length);
      let wslRecords: Awaited<ReturnType<typeof collectWslCodexDeletionRecords>> = [];
      if (wslTargets.length) {
        try {
          wslRecords = await collectWslCodexDeletionRecords(wslTargets);
        } catch {
          return { ok: false, code: "reference_scan_incomplete" };
        }
        const verified = new Map(wslRecords.map((record) => [pathKey(record.filePath), record]));
        const indexed = new Map(activeRecords.map((record) => [pathKey(record.filePath), record]));
        for (const target of wslTargets) {
          const key = pathKey(target);
          const fresh = verified.get(key);
          if (!fresh) return { ok: false, code: "reference_scan_incomplete" };
          const cached = indexed.get(key);
          if (cached && (cached.mtimeMs !== fresh.mtimeMs || cached.size !== fresh.size))
            return { ok: false, code: "stale_plan" };
        }
      }
      const records = [...wslRecords, ...activeRecords, ...archives];
      const items = records.filter((record) => requestedKeys.has(pathKey(record.filePath)));
      if (findCodexExternalReferenceIds(items, records).length) return { ok: false, code: "external_references" };
      if (items.length && !(await verifyCodexSessionFiles(items)).ok) return { ok: false, code: "stale_plan" };
      // 清理空文件时仍严格限制在调用方确认的物理记录内。
      const unique = new Map<string, string>();
      for (const item of list)
        unique.set(pathKey(item), item);
      list.splice(0, list.length, ...unique.values());
    }
    const emptyProviders = scope === "empty" ? new Map(getIndexedSummaries(true)
      .filter((item) => !item.preview?.trim()).map((item) => [item.filePath, item.providerId])) : undefined;
    const needsGrokSessionRoots = list.some((filePath) => emptyProviders
      ? emptyProviders.get(filePath) === "grok"
      : /(?:^|[\\/])\.grok[\\/].*summary\.json$/i.test(String(filePath || "")));
    const indexedGrokRoots = needsGrokSessionRoots ? getLastIndexerRootsByProvider("grok") : [];
    const grokSessionRoots = needsGrokSessionRoots
      ? indexedGrokRoots.length > 0
        ? indexedGrokRoots
        : (await getGrokRootCandidatesFastAsync().catch(() => [])).map((candidate) => candidate.path)
      : [];
    const historyDeleteQueueDirectory = getHistoryDeleteQueueDirectory();
    const results: { filePath: string; ok: boolean; notFound?: boolean; error?: string }[] = [];
    const codexStateCleanupPaths = new Set<string>();
    const indexCleanupPaths = new Set<string>();
    const removedNotificationPaths = new Set<string>();
    const backgroundCleanupTargets: HistoryDeleteTarget[] = [];
    let okCount = 0; let notFoundCount = 0; let failCount = 0;
    // 并发限制器：避免一次性对大量文件触发过多 I/O / shell 调用
    const pLimitLocal = (max: number) => {
      let running = 0; const q: (() => void)[] = [];
      const next = () => { running--; const fn = q.shift(); if (fn) fn(); };
      return function <T>(task: () => Promise<T>): Promise<T> {
        return new Promise((resolve, reject) => {
          const run = () => {
            running++;
            task().then((v) => { next(); resolve(v); }).catch((e) => { next(); reject(e); });
          };
          if (running < max) run(); else q.push(run);
        });
      };
    };
    const limit = pLimitLocal(6);
    const rememberCodexStateCleanupPaths = (paths: string[]) => {
      for (const item of paths) {
        if (item && typeof item === 'string') codexStateCleanupPaths.add(item);
      }
    };

    // 单个文件删除逻辑（保持原候选顺序）：先摘除路径，再把内容交给后台清理。
    const handleOne = async (filePath: string) => {
      if (!filePath || typeof filePath !== 'string') return { filePath: String(filePath), ok: false, error: 'invalid filePath' };
      // Antigravity 会话按 agy 自身的删除范围处理（索引记录 + brain 目录 + 会话库），不走通用的单文件删除。
      const provider = emptyProviders?.get(filePath);
      if (emptyProviders && !provider) return { filePath, ok: false, error: "stale_plan" };
      const antigravityAnchor = resolveAntigravityAnchor(filePath);
      if (antigravityAnchor) {
        if (provider && (provider !== "antigravity" || !await isEmptyHistoryTarget(filePath, provider)))
          return { filePath, ok: false, error: "stale_plan" };
        const deleted = await deleteAntigravityConversation(antigravityAnchor);
        if (!deleted.ok) return { filePath, ok: false, error: deleted.error };
        indexCleanupPaths.add(filePath);
        removedNotificationPaths.add(filePath);
        return { filePath, ok: true };
      }
      const candidates: string[] = [];
      const push = (p?: string) => { if (p && !candidates.includes(p)) candidates.push(p); };
      const normSlashes = (p: string) => (process.platform === 'win32' ? p.replace(/\//g, '\\') : p);
      const p0 = String(filePath);
      if (process.platform === 'win32') {
        if (/^\//.test(p0)) {
          try { push(wsl.wslToUNC(p0, settings.getSettings().distro || 'Ubuntu-24.04')); } catch {}
          const m = p0.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
          if (m) push(`${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`);
        }
      }
      push(normSlashes(p0));
      const deleteCandidates = expandHistoryDeleteCandidates(candidates, grokSessionRoots);
      const existingCandidates: Array<{ filePath: string; recursive: boolean }> = [];
      const candidateStats = await Promise.all(deleteCandidates.map(async (candidate) => {
        try {
          const stat = await fsp.stat(candidate);
          return stat.isFile() || stat.isDirectory()
            ? { filePath: candidate, recursive: stat.isDirectory() }
            : null;
        } catch {
          return null;
        }
      }));
      const seenExisting = new Set<string>();
      for (const candidate of candidateStats) {
        if (!candidate) continue;
        const key = candidate.filePath.replace(/\\/g, "/").toLowerCase();
        if (seenExisting.has(key)) continue;
        seenExisting.add(key);
        existingCandidates.push(candidate);
      }
      if (existingCandidates.length === 0) {
        for (const candidate of [p0, ...deleteCandidates]) indexCleanupPaths.add(candidate);
        rememberCodexStateCleanupPaths([p0, ...deleteCandidates]);
        for (const candidate of [p0, ...deleteCandidates]) removedNotificationPaths.add(candidate);
        return { filePath: p0, ok: true, notFound: true };
      }
      // 扫描后用户可能已开始对话。只核验实际要移走的目标，不允许摘要退化为单文件删除。
      if (provider && (existingCandidates.length !== 1 || existingCandidates[0].recursive !== (provider === "grok")))
        return { filePath: p0, ok: false, error: "stale_plan" };
      const detachResults = await Promise.all(existingCandidates.map(async ({ filePath: candidate, recursive }) => {
        try {
          const detached = await detachHistoryPath(
            { filePath: candidate, recursive },
            {
              queueDirectory: historyDeleteQueueDirectory,
              beforeRename: provider ? (target) => isEmptyHistoryTarget(target, provider) : undefined,
            },
          );
          if (detached.ok && detached.queuedCleanup) {
            return { candidate, ok: true, cleanup: detached.queuedCleanup };
          }
          return {
            candidate,
            ok: false,
            error: detached.error,
          };
        } catch (error) {
          return {
            candidate,
            ok: false,
            error,
          };
        }
      }));
      for (const result of detachResults) {
        if (result.cleanup) backgroundCleanupTargets.push(result.cleanup);
      }
      const detachedCandidates = detachResults
        .filter((result) => result.ok)
        .map((result) => result.candidate);
      for (const candidate of detachedCandidates) {
        indexCleanupPaths.add(candidate);
        removedNotificationPaths.add(candidate);
      }
      rememberCodexStateCleanupPaths(detachedCandidates);
      const failed = detachResults.filter((result) => !result.ok);
      if (failed.length > 0) {
        const details = failed.map((result) => `${result.candidate}: ${String(result.error)}`).join("; ");
        return { filePath: p0, ok: false, error: `Failed to detach history path (${details})` };
      }
      for (const candidate of [p0, ...deleteCandidates]) {
        indexCleanupPaths.add(candidate);
        removedNotificationPaths.add(candidate);
      }
      rememberCodexStateCleanupPaths([p0, ...deleteCandidates]);
      return { filePath: p0, ok: true };
    };

    // 并发执行（限制并发数），收集结果
    const tasks = list.map((fp) => limit(() => handleOne(fp).catch((e) => ({ filePath: String(fp), ok: false, error: String(e) }))));
    const resArr = await Promise.all(tasks);
    for (const r of resArr) {
      results.push(r as any);
      if (r.ok) {
        // r 的具体类型可能不包含 notFound（例如已成功删除），
        // 因此显式检测属性存在性以满足 TypeScript 的类型检查。
        if ((r as any).notFound) notFoundCount++; else okCount++;
      } else failCount++;
    }
    // 路径已摘除后立即更新内存索引并通知界面；大缓存和物理内容均在后台处理。
    if (indexCleanupPaths.size > 0) {
      try { removeFromIndexMany(Array.from(indexCleanupPaths)); } catch {}
      enqueueHistoryDeleteMetadataCleanup(Array.from(indexCleanupPaths));
    }
    try {
      const win = BrowserWindow.getFocusedWindow();
      for (const filePath of removedNotificationPaths)
        win?.webContents.send('history:index:remove', { filePath });
    } catch {}
    enqueueHistoryDeleteCleanup(backgroundCleanupTargets);
    // SQLite 状态清理属于删除后的辅助收尾，不应阻塞删除结果返回与界面反馈。
    void cleanupCodexStateForDeletedPathsSafely(Array.from(codexStateCleanupPaths), 'history.trashMany');

    return { ok: true, results, summary: { ok: okCount, notFound: notFoundCount, failed: failCount } } as any;
  } catch (e: any) {
    return { ok: false, error: String(e) } as any;
  }
}

// 批量彻底删除（逐个尝试）
ipcMain.handle('history.trashMany', async (_e, args: { filePaths: string[]; scope?: "sessions" | "empty" }) => {
  if (!Array.isArray(args?.filePaths) || args.filePaths.some((file) => typeof file !== "string" || !file.trim()))
    return { ok: false, error: "invalid filePaths" };
  return await trashHistoryFilesMany(args.filePaths, args.scope === "sessions" || args.scope === "empty" ? args.scope : "files");
});

/**
 * 从历史索引构建会话标题映射；索引缺失时由关系模块回退显示会话编号。
 */
function buildCodexRelationTitleMap(): Map<string, string> {
  const titles = new Map<string, string>();
  for (const summary of getIndexedSummaries()) {
    const id = String((summary as any)?.id || "").trim().toLowerCase();
    const title = String((summary as any)?.preview || (summary as any)?.title || "").trim();
    if (id && title) titles.set(id, title);
  }
  return titles;
}

/**
 * 使用内存索引立即返回目标会话的关联删除计划。
 */
ipcMain.handle('history.codexRelationPlan', async (_e, args: { filePath?: string }) => {
  try {
    const filePath = typeof args?.filePath === "string" ? args.filePath.trim() : "";
    if (!filePath) return { ok: false, error: "invalid filePath" };
    await ensureHistoryIndexLoaded();
    const records = getIndexedRelationRecords(filePath);
    const plan = await buildIndexedRelationDeletePlan(filePath, records, buildCodexRelationTitleMap());
    return { ok: true, plan };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 确认删除前复核计划版本，再删除当前会话或整棵主代理关联树。
 * 两种范围都使用已展示给用户的内存索引快照，并只复核实际删除目标的文件签名，
 * 实际删除入口补查归档引用，以及目标 WSL 发行版里可能未索引的活跃引用。
 */
ipcMain.handle('history.deleteCodexRelation', async (_e, args: { filePath?: string; version?: string; mode?: "current" | "tree" }) => {
  try {
    const filePath = typeof args?.filePath === "string" ? args.filePath.trim() : "";
    const version = typeof args?.version === "string" ? args.version.trim() : "";
    const mode = args?.mode === "tree" ? "tree" : args?.mode === "current" ? "current" : null;
    if (!filePath || !version || !mode) return { ok: false, error: "invalid arguments" };
    await ensureHistoryIndexLoaded();
    const records = getIndexedRelationRecords(filePath);
    const plan = await buildIndexedRelationDeletePlan(filePath, records, buildCodexRelationTitleMap());
    if (!plan.supported || !plan.version || plan.version !== version)
      return { ok: false, code: "stale_plan", plan };
    const selected = selectCodexRelationDeleteItems(plan, mode);
    if (!selected.length) return { ok: false, code: "empty_selection", plan };
    if (mode === "tree" && selected[0].providerId && !isHistoryInitialSweepComplete())
      return { ok: false, code: "stale_plan", plan };
    if (findCodexExternalReferenceIds(selected, records).length)
      return { ok: false, code: "external_references", plan };
    if (!(await verifyIndexedRelationFiles(plan, selected)))
      return { ok: false, code: "stale_plan", plan };
    const result = await trashHistoryFilesMany(selected.map((item) => item.filePath));
    return { ...result, plan };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 列出和确认清理共用相同判定，其他引擎必须等首次索引完整后再检查父文件。 */
async function collectOrphanedAgents() {
  const records = await collectCodexSessionRecords();
  const allIds = new Set(records.map((record) => record.id));
  const codex = records.filter(({ relationship }) => relationship.kind === "subagent"
    && relationship.threadSpawn && relationship.parentThreadId && !allIds.has(relationship.parentThreadId));
  if (!isHistoryInitialSweepComplete()) return codex;
  const others = await collectIndexedOrphanedAgents();
  return isHistoryInitialSweepComplete() ? [...codex, ...others] : codex;
}

/** 保留旧通道名称以兼容现有设置页。 */
ipcMain.handle('history.findOrphanedCodexSubagents', async () => {
  try {
    const records = await collectOrphanedAgents();
    const summaries = getIndexedSummaries();
    const summaryById = new Map(summaries.map((summary: any) => [String(summary?.id || "").trim().toLowerCase(), summary]));
    const candidates = records
      .map((record) => {
        const summary: any = summaryById.get(record.id);
        return {
          id: record.id,
          providerId: summary?.providerId || "codex",
          deleteVersion: record.auxiliaryVersion,
          title: String(summary?.preview || summary?.title || record.id),
          rawDate: typeof summary?.rawDate === "string" ? summary.rawDate : undefined,
          date: Number(summary?.date || record.mtimeMs),
          filePath: record.filePath,
          sizeKB: Math.max(0, Math.ceil(record.size / 1024)),
          parentThreadId: record.relationship.parentThreadId,
          agentNickname: record.relationship.agentNickname,
          agentRole: record.relationship.agentRole,
          agentDepth: record.relationship.agentDepth,
        };
      })
      .sort((a, b) => b.date - a.date);
    return { ok: true, candidates };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 对用户选中的孤立子代理再次全量扫描，只删除此刻仍满足孤立条件的文件。
 */
ipcMain.handle('history.deleteOrphanedCodexSubagents', async (_e, args: { filePaths?: string[]; versions?: Record<string, string> }) => {
  try {
    const requested = Array.isArray(args?.filePaths)
      ? Array.from(new Set(args.filePaths.map((item) => String(item || "").trim()).filter(Boolean)))
      : [];
    if (requested.length === 0) return { ok: true, results: [], summary: { ok: 0, notFound: 0, failed: 0, skipped: 0 } };
    const records = await collectOrphanedAgents();
    const currentOrphans = new Map(records.map((record) => [codexSessionPathKey(record.filePath), record]));
    const safePaths = requested
      .map((filePath) => currentOrphans.get(codexSessionPathKey(filePath)))
      .filter((record) => !record?.auxiliaryVersion || args.versions?.[record.filePath] === record.auxiliaryVersion)
      .map((record) => record?.filePath)
      .filter((filePath): filePath is string => !!filePath);
    const result: any = await trashHistoryFilesMany(safePaths);
    const summary = result?.summary || { ok: 0, notFound: 0, failed: 0 };
    return {
      ...result,
      summary: { ...summary, skipped: Math.max(0, requested.length - safePaths.length) },
    };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

// 彻底删除指定历史文件（支持 WSL/UNC/Windows 路径候选）。
// 单条删除统一复用批量实现，避免重复执行慢速的物理删除和缓存写入。
ipcMain.handle('history.trash', async (_e, args: { filePath?: string }) => {
  const filePath = typeof args?.filePath === "string" ? args.filePath : "";
  const result: any = await trashHistoryFilesMany([filePath]);
  if (!result?.ok) return result;
  const item = Array.isArray(result.results) ? result.results[0] : null;
  if (item && !item.ok) return { ok: false, error: item.error || "Failed to delete permanently" };
  return {
    ok: true,
    ...(item?.notFound ? { notFound: true } : {}),
  };
});

// (trimmed) removed unused history.roots/listSplit/debugInfo handlers

const bindCapture = registerCapture(win => appWindowMetaByWindow.has(win), settings,
  () => recordingTray.disabled, keys => systemTray?.conflicts(keys));

// Utils: clipboard + save-as
ipcMain.handle('utils.copyText', async (_e, { text }: { text: string }) => {
  try { await clipboard.writeText(String(text ?? '')); return { ok: true }; } catch (e: any) { return { ok: false, error: String(e) }; }
});

/**
 * 中文说明：将路径规范化为“当前系统最可用”的剪贴板格式。
 * - Windows 下优先盘符路径（如 `C:\...`），其次 UNC；
 * - 其他平台优先返回存在的候选路径，最后回退原始值。
 */
function normalizePathForClipboard(rawPath: string): string {
  const raw = String(rawPath || "").trim();
  if (!raw) return "";
  const candidates = buildPathOpenCandidates(raw);
  if (candidates.length === 0) return raw;

  if (process.platform === "win32") {
    const drivePath = candidates.find((cand) => /^[a-zA-Z]:\\/.test(String(cand || "")));
    if (drivePath) return drivePath;
    const uncPath = candidates.find((cand) => /^\\\\/.test(String(cand || "")));
    if (uncPath) return uncPath;
  }

  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {}
  }
  return candidates[0] || raw;
}

/**
 * 中文说明：把路径转换为“当前系统可直接粘贴使用”的格式（用于复制路径）。
 */
ipcMain.handle('utils.normalizePathForClipboard', async (_e, { path: p }: { path: string }) => {
  try {
    const normalized = normalizePathForClipboard(String(p || ""));
    if (!normalized) return { ok: false, error: "invalid path" };
    return { ok: true, path: normalized };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle("utils.inputWindows", async event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !appWindowMetaByWindow.has(win) || event.senderFrame !== event.sender.mainFrame) return { ok: false };
  try {
    const items = await listInputWindows(desktopHelper);
    return { ok: true, items };
  } catch { return { ok: false }; }
});
ipcMain.handle("utils.pickInputWindow", async event => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !appWindowMetaByWindow.has(win) || event.senderFrame !== event.sender.mainFrame) return { ok: false };
  try {
    return { ok: true, item: await pickInputWindow(desktopHelper, win) };
  } catch { return { ok: false }; }
});
ipcMain.handle("utils.inputSkills", async (event, args) => {
  if (event.senderFrame !== event.sender.mainFrame) return { ok: false };
  try {
    const items = await listInputSkills(args, projects.listProjectsFromStore().map(project => project.winPath));
    return { ok: true, items };
  } catch { return { ok: false }; }
});

ipcMain.handle('utils.readText', async () => {
  try {
    const text = await clipboard.readText();
    return { ok: true, text };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('utils.readClipboardFiles', () => {
  if (process.platform !== "win32") return { ok: true, paths: [] };
  return readWindowsClipboardFiles(clipboard, resolveSystemBinary(path.join("WindowsPowerShell", "v1.0", "powershell.exe")));
});

ipcMain.handle('utils.perfLog', async (_e, { text }: { text: string }) => {
  try { perfLogger.log(`[renderer] ${String(text ?? '')}`); return { ok: true }; } catch (e: any) { return { ok: false, error: String(e) }; }
});

/**
 * 中文说明：白屏/强制刷新关键日志通道。
 * - 不受 `global.diagLog` 影响；
 * - 仍受 `global.whiteScreenLog` 统一控制。
 */
ipcMain.handle('utils.perfLogCritical', async (_e, { text }: { text: string }) => {
  try { logWhiteScreenDiagnostic(`[renderer] ${String(text ?? '')}`); return { ok: true }; } catch (e: any) { return { ok: false, error: String(e) }; }
});

ipcMain.handle('utils.fetchJson', async (_e, { url, timeoutMs, headers }: { url: string; timeoutMs?: number; headers?: Record<string, string> }) => {
  try {
    if (!url || typeof url !== 'string') throw new Error('invalid url');
    const controller = new AbortController();
    const maxTimeout = Math.max(1000, Number(timeoutMs ?? 10000));
    const timer = setTimeout(() => controller.abort(), maxTimeout);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...(headers || {})
        },
        redirect: 'follow'
      });
      clearTimeout(timer);
      const text = await res.text();
      if (!res.ok) {
        return { ok: false, status: res.status, error: `HTTP ${res.status}`, raw: text };
      }
      let data: any;
      try {
        data = text ? JSON.parse(text) : undefined;
      } catch (e: any) {
        return { ok: false, status: res.status, error: `invalid_json: ${String(e?.message || e)}`, raw: text };
      }
      return { ok: true, status: res.status, data };
    } catch (err: any) {
      clearTimeout(timer);
      return { ok: false, error: String(err?.message || err) };
    }
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('utils.saveText', async (_e, { content, defaultPath }: { content: string; defaultPath?: string }) => {
  try {
    const win = BrowserWindow.getFocusedWindow();
    const opts = {
      defaultPath: defaultPath || 'history.txt',
      filters: [ { name: 'Text', extensions: ['txt'] }, { name: 'JSON', extensions: ['json'] }, { name: 'All Files', extensions: ['*'] } ]
    } as any;
    const ret = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
    if (ret.canceled || !ret.filePath) return { ok: false, canceled: true };
    const fs = await import('node:fs/promises');
    await fs.writeFile(ret.filePath, String(content ?? ''), 'utf8');
    return { ok: true, path: ret.filePath };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 中文说明：探测当前 Gemini CLI 版本，并返回外部编辑器快捷键策略。
 */
ipcMain.handle('utils.gemini.versionShortcut', async (_e, args: {
  terminal?: TerminalMode;
  distro?: string;
  startupCmd?: string;
}) => {
  try {
    return await resolveGeminiExternalEditorShortcut({
      terminal: args?.terminal,
      distro: String(args?.distro || ""),
      startupCmd: String(args?.startupCmd || "gemini"),
    });
  } catch (e: any) {
    return { ok: false, shortcut: "auto", error: String(e) };
  }
});

/**
 * 中文说明：为 CodexFlow 启动的 WSL Gemini PTY 预创建外部编辑器桥接环境。
 * - 仅返回当前 PTY 需要注入的 env，不修改系统全局 `EDITOR/VISUAL`；
 * - 仅供 `Gemini + WSL + 超长文本` 的实验性发送优化使用。
 */
ipcMain.handle('utils.geminiWslEditor.prepareEnv', async (_e, args: {
  tabId: string;
  distro: string;
}) => {
  try {
    return await geminiWslEditor.prepareGeminiWslEditorEnv({
      tabId: String(args?.tabId || ""),
      distro: String(args?.distro || ""),
    });
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 中文说明：写入本次 Gemini WSL 外部编辑器发送所需的 source/status 文件。
 */
ipcMain.handle('utils.geminiWslEditor.writeSource', async (_e, args: {
  tabId: string;
  distro: string;
  content: string;
}) => {
  try {
    return await geminiWslEditor.writeGeminiWslEditorSource({
      tabId: String(args?.tabId || ""),
      distro: String(args?.distro || ""),
      content: String(args?.content ?? ""),
    });
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 中文说明：读取指定 tab 的 Gemini WSL 外部编辑器执行状态。
 */
ipcMain.handle('utils.geminiWslEditor.readStatus', async (_e, args: {
  tabId: string;
  distro: string;
}) => {
  try {
    return await geminiWslEditor.readGeminiWslEditorStatus({
      tabId: String(args?.tabId || ""),
      distro: String(args?.distro || ""),
    });
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 读取本地普通文件的 UTF-8 文本内容并直接写入系统剪贴板。
 */
ipcMain.handle('utils.copyFileContents', async (_e, { path: p }: { path: string }) => {
  try {
    if (!p || typeof p !== 'string') throw new Error('invalid path');
    const candidates = buildPathOpenCandidates(String(p));
    for (const cand of candidates) {
      try {
        if (!path.isAbsolute(cand)) continue;
        const stat = await fsp.stat(cand);
        if (!stat.isFile()) continue;
        const text = await fsp.readFile(cand, 'utf8');
        await clipboard.writeText(text);
        return { ok: true };
      } catch {}
    }
    throw new Error('no valid file');
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('utils.showInFolder', async (_e, { path: p }: { path: string }) => {
  try {
    if (!p || typeof p !== 'string') throw new Error('invalid path');
    const candidates = buildPathOpenCandidates(String(p));
    // Try showItemInFolder for first existing file; else open containing directory
    for (const cand of candidates) {
      try {
        if (fs.existsSync(cand)) {
          shell.showItemInFolder(cand);
          return { ok: true };
        }
        const dir = path.dirname(cand);
        if (fs.existsSync(dir)) {
          await shell.openPath(dir);
          return { ok: true, openedDir: dir };
        }
      } catch {}
    }
    throw new Error('no valid path');
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

// Images API：粘贴图片保存 & 剪贴板读取
ipcMain.handle("images.saveCapture", async (event, { bytes, options }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !appWindowMetaByWindow.has(win) || event.senderFrame !== event.sender.mainFrame) throw Error("forbidden");
  const result = await images.saveFromBuffer(checkImage(bytes), { ...options, prefix: "capture", ext: "png" });
  if (result.ok) sessionPastedImages.add(result.winPath);
  return result;
});

ipcMain.handle('images.saveDataURL', async (_e, {
  dataURL,
  projectWinRoot,
  projectWslRoot,
  projectName,
  ext,
  prefix,
  providerId,
  runtimeEnv,
  distro,
}: {
  dataURL: string;
  projectWinRoot?: string;
  projectWslRoot?: string;
  projectName?: string;
  ext?: string;
  prefix?: string;
  providerId?: string;
  runtimeEnv?: TerminalMode;
  distro?: string;
}) => {
  try {
    const res: any = await images.saveFromDataURL(dataURL, {
      projectWinRoot,
      projectWslRoot,
      projectName,
      ext,
      prefix,
      providerId,
      runtimeEnv,
      distro,
    });
    try { if (res && res.ok && typeof res.winPath === 'string') sessionPastedImages.add(res.winPath); } catch {}
    return res;
  } catch (e: any) {
    return { ok: false, error: String(e) } as any;
  }
});

ipcMain.handle('images.clipboardHasImage', async () => {
  try { return { ok: true, has: await images.clipboardHasImage() }; } catch (e: any) { return { ok: false, error: String(e) }; }
});

ipcMain.handle('images.saveFromClipboard', async (_e, {
  projectWinRoot,
  projectWslRoot,
  projectName,
  prefix,
  providerId,
  runtimeEnv,
  distro,
}: {
  projectWinRoot?: string;
  projectWslRoot?: string;
  projectName?: string;
  prefix?: string;
  providerId?: string;
  runtimeEnv?: TerminalMode;
  distro?: string;
}) => {
  try {
    const res: any = await images.readClipboardAsPNGAndSave({
      projectWinRoot,
      projectWslRoot,
      projectName,
      ext: 'png',
      prefix,
      providerId,
      runtimeEnv,
      distro,
    });
    try { if (res && res.ok && typeof res.winPath === 'string') sessionPastedImages.add(res.winPath); } catch {}
    return res;
  } catch (e: any) {
    return { ok: false, error: String(e) } as any;
  }
});

ipcMain.handle('images.copyToClipboard', async (_e, {
  localPath,
  src,
  fallbackSrc,
}: {
  localPath?: string;
  src?: string;
  fallbackSrc?: string;
}) => {
  try {
    if ([src, fallbackSrc].some((source) => /^codexflow-history:\/\//i.test(String(source || "")))) {
      await getHistoryDetailService().copyImage(_e.sender.id, [src || "", fallbackSrc || ""]);
      return { ok: true };
    }
    return await images.copyImageToClipboard({
      localPath,
      src: historyImageTransport.resolveSource(src),
      fallbackSrc: historyImageTransport.resolveSource(fallbackSrc),
    });
  } catch (e: any) {
    return { ok: false, error: String(e) } as any;
  }
});

ipcMain.handle('images.materializePreviewURL', async (_e, { src }: { src?: string }) => {
  try {
    const resolved = historyImageTransport.resolveSource(src);
    if (isHistoryImageReference(src) && !resolved)
      return { ok: false, error: "历史图片引用已过期，请重新打开会话。" };
    return await images.materializeImagePreviewURL(resolved);
  } catch (e: any) {
    return { ok: false, error: String(e) } as any;
  }
});

ipcMain.handle('images.trash', async (_e, { winPath }: { winPath: string }) => {
  if (scheduledMessages.protectsImage(winPath)) return { ok: true };
  try {
    if (!winPath || typeof winPath !== 'string') throw new Error('invalid path');
    try {
      await fsp.rm(winPath, { force: true });
      return { ok: true };
    } catch (e1: any) {
      return { ok: false, error: String(e1) };
    }
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 中文说明：构造“系统可打开路径”候选列表（兼容 Windows 盘符、slash-prefixed 盘符、WSL 与 /mnt）。
 */
function buildPathOpenCandidates(rawPath: string): string[] {
  const candidates: string[] = [];
  const push = (value?: string) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };

  const raw = String(rawPath || "");
  push(normalizePathOpenCandidate(raw, process.platform));

  if (process.platform === "win32") {
    const m = raw.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
    if (m) push(`${m[1].toUpperCase()}:\\${m[2].replace(/\//g, "\\")}`);
    if (/^\//.test(raw)) {
      try {
        const unc = wsl.wslToUNC(raw, settings.getSettings().distro || "Ubuntu-24.04");
        push(unc);
      } catch {}
    }
  }

  return candidates;
}

/**
 * 中文说明：将位置参数归一化为正整数（1-based），非法时返回 undefined。
 */
function normalizeOpenPosition(value: unknown): number | undefined {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.floor(n);
}

/**
 * 中文说明：生成“路径:行:列”参数。
 */
function buildPathLineColumnArg(targetPath: string, line: number, column: number): string {
  const p = String(targetPath || "").trim();
  if (!p) return "";
  const l = Math.max(1, Math.floor(line));
  const c = Math.max(1, Math.floor(column));
  return `${p}:${l}:${c}`;
}

/**
 * 中文说明：将参数安全转为 shell 字面量（用于命令模板占位符替换）。
 */
function escapeShellArg(raw: string): string {
  const value = String(raw || "");
  if (process.platform === "win32") return `"${value.replace(/"/g, '\\"')}"`;
  return `'${value.replace(/'/g, `'\"'\"'`)}'`;
}

/**
 * 中文说明：将命令模板中的占位符替换为具体值（未知占位符保持原样）。
 */
function applyCommandTemplate(template: string, variables: Record<string, string>): string {
  return String(template || "").replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g, (all, key) => {
    if (Object.prototype.hasOwnProperty.call(variables, key)) return variables[key] as string;
    return all;
  });
}

/**
 * 中文说明：解析命令模板所需的项目路径；若未提供项目路径则退化为目标文件所在目录。
 */
function resolveProjectPathForIdeCommand(rawProjectPath: string, targetPath: string): string {
  const projectPath = String(rawProjectPath || "").trim();
  if (!projectPath) return path.dirname(targetPath);
  const candidates = buildPathOpenCandidates(projectPath);
  for (const cand of candidates) {
    try {
      if (fs.existsSync(cand)) return cand;
    } catch {}
  }
  return candidates[0] || projectPath;
}

/**
 * 中文说明：构造自定义 IDE 命令模板占位符。
 */
function buildIdeCommandTemplateVars(targetPath: string, line: number, column: number, projectPath?: string): Record<string, string> {
  const p = String(targetPath || "").trim();
  const l = Math.max(1, Math.floor(line));
  const c = Math.max(1, Math.floor(column));
  const project = String(projectPath || "").trim() || path.dirname(p);
  const pathLineCol = buildPathLineColumnArg(p, l, c);
  return {
    line: String(l),
    column: String(c),
    path: escapeShellArg(p),
    project: escapeShellArg(project),
    pathLineCol: escapeShellArg(pathLineCol),
    rawPath: p,
    rawProject: project,
    rawPathLineCol: pathLineCol,
  };
}

/**
 * 中文说明：执行自定义 IDE 命令模板（成功启动即返回 true）。
 */
async function tryOpenPathAtPositionWithCustomCommand(
  template: string,
  targetPath: string,
  line: number,
  column: number,
  projectPath?: string,
): Promise<boolean> {
  const cmdTemplate = String(template || "").trim();
  if (!cmdTemplate) return false;
  const p = String(targetPath || "").trim();
  if (!p) return false;
  const vars = buildIdeCommandTemplateVars(p, line, column, projectPath);
  const rendered = applyCommandTemplate(cmdTemplate, vars).trim();
  if (!rendered) return false;
  try {
    return await spawnDetachedShellSafe(rendered, { windowsHide: false, timeoutMs: 2400 });
  } catch {
    return false;
  }
}

/**
 * 查询 Windows 卸载注册表中的 Rider 安装目录。
 * 旧版 Toolbox 脚本可能仍在 PATH 中，但注册表通常保留当前安装位置。
 */
async function queryRiderRegistryInstallLocations(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const hives = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];
  /**
   * 查询单个卸载注册表根，并在超时或读取失败时返回空结果。
   */
  const query = (hive: string): Promise<string> => new Promise((resolve) => {
    try {
      (execFile as any)(
        "reg.exe",
        ["query", hive, "/s", "/v", "InstallLocation"],
        {
          encoding: "buffer",
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          timeout: 5_000,
        },
        (error: any, stdout: Buffer | string) => {
          if (error) {
            resolve("");
            return;
          }
          try {
            resolve(decodeRegOutput(stdout));
          } catch {
            resolve(String(stdout || ""));
          }
        },
      );
    } catch {
      resolve("");
    }
  });

  const rawOutputs = await Promise.all(hives.map((hive) => query(hive)));
  const locations: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawOutputs) {
    for (const location of parseRiderRegistryInstallLocations(raw)) {
      const key = location.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      locations.push(location);
    }
  }
  return locations;
}

/**
 * 获取当前可用的 Rider 可执行文件，并过滤已卸载版本留下的无效路径。
 * 结果短期缓存，兼顾重复点击性能与安装、升级 Rider 后自动恢复。
 */
async function getRiderExecutablePaths(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const now = Date.now();
  if (riderExecutablePathsCache && riderExecutablePathsCache.expiresAt > now)
    return riderExecutablePathsCache.paths;
  if (riderExecutablePathsPromise) return await riderExecutablePathsPromise;

  riderExecutablePathsPromise = (async () => {
    const pathValue = String(process.env.Path || process.env.PATH || "");
    const pathEntries = pathValue.split(";").map((entry) => entry.trim()).filter(Boolean);
    const registryInstallLocations = await queryRiderRegistryInstallLocations();
    const candidates = buildRiderExecutableCandidates({
      platform: process.platform,
      pathEntries,
      registryInstallLocations,
      environment: process.env,
    });
    const available = await Promise.all(candidates.map(isFile));
    const existing = candidates.filter((_, index) => available[index]);
    logIdeOpenTrace(
      `rider.discovery candidates=${candidates.length} existing=${existing.length} registry=${registryInstallLocations.length}`,
    );
    for (const candidate of existing)
      logIdeOpenTrace(`rider.discovery.path path="${clampLogValue(candidate)}"`);
    return existing;
  })().catch((error) => {
    logIdeOpenTrace(`rider.discovery.fail error="${clampLogValue(error)}"`);
    return [];
  });

  try {
    const paths = await riderExecutablePathsPromise;
    riderExecutablePathsCache = {
      paths,
      expiresAt: Date.now() + RIDER_EXECUTABLE_PATHS_CACHE_TTL_MS,
    };
    return paths;
  } finally {
    riderExecutablePathsPromise = null;
  }
}

let registeredApps: { until: number; output: Promise<string> } | undefined;

/** 常规位置找不到程序时才查询系统应用路径，多个编辑器共用结果。 */
function readRegisteredApps(refresh: boolean): Promise<string> {
  if (registeredApps && !refresh && registeredApps.until > Date.now()) return registeredApps.output;
  const reg = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
  const output = Promise.all(["HKCU", "HKLM"].map(hive => new Promise<string>(resolve => {
    execFile(reg, ["query", hive + "\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths", "/s", "/ve"],
      { encoding: "buffer", timeout: 1500, windowsHide: true },
      (error, stdout) => resolve(error ? "" : decodeRegOutput(stdout)));
  }))).then(results => results.join("\n"));
  registeredApps = { until: Date.now() + 60_000, output };
  return output;
}

/** 按需查找，Windows 内置编辑器直接启动可执行文件。 */
const detectEditor = createEditorResolver(async (id, refresh) => {
  if (process.platform !== "win32" || id === "other") return "";
  if (id === "notepad")
    return firstEditorPath([path.join(process.env.SystemRoot || "C:\\Windows", "System32", "notepad.exe")]);
  if (id === "rider") {
    if (refresh) riderExecutablePathsCache = null;
    return (await getRiderExecutablePaths())[0] || "";
  }
  const common = await firstEditorPath(editorCandidates(id, process.env));
  if (common) return common;
  return firstEditorPath(registeredEditorPaths(id, await readRegisteredApps(refresh)));
});

/** 仅采用能阻塞到文件关闭的编辑命令，保留项目优先级。 */
async function manualPromptEditor(project: string): Promise<string> {
  const preference = selectEditor(null, project ? getProjectPreferredIde(project) : null, settings.getSettings().ideOpen);
  if (preference?.mode === "custom") return /(?:^|\s)--?wait(?:\s|$)/.test(preference.customCommand || "") && !/[{}]/.test(preference.customCommand || "") ? preference.customCommand! : "";
  const choices = preference?.builtinId ? [preference.builtinId] : ["cursor", "windsurf", "vscode", "rider", "notepadpp", "notepad"] as const;
  for (const id of choices) {
    if (id === "other") continue;
    const file = preference?.paths?.[id] || (id === "notepad" ? path.join(process.env.SystemRoot || "", "System32", "notepad.exe") : await detectEditor(id));
    if (file && await isFile(file)) return '"' + file + '"' + (id === "notepad" ? "" : id === "notepadpp" ? " -multiInst" : " --wait");
  }
  return "";
}

ipcMain.handle("utils.detectEditor", async (_event, args: { id: BuiltinIdeId; refresh?: boolean }) => {
  try {
    const id = normalizeBuiltinIdeId(args?.id);
    if (!id) return { ok: false, error: "invalid editor" };
    const file = await detectEditor(id, args.refresh === true);
    const protocol = !file && id === "cursor" && !!app.getApplicationNameForProtocol("cursor://file");
    return { ok: true, path: file, protocol };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

/**
 * 中文说明：通过 Cursor 协议兜底尝试打开文件定位（仅用于命令唤起失败后的最后手段）。
 */
async function tryOpenPathAtPositionWithCursorProtocol(targetPath: string, line: number, column: number): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const p = String(targetPath || "").trim();
  if (!p) return false;
  const l = Math.max(1, Math.floor(line));
  const c = Math.max(1, Math.floor(column));
  const normalized = p.replace(/\\/g, "/");
  const filePart = /^[a-zA-Z]:\//.test(normalized) ? `/${normalized}` : normalized;
  const fileUri = `file://${filePart}`;
  const uriCandidates = [
    `cursor://file${encodeURI(filePart)}:${l}:${c}`,
    `cursor://file${encodeURI(filePart)}`,
    `cursor://open?url=${encodeURIComponent(fileUri)}&line=${l}&column=${c}`,
  ];
  if (!app.getApplicationNameForProtocol(uriCandidates[0])) {
    logIdeOpenTrace("cursor.protocol.skip reason=no_handler");
    return false;
  }
  for (const uri of uriCandidates) {
    logIdeOpenTrace(`cursor.protocol.begin uri="${clampLogValue(uri)}"`);
    try {
      await shell.openExternal(uri);
      logIdeOpenTrace(`cursor.protocol.done ok=1 uri="${clampLogValue(uri)}"`);
      return true;
    } catch (e: any) {
      logIdeOpenTrace(`cursor.protocol.done ok=0 uri="${clampLogValue(uri)}" err="${clampLogValue(String(e?.message || e))}"`);
    }
  }
  return false;
}

/** 手选路径失效时重查同一款编辑器，避免误开其他程序或重复启动窗口。 */
async function launchEditor(id: BuiltinIdeId, target: string, line: number, column: number, manual?: string): Promise<boolean> {
  const args = editorArgs(id, target, line, column);
  /** 直接传参，不把命令解释器启动成功当成编辑器已打开。 */
  const launch = (file: string, argv = args) => spawnDetachedSafe(file, argv, { windowsHide: false, timeoutMs: 2200 });
  if (process.platform !== "win32") {
    if (id === "rider" && process.platform === "darwin")
      return launch("open", ["-a", "Rider", "--args", ...args]);
    if (id === "vscode") return await launch("code") || launch("code-insiders");
    if (id === "cursor" || id === "windsurf" || id === "rider") return launch(id);
    return false;
  }
  if (manual && await launch(manual)) return true;
  if (id === "other") return false;
  const file = await detectEditor(id);
  if (file && file !== manual && await launch(file)) return true;
  if (file) {
    const next = await detectEditor(id, true);
    if (next && next !== file && next !== manual && await launch(next)) return true;
  }
  return id === "cursor" && tryOpenPathAtPositionWithCursorProtocol(target, line, column);
}

/** 无绑定时保留原来的优先顺序，最后尝试支持行列定位的 Notepad++。 */
async function openWithEditor(preference: ProjectIdePreference | null, target: string, line: number, column: number, projectPath: string): Promise<boolean> {
  if (preference?.mode === "custom")
    return tryOpenPathAtPositionWithCustomCommand(preference.customCommand || "", target, line, column, resolveProjectPathForIdeCommand(projectPath, target));
  if (preference?.builtinId)
    return launchEditor(preference.builtinId, target, line, column, preference.paths?.[preference.builtinId]);
  for (const id of ["cursor", "windsurf", "vscode", "rider", "notepadpp"] as const)
    if (await launchEditor(id, target, line, column)) return true;
  return false;
}

ipcMain.handle('utils.openPath', async (_e, { path: p }: { path: string }) => {
  try {
    if (!p || typeof p !== 'string') throw new Error('invalid path');
    const candidates = buildPathOpenCandidates(String(p));
    for (const cand of candidates) {
      try {
        if (fs.existsSync(cand)) {
          const err = await shell.openPath(cand);
          if (!err) return { ok: true };
        }
      } catch {}
    }
    throw new Error('no valid path');
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 有明确选择时只尝试指定编辑器，失败后由界面提供重新定位入口。 */
ipcMain.handle("utils.openPathAtPosition", async (_e, args: { path: string; line?: number; column?: number; projectPath?: string; editorOnly?: boolean; builtinId?: BuiltinIdeId }) => {
  try {
    if (!args?.path || typeof args.path !== "string") throw new Error("invalid path");
    const once = normalizeBuiltinIdeId(args.builtinId);
    if (args.builtinId !== undefined && !once) throw new Error("invalid editor");
    const line = normalizeOpenPosition(args.line);
    const column = normalizeOpenPosition(args.column) || 1;
    const projectPath = String(args.projectPath || "").trim();
    const global = settings.getSettings().ideOpen;
    const project = projectPath ? getProjectPreferredIde(projectPath) : null;
    for (const cand of buildPathOpenCandidates(args.path)) {
      const info = await fsp.stat(cand).catch(() => null);
      if (!info) continue;
      const preferred = selectEditor(once, projectPath ? project : findProjectPreferredIdeForTargetPath(cand), global);
      if (info.isFile() && (line || preferred || args.editorOnly)) {
        logIdeOpenTrace("open editor=" + (preferred?.builtinId || preferred?.mode || "auto") + " line=" + (line || 1));
        if (await openWithEditor(preferred, cand, line || 1, column, projectPath))
          return { ok: true, fallback: false };
        if (preferred) return { ok: false, editorUnavailable: true, error: "Editor unavailable" };
      }
      if (once || args.editorOnly === true) continue;
      const err = await shell.openPath(cand);
      if (!err) return { ok: true, fallback: !!line };
    }
    return { ok: false, error: "no valid path" };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});

/**
 * 中文说明：读取指定项目根目录绑定的 IDE。
 */
ipcMain.handle("utils.projectIde.get", async (_e, args: { projectPath: string }) => {
  try {
    const projectPath = String(args?.projectPath || "").trim();
    const config = projectPath ? getProjectPreferredIde(projectPath) : null;
    const ideId = config && config.mode === "builtin" ? normalizeBuiltinIdeId(config.builtinId) : null;
    return { ok: true, config, ideId, global: settings.getSettings().ideOpen };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 中文说明：设置或清除指定项目根目录的 IDE 绑定。
 */
ipcMain.handle("utils.projectIde.set", async (_e, args: { projectPath: string; ideId?: string | null; config?: ProjectIdePreference | null }) => {
  try {
    const projectPath = String(args?.projectPath || "").trim();
    if (!projectPath) return { ok: false, error: "missing projectPath" };
    const hasIdeId = !!(args && Object.prototype.hasOwnProperty.call(args, "ideId"));
    let normalized: ProjectIdePreference | null = null;
    const hasConfig = !!(args && Object.prototype.hasOwnProperty.call(args, "config"));
    if (!hasConfig && !hasIdeId) return { ok: false, error: "missing config or ideId" };
    if (hasConfig) {
      if (args?.config == null) {
        normalized = null;
      } else {
        normalized = normalizeProjectIdePreference(args.config);
        if (!normalized) return { ok: false, error: "invalid config" };
      }
    } else {
      const ideRaw = String(args?.ideId || "").trim().toLowerCase();
      if (!ideRaw) {
        normalized = null;
      } else {
        const builtinId = normalizeBuiltinIdeId(ideRaw);
        if (!builtinId || builtinId === "other") return { ok: false, error: "invalid ideId" };
        normalized = { mode: "builtin", builtinId };
      }
    }
    setProjectPreferredIde(projectPath, normalized);
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

// 打开外部 URL（仅 http/https），避免在渲染进程使用 window.open 导致新窗口执行不受控脚本
ipcMain.handle('utils.openExternalUrl', async (_e, { url }: { url: string }) => {
  try {
    const s = String(url || '').trim();
    if (!/^https?:\/\//i.test(s)) throw new Error('invalid url');
    await shell.openExternal(s);
    return { ok: true } as const;
  } catch (e: any) {
    return { ok: false, error: String(e) } as const;
  }
});

// 列出系统已安装字体（Windows）：解析注册表 HKLM/HKCU 下的 Fonts 键
ipcMain.handle('utils.listFonts', async () => {
  try {
    if (process.platform !== 'win32') return { ok: true, fonts: [] as string[] } as const;
    const execFile = await import('node:child_process').then(m => m.execFile);
    const query = (hive: string): Promise<string> => new Promise((resolve) => {
      try {
        // 以 Buffer 获取原始字节，避免被错误地按 UTF-8 解码
        (execFile as any)('reg.exe', ['query', hive], { encoding: 'buffer', windowsHide: true }, (err: any, stdout: Buffer) => {
          if (err) { resolve(''); return; }
          try { resolve(decodeRegOutput(stdout)); } catch { resolve(String((stdout as any) || '')); }
        });
      } catch { resolve(''); }
    });
    const [sysRaw, userRaw] = await Promise.all([
      query('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'),
      query('HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'),
    ]);
    const lines = (sysRaw + '\n' + userRaw).split(/\r?\n/);
    const list: string[] = [];
    for (const line of lines) {
      const m = line.match(/^\s*(.+?)\s+REG_SZ\s+/i);
      if (!m) continue;
      let name = m[1].trim();
      // 去掉括号内类型后缀，如 "(TrueType)"、"(OpenType)"
      name = name.replace(/\s*\((TrueType|OpenType)\)$/i, '').trim();
      if (!name) continue;
      // 规整大小写并去重（按不区分大小写）
      if (!list.some((x) => x.toLowerCase() === name.toLowerCase())) list.push(name);
    }
    // 排序：本地化无关的字母序（简单按 toLowerCase 排）
    const fonts = list.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    return { ok: true, fonts } as const;
  } catch (e: any) {
    return { ok: false, error: String(e) } as const;
  }
});

// 列出系统字体（含是否等宽）：基于字体文件元数据（post.isFixedPitch / OS/2.PANOSE.Proportion）
ipcMain.handle('utils.listFontsDetailed', async () => {
  try {
    if (process.platform !== 'win32') return { ok: true, fonts: [] as Array<{ name: string; file?: string; monospace: boolean }> } as const;
    if (__fontsDetailedCache && __fontsDetailedCache.length > 0) {
      return { ok: true, fonts: __fontsDetailedCache } as const;
    }
    if (__fontsDetailedPending) {
      return await __fontsDetailedPending;
    }
    const compute = async () => {
      const execFile = await import('node:child_process').then(m => m.execFile);
      const query = (hive: string): Promise<string> => new Promise((resolve) => {
        try {
          (execFile as any)('reg.exe', ['query', hive], { encoding: 'buffer', windowsHide: true }, (err: any, stdout: Buffer) => {
            if (err) { resolve(''); return; }
            try { resolve(decodeRegOutput(stdout)); } catch { resolve(String((stdout as any) || '')); }
          });
        } catch { resolve(''); }
      });
      const [sysRaw, userRaw] = await Promise.all([
        query('HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'),
        query('HKCU\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'),
      ]);
      const lines = (sysRaw + '\n' + userRaw).split(/\r?\n/);
      const pairs: Array<{ name: string; file: string }> = [];
      for (const line of lines) {
        const m = line.match(/^\s*(.+?)\s+REG_SZ\s+(.+)$/i);
        if (!m) continue;
        let name = m[1].trim();
        let file = m[2].trim();
        name = name.replace(/\s*\((TrueType|OpenType|Raster)\)$/i, '').trim();
        if (!name) continue;
        const candidates: string[] = [];
        const isAbs = /^(?:[a-zA-Z]:\\|\\\\)/.test(file);
        if (isAbs) {
          candidates.push(file);
        } else {
          const sysFonts = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', file);
          const userFonts = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts', file);
          candidates.push(sysFonts, userFonts);
        }
        let resolved = '';
        for (const cand of candidates) { try { if (fs.existsSync(cand)) { resolved = cand; break; } } catch {} }
        pairs.push({ name, file: resolved || file });
      }
      const seen = new Set<string>();
      const uniques: Array<{ name: string; file: string }> = [];
      for (const p of pairs) {
        const k = p.name.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        uniques.push(p);
      }
      const pLimitLocal = (max: number) => {
        let running = 0; const queue: Array<() => void> = [];
        const next = () => { running--; const fn = queue.shift(); if (fn) fn(); };
        return function <T>(task: () => Promise<T>): Promise<T> {
          return new Promise((resolve, reject) => {
            const run = () => { running++; task().then((v) => { next(); resolve(v); }).catch((e) => { next(); reject(e); }); };
            if (running < max) run(); else queue.push(run);
          });
        };
      };
      const limit = pLimitLocal(3);
      const results: Array<{ name: string; file?: string; monospace: boolean }> = new Array(uniques.length);
      await Promise.all(uniques.map((item, idx) => limit(async () => {
        let monospace = false;
        const file = item.file;
        try {
          if (file && fs.existsSync(file) && /\.(ttf|otf)$/i.test(file)) {
            const buf = await fsp.readFile(file);
            let arrayBuffer: ArrayBuffer;
            const raw = buf.buffer;
            if (raw instanceof ArrayBuffer) {
              if (buf.byteOffset === 0 && buf.byteLength === raw.byteLength) {
                arrayBuffer = raw.slice(0) as ArrayBuffer;
              } else {
                arrayBuffer = raw.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
              }
            } else {
              arrayBuffer = new ArrayBuffer(buf.byteLength);
              new Uint8Array(arrayBuffer).set(buf);
            }
            const font = opentype.parse(arrayBuffer);
            const post: any = (font as any)?.tables?.post;
            const os2: any = (font as any)?.tables?.os2;
            if (post && typeof post.isFixedPitch === 'number') monospace = !!post.isFixedPitch;
            if (!monospace && os2 && os2.panose) {
              const pan = os2.panose;
              if (Array.isArray(pan) && pan.length >= 4) monospace = Number(pan[3]) === 9;
              else if (typeof pan === 'object' && pan !== null && typeof (pan as any).proportion !== 'undefined') monospace = Number((pan as any).proportion) === 9;
            }
          }
        } catch {}
        results[idx] = { name: item.name, file: fs.existsSync(file) ? file : undefined, monospace };
      })));
      results.sort((a, b) => (Number(b.monospace) - Number(a.monospace)) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      return results;
    };
    __fontsDetailedPending = (async () => {
      try {
        const fonts = await compute();
        __fontsDetailedCache = fonts;
        __fontsDetailedCacheAt = Date.now();
        return { ok: true, fonts } as const;
      } catch (e: any) {
        return { ok: false, error: String(e), fonts: [] } as const;
      } finally {
        __fontsDetailedPending = null;
      }
    })();
    return await __fontsDetailedPending;
  } catch (e: any) {
    return { ok: false, error: String(e), fonts: [] } as const;
  }
});

// 系统信息（用于渲染层判定 Windows 构建号，从而启用 xterm reflow）
ipcMain.handle('utils.getWindowsInfo', async () => {
  try {
    const platform = process.platform;
    if (platform !== 'win32') return { ok: true, platform } as const;
    const rel = os.release() || '';
    let buildNumber: number | undefined = undefined;
    try {
      const m = rel.match(/^\d+\.\d+\.(\d+)/);
      if (m && m[1]) buildNumber = Math.max(0, Number(m[1]));
    } catch {}
    const conptyAvailable = typeof buildNumber === 'number' ? (buildNumber >= 18362) : true;
    const backend = conptyAvailable ? 'conpty' : undefined;
    return { ok: true, platform, buildNumber, backend, conptyAvailable } as const;
  } catch (e: any) {
    return { ok: false, error: String(e) } as const;
  }
});
ipcMain.handle('utils.detectPwsh', async () => {
  try {
    const path = await detectPwshExecutable();
    return { ok: true, available: !!path, path: path || undefined } as const;
  } catch (e: any) {
    return { ok: false, error: String(e), available: false } as const;
  }
});

// 应用版本与资源路径（用于 About 页面与打开 LICENSE/NOTICE）
ipcMain.handle('app.getVersion', async () => {
  try { return { ok: true, version: app.getVersion() }; } catch (e: any) { return { ok: false, error: String(e) }; }
});
ipcMain.handle('app.getPaths', async () => {
  try {
    const isDev = !app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR;
    const root = isDev ? process.cwd() : path.join(process.resourcesPath, 'app');
    const licensePath = path.join(root, 'LICENSE');
    const noticePath = path.join(root, 'NOTICE');
    return { ok: true, licensePath, noticePath } as const;
  } catch (e: any) {
    return { ok: false, error: String(e) } as const;
  }
});

// 应用品牌资源，供无边框窗口自绘顶栏使用
ipcMain.handle("app.getBrandAssets", async () => {
  try {
    return {
      ok: true,
      title: app.getName() || "CodexFlow",
      iconDataUrl: resolveAppBrandIconDataUrl(),
    } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

// 仅允许应用页面恢复自身窗口的输入焦点。
ipcMain.handle("app.recoverInputFocus", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || !appWindowMetaByWindow.has(win) || event.senderFrame !== event.sender.mainFrame)
    return { ok: false };
  const ok = recoverWindowInputFocus(win, true);
  if (ok) perfLogger.logAlways(`[input-focus] recovered window=${getAppWindowMeta(win).windowId}`);
  return { ok };
});

// 当前窗口状态，供无边框窗口初始化控制按钮图标
ipcMain.handle("app.getWindowState", async (event) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { ok: false, error: "window_unavailable" } as const;
    return { ok: true, isMaximized: win.isMaximized() } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

// 当前窗口控制，仅作用于发起请求的 BrowserWindow
ipcMain.handle("app.controlWindow", async (event, action?: string) => {
  try {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return { ok: false, error: "window_unavailable" } as const;
    const safeAction = String(action || "").trim();
    if (safeAction === "minimize") {
      win.minimize();
      return { ok: true, isMaximized: win.isMaximized() } as const;
    }
    if (safeAction === "toggleMaximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return { ok: true, isMaximized: win.isMaximized() } as const;
    }
    if (safeAction === "close") {
      win.close();
      return { ok: true } as const;
    }
    return { ok: false, error: "unsupported_action" } as const;
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) } as const;
  }
});

ipcMain.handle('app.getEnvMeta', async () => {
  try {
    const isDev = !app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR;
    const devServerUrl = resolveDevServerUrl(process.argv);
    const protocol = devServerUrl ? 'http' : 'file';
    return { ok: true, isDev, devServerUrl: devServerUrl || null, protocol } as const;
  } catch (e: any) {
    return { ok: false, error: String(e) } as const;
  }
});

// 打开外部 WSL 控制台（以"打开 WSL 终端 -> cd 到目录 -> 执行 codex"为准则，优先稳健性）
  ipcMain.handle('utils.openExternalWSLConsole', async (_e, args: { wslPath?: string; winPath?: string; distro?: string; startupCmd?: string }) => {
  try {
    const platform = process.platform;
    const cfg = settings.getSettings();
    const activeProviderId = resolveActiveProviderId(cfg);
    const activeEnv = resolveProviderRuntimeEnvFromSettings(cfg, activeProviderId);
    const defaultStartupCmd = resolveProviderStartupCmdFromSettings(cfg, activeProviderId);

    const requestedDistro = (() => {
      const raw = (typeof args?.distro === "string" && args.distro.trim().length > 0)
        ? args.distro
        : (activeEnv.distro || cfg.distro || "Ubuntu-24.04");
      return String(raw || "").trim() || "Ubuntu-24.04";
    })();
    let wslPath = String(args?.wslPath || '').trim();
    const winPath = String(args?.winPath || '').trim();
    const startupCmd = String((typeof args?.startupCmd === "string" ? args.startupCmd : defaultStartupCmd) ?? "").trim();
    const title = (() => {
      if (activeProviderId === "codex") return "Codex";
      if (activeProviderId === "claude") return "Claude";
      if (activeProviderId === "gemini") return "Gemini";
      if (activeProviderId === "terminal") return "Terminal";
      return activeProviderId || "Codex";
    })();

    const guardKey = [
      "openExternalWSLConsole",
      platform,
      requestedDistro,
      wslPath,
      winPath,
      startupCmd,
    ].join("|");
    if (shouldSkipExternalConsoleLaunch(guardKey)) return { ok: true, skipped: true } as const;

    // 路径转换：若仅给了 Windows 路径，转换为 WSL 路径；均为空则使用 ~
    if (!wslPath && winPath) {
      try { wslPath = wsl.winToWsl(winPath, requestedDistro); } catch {}
    }
    if (!wslPath) wslPath = '~';

    // 组装 bash -lic 脚本：进入目录 -> 执行 codex -> 保持会话
    const esc = (s: string) => s.replace(/"/g, '\\"'); // 用于双引号内转义
    const cdCmd = wslPath === '~' ? 'cd ~' : `cd "${esc(wslPath)}"`;
    // 注意：避免在这里拼接 `;`，否则 Windows Terminal `wt.exe` 可能把 `;` 当作命令分隔符解析，
    // 进而把脚本拆成多段（如 if/then/else/fi），导致连开多个窗口并报错。
    const bashScript = startupCmd
      ? `(${cdCmd} || true) && (${startupCmd} || true) && exec bash`
      : `(${cdCmd} || true) && exec bash`;

    if (platform === 'win32') {
      // 仅当发行版存在时才附加 -d <distro>，否则回退到默认发行版
      const hasDistro = (() => { try { return wsl.distroExists(requestedDistro); } catch { return false; } })();
      const distroArgv = hasDistro ? ['-d', requestedDistro] as string[] : [];

      // 方案 A：Windows Terminal（new-tab，避免旧别名 nt），若存在则直接新开标签
      const canUseWt = !bashScript.includes(';');
      const wslExe = resolveSystemBinary('wsl.exe');
      const wtArgs = ['-w', '0', 'new-tab', '--title', title, '--', wslExe, ...distroArgv, '--', 'bash', '-lic', bashScript];
      if (canUseWt) {
        if (await spawnDetachedSafe('wt.exe', wtArgs, WT_VISIBLE_SPAWN_OPTS)) return { ok: true } as const;
        if (await spawnDetachedSafe('WindowsTerminal.exe', wtArgs, WT_VISIBLE_SPAWN_OPTS)) return { ok: true } as const;
      }

      // 方案 B：PowerShell Start-Process（不依赖 --cd，直接在 bash 中 cd）
      const psArgListParts = [
        ...(hasDistro ? [`'-d'`, `'${requestedDistro.replace(/'/g, "''")}'`] : []),
        `'--'`, `'bash'`, `'-lic'`, `'${bashScript.replace(/'/g, "''")}'`
      ];
      const wslExePs = wslExe.replace(/'/g, "''");
      const psCmd = `Start-Process -FilePath '${wslExePs}' -ArgumentList @(${psArgListParts.join(',')}) -WindowStyle Normal`;
      {
        const powershellExe = resolveSystemBinary('powershell.exe');
        if (await spawnDetachedSafe(powershellExe, ['-NoProfile', '-NonInteractive', '-Command', psCmd], { windowsHide: false })) return { ok: true } as const;
      }

      // 方案 C：cmd.exe /c start（最后兜底，且必须传空标题 `""`）
      {
        const cmdExe = resolveSystemBinary('cmd.exe');
        if (await spawnDetachedSafe(cmdExe, ['/c', 'start', '', wslExe, ...distroArgv, '--', 'bash', '-lic', bashScript], { windowsHide: false })) return { ok: true } as const;
      }

      throw new Error('failed to launch external WSL console');
    }

    // 非 Windows：尽力尝试常见终端（用于开发调试环境）
    const candidates: Array<{ cmd: string; args: string[] }> = [
      { cmd: 'x-terminal-emulator', args: ['-e', 'bash', '-lc', bashScript] },
      { cmd: 'gnome-terminal', args: ['--', 'bash', '-lc', bashScript] },
      { cmd: 'konsole', args: ['-e', 'bash', '-lc', bashScript] },
      { cmd: 'xterm', args: ['-e', 'bash', '-lc', bashScript] },
    ];
    for (const c of candidates) {
      try {
        const child = spawn(c.cmd, c.args, { detached: true, stdio: 'ignore', cwd: process.env.HOME });
        child.on('error', () => {});
        child.unref();
        return { ok: true } as const;
      } catch {}
    }
    throw new Error('no terminal available');
  } catch (e: any) {
    return { ok: false, error: String(e) } as const;
  }
});

// 打开选择目录对话并返回首个 Windows 路径与完整路径列表（若取消则返回 canceled）
ipcMain.handle('utils.chooseFolder', async (_e, args?: { title?: string; defaultPath?: string; multiSelections?: boolean }) => {
  try {
    const win = BrowserWindow.getFocusedWindow();
    const title = String(args?.title || "").trim();
    const defaultPath = String(args?.defaultPath || "").trim();
    const multiSelections = args?.multiSelections === true;
    const opts = {
      properties: ['openDirectory', ...(multiSelections ? ['multiSelections'] : [])],
      ...(title ? { title } : {}),
      ...(defaultPath ? { defaultPath } : {}),
    } as any;
    const ret = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (!ret || ret.canceled || !Array.isArray(ret.filePaths) || ret.filePaths.length === 0) return { ok: false, canceled: true };
    return { ok: true, path: ret.filePaths[0], paths: ret.filePaths };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

// 打开选择文件对话并返回选中的 Windows 路径列表（若取消则返回 canceled）
ipcMain.handle('utils.chooseFiles', async (_e, args?: { title?: string; defaultPath?: string; multiSelections?: boolean; filters?: Array<{ name: string; extensions: string[] }> }) => {
  try {
    const win = BrowserWindow.getFocusedWindow();
    const title = String(args?.title || "").trim();
    const defaultPath = String(args?.defaultPath || "").trim();
    const multiSelections = args?.multiSelections === true;
    const filters = Array.isArray(args?.filters)
      ? args.filters.filter((item) => item && typeof item.name === "string" && Array.isArray(item.extensions))
      : undefined;
    const opts = {
      properties: ['openFile', ...(multiSelections ? ['multiSelections'] : [])],
      ...(title ? { title } : {}),
      ...(defaultPath ? { defaultPath } : {}),
      ...(filters && filters.length > 0 ? { filters } : {}),
    } as any;
    const ret = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    if (!ret || ret.canceled || !Array.isArray(ret.filePaths) || ret.filePaths.length === 0) return { ok: false, canceled: true };
    return { ok: true, paths: ret.filePaths };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

// Path helpers
/**
 * 获取当前用户主目录路径（轻量）。
 * 用途：渲染层推导常见安装位置（如 Git 的用户级安装目录），避免误用重型的 appData 统计接口导致设置页卡顿。
 */
ipcMain.handle('utils.getHomeDir', async () => {
  try {
    return { ok: true, homeDir: os.homedir() };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('utils.pathExists', async (_e, args: { path: string; dirOnly?: boolean; windowsTerminal?: 'internal' | 'external' }) => {
  try {
    const forTerminal = args?.windowsTerminal === 'internal' || args?.windowsTerminal === 'external';
    if (forTerminal && process.platform !== 'win32') return { ok: false };
    const rawPath = String(args?.path || '');
    const p = args?.windowsTerminal === 'external' ? wsl.normalizeWinPath(rawPath) : rawPath;
    if (!p) return { ok: true, exists: false, isDirectory: false, isFile: false } as any;
    const fsp = await import('node:fs/promises');
    // 启动前只拦截确定无效的目录，避免慢共享盘或探测失败改变原有启动行为。
    const stat = fsp.stat(p).catch((error: NodeJS.ErrnoException) => {
      if (forTerminal && error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return undefined;
    });
    const st = forTerminal ? await promiseWithTimeout(stat, 1500) : await stat;
    if (st === null) return { ok: false, error: 'Directory check unavailable' };
    if (!st) return { ok: true, exists: false, isDirectory: false, isFile: false } as any;
    const isDirectory = st.isDirectory();
    const isFile = st.isFile();
    if (args?.dirOnly) {
      return { ok: true, exists: isDirectory, isDirectory, isFile } as any;
    }
    return { ok: true, exists: true, isDirectory, isFile } as any;
  } catch (e: any) {
    return { ok: false, error: String(e) } as any;
  }
});

ipcMain.handle("codex.accountInfo", async (event, source: unknown) => {
  try {
    const fromSettings = source === "settings" && isAppWindowRequest(event);
    const runtime = await resolveCodexQueryRuntime(fromSettings);
    if (!runtime) return { ok: true };
    // 顶栏和自动记录只接受官方查询结果，设置页单独接收可用于保护原文件的身份。
    const query = () => queryCodex(runtime, bridge => bridge.getAccountInfo());
    const { info, localOnly } = fromSettings ? await readCodexLoginForChange(runtime.authJsonPath, query) : { info: await query(), localOnly: false };
    if (localOnly) {
      if (!await canUseCodexSubscription(runtime) || !await isCurrentCodexRuntime(runtime)) return { ok: false };
      return { ok: true, recovery: info, runtimeId: runtime.runtimeId };
    }
    try { await maybeAutoBackupCodexAuthJsonOnAccountRefresh(info, runtime); } catch {}
    if (!await isCurrentCodexRuntime(runtime)) return { ok: false };
    return { ok: true, info, runtimeId: runtime.runtimeId, checkDaemon: source === "settings" && pendingDaemonChecks.has(runtime.runtimeId) };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 在应用启动、切换项目或首次保存开关时提前准备清单。 */
async function warmConfiguredCodexUltrafastCatalog(args: {
  wslPath?: string; winPath?: string; enabling?: boolean; terminal?: TerminalMode; distro?: string; startupCmd?: string;
  terminalProxyEnabled?: boolean;
} = {}, loadedSettings?: AppSettings): Promise<boolean> {
  try {
    const cfg = loadedSettings ?? settings.getSettings();
    const enabling = args?.enabling === true;
    if (cfg.codexUltrafastMenu !== true && !enabling) return false;
    const saved = resolveProviderRuntimeEnvFromSettings(cfg, "codex");
    const terminal = enabling && args.terminal ? normalizeTerminal(args.terminal) : saved.terminal;
    const distro = enabling && typeof args.distro === "string" ? args.distro.trim() : saved.distro;
    if (!canQueryWslRuntime(terminal, distro)) return false;
    const wsl = process.platform === "win32" && terminal === "wsl";
    let cwd = process.platform !== "win32" ? process.cwd() : wsl ? args.wslPath : args.winPath;
    if (!cwd && !args.winPath && !args.wslPath) {
      let recent: Project | undefined;
      for (const project of projects.listProjectsFromStore()) {
        if (!wsl && isWslSharePath(project.winPath)) continue;
        if ((wsl ? project.wslPath : project.winPath) && (project.lastOpenedAt ?? 0) > (recent?.lastOpenedAt ?? 0)) recent = project;
      }
      cwd = wsl ? recent?.wslPath : recent?.winPath;
    }
    if (typeof cwd !== "string" || !(wsl ? path.posix : path).isAbsolute(cwd)) return false;
    const inherited = process.platform === "win32" && !wsl ? await refreshWindowsEnvironment(process.env) : process.env;
    const proxyEnabled = enabling && typeof args.terminalProxyEnabled === "boolean" ? args.terminalProxyEnabled : cfg.network?.terminalProxyEnabled !== false;
    const env = proxyEnabled ? inherited : stripTerminalProxyEnvironment(inherited as Record<string, string>);
    if (settings.getSettings().codexUltrafastMenu !== true && !enabling) return false;
    return await warmCodexUltrafastCatalog({
      terminal, distro, cwd, env,
      startupCmd: enabling && typeof args.startupCmd === "string" ? args.startupCmd : resolveProviderStartupCmdFromSettings(cfg, "codex"),
    });
  } catch { return false; }
}
ipcMain.handle("codex.warmUltrafastCatalog", (_e, args: Parameters<typeof warmConfiguredCodexUltrafastCatalog>[0]) => warmConfiguredCodexUltrafastCatalog(args));

// 用户可能先关闭设置去保存任务，本次运行期间保留尚未处理的后台提醒。
const pendingDaemonChecks = new Set<string>();
// 每个窗口只能重启自己刚检查过的环境，多个窗口不能同时重启。
type CodexDaemonCheck = { ticket: string; runtimeId: string; terminal: TerminalMode; signature: string; expiresAt: number };
// 只允许刚完成备份的窗口发起一次隔离登录，换号后立即作废。
let preparedCodexLogin: { senderId: number; terminal: TerminalMode; runtime: CodexActionRuntime; source: CodexLoginSource; expiresAt: number; consumed: boolean } | undefined;
let inspectedCodexDaemons = new WeakMap<Electron.WebContents, CodexDaemonCheck>();
// 账号写入和共享后台重启互斥，防止重启过程中又切到另一个账号。
let codexActionBusy = false;

/** 只列出本应用已知的 Codex 终端，无法断定每个终端是否连接了共享服务。 */
ipcMain.handle("codex.daemon.inspect", async (event, runtimeId: unknown) => {
  if (!isAppWindowRequest(event) || codexActionBusy) return { ok: false };
  const checks = inspectedCodexDaemons;
  checks.delete(event.sender);
  try {
    const terminal = resolveProviderRuntimeEnv("codex").terminal;
    const runtime = await resolveCodexActionRuntime();
    if (runtimeId !== runtime.runtimeId || !await canUseCodexSubscription(runtime)) return { ok: false };
    const info = await queryCodex(runtime, async bridge => await bridge.checkDaemon() ? bridge.getAccountInfo() : null);
    const signature = await getCodexLoginSignature(runtime.authJsonPath, info);
    if (!signature || !await canUseCodexSubscription(runtime) || codexActionBusy || checks !== inspectedCodexDaemons
      || terminal !== resolveProviderRuntimeEnv("codex").terminal
      || runtime.key !== resolveCodexBridgeTarget().key) return { ok: false };
    const terminals = ownership.tasks().filter(task => task.provider === "codex")
      .map(task => [task.project, task.name].filter(Boolean).join(" · ")).filter(Boolean);
    const ticket = randomUUID();
    const distro = runtime.options.wslDistro;
    inspectedCodexDaemons.set(event.sender, { ticket, runtimeId: runtime.runtimeId, terminal, signature, expiresAt: Date.now() + 300_000 });
    return { ok: true, ticket, runtime: distro || runtime.key, terminals };
  } catch { return { ok: false }; }
});

/** 用户确认后再次检查当前环境和登录方式，不接收界面传入的程序或命令。 */
ipcMain.handle("codex.daemon.restart", async (event, ticket: unknown) => {
  const check = inspectedCodexDaemons.get(event.sender);
  if (!isAppWindowRequest(event) || codexActionBusy || !check
    || check.ticket !== ticket || check.expiresAt <= Date.now()) return { ok: false };
  // 一次重启让所有窗口之前的确认失效。
  inspectedCodexDaemons = new WeakMap();
  pendingDaemonChecks.add(check.runtimeId);
  codexActionBusy = true;
  try {
    const runtime = await resolveCodexActionRuntime();
    if (check.runtimeId !== runtime.runtimeId || !await canUseCodexSubscription(runtime)) return { ok: false };
    /** 重启前、最终启动环境和重启后的查询均须与用户确认的同一份身份匹配。 */
    const matches = async (info: CodexAccountInfo, env?: NodeJS.ProcessEnv) =>
      await canUseCodexSubscription(runtime, env) && await getCodexLoginSignature(runtime.authJsonPath, info) === check.signature
      && resolveProviderRuntimeEnv("codex").terminal === check.terminal && runtime.key === resolveCodexBridgeTarget().key
      && !event.sender.isDestroyed() && check.expiresAt > Date.now();
    const after = await queryCodex(runtime, async bridge => {
      const info = await bridge.getAccountInfo();
      if (!await bridge.checkDaemon(env => matches(info, env))) return null;
      return bridge.getAccountInfo();
    });
    if (!after || !await matches(after)) return { ok: false };
    pendingDaemonChecks.delete(runtime.runtimeId);
    return { ok: true };
  } catch { return { ok: false }; }
  finally { codexActionBusy = false; }
});

/** 查询指定备份时只读取额度，不启动或替换终端使用的账号。 */
ipcMain.handle("codex.authBackups.usage", async (event, id: unknown) => {
  if (!isAppWindowRequest(event) || typeof id !== "string" || !/^[a-f0-9]{12,64}$/.test(id)) return { ok: false };
  try {
    const runtime = await resolveCodexActionRuntime();
    if (!await canUseCodexSubscription(runtime)) return { ok: false };
    const result = await getCodexAuthBackupUsageAsync(runtime.key, id);
    if (!await canUseCodexSubscription(runtime)) return { ok: false };
    return { ok: true, ...result };
  } catch { return { ok: false }; }
});

ipcMain.handle("codex.authBackups.list", async () => {
  try {
    const runtime = resolveCodexBridgeTarget();
    const items = await listCodexAuthBackupsAsync(runtime.key);
    return { ok: true, items };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 每次替换后只重建当前环境的查询进程。 */
function resetCodexAccountBridge(runtime: CodexActionRuntime) {
  const bridge = codexBridges.get(runtime.key);
  codexBridges.delete(runtime.key);
  if (bridge) void bridge.dispose().catch(() => {});
  clearCodexUltrafastCatalogCache();
  clearModelCatalogs();
}

/** 官方登录和恢复已保存账号共用同一套界面身份校验与切换前备份。 */
async function handleCodexAuthChange(event: Electron.IpcMainInvokeEvent, args: CodexBeforeLoginRequest, backupId: string | null) {
  if (!isAppWindowRequest(event)) return { ok: false, error: "forbidden" };
  if (codexActionBusy) return { ok: false, error: "CODEX_SWITCH_BUSY" };
  codexActionBusy = true;
  try {
    const expected = args?.expected;
    if (expected !== null && (!expected || typeof expected !== "object" || Array.isArray(expected)
      || (expected.authMode !== undefined && expected.authMode !== "chatgpt")
      || [expected.accountId, expected.userId, expected.email].some(value => value != null && typeof value !== "string")
      || resolveCodexAccountSignature(expected).status !== "signed_in"))
      return { ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" };
    if (backupId !== null && !isSafeAuthBackupId(backupId)) return { ok: false, error: "invalid backup id" };
    inspectedCodexDaemons = new WeakMap();
    preparedCodexLogin = undefined;
    const terminal = resolveProviderRuntimeEnv("codex").terminal;
    const runtime = await resolveCodexActionRuntime();
    if (args.runtimeId !== runtime.runtimeId)
      return { ok: false, error: "运行环境已变更，请重新切换账号" };
    const guard = {
      runtimeKey: runtime.key,
      expected,
      targetAuthJsonPath: runtime.authJsonPath,
      isCurrentRuntime: () => isCurrentCodexRuntime(runtime),
      canUseSubscription: () => canUseCodexSubscription(runtime),
      getAccountInfo: (refreshToken = false) => queryCodex(runtime, bridge => bridge.getAccountInfo(refreshToken)),
      // 手动登录或切换前总是保存当前账号，保存失败时不得继续。
      preserveCurrent: (info: CodexAccountInfo, localOnly: boolean) => preserveCodexAuthBeforeSwitchAsync({
        localOnly,
        runtimeKey: runtime.key,
        authJsonPath: runtime.authJsonPath,
        isCurrentRuntime: () => isCurrentCodexRuntime(runtime),
        getAccountInfo: async () => info,
      }),
    };
    if (backupId === null) {
      const source = await codexLoginSource(runtime.authJsonPath);
      const result = await beforeCodexLoginAsync(guard);
      if (result.ok) {
        if (resolveProviderRuntimeEnv("codex").terminal !== terminal) return { ok: false, error: "运行环境已变更" };
        source.recoveryId = result.recoveryId;
        preparedCodexLogin = { senderId: event.sender.id, terminal, runtime, source, expiresAt: Date.now() + 30_000, consumed: false };
        return { ok: true };
      }
      return result;
    }
    const result = await applyCodexAuthBackupAsync({
      ...guard,
      backupId,
      resetBridge: () => resetCodexAccountBridge(runtime),
    });
    if (result.ok) pendingDaemonChecks.add(runtime.runtimeId);
    return result;
  } catch (error) {
    return { ok: false, error: error instanceof Error && error.message === "CODEX_SWITCH_POLICY" ? error.message : "切换账号失败" };
  } finally { codexActionBusy = false; }
}

ipcMain.handle("codex.authBackups.beforeLogin", (event, args: CodexBeforeLoginRequest) => handleCodexAuthChange(event, args, null));
ipcMain.handle("codex.authBackups.apply", (event, args: CodexSwitchRequest) =>
  handleCodexAuthChange(event, args, String(args?.id || "").trim().toLowerCase()));

ipcMain.handle("codex.authBackups.delete", async (event, args: { id: string }) => {
  if (!isAppWindowRequest(event)) return { ok: false, error: "forbidden" };
  try {
    const runtime = resolveCodexBridgeTarget();
    const backupId = String(args?.id || "").trim().toLowerCase();
    if (!isSafeAuthBackupId(backupId)) return { ok: false, error: "invalid backup id" };
    const meta = await readCodexAuthBackupMetaAsync(runtime.key, backupId);
    const removed = await deleteCodexAuthBackupAsync({ runtimeKey: runtime.key, backupId });
    // 旧版本可能保留过此账号的签名，删除时同步清理，不改用户的记录开关。
    const cfg = settings.getSettings().codexAccount;
    if (removed.ok && meta?.signature && cfg?.lastSeenSignatureByRuntime) {
      const cleared = Object.fromEntries(Object.entries(cfg.lastSeenSignatureByRuntime)
        .filter(([, signature]) => signature === meta.signature).map(([key]) => [key, ""]));
      if (Object.keys(cleared).length) settings.updateSettings({ codexAccount: { ...cfg, lastSeenSignatureByRuntime: cleared } });
    }
    return removed;
  } catch {
    return { ok: false, error: "删除账号备份失败" };
  }
});

ipcMain.handle("codex.rateLimit", async (event, source: unknown) => {
  try {
    const runtime = await resolveCodexQueryRuntime(source === "settings" && isAppWindowRequest(event));
    if (!runtime) return { ok: true };
    return await queryCodex(runtime, async bridge => {
      const snapshot = await bridge.getRateLimit();
      // 设置页先读身份，再读额度。防止两次请求之间官方登录已切到另一个工作区。
      if (source === "settings" && isAppWindowRequest(event)) {
        const info = await bridge.getAccountInfo();
        return { ok: true, snapshot, info, runtimeId: runtime.runtimeId };
      }
      return { ok: true, snapshot, runtimeId: runtime.runtimeId };
    });
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/**
 * 读取设置中的 Provider 环境（若缺失则回退到全局 terminal/distro）。
 */
function resolveProviderRuntimeEnv(providerId: "codex" | "claude" | "gemini" | "grok" | "antigravity"): { terminal: TerminalMode; distro?: string } {
  const cfg = settings.getSettings();
  // 旧设置在非 Windows 也可能保存了 WSL，额度始终按本机凭据读取。
  if (process.platform !== "win32") return { terminal: "windows" };
  return resolveProviderRuntimeEnvFromSettings(cfg, providerId);
}

ipcMain.handle("providers.modelReceipt", async (_event, id: unknown) => {
  if (typeof id !== "string" || !id || id.length > 128) return { ok: false };
  const receipt = await ptyManager.readModelReceipt(id);
  return receipt ? { ok: true, receipt } : { ok: false };
});

ipcMain.handle("providers.models", async (_e, args: ModelListRequest): Promise<ModelListResult> => {
  const providerId = args?.providerId;
  if (typeof providerId !== "string" || !isBuiltInAgentProviderId(providerId) || providerId !== providerId.trim().toLowerCase()
    || typeof args.projectId !== "string" || typeof args.terminal !== "string" || normalizeTerminal(args.terminal) !== args.terminal)
    return { ok: false, error: "unsupported" };
  try {
    const cfg = settings.getSettings();
    const project = projects.listProjectsFromStore().find(p => p.id === args.projectId);
    const terminal = normalizeTerminal(args.terminal);
    const wsl = process.platform === "win32" && terminal === "wsl";
    const distro = wsl && typeof args.distro === "string" ? args.distro.trim() : "";
    const cwd = wsl ? project?.wslPath : project?.winPath;
    if (!cwd || !(wsl ? path.posix : path).isAbsolute(cwd) || /[\r\n\0]/.test(distro) || !canQueryWslRuntime(terminal, distro))
      return { ok: false, error: "unavailable" };
    const inherited = process.platform === "win32" && !wsl ? await refreshWindowsEnvironment(process.env) : process.env;
    const env = cfg.network?.terminalProxyEnabled === false ? stripTerminalProxyEnvironment(inherited as Record<string, string>) : inherited;
    // 已开终端按启动时的配置查模型，只有预选模型才读当前选择。
    let agy: AgyProfile | undefined;
    if (providerId === "antigravity") {
      if (args.ptyId) {
        agy = ptyManager.getAgyProfile(args.ptyId);
        if (!agy) return { ok: false, error: "unavailable" };
      } else if (listAntigravityKeyProfiles().activeId) {
        agy = { dir: await prepareAntigravityKeyDirectory(terminal, distro), customKey: true };
      }
    }
    // 只使用主进程实际注入的清单，不接受渲染进程指定文件。
    let codexCatalog: string | undefined;
    if (providerId === "codex") {
      if (typeof args.ptyId === "string") codexCatalog = await ptyManager.getUltrafastCatalog(args.ptyId);
      else if (args.forLaunch === true && cfg.codexUltrafastMenu === true)
        codexCatalog = await getCodexLaunchCatalog({ terminal, distro, env, cwd: process.platform === "win32" ? cwd : process.cwd(),
          startupCmd: resolveProviderStartupCmdFromSettings(cfg, "codex") });
    }
    return await listModels({ providerId, projectId: args.projectId, terminal, distro, cwd, env, agy, codexCatalog, refresh: args.refresh === true });
  } catch {
    return { ok: false, error: "unavailable" };
  }
});

// 安装共享系统依赖时串行处理，只有发起窗口可以取消。
let activeInstall: { owner: number; controller: AbortController } | undefined;
ipcMain.handle("providers.inspectInstall", (event, distro: unknown) =>
  isAppWindowRequest(event) ? inspectInstall(distro, settings.getSettings().network) : { ok: false, error: "invalid" });
ipcMain.handle("providers.install", async (event, request: unknown) => {
  if (!isAppWindowRequest(event)) return { ok: false, error: "invalid" };
  if (activeInstall) return { ok: false, error: "busy" };
  const owner = BrowserWindow.fromWebContents(event.sender);
  const controller = new AbortController();
  /** 发起窗口关闭时不保留无人可取消的安装任务。 */
  const cancel = () => controller.abort();
  activeInstall = { owner: event.sender.id, controller };
  event.sender.once("destroyed", cancel);
  try {
    return await installEngine(request, controller.signal, progress => {
      safeWindowSend(owner, "providers:installProgress", progress);
    }, settings.getSettings().network);
  } catch { return { ok: false, error: "failed" }; }
  finally {
    event.sender.removeListener("destroyed", cancel);
    activeInstall = undefined;
  }
});
ipcMain.handle("providers.cancelInstall", event => {
  if (!isAppWindowRequest(event) || activeInstall?.owner !== event.sender.id) return { ok: false };
  activeInstall.controller.abort();
  return { ok: true };
});

ipcMain.handle("providers.usageAuth", async (event, providerId: unknown, source: unknown) => {
  if (!isUsageAuthProvider(providerId)) return { ok: false };
  try {
    const configured = resolveProviderRuntimeEnv(providerId);
    if (!canReadAccount(event, source, configured.terminal, configured.distro)) return { ok: false };
    const env = await resolveUsageRuntime(configured);
    if (!canReadAccount(event, source, env.terminal, env.distro)) return { ok: false };
    const runtime = providerId === "codex" ? await resolveCodexQueryRuntime(source === "settings" && isAppWindowRequest(event)) : null;
    if (providerId === "codex" && !runtime) return { ok: false };
    const official = providerId !== "codex" && source === "settings" ? await officialLoginSource(providerId, env) : undefined;
    const apiKey = official?.apiKey ?? await usesProviderApiKey(providerId, env, false, runtime?.authJsonPath);
    if ((!official && !await isUsageRuntimeCurrent(env, resolveProviderRuntimeEnv(providerId)))
      || (runtime && !await isCurrentCodexRuntime(runtime))) return { ok: false };
    return { ok: true, apiKey, runtimeId: runtime?.runtimeId ?? official?.runtimeId, distro: env.terminal === "wsl" ? env.distro : undefined };
  } catch {
    return { ok: false };
  }
});

/** 除 Grok 外只提供历史用量，绝不接受界面传来的登录路径、命令或凭据。 */
ipcMain.handle("providers.accounts", async (event, request: unknown) => {
  if (!isAppWindowRequest(event) || !request || typeof request !== "object") return { ok: false };
  const { providerId, action, id, expected, runtimeId } = request as Record<string, unknown>;
  if (providerId !== "claude" && providerId !== "gemini" && providerId !== "antigravity" && providerId !== "grok") return { ok: false };
  // 只接受由主进程生成的账号标识。
  const valid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
  try {
    const env = await resolveUsageRuntime(resolveProviderRuntimeEnv(providerId));
    /** 等待网络或系统鉴权后，再次核对当前设置和默认发行版。 */
    const isCurrent = () => isUsageRuntimeCurrent(env, resolveProviderRuntimeEnv(providerId));
    if (providerId === "grok") {
      const accounts = grokAccounts(env, isCurrent);
      if (action === "list") return { ok: true, ...await accounts.list(), distro: env.terminal === "wsl" ? env.distro : undefined };
      if (!valid(runtimeId) || (expected !== null && !valid(expected))) return { ok: false };
      if (action === "remove" && valid(id)) await accounts.remove(id, expected, runtimeId);
      else if (action === "beforeLogin") {
        preparedGrokLogins.delete(event.sender);
        const login = await accounts.beforeLogin(expected, runtimeId);
        const ticket = randomUUID();
        preparedGrokLogins.set(event.sender, { ...login, ticket, expiresAt: Date.now() + 30_000 });
        return { ok: true, loginTicket: ticket };
      }
      else if (action === "apply" && valid(id)) {
        await accounts.apply(id, expected, runtimeId);
        clearModelCatalogs();
      }
      else return { ok: false };
      return { ok: true };
    }
    if (await usesProviderApiKey(providerId, env) || !await isCurrent()
      || (providerId === "antigravity" && listAntigravityKeyProfiles().activeId)) return { ok: false };
    const store = usageHistory(providerId, env);
    if (action === "remove" && valid(id)) {
      store.remove(id);
      return { ok: true };
    }
    if (action !== "list") return { ok: false };
    const items = store.list().map(({ id, value }) => ({ id, email: value.accountEmail, snapshot: value, observedAt: value.collectedAt }));
    return { ok: true, items, distro: env.terminal === "wsl" ? env.distro : undefined };
  } catch (error) {
    if (providerId === "grok" && error instanceof Error) {
      if (["GROK_ACCOUNT_REAUTH", "GROK_USAGE_AUTH_EXPIRED"].includes(error.message)) return { ok: false, error: "GROK_ACCOUNT_REAUTH" };
      if (["GROK_USAGE_FORBIDDEN", "GROK_ACCOUNT_RESTORED"].includes(error.message)) return { ok: false, error: error.message };
    }
    return { ok: false };
  }
});

for (const provider of ["claude", "gemini", "antigravity"] as const) {
  ipcMain.handle(provider + ".usage", async (event, source: unknown) => {
    try {
      const configured = resolveProviderRuntimeEnv(provider);
      // 本机服务可能属于另一个账号，不能用它来展示 WSL 登录后的额度。
      if (provider === "antigravity" && configured.terminal === "wsl") return { ok: false };
      if (!canReadAccount(event, source, configured.terminal, configured.distro)) return { ok: true };
      const env = await resolveUsageRuntime(configured);
      if (!canReadAccount(event, source, env.terminal, env.distro)) return { ok: true };
      const settingsView = source === "settings" && isAppWindowRequest(event);
      /** 等待查询期间用户可能已切到其他发行版或密钥档案。 */
      async function isCurrent() {
        return await isUsageRuntimeCurrent(env, resolveProviderRuntimeEnv(provider))
          && (provider !== "antigravity" || !listAntigravityKeyProfiles().activeId);
      }
      const result = await readSubscriptionUsage(provider, env, settingsView, isCurrent, () => {
        if (provider === "gemini") return getGeminiQuotaSnapshotAsync(env, settingsView);
        if (provider === "antigravity") return getAntigravityUsageSnapshotAsync(settingsView);
        const cfg = settings.getSettings();
        return getClaudeUsageSnapshotAsync(env, command => prepareExternalClaudeLaunch(command, "wsl", cfg), settingsView);
      });
      return { ...result, distro: env.terminal === "wsl" ? env.distro : undefined };
    } catch (e: any) {
      return { ok: false, error: String(e) };
    }
  });
}

/**
 * 包装 Antigravity Key 配置操作，统一返回 `{ ok, state }` / `{ ok, error }`。
 */
function runAntigravityKeyAction(action: () => AntigravityKeyProfilesState) {
  try {
    return { ok: true, state: action() };
  } catch (e: any) {
    return { ok: false, error: String(e?.message || e) };
  }
}

ipcMain.handle("antigravity.keys.list", () => runAntigravityKeyAction(() => listAntigravityKeyProfiles()));
ipcMain.handle("antigravity.keys.save", (_e, input: { id?: string; name?: string; apiKey?: string; baseUrl?: string; model?: string }) =>
  runAntigravityKeyAction(() => saveAntigravityKeyProfile(input && typeof input === "object" ? input : {})));
ipcMain.handle("antigravity.keys.remove", (_e, args: { id?: string }) =>
  runAntigravityKeyAction(() => removeAntigravityKeyProfile(String(args?.id || ""))));
ipcMain.handle("antigravity.keys.setActive", (_e, args: { id?: string }) =>
  runAntigravityKeyAction(() => setActiveAntigravityKeyProfile(String(args?.id || ""))));

ipcMain.handle("grok.usage", async (event, source: unknown) => {
  try {
    const configured = resolveProviderRuntimeEnv("grok");
    if (!canReadAccount(event, source, configured.terminal, configured.distro)) return { ok: true };
    const env = await resolveUsageRuntime(configured);
    if (!canReadAccount(event, source, env.terminal, env.distro)) return { ok: true };
    const { runtimeId, ...snapshot } = await grokAccounts(env, () => isUsageRuntimeCurrent(env, resolveProviderRuntimeEnv("grok"))).usage();
    return { ok: true, snapshot, runtimeId, distro: env.terminal === "wsl" ? env.distro : undefined };
  } catch (e: any) {
    if (e instanceof Error && e.message === "GROK_USAGE_API_KEY_UNSUPPORTED") return { ok: true, apiKey: true };
    const error = e instanceof Error && /^GROK_USAGE_[A-Z_]+(?::\d{3})?$/.test(e.message) ? e.message : "GROK_USAGE_REQUEST_FAILED";
    return { ok: false, error };
  }
});

// Settings
ipcMain.handle('settings.get', async () => {
  const notifyRuntimeRepair = hasSavedRuntimeEnvSelection();
  try { await ensureFirstRunTerminalSelection(); } catch {}
  try { await ensureSettingsAutodetect(); } catch {}
  // 读取设置不触发 Provider 配置写入；启动与 settings.update 已负责相关维护。
  scheduleSettingsMaintenance({ configureProxy: true });
  let cfg = settings.getSettings() as any;
  try {
    const flags = getFeatureFlags();
    cfg.experimental = { ...(cfg.experimental || {}), multiInstanceEnabled: !!flags.multiInstanceEnabled };
  } catch {}
  try { cfg = await resolveVisibleSettingsRuntimeEnvs(cfg, { notifyWhenChanged: notifyRuntimeRepair }); } catch {}
  return cfg;
});

ipcMain.handle('settings.resolveRuntimeEnv', async (_e, input: { terminal?: TerminalMode; distro?: string } = {}) => {
  try {
    const resolved = await resolveVisibleRuntimeEnvForMain(input || {});
    return {
      ok: true,
      terminal: resolved.terminal,
      distro: resolved.distro,
      changed: resolved.changed,
      reason: resolved.reason,
      availableDistros: resolved.availableDistros,
    };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('settings.checkRuntimeCli', async (_e, input: { terminal?: TerminalMode; distro?: string; startupCmd?: string } = {}) => {
  try {
    const result = await checkRuntimeCli(input || {});
    try {
      if (result.reason === "cli_missing")
        perfLogger.log(`[runtime-env] cli missing terminal=${result.terminal} distro=${result.distro || ""} cli=${result.cli || ""} reason=${result.reason || ""}`);
    } catch {}
    return {
      ok: result.ok,
      cli: result.cli,
      terminal: result.terminal,
      distro: result.distro,
      reason: result.reason,
      error: result.error,
    };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle("onboarding.get", async () => {
  try {
    return { ok: true, state: getOnboardingState() };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle("onboarding.update", async (_e, partial: any) => {
  try {
    const patch: Partial<OnboardingState> = {};
    if (Object.prototype.hasOwnProperty.call(partial || {}, "yoloPromptHandled"))
      patch.yoloPromptHandled = partial?.yoloPromptHandled === true;
    if (partial?.yoloPreference === "enabled" || partial?.yoloPreference === "disabled")
      patch.yoloPreference = partial.yoloPreference;
    if (Object.prototype.hasOwnProperty.call(partial || {}, "antigravityYoloPromptHandled"))
      patch.antigravityYoloPromptHandled = partial?.antigravityYoloPromptHandled === true;
    const next = updateOnboardingState(patch);
    return { ok: true, state: next };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

ipcMain.handle('settings.update', async (_e, partial: any) => {
  let prevDescriptor: CodexBridgeDescriptor | null = null;
  let prevClaudeAgentHistory = false;
  let prevCodexAccountRecordEnabled = false;
  let prevDiscoverWslRoots = false;
  try {
    const previous = settings.getSettings();
    prevDescriptor = deriveCodexBridgeDescriptor(previous);
    prevClaudeAgentHistory = previous.claudeCode?.readAgentHistory === true;
    prevCodexAccountRecordEnabled = previous.codexAccount?.recordEnabled === true;
    prevDiscoverWslRoots = shouldDiscoverWslRoots(previous);
    if (partial && typeof partial.locale === 'string' && partial.locale.trim()) {
      // 使用 i18n 通道更新并广播语言，同时继续保存其它设置字段
      try { i18n.setCurrentLocale(String(partial.locale)); } catch {}
    }
  } catch {}
  // 处理实验性功能开关（全局共享，不随 profile 隔离）
  let updatedMultiInstance: boolean | null = null;
  try {
    const exp = partial && typeof partial === "object" ? (partial as any).experimental : null;
    if (exp && typeof exp === "object" && Object.prototype.hasOwnProperty.call(exp, "multiInstanceEnabled")) {
      updatedMultiInstance = updateFeatureFlags({ multiInstanceEnabled: !!exp.multiInstanceEnabled }).multiInstanceEnabled;
    }
  } catch {}
  // experimental 不写入 profile settings.json（保持全局一致）
  const cleanPartial = (() => {
    try {
      if (!partial || typeof partial !== "object") return {};
      const clone = { ...(partial as any) };
      if (Object.prototype.hasOwnProperty.call(clone, "experimental")) delete (clone as any).experimental;
      delete clone.captureLastSaveFolder;
      delete clone.loginPath;
      delete clone.trayHintShown;
      return clone;
    } catch {
      return partial || {};
    }
  })();

  const trayKeys = Object.keys(traySettings({})) as (keyof ReturnType<typeof traySettings>)[];
  const changed = trayKeys.filter(key => key in cleanPartial);
  if (changed.length && (!isAppWindowRequest(_e) || changed.some(key => key === "closeAction"
    ? !["ask", "hide", "quit"].includes(cleanPartial[key]) : typeof cleanPartial[key] !== "boolean"))) throw Error("invalid");
  if (!loginSupported) { delete cleanPartial.launchAtLogin; delete cleanPartial.hideOnLogin; }
  if (cleanPartial.capture) cleanPartial.capture = mergeCapture(settings.getSettings().capture ?? {}, cleanPartial.capture);
  const next = settings.updateSettings(cleanPartial || {});
  if (changed.length || cleanPartial.capture) {
    applyTraySettings(next);
    const expected = traySettings({ ...next, ...cleanPartial });
    const l = trayLabels(i18n.getCurrentLocale());
    if (changed.some(key => next[key] !== expected[key])) trayError(l.settingsFailed);
    else if (typeof cleanPartial.launchAtLogin === "boolean") {
      const status = await syncLogin(next.launchAtLogin, next.loginPath, true);
      if (status === (next.launchAtLogin ? "loginOn" : "loginOff"))
        settings.updateSettings({ loginPath: next.launchAtLogin ? process.execPath : undefined });
      else trayError(l.loginError);
    }
    if (Object.keys(cleanPartial).every(k => changed.includes(k as typeof changed[number]))) return next;
  }
  if (next.aiControl === false) aiBridge.stop();
  if (cleanPartial?.aiControl !== undefined || cleanPartial?.aiControlAutoAllow)
    broadcastAiControl("aiControl.settings", next.aiControl === true, next.aiControlAutoAllow);
  // 在确认框里只记住勾选项时，无需重新探测各引擎的运行环境。
  if (cleanPartial?.aiControlAutoAllow && Object.keys(partial).length === 1) return next;
  if (cleanPartial?.capture && next.capture) setDesktopHistory(next.capture);
  if (cleanPartial?.codexUltrafastMenu === false) clearCodexUltrafastCatalogCache();
  const nextClaudeAgentHistory = !!(next as any)?.claudeCode?.readAgentHistory;
  const nextCodexAccountRecordEnabled = !!(next as any)?.codexAccount?.recordEnabled;
  try {
    const nextDescriptor = deriveCodexBridgeDescriptor(next);
    if (!prevDescriptor || nextDescriptor.key !== prevDescriptor.key) {
      disposeCodexBridgesExcept(nextDescriptor.key);
    }
  } catch {}
  // 设置维护涉及 WSL/UNC 文件与外部命令，合并后放到后台执行，先返回新的设置快照。
  scheduleSettingsMaintenance({
    configureProxy: true,
    notifications: true,
    refreshCodexAccount: !prevCodexAccountRecordEnabled && nextCodexAccountRecordEnabled,
    restartIndexer: prevClaudeAgentHistory !== nextClaudeAgentHistory || prevDiscoverWslRoots !== shouldDiscoverWslRoots(next),
  });
  let merged = next as any;
  try {
    merged = await resolveVisibleSettingsRuntimeEnvs(merged);
  } catch {}
  try {
    const flags = getFeatureFlags();
    const enabled = updatedMultiInstance == null ? !!flags.multiInstanceEnabled : !!updatedMultiInstance;
    merged.experimental = { ...(merged.experimental || {}), multiInstanceEnabled: enabled };
  } catch {}
  return merged;
});

// Read-only: return the .codex/sessions roots that are currently in use (or can be detected quickly)
ipcMain.handle('settings.codexRoots', async () => {
  const includeWsl = shouldDiscoverWslRoots(settings.getSettings());
  try {
    const fromIndexer = getLastIndexerRoots();
    if (fromIndexer && fromIndexer.length > 0) {
      // 仅返回仍存在的目录
      const fs = await import('node:fs/promises');
      const filtered: string[] = [];
      for (const r of fromIndexer) { try { if (!includeWsl && isWslSharePath(r)) continue; const st = await fs.stat(r); if (st.isDirectory()) filtered.push(r); } catch {} }
      return { ok: true, roots: filtered };
    }
  } catch {}
  try {
    const roots = await getSessionsRootsFastAsync(includeWsl);
    return { ok: true, roots };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

/** 展示和创建规则文件时，均以主进程探测到的引擎目录为准。 */
async function getSettingsSessionRoots(id: string) {
  const includeWsl = shouldDiscoverWslRoots(settings.getSettings());
  try {
    const fromIndexer = getLastIndexerRootsByProvider(id);
    if (fromIndexer && fromIndexer.length > 0) {
      const fs = await import('node:fs/promises');
      const filtered: string[] = [];
      for (const r of fromIndexer) { try { if (!includeWsl && isWslSharePath(r)) continue; const st = await fs.stat(r); if (st.isDirectory()) filtered.push(r); } catch {} }
      return { ok: true, roots: filtered };
    }
  } catch {}
  try {
    if (id === 'codex') {
      const roots = await getSessionsRootsFastAsync(includeWsl);
      return { ok: true, roots };
    }
    if (id === 'claude') {
      const cands = await getClaudeRootCandidatesFastAsync();
      return { ok: true, roots: cands.filter((c) => c.exists).map((c) => c.path) };
    }
    if (id === 'gemini') {
      const cands = await getGeminiRootCandidatesFastAsync();
      return { ok: true, roots: cands.filter((c) => c.exists).map((c) => c.path) };
    }
    if (id === 'antigravity') {
      const cands = await getAntigravityHistoryRootCandidatesAsync();
      return { ok: true, roots: cands.filter((c) => c.exists).map((c) => c.path) };
    }
    if (id === 'grok') {
      const cands = await getGrokRootCandidatesFastAsync();
      return { ok: true, roots: cands.filter((c) => c.exists).map((c) => c.path) };
    }
    return { ok: true, roots: [] as string[] };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
}

ipcMain.handle('settings.sessionRoots', (_e, args: { providerId?: string }) =>
  getSettingsSessionRoots(String(args?.providerId || 'codex').trim().toLowerCase()));

ipcMain.handle("settings.createGlobalRule", async (_e, args: { providerId?: string; root?: string }) => {
  try {
    const id = args?.providerId;
    const root = args?.root;
    if (!isRuleProvider(id) || typeof root !== "string" || !path.isAbsolute(root))
      return { ok: false, error: "Invalid engine root" };
    if (root === getDefaultEngineRoot(id, os.homedir())) {
      await fsp.mkdir(root, { recursive: true });
    } else {
      const detected = await getSettingsSessionRoots(id);
      if (!normalizeEngineRootPaths(id, detected.roots ?? []).includes(root))
        return { ok: false, error: "Unknown engine root" };
    }
    const file = getGlobalRuleFilePath(id, root);
    try {
      await fsp.writeFile(file, "", { flag: "wx" });
    } catch (error) {
      // 并发创建时沿用已有普通文件，禁止覆盖内容或跟随新出现的链接。
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await fsp.lstat(file)).isFile()) throw error;
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
});
ipcMain.handle('storage.appData.info', async () => {
  try {
    return await storage.getAppDataInfo();
  } catch (e: any) {
    return {
      ok: false,
      path: '',
      totalBytes: 0,
      dirCount: 0,
      fileCount: 0,
      collectedAt: Date.now(),
      error: String(e),
    };
  }
});
ipcMain.handle('storage.appData.clear', async (_e, args: { preserveSettings?: boolean } = {}) => {
  try {
    const result = await withHistoryBodySearchPaused(() => storage.clearAppData(args));
    const history = await getHistoryDetailService().clearCache();
    return { ...result, ok: result.ok && !history.failed, bytesFreed: result.bytesFreed + history.releasedBytes,
      error: result.error || (history.failed ? "部分历史缓存无法清理" : undefined) };
  } catch (e: any) {
    return {
      ok: false,
      path: '',
      bytesBefore: 0,
      bytesAfter: 0,
      bytesFreed: 0,
      removedEntries: 0,
      skippedEntries: 0,
      error: String(e),
    };
  }
});
ipcMain.handle('storage.appData.purgeAndQuit', async () => {
  try {
    disposeAllPtys();
    disposeCodexBridges();
    await cleanupPastedImages(true);
    await stopHistoryIndexer();
    const detail = getHistoryDetailService();
    await detail.stop();
    await detail.clearCache();
    return await withHistoryBodySearchPaused(() => storage.purgeAppDataAndQuit(), true);
  } catch (e: any) {
    return {
      ok: false,
      path: '',
      bytesBefore: 0,
      bytesAfter: 0,
      bytesFreed: 0,
      removedEntries: 0,
      skippedEntries: 0,
      error: String(e),
    };
  }
});
ipcMain.handle('storage.autoProfiles.info', async () => {
  try {
    return await (storage as any).getAutoProfilesInfo();
  } catch (e: any) {
    return {
      ok: false,
      baseUserData: '',
      currentUserData: '',
      count: 0,
      totalBytes: 0,
      items: [],
      error: String(e),
    };
  }
});
ipcMain.handle('storage.autoProfiles.purge', async (_e, args: { includeCurrent?: boolean } = {}) => {
  try {
    return await (storage as any).purgeAutoProfiles(args);
  } catch (e: any) {
    return {
      ok: false,
      total: 0,
      removed: 0,
      skipped: 0,
      busy: 0,
      notFound: 0,
      bytesFreed: 0,
      error: String(e),
    };
  }
});
// Dev-worktree 多开：wt-* profile 目录管理
ipcMain.handle('storage.worktreeProfiles.info', async () => {
  try {
    return await (storage as any).getWorktreeProfilesInfo();
  } catch (e: any) {
    return {
      ok: false,
      baseUserData: '',
      currentUserData: '',
      count: 0,
      totalBytes: 0,
      items: [],
      error: String(e),
    };
  }
});
ipcMain.handle('storage.worktreeProfiles.purge', async (_e, args: { includeCurrent?: boolean } = {}) => {
  try {
    return await (storage as any).purgeWorktreeProfiles(args);
  } catch (e: any) {
    return {
      ok: false,
      total: 0,
      removed: 0,
      skipped: 0,
      busy: 0,
      notFound: 0,
      bytesFreed: 0,
      error: String(e),
    };
  }
});

// 返回可用 WSL 发行版列表（仅列出名称）
ipcMain.handle('wsl.listDistros', async () => {
  try {
    return { ok: true, distros: await wsl.listRegisteredWslDistrosAsync() };
  } catch (e: any) {
    return { ok: false, error: String(e) };
  }
});

// WSL helpers
// (trimmed) removed unused wsl.* renderer IPC handlers
  // Debug term logs (main process PTY): expose IPC to get/set via unified debug config
  ipcMain.handle('utils.debugTerm.get', () => {
    try { return { ok: true, enabled: !!getDebugConfig().terminal.pty.debug }; } catch { return { ok: true, enabled: false }; }
  });
  ipcMain.handle('utils.debugTerm.set', (_e, { enabled }: { enabled: boolean }) => {
    try { const cur = getDebugConfig(); updateDebugConfig({ terminal: { ...cur.terminal, pty: { debug: !!enabled } } as any }); setTermDebug(!!enabled); return { ok: true }; } catch (e: any) { return { ok: false, error: String(e) }; }
  });

  // Debug config API for renderer
  ipcMain.handle('debug.get', () => { try { return getDebugConfig(); } catch { return readDebugConfig(); } });
  ipcMain.handle('debug.update', (_e, partial: any) => { try { const next = updateDebugConfig(partial || {}); return { ok: true, config: next }; } catch (e: any) { return { ok: false, error: String(e) }; } });
  ipcMain.handle('debug.reset', () => { try { const next = resetDebugConfig(); return { ok: true, config: next }; } catch (e: any) { return { ok: false, error: String(e) }; } });
