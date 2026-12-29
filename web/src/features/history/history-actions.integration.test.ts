// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { buildPathChipFromPath, mergePathChips } from "@/components/ui/path-chips-input";
import { createConsoleInputStore } from "@/lib/console-input-store";
import { historySessionLabel } from "../../../../electron/agentSessions/shared/sessionLabel";
import { inferSessionUuid, isLinkedWorktree, isUuidLike, isWindowsLike, toWindowsResumePath } from "@/app/app-shared";
import { buildCmdCall, buildPowerShellCall, isCmdTerminal, splitCommandLineToArgv } from "@/lib/shell";
import { toWSLForInsert } from "@/lib/wsl";
import { injectCodexTraceEnv } from "@/providers/codex/commands";
import { buildClaudeResumeStartupCmd } from "@/providers/claude/commands";
import { buildGeminiResumeStartupCmd } from "@/providers/gemini/commands";
import { buildAntigravityResumeStartupCmd } from "@/providers/antigravity/commands";
import { buildGrokResumeStartupCmd } from "@/providers/grok/commands";

// 直接执行应用里的菜单回调，避免在测试里复制视图切换逻辑。
const source = ts.createSourceFile("App.tsx", readFileSync("web/src/App.tsx", "utf8"), ts.ScriptTarget.Latest, true);
const actions = new Map<string, string>();

