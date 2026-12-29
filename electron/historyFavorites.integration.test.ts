// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { createHistoryFavoriteMatcher } from "./historyFavorites";
import { createHistoryScopeMatcher } from "./historyScope";
import { findClaudeAgentParentFile, geminiAgentParent, historyPageParents, linkAgentSessions } from "./agentSessions/shared/relations";
import { selectCurrentHistorySummaries } from "./codexRollout";
import { normalizeDirKeyScopeValue } from "./agentSessions/shared/path";
import { HISTORY_SESSION_SEARCH_LIMIT, matchesHistorySessionSummary } from "./agentSessions/shared/sessionSearch";
import { compareHistoryPageCursors, findHistoryPageStart, getHistoryPageCursor } from "./agentSessions/shared/sessionPagination";
import { parseAntigravitySessionFile } from "./agentSessions/antigravity/parser";
import { parseClaudeSessionFile } from "./agentSessions/claude/parser";
import { getSqliteDatabaseConstructor, readAntigravityIndexedDate } from "./agentSessions/antigravity/transcript";
import { parseGrokSessionFile, readGrokSummaryDate } from "./agentSessions/grok/parser";
import { observeHistoryFile } from "./indexer";
import { historyCustomTitleKey, historySessionLabel } from "./agentSessions/shared/sessionLabel";
import { isWslSharePath } from "./wslAccessPolicy";

/** 提取真实 IPC 注册语句，在隔离依赖中执行，避免测试启动 Electron 或访问本机历史。 */
function loadHistoryHandler(channel: string, dependencies: Record<string, unknown>) {
  const source = fs.readFileSync(path.resolve("electron/main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const statement = ast.statements.find((node) => {
    if (!ts.isExpressionStatement(node) || !ts.isCallExpression(node.expression)) return false;
    const expression = node.expression;
    return expression.expression.getText(ast) === "ipcMain.handle"
      && ts.isStringLiteral(expression.arguments[0]) && expression.arguments[0].text === channel;
  });
  if (!statement) throw new Error(`缺少 IPC 注册：${channel}`);
  let handler!: (event: unknown, args: Record<string, unknown>) => Promise<any>;
  const context = { ...dependencies, ipcMain: { handle: (_channel: string, callback: typeof handler) => { handler = callback; } } };
  const scope = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "historyVisibility");
  const compiled = ts.transpileModule((scope?.getText(ast) ?? "") + statement.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function(...Object.keys(context), compiled)(...Object.values(context));
  return handler;
}

