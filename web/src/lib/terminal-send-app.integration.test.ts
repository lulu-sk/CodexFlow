// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import common from "../locales/zh/common.json";
import projects from "../locales/zh/projects.json";
import terminal from "../locales/zh/terminal.json";
import settings from "../locales/zh/settings.json";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalPasteError } from "./terminal-send";
import TerminalManager from "./TerminalManager";
import { parseTerminalProgramStatus, type CodexProgramState } from "./terminal-program-status";
import { useScheduledMessages } from "../features/scheduled-messages/use-scheduled-messages";
import { ScheduledMessageQueue } from "../../../electron/scheduledMessages";
import { createPathChipsHistory, recordPathChipsHistoryChange } from "../components/ui/path-chips-input";
import { controlHint } from "../../../electron/aiControl/hint";
import { controlDirectory, controlProject, controlReviews, controlTabs, findControlProject, needsControlHint, resolveControlPlan, resolveControlTab } from "./ai-control";
import { controlAutoAllow, type ControlAutoAllow } from "../../../electron/aiControl/permissions";
import { boundResumeTab, findResumeHistory, resumeCandidates, resumeReference } from "./ai-resume";
import { confirmAction, messageDialogs } from "./message-dialog";
import { waitForStartup } from "./ai-control-startup";
import { agentPromptHasText, agentPromptReady, codexSpeedMatches, isClassicCodexPrompt, modelResponseChecks, sendNativeModelCommand } from "./providers/model-terminal";
import { composeInputText, isSessionCommand } from "./providers/input-actions";
import { buildGeminiImageAttachmentToken, isGeminiImageChip } from "./gemini-attachments";
import { isWindowsLikeTerminal } from "./shell";
import { toWSLForInsert } from "./wsl";
import { menuAnswerKey, codexInput, geminiInput } from "./ai-control-input";
import { isTabOwnedByWindow, reorderTabsWithinWindowByInsertIndex } from "./tab-window";
import { normalizePathScopeKey } from "./path-scope";
import { BUILT_IN_AGENT_PROVIDER_IDS, isBuiltInAgentProviderId, type BuiltInAgentProviderId } from "./providers/ids";
import { applyBuildRunChange, cloneBuildRunCommandConfig, createEmptyBuildRunCommandConfig, hasBuildRunCommand, normalizeBuildRunCommandDraft, readBuildRunCommand } from "./build-run-config";
import { hasEvents, type ControlAction, type Delivery, type TerminalAction } from "../../../electron/aiControl/protocol";
import type { DirTreeStore, GitDirInfo, Project, ScheduledMessage, WorktreePostSetupConfig } from "@/types/host";
import { isWslSharePath } from "../../../electron/wslAccessPolicy";
import { listManagedWorktreeChildIds } from "./worktree-management";
import { loadWorktreeDeletePrefs, saveWorktreeDeletePrefs } from "./worktree-delete-prefs";
import { applySetupChange, readWorktreePostSetup } from "./worktree-post-setup";

const createTerminalAdapter = vi.hoisted(() => vi.fn());
vi.mock("@/adapters/TerminalAdapter", () => ({ createTerminalAdapter }));

