// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { buildPathChipFromPath, mergePathChips } from "@/components/ui/path-chips-input";
import { createConsoleInputStore } from "@/lib/console-input-store";

// 直接执行应用里的菜单回调，避免在测试里复制视图切换逻辑。
const source = ts.createSourceFile("App.tsx", readFileSync("web/src/App.tsx", "utf8"), ts.ScriptTarget.Latest, true);
const actions = new Map<string, string>();

/** 提取菜单操作和索引移除回调，不加载桌面宿主。 */
function collectActions(node: ts.Node): void {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer &&
    ["referencePathInActiveInput", "referenceHistorySessionInActiveInput", "referenceProjectInActiveInput",
      "applyDeletedHistoryResults", "removeOne", "requestResume"].includes(node.name.text)) {
    actions.set(node.name.text, `const ${node.getText(source)};`);
    return;
  }
  ts.forEachChild(node, collectActions);
}
collectActions(source);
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
  };
  const run = new Function(...Object.keys(deps), `${code}\nreturn { ${[...actions.keys()]} };`)(...Object.values(deps));
  return { run, deps, input };
}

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