/** 为真实列表处理器提供隔离的索引与历史扫描依赖。 */
function createListHandler(indexed: boolean, overrides: Record<string, unknown> = {}) {
  const sessions = Array.from({ length: 700 }, (_, index) => ({
    providerId: "codex", id: `session-${index}`, filePath: `/sessions/${index}.jsonl`,
    title: `Session ${index}`, date: 1000 - index, dirKey: "/workspace/project",
  }));
  const favorites = [sessions[650], sessions[680]].map((session) => ({ ...session, addedAt: 1 }));
  const listHistory = vi.fn(async (_project, options) => {
    const start = findHistoryPageStart(sessions, options.after);
    return sessions.slice(start, options.limit ? start + options.limit : undefined);
  });
  const emptyRoots = async () => [];
  let indexedSessions = indexed ? sessions : [];
  let indexComplete = indexed;
  const searchHistoryBodies = vi.fn(async (_dbPath, _query, _sources) => ({ positions: [0], status: "ready" }));
  const handler = loadHistoryHandler("history.list", {
    ensureHistoryIndexLoaded: async () => {},
    getIndexedSummaries: () => indexedSessions,
    getIndexedDisplaySummary: (item: typeof sessions[number]) => indexedSessions.find((indexed) =>
      indexed.filePath === item.filePath && indexed.id === item.id && indexed.date === item.date),
    historyCustomTitleKey,
    historySessionLabel,
    historyCustomTitles: { read: async () => new Map() },
    isHistoryInitialSweepComplete: () => indexComplete,
    projects: { listProjectsFromStore: () => [{ wslPath: "/workspace/project" }] },
    settings: { getSettings: () => ({}) },
    deriveGeminiProjectHashCandidatesFromPath: () => [],
    extractGeminiProjectHashFromPath: () => "",
    createHistoryScopeMatcher,
    normalizeDirKeyScopeValue,
    createHistoryFavoriteMatcher,
    listHistoryFavorites: () => favorites,
    matchesHistorySessionSummary,
    HISTORY_SESSION_SEARCH_LIMIT,
    compareHistoryPageCursors,
    findHistoryPageStart,
    getHistoryPageCursor,
    searchHistoryBodies,
    historyBodyIndexPath: "/profile/history-body-index-v1.sqlite",
    historyBodySearchRevision: 0,
    historyBodySearchPauseCount: 0,
    historyBodyEnabled: true,
    historyBodyStopping: Promise.resolve(),
    historyBodyIndexer: undefined,
    startHistoryBodyIndex: vi.fn(),
    historyBodySource: ({ providerId, filePath }: typeof sessions[number]) => ({ providerId, filePath, revision: "file-version" }),
    fs: { existsSync: () => false },
    path,
    selectCurrentHistorySummaries, findClaudeAgentParentFile, historyPageParents, linkAgentSessions,
    isWslSharePath,
    findIndexedHistoryRecoveryTarget: () => undefined,
    requestHistoryListRecovery: () => false,
    history: { listHistory },
    getClaudeRootCandidatesFastAsync: emptyRoots,
    getGeminiRootCandidatesFastAsync: emptyRoots,
    getAntigravityHistoryRootCandidatesAsync: emptyRoots,
    getGrokRootCandidatesFastAsync: emptyRoots,
    perfLogger: { time: async (_label: string, action: () => Promise<unknown>) => action() },
    ...overrides,
  });
  return { handler, listHistory, sessions, searchHistoryBodies,
    /** 模拟后台索引发布新的摘要快照。 */
    publishIndex: (next: typeof sessions, complete = indexComplete) => { indexedSessions = next; indexComplete = complete; } };
}

