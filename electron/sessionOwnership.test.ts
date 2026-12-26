// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { SessionOwnership } from "./sessionOwnership";

/** 同项目不同窗口下重放同一组原生事件。 */
function fixture(providerId = "gemini") {
  const now = Date.now() - 500;
  const send = vi.fn();
  const ledger = new SessionOwnership(send);
  const cwd = "/workspace/sample";
  const event = { tabId: "a", providerId, timestamp: new Date(now + 50).toISOString(), threadId: "new", cwd, turnId: "turn" };
  const row = { providerId, resumeId: "new", dirKey: cwd, filePath: "/history/new", date: now + 80 };
  const read = vi.fn(async () => ({ at: now + 20, text: "second", turnId: "turn" }));
  ledger.open("one", "a", providerId, [cwd], 1, "old");
  ledger.open("two", "b", providerId, [cwd], 2);
  return { ledger, send, event, row, read, now };
}

it.each([true, false])("Claude 快速连续回复保留本轮正文，排除迟到的旧回复，提交钩子 %s", hook => {
  const { ledger, now, event, send } = fixture("claude");
  ledger.action(1, "one", "start", now);
  ledger.action(1, "one", "finish", now);
  const submittedAt = Date.now() + 20;
  ledger.action(1, "one", "prepare", submittedAt, "下一条");
  const reply = { ...event, threadId: "old", turnId: undefined };
  if (hook) ledger.notify({ ...reply, notificationKind: "started", timestamp: new Date(submittedAt + 10).toISOString() });
  send.mockClear();
  ledger.notify({ ...reply, timestamp: new Date(submittedAt - 5).toISOString(), preview: "旧回复" });
  ledger.notify({ ...reply, timestamp: new Date(submittedAt + 40).toISOString(), preview: "新回复" });
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(1, expect.objectContaining({ preview: "新回复", startedAt: submittedAt }));
});

it("Claude 上一轮结束后，提交钩子不能抢占页面按回车时刻登记的轮次", () => {
  const { ledger, now, event } = fixture("claude");
  ledger.action(1, "one", "start", now);
  ledger.action(1, "one", "finish", now);
  const submittedAt = Date.now() + 10;
  ledger.action(1, "one", "prepare", submittedAt, "下一条");
  ledger.notify({ ...event, threadId: "old", notificationKind: "started", timestamp: new Date(submittedAt + 50).toISOString() });
  expect(ledger.action(1, "one", "start", submittedAt)).toBe(true);
  expect(ledger.action(1, "one", "finish", submittedAt)).toBe(true);
  expect(ledger.action(1, "one", "finish", submittedAt)).toBe(false);
});

it("编辑器只绑定当前窗口持有的同一终端和引擎", () => {
  const { ledger } = fixture("grok");
  expect(ledger.draftTarget("one", 1, "grok")).toEqual({ tab: "a", session: "old" });
  expect(ledger.draftTarget("two", 1, "grok")).toBeUndefined();
  expect(ledger.draftTarget("one", 1, "codex")).toBeUndefined();
  ledger.action(1, "one", "release", 0);
  expect(ledger.draftTarget("one", 1, "grok")).toBeUndefined();
  ledger.action(2, "one", "attach", 0);
  expect(ledger.draftTarget("one", 2, "grok")?.tab).toBe("a");
});

it("I05 迁出再移回同一轮，晚到的旧窗口不能覆盖未读与审批", () => {
  const { ledger, send, now } = fixture("codex");
  ledger.action(1, "one", "start", now, "test");
  const row = { tab: "a", turn: now, provider: "codex", session: "old", project: "sample", name: "tab",
    at: now, unread: 1, state: "approval" as const, running: true };
  ledger.action(1, "one", "tray", now, "approval"); ledger.action(1, "one", "tray", now, "unread");
  ledger.rememberTray(1, new Map([["a", row]]));
  ledger.action(1, "one", "release", 0);
  ledger.action(3, "one", "attach", 0);
  expect(send).toHaveBeenLastCalledWith(3, expect.objectContaining({ tray: expect.objectContaining({ ...row, at: expect.any(Number) }) }));
  ledger.rememberTray(1, new Map([["a", { ...row, state: "idle", unread: 0 }]]));
  ledger.releaseWindow(3);
  ledger.action(1, "one", "attach", 0);
  expect(send).toHaveBeenLastCalledWith(1, expect.objectContaining({ tray: expect.objectContaining({ ...row, at: expect.any(Number) }) }));
});

