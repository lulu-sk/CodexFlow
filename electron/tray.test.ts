// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { app, nativeImage, Menu, nativeTheme } from "electron";
import { trayLabels } from "./trayLabels";
import { createTray } from "./tray";
import { DEFAULT_CAPTURE, mergeCapture } from "./captureSettings";
import { iconFrames, iconPlayer } from "./trayIcon";
import { recordingSave, recordingTray, closePlan } from "./trayRecording";
import { traySettings, type TrayTask } from "./trayState";
import { readTasks, recentSessions, taskCounts, taskGroups } from "./trayTasks";
import { loginItems } from "./loginItems";
import { taskStep } from "./trayState";
import type { HistorySummary } from "./history";

const mock = vi.hoisted(() => ({ create: vi.fn(), draw: vi.fn(), popup: vi.fn(), tip: vi.fn(), read: vi.fn(), write: vi.fn() }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  const image = { isEmpty: () => false, resize: () => image, toBitmap: () => Buffer.alloc(1024) };
  return {
    app: { getAppPath: () => process.cwd(), getLoginItemSettings: mock.read, setLoginItemSettings: mock.write },
    nativeImage: { createFromPath: () => image, createFromBitmap: () => image },
    Menu: { buildFromTemplate: (items: unknown) => items }, nativeTheme: new EventEmitter(),
    screen: Object.assign(new EventEmitter(), { getPrimaryDisplay: () => ({ scaleFactor: 1 }) }),
    Tray: class extends EventEmitter {
      constructor(...args: unknown[]) { super(); mock.create(...args); }
      setImage = mock.draw; popUpContextMenu = mock.popup; setToolTip = mock.tip;
      destroyed = false;
      destroy() { this.destroyed = true; }
      isDestroyed() { return this.destroyed; }
    },
  };
});

/** 合成无正文、无真实路径的活动摘要。 */
function row(n: number, state: TrayTask["state"]): TrayTask {
  return { tab: "t" + n, turn: n, at: n, provider: "codex", name: "private", project: "demo", session: String(n),
    running: state === "running" || state === "notice", unread: Number(state === "completed"), state };
}
const history: HistorySummary[] = Array.from({ length: 18 }, (_, i) => ({ providerId: "codex", id: String(i), title: "same", filePath: "item" + i, date: 99 - i }));
const host = { icon: "test", profile: "example", locale: "en", open: vi.fn(), quit: vi.fn(), toggle: vi.fn(), command: vi.fn(),
  focus: vi.fn(), error: vi.fn(), history: vi.fn(() => history), titles: async () => (item: HistorySummary) => item.title };
let tray: ReturnType<typeof createTray>;
beforeEach(() => { vi.useFakeTimers(); tray = createTray(host); tray.historyScope(() => true); });
afterEach(() => { tray.destroy(true); recordingTray.current = undefined; vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); });
/** 只模拟系统右键事件。 */
function menu() {
  (recordingTray.icon as unknown as EventEmitter).emit("right-click");
  return mock.popup.mock.calls.at(-1)![0] as any[];
}

