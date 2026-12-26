import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Compressor } from "zstd-napi";
import { CodexHistorySource } from "./codexHistoryStorage";
import { sessionEvents } from "./sessionEvents";
import { SessionOwnership } from "./sessionOwnership";
import * as turnInputs from "./historyTurnInput";
import { loadCodexStateSnapshot, type CodexStateSnapshotEntry } from "./codexStateSnapshot";

vi.mock("./codexStateSnapshot", () => ({ loadCodexStateSnapshot: vi.fn(async () => []) }));

let userDataDir = "";
const wslMockState = vi.hoisted(() => ({ sessionRoots: [] as string[] }));

vi.mock("electron", () => ({
  app: {
    getPath: () => userDataDir,
  },
}));

vi.mock("./wsl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./wsl")>();
  return {
    ...actual,
    getSessionsRootCandidatesFastAsync: vi.fn(async () => wslMockState.sessionRoots.map((root) => ({
      path: root,
      exists: true,
      source: "windows",
      kind: "local",
    }))),
  };
});

vi.mock("./agentSessions/claude/discovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agentSessions/claude/discovery")>();
  return {
    ...actual,
    getClaudeRootCandidatesFastAsync: vi.fn(async () => []),
  };
});

vi.mock("./agentSessions/gemini/discovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agentSessions/gemini/discovery")>();
  return {
    ...actual,
    getGeminiRootCandidatesFastAsync: vi.fn(async () => []),
  };
});

vi.mock("./agentSessions/grok/discovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agentSessions/grok/discovery")>();
  return {
    ...actual,
    getGrokRootCandidatesFastAsync: vi.fn(async () => []),
  };
});

vi.mock("./agentSessions/antigravity/discovery", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agentSessions/antigravity/discovery")>();
  return {
    ...actual,
    getAntigravityRootCandidatesFastAsync: vi.fn(async () => []),
    getAntigravityHistoryRootCandidatesAsync: vi.fn(async () => []),
  };
});

import { cacheDetails, commitIndexedHistoryFilesRemovedAfterSweep, ensureHistoryIndexLoaded, getHistoryReconcileSnapshot, getIndexedCodexSessionRecords, getIndexedDisplaySummary, getIndexedSummaries, getLastIndexerRoots, isCodexRelationIndexReady, listIndexedHistoryFilesForRemovalAfterSweep, observeHistoryFile, reconcileIndexedHistoryFile, refreshStartedWslHistory, requestHistoryFastRefresh, startHistoryIndexer, stopHistoryIndexer, updateIndexedAgentTitle, removeFromIndex, setHistoryBodyIndexListener } from "./indexer";
import { getSqliteDatabaseConstructor } from "./agentSessions/antigravity/transcript";
import { readAgentSessionTitles } from "./agentSessions/titles";
import { historySessionLabel } from "./agentSessions/shared/sessionLabel";
import { getClaudeRootCandidatesFastAsync } from "./agentSessions/claude/discovery";
import { deriveGeminiProjectHashCandidatesFromPath } from "./agentSessions/gemini/parser";
import { isHistoryInitialSweepComplete, stopHistoryReconciler } from "./historyReconciler";

const originalCwd = process.cwd();
const tempDirs: string[] = [];

beforeEach(async () => {
  userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-indexer-user-data-"));
  tempDirs.push(userDataDir);
  vi.spyOn(os, "homedir").mockReturnValue(userDataDir);
  for (const name of ["CLAUDE_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "GEMINI_HOME", "ANTIGRAVITY_HOME", "GROK_HOME"]) {
    vi.stubEnv(name, "");
  }
  process.chdir(userDataDir);
  wslMockState.sessionRoots = [];
  vi.mocked(loadCodexStateSnapshot).mockReset().mockResolvedValue([]);
  (global as any).__indexer = {
    retries: new Map(),
    index: { version: "v23", files: {}, savedAt: 0 },
    details: { version: "v23", files: {}, savedAt: 0 },
  };
});

afterEach(async () => {
  try { await stopHistoryIndexer(); } catch {}
  try {
    await stopHistoryReconciler();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    (global as any).__indexer = {
      retries: new Map(),
      index: { version: "v23", files: {}, savedAt: 0 },
      details: { version: "v23", files: {}, savedAt: 0 },
    };
    wslMockState.sessionRoots = [];
    userDataDir = "";
    process.chdir(originalCwd);
    await Promise.all(tempDirs.splice(0).map(async (dir) => {
      try {
        await fsp.rm(dir, { recursive: true, force: true });
      } catch {}
    }));
  }
});

/**
 * 创建符合 Codex sessions 年/月/日目录结构的索引器测试文件。
 */
async function createCodexSessionFile(lines: unknown[]): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-indexer-root-"));
  tempDirs.push(root);
  const dir = path.join(root, "2026", "04", "29");
  await fsp.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, "rollout-2026-04-29T03-35-01-test.jsonl");
  const body = lines.map((line) => JSON.stringify(line)).join("\n");
  await fsp.writeFile(filePath, `${body}\n`, "utf8");
  wslMockState.sessionRoots = [root];
  return filePath;
}

/**
 * 启动轻量索引器并通过协调器精确刷新一个 Codex 会话文件。
 */
async function startAndRefreshCodexFile(filePath: string): Promise<void> {
  await startHistoryIndexer(() => null);
  requestHistoryFastRefresh({ providerId: "codex", filePath });
  await vi.waitFor(() => {
    expect(getIndexedSummaries().some((item) => item.filePath === filePath)).toBe(true);
  }, { timeout: 2_000 });
}

/** 建立已有持久化摘要与后台快照，关闭目录发现以单独验证快速恢复入口。 */
async function createPersistedCodexSnapshotFixture({ mtimeDelta = -1_000, sizeDelta = -1, resolved = true } = {}) {
  const filePath = await createCodexSessionFile([{ type: "session_meta", payload: { id: "resumed", cwd: "/workspace/project", source: "cli" } }]);
  wslMockState.sessionRoots = [];
  const stat = await fsp.stat(filePath);
  const key = filePath.replace(/\\/g, "/").toLowerCase();
  const entry: CodexStateSnapshotEntry = {
    sig: { mtimeMs: stat.mtimeMs, size: stat.size }, cwd: "/workspace/project",
    summary: { providerId: "codex", id: "resumed", title: "最新摘要", preview: "真实请求", filePath, date: stat.mtimeMs, rawDate: "2026-04-20T00:00:00Z", dirKey: "/workspace/project", codexRelationship: { kind: "main" } },
  };
  const cached = {
    sig: { mtimeMs: stat.mtimeMs + mtimeDelta, size: stat.size + sizeDelta },
    summary: { ...entry.summary, title: "已解析摘要", date: stat.mtimeMs + mtimeDelta, codexHistoryResolved: resolved },
  };
  await fsp.writeFile(path.join(userDataDir, "history.index.v23.json"), JSON.stringify({ version: "v23", files: { [key]: cached }, savedAt: 1 }), "utf8");
  vi.mocked(loadCodexStateSnapshot).mockResolvedValue([entry]);
  return { key, entry, cached };
}