for (const provider of ["codex", "claude", "gemini", "grok", "antigravity"]) {
  it(provider + " 两窗口相同输入，关闭其中一个也不能认领另一方的历史或完成", async () => {
    const { ledger, send, event, row, read, now } = fixture(provider);
    ledger.action(1, "one", "start", now, "second");
    ledger.action(2, "two", "start", now, "second");
    ledger.notify({ ...event, tabId: "b", notificationKind: "started" });
    ledger.close("two");
    await ledger.observe([row], read);
    ledger.notify(event);
    expect(send).not.toHaveBeenCalled();
  });

  it(provider + " 错标签、倒序完成、重复回执只发给真实持有者", async () => {
    const { ledger, send, event, row, read, now } = fixture(provider);
    ledger.action(1, "one", "start", now, "first");
    ledger.action(2, "two", "start", now, "second");
    ledger.notify({ ...event, eventId: "done" });
    ledger.notify({ ...event, timestamp: new Date(now + 10).toISOString(), notificationKind: "started" });
    expect(send).not.toHaveBeenCalled();
    await ledger.observe([row], read);
    ledger.notify({ ...event, eventId: "done" });
    expect(send.mock.calls.map(([id, payload]) => [id, payload.tabId, payload.binding || payload.eventId])).toEqual([[2, "b", "new"], [2, "b", "done"]]);
    expect(ledger.action(2, "two", "finish", now)).toBe(true);
    expect(ledger.action(2, "two", "finish", now)).toBe(false);
  });
}

it("Codex 四个标签依次提交同文，前面的任务仍在运行也能各自绑定历史", async () => {
  const send = vi.fn();
  const ledger = new SessionOwnership(send);
  const cwd = "/workspace/sample";
  const now = Date.now() - 60_000;
  const prompt = "请对比这两份方案";
  for (let i = 0; i < 4; i++) {
    const at = now + i * 12_000;
    const tabId = "tab-" + i, threadId = "session-" + i, turnId = "turn-" + i;
    ledger.open(tabId, tabId, "codex", [cwd], 1);
    ledger.action(1, tabId, "prepare", at, prompt);
    ledger.action(1, tabId, "start", at + 10);
    ledger.notify({ tabId, threadId, turnId, cwd, notificationKind: "started", timestamp: new Date(at + 20).toISOString() });
    await ledger.observe([{ providerId: "codex", resumeId: threadId, dirKey: cwd, filePath: "/history/" + threadId, date: at + 40 }],
      async () => ({ at: at + 30, text: prompt, turnId }));
  }
  expect(send.mock.calls.filter(([, message]) => message.binding).map(([, message]) => [message.tabId, message.binding]))
    .toEqual([["tab-0", "session-0"], ["tab-1", "session-1"], ["tab-2", "session-2"], ["tab-3", "session-3"]]);
});

it.each([false, true])("Codex 已确认的轮次追加输入后，新标签首发同文仍能绑定自己的历史，原标签关闭=%s", async close => {
  const { ledger, send, row, now } = fixture("codex");
  const first = { ...row, resumeId: "first", filePath: "/history/first" };
  ledger.action(1, "one", "start", now, "任务一");
  await ledger.observe([first], async () => ({ at: now + 20, text: "任务一" }));
  expect(send).toHaveBeenCalledWith(1, expect.objectContaining({ binding: "first" }));
  expect(ledger.action(1, "one", "append", now, "继续")).toBe(true);

  const at = Date.now();
  ledger.action(2, "two", "prepare", at, "继续");
  if (close) ledger.close("one");
  ledger.action(2, "two", "start", at);
  await ledger.observe([{ ...first, date: at }], async () => ({ at, text: "继续" }));
  expect(send).toHaveBeenCalledTimes(1);
  await ledger.observe([{ ...row, date: at }], async () => ({ at, text: "继续" }));
  expect(send).toHaveBeenLastCalledWith(2, expect.objectContaining({ binding: "new" }));
});

