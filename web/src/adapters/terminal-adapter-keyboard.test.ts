// @vitest-environment jsdom

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalAdapterAPI } from "./TerminalAdapter";
import type { Terminal } from "@xterm/xterm";
import * as clipboard from "@/lib/clipboard";
import type { TerminalMode } from "@/lib/shell";
import { PROGRAM_STATUS_CAPABILITY_REPLY } from "@/lib/terminal-program-status";

vi.mock("@/i18n/setup", () => ({
  default: { t: (key: string) => key },
}));

describe("TerminalAdapter（真实 xterm 键盘输入）", () => {
  let createTerminalAdapter: typeof import("./TerminalAdapter").createTerminalAdapter;
  let Xterm: typeof Terminal;
  let term: Terminal;
  let adapter: TerminalAdapterAPI;
  let textarea: HTMLTextAreaElement;
  let providerId: string;
  let terminalMode: TerminalMode;
  let outbound: string[];

  beforeAll(async () => {
    // xterm 在加载模块时也会探测画布，需在动态导入前提供替身。
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    ({ createTerminalAdapter } = await import("./TerminalAdapter"));
    ({ Terminal: Xterm } = await import("@xterm/xterm"));
    canvas.mockRestore();
  });

  beforeEach(() => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: false,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })));
    // jsdom 没有画布；保留真实 xterm 的按键处理与 onData 链路。
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    providerId = "codex";
    terminalMode = "windows";
    outbound = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    adapter = createTerminalAdapter({ getProviderId: () => providerId, getTerminalMode: () => terminalMode });
    const open = vi.spyOn(Xterm.prototype, "open");
    adapter.mount(host);
    term = open.mock.contexts[0] as Terminal;
    adapter.onData((data) => outbound.push(data));
    textarea = host.querySelector("textarea")!;
    textarea.focus();
  });

  afterEach(() => {
    adapter?.dispose();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** 把完整按键生命周期送入真实 xterm 的输入框。 */
  function pressKey(key: string, keyCode: number, modifiers: KeyboardEventInit = {}): KeyboardEvent {
    const init = { key, keyCode, bubbles: true, cancelable: true, ...modifiers };
    const down = new KeyboardEvent("keydown", init);
    textarea.dispatchEvent(down);
    textarea.dispatchEvent(new KeyboardEvent("keyup", init));
    return down;
  }

  /** 等待真实终端写入完成，避免在模式尚未生效时点击滚动按钮。 */
  async function renderTerminal(text: string): Promise<void> {
    adapter.write(text);
    await vi.waitFor(() => expect(adapter.hasPendingWriteWork?.()).toBe(false));
  }

  it.each([
    ["windows", "'C:\\example\\录屏 01.mp4'"],
    ["wsl", "'/mnt/c/example/录屏 01.mp4'"],
  ] as const)("在 %s 终端粘贴引用路径，阻止文件名重复插入且不提交", async (mode, expected) => {
    terminalMode = mode;
    vi.spyOn(clipboard, "readClipboardFiles").mockResolvedValue({ ok: true, paths: ["C:\\example\\录屏 01.mp4"] });
    const readText = vi.spyOn(clipboard, "readTextCrossPlatform").mockResolvedValue("录屏 01.mp4");
    const key = pressKey("v", 86, { ctrlKey: true });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "录屏 01.mp4" } });
    textarea.dispatchEvent(paste);
    await vi.waitFor(() => expect(outbound).toEqual([expected]));
    expect(key.defaultPrevented).toBe(true);
    expect(paste.defaultPrevented).toBe(true);
    expect(readText).not.toHaveBeenCalled();
  });

  it("终端右键粘贴复用文件读取，文件列表为空时仍可粘贴普通文本", async () => {
    const readFiles = vi.spyOn(clipboard, "readClipboardFiles").mockResolvedValue({ ok: true, paths: [] });
    vi.spyOn(clipboard, "readTextCrossPlatform").mockResolvedValue("粘贴文本");
    textarea.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    const paste = Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "terminal:ctx.paste");
    expect(paste).toBeDefined();
    paste!.click();
    await vi.waitFor(() => expect(outbound).toEqual(["粘贴文本"]));
    expect(readFiles).toHaveBeenCalledOnce();
  });

  /** 从终端屏幕按顺序触发右键和菜单。 */
  function openRightClickMenu(): void {
    const screen = term.element!.querySelector(".xterm-screen")!;
    for (const type of ["mousedown", "mouseup", "contextmenu"])
      screen.dispatchEvent(new MouseEvent(type, { button: 2, buttons: type === "mousedown" ? 2 : 0, bubbles: true, cancelable: true }));
  }

  it.each(["", "\x1b[?1003;1006h"])("右键复制前保留 xterm 选区（鼠标模式 %j）", async (mode) => {
    const copy = vi.spyOn(clipboard, "copyTextCrossPlatform").mockResolvedValue(true);
    const mouse = (term as any)._core._mouseService;
    vi.spyOn(mouse, "getMouseReportCoords").mockReturnValue({ col: 1, row: 0, x: 8, y: 0 });
    await renderTerminal(`selected text${mode}`);
    term.select(0, 0, 8);
    term.element!.querySelector(".xterm-screen")!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    openRightClickMenu();
    expect(term.getSelection()).toBe("selected");
    expect(outbound).toEqual([]);
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "terminal:ctx.copy")!.click();
    expect(copy).toHaveBeenCalledWith("selected", { preferBrowser: true });

    term.clearSelection();
    openRightClickMenu();
    expect(outbound).toEqual(mode ? ["\x1b[<2;2;1M", "\x1b[<2;2;1m"] : []);
  });

  it.each([
    ["codex", "\x1b[7m", true],
    ["codex", "\x1b[7m", false],
    ["claude", "\x1b[48;2;38;79;120m", true],
    ["claude", "\x1b[48;2;38;79;120m", false],
  ] as const)("右键只复制 %s 本次拖选的高亮（样式 %j，新高亮 %s）", async (provider, highlight, newSelection) => {
    providerId = provider;
    const copy = vi.spyOn(clipboard, "copyTextCrossPlatform").mockResolvedValue(true);
    const mouse = (term as any)._core._mouseService;
    const coords = vi.spyOn(mouse, "getCoords").mockReturnValue([1, 1]);
    vi.spyOn(mouse, "getMouseReportCoords").mockReturnValue({ col: 1, row: 0, x: 8, y: 0 });
    const plain = "native text";
    const highlighted = `${highlight}native\x1b[0m text`;
    await renderTerminal(`\x1b[?1049h\x1b[?1003;1006h${newSelection ? plain : highlighted}`);
    const screen = term.element!.querySelector(".xterm-screen")!;
    screen.dispatchEvent(new MouseEvent("mousedown", { button: 0, buttons: 1, bubbles: true }));
    coords.mockReturnValue([7, 1]);
    screen.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
    if (newSelection) await renderTerminal(`\r${highlighted}`);

    expect(term.hasSelection()).toBe(false);
    outbound.length = 0;
    openRightClickMenu();
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "terminal:ctx.copy")!.click();
    expect(outbound).toEqual(newSelection ? [] : ["\x1b[<2;2;1M", "\x1b[<2;2;1m"]);
    if (!newSelection) {
      expect(copy).not.toHaveBeenCalled();
      return;
    }
    expect(copy).toHaveBeenCalledWith("native", { preferBrowser: true });

    // 再拖同一区域时，引擎可能保留上次渲染的高亮。
    coords.mockReturnValue([1, 1]);
    screen.dispatchEvent(new MouseEvent("mousedown", { button: 0, buttons: 1, bubbles: true }));
    coords.mockReturnValue([7, 1]);
    screen.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
    openRightClickMenu();
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "terminal:ctx.copy")!.click();
    expect(copy.mock.calls.map(([text]) => text)).toEqual(["native", "native"]);
  });

  it.each([
    ["https://example.com/path", "https://example.com/path"],
    ["\x1b]8;;https://example.org/target\x1b\\标签\x1b]8;;\x1b\\", "https://example.org/target"],
  ])("右键复制终端链接目标 %j", async (display, url) => {
    const copy = vi.spyOn(clipboard, "copyTextCrossPlatform").mockResolvedValue(true);
    const mouse = (term as any)._core._mouseService;
    vi.spyOn(mouse, "getCoords").mockReturnValue([1, 1]);
    await renderTerminal(`${display}  结尾`);
    openRightClickMenu();
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "terminal:ctx.copyLink")!.click();
    expect(copy).toHaveBeenCalledWith(url, { preferBrowser: true });
  });

  it("读取输入行时可排除自动折行的全宽分隔线", async () => {
    await renderTerminal("─".repeat(term.cols) + "› Build anything");
    expect(adapter.readCursorTextSnapshot?.()?.text).toContain("─");
    expect(adapter.readCursorTextSnapshot?.({ physicalLines: true })?.text.trim()).toBe("› Build anything");
  });

  it("缩窄终端后，模型切换只读取屏内的提示、命令回显和最右侧草稿", async () => {
    adapter.resizeTo!({ cols: 120, rows: 24 });
    await renderTerminal("\x1b[?1049h" + "─".repeat(120));
    adapter.resizeTo!({ cols: 80, rows: 24 });
    // 只重绘可见的 80 列，最后一例的汉字占两列。
    for (const input of ["› Ask Codex to do anything".padEnd(80), "› /model --reasoning=high".padEnd(80), "› ".padEnd(78) + "字"]) {
      await renderTerminal("\r" + input);
      const snapshot = adapter.readCursorTextSnapshot!({ physicalLines: true });
      expect(snapshot?.lines[0].trimEnd()).toBe(input.trimEnd());
      expect(snapshot?.text.trimEnd()).toBe(input.trimEnd());
    }
  });

  it("解析输出和实际改变列宽会更新屏幕版本，只读快照保持版本", async () => {
    const before = adapter.getScreenRevision!();
    await renderTerminal("ready");
    const parsed = adapter.getScreenRevision!();
    expect(parsed).toBeGreaterThan(before);
    expect(adapter.readCursorTextSnapshot?.()?.text).toContain("ready");
    expect(adapter.getScreenRevision!()).toBe(parsed);
    adapter.resizeTo!({ cols: 93, rows: 25 });
    expect(adapter.getScreenRevision!()).toBeGreaterThan(parsed);
  });

  it("停帧时连续到达的短输出仍按顺序解析，终端能力询问只回复一次", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    adapter.write("first");
    adapter.write(" second\x1b[");
    adapter.write("c");
    await vi.waitFor(() => expect(adapter.hasPendingWriteWork?.()).toBe(false));
    expect(adapter.readCursorTextSnapshot?.()?.text).toContain("first second");
    expect(outbound).toEqual(["\x1b[?1;2c"]);
  });

  it("真实 xterm 回应 Claude 状态探测，并解析逐字分片的主任务完成状态", async () => {
    providerId = "claude";
    await renderTerminal("\x1b]7501;?\x1b\\");
    expect(outbound).toEqual([PROGRAM_STATUS_CAPABILITY_REPLY]);
    const report = "\x1b]7501;state=done:app=claude-code:msg=5Lu75Yqh5a6M5oiQ\x07";
    for (const char of report) await renderTerminal(char);
    expect(adapter.readProgramStatus?.()).toMatchObject({ state: "done", message: "任务完成", id: "" });
    // 带 id 的子任务及其它程序不能替换主会话记录。
    await renderTerminal("\x1b]7501;state=working:id=agent-1:app=claude-code\x1b\\");
    await renderTerminal("\x1b]7501;state=error:app=another-program\x07");
    await renderTerminal("\x1b]7501;state=clear:id=agent-1\x07");
    expect(adapter.readProgramStatus?.()?.state).toBe("done");
    await renderTerminal("\x1b]7501;state=clear\x07");
    expect(adapter.readProgramStatus?.()).toBeNull();
  });

  it("其它引擎不启用 Claude 状态探测，普通文字不能伪造协议事件", async () => {
    await renderTerminal("\x1b]7501;?\x07");
    expect(outbound).toEqual([]);
    providerId = "claude";
    await renderTerminal("7501;state=done:app=claude-code");
    expect(adapter.readProgramStatus?.()).toBeNull();
  });

  it("新版 Codex 的上下滚动按钮通过输入链路跳转历史端点", async () => {
    await renderTerminal("\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[20;1H› Ask Codex to do anything");
    outbound.length = 0;
    adapter.scrollToTop();
    adapter.scrollToBottom();
    expect(outbound).toEqual(["\x1b[1;5H", "\x1b[1;5F"]);
  });

  it("Codex 输入框紧接铺满屏幕的边框时仍能跳到首尾", async () => {
    await renderTerminal("\x1b[?1049h\x1b[?1003h\x1b[10;1H" + "─".repeat(term.cols)
      + "› Ask Codex to do anything\x1b[22;1H");
    expect(term.buffer.active.getLine(10)?.isWrapped).toBe(true);
    outbound.length = 0;
    adapter.scrollToTop();
    adapter.scrollToBottom();
    expect(outbound).toEqual(["\x1b[1;5H", "\x1b[1;5F"]);
  });

  it.each(["shell", "grok"])("%s 全屏界面的滚动按钮不发送历史跳转键", async (provider) => {
    providerId = provider;
    await renderTerminal("\x1b[?1049h\x1b[?1003h\x1b[20;1H› Ask Codex to do anything");
    outbound.length = 0;
    adapter.scrollToTop();
    adapter.scrollToBottom();
    expect(outbound).toEqual([]);
  });

  it.each(["gemini", "antigravity"])("%s 全屏时发送原生跳转键，普通屏幕由 xterm 滚动", async (provider) => {
    providerId = provider;
    await renderTerminal("line\r\n".repeat(80));
    outbound.length = 0;
    adapter.scrollToTop();
    expect(adapter.getScrollSnapshot?.()).toMatchObject({ viewportY: 0, isAtBottom: false });
    adapter.scrollToBottom();
    expect(adapter.getScrollSnapshot?.()?.isAtBottom).toBe(true);
    expect(outbound).toEqual([]);

    await renderTerminal("\x1b[?1049h");
    adapter.scrollToBottom({ followOutput: true, source: "history-resume" });
    expect(outbound).toEqual([]);
    adapter.scrollToTop();
    adapter.scrollToBottom();
    pressKey("Home", 36, { ctrlKey: true });
    pressKey("End", 35, { ctrlKey: true });
    expect(outbound).toEqual(["\x1b[1;5H", "\x1b[1;5F", "\x1b[1;5H", "\x1b[1;5F"]);
  });

  it.each([
    ["开启鼠标报告", "\x1b[?1003h\x1b[?1006h"],
    ["关闭鼠标报告", ""],
  ])("Claude 全屏历史在%s时，按钮和键盘都发送原生端点跳转键", async (_label, mouseMode) => {
    providerId = "claude";
    await renderTerminal(`\x1b[?1049h${mouseMode}\x1b[20;1H❯ 尚未发送的草稿`);
    outbound.length = 0;

    adapter.scrollToTop();
    adapter.scrollToBottom();
    pressKey("Home", 36, { ctrlKey: true });
    pressKey("End", 35, { ctrlKey: true });

    expect(outbound).toEqual(["\x1b[1;5H", "\x1b[1;5F", "\x1b[1;5H", "\x1b[1;5F"]);
    expect(adapter.readCursorTextSnapshot?.()?.text).toContain("尚未发送的草稿");
  });

  it("Claude 执行中没有输入框时仍能跳转，持续滚底请求只发送一次且不抢焦点", async () => {
    providerId = "claude";
    await renderTerminal("\x1b[?1049h\x1b[?1003h\x1b[20;1Hesc to interrupt");
    outbound.length = 0;
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    adapter.scrollToTop();
    adapter.scrollToBottom({ followOutput: true, source: "history-resume" });
    await renderTerminal("\r\nmore output");

    expect(outbound).toEqual(["\x1b[1;5H", "\x1b[1;5F"]);
    expect(document.activeElement).toBe(input);
  });

  it("Claude 普通缓冲区继续滚动真实历史，进出全屏后立即切换行为", async () => {
    providerId = "claude";
    await renderTerminal(Array.from({ length: 80 }, (_, i) => `line ${i}\r\n`).join(""));
    outbound.length = 0;

    adapter.scrollToTop();
    expect(adapter.getScrollSnapshot?.()).toMatchObject({ viewportY: 0, isAtBottom: false });
    adapter.scrollToBottom();
    expect(adapter.getScrollSnapshot?.()?.viewportY).toBeGreaterThan(0);
    expect(adapter.getScrollSnapshot?.()?.isAtBottom).toBe(true);
    expect(outbound).toEqual([]);

    await renderTerminal("\x1b[?1049h");
    adapter.scrollToTop();
    adapter.scrollToBottom();
    expect(outbound).toEqual(["\x1b[1;5H", "\x1b[1;5F"]);

    await renderTerminal("\x1b[?1049l");
    outbound.length = 0;
    adapter.scrollToTop();
    expect(adapter.getScrollSnapshot?.()).toMatchObject({ viewportY: 0, isAtBottom: false });
    adapter.scrollToBottom();
    expect(adapter.getScrollSnapshot?.()?.isAtBottom).toBe(true);
    expect(outbound).toEqual([]);
  });

  it("全屏滚动按钮读取最新引擎，切换到其它引擎后停止发送跳转键", async () => {
    await renderTerminal("\x1b[?1049h");
    providerId = "claude";
    adapter.scrollToTop();
    providerId = "shell";
    adapter.scrollToTop();
    adapter.scrollToBottom();
    providerId = "codex";
    adapter.scrollToBottom();
    expect(outbound).toEqual(["\x1b[1;5H"]);
  });

  it("旧版 Codex 普通缓冲区滚动按钮不向会话发送按键", async () => {
    adapter.setCodexTranscriptJump?.(false);
    await renderTerminal(Array.from({ length: 80 }, (_, i) => "line " + i + "\r\n").join(""));
    outbound.length = 0;
    adapter.scrollToTop();
    expect(adapter.getScrollSnapshot?.()).toMatchObject({ viewportY: 0, isAtBottom: false });
    adapter.scrollToBottom();
    expect(adapter.getScrollSnapshot?.()?.isAtBottom).toBe(true);
    expect(outbound).toEqual([]);
  });

  it.each([true, false, undefined])("备用屏幕关闭鼠标报告后按版本处理跳转（支持：%s）", async (supported) => {
    adapter.setCodexTranscriptJump?.(supported);
    await renderTerminal("\x1b[?1049h\x1b[20;1H› 尚未发送的草稿\r\n  ← for agents · ? for shortcuts");
    outbound.length = 0;
    adapter.scrollToTop();
    adapter.scrollToBottom();
    expect(outbound).toEqual(supported === false ? [] : ["\x1b[1;5H", "\x1b[1;5F"]);
    pressKey("Home", 36, { ctrlKey: true });
    pressKey("End", 35, { ctrlKey: true });
    expect(outbound.slice(-2)).toEqual(["\x1b[1;5H", "\x1b[1;5F"]);
  });

  it("新版草稿和持续滚底请求也能跳转，但无输入框的弹窗不注入按键", async () => {
    await renderTerminal("\x1b[?1049h\x1b[?1003h\x1b[20;1H› 尚未发送的草稿");
    outbound.length = 0;
    adapter.scrollToBottom({ followOutput: true, source: "history-resume" });
    expect(outbound).toEqual(["\x1b[1;5F"]);

    await renderTerminal("\x1b[2J\x1b[H› 历史用户输入\r\nSelect a model\r\nGPT-6");
    outbound.length = 0;
    adapter.scrollToTop();
    adapter.scrollToBottom();
    expect(outbound).toEqual([]);
  });

  it("新版键盘上下键和 Ctrl + Home/End 保留原始导航编码", async () => {
    await renderTerminal("\x1b[?1049h\x1b[?1003h\x1b[20;1H› Ask Codex to do anything");
    outbound.length = 0;
    pressKey("ArrowUp", 38);
    pressKey("ArrowDown", 40);
    pressKey("Home", 36, { ctrlKey: true });
    pressKey("End", 35, { ctrlKey: true });
    expect(outbound).toEqual(["\x1b[A", "\x1b[B", "\x1b[1;5H", "\x1b[1;5F"]);
  });

  it("Codex 的 Alt + ↑ 只发送一次 Alt 编码，且阻止浏览器默认动作", () => {
    const event = pressKey("ArrowUp", 38, { altKey: true });

    expect(outbound).toEqual(["\x1b[1;3A"]);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each(["shell", "claude", "gemini", ""])("%s 标签页保留 xterm 原有的 Alt + ↑ 行为", (provider) => {
    providerId = provider;

    pressKey("ArrowUp", 38, { altKey: true });

    expect(outbound).toEqual(["\x1b[1;5A"]);
  });

  it.each([
    ["ArrowUp", 38, {}, "\x1b[A"],
    ["ArrowUp", 38, { ctrlKey: true }, "\x1b[1;5A"],
    ["ArrowUp", 38, { altKey: true, shiftKey: true }, "\x1b[1;4A"],
    ["ArrowUp", 38, { altKey: true, ctrlKey: true }, "\x1b[1;7A"],
    ["ArrowDown", 40, { altKey: true }, "\x1b[1;5B"],
    ["ArrowLeft", 37, { altKey: true }, "\x1b[1;5D"],
    ["ArrowRight", 39, { altKey: true }, "\x1b[1;5C"],
    ["Enter", 13, {}, "\r"],
    ["Escape", 27, {}, "\x1b"],
    ["c", 67, { ctrlKey: true }, "\x03"],
  ] as const)("保留 %s / %j / %j 的原有编码", (key, keyCode, modifiers, expected) => {
    pressKey(key, keyCode, modifiers);

    expect(outbound).toEqual([expected]);
  });

  it("输入法组合期间不注入 Codex 回答快捷键", () => {
    pressKey("ArrowUp", 229, { altKey: true, isComposing: true });

    expect(outbound).toEqual([]);
  });

  it("按键时读取最新引擎，切换后立即恢复默认行为", () => {
    pressKey("ArrowUp", 38, { altKey: true });
    providerId = "shell";
    pressKey("ArrowUp", 38, { altKey: true });

    expect(outbound).toEqual(["\x1b[1;3A", "\x1b[1;5A"]);
  });

  it("Ctrl + V 仍只粘贴一次剪贴板内容", async () => {
    vi.spyOn(clipboard, "readTextCrossPlatform").mockResolvedValue("example text");

    pressKey("v", 86, { ctrlKey: true });

    await vi.waitFor(() => expect(outbound).toEqual(["example text"]));
  });

  it("原生粘贴事件只在真实鼠标报告模式开启时可用，且不产生系统输入", async () => {
    expect(adapter.readNativePasteSequence?.()).toBeNull();
    adapter.write("\x1b[?1003h\x1b[?1006h\x1b[4;8H");
    await vi.waitFor(() => expect(adapter.readNativePasteSequence?.()).toBe("\x1b[<2;8;4M\x1b[<2;8;4m"));
    expect(outbound).toEqual([]);
    adapter.write("\x1b[?1003l");
    await vi.waitFor(() => expect(adapter.readNativePasteSequence?.()).toBeNull());
  });

  it("输入焦点在页面其他输入框时不发送快捷键", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    input.dispatchEvent(new KeyboardEvent("keydown", {
      key: "ArrowUp", keyCode: 38, altKey: true, bubbles: true, cancelable: true,
    }));

    expect(outbound).toEqual([]);
  });

  it("按下 Alt 的矩形选区提示仍然生效，松开后恢复", () => {
    const terminal = textarea.closest(".xterm")!;
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Alt", keyCode: 18, altKey: true, bubbles: true }));
    expect(terminal.classList.contains("column-select")).toBe(true);

    textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "Alt", keyCode: 18, bubbles: true }));
    expect(terminal.classList.contains("column-select")).toBe(false);
    expect(outbound).toEqual([]);
  });
});
