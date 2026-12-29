// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { createInstance } from "i18next";
import ICU from "i18next-icu";
import { I18nextProvider } from "react-i18next";
import terminal from "@/locales/zh/terminal.json";
import { SendNotice } from "./notice";
import { afterEach, expect, it, vi } from "vitest";
import type TerminalManager from "@/lib/TerminalManager";
import { activeSelection } from "@/lib/providers/model-terminal";
import { createSavedInput, loadSavedInputs } from "@/lib/renderer-draft-recovery";
import { defaults, expire, records, recordSent, save, storeCopy, take } from "./records";
import { useSendRecovery } from "./use-send-recovery";

const input = { draft: "补充需求", projectId: "sample", chips: [{ winPath: "notes.md" }] };
const key = "codexflow.recent.v1";
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
  expire();
});

it("联动提示共用发送结果栏，普通和全屏都能看原文，收起不会触发查看", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const i18n = createInstance();
  await i18n.use(ICU).init({ lng: "zh", resources: { zh: { terminal } } });
  const box = document.createElement("div"), root = createRoot(box);
  try {
    for (const [kind, fullscreen, title, detail] of [
      ["replyWaiting", false, "「示例」的回复到了", "终端里有没发出的文字，发出或清空后自动送达。"],
      ["replyPartial", true, "「示例」的回复可能没发全", "请看一下终端，不会自动重发。"],
      ["sendUnsent", false, "「示例」未收到消息", "这次没能填入正文。请先对照原文和最新消息，确认仍未收到再发送。"],
      ["sendPartial", true, "「示例」的消息可能已填入", "未能核对完整正文。请先查看终端输入区，避免重复发送。"],
    ] as const) {
      const onAction = vi.fn(), onClose = vi.fn();
      await act(() => root.render(createElement(I18nextProvider, { i18n }, createElement(SendNotice, { kind, name: "示例", fullscreen, onAction, onClose }))));
      expect(box.querySelector('[role="status"]')?.getAttribute("data-fullscreen")).toBe(String(fullscreen));
      expect(box.querySelector("strong")?.textContent).toBe(title);
      expect(box.querySelector(".cf-recovery-notice-copy")?.textContent).toBe(title + detail);
      const [view, close] = box.querySelectorAll("button");
      expect(view.textContent).toBe("看原文");
      view.click();
      close.click();
      expect(onAction).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledOnce();
    }
  } finally { await act(() => root.unmount()); }
});

it("仅拦截仍在等待选择的画面，保留排队、输入自定义回答和引用菜单说明的能力", () => {
  const menu = ["选择模型", "❯ 1. 标准", "2. 快速", "按 1 / 2 选择 · Enter 确认 · Esc 取消"];
  expect(activeSelection(menu)).toBe("model-menu");
  expect(activeSelection(["Select model", "❯ 1. Default", "enter to sa", "ve · es", "c to can", "cel"])).toBe("model-menu");
  expect(activeSelection(["› 解释这个菜单", "• enter to save · esc to cancel"])).toBeUndefined();
  expect(activeSelection([...menu, "› "])).toBeUndefined();
  expect(activeSelection(["• Select model", "enter to save · esc to cancel", "──────", "❯", "──────", "? for shortcuts"])).toBeUndefined();
  expect(activeSelection(["是否允许运行项目测试？", "1. 允许这一次  2. 拒绝", "按 1 或 2 选择，补充消息会排队。"])).toBeUndefined();
  const approval = ["Do you want to proceed?", "❯ 1. Yes", "  2. No", "tab to amend · esc to cancel"];
  expect(activeSelection(approval, "claude")).toBe("approval");
  expect(activeSelection(approval, "codex")).toBe("occupied");
  expect(activeSelection([...approval, "──────", "❯ 1. Yes", "2. No", "enter to confirm · esc to cancel"], "claude")).toBe("occupied");
  expect(activeSelection(["Ask · Choice", "Which color?", "❯ 1. Red", "2. Blue", "3. Type something else",
    "↑/↓ to navigate · enter to select · esc to cancel"], "claude")).toBe("question");
  const question = ["│ Answer Questions │", "│ ● 1. A │", "│ 2. Enter a custom value │", "│ Enter to select · ↑/↓ to navigate · Esc to cancel │", "╰────╯"];
  expect(activeSelection(question, "gemini")).toBe("occupied");
  expect(activeSelection([...question, "自定义回答", "› "])).toBeUndefined();
});

