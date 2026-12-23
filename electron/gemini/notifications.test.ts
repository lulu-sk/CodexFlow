import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../agentSessions/gemini/discovery", () => ({
  getGeminiRootCandidatesFastAsync: vi.fn(),
}));

vi.mock("../wsl", () => ({
  uncToWsl: vi.fn(() => null),
}));

/**
 * 中文说明：创建临时目录，供 Gemini 通知脚本生成测试使用。
 */
function createTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 中文说明：加载 Gemini 通知模块，并预置本次测试需要的根目录列表。
 */
async function loadGeminiNotificationsModule(rootPath: string): Promise<typeof import("./notifications")> {
  vi.resetModules();
  const discovery = await import("../agentSessions/gemini/discovery");
  vi.mocked(discovery.getGeminiRootCandidatesFastAsync).mockResolvedValue([
    { path: path.join(rootPath, "tmp"), exists: true, source: "windows", kind: "local" },
  ]);
  return await import("./notifications");
}

describe("electron/gemini/notifications（多行预览保真）", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    try { vi.restoreAllMocks(); } catch {}
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (!dir) continue;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });

  it("开始和完成分文件写入同一次轮询时，按实际先后交付两轮事件", async () => {
    const root = createTempDir("gemini-order-");
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "hooks"));
    const mod = await loadGeminiNotificationsModule(root);
    const send = vi.fn();
    try {
      await mod.startGeminiNotificationBridge(() => ({ webContents: { send } }) as any);
      const now = Date.now();
      for (const [i, kind] of ["start", "after_agent", "start", "after_agent"].entries()) {
        const event = { eventId: String(i), tabId: "tab", timestamp: new Date(now + i).toISOString(),
          notificationKind: kind === "start" ? "started" : undefined };
        fs.appendFileSync(path.join(root, "hooks", `codexflow_${kind}_notify.jsonl`), JSON.stringify(event) + "\n");
      }
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(4), { timeout: 3500 });
      expect(send.mock.calls.map(([, event]) => event.eventId)).toEqual(["0", "1", "2", "3"]);
    } finally {
      mod.stopGeminiNotificationBridge();
    }
  });

  it("生成的 Gemini hook 脚本：保留 JSONL 预览中的真实换行，仅在 OSC 兜底时折叠为空单行", async () => {
    const root = createTempDir("gemini-notify-root-");
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
    fs.writeFileSync(path.join(root, "settings.json"), "{}\n", "utf8");

    const mod = await loadGeminiNotificationsModule(root);
    await mod.ensureAllGeminiNotifications();

    const script = fs.readFileSync(path.join(root, "hooks", "codexflow_after_agent_notify.js"), "utf8");
    expect(script).toContain("function collapsePreviewForOsc(input)");
    expect(script).toContain('const payload = collapsePreviewForOsc(preview) || "agent-turn-complete";');
    expect(script).toContain('return s.replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f]/g, " ");');
    expect(script).not.toContain("function collapseWs(input)");
    expect(script).not.toContain("const s = collapseWs(input);");
    expect(script).not.toContain('"CONOUT$"');
  });

  it("开始钩子保留用户配置且重复安装稳定，实际脚本只发开始事件", async () => {
    const root = createTempDir("gemini-start-");
    tempDirs.push(root);
    const settingsPath = path.join(root, "settings.json");
    const custom = { hooks: [{ type: "command", command: "custom-before" }] };
    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { BeforeAgent: [custom] } }), "utf8");
    const mod = await loadGeminiNotificationsModule(root);
    await mod.ensureAllGeminiNotifications();
    const first = fs.readFileSync(settingsPath, "utf8");
    await mod.ensureAllGeminiNotifications();
    expect(fs.readFileSync(settingsPath, "utf8")).toBe(first);
    expect(JSON.parse(first).hooks.BeforeAgent).toHaveLength(2);
    expect(JSON.parse(first).hooks.BeforeAgent[0]).toEqual(custom);
    const result = spawnSync(process.execPath, [path.join(root, "hooks", "codexflow_after_agent_notify.js")], {
      input: JSON.stringify({ hook_event_name: "BeforeAgent", session_id: "session-example", prompt: "不应写入通知" }),
      env: { ...process.env, GEMINI_CLI_CODEXFLOW_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ continue: true, suppressOutput: true });
    expect(fs.existsSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"))).toBe(false);
    const event = JSON.parse(fs.readFileSync(path.join(root, "hooks", "codexflow_start_notify.jsonl"), "utf8").trim());
    expect(event).toMatchObject({ notificationKind: "started", tabId: "tab-example", sessionId: "session-example", preview: "" });
    expect(event).not.toHaveProperty("prompt");
  });

  it.runIf(process.platform === "win32")("用配置中的 PowerShell 命令执行内置运行程序，兼容带空格和单引号的路径", async () => {
    const root = createTempDir("gemini 测试' ");
    tempDirs.push(root);
    const mod = await loadGeminiNotificationsModule(root);
    await mod.ensureAllGeminiNotifications();
    const { hooks } = JSON.parse(fs.readFileSync(path.join(root, "settings.json"), "utf8"));
    const command = hooks.BeforeAgent[0].hooks[0].command;
    expect(hooks.AfterAgent[0].hooks[0].command).toBe(command);
    expect(hooks.Notification[0].hooks[0].command).toBe(command);
    expect(command).toContain(process.execPath.replace(/'/g, "''"));
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
      input: JSON.stringify({ hook_event_name: "BeforeAgent", session_id: "sample" }),
      env: { ...process.env, GEMINI_CLI_CODEXFLOW_TAB_ID: "tab", ELECTRON_RUN_AS_NODE: undefined },
      encoding: "utf8", timeout: 8000, windowsHide: true,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ continue: true, suppressOutput: true });
    expect(JSON.parse(fs.readFileSync(path.join(root, "hooks", "codexflow_start_notify.jsonl"), "utf8")))
      .toMatchObject({ tabId: "tab", notificationKind: "started" });
  }, 10000);

  it("仅合并默认组的旧命令，保留禁用、超时和用户配置", async () => {
    const root = createTempDir("gemini-migrate-");
    tempDirs.push(root);
    const settings = path.join(root, "settings.json");
    const script = path.join(root, "hooks", "codexflow_after_agent_notify.js");
    const old = { type: "command", command: 'node "' + script + '"', timeout: 4321 };
    const custom = [{ ...old, command: old.command + " --custom" },
      { ...old, command: 'node "' + path.join(root, "other", path.basename(script)) + '"' }];
    const other = { matcher: "Other", hooks: [old] };
    fs.writeFileSync(settings, JSON.stringify({
      hooksConfig: { enabled: false, disabled: [old.command, "example"] },
      hooks: { disabled: ["example", "another"], AfterAgent: [{ hooks: [old, ...custom] }, { hooks: [old] }, other] },
    }), "utf8");
    const mod = await loadGeminiNotificationsModule(root);
    await mod.ensureAllGeminiNotifications();
    const first = fs.readFileSync(settings, "utf8");
    await mod.ensureAllGeminiNotifications();
    expect(fs.readFileSync(settings, "utf8")).toBe(first);
    const { hooksConfig, hooks } = JSON.parse(first);
    const command = hooks.BeforeAgent[0].hooks[0].command;
    expect(hooks.AfterAgent).toEqual([{ hooks: [{ ...old, command }, ...custom] }, other]);
    expect(hooksConfig.enabled).toBe(false);
    expect(hooksConfig.disabled).toEqual([...new Set([command, old.command, "example", "another"])]);
    expect(hooks).not.toHaveProperty("disabled");
  });

  it("WSL 使用发行版路径，并继承旧版关闭钩子的设置", async () => {
    const root = createTempDir("gemini-wsl-");
    tempDirs.push(root);
    const settings = path.join(root, "settings.json");
    fs.writeFileSync(settings, JSON.stringify({ tools: { enableHooks: false } }), "utf8");
    const mod = await loadGeminiNotificationsModule(root);
    const { getGeminiRootCandidatesFastAsync } = await import("../agentSessions/gemini/discovery");
    const { uncToWsl } = await import("../wsl");
    vi.mocked(getGeminiRootCandidatesFastAsync).mockResolvedValue([
      { path: path.join(root, "tmp"), exists: true, source: "wsl", kind: "unc" },
    ]);
    vi.mocked(uncToWsl).mockReturnValueOnce({ distro: "Example", wslPath: "/home/user/.gemini" });
    await mod.ensureAllGeminiNotifications();
    const config = JSON.parse(fs.readFileSync(settings, "utf8"));
    expect(config.hooksConfig.enabled).toBe(false);
    expect(config.tools).not.toHaveProperty("enableHooks");
    expect(config.hooks.AfterAgent[0].hooks[0].command).toBe('node "/home/user/.gemini/hooks/codexflow_after_agent_notify.js"');
  });

  it("逐行记录只识别当轮错误，下一轮成功后恢复正常通知", async () => {
    const root = createTempDir("gemini-result-");
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "tmp"));
    const mod = await loadGeminiNotificationsModule(root);
    await mod.ensureAllGeminiNotifications();
    const transcript = path.join(root, "session.jsonl");
    const rows = [{ type: "gemini", content: "旧回答" }, { type: "user" }, { $rewindTo: "prompt" },
      { type: "error", content: "错误详情" }, { type: "info" }, { $set: { lastUpdated: 1 } }];
    for (const success of [false, true]) {
      if (success) rows.push({ type: "user" }, { type: "gemini", content: "新回答".repeat(1000) });
      fs.writeFileSync(transcript, rows.map(row => JSON.stringify(row)).join("\n"), "utf8");
      const result = spawnSync(process.execPath, [path.join(root, "hooks", "codexflow_after_agent_notify.js")], {
        input: JSON.stringify({ hook_event_name: "AfterAgent", transcript_path: transcript, prompt_response: "[no response text]" }),
        env: { ...process.env, CF_LINK: "fixture", GEMINI_CLI_CODEXFLOW_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
      });
      expect(result.status).toBe(0);
    }
    const events = fs.readFileSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"), "utf8")
      .trim().split("\n").map(line => JSON.parse(line));
    expect(events).toMatchObject([{ notificationKind: "failed", preview: "" }, { preview: "新回答".repeat(1000) }]);
    expect(events[1]).not.toHaveProperty("notificationKind");
  });

  it("读取已有 hook 脚本失败时不应改写 settings.json", async () => {
    const root = createTempDir("gemini-notify-script-read-error-");
    tempDirs.push(root);
    const tmpRoot = path.join(root, "tmp");
    const settingsPath = path.join(root, "settings.json");
    const scriptPath = path.join(root, "hooks", "codexflow_after_agent_notify.js");
    const originalSettings = "{\n  \"model\": \"test-model\"\n}\n";
    fs.mkdirSync(tmpRoot, { recursive: true });
    fs.writeFileSync(settingsPath, originalSettings, "utf8");
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(scriptPath, "user-owned-hook\n", "utf8");

    const readFile = fs.promises.readFile.bind(fs.promises);
    vi.spyOn(fs.promises, "readFile").mockImplementation(async (...args: Parameters<typeof fs.promises.readFile>) => {
      if (path.resolve(String(args[0])) === path.resolve(scriptPath))
        throw Object.assign(new Error("read denied"), { code: "EACCES" });
      return await (readFile as any)(...args);
    });

    const mod = await loadGeminiNotificationsModule(root);
    await mod.ensureAllGeminiNotifications();

    expect(fs.readFileSync(settingsPath, "utf8")).toBe(originalSettings);
    expect(fs.readFileSync(scriptPath, "utf8")).toBe("user-owned-hook\n");
  });

  it("安装等待输入钩子保留用户配置，实际脚本发出独立通知并忽略其它事件", async () => {
    const root = createTempDir("gemini-attention-");
    tempDirs.push(root);
    fs.mkdirSync(path.join(root, "tmp"));
    const settingsPath = path.join(root, "settings.json");
    const custom = { matcher: "ToolPermission", hooks: [{ type: "command", command: "custom-hook" }] };
    fs.writeFileSync(settingsPath, JSON.stringify({ hooks: { Notification: [custom] } }), "utf8");
    const mod = await loadGeminiNotificationsModule(root);
    await mod.ensureAllGeminiNotifications();
    const first = fs.readFileSync(settingsPath, "utf8");
    await mod.ensureAllGeminiNotifications();
    expect(fs.readFileSync(settingsPath, "utf8")).toBe(first);
    const config = JSON.parse(first);
    expect(config.hooks.Notification[0]).toEqual(custom);
    expect(config.hooks.Notification[1].matcher).toBe("ToolPermission");
    for (const [notificationType, type] of [["ToolPermission", "ask_user"], ["ToolPermission", "exec"], ["Other", "ask_user"]]) {
      const result = spawnSync(process.execPath, [path.join(root, "hooks", "codexflow_after_agent_notify.js")], {
        input: JSON.stringify({ hook_event_name: "Notification", notification_type: notificationType, message: "请求确认", session_id: "session-example",
          details: { type, title: "请选择环境", command: "private-content" } }),
        env: { ...process.env, GEMINI_CLI_CODEXFLOW_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual({ continue: true, suppressOutput: true });
    }
    const lines = fs.readFileSync(path.join(root, "hooks", "codexflow_after_agent_notify.jsonl"), "utf8").trim();
    expect(lines).not.toContain("private-content");
    expect(lines.split("\n").map(line => JSON.parse(line))).toMatchObject([
      { notificationKind: "attention", inputKind: "question", tabId: "tab-example", preview: "请选择环境", sessionId: "session-example" },
      { notificationKind: "attention", inputKind: "approval", preview: "请求确认" },
    ]);
  });
});
