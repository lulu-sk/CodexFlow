import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "smol-toml";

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
async function loadConfigModule(versionOutput = "codex 0.115.0"): Promise<typeof import("./config")> {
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
  vi.doMock("../shells", async (importOriginal) => ({
    ...await importOriginal<typeof import("../shells")>(),
    resolveWindowsShell: vi.fn(async () => ({ command: "pwsh.exe" })),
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
  it.each([
    ["codex-cli 0.155.0", false],
    ["codex-cli 0.156.0", true],
    ["codex-cli 0.177.3", true],
    ["", undefined],
  ])("根据 CLI 版本确定自管历史首尾跳转能力（%s）", async (version, expected) => {
    const { probeCodexTranscriptJump } = await loadConfigModule(version);
    expect((await probeCodexTranscriptJump("codex", { terminal: "windows", env: {} }))?.supported).toBe(expected);
  });

  it.each([
    ["0.179.0", "cmd", true], ["0.177.3", "wsl", true], ["0.170.0", "windows", true],
    ["0.179.0", "wsl", false], ["0.179.0-beta", "windows", false], ["0.180.0", "cmd", false],
  ] as const)("仅报告实测环境的正文限制 %s %s", async (version, terminal, known) => {
    const { probeCodexTranscriptJump } = await loadConfigModule("codex-cli " + version);
    const info = await probeCodexTranscriptJump("codex", { terminal, env: {} });
    expect(info?.maxPromptPoints).toBe(known ? 1_048_576 : undefined);
  });

  it("自定义包装命令使用屏幕判断，避免误用 PATH 中的版本", async () => {
    const { probeCodexTranscriptJump } = await loadConfigModule("codex-cli 0.177.3");
    expect(await probeCodexTranscriptJump("custom-codex", { terminal: "windows", env: {} })).toBeUndefined();
    expect(await probeCodexTranscriptJump("RUNTIME=alternate codex", { terminal: "wsl", env: {} })).toBeUndefined();
  });

  it("版本探测与终端共用发行版、工作目录和环境", async () => {
    const { probeCodexTranscriptJump } = await loadConfigModule("codex-cli 0.177.3");
    const { execFile } = await import("node:child_process");
    const env = { TERM: "xterm-256color" };
    await withMockedPlatform("win32", async () => {
      await probeCodexTranscriptJump("codex", { terminal: "wsl", cwd: "/example", env });
      expect(execFile).toHaveBeenLastCalledWith("wsl.exe", ["--cd", "/example", "--", "bash", "-lc", "codex --version"],
        expect.objectContaining({ env }), expect.any(Function));
      await probeCodexTranscriptJump('"C:\\example bin\\codex.exe"', { terminal: "pwsh", cwd: "C:\\example", env });
      expect(execFile).toHaveBeenLastCalledWith("C:\\example bin\\codex.exe", ["--version"],
        expect.objectContaining({ cwd: "C:\\example", env }), expect.any(Function));
      await probeCodexTranscriptJump("codex", { terminal: "pwsh", cwd: "C:\\example", env });
      expect(execFile).toHaveBeenLastCalledWith("pwsh.exe", ["-NoLogo", "-Command", "& 'codex' '--version'"],
        expect.objectContaining({ cwd: "C:\\example", env }), expect.any(Function));
    });
  });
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

  it.runIf(process.platform === "win32")("同一事件的绝对路径和裸 node 只迁移一次，保留用户命令、禁用状态和索引", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const dir = path.join(home, ".codex");
      const script = path.join(dir, "codexflow_lifecycle_notify.cjs");
      const config = path.join(dir, "config.toml");
      const events = [["Stop", "stop"], ["UserPromptSubmit", "user_prompt_submit"], ["SubagentStop", "subagent_stop"]];
      const user = `node "${path.join(home, "other", path.basename(script))}"`;
      const pinned = `"${path.join(home, "runtime bin", "node.exe")}" "${script}"`;
      const bare = `node "${script}"`;
      const original = events.flatMap(([name, key]) => [
        ...[[pinned, bare], [user], [bare]].flatMap(commands => [
          `[[hooks.${name}]]`,
          ...commands.flatMap(command => [`[[hooks.${name}.hooks]]`, 'type = "command"', `command = ${JSON.stringify(command)}`, ""]),
        ]),
        `[hooks.state.${JSON.stringify(`${config}:${key}:0:0`)}]`, "enabled = false",
        `[hooks.state.${JSON.stringify(`${config}:${key}:1:0`)}]`, 'trusted_hash = "sha256:user"',
        `[hooks.state.${JSON.stringify(`${config}:${key}:2:0`)}]`, 'trusted_hash = "sha256:old"', "",
      ]);
      writeCodexConfigToml(home, original.join("\n"));
      const mod = await loadConfigModule("codex 0.178.0");
      await mod.ensureAllCodexNotifications();
      const first = readCodexConfigToml(home);
      await mod.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(first);
      const { hooks } = parse(first) as { hooks: Record<string, { hooks: { command: string }[] }[]> & { state: Record<string, unknown> } };
      for (const [name, key] of events) {
        expect(hooks[name]).toHaveLength(2);
        expect(hooks[name][0].hooks[0].command).toBe(user);
        expect(hooks[name][1].hooks).toHaveLength(1);
        expect(hooks[name][1].hooks[0].command).toContain("ELECTRON_RUN_AS_NODE");
        expect(hooks.state[`${config}:${key}:0:0`]).toEqual({ trusted_hash: "sha256:user" });
        expect(hooks.state[`${config}:${key}:1:0`]).toEqual({ enabled: false, trusted_hash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) });
      }
      expect(Object.keys(hooks.state)).toHaveLength(6);
      const stop = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", hooks.Stop[1].hooks[0].command], {
        input: JSON.stringify({ hook_event_name: "Stop", last_assistant_message: "done" }),
        env: { ...process.env, CODEXFLOW_NOTIFY_TAB_ID: "test", CODEXFLOW_NOTIFY_DIR: dir },
        encoding: "utf8", timeout: 15_000, windowsHide: true,
      });
      expect(stop.error).toBeUndefined();
      expect(stop.status, stop.stderr).toBe(0);
      expect(JSON.parse(stop.stdout)).toEqual({ continue: true, suppressOutput: true });
      expect(JSON.parse(fs.readFileSync(path.join(dir, "codexflow_after_agent_notify.jsonl"), "utf8"))).toMatchObject({ preview: "done" });
    } finally {
      cleanup();
    }
  });

  it("迁移旧的 5 秒同步通知，保留禁用状态并按新超时更新信任", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const config = path.join(home, ".codex", "config.toml");
      const mod = await loadConfigModule("codex 0.180.0");
      await mod.ensureAllCodexNotifications();
      const state = `[hooks.state.${JSON.stringify(`${config}:stop:0:0`)}]`;
      const legacy = readCodexConfigToml(home).replaceAll("timeout = 15", "timeout = 5")
        .replace("timeout = 5", "timeout = 5\nasync = false")
        .replace(state, `${state}\nenabled = false`).replace(/sha256:[a-f0-9]{64}/g, "sha256:old");
      writeCodexConfigToml(home, legacy);
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      const { hooks } = parse(body) as { hooks: Record<string, { hooks: { command: string }[] }[]> & { state: Record<string, unknown> } };
      for (const [name, event_name] of [["Stop", "stop"], ["SubagentStop", "subagent_stop"], ["UserPromptSubmit", "user_prompt_submit"]]) {
        expect(hooks[name]).toHaveLength(1);
        const handler = { async: false, command: hooks[name][0].hooks[0].command, timeout: 15, type: "command" };
        expect(hooks[name][0].hooks.map(hook => ({ async: false, ...hook }))).toEqual([handler]);
        const hash = createHash("sha256").update(JSON.stringify({ event_name, hooks: [handler] })).digest("hex");
        expect(hooks.state[`${config}:${event_name}:0:0`]).toEqual({
          ...(name === "Stop" ? { enabled: false } : {}), trusted_hash: `sha256:${hash}`,
        });
      }
      const older = await loadConfigModule("codex 0.133.0");
      await older.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(body);
    } finally {
      cleanup();
    }
  });

  it("不同实例维护时保留 Codex 已保存的钩子状态和后续设置", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const first = await loadConfigModule("codex 0.133.0");
      await first.ensureAllCodexNotifications();
      const original = readCodexConfigToml(home);
      const configPath = path.join(home, ".codex", "config.toml");
      const stopKey = `${configPath}:stop:0:0`;
      const stopState = `[hooks.state.${JSON.stringify(stopKey)}]`;
      const userSettings = '# 用户维护的技能设置\n[[skills.config]]\npath = "example/SKILL.md"\nenabled = false\n';
      const reviewed = original.replace("timeout = 15", "timeout = 15\nasync = false")
        .replace(stopState, `${userSettings}\n[hooks.state.'${stopKey}']\nenabled = false`);
      expect(reviewed).not.toBe(original);
      writeCodexConfigToml(home, reviewed);

      const second = await loadConfigModule("codex 0.175.0");
      await second.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(reviewed);

      const limited = await loadConfigModule("codex 0.117.0");
      await limited.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(reviewed);

      const old = await loadConfigModule("codex 0.115.0");
      await old.ensureAllCodexNotifications();
      const legacy = readCodexConfigToml(home);
      expect(legacy).toContain(userSettings);
      expect(legacy).toContain(`[hooks.state.'${stopKey}']\nenabled = false`);
      expect(legacy).toContain("[[hooks.SubagentStop]]");
      expect(legacy).toContain('notifications = ["approval-requested", "plan-mode-prompt", "async-question", "agent-turn-complete"]');
      const legacyConfig = parse(legacy) as { notify: [string, ...string[]] };
      expect(legacyConfig.notify.at(-1)).toBe("codexflow-legacy-only");

      const newest = await loadConfigModule("codex 0.175.0");
      await newest.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(legacy);
      await old.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(legacy);

      const [executable, ...args] = legacyConfig.notify;
      const notifyFile = path.join(home, ".codex", "codexflow_after_agent_notify.jsonl");
      const payload = JSON.stringify({ type: "agent-turn-complete", "thread-id": "example-thread", "turn-id": "example-turn" });
      const modernEnv = newest.codexLegacyNotifyEnvironment("pwsh", undefined, "codex resume example");
      const oldEnv = old.codexLegacyNotifyEnvironment("pwsh", undefined, "codex resume example");
      for (const [versionEnv, expected] of [[modernEnv, false], [oldEnv, true]] as const) {
        const run = spawnSync(executable, [...args, payload], {
          cwd: home,
          env: { ...process.env, ...versionEnv, CODEXFLOW_NOTIFY_TAB_ID: "example-tab" },
          encoding: "utf8",
          timeout: 10_000, windowsHide: true,
        });
        expect(run.error).toBeUndefined();
        expect(run.status, run.stderr).toBe(0);
        expect(fs.existsSync(notifyFile)).toBe(expected);
      }
      expect(JSON.parse(fs.readFileSync(notifyFile, "utf8").trim())).toMatchObject({ tabId: "example-tab" });
    } finally {
      cleanup();
    }
  });

  it.each(["'Stop'", '"Stop"'])("按合法表头 %s 计算钩子组索引，避免覆盖用户信任", async (eventName) => {
    const { home, cleanup } = createTempHome();
    try {
      const configPath = path.join(home, ".codex", "config.toml");
      const userState = `[hooks.state.${JSON.stringify(`${configPath}:stop:0:0`)}]\nenabled = false`;
      writeCodexConfigToml(home, [
        `[[hooks . ${eventName}]]`,
        `[[hooks . ${eventName} . hooks]]`,
        'type = "command"',
        'command = "node user_stop.js"',
        "",
        userState,
      ].join("\n"));
      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      const { hooks } = parse(body) as { hooks: { Stop: unknown[] } };
      expect(hooks.Stop).toHaveLength(2);
      expect(body).toContain(userState);
      expect(body).toContain(`[hooks.state.${JSON.stringify(`${configPath}:stop:1:0`)}]`);

      writeCodexConfigToml(home, `\uFEFF${body}`);
      const old = await loadConfigModule("codex 0.115.0");
      await old.ensureAllCodexNotifications();
      const shared = readCodexConfigToml(home);
      expect(shared.startsWith("\uFEFF")).toBe(true);
      const { notify } = parse(shared.slice(1)) as { notify: string[] };
      expect(notify.at(-1)).toBe("codexflow-legacy-only");
    } finally {
      cleanup();
    }
  });

  it.each(["数组表", "行内数组"])("已有%s混合钩子组时保留用户命令，不追加重复的 CodexFlow 钩子", async (style) => {
    const { home, cleanup } = createTempHome();
    try {
      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();
      const original = readCodexConfigToml(home);
      const initial = parse(original) as { hooks: { Stop: { hooks: { command: string }[] }[] } };
      const command = JSON.stringify(initial.hooks.Stop[0].hooks[0].command);
      const mixed = style === "数组表"
        ? original.replace("timeout = 15", 'timeout = 5\n\n[[hooks.Stop.hooks]]\ntype = "command"\ncommand = "node user_stop.js"')
        : original.replace(/\[\[hooks\.Stop\]\][\s\S]*?(?=\[hooks\.state\.)/, `[hooks]\nStop = [{ hooks = [{ type = "command", command = ${command}, timeout = 5 }, { type = "command", command = "node user_stop.js" }] }]\n\n`);
      writeCodexConfigToml(home, mixed);
      await mod.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(mixed);
      const { hooks } = parse(mixed) as { hooks: { Stop: { hooks: unknown[] }[] } };
      expect(hooks.Stop).toHaveLength(1);
      expect(hooks.Stop[0].hooks).toHaveLength(2);
    } finally {
      cleanup();
    }
  });

  it.each(["timeout = 30", "timeout = 5\nasync = true"])("同一脚本带有用户自定义选项 %s 时不重建或追加钩子", async (options) => {
    const { home, cleanup } = createTempHome();
    try {
      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();
      const custom = readCodexConfigToml(home)
        .replace(/^command = .+$/m, 'command = "node codexflow_lifecycle_notify.cjs"')
        .replace("timeout = 15", options);
      writeCodexConfigToml(home, custom);
      await mod.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(custom);
    } finally {
      cleanup();
    }
  });

  it("候选配置与现有状态表冲突时跳过整次写入", async () => {
    const { home, cleanup } = createTempHome();
    try {
      const configPath = path.join(home, ".codex", "config.toml");
      const original = `[hooks.state.${JSON.stringify(`${configPath}:stop:0:0`)}]\nenabled = false\n`;
      writeCodexConfigToml(home, original);
      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(original);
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
        "enabled = false",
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
      expect(body).toContain(`[hooks.state.${JSON.stringify(stopKey)}]\nenabled = false`);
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
      const secondUserStopState = `[hooks.state.${JSON.stringify(`${configPath}:stop:1:1`)}]`;
      const remappedSecondUserStopState = `[hooks.state.${JSON.stringify(`${configPath}:stop:0:1`)}]`;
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
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "node user_stop_second.js"',
        "",
        codexFlowStopState,
        'trusted_hash = "sha256:old-codexflow"',
        "",
        userStopState,
        'trusted_hash = "sha256:user"',
        "",
        secondUserStopState,
        'trusted_hash = "sha256:user-second"',
        "",
      ].join("\n"));

      const mod = await loadConfigModule("codex 0.116.0");
      await mod.ensureAllCodexNotifications();

      const body = readCodexConfigToml(home);
      expect(body).toContain('command = "node user_stop.js"');
      expect(body).toContain(remappedUserStopState);
      expect(body).toContain(`${remappedSecondUserStopState}\ntrusted_hash = "sha256:user-second"`);
      expect(body).not.toContain(secondUserStopState);
      expect(body).toContain('trusted_hash = "sha256:user"');
      expect(body).not.toContain("sha256:old-codexflow");
      expect((body.match(/\[hooks\.state\./g) || []).length).toBe(3);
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

  it("Codex 0.117 起注册提交钩子，共用配置的旧版保留已安装的钩子", async () => {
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
      const notifyDir = path.join(home, "notices");
      const notifyFile = path.join(notifyDir, "codexflow_after_agent_notify.jsonl");
      for (const [scenario, lineCount] of [["新建目录", 1], ["追加", 2], ["超限", 1]] as const) {
        if (scenario === "超限") fs.writeFileSync(notifyFile, "x".repeat(512 * 1024 + 1));
        const stopped = spawnSync(process.execPath, [scriptPath], {
          input: JSON.stringify({ hook_event_name: "Stop", session_id: "session-example", turn_id: "turn-example", last_assistant_message: "已完成检查" }),
          env: { ...process.env, CODEXFLOW_NOTIFY_TAB_ID: "tab-example", CODEXFLOW_NOTIFY_DIR: notifyDir }, encoding: "utf8", timeout: 5000,
        });
        expect(stopped.status).toBe(0);
        const lines = fs.readFileSync(notifyFile, "utf8").trim().split("\n");
        expect(lines).toHaveLength(lineCount);
        const completion = JSON.parse(lines.at(-1)!);
        expect(completion).toMatchObject({ hookEventName: "Stop", completionKind: "agent", preview: "已完成检查" });
        expect(completion).not.toHaveProperty("notificationKind");
      }

      const unknown = await loadConfigModule("codex unknown");
      await unknown.ensureAllCodexNotifications();
      expect(readCodexConfigToml(home)).toBe(first);

      const downgraded = await loadConfigModule("codex 0.116.0");
      await downgraded.ensureAllCodexNotifications();
      const body = readCodexConfigToml(home);
      expect((body.match(/\[\[hooks\.UserPromptSubmit\]\]/g) || []).length).toBe(2);
      expect(body).toContain(userState);
      expect(body).toBe(first);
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
      expect(body.match(/codexflow_lifecycle_notify\.cjs/g)).toHaveLength(2);
      expect(body).not.toContain("ELECTRON_RUN_AS_NODE");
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
