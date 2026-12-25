// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fsp } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { Compressor } from "zstd-napi";
import { openCodexHistorySource, openCodexFileStream, areCodexHistoryDependenciesCurrent } from "./codexHistoryStorage";
import { openCodexHistoryStream, parseCodexRolloutFileName, selectCurrentHistorySummaries } from "./codexRollout";
import { readHistoryFile, listHistory, listHistorySplit } from "./history";
import { readEmptyCodexHistory } from "./codexHistoryCleanup";
import { collectCodexSessionRecords, buildCodexRelationDeletePlan, findCodexExternalReferenceIds, verifyCodexRelationPlanFiles } from "./codexSessionRelations";
import { reconcileIndexedHistoryFile, getIndexedSummaries, getIndexedCodexSessionRecords, getIndexedRelationRecords, buildIndexedRelationDeletePlan, verifyIndexedRelationFiles, collectIndexedOrphanedAgents, isCodexRelationIndexReady, stopHistoryIndexer } from "./indexer";
import { __testing as reconcilerTesting, beginHistoryReconcilerInitialization, markHistoryReconcilerReady } from "./historyReconciler";
import { expandHistoryDeleteCandidates } from "./historyDelete";
import { deleteAntigravityConversation } from "./antigravity/deleteConversation";
import { resolveAntigravityAnchor } from "./agentSessions/antigravity/transcript";
import * as codexRelations from "./codexSessionRelations";
import { detachHistoryPath } from "./historyFastDelete";
import { isEmptyGrokSession } from "./agentSessions/grok/empty";
import { isEmptyGeminiSession } from "./agentSessions/gemini/empty";
import { isEmptyHistoryTarget } from "./historyEmptyCheck";
import { plainCodexHistoryPath } from "./codexHistoryStorage";
import * as historyStorage from "./codexHistoryStorage";
import { execInWslAsync } from "./wsl";
import { isWslSharePath } from "./wslAccessPolicy";

const state = vi.hoisted(() => ({ root: "", home: require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "codexflow-compressed-")) }));
vi.mock("electron", () => ({ app: { getPath: () => state.home } }));
vi.mock("./wsl", async (original) => ({
  ...await original<typeof import("./wsl")>(),
  getSessionsRootsFastAsync: vi.fn(async () => [state.root]),
  execInWslAsync: vi.fn(),
}));

const THREAD = "11111111-1111-4111-8111-111111111111";
const REVISION = "22222222-2222-4222-8222-222222222222";
const FORK = "33333333-3333-4333-8333-333333333333";
let directory = "";
const originalCwd = process.cwd();

/** 构造与真实会话相同的元数据头，测试数据不引用本地工作区。 */
function header(id = THREAD, extra: Record<string, unknown> = {}) {
  return { ordinal: 0, type: "session_meta", payload: { id, cwd: "/workspace/project", source: "cli", ...extra } };
}

/** 构造可被真实历史解析器识别的输入或输出。 */
function message(text: string, ordinal = 1, role = "user") {
  return { ordinal, type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } };
}

/** 生成 JSONL 原始字节，中文字节边界直接由真实编码计算。 */
function jsonl(records: unknown[]): Buffer { return Buffer.from(records.map((record) => JSON.stringify(record)).join("\n") + "\n"); }

/** 使用 libzstd 生成带校验和的压缩夹具。 */
function compress(bytes: Buffer): Buffer {
  const compressor = new Compressor();
  compressor.setParameters({ checksumFlag: true });
  return compressor.compress(bytes);
}

/** 在标准日期目录建立指定物理记录。 */
async function writeRollout(bytes: Buffer, id = THREAD, compressed = true, date = "2026-01-02T01-00-00"): Promise<string> {
  const filePath = path.join(directory, `rollout-${date}-${id}.jsonl${compressed ? ".zst" : ""}`);
  await fsp.writeFile(filePath, compressed ? compress(bytes) : bytes);
  return filePath;
}

/** 完整消费流，以验证 EOF、校验和及取消传播。 */
async function readStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part));
  return Buffer.concat(parts);
}

