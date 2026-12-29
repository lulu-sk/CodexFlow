// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as classifier from "./codex-cli-error-classifier";
import * as replay from "./codex-error-replay-guard";
import * as settings from "./codex-error-handling-settings";
import * as completion from "./codex-turn-completion";
import { inspectClaudeProgramStatus, inspectClaudeTurnState, readClaudeHookRejection } from "./claude-turn-state";
import { parseTerminalProgramStatus, type TerminalProgramStatus } from "./terminal-program-status";
import { codexInput, geminiInput, controlAttentionKind } from "./ai-control-input";
import { resolveAgentCompletionTab } from "./agent-completion-routing";
import { SessionOwnership } from "../../../electron/sessionOwnership";
import { codexIdleEvent, codexPrior, taskStep } from "../../../electron/trayState";
import { isTabOwnedByWindow } from "./tab-window";
import { normalizePathScopeKey } from "./path-scope";
import { bindHistorySessionIdToTabs, findBestHistorySessionForTab } from "../features/history/session-binding";
import { isBuiltInAgentProviderId } from "./providers/ids";
import { isCmdTerminal, isWindowsLikeTerminal } from "./shell";
import { isCodexHistoryBrowsingScreen } from "./codex-tui-screen";
import { buildProviderStartupCmdWithInitialPrompt, compileWorktreePromptText, isAgentAttentionMessage, isAgentCompletionMessage, normalizeCompletionPreview, shouldDelayOscCompletionForExternalFallback, shouldDedupeRepeatedExternalCompletion, shouldDedupeCrossSourceCompletion } from "../app/app-shared";
import { oscBufferDefaults, trimOscBuffer } from "./oscNotificationBuffer";

const ERROR = "unexpected status 502 Bad Gateway: upstream unavailable";
const FINAL_SCREEN = `› continue\n■ ${ERROR}\n\n› Ask Codex to do anything`;
const RUNTIME_NAMES = new Set([
  "createCodexErrorScanState", "appendCodexTurnOutput", "clearCodexPendingFinalErrorState", "buildCodexCliErrorKey",
  "CODEX_ERROR_SCAN_MAX_BUFFER_LENGTH", "CODEX_TURN_OUTPUT_MAX_LENGTH", "CODEX_FINAL_ERROR_SCREEN_CONFIRM_RETRY_MS",
  "CODEX_FINAL_ERROR_SCREEN_CONFIRM_MAX_CHECKS", "CODEX_FINAL_ERROR_SCREEN_CONFIRM_STABLE_CHECKS",
  "CODEX_RECONNECT_AFTER_ERROR_GRACE_MS",
  "clearCodexErrorAutoContinueTimer", "resetCodexErrorScanForTab", "startAgentTurnTimer", "markAgentTurnReconnecting",
  "buildWorktreePromptForProvider", "startProviderInstanceInProject",
  "clearAgentTurnReconnecting", "resumeAgentTurnTimer", "restoreFailedAgentTurnToReconnecting", "restoreFailedAgentTurnToWorking",
  "renderAgentTurnStatusBar", "resolveAgentTurnStatusText", "renderAgentTimerMenu", "setAgentTurnTimerPaused",
  "resolveAgentTurnElapsedMs", "formatElapsedClock", "signalControlTurn", "resumeOwnedTurn",
  "interruptAgentTurnTimer", "failAgentTurnTimer", "acknowledgeAgentTurnFailure",
  "rememberHandledCodexError", "resolveCodexReplayDecision", "settleCodexIdleWithoutFinalError",
  "shouldTrustCodexIdleScreenForCurrentTurn", "scheduleCodexPendingFinalIdleScreenCheck", "shouldTrustCodexRuntimeStatus",
  "scheduleCodexRuntimeScreenCheck",
  "handleCodexCliErrorDetected", "handleCodexCliReconnectDetected", "confirmCodexFinalErrorFromIdleScreen",
  "flushCodexPendingFinalError", "processCodexPtyErrorFrame", "processCodexPtyErrorChunk",
  "sendCodexAutoContinue", "sendCodexManualContinue", "scheduleCodexAutoContinue",
  "checkCodexTurnCompletions", "completeAgentTurnTimer", "handleAgentCompletion", "isDuplicateCompletion", "recordCompletionSnapshot",
  "resolveExternalTabId", "stageHistoryTurnCandidate", "handleExternalAgentCompletion",
  "bindHistorySessionIdToTab", "clearHistoryBindingRetry",
  "ownedTabContext", "sendTrayEvent", "resolveHistoryTabLookupContext", "collectHistorySessionIdsBoundToOtherTabs", "resolveHistoryBindingForTab", "bindPendingHistoryFromIndexItems", "openHistoryForTab",
  "armPendingOscCompletion", "clearPendingOscCompletion",
  "handleAgentAttention",
  "processPtyNotificationChunk", "processCodexProgramStatus", "captureControlInput",
  "checkClaudeTurnState", "processClaudePtyActivity", "cancelAgentTurnTimer", "handleAgentEscape", "onKeyDownCapture", "prepareClaudeTurn",
]);

