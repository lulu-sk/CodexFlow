// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import ts from "typescript";
import { it, expect, vi } from "vitest";
import { EventEmitter } from "node:events";
import { matchesTask, readTasks, taskCounts } from "./trayTasks";
import path from "node:path";
import { SessionOwnership } from "./sessionOwnership";
import { RecordingTray, closePlan, recordingStep } from "./trayRecording";
import { codexIdleEvent, traySettings, type QuitChoice, type TrayPhase } from "./trayState";

// 运行真正的主进程决议函数，隔离 Electron 启动、实例锁和系统登记。
const source = fs.readFileSync("electron/main.ts", "utf8");
const tree = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true);
/** 提取声明，避免执行主模块顶层副作用。 */
function compiled(...names: string[]) {
  const body = tree.statements.filter(s => ts.isFunctionDeclaration(s) && names.includes(s.name!.text)).map(s => s.getText(tree)).join("\n");
  return ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const code = compiled("requestInstanceQuit", "saveTrayChoice", "openMainWindow");
/** 创建独立主窗口、确认框与录屏替身。 */
function setup(count = 0, phase: TrayPhase = "idle", choice: QuitChoice = { action: "quit", remember: false }) {
  const cfg = traySettings({ trayHintShown: true });
  const app = { quit: vi.fn() }, mainWindow = { hide: vi.fn(), isDestroyed: () => false };
  const current = { phase: (): TrayPhase => phase, menu: () => [], refresh: vi.fn(), seconds: () => 0, save: vi.fn(async () => true) };
  const confirm = vi.fn(async (..._args: unknown[]) => choice);
  const error = vi.fn();
  const recordingTray = new RecordingTray(); recordingTray.current = current;
  const scope = { closePlan, recordingStep, traySettings, app, mainWindow, recordingTray, systemTray: { available: () => true },
    settings: { getSettings: () => cfg, updateSettings: (v: object) => Object.assign(cfg, v) }, applyTraySettings: vi.fn(),
    ptyManager: { getActiveSessionCount: () => count }, isRendererRecoveryRecreateInFlight: vi.fn(() => false),
    i18n: { getCurrentLocale: vi.fn() }, trayLabels: () => ({}), trayError: error, confirmQuitWithActiveTerminals: confirm };
  const run = new Function(...Object.keys(scope), "let systemEnding=false, quitConfirmed=false, hiddenToTray=false;" + code + ";return requestInstanceQuit")(...Object.values(scope));
  return { run, cfg, app, mainWindow, current, confirm, error, scope };
}
it("E01 E12 E14 重建优先，零终端退出整个实例", async () => {
  const h = setup(); h.scope.isRendererRecoveryRecreateInFlight.mockReturnValueOnce(true);
  expect(await h.run("close")).toBe(false);
  expect(await h.run("close")).toBe(true);
  expect(h.app.quit).toHaveBeenCalledOnce(); expect(h.confirm).not.toHaveBeenCalled();
});
it.each(["recording", "paused"])("E02 E03 E08 %s 记住选择并防止重复确认", async phase => {
  for (const remember of [true, false]) for (const action of ["hide", "cancel", "quit"] as const) {
    const h = setup(0, phase as TrayPhase, { action, remember });
    const pending = h.run("close");
    expect(await h.run("quit")).toBe(false);
    await pending;
    expect(h.confirm).toHaveBeenCalledOnce();
    expect(h.confirm).toHaveBeenCalledWith(h.mainWindow, 0, expect.objectContaining({ ask: true, canHide: true }));
    expect(h.cfg.closeAction).toBe(remember && action !== "cancel" ? action : "ask");
    expect(h.mainWindow.hide).toHaveBeenCalledTimes(Number(action === "hide"));
    expect(h.app.quit).toHaveBeenCalledTimes(Number(action === "quit"));
  }
});
it.each(["close", "quit", "update"])("R03 R04 E05 E09 %s 保存前不退出，发布失败撤销退出意图", async source => {
  for (const phase of ["recording", "paused", "saving"]) {
    const h = setup(1, phase as TrayPhase);
    h.cfg.closeAction = "quit";
    let finish!: (value: boolean) => void;
    h.current.save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const first = h.run(source);
    await Promise.resolve();
    expect(h.app.quit).not.toHaveBeenCalled();
    if (source !== "update") expect(h.confirm.mock.calls[0][2]).toMatchObject({ canHide: false, ask: false });
    finish(false); expect(await first).toBe(false);
    expect(h.error).toHaveBeenCalledOnce(); expect(h.app.quit).not.toHaveBeenCalled();
    expect(await h.run(source)).toBe(true);
    expect(h.app.quit).toHaveBeenCalledOnce();
  }
});
it("E09 S08 S09 正式版无应用菜单，忽略登录请求在锁和激活之前", () => {
  const Menu = { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() };
  new Function("app", "process", "Menu", compiled("setupAppMenu") + ";setupAppMenu()")({ isPackaged: true }, { platform: "win32" }, Menu);
  expect(Menu.setApplicationMenu).toHaveBeenCalledWith(null);
  const lock = vi.fn();
  const lockCode = source.slice(source.indexOf("const loginStart ="), source.indexOf("try { perfLogger.log(`[INSTANCE] pid="));
  const check = ts.transpileModule(lockCode, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function("process", "app", "instanceProfile", "parseProfileFromArgv", "normalizeProfileId", check)(
    { argv: ["--login-start"] }, { requestSingleInstanceLock: lock }, { profileId: "default" }, () => "other", String);
  expect(lock).not.toHaveBeenCalled();
  new Function("process", "app", "instanceProfile", "parseProfileFromArgv", "normalizeProfileId", check)(
    { argv: ["--login-start"] }, { requestSingleInstanceLock: lock }, { profileId: "other" }, () => "other", String);
  expect(lock).toHaveBeenCalledWith({ profileId: "other" });
});

it("S09 手动启动早于主窗口时保留请求，登录二次启动直接返回", async () => {
  const second = source.slice(source.indexOf("async function handleSecondInstance"), source.indexOf('app.on("second-instance"'));
  const body = ts.transpileModule(second, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const openMainWindow = vi.fn(), getFeatureFlags = vi.fn(() => ({}));
  const make = new Function("openMainWindow", "getFeatureFlags", "extractProtocolUrl", "path",
    "let pendingManualOpen=false, mainWindow, pendingProject; function deliverProject(){} " + compiled("projectArgument") + body +
    ";return async argv=>{await handleSecondInstance(argv);return [pendingManualOpen,pendingProject]}");
  const run = make(openMainWindow, getFeatureFlags, () => null, path);
  expect(await run(["--login-start"])).toEqual([false, undefined]);
  expect(openMainWindow).not.toHaveBeenCalled(); expect(getFeatureFlags).not.toHaveBeenCalled();
  expect(await run(["--project", "/sample"])).toEqual([true, path.normalize("/sample")]);
  expect(openMainWindow).toHaveBeenCalledOnce();
});
it("M04 通知按当前窗口和轮次匹配，关闭或换轮不误选", () => {
  const windows = [1, 2].map(id => ({ isDestroyed: () => false, webContents: { id } }));
  let owner = 1;
  const run = new Function("ownership", "BrowserWindow", compiled("terminalWindow") + ";return terminalWindow")(
    { owner: () => owner, tasks: () => [{ tab: "tab", turn: 9 }] }, { getAllWindows: () => windows });
  expect(run("tab", 9)).toBe(windows[0]); owner = 2;
  expect(run("tab", 9)).toBe(windows[1]); expect(run("tab", 8)).toBeNull();
  owner = 0; expect(run("tab", 9)).toBeNull();
});
it("点击通知仅在标签已关时按原引擎和恢复编号打开历史；旧轮、缺失和跨实例不误开", async () => {
  const item = { providerId: "claude", id: "detail", resumeId: "thread", filePath: "history/sample.jsonl" };
  const scope = { matchesTask, pendingCommands: [] as unknown[], deliverProject: vi.fn(), openMainWindow: vi.fn(),
    terminalWindow: () => null, ownership: { tasks: vi.fn(() => [] as { tab: string }[]) }, systemTray: { refreshRecent: vi.fn() },
    ensureHistoryIndexLoaded: vi.fn(async () => {}), getIndexedSummaries: () => [{ ...item, providerId: "codex" }, item],
    trayError: vi.fn(), trayLabels: () => ({ expired: "expired" }), i18n: { getCurrentLocale: vi.fn() }, instanceProfile: { profileId: "mine" } };
  const click = new Function(...Object.keys(scope), compiled("focusTabFromProtocol", "notificationWindow", "openNotificationHistory")
    + ";return focusTabFromProtocol")(...Object.values(scope));
  const url = "codexflow://focus-tab?tabId=tab&turn=1&provider=claude&session=thread";
  click(url + "&profile=other");
  expect(scope.trayError).not.toHaveBeenCalled();
  scope.ownership.tasks.mockReturnValueOnce([{ tab: "tab" }]);
  click(url);
  expect(scope.ensureHistoryIndexLoaded).not.toHaveBeenCalled();
  expect(scope.trayError).toHaveBeenCalledWith("expired");
  click(url);
  await Promise.resolve();
  expect(scope.pendingCommands).toEqual([{ action: "history", item }]);
  expect(scope.openMainWindow).toHaveBeenCalledOnce();
  expect(scope.deliverProject).toHaveBeenCalledOnce();
  click(url + "-gone");
  await Promise.resolve();
  expect(scope.trayError).toHaveBeenCalledTimes(2);
  expect(scope.pendingCommands).toHaveLength(1);
});

/** 隔离运行实际事件入口，避免挂载整个应用或启动录屏进程。 */
function nested(file: string, names: string[]) {
  const text = fs.readFileSync(file, "utf8");
  const functions = names.map(name => {
    const start = text.indexOf("function " + name + "(");
    const end = text.indexOf("\n  }", start);
    if (start < 0 || end < 0) throw Error(name);
    return (text.slice(start - 6, start) === "async " ? "async " : "") + text.slice(start, end + 4);
  });
  return ts.transpileModule(functions.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}
const attentionCode = nested("web/src/App.tsx", ["handleAgentAttention", "sendTrayEvent", "processCodexProgramStatus"]);
it.each(["codex", "claude", "gemini", "antigravity", "grok"])("W01–W05 %s 从实际提醒入口回放并核对前台查看", provider => {
  const ledger = new SessionOwnership(vi.fn());
  ledger.open("pty", "a", provider, [], 1); ledger.action(1, "pty", "start", 5);
  const scope = { ptyByTabRef: { current: { a: "pty" } }, ptyToTabRef: { current: { pty: "a" } },
    window: { host: { notifications: { turn: async (id: string, action: string, at: number, value: string) => ledger.action(1, id, action, at, value) } } }, resolveTabProviderId: () => provider,
    attentionSnapshotRef: { current: {} }, agentTurnTimerByTabRef: { current: { a: { startedAt: 5, status: "working" } } },
    codexIdleEvent, codexProgramByTabRef: { current: {} }, controlAttentionKind: vi.fn(), signalControlTurn: vi.fn(),
    syncTaskbarBadge: vi.fn(), pendingCompletionsRef: {}, captureControlInput: vi.fn(), showCompletionNotification: vi.fn(),
    playCompletionChime: vi.fn(), isAppForeground: () => false, parseTerminalProgramStatus: JSON.parse,
    pendingOscCompletionTimersRef: { current: {} }, clearPendingOscCompletion: vi.fn() };
  const [notify, update, status] = new Function(...Object.keys(scope), attentionCode + ";return [handleAgentAttention,sendTrayEvent,processCodexProgramStatus]")(...Object.values(scope));
  for (const hookEventName of ["AskUserQuestion", "elicitation_dialog", "permission_prompt", "ToolPermission", "pre_tool_use"]) {
    notify("a", hookEventName, { hookEventName, inputKind: "question" });
    expect(ledger.tasks()[0].state).toBe("notice"); update("a", "view"); expect(ledger.tasks()[0].state).toBe("running");
  }
  if (provider !== "codex") return;
  for (const kind of ["question", "permission"]) {
    status("a", JSON.stringify({ app: provider, state: "blocked", kind })); update("a", "view");
    expect(ledger.tasks()[0].state).toBe(kind === "question" ? "question" : "approval");
    status("a", JSON.stringify({ app: provider, state: "clear" })); expect(ledger.tasks()[0].state).toBe("running");
  }
  expect(scope.signalControlTurn).toHaveBeenCalledTimes(2);
});

const completeCode = nested("electron/recording/session.ts", ["complete"]);
it.each(["space", "remux", "verify", "publish", "stems", "edit"])("R04 注入 %s 失败，只有成片发布成功可退出", async stage => {
  const fail = () => { throw Error(stage); };
  const fallback = stage === "space" || stage === "remux";
  const scope = { recordingStep, phase: "recording", release: vi.fn(), child: undefined, emit: vi.fn(), join: path.join, dir: "sample", discard: false,
    warning: "", config: { gains: [-1], fps: 30, editable: true, box: {} }, scan: undefined, folder: "video", helper: "helper",
    index: vi.fn(async (name: string) => fallback || name.endsWith("tracks.mp4") ? fail() : { tracks: [{ video: true }], seconds: 3 }),
    existsSync: () => false, reserve: 1, space: async () => stage === "space" ? 0 : 1e9, restart: false,
    gate: { requested: false }, previous: undefined, retirePrevious: vi.fn(), clearScanCache: vi.fn(), identity: vi.fn(), checkVideo: vi.fn(), lastStamp: vi.fn(),
    convert: stage === "remux" ? fail : vi.fn(async () => ({ seconds: 3, last: "" })), writeNew: vi.fn(async (name: string) => { if (stage === "edit" && name.endsWith("edit.json")) fail(); }), cueLimit: false, audioIssues: [],
    run: stage === "verify" || stage === "remux" ? fail : vi.fn(), ids: stage === "stems" ? [2] : [], stemScan: undefined,
    tracks: [], stemsFailed: false, file: "output.mp4", published: false, entry: "pending", elapsed: 3000,
    events: stage === "edit" ? [{}] : [], initialGains: [], changes: [], allowed: {}, showResult: vi.fn(),
    projects: "projects", project: "", basename: path.basename, fingerprint: vi.fn(),
    fs: { mkdir: vi.fn(), rename: vi.fn(), rm: vi.fn(async () => {}), stat: () => ({ size: 1 }), unlink: vi.fn(async () => {}), link: stage === "publish" ? fail : vi.fn() } };
  const run = new Function(...Object.keys(scope), completeCode + ";return async()=>{try{await complete('')}catch(e){return [published,e.message]}return [published,warning]}")(...Object.values(scope));
  expect(await run()).toEqual([stage === "edit" || stage === "stems", stage === "edit" ? "failed" : stage]);
  if (!["edit", "stems"].includes(stage)) expect(scope.fs.unlink).not.toHaveBeenCalled();
});

it("R03 R04 退出确认期间保存结束且控制器已卸载，必须以发布结果为准", async () => {
  for (const success of [false, true]) {
    const h = setup(1, "saving");
    h.current.save.mockResolvedValue(success);
    const result = h.run("close");
    h.scope.recordingTray.current = undefined;
    expect(await result).toBe(success);
    expect(h.app.quit).toHaveBeenCalledTimes(Number(success));
  }
});
it("E06 设置未写入时取消收起并提示", async () => {
  const h = setup(1, "idle", { action: "hide", remember: true });
  h.scope.settings.updateSettings = () => h.cfg;
  expect(await h.run("close")).toBe(false);
  expect(h.mainWindow.hide).not.toHaveBeenCalled(); expect(h.error).toHaveBeenCalledOnce();
});
it("E08 M07 页面未接管时原生确认按钮及记住选择一致", async () => {
  const showMessageBox = vi.fn(async (_box: any) => ({ response: 1, checkboxChecked: true }));
  const run = new Function("BrowserWindow", "requestQuitConfirmFromRenderer", "systemEnding", "i18n", "trayLabels", "getQuitConfirmDialogTextForLocale", "dialog",
    compiled("confirmQuitWithActiveTerminals") + ";return confirmQuitWithActiveTerminals")(
      { getAllWindows: () => [] }, () => null, false, { getCurrentLocale: () => "en" }, () => ({ hide: "hide", quit: "quit", remember: "remember", saveBeforeQuit: "save" }),
      () => ({ cancel: "cancel" }), { showMessageBox });
  expect(await run(null, 0, { ask: true, canHide: true, phase: "paused" })).toEqual({ action: "hide", remember: true });
  expect(showMessageBox.mock.calls[0][0]).toMatchObject({ buttons: ["cancel", "hide", "quit"], message: "save" });
});
it("E11 E12 取消关机后仍拦截主窗关闭，重建和最终结束时放行", () => {
  const win = new EventEmitter(), save = vi.fn(async () => true), sessionEnd = vi.fn(), close = vi.fn();
  const code = source.slice(source.indexOf('win.on("query-session-end"'), source.indexOf('win.webContents.once("did-finish-load", () => updateLifecycle'))
    + source.slice(source.indexOf('win.on("close", (event) => {', source.indexOf('win.on("query-session-end"')), source.indexOf("win.on('closed', () => {", source.indexOf('win.on("query-session-end"')));
  let recovering = false;
  new Function("win", "recordingTray", "updateLifecycle", "isRendererRecoveryClosingWindow", "requestInstanceQuit", "logWhiteScreenDiagnostic",
    "let systemEnding=false,quitConfirmed=false,isMainAppWindow=true;" + code)(win, Object.assign(new RecordingTray(), { current: { save, phase: () => "recording" } }), { sessionEnd }, () => recovering, close, vi.fn());
  const event = { preventDefault: vi.fn() };
  win.emit("query-session-end"); expect(save).toHaveBeenCalledOnce(); expect(sessionEnd).not.toHaveBeenCalled();
  win.emit("close", event); recovering = true; win.emit("close", event); recovering = false;
  win.emit("session-end"); win.emit("close", event);
  expect(sessionEnd).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce(); expect(event.preventDefault).toHaveBeenCalledOnce();
});
it("M06 I05 实际汇总入口拒绝迟到和伪造的页面，销毁时扣除贡献", () => {
  const ownership = new SessionOwnership(vi.fn()), refresh = vi.fn();
  ownership.open("first", "a", "codex", [], 1); ownership.open("second", "b", "codex", [], 2);
  ownership.action(1, "first", "start", 1); ownership.action(2, "second", "start", 1);
  const scope = { ownership, taskCounts, staleTasks: new WeakSet(), flushTrayFocus: vi.fn(),
    systemTray: { tasks: vi.fn() }, readTasks, isAppWindowRequest: () => true, mainWindow: null };
  const run = new Function(...Object.keys(scope), "let refreshTaskCounts;" + compiled("reportTasks", "aggregateTasks") + ";return reportTasks")(...Object.values(scope));
  const a = { sender: { id: 1, isDestroyed: vi.fn(() => false) } };
  const row = { tab: "b", provider: "codex", session: "", project: "", name: "forged", state: "failed", turn: 1, at: 1, running: false, unread: 99 };
  expect(run(a, [row], refresh)).toEqual({ runningCount: 2, completedCount: 0, errorCount: 0 });
  expect(ownership.tasks()[1].name).toBe("");
  ownership.releaseWindow(2); expect(run(a, [], refresh).runningCount).toBe(2);
  ownership.close("second"); expect(run(a, [], refresh).runningCount).toBe(1);
  a.sender.isDestroyed.mockReturnValue(true); expect(run(a, [], refresh)).toBeNull();
});

it("切换静音后立即保存，只拦住自己的系统通知和提示音", async () => {
  const show = vi.fn(), audio = vi.fn(() => { throw Error("无声卡"); });
  const scope = { tabsByProjectRef: { current: { p: [{ id: "quiet", name: "甲" }, { id: "loud", name: "乙" }] } },
    selectedProjectId: "p", setTabsByProject: vi.fn(), persistConsoleSessionSnapshot: vi.fn(),
    projectsRef: { current: [] }, notificationPrefsRef: { current: { system: true, sound: true } }, audioContextRef: { current: null },
    notifyLog: vi.fn(), t: (key: string) => key, trayTurns: { current: {} }, agentSessionIdByTabRef: { current: {} }, getProviderLabel: String,
    window: { AudioContext: audio, host: { notifications: { showAgentCompletion: show } } } };
  const [notify, chime, toggle] = new Function(...Object.keys(scope), nested("web/src/App.tsx", ["toggleTabMuted", "isTabMuted", "showCompletionNotification", "playCompletionChime"])
    + ";return [showCompletionNotification,playCompletionChime,toggleTabMuted]")(...Object.values(scope));
  toggle("quiet");
  expect(scope.persistConsoleSessionSnapshot).toHaveBeenCalledWith({ p: [{ id: "quiet", name: "甲", muted: true }, { id: "loud", name: "乙" }] });
  notify("quiet", "完成"); notify("quiet", "等待确认", true); await chime("quiet");
  expect(show).not.toHaveBeenCalled(); expect(audio).not.toHaveBeenCalled();
  notify("loud", "完成"); await chime("loud");
  expect(show).toHaveBeenCalledWith(expect.objectContaining({ tabId: "loud" })); expect(audio).toHaveBeenCalledOnce();
  toggle("quiet"); notify("quiet", "恢复后");
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ tabId: "quiet" }));
});

it("K02 K80 录屏快捷键禁用、恢复、旧回调、结束释放", () => {
  const calls = new Map<string, () => void>();
  const scope = { shortcuts: { stop: "Alt+F8", pause: "Ctrl+Alt+F9" }, recordingTray: { disabled: true }, stop: vi.fn(), pause: vi.fn(), reportConflicts: vi.fn(),
    ipcMain: new EventEmitter(), screen: new EventEmitter(), powerMonitor: new EventEmitter(), control: vi.fn(), publishStatus: vi.fn(),
    globalShortcut: { register: (k: string, fn: () => void) => calls.set(k, fn), unregister: (k: string) => calls.delete(k), isRegistered: (k: string) => calls.has(k) } };
  const [bind, release] = new Function(...Object.keys(scope), "let keys=[],phase='recording',timer,tray;" +
    nested("electron/recording/session.ts", ["bindKeys", "release"]) + ";return [bindKeys,release]")(...Object.values(scope));
  bind(); expect(calls.size).toBe(0);
  scope.recordingTray.disabled = false; bind(); const stale = [...calls.values()]; expect(stale.length).toBe(2);
  scope.recordingTray.disabled = true; bind(); expect(calls.size).toBe(0);
  scope.recordingTray.disabled = false; bind(); bind(); stale.forEach(fn => fn());
  calls.get("Ctrl+Alt+F9")!(); calls.get("Alt+F8")!();
  expect(scope.pause).toHaveBeenCalledOnce(); expect(scope.stop).toHaveBeenCalledOnce();
  release(); expect(calls.size).toBe(0);
});
it("W01–W05 仅可见且聚焦且选中才消除普通提醒，无计时器轮次也可结束", () => {
  const ledger = new SessionOwnership(vi.fn()); ledger.open("pty", "a", "gemini", [], 1);
  const scope = { document: { visibilityState: "visible", hasFocus: () => true }, activeTabIdRef: { current: "a" }, trayTurns: { current: {} },
    ptyByTabRef: { current: { a: "pty" } }, ptyToTabRef: { current: { pty: "a" } },
    window: { host: { notifications: { turn: async (id: string, action: string, at: number, value: string) => ledger.action(1, id, action, at, value) } } }, resolveTabProviderId: () => "gemini", attentionSnapshotRef: { current: {} },
    agentTurnTimerByTabRef: { current: {} }, controlAttentionKind: vi.fn(), syncTaskbarBadge: vi.fn(), pendingCompletionsRef: {},
    showCompletionNotification: vi.fn(), playCompletionChime: vi.fn() };
  const [notify, update] = new Function(...Object.keys(scope), nested("web/src/App.tsx", ["isAppForeground"]) + attentionCode +
    ";return [handleAgentAttention,sendTrayEvent]")(...Object.values(scope));
  for (const visible of [true,false]) for (const focus of [true,false]) for (const selected of [true,false]) {
    scope.document.visibilityState = visible ? "visible" : "hidden"; scope.document.hasFocus = () => focus;
    scope.activeTabIdRef.current = selected ? "a" : "b";
    notify("a", [visible,focus,selected].join("-"));
    expect(ledger.tasks()[0].state === "notice").toBe(!(visible && focus && selected));
    scope.syncTaskbarBadge.mockClear(); update("a", "boundary");
    expect(ledger.tasks()[0].state).toBe("idle");
  }
});

it("E06 零终端收起时托盘丢失，保留窗口并恢复默认", async () => {
  const h = setup(); h.cfg.closeAction = "hide"; h.scope.systemTray.available = () => false;
  expect(await h.run("close")).toBe(false);
  expect(h.cfg.closeAction).toBe("ask"); expect(h.error).toHaveBeenCalledOnce();
  expect(h.mainWindow.hide).not.toHaveBeenCalled(); expect(h.app.quit).not.toHaveBeenCalled();
  expect(await h.run("close")).toBe(true);
});
it("R04 确认期间新录屏已失败卸载，或连续替换后发布失败，均不退出", async () => {
  const h = setup(1), tray = h.scope.recordingTray;
  tray.current = undefined;
  const first = h.run("quit");
  tray.current = { ...h.current, save: async () => false }; tray.current = undefined;
  expect(await first).toBe(false);
  const last = { ...h.current, save: vi.fn(async () => false) };
  tray.current = h.current;
  h.current.save.mockImplementation(async () => {
    tray.current = { ...last, save: vi.fn(async () => { tray.current = last; return true; }) };
    return true;
  });
  expect(await h.run("quit")).toBe(false);
  expect(last.save).toHaveBeenCalledOnce(); expect(h.app.quit).not.toHaveBeenCalled();
});
it("K79 旧结果窗口不能清除新录制的状态和冲突", () => {
  const owner = { isDestroyed: () => false, webContents: { send: vi.fn() } };
  const run = new Function("owner", "controller", "recordingTray", nested("electron/recording/session.ts", ["reportConflicts", "publishStatus"]) + ";reportConflicts([]);publishStatus(true)");
  run(owner, {}, { current: {} }); expect(owner.webContents.send).not.toHaveBeenCalled();
});

it("S06 登录时只在托盘确实可用时收起", () => {
  const create = new Function("process", "settings", "createTray", "i18n", "instanceProfile", "resolveAppIcon", "trayError",
    "let systemTray, hiddenToTray, pendingProject, pendingManualOpen, loginStart=true, sessionEvents={}, recordingTray={}; function applyTraySettings(){} function openMainWindow(){} " + compiled("setupTray") + ";setupTray();return hiddenToTray");
  for (const available of [false, true]) expect(create({ platform: "win32" }, { getSettings: () => ({ launchAtLogin: true, hideOnLogin: true }) },
    () => ({ available: () => available }), { onLocaleChanged: vi.fn(), getCurrentLocale: () => "en" }, { profileId: "sample" }, () => "", vi.fn())).toBe(available);
});

it("E05 分离窗口写入失败时主窗口收到草稿警告", async () => {
  const peer = { isDestroyed: () => false };
  const request = vi.fn(async (target, _count, _opts) => target === peer ? { draftSaved: false } : { action: "cancel" });
  const run = new Function("BrowserWindow", "appWindowMetaByWindow", "requestQuitConfirmFromRenderer", "systemEnding",
    compiled("confirmQuitWithActiveTerminals") + ";return confirmQuitWithActiveTerminals")(
    { getAllWindows: () => [peer] }, new Map([[peer, { windowMode: "detached-tab" }]]), request, false);
  await run(null, 1, {});
  expect(request.mock.calls[0][2].options.flushOnly).toBe(true);
  expect(request.mock.calls[1][2].options.draftFailed).toBe(true);
});

it("S07 仅正常持锁的正式实例每次启动都重新登记", async () => {
  const entry = fs.readFileSync("electron/entry.ts", "utf8");
  const helper = entry.slice(entry.indexOf("const prefix ="), entry.indexOf("// 历史图片协议"));
  const apply = vi.fn(), normal = vi.fn(), syncLogin = vi.fn(async () => "loginOn");
  await new Function("process", "apply", "normal", "return (async()=>{" + helper.replace('import("./update/apply")', '({ runApplyUpdate: apply })') + "normal()})()")(
    { argv: ["--cf-apply-update=fixture"] }, apply, normal);
  expect(apply).toHaveBeenCalledOnce(); expect(normal).not.toHaveBeenCalled();
  const lock = source.slice(source.indexOf("const loginStart ="), source.indexOf("  updateLifecycle = registerUpdateIPC"));
  const supported = source.slice(source.indexOf("const loginSupported ="), source.indexOf("const syncLogin ="));
  const startup = source.slice(source.indexOf("const startup = settings.getSettings();", source.indexOf("const loginStart =")), source.indexOf("try { setupTray();"));
  const body = ts.transpileModule(supported + lock + startup + "}", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const run = new Function("app", "process", "instanceProfile", "isolatedStartup", "settings", "syncLogin", "setTimeout", "return (async()=>{" + body + "})()");
  const settings = { getSettings: () => ({ launchAtLogin: true, loginPath: "old" }), updateSettings: vi.fn() };
  for (const [packaged, locked, preview] of [[false,true,false],[true,false,false],[true,true,true],[true,true,false],[true,true,false]]) {
    await run({ isPackaged: packaged, requestSingleInstanceLock: () => locked, exit: vi.fn(), quit: vi.fn() },
      { argv: [], platform: "win32", execPath: "current" }, { profileId: "sample" }, preview, settings, syncLogin, vi.fn());
  }
  expect(syncLogin).toHaveBeenCalledTimes(2); expect(settings.updateSettings).toHaveBeenCalledTimes(2);
  expect(settings.updateSettings).toHaveBeenCalledWith({ loginPath: "current" });
});

it("R01 R02 段切换及窗口卸载后旧菜单不再发送命令", () => {
  const controller = {}, recordingTray = { current: controller, labels: {} };
  const scope = { shortcuts: { stop: "Alt+F8", pause: "Ctrl+Alt+F9" }, controller, recordingTray, stop: vi.fn(), pause: vi.fn(), restoreBar: vi.fn(), send: vi.fn(),
    devices: [{ pid: 42, birth: "sample", name: "sample" }] };
  const run = new Function(...Object.keys(scope), "let phase='paused',warning='app',keys=['Ctrl+Alt+F9','Alt+F8'],gate={};" + nested("electron/recording/session.ts", ["menu"]) +
    ";return () => {const items=menu();gate={};return [items,menu()]}")(...Object.values(scope));
  const [old, live] = run();
  expect(live.slice(0, 2).map((i: any) => [i.accelerator, i.registerAccelerator])).toEqual([["Alt+F8", false], ["Ctrl+Alt+F9", false]]);
  const fire = (items: any[]) => items.forEach(item => (item.submenu?.[0] ?? item).click());
  fire(old); fire(live); recordingTray.current = {}; fire(live);
  for (const fn of [scope.stop, scope.pause, scope.restoreBar, scope.send]) expect(fn).toHaveBeenCalledOnce();
});
it("E12 H03 M05 主窗口重载或无响应时暂存命令和错误提示，仅向就绪的页面投递一次", () => {
  const send = vi.fn(() => true), page = { isLoading: () => false, isCrashed: () => false };
  const win = { webContents: page, isDestroyed: () => false };
  const pending: object[] = ["input", "pin", "restore", "history", "settings"].map(action => ({ action }));
  const recovery = { unresponsiveTimer: null as object | null }, open = vi.fn();
  const [deliver, error] = new Function("mainWindow", "pendingCommands", "safeWindowSend", "isRendererRecoveryClosingWindow", "rendererRecoveryStateByWindow", "openMainWindow",
    "let pendingProject,trayPages=new WeakSet();" + compiled("deliverProject", "trayError") + ";return [p=>{if(p)trayPages.add(p);deliverProject()},trayError]")(
    win, pending, send, () => false, new Map([[win, recovery]]), open);
  deliver(undefined); deliver({}); expect(send).not.toHaveBeenCalled();
  deliver(page); deliver(page); expect(send).toHaveBeenCalledTimes(5); expect(pending).toEqual([]);
  recovery.unresponsiveTimer = {}; error("failed");
  expect(open).toHaveBeenCalledOnce(); expect(send).toHaveBeenCalledTimes(5);
  recovery.unresponsiveTimer = null; deliver(page); deliver(page);
  expect(send).toHaveBeenCalledTimes(6); expect(send).toHaveBeenLastCalledWith(win, "tray:command", { action: "notice", message: "failed" });
});
it("E06 关闭托盘先恢复窗口再销毁，重新开启沿用询问档", () => {
  const order: string[] = [];
  const run = new Function("traySettings", "systemTray", "BrowserWindow", "recordingTray",
    "let hiddenToTray=true;function openMainWindow(){hiddenToTray=false;systemTray.record('open')}" + compiled("applyTraySettings") + ";return applyTraySettings")(
    traySettings, { record: (v: string) => order.push(v), configure: (v: any) => order.push(String(v.trayEnabled) + v.closeAction) }, { getAllWindows: () => [] }, { disabled: false });
  const off = traySettings({ trayEnabled: false, closeAction: "hide" }); run(off); run({ ...off, trayEnabled: true });
  expect(order).toEqual(["open", "falseask", "trueask"]);
});

it.each([true, false])("E12 H02 重载后定位只投递一次，仍是原轮次=%s", valid => {
  const page = { isLoading: vi.fn(() => true), isCrashed: () => false }, win = { webContents: page };
  const scope = { trayPages: new WeakSet(), staleTasks: new WeakSet([page]), terminalWindow: vi.fn((): typeof win | null => win),
    activateWindowPreservingState: vi.fn(), safeWindowSend: vi.fn(() => true), systemTray: { refreshRecent: vi.fn() },
    trayError: vi.fn(), trayLabels: () => ({ expired: "expired" }), i18n: { getCurrentLocale: vi.fn() } };
  const flush = new Function(...Object.keys(scope), "let pendingFocus={tab:'a',turn:5};" + compiled("flushTrayFocus") + ";return flushTrayFocus")(...Object.values(scope));
  flush(); scope.trayPages.add(page); flush(); page.isLoading.mockReturnValue(false); flush();
  expect(scope.safeWindowSend).not.toHaveBeenCalled();
  scope.staleTasks.delete(page); if (!valid) scope.terminalWindow.mockReturnValue(null);
  flush(); flush(); expect(scope.terminalWindow).toHaveBeenCalledWith("a", 5);
  expect(scope.safeWindowSend).toHaveBeenCalledTimes(valid ? 1 : 0);
  expect(scope.trayError).toHaveBeenCalledTimes(valid ? 0 : 1);
});
it("K02 保存结束加载成片时不能重建临时托盘或重绑按键", () => {
  const bind = vi.fn(), update = vi.fn();
  const run = new Function("bindKeys", "updateTray", "emit", "recordingStep", "let keys=[],phase;" + nested("electron/recording/session.ts", ["refreshControls"]) +
    ";return p=>{phase=p;refreshControls(true)}")(bind, update, vi.fn(), recordingStep);
  for (const phase of ["saving", "result", "failed", "prepare"]) run(phase);
  expect(bind).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
  run("paused"); expect(bind).toHaveBeenCalledOnce(); expect(update).toHaveBeenCalledOnce();
});
