// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { readAgentSessionTitles } from "../../../../electron/agentSessions/titles";
import { historyCustomTitleKey, historySessionLabel } from "../../../../electron/agentSessions/shared/sessionLabel";
import type { HistorySummary } from "../../../../electron/history";
import type { PersistedConsoleTab } from "@/lib/console-session";
import { bindHistorySessionIdToTabs } from "./session-binding";
import { useAgentTabTitles } from "./use-agent-tab-titles";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

/** 提取真实桥接表达式，避免为联通测试启动完整 Electron 或读取本机历史。 */
function extractExpression(filePath: string, matches: (node: ts.Node, source: ts.SourceFile) => boolean): string {
  const source = ts.createSourceFile(filePath, fs.readFileSync(filePath, "utf8"), ts.ScriptTarget.Latest, true);
  let expression: string | undefined;
  /** 遍历到指定桥接节点后保留其实际实现。 */
  function visit(node: ts.Node): void {
    if (matches(node, source)) expression = node.getText(source);
    else ts.forEachChild(node, visit);
  }
  visit(source);
  if (!expression) throw new Error(`找不到标题桥接入口：${filePath}`);
  return ts.transpileModule(expression, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

/** 将实际预加载函数接到实际主进程处理器，仅隔离 Electron 传输和历史索引数据。 */
function connectTitleBridge(summary: HistorySummary, customTitles: ReadonlyMap<string, string>) {
  let handler!: (event: unknown, requests: unknown) => Promise<any>;
  const main = extractExpression("electron/main.ts", (node, source) => ts.isCallExpression(node)
    && node.expression.getText(source) === "ipcMain.handle"
    && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === "history.titles");
  new Function("ipcMain", "readAgentSessionTitles", "getIndexedSummaries", "updateIndexedAgentTitle", "historyCustomTitles", main)(
    { handle: (_channel: string, callback: typeof handler) => { handler = callback; } },
    readAgentSessionTitles, () => [summary],
    (source: HistorySummary, title: string) => { source.agentTitle = title; }, { read: async () => customTitles },
  );
  const preload = extractExpression("electron/preload.ts", (node, source) => ts.isArrowFunction(node)
    && node.body.getText(source).includes('ipcRenderer.invoke("history.titles", requests)'));
  const invoke = vi.fn((channel: string, requests: unknown) => {
    expect(channel).toBe("history.titles");
    return handler({}, requests);
  });
  return { titles: new Function("ipcRenderer", `return ${preload}`)({ invoke }), invoke };
}

describe("会话文件到实际标签显示", () => {
  it("标题推送只更新列表，不重载正在阅读的正文或重新绑定标签", () => {
    const callback = extractExpression("web/src/App.tsx", (node, source) => ts.isArrowFunction(node)
      && ts.isCallExpression(node.parent) && node.parent.expression.getText(source) === "window.host.history.onIndexUpdate");
    const upsert = vi.fn(), refresh = vi.fn(), bind = vi.fn();
    const item = { id: "session", providerId: "claude", agentTitle: "新标题" };
    const onUpdate = new Function("upsertSessions", "setHistoryDetailRefreshNonce", "bindPendingHistoryFromIndexItems",
      "selectedHistoryId", "historySessionsRef", `return ${callback}`)(upsert, refresh, bind, item.id, { current: [item] });
    onUpdate({ item, titleOnly: true });
    expect(upsert).toHaveBeenCalledWith([item]);
    expect(refresh).not.toHaveBeenCalled();
    expect(bind).not.toHaveBeenCalled();
    onUpdate({ item });
    expect(refresh).toHaveBeenCalledOnce();
    expect(bind).toHaveBeenCalledOnce();
  });

  it.each([
    ["codex", '{"id":"session","thread_name":"真实链路标题"}\n'],
    ["claude", '{"type":"ai-title","aiTitle":"真实链路标题"}\n'],
    ["gemini", '{"$set":{"summary":"真实链路标题"}}\n'],
    ["grok", '{"generated_title":"真实链路标题"}'],
    ["antigravity", ""],
  ])("%s 经实际绑定、预加载和解析后，标签、项目历史和恢复名称一致", async (provider, content) => {
    const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(), "title-bridge-"));
    const filePath = provider === "codex" ? path.join(temp, "sessions", "session.jsonl")
      : path.join(temp, provider === "grok" ? "summary.json" : "session.jsonl");
    const titlePath = provider === "codex" ? path.join(temp, "session_index.jsonl") : filePath;
    const container = document.createElement("div");
    const root = createRoot(container);
    const previousHost = Object.getOwnPropertyDescriptor(window, "host");
    try {
      await fs.promises.writeFile(titlePath, content, "utf8");
      const summary: HistorySummary = { providerId: provider as HistorySummary["providerId"], id: "indexed", resumeId: "session", filePath, title: "原始标题", preview: "首条消息", date: 0 };
      const aliases = new Map<string, string>();
      if (provider === "antigravity") aliases.set(historyCustomTitleKey(summary), "历史别名");
      const bridge = connectTitleBridge(summary, aliases);
      Object.defineProperty(window, "host", { configurable: true, value: { history: bridge } });
      let bind!: () => void;
      /** 使用真实会话绑定方法与标题钩子，观察最终渲染结果。 */
      function Harness() {
        const [tabs, setTabs] = useState<Record<string, PersistedConsoleTab[]>>({ project: [
          { id: "tab", name: "终端", nameSource: "default", providerId: provider, createdAt: 0 },
          { id: "restored", name: "首条消息", nameSource: "history", providerId: provider, createdAt: 0 },
        ] });
        bind = () => setTabs((current) => bindHistorySessionIdToTabs(
          bindHistorySessionIdToTabs(current, "tab", "session").tabsByProject, "restored", "session",
        ).tabsByProject);
        useAgentTabTitles(tabs, setTabs, "main", null);
        return <>{tabs.project.map((tab) => <span key={tab.id}>{tab.name}</span>)}</>;
      }
      await act(async () => { root.render(<Harness />); });
      expect(bridge.invoke).not.toHaveBeenCalled();
      await act(async () => {
        bind();
      });
      await act(async () => {
        await bridge.invoke.mock.results[0].value;
      });
      const label = historySessionLabel(summary, aliases.get(historyCustomTitleKey(summary)));
      expect(label).toBe(provider === "antigravity" ? "历史别名" : "真实链路标题");
      expect(Array.from(container.children, (tab) => tab.textContent)).toEqual([label, label]);
      expect(summary.preview).toBe("首条消息");
      expect(bridge.invoke).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      if (previousHost) Object.defineProperty(window, "host", previousHost);
      else delete (window as any).host;
      await fs.promises.rm(temp, { recursive: true, force: true });
    }
  });
});
