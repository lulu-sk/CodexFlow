// SPDX-License-Identifier: Apache-2.0
import { connect } from "node:net";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canHintCodex } from "./codex";
import { describe, expect, it, vi } from "vitest";
import { BUILT_IN_AGENT_PROVIDER_IDS } from "../providers/ids";
import { SessionOwnership } from "../sessionOwnership";
import { ControlBridge } from "./bridge";
import { parseControl, type ControlOffer, type ControlResult, type Delivery } from "./protocol";
import { controlHint, withControlHint } from "./hint";

/** 按真实传输格式发送请求，连接被拒绝或中断时返回空值。 */
async function send(link: string, ...args: string[]): Promise<ControlResult | undefined> {
  const socket = connect(link.slice(64));
  socket.setTimeout(2000, () => socket.destroy());
  socket.write(link.slice(0, 64) + JSON.stringify(args) + "\n");
  let output = "";
  try {
    for await (const chunk of socket.setEncoding("utf8")) output += chunk;
  } catch { return; }
  if (output) return JSON.parse(output);
}

/** 通过真实管道模拟两扇窗口各自领取本窗口的请求。 */
async function setupAgents(provider = "codex", claudeHook = true, startupDirectory?: string) {
  const deliveries: Array<Delivery & { window: number }> = [];
  let startupId = "";
  const bridge = new ControlBridge(() => true, offer => {
    const owner = offer.ptyId === "a" ? 1 : 2;
    if (offer.clearReply) {
      expect(bridge.claim(offer.id, owner)).toBeUndefined();
      return;
    }
    const request = bridge.claim(offer.id, owner)!;
    const action = request.action;
    if (action.op === "deliver") {
      deliveries.push({ ...action, window: owner });
      if (action.startup) { startupId = offer.id; return; }
      bridge.finish(offer.id, owner, { ok: action.text !== "拒收" });
    } else if (action.op === "resume") {
      const state = action.query || action.title === "重名" ? "candidates" : action.read ? "read" : action.id ? "reused" : "opened";
      bridge.finish(offer.id, owner, { ok: true, state, recipient: "b", tabId: "tab-b", label: "review",
        expectedSessionId: action.id === "失效" ? undefined : action.id === "已退出" ? "exited" : "session-b" });
    } else if (action.op === "verifyResume") {
      expect(owner).toBe(2);
      expect(action.tabId).toBe("tab-b");
      bridge.finish(offer.id, owner, action.expectedSessionId === "session-b" ? { ok: true } : { ok: false, error: "Agent not ready" });
    } else {
      const recipient = action.op === "session" ? "b" : "tabId" in action ? action.tabId : undefined;
      bridge.finish(offer.id, owner, { ok: true, recipient, tabId: recipient, label: "review" });
    }
  });
  const a = await bridge.prepare(false);
  const b = await bridge.prepare(true, provider);
  if (provider === "claude") b.markHinted(claudeHook);
  a.bind("a"); b.bind("b", startupDirectory);
  /** 由用例决定首次提交或拒绝的时间，模拟用户处理信任弹窗。 */
  async function finishStartup(result: ControlResult) {
    expect(bridge.valid(startupId, 2)).toBe(true);
    bridge.finish(startupId, 2, result);
    await Promise.resolve();
  }
  return { bridge, deliveries, a: a.link, b: b.link, finishStartup };
}