describe("electron/indexer 历史列表有效性", () => {
  it("Claude 晚到的标题推送给历史列表，追加消息不丢标题，旧结果不覆盖新标题", async () => {
    const send = vi.fn();
    await startHistoryIndexer(() => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, mainFrame: { send } } } as any));
    const file = path.join(userDataDir, "session.jsonl");
    const input = { type: "user", cwd: "/workspace/project", sessionId: "session", message: { role: "user", content: "首条消息" } };
    await fsp.writeFile(file, JSON.stringify(input) + "\n");
    expect(await reconcileIndexedHistoryFile(file, "claude")).toBe("updated");
    const request = [{ providerId: "claude", sessionId: "session" }];
    const before = getIndexedSummaries();
    expect((await readAgentSessionTitles(request, before, updateIndexedAgentTitle))[0].title).toBe("首条消息");
    expect(before[0].agentTitle).toBeUndefined();
    send.mockClear();
    await fsp.appendFile(file, '{"type":"ai-title","aiTitle":"自动标题"}\n');
    const [tab] = await readAgentSessionTitles(request, before, updateIndexedAgentTitle);
    const updated = getIndexedSummaries();
    expect(tab.title).toBe("自动标题");
    expect(historySessionLabel(updated[0])).toBe(tab.title);
    expect(updated[0]).toMatchObject({ preview: "首条消息", date: before[0].date });
    expect(getIndexedDisplaySummary(before[0])?.agentTitle).toBe(tab.title);
    expect(getIndexedDisplaySummary({ ...before[0], resumeId: "other" })).toBeUndefined();
    expect(send.mock.calls.filter(([channel]) => channel === "history:index:update")).toMatchObject([
      ["history:index:update", { titleOnly: true, item: { agentTitle: tab.title, preview: "首条消息" } }],
    ]);
    updateIndexedAgentTitle(before[0], "过期结果");
    await readAgentSessionTitles(request, updated, updateIndexedAgentTitle);
    expect(getIndexedSummaries()).toBe(updated);
    expect(await reconcileIndexedHistoryFile(file, "claude")).toBe("updated");
    expect(historySessionLabel(getIndexedSummaries()[0])).toBe("自动标题");
  });

  it("Claude 旧索引只重读一次，技能会话进入列表，内置命令会话仍隐藏，引擎标题和其他引擎不变", async () => {
    const command = { type: "user", cwd: "/workspace/project", sessionId: "session", message: { role: "user", content: "" } };
    const skill = "<command-message>sample</command-message>\n<command-name>/sample</command-name>\n<command-args>任务</command-args>";
    const builtin = "<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>";
    const file = path.join(userDataDir, "skill.jsonl");
    const hidden = path.join(userDataDir, "builtin.jsonl");
    const grok = path.join(userDataDir, "grok", "summary.json");
    await fsp.mkdir(path.dirname(grok));
    await fsp.writeFile(file, JSON.stringify({ ...command, origin: { kind: "human" }, message: { role: "user", content: skill } }) + "\n");
    await fsp.writeFile(hidden, JSON.stringify({ ...command, rowSource: "local", message: { role: "user", content: builtin } }) + "\n");
    await fsp.writeFile(grok, JSON.stringify({ info: { id: "grok", cwd: "/workspace/project" } }));
    expect(await reconcileIndexedHistoryFile(hidden, "claude")).toBe("filtered");
    for (const [target, provider] of [[file, "claude"], [grok, "grok"]] as const) {
      expect(await reconcileIndexedHistoryFile(target, provider)).toBe("updated");
      const entry = (global as any).__indexer.index.files[target.replace(/\\/g, "/").toLowerCase()];
      entry.sig.parserRevision = 2;
      Object.assign(entry.summary, { preview: "旧预览", agentTitle: "引擎标题" });
    }
    expect(await reconcileIndexedHistoryFile(grok, "grok")).toBe("unchanged");
    expect(await reconcileIndexedHistoryFile(file, "claude")).toBe("updated");
    expect(await reconcileIndexedHistoryFile(file, "claude")).toBe("unchanged");
    expect(getIndexedSummaries().find((item) => item.filePath === file)).toMatchObject({ preview: "/sample 任务", agentTitle: "引擎标题" });
  });

  it.each(["codex", "claude", "gemini", "grok", "antigravity"] as const)("%s 跨目录代理在增量、列表和父会话恢复时跟随父项目", async (provider) => {
    const send = vi.fn();
    await startHistoryIndexer(() => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, mainFrame: { send } } } as any));
    const root = path.join(userDataDir, provider);
    await fsp.mkdir(root);
    if (provider === "antigravity") {
      const Database = getSqliteDatabaseConstructor();
      const db = new Database(path.join(root, "conversation_summaries.db"));
      try {
        db.exec("CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, preview TEXT, step_count INTEGER, last_modified_time DATETIME, workspace_uris TEXT)");
        const insert = db.prepare("INSERT INTO conversation_summaries VALUES (?, '', '', 1, '', ?)");
        insert.run("parent", JSON.stringify(["file:///workspace/project"]));
        insert.run("child", JSON.stringify(["file:///workspace/project/nested"]));
      } finally { db.close(); }
    }
    /** 用各引擎真实的父编号、工作目录和文件布局触发索引。 */
    const write = async (id: string) => {
      const child = id === "child";
      const cwd = child ? "/workspace/project/nested" : "/workspace/project";
      let file: string;
      let record: unknown;
      if (provider === "codex") {
        file = path.join(root, "rollout-" + id + ".jsonl");
        record = { type: "session_meta", payload: { id, cwd, source: child ? { subagent: { thread_spawn: { parent_thread_id: "parent" } } } : "cli" } };
      } else if (provider === "claude") {
        file = path.join(root, child ? "parent/subagents/agent-task.jsonl" : "parent.jsonl");
        record = { type: "user", cwd, message: { role: "user", content: "任务" } };
      } else if (provider === "gemini") {
        file = path.join(root, "chats", child ? "parent/child.jsonl" : "session-parent.jsonl");
        record = { sessionId: id, kind: child ? "subagent" : "main", directories: [cwd], projectHash: deriveGeminiProjectHashCandidatesFromPath(cwd)[0] };
      } else if (provider === "grok") {
        file = path.join(root, id, id, "summary.json");
        record = { info: { id, cwd }, session_kind: child ? "subagent" : "normal", parent_session_id: child ? "parent" : undefined };
      } else {
        file = path.join(root, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
        record = { step_index: 1, type: "USER_INPUT", content: id, parent_conversation_id: child ? "parent" : undefined };
      }
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, JSON.stringify(record) + "\n");
      expect(await reconcileIndexedHistoryFile(file, provider)).toBe("updated");
      return file;
    };
    const parent = await write("parent");
    const agent = await write("child");
    const sessions = getIndexedSummaries();
    const expected = {
      filePath: agent, dirKey: "/workspace/project",
      codexRelationship: { kind: "subagent", parentThreadId: sessions.find((item) => item.filePath === parent)!.id, agentDirKey: "/workspace/project/nested" },
    };
    expect(sessions.find((item) => item.filePath === agent)).toMatchObject(expected);
    expect(send.mock.calls.find(([channel, payload]) => channel === "history:index:update" && payload.item.filePath === agent)?.[1].item).toMatchObject(expected);
    await vi.waitFor(() => expect(isHistoryInitialSweepComplete()).toBe(true));
    if (provider === "gemini") expect(sessions.find((item) => item.filePath === agent)?.projectHash).toBe(deriveGeminiProjectHashCandidatesFromPath("/workspace/project")[0]);
    send.mockClear();
    commitIndexedHistoryFilesRemovedAfterSweep(provider, [parent]);
    expect(getIndexedSummaries()[0]).toMatchObject({ filePath: agent, dirKey: "/workspace/project/nested" });
    expect(send.mock.calls.some(([channel]) => channel === "history:index:invalidate")).toBe(true);
    send.mockClear();
    expect(await reconcileIndexedHistoryFile(parent, provider)).toBe("updated");
    expect(send.mock.calls.some(([channel]) => channel === "history:index:invalidate")).toBe(true);
    expect(getIndexedSummaries().find((item) => item.filePath === agent)).toMatchObject(expected);
  });

  it("Claude 项目目录整个消失后，启动扫描清除旧索引并保留其他项目", async () => {
    const root = path.join(userDataDir, ".claude");
    const removed = path.join(root, "projects", "removed-project", "removed.jsonl");
    const kept = path.join(root, "projects", "kept-project", "kept.jsonl");
    for (const filePath of [removed, kept]) {
      await fsp.mkdir(path.dirname(filePath), { recursive: true });
      await fsp.writeFile(filePath, JSON.stringify({ type: "user", message: { role: "user", content: "真实问题" } }) + "\n");
      expect(await reconcileIndexedHistoryFile(filePath, "claude")).toBe("updated");
    }
    expect(getIndexedSummaries().map((item) => item.filePath)).toEqual(expect.arrayContaining([removed, kept]));
    await stopHistoryIndexer();
    await fsp.unlink(removed);
    await fsp.rmdir(path.dirname(removed));
    vi.mocked(getClaudeRootCandidatesFastAsync).mockResolvedValueOnce([{ path: root, exists: true, source: "windows", kind: "local" }]);
    await startHistoryIndexer(() => null);

    await vi.waitFor(() => {
      expect(getIndexedSummaries().map((item) => item.filePath)).toEqual([kept]);
    }, { timeout: 3_000 });
  });

  it("重新核验旧 Gemini 索引，隐藏启动上下文并在真正对话开始后恢复显示", async () => {
    const filePath = path.join(userDataDir, "session-test.jsonl");
    const key = filePath.replace(/\\/g, "/").toLowerCase();
    const rows = [
      { sessionId: "test-session", startTime: "2026-05-28T04:50:00.000Z" },
      { id: "context", type: "user", content: [{ text: "<session_context>启动信息</session_context>" }] },
      { $set: { lastUpdated: "2026-05-28T04:50:01.000Z" } },
    ];
    await fsp.writeFile(filePath, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
    const stat = await fsp.stat(filePath);
    (global as any).__indexer.index.files[key] = {
      sig: { mtimeMs: stat.mtimeMs, size: stat.size },
      summary: { providerId: "gemini", id: "test-session", filePath, title: path.basename(filePath) },
    };

    await expect(reconcileIndexedHistoryFile(filePath, "gemini")).resolves.toBe("updated");
    expect(getIndexedSummaries()).toEqual([]);
    expect(getIndexedSummaries(true).map((item) => item.filePath)).toEqual([filePath]);
    await expect(reconcileIndexedHistoryFile(filePath, "gemini")).resolves.toBe("unchanged");

    await fsp.appendFile(filePath, JSON.stringify({ id: "reply", type: "gemini", content: [{ text: "真实回复" }] }) + "\n");
    await expect(reconcileIndexedHistoryFile(filePath, "gemini")).resolves.toBe("updated");
    expect(getIndexedSummaries().map((item) => item.filePath)).toEqual([filePath]);
  });
});

describe("electron/indexer Antigravity 历史日期", () => {
  it("空 WAL 被触碰后纠正旧索引日期，且不再次刷新会话", async () => {
    const conversations = path.join(userDataDir, "antigravity-cli", "conversations");
    await fsp.mkdir(conversations, { recursive: true });
    const filePath = path.join(conversations, "test-session.db");
    const Database = getSqliteDatabaseConstructor();
    const db = new Database(filePath);
    try {
      db.exec("CREATE TABLE steps (idx INTEGER, step_type INTEGER, status INTEGER, step_payload BLOB)");
    } finally {
      db.close();
    }
    const oldActivity = new Date("2025-01-01T00:00:00Z");
    const recentTouch = new Date("2025-01-03T00:00:00Z");
    const walPath = `${filePath}-wal`;
    await fsp.utimes(filePath, oldActivity, oldActivity);
    await fsp.writeFile(walPath, "");
    await fsp.utimes(walPath, recentTouch, recentTouch);
    const stat = await fsp.stat(filePath);
    const key = filePath.replace(/\\/g, "/").toLowerCase();
    (global as any).__indexer.index.files[key] = {
      sig: { mtimeMs: stat.mtimeMs, size: stat.size, auxMtimeMs: recentTouch.getTime(), auxSize: 0, parserRevision: 1 },
      summary: { providerId: "antigravity", id: "antigravity:test-session", filePath, date: recentTouch.getTime() },
    };

    await expect(reconcileIndexedHistoryFile(filePath, "antigravity")).resolves.toBe("updated");
    expect(getIndexedSummaries()[0]?.date).toBe(oldActivity.getTime());
    const laterTouch = new Date(recentTouch.getTime() + 60_000);
    await fsp.writeFile(walPath, "");
    await fsp.utimes(walPath, laterTouch, laterTouch);
    await expect(reconcileIndexedHistoryFile(filePath, "antigravity")).resolves.toBe("unchanged");
  });

  it("非空 WAL 仍参与主库修改时间兜底", async () => {
    const filePath = path.join(userDataDir, "test-session.db");
    const oldActivity = new Date("2025-01-01T00:00:00Z");
    const walActivity = new Date("2025-01-03T00:00:00Z");
    await fsp.writeFile(filePath, "");
    await fsp.writeFile(`${filePath}-wal`, Buffer.alloc(4096));
    await fsp.utimes(filePath, oldActivity, oldActivity);
    await fsp.utimes(`${filePath}-wal`, walActivity, walActivity);

    const observed = await observeHistoryFile("antigravity", filePath);
    expect(observed?.signature.auxSize).toBe(4096);
    expect(observed?.effectiveMtimeMs).toBe(walActivity.getTime());
  });
});

