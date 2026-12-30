import { afterEach, describe, expect, it, vi } from "vitest";
import { ClipboardItem } from "electron";
import { TerminalClipboardPasteManager } from "./terminalClipboardPaste";

vi.mock("electron", () => ({
  ClipboardItem: class {
    /** 只接受新建的写入对象，模拟 Electron 的格式限制。 */
    constructor(private readonly data: Record<string, Blob>) {}
    /** 列出保存的格式。 */
    get types() { return Object.keys(this.data); }
    /** 按格式返回快照内容。 */
    async getType(type: string) { return this.data[type]; }
  },
}));

/** 使用独立剪贴板桩验证恢复、并发和用户复制，不接触系统剪贴板。 */
function createClipboard(live?: (id: string) => boolean) {
  let text = "原有文本";
  const original = new ClipboardItem({ "text/plain": new Blob([text]), "text/html": new Blob(["<b>原有文本</b>"]), "image/png": new Blob(["png"]) });
  const clipboard = {
    read: vi.fn(async () => [original]),
    has: vi.fn(async () => false),
    readText: vi.fn(async () => text),
    writeText: vi.fn(async (value: string) => { text = value; }),
    clear: vi.fn(async () => { text = ""; }),
    write: vi.fn(async ([item]: ClipboardItem[]) => { text = await (await item.getType("text/plain")).text(); }),
  };
  return { clipboard, original, manager: new TerminalClipboardPasteManager(clipboard, live) };
}

