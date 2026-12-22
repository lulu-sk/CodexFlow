// SPDX-License-Identifier: Apache-2.0
import type { TrayPhase, QuitOptions, TraySettings } from "./trayState";

export type RecordingPhase = TrayPhase | "prepare" | "result" | "failed";
export type ExitMode = "normal" | "confirming" | "draining" | "ending";
type LifeEvent = "start" | "ready" | "toggle" | "lost" | "stop" | "reset" | "publish" | "failure";
export type RecordingEvent = LifeEvent | "refresh"
  | "ask" | "terminal" | "hide" | "quit" | "update" | "accept" | "cancel" | "minimize" | "saved" | "rejected" | "query" | "end";

/** 生命周期事件返回下一阶段，退出事件只返回动作，交给主进程执行。 */
export function recordingStep(phase: RecordingPhase, event: LifeEvent, mode?: ExitMode): RecordingPhase;
export function recordingStep(phase: RecordingPhase, event: RecordingEvent, mode?: ExitMode): RecordingPhase | "controls" | "release" | "hide" | "confirm" | "save" | "quit" | "ignore" | "attempt" | "end" | "abort";
export function recordingStep(phase: RecordingPhase, event: RecordingEvent, mode: ExitMode = "normal") {
  const live = phase === "recording" || phase === "paused";
  const active = live || phase === "starting";
  const pending = active || phase === "saving";
  if (event === "saved" || event === "rejected") return mode !== "draining" ? "ignore" : event === "saved" ? "quit" : "abort";
  if (event === "end") return "end";
  if (event === "query") return pending && mode !== "ending" ? "attempt" : "ignore";
  if (event === "accept" || event === "cancel" || event === "minimize") {
    if (mode !== "confirming") return "ignore";
    return event === "cancel" ? "abort" : event === "minimize" ? "hide" : pending ? "save" : "quit";
  }
  if (mode !== "normal" && ["ask", "terminal", "hide", "quit", "update"].includes(event)) return "ignore";
  switch (event) {
    case "start": return phase === "prepare" ? "starting" : phase;
    case "ready": return phase === "starting" ? "recording" : phase;
    case "toggle": return live ? phase === "paused" ? "recording" : "paused" : phase;
    case "lost": return active ? "paused" : phase;
    case "stop": return active ? "saving" : phase;
    case "reset": return phase === "starting" || phase === "saving" ? "prepare" : phase;
    case "publish": return phase === "saving" || phase === "prepare" ? "result" : phase;
    case "failure": return pending || phase === "result" ? "failed" : phase;
    case "refresh": return active ? "controls" : "release";
    case "hide": return "hide";
    case "terminal": return "confirm";
    case "ask": return live ? "confirm" : pending ? "save" : "quit";
    case "quit": case "update": return pending ? "save" : "quit";
  }
}

/** 将三档偏好、终端数量及显式退出来源归一成退出事件。 */
export function closePlan(source: QuitOptions["source"], action: TraySettings["closeAction"], count: number, phase: RecordingPhase, mode: ExitMode = "normal") {
  const event = source === "update" ? "update" : source === "close" && action === "hide" ? "hide"
    : count > 0 ? "terminal" : source === "close" ? action : "quit";
  const decision = recordingStep(phase, event, mode);
  return decision === "confirm" || decision === "hide" || decision === "ignore" ? decision : "quit";
}

type Controller = {
  phase: () => TrayPhase;
  seconds: () => number;
  conflicts?: () => string[];
  menu: () => Electron.MenuItemConstructorOptions[];
  refresh: (keys?: boolean) => void;
  save: () => Promise<boolean>;
};

/** 每个退出请求持有从确认开始到真正退出之间的录制段，即使控制器已经卸载。 */
export class RecordingTray {
  icon?: Electron.Tray;
  changed?: () => void;
  disabled = false;
  labels?: Record<string, string>;
  mode: ExitMode = "normal";
  private controller?: Controller;
  private exiting?: Set<Controller>;

  /** 托盘只展示当前控制器。 */
  get current() { return this.controller; }
  /** 记录确认和等待保存期间新开始的片段。 */
  set current(value: Controller | undefined) {
    this.controller = value;
    if (value) this.exiting?.add(value);
  }
  /** 先锁定本次确认涉及的片段，取消和隐藏不主动停止。 */
  beginExit() {
    this.mode = "confirming";
    this.exiting = new Set(this.controller ? [this.controller] : []);
  }
  /** 保存期间替换的片段也要结算，失败时不继续退出。 */
  async saveForExit() {
    this.mode = "draining";
    for (const segment of this.exiting ?? []) {
      const ok = await segment.save();
      if (!ok || this.mode !== "draining") return recordingStep(segment.phase(), ok ? "saved" : "rejected", this.mode) === "quit";
    }
    return recordingStep(this.current?.phase() ?? "idle", "saved", this.mode) === "quit";
  }
  /** 一次退出尝试结束，后续操作不继承本次结果。 */
  endExit() {
    this.exiting = undefined;
    if (this.mode !== "ending") this.mode = "normal";
  }
  /** 系统询问不能占用普通退出锁，也不能阻止关机。 */
  system(event: "query" | "end") {
    const effect = recordingStep(this.current?.phase() ?? "idle", event, this.mode);
    if (effect === "end") this.mode = "ending";
    if (effect === "attempt") void this.current?.save().catch(() => false);
    return effect === "end";
  }
}
export const recordingTray = new RecordingTray();

/** 每段只发一次停止，已经结束的片段只返回原发布结果。 */
export function recordingSave(stop: () => void) {
  let resolve: (published: boolean) => void;
  const result = new Promise<boolean>(done => { resolve = done; });
  let requested = false, finished = false;
  return {
    get requested() { return requested; },
    save() {
      if (!requested && !finished) { requested = true; stop(); }
      return result;
    },
    finish(published: boolean) { finished = true; resolve(published); },
  };
}
