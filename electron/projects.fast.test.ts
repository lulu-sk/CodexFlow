// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fsp } from "node:fs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Compressor } from "zstd-napi";

let userDataDir = "";
let sessionRoot = "";

vi.mock("electron", () => ({ app: { getPath: () => userDataDir } }));
vi.mock("./wsl", async (importOriginal) => ({
  ...await importOriginal<typeof import("./wsl")>(),
  getCodexRootsFastAsync: vi.fn(async () => ({ windowsSessions: sessionRoot, wsl: [] })),
}));
vi.mock("./agentSessions/claude/discovery", async (importOriginal) => ({
  ...await importOriginal<typeof import("./agentSessions/claude/discovery")>(),
  getClaudeRootCandidatesFastAsync: vi.fn(async () => []),
}));
vi.mock("./agentSessions/gemini/discovery", () => ({
  getGeminiRootCandidatesFastAsync: vi.fn(async () => []), discoverGeminiSessionFiles: vi.fn(),
}));
vi.mock("./agentSessions/grok/discovery", () => ({
  getGrokRootCandidatesFastAsync: vi.fn(async () => []), discoverGrokSessionFiles: vi.fn(),
}));
vi.mock("./log", () => ({ perfLogger: {
  /** 直接执行被测扫描步骤，避免写入性能日志。 */
  time: async (_label: string, task: () => Promise<unknown>) => await task(),
} }));
vi.mock("./debugConfig", () => ({ getDebugConfig: () => ({ projects: { debug: false } }) }));
vi.mock("./settings", () => ({ default: { getSettings: () => ({}) } }));
vi.mock("./codexStateSnapshot", () => ({ loadCodexStateSnapshot: vi.fn(async () => []) }));

import { addProjectByWinPath, listProjectsFromStore, removeProjectDirRecordById, scanProjectsAsync, updateProjectWorktreePostSetupById, type Project } from "./projects.fast";
import { getCodexRootsFastAsync } from "./wsl";
import { getClaudeRootCandidatesFastAsync } from "./agentSessions/claude/discovery";
import { getGeminiRootCandidatesFastAsync, discoverGeminiSessionFiles } from "./agentSessions/gemini/discovery";
import { deriveGeminiProjectHashCandidatesFromPath } from "./agentSessions/gemini/parser";
import { getGrokRootCandidatesFastAsync, discoverGrokSessionFiles } from "./agentSessions/grok/discovery";
import { loadCodexStateSnapshot } from "./codexStateSnapshot";

beforeEach(async () => {
  userDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-projects-test-"));
  sessionRoot = path.join(userDataDir, "sessions");
  await fsp.mkdir(sessionRoot);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fsp.rm(userDataDir, { recursive: true, force: true });
});

/** 在临时目录写入普通或压缩会话，供真实项目扫描使用。 */
async function createSession(records: unknown[], withConversation = true, compressed = false): Promise<void> {
  const dir = path.join(sessionRoot, "2026", "04", "29");
  await fsp.mkdir(dir, { recursive: true });
  const conversation = { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "测试请求" }] } };
  const bytes = Buffer.from([...records, ...(withConversation ? [conversation] : [])].map((record) => JSON.stringify(record)).join("\n") + "\n");
  await fsp.writeFile(path.join(dir, `rollout-test.jsonl${compressed ? ".zst" : ""}`), compressed ? new Compressor().compress(bytes) : bytes);
}

/** 创建实际存在的目录及缓存条目，模拟旧扫描和用户保留记录。 */
async function createStoredProject(name: string, fields: Partial<Project> = {}): Promise<Project> {
  const winPath = path.join(userDataDir, name);
  await fsp.mkdir(winPath);
  return { id: name, name, winPath, wslPath: "", hasDotCodex: false, createdAt: 1, hasBuiltInSessions: true, ...fields };
}

/** 将项目缓存写入测试数据目录，避免触碰真实用户数据。 */
async function writeStore(projects: Project[]): Promise<void> {
  await fsp.writeFile(path.join(userDataDir, "projects.json"), JSON.stringify(projects), "utf8");
}

