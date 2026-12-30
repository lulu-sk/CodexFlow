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
import { PromptEditor, type DraftRequest } from "../../../electron/promptEditor";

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
    const listeners = new Set<(data: string) => void>();
    return {
      mount: vi.fn(() => ({ cols: 80, rows: 24 })),
      write: vi.fn(),
      paste: vi.fn((data: string) => listeners.forEach(listener => listener(BRACKETED_PASTE_START + data + BRACKETED_PASTE_END))),
      onData: vi.fn((listener: (data: string) => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      }),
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

  /** 与真实 Claude 一样把长粘贴折叠成占位符，返回的函数在回车后清空输入框。 */
  function foldClaudePaste(adapter: any, lines: string[]) {
    let count = 0;
    const paste = adapter.paste.getMockImplementation();
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ lines, text: lines.join("\n"), startAbsY: 0, cursorAbsY: 1, cursorX: 2 }));
    adapter.paste.mockImplementation((text: string) => {
      paste(text);
      if (text.length > 800) lines[1] = `❯ [Pasted text #${++count}]`;
    });
    return (key: string) => { if (key === "\r") lines[1] = "❯"; };
  }

  /** 自动发送多行正文的测试终端。result 默认一直等到取消，传 true 则正常核对通过。 */
  function holdHarness(providerId: "codex" | "claude", complete = false) {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["──────", providerId === "codex" ? "› Build anything" : "❯", "──────", "? for shortcuts"], startAbsY: 0, cursorAbsY: 1, cursorX: 2 });
    createTerminalAdapterMock.mockReturnValue(adapter);
    let refuse: (value: { ok: boolean; error: string }) => void = () => {};
    const draft = vi.fn((_: string, req: DraftRequest) => {
      if (req.op === "result" && !complete) return new Promise(resolve => { refuse = resolve; });
      if (req.op === "cancel") refuse({ ok: false, error: "editor-timeout" });
      if (req.op === "release") host.emitData("tty", "\x1b[?2004h\x1b[?2026l");
      return Promise.resolve({ ok: true, token: "token", match: "exact" });
    });
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const text = providerId === "codex" ? "第一项内容\n第二项内容核对完毕" : "一\n二\n三\n四\n五\n六";
    return {
      host, adapter, draft, tm,
      input: (data: string, user = true) => adapter.onData.mock.calls.forEach(([listener, userOnly]: any[]) => { if (user || !userOnly) listener(data, user); }),
      send: (options = {}) => tm.sendTextAndEnter("tab", text, { providerId, terminalMode: "pwsh", requireEmptyPrompt: complete || !("authorized" in options), ...options }).catch(error => error),
      written: () => host.write.mock.calls.map(([, key]) => key),
      finish: () => tm.disposeAll(false),
    };
  }

  it("手动打开 Claude 模型菜单时，普通短文、长文和仅填写都不写入或按键", async () => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const lines = ["Select model", "Your pick is the default for new sessions. For other models, use --model.",
      "❯ 1. Default (recommended) ✓", "  2. Another model", "Medium effort (default) ←/→ to adjust",
      "↑/↓ to navigate · s to use this session only · enter to save · esc to cancel", ""];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 5 } as any);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const options = { providerId: "claude", terminalMode: "wsl", onSubmitted: vi.fn() } as const;
    for (const text of ["1", "输入内容".repeat(300)])
      await expect(tm.sendTextAndEnter("tab", text, options)).rejects.toThrow("model-menu");
    await expect(tm.sendText("tab", "2", options)).rejects.toThrow("model-menu");
    expect(adapter.paste).not.toHaveBeenCalled();
    expect(host.write).not.toHaveBeenCalled();
    expect(options.onSubmitted).not.toHaveBeenCalled();
    lines.push("──────", "❯", "──────", "? for shortcuts");
    const interrupt = vi.fn();
    const stop = tm.watchTerminalInput("tab", interrupt);
    expect(await tm.sendTextAndEnter("tab", "继续", options)).toBe(true);
    expect(adapter.paste).toHaveBeenCalledOnce();
    expect(interrupt).not.toHaveBeenCalled();
    stop?.();
    expect(options.onSubmitted).toHaveBeenCalledOnce();
    tm.disposeAll(false);
  });

  it.each(["enter to confirm · esc to decline", "enter to confirm · es\nc to dec\nline", "tab to amend · esc to cancel"])("Claude 未识别的确认菜单禁止写入和提交（%s）", async footer => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const lines = ["Make auto mode the default?", "❯ 1. Yes", "2. No", ...footer.split("\n")];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines } as any);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const options = { providerId: "claude", terminalMode: "pwsh" } as const;
    await expect(tm.sendTextAndEnter("tab", "1", options)).rejects.toMatchObject({ message: "occupied", unsent: true });
    await expect(tm.sendText("tab", "输入正文", options)).rejects.toThrow("occupied");
    expect(adapter.paste).not.toHaveBeenCalled();
    expect(host.write).not.toHaveBeenCalled();
    tm.disposeAll(false);
  });

  it.each([
    ["矮窗口三行", "一\n二\n三", "[Pasted text #3 +2 lines]", true],
    ["三行旧标记", "一\n二\n三", "[Pasted text #2 +2 lines]", false],
    ["三行换行数不符", "一\n二\n三", "[Pasted text #3 +1 line]", false],
    ["三行混有原草稿", "一\n二\n三", "旧稿[Pasted text #3 +2 lines]", false],
    ["四行", "一\r\n二\r\n三\r\n四", "[Pasted text #2 +3 lines]", true],
    ["七行", "一\n二\n三\n四\n五\n六\n七", "[Pasted text #11 +6 lines]", true],
    ["单行", "字".repeat(850), "[Pasted text #4]", true],
    ["达到编辑助手门槛", "字".repeat(1200), "[Pasted text #5]", true],
    ["原有折叠标记", "一\n二\n三\n四", "[Pasted text #1 +3 lines]", false],
    ["行数不符", "一\n二\n三\n四", "[Pasted text #2 +4 lines]", false],
    ["混有原草稿", "字".repeat(850), "旧稿[Pasted text #3]", false],
    ["短文", "继续", "[Pasted text #3]", false],
    ["仍选中批准", "字".repeat(850), "[Pasted text #4]", false],
    ["缺少上边框", "字".repeat(850), "[Pasted text #4]", false],
  ] as const)("Claude 等待审批时仅接受本次补充消息的完整折叠标记（%s）", async (scene, text, marker, ready) => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const draft = vi.fn();
    const adapter = createAdapterStub();
    const approval = ["Do you want to proceed?", "❯ 1. Yes", "2. No", "tab to amend · esc to cancel"];
    const before = ["❯ [Pasted text #1 +3 lines]", "❯ [Pasted text #2 +2 lines]", "──────", ...approval];
    const after = ["1. Yes", "2. No", "Send or clear your message to answer · ctrl+s to stash",
      scene === "缺少上边框" ? "" : "──────", "❯ " + marker, "──────", "paste again to expand"];
    if (scene === "仍选中批准") after.push(...approval);
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: before } as any);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const options = { providerId: "claude", terminalMode: "pwsh", onSubmitted: vi.fn() } as const;
    const result = tm.sendTextAndEnter("tab", text, options).catch(error => error);
    await vi.advanceTimersByTimeAsync(120);
    expect(draft).not.toHaveBeenCalled();
    expect(adapter.paste.mock.calls).toEqual([[text]]);
    expect(host.write).toHaveBeenCalledOnce();
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: after } as any);
    await vi.advanceTimersByTimeAsync(5000);
    if (ready) expect(await result).toBe(true);
    else expect(await result).toMatchObject({ message: "paste-timeout", unsent: false });
    expect(host.write.mock.calls.slice(1)).toEqual(ready ? [["tty", "\r"]] : []);
    expect(options.onSubmitted).toHaveBeenCalledTimes(ready ? 1 : 0);
    tm.disposeAll(false);
  });

  it.each(["审批", "折行审批", "提问", "仍在审批", "仍在提问"])("Claude 只在补充正文或自定义回答已显示后提交一次（%s）", async scene => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    // Claude 2.1.358 的原生菜单和粘贴后画面。数字也只能作为文字发送。
    const approval = scene.endsWith("审批");
    const title = scene === "折行审批" ? ["Do you want to create", "sample-document-with-a-very-long-title-for-a-n", "arrow-approval-screen.txt?"] : ["Do you want to proceed?"];
    const before = approval ? [...title, "❯ 1. Yes", "2. No", "tab to amend · esc to cancel"]
      : ["Ask · Choice", "Which color?", "❯ 1. Red", "Warm", "2. Blue", "Cool", "3. Type something else", "↑/↓ to navigate · enter to select · esc to cancel"];
    const hint = scene === "折行审批" ? "Send or clear your message to answer · ctrl+s…" : "Send or clear your message to answer · ctrl+s to stash";
    const after = approval ? [...title, "1. Yes", "2. No", hint, "──────", "❯ 1", "──────", "⏸ manual mode on"]
      : ["Ask · Choice", "Which color?", "1. Red", "2. Blue", "❯ 3. 1", "enter to submit · ctrl+g to edit in Notepad · esc to", "cancel"];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: before } as any);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const options = { providerId: "claude", terminalMode: "pwsh", onSubmitted: vi.fn() } as const;
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    await expect(tm.sendTextAndEnter("tab", "1", { ...options, requireEmptyPrompt: true })).rejects.toMatchObject({ unsent: true });
    for (const automatic of [{ scheduled: true }, { initial: true }, { authorized: async () => true }])
      await expect(tm.sendTextAndEnter("tab", "1", { ...options, ...automatic })).rejects.toMatchObject({ message: "occupied", unsent: true });
    const pending = tm.sendTextAndEnter("tab", "1", options);
    await vi.advanceTimersByTimeAsync(120);
    expect(adapter.paste.mock.calls).toEqual([["1"]]);
    const paste = ["tty", BRACKETED_PASTE_START + "1" + BRACKETED_PASTE_END];
    expect(host.write.mock.calls).toEqual([paste]);
    if (scene.startsWith("仍在")) {
      const failed = expect(pending).rejects.toMatchObject({ message: "paste-timeout", unsent: false });
      await vi.advanceTimersByTimeAsync(4000);
      await failed;
      expect(host.write.mock.calls).toEqual([paste]);
      expect(options.onSubmitted).not.toHaveBeenCalled();
    } else {
      adapter.readCursorTextSnapshot.mockReturnValue({ lines: after } as any);
      await vi.advanceTimersByTimeAsync(250);
      expect(await pending).toBe(true);
      expect(host.write.mock.calls).toEqual([paste, ["tty", "\r"]]);
      expect(options.onSubmitted).toHaveBeenCalledOnce();
    }
    tm.disposeAll(false);
  });

  it.each([true, false])("粘贴后出现确认菜单或等待输出超时都不再回车，也不能说未发送（输出完成 %s）", async drained => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    let pending = false;
    const paste = adapter.paste.getMockImplementation()!;
    adapter.paste.mockImplementation(text => { paste(text); pending = true; });
    const waitForWriteDrain = vi.fn(async () => {
      pending = false;
      adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["› 1. Yes", "2. No", "Press enter to confirm or esc to cancel"] } as any);
      return drained;
    });
    createTerminalAdapterMock.mockReturnValue({ ...adapter, hasPendingWriteWork: () => pending, waitForWriteDrain });
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    await expect(tm.sendTextAndEnter("tab", "继续", { providerId: "codex", terminalMode: "wsl" })).rejects.toMatchObject({ message: "occupied", unsent: false });
    expect(adapter.paste).toHaveBeenCalledOnce();
    expect(waitForWriteDrain).toHaveBeenCalledOnce();
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    tm.disposeAll(false);
  });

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

  it("预约短文不拼接现有草稿", async () => {
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["──────", "› 原有输入"], startAbsY: 0, cursorAbsY: 1 });
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    await expect(tm.sendTextAndEnter("tab", "短文", { providerId: "codex", terminalMode: "cmd", requireEmptyPrompt: true })).rejects.toThrow("occupied");
    expect(adapter.paste).not.toHaveBeenCalled();
    expect(host.write).not.toHaveBeenCalled();
    tm.disposeAll(false);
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

  it.each(["排队超时", "授权撤销", "授权超时", "终端换绑", "人工接管", "光标变化"])("原生粘贴前%s，释放已借剪贴板且标为未发送", async failure => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    adapter.readNativePasteSequence = vi.fn(() => "native-right-click");
    let ptyId = "pty";
    const host = {
      ...createHostPtyStub(),
      beginNativePaste: vi.fn(async () => {
        if (failure === "排队超时") return { ok: false, error: "clipboard-busy" };
        if (failure === "终端换绑") ptyId = "replacement";
        if (failure === "人工接管") adapter.onData.mock.lastCall[0]("a");
        if (failure === "光标变化") adapter.readNativePasteSequence.mockReturnValue("moved");
        return { ok: true, token: "lease" };
      }),
      finishNativePaste: vi.fn().mockResolvedValue({ ok: true }),
    };
    const authorized = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(failure !== "授权撤销");
    if (failure === "授权超时") authorized.mockReturnValueOnce(new Promise<boolean>(() => {}));
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => ptyId, host as any, {});
    tm.ensurePersistentContainer("tab");
    const pending = expect(tm.sendTextAndEnter("tab", "x".repeat(5000), { providerId: "codex", terminalMode: "pwsh", authorized }))
      .rejects.toMatchObject({ unsent: true });
    await vi.advanceTimersByTimeAsync(2100);
    await pending;
    expect(host.beginNativePaste).toHaveBeenCalledOnce();
    expect(host.finishNativePaste.mock.calls).toEqual(failure === "排队超时" ? [] : [["pty", "lease"]]);
    expect(host.write).not.toHaveBeenCalled();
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
    const pending = expect(tm.sendTextAndEnter("tab-native", "日志".repeat(100000), { providerId: "codex", terminalMode: "pwsh" })).rejects.toMatchObject({ message: "native-paste-timeout", unsent: false });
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

    const sending = tm.sendTextAndEnter("tab-gemini", "第一行\n第二行", { providerId: "gemini" });

    expect(adapter.paste).toHaveBeenCalledWith("第一行\n第二行");
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-gemini",
      `${BRACKETED_PASTE_START}第一行\n第二行${BRACKETED_PASTE_END}`,
    );

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "gemini", textLength: "第一行\n第二行".length });

    hostPty.emitData("pty-gemini", "第一行");
    await vi.advanceTimersByTimeAsync(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    hostPty.emitData("pty-gemini", "第二行");
    await vi.advanceTimersByTimeAsync(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 63);
    if (remainMinWaitMs > 0) {
      await vi.advanceTimersByTimeAsync(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");
    }

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini", "\r");

    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini", "\r");

    await sending;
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
    const sending = tm.sendTextAndEnter("tab-antigravity", text, { providerId: "antigravity" });

    expect(adapter.paste).toHaveBeenCalledWith(text);
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-antigravity",
      `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}`,
    );

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "antigravity", textLength: text.length });

    hostPty.emitData("pty-antigravity", "第一行");
    await vi.advanceTimersByTimeAsync(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");

    hostPty.emitData("pty-antigravity", "第二行");
    await vi.advanceTimersByTimeAsync(31);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 62);
    if (remainMinWaitMs > 0) {
      await vi.advanceTimersByTimeAsync(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");
    }

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity", "\r");

    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-antigravity", "\r");

    await sending;
    tm.disposeAll(false);
  });

  it.each(["codex", "gemini", "gemini-old", "gemini-restored", "gemini-busy", "gemini-full"])("Windows %s 分两轮写入与核对，回放和旧绘制不能提交", async engine => {
    const providerId = engine === "codex" ? engine : "gemini";
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    const lines = providerId === "codex" ? ["──────", "› Build anything"] : ["▄▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀▀", " /model"];
    if (engine === "gemini-busy") lines.unshift("⠦ Thinking... (esc to cancel, 19s)", "──────", " Shift+Tab to accept edits");
    if (engine === "gemini-restored") adapter.hasPendingWriteWork = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: engine === "gemini-busy" ? 4 : 1 });
    createTerminalAdapterMock.mockReturnValue(adapter);
    const ops: string[] = [];
    const draft = vi.fn(async (_: string, req: { op: string }) => {
      ops.push(req.op);
      if (engine === "gemini-restored" && req.op === "capability") {
        expect(req).toMatchObject({ needShortcut: true });
        return { ok: true, shortcut: "ctrlG" };
      }
      if (req.op === "release" && engine === "gemini-full" && ops.at(-3) === "read") {
        host.emitData("tty", "\x1b[?1049h\x1b[2J\x1b[?2026h\x1b[?2026l\x1b[?2004h\x1b[H短文\r\n▀▀▀▀▀\r\n workspace (/directory)   sandbox  /model");
      } else if (req.op === "release") {
        host.emitData("tty", "\x1b[?2026l\x1b[?20");
        host.emitData("tty", "04h\x1b[?202");
        host.emitData("tty", "6l");
      }
      return { ok: true, token: String(ops.length), match: "exact" };
    });
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const text = providerId === "codex" ? "🚀".repeat(500) : "短文";
    const options = { providerId, terminalMode: "pwsh" as const, geminiExternalEditorShortcut: engine === "gemini-restored" ? "auto" as const : engine === "gemini-old" ? "ctrlX" as const : "ctrlG" as const };
    const key = engine === "gemini-old" ? "\x18" : "\x07";
    await tm.sendText("tab", text, options);
    expect(host.write.mock.calls).toEqual([["tty", key], ["tty", key]]);
    expect(ops).toEqual(["capability", "write", "result", "release", "read", "result", "release"]);
    host.write.mockClear();
    await tm.sendTextAndEnter("tab", text, options);
    expect(host.write.mock.calls).toEqual([["tty", key], ["tty", key], ["tty", "\r"]]);
    expect(adapter.paste).not.toHaveBeenCalled();
    tm.disposeAll(false);
  });

  it("Codex 忙时等动画写完后仍要核对草稿，不在重绘中启动编辑器", async () => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const draft = vi.fn(async () => ({ ok: true }));
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const pending = vi.spyOn(tm, "hasPendingTerminalOutput").mockReturnValueOnce(true).mockReturnValue(false);
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["──────", "› 新草稿", "──────"], startAbsY: 0, cursorAbsY: 1 } as any);
    const stopped = expect(tm.sendTextAndEnter("tab", "A".repeat(1000), { providerId: "codex", terminalMode: "cmd", duringTurn: true })).rejects.toThrow("occupied");
    await vi.advanceTimersByTimeAsync(100);
    await stopped;
    expect(pending.mock.calls.length).toBeGreaterThan(1);
    expect(draft).toHaveBeenCalledTimes(1);
    expect(host.write).not.toHaveBeenCalled();
    tm.disposeAll(false);
  });

  it("首条防重标记只属于当前终端，预约和仅填写都不会触发", async () => {
    const host = createHostPtyStub();
    let pid = "tty";
    const tm = new TerminalManager(() => pid, host as any, {});
    await tm.sendText("tab", "草稿");
    await tm.sendTextAndEnter("tab", "预约", { scheduled: true });
    expect(tm.hasSubmitted("tab")).toBe(false);
    await tm.sendTextAndEnter("tab", "正文");
    expect(tm.hasSubmitted("tab")).toBe(true);
    pid = "replacement";
    expect(tm.hasSubmitted("tab")).toBe(false);
  });

  it.each(["pwsh", "wsl"] as const)("Claude %s 预约短文区分灰字和移到开头的真草稿", async terminalMode => {
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    const screen = { lines: ["──────", "❯\u00a0运行测试", "──────", "? for shortcuts"], cursorX: 2, cursorAbsY: 1, startAbsY: 0, cursorTailDim: false };
    adapter.readCursorTextSnapshot.mockReturnValue(screen);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const send = () => tm.sendTextAndEnter("tab", "巡检", { providerId: "claude", terminalMode, scheduled: true, requireEmptyPrompt: true });
    await expect(send()).rejects.toThrow("occupied");
    screen.cursorTailDim = true;
    screen.cursorX = 3;
    await expect(send()).rejects.toThrow("occupied");
    screen.cursorX = 2;
    expect(await send()).toBe(true);
    expect(adapter.paste.mock.calls).toEqual([["巡检"]]);
    expect(host.write.mock.calls).toEqual([["tty", BRACKETED_PASTE_START + "巡检" + BRACKETED_PASTE_END], ["tty", "\r"]]);
    tm.disposeAll(false);
  });

  it.each(["busy", "initial", "suggestion", "occupied", "interrupted"])("Claude 单次编辑，停止时不回车，场景 %s", async scenario => {
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    const lines = ["──────", scenario === "initial" ? '> Try "test"' : scenario === "suggestion" ? "❯ 运行测试" : "❯", "──────", "? for shortcuts"];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 1, cursorX: 2, cursorTailDim: scenario === "initial" || scenario === "suggestion" });
    createTerminalAdapterMock.mockReturnValue(adapter);
    const ops: string[] = [];
    const draft = async (_: string, req: { op: string }) => {
      ops.push(req.op);
      if (req.op === "result" && scenario === "occupied") return { ok: false, error: "occupied" };
      if (req.op === "release" || req.op === "cancel") {
        host.emitData("tty", "\x1b[?2004l\x1b[?2004h\x1b[?1004h" + "x".repeat(99));
        if (scenario === "interrupted") adapter.onData.mock.calls.at(-1)[0]("key");
        host.emitData("tty", "x");
      }
      return { ok: true, token: "token", match: "exact" };
    };
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const text = "文".repeat(999) + "\n";
    const sending = tm.sendTextAndEnter("tab", text, { providerId: "claude", terminalMode: "pwsh", initial: scenario === "initial", duringTurn: scenario === "busy" });
    if (scenario === "busy" || scenario === "initial" || scenario === "suggestion") {
      expect(await sending).toBe(true);
      expect(host.write.mock.calls).toEqual([["tty", "\x07"], ["tty", "\r"]]);
      expect(tm.hasSubmitted("tab")).toBe(true);
    } else {
      // 正文导入前失败可以确定没有发出，导入后不行。
      await expect(sending).rejects.toMatchObject(scenario === "occupied" ? { message: "occupied", unsent: true } : { message: "terminal-changed", unsent: false });
      expect(host.write.mock.calls).toEqual([["tty", "\x07"]]);
      expect(tm.hasSubmitted("tab")).toBe(false);
      lines[1] = "❯ 残留草稿";
      await expect(tm.sendTextAndEnter("tab", "短文", { providerId: "claude", terminalMode: "pwsh" })).rejects.toThrow("occupied");
      expect(host.write).toHaveBeenCalledTimes(1);
    }
    expect(ops).not.toContain("read");
    tm.disposeAll(false);
    expect(tm.hasSubmitted("tab")).toBe(false);
  });

  it.each(["full", "minimal", "narrow", "wrapped", "wrong-title", "wrong-id", "ambiguous", "other", "late", "moved", "different"])("Grok 分开核对面板和正文提交，场景 %s", async scenario => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    const full = scenario !== "minimal";
    const initial = full ? ["┌──────┐", "│ >    │", "└─ auto-review ─┘"] : ["minimal · /help", ">", "auto-review · ctrl+o transcript"];
    let lines = initial, valid = true;
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ lines, bufferType: full ? "alternate" : "normal", startAbsY: 0, cursorAbsY: 1, cursorX: 2 }));
    createTerminalAdapterMock.mockReturnValue(adapter);
    const menu = ["┌─ Commands ─┐", "│ search:  │", "│ ♦ Open │", "│ Enter select | Esc close │"];
    if (scenario === "wrapped") menu.splice(3, 1, "│ ↑/↓ nav  |  Enter select  │", "│ Esc close │");
    host.write.mockImplementation((_: string, key: string) => {
      if (key === "\x10") lines = menu;
      if (key === "external editor") {
        lines = [...menu];
        lines[1] = "│ search: external editor │";
        if (scenario !== "other") lines[2] = "│ ♦ Edit Prompt in External Editor  /edit-prompt │";
        if (scenario === "narrow") lines[2] = "│ ♦ Edit Prompt in External Edit…  /edit-prompt  │";
        if (scenario === "wrapped") lines[2] = "│ ♦ Edit Prompt in Ext…  /edit-prompt │";
        if (scenario === "wrong-title") lines[2] = "│ ♦ Edit Prompt in Other…  /edit-prompt │";
        if (scenario === "wrong-id") lines[2] = "│ ♦ Edit Prompt in Exter…  /edit-other │";
        if (scenario === "ambiguous") lines.splice(3, 0, "│ ♦ Other command │");
        if (scenario === "moved") valid = false;
      }
      if (scenario !== "late") host.emitData("tty", "frame");
    });
    let read = false;
    const draft = async (_: string, req: { op: string }) => {
      if (req.op === "read") read = true;
      if (req.op === "result" && read && scenario === "different") return { ok: false, error: "different" };
      if (req.op === "release") {
        lines = initial;
        host.emitData("tty", "\x1b[?2004h\x1b[?2026l");
      }
      return { ok: true, token: "token" };
    };
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const sending = tm.sendTextAndEnter("tab", "x".repeat(1000), { providerId: "grok", terminalMode: "pwsh", valid: () => valid }).catch(e => e.message);
    await vi.advanceTimersByTimeAsync(16000);
    host.emitData("tty", "late");
    const keys = host.write.mock.calls.map(call => call[1]);
    const panel = ["\x10", "external editor", "\r"];
    if (["full", "minimal", "narrow", "wrapped"].includes(scenario)) {
      expect(await sending).toBe(true);
      expect(keys).toEqual(full ? [...panel, ...panel, "\r"] : ["\x07", "\x07", "\r"]);
    } else {
      expect(await sending).toBe(scenario === "moved" ? "terminal-changed" : scenario === "different" ? "different" : "editor-timeout");
      expect(keys).toEqual(scenario === "different" ? [...panel, ...panel] : panel.slice(0, scenario === "late" ? 1 : 2));
    }
    expect(adapter.paste).not.toHaveBeenCalled();
    tm.disposeAll(false);
  });

  it("旧 Gemini 反向边框无同步绘制信号，只填时直接选择兼容粘贴", async () => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const lines = ["▀▀▀▀▀", "> Type your message or @path/to/file", "▄▄▄▄▄", " sandbox  /model"];
    (adapter.readCursorTextSnapshot as any).mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 1 });
    createTerminalAdapterMock.mockReturnValue(adapter);
    const draft = vi.fn(async () => ({ ok: true, shortcut: "ctrlX" }));
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    await tm.sendText("tab", "旧版", { providerId: "gemini", terminalMode: "cmd" });
    expect(draft).toHaveBeenCalledTimes(1);
    expect(adapter.paste).toHaveBeenCalledWith("旧版");
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    tm.disposeAll(false);
  });

  it.each(["gemini", "claude", "草稿", "超时"] as const)("无助手时先等画面解析，再决定是否粘贴一次（%s）", async scenario => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const providerId = scenario === "claude" ? "claude" : "gemini";
    const lines = providerId === "gemini" ? ["▄▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀▀", " /model"] : ["──────", "❯", "──────", "? for shortcuts"];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 1, cursorX: 2 } as any);
    if (scenario === "claude") foldClaudePaste(adapter, lines);
    let pending = true;
    const waitForWriteDrain = vi.fn(() => new Promise<boolean>(resolve => setTimeout(() => {
      if (scenario === "草稿") lines[1] = "> 新输入";
      pending = false;
      resolve(scenario !== "超时");
    }, 60)));
    createTerminalAdapterMock.mockReturnValue({ ...adapter, hasPendingWriteWork: () => pending, waitForWriteDrain });
    const draft = vi.fn(async () => ({ ok: false, error: "unavailable" }));
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    host.write.mockImplementation((_, key) => {
      if (key.startsWith(BRACKETED_PASTE_START)) setTimeout(() => host.emitData("tty", "实时回显"), 10);
    });
    const text = providerId === "gemini" ? "忙时补充" : "长".repeat(1000);
    const result = tm.sendTextAndEnter("tab", text, { providerId, terminalMode: "cmd", duringTurn: true }).catch(e => e.message);
    await vi.advanceTimersByTimeAsync(59);
    expect(host.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    const sent = scenario === providerId;
    expect(await result).toBe(sent ? true : "occupied");
    expect(waitForWriteDrain).toHaveBeenCalledOnce();
    expect(adapter.paste.mock.calls).toEqual(sent ? [[text]] : []);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(sent ? 1 : 0);
    tm.disposeAll(false);
  });

  it.each([
    ["gemini", false], ["gemini", true], ["claude", false], ["claude", true],
  ] as const)("%s 助手程序缺失，首条忙时为 %s，连续三条各只粘贴一次", async (providerId, firstBusy) => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const lines = providerId === "gemini" ? ["▄▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀▀", " /model"] : ["──────", "❯", "──────", "? for shortcuts"];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 1, cursorX: 2 } as any);
    const submitted = providerId === "claude" ? foldClaudePaste(adapter, lines) : () => {};
    createTerminalAdapterMock.mockReturnValue(adapter);
    const editor = new PromptEditor(providerId, process.execPath + ".missing", "unused", "temp", "home");
    const draft = vi.fn((_: string, req: DraftRequest) => editor.request(req, process.pid, 1, () => true));
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const texts = [providerId === "gemini" ? "首条" : "长".repeat(1000), "补充", "继续"];
    host.write.mockImplementation((_, key) => {
      submitted(key);
      if (key.startsWith(BRACKETED_PASTE_START)) setTimeout(() => host.emitData("tty", "实时回显"), 10);
    });
    for (const text of texts) {
      expect(await tm.sendTextAndEnter("tab", text, { providerId, terminalMode: "cmd", geminiExternalEditorShortcut: "ctrlG", duringTurn: firstBusy || text !== texts[0] })).toBe(true);
    }
    expect(adapter.paste.mock.calls).toEqual(texts.map(text => [text]));
    expect(host.write.mock.calls.map(([, key]) => key).filter(key => !key.startsWith(BRACKETED_PASTE_START))).toEqual(["\r", "\r", "\r"]);
    expect(draft.mock.calls.filter(([, req]) => req.op === "write")).toHaveLength(1);
    tm.disposeAll(false);
  });

  it.each(["unsafe", "read", "changed", "unavailable"])("Gemini 失败阶段 %s 不重复粘贴、不覆盖草稿", async stage => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const empty = "> Type your message or @path/to/file";
    const lines = ["▄▄▄▄▄▄", stage === "unavailable" ? "> 用户草稿" : empty, "▀▀▀▀▀▀", " /model"];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 1 } as any);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const draft = vi.fn(async (_: string, req: DraftRequest) => {
      if (stage === "unavailable") return { ok: false, error: "unavailable" };
      if (req.op === "result" && stage === "unsafe") return { ok: false, error: "unsafe" };
      if (req.op === "release" || req.op === "cancel") host.emitData("tty", "\x1b[?2004l\x1b[?2004h\x1b[?2026l");
      if (req.op === "read" || (req.op === "write" && stage === "changed")) {
        lines[1] = "> 已有草稿";
        return { ok: false, error: "unavailable", pasteOnly: true };
      }
      return { ok: true, token: "test" };
    });
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const options = { providerId: "gemini", terminalMode: "cmd", geminiExternalEditorShortcut: "ctrlG" } as const;
    const error = stage === "unsafe" ? "unsafe" : stage === "read" ? "editor-unavailable" : "occupied";
    await expect(tm.sendText("tab", "第一条", options)).rejects.toThrow(error);
    expect(host.write.mock.calls).toEqual(stage === "unsafe" || stage === "read" ? [["tty", "\x07"]] : []);
    lines[1] = "> 保留原文";
    await expect(tm.sendTextAndEnter("tab", "别拼接", options)).rejects.toThrow("occupied");
    expect(adapter.paste).not.toHaveBeenCalled();
    lines[1] = empty;
    await tm.sendText("tab", "独立新样本", options);
    expect(adapter.paste.mock.calls).toEqual([["独立新样本"]]);
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    tm.disposeAll(false);
  });

  it.each(["手动", "无状态", "审批", "草稿", "联动", "预约"])("Claude 原生任务无计时器时仅允许已确认的普通忙时补充（%s）", async scene => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const lines = ["──────", scene === "草稿" ? "❯ 已有输入" : "❯", "──────", "shift+tab to cycle · esc to interrupt"];
    if (scene === "审批") lines.push("Enter to confirm");
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 1, cursorX: 2 } as any);
    if (scene === "手动") foldClaudePaste(adapter, lines);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const draft = vi.fn(async () => ({ ok: false, error: "unavailable" }));
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    if (scene !== "无状态") vi.spyOn(tm, "readTerminalProgramStatus").mockReturnValue({
      state: "working", app: "claude-code", id: "", message: "", receivedAt: Date.now(),
    });
    const text = "补".repeat(1000);
    const sending = tm.sendTextAndEnter("tab", text, { providerId: "claude", terminalMode: "cmd",
      requireEmptyPrompt: scene === "联动" || scene === "预约", scheduled: scene === "预约" });
    if (scene === "手动") {
      expect(await sending).toBe(true);
      expect(adapter.paste.mock.calls).toEqual([[text]]);
      expect(host.write.mock.calls.map(([, key]) => key)).toEqual([BRACKETED_PASTE_START + text + BRACKETED_PASTE_END, "\r"]);
    } else {
      await expect(sending).rejects.toThrow("occupied");
      expect(host.write).not.toHaveBeenCalled();
    }
    tm.disposeAll(false);
  });

  it.each([
    ["普通文字", "claude", ["核", "对"], "核对"],
    ["回车、取消和鼠标点击", "claude", ["甲", "\r", "\x03", "\x1b[<0;3;4M", "乙", "\x1b[D"], "甲乙\x1b[D"],
    ["只有取消", "claude", ["\x03"], ""],
    ["多行粘贴", "claude", ["red\rblue"], "\x1b[200~red\rblue\x1b[201~"],
    ["逐个按下的字母和回车", "codex", ["a", "\r", "b"], "ab"],
    ["多行粘贴", "codex", ["red\rblue"], "\x1b[200~red\x1b\rblue\x1b[201~"],
    ["已带标记的多行粘贴", "codex", ["\x1b[200~red\rblue\x1b[201~"], "\x1b[200~red\x1b\rblue\x1b[201~"],
    ["已带标记的单行粘贴", "claude", ["\x1b[200~red\x1b[201~"], "\x1b[200~red\x1b[201~"],
  ] as [string, "codex" | "claude", string[], string][])("助手占用终端时先存住%s（%s），引擎恢复后才交还，不代按回车", async (_, providerId, keys, rest) => {
    const { host, adapter, draft, input, send, written, finish } = holdHarness(providerId);
    const sending = send();
    await vi.advanceTimersByTimeAsync(200);
    // 上一次的恢复画面可能晚到，只能以最后一次让出之后的为准。
    host.emitData("tty", "\x1b[?2004l\x1b[?2004h\x1b[?1004h" + "x".repeat(100) + "\x1b[?2026l");
    host.emitData("tty", "\x1b[?2004l");
    // 引擎询问终端状态时仍要立即应答，否则可能一直等待。
    input("\x1b[0n", false);
    keys.forEach(key => input(key));
    await vi.advanceTimersByTimeAsync(5000);
    expect(written()).toEqual(["\x07", "\x1b[0n"]);
    expect(draft).toHaveBeenCalledWith("tty", { op: "cancel", token: "token", keyed: true });
    host.emitData("tty", "\x1b[?2004h\x1b[?1004h" + "x".repeat(100) + "\x1b[?2026l");
    await vi.advanceTimersByTimeAsync(500);
    expect(await sending).toMatchObject({ message: "terminal-changed", unsent: true });
    expect(written()).toEqual(["\x07", "\x1b[0n", ...(rest ? [rest] : [])]);
    input("\x03");
    expect(host.write).toHaveBeenLastCalledWith("tty", "\x03", true);
    expect(adapter.paste).not.toHaveBeenCalled();
    finish();
  });

  it.each(["接手输入", "终端缩放", "接手且正文不符", "正文不符"])("Codex 回读时%s，只正常结束核对通过的助手，不提交", async change => {
    const { host, draft, tm, input, send, written, finish } = holdHarness("codex", true);
    const perfLogCritical = vi.fn();
    (window as any).host = { utils: { perfLogCritical } };
    const original = draft.getMockImplementation()!;
    let reading = false;
    const resize = change === "终端缩放";
    const matches = !change.includes("正文不符");
    const takeover = change.startsWith("接手");
    draft.mockImplementation((id, req) => {
      if (req.op === "read") reading = true;
      if (reading && req.op === "result") {
        host.emitData("tty", "\x1b[?2004l");
        if (resize) vi.mocked(tm.isPtyResizeReplayWindowActive).mockReturnValue(true);
        else if (takeover) {
          input("甲");
          input("\r");
        }
        if (!matches) return Promise.resolve({ ok: false, error: "different" });
      }
      if (reading && req.op === "cancel") host.emitData("tty", "\x1b[?2004h\x1b[?2026l");
      return original(id, req);
    });
    const sending = send();
    await vi.advanceTimersByTimeAsync(500);
    const reason = resize ? "editor-busy" : takeover ? "terminal-changed" : "different";
    expect(await sending).toMatchObject({ message: reason, unsent: false });
    expect(draft.mock.calls.map(([, req]) => req.op)).toEqual([
      "capability", "write", "result", "release", "read", "result", matches ? "release" : "cancel",
    ]);
    expect(written()).toEqual(takeover ? ["\x07", "\x07", "甲"] : ["\x07", "\x07"]);
    expect(perfLogCritical).toHaveBeenCalledWith("[tm.send codex] draft=read stopped=" + (takeover ? "input" : reason));
    finish();
  });

  it.each([false, true])("Codex 回读时用户接手，只有三秒内一直没让出终端才撤销（迟到响应为 %s）", async late => {
    const { host, draft, input, send, written, finish } = holdHarness("codex", true);
    const original = draft.getMockImplementation()!;
    let reading = false, complete: (result: { ok: boolean }) => void;
    draft.mockImplementation((id, req) => {
      if (req.op === "read") reading = true;
      if (reading && req.op === "result") return new Promise(resolve => { complete = resolve; });
      if (reading && req.op === "cancel") complete({ ok: false });
      return original(id, req);
    });
    const sending = send();
    await vi.advanceTimersByTimeAsync(200);
    input("甲");
    input("\r");
    await vi.advanceTimersByTimeAsync(2000);
    expect(draft).not.toHaveBeenCalledWith("tty", expect.objectContaining({ op: "cancel" }));
    if (late) host.emitData("tty", "\x1b[?2004l");
    await vi.advanceTimersByTimeAsync(1500);
    if (late) {
      expect(written()).toEqual(["\x07", "\x07"]);
      complete!({ ok: true });
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(written()).toEqual(["\x07", "\x07", "甲"]);
    expect(await sending).toMatchObject({ message: "terminal-changed", unsent: false });
    expect(draft.mock.calls.map(([, req]) => req.op).slice(5)).toEqual(["result", late ? "release" : "cancel"]);
    finish();
  });

  it.each([[false, 3600, "甲\x1b乙"], [true, 20500, "甲乙"]] as const)("引擎迟迟不恢复（已让出为 %s），到时才交还，已让出则只还普通文字", async (away, limit, rest) => {
    const { host, input, send, written, finish } = holdHarness("claude");
    const sending = send();
    await vi.advanceTimersByTimeAsync(200);
    // 控制序列可能拆成几块到达。
    if (away) ["\x1b[", "?200", "4l"].forEach(data => host.emitData("tty", data));
    ["甲", "\x1b", "\x03"].forEach(key => input(key));
    await vi.advanceTimersByTimeAsync(away ? 15000 : 1000);
    input("\x03");
    input("乙");
    expect(written()).toEqual(["\x07"]);
    await vi.advanceTimersByTimeAsync(limit - (away ? 15200 : 1200));
    expect(written()).toEqual(["\x07", rest]);
    expect(await sending).toMatchObject({ unsent: true });
    finish();
  });

  it.each([["放行前", "blocked"], ["回车前", "blocked"], ["粘贴后", "blocked"], ["放行前", "resize"], ["回车前", "resize"]])("联动%s确认期间引擎进入 %s，不放行也不回车", async (stage, change) => {
    const { host, adapter, draft, tm, send, written, finish } = holdHarness("codex", stage !== "粘贴后");
    let calls = 0;
    const authorized = async () => {
      if (++calls === (stage === "放行前" ? 1 : stage === "回车前" ? 3 : 2)) {
        if (change === "blocked") vi.spyOn(tm, "readTerminalProgramStatus").mockReturnValue({ state: "blocked" } as any);
        else vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(true);
      }
      return true;
    };
    if (stage === "粘贴后") adapter.paste.mockImplementation(() => {});
    const sending = send({ authorized });
    await vi.advanceTimersByTimeAsync(200);
    if (stage === "粘贴后") {
      adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["› 第一项内容", "  第二项内容核对完毕"], text: "› 第一项内容\n  第二项内容核对完毕", startAbsY: 0, cursorAbsY: 1, cursorX: 20 });
      host.emitData("tty", "frame");
    }
    await vi.advanceTimersByTimeAsync(20000);
    expect(await sending).toMatchObject({ message: "editor-busy", unsent: stage === "放行前" });
    expect(draft.mock.calls.filter(([, req]) => req.op === "release")).toHaveLength(stage === "回车前" ? 2 : 0);
    expect(written()).not.toContain("\r");
    finish();
  });

  it.each(["助手", "粘贴"] as const)("联动%s等待输出时保持占用，排空后复查授权、引擎状态和菜单", async path => {
    for (const change of ["撤权", "接管", "blocked", "error", "菜单", "正常"]) {
      const { tm, adapter, draft, send, written, input, finish } = holdHarness("codex", true);
      const edited = path === "助手";
      let drained = false;
      let release!: () => void;
      // 助手回读完毕或粘贴后模拟一段尚未解析的输出。
      adapter.hasPendingWriteWork = () => !drained && (edited
        ? draft.mock.calls.filter(([, req]) => req.op === "release").length === 2 : !!adapter.paste.mock.calls.length);
      adapter.waitForWriteDrain = vi.fn(() => new Promise(resolve => {
        release = () => { drained = true; resolve(true); };
      }));
      const authorized = vi.fn(async () => {
        if (!drained) return true;
        if (change === "菜单") adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["› 1. Yes", "2. No", "Press enter to confirm or esc to cancel"] });
        if (change === "blocked" || change === "error") vi.spyOn(tm, "readTerminalProgramStatus").mockReturnValue({ state: change } as any);
        return change !== "撤权";
      });
      const sending = send({ authorized, terminalMode: edited ? "pwsh" : "wsl" });
      await vi.advanceTimersByTimeAsync(1000);
      expect(adapter.waitForWriteDrain).toHaveBeenCalledOnce();
      expect(authorized).toHaveBeenCalledTimes(edited ? 2 : 1);
      expect(await tm.sendTextAndEnter("tab", "另一条")).toBe(false);
      if (change === "接管") input("x");
      release();
      await vi.advanceTimersByTimeAsync(100);
      if (change === "正常") expect(await sending).toBe(true);
      else expect(await sending).toMatchObject({ unsent: false, message: change === "菜单" ? "occupied"
        : change === "撤权" || change === "接管" ? "terminal-changed" : "editor-busy" });
      expect(written().filter(key => key === "\r")).toHaveLength(change === "正常" ? 1 : 0);
      finish();
    }
  });

  it.each(["codex", "claude"] as const)("%s 联动回车前授权遇到新帧时，等解析后重新授权且不重复粘贴", async provider => {
    for (const scene of ["一次", "无解析通知", "持续", "授权超时", "撤权", "菜单"]) {
      const { tm, adapter, send, written, finish } = holdHarness(provider, true);
      // 模拟时钟要同时推进解析计时器和授权的总时限。
      vi.spyOn(tm as any, "nowMs").mockImplementation(() => Date.now());
      let pending = false;
      let calls = 0;
      adapter.hasPendingWriteWork = () => pending;
      adapter.waitForWriteDrain = vi.fn((limit: number) => new Promise(resolve => {
        const delay = scene === "持续" ? 1500 : 5;
        setTimeout(() => { pending = false; resolve(delay < limit); }, Math.min(delay, limit));
      }));
      if (scene === "无解析通知") delete adapter.waitForWriteDrain;
      // 第一次授权允许粘贴，第二次授权返回时刚好有一帧未解析。
      const authorized = async () => {
        if (++calls === 1) return true;
        pending = calls === 2 || scene === "持续";
        if (scene === "无解析通知" && pending) setTimeout(() => { pending = false; }, 5);
        if (scene === "授权超时" && calls === 3) await new Promise(resolve => setTimeout(resolve, 8200));
        if (calls === 3 && scene === "菜单") adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["› 1. Yes", "2. No", "Press enter to confirm or esc to cancel"] });
        return calls !== 3 || scene !== "撤权";
      };
      const sending = send({ authorized, terminalMode: "wsl", duringTurn: true });
      await vi.advanceTimersByTimeAsync(8500);
      expect(calls).toBeGreaterThanOrEqual(3);
      if (scene === "持续") expect(adapter.waitForWriteDrain.mock.lastCall[0]).toBeLessThanOrEqual(1500);
      else expect(calls).toBe(3);
      const submit = scene === "一次" || scene === "无解析通知";
      if (submit) expect(await sending).toBe(true);
      else expect(await sending).toMatchObject({ unsent: false, message: scene === "撤权" ? "terminal-changed" : "occupied" });
      expect(adapter.paste).toHaveBeenCalledOnce();
      expect(written().filter(key => key === "\r")).toHaveLength(submit ? 1 : 0);
      finish();
    }
  });

  it("联动来源在粘贴前已撤销，输入框保持为空", async () => {
    const { adapter, send, written, finish } = holdHarness("codex");
    const sending = send({ authorized: async () => false, requireEmptyPrompt: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await sending).toMatchObject({ message: "terminal-changed", unsent: true });
    expect(written()).toEqual([]);
    expect(adapter.paste).not.toHaveBeenCalled();
    finish();
  });

  it("取消后助手仍在等引擎领取时，预约先不领取，退出后恢复", async () => {
    const { draft, tm, input, send, finish } = holdHarness("claude");
    expect(await tm.isEditorClosing("tty")).toBe(false);
    expect(draft).not.toHaveBeenCalled();
    const sending = send();
    await vi.advanceTimersByTimeAsync(200);
    input("甲");
    await vi.advanceTimersByTimeAsync(4000);
    await sending;
    for (const [state, closing] of [[{ ok: false }, true], [{ ok: true, pasteOnly: true }, false], [{ ok: false, error: "unavailable" }, false]] as const) {
      draft.mockResolvedValueOnce(state);
      expect(await tm.isEditorClosing("tty")).toBe(closing);
    }
    finish();
  });

  it.each(["放行前", "回读时", "回车前", "粘贴后"])("联动来源在%s撤销，不再提交，放行前撤销则正文不进输入框", async stage => {
    const { host, adapter, draft, send, written, finish } = holdHarness("codex", stage !== "粘贴后");
    let allowed = 0;
    const authorized = vi.fn(async () => allowed-- > 0);
    if (stage === "回读时") allowed = 1;
    if (stage === "回车前") allowed = 2;
    if (stage === "粘贴后") allowed = 1;
    if (stage === "粘贴后") adapter.paste.mockImplementation(() => {});
    const sending = send({ authorized });
    await vi.advanceTimersByTimeAsync(200);
    if (stage === "粘贴后") {
      adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["› 第一项内容", "  第二项内容核对完毕"], text: "› 第一项内容\n  第二项内容核对完毕", startAbsY: 0, cursorAbsY: 1, cursorX: 20 });
      host.emitData("tty", "frame");
    }
    await vi.advanceTimersByTimeAsync(20000);
    expect(await sending).toMatchObject({ message: "terminal-changed", unsent: stage === "放行前" });
    expect(authorized).toHaveBeenCalledTimes(stage === "回车前" ? 3 : stage === "放行前" ? 1 : 2);
    expect(draft.mock.calls.filter(([, req]) => req.op === "release")).toHaveLength(stage === "回车前" || stage === "回读时" ? 2 : 0);
    expect(written()).not.toContain("\r");
    finish();
  });

  it.each([["codex", true, 2], ["codex", false, 0], ["claude", true, 1], ["claude", false, 0]] as const)("%s 的六行短文，自动发送为 %s 时按助手快捷键 %i 次", async (providerId, requireEmptyPrompt, count) => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["──────", providerId === "codex" ? "› Build anything" : "❯", "──────", "? for shortcuts"], startAbsY: 0, cursorAbsY: 1, cursorX: 2 });
    createTerminalAdapterMock.mockReturnValue(adapter);
    const draft = vi.fn(async (_: string, req: DraftRequest) => {
      if (req.op === "release") host.emitData("tty", "\x1b[?2004h\x1b[?1004h" + "x".repeat(100) + "\x1b[?2026l");
      return { ok: true, token: "token", match: "exact" };
    });
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const sending = tm.sendTextAndEnter("tab", "一\n二\n三\n四\n五\n六", { providerId, terminalMode: "pwsh", requireEmptyPrompt }).catch(error => error);
    await vi.advanceTimersByTimeAsync(20000);
    const keys = host.write.mock.calls.map(([, key]) => key);
    expect(keys.filter(key => key === "\x07")).toHaveLength(count);
    if (requireEmptyPrompt) expect(await sending).toBe(true);
    else expect(await sending).toMatchObject({ unsent: false }); // 粘贴后没看到完整内容，不能说成未写入。
    expect(keys.filter(key => key === "\r")).toHaveLength(requireEmptyPrompt ? 1 : 0);
    tm.disposeAll(false);
  });

  it.each([
    ["十二行，行数相符", 12, "", "[Pasted text #2 +11 lines]", true],
    ["十二行，行数偏少", 12, "", "[Pasted text #2 +7 lines]", false],
    ["十一行，行数偏多", 11, "", "[Pasted text #2 +11 lines]", false],
    ["末尾引用对得上，行数偏少", 12, "\n@abc12345", "[Pasted text #2 +7 lines]@abc12345", false],
    ["超过一千字的两行，行数偏多", 2, "长".repeat(1000), "[Pasted text #2 +90 lines]", false],
    ["超过一千字的两行，行数相符", 2, "长".repeat(1000), "[Pasted text #2 +1 line]", true],
    ["超过一千字的单行", 1, "长".repeat(1000), "[Pasted text #2]", true],
    ["框里只有原来的占位符", 12, "", "", false],
    ["四行，行数相符", 4, "", "[Pasted text #2 +3 lines]", true],
    ["四行，行数偏少", 4, "", "[Pasted text #2 +1 line]", false],
    ["四行，没有折叠但原文完整", 4, "", "第 1 项\n  第 2 项\n  第 3 项\n  第 4 项", true],
    ["801 字单行，没有回显", 1, "长".repeat(800), "", false],
  ] as [string, number, string, string, boolean][])("Claude 折叠粘贴只按新占位符的行数核对：%s", async (_, rows, tail, shown, accepted) => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    // 人工发送允许框里先有草稿，其中的占位符不能算作本次。
    const old = "❯ [Pasted text #1 +11 lines]";
    const lines = ["──────", old, "──────", "? for shortcuts"];
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ lines: [...lines], text: lines.join("\n"), startAbsY: 0, cursorAbsY: 1, cursorX: 30 }));
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    const text = Array.from({ length: rows }, (_, i) => `第 ${i + 1} 项`).join("\n") + tail;
    const sending = tm.sendTextAndEnter("tab", text, { providerId: "claude", terminalMode: "pwsh" }).catch(() => false);
    await vi.advanceTimersByTimeAsync(100);
    lines[1] = old + shown;
    host.emitData("tty", "frame");
    await vi.advanceTimersByTimeAsync(20000);
    expect(await sending).toBe(accepted);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(accepted ? 1 : 0);
    tm.disposeAll(false);
  });

  it.each([
    ["codex", true, "看 @docs/a.md", " "], ["codex", true, "第一行\n用 $skill", " "], ["codex", true, "看@docs", ""],
    ["codex", false, "看 @docs/a.md", ""], ["claude", true, "看 @docs/a.md", ""],
  ] as const)("%s 发送（提交 %s）%j 时末尾补 %j，避免回车被选择菜单吃掉", async (providerId, submit, text, tail) => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue({ ...createAdapterStub(), readCursorTextSnapshot: undefined });
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    const sending = tm[submit ? "sendTextAndEnter" : "sendText"]("tab", text, { providerId, terminalMode: "pwsh" }).catch(() => {});
    await vi.advanceTimersByTimeAsync(10);
    const pasted = host.write.mock.calls[0][1];
    expect(pasted).toBe(BRACKETED_PASTE_START + (providerId === "codex" ? text.replace("\n", "\x1b\r") : text) + tail + BRACKETED_PASTE_END);
    await vi.advanceTimersByTimeAsync(20000);
    await sending;
    tm.disposeAll(false);
  });

  it("助手领取前中断，退出后也只在空闲空框粘贴下一条，不能复用快捷键", async () => {
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    const lines = ["──────", "❯", "──────", "? for shortcuts"];
    adapter.readCursorTextSnapshot.mockReturnValue({ lines, startAbsY: 0, cursorAbsY: 1, cursorX: 2 });
    createTerminalAdapterMock.mockReturnValue(adapter);
    let stopped = false;
    const draft = vi.fn(async (_: string, req: { op: string }) => {
      if (req.op === "cancel") {
        stopped = true;
        host.emitData("tty", "\x1b[?2004l\x1b[?2004h\x1b[?1004h" + "x".repeat(100));
      }
      return { ok: true, token: "test", pasteOnly: stopped };
    });
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    host.write.mockImplementationOnce(() => adapter.onData.mock.calls.at(-1)[0]("key"));
    const options = { providerId: "claude", terminalMode: "pwsh" } as const;
    await expect(tm.sendTextAndEnter("tab", "旧".repeat(1000), options)).rejects.toThrow("terminal-changed");
    await expect(tm.sendText("tab", "忙时", { ...options, duringTurn: true })).rejects.toThrow("editor-busy");
    lines[1] = "❯ key";
    await expect(tm.sendText("tab", "检查", options)).rejects.toThrow("occupied");
    expect(host.write.mock.calls).toEqual([["tty", "\x07"]]);
    lines[1] = "❯";
    const submitted = foldClaudePaste(adapter, lines);
    host.write.mockImplementation((_, key) => submitted(key));
    const next = "新".repeat(1000);
    await tm.sendText("tab", next, options);
    expect(adapter.paste.mock.calls).toEqual([[next]]);
    lines[1] = "❯ " + next;
    await expect(tm.sendTextAndEnter("tab", "hi", options)).rejects.toThrow("occupied");
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    lines[1] = "❯";
    const busy = { ...options, duringTurn: true };
    await expect(tm.sendTextAndEnter("tab", "只填后仍要等空闲", busy)).rejects.toThrow("editor-busy");
    await tm.sendTextAndEnter("tab", "恢复", options);
    await tm.sendTextAndEnter("tab", "补充", busy);
    const long = "续".repeat(1000);
    await tm.sendTextAndEnter("tab", long, busy);
    lines[1] = "❯ 新草稿";
    await expect(tm.sendTextAndEnter("tab", "别拼接", busy)).rejects.toThrow("occupied");
    expect(adapter.paste.mock.calls).toEqual([[next], ["恢复"], ["补充"], [long]]);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(3);
    expect(draft.mock.calls.filter(([, r]) => r.op === "write")).toHaveLength(1);
    tm.disposeAll(false);
  });

  it("Gemini 超时不重发，下一条只填请求核对空框后才自动改用粘贴", async () => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    adapter.readCursorTextSnapshot.mockReturnValue({ lines: ["▄▄▄▄▄▄", "> Type your message or @path/to/file", "▀▀▀▀▀▀", " /model"], startAbsY: 0, cursorAbsY: 1 });
    createTerminalAdapterMock.mockReturnValue(adapter);
    const draft = vi.fn(async () => ({ ok: true, token: "test" }));
    const tm = new TerminalManager(() => "tty", { ...host, draft } as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    vi.spyOn(tm, "isPtyResizeReplayWindowActive").mockReturnValue(false);
    const options = { providerId: "gemini", terminalMode: "pwsh", geminiExternalEditorShortcut: "ctrlG" } as const;
    const pending = expect(tm.sendTextAndEnter("tab", "正文", options)).rejects.toThrow("editor-timeout");
    await vi.advanceTimersByTimeAsync(16000);
    await pending;
    host.emitData("tty", "\x1b[?2004h\x1b[?2026l");
    expect(host.write.mock.calls).toEqual([["tty", "\x07"]]);
    expect(adapter.paste).not.toHaveBeenCalled();
    adapter.readCursorTextSnapshot.mockReturnValueOnce({ lines: ["▄▄▄▄▄▄", "> 正文", "▀▀▀▀▀▀", " /model"], startAbsY: 0, cursorAbsY: 1 });
    await expect(tm.sendText("tab", "下一条", options)).rejects.toThrow("occupied");
    expect(adapter.paste).not.toHaveBeenCalled();
    await tm.sendText("tab", "下一条", options);
    expect(adapter.paste.mock.calls).toEqual([["下一条"]]);
    const busy = { ...options, duringTurn: true };
    const failed = expect(tm.sendTextAndEnter("tab", "无回显", options)).rejects.toThrow("paste-timeout");
    await vi.advanceTimersByTimeAsync(6000);
    await failed;
    await expect(tm.sendTextAndEnter("tab", "未恢复", busy)).rejects.toThrow("editor-busy");
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    for (const value of ["新消息", "忙时补充"]) {
      const sent = tm.sendTextAndEnter("tab", value, value === "新消息" ? options : busy).catch(e => e.message);
      await vi.advanceTimersByTimeAsync(10);
      host.emitData("tty", value);
      await vi.advanceTimersByTimeAsync(6000);
      expect(await sent).toBe(true);
    }
    expect(adapter.paste.mock.calls).toEqual([["下一条"], ["无回显"], ["新消息"], ["忙时补充"]]);
    expect(host.write.mock.calls.map(([, key]) => key).filter(key => key === "\r" || key === "\x07")).toEqual(["\x07", "\r", "\r"]);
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
    const sending = tm.sendTextAndEnter("tab-gemini-wsl", text, {
      providerId: "gemini",
      terminalMode: "wsl" as any,
      distro: "Ubuntu-24.04",
      geminiWslEditorReady: true,
    });

    await vi.advanceTimersByTimeAsync(0);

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

    await sending;
    tm.disposeAll(false);
  });

  it("WSL Gemini 状态读取跨过期限后返回成功也不能提交或换通道", async () => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    let complete!: (status: unknown) => void;
    (window as any).host = { utils: {
      writeGeminiWslEditorSource: vi.fn().mockResolvedValue({ ok: true, requestId: "late" }),
      readGeminiWslEditorStatus: vi.fn(() => new Promise(resolve => { complete = resolve; })),
    } };
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    const pending = expect(tm.sendTextAndEnter("tab", "长".repeat(12000), {
      providerId: "gemini", terminalMode: "wsl", distro: "Ubuntu", geminiWslEditorReady: true,
    })).rejects.toThrow("editor-timeout");
    await vi.advanceTimersByTimeAsync(15001);
    await pending;
    complete({ ok: true, status: { state: "done", requestId: "late" } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.write.mock.calls).toEqual([["tty", "\x07"]]);
    expect(adapter.paste).not.toHaveBeenCalled();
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

    const sending = tm.sendTextAndEnter("tab-gemini-wsl-short", "短文本", {
      providerId: "gemini",
      terminalMode: "wsl" as any,
      distro: "Ubuntu-24.04",
      geminiWslEditorReady: true,
    });

    expect(writeSource).not.toHaveBeenCalled();
    expect(readStatus).not.toHaveBeenCalled();
    expect(adapter.paste).toHaveBeenCalledWith("短文本");

    hostPty.emitData("pty-gemini-wsl-short", "短文本");
    await vi.advanceTimersByTimeAsync(1000);
    await sending;
    tm.disposeAll(false);
  });

  it("Gemini 超长文本会以单次连续 paste 会话灌入，没有回显时不会补交", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-gemini-huge": "pty-gemini-huge" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-gemini-huge");
    tm.setPty("tab-gemini-huge", "pty-gemini-huge");

    const text = `${"超长文本".repeat(3500)}最后尾巴1234567890`;
    const sending = tm.sendTextAndEnter("tab-gemini-huge", text, {
      providerId: "gemini",
      terminalMode: "pwsh" as any,
    });

    const getPayloadWrites = () =>
      hostPty.write.mock.calls
        .filter((call) => call[0] === "pty-gemini-huge" && call[1] !== "\r")
        .map((call) => String(call[1]));

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-huge", "\r");

    await vi.advanceTimersByTimeAsync(200);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-huge", "\r");
    expect(getPayloadWrites().filter((value: string) => value === BRACKETED_PASTE_START)).toHaveLength(1);
    expect(getPayloadWrites().filter((value: string) => value === BRACKETED_PASTE_END)).toHaveLength(0);

    const stopped = expect(sending).rejects.toThrow("paste-timeout");
    await vi.runAllTimersAsync();
    await stopped;

    const payloadWrites = getPayloadWrites();
    const startIndex = payloadWrites.indexOf(BRACKETED_PASTE_START);
    const endIndex = payloadWrites.lastIndexOf(BRACKETED_PASTE_END);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_START)).toHaveLength(1);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_END)).toHaveLength(1);
    expect(startIndex).toBe(0);
    expect(endIndex).toBe(payloadWrites.length - 1);
    expect(payloadWrites.slice(startIndex + 1, endIndex).join("")).toBe(text);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-huge", "\r");

    tm.disposeAll(false);
  });

  it.each(["cmd", "wsl"] as const)("Grok 保留 %s 的多行边界且只填不提交", async terminalMode => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const tm = new TerminalManager(() => "tty", host as any, {});
    const text = "x".repeat(997) + "\ny";
    const sending = tm.sendText("tab", text, { providerId: "grok", terminalMode });
    await vi.runAllTimersAsync();
    await sending;
    const payload = host.write.mock.calls.map(([, data]) => data).join("");
    expect(host.write.mock.calls.length === 1).toBe(terminalMode === "cmd");
    expect(payload).toBe(BRACKETED_PASTE_START + (terminalMode === "cmd" ? text.replace("\n", "\r") : text) + BRACKETED_PASTE_END);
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
    const sending = tm.sendText("tab-antigravity-huge-write", text, {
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

    await vi.runAllTimersAsync();

    const payloadWrites = getPayloadWrites();
    const startIndex = payloadWrites.indexOf(BRACKETED_PASTE_START);
    const endIndex = payloadWrites.lastIndexOf(BRACKETED_PASTE_END);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_START)).toHaveLength(1);
    expect(payloadWrites.filter((value: string) => value === BRACKETED_PASTE_END)).toHaveLength(1);
    expect(startIndex).toBe(0);
    expect(endIndex).toBe(payloadWrites.length - 1);
    expect(payloadWrites.slice(startIndex + 1, endIndex).join("")).toBe(text);

    await sending;
    tm.disposeAll(false);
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
    const sending = tm.sendTextAndEnter("tab-codex", text, { providerId: "codex", terminalMode: "pwsh" as any });
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex",
      `${BRACKETED_PASTE_START}${text.split("\n").join("\x1b\r")}${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");

    snapshotText = "最后只输出：三者可用性、源仓准备状态、当前仓准备状态、需预处理项、是否可进入正式任务。";
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");

    await vi.advanceTimersByTimeAsync(40);
    const remainMinWaitMs = Math.max(0, minWaitMs - 80);
    if (remainMinWaitMs > 0) {
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");
      await vi.advanceTimersByTimeAsync(remainMinWaitMs - 1);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex", "\r");
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex", "\r");

    await sending;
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
    const sending = tm.sendTextAndEnter("tab-codex-single", text, { providerId: "codex", terminalMode: "pwsh" as any });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex-single",
      `${BRACKETED_PASTE_START}${text}${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-single", "\r");

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });
    hostPty.emitData("pty-codex-single", "输入区已显示正文");
    await vi.advanceTimersByTimeAsync(minWaitMs - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-single", "\r");
    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-single", "\r");

    await sending;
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
    const sending = tm.sendTextAndEnter("tab-codex-late-echo", text, { providerId: "codex", terminalMode: "pwsh" as any });
    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });

    await vi.advanceTimersByTimeAsync(minWaitMs);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-late-echo", "\r");

    hostPty.emitData("pty-codex-late-echo", "输入区较晚显示正文");
    await vi.advanceTimersByTimeAsync(139);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-late-echo", "\r");
    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-late-echo", "\r");

    await sending;
    tm.disposeAll(false);
  });

  it.each(["完整", "历史", "前缀", "旧草稿", "动画停顿", "@", "$"])("Codex 忙时短句只按当前输入框新增的完整回显提交（%s）", async scene => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const padded = scene === "@" || scene === "$";
    const complete = scene === "完整" || padded;
    const text = padded ? "补充 " + scene + "abc" : "补充一条";
    const lines = ["› " + text, "──────", scene === "旧草稿" ? "› " + text : "› ", "──────"];
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ lines, text: lines.join("\n"), startAbsY: 0, cursorAbsY: 2 }) as any);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const sending = tm.sendTextAndEnter("tab", text, { providerId: "codex", terminalMode: "pwsh", duringTurn: true });
    const done = complete ? expect(sending).resolves.toBe(true) : expect(sending).rejects.toMatchObject({ message: "paste-timeout", unsent: false });
    if (complete) lines[2] = "› " + text + "   ";
    if (scene === "前缀") lines[2] = "› " + text + "旧内容";
    const animation = window.setInterval(() => host.emitData("tty", "• Working"), 40);
    if (scene === "动画停顿") window.setTimeout(() => window.clearInterval(animation), 100);
    await vi.advanceTimersByTimeAsync(1100);
    window.clearInterval(animation);
    await done;
    if (padded) expect(host.write).toHaveBeenCalledWith("tty", BRACKETED_PASTE_START + text + " " + BRACKETED_PASTE_END);
    expect(host.write.mock.calls.filter(([, data]) => data === "\r")).toHaveLength(complete ? 1 : 0);
    tm.disposeAll(false);
  });

  it.each([
    ["Ultra", "»", "继续", "» 继续", true],
    ["普通命令", "›", "!ls", "! ls", true],
    ["Ultra 命令", "»", "!ls", "! ls", true],
    ["制表符", "›", "a\tb", "› a b", true],
    ["制表符后少了空格", "»", "a\t b", "» a b", false],
    ["无边线", "›", "a  b", "› a  b", true],
    ["无边线内容不符", "»", "a  b", "» a b", false],
    ["命令未填完", "›", "!ls", "! l", false],
    ["无法识别", "", "继续", "输出已停止", true],
  ] as const)("Codex 忙时短句核对当前输入行，只有未知布局可凭静默提交（%s）", async (scene, prompt, text, echo, submit) => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    const border = scene.startsWith("无边线") || !prompt ? "" : "──────";
    const lines = [border, prompt, border];
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ lines, text: lines.join("\n"), startAbsY: 0, cursorAbsY: 1 }) as any);
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const sending = tm.sendTextAndEnter("tab", text, { providerId: "codex", terminalMode: "pwsh", duringTurn: true }).catch(error => error);
    lines[1] = echo;
    host.emitData("tty", "frame");
    // 可识别且完整的输入框在持续重绘中也能提交，内容不符时即使静默也不能回车。
    const animation = submit && prompt ? window.setInterval(() => host.emitData("tty", "• Working"), 40) : undefined;
    await vi.advanceTimersByTimeAsync(1100);
    window.clearInterval(animation);
    if (submit) expect(await sending).toBe(true);
    else expect(await sending).toMatchObject({ message: "paste-timeout", unsent: false });
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(submit ? 1 : 0);
    tm.disposeAll(false);
  });

  it("Codex 忙时静默后才解析出未填完的命令，回车前仍须拦截", async () => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    let pending = false;
    adapter.hasPendingWriteWork = () => pending;
    adapter.waitForWriteDrain = vi.fn(async () => {
      pending = false;
      const lines = ["──────", "! l", "──────"];
      adapter.readCursorTextSnapshot.mockReturnValue({ lines, text: lines.join("\n"), startAbsY: 0, cursorAbsY: 1 });
      return true;
    });
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const sending = tm.sendTextAndEnter("tab", "!ls", { providerId: "codex", terminalMode: "pwsh", duringTurn: true }).catch(error => error);
    pending = true;
    host.emitData("tty", "frame");
    await vi.advanceTimersByTimeAsync(1100);
    expect(adapter.waitForWriteDrain).toHaveBeenCalledOnce();
    expect(await sending).toMatchObject({ message: "paste-timeout", unsent: false });
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    tm.disposeAll(false);
  });

  it("Codex 在 PowerShell 短单行文本无法读取回显时，超时保留原文", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const hostPty = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);

    const ptyByTab: Record<string, string> = { "tab-codex-fallback": "pty-codex-fallback" };
    const tm = new TerminalManager((tabId) => ptyByTab[tabId], hostPty as any, {});
    tm.ensurePersistentContainer("tab-codex-fallback");
    tm.setPty("tab-codex-fallback", "pty-codex-fallback");

    const sending = tm.sendTextAndEnter("tab-codex-fallback", "回显不可用时也不能等待数秒", {
      providerId: "codex",
      terminalMode: "pwsh" as any,
    });

    const stopped = expect(sending).rejects.toThrow("paste-timeout");
    await vi.advanceTimersByTimeAsync(999);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-fallback", "\r");
    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-fallback", "\r");

    await stopped;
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
    const sending = tm.sendTextAndEnter("tab-codex-short-multi", text, { providerId: "codex", terminalMode: "pwsh" as any });

    expect(adapter.paste).not.toHaveBeenCalled();
    expect(hostPty.write).toHaveBeenCalledWith(
      "pty-codex-short-multi",
      `${BRACKETED_PASTE_START}第一行\x1b\r第二行用于局部屏幕ACK命中${BRACKETED_PASTE_END}`,
    );
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");

    const minWaitMs = getPasteSubmitMinWaitMs({ providerId: "codex", terminalMode: "pwsh" as any, textLength: text.length });
    await vi.advanceTimersByTimeAsync(minWaitMs);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");

    snapshotText = "第二行用于局部屏幕ACK命中";
    hostPty.emitData("pty-codex-short-multi", "输入区已显示正文尾部");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");
    await vi.advanceTimersByTimeAsync(119);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-short-multi", "\r");
    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-short-multi", "\r");

    await sending;
    tm.disposeAll(false);
  });

  it.each([
    ["codex", "中文末行在窄终端折行", "› ", ["第一步先看日志", "请核对输入框折行以后的回显内容，", "确认完整后立即提交，不要把正文留在输入框里。"], "第一步先看日志\n请核对输入框折行以后的回显内容，确认完整后立即提交，不要把正文留在输入框里。"],
    ["codex", "末尾是多个短行", "› ", ["按下面的结果继续处理", "", "{", "  a: [", "    1", "  ]", "}"], "按下面的结果继续处理\n\n{\n\ta: [\n\t\t1\n\t]\n}"],
    ["claude", "中文末行在窄终端折行", "❯ ", ["一", "二", "三", "四", "五", "请核对输入框折行以后的回显内容，", "确认完整后立即提交。"], "一\n二\n三\n四\n五\n请核对输入框折行以后的回显内容，确认完整后立即提交。"],
    // 物理行会裁掉尾部空格，空输入框只剩提示符本身。
    ["codex", "空提示符没有尾空格", "› ", ["第一步先看日志", "请核对输入框折行以后的回显内容，", "确认完整后立即提交。"], "第一步先看日志\n请核对输入框折行以后的回显内容，确认完整后立即提交。", "›"],
    ["codex", "Ultra 档空提示符没有尾空格", "» ", ["第一步先看日志", "请核对输入框折行以后的回显内容，", "确认完整后立即提交。"], "第一步先看日志\n请核对输入框折行以后的回显内容，确认完整后立即提交。", "»"],
    ["claude", "空提示符没有尾空格", "❯ ", ["一", "二", "三", "四", "五", "请核对输入框折行以后的回显内容，", "确认完整后立即提交。"], "一\n二\n三\n四\n五\n请核对输入框折行以后的回显内容，确认完整后立即提交。", "❯"],
    ["claude", "大于号提示符后有提示文字", "> ", ["一", "二", "三", "四", "五", "请核对输入框折行以后的回显内容，", "确认完整后立即提交。"], "一\n二\n三\n四\n五\n请核对输入框折行以后的回显内容，确认完整后立即提交。"],
    ["claude", "大于号空提示符且正文末行是引用", "> ", ["一", "二", "三", "四", "请按下面这句引用处理", "> 好"], "一\n二\n三\n四\n请按下面这句引用处理\n> 好", ">"],
  ])("%s %s时，只按本次回显提交一次，不把上一条相同消息当作回显", async (providerId, _name, prompt, rows, text, idle = prompt + "提示文字") => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const sent = rows.map((row, i) => (i ? "  " : prompt) + row);
    let input = [idle];
    adapter.readCursorTextSnapshot.mockImplementation(({ linesBefore }: { linesBefore: number }) => ({
      bufferType: "alternate", text: [...sent, "", "• 好的", "", ...input].slice(-linesBefore - 1).join("\n"),
    }));
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const sending = tm.sendTextAndEnter("tab", text, { providerId, terminalMode: "pwsh" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    input = sent;
    await vi.advanceTimersByTimeAsync(1000);
    expect(await sending).toBe(true);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(1);
    tm.disposeAll(false);
  });

  const repeatedTail = "第一行mnopqrstuvwxyz0123456789\nabcdefghijklmnopqrstuvwxyz0123456789";
  const pending = "- 等待人工确认结果";
  const rule = "─".repeat(40);
  const topRule = "─── ↑ 9 more ".padEnd(40, "─");
  const old = ["❯ 一", "  二", "  三", "  四", "  第一行mnopqrstuvwxyz0123456789", "  abcdefghijklmnopqrstuvwxyz0123456789"];
  /** Codex 滚出后在首行最右列画箭头，表情在字符串里比屏幕上少一列。 */
  const marked = (row: string, columns = 40) => "› " + row + " ".repeat(columns - 3 - [...row].reduce((n, c) => n + (c > "\u2e80" ? 2 : 1), 0)) + "↑";
  const middle = "intro\nthese are the previous lines\ncheck this sentence\nmore text\ncheck this sentence";
  const preface = Array.from({ length: 25 }, (_, i) => `前情说明${i}`);
  it.each([
    ["codex", "末行带空格且去空白后很短", "x\na b c d e", ["›"], ["› x", "  a b c d e"]],
    ["codex", "首行结尾与末行相同", repeatedTail, ["› 第一行mnopqrstuvwxyz0123456789"], ["› 第一行mnopqrstuvwxyz0123456789", "  abcdefghijklmnopqrstuvwxyz0123456789"]],
    ["codex", "首行结尾与末行相同且窄屏折行", repeatedTail, ["› 第一行mnopqrstuv", "  wxyz0123456789"], ["› 第一行mnopqrstuv", "  wxyz0123456789", "  abcdefghijklmnop", "  qrstuvwxyz012345", "  6789"]],
    ["codex", "三行完全相同", [pending, pending, pending].join("\n"), ["› " + pending, "  " + pending], ["› " + pending, "  " + pending, "  " + pending]],
    ["codex", "大量重复行超出输入框高度", ["逐条处理下面的清单", ...Array(40).fill(pending)].join("\n"), ["› 逐条处理下面的清单", ...Array(5).fill("  " + pending)], ["› " + pending, ...Array(17).fill("  " + pending)]],
    ["codex", "开头已滚出且只显示到前一处相同片段", [...preface, repeatedTail].join("\n"), ["› 前情说明15", ...preface.slice(16).map(v => "  " + v), "  第一行mnopqrstuvwxyz0123456789"], ["› 前情说明16", ...preface.slice(17).map(v => "  " + v), "  第一行mnopqrstuvwxyz0123456789", "  abcdefghijklmnopqrstuvwxyz0123456789"]],
    ["codex", "无边线的输入框放不下大量重复行", ["逐条处理下面的清单", ...Array(40).fill(pending)].join("\n"), ["› 逐条处理下面的清单", ...Array(5).fill("  " + pending)], ["› " + pending, ...Array(17).fill("  " + pending)], ""],
    ["codex", "开头已滚出且相同片段后仍有正文", middle, ["› check this sentence", "  more text"], ["› more text", "  check this sentence"]],
    ["codex", "无边线且相同片段后仍有正文", middle, ["› check this sentence", "", "  more text"], ["› more text", "  check this sentence"], ""],
    ["claude", "开头已滚出且相同片段后仍有正文", "zero\n" + middle, ["❯ check this sentence", "  more text"], ["❯ more text", "  check this sentence"]],
    // 以下画面照真实 Codex 0.180 和 Claude 2.1.358 的画法，边线与终端同宽。
    ["codex", "开头已滚出且停在末尾换行处", ["开头", ...Array(20).fill("- 等待确认")].join("\n"), [marked("- 等待确认"), ...Array(6).fill("  - 等待确认"), ""], [marked("- 等待确认"), ...Array(7).fill("  - 等待确认")], rule],
    ["codex", "每行恰好占满而多出空行", ["开头", ...Array(9).fill("y".repeat(37))].join("\n"), [marked(""), "  " + "y".repeat(37), "", "  " + "y".repeat(37), "", ""], [marked("y".repeat(37)), "", "  " + "y".repeat(37), "", "  " + "y".repeat(37), ""], rule],
    ["codex", "末行只写了一半", ["开头", ...Array(9).fill("y".repeat(50))].join("\n"), [marked("y".repeat(37)), "  " + "y".repeat(13), "  " + "y".repeat(37), "  " + "y".repeat(13), "  " + "y".repeat(13)], [marked("y".repeat(13)), "  " + "y".repeat(37), "  " + "y".repeat(13), "  " + "y".repeat(37), "  " + "y".repeat(13)], rule],
    ["codex", "正文自带箭头和表情", ["开头", ...Array(20).fill("✅ 向上 ↑")].join("\n"), ["› 开头", "  ✅ 向上 ↑", "  ✅ 向上 ↑"], [marked("✅ 向上 ↑", 39), ...Array(5).fill("  ✅ 向上 ↑")], rule],
    ["claude", "滚出后不画提示符且上方有相同旧消息", "一\n二\n三\n四\n" + repeatedTail, [...old, "● 好的", topRule, "  四", "  第一行mnopqrstuvwxyz0123456789", rule], [...old, "● 好的", topRule, "  第一行mnopqrstuvwxyz0123456789", "  abcdefghijklmnopqrstuvwxyz0123456789", rule], ""],
    ["claude", "首行结尾与末行相同", "一\n二\n三\n四\n" + repeatedTail, ["❯ 一", "  二", "  三", "  四", "  第一行mnopqrstuvwxyz0123456789"], ["❯ 一", "  二", "  三", "  四", "  第一行mnopqrstuvwxyz0123456789", "  abcdefghijklmnopqrstuvwxyz0123456789"]],
    ["gemini", "末行带空格且去空白后很短", "x\na b c d e", [" >   Type your message or @path/to/file"], [" > x", "   a b c d e"]],
    ["antigravity", "末行带空格且去空白后很短", "x\na b c d e", [">"], ["> x", "  a b c d e"]],
    ["antigravity", "多个短行超出读取范围", "按以下处理\n甲\n乙\n丙\n丁", [">"], ["> 按以下处理", "  甲", "  乙", "  丙", "  丁"]],
    ["grok", "末行带空格且去空白后很短", "x\na b c d e", ["❯"], ["❯ x", "  a b c d e"]],
  ])("%s %s时，状态刷新和部分回显都不回车，完整回显后只提交一次", async (providerId, _name, text, partial, complete, footer = "──────") => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    let input: string[] = [];
    adapter.readCursorTextSnapshot.mockImplementation(({ linesBefore }: { linesBefore: number }) => ({
      bufferType: "alternate", text: [...["• 好的", "", ...input].slice(-linesBefore - 1), footer].join("\n"),
    }));
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const sending = tm.sendTextAndEnter("tab", text, { providerId, terminalMode: "pwsh" });
    // Grok 先处理附件再订阅输出，等粘贴开始后再模拟刷新。
    await vi.advanceTimersByTimeAsync(0);
    input = partial;
    host.emitData("tty", "状态刷新");
    await vi.advanceTimersByTimeAsync(1500);
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    input = complete;
    host.emitData("tty", "正文回显");
    await vi.advanceTimersByTimeAsync(1500);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(1);
    expect(await sending).toBe(true);
    tm.disposeAll(false);
  });

  it("开头已滚出时，画面还在变化就不回车，静止后只提交一次", async () => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const text = ["开头", ...Array(12).fill("- 甲\n- 等待确认")].join("\n");
    let input = ["›"];
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ bufferType: "alternate", text: [...input, rule].join("\n") }));
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const sending = tm.sendTextAndEnter("tab", text, { providerId: "codex", terminalMode: "pwsh" });
    // 慢机逐段重画，每一帧都恰好像是正文结尾。
    for (const rows of [3, 5, 7, 9]) {
      input = Array.from({ length: rows }, (_, i) => (i % 2 ? "  - 甲" : i ? "  - 等待确认" : marked("- 等待确认")));
      await vi.advanceTimersByTimeAsync(320);
      expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(1);
    expect(await sending).toBe(true);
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
    await vi.runAllTimersAsync();
    expect(hostPty.write.mock.calls).toEqual([
      ["pty-codex-no-adapter", `${BRACKETED_PASTE_START}你好\x1b\r\x1b\r  牛号\x1b\r你好\x1b\r尾行\x1b\r${BRACKETED_PASTE_END}`],
    ]);

    hostPty.write.mockClear();
    const sending = tm.sendTextAndEnter("tab-codex-no-adapter", text, { providerId: "codex", terminalMode });
    expect(hostPty.write.mock.calls).toEqual([
      ["pty-codex-no-adapter", `${BRACKETED_PASTE_START}你好\x1b\r\x1b\r  牛号\x1b\r你好\x1b\r尾行${BRACKETED_PASTE_END}`],
    ]);
    hostPty.emitData("pty-codex-no-adapter", "尾行");
    await vi.runAllTimersAsync();
    expect(hostPty.write.mock.calls).toHaveLength(2);
    expect(hostPty.write.mock.calls[1]).toEqual(["pty-codex-no-adapter", "\r"]);
    await sending;
    tm.disposeAll(false);
  });

  it.each(["codex", "claude"])("%s 同步粘贴完成后没有第二次回车，异常也不补写", async providerId => {
    vi.useFakeTimers();
    const adapter = createAdapterStub();
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host, {});
    tm.ensurePersistentContainer("tab");
    tm.setPty("tab", "tty");
    const options = { providerId, terminalMode: providerId === "codex" ? "wsl" as const : "pwsh" as const };
    await tm.sendTextAndEnter("tab", "短文", options);
    adapter.paste.mockImplementationOnce(() => { throw new Error("partial"); });
    await expect(tm.sendTextAndEnter("tab", "短文", options)).rejects.toThrow("partial");
    await vi.advanceTimersByTimeAsync(2000);
    expect(host.write.mock.calls).toEqual([["tty", BRACKETED_PASTE_START + "短文" + BRACKETED_PASTE_END], ["tty", "\r"]]);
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
    const sending = tm.sendTextAndEnter("tab-codex-wsl", text, options);
    expect(adapter.paste.mock.calls).toEqual([[text], [text]]);
    await vi.runAllTimersAsync();
    expect(hostPty.write.mock.calls.filter(([, data]) => data === "\r")).toEqual([["pty-codex-wsl", "\r"]]);
    await sending;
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
    const sending = tm.sendTextAndEnter("tab-claude-ack", text, { providerId: "claude", terminalMode: "pwsh" as any });

    expect(adapter.paste).toHaveBeenCalledWith(text);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    hostPty.emitData("pty-claude-ack", "Claude 仍在处理粘贴内容");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    snapshotText = "[Pasted text #1 +583 lines]";
    hostPty.emitData("pty-claude-ack", "输入区已显示占位符");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    hostPty.emitData("pty-claude-ack", "Claude 继续刷新状态");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      await vi.advanceTimersByTimeAsync(remainMinWaitMs - 1);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-claude-ack", "\r");
      await vi.advanceTimersByTimeAsync(1);
    }

    expect(hostPty.write).toHaveBeenCalledWith("pty-claude-ack", "\r");

    await sending;
    tm.disposeAll(false);
  });

  it.each(["linesBefore", "linesAfter"] as const)("Gemini 分块按整条行数确认，覆盖隐藏光标两侧的输入框 %s", async (side) => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    let marker = "";
    adapter.readCursorTextSnapshot.mockImplementation((opts: Record<string, number>) => ({ text: opts[side] >= 4 ? marker : "" }));
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const sending = tm.sendTextAndEnter("tab", Array(10).fill("x".repeat(100)).join("\n"), { providerId: "gemini", terminalMode: "wsl" });
    marker = "[Pasted Text: 9 lines]";
    await vi.advanceTimersByTimeAsync(3000);
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    marker = "[Pasted Text: 10 lines]";
    await vi.advanceTimersByTimeAsync(1300);
    expect(await sending).toBe(true);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(1);
    tm.disposeAll(false);
  });

  it.each([true, false])("Gemini 分块比预计慢时，从实际写完后等待回显，是否有新提示 %s", async visible => {
    vi.useFakeTimers();
    const host = createHostPtyStub();
    const adapter: any = createAdapterStub();
    let marker = "";
    adapter.readCursorTextSnapshot.mockImplementation(() => ({ text: marker }));
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    vi.spyOn(tm as any, "pasteGeminiChunks").mockImplementation(() => new Promise<void>(resolve => window.setTimeout(resolve, 7000)));
    const sending = tm.sendTextAndEnter("tab", "x".repeat(1000), { providerId: "gemini", terminalMode: "wsl" });
    const done = visible ? expect(sending).resolves.toBe(true) : expect(sending).rejects.toThrow("paste-timeout");
    await vi.advanceTimersByTimeAsync(8000);
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    if (visible) marker = "[Pasted Text: 1000 chars]";
    await vi.advanceTimersByTimeAsync(3000);
    await done;
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(visible ? 1 : 0);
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
    const sending = tm.sendTextAndEnter("tab-gemini-ack", text, { providerId: "gemini" });

    hostPty.emitData("pty-gemini-ack", "模型仍在持续输出");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    snapshotText = "[Pasted Text: 6 lines]";
    hostPty.emitData("pty-gemini-ack", "输出还在继续");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    hostPty.emitData("pty-gemini-ack", "输出继续刷新");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      await vi.advanceTimersByTimeAsync(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");
    }

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-ack", "\r");

    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-ack", "\r");

    await sending;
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
    const sending = tm.sendTextAndEnter("tab-antigravity-ack", text, { providerId: "antigravity" });

    hostPty.emitData("pty-antigravity-ack", "模型仍在持续输出");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    snapshotText = "[Pasted Text: 6 lines]";
    hostPty.emitData("pty-antigravity-ack", "输出还在继续");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    hostPty.emitData("pty-antigravity-ack", "输出继续刷新");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      await vi.advanceTimersByTimeAsync(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");
    }

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-antigravity-ack", "\r");

    await sending;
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
    const sending = tm.sendTextAndEnter("tab-gemini-raw-tail", text, { providerId: "gemini" });

    hostPty.emitData("pty-gemini-raw-tail", "模型仍在输出");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    snapshotText = "仍在运行\n最后一行用于 ACK 命中 1234567890";
    hostPty.emitData("pty-gemini-raw-tail", "输出继续");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    hostPty.emitData("pty-gemini-raw-tail", "输出继续刷新");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      await vi.advanceTimersByTimeAsync(remainMinWaitMs);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");
    }

    await vi.advanceTimersByTimeAsync(GEMINI_PASTE_ENTER_DELAY_MS - 1);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-gemini-raw-tail", "\r");

    await sending;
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
    const sending = tm.sendTextAndEnter("tab-codex-ack", text, { providerId: "codex", terminalMode: "pwsh" as any });

    hostPty.emitData("pty-codex-ack", "模型持续输出");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");

    snapshotText = "[Pasted Content 1201 chars]";
    hostPty.emitData("pty-codex-ack", "输出继续");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");

    hostPty.emitData("pty-codex-ack", "输出继续刷新");
    await vi.advanceTimersByTimeAsync(40);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");

    const remainMinWaitMs = Math.max(0, minWaitMs - 120);
    if (remainMinWaitMs > 0) {
      await vi.advanceTimersByTimeAsync(remainMinWaitMs - 1);
      expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");
      await vi.advanceTimersByTimeAsync(1);
    }

    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");
    await vi.advanceTimersByTimeAsync(39);
    expect(hostPty.write).not.toHaveBeenCalledWith("pty-codex-ack", "\r");
    await vi.advanceTimersByTimeAsync(1);
    expect(hostPty.write).toHaveBeenCalledWith("pty-codex-ack", "\r");

    await sending;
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

  it.each([" ", ""])("Grok 全屏折行的边框和滚动条不打断末段确认，原始间隔 %j", async gap => {
    vi.useFakeTimers();
    const adapter: any = createAdapterStub();
    const host = createHostPtyStub();
    let screen = "";
    adapter.readCursorTextSnapshot.mockImplementation(({ physicalLines }: { physicalLines?: boolean }) => ({
      bufferType: "alternate", text: physicalLines ? screen : screen.replace("\n", ""),
    }));
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const first = "a".repeat(60), last = "b".repeat(55) + "END";
    const sending = tm.sendTextAndEnter("tab", first + gap + last, { providerId: "grok", terminalMode: "cmd" });
    screen = "  │   " + first + "   ▂ │  \n  │   " + last.slice(0, -1) + "  █ │  ";
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.write).not.toHaveBeenCalledWith("tty", "\r");
    screen = screen.replace("EN ", "END ");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await sending).toBe(true);
    expect(host.write.mock.calls.filter(([, key]) => key === "\r")).toHaveLength(1);
    tm.disposeAll(false);
  });

  it.each(["pwsh", "cmd"] as const)("%s 下 Grok 带图长多行缺乏安全核对，粘贴前保留原文", async terminalMode => {
    const adapter = createAdapterStub();
    const host = createHostPtyStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const tm = new TerminalManager(() => "tty", host as any, {});
    tm.ensurePersistentContainer("tab");
    const text = Array(39).fill("a".repeat(105)).join("\n");
    await expect(tm.sendTextAndEnter("tab", text, { providerId: "grok", terminalMode, attachmentPaths: ["sample.png"] })).rejects.toThrow("grok-picture");
    expect(adapter.paste).not.toHaveBeenCalled();
    expect(host.write).not.toHaveBeenCalled();
    tm.disposeAll(false);
  });

  it.each([false, true])("Codex 码点预检只在版本有证据且超限时拦截，忙时 %s", async duringTurn => {
    const host = createHostPtyStub();
    const adapter = createAdapterStub();
    createTerminalAdapterMock.mockReturnValue(adapter);
    const draft = vi.fn(async () => ({ ok: false, error: "uncertain" }));
    for (const maxPromptPoints of [1048576, undefined]) {
      const tm = new TerminalManager(() => "tty", { ...host, draft, codexTranscriptJump: async () => ({ ok: true, supported: true, maxPromptPoints }) } as any);
      tm.setPty("tab", "tty");
      host.write.mockClear();
      const opts = { providerId: "codex", terminalMode: "cmd" as const, duringTurn };
      const exact = "😀".repeat(100) + "a".repeat(1048476);
      await expect(tm.sendTextAndEnter("tab", exact, opts)).rejects.toThrow("editor-busy");
      await expect(tm.sendTextAndEnter("tab", exact + "中", opts)).rejects.toThrow(maxPromptPoints ? "codex-limit" : "editor-busy");
      expect(host.write).not.toHaveBeenCalled();
      tm.disposeAll(false);
    }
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

    expect(adapter.paste.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "X:\\fixture\\first.png",
      "X:\\fixture\\second.png",
      "请处理图片",
    ]);

    hostPty.emitData("pty-grok-images", "请处理图片");
    await vi.advanceTimersByTimeAsync(2500);
    await sendPromise;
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