/** 执行主进程的真实批量删除函数，隔离窗口和状态库收尾，仅操作测试临时文件。 */
async function loadBatchDelete(overrides: Record<string, unknown> = {}) {
  const source = await fsp.readFile(path.join(originalCwd, "electron", "main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "trashHistoryFilesMany");
  if (!declaration) throw new Error("缺少批量历史删除入口");
  const context = {
    ...codexRelations, fsp, process, parseCodexRolloutFileName, plainCodexHistoryPath, expandHistoryDeleteCandidates, resolveAntigravityAnchor, deleteAntigravityConversation, detachHistoryPath,
    isEmptyHistoryTarget, getIndexedSummaries,
    getLastIndexerRootsByProvider: () => [path.join(state.home, ".grok", "sessions")],
    ensureHistoryIndexLoaded: async () => {}, isCodexRelationIndexReady,
    getIndexedCodexSessionRecords, collectCodexSessionRecords: async () => [], isWslSharePath,
    getHistoryDeleteQueueDirectory: () => path.join(state.home, "delete-queue"),
    removeFromIndexMany: vi.fn(), enqueueHistoryDeleteMetadataCleanup: vi.fn(),
    BrowserWindow: { getFocusedWindow: () => null }, enqueueHistoryDeleteCleanup: vi.fn(),
    cleanupCodexStateForDeletedPathsSafely: async () => {},
    ...overrides,
  };
  const compiled = ts.transpileModule(declaration.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), `${compiled}\nreturn trashHistoryFilesMany;`)(...Object.values(context)) as (paths: string[], scope?: "sessions" | "empty") => Promise<any>;
}

/** 执行真实关联删除处理器，复用批量删除入口，仅隔离窗口和状态库收尾。 */
async function loadRelationDelete() {
  const source = await fsp.readFile(path.join(originalCwd, "electron", "main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const registration = ast.statements.find((node) => ts.isExpressionStatement(node)
    && ts.isCallExpression(node.expression)
    && node.expression.expression.getText(ast) === "ipcMain.handle"
    && ts.isStringLiteral(node.expression.arguments[0])
    && node.expression.arguments[0].text === "history.deleteCodexRelation");
  if (!registration || !ts.isExpressionStatement(registration) || !ts.isCallExpression(registration.expression))
    throw new Error("缺少关联历史删除入口");
  const handler = registration.expression.arguments[1];
  const context = {
    ...codexRelations,
    ensureHistoryIndexLoaded: async () => {}, getIndexedRelationRecords, buildIndexedRelationDeletePlan, verifyIndexedRelationFiles, isHistoryInitialSweepComplete: () => true,
    buildCodexRelationTitleMap: () => new Map(), trashHistoryFilesMany: await loadBatchDelete(),
  };
  const compiled = ts.transpileModule(`const handler = ${handler.getText(ast)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(context), `${compiled}\nreturn handler;`)(...Object.values(context)) as (_event: unknown, args: { filePath: string; version: string; mode: "current" | "tree" }) => Promise<any>;
}

beforeEach(async () => {
  await reconcilerTesting.reset();
  state.root = path.join(state.home, "sessions");
  directory = path.join(state.root, "2026", "01", "02");
  await fsp.mkdir(directory, { recursive: true });
  process.chdir(state.home);
  (global as any).__historyCache = new Map();
  (global as any).__historySummaryCache = new Map();
  (global as any).__indexer = { index: { version: "v23", files: {}, savedAt: 0 }, details: { version: "v23", files: {}, savedAt: 0 }, codexRelationIndexState: { ready: true } };
});

afterEach(async () => {
  await reconcilerTesting.reset();
  await stopHistoryIndexer();
  process.chdir(originalCwd);
  await fsp.rm(state.home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("跨引擎会话关联删除", () => {
  it("确认清理前写入的 Grok、Gemini 和 Claude 对话会保留，仍为空的目录正常移走", async () => {
    const root = path.join(state.home, "custom", "sessions");
    const paths = [];
    for (const id of ["started", "empty"]) {
      const dir = path.join(root, "project", id);
      await fsp.mkdir(dir, { recursive: true });
      const file = path.join(dir, "summary.json");
      await fsp.writeFile(file, JSON.stringify({ info: { id }, num_messages: 0, num_chat_messages: 1, chat_format_version: 1, next_trace_turn: 0, session_summary: "" }));
      await fsp.writeFile(path.join(dir, "system_prompt.txt"), "启动");
      await fsp.writeFile(path.join(dir, "chat_history.jsonl"), jsonl([{ type: "system", content: "启动" }]));
      expect(await isEmptyGrokSession(dir)).toBe(true);
      paths.push(file);
    }
    const gemini = path.join(state.home, "session-example.jsonl");
    await fsp.writeFile(gemini, jsonl([{ sessionId: "example" }]));
    expect(await isEmptyGeminiSession(gemini)).toBe(true);
    const updates = path.join(path.dirname(paths[0]), "updates.jsonl");
    await fsp.writeFile(updates, jsonl([{ update: { sessionUpdate: "user_message_chunk", content: { text: "请求" } } }]));
    await fsp.appendFile(gemini, jsonl([{ id: "request", type: "user", content: "请求" }]));
    const claude = path.join(state.home, "example.ndjson");
    await fsp.writeFile(claude, jsonl([{ type: "user", message: { content: "请求" } }]));
    const indexed = [...paths.map((filePath) => ({ filePath, providerId: "grok" })),
      { filePath: gemini, providerId: "gemini" }, { filePath: claude, providerId: "claude" }];
    const remove = await loadBatchDelete({ getLastIndexerRootsByProvider: () => [root], getIndexedSummaries: () => indexed });
    expect((await remove([...paths, gemini, claude], "empty")).summary).toEqual({ ok: 1, notFound: 0, failed: 3 });
    expect(await fsp.readFile(claude, "utf8")).toContain("请求");
    expect(await fsp.readFile(updates, "utf8")).toContain("请求");
    expect(await fsp.readFile(gemini, "utf8")).toContain("请求");
    await expect(fsp.stat(path.dirname(paths[1]))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fsp.readdir(path.join(state.home, "delete-queue"))).toHaveLength(1);
  });

  it("Gemini 不把备份、身份不符或非代理记录加入清理与整树删除", async () => {
    const root = path.join(state.home, "project", "chats");
    const parent = path.join(root, "session-parent.jsonl");
    const projectHash = "a".repeat(64);
    await fsp.mkdir(root, { recursive: true });
    await fsp.writeFile(parent, jsonl([{ sessionId: "parent", projectHash, kind: "main" }]));
    await reconcileIndexedHistoryFile(parent, "gemini");
    for (const folder of ["backup", "parent"]) {
      const file = path.join(root, folder, "notes.jsonl");
      await fsp.mkdir(path.dirname(file), { recursive: true });
      for (const record of [{ event: "notes" }, { sessionId: "notes", kind: "main", projectHash },
        { sessionId: "another", kind: "subagent", projectHash }]) {
        await fsp.writeFile(file, jsonl([record]));
        expect(await reconcileIndexedHistoryFile(file, "gemini")).toBe("filtered");
      }
    }
    expect(await collectIndexedOrphanedAgents()).toEqual([]);
    const plan = await buildIndexedRelationDeletePlan(parent, getIndexedRelationRecords(parent), new Map());
    expect(plan.items.map((item) => item.filePath)).toEqual([parent]);
  });

  it("Grok 在目录创建后补写或更新代理元数据也会刷新关联", async () => {
    const root = path.join(state.home, ".grok", "sessions", "project");
    const parent = path.join(root, "parent", "summary.json");
    const task = path.join(root, "parent", "subagents", "task");
    await fsp.mkdir(task, { recursive: true });
    for (const id of ["parent", "child"]) {
      const file = path.join(root, id, "summary.json");
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, jsonl([{ info: { id }, session_kind: id === "child" ? "subagent" : "normal" }]));
      await reconcileIndexedHistoryFile(file, "grok");
    }
    const meta = path.join(task, "meta.json");
    await fsp.writeFile(meta, jsonl([{ parent_session_id: "parent", subagent_id: "task", child_session_id: "child" }]));
    expect(await reconcileIndexedHistoryFile(parent, "grok")).toBe("updated");
    const plan = await buildIndexedRelationDeletePlan(parent, getIndexedRelationRecords(parent), new Map());
    expect(plan.items.map((item) => item.id)).toEqual(["grok:parent", "grok:child"]);
    expect(await verifyIndexedRelationFiles(plan, plan.items)).toBe(true);
    await fsp.unlink(meta);
    expect(await verifyIndexedRelationFiles(plan, plan.items)).toBe(false);
    expect(await reconcileIndexedHistoryFile(parent, "grok")).toBe("updated");
    expect(getIndexedSummaries().find((item) => item.id === "grok:child")?.codexRelationship?.parentThreadId).toBeUndefined();
  });

  it("孤立代理的删除版本覆盖 Antigravity 附件，即便记录文件本身没有变化", async () => {
    const root = path.join(state.home, "antigravity-cli");
    const file = path.join(root, "brain", "child", ".system_generated", "logs", "transcript_full.jsonl");
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.mkdir(path.join(root, "conversations"), { recursive: true });
    await fsp.writeFile(file, jsonl([{ type: "USER_INPUT", step_index: 1, content: "任务", parent_conversation_id: "gone" }]));
    await reconcileIndexedHistoryFile(file, "antigravity");
    const [before] = await collectIndexedOrphanedAgents();
    expect(before.auxiliaryVersion).toBeTruthy();
    await fsp.writeFile(path.join(root, "brain", "child", "result.txt"), "刚完成");
    const [after] = await collectIndexedOrphanedAgents();
    expect(after.auxiliaryVersion).not.toBe(before.auxiliaryVersion);
  });

  it("孤立清理复核磁盘上的父文件，不删除父会话刚刚恢复或内容已改变的代理", async () => {
    const agent = path.join(state.home, "project", "parent", "subagents", "agent-task.jsonl");
    const parent = path.join(state.home, "project", "parent.jsonl");
    await fsp.mkdir(path.dirname(agent), { recursive: true });
    await fsp.writeFile(agent, jsonl([{ type: "assistant", sessionId: "parent", message: { role: "assistant", content: "结果" } }]));
    await reconcileIndexedHistoryFile(agent, "claude");
    expect(getIndexedSummaries()[0]?.resumeId).toBeUndefined();
    expect((await collectIndexedOrphanedAgents()).map((item) => item.filePath)).toEqual([agent]);
    await fsp.writeFile(parent, "");
    expect(await collectIndexedOrphanedAgents()).toEqual([]);
    await fsp.unlink(parent);
    await fsp.appendFile(agent, "\n");
    expect(await collectIndexedOrphanedAgents()).toEqual([]);
  });

  it.each(["claude", "gemini", "grok", "antigravity"] as const)("%s 从子会话确认整树，文件变更中止且不影响无关会话", async (provider) => {
    /** 以各引擎真实目录规范创建隔离的主会话、代理和无关文件。 */
    const write = async (id: string, child = false) => {
      const root = state.home;
      let file: string;
      let content: Buffer;
      if (provider === "claude") {
        file = path.join(root, "project", child ? "parent/subagents/agent-child.jsonl" : id + ".jsonl");
        content = jsonl([{ type: "user", sessionId: child ? "parent" : id, message: { role: "user", content: id } }]);
      } else if (provider === "gemini") {
        file = path.join(root, "project", "chats", child ? "parent/child.jsonl" : "session-" + id + ".jsonl");
        content = jsonl([{ sessionId: id, kind: child ? "subagent" : "main", projectHash: "a".repeat(64), startTime: "2026-01-01T00:00:00Z" }, { id: "first", type: "user", content: id }]);
      } else if (provider === "grok") {
        file = path.join(root, ".grok", "sessions", "project", id, "summary.json");
        content = jsonl([{ info: { id }, generated_title: id, session_kind: child ? "subagent" : "normal" }]);
        if (id === "parent") {
          const sub = path.join(path.dirname(file), "subagents", "task");
          await fsp.mkdir(sub, { recursive: true });
          await fsp.writeFile(path.join(sub, "meta.json"), JSON.stringify({ parent_session_id: id, subagent_id: "task", child_session_id: "child" }));
        }
      } else {
        file = path.join(root, ".gemini", "antigravity-cli", "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
        content = jsonl([{ step_index: 1, type: "USER_INPUT", content: id, parent_conversation_id: child ? "parent" : undefined }]);
      }
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, content);
      if (provider === "grok") await fsp.writeFile(path.join(path.dirname(file), "updates.jsonl"), "");
      expect(await reconcileIndexedHistoryFile(file, provider)).toBe("updated");
      return file;
    };
    const parent = await write("parent");
    const child = await write("child", true);
    const other = await write("other");
    const plan = await buildIndexedRelationDeletePlan(child, getIndexedRelationRecords(child), new Map());
    expect(plan.items.map((item) => item.filePath)).toEqual([parent, child]);
    const remove = await loadRelationDelete();
    const args = { filePath: child, version: plan.version!, mode: "tree" as const };
    if (provider === "antigravity") {
      const data = path.join(state.home, ".gemini", "antigravity-cli");
      for (const extra of [path.join(data, "conversations", "child.db"), path.join(data, "brain", "parent", "artifacts", "new.txt")]) {
        await fsp.mkdir(path.dirname(extra), { recursive: true });
        await fsp.writeFile(extra, "新增内容");
        expect(await remove(null, args)).toMatchObject({ ok: false, code: "stale_plan" });
        await Promise.all([parent, child, extra].map((file) => fsp.access(file)));
        await fsp.unlink(extra);
      }
    }
    const changed = provider === "grok" ? path.join(path.dirname(child), "updates.jsonl") : child;
    await fsp.appendFile(changed, "\n");
    expect(await remove(null, args)).toMatchObject({ ok: false, code: "stale_plan" });
    await fsp.access(parent);
    await reconcileIndexedHistoryFile(child, provider);
    const refreshed = await buildIndexedRelationDeletePlan(child, getIndexedRelationRecords(child), new Map());
    expect(await remove(null, { ...args, version: refreshed.version! })).toMatchObject({ ok: true, summary: { ok: 2, failed: 0 } });
    for (const file of [parent, child]) await expect(fsp.access(file)).rejects.toMatchObject({ code: "ENOENT" });
    await fsp.access(other);
  });
});

describe("Codex 压缩历史完整链路", () => {
  it.each(["current", "tree"] as const)("后台扫描仍有积压时，%s 删除可完成且保留范围外会话", async (mode) => {
    const root = await writeRollout(jsonl([header(), message("待删除的父会话")]));
    const child = await writeRollout(jsonl([header(FORK, {
      source: { subagent: { thread_spawn: { parent_thread_id: THREAD, depth: 1 } } },
    })]), FORK);
    const unrelated = await writeRollout(jsonl([header(REVISION), message("必须保留的无关会话")]), REVISION);
    await reconcileIndexedHistoryFile(root, "codex");
    await reconcileIndexedHistoryFile(child, "codex");
    await reconcileIndexedHistoryFile(unrelated, "codex");
    const plan = buildCodexRelationDeletePlan(root, getIndexedCodexSessionRecords(), new Map());
    const finishes: Array<() => void> = [];
    reconcilerTesting.setIndexPort({
      getSnapshot: () => ({
        ready: true, files: [],
        rootsByProvider: { codex: [state.root], claude: [], gemini: [], antigravity: [], grok: [] },
        existingRootsByProvider: { codex: [state.root], claude: [], gemini: [], antigravity: [], grok: [] },
      }),
      normalizeFileAnchor: (_provider, filePath) => filePath,
      shouldIndexFile: () => true,
      listSweepRemovalCandidates: () => [],
      reconcileFile: async () => await new Promise<"unchanged">((resolve) => { finishes.push(() => resolve("unchanged")); }),
    });
    reconcilerTesting.setFileSystemPort({
      stat: async () => ({ mtimeMs: 1, ctimeMs: 1, size: 1, isDirectory: () => true } as any),
      opendir: async () => {
        let index = 0;
        return {
          read: async () => index < 32 ? { name: `queued-${index++}.jsonl`, isFile: () => true, isDirectory: () => false } as any : null,
          close: async () => {},
        };
      },
    });
    const generation = await beginHistoryReconcilerInitialization();
    markHistoryReconcilerReady(generation);
    try {
      await vi.waitFor(() => {
        expect(reconcilerTesting.snapshot().pendingFiles).toBeGreaterThan(0);
        expect(reconcilerTesting.snapshot().activeFileTasks).toBeGreaterThan(0);
      });
      const remove = await loadRelationDelete();
      const result = await remove(null, { filePath: root, version: plan.version!, mode });
      expect(result).toMatchObject({ ok: true, summary: { ok: mode === "tree" ? 2 : 1, failed: 0 } });
      await expect(fsp.stat(root)).rejects.toMatchObject({ code: "ENOENT" });
      if (mode === "tree")
        await expect(fsp.stat(child)).rejects.toMatchObject({ code: "ENOENT" });
      else
        expect((await fsp.stat(child)).isFile()).toBe(true);
      expect((await fsp.stat(unrelated)).isFile()).toBe(true);
    } finally {
      await reconcilerTesting.reset();
      for (const finish of finishes) finish();
    }
  });

  it("空会话清理只删除确认版本的两种表示，保留有对话的旧版本", async () => {
    const oldBytes = jsonl([header(), message("必须保留的完整对话")]);
    const old = await writeRollout(oldBytes, THREAD, false);
    const emptyBytes = jsonl([header()]);
    const current = await writeRollout(emptyBytes, `${THREAD}_${REVISION}`, true, "2026-01-02T02-00-00");
    await reconcileIndexedHistoryFile(old, "codex");
    await reconcileIndexedHistoryFile(current, "codex");
    await fsp.writeFile(plainCodexHistoryPath(current), emptyBytes);
    expect(await readEmptyCodexHistory(current)).not.toBeNull();
    expect(await readEmptyCodexHistory(old)).toBeNull();
    const remove = await loadBatchDelete();
    const result = await remove([current]);
    expect(result.summary).toEqual({ ok: 1, notFound: 0, failed: 0 });
    expect(await fsp.readFile(old)).toEqual(oldBytes);
    await expect(fsp.stat(current)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fsp.stat(plainCodexHistoryPath(current))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("按会话批量删除包含同一会话的回退版本，不连带未勾选的会话", async () => {
    const old = await writeRollout(jsonl([header(), message("第一版")]), THREAD, false);
    const current = await writeRollout(jsonl([header(), message("当前版本")]), `${THREAD}_${REVISION}`, true, "2026-01-02T02-00-00");
    const other = await writeRollout(jsonl([header(FORK), message("未选中")]), FORK);
    for (const file of [old, current, other]) await reconcileIndexedHistoryFile(file, "codex");
    const remove = await loadBatchDelete();
    const result = await remove([current], "sessions");
    expect(result.summary).toEqual({ ok: 2, notFound: 0, failed: 0 });
    for (const file of [old, current]) await expect(fsp.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fsp.stat(other)).isFile()).toBe(true);
  });

  it("保留版本仍依赖待删物理记录时阻止批量删除", async () => {
    const prefix = jsonl([header(), message("仍被引用的前缀")]);
    const original = await writeRollout(prefix, THREAD, false);
    const current = await writeRollout(jsonl([header(THREAD, {
      history_base: { thread_id: THREAD, end_ordinal_exclusive: 2, end_byte_offset: prefix.length },
    })]), `${THREAD}_${REVISION}`, true, "2026-01-02T02-00-00");
    await reconcileIndexedHistoryFile(original, "codex");
    await reconcileIndexedHistoryFile(current, "codex");
    const remove = await loadBatchDelete();
    expect(await remove([original])).toMatchObject({ ok: false, code: "external_references" });
    expect(await fsp.readFile(original)).toEqual(prefix);
    expect((await fsp.stat(current)).isFile()).toBe(true);
    expect((await remove([original, current])).summary).toEqual({ ok: 2, notFound: 0, failed: 0 });
    await expect(fsp.stat(original)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fsp.stat(current)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("普通和压缩格式的详情完全一致，旧路径可以直接读取压缩记录", async () => {
    const bytes = jsonl([header(), message("中文🙂请求"), message("可以搜索到的回答", 2, "assistant")]);
    const compressed = await writeRollout(bytes);
    const first = await readHistoryFile(compressed.slice(0, -4), { maxLines: 0, chunkSize: 1 });
    expect(first.complete).toBe(true);
    expect(first.id).toBe(THREAD);
    expect(JSON.stringify(first.messages)).toContain("可以搜索到的回答");
    await fsp.writeFile(compressed.slice(0, -4), bytes);
    const plain = await readHistoryFile(compressed, { maxLines: 0 });
    expect(plain.messages).toEqual(first.messages);
    expect(areCodexHistoryDependenciesCurrent(first.codexHistoryDependencies)).toBe(false);
  });

  it("同一物理记录双格式并存优先原文，回退版本仍按创建顺序选择", async () => {
    const compressed = await writeRollout(jsonl([header(), message("旧压缩内容")]));
    const plain = compressed.slice(0, -4);
    await fsp.writeFile(plain, jsonl([header(), message("新的普通内容")]));
    const parsed = await readHistoryFile(compressed, { maxLines: 0 });
    expect(JSON.stringify(parsed.messages)).toContain("新的普通内容");
    expect(parseCodexRolloutFileName(compressed)?.rolloutId).toBe(THREAD);
    const summaries = selectCurrentHistorySummaries([
      { id: THREAD, filePath: compressed, date: 200 }, { id: THREAD, filePath: plain, date: 100 },
    ]);
    expect(summaries[0].filePath).toBe(plain);
    const revision = await writeRollout(jsonl([header()]), `${THREAD}_${REVISION}`, true, "2026-01-02T02-00-00");
    expect(selectCurrentHistorySummaries([...summaries, { id: THREAD, filePath: revision, date: 1 }])[0].filePath).toBe(revision);
  });

  it("列表、项目过滤和后台索引都能发现压缩记录，损坏记录不提交成功索引", async () => {
    const compressed = await writeRollout(jsonl([header(), message("压缩历史的项目请求")]));
    expect((await listHistory({ winPath: "/workspace/project" })).map((item) => item.id)).toEqual([THREAD]);
    expect((await listHistorySplit({ winPath: "/workspace/project" })).belongs.map((item) => item.id)).toEqual([THREAD]);
    expect(await reconcileIndexedHistoryFile(compressed, "codex")).toBe("updated");
    expect(getIndexedSummaries()[0].preview).toContain("项目请求");
    const bad = await writeRollout(jsonl([header(FORK), message("x".repeat(200_000))]), FORK);
    const corrupt = await fsp.readFile(bad);
    corrupt[corrupt.length - 1] ^= 1;
    await fsp.writeFile(bad, corrupt);
    expect(await reconcileIndexedHistoryFile(bad, "codex")).toBe("retry");
    expect(getIndexedSummaries().some((item) => item.id === FORK)).toBe(false);
  });

  it("旧日期发生压缩和恢复时，即使最新日期未变化，持久化列表也会更新实际路径", async () => {
    const bytes = jsonl([header(), message("旧日期请求")]);
    const plain = await writeRollout(bytes, THREAD, false);
    await writeRollout(jsonl([header(FORK), message("新日期请求")]), FORK, false, "2026-01-03T01-00-00");
    expect(await listHistory({ winPath: "/workspace/project" })).toHaveLength(2);
    await fsp.writeFile(`${plain}.zst`, compress(bytes));
    await fsp.unlink(plain);
    expect((await listHistory({ winPath: "/workspace/project" })).find((item) => item.id === THREAD)?.filePath).toBe(`${plain}.zst`);
    await fsp.writeFile(plain, bytes);
    await fsp.unlink(`${plain}.zst`);
    expect((await listHistory({ winPath: "/workspace/project" })).find((item) => item.id === THREAD)?.filePath).toBe(plain);
  });

  it.each(["list", "split"])("%s 的摘要缓存随实际格式切换，双格式内容不同时也不串用", async (mode) => {
    const compressed = await writeRollout(jsonl([header(), message("压缩版本的请求")]));
    const plain = compressed.slice(0, -4);
    await fsp.writeFile(plain, jsonl([header(), message("普通版本的请求")]));
    /** 通过同一列表入口触发两轮扫描，保留内层摘要缓存。 */
    const list = async () => mode === "list"
      ? listHistory({ winPath: "/workspace/project" })
      : (await listHistorySplit({ winPath: "/workspace/project" })).belongs;
    expect((await list())[0].preview).toContain("普通版本");
    await fsp.unlink(plain);
    expect((await list())[0].preview).toContain("压缩版本");
  });

  it("混合格式的多层分叉按原文字节拼接，父文件变化会使详情缓存失效", async () => {
    const prefix = jsonl([header(), message("保留中文🙂前缀")]);
    const original = await writeRollout(Buffer.concat([prefix, jsonl([message("不能继承的尾部", 2)])]));
    const base = { thread_id: THREAD, end_ordinal_exclusive: 2, end_byte_offset: prefix.length };
    const revisionPrefix = jsonl([header(THREAD, { history_base: base }), message("修改消息", 2)]);
    const revision = await writeRollout(Buffer.concat([revisionPrefix, jsonl([message("分叉之后", 3)])]), `${THREAD}_${REVISION}`, false, "2026-01-02T02-00-00");
    const fork = await writeRollout(jsonl([header(FORK, { history_base: { thread_id: REVISION, end_ordinal_exclusive: 3, end_byte_offset: revisionPrefix.length } }), message("分叉新消息", 3)]), FORK);
    const parsed = await readHistoryFile(fork, { maxLines: 0 });
    const text = JSON.stringify(parsed.messages);
    expect(text).toContain("保留中文🙂前缀");
    expect(text).toContain("修改消息");
    expect(text).toContain("分叉新消息");
    expect(text).not.toContain("不能继承的尾部");
    expect(text).not.toContain("分叉之后");
    await fsp.unlink(original);
    await expect(readHistoryFile(fork, { maxLines: 0 })).rejects.toThrow("缺失");
    expect(revision).toContain(REVISION);
  });

  it("压缩前缀不足引用边界时明确失败，不按压缩体积误判正常大前缀", async () => {
    await writeRollout(jsonl([header(), message("短前缀")]));
    const fork = await writeRollout(jsonl([header(FORK, { history_base: { thread_id: THREAD, end_ordinal_exclusive: 9, end_byte_offset: 100_000 } })]), FORK);
    await expect(readStream(await openCodexHistoryStream(fork, 64))).rejects.toThrow("截断");
  });

  it("拒绝校验和损坏、尾部截断和取消；失败后修复文件可重新读取", async () => {
    const bytes = jsonl([header(), message("有效内容".repeat(50_000))]);
    const filePath = await writeRollout(bytes);
    const original = await fsp.readFile(filePath);
    const corrupt = Buffer.from(original);
    corrupt[corrupt.length - 1] ^= 1;
    await fsp.writeFile(filePath, corrupt);
    await expect(readHistoryFile(filePath, { maxLines: 0 })).rejects.toThrow();
    await fsp.writeFile(filePath, original.subarray(0, original.length - 2));
    await expect(readHistoryFile(filePath, { maxLines: 0 })).rejects.toThrow();
    await fsp.writeFile(filePath, original);
    const controller = new AbortController();
    const stream = await openCodexFileStream(filePath, { signal: controller.signal });
    controller.abort();
    await expect(readStream(stream)).rejects.toThrow();
    expect((await readHistoryFile(filePath, { maxLines: 0 })).complete).toBe(true);
  });

  it("支持串联压缩帧，排队取消后解码名额仍可复用", async () => {
    const bytes = jsonl([header(), message("跨帧中文🙂")]);
    const filePath = await writeRollout(bytes);
    const split = bytes.indexOf(10) + 1;
    await fsp.writeFile(filePath, Buffer.concat([compress(bytes.subarray(0, split)), compress(bytes.subarray(split))]));
    expect(await readStream(await openCodexFileStream(filePath))).toEqual(bytes);
    const sources = await Promise.all([0, 1, 2].map(() => openCodexHistorySource(filePath)));
    const first = sources[0].chunks(), second = sources[1].chunks();
    try {
      await Promise.all([first.next(), second.next()]);
      const controller = new AbortController();
      const third = sources[2].chunks({ signal: controller.signal });
      const pending = third.next();
      controller.abort();
      await expect(pending).rejects.toThrow();
    } finally {
      await Promise.all([first.return(undefined), second.return(undefined)]);
      await Promise.all(sources.map((source) => source.close()));
    }
    expect(await readStream(await openCodexFileStream(filePath))).toEqual(bytes);
  });

  it("已打开的压缩来源在路径被恢复并移除后仍能读取原快照", async () => {
    const bytes = jsonl([header(), message("稳定快照")]);
    const compressed = await writeRollout(bytes);
    const source = await openCodexHistorySource(compressed);
    try {
      await fsp.writeFile(compressed.slice(0, -4), jsonl([header(), message("恢复后的新版本")]));
      await fsp.unlink(compressed);
      const parts: Buffer[] = [];
      for await (const chunk of source.chunks()) parts.push(chunk);
      expect(Buffer.concat(parts)).toEqual(bytes);
    } finally { await source.close(); }
  });

  it.each(["file", "logical"])("销毁排队中的 %s 流无需等待其它解码器释放", async (mode) => {
    const filePath = await writeRollout(jsonl([header(), message("排队取消")]));
    const sources = await Promise.all([0, 1].map(() => openCodexHistorySource(filePath)));
    const readers = sources.map((source) => source.chunks());
    let stream: Awaited<ReturnType<typeof openCodexFileStream>> | undefined;
    let closed: Promise<void> | undefined;
    try {
      stream = mode === "file" ? await openCodexFileStream(filePath) : await openCodexHistoryStream(filePath, 64);
      await Promise.all(readers.map((reader) => reader.next()));
      closed = new Promise<void>((resolve) => stream!.once("close", resolve));
      stream.resume();
      await new Promise<void>((resolve) => setImmediate(resolve));
      stream.destroy();
      expect(await Promise.race([closed.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250))])).toBe(true);
    } finally {
      stream?.destroy();
      await Promise.all(readers.map((reader) => reader.return(undefined)));
      await Promise.all(sources.map((source) => source.close()));
      await closed;
    }
  });

  it("Codex 纯图片和同名的压缩与未压缩记录不能误判为空", async () => {
    const file = await writeRollout(jsonl([header(), { type: "response_item", payload: { type: "message", role: "user",
      content: [{ type: "input_image", image_url: "data:image/png;base64,aGk=" }] } }]));
    expect(await readEmptyCodexHistory(file)).toBeNull();
    for (const payload of [
      { type: "message", role: "user", content: [{ type: "input_image", image_url: "https://example.com/photo.png" }] },
      { type: "function_call", name: "sample" }, { type: "unknown" },
    ]) {
      await fsp.writeFile(file, compress(jsonl([header(), { type: "response_item", payload }])));
      expect(await readEmptyCodexHistory(file)).toBeNull();
    }
    await fsp.writeFile(plainCodexHistoryPath(file), jsonl([header()]));
    expect(await isEmptyHistoryTarget(file, "codex")).toBe(false);
    expect(await isEmptyHistoryTarget(plainCodexHistoryPath(file), "codex")).toBe(false);
  });

  it("可确认的小空会话允许清理，高压缩率大文件、截断读取和坏文件都不能判空", async () => {
    const empty = await writeRollout(jsonl([header()]));
    expect(await readEmptyCodexHistory(empty)).not.toBeNull();
    const large = jsonl([header(), ...Array.from({ length: 80_000 }, () => ({ type: "event_msg", payload: { type: "token_count" } })), message("位于最后的有效回答", 80_001, "assistant")]);
    await fsp.writeFile(empty, compress(large));
    expect((await fsp.stat(empty)).size).toBeLessThan(256 * 1024);
    expect(await readEmptyCodexHistory(empty)).toBeNull();
    await expect(openCodexHistoryStream(empty, 64 * 1024, { maxBytes: 256 * 1024, rejectOversizedSource: true }))
      .rejects.toThrow("上限");
    await expect(readHistoryFile(empty, { maxLines: 0, maxBytes: 256 * 1024 })).rejects.toThrow("上限");
    const padding = Buffer.alloc(8 + 300 * 1024);
    padding.writeUInt32LE(0x184d2a50);
    padding.writeUInt32LE(padding.length - 8, 4);
    await fsp.writeFile(empty, Buffer.concat([padding, compress(jsonl([header()]))]));
    expect(await readEmptyCodexHistory(empty)).not.toBeNull();
    await fsp.writeFile(empty, compress(jsonl([header(), { type: "event_msg" }, message("回答", 2, "assistant")])));
    expect((await readHistoryFile(empty, { maxLines: 1 })).complete).toBe(false);
    expect(await readEmptyCodexHistory(empty)).toBeNull();
    await fsp.writeFile(empty, Buffer.from("invalid zstd"));
    expect(await readEmptyCodexHistory(empty)).toBeNull();
    await fsp.writeFile(empty, Buffer.alloc(0));
    expect(await readEmptyCodexHistory(empty)).toBeNull();
  });

  it("关系扫描保留压缩父会话，删除保护识别压缩前缀引用，格式切换使旧删除计划失效", async () => {
    const parentBytes = jsonl([header(), message("父会话")]);
    const parent = await writeRollout(parentBytes);
    const fork = await writeRollout(jsonl([header(FORK, { history_base: { thread_id: THREAD, end_ordinal_exclusive: 2, end_byte_offset: parentBytes.length } })]), FORK);
    const records = await collectCodexSessionRecords();
    expect(records.map((record) => record.id).sort()).toEqual([THREAD, FORK].sort());
    const items = records.filter((record) => record.id === THREAD);
    expect(findCodexExternalReferenceIds(items, records)).toEqual([FORK]);
    const plan = buildCodexRelationDeletePlan(parent, records, new Map());
    expect(buildCodexRelationDeletePlan(parent.slice(0, -4), records, new Map()).version).toBe(plan.version);
    expect((await verifyCodexRelationPlanFiles(plan, plan.items.filter((item) => item.id === THREAD))).ok).toBe(true);
    expect(expandHistoryDeleteCandidates([parent], [])).toEqual([parent.slice(0, -4), parent]);
    await fsp.writeFile(parent.slice(0, -4), parentBytes);
    await fsp.unlink(parent);
    expect((await verifyCodexRelationPlanFiles(plan, plan.items.filter((item) => item.id === THREAD))).ok).toBe(false);
    await fsp.writeFile(fork, Buffer.from("invalid zstd"));
    await expect(collectCodexSessionRecords()).rejects.toThrow("扫描不完整");
  });

  it("删除保护补充未进列表索引的归档压缩分叉", async () => {
    const bytes = jsonl([header(), message("归档分叉依赖的父记录")]);
    const parent = await writeRollout(bytes);
    await reconcileIndexedHistoryFile(parent, "codex");
    const archived = path.join(state.home, "archived_sessions");
    await fsp.mkdir(archived);
    await fsp.writeFile(path.join(archived, `rollout-2026-01-02T03-00-00-${FORK}.jsonl.zst`), compress(jsonl([
      header(FORK, { history_base: { thread_id: THREAD, end_ordinal_exclusive: 2, end_byte_offset: bytes.length } }),
    ])));
    const indexed = getIndexedCodexSessionRecords();
    const items = indexed.filter((item) => item.id === THREAD);
    expect(findCodexExternalReferenceIds(items, indexed)).toEqual([]);
    const archiveRecords = await collectCodexSessionRecords("archived");
    expect(archiveRecords.map((item) => item.id)).toEqual([FORK]);
    expect(findCodexExternalReferenceIds(items, [...indexed, ...archiveRecords])).toEqual([FORK]);
  });

  it("显式删除 WSL 父会话时拒绝未索引的活跃派生引用及不完整扫描", async () => {
    const bytes = jsonl([header(), message("保留派生会话的原始历史")]);
    const parent = await writeRollout(bytes);
    await reconcileIndexedHistoryFile(parent, "codex");
    const wslRoot = "//wsl.localhost/ExampleLinux/home/example/.codex/sessions/2026/01/02";
    const wslParent = `${wslRoot}/${path.basename(parent)}`;
    const indexed = getIndexedCodexSessionRecords().map((record) => ({ ...record, filePath: wslParent }));
    const fork = await writeRollout(jsonl([header(FORK, {
      history_base: { thread_id: THREAD, end_ordinal_exclusive: 2, end_byte_offset: bytes.length },
    })]), FORK);
    expect(indexed.map(({ id }) => id)).toEqual([THREAD]);
    expect(await fsp.stat(fork)).toBeDefined();
    const wslHome = "//wsl.localhost/ExampleLinux/home/example/.codex";
    vi.mocked(execInWslAsync).mockResolvedValueOnce(wslHome);
    /** 只把假发行版的磁盘调用转给当前用例的临时目录。 */
    const localPath = (value: string) => {
      const key = String(value).replace(/\\/g, "/");
      return key.startsWith(wslHome) ? path.join(state.home, key.slice(wslHome.length)) : value;
    };
    const stat = fsp.stat.bind(fsp);
    const readdir = fsp.readdir.bind(fsp);
    const open = historyStorage.openCodexHistorySource;
    const restore = [
      vi.spyOn(fsp, "stat").mockImplementation((file, ...options) => Reflect.apply(stat, fsp, [localPath(String(file)), ...options])),
      vi.spyOn(fsp, "readdir").mockImplementation((file, ...options) => Reflect.apply(readdir, fsp, [localPath(String(file)), ...options])),
      vi.spyOn(historyStorage, "openCodexHistorySource").mockImplementation(async (file) => {
        const source = await open(localPath(file));
        return Object.defineProperty(source, "filePath", { value: file });
      }),
    ];
    const collectWslCodexDeletionRecords = vi.fn(codexRelations.collectWslCodexDeletionRecords);
    const detachHistoryPath = vi.fn();
    const remove = await loadBatchDelete({
      getIndexedCodexSessionRecords: () => indexed, collectWslCodexDeletionRecords, detachHistoryPath,
    });
    try {
      expect(await remove([wslParent])).toMatchObject({ ok: false, code: "external_references" });
      expect(collectWslCodexDeletionRecords).toHaveBeenCalledWith([wslParent]);
      expect(execInWslAsync).toHaveBeenCalledWith("ExampleLinux", expect.any(String));
      vi.mocked(execInWslAsync).mockResolvedValueOnce(null);
      expect(await remove([wslParent])).toMatchObject({ ok: false, code: "reference_scan_incomplete" });
      expect(detachHistoryPath).not.toHaveBeenCalled();
    } finally {
      for (const mock of restore) mock.mockRestore();
    }
  });
});