/** 提取菜单操作和索引移除回调，不加载桌面宿主。 */
function collectActions(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
    ["referencePathsInActiveInput", "referenceHistorySessionsInActiveInput", "referenceTabHistory", "referenceProjectInActiveInput", "copyHistoryPaths",
      "applyDeletedHistoryResults", "removeOne", "requestResume", "buildResumeStartup", "canRecoverTab", "recoverEngineTab", "executeResume"].includes(node.name.text)) {
    actions.set(node.name.text, `const ${node.getText(source)};`);
    return;
  }
  ts.forEachChild(node, collectActions);
}
collectActions(source);
const resumeSource = actions.get("executeResume")!;
actions.delete("executeResume");
const code = ts.transpileModule([...actions.values()].join("\n"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

const session = { id: "first", filePath: "/examples/first.jsonl" };
const other = { id: "second", filePath: "/examples/second.jsonl" };
const terminal = { id: "terminal", providerId: "codex" };

/** 用独立的输入存储记录引用，监视菜单是否擅自切换视图。 */
function setup({ tabs = [terminal], layout = "split", centerMode = "history", selectedHistoryId = session.id }: {
  tabs?: { id: string; kind?: string; providerId?: string }[];
  layout?: string;
  centerMode?: string;
  selectedHistoryId?: string;
} = {}) {
  const input = createConsoleInputStore({ chipsByTab: {}, draftByTab: { terminal: "草稿" } });
  const deps = {
    window: { host: { utils: { normalizePathForClipboard: vi.fn(), copyText: vi.fn().mockResolvedValue({ ok: true }) } } },
    useCallback: (fn: unknown) => fn, t: (key: string) => key, showNotice: vi.fn(),
    tabs, tabsForProject: [...tabs, { id: "detached" }], activeTabId: tabs[0]?.id,
    prefetchHistoryForTab: vi.fn(), referenceHistorySessionsRef: { current: vi.fn() },
    centerMode, resolvedHistoryDetailLayout: { mode: layout },
    requestAnimationFrame: (fn: () => void) => fn(),
    selectedProjectId: "current", selectedProject: {}, projectPathStyle: "absolute",
    getTabExecEnv: () => ({ terminal: "wsl" }), isLinkedWorktree,
    getDirNodeLabel: (project: { name: string }) => "备注-" + project.name,
    gitInfoByProjectId: {
      root: { isWorktree: true, isRepoRoot: true, dir: "/examples/project", mainWorktree: "/examples/Project/" },
      branch: { isWorktree: true, isRepoRoot: true, dir: "/examples/branch", mainWorktree: "/examples/project" },
      nested: { isWorktree: true, isRepoRoot: false, dir: "/examples/branch/src", mainWorktree: "/examples/project" },
    },
    buildPathChipFromPath, mergePathChips, historySessionLabel, setChipsByTab: input.setChipsByTab,
    setCenterMode: vi.fn(), setHistoryDetailLayoutMode: vi.fn(), setActiveTab: vi.fn(), scheduleFocusForTab: vi.fn(),
    selectedHistoryId, setSelectedHistoryId: vi.fn(), setSelectedHistoryDir: vi.fn(),
    historyScopeDescriptor: { cacheKey: "current", effectiveScope: "all_sessions" },
    cacheKey: "current", historyBrowsePageRef: { current: {} }, setHistoryCache: vi.fn(),
    setHistorySessions: (update: (items: typeof session[]) => typeof session[]) => update([session, other]),
    removeHistorySearchSessions: vi.fn(), historyTimelineGroupKey: () => "today",
    pendingResumeRequestKeysRef: { current: new Set() }, canResumeHistorySession: () => true,
    resolveResumeEnv: () => ({}), syncHistoryTargetProjectSelection: vi.fn(),
    resolveHistoryActionTargetAsync: async () => ({ project: { id: "target" }, projectMatch: {} }),
    executeResume: vi.fn().mockResolvedValue("ok"),
    resolveHistoryProviderId: () => "codex", codexCmd: "codex --yolo", codexTraceEnabled: false,
    inferSessionUuid, isUuidLike, isWindowsLike, toWindowsResumePath, toWSLForInsert, injectCodexTraceEnv,
    buildCmdCall, buildPowerShellCall, isCmdTerminal, splitCommandLineToArgv,
  };
  const run = new Function(...Object.keys(deps), `${code}\nreturn { ${[...actions.keys()]} };`)(...Object.values(deps));
  return { run, deps, input };
}

it.each(["pwsh", "windows", "cmd", "wsl"])("%s 新版续聊只按 ID 启动一次，旧记录仍按文件恢复", (mode) => {
  const { run } = setup();
  const resumeId = "12345678-1234-1234-1234-123456789abc";
  const modern = run.buildResumeStartup({ resumeId, resumeMode: "modern" }, session.filePath, mode);
  expect(modern.strategy).toBe("resume");
  expect(modern.startupCmd).toContain(resumeId);
  expect(modern.startupCmd).not.toContain("experimental_resume");
  const legacy = run.buildResumeStartup({ resumeId, resumeMode: "legacy" }, session.filePath, mode);
  expect(legacy.startupCmd).toContain("experimental_resume");
});

it.each(["pwsh", "windows", "cmd", "wsl"] as const)("%s 下 Claude 崩溃后不会再启动最近的其他会话", (terminalMode) => {
  const cmd = buildClaudeResumeStartupCmd({ cmd: "claude", terminalMode, sessionId: "first" });
  expect(cmd).toContain("--resume");
  expect(cmd).toContain("first");
  expect(cmd).not.toContain("--continue");
  expect(buildClaudeResumeStartupCmd({ cmd: "claude", terminalMode, sessionId: null })).toContain("--continue");
});

/** 运行真实续聊和崩溃恢复入口，模拟宿主返回新终端。 */
function setupRecovery(providerId = "codex") {
  const { deps: base, input } = setup();
  const resumeId = "12345678-1234-1234-1234-123456789abc";
  const tab = { ...terminal, providerId, name: "手动命名", historySessionId: resumeId, engineExitCode: 37, admin: true };
  const project = { id: "original", winPath: "/examples" };
  const context = { tabId: tab.id, tab, project, signature: resumeId };
  const openWSLConsole = vi.fn(async () => ({ id: "new" }));
  const close = vi.fn();
  const { executeResume: _mock, ...shared } = base;
  const deps = {
    ...shared, window: { host: { pty: { openWSLConsole, close }, utils: { pathExists: async () => ({ ok: true, exists: true }) } } },
    getTabExecEnv: () => ({ terminal: "pwsh", distro: "" }),
    resolveHistoryTabLookupContext: vi.fn(() => context), currentWindowId: "main", isTabOwnedByWindow: vi.fn(() => true),
    prefetchHistoryForTab: vi.fn().mockResolvedValue({ match: { ...session, providerId, resumeId, resumeMode: "modern" } }),
    resolveHistoryProviderId: () => providerId, providerItemById: {}, resolveProvider: () => ({ startupCmd: providerId }),
    buildClaudeResumeStartupCmd, buildGeminiResumeStartupCmd, buildAntigravityResumeStartupCmd, buildGrokResumeStartupCmd,
    setRecoveringTabs: vi.fn(), agentSessionIdByTabRef: { current: {} }, tabsByProjectRef: { current: { original: [tab] } },
    setTabsByProject: vi.fn(), normalizeTerminalMode: (mode: string) => mode, wslDistro: "example",
    resolveResumeEnv: () => ({ terminal: "pwsh", distro: "" }),
    resolveVisibleProviderEnv: vi.fn(async (_id: string, env: unknown) => env), checkProviderCliBeforeLaunch: async () => true,
    buildConsoleTabNameForEnv: () => "终端", historyTabTitle: vi.fn(), historyCustomTitlesRef: { current: new Map() },
    historyCustomTitleKey: vi.fn(), allocateTabNumber: vi.fn().mockResolvedValue(2), registerTabProject: vi.fn(),
    buildProviderBaseStartupCmd: () => "codex", buildProviderLaunchEnv: async () => ({}), canChooseModel: () => true,
    notifyPtyFallbackIfNeeded: async () => {}, tabExecEnvByTabRef: { current: {} }, geminiWindowsEditorReadyByTabRef: { current: {} },
    geminiWslEditorReadyByTabRef: { current: {} }, geminiExternalEditorShortcutByTabRef: { current: {} },
    ptyByTabRef: { current: {} }, ptyAliveRef: { current: {} }, setPtyByTab: vi.fn(), setPtyAlive: vi.fn(),
    tm: { disposeTab: vi.fn(), setPty: vi.fn(), scrollToBottom: vi.fn() }, registerPtyForTab: vi.fn(),
    armResumeCompletionGuard: vi.fn(), markProjectUsed: vi.fn(),
  };
  const resume = ts.transpileModule(resumeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const { recoverEngineTab, requestResume } = new Function(...Object.keys(deps), `${code}\n${resume}\nreturn { recoverEngineTab, requestResume };`)(...Object.values(deps));
  return { recover: recoverEngineTab, requestResume, deps, input, openWSLConsole, close, tab };
}

it("AI 后台续聊立即绑定目标，保留前台项目、焦点和环境偏好", async () => {
  const { requestResume, deps, openWSLConsole } = setupRecovery();
  const resumeId = "abcdef12-1234-1234-1234-123456789abc";
  const control = { projectId: "target", tabId: "background", valid: async () => true };
  expect(await requestResume({ ...session, resumeId, resumeMode: "modern" }, "internal", { control })).toBe("ok");
  expect(openWSLConsole).toHaveBeenCalledWith(expect.objectContaining({ aiSession: "child", startupCmd: expect.stringContaining(resumeId) }));
  expect(deps.resolveVisibleProviderEnv).toHaveBeenCalledWith("codex", expect.anything(), { persist: false, updateState: false });
  expect(deps.tabsByProjectRef.current).toMatchObject({ target: [{ id: control.tabId, historySessionId: resumeId }] });
  expect(deps.ptyByTabRef.current).toEqual({ background: "new" });
  expect(deps.registerPtyForTab).toHaveBeenCalledWith(control.tabId, "new");
  for (const change of [deps.setActiveTab, deps.setCenterMode, deps.scheduleFocusForTab, deps.syncHistoryTargetProjectSelection])
    expect(change).not.toHaveBeenCalled();
});

it("AI 续聊启动期间失去授权时关闭新终端，不留下标签", async () => {
  const { requestResume, deps, openWSLConsole, close, tab } = setupRecovery();
  let allowed = true;
  const control = { projectId: "target", tabId: "background", valid: async () => allowed };
  openWSLConsole.mockImplementationOnce(async () => {
    allowed = false;
    return { id: "abandoned" };
  });
  expect(await requestResume({ ...session, resumeId: tab.historySessionId, resumeMode: "modern" }, "internal", { control })).toBe("cancelled");
  expect(close).toHaveBeenCalledWith("abandoned");
  expect(deps.setTabsByProject).not.toHaveBeenCalled();
  expect(deps.registerPtyForTab).not.toHaveBeenCalled();
});

it.each(["codex", "claude", "gemini", "antigravity", "grok"])("%s 连续点恢复只在原标签启动一次，保留项目、环境、名称与草稿", async providerId => {
  const { recover, deps, input, openWSLConsole, tab } = setupRecovery(providerId);
  await Promise.all([recover(tab.id), recover(tab.id)]);
  expect(openWSLConsole).toHaveBeenCalledOnce();
  expect(openWSLConsole).toHaveBeenCalledWith(expect.objectContaining({
    terminal: "pwsh", winPath: "/examples", admin: true, startupCmd: expect.stringContaining(tab.historySessionId),
  }));
  expect(deps.tm.setPty).toHaveBeenCalledWith(tab.id, "new");
  expect(deps.tabsByProjectRef.current.original).toEqual([{ ...tab, engineExitCode: undefined }]);
  expect(deps.setActiveTab).not.toHaveBeenCalled();
  expect(input.current.draftByTab.terminal).toBe("草稿");
});

it("没有会话编号时不猜测，恢复期间转移标签时释放新终端", async () => {
  const { recover, deps, close, openWSLConsole, tab } = setupRecovery();
  const id = tab.historySessionId;
  tab.historySessionId = "";
  await recover(tab.id);
  expect(deps.prefetchHistoryForTab).not.toHaveBeenCalled();
  expect(deps.showNotice).toHaveBeenCalledWith("terminal:historySessionNotFound");
  tab.historySessionId = id;
  openWSLConsole.mockImplementationOnce(async () => {
    deps.isTabOwnedByWindow.mockReturnValue(false);
    return { id: "abandoned" };
  });
  await recover(tab.id);
  expect(close).toHaveBeenCalledWith("abandoned");
  expect(deps.tm.setPty).not.toHaveBeenCalled();
  expect(tab.engineExitCode).toBe(37);
});

it("引用不同引擎的会话时保留预览和原文件路径，不把消息正文放入附件", async () => {
  const { run, input } = setup();
  await run.referenceHistorySessionsInActiveInput([
    { ...session, providerId: "claude", title: "旧标题", preview: "关键预览", messages: [{ text: "详情" }] },
    { ...other, providerId: "codex", title: "自动标题" },
  ]);
  const chips = input.current.chipsByTab.terminal;
  expect(chips.map(chip => chip.reference)).toEqual([
    { kind: "history", providerId: "claude", id: session.id, title: "关键预览" },
    { kind: "history", providerId: "codex", id: other.id, title: "自动标题" },
  ]);
  expect(chips.map(chip => chip.wslPath)).toEqual([session.filePath, other.filePath]);
});

it("仅附加工作树根目录使用分支图标，展示备注不改变路径和目录名", () => {
  const { run, input, deps } = setup();
  for (const [id, { dir }] of Object.entries(deps.gitInfoByProjectId))
    run.referenceProjectInActiveInput({ id, name: id, wslPath: dir });
  const chips = input.current.chipsByTab.terminal;
  expect(chips.map(chip => chip.reference)).toEqual([
    { kind: "project", id: "root", title: "备注-root" },
    { kind: "worktree", id: "branch", title: "备注-branch" },
    { kind: "project", id: "nested", title: "备注-nested" },
  ]);
  expect(chips[1]).toMatchObject({ wslPath: "/examples/branch", fileName: "branch", isDir: true });
});

it.each(["split", "full"])("%s 引用历史和目录只追加附件，保留草稿和当前详情", async (layout) => {
  const { run, deps, input } = setup({ layout });
  await run.referenceHistorySessionsInActiveInput([session]);
  await run.referenceProjectInActiveInput({ id: "root", name: "project", winPath: "/examples/project" });
  await run.referenceHistorySessionsInActiveInput([session, other, other]);
  expect(input.current.chipsByTab.terminal.map(chip => chip.fileName)).toEqual(["first.jsonl", "project", "second.jsonl"]);
  expect(input.current.draftByTab.terminal).toBe("草稿");
  expect(deps.setCenterMode).not.toHaveBeenCalled();
  expect(deps.setHistoryDetailLayoutMode).not.toHaveBeenCalled();
  expect(deps.setSelectedHistoryId).not.toHaveBeenCalled();
  expect(deps.setActiveTab).not.toHaveBeenCalled();
  expect(deps.scheduleFocusForTab).toHaveBeenCalledTimes(layout === "split" ? 3 : 0);
});

it("批量复制按列表顺序每行一条，转换失败的路径保留原文", async () => {
  const { run, deps } = setup();
  const utils = deps.window.host.utils;
  utils.normalizePathForClipboard.mockResolvedValueOnce({ ok: true, path: "/normalized/first.jsonl" })
    .mockRejectedValueOnce(new Error("unavailable"));
  await run.copyHistoryPaths([session, other]);
  expect(utils.copyText).toHaveBeenCalledOnce();
  expect(utils.copyText).toHaveBeenCalledWith("/normalized/first.jsonl\n/examples/second.jsonl");
});

it("工作台旁的详情跟随原标签，引用写入本窗口的普通终端", async () => {
  const { run, deps, input } = setup({ tabs: [{ id: "git", kind: "git" }, terminal] });
  await run.referenceHistorySessionsInActiveInput([session]);
  expect(input.current.chipsByTab.terminal).toHaveLength(1);
  expect(deps.setActiveTab).not.toHaveBeenCalled();
  expect(deps.scheduleFocusForTab).not.toHaveBeenCalled();
});

it("未打开详情时，从工作台引用仍会切到接收附件的终端", async () => {
  const { run, deps, input } = setup({ tabs: [{ id: "git", kind: "git" }, terminal], centerMode: "console" });
  await run.referenceHistorySessionsInActiveInput([session, other]);
  expect(input.current.chipsByTab.terminal.map(chip => chip.fileName)).toEqual(["first.jsonl", "second.jsonl"]);
  expect(deps.setActiveTab).toHaveBeenCalledOnce();
  expect(deps.setActiveTab).toHaveBeenCalledWith(terminal.id, expect.anything());
  expect(deps.scheduleFocusForTab).toHaveBeenCalledOnce();
});

it("标签菜单重新查询其绑定的历史，完成后按最新页面状态引用", async () => {
  const { run, deps } = setup();
  deps.prefetchHistoryForTab.mockResolvedValue({ match: session });
  const stale = deps.referenceHistorySessionsRef.current;
  const latest = vi.fn();
  const pending = run.referenceTabHistory("other-tab");
  // 查询期间切换标签或打开详情会触发重新渲染，旧回调不能再使用。
  deps.referenceHistorySessionsRef.current = latest;
  await pending;
  expect(deps.prefetchHistoryForTab).toHaveBeenCalledWith("other-tab", true);
  expect(latest).toHaveBeenCalledWith([session]);
  expect(stale).not.toHaveBeenCalled();
  expect(deps.showNotice).not.toHaveBeenCalled();
});

it("标签绑定的历史找不到或读取失败时提示用户，不追加附件", async () => {
  const { run, deps } = setup();
  deps.prefetchHistoryForTab.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("unavailable"));
  await run.referenceTabHistory("other-tab");
  await run.referenceTabHistory("other-tab");
  expect(deps.showNotice.mock.calls).toEqual([["terminal:historySessionNotFound"], ["terminal:historySessionLoadFailed"]]);
  expect(deps.referenceHistorySessionsRef.current).not.toHaveBeenCalled();
});

it("本窗口没有终端时提示用户，不向其他窗口写入引用", async () => {
  const { run, deps, input } = setup({ tabs: [] });
  expect(await run.referenceHistorySessionsInActiveInput([session, other])).toBe(false);
  expect(deps.showNotice).toHaveBeenCalledOnce();
  expect(input.current.chipsByTab).toEqual({});
  expect(deps.setCenterMode).not.toHaveBeenCalled();
});

it.each(["menu", "index"])("%s 删除选中记录时更新选择，不强制打开详情", (via) => {
  const { run, deps } = setup();
  if (via === "menu") run.applyDeletedHistoryResults([{ ...session, ok: true }], session, "today");
  else run.removeOne(session.filePath);
  expect(deps.setSelectedHistoryId).toHaveBeenCalledWith(other.id);
  expect(deps.setCenterMode).not.toHaveBeenCalled();
});

it("当前详情不在已加载的分页中时，移除其他记录不改变选择", () => {
  const { run, deps } = setup({ selectedHistoryId: "outside-page" });
  run.removeOne(other.filePath);
  run.applyDeletedHistoryResults([{ ...other, ok: true }], other, "today");
  expect(deps.setSelectedHistoryId).not.toHaveBeenCalled();
  expect(deps.setCenterMode).not.toHaveBeenCalled();
});

it.each([false, true])("只有应用内继续会话才切换项目，管理员模式 %s", async (admin) => {
  const { run, deps } = setup();
  await run.requestResume(session, "external", { admin });
  expect(deps.executeResume).toHaveBeenCalledOnce();
  expect(deps.syncHistoryTargetProjectSelection).not.toHaveBeenCalled();
  deps.executeResume.mockResolvedValueOnce("error");
  await run.requestResume(session, "internal", { admin });
  expect(deps.syncHistoryTargetProjectSelection).not.toHaveBeenCalled();
  await run.requestResume(session, "internal", { admin });
  expect(deps.syncHistoryTargetProjectSelection).toHaveBeenCalledOnce();
});