describe("跨终端联动", () => {
  /** 走真实订阅和窗口领取，按用例决定每次回执。 */
  async function waitingReply(continuous = false) {
    const attempts: Delivery[] = [], notices: Delivery[] = [], cleared: string[] = [];
    const window = { available: true, missed: "" };
    const live = new Set(["a", "b"]);
    let pending = "";
    const bridge = new ControlBridge(id => live.has(id), offer => {
      if (offer.clearReply) { cleared.push(offer.id); return; }
      if (!window.available) { window.missed = offer.id; return; }
      const action = bridge.claim(offer.id, 1)!.action;
      if (action.op === "deliver" && action.mode === "reply") {
        attempts.push({ ...action });
        pending = offer.id;
      } else {
        if (action.op === "deliver") notices.push(action);
        bridge.finish(offer.id, 1, { ok: true, recipient: "b", tabId: "tab-b", label: "审查" });
      }
    });
    const receiver = await bridge.prepare(false, "codex");
    receiver.bind("a");
    (await bridge.prepare(false, "claude")).bind("b");
    /** 同时覆盖发布后已消费的单轮订阅和仍在监听的持续订阅。 */
    async function complete(turn: number) {
      if (!continuous || turn === 1)
        expect(await send(receiver.link, "watch", JSON.stringify({ tabId: "tab-b", onComplete: "reply", continuous }))).toMatchObject({ ok: true });
      bridge.signal("b", { state: "working", startedAt: turn });
      bridge.signal("b", { state: "done", startedAt: turn, preview: "正文" + turn });
    }
    await complete(1);
    return { bridge, attempts, notices, cleared, complete, receiver, window, live, id: () => pending,
      finish: (result: ControlResult) => bridge.finish(pending, 1, result) };
  }

  it("回复留在队首，重复回执无效，忙时不插队，恢复后按原序各送一次", async () => {
    const h = await waitingReply();
    try {
      vi.useFakeTimers();
      const old = h.id();
      h.finish({ ok: false, deferred: true, reminded: true, tabId: "receiver" });
      await h.complete(2);
      expect(h.attempts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1500);
      expect(h.attempts[1]).toMatchObject({ replyId: h.attempts[0].replyId, tabId: "receiver", text: "正文1", reminded: true });
      expect(h.id()).not.toBe(old);
      h.bridge.finish(old, 1, { ok: true });
      h.bridge.signal("a", { state: "working", startedAt: 3 });
      h.finish({ ok: false, deferred: true });
      await vi.advanceTimersByTimeAsync(6000);
      expect(h.attempts).toHaveLength(2);
      h.bridge.signal("a", { state: "done", startedAt: 3 });
      expect(h.attempts[2]).toMatchObject({ text: "正文1", reminded: true });
      h.finish({ ok: true });
      await vi.advanceTimersByTimeAsync(1);
      expect(h.cleared).toEqual([h.attempts[0].replyId]);
      expect(h.attempts[3]).toMatchObject({ text: "正文2" });
      expect(h.attempts[3].replyId).not.toBe(h.attempts[0].replyId);
      h.finish({ ok: false, state: "unknown", deferred: true });
      await vi.advanceTimersByTimeAsync(60000);
      expect(h.attempts).toHaveLength(4);
    } finally { h.bridge.stop(); vi.useRealTimers(); }
  });

  it("已领取的重试超时后只提示检查，迟到的未写入回执也不能补发", async () => {
    const h = await waitingReply();
    try {
      vi.useFakeTimers();
      h.finish({ ok: false, deferred: true, reminded: true });
      await vi.advanceTimersByTimeAsync(62000);
      expect(h.bridge.valid(h.id(), 1)).toBe(false);
      h.finish({ ok: false, deferred: true });
      await vi.advanceTimersByTimeAsync(60000);
      expect(h.attempts).toHaveLength(2);
      expect(h.notices).toMatchObject([{ mode: "notify", event: "partial", reminded: true, replyId: h.attempts[0].replyId }]);
    } finally { h.bridge.stop(); vi.useRealTimers(); }
  });

  it.each(["source", "source-interrupt", "continuous-source"])("来源退出或中断下一轮后，已完成的回复仍会送达 %s", async reason => {
    const h = await waitingReply(reason === "continuous-source");
    try {
      vi.useFakeTimers();
      h.finish({ ok: false, deferred: true, tabId: "receiver" });
      await vi.advanceTimersByTimeAsync(1);
      if (reason === "source-interrupt") {
        h.bridge.signal("b", { state: "working", startedAt: 2 });
        h.bridge.signal("b", { state: "interrupted", startedAt: 2 });
      } else {
        h.live.delete("b");
        h.bridge.revoke("b");
      }
      expect(h.cleared).toEqual([]);
      await vi.advanceTimersByTimeAsync(1500);
      expect(h.bridge.valid(h.id(), 1)).toBe(true);
      expect(h.attempts[1]).toEqual({ ...h.attempts[0], tabId: "receiver" });
      h.finish({ ok: true });
      await vi.advanceTimersByTimeAsync(60000);
      expect(h.attempts).toHaveLength(2);
      expect(h.cleared).toEqual([h.attempts[0].replyId]);
    } finally { h.bridge.stop(); vi.useRealTimers(); }
  });

  it.each([false, true])("接收方中断时收起等待提示，队首和后续回复都只提醒一次，持续订阅 %s", async continuous => {
    const h = await waitingReply(continuous);
    try {
      vi.useFakeTimers();
      h.finish({ ok: false, deferred: true, reminded: continuous, tabId: "receiver" });
      await h.complete(2);
      h.bridge.signal("a", { state: "working", startedAt: 3 });
      h.bridge.signal("a", { state: "interrupted", startedAt: 3 });
      await vi.advanceTimersByTimeAsync(1);
      expect(h.cleared).toEqual([h.attempts[0].replyId]);
      expect(h.notices).toMatchObject([{ mode: "notify", text: "正文1" }, { mode: "notify", text: "正文2" }]);
      await vi.advanceTimersByTimeAsync(60000);
      expect(h.attempts).toHaveLength(1);
      expect(h.notices).toHaveLength(2);
    } finally { h.bridge.stop(); vi.useRealTimers(); }
  });

  it("重载期间无人领取时保留原队首，旧请求失效，窗口恢复后只送一次", async () => {
    const h = await waitingReply();
    try {
      vi.useFakeTimers();
      h.finish({ ok: false, deferred: true, tabId: "receiver", reminded: true });
      await h.complete(2);
      h.window.available = false;
      await vi.advanceTimersByTimeAsync(6300);
      expect(h.window.missed).toBeTruthy();
      expect(h.bridge.claim(h.window.missed, 2)).toBeUndefined();
      expect(h.cleared).toEqual([]);
      h.window.available = true;
      await vi.advanceTimersByTimeAsync(1200);
      expect(h.attempts[1]).toMatchObject({ text: "正文1", replyId: h.attempts[0].replyId, reminded: true });
      h.finish({ ok: true });
      await vi.advanceTimersByTimeAsync(1);
      expect(h.attempts[2].text).toBe("正文2");
      h.finish({ ok: true });
      await vi.advanceTimersByTimeAsync(60000);
      expect(h.attempts).toHaveLength(3);
      expect(h.notices).toEqual([]);
    } finally { h.bridge.stop(); vi.useRealTimers(); }
  });

  it.each(["cancel", "target", "stop", "inflight"])("排队后 %s 撤权，计时和迟到回执均不能恢复投递", async reason => {
    const h = await waitingReply();
    try {
      vi.useFakeTimers();
      h.finish({ ok: false, deferred: true });
      await vi.advanceTimersByTimeAsync(reason === "inflight" ? 1500 : 1);
      if (reason === "cancel" || reason === "inflight") expect(await send(h.receiver.link, "cancel", '{"tabId":"tab-b"}')).toMatchObject({ state: "cancelled" });
      else if (reason === "stop") h.bridge.stop();
      else h.bridge.revoke("a");
      expect(h.bridge.valid(h.id(), 1)).toBe(false);
      h.finish({ ok: false, deferred: true });
      await vi.advanceTimersByTimeAsync(60000);
      expect(h.attempts).toHaveLength(reason === "inflight" ? 2 : 1);
      expect(h.notices).toHaveLength(0);
    } finally { h.bridge.stop(); vi.useRealTimers(); }
  });

  it.each([59999, 60000, 60001])("联动在 %i 毫秒返回只投递一次", async delay => {
    vi.useFakeTimers();
    const offer = vi.fn(({ id }: ControlOffer) => {
      bridge.claim(id, 2);

    });
    const bridge = new ControlBridge(() => true, offer);
    try {
      const result = (bridge as any).dispatch("target", { action: { op: "deliver", mode: "send", text: "正文" } });
      const id = offer.mock.calls[0][0].id;
      vi.advanceTimersByTime(delay);
      if (delay < 60000) bridge.finish(id, 2, { ok: true, state: "submitted" });
      const receipt = await result;
      expect(receipt.state).toBe(delay < 60000 ? "submitted" : "unknown");
      bridge.finish(id, 2, { ok: true, state: "submitted" });
      await vi.advanceTimersByTimeAsync(10);
      expect(receipt.state).toBe("submitted");
      expect(offer).toHaveBeenCalledOnce();
    } finally { bridge.stop(); vi.useRealTimers(); }
  });
  it("I05 主进程核实换轮后，旧回执不释放空闲消息，新轮完成只投递一次", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      const ledger = new SessionOwnership(vi.fn(), undefined, (id, previous, next) => bridge.replaceTurn(id, previous, next));
      const first = Date.now() - 500, second = first + 100;
      ledger.open("b", "b", "codex", ["/sample"], 2, "session");
      ledger.action(2, "b", "start", first, undefined, "first");
      bridge.signal("b", { state: "working", startedAt: first });
      bridge.signal("b", { state: "input", startedAt: first, kind: "question", prompt: "旧题" });
      expect(await send(a, "send", '{"tabId":"b","text":"等空闲","timing":"idle"}')).toMatchObject({ state: "queued" });
      ledger.releaseWindow(2);
      ledger.notify({ providerId: "codex", tabId: "b", threadId: "session", notificationKind: "started", turnId: "next",
        timestamp: new Date(second).toISOString(), cwd: "/sample" });
      ledger.action(3, "b", "attach", 0);
      bridge.signal("b", { state: "done", startedAt: first });
      expect(bridge.sessionInfo("b")?.startedAt).toBe(second);
      expect(deliveries).toHaveLength(0);
      bridge.signal("b", { state: "done", startedAt: second });
      bridge.signal("b", { state: "done", startedAt: second });
      expect(deliveries.map(item => item.text)).toEqual(["等空闲"]);
      expect(bridge.sessionInfo("b")?.startedAt).toBeUndefined();
    } finally { bridge.stop(); }
  });

  it("窗口只收到已接入的终端编号，关闭再开启不恢复旧连接", async () => {
    const changed = vi.fn();
    const bridge = new ControlBridge(id => id !== "gone", vi.fn(), changed);
    try {
      const pending = await bridge.prepare(false);
      (await bridge.prepare(false)).bind("gone");
      expect(changed).not.toHaveBeenCalled();
      (await bridge.prepare(false)).bind("first");
      (await bridge.prepare(true)).bind("second");
      expect(bridge.linkedPtyIds()).toEqual(["first", "second"]);
      bridge.revoke("first");
      bridge.stop();
      (await bridge.prepare(false)).bind("new");
      pending.bind("late");
      expect(changed.mock.calls.map(([ids]) => ids)).toEqual([["first"], ["first", "second"], ["second"], [], ["new"]]);
    } finally { bridge.stop(); }
  });

  it.each(["grok", "claude"])("%s 仅有提醒时可回传事件，不能伪造题面、审批或代答", async provider => {
    const { bridge, deliveries, a, b } = await setupAgents(provider, false);
    try {
      expect(bridge.sessionInfo("b")).toMatchObject({ input: "events-only", interrupt: provider === "claude" });
      expect(await send(a, "watch", '{"tabId":"b","onQuestion":"reply","onApproval":"notify"}'))
        .toMatchObject({ ok: true, input: "events-only" });
      bridge.signal("b", { state: "working", startedAt: 3 });
      bridge.signal("b", { state: "input", startedAt: 3, kind: "question", prompt: "错误的菜单", preview: "提问" });
      bridge.signal("b", { state: "input", startedAt: 3, kind: "approval", preview: "审批" });
      expect(await send(b, "claude-input", '{"event":"PermissionRequest","tool":"Read","input":{}}')).toMatchObject({ ok: false });
      expect(deliveries).toMatchObject([{ mode: "reply", event: "question", text: "提问" }, { mode: "notify", event: "approval" }]);
      expect(deliveries.every(item => !item.requestId)).toBe(true);
      expect(await send(a, "answer", '{"requestId":"fake","decision":"allow"}')).toMatchObject({ ok: false });
    } finally { bridge.stop(); }
  });

  it("Gemini 仅菜单问题产生一次性题号，审批始终只有提醒", async () => {
    const { bridge, deliveries, a } = await setupAgents("gemini");
    try {
      expect(await send(a, "watch", '{"tabId":"b","onQuestion":"reply","onApproval":"reply"}')).toMatchObject({ input: "gemini-menu" });
      bridge.signal("b", { state: "working", startedAt: 2 });
      bridge.signal("b", { state: "input", startedAt: 2, kind: "approval", preview: "需要审批", prompt: "Allow once" });
      expect(deliveries[0].requestId).toBeUndefined();
      bridge.signal("b", { state: "input", startedAt: 2, kind: "question", prompt: "环境？\n1. A\n2. B" });
      await vi.waitFor(() => expect(deliveries[1]?.requestId).toBeTruthy());
      const answer = JSON.stringify({ requestId: deliveries[1].requestId, choice: 2 });
      expect(await send(a, "answer", answer)).toMatchObject({ ok: true });
      expect(await send(a, "answer", answer)).toMatchObject({ ok: false });
    } finally { bridge.stop(); }
  });

  it("来源仍忙时目标已经完成，丢弃没有题号的旧提醒，只回传完成结果", async () => {
    const { bridge, deliveries, a } = await setupAgents("gemini");
    try {
      bridge.signal("a", { state: "working", startedAt: 1 });
      await send(a, "watch", '{"tabId":"b","onApproval":"reply","onComplete":"reply"}');
      bridge.signal("b", { state: "working", startedAt: 2 });
      bridge.signal("b", { state: "input", startedAt: 2, kind: "approval", preview: "审批" });
      bridge.signal("b", { state: "done", startedAt: 2, preview: "已处理" });
      bridge.signal("a", { state: "done", startedAt: 1 });
      expect(deliveries).toMatchObject([{ event: "done", text: "已处理" }]);
    } finally { bridge.stop(); }
  });

  it("Claude 等待超时交还原生界面，旧回答不能用于下一次相同请求", async () => {
    const { bridge, deliveries, a, b } = await setupAgents("claude");
    try {
      await send(a, "watch", '{"tabId":"b","onApproval":"reply"}');
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const raw = '{"event":"PermissionRequest","tool":"Read","input":{}}';
      const waiting = send(b, "claude-input", raw);
      await vi.waitFor(() => expect(deliveries).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(120000);
      expect(await waiting).toEqual({ ok: true });
      vi.useRealTimers();
      const next = send(b, "claude-input", raw);
      await vi.waitFor(() => expect(deliveries).toHaveLength(2));
      expect(await send(a, "answer", JSON.stringify({ requestId: deliveries[0].requestId, decision: "allow" }))).toMatchObject({ ok: false });
      expect(await send(a, "answer", JSON.stringify({ requestId: deliveries[1].requestId, decision: "deny" }))).toMatchObject({ ok: true });
      expect(await next).toMatchObject({ response: { decision: { behavior: "deny" } } });
    } finally { vi.useRealTimers(); bridge.stop(); }
  });

  it("Antigravity 拒绝空订阅，混合订阅只保留有效事件", async () => {
    const { bridge, deliveries, a } = await setupAgents("antigravity");
    try {
      expect(await send(a, "watch", '{"tabId":"b","onApproval":"reply"}')).toMatchObject({ ok: false, input: "none" });
      expect(await send(a, "session", '{"provider":"antigravity","onQuestion":"reply","onComplete":"reply"}'))
        .toMatchObject({ ok: true, state: "opened", input: "none", onQuestion: "none", onComplete: "reply" });
      bridge.signal("b", { state: "working", startedAt: 1 });
      bridge.signal("b", { state: "input", startedAt: 1, kind: "question", preview: "不支持" });
      bridge.signal("b", { state: "done", startedAt: 1, preview: "完成" });
      expect(deliveries).toMatchObject([{ mode: "reply", event: "done", text: "完成" }]);
    } finally { bridge.stop(); }
  });

  it("接收方中断时，已经领取但还未写入的回传立即失效，只保留通知", async () => {
    let pending = "";
    const noticed = vi.fn();
    const bridge = new ControlBridge(() => true, offer => {
      if (offer.clearReply) return;
      const action = bridge.claim(offer.id, 1)!.action;
      if (action.op === "deliver" && action.mode === "reply") { pending = offer.id; return; }
      if (action.op === "deliver") noticed(action.mode);
      bridge.finish(offer.id, 1, { ok: true, recipient: "b", tabId: "b", label: "B" });
    });
    try {
      const source = await bridge.prepare(false, "gemini");
      source.bind("a");
      (await bridge.prepare(false, "grok")).bind("b");
      await send(source.link, "watch", '{"tabId":"b","onComplete":"reply"}');
      bridge.signal("b", { state: "working", startedAt: 1 });
      bridge.signal("b", { state: "done", startedAt: 1 });
      expect(bridge.valid(pending, 1)).toBe(true);
      bridge.signal("a", { state: "working", startedAt: 2 });
      bridge.signal("a", { state: "interrupted", startedAt: 2 });
      expect(bridge.valid(pending, 1)).toBe(false);
      await vi.waitFor(() => expect(noticed).toHaveBeenCalledWith("notify"));
    } finally { bridge.stop(); }
  });

  it("只展示能力，创建会话默认无订阅，代答不能携带命令、额外权限或自定义按键", () => {
    expect(parseControl(["session", '{"task":"检查"}'])).toMatchObject({ onComplete: "none" });
    expect(parseControl(["watch", '{"name":"校对","onApproval":"reply"}'])).toMatchObject({ name: "校对", onComplete: "none" });
    expect(parseControl(["help", "watch"])).not.toContain("Return to idle");
    for (const fields of [{ decision: "always" }, { decision: "deny", choice: 1 }, { key: "y" }, { choice: 0 },
      { answers: ["a\rb"] }, { answers: [["A", "A"]] }, { decision: "allow", tool: "other" }])
      expect(() => parseControl(["answer", JSON.stringify({ requestId: "id", ...fields })])).toThrow();
    for (const fields of [{ onApproval: "yes" }, { onQuestion: true }, { name: "also" }, { manage: true }])
      expect(() => parseControl(["watch", JSON.stringify({ tabId: "b", ...fields })])).toThrow();
    expect(withControlHint("claude", "claude", true, "pwsh")).toContain('$env:CFCTL.json');
    expect(withControlHint("claude", "claude", true, "pwsh")).toContain('in Bash use "$CFCTL" <cmd>');
    expect(withControlHint("claude", "claude", true, "wsl")).toContain('$CFCTL.json');
    expect(withControlHint("claude --settings custom", "claude", true, "cmd")).not.toContain("CFCTL%.json");
  });

  it("Codex 题目同轮去重，拒绝其他终端、重复或人工回答后的回执，完成订阅保留", async () => {
    const { bridge, deliveries, a, b } = await setupAgents();
    try {
      const input = { state: "input", kind: "question", startedAt: 10, prompt: "第一题" } as const;
      bridge.signal("b", { state: "working", startedAt: 10 });
      bridge.signal("b", input);
      await send(a, "watch", '{"tabId":"b","onQuestion":"reply","onComplete":"notify"}');
      bridge.signal("b", input);
      expect(deliveries).toHaveLength(1);
      const answer = JSON.stringify({ requestId: deliveries[0].requestId, choice: 1 });
      expect(await send(b, "answer", answer)).toMatchObject({ ok: false });
      expect(await send(a, "answer", answer)).toMatchObject({ ok: true });
      expect(await send(a, "answer", answer)).toMatchObject({ ok: false });
      bridge.signal("b", { ...input, prompt: "第二题" });
      bridge.signal("b", { state: "resumed", startedAt: 10 });
      expect(await send(a, "answer", JSON.stringify({ requestId: deliveries[1].requestId, choice: 2 }))).toMatchObject({ ok: false });
      bridge.signal("b", { state: "done", startedAt: 10 });
      expect(deliveries).toMatchObject([{ event: "question" }, { event: "question" }, { event: "done", mode: "notify" }]);
    } finally { bridge.stop(); }
  });

  it("Claude 多题按顺序映射且多选必须合法，问题订阅不授予审批权", async () => {
    const { bridge, deliveries, a, b } = await setupAgents("claude");
    try {
      const questions = [{ question: "环境", options: [{ label: "测试" }] },
        { question: "范围", multiSelect: true, options: [{ label: "A" }, { label: "B" }] }];
      const raw = JSON.stringify({ event: "PreToolUse", tool: "AskUserQuestion", input: { questions } });
      expect(bridge.sessionInfo("b")).toMatchObject({ input: "claude-hook", interrupt: true });
      expect(await send(b, "claude-input", raw)).toEqual({ ok: true });
      await send(a, "watch", '{"tabId":"b","onQuestion":"reply","onError":"reply"}');
      bridge.signal("b", { state: "working", startedAt: 2 });
      expect(await send(b, "claude-input", '{"event":"PermissionRequest","tool":"Read","input":{}}')).toEqual({ ok: true });
      const waiting = send(b, "claude-input", raw);
      await vi.waitFor(() => expect(deliveries).toHaveLength(1));
      const requestId = deliveries[0].requestId;
      bridge.signal("b", { state: "input", startedAt: 2, kind: "question", preview: "重复提示" });
      expect(await send(b, "claude-input", raw)).toEqual({ ok: true });
      expect(deliveries).toHaveLength(1);
      for (const data of [{ decision: "allow" }, { answers: ["测试"] }, { answers: ["测试", ["other"]] }])
        expect(await send(a, "answer", JSON.stringify({ requestId, ...data }))).toMatchObject({ ok: false });
      expect(await send(a, "answer", JSON.stringify({ requestId, answers: ["测试", ["A", "B"]] }))).toMatchObject({ ok: true });
      expect(await waiting).toMatchObject({ response: { updatedInput: { questions, answers: { 环境: "测试", 范围: "A, B" } } } });
      bridge.signal("b", { state: "failed", startedAt: 2 });
      expect(deliveries[1]).toMatchObject({ event: "failed", mode: "reply" });
    } finally { bridge.stop(); }
  });

  it.each(["allow", "deny", "cancel", "interrupt", "revoke", "stop"])("Claude 审批只对本次有效，取消与撤权放回原生交互 %s", async action => {
    const { bridge, deliveries, a, b } = await setupAgents("claude");
    try {
      await send(a, "watch", '{"tabId":"b","onApproval":"reply"}');
      const observer = await bridge.prepare(false);
      observer.bind("observer");
      expect(await send(observer.link, "watch", '{"tabId":"b","onApproval":"reply"}')).toMatchObject({ ok: false });
      await send(observer.link, "watch", '{"tabId":"b","onApproval":"notify"}');
      bridge.signal("a", { state: "working", startedAt: 2 });
      const waiting = send(b, "claude-input", '{"event":"PermissionRequest","tool":"Read","input":{"file_path":"example"}}');
      await vi.waitFor(() => expect(deliveries).toMatchObject([{ mode: "notify", event: "approval" }]));
      expect(deliveries.shift()?.requestId).toBeUndefined();
      if (action === "cancel") expect(await send(a, "cancel", '{"tabId":"b"}')).toMatchObject({ ok: true });
      if (action === "stop") bridge.stop();
      if (action === "revoke") bridge.revoke("a");
      bridge.signal("a", { state: action === "interrupt" ? "interrupted" : "done", startedAt: 2 });
      if (action === "allow" || action === "deny") {
        await vi.waitFor(() => expect(deliveries).toHaveLength(1));
        await send(a, "answer", JSON.stringify({ requestId: deliveries[0].requestId, decision: action }));
        expect(await waiting).toEqual({ ok: true, response: { hookEventName: "PermissionRequest", decision: { behavior: action } } });
      } else {
        expect(await waiting).toEqual({ ok: true });
        expect(deliveries).toHaveLength(0);
      }
    } finally { bridge.stop(); }
  });

  it("续聊只能选一个目标，搜索、只读和仅打开均不允许订阅或夹带命令", () => {
    expect(parseControl(["resume", '{"query":" 输入 框 ","scope":"group","provider":"claude"}'])).toMatchObject({ query: "输入 框", scope: "group", provider: "claude" });
    expect(parseControl(["resume", '{"title":"校对","dir":"示例","task":"请检查"}'])).toMatchObject({ dir: "示例", task: "请检查", onComplete: "none" });
    expect(parseControl(["resume", '{"id":"h1","read":"last"}'])).toMatchObject({ id: "h1", read: "last" });
    for (const input of [{}, { query: " " }, { query: "找", id: "h1" }, { id: "h1", title: "标题" }, { query: "找", task: "发" },
      { query: "找", onComplete: "reply" }, { query: "找", read: "last" }, { id: "h1", read: true }, { id: "h1", read: "last", task: "发" },
      { title: "标题", onComplete: "notify" }, { id: "h1", dir: "示例", scope: "all" }, { id: "h1", scope: "others" },
      { id: "h1", task: "\n/exit" }, { id: "h1", task: " !命令" }, { id: "h1", task: "\x1b[2J" }, { id: "h1", expectedSessionId: "伪造" }])
      expect(() => parseControl(["resume", JSON.stringify(input)])).toThrow();
  });

  it("查找、只读、重名和单独恢复不投递，重复查询不回放，续聊成功后才投递一次", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      for (const [args, state] of [[{ query: "找" }, "candidates"], [{ id: "h1", read: "last" }, "read"],
        [{ title: "重名", task: "不要发" }, "candidates"], [{ title: "校对" }, "opened"], [{ id: "h1" }, "reused"]] as const) {
        const result = await send(a, "resume", JSON.stringify(args));
        expect(result).toEqual({ ok: true, state, tabId: "tab-b" });
        if (state === "candidates" || state === "read") expect(await send(a, "resume", JSON.stringify(args))).toEqual(result);
      }
      expect(await send(a, "resume", '{"id":"失效","task":"不要发"}')).toMatchObject({ ok: false });
      expect(await send(a, "resume", '{"id":"已退出"}')).toEqual({ ok: false, tabId: "tab-b", error: "Agent not ready" });
      expect(deliveries).toEqual([]);
      expect(await send(a, "resume", '{"id":"h1","task":"拒收"}')).toMatchObject({ ok: false, tabId: "tab-b" });
      deliveries.length = 0;
      const input = '{"title":"校对","task":"检查原文"}';
      expect(await send(a, "resume", input)).toMatchObject({ state: "submitted", tabId: "tab-b" });
      expect(await send(a, "resume", input)).toMatchObject({ replay: true });
      expect(deliveries).toMatchObject([{ mode: "send", text: "检查原文", initial: true, expectedSessionId: "session-b" }]);
    } finally { bridge.stop(); }
  });

  it("复用忙碌会话时排队保留原会话编号，只回传续聊任务的回复", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      bridge.signal("b", { state: "working", startedAt: 1 });
      const input = '{"id":"h1","task":"复核","onComplete":"reply"}';
      expect(await send(a, "resume", input)).toMatchObject({ state: "queued", tabId: "tab-b" });
      expect(await send(a, "resume", input)).toMatchObject({ replay: true });
      expect(deliveries).toEqual([]);
      bridge.signal("b", { state: "done", startedAt: 1, preview: "旧结果" });
      expect(deliveries).toMatchObject([{ mode: "send", text: "复核", expectedSessionId: "session-b", initial: false }]);
      bridge.signal("b", { state: "working", startedAt: 2 });
      bridge.signal("b", { state: "done", startedAt: 2, preview: "新结果" });
      expect(deliveries.map(item => item.text)).toEqual(["复核", "新结果"]);
    } finally { bridge.stop(); }
  });

  it("明确指定目标和回传策略，不能从命令行伪造内部投递、提权参数或终端按键", () => {
    expect(parseControl(["send", '{"index":3,"dir":"示例","text":"检查"}'])).toMatchObject({ index: 3, onComplete: "none" });
    expect(parseControl(["send", '{"tabNumber":2,"text":"检查"}'])).toMatchObject({ tabNumber: 2 });
    for (const op of ["watch", "latest"]) {
      expect(parseControl([op, '{"tabNumber":2}'])).toMatchObject({ tabNumber: 2 });
      for (const tabNumber of [0, -1, 1.5, "2", null, Number.MAX_SAFE_INTEGER + 1])
        expect(() => parseControl([op, JSON.stringify({ tabNumber })])).toThrow();
      for (const field of [{ tabId: "b" }, { index: 2 }, { name: "B" }])
        expect(() => parseControl([op, JSON.stringify({ tabNumber: 2, ...field })])).toThrow();
    }
    expect(parseControl(["watch", '{"tabId":"x"}'])).toMatchObject({ onComplete: "notify" });
    expect(parseControl(["terminal", '{"admin":true}'])).toMatchObject({ admin: true });
    for (const args of [["deliver"], ["signal"], ["terminal", '{"admin":true,"command":"test"}'], ["session", '{"admin":"true"}'],
      ["session", '{"dir":"x","target":"y"}'], ["watch", '{"tabId":"x","index":1}'], ["watch", '{"index":0}'],
      ["watch", '{"index":1,"onComplete":"none"}'], ["watch", '{"index":1,"followUp":"继续"}'], ["send", '{"index":1,"text":"/exit"}'],
      ["send", '{"index":1,"text":"a\\rb"}'], ["send", '{"text":"缺少目标"}'], ["tabs", '{"all":true}']])
      expect(() => parseControl(args)).toThrow();
  });

  it.each([ ["codex", "steer-or-queue"], ["claude", "between-tools-or-queue"], ["gemini", "queue-unless-steering-enabled"], ["grok", "queue"] ])(
    "%s 当前补充先提交，保留原回传和下一轮消息", async (provider, busyInput) => {
      const { bridge, deliveries, a } = await setupAgents(provider);
      try {
        bridge.signal("b", { state: "working", startedAt: 1 });
        await send(a, "watch", '{"tabId":"b","onComplete":"reply"}');
        expect(await send(a, "send", '{"tabId":"b","text":"起个名字","timing":"idle"}')).toMatchObject({ state: "queued" });
        const correction = '{"tabId":"b","text":"换成鲸鱼","timing":"now"}';
        expect(await send(a, "send", correction)).toMatchObject({ state: "submitted", busyInput });
        expect(await send(a, "send", correction)).toMatchObject({ replay: true });
        expect(deliveries).toMatchObject([{ mode: "send", activeTurn: 1, text: "换成鲸鱼" }]);
        bridge.signal("b", { state: "done", startedAt: 1, preview: "鲸鱼回家" });
        expect(deliveries.map(item => item.text)).toEqual(["换成鲸鱼", "鲸鱼回家", "起个名字"]);
      } finally { bridge.stop(); }
    });

  it("Antigravity 忙时立即补充也要等空闲，重复请求只投递一次", async () => {
    const { bridge, deliveries, a } = await setupAgents("antigravity");
    try {
      bridge.signal("b", { state: "working", startedAt: 1 });
      const input = '{"tabId":"b","text":"补充说明","timing":"now"}';
      expect(await send(a, "send", input)).toMatchObject({ ok: true, state: "queued" });
      expect(await send(a, "send", input)).toMatchObject({ replay: true });
      expect(deliveries).toHaveLength(0);
      bridge.signal("b", { state: "done", startedAt: 1 });
      await vi.waitFor(() => expect(bridge.sessionInfo("b")?.busy).toBeFalsy());
      expect(deliveries).toMatchObject([{ mode: "send", text: "补充说明", activeTurn: undefined }]);
    } finally { bridge.stop(); }
  });

  it("有审批或请求单独回复时等待，不能用插话代答或取到旧结果", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      expect(() => parseControl(["send", '{"index":1,"text":"改","timing":"stop"}'])).toThrow();
      bridge.signal("b", { state: "working", startedAt: 1 });
      expect(await send(a, "send", '{"tabId":"b","text":"问标题","timing":"now","onComplete":"reply"}')).toMatchObject({ state: "queued" });
      bridge.signal("b", { state: "input", startedAt: 1, kind: "approval", prompt: "允许吗？" });
      expect(await send(a, "send", '{"tabId":"b","text":"别忘了","timing":"now"}')).toMatchObject({ state: "queued" });
      expect(deliveries).toEqual([]);
      bridge.signal("b", { state: "done", startedAt: 1, preview: "旧结果" });
      await vi.waitFor(() => expect(deliveries.map(item => item.text)).toEqual(["问标题", "别忘了"]));
    } finally { bridge.stop(); }
  });

  it("长消息完整出队，旧轮不串入回复，重试不重复发，保留正文的引用和换行", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      const text = "开头\n" + "\t中文🌸\n".repeat(15000) + "结尾";
      expect(parseControl(["session", JSON.stringify({ task: text, onComplete: "reply", followUp: text })])).toMatchObject({ agent: { task: text }, followUp: text });
      for (const invalid of ["\n /exit", "\t!命令", "\x1b[2J", "\u202e隐藏", "\n"]) {
        expect(() => parseControl(["send", JSON.stringify({ tabId: "b", text: invalid })])).toThrow();
      }
      bridge.signal("b", { state: "working", startedAt: 1 });
      const input = JSON.stringify({ tabId: "b", text, onComplete: "reply" });
      expect(await send(a, "send", input)).toMatchObject({ ok: true, state: "queued" });
      expect(await send(a, "send", input)).toMatchObject({ replay: true });
      expect(deliveries).toHaveLength(0);
      bridge.signal("b", { state: "done", startedAt: 1, preview: "上一轮" });
      expect(deliveries).toMatchObject([{ mode: "send", text }]);
      bridge.signal("b", { state: "working", startedAt: 2 });
      bridge.signal("b", { state: "done", startedAt: 2, preview: "> Haiku · 上下文: 未知 · 知识截止：2025年1月\n\n> 引用\n" + text });
      expect(deliveries).toMatchObject([{ mode: "send" }, { mode: "reply", text: "> 引用\n" + text }]);
      bridge.signal("b", { state: "working", startedAt: 3 });
      bridge.signal("b", { state: "done", startedAt: 3, preview: "> GPT | Context 128 | 32 | 2024-06\n\n原文" });
      expect(await send(a, "latest", '{"tabId":"b"}')).toMatchObject({ latest: { preview: "原文" } });
      bridge.signal("b", { state: "working", startedAt: 4 });
      bridge.signal("b", { state: "done", startedAt: 4, preview: "> 📌 **Claude · 上下文 未知 · 输出上限未知 · 知识截止 2025年1月**\n\n示例回复" });
      expect(await send(a, "latest", '{"tabId":"b"}')).toMatchObject({ latest: { preview: "示例回复" } });
      const quote = "> GPT · 方案1 · 方案2 · 2024-06\n\n正文";
      bridge.signal("b", { state: "working", startedAt: 5 });
      bridge.signal("b", { state: "done", startedAt: 5, preview: quote });
      expect(await send(a, "latest", '{"tabId":"b"}')).toMatchObject({ latest: { preview: quote } });
    } finally { bridge.stop(); }
  });

  it.each(["cancel", "interrupt", "revoke", "close", "failed", "done"])("忙时按顺序排队，撤回和断开后不误投 %s", async state => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      bridge.signal("b", { state: "working", startedAt: 1 });
      for (const text of ["第一条", "第二条"]) expect(await send(a, "send", JSON.stringify({ tabId: "b", text }))).toMatchObject({ state: "queued" });
      if (state === "cancel") await send(a, "cancel", '{"tabId":"b"}');
      if (state === "interrupt") {
        bridge.signal("a", { state: "working", startedAt: 2 });
        bridge.signal("a", { state: "interrupted", startedAt: 2 });
      }
      if (state === "revoke" || state === "close") {
        const id = state === "revoke" ? "a" : "b";
        bridge.revoke(id);
        (await bridge.prepare(false)).bind(id);
      }
      bridge.signal("b", { state: state === "failed" ? "failed" : "done", startedAt: 1 });
      if (state === "done") await vi.waitFor(() => expect(deliveries).toMatchObject([{ mode: "send", text: "第一条" }, { mode: "send", text: "第二条" }]));
      else if (state === "failed" || state === "close") expect(deliveries).toMatchObject([{ event: "unsent" }, { event: "unsent" }]);
      else expect(deliveries).toHaveLength(0);
    } finally { bridge.stop(); }
  });

  it("跨窗口发送，来源仍忙时暂存，忽略旧事件和重复完成，仅回传一次", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      bridge.signal("a", { state: "working", startedAt: 1 });
      const input = '{"tabId":"b","text":"检查","onComplete":"reply","followUp":"继续验收"}';
      expect(await send(a, "send", input)).toEqual({ ok: true, tabId: "b", state: "submitted", onComplete: "reply", input: "codex-menu" });
      expect(await send(a, "send", input)).toMatchObject({ replay: true });
      bridge.signal("b", { state: "working", startedAt: 2 });
      expect(bridge.sessionInfo("b")).toEqual({ startedAt: 2, input: "codex-menu", interrupt: true });
      bridge.signal("b", { state: "done", startedAt: 1, preview: "过期" });
      bridge.signal("b", { state: "done", startedAt: 2, preview: "已完成\n测试" });
      bridge.signal("b", { state: "done", startedAt: 2, preview: "重复" });
      expect(bridge.sessionInfo("b")?.startedAt).toBeUndefined();
      expect(deliveries).toMatchObject([{ mode: "send", window: 2, text: "检查" }]);
      bridge.signal("a", { state: "done", startedAt: 1 });
      expect(deliveries).toMatchObject([{ mode: "send" }, { mode: "reply", window: 1, text: "已完成\n测试", followUp: "继续验收" }]);
    } finally { bridge.stop(); }
  });

  it.each(["done", "failed", "interrupted"] as const)("仅通知或失败中断时不向代理回车 %s", async state => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      bridge.signal("b", { state: "working", startedAt: 1 });
      const onComplete = state === "done" ? "notify" : "reply";
      expect(await send(a, "watch", JSON.stringify({ tabId: "b", onComplete }))).toMatchObject({ ok: true });
      bridge.signal("b", { state, startedAt: 1 });
      expect(deliveries).toMatchObject([{ mode: "notify", failed: state !== "done", window: 1 }]);
    } finally { bridge.stop(); }
  });

  it("持续订阅跨越多轮和失败，取消后不再回传，最新完成预览单独保留", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    const target = '{"tabId":"b"}';
    try {
      expect(await send(a, "latest", target)).toEqual({ ok: true, tabId: "b", latest: null, activeTurn: null });
      expect(await send(a, "watch", '{"tabId":"b","continuous":true,"onComplete":"reply"}')).toMatchObject({ ok: true, continuous: true });
      for (const startedAt of [1, 2, 3]) {
        bridge.signal("b", { state: "working", startedAt });
        bridge.signal("b", { state: startedAt === 2 ? "failed" : "done", startedAt, preview: "正文" + startedAt });
      }
      await vi.waitFor(() => expect(deliveries).toHaveLength(3));
      expect(deliveries).toMatchObject([{ mode: "reply", text: "正文1" }, { mode: "notify", failed: true }, { mode: "reply", text: "正文3" }]);
      expect(await send(a, "cancel", target)).toMatchObject({ ok: true });
      bridge.signal("b", { state: "working", startedAt: 4 });
      expect(await send(a, "latest", target)).toMatchObject({ activeTurn: 4, latest: { startedAt: 3, preview: "正文3" } });
      bridge.signal("b", { state: "done", startedAt: 4, preview: "x".repeat(3000) });
      expect(await send(a, "latest", target)).toMatchObject({ latest: { startedAt: 4, preview: "x".repeat(3000) } });
      expect(deliveries).toHaveLength(3);
      bridge.revoke("b");
      (await bridge.prepare(true)).bind("b");
      expect(await send(a, "latest", target)).toMatchObject({ latest: null });
    } finally { bridge.stop(); }
  });

  it("三方持续回传不能成环，来源中断后解除授权", async () => {
    const { bridge, a, b } = await setupAgents();
    try {
      const c = await bridge.prepare(false, "codex");
      c.bind("c");
      /** 每次请求使用同一套持续回传策略。 */
      const watch = (source: string, tabId: string) => send(source, "watch", JSON.stringify({ tabId, continuous: true, onComplete: "reply" }));
      expect(await watch(a, "b")).toMatchObject({ ok: true });
      expect(await watch(b, "c")).toMatchObject({ ok: true });
      expect(await watch(c.link, "a")).toMatchObject({ ok: false });
      bridge.signal("a", { state: "working", startedAt: 3 });
      bridge.signal("a", { state: "interrupted", startedAt: 3 });
      expect(await watch(c.link, "a")).toMatchObject({ ok: true });
    } finally { bridge.stop(); }
  });

  it("上一轮结束后同一个订阅请求可立即用于下一轮", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      for (const startedAt of [1, 2]) {
        expect(await send(a, "watch", '{"tabId":"b"}')).toMatchObject({ ok: true, state: "subscribed" });
        bridge.signal("b", { state: "working", startedAt });
        bridge.signal("b", { state: "done", startedAt });
      }
      expect(deliveries).toHaveLength(2);
    } finally { bridge.stop(); }
  });

  it("来源主动中断后只通知，不再唤醒代理", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      bridge.signal("a", { state: "working", startedAt: 1 });
      await send(a, "watch", '{"tabId":"b","onComplete":"reply"}');
      bridge.signal("b", { state: "working", startedAt: 2 });
      bridge.signal("b", { state: "done", startedAt: 2, preview: "结果" });
      bridge.signal("a", { state: "interrupted", startedAt: 1 });
      expect(deliveries).toMatchObject([{ mode: "notify", text: "结果" }]);
    } finally { bridge.stop(); }
  });

  it("拒绝自发、无授权、重复和双向回传，关闭后订阅不复活", async () => {
    const { bridge, deliveries, a, b, finishStartup } = await setupAgents("codex", true, "/sample");
    try {
      for (const tabId of ["a", "other"]) expect(await send(a, "watch", JSON.stringify({ tabId }))).toMatchObject({ ok: false });
      expect(await send(a, "session", '{"dir":"示例","task":"检查","onComplete":"reply"}')).toMatchObject({ ok: true, state: "queued" });
      await finishStartup({ ok: true, submittedAt: 1 });
      expect(await send(b, "watch", '{"tabId":"a","onComplete":"reply"}')).toMatchObject({ ok: false });
      expect(await send(a, "watch", '{"tabId":"b"}')).toMatchObject({ ok: false });
      bridge.revoke("b");
      (await bridge.prepare(false)).bind("b");
      bridge.signal("b", { state: "working", startedAt: 2 });
      bridge.signal("b", { state: "done", startedAt: 2 });
      expect(deliveries).toMatchObject([{ mode: "send", text: "检查" }]);
    } finally { bridge.stop(); }
  });

  it("首条任务只领取一次，等待信任时允许来源继续操作，拒绝后撤销订阅和后续发送", async () => {
    const { bridge, deliveries, a, finishStartup } = await setupAgents("codex", true, "/sample");
    try {
      const task = '{"task":"检查","onComplete":"reply"}';
      expect(await send(a, "session", task)).toMatchObject({ ok: true, state: "queued", tabId: "b", onComplete: "reply" });
      expect(await send(a, "session", task)).toMatchObject({ state: "queued", replay: true });
      expect(await send(a, "send", '{"tabId":"b","text":"补充","timing":"now"}')).toMatchObject({ state: "queued" });
      expect(deliveries).toMatchObject([{ mode: "send", text: "检查", window: 2, initial: true, startup: { directory: "/sample" } }]);
      await finishStartup({ ok: false, cancelled: true });
      bridge.signal("b", { state: "working", startedAt: 1 });
      bridge.signal("b", { state: "done", startedAt: 1, preview: "用户对话" });
      expect(deliveries).toMatchObject([{ mode: "send", text: "检查" }, { mode: "notify", event: "unsent", text: "补充", window: 1 }]);
    } finally { bridge.stop(); }
  });

  it("先开再发保留人工接手状态，人工轮结束后仍须等首条提交才能发送补充", async () => {
    const { bridge, deliveries, a, finishStartup } = await setupAgents("codex", true, "/sample");
    try {
      expect(await send(a, "session")).toMatchObject({ state: "opened", tabId: "b" });
      bridge.userInput("b");
      bridge.signal("b", { state: "working", startedAt: 1 });
      for (const text of ["检查", "补充"])
        expect(await send(a, "send", JSON.stringify({ tabId: "b", text, timing: "now" }))).toMatchObject({ state: "queued" });
      expect(deliveries).toHaveLength(0);
      bridge.signal("b", { state: "done", startedAt: 1 });
      expect(await send(a, "status")).toMatchObject({ ok: true });
      expect(deliveries).toMatchObject([{ text: "检查", initial: true, startup: { directory: "/sample", manual: true } }]);
      await finishStartup({ ok: true, submittedAt: 10 });
      await vi.waitFor(() => expect(deliveries).toHaveLength(2));
      expect(deliveries[1]).toMatchObject({ mode: "send", text: "补充" });
      expect(deliveries[1].startup).toBeUndefined();
    } finally { bridge.stop(); }
  });

  it.each(["人工提问时", "任务结束后"])("%s收到首发回执，只回传任务结果", async timing => {
    const { bridge, deliveries, a, finishStartup } = await setupAgents("codex", true, "/sample");
    try {
      expect(await send(a, "session", '{"task":"检查","onComplete":"reply","onQuestion":"reply"}')).toMatchObject({ state: "queued" });
      bridge.signal("b", { state: "working", startedAt: 1 });
      bridge.signal("b", { state: "input", startedAt: 1, kind: "question", prompt: "人工问题" });
      if (timing === "人工提问时") await finishStartup({ ok: true, submittedAt: 10 });
      bridge.signal("b", { state: "done", startedAt: 1, preview: "用户对话" });
      expect(deliveries).toHaveLength(1);
      bridge.signal("b", { state: "working", startedAt: 11 });
      bridge.signal("b", { state: "done", startedAt: 11, preview: "任务结果" });
      if (timing === "任务结束后") {
        expect(deliveries).toHaveLength(1);
        await finishStartup({ ok: true, submittedAt: 10 });
      }
      expect(deliveries).toMatchObject([{ mode: "send" }, { mode: "reply", text: "任务结果" }]);
    } finally { bridge.stop(); }
  });

  it("发送失败撤销订阅，静默发送不回传，关闭总开关清空队列", async () => {
    const { bridge, deliveries, a } = await setupAgents();
    try {
      expect(await send(a, "send", '{"tabId":"b","text":"拒收","onComplete":"reply"}')).toMatchObject({ ok: false });
      expect(await send(a, "send", '{"tabId":"b","text":"独立执行"}')).toMatchObject({ ok: true, onComplete: "none" });
      bridge.signal("b", { state: "working", startedAt: 1 });
      bridge.signal("b", { state: "done", startedAt: 1 });
      expect(deliveries).toHaveLength(2);
      bridge.signal("a", { state: "working", startedAt: 2 });
      expect(await send(a, "send", '{"tabId":"b","text":"等待","onComplete":"reply"}')).toMatchObject({ ok: true });
      const now = Date.now();
      bridge.signal("b", { state: "working", startedAt: now });
      bridge.signal("b", { state: "done", startedAt: now });
      bridge.stop();
      bridge.signal("a", { state: "done", startedAt: 2 });
      expect(deliveries).toHaveLength(3);
    } finally { bridge.stop(); }
  });
});

