// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_CAPTURE } from "../../../../electron/captureSettings";
import { useScreenshot } from "./entry";
import Session from "./session";
import { messageDialogs } from "@/lib/message-dialog";

vi.mock("i18next", () => ({ t: (key: string) => key }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it.each(["F6", "F7", "F8", "F9"])("K44 %s 禁用不吞键，恢复可用，鼠标不受影响", async code => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onShortcut = vi.fn(), onTrayCommand = vi.fn(), pin = vi.fn(), restorePin = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("host", { app: { onTrayCommand }, capture: { bind: vi.fn(), onShortcutConflict: vi.fn(), onShortcut, pin, restorePin, desktop: vi.fn() } });
  const root = createRoot(document.createElement("div"));
  const settings = { ...DEFAULT_CAPTURE, shortcuts: { insert: "F6", feedback: "F7", restore: "F8", pin: "F9" } };
  /** 挂载真实的前台监听。 */
  function Entry({ disabled }: { disabled: boolean }) {
    useScreenshot(settings, () => undefined, () => {}, disabled);
    return null;
  }
  const press = () => window.dispatchEvent(new KeyboardEvent("keydown", { key: code, code, cancelable: true }));
  try {
    await act(async () => root.render(<Entry disabled={false}/>));
    const delayed = onShortcut.mock.calls[0][0];
    await act(async () => root.render(<Entry disabled/>));
    expect(press()).toBe(true);
    delayed("pin");
    expect(pin).not.toHaveBeenCalled();
    await act(async () => onTrayCommand.mock.calls[0][0]({ action: "pin" }));
    expect(pin).toHaveBeenCalledOnce();
    await act(async () => root.render(<Entry disabled={false}/>));
    await act(async () => { expect(press()).toBe(false); });
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("无图片时失败提示到时释放截图入口，不抢焦点，待插入图片保留重试", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const host = document.createElement("div"), root = createRoot(host);
  const dismiss = vi.fn(), close = vi.fn();
  try {
    for (const pending of [false, true]) {
      const request = { mode:"input" as const, focus:null, waitForMenu:false,
        desktop: async () => pending ? { png:new Uint8Array([1]), pin:false } : undefined };
      await act(async () => root.render(<Session key={String(pending)} request={request} settings={DEFAULT_CAPTURE}
        current={() => undefined} onPin={vi.fn()} close={close} dismiss={dismiss}/>));
      expect(host.textContent).toContain("retry");
      await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
      expect(dismiss).toHaveBeenCalledTimes(pending ? 0 : 1);
      expect(close).not.toHaveBeenCalled();
      dismiss.mockClear();
    }
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("主窗口独立显示录制时间、恢复浮条、暂停、继续和停止，结束时移除", async () => {
  const recording = vi.fn(), onRecording = vi.fn(), dispose = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const notices = [{ title: "已恢复", message: "video.mp4" }, { title: "空间不足", message: "part.mp4" }];
  vi.stubGlobal("host", { capture: { recording, onRecording: onRecording.mockReturnValue(dispose), takeRecoveryNotices: async () => notices, bind: vi.fn(), onShortcut: vi.fn(), onShortcutConflict: vi.fn() } });
  const host = document.createElement("div"), root = createRoot(host);
  /** 使用应用实际挂载的截图入口。 */
  function Main() {
    return useScreenshot(DEFAULT_CAPTURE, () => undefined, () => {}).overlay;
  }
  try {
    await act(async () => root.render(<Main/>));
    for (const notice of notices) {
      const current = messageDialogs.current();
      expect(current).toEqual(notice);
      messageDialogs.finish(current!, true, []);
    }
    expect(messageDialogs.current()).toBeUndefined();
    const change = onRecording.mock.calls[0][0];
    await act(async () => change({ seconds: 65, keys: [], paused: false }));
    expect(host.textContent).toContain("01:05");
    host.querySelectorAll("button").forEach(button => button.click());
    expect(recording.mock.calls).toEqual([["restore"], ["pause"], ["stop"]]);
    await act(async () => change({ seconds: 66, keys: [], paused: true }));
    expect(host.textContent).toContain("rec.resume");
    await act(async () => change(null));
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(dispose).toHaveBeenCalledOnce();
});

it("弹窗前本地和全局截图键都立即取帧且不碰草稿，反馈和重复按键不读取桌面", async () => {
  const desktop = vi.fn().mockResolvedValue(null), onShortcut = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { capture: { bind: vi.fn(), onShortcutConflict: vi.fn(), onShortcut, desktop } });
  const host = document.createElement("div");
  const root = createRoot(host);
  const settings = { ...DEFAULT_CAPTURE, shortcuts: { insert: "F8", pin: null, feedback: "F9", record: "F7" } };
  const target = vi.fn();
  /** 只挂载入口，故意让截图编辑器保持未加载。 */
  function Main() {
    useScreenshot(settings, target, () => {});
    return null;
  }
  /** 模拟用户自行设置的快捷键。 */
  function press(code: string, repeat = false) {
    window.dispatchEvent(new KeyboardEvent("keydown", { code, key: code, repeat, cancelable: true }));
  }
  const modal = document.createElement("dialog");
  const visibility = vi.spyOn(document, "visibilityState", "get");
  try {
    await act(async () => root.render(<Main/>));
    modal.open = true;
    document.body.append(modal);
    press("F9");
    press("F8", true);
    expect(desktop).not.toHaveBeenCalled();
    await act(async () => press("F8"));
    expect(desktop).toHaveBeenCalledWith(expect.objectContaining({ copyOnly: true }));
    expect(modal.open).toBe(true);
    modal.remove();
    const error = document.createElement("div");
    error.dataset.cfDialogContent = "true";
    document.body.append(error);
    await act(async () => root.render(<Main key="dialog"/>));
    await act(async () => onShortcut.mock.calls.at(-1)![0]("input"));
    error.remove();
    expect(target).not.toHaveBeenCalled();
    expect(desktop).toHaveBeenCalledTimes(2);
    desktop.mockClear();
    visibility.mockReturnValue("hidden");
    await act(async () => root.render(<Main key="background"/>));
    await act(async () => onShortcut.mock.calls.at(-1)![0]("input"));
    expect(desktop).toHaveBeenCalledOnce();
    visibility.mockReturnValue("visible");
    desktop.mockClear();
    await act(async () => root.render(<Main key="local"/>));
    await act(async () => {
      press("F8");
      expect(desktop).toHaveBeenCalledWith(expect.objectContaining({ copyOnly: true, settings }));
    });
    await act(async () => root.render(<Main key="feedback"/>));
    await act(async () => press("F9"));
    expect(desktop).toHaveBeenCalledOnce();
    modal.remove();
    await act(async () => root.render(<Main key="record"/>));
    await act(async () => press("F7"));
    expect(desktop).toHaveBeenLastCalledWith(expect.objectContaining({ record: true }));
    await act(async () => root.render(<Main key="global-record"/>));
    await act(async () => onShortcut.mock.calls.at(-1)![0]("record"));
    expect(desktop).toHaveBeenCalledTimes(3);
    expect(desktop).toHaveBeenLastCalledWith(expect.objectContaining({ record: true }));
  } finally {
    visibility.mockRestore();
    modal.remove();
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("录制期间忽略排队的全局按键，后台占用提示随注册结果更新", async () => {
  const onShortcut = vi.fn(), onShortcutConflict = vi.fn(), unsubscribe = vi.fn();
  const desktop = vi.fn(), pin = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { capture: { onRecording: vi.fn(), bind: vi.fn(), onShortcutConflict: onShortcutConflict.mockReturnValue(unsubscribe), onShortcut, desktop, pin } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  /** 将录制框和冲突提示挂在同一个页面中。 */
  function Main() {
    const { overlay } = useScreenshot(DEFAULT_CAPTURE, () => undefined, () => {});
    return <><button data-cf-shortcut-recorder="insert"/>{overlay}</>;
  }
  try {
    await act(async () => root.render(<Main/>));
    host.querySelector("button")!.focus();
    onShortcut.mock.calls[0][0]("input");
    onShortcut.mock.calls[0][0]("pin");
    expect(desktop).not.toHaveBeenCalled();
    expect(pin).not.toHaveBeenCalled();
    await act(async () => onShortcutConflict.mock.calls[0][0](["F8"]));
    expect(host.textContent).toContain("reserved F8");
    await act(async () => onShortcutConflict.mock.calls[0][0]([]));
    expect(host.textContent).toBe("");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("恢复贴图快捷键和右键菜单不读取剪贴板，清除记录仅打开设置", async () => {
  const settings={...DEFAULT_CAPTURE,shortcuts:{...DEFAULT_CAPTURE.shortcuts,restore:"Ctrl+3"}};
  const onShortcut=vi.fn(),restorePin=vi.fn().mockResolvedValue({ok:true}),pin=vi.fn(),open=vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  vi.stubGlobal("host",{capture:{onRecording:vi.fn(),bind:vi.fn(),onShortcutConflict:vi.fn(),onShortcut,throughPins:vi.fn().mockResolvedValue(0),restorePin,pin}});
  const host=document.createElement("div"), root=createRoot(host);
  /** 挂载主窗口截图入口。 */
  function Main() {
    const {overlay,setMenu}=useScreenshot(settings,()=>undefined,open);
    return <><button onClick={()=>setMenu({x:0,y:400})}/>{overlay}</>;
  }
  /** 每次从菜单选择操作，避免上次关闭的菜单影响测试。 */
  async function select(label:string) {
    await act(async()=>host.querySelector("button")!.click());
    const button=Array.from(document.querySelectorAll<HTMLButtonElement>('[data-cf-capture-menu] button')).find(b=>b.textContent?.startsWith(label));
    await act(async()=>button!.click());
  }
  try {
    await act(async()=>root.render(<Main/>));
    await act(async()=>{window.dispatchEvent(new KeyboardEvent("keydown",{code:"Digit3",key:"3",ctrlKey:true}));});
    await act(async()=>onShortcut.mock.calls[0][0]("restore"));
    await select("capture:restorePin");
    await select("capture:clearRecords");
    expect(restorePin).toHaveBeenCalledTimes(3);
    expect(pin).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith("records");
  } finally { act(()=>root.unmount());vi.unstubAllGlobals(); }
});

it("只有贴图穿透时才提供恢复入口，点击恢复后重新打开菜单不再显示", async () => {
  const throughPins = vi.fn().mockResolvedValueOnce(2).mockResolvedValue(0);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { capture: { onRecording: vi.fn(), bind: vi.fn(), onShortcutConflict: vi.fn(), onShortcut: vi.fn(), throughPins } });
  const host = document.createElement("div");
  const root = createRoot(host);
  /** 模拟主窗口打开截图菜单。 */
  function Main() {
    const { overlay, setMenu } = useScreenshot(DEFAULT_CAPTURE, () => undefined, () => {});
    return <><button onClick={() => setMenu({x:10,y:400})}/>{overlay}</>;
  }
  try {
    await act(async () => root.render(<Main/>));
    await act(async () => host.querySelector("button")!.click());
    const restore = [...document.querySelectorAll("button")].find(b => b.textContent === "capture:restoreMouse (2)");
    expect(restore).toBeDefined();
    await act(async () => restore!.click());
    expect(throughPins).toHaveBeenLastCalledWith(true);
    await act(async () => host.querySelector("button")!.click());
    expect(document.querySelector("[data-cf-capture-menu]")!.textContent).not.toContain("capture:restoreMouse");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