const source = readFileSync("web/src/App.tsx", "utf8");
const file = ts.createSourceFile("App.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

/** 提取应用真实入口，避免用测试中的重写逻辑代替失败处理。 */
function readAppFunction(name: string): string {
  let result = "";
  /** 仅定位目标函数，保留完整生产函数体。 */
  function visit(node: ts.Node): void {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name?.text === name) {
      result = source.slice(node.getStart(file), node.getEnd());
      return;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) {
      result = "const " + name + " = " + node.initializer.getText(file) + ";";
      return;
    }
    if (!result)
      ts.forEachChild(node, visit);
  }
  visit(file);
  if (!result)
    throw new Error(`应用函数不存在：${name}`);
  return ts.transpileModule(result, { fileName: "App.tsx", compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText;
}

const sendSource = readAppFunction("readEngineState") + readAppFunction("compileTextFromChipsAndDraft") + readAppFunction("modelSendState")
  + readAppFunction("prepareClaudeTurn") + readAppFunction("clearReply") + readAppFunction("sendCommand");
const nativeSource = readAppFunction("sendNative");

const controlSource = readAppFunction("readEngineState") + readAppFunction("isTabMuted") + readAppFunction("tabCloseState") + readAppFunction("requestCloseTab") + readAppFunction("controlOwner") + readAppFunction("deliverControl")
  + readAppFunction("holdReply") + readAppFunction("clearReply") + readAppFunction("viewReply") + readAppFunction("showCompletionNotification")
  + readAppFunction("controlDialogs") + readAppFunction("liveControlDialogs") + readAppFunction("worktreeReviewOpen")
  + readAppFunction("withDirLabel") + readAppFunction("rememberControl") + readAppFunction("liveTabCloseState") + readAppFunction("removeWorktreeForControl") + readAppFunction("historyScopeArgs") + readAppFunction("applyControl")
  + readAppFunction("controlHandler") + readAppFunction("handleControlOffer");

/** 用真实的终端归属检查和应用分发函数验证内部操作，不启动用户的引擎。 */
function createControlHarness(t = (key: string) => key) {
  const tab = { id: "agent", providerId: "codex", windowId: "main" };
  const projects = [{ id: "source", winPath: "source" }, { id: "child", winPath: "child" }, { id: "other", winPath: "/other" }];
  const other = ["terminal", "codex", "claude"].map((providerId, i) => ({ providerId, windowId: "other-window", id: "tab" + i, tabNumber: i + 1 }));
  const valid = vi.fn(async (_id: string, _selectedTabId?: string) => true);
  const attach = vi.fn(async () => ({ ok: true, state: "queued" }));
  const add = vi.fn(async ({ winPath }) => ({ ok: true, project: { id: "added", winPath } }));
  const pathExists = vi.fn(async () => ({ ok: true, isDirectory: true }));
  const sessionInfo = vi.fn(async (id: string): Promise<{ input: string; interrupt: boolean; busy?: boolean; startedAt?: number } | undefined> => ({ input: id === "third" ? "claude-hook" : "codex-menu", interrupt: true }));
  const aiControlAutoAllow = controlAutoAllow();
  const dirTreeStoreRef = { current: { labelById: {} as Record<string, string> } };
  const update = vi.fn(async (patch: { aiControlAutoAllow: ControlAutoAllow }) => {
    Object.assign(aiControlAutoAllow, patch.aiControlAutoAllow);
    return { aiControlAutoAllow };
  });
  const remove = vi.fn(async (request: Record<string, unknown>): Promise<Record<string, unknown>> => request.checkOnly
    ? { ok: true, worktreeIdentity: "checked" } : { ok: true, removedWorktree: true, removedBranch: true });
  const inspectDirectoryUse = vi.fn(async (): Promise<{ inUse: boolean; processes: { terminalId?: string; parentTerminalId?: string }[] } | null> => null);
  const stored = { ...projects[0], worktreePostSetup: {} as WorktreePostSetupConfig };
  const list = vi.fn(async () => ({ ok: true, projects: [stored] }));
  const notifications = { showAgentCompletion: vi.fn(), focusTab: vi.fn() };
  let held: Record<string, { action: Delivery; kind: string; hidden?: boolean }> = {};
  (window as any).host = { notifications, settings: { update }, aiControl: { valid, sessionInfo, attach }, projects: { add, list }, utils: { pathExists }, gitWorktree: { remove, inspectDirectoryUse, listBranches: async () => ({ ok: true, current: "main", branches: ["main"] }) } };
  const deps = {
    flushSync: (fn: () => unknown) => fn(),
    agentPromptHasText, codexSpeedMatches, isClassicCodexPrompt, waitForStartup, attach,
    setStartupHolds: vi.fn(),
    setHeldReplies: (update: (all: typeof held) => typeof held) => { held = update(held); },
    isAppForeground: vi.fn(() => true), activeTabIdRef: { current: "agent" }, centerMode: "console",
    notificationPrefsRef: { current: { system: true } }, trayTurns: { current: { agent: 7 } }, agentSessionIdByTabRef: { current: { agent: "session" } }, notifyLog: vi.fn(),
    aiControlAutoAllow, controlReviews, getProviderLabel: (id: string) => id,
    boundResumeTab, findResumeHistory, resumeCandidates, resumeReference, resumeRefs: { current: new Map() },
    resolveHistoryScopeProjectIds: () => ["source", "child"], mapHistoryListItemToSession: (row: unknown) => row,
    resolveHistoryActionTargetAsync: vi.fn(async () => ({ project: projects[0] })), uid: () => "created", canChooseModel: vi.fn(() => true),
    requestResume: vi.fn(async () => "ok"), readLastHistoryReply: vi.fn(async () => ({ text: "上次的结论" })),
    dirTreeStoreRef, projectsHydrated: true, dirTreeHydrated: true, isDetachedTabWindow: false, editingDirLabelIdRef: { current: "" },
    /** 立即应用真实目录树更新，供下一条命令回读。 */
    setDirTreeStore: vi.fn((update: (prev: typeof dirTreeStoreRef.current) => typeof dirTreeStoreRef.current) => { dirTreeStoreRef.current = update(dirTreeStoreRef.current); }),
    useRef: (current: unknown) => ({ current }), liveControlPermissions: { current: undefined as ControlAutoAllow | undefined },
    isTabOwnedByWindow, isBuiltInAgentProviderId, controlProject, resolveControlPlan, cloneBuildRunCommandConfig, normalizeBuildRunCommandDraft, hasEvents,
    editingTabIdRef: { current: null as string | null }, closeWorkingTabConfirm: { open: false }, renameTab: vi.fn(), closeTab: vi.fn(), setCloseWorkingTabConfirm: vi.fn(),
    tabsByProject: { source: [tab], other },
    applyBuildRunChange, persistBuildRunConfig: vi.fn(async () => {}),
    controlDirectory, controlTabs, findControlProject, resolveControlTab, agentPromptReady, canElevate: () => true, upsertProjectInList: vi.fn(),
    currentWindowId: "main", projectsRef: { current: projects }, tabsByProjectRef: { current: { source: [tab], other } },
    ptyByTabRef: { current: { agent: "pty", tab1: "second", tab2: "third", created: "new" } }, tabExecEnvByTabRef: { current: {} }, modelSessions: { current: new Map() },
    getProviderEnv: () => ({ terminal: "pwsh" }), buildProviderBaseStartupCmd: (id: string) => id,
    resolveWorktreeManagementParentProjectId: (id: string) => id === "other" ? id : "source", listManagedWorktreeChildIds: vi.fn(() => ["child"]),
    buildRunDialog: {}, worktreeDeleteDialog: { open: false }, worktreeBlockedDialog: {}, worktreeRecycleDialog: {}, worktreeCreateDialog: {},
    worktreeDeleteInFlightByProjectIdRef: { current: {} }, worktreeRecycleRunningTaskIdByProjectIdRef: { current: {} }, setWorktreeDeleteInFlight: vi.fn(),
    worktreeBlockedDialogResolverRef: { current: undefined as unknown }, loadGitInfoBatch: vi.fn(), setHiddenProjects: vi.fn(),
    normalizePathScopeKey, pendingCommandSendByTabRef: { current: new Map<string, null>() },
    ptyAliveRef: { current: {} as Record<string, boolean> }, pendingResumeRequestKeysRef: { current: new Set<string>() },
    resolveEffectiveBuildRunCommand: vi.fn(async () => ({ parentProjectId: "source", inherited: true, selfCommand: null,
      effective: { mode: "simple", commandText: "previous", env: [{ key: "EXAMPLE", value: "hidden-value" }] } })),
    setBuildRunDialog: vi.fn(), openWorktreeDeleteDialog: vi.fn(async () => true), openWorktreeRecycleDialog: vi.fn(async () => true),
    isWslSharePath, gitInfoByProjectId: {} as Record<string, GitDirInfo>, probeGitInfoForProject: vi.fn(),
    unhideProject: vi.fn(), startProviderInstanceInProject: vi.fn(async () => ({ ok: true, tabId: "created" })),
    openProviderConsoleInProject: vi.fn(async () => ({ ok: true, tabId: "empty" })), focusTabFromNotification: vi.fn(),
    sendCommand: vi.fn(async (_message: { text: string; deliveryId?: string; onSubmitted?: (at: number) => void }) => true), showNotice: vi.fn(), hasPendingPromptInputForTab: vi.fn(() => false),
    modelSendState: vi.fn(), waitingToSend: { current: new Set() },
    agentTurnTimerByTabRef: { current: {} as Record<string, { status: string; startedAt?: number }> },
    menuAnswerKey, codexInput, geminiInput, captureControlInput: vi.fn(), codexProgramByTabRef: { current: {} as Record<string, unknown> },
    /** 单次读取真实输入框判定逻辑，不在测试中等待界面重绘。 */
    async *modelResponseChecks() { yield; },
    scheduledMessageTasks: [],
    tm: { watchTerminalInput: vi.fn(), isPtyBound: () => true, hasSubmitted: () => true, readCodexState: () => "idle", readTerminalProgramStatus: vi.fn(), hasPendingTerminalOutput: () => false,
      isPtyResizeReplayWindowActive: () => false, readTerminalCursorTextSnapshot: vi.fn(() => ({ lines: ["──────", "› Build anything"], cursorAbsY: 1, startAbsY: 0 })) },
    createWorktreesAndStartAgents: vi.fn(async () => ({ ok: true })), readWorktreePostSetup, applySetupChange,
    persistWorktreePostSetup: vi.fn(async (_id: string, config: WorktreePostSetupConfig) => { stored.worktreePostSetup = config; }),
    confirmAction: vi.fn<typeof confirmAction>(async () => false), getDirNodeLabel: (p: { id: string }) => dirTreeStoreRef.current.labelById[p.id] || p.id, t,
  };
  const { applyControl: apply, deliverControl: deliver, viewReply, clearReply, liveControlDialogs, handleControlOffer } = new Function(...Object.keys(deps),
    controlSource + "\nreturn { applyControl, deliverControl, viewReply, clearReply, liveControlDialogs, handleControlOffer };")(...Object.values(deps));
  deps.setBuildRunDialog.mockImplementation(update => {
    liveControlDialogs.current.buildRunDialog = typeof update === "function" ? update(liveControlDialogs.current.buildRunDialog) : update;
  });
  const run = (action: ControlAction | Delivery | TerminalAction, child = false, approvedTabs?: string[], reviewedRemoval?: string) =>
    apply({ id: "request", ptyId: "pty" }, { action, child, approvedTabs, reviewedRemoval });
  return { deps, run, liveControlDialogs, handleControlOffer, tab, valid, remove, inspectDirectoryUse, add, pathExists, sessionInfo, deliver, update, stored, list, viewReply, clearReply, notifications, held: () => held.agent };
}

describe("应用内联动入口", () => {
  afterEach(() => { delete (window as any).host; });

  it("同一窗口等待授权不挡其他请求，排队中的目标换绑后只撤自己", async () => {
    vi.useFakeTimers();
    try {
      const { deps, handleControlOffer } = createControlHarness();
      deps.aiControlAutoAllow.crossMessage = false;
      deps.confirmAction.mockImplementation(confirmAction);
      const actions = new Map<string, ControlAction>([
        ["first", { op: "send", tabId: "tab1", text: "第一条" }],
        ["queued", { op: "send", tabId: "tab2", text: "第二条" }],
        ["launch", { op: "session", agent: {} }], ["read", { op: "status" }],
      ]);
      const finish = vi.fn();
      Object.assign(window.host.aiControl, { finish, claim: async (id: string) => ({ action: actions.get(id) }) });
      const requests = Array.from(actions.keys(), id => handleControlOffer({ id, ptyId: "pty" }));
      await vi.advanceTimersByTimeAsync(0);
      const first = messageDialogs.current()!;
      expect(first.details?.[0].text).toBe("第一条");
      expect(deps.confirmAction).toHaveBeenCalledTimes(2);
      expect(finish).toHaveBeenCalledWith("launch", expect.objectContaining({ ok: true }));
      expect(finish).toHaveBeenCalledWith("read", expect.objectContaining({ ok: true }));
      deps.ptyByTabRef.current.tab2 = "replacement";
      await vi.advanceTimersByTimeAsync(1000);
      expect(finish).toHaveBeenCalledWith("queued", expect.objectContaining({ ok: false }));
      expect(messageDialogs.current()).toBe(first);
      messageDialogs.finish(first, true);
      await Promise.all(requests);
      expect(finish).toHaveBeenCalledWith("first", expect.objectContaining({ ok: true, recipient: "second" }));
      expect(finish).toHaveBeenCalledTimes(4);
      expect(messageDialogs.current()).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      while (messageDialogs.current()) messageDialogs.finish(messageDialogs.current()!, false);
      vi.useRealTimers();
    }
  });

  it.each(["send", "watch"] as const)("%s 按编号或名称选中后按真实标签核对，取消时撤回授权框", async op => {
    vi.useFakeTimers();
    try {
      const { run, deps, valid, update } = createControlHarness();
      Object.assign(deps.tabsByProjectRef.current.other[2], { name: "目标" });
      deps.aiControlAutoAllow.crossMessage = false;
      deps.confirmAction.mockImplementation(confirmAction);
      const pending = op === "send" ? run({ op, dir: "other", tabNumber: 3, text: "检查" }) : run({ op, dir: "other", name: "目标" });
      await vi.advanceTimersByTimeAsync(0);
      expect(messageDialogs.current()).toBeDefined();
      valid.mockImplementation(async (_, tabId) => tabId !== "tab2");
      await vi.advanceTimersByTimeAsync(1000);
      expect(valid).toHaveBeenCalledWith("request", "tab2");
      expect(messageDialogs.current()).toBeUndefined();
      expect(await pending).toMatchObject({ ok: false });
      expect(update).not.toHaveBeenCalled();
    } finally {
      while (messageDialogs.current()) messageDialogs.finish(messageDialogs.current()!, false);
      vi.useRealTimers();
    }
  });

  it("同一帧只接受一份命令草稿，其他操作和无关弹窗可以共存", async () => {
    const { run, deps, liveControlDialogs } = createControlHarness();
    const [first, second] = await Promise.allSettled([run({ op: "run", command: "one" }), run({ op: "build", command: "two" })]);
    expect(first).toMatchObject({ status: "fulfilled", value: { ok: true } });
    expect(second).toMatchObject({ status: "rejected", reason: expect.objectContaining({ message: expect.stringContaining("current dialog") }) });
    deps.aiControlAutoAllow.admin = true;
    deps.worktreeDeleteDialog.open = true;
    deps.closeWorkingTabConfirm.open = true;
    for (const action of [{ op: "build", read: true }, { op: "build", command: "save", save: true },
      { op: "send", tabId: "tab2", text: "消息" }, { op: "session", agent: {} }, { op: "terminal", admin: true }] as const)
      await expect(run(action)).resolves.toMatchObject({ ok: true });
    expect(liveControlDialogs.current.buildRunDialog).toMatchObject({ action: "run", draft: { commandText: "one" } });
  });

  it("工作树创建草稿只与同仓库新建互斥，不挡复用和其他仓库", async () => {
    const { run, deps } = createControlHarness();
    Object.assign(deps.worktreeCreateDialog, { open: true, repoProjectId: "child" });
    await expect(run({ op: "workspace", items: [{}] })).rejects.toThrow("being edited");
    await expect(run({ op: "workspace", items: [{ reuse: "child" }] })).resolves.toMatchObject({ ok: true });
    expect(deps.createWorktreesAndStartAgents).not.toHaveBeenCalled();
    Object.assign(deps.worktreeCreateDialog, { repoProjectId: "other" });
    await expect(run({ op: "workspace", items: [{}] })).resolves.toMatchObject({ ok: true });
    expect(deps.createWorktreesAndStartAgents).toHaveBeenCalledOnce();
  });

  it.each(["send", "reply"] as const)("%s 投递只在回车后记录本次请求的提交时间", async mode => {
    const { deps, run } = createControlHarness();
    deps.sendCommand.mockImplementationOnce(async message => { message.onSubmitted?.(123); return true; });
    const result = await run({ op: "deliver", mode, tabId: "agent", event: "done", label: "", text: "检查" });
    expect(result).toMatchObject({ ok: true, state: "submitted", submittedAt: 123 });
    expect(deps.sendCommand.mock.calls[0][0].deliveryId).toBe("request");
  });

  it("探测超时时允许继续启动，只有确实缺少命令才提示未安装", async () => {
    const { deps } = createControlHarness();
    const checkRuntimeCli = vi.fn().mockResolvedValueOnce({ ok: false, reason: "probe_failed" }).mockResolvedValueOnce({ ok: false, reason: "cli_missing" });
    Object.assign(window.host.settings, { checkRuntimeCli });
    const context = { ...deps, useCallback: (fn: unknown) => fn, isBuiltInSessionProviderId: isBuiltInAgentProviderId, formatProviderEnvLabel: () => "terminal" };
    const check = new Function(...Object.keys(context), readAppFunction("checkProviderCliBeforeLaunch") + "return checkProviderCliBeforeLaunch;")(...Object.values(context));
    expect(await check("codex", { terminal: "windows" })).toBe(true);
    expect(deps.showNotice).not.toHaveBeenCalled();
    expect(await check("codex", { terminal: "windows" })).toBe(false);
    expect(deps.showNotice).toHaveBeenCalledWith(expect.objectContaining({ title: "terminal:cliMissingTitle" }));
  });

  it("其他标签已等待关闭，草稿标签不能覆盖确认，空闲标签仍可关闭", async () => {
    const { deps, run } = createControlHarness();
    Object.assign(deps.closeWorkingTabConfirm, { open: true, tabId: "other" });
    deps.hasPendingPromptInputForTab.mockReturnValueOnce(true);
    await expect(run({ op: "editTab", tabId: "agent" })).rejects.toThrow("Close dialog busy");
    expect(deps.setCloseWorkingTabConfirm).not.toHaveBeenCalled();
    await expect(run({ op: "editTab", tabId: "agent" })).resolves.toMatchObject({ state: "closed" });
    Object.assign(deps.closeWorkingTabConfirm, { tabId: "agent" });
    await expect(run({ op: "editTab", tabId: "agent" })).rejects.toThrow("Close dialog busy");
    expect(deps.closeTab).toHaveBeenCalledOnce();
  });

  it("查询和新会话按目标环境列速度，不复用发起终端的清单", async () => {
    const { deps, run } = createControlHarness();
    const listModels = vi.fn(async () => ({ ok: true, catalog: { models: [
      { id: "gpt-test", efforts: ["high"], speeds: ["fast"] }, { id: "demo", efforts: [] },
    ] } }));
    (window as any).host.providers = { listModels };
    expect(await run({ op: "models" })).toEqual({ ok: true, models: [["gpt-test", ["high"], ["fast"]], ["demo", []]] });
    expect(listModels).toHaveBeenCalledWith(expect.objectContaining({ projectId: "source", forLaunch: true, ptyId: undefined }));
    deps.aiControlAutoAllow.create = false;
    deps.confirmAction.mockResolvedValue(true);
    await run({ op: "session", target: "child", agent: { model: "gpt-test", speed: "fast" } });
    expect(listModels).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "child", forLaunch: true }));
    expect(deps.confirmAction).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("fast") }));
    expect(deps.startProviderInstanceInProject).toHaveBeenCalledWith(expect.objectContaining({ launchModel: { id: "gpt-test", speed: "fast" } }));
  });

  it("启动档位核实后才发一次首条任务，错速、错模型和无回执不会误发或留待重试", async () => {
    const { deps, deliver, valid, held } = createControlHarness();
    const verify = { choice: { id: "gpt-test", speed: "fast", effort: "high" }, models: [] };
    const action = { op: "deliver", mode: "send", text: "测试", tabId: "agent", label: "" };
    for (const footer of ["", "gpt-test high · demo", "gpt-other high fast · demo", "gpt-test low fast · demo", "gpt-test high fast · demo"]) {
      deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["gpt-test high fast · old", "──────", "› Build anything", "──────", footer], cursorAbsY: 2, startAbsY: 0 });
      expect((await deliver("pty", action, valid, true, verify)).ok).toBe(footer === "gpt-test high fast · demo");
    }
    expect(await deliver("pty", { ...action, text: "" }, valid, true, verify)).toEqual({ ok: true });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
    expect(held()).toBeUndefined();
  });

  it("速度已核对但启动超时时，只保留未发任务供查看，不自动重发", async () => {
    const { deps, deliver, valid, held } = createControlHarness();
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["Starting MCP (esc to interrupt)", "──────", "› ", "──────", "gpt-test high fast · demo"], cursorAbsY: 2, startAbsY: 0 });
    const verify = { choice: { id: "gpt-test", speed: "fast" }, models: [] };
    const action = { op: "deliver", mode: "send", text: "测试", tabId: "agent", label: "" };
    expect((await deliver("pty", { ...action, text: "" }, valid, true, verify)).error).toContain("not ready");
    expect(held()).toBeUndefined();
    expect((await deliver("pty", action, valid, true, verify)).error).toContain("not ready");
    expect(held()).toMatchObject({ kind: "sendUnsent", action: { text: "测试" } });
    expect(deps.sendCommand).not.toHaveBeenCalled();
  });

  it("Claude 调档只在提交后等待短暂忙碌，不重复回车，也不在忙碌或审批时开始发送", async () => {
    const { deps, tab } = createControlHarness();
    tab.providerId = "claude";
    const write = vi.fn(), command = "/effort xhigh";
    (window as any).host.pty = { write };
    const context = { ...deps, tab, sendNativeModelCommand, isSessionCommand, screenForCommand: deps.tm.readTerminalCursorTextSnapshot, isBuiltInSessionProviderId: isBuiltInAgentProviderId,
      activeTabIdRef: { current: tab.id }, ptyByTab: deps.ptyByTabRef.current,
      pendingCommandSendByTabRef: { current: new Map() }, modelInputRevision: { current: new Map() },
      tm: { ...deps.tm, getTerminalScreenRevision: () => write.mock.calls.length } };
    const send = new Function(...Object.keys(context), nativeSource + "\nreturn sendNative;")(...Object.values(context));
    deps.tm.readTerminalProgramStatus.mockReturnValueOnce({ state:"working" }).mockReturnValueOnce({ state:"blocked" });
    expect(await send(command)).toBe(false);
    expect(await send(command)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    deps.tm.readTerminalCursorTextSnapshot.mockImplementation(() => ({
      lines:["──────", "❯ " + (write.mock.calls.length === 1 ? command : "")], cursorAbsY:1, startAbsY:0,
    }));
    write.mockImplementation((_, key) => {
      if (key === "\r") deps.tm.readTerminalProgramStatus.mockReturnValueOnce({ state:"working" });
    });
    vi.useFakeTimers();
    try {
      const sent = send(command);
      await vi.runAllTimersAsync();
      expect(await sent).toBe(true);
      expect(write.mock.calls).toEqual([["pty",command],["pty","\r"]]);
    } finally { vi.useRealTimers(); }
  });

  it("只复制已接入会话的稳定标识，连接失效或换绑时保留原剪贴板", async () => {
    const { deps, tab, sessionInfo } = createControlHarness();
    const copyText = vi.fn(async () => ({ ok: true }));
    (window as any).host.utils.copyText = copyText;
    const context = { ...deps, aiControl: true, linkedPtys: new Set(["pty"]), ptyByTab: { agent: "pty" }, setReferenceCopiedAt: vi.fn() };
    const source = readAppFunction("isLinkedTab") + readAppFunction("copyAgentReference");
    const { isLinkedTab, copyAgentReference } = new Function(...Object.keys(context), source + "\nreturn { isLinkedTab, copyAgentReference };")(...Object.values(context));
    expect(isLinkedTab({ ...tab, name: "首条消息" })).toBe(true);
    expect(isLinkedTab({ ...tab, providerId: "terminal" })).toBe(false);
    expect(isLinkedTab({ ...tab, kind: "git" })).toBe(false);
    await copyAgentReference(tab.id);
    expect(copyText).toHaveBeenCalledWith("[CodexFlow tabId=agent]");
    expect(context.setReferenceCopiedAt).toHaveBeenCalledOnce();
    context.linkedPtys.clear();
    expect(isLinkedTab(tab)).toBe(false);
    sessionInfo.mockResolvedValueOnce(undefined);
    await copyAgentReference(tab.id);
    deps.ptyByTabRef.current.agent = "another";
    await copyAgentReference(tab.id);
    expect(copyText).toHaveBeenCalledOnce();
    expect(deps.showNotice).toHaveBeenCalledTimes(2);
  });

  it("按题面和轮次校验，确认期间人工答过、切题和无效选项不写入", async () => {
    const { run, deps } = createControlHarness();
    const write = vi.fn();
    (window as any).host.pty = { write };
    deps.agentTurnTimerByTabRef.current.agent = { status: "working", startedAt: 1 };
    deps.codexProgramByTabRef.current.agent = { state: "blocked", kind: "question", app: "codex", id: "" };
    const lines = ["Question 1/1 (1 unanswered)", "选哪个？", "› 1. A", "  2. B", "tab to add notes | enter to submit answer | esc to interrupt"];
    const action = { op: "respond", startedAt: 1, kind: "question", prompt: lines.join("\n"), answer: { requestId: "id", choice: 2 } } as const;
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines, cursorAbsY: 4, startAbsY: 0 });
    await expect(run({ ...action, startedAt: 2 })).rejects.toThrow("Turn changed");
    await expect(run({ ...action, answer: { requestId: "id", choice: 3 } })).rejects.toThrow("Answer");
    deps.tm.watchTerminalInput.mockImplementationOnce((_, interrupt) => { interrupt(); });
    await expect(run(action)).rejects.toThrow("Terminal not ready");
    await expect(run(action)).resolves.toMatchObject({ ok: true });
    expect(write).toHaveBeenCalledWith("pty", "2");
    lines[1] = "下一题";
    await expect(run(action)).rejects.toThrow("Prompt changed");
    deps.codexProgramByTabRef.current.agent = { state: "working", app: "codex" };
    await expect(run(action)).rejects.toThrow("Prompt changed");
    expect(write).toHaveBeenCalledOnce();
    await expect(run({ op: "stopTurn", startedAt: 1 })).resolves.toMatchObject({ ok: true });
    expect(write).toHaveBeenLastCalledWith("pty", "\x1b");
  });

  it("Gemini 只选完整单选页已有编号，转入多选或菜单消失后不发送", async () => {
    const { run, deps, tab } = createControlHarness();
    tab.providerId = "gemini";
    const write = vi.fn();
    (window as any).host.pty = { write };
    deps.agentTurnTimerByTabRef.current.agent = { status: "working", startedAt: 1 };
    const lines = ["╭────╮", "│ Answer Questions │", "│ 环境？ │", "│ ● 1.  A │", "│   2.  B │",
      "│   3.  Enter a custom value │", "│ Enter to select · ↑/↓ to navigate · Esc to cancel │", "╰────╯"];
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines, cursorAbsY: 7, startAbsY: 0 });
    const action = { op: "respond", startedAt: 1, kind: "question", prompt: "环境？\n1. A\n2. B", answer: { requestId: "q", choice: 2 } } as const;
    await expect(run({ ...action, answer: { requestId: "q", choice: 3 } })).rejects.toThrow("Answer");
    await expect(run(action)).resolves.toMatchObject({ state: "submitted" });
    expect(write).toHaveBeenCalledWith("pty", "2");
    expect(geminiInput([...lines, "切回输入框"])).toBeUndefined();
    expect(geminiInput(lines.slice(1))).toBeUndefined();
    lines[2] = "│ 另一题 │";
    await expect(run(action)).rejects.toThrow("Prompt changed");
    lines[2] = "│ (Select all that apply) │";
    await expect(run(action)).rejects.toThrow("Prompt changed");
    expect(write).toHaveBeenCalledOnce();
  });

  it("仅完整命令授权页可以单次允许或拒绝，不能把永久放权选项当回答", () => {
    const status = { app: "codex", state: "blocked", id: "", kind: "permission", receivedAt: 1, message: "" } as const;
    const lines = ["Would you like to run the following command?", "  $ echo ok", "› 1. Yes, proceed (y)",
      "  2. Yes, and don't ask again (p)", "  3. No, and tell Codex what to do differently (esc)", "Press enter to confirm or esc to cancel"];
    const input = codexInput(status, lines)!;
    expect(menuAnswerKey(input.kind, input.prompt, { requestId: "test", choice: 2 })).toBeUndefined();
    expect(menuAnswerKey(input.kind, input.prompt, { requestId: "test", decision: "allow" })).toBe("y");
    expect(menuAnswerKey(input.kind, input.prompt, { requestId: "test", decision: "deny" })).toBe("\x1b");
    expect(codexInput({ ...status, kind: "auth" }, lines)).toBeUndefined();
    expect(codexInput(status, lines.slice(1))).toBeUndefined();
    expect(codexInput(status, [...lines, "PS >"])).toBeUndefined();
  });

  it("Windows Claude 的光标可能在页脚，只接受有双边框和原生页脚的空输入框", () => {
    const lines = ["──────────", "> ", "──────────", "  ⏸ manual mode on · ? for shortcuts · ← for agents"];
    const screen = { lines, cursorAbsY: 3, startAbsY: 0 };
    expect(agentPromptReady(screen, "claude")).toBe(true);
    lines[1] = "> 未发的内容";
    expect(agentPromptReady(screen, "claude")).toBe(false);
    lines[1] = ">";
    lines[3] = "manual mode on · esc to interrupt";
    expect(agentPromptReady(screen, "claude")).toBe(false);
    lines[3] = ">";
    expect(agentPromptReady(screen, "claude")).toBe(false);
  });

  it("Claude 首次和后续联动都要求示例为灰字、光标在起点且边框完整", async () => {
    const { deps, tab, deliver, valid } = createControlHarness();
    tab.providerId = "claude";
    const action = { op: "deliver", mode: "send", tabId: tab.id, label: "", text: "第一行\n第二行" };
    const screen = { lines: ["──────", '> Try "run tests"', "──────", "? for shortcuts"], cursorAbsY: 1, cursorX: 2, startAbsY: 0, cursorTailDim: false };
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue(screen);
    expect(await deliver("pty", action, valid)).toMatchObject({ ok: false });
    for (const draft of ['> Try "run tests"', '> 我的草稿', '> Try "run tests" extra']) {
      screen.lines[1] = draft;
      screen.cursorX = draft.length;
      expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: false });
    }
    screen.cursorX = 2;
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: false });
    screen.lines[1] = '> Try "run tests"';
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: false });
    screen.cursorTailDim = true;
    screen.lines[3] = "Enter to confirm";
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: false });
    screen.lines[3] = "? for shortcuts";
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: true });
    screen.lines[1] = "❯ 下一句建议";
    expect(await deliver("pty", action, valid)).toMatchObject({ ok: true });
    expect(deps.sendCommand).toHaveBeenCalledTimes(2);
  });

  it("Claude 首条多行任务只向空输入框提交一次，遇到信任确认、登录或用户输入就停止", async () => {
    const { deps, tab, deliver, valid } = createControlHarness();
    tab.providerId = "claude";
    const action = { op: "deliver", mode: "send", tabId: tab.id, label: "", text: "任务\n" + "正文".repeat(500) };
    const screen = { lines: ["──────", "❯", "──────", "? for shortcuts"], cursorAbsY: 1, startAbsY: 0 };
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue(screen);
    deps.tm.readTerminalProgramStatus.mockReturnValueOnce({ state: "blocked", kind: "auth" });
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: false });
    screen.lines.unshift("Do you trust this folder?");
    screen.cursorAbsY++;
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: false });
    screen.lines[0] = "";
    deps.tm.watchTerminalInput.mockImplementationOnce((_, interrupt) => { interrupt(); });
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: false });
    expect(deps.sendCommand).not.toHaveBeenCalled();
    expect(await deliver("pty", action, valid, true)).toMatchObject({ ok: true });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
    expect(deps.sendCommand).toHaveBeenCalledWith(expect.objectContaining({ text: action.text, tabId: tab.id }), "send", expect.any(Function));
  });

  it("新会话延迟登记时整段提交一次，换绑后不投递", async () => {
    const { deps, deliver, valid } = createControlHarness();
    deps.codexProgramByTabRef.current.created = { state: "idle" };
    const action = { op: "deliver", mode: "send", tabId: "created", label: "", text: "第一行\n" + "长文".repeat(3000) };
    valid.mockImplementationOnce(async () => {
      deps.tabsByProjectRef.current.source.push({ id: "created", providerId: "codex", windowId: "main" });
      return true;
    });
    expect(await deliver("new", action, valid, true)).toMatchObject({ ok: true });
    expect(deps.sendCommand).toHaveBeenCalledWith(expect.objectContaining({ text: action.text, tabId: "created" }), "send", expect.any(Function));
    deps.ptyByTabRef.current.created = "replacement";
    expect(await deliver("new", action, valid, true)).toMatchObject({ ok: false });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
  });

  it("转述原文不附加内容，普通回信不携带内部编号", async () => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { projects } } });
    const { run, deps } = createControlHarness(language.t.bind(language));
    await run({ op: "deliver", mode: "send", tabId: "agent", label: "", text: "BACC" });
    expect(deps.sendCommand).toHaveBeenCalledWith(expect.objectContaining({ text: "BACC" }), "send", expect.any(Function));
    await run({ op: "deliver", mode: "reply", event: "done", fromTabId: "private-id", label: "示例", text: "海边拾光" });
    expect(deps.sendCommand).toHaveBeenLastCalledWith(expect.objectContaining({ text: "海边拾光" }), "reply", expect.any(Function));
    for (const text of ["", "  /exit", "\n!命令\n下一行"]) {
      expect(await run({ op: "deliver", mode: "reply", event: "done", label: "示例", text, followUp: "核实" })).toMatchObject({ ok: true });
      const body = text ? projects.aiControlQuotedText + "\n" + text.replace(/^/gm, "> ") : "示例 已完成，但没有回复内容。";
      expect(deps.sendCommand.mock.lastCall?.[0].text).toBe(body + "\n核实");
    }
    await run({ op: "deliver", mode: "reply", event: "done", label: "!项目", text: " " });
    expect(deps.sendCommand.mock.lastCall?.[0].text).toBe(projects.aiControlQuotedText + "\n> !项目 已完成，但没有回复内容。");
    expect(deps.sendCommand).toHaveBeenCalledTimes(6);
    expect(deps.showNotice).not.toHaveBeenCalled();
  });

  it("中断回信和提醒只说明会话和结果，不带标题、内部编号或事件数据", async () => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { projects } } });
    const { run, deps } = createControlHarness(language.t.bind(language));
    Object.assign(deps.tabsByProjectRef.current.other[2], { name: "首条消息" });
    const { label } = await run({ op: "watch", tabId: "tab2", onError: "reply" });
    expect(label).toBe("other · claude #3");
    const event = { op: "deliver", event: "interrupted", fromTabId: "tab2", label, text: "" } as const;
    await run({ ...event, mode: "reply" });
    const text = "【other · claude #3】本轮任务已中断。";
    expect(deps.sendCommand).toHaveBeenCalledWith(expect.objectContaining({ text }), "reply", expect.any(Function));
    await run({ ...event, mode: "notify" });
    expect(deps.showNotice).toHaveBeenCalledWith({ title: text, message: "" });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
  });

  it.each([["接收方", "agent"], ["其他窗口的来源", "tab2"]])("%s静音时联动提醒不弹窗，回信照常送达，消息未送出仍要告知", async (_, muted) => {
    const { run, deps } = createControlHarness();
    const event = { op: "deliver", mode: "notify", fromTabId: "tab2", label: "示例", text: "正文" } as const;
    await run({ ...event, event: "done" });
    expect(deps.showNotice).toHaveBeenCalledOnce();
    Object.assign(Object.values(deps.tabsByProjectRef.current).flat().find(tab => tab.id === muted)!, { muted: true });
    for (const kind of ["done", "failed", "interrupted", "question", "approval"] as const)
      await expect(run({ ...event, event: kind })).resolves.toMatchObject({ ok: true });
    expect(deps.showNotice).toHaveBeenCalledOnce();
    await run({ ...event, mode: "reply", event: "done" });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
    await run({ ...event, event: "unsent" });
    expect(deps.showNotice).toHaveBeenCalledTimes(2);
    await run({ ...event, event: "unconfirmed" });
    expect(deps.showNotice).toHaveBeenCalledTimes(3);
    expect(deps.showNotice).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining("正文") }));
  });

  it("等待授权期间切换静音，按最新状态决定是否弹窗", async () => {
    const { run, deps, tab, valid } = createControlHarness();
    valid.mockImplementationOnce(async () => {
      deps.tabsByProjectRef.current = { ...deps.tabsByProjectRef.current, source: [Object.assign({ ...tab }, { muted: true })] };
      return true;
    });
    await run({ op: "deliver", mode: "notify", event: "done", label: "示例", text: "正文" });
    expect(deps.showNotice).not.toHaveBeenCalled();
  });

  it.each(["question", "approval", "failed"] as const)("%s 引用原文，只在可代答时保留请求编号", async event => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { projects } } });
    const { run, deps } = createControlHarness(language.t.bind(language));
    const requestId = event === "failed" ? undefined : "prompt";
    await run({ op: "deliver", mode: "reply", event, fromTabId: "internal", label: "示例", requestId, text: "目标？\r\n1. 示例\x1b" });
    const [{ text: output }] = deps.sendCommand.mock.calls[0];
    expect(output).toContain("> 目标？\n> 1. 示例\\u001b");
    expect(output).not.toContain("internal");
    expect(output.includes("requestId）为 prompt")).toBe(!!requestId);
  });

  it.each([
    ["codex", ["──────", "› Build anything", "──────"], 1],
    ["claude", ["──────", "❯", "──────", "? for shortcuts"], 1],
    ["gemini", ["▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀", "sandbox /model"], 1],
    ["grok", ["╭──────╮", "│ ❯  │", "╰── Demo (low) ──╯"], 1],
    ["antigravity", ["──────", ">", "──────", "? for shortcuts  Gemini"], 1],
  ] as const)("%s 作为来源只向空闲输入框回传，拒绝草稿和退出后的命令行", async (provider, lines, row) => {
    const { deps, run, tab } = createControlHarness();
    tab.providerId = provider;
    const event = { op: "deliver", mode: "reply", event: "done", label: "审查", text: "已完成" } as const;
    const screen = { lines: [...lines] as string[], startAbsY: 0, cursorAbsY: row };
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue(screen);
    expect(await run(event)).toMatchObject({ ok: true });
    screen.lines[row] = "草稿";
    expect(await run(event)).toMatchObject({ ok: false });
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ ...screen, lines: [...lines, "PS >"], cursorAbsY: lines.length });
    expect(await run(event)).toMatchObject({ ok: false });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
  });

  it.each([
    ["codex", ["Working (esc to interrupt)", "──────", "› Build anything", "──────"]],
    ["claude", ["", "──────", "❯", "──────", "shift+tab to cycle · esc to interrupt"]],
    ["claude", ["✻ Thinking… (12s…)", "──────", ">", "──────", "⏵⏵ bypass permissions on · 1 shell · esc to…"]],
    ["gemini", ["(esc to cancel, 5s)", "▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀", "sandbox /model"]],
    ["grok", ["esc to stop", "╭──────╮", "│ ❯  │", "╰── Demo (low) ──╯"]],
  ] as const)("%s 只在原轮次允许补充，菜单、草稿、换轮和自动回传不插话", async (provider, lines) => {
    const { deps, run, tab } = createControlHarness();
    tab.providerId = provider;
    const screen = { lines: [...lines] as string[], startAbsY: 0, cursorAbsY: 2 };
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue(screen);
    deps.tm.readTerminalProgramStatus.mockReturnValue({ state: "working" });
    deps.codexProgramByTabRef.current.agent = { state: "working" };
    deps.agentTurnTimerByTabRef.current.agent = { status: "working", startedAt: 7 };
    const message = { op: "deliver", mode: "send", label: "", text: "换成鲸鱼", activeTurn: 7 } as const;
    expect(agentPromptReady(screen, provider)).toBe(false);
    expect(await run(message)).toMatchObject({ ok: true });
    expect(await run({ ...message, activeTurn: 6 })).toMatchObject({ ok: false, deferred: true });
    expect(await run({ ...message, mode: "reply", event: "done" })).toMatchObject({ ok: false });
    screen.lines.push("Enter to confirm");
    expect(await run(message)).toMatchObject({ ok: false, deferred: true });
    screen.lines.pop();
    screen.lines[2] += " 草稿";
    expect(await run(message)).toMatchObject({ ok: false });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
  });

  it("仅提醒的会话在确认前说明能力，拒绝不支持的中断和已撤权终端", async () => {
    const { deps, run, sessionInfo } = createControlHarness();
    deps.aiControlAutoAllow.approve = false;
    sessionInfo.mockResolvedValue({ input: "events-only", interrupt: false });
    await run({ op: "watch", tabId: "tab2", onQuestion: "reply", onApproval: "reply" });
    expect(deps.confirmAction).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("projects:aiControlQuestionEvent") }));
    await expect(run({ op: "interrupt", tabId: "tab2" })).rejects.toThrow("unsupported");
    sessionInfo.mockResolvedValueOnce(undefined);
    expect((await run({ op: "tabs", dir: "other" })).tabs).toMatchObject([{ index: 3, input: "events-only", interrupt: false }]);
    expect(deps.confirmAction).toHaveBeenCalledOnce();
  });

  it("换位后按固定编号传话，确认框显示同一编号，关闭后拒绝转给同位置的标签", async () => {
    const { deps, run } = createControlHarness();
    const group = deps.tabsByProjectRef.current;
    group.other = reorderTabsWithinWindowByInsertIndex(group.other, "other-window", "tab2", 1);
    expect((await run({ op: "tabs", dir: "other" })).tabs).toMatchObject([
      { tabNumber: 3, index: 2, tabId: "tab2" }, { tabNumber: 2, index: 3, tabId: "tab1" },
    ]);
    deps.aiControlAutoAllow.crossMessage = false;
    deps.confirmAction.mockResolvedValue(true);
    const action = { op: "send", dir: "other", tabNumber: 2, text: "核对" } as const;
    await expect(run(action)).resolves.toMatchObject({ ok: true, recipient: "second", tabId: "tab1" });
    expect(deps.confirmAction).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("other-window #2") }));
    await expect(run({ op: "latest", dir: "other", index: 2 })).resolves.toMatchObject({ tabId: "tab2" });
    group.other.pop();
    await expect(run(action)).rejects.toThrow("No unique agent");
  });

  it("按显示顺序选择第三个标签，确认期间重排不改目标，终端被替换则拒发", async () => {
    const { deps, run } = createControlHarness();
    deps.aiControlAutoAllow.crossMessage = false;
    expect((await run({ op: "tabs", dir: "other" })).tabs).toMatchObject([{ index: 2 }, { index: 3, provider: "claude" }]);
    const action = { op: "send", dir: "/other", index: 3, text: "核对", onComplete: "reply" } as const;
    await expect(run(action)).resolves.toMatchObject({ ok: false });
    deps.confirmAction.mockImplementationOnce(async () => { deps.tabsByProjectRef.current.other.reverse(); return true; });
    await expect(run(action)).resolves.toMatchObject({ ok: true, recipient: "third", tabId: "tab2" });
    deps.confirmAction.mockImplementationOnce(async () => { deps.ptyByTabRef.current.tab2 = "replacement"; return true; });
    await expect(run({ op: "watch", tabId: "tab2" })).rejects.toThrow("Session ended");
  });

  it("在已存在的任意目录确认后添加项目，传入首条任务并绑定新终端", async () => {
    const { deps, run, add, pathExists } = createControlHarness();
    const action = { op: "session", dir: "/workspace/example", agent: { task: "核对" }, onComplete: "reply" } as const;
    await expect(run(action)).resolves.toMatchObject({ ok: false });
    expect(pathExists).not.toHaveBeenCalled();
    deps.confirmAction.mockResolvedValue(true);
    pathExists.mockResolvedValueOnce({ ok: true, isDirectory: false });
    await expect(run(action)).rejects.toThrow("Directory");
    expect(add).not.toHaveBeenCalled();
    await expect(run(action)).resolves.toMatchObject({ ok: true, recipient: "new", tabId: "created" });
    expect(deps.startProviderInstanceInProject).toHaveBeenCalledWith(expect.objectContaining({ project: { id: "added", winPath: action.dir }, prompt: "核对", controlId: "request" }));
    expect(deps.upsertProjectInList).toHaveBeenCalledOnce();
  });

  it("联动首发复核原项目，目录不符停止，匹配时只交给发送入口一次", async () => {
    const { deps, run } = createControlHarness();
    deps.tm.hasSubmitted = () => false;
    const action = { op: "deliver", mode: "send", initial: true, tabId: "agent", label: "", text: "任务" } as const;
    expect(await run({ ...action, startup: { directory: "other" } })).toMatchObject({ ok: false });
    deps.sendCommand.mockImplementationOnce(async message => { message.onSubmitted?.(456); return true; });
    expect(await run({ ...action, startup: { directory: "source" } })).toMatchObject({ state: "submitted", submittedAt: 456 });
    expect(deps.sendCommand.mock.calls[0][0].deliveryId).toBe("request");
    expect(deps.sendCommand).toHaveBeenCalledOnce();
  });

  it.each(["trust this folder", "run command"])("Claude 只在原生信任审批和完整菜单吻合时代按（%s）", async message => {
    vi.useFakeTimers();
    try {
      const { deps, run, tab, valid } = createControlHarness();
      tab.providerId = "claude";
      const directory = deps.projectsRef.current[0].winPath = "/sample/project";
      deps.aiControlAutoAllow.trustProject = true;
      deps.tm.hasSubmitted = () => false;
      deps.tm.readTerminalProgramStatus.mockReturnValue({ app: "claude-code", state: "blocked", kind: "permission", message });
      deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ cursorAbsY: 0, startAbsY: 0, lines: ["─────", "Trust this folder?", directory,
        "Files here can run code without asking. Learn\u00a0more", "❯ No, exit", "Yes, I trust this folder", "enter to confirm · esc to cancel"] });
      const write = vi.fn();
      Object.assign(window.host, { pty: { write } });
      const task = run({ op: "deliver", mode: "send", initial: true, tabId: "agent", label: "", text: "正文", startup: { directory } });
      await vi.advanceTimersByTimeAsync(2000);
      expect(write.mock.calls).toEqual(message === "trust this folder" ? [["pty", "\x1b[B\r"]] : []);
      valid.mockResolvedValue(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await task).toMatchObject({ ok: false });
      expect(deps.sendCommand).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("后台标签转人工只提醒一次，不透露待发正文，撤权后结束等待", async () => {
    vi.useFakeTimers();
    try {
      const { deps, run, notifications, valid } = createControlHarness();
      deps.activeTabIdRef.current = "other";
      const task = run({ op: "deliver", mode: "send", tabId: "agent", label: "", text: "待发正文", startup: { directory: "source", manual: true } });
      await vi.advanceTimersByTimeAsync(2000);
      expect(notifications.showAgentCompletion).toHaveBeenCalledOnce();
      expect(notifications.showAgentCompletion).toHaveBeenCalledWith(expect.objectContaining({ tabId: "agent", preview: "projects:aiControlStartupWaiting" }));
      valid.mockResolvedValue(false);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await task).toMatchObject({ ok: false });
      expect(deps.sendCommand).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("管理员空终端不带启动指令，管理员会话强制本地环境并显示确认", async () => {
    const { deps, run } = createControlHarness();
    await expect(run({ op: "terminal", admin: true })).resolves.toMatchObject({ ok: false });
    expect(deps.openProviderConsoleInProject).not.toHaveBeenCalled();
    deps.confirmAction.mockResolvedValue(true);
    await run({ op: "terminal", admin: true });
    expect(deps.openProviderConsoleInProject).toHaveBeenCalledWith(expect.objectContaining({ providerId: "terminal", admin: true, startupCmd: "", controlId: "request" }));
    expect(deps.focusTabFromNotification).toHaveBeenCalledWith("empty", false);
    await run({ op: "session", dir: "other", admin: true, agent: { task: "检查" } });
    expect(deps.startProviderInstanceInProject).toHaveBeenCalledWith(expect.objectContaining({ admin: true, envOverride: { terminal: "windows", distro: "" }, prompt: "检查" }));
    expect(deps.confirmAction).toHaveBeenCalledTimes(3);
  });

  it.each([true, false])("发送失败时说明正文是否确定未写入（%s），都不自动排队", async clean => {
    const { deps, run } = createControlHarness();
    deps.sendCommand.mockImplementation(async (...args: unknown[]) => { (args[2] as Function)(undefined, clean); return false; });
    const result = await run({ op: "deliver", mode: "send", tabId: "agent", label: "", text: "核对" });
    expect(result).toMatchObject(clean ? { ok: false, error: expect.stringContaining("Not sent") } : { ok: false, state: "unknown", error: expect.stringContaining("Do not resend") });
    expect(result).not.toHaveProperty("deferred");
    expect(deps.sendCommand).toHaveBeenCalledWith(expect.objectContaining({ authorized: expect.any(Function) }), "send", expect.any(Function));
    if (clean) expect(result).not.toHaveProperty("state");
  });

  it.each([true, false])("联动填写超时只在目标标签保留原文，后台通知可定位且不含正文，确定未写入为 %s", async clean => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { terminal } } });
    const { deps, run, tab, held, notifications, viewReply } = createControlHarness(language.t.bind(language));
    Object.assign(tab, { name: "测试", tabNumber: 7 });
    deps.activeTabIdRef.current = "another";
    deps.sendCommand.mockImplementation(async (...args: unknown[]) => { (args[2] as Function)("draftTimeout", clean); return false; });
    const action = { op: "deliver", mode: "send", tabId: tab.id, label: "", text: "第一行\n第二行" } as const;
    const result = await run(action);
    expect(result).toMatchObject(clean ? { ok: false, error: expect.stringContaining("Not sent") } : { ok: false, state: "unknown" });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
    expect(deps.showNotice).not.toHaveBeenCalled();
    expect(held().kind).toBe(clean ? "sendUnsent" : "sendPartial");
    const label = "source · codex · #7 · 测试";
    expect(notifications.showAgentCompletion).toHaveBeenCalledWith(expect.objectContaining({ tabId: tab.id, body: expect.stringContaining(label) }));
    expect(JSON.stringify(notifications.showAgentCompletion.mock.calls)).not.toContain("第一行");
    viewReply(held().action);
    expect(deps.showNotice).toHaveBeenCalledWith({ title: label, message: action.text });
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValueOnce({ lines: ["──────", "› 草稿", "──────"], startAbsY: 0, cursorAbsY: 1 });
    await run({ ...action, mode: "reply", event: "done", text: "另一条回复", replyId: "next" });
    expect(held().action.text).toBe(action.text);
  });

  it("联动只看终端输入区，底部有草稿仍投递，普通命令行、忙碌、审批均不回车", async () => {
    const { deps, run } = createControlHarness();
    deps.hasPendingPromptInputForTab.mockReturnValue(true);
    const message = { op: "deliver", mode: "send", tabId: "agent", label: "", text: "核对" } as const;
    await expect(run(message)).resolves.toMatchObject({ ok: true });
    expect(deps.sendCommand).toHaveBeenCalledWith(expect.objectContaining({ text: "核对", ptyId: "pty" }), "send", expect.any(Function));
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValueOnce({ lines: ["PS >"], cursorAbsY: 0, startAbsY: 0 });
    await expect(run(message)).resolves.toMatchObject({ ok: false });
    deps.codexProgramByTabRef.current.agent = { state: "blocked" };
    await expect(run(message)).resolves.toMatchObject({ ok: false });
    delete deps.codexProgramByTabRef.current.agent;
    await expect(run({ ...message, mode: "reply", event: "done" })).resolves.toMatchObject({ ok: true });
    deps.agentTurnTimerByTabRef.current.agent = { status: "working" };
    await expect(run(message)).resolves.toMatchObject({ ok: false });
    await expect(run({ ...message, mode: "notify" })).resolves.toMatchObject({ ok: true });
    expect(deps.showNotice).toHaveBeenCalledOnce();
    expect(deps.sendCommand).toHaveBeenCalledTimes(2);
    expect(deps.hasPendingPromptInputForTab).not.toHaveBeenCalled();
  });

  it("终端文字才提示，后台只通知一次，收起仍能投递，原文跟随标签和窗口", async () => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { terminal, projects } } });
    const { deps, run, notifications, held, viewReply, clearReply } = createControlHarness(language.t.bind(language));
    const action = { op: "deliver", mode: "reply", event: "done", label: "审查", text: "全文\n第二行", replyId: "first", fromTabId: "tab2" } as const;
    const screen = { lines: ["──────", "› 草稿", "──────"], startAbsY: 0, cursorAbsY: 1 };
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue(screen);
    expect(await run(action)).toMatchObject({ deferred: true, reminded: false });
    expect(held().kind).toBe("replyWaiting");
    deps.activeTabIdRef.current = "another";
    deps.notificationPrefsRef.current.system = false;
    await run(action);
    deps.notificationPrefsRef.current.system = true;
    for (const tab of [deps.tabsByProject.source[0], deps.tabsByProject.other[2]]) {
      Object.assign(tab, { muted: true });
      await run(action);
      Object.assign(tab, { muted: false });
    }
    expect(notifications.showAgentCompletion).not.toHaveBeenCalled();
    const { reminded } = await run(action);
    expect(reminded).toBe(true);
    expect(notifications.showAgentCompletion).toHaveBeenCalledWith(expect.objectContaining({ tabId: "agent", turn: 7, session: "session",
      body: "「审查」的回复到了\n终端里有没发出的文字，发出或清空后自动送达。" }));
    viewReply(held().action);
    expect(notifications.focusTab).toHaveBeenCalledWith("tab2");
    deps.tabsByProject.other[2].windowId = "main";
    viewReply(held().action);
    expect(deps.focusTabFromNotification).toHaveBeenCalledWith("tab2", false);
    expect(deps.showNotice).not.toHaveBeenCalled();
    deps.tabsByProject.other.pop();
    expect(await run({ ...action, reminded })).toMatchObject({ deferred: true });
    expect(held().hidden).toBeFalsy();
    viewReply(held().action);
    expect(deps.showNotice).toHaveBeenCalledWith({ title: "「审查」的回复", message: action.text });
    expect(deps.showNotice).toHaveBeenCalledOnce();
    held().hidden = true;
    await run({ ...action, reminded });
    expect(held().hidden).toBe(true);
    expect(notifications.showAgentCompletion).toHaveBeenCalledOnce();
    expect(deps.sendCommand).not.toHaveBeenCalled();
    screen.lines[1] = "› Build anything";
    expect(await run({ ...action, reminded })).toMatchObject({ state: "submitted" });
    expect(deps.sendCommand).toHaveBeenCalledOnce();
    clearReply("agent", "old");
    expect(held()).toBeDefined();
    clearReply("agent", action.replyId);
    expect(held()).toBeUndefined();
  });

  it("等待画面、键盘输入、忙碌、审批和报错时静候，撤权不重试，可能写入时提示核对", async () => {
    const { run, deps, held, valid } = createControlHarness();
    const action = { op: "deliver", mode: "reply", event: "done", label: "审查", text: "结果", replyId: "first" } as const;
    for (const state of ["working", "blocked", "error"]) {
      deps.codexProgramByTabRef.current.agent = { state };
      expect(await run(action)).toMatchObject({ deferred: true });
    }
    delete deps.codexProgramByTabRef.current.agent;
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValueOnce({ lines: ["Loading…"], startAbsY: 0, cursorAbsY: 0 });
    expect(await run(action)).toMatchObject({ deferred: true });
    deps.tm.watchTerminalInput.mockImplementationOnce((_, interrupt) => { interrupt(); });
    expect(await run(action)).toMatchObject({ deferred: true });
    valid.mockResolvedValueOnce(false);
    expect(await run(action)).not.toHaveProperty("deferred");
    expect(held()).toBeUndefined();
    expect(deps.sendCommand).not.toHaveBeenCalled();
    deps.sendCommand.mockImplementationOnce(async (...args: unknown[]) => { (args[2] as Function)(undefined, true); return false; });
    expect(await run(action)).toMatchObject({ deferred: true });
    expect(held()).toBeUndefined();
    deps.sendCommand.mockResolvedValueOnce(false);
    expect(await run(action)).toEqual({ ok: false, state: "unknown" });
    expect(held().kind).toBe("replyPartial");
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValueOnce({ lines: ["──────", "› 可能只有半句"], startAbsY: 0, cursorAbsY: 1 });
    expect(await run({ ...action, replyId: "next" })).toMatchObject({ deferred: true });
    expect(held().kind).toBe("replyPartial");
    await run({ ...action, mode: "notify", event: "partial", replyId: "timeout" });
    expect(held().action.replyId).toBe("timeout");
    expect(deps.showNotice).not.toHaveBeenCalled();
    expect(deps.sendCommand).toHaveBeenCalledTimes(2);
  });

  it.each(["question", "approval"] as const)("%s 在接收端被占用时仍走原有兜底，不进入回复重试", async event => {
    const { run, held, deps } = createControlHarness();
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["──────", "› 半句"], startAbsY: 0, cursorAbsY: 1 });
    const result = await run({ op: "deliver", mode: "reply", event, requestId: "question", label: "审查", text: "继续？" });
    expect(result).toMatchObject({ ok: false, deferred: false });
    expect(held()).toBeUndefined();
    expect(deps.showNotice).toHaveBeenCalledOnce();
    expect(deps.sendCommand).not.toHaveBeenCalled();
  });

  const historical = { providerId: "claude", resumeId: "11111111-2222-3333-4444-555555555555", id: "first", title: "界面", filePath: "example.jsonl", date: 1 };

  it("查询需授权，候选短编号绑定来源和文件；只读不启动，精确恢复只带原任务", async () => {
    const { run, deps } = createControlHarness();
    const list = vi.fn().mockResolvedValue({ ok: true, sessions: [historical] });
    (window as any).host.history = { list };
    const search = { op: "resume", query: "界面" } as const;
    await expect(run(search)).rejects.toThrow("canceled");
    deps.aiControlAutoAllow.history = true;
    const candidates = await run(search);
    expect(candidates).toMatchObject({ state: "candidates", candidates: [{ title: "界面" }] });
    expect(JSON.stringify(candidates)).not.toContain(historical.filePath);
    const id = candidates.candidates[0].id;
    expect(() => resumeReference(deps.resumeRefs.current, "another", id)).toThrow("expired");
    list.mockResolvedValue({ ok: true, sessions: [historical], summaryPending: true });
    expect(await run({ op: "resume", id: historical.resumeId })).toMatchObject({ state: "candidates", incomplete: true });
    expect(await run({ op: "resume", id, read: "last" })).toEqual({ ok: true, state: "read", text: "上次的结论" });
    list.mockResolvedValueOnce({ ok: true, sessions: [{ ...historical, filePath: "changed.jsonl" }] });
    expect(await run({ op: "resume", id, task: "原文" })).toMatchObject({ state: "candidates", candidates: [] });
    expect(deps.requestResume).not.toHaveBeenCalled();
    expect(await run({ op: "resume", id, task: "原文" })).toMatchObject({ state: "opened", tabId: "created", recipient: "new", expectedSessionId: historical.resumeId });
    expect(deps.requestResume).toHaveBeenCalledOnce();
    expect(deps.requestResume.mock.calls[0]).toMatchObject([expect.anything(), "internal", { control: { controlId: "request" } }]);
    expect(deps.sendCommand).not.toHaveBeenCalled();
  });

  it("重名、索引未完成、跨范围标题、缺编号和不可恢复会话只能返回候选", async () => {
    const { run, deps } = createControlHarness();
    deps.aiControlAutoAllow.history = true;
    const list = vi.fn().mockResolvedValue({ ok: true, sessions: [historical] });
    (window as any).host.history = { list };
    const exact = { op: "resume", title: "界面", task: "继续" } as const;
    for (const response of [
      { sessions: [historical, { ...historical, id: "second" }] }, { sessions: [historical], summaryPending: true },
      { sessions: [{ ...historical, resumeId: "" }] }, { sessions: [{ ...historical, codexRelationship: { kind: "subagent" } }] },
    ]) {
      list.mockResolvedValueOnce({ ok: true, ...response });
      expect(await run(exact)).toMatchObject({ state: "candidates" });
    }
    expect(await run({ ...exact, scope: "all" })).toMatchObject({ state: "candidates" });
    deps.canChooseModel.mockReturnValueOnce(false);
    await expect(run(exact)).rejects.toThrow("Custom launch");
    expect(deps.requestResume).not.toHaveBeenCalled();
    expect(await run({ op: "resume", title: "界面" })).toMatchObject({ ok: true, state: "opened", tabId: "created", recipient: "new", expectedSessionId: historical.resumeId });
  });

  it("无任务续聊由接收窗口核对引擎，不能把退出后留下的命令行误判为可用", async () => {
    const { deps, run } = createControlHarness();
    const check = { op: "verifyResume", tabId: "agent", expectedSessionId: "session", initial: false } as const;
    expect(await run(check)).toEqual({ ok: true });
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["──────", "› 半句"], startAbsY: 0, cursorAbsY: 1 });
    expect(await run(check)).toEqual({ ok: true });
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["› 旧提示", "PS example> "], startAbsY: 0, cursorAbsY: 1 });
    expect(await run(check)).toMatchObject({ ok: false });
    deps.agentTurnTimerByTabRef.current.agent = { status: "working", startedAt: 1 };
    expect(await run(check)).toEqual({ ok: true });
    await expect(run({ ...check, expectedSessionId: "old" })).rejects.toThrow("changed");
    expect(deps.sendCommand).not.toHaveBeenCalled();
  });

  it("跨项目短编号复用唯一已联动标签，换绑和未联动不重开或投递", async () => {
    const { run, deps, sessionInfo } = createControlHarness();
    deps.aiControlAutoAllow.history = true;
    (window as any).host.history = { list: async () => ({ ok: true, sessions: [historical] }) };
    deps.resolveHistoryActionTargetAsync.mockResolvedValue({ project: deps.projectsRef.current[2] });
    Object.assign(deps.tabsByProjectRef.current.other[2], { historySessionId: historical.resumeId });
    const { candidates } = await run({ op: "resume", query: "界面", scope: "all" });
    const resume = { op: "resume", id: candidates[0].id, task: "继续" } as const;
    expect(await run(resume)).toMatchObject({ state: "reused", tabId: "tab2", recipient: "third" });
    sessionInfo.mockResolvedValueOnce(undefined);
    await expect(run(resume)).rejects.toThrow("not available");
    Object.assign(deps.agentSessionIdByTabRef.current, { tab2: "changed" });
    await expect(run(resume)).rejects.toThrow("changed");
    expect(deps.requestResume).not.toHaveBeenCalled();
    expect(await run({ op: "deliver", mode: "send", tabId: "agent", label: "", text: "继续", expectedSessionId: "old" })).toMatchObject({ ok: false });
    expect(deps.sendCommand).not.toHaveBeenCalled();
  });

  it("绑定来源终端，拒绝跨项目组操作、已移动的标签及确认期间失效的会话", async () => {
    const { deps, run, tab, valid } = createControlHarness();
    await expect(run({ op: "session", target: "other", agent: {} })).rejects.toThrow("Unknown project");
    await run({ op: "session", agent: {} });
    expect(deps.startProviderInstanceInProject).toHaveBeenCalledWith(expect.objectContaining({ project: { id: "source", winPath: "source" } }));
    deps.aiControlAutoAllow.create = false;
    for (const child of [false, true]) {
      await expect(run({ op: "session", agent: {} }, child)).resolves.toMatchObject({ ok: false });
      expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.create" }]);
    }
    deps.aiControlAutoAllow.create = true;
    valid.mockResolvedValue(false);
    await expect(run({ op: "session", agent: {} })).rejects.toThrow("Session ended");
    tab.windowId = "detached";
    await expect(run({ op: "status" })).rejects.toThrow("Session moved");
    expect(deps.startProviderInstanceInProject).toHaveBeenCalledTimes(1);
  });

  it("省略目录、当前绝对路径和同组项目均直接启动，按回执识别引擎，不探测当前目录", async () => {
    const { run, deps, pathExists } = createControlHarness();
    deps.projectsRef.current[0].winPath = "/workspace/example";
    const action = { op: "session", agent: { provider: "claude" } } as const;
    for (const dir of [undefined, "/workspace/example/", "source"]) {
      await expect(run({ ...action, dir })).resolves.toMatchObject({ ok: true, tabId: "created", state: "opened", provider: "claude", project: "source" });
    }
    expect(pathExists).not.toHaveBeenCalled();
    await expect(run({ ...action, target: "child" })).resolves.toMatchObject({ project: "child" });
    await expect(run({ ...action, dir: "child", agent: { task: "检查" }, onComplete: "reply" })).resolves.toMatchObject({ recipient: "new" });
    await expect(run({ ...action, onComplete: "notify" })).resolves.toMatchObject({ recipient: "new" });
    expect(deps.confirmAction).not.toHaveBeenCalled();
  });

  it("默认允许跨项目交流、持续回传、代答和代审批，手动关闭后只问代审批", async () => {
    const { run, deps } = createControlHarness();
    const plan = { onComplete: "reply", continuous: true, onQuestion: "reply" } as const;
    await expect(run({ op: "session", agent: { task: "写个故事" }, ...plan })).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "send", tabId: "tab2", text: "帮我看看结尾", ...plan })).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "watch", tabId: "tab2", ...plan })).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "watch", tabId: "tab2", ...plan, onApproval: "reply" })).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    deps.aiControlAutoAllow.approve = false;
    await expect(run({ op: "watch", tabId: "tab2", ...plan, onApproval: "reply" })).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toHaveLength(1);
  });

  it("跨组开会话沿用跨组权限，AI 新开的会话继续创建还要看创建权限", async () => {
    const { run, deps } = createControlHarness();
    const action = { op: "session", dir: "/other", agent: {} } as const;
    deps.aiControlAutoAllow.create = false;
    await expect(run(action)).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    await expect(run(action, true)).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.create" }]);
  });

  it("跨项目改备注不单独询问，清空后恢复原名", async () => {
    const { run, deps, add } = createControlHarness();
    deps.liveControlPermissions.current = {};
    Object.assign(deps.projectsRef.current[2], { name: "other" });
    const action = { op: "remark", dir: "/other", name: "验收" } as const;
    await expect(run(action)).resolves.toMatchObject({ ok: true, project: "other", name: "验收" });
    await expect(run({ op: "remark", target: "child", name: "联调" })).resolves.toMatchObject({ project: "child" });
    expect(deps.dirTreeStoreRef.current.labelById).toEqual({ other: "验收", child: "联调" });
    await expect(run({ op: "remark", dir: "验收", name: "" })).resolves.toMatchObject({ state: "cleared", name: "other", previous: "验收" });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    expect(deps.dirTreeStoreRef.current.labelById).toEqual({ child: "联调" });
    expect(deps.renameTab).not.toHaveBeenCalled();
    expect(deps.createWorktreesAndStartAgents).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
  });

  it("目标失效、重名、正在编辑或会话检查期间已修改时不覆盖备注", async () => {
    const { run, deps, valid } = createControlHarness();
    const action = { op: "remark", dir: "/other", name: "新备注" } as const;
    await expect(run({ ...action, dir: "/missing" })).rejects.toThrow("Unknown workspace");
    await expect(run({ op: "remark", target: "other", name: "A" })).rejects.toThrow("Unknown project");
    deps.dirTreeStoreRef.current.labelById = { other: "同名", child: "同名" };
    await expect(run({ ...action, dir: "同名" })).rejects.toThrow("Ambiguous");
    deps.editingDirLabelIdRef.current = "other";
    await expect(run(action)).rejects.toThrow("being edited");
    deps.editingDirLabelIdRef.current = "";
    valid.mockImplementationOnce(async () => {
      deps.dirTreeStoreRef.current.labelById.other = "手动改名";
      return true;
    });
    await expect(run(action)).rejects.toThrow("Workspace changed");
    valid.mockResolvedValueOnce(false);
    await expect(run(action)).rejects.toThrow("Session ended");
    expect(deps.setDirTreeStore).not.toHaveBeenCalled();
  });

  it("子工作区只更新主项目的保留项，立即回读并用于下一次创建，保存不触发命令", async () => {
    const { run, deps, stored, tab } = createControlHarness();
    Object.assign(deps.tabsByProjectRef.current, { source: [], child: [tab] });
    const previous = { items: [{ relativePath: "rules" }], command: "npm ci", applyAfterReset: false };
    stored.worktreePostSetup = previous;
    await expect(run({ op: "setup" })).resolves.toMatchObject({ state: "read", items: ["rules"], command: "npm ci" });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    const action: ControlAction = { op: "setup", change: { add: [".tmp/cache", "RULES"] } };
    await expect(run(action)).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.manageSetup" }]);
    expect(deps.persistWorktreePostSetup).not.toHaveBeenCalled();
    deps.aiControlAutoAllow.manageSetup = true;
    const expected = { ok: true, project: "source", items: ["rules", ".tmp/cache"], command: "npm ci", applyAfterReset: false };
    await expect(run(action)).resolves.toMatchObject(expected);
    expect(deps.persistWorktreePostSetup).toHaveBeenCalledWith("source", stored.worktreePostSetup, previous);
    await expect(run({ op: "setup" })).resolves.toMatchObject(expected);
    expect(deps.persistWorktreePostSetup).toHaveBeenCalledTimes(1);
    expect(deps.createWorktreesAndStartAgents).not.toHaveBeenCalled();
    deps.aiControlAutoAllow.create = false;
    deps.confirmAction.mockImplementationOnce(async () => {
      stored.worktreePostSetup = { command: "changed" };
      return true;
    });
    await expect(run({ op: "workspace", items: [{}] })).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.create" }]);
    expect(deps.createWorktreesAndStartAgents.mock.lastCall).toMatchObject([{ reviewedPostSetup: {
      items: [{ relativePath: "rules" }, { relativePath: ".tmp/cache" }], command: "npm ci", applyAfterReset: false,
    } }]);
  });

  it("查看项目设置共用开关，单独放行修改时不返回原设置，新建时自动应用已保存的命令", async () => {
    const { run, deps, stored } = createControlHarness();
    stored.worktreePostSetup = { command: "npm ci" };
    Object.assign(deps.aiControlAutoAllow, { readSettings: false, manageSetup: true });
    await expect(run({ op: "setup", change: { add: ["cache"] } })).resolves.toEqual({ ok: true, project: "source", state: "saved; not executed" });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    for (const read of [{ op: "setup" }, { op: "build", read: true }, { op: "run", read: true }] as const) {
      await expect(run(read)).resolves.toMatchObject({ ok: false });
      expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.readSettings" }]);
    }
    deps.confirmAction.mockResolvedValueOnce(true);
    await expect(run({ op: "setup" })).resolves.toMatchObject({ items: ["cache"], command: "npm ci" });
    deps.confirmAction.mockClear();
    await expect(run({ op: "workspace", items: [{}] })).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    expect(deps.createWorktreesAndStartAgents.mock.lastCall).toMatchObject([{ reviewedPostSetup: { command: "npm ci" } }]);
  });

  it("读取失败或会话失效时，不能使用旧设置、写入命令或创建工作区", async () => {
    const { run, deps, valid, list } = createControlHarness();
    list.mockResolvedValueOnce({ ok: false, projects: [] });
    await expect(run({ op: "workspace", items: [{}] })).rejects.toThrow("unavailable");
    deps.aiControlAutoAllow.manageSetup = true;
    valid.mockResolvedValue(false);
    await expect(run({ op: "setup", change: { command: "npm ci" } })).rejects.toThrow("Session ended");
    expect(deps.persistWorktreePostSetup).not.toHaveBeenCalled();
    expect(deps.createWorktreesAndStartAgents).not.toHaveBeenCalled();
  });

  it("跨组创建、继续分工和读取回复默认放行，初始任务中的特殊命令仍须确认", async () => {
    const { run, deps, stored } = createControlHarness();
    const action = { op: "session", agent: { task: "检查" } } as const;
    for (const options of [{ dir: "/other" }, { onApproval: "reply" },
      { onComplete: "reply", agent: {} }, { onComplete: "reply", followUp: "继续" }] as const)
      await expect(run({ ...action, ...options })).resolves.toMatchObject({ ok: true });
    const workspace: ControlAction = { op: "workspace", items: [{}] };
    await expect(run(workspace, true)).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    deps.startProviderInstanceInProject.mockClear();
    deps.createWorktreesAndStartAgents.mockClear();
    const command = "!command " + "a".repeat(100);
    await expect(run({ ...action, agent: { task: command } })).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].details).toMatchObject([{ text: command, expanded: true }]);
    stored.worktreePostSetup = { command: "setup" };
    await expect(run({ op: "workspace", items: [{ task: command }] }, true)).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.command" }]);
    expect(deps.startProviderInstanceInProject).not.toHaveBeenCalled();
    expect(deps.createWorktreesAndStartAgents).not.toHaveBeenCalled();
  });

  it("单独询问代审批时标明双方，长消息和后续指令不混入授权说明", async () => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { projects, settings } } });
    const { run, deps } = createControlHarness(language.t.bind(language));
    deps.aiControlAutoAllow.approve = false;
    const text = "任务原文".repeat(300);
    const followUp = "检查下一步";
    deps.tabsByProjectRef.current.other.reverse();
    await run({ op: "send", tabId: "tab2", text, onApproval: "reply", onComplete: "reply", followUp });
    const prompt = deps.confirmAction.mock.calls[0][0];
    expect(prompt.title).toBe("让 codex 替你做决定吗？");
    expect(prompt.message).toContain("claude · #3");
    expect(prompt.details?.[0].text).toContain("other-window #3");
    expect(prompt.message).toContain("由 codex 替你选“允许”或“拒绝”");
    expect(prompt.message).not.toContain("任务原文");
    expect(prompt.message).not.toContain(followUp);
    expect(prompt.details).toMatchObject([{ label: "查看详情", hidePreview: true }]);
    expect(prompt.details?.[0].text).toContain(text);
    expect(prompt.details?.[0].text).toContain(followUp);
    expect(prompt.checks?.[0].label).toContain("所有项目");
    await run({ op: "watch", tabId: "tab2", continuous: true, onApproval: "reply" });
    expect(deps.confirmAction.mock.lastCall?.[0].message).toContain("以后亲自发");
    await run({ op: "session", agent: { provider: "claude", task: "测试" }, onApproval: "reply" });
    expect(deps.confirmAction.mock.lastCall?.[0].message).toContain("新开的 claude 会话");
  });

  it("同时请求回传和代审批时只记住回传，其他权限继续询问，改回手动后重新询问", async () => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { projects, settings } } });
    const { run, deps, update } = createControlHarness(language.t.bind(language));
    deps.aiControlAutoAllow.continuous = false;
    deps.aiControlAutoAllow.approve = false;
    const action = { op: "session", agent: { task: "写个故事" }, onComplete: "reply", continuous: true } as const;
    deps.confirmAction.mockImplementationOnce(async ({ checks }) => {
      expect(checks?.map(c => c.label)).toEqual([expect.stringContaining("持续跟进"), expect.stringContaining("选“允许”或“拒绝”")]);
      checks![0].onConfirm();
      return true;
    });
    await expect(run({ ...action, onApproval: "reply" })).resolves.toMatchObject({ ok: true });
    expect(update).toHaveBeenCalledWith({ aiControlAutoAllow: { continuous: true } });
    await expect(run(action)).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction).toHaveBeenCalledOnce();
    await expect(run({ ...action, onApproval: "reply" })).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.calls[1][0].checks).toHaveLength(1);
    deps.aiControlAutoAllow.continuous = false;
    await expect(run(action)).resolves.toMatchObject({ ok: false });
    expect(update).toHaveBeenCalledOnce();
  });

  it("只同意本次不保存，过期或换目标不记住，设置写入失败仍只允许本次", async () => {
    const { run, deps, update } = createControlHarness();
    deps.aiControlAutoAllow.crossMessage = false;
    const action = { op: "send", tabId: "tab2", text: "帮我看看" } as const;
    deps.confirmAction.mockResolvedValueOnce(true);
    await expect(run(action)).resolves.toMatchObject({ ok: true });
    expect(update).not.toHaveBeenCalled();
    deps.confirmAction.mockImplementationOnce(async ({ checks }) => {
      checks![0].onConfirm();
      deps.ptyByTabRef.current.tab2 = "replacement";
      return true;
    });
    await expect(run(action)).rejects.toThrow("Session ended");
    expect(update).not.toHaveBeenCalled();
    deps.confirmAction.mockImplementationOnce(async ({ checks }) => { checks![0].onConfirm(); return true; });
    update.mockRejectedValueOnce(new Error("unavailable"));
    await expect(run(action)).resolves.toMatchObject({ ok: true });
    expect(deps.showNotice).toHaveBeenCalledWith("settings:controlPermissions.saveError");
    await expect(run(action)).resolves.toMatchObject({ ok: false });
  });

  it("普通操作可以改为手动，跨项目、管理员和批量任务的权限分开判断", async () => {
    const { run, deps } = createControlHarness();
    Object.assign(deps.aiControlAutoAllow, { create: false, local: false, save: false, answer: false, approve: false });
    await expect(run({ op: "session", agent: {} })).resolves.toMatchObject({ ok: false });
    await expect(run({ op: "rename", tabId: "agent", name: "你好" })).resolves.toMatchObject({ ok: false });
    await expect(run({ op: "run", command: "check", save: true })).resolves.toMatchObject({ ok: false });
    expect(deps.persistBuildRunConfig).not.toHaveBeenCalled();
    await expect(run({ op: "send", tabId: "tab2", text: "你好" })).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "send", tabId: "tab2", text: "你好", onApproval: "reply" })).resolves.toMatchObject({ ok: false });
    const workspace = { op: "workspace" as const, items: [{ onQuestion: "reply" as const }, { onQuestion: "reply" as const }] };
    await expect(run(workspace)).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toHaveLength(2);
    Object.assign(deps.aiControlAutoAllow, { create: true, answer: true });
    await expect(run(workspace)).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "session", admin: true, agent: {} })).resolves.toMatchObject({ ok: false });
    deps.aiControlAutoAllow.admin = true;
    await expect(run({ op: "session", admin: true, agent: {} })).resolves.toMatchObject({ ok: true });
  });

  it("回信附带下一步指令不单独询问，读取历史、代审批和管理员会话仍受各自权限控制", async () => {
    const { run, deps } = createControlHarness();
    deps.tabsByProjectRef.current.source.push({ id: "tab1", providerId: "codex", windowId: "main" });
    await expect(run({ op: "rename", tabId: "agent", name: "新名称" })).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "watch", tabId: "tab1", onComplete: "notify" })).resolves.toMatchObject({ ok: true });
    const action = { op: "send", tabId: "tab1", text: "继续", onComplete: "reply" } as const;
    await expect(run(action, true)).resolves.toMatchObject({ ok: true });
    await expect(run({ ...action, onComplete: "none" })).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "latest", tabId: "tab1" })).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    Object.assign(deps.aiControlAutoAllow, { read: false, approve: false });
    await expect(run({ ...action, followUp: "继续" })).resolves.toMatchObject({ ok: true });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    await expect(run({ op: "latest", tabId: "tab1" })).resolves.toMatchObject({ ok: false });
    await expect(run({ ...action, onApproval: "reply" })).resolves.toMatchObject({ ok: false });
    for (const tab of deps.tabsByProjectRef.current.source) {
      Object.assign(tab, { admin: true });
      await expect(run(action)).resolves.toMatchObject({ ok: false });
      Object.assign(tab, { admin: false });
    }
  });

  it("复用和新建共用同一份计划，分支来自所选基底，同组普通任务不弹窗", async () => {
    const { run, deps } = createControlHarness();
    await run({ op: "workspace", base: "child", items: [{ remark: "A", task: "first" }, { reuse: "child", task: "second" }] });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    expect(deps.startProviderInstanceInProject.mock.calls[0]).toMatchObject([{ prompt: "second", project: { id: "child" }, controlId: "request" }]);
    expect(deps.attach).toHaveBeenCalledWith("request", expect.objectContaining({ recipient: "new", tabId: "created", index: 1 }));
    expect(deps.createWorktreesAndStartAgents.mock.calls[0]).toMatchObject([{ repoProject: { id: "child" }, baseBranch: "main", controlQueue: [{ prompt: "first", remark: "A", controlId: "request" }] }]);
  });

  it("目录占用时手动启动显示本地化提示，联动启动只回传给发起方", async () => {
    const language = createInstance();
    await language.use(ICU).init({ lng: "zh", resources: { zh: { common, terminal } } });
    const { deps } = createControlHarness(language.t.bind(language));
    const { openProviderConsoleInProject: _mock, ...rest } = deps;
    const openWSLConsole = vi.fn().mockRejectedValue(new Error("WORKTREE_DIRECTORY_IN_USE"));
    Object.assign(window.host, { pty: { openWSLConsole } });
    const context = {
      ...rest, useCallback: (fn: unknown) => fn, buildConsoleTabNameForEnv: () => "终端", buildProviderLaunchEnv: async () => ({}),
      notifyPtyFallbackIfNeeded: vi.fn(), recordCustomProviderDirIfNeeded: vi.fn(), resolveVisibleProviderEnv: vi.fn(), markProjectUsed: vi.fn(),
      activeProviderIdRef: { current: "codex" }, installGate: { current: null }, providerItemsRef: { current: [] }, allocateTabNumber: async () => 1,
      buildProviderBaseStartupCmdFromItems: () => "codex", buildProviderStartupCmdFromItems: () => "codex", uiLog: vi.fn(),
      canChooseModel: () => false, console: { error: vi.fn() },
    };
    const code = ["terminalOpenError", "openConsoleForProject", "openProviderConsoleInProject"].map(readAppFunction).join("\n");
    const app = new Function(...Object.keys(context), code + "return { openConsoleForProject, openProviderConsoleInProject };")(...Object.values(context));
    const project = deps.projectsRef.current[0];
    await app.openConsoleForProject(project, true);
    expect(deps.showNotice).toHaveBeenCalledWith(expect.stringContaining(common.worktreeDirectoryUse.title));
    const args = { project, providerId: "codex", envOverride: { terminal: "pwsh" }, controlId: "request", authorized: async () => true };
    await expect(app.openProviderConsoleInProject(args)).resolves.toEqual({ ok: false, error: common.worktreeDirectoryUse.title });
    openWSLConsole.mockRejectedValueOnce(new Error("other failure"));
    await expect(app.openProviderConsoleInProject(args)).resolves.toEqual({ ok: false, error: "other failure" });
    expect(deps.showNotice).toHaveBeenCalledOnce();
  });

  it("同仓库并发创建只向联动发起人报错，手动创建仍提示失败", async () => {
    const { deps, run } = createControlHarness();
    const { createWorktreesAndStartAgents, ...rest } = deps;
    const scope = {
      ...rest, useCallback: (fn: unknown) => fn, gitWorktreeCopyRulesOnCreate: [], worktreeCreateRunningTaskIdByScopeIdRef: { current: {} },
      setWorktreeCreateProgress: vi.fn(), setWorktreeCreateDialog: vi.fn(), attachDirChildToParent: vi.fn(),
      resetWorktreeCreateTransientRecord: vi.fn(), setActiveTab: vi.fn(),
    };
    const code = readAppFunction("createWorktreesAndStartAgents") + "return createWorktreesAndStartAgents;";
    const create = new Function(...Object.keys(scope), code)(...Object.values(scope));
    createWorktreesAndStartAgents.mockImplementation(create);
    const createTaskStart = vi.fn().mockResolvedValue({ ok: true, taskId: "existing", reused: true });
    Object.assign(window.host.gitWorktree!, { createTaskStart });
    await expect(run({ op: "workspace", items: [{}] })).resolves.toMatchObject({ ok: false, error: "projects:worktreeCreateBusy" });
    createTaskStart.mockResolvedValueOnce({ ok: false, error: "cannot start" });
    await expect(run({ op: "workspace", items: [{}] })).resolves.toMatchObject({ ok: false, error: "cannot start" });
    expect(deps.showNotice).not.toHaveBeenCalled();
    expect(scope.setWorktreeCreateDialog).not.toHaveBeenCalled();
    expect(scope.setWorktreeCreateProgress).not.toHaveBeenCalled();
    await create({ repoProject: deps.projectsRef.current[0], baseBranch: "main", instances: [{ providerId: "codex", count: 1 }] });
    expect(deps.showNotice).toHaveBeenCalledOnce();
    expect(scope.setWorktreeCreateDialog).toHaveBeenCalledOnce();
  });

  it("按需模式下联动新建 WSL 工作树后，无需选中即可复用、管理并接续编号", async () => {
    const { run, deps, add } = createControlHarness();
    const root = "//wsl.localhost/ExampleLinux/repo";
    const projects = deps.projectsRef.current;
    projects[0].winPath = root;
    let gitInfoByProjectId: Record<string, GitDirInfo> = {};
    deps.listManagedWorktreeChildIds.mockImplementation(() => listManagedWorktreeChildIds({
      projectId: "source", projects: projects as Project[], store: deps.dirTreeStoreRef.current as DirTreeStore, gitInfoByProjectId,
    }));
    // 模拟跨进程调用，确保创建回执不会抢在 Git 状态之前返回。
    const statusBatch = vi.fn(async ([dir]: string[]) => {
      await new Promise(resolve => setTimeout(resolve, 0));
      return { ok: true, items: [{ dir, isWorktree: true, mainWorktree: root }] };
    });
    Object.assign(window.host.gitWorktree!, {
      statusBatch, createTaskStart: async () => ({ ok: true, taskId: "task" }),
      createTaskGet: async () => ({ ok: true, task: { status: "success", worktreeStates: [
        { key: "new", status: "success", providerId: "codex", worktreePath: root + "-" + (add.mock.calls.length + 1) },
      ] } }),
    });
    add.mockImplementation(async ({ winPath }) => ({ ok: true, project: { id: "new" + add.mock.calls.length, winPath } }));
    const { createWorktreesAndStartAgents, loadGitInfoBatch: _replaced, ...rest } = deps;
    const scope = {
      ...rest, isWslSharePath, includeWslHistory: false, useCallback: (fn: unknown) => fn, gitWorktreeCopyRulesOnCreate: [],
      worktreeCreateRunningTaskIdByScopeIdRef: { current: {} }, setWorktreeCreateProgress: vi.fn(), setWorktreeCreateDialog: vi.fn(),
      attachDirChildToParent: vi.fn(), resetWorktreeCreateTransientRecord: vi.fn(), setActiveTab: vi.fn(),
      setGitInfoByProjectId: (update: (prev: typeof gitInfoByProjectId) => typeof gitInfoByProjectId) => { gitInfoByProjectId = update(gitInfoByProjectId); },
    };
    const code = ["withDirLabel", "normalizeWorktreeRemarkBaseName", "parseWorktreeRemarkIndex", "resolveNextWorktreeRemarkIndex",
      "loadGitInfoBatch", "createWorktreesAndStartAgents"].map(readAppFunction).join("\n");
    createWorktreesAndStartAgents.mockImplementation(new Function(...Object.keys(scope), code + "return createWorktreesAndStartAgents;")(...Object.values(scope)));
    for (const n of [1, 2]) {
      await expect(run({ op: "workspace", items: [{}], remarkBase: "task" })).resolves.toMatchObject({ ok: true });
      // 刻意让项目列表晚于创建回执更新，确保探测不依赖刚写入的项目编号。
      projects.push(deps.upsertProjectInList.mock.lastCall![0]);
      expect(deps.dirTreeStoreRef.current.labelById["new" + n]).toBe(n + ".task");
      await expect(run({ op: "workspace", items: [{ reuse: "new" + n }] })).resolves.toMatchObject({ ok: true });
      for (const op of ["merge", "reset", "delete"] as const)
        await expect(run({ op, target: "new" + n })).resolves.toMatchObject({ ok: true });
    }
    expect(statusBatch.mock.calls).toEqual([[[root + "-1"]], [[root + "-2"]]]);
  });

  it("联动在未读取的 WSL 项目启动会话后补读状态，已读取或启动失败时跳过", async () => {
    const { run, deps } = createControlHarness();
    const other = deps.projectsRef.current[2];
    other.winPath = "//wsl.localhost/ExampleLinux/repo";
    const action = { op: "session", dir: "other", agent: {} } as const;
    deps.startProviderInstanceInProject.mockResolvedValueOnce({ ok: false, tabId: "" });
    await run(action);
    expect(deps.probeGitInfoForProject).not.toHaveBeenCalled();
    await expect(run(action)).resolves.toMatchObject({ ok: true });
    expect(deps.probeGitInfoForProject.mock.calls).toEqual([[other]]);
    deps.gitInfoByProjectId.other = { isDirectory: true } as GitDirInfo;
    await run(action);
    await run({ op: "session", agent: {} });
    expect(deps.probeGitInfoForProject).toHaveBeenCalledOnce();
  });

  it("删除未读取的 WSL 工作树时，沿用同仓库记住的重置选项", async () => {
    const root = "//wsl.localhost/ExampleLinux/repo", child = { id: "child", winPath: root + "-1" };
    const toDirKeyForCache = (dir: string) => dir;
    saveWorktreeDeletePrefs(root, { preferResetToMain: true });
    const setWorktreeDeleteDialog = vi.fn();
    const probeGitInfoForProject = vi.fn(async () => ({ isDirectory: true, mainWorktree: root }));
    const deps = {
      useCallback: (fn: unknown) => fn, gitInfoByProjectId: {}, isWslSharePath, probeGitInfoForProject, toDirKeyForCache,
      loadWorktreeDeletePrefs, saveWorktreeDeletePrefs, setWorktreeDeleteDialog, loadWorktreeDeleteBranches: vi.fn(),
      confirmWorktreeDeleteAndResetByTerminalAgents: async () => true, t: (key: string) => key,
      worktreeRecycleRunningTaskIdByProjectIdRef: { current: {} }, worktreeDeleteInFlightByProjectIdRef: { current: {} },
    };
    const code = readAppFunction("resolveWorktreeDeletePrefsKey") + readAppFunction("openWorktreeDeleteDialog");
    const open = new Function(...Object.keys(deps), code + "\nreturn openWorktreeDeleteDialog;")(...Object.values(deps));
    await expect(open(child, false)).resolves.toBe(true);
    expect(setWorktreeDeleteDialog).toHaveBeenCalledWith(expect.objectContaining({ prefsKey: root, action: "reset" }));
    await open(child, false, "delete", undefined, { source: "agent" });
    expect(setWorktreeDeleteDialog).toHaveBeenLastCalledWith(expect.objectContaining({ action: "delete", controlSource: "agent" }));
    expect(loadWorktreeDeletePrefs(root)?.preferResetToMain).toBe(true);
    expect(loadWorktreeDeletePrefs(child.winPath)).toBeNull();
  });

  it("关闭不单独审批，运行中、草稿、附件和定时消息仍由目标窗口确认", async () => {
    const { run, deps } = createControlHarness();
    deps.tabsByProjectRef.current.source.push({ id: "tab1", providerId: "codex", windowId: "main" });
    const local = { op: "close", tabId: "tab1" } as const;
    await expect(run(local)).resolves.toMatchObject({ ok: true, recipient: "second" });
    const close = { op: "close", tabId: "tab2" } as const;
    await expect(run(close)).resolves.toMatchObject({ ok: true, recipient: "third" });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    deps.aiControlAutoAllow.local = false;
    await expect(run(local)).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.local" }]);
    deps.aiControlAutoAllow.crossMessage = false;
    await expect(run(close)).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.crossMessage" }]);
    deps.aiControlAutoAllow.crossMessage = true;
    Object.assign(deps.tabsByProjectRef.current.other[2], { admin: true });
    await expect(run(close)).resolves.toMatchObject({ ok: false });
    expect(deps.confirmAction.mock.lastCall?.[0].checks).toMatchObject([{ label: "settings:controlPermissions.items.admin" }]);

    const checkInput = new Function("inputValuesByTabRef", "scheduledMessageTasks", readAppFunction("hasPendingPromptInputForTab") + "\nreturn hasPendingPromptInputForTab;");
    for (const reason of ["working", "draft", "chips", "scheduled"]) {
      deps.agentTurnTimerByTabRef.current.agent = { status: reason === "working" ? "working" : "done" };
      const current = { draftByTab: { agent: reason === "draft" ? "未发送" : "" }, chipsByTab: { agent: reason === "chips" ? [{}] : [] } };
      deps.hasPendingPromptInputForTab.mockImplementation(checkInput({ current }, reason === "scheduled" ? [{ tabId: "agent" }] : []));
      await expect(run({ op: "editTab", tabId: "agent" })).resolves.toMatchObject({ state: "awaiting user review" });
    }
    expect(deps.setCloseWorkingTabConfirm).toHaveBeenCalledTimes(4);
    expect(deps.closeTab).not.toHaveBeenCalled();
  });

  it("持续授权只复用当前目标，改名、关闭由持有真实终端的窗口执行", async () => {
    const { run, deps } = createControlHarness();
    deps.aiControlAutoAllow.crossMessage = false;
    await expect(run({ op: "send", tabId: "tab2", text: "核对" }, false, ["tab2"])).resolves.toMatchObject({ reusedConsent: true });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    await expect(run({ op: "latest", tabId: "tab1" }, false, ["tab2"])).resolves.toMatchObject({ ok: false });
    deps.confirmAction.mockResolvedValue(true);
    await expect(run({ op: "rename", tabId: "tab2", name: "校对" })).resolves.toMatchObject({ recipient: "third" });
    expect(deps.renameTab).not.toHaveBeenCalled();
    await run({ op: "editTab", tabId: "agent", name: "校对" });
    expect(deps.renameTab).toHaveBeenCalledWith("source", "agent", "校对");
    await expect(run({ op: "editTab", tabId: "tab2" })).rejects.toThrow("Tab moved");
    deps.editingTabIdRef.current = "agent";
    await expect(run({ op: "editTab", tabId: "agent" })).rejects.toThrow("edited");
    deps.editingTabIdRef.current = null;
    deps.hasPendingPromptInputForTab.mockReturnValue(true);
    await expect(run({ op: "editTab", tabId: "agent" })).resolves.toMatchObject({ state: "awaiting user review" });
    expect(deps.setCloseWorkingTabConfirm).toHaveBeenCalledWith(expect.objectContaining({ tabId: "agent", ptyId: "pty", projectId: "source", hasPromptInput: true }));
    expect(deps.closeTab).not.toHaveBeenCalled();
    deps.hasPendingPromptInputForTab.mockReturnValue(false);
    await expect(run({ op: "editTab", tabId: "agent" })).resolves.toMatchObject({ state: "closed" });
    expect(deps.closeTab).toHaveBeenCalledWith("agent", "source");
  });

  it("复用项按原序号订阅，新建项保留自己的订阅，确认前不得建立", async () => {
    const { run, deps } = createControlHarness();
    deps.aiControlAutoAllow.answer = false;
    const attach = vi.fn(async () => ({ ok: true }));
    (window as any).host.aiControl.attach = attach;
    const action = { op: "workspace", items: [{ onQuestion: "reply" }, { reuse: "child", onComplete: "notify", continuous: true }] } as const;
    await run({ ...action, items: [...action.items] });
    expect(attach).not.toHaveBeenCalled();
    deps.confirmAction.mockResolvedValue(true);
    const result = await run({ ...action, items: [...action.items] });
    expect(result.reused[0]).toMatchObject({ item: 2, subscription: { ok: true } });
    expect(attach).toHaveBeenCalledWith("request", expect.objectContaining({ index: 1, recipient: "new", tabId: "created" }));
    expect(deps.createWorktreesAndStartAgents.mock.calls[0]).toMatchObject([{ controlQueue: [{ index: 0, attach: expect.any(Function) }] }]);
  });

  it("手动保存后联动立即读到，联动保存后点击执行使用最新命令，读取失败不执行", async () => {
    const { deps } = createControlHarness();
    const { persistBuildRunConfig, resolveEffectiveBuildRunCommand, ...rest } = deps;
    const config = { build: createEmptyBuildRunCommandConfig() };
    const exec = vi.fn(async () => ({ ok: true }));
    const get = vi.fn(async () => ({ ok: true, cfg: structuredClone(config) }));
    (window as any).host.buildRun = { exec, get, set: async (_dir: string, cfg: typeof config) => {
      config.build = cfg.build;
      return { ok: true };
    } };
    const context = { ...rest, dirTreeStore: { parentById: {} }, useCallback: (fn: unknown) => fn,
      showBuildRunNotice: vi.fn(), readBuildRunCommand, createEmptyBuildRunCommandConfig, hasBuildRunCommand };
    const callbacks = ["persistBuildRunConfig", "resolveEffectiveBuildRunCommand", "triggerBuildRun", "saveBuildRunDialog"].map(readAppFunction).join("\n");
    const app = new Function(...Object.keys(context), callbacks + controlSource + "\nreturn { triggerBuildRun, saveBuildRunDialog, applyControl };")(...Object.values(context));
    const project = deps.projectsRef.current[0];
    await app.triggerBuildRun(project, "build", true);
    Object.assign(deps.buildRunDialog, deps.setBuildRunDialog.mock.calls[0][0], { draft: { commandText: "from dialog" } });
    await app.saveBuildRunDialog();
    const offer = { id: "request", ptyId: "pty" };
    const read = await app.applyControl(offer, { action: { op: "build", read: true } });
    expect(read.config.command).toBe("from dialog");
    await app.applyControl(offer, { action: { op: "build", cmd: "node", args: ["demo.js"], save: true } });
    expect(exec).not.toHaveBeenCalled();
    await app.triggerBuildRun(project, "build");
    expect(exec).toHaveBeenCalledWith(expect.objectContaining({ command: expect.objectContaining({ mode: "advanced", cmd: "node", args: ["demo.js"] }) }));
    get.mockRejectedValueOnce(new Error("unavailable"));
    await app.triggerBuildRun(project, "build");
    expect(exec).toHaveBeenCalledTimes(1);
    expect(context.showBuildRunNotice).toHaveBeenCalledWith("build", "projects:buildRunLoadFailed");
  });

  it("直接保存仅写目标工作区指定命令，不执行或打开弹窗，持久化失败返回失败", async () => {
    const { run, deps } = createControlHarness();
    const action = { op: "build", target: "child", command: "npm run build", cwd: "src", save: true } as const;
    await expect(run(action)).resolves.toMatchObject({ ok: true, project: "child" });
    expect(deps.persistBuildRunConfig).toHaveBeenCalledWith("child", "build", expect.objectContaining({ commandText: action.command, mode: "simple", cwd: action.cwd }), null);
    expect(deps.setBuildRunDialog).not.toHaveBeenCalled();
    deps.persistBuildRunConfig.mockRejectedValue(new Error("Save failed"));
    await expect(run({ ...action, op: "run" })).rejects.toThrow("Save failed");
  });

  it("查看命令单独授权，遵循刚广播的权限并隐藏环境变量值", async () => {
    const { run, deps } = createControlHarness();
    const read = { op: "build", read: true, target: "child" } as const;
    await expect(run({ ...read, op: "run" })).resolves.toMatchObject({ ok: true, config: { envKeys: ["EXAMPLE"] } });
    expect(deps.confirmAction).not.toHaveBeenCalled();
    deps.resolveEffectiveBuildRunCommand.mockClear();
    deps.aiControlAutoAllow.readSettings = false;
    await expect(run(read)).resolves.toMatchObject({ ok: false });
    expect(deps.resolveEffectiveBuildRunCommand).not.toHaveBeenCalled();
    deps.liveControlPermissions.current = { readSettings: true, save: false };
    const result = await run(read);
    expect(result).toMatchObject({ inherited: true, config: { command: "previous", envKeys: ["EXAMPLE"] } });
    expect(JSON.stringify(result)).not.toContain("hidden-value");
    const inherit = { op: "build", target: "child", inherit: true, save: true } as const;
    await expect(run(inherit)).resolves.toMatchObject({ ok: false });
    expect(deps.persistBuildRunConfig).not.toHaveBeenCalled();
    deps.liveControlPermissions.current = { save: true };
    await expect(run(inherit)).resolves.toMatchObject({ ok: true });
    expect(deps.persistBuildRunConfig).toHaveBeenCalledWith("child", "build", null, null);
    await expect(run({ ...inherit, target: "source" })).rejects.toThrow("child");
    await expect(run({ ...read, target: "other" })).rejects.toThrow("Unknown project");
  });

  it("仅填写当前节点的命令草稿，删除、重置和合并只打开原有确认框", async () => {
    const { run, deps } = createControlHarness();
    await run({ op: "run", command: "npm start", target: "child" });
    expect(deps.setBuildRunDialog.mock.calls[0][0]({})).toMatchObject({ projectId: "child", saveScope: "self", draft: { commandText: "npm start" } });
    await expect(run({ op: "delete", target: "source" })).rejects.toThrow();
    for (const op of ["merge", "delete", "reset"] as const)
      await expect(run({ op, target: "child" })).resolves.toMatchObject({ ok: true, state: expect.stringContaining("Review pending") });
    expect(deps.openWorktreeDeleteDialog).toHaveBeenCalledTimes(2);
    expect(deps.openWorktreeRecycleDialog).toHaveBeenCalledOnce();
  });

  it("未授权的删除交给用户确认，里面有终端时也不让 AI 等待", async () => {
    const { run, deps, remove } = createControlHarness();
    deps.openWorktreeDeleteDialog.mockImplementation(() => new Promise(resolve => { deps.worktreeBlockedDialogResolverRef.current = { projectId: "child", resolve }; }));
    await expect(run({ op: "delete", target: "child", force: true })).resolves.toMatchObject({ ok: true, state: expect.stringContaining("Review pending") });
    expect(deps.openWorktreeDeleteDialog).toHaveBeenCalledWith(deps.projectsRef.current[1], false, "delete", undefined, expect.objectContaining({ source: expect.stringContaining("source"), valid: expect.any(Function) }));
    expect(remove).not.toHaveBeenCalled();
    await expect(run({ op: "status" })).resolves.toMatchObject({ ok: true });
    await expect(run({ op: "delete", target: "child" })).rejects.toThrow("current dialog");
    await expect(run({ op: "merge", target: "child" })).rejects.toThrow("current dialog");
    deps.aiControlAutoAllow.remove = true;
    await expect(run({ op: "delete", target: "child" })).resolves.toMatchObject({ ok: false, error: "Worktree in use" });
    expect(remove).not.toHaveBeenCalled();
    deps.listManagedWorktreeChildIds.mockReturnValue(["child", "other"]);
    await expect(run({ op: "merge", target: "other" })).resolves.toMatchObject({ ok: true });
  });

  it("未授权也不能向用户申请删除自身工作区或同一路径的别名", async () => {
    const { run, deps, remove } = createControlHarness();
    deps.listManagedWorktreeChildIds.mockReturnValue(["source", "child"]);
    deps.projectsRef.current[1].winPath = "source/";
    for (const target of ["source", "child"])
      await expect(run({ op: "delete", target })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("runs there") });
    expect(deps.openWorktreeDeleteDialog).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("已授权的删除不弹窗，会丢内容时先回报，再按强制权限处理", async () => {
    const { run, deps, remove } = createControlHarness();
    deps.aiControlAutoAllow.remove = true;
    deps.worktreeDeleteDialog.open = true;
    await expect(run({ op: "delete", target: "child" })).resolves.toEqual({ ok: true, state: "deleted", removedPath: "child" });
    expect(remove).toHaveBeenLastCalledWith(expect.objectContaining({ worktreePath: "child", forceRemoveWorktree: false, forceDeleteBranch: false }));
    deps.worktreeDeleteDialog.open = false;
    const loss = { ok: false, needsForceRemoveWorktree: true, needsForceDeleteBranch: false, worktreeIdentity: "dirty" };
    remove.mockResolvedValueOnce(loss);
    await expect(run({ op: "delete", target: "child" })).resolves.toMatchObject({ state: expect.stringContaining("Review pending") });
    expect(deps.openWorktreeDeleteDialog).toHaveBeenLastCalledWith(expect.anything(), false, "delete", undefined, expect.objectContaining({ uncommitted: true }));
    await run({ op: "delete", target: "child", force: true });
    expect(deps.openWorktreeDeleteDialog).toHaveBeenCalledTimes(2);
    Object.assign(deps.aiControlAutoAllow, { remove: false, forceRemove: true });
    remove.mockClear().mockResolvedValueOnce(loss).mockResolvedValueOnce(loss).mockResolvedValueOnce(loss).mockResolvedValueOnce(loss);
    const force = { op: "delete", target: "child", force: true } as const;
    await expect(run({ op: "delete", target: "child" })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("force"), uncommitted: true });
    await expect(run(force)).resolves.toMatchObject({ ok: false, uncommitted: true });
    await expect(run(force, false, undefined, "stale")).resolves.toMatchObject({ ok: false, uncommitted: true });
    expect(remove.mock.calls.every(([req]) => req.checkOnly)).toBe(true);
    await expect(run(force, false, undefined, "dirty")).resolves.toEqual({ ok: true, state: "deleted", removedPath: "child" });
    expect(remove).toHaveBeenLastCalledWith(expect.objectContaining({ forceRemoveWorktree: true, forceDeleteBranch: false, worktreeIdentity: "dirty" }));
    deps.listManagedWorktreeChildIds.mockReturnValue(["source"]);
    await expect(run({ op: "delete", target: "source" })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("runs there") });
    expect(deps.openWorktreeDeleteDialog).toHaveBeenCalledTimes(2);
  });

  it("确认能删后才收掉空闲会话，任务、草稿、普通终端和无权关闭的会话都原样保留", async () => {
    const { run, deps, remove, sessionInfo, inspectDirectoryUse } = createControlHarness();
    deps.aiControlAutoAllow.forceRemove = true;
    const child = { id: "idle", providerId: "codex", windowId: "main" };
    Object.assign(deps.tabsByProjectRef.current, { child: [child] });
    Object.assign(deps.ptyByTabRef.current, { idle: "idle-pty" });
    const action = { op: "delete", target: "child" } as const;
    /** 占用中的工作区不检查、不关闭，也不弹窗。 */
    const kept = async () => {
      await expect(run(action)).resolves.toMatchObject({ ok: false, error: expect.stringContaining("in use") });
      expect(remove).not.toHaveBeenCalled();
    };
    deps.agentTurnTimerByTabRef.current.idle = { status: "working" };
    await kept();
    delete deps.agentTurnTimerByTabRef.current.idle;
    deps.codexProgramByTabRef.current.idle = { state: "blocked" };
    await kept();
    delete deps.codexProgramByTabRef.current.idle;
    deps.hasPendingPromptInputForTab.mockReturnValueOnce(true);
    await kept();
    sessionInfo.mockResolvedValueOnce(undefined);
    await kept();
    sessionInfo.mockResolvedValueOnce({ input: "codex-menu", interrupt: true, busy: true });
    await kept();
    sessionInfo.mockResolvedValueOnce({ input: "codex-menu", interrupt: true, startedAt: 10 });
    await kept();
    deps.tm.readTerminalCursorTextSnapshot.mockReturnValueOnce({ lines: ["──────", "› draft"], cursorAbsY: 1, startAbsY: 0 });
    await kept();
    deps.pendingCommandSendByTabRef.current.set("idle", null);
    await kept();
    deps.pendingCommandSendByTabRef.current.clear();
    deps.waitingToSend.current.add("idle-pty");
    await kept();
    deps.waitingToSend.current.clear();
    child.providerId = "terminal";
    await kept();
    child.providerId = "codex";
    child.windowId = "other-window";
    await kept();
    child.windowId = "main";
    deps.aiControlAutoAllow.crossMessage = false;
    await kept();
    deps.aiControlAutoAllow.crossMessage = true;

    remove.mockResolvedValueOnce({ ok: false, needsForceDeleteBranch: true });
    await expect(run(action)).resolves.toMatchObject({ ok: false, unmerged: true });
    expect(remove).toHaveBeenLastCalledWith(expect.objectContaining({ checkOnly: true }));
    expect(deps.closeTab).not.toHaveBeenCalled();
    inspectDirectoryUse.mockResolvedValueOnce({ inUse: true, processes: [{ terminalId: "idle-pty" }, { parentTerminalId: "idle-pty" }] });
    deps.closeTab.mockImplementation(() => Object.assign(deps.tabsByProjectRef.current, { child: [] }));
    remove.mockResolvedValueOnce({ ok: true, worktreeIdentity: "checked" }).mockResolvedValueOnce({ ok: false, error: "WORKTREE_DIRECTORY_IN_USE" });
    await expect(run(action)).resolves.toEqual({ ok: true, state: "deleted", removedPath: "child" });
    expect(deps.closeTab.mock.calls).toEqual([["idle", "child"]]);
    expect(deps.setCloseWorkingTabConfirm).not.toHaveBeenCalled();
    expect(deps.openWorktreeDeleteDialog).not.toHaveBeenCalled();
    expect(deps.setWorktreeDeleteInFlight).toHaveBeenLastCalledWith("child", false);
  });

  it("只收掉本窗口已确认退出且无草稿的内置引擎标签，重连中或外部占用时仍跳过", async () => {
    const { run, deps, remove, sessionInfo, inspectDirectoryUse } = createControlHarness();
    deps.aiControlAutoAllow.remove = true;
    const tab = { id: "ended", providerId: "codex", windowId: "main" };
    const child = [tab];
    Object.assign(deps.tabsByProjectRef.current, { child });
    const action = { op: "delete", target: "child" } as const;
    /** 未确认退出、无权关闭或仍有未发送内容时都要保留标签。 */
    const kept = async () => {
      await expect(run(action)).resolves.toMatchObject({ ok: false, error: "Worktree in use" });
      expect(deps.closeTab).not.toHaveBeenCalled();
    };
    await kept();
    deps.ptyAliveRef.current.ended = true;
    await kept();
    deps.ptyAliveRef.current.ended = false;
    deps.hasPendingPromptInputForTab.mockReturnValueOnce(true);
    await kept();
    tab.windowId = "other";
    await kept();
    tab.windowId = "main";
    tab.providerId = "terminal";
    await kept();
    tab.providerId = "codex";
    deps.aiControlAutoAllow.crossMessage = false;
    await kept();
    deps.aiControlAutoAllow.crossMessage = true;
    expect(remove).not.toHaveBeenCalled();
    inspectDirectoryUse.mockResolvedValueOnce({ inUse: true, processes: [{}] });
    await kept();
    inspectDirectoryUse.mockImplementationOnce(async () => {
      deps.pendingResumeRequestKeysRef.current.add("recover:ended");
      return null;
    });
    await kept();
    deps.pendingResumeRequestKeysRef.current.clear();
    expect(remove.mock.calls.every(([request]) => request.checkOnly)).toBe(true);
    deps.closeTab.mockImplementation(() => { child.length = 0; });
    await expect(run(action)).resolves.toMatchObject({ ok: true, state: "deleted" });
    expect(sessionInfo).not.toHaveBeenCalled();
    expect(deps.closeTab.mock.calls).toEqual([["ended", "child"]]);
  });

  it.each(["新增会话", "移窗", "换绑", "新增草稿", "外部占用", "关闭权限撤销", "删除权限撤销", "请求失效", "预检中断"])("预检期间%s，不关会话、不执行删除并释放占用", async change => {
    const { run, deps, remove, valid, inspectDirectoryUse } = createControlHarness();
    deps.aiControlAutoAllow.remove = true;
    const idle = { id: "idle", providerId: "codex", windowId: "main" };
    const child = [idle];
    Object.assign(deps.tabsByProjectRef.current, { child });
    Object.assign(deps.ptyByTabRef.current, { idle: "idle-pty" });
    remove.mockImplementationOnce(async () => {
      if (change === "新增会话") child.push({ ...idle, id: "new" });
      if (change === "移窗") idle.windowId = "other";
      if (change === "换绑") Object.assign(deps.ptyByTabRef.current, { idle: "another" });
      if (change === "新增草稿") deps.hasPendingPromptInputForTab.mockReturnValue(true);
      if (change === "外部占用") inspectDirectoryUse.mockResolvedValue({ inUse: true, processes: [{ terminalId: "idle-pty" }, {}] });
      if (change === "关闭权限撤销") deps.liveControlPermissions.current = { remove: true, crossMessage: false };
      if (change === "删除权限撤销") deps.liveControlPermissions.current = { remove: false, crossMessage: true };
      if (change === "请求失效") valid.mockResolvedValue(false);
      if (change === "预检中断") throw new Error("lost");
      return { ok: true, worktreeIdentity: "checked" };
    });
    await expect(run({ op: "delete", target: "child" })).resolves.toMatchObject({ ok: false });
    expect(remove).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ checkOnly: true }));
    expect(deps.closeTab).not.toHaveBeenCalled();
    expect(deps.setWorktreeDeleteInFlight).toHaveBeenLastCalledWith("child", false);
  });

  it.each([
    ["一直被外部程序占用", async () => ({ ok: false, error: "WORKTREE_DIRECTORY_IN_USE" }), "in use"],
    ["Git 报错", async () => ({ ok: false, error: "fatal: locked" }), "fatal: locked"],
    ["无法读取登记", async () => ({ ok: false, outcomeUnknown: true, error: "unavailable" }), "unavailable"],
    ["调用中断", async () => { throw new Error("lost"); }, "lost"],
  ])("收掉会话后%s，回执说明实情，下次仍能删除", async (_name, fail, reason) => {
    vi.useFakeTimers();
    try {
      const { run, deps, remove } = createControlHarness();
      deps.aiControlAutoAllow.remove = true;
      const tabs: Record<string, unknown[]> = Object.assign(deps.tabsByProjectRef.current, { child: [{ id: "idle", providerId: "codex", windowId: "main" }] });
      Object.assign(deps.ptyByTabRef.current, { idle: "idle-pty" });
      deps.closeTab.mockImplementation(() => { tabs.child = []; });
      remove.mockImplementation(async request => request.checkOnly ? { ok: true, worktreeIdentity: "checked" } : fail());
      const action = { op: "delete", target: "child" } as const;
      const result = run(action);
      await vi.runAllTimersAsync();
      await expect(result).resolves.toEqual({ ok: false, error: expect.stringContaining(reason), closedSessions: 1,
        ...((_name === "调用中断" || _name === "无法读取登记") && { state: "unknown" }) });
      expect(deps.setWorktreeDeleteInFlight).toHaveBeenLastCalledWith("child", false);
      expect(deps.loadGitInfoBatch).toHaveBeenCalled();
      remove.mockImplementation(async request => request.checkOnly ? { ok: true, worktreeIdentity: "checked" } : { ok: true, removedWorktree: true });
      await expect(run(action)).resolves.toEqual({ ok: true, state: "deleted", removedPath: "child" });
      expect(deps.closeTab).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("工作区已移除但留下目录或分支时，仍算删除成功并说明残留", async () => {
    const { run, deps, remove } = createControlHarness();
    deps.aiControlAutoAllow.remove = true;
    remove.mockResolvedValueOnce({ ok: true, worktreeIdentity: "checked" }).mockResolvedValueOnce({ ok: false, removedWorktree: true, cleanupWarning: {}, error: "branch busy" });
    await expect(run({ op: "delete", target: "child" })).resolves.toEqual({ ok: true, state: "deleted", removedPath: "child", leftover: "child", branchError: "branch busy" });
    remove.mockResolvedValueOnce({ ok: true, worktreeIdentity: "missing" }).mockResolvedValueOnce({ ok: true, removedWorktree: true, missingDirectory: true, removedBranch: false });
    await expect(run({ op: "delete", target: "child" })).resolves.toEqual({ ok: true, state: "deleted", removedPath: "child", missingDirectory: true, removedBranch: false });
  });

  it("删除弹窗仅给 AI 显示来源和未授权项，切到重置清除勾选", () => {
    const { deps } = createControlHarness();
    const dialog = { projectId: "child", action: "delete", branches: [], controlSource: "", rememberControl: false, needsForceRemoveWorktree: false };
    const context = { ...deps, React: { createElement }, Button: "button", GitBranch: "i", ChevronDown: "i", TriangleAlert: "i",
      closeWorktreeDeleteDialog: vi.fn(), worktreeDeleteDialog: dialog,
      setWorktreeDeleteDialog: (update: (prev: typeof dialog) => typeof dialog) => Object.assign(dialog, update(dialog)) };
    const body = new Function(...Object.keys(context), readAppFunction("renderDeleteBody") + "return renderDeleteBody;")(...Object.values(context));
    const container = document.createElement("div");
    const root = createRoot(container);
    /** 重新渲染生产弹窗，按显示顺序取得复选框。 */
    const render = () => {
      act(() => root.render(body()));
      return container.querySelectorAll("input");
    };
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    try {
      expect(render()).toHaveLength(1);
      expect(container.textContent).toMatch(/^projects:worktreePath/);
      dialog.controlSource = "Agent";
      expect(render()).toHaveLength(2);
      expect(container.textContent).toMatch(/^Agentprojects:worktreePath.*aiControlAlwaysDelete/);
      deps.aiControlAutoAllow.remove = true;
      expect(render()).toHaveLength(1);
      dialog.needsForceRemoveWorktree = true;
      const [reset, remember] = render();
      expect(container.textContent).toContain("aiControlAlwaysForceDelete");
      act(() => remember.click());
      expect(dialog.rememberControl).toBe(true);
      deps.aiControlAutoAllow.forceRemove = true;
      expect(render()).toHaveLength(1);
      deps.aiControlAutoAllow.remove = deps.aiControlAutoAllow.forceRemove = false;
      act(() => reset.click());
      expect(dialog).toMatchObject({ action: "reset", rememberControl: false });
      expect(render()).toHaveLength(1);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it.each([[undefined, "remove"], [{ forceDeleteBranch: true }, "forceRemove"]])("AI 发起的删除只记住当前这一步的授权（%o）", async (options, key) => {
    const { deps, remove } = createControlHarness();
    const rememberControl = vi.fn();
    const dialog = { open: true, projectId: "child", action: "delete", controlSource: "source", rememberControl: true };
    const context = { ...deps, useCallback: (fn: unknown) => fn, rememberControl, setWorktreeDeleteDialog: vi.fn(), showGitActionErrorDialog: vi.fn(), worktreeDeleteDialog: dialog };
    /** 按当前弹窗状态执行真实的提交函数。 */
    const submit = () => new Function(...Object.keys(context), readAppFunction("submitWorktreeDelete") + "\nreturn submitWorktreeDelete;")(...Object.values(context))(options);
    await submit();
    expect(rememberControl.mock.calls).toEqual([[{ [key]: true }]]);
    dialog.rememberControl = false;
    await submit();
    Object.assign(dialog, { rememberControl: true, controlSource: undefined });
    await submit();
    expect(rememberControl).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledTimes(3);
  });
});

/** 为真实发送入口提供独立状态与宿主桩，观察草稿、计时和兜底写入。 */
function createSendHarness(send: (tabId: string, text: string, options: { onSubmitted: (at: number) => void }) => Promise<boolean>, sendMode = "write_and_enter") {
  const history = createPathChipsHistory();
  const draftByTab = { example: "待发送正文" };
  const chipsByTab = { example: [] as { winPath: string; type?: string }[] };
  let drafts = draftByTab;
  let chips = chipsByTab;
  const pendingCommandSendByTabRef = { current: new Map<string, { result?: "submitted" | "partial" } | null>() };
  const write = vi.fn();
  (window as any).host = { pty: { write } };
  const activeTab = { id: "example", providerId: "codex", windowId: "main" };
  const deps = {
    activeTab, tabs: [activeTab],
    setHeldReplies: vi.fn(),
    Recovery: undefined,
    sendRecovery: { block: vi.fn(), clear: vi.fn(), submitted: vi.fn(), baseline: vi.fn(() => []) },
    controlHint, needsControlHint,
    tabsByProjectRef: { current: { project: [{ id: "example", providerId: "codex", windowId: "main" }] } },
    currentWindowId: "main",
    isTabOwnedByWindow: (tab: { windowId: string }, windowId: string) => tab.windowId === windowId,
    pendingCommandSendByTabRef,
    activeTabIdRef: { current: "example" },
    modelSessions: { current: new Map() }, modelInputRevision: { current: new Map() }, waitingToSend: { current: new Set() },
    resolveTabProviderId: () => "codex", isBuiltInAgentProviderId, isBuiltInSessionProviderId: () => true, agentPromptReady, isClassicCodexPrompt,
    /** 模拟等待期间前后两次检查切换结果。 */
    async *modelResponseChecks() { yield; yield; },
    getTabExecEnv: () => ({ terminal: "pwsh" }), isWindowsLike: isWindowsLikeTerminal, toWSLForInsert,
    composeInputText, buildGeminiImageAttachmentToken, isGeminiImageChip,
    collectGrokAttachmentPaths: () => [],
    ptyByTabRef: { current: { example: "pty-example" } },
    agentSessionIdByTabRef: { current: { example: "old" } },
    tabExecEnvByTabRef: { current: { example: { terminal: "pwsh" } } },
    getProviderEnv: () => ({ terminal: "pwsh" }),
    isTerminalFrontendDebugEnabled: () => false,
    resumeCompletionGuardByTabRef: { current: {} },
    agentTurnTimerByTabRef: { current: {} as Record<string, { status: string }> },
    claudeTurnProbeByTabRef: { current: {} }, resetCodexErrorScanForTab: vi.fn(),
    claudeBlockedByTabRef: { current: {} }, refreshClaudeBlock: vi.fn(), codexProgramByTabRef: { current: {} },
    getInputHistory: () => history, recordPathChipsHistoryChange,
    shouldEnableAgentTimerForProvider: () => true,
    startAgentTurnTimer: vi.fn(),
    cancelAgentTurnTimer: vi.fn(),
    selectedProject: undefined,
    geminiWslEditorReadyByTabRef: { current: {} },
    geminiExternalEditorShortcutByTabRef: { current: {} },
    sendMode,
    tm: { sendTextAndEnter: vi.fn(send), isPtyBound: () => true, readCodexState: () => "idle", hasPendingTerminalOutput: () => false,
      isPtyResizeReplayWindowActive: () => false, getTerminalScreenRevision: () => 2,
      readTerminalCursorTextSnapshot: vi.fn(() => ({ lines: ["──────", "› /model demo"], cursorAbsY: 1, startAbsY: 0 })) },
    TerminalPasteError,
    showNotice: vi.fn(),
    t: (key: string) => key,
    chipsByTab,
    draftByTab,
    inputValuesByTabRef: { get current() { return { draftByTab: drafts, chipsByTab: chips }; } },
    setChipsByTab: vi.fn((update) => { chips = update(chips); }),
    setDraftByTab: vi.fn((update) => { drafts = update(drafts); }),
    setInputFullscreenState: vi.fn(),
    userInputCountByTabIdRef: { current: {} },
    enqueueAutoCommit: vi.fn(),
  };
  const sendCommand = new Function(...Object.keys(deps), `${sendSource}\nreturn sendCommand;`)(...Object.values(deps)) as
    (task?: ScheduledMessage, linked?: false | "send" | "reply", held?: (reason: ScheduledMessage["error"], unsent: boolean) => void) => Promise<boolean>;
  return { deps, write, sendCommand, readDraft: () => drafts.example, editDraft: (text: string) => { drafts = { example: text }; } };
}

describe("应用发送入口的失败与并发处理", () => {
  afterEach(() => { delete (window as any).host; });

  it.each(["手动", "联动", "补充", "普通终端"])("%s 发送仅在开启新一轮时为回车登记来源", async kind => {
    const signal = vi.fn(async () => {});
    const h = createSendHarness(async (_, __, options) => {
      expect(signal).not.toHaveBeenCalled();
      options.onSubmitted(123);
      return true;
    });
    Object.assign(window.host, { aiControl: { signal, needsHint: async () => false } });
    if (kind === "补充") h.deps.agentTurnTimerByTabRef.current.example = { status: "working" };
    if (kind === "普通终端") h.deps.activeTab.providerId = "terminal";
    const task = { ...scheduledTask(), deliveryId: "delivery" };
    expect(await (kind === "联动" ? h.sendCommand(task, "send") : h.sendCommand())).toBe(true);
    if (kind === "手动" || kind === "联动") {
      expect(signal).toHaveBeenCalledOnce();
      expect(signal).toHaveBeenCalledWith("pty-example", { state: "submitted", startedAt: 123, requestId: kind === "联动" ? "delivery" : undefined });
    } else expect(signal).not.toHaveBeenCalled();
  });

  it("普通发送保留原文和输入框撤销记录，关闭空闲标签无需再确认", async () => {
    const h = createSendHarness(async () => true);
    h.editDraft("test");
    expect(await h.sendCommand()).toBe(true);
    expect(h.readDraft()).toBe("");
    expect(h.deps.showNotice).not.toHaveBeenCalled();
    expect(h.deps.getInputHistory().past.at(-1)?.draft).toBe("test");
    expect(h.deps.sendRecovery.submitted).toHaveBeenCalledWith("example", "pty-example", "codex", expect.objectContaining({ draft: "test" }), expect.any(Number), false, []);
    const deps = { ...h.deps, scheduledMessageTasks: [], tabProjectRef: { current: { example: "project" } },
      closeTab: vi.fn(), setCloseWorkingTabConfirm: vi.fn(), tabsByProject: h.deps.tabsByProjectRef.current };
    const close = new Function(...Object.keys(deps), readAppFunction("hasPendingPromptInputForTab") + readAppFunction("tabCloseState") + readAppFunction("requestCloseTab") + "return requestCloseTab;")(...Object.values(deps));
    expect(close("example")).toBe("closed");
    expect(deps.setCloseWorkingTabConfirm).not.toHaveBeenCalled();
    h.editDraft("新草稿");
    expect(close("example")).toBe("awaiting user review");
    expect(deps.setCloseWorkingTabConfirm).toHaveBeenCalledOnce();
  });

  it("附件在命令前时按实际发出的正文判断，最近发送仍保留原稿", async () => {
    const h = createSendHarness(async () => true);
    h.deps.chipsByTab.example.push({ winPath: "note.md" });
    h.editDraft("/status");
    expect(await h.sendCommand()).toBe(true);
    expect(h.deps.sendRecovery.baseline).toHaveBeenCalledWith("example", "/status", "codex", expect.stringMatching(/note\.md.*\n\n\/status$/));
    expect(h.deps.sendRecovery.submitted.mock.calls[0][3]).toMatchObject({ draft: "/status", chips: [{ winPath: "note.md" }] });
  });

  it("Claude 新消息提交后清除旧拦截提示，原文不混入下一条", async () => {
    const h = createSendHarness(async () => true);
    h.deps.activeTab.providerId = "claude";
    Object.assign(h.deps.claudeBlockedByTabRef.current, { example: { ptyId: "pty-example", reason: "blocked" } });
    h.editDraft("下一条");
    expect(await h.sendCommand()).toBe(true);
    expect(h.deps.claudeBlockedByTabRef.current).toEqual({});
    expect(h.deps.refreshClaudeBlock).toHaveBeenCalledOnce();
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledWith("example", "下一条", expect.any(Object));
  });

  it("联动请求的有效性检查交给终端发送，填写期间撤销才能停下", async () => {
    const h = createSendHarness(async () => true);
    const authorized = async () => false;
    await h.sendCommand({ projectId: "project", tabId: "example", ptyId: "pty-example", providerId: "codex", text: "核对", attachmentPaths: [], authorized } as any);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledWith("example", "核对", expect.objectContaining({ authorized }));
  });

  it("预选或切换时提交等到确认才发送一次，失败保留草稿并提示", async () => {
    for (const failed of [false, true]) {
      const h = createSendHarness(async () => true);
      const sessions = h.deps.modelSessions.current;
      sessions.set("pty-example", { queued: { choice: { id: "demo" } } });
      const first = h.sendCommand();
      const second = h.sendCommand();
      expect(h.deps.tm.sendTextAndEnter).not.toHaveBeenCalled();
      sessions.set("pty-example", failed ? { queued: { failed } } : { current: { id: "demo" } });
      expect(await first).toBe(!failed);
      expect(await second).toBe(false);
      expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledTimes(failed ? 0 : 1);
      expect(h.readDraft()).toBe(failed ? "待发送正文" : "");
      expect(h.deps.sendRecovery.block).toHaveBeenCalledTimes(failed ? 1 : 0);
    }
  });

  it("等待期间撤销、切换失败或离开原终端均不按旧档位发送", async () => {
    for (const reason of ["cancel", "model", "speed", "leave"]) {
      const h = createSendHarness(async () => true);
      const sessions = h.deps.modelSessions.current;
      const current = { id: "demo", effort: "low", speed: "standard" };
      sessions.set("pty-example", reason === "cancel" ? { current, queued: { choice: { id: "demo", effort: "high" } } }
        : { current, pending: reason === "speed" ? { ...current, nextSpeed: "fast" } : { id: "another" } });
      const sending = h.sendCommand();
      if (reason === "leave") h.deps.activeTabIdRef.current = "other";
      sessions.set("pty-example", { current: reason === "leave" ? { id: "another" } : current });
      expect(await sending).toBe(false);
      expect(h.deps.tm.sendTextAndEnter).not.toHaveBeenCalled();
      expect(h.deps.sendRecovery.block).toHaveBeenCalledWith("example", "pty-example", "model-menu");
      expect(h.readDraft()).toBe("待发送正文");
    }
  });

  it("技能管理菜单关闭并显示空输入框后才允许发送正文", async () => {
    const h = createSendHarness(async () => true);
    const deps = {
      ...h.deps, tab: h.deps.activeTab, ptyByTab: h.deps.ptyByTabRef.current,
      tm: { ...h.deps.tm, watchTerminalInput: vi.fn(), getTerminalScreenRevision: () => h.write.mock.calls.length },
      codexProgramByTabRef: { current: {} }, sendNativeModelCommand, isSessionCommand,
      screenForCommand: () => ({ lines: ["──────", h.write.mock.calls.length ? "› /skills" : "› Build anything"], cursorAbsY: 1, startAbsY: 0 }),
    };
    const sendNative = new Function(...Object.keys(deps), nativeSource + "\nreturn sendNative;")(...Object.values(deps));
    expect(await sendNative("/skills")).toBe(true);
    expect(h.write.mock.calls.map(call => call[1])).toEqual(["/skills", "\r"]);
    h.deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["Skills", "Enter to select"], cursorAbsY: 1, startAbsY: 0 });
    expect(await h.sendCommand()).toBe(false);
    expect(h.readDraft()).toBe("待发送正文");
    h.deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["──────", "› Build anything"], cursorAbsY: 1, startAbsY: 0 });
    expect(await h.sendCommand()).toBe(true);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledOnce();
  });

  it("切换命令残留时禁止拼接正文，清理后才能发送", async () => {
    const h = createSendHarness(async () => true);
    h.deps.modelInputRevision.current.set("pty-example", 1);
    expect(await h.sendCommand()).toBe(false);
    expect(h.readDraft()).toBe("待发送正文");
    expect(h.deps.tm.sendTextAndEnter).not.toHaveBeenCalled();
    h.deps.tm.readTerminalCursorTextSnapshot.mockReturnValue({ lines: ["──────", "› Build anything"], cursorAbsY: 1, startAbsY: 0 });
    expect(await h.sendCommand()).toBe(true);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledOnce();
  });

  it("缺少原生提示时只给有效会话的联动请求补充说明，关闭后保持原文", async () => {
    const harness = createSendHarness(async () => true);
    const needsHint = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
    (window as any).host.aiControl = { needsHint };
    harness.deps.activeTab.providerId = "gemini";
    harness.editDraft("新增工作区");
    await harness.sendCommand();
    expect(harness.deps.tm.sendTextAndEnter).toHaveBeenCalledWith("example", expect.stringMatching(/^新增工作区\n\[App note, do not forward: .*CFCTL.*\]$/), expect.anything());
    expect(harness.deps.sendRecovery.submitted.mock.calls[0][3].draft).toBe("新增工作区");
    harness.editDraft("再开一个会话");
    await harness.sendCommand();
    expect(harness.deps.tm.sendTextAndEnter).toHaveBeenLastCalledWith("example", "再开一个会话", expect.anything());
    harness.editDraft("测试");
    await harness.sendCommand();
    expect(needsHint).toHaveBeenCalledTimes(2);
  });

  it("手动打开的模型菜单只提示查看，保留输入和全屏状态，不创建发送记录", async () => {
    const h = createSendHarness(async () => { throw Object.assign(new TerminalPasteError("model-menu"), { unsent: true }); });
    expect(await h.sendCommand()).toBe(false);
    expect(h.deps.sendRecovery.block).toHaveBeenCalledWith("example", "pty-example", "model-menu");
    expect(h.readDraft()).toBe("待发送正文");
    expect(h.deps.setInputFullscreenState).not.toHaveBeenCalled();
    expect(h.deps.sendRecovery.submitted).not.toHaveBeenCalled();
    expect(h.deps.showNotice).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  });

  it("仅填入和普通命令行输入都不存入最近发送", async () => {
    const fill = createSendHarness(async () => true, "write_only");
    const sendText = vi.fn();
    Object.assign(fill.deps.tm, { sendText });
    expect(await fill.sendCommand()).toBe(true);
    expect(sendText).toHaveBeenCalledOnce();
    expect(fill.deps.sendRecovery.submitted).not.toHaveBeenCalled();
    const h = createSendHarness(async () => true);
    h.deps.activeTab.providerId = "terminal";
    h.editDraft("echo sample");
    expect(await h.sendCommand()).toBe(true);
    expect(h.deps.sendRecovery.submitted).not.toHaveBeenCalled();
  });

  it("普通异常不得从应用外层补写正文或回车", async () => {
    const h = createSendHarness(async () => { throw new Error("partial"); });
    expect(await h.sendCommand()).toBe(false);
    expect(h.deps.sendRecovery.block).toHaveBeenCalledWith("example", "pty-example", "partial");
    expect(h.write).not.toHaveBeenCalled();
    expect(h.readDraft()).toBe("待发送正文");
  });

  it.each(["occupied", "model-menu", "editor-timeout", "native-paste-timeout"])("可能已写入时只提示检查，保留草稿、不重发（%s）", async reason => {
    const harness = createSendHarness(async () => { throw new TerminalPasteError(reason); });
    await harness.sendCommand();
    expect(harness.readDraft()).toBe("待发送正文");
    expect(harness.deps.startAgentTurnTimer).not.toHaveBeenCalled();
    expect(harness.deps.sendRecovery.block).toHaveBeenCalledWith("example", "pty-example", "partial");
    expect(harness.deps.sendRecovery.submitted).not.toHaveBeenCalled();
    expect(harness.write).not.toHaveBeenCalled();
    expect(harness.deps.enqueueAutoCommit).not.toHaveBeenCalled();
    expect(harness.deps.pendingCommandSendByTabRef.current.size).toBe(0);
  });

  it.each(["agy-paste", "agy-lines", "agy-bytes", "grok-offload", "clipboard-format-unavailable"])("%s 仅向手动发送的用户提示修改，AI 主动发送只返回失败", async reason => {
    const h = createSendHarness(async () => { throw Object.assign(new TerminalPasteError(reason), { unsent: true }); });
    expect(await h.sendCommand(scheduledTask(), "send")).toBe(false);
    expect(h.deps.showNotice).not.toHaveBeenCalled();
    expect(h.deps.sendRecovery.block).not.toHaveBeenCalled();
    expect(await h.sendCommand()).toBe(false);
    expect(h.deps.showNotice).toHaveBeenCalledOnce();
    expect(h.readDraft()).toBe("待发送正文");
  });

  it.each(["codex-limit", "grok-picture"])("AI 主动发送保留原有的 %s 专项提示", async reason => {
    const h = createSendHarness(async () => { throw new TerminalPasteError(reason); });
    expect(await h.sendCommand(scheduledTask(), "send")).toBe(false);
    expect(h.deps.showNotice).toHaveBeenCalledOnce();
  });

  it.each(["editor-timeout", "paste-timeout", "native-paste-timeout"])("联动 %s 由目标标签提示，不弹全局对话框或覆盖手动草稿", async reason => {
    const h = createSendHarness(async () => { throw new TerminalPasteError(reason); });
    const held = vi.fn();
    expect(await h.sendCommand(scheduledTask(), "send", held)).toBe(false);
    expect(held).toHaveBeenCalledWith("draftTimeout", false);
    expect(h.deps.showNotice).not.toHaveBeenCalled();
    expect(h.readDraft()).toBe("待发送正文");
  });

  it("只有同一终端成功提交相同正文才收起未发送提示", async () => {
    const h = createSendHarness(async () => true);
    const task = scheduledTask();
    expect(await h.sendCommand(task, "send")).toBe(true);
    const clear = h.deps.setHeldReplies.mock.calls[0][0];
    const held = { pid: task.ptyId, action: { mode: "send", text: task.text } };
    expect(clear({ example: held })).toEqual({});
    for (const other of [{ ...held, pid: "other" }, { ...held, action: { mode: "send", text: "另一条" } },
      { ...held, action: { ...held.action, mode: "reply" } }]) {
      expect(clear({ example: other })).toEqual({ example: other });
    }
  });

  it("发送中引擎退出时保留草稿，重连前拒绝再次发送", async () => {
    const harness = createSendHarness(async () => {
      harness.deps.ptyByTabRef.current.example = "";
      return true;
    });
    expect(await harness.sendCommand()).toBe(false);
    Object.assign(harness.deps.activeTab, { engineExitCode: 37 });
    expect(await harness.sendCommand()).toBe(false);
    expect(harness.deps.tm.sendTextAndEnter).toHaveBeenCalledOnce();
    expect(harness.readDraft()).toBe("待发送正文");
  });

  it("终端消失时保留输入，明确结束等待", async () => {
    const harness = createSendHarness(async () => false);
    await harness.sendCommand();
    expect(harness.readDraft()).toBe("待发送正文");
    expect(harness.deps.startAgentTurnTimer).not.toHaveBeenCalled();
    expect(harness.write).not.toHaveBeenCalled();
  });

  it.each(["claude", "antigravity", "grok", "gemini", "codex"])("%s 带附件发送只投递一次，保留技能顺序和参数", async provider => {
    const h = createSendHarness(async () => true);
    h.deps.activeTab.providerId = provider;
    const draft = provider === "codex" ? "123 $first $second" : provider === "gemini" ? "/first 任务" : "/first /second 任务";
    const image = provider === "gemini" || provider === "antigravity";
    h.deps.chipsByTab.example.push(image ? { winPath: "shot.png", type: "image/png" } : { winPath: "note.md" });
    h.editDraft(draft);
    const path = image ? "@shot.png" : "`note.md`";
    const text = provider === "codex" ? path + "\n\n" + draft : draft + "\n\n" + path;
    expect(await h.sendCommand()).toBe(true);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledOnce();
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledWith("example", text, expect.objectContaining({ providerId: provider }));
    expect(h.readDraft()).toBe("");
  });

  it("父组件尚未刷新时，立即发送也使用最新输入并清空已发送的草稿", async () => {
    const harness = createSendHarness(async () => true);
    harness.editDraft("刚输入的最新正文");
    await harness.sendCommand();
    expect(harness.deps.tm.sendTextAndEnter).toHaveBeenCalledWith("example", "刚输入的最新正文", expect.any(Object));
    expect(harness.readDraft()).toBe("");
    expect(harness.deps.startAgentTurnTimer).not.toHaveBeenCalled();
  });

  it("联动写入时连按发送，等写完后只发送一次最新正文和附件", async () => {
    let finish!: (ok: boolean) => void;
    const h = createSendHarness(async () => true);
    h.deps.tm.sendTextAndEnter.mockImplementationOnce(() => new Promise<boolean>(done => { finish = done; }));
    const task = { ...scheduledTask(), text: "联动回复", attachmentPaths: [] };
    const delivery = h.sendCommand(task, "reply");
    const first = h.sendCommand(), second = h.sendCommand();
    h.editDraft("最新正文");
    h.deps.chipsByTab.example.push({ winPath: "notes.md" });
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledOnce();
    finish(true);
    expect(await Promise.all([delivery, first, second])).toEqual([true, true, false]);
    expect(h.deps.tm.sendTextAndEnter.mock.calls).toEqual([
      ["example", "联动回复", expect.objectContaining({ hasInputBlocks: false })],
      ["example", "`notes.md`\n\n最新正文", expect.objectContaining({ hasInputBlocks: true, requireEmptyPrompt: true, duringTurn: true })],
    ]);
    expect(h.readDraft()).toBe("");
    expect(h.deps.inputValuesByTabRef.current.chipsByTab.example).toEqual([]);
    expect(h.deps.sendRecovery.submitted).toHaveBeenCalledOnce();
    expect(h.deps.sendRecovery.block).not.toHaveBeenCalled();
  });

  it("联动明确没写入时，手动发送仍核对空行，不当作忙时补充", async () => {
    const h = createSendHarness(async () => true);
    h.deps.tm.sendTextAndEnter.mockRejectedValueOnce(Object.assign(new TerminalPasteError("agy-paste"), { unsent: true }));
    expect(await Promise.all([h.sendCommand(scheduledTask(), "reply"), h.sendCommand()])).toEqual([false, true]);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenLastCalledWith("example", "待发送正文", expect.objectContaining({ requireEmptyPrompt: true, duringTurn: false }));
  });

  it.each(["切走", "换绑", "清空", "超时"])("等联动写入期间%s，不误发或覆盖输入", async reason => {
    const h = createSendHarness(async () => true);
    const pending = h.deps.pendingCommandSendByTabRef.current;
    pending.set("example", {});
    const sending = h.sendCommand();
    if (reason === "切走") h.deps.activeTabIdRef.current = "other";
    if (reason === "换绑") h.deps.ptyByTabRef.current.example = "another";
    if (reason === "清空") h.editDraft("");
    if (reason !== "超时") pending.delete("example");
    expect(await sending).toBe(false);
    expect(h.deps.waitingToSend.current.size).toBe(0);
    expect(h.deps.tm.sendTextAndEnter).not.toHaveBeenCalled();
    expect(h.readDraft()).toBe(reason === "清空" ? "" : "待发送正文");
    if (reason === "超时") expect(h.deps.sendRecovery.block).toHaveBeenCalledWith("example", "pty-example", "blocked");
    else expect(h.deps.sendRecovery.block).not.toHaveBeenCalled();
  });

  it("等待粘贴期间连续点击只发送一次，完成后保留新输入", async () => {
    let resolve!: (value: boolean) => void;
    const harness = createSendHarness(() => new Promise<boolean>((done) => { resolve = done; }));
    const first = harness.sendCommand();
    await harness.sendCommand();
    expect(harness.deps.tm.sendTextAndEnter).toHaveBeenCalledTimes(1);
    expect(harness.deps.sendRecovery.block).not.toHaveBeenCalled();
    harness.editDraft("粘贴期间的新输入");
    resolve(true);
    await first;
    expect(harness.readDraft()).toBe("粘贴期间的新输入");
    expect(harness.deps.getInputHistory().past).toHaveLength(0);
    expect(harness.deps.pendingCommandSendByTabRef.current.size).toBe(0);
  });
});

