// @vitest-environment jsdom

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalAdapterAPI } from "./TerminalAdapter";
import type { Terminal } from "@xterm/xterm";
import * as clipboard from "@/lib/clipboard";
import type { TerminalMode } from "@/lib/shell";
import { PROGRAM_STATUS_CAPABILITY_REPLY } from "@/lib/terminal-program-status";
import { createCodexReplaySnapshot } from "../../../electron/codex/terminalReplay";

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
  async function renderTerminal(text: string, snapshot?: boolean): Promise<void> {
    adapter.write(text, snapshot);
    await vi.waitFor(() => expect(adapter.hasPendingWriteWork?.()).toBe(false));
  }

  it("区分用户按键和终端自动应答，只收用户输入的订阅不含应答", async () => {
    const all = vi.fn(), userOnly = vi.fn();
    adapter.onData(all);
    adapter.onData(userOnly, true);
    pressKey("Enter", 13);
    await renderTerminal("\x1b[6n");
    pressKey("Enter", 13);
    expect(all.mock.calls).toEqual([["\r", true], ["\x1b[1;1R", false], ["\r", true]]);
    expect(userOnly.mock.calls).toEqual([["\r", true], ["\r", true]]);
  });

  /** 模拟浏览器尚未派发终端写入滚动位置产生的事件。 */
  async function preparePendingScroll(lagRows = 0) {
    await renderTerminal("line\r\n".repeat(80));
    const view = (term as any)._core.viewport;
    const el = term.element!.querySelector<HTMLElement>(".xterm-viewport")!;
    Object.defineProperty(el, "offsetParent", { value: term.element });
    view._currentRowHeight = 23 / 1.5;
    const top = term.buffer.active.viewportY;
    el.scrollTop = (top - lagRows) * view._currentRowHeight;
    view._ignoreNextScrollEvent = true;
    const screen = term.element!.querySelector(".xterm-screen")!;
    return { view, el, screen, top };
  }

  it("小数缩放留下滚动忽略标记时，第一格滚轮仍会移动终端正文", async () => {
    const { view, el, screen, top } = await preparePendingScroll();
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, shiftKey: true, bubbles: true }));
    expect(view._ignoreNextScrollEvent).toBe(true);
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
    el.dispatchEvent(new Event("scroll"));
    expect(term.buffer.active.viewportY).toBe(top - 5);
    view._ignoreNextScrollEvent = true;
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: 80, bubbles: true }));
    el.dispatchEvent(new Event("scroll"));
    expect(term.buffer.active.viewportY).toBe(top);
    expect(outbound).toEqual([]);
  });

  it("贴底时滚动条落后于输出，继续向下滚仍跟随新行", async () => {
    const { el, screen, top } = await preparePendingScroll(12);
    expect(top).toBe(term.buffer.active.baseY);
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: 80, bubbles: true }));
    el.dispatchEvent(new Event("scroll"));
    await renderTerminal("next\r\n");
    expect(term.buffer.active.baseY).toBeGreaterThan(top);
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY);
  });

  /** 填满历史后上翻，保留能核对阅读位置的行号。 */
  async function prepareFullHistory() {
    const { view, el, screen } = await preparePendingScroll();
    await renderTerminal(Array.from({ length: 10000 }, (_, i) => i + "\r\n").join(""));
    const buffer = term.buffer.active;
    expect(buffer.baseY).toBe(10000);
    term.scrollLines(-100);
    return { view, el, screen, buffer };
  }

  it.each([true, false])("历史已满时回看，新增 20 行后向上滚一格仍向前读 5 行，忽略标记=%s", async (ignoreNext) => {
    const { view, el, screen, buffer } = await prepareFullHistory();
    const top = buffer.viewportY;
    const first = Number(buffer.getLine(top)!.translateToString(true));
    // 历史淘汰了最早的 20 行，滚动条仍停在上一帧的位置。
    await new Promise<void>((done) => term.write("next\r\n".repeat(20), done));
    expect(buffer.viewportY).toBe(top - 20);
    expect(view._refreshAnimationFrame).not.toBeNull();
    el.scrollTop = top * view._currentRowHeight;
    view._ignoreNextScrollEvent = ignoreNext;
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
    el.dispatchEvent(new Event("scroll"));
    expect(buffer.getLine(buffer.viewportY)!.translateToString(true)).toBe(String(first - 5));
  });

  it("满历史回看时暂停滚轮，新输出淘汰旧行后仍停在同一段正文", async () => {
    const { el, screen, buffer } = await prepareFullHistory();
    const clock = vi.spyOn(performance, "now").mockReturnValue(10000);
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
    el.dispatchEvent(new Event("scroll"));
    expect(buffer.viewportY).toBe(9895);
    const first = buffer.getLine(buffer.viewportY)!.translateToString(true);
    await renderTerminal("next\r\n".repeat(3));
    expect(buffer.viewportY).toBe(9892);
    expect(buffer.getLine(buffer.viewportY)!.translateToString(true)).toBe(first);
    // 停滚后再执行阅读位置校正，不应写回淘汰前的行号。
    clock.mockReturnValue(10800);
    await new Promise<void>((done) => requestAnimationFrame(() => done()));
    expect(buffer.getLine(buffer.viewportY)!.translateToString(true)).toBe(first);
  });

  it("满历史回看时画布取整导致行高不同，恢复滚动条不挪动正文", async () => {
    term.resize(term.cols, 29);
    const { view, el, buffer } = await prepareFullHistory();
    // 150% 缩放下 29 行的画布取整为 445 像素，滚动仍按每行 23 / 1.5 像素换算。
    const canvasHeight = Math.round(view._currentRowHeight * term.rows);
    (term as any)._core._renderService.dimensions.css.cell.height = canvasHeight / term.rows;
    Object.defineProperties(el, {
      clientHeight: { value: canvasHeight },
      scrollHeight: { value: Math.round(buffer.length * view._currentRowHeight) },
    });
    view.syncScrollArea(true);
    el.dispatchEvent(new Event("scroll"));
    const first = buffer.getLine(buffer.viewportY)!.translateToString(true);
    adapter.restoreScrollSnapshot(adapter.getScrollSnapshot());
    el.dispatchEvent(new Event("scroll"));
    expect(buffer.getLine(buffer.viewportY)!.translateToString(true)).toBe(first);
  });

  it("满历史回看时变矮再变高，持续输出期间仍显示原来的首行", async () => {
    term.resize(term.cols, 32);
    const { screen, buffer } = await prepareFullHistory();
    const first = buffer.getLine(buffer.viewportY)!.translateToString(true);
    const markers = term.markers.length;
    for (const rows of [31, 32]) {
      adapter.resizeTo!({ cols: term.cols, rows });
      expect(term.rows).toBe(rows);
      expect(buffer.getLine(buffer.viewportY)!.translateToString(true)).toBe(first);
      await renderTerminal("next\r\n".repeat(3));
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      expect(buffer.getLine(buffer.viewportY)!.translateToString(true)).toBe(first);
    }
    // 用户重新滚动后，缩放期间跟踪的行应当释放。
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
    expect(term.markers).toHaveLength(markers);
  });

  it("同一帧内连续向上滚两格，滚动事件派发后累计移动 10 行", async () => {
    const { el, screen, top } = await preparePendingScroll();
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, bubbles: true }));
    el.dispatchEvent(new Event("scroll"));
    expect(term.buffer.active.viewportY).toBe(top - 10);
  });

  it.each([false, true])("全屏滚动只加速实时回显，快照=%s", async (snapshot) => {
    await renderTerminal("\x1b[?1049h\x1b[?1002h\x1b[?1006h");
    vi.spyOn((term as any)._core._mouseService, "getMouseReportCoords").mockReturnValue({ col: 1, row: 0, x: 8, y: 0 });
    const screen = term.element!.querySelector(".xterm-screen")!;
    screen.dispatchEvent(new WheelEvent("wheel", { deltaY: -1, deltaMode: 1, bubbles: true }));
    expect(outbound).toHaveLength(1);
    const write = vi.spyOn(term, "write");
    adapter.write("x".repeat(2048), snapshot);
    expect(write).toHaveBeenCalledTimes(snapshot ? 0 : 1);
    await vi.waitFor(() => expect(adapter.hasPendingWriteWork?.()).toBe(false));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("窗口不可见、没有绘制帧时，大块输出仍会及时解析并应答询问，恢复后不重复写入", async () => {
    let frame: FrameRequestCallback = () => {};
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { frame = callback; return 1; });
    adapter.write("x".repeat(300) + "\x1b[6n");
    adapter.write("end");
    expect(adapter.hasPendingWriteWork?.()).toBe(true);
    await vi.waitFor(() => expect(adapter.hasPendingWriteWork?.()).toBe(false), 500);
    frame(0);
    const buffer = term.buffer.active;
    expect(buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true)).toMatch(/xend$/);
    expect(outbound).toHaveLength(1);
  });

  it("等候发送时主动解析待写输出，保持分块顺序且不产生按键", async () => {
    adapter.write("x".repeat(5000));
    adapter.write("end");
    expect(await adapter.waitForWriteDrain?.(2000)).toBe(true);
    expect(adapter.hasPendingWriteWork?.()).toBe(false);
    const buffer = term.buffer.active;
    expect(buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true)).toContain("end");
    expect(outbound).toEqual([]);
  });

  it("关闭后即使适配器还被引用，终端和它的历史也能被回收", async () => {
    setFlagsFromString("--expose_gc");
    const collect = runInNewContext("gc") as () => void;
    const lines = new WeakRef((term as any)._core.buffers.normal.lines);
    adapter.dispose();
    // 用例自己也不再引用终端，只留着适配器。
    document.body.replaceChildren();
    vi.restoreAllMocks();
    term = textarea = undefined!;
    await vi.waitFor(() => {
      collect();
      // 断言失败时会留住比较的对象，所以只比较真假。
      expect(lines.deref() === undefined).toBe(true);
    });
  });

  it.each([false, true])("Codex 首帧前窗口变矮，宽屏旧画面不混入历史，全屏指令被截断=%s", async (truncated) => {
    term.resize(247, 73);
    term.resize(169, 50);
    const frame = "x".repeat(247 * 50) + "\x1b[H标题";
    const tail = "49h" + "\x1b[0m".repeat(Math.floor((300_000 - frame.length - 3) / 4)) + frame;
    await renderTerminal("\x1b[?2004;1003;1006h\x1b[?10" + (truncated ? tail.padEnd(300_000) : "49h" + frame));
    expect(term.buffer.active.type).toBe("alternate");
    expect(term.buffer.active.baseY).toBe(0);
    expect(term.buffer.active.length).toBe(term.rows);
    expect(term.buffer.normal.baseY).toBe(0);
    expect(term.modes.mouseTrackingMode).toBe("any");
    expect(term.modes.bracketedPasteMode).toBe(true);
    expect(outbound).toEqual([]);
    await renderTerminal("\x1b[2;1H增量\x1b[6n");
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toMatch(/^标题/);
    expect(term.buffer.active.getLine(1)?.translateToString(true)).toMatch(/^增量/);
    expect(outbound).toEqual(["\x1b[2;5R"]);
  });

  it("首帧前连续裁剪拆开退出全屏指令，仍能回到普通终端", async () => {
    adapter.write("\x1b[?1049h\x1b[?1049l" + "\x1b[0m".repeat(74_998));
    adapter.write("1234");
    await renderTerminal("5678");
    expect(term.buffer.active.type).toBe("normal");
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("12345678");
  });

  it.each([false, true])("回放中实时输出挤满队列，退出全屏并恢复滚动和输入，跨帧拆分=%s", async (split) => {
    term.resize(169, 50);
    const enter = "\x1b[?2004;1003;1006h\x1b[?1049h";
    const disable = "\x1b[?1003;1006;2004l";
    const exit = "\x1b[?1049l";
    const fill = "\x1b[0m";
    // 第二组把关闭鼠标和退出全屏分别拆在第一、二帧末尾。
    const history = split
      ? enter.padEnd(119_995, "\0") + disable.padEnd(120_000, "\0") + exit + "\0".repeat(50_000)
      : enter + fill.repeat(201_000 / 4) + disable + exit + fill.repeat(176_000 / 4);
    const snapshot = createCodexReplaySnapshot(history + "prompt$ ");
    const live = fill.repeat(129_400 / 4) + "line\r\n".repeat(100);
    const write = term.write.bind(term);
    let frame = 0;
    const calls = vi.spyOn(term, "write").mockImplementation((data, done) => write(data, () => {
      // xterm 已解析本帧，适配器尚未调度下一帧。
      frame++;
      if (frame === 1) {
        if (split) adapter.write(live.slice(0, 120_008));
        adapter.write(split ? live.slice(120_008) : live);
      }
      if (split && frame === 2) adapter.write(fill.repeat(32_500));
      done?.();
    }));
    await renderTerminal(snapshot, true);
    expect(calls.mock.calls[0][0]).toHaveLength(120_000);
    expect(term.buffer.active.type).toBe("normal");
    expect(term.buffer.active.baseY).toBe(51);
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe("prompt$ line");
    expect(term.buffer.active.getLine(99)?.translateToString(true)).toBe("line");
    expect(term.modes.mouseTrackingMode).toBe("none");
    expect(term.modes.bracketedPasteMode).toBe(false);
    adapter.paste("text");
    expect(outbound).toEqual(["text"]);
  });

  it.each([0, 1])("Codex 回放第 %i 帧后实时输出自身超限，仍能关闭输入模式并退出全屏", async (afterFrame) => {
    term.resize(169, 50);
    const fill = "\x1b[0m";
    const snapshot = "\x1b[?2004;1003;1006h\x1b[?1049h" + fill.repeat(250_000 / 4) + "\x1b[Htitle";
    /** 两个实时包各自未超限，合并后恰好裁掉全部关闭指令和一万字符填充。 */
    function pushLive() {
      adapter.write("\x1b[?1003;1006;2004l\x1b[?1049l" + fill.repeat(150_000 / 4));
      adapter.write(fill.repeat(159_400 / 4) + "line\r\n".repeat(100));
    }
    const write = term.write.bind(term);
    const calls = vi.spyOn(term, "write");
    if (afterFrame) calls.mockImplementationOnce((data, done) => write(data, () => {
      pushLive();
      done?.();
    }));
    adapter.write(snapshot, true);
    if (!afterFrame) pushLive();
    await vi.waitFor(() => expect(adapter.hasPendingWriteWork?.()).toBe(false));
    expect(term.buffer.active.type).toBe("normal");
    expect(term.buffer.normal.baseY).toBe(51);
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe("line");
    expect(term.modes.mouseTrackingMode).toBe("none");
    expect(term.modes.bracketedPasteMode).toBe(false);
    expect(calls.mock.calls.every(([data]) => data.length <= 120_000)).toBe(true);
  });

  it.each([false, true])("Codex 第三帧已写入部分实时输出，回调中再次裁剪仍能退出全屏，关闭指令跨帧=%s", async (split) => {
    term.resize(169, 50);
    const snapshot = "\x1b[?2004;1003;1006h\x1b[?1049h" + "\0".repeat(250_000);
    const exit = "\x1b[?1003;1006;2004l\x1b[?1049l";
    // 第二组让第三帧只写出关闭指令的前五个字符。
    const beforeExit = split ? 3 * 120_000 - snapshot.length - 5 : 110_000;
    const write = term.write.bind(term);
    let frame = 0;
    const calls = vi.spyOn(term, "write").mockImplementation((data, done) => write(data, () => {
      if (++frame === 3) {
        adapter.write("\0".repeat(145_000));
        adapter.write("\0".repeat(144_400) + "line\r\n".repeat(100));
      }
      done?.();
    }));
    adapter.write(snapshot, true);
    await renderTerminal("\0".repeat(beforeExit) + exit + "\0".repeat(15_000));
    expect(term.buffer.active.type).toBe("normal");
    expect(term.buffer.normal.baseY).toBe(51);
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe("line");
    expect(term.modes.mouseTrackingMode).toBe("none");
    expect(term.modes.bracketedPasteMode).toBe(false);
    expect(calls.mock.calls.every(([data]) => data.length <= 120_000)).toBe(true);
    const rest = calls.mock.calls.slice(3).map(([data]) => data).join("");
    expect(rest.slice(0, -300_000)).toBe("\x1b[?1049;1003;1006;2004l");
  });

  it.each([
    ["混合开关", "\x1b[?1003;1004;1006;2004;1049l", 5],
    ["整屏重置", "\x1bc", 1],
  ] as const)("Codex 实时裁剪切开%s时只补四类模式，丢弃指令残片", async (_, reset, cut) => {
    term.resize(169, 50);
    /** 用空格补足余数，让裁剪点精确落在指令内部。 */
    const fill = (n: number) => "\x1b[0m".repeat(Math.floor(n / 4)).padEnd(n);
    const snapshot = "\x1b[?2004;1003;1006h\x1b[?1049h" + fill(250_000) + "\x1b[Htitle";
    const lines = "line\r\n".repeat(100);
    const padding = 150_000 - lines.length - reset.length + cut;
    const second = fill(padding) + lines;
    const calls = vi.spyOn(term, "write");
    adapter.write(snapshot, true);
    adapter.write(fill(10_000) + reset + fill(150_000));
    await renderTerminal(second);
    expect(term.buffer.active.type).toBe("normal");
    expect(term.buffer.normal.baseY).toBe(51);
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe(" ".repeat(padding % 4) + "line");
    expect(term.modes.mouseTrackingMode).toBe("none");
    expect(term.modes.bracketedPasteMode).toBe(false);
    // 交接处不应出现未知的 1004 开关、清屏动作或多余字符。
    const output = calls.mock.calls.map(([data]) => data).join("");
    expect(output.slice(snapshot.length, -150_000 - second.length)).toBe("\x1b[?1049;1003;1006;2004l");
  });

  it("关闭指令跨快照和两次实时裁剪，退出指令的尾部又跨两个保留块", async () => {
    // 快照只给补偿指令留一个字符，须推迟到下一帧再交接。
    adapter.write("\x1b[?2004;1003;1006h\x1b[?1049h".padEnd(119_994, "\0") + "\x1b[?10", true);
    const second = "006;2004l\x1b[?10";
    adapter.write("03;1");
    adapter.write(second);
    adapter.write("4");
    adapter.write("9l");
    adapter.write("\0".repeat(150_000));
    adapter.write("\0".repeat(150_000 - 3 - second.length));
    await renderTerminal("ok".padStart(second.length, "\0"));
    expect(term.buffer.active.type).toBe("normal");
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe("ok");
    expect(term.modes.mouseTrackingMode).toBe("none");
    expect(term.modes.bracketedPasteMode).toBe(false);
  });

  it("反复切换只补最后的模式，不重放被裁掉的正文和查询，也不影响交接后的实时裁剪", async () => {
    const calls = vi.spyOn(term, "write");
    const snapshot = "\x1b[?2004h".padEnd(500, "\0");
    adapter.write(snapshot, true);
    adapter.write("丢弃\x1b[6n\x1b[?1003;2004h\x1b[?1003;2004l\x1b[?1002h".repeat(2_000));
    adapter.write("\0".repeat(150_000));
    await renderTerminal("ok".padStart(150_000, "\0"));
    expect(calls.mock.calls.reduce((total, [data]) => total + data.length, 0)).toBeLessThan(snapshot.length + 300_050);
    expect(term.buffer.normal.getLine(0)?.translateToString(true)).toBe("ok");
    expect(term.modes.mouseTrackingMode).toBe("drag");
    expect(term.modes.bracketedPasteMode).toBe(false);
    expect(outbound).toEqual([]);
    adapter.write("\x1b[?2004h" + "\0".repeat(150_000));
    await renderTerminal("\0".repeat(150_000));
    expect(term.modes.bracketedPasteMode).toBe(false);
  });

  it.each([
    ["codex", true, "快照末尾"],
    ["codex", false, "末尾"],
    ["", true, "末尾"],
  ] as const)("只保护 Codex 快照，实时队列仍限 30 万字符，提供方=%s，快照=%s", async (provider, snapshot, expected) => {
    providerId = provider;
    adapter.write("快照".padEnd(500, "\0"), snapshot);
    adapter.write("丢弃整块\x1b[?2004h");
    adapter.write("丢弃前缀" + "\0".repeat(150_000));
    await renderTerminal("末尾".padStart(150_000, "\0"));
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe(expected);
    expect(term.modes.bracketedPasteMode).toBe(provider === "codex" && snapshot);
  });

  it.each([0, 5])("旧查询不应答，实时背景色、样式查询和按键各发送一次，跨快照字符数=%i", async (split) => {
    const queries = "\x1b]11;?\x07\x1bP$qm\x1b\\";
    adapter.write(createCodexReplaySnapshot("\x1b[0m".repeat(1_000) + queries + queries.slice(0, split)), true);
    pressKey("Enter", 13);
    adapter.write(queries.slice(split, -2));
    await renderTerminal(queries.slice(-2));
    expect(outbound).toEqual(["\r", expect.stringMatching(/^\x1b\]11;rgb:/), "\x1bP1$r0m\x1b\\"]);
  });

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

  it.each([["gemini", ""], ["antigravity", ""], ["codex", "\x1b[?1003;1006h"]])("%s 右键和快捷键优先复制 xterm 选区", async (provider, mode) => {
    providerId = provider;
    const copy = vi.spyOn(clipboard, "copyTextCrossPlatform").mockResolvedValue(true);
    const mouse = (term as any)._core._mouseService;
    vi.spyOn(mouse, "getMouseReportCoords").mockReturnValue({ col: 1, row: 0, x: 8, y: 0 });
    await renderTerminal(`selected text${mode}`);
    term.select(0, 0, 8);
    pressKey("c", 67, { ctrlKey: true });
    term.element!.querySelector(".xterm-screen")!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    openRightClickMenu();
    expect(term.getSelection()).toBe("selected");
    expect(outbound).toEqual([]);
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent === "terminal:ctx.copy")!.click();
    expect(copy).toHaveBeenCalledWith("selected", { preferBrowser: true });
    expect(copy).toHaveBeenCalledTimes(2);

    term.clearSelection();
    openRightClickMenu();
    expect(outbound).toEqual(mode ? ["\x1b[<2;2;1M", "\x1b[<2;2;1m"] : []);
  });

  it.each([
    ["codex", "\x1b[7m", true],
    ["codex", "\x1b[7m", false],
    ["claude", "\x1b[48;2;38;79;120m", true],
    ["claude", "\x1b[48;2;38;79;120m", false],
    ["claude", "\x1b[48;2;25;76;127m", true],
    ["claude", "\x1b[7m", true],
    ["grok", "\x1b[48;2;49;62;115m", true],
    ["grok", "\x1b[48;2;49;62;115m", false],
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
    if (newSelection) {
      pressKey("Control", 17, { ctrlKey: true });
      expect(pressKey("c", 67, { ctrlKey: true }).defaultPrevented).toBe(true);
      expect(copy).toHaveBeenCalledWith("native", { preferBrowser: true });
      copy.mockClear();
      screen.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    }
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

  it("反向拖选中文时不混入原有底色，右键按下后重绘仍复制原选区", async () => {
    providerId = "claude";
    const copy = vi.spyOn(clipboard, "copyTextCrossPlatform").mockResolvedValue(true);
    const mouse = (term as any)._core._mouseService;
    const coords = vi.spyOn(mouse, "getCoords").mockReturnValue([8, 2]);
    vi.spyOn(mouse, "getMouseReportCoords").mockReturnValue({ col: 2, row: 0, x: 16, y: 0 });
    const screen = term.element!.querySelector(".xterm-screen")!;
    await renderTerminal("\x1b[?1049h\x1b[?1003;1006h\x1b[48;2;20;20;20m前中文\r\n 第二行后");
    screen.dispatchEvent(new MouseEvent("mousedown", { button: 0, buttons: 1, bubbles: true }));
    coords.mockReturnValue([4, 1]);
    screen.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
    await renderTerminal("\x1b[1;3H\x1b[48;2;25;76;127m中文" + " ".repeat(term.cols - 6) + "\r\n 第二行\x1b[0m");
    outbound.length = 0;
    screen.dispatchEvent(new MouseEvent("mousedown", { button: 2, buttons: 2, bubbles: true }));
    await renderTerminal("\x1b[2J");
    for (const type of ["mouseup", "contextmenu"])
      screen.dispatchEvent(new MouseEvent(type, { button: 2, bubbles: true }));
    document.querySelector("button")!.click();
    expect(outbound).toEqual([]);
    expect(copy).toHaveBeenCalledWith("中文\n 第二行", { preferBrowser: true });
    pressKey("c", 67, { ctrlKey: true });
    expect(outbound).toEqual(["\x03"]);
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

  it.each(["❯\u00a0", "› "])("%s 仅将光标后全部灰显的提示识别为建议，保留行首光标后的真草稿", async prefix => {
    for (const [tail, dim] of [["\x1b[2mTry \"test\"", true], ["\x1b[2m运行 测试", true], ["运行 测试", false],
      ["\x1b[2m建议\x1b[0m字", false], ['Try "test"', false], ['\x1b[7mT\x1b[0;2mry "test"', true],
      ["\x1b[7m字", false], ["\x1b[7m首\x1b[0m字", false], ["\x1b[2m建\x1b[0;7m议", false]] as const) {
      await renderTerminal("\r\x1b[2K" + prefix + tail + "\x1b[0m\x1b[3G");
      expect(adapter.readCursorTextSnapshot!({ physicalLines: true })?.cursorTailDim).toBe(dim);
    }
  });

  it("Antigravity 的灰色模式提示与行首的同名草稿、其他引擎的暗色建议分开识别", async () => {
    for (const color of ["90", "37", "0", "2"]) {
      await renderTerminal("\r\x1b[2K> \x1b[" + color + "mPlan mode: research...\x1b[0m\x1b[3G");
      expect(adapter.readCursorTextSnapshot!({ physicalLines: true })).toMatchObject({ cursorTailGray: color === "90", cursorTailDim: color === "2" });
    }
  });

  it("Grok 只将整段灰色斜体识别为建议，忽略最右侧的边框", async () => {
    for (const color of ["3;38;2;128;128;128", "38;2;128;128;128", "3", "0"]) {
      await renderTerminal("\r\x1b[2K  │ > \x1b[" + color + "mreply\x1b[0m" + " ".repeat(term.cols - 14) + "│\x1b[7G");
      expect(adapter.readCursorTextSnapshot!({ physicalLines: true })?.cursorTailGray).toBe(color.startsWith("3;"));
    }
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

  it("自动投递只被真实按键、粘贴和输入法上屏中断，启动查询的回复仍送往终端", async () => {
    const { default: TerminalManager } = await import("@/lib/TerminalManager");
    const manager = new TerminalManager(() => "pty", {} as any, {});
    Object.assign(manager["adapters"], { tab: adapter });
    const interrupt = vi.fn();
    const stop = manager.watchTerminalInput("tab", interrupt);
    providerId = "claude";
    await renderTerminal("\x1b]7501;?\x1b\\\x1b[c");
    expect(outbound).toEqual([PROGRAM_STATUS_CAPABILITY_REPLY, "\x1b[?1;2c"]);
    expect(interrupt).not.toHaveBeenCalled();
    providerId = "codex";
    await renderTerminal("\x1b[6n\x1b[?25$p\x1b]11;?\x07");
    expect(outbound.length).toBeGreaterThan(2);
    expect(interrupt).not.toHaveBeenCalled();
    pressKey("Enter", 13);
    expect(interrupt).toHaveBeenCalledTimes(1);
    adapter.paste("\x1b[?1;2c");
    expect(interrupt).toHaveBeenCalledTimes(2);
    textarea.dispatchEvent(new CompositionEvent("compositionstart"));
    textarea.value = "中文";
    textarea.dispatchEvent(new CompositionEvent("compositionend", { data: "中文" }));
    await vi.waitFor(() => expect(outbound.at(-1)).toBe("中文"));
    expect(interrupt).toHaveBeenCalledTimes(3);
    stop?.();
    adapter.paste("结束");
    expect(interrupt).toHaveBeenCalledTimes(3);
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
