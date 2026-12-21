import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../agentSessions/claude/discovery", () => ({
  getClaudeRootCandidatesFastAsync: vi.fn(),
}));

vi.mock("../wsl", () => ({
  uncToWsl: vi.fn(() => null),
}));

/**
 * 中文说明：创建临时目录，供 Claude 通知脚本生成测试使用。
 */
function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 中文说明：加载 Claude 通知模块，并预置本次测试需要的根目录列表。
 */
async function loadClaudeNotificationsModule(rootPath: string): Promise<typeof import("./notifications")> {
  vi.resetModules();
  const discovery = await import("../agentSessions/claude/discovery");
  vi.mocked(discovery.getClaudeRootCandidatesFastAsync).mockResolvedValue([
    { path: rootPath, exists: true, source: "windows", kind: "local" },
  ]);
  return await import("./notifications");
}

describe("electron/claude/notifications（多行预览保真）", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    try { vi.restoreAllMocks(); } catch {}
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (!dir) continue;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });

  it("生成的 Claude hook 脚本：保留 JSONL 预览中的真实换行，仅在 OSC 兜底时折叠为空单行", async () => {
    const root = createTempDir("claude-notify-root-");
    tempDirs.push(root);
    fs.writeFileSync(path.join(root, "settings.json"), "{}\n", "utf8");

    const mod = await loadClaudeNotificationsModule(root);
    await mod.ensureAllClaudeNotifications();

    const script = fs.readFileSync(path.join(root, "hooks", "codexflow_stop_notify.js"), "utf8");
    expect(script).toContain("function collapsePreviewForOsc(input)");
    expect(script).toContain("function extractPreviewFromTranscriptWithRetry(transcriptPath)");
    expect(script).toContain("const deadline = Date.now() + 1600;");
    expect(script).toContain("sleepSync(160);");
    expect(script).toContain('const payload = collapsePreviewForOsc(preview) || "agent-turn-complete";');
    expect(script).toContain('return s.replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f]/g, " ");');
    expect(script).not.toContain("function collapseWs(input)");
    expect(script).not.toContain("const s = collapseWs(input);");
    expect(script).not.toContain('"CONOUT$"');
  });

  it("读取 settings.json 失败时不应覆盖现有配置", async () => {
    const root = createTempDir("claude-notify-read-error-");
    tempDirs.push(root);
    const settingsPath = path.join(root, "settings.json");
    const original = "{\n  \"model\": \"test-model\"\n}\n";
    fs.writeFileSync(settingsPath, original, "utf8");

    const readFile = fs.promises.readFile.bind(fs.promises);
    vi.spyOn(fs.promises, "readFile").mockImplementation(async (...args: Parameters<typeof fs.promises.readFile>) => {
      if (path.resolve(String(args[0])) === path.resolve(settingsPath))
        throw Object.assign(new Error("read denied"), { code: "EACCES" });
      return await (readFile as any)(...args);
    });

    const mod = await loadClaudeNotificationsModule(root);
    await mod.ensureAllClaudeNotifications();

    expect(fs.readFileSync(settingsPath, "utf8")).toBe(original);
  });

  it.runIf(process.platform === "win32")("五个事件只迁移本目录的通知命令，保留同名脚本和自定义命令", async () => {
    const root = createTempDir("claude hook's $test-");
    tempDirs.push(root);
    const settingsPath = path.join(root, "settings.json");
    const script = path.join(root, "hooks", "codexflow_stop_notify.js");
    const custom = [
      { type: "command", command: `node "${path.join(root, "other", path.basename(script))}"` },
      { type: "command", command: `node "${script}" --custom` },
      { type: "command", command: "node codexflow_stop_notify_backup.js" },
    ];
    const old = { type: "command", command: `node "${script}"` };
    const pinned = { ...old, command: `"${path.join(root, "runtime bin", "node.exe")}" "${script}"` };
    const legacy = { ...old, command: `powershell.exe -NoProfile -File "${script.replace(/\.js$/, ".ps1")}"` };
    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { Stop: [{ hooks: [...custom, old, pinned, legacy] }] } }));
    const mod = await loadClaudeNotificationsModule(root);
    await mod.ensureAllClaudeNotifications();
    const first = fs.readFileSync(settingsPath, "utf8");
    await mod.ensureAllClaudeNotifications();
    expect(fs.readFileSync(settingsPath, "utf8")).toBe(first);
    const { hooks } = JSON.parse(first);
    expect(hooks.Stop[0].hooks.slice(0, -1)).toEqual(custom);
    const command = hooks.Stop[0].hooks.at(-1).command;
    expect(command).toContain("ELECTRON_RUN_AS_NODE=1");
    for (const event of ["Stop", "StopFailure", "UserPromptSubmit", "PreToolUse", "Notification"]) {
      expect(hooks[event]).toHaveLength(1);
      expect(hooks[event][0].hooks.at(-1).command).toBe(command);
    }
  });

  it("WSL 钩子仍在发行版内执行，不写入 Windows 程序路径", async () => {
    const root = createTempDir("claude-wsl-");
    tempDirs.push(root);
    const mod = await loadClaudeNotificationsModule(root);
    const discovery = await import("../agentSessions/claude/discovery");
    const { uncToWsl } = await import("../wsl");
    vi.mocked(discovery.getClaudeRootCandidatesFastAsync).mockResolvedValueOnce([
      { path: root, exists: true, source: "wsl", kind: "unc" },
    ]);
    vi.mocked(uncToWsl).mockReturnValueOnce({ distro: "Example", wslPath: "/home/user/.claude" });
    await mod.ensureAllClaudeNotifications();
    const { hooks } = JSON.parse(fs.readFileSync(path.join(root, "settings.json"), "utf8"));
    expect(hooks.Stop[0].hooks[0].command).toBe('node "/home/user/.claude/hooks/codexflow_stop_notify.js"');
  });

  it("提问及权限钩子保留用户配置，重复安装不增加钩子，实际脚本只发等待通知", async () => {
    const root = createTempDir("claude-attention-");
    tempDirs.push(root);
    const settingsPath = path.join(root, "settings.json");
    const custom = { matcher: "Read", hooks: [{ type: "command", command: "custom-hook" }] };
    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { PreToolUse: [custom] } }), "utf8");
    const mod = await loadClaudeNotificationsModule(root);
    await mod.ensureAllClaudeNotifications();
    const first = fs.readFileSync(settingsPath, "utf8");
    await mod.ensureAllClaudeNotifications();
    expect(fs.readFileSync(settingsPath, "utf8")).toBe(first);
    const config = JSON.parse(first);
    expect(config.hooks.PreToolUse[0]).toEqual(custom);
    expect(config.hooks.PreToolUse[1].matcher).toBe("^AskUserQuestion$");
    expect(config.hooks.Notification[0].matcher).toBe("^(permission_prompt|elicitation_dialog)$");
    const events = [
      { hook_event_name: "PreToolUse", tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "请选择环境" }] } },
      { hook_event_name: "Notification", notification_type: "permission_prompt", message: "请确认命令" },
      { hook_event_name: "Notification", notification_type: "elicitation_dialog", message: "请补充信息" },
      { hook_event_name: "Notification", notification_type: "idle_prompt", message: "不应通知" },
      { hook_event_name: "Notification", notification_type: "permission_prompt", agent_id: "child", message: "子任务" },
      { hook_event_name: "PreToolUse", tool_name: "Read" },
    ];
    for (const event of events) {
      const result = spawnSync(process.execPath, [path.join(root, "hooks", "codexflow_stop_notify.js")], {
        input: JSON.stringify({ ...event, session_id: "session-example" }),
        env: { ...process.env, CLAUDE_CODEXFLOW_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ continue: true, suppressOutput: true });
    }
    const eventsWritten = fs.readFileSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(eventsWritten.map((event) => event.preview)).toEqual(["请选择环境", "请确认命令", "请补充信息"]);
    expect(eventsWritten.map((event) => event.inputKind)).toEqual(["question", "approval", "question"]);
    expect(eventsWritten.every((event) => event.notificationKind === "attention" && event.tabId === "tab-example" && event.sessionId === "session-example")).toBe(true);
  });

  it("提交钩子保留用户配置且重复安装稳定，实际脚本只记录主任务开始，不泄露请求正文", async () => {
    const root = createTempDir("claude-start-");
    tempDirs.push(root);
    const settingsPath = path.join(root, "settings.json");
    const custom = { hooks: [{ type: "command", command: "custom-submit" }] };
    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { UserPromptSubmit: [custom] } }), "utf8");
    const mod = await loadClaudeNotificationsModule(root);
    await mod.ensureAllClaudeNotifications();
    const first = fs.readFileSync(settingsPath, "utf8");
    await mod.ensureAllClaudeNotifications();
    expect(fs.readFileSync(settingsPath, "utf8")).toBe(first);
    expect(JSON.parse(first).hooks.UserPromptSubmit).toHaveLength(2);
    expect(JSON.parse(first).hooks.UserPromptSubmit[0]).toEqual(custom);
    expect(JSON.parse(first).hooks.StopFailure).toEqual(JSON.parse(first).hooks.Stop);
    for (const extra of [{}, { agent_id: "child" }, { agent_type: "worker" }]) {
      const result = spawnSync(process.execPath, [path.join(root, "hooks", "codexflow_stop_notify.js")], {
        input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "session-example", prompt: "不应写入通知", ...extra }),
        env: { ...process.env, CLAUDE_CODEXFLOW_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ continue: true, suppressOutput: true });
    }
    expect(fs.existsSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"))).toBe(false);
    // 主线程使用 --agent 也带类型，只有带子任务编号的提交应被排除。
    const events = fs.readFileSync(path.join(root, "hooks", "codexflow_start_notify.jsonl"), "utf8").trim().split(/\r?\n/);
    expect(events).toHaveLength(2);
    for (const line of events) {
      const event = JSON.parse(line);
      expect(event).toMatchObject({ notificationKind: "started", tabId: "tab-example", sessionId: "session-example", preview: "" });
      expect(event).not.toHaveProperty("prompt");
    }
    for (const extra of [{ agent_id: "child" }, {}]) {
      const result = spawnSync(process.execPath, [path.join(root, "hooks", "codexflow_stop_notify.js")], {
        input: JSON.stringify({ hook_event_name: "StopFailure", session_id: "session-example", ...extra }),
        env: { ...process.env, CLAUDE_CODEXFLOW_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
      });
      expect(result.status).toBe(0);
    }
    const failure = fs.readFileSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"), "utf8").trim();
    expect(JSON.parse(failure)).toMatchObject({ notificationKind: "failed", tabId: "tab-example", preview: "" });
  });

  it("真实执行 Stop 脚本：优先使用官方最后回复字段，且不阻止 goal 或其它钩子继续", async () => {
    const root = createTempDir("claude-notify-runtime-");
    tempDirs.push(root);
    const mod = await loadClaudeNotificationsModule(root);
    await mod.ensureAllClaudeNotifications();
    const result = spawnSync(process.execPath, [path.join(root, "hooks", "codexflow_stop_notify.js")], {
      input: JSON.stringify({ hook_event_name: "Stop", stop_hook_active: true, session_id: "session-example", last_assistant_message: "检查完成。\n验证通过。".repeat(500), assistant_response: "旧兼容字段" }),
      env: { ...process.env, CF_LINK: "fixture", CLAUDE_CODEXFLOW_TAB_ID: "tab-example" },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ continue: true, suppressOutput: true });
    const event = JSON.parse(fs.readFileSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"), "utf8").trim());
    expect(event).toMatchObject({ tabId: "tab-example", sessionId: "session-example", preview: "检查完成。\n验证通过。".repeat(500) });
  });

  it("读取已有 hook 脚本失败时不应改写 settings.json", async () => {
    const root = createTempDir("claude-notify-script-read-error-");
    tempDirs.push(root);
    const settingsPath = path.join(root, "settings.json");
    const scriptPath = path.join(root, "hooks", "codexflow_stop_notify.js");
    const originalSettings = "{\n  \"model\": \"test-model\"\n}\n";
    fs.writeFileSync(settingsPath, originalSettings, "utf8");
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(scriptPath, "user-owned-hook\n", "utf8");

    const readFile = fs.promises.readFile.bind(fs.promises);
    vi.spyOn(fs.promises, "readFile").mockImplementation(async (...args: Parameters<typeof fs.promises.readFile>) => {
      if (path.resolve(String(args[0])) === path.resolve(scriptPath))
        throw Object.assign(new Error("read denied"), { code: "EACCES" });
      return await (readFile as any)(...args);
    });

    const mod = await loadClaudeNotificationsModule(root);
    await mod.ensureAllClaudeNotifications();

    expect(fs.readFileSync(settingsPath, "utf8")).toBe(originalSettings);
    expect(fs.readFileSync(scriptPath, "utf8")).toBe("user-owned-hook\n");
  });
});