describe("electron/indexer Codex preview", () => {
  it("Codex 首轮选择技能后，长输出也只关联提交原文的标签", async () => {
    const cwd = "/workspace/project";
    const now = Date.now() - 1000;
    const timestamp = new Date(now + 10).toISOString();
    const prompt = "$sample 请处理\n保留原文";
    const instructions = "<skill>示例说明</skill>";
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "session", cwd } },
      { type: "response_item", timestamp, payload: { type: "message", role: "user", content: [{ type: "input_text", text: prompt }] } },
      { type: "event_msg", timestamp, payload: { type: "item_completed", thread_id: "session", turn_id: "turn",
        item: { type: "UserMessage", content: [{ type: "text", text: prompt }, { type: "skill", name: "sample" }] } } },
      { type: "response_item", timestamp, payload: { type: "message", role: "user", content: [{ type: "input_text", text: instructions }],
        internal_chat_message_metadata_passthrough: { content_item_kinds: ["skills.selected_skill_instructions"] } } },
      { type: "event_msg", timestamp, payload: { type: "tool_output", output: "x".repeat(160 * 1024) } },
    ]);
    const send = vi.fn();
    const ledger = new SessionOwnership(send);
    ledger.open("one", "a", "codex", [cwd], 1);
    ledger.open("two", "b", "codex", [cwd], 2);
    ledger.action(1, "one", "start", now, prompt);
    ledger.action(2, "two", "start", now, instructions);
    const observe = vi.spyOn(ledger, "observe");
    const previous = sessionEvents.ownership;
    sessionEvents.ownership = ledger;
    try {
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
      await observe.mock.results.at(-1)?.value;
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(1, expect.objectContaining({ tabId: "a", binding: "session" }));
    } finally {
      sessionEvents.ownership = previous;
    }
  });

  it("Codex 文件时间停在首轮时仍能核对追加输入，工具输出不重复读取或改变列表时间", async () => {
    const now = Date.now() - 1000;
    const modified = new Date(now - 300_000);
    const cwd = "/workspace/project";
    const filePath = await createCodexSessionFile([{ type: "session_meta", payload: { id: "session", cwd } }]);
    const send = vi.fn();
    const ledger = new SessionOwnership(send);
    ledger.open("pty", "tab", "codex", [cwd], 1);
    ledger.action(1, "pty", "start", now, "本轮输入");
    const read = vi.spyOn(turnInputs, "readHistoryTurnInput");
    const parse = vi.spyOn(turnInputs, "parseCodexTurnInput");
    const observe = vi.spyOn(ledger, "observe");
    const previous = sessionEvents.ownership;
    sessionEvents.ownership = ledger;
    /** 模拟 Windows 上持续写入同一个文件，关闭前修改时间不变。 */
    const append = async (at: number, ...payloads: unknown[]) => {
      await fsp.appendFile(filePath, payloads.map(payload => JSON.stringify({ type: "event_msg", timestamp: new Date(at).toISOString(), payload }) + "\n").join(""));
      await fsp.utimes(filePath, modified, modified);
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
      await observe.mock.results.at(-1)?.value;
    };
    try {
      const message = { type: "item_completed", thread_id: "session", turn_id: "turn",
        item: { type: "UserMessage", content: [{ type: "text", text: "本轮输入" }] } };
      await append(now + 5, message, { ...message, thread_id: "other" });
      expect(send).not.toHaveBeenCalled();
      await append(now + 10, { type: "user_message", message: "其他输入" });
      await append(now + 20, { type: "token_count" });
      expect(read).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();
      await append(now + 30, message, { type: "tool_output", output: "x".repeat(160 * 1024) });
      expect(send).toHaveBeenCalledWith(1, expect.objectContaining({ binding: "session" }));
      expect(JSON.stringify((global as any).__indexer.details)).not.toContain("本轮输入");
      parse.mockClear();
      await append(now + 40, { type: "token_count" });
      expect(parse).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(getIndexedSummaries()[0].date).toBeCloseTo(modified.getTime(), 0);
    } finally {
      sessionEvents.ownership = previous;
    }
  });

  it("长消息只复制首行预览，仍能识别后续记录里的终端类型", async () => {
    const preview = "请检查这份很长的日志并总结其中的问题";
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "long-request", cwd: "/workspace/project" } },
      { type: "message", role: "user", content: `${preview}\n${"x".repeat(512 * 1024)}` },
      { type: "message", role: "user", content: "后续输入", shell: "bash" },
    ]);
    const clone = vi.spyOn(globalThis, "structuredClone");
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    expect(getIndexedSummaries()[0]).toMatchObject({ title: preview, preview, runtimeShell: "wsl" });
    expect(clone).toHaveBeenCalledWith(preview);
  });

  it("大会话追加后续读的结果与从头读取逐字段一致，改写或截断后重新从头读取", async () => {
    const block = 32 * 1024;
    const rename = (name: string) => JSON.stringify({ type: "event_msg", payload: { type: "thread_name_updated", thread_name: name } }) + "\n";
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "append" } },
      { type: "message", role: "user", content: "追加解析😀" },
      { type: "event_msg", timestamp: "2026-04-29T04:00:00Z", payload: { type: "item_completed", thread_id: "append", turn_id: "turn", item: { type: "UserMessage", content: [{ type: "text", text: "本轮输入" }] } } },
      { type: "event_msg", payload: { type: "agent_message", message: "😀".repeat(300 * 1024) } },
    ]);
    // 输入前面有一行坏记录
    await fsp.writeFile(filePath, (await fsp.readFile(filePath, "utf8")).replace("\n", "\n{坏记录\n"));
    const reads = vi.spyOn(CodexHistorySource.prototype, "chunks");
    const previous = sessionEvents.ownership;
    let input: Promise<unknown> | undefined;
    let needsInput = false;
    sessionEvents.ownership = { needsTurnInput: () => needsInput, observe: async ([item]: unknown[], read: (item: unknown) => Promise<unknown>) => { input = read(item); } } as any;
    /** 索引一个文件，返回正文读取起点，以及除路径和时间外的全部结果。 */
    const index = async (target: string) => {
      reads.mockClear();
      input = undefined;
      expect(await reconcileIndexedHistoryFile(target, "codex")).toBe("updated");
      const saved = Object.values<any>((global as any).__indexer.details.files).find((item) => item.details.filePath === target);
      const { filePath: _path, date, dirKey, codexHistoryDependencies, ...details } = saved.details;
      return { start: reads.mock.calls.flatMap(([options]) => options?.start ?? []).at(-1), result: { ...details, input: needsInput ? await input : undefined } };
    };
    /** 改动文件后分别续读原文件、从头读取它的副本，两份结果必须相同。 */
    const check = async (name: string, change: () => Promise<unknown>, resumed: boolean, expected: object = {}) => {
      await change();
      const actual = await index(filePath);
      const copy = path.join(path.dirname(filePath), name, path.basename(filePath));
      await fsp.mkdir(path.dirname(copy));
      await fsp.copyFile(filePath, copy);
      const complete = await index(copy);
      expect(complete.start, name).toBe(0);
      expect(actual.result, name).toEqual(complete.result);
      expect(actual.result, name).toMatchObject(expected);
      expect(Number(actual.start) > 0, name).toBe(resumed);
    };
    /** 在末尾追加一段原始字节。 */
    const append = (body: string | Uint8Array) => () => fsp.appendFile(filePath, body);
    try {
      expect((await index(filePath)).start).toBe(0);
      const line = Buffer.from(rename("改名后😀"));
      const half = line.indexOf(Buffer.from("😀")) + 2;
      await check("停在半个字符", append(line.subarray(0, half)), true, { title: "追加解析😀", skippedLines: 2 });
      await check("补完末行", append(line.subarray(half)), true, { title: "改名后😀", skippedLines: 1 });
      await check("很短的记录", append("{}\n"), true);
      const { size } = await fsp.stat(filePath);
      await check("恰好补满整块", append("{}" + " ".repeat(2 * block - size % block - 3) + "\n"), true);
      // 完整读取时整块先于单行识别，后追加的环境说明会改变终端类型。
      await check("单行里的终端", append(JSON.stringify({ type: "state", shell: "bash" }) + "\n"), true, { runtimeShell: "wsl" });
      await check("同一块里的环境说明", append(JSON.stringify({ type: "state", text: "<environment_context><cwd>/workspace/late</cwd><shell>powershell</shell></environment_context>" }) + "\n"), true,
        { runtimeShell: "windows", cwd: "/workspace/late" });
      needsInput = true;
      await check("开始等待关联，前面没识别过输入", append("{}\n"), false, { input: { text: "本轮输入", turnId: "turn" } });
      await check("跨多块的长行", append(JSON.stringify({ type: "state", text: "长".repeat(3 * block) }) + "\n" + rename("长行之后")), true, { title: "长行之后", input: { text: "本轮输入" } });
      const body = await fsp.readFile(filePath, "utf8");
      await check("等长改写", () => fsp.writeFile(filePath, body.replace("长行之后", "等长改写")), false, { title: "等长改写" });
      await check("改写首块并追加", () => fsp.writeFile(filePath, body.replace('"append"', '"change"') + "{}\n"), false, { id: "change" });
      await check("截断", () => fsp.truncate(filePath, Buffer.byteLength(body) - 20), false, { title: "改名后😀", skippedLines: 2 });
      await check("截断后继续追加", append("\n"), true);
      await check("重新启动索引后追加", async () => { await stopHistoryIndexer(); await append("{}\n")(); }, false);
      needsInput = false;
      await check("移出索引后追加", async () => { removeFromIndex(filePath); await append("{}\n")(); }, false);
      needsInput = true;
      await check("追加的内容里就有输入", append(JSON.stringify({ type: "event_msg", timestamp: "2026-04-29T04:01:00Z", payload: { type: "user_message", message: "新的输入" } }) + "\n"), true, { input: { text: "新的输入" } });
    } finally {
      sessionEvents.ownership = previous;
    }
  });

  it("前面只有路径输入的大会话，追加后续读仍保留备用预览", async () => {
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "path-only" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "C:\\sample\\image.png" }] } },
      { type: "event_msg", payload: { type: "agent_message", message: "x".repeat(1200 * 1024) } },
    ]);
    const reads = vi.spyOn(CodexHistorySource.prototype, "chunks");
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    expect(getIndexedSummaries()[0]).toMatchObject({ preview: "C:\\sample\\image.png" });
    await fsp.appendFile(filePath, "{}\n");
    reads.mockClear();
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    expect(Number(reads.mock.calls.flatMap(([options]) => options?.start ?? []).at(-1))).toBeGreaterThan(0);
    expect(getIndexedSummaries()[0]).toMatchObject({ preview: "C:\\sample\\image.png" });
  });

  it("很长的备用预览只保存用得到的长度，有正式预览后不再保存", async () => {
    const task = "委派任务".repeat(50 * 1024);
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "delegated" } },
      { type: "response_item", payload: { type: "function_call_output", namespace: "codex_tui", name: "create_thread",
        output: `<codex_delegation><source_thread_id>parent</source_thread_id><input>${task}</input></codex_delegation>` } },
      { type: "state", text: "x".repeat(1200 * 1024) },
    ]);
    const clone = vi.spyOn(globalThis, "structuredClone");
    /** 更新索引，返回保存下来的备用预览和列表里的预览。 */
    const index = async () => {
      clone.mockClear();
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
      return [clone.mock.calls.map(([value]) => value as any).find((value) => "fallbackPreview" in Object(value)).fallbackPreview, getIndexedSummaries()[0].preview];
    };
    expect(await index()).toEqual([task.slice(0, 240), task.slice(0, 240)]);
    await fsp.appendFile(filePath, [
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "正式提问" }] } },
      { type: "state", text: "x".repeat(100 * 1024) },
    ].map((line) => JSON.stringify(line) + "\n").join(""));
    expect(await index()).toEqual(["", "正式提问"]);
  });

  it("超限文件不变时复用错误，文件改小后重新读取并恢复摘要", async () => {
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "oversized", cwd: "/workspace/project" } },
      { type: "event_msg", payload: { type: "thread_name_updated", thread_name: "x".repeat(70 * 1024) } },
    ]);
    const chunks = CodexHistorySource.prototype.chunks;
    const reads = vi.spyOn(CodexHistorySource.prototype, "chunks").mockImplementation(function (this: CodexHistorySource, options = {}) {
      return chunks.call(this, { ...options, maxBytes: 32 * 1024 });
    });
    await expect(reconcileIndexedHistoryFile(filePath, "codex")).resolves.toBe("retry");
    const count = reads.mock.calls.length;
    expect(count).toBeGreaterThanOrEqual(2);
    await expect(reconcileIndexedHistoryFile(filePath, "codex")).resolves.toBe("retry");
    expect(reads).toHaveBeenCalledTimes(count);
    await fsp.writeFile(filePath, JSON.stringify({ type: "session_meta", payload: { id: "recovered", cwd: "/workspace/project" } }), "utf8");
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    expect(reads.mock.calls.length).toBeGreaterThan(count);
    expect(getIndexedSummaries()[0]?.id).toBe("recovered");
  });

  it("临时读取错误不缓存，来源未变化仍允许下一次正常读取", async () => {
    const filePath = await createCodexSessionFile([{ type: "session_meta", payload: { id: "transient", cwd: "/workspace/project" } }]);
    vi.spyOn(CodexHistorySource.prototype, "chunks").mockImplementationOnce(async function* () {
      throw new Error("临时读取失败");
    });
    await expect(reconcileIndexedHistoryFile(filePath, "codex")).resolves.toBe("retry");
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
  });

  it("继承源发生变化时，即使当前会话未变也重新检查超限结果", async () => {
    const parentId = "11111111-1111-4111-8111-111111111111";
    const created = await createCodexSessionFile([
      { ordinal: 0, type: "session_meta", payload: { id: parentId, cwd: "/workspace/project" } },
      { ordinal: 1, type: "event_msg", payload: { type: "agent_message", message: "x".repeat(70 * 1024) } },
    ]);
    const parent = path.join(path.dirname(created), `rollout-2026-04-29T03-35-01-${parentId}.jsonl`);
    await fsp.rename(created, parent);
    const body = await fsp.readFile(parent, "utf8");
    const child = path.join(path.dirname(parent), "rollout-2026-04-29T03-36-01-22222222-2222-4222-8222-222222222222.jsonl");
    await fsp.writeFile(child, JSON.stringify({ type: "session_meta", payload: { id: "child", history_base: { thread_id: parentId, end_byte_offset: Buffer.byteLength(body), end_ordinal_exclusive: 2 } } }) + "\n", "utf8");
    const chunks = CodexHistorySource.prototype.chunks;
    const reads = vi.spyOn(CodexHistorySource.prototype, "chunks").mockImplementation(function (this: CodexHistorySource, options = {}) {
      return chunks.call(this, { ...options, maxBytes: 32 * 1024 });
    });
    await expect(reconcileIndexedHistoryFile(child, "codex")).resolves.toBe("retry");
    const count = reads.mock.calls.length;
    expect(count).toBeGreaterThanOrEqual(3);
    await expect(reconcileIndexedHistoryFile(child, "codex")).resolves.toBe("retry");
    expect(reads).toHaveBeenCalledTimes(count);
    await fsp.writeFile(parent, body.replace("x".repeat(70 * 1024), "y".repeat(70 * 1024)), "utf8");
    await expect(reconcileIndexedHistoryFile(child, "codex")).resolves.toBe("retry");
    expect(reads.mock.calls.length).toBeGreaterThan(count);
  });

  it.each([false, true])("大图片行跨块时只搜索新增片段，保留尾部标题，压缩=%s", async (compressed) => {
    let filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "large-image", cwd: "/workspace/project" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_image", image_url: `data:image/png;base64,${"a".repeat(4 * 1024 * 1024)}` }] } },
      { type: "event_msg", payload: { type: "thread_name_updated", thread_name: "长行之后的标题🙂" } },
    ]);
    const body = (await fsp.readFile(filePath, "utf8")).trimEnd();
    if (compressed) {
      await fsp.writeFile(`${filePath}.zst`, new Compressor().compress(Buffer.from(body)));
      await fsp.unlink(filePath); filePath += ".zst";
    } else await fsp.writeFile(filePath, body, "utf8");
    const lastIndexOf = String.prototype.lastIndexOf;
    let searchedCharacters = 0;
    vi.spyOn(String.prototype, "lastIndexOf").mockImplementation(function (this: string, search: string, position?: number) {
      if (search === "\n") searchedCharacters += this.length;
      return lastIndexOf.call(this, search, position);
    });
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    expect(getIndexedSummaries().find((item) => item.filePath === filePath)).toMatchObject({
      id: "large-image", title: "长行之后的标题🙂", dirKey: "/workspace/project",
    });
    expect(searchedCharacters).toBeLessThanOrEqual(body.length);
  });

  it.each([
    ["/", "/", false],
    ["/", "/", true],
    ["C:/workspace/client", "/mnt/c/workspace/client", false],
    ["C:/workspace/client", "/mnt/c/workspace/client", true],
  ])("合法工作目录 %s 保持归属 %s，压缩=%s", async (cwd, expected, compressed) => {
    let filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "valid-cwd", cwd } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "检查 C:\\tools\\shell.exe 的输出" }] } },
    ]);
    if (compressed) {
      const bytes = await fsp.readFile(filePath);
      await fsp.writeFile(`${filePath}.zst`, new Compressor().compress(bytes));
      await fsp.unlink(filePath);
      filePath += ".zst";
    }
    await startAndRefreshCodexFile(filePath);
    expect(getIndexedSummaries().find((item) => item.filePath === filePath)?.dirKey).toBe(expected);
  });

  it.each(["v20", "v22"])("从 %s 升级时仅清理旧缓存，重建正确归属并保留项目与收藏", async (version) => {
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "favorite-session", cwd: "/workspace/project" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "收藏请求" }] } },
    ]);
    const projects = JSON.stringify([{ id: "hidden-project", winPath: "C:\\workspace\\project" }]);
    const dirTree = JSON.stringify({ version: 1, rootOrder: ["hidden-project"], parentById: { child: "hidden-project" } });
    const favorites = JSON.stringify({ version: 1, items: [{ filePath, providerId: "codex", id: "old-index-id", addedAt: 1 }] });
    const stat = await fsp.stat(filePath);
    const key = filePath.replace(/\\/g, "/").toLowerCase();
    const oldIndex = { version, savedAt: 1, files: { [key]: {
      sig: { mtimeMs: stat.mtimeMs, size: stat.size },
      summary: { providerId: "codex", id: "favorite-session", filePath, dirKey: "/mnt/c/tools/shell.exe", codexHistoryResolved: true },
    } } };
    await Promise.all([
      fsp.writeFile(path.join(userDataDir, "projects.json"), projects, "utf8"),
      fsp.writeFile(path.join(userDataDir, "dir-tree.json"), dirTree, "utf8"),
      fsp.writeFile(path.join(userDataDir, "history.favorites.json"), favorites, "utf8"),
      fsp.writeFile(path.join(userDataDir, `history.index.${version}.json`), JSON.stringify(oldIndex), "utf8"),
      fsp.writeFile(path.join(userDataDir, `history.details.${version}.json`), "{}", "utf8"),
    ]);

    await startAndRefreshCodexFile(filePath);

    const remaining = await fsp.readdir(userDataDir);
    expect(remaining).not.toContain(`history.index.${version}.json`);
    expect(remaining).not.toContain(`history.details.${version}.json`);
    expect(await fsp.readFile(path.join(userDataDir, "projects.json"), "utf8")).toBe(projects);
    expect(await fsp.readFile(path.join(userDataDir, "dir-tree.json"), "utf8")).toBe(dirTree);
    expect(await fsp.readFile(path.join(userDataDir, "history.favorites.json"), "utf8")).toBe(favorites);
    const { createHistoryFavoriteMatcher, listHistoryFavorites } = await import("./historyFavorites");
    expect(getIndexedSummaries().filter(createHistoryFavoriteMatcher(listHistoryFavorites())))
      .toMatchObject([{ id: "favorite-session", dirKey: "/workspace/project" }]);
  });

  it.each(["v19", "v20"])("不再加载旧解析版本 %s 中由系统指令生成的 Claude 标题", async (version) => {
    await fsp.writeFile(path.join(userDataDir, `history.index.${version}.json`), JSON.stringify({
      version, savedAt: 1, files: {
        "old-claude-session": { sig: { mtimeMs: 1, size: 1 }, summary: {
          providerId: "claude", id: "old-claude-session", title: "Codebase and user instructions",
          filePath: "/workspace/sessions/claude.jsonl", date: 1, dirKey: "/workspace/project",
        } },
      },
    }), "utf8");
    await ensureHistoryIndexLoaded();
    expect(getIndexedSummaries()).toEqual([]);
  });

  it.each([false, true])("摘要跳过仅显示内容时保留元数据，线程名更新=%s", async (updateThreadName) => {
    const imageData = `data:image/png;base64,${"A".repeat(256 * 1024)}`;
    const marker = "summary-display-only";
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z", type: "session_meta",
        payload: {
          id: "session-index-summary-only",
          source: { subagent: { thread_spawn: { parent_thread_id: "session-index-parent", agent_role: "research", depth: 1 } } },
        },
      },
      { type: "state", shell: "pwsh", marker, value: imageData },
      {
        type: "response_item", payload: {
          type: "message", role: "user",
          content: [{ type: "input_text", text: "<environment_context>\n<cwd>/workspace/project</cwd>\n</environment_context>\n修复摘要索引" }],
        },
      },
      { type: "response_item", payload: { type: "function_call", arguments: { marker, value: imageData } } },
      { type: "response_item", payload: { type: "function_call_output", output: [{ type: "image", marker, image_url: imageData }] } },
      { type: "response_item", payload: { type: "reasoning", summary: [{ text: "只在详情展示的推理" }], encrypted_content: imageData } },
      { type: "custom_tool_call_output", marker, output: imageData },
      ...(updateThreadName ? [{ type: "event_msg", payload: { type: "thread_name_updated", thread_name: "更新后的摘要标题" } }] : []),
    ]);
    const stringify = vi.spyOn(JSON, "stringify");

    await startAndRefreshCodexFile(filePath);

    const key = filePath.replace(/\\/g, "/").toLowerCase();
    const details = (global as any).__indexer.details.files[key].details;
    const expectedTitle = updateThreadName ? "更新后的摘要标题" : "修复摘要索引";
    expect(getIndexedSummaries().find((item) => item.filePath === filePath)).toMatchObject({
      id: "session-index-summary-only", title: expectedTitle, preview: expectedTitle,
      rawDate: "2026-04-29T03:35:01.000Z", dirKey: "/workspace/project",
      resumeMode: "modern", resumeId: "session-index-summary-only", runtimeShell: "windows",
      codexRelationship: { kind: "subagent", parentThreadId: "session-index-parent", agentRole: "research", agentDepth: 1 },
    });
    expect(details.messages).toEqual([]);
    expect(details.cwd).toBe("/workspace/project");
    expect(details.skippedLines).toBe(0);
    expect(stringify.mock.calls.some(([value]) => (
      value?.marker === marker || (Array.isArray(value) && value.some((item) => item?.marker === marker))
    ))).toBe(false);
  });

  it("启动批量摘要恢复后立刻可按项目查询，并只发送一次列表刷新", async () => {
    const filePath = await createCodexSessionFile([{ type: "session_meta", payload: { id: "snapshot", cwd: "C:\\workspace\\project", source: "cli" } }]);
    const stat = await fsp.stat(filePath);
    vi.mocked(loadCodexStateSnapshot).mockResolvedValue([{
      sig: { mtimeMs: stat.mtimeMs, size: stat.size }, cwd: "C:\\workspace\\project",
      summary: { providerId: "codex", id: "snapshot", title: "已有摘要", preview: "已有请求", filePath, date: stat.mtimeMs, dirKey: "/mnt/c/workspace/project", codexRelationship: { kind: "main" } },
    }]);
    const send = vi.fn();
    await startHistoryIndexer(() => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, mainFrame: { send } } } as any));
    await vi.waitFor(() => expect(getIndexedSummaries().find((item) => item.id === "snapshot")?.title).toBe("已有摘要"));
    await vi.waitFor(() => expect(send.mock.calls.filter(([channel, payload]) => channel === "history:index:invalidate" && payload.reason === "codex-state-snapshot")).toHaveLength(1));
    expect(getIndexedCodexSessionRecords().find((item) => item.id === "snapshot")?.relationship.kind).toBe("main");
  });

  it("启动快照直接刷新已缓存旧会话，不必等待旧日期目录全量扫描", async () => {
    const { key, entry } = await createPersistedCodexSnapshotFixture();
    await ensureHistoryIndexLoaded();
    const oldList = getIndexedSummaries();
    expect(oldList[0].title).toBe("已解析摘要");
    const send = vi.fn();
    await startHistoryIndexer(() => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, mainFrame: { send } } } as any));
    await vi.waitFor(() => expect(getIndexedSummaries()[0]?.date).toBe(entry.summary.date));
    expect(getIndexedSummaries()).not.toBe(oldList);
    expect((global as any).__indexer.index.files[key].sig).toEqual(entry.sig);
    expect(getIndexedSummaries()[0]).toMatchObject({ title: "最新摘要", rawDate: entry.summary.rawDate, dirKey: "/workspace/project", codexHistoryResolved: true });
    expect(send.mock.calls.filter(([channel, payload]) => channel === "history:index:invalidate" && payload.reason === "codex-state-snapshot")).toHaveLength(1);
    await stopHistoryIndexer();
    const persisted = JSON.parse(await fsp.readFile(path.join(userDataDir, "history.index.v23.json"), "utf8"));
    expect(persisted.files[key].summary.date).toBe(entry.summary.date);
  });

  it.each([
    { mtimeDelta: 0, sizeDelta: 0 },
    { mtimeDelta: 1_000, sizeDelta: 0 },
    { mtimeDelta: 0, sizeDelta: 1 },
  ])("迟到快照保留签名为 %j 的完整或更新解析结果", async (deltas) => {
    const { key, cached } = await createPersistedCodexSnapshotFixture(deltas);
    await startHistoryIndexer(() => null);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect((global as any).__indexer.index.files[key]).toEqual(cached);
  });

  it("签名未变化但缓存尚未解析时，可信快照仍可补齐摘要", async () => {
    const { entry } = await createPersistedCodexSnapshotFixture({ mtimeDelta: 0, sizeDelta: 0, resolved: false });
    await startHistoryIndexer(() => null);
    await vi.waitFor(() => expect(getIndexedSummaries()[0]?.title).toBe(entry.summary.title));
    expect(getIndexedSummaries()[0]?.codexHistoryResolved).toBe(true);
  });

  it("停止后的迟到官方摘要不能回写新代次", async () => {
    let complete!: (entries: any[]) => void;
    vi.mocked(loadCodexStateSnapshot).mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
    await startHistoryIndexer(() => null);
    await stopHistoryIndexer();
    complete([{ summary: { providerId: "codex", id: "late", filePath: path.join(userDataDir, "late.jsonl"), dirKey: "/workspace/project" }, sig: { mtimeMs: 1, size: 1 }, cwd: "/workspace/project" }]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(getIndexedSummaries()).toEqual([]);
  });

  it("索引 Windows 的 new-chat 目录时保留完整项目归属", async () => {
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "windows-new-chat", cwd: "C:\\workspace\\daily\\new-chat" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "测试请求" }] } },
    ]);
    await startAndRefreshCodexFile(filePath);
    expect(getIndexedSummaries().find((item) => item.filePath === filePath)?.dirKey)
      .toBe("/mnt/c/workspace/daily/new-chat");
  });

  it("首次加载不复用旧版错误项目归属缓存", async () => {
    await fsp.writeFile(path.join(userDataDir, "history.index.v18.json"), JSON.stringify({
      version: "v18", savedAt: Date.now(), files: {
        stale: { sig: { mtimeMs: 1, size: 1 }, summary: { providerId: "codex", id: "stale", dirKey: "/mnt/c/workspace/dailyew-chat" } },
      },
    }), "utf8");
    await ensureHistoryIndexLoaded();
    expect(getIndexedSummaries()).toEqual([]);
  });

  it("索引和增量刷新选择当前回退版本，摘要使用继承的首条用户输入", async () => {
    const thread = "11111111-1111-4111-8111-111111111111";
    const revision = "22222222-2222-4222-8222-222222222222";
    const prefixRecords = [
      { ordinal: 0, type: "session_meta", payload: { id: thread, cwd: "/workspace/project", source: "cli" } },
      { ordinal: 1, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "继承的首条请求" }] } },
    ];
    const initialPath = await createCodexSessionFile(prefixRecords);
    const originalPath = path.join(path.dirname(initialPath), `rollout-2026-04-29T03-35-01-${thread}.jsonl`);
    await fsp.rename(initialPath, originalPath);
    const revisionPath = path.join(path.dirname(originalPath), `rollout-2026-04-29T03-36-01-${thread}_${revision}.jsonl`);
    const prefix = prefixRecords.map((record) => JSON.stringify(record)).join("\n") + "\n";
    await fsp.writeFile(revisionPath, JSON.stringify({
      ordinal: 2, type: "session_meta",
      payload: { id: thread, cwd: "/workspace/project", source: "cli", history_base: { thread_id: thread, end_ordinal_exclusive: 2, end_byte_offset: Buffer.byteLength(prefix) } },
    }) + "\n", "utf8");
    await startAndRefreshCodexFile(revisionPath);
    expect(getIndexedSummaries().filter((item) => item.id === thread)).toMatchObject([
      { filePath: revisionPath, preview: "继承的首条请求" },
    ]);
    await fsp.appendFile(originalPath, JSON.stringify({ type: "event_msg", payload: { type: "thread_name_updated", thread_name: "旧版本的更新" } }) + "\n", "utf8");
    requestHistoryFastRefresh({ providerId: "codex", filePath: originalPath });
    await vi.waitFor(() => expect(isCodexRelationIndexReady()).toBe(true), { timeout: 2_000 });
    expect(getIndexedSummaries().filter((item) => item.id === thread).map((item) => item.filePath)).toEqual([revisionPath]);
    expect(getIndexedCodexSessionRecords().filter((item) => item.id === thread)).toHaveLength(2);
  });

  it("仅在首轮索引完成后允许使用关系快照", async () => {
    expect(isCodexRelationIndexReady()).toBe(false);

    await startHistoryIndexer(() => null);
    expect(isCodexRelationIndexReady()).toBe(true);

    await stopHistoryIndexer();
    expect(isCodexRelationIndexReady()).toBe(false);
  });

  it("Codex 增量刷新完成前会暂时阻止使用旧关系快照", async () => {
    const filePath = await createCodexSessionFile([{
      type: "session_meta",
      payload: { id: "relation-refresh-session", cwd: "/workspace/project", source: "cli" },
    }]);
    await startHistoryIndexer(() => null);
    expect(isCodexRelationIndexReady()).toBe(true);

    requestHistoryFastRefresh({ providerId: "codex", filePath });
    expect(isCodexRelationIndexReady()).toBe(false);
    await vi.waitFor(() => expect(isCodexRelationIndexReady()).toBe(true), { timeout: 2_000 });
  });

  it("稳定扫描删除端口只返回候选并提交协调器确认的缺失项", async () => {
    const parentDir = path.join(os.tmpdir(), "codexflow-indexed-history");
    const filePath = path.join(parentDir, "session.jsonl");
    const key = filePath.replace(/\\/g, "/").toLowerCase();
    (global as any).__indexer.index = {
      version: "v23",
      files: {
        [key]: {
          sig: { mtimeMs: 1, size: 1 },
          summary: { providerId: "codex", id: "session", filePath },
        },
      },
      savedAt: 0,
    };
    (global as any).__indexer.details = {
      version: "v23",
      files: {
        [key]: { sig: { mtimeMs: 1, size: 1 }, details: { providerId: "codex", id: "session", filePath, messages: [] } },
      },
      savedAt: 0,
    };
    const candidates = listIndexedHistoryFilesForRemovalAfterSweep("codex", parentDir, new Set());
    expect(candidates).toEqual([filePath]);
    expect(commitIndexedHistoryFilesRemovedAfterSweep("codex", [], () => true)).toBe(0);
    expect((global as any).__indexer.index.files[key]).toBeTruthy();

    expect(commitIndexedHistoryFilesRemovedAfterSweep("codex", candidates, () => true)).toBe(1);
    expect((global as any).__indexer.index.files[key]).toBeUndefined();
    expect(listIndexedHistoryFilesForRemovalAfterSweep("codex", parentDir, new Set())).toEqual([]);
  });

  it("目录映射建立后纳入新增文件，常规扫描不重复枚举整个索引", async () => {
    const filePath = await createCodexSessionFile([{ type: "session_meta", payload: { id: "new-session", cwd: "/workspace/project" } }]);
    const parent = path.dirname(filePath);
    const index = (global as any).__indexer.index;
    const ownKeys = vi.fn(Reflect.ownKeys);
    index.files = new Proxy(index.files, { ownKeys });
    expect(listIndexedHistoryFilesForRemovalAfterSweep("codex", parent, new Set())).toEqual([]);
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    ownKeys.mockClear();
    expect(listIndexedHistoryFilesForRemovalAfterSweep("codex", parent, new Set())).toEqual([filePath]);
    expect(listIndexedHistoryFilesForRemovalAfterSweep("codex", path.dirname(parent), new Set())).toEqual([]);
    expect(ownKeys).not.toHaveBeenCalled();
    expect(listIndexedHistoryFilesForRemovalAfterSweep("codex", path.dirname(parent), new Set(), true)).toEqual([filePath]);
  });

  it.each([false, true])("格式切换扫掉旧路径后补发当前摘要，恢复原文=%s", async (restore) => {
    const plain = await createCodexSessionFile([{ type: "session_meta", payload: { id: "format-switch", cwd: "/workspace/project" } }]);
    const bytes = await fsp.readFile(plain);
    await fsp.writeFile(`${plain}.zst`, new Compressor().compress(bytes));
    const oldPath = restore ? `${plain}.zst` : plain;
    const newPath = restore ? plain : `${plain}.zst`;
    if (restore) await fsp.unlink(plain);
    const send = vi.fn();
    await startHistoryIndexer(() => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, mainFrame: { send } } } as any));
    expect(await reconcileIndexedHistoryFile(oldPath, "codex")).toBe("updated");
    if (restore) await fsp.writeFile(plain, bytes);
    await fsp.unlink(oldPath);
    expect(await reconcileIndexedHistoryFile(newPath, "codex")).toBe("updated");
    send.mockClear();
    expect(commitIndexedHistoryFilesRemovedAfterSweep("codex", [oldPath])).toBe(1);
    expect(getIndexedSummaries().find((item) => item.id === "format-switch")?.filePath).toBe(newPath);
    expect(send.mock.calls.some(([channel, payload]) => channel === "history:index:update" && payload.item.filePath === newPath)).toBe(true);
    expect(send.mock.calls.some(([channel]) => channel === "history:index:remove")).toBe(false);
  });

  it("首次列表请求可直接加载持久化摘要索引", async () => {
    const cachedFilePath = path.join(os.tmpdir(), "codexflow-cached-session.jsonl");
    const cacheKey = cachedFilePath.replace(/\\/g, "/").toLowerCase();
    await fsp.writeFile(path.join(userDataDir, "history.index.v23.json"), JSON.stringify({
      version: "v23",
      savedAt: Date.now(),
      files: {
        [cacheKey]: {
          sig: { mtimeMs: 2, size: 1 },
          summary: {
            providerId: "codex",
            id: "cached-session",
            title: "缓存会话",
            date: 2,
            filePath: cachedFilePath,
            dirKey: "/workspace/project",
          },
        },
      },
    }), "utf8");

    await ensureHistoryIndexLoaded();

    const first = getIndexedSummaries();
    const second = getIndexedSummaries();
    expect(first.map((item) => item.id)).toEqual(["cached-session"]);
    expect(second).toBe(first);
  });

  it("索引内容更新后会使摘要缓存失效", async () => {
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z",
        type: "session_meta",
        payload: { id: "summary-cache-session", cwd: "/workspace/project" },
      },
      {
        timestamp: "2026-04-29T03:35:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "初始摘要" }],
        },
      },
    ]);
    await startAndRefreshCodexFile(filePath);
    const first = getIndexedSummaries();

    await fsp.appendFile(filePath, `${JSON.stringify({
      timestamp: "2026-04-29T03:35:03.000Z",
      type: "event_msg",
      payload: { type: "thread_name_updated", thread_name: "更新后的摘要" },
    })}\n`, "utf8");
    requestHistoryFastRefresh({ providerId: "codex", filePath });

    await vi.waitFor(() => {
      expect(getIndexedSummaries().find((item) => item.filePath === filePath)?.title).toBe("更新后的摘要");
    }, { timeout: 2_000 });
    expect(getIndexedSummaries()).not.toBe(first);
  });

  it("关闭启动时更新也保留已索引的 WSL 会话", () => {
    const filePath = "\\\\wsl.localhost\\ExampleLinux\\home\\example\\.codex\\sessions\\rollout-example.jsonl";
    (global as any).__indexer.index.files[filePath] = {
      sig: { mtimeMs: 2, size: 1 },
      summary: { providerId: "codex", id: "wsl-cached", title: "WSL cached", date: 2, filePath, dirKey: "/workspace/example" },
    };
    expect(getIndexedSummaries()).toEqual([expect.objectContaining({ id: "wsl-cached", filePath })]);
  });

  it("启动一个 WSL 终端后刷新各引擎，退出后不再周期访问该目录", async () => {
    const wsl = await import("./wsl");
    const gemini = await import("./agentSessions/gemini/discovery");
    const antigravity = await import("./agentSessions/antigravity/discovery");
    const grok = await import("./agentSessions/grok/discovery");
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "started-wsl", cwd: "/workspace/example" } },
    ]);
    const root = path.resolve(path.dirname(filePath), "../../..");
    wslMockState.sessionRoots = [];
    await startHistoryIndexer(() => null);
    await vi.waitFor(() => expect(wsl.getSessionsRootCandidatesFastAsync).toHaveBeenLastCalledWith(false, expect.any(Function), false, undefined));
    vi.mocked(wsl.getSessionsRootCandidatesFastAsync).mockResolvedValueOnce([
      { path: root, exists: true, source: "wsl", kind: "unc", distro: "ExampleLinux" },
    ]);
    const isActive = vi.fn(() => true);
    await refreshStartedWslHistory("ExampleLinux", isActive);
    for (const discover of [
      wsl.getSessionsRootCandidatesFastAsync, getClaudeRootCandidatesFastAsync, gemini.getGeminiRootCandidatesFastAsync,
      antigravity.getAntigravityHistoryRootCandidatesAsync, grok.getGrokRootCandidatesFastAsync,
    ]) expect(discover).toHaveBeenLastCalledWith(false, undefined, "ExampleLinux", isActive);
    expect(getHistoryReconcileSnapshot().rootsByProvider.codex).toContain(root);
    isActive.mockReturnValue(false);
    expect(getHistoryReconcileSnapshot().rootsByProvider.codex).not.toContain(root);
    await vi.waitFor(() => expect(getIndexedSummaries()).toEqual([expect.objectContaining({ id: "started-wsl" })]));
  });

  it("WSL 终端先退出时不会把迟到的目录发现结果入队", async () => {
    const wsl = await import("./wsl");
    const reconciler = await import("./historyReconciler");
    const enqueue = vi.spyOn(reconciler, "requestHistoryFastRefresh");
    let publish!: () => void;
    const root = "//wsl.localhost/ExampleLinux/home/example/.codex/sessions";
    vi.mocked(wsl.getSessionsRootCandidatesFastAsync).mockImplementationOnce(() => new Promise((resolve) => {
      publish = () => resolve([{ path: root, exists: true, source: "wsl", kind: "unc", distro: "ExampleLinux" }]);
    }));
    const isActive = vi.fn(() => true);
    const refresh = refreshStartedWslHistory("ExampleLinux", isActive);
    await vi.waitFor(() => expect(publish).toBeTypeOf("function"));
    isActive.mockReturnValue(false);
    publish();
    await refresh;
    expect(enqueue).not.toHaveBeenCalledWith(expect.objectContaining({ sweepRoot: root }));
    expect(getHistoryReconcileSnapshot().rootsByProvider.codex).not.toContain(root);
    enqueue.mockRestore();
  });

  it("停止索引器前会完成异步缓存刷盘且不持久化消息正文", async () => {
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z",
        type: "session_meta",
        payload: {
          id: "session-index-persist",
          cwd: "/workspace/project",
        },
      },
      {
        timestamp: "2026-04-29T03:35:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "验证索引缓存异步刷盘" }],
        },
      },
    ]);

    await startAndRefreshCodexFile(filePath);
    await stopHistoryIndexer();

    const index = JSON.parse(await fsp.readFile(path.join(userDataDir, "history.index.v23.json"), "utf8"));
    const details = JSON.parse(await fsp.readFile(path.join(userDataDir, "history.details.v23.json"), "utf8"));
    const detailEntry = Object.values(details.files as Record<string, any>)
      .find((entry: any) => entry?.details?.filePath === filePath) as any;

    expect(Number.isFinite(index.savedAt)).toBe(true);
    expect(Number.isFinite(details.savedAt)).toBe(true);
    expect(detailEntry?.details?.messages).toEqual([]);
  });

  it("跨多个批次保存历史时保留中文和表情，且每批都移除消息和输入内容", async () => {
    const filePath = await createCodexSessionFile([{
      timestamp: "2026-04-29T03:35:01.000Z",
      type: "session_meta",
      payload: { id: "session-index-chunks", cwd: "/workspace/project" },
    }]);
    await startAndRefreshCodexFile(filePath);
    const state = (global as any).__indexer;
    const sig = { mtimeMs: 1, size: 100 };
    // 每 32 条都超过 32K 字符的写入门槛，再留一条验证最后一段。
    const entries = Array.from({ length: 65 }, (_, i) => ({ key: "记录📝" + i, title: "摘要📝".repeat(256) + i }));
    for (const { key, title } of entries) {
      state.index.files[key] = { sig, summary: { title } };
      state.details.files[key] = { sig, details: { title, messages: ["消息"], codexInput: "输入" } };
    }
    await stopHistoryIndexer();

    const index = JSON.parse(await fsp.readFile(path.join(userDataDir, "history.index.v23.json"), "utf8"));
    const details = JSON.parse(await fsp.readFile(path.join(userDataDir, "history.details.v23.json"), "utf8"));
    for (const { key, title } of entries) {
      expect(index.files[key]).toEqual({ sig, summary: { title } });
      expect(details.files[key]).toEqual({ sig, details: { title, messages: [] } });
    }
  });

  it("连续索引更新会延迟合并写盘，并在停止时强制刷完", async () => {
    const filePath = await createCodexSessionFile([{
      timestamp: "2026-04-29T03:35:01.000Z",
      type: "session_meta",
      payload: { id: "session-index-debounce", cwd: "/workspace/project" },
    }]);
    const writeFileSpy = vi.spyOn(fsp, "writeFile");

    await startAndRefreshCodexFile(filePath);
    writeFileSpy.mockClear();
    await new Promise((resolve) => setTimeout(resolve, 250));

    const cacheWritesBeforeStop = writeFileSpy.mock.calls.filter(([filePath]) => {
      const name = String(filePath || "");
      return /history\.(index|details)\.v23\.json/.test(name);
    });
    expect(cacheWritesBeforeStop).toHaveLength(0);

    await stopHistoryIndexer();
    const cacheWritesAfterStop = writeFileSpy.mock.calls.filter(([filePath]) => {
      const name = String(filePath || "");
      return /history\.(index|details)\.v23\.json/.test(name);
    });
    expect(cacheWritesAfterStop).toHaveLength(2);
  });

  it("会话中间被改写时，整份重写立即从头读取，只核对首尾发现不了的改写十分钟后纠正，反复重启也不推迟", async () => {
    const filePath = await createCodexSessionFile([]);
    /** 改写整份会话。前后都是重复内容，中间是终端和标题。 */
    const rewrite = (shell: string, title: string, rest = "") => fsp.writeFile(filePath, [
      { type: "session_meta", payload: { id: "rewrite" } },
      { type: "state", text: "x".repeat(64 * 1024) },
      { type: "state", shell },
      { type: "event_msg", payload: { type: "thread_name_updated", thread_name: title } },
      { type: "state", text: "x".repeat(1100 * 1024) },
    ].map((item) => JSON.stringify(item) + "\n").join("") + rest);
    /** 核对一次，返回结果、标题、终端和是否还要从头复核。 */
    const index = async () => {
      const result = await reconcileIndexedHistoryFile(filePath, "codex");
      const entry = Object.values<any>((global as any).__indexer.index.files)[0];
      return [result, entry.summary.title, entry.summary.runtimeShell, !!entry.resumedAt];
    };
    const now = Date.now();
    /** 把时钟拨到若干分钟前。只在过去走动，不给校对器留下未来的时间。 */
    const ago = (minutes: number) => vi.spyOn(Date, "now").mockReturnValue(now - minutes * 60_000);

    ago(60);
    await startHistoryIndexer(() => null);
    await rewrite("bash", "旧标题");
    expect(await index()).toEqual(["updated", "旧标题", "wsl", false]);
    await rewrite("powershell", "更长的标题");
    expect(await index()).toEqual(["updated", "更长的标题", "windows", false]);

    await rewrite("bash", "旧标题");
    await index();
    await rewrite("pwsh", "新标题", "{}\n");
    expect(await index()).toEqual(["updated", "旧标题", "wsl", true]);
    ago(51);
    expect(await index()).toEqual(["unchanged", "旧标题", "wsl", true]);
    ago(49);
    expect(await index()).toEqual(["updated", "新标题", "windows", false]);
    expect((await index())[0]).toBe("unchanged");

    // 反复重启，期限仍从第一次续读算起。到期后，刚启动的半分钟先不核对，之后立即纠正。
    await rewrite("bash", "旧标题", "{}\n{}\n");
    expect(await index()).toEqual(["updated", "新标题", "windows", true]);
    for (const start of [46, 43, 40, 38]) {
      await stopHistoryIndexer();
      (global as any).__indexer = { retries: new Map() };
      ago(start);
      await startHistoryIndexer(() => null);
      expect(await index()).toEqual(["unchanged", "新标题", "windows", true]);
      ago(start - 0.4);
      expect(await index()).toEqual(["unchanged", "新标题", "windows", true]);
    }
    ago(37.4);
    expect(await index()).toEqual(["updated", "旧标题", "wsl", false]);
  });

  it("到期核对后内容没变，只记下已核对，不清缓存，不通知界面、托盘和正文索引", async () => {
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "reviewed", cwd: "/workspace/project" } },
      { type: "message", role: "user", content: "到期核对" },
      { type: "state", text: "x".repeat(1200 * 1024) },
    ]);
    const now = Date.now();
    const ago = (minutes: number) => vi.spyOn(Date, "now").mockReturnValue(now - minutes * 60_000);
    const send = vi.fn(), bodyChanged = vi.fn(), historyChanged = vi.fn();
    const { historyChanged: previousListener } = sessionEvents;
    const entry = () => Object.values<any>((global as any).__indexer.index.files)[0];
    ago(60);
    await startHistoryIndexer(() => ({ isDestroyed: () => false, webContents: { isDestroyed: () => false, mainFrame: { send } } } as any));
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    await fsp.appendFile(filePath, "{}\n");
    expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    expect(entry().resumedAt).toBeTruthy();
    const summary = structuredClone(entry().summary);
    send.mockClear();
    setHistoryBodyIndexListener(bodyChanged);
    sessionEvents.historyChanged = historyChanged;
    cacheDetails(filePath, { messages: [{ role: "user", content: [{ type: "input_text", text: "到期核对" }] }] } as any);
    const list = getIndexedSummaries();
    const reads = vi.spyOn(CodexHistorySource.prototype, "chunks");
    try {
      ago(49);
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("unchanged");
      expect(reads).toHaveBeenCalled();
      expect(entry()).toMatchObject({ summary, resumedAt: undefined });
      expect(send).not.toHaveBeenCalled();
      expect(bodyChanged).not.toHaveBeenCalled();
      expect(historyChanged).not.toHaveBeenCalled();
      expect((global as any).__indexer.detailsCache.size).toBe(1);
      expect(getIndexedSummaries()).toBe(list);
      reads.mockClear();
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("unchanged");
      expect(reads).not.toHaveBeenCalled();
    } finally {
      setHistoryBodyIndexListener(undefined);
      sessionEvents.historyChanged = previousListener;
    }
  });

  it("到期从头核对时会话还在追加，只从头读一次，之后接着读，摘要与完整读取一致", async () => {
    const filePath = await createCodexSessionFile([
      { type: "session_meta", payload: { id: "growing" } },
      ...Array.from({ length: 1200 }, (_, i) => ({ type: "state", text: `${i} ${"x".repeat(1024)}` })),
    ]);
    /** 追加一行改名记录。 */
    const rename = (name: string) => fsp.appendFile(filePath, JSON.stringify({ type: "event_msg", payload: { type: "thread_name_updated", thread_name: name } }) + "\n");
    const chunks = CodexHistorySource.prototype.chunks;
    let growing = false, discarding = false;
    let start: number | undefined;
    vi.spyOn(CodexHistorySource.prototype, "chunks").mockImplementation(async function* (this: CodexHistorySource, options = {}) {
      start = options.start ?? start;
      let read = 0;
      for await (const chunk of chunks.call(this, options)) {
        yield chunk;
        read += chunk.length;
        // 读到一半又来了新内容。续读只读末尾，到不了这里。
        if (growing && read === 512 * 1024) await rename("读到一半");
      }
    });
    /** 索引一个文件，返回结果，以及正文是从头读还是接着读。 */
    const index = async (target = filePath) => {
      start = undefined;
      return [await reconcileIndexedHistoryFile(target, "codex", () => !discarding || start === undefined), start! > 1024 * 1024 ? "续读" : start];
    };
    /** 取一个文件的索引详情，不含路径和时间。 */
    const details = (target: string) => {
      const { filePath: _path, date, dirKey, codexHistoryDependencies, ...rest } = Object.values<any>((global as any).__indexer.details.files).find((item) => item.details.filePath === target).details;
      return rest;
    };
    const now = Date.now();
    const ago = (minutes: number) => vi.spyOn(Date, "now").mockReturnValue(now - minutes * 60_000);

    ago(60);
    await startHistoryIndexer(() => null);
    expect(await index()).toEqual(["updated", 0]);
    await rename("续读");
    expect(await index()).toEqual(["updated", "续读"]);

    growing = true;
    for (const [minutes, ...expected] of [[49, "retry", 0], [48, "updated", "续读"], [47, "updated", "续读"], [38.5, "updated", "续读"], [37.5, "retry", 0]] as const) {
      ago(minutes);
      await rename(`第 ${minutes} 分钟`);
      expect(await index(), String(minutes)).toEqual(expected);
    }
    // 新内容都是读的时候来的，之后没再变长，也接着读。
    expect(await index()).toEqual(["updated", "续读"]);
    growing = false;
    // 读完后文件没动过，只是这次的结果作废，重试也接着读。
    await rename("最后一次");
    discarding = true;
    expect(await index()).toEqual(["retry", "续读"]);
    discarding = false;
    expect(await index()).toEqual(["updated", "续读"]);
    const copy = path.join(path.dirname(filePath), "copy", path.basename(filePath));
    await fsp.mkdir(path.dirname(copy));
    await fsp.copyFile(filePath, copy);
    expect(await index(copy)).toEqual(["updated", 0]);
    expect(details(filePath)).toEqual(details(copy));
    expect(details(copy)).toMatchObject({ title: "最后一次" });
  });

  it("缓存写入或替换失败时保留旧文件，清理临时文件，并在稍后重试", async () => {
    const filePath = await createCodexSessionFile([{ type: "session_meta", payload: { id: "persist-retry", cwd: "/workspace/project" } }]);
    const files = ["index", "details"].map((name) => path.join(userDataDir, `history.${name}.v23.json`));
    /** 读取两份缓存的全文，并确认没有遗留临时文件。 */
    const read = async () => {
      expect((await fsp.readdir(userDataDir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
      return await Promise.all(files.map((file) => fsp.readFile(file, "utf8")));
    };
    /** 给会话改名并更新内存中的索引。 */
    const rename = async (name: string) => {
      await fsp.appendFile(filePath, JSON.stringify({ type: "event_msg", payload: { type: "thread_name_updated", thread_name: name } }) + "\n");
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
    };
    await rename("第一版");
    await stopHistoryIndexer();
    const saved = await read();
    expect(saved.every((body) => body.includes("第一版") && JSON.parse(body))).toBe(true);

    // 退出时一份写到一半失败，另一份替换失败，都不能破坏旧缓存或反复重试。
    await rename("第二版");
    const write = vi.spyOn(fsp, "writeFile").mockImplementationOnce(async (file) => {
      await fsp.appendFile(String(file), "{");
      throw new Error("磁盘已满");
    });
    const replace = vi.spyOn(fsp, "rename").mockRejectedValueOnce(new Error("文件被占用"));
    await stopHistoryIndexer();
    expect(write).toHaveBeenCalledTimes(2);
    expect(replace).toHaveBeenCalledTimes(1);
    expect(await read()).toEqual(saved);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      replace.mockClear().mockRejectedValueOnce(new Error("文件被占用")).mockRejectedValueOnce(new Error("文件被占用"));
      await rename("第三版");
      /** 推进时间，等到替换达到指定次数且写盘结束。磁盘读写仍使用真实时间。 */
      const flush = async (ms: number, count: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        while (replace.mock.calls.length < count || (global as any).__indexer.persistWriteState.running) await new Promise((resolve) => setImmediate(resolve));
      };
      await flush(2_000, 2);
      expect(await read()).toEqual(saved);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(replace).toHaveBeenCalledTimes(2);
      await flush(12_000, 4);
      expect((await read()).every((body) => body.includes("第三版") && JSON.parse(body))).toBe(true);

      // 失败后来了新变更，按平常的两秒写入，不等重试，写入的也是最新内容。
      replace.mockClear().mockRejectedValueOnce(new Error("文件被占用")).mockRejectedValueOnce(new Error("文件被占用"));
      await rename("第四版");
      await flush(2_000, 2);
      await rename("第五版");
      await flush(2_000, 4);
      expect((await read()).every((body) => body.includes("第五版") && JSON.parse(body))).toBe(true);

      // 写到一半来了新变更，旧写入随后失败，新变更仍按平常的两秒写入。
      let fail!: () => void;
      const failure = new Promise<never>((_, reject) => { fail = () => reject(new Error("文件被占用")); });
      replace.mockClear().mockReturnValueOnce(failure).mockReturnValueOnce(failure);
      await rename("第六版");
      await vi.advanceTimersByTimeAsync(2_000);
      while (replace.mock.calls.length < 2) await new Promise((resolve) => setImmediate(resolve));
      await rename("第七版");
      fail();
      await vi.waitFor(() => expect((global as any).__indexer.persistWriteState.running).toBe(false));
      await flush(2_000, 4);
      expect((await read()).every((body) => body.includes("第七版") && JSON.parse(body))).toBe(true);

      // 失败后每秒都有新变更，最长也只等平常的 15 秒，从第一次新变更算起。
      replace.mockClear().mockRejectedValueOnce(new Error("文件被占用")).mockRejectedValueOnce(new Error("文件被占用"));
      await rename("第八版");
      await flush(2_000, 2);
      for (let second = 0; second < 15; second++) {
        expect(replace).toHaveBeenCalledTimes(2);
        await rename(`第九版 ${second}`);
        await vi.advanceTimersByTimeAsync(1_000);
      }
      await flush(0, 4);
      expect((await read()).every((body) => body.includes("第九版 14") && JSON.parse(body))).toBe(true);
    } finally { vi.useRealTimers(); }

    // 索引已写入而详情没写成，重启后列表是新内容，核对文件时把详情补上。
    await rename("第十版");
    replace.mockImplementation(async (from, to) => {
      if (String(to) === files[1]) throw new Error("文件被占用");
      await fsp.copyFile(from, to);
      await fsp.rm(from);
    });
    await stopHistoryIndexer();
    replace.mockRestore();
    expect((await read()).map((body) => body.includes("第十版"))).toEqual([true, false]);
    (global as any).__indexer = { retries: new Map() };
    await startHistoryIndexer(() => null);
    expect(getIndexedSummaries()[0].title).toBe("第十版");
    await reconcileIndexedHistoryFile(filePath, "codex");
    await stopHistoryIndexer();
    expect((await read()).every((body) => body.includes("第十版") && JSON.parse(body))).toBe(true);
  });

  it("继承会话的详情从没写成盘，重启后父会话变了，预览仍会更新", async () => {
    const parentId = "11111111-1111-4111-8111-111111111111";
    const created = await createCodexSessionFile([
      { ordinal: 0, type: "session_meta", payload: { id: parentId, cwd: "/workspace/project" } },
      { ordinal: 1, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "旧的提问" }] } },
    ]);
    const parent = path.join(path.dirname(created), `rollout-2026-04-29T03-35-01-${parentId}.jsonl`);
    await fsp.rename(created, parent);
    const body = await fsp.readFile(parent, "utf8");
    const child = path.join(path.dirname(parent), "rollout-2026-04-29T03-36-01-22222222-2222-4222-8222-222222222222.jsonl");
    await fsp.writeFile(child, JSON.stringify({ type: "session_meta", payload: { id: "child", history_base: { thread_id: parentId, end_byte_offset: Buffer.byteLength(body), end_ordinal_exclusive: 2 } } }) + "\n", "utf8");
    const preview = () => getIndexedSummaries().find((item) => item.filePath === child)?.preview;
    expect(await reconcileIndexedHistoryFile(child, "codex")).toBe("updated");
    expect(preview()).toBe("旧的提问");
    const replace = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      if (String(to).includes("history.details")) throw new Error("文件被占用");
      await fsp.copyFile(from, to);
      await fsp.rm(from);
    });
    await stopHistoryIndexer();
    replace.mockRestore();
    expect((await fsp.readdir(userDataDir)).filter((name) => name.startsWith("history."))).toEqual(["history.index.v23.json"]);
    (global as any).__indexer = { retries: new Map() };
    await fsp.writeFile(parent, body.replace("旧的提问", "新的提问"), "utf8");
    await startHistoryIndexer(() => null);
    await reconcileIndexedHistoryFile(child, "codex");
    expect(preview()).toBe("新的提问");
    expect(await reconcileIndexedHistoryFile(child, "codex")).toBe("unchanged");
  });

  it("索引摘要优先使用 thread_name_updated 并跳过 Files mentioned 模板标题", async () => {
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z",
        type: "session_meta",
        payload: {
          id: "session-index-thread-name",
          cwd: "/workspace/project",
        },
      },
      {
        timestamp: "2026-04-29T03:35:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: [
                "# Files mentioned by the user:",
                "",
                "## workflows/alp-auto-current-ops.json",
                "",
                "## My request for Codex:",
                "工作流包 alp-auto-current-ops 节点的位置调整优化，重叠的地方调整间距",
              ].join("\n"),
            },
          ],
        },
      },
      {
        timestamp: "2026-04-29T03:35:08.000Z",
        type: "event_msg",
        payload: {
          type: "thread_name_updated",
          thread_id: "session-index-thread-name",
          thread_name: "优化 alp-auto-current-ops 节点布局",
        },
      },
    ]);

    await startAndRefreshCodexFile(filePath);
    const summaries = getIndexedSummaries().filter((item) => item.filePath === filePath);

    expect(summaries).toHaveLength(1);
    expect(summaries[0].title).toBe("优化 alp-auto-current-ops 节点布局");
    expect(summaries[0].preview).toBe("优化 alp-auto-current-ops 节点布局");
  });

  it("没有线程名时索引摘要从 Files mentioned 模板提取真实请求", async () => {
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z",
        type: "session_meta",
        payload: {
          id: "session-index-clean-request",
          cwd: "/workspace/project",
        },
      },
      {
        timestamp: "2026-04-29T03:35:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: [
                "# Files mentioned by the user:",
                "",
                "## workflows/alp-auto-current-ops.json",
                "",
                "## My request for Codex:",
                "工作流包 alp-auto-current-ops 节点的位置调整优化，重叠的地方调整间距",
              ].join("\n"),
            },
          ],
        },
      },
    ]);

    await startAndRefreshCodexFile(filePath);
    const summaries = getIndexedSummaries().filter((item) => item.filePath === filePath);

    expect(summaries).toHaveLength(1);
    expect(summaries[0].title).toBe("工作流包 alp-auto-current-ops 节点的位置调整优化，重叠的地方调整间距");
    expect(summaries[0].preview).toBe("工作流包 alp-auto-current-ops 节点的位置调整优化，重叠的地方调整间距");
    expect(summaries[0].preview || "").not.toContain("# Files mentioned by the user");
  });

  /** 生成一条 Codex 用户消息，每段文字各占一个内容项。 */
  const codexUserMessage = (...texts: string[]) => ({ type: "response_item", payload: { type: "message", role: "user", content: texts.map((text) => ({ type: "input_text", text })) } });
  /** 生成一条由其他会话写入的委派记录。 */
  const codexDelegation = (name: string, source: string, input: string) => ({ type: "response_item", payload: { type: "function_call_output", namespace: "codex_tui", name,
    output: `<codex_delegation>\n<source_thread_id>${source}</source_thread_id>\n<input>${input}</input>\n</codex_delegation>` } });
  const codexPlugins = "<recommended_plugins>\n自动推荐\n</recommended_plugins>";

  it.each([
    ["插件推荐与提问分开", [codexUserMessage(codexPlugins, "修复登录")], "修复登录", true],
    ["插件推荐与提问合并", [codexUserMessage(codexPlugins + "\n\n修复登录")], "修复登录", true],
    ["图片占位", [codexUserMessage("<image name=[Image #1]>", "</image>", "看这张图")], "看这张图", true],
    ["新建会话的委派任务", [codexDelegation("create_thread", "parent", "\n整理文档\n细节")], "整理文档", false],
    ["发给会话的委派任务", [codexDelegation("send_message_to_thread", "parent", "继续整理")], "继续整理", false],
    ["只有路径", [codexUserMessage("`docs/plan.md`")], "docs/plan.md", false],
    ["自己派出的任务", [codexDelegation("create_thread", "session", "派出的任务")], undefined, true],
    ["只有自动内容", [codexUserMessage(codexPlugins), codexUserMessage("<image name=[Image #1]>", "</image>")], undefined, true],
  ] as const)("Codex 预览来源：%s，后续提问和线程名仍优先", async (_name, records, preview, keepsFirst) => {
    const meta = { type: "session_meta", payload: { id: "session", cwd: "/workspace/project" } };
    const later = codexUserMessage("后续提问");
    for (const [lines, expected] of [
      [[meta, ...records], preview],
      [[meta, ...records, later], keepsFirst && preview ? preview : "后续提问"],
      [[meta, ...records, later, { type: "event_msg", payload: { type: "thread_name_updated", thread_name: "线程名" } }], "线程名"],
    ] as const) {
      const filePath = await createCodexSessionFile([...lines]);
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("updated");
      const summary = getIndexedSummaries().find((item) => item.filePath === filePath)!;
      expect(summary.preview).toBe(expected);
      expect(historySessionLabel(summary)).toBe(expected ?? "2026-04-29 03:35:01");
    }
  });

  it("旧 Codex 索引只重读预览异常的主会话，各一次，引擎标题保留", async () => {
    const meta = { type: "session_meta", payload: { id: "session", cwd: "/workspace/project" } };
    for (const [oldPreview, records, kind, preview, refreshed] of [
      ["<recommended_plugins>", [codexUserMessage(codexPlugins, "修复登录")], "main", "修复登录", true],
      ["<image name=[Image #1]>", [codexUserMessage("<image name=[Image #1]>", "看图")], undefined, "看图", true],
      [undefined, [codexDelegation("create_thread", "parent", "整理文档")], "main", "整理文档", true],
      [undefined, [], "main", undefined, true],
      [undefined, [codexDelegation("create_thread", "parent", "整理文档")], "subagent", undefined, false],
      ["正常预览", [codexUserMessage("修复登录")], "main", "正常预览", false],
    ] as const) {
      const filePath = await createCodexSessionFile([meta, ...records]);
      await reconcileIndexedHistoryFile(filePath, "codex");
      const { summary } = (global as any).__indexer.index.files[filePath.replace(/\\/g, "/").toLowerCase()];
      delete summary.codexPreviewRevision;
      Object.assign(summary, { preview: oldPreview, agentTitle: "引擎标题", codexRelationship: kind && { kind } });
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe(refreshed ? "updated" : "unchanged");
      expect(await reconcileIndexedHistoryFile(filePath, "codex")).toBe("unchanged");
      const current = (global as any).__indexer.index.files[filePath.replace(/\\/g, "/").toLowerCase()].summary;
      expect(current).toMatchObject({ preview, agentTitle: "引擎标题" });
      expect(historySessionLabel(current)).toBe("引擎标题");
    }
  });

  it("索引摘要会跳过 goal 内部上下文和前置路径行生成标题", async () => {
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z",
        type: "session_meta",
        payload: {
          id: "session-index-goal-context",
          cwd: "/workspace/project",
        },
      },
      {
        timestamp: "2026-04-29T03:35:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: [
                "<codex_internal_context source=\"goal\">",
                "内部目标上下文不应作为标题",
                "</codex_internal_context>",
                "src/features/history/detail.ts",
                "修复历史详情标题提取",
              ].join("\n"),
            },
          ],
        },
      },
    ]);

    await startAndRefreshCodexFile(filePath);
    const summaries = getIndexedSummaries().filter((item) => item.filePath === filePath);

    expect(summaries).toHaveLength(1);
    expect(summaries[0].title).toBe("修复历史详情标题提取");
    expect(summaries[0].preview).toBe("修复历史详情标题提取");
  });

  it("索引摘要会使用首条 goal objective 且忽略 turn_aborted", async () => {
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z",
        type: "session_meta",
        payload: {
          id: "session-index-goal-objective",
          cwd: "/workspace/project",
        },
      },
      {
        timestamp: "2026-04-29T03:35:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: [
                "<codex_internal_context source=\"goal\">",
                "Continue working toward the active thread goal.",
                "<objective>",
                "你作为调度者，最终目标是完整推进测试与验收工作",
                "`alp-auto-v3-lan-three-task-test.zh-CN.md`",
                "</objective>",
                "</codex_internal_context>",
              ].join("\n"),
            },
          ],
        },
      },
      {
        timestamp: "2026-04-29T03:35:03.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [
            {
              type: "input_text",
              text: [
                "<turn_aborted>",
                "The user interrupted the previous turn on purpose.",
                "</turn_aborted>",
              ].join("\n"),
            },
          ],
        },
      },
      {
        timestamp: "2026-04-29T03:35:04.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "预检我不是提醒你了吗，只执行一个任务就行" }],
        },
      },
    ]);

    await startAndRefreshCodexFile(filePath);
    const summaries = getIndexedSummaries().filter((item) => item.filePath === filePath);

    expect(summaries).toHaveLength(1);
    expect(summaries[0].title).toBe("你作为调度者，最终目标是完整推进测试与验收工作");
    expect(summaries[0].preview).toBe("你作为调度者，最终目标是完整推进测试与验收工作");
  });

  it("会从内存索引返回包含签名和父子关系的 Codex 会话快照", async () => {
    const filePath = await createCodexSessionFile([
      {
        timestamp: "2026-04-29T03:35:01.000Z",
        type: "session_meta",
        payload: {
          id: "session-index-subagent",
          cwd: "/workspace/project",
          source: {
            subagent: {
              thread_spawn: {
                parent_thread_id: "session-index-parent",
                agent_nickname: "researcher",
                agent_role: "research",
                depth: 1,
              },
            },
          },
        },
      },
    ]);

    await startAndRefreshCodexFile(filePath);
    const record = getIndexedCodexSessionRecords().find((item) => item.id === "session-index-subagent");

    expect(record).toMatchObject({
      id: "session-index-subagent",
      filePath,
      relationship: {
        kind: "subagent",
        parentThreadId: "session-index-parent",
        agentNickname: "researcher",
        agentRole: "research",
        agentDepth: 1,
      },
    });
    expect(record?.mtimeMs).toBeGreaterThan(0);
    expect(record?.size).toBeGreaterThan(0);
  });

  it("根目录发现迟迟不返回时初始化仍可用，stop 后迟到结果不能回写", async () => {
    const wsl = await import("./wsl");
    let resolveCandidates: ((value: Awaited<ReturnType<typeof wsl.getSessionsRootCandidatesFastAsync>>) => void) | null = null;
    vi.mocked(wsl.getSessionsRootCandidatesFastAsync).mockImplementationOnce(async () => {
      return await new Promise((resolve) => { resolveCandidates = resolve; });
    });

    await startHistoryIndexer(() => null);
    expect(isCodexRelationIndexReady()).toBe(true);
    await stopHistoryIndexer();
    const completeDiscovery = resolveCandidates as ((value: Awaited<ReturnType<typeof wsl.getSessionsRootCandidatesFastAsync>>) => void) | null;
    if (completeDiscovery) completeDiscovery([{
      path: path.join(os.tmpdir(), "late-history-root"),
      exists: true,
      source: "windows",
      kind: "local",
    }]);
    await Promise.resolve();
    await Promise.resolve();

    expect(isCodexRelationIndexReady()).toBe(false);
    expect(getLastIndexerRoots()).toEqual([]);
  });

  it("保留成功发现的目录，等失败的 WSL 探测重试后才确认覆盖", async () => {
    const wsl = await import("./wsl");
    const discovered = path.join(userDataDir, "available-history");
    const recovered = path.join(userDataDir, "recovered-history");
    const first = { path: discovered, exists: true, source: "windows", kind: "local" } as const;
    const second = { path: recovered, exists: true, source: "wsl", kind: "unc", distro: "TestDistro" } as const;
    vi.mocked(wsl.getSessionsRootCandidatesFastAsync)
      .mockImplementationOnce(async (_probe, reportFailure) => {
        reportFailure?.(new Error("模拟 WSL 探测超时"));
        return [first];
      })
      .mockResolvedValueOnce([first, second]);

    await startHistoryIndexer(() => null);
    await vi.waitFor(() => expect(getLastIndexerRoots()).toContain(discovered));
    expect(getLastIndexerRoots()).not.toContain(recovered);
    expect(isHistoryInitialSweepComplete()).toBe(false);
    await vi.waitFor(() => {
      expect(getLastIndexerRoots()).toContain(recovered);
      expect(isHistoryInitialSweepComplete()).toBe(true);
    }, { timeout: 4_000 });
  });
});
