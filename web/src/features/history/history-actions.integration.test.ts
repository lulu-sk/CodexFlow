// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { buildPathChipFromPath, mergePathChips } from "@/components/ui/path-chips-input";
import { createConsoleInputStore } from "@/lib/console-input-store";
import { inferSessionUuid, isUuidLike, isWindowsLike, toWindowsResumePath } from "@/app/app-shared";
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
    ["referencePathInActiveInput", "referenceHistorySessionInActiveInput", "referenceProjectInActiveInput",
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
    useCallback: (fn: unknown) => fn, t: (key: string) => key, showNotice: vi.fn(),
    tabs, tabsForProject: [...tabs, { id: "detached" }], activeTabId: tabs[0]?.id,
    centerMode, resolvedHistoryDetailLayout: { mode: layout },
    requestAnimationFrame: (fn: () => void) => fn(),
    selectedProjectId: "current", selectedProject: {}, projectPathStyle: "absolute",
    getTabExecEnv: () => ({ terminal: "wsl" }), probeWinPathKind: vi.fn(),
    buildPathChipFromPath, mergePathChips, setChipsByTab: input.setChipsByTab,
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

/** 在原标签内运行实际的续聊入口，模拟宿主返回新终端。 */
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
    resolveVisibleProviderEnv: async (_id: string, env: unknown) => env, checkProviderCliBeforeLaunch: async () => true,
    buildProviderBaseStartupCmd: () => "codex", buildProviderLaunchEnv: async () => ({}), canChooseModel: () => true,
    notifyPtyFallbackIfNeeded: async () => {}, tabExecEnvByTabRef: { current: {} }, geminiWindowsEditorReadyByTabRef: { current: {} },
    geminiWslEditorReadyByTabRef: { current: {} }, geminiExternalEditorShortcutByTabRef: { current: {} },
    ptyByTabRef: { current: {} }, ptyAliveRef: { current: {} }, setPtyByTab: vi.fn(), setPtyAlive: vi.fn(),
    tm: { disposeTab: vi.fn(), setPty: vi.fn(), scrollToBottom: vi.fn() }, registerPtyForTab: vi.fn(),
    armResumeCompletionGuard: vi.fn(), markProjectUsed: vi.fn(),
  };
  const resume = ts.transpileModule(resumeSource, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const recover = new Function(...Object.keys(deps), `${code}\n${resume}\nreturn recoverEngineTab;`)(...Object.values(deps));
  return { recover, deps, input, openWSLConsole, close, tab };
}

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

it.each(["split", "full"])("%s 引用历史和目录只追加附件，保留草稿和当前详情", async (layout) => {
  const { run, deps, input } = setup({ layout });
  await run.referenceHistorySessionInActiveInput(session);
  await run.referenceProjectInActiveInput({ winPath: "/examples/project" });
  await run.referenceHistorySessionInActiveInput(session);
  expect(input.current.chipsByTab.terminal.map(chip => chip.fileName)).toEqual(["first.jsonl", "project"]);
  expect(input.current.draftByTab.terminal).toBe("草稿");
  expect(deps.setCenterMode).not.toHaveBeenCalled();
  expect(deps.setHistoryDetailLayoutMode).not.toHaveBeenCalled();
  expect(deps.setSelectedHistoryId).not.toHaveBeenCalled();
  expect(deps.setActiveTab).not.toHaveBeenCalled();
  expect(deps.scheduleFocusForTab).toHaveBeenCalledTimes(layout === "split" ? 3 : 0);
});

it("工作台旁的详情跟随原标签，引用写入本窗口的普通终端", async () => {
  const { run, deps, input } = setup({ tabs: [{ id: "git", kind: "git" }, terminal] });
  await run.referenceHistorySessionInActiveInput(session);
  expect(input.current.chipsByTab.terminal).toHaveLength(1);
  expect(deps.setActiveTab).not.toHaveBeenCalled();
  expect(deps.scheduleFocusForTab).not.toHaveBeenCalled();
});

it("未打开详情时，从工作台引用仍会切到接收附件的终端", async () => {
  const { run, deps, input } = setup({ tabs: [{ id: "git", kind: "git" }, terminal], centerMode: "console" });
  await run.referenceHistorySessionInActiveInput(session);
  expect(input.current.chipsByTab.terminal).toHaveLength(1);
  expect(deps.setActiveTab).toHaveBeenCalledWith(terminal.id, expect.anything());
  expect(deps.scheduleFocusForTab).toHaveBeenCalledOnce();
});

it("本窗口没有终端时提示用户，不向其他窗口写入引用", async () => {
  const { run, deps, input } = setup({ tabs: [] });
  expect(await run.referenceHistorySessionInActiveInput(session)).toBe(false);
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