/** 从实际应用抽取报错闭包，替换宿主边界，不在测试中重写状态机。 */
function readRuntimeSource(): string {
  const text = readFileSync(resolve("web/src/App.tsx"), "utf8");
  const source = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations: string[] = [];
  const found = new Set<string>();
  /** 仅提取指定声明；函数体由应用原文编译执行。 */
  function visit(node: ts.Node): void {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name && RUNTIME_NAMES.has(node.name.text)) {
      found.add(node.name.text);
      declarations.push(node.getText(source));
      return;
    }
    if (ts.isVariableStatement(node)) {
      const declaration = node.declarationList.declarations[0];
      if (declaration && ts.isIdentifier(declaration.name) && RUNTIME_NAMES.has(declaration.name.text)) {
        found.add(declaration.name.text);
        declarations.push(node.getText(source));
        return;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect([...RUNTIME_NAMES].filter((name) => !found.has(name))).toEqual([]);
  return ts.transpileModule(`${declarations.join("\n")}\nreturn { ${[...found].join(",")} };`, {
    fileName: "App.tsx",
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, jsx: ts.JsxEmit.React },
  }).outputText;
}

const runtimeSource = readRuntimeSource();

describe("外部开始钩子实际调用链", () => {
  it.each(["›", "»"])("Codex 直接回车时登记 %s 后的本轮输入", prefix => {
    const ctx = createRuntime();
    delete ctx.timers.current.tab;
    const turn = vi.fn(async () => true);
    Object.assign(ctx.bindings.window.host, { notifications: { turn } });
    const text = prefix + " 新问题";
    const screen = { text, lines: [text], cursorAbsY: 0, startAbsY: 0 };
    ctx.readScreen.mockReturnValueOnce(screen);
    ctx.runtime.onKeyDownCapture({ key: "Enter" });
    expect(turn).toHaveBeenCalledWith("pty", "prepare", expect.any(Number), "新问题");
  });

  it.each(["pwsh", "cmd"])("%s 启动首条参数本身不能证明引擎工作中", async (terminal) => {
    const ctx = createRuntime();
    delete ctx.timers.current.tab;
    const turn = vi.fn(async () => true);
    Object.assign(ctx.bindings.window.host, { notifications: { turn } });
    const args = { project: { id: "project" }, providerId: "codex", envOverride: { terminal, distro: "" } };
    await ctx.runtime.startProviderInstanceInProject(args);
    expect(turn).not.toHaveBeenCalled();
    const promptSource = { chips: [{ winPath: "screen.png", fileName: "screen.png" }], draft: "检查截图" };
    expect(await ctx.runtime.startProviderInstanceInProject({ ...args, promptSource })).toMatchObject({ ok: true });
    const prompt = "`screen.png`" + (terminal === "cmd" ? "  " : "\n\n") + "检查截图";
    expect(turn).toHaveBeenCalledWith("pty", "prepare", expect.any(Number), prompt);
    expect(turn).toHaveBeenCalledTimes(1);
    expect(ctx.timers.current.tab).toBeUndefined();
  });

  it.each(["codex", "gemini", "claude", "grok", "antigravity"])("Windows %s 首条长文只交给就绪后的发送入口", async providerId => {
    const ctx = createRuntime();
    const prompt = "示例\n" + "文".repeat(997);
    const result = await ctx.runtime.startProviderInstanceInProject({ project: { id: "project" }, providerId, prompt, envOverride: { terminal: "pwsh", distro: "" } });
    expect(result).toMatchObject({ ok: true });
    expect(ctx.bindings.openProviderConsoleInProject).toHaveBeenCalledWith(expect.objectContaining({ startupCmd: "codex" }));
    expect(ctx.bindings.deliverControl).toHaveBeenCalledOnce();
    expect(ctx.bindings.deliverControl).toHaveBeenCalledWith("pty", expect.objectContaining({ text: prompt, tabId: "tab" }), expect.any(Function), true, undefined);
  });

  it.each(["codex", "gemini", "claude", "grok", "antigravity"])("联动 %s 空启动，首条任务只留给主进程排队", async providerId => {
    const ctx = createRuntime();
    for (const prompt of ["短任务", "长任务\n" + "文".repeat(2048)]) {
      const result = await ctx.runtime.startProviderInstanceInProject({ project: { id: "project" }, providerId, prompt,
        authorized: async () => true, envOverride: { terminal: "pwsh", distro: "" } });
      expect(result).toMatchObject({ ok: true, tabId: "tab" });
      expect(ctx.bindings.openProviderConsoleInProject).toHaveBeenLastCalledWith(expect.objectContaining({ aiChild: true, startupCmd: "codex" }));
    }
    expect(ctx.bindings.deliverControl).not.toHaveBeenCalled();
  });

  it("只在主会话明确等待提问且菜单稳定时发送题面，恢复时撤销旧题", async () => {
    const ctx = createRuntime();
    const send = ctx.runtime.processPtyNotificationChunk;
    const signal = ctx.bindings.window.host.aiControl.signal;
    const prompt = "Question 1/1 (1 unanswered)\n目标？\n› 1. A\n  2. B\ntab to add notes | enter to submit answer | esc to interrupt";
    ctx.setScreen("私有历史\n" + prompt);
    send("pty", "\x1b]7501;state=blocked:app=codex:kind=question:id=child\x07");
    expect(signal).not.toHaveBeenCalled();
    send("pty", "\x1b]7501;state=blocked:app=codex:kind=question\x07");
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "input", kind: "question", prompt })));
    send("pty", "\x1b]7501;state=working:app=codex\x07");
    expect(signal).toHaveBeenLastCalledWith("pty", expect.objectContaining({ state: "resumed" }));
    expect(ctx.timers.current.tab.status).toBe("working");
  });

  it("Gemini 原生问题钩子配合完整稳定单选菜单，回传题面时排除历史和自定义输入", async () => {
    const ctx = createRuntime("gemini");
    const signal = ctx.bindings.window.host.aiControl.signal;
    ctx.setScreen(["早前对话", "╭────╮", "│ Answer Questions │", "│ 选择环境 │", "│ ● 1.  A │", "│   2.  B │",
      "│   3.  Enter a custom value │", "│ Enter to select · ↑/↓ to navigate · Esc to cancel │", "╰────╯"].join("\n"));
    ctx.runtime.handleExternalAgentCompletion({ providerId: "gemini", tabId: "tab", notificationKind: "attention", inputKind: "question", preview: "Ask User" });
    await vi.waitFor(() => expect(signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "input", kind: "question", prompt: "选择环境\n1. A\n2. B" })));
  });

  it("主轮次跨窗口恢复后仍按原编号回传一次，审批、子任务和重复完成不产生联动", () => {
    const ctx = createRuntime();
    delete ctx.timers.current.tab;
    const signal = ctx.bindings.window.host.aiControl.signal;
    const send = ctx.runtime.processPtyNotificationChunk;
    send("pty", "\x1b]7501;state=working:app=codex\x07\x1b]7501;state=blocked:app=codex\x07");
    send("pty", "\x1b]7501;state=done:app=codex:id=child\x07");
    const restoredAt = ctx.timers.current.tab.startedAt;
    expect(signal).toHaveBeenCalledOnce();
    expect(signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "working", startedAt: restoredAt }));
    const other = createRuntime();
    delete other.timers.current.tab;
    other.runtime.startAgentTurnTimer("tab", { restoredAt });
    other.runtime.processPtyNotificationChunk("pty", "\x1b]7501;state=done:app=codex:msg=b2s=\x07\x1b]7501;state=done:app=codex\x07");
    expect(other.bindings.window.host.aiControl.signal).toHaveBeenCalledOnce();
    expect(other.bindings.window.host.aiControl.signal).toHaveBeenCalledWith("pty", { state: "done", startedAt: restoredAt, preview: "ok" });
  });

  it("共享服务下按终端分片接收开始、等待、完成和继续，不让旧标签钩子串到另一轮", async ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const ctx = createRuntime();
    delete ctx.timers.current.tab;
    const send = ctx.runtime.processPtyNotificationChunk;
    send("pty", "\x1b]75");
    send("pty", "01;state=working:app=codex\x1b");
    send("pty", "\\");
    send("second", "\x1b]7501;state=working:app=codex\x07");
    expect(ctx.timers.current.tab.status).toBe("working");
    send("pty", "\x1b]7501;state=blocked:app=codex:kind=permission\x07");
    send("pty", "\x1b]7501;state=done:app=codex:id=child\x07\x1b]7501;state=done:app=other\x07");
    ctx.runtime.handleExternalAgentCompletion({ providerId: "codex", tabId: "tab", preview: "其它会话" });
    expect(ctx.notify).not.toHaveBeenCalled();
    send("pty", "\x1b]7501;state=working:app=codex\x07\x1b]7501;state=done:app=codex\x1b\\");
    await vi.advanceTimersByTimeAsync(600);
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.timers.current["other-tab"].status).toBe("working");
    send("pty", "\x1b]7501;state=done:app=codex\x07\x1b]7501;state=idle:app=codex\x07");
    ctx.runtime.handleExternalAgentCompletion({ providerId: "codex", tabId: "tab", notificationKind: "started" });
    expect(ctx.timers.current.tab.status).toBe("done");
    send("pty", "\x1b]7501;state=working:app=codex\x07\x1b]7501;state=done:app=codex\x07");
    send("second", "\x1b]7501;state=idle:app=codex\x07");
    await vi.advanceTimersByTimeAsync(600);
    expect(ctx.timers.current["other-tab"].status).toBe("interrupted");
    expect(ctx.notify).toHaveBeenCalledTimes(2);
    expect(ctx.histories.current.tab).toHaveLength(2);
  });

  it("原生报错先等待具体错误处理，未匹配正文也能结束；清除状态后旧版钩子仍可接管", async () => {
    const ctx = createRuntime();
    ctx.setScreen("");
    ctx.runtime.processPtyNotificationChunk("pty", "\x1b]7501;state=working:app=codex\x07\x1b]7501;state=error:app=codex\x07");
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("working");
    await vi.advanceTimersByTimeAsync(3100);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("failed");
    expect(ctx.autoCommit).not.toHaveBeenCalled();
    ctx.runtime.processPtyNotificationChunk("pty", "\x1b]7501;state=clear\x07");
    ctx.runtime.handleExternalAgentCompletion({ providerId: "codex", tabId: "tab", notificationKind: "started" });
    expect(ctx.timers.current.tab.status).toBe("working");
  });

  it("前一轮结束和下一轮提交同批到达时，按事件时间继续计时", () => {
    const ctx = createRuntime("gemini");
    const event = { providerId: "gemini", tabId: "tab", threadId: "work-session" };
    ctx.runtime.handleExternalAgentCompletion({ ...event, timestamp: new Date(Date.now() - 500).toISOString() });
    expect(ctx.timers.current.tab.status).toBe("done");
    ctx.runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started", timestamp: new Date(Date.now() - 200).toISOString() });
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.runtime.handleExternalAgentCompletion({ ...event, timestamp: new Date(Date.now() - 500).toISOString() });
    expect(ctx.timers.current.tab.status).toBe("working");
  });

  it.each(["codex", "grok"])("%s 旧轮次晚到不能停掉新任务，乱序开始也不能重启已结束的轮次", (providerId) => {
    const ctx = createRuntime(providerId);
    const event = { providerId, tabId: "tab", threadId: "work-session", turnId: "current" };
    ctx.runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
    ctx.runtime.handleExternalAgentCompletion({ ...event, turnId: "previous" });
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
    ctx.runtime.handleExternalAgentCompletion(event);
    ctx.runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it.each([["gemini", "failed"], ["claude", "failed"], ["grok", "failed"], ["grok", "interrupted"], ["antigravity", "failed"], ["antigravity", "interrupted"]])("%s 的 %s 停止计时且不触发成功提交", (providerId, notificationKind) => {
    const ctx = createRuntime(providerId);
    const event = { providerId, tabId: "tab", notificationKind };
    ctx.runtime.handleExternalAgentCompletion({ ...event, completionKind: "subagent" });
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.runtime.handleExternalAgentCompletion(event);
    ctx.runtime.handleExternalAgentCompletion(event);
    expect(ctx.timers.current.tab.status).toBe(notificationKind);
    expect(ctx.histories.current.tab).toHaveLength(1);
    expect(ctx.notify).toHaveBeenCalledTimes(notificationKind === "failed" ? 1 : 0);
    expect(ctx.autoCommit).not.toHaveBeenCalled();
  });

  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it.each(["codex", "claude", "gemini", "grok", "antigravity"])("%s 终端提交启动计时，重复事件保持起点且没有完成副作用", async (providerId) => {
    const ctx = createRuntime(providerId);
    delete ctx.timers.current.tab;
    const event = { providerId, tabId: "tab", threadId: "work-session", notificationKind: "started", timestamp: new Date().toISOString() };
    ctx.runtime.handleExternalAgentCompletion(event);
    expect(ctx.timers.current.tab.status).toBe("working");
    const startedAt = ctx.timers.current.tab.startedAt;
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.handleExternalAgentCompletion(event);
    expect(ctx.timers.current.tab.startedAt).toBe(startedAt);
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(ctx.chime).not.toHaveBeenCalled();
    expect(ctx.autoCommit).not.toHaveBeenCalled();
    expect(ctx.histories.current.tab).toBeUndefined();
  });

  it.each(["claude", "gemini", "grok", "antigravity"])("%s 收到陌生会话时不写回，保留正常完成处理", (providerId) => {
    const ctx = createRuntime(providerId);
    const event = { providerId, tabId: "tab", threadId: "unknown", timestamp: new Date().toISOString() };
    ctx.runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
    ctx.runtime.handleExternalAgentCompletion({ ...event, preview: "完成" });
    expect(ctx.tabs.current.project[0].historySessionId).toBe("work-session");
    if (providerId === "claude") {
      expect(ctx.claudeCandidates.current.tab.preview).toBe("完成");
      expect(ctx.autoCommit).not.toHaveBeenCalled();
    } else {
      expect(ctx.timers.current.tab.status).toBe("done");
      expect(ctx.notify).toHaveBeenCalledOnce();
      expect(ctx.autoCommit).toHaveBeenCalledOnce();
    }
  });

  it.each(["claude", "gemini", "grok", "antigravity"])("%s 缺失开始通知时完成照常处理，索引晚到后仍可确认本轮输入", providerId => {
    const { runtime, tabs, notify, claudeCandidates, autoCommit } = createRuntime(providerId);
    const date = new Date().toISOString();
    runtime.handleExternalAgentCompletion({ providerId, timestamp: date, tabId: "tab", threadId: "new", preview: "完成" });
    expect(tabs.current.project[0].historySessionId).toBe("work-session");
    const context = runtime.resolveHistoryTabLookupContext("tab");
    runtime.resolveHistoryBindingForTab(context, [{ id: "item", providerId, resumeId: "new", date }], true,
      undefined, { text: "continue", at: Date.now() });
    expect(tabs.current.project[0].historySessionId).toBe("new");
    if (providerId === "claude") expect(claudeCandidates.current.tab.preview).toBe("完成");
    else expect(notify).toHaveBeenCalledOnce();
    expect(autoCommit).toHaveBeenCalledTimes(providerId === "claude" ? 0 : 1);
  });

  it("更换终端后不能使用同一标签旧请求的结果", () => {
    const ctx = createRuntime("gemini");
    const previous = ctx.runtime.resolveHistoryTabLookupContext("tab");
    ctx.bindings.ptyByTabRef.current.tab = "replacement";
    expect(ctx.runtime.resolveHistoryBindingForTab(previous, [{ id: "work-session", providerId: "gemini" }], true)).toBeNull();
    expect(ctx.sessions.current).toEqual({});
  });

  it.each(["claude", "gemini", "grok", "antigravity"])("%s 只有真实本轮输入能确认新会话和切换，拒绝旧输入或另一轮", (providerId) => {
    for (const previous of ["", "old"]) {
      const { runtime, bindings, tabs, sessions } = createRuntime(providerId);
      tabs.current.project[0].historySessionId = previous;
      const date = new Date().toISOString();
      const row = { id: "index", resumeId: "new", providerId, date, filePath: "/history/session.jsonl" };
      const event = { providerId, tabId: "tab", threadId: "new", notificationKind: "started", timestamp: date,
        transcriptPath: row.filePath, turnId: "this" };
      runtime.handleExternalAgentCompletion(event);
      const lookup = runtime.resolveHistoryTabLookupContext("tab");
      const proof = { text: "continue", at: Date.now(), turnId: "this" };
      for (const input of [undefined, { ...proof, at: Date.now() - 3000 }, { ...proof, turnId: "other" }, { ...proof, text: "无关" }])
        expect(runtime.resolveHistoryBindingForTab(lookup, [row], true, undefined, input)).toBeNull();
      if (providerId === "gemini")
        expect(runtime.resolveHistoryBindingForTab(lookup, [{ ...row, filePath: "/history/other.jsonl" }], true, undefined, proof)).toBeNull();
      expect(tabs.current.project[0].historySessionId).toBe(previous);
      expect(bindings.setTabsByProject).not.toHaveBeenCalled();
      expect(runtime.resolveHistoryBindingForTab(lookup, [row], true, undefined, proof)?.match).toBe(row);
      expect(sessions.current.tab).toBe("new");
      expect(tabs.current.project[0].historySessionId).toBe("new");
      expect(runtime.resolveHistoryBindingForTab(lookup, [row], true, undefined, proof)).toBeNull();
    }
  });

  it.each(["claude", "gemini", "grok", "antigravity"])("%s 已有三条绑定时纠正共用标签号的通知并保持完成副作用次数", (providerId) => {
    const { runtime, tabs, bindings, timers, notify, autoCommit, claudeCandidates } = createRuntime(providerId);
    const ids = ["tab", "b", "c"];
    for (const id of ids.slice(1)) {
      tabs.current.project.push({ ...tabs.current.project[0], id, historySessionId: id + "-session" });
      bindings.ptyByTabRef.current[id] = id + "-pty";
      Object.assign(bindings.tabProjectRef.current, { [id]: "project" });
    }
    const events = tabs.current.project.map(({ id, historySessionId }) => ({ providerId, tabId: "tab", threadId: historySessionId,
      turnId: id + "-turn", timestamp: new Date().toISOString(), preview: id + " 已完成" }));
    for (const event of [...events].reverse()) runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
    for (const event of events) runtime.handleExternalAgentCompletion(event);
    expect(bindings.setTabsByProject).not.toHaveBeenCalled();
    for (const id of ids) {
      if (providerId === "claude") expect(claudeCandidates.current[id].preview).toBe(id + " 已完成");
      else {
        expect(timers.current[id].status).toBe("done");
        expect(notify).toHaveBeenCalledWith(id, id + " 已完成");
      }
    }
    expect(autoCommit).toHaveBeenCalledTimes(providerId === "claude" ? 0 : 3);
  });

  it.each(["claude", "gemini", "grok", "antigravity"].flatMap(providerId =>
    ["顺序", "倒序", "先发标签倒序", "后发标签倒序", "部分同样输入", "原会话先到", "原会话后到"].map(order => ({ providerId, order })),
  ))("$providerId 三条开始通知共用标签号，$order，索引晚到时逐条核对", async ({ providerId, order }) => {
    const { runtime, tabs, bindings, scans, timers, notify, autoCommit, claudeCandidates } = createRuntime(providerId);
    const ids = ["tab", "b", "c"];
    const shared = order === "后发标签倒序" ? "c" : "tab";
    const duplicate = order === "部分同样输入";
    const rows = ids.map((id, i) => ({ id: "item-" + id, providerId, date: new Date().toISOString(),
      resumeId: !i && order.startsWith("原会话") ? "work-session" : "new-" + id }));
    const events = ids.map((id, i) => {
      if (i) tabs.current.project.push({ ...tabs.current.project[0], id, historySessionId: "old-" + id });
      bindings.ptyByTabRef.current[id] = id + "-pty";
      const at = Date.now() - (order.includes("标签") ? (2 - i) * 3000 : 0);
      timers.current[id] = { ...timers.current.tab, startedAt: at };
      scans.current[id] = { currentPrompt: duplicate && i < 2 ? "继续" : "请求-" + id };
      return { providerId, tabId: shared, threadId: rows[i].resumeId, turnId: "turn-" + id, timestamp: new Date(at).toISOString() };
    });
    const original = tabs.current.project.map(tab => tab.historySessionId);
    for (const event of order === "顺序" || order === "原会话先到" ? events : [...events].reverse()) {
      runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
      runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
    }
    expect(tabs.current.project.map(tab => tab.historySessionId)).toEqual(original);
    bindings.prefetchHistoryForTabSilently.mockImplementation(async id => {
      const context = runtime.resolveHistoryTabLookupContext(id);
      const i = rows.findIndex(row => row.resumeId === context.pendingThreadId);
      if (i < 0) return;
      await Promise.resolve();
      runtime.resolveHistoryBindingForTab(context, rows, true, undefined, {
        text: scans.current[ids[i]].currentPrompt, at: Date.parse(events[i].timestamp), turnId: events[i].turnId,
      });
    });
    for (const id of ids) bindings.historyBindingRetryByTabRef.current.set(id, { expiresAt: Date.now() + 60_000 });
    runtime.bindPendingHistoryFromIndexItems(rows);
    await vi.advanceTimersByTimeAsync(0);
    expect(tabs.current.project.map(tab => tab.historySessionId)).toEqual(rows.map((row, i) => duplicate && i < 2 ? original[i] : row.resumeId));
    if (duplicate) return;
    for (const [i, event] of events.entries()) {
      const preview = "完成-" + ids[i];
      runtime.handleExternalAgentCompletion({ ...event, timestamp: new Date().toISOString(), preview });
      if (providerId === "claude") expect(claudeCandidates.current[ids[i]].preview).toBe(preview);
      else expect(notify).toHaveBeenCalledWith(ids[i], preview);
    }
    expect(autoCommit).toHaveBeenCalledTimes(providerId === "claude" ? 0 : 3);
  });

  it.each(["窗口移交", "新轮次", "换终端", "候选过期"])("错投的待查输入遇到%s不会写入新上下文", scenario => {
    const { runtime, tabs, bindings, timers, scans } = createRuntime("gemini");
    const peer = { ...tabs.current.project[0], id: "b", historySessionId: "old", windowId: "main" };
    tabs.current.project.push(peer);
    bindings.ptyByTabRef.current.b = "pty-b";
    timers.current.b = { ...timers.current.tab };
    scans.current.b = { currentPrompt: "任务", turn: 1 };
    const date = new Date().toISOString();
    runtime.handleExternalAgentCompletion({ providerId: "gemini", tabId: "tab", notificationKind: "started", timestamp: date, threadId: "new" });
    const context = runtime.resolveHistoryTabLookupContext("tab");
    if (scenario === "窗口移交") peer.windowId = "other";
    if (scenario === "新轮次") scans.current.b.turn++;
    if (scenario === "换终端") bindings.ptyByTabRef.current.b = "other";
    if (scenario === "候选过期") {
      bindings.historyBindingRetryByTabRef.current.set("tab", { expiresAt: Date.now() });
      runtime.clearHistoryBindingRetry("tab");
    }
    runtime.resolveHistoryBindingForTab(context, [{ id: "item", providerId: "gemini", resumeId: "new", date }], true,
      undefined, { text: "任务", at: Date.now() });
    expect(bindings.setTabsByProject).not.toHaveBeenCalled();
  });

  it.each(["gemini", "antigravity"])("%s 先核对错投的输入，相同输入不转交，确认后再按新编号完成", (providerId) => {
    for (const same of [true, false]) {
      const { runtime, tabs, bindings, timers, scans, notify } = createRuntime(providerId);
      tabs.current.project.push({ ...tabs.current.project[0], id: "b", historySessionId: "old" });
      bindings.ptyByTabRef.current.b = "pty-b";
      timers.current.b = { ...timers.current.tab };
      scans.current.b = { currentPrompt: "请求" };
      if (same) scans.current.tab.currentPrompt = "请求";
      const timestamp = new Date().toISOString();
      const event = { providerId, tabId: "tab", timestamp, threadId: "new" };
      runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
      const context = runtime.resolveHistoryTabLookupContext("tab");
      runtime.resolveHistoryBindingForTab(context, [{ id: "item", providerId, resumeId: "new", date: timestamp }], true,
        undefined, { text: "请求", at: Date.now() });
      expect(tabs.current.project.map(tab => tab.historySessionId)).toEqual(["work-session", same ? "old" : "new"]);
      if (same) continue;
      runtime.handleExternalAgentCompletion({ ...event, preview: "完成" });
      expect(notify).toHaveBeenCalledWith("b", "完成");
      expect(timers.current.tab.status).toBe("working");
    }
  });

  it("已完成后可从终端开启新一轮，过期、子代理与无法归属的事件不启动计时", async () => {
    const ctx = createRuntime();
    ctx.runtime.completeAgentTurnTimer("tab");
    const finished = ctx.timers.current.tab;
    const event = { providerId: "codex", tabId: "tab", threadId: "work-session", notificationKind: "started" };
    ctx.runtime.handleExternalAgentCompletion({ ...event, timestamp: new Date(finished.startedAt - 1).toISOString() });
    ctx.runtime.handleExternalAgentCompletion({ ...event, completionKind: "subagent" });
    ctx.runtime.handleExternalAgentCompletion({ ...event, agentId: "child" });
    ctx.runtime.handleExternalAgentCompletion({ ...event, tabId: "missing", threadId: "missing-session" });
    expect(ctx.timers.current.tab).toBe(finished);
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.handleExternalAgentCompletion({ ...event, timestamp: new Date().toISOString() });
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.timers.current.tab.startedAt).toBeGreaterThan(finished.finishedAt);
    expect(ctx.histories.current.tab).toHaveLength(1);
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("长任务结束后收到另一个标签的索引推送，点击查看会话历史仍打开原对话", async () => {
    const ctx = createRuntime();
    const { runtime, tabs, bindings } = ctx;
    const second = { ...tabs.current.project[0], id: "second", historySessionId: "" };
    tabs.current.project.push(second);
    delete ctx.timers.current.tab;
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const current = { id: "work-session", providerId: "codex", date: new Date(Date.now() - 60 * 60_000).toISOString() };
    await vi.advanceTimersByTimeAsync(7 * 60_000);
    runtime.processCodexProgramStatus("tab", "state=done:app=codex");
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    runtime.processCodexProgramStatus("second", "state=working:app=codex");
    const incoming = { ...current, id: "second-session", date: new Date().toISOString() };
    for (const id of ["tab", "second"]) bindings.historyBindingRetryByTabRef.current.set(id, { expiresAt: Date.now() + 60_000 });
    runtime.bindPendingHistoryFromIndexItems([incoming]);
    expect(ctx.sessions.current).toEqual({ second: incoming.id });
    const entry = runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("tab"), [incoming, current], true);
    expect(entry.match).toBe(current);
    expect(ctx.sessions.current.tab).toBe(current.id);
    expect(runtime.resolveExternalTabId({ providerId: "codex", tabId: "tab", cwd: "/workspace/work", threadId: current.id })).toBe("tab");
    bindings.openHistoryForTabRef.current = runtime.openHistoryForTab;
    const bar = document.createElement("div");
    const root = createRoot(bar);
    try {
      flushSync(() => root.render(runtime.renderAgentTurnStatusBar(tabs.current.project[0], null, "")));
      bar.querySelector<HTMLButtonElement>('button[aria-label="terminal:viewSessionHistory"]')!.click();
      expect(bindings.setHistoryDetailLayoutMode).toHaveBeenCalledWith("split");
      expect(bindings.openHistorySession).toHaveBeenCalledWith(current, "today", "tab");
      expect(bindings.prefetchHistoryForTab).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
  });

  it.each(["codex", "claude", "gemini", "grok", "antigravity"])("%s 查看未缓存的历史时先分屏，加载完成不重置手动布局", async (providerId) => {
    const { runtime, bindings } = createRuntime(providerId);
    const match = { id: "work-session", providerId };
    bindings.prefetchHistoryForTab.mockResolvedValue({ match });
    const opening = runtime.openHistoryForTab("tab");
    expect(bindings.setHistoryDetailLayoutMode).toHaveBeenCalledWith("split");
    await opening;
    expect(bindings.openHistorySession).toHaveBeenCalledWith(match, "today", "tab");
    expect(bindings.setHistoryDetailLayoutMode).toHaveBeenCalledTimes(1);
  });

  it("两个同项目的新标签同时等待首轮时，一条增量不能让先遍历的标签抢走会话", () => {
    const { runtime, tabs, timers, bindings, sessions } = createRuntime();
    tabs.current.project[0].historySessionId = "";
    tabs.current.project.push({ ...tabs.current.project[0], id: "second" });
    for (const id of ["tab", "second"]) {
      bindings.historyActiveTurnStartedAtByTabRef.current[id] = Date.now();
      bindings.historyBindingRetryByTabRef.current.set(id, { expiresAt: Date.now() + 60_000 });
    }
    runtime.bindPendingHistoryFromIndexItems([{ id: "new", providerId: "codex", date: new Date().toISOString() }]);
    timers.current.second = { ...timers.current.tab };
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: "new", turnId: "turn", timestamp: new Date().toISOString() });
    runtime.bindPendingHistoryFromIndexItems([{ id: "new", providerId: "codex", date: new Date().toISOString() }]);
    expect(sessions.current).toEqual({});
  });

  it.each(["增量", "整页"])("已有绑定的标签切换会话，%s索引先到也不能被正在首发的标签抢走", (source) => {
    const { runtime, tabs, bindings, scans } = createRuntime();
    tabs.current.project.push({ ...tabs.current.project[0], id: "second", historySessionId: "" });
    bindings.ptyByTabRef.current.second = "second-pty";
    for (const id of ["tab", "second"]) {
      runtime.processCodexProgramStatus(id, "state=working:app=codex");
      scans.current[id].currentPrompt = id + " 的任务";
      bindings.historyBindingRetryByTabRef.current.set(id, { expiresAt: Date.now() + 60_000 });
    }
    const row = { id: "new", providerId: "codex", date: new Date().toISOString(), preview: scans.current.tab.currentPrompt };
    if (source === "增量") runtime.bindPendingHistoryFromIndexItems([row]);
    else runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("second"), [row], true);
    expect(tabs.current.project[1].historySessionId).toBe("");
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: row.id, turnId: "turn", timestamp: row.date });
    runtime.bindPendingHistoryFromIndexItems([row]);
    runtime.bindPendingHistoryFromIndexItems([{ ...row, id: "own", preview: scans.current.second.currentPrompt }]);
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual(["new", "own"]);
  });

  it.each([true, false])("共享通知借用空闲标签号，只有当前终端轮次输入匹配时才接管，匹配=%s", async (matches) => {
    const { runtime, tabs, bindings, scans } = createRuntime();
    tabs.current.project.push({ ...tabs.current.project[0], id: "idle", historySessionId: "idle-session" });
    bindings.ptyByTabRef.current.idle = "idle-pty";
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const row = { id: "next", filePath: "next.jsonl", providerId: "codex", date: new Date(Date.now() - 60_000).toISOString() };
    bindings.window.host.history.detailPreview.mockResolvedValue({ ok: true, value: [{ message: { role: "user", turnId: "turn",
      content: [{ type: "input_text", text: matches ? scans.current.tab.currentPrompt : "其他任务" }] } }] });
    runtime.handleExternalAgentCompletion({ tabId: "idle", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: row.id, turnId: "turn", timestamp: new Date().toISOString() });
    runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("tab"), [row], true);
    await vi.advanceTimersByTimeAsync(0);
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual([matches ? "next" : "work-session", "idle-session"]);
  });

  it("另一标签尚未发送时，当前标签明确提交的首条消息仍能确认切换", () => {
    const { runtime, tabs, sessions, scans } = createRuntime();
    tabs.current.project.push({ ...tabs.current.project[0], historySessionId: "", id: "second" });
    scans.current.tab.currentPrompt = "检查本轮的队列顺序";
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const row = { id: "new", providerId: "codex", date: new Date().toISOString(), preview: scans.current.tab.currentPrompt };
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: row.id, turnId: "turn", timestamp: row.date });
    const context = runtime.resolveHistoryTabLookupContext("tab");
    expect(runtime.resolveHistoryBindingForTab(context, [{ ...row, preview: "另一轮输入" }], true)).toBeNull();
    expect(runtime.resolveHistoryBindingForTab(context, [row], true)?.match).toBe(row);
    expect(sessions.current).toEqual({ tab: row.id });
  });

  it("双新标签的共享通知和索引早于另一终端状态时，不提前认领它的会话", () => {
    const { runtime, tabs, bindings, sessions } = createRuntime();
    tabs.current.project[0].historySessionId = "";
    tabs.current.project.push({ ...tabs.current.project[0], id: "second" });
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    bindings.historyBindingRetryByTabRef.current.set("tab", { expiresAt: Date.now() + 60_000 });
    const row = { id: "other", providerId: "codex", date: new Date().toISOString() };
    runtime.bindPendingHistoryFromIndexItems([row]);
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: row.id, turnId: "another", timestamp: row.date });
    runtime.bindPendingHistoryFromIndexItems([row]);
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work",
      threadId: row.id, turnId: "another", timestamp: row.date, preview: "另一个标签的回复" });
    expect(bindings.pendingOscCompletionPreviewRef.current).toEqual({});
    expect(sessions.current).toEqual({});
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual(["", ""]);
  });

  it.each(["仅新标签提交", "另一标签提交", "两边提交相同内容"])("新标签收到早于另一标签工作状态的恢复通知，%s", async (scenario) => {
    const { runtime, tabs, bindings, scans } = createRuntime();
    tabs.current.project[0].historySessionId = "";
    tabs.current.project.push({ ...tabs.current.project[0], id: "second", historySessionId: "prior" });
    bindings.ptyByTabRef.current.second = "second-pty";
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const row = { id: "resume", providerId: "codex", filePath: "resume.jsonl", date: new Date(Date.now() - 60_000).toISOString() };
    const text = scenario === "另一标签提交" ? "另一标签的新任务" : scans.current.tab.currentPrompt;
    if (scenario === "两边提交相同内容") {
      // 与输入框发送顺序一致，提交时已记录输入并启动计时，但终端还未报告工作状态。
      runtime.resetCodexErrorScanForTab("second", "user-send", { advanceTurn: true, prompt: text, clearFrameState: true });
      runtime.startAgentTurnTimer("second");
      expect(bindings.codexProgramByTabRef.current).not.toHaveProperty("second");
    }
    bindings.window.host.history.detailPreview.mockResolvedValue({ ok: true, value: [{ message: { role: "user", turnId: "resume-turn",
      content: [{ type: "input_text", text }] } }] });
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: row.id, turnId: "resume-turn", timestamp: new Date().toISOString() });
    runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("tab"), [row], true);
    await vi.advanceTimersByTimeAsync(0);
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual([scenario === "仅新标签提交" ? row.id : "", "prior"]);
    if (scenario !== "另一标签提交") return;
    runtime.processCodexProgramStatus("second", "state=working:app=codex");
    scans.current.second.currentPrompt = text;
    runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("tab"), [row], true);
    await vi.advanceTimersByTimeAsync(0);
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual(["", row.id]);
  });

  it("从未发过消息的空白标签不能按创建时间认领唯一的旧记录", () => {
    const { runtime, tabs, sessions } = createRuntime();
    Object.assign(tabs.current.project[0], { historySessionId: "", createdAt: Date.now() });
    const prior = { id: "prior", providerId: "codex", date: new Date(Date.now() - 30_000).toISOString() };
    expect(runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("tab"), [prior], true)).toBeNull();
    expect(sessions.current).toEqual({});
  });

  it.each(["并行", "空闲", "错标签", "旧轮次", "过期"])("恢复旧会话时按本轮输入核对共享通知，另一标签或通知状态为%s", async (scenario) => {
    const { runtime, tabs, sessions, bindings, scans } = createRuntime();
    const previous = scenario === "空闲" ? "" : "prior";
    tabs.current.project.push({ ...tabs.current.project[0], id: "second", historySessionId: previous });
    scans.current.tab.currentPrompt = "检查这个任务的进度";
    if (previous) runtime.processCodexProgramStatus("second", "state=working:app=codex");
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: "resumed", turnId: "turn", timestamp: new Date().toISOString() });
    const row = { id: "resumed", providerId: "codex", filePath: "session.jsonl", date: new Date().toISOString(), rawDate: new Date(Date.now() - 60_000).toISOString() };
    const preview = bindings.window.host.history.detailPreview;
    preview.mockResolvedValue({ ok: true, value: [{ message: { role: "user", turnId: scenario === "旧轮次" ? "past" : "turn",
      content: [{ type: "input_text", text: scenario === "错标签" ? "另一个任务" : scans.current.tab.currentPrompt }] } }] });
    const context = runtime.resolveHistoryTabLookupContext("tab");
    for (let i = 0; i < 2; i++) expect(runtime.resolveHistoryBindingForTab(context, [row], true)).toBeNull();
    expect(preview).toHaveBeenCalledOnce();
    if (scenario === "过期") {
      bindings.historyBindingRetryByTabRef.current.set("tab", { expiresAt: Date.now() });
      runtime.clearHistoryBindingRetry("tab");
    }
    await vi.advanceTimersByTimeAsync(0);
    const accept = scenario === "并行" || scenario === "空闲";
    expect(sessions.current.tab).toBe(accept ? row.id : undefined);
    expect(tabs.current.project[0].historySessionId).toBe(accept ? row.id : "work-session");
    expect(tabs.current.project[1].historySessionId).toBe(previous);
  });

  it.each(["只收到错投", "原通知先到", "原通知后到", "输入相同", "上轮相同", "重复通知", "查询中完成", "查询中换轮"])("按提交时刻和本轮输入确认恢复会话的标签，%s", async (scenario) => {
    const { runtime, tabs, timers, bindings, scans } = createRuntime();
    const previous = { ...tabs.current.project[0], id: "second", historySessionId: "prior" };
    tabs.current.project.push(previous);
    bindings.ptyByTabRef.current.second = "second-pty";
    runtime.processCodexProgramStatus("second", "state=working:app=codex");
    scans.current.second.currentPrompt = "继续";
    const finished = scenario === "上轮相同";
    if (finished) {
      runtime.completeAgentTurnTimer("second");
      await vi.advanceTimersByTimeAsync(1000);
    }
    delete timers.current.tab;
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    scans.current.tab.currentPrompt = scenario.endsWith("相同") ? "继续" : "整理改动";
    const event = { tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", timestamp: new Date().toISOString() };
    const original = { ...event, threadId: "work-session", turnId: "own" };
    const row = { id: "resumed", providerId: "codex", filePath: "resumed.jsonl", date: new Date(Date.now() - 60_000).toISOString() };
    bindings.window.host.history.detailPreview.mockResolvedValue({ ok: true, value: [
      { message: { role: "user", turnId: "recovery", content: [{ type: "input_text", text: "继续" }] } },
    ] });
    if (scenario === "原通知先到") runtime.handleExternalAgentCompletion(original);
    const recovery = { ...event, threadId: row.id, turnId: "recovery" };
    runtime.handleExternalAgentCompletion(recovery);
    if (scenario === "重复通知") runtime.handleExternalAgentCompletion({ ...recovery, tabId: "second" });
    if (scenario === "原通知后到") runtime.handleExternalAgentCompletion(original);
    const page = [row, { ...row, id: "work-session" }, { ...row, id: "prior" }];
    for (const tab of tabs.current.project)
      runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext(tab.id), page, true);
    if (scenario.startsWith("查询中")) {
      runtime.processCodexProgramStatus("second", "state=done:app=codex");
      if (scenario === "查询中换轮") {
        vi.setSystemTime(Date.now() + 1000);
        runtime.processCodexProgramStatus("second", "state=working:app=codex");
      }
    }
    await vi.advanceTimersByTimeAsync(0);
    const ambiguous = scenario === "输入相同" || scenario === "查询中换轮";
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual([
      finished ? row.id : "work-session", finished || ambiguous ? "prior" : row.id,
    ]);
    if (ambiguous) return;
    const owner = finished ? "tab" : "second";
    await runtime.openHistoryForTab(owner);
    expect(bindings.openHistorySession).toHaveBeenCalledWith(row, "today", owner);
    expect(runtime.resolveHistoryTabLookupContext("tab").pendingThreadId).toBeUndefined();
  });

  const sharedStarts = ["顺序", "倒序", "同样输入", "先发标签顺序", "先发标签倒序", "后发标签顺序", "后发标签倒序"];
  const tripleStarts = ["末发标签顺序", "末发标签倒序", "部分同样输入", "末发标签同样输入", "末发标签换位顺序"];
  it.each([
    ...sharedStarts.map((scenario) => ({ count: 2, scenario })),
    ...[...sharedStarts, ...tripleStarts].map((scenario) => ({ count: 3, scenario })),
  ])("$count 条恢复通知都投到同一标签时按轮次区分，$scenario", async ({ count, scenario }) => {
    const { runtime, tabs, bindings, scans } = createRuntime();
    const ids = ["tab", "second", "third"].slice(0, count);
    for (const id of ids.slice(1)) {
      tabs.current.project.push({ ...tabs.current.project[0], id, historySessionId: id + "-prior" });
      bindings.ptyByTabRef.current[id] = id + "-pty";
    }
    const previous = tabs.current.project.map((tab) => tab.historySessionId);
    const ambiguous = scenario === "部分同样输入" ? ["tab", "second"] : scenario.endsWith("同样输入") ? ids : [];
    const rows = ids.map((id) => ({ id: id + "-resumed", providerId: "codex", filePath: id + ".jsonl",
      date: new Date(Date.now() - 60_000).toISOString() }));
    const timestamps: string[] = [];
    for (const id of ids) {
      // 前两条同时提交，第三个标签晚启动，确保借出的标签号本身也要核对输入。
      const stagger = scenario === "末发标签同样输入" ? id === "third" : scenario.includes("标签");
      if (stagger) await vi.advanceTimersByTimeAsync(3000);
      runtime.processCodexProgramStatus(id, "state=working:app=codex");
      timestamps.push(new Date().toISOString());
      scans.current[id].currentPrompt = ambiguous.includes(id) ? "继续" : id + " 的任务";
    }
    if (scenario === "末发标签换位顺序") {
      // 第一条提交较晚，确认后第二条会转到第三个标签。两者输入相同，但第二条提交时第三个还没启动。
      timestamps[0] = timestamps[2];
      scans.current.third.currentPrompt = scans.current.second.currentPrompt;
    }
    bindings.window.host.history.detailPreview.mockImplementation(async ({ filePath }) => {
      const id = filePath.split(".")[0];
      return { ok: true, value: [{ message: { role: "user", turnId: id + "-turn",
        content: [{ type: "input_text", text: scans.current[id].currentPrompt }] } }] };
    });
    // 模拟真实预取异步返回，包含候选重新归属后发起的复查。
    bindings.prefetchHistoryForTabSilently.mockImplementation(async (id) => {
      const context = runtime.resolveHistoryTabLookupContext(id);
      await Promise.resolve();
      runtime.resolveHistoryBindingForTab(context, rows, true);
    });
    const tabId = scenario.startsWith("后发") ? "second" : scenario.startsWith("末发") ? "third" : "tab";
    const order = [...ids.keys()];
    if (!scenario.endsWith("顺序")) order.reverse();
    for (const i of order)
      runtime.handleExternalAgentCompletion({ providerId: "codex", tabId, cwd: "/workspace/work", notificationKind: "started",
        hookEventName: "UserPromptSubmit", threadId: rows[i].id, turnId: ids[i] + "-turn", timestamp: timestamps[i] });
    await vi.advanceTimersByTimeAsync(0);
    const expected = rows.map((row, i) => ambiguous.includes(ids[i]) ? previous[i] : row.id);
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual(expected);
    for (const [i, id] of ids.entries()) {
      if (ambiguous.includes(id)) continue;
      await runtime.openHistoryForTab(id);
      expect(bindings.openHistorySession).toHaveBeenLastCalledWith(rows[i], "today", id);
    }
  });

  it("候选过期后释放占用，过期查询和子代理记录都不能改绑", () => {
    const { runtime, sessions, bindings } = createRuntime();
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const row = { id: "new", providerId: "codex", date: new Date().toISOString() };
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: row.id, turnId: "turn", timestamp: row.date });
    const context = runtime.resolveHistoryTabLookupContext("tab");
    expect(runtime.collectHistorySessionIdsBoundToOtherTabs("another")).toContain(row.id);
    expect(runtime.resolveHistoryBindingForTab(context, [{ ...row, codexRelationship: { kind: "subagent" } }], true)).toBeNull();
    bindings.historyBindingRetryByTabRef.current.set("tab", { expiresAt: Date.now() });
    runtime.clearHistoryBindingRetry("tab");
    expect(runtime.collectHistorySessionIdsBoundToOtherTabs("another")).not.toContain(row.id);
    expect(runtime.resolveHistoryBindingForTab(context, [row], true)).toBeNull();
    expect(sessions.current).toEqual({});
  });

  it("终端内切换 Codex 会话时，只有本地工作状态和本轮提交一致才接受新编号", () => {
    const ctx = createRuntime();
    ctx.sessions.current.tab = "work-session";
    ctx.runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const start = { providerId: "codex", tabId: "tab", cwd: "/workspace/work", threadId: "new-session", turnId: "new-turn",
      hookEventName: "UserPromptSubmit", notificationKind: "started", timestamp: new Date().toISOString() };
    for (const change of [{ tabId: "shared-tab" }, { cwd: "/workspace/other" }, { threadId: "other-session" },
      { timestamp: new Date(Date.now() - 5_000).toISOString() }, { turnId: "" }, { agentId: "child" }])
      ctx.runtime.handleExternalAgentCompletion({ ...start, ...change });
    expect(ctx.bindings.prefetchHistoryForTabSilently).not.toHaveBeenCalled();
    ctx.runtime.handleExternalAgentCompletion(start);
    expect(ctx.sessions.current.tab).toBe("work-session");
    expect(ctx.bindings.prefetchHistoryForTabSilently).toHaveBeenCalledWith("tab", true);
    const context = ctx.runtime.resolveHistoryTabLookupContext("tab");
    const session = { id: start.threadId, providerId: "codex", date: new Date().toISOString() };
    expect(ctx.runtime.resolveHistoryBindingForTab(context, [session], true)?.match).toBe(session);
    ctx.runtime.handleExternalAgentCompletion({ ...start, threadId: "late" });
    expect(ctx.sessions.current.tab).toBe(start.threadId);
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it.each([false, true])("共享服务沿用旧标签号，先收到另一标签的索引=%s 时也不抢走历史", async (earlyIndex) => {
    const { runtime, tabs, timers, bindings, sessions } = createRuntime();
    const second = { ...tabs.current.project[0], id: "second", historySessionId: "" };
    tabs.current.project.push(second);
    bindings.ptyByTabRef.current.second = "second-pty";
    delete timers.current.tab;
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const event = { providerId: "codex", tabId: "tab", cwd: "/workspace/work", notificationKind: "started", hookEventName: "UserPromptSubmit" };
    await vi.advanceTimersByTimeAsync(1300);
    const incoming = { id: "other", providerId: "codex", date: new Date().toISOString() };
    runtime.handleExternalAgentCompletion({ ...event, threadId: incoming.id, turnId: "another", timestamp: incoming.date });
    if (earlyIndex) runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("tab"), [incoming], true);
    expect(tabs.current.project[0].historySessionId).toBe("work-session");
    await vi.advanceTimersByTimeAsync(50);
    runtime.processCodexProgramStatus("second", "state=working:app=codex");
    runtime.handleExternalAgentCompletion({ ...event, threadId: "work-session", turnId: "own", timestamp: new Date().toISOString() });
    const page = [incoming, { ...incoming, id: "work-session", date: new Date(Date.now() - 60_000).toISOString() }];
    for (const tab of tabs.current.project)
      runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext(tab.id), page, true);
    expect(sessions.current).toEqual({ tab: "work-session", second: incoming.id });
  });

  it.each([false, true])("两个标签并发提交，独立通知和乱序索引分别认领历史，已有绑定=%s", async (switching) => {
    const { runtime, tabs, timers, bindings, sessions } = createRuntime();
    if (!switching) tabs.current.project[0].historySessionId = "";
    tabs.current.project.push({ ...tabs.current.project[0], id: "second", historySessionId: switching ? "prior" : "" });
    bindings.ptyByTabRef.current.second = "second-pty";
    delete timers.current.tab;
    const ids = ["tab", "second"];
    for (const id of ids) {
      runtime.processCodexProgramStatus(id, "state=working:app=codex");
      bindings.historyBindingRetryByTabRef.current.set(id, { expiresAt: Date.now() + 60_000 });
      await vi.advanceTimersByTimeAsync(200);
    }
    const rows = ids.map((id) => ({ id: id + "-new", providerId: "codex", date: new Date().toISOString() }));
    runtime.bindPendingHistoryFromIndexItems([rows[1]]);
    expect(sessions.current).toEqual({});
    for (const [i, tabId] of ids.entries())
      runtime.handleExternalAgentCompletion({ tabId, providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
        notificationKind: "started", threadId: rows[i].id, turnId: tabId + "-turn", timestamp: new Date().toISOString() });
    for (const row of rows.reverse()) runtime.bindPendingHistoryFromIndexItems([row]);
    expect(tabs.current.project.map((tab) => tab.historySessionId)).toEqual(["tab-new", "second-new"]);
    expect(bindings.historyActiveTurnStartedAtByTabRef.current).toEqual({});
    expect(bindings.historyBindingRetryByTabRef.current.size).toBe(0);
  });

  it.each([5000, 5001, 15000])("切换会话后通知在第 %i 毫秒生成，旧查询不能盖过新编号", async (delay) => {
    const { runtime, timers, tabs, bindings } = createRuntime();
    delete timers.current.tab;
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    const old = { id: "work-session", providerId: "codex", date: new Date(Date.now() - 60_000).toISOString() };
    runtime.resolveHistoryBindingForTab(runtime.resolveHistoryTabLookupContext("tab"), [old], true);
    const stale = runtime.resolveHistoryTabLookupContext("tab");
    await vi.advanceTimersByTimeAsync(delay);
    runtime.handleExternalAgentCompletion({ tabId: "tab", providerId: "codex", cwd: "/workspace/work", hookEventName: "UserPromptSubmit",
      notificationKind: "started", threadId: "new", turnId: "new-turn", timestamp: new Date().toISOString() });
    expect(runtime.resolveHistoryBindingForTab(stale, [old], true)).toBeNull();
    const context = runtime.resolveHistoryTabLookupContext("tab");
    expect(runtime.resolveHistoryBindingForTab(context, [old], true)).toBeNull();
    const next = { ...old, id: "new", date: new Date().toISOString() };
    expect(runtime.resolveHistoryBindingForTab(context, [old, next], true)?.match).toBe(next);
    expect(tabs.current.project[0].historySessionId).toBe("new");
    expect(bindings.historyActiveTurnStartedAtByTabRef.current).toEqual({});
  });

  it("没有开始通知时，迟到的索引按本轮起止时间核对首次写入", async () => {
    const { runtime, timers, tabs } = createRuntime();
    tabs.current.project[0].historySessionId = "";
    delete timers.current.tab;
    runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    await vi.advanceTimersByTimeAsync(10001);
    const mine = { id: "mine", providerId: "codex", rawDate: new Date().toISOString(), date: new Date().toISOString() };
    runtime.processCodexProgramStatus("tab", "state=done:app=codex");
    await vi.advanceTimersByTimeAsync(3000);
    const other = { ...mine, id: "later", rawDate: new Date().toISOString() };
    const context = runtime.resolveHistoryTabLookupContext("tab");
    expect(runtime.resolveHistoryBindingForTab(context, [other], true)).toBeNull();
    expect(runtime.resolveHistoryBindingForTab(context, [other, mine], true)?.match).toBe(mine);
  });

  it("同项目旧会话晚到的完成通知不能抢走刚开始的会话历史", async () => {
    const ctx = createRuntime();
    ctx.tabs.current.project[0].historySessionId = "";
    const shared = { providerId: "codex", tabId: "shared-service-tab", cwd: "/workspace/work" };
    ctx.runtime.handleExternalAgentCompletion({
      ...shared, threadId: "current-session", notificationKind: "started", timestamp: new Date().toISOString(),
    });
    await vi.advanceTimersByTimeAsync(17_000);
    ctx.runtime.handleExternalAgentCompletion({
      ...shared, threadId: "previous-session", hookEventName: "Stop", timestamp: new Date().toISOString(),
    });
    // 共享来源的标签号只能暂存候选，真正写入仍要等本轮输入和索引吻合。
    const context = ctx.runtime.resolveHistoryTabLookupContext("tab");
    expect(context.pendingThreadId).toBe("current-session");
    expect(ctx.sessions.current.tab).toBeUndefined();
    ctx.runtime.resolveHistoryBindingForTab(context, [{ id: "current-session", providerId: "codex",
      date: new Date().toISOString(), preview: "continue" }], true);
    expect(ctx.sessions.current.tab).toBe("current-session");
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
    ctx.runtime.handleExternalAgentCompletion({
      ...shared, threadId: "current-session", hookEventName: "Stop", preview: "当前任务已完成",
    });
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledWith("tab", "当前任务已完成");
  });

  it("失败后从终端重新提交，清除旧错误、重试次数和完成去重记录", () => {
    const ctx = createRuntime();
    ctx.timers.current.tab.status = "failed";
    ctx.scans.current.tab.autoContinueAttempts = 3;
    ctx.scans.current.tab.turnOutputText = ERROR;
    ctx.snapshots.current.tab = { preview: "旧回复", ts: Date.now() - 1000 };
    ctx.runtime.handleExternalAgentCompletion({ providerId: "codex", tabId: "tab", threadId: "work-session", notificationKind: "started" });
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.scans.current.tab).toMatchObject({ turn: 2, autoContinueAttempts: 0, turnOutputText: "", currentPrompt: "" });
    expect(ctx.snapshots.current.tab).toBeUndefined();
    expect(ctx.notify).not.toHaveBeenCalled();
  });
});

