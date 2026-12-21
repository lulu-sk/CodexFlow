import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const historyReconcilerMocks = vi.hoisted(() => ({
  requestHistoryFastRefresh: vi.fn(),
}));

vi.mock("../agentSessions/antigravity/discovery", () => ({
  getAntigravityRootCandidatesFastAsync: vi.fn(),
}));

vi.mock("../agentSessions/antigravity/parser", () => ({
  parseAntigravitySessionFile: vi.fn(),
}));

vi.mock("../historyReconciler", () => historyReconcilerMocks);

/**
 * 创建临时目录，供 Antigravity 通知 hook 配置测试使用。
 */
function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 加载 Antigravity 通知模块，并注入测试根目录。
 */
async function loadAntigravityNotificationsModule(rootPath: string): Promise<typeof import("./notifications")> {
  vi.resetModules();
  const discovery = await import("../agentSessions/antigravity/discovery");
  vi.mocked(discovery.getAntigravityRootCandidatesFastAsync).mockResolvedValue([
    { path: path.join(rootPath, "conversations"), exists: true, source: "windows", kind: "local" },
  ]);
  return await import("./notifications");
}

describe("electron/antigravity/notifications", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    historyReconcilerMocks.requestHistoryFastRefresh.mockReset();
    try { vi.restoreAllMocks(); } catch {}
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (!dir) continue;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });

  it("ensureAllAntigravityNotifications：写入 Antigravity Stop hook 和通知脚本", async () => {
    const geminiRoot = createTempDir("antigravity 测试' ");
    tempDirs.push(geminiRoot);
    const root = path.join(geminiRoot, "antigravity-cli");
    fs.mkdirSync(path.join(root, "conversations"), { recursive: true });

    const mod = await loadAntigravityNotificationsModule(root);
    await mod.ensureAllAntigravityNotifications();

    const scriptPath = path.join(root, "hooks", "codexflow_stop_notify.js");
    const script = fs.readFileSync(scriptPath, "utf8");
    expect(script).toContain("ANTIGRAVITY_CODEXFLOW_TAB_ID");
    expect(script).toContain("codexflow_after_agent_notify.jsonl");
    expect(script).toContain("JSON.stringify({ decision: \"\" })");
    expect(script).not.toContain("suppressOutput");

    const hooksJsonPath = path.join(geminiRoot, "config", "hooks.json");
    const hooksJson = JSON.parse(fs.readFileSync(hooksJsonPath, "utf8"));
    const stopHook = hooksJson["codexflow-notify"]?.Stop?.[0];
    expect(hooksJson["codexflow-notify"]?.enabled).toBe(true);
    expect(stopHook?.type).toBe("command");
    const launcher = path.join(root, "hooks", "codexflow_stop_notify.ps1");
    if (process.platform === "win32") {
      expect(stopHook.command).toMatch(/^powershell\.exe .* -File \.\.\/antigravity-cli\/hooks\/codexflow_stop_notify\.ps1$/);
      const script = fs.readFileSync(launcher, "utf8");
      expect(script.startsWith("\uFEFF")).toBe(true);
      expect(script).toContain(process.execPath.replace(/'/g, "''"));
    } else {
      expect(stopHook.command).toBe("node ../antigravity-cli/hooks/codexflow_stop_notify.js");
      expect(fs.existsSync(launcher)).toBe(false);
    }
    expect(stopHook?.command).not.toContain("\"");
    expect(stopHook?.timeout).toBe(8);
    expect(hooksJson["codexflow-notify"].PreInvocation).toEqual([stopHook]);

    const [exe, ...args] = stopHook.command.split(" ");
    const result = spawnSync(exe, args, {
      cwd: path.dirname(hooksJsonPath),
      input: JSON.stringify({ hookEventName: "Stop", conversationId: "sample", terminationReason: "NO_TOOL_CALL" }),
      env: { ...process.env, ANTIGRAVITY_CODEXFLOW_TAB_ID: "tab", ELECTRON_RUN_AS_NODE: undefined },
      encoding: "utf8", timeout: 8000, windowsHide: true,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ decision: "" });
    expect(JSON.parse(fs.readFileSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"), "utf8")))
      .toMatchObject({ tabId: "tab", sessionId: "sample" });
  }, 10000);

  it("真实脚本区分首次请求、工具续调、子会话、取消、失败和正常结束", async () => {
    const dir = createTempDir("antigravity-events-");
    tempDirs.push(dir);
    const root = path.join(dir, "antigravity-cli");
    fs.mkdirSync(path.join(root, "conversations"), { recursive: true });
    const mod = await loadAntigravityNotificationsModule(root);
    await mod.ensureAllAntigravityNotifications();
    const hooks = path.join(root, "hooks");
    for (const event of [
      { hookEventName: "PreInvocation", invocationNum: 0 },
      { hookEventName: "PreInvocation", invocationNum: 1 },
      { hookEventName: "PreInvocation", invocationNum: 0, rootConversationId: "parent" },
      { hookEventName: "Stop", rootConversationId: "parent" },
      { hookEventName: "Stop", terminationReason: "USER_CANCELED" },
      { hookEventName: "Stop", terminationReason: "MAX_INVOCATIONS" },
      { hookEventName: "Stop", terminationReason: "ERROR", error: "private" },
      { hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", continuationActive: true, fullyIdle: true },
    ]) {
      const result = spawnSync(process.execPath, [path.join(hooks, "codexflow_stop_notify.js")], {
        input: JSON.stringify({ conversationId: "example", lastUserInput: "private", ...event }),
        env: { ...process.env, ANTIGRAVITY_CODEXFLOW_TAB_ID: "fixture" }, encoding: "utf8", timeout: 5000,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(event.hookEventName === "Stop" ? { decision: "" } : {});
    }
    const states = fs.readFileSync(path.join(hooks, "codexflow_turn_state.jsonl"), "utf8");
    expect(states).not.toContain("private");
    expect(states.trim().split("\n").map(line => JSON.parse(line).notificationKind)).toEqual(["started", "interrupted", "failed", "failed"]);
    const done = fs.readFileSync(path.join(hooks, "codexflow_after_agent_notify.jsonl"), "utf8");
    expect(JSON.parse(done)).toMatchObject({ tabId: "fixture", sessionId: "example", preview: "" });
  });

  it("只清理本目录的旧命令，保留禁用、超时和自定义命令", async () => {
    const geminiRoot = createTempDir("antigravity-notify-root-");
    tempDirs.push(geminiRoot);
    const root = path.join(geminiRoot, "antigravity-cli");
    fs.mkdirSync(path.join(root, "conversations"), { recursive: true });
    const hooksJsonPath = path.join(geminiRoot, "config", "hooks.json");
    fs.mkdirSync(path.dirname(hooksJsonPath), { recursive: true });
    const legacy = { type: "command", command: "node ../antigravity-cli/hooks/codexflow_after_agent_notify.js" };
    const custom = [{ type: "command", command: "node ../old/hooks/codexflow_after_agent_notify.js" },
      { type: "command", command: "node ../antigravity-cli/hooks/codexflow_stop_notify.js --custom" }];
    fs.writeFileSync(hooksJsonPath, JSON.stringify({
      "codexflow-notify": {
        enabled: false,
        Stop: [
          { type: "command", command: `node "${path.join(root, "hooks", "codexflow_stop_notify.js")}"`, timeout: 16 },
          legacy, ...custom,
        ],
        AfterAgent: [legacy],
      },
    }, null, 2), "utf8");

    const mod = await loadAntigravityNotificationsModule(root);
    await mod.ensureAllAntigravityNotifications();

    const first = fs.readFileSync(hooksJsonPath, "utf8");
    await mod.ensureAllAntigravityNotifications();
    expect(fs.readFileSync(hooksJsonPath, "utf8")).toBe(first);
    const entry = JSON.parse(first)["codexflow-notify"];
    expect(entry.AfterAgent).toBeUndefined();
    expect(entry.enabled).toBe(false);
    expect(entry.Stop).toEqual([{ ...entry.PreInvocation[0], timeout: 16 }, ...custom]);
  });

  it("WSL 仍用相对路径调用发行版的 Node.js", async () => {
    const dir = createTempDir("antigravity-wsl-");
    tempDirs.push(dir);
    const root = path.join(dir, "antigravity-cli");
    const mod = await loadAntigravityNotificationsModule(root);
    const discovery = await import("../agentSessions/antigravity/discovery");
    vi.mocked(discovery.getAntigravityRootCandidatesFastAsync).mockResolvedValue([
      { path: path.join(root, "conversations"), exists: true, source: "wsl", kind: "unc" },
    ]);
    await mod.ensureAllAntigravityNotifications();
    const entry = JSON.parse(fs.readFileSync(path.join(dir, "config", "hooks.json"), "utf8"))["codexflow-notify"];
    expect(entry.Stop[0].command).toBe("node ../antigravity-cli/hooks/codexflow_stop_notify.js");
    expect(fs.existsSync(path.join(root, "hooks", "codexflow_stop_notify.ps1"))).toBe(false);
  });

  it.runIf(process.platform === "win32")("已有同名用户启动脚本时不覆盖，也不改写钩子配置", async () => {
    const dir = createTempDir("antigravity-user-");
    tempDirs.push(dir);
    const root = path.join(dir, "antigravity-cli");
    fs.mkdirSync(path.join(root, "hooks"), { recursive: true });
    const launcher = path.join(root, "hooks", "codexflow_stop_notify.ps1");
    fs.writeFileSync(launcher, "# custom", "utf8");
    const mod = await loadAntigravityNotificationsModule(root);
    await mod.ensureAllAntigravityNotifications();
    expect(fs.readFileSync(launcher, "utf8")).toBe("# custom");
    expect(fs.existsSync(path.join(dir, "config", "hooks.json"))).toBe(false);
  });

  it("读取已有 hook 脚本失败时不应改写 hooks.json", async () => {
    const geminiRoot = createTempDir("antigravity-notify-script-read-error-");
    tempDirs.push(geminiRoot);
    const root = path.join(geminiRoot, "antigravity-cli");
    const scriptPath = path.join(root, "hooks", "codexflow_stop_notify.js");
    const hooksJsonPath = path.join(geminiRoot, "config", "hooks.json");
    const originalHooks = JSON.stringify({ "user-hook": { enabled: true } }, null, 2) + "\n";
    fs.mkdirSync(path.join(root, "conversations"), { recursive: true });
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.mkdirSync(path.dirname(hooksJsonPath), { recursive: true });
    fs.writeFileSync(scriptPath, "user-owned-hook\n", "utf8");
    fs.writeFileSync(hooksJsonPath, originalHooks, "utf8");

    const readFile = fs.promises.readFile.bind(fs.promises);
    vi.spyOn(fs.promises, "readFile").mockImplementation(async (...args: Parameters<typeof fs.promises.readFile>) => {
      if (path.resolve(String(args[0])) === path.resolve(scriptPath))
        throw Object.assign(new Error("read denied"), { code: "EACCES" });
      return await (readFile as any)(...args);
    });

    const mod = await loadAntigravityNotificationsModule(root);
    await mod.ensureAllAntigravityNotifications();

    expect(fs.readFileSync(hooksJsonPath, "utf8")).toBe(originalHooks);
    expect(fs.readFileSync(scriptPath, "utf8")).toBe("user-owned-hook\n");
  });

  it("hydrateAntigravityNotifyPreview：hook 正文为空时从会话 DB 补最后一条助手回复", async () => {
    const geminiRoot = createTempDir("antigravity-notify-root-");
    tempDirs.push(geminiRoot);
    const root = path.join(geminiRoot, "antigravity-cli");
    const sessionId = "session-123";
    const dbPath = path.join(root, "conversations", `${sessionId}.db`);
    const notifyPath = path.join(root, "hooks", "codexflow_after_agent_notify.jsonl");
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.mkdirSync(path.dirname(notifyPath), { recursive: true });
    fs.writeFileSync(dbPath, "", "utf8");

    const mod = await loadAntigravityNotificationsModule(root);
    const parser = await import("../agentSessions/antigravity/parser");
    vi.mocked(parser.parseAntigravitySessionFile).mockResolvedValue({
      providerId: "antigravity",
      id: `antigravity:${sessionId}`,
      title: sessionId,
      date: 1,
      filePath: dbPath,
      messages: [
        { role: "assistant", content: [{ type: "tool_call", text: "GREP_SEARCH", tags: ["antigravity.grep_search"] }] },
        { role: "assistant", content: [{ type: "output_text", text: "这是最后一条助手回复正文。" }] },
      ],
      skippedLines: 0,
      dirKey: "",
    });

    const result = await mod.__testing.hydrateAntigravityNotifyPreview({
      providerId: "antigravity",
      preview: "",
      sessionId,
      transcriptPath: path.join(root, "brain", sessionId, ".system_generated", "logs", "transcript_full.jsonl"),
    }, notifyPath);

    expect(result.preview).toBe("这是最后一条助手回复正文。");
    expect(result.previewEscapedWhitespace).toBe(false);
    expect(parser.parseAntigravitySessionFile).toHaveBeenCalledWith(dbPath, expect.any(Object), { summaryOnly: false });
  });

  it("emitAntigravityNotify：先入队历史刷新，再异步补齐预览", async () => {
    const geminiRoot = createTempDir("antigravity-notify-refresh-");
    tempDirs.push(geminiRoot);
    const root = path.join(geminiRoot, "antigravity-cli");
    const sourcePath = path.join(root, "hooks", "codexflow_after_agent_notify.jsonl");
    fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
    const mod = await loadAntigravityNotificationsModule(root);
    const pending = mod.__testing.emitAntigravityNotify({
      providerId: "antigravity",
      sessionId: "session-refresh",
      preview: "",
    }, sourcePath, 0);

    expect(historyReconcilerMocks.requestHistoryFastRefresh).toHaveBeenCalledWith(expect.objectContaining({
      providerId: "antigravity",
      sessionId: "session-refresh",
      sourcePath,
    }));
    await pending;
  });

  it("预览补齐跳过 UNC，并对同一 DB 保持单飞", async () => {
    const geminiRoot = createTempDir("antigravity-preview-singleflight-");
    tempDirs.push(geminiRoot);
    const root = path.join(geminiRoot, "antigravity-cli");
    const sessionId = "session-singleflight";
    const dbPath = path.join(root, "conversations", `${sessionId}.db`);
    const notifyPath = path.join(root, "hooks", "codexflow_after_agent_notify.jsonl");
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.mkdirSync(path.dirname(notifyPath), { recursive: true });
    fs.writeFileSync(dbPath, "", "utf8");
    const mod = await loadAntigravityNotificationsModule(root);
    const parser = await import("../agentSessions/antigravity/parser");
    vi.mocked(parser.parseAntigravitySessionFile).mockResolvedValue({
      providerId: "antigravity",
      id: `antigravity:${sessionId}`,
      title: sessionId,
      date: 1,
      filePath: dbPath,
      messages: [],
      skippedLines: 0,
      dirKey: "",
    } as any);

    const entry = { providerId: "antigravity", sessionId, preview: "" };
    await Promise.all([
      mod.__testing.hydrateAntigravityNotifyPreviewWithTimeout(entry, notifyPath),
      mod.__testing.hydrateAntigravityNotifyPreviewWithTimeout(entry, notifyPath),
    ]);
    expect(parser.parseAntigravitySessionFile).toHaveBeenCalledTimes(1);

    const uncResult = await mod.__testing.hydrateAntigravityNotifyPreview({
      providerId: "antigravity",
      sessionId,
      preview: "NO_TOOL_CALL",
    }, "\\\\wsl.localhost\\Ubuntu\\home\\user\\.gemini\\antigravity-cli\\hooks\\notify.jsonl");
    expect(uncResult.preview).toBe("");

    const ordinaryUncResult = await mod.__testing.hydrateAntigravityNotifyPreview({
      providerId: "antigravity",
      sessionId,
      preview: "NO_TOOL_CALL",
    }, "\\\\server\\share\\.gemini\\antigravity-cli\\hooks\\notify.jsonl");
    expect(ordinaryUncResult.preview).toBe("");
  });

  it("hydrateAntigravityNotifyPreview：NO_TOOL_CALL 结束状态不作为通知正文", async () => {
    const geminiRoot = createTempDir("antigravity-notify-root-");
    tempDirs.push(geminiRoot);
    const root = path.join(geminiRoot, "antigravity-cli");
    const sessionId = "session-456";
    const dbPath = path.join(root, "conversations", `${sessionId}.db`);
    const notifyPath = path.join(root, "hooks", "codexflow_after_agent_notify.jsonl");
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.mkdirSync(path.dirname(notifyPath), { recursive: true });
    fs.writeFileSync(dbPath, "", "utf8");

    const mod = await loadAntigravityNotificationsModule(root);
    const parser = await import("../agentSessions/antigravity/parser");
    vi.mocked(parser.parseAntigravitySessionFile).mockResolvedValue({
      providerId: "antigravity",
      id: `antigravity:${sessionId}`,
      title: sessionId,
      date: 1,
      filePath: dbPath,
      messages: [
        { role: "assistant", content: [{ type: "output_text", text: "这是从会话库补出的正文。" }] },
      ],
      skippedLines: 0,
      dirKey: "",
    });

    const result = await mod.__testing.hydrateAntigravityNotifyPreview({
      providerId: "antigravity",
      preview: "NO_TOOL_CALL",
      sessionId,
    }, notifyPath);

    expect(result.preview).toBe("这是从会话库补出的正文。");
  });
});