it("E01 E02 E03 E05 E09 E14 关窗三档与更新分离", () => {
  expect(traySettings({}).closeAction).toBe("ask");
  expect(traySettings({ trayEnabled: false, closeAction: "hide" }).closeAction).toBe("ask");
  for (const phase of ["idle", "recording", "paused", "starting", "saving"] as const) {
    expect(closePlan("close", "ask", 0, phase)).toBe(["recording", "paused"].includes(phase) ? "confirm" : "quit");
    expect(closePlan("close", "ask", 1, phase)).toBe("confirm");
    expect(closePlan("close", "hide", 2, phase)).toBe("hide");
    expect(closePlan("close", "quit", 0, phase)).toBe("quit");
    expect(closePlan("quit", "hide", 1, phase)).toBe("confirm");
    expect(closePlan("update", "hide", 1, phase)).toBe("quit");
  }
});
it("E06 S06 创建失败不能隐藏，重新创建只有一个图标", () => {
  mock.create.mockImplementationOnce(() => { throw Error(); });
  tray.configure(traySettings({}));
  expect(tray.available()).toBe(false);
  expect(host.error).toHaveBeenCalledOnce();
  tray.configure(traySettings({})); tray.configure(traySettings({}));
  expect(mock.create).toHaveBeenCalledTimes(2);
  recordingTray.icon!.destroy();
  expect(tray.available()).toBe(false);
});
it.each([true, false])("R03 R04 只有真实发布结果才能放行 %s", async published => {
  const stop = vi.fn(), save = recordingSave(stop);
  const first = save.save(), second = save.save();
  expect(first).toBe(second);
  expect(stop).toHaveBeenCalledOnce();
  const quit = vi.fn();
  void first.then(ok => { if (ok) quit(); });
  await Promise.resolve(); expect(quit).not.toHaveBeenCalled();
  save.finish(published); await first;
  expect(quit).toHaveBeenCalledTimes(Number(published));
});
it("M02 M07 H04 无 GUID，右键不读索引，语言和开关立即更新", async () => {
  const keys = { insert: "Ctrl+F5", pin: "Alt+F6", restore: "Ctrl+3", feedback: null };
  tray.configure(traySettings({}), keys);
  expect(mock.create.mock.calls[0]).toHaveLength(1);
  const idle = menu();
  expect(idle.flatMap((item, i) => item.type === "separator" ? [i] : [])).toEqual([2, 6, 9]);
  const first = idle.filter(i => i.label);
  expect(first.some(i => i.type === "checkbox")).toBe(false);
  expect(first.slice(2, 5).map(i => [i.accelerator, i.registerAccelerator])).toEqual([[keys.insert, false], [keys.pin, false], [keys.restore, false]]);
  expect(first.map(i => i.label)).toEqual(["Open CodexFlow", "Recent sessions", "Screenshot", "Pin image", "Restore last closed pin", "Disable shortcuts", "Settings", "Quit CodexFlow"]);
  expect(first[1].submenu).toHaveLength(1);
  host.history.mockReturnValueOnce(history.slice(0, 2));
  await vi.advanceTimersByTimeAsync(120);
  expect(host.history).toHaveBeenCalledOnce();
  tray.locale("zh"); tray.configure(traySettings({ shortcutsDisabled: true }), keys);
  const second = menu().filter(i => i.label);
  expect(second[5].label).toBe("恢复快捷键");
  expect(second.some(i => i.accelerator || i.type === "checkbox")).toBe(false);
  second[5].click(); expect(host.toggle).toHaveBeenCalledOnce();
  expect(second[1].submenu.at(-1).label).toBe("打开历史中心…");
  expect(host.history).toHaveBeenCalledOnce();
  host.history.mockReturnValueOnce([]);
  const deleted = second[1].submenu[0];
  deleted.click(); expect(host.error).toHaveBeenCalledOnce();
  expect(menu().filter(i => i.label)[1].submenu).toHaveLength(second[1].submenu.length - 1);
  expect(host.command).not.toHaveBeenCalled();
});
it("M03 M06 I05 H01 排序、计数、去重和跨窗口校验", () => {
  const data = [row(0, "failed"), row(1, "question"), row(2, "approval"), ...[3,4,5,6].map(n => row(n, "notice")), row(7, "running"), ...[8,9,10].map(n => row(n, "completed"))];
  const values = [...readTasks([...data, data[2], row(99, "running"), {}], tab => tab !== "t99").values()];
  expect(taskCounts(values)).toEqual({ errorCount: 1, runningCount: 5, completedCount: 3 });
  expect(taskGroups(values).pending.map(t => t.turn)).toEqual([2,1,3,4,5,6,0]);
  tray.configure(traySettings({})); tray.tasks(values);
  const items = menu();
  expect(items.find(i => i.label === "More pending (2)").submenu).toHaveLength(2);
  expect(items.find(i => i.label === "Running (1)").submenu).toHaveLength(1);
  expect(mock.tip.mock.calls.at(-1)![0]).not.toContain("private");
  expect(recentSessions([...history, ...history], values, i => i.title).slice(0, 5).map(t => t.id)).toEqual(["11","12","13","14","15"]);
});
it("A01 A02 A03 旋转、短闪、静态与销毁", () => {
  const draw = vi.fn(), player = iconPlayer(draw);
  player.update("running", true);
  vi.advanceTimersByTime(4000); expect(draw).toHaveBeenCalledTimes(17);
  player.update("attention", true);
  vi.advanceTimersByTime(2500); player.update("attention", true, true);
  vi.advanceTimersByTime(500); expect(vi.getTimerCount()).toBe(0);
  expect(draw).toHaveBeenLastCalledWith("attention", 0);
  player.update("attention", false); player.update("attention", true); expect(vi.getTimerCount()).toBe(0);
  player.update("running", true); player.update("recording", true); expect(vi.getTimerCount()).toBe(0);
  player.update("running", true); player.update("running", false); expect(vi.getTimerCount()).toBe(0);
  player.update("running", true); player.stop(); expect(vi.getTimerCount()).toBe(0);
});
it.each(["codex", "claude", "gemini", "antigravity", "grok"])("W01–W05 %s 普通提醒查看清除，阻塞不随查看清除", provider => {
  const notice = taskStep(row(1, "running"), "notice", 1, 2)!;
  expect(taskStep(notice, "notice", 1, 3)).toBe(notice);
  for (const event of ["view", "boundary"] as const) expect(taskStep(notice, event, 1, 4)?.state).toBe("running");
  if (provider !== "codex") return;
  const q = taskStep(notice, "question", 1, 5)!;
  const a = taskStep(q, "approval", 1, 6)!;
  for (const value of [a, q]) {
    expect(taskStep(value, "view", 1, 7)?.state).toBe(value.state);
    for (const event of ["resumed", "boundary"] as const) expect(taskStep(value, event, 1, 7)?.state).toBe("running");
  }
});
it("S07 S10 按实例核对路径和参数，搬迁保留禁用，权限错误不覆盖", async () => {
  const sync = loginItems("x", true, async () => false);
  mock.read.mockReturnValue({ launchItems: [] });
  expect(await loginItems("x", false)(true)).toBe("loginOff");
  expect(app.setLoginItemSettings).not.toHaveBeenCalled();
  await sync(true);
  const entry = mock.write.mock.calls[0][0];
  expect(entry).toMatchObject({ name: "CodexFlow-x", enabled: false, args: ["--profile", "x", "--login-start"] });
  mock.read.mockReturnValue({ launchItems: [{ ...entry, scope: "user" }] });
  expect(await sync()).toBe("loginDisabled");
  mock.read.mockReturnValue({ launchItems: [{ ...entry, args: [], scope: "user" }] });
  expect(await sync()).toBe("loginOff");
  expect(await loginItems("x", true, async () => { throw Error(); })(true)).toBe("loginUnknown");
  expect(mock.write).toHaveBeenCalledOnce();
});