describe("应用内联动", () => {
  it("独立实例与终端互相隔离，只有领取窗口能回报，关闭后旧凭据失效", async () => {
    const offers: ControlOffer[] = [];
    const first = new ControlBridge(() => true, offer => {
      offers.push(offer);
      const req = first.claim(offer.id, 1);
      first.finish(offer.id, 2, { ok: false });
      first.finish(offer.id, 1, { ok: true, origin: offer.ptyId, child: req?.child, duplicate: !!first.claim(offer.id, 2) });
    });
    const other = new ControlBridge(() => true, vi.fn());
    try {
      const a = await first.prepare(false);
      const b = await first.prepare(true);
      const c = await other.prepare(false);
      a.bind("a"); b.bind("b"); c.bind("a");
      expect(first.needsHint("a")).toBe(true);
      a.markHinted();
      expect(first.needsHint("a")).toBe(false);
      expect(first.needsHint("b")).toBe(true);
      expect(await send(a.link.slice(0, 64) + c.link.slice(64), "status")).toBeUndefined();
      expect(await send(a.link, "session")).toEqual({ ok: true, origin: "a", child: false, duplicate: false });
      expect(await send(a.link, "session")).toMatchObject({ ok: true, replay: true });
      expect(await send(b.link, "session")).toMatchObject({ ok: true, origin: "b", child: true });
      expect(await send(a.link, "help", "workspace")).toMatchObject({ ok: true, help: expect.stringContaining("remarkBase") });
      first.revoke("a");
      expect(await send(a.link, "status")).toBeUndefined();
      expect(offers).toHaveLength(2);
      first.stop();
      const next = await first.prepare(false);
      next.bind("b");
      expect(await send(b.link, "status")).toBeUndefined();
      expect(await send(next.link, "status")).toMatchObject({ ok: true });
    } finally { first.stop(); other.stop(); }
  });

  it("操作进行中不能重复领取，关闭开关撤销等待中的操作", async () => {
    let offer!: ControlOffer;
    const bridge = new ControlBridge(() => true, value => { offer = value; });
    try {
      const session = await bridge.prepare(false);
      session.bind("terminal");
      const task = send(session.link, "workspace");
      await vi.waitFor(() => expect(offer).toBeDefined());
      expect(bridge.claim(offer.id, 1)).toBeDefined();
      expect(bridge.claim(offer.id, 2)).toBeUndefined();
      expect(bridge.valid(offer.id, 1)).toBe(true);
      expect(await send(session.link, "workspace")).toMatchObject({ ok: false });
      bridge.stop();
      expect(bridge.valid(offer.id, 1)).toBe(false);
      expect(await task).toMatchObject({ ok: false });
    } finally { bridge.stop(); }
  });

  it("工作树倒序就绪时各自并行等待首发，批次数量排除空任务", async () => {
    let pending = "";
    const requests: { id: string; action: Delivery }[] = [];
    const bridge = new ControlBridge(() => true, offer => {
      const { action } = bridge.claim(offer.id, 1)!;
      if (action.op === "workspace") pending = offer.id;
      if (action.op === "deliver") requests.push({ id: offer.id, action });
    });
    try {
      const source = await bridge.prepare(false, "codex");
      source.bind("a");
      (await bridge.prepare(true, "gemini")).bind("b", "/sample/one");
      (await bridge.prepare(true, "claude")).bind("c", "/sample/two");
      (await bridge.prepare(true, "codex")).bind("d", "/sample/empty");
      const request = send(source.link, "workspace", '{"items":[{"provider":"gemini","task":"检查"},{"provider":"claude","task":"复核"},{}]}');
      await vi.waitFor(() => expect(pending).toBeTruthy());
      for (const [index, recipient] of [[2, "d"], [1, "c"], [0, "b"]] as const) {
        const tabId = recipient.toUpperCase();
        expect(await bridge.attach(pending, 1, { index, recipient, tabId, label: tabId }))
          .toMatchObject({ ok: true, tabId, state: index === 2 ? "opened" : "queued" });
      }
      bridge.finish(pending, 1, { ok: true });
      expect(await request).toMatchObject({ ok: true });
      expect(requests.map(item => item.action)).toMatchObject([
        { tabId: "C", text: "复核", startup: { directory: "/sample/two", batch: pending, total: 2 } },
        { tabId: "B", text: "检查", startup: { directory: "/sample/one", batch: pending, total: 2 } },
      ]);
      for (const item of requests) bridge.finish(item.id, 1, { ok: true, submittedAt: 1 });
    } finally { bridge.stop(); }
  });

  it("批量订阅只能由领取窗口按原始序号绑定，快速结束的结果不会丢失", async () => {
    const events: Delivery[] = [];
    let pending = "";
    const bridge = new ControlBridge(() => true, offer => {
      const action = bridge.claim(offer.id, 1)!.action;
      if (action.op === "workspace") { pending = offer.id; return; }
      if (action.op === "deliver") events.push(action);
      bridge.finish(offer.id, 1, { ok: true });
    });
    try {
      const source = await bridge.prepare(false, "codex");
      source.bind("a");
      (await bridge.prepare(true, "gemini")).bind("b");
      (await bridge.prepare(true, "claude")).bind("c");
      const request = send(source.link, "workspace", '{"items":[{"onComplete":"notify","continuous":true},{"reuse":"existing","onComplete":"reply"}]}');
      await vi.waitFor(() => expect(pending).toBeTruthy());
      const agent = { recipient: "c", tabId: "C", label: "C", index: 1 };
      expect(await bridge.attach(pending, 2, agent)).toMatchObject({ ok: false });
      bridge.signal("c", { state: "working", startedAt: 1 });
      bridge.signal("c", { state: "done", startedAt: 1, preview: "快速完成" });
      expect(await bridge.attach(pending, 1, agent)).toMatchObject({ ok: true });
      expect(await bridge.attach(pending, 1, agent)).toMatchObject({ ok: false });
      expect(await bridge.attach(pending, 1, { recipient: "b", tabId: "B", label: "B", index: 0 })).toMatchObject({ ok: true, continuous: true });
      for (const startedAt of [2, 3]) for (const id of ["b", "c"]) {
        bridge.signal(id, { state: "working", startedAt });
        bridge.signal(id, { state: "done", startedAt });
      }
      bridge.finish(pending, 1, { ok: true });
      expect(await request).toEqual({ ok: true });
      expect(events).toMatchObject([{ fromTabId: "C", mode: "reply", text: "快速完成" }, { fromTabId: "B", mode: "notify" }, { fromTabId: "B", mode: "notify" }]);
    } finally { bridge.stop(); }
  });

  it.each(["blocked", "interrupted", "failed"])("插话只在窗口确认未写入时改为空闲投递 %s", async state => {
    const attempts: Delivery[] = [];
    const bridge = new ControlBridge(() => true, offer => {
      const { action } = bridge.claim(offer.id, 1)!;
      if (action.op !== "deliver") return bridge.finish(offer.id, 1, { ok: true, tabId: "B", recipient: "b", label: "B" });
      attempts.push(action);
      if (state === "interrupted") bridge.signal("b", { state, startedAt: 1 });
      bridge.finish(offer.id, 1, { ok: !action.activeTurn, deferred: state === "blocked" });
    });
    try {
      const source = await bridge.prepare(false, "codex");
      source.bind("a");
      (await bridge.prepare(false, "claude")).bind("b");
      bridge.signal("b", { state: "working", startedAt: 1 });
      const result = await send(source.link, "send", '{"tabId":"B","text":"改名字","timing":"now"}');
      expect(result).toMatchObject(state === "blocked" ? { state: "queued" } : { ok: false });
      expect(attempts.map(item => item.activeTurn)).toEqual([1]);
      bridge.signal("b", { state: "done", startedAt: 1 });
      expect(attempts.map(item => item.activeTurn)).toEqual(state === "blocked" ? [1, undefined] : [1]);
    } finally { bridge.stop(); }
  });

  it("来源中断时撤销已出队但还没写入的消息", async () => {
    let delivery = "";
    const bridge = new ControlBridge(() => true, offer => {
      const { action } = bridge.claim(offer.id, 1)!;
      if (action.op === "deliver" && action.mode === "send") delivery = offer.id;
      else bridge.finish(offer.id, 1, { ok: true, tabId: "B", recipient: "b", label: "B" });
    });
    try {
      const source = await bridge.prepare(false, "codex");
      source.bind("a");
      (await bridge.prepare(false, "codex")).bind("b");
      for (const id of ["a", "b"]) bridge.signal(id, { state: "working", startedAt: 1 });
      expect(await send(source.link, "send", '{"tabId":"B","text":"继续"}')).toMatchObject({ state: "queued" });
      bridge.signal("b", { state: "done", startedAt: 1 });
      expect(bridge.valid(delivery, 1)).toBe(true);
      bridge.signal("a", { state: "interrupted", startedAt: 1 });
      expect(bridge.valid(delivery, 1)).toBe(false);
    } finally { bridge.stop(); }
  });

  it("同一对会话复用持续回传授权，取消撤回正在投递的消息，关闭回执允许终端先退出", async () => {
    let pending = "";
    const approvals: string[][] = [];
    const bridge = new ControlBridge(() => true, offer => {
      const { action, approvedTabs } = bridge.claim(offer.id, 1)!;
      if (action.op === "deliver") { pending = offer.id; return; }
      if (action.op === "editTab") {
        bridge.revoke(offer.ptyId);
        return bridge.finish(offer.id, 1, { ok: true, state: "closed" });
      }
      if (action.op === "send") approvals.push(approvedTabs ?? []);
      bridge.finish(offer.id, 1, { ok: true, tabId: "B", recipient: "b", label: "B", reusedConsent: approvedTabs?.includes("B") });
    });
    try {
      const source = await bridge.prepare(false, "codex");
      source.bind("a");
      (await bridge.prepare(false, "codex")).bind("b");
      await send(source.link, "watch", '{"tabId":"B","onComplete":"reply","continuous":true}');
      const message = send(source.link, "send", '{"tabId":"B","text":"继续"}');
      await vi.waitFor(() => expect(pending).toBeTruthy());
      expect(bridge.valid(pending, 1)).toBe(true);
      await send(source.link, "cancel", '{"tabId":"B"}');
      expect(bridge.valid(pending, 1)).toBe(false);
      expect(await message).toMatchObject({ ok: false });
      await send(source.link, "watch", '{"tabId":"B","onComplete":"notify","continuous":true}');
      pending = "";
      const second = send(source.link, "send", '{"tabId":"B","text":"再试"}');
      await vi.waitFor(() => expect(pending).toBeTruthy());
      bridge.finish(pending, 1, { ok: true });
      expect(await second).toMatchObject({ ok: true });
      expect(approvals).toEqual([["B"], []]);
      expect(await send(source.link, "close", '{"tabId":"B"}')).toMatchObject({ ok: true, state: "closed" });
    } finally { bridge.stop(); }
  });

  it("已有工作区备注必须指定唯一目标，只有显式空串才清除", () => {
    expect(parseControl(["help"])).toContain("remark");
    expect(parseControl(["remark", '{"target":"child","name":" 验收 "}'])).toMatchObject({ op: "remark", target: "child", name: "验收" });
    expect(parseControl(["remark", '{"dir":"/example","name":""}'])).toMatchObject({ op: "remark", dir: "/example", name: "" });
    for (const input of [{ name: "A" }, { target: "a", dir: "/b", name: "A" }, { tabId: "a", name: "A" }, { target: "a" },
      { dir: "", name: "A" }, ...[null, " ", "a\nb", "a".repeat(61)].map(name => ({ target: "a", name }))])
      expect(() => parseControl(["remark", JSON.stringify(input)])).toThrow();
  });

  it("工作区设置支持查询和局部修改，拒绝歧义参数、跨项目请求和多行命令", () => {
    expect(parseControl(["help"])).toContain("setup");
    expect(parseControl(["help", "workspace"])).toContain("help setup");
    expect(parseControl(["help", "setup"])).toContain("add");
    expect(parseControl(["setup"])).toEqual({ op: "setup" });
    for (const change of [{ add: [".tmp/cache"] }, { items: [], command: "", applyAfterReset: false }])
      expect(parseControl(["setup", JSON.stringify(change)])).toEqual({ op: "setup", change });
    for (const invalid of [{ target: "other" }, { add: [], items: [] }, { items: [null] }, { add: "file" },
      { command: "one\ntwo" }, { command: 1 }, { applyAfterReset: 1 }, { execute: true }])
      expect(() => parseControl(["setup", JSON.stringify(invalid)])).toThrow();
  });

  it("构建和运行可读取、局部修改及恢复继承，拒绝含混操作或执行请求", () => {
    for (const op of ["build", "run"]) {
      expect(parseControl([op])).toMatchObject({ op, read: true });
      expect(parseControl([op, '{"target":"child"}'])).toMatchObject({ read: true, target: "child" });
      expect(parseControl(["help", op])).toContain("inherit");
      for (const change of [{ command: "one\ntwo" }, { cmd: "node", args: ["test.js"] }, { cwd: "", save: true },
        { backend: "wsl", distro: "demo", env: { KEY: "value", OLD: null } }, { inherit: true, save: true }])
        expect(parseControl([op, JSON.stringify(change)])).toMatchObject(change);
      for (const invalid of [{ save: true }, { inherit: true }, { inherit: true, save: true, cwd: "." }, { command: "one", args: [] },
        { args: [null] }, { cmd: "one\ntwo" }, { command: "a\x1bb" }, { backend: "custom" }, { distro: "x" }, { env: { X: 1 } },
        { env: { "X=Y": "v" } }, { env: { X: "x\ny" } }, { env: [] }, { read: true }, { exec: true }])
        expect(() => parseControl([op, JSON.stringify(invalid)])).toThrow();
    }
  });

  it("仅向显式指定或继承的 Claude 传递长上下文模型", () => {
    const model = "sonnet[1m]";
    expect(parseControl(["session", "claude", JSON.stringify({ model })], "codex")).toMatchObject({ agent: { model } });
    expect(parseControl(["workspace", JSON.stringify({ model })], "claude")).toMatchObject({ items: [{ model }] });
    expect(() => parseControl(["session", "codex", JSON.stringify({ model })], "claude")).toThrow("Invalid model");
    expect(() => parseControl(["session", '{"model":"opus[1m]&echo"}'], "claude")).toThrow("Invalid model");
  });

  it("仅允许 Codex 显式指定速度，单个会话和工作区共用档位校验", () => {
    expect(parseControl(["session", "codex", '{"speed":"priority"}'], "claude")).toMatchObject({ agent: { speed: "fast" } });
    expect(parseControl(["workspace", '{"count":2,"speed":"ultrafast"}'], "codex")).toMatchObject({
      items: [{ speed: "ultrafast" }, { speed: "ultrafast" }],
    });
    expect(parseControl(["workspace", '{"items":[{"speed":"default"},{"speed":"custom-tier"}]}'], "codex"))
      .toMatchObject({ items: [{ speed: "standard" }, { speed: "custom-tier" }] });
    expect(() => parseControl(["session", '{"speed":"fast"}'], "claude")).toThrow("Invalid speed");
    expect(() => parseControl(["workspace", '{"items":[{},{"provider":"grok","speed":"fast"}]}'], "codex")).toThrow("Invalid speed");
    for (const speed of [null, true, "", "--fast", "fast & echo", "x".repeat(33)])
      expect(() => parseControl(["session", JSON.stringify({ speed })], "codex")).toThrow("Invalid speed");
    for (const op of ["session", "workspace"]) expect(parseControl(["help", op])).toContain("Codex speed only if requested");
    expect(parseControl(["help", "models"])).toContain("extra speeds");
  });

  it("只解析白名单操作和字段，拒绝歧义与越权选项", () => {
    for (const args of [["rename", '{"tabId":"a","name":" "}'], ["close", '{"index":1}'], ["editTab"], ["latest", '{"tabId":"a","text":"no"}'],
      ["watch", '{"tabId":"b","continuous":"yes"}'], ["session", '{"continuous":true}'], ["build", '{"command":"build","save":1}'],
      ["workspace", '{"items":[{"recipient":"b"}]}'], ["workspace", '{"items":[{}],"continuous":true}'], ["workspace", '{"count":9}'], ["workspace", '{"count":2,"items":[{}]}'],
      ["workspace", '{"items":[{"reuse":"a"},{"reuse":"a"}]}'], ["session", '{"model":"id & echo"}'],
      ["session", '{"provider":"shell"}'], ["run", '{"command":"test","exec":true}'],
      ["workspace", '{"baseDir":"."}'], ["delete"], ["reset", "id", "--force"], ["reset", "id", "force"], ["merge", "id", "force"], ["delete", "id", "all"], ["shell"]])
      expect(() => parseControl(args)).toThrow();
    expect(parseControl(["delete", "id"])).toEqual({ op: "delete", target: "id" });
    expect(parseControl(["delete", "id", "force"])).toEqual({ op: "delete", target: "id", force: true });
    expect(parseControl(["workspace", '{"count":2,"task":"检查"}'])).toMatchObject({ items: [{ task: "检查" }, { task: "检查" }] });
    expect(parseControl(["build", '{"command":"npm run build"}'])).toMatchObject({ op: "build", command: "npm run build" });
    expect(parseControl(["workspace", '{"remarkBase":true}'])).toMatchObject({ remarkBase: true });
  });

  it("短命令沿用完整计划的默认值、引擎白名单、数量上限和去重", async () => {
    expect(parseControl(["session", "Claude"])).toEqual(parseControl(["session", '{"provider":"claude"}']));
    expect(parseControl(["session", "Claude", '{"task":"写故事"}'])).toEqual(parseControl(["session", '{"provider":"claude","task":"写故事"}']));
    expect(() => parseControl(["session", "claude", '{"provider":"codex"}'])).toThrow();
    expect(() => parseControl(["session", "shell", '{}'])).toThrow();
    expect(parseControl(["workspace", "claude"])).toEqual(parseControl(["workspace", '{"provider":"claude"}']));
    expect(parseControl(["workspace", "2"])).toEqual(parseControl(["workspace", '{"count":2}']));
    expect(parseControl(["workspace", "2", "claude"])).toEqual(parseControl(["workspace", '{"count":2,"provider":"claude"}']));
    for (const args of [["session", "shell"], ["session", "claude", "admin"], ["workspace", "0"], ["workspace", "9"],
      ["workspace", "2", "shell"], ["workspace", "{}", "claude"], ["workspace", "1", "claude", "extra"]])
      expect(() => parseControl(args)).toThrow();
    const { bridge, a } = await setupAgents("claude");
    try {
      bridge.signal("a", { state: "working", startedAt: 1 });
      expect(await send(a, "session", "claude")).toMatchObject({ ok: true, tabId: "b" });
      expect(await send(a, "session", '{"provider":"claude"}')).toMatchObject({ replay: true });
      bridge.signal("a", { state: "done", startedAt: 1 });
      bridge.signal("a", { state: "working", startedAt: 2 });
      const next = await send(a, "session", "claude");
      expect(next?.ok).toBe(true);
      expect(next?.replay).toBeUndefined();
    } finally { bridge.stop(); }
  });

  it("只有同一会话能复用已告知的风险，跨轮仍有效，回执不暴露内部标识", async () => {
    const reviews: (string | undefined)[] = [];
    const bridge = new ControlBridge(() => true, offer => {
      const request = bridge.claim(offer.id, 1)!;
      reviews.push(request.reviewedRemoval);
      expect(bridge.validRemoval(offer.id, 1, "snapshot")).toBe(!!request.reviewedRemoval);
      expect(bridge.validRemoval(offer.id, 1, "different")).toBe(false);
      expect(bridge.validRemoval(offer.id, 2)).toBe(false);
      bridge.finish(offer.id, 1, { ok: false, unmerged: true, worktreeIdentity: "snapshot" });
    });
    try {
      const a = await bridge.prepare(false), b = await bridge.prepare(false);
      a.bind("a"); b.bind("b");
      bridge.signal("a", { state: "working", startedAt: 1 });
      expect(await send(a.link, "delete", "child")).toEqual({ ok: false, unmerged: true });
      await send(b.link, "delete", "child", "force");
      await send(a.link, "delete", "child", "force");
      await send(a.link, "delete", "other", "force");
      bridge.replaceTurn("a", 1, 2);
      await send(a.link, "delete", "other", "force");
      expect(reviews).toEqual([undefined, undefined, "snapshot", undefined, "snapshot"]);
    } finally { bridge.stop(); }
  });

  it("批量核对后能逐个强删，等待 90 秒或用户下一轮确认均不必重新核对", async () => {
    const bridge = new ControlBridge(() => true, offer => {
      const { action, reviewedRemoval } = bridge.claim(offer.id, 1)!;
      if (action.op !== "delete") throw new Error("unexpected action");
      const identity = "risk-" + action.target;
      bridge.finish(offer.id, 1, reviewedRemoval === identity ? { ok: true, state: "deleted" }
        : { ok: false, uncommitted: true, worktreeIdentity: identity });
    });
    const clock = vi.spyOn(Date, "now");
    try {
      const a = await bridge.prepare(false);
      a.bind("a");
      bridge.signal("a", { state: "working", startedAt: 1 });
      const targets = ["w2", "w3", "w4"];
      for (const id of targets) expect(await send(a.link, "delete", id)).toEqual({ ok: false, uncommitted: true });
      for (const id of targets) expect(await send(a.link, "delete", id, "force")).toMatchObject({ state: "deleted" });
      for (const id of ["slow", "next"]) await send(a.link, "delete", id);
      clock.mockReturnValue(Date.now() + 90_000);
      expect(await send(a.link, "delete", "slow", "force")).toMatchObject({ state: "deleted" });
      bridge.signal("a", { state: "done", startedAt: 1 });
      bridge.signal("a", { state: "working", startedAt: 2 });
      expect(await send(a.link, "delete", "next", "force")).toMatchObject({ state: "deleted" });
      expect(await send(a.link, "delete", "slow", "force")).toEqual({ ok: false, uncommitted: true });
    } finally { clock.mockRestore(); bridge.stop(); }
  });

  it("风险改变要重新核对，占用解除后可以直接重试，删除成功才清除记录，待核对目标有上限", async () => {
    let identity = "first";
    let locked = true;
    const bridge = new ControlBridge(() => true, offer => {
      const { reviewedRemoval } = bridge.claim(offer.id, 1)!;
      bridge.finish(offer.id, 1, reviewedRemoval !== identity ? { ok: false, unmerged: true, worktreeIdentity: identity }
        : locked ? { ok: false, error: "Worktree in use" } : { ok: true, state: "deleted" });
    });
    try {
      const a = await bridge.prepare(false);
      a.bind("a");
      await send(a.link, "delete", "child");
      identity = "changed";
      expect(await send(a.link, "delete", "child", "force")).toEqual({ ok: false, unmerged: true });
      expect(await send(a.link, "delete", "child", "force")).toEqual({ ok: false, error: "Worktree in use" });
      locked = false;
      expect(await send(a.link, "delete", "child", "force")).toEqual({ ok: true, state: "deleted" });
      expect(await send(a.link, "delete", "child", "force")).toEqual({ ok: false, unmerged: true });
      for (let i = 0; i < 64; i++) await send(a.link, "delete", "w" + i);
      expect(await send(a.link, "delete", "child", "force")).toMatchObject({ unmerged: true });
      expect(await send(a.link, "delete", "w63", "force")).toMatchObject({ state: "deleted" });
    } finally { bridge.stop(); }
  }, 20_000);

  it("来源中断时撤销未完成的删除，释放占用并拒绝迟到的成功回执", async () => {
    const offers: string[] = [];
    const bridge = new ControlBridge(() => true, ({ id }) => { bridge.claim(id, 1); offers.push(id); });
    try {
      const a = await bridge.prepare(false);
      a.bind("a");
      bridge.signal("a", { state: "working", startedAt: 1 });
      const pending = send(a.link, "delete", "child");
      await vi.waitFor(() => expect(offers).toHaveLength(1));
      expect(bridge.sessionInfo("a")?.busy).toBe(true);
      bridge.signal("a", { state: "interrupted", startedAt: 1 });
      expect(await pending).toMatchObject({ ok: false, state: "unknown" });
      expect(bridge.valid(offers[0], 1)).toBe(false);
      bridge.finish(offers[0], 1, { ok: true, state: "deleted" });
      const next = send(a.link, "delete", "child");
      await vi.waitFor(() => expect(offers).toHaveLength(2));
      bridge.finish(offers[1], 1, { ok: false, error: "locked" });
      expect(await next).toEqual({ ok: false, error: "locked" });
    } finally { bridge.stop(); }
  });

  it("删除太慢导致 AI 断开后，重试能得知已删除，等用户确认的结果不复用", async () => {
    const root = await mkdtemp(join(tmpdir(), "removed-retry-"));
    const offers: string[] = [];
    const bridge = new ControlBridge(() => true, offer => { bridge.claim(offer.id, 1); offers.push(offer.id); });
    try {
      const a = await bridge.prepare(false);
      a.bind("a");
      const lost = connect(a.link.slice(64));
      lost.on("error", () => {});
      lost.write(a.link.slice(0, 64) + JSON.stringify(["delete", "child"]) + "\n");
      await vi.waitFor(() => expect(offers).toHaveLength(1));
      lost.destroy();
      expect(await send(a.link, "delete", "child")).toMatchObject({ ok: false, error: "Request in progress" });
      bridge.finish(offers[0], 1, { ok: true, state: "deleted", removedPath: join(root, "child") });
      await vi.waitFor(async () => expect(await send(a.link, "delete", "child")).toEqual({ ok: true, state: "deleted", replay: true }));
      expect(offers).toHaveLength(1);
      for (const count of [2, 3]) {
        const review = send(a.link, "delete", "other");
        await vi.waitFor(() => expect(offers).toHaveLength(count));
        bridge.finish(offers[count - 1], 1, { ok: true, state: "not executed; user reviewing" });
        expect((await review)?.replay).toBeUndefined();
      }
    } finally { bridge.stop(); await rm(root, { recursive: true, force: true }); }
  });

  it.each(["当前会话", "外部"])("同一轮由%s重建同路径同编号工作树后，再删必须重新分发", async source => {
    const root = await mkdtemp(join(tmpdir(), "removed-reuse-"));
    const dir = join(root, "child");
    let deletes = 0;
    const bridge = new ControlBridge(() => true, offer => {
      const { action } = bridge.claim(offer.id, 1)!;
      if (action.op === "workspace") return bridge.finish(offer.id, 1, { ok: true });
      deletes++;
      bridge.finish(offer.id, 1, deletes === 1 ? { ok: true, state: "deleted", removedPath: dir }
        : { ok: false, uncommitted: true, worktreeIdentity: "new" });
    });
    try {
      const a = await bridge.prepare(false);
      a.bind("a");
      bridge.signal("a", { state: "working", startedAt: 1 });
      expect(await send(a.link, "delete", "child")).toEqual({ ok: true, state: "deleted" });
      if (source === "当前会话") expect(await send(a.link, "workspace")).toMatchObject({ ok: true });
      await mkdir(dir);
      await writeFile(join(dir, ".git"), "gitdir: ../fixture");
      expect(await send(a.link, "delete", "child")).toEqual({ ok: false, uncommitted: true });
      expect(deletes).toBe(2);
    } finally { bridge.stop(); await rm(root, { recursive: true, force: true }); }
  });

  it("目录残留时仅在未出现新登记的情况下回放，断线回执保留分支错误", async () => {
    const root = await mkdtemp(join(tmpdir(), "removed-leftover-"));
    const receipt = { ok: true, state: "deleted", leftover: root, branchError: "Branch changed" };
    let deletes = 0;
    const bridge = new ControlBridge(() => true, offer => {
      bridge.claim(offer.id, 1);
      bridge.finish(offer.id, 1, ++deletes === 1 ? { ...receipt, removedPath: root } : { ok: false, error: "Worktree locked" });
    });
    try {
      const a = await bridge.prepare(false);
      a.bind("a");
      expect(await send(a.link, "delete", "child")).toEqual(receipt);
      expect(await send(a.link, "delete", "child")).toEqual({ ...receipt, replay: true });
      await writeFile(join(root, ".git"), "gitdir: ../fixture");
      expect(await send(a.link, "delete", "child")).toEqual({ ok: false, error: "Worktree locked" });
    } finally { bridge.stop(); await rm(root, { recursive: true, force: true }); }
  });

  it("已有 Codex 自定义指令时不覆盖配置", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ai-hint-"));
    try {
      await writeFile(join(dir, "config.toml"), 'developer_instructions="keep"');
      expect(await canHintCodex(dir, undefined, dir)).toBe(false);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it.each(BUILT_IN_AGENT_PROVIDER_IDS)("%s 的完整和简短提示都只在明确要求时允许通过引擎命令行委派任务", (provider) => {
    for (const [windows, terminal] of [[true, "pwsh"], [true, "cmd"], [true, "wsl"], [false, undefined]] as const) {
      const hint = controlHint(windows, terminal, provider);
      const brief = controlHint(windows, terminal, provider, true);
      expect(brief).toContain("Engine CLI delegation only on CLI request.");
      expect(hint.startsWith(brief)).toBe(true);
      expect(brief.length).toBeLessThan(600);
      expect(hint.length).toBeLessThan(850);
    }
  });

  it("追加提示保留模型、任务和恢复参数，不修改脚本", () => {
    const hint = controlHint(true, "pwsh");
    expect(hint).toContain("& $env:CFCTL");
    expect(hint).toContain("model?,effort?,speed? only if asked");
    expect(hint).toContain("help [cmd]");
    expect(hint).toContain("session [provider]");
    expect(hint).toContain("Relay verbatim");
    expect(hint).toContain("no IDs");
    expect(hint).toContain("2号/#2=tabNumber");
    expect(hint).toContain("Reuse tabId");
    expect(hint).toContain("never substitute");
    expect(hint).toContain("workspace [count] [provider]");
    expect(hint).toContain("setup (保留项");
    expect(hint).toContain("build/run");
    const brief = controlHint(true, "pwsh", "gemini", true);
    expect(brief).toContain("CodexFlow for this chat");
    expect(brief).toContain("unsupported/denied CFCTL calls, no bypass");
    expect(brief).toContain("New tab: session [provider]");
    expect(brief).toContain("help resume");
    expect(brief).toContain("send, tabs if unclear");
    expect(brief).toContain("remark");
    expect(brief).toContain("从左数第二个=index 2");
    expect(brief).toContain("Set onComplete=reply only if asked for the answer, then end turn");
    expect(brief).toContain("send timing=now without events (reply? help send first)");
    expect(hint).toContain("When drafting for another tab: current step only");
    expect(hint).not.toMatch(/Default to CodexFlow|No probes/);
    const sendHelp = String(parseControl(["help", "send"]));
    const example = sendHelp.match(/^send (\{.*?\}) /)?.[1];
    expect(parseControl(["send", example!])).toMatchObject({ timing: "idle", onComplete: "none" });
    expect(sendHelp).toContain('first watch {"tabNumber":3,"onComplete":"reply"}');
    expect(sendHelp).toContain("use idle with onComplete=reply");
    expect(brief).toContain("Never resend queued/submitted");
    expect(brief).toContain("& $env:CFCTL <cmd>. No chaining.");
    expect(brief).toContain("setup");
    for (const command of ["status", "models", "terminal", "session", "resume", "workspace", "remark", "setup", "tabs", "send", "watch", "latest",
      "answer", "cancel", "interrupt", "rename", "close", "build", "run", "delete", "reset", "merge"]) {
      expect(hint).toContain(command);
      expect(parseControl(["help", command])).not.toBe(parseControl(["help"]));
    }
    expect(withControlHint('codex --model demo -- "task"', "codex", true, "pwsh")).toBe("codex -c 'developer_instructions=" + hint + "' --model demo -- \"task\"");
    expect(withControlHint("codex", "codex", true, "wsl")).toContain('"$CFCTL"');
    expect(withControlHint("codex", "codex", false)).toContain('node "$CFCTL"');
    expect(withControlHint("claude", "claude", true, "cmd", false)).toMatch(/^claude --append-system-prompt "[^"$]+"$/);
    expect(withControlHint("codex -c developer_instructions=keep", "codex", true)).toBe("codex -c developer_instructions=keep");
    expect(withControlHint("& 'claude' '--resume' 'abc'", "claude", true)).toContain("--append-system-prompt");
    expect(withControlHint("grok --yolo", "grok", true)).toContain("--rules");
    expect(withControlHint("other codex", "codex", true)).toBe("other codex");
  });
});