describe("同一终端切换会话的主进程和页面联动", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it.each(["codex", "gemini", "grok", "antigravity", "claude", "claude-local", "claude-enter"])("%s 第二轮换号仍只计时、完成和通知一次", async mode => {
    const providerId = mode.startsWith("claude") ? "claude" : mode;
    const ctx = createRuntime(providerId);
    delete ctx.timers.current.tab;
    ctx.tabs.current.project[0].historySessionId = "";
    ctx.setScreen("");
    const bindings: string[] = [];
    const starts: number[] = [];
    const ledger = new SessionOwnership((_owner, message) => {
      if (message.binding) bindings.push(message.binding);
      ctx.runtime.handleExternalAgentCompletion(message);
    }, () => {
      // 原生事件直接开始的轮次不再通过页面回报 start，在主进程核对真实起点。
      const task = ledger.tasks()[0];
      if (task?.running) starts.push(task.turn);
    });
    const cwd = "/workspace/work";
    ledger.open("pty", "tab", providerId, [cwd], 1);
    const turn = vi.fn(async (id: string, action: string, at: number, value?: string, name?: string) =>
      ledger.action(1, id, action, at, value, name));
    Object.assign(ctx.bindings.window.host, { notifications: { turn } });
    for (const threadId of ["first", "second"]) {
      const enter = mode === "claude-enter" && threadId === "second";
      const direct = enter || (mode === "claude-local" && threadId === "second");
      if (direct) {
        ledger.action(1, "pty", "prepare", Date.now(), "/model opus");
        ctx.runtime.prepareClaudeTurn("tab", "/model opus", Date.now());
        ctx.runtime.processClaudePtyActivity("pty", "Set model");
        await vi.advanceTimersByTimeAsync(enter ? 5000 : 600_000);
        ctx.runtime.checkClaudeTurnState();
      }
      const text = "问题 " + threadId;
      const submittedAt = Date.now();
      if (enter) {
        // 本地命令后很快直接回车，工作状态还可能早于提交钩子。
        const screen = { text, lines: ["❯ " + text], cursorAbsY: 0, startAbsY: 0 };
        ctx.readScreen.mockReturnValueOnce(screen);
        ctx.runtime.onKeyDownCapture({ key: "Enter" });
        expect(turn).toHaveBeenCalledWith("pty", "prepare", submittedAt, text);
        ctx.setProgramStatus("working");
        ctx.runtime.processClaudePtyActivity("pty", "开始");
        ctx.runtime.checkClaudeTurnState();
      } else expect(ledger.action(1, "pty", "prepare", submittedAt, text)).toBe(true);
      if (providerId === "claude" && !direct) ctx.runtime.prepareClaudeTurn("tab", text, submittedAt);
      await vi.advanceTimersByTimeAsync(300);
      const start = Date.now();
      const event = { tabId: "tab", providerId, cwd, threadId };
      ledger.notify({ ...event, notificationKind: "started", timestamp: new Date().toISOString() });
      if (providerId === "claude" && !enter) {
        ctx.setProgramStatus("working");
        ctx.runtime.processClaudePtyActivity("pty", "开始");
        ctx.runtime.checkClaudeTurnState();
      }
      const startedAt = providerId === "claude" && (!direct || enter) ? submittedAt : start;
      expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt });
      await vi.advanceTimersByTimeAsync(700);
      await ledger.observe([{ providerId, resumeId: threadId, dirKey: cwd, filePath: "/history/" + threadId, date: Date.now() }],
        async () => ({ at: start + 5, text }));
      ledger.notify({ ...event, timestamp: new Date().toISOString(), preview: "回复 " + threadId });
      if (providerId === "claude") {
        ctx.setProgramStatus("done", "回复 " + threadId);
        ctx.runtime.processClaudePtyActivity("pty", "完成");
        await vi.advanceTimersByTimeAsync(2500);
        ctx.runtime.checkClaudeTurnState();
      }
      await vi.advanceTimersByTimeAsync(10_000);
      expect(ctx.timers.current.tab).toMatchObject({ status: "done", startedAt });
      expect(ctx.notify).toHaveBeenCalledOnce();
      expect(starts.splice(0)).toEqual([startedAt]);
      expect(turn.mock.calls.filter(([, action]) => action === "finish").map(([, , at]) => at)).toEqual([startedAt]);
      expect(ledger.tasks()[0].running).toBe(false);
      expect(ctx.sessions.current.tab).toBe(threadId);
      expect(ctx.tabs.current.project[0].historySessionId).toBe(threadId);
      ctx.notify.mockClear();
      turn.mockClear();
    }
    expect(bindings).toEqual(["first", "second"]);
  });

  it("Claude 工作中收到补充后，页面跟随主进程换轮并只完成一次", async () => {
    const ctx = createRuntime("claude");
    delete ctx.timers.current.tab;
    const ledger = new SessionOwnership((_owner, message) => ctx.runtime.handleExternalAgentCompletion(message));
    const cwd = "/workspace/work";
    ledger.open("pty", "tab", "claude", [cwd], 1);
    const turn = vi.fn(async (id: string, action: string, at: number, value?: string, name?: string) =>
      ledger.action(1, id, action, at, value, name));
    Object.assign(ctx.bindings.window.host, { notifications: { turn } });
    const event = { tabId: "tab", providerId: "claude", cwd, threadId: "work-session" };
    const submittedAt = Date.now();
    ctx.runtime.prepareClaudeTurn("tab", "原任务", submittedAt);
    ctx.setProgramStatus("working");
    ctx.runtime.processClaudePtyActivity("pty", "开始");
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(300);
    ledger.notify({ ...event, notificationKind: "started", timestamp: new Date().toISOString() });
    expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt: submittedAt });
    await vi.advanceTimersByTimeAsync(5000);
    const addedAt = Date.now();
    ledger.notify({ ...event, notificationKind: "started", timestamp: new Date().toISOString() });
    expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt: addedAt });
    await vi.advanceTimersByTimeAsync(1000);
    ledger.notify({ ...event, timestamp: new Date().toISOString(), preview: "按补充完成" });
    ctx.setProgramStatus("done", "按补充完成");
    ctx.runtime.processClaudePtyActivity("pty", "完成");
    await vi.advanceTimersByTimeAsync(2500);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    expect(turn.mock.calls.filter(([, action]) => action === "finish").map(([, , at]) => at)).toEqual([addedAt]);
    expect(ledger.tasks()[0].running).toBe(false);
    expect(ctx.notify).toHaveBeenCalledOnce();
  });
});