describe("历史收藏 IPC 集成", () => {
  it.each([false, true])("子代理比父会话新时单独补齐上级，不跳过中间页，已建索引=%s", async (indexed) => {
    const { handler, sessions } = createListHandler(indexed);
    Object.assign(sessions[0], { codexRelationship: { kind: "subagent", parentThreadId: sessions[2].id } });
    Object.assign(sessions[2], { codexRelationship: { kind: "subagent", parentThreadId: sessions[3].id } });
    const args = { scope: "all_sessions", limit: 1 };
    const first = await handler(null, args);
    expect(first.sessions).toMatchObject([{ id: sessions[0].id }]);
    expect(first.parents).toMatchObject([{ id: sessions[2].id }, { id: sessions[3].id }]);
    const second = await handler(null, { ...args, after: first.nextCursor });
    expect(second.sessions).toMatchObject([{ id: sessions[1].id }]);
    expect(second.parents).toEqual([]);
  });

  it.each(["gemini", "grok", "antigravity"])("%s 回退分页会回查之前的父记录，先归组再按目录筛选", async (providerId) => {
    const project = "/workspace/project";
    const nested = "/workspace/other";
    const files = providerId === "gemini" ? ["/root/chats/session-parent.jsonl", "/root/chats/parent/child.jsonl"]
      : providerId === "grok" ? ["/root/a/parent/summary.json", "/root/b/child/summary.json"]
        : ["/root/conversations/parent.db", "/root/conversations/child.db"];
    /** 模拟摘要读取，文件观察、日期和会话编号均由夹具提供。 */
    const parse = async (filePath: string) => {
      const child = filePath === files[1];
      const id = child ? "child" : "parent";
      return {
        providerId, id, resumeId: id, filePath, date: child ? 1 : 2, dirKey: child ? nested : project,
        codexRelationship: child ? { kind: "subagent", nativeParentId: providerId === "grok" ? undefined : "parent" }
          : { kind: "main", childSessionIds: providerId === "grok" ? ["child"] : [] },
      };
    };
    const engine = providerId === "gemini" ? "Gemini" : providerId === "grok" ? "Grok" : "Antigravity";
    const { handler } = createListHandler(false, {
      history: { listHistory: async () => [] },
      [providerId === "antigravity" ? "getAntigravityHistoryRootCandidatesAsync" : "get" + engine + "RootCandidatesFastAsync"]: async () => [{ path: "/root", exists: true }],
      ["discover" + engine + "SessionFiles"]: async () => files,
      ["parse" + engine + "SessionFile"]: parse,
      observeHistoryFile: async (_provider: string, filePath: string) => ({ filePath, effectiveMtimeMs: (await parse(filePath)).date }),
      readGrokSummaryDate: (_file: string, date: number) => date, readAntigravityIndexedDate: () => 0,
      geminiAgentParent,
    });
    const args = { scope: "current_project", projectWslPath: project, limit: 1 };
    const first = await handler(null, args);
    expect(first.sessions).toMatchObject([{ id: "parent" }]);
    expect(first.nextCursor).toBeDefined();
    const second = await handler(null, { ...args, after: first.nextCursor });
    expect(second.sessions).toMatchObject([{ id: "child", dirKey: project, codexRelationship: { parentThreadId: "parent", agentDirKey: nested } }]);
    expect(await handler(null, { ...args, projectWslPath: nested })).toMatchObject({ sessions: [] });
  });

  it("回退扫描在项目过滤前关联 Claude 父会话，即使父项在上一页且子目录也是项目", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-claude-"));
    const parent = path.join(root, "parent.ndjson");
    const child = path.join(root, "parent", "subagents", "agent-task.jsonl");
    try {
      const project = "/workspace/project";
      const nested = project + "/nested";
      fs.mkdirSync(path.dirname(child), { recursive: true });
      for (const [file, cwd] of [[parent, project], [child, nested]]) {
        fs.writeFileSync(file, JSON.stringify({ type: "user", cwd, message: { role: "user", content: "任务" } }) + "\n");
        fs.utimesSync(file, 100, file === parent ? 200 : 100);
      }
      const { handler } = createListHandler(false, {
        projects: { listProjectsFromStore: () => [{ wslPath: project }, { wslPath: nested }] },
        history: { listHistory: async () => [] },
        getClaudeRootCandidatesFastAsync: async () => [{ path: root, exists: true }],
        discoverClaudeSessionFiles: async () => [child, parent],
        observeHistoryFile, parseClaudeSessionFile,
      });
      const args = { scope: "current_project", projectWslPath: project, limit: 1 };
      const first = await handler(null, args);
      expect(first.sessions).toMatchObject([{ filePath: parent }]);
      expect(first.nextCursor).toBeDefined();
      const second = await handler(null, { ...args, after: first.nextCursor });
      expect(second.sessions).toMatchObject([{
        filePath: child, dirKey: project, codexRelationship: { agentDirKey: nested, parentThreadId: first.sessions[0].id },
      }]);
      expect(await handler(null, { ...args, projectWslPath: nested })).toMatchObject({ sessions: [] });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([
    ["/", "/"],
    ["C:/workspace/project", "/mnt/c/workspace/project"],
  ])("合法工作目录 %s 可通过真实列表入口精确找到会话", async (projectPath, dirKey) => {
    const { handler, listHistory, sessions } = createListHandler(true);
    sessions[0].dirKey = dirKey;
    const result = await handler(null, { scope: "current_project", projectWslPath: projectPath, limit: 20 });
    expect(result.ok).toBe(true);
    expect(result.sessions.map((session: any) => session.id)).toEqual(["session-0"]);
    expect(listHistory).not.toHaveBeenCalled();
  });

  it.each([
    [true, "all_sessions"], [true, "current_project"], [true, "project_group"],
    [false, "all_sessions"], [false, "current_project"], [false, "project_group"],
  ])("索引启用=%s、范围=%s：先过滤旧收藏再分页", async (indexed, scope) => {
    const { handler } = createListHandler(indexed as boolean);
    const args = { scope, projectWslPath: "/workspace/project", groupProjectWslPaths: ["/workspace/project"], favoritesOnly: true, limit: 1 };
    const first = await handler(null, args);
    const second = await handler(null, { ...args, offset: 1 });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.sessions.map((session: any) => session.id)).toEqual(["session-650"]);
    expect(second.sessions.map((session: any) => session.id)).toEqual(["session-680"]);
  });

  it("普通回退列表仍使用扫描预算，返回最新历史", async () => {
    const { handler, listHistory } = createListHandler(false);
    const result = await handler(null, { scope: "all_sessions", limit: 1 });
    expect(result.sessions.map((session: any) => session.id)).toEqual(["session-0"]);
    expect(listHistory.mock.calls[0][1].limit).toBe(33);
  });

  it("回退时独立子项目占满扫描预算，也能找到当前项目的子代理和页外父会话", async () => {
    const project = "/workspace/project";
    const nested = project + "/nested";
    const { handler, sessions } = createListHandler(false, {
      projects: { listProjectsFromStore: () => [{ wslPath: project }, { wslPath: nested }] },
    });
    for (const item of sessions.slice(0, 40)) item.dirKey = nested;
    Object.assign(sessions[40], { codexRelationship: { kind: "subagent", parentThreadId: sessions[90].id } });
    const args = { scope: "current_project", projectWslPath: project, limit: 1 };
    const first = await handler(null, args);
    expect(first.sessions).toMatchObject([{ id: sessions[40].id }]);
    expect(first.parents).toMatchObject([{ id: sessions[90].id }]);
    expect((await handler(null, { ...args, after: first.nextCursor })).sessions).toMatchObject([{ id: sessions[41].id }]);
  });

  it("启动时校对首屏会保留缓存的 WSL 会话", async () => {
    const { handler, sessions, publishIndex } = createListHandler(false);
    publishIndex([{
      ...sessions[0], id: "cached-wsl", date: 1001,
      filePath: "//wsl.localhost/ExampleLinux/home/example/.codex/sessions/cached.jsonl",
    }]);
    const result = await handler(null, { scope: "all_sessions", limit: 2, verifyPage: true });
    expect(result.sessions.map((session: { id: string }) => session.id)).toEqual(["cached-wsl", "session-0"]);
  });

  it("切换到尚未补录的项目不扫描磁盘，手动加载仍可复核", async () => {
    const { handler, listHistory, sessions, publishIndex } = createListHandler(false);
    publishIndex([{ ...sessions[0], dirKey: "/workspace/other" }]);
    const args = { scope: "current_project", projectWslPath: "/workspace/project", limit: 20 };

    expect(await handler(null, { ...args, preferIndex: true })).toMatchObject({
      ok: true, sessions: [], summaryPending: true,
    });
    expect(listHistory).not.toHaveBeenCalled();

    const verified = await handler(null, { ...args, verifyPage: true });
    expect(verified.sessions).toHaveLength(20);
    expect(listHistory).toHaveBeenCalledTimes(1);

    publishIndex(sessions, true);
    const complete = await handler(null, { ...args, preferIndex: true });
    expect(complete.sessions).toEqual(verified.sessions);
    expect(complete.summaryPending).toBeFalsy();
    expect(listHistory).toHaveBeenCalledTimes(1);
  });

  it("回退补页用同版本索引标题，仍保持原分页顺序和边界", async () => {
    const { handler, sessions, publishIndex } = createListHandler(false);
    publishIndex([
      { ...sessions[0], title: "完整标题", agentTitle: "引擎标题", preview: "完整摘要" },
      { ...sessions[1], title: "旧版本标题", date: sessions[1].date - 1 },
    ] as typeof sessions, false);
    const result = await handler(null, { scope: "all_sessions", verifyPage: true, limit: 2 });
    expect(result.sessions.map((item: any) => item.title)).toEqual(["完整标题", sessions[1].title]);
    expect(result.sessions[0].preview).toBe("完整摘要");
    expect(result.sessions[0].agentTitle).toBe("引擎标题");
    expect(result.nextCursor).toEqual({ ...getHistoryPageCursor(sessions[1]), fallback: true });
  });

  it("能用自定义标题搜索未翻到的会话，同时保留自动标题搜索", async () => {
    const { handler, sessions, listHistory } = createListHandler(true, {
      historyCustomTitles: { read: async () => new Map([["codex:session-680", "手动标题"]]) },
    });
    Object.assign(sessions[680], { agentTitle: "引擎标题", preview: "首条消息" });
    for (const query of ["手动标题", "引擎标题", "首条消息", "session 680"]) {
      const result = await handler(null, { scope: "all_sessions", query });
      expect(result.sessions).toEqual([sessions[680]]);
    }
    expect(listHistory).not.toHaveBeenCalled();
  });

  it("冷启动分页不会被刚写入部分记录的后台索引截断", async () => {
    const { handler, sessions, publishIndex } = createListHandler(false);
    const args = { scope: "all_sessions", limit: 300 };
    const first = await handler(null, args);
    expect(first.sessions).toHaveLength(300);
    publishIndex(sessions.slice(0, 20));
    const second = await handler(null, { ...args, after: first.nextCursor });
    const third = await handler(null, { ...args, after: second.nextCursor });
    expect([...first.sessions, ...second.sessions, ...third.sessions].map((item) => item.id)).toEqual(sessions.map((item) => item.id));
    expect(third.nextCursor).toBeUndefined();
  });

  it.each([20, 310])("只有 %s 条摘要时先显示缓存，续页前核对首屏，补齐后切回索引", async (count) => {
    const { handler, listHistory, sessions, publishIndex } = createListHandler(false);
    const args = { scope: "all_sessions", limit: 300 };
    publishIndex(sessions.slice(0, count));
    const first = await handler(null, args);
    expect(first.sessions).toHaveLength(Math.min(count, 300));
    expect(first.nextCursor.provisional).toBe(true);
    expect(listHistory).not.toHaveBeenCalled();
    const search = await handler(null, { ...args, query: "session 1" });
    expect(search.summaryPending).toBe(true);
    expect(search.sessions[0].id).toBe("session-1");
    const refreshed = await handler(null, { ...args, limit: 500, verifyPage: true });
    expect(refreshed.sessions).toHaveLength(500);
    const second = await handler(null, { ...args, limit: 500, after: first.nextCursor });
    expect(second.sessions.map((item: { id: string }) => item.id)).toEqual(sessions.slice(0, 500).map((item) => item.id));
    expect(second.nextCursor.provisional).toBeUndefined();
    expect(listHistory).toHaveBeenCalledTimes(2);
    publishIndex(sessions, true);
    const third = await handler(null, { ...args, after: second.nextCursor });
    expect([second, third].flatMap((page) => page.sessions.map((item: { id: string }) => item.id))).toEqual(sessions.map((item) => item.id));
    expect(third.nextCursor).toBeUndefined();
    expect(listHistory).toHaveBeenCalledTimes(2);
    expect((await handler(null, { ...args, query: "session 1" })).summaryPending).toBe(false);
  });

  it.each([false, true])("稀疏缓存后首次续页不跳过缺口，续页前索引已补齐=%s", async (complete) => {
    const { handler, listHistory, sessions, publishIndex } = createListHandler(false);
    const args = { scope: "all_sessions", limit: 300 };
    publishIndex([sessions[0], sessions[650]]);
    const first = await handler(null, args);
    expect(first.sessions.map((item: { id: string }) => item.id)).toEqual(["session-0", "session-650"]);
    if (complete) publishIndex(sessions, true);
    const verified = await handler(null, { ...args, limit: 500, after: first.nextCursor });
    const tail = await handler(null, { ...args, after: verified.nextCursor });
    expect([...verified.sessions, ...tail.sessions].map((item) => item.id)).toEqual(sessions.map((item) => item.id));
    expect(tail.nextCursor).toBeUndefined();
    expect(listHistory).toHaveBeenCalledTimes(complete ? 0 : 2);
  });

  it("Grok 消息日志更新后，磁盘第一页与索引续页仍使用同一个排序时间", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-history-order-"));
    const filePath = path.join(root, "summary.json");
    const updatesPath = path.join(root, "updates.jsonl");
    try {
      const activity = Date.parse("2025-01-01T00:00:00Z");
      fs.writeFileSync(filePath, JSON.stringify({ last_active_at: new Date(activity).toISOString(), info: { id: "grok-example" } }));
      fs.writeFileSync(updatesPath, "");
      fs.utimesSync(filePath, new Date(activity), new Date(activity));
      fs.utimesSync(updatesPath, new Date(activity + 20_000), new Date(activity + 20_000));
      const observed = await observeHistoryFile("grok", filePath);
      expect(observed?.effectiveMtimeMs).toBe(activity + 20_000);
      const grok = await parseGrokSessionFile(filePath, observed!.stat, { summaryOnly: true, effectiveMtimeMs: observed!.effectiveMtimeMs });
      const codex = { providerId: "codex", id: "codex-example", filePath: "/sessions/codex.jsonl", title: "Codex", date: activity + 10_000, dirKey: "/workspace/project" };
      const { handler, publishIndex } = createListHandler(false, {
        history: { listHistory: async () => [codex] },
        getGrokRootCandidatesFastAsync: async () => [{ path: root, exists: true }],
        discoverGrokSessionFiles: async () => [filePath],
        observeHistoryFile,
        readGrokSummaryDate,
        parseGrokSessionFile,
      });
      const first = await handler(null, { scope: "all_sessions", limit: 1 });
      expect(first.sessions).toMatchObject([{ id: grok.id, date: grok.date }]);
      publishIndex([{ ...grok, dirKey: grok.dirKey || "" }, codex], true);
      const second = await handler(null, { scope: "all_sessions", limit: 1, after: first.nextCursor });
      expect(second.sessions).toMatchObject([{ id: codex.id }]);
      expect(second.nextCursor).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("Antigravity 加密会话的文件比游标新，摘要里的旧会话仍能从磁盘翻到", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-history-order-"));
    const conversations = path.join(root, "antigravity", "conversations");
    const cli = path.join(root, "antigravity-cli");
    const filePath = path.join(conversations, "encrypted-example.pb");
    try {
      fs.mkdirSync(conversations, { recursive: true });
      fs.mkdirSync(cli);
      const activity = Date.parse("2025-01-01T00:00:00Z");
      fs.writeFileSync(filePath, "encrypted");
      fs.utimesSync(filePath, new Date(activity + 20_000), new Date(activity + 20_000));
      const Database = getSqliteDatabaseConstructor();
      const db = new Database(path.join(cli, "conversation_summaries.db"));
      try {
        db.exec("CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT, preview TEXT, workspace_uris TEXT, last_modified_time TEXT, step_count INTEGER)");
        db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)").run("encrypted-example", "Antigravity", "", "[]", new Date(activity).toISOString(), 1);
      } finally {
        db.close();
      }
      const codex = { providerId: "codex", id: "codex-example", filePath: "/sessions/codex.jsonl", title: "Codex", date: activity + 10_000, dirKey: "/workspace/project" };
      const { handler } = createListHandler(false, {
        history: { listHistory: async () => [codex] },
        getAntigravityHistoryRootCandidatesAsync: async () => [{ path: conversations, exists: true }],
        discoverAntigravitySessionFiles: async () => [filePath],
        observeHistoryFile,
        readAntigravityIndexedDate,
        parseAntigravitySessionFile,
      });
      const args = { scope: "all_sessions", limit: 1 };
      const first = await handler(null, args);
      expect(first.sessions).toMatchObject([{ id: codex.id }]);
      expect(first.nextCursor).toBeDefined();
      const second = await handler(null, { ...args, after: first.nextCursor });
      expect(second.sessions).toMatchObject([{ id: "antigravity:encrypted-example", date: activity }]);
      expect(second.nextCursor).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("已补齐的空范围不用重扫磁盘", async () => {
    const { handler, listHistory } = createListHandler(true);
    const args = { scope: "current_project", projectWslPath: "/another/project", limit: 300 };
    expect(await handler(null, args)).toMatchObject({ ok: true, sessions: [] });
    expect(await handler(null, { ...args, query: "missing" })).toMatchObject({ summaryPending: false, sessions: [] });
    expect(listHistory).not.toHaveBeenCalled();
  });

  it.each(["partial", "lowDisk"])("正文状态 %s 时，不把部分结果当作完整结果", async (status) => {
    const { handler, searchHistoryBodies } = createListHandler(true);
    searchHistoryBodies.mockResolvedValueOnce({
      positions: Array.from({ length: HISTORY_SESSION_SEARCH_LIMIT + 1 }, (_, position) => position), status,
    });
    const result = await handler(null, { scope: "all_sessions", query: "example", contentSearch: true });
    expect(result.sessions).toHaveLength(HISTORY_SESSION_SEARCH_LIMIT);
    expect(result).toMatchObject({ bodyStatus: status, searchLimited: false });
  });

  it("摘要仍在补齐时，正文搜索仍返回当前范围的索引进度与已有命中", async () => {
    const { handler, sessions, publishIndex, searchHistoryBodies } = createListHandler(false);
    publishIndex(sessions.slice(0, 20));
    const progress = { processed: 3, total: 20 };
    const batch = { positions: [0], status: "indexing", progress };
    searchHistoryBodies.mockResolvedValueOnce(batch);
    const args = { scope: "all_sessions", query: "example" };
    expect(await handler(null, args)).toMatchObject({ summaryPending: true });
    expect(await handler(null, { ...args, contentSearch: true })).toMatchObject({
      sessions: [sessions[0]], bodyStatus: "indexing", bodyProgress: progress,
    });
  });

  it("最后一条历史删除后，空范围查询不触发数据库写入", async () => {
    const { handler, publishIndex, searchHistoryBodies } = createListHandler(true, { fs: { existsSync: () => true } });
    publishIndex([]);
    searchHistoryBodies.mockResolvedValueOnce({ positions: [], status: "ready" });
    expect(await handler(null, { scope: "all_sessions", query: "example", contentSearch: true }))
      .toMatchObject({ ok: true, sessions: [], bodyStatus: "ready" });
    expect(searchHistoryBodies).not.toHaveBeenCalled();
  });

  it.each([true, false])("索引启用=%s：删除同一时间戳的页边界后仍能续页", async (indexed) => {
    const { handler, sessions } = createListHandler(indexed);
    sessions[0].date = sessions[1].date = sessions[2].date = sessions[3].date = 1000.75;
    const args = { scope: "all_sessions", limit: 2 };
    const first = await handler(null, args);
    expect(first.sessions.map((session: any) => session.id)).toEqual(["session-0", "session-1"]);
    expect(first.nextCursor.date).toBe(1000.75);
    sessions.splice(0, 2);
    sessions.unshift({ ...sessions[0], id: "newer", filePath: "/sessions/newer.jsonl", date: 1001 });
    const second = await handler(null, { ...args, after: first.nextCursor });
    expect(second.sessions.map((session: any) => session.id)).toEqual(["session-2", "session-3"]);
  });

  it("搜索直接查到首屏之外的摘要，不为此读取正文或加载后续页面", async () => {
    const { handler, listHistory, searchHistoryBodies } = createListHandler(true);
    const result = await handler(null, { scope: "all_sessions", limit: 1, query: "SESSION 680" });
    expect(result.sessions.map((session: any) => session.id)).toEqual(["session-680"]);
    expect(listHistory).not.toHaveBeenCalled();
    expect(searchHistoryBodies).not.toHaveBeenCalled();
  });

  it("联动精确查询按界面标题和原生编号判重，不受分页和关键词上限影响", async () => {
    const { handler, sessions, searchHistoryBodies } = createListHandler(true, {
      historyCustomTitles: { read: async () => new Map([["codex:session-680", "自定义标题"]]) },
    });
    const args = { scope: "all_sessions", controlSearch: "title", limit: 1 };
    for (const session of sessions) Object.assign(session, { agentTitle: "同名", preview: "预览" });
    Object.assign(sessions[680], { resumeId: "native-id" });
    expect((await handler(null, { ...args, query: "同名" })).sessions).toHaveLength(sessions.length - 1);
    expect((await handler(null, { ...args, query: "预览" })).sessions).toEqual([]);
    expect((await handler(null, { ...args, query: "自定义标题" })).sessions)
      .toMatchObject([{ id: "session-680", controlTitle: "自定义标题" }]);
    for (const query of ["native-id", "session-680"])
      expect((await handler(null, { ...args, controlSearch: "id", query })).sessions).toMatchObject([{ id: "session-680" }]);
    expect(searchHistoryBodies).not.toHaveBeenCalled();
  });

  it("联动关键词先搜摘要，再按相同范围补查正文，保留不完整状态和短片段", async () => {
    const { handler, sessions, publishIndex, searchHistoryBodies } = createListHandler(true);
    Object.assign(sessions[0], { agentTitle: "输入法", preview: "候选框遮挡" });
    Object.assign(sessions[1], { agentTitle: "遮挡" });
    Object.assign(sessions[2], { providerId: "claude" });
    Object.assign(sessions[3], { dirKey: "/other/project" });
    publishIndex(sessions.slice(0, 4), false);
    const args = { scope: "current_project", projectWslPath: "/workspace/project", controlProvider: "codex",
      query: "遮挡   输入法", controlSearch: "query" };
    const result = { positions: [0], status: "partial", snippets: { 0: "输入法弹窗" } };
    searchHistoryBodies.mockResolvedValueOnce(result);
    expect(await handler(null, args)).toMatchObject({ summaryPending: true, bodyStatus: "partial", sessions: [
      { id: "session-0", controlTitle: "输入法" }, { id: "session-1", controlTitle: "遮挡", controlSnippet: "输入法弹窗" },
    ] });
    expect(searchHistoryBodies).toHaveBeenCalledWith(expect.any(String), { terms: ["输入法", "遮挡"], missing: { 0: ["输入法"] } },
      [expect.objectContaining({ filePath: sessions[1].filePath })]);
    expect((await handler(null, { ...args, scope: "all_sessions", query: "Session", contentSearch: false })).sessions)
      .toMatchObject([{ id: "session-0" }, { id: "session-1" }, { id: "session-3" }]);
  });

  it("正文关闭时联动只搜摘要，界面仍保留字面短语", async () => {
    const { handler, searchHistoryBodies } = createListHandler(true, { historyBodyEnabled: false });
    const args = { scope: "all_sessions", query: "680 Session" };
    expect((await handler(null, args)).sessions).toEqual([]);
    const result = await handler(null, { ...args, controlSearch: "query" });
    expect(result.sessions).toMatchObject([{ id: "session-680" }]);
    expect(result.bodyStatus).toBeUndefined();
    expect(searchHistoryBodies).not.toHaveBeenCalled();
  });

  it("清缓存期间只暂停正文索引，摘要仍可查询", async () => {
    const { handler, searchHistoryBodies } = createListHandler(true, { historyBodySearchPauseCount: 1 });
    const query = { scope: "all_sessions", query: "680" };
    expect(await handler(null, { ...query, contentSearch: true })).toEqual({ ok: true, sessions: [], bodyStatus: "partial" });
    expect(searchHistoryBodies).not.toHaveBeenCalled();
    expect((await handler(null, query)).sessions).toHaveLength(1);
  });

  it("正文只检索范围内的收藏，摘要和正文各自返回命中", async () => {
    const { handler, searchHistoryBodies } = createListHandler(true);
    const result = await handler(null, { scope: "current_project", projectWslPath: "/workspace/project", favoritesOnly: true, query: "680", contentSearch: true });
    expect(searchHistoryBodies).toHaveBeenCalledWith("/profile/history-body-index-v1.sqlite", "680", [
      { providerId: "codex", filePath: "/sessions/650.jsonl", revision: "file-version" },
      { providerId: "codex", filePath: "/sessions/680.jsonl", revision: "file-version" },
    ]);
    expect(result.sessions.map((session: any) => session.id)).toEqual(["session-650"]);
    const summary = await handler(null, { scope: "current_project", projectWslPath: "/workspace/project", favoritesOnly: true, query: "680" });
    expect(summary.sessions.map((session: any) => session.id)).toEqual(["session-680"]);
    expect(searchHistoryBodies).toHaveBeenCalledTimes(1);
  });

  it("正文核验期间替换文件时，仅丢弃旧文件的命中", async () => {
    const { handler, sessions, publishIndex, searchHistoryBodies } = createListHandler(true);
    searchHistoryBodies.mockImplementationOnce(async () => {
      publishIndex([{ ...sessions[0], filePath: "/sessions/replacement.jsonl" }, ...sessions.slice(1)]);
      return { positions: [0, 1], status: "ready" };
    });
    const result = await handler(null, { scope: "all_sessions", query: "example", contentSearch: true });
    expect(result.sessions.map((item: { id: string }) => item.id)).toEqual(["session-1"]);
  });

  it("非法收藏开关不会写入存储", async () => {
    const save = vi.fn();
    const handler = loadHistoryHandler("history.setFavorite", { setHistoryFavorite: save });
    expect((await handler(null, { filePath: "/sessions/a.jsonl", favorite: "false" })).ok).toBe(false);
    expect((await handler(null, { favorite: true })).ok).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});