/** 生成预约时已保存的内容和目标，不依赖当前选中的对话。 */
function scheduledTask(): ScheduledMessage {
  return { id: "scheduled-example", tabId: "example", tabName: "Example", providerId: "codex", projectId: "project", projectName: "Example", projectWinRoot: "", projectWslRoot: "/repo/example", ptyId: "pty-example", text: "预约时的正文", attachmentPaths: ["/attachments/example.png"], imagePaths: [], scheduledAt: 1, status: "sending" };
}

describe("真实发送入口的预约行为", () => {
  afterEach(() => { delete (window as any).host; });

  it("预约保存完整技能链和附件，触发时不覆盖新草稿", async () => {
    const h = createSendHarness(async () => true);
    h.deps.activeTab.providerId = h.deps.tabsByProjectRef.current.project[0].providerId = "claude";
    h.deps.chipsByTab.example.push({ winPath: "note.md" });
    h.editDraft("/first /second 任务");
    const deps = { ...h.deps, selectedProject: { id: "project" }, setScheduleDialog: vi.fn() };
    const source = readAppFunction("compileTextFromChipsAndDraft") + readAppFunction("openScheduleDialog");
    new Function(...Object.keys(deps), source + 'openScheduleDialog("example");')(...Object.values(deps));
    const { input } = deps.setScheduleDialog.mock.calls[0][0];
    expect(input.text).toBe("/first /second 任务\n\n`note.md`");
    h.editDraft("新草稿");
    expect(await h.sendCommand({ ...scheduledTask(), ...input })).toBe(true);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledWith("example", input.text, expect.any(Object));
    expect(h.readDraft()).toBe("新草稿");
  });

  it("同一终端在发送中更换会话或窗口会使本次授权失效", async () => {
    const h = createSendHarness(async () => true);
    await h.sendCommand(scheduledTask());
    const valid = (h.deps.tm.sendTextAndEnter.mock.calls[0] as any)[2].valid;
    expect(valid()).toBe(true);
    h.deps.agentSessionIdByTabRef.current.example = "new";
    expect(valid()).toBe(false);
    h.deps.agentSessionIdByTabRef.current.example = "old";
    h.deps.tabsByProjectRef.current.project[0].windowId = "other";
    expect(valid()).toBe(false);
  });

  it("工作中提交失败不重置当前任务", async () => {
    const h = createSendHarness(async () => false);
    h.deps.agentTurnTimerByTabRef.current.example = { status: "working" };
    expect(await h.sendCommand(scheduledTask())).toBe(false);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledOnce();
    expect(h.deps.resetCodexErrorScanForTab).not.toHaveBeenCalled();
    expect(h.deps.startAgentTurnTimer).not.toHaveBeenCalled();
    expect(h.deps.cancelAgentTurnTimer).not.toHaveBeenCalled();
  });

  it("切换对话和更改发送设置后，仍发送原始快照且自动确认", async () => {
    const h = createSendHarness(async () => true, "write_only");
    h.deps.activeTab.id = "other";
    const task = scheduledTask();
    expect(await h.sendCommand(task)).toBe(true);
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledWith("example", "预约时的正文", expect.objectContaining({ projectWslRoot: "/repo/example", attachmentPaths: task.attachmentPaths }));
    expect(h.deps.setDraftByTab).not.toHaveBeenCalled();
    expect(h.deps.setChipsByTab).not.toHaveBeenCalled();
    expect(h.deps.setInputFullscreenState).not.toHaveBeenCalled();
    expect(h.deps.sendRecovery.submitted).not.toHaveBeenCalled();
  });

  it("目标终端已被替换或标签移到另一个窗口时拒绝发送", async () => {
    const h = createSendHarness(async () => true);
    expect(await h.sendCommand({ ...scheduledTask(), ptyId: "replaced" })).toBe(false);
    h.deps.tabsByProjectRef.current.project[0].windowId = "detached";
    expect(await h.sendCommand(scheduledTask())).toBe(false);
    expect(h.deps.tm.sendTextAndEnter).not.toHaveBeenCalled();
  });

  it("未知粘贴失败不执行第二次兜底写入，保留新输入", async () => {
    const h = createSendHarness(async () => { throw new Error("paste failed"); });
    expect(await h.sendCommand(scheduledTask())).toBe(false);
    expect(h.write).not.toHaveBeenCalled();
    expect(h.readDraft()).toBe("待发送正文");
    expect(h.deps.startAgentTurnTimer).not.toHaveBeenCalled();
    expect(h.deps.pendingCommandSendByTabRef.current.size).toBe(0);
  });

  it("普通发送占用同一对话时，不并发写入预约正文", async () => {
    let resolve!: (value: boolean) => void;
    const h = createSendHarness(() => new Promise<boolean>((done) => { resolve = done; }));
    const first = h.sendCommand();
    expect(await h.sendCommand(scheduledTask())).toBe(false);
    resolve(true);
    await first;
    expect(h.deps.tm.sendTextAndEnter).toHaveBeenCalledTimes(1);
  });
});

