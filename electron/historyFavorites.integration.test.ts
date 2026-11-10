// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { createHistoryFavoriteMatcher } from "./historyFavorites";
import { createHistoryScopeMatcher } from "./historyScope";
import { selectCurrentHistorySummaries } from "./codexRollout";
import { normalizeDirKeyScopeValue } from "./agentSessions/shared/path";
import { HISTORY_SESSION_SEARCH_LIMIT, matchesHistorySessionSummary } from "./agentSessions/shared/sessionSearch";
import { compareHistoryPageCursors, findHistoryPageStart, getHistoryPageCursor } from "./agentSessions/shared/sessionPagination";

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
  const compiled = ts.transpileModule(statement.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function(...Object.keys(context), compiled)(...Object.values(context));
  return handler;
}

/** 为真实列表处理器提供隔离的索引与历史扫描依赖。 */
function createListHandler(indexed: boolean) {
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
  const searchCcSwitchHistoryBodies = vi.fn(async (_dbPath, _query, _sources) => ({ positions: [0], status: "ready" }));
  const handler = loadHistoryHandler("history.list", {
    ensureHistoryIndexLoaded: async () => {},
    getIndexedSummaries: () => indexedSessions,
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
    searchCcSwitchHistoryBodies,
    os: { homedir: () => "/home/example" },
    path,
    selectCurrentHistorySummaries,
    findIndexedHistoryRecoveryTarget: () => undefined,
    requestHistoryListRecovery: () => false,
    history: { listHistory },
    getClaudeRootCandidatesFastAsync: emptyRoots,
    getGeminiRootCandidatesFastAsync: emptyRoots,
    getAntigravityHistoryRootCandidatesAsync: emptyRoots,
    getGrokRootCandidatesFastAsync: emptyRoots,
    perfLogger: { time: async (_label: string, action: () => Promise<unknown>) => action() },
  });
  return { handler, listHistory, sessions, searchCcSwitchHistoryBodies,
    /** 模拟后台索引发布新的摘要快照。 */
    publishIndex: (next: typeof sessions, complete = indexComplete) => { indexedSessions = next; indexComplete = complete; } };
}

describe("历史收藏 IPC 集成", () => {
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

  it.each([20, 310])("只有 %s 条摘要时先显示索引首屏，用原游标从磁盘续页，补齐后切回索引", async (count) => {
    const { handler, listHistory, sessions, publishIndex } = createListHandler(false);
    const args = { scope: "all_sessions", limit: 300 };
    publishIndex(sessions.slice(0, count));
    const first = await handler(null, args);
    expect(first.sessions).toHaveLength(Math.min(count, 300));
    expect(first.nextCursor.fallback).toBe(true);
    expect(listHistory).not.toHaveBeenCalled();
    const search = await handler(null, { ...args, query: "session 1" });
    expect(search.summaryPending).toBe(true);
    expect(search.sessions[0].id).toBe("session-1");
    const refreshed = await handler(null, { ...args, limit: 500, verifyPage: true });
    expect(refreshed.sessions).toHaveLength(500);
    const second = await handler(null, { ...args, after: first.nextCursor });
    expect(second.sessions[0].id).toBe(`session-${first.sessions.length}`);
    expect(listHistory).toHaveBeenCalledTimes(2);
    publishIndex(sessions, true);
    const third = await handler(null, { ...args, after: second.nextCursor });
    const tail = third.nextCursor ? await handler(null, { ...args, after: third.nextCursor }) : third;
    const pages = third === tail ? [first, second, third] : [first, second, third, tail];
    expect(pages.flatMap((page) => page.sessions.map((item: { id: string }) => item.id))).toEqual(sessions.map((item) => item.id));
    expect(tail.nextCursor).toBeUndefined();
    expect(listHistory).toHaveBeenCalledTimes(2);
    expect((await handler(null, { ...args, query: "session 1" })).summaryPending).toBe(false);
  });

  it("已补齐的空范围不用重扫磁盘", async () => {
    const { handler, listHistory } = createListHandler(true);
    const args = { scope: "current_project", projectWslPath: "/another/project", limit: 300 };
    expect(await handler(null, args)).toMatchObject({ ok: true, sessions: [] });
    expect(await handler(null, { ...args, query: "missing" })).toMatchObject({ summaryPending: false, sessions: [] });
    expect(listHistory).not.toHaveBeenCalled();
  });

  it("正文有超过一页的部分命中时，不声称已找到全范围最近的结果", async () => {
    const { handler, searchCcSwitchHistoryBodies } = createListHandler(true);
    searchCcSwitchHistoryBodies.mockResolvedValueOnce({
      positions: Array.from({ length: HISTORY_SESSION_SEARCH_LIMIT + 1 }, (_, position) => position), status: "partial",
    });
    const result = await handler(null, { scope: "all_sessions", query: "example", contentSearch: true });
    expect(result.sessions).toHaveLength(HISTORY_SESSION_SEARCH_LIMIT);
    expect(result).toMatchObject({ bodyStatus: "partial", searchLimited: false });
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
    const { handler, listHistory, searchCcSwitchHistoryBodies } = createListHandler(true);
    const result = await handler(null, { scope: "all_sessions", limit: 1, query: "SESSION 680" });
    expect(result.sessions.map((session: any) => session.id)).toEqual(["session-680"]);
    expect(listHistory).not.toHaveBeenCalled();
    expect(searchCcSwitchHistoryBodies).not.toHaveBeenCalled();
  });

  it("正文只检索范围内的收藏，摘要和正文各自返回命中", async () => {
    const { handler, searchCcSwitchHistoryBodies } = createListHandler(true);
    const result = await handler(null, { scope: "current_project", projectWslPath: "/workspace/project", favoritesOnly: true, query: "680", contentSearch: true });
    expect(searchCcSwitchHistoryBodies.mock.calls[0][2]).toEqual([
      { providerId: "codex", filePath: "/sessions/650.jsonl" },
      { providerId: "codex", filePath: "/sessions/680.jsonl" },
    ]);
    expect(result.sessions.map((session: any) => session.id)).toEqual(["session-650"]);
    const summary = await handler(null, { scope: "current_project", projectWslPath: "/workspace/project", favoritesOnly: true, query: "680" });
    expect(summary.sessions.map((session: any) => session.id)).toEqual(["session-680"]);
    expect(searchCcSwitchHistoryBodies).toHaveBeenCalledTimes(1);
  });

  it("正文核验期间替换文件时，仅丢弃旧文件的命中", async () => {
    const { handler, sessions, publishIndex, searchCcSwitchHistoryBodies } = createListHandler(true);
    searchCcSwitchHistoryBodies.mockImplementationOnce(async () => {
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