it("Claude 命令打开的页面没有选中项时也保护草稿，退出后旧标题不会继续拦截", () => {
  for (const panel of [
    ["Settings  Status   Config   Usage   Stats", "❯ Auto-compact", "↑ to switch tabs · esc to go back"],
    ["Settings  Status   Config   Usage   Stats", "Version: 2.1.358", "such as          ↓"],
    ["Permissions  Recently blocked   Allow   Ask", "Deny   Auto mode   Workspace", "❯ Add a new rule…", "←/→ to switch · / to search · esc to close"],
    ["Help  General   Commands   Custom commands", "←/→ to switch · esc to close"],
    ["Resume session", "⌕ type to search", "ctrl+b to only", "show current branch · esc to close"],
  ]) {
    const screen = ["▔▔▔▔▔▔", ...panel];
    expect(activeSelection(screen, "claude")).toBe("occupied");
    expect(activeSelection(panel, "claude")).toBeUndefined();
    expect(activeSelection([...screen, "──────", "❯", "──────", "? for shortcuts"], "claude")).toBeUndefined();
  }
});

it("默认上限、到期、手动副本、跨窗口更新、撤销满额和损坏存储互不干扰", () => {
  vi.useFakeTimers();
  const first = createSavedInput(input);
  storeCopy(first);
  recordSent(first);
  for (let i = 0; i < 10; i++) recordSent(createSavedInput({ ...input, draft: String(i) }));
  expect(records.items).toHaveLength(10);
  expect(records.items[0].draft).toBe("9");
  const action = take(records.items[0]);
  if (action.type !== "take") throw new Error("取回失败");
  action.transfer!(false);
  recordSent(createSavedInput(input));
  expect(() => action.transfer!(true)).toThrow("列表已满");
  expect(records.items[0].chips[0].winPath).toBe("notes.md");
  vi.advanceTimersByTime(3 * 86400000);
  expire();
  expect(records.items).toEqual([]);
  expect(loadSavedInputs()).toHaveLength(1);
  localStorage.setItem(key, JSON.stringify({ limits: { ...defaults, enabled: false }, items: [] }));
  expect(recordSent(createSavedInput(input))).toBe(false);
  localStorage.setItem(key, "{}");
  expect(() => recordSent(first)).toThrow();
  expect(localStorage.getItem(key)).toBe("{}");
});

