import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * 中文说明：创建临时 HOME 目录，并同步覆盖 HOME/USERPROFILE，便于测试 os.homedir() 相关逻辑。
 */
function createTempHome(): { home: string; cleanup: () => void } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-codex-home-"));
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  process.env.HOME = home;
  process.env.USERPROFILE = home;

  /**
   * 中文说明：恢复环境变量到原值；若原值不存在则删除，避免把 undefined 写成字符串污染后续测试。
   */
  const restoreEnv = (key: string, value: string | undefined) => {
    try {
      if (typeof value === "string") process.env[key] = value;
      else delete process.env[key];
    } catch {}
  };

  const cleanup = () => {
    restoreEnv("HOME", prevHome);
    restoreEnv("USERPROFILE", prevUserProfile);
    try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
  };
  return { home, cleanup };
}

/**
 * 中文说明：读取当前 HOME 下的 ~/.codex/config.toml（若不存在则返回空字符串）。
 */
function readCodexConfigToml(home: string): string {
  const configPath = path.join(home, ".codex", "config.toml");
  try { return fs.readFileSync(configPath, "utf8"); } catch { return ""; }
}

/**
 * 中文说明：写入当前 HOME 下的 ~/.codex/config.toml（自动创建目录）。
 */
function writeCodexConfigToml(home: string, content: string): void {
  const dir = path.join(home, ".codex");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "config.toml"), content, "utf8");
}

/**
 * 中文说明：读取当前 HOME 下生成的 Codex notify 脚本内容（按平台优先级自动选择）。
 */
function readCodexNotifyScript(home: string): string {
  const dir = path.join(home, ".codex");
  const candidates = process.platform === "win32"
    ? ["codexflow_after_agent_notify.ps1", "codexflow_after_agent_notify.sh"]
    : ["codexflow_after_agent_notify.sh", "codexflow_after_agent_notify.ps1"];
  for (const file of candidates) {
    const body = readCodexNotifyScriptByName(home, file);
    if (body) return body;
  }
  return "";
}

/**
 * 中文说明：按文件名读取当前 HOME 下生成的指定 Codex notify 脚本内容。
 */
function readCodexNotifyScriptByName(home: string, fileName: string): string {
  const dir = path.join(home, ".codex");
  try { return fs.readFileSync(path.join(dir, fileName), "utf8"); } catch { return ""; }
}

/**
 * 中文说明：断言 root notify 命令按当前平台写入为正确执行器。
 */
function expectRootNotifyCommand(body: string): void {
  if (process.platform === "win32") {
    expect(body).toContain('notify = ["powershell.exe", ');
  } else {
    expect(body).toContain('notify = ["sh", ');
  }
}

/**
 * 中文说明：断言 notify 脚本文件名按当前平台写入正确。
 */
function expectNotifyScriptFileName(body: string): void {
  if (process.platform === "win32") {
    expect(body).toContain("codexflow_after_agent_notify.ps1");
  } else {
    expect(body).toContain("codexflow_after_agent_notify.sh");
  }
}

/**
 * 中文说明：加载 config.ts，并 mock 掉外部命令/WSL/设置，避免测试访问真实环境。
 */
async function loadConfigModule(versionOutput = "codex 0.115.0"): Promise<{ ensureAllCodexNotifications: () => Promise<void> }> {
  vi.resetModules();
  vi.doMock("node:child_process", async () => {
    const actual = await vi.importActual<any>("node:child_process");
    return {
      ...actual,
      execFile: vi.fn((_file: string, _args: string[], _opts: any, cb: any) => {
        cb(null, versionOutput, "");
        return {} as any;
      }),
    };
  });
  vi.doMock("../wsl", () => ({
    getCodexRootsFastAsync: vi.fn(async () => ({ wsl: [], windowsCodex: null })),
    uncToWsl: vi.fn(() => null),
    execInWslAsync: vi.fn(async () => versionOutput),
  }));
  vi.doMock("../settings", () => ({
    getSettings: vi.fn(() => ({
      terminal: "windows",
      distro: "",
      codexCmd: "codex",
      providers: {
        activeId: "codex",
        items: [{ id: "codex", startupCmd: "codex" }],
        env: { codex: { terminal: "windows" } },
      },
      historyRoot: "",
    })),
  }));
  return await import("./config");
}

/**
 * 中文说明：临时覆盖 `process.platform`，用于验证不同平台分支的脚本生成逻辑。
 */