describe("Claude 完成与 goal 续跑实际调用链", () => {
  const idle = "任务完成。\n────────────────\n❯ \n────────────────\n⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents";
  const busy = `${idle} · esc to interrupt`;

  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it.each(["常规", "两次轮询间完成", "工作时始终有待解析输出", "工作早于提交记录", "提交钩子迟到", "停止钩子先到"])("Claude %s 仍从提交起算且只完成一次", async mode => {
    const ctx = createRuntime("claude");
    ctx.setScreen("");
    ctx.setProgramStatus("done", "上一轮");
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
    await vi.advanceTimersByTimeAsync(20_000);
    ctx.notify.mockClear();
    ctx.autoCommit.mockClear();
    const turn = vi.fn(async (_pty: string, _event: string, _at: number) => true);
    Object.assign(ctx.bindings.window.host, { notifications: { turn } });
    if (mode === "工作早于提交记录") {
      ctx.setProgramStatus("working");
      ctx.runtime.processClaudePtyActivity("pty", "开始");
      await vi.advanceTimersByTimeAsync(60);
    }
    const submittedAt = Date.now();
    ctx.claudeProbes.current.tab = { submittedAt };
    await vi.advanceTimersByTimeAsync(50);
    if (mode !== "工作早于提交记录") {
      ctx.setProgramStatus("working");
      ctx.runtime.processClaudePtyActivity("pty", "开始");
    }
    if (mode === "提交钩子迟到") {
      await vi.advanceTimersByTimeAsync(80);
      ctx.runtime.handleExternalAgentCompletion({ providerId: "claude", tabId: "tab", ptyId: "pty", notificationKind: "started", timestamp: new Date().toISOString() });
    }
    ctx.setPendingOutput(mode === "工作时始终有待解析输出");
    if (mode === "两次轮询间完成" || mode === "停止钩子先到") await vi.advanceTimersByTimeAsync(800);
    else for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      ctx.runtime.checkClaudeTurnState();
    }
    if (mode === "工作早于提交记录" || mode === "提交钩子迟到") expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setPendingOutput(false);
    ctx.setProgramStatus("done", "本轮回复");
    ctx.runtime.processClaudePtyActivity("pty", "完成");
    if (mode === "停止钩子先到") await ctx.runtime.handleAgentCompletion("tab", "本轮回复", "external");
    await vi.advanceTimersByTimeAsync(2499);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.notify).toHaveBeenCalledOnce();
    expect(ctx.autoCommit).toHaveBeenCalledOnce();
    expect(ctx.timers.current.tab).toMatchObject({ status: "done", startedAt: submittedAt });
    expect(turn.mock.calls.map(([, event, at]) => [event, at])).toEqual([["start", submittedAt], ["finish", submittedAt]]);
  });

  it.each(["应用", "终端"])("Claude 在%s输入本地命令短暂工作后回到空闲，不得占用下一次终端回车", async entry => {
    const ctx = createRuntime("claude");
    delete ctx.timers.current.tab;
    const turn = vi.fn(async () => true);
    Object.assign(ctx.bindings.window.host, { notifications: { turn } });
    const command = "/model sonnet";
    if (entry === "应用") {
      ctx.runtime.prepareClaudeTurn("tab", command, Date.now());
    } else {
      const screen = { text: command, lines: ["❯ " + command], cursorAbsY: 0, startAbsY: 0 };
      ctx.readScreen.mockReturnValueOnce(screen);
      ctx.runtime.onKeyDownCapture({ key: "Enter" });
      expect(turn).toHaveBeenCalledWith("pty", "prepare", Date.now(), command);
      turn.mockClear();
    }
    await vi.advanceTimersByTimeAsync(24);
    ctx.setProgramStatus("working");
    ctx.runtime.processClaudePtyActivity("pty", "开始");
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(93);
    ctx.setProgramStatus("idle");
    ctx.runtime.processClaudePtyActivity("pty", "Set model to Sonnet");
    await vi.advanceTimersByTimeAsync(31_000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toBeUndefined();
    expect(turn).not.toHaveBeenCalled();
    const screen = { text: "❯ 新问题", lines: ["❯ 新问题"], cursorAbsY: 0, startAbsY: 0 };
    ctx.readScreen.mockReturnValueOnce(screen);
    ctx.runtime.onKeyDownCapture({ key: "Enter" });
    const submittedAt = Date.now();
    expect(turn).toHaveBeenCalledWith("pty", "prepare", submittedAt, "新问题");
    ctx.setProgramStatus("working");
    ctx.runtime.processClaudePtyActivity("pty", "开始");
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt: submittedAt });
  });

  it("Claude 持续工作的斜杠命令在下一次轮询仍从本次提交计时", async () => {
    const ctx = createRuntime("claude");
    delete ctx.timers.current.tab;
    const submittedAt = Date.now();
    ctx.runtime.prepareClaudeTurn("tab", "/review", submittedAt);
    ctx.setProgramStatus("working");
    ctx.runtime.processClaudePtyActivity("pty", "开始");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt: submittedAt });
  });

  it.each(["钩子拒绝", "上一轮完成"])("Claude %s 不得启动或结算新一轮", async mode => {
    const ctx = createRuntime("claude");
    delete ctx.timers.current.tab;
    const turn = vi.fn(async () => true);
    Object.assign(ctx.bindings.window.host, { notifications: { turn } });
    ctx.setProgramStatus("done", "旧回复");
    await vi.advanceTimersByTimeAsync(4000);
    ctx.claudeProbes.current.tab = { submittedAt: Date.now() };
    ctx.runtime.processClaudePtyActivity("pty", "输入回显");
    if (mode === "钩子拒绝") {
      ctx.setProgramStatus("working");
      ctx.setScreen("Working… (running UserPromptSubmit hook)");
      ctx.runtime.checkClaudeTurnState();
      ctx.setProgramStatus("idle");
      ctx.runtime.processClaudePtyActivity("pty", "\x1b]7501;state=idle:app=claude-code\x07\r∷ UserPromptSubmit operation blocked by hook:\r  [example]: blocked\r\r  Original prompt: test");
      expect(ctx.bindings.refreshClaudeBlock).toHaveBeenCalledOnce();
    }
    await vi.advanceTimersByTimeAsync(4000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toBeUndefined();
    expect(turn).not.toHaveBeenCalled();
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(ctx.autoCommit).not.toHaveBeenCalled();
  });

  it("官方完成状态不依赖 Stop、结束耗时行或输入框；迟到通知不重复完成", async () => {
    const ctx = createRuntime("claude");
    ctx.setScreen("");
    ctx.setProgramStatus("done", "最终回复");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    ctx.runtime.checkClaudeTurnState();
    ctx.runtime.handleAgentCompletion("tab", "最终回复", "external");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.chime).toHaveBeenCalledTimes(1);
    expect(ctx.autoCommit).toHaveBeenCalledTimes(1);
  });

  it.each(["working", "blocked", "idle", "error"] as const)("官方 %s 状态阻止旧 Stop 和空闲画面提前报完成", async (state) => {
    const ctx = createRuntime("claude");
    ctx.setScreen(idle);
    ctx.runtime.handleAgentCompletion("tab", "停止检查", "external");
    ctx.setProgramStatus(state);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(10_000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("done 后恢复执行会重启计时，旧 done 不能结束新发送的一轮", async () => {
    const ctx = createRuntime("claude");
    ctx.setProgramStatus("done");
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
    await vi.advanceTimersByTimeAsync(10_000);
    ctx.runtime.startAgentTurnTimer("tab");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setProgramStatus("done");
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
    await vi.advanceTimersByTimeAsync(1000);
    ctx.setProgramStatus("working");
    ctx.runtime.processClaudePtyActivity("pty", "新状态");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setProgramStatus("done");
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledTimes(3);
  });

  it("完成状态遇到未解析输出及窗口回放会等待，后续 working 会撤销完成", async () => {
    const ctx = createRuntime("claude");
    ctx.setProgramStatus("done");
    ctx.setPendingOutput(true);
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setPendingOutput(false);
    ctx.setResizing(true);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setResizing(false);
    ctx.setProgramStatus("working");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("Stop 后继续执行不提前结束、响铃或自动提交；最终空闲后只完成一次", async () => {
    const ctx = createRuntime("claude");
    const startedAt = ctx.timers.current.tab.startedAt;
    ctx.setScreen(busy);
    ctx.runtime.handleExternalAgentCompletion({ providerId: "claude", tabId: "tab", threadId: "work-session", preview: "继续检查" });
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(10_000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt });
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(ctx.chime).not.toHaveBeenCalled();
    expect(ctx.autoCommit).not.toHaveBeenCalled();

    ctx.runtime.handleExternalAgentCompletion({ providerId: "claude", tabId: "tab", preview: "最终完成" });
    ctx.setScreen(idle);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toMatchObject({ status: "done", startedAt, elapsedMs: 14_000 });
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.notify).toHaveBeenCalledWith("tab", "最终完成");
    expect(ctx.chime).toHaveBeenCalledTimes(1);
    expect(ctx.autoCommit).toHaveBeenCalledTimes(1);
  });

  it("goal 在已完成后自动续跑，无需发送消息即可开启新计时，并能再次结束", async () => {
    const ctx = createRuntime("claude");
    ctx.setScreen(idle);
    ctx.runtime.handleAgentCompletion("tab", "第一轮", "external");
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    const finishedAt = ctx.timers.current.tab.finishedAt;
    expect(ctx.timers.current.tab.status).toBe("done");

    await vi.advanceTimersByTimeAsync(20_000);
    ctx.setScreen(`Goal not yet met… continuing\n${busy}`);
    ctx.runtime.processClaudePtyActivity("pty", "Goal not yet met… continuing");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt: finishedAt + 20_000 });
    expect(ctx.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    ctx.runtime.handleAgentCompletion("tab", "第二轮", "external");
    ctx.setScreen(idle);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toMatchObject({ status: "done", elapsedMs: 8000 });
    expect(ctx.histories.current.tab).toHaveLength(2);
    expect(ctx.histories.current.tab.reduce((total: number, turn: { elapsedMs: number }) => total + turn.elapsedMs, 0)).toBe(12_000);
    expect(ctx.notify).toHaveBeenCalledTimes(2);
  });

  it("Claude 全屏光标停在正文时，停止候选仍要核对底部的后台任务栏", async () => {
    const ctx = createRuntime("claude");
    const lines = ["完成", ...Array(40).fill(""), "──────", "❯", "──────", "⏸ manual mode on · 1 shell · ↓ to manage"];
    ctx.readScreen.mockImplementation((_id?: string, options?: { linesAfter: number }) => {
      const visible = lines.slice(0, 1 + (options?.linesAfter ?? 0));
      return { lines: visible, text: visible.join("\n") };
    });
    ctx.runtime.handleAgentCompletion("tab", "最终回复", "external");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.bindings.window.host.aiControl.signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "done", preview: "最终回复" }));
  });

  it("新输入清理上一轮停止候选，迟到的旧 Stop 不得结束新轮次", async () => {
    const ctx = createRuntime("claude");
    ctx.runtime.handleAgentCompletion("tab", "旧回复", "external");
    ctx.timers.current.tab.status = "done";
    const oldTimestamp = new Date().toISOString();
    await vi.advanceTimersByTimeAsync(10_000);
    ctx.runtime.startAgentTurnTimer("tab");
    expect(ctx.claudeCandidates.current.tab).toBeUndefined();
    ctx.runtime.handleExternalAgentCompletion({ providerId: "claude", tabId: "tab", preview: "旧回复", timestamp: oldTimestamp });
    ctx.setScreen(idle);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("新轮 Stop 先于终端空闲画面到达，自动启动后仍能确认完成", async () => {
    const ctx = createRuntime("claude");
    ctx.timers.current.tab.status = "done";
    ctx.setScreen(busy);
    ctx.runtime.processClaudePtyActivity("pty", "继续执行");
    ctx.runtime.handleAgentCompletion("tab", "新轮最终回复", "external");
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setScreen(idle);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledWith("tab", "新轮最终回复");
  });

  it("双通道的迟到完成事件经屏幕确认后仍去重，不重复响铃或提交", async () => {
    const ctx = createRuntime("claude");
    ctx.setScreen(idle);
    ctx.runtime.handleAgentCompletion("tab", "已完成", "external");
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    ctx.runtime.handleAgentCompletion("tab", "已完成", "osc");
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.chime).toHaveBeenCalledTimes(1);
    expect(ctx.autoCommit).toHaveBeenCalledTimes(1);
  });

  it.each(["escape", "context-menu"])("%s 不打断仍在运行的任务，稳定空闲后只回信一次", async action => {
    const ctx = createRuntime("claude");
    const { signal } = ctx.bindings.window.host.aiControl;
    const { startedAt } = ctx.timers.current.tab;
    ctx.setScreen(busy);
    ctx.runtime.handleAgentCompletion("tab", "最终回复", "external");
    if (action === "escape") ctx.runtime.handleAgentEscape("tab");
    else ctx.runtime.cancelAgentTurnTimer("tab", action);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab).toMatchObject({ status: "working", startedAt });
    expect(signal).not.toHaveBeenCalled();
    ctx.setScreen(idle);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    ctx.runtime.checkClaudeTurnState();
    expect(signal).toHaveBeenCalledOnce();
    expect(signal).toHaveBeenCalledWith("pty", { state: "done", startedAt, preview: "最终回复" });
    if (action === "context-menu") expect(ctx.histories.current.tab).toEqual([]);
  });

  it.each(["working", "idle"] as const)("Esc 后短暂切换到 %s 又继续工作，仍收到正常完成回信", async state => {
    const ctx = createRuntime("claude");
    const { signal } = ctx.bindings.window.host.aiControl;
    ctx.setProgramStatus("working");
    ctx.runtime.handleAgentEscape("tab");
    ctx.setProgramStatus(state);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(1000);
    ctx.setProgramStatus("working");
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(signal).not.toHaveBeenCalled();
    ctx.setProgramStatus("done", "最终回复");
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(signal).toHaveBeenCalledOnce();
    expect(signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "done", preview: "最终回复" }));
  });

  it("Esc 后引擎确认稳定空闲才上报一次中断", async () => {
    const ctx = createRuntime("claude");
    const { signal } = ctx.bindings.window.host.aiControl;
    ctx.setProgramStatus("working");
    ctx.runtime.handleAgentEscape("tab");
    ctx.setProgramStatus("idle");
    ctx.runtime.checkClaudeTurnState();
    expect(signal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    ctx.runtime.checkClaudeTurnState();
    expect(signal).toHaveBeenCalledOnce();
    expect(signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "interrupted" }));
  });

  it("真实中断或终端退出后清理旧候选，旧画面不触发通知或重启", async () => {
    for (const action of ["interruptAgentTurnTimer", "cancelAgentTurnTimer"]) {
      const ctx = createRuntime("claude");
      ctx.runtime.handleAgentCompletion("tab", "旧候选", "external");
      ctx.runtime[action]("tab", "pty-exit");
      ctx.setScreen(idle);
      ctx.runtime.checkClaudeTurnState();
      await vi.advanceTimersByTimeAsync(3000);
      ctx.runtime.checkClaudeTurnState();
      ctx.setScreen(busy);
      ctx.runtime.processClaudePtyActivity("pty", "旧画面重绘");
      ctx.runtime.checkClaudeTurnState();
      expect(ctx.timers.current.tab?.status).not.toBe("working");
      expect(ctx.notify).not.toHaveBeenCalled();
    }
  });

  it("输出待解析及窗口回放不确认完成；没有新输出的旧运行画面也不重启计时", async () => {
    const ctx = createRuntime("claude");
    ctx.setScreen(idle);
    ctx.runtime.handleAgentCompletion("tab", "已完成", "osc");
    ctx.setPendingOutput(true);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(5000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setPendingOutput(false);
    ctx.setResizing(true);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.setResizing(false);
    ctx.runtime.checkClaudeTurnState();
    await vi.advanceTimersByTimeAsync(3000);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
    ctx.setScreen(busy);
    ctx.runtime.checkClaudeTurnState();
    expect(ctx.timers.current.tab.status).toBe("done");
  });
});