it("Codex 已有同文轮次确认时，新标签不能认领等待超过十秒才启动的第三个标签的历史", async () => {
  const { ledger, send, row, read, now } = fixture("codex");
  ledger.action(1, "one", "start", now - 12_000, "second");
  await ledger.observe([{ ...row, resumeId: "first", filePath: "/history/first", date: now - 11_900 }],
    async () => ({ at: now - 11_900, text: "second" }));
  expect(send).toHaveBeenCalledWith(1, expect.objectContaining({ binding: "first" }));
  ledger.open("three", "c", "codex", [row.dirKey], 3);
  ledger.action(3, "three", "prepare", now - 11_000, "second");
  ledger.action(2, "two", "prepare", now, "second");
  ledger.action(2, "two", "start", now + 10);
  ledger.action(3, "three", "start", now + 15);
  await ledger.observe([{ ...row, resumeId: "slow", filePath: "/history/slow" }], read);
  expect(read).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledTimes(1);
});

it("Claude 原标签关闭后，无标签号的迟到完成不能投给同文标签或阻止它绑定追加输入", async () => {
  const { ledger, send, row, read, event, now } = fixture("claude");
  ledger.action(1, "one", "start", now, "second");
  await ledger.observe([row], read);
  ledger.action(2, "two", "start", now + 100, "second");
  ledger.action(2, "two", "append", now + 100, "继续");
  ledger.close("one");
  const at = Date.now();
  ledger.notify({ ...event, tabId: "", turnId: undefined, timestamp: new Date(at).toISOString(), preview: "迟到的回复" });
  await ledger.observe([{ ...row, resumeId: "other", filePath: "/history/other", date: at }], async () => ({ at, text: "继续" }));
  expect(send.mock.calls.map(([owner, message]) => [owner, message.binding ?? message.preview]))
    .toEqual([[1, "new"], [2, "other"]]);
});

it("Claude 新标签恢复已关闭的会话，确认归属后仍能收到同文标签排除的开始和完成通知", async () => {
  const { ledger, send, row, read, event, now } = fixture("claude");
  ledger.action(1, "one", "start", now, "second");
  await ledger.observe([row], read);
  expect(send).toHaveBeenCalledWith(1, expect.objectContaining({ binding: "new" }));
  ledger.action(2, "two", "start", now + 100, "second");
  ledger.close("one");
  send.mockClear();

  ledger.open("four", "d", "claude", [row.dirKey], 4);
  ledger.action(4, "four", "start", now + 150, "恢复后继续");
  const resumed = { ...event, tabId: "d", turnId: "resumed" };
  ledger.notify({ ...resumed, timestamp: new Date(now + 200).toISOString(), notificationKind: "started", eventId: "started" });
  ledger.notify({ ...resumed, timestamp: new Date(now + 250).toISOString(), preview: "回复", eventId: "done" });
  expect(send).not.toHaveBeenCalled();
  await ledger.observe([{ ...row, date: now + 300 }], async () => ({ at: now + 180, text: "恢复后继续", turnId: resumed.turnId }));
  expect(send.mock.calls.map(([owner, message]) => [owner, message.tabId, message.binding || message.eventId]))
    .toEqual([[4, "d", "new"], [4, "d", "started"], [4, "d", "done"]]);
});

it("恢复计时与交接中的通知，拒绝旧窗口完成和旧查询", async () => {
  const { ledger, send, event, row, read, now } = fixture();
  ledger.action(2, "two", "start", now, "first");
  ledger.action(2, "two", "append", now, "second");
  ledger.action(2, "two", "release", 0);
  ledger.notify({ ...event, tabId: "b" });
  expect(send).not.toHaveBeenCalled();
  ledger.action(3, "two", "attach", 0);
  expect(ledger.owner("b")).toBe(3);
  expect(send.mock.calls.map(([id, message]) => [id, message.startedAt])).toEqual([[3, now], [3, now]]);
  expect(ledger.action(2, "two", "finish", now)).toBe(false);
  expect(ledger.action(3, "two", "finish", now)).toBe(true);
  const query = ledger.observe([row], read);
  ledger.action(3, "two", "start", now + 150, "second");
  await query;
  expect(send).toHaveBeenCalledTimes(2);
});

it("索引在完成后迟到只补绑定，原终端退出后不再读文件", async () => {
  const { ledger, send, row, read, now } = fixture();
  ledger.action(2, "two", "start", now, "second");
  ledger.action(2, "two", "finish", now);
  await ledger.observe([row], read);
  ledger.close("two");
  await ledger.observe([row], read);
  expect(read).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(2, expect.objectContaining({ binding: "new" }));
});

