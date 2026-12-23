// SPDX-License-Identifier: Apache-2.0
export type TraySettings = {
  trayEnabled: boolean;
  trayAnimation: boolean;
  shortcutsDisabled: boolean;
  closeAction: "ask" | "hide" | "quit";
  launchAtLogin: boolean;
  hideOnLogin: boolean;
  trayHintShown: boolean;
};

/** 老配置、错误类型以及关闭图标后的隐藏偏好统一在这里收敛。 */
export function traySettings(raw: Partial<TraySettings>): TraySettings {
  const trayEnabled = raw.trayEnabled !== false;
  return { trayEnabled, trayAnimation: raw.trayAnimation !== false, shortcutsDisabled: raw.shortcutsDisabled === true,
    closeAction: raw.closeAction === "quit" ? "quit" : raw.closeAction === "hide" && trayEnabled ? "hide" : "ask",
    launchAtLogin: raw.launchAtLogin === true, hideOnLogin: raw.hideOnLogin === true && raw.launchAtLogin === true && trayEnabled,
    trayHintShown: raw.trayHintShown === true };
}
export type LoginStatus = "loginOn" | "loginOff" | "loginDisabled" | "loginUnknown";
export type TrayHistoryScope = {
  scope?: "current_project" | "project_group" | "all_sessions";
  projectWslPath?: string;
  projectWinPath?: string;
  groupProjectWslPaths?: string[];
  groupProjectWinPaths?: string[];
  favoritesOnly?: boolean;
};
export type TrayCommand = { action: "project"; path: string } | { action: "notice"; message: string } | { action: "settings" | "input" | "pin" | "restore" } | { action: "history"; item?: { id: string; providerId: string; filePath: string; date: number; title: string } };
export type TrayPhase = "recording" | "paused" | "saving" | "starting" | "idle";
export type QuitOptions = { flushOnly?: boolean; draftFailed?: boolean; source: "close" | "quit" | "update"; phase: TrayPhase; ask: boolean; canHide: boolean };
export type QuitChoice = { draftSaved?: boolean; action: "cancel" | "hide" | "quit"; remember: boolean };
export const states = ["approval", "question", "notice", "failed", "running", "completed", "idle"] as const;
export type TrayTask = { outcome?: "failed" | "done" | "interrupted"; clock?: number; manual?: boolean; timerHidden?: boolean; elapsedMs?: number; pausedMs?: number; pausedAt?: number; tab: string; turn: number; provider: string; session: string; project: string; name: string;
  state: typeof states[number]; at: number; running: boolean; unread: number; muted?: boolean };

/** 静音只收起提醒，保留原始状态供换窗和取消静音后恢复。 */
export function quietTask(row: TrayTask): TrayTask {
  return row.muted ? { ...row, unread: 0, state: row.running ? "running" : "idle" } : row;
}

/** 接入时由当前轮恢复协议前态，不依赖旧窗口的终端输出回放。 */
export function codexPrior(row: TrayTask) {
  if (row.state === "approval") return "permission";
  if (row.state === "question") return "question";
  return undefined;
}

/** 空闲只中断引擎计时，独立的手动秒表不占用引擎轮次。 */
export function codexIdleEvent(timer?: { status: string; manual?: boolean }) {
  return timer?.status === "working" && !timer.manual ? "interrupt" : "boundary";
}

/** 只有已核实的新轮直接替代活动引擎轮时才移交联动，不制造空闲间隙。 */
export function replacesActiveTurn(before: TrayTask, after: TrayTask) {
  return before.running && !before.manual && before.turn > 0 && after.turn > before.turn;
}

export const pageEvents = ["question", "approval", "notice", "view", "resumed", "boundary", "unread", "read"] as const;
export type PageEvent = typeof pageEvents[number];
export type TaskEvent = PageEvent | "start" | "finish" | "visible" | "fail" | "interrupt" | "resume" | "release" | "attach" | "reload" | "close" | "clock";

/** 标签的轮次由引擎决定，手动秒表只影响时长和底层运行状态。 */
export function taskStep(row: TrayTask, event: TaskEvent, turn: number, at: number, clock?: TrayTask): TrayTask | undefined {
  if (event === "start") {
    if (turn <= row.turn) return row;
    return { tab: row.tab, provider: row.provider, session: row.session, name: row.name, project: row.project, muted: row.muted,
      turn, at: turn, state: "running", running: true, unread: 0 };
  }
  if (turn !== row.turn) return row;
  const reliable = row.state === "approval" || row.state === "question";
  const waiting = reliable || row.state === "notice";
  const base = row.running ? "running" : row.unread ? "completed" : "idle";
  switch (event) {
    case "close": return undefined;
    case "release": case "attach": case "reload": return row;
    case "question": case "approval": case "notice":
      if (row.state === event || event === "notice" && (reliable || row.state === "failed")) return row;
      return { ...row, state: event, at };
    case "view": return { ...row, unread: 0, state: reliable ? row.state : row.running ? "running" : "idle" };
    case "resumed": case "boundary": return (event === "boundary" ? waiting : reliable) ? { ...row, state: base } : row;
    case "resume": return row.outcome === "failed" ? { ...row, outcome: undefined, clock: undefined, manual: undefined,
      running: true, state: "running", unread: 0, at: turn, elapsedMs: 0 } : row;
    case "finish": case "visible": case "interrupt": case "fail":
      if (!row.running || row.manual) return row;
      return { ...row, outcome: event === "fail" ? "failed" : event === "interrupt" ? "interrupted" : "done", running: false, manual: undefined, clock: undefined, at, elapsedMs: undefined,
        state: event === "finish" ? "completed" : event === "fail" ? "failed" : "idle", unread: event === "finish" ? row.unread + 1 : 0 };
    case "unread": return { ...row, unread: row.unread + 1, state: row.state === "idle" ? "completed" : row.state };
    case "read": return { ...row, unread: 0, state: row.state === "completed" ? "idle" : row.state };
    case "clock": {
      if (!clock || (clock.manual ? row.running && !row.manual : clock.running !== (row.running && !row.manual))) return row;
      const running = row.manual || clock.manual ? clock.running : row.running;
      return { ...row, manual: clock.manual, clock: clock.clock, running,
        state: waiting || row.state === "failed" ? row.state : running ? "running" : row.unread ? "completed" : "idle",
        pausedAt: clock.pausedAt, pausedMs: clock.pausedMs, elapsedMs: clock.elapsedMs, timerHidden: clock.timerHidden };
    }
  }
}
