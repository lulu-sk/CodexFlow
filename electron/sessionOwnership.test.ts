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