it("列表与索引同时读取两份相同输入，任一先返回都不能先写错再纠正", async () => {
  const { ledger, send, row, read, now } = fixture();
  ledger.action(2, "two", "start", now, "second");
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  const pending = ledger.observe([row], async () => { await blocked; return read(); });
  await ledger.observe([{ ...row, filePath: "/history/other", resumeId: "other" }], read);
  expect(send).not.toHaveBeenCalled();
  resume();
  await pending;
  expect(send).not.toHaveBeenCalled();
});

it.each([10_000, 10_001])("原生开始只接收十秒内的提交，间隔 %i 毫秒", async delay => {
  const { ledger, event, now, row, read, send } = fixture();
  ledger.action(1, "one", "start", now - 20_000, "上一轮", "old-turn");
  ledger.action(1, "one", "prepare", now + 50 - delay, "second");
  ledger.notify({ ...event, notificationKind: "started" });
  await ledger.observe([row], read);
  expect(read).toHaveBeenCalledTimes(delay === 10_000 ? 1 : 0);
  expect(send.mock.calls.filter(([, m]) => m.binding)).toHaveLength(delay === 10_000 ? 1 : 0);
});

it("原生换轮接收的输入与另一标签相同，关闭任一方也不得认领历史", async () => {
  const { ledger, event, now, row, read, send } = fixture();
  ledger.action(1, "one", "start", now - 1000, "上一轮", "old-turn");
  ledger.action(2, "two", "start", now, "second");
  ledger.action(1, "one", "prepare", now, "second");
  ledger.notify({ ...event, threadId: "old", notificationKind: "started" });
  ledger.close("one");
  await ledger.observe([row], read);
  expect(read).toHaveBeenCalledOnce();
  expect(send.mock.calls.some(([, message]) => message.binding)).toBe(false);
});

it.each(["开始后关闭", "开始前关闭", "先发送再关闭", "双方待确认"])("等待开始时另一标签同文，%s 也不能认领它的历史", async mode => {
  const { ledger, now, row, read, send } = fixture();
  if (mode === "先发送再关闭") ledger.action(1, "one", "start", now, "second");
  ledger.action(2, "two", "prepare", now + 5, "second");
  if (mode === "双方待确认") ledger.action(1, "one", "prepare", now + 10, "second");
  else {
    if (mode !== "先发送再关闭") ledger.action(1, "one", "start", now + 10, "second");
    ledger.action(1, "one", "finish", mode === "先发送再关闭" ? now : now + 10);
  }
  if (mode !== "开始后关闭") ledger.close("one");
  ledger.action(2, "two", "start", Date.now() + 50);
  if (mode === "开始后关闭") ledger.close("one");
  await ledger.observe([row], read);
  expect(read).toHaveBeenCalledOnce();
  expect(send.mock.calls.some(([, message]) => message.binding)).toBe(false);
});

it("另一标签过期待确认的同文不妨碍本轮绑定", async () => {
  const { ledger, now, row, read, send } = fixture();
  ledger.action(1, "one", "prepare", now - 10_001, "second");
  ledger.action(2, "two", "prepare", now, "second");
  ledger.action(2, "two", "start", now + 30);
  await ledger.observe([row], read);
  expect(send).toHaveBeenCalledWith(2, expect.objectContaining({ binding: "new" }));
});

it("直接回车可早于工作状态，重复索引不回读，旧页面不能抢回终端", async () => {
  const { ledger, send, row, read, now } = fixture();
  ledger.action(2, "two", "prepare", now, "second");
  ledger.action(2, "two", "start", now + 50);
  expect(ledger.action(1, "two", "attach", 0)).toBe(false);
  await ledger.observe([row], read);
  await ledger.observe([row], read);
  expect(send).toHaveBeenCalledWith(2, expect.objectContaining({ binding: "new" }));
  expect(read).toHaveBeenCalledTimes(1);
});

it("取消、重启和子任务不能完成主任务", async () => {
  const { ledger, send, event, row, read, now } = fixture();
  ledger.action(2, "two", "start", now, "second");
  ledger.notify({ ...event, tabId: "b", agentId: "child" });
  expect(send).toHaveBeenCalledWith(2, expect.objectContaining({ completionKind: "subagent" }));
  const pending = ledger.observe([row], read);
  ledger.action(2, "two", "cancel", now, "interrupted");
  expect(ledger.action(2, "two", "finish", now)).toBe(false);
  ledger.close("two");
  ledger.open("replacement", "b", "gemini", [event.cwd], 2);
  await pending;
  expect(send).toHaveBeenCalledTimes(1);
});