/** 为真实应用闭包提供终端、通知、设置及 React 状态边界。 */
function createRuntime(providerId = "codex") {
  let foreground = false;
  let screen = FINAL_SCREEN;
  let screenRevision = 0;
  const readScreen = vi.fn(() => ({ text: screen, lines: screen.split("\n") }));
  let programStatus: TerminalProgramStatus | null = null;
  let pendingOutput = false;
  let resizing = false;
  const timers = { current: { tab: { status: "working", startedAt: Date.now() - 1000, elapsedMs: 0 } } as Record<string, any> };
  const histories = { current: {} as Record<string, any[]> };
  const scans = { current: {} as Record<string, any> };
  const handled = { current: {} as Record<string, any[]> };
  const prefs = { current: { ...settings.DEFAULT_CODEX_ERROR_HANDLING_PREFS, autoContinueDelaySeconds: 5 } };
  const notify = vi.fn();
  const send = vi.fn(async () => true);
  const probes = { current: {} as Record<string, any> };
  const snapshots = { current: {} as Record<string, any> };
  const chime = vi.fn();
  const autoCommit = vi.fn();
  const claudeProbes = { current: {} as Record<string, any> };
  const claudeCandidates = { current: {} as Record<string, any> };
  const claudeFreshOutput = { current: {} as Record<string, boolean> };
  const tabs = { current: {
    project: [{ id: "tab", providerId, name: "PowerShell", historySessionId: "work-session" }],
    other: [{ id: "other-tab", providerId: "codex", name: "PowerShell", historySessionId: "other-session" }],
  } };
  const sessions = { current: {} as Record<string, string> };
  let nextTimerId = 0;
  const timerHandles = new Map<number, ReturnType<typeof setTimeout>>();
  const browserTimers = {
    host: { aiControl: { signal: vi.fn(async () => {}) }, history: { detailPreview: vi.fn() } },
    /** 浏览器计时器返回数字，避免 Node 假时钟的对象句柄改变生产分支。 */
    setTimeout(callback: () => void, delay: number): number {
      const id = ++nextTimerId;
      timerHandles.set(id, setTimeout(() => { timerHandles.delete(id); callback(); }, delay));
      return id;
    },
    /** 将浏览器数字句柄映射回假时钟句柄，保持取消语义一致。 */
    clearTimeout(id: number): void {
      clearTimeout(timerHandles.get(id));
      timerHandles.delete(id);
    },
  };
  const bindings = {
    buildProviderStartupCmdWithInitialPrompt, compileWorktreePromptText, isCmdTerminal, isWindowsLike: isWindowsLikeTerminal, isBuiltInSessionProviderId: isBuiltInAgentProviderId, codexUltrafastMenu: false,
    buildProviderStartupCmdForWorktreeCreate: () => "codex", getProviderEnv: vi.fn(),
    resolveVisibleProviderEnv: async (_provider: string, env: unknown) => env,
    prepareProviderLaunch: async ({ requestedEnv }: { requestedEnv: unknown }) => ({ ok: true, env: requestedEnv, startupCmd: "codex" }),
    openProviderConsoleInProject: vi.fn(async () => ({ ok: true, tabId: "tab" })),
    deliverControl: vi.fn(async () => ({ ok: true, state: "submitted" })),
    React, Timer: "svg", HistoryIcon: "svg", ScrollArea: "div", promptActionClass: "",
    Crop: "svg", captureSettings: { shortcuts: { insert: "" } }, screenshot: { start: vi.fn(), setMenu: vi.fn() },
    Pause: "svg", Play: "svg", X: "svg", agentTurnCtxMenu: { tabId: "tab", x: 0, y: 0 },
    agentTurnCtxMenuRef: { current: null }, setAgentTurnCtxMenu: vi.fn(),
    activeTabId: "tab", centerMode: "console", selectedProjectId: "project",
    agentTurnTimerByTab: timers.current, agentTurnHistoryByTab: histories.current,
    openAgentTurnContextMenu: vi.fn(), scheduleFocusForTab: vi.fn(), setCenterMode: vi.fn(),
    parseTerminalProgramStatus, codexProgramByTabRef: { current: {} }, pendingOscCompletionPreviewRef: { current: {} },
    /** 等待画面稳定时使用微任务，不依赖真实时钟。 */
    async *modelResponseChecks() { yield; yield; },
    codexInput, geminiInput, controlAttentionKind,
    isAgentAttentionMessage, isAgentCompletionMessage, shouldDelayOscCompletionForExternalFallback, trimOscBuffer,
    OSC_NOTIFICATION_PREFIX: oscBufferDefaults.prefix, OSC_TERMINATOR_BEL: "\u0007", OSC_TERMINATOR_ST: "\u001b\\",
    MAX_OSC_BUFFER_LENGTH: oscBufferDefaults.maxLength, OSC_BUFFER_SOFT_LIMIT: oscBufferDefaults.maxLength * 0.75,
    OSC_TAIL_WINDOW: oscBufferDefaults.tailWindow, ptyNotificationBuffersRef: { current: {} }, pendingOscCompletionTimersRef: { current: {} },
    ...classifier, ...replay, ...settings, ...completion, isCodexHistoryBrowsingScreen, resolveAgentCompletionTab, inspectClaudeTurnState, inspectClaudeProgramStatus, readClaudeHookRejection, refreshClaudeBlock: vi.fn(),
    claudeTurnProbeByTabRef: claudeProbes, claudeCompletionCandidateByTabRef: claudeCandidates, claudeBlockedByTabRef: { current: {} },
    claudeFreshOutputByTabRef: claudeFreshOutput,
    trayTurns: { current: {} as Record<string, number> }, codexIdleEvent, codexPrior, taskStep, syncTaskbarBadge: vi.fn(),
    window: browserTimers, useCallback: (fn: unknown) => fn, MAX_AGENT_TURN_HISTORY: 30,
    codexErrorScanByTabRef: scans, codexHandledErrorKeysByPtyRef: handled,
    codexErrorHandlingPrefsRef: prefs, agentTurnTimerByTabRef: timers,
    agentTurnHistoryByTabRef: histories, codexTurnCompletionProbeByTabRef: probes,
    completionSnapshotRef: snapshots, attentionSnapshotRef: { current: {} }, externalTurnByTabRef: { current: {} }, hasWorkingAgentTimer: true,
    tabsByProjectRef: tabs, agentSessionIdByTabRef: sessions, historyCandidateByTabRef: { current: {} }, isTabOwnedByWindow, currentWindowId: "main", normalizePathScopeKey,
    projectsRef: { current: [
      { id: "project", winPath: "", wslPath: "/workspace/work" },
      { id: "other", winPath: "", wslPath: "/workspace/other" },
    ] },
    bindHistorySessionIdToTabs, tabExecEnvByTabRef: { current: {} }, toShellLabel: () => "PowerShell",
    setTabsByProject: vi.fn(), handleSubagentCompletion: vi.fn(),
    COMPLETION_DEDUPE_WINDOW_MS: 1600, COMPLETION_CROSS_SOURCE_WINDOW_MS: 5000,
    normalizeCompletionPreview,
    isEquivalentCompletionPreview: (a: string, b: string) => a === b,
    shouldDedupeRepeatedExternalCompletion, shouldDedupeCrossSourceCompletion,
    hasMeaningfulCompletionPreview: (value: string) => !!value.trim(), CODEX_OSC_EXTERNAL_WAIT_MS: 1500, CODEX_OSC_EXTERNAL_WAIT_NO_DETAIL_MS: 3000,
    consumeResumeCompletionGuardIfNeeded: () => false, resumeCompletionGuardByTabRef: { current: {} },
    shouldEnableAgentTimerForProvider: () => true, notificationPrefsRef: { current: { sound: true, system: true } },
    playCompletionChime: chime, enqueueAutoCommit: autoCommit, tabProjectRef: { current: { tab: "project" } },
    emitCodexRateRefresh: vi.fn(), emitClaudeUsageRefresh: vi.fn(), emitGeminiUsageRefresh: vi.fn(),
    emitAntigravityUsageRefresh: vi.fn(), emitGrokUsageRefresh: vi.fn(), getProviderLabel: (id: string) => id,
    historyActiveTurnStartedAtByTabRef: { current: {} as Record<string, number> }, historyMatchByTabRef: { current: {} },
    findBestHistorySessionForTab, historyBindingRetryByTabRef: { current: new Map() },
    revealPendingHistoryMatch: vi.fn(), mapHistoryListItemToSession: (item: unknown) => item,
    resolveHistorySessionProjectMatchWithOwners: () => ({ projectId: "project" }), projectGeminiHashOwnersRef: { current: {} },
    mergeHistorySessions: vi.fn(), historyScopeDescriptorRef: { current: {} }, shouldMergeHistoryPrefetchIntoVisibleList: () => false,
    openHistoryForTabRef: { current: null }, historyOpenInFlightTabIdsRef: { current: new Set() }, historyFollowTabIdsRef: { current: new Set() },
    openHistorySession: vi.fn(), prefetchHistoryForTab: vi.fn(), requestHistoryDetailBottom: vi.fn(), setSelectedHistoryDir: vi.fn(),
    setSelectedHistoryId: vi.fn(), setHistoryDetailLayoutMode: vi.fn(),
    historyTimelineGroupKey: () => "today", setExpandedGroups: vi.fn(),
    ptyByTabRef: { current: { tab: "pty" } as Record<string, string> }, ptyToTabRef: { current: { pty: "tab", second: "other-tab" } },
    isNodeInsideTerminal: () => true, activeTabIdRef: { current: "tab" }, pendingCompletionsRef: { current: {} },
    resolveTabProviderId: () => providerId, resolveCodexErrorKindLabel: classifier.getCodexCliErrorKindLabel,
    modelSendState: vi.fn(),
    getTabExecEnv: () => ({ terminal: "powershell", distro: "" }),
    setAgentTurnTimerByTab: vi.fn(), setAgentTurnHistoryByTab: vi.fn(),
    notifyLog: vi.fn(), prefetchHistoryForTabSilently: vi.fn(), scheduleHistoryBindingRetry: vi.fn(),
    clearPendingForTab: vi.fn(), isAppForeground: () => foreground, autoClearActiveTabIfForeground: vi.fn(),
    applyPending: vi.fn(), showCompletionNotification: notify, t: (key: string) => key,
    tm: {
      readTerminalProgramStatus: () => programStatus,
      getTerminalScreenRevision: () => screenRevision,
      readTerminalCursorTextSnapshot: readScreen,
      hasPendingTerminalOutput: () => pendingOutput,
      isPtyResizeReplayWindowActive: () => resizing,
      sendTextAndEnter: send,
    },
  };
  const runtime = new Function(...Object.keys(bindings), runtimeSource)(...Object.values(bindings));
  scans.current.tab = runtime.createCodexErrorScanState({ turn: 1, currentPrompt: "continue" });
  return {
    runtime, timers, histories, scans, handled, prefs, notify, send, probes, snapshots, chime, autoCommit, tabs, sessions,
    bindings,
    claudeProbes, claudeCandidates, claudeFreshOutput,
    setForeground: (value: boolean) => { foreground = value; },
    readScreen,
    setScreen: (value: string) => { screen = value; screenRevision++; },
    setProgramStatus: (state: TerminalProgramStatus["state"], message = "") => {
      programStatus = { state, app: "claude-code", id: "", message, receivedAt: Date.now() };
    },
    setPendingOutput: (value: boolean) => { pendingOutput = value; },
    setResizing: (value: boolean) => { resizing = value; },
  };
}