describe("取消预约后的草稿恢复", () => {
  afterEach(() => { delete (window as any).host; });

  /** 为实际取消入口提供可观察的草稿和附件状态。 */
  function createCancelHarness(ok: boolean, status = "pending") {
    let drafts: Record<string, string> = { example: "正在编辑的新草稿" };
    let chips: Record<string, string[]> = { example: ["已有附件"] };
    const inputValuesByTabRef = { current: { draftByTab: drafts, chipsByTab: chips } };
    const history = { busy: false };
    const record = vi.fn();
    (window as any).host = { scheduledMessages: { cancel: vi.fn(async () => ({ ok, historyToken: ok ? "history-example" : undefined })) } };
    const deps = {
      scheduledMessageTasks: [{ ...scheduledTask(), status }],
      getInputHistory: () => history,
      recordPathChipsHistoryChange: record,
      inputValuesByTabRef,
      showNotice: vi.fn(),
      t: (key: string) => key,
      setDraftByTab: (update: (current: typeof drafts) => typeof drafts) => { drafts = update(drafts); inputValuesByTabRef.current.draftByTab = drafts; },
      setChipsByTab: (update: (current: typeof chips) => typeof chips) => { chips = update(chips); inputValuesByTabRef.current.chipsByTab = chips; },
      tabExecEnvByTabRef: { current: { example: { terminal: "wsl" } } },
      getProviderEnv: () => ({ terminal: "wsl" }),
      buildPathChipFromPath: (options: { rawPath: string }) => options.rawPath,
      mergePathChips: (current: string[], next: string[]) => [...current, ...next],
    };
    const source = readAppFunction("recordScheduledMessageChange") + readAppFunction("cancelScheduledMessage");
    const cancel = new Function(...Object.keys(deps), `${source}\nreturn cancelScheduledMessage;`)(...Object.values(deps)) as (id: string) => Promise<{ ok: boolean }>;
    return { cancel, record, history, drafts: () => drafts.example, chips: () => chips.example };
  }

  it("取消后追加原正文和图片附件，保留已有输入", async () => {
    const h = createCancelHarness(true);
    expect((await h.cancel("scheduled-example")).ok).toBe(true);
    expect(h.drafts()).toBe("正在编辑的新草稿\n\n预约时的正文");
    expect(h.chips()).toEqual(["已有附件", "/attachments/example.png"]);
    expect(h.record).toHaveBeenCalledWith(h.history, { draft: "正在编辑的新草稿", chips: ["已有附件"] }, { draft: h.drafts(), chips: h.chips() }, expect.objectContaining({ restore: expect.any(Function) }));
    expect(h.history.busy).toBe(false);
  });

  it("移除超时记录不恢复可能已投递的正文", async () => {
    const h = createCancelHarness(true, "unknown");
    expect((await h.cancel("scheduled-example")).ok).toBe(true);
    expect(h.drafts()).toBe("正在编辑的新草稿");
    expect(h.record).not.toHaveBeenCalled();
  });

  it("任务已开始发送导致取消失败时，不重复恢复正文", async () => {
    const h = createCancelHarness(false);
    expect((await h.cancel("scheduled-example")).ok).toBe(false);
    expect(h.drafts()).toBe("正在编辑的新草稿");
    expect(h.chips()).toEqual(["已有附件"]);
    expect(h.record).not.toHaveBeenCalled();
    expect(h.history.busy).toBe(false);
  });
});

