import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, it, vi } from "vitest";

const compiled = ts.transpileModule(readFileSync("electron/desktop-preload.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

/** 独立运行预加载脚本，模拟桌面已采集、窗口仍在跨屏调整的时序。 */
function capture(height: number) {
  const window = Object.assign(new EventTarget(), { innerWidth: 1600, innerHeight: height, devicePixelRatio: 1.5 });
  const ipcRenderer = Object.assign(new EventEmitter(),{invoke:vi.fn()});
  const bridge: Record<string, { init(): Promise<unknown>; onScrollShortcut(callback:(action:string)=>void):()=>void;
    savePng(encode:()=>Promise<Uint8Array>):Promise<boolean>;
    i18n: { onLocaleChanged(callback: (data: { locale: string }) => void): () => void } }> = {};
  runInNewContext(compiled, {
    process: { argv: [], platform: "win32" }, exports: {}, window, setTimeout, clearTimeout,
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (name: string, api: typeof bridge[string]) => { bridge[name] = api; } } }),
  });
  ipcRenderer.emit("desktop:start", {}, { area: { w: 2400, h: 1800 }, pixels: new Uint8Array(1) });
  return { window, ready: bridge.desktopCapture.init(), ipcRenderer, api:bridge.desktopCapture, i18n:bridge.host.i18n };
}

it("长图先弹出保存框，取消后不送迟到的数据，编码失败也会结束等待", async () => {
  const {api,ipcRenderer} = capture(1200);
  const invoke=ipcRenderer.invoke;
  let finish!: (bytes:Uint8Array) => void;
  invoke.mockResolvedValueOnce(false);
  const saved=api.savePng(()=>new Promise(resolve=>{finish=resolve;}));
  expect(invoke).toHaveBeenCalledWith("desktop.action","savePng");
  expect(await saved).toBe(false);
  finish(new Uint8Array(10));
  await new Promise(resolve=>setImmediate(resolve));
  expect(invoke).toHaveBeenCalledOnce();
  for (const bytes of [new Uint8Array(5),undefined]) {
    let confirm!: (ok:boolean) => void;
    invoke.mockImplementationOnce(()=>new Promise(resolve=>{confirm=resolve;}))
      .mockImplementationOnce(async ()=>confirm(!!bytes));
    expect(await api.savePng(async ()=>{ if (!bytes) throw Error("encode"); return bytes; })).toBe(!!bytes);
    expect(invoke).toHaveBeenLastCalledWith("desktop.action","png",bytes);
  }
});

it("预热的截图窗口只接收语言值，卸载后停止跟随主窗口", async () => {
  const { ready, ipcRenderer, i18n } = capture(1200);
  await ready;
  const listener = vi.fn();
  const release = i18n.onLocaleChanged(listener);
  ipcRenderer.emit("i18n:localeChanged", { sender: {} }, { locale: "zh", extra: 1 });
  release();
  ipcRenderer.emit("i18n:localeChanged", {}, { locale: "en" });
  expect(listener.mock.calls).toEqual([[{ locale: "zh" }]]);
  expect(ipcRenderer.listenerCount("i18n:localeChanged")).toBe(0);
});

it("长截图失焦后只转发操作名，退出时解除监听", async () => {
  const { ready, ipcRenderer, api } = capture(1200);
  await ready;
  const listener = vi.fn();
  const release = api.onScrollShortcut(listener);
  ipcRenderer.emit("desktop:scroll",{sender:{}},"pin");
  release();
  ipcRenderer.emit("desktop:scroll",{},"save");
  expect(listener.mock.calls).toEqual([["pin"]]);
  expect(ipcRenderer.listenerCount("desktop:scroll")).toBe(0);
});

it("上下屏首帧等窗口铺满才交给编辑器，中间尺寸不能提前固定选区", async () => {
  const { window, ready } = capture(800);
  const drawn = vi.fn();
  const result = ready.then(drawn);
  await new Promise(resolve => setImmediate(resolve));
  window.innerHeight = 1000;
  window.dispatchEvent(new Event("resize"));
  await new Promise(resolve => setImmediate(resolve));
  expect(drawn).not.toHaveBeenCalled();
  window.innerHeight = 1200;
  window.dispatchEvent(new Event("resize"));
  await result;
  expect(drawn).toHaveBeenCalledOnce();
});

it("预热窗口只差取整误差时无需等待尺寸事件", async () => {
  const { window, ready } = capture(1199);
  const subscribe = vi.spyOn(window, "addEventListener");
  await expect(ready).resolves.toBeDefined();
  expect(subscribe).not.toHaveBeenCalled();
});

it("窗口一直未铺满时限时结束，避免显示半屏或遗留监听", async () => {
  vi.useFakeTimers();
  try {
    const { window, ready } = capture(800);
    const remove = vi.spyOn(window, "removeEventListener");
    const failure = expect(ready).rejects.toThrow("layout");
    await vi.advanceTimersByTimeAsync(1000);
    await failure;
    expect(remove).toHaveBeenCalledWith("resize", expect.any(Function));
  } finally {
    vi.useRealTimers();
  }
});