it("A03 E06 R02 图标失效时移交录屏，重建后同状态恢复播放", async () => {
  tray.configure(traySettings({})); tray.motion(false); tray.tasks([row(1, "running")]);
  const refresh = vi.fn();
  recordingTray.current = { phase: () => "starting", seconds: () => 0, menu: () => [], save: async () => true, refresh };
  recordingTray.icon!.destroy();
  await vi.advanceTimersByTimeAsync(300);
  expect(refresh).toHaveBeenCalled(); expect(host.error).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  tray.configure(traySettings({})); mock.draw.mockClear();
  await vi.advanceTimersByTimeAsync(500); expect(mock.draw).toHaveBeenCalledTimes(2);
});
it("H04 旧标题加载晚到不能覆盖改名", async () => {
  let finish!: (title: (item: HistorySummary) => string) => void;
  vi.spyOn(host, "titles").mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(() => "new");
  tray.configure(traySettings({})); await vi.advanceTimersByTimeAsync(120);
  tray.refreshRecent(); await vi.advanceTimersByTimeAsync(120);
  finish(() => "old"); await Promise.resolve();
  expect(menu().find(i => i.label === "Recent sessions").submenu[0].label).toContain("new");
});
it("S07 S10 旧路径未替换或批准项拒绝读取时，回读保持未知", async () => {
  const sync = loginItems("x", true, async () => { throw Error(); });
  mock.read.mockReturnValue({ launchItems: [] });
  expect(await sync(true)).toBe("loginUnknown"); expect(await sync()).toBe("loginUnknown");
  mock.read.mockReturnValue({ launchItems: [{ name: "CodexFlow-x", enabled: false, path: "old", scope: "user", args: ["--profile", "x", "--login-start"] }] });
  expect(await sync(true, "old")).toBe("loginUnknown");
  expect(mock.write).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
});