it("整秒时间只接受本秒提交且文件确已更新的完整输入", async () => {
  const { ledger, send, row } = fixture("antigravity");
  const at = Math.floor(Date.now() / 1000) * 1000 - 2000;
  ledger.action(2, "two", "start", at + 624, "second");
  const input = { at, through: at + 999, text: "second" };
  await ledger.observe([{ ...row, date: at + 500 }], async () => input);
  await ledger.observe([{ ...row, date: at + 710 }], async () => ({ ...input, at: at - 1000, through: at - 1 }));
  expect(send).not.toHaveBeenCalled();
  await ledger.observe([{ ...row, date: at + 720 }], async () => input);
  expect(send).toHaveBeenCalledWith(2, expect.objectContaining({ binding: "new" }));
});

it("两个历史同文、子任务、跨项目和过期输入均不能绑定", async () => {
  const { ledger, send, row, read, now } = fixture();
  ledger.action(2, "two", "start", now, "second");
  await ledger.observe([{ ...row, dirKey: "/workspace/else" }, { ...row, codexRelationship: { kind: "subagent" } }], read);
  expect(read).not.toHaveBeenCalled();
  await ledger.observe([row], async () => ({ at: now - 1, text: "second" }));
  await ledger.observe([{ ...row, date: now + 81 }, { ...row, filePath: "/history/other", resumeId: "other" }], read);
  expect(send).not.toHaveBeenCalled();
});

it("I05 尚无计时轮次的普通提醒随终端移交", () => {
  const { ledger, send, now } = fixture();
  const row = { tab: "a", turn: 0, provider: "gemini", session: "old", project: "sample", name: "tab",
    at: now, unread: 0, state: "notice" as const, running: false };
  ledger.action(1, "one", "tray", 0, "notice");
  ledger.rememberTray(1, new Map([["a", row]]));
  ledger.action(1, "one", "release", 0);
  ledger.action(3, "one", "attach", 0);
  expect(send).toHaveBeenLastCalledWith(3, expect.objectContaining({ tray: expect.objectContaining({ ...row, at: expect.any(Number) }) }));
});

it("W01–W05 同轮重复开始保留等待，不同原生轮次隔离旧等待与回执", () => {
  const { ledger, send, now, event } = fixture();
  ledger.action(1, "one", "start", now, undefined, "first");
  const start = { ...event, threadId: "old", notificationKind: "started" };
  ledger.notify({ ...start, turnId: "first" });
  expect(send).toHaveBeenLastCalledWith(1, expect.objectContaining({ startedAt: now }));
  ledger.notify(start);
  expect(send).toHaveBeenLastCalledWith(1, expect.objectContaining({ startedAt: now + 50 }));
  ledger.notify({ ...start, notificationKind: "attention", turnId: "first" });
  expect(send).toHaveBeenCalledTimes(2);
  expect(ledger.action(1, "one", "finish", now)).toBe(false);
  expect(ledger.action(1, "one", "finish", now + 50)).toBe(true);
});

it.each(["claude", "antigravity"])("W02 W04 %s 无编号新请求淘汰交接前的旧事件", provider => {
  for (const notificationKind of ["attention", "failed", "interrupted", undefined]) {
    const { ledger, send, event, now } = fixture(provider);
    ledger.action(1, "one", "start", now);
    const start = { ...event, threadId: "old", turnId: undefined, notificationKind: "started" };
    ledger.notify(start); ledger.notify(start);
    expect(send).toHaveBeenLastCalledWith(1, expect.objectContaining({ startedAt: now }));
    ledger.action(1, "one", "release", 0); send.mockClear();
    ledger.notify({ ...start, notificationKind });
    ledger.notify({ ...start, timestamp: new Date(now + 100).toISOString() });
    ledger.action(2, "one", "attach", 0);
    expect(send.mock.calls.map(([, e]) => [e.startedAt, e.notificationKind])).toEqual([[now + 100, undefined], [now + 100, "started"]]);
  }
});
it("I05 手动秒表及取消后的零起点覆盖旧轮次快照", () => {
  const { ledger, send, now } = fixture();
  ledger.action(1, "one", "start", now); ledger.action(1, "one", "finish", now);
  ledger.action(1, "one", "tray", now, "notice");
  for (const manual of [true, false]) {
    const row = { tab: "a", provider: "gemini", session: "old", project: "", name: "", turn: now, clock: manual ? now + 1 : 0,
      at: now, unread: 0, state: "notice" as const, running: manual, manual, timerHidden: true };
    ledger.rememberTray(1, new Map([["a", row]]));
    ledger.action(1, "one", "release", 0); ledger.action(1, "one", "attach", 0);
    expect(send).toHaveBeenLastCalledWith(1, expect.objectContaining({ tray: expect.objectContaining({ ...row, at: expect.any(Number) }) }));
  }
});

