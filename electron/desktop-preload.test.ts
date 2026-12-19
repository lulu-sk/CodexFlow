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
  const ipcRenderer = new EventEmitter();
  const bridge: Record<string, { init(): Promise<unknown> }> = {};
  runInNewContext(compiled, {
    process: { argv: [], platform: "win32" }, exports: {}, window, setTimeout, clearTimeout,
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld: (name: string, api: typeof bridge[string]) => { bridge[name] = api; } } }),
  });
  ipcRenderer.emit("desktop:start", {}, { area: { w: 2400, h: 1800 }, pixels: new Uint8Array(1) });
  return { window, ready: bridge.desktopCapture.init() };
}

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