it("M03 K79 暂停、续计、重置时复用秒表时间，冲突项不显示为可用按键", () => {
  vi.setSystemTime(100001);
  tray.configure(traySettings({}), { ...DEFAULT_CAPTURE.shortcuts, insert: "F8" });
  const t = row(1, "running");
  for (const [pausedAt, pausedMs, expected] of [[70001, 10000, "1:00"], [undefined, 30000, "1:10"], [undefined, 100000, "0:00"]] as const) {
    tray.tasks([{ ...t, pausedAt, pausedMs }]);
    expect(menu().find(i => i.label === "Running (1)").submenu[0].label).toContain(expected);
  }
  tray.conflicts(["F8"]);
  expect(menu().find(i => i.label === "Screenshot").accelerator).toBeUndefined();
  expect(menu().find(i => i.label?.includes("F8")).enabled).toBe(false);
  tray.configure(traySettings({ shortcutsDisabled: true }));
  expect(menu().some(i => i.label?.includes("F8"))).toBe(false);
});
it("A01–A03 录屏暂停覆盖待处理，静态和系统偏好变化立即停止换帧", async () => {
  tray.configure(traySettings({})); tray.motion(false); tray.tasks([row(1, "running"), row(2, "approval")]);
  await vi.advanceTimersByTimeAsync(150); expect(vi.getTimerCount()).toBe(1);
  for (const phase of ["recording", "paused"] as const) {
    recordingTray.current = { phase: () => phase, seconds: () => 1, menu: () => [], save: async () => true, refresh: vi.fn() };
    recordingTray.changed!(); expect(vi.getTimerCount()).toBe(0);
    const mixed = menu();
    expect(mixed[1].label).toBe("Recent sessions");
    expect(mixed.flatMap((item, i) => item.type === "separator" ? [i] : [])).toEqual([2, 4, 7, 9, 13, 16]);
  }
  recordingTray.current = undefined; recordingTray.changed!();
  await vi.advanceTimersByTimeAsync(3000); expect(vi.getTimerCount()).toBe(0);
  tray.tasks([row(1, "running")]); await vi.advanceTimersByTimeAsync(150);
  expect(vi.getTimerCount()).toBe(1); tray.motion(true); expect(vi.getTimerCount()).toBe(0);
  tray.motion(false); expect(vi.getTimerCount()).toBe(1);
  tray.tasks([row(2, "completed")]); await vi.advanceTimersByTimeAsync(150);
  expect(vi.getTimerCount()).toBe(0); expect(menu().some(i => i.label?.startsWith("Running"))).toBe(false);
});