it.each(["claude", "gemini", "antigravity", "grok", "codex"])("I05 W01–05 %s 上轮结束后交接时的下一轮及后续提醒不丢", provider => {
  for (const notificationKind of ["attention", "failed", "interrupted", undefined]) {
    const { ledger, send, now, event } = fixture(provider);
    ledger.action(1, "one", "start", now, undefined, "previous");
    ledger.action(1, "one", "finish", now); ledger.action(1, "one", "release", 0);
    const at = Date.now() + 100;
    const next = { ...event, threadId: "old", turnId: provider === "codex" ? "new" : undefined, timestamp: new Date(at).toISOString() };
    ledger.notify({ ...next, notificationKind: "started" }); ledger.notify({ ...next, notificationKind });
    ledger.action(3, "one", "attach", 0);
    expect(send.mock.calls.map(([, e]) => [e.startedAt, e.notificationKind])).toEqual([[at, undefined], [at, "started"], [at, notificationKind]]);
    expect(ledger.action(3, "one", "finish", at)).toBe(true);
  }
});
it("I05 完成回包前迁出再移回，只有持有页面能确认未读已经同步", () => {
  const { ledger, send, now } = fixture();
  ledger.action(1, "one", "start", now); ledger.action(1, "one", "finish", now, "unread");
  for (const owner of [1, 2]) {
    ledger.action(owner, "one", "release", 0); ledger.action(3 - owner, "one", "attach", 0);
    expect(ledger.action(owner, "one", "tray", now, "view")).toBe(false);
    expect(send).toHaveBeenLastCalledWith(3 - owner, expect.objectContaining({ outcome: "done", tray: expect.objectContaining({ unread: 1 }) }));
  }
  expect(ledger.action(1, "one", "tray", now, "view")).toBe(true);
  ledger.action(1, "one", "attach", 0); expect(send.mock.calls.at(-1)![1].tray.unread).toBe(0);
});

it.each(["claude", "gemini", "antigravity", "grok", "codex"])("I05 %s 首次开始和关注均在移交期间到达，按原始时间回放", provider => {
  const { ledger, send, event } = fixture(provider);
  ledger.action(1, "one", "release", 0);
  const at = Date.now() - 5000;
  const next = { ...event, threadId: "old", timestamp: new Date(at).toISOString() };
  ledger.notify({ ...next, notificationKind: "started" });
  ledger.notify({ ...next, timestamp: new Date(at + 100).toISOString(), notificationKind: "attention" });
  ledger.action(3, "one", "attach", 0);
  expect(send.mock.calls.map(([, e]) => [e.startedAt, e.notificationKind])).toEqual([[at, undefined], [at, "started"], [at, "attention"]]);
});
it("W01 Codex 仅当前持有者可恢复同一失败轮次，移窗后可以正常完成", () => {
  const { ledger, send, now } = fixture("codex");
  ledger.action(1, "one", "start", now); ledger.action(1, "one", "cancel", now, "failed");
  expect(ledger.action(2, "one", "resume", now)).toBe(false);
  expect(ledger.action(1, "one", "resume", now + 1)).toBe(false);
  expect(ledger.action(1, "one", "resume", now)).toBe(true);
  ledger.action(1, "one", "release", 0); ledger.action(3, "one", "attach", 0);
  expect(send.mock.calls.at(-1)![1]).toMatchObject({ startedAt: now, outcome: undefined, finishedAt: undefined });
  expect(ledger.action(3, "one", "finish", now)).toBe(true);
  expect(ledger.action(3, "one", "resume", now)).toBe(false);
});