describe("自动发送期间引擎状态变化", () => {
  afterEach(() => { vi.useRealTimers(); createTerminalAdapter.mockReset(); delete (window as any).host; });

  /** 使用真实投递入口和终端管理器，Codex 的重接状态随终端快照送达。 */
  function createStatusHarness(provider: BuiltInAgentProviderId = "codex", working?: string[], withEditor = true) {
    vi.useFakeTimers();
    const h = createSendHarness(async () => true);
    h.deps.activeTab.providerId = h.deps.tabsByProjectRef.current.project[0].providerId = provider;
    type Listener = (data: string, snapshot?: boolean, state?: CodexProgramState) => void;
    const listeners = new Set<Listener>();
    const outputs = new Set<(data: string) => void>();
    const emit = (data: string, snapshot?: boolean, state?: CodexProgramState) => listeners.forEach(listener => listener(data, snapshot, state));
    const empty = provider === "gemini" ? ["▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀", "sandbox /model"]
      : provider === "grok" ? ["╭──────╮", "│ ❯  │", "╰── Demo (low) ──╯"]
      : ["──────", provider === "codex" ? "› Build anything" : provider === "claude" ? "❯" : ">", "──────", "? for shortcuts"];
    const mark = empty[1][0] + " ";
    let lines = empty, filled = 0, adapterState: { state: string } | null = null;
    const events = { filled: (_count: number) => {}, skipEcho: false };
    /** 正文进入输入框后引擎重绘。 */
    const fill = (text?: string) => {
      if (text && !events.skipEcho) lines = ["──────", mark + text, "──────"];
      events.filled(++filled);
      setTimeout(() => emit("frame"));
    };
    // Codex 的粘贴直接写入终端，Claude 的经适配器转交。回车后输入框清空。
    h.write.mockImplementation((_id: string, data: string) => {
      const pasted = /^\x1b\[200~(.*)\x1b\[201~$/s.exec(data)?.[1];
      if (pasted) fill(pasted);
      if (data === "\r") {
        lines = working ?? empty;
        if (working && provider === "claude") adapterState = { state: "working" };
      }
    });
    createTerminalAdapter.mockReturnValue({
      mount: () => ({ cols: 80, rows: 24 }), resize: () => ({ cols: 80, rows: 24 }), write: vi.fn(),
      onData: (listener: (data: string) => void) => { outputs.add(listener); return () => { outputs.delete(listener); }; },
      paste: (text: string) => { outputs.forEach(listener => listener("\x1b[200~" + text + "\x1b[201~")); },
      getScrollSnapshot: () => null, restoreScrollSnapshot: vi.fn(), readProgramStatus: () => adapterState, focus: vi.fn(), blur: vi.fn(), setAppearance: vi.fn(), dispose: vi.fn(),
      readCursorTextSnapshot: () => ({ lines, text: lines.join("\n"), startAbsY: 0, cursorAbsY: lines === working ? 2 : 1, cursorX: 2 }),
    });
    const draft = vi.fn(async (_id: string, req: { op: string }) => {
      if (req.op === "release" && !events.skipEcho) {
        emit("\x1b[?2004h\x1b[?1004h" + "x".repeat(100) + "\x1b[?2026l\x1b[?25h");
        fill();
      }
      return { ok: true, token: "token", match: "exact", shortcut: "ctrlG" };
    });
    const tm = new TerminalManager(() => "pty-example", { write: h.write, draft: withEditor ? draft : undefined, resize: vi.fn(), close: vi.fn(),
      onData: (_id: string, listener: Listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; } } as any, {});
    tm.ensurePersistentContainer("example");
    tm.setPty("example", "pty-example");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const deps = { ...h.deps, tm, modelResponseChecks, agentPromptHasText, projectsRef: { current: [{ id: "project" }] }, isBuiltInAgentProviderId, hasPendingPromptInputForTab: () => false, useScheduledMessages,
      agentTurnTimerByTabRef: { current: provider === "codex" && !working ? { example: { status: "working", startedAt: 1 } } : {} }, codexProgramByTabRef: { current: {} },
      parseTerminalProgramStatus, pendingOscCompletionTimersRef: { current: {} }, codexIdleEvent: vi.fn(), clearPendingOscCompletion: vi.fn(),
      completionSnapshotRef: { current: {} }, clearPendingForTab: vi.fn(),
      signalControlTurn: vi.fn(), sendTrayEvent: vi.fn(), captureControlInput: vi.fn(), prepareClaudeTurn: vi.fn(),
      getDirNodeLabel: () => "project", getProviderLabel: () => provider, holdReply: vi.fn() };
    const app = new Function(...Object.keys(deps), sendSource + readAppFunction("controlOwner") + readAppFunction("deliverControl")
      + readAppFunction("processCodexProgramStatus") + "\nfunction Subscriber() {" + readAppFunction("scheduledMessageTasks") + "return null; }"
      + "\nreturn { sendCommand, deliverControl, processCodexProgramStatus, Subscriber };")(...Object.values(deps));
    /** Codex 状态经应用层解析，Claude 状态由适配器提供。 */
    const setState = (state: string) => {
      if (provider === "codex") app.processCodexProgramStatus("example", "state=" + state + ":app=codex" + (state === "blocked" ? ":kind=permission" : ""));
      else adapterState = { state };
    };
    if (provider === "codex" && !working) setState("working");
    if (provider === "claude") setState("done");
    return { app, tm, setState, emit, events, draft, type: () => outputs.forEach(listener => listener("a")), holdReply: deps.holdReply, showNotice: h.deps.showNotice, readDraft: h.readDraft,
      filled: () => filled, enters: () => h.write.mock.calls.filter(([, key]) => key === "\r").length };
  }

  it.each(["空闲", "慢启动", "审批", "撤权", "仍在加载", "新标签直接发", "新标签超时"])("Codex 启动先画空框，收到主会话就绪信号后才填首条（%s）", async scene => {
    const { app, tm, draft, setState, enters, readDraft, holdReply } = createStatusHarness("codex", []);
    const initial = !scene.startsWith("新标签");
    const title = scene === "慢启动" ? "" : scene === "新标签超时" ? ">_ OpenAI Codex" : ">_ OpenAI Codex (v0.180.0)";
    const lines = [title, "loading", "", "──────", "› Ask Codex to do anything", "──────", "? for shortcuts"];
    vi.spyOn(tm, "readTerminalCursorTextSnapshot").mockImplementation(() => ({
      lines, text: lines.join("\n"), cursorAbsY: 4, startAbsY: 0, endAbsY: lines.length - 1, cursorX: 2, bufferType: "normal",
    }));
    let allowed = true;
    const text = "任务\n\n核对原文";
    try {
      const sent = app.deliverControl("pty-example", { op: "deliver", mode: "send", tabId: "example", label: "", text }, async () => allowed, initial);
      await vi.advanceTimersByTimeAsync(100);
      if (scene !== "仍在加载") lines[1] = "project";
      if (scene === "新标签超时") lines[0] = "";
      app.processCodexProgramStatus("example", "state=idle:app=codex:id=child");
      await vi.advanceTimersByTimeAsync(scene === "慢启动" ? 4500 : 400);
      expect(draft).not.toHaveBeenCalled();
      if (scene === "撤权") allowed = false;
      const timeout = scene === "仍在加载" || scene === "新标签超时";
      if (!timeout) setState(scene === "审批" ? "blocked" : "idle");
      const ok = ["空闲", "慢启动", "新标签直接发"].includes(scene);
      await vi.advanceTimersByTimeAsync(timeout ? 31000 : 700);
      expect(await sent).toMatchObject({ ok });
      expect(draft.mock.calls.filter(([, req]) => req.op === "write")).toHaveLength(ok ? 1 : 0);
      expect(draft.mock.calls.filter(([, req]) => req.op === "read")).toHaveLength(ok ? 1 : 0);
      expect(enters()).toBe(ok ? 1 : 0);
      if (timeout) expect(holdReply).toHaveBeenCalledWith("example", "pty-example", expect.objectContaining({ text }), "sendUnsent");
      else expect(holdReply).not.toHaveBeenCalled();
      expect(readDraft()).toBe("待发送正文");
    } finally { tm.disposeAll(false); }
  });

  it.each([
    ["claude", ["完成", "──────", "❯", "──────", "⏵⏵ bypass permissions on · 2 background tasks · ↓ to manage"], 0, 2],
    ["gemini", [" Shift+Tab to accept edits", "", "▄▄▄▄▄", " > Type your message or @path/to/file", "▀▀▀▀▀", "workspace (/directory)  sandbox", "demo  no sandbox  …"], 6, 47],
    ["grok", ["  ┌─────────────┐", "  │ > Local t…  │", "  └─ Grok 4.6…─┘"], 1, 6],
    ["antigravity", ["─".repeat(48), "> Accept-edits mode: file edits auto-approve...", "─".repeat(48), "? for shortcuts"], 1, 2],
  ] as const)("%s 后台任务或窄屏提示下，主对话结束即可接收一次回信，无需用户再次输入", async (provider, rows, cursorAbsY, cursorX) => {
    const { app, tm, setState, enters, readDraft } = createStatusHarness(provider);
    const lines = [...rows];
    vi.spyOn(tm, "readTerminalCursorTextSnapshot").mockReturnValue({ lines, text: lines.join("\n"), cursorAbsY, cursorX,
      startAbsY: 0, endAbsY: lines.length - 1, cursorTailGray: provider === "grok" || provider === "antigravity", bufferType: "alternate" });
    try {
      for (const state of ["working", "done"]) {
        setState(state);
        const sent = app.deliverControl("pty-example", { op: "deliver", mode: "reply", event: "done", replyId: "r",
          label: "示例", text: "交接报告\n已经完成" }, async () => true);
        await vi.advanceTimersByTimeAsync(10000);
        expect(await sent).toMatchObject(state === "working" ? { deferred: true } : { state: "submitted" });
        expect(enters()).toBe(state === "working" ? 0 : 1);
      }
      expect(readDraft()).toBe("待发送正文");
    } finally { tm.disposeAll(false); }
  });

  it.each(["send", "reply"])("Codex 换窗或刷新后仅靠终端快照投递一次 %s", async mode => {
    const { app, tm, emit, enters } = createStatusHarness("codex", []);
    const lines = [">_ OpenAI Codex (v0.180.0)", "project", "", "──────", "› Ask Codex to do anything", "──────", "? for shortcuts"];
    emit(lines.join("\n"), true, "idle");
    vi.spyOn(tm, "readTerminalCursorTextSnapshot").mockReturnValue({ lines, text: lines.join("\n"), cursorAbsY: 4,
      startAbsY: 0, endAbsY: 6, cursorX: 2, bufferType: "normal" });
    try {
      const sent = app.deliverControl("pty-example", { op: "deliver", mode, event: mode === "reply" ? "done" : undefined,
        replyId: "r", tabId: "example", label: "x", text: "任务" }, async () => true);
      await vi.advanceTimersByTimeAsync(10000);
      expect(await sent).toMatchObject({ ok: true, state: "submitted" });
      expect(enters()).toBe(1);
    } finally { tm.disposeAll(false); }
  });

  it.each(["working", "blocked", "error", "clear"] as const)("Codex 输出裁剪后页面仍是空闲，终端报告 %s 时不能放行", async state => {
    const { app, tm, emit, draft, enters, setState } = createStatusHarness("codex", []);
    try {
      setState("idle");
      emit("更新", false, state);
      const sent = app.deliverControl("pty-example", { op: "deliver", mode: "reply", event: "done", label: "", text: "结果" }, async () => true);
      await vi.advanceTimersByTimeAsync(10000);
      expect(await sent).toMatchObject({ ok: false, deferred: true });
      expect(draft).not.toHaveBeenCalled();
      expect(enters()).toBe(0);
    } finally { tm.disposeAll(false); }
  });

  it("Codex 换绑终端后不能继承上一个终端的空闲状态", () => {
    const { tm, emit } = createStatusHarness("codex", []);
    try {
      emit("画面", true, "idle");
      expect(tm.readCodexState("example")).toBe("idle");
      tm.setPty("example", "replacement");
      expect(tm.readCodexState("example")).toBeUndefined();
    } finally { tm.disposeAll(false); }
  });

  it.each([30, 45])("Codex 新标签直接发，%i 行窗口只在主会话空闲后写入一次", async rows => {
    const { app, tm, draft, enters, setState } = createStatusHarness("codex", []);
    const all = [">_ OpenAI Codex (v0.180.0)", ...Array(rows - 7).fill(""), "──────", "› Ask Codex to do anything",
      "──────", "  GPT-6 xhigh · Context 100% left", "? for shortcuts", ""];
    const cursorAbsY = rows - 5;
    vi.spyOn(tm, "readTerminalCursorTextSnapshot").mockImplementation((_id, options) => {
      const startAbsY = Math.max(0, cursorAbsY - (options?.linesBefore ?? 0));
      const lines = all.slice(startAbsY);
      return { lines, text: lines.join("\n"), cursorAbsY, startAbsY, endAbsY: rows - 1, cursorX: 2, bufferType: "alternate" };
    });
    try {
      const sent = app.deliverControl("pty-example", { op: "deliver", mode: "send", tabId: "example", label: "", text: "任务\n核对" }, async () => true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(draft).not.toHaveBeenCalled();
      expect(enters()).toBe(0);
      setState("idle");
      await vi.advanceTimersByTimeAsync(1000);
      expect(await sent).toMatchObject({ ok: true, state: "submitted" });
      expect(draft.mock.calls.filter(([, req]) => req.op === "write")).toHaveLength(1);
      expect(enters()).toBe(1);
    } finally { tm.disposeAll(false); }
  });

  it.each(["灰色示例", "双箭头", "空行", "手动草稿", "新标签同名草稿", "加载中", "没有页脚", "审批"])("Codex 旧式界面没有就绪信号，只在完整空框投递（%s）", async scene => {
    const { app, tm, draft, enters, readDraft } = createStatusHarness("codex", []);
    const prompt = scene === "空行" ? "›" : scene === "新标签同名草稿" ? "› Build anything" : scene === "双箭头" ? "» Explain this codebase" : "› Explain this codebase";
    const lines = ["╭─────────╮", "│ >_ OpenAI Codex (v0.115.0-alpha.27) │", "│    │", "│ model: gpt-5.4  /model to change │",
      scene === "加载中" ? "│ loading │" : "│ directory: ~ │", "╰─────────╯", "", prompt, "",
      scene === "没有页脚" ? "" : "  gpt-5.4 default · 100% left · ~"];
    if (scene === "审批") lines.push("Enter to confirm");
    vi.spyOn(tm, "readTerminalCursorTextSnapshot").mockReturnValue({ lines, text: lines.join("\n"), startAbsY: 0, endAbsY: lines.length - 1,
      cursorAbsY: 7, cursorX: 2, cursorTailDim: !scene.endsWith("草稿") && scene !== "空行", bufferType: "normal" });
    try {
      const sent = app.deliverControl("pty-example", { op: "deliver", mode: "send", tabId: "example", text: "任务\n核对", label: "" }, async () => true, scene !== "新标签同名草稿");
      await vi.advanceTimersByTimeAsync(31000);
      const ok = scene === "灰色示例" || scene === "双箭头" || scene === "空行";
      expect(await sent).toMatchObject({ ok });
      expect(draft.mock.calls.filter(([, req]) => req.op === "write")).toHaveLength(ok ? 1 : 0);
      expect(enters()).toBe(ok ? 1 : 0);
      expect(readDraft()).toBe("待发送正文");
    } finally { tm.disposeAll(false); }
  });

  describe.each(BUILT_IN_AGENT_PROVIDER_IDS)("%s 首条联动", provider => {
    it.each(["正常", "启动超时", "新标签超时", "填写超时", "用户接手", "撤权", "换绑", "忙碌", "审批", "报错"])("%s时保护原文和手动草稿，不重复提交", async scene => {
      const { app, tm, setState, type, draft, enters, holdReply, readDraft, showNotice, events } = createStatusHarness(provider, []);
      const text = "第一行\n" + "核对".repeat(520);
      const screen = vi.spyOn(tm, "readTerminalCursorTextSnapshot").mockReturnValue(null);
      let allowed = true;
      try {
        const sent = app.deliverControl("pty-example", { op: "deliver", mode: "send", tabId: "example", text, label: "" }, async () => allowed, scene !== "新标签超时");
        await vi.advanceTimersByTimeAsync(500);
        expect(draft).not.toHaveBeenCalled();
        if (scene === "撤权") allowed = false;
        if (scene === "换绑") tm.setPty("example", "new");
        if (scene === "用户接手") type();
        if (scene === "报错") setState("error");
        else if (scene === "忙碌" || scene === "审批") setState(scene === "忙碌" ? "working" : "blocked");
        else if (provider === "codex") setState("idle");
        if (scene !== "启动超时" && scene !== "新标签超时") screen.mockRestore();
        events.skipEcho = scene === "填写超时";
        await vi.advanceTimersByTimeAsync(31000);
        const ok = scene === "正常";
        expect(await sent).toMatchObject({ ok });
        expect(draft.mock.calls.filter(([, req]) => req.op === "write")).toHaveLength(ok || events.skipEcho ? 1 : 0);
        expect(draft.mock.calls.filter(([, req]) => req.op === "read")).toHaveLength(ok && provider !== "claude" ? 1 : 0);
        expect(enters()).toBe(ok ? 1 : 0);
        if (scene.endsWith("超时")) {
          expect(holdReply).toHaveBeenCalledOnce();
          expect(holdReply).toHaveBeenCalledWith("example", "pty-example", expect.objectContaining({ text }), events.skipEcho ? "sendPartial" : "sendUnsent");
        } else expect(holdReply).not.toHaveBeenCalled();
        expect(showNotice).not.toHaveBeenCalled();
        expect(readDraft()).toBe("待发送正文");
      } finally { tm.disposeAll(false); }
    });
  });

  it.each(["表情", "超长"])("Antigravity 拒收%s时仅提示一次来源和原文，不重试、不触碰草稿", async reason => {
    const { app, tm, showNotice, readDraft, filled, enters } = createStatusHarness("antigravity", undefined, false);
    const text = reason === "表情" ? "结果🌸\n第二行" : "文".repeat(64000);
    try {
      const result = app.deliverControl("pty-example", { op: "deliver", mode: "reply", event: "done", label: "审查", text }, async () => true);
      await vi.advanceTimersByTimeAsync(10000);
      expect(await result).toMatchObject({ ok: false, deferred: false, error: "sendFailed" });
      expect(showNotice.mock.calls).toEqual([[{ title: "projects:aiControlUnsent", message: "审查\n" + text }]]);
      expect(filled()).toBe(0);
      expect(enters()).toBe(0);
      expect(readDraft()).toBe("待发送正文");
    } finally { tm.disposeAll(false); }
  });

  it.each([
    ["claude", ["✻ 正在处理… (esc to interrupt)", "──────", "❯", "──────", "? for shortcuts"], true],
    ["codex", ["Working (esc to interrupt)", "──────", "› Build anything", "──────"], true],
    ["gemini", ["Thinking... (esc to cancel, 5s)", "▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀", "sandbox /model"], true],
    ["grok", ["esc to stop", "╭──────╮", "│ ❯  │", "╰── Demo (low) ──╯"], true],
    ["antigravity", ["", "──────", ">", "──────", "esc to cancel"], true],
    ["claude", ["esc to interrupt", "──────", "❯ 已有文字", "──────", "? for shortcuts"], false],
    ["claude", ["Enter to confirm", "──────", "❯", "──────", "? for shortcuts"], false],
  ] as const)("%s 联动回车后画面先于计时器进入工作状态，手动跟发只认空框 %j", async (provider, screen, ready) => {
    const { app, tm, events, readDraft, enters, setState } = createStatusHarness(provider, [...screen]);
    if (provider === "codex") setState("idle");
    let manual: Promise<boolean> | undefined;
    events.filled = count => { if (count === 1) manual = app.sendCommand(); };
    try {
      const text = provider === "claude" ? "第一行\n第二行\n第三行\n第四行" : "完成";
      const reply = app.deliverControl("pty-example", { op: "deliver", mode: "reply", event: "done", label: "审查", text }, async () => true);
      await vi.advanceTimersByTimeAsync(10000);
      expect(await reply).toMatchObject({ ok: true });
      expect(await manual).toBe(ready);
      expect(enters()).toBe(ready ? 2 : 1);
      expect(readDraft()).toBe(ready ? "" : "待发送正文");
    } finally { tm.disposeAll(false); }
  });

  it.each(["已提交", "撤权后有残留", "撤权后尚未回显"])("联动写入时手动发送，成功才分开发，残留半句不拼接（%s）", async scene => {
    const { app, tm, events, readDraft, filled, enters } = createStatusHarness("claude");
    const revoked = scene !== "已提交";
    events.skipEcho = scene === "撤权后尚未回显";
    let manual: Promise<boolean> | undefined;
    events.filled = count => { if (count === 1) manual = app.sendCommand(); };
    try {
      const reply = app.deliverControl("pty-example", { op: "deliver", mode: "reply", event: "done", label: "审查", text: "完成" }, async () => !revoked || !filled());
      await vi.advanceTimersByTimeAsync(10000);
      expect(await reply).toMatchObject(revoked ? { ok: false, state: "unknown" } : { ok: true });
      expect(await manual).toBe(!revoked);
      expect(filled()).toBe(revoked ? 1 : 2);
      expect(enters()).toBe(revoked ? 0 : 2);
      expect(readDraft()).toBe(revoked ? "待发送正文" : "");
    } finally { tm.disposeAll(false); }
  });

  /** 联动在授权确认期间改变状态。预约没有授权确认，在正文进入输入框后改变。 */
  async function sendWhile(path: "助手" | "粘贴", stage: "放行前" | "回车前", state: string, scheduled?: "codex" | "claude") {
    const { app, tm, setState, events, filled, enters } = createStatusHarness(scheduled);
    let sending = false, calls = 0;
    const send = tm.sendTextAndEnter.bind(tm);
    vi.spyOn(tm, "sendTextAndEnter").mockImplementation((...args) => { sending = true; return send(...args); });
    /** 助手路径依次确认打开、放行和回车，粘贴路径只确认粘贴和回车。 */
    const authorized = async () => {
      if (sending && ++calls === (stage === "放行前" ? 1 : path === "助手" ? 3 : 2)) setState(state);
      return true;
    };
    const text = path === "助手" ? "第一项\n第二项" : "核对";
    // Codex 走助手时写入后还会回读一次，正文都已在输入框里。
    if (scheduled) events.filled = count => { if (count === (path === "助手" && scheduled === "codex" ? 2 : 1)) setState(state); };
    const result = scheduled ? app.sendCommand({ ...scheduledTask(), providerId: scheduled, text, attachmentPaths: [] })
      : app.deliverControl("pty-example", { op: "deliver", mode: "send", tabId: "example", label: "", text, activeTurn: 1 }, authorized);
    await vi.advanceTimersByTimeAsync(20000);
    const outcome = { result: await result, filled: filled(), enters: enters() };
    tm.disposeAll(false);
    return outcome;
  }

  it.each(["助手", "粘贴"] as const)("%s发送中一直正常工作，补充消息只提交一次", async path => {
    expect(await sendWhile(path, "回车前", "working")).toMatchObject({ result: { ok: true, state: "submitted" }, enters: 1 });
  });

  it.each([["codex", "助手", "blocked", 0], ["codex", "粘贴", "blocked", 0], ["claude", "助手", "blocked", 0], ["claude", "粘贴", "blocked", 0],
    ["codex", "助手", "error", 1], ["codex", "粘贴", "error", 1]] as const)("%s 预约经%s发送，回车前变为 %s 时回车 %i 次", async (provider, path, state, enters) => {
    // 出错后按时续发是预约的正常用法，只有审批菜单不能被回车确认。
    const sent = await sendWhile(path, "回车前", state, provider);
    expect(sent).toMatchObject({ result: !!enters, enters });
    expect(sent.filled).toBeGreaterThan(0);
  });

  it.each([["codex", "助手"], ["codex", "粘贴"], ["claude", "助手"], ["claude", "粘贴"]] as const)("%s 到点时停在审批，预约经%s等审批解除后只发一次，循环继续", async (provider, path) => {
    const { app, tm, setState, filled, enters } = createStatusHarness(provider);
    let notify = (_tasks: ScheduledMessage[]) => {};
    const queue = new ScheduledMessageQueue(() => true, () => notify(queue.list()));
    const claim = vi.fn(async (id: string) => queue.claim(id, 1));
    (window as any).host.scheduledMessages = { claim, list: async () => ({ ok: true, tasks: queue.list() }),
      finish: async (id: string, success: boolean) => queue.finish(id, 1, success), onChanged: (listener: typeof notify) => { notify = listener; return () => {}; } };
    const { id: _id, status: _status, ...input } = scheduledTask();
    expect(queue.save({ ...input, providerId: provider, attachmentPaths: [], text: path === "助手" ? "第一项\n第二项" : "核对",
      scheduledAt: Date.now() + 2000, repeatEveryMs: 60_000, repeatEnd: { mode: "count", count: 2 } }).ok).toBe(true);
    const tick = setInterval(() => queue.tick(), 500);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    await act(async () => root.render(createElement(app.Subscriber)));
    setState("blocked");
    await wait(20_000);
    expect(queue.list()).toMatchObject([{ status: "due" }]);
    expect(claim).not.toHaveBeenCalled();
    expect(filled()).toBe(0);
    setState(provider === "codex" ? "working" : "done");
    await wait(20_000);
    expect(enters()).toBe(1);
    expect(queue.list()).toMatchObject([{ status: "pending", sentCount: 1 }]);
    // 到点状态在上一段等待结束时才渲染，再等一段才会发出。
    await wait(60_000);
    await wait(20_000);
    expect(enters()).toBe(2);
    expect(queue.list()).toEqual([]);
    clearInterval(tick);
    act(() => root.unmount());
    vi.unstubAllGlobals();
    tm.disposeAll(false);
  });

  it.each((["助手", "粘贴"] as const).flatMap(path => (["放行前", "回车前"] as const).flatMap(stage =>
    ["blocked", "error"].map(state => [path, stage, state] as const))))("联动经%s发送，%s变为 %s 时停止", async (path, stage, state) => {
    const sent = await sendWhile(path, stage, state);
    expect(sent.enters).toBe(0);
    if (stage === "放行前") expect(sent).toMatchObject({ filled: 0, result: { ok: false, error: expect.stringMatching(/^Not sent/) } });
    else expect(sent.result).toMatchObject({ ok: false, state: "unknown" });
  });
});
