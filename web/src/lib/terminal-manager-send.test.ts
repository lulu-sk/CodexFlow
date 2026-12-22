// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BRACKETED_PASTE_START,
  BRACKETED_PASTE_END,
  GEMINI_PASTE_ENTER_DELAY_MS,
  TerminalPasteError,
  getPasteSubmitMinWaitMs,
} from "./terminal-send";

const createTerminalAdapterMock = vi.hoisted(() => vi.fn());

vi.mock("@/adapters/TerminalAdapter", () => ({
  createTerminalAdapter: createTerminalAdapterMock,
}));

import TerminalManager from "./TerminalManager";

describe("TerminalManager（长文本发送策略）", () => {
  afterEach(() => {
    try { vi.useRealTimers(); } catch {}
    try { createTerminalAdapterMock.mockReset(); } catch {}
    try { delete (window as any).host; } catch {}
  });

  /**
   * 中文说明：创建带事件分发能力的 hostPty stub，便于模拟 PTY 输出回显。
   */
  const createHostPtyStub = () => {
    const dataHandlersById = new Map<string, Set<(data: string) => void>>();
    const write = vi.fn();
    return {
      write,
      resize: vi.fn(),
      close: vi.fn(),
      onData: (id: string, handler: (data: string) => void) => {
        let handlers = dataHandlersById.get(id);
        if (!handlers) {
          handlers = new Set();
          dataHandlersById.set(id, handlers);
        }
        handlers.add(handler);
        return () => {
          const current = dataHandlersById.get(id);
          if (!current) return;
          current.delete(handler);
          if (current.size === 0) dataHandlersById.delete(id);
        };
      },
      emitData: (id: string, data: string) => {
        const handlers = dataHandlersById.get(id);
        if (!handlers) return;
        [...handlers].forEach((handler) => handler(data));
      },
    };
  };

  /**
   * 中文说明：创建最小可用的终端适配器 stub，避免单测依赖真实 xterm。
   */
  const createAdapterStub = () => {
    return {
      mount: vi.fn(() => ({ cols: 80, rows: 24 })),
      write: vi.fn(),
      paste: vi.fn(),
      onData: vi.fn(() => () => {}),
      resize: vi.fn(() => ({ cols: 80, rows: 24 })),
      getScrollSnapshot: vi.fn(() => null),
      restoreScrollSnapshot: vi.fn(),
      readCursorTextSnapshot: vi.fn(() => null),
      focus: vi.fn(),
      blur: vi.fn(),
      setAppearance: vi.fn(),
      dispose: vi.fn(),
    };
  };

  it("自动命令只订阅用户输入，忽略鼠标移动，结束时注销", () => {
    const tm = new TerminalManager(() => "pty", createHostPtyStub() as any, {});
    const adapter: any = createAdapterStub();
    const off = vi.fn();
    const interrupt = vi.fn();
    adapter.onData.mockReturnValue(off);
    createTerminalAdapterMock.mockReturnValue(adapter);
    expect(tm.watchTerminalInput("missing", interrupt)).toBeUndefined();
    tm.ensurePersistentContainer("tab");
    const stop = tm.watchTerminalInput("tab", interrupt);
    const input = adapter.onData.mock.lastCall[0];
    expect(adapter.onData).toHaveBeenLastCalledWith(input, true);
    input("\x1b[<35;1;12M");
    expect(interrupt).not.toHaveBeenCalled();
    input("a");
    input("\x1b[200~draft\x1b[201~");
    expect(interrupt).toHaveBeenCalledTimes(2);
    stop?.();
    expect(off).toHaveBeenCalledOnce();
  });

  it("终端不存在时应明确返回未安排发送", async () => {
    const hostPty = createHostPtyStub();
    const tm = new TerminalManager(() => undefined, hostPty as any, {});
    expect(await tm.sendTextAndEnter("tab-missing", "continue", { providerId: "codex" })).toBe(false);
    expect(hostPty.write).not.toHaveBeenCalled();
  });

  it.each(["pwsh", "windows", "cmd"] as const)("Codex %s 大文本通过原生整段粘贴，完整占位符稳定后只提交一次", async (terminalMode) => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const sequence = "\x1b[<2;1;22M\x1b[<2;1;22m";
    adapter.readNativePasteSequence = vi.fn(() => sequence);
    let screen = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ text: screen }));
    const hostPty = { ...createHostPtyStub(), beginNativePaste: vi.fn().mockResolvedValue({ ok: true, token: "lease-example" }), finishNativePaste: vi.fn().mockResolvedValue({ ok: true }) };
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "pty-native", hostPty as any, {});
    tm.ensurePersistentContainer("tab-native");
    tm.setPty("tab-native", "pty-native");
    const text = "日志😀\r\n\r\n  尾行\t".repeat(15000);
    const pending = tm.sendTextAndEnter("tab-native", `${text}\r\n`, { providerId: "codex", terminalMode });
    await vi.advanceTimersByTimeAsync(80);
    expect(hostPty.write.mock.calls).toEqual([["pty-native", sequence]]);
    expect(hostPty.beginNativePaste).toHaveBeenCalledWith("pty-native", text);
    screen = "› [Pasted Content 1000 chars]";
    await vi.advanceTimersByTimeAsync(400);
    expect(hostPty.write).toHaveBeenCalledTimes(1);
    screen = `› [Pasted Content ${Array.from(text.replace(/\r\n?/g, "\n")).length} chars]`;
    await vi.advanceTimersByTimeAsync(240);
    expect(await pending).toBe(true);
    expect(hostPty.write.mock.calls).toEqual([["pty-native", sequence], ["pty-native", "\r"]]);
    expect(hostPty.finishNativePaste).toHaveBeenCalledWith("pty-native", "lease-example");
    expect(adapter.paste).not.toHaveBeenCalled();
    tm.disposeAll(false);
  });

  it("原生仅写入保留末尾换行且不提交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    adapter.readNativePasteSequence = vi.fn(() => "native-right-click");
    let screen = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ text: screen }));
    const hostPty = { ...createHostPtyStub(), beginNativePaste: vi.fn().mockResolvedValue({ ok: true, token: "lease-example" }), finishNativePaste: vi.fn().mockResolvedValue({ ok: true }) };
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "pty-native", hostPty as any, {});
    tm.ensurePersistentContainer("tab-native");
    const text = `${"正文\n".repeat(3000)}\n`;
    const pending = tm.sendText("tab-native", text, { providerId: "codex", terminalMode: "pwsh" });
    await vi.advanceTimersByTimeAsync(40);
    screen = `› [Pasted Content ${Array.from(text).length} chars]`;
    await vi.advanceTimersByTimeAsync(240);
    await pending;
    expect(hostPty.beginNativePaste).toHaveBeenCalledWith("pty-native", text);
    expect(hostPty.write).toHaveBeenCalledTimes(1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-native", "\r");
    tm.disposeAll(false);
  });

  it("原生粘贴超时释放剪贴板，禁止兜底回车或逐键重发", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    adapter.readNativePasteSequence = vi.fn(() => "native-right-click");
    const hostPty = { ...createHostPtyStub(), beginNativePaste: vi.fn().mockResolvedValue({ ok: true, token: "lease-example" }), finishNativePaste: vi.fn().mockResolvedValue({ ok: true }) };
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "pty-native", hostPty as any, {});
    tm.ensurePersistentContainer("tab-native");
    const pending = expect(tm.sendTextAndEnter("tab-native", "日志".repeat(100000), { providerId: "codex", terminalMode: "pwsh" })).rejects.toBeInstanceOf(TerminalPasteError);
    await vi.advanceTimersByTimeAsync(4500);
    await pending;
    expect(hostPty.finishNativePaste).toHaveBeenCalledTimes(1);
    expect(hostPty.write.mock.calls).toEqual([["pty-native", "native-right-click"]]);
    tm.disposeAll(false);
  });

  it("大文本缺少原生入口时直接失败，禁止退回旧发送", async () => {
    const hostPty = createHostPtyStub();
    const tm = new TerminalManager(() => "pty-native", hostPty as any, {});
    await expect(tm.sendTextAndEnter("tab-native", "日志".repeat(100000), { providerId: "codex", terminalMode: "pwsh" })).rejects.toBeInstanceOf(TerminalPasteError);
    expect(hostPty.write).not.toHaveBeenCalled();
    const missingTerminal = new TerminalManager(() => undefined, hostPty as any, {});
    await expect(missingTerminal.sendText("tab-native", "日志".repeat(100000), { providerId: "codex", terminalMode: "pwsh" })).rejects.toBeInstanceOf(TerminalPasteError);
  });

  it.each(["preflight", "clipboard-changed", "terminal-changed"])("原生粘贴遇到 %s 时不向旧终端补发回车", async (failure) => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    adapter.readNativePasteSequence = vi.fn(() => {
      if (failure === "preflight") throw new Error("snapshot unavailable");
      return "native-right-click";
    });
    let screen = "";
    let ptyId = "pty-native";
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ text: screen }));
    const hostPty = { ...createHostPtyStub(), beginNativePaste: vi.fn().mockResolvedValue({ ok: true, token: "lease-example" }), finishNativePaste: vi.fn().mockResolvedValue({ ok: failure !== "clipboard-changed" }) };
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => ptyId, hostPty as any, {});
    tm.ensurePersistentContainer("tab-native");
    const text = "日志".repeat(10000);
    const pending = expect(tm.sendTextAndEnter("tab-native", text, { providerId: "codex", terminalMode: "pwsh" })).rejects.toBeInstanceOf(TerminalPasteError);
    await vi.advanceTimersByTimeAsync(40);
    screen = `› [Pasted Content ${text.length} chars]`;
    if (failure === "terminal-changed") ptyId = "pty-replacement";
    await vi.advanceTimersByTimeAsync(240);
    await pending;
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-native", "\r");
    if (failure === "preflight") expect(hostPty.beginNativePaste).not.toHaveBeenCalled();
    else expect(hostPty.finishNativePaste).toHaveBeenCalledTimes(1);
    tm.disposeAll(false);
  });

  it("Gemini 会等待 PTY 回显静默后，再延迟发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-gemini": "pty-gemini" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini");
    tm.setPty("tab-gemini", "pty-gemini");

    await tm.sendTextAndEnter("tab-gemini", "第一行\n第二行", { providerId: "gemini" });

    expect(adapter.paste).toHaveBeenCalledWith("第一行\n第二行");
    expect(hostPty.write).not.toHaveBeenCalledWith(
      "pty-gemini",
      `${BRACKETED_PASTE_START}第一行\n第二行${BRACKETED_PASTE_END}`,
    );

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "gemini", textLength: "第一行\n第二行".length });

    hostPty.emitData("pty-gemini", "第一行");
    vi.advanceTimersByTime(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    hostPty.emitData("pty-gemini", "第二行");
    vi.advanceTimersByTime(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 63);
    if (remainMinWaitMs > 0) {
      vi.advanceTimersByTime(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");
    }

    vi.advanceTimersByTime(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini", "\r");

    tm.disposeAll(false);
  });

  it("Antigravity 会复用 Gemini 类回显等待与延迟回车策略", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-antigravity": "pty-antigravity" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-antigravity");
    tm.setPty("tab-antigravity", "pty-antigravity");

    const text = "第一行\n第二行";
    await tm.sendTextAndEnter("tab-antigravity", text, { providerId: "antigravity" });

    expect(adapter.paste).toHaveBeenCalledWith(text);
    expect(hostPty.write).not.toHaveBeenCalledWith(
      "pty-antigravity",
      `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}`,
    );

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "antigravity", textLength: text.length });

    hostPty.emitData("pty-antigravity", "第一行");
    vi.advanceTimersByTime(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");

    hostPty.emitData("pty-antigravity", "第二行");
    vi.advanceTimersByTime(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 62);
    if (remainMinWaitMs > 0) {
      vi.advanceTimersByTime(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");
    }

    vi.advanceTimersByTime(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-antigravity", "\r");

    tm.disposeAll(false);
  });

  it("Gemini 在 Windows/Pwsh 下会优先走 Ctrl+G 外部编辑器桥接后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const readStatus = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: { state: "pending", requestId: "req-win-1" } })
      .mockResolvedValue({ ok: true, status: { state: "done", requestId: "req-win-1" } });
    const writeSource = vi.fn().mockResolvedValue({
      ok: true,
      requestId: "req-win-1",
      sourcePath: "C:\\temp\\source.txt",
      statusPath: "C:\\temp\\status.json",
    });
    (window as any).host = {
      utils: {
        writeGeminiWindowsEditorSource: writeSource,
        readGeminiWindowsEditorStatus: readStatus,
      },
    };

    const ptyByTab: Record<string, string> = { "tab-gemini-win": "pty-gemini-win" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-win");
    tm.setPty("tab-gemini-win", "pty-gemini-win");

    const text = `${"超长文本".repeat(800)}最后尾巴`;
    await tm.sendTextAndEnter("tab-gemini-win", text, {
      providerId: "gemini",
      terminalMode: "pwsh" as any,
      geminiWindowsEditorReady: true,
    });

    await Promise.resolve();

    expect(writeSource).toHaveBeenCalledWith({ tabId: "tab-gemini-win", content: text });
    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-win", "\x07");
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-win", "\r");

    await vi.advanceTimersByTimeAsync(40);
    expect(readStatus).toHaveBeenCalledWith({ tabId: "tab-gemini-win" });
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-win", "\r");

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-win", "\r");

    tm.disposeAll(false);
  });

  it("Gemini 在 WSL 超长文本命中阈值时会优先走 Ctrl+G 外部编辑器桥接后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const readStatus = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: { state: "pending", requestId: "req-wsl-1" } })
      .mockResolvedValue({ ok: true, status: { state: "done", requestId: "req-wsl-1" } });
    const writeSource = vi.fn().mockResolvedValue({
      ok: true,
      requestId: "req-wsl-1",
      sourcePath: "\\\\wsl.localhost\\Ubuntu-24.04\\home\\example\\.codexflow\\source.txt",
      statusPath: "\\\\wsl.localhost\\Ubuntu-24.04\\home\\example\\.codexflow\\status.json",
    });
    (window as any).host = {
      utils: {
        writeGeminiWslEditorSource: writeSource,
        readGeminiWslEditorStatus: readStatus,
      },
    };

    const ptyByTab: Record<string, string> = { "tab-gemini-wsl": "pty-gemini-wsl" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-wsl");
    tm.setPty("tab-gemini-wsl", "pty-gemini-wsl");

    const text = `${"超长文本".repeat(3000)}最后尾巴`;
    await tm.sendTextAndEnter("tab-gemini-wsl", text, {
      providerId: "gemini",
      terminalMode: "wsl" as any,
      distro: "Ubuntu-24.04",
      geminiWslEditorReady: true,
    });

    await Promise.resolve();

    expect(writeSource).toHaveBeenCalledWith({
      tabId: "tab-gemini-wsl",
      distro: "Ubuntu-24.04",
      content: text,
    });
    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-wsl", "\x07");
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-wsl", "\r");

    await vi.advanceTimersByTimeAsync(40);
    expect(readStatus).toHaveBeenCalledWith({ tabId: "tab-gemini-wsl", distro: "Ubuntu-24.04" });
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-wsl", "\r");

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-wsl", "\r");

    tm.disposeAll(false);
  });

  it("Gemini 在 WSL 短文本下即使桥接已准备也仍保持原 paste 策略", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const writeSource = vi.fn();
    const readStatus = vi.fn();
    (window as any).host = {
      utils: {
        writeGeminiWslEditorSource: writeSource,
        readGeminiWslEditorStatus: readStatus,
      },
    };

    const ptyByTab: Record<string, string> = { "tab-gemini-wsl-short": "pty-gemini-wsl-short" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-wsl-short");
    tm.setPty("tab-gemini-wsl-short", "pty-gemini-wsl-short");

    await tm.sendTextAndEnter("tab-gemini-wsl-short", "短文本", {
      providerId: "gemini",
      terminalMode: "wsl" as any,
      distro: "Ubuntu-24.04",
      geminiWslEditorReady: true,
    });

    expect(writeSource).not.toHaveBeenCalled();
    expect(readStatus).not.toHaveBeenCalled();
    expect(adapter.paste).toHaveBeenCalledWith("短文本");

    tm.disposeAll(false);
  });

  it("Gemini 旧版本策略会只发送 Ctrl+X 打开外部编辑器", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const readStatus = vi.fn()
      .mockResolvedValueOnce({ ok: true, status: { state: "pending", requestId: "req-old-1" } })
      .mockResolvedValue({ ok: true, status: { state: "done", requestId: "req-old-1" } });
    const writeSource = vi.fn().mockResolvedValue({
      ok: true,
      requestId: "req-old-1",
      sourcePath: "C:\\temp\\source.txt",
      statusPath: "C:\\temp\\status.json",
    });
    (window as any).host = {
      utils: {
        writeGeminiWindowsEditorSource: writeSource,
        readGeminiWindowsEditorStatus: readStatus,
      },
    };

    const ptyByTab: Record<string, string> = { "tab-gemini-old": "pty-gemini-old" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-old");
    tm.setPty("tab-gemini-old", "pty-gemini-old");

    let finishVersion!: (value: "ctrlX") => void;
    const shortcut = new Promise<"ctrlX">((resolve) => { finishVersion = resolve; });

    await tm.sendTextAndEnter("tab-gemini-old", `${"旧版".repeat(800)}尾巴`, {
      providerId: "gemini",
      terminalMode: "pwsh" as any,
      geminiWindowsEditorReady: true,
      geminiExternalEditorShortcut: () => shortcut,
    });

    expect(hostPty.write).not.toHaveBeenCalled();
    finishVersion("ctrlX");
    await vi.advanceTimersByTimeAsync(0);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-old", "\x18");
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-old", "\x07");

    await vi.advanceTimersByTimeAsync(40 + GEMINI_PASTE_ENTER_DELAY_MS);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-old", "\r");

    tm.disposeAll(false);
  });

  it("Gemini 版本未知时 Ctrl+G 超时后会回退 Ctrl+X", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const readStatus = vi.fn().mockImplementation(() => {
      const usedCtrlX = hostPty.write.mock.calls.some((call) => call[0] === "pty-gemini-auto" && call[1] === "\x18");
      return Promise.resolve({ ok: true, status: { state: usedCtrlX ? "done" : "pending", requestId: "req-auto-1" } });
    });
    const writeSource = vi.fn().mockResolvedValue({
      ok: true,
      requestId: "req-auto-1",
      sourcePath: "C:\\temp\\source.txt",
      statusPath: "C:\\temp\\status.json",
    });
    (window as any).host = {
      utils: {
        writeGeminiWindowsEditorSource: writeSource,
        readGeminiWindowsEditorStatus: readStatus,
      },
    };

    const ptyByTab: Record<string, string> = { "tab-gemini-auto": "pty-gemini-auto" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-auto");
    tm.setPty("tab-gemini-auto", "pty-gemini-auto");

    await tm.sendTextAndEnter("tab-gemini-auto", `${"未知版本".repeat(800)}尾巴`, {
      providerId: "gemini",
      terminalMode: "pwsh" as any,
      geminiWindowsEditorReady: true,
      geminiExternalEditorShortcut: "auto",
    });

    await Promise.resolve();
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-auto", "\x07");
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-auto", "\x18");

    await vi.advanceTimersByTimeAsync(3040);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-auto", "\x18");

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-auto", "\r");

    tm.disposeAll(false);
  });

  it("Gemini 超长文本会以单次连续 paste 会话灌入，并且只会在正文结束后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-gemini-huge": "pty-gemini-huge" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-huge");
    tm.setPty("tab-gemini-huge", "pty-gemini-huge");

    const text = `${"超长文本".repeat(3500)}最后尾巴1234567890`;
    await tm.sendTextAndEnter("tab-gemini-huge", text, {
      providerId: "gemini",
      terminalMode: "pwsh" as any,
    });

    const getPayloadWrites = () =>
      hostPty.write.mock.calls
        .filter((call) => call[0] === "pty-gemini-huge" && call[1] !== "\r")
        .map((call) => String(call[1]));

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-huge", "\r");

    vi.advanceTimersByTime(200);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-huge", "\r");
    expect(getPayloadWrites().filter((value: string) => value === BRACKETED_PASTE_START)).toHaveLength(1);
    expect(getPayloadWrites().filter((value: string) => value === BRACKETED_PASTE_END)).toHaveLength(0);

    vi.runAllTimers();

    const payloadWrites = getPayloadWrites();
    const startIndex = payloadWrites.indexOf(BRACKETED_PASTE_START);
    const endIndex = payloadWrites.lastIndexOf(BRACKETED_PASTE_END);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_START)).toHaveLength(1);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_END)).toHaveLength(1);
    expect(startIndex).toBe(0);
    expect(endIndex).toBe(payloadWrites.length - 1);
    expect(payloadWrites.slice(startIndex + 1, endIndex).join("")).toBe(text);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-huge", "\r");

    tm.disposeAll(false);
  });

  it("Antigravity 超长 write_only 文本会复用 Gemini 类分块 bracketed paste", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-antigravity-huge-write": "pty-antigravity-huge-write" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-antigravity-huge-write");
    tm.setPty("tab-antigravity-huge-write", "pty-antigravity-huge-write");

    const text = `${"超长文本".repeat(3500)}最后尾巴1234567890`;
    await tm.sendText("tab-antigravity-huge-write", text, {
      providerId: "antigravity",
      terminalMode: "pwsh" as any,
    });

    const getPayloadWrites = () =>
      hostPty.write.mock.calls
        .filter((call) => call[0] === "pty-antigravity-huge-write" && call[1] !== "\r")
        .map((call) => String(call[1]));

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(getPayloadWrites().filter((value: string) => value === BRACKETED_PASTE_START)).toHaveLength(1);
    expect(getPayloadWrites().filter((value: string) => value === BRACKETED_PASTE_END)).toHaveLength(0);

    vi.runAllTimers();

    const payloadWrites = getPayloadWrites();
    const startIndex = payloadWrites.indexOf(BRACKETED_PASTE_START);
    const endIndex = payloadWrites.lastIndexOf(BRACKETED_PASTE_END);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_START)).toHaveLength(1);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_END)).toHaveLength(1);
    expect(startIndex).toBe(0);
    expect(endIndex).toBe(payloadWrites.length - 1);
    expect(payloadWrites.slice(startIndex + 1, endIndex).join("")).toBe(text);

    tm.disposeAll(false);
  });

  it("screen-ack 提前命中时，也会等到允许提交且过了最小等待后才发送 Enter", () => {
    vi.useFakeTimers();
    const hostPty = createHostPtyStub();
    const tm = new TerminalManager(() => "pty-screen-ack-gated", hostPty as any, {});

    let allowScreenAckFinish = false;
    const triggerSend = vi.fn();
    const snapshot = {
      bufferType: "alternate" as const,
      cursorAbsY: 24,
      startAbsY: 23,
      endAbsY: 24,
      lines: ["最后尾巴"],
      text: "最后尾巴",
    };

    (tm as any).sendTextAndEnterAfterPtyQuiet("pty-screen-ack-gated", "测试正文", {
      allowQuietSubmit: false,
      providerId: "gemini",
      minWaitMs: 250,
      hardTimeoutMs: 2000,
      screenAckProbe: {
        markers: ["最后尾巴"],
        read: () => ({ matchedMarker: "最后尾巴", snapshot }),
        readSnapshot: () => snapshot,
      },
      screenAckCanFinish: () => allowScreenAckFinish,
      strategy: "screen-ack-gated-test",
      terminalMode: "pwsh",
      triggerSend,
    });

    expect(triggerSend).toHaveBeenCalledWith("测试正文");

    vi.advanceTimersByTime(200);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-screen-ack-gated", "\r");

    allowScreenAckFinish = true;

    vi.advanceTimersByTime(39);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-screen-ack-gated", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-screen-ack-gated", "\r");

    vi.advanceTimersByTime(9);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-screen-ack-gated", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-screen-ack-gated", "\r");

    vi.advanceTimersByTime(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-screen-ack-gated", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-screen-ack-gated", "\r");
  });

  it("Codex 在 PowerShell 长多行文本场景下，会通过单次 bracketed paste 发送正文并在最小等待后提交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    let snapshotText = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => {
      if (!snapshotText) return null;
      return {
        bufferType: "alternate",
        cursorAbsY: 22,
        startAbsY: 21,
        endAbsY: 22,
        lines: [snapshotText],
        text: snapshotText,
      };
    });

    const ptyByTab: Record<string, string> = { "tab-codex": "pty-codex" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex");
    tm.setPty("tab-codex", "pty-codex");

    const baseText = [
      "请完成：",
      "1. 检查 Serena、GitNexus、ast-grep 在当前会话是否可用；任一不可用，直接报告并停止。",
      "2. Serena分别检查源仓、当前仓的准备状态；若未完成 onboarding，则完成。若一次只能激活一个项目，请明确说明后续需在两仓间切换。",
      "3. GitNexus检查两仓索引；若缺失或过期，且当前环境可执行 analyze，则先处理；若当前环境不能直接处理，报告“需预处理”并停止。",
      "4. ast-grep确认可直接使用；若仅缺规则配置但不影响基本搜索，标明即可，无需额外初始化。",
      "",
      "最后只输出：三者可用性、源仓准备状态、当前仓准备状态、需预处理项、是否可进入正式任务。",
    ].join("\n");
    const text = Array.from({ length: 4 }, () => baseText).join("\n");
    expect(text.length).toBeGreaterThan(1000);
    await tm.sendTextAndEnter("tab-codex", text, { providerId: "codex", terminalMode: "pwsh" as any });
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex",
      `${BRACKETED_PASTE_START}${text.split("\n").join("\x1b\r")}${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");

    snapshotText = "最后只输出：三者可用性、源仓准备状态、当前仓准备状态、需预处理项、是否可进入正式任务。";
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");

    vi.advanceTimersByTime(40);
    const remainMinWaitMs = Math.max(0, minWaitMs - 80);
    if (remainMinWaitMs > 0) {
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");
      vi.advanceTimersByTime(remainMinWaitMs - 1);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");
      vi.advanceTimersByTime(1);
    }
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex", "\r");

    tm.disposeAll(false);
  });

  it("Codex 在 PowerShell 短单行文本场景下，会在实际回显安静后通过 bracketed paste 提交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-codex-single": "pty-codex-single" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-single");
    tm.setPty("tab-codex-single", "pty-codex-single");

    const text = "单行正文不会拆分";
    await tm.sendTextAndEnter("tab-codex-single", text, { providerId: "codex", terminalMode: "pwsh" as any });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex-single",
      `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-single", "\r");

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });
    hostPty.emitData("pty-codex-single", "输入区已显示正文");
    vi.advanceTimersByTime(minWaitMs - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-single", "\r");
    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-single", "\r");

    tm.disposeAll(false);
  });

  it("Codex 在 PowerShell 短单行文本较晚回显时，会从最后回显重新计算粘贴保护窗口", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-codex-late-echo": "pty-codex-late-echo" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-late-echo");
    tm.setPty("tab-codex-late-echo", "pty-codex-late-echo");

    const text = "这条正文会较晚出现在输入区";
    await tm.sendTextAndEnter("tab-codex-late-echo", text, { providerId: "codex", terminalMode: "pwsh" as any });
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });

    vi.advanceTimersByTime(minWaitMs);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-late-echo", "\r");

    hostPty.emitData("pty-codex-late-echo", "输入区较晚显示正文");
    vi.advanceTimersByTime(139);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-late-echo", "\r");
    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-late-echo", "\r");

    tm.disposeAll(false);
  });

  it("Codex 在 PowerShell 短单行文本无法读取回显时，会在一秒内兜底提交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-codex-fallback": "pty-codex-fallback" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-fallback");
    tm.setPty("tab-codex-fallback", "pty-codex-fallback");

    await tm.sendTextAndEnter("tab-codex-fallback", "回显不可用时也不能等待数秒", {
      providerId: "codex",
      terminalMode: "pwsh" as any,
    });

    vi.advanceTimersByTime(999);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-fallback", "\r");
    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-fallback", "\r");

    tm.disposeAll(false);
  });

  it("Codex 在 PowerShell 短多行文本场景下，会等待局部屏幕 ACK 后再提交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    let snapshotText = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => {
      if (!snapshotText) return null;
      return {
        bufferType: "alternate",
        cursorAbsY: 22,
        startAbsY: 21,
        endAbsY: 22,
        lines: [snapshotText],
        text: snapshotText,
      };
    });

    const ptyByTab: Record<string, string> = { "tab-codex-short-multi": "pty-codex-short-multi" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-short-multi");
    tm.setPty("tab-codex-short-multi", "pty-codex-short-multi");

    const text = "第一行\n第二行用于局部屏幕ACK命中";
    await tm.sendTextAndEnter("tab-codex-short-multi", text, { providerId: "codex", terminalMode: "pwsh" as any });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex-short-multi",
      `${BRACKETED_PASTE_START}第一行\x1b\r第二行用于局部屏幕ACK命中${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });
    vi.advanceTimersByTime(minWaitMs);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");

    snapshotText = "第二行用于局部屏幕ACK命中";
    hostPty.emitData("pty-codex-short-multi", "输入区已显示正文尾部");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");
    vi.advanceTimersByTime(119);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");
    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-short-multi", "\r");

    tm.disposeAll(false);
  });

  it("Codex 在 PowerShell 多行文本的 write_only 场景下，会通过单次 bracketed paste 写入正文", async () => {
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-codex-write": "pty-codex-write" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-write");
    tm.setPty("tab-codex-write", "pty-codex-write");

    const text = "第一行\n第二行\n第三行";
    await tm.sendText("tab-codex-write", text, { providerId: "codex", terminalMode: "pwsh" as any });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex-write",
      `${BRACKETED_PASTE_START}第一行\x1b\r第二行\x1b\r第三行${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-write", "\r");

    tm.disposeAll(false);
  });

  it("Codex 在 PowerShell 单行文本的 write_only 场景下，会通过 bracketed paste 写入正文", async () => {
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-codex-write-single": "pty-codex-write-single" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-write-single");
    tm.setPty("tab-codex-write-single", "pty-codex-write-single");

    const text = "单行正文";
    await tm.sendText("tab-codex-write-single", text, { providerId: "codex", terminalMode: "pwsh" as any });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex-write-single",
      `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-write-single", "\r");

    tm.disposeAll(false);
  });

  it.each(["pwsh", "windows", "cmd"] as const)("Codex %s 在没有终端适配器时，仍保留混合换行且只提交一次", async (terminalMode) => {
    vi.useFakeTimers();
    const hostPty = createHostPtyStub();
    const tm = new TerminalManager(() => "pty-codex-no-adapter", hostPty as any, {});
    const text = "你好\r\n\r\n  牛号\n你好\r尾行\n";

    await tm.sendText("tab-codex-no-adapter", text, { providerId: "codex", terminalMode });
    vi.runAllTimers();
    expect(hostPty.write.mock.calls).toEqual([
      ["pty-codex-no-adapter", `${BRACKETED_PASTE_START}你好\x1b\r\x1b\r  牛号\x1b\r你好\x1b\r尾行\x1b\r${BRACKETED_PASTE_END}`],
    ]);

    hostPty.write.mockClear();
    await tm.sendTextAndEnter("tab-codex-no-adapter", text, { providerId: "codex", terminalMode });
    expect(hostPty.write.mock.calls).toEqual([
      ["pty-codex-no-adapter", `${BRACKETED_PASTE_START}你好\x1b\r\x1b\r  牛号\x1b\r你好\x1b\r尾行${BRACKETED_PASTE_END}`],
    ]);
    hostPty.emitData("pty-codex-no-adapter", "尾行");
    vi.runAllTimers();
    expect(hostPty.write.mock.calls).toHaveLength(2);
    expect(hostPty.write.mock.calls[1]).toEqual(["pty-codex-no-adapter", "\r"]);
    tm.disposeAll(false);
  });

  it("Codex WSL 的两种发送模式继续交给终端组件处理，不注入 Windows 换行编码", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "pty-codex-wsl", hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-wsl");
    tm.setPty("tab-codex-wsl", "pty-codex-wsl");
    const text = "你好\n\n  第二行";
    const options = { providerId: "codex", terminalMode: "wsl" as const };

    await tm.sendText("tab-codex-wsl", text, options);
    await tm.sendTextAndEnter("tab-codex-wsl", text, options);
    expect(adapter.paste.mock.calls).toEqual([[text], [text]]);
    vi.runAllTimers();
    expect(hostPty.write.mock.calls).toEqual([["pty-codex-wsl", "\r"]]);
    tm.disposeAll(false);
  });

  it("Claude 在 PowerShell 超长文本场景下，会等待局部屏幕 ACK 后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    let snapshotText = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => {
      if (!snapshotText) return null;
      return {
        bufferType: "alternate",
        cursorAbsY: 22,
        startAbsY: 21,
        endAbsY: 22,
        lines: [snapshotText],
        text: snapshotText,
      };
    });

    const ptyByTab: Record<string, string> = { "tab-claude-ack": "pty-claude-ack" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-claude-ack");
    tm.setPty("tab-claude-ack", "pty-claude-ack");

    const text = Array.from({ length: 584 }, (_, index) => `第 ${index + 1} 行`).join("\n");
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "claude", terminalMode: "pwsh" as any, textLength: text.length });
    await tm.sendTextAndEnter("tab-claude-ack", text, { providerId: "claude", terminalMode: "pwsh" as any });

    expect(adapter.paste).toHaveBeenCalledWith(text);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    hostPty.emitData("pty-claude-ack", "Claude 仍在处理粘贴内容");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    snapshotText = "[Pasted text #1 +583 lines]";
    hostPty.emitData("pty-claude-ack", "输入区已显示占位符");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    hostPty.emitData("pty-claude-ack", "Claude 继续刷新状态");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      vi.advanceTimersByTime(remainMinWaitMs - 1);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");
      vi.advanceTimersByTime(1);
    }

    expect(hostPty.write).toHaveBeenCalledWith("pty-claude-ack", "\r");

    tm.disposeAll(false);
  });

  it("Gemini 在运行中持续输出时，会等待局部屏幕 ACK 后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    let snapshotText = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => {
      if (!snapshotText) return null;
      return {
        bufferType: "alternate",
        cursorAbsY: 23,
        startAbsY: 22,
        endAbsY: 23,
        lines: [snapshotText],
        text: snapshotText,
      };
    });

    const ptyByTab: Record<string, string> = { "tab-gemini-ack": "pty-gemini-ack" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-ack");
    tm.setPty("tab-gemini-ack", "pty-gemini-ack");

    const text = "1\n2\n3\n4\n5\n6";
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "gemini", textLength: text.length });
    await tm.sendTextAndEnter("tab-gemini-ack", text, { providerId: "gemini" });

    hostPty.emitData("pty-gemini-ack", "模型仍在持续输出");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    snapshotText = "[Pasted Text: 6 lines]";
    hostPty.emitData("pty-gemini-ack", "输出还在继续");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    hostPty.emitData("pty-gemini-ack", "输出继续刷新");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      vi.advanceTimersByTime(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");
    }

    vi.advanceTimersByTime(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-ack", "\r");

    tm.disposeAll(false);
  });

  it("Antigravity 在运行中持续输出时，会等待局部屏幕 ACK 后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    let snapshotText = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => {
      if (!snapshotText) return null;
      return {
        bufferType: "alternate",
        cursorAbsY: 23,
        startAbsY: 22,
        endAbsY: 23,
        lines: [snapshotText],
        text: snapshotText,
      };
    });

    const ptyByTab: Record<string, string> = { "tab-antigravity-ack": "pty-antigravity-ack" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-antigravity-ack");
    tm.setPty("tab-antigravity-ack", "pty-antigravity-ack");

    const text = "1\n2\n3\n4\n5\n6";
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "antigravity", textLength: text.length });
    await tm.sendTextAndEnter("tab-antigravity-ack", text, { providerId: "antigravity" });

    hostPty.emitData("pty-antigravity-ack", "模型仍在持续输出");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    snapshotText = "[Pasted Text: 6 lines]";
    hostPty.emitData("pty-antigravity-ack", "输出还在继续");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    hostPty.emitData("pty-antigravity-ack", "输出继续刷新");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      vi.advanceTimersByTime(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");
    }

    vi.advanceTimersByTime(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    tm.disposeAll(false);
  });

  it("Gemini 在输入区显示原文尾部而不是占位符时，也会等待局部屏幕 ACK 后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    let snapshotText = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => {
      if (!snapshotText) return null;
      return {
        bufferType: "alternate",
        cursorAbsY: 24,
        startAbsY: 23,
        endAbsY: 24,
        lines: snapshotText.split("\n"),
        text: snapshotText,
      };
    });

    const ptyByTab: Record<string, string> = { "tab-gemini-raw-tail": "pty-gemini-raw-tail" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-raw-tail");
    tm.setPty("tab-gemini-raw-tail", "pty-gemini-raw-tail");

    const text = [
      "第一行背景",
      "第二行背景",
      "第三行背景",
      "第四行背景",
      "第五行背景",
      "最后一行用于 ACK 命中 1234567890",
    ].join("\n");
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "gemini", textLength: text.length });
    await tm.sendTextAndEnter("tab-gemini-raw-tail", text, { providerId: "gemini" });

    hostPty.emitData("pty-gemini-raw-tail", "模型仍在输出");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    snapshotText = "仍在运行\n最后一行用于 ACK 命中 1234567890";
    hostPty.emitData("pty-gemini-raw-tail", "输出继续");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    hostPty.emitData("pty-gemini-raw-tail", "输出继续刷新");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      vi.advanceTimersByTime(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");
    }

    vi.advanceTimersByTime(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    tm.disposeAll(false);
  });

  it("Codex 在运行中持续输出时，会等待局部屏幕 ACK 后再发送 Enter", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    let snapshotText = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => {
      if (!snapshotText) return null;
      return {
        bufferType: "alternate",
        cursorAbsY: 22,
        startAbsY: 21,
        endAbsY: 22,
        lines: [snapshotText],
        text: snapshotText,
      };
    });

    const ptyByTab: Record<string, string> = { "tab-codex-ack": "pty-codex-ack" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-ack");
    tm.setPty("tab-codex-ack", "pty-codex-ack");

    const text = "x".repeat(1201);
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });
    await tm.sendTextAndEnter("tab-codex-ack", text, { providerId: "codex", terminalMode: "pwsh" as any });

    hostPty.emitData("pty-codex-ack", "模型持续输出");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");

    snapshotText = "[Pasted Content 1201 chars]";
    hostPty.emitData("pty-codex-ack", "输出继续");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");

    hostPty.emitData("pty-codex-ack", "输出继续刷新");
    vi.advanceTimersByTime(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      vi.advanceTimersByTime(remainMinWaitMs - 1);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");
      vi.advanceTimersByTime(1);
    }

    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");
    vi.advanceTimersByTime(39);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");
    vi.advanceTimersByTime(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-ack", "\r");

    tm.disposeAll(false);
  });

  it("waitForOutputText 能跨 PTY 分片识别 Grok 欢迎界面就绪标记", async () => {
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-grok-ready": "pty-grok-ready" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-grok-ready");
    tm.setPty("tab-grok-ready", "pty-grok-ready");

    const readyPromise = tm.waitForOutputText("tab-grok-ready", ["New worktree", "Build anything"], { timeoutMs: 1000 });
    hostPty.emitData("pty-grok-ready", "\x1b[2JNew work");
    hostPty.emitData("pty-grok-ready", "tree\x1b[0m");

    await expect(readyPromise).resolves.toBe(true);
    tm.disposeAll(false);
  });

  it("Grok 会依次粘贴每张图片，再粘贴正文并提交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-grok-images": "pty-grok-images" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-grok-images");
    tm.setPty("tab-grok-images", "pty-grok-images");

    const sendPromise = tm.sendTextAndEnter("tab-grok-images", "请处理图片", {
      providerId: "grok",
      attachmentPaths: ["X:\\fixture\\first.png", "X:\\fixture\\second.png"],
    });
    await vi.advanceTimersByTimeAsync(500);
    await sendPromise;

    expect(adapter.paste.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "X:\\fixture\\first.png",
      "X:\\fixture\\second.png",
      "请处理图片",
    ]);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-grok-images", "\r");

    await vi.advanceTimersByTimeAsync(2500);
    expect(hostPty.write).toHaveBeenCalledWith("pty-grok-images", "\r");
    tm.disposeAll(false);
  });

  it("Grok 只有图片时也会在图片粘贴完成后提交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-grok-image-only": "pty-grok-image-only" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-grok-image-only");
    tm.setPty("tab-grok-image-only", "pty-grok-image-only");

    const sendPromise = tm.sendTextAndEnter("tab-grok-image-only", "", {
      providerId: "grok",
      attachmentPaths: ["/workspace/only.png"],
    });
    await vi.advanceTimersByTimeAsync(200);
    await sendPromise;

    expect(adapter.paste).toHaveBeenCalledWith("/workspace/only.png");
    expect(hostPty.write).toHaveBeenCalledWith("pty-grok-image-only", "\r");
    tm.disposeAll(false);
  });
});
