// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { replacesActiveTurn, codexIdleEvent, codexPrior, taskStep, type TaskEvent, type TrayTask } from "./trayState";
import { RecordingTray, recordingSave, recordingStep, type RecordingEvent, type ExitMode, type RecordingPhase } from "./trayRecording";
import { SessionOwnership } from "./sessionOwnership";
import { readTasks, taskCounts, taskGroups } from "./trayTasks";

const spec = readFileSync("docs/system-tray-acceptance.zh-CN.md", "utf8");
/** 直接读取文档中独立写出的预期，不从生产代码生成答案。 */
function cells<T extends string>(id: string, count: number, columns: Record<string, T>) {
  const lines = spec.split("### " + id + " ")[1].split(/\r?\n##/)[0].split(/\r?\n/).filter(line => line.startsWith("|"));
  const [header, , ...rows] = lines.map(line => line.slice(1, -1).split("|"));
  expect(header).toEqual(["状态", ...Object.keys(columns)]);
  expect(new Set(rows.map(row => row[0])).size).toBe(count);
  expect(rows).toHaveLength(count);
  return rows.flatMap(([state, ...values]) => {
    expect(values).toHaveLength(header.length - 1);
    return values.map((expected, i) => ({ state, event: columns[header[i + 1]], expected }));
  });
}
const displays = { 闲: "idle", 跑: "running", 答: "question", 批: "approval", 看: "notice", 错: "failed", 完: "completed" } as const;
/** 将表中的引擎、手动计时、菜单分组和未读数拆回独立字段。 */
function task(code: string): TrayTask {
  const manual = code.includes("表");
  return { tab: "a", provider: "codex", session: "", project: "", name: "", turn: code[0] === "无" ? 0 : 10, at: 11,
    outcome: code[0] === "败" ? "failed" : code[0] === "完" ? "done" : code[0] === "断" ? "interrupted" : undefined,
    running: manual || code[0] === "跑", manual: manual || undefined, clock: manual ? 12 : undefined,
    state: displays[code.at(-2) as keyof typeof displays], unread: Number(code.at(-1)) };
}
const taskColumns = { 新轮: "start", 回答: "question", 审批: "approval", 关注: "notice", 看过: "view", 回执: "resumed", 边界: "boundary",
  加读: "unread", 清读: "read", 后台完: "finish", 前台完: "visible", 失败: "fail", 中断: "interrupt", 纠错: "resume", 迁出: "release",
  接入: "attach", 重载: "reload", 关闭: "close", 开表: "clock", 撤表: "reset", 旧轮: "stale", 接入前态: "prior", 首空闲: "idle", 联动换轮: "replace" } as const;
it.each(cells("T01", 76, taskColumns))("T01 $state × $event → $expected", ({ state, event, expected }) => {
  const row = Object.freeze(task(state));
  if (event === "replace") {
    expect(replacesActiveTurn(row, taskStep(row, "start", 20, 20)!) ? "换" : "留").toBe(expected);
    expect(replacesActiveTurn(row, taskStep(row, "start", row.turn, 20)!)).toBe(false);
    return;
  }
  if (event === "prior") {
    const prior = codexPrior(row);
    expect(prior ? { permission: "批", question: "答" }[prior] : "空").toBe(expected);
    return;
  }
  if (event === "stale") {
    for (const old of Object.values(taskColumns)) if (old !== "replace" && old !== "idle" && old !== "prior" && old !== "reset" && old !== "stale")
      expect(taskStep(row, old, row.turn - 1, 20)).toBe(row);
    expect(expected).toBe(state);
    return;
  }
  const change: TaskEvent = event === "idle" ? codexIdleEvent({ status: row.running ? "working" : "done", manual: row.manual })
    : event === "reset" ? "clock" : event;
  const turn = event === "start" ? 20 : row.turn;
  const next = taskStep(row, change, turn, 20, { ...row, manual: event === "clock" || undefined, running: event === "clock", clock: event === "clock" ? 12 : 0 });
  if (expected === "删") return expect(next).toBeUndefined();
  const value = task(expected);
  expect(next).toMatchObject({ tab: "a", turn, running: value.running, state: value.state, unread: value.unread });
  expect(next?.outcome).toBe(value.outcome);
  expect(!!next?.manual).toBe(!!value.manual);
  if (event === "release" || event === "attach" || event === "reload") expect(next).toBe(row);
  if (row.state === event) expect(next?.at).toBe(row.at);
});

const modes: Record<string, ExitMode> = { 常: "normal", 问: "confirming", 存: "draining", 终: "ending" };
const phases: Record<string, RecordingPhase> = { 空: "idle", 备: "prepare", 启: "starting", 录: "recording", 暂: "paused", 停: "saving", 果: "result", 错: "failed" };
const results: Record<string, string> = { ...phases, 控: "controls", 撤: "release", 问: "confirm", 藏: "hide", 存: "save", 退: "quit", 消: "abort", 略: "ignore", 试: "attempt", 终: "end" };
const recordingColumns: Record<string, RecordingEvent> = { 开录: "start", 就绪: "ready", 切暂停: "toggle", 丢目标: "lost", 停止: "stop", 重置: "reset", 成片: "publish",
  异常: "failure", 刷新: "refresh", 默认关: "ask", 有终端: "terminal", 收起档: "hide", 退出: "quit", 更新: "update", 确认退: "accept", 取消: "cancel",
  确认藏: "minimize", 全成功: "saved", 未发布: "rejected", 询问: "query", 结束: "end" };
it.each(cells("T02", 32, recordingColumns))("T02 $state × $event → $expected", ({ state, event, expected }) => {
  expect(results[expected]).toBeDefined();
  expect(recordingStep(phases[state[1]], event, modes[state[0]])).toBe(results[expected]);
});

it.each(["question", "approval", "notice", "failed", "completed"])("T01 %s 在迁移、重载与同一窗口重新接入后只保留一份", state => {
  const send = vi.fn(), ledger = new SessionOwnership(send);
  ledger.open("pty", "a", "codex", [], 1); ledger.action(1, "pty", "start", 10);
  if (state === "completed") ledger.action(1, "pty", "finish", 10, "unread");
  else if (state === "failed") ledger.action(1, "pty", "cancel", 10, "failed");
  else ledger.action(1, "pty", "tray", 10, state);
  const saved = ledger.tasks()[0];
  for (const [from, to] of [[1, 2], [2, 2], [2, 1]]) {
    ledger.releaseWindow(from); expect(ledger.action(from, "pty", "tray", 10, "view")).toBe(false);
    ledger.action(to, "pty", "attach", 0);
    ledger.rememberTray(to, new Map([["a", { ...saved, state: "idle", unread: 0 }]]));
    expect(ledger.tasks()).toEqual([saved]);
    expect(send.mock.calls.at(-1)![1].tray.state).toBe(state);
  }
  ledger.action(1, "pty", "start", 30);
  expect(ledger.action(1, "pty", "tray", 10, "approval")).toBe(false);
  expect(ledger.tasks()[0]).toMatchObject({ state: "running", turn: 30, unread: 0 });
});

it.each(["approval", "notice", "failed", "completed"])("标签静音后 %s 不再计入提醒，换轮和换窗保持，取消后恢复", state => {
  const send = vi.fn(), ledger = new SessionOwnership(send);
  ledger.open("pty", "a", "codex", [], 1); ledger.action(1, "pty", "start", 10);
  const page = (muted: boolean, turn = 10) => ledger.rememberTray(1, readTasks([{ ...ledger.tasks()[0], turn, muted }], () => true));
  page(true);
  if (state === "completed") ledger.action(1, "pty", "finish", 10, "unread");
  else if (state === "failed") ledger.action(1, "pty", "cancel", 10, "failed");
  else ledger.action(1, "pty", "tray", 10, state);
  const running = state === "approval" || state === "notice";
  expect(taskGroups(ledger.tasks()).pending).toEqual([]);
  expect(taskCounts(ledger.tasks())).toEqual({ runningCount: Number(running), completedCount: 0, errorCount: 0 });
  // 换窗回执仍带原始状态，等待审批不能因静音丢失。
  ledger.releaseWindow(1); ledger.action(1, "pty", "attach", 0);
  expect(send.mock.calls.at(-1)![1].tray.state).toBe(state);
  page(false);
  expect(ledger.tasks()[0].state).toBe(state);
  // 摘要轮次落后时静音也要立即生效，新一轮继续沿用。
  page(true, 9);
  ledger.action(1, "pty", "start", 30); ledger.action(1, "pty", "finish", 30, "unread");
  expect(taskCounts(ledger.tasks()).completedCount).toBe(0);
});

it.each([true, false])("T02 关机询问与更新共享保存，系统最终结束=%s", async end => {
  const tray = new RecordingTray(), stop = vi.fn(), gate = recordingSave(stop);
  tray.current = { phase: () => "paused", seconds: () => 1, save: gate.save, menu: () => [], refresh: vi.fn() };
  tray.beginExit(); tray.system("query"); const saved = tray.saveForExit();
  if (end) tray.system("end");
  gate.finish(true); expect(await saved).toBe(!end); expect(stop).toHaveBeenCalledOnce();
  tray.endExit(); expect(tray.mode).toBe(end ? "ending" : "normal");
});
