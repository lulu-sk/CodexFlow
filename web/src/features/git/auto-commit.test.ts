// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { autoCommitFailureKind, autoCommitNotices } from "./auto-commit";

const first = { type: "failure", path: "project-a", tabId: "one", message: "check failed\n(exit 1)" } as const;
const other = { ...first, path: "project-b", tabId: "two" };
const initial = autoCommitNotices({ failures: new Map(), queue: [] }, first);
const closed = autoCommitNotices(initial, { type: "dismiss", path: first.path });

describe("工作树自动提交失败提示", () => {
  it.each([
    ["lint errors\nhusky - pre-commit script failed (code 2)\n(exit 1)", "hook"],
    ["commit-msg hook declined", "hook"],
    ["fatal: Unable to create 'index.lock': File exists.", "locked"],
    ["fatal: Unable to create 'index.lock': Permission denied", "permission"],
    ["error: Committing is not possible because you have unmerged files.", "conflict"],
    ["Author identity unknown", "identity"],
    ["timeout after 5000ms", "timeout"],
    ["自定义检查返回了非零退出码", "unknown"],
  ])("按错误原文分类 %s", (message, kind) => {
    expect(autoCommitFailureKind(message)).toBe(kind);
  });

  it("相同失败不重新弹出，更新来源会话，不同工作树互不影响", () => {
    expect(initial.queue).toEqual([first.path]);
    let state = autoCommitNotices(closed, { ...first, message: "check failed\r\n(exit 1) ", tabId: "three" });
    expect(state.queue).toEqual([]);
    expect(state.failures.get(first.path)).toEqual({ count: 2, tabId: "three", message: first.message });
    state = autoCommitNotices(state, other);
    expect(state.queue).toEqual([other.path]);
    state = autoCommitNotices(state, { type: "clear", path: first.path, committed: true });
    expect(state.queue).toEqual([other.path]);
    expect(state.failures.has(first.path)).toBe(false);
    expect(state.failures.get(other.path)?.count).toBe(1);
  });

  it("不同错误再次提示，恢复后相同错误也能重新提示，无改动不误报提交成功", () => {
    const changed = autoCommitNotices(closed, { ...first, message: "another check failed" });
    expect(changed.queue).toEqual([first.path]);
    expect(changed.failures.get(first.path)?.count).toBe(1);
    const recovered = autoCommitNotices(changed, { type: "clear", path: first.path, committed: true });
    expect(recovered.queue).toEqual([first.path]);
    expect(recovered.failures.size).toBe(0);
    const clean = autoCommitNotices(closed, { type: "clear", path: first.path, committed: false });
    expect(clean.queue).toEqual([]);
    expect(autoCommitNotices(clean, first)).toEqual(initial);
  });

  it("展开详情时其他工作树的结果不抢占当前面板", () => {
    const open = autoCommitNotices(initial, { type: "show", path: first.path, expanded: true });
    const next = autoCommitNotices(open, other);
    expect(next.queue).toEqual([first.path, other.path]);
    expect(next.expanded).toBe(true);
    expect(next.failures.has(other.path)).toBe(true);
    expect(autoCommitNotices(next, { type: "dismiss", path: other.path })).toBe(next);
    const changed = autoCommitNotices(next, { ...other, message: "new error" });
    const dismissed = autoCommitNotices(changed, { type: "dismiss", path: first.path });
    expect(dismissed.queue).toEqual([other.path]);
    expect(dismissed.failures.get(other.path)?.message).toBe("new error");
    expect(dismissed.expanded).toBeFalsy();
    expect(autoCommitNotices(next, { type: "clear", path: first.path, committed: true }).queue).toEqual([other.path]);
  });

  it("多个工作树同时失败时依次展示，移除已恢复项，手动打开不重复排队", () => {
    const third = { ...first, path: "project-c" };
    const state = autoCommitNotices(autoCommitNotices(initial, other), third);
    expect(autoCommitNotices(state, other).queue).toEqual([first.path, other.path, third.path]);
    const cleared = autoCommitNotices(state, { type: "clear", path: other.path, committed: true });
    expect(cleared.queue).toEqual([first.path, third.path]);
    const shown = autoCommitNotices(state, { type: "show", path: third.path, expanded: true });
    expect(shown.queue).toEqual([third.path, other.path]);
    expect(autoCommitNotices(shown, { type: "dismiss", path: third.path }).queue).toEqual([other.path]);
  });
});