describe("项目扫描与目录保留", () => {
  it("保存工作区设置后可以立即读到，旧窗口不能覆盖新设置", async () => {
    const project = await createStoredProject("repo");
    await writeStore([project]);
    const config = { command: "npm ci", applyAfterReset: false };
    expect(updateProjectWorktreePostSetupById(project.id, config, {}).ok).toBe(true);
    expect(updateProjectWorktreePostSetupById(project.id, {}, {})).toMatchObject({ ok: false, error: "setup_changed" });
    expect(listProjectsFromStore()[0].worktreePostSetup).toMatchObject(config);
    expect(updateProjectWorktreePostSetupById(project.id, {}, config).ok).toBe(true);
    expect(listProjectsFromStore()[0].worktreePostSetup).toBeUndefined();
  });

  it.each([false, true])("Codex 数据库快照和日志都不会用子代理目录创建项目，日志压缩=%s", async (compressed) => {
    const cwd = "C:\\workspace\\nested";
    vi.mocked(loadCodexStateSnapshot).mockResolvedValueOnce([{
      cwd, sig: { size: 1, mtimeMs: 1 },
      summary: { id: "agent", title: "任务", date: 1, filePath: path.join(sessionRoot, "agent.jsonl"), providerId: "codex",
        codexRelationship: { kind: "subagent", parentThreadId: "parent" } },
    }]);
    await createSession([{ type: "session_meta", payload: {
      cwd, id: "another", source: { subagent: { thread_spawn: { parent_thread_id: "parent" } } },
    } }], true, compressed);
    expect(await scanProjectsAsync()).toEqual([]);
    await createSession([{ type: "session_meta", payload: {
      cwd, id: "long", instructions: "<cwd>" + cwd + "</cwd>" + "x".repeat(150 * 1024),
      source: { subagent: { thread_spawn: { parent_thread_id: "parent" } } },
    } }], true, compressed);
    expect(await scanProjectsAsync()).toEqual([]);
    await createSession([{ type: "session_meta", payload: { cwd, id: "independent", forked_from_id: "parent" } }], true, compressed);
    expect(await scanProjectsAsync()).toMatchObject([{ winPath: cwd }]);
  });

  it.each(["gemini", "grok"])("%s 先发现子代理时仍由主会话确定项目", async (provider) => {
    const root = { path: userDataDir, exists: true, source: "windows" as const, kind: "local" as const };
    const cwd = "C:\\workspace\\example";
    const files = [];
    for (const id of ["child", "parent"]) {
      const child = id === "child";
      const dir = child ? cwd + "\\nested" : cwd;
      const file = provider === "gemini"
        ? path.join(userDataDir, "example", "chats", child ? "parent/child.jsonl" : "session-parent.jsonl")
        : path.join(userDataDir, "example", id, "summary.json");
      await fsp.mkdir(path.dirname(file), { recursive: true });
      const record = provider === "gemini"
        ? { sessionId: id, kind: child ? "subagent" : "main", directories: [dir], projectHash: deriveGeminiProjectHashCandidatesFromPath(dir)[0] }
        : { info: { id, cwd: dir }, session_kind: child ? "subagent" : "normal" };
      await fsp.writeFile(file, JSON.stringify(record) + "\n");
      files.push(file);
    }
    if (provider === "gemini") {
      vi.mocked(getGeminiRootCandidatesFastAsync).mockResolvedValueOnce([root]);
      vi.mocked(discoverGeminiSessionFiles).mockResolvedValueOnce(files);
    } else {
      vi.mocked(getGrokRootCandidatesFastAsync).mockResolvedValueOnce([root]);
      vi.mocked(discoverGrokSessionFiles).mockResolvedValueOnce(files);
    }
    expect(await scanProjectsAsync()).toMatchObject([{ winPath: cwd }]);
  });

  it.each([false, true])("Claude 子代理工作目录只在用户主动添加后保留，主动添加=%s", async (explicitlyAdded) => {
    const root = path.join(userDataDir, "claude");
    const project = path.join(root, "projects", "example");
    const agents = path.join(project, "parent", "subagents");
    await fsp.mkdir(agents, { recursive: true });
    const cwd = "C:\\workspace\\example";
    const child = { ...await createStoredProject("nested"), winPath: cwd + "\\nested", explicitlyAdded };
    await writeStore([child]);
    for (const [file, dir] of [[path.join(project, "parent.jsonl"), cwd], [path.join(agents, "agent-test.jsonl"), child.winPath]])
      await fsp.writeFile(file, JSON.stringify({ type: "user", cwd: dir, message: { role: "user", content: "任务" } }) + "\n");
    vi.mocked(getClaudeRootCandidatesFastAsync).mockResolvedValueOnce([{ path: root, exists: true, source: "windows", kind: "local" }]);

    await scanProjectsAsync();
    expect(listProjectsFromStore().map((item) => item.winPath)).toEqual(explicitlyAdded ? [cwd, child.winPath] : [cwd]);
    if (explicitlyAdded) expect(listProjectsFromStore()[1]).toMatchObject({ id: child.id, hasBuiltInSessions: false });
  });

  it.each([false, true])("旧项目有 worktree 后置设置时，扫描缺项仍保留记录，目录离线=%s", async (offline) => {
    const project = await createStoredProject("configured", { worktreePostSetup: { items: [], command: "npm ci", applyAfterReset: true } });
    await writeStore([project]);
    if (offline) await fsp.rm(project.winPath, { recursive: true });
    expect(await scanProjectsAsync()).toMatchObject([{ id: project.id, worktreePostSetup: project.worktreePostSetup }]);
    expect(listProjectsFromStore()[0].id).toBe(project.id);
  });

  it("主动添加的目录暂时不可访问时不移除项目编号", async () => {
    const project = await createStoredProject("offline", { explicitlyAdded: true });
    await writeStore([project]);
    await fsp.rm(project.winPath, { recursive: true });
    expect(await scanProjectsAsync()).toMatchObject([{ id: project.id, explicitlyAdded: true }]);
  });

  it("BOM 旧记录保留编号及 worktree 后置设置", async () => {
    const project = await createStoredProject("manual", { explicitlyAdded: true, worktreePostSetup: { items: [], command: "npm ci", applyAfterReset: true } });
    await fsp.writeFile(path.join(userDataDir, "projects.json"), `\uFEFF${JSON.stringify([project])}`, "utf8");
    expect((await scanProjectsAsync())[0]).toMatchObject({ id: project.id, worktreePostSetup: project.worktreePostSetup });
  });

  it("损坏与读取失败时阻止扫描及添加覆盖，替换失败保留旧文件", async () => {
    const fp = path.join(userDataDir, "projects.json");
    await fsp.writeFile(fp, "{broken", "utf8");
    await expect(scanProjectsAsync()).rejects.toThrow();
    expect(addProjectByWinPath(path.join(userDataDir, "new"))).toBeNull();
    expect(await fsp.readFile(fp, "utf8")).toBe("{broken");
    await writeStore([]);
    const read = vi.spyOn(fs, "readFileSync").mockImplementation(() => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
    await expect(scanProjectsAsync()).rejects.toThrow("denied");
    read.mockRestore();
    vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("rename failed"); });
    expect(addProjectByWinPath(path.join(userDataDir, "new"))).toBeNull();
    expect(await fsp.readFile(fp, "utf8")).toBe("[]");
  });
  it("重新扫描不依赖历史索引，并按目录保留项目编号与使用时间", async () => {
    const project = {
      id: "existing", name: "project", winPath: "C:\\workspace\\project", wslPath: "/mnt/c/workspace/project",
      hasDotCodex: false, hasBuiltInSessions: true, createdAt: 10, lastOpenedAt: 20,
    };
    await writeStore([project]);
    await createSession([{ type: "session_meta", payload: { id: "session", cwd: "c:/workspace/project" } }]);
    expect(await scanProjectsAsync()).toMatchObject([{ id: project.id, createdAt: 10, lastOpenedAt: 20 }]);
    expect(listProjectsFromStore()).toMatchObject([{ id: project.id }]);
  });

  it.each([false, true])("没有数据库快照时仍能从压缩历史发现项目，WSL 根=%s", async (wslRoot) => {
    const cwd = "C:\\workspace\\compressed-project";
    await createSession([{ type: "session_meta", payload: { id: "compressed", cwd } }], true, true);
    if (wslRoot) vi.mocked(getCodexRootsFastAsync).mockResolvedValueOnce({
      windowsCodex: userDataDir, windowsSessions: path.join(userDataDir, "missing-sessions"),
      wsl: [{ distro: "TestDistro", codexUNC: userDataDir, sessionsUNC: sessionRoot }],
    });
    expect((await scanProjectsAsync()).map((project) => project.winPath)).toEqual([cwd]);
  });

  it("普通和压缩表示内容不同时只从优先的普通表示发现项目", async () => {
    await createSession([{ type: "session_meta", payload: { id: "session", cwd: "C:\\workspace\\compressed-project" } }], true, true);
    const cwd = "C:\\workspace\\plain-project";
    await createSession([{ type: "session_meta", payload: { id: "session", cwd } }]);
    expect((await scanProjectsAsync()).map((project) => project.winPath)).toEqual([cwd]);
  });

  it("压缩历史的纯图片请求仍保留项目，自动注入上下文不会创建项目", async () => {
    const cwd = "C:\\workspace\\compressed-image";
    const header = { type: "session_meta", payload: { id: "image", cwd } };
    await createSession([header, {
      type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" }] },
    }], false, true);
    expect((await scanProjectsAsync()).map((project) => project.winPath)).toEqual([cwd]);
    await createSession([header, {
      type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>环境信息</environment_context>" }] },
    }], false, true);
    expect(await scanProjectsAsync()).toEqual([]);
  });

  it("只有会话头和自动注入上下文的项目不进入列表", async () => {
    const project = await createStoredProject("empty-auto");
    await writeStore([project]);
    await createSession([
      { type: "session_meta", payload: { id: "empty", cwd: project.winPath } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions\n<INSTRUCTIONS>规则</INSTRUCTIONS>" }] } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>环境信息</environment_context>" }] } },
    ], false);
    expect(await scanProjectsAsync()).toEqual([]);
    expect(listProjectsFromStore()).toEqual([]);
  });

  it("只有图片的真实用户请求仍保留项目", async () => {
    await createSession([
      { type: "session_meta", payload: { id: "image", cwd: "C:\\workspace\\image-project" } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" }] } },
    ], false);
    expect((await scanProjectsAsync()).map((project) => project.winPath)).toEqual(["C:\\workspace\\image-project"]);
  });

  it("元信息中的 new-chat 子目录不会截成没有会话的父目录", async () => {
    const parent = await createStoredProject("daily");
    const cwd = path.join(parent.winPath, "new-chat");
    await createSession([{ type: "session_meta", payload: { id: "session", cwd } }]);
    await writeStore([parent]);

    const projects = await scanProjectsAsync();
    expect(projects).toHaveLength(1);
    expect(projects[0].winPath).toBe(cwd);
    expect(projects[0].name).toBe("new-chat");
    expect(projects[0].hasBuiltInSessions).toBe(true);
    expect(listProjectsFromStore()).toEqual(projects);
  });

  it("旧版 JSON 文本中的 cwd 保留 new-chat 并按实际消息边界截断", async () => {
    const cwd = "C:\\workspace\\daily\\new-chat";
    await createSession([
      { id: "legacy", timestamp: "2026-04-29" },
      { type: "message", role: "user", content: [{ type: "input_text", text: `Current working directory: ${cwd}\n下一行` }] },
    ]);
    expect((await scanProjectsAsync()).map((project) => project.winPath)).toEqual([cwd]);
  });

  it.each([false, true])("没有会话的自动项目会被清理，其他会话存在=%s", async (withSession) => {
    const stale = await createStoredProject("stale");
    const manual = await createStoredProject("manual", { explicitlyAdded: true });
    const custom = await createStoredProject("custom", {
      hasBuiltInSessions: false, dirRecord: { kind: "custom_provider", providerId: "custom", recordedAt: 1 },
    });
    const legacyManual = await createStoredProject("legacy-manual", { hasBuiltInSessions: false });
    await writeStore([stale, manual, custom, legacyManual]);
    if (withSession) await createSession([{ type: "session_meta", payload: { id: "session", cwd: "C:\\workspace\\project" } }]);

    const projects = await scanProjectsAsync();
    expect(projects.some((project) => project.id === stale.id)).toBe(false);
    expect(projects.map((project) => project.id)).toEqual(expect.arrayContaining([manual.id, custom.id, legacyManual.id]));
    expect(projects.find((project) => project.id === manual.id)?.hasBuiltInSessions).toBe(false);
    expect(listProjectsFromStore()).toEqual(projects);
  });

  it("主动添加的空目录在扫描与重新读取后仍保留", async () => {
    const dir = path.join(userDataDir, "chosen");
    await fsp.mkdir(dir);
    const added = addProjectByWinPath(dir);
    expect(added?.explicitlyAdded).toBe(true);
    expect((await scanProjectsAsync()).map((project) => project.id)).toEqual([added!.id]);
    expect(listProjectsFromStore()[0].explicitlyAdded).toBe(true);
  });

  it("仅移除手动添加的父目录记录，保留磁盘目录和子项目的会话", async () => {
    const parent = await createStoredProject("parent", { explicitlyAdded: true, hasBuiltInSessions: false });
    const childPath = path.join(parent.winPath, "child");
    await fsp.mkdir(childPath);
    await writeStore([parent]);
    await createSession([{ type: "session_meta", payload: { id: "child-session", cwd: childPath } }]);
    const scanned = await scanProjectsAsync();
    const child = scanned.find((project) => project.winPath === childPath);
    expect(child?.hasBuiltInSessions).toBe(true);
    expect(removeProjectDirRecordById(child!.id).removed).toBe(false);
    expect(removeProjectDirRecordById(parent.id)).toMatchObject({ ok: true, removed: true });
    expect((await scanProjectsAsync()).map((project) => project.id)).toEqual([child!.id]);
    expect((await fsp.stat(parent.winPath)).isDirectory()).toBe(true);
    expect(addProjectByWinPath(parent.winPath)?.explicitlyAdded).toBe(true);
  });

  it("扫描发现手动目录有会话后，拒绝移除该条目", async () => {
    const project = await createStoredProject("new-history", { explicitlyAdded: true, hasBuiltInSessions: false });
    await writeStore([project]);
    await createSession([{ type: "session_meta", payload: { id: "new-session", cwd: project.winPath } }]);
    const scanning = scanProjectsAsync();
    expect(removeProjectDirRecordById(project.id).removed).toBe(false);
    await scanning;
    expect(removeProjectDirRecordById(project.id)).toMatchObject({
      ok: true, removed: false, project: { id: project.id, hasBuiltInSessions: true },
    });
  });

  it("兼容旧版手动添加和自定义引擎目录，并保护未确认会话状态的条目", async () => {
    const legacy = await createStoredProject("legacy", { hasBuiltInSessions: false });
    const custom = await createStoredProject("custom-removable", {
      hasBuiltInSessions: false, dirRecord: { kind: "custom_provider", providerId: "custom", recordedAt: 1 },
    });
    const unknown = await createStoredProject("unknown-history", { explicitlyAdded: true, hasBuiltInSessions: undefined });
    await writeStore([legacy, custom, unknown]);
    expect(removeProjectDirRecordById(legacy.id).removed).toBe(true);
    expect(removeProjectDirRecordById(custom.id).removed).toBe(true);
    expect(removeProjectDirRecordById(unknown.id).removed).toBe(false);
    expect(listProjectsFromStore().map((project) => project.id)).toEqual([unknown.id]);
  });

  it("主动选择已有自动项目后，即使历史被移除仍保留项目和设置", async () => {
    const project = await createStoredProject("chosen", {
      worktreePostSetup: { items: [{ relativePath: ".env", label: ".env" }], command: "", applyAfterReset: true },
    });
    await writeStore([project]);
    expect(addProjectByWinPath(project.winPath)?.id).toBe(project.id);
    const projects = await scanProjectsAsync();
    expect(projects).toHaveLength(1);
    expect(projects[0]).toMatchObject({ id: project.id, explicitlyAdded: true, hasBuiltInSessions: false, worktreePostSetup: project.worktreePostSetup });
  });

  it("目录不存在时仍保留真实会话推导的项目", async () => {
    const cwd = "C:\\workspace\\missing-project";
    await createSession([{ type: "session_meta", payload: { id: "session", cwd } }]);
    expect((await scanProjectsAsync()).map((project) => project.winPath)).toEqual([cwd]);
  });

  it("扫描期间主动添加目录不会被扫描的旧缓存覆盖", async () => {
    const dir = path.join(userDataDir, "chosen-during-scan");
    await fsp.mkdir(dir);
    let release!: () => void;
    vi.mocked(getCodexRootsFastAsync).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { windowsCodex: userDataDir, windowsSessions: sessionRoot, wsl: [] };
    });
    const scanning = scanProjectsAsync();
    const added = addProjectByWinPath(dir);
    release();
    expect((await scanning).map((project) => project.id)).toEqual([added!.id]);
    expect(listProjectsFromStore()[0].explicitlyAdded).toBe(true);
  });
});
