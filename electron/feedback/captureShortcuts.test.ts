import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, globalShortcut } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFeatureFlags } from "../featureFlags";
import { pinOwner } from "../desktop";
import { registerCaptureShortcuts } from "./captureShortcuts";

vi.mock("electron", () => ({
  app: new EventEmitter(), BrowserWindow: { getFocusedWindow: vi.fn() },
  globalShortcut: { register: vi.fn(), unregister: vi.fn() },
}));
vi.mock("../desktop", () => ({ isPin: (sender: unknown) => sender === pin.webContents, pinOwner: vi.fn(), isEditor: () => false }));
vi.mock("../featureFlags", () => ({ getBaseUserDataDir: () => dir, getFeatureFlags: vi.fn() }));

let dir: string;
const send = vi.fn();
const main = { isDestroyed: () => false, isFocused: () => BrowserWindow.getFocusedWindow() === main,
  webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false, send }) } as unknown as BrowserWindow;
const pin = { webContents: {} } as BrowserWindow;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "capture-keys-"));
  vi.mocked(getFeatureFlags).mockReturnValue({ multiInstanceEnabled: true });
  vi.mocked(globalShortcut.register).mockReturnValue(true);
  vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue(null);
});
afterEach(() => {
  app.emit("will-quit");
  app.removeAllListeners();
  main.webContents.removeAllListeners();
  vi.useRealTimers();
  vi.resetAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** 模拟两个可全局注册的键和一个仅页面内使用的反馈键。 */
function setup(standalone = vi.fn()) {
  return registerCaptureShortcuts(win => win === main, () => ({ insert: "F8", pin: "F9", feedback: "F10" }), standalone);
}

it("I02 K80 禁用后迟到事件、重试和贴图聚焦都不抢占，恢复仅绑定新配置", async () => {
  let disabled = false, insert = "F8";
  const bind = registerCaptureShortcuts(w => w === main, () => ({ insert, pin: null, feedback: null }), vi.fn(), () => disabled);
  focus(main);
  await blur();
  const fire = vi.mocked(globalShortcut.register).mock.calls[0][1];
  disabled = true;
  bind(main);
  expect(globalShortcut.unregister).toHaveBeenCalledWith("F8");
  const file = join(dir, readdirSync(dir)[0]);
  writeFileSync(file, "other");
  vi.mocked(pinOwner).mockReturnValue(main);
  focus(main); focus(pin); await blur();
  main.webContents.emit("unresponsive");
  send.mockClear(); fire();
  expect(send).not.toHaveBeenCalled();
  expect(globalShortcut.register).toHaveBeenCalledOnce();
  expect((await import("node:fs")).readFileSync(file, "utf8")).toBe("other");
  insert = "F7";
  disabled = false;
  focus(main); await blur();
  expect(globalShortcut.register).toHaveBeenLastCalledWith("F7", expect.any(Function));
});

it("后台只注册开始录屏键，暂停和停止留给录制会话", async () => {
  registerCaptureShortcuts(win => win === main, () => ({insert:null, pin:null, feedback:null, record:"F7", pause:"F8", stop:"F9"}), vi.fn());
  focus(main);
  await blur();
  const calls = vi.mocked(globalShortcut.register).mock.calls;
  expect(calls.map(([key]) => key)).toEqual(["F7"]);
  calls[0][1]();
  expect(send).toHaveBeenCalledWith("capture:shortcut", "record");
});

/** 模拟主窗口或贴图获得输入焦点。 */
function focus(win: BrowserWindow) {
  vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue(win);
  app.emit("browser-window-focus", {}, win);
}

/** 等待主进程检查这次失焦是否真的切向其他应用。 */
async function blur() {
  vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValue(null);
  app.emit("browser-window-blur", {}, main);
  await new Promise<void>(resolve => setImmediate(resolve));
}

it("后台启动和无主贴图不抢归属，切换实例后即使文件通知还未到也不派发旧按键", async () => {
  const bind = setup();
  bind(main);
  focus(pin);
  expect(globalShortcut.register).not.toHaveBeenCalled();
  focus(main);
  await blur();
  const calls = vi.mocked(globalShortcut.register).mock.calls;
  expect(calls.map(([key]) => key)).toEqual(["F9", "F8"]);
  calls[0][1]();
  expect(send).toHaveBeenCalledWith("capture:shortcut", "pin");
  send.mockClear();
  writeFileSync(join(dir, readdirSync(dir)[0]), "other");
  calls[1][1]();
  expect(send).not.toHaveBeenCalled();
  expect(globalShortcut.unregister).toHaveBeenCalledTimes(2);
  bind(main);
  expect(calls).toHaveLength(2);
});

it("恢复贴图键只由最近聚焦实例派发，切到贴图时仍可连续恢复",async () => {
  registerCaptureShortcuts(win => win === main, () => ({insert:null,pin:null,feedback:null,restore:"Ctrl+3"}),vi.fn());
  focus(main);
  focus(pin);
  const calls = vi.mocked(globalShortcut.register).mock.calls;
  expect(calls[0][0]).toBe("Ctrl+3");
  expect(send).toHaveBeenCalledWith("capture:conflict",[]);
  send.mockClear();
  calls[0][1]();
  expect(send).toHaveBeenCalledWith("capture:shortcut","restore");
  writeFileSync(join(dir,readdirSync(dir)[0]),"other");
  calls[0][1]();
  expect(send).toHaveBeenCalledOnce();
});

it("其他实例取得归属后，点击原实例贴图可重新接管恢复键",async () => {
  registerCaptureShortcuts(win => win === main, () => ({insert:null,pin:null,feedback:null,restore:"Ctrl+3"}),vi.fn());
  focus(main);
  await blur();
  writeFileSync(join(dir,"capture-shortcut-owner"),"other");
  const register=vi.mocked(globalShortcut.register);
  register.mock.calls[0][1]();
  expect(send).not.toHaveBeenCalledWith("capture:shortcut","restore");
  vi.mocked(pinOwner).mockReturnValue(main);
  focus(pin);
  expect(pinOwner).toHaveBeenCalledWith(pin.webContents);
  expect(register).toHaveBeenCalledTimes(2);
  register.mock.calls[1][1]();
  expect(send).toHaveBeenCalledWith("capture:shortcut","restore");
});

it("其他实例聚焦时主动释放，重新聚焦后能接替残留归属", async () => {
  setup();
  focus(main);
  await blur();
  writeFileSync(join(dir, readdirSync(dir)[0]), "other");
  await vi.waitFor(() => expect(globalShortcut.unregister).toHaveBeenCalledTimes(2));
  focus(main);
  expect(globalShortcut.register).toHaveBeenCalledTimes(2);
  await blur();
  vi.mocked(globalShortcut.register).mock.calls.at(-1)![1]();
  expect(send).toHaveBeenCalledWith("capture:shortcut", "input");
});

it("快速切窗时只重试占用的键，接管成功不报冲突，持续占用才提示", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  setup();
  focus(main);
  vi.mocked(globalShortcut.register).mockReturnValueOnce(true).mockReturnValueOnce(false);
  await blur();
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(vi.mocked(globalShortcut.register).mock.calls.map(([key]) => key)).toEqual(["F9", "F8", "F8"]);
  expect(send).toHaveBeenCalledWith("capture:conflict", []);
  focus(main);
  vi.mocked(globalShortcut.register).mockImplementation(key => key !== "F9");
  await blur();
  vi.advanceTimersByTime(500);
  expect(send).toHaveBeenLastCalledWith("capture:conflict", ["F9"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("回到前台录制时停止重试，归属路径失效时不注册全局按键", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  setup();
  focus(main);
  vi.mocked(globalShortcut.register).mockReturnValue(false);
  await blur();
  focus(main);
  vi.advanceTimersByTime(500);
  expect(send).not.toHaveBeenCalled();
  rmSync(dir, { recursive: true });
  focus(main);
  await blur();
  expect(globalShortcut.register).toHaveBeenCalledTimes(2);
});

it.each(["responsive", "did-finish-load"])("主界面无响应时前后台都能独立截图，%s 后交还快捷键", async event => {
  const standalone = vi.fn();
  const bind = setup(standalone);
  focus(main);
  bind(main);
  bind(main);
  expect(main.webContents.listenerCount("unresponsive")).toBe(1);
  const register = vi.mocked(globalShortcut.register);
  register.mockClear();
  main.webContents.emit("unresponsive");
  expect(register.mock.calls.map(([key]) => key)).toEqual(["F8"]);
  const trigger = register.mock.calls[0][1];
  trigger();
  expect(standalone).toHaveBeenCalledWith(main);
  main.webContents.emit(event);
  trigger();
  expect(standalone).toHaveBeenCalledOnce();
  await blur();
  main.webContents.emit("unresponsive");
  register.mock.calls.at(-1)![1]();
  expect(standalone).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalledWith("capture:shortcut", "input");
  main.webContents.emit(event);
  register.mock.calls.at(-1)![1]();
  expect(send).toHaveBeenCalledWith("capture:shortcut", "input");
});

it("单实例保持前台检测后释放、后台注册，不创建共享文件", async () => {
  vi.mocked(getFeatureFlags).mockReturnValue({ multiInstanceEnabled: false });
  const bind = setup();
  focus(main);
  bind(main);
  expect(globalShortcut.unregister).toHaveBeenCalledTimes(2);
  await blur();
  expect(globalShortcut.register).toHaveBeenCalledTimes(4);
  expect(readdirSync(dir)).toEqual([]);
});

it("I02 K80 禁用打断冲突重试，分离窗聚焦不再认领", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let disabled = false;
  const other = { ...main, isFocused: () => true, webContents: new EventEmitter() } as unknown as BrowserWindow;
  vi.mocked(globalShortcut.register).mockReturnValue(false);
  const bind = registerCaptureShortcuts(w => w === main || w === other, () => ({ insert: "F8", pin: null, feedback: null }), vi.fn(), () => disabled);
  focus(main); await blur(); expect(vi.getTimerCount()).toBeGreaterThan(0);
  disabled = true; bind(main); focus(other); bind(other);
  await vi.advanceTimersByTimeAsync(500);
  expect(globalShortcut.register).toHaveBeenCalledOnce(); expect(vi.getTimerCount()).toBe(0);
});
