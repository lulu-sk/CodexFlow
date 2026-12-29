// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

const createTerminalAdapterMock = vi.hoisted(() => vi.fn());

vi.mock("@/adapters/TerminalAdapter", () => ({
  createTerminalAdapter: createTerminalAdapterMock,
}));

import TerminalManager from "./TerminalManager";

describe("TerminalManager（PTY 尾部回放）", () => {
  afterEach(() => {
    try { vi.useRealTimers(); } catch {}
    try { createTerminalAdapterMock.mockReset(); } catch {}
  });

  /**
   * 创建最小可用的终端适配器 stub，便于断言 backlog 写入次数。
   */
  function createAdapterStub() {
    return {
      mount: vi.fn(() => ({ cols: 80, rows: 24 })),
      write: vi.fn(),
      paste: vi.fn(),
      onData: vi.fn((_input: (data: string) => void) => () => {}),
      resize: vi.fn(() => ({ cols: 80, rows: 24 })),
      getScrollSnapshot: vi.fn(() => null),
      restoreScrollSnapshot: vi.fn(),
      readCursorTextSnapshot: vi.fn(() => null),
      focus: vi.fn(),
      blur: vi.fn(),
      setAppearance: vi.fn(),
      dispose: vi.fn(),
    };
  }

  /** 模拟独立的快照订阅，其返回值只取消当前视图的输出。 */
  function createHostPtyStub() {
    const unsubscribe = vi.fn();
    return {
      onData: vi.fn((_ptyId: string, _handle: (text: string, snapshot?: boolean) => void, _includeBacklog?: boolean) => unsubscribe),
      unsubscribe, write: vi.fn(), ready: vi.fn(), resize: vi.fn(), close: vi.fn(), pause: vi.fn(), resume: vi.fn(),
    };
  }

  it("提前挂载和重复绑定共用一次快照订阅，恢复后可直接输入", () => {
    const adapter = createAdapterStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const host = createHostPtyStub();
    const manager = new TerminalManager(() => "pty-a", host, {});
    manager.ensurePersistentContainer("tab-a");
    manager.setPty("tab-a", "pty-a");
    expect(host.onData).toHaveBeenCalledTimes(1);
    expect(host.onData).toHaveBeenCalledWith("pty-a", expect.any(Function), true);
    const [, output] = host.onData.mock.calls[0];
    output("快照", true);
    output("实时");
    expect(adapter.write.mock.calls).toEqual([["快照", true], ["实时"]]);
    expect(host.ready).toHaveBeenCalledTimes(1);
    manager.disposeTab("tab-a", false);
    expect(host.unsubscribe).toHaveBeenCalledTimes(1);
    expect(host.close).not.toHaveBeenCalled();
    manager.setPty("tab-a", "pty-a");
    expect(host.onData).toHaveBeenCalledTimes(2);
    const [input] = adapter.onData.mock.lastCall!;
    input("中文");
    expect(host.write).toHaveBeenCalledWith("pty-a", "中文");
    manager.disposeAll(false);
  });

  it("只改字号时同步当前终端行列，新标签继承字号", () => {
    vi.useFakeTimers();
    const adapter = createAdapterStub();
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValueOnce(adapter).mockImplementation(createAdapterStub);
    const manager = new TerminalManager(tab => tab === "tab-a" ? "pty-a" : undefined, host, {});
    try {
      manager.setPty("tab-a", "pty-a");
      adapter.resize.mockReturnValue({ cols: 60, rows: 18 });
      manager.setAppearance({ fontSize: 18 });
      expect(adapter.setAppearance).toHaveBeenLastCalledWith(expect.objectContaining({ fontSize: 18 }));
      vi.runOnlyPendingTimers();
      expect(host.resize).toHaveBeenLastCalledWith("pty-a", 60, 18);
      manager.ensurePersistentContainer("tab-b");
      expect(createTerminalAdapterMock.mock.lastCall![0].appearance.fontSize).toBe(18);
    } finally { manager.disposeAll(false); }
  });

  it("进程退出后改字号只在可见时重排本地输出，不再通知 PTY", () => {
    vi.useFakeTimers();
    const adapter = { ...createAdapterStub(), measureResize: vi.fn(() => ({ cols: 80, rows: 24 })), resizeTo: vi.fn() };
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    let ptyId: string | undefined = "pty-a";
    const manager = new TerminalManager(() => ptyId, host, {});
    const el = document.body.appendChild(document.createElement("div"));
    el.getBoundingClientRect = () => new DOMRect(0, 0, 800, 480);
    try {
      (manager as any).hostElByTab["tab-a"] = el;
      manager.setPty("tab-a", ptyId);
      expect(adapter.resize).not.toHaveBeenCalled();
      expect(adapter.resizeTo).toHaveBeenCalledOnce();
      ptyId = undefined;
      host.resize.mockClear();
      manager.setAppearance({ fontSize: 18 });
      expect(adapter.resize).toHaveBeenCalledOnce();
      el.style.display = "none";
      manager.setAppearance({ fontSize: 20 });
      expect(adapter.resize).toHaveBeenCalledOnce();
      el.style.display = "block";
      manager.onTabActivated("tab-a");
      expect(adapter.resize).toHaveBeenCalledTimes(2);
      expect(host.resize).not.toHaveBeenCalled();
    } finally {
      manager.disposeAll(false);
      el.remove();
    }
  });

  it("首次绑定和切换主题时都应同步当前终端前景色与背景色", () => {
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-a": "pty-a" };
    const tm = new TerminalManager(
      (tabId) => ptyByTab[tabId],
      hostPty as any,
      { theme: "dracula" },
    );

    tm.setPty("tab-a", "pty-a");
    expect(hostPty.ready).toHaveBeenLastCalledWith("pty-a", {
      foreground: "#F8F8F2",
      background: "#282A36",
    });

    hostPty.ready.mockClear();
    tm.setAppearance({ theme: "catppuccin-latte" });
    expect(hostPty.ready).toHaveBeenCalledTimes(1);
    expect(hostPty.ready).toHaveBeenCalledWith("pty-a", {
      foreground: "#4C4F69",
      background: "#EFF1F5",
    });

    tm.disposeAll(false);
  });

  it("首次绑定应先发送 resize 暂停与尺寸，再通知主进程 ready", () => {
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const tm = new TerminalManager(
      () => "pty-a",
      hostPty as any,
      {},
    );

    tm.setPty("tab-a", "pty-a");

    expect(hostPty.pause).toHaveBeenCalledWith("pty-a");
    expect(hostPty.resize).toHaveBeenCalledWith("pty-a", 80, 24);
    expect(hostPty.pause.mock.invocationCallOrder[0]).toBeLessThan(
      hostPty.ready.mock.invocationCallOrder[0],
    );
    expect(hostPty.resize.mock.invocationCallOrder[0]).toBeLessThan(
      hostPty.ready.mock.invocationCallOrder[0],
    );

    tm.disposeAll(false);
  });

  it("停帧时初始尺寸仍先下发，后续调整取消旧恢复并且只放行一次", () => {
    vi.useFakeTimers();
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    createTerminalAdapterMock.mockImplementation(createAdapterStub);
    const host = createHostPtyStub();
    const manager = new TerminalManager(() => "pty-a", host, {});
    try {
      manager.setPty("tab", "pty-a");
      expect(host.resize).toHaveBeenCalledWith("pty-a", 80, 24);
      expect(host.resume).not.toHaveBeenCalled();
      vi.advanceTimersByTime(12);
      (manager as any).sendPtyResizeNow("tab", "pty-a", { cols: 90, rows: 25 }, "test", 2);
      vi.advanceTimersByTime(20);
      expect(host.resume).not.toHaveBeenCalled();
      vi.advanceTimersByTime(30);
      expect(host.resume.mock.calls).toEqual([["pty-a"]]);
      manager.disposeTab("tab", false);
      vi.advanceTimersByTime(60);
      expect(host.pause).toHaveBeenCalledTimes(1);
      expect(host.resume).toHaveBeenCalledTimes(1);
    } finally {
      manager.disposeAll(false);
      frame.mockRestore();
    }
  });

  it("换绑先注销旧视图，旧终端保持运行", () => {
    createTerminalAdapterMock.mockImplementation(createAdapterStub);
    const host = createHostPtyStub();
    const manager = new TerminalManager(() => "new", host, {});
    manager.setPty("tab", "old");
    manager.setPty("tab", "new");
    expect(host.unsubscribe).toHaveBeenCalledTimes(1);
    expect(host.onData.mock.lastCall?.[0]).toBe("new");
    expect(host.close).not.toHaveBeenCalled();
    manager.disposeAll(false);
  });
});
