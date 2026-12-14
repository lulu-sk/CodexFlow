// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { describe, expect, it } from "vitest";
import { canConfirmHistoryDelete, canResumeHistorySession, buildHistorySessionTree, flattenHistorySessionDescendants, historySessionTreeSome, needsHistoryParentRefresh } from "./session-tree";

type FixtureSession = {
  providerId: string;
  id: string;
  title: string;
  codexRelationship?: { kind: "main" | "subagent" | "unknown"; parentThreadId?: string };
};

/**
 * 构造用于历史树测试的简化会话。
 */
function session(id: string, title: string, parentThreadId?: string): FixtureSession {
  return {
    providerId: "codex",
    id,
    title,
    codexRelationship: parentThreadId
      ? { kind: "subagent", parentThreadId }
      : { kind: "main" },
  };
}

describe("history session tree", () => {
  it("检查失败、仍在检查或正在删除时都不能再次确认", () => {
    const ready = { planning: false, deleting: false, relationCheckFailed: false };
    expect(canConfirmHistoryDelete(ready)).toBe(true);
    for (const key of Object.keys(ready)) expect(canConfirmHistoryDelete({ ...ready, [key]: true })).toBe(false);
  });

  it("只禁止恢复没有独立会话的 Claude 子代理", () => {
    expect(canResumeHistorySession({ ...session("agent", "任务", "parent"), providerId: "claude" })).toBe(false);
    expect(canResumeHistorySession({ ...session("parent", "主任务"), providerId: "claude" })).toBe(true);
    expect(canResumeHistorySession(session("agent", "任务", "parent"))).toBe(true);
  });

  it("分批到达的代理按原生父编号和目录归属挂接，不跨项目或误连同名前缀", () => {
    const entries = [
      { providerId: "gemini", id: "child", filePath: "/a/chats/abcdefgh-full/child.jsonl", resumeId: "child",
        codexRelationship: { kind: "subagent" as const, nativeParentId: "abcdefgh-full" } },
      { providerId: "gemini", id: "other", filePath: "/b/chats/session-abcdefgh.jsonl", resumeId: "abcdefgh-full" },
      { providerId: "gemini", id: "similar", filePath: "/a/chats/session-abcdefgh.jsonl", resumeId: "abcdefgh-else" },
    ];
    expect(buildHistorySessionTree(entries).roots).toHaveLength(3);
    const parent = { providerId: "gemini", id: "parent", filePath: "/a/chats/session-new.jsonl", resumeId: "abcdefgh-full" };
    expect(buildHistorySessionTree([...entries, parent]).byId.get("parent")?.children[0].session.id).toBe("child");
    expect(buildHistorySessionTree([...entries, parent, { ...parent, id: "duplicate" }]).roots).toHaveLength(5);
  });

  it("会把子代理和下级子代理折叠到主会话下", () => {
    const tree = buildHistorySessionTree([
      session("root", "主会话"),
      session("child-a", "子会话 A", "root"),
      session("child-b", "子会话 B", "root"),
      session("grandchild", "下级会话", "child-a"),
    ]);

    expect(tree.roots.map((item) => item.session.id)).toEqual(["root"]);
    expect(tree.roots[0].descendantCount).toBe(3);
    expect(flattenHistorySessionDescendants(tree.roots[0]).map(({ node, depth }) => [node.session.id, depth])).toEqual([
      ["child-a", 1],
      ["grandchild", 2],
      ["child-b", 1],
    ]);
  });

  it("多级代理倒序到达时继承根项目，父编号循环时不改变原目录", () => {
    const root = { ...session("root", "主会话"), dirKey: "/project" };
    const child = { ...session("child", "子代理", "root"), dirKey: "/one" };
    const nested = { ...session("nested", "下级代理", "child"), dirKey: "/two" };
    const tree = buildHistorySessionTree([nested, child, root]);
    expect(tree.byId.get("nested")?.session).toMatchObject({
      dirKey: "/project", codexRelationship: { parentThreadId: "child", agentDirKey: "/two" },
    });
    const cycle = buildHistorySessionTree([nested, { ...session("child", "子代理", "nested"), dirKey: "/one" }]);
    expect(cycle.roots.map((node) => node.session.dirKey)).toEqual(["/two", "/one"]);
    expect(nested.dirKey).toBe("/two");
  });

  it("父会话尚未加载时会保留子代理为独立会话", () => {
    const tree = buildHistorySessionTree([session("child", "孤立显示", "missing-parent")]);

    expect(tree.roots.map((item) => item.session.id)).toEqual(["child"]);
  });

  it("实时更新只在新出现的父子关系缺少父会话时补页", () => {
    const parent = session("parent", "主会话");
    const child = session("child", "任务", "PARENT");
    expect(needsHistoryParentRefresh(child, [{ ...parent, providerId: "grok" }])).toBe(true);
    expect(needsHistoryParentRefresh(child, [parent])).toBe(false);
    expect(needsHistoryParentRefresh(child, [child])).toBe(false);
    expect(needsHistoryParentRefresh(child, [session("child", "任务", "other")])).toBe(true);
    expect(needsHistoryParentRefresh(parent, [])).toBe(false);
  });

  it("搜索条件可以命中折叠层级内的子代理", () => {
    const tree = buildHistorySessionTree([session("root", "主会话"), session("child", "调研结果", "root")]);

    expect(historySessionTreeSome(tree.roots[0], (item) => item.title.includes("调研"))).toBe(true);
  });

  it("循环父子关系不会造成递归死循环", () => {
    const tree = buildHistorySessionTree([session("a", "A", "b"), session("b", "B", "a")]);

    expect(tree.roots).toHaveLength(2);
  });
});
