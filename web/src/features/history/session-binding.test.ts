import { describe, expect, it } from "vitest";

import {
  bindHistorySessionIdToTabs,
  findBestHistorySessionForTab,
  shouldWaitForHistorySessionBinding,
  type HistorySessionBindingCandidate,
} from "./session-binding";

const BASE_TIME = Date.parse("2026-08-06T01:00:00.000Z");

/**
 * 创建去标识化的历史会话测试数据。
 */
function createSession(overrides: Partial<HistorySessionBindingCandidate>): HistorySessionBindingCandidate {
  return {
    id: "session-default",
    providerId: "codex",
    date: new Date(BASE_TIME).toISOString(),
    ...overrides,
  };
}

describe("findBestHistorySessionForTab", () => {
  it("优先使用通知携带的线程 ID 精确匹配", () => {
    const expected = createSession({ id: "summary-id", resumeId: "thread-exact", date: new Date(BASE_TIME - 86_400_000).toISOString() });
    const result = findBestHistorySessionForTab([
      createSession({ id: "nearby", date: new Date(BASE_TIME + 1_000).toISOString() }),
      expected,
    ], {
      providerId: "codex",
      threadId: "THREAD-EXACT",
      tabCreatedAt: BASE_TIME,
    });

    expect(result).toBe(expected);
  });

  it("继续会话保存的绑定 ID 可匹配较旧历史，不受新标签创建时间影响", () => {
    const expected = createSession({
      id: "history-summary",
      resumeId: "resumed-thread",
      date: new Date(BASE_TIME - 7 * 24 * 60 * 60_000).toISOString(),
    });
    const result = findBestHistorySessionForTab([
      createSession({ id: "nearby-new-session", date: new Date(BASE_TIME + 1_000).toISOString() }),
      expected,
    ], {
      providerId: "codex",
      threadId: "resumed-thread",
      tabCreatedAt: BASE_TIME,
    });

    expect(result).toBe(expected);
  });

  it("通知已提供线程 ID 时不会退化为时间近似匹配", () => {
    const result = findBestHistorySessionForTab([
      createSession({ id: "nearby-other-thread", date: new Date(BASE_TIME + 1_000).toISOString() }),
    ], {
      providerId: "codex",
      threadId: "expected-thread",
      tabCreatedAt: BASE_TIME,
    });

    expect(result).toBeNull();
  });

  it("长轮次结束后，另一个标签首次写入的全量或增量历史不能接管当前 Codex 会话", () => {
    const current = createSession({ id: "current", date: new Date(BASE_TIME - 68 * 60_000).toISOString() });
    const other = createSession({ id: "other", date: new Date(BASE_TIME + 10 * 60_000).toISOString() });
    const context = { providerId: "codex", currentSessionId: current.id, tabCreatedAt: BASE_TIME - 90 * 60_000,
      activeTurnStartedAt: BASE_TIME, activeTurnFinishedAt: BASE_TIME + 7 * 60_000 };
    expect(findBestHistorySessionForTab([other, current], context)).toBe(current);
    expect(findBestHistorySessionForTab([other], context)).toBeNull();
    expect(findBestHistorySessionForTab([other], { ...context, currentSessionId: "" })).toBeNull();
  });

  it("两个标签几乎同时发消息时，另一份更新不能凭时间替换已有编号", () => {
    const current = createSession({ id: "current", date: new Date(BASE_TIME - 60_000).toISOString() });
    const other = createSession({ id: "other", date: new Date(BASE_TIME + 300).toISOString() });
    const context = { providerId: "codex", currentSessionId: current.id, tabCreatedAt: BASE_TIME - 60_000, activeTurnStartedAt: BASE_TIME };
    expect(findBestHistorySessionForTab([other, current], context)).toBe(current);
    expect(findBestHistorySessionForTab([other], context)).toBeNull();
    expect(findBestHistorySessionForTab([other], { ...context, threadId: other.id })).toBe(other);
  });

  it("未绑定的 Codex 只按本轮首条记录查找，排除刚更新的旧文件", () => {
    const old = createSession({ id: "old", rawDate: new Date(BASE_TIME - 60_000).toISOString() });
    const fresh = createSession({ id: "fresh", rawDate: new Date(BASE_TIME + 300).toISOString(), date: new Date(BASE_TIME + 60_000).toISOString() });
    const context = { providerId: "codex", tabCreatedAt: BASE_TIME, activeTurnStartedAt: BASE_TIME };
    expect(findBestHistorySessionForTab([old], context)).toBeNull();
    expect(findBestHistorySessionForTab([old, fresh], context)).toBe(fresh);
  });

  it.each(["claude", "gemini", "grok", "antigravity"])("%s 时间不能替换已有绑定或认领空标签，确认切换后才换绑", (providerId) => {
    const old = createSession({ providerId, id: "old", date: new Date(BASE_TIME - 60_000).toISOString() });
    const fresh = createSession({ providerId, id: "new", date: new Date(BASE_TIME + 500).toISOString() });
    const context = { providerId, tabCreatedAt: BASE_TIME, activeTurnStartedAt: BASE_TIME, currentSessionId: old.id };
    expect(findBestHistorySessionForTab([fresh, old], context)).toBe(old);
    expect(findBestHistorySessionForTab([fresh], context)).toBeNull();
    expect(findBestHistorySessionForTab([fresh], { ...context, currentSessionId: "" })).toBeNull();
    expect(findBestHistorySessionForTab([fresh], { ...context, threadId: fresh.id })).toBe(fresh);
    expect(findBestHistorySessionForTab([fresh], { ...context, threadId: fresh.id, excludedSessionIds: [fresh.id] })).toBeNull();
  });

  it("同一来源重复返回允许合并，不同来源共用恢复号则等待", () => {
    const item = createSession({ providerId: "gemini", id: "one", resumeId: "same", filePath: "/history/one.jsonl" });
    const context = { providerId: item.providerId, threadId: "same", tabCreatedAt: BASE_TIME };
    expect(findBestHistorySessionForTab([item, { ...item }], context)).toEqual(item);
    expect(findBestHistorySessionForTab([item, { ...item, id: "two", filePath: "/history/two.jsonl" }], context)).toBeNull();
    expect(findBestHistorySessionForTab([{ ...item, filePath: "/history/same.jsonl", resumeId: "other" }], context)).toBeNull();
    expect(findBestHistorySessionForTab([{ ...item, codexRelationship: { kind: "subagent" } }], context)).toBeNull();
  });

  it("当前绑定会话在本轮继续写入时保持原绑定", () => {
    const expected = createSession({
      id: "continued-session",
      date: new Date(BASE_TIME + 2_000).toISOString(),
    });
    const result = findBestHistorySessionForTab([
      expected,
      createSession({ id: "other-newer-session", date: new Date(BASE_TIME + 10_000).toISOString() }),
    ], {
      providerId: "codex",
      tabCreatedAt: BASE_TIME - 60 * 60_000,
      activeTurnStartedAt: BASE_TIME,
      currentSessionId: "continued-session",
    });

    expect(result).toBe(expected);
  });

  it("活动会话匹配会排除已被其他标签绑定的会话", () => {
    const expected = createSession({
      id: "available-session",
      date: new Date(BASE_TIME + 3_000).toISOString(),
    });
    const result = findBestHistorySessionForTab([
      createSession({ id: "claimed-session", date: new Date(BASE_TIME + 8_000).toISOString() }),
      expected,
    ], {
      providerId: "codex",
      tabCreatedAt: BASE_TIME - 60 * 60_000,
      activeTurnStartedAt: BASE_TIME,
      excludedSessionIds: ["claimed-session"],
    });

    expect(result).toBe(expected);
  });

  it("新一轮文件尚未刷新时仍可查看已有会话", () => {
    const expected = createSession({ id: "bound-session", date: new Date(BASE_TIME - 10 * 60_000).toISOString() });
    const result = findBestHistorySessionForTab([
      expected,
    ], {
      providerId: "codex",
      tabCreatedAt: BASE_TIME - 60 * 60_000,
      activeTurnStartedAt: BASE_TIME,
      currentSessionId: "bound-session",
    });

    expect(result).toBe(expected);
  });

  it("新会话的精确通知可以替换旧绑定", () => {
    const expected = createSession({ id: "new-session" });
    expect(findBestHistorySessionForTab([createSession({ id: "old-session" }), expected], {
      providerId: "codex", threadId: "new-session", currentSessionId: "old-session",
      tabCreatedAt: BASE_TIME, activeTurnStartedAt: BASE_TIME,
    })).toBe(expected);
  });

  it("待确认编号不能认领子代理或已被其他标签占用的别名", () => {
    const context = { providerId: "codex", threadId: "new", currentSessionId: "old", tabCreatedAt: BASE_TIME };
    const session = createSession({ id: "summary", resumeId: "new" });
    expect(findBestHistorySessionForTab([session], { ...context, excludedSessionIds: ["SUMMARY"] })).toBeNull();
    expect(findBestHistorySessionForTab([{ ...session, codexRelationship: { kind: "subagent" } }], context)).toBeNull();
  });

  it("标签恢复子会话后仍能找到自己绑定的历史", () => {
    const child = createSession({ id: "child", codexRelationship: { kind: "subagent" } });
    expect(findBestHistorySessionForTab([child], { providerId: "codex", currentSessionId: "child", tabCreatedAt: BASE_TIME })).toBe(child);
  });

  it("已结束且时间不重叠的未绑定标签不会挡住后续会话", () => {
    const session = createSession({ rawDate: new Date(BASE_TIME + 15_000).toISOString() });
    const context = { providerId: "codex", tabCreatedAt: BASE_TIME, activeTurnStartedAt: BASE_TIME };
    expect(findBestHistorySessionForTab([session], { ...context, otherUnboundTurns: [{ startedAt: BASE_TIME }] })).toBeNull();
    expect(findBestHistorySessionForTab([session], { ...context, otherUnboundTurns: [
      { startedAt: BASE_TIME, finishedAt: BASE_TIME + 3_000 },
    ] })).toBe(session);
  });

  it("先显示尚未刷新的旧绑定，晚到的明确会话编号仍能接管", () => {
    const previous = createSession({ id: "previous", date: new Date(BASE_TIME - 60_000).toISOString() });
    const next = createSession({ id: "next", date: new Date(BASE_TIME + 1_000).toISOString() });
    const context = { providerId: "codex", currentSessionId: "previous", tabCreatedAt: BASE_TIME - 60_000, activeTurnStartedAt: BASE_TIME };

    expect(findBestHistorySessionForTab([previous], context)).toBe(previous);
    expect(findBestHistorySessionForTab([previous, next], context)).toBe(previous);
    expect(findBestHistorySessionForTab([previous, next], { ...context, threadId: next.id })).toBe(next);
  });

  it("文件更新时间略早于计时起点时仍能发现当前会话", () => {
    const expected = createSession({ date: new Date(BASE_TIME - 500).toISOString() });
    expect(findBestHistorySessionForTab([expected], {
      providerId: "codex", tabCreatedAt: BASE_TIME - 60 * 60_000, activeTurnStartedAt: BASE_TIME,
    })).toBe(expected);
  });

  it("多个未绑定终端同时写入时不按最新时间猜测", () => {
    expect(findBestHistorySessionForTab([
      createSession({ id: "session-a", date: new Date(BASE_TIME + 1_000).toISOString() }),
      createSession({ id: "session-b", date: new Date(BASE_TIME + 2_000).toISOString() }),
    ], { providerId: "codex", tabCreatedAt: BASE_TIME, activeTurnStartedAt: BASE_TIME })).toBeNull();
  });

  it("按创建时间兜底也排除其他标签和子代理的历史", () => {
    const expected = createSession({ id: "main-session", date: new Date(BASE_TIME + 3_000).toISOString() });
    expect(findBestHistorySessionForTab([
      createSession({ id: "claimed-session" }),
      createSession({ id: "child-session", codexRelationship: { kind: "subagent" } }),
      expected,
    ], { providerId: "codex", tabCreatedAt: BASE_TIME, excludedSessionIds: ["claimed-session"] })).toBe(expected);
  });

  it.each(["codex", "claude", "gemini", "grok", "antigravity"])("%s 使用恢复编号精确定位旧历史", (providerId) => {
    const expected = createSession({ providerId, id: "summary", resumeId: "session-id" });
    expect(findBestHistorySessionForTab([expected], {
      providerId, threadId: "SESSION-ID", tabCreatedAt: BASE_TIME + 86_400_000,
    })).toBe(expected);
  });

  it("文件名编号匹配不受父目录中其他 UUID 干扰", () => {
    const expected = createSession({ filePath: "/history/11111111-1111-1111-1111-111111111111/rollout-22222222-2222-2222-2222-222222222222.jsonl" });
    expect(findBestHistorySessionForTab([expected], {
      providerId: "codex", threadId: "22222222-2222-2222-2222-222222222222", tabCreatedAt: BASE_TIME,
    })).toBe(expected);
  });

  it("精确线程 ID 在活动会话发现期间仍保持最高优先级", () => {
    const expected = createSession({
      id: "exact-session",
      resumeId: "exact-thread",
      date: new Date(BASE_TIME - 24 * 60 * 60_000).toISOString(),
    });
    const result = findBestHistorySessionForTab([
      createSession({ id: "active-nearby-session", date: new Date(BASE_TIME + 5_000).toISOString() }),
      expected,
    ], {
      providerId: "codex",
      threadId: "exact-thread",
      tabCreatedAt: BASE_TIME - 60 * 60_000,
      activeTurnStartedAt: BASE_TIME,
    });

    expect(result).toBe(expected);
  });

  it("没有线程 ID 时只在同引擎的相近会话中选择", () => {
    const expected = createSession({ id: "closest", date: new Date(BASE_TIME + 5_000).toISOString() });
    const result = findBestHistorySessionForTab([
      createSession({ id: "wrong-provider", providerId: "claude", date: new Date(BASE_TIME + 100).toISOString() }),
      createSession({ id: "far", date: new Date(BASE_TIME + 60 * 60_000).toISOString() }),
      expected,
    ], {
      providerId: "codex",
      tabCreatedAt: BASE_TIME,
    });

    expect(result).toBe(expected);
  });

  it("没有可信候选时返回空值，避免跳转到错误会话", () => {
    const result = findBestHistorySessionForTab([
      createSession({ id: "old", date: new Date(BASE_TIME - 24 * 60 * 60_000).toISOString() }),
    ], {
      providerId: "codex",
      tabCreatedAt: BASE_TIME,
    });

    expect(result).toBeNull();
  });
});