describe("Codex 报错处理实际调用链", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-01-01T00:00:00Z")); });
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it.each([true, false])("新会话按本轮核对回复，正文先到=%s 时也只回传一次", async (early) => {
    const ctx = createRuntime();
    ctx.tabs.current.project[0].historySessionId = "";
    const event = { providerId: "codex", tabId: "tab", cwd: "/workspace/work", threadId: "current", turnId: "turn", timestamp: new Date().toISOString() };
    const send = ctx.runtime.handleExternalAgentCompletion;
    ctx.runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    send({ ...event, notificationKind: "started" });
    const preview = early ? "BACC" : "第一段\n\n" + "正文".repeat(1800) + "\n结尾";
    if (early) send({ ...event, preview });
    ctx.runtime.processCodexProgramStatus("tab", "state=done:app=codex");
    send({ ...event, threadId: "other", preview: "错误会话" });
    send({ ...event, turnId: "old", preview: "上一轮" });
    await vi.advanceTimersByTimeAsync(250);
    send({ ...event, preview });
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.bindings.window.host.aiControl.signal).toHaveBeenCalledOnce();
    expect(ctx.bindings.window.host.aiControl.signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "done", preview }));
    expect(ctx.sessions.current).toEqual({});
  });

  it.each(["先到", "后到", "终端补发"])("没有开始钩子时正文%s，空信号不抢先提醒或覆盖正文", async (order) => {
    const ctx = createRuntime();
    const send = ctx.runtime.processPtyNotificationChunk;
    const event = { providerId: "codex", tabId: "tab", threadId: "work-session", turnId: "turn", timestamp: new Date().toISOString() };
    send("pty", "\x1b]7501;state=working:app=codex\x07");
    if (order === "先到") ctx.runtime.handleExternalAgentCompletion({ ...event, preview: "本轮回复" });
    send("pty", "\x1b]7501;state=working:app=codex\x07\x1b]9;agent-turn-complete\x07\x1b]9;\x07");
    await vi.advanceTimersByTimeAsync(100);
    send("pty", "\x1b]7501;state=done:app=codex\x07");
    send("pty", "\x1b]7501;state=idle:app=codex\x07");
    ctx.runtime.handleExternalAgentCompletion({ ...event, preview: "agent-turn-complete" });
    ctx.runtime.handleExternalAgentCompletion({ ...event, threadId: "other", preview: "其他会话" });
    if (order === "后到") ctx.runtime.handleExternalAgentCompletion({ ...event, preview: "本轮回复" });
    if (order === "终端补发") send("pty", "\x1b]9;本轮回复\x07");
    await vi.advanceTimersByTimeAsync(1000);
    expect(ctx.notify).toHaveBeenCalledOnce();
    expect(ctx.notify).toHaveBeenCalledWith("tab", "本轮回复");
    expect(ctx.histories.current.tab).toHaveLength(1);
  });

  it.each(["本轮", "旧轮次", "过程消息", "其他会话", "钩子补发"])("没有通知正文时只从本轮最终回复补齐，场景为%s", async (scenario) => {
    const ctx = createRuntime();
    const event = { providerId: "codex", tabId: "tab", threadId: "work-session", turnId: "turn", timestamp: new Date().toISOString() };
    ctx.runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    ctx.runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
    ctx.bindings.historyMatchByTabRef.current = { tab: { match: {
      providerId: "codex", id: scenario === "其他会话" ? "other" : event.threadId, filePath: "example.jsonl",
    } } };
    ctx.bindings.window.host.history.detailPreview.mockResolvedValue({ ok: true, value: [{ message: {
      role: "assistant", phase: scenario === "过程消息" ? "commentary" : "final_answer", turnId: scenario === "旧轮次" ? "old" : "turn",
      content: [{ type: "output_text", text: "历史回复" }],
    } }] });
    ctx.runtime.processCodexProgramStatus("tab", "state=done:app=codex");
    if (scenario === "钩子补发") ctx.runtime.handleExternalAgentCompletion({ ...event, preview: "通知回复" });
    await vi.advanceTimersByTimeAsync(700);
    expect(ctx.notify).toHaveBeenCalledOnce();
    expect(ctx.notify).toHaveBeenCalledWith("tab", scenario === "本轮" ? "历史回复" : scenario === "钩子补发" ? "通知回复" : "");
    if (scenario === "本轮") {
      expect(ctx.autoCommit).toHaveBeenCalledWith("project", "agent", "", "tab");
      expect(ctx.bindings.window.host.aiControl.signal).toHaveBeenCalledWith("pty", expect.objectContaining({ state: "done", preview: "" }));
    }
  });

  it("清除终端状态后迟到的本轮开始通知仍能配对正文", async () => {
    const ctx = createRuntime();
    const event = { providerId: "codex", tabId: "tab", threadId: "work-session", turnId: "first", timestamp: new Date().toISOString() };
    ctx.runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    await vi.advanceTimersByTimeAsync(100);
    ctx.runtime.processCodexProgramStatus("tab", "state=done:app=codex");
    ctx.runtime.processCodexProgramStatus("tab", "state=clear");
    ctx.runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started" });
    ctx.runtime.handleExternalAgentCompletion({ ...event, turnId: "other", preview: "其他轮次" });
    expect(ctx.notify).not.toHaveBeenCalled();
    ctx.runtime.handleExternalAgentCompletion({ ...event, preview: "本轮正文" });
    await vi.advanceTimersByTimeAsync(700);
    expect(ctx.notify).toHaveBeenCalledOnce();
    expect(ctx.notify).toHaveBeenCalledWith("tab", "本轮正文");
    expect(ctx.timers.current.tab.status).toBe("done");
  });

  it.each(["终端开始", "外部开始", "补发正文"])("完成后清除终端状态，%s 时仍只结算上一轮一次", async (next) => {
    const ctx = createRuntime();
    const send = ctx.runtime.processCodexProgramStatus;
    send("tab", "state=working:app=codex");
    const startedAt = ctx.timers.current.tab.startedAt;
    send("tab", "state=done:app=codex");
    send("tab", "state=clear");
    await vi.advanceTimersByTimeAsync(100);
    expect(ctx.notify).not.toHaveBeenCalled();
    if (next === "终端开始") send("tab", "state=working:app=codex");
    else if (next === "外部开始") ctx.runtime.handleExternalAgentCompletion({ providerId: "codex", tabId: "tab",
      notificationKind: "started", threadId: "work-session", turnId: "next", timestamp: new Date().toISOString() });
    else ctx.runtime.processPtyNotificationChunk("pty", "\x1b]9;本轮回复\x07");
    await vi.advanceTimersByTimeAsync(700);
    expect(ctx.notify).toHaveBeenCalledOnce();
    expect(ctx.notify).toHaveBeenCalledWith("tab", next === "补发正文" ? "本轮回复" : "");
    expect(ctx.autoCommit).toHaveBeenCalledOnce();
    expect(ctx.histories.current.tab).toHaveLength(1);
    expect(ctx.timers.current.tab.status).toBe(next === "补发正文" ? "done" : "working");
    if (next !== "补发正文") expect(ctx.timers.current.tab.startedAt).toBeGreaterThan(startedAt);
  });

  it.each([false, true])("正文缺失时及时收尾，下一轮立即开始=%s 时不误结束新任务", async (nextTurn) => {
    const ctx = createRuntime();
    ctx.runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    ctx.runtime.handleExternalAgentCompletion({ providerId: "codex", tabId: "tab", cwd: "/workspace/work", threadId: "work-session",
      turnId: "turn", notificationKind: "started", timestamp: new Date().toISOString() });
    ctx.runtime.processCodexProgramStatus("tab", "state=done:app=codex");
    expect(ctx.timers.current.tab.status).toBe("working");
    if (nextTurn) ctx.runtime.processCodexProgramStatus("tab", "state=working:app=codex");
    await vi.advanceTimersByTimeAsync(700);
    expect(ctx.timers.current.tab.status).toBe(nextTurn ? "working" : "done");
    expect(ctx.histories.current.tab).toHaveLength(1);
  });

  it("静止 60 秒不重复读屏，密集输出合并读取，末帧无后续输出仍确认失败", async () => {
    const ctx = createRuntime();
    ctx.setScreen("› continue\n• Working (1s • esc to interrupt)\n› Ask Codex to do anything");
    ctx.probes.current.tab = { startedAt: ctx.timers.current.tab.startedAt, probe: completion.createCodexTurnCompletionProbe("") };
    ctx.runtime.checkCodexTurnCompletions();
    for (let second = 0; second < 60; second++) {
      await vi.advanceTimersByTimeAsync(1000);
      ctx.runtime.checkCodexTurnCompletions();
    }
    expect(ctx.readScreen).toHaveBeenCalledTimes(1);

    ctx.setPendingOutput(true);
    for (let update = 0; update < 100; update++) ctx.setScreen(`局部更新 ${update}`);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.readScreen).toHaveBeenCalledTimes(1);
    ctx.setScreen(FINAL_SCREEN);
    ctx.setPendingOutput(false);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.readScreen).toHaveBeenCalledTimes(2);
    ctx.setResizing(true);
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkCodexTurnCompletions();
    ctx.setResizing(false);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("working");
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.readScreen).toHaveBeenCalledTimes(4);
    expect(ctx.timers.current.tab.status).toBe("failed");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("相同输入连续遇到 429，终端只重画零散字符也能按轮次确认且只通知一次", async () => {
    const ctx = createRuntime();
    const prompt = "请再检查一次";
    const error = "■ exceeded retry limit, last status: 429 Too Many Requests, request id: ";
    const composer = "\n\n› Ask Codex to do anything\n⚠ 1 warning · f2 to view";
    let transcript = "• 检查完成。\nWorked for 16s · 10:00";
    for (const request of ["first", "second", "third"]) {
      ctx.setScreen(transcript + composer);
      ctx.runtime.resetCodexErrorScanForTab("tab", "user-send", { advanceTurn: true, prompt, clearFrameState: true });
      ctx.runtime.startAgentTurnTimer("tab");
      ctx.runtime.checkCodexTurnCompletions();
      await vi.advanceTimersByTimeAsync(1100);
      ctx.runtime.checkCodexTurnCompletions();
      expect(ctx.timers.current.tab.status).toBe("working");

      transcript += `\n› ${prompt}\n${error}${request}`;
      ctx.setScreen(transcript + composer);
      ctx.runtime.processCodexPtyErrorChunk("pty", `\x1b[?2026h\x1b[7;75H${request}\x1b[?2026l`);
      expect(ctx.scans.current.tab.pendingFinalError).toBeUndefined();
      ctx.runtime.checkCodexTurnCompletions();
      await vi.advanceTimersByTimeAsync(1100);
      ctx.runtime.checkCodexTurnCompletions();
      await vi.advanceTimersByTimeAsync(200);
      expect(ctx.timers.current.tab).toMatchObject({ status: "failed", errorKind: "rateLimited" });
      ctx.runtime.checkCodexTurnCompletions();
    }
    expect(ctx.notify).toHaveBeenCalledTimes(3);
    expect(ctx.autoCommit).not.toHaveBeenCalled();
  });

  it("终端直接提交后相同的无编号 429 再次出现，只有真实活动后的最新画面触发一次自动继续", async () => {
    const ctx = createRuntime();
    const composer = "› Ask Codex to do anything";
    const screen = `■ exceeded retry limit, last status: 429 Too Many Requests\n\n${composer}`;
    ctx.setScreen(screen);
    ctx.timers.current.tab.status = "failed";
    ctx.runtime.handleExternalAgentCompletion({ providerId: "codex", tabId: "tab", notificationKind: "started" });
    ctx.prefs.current.autoContinueEnabled = true;
    ctx.runtime.checkCodexTurnCompletions();
    await vi.advanceTimersByTimeAsync(1100);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.notify).not.toHaveBeenCalled();

    ctx.setScreen(`• Working (1s • esc to interrupt)\n${composer}`);
    ctx.runtime.checkCodexTurnCompletions();
    for (const phase of ["history", "resize", "disabled", "latest"]) {
      ctx.setScreen(phase === "history" ? `${screen}\nenter/esc latest` : screen);
      ctx.setResizing(phase === "resize");
      ctx.prefs.current.detectionEnabled = phase !== "disabled";
      ctx.runtime.checkCodexTurnCompletions();
      await vi.advanceTimersByTimeAsync(1100);
      ctx.runtime.checkCodexTurnCompletions();
      expect(ctx.notify).toHaveBeenCalledTimes(phase === "latest" ? 1 : 0);
    }
    expect(ctx.timers.current.tab).toMatchObject({ status: "failed", autoContinueAttempt: 1 });
    await vi.advanceTimersByTimeAsync(5100);
    expect(ctx.send).toHaveBeenCalledTimes(1);
  });

  it.each([["gemini", "Notification", "approval"], ["grok", "notification", "approval"], ["grok", "pretooluse", "question"], ["grok", "pre_tool_use", "question"]])("%s 的 %s 只转发提醒，不能自行生成代答权限", (providerId, hookEventName, kind) => {
    const ctx = createRuntime(providerId);
    ctx.runtime.handleExternalAgentCompletion({ providerId, tabId: "tab", notificationKind: "attention", hookEventName, preview: "请确认" });
    expect(ctx.bindings.window.host.aiControl.signal).toHaveBeenCalledWith("pty", { state: "input", kind, preview: "请确认", startedAt: ctx.timers.current.tab.startedAt });
  });

  it.each(["9;Gemini CLI needs your attention | ", "777;notify;Gemini CLI needs your attention;"])("Gemini %s 分片提问与钩子去重，同轮审批可单独回传", prefix => {
    const ctx = createRuntime("gemini");
    const signal = ctx.bindings.window.host.aiControl.signal;
    ctx.runtime.processPtyNotificationChunk("pty", "\x1b]" + prefix.slice(0, 6));
    ctx.runtime.processPtyNotificationChunk("pty", prefix.slice(6) + "Answer requested by agent | 环境\x07");
    expect(signal).toHaveBeenCalledWith("pty", expect.objectContaining({ kind: "question", state: "input" }));
    ctx.runtime.handleExternalAgentCompletion({ providerId: "gemini", tabId: "tab", notificationKind: "attention", inputKind: "question", preview: "选择环境" });
    expect(signal).toHaveBeenCalledOnce();
    ctx.runtime.handleExternalAgentCompletion({ providerId: "gemini", tabId: "tab", notificationKind: "attention", inputKind: "approval", preview: "选择环境" });
    expect(signal).toHaveBeenLastCalledWith("pty", expect.objectContaining({ kind: "approval", state: "input" }));
    expect(ctx.notify).toHaveBeenCalledTimes(2);
  });

  it("Claude 的子任务和过期问题不回传，主任务沿用钩子分类", () => {
    const ctx = createRuntime("claude");
    const signal = ctx.bindings.window.host.aiControl.signal;
    const event = { providerId: "claude", tabId: "tab", notificationKind: "attention", inputKind: "question", preview: "请选择" };
    ctx.runtime.handleExternalAgentCompletion({ ...event, agentId: "child" });
    ctx.runtime.handleExternalAgentCompletion({ ...event, timestamp: new Date(Date.now() - 10000).toISOString() });
    expect(signal).not.toHaveBeenCalled();
    ctx.runtime.handleExternalAgentCompletion(event);
    expect(signal).toHaveBeenCalledWith("pty", expect.objectContaining({ kind: "question", state: "input" }));
  });

  it.each(["codex", "claude", "gemini", "grok"])("%s 等待回答通知保持任务运行，重复事件不重复提示", (providerId) => {
    const ctx = createRuntime(providerId);
    const event = { providerId, tabId: "tab", notificationKind: "attention", preview: "请选择环境", timestamp: new Date().toISOString() };
    ctx.runtime.handleExternalAgentCompletion(event);
    ctx.runtime.handleExternalAgentCompletion(event);
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.notify).toHaveBeenCalledWith("tab", "请选择环境", true);
    expect(ctx.chime).toHaveBeenCalledTimes(1);
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.autoCommit).not.toHaveBeenCalled();
    expect(ctx.sessions.current).toEqual({});
    expect(ctx.snapshots.current).toEqual({});
  });

  it.each(["Plan mode prompt: 请选择环境", "Question: 请选择环境", "Approval requested: run test"])("Codex 原生分片通知进入等待输入通道：%s", (message) => {
    const ctx = createRuntime();
    ctx.runtime.processPtyNotificationChunk("pty", "\u001b]");
    ctx.runtime.processPtyNotificationChunk("pty", `9;${message}`);
    expect(ctx.notify).not.toHaveBeenCalled();
    ctx.runtime.processPtyNotificationChunk("pty", "\u001b\\");
    expect(ctx.notify).toHaveBeenCalledWith("tab", message, true);
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.autoCommit).not.toHaveBeenCalled();
  });

  it("前台当前会话不打扰，切到后台后的新问题仍能提醒", () => {
    const ctx = createRuntime("claude");
    ctx.setForeground(true);
    ctx.runtime.handleAgentAttention("tab", "请选择环境");
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(ctx.chime).not.toHaveBeenCalled();
    ctx.setForeground(false);
    ctx.runtime.handleAgentAttention("tab", "请选择版本");
    expect(ctx.notify).toHaveBeenCalledWith("tab", "请选择版本", true);
  });

  it("发送长日志后，完成轮询、终端回显和旧错误过滤仍能闭环", async () => {
    const ctx = createRuntime();
    const prompt = "请检查日志：\nEngine.Debug:Log (object)\nLoader:OpenScene (string,int) (at Assets/Scripts/Loader.cs:123)\n".repeat(100);
    ctx.setScreen("› Ask Codex to do anything");
    ctx.runtime.resetCodexErrorScanForTab("tab", "user-send", { advanceTurn: true, prompt, clearFrameState: true });
    expect(ctx.scans.current.tab.currentPrompt).toBe(prompt.trim().slice(0, 4096));
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();

    ctx.runtime.processCodexPtyErrorChunk("pty", `\u001b[?2026h■ ${ERROR}\n› ${prompt}\n• Working (1s • esc to interrupt)\n\u001b[?2026l`);
    expect(ctx.probes.current.tab.probe.boundaryPrompt).toBe(ctx.scans.current.tab.currentPrompt);
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();

    ctx.setScreen("• 已完成。\nWorked for 12s\n› Ask Codex to do anything");
    ctx.runtime.checkCodexTurnCompletions();
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.chime).toHaveBeenCalledTimes(1);
  });

  it.each(["foreign-window-tab", "other-tab"])("真实完成通知携带错标签 %s 时，仍完成正确任务并只通知一次", (tabId) => {
    const ctx = createRuntime();
    ctx.timers.current["other-tab"] = { ...ctx.timers.current.tab };
    const event = {
      tabId, providerId: "codex", threadId: "work-session", cwd: "/workspace/work",
      timestamp: new Date().toISOString(), hookEventName: "Stop", completionKind: "agent", preview: "已完成。",
    };
    ctx.runtime.handleExternalAgentCompletion(event);
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.timers.current["other-tab"].status).toBe("working");
    expect(ctx.sessions.current.tab).toBe("work-session");
    expect(ctx.notify).toHaveBeenCalledWith("tab", "已完成。");
    expect(ctx.chime).toHaveBeenCalledTimes(1);
    expect(ctx.autoCommit).toHaveBeenCalledWith("project", "agent", "已完成。", "tab");
    ctx.runtime.handleExternalAgentCompletion({ ...event, hookEventName: undefined, completionKind: undefined });
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("另一项目的错误标签通知不能绑定当前会话或结束当前任务", () => {
    const ctx = createRuntime();
    ctx.tabs.current.project = [];
    ctx.runtime.handleExternalAgentCompletion({ tabId: "other-tab", providerId: "codex", threadId: "work-session", cwd: "/workspace/work", completionKind: "agent" });
    expect(ctx.sessions.current).toEqual({});
    expect(ctx.notify).not.toHaveBeenCalled();
    expect(ctx.timers.current.tab.status).toBe("working");
  });

  it.each(["• 已完成。\nWorked for 17m 19s • 02:58", "▸ Worked for 2m 42s • 23:22\n• 已完成。"])("提示词不可见且通知缺失时，真实活动到完成画面仍补齐通知和计时 %s", async (reply) => {
    const ctx = createRuntime();
    ctx.probes.current.tab = { startedAt: ctx.timers.current.tab.startedAt, probe: completion.createCodexTurnCompletionProbe("") };
    ctx.setScreen("› [Pasted Content 2048 chars]\n• Working (1s • esc to interrupt)\n› Ask Codex to do anything");
    ctx.runtime.checkCodexTurnCompletions();
    ctx.setScreen(`${reply}\n› Ask Codex to do anything`);
    ctx.runtime.checkCodexTurnCompletions();
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.chime).toHaveBeenCalledTimes(1);
  });

  it("关闭报错识别也必须保留完成检测的本轮边界证据", async () => {
    const ctx = createRuntime();
    ctx.prefs.current.detectionEnabled = false;
    ctx.probes.current.tab = { startedAt: ctx.timers.current.tab.startedAt, probe: completion.createCodexTurnCompletionProbe("") };
    ctx.runtime.processCodexPtyErrorChunk("pty", "› continue\n• Working (1s • esc to interrupt)\n");
    expect(ctx.probes.current.tab.probe.boundaryPrompt).toBe("continue");
    ctx.setScreen("• 已完成。\nWorked for 12s\n› Ask Codex to do anything");
    ctx.runtime.checkCodexTurnCompletions();
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("长任务完成画面补齐计时、通知和自动提交，迟到 hook 不重复，新轮次仍可通知", async () => {
    const ctx = createRuntime();
    ctx.probes.current.tab = { startedAt: ctx.timers.current.tab.startedAt, probe: completion.createCodexTurnCompletionProbe("") };
    ctx.runtime.processCodexPtyErrorChunk("pty", "› continue\n• Working (1s • esc to interrupt)\n");
    expect(ctx.probes.current.tab.probe.boundaryPrompt).toBe("continue");
    ctx.setScreen("• 已完成。\nWorked for 35m 31s • 23:48\n› Ask Codex to do anything\nGPT-6 · Context 37% left · Fast off\n⚠ 1 warning · f2 to view");
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("working");
    await vi.advanceTimersByTimeAsync(1000);
    ctx.runtime.checkCodexTurnCompletions();
    expect(ctx.timers.current.tab.status).toBe("done");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.chime).toHaveBeenCalledTimes(1);
    expect(ctx.autoCommit).toHaveBeenCalledTimes(1);
    ctx.runtime.handleAgentCompletion("tab", "完整回复。", "external");
    ctx.runtime.handleAgentCompletion("tab", "完成", "osc");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    ctx.runtime.startAgentTurnTimer("tab");
    ctx.runtime.handleAgentCompletion("tab", "完整回复。", "external");
    expect(ctx.notify).toHaveBeenCalledTimes(2);
    expect(ctx.timers.current.tab.status).toBe("done");
  });

  it("屏幕来源去重有时间边界，后续直接在终端输入的完成通知仍可接收", async () => {
    const ctx = createRuntime();
    ctx.runtime.handleAgentCompletion("tab", "", "screen");
    await vi.advanceTimersByTimeAsync(6000);
    ctx.runtime.handleAgentCompletion("tab", "下一次回复。", "external");
    expect(ctx.notify).toHaveBeenCalledTimes(2);
  });

  it("同类重连应更新次数，重复通知去重不应冻结状态", async () => {
    const ctx = createRuntime();
    ctx.setScreen(`› continue\nReconnecting... 1/5 (1s • esc to interrupt)\n${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `Reconnecting... 1/5\n${ERROR}`);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(1);
    ctx.setScreen(`› continue\nReconnecting... 2/5 (2s • esc to interrupt)\n${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `\nReconnecting... 2/5\n${ERROR}`);
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(2);
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("重连后仅局部输出最终错误正文，也必须确认屏幕上的最终失败", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `Reconnecting... 1/5\n${ERROR}\n`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(11000);
    expect(ctx.timers.current.tab.status).toBe("failed");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("关闭报错识别后，已排队的屏幕检查不能再落失败", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    ctx.prefs.current.detectionEnabled = false;
    await vi.advanceTimersByTimeAsync(11000);
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("写入队列超过检查期限后，后续相同候选应重新启动检查", async () => {
    const ctx = createRuntime();
    ctx.setPendingOutput(true);
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(11000);
    ctx.setPendingOutput(false);
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(200);
    expect(ctx.timers.current.tab.status).toBe("failed");
  });

  it("关闭识别期间到期的重连等待不能阻止重新启用后的相同错误", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `${ERROR}\n`);
    ctx.prefs.current.detectionEnabled = false;
    await vi.advanceTimersByTimeAsync(11000);
    ctx.prefs.current.detectionEnabled = true;
    ctx.runtime.processCodexPtyErrorChunk("pty", `${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(11000);
    expect(ctx.timers.current.tab.status).toBe("failed");
  });

  it("旧轮次重连等待回调不能推进新轮次的相同候选", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(5000);
    ctx.scans.current.tab = ctx.runtime.createCodexErrorScanState({ turn: 2, currentPrompt: "continue" });
    ctx.runtime.processCodexPtyErrorChunk("pty", `${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(5200);
    expect(ctx.timers.current.tab.status).toBe("working");
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.timers.current.tab.status).toBe("failed");
  });

  it("自动继续发送前，恢复工作应取消旧计划", async () => {
    const ctx = createRuntime();
    ctx.prefs.current.autoContinueEnabled = true;
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(200);
    expect(ctx.timers.current.tab.status).toBe("failed");
    ctx.timers.current.tab.status = "working";
    const key = ctx.scans.current.tab.pendingErrorKey;
    await ctx.runtime.sendCodexAutoContinue("tab", key);
    expect(ctx.send).not.toHaveBeenCalled();
  });

  it("阻断错误的正文包含可恢复错误时也不能安排自动继续", async () => {
    const ctx = createRuntime();
    ctx.prefs.current.autoContinueEnabled = true;
    const error = "Your workspace is out of credits. Last response: 429 Too Many Requests";
    ctx.setScreen(`› continue\n■ ${error}\n\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${error}\n`);
    await vi.advanceTimersByTimeAsync(11000);
    expect(ctx.timers.current.tab.status).toBe("failed");
    expect(ctx.timers.current.tab.errorKind).toBe("usageLimit");
    expect(ctx.send).not.toHaveBeenCalled();
  });

  it("自动继续返回未发送时不能留下工作中状态", async () => {
    const ctx = createRuntime();
    ctx.prefs.current.autoContinueEnabled = true;
    ctx.send.mockResolvedValueOnce(false);
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(5500);
    expect(ctx.send).toHaveBeenCalledTimes(1);
    expect(ctx.timers.current.tab.status).toBe("failed");
  });

  it("手动继续未发送也不能留下工作中状态", async () => {
    const ctx = createRuntime();
    ctx.send.mockResolvedValueOnce(false);
    await ctx.runtime.sendCodexManualContinue("tab");
    expect(ctx.timers.current.tab.status).toBe("interrupted");
  });

  it("新一轮相同错误不能被旧屏幕回调提前确认", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(80);
    ctx.scans.current.tab = ctx.runtime.createCodexErrorScanState({ turn: 2, currentPrompt: "continue" });
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(40);
    expect(ctx.timers.current.tab.status).toBe("working");
    await vi.advanceTimersByTimeAsync(80);
    expect(ctx.timers.current.tab.status).toBe("failed");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("检查期限最后一刻才出现输入框时，稳定次数不足不能确认", async () => {
    const ctx = createRuntime();
    ctx.setScreen("正在输出");
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(10000);
    ctx.setScreen(FINAL_SCREEN);
    await vi.advanceTimersByTimeAsync(40);
    expect(ctx.timers.current.tab.status).toBe("working");
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(120);
    expect(ctx.timers.current.tab.status).toBe("failed");
  });

  it("跨字节块同步更新只通知一次，历史重建不能恢复失败", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", "\u001b[?2026h■ unexpected\nsta");
    ctx.runtime.processCodexPtyErrorChunk("pty", "tus 502 Bad Gateway: upstream unavailable\n\n› Ask Codex to do anything\u001b[?2026l");
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.status).toBe("failed");
    ctx.runtime.processCodexPtyErrorChunk("pty", `\u001b[?2026h\u001b[3J■ ${ERROR}\nWorking (1s)\u001b[?2026l`);
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.status).toBe("failed");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("相同重连详情重绘时不重复通知，进度仍更新", async () => {
    const ctx = createRuntime();
    ctx.prefs.current.notifyReconnectErrors = true;
    ctx.setScreen(`› continue\nReconnecting... 1/5 (1s • esc to interrupt)\n${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `Reconnecting... 1/5\n${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(160);
    ctx.setScreen(`› continue\nReconnecting... 2/5 (2s • esc to interrupt)\n${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `Reconnecting... 2/5\n${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(2);
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("只重绘重连标题时也应更新次数", async () => {
    const ctx = createRuntime();
    ctx.setScreen(`› continue\nReconnecting... 1/5 (1s • esc to interrupt)\n${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `Reconnecting... 1/5\n${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(160);
    ctx.setScreen("› continue\nReconnecting... 2/5 (2s • esc to interrupt)\n› Ask Codex to do anything");
    ctx.runtime.processCodexPtyErrorChunk("pty", "Reconnecting... 2/5\n");
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(2);
  });

  it("同步局部重绘的 Working 应清掉当前重连展示", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `› continue\nReconnecting... 1/5\n${ERROR}\n`);
    ctx.setScreen("› continue\n• Processing\nWorking (2s • esc to interrupt)\n› Ask Codex to do anything");
    ctx.runtime.processCodexPtyErrorChunk("pty", "\u001b[?2026hWorking (2s)\u001b[?2026l");
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
  });

  it.each([false, true])("压缩上下文应自动清除重连，保持本轮起始时间：同步=%s", async (synchronized) => {
    const ctx = createRuntime();
    const startedAt = ctx.timers.current.tab.startedAt;
    ctx.timers.current.tab.reconnectAttempt = 1;
    ctx.timers.current.tab.reconnectErrorKind = "networkStream";
    ctx.timers.current.tab.reconnectErrorMessage = "stream disconnected before completion";
    ctx.setScreen("› continue\n• Compacting context (45s • esc to interrupt)\n  Making room to continue.\n› Ask Codex to do anything");
    const chunk = "• Compacting context (45s • esc to interrupt)";
    ctx.runtime.processCodexPtyErrorChunk("pty", synchronized ? `\u001b[?2026h${chunk}\u001b[?2026l` : chunk);
    await vi.advanceTimersByTimeAsync(200);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.timers.current.tab.startedAt).toBe(startedAt);
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("旧重连标题的局部重画不能覆盖实际正在压缩的屏幕", async () => {
    const ctx = createRuntime();
    ctx.setScreen("› continue\n• Compacting context (45s • esc to interrupt)\n  Making room to continue.\n› Ask Codex to do anything");
    ctx.runtime.processCodexPtyErrorChunk("pty", `\u001b[?2026hReconnecting... 1/5\n${ERROR}\u001b[?2026l`);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("没有换行的重连局部绘制应核对实际屏幕，恢复后也不能残留", async () => {
    const ctx = createRuntime();
    const chunk = `\u001b[?2026h\u001b[3;1H• 正在检查代码\u001b[20;1H◦ Reconnecting... 2/5 (45s • esc to interrupt)\u001b[21;1H${ERROR}\u001b[?2026l`;
    ctx.setScreen(`› continue\n◦ Reconnecting... 2/5 (45s • esc to interrupt)\n${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", chunk);
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(2);
    ctx.setScreen("› continue\n◦ Compacting context (45s • esc to interrupt)\n› Ask Codex to do anything");
    ctx.runtime.processCodexPtyErrorChunk("pty", chunk);
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("已经误显示重连时，没有新的状态文字也应由屏幕自动纠正", async () => {
    const ctx = createRuntime();
    ctx.timers.current.tab.reconnectAttempt = 1;
    ctx.timers.current.tab.reconnectErrorKind = "networkStream";
    ctx.setScreen("› continue\n• 正在检查代码。\n› Ask Codex to do anything");
    ctx.runtime.checkCodexTurnCompletions();
    await vi.advanceTimersByTimeAsync(200);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it.each(["continue", ""])("输入已滚出屏幕或由终端直接提交时，真实重连仍能确认：%s", async (prompt) => {
    const ctx = createRuntime();
    ctx.scans.current.tab.currentPrompt = prompt;
    ctx.setScreen(`• Reconnecting... 3/5 (1m 03s • esc to interrupt)\n  ${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", `Reconnecting... 3/5\n${ERROR}`);
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(3);
    ctx.setScreen("• Compacting context (45s • esc to interrupt)\n  Making room to continue.\n› Ask Codex to do anything");
    ctx.runtime.checkCodexTurnCompletions();
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    expect(ctx.timers.current.tab.status).toBe("working");
  });

  it("未关联的标签只显示秒表，手动计时不查历史，真实对话开始后才查找并显示关联的历史", async () => {
    const ctx = createRuntime();
    const tab = ctx.tabs.current.project[0];
    tab.historySessionId = "";
    delete ctx.timers.current.tab;
    const bar = document.createElement("div");
    /** 按最新计时状态渲染应用中的输入栏。 */
    const renderBar = () => {
      Object.assign(ctx.bindings.agentTurnTimerByTab, ctx.timers.current);
      bar.innerHTML = renderToStaticMarkup(ctx.runtime.renderAgentTurnStatusBar(tab, null, ""));
    };
    renderBar();
    expect(bar.querySelector('button[aria-label="terminal:startTimer"] svg')).not.toBeNull();
    expect(bar.textContent).toBe("");
    ctx.runtime.resumeAgentTurnTimer("tab");
    const startedAt = Date.now();
    await vi.advanceTimersByTimeAsync(5000);
    renderBar();
    expect(bar.textContent).toContain("terminal:manualTimer");
    expect(bar.querySelector('button[aria-label="terminal:startTimer"]')).toBeNull();
    expect(ctx.bindings.historyActiveTurnStartedAtByTabRef.current).toEqual({});
    expect(ctx.bindings.prefetchHistoryForTabSilently).not.toHaveBeenCalled();
    expect(ctx.bindings.scheduleHistoryBindingRetry).not.toHaveBeenCalled();
    expect(ctx.sessions.current).toEqual({});
    expect(ctx.send).not.toHaveBeenCalled();

    ctx.runtime.processPtyNotificationChunk("pty", "\x1b]7501;state=working:app=codex\x07");
    expect(ctx.timers.current.tab.startedAt).toBe(startedAt);
    expect(ctx.bindings.historyActiveTurnStartedAtByTabRef.current).toEqual({ tab: Date.now() });
    expect(ctx.bindings.scheduleHistoryBindingRetry).toHaveBeenCalledOnce();
    expect(ctx.bindings.prefetchHistoryForTabSilently).toHaveBeenCalledWith("tab", true);
    renderBar();
    expect(bar.textContent).toContain("terminal:agentWorking");
    expect(bar.querySelector('button[aria-label="terminal:startTimer"]')).toBeNull();
    tab.historySessionId = "new-session";
    renderBar();
    expect(bar.querySelector('button[aria-label="terminal:viewSessionHistory"]')).not.toBeNull();
    ctx.timers.current.tab = { status: "done", startedAt, elapsedMs: 8000 };
    renderBar();
    expect(bar.textContent).toContain("terminal:agentDone");
    expect(bar.querySelector('button[aria-label="terminal:startTimer"]')).toBeNull();
  });

  it("计时菜单可暂停、继续和取消，暂停时不发送消息或触发历史查找", () => {
    const ctx = createRuntime();
    const host = document.createElement("div");
    const root = createRoot(host);
    /** 按最新状态打开真实菜单，并点击首项或取消。 */
    const clickMenu = (first: string, index = 0) => {
      Object.assign(ctx.bindings.agentTurnTimerByTab, ctx.timers.current);
      flushSync(() => root.render(ctx.runtime.renderAgentTimerMenu()));
      const buttons = Array.from(host.querySelectorAll("button"));
      expect(buttons.map((button) => button.textContent?.trim())).toEqual([first, "terminal:cancelTimer"]);
      buttons[index].click();
    };
    try {
      const startedAt = ctx.timers.current.tab.startedAt;
      clickMenu("terminal:pauseTimer");
      vi.advanceTimersByTime(6000);
      clickMenu("terminal:continueTimer");
      vi.advanceTimersByTime(2000);
      clickMenu("terminal:pauseTimer");
      vi.advanceTimersByTime(4000);
      Object.assign(ctx.bindings.agentTurnTimerByTab, ctx.timers.current);
      const bar = ctx.runtime.renderAgentTurnStatusBar(ctx.tabs.current.project[0], null, "");
      expect(renderToStaticMarkup(bar)).toContain("terminal:timerStatusPaused 3s");
      expect(ctx.timers.current.tab.startedAt).toBe(startedAt);
      clickMenu("terminal:continueTimer", 1);
      expect(ctx.timers.current.tab).toMatchObject({ timerHidden: true, startedAt, status: "working" });
      Object.assign(ctx.bindings.agentTurnTimerByTab, ctx.timers.current);
      expect(renderToStaticMarkup(ctx.runtime.renderAgentTurnStatusBar(ctx.tabs.current.project[0], null, ""))).toContain("terminal:startTimer");
      ctx.runtime.resumeAgentTurnTimer("tab");
      expect(ctx.timers.current.tab).toMatchObject({ timerHidden: false, startedAt });
      expect(ctx.runtime.resolveAgentTurnElapsedMs(ctx.timers.current.tab)).toBe(0);
      expect(ctx.bindings.window.host.aiControl.signal).not.toHaveBeenCalled();
      expect(ctx.histories.current.tab).toBeUndefined();
      expect(ctx.send).not.toHaveBeenCalled();
      expect(ctx.bindings.prefetchHistoryForTabSilently).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
  });

  it.each(["done", "interrupted", "failed"])("手动暂停后开始对话，%s 记录排除每次暂停的时间", (status) => {
    const ctx = createRuntime();
    delete ctx.timers.current.tab;
    ctx.runtime.resumeAgentTurnTimer("tab");
    vi.advanceTimersByTime(1200);
    ctx.runtime.setAgentTurnTimerPaused("tab", true);
    vi.advanceTimersByTime(9000);
    ctx.runtime.startAgentTurnTimer("tab");
    expect(ctx.runtime.resolveAgentTurnElapsedMs(ctx.timers.current.tab)).toBe(1200);
    ctx.runtime.resumeAgentTurnTimer("tab");
    vi.advanceTimersByTime(800);
    ctx.runtime.setAgentTurnTimerPaused("tab", true);
    vi.advanceTimersByTime(4000);
    if (status === "done") ctx.runtime.completeAgentTurnTimer("tab");
    if (status === "interrupted") ctx.runtime.interruptAgentTurnTimer("tab", "test");
    if (status === "failed") ctx.runtime.failAgentTurnTimer("tab", { matchedText: ERROR });
    expect(ctx.timers.current.tab).toMatchObject({ status, elapsedMs: 2000 });
    expect(ctx.histories.current.tab).toMatchObject([{ status, elapsedMs: 2000 }]);
  });

  it("手动继续清理重连和待确认错误，保留本轮时间且不发送消息", async () => {
    const ctx = createRuntime();
    const startedAt = ctx.timers.current.tab.startedAt;
    ctx.timers.current.tab.reconnectAttempt = 1;
    ctx.timers.current.tab.reconnectErrorKind = "networkStream";
    ctx.scans.current.tab.autoContinueAttempts = 2;
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    ctx.runtime.resumeAgentTurnTimer("tab");
    await vi.advanceTimersByTimeAsync(11000);
    expect(ctx.timers.current.tab.status).toBe("working");
    expect(ctx.timers.current.tab.startedAt).toBe(startedAt);
    expect(ctx.timers.current.tab.reconnectAttempt).toBeUndefined();
    expect(ctx.scans.current.tab.pendingFinalError).toBeUndefined();
    expect(ctx.scans.current.tab.currentPrompt).toBe("continue");
    expect(ctx.scans.current.tab.turn).toBe(1);
    expect(ctx.scans.current.tab.autoContinueAttempts).toBe(2);
    expect(ctx.send).not.toHaveBeenCalled();
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it.each(["resize", "history", "new-turn"])("恢复检查不能越过保护边界：%s", async (mode) => {
    const ctx = createRuntime();
    ctx.timers.current.tab.reconnectAttempt = 1;
    ctx.setScreen("› continue\n• Compacting context (45s • esc to interrupt)\n› Ask Codex to do anything");
    ctx.runtime.scheduleCodexRuntimeScreenCheck("tab");
    if (mode === "resize") ctx.setResizing(true);
    if (mode === "history") ctx.setScreen("› continue\n• Compacting context (45s • esc to interrupt)\n↓ Back to bottom\n› Ask Codex to do anything\nenter/esc latest");
    if (mode === "new-turn") ctx.scans.current.tab = ctx.runtime.createCodexErrorScanState({ turn: 2, currentPrompt: "new task" });
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(1);
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("同步局部重绘的重连标题也应从稳定屏幕更新进度", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `› continue\nReconnecting... 1/5\n${ERROR}\n`);
    ctx.setScreen(`› continue\nReconnecting... 2/5 (2s • esc to interrupt)\n${ERROR}\n› Ask Codex to do anything`);
    ctx.runtime.processCodexPtyErrorChunk("pty", "\u001b[?2026hReconnecting... 2/5\u001b[?2026l");
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.reconnectAttempt).toBe(2);
  });

  it("当前输入之前的旧 Working 不能被局部同步帧恢复为工作中", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(160);
    ctx.setScreen("Working (2s • esc to interrupt)\n› continue\n› Ask Codex to do anything");
    ctx.runtime.processCodexPtyErrorChunk("pty", "\u001b[?2026hWorking (2s)\u001b[?2026l");
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.status).toBe("failed");
  });

  it("局部同步帧排队检查后关闭识别不能恢复失败", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", `■ ${ERROR}\n`);
    await vi.advanceTimersByTimeAsync(160);
    ctx.setScreen("› continue\nWorking (2s • esc to interrupt)\n› Ask Codex to do anything");
    ctx.runtime.processCodexPtyErrorChunk("pty", "\u001b[?2026hWorking (2s)\u001b[?2026l");
    ctx.prefs.current.detectionEnabled = false;
    await vi.advanceTimersByTimeAsync(160);
    expect(ctx.timers.current.tab.status).toBe("failed");
  });

  it("局部状态重绘后的稳定屏幕已是最终错误时，应确认本轮失败", async () => {
    const ctx = createRuntime();
    ctx.runtime.processCodexPtyErrorChunk("pty", "\u001b[?2026hWorking (2s)\u001b[?2026l");
    await vi.advanceTimersByTimeAsync(300);
    expect(ctx.timers.current.tab.status).toBe("failed");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("恢复 Working 后才结束的旧发送异常不能中断新轮次", async () => {
    const ctx = createRuntime();
    let rejectSend!: (error: Error) => void;
    ctx.send.mockImplementationOnce(() => new Promise<boolean>((_resolveSend, reject) => { rejectSend = reject; }));
    const pending = ctx.runtime.sendCodexManualContinue("tab");
    ctx.scans.current.tab = ctx.runtime.createCodexErrorScanState({ turn: 3, currentPrompt: "new task" });
    rejectSend(new Error("closed terminal"));
    await pending;
    expect(ctx.timers.current.tab.status).toBe("working");
  });

  it("发送完成前开始新轮次，旧发送失败不能中断新轮次", async () => {
    const ctx = createRuntime();
    let finishSend!: (value: boolean) => void;
    ctx.send.mockImplementationOnce(() => new Promise<boolean>((resolveSend) => { finishSend = resolveSend; }));
    const pending = ctx.runtime.sendCodexManualContinue("tab");
    ctx.scans.current.tab = ctx.runtime.createCodexErrorScanState({ turn: 3, currentPrompt: "new task" });
    finishSend(false);
    await pending;
    expect(ctx.timers.current.tab.status).toBe("working");
  });
});

it.each(["换轮", "移窗"])("TRAY-06 完成回执晚于%s时不把旧正文发给新目标", async reason => {
  const ctx = createRuntime();
  let resolve!: (ok: boolean) => void;
  const turn = () => new Promise<boolean>(done => { resolve = done; });
  Object.assign(ctx.bindings.window.host, { notifications: { turn } });
  const result = ctx.runtime.handleAgentCompletion("tab", "完成", "external");
  if (reason === "换轮") ctx.timers.current.tab.startedAt++;
  else ctx.tabs.current.project = [];
  resolve(true); await result;
  expect(ctx.notify).not.toHaveBeenCalled(); expect(ctx.bindings.applyPending).not.toHaveBeenCalled();
});
it.each(["claude", "gemini", "antigravity", "grok", "codex"])("I05 W01–05 %s 项目尚未就绪时交接消息仍按终端归属处理", providerId => {
  const { runtime, bindings, timers } = createRuntime(providerId);
  bindings.projectsRef.current = [];
  const turn = vi.fn(async () => true); Object.assign(bindings.window.host, { notifications: { turn } });
  const startedAt = timers.current.tab.startedAt;
  const event = { tabId: "tab", providerId, ptyId: "pty", startedAt, timestamp: new Date().toISOString() };
  runtime.handleExternalAgentCompletion({ ...event, restore: true, finishedAt: Date.now(), outcome: "done",
    tray: { timerHidden: true, turn: startedAt, elapsedMs: 80, state: "idle" } });
  expect(timers.current.tab).toMatchObject({ status: "done", elapsedMs: 80, timerHidden: true });
  runtime.handleExternalAgentCompletion({ ...event, notificationKind: "attention", preview: "permission_prompt" });
  expect(turn).toHaveBeenCalledWith("pty", "tray", startedAt, "notice");
  bindings.syncTaskbarBadge.mockClear();
  runtime.handleExternalAgentCompletion({ ...event, notificationKind: "interrupted" });
  expect(turn).toHaveBeenCalledWith("pty", "tray", startedAt, "boundary");
});
it.each(["gemini", "grok", "antigravity"])("%s 延迟收到开始回调仍按原生时刻登记，随后到达的快速完成不能被当成旧事件", async providerId => {
  const { runtime, bindings, timers, notify } = createRuntime(providerId);
  delete timers.current.tab;
  const turn = vi.fn(async (_pty: string, _event: string, _at: number) => true);
  Object.assign(bindings.window.host, { notifications: { turn } });
  const start = Date.now() - 3500;
  const event = { tabId: "tab", providerId, ptyId: "pty", turnId: "test" };
  runtime.handleExternalAgentCompletion({ ...event, notificationKind: "started", timestamp: new Date(start).toISOString() });
  expect(timers.current.tab).toMatchObject({ status: "working", startedAt: start });
  runtime.handleExternalAgentCompletion({ ...event, timestamp: new Date(start + 400).toISOString(), preview: "本轮回复" });
  await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(turn.mock.calls.map(([, action, at]) => [action, at])).toEqual([["start", start], ["finish", start]]);
});

it("W01 手动秒表不清除可靠等待", () => {
  const { runtime, bindings, timers } = createRuntime(); delete timers.current.tab;
  const turn = vi.fn(async () => true); Object.assign(bindings.window.host, { notifications: { turn } });
  runtime.sendTrayEvent("tab", "approval"); runtime.startAgentTurnTimer("tab", { manual: true });
  runtime.sendTrayEvent("tab", "view");
  runtime.cancelAgentTurnTimer("tab", "context-menu"); runtime.sendTrayEvent("tab", "view");
  expect(turn.mock.calls).toEqual(["approval", "view", "view"].map(event => ["pty", "tray", 0, event]));
});

it.each(["后台", "前台", "另一标签"])("I05 %s 收到交接时的完成回执，按可见性恢复未读", mode => {
  const { runtime, bindings, timers, setForeground } = createRuntime();
  const turn = vi.fn(async () => true); Object.assign(bindings.window.host, { notifications: { turn } });
  const startedAt = timers.current.tab.startedAt;
  setForeground(mode !== "后台"); if (mode === "另一标签") bindings.activeTabIdRef.current = "other";
  runtime.handleExternalAgentCompletion({ tabId: "tab", ptyId: "pty", providerId: "codex", restore: true, startedAt,
    finishedAt: startedAt + 100, outcome: "done", tray: { unread: 1, running: false, state: "completed", turn: startedAt } });
  expect(timers.current.tab.elapsedMs).toBe(100);
  if (mode === "前台") expect(bindings.clearPendingForTab).toHaveBeenCalledWith("tab");
  else expect(bindings.applyPending).toHaveBeenCalledWith({ tab: 1 });
  expect(turn).toHaveBeenCalledTimes(Number(mode === "前台"));
});

it("I05 完成认领晚于移回同一标签时，恢复的未读不重复增加", async () => {
  const { runtime, bindings, timers, notify } = createRuntime();
  let resolve!: (ok: boolean) => void;
  const turn = (_id: string, op: string) => op === "finish" ? new Promise<boolean>(done => { resolve = done; }) : Promise.resolve(true);
  Object.assign(bindings.window.host, { notifications: { turn } });
  const startedAt = timers.current.tab.startedAt;
  const result = runtime.handleAgentCompletion("tab", "完成", "external");
  runtime.handleExternalAgentCompletion({ tabId: "tab", ptyId: "pty", providerId: "codex", restore: true, startedAt,
    finishedAt: startedAt + 100, outcome: "done", tray: { turn: startedAt, unread: 1, state: "done" } });
  resolve(true); await result;
  expect(bindings.applyPending).toHaveBeenCalledOnce(); expect(notify).not.toHaveBeenCalled();
});
it("W01 旧结束时间不覆盖新手动秒表上的审批", () => {
  const { runtime, bindings, timers } = createRuntime();
  Object.assign(bindings.window.host, { notifications: { turn: vi.fn(async () => true) } });
  const startedAt = timers.current.tab.startedAt;
  runtime.handleExternalAgentCompletion({ tabId: "tab", ptyId: "pty", providerId: "codex", restore: true, startedAt,
    finishedAt: startedAt + 100, outcome: "done", tray: { turn: startedAt, clock: startedAt + 200, manual: true, running: true, state: "approval" } });
  expect(timers.current.tab).toMatchObject({ manual: true, startedAt: startedAt + 200 });
  expect(bindings.trayTurns.current.tab).toBe(startedAt);
});
it("W03 已结束计时器之后的新提醒收到普通完成时清除，不重复认领", async () => {
  const { runtime, bindings } = createRuntime("gemini");
  const turn = vi.fn(async () => true); Object.assign(bindings.window.host, { notifications: { turn } });
  runtime.completeAgentTurnTimer("tab"); runtime.sendTrayEvent("tab", "notice");
  expect(turn).toHaveBeenLastCalledWith("pty", "tray", expect.any(Number), "notice");
  await runtime.handleAgentCompletion("tab", "新的正文", "external");
  expect(turn).toHaveBeenLastCalledWith("pty", "tray", expect.any(Number), "boundary");
  expect(turn).not.toHaveBeenCalledWith("pty", "finish", expect.anything(), expect.anything());
});
it.each([true, false])("W01 误判失败后通知主进程恢复原轮次，重连=%s", reconnect => {
  const { runtime, bindings, timers } = createRuntime();
  const turn = vi.fn(async () => true); Object.assign(bindings.window.host, { notifications: { turn } });
  const startedAt = timers.current.tab.startedAt;
  runtime.failAgentTurnTimer("tab", { matchedText: "error" });
  if (reconnect) runtime.restoreFailedAgentTurnToReconnecting("tab", { matchedText: "retry" }, "test");
  else runtime.restoreFailedAgentTurnToWorking("tab", "test");
  expect(turn).toHaveBeenLastCalledWith("pty", "resume", startedAt);
});

it.each(["approval", "question", "running"])("T01 I05 接入 %s 后首条空闲信号中断原轮", state => {
  const { runtime, bindings, timers } = createRuntime();
  const turn = vi.fn(async () => true), startedAt = Date.now() - 500;
  Object.assign(bindings.window.host, { notifications: { turn } });
  runtime.handleExternalAgentCompletion({ tabId: "tab", ptyId: "pty", providerId: "codex", restore: true, startedAt,
    tray: { turn: startedAt, running: true, state } });
  runtime.processCodexProgramStatus("tab", "app=codex:state=idle");
  expect(timers.current.tab.status).toBe("interrupted");
  expect(turn).toHaveBeenCalledWith("pty", "cancel", startedAt, "interrupted");
});

it("I05 只发完成钩子的 Codex 移窗后仍能结算短回复", async () => {
  const { runtime, bindings, timers, setForeground } = createRuntime();
  const turn = vi.fn(async () => true), startedAt = timers.current.tab.startedAt;
  Object.assign(bindings.window.host, { notifications: { turn } });
  setForeground(false);
  const source = { tabId: "tab", ptyId: "pty", providerId: "codex", startedAt };
  runtime.handleExternalAgentCompletion({ ...source, restore: true, tray: { turn: startedAt, running: true, state: "running" } });
  runtime.handleExternalAgentCompletion({ ...source, timestamp: new Date().toISOString(), preview: "已完成" });
  expect(timers.current.tab.status).toBe("done");
  expect(turn).toHaveBeenCalledWith("pty", "finish", startedAt, "unread");
  await Promise.resolve();
});

it.each(["idle", "error", "done"])("W01 接入后的 %s 清除普通提醒，不中断独立秒表", state => {
  const { runtime, bindings, timers, setForeground } = createRuntime();
  const turn = vi.fn(async () => true);
  Object.assign(bindings.window.host, { notifications: { turn } });
  setForeground(false);
  runtime.handleExternalAgentCompletion({ tabId: "tab", ptyId: "pty", providerId: "codex", restore: true,
    tray: { turn: 0, manual: true, clock: Date.now() - 500, running: true, state: "notice" } });
  runtime.processCodexProgramStatus("tab", "app=codex:state=" + state);
  expect(turn).toHaveBeenCalledWith("pty", "tray", 0, "boundary");
  expect(timers.current.tab).toMatchObject({ manual: true, status: "working" });
});