it("真实核对不借用旧回执，静默等待、延迟找回、重绑清理和关闭记录均按会话隔离", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let lines = ["› 补充需求", "› "];
  const ptys = { a: "one", b: "two" };
  const turns = { current: { a: { startedAt: Date.now() - 50 } } };
  const tm = {
    readTerminalProgramStatus: () => ({ state: "working", receivedAt: Date.now() - 10000 }),
    hasPendingTerminalOutput: () => false, isPtyResizeReplayWindowActive: () => false,
    readTerminalCursorTextSnapshot: () => ({ lines }),
  } as unknown as TerminalManager;
  let state!: ReturnType<typeof useSendRecovery>;
  /** 使用实际状态和计时器，仅替代终端读屏。 */
  function Harness() {
    state = useSendRecovery(tm, ptys, turns);
    return null;
  }
  /** 真实发送后回调，不发出任何按键。 */
  const send = () => state.submitted("a", "one", "codex", input, Date.now(), true, state.baseline("a", input.draft, "codex"));
  /** 对照同一会话提交前后的屏幕，经过完整等待期再读提示。 */
  async function replay(provider: string, draft: string, old: string[], next: string[], text = draft, duringTurn = true) {
    lines = old;
    const before = state.baseline("a", draft, provider, text);
    lines = next;
    await act(() => state.submitted("a", "one", provider, { ...input, draft, chips: [] }, Date.now(), duringTurn, before));
    await act(async () => { await vi.advanceTimersByTimeAsync(3500); });
    return state.results.a?.kind;
  }
  try {
    await act(() => root.render(createElement(Harness)));
    expect(state.ready).toBe(true);
    await act(() => { send(); state.block("b", "two", "model-menu"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(state.results.a.kind).toBe("waiting");
    expect(state.results.b.kind).toBe("model");
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(state.results.a.kind).toBe("uncertain");
    lines = ["已排队，仍在等待审批。"];
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(state.results.a).toBeUndefined();
    const menu = ["Select model", "❯ 1. Default (recommended) ✔", "↑/↓ to navigate · enter to save · esc to cancel"];
    expect(await replay("claude", "/model", [], menu)).toBeUndefined();
    expect(await replay("claude", "/model", menu, menu)).toBeUndefined();
    for (const command of ["/clear", "/config", "/resume", "/status", "/permissions", "/help", "/plugin:custom 参数"]) {
      expect(await replay("claude", command, [], [])).toBeUndefined();
      expect(state.items[0].draft).toBe(command);
    }
    expect(await replay("codex", "/status", [], [])).toBeUndefined();
    expect(await replay("codex", "/status", [], [], "notes.md\n\n/status")).toBe("uncertain");
    for (const draft of ["/dir/file", "// 注释", "/* 注释 */", "说明 /clear", "没有回显的正文"])
      expect(await replay("claude", draft, [], [])).toBe("uncertain");
    expect(await replay("claude", "补充需求", [], menu)).toBe("uncertain");
    const approval = ["Do you want to proceed?", "❯ 1. Yes", "2. No", "tab to amend · esc to cancel"];
    expect(await replay("claude", "补充需求", approval, ["❯ 补充需求", ...approval])).toBeUndefined();
    const long = "补充说明".repeat(212) + "结束";
    const wrapped = ["❯ " + long.slice(0, 34), "  " + long.slice(34, 68), ...approval];
    expect(await replay("claude", long, approval, wrapped)).toBeUndefined();
    expect(await replay("claude", long, ["❯ " + long.slice(0, 53), ...approval], wrapped)).toBe("uncertain");
    expect(await replay("claude", long, [], [wrapped[0], "❯ " + long.slice(34, 68), ...approval])).toBe("uncertain");
    expect(await replay("claude", long, [], [wrapped[0], "  另一条内容", ...approval])).toBe("uncertain");
    expect(await replay("claude", long, [], ["⎿  · Which color? → " + long.slice(0, 44), "     " + long.slice(44, 96)])).toBeUndefined();
    expect(await replay("claude", "紫色", [], ["● Answered Claude's questions:", "⎿  · Which color? → 紫色"])).toBeUndefined();
    const ultra = ["› 继续", "• Working", "» Ask Codex to do anything"];
    expect(await replay("codex", "继续", [], ultra)).toBeUndefined();
    expect(await replay("codex", "继续", ultra, ultra)).toBe("uncertain");
    for (const busy of [false, true]) {
      expect(await replay("codex", "普通消息", [], [], "普通消息", busy)).toBe("uncertain");
      const command = "!sleep 6";
      expect(state.baseline("a", command, "codex")).toBeUndefined();
      expect(await replay("codex", command, [], ["• Running sleep 6"], command, busy)).toBeUndefined();
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
      expect(state.results.a).toBeUndefined();
      expect(state.items[0].draft).toBe(command);
    }
    expect(await replay("codex", "!ls", [], [])).toBeUndefined();
    expect(await replay("codex", "!ls", [], [], "notes.md\n\n!ls")).toBe("uncertain");
    expect(await replay("claude", "!ls", [], [])).toBe("uncertain");
    const queue = ["• Queued follow-up inputs", "  ↳ 上一条"];
    const tabbed = [...queue, "  ↳ ab"];
    const history = ["› ab", "› Ask Codex to do anything"];
    expect(await replay("codex", "a\tb", [], history)).toBeUndefined();
    expect(state.items[0].draft).toBe("a\tb");
    expect(await replay("codex", "a\tb", queue, tabbed)).toBeUndefined();
    expect(await replay("codex", "a\tb", tabbed, history)).toBe("uncertain");
    expect(await replay("codex", "a\t b", [], history)).toBe("uncertain");
    const queued = [...queue, "  ↳ 补充需求", "    shift+← edit last queued message", "──────", "› Ask Codex to do anything"];
    expect(await replay("codex", "补充需求", queue, queued)).toBeUndefined();
    expect(await replay("codex", "补充需求", queued, queued)).toBe("uncertain");
    // 排队项移入历史或队列数量减少，都没有出现本次新消息。
    expect(await replay("codex", "补充需求", queued, ["› 补充需求", "» Ask Codex to do anything"])).toBe("uncertain");
    expect(await replay("codex", "继续", ["2 messages queued"], ["1 message queued"])).toBe("uncertain");
    const prefix = "原".repeat(48);
    const wide = [...queue, "  ↳ " + prefix + "后半句"];
    const narrow = [...queue, "  ↳ " + prefix, "    后半句"];
    expect(await replay("codex", prefix + "后半句", wide, narrow)).toBe("uncertain");
    expect(await replay("codex", prefix + "后半句", narrow, wide)).toBe("uncertain");
    const wrappedQueue = [...queue, "  ↳ " + prefix.slice(0, 24), "    " + prefix.slice(24) + "后半句"];
    expect(await replay("codex", prefix + "后半句", wrappedQueue, wide)).toBe("uncertain");
    expect(await replay("codex", "补充需求", wrappedQueue, [...wrappedQueue, "  ↳ 补充需求"])).toBeUndefined();
    expect(await replay("codex", "补充需求", queued, [...queue, "  ↳ 补充需求", "  ↳ 补充需求"])).toBeUndefined();
    expect(await replay("codex", "补充需求", [], queue)).toBe("uncertain");
    expect(await replay("codex", "补充需求", [], ["• Messages to be submitted at end of turn", "  ↳ 补充需求"])).toBeUndefined();
    const heading = ["• Messages to be submitted after next tool", "  call (press esc to interrupt and send immediately)"];
    const single = [heading.map(row => row.trim()).join(" "), "  ↳ 补充需求"];
    const wrappedHeading = [...heading, "  ↳ 补充需求"];
    expect(await replay("codex", "补充需求", [], single)).toBeUndefined();
    expect(await replay("codex", "补充需求", [], wrappedHeading)).toBeUndefined();
    expect(await replay("codex", "补充需求", wrappedHeading, single)).toBe("uncertain");
    expect(await replay("codex", "补充需求", single, wrappedHeading)).toBe("uncertain");
    expect(await replay("codex", "补充需求", [], ["• Queued follow-up inputs 是队列标题", "  ↳ 补充需求"])).toBe("uncertain");
    await act(() => state.block("a", "one", "partial"));
    expect(state.results.a).toEqual({ pid: "one", kind: "partial" });
    await act(() => save([], { ...defaults, enabled: false }));
    expect(await replay("claude", "/clear", [], [])).toBeUndefined();
    expect(state.items).toEqual([]);
    await act(send);
    expect(state.items).toEqual([]);
    turns.current.a.startedAt = Date.now() + 100;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(state.results.a).toBeUndefined();
    localStorage.setItem(key, "invalid");
    expect(await replay("claude", "/help", [], [])).toBe("saveError");
    await act(send);
    expect(state.results.a.kind).toBe("saveError");
    ptys.a = "new";
    await act(() => state.clear("b"));
    expect(state.results).toEqual({});
  } finally { await act(() => root.unmount()); }
});