describe("终端原生粘贴的剪贴板租借", () => {
  afterEach(() => vi.useRealTimers());

  it("完整恢复原有文本、富文本和图片，正文保持原样", async () => {
    const { clipboard, manager, original } = createClipboard();
    const text = "日志😀\r\n\r\n  尾行\t".repeat(15000);
    const result = await manager.begin("pty-example", text);
    expect(result.ok).toBe(true);
    expect(await clipboard.readText()).toBe(text);
    expect(await manager.finish("pty-example", result.token!)).toEqual({ ok: true });
    const [restored] = clipboard.write.mock.calls[0][0];
    expect(restored).not.toBe(original);
    expect(restored.types).toEqual(original.types);
    for (const type of original.types) expect(await restored.getType(type)).toBe(await original.getType(type));
    expect(await clipboard.readText()).toBe("原有文本");
  });

  it("并发终端依次借用，重复请求与错误终端或令牌不能抢占租借", async () => {
    const { clipboard, manager } = createClipboard();
    const first = manager.begin("pty-first", "待粘贴正文");
    const second = manager.begin("pty-second", "另一段正文");
    expect((await manager.begin("pty-first", "重复")).ok).toBe(false);
    expect((await manager.begin("pty-second", "重复")).ok).toBe(false);
    const lease = await first;
    expect((await manager.finish("pty-second", lease.token!)).ok).toBe(false);
    expect((await manager.finish("pty-first", "wrong-token")).ok).toBe(false);
    expect(await clipboard.readText()).toBe("待粘贴正文");
    expect((await manager.finish("pty-first", lease.token!)).ok).toBe(true);
    const next = await second;
    expect(next.ok).toBe(true);
    expect(await clipboard.readText()).toBe("另一段正文");
    expect((await manager.finish("pty-second", next.token!)).ok).toBe(true);
    expect(await clipboard.readText()).toBe("原有文本");
  });

  it("等待超时或应用退出时移除排队请求，之后不再粘贴", async () => {
    vi.useFakeTimers();
    const { clipboard, manager } = createClipboard();
    await manager.begin("first", "第一条");
    const second = manager.begin("second", "第二条");
    await vi.advanceTimersByTimeAsync(5000);
    expect(await second).toEqual({ ok: false, error: "clipboard-busy" });
    const third = manager.begin("third", "第三条");
    await manager.dispose();
    expect((await third).ok).toBe(false);
    expect(clipboard.writeText).toHaveBeenCalledOnce();
    expect(await clipboard.readText()).toBe("原有文本");
  });

  it("只读快照超时后放行下一终端，迟到的快照不再写入", async () => {
    vi.useFakeTimers();
    const { clipboard, manager, original } = createClipboard();
    let complete!: (items: ClipboardItem[]) => void;
    clipboard.read.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const first = manager.begin("first", "过期");
    const second = manager.begin("second", "下一条");
    await vi.advanceTimersByTimeAsync(2000);
    expect((await first).ok).toBe(false);
    expect((await second).ok).toBe(true);
    complete([original]);
    await vi.advanceTimersByTimeAsync(0);
    expect(clipboard.writeText.mock.calls).toEqual([["下一条"]]);
    await manager.dispose();
  });

  it("跳过排队中已关闭的终端且继续唤醒下一项", async () => {
    const { clipboard, manager } = createClipboard(id => id !== "closed");
    const first = await manager.begin("first", "第一条");
    const closed = manager.begin("closed", "过期");
    const third = manager.begin("third", "第三条");
    await manager.finish("first", first.token!);
    expect(await closed).toEqual({ ok: false, error: "invalid-terminal" });
    expect((await third).ok).toBe(true);
    expect(clipboard.writeText.mock.calls).toEqual([["第一条"], ["第三条"]]);
    await manager.dispose();
    expect(await clipboard.readText()).toBe("原有文本");
  });

  it("用户在粘贴期间复制新内容时保留新内容，拒绝确认发送", async () => {
    const { clipboard, manager } = createClipboard();
    const lease = await manager.begin("pty-example", "待粘贴正文");
    await clipboard.writeText("用户新复制内容");
    expect(await manager.finish("pty-example", lease.token!)).toEqual({ ok: false, error: "clipboard-changed" });
    expect(await clipboard.readText()).toBe("用户新复制内容");
    expect(clipboard.write).not.toHaveBeenCalled();
  });

  it("快照读取期间用户复制新文本时放弃租借，保留用户内容", async () => {
    const { clipboard, manager, original } = createClipboard();
    clipboard.read.mockImplementationOnce(async () => {
      await clipboard.writeText("新文本");
      return [original];
    });
    expect((await manager.begin("example", "正文")).ok).toBe(false);
    expect(await clipboard.readText()).toBe("新文本");
    expect(clipboard.write).not.toHaveBeenCalled();
  });

  it("退出时等待正在准备的粘贴并恢复空剪贴板", async () => {
    const { clipboard, manager } = createClipboard();
    clipboard.read.mockResolvedValue([]);
    void manager.begin("pty-example", "正文");
    await manager.dispose();
    expect(clipboard.clear).toHaveBeenCalledOnce();
    expect(manager.dispose()).toBeUndefined();
  });

  it("渲染进程没有释放时自动恢复，过期令牌不能干扰后续粘贴", async () => {
    vi.useFakeTimers();
    const { clipboard, manager } = createClipboard();
    const first = await manager.begin("pty-example", "正文");
    await vi.advanceTimersByTimeAsync(10000);
    expect(await clipboard.readText()).toBe("原有文本");
    const second = await manager.begin("pty-example", "后续正文");
    expect((await manager.finish("pty-example", first.token!)).ok).toBe(false);
    expect(await clipboard.readText()).toBe("后续正文");
    expect((await manager.finish("pty-example", second.token!)).ok).toBe(true);
  });

  it.each(["application/example-private-format", "text/uri-list"])("不可恢复的剪贴板格式 %s 与无效正文不产生写入", async (format) => {
    const { clipboard, manager } = createClipboard();
    clipboard.read.mockResolvedValue([new ClipboardItem({ [format]: "" })]);
    expect((await manager.begin("pty-example", "正文")).ok).toBe(false);
    expect((await manager.begin("pty-example", "")).ok).toBe(false);
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(clipboard.write).not.toHaveBeenCalled();
  });
});