it("S10 一次读取失败后重新查询能恢复真实状态", async () => {
  const approved = vi.fn(async () => true).mockRejectedValueOnce(Error());
  const sync = loginItems("sample", true, approved);
  mock.read.mockReturnValue({ launchItems: [] });
  expect(await sync(true)).toBe("loginUnknown"); expect(await sync()).toBe("loginOff");
  mock.read.mockImplementationOnce(() => { throw Error(); });
  expect(await sync()).toBe("loginUnknown"); expect(await sync()).toBe("loginOff");
});
it("M07 原生词表中英文键和占位符一致", () => {
  const en = trayLabels("en"), zh = trayLabels("zh");
  expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort());
  for (const key of Object.keys(en)) {
    expect(en[key]).toBeTruthy(); expect(zh[key]).toBeTruthy();
    expect(zh[key].match(/[{][^}]+[}]/g)?.sort()).toEqual(en[key].match(/[{][^}]+[}]/g)?.sort());
  }
});

it("A02 换帧只替换已合成的图标，切主题不续闪", async () => {
  tray.configure(traySettings({})); tray.motion(false); tray.tasks([row(1, "running")]);
  await vi.advanceTimersByTimeAsync(200);
  const load = vi.spyOn(nativeImage, "createFromPath"), paint = vi.spyOn(nativeImage, "createFromBitmap"), build = vi.spyOn(Menu, "buildFromTemplate");
  mock.draw.mockClear(); await vi.advanceTimersByTimeAsync(4000);
  expect(mock.draw).toHaveBeenCalledTimes(16);
  for (const spy of [load, paint, build]) expect(spy).not.toHaveBeenCalled();
  tray.tasks([row(1, "notice")]); await vi.advanceTimersByTimeAsync(2000);
  menu(); nativeTheme.emit("updated"); tray.tasks([row(1, "notice")]);
  await vi.advanceTimersByTimeAsync(1000); expect(vi.getTimerCount()).toBe(0);
});

it("K79 两个窗口保存不同按键时保留双方修改", () => {
  const draft = mergeCapture({}, { shortcuts: { insert: "F8" } });
  const current = mergeCapture(DEFAULT_CAPTURE, { shortcuts: { pin: "F9" } });
  expect(mergeCapture(current, draft).shortcuts).toMatchObject({ insert: "F8", pin: "F9" });
});
it("A01 只在右下角合成红点、橙点及十六帧不同的圆弧", () => {
  const make = vi.spyOn(nativeImage, "createFromBitmap");
  iconFrames(nativeImage.createFromPath("test"), false, 1);
  const pixels = make.mock.calls.map(([b]) => b);
  const center = (12 * 16 + 12) * 4;
  expect([...pixels[0].subarray(center, center + 4)]).toEqual([48, 48, 235, 255]);
  expect([...pixels[1].subarray(center, center + 4)]).toEqual([0, 137, 255, 255]);
  expect(new Set(pixels.slice(3).map(b => b.toString("hex"))).size).toBe(16);
  for (const b of pixels) for (let y = 0; y < 16; y++) {
    const offset = 64 * y;
    expect(b.subarray(offset, offset + (y < 8 ? 64 : 32)).some(Boolean)).toBe(false);
  }
});

it("H01 切换可见范围撤下旧记录，过期菜单不激活标签，筛选后补位", async () => {
  tray.configure(traySettings({}));
  await vi.advanceTimersByTimeAsync(120);
  const recent = () => menu().find(item => item.label === "Recent sessions").submenu;
  const old = recent()[0];
  tray.tasks([row(0, "idle")]);
  tray.historyScope(item => Number(item.id) >= 11);
  expect(recent()).toHaveLength(1);
  old.click();
  expect(host.focus).not.toHaveBeenCalled();
  expect(host.command).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(120);
  recent()[4].click();
  expect(host.command).toHaveBeenCalledWith({ action: "history", item: history[15] });
});