async function withMockedPlatform<T>(platform: NodeJS.Platform, action: () => Promise<T>): Promise<T> {
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: platform,
  });
  try {
    return await action();
  } finally {
    if (descriptor) Object.defineProperty(process, "platform", descriptor);
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("electron/codex/config（tui 通知配置修复）", () => {
  it("读取 config.toml 失败时不应覆盖现有配置", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const original = "model = \"test-model\"\n";
      writeCodexConfigToml(home, original);
      const configPath = path.join(home, ".codex", "config.toml");
      const readFile = fs.promises.readFile.bind(fs.promises);
      vi.spyOn(fs.promises, "readFile").mockImplementation(async (...args: Parameters<typeof fs.promises.readFile>) => {
        if (path.resolve(String(args[0])) === path.resolve(configPath))
          throw Object.assign(new Error("read denied"), { code: "EACCES" });
        return await (readFile as any)(...args);
      });

      const mod = await loadConfigModule("codex 0.133.0");
      await mod.ensureAllCodexNotifications();

      expect(readCodexConfigToml(home)).toBe(original);
    } finally {
      cleanup();
    }
  });

  it("配置已达到目标时再次维护不得重新写入 config.toml", async () => {
    const { home, cleanup } = createTempHome();
    try {
      writeCodexConfigToml(home, [
        'model_provider = "custom"',
        "",
        "[model_providers.custom]",
        'name = "Custom"',
        'base_url = "https://example.invalid"',
        "",
      ].join("\n"));
      const mod = await loadConfigModule("codex 0.133.0");
      await mod.ensureAllCodexNotifications();
      const configPath = path.join(home, ".codex", "config.toml");
      const bodyAfterFirstWrite = readCodexConfigToml(home);
      const renameSpy = vi.spyOn(fs.promises, "rename");

      await mod.ensureAllCodexNotifications();

      const configRenameCount = renameSpy.mock.calls.filter((call) => (
        path.resolve(String(call[1])) === path.resolve(configPath)
      )).length;
      expect(configRenameCount).toBe(0);
      expect(readCodexConfigToml(home)).toBe(bodyAfterFirstWrite);
    } finally {
      cleanup();
    }
  });

  it("写入新配置前保持旧 config.toml 完整，并通过同目录文件原子替换", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const original = [
        'model_provider = "custom"',
        "",
        "[model_providers.custom]",
        'name = "Custom"',
        'base_url = "https://example.invalid"',
        "",
      ].join("\n");
      writeCodexConfigToml(home, original);
      const configPath = path.join(home, ".codex", "config.toml");
      const renameFile = fs.promises.rename.bind(fs.promises);
      let targetBeforeRename = "";
      let completeTempContent = "";
      vi.spyOn(fs.promises, "rename").mockImplementation(async (...args: Parameters<typeof fs.promises.rename>) => {
        const [tempPath, targetPath] = args;
        if (path.resolve(String(targetPath)) === path.resolve(configPath)) {
          targetBeforeRename = fs.readFileSync(configPath, "utf8");
          completeTempContent = fs.readFileSync(String(tempPath), "utf8");
        }
        await renameFile(...args);
      });

      const mod = await loadConfigModule("codex 0.133.0");
      await mod.ensureAllCodexNotifications();

      expect(targetBeforeRename).toBe(original);
      expect(completeTempContent).toContain('model_provider = "custom"');
      expect(completeTempContent).toContain("[model_providers.custom]");
      expect(completeTempContent).toContain("[[hooks.Stop]]");
      expect(readCodexConfigToml(home)).toBe(completeTempContent);
      const residualNames = fs.readdirSync(path.join(home, ".codex")).filter((name) => (
        name.includes(".codexflow-") || name.endsWith(".codexflow.lock")
      ));
      expect(residualNames).toEqual([]);
    } finally {
      cleanup();
    }
  });

  it("同一进程中的并发维护请求只执行一次配置修改", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const configPath = path.join(home, ".codex", "config.toml");
      const renameSpy = vi.spyOn(fs.promises, "rename");
      const mod = await loadConfigModule("codex 0.133.0");

      await Promise.all([
        mod.ensureAllCodexNotifications(),
        mod.ensureAllCodexNotifications(),
        mod.ensureAllCodexNotifications(),
      ]);

      const configRenameCount = renameSpy.mock.calls.filter((call) => (
        path.resolve(String(call[1])) === path.resolve(configPath)
      )).length;
      expect(configRenameCount).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("其他实例完成相同目标后等待方重新读取并跳过重复修改", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const original = 'model_provider = "custom"\n\n[model_providers.custom]\nname = "Custom"\n';
      writeCodexConfigToml(home, original);
      const mod = await loadConfigModule("codex 0.133.0");
      await mod.ensureAllCodexNotifications();
      const desired = readCodexConfigToml(home);
      writeCodexConfigToml(home, original);

      const configDir = path.join(home, ".codex");
      const configPath = path.join(configDir, "config.toml");
      const lockPath = path.join(configDir, ".config.toml.codexflow.lock");
      fs.writeFileSync(lockPath, `${JSON.stringify({ pid: process.pid, token: "other-instance" })}\n`, "utf8");
      const renameSpy = vi.spyOn(fs.promises, "rename");
      const pending = mod.ensureAllCodexNotifications();

      await new Promise<void>((resolve) => setTimeout(resolve, 75));
      expect(fs.existsSync(lockPath)).toBe(true);
      expect(readCodexConfigToml(home)).toBe(original);
      writeCodexConfigToml(home, desired);
      fs.unlinkSync(lockPath);
      await pending;

      const configRenameCount = renameSpy.mock.calls.filter((call) => (
        path.resolve(String(call[1])) === path.resolve(configPath)
      )).length;
      expect(configRenameCount).toBe(0);
      expect(readCodexConfigToml(home)).toBe(desired);
    } finally {
      cleanup();
    }
  });

  it("其他实例异常退出后能够清理遗留锁并继续维护配置", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const configDir = path.join(home, ".codex");
      const lockPath = path.join(configDir, ".config.toml.codexflow.lock");
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(lockPath, `${JSON.stringify({ pid: 2_147_483_647, token: "stale-instance" })}\n`, "utf8");

      const mod = await loadConfigModule("codex 0.133.0");
      await mod.ensureAllCodexNotifications();

      expect(readCodexConfigToml(home)).toContain("[[hooks.Stop]]");
      expect(fs.existsSync(lockPath)).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("新版 Codex：使用 Stop/SubagentStop hooks 并移除 CodexFlow 旧 notify", async () => {
    const { home, cleanup } = createTempHome();
    try {
      writeCodexConfigToml(home, [
        'notify = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "codexflow_after_agent_notify.ps1"]',
        "",
        "[tui]",
        'notifications = ["agent-turn-complete"]',
        'notification_method = "osc9"',
        "",
      ].join("\n"));
      const mod = await loadConfigModule("codex 0.133.0");
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expect(body).toContain("[[hooks.Stop]]");
      expect(body).toContain("[[hooks.SubagentStop]]");
      expect(body).toContain("[[hooks.UserPromptSubmit]]");
      expect(body).toContain('notifications = ["agent-turn-complete", "approval-requested", "plan-mode-prompt", "async-question"]');
      expect(body).toContain('notification_method = "osc9"');
      expect(body).toContain("codexflow_lifecycle_notify.cjs");
      expect(body).toContain("[hooks.state.");
      expect(body).toContain("trusted_hash = \"sha256:");
      expect(body).not.toContain("codexflow_after_agent_notify.ps1");
      const hookScript = readCodexNotifyScriptByName(home, "codexflow_lifecycle_notify.cjs");
      expect(hookScript).toContain("SubagentStop");
      expect(hookScript).toContain("completionKind");
      expect(hookScript).toContain("agentType");
      expect(hookScript).toContain("if (!tabId.trim())");
      expect(hookScript).toContain("fs.writeSync(1, JSON.stringify({ continue: true, suppressOutput: true }))");
      expect(hookScript).toContain("input.session_id");
      expect(hookScript).toContain("threadId");
      expect(hookScript).toContain("turnId");
      expect(hookScript).toContain("sqliteHome");
      const hookScriptPath = path.join(home, ".codex", "codexflow_lifecycle_notify.cjs");
      for (const tabId of ["", " \t"]) {
        const hookResult = spawnSync(process.execPath, [hookScriptPath], {
          cwd: home,
          env: { ...process.env, CODEXFLOW_NOTIFY_TAB_ID: tabId },
          input: JSON.stringify({ hook_event_name: "Stop" }),
          encoding: "utf8",
          timeout: 5_000,
        });
        expect(hookResult.status).toBe(0);
        expect(hookResult.stdout).toContain('"continue":true');
      }
      expect(fs.existsSync(path.join(home, ".codex", "codexflow_after_agent_notify.jsonl"))).toBe(false);
    } finally {
      cleanup();
    }
  });

  it.each(["双引号", "单引号", "混合引号"])("新版 Codex：清理%s重复 lifecycle hook state，避免重复表头破坏 config.toml", async (quoteStyle) => {
    const { home, cleanup } = createTempHome();
    try {
      const configPath = path.join(home, ".codex", "config.toml");
      const stopKey = `${configPath}:stop:0:0`;
      const subagentKey = `${configPath}:subagent_stop:0:0`;
      const stopState = `[hooks.state.${quoteStyle === "双引号" ? JSON.stringify(stopKey) : `'${stopKey}'`}]`;
      const subagentState = `[hooks.state.${quoteStyle === "双引号" ? JSON.stringify(subagentKey) : `'${subagentKey}'`}]`;
      const pluginState = "[hooks.state.'plugin@example:hooks/hooks.json:stop:0:0']\ntrusted_hash = \"sha256:plugin\"\ntrusted_content_hash = \"sha256:content\"";
      writeCodexConfigToml(home, [
        "[tui]",
        'notifications = ["agent-turn-complete"]',
        "",
        "[[hooks.Stop]]",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "node codexflow_lifecycle_notify.cjs"',
        "",
        "[[hooks.SubagentStop]]",
        "[[hooks.SubagentStop.hooks]]",
        'type = "command"',
        'command = "node codexflow_lifecycle_notify.cjs"',
        "",
        pluginState,
        "",
        stopState,
        'trusted_hash = "sha256:old"',
        "",
        quoteStyle === "混合引号" ? `[hooks.state.${JSON.stringify(stopKey)}]` : stopState,
        'trusted_hash = "sha256:duplicate"',
        "",
        subagentState,
        'trusted_hash = "sha256:old"',
        "",
      ].join("\n"));

      const mod = await loadConfigModule("codex 0.133.0");
      await mod.ensureAllCodexNotifications();
      const first = readCodexConfigToml(home);
      await mod.ensureAllCodexNotifications();

      const body = readCodexConfigToml(home);
      expect(body).toBe(first);
      expect(body).toContain(pluginState);
      expect((body.match(/\[hooks\.state\./g) || []).length).toBe(4);
      expect((body.match(/:stop:0:0"/g) || []).length).toBe(1);
      expect((body.match(/:subagent_stop:0:0"/g) || []).length).toBe(1);
      expect(body).not.toContain("sha256:duplicate");
    } finally {
      cleanup();
    }
  });

  it.each(["双引号", "单引号"])("新版 Codex：清理 lifecycle hook state 时保留%s用户自定义 hook state", async (quoteStyle) => {
    const { home, cleanup } = createTempHome();
    try {
      const configPath = path.join(home, ".codex", "config.toml");
      const userKey = `${configPath}:stop:0:0`;
      const codexFlowKey = `${configPath}:stop:1:0`;
      const userStopState = `[hooks.state.${quoteStyle === "双引号" ? JSON.stringify(userKey) : `'${userKey}'`}]`;
      const codexFlowStopState = `[hooks.state.${quoteStyle === "双引号" ? JSON.stringify(codexFlowKey) : `'${codexFlowKey}'`}]`;
      writeCodexConfigToml(home, [
        "[[hooks.Stop]]",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "node user_stop.js"',
        "",
        "[[hooks.Stop]]",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "node codexflow_lifecycle_notify.cjs"',
        "",
        userStopState,
        'trusted_hash = "sha256:user"',
        "",
        codexFlowStopState,
        'trusted_hash = "sha256:old-codexflow"',
        "",
      ].join("\n"));

      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();

      const body = readCodexConfigToml(home);
      expect(body).toContain('command = "node user_stop.js"');
      expect(body).toContain(userStopState);
      expect(body).toContain('trusted_hash = "sha256:user"');
      expect(body).not.toContain("sha256:old-codexflow");
      expect((body.match(/\[\[hooks\.Stop\]\]/g) || []).length).toBe(2);
      expect((body.match(/\[hooks\.state\./g) || []).length).toBe(2);
    } finally {
      cleanup();
    }
  });

  it.each(["双引号", "单引号"])("新版 Codex：删除旧 lifecycle hook 后同步重排%s用户 hook state 索引", async (quoteStyle) => {
    const { home, cleanup } = createTempHome();
    try {
      const configPath = path.join(home, ".codex", "config.toml");
      const codexFlowKey = `${configPath}:stop:0:0`;
      const userKey = `${configPath}:stop:1:0`;
      const codexFlowStopState = `[hooks.state.${quoteStyle === "双引号" ? JSON.stringify(codexFlowKey) : `'${codexFlowKey}'`}]`;
      const userStopState = `[hooks.state.${quoteStyle === "双引号" ? JSON.stringify(userKey) : `'${userKey}'`}]`;
      const remappedUserStopState = `[hooks.state.${JSON.stringify(`${configPath}:stop:0:0`)}]`;
      writeCodexConfigToml(home, [
        "[[hooks.Stop]]",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "node codexflow_lifecycle_notify.cjs"',
        "",
        "[[hooks.Stop]]",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "node user_stop.js"',
        "",
        codexFlowStopState,
        'trusted_hash = "sha256:old-codexflow"',
        "",
        userStopState,
        'trusted_hash = "sha256:user"',
        "",
      ].join("\n"));

      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();

      const body = readCodexConfigToml(home);
      expect(body).toContain('command = "node user_stop.js"');
      expect(body).toContain(remappedUserStopState);
      expect(body).toContain('trusted_hash = "sha256:user"');
      expect(body).not.toContain("sha256:old-codexflow");
      expect((body.match(/\[hooks\.state\./g) || []).length).toBe(2);
      expect((body.match(/:stop:1:0"/g) || []).length).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("新版 Codex 但未到 SubagentStop 版本：仅写 Stop hook", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expect(body).toContain("[[hooks.Stop]]");
      expect(body).not.toContain("[[hooks.SubagentStop]]");
      expect(body).not.toContain("[[hooks.UserPromptSubmit]]");
      expect(body).not.toContain("notify = ");
    } finally {
      cleanup();
    }
  });

  it("Codex 0.117 起注册提交钩子，重复维护保留用户钩子与信任状态，降级时清理自身钩子", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const configPath = path.join(home, ".codex", "config.toml");
      const userState = `[hooks.state.${JSON.stringify(`${configPath}:user_prompt_submit:0:0`)}]`;
      writeCodexConfigToml(home, [
        "[[hooks.UserPromptSubmit]]", "[[hooks.UserPromptSubmit.hooks]]",
        'type = "command"', 'command = "node user_submit.js"', "",
        userState, 'trusted_hash = "sha256:user"', "",
      ].join("\n"));
      const mod = await loadConfigModule("codex 0.117.0");
      await mod.ensureAllCodexNotifications();
      const first = readCodexConfigToml(home);
      await mod.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(first);
      expect(first).toContain('command = "node user_submit.js"');
      expect(first).toContain(userState);
      expect(first).toContain('trusted_hash = "sha256:user"');
      expect((first.match(/\[\[hooks\.UserPromptSubmit\]\]/g) || []).length).toBe(2);
      expect((first.match(/:user_prompt_submit:1:0"/g) || []).length).toBe(1);

      const scriptPath = path.join(home, ".codex", "codexflow_lifecycle_notify.cjs");
      for (const extra of [{}, { agent_id: "child" }, { agent_type: "worker" }]) {
        const result = spawnSync(process.execPath, [scriptPath], {
          input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "session-example", turn_id: "turn-example", prompt: "不应写入通知", ...extra }),
          env: { ...process.env, CODEXFLOW_NOTIFY_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
        });
        expect(result.status).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ continue: true, suppressOutput: true });
      }
      expect(fs.existsSync(path.join(home, ".codex", "codexflow_after_agent_notify.jsonl"))).toBe(false);
      const event = JSON.parse(fs.readFileSync(path.join(home, ".codex", "codexflow_start_notify.jsonl"), "utf8").trim());
      expect(event).toMatchObject({ notificationKind: "started", tabId: "tab-example", threadId: "session-example", turnId: "turn-example", preview: "" });
      expect(event).not.toHaveProperty("prompt");
      const stopped = spawnSync(process.execPath, [scriptPath], {
        input: JSON.stringify({ hook_event_name: "Stop", session_id: "session-example", turn_id: "turn-example", last_assistant_message: "已完成检查" }),
        env: { ...process.env, CODEXFLOW_NOTIFY_TAB_ID: "tab-example" }, encoding: "utf8", timeout: 5000,
      });
      expect(stopped.status).toBe(0);
      const completion = JSON.parse(fs.readFileSync(path.join(home, ".codex", "codexflow_after_agent_notify.jsonl"), "utf8").trim());
      expect(completion).toMatchObject({ hookEventName: "Stop", completionKind: "agent", preview: "已完成检查" });
      expect(completion).not.toHaveProperty("notificationKind");

      const unknown = await loadConfigModule("codex unknown");
      await unknown.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(first);

      const downgraded = await loadConfigModule("codex 0.116.0");
      await downgraded.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expect((body.match(/\[\[hooks\.UserPromptSubmit\]\]/g) || []).length).toBe(1);
      expect(body).toContain(userState);
      expect(body).not.toContain(":user_prompt_submit:1:0");
    } finally {
      cleanup();
    }
  });

  it("版本探测失败但已有 lifecycle hook：保留 hooks 并移除旧 notify", async () => {
    const { home, cleanup } = createTempHome();
    try {
      writeCodexConfigToml(home, [
        'notify = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\\\Users\\\\example\\\\.codex\\\\codexflow_after_agent_notify.ps1"]',
        "",
        "[[hooks.Stop]]",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "node C:\\\\Users\\\\example\\\\.codex\\\\codexflow_lifecycle_notify.cjs"',
        "",
        "[[hooks.SubagentStop]]",
        "[[hooks.SubagentStop.hooks]]",
        'type = "command"',
        'command = "node C:\\\\Users\\\\example\\\\.codex\\\\codexflow_lifecycle_notify.cjs"',
        "",
      ].join("\n"));

      const mod = await loadConfigModule("codex unknown");
      await mod.ensureAllCodexNotifications();

      const body = readCodexConfigToml(home);
      expect(body).toContain("[[hooks.Stop]]");
      expect(body).toContain("[[hooks.SubagentStop]]");
      expect(body).toContain("codexflow_lifecycle_notify.cjs");
      expect(body).not.toContain("[[hooks.UserPromptSubmit]]");
      expect(body).not.toContain("codexflow_after_agent_notify.ps1");
      expect(body).not.toContain("notify = ");
    } finally {
      cleanup();
    }
  });

  it("空配置：补齐 [tui] notifications + notification_method=osc9", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const mod = await loadConfigModule();
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expect(body).toContain("[tui]");
      expect(body).toContain('notification_method = "osc9"');
      expect(body).toContain('notifications = ["agent-turn-complete", "approval-requested", "plan-mode-prompt", "async-question"]');
      expectRootNotifyCommand(body);
      expectNotifyScriptFileName(body);
      const script = readCodexNotifyScript(home);
      expect(script).toContain("CODEXFLOW_NOTIFY_TAB_ID");
      expect(script).toContain("agent-turn-complete");
      expect(script).toContain("previewEscapedWhitespace");
      expect(script).toMatch(/IsNullOrWhiteSpace\(\$TabId\)|case "\$TAB_ID" in \*\[!\[:space:\]\]\*\) ;; \*\) exit 0 ;; esac/);
    } finally {
      cleanup();
    }
  });

  it("root dotted：更新 tui.notifications 并强制 tui.notification_method=osc9（不追加 [tui]）", async () => {
    const { home, cleanup } = createTempHome();
    try {
      writeCodexConfigToml(home, [
        'tui.notifications = ["foo"]',
        'tui.notification_method = "auto"',
        "",
      ].join("\n"));
      const mod = await loadConfigModule();
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expect(body).not.toContain("[tui]");
      expect(body).toContain('tui.notification_method = "osc9"');
      expect(body).toContain('tui.notifications = ["foo", "agent-turn-complete", "approval-requested", "plan-mode-prompt", "async-question"]');
      expect((body.match(/tui\.notifications\s*=/g) || []).length).toBe(1);
      expect((body.match(/tui\.notification_method\s*=/g) || []).length).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("root dotted + 其它 section：补齐 method 时必须插在首个 section 之前", async () => {
    const { home, cleanup } = createTempHome();
    try {
      writeCodexConfigToml(home, [
        'tui.notifications = ["agent-turn-complete"]',
        "",
        "[other]",
        'foo = "bar"',
        "",
      ].join("\n"));
      const mod = await loadConfigModule();
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      const idxMethod = body.indexOf('tui.notification_method = "osc9"');
      const idxOther = body.indexOf("[other]");
      expect(idxMethod).toBeGreaterThanOrEqual(0);
      expect(idxOther).toBeGreaterThanOrEqual(0);
      expect(idxMethod).toBeLessThan(idxOther);
      expect(body).not.toContain("[tui]");
    } finally {
      cleanup();
    }
  });

  it("同时存在 [tui] 与 root dotted：移除重复 dotted，并合并 notifications 到 [tui]", async () => {
    const { home, cleanup } = createTempHome();
    try {
      writeCodexConfigToml(home, [
        'tui.notifications = ["x"]',
        'tui.notification_method = "auto"',
        "",
        "[tui]",
        'notifications = ["y"]',
        "",
      ].join("\n"));
      const mod = await loadConfigModule();
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expect(body).toContain("[tui]");
      expect(body).toContain('notification_method = "osc9"');
      expect(body).toContain('notifications = ["y", "x", "agent-turn-complete", "approval-requested", "plan-mode-prompt", "async-question"]');
      expect(body).not.toContain("tui.notifications");
      expect(body).not.toContain("tui.notification_method");
      expect((body.match(/\bnotifications\s*=/g) || []).length).toBe(1);
      expect((body.match(/\bnotification_method\s*=/g) || []).length).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("已有 root notify：替换为 CodexFlow notify 命令并去重", async () => {
    const { home, cleanup } = createTempHome();
    try {
      writeCodexConfigToml(home, [
        'notify = ["echo", "foo"]',
        'notify = ["echo", "bar"]',
        "",
        "[tui]",
        'notifications = ["agent-turn-complete"]',
        'notification_method = "osc9"',
        "",
      ].join("\n"));
      const mod = await loadConfigModule();
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expectRootNotifyCommand(body);
      expectNotifyScriptFileName(body);
      expect(body).not.toContain('notify = ["echo", "foo"]');
      expect((body.match(/\bnotify\s*=/g) || []).length).toBe(1);
    } finally {
      cleanup();
    }
  });

  it("Windows notify 脚本：保留 last-assistant-message 原始转义并显式标记 escaped whitespace", async () => {
    await withMockedPlatform("win32", async () => {
      const { home, cleanup } = createTempHome();
      try {
        const mod = await loadConfigModule();
        await mod.ensureAllCodexNotifications();
        const body = readCodexConfigToml(home);
        expectRootNotifyCommand(body);
        expectNotifyScriptFileName(body);
        const script = readCodexNotifyScriptByName(home, "codexflow_after_agent_notify.ps1");
        expect(script).toContain("$PreviewEscapedWhitespace = $true");
        expect(script).toContain("$RawPayload -match");
        expect(script).toContain("last-assistant-message");
        expect(script).toContain("thread-id");
        expect(script).toContain("turn-id");
        expect(script).toContain("CODEX_SQLITE_HOME");
        expect(script).toContain("threadId = $ThreadId");
        expect(script).toContain("sqliteHome = $SqliteHome");
        expect(script).toContain("$Preview = $Preview.Trim()");
        expect(script).not.toContain('-replace "\\s+"');
      } finally {
        cleanup();
      }
    });
  });

  it("Shell notify 脚本：使用转义安全的提取逻辑保留带引号的 JSON 字符串片段", async () => {
    await withMockedPlatform("linux", async () => {
      const { home, cleanup } = createTempHome();
      try {
        const mod = await loadConfigModule();
        await mod.ensureAllCodexNotifications();
        const script = readCodexNotifyScriptByName(home, "codexflow_after_agent_notify.sh");
        expect(script).toContain('json_string_field "last-assistant-message"');
        expect(script).toContain('json_string_field "thread-id"');
        expect(script).toContain('json_string_field "turn-id"');
        expect(script).toContain("CODEX_SQLITE_HOME");
        expect(script).toContain('"threadId":"%s"');
        expect(script).toContain('out = out "\\\\" ch');
        expect(script).toContain("sed -e '1s/^[[:space:]]*//' -e '$s/[[:space:]]*$//'");
        expect(script).not.toContain("tr '\\r\\n\\t' '   '");
      } finally {
        cleanup();
      }
    });
  });
});