describe("bindHistorySessionIdToTabs", () => {
  it("把首次回复携带的会话 ID 写回目标标签", () => {
    const source = {
      "project-a": [{ id: "tab-a", historySessionId: undefined }],
      "project-b": [{ id: "tab-b", historySessionId: undefined }],
    };

    const result = bindHistorySessionIdToTabs(source, "tab-b", "thread-b", "project-a");

    expect(result.changed).toBe(true);
    expect(result.projectId).toBe("project-b");
    expect(result.tabsByProject["project-b"][0].historySessionId).toBe("thread-b");
    expect(result.tabsByProject["project-a"]).toBe(source["project-a"]);
  });

  it("重复绑定同一会话时保持原状态引用", () => {
    const source = {
      "project-a": [{ id: "tab-a", historySessionId: "thread-a" }],
    };

    const result = bindHistorySessionIdToTabs(source, "tab-a", "THREAD-A", "project-a");

    expect(result.changed).toBe(false);
    expect(result.tabsByProject).toBe(source);
  });

  it("切换会话时清除旧历史名称，保留手动名称", () => {
    const source = {
      project: [
        { id: "history", historySessionId: "old", name: "旧历史标题", nameSource: "history" as const },
        { id: "manual", historySessionId: "old", name: "手动标题", nameSource: "manual" as const },
        { id: "agent", historySessionId: "old", name: "旧引擎标题", nameSource: "agent" as const },
      ],
    };
    expect(bindHistorySessionIdToTabs(source, "history", "OLD", "project", "PowerShell").tabsByProject).toBe(source);
    const changed = bindHistorySessionIdToTabs(source, "history", "new", "project", "PowerShell");
    expect(changed.tabsByProject.project[0]).toMatchObject({ historySessionId: "new", name: "PowerShell", nameSource: "default" });
    const manual = bindHistorySessionIdToTabs(changed.tabsByProject, "manual", "new", "project", "PowerShell");
    expect(manual.tabsByProject.project[1]).toMatchObject({ historySessionId: "new", name: "手动标题", nameSource: "manual" });
    const agent = bindHistorySessionIdToTabs(source, "agent", "new", "project", "PowerShell");
    expect(agent.tabsByProject.project[2]).toMatchObject({ historySessionId: "new", name: "PowerShell", nameSource: "default" });
  });
});

describe("shouldWaitForHistorySessionBinding", () => {
  it("已有绑定 ID 或存在活动会话发现时继续等待", () => {
    expect(shouldWaitForHistorySessionBinding("thread-a", undefined)).toBe(true);
    expect(shouldWaitForHistorySessionBinding("", BASE_TIME)).toBe(true);
  });

  it("没有绑定和活动会话时允许显示未找到", () => {
    expect(shouldWaitForHistorySessionBinding("", 0)).toBe(false);
    expect(shouldWaitForHistorySessionBinding(undefined, Number.NaN)).toBe(false);
  });
});
