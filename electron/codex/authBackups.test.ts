import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { app } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexAccountReadError, CodexBridge, type CodexAccountInfo } from "./bridge";
import * as backups from "./authBackups";
import { publishAuthFile } from "../providers/authReplace";
import { authTestHelperPath } from "../providers/authTestHelper";
import { codexLoginSource, createIsolatedCodexLogin } from "./isolatedLogin";
import { accountId } from "../providers/accountStore";
import { grokAccounts } from "../grok/accounts";
import { runGrokCli } from "../grok/cli";
import { inspectOfficialLogin, isUsageAuthProvider, usesProviderApiKey } from "../providers/usageAuth";
import { prepareClaudeLaunch } from "../claude/launch";
import { geminiPowerShellCommand } from "../shells";
import { isUsageRuntimeCurrent, resolveUsageRuntime } from "../providers/usageHistory";
import { refreshWindowsEnvironment } from "../windowsPathEnvironment";

const storage = vi.hoisted(() => ({
  available: true,
  encrypt: vi.fn((value: string) => Buffer.from(value, "utf8").reverse()),
  decrypt: vi.fn((value: Buffer) => value.reverse().toString("utf8")),
}));
vi.mock("electron", async importOriginal => ({
  ...await importOriginal<typeof import("electron")>(),
  safeStorage: {
    isEncryptionAvailable: () => storage.available,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: storage.encrypt,
    decryptString: storage.decrypt,
  },
}));
const wslMocks = vi.hoisted(() => ({ execInWslAsync: vi.fn(), uncToWsl: vi.fn(), listDistrosAsync: vi.fn() }));
const daemonCommand = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async importOriginal => ({
  execFile: daemonCommand, execFileSync: vi.fn(), spawn: (await importOriginal<typeof import("node:child_process")>()).spawn,
}));
vi.mock("../log", () => ({ perfLogger: { log: vi.fn(), time: (_name: string, work: () => unknown) => work() } }));
vi.mock("../wsl", () => wslMocks);
vi.mock("../grok/cli", () => ({ runGrokCli: vi.fn(), probeGrokLogin: async () => "legacy" }));
vi.mock("../windowsPathEnvironment", () => ({
  refreshWindowsEnvironment: vi.fn(),
  get windowsHelperPath() { return authTestHelperPath; },
}));
import { applyCodexAuthBackupAsync, beforeCodexLoginAsync, deleteCodexAuthBackupAsync, getCodexAuthBackupUsageAsync, listCodexAuthBackupsAsync, preserveCodexAuthBeforeSwitchAsync, resolveCodexAccountSignature, resolveCodexAuthJsonPathAsync, upsertCodexAuthBackupAsync } from "./authBackups";

let tempRoot: string;

/** 只在测试中按模拟密钥库规则解开应用自己的密文，确认未写入明文登录文件。 */
async function readSavedLogin(file: string): Promise<string> {
  const text = await fs.readFile(file, "utf8");
  expect(text).not.toContain("access_token");
  const encoded = JSON.parse(text);
  expect(typeof encoded).toBe("string");
  return Buffer.from(encoded, "base64").reverse().toString("utf8");
}

/** 生成可验证身份的隔离认证文件，不使用真实令牌。 */
function authContent(accountId = "account-test", userId = "user-test", exp?: number, plan = "plus"): string {
  const token = `header.${Buffer.from(JSON.stringify({
    email: "user@example.test", exp,
    "https://api.openai.com/auth": { chatgpt_account_id: accountId, chatgpt_user_id: userId, chatgpt_plan_type: plan },
  })).toString("base64url")}.signature`;
  return JSON.stringify({ tokens: { access_token: token, id_token: token, account_id: accountId } });
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-auth-backup-"));
  storage.available = true;
  storage.encrypt.mockClear();
  storage.decrypt.mockClear();
  vi.spyOn(app, "getPath").mockReturnValue(path.join(tempRoot, "app-data"));
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("测试默认离线")));
  vi.stubEnv("CODEX_HOME", path.join(tempRoot, "codex-home"));
  vi.mocked(refreshWindowsEnvironment).mockReset().mockImplementation(async () => ({ CODEX_HOME: process.env.CODEX_HOME }));
  wslMocks.execInWslAsync.mockReset();
  wslMocks.uncToWsl.mockReset();
  wslMocks.listDistrosAsync.mockReset();
});
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  await fs.rm(tempRoot, { recursive: true, force: true });
});

/** 准备两个同用户、不同工作区的假登录，所有凭据均位于本次测试的临时目录。 */
async function prepareSwitch() {
  const target = path.join(tempRoot, "auth.json");
  const source = path.join(tempRoot, "source-auth.json");
  const next: CodexAccountInfo = { authMode: "chatgpt", accountId: "account-test", userId: "user-test", email: "user@example.test", plan: "plus" };
  const current = { ...next, accountId: "current" };
  const original = authContent(current.accountId);
  const content = "\uFEFF" + authContent();
  await fs.writeFile(source, content, "utf8");
  await fs.writeFile(target, original, "utf8");
  const saved = await upsertCodexAuthBackupAsync({
    runtimeKey: "native", authJsonPath: source, signature: resolveCodexAccountSignature(next).signature,
    status: "signed_in", ...next, reason: "test",
  });
  if (!saved.ok) throw new Error(saved.error);
  const args = {
    runtimeKey: "native", backupId: saved.item.id, targetAuthJsonPath: target,
    expected: current,
    isCurrentRuntime: vi.fn(() => true),
    canUseSubscription: vi.fn(async () => true),
    getAccountInfo: vi.fn<(refreshToken?: boolean) => Promise<CodexAccountInfo>>().mockResolvedValueOnce(current).mockResolvedValue(next),
    preserveCurrent: vi.fn((info: CodexAccountInfo, localOnly = false) => preserveCodexAuthBeforeSwitchAsync({
      runtimeKey: "native", authJsonPath: target, localOnly, getAccountInfo: async () => info,
    })),
    resetBridge: vi.fn(),
  };
  return { args, target, original, content, current, next };
}

const signedOut: CodexAccountInfo = { authMode: null, accountId: null, userId: null, email: null, plan: null };

/** 模拟界面和查询进程明确退出，同时保留磁盘状态供各场景单独设置。 */
async function prepareRestore() {
  const fixture = await prepareSwitch();
  fixture.args.getAccountInfo.mockReset().mockResolvedValueOnce(signedOut).mockResolvedValue(fixture.next);
  return { ...fixture, args: { ...fixture.args, expected: null } };
}

describe("账号运行环境跨请求核对", () => {
  it.each([true, false])("恢复备份前检查工作区限制（允许目标 %s）", async allowed => {
    const { first, invoke, request, original, content } = await isolatedHandlers();
    const policy = allowed ? '["current", "account-test"]' : '"current"';
    await fs.writeFile(path.join(first, "config.toml"), "forced_chatgpt_workspace_id = " + policy);
    expect(await invoke("codex.authBackups.apply", request)).toEqual(allowed ? { ok: true } : { ok: false, error: "CODEX_SWITCH_POLICY" });
    expect(await fs.readFile(path.join(first, "auth.json"), "utf8")).toBe(allowed ? content : original);
  });

  it.each([
    'forced_login_method = "api"',
    'profile = "work"\n[profiles.work]\nforced_login_method = "api"',
    'profile = "work"\n[profiles.work]\nforced_chatgpt_workspace_id = "current"',
    'forced_chatgpt_workspace_id = "current"\nprofile = "work"\n[profiles.work]\nforced_chatgpt_workspace_id = "account-test"',
    'forced_chatgpt_workspace_id = ["account-test", 42]',
  ])("已退出时也不能恢复受限账号（%s）", async policy => {
    const { args, target } = await prepareRestore();
    await fs.unlink(target);
    await fs.writeFile(path.join(tempRoot, "config.toml"), policy);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_POLICY" });
    expect(args.getAccountInfo).not.toHaveBeenCalled();
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("恢复时只检查选中的配置档，保留允许的登录方式与工作区", async () => {
    const { args, target, content } = await prepareRestore();
    await fs.unlink(target);
    await fs.writeFile(path.join(tempRoot, "config.toml"), [
      'profile = "personal"', 'forced_login_method = "chatgpt"', '[profiles.personal]',
      'forced_chatgpt_workspace_id = "account-test"', '[profiles.work]', 'forced_login_method = "api"',
    ].join("\n"));
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(await fs.readFile(target, "utf8")).toBe(content);
  });

  it.each(["备份时", "验证时"])("%s工作区限制变化时保留原登录", async stage => {
    const { args, target, original, current, next } = await prepareSwitch();
    args.getAccountInfo.mockReset().mockImplementation(async () => {
      await fs.writeFile(path.join(tempRoot, "config.toml"), 'forced_chatgpt_workspace_id = "current"');
      return stage === "备份时" ? current : next;
    });
    if (stage === "验证时") args.getAccountInfo.mockResolvedValueOnce(current);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: stage === "备份时" ? "CODEX_SWITCH_POLICY" : "CODEX_SWITCH_RESTORED" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("跨进程写锁被占用时停止，检查失败后释放锁，切换验证期间允许续期", async () => {
    const { args, target, original, content, next } = await prepareSwitch();
    const before = Buffer.from(original);
    const after = Buffer.from(content);
    await expect(publishAuthFile("codex", target, after, before, async () => {
      await expect(publishAuthFile("codex", target, after, before)).rejects.toThrow("CODEX_SWITCH_BUSY");
      throw new Error("放弃切换");
    })).rejects.toThrow("放弃切换");
    expect(await fs.readFile(target, "utf8")).toBe(original);
    const refreshed = Buffer.from(authContent("account-test", "user-test", 4_000_000_000));
    args.getAccountInfo.mockImplementation(async () => {
      await publishAuthFile("codex", target, refreshed, after);
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(await fs.readFile(target)).toEqual(refreshed);
  });

  it("退出后恢复也需要两把锁，无法取得第二把锁时不写入登录", async () => {
    const { args, target } = await prepareRestore();
    await fs.unlink(target);
    await fs.mkdir(target + ".lock");
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_LOCK_UNAVAILABLE" });
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(args.resetBridge).not.toHaveBeenCalled();
  });

  it("临时文件在最终核对期间被替换时不发布，保留原登录", async () => {
    const { target, original, content } = await prepareSwitch();
    await expect(publishAuthFile("codex", target, Buffer.from(content), Buffer.from(original), async () => {
      const staged = (await fs.readdir(tempRoot)).find(name => name.startsWith("auth.json.tmp-"))!;
      await fs.writeFile(path.join(tempRoot, staged), authContent("another"));
    })).rejects.toThrow("CODEX_SWITCH_ACCOUNT_CHANGED");
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(await fs.readdir(tempRoot)).not.toContainEqual(expect.stringContaining(".tmp-"));
  });

  it.each([false, true])("最后一次读取后外部续期也保留新凭据（回滚 %s）", async rollback => {
    const { args, target, content, original, current, next } = await prepareSwitch();
    if (rollback) args.getAccountInfo.mockResolvedValue(current);
    const refreshed = authContent(rollback ? next.accountId! : current.accountId, "user-test", 4_000_000_000);
    const read = fs.readFile;
    let renewed = false;
    // 模拟忽略文件锁的外部工具，在主进程最后一次读取与系统替换之间续期。
    vi.spyOn(fs, "readFile").mockImplementation(async (file, options) => {
      const data = await read(file, options);
      if (file === target && !renewed && data.toString() === (rollback ? content : original)
        && (await fs.readdir(tempRoot)).some(name => name.startsWith(path.basename(target) + ".tmp-"))) {
        await fs.writeFile(target + ".other", refreshed);
        await fs.rename(target + ".other", target);
        renewed = true;
      }
      return data;
    });
    const result = await applyCodexAuthBackupAsync(args);
    expect(renewed).toBe(true);
    expect(result).toEqual({ ok: false, error: rollback ? "CODEX_SWITCH_RECOVERY_REQUIRED" : "CODEX_SWITCH_ACCOUNT_CHANGED" });
    expect(await fs.readFile(target, "utf8")).toBe(refreshed);
    expect(await fs.readdir(tempRoot)).not.toContainEqual(expect.stringContaining(".tmp-"));
  });

  it("隔离登录最后一次读取后有外部登录写入时，保留新登录且不报告成功", async () => {
    const file = path.join(tempRoot, "auth.json");
    const original = Buffer.from("{}");
    const external = authContent("external");
    await fs.writeFile(file, original);
    const read = fs.readFile;
    let changed = false;
    vi.spyOn(fs, "readFile").mockImplementation(async (name, options) => {
      const data = await read(name, options);
      if (name === file && !changed) {
        await fs.writeFile(file + ".other", external);
        await fs.rename(file + ".other", file);
        changed = true;
      }
      return data;
    });
    const runtime = { key: "native", runtimeId: "fixture", authJsonPath: file, options: {} };
    const result = await backups.commitCodexLogin(runtime, original, Buffer.from(authContent()), async () => {});
    expect(changed).toBe(true);
    expect(await read(file, "utf8")).toBe(external);
    expect(result).toEqual({ ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" });
    expect(await fs.readdir(tempRoot)).toEqual(["auth.json"]);
  });

  // 只提取实际账号入口和依赖的函数，避免初始化 Electron、查询真实账号或启动服务。
  let compiled: string;
  /** 保留真实鉴权、备份和写入逻辑，只模拟查询进程、系统环境和启动窗口。 */
  async function isolatedHandlers(platform: "win32" | "linux" = "win32") {
    if (!compiled) {
      const source = await fs.readFile(path.resolve("electron/main.ts"), "utf8");
      const tree = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true);
      const functions = new Set(["deriveCodexBridgeDescriptor", "resolveCodexBridgeTarget", "ensureCodexBridge", "queryCodex",
        "resolveCodexActionRuntime", "resolveCodexQueryRuntime", "isCurrentCodexRuntime", "canReadAccount", "canUseCodexSubscription",
        "resolveProviderRuntimeEnv", "maybeAutoBackupCodexAuthJsonOnAccountRefresh", "handleCodexAuthChange", "resetCodexAccountBridge", "officialLoginSource", "prepareExternalClaudeLaunch"]);
      const body = tree.statements.filter(node => {
        if (ts.isFunctionDeclaration(node)) return functions.has(node.name?.text ?? "");
        if (ts.isVariableStatement(node)) return /^(?:pendingDaemonChecks|preparedCodexLogin|preparedGrokLogins|inspectedCodexDaemons|codexActionBusy)$/.test(node.declarationList.declarations[0].name.getText(tree));
        if (!ts.isExpressionStatement(node) || !ts.isCallExpression(node.expression)) return false;
        const call = node.expression;
        return call.expression.getText(tree) === "ipcMain.handle" && ts.isStringLiteral(call.arguments[0])
          && /^(?:codex\.(?:accountInfo|rateLimit|authBackups\.(?:apply|beforeLogin)|daemon\.(?:inspect|restart))|utils\.openExternalConsole|grok\.usage|providers\.(?:usageAuth|accounts))$/.test(call.arguments[0].text);
      }).map(node => node.getText(tree)).join("\n");
      compiled = ts.transpileModule(body, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    }
    const { args, current, next, original, content } = await prepareSwitch();
    const first = path.join(tempRoot, "first");
    const second = path.join(tempRoot, "second");
    for (const dir of [first, second]) {
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, "auth.json"), original);
    }
    const env: NodeJS.ProcessEnv = { CODEX_HOME: first };
    if (platform === "linux") Object.assign(env, { HOME: tempRoot, BASH_ENV: "./bash-env" });
    vi.mocked(refreshWindowsEnvironment).mockImplementation(async () => ({ ...env }));
    const account = vi.fn(async (file: string) => await fs.readFile(file, "utf8") === content ? next : current);
    const daemon = vi.fn(async (_verify?: (env: NodeJS.ProcessEnv) => Promise<boolean>) => true);
    const launch = vi.fn(async (_file: string, _args: string[], _options: { environment?: NodeJS.ProcessEnv }) => true);
    const resolveWindowsShell = vi.fn(async () => ({ command: "test-shell" }));
    const waitUntilReady = vi.fn(async () => "");
    const release = vi.fn(async (_mode: string | null) => {});
    const wslLaunch = vi.fn(async (_exe: string, _args: string[], _cd: string, _command: string) => ({ launcherArgs: [], waitUntilReady, release, isActive: () => true, dispose: vi.fn() }));
    const codexEngine = { terminal: "pwsh" };
    const otherEngine = { terminal: "wsl", distro: undefined as string | undefined };
    const profiles = { activeId: "" };
    const handlers = new Map<string, Function>();
    const context = {
      ...backups, codexLoginSource, createIsolatedCodexLogin, grokAccounts, accountId, usesProviderApiKey, isUsageAuthProvider, resolveUsageRuntime, isUsageRuntimeCurrent, refreshWindowsEnvironment,
      process: { platform, env: platform === "linux" ? env : {}, cwd: () => tempRoot }, path, DIAG: false, settings: { getSettings: () => ({ terminal: "pwsh" }) },
      resolveProviderRuntimeEnvFromSettings: (_cfg: unknown, id: string) => id === "codex" ? { ...codexEngine } : { ...otherEngine },
      resolveProviderStartupCmdFromSettings: () => "codex",
      canQueryWslRuntime: () => true, isAppWindowRequest: () => true, codexBridges: new Map(),
      CodexBridge: class {
        constructor(_options: unknown, readonly expectedAuthPath: string, readonly expectedWslAuth?: string) {}
        /** 按查询进程绑定的文件返回模拟身份。 */
        getAccountInfo() { return account(this.expectedAuthPath); }
        checkDaemon = daemon;
        dispose = vi.fn(async () => {});
      },
      ipcMain: { handle: (name: string, handler: Function) => handlers.set(name, handler) },
      clearCodexUltrafastCatalogCache: vi.fn(), clearModelCatalogs: vi.fn(), ownership: { tasks: () => [] }, randomUUID: () => "ticket",
      normalizeTerminal: (terminal: string) => terminal, isBuiltInAgentProviderId: () => true, shouldSkipExternalConsoleLaunch: () => false,
      wsl: { normalizeWinPath: (value: string) => value, distroExists: () => true }, createWslExternalConsole: wslLaunch,
      resolveSystemBinary: (file: string) => file, prepareClaudeLaunch, geminiPowerShellCommand,
      inspectOfficialLogin, listAntigravityKeyProfiles: () => profiles, rememberClaudeRuntime: vi.fn(),
      restoreClaudeProxyEnvironment: () => ({}), resolveSystemProxySpec: async () => null,
      resolveWindowsShell, spawnDetachedSafe: launch, WT_VISIBLE_SPAWN_OPTS: {},
    };
    new Function(...Object.keys(context), compiled)(...Object.values(context));
    const event = { sender: { id: 1, isDestroyed: () => false, send: vi.fn() } };
    /** 所有操作来自同一模拟窗口。 */
    const invoke = (name: string, ...params: unknown[]) => handlers.get(name)!(event, ...params);
    const auth = await invoke("providers.usageAuth", "codex", "settings");
    expect(auth).toMatchObject({ ok: true, apiKey: false, runtimeId: expect.stringMatching(/^[a-f0-9]{32}$/) });
    const login = { providerId: "codex", startupCmd: "codex login", source: "accountLogin", winPath: tempRoot };
    const request = { expected: current, runtimeId: auth.runtimeId, id: args.backupId };
    return { invoke, handlers, env, first, second, request, original, content, account, daemon, launch, resolveWindowsShell, login, codexEngine, otherEngine, wslLaunch, release, waitUntilReady, profiles, sender: event.sender, bridges: context.codexBridges };
  }

  /** 从实际列表取得来源，走主进程的备份和启动入口，终端和发行版均为模拟。 */
  async function prepareGrokLogin(terminal = "pwsh", signedOut = false, platform: "win32" | "linux" = "win32") {
    const fixture = await isolatedHandlers(platform);
    const { env, first, invoke, otherEngine } = fixture;
    otherEngine.terminal = terminal;
    const file = path.join(first, "grok.json");
    env.GROK_HOME = first;
    env.GROK_AUTH_PATH = file;
    /** 仅在临时目录写虚构的个人登录。 */
    const writeLogin = (user: string, key = user) => fs.writeFile(file, JSON.stringify({
      "https://auth.x.ai::test": { auth_mode: "oidc", user_id: user, key },
    }));
    if (!signedOut) await writeLogin("a");
    if (terminal === "wsl") {
      wslMocks.listDistrosAsync.mockResolvedValue([{ name: "LinuxA", isDefault: true }]);
      wslMocks.execInWslAsync.mockResolvedValue("HOME_PATH=" + first + "\nAUTH_PATH=" + file + "\nPROXY=");
      wslMocks.uncToWsl.mockReturnValue({ distro: "LinuxA" });
    }
    const list = await invoke("providers.accounts", { providerId: "grok", action: "list" });
    expect(list).toMatchObject({ ok: true, runtimeId: expect.stringMatching(/^[a-f0-9]{32}$/), current: signedOut ? null : expect.any(String) });
    const before = { providerId: "grok", action: "beforeLogin", expected: list.current, runtimeId: list.runtimeId };
    const saved = await invoke("providers.accounts", before);
    expect(saved).toEqual({ ok: true, loginTicket: expect.any(String) });
    const open = { providerId: "grok", startupCmd: "grok login", source: "accountLogin", loginTicket: saved.loginTicket };
    return { ...fixture, file, writeLogin, before, open };
  }

  it.each(["GROK_HOME", "XAI_API_KEY", "GROK_API_KEY", "原目录换账号", "同账号换令牌", "GROK_AUTH_PATH", "终端", "配置密钥"])(
    "Grok 备份后仅变更 %s，主进程拒绝启动窗口且不覆盖外部变更", async change => {
      const { invoke, env, first, second, otherEngine, file, open, launch, writeLogin } = await prepareGrokLogin();
      if (change === "GROK_HOME") env.GROK_HOME = second;
      if (change === "XAI_API_KEY" || change === "GROK_API_KEY") env[change] = "fixture";
      if (change === "原目录换账号") await writeLogin("b");
      if (change === "同账号换令牌") await writeLogin("a", "rotated");
      if (change === "GROK_AUTH_PATH") env.GROK_AUTH_PATH = path.join(second, "grok.json");
      if (change === "终端") otherEngine.terminal = "cmd";
      if (change === "配置密钥") await fs.writeFile(path.join(first, "config.toml"), 'api_key="fixture"');
      const original = await fs.readFile(file);
      expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: false });
      expect(launch).not.toHaveBeenCalled();
      expect(await fs.readFile(file)).toEqual(original);
    });

  it.each(["pwsh", "cmd", "windows"])("Grok 正常登录只允许当前窗口在已备份环境启动一次（%s）", async terminal => {
    const { invoke, handlers, open, launch, env, before, file } = await prepareGrokLogin(terminal);
    const backup = path.join(tempRoot, "app-data", "subscription-accounts", accountId("grok", file) + ".json");
    expect(JSON.parse(await readSavedLogin(backup)).entries[0].id).toBe(before.expected);
    expect(await handlers.get("utils.openExternalConsole")!({ sender: { id: 2 } }, open)).toEqual({ ok: false });
    expect(await invoke("utils.openExternalConsole", { ...open, loginTicket: undefined })).toEqual({ ok: false });
    expect(launch).not.toHaveBeenCalled();
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: true });
    expect(launch).toHaveBeenCalledWith("wt.exe", expect.arrayContaining(["test-shell"]), expect.objectContaining({ environment: env }));
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: false });
    expect(launch).toHaveBeenCalledOnce();
  });

  it.each(["apply", "remove"])("Grok %s 拒绝缺失或过时的页面来源，即使两个目录共用一份登录", async action => {
    const { invoke, writeLogin, env, second, file } = await prepareGrokLogin();
    await writeLogin("b");
    const list = { providerId: "grok", action: "list" };
    const { items, current, runtimeId } = await invoke("providers.accounts", list);
    const original = await fs.readFile(file);
    // 展示备份列表会读取额度，单独统计被拒绝的写操作。
    vi.mocked(fetch).mockClear();
    const request = { providerId: "grok", action, id: items[0].id, expected: current };
    expect(await invoke("providers.accounts", request)).toEqual({ ok: false });
    env.GROK_HOME = second;
    expect(await invoke("providers.accounts", { ...request, runtimeId })).toEqual({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
    const refreshed = await invoke("providers.accounts", list);
    expect(refreshed.runtimeId).not.toBe(runtimeId);
    expect(refreshed.items).toMatchObject([{ id: request.id }]);
    expect(await fs.readFile(file)).toEqual(original);
  });

  it("Grok 过期的授权不能启动窗口，重新备份失败也不沿用旧授权", async () => {
    const { invoke, before, open, launch } = await prepareGrokLogin();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: false });
    const saved = await invoke("providers.accounts", before);
    expect(saved.ok).toBe(true);
    storage.available = false;
    expect(await invoke("providers.accounts", before)).toEqual({ ok: false });
    expect(await invoke("utils.openExternalConsole", { ...open, loginTicket: saved.loginTicket })).toEqual({ ok: false });
    expect(launch).not.toHaveBeenCalled();
  });

  it("仅有 GROK_API_KEY 和新版服务登录时，列表和额度入口都不调用官方工具", async () => {
    const { invoke, env, first, otherEngine } = await isolatedHandlers();
    otherEngine.terminal = "pwsh";
    env.GROK_HOME = first;
    env.GROK_API_KEY = "fixture";
    await fs.writeFile(path.join(first, "auth.json"), JSON.stringify({ "cursor::session": { key: "fixture" } }));
    vi.mocked(runGrokCli).mockReset().mockResolvedValue('{"status":"ok","usedPercent":17}');
    expect(await invoke("providers.accounts", { providerId: "grok", action: "list" })).toEqual({ ok: false });
    expect(await invoke("grok.usage", "settings")).toEqual({ ok: true, apiKey: true });
    expect(runGrokCli).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("Grok 空登录也绑定列表目录，启动前出现新登录不能覆盖", async () => {
    const { invoke, env, first, second, before, writeLogin, launch } = await prepareGrokLogin("pwsh", true);
    env.GROK_HOME = second;
    expect(await invoke("providers.accounts", before)).toEqual({ ok: false });
    env.GROK_HOME = first;
    const saved = await invoke("providers.accounts", before);
    expect(saved.ok).toBe(true);
    await writeLogin("b");
    expect(await invoke("utils.openExternalConsole", { providerId: "grok", source: "accountLogin", startupCmd: "grok login", loginTicket: saved.loginTicket })).toEqual({ ok: false });
    expect(launch).not.toHaveBeenCalled();
  });

  it("Grok 首次启动器失败后新增密钥，禁止回退到另一个启动器", async () => {
    const { invoke, open, env, launch } = await prepareGrokLogin();
    launch.mockImplementationOnce(async () => { env.XAI_API_KEY = "fixture"; return false; });
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: false });
    expect(launch).toHaveBeenCalledOnce();
  });

  it.each(["默认发行版切换", "握手时换账号", "正常"])("Grok WSL 固定已备份的发行版，放行前复核身份（%s）", async action => {
    const { invoke, open, launch, wslLaunch, release, waitUntilReady, writeLogin } = await prepareGrokLogin("wsl");
    if (action === "默认发行版切换") wslMocks.listDistrosAsync.mockResolvedValue([{ name: "LinuxB", isDefault: true }]);
    waitUntilReady.mockImplementation(async () => {
      if (action === "握手时换账号") await writeLogin("b");
      return "LinuxA";
    });
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: action === "正常" });
    if (action === "默认发行版切换") {
      expect(wslLaunch).not.toHaveBeenCalled();
      expect(launch).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
    } else {
      expect(wslLaunch.mock.calls[0][1]).toEqual(["-d", "LinuxA"]);
      expect(release.mock.calls).toEqual([[action === "正常" ? "0" : null]]);
    }
  });

  const officialCommands = { claude: "claude auth login", gemini: "gemini", antigravity: "agy login" };
  const providers = Object.keys(officialCommands) as (keyof typeof officialCommands)[];

  /** 用账号页面实际获取的标识发起登录，所有配置文件都指向临时目录。 */
  async function officialFixture(providerId: keyof typeof officialCommands, terminal: string, platform: "win32" | "linux" = "win32") {
    vi.spyOn(os, "platform").mockReturnValue(platform);
    vi.spyOn(os, "homedir").mockReturnValue(tempRoot);
    const fixture = await isolatedHandlers(platform);
    fixture.otherEngine.terminal = terminal;
    wslMocks.listDistrosAsync.mockResolvedValue([{ name: "LinuxA", isDefault: true }]);
    wslMocks.execInWslAsync.mockResolvedValue("home=" + tempRoot);
    const auth = await fixture.invoke("providers.usageAuth", providerId, "settings");
    expect(auth).toMatchObject({ ok: true, apiKey: false, runtimeId: expect.any(String) });
    const request = { providerId, source: "accountLogin", distro: auth.distro, runtimeId: auth.runtimeId,
      loginHint: "a@example.test", startupCmd: officialCommands[providerId] };
    return { ...fixture, request };
  }

  it.each(providers)("%s 只在页面确认的发行版启动登录，切换默认、指定发行版或本机后均停止", async providerId => {
    const { invoke, otherEngine, wslLaunch, launch, waitUntilReady, release, request } = await officialFixture(providerId, "wsl");
    waitUntilReady.mockResolvedValue("LinuxA");
    expect(await invoke("utils.openExternalConsole", request)).toEqual({ ok: true });
    expect(wslLaunch.mock.calls[0][1]).toEqual(["-d", "LinuxA"]);
    expect(release.mock.calls).toEqual([["0"]]);
    wslMocks.listDistrosAsync.mockResolvedValue([{ name: "LinuxB", isDefault: true }]);
    expect(await invoke("utils.openExternalConsole", request)).toMatchObject({ ok: false });
    otherEngine.distro = "LinuxB";
    expect(await invoke("utils.openExternalConsole", request)).toMatchObject({ ok: false });
    otherEngine.terminal = "pwsh";
    expect(await invoke("utils.openExternalConsole", request)).toMatchObject({ ok: false });
    expect(launch).toHaveBeenCalledOnce();
  });

  it.each(providers)("%s 等待 WSL 登录握手期间改变默认发行版时拒绝放行", async providerId => {
    const { invoke, waitUntilReady, release, request } = await officialFixture(providerId, "wsl");
    waitUntilReady.mockImplementationOnce(async () => {
      wslMocks.listDistrosAsync.mockResolvedValue([{ name: "LinuxB", isDefault: true }]);
      return "LinuxA";
    });
    expect(await invoke("utils.openExternalConsole", request)).toEqual({ ok: false });
    expect(release.mock.calls).toEqual([[null]]);
  });

  it.each(providers.flatMap(provider => ["解析外壳", "首次回退", "二次回退", "正常回退"].map(stage => ({ provider, stage }))))(
    "$provider 在$stage时对最终启动环境重新鉴权", async ({ provider, stage }) => {
      const { invoke, env, launch, request, resolveWindowsShell } = await officialFixture(provider, "pwsh");
      const key = { claude: "ANTHROPIC_API_KEY", gemini: "GEMINI_API_KEY", antigravity: "AGY_LLM_GATEWAY_URL" }[provider];
      resolveWindowsShell.mockImplementationOnce(async () => {
        if (stage === "解析外壳") env[key] = "fixture";
        return { command: "test-shell" };
      });
      launch.mockImplementationOnce(async () => {
        if (stage === "首次回退") env[key] = "fixture";
        return false;
      }).mockImplementationOnce(async () => {
        if (stage === "二次回退") env[key] = "fixture";
        return false;
      });
      expect(await invoke("utils.openExternalConsole", request)).toMatchObject({ ok: stage === "正常回退" });
      expect(launch).toHaveBeenCalledTimes(["解析外壳", "首次回退", "二次回退", "正常回退"].indexOf(stage));
    });

  it.each(providers)("%s 旧页面不能在另一个登录目录或密钥档案启动", async providerId => {
    const { invoke, env, launch, request, second, profiles } = await officialFixture(providerId, "cmd");
    if (providerId === "antigravity") profiles.activeId = "active";
    else env[providerId === "claude" ? "CLAUDE_CONFIG_DIR" : "GEMINI_HOME"] = second;
    expect(await invoke("utils.openExternalConsole", request)).toMatchObject({ ok: false });
    expect(launch).not.toHaveBeenCalled();
  });

  it("缺失来源标识的旧请求不能进入账号写入或登录流程", async () => {
    const { invoke, request, account } = await isolatedHandlers();
    for (const action of ["beforeLogin", "apply"])
      expect(await invoke("codex.authBackups." + action, { ...request, runtimeId: undefined })).toMatchObject({ ok: false });
    expect(account).not.toHaveBeenCalled();
  });

  /** 在主进程真正选中的临时目录内模拟官方授权，成功信号另行发送。 */
  async function openIsolated(shell = "pwsh", policy = "", state: "active" | "signedOut" | "revoked" = "active") {
    vi.spyOn(os, "platform").mockReturnValue(shell === "linux" ? "linux" : "win32");
    const setup = await isolatedHandlers(shell === "linux" ? "linux" : "win32");
    const { invoke, codexEngine, waitUntilReady, first, login, request, launch, wslLaunch, release, account } = setup;
    const file = path.join(first, "auth.json");
    if (policy) await fs.writeFile(path.join(first, "config.toml"), policy);
    if (state === "signedOut") {
      await fs.unlink(file);
      account.mockResolvedValueOnce(signedOut);
    } else if (state === "revoked") {
      setup.original = authContent("current", "user-test", 1);
      await fs.writeFile(file, setup.original);
      account.mockResolvedValueOnce(signedOut);
    }
    if (shell !== "linux") codexEngine.terminal = shell;
    if (shell === "wsl") {
      wslMocks.listDistrosAsync.mockResolvedValue([{ name: "Fixture", isDefault: true }]);
      wslMocks.execInWslAsync.mockImplementation(async (_, cmd: string) => cmd.includes("chmod 700") ? "700" : "home=" + first);
      // 握手未结束时，启动函数还不能清理本次登录目录。
      waitUntilReady.mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, 40));
        expect((await fs.readdir(first)).some(name => name.startsWith(".cf-login-"))).toBe(true);
        return "Fixture";
      });
      request.runtimeId = (await invoke("providers.usageAuth", "codex", "settings")).runtimeId;
    }
    expect(await invoke("codex.authBackups.beforeLogin", { ...request, expected: state === "signedOut" ? null : request.expected })).toEqual({ ok: true });
    expect(await invoke("utils.openExternalConsole", shell === "wsl" ? { ...login, winPath: undefined } : login)).toEqual({ ok: true });
    if (shell === "wsl") expect(release.mock.calls).toEqual([["0"]]);
    const folders = (await fs.readdir(first)).filter(name => name.startsWith(".cf-login-"));
    expect(folders).toHaveLength(1);
    const dir = path.join(first, folders[0]);
    expect(await fs.readdir(dir)).toEqual([]);
    await fs.mkdir(path.join(dir, "running"));
    const args = launch.mock.calls[0][1];
    const command = shell === "wsl" ? wslLaunch.mock.calls[0][3] : shell === "linux" ? args[3]
      : Buffer.from(args.at(-1)!.split(" ").at(-1)!, "base64").toString("utf16le");
    expect(command).toContain(folders[0]);
    expect(command).not.toContain(JSON.parse(setup.original).tokens.access_token);
    if (policy) await fs.writeFile(path.join(dir, "config.toml"), policy);
    const next = JSON.parse(authContent());
    next.tokens.refresh_token = "new-fixture";
    const fresh = path.join(dir, "auth.json");
    await fs.writeFile(fresh, JSON.stringify(next));
    /** 模拟持锁终端。收到确认请求时主进程已写完临时文件。 */
    async function success(beforeReply?: () => Promise<void>) {
      await fs.writeFile(path.join(dir, "success"), "");
      await vi.waitFor(async () => {
        const files = await fs.readdir(dir).catch(() => null);
        if (files) expect(files).toContain("confirm");
      }, { timeout: 2000 });
      if (await fs.stat(dir).catch(() => null)) {
        await beforeReply?.();
        await fs.writeFile(path.join(dir, "locked"), "");
      }
    }
    return { ...setup, file, dir, fresh, next, success };
  }

  it("WSL 延迟握手失败后才清理隔离登录目录", async () => {
    const { invoke, codexEngine, first, login, request, release, waitUntilReady, original } = await isolatedHandlers();
    codexEngine.terminal = "wsl";
    wslMocks.listDistrosAsync.mockResolvedValue([{ name: "Fixture", isDefault: true }]);
    wslMocks.execInWslAsync.mockImplementation(async (_, cmd: string) => cmd.includes("chmod 700") ? "700" : "home=" + first);
    let existedDuringHandshake = false;
    waitUntilReady.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
      existedDuringHandshake = (await fs.readdir(first)).some(name => name.startsWith(".cf-login-"));
      return "OtherFixture";
    });
    request.runtimeId = (await invoke("providers.usageAuth", "codex", "settings")).runtimeId;
    expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    expect(await invoke("utils.openExternalConsole", { ...login, winPath: undefined })).toEqual({ ok: false });
    expect(waitUntilReady).toHaveBeenCalledOnce();
    expect(existedDuringHandshake).toBe(true);
    expect(release).toHaveBeenCalledWith(null);
    expect(await fs.readdir(first)).toEqual(["auth.json"]);
    expect(await fs.readFile(path.join(first, "auth.json"), "utf8")).toBe(original);
  });

  it.each(["pwsh", "cmd", "linux", "wsl"])("%s 官方登录成功后才切到 B，原 A 可立即从加密备份恢复", async shell => {
    const { invoke, account, next, success, dir, file, original, request, bridges, sender } = await openIsolated(shell);
    const oldBridge = bridges.get("native");
    expect(await fs.readFile(file, "utf8")).toBe(original);
    expect(sender.send).not.toHaveBeenCalled();
    const saved = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === "current")!;
    const backup = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + saved.id + ".json");
    expect(await readSavedLogin(backup)).toBe(original);
    await success();
    await vi.waitFor(async () => expect(await fs.readdir(dir)).toContain("applied"));
    expect(await fs.readFile(file, "utf8")).toBe(JSON.stringify(next));
    expect(sender.send.mock.calls).toEqual([["codex:loginComplete"]]);
    expect(await fs.readdir(dir)).not.toContain("auth.json");
    if (shell !== "wsl") expect(oldBridge.dispose).toHaveBeenCalledOnce();
    const active = { ...request.expected, accountId: next.tokens.account_id };
    account.mockResolvedValueOnce(active).mockResolvedValueOnce(active);
    expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: true, info: active, checkDaemon: true });
    expect(await invoke("codex.authBackups.apply", { ...request, expected: active, id: saved.id })).toEqual({ ok: true });
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it.each(["换账号", "续期", "换目录", "新增密钥", "原配置变化", "临时配置变化", "策略禁止工作区", "受管账号", "凭据损坏", "密钥登录", "混合凭据", "新授权含其他会话", "备份删除", "关闭窗口", "超时", "登录未成功"])(
    "等待官方登录时发生%s，保留当前登录并清理临时凭据", async action => {
      const policy = action === "策略禁止工作区" ? 'forced_chatgpt_workspace_id = ["current"]' : 'forced_login_method = "chatgpt"';
      const { invoke, file, first, second, dir, fresh, next, env, original, success, sender } = await openIsolated("pwsh", policy);
      const current = action === "换账号" ? authContent("another") : action === "续期" ? authContent("current", "user-test", 4_000_000_000) : original;
      await fs.writeFile(file, current);
      if (action === "换目录") env.CODEX_HOME = second;
      if (action === "新增密钥") env.OPENAI_API_KEY = "fixture";
      if (action === "关闭窗口") sender.isDestroyed = () => true;
      if (action === "超时") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 20 * 60_000);
      if (action === "原配置变化" || action === "临时配置变化") await fs.writeFile(path.join(action === "原配置变化" ? first : dir, "config.toml"), "");
      if (action === "受管账号") await fs.writeFile(fresh, authContent("another", "user-test", undefined, "enterprise"));
      if (action === "凭据损坏") await fs.writeFile(fresh, "{");
      if (action === "密钥登录") await fs.writeFile(fresh, JSON.stringify({ OPENAI_API_KEY: "fixture" }));
      if (action === "混合凭据") await fs.writeFile(fresh, JSON.stringify({ ...next, auth_mode: "chatgpt", OPENAI_API_KEY: "fixture" }));
      if (action === "新授权含其他会话") await fs.writeFile(fresh, JSON.stringify({ ...next, other_sessions: [JSON.parse(authContent("third"))] }));
      if (action === "备份删除") {
        const backup = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === "current")!;
        expect(await deleteCodexAuthBackupAsync({ runtimeKey: "native", backupId: backup.id })).toEqual({ ok: true });
      }
      if (action === "登录未成功") {
        await new Promise(resolve => setTimeout(resolve, 350));
        expect(await fs.readFile(file, "utf8")).toBe(current);
        await fs.rm(dir, { recursive: true });
      } else await success();
      await vi.waitFor(async () => expect(await fs.readdir(first)).not.toContain(path.basename(dir)));
      expect(await fs.readFile(file, "utf8")).toBe(current);
      expect(await fs.readFile(path.join(second, "auth.json"), "utf8")).toBe(original);
      expect(sender.send).not.toHaveBeenCalled();
      expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: true, checkDaemon: false });
    });

  it("浏览器尚未写回授权时关闭窗口，通知终端取消，避免官方程序另建临时目录", async () => {
    const { dir, fresh, sender, file, original } = await openIsolated();
    await fs.unlink(fresh);
    sender.isDestroyed = () => true;
    await vi.waitFor(async () => expect(await fs.readdir(dir)).toContain("cancelled"));
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it.each([false, true])("退出状态也走隔离登录，绝不替换后来出现的其他账号（外部登录 %s）", async concurrent => {
    const { file, dir, first, success, next } = await openIsolated("pwsh", "", "signedOut");
    if (concurrent) await fs.writeFile(file, authContent("external"));
    await success();
    await vi.waitFor(async () => expect(await fs.readdir(first)).not.toContain(path.basename(dir)), { timeout: 2500 });
    expect(await fs.readFile(file, "utf8")).toBe(concurrent ? authContent("external") : JSON.stringify(next));
  });

  it.each(["取消", "密钥", "换号", "旧备份丢失", "持锁进程退出"])("新登录已写入临时文件，发布前发生%s必须放弃并清理", async action => {
    const { file, first, success, original, dir, env } = await openIsolated();
    if (action === "持锁进程退出") await fs.writeFile(path.join(dir, "success"), "");
    else await success(async () => {
      expect((await fs.readdir(first)).some(name => name.startsWith("auth.json.tmp-"))).toBe(true);
      if (action === "密钥") env.CODEX_API_KEY = "fixture";
      if (action === "取消") await fs.unlink(path.join(dir, "success"));
      if (action === "换号") await fs.writeFile(file, authContent("external"));
      if (action === "旧备份丢失") {
        const saved = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === "current")!;
        await fs.unlink(path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + saved.id + ".json"));
      }
    });
    await vi.waitFor(async () => expect(await fs.readdir(first)).toEqual(["auth.json"]), { timeout: 4000 });
    expect(await fs.readFile(file, "utf8")).toBe(action === "换号" ? authContent("external") : original);
  });

  it.each([".env", "managed-config-fixture.json", "密钥策略", "官方多账号", "受管工作区"])("%s 不允许在丢失原有约束的情况下登录", async action => {
    const { first, original, invoke, request, login, launch } = await isolatedHandlers();
    if (action === "密钥策略") await fs.writeFile(path.join(first, "config.toml"), 'forced_login_method = "api"');
    else if (action === "官方多账号") await fs.writeFile(path.join(first, "auth.json"), JSON.stringify({ ...JSON.parse(original), other_sessions: [JSON.parse(authContent())] }));
    else if (action === "受管工作区") await fs.writeFile(path.join(first, "auth.json"), authContent("current", "user-test", undefined, "team"));
    else await fs.writeFile(path.join(first, action), "fixture");
    expect(await invoke("codex.authBackups.beforeLogin", request)).toMatchObject(action === "密钥策略"
      ? { ok: false, error: "CODEX_SWITCH_POLICY" } : { ok: false });
    expect(await invoke("utils.openExternalConsole", login)).toEqual({ ok: false });
    expect(launch).not.toHaveBeenCalled();
  });

  it("新增主目录后，旧页面、登录授权和重启确认不能操作另一目录的同一账号", async () => {
    const { invoke, env, first, second, request, original, account, daemon, launch, login } = await isolatedHandlers();
    expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    const inspected = await invoke("codex.daemon.inspect", request.runtimeId);
    expect(inspected.ok).toBe(true);
    env.CODEX_HOME = second;
    expect(await invoke("utils.openExternalConsole", login)).toMatchObject({ ok: false });
    expect(await invoke("codex.daemon.restart", inspected.ticket)).toMatchObject({ ok: false });
    expect(await invoke("codex.daemon.inspect", request.runtimeId)).toMatchObject({ ok: false });
    expect(await invoke("codex.authBackups.apply", request)).toMatchObject({ ok: false });
    expect(launch).not.toHaveBeenCalled();
    expect(daemon).toHaveBeenCalledTimes(1);
    for (const dir of [first, second]) expect(await fs.readFile(path.join(dir, "auth.json"), "utf8")).toBe(original);
    const result = await invoke("codex.accountInfo", "settings");
    expect(result.ok).toBe(true);
    expect(result.runtimeId).not.toBe(request.runtimeId);
    expect(account).toHaveBeenLastCalledWith(path.join(second, "auth.json"));
  });

  it.each(["最终启动前", "等待重启时"].flatMap(stage => ["换账号", "新增密钥", "改目录", "换外壳", "正常续期"].map(change => ({ stage, change }))))(
    "Codex 后台$stage发生$change，仅同一账号续期可清除提醒", async ({ stage, change }) => {
      const { invoke, env, first, second, request, daemon, login, codexEngine } = await isolatedHandlers();
      expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
      expect(await invoke("utils.openExternalConsole", login)).toEqual({ ok: true });
      const inspected = await invoke("codex.daemon.inspect", request.runtimeId);
      expect(inspected.ok).toBe(true);
      // 使用真实后台检查流程，所有命令均由替身拦截，查询进程故意保留旧身份。
      const binary = path.join(tempRoot, "test-cli");
      await fs.writeFile(binary, "");
      vi.stubEnv("CODEXFLOW_CODEX_BIN", binary);
      const bridge = new CodexBridge({ mode: "native" }, path.join(first, "auth.json"));
      daemon.mockImplementationOnce(bridge.checkDaemon.bind(bridge));
      /** 文件已换号时查询替身仍返回旧身份，避免仅凭缓存放行。 */
      async function changeLogin() {
        if (change === "换账号") await fs.writeFile(path.join(first, "auth.json"), authContent("another"));
        if (change === "新增密钥") env.OPENAI_API_KEY = "fixture";
        if (change === "改目录") env.CODEX_HOME = second;
        if (change === "换外壳") codexEngine.terminal = "cmd";
        if (change === "正常续期") await fs.writeFile(path.join(first, "auth.json"), authContent("current", "user-test", 4_000_000_000));
      }
      daemonCommand.mockReset().mockImplementation((_file, args, _options, done) => {
        const restart = args.at(-1) === "restart";
        if (stage === "最终启动前" && daemonCommand.mock.calls.length === 1) {
          vi.mocked(refreshWindowsEnvironment).mockImplementationOnce(async () => {
            await changeLogin();
            return { ...env };
          });
        }
        const changed = restart && stage === "等待重启时" ? changeLogin() : Promise.resolve();
        void changed.then(() => done(null, JSON.stringify({ status: restart ? "restarted" : "running" })), done);
      });
      const ok = change === "正常续期";
      expect(await invoke("codex.daemon.restart", inspected.ticket)).toEqual({ ok });
      expect(daemonCommand.mock.calls.map(call => call[1].at(-1))).toEqual(ok || stage === "等待重启时"
        ? ["version", "restart", "version"] : ["version"]);
      env.CODEX_HOME = first;
      delete env.OPENAI_API_KEY;
      codexEngine.terminal = "pwsh";
      expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: true, checkDaemon: !ok });
    });

  it("已刷新环境与父进程不同时，登录窗口、备份和切换都使用刷新后的目录", async () => {
    const { invoke, env, first, second, request, content, original, launch, login } = await isolatedHandlers();
    expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    expect(await invoke("utils.openExternalConsole", login)).toEqual({ ok: true });
    expect(launch).toHaveBeenCalledWith("wt.exe", expect.anything(), expect.objectContaining({ environment: env }));
    expect(await invoke("utils.openExternalConsole", login)).toMatchObject({ ok: false });
    expect(await invoke("codex.authBackups.apply", request)).toEqual({ ok: true });
    expect(await fs.readFile(path.join(first, "auth.json"), "utf8")).toBe(content);
    expect(await fs.readFile(path.join(second, "auth.json"), "utf8")).toBe(original);
  });

  it.each(["等待外壳", "首次启动失败"].flatMap(stage => ["换账号", "改目录", "新增密钥", "授权过期", "切换外壳"].map(change => ({ stage, change }))))(
    "Codex 登录在$stage期间发生$change，停止后续窗口启动", async ({ stage, change }) => {
      const { invoke, env, first, second, request, original, launch, resolveWindowsShell, login, codexEngine } = await isolatedHandlers();
      expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
      const file = path.join(first, "auth.json");
      const changed = authContent("another");
      /** 用隔离文件和模拟时钟改变启动前最后一次等待期间的状态。 */
      async function changeLogin() {
        if (change === "换账号") await fs.writeFile(file, changed);
        if (change === "改目录") env.CODEX_HOME = second;
        if (change === "新增密钥") env.OPENAI_API_KEY = "fixture";
        if (change === "切换外壳") codexEngine.terminal = "cmd";
        if (change === "授权过期") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
      }
      if (stage === "等待外壳") resolveWindowsShell.mockImplementationOnce(async () => { await changeLogin(); return { command: "test-shell" }; });
      else launch.mockImplementationOnce(async () => { await changeLogin(); return false; });
      expect(await invoke("utils.openExternalConsole", login)).toMatchObject({ ok: false });
      expect(resolveWindowsShell).toHaveBeenCalledOnce();
      expect(launch).toHaveBeenCalledTimes(stage === "等待外壳" ? 0 : 1);
      expect(await fs.readFile(file, "utf8")).toBe(change === "换账号" ? changed : original);
      expect(await fs.readFile(path.join(second, "auth.json"), "utf8")).toBe(original);
    });

  it("Codex 回退到最后一个启动器前若重新授权，只放行新请求", async () => {
    const { invoke, request, login, launch, codexEngine } = await isolatedHandlers();
    codexEngine.terminal = "cmd";
    expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    launch.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
      await invoke("codex.authBackups.beforeLogin", request);
      return false;
    });
    expect(await invoke("utils.openExternalConsole", login)).toMatchObject({ ok: false });
    expect(launch).toHaveBeenCalledTimes(2);
    expect(await invoke("utils.openExternalConsole", login)).toEqual({ ok: true });
    expect(launch).toHaveBeenCalledTimes(3);
  });

  it.each([true, false])("Codex 环境未变时允许启动器回退，普通终端保留密钥（官方登录 %s）", async official => {
    const { invoke, request, env, launch, login } = await isolatedHandlers();
    if (official) expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    else env.OPENAI_API_KEY = "fixture";
    launch.mockResolvedValueOnce(false);
    const open = official ? login : { providerId: "codex", winPath: tempRoot, startupCmd: "codex" };
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: true });
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch).toHaveBeenNthCalledWith(1, "wt.exe", expect.anything(), expect.objectContaining({ environment: env }));
    expect(launch).toHaveBeenNthCalledWith(2, "WindowsTerminal.exe", expect.anything(), expect.objectContaining({ environment: env }));
  });

  /** 用各引擎的真实确认流程准备启动请求，普通终端也执行同一条 Codex 命令。 */
  async function linuxLogin(provider: keyof typeof officialCommands | "codex" | "grok" | "terminal") {
    if (provider === "grok") return prepareGrokLogin("pwsh", false, "linux");
    if (provider !== "codex" && provider !== "terminal") {
      const fixture = await officialFixture(provider, "pwsh", "linux");
      return { ...fixture, open: fixture.request };
    }
    const fixture = await isolatedHandlers("linux");
    if (provider === "codex") expect(await fixture.invoke("codex.authBackups.beforeLogin", fixture.request)).toEqual({ ok: true });
    return { ...fixture, open: { ...fixture.login, winPath: undefined, source: provider === "codex" ? "accountLogin" : undefined } };
  }

  it.each(["codex", "grok", ...providers, "terminal"] as const)("Linux 启动和回退时，官方登录排除 BASH_ENV，普通终端仍可继承（%s）", async provider => {
    const { invoke, env, launch, open } = await linuxLogin(provider);
    const ordinary = provider === "terminal";
    launch.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: true });
    expect(launch).toHaveBeenCalledTimes(4);
    for (const [, args, options] of launch.mock.calls) {
      expect(args.slice(1, 3)).toEqual(["bash", ordinary ? "-lc" : "-c"]);
      expect(args[3]).toContain(provider === "codex" ? ".cf-login-" : provider === "claude" ? open.startupCmd : "\n" + open.startupCmd + "\n");
      const child = options.environment ?? env;
      expect(child.BASH_ENV).toBe(ordinary ? "./bash-env" : undefined);
      expect(child.CODEX_HOME).toBe(env.CODEX_HOME);
      if (provider === "grok") expect(child.GROK_AUTH_PATH).toBe(env.GROK_AUTH_PATH);
    }
    expect(env.BASH_ENV).toBe("./bash-env");
  });

  it("Linux 官方登录的 Bash 子进程不会被父进程启动脚本改到另一个账号目录", async ({ skip }) => {
    const { execFileSync, spawnSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    // Windows 只用 Git 附带的 Bash，不调用 WSL 启动别名。
    const git = process.platform === "win32" && spawnSync("git", ["--exec-path"], { encoding: "utf8", timeout: 3000 }).stdout?.trim();
    const bash = process.platform !== "win32" ? "/bin/bash" : git && path.resolve(git, "../../..", "bin", "bash.exe");
    if (!bash || !await fs.stat(bash).catch(() => null)) return skip();
    const { invoke, env, launch, open } = await linuxLogin("codex");
    await fs.writeFile(path.join(tempRoot, "bash-env"), 'export CODEX_HOME="$HOME/second"\n');
    expect(await invoke("utils.openExternalConsole", open)).toEqual({ ok: true });
    const [, [, , mode, script], options] = launch.mock.calls[0];
    // 在隔离登录脚本之前只打印父外壳继承的目录，禁止启动任何实际命令。
    const probe = (environment: NodeJS.ProcessEnv) => path.basename(execFileSync(bash, ["--noprofile", "--norc", mode,
      'printf "%s" "$CODEX_HOME"; exit\n' + script], {
      cwd: tempRoot, env: { SystemRoot: process.env.SystemRoot, ...environment, PATH: "" },
      encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    }));
    expect(probe(env)).toBe("second");
    expect(probe(options.environment ?? env)).toBe("first");
  });

  it("WSL 查询期间同目录增加密钥，丢弃旧结果，下次仍能读取密钥登录", async () => {
    const { invoke, first, account, codexEngine } = await isolatedHandlers();
    Object.assign(codexEngine, { terminal: "wsl", distro: "TestLinux" });
    wslMocks.execInWslAsync.mockResolvedValue("home=" + first);
    account.mockImplementationOnce(async () => {
      wslMocks.execInWslAsync.mockResolvedValue("home=" + first + "\nOPENAI_API_KEY");
      return { ...signedOut, authMode: "chatgpt" };
    });
    expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: false });
    account.mockResolvedValueOnce({ ...signedOut, authMode: "apiKey" });
    expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: true, info: { authMode: "apiKey" } });
  });

  it("等待查询期间切换目录，不交付旧身份、不自动记录、不改动登录", async () => {
    const { invoke, env, first, second, original, account } = await isolatedHandlers();
    const read = account.getMockImplementation()!;
    account.mockImplementationOnce(async file => { env.CODEX_HOME = second; return read(file); });
    expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: false });
    expect(await listCodexAuthBackupsAsync("native")).toHaveLength(1);
    expect(await fs.readFile(path.join(first, "auth.json"), "utf8")).toBe(original);
  });

  it.each(["未登录", "查询失败"])("授权失效返回%s时仅设置页可用本地身份，切换前完整加密备份", async state => {
    const { invoke, account, request, first, content } = await isolatedHandlers();
    const file = path.join(first, "auth.json");
    const original = authContent("current", "user-test", 1);
    await fs.writeFile(file, original);
    for (let i = 0; i < 3; i++) {
      if (state === "未登录") account.mockResolvedValueOnce(signedOut);
      else account.mockRejectedValueOnce(new CodexAccountReadError("renewal failed"));
    }
    expect((await invoke("codex.accountInfo")).recovery).toBeUndefined();
    const result = await invoke("codex.accountInfo", "settings");
    expect(result).toEqual({ ok: true, runtimeId: request.runtimeId, recovery: { ...request.expected, plan: null } });
    expect(await listCodexAuthBackupsAsync("native")).toHaveLength(1);
    expect(await invoke("codex.authBackups.apply", { ...request, expected: result.recovery })).toEqual({ ok: true });
    const saved = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === "current")!;
    expect(await readSavedLogin(path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + saved.id + ".json"))).toBe(original);
    expect(await fs.readFile(file, "utf8")).toBe(content);
  });

  it.each(["{}", '{"tokens":null,"OPENAI_API_KEY":null}'])("官方查询空对象 %s 报缺失套餐时允许登录和恢复", async text => {
    const { first, invoke, request, account, content } = await isolatedHandlers();
    const file = path.join(first, "auth.json");
    await fs.writeFile(file, text);
    const error = new CodexAccountReadError(JSON.stringify({ code: -32600, message: "plan type is required for chatgpt authentication" }));
    account.mockRejectedValueOnce(error).mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: true, info: signedOut });
    const restore = { ...request, expected: null };
    expect(await invoke("codex.authBackups.beforeLogin", restore)).toEqual({ ok: true });
    expect(await invoke("codex.authBackups.apply", restore)).toEqual({ ok: true });
    expect(await fs.readFile(file, "utf8")).toBe(content);
  });

  it.each(["非空对象", "其他错误", "缺文件"])("套餐查询失败时不把%s当作已退出", async reason => {
    const { first, invoke, account } = await isolatedHandlers();
    const file = path.join(first, "auth.json");
    if (reason === "缺文件") await fs.unlink(file);
    else await fs.writeFile(file, reason === "非空对象" ? '{"unknown":true}' : "{}");
    const message = reason === "其他错误" ? "timeout" : "plan type is required for chatgpt authentication";
    account.mockRejectedValueOnce(new CodexAccountReadError(JSON.stringify({ code: -32600, message })));
    expect(await invoke("codex.accountInfo", "settings")).toMatchObject({ ok: false });
  });

  it("个人 ProMax 套餐支持隔离登录和原账号备份", async () => {
    const { file, dir, fresh, success, next } = await openIsolated();
    const tokens = JSON.parse(authContent("account-test", "user-test", undefined, "promax")).tokens;
    Object.assign(next.tokens, tokens);
    await fs.writeFile(fresh, JSON.stringify(next));
    await success();
    await vi.waitFor(async () => expect(await fs.readdir(dir)).toContain("applied"));
    expect(await fs.readFile(file, "utf8")).toBe(JSON.stringify(next));
    expect(await codexLoginSource(file)).toHaveProperty("fingerprint");
  });

  it.each(["codex.accountInfo", "codex.authBackups.beforeLogin", "codex.authBackups.apply"])(
    "%s 仍返回账号身份时，另一目录的过期登录不能覆盖可续期备份", async method => {
      const { invoke, request, first, second, env } = await isolatedHandlers();
      const good = JSON.parse(authContent("current", "user-test", 4_000_000_000));
      good.tokens.refresh_token = "fixture-refresh";
      await fs.writeFile(path.join(first, "auth.json"), JSON.stringify(good));
      expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
      const item = (await listCodexAuthBackupsAsync("native")).find(entry => entry.accountId === "current")!;
      const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + item.id + ".json");
      expect(await readSavedLogin(saved)).toBe(JSON.stringify(good));
      env.CODEX_HOME = second;
      const expired = authContent("current", "user-test", 1);
      const file = path.join(second, "auth.json");
      await fs.writeFile(file, expired);
      const { runtimeId } = await invoke("providers.usageAuth", "codex", "settings");
      expect(runtimeId).not.toBe(request.runtimeId);
      const refresh = method === "codex.accountInfo";
      const result = await invoke(method, refresh ? "settings" : { ...request, runtimeId });
      expect(result.ok).toBe(refresh);
      expect(await readSavedLogin(saved)).toBe(JSON.stringify(good));
      expect(await fs.readFile(file, "utf8")).toBe(expired);
    });

  it("原授权过期且不能续期时仍能完成隔离登录，写回前保留原文件", async () => {
    const { file, original, success, dir, next } = await openIsolated("pwsh", "", "revoked");
    expect(await fs.readFile(file, "utf8")).toBe(original);
    await success();
    await vi.waitFor(async () => expect(await fs.readdir(dir)).toContain("applied"));
    expect(await fs.readFile(file, "utf8")).toBe(JSON.stringify(next));
  });

  it("同一账号另有不同凭据时单独加密保存失效登录，不替换原有备份", async () => {
    const { invoke, account, request, first, original } = await isolatedHandlers();
    const file = path.join(first, "auth.json");
    expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    const expired = authContent("current", "user-test", 1);
    await fs.writeFile(file, expired);
    account.mockResolvedValueOnce(signedOut).mockResolvedValueOnce(signedOut);
    expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    expect(await invoke("codex.authBackups.apply", request)).toEqual({ ok: true });
    const copies = (await listCodexAuthBackupsAsync("native")).filter(item => item.accountId === "current");
    expect(copies).toHaveLength(2);
    for (const item of copies) {
      const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + item.id + ".json");
      expect(await readSavedLogin(saved)).toBe(item.reason === "recovery" ? expired : original);
    }
  });

  it("备份后另一终端已更新同目录凭据，原登录授权不得继续打开窗口", async () => {
    const { invoke, first, request, launch, login } = await isolatedHandlers();
    expect(await invoke("codex.authBackups.beforeLogin", request)).toEqual({ ok: true });
    const file = path.join(first, "auth.json");
    const changed = authContent("another");
    await fs.writeFile(file, changed);
    expect(await invoke("utils.openExternalConsole", login)).toMatchObject({ ok: false });
    expect(launch).not.toHaveBeenCalled();
    expect(await fs.readFile(file, "utf8")).toBe(changed);
  });
});

describe("Codex 已保存账号的只读额度", () => {
  it.each(["native", "wsl:TestLinux"])("%s 按指定备份查询，既不依赖当前登录也不传出凭据", async runtime => {
    const { args, target, original, content } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const request = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      account_id: "account-test", private_field: "do-not-return",
      rate_limit: { primary_window: { used_percent: 30, limit_window_seconds: 18000, reset_after_seconds: 600 } },
    })));
    vi.stubGlobal("fetch", request);
    if (runtime !== "native") await fs.unlink(target);
    const result = await getCodexAuthBackupUsageAsync(runtime, args.backupId);
    expect(result).toEqual({ snapshot: {
      primary: { usedPercent: 30, limitWindowSeconds: 18000, resetAfterSeconds: 600, resetsAt: null }, secondary: null,
    } });
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith("https://chatgpt.com/backend-api/wham/usage", expect.objectContaining({
      method: "GET", redirect: "error", credentials: "omit", signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ "ChatGPT-Account-Id": "account-test", Authorization: "Bearer " + JSON.parse(authContent()).tokens.access_token }),
    }));
    expect(await readSavedLogin(saved)).toBe(content);
    if (runtime === "native") expect(await fs.readFile(target, "utf8")).toBe(original);
    else await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(wslMocks.execInWslAsync).not.toHaveBeenCalled();
  });

  it("已过期、身份冲突、损坏、密钥和已删除的备份都不发请求", async () => {
    const { args } = await prepareSwitch();
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const raw = JSON.parse(authContent());
    const conflict = { ...raw.tokens, access_token: JSON.parse(authContent("other-workspace")).tokens.access_token };
    for (const text of ["invalid", authContent("other"), authContent("account-test", "other-user"),
      JSON.stringify({ tokens: conflict }), JSON.stringify({ ...raw, OPENAI_API_KEY: "fixture-key" })]) {
      await fs.writeFile(saved, text);
      expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({});
    }
    await fs.writeFile(saved, authContent("account-test", "user-test", 1));
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({ expired: true });
    const renewable = JSON.parse(authContent("account-test", "user-test", 1));
    renewable.tokens.refresh_token = "fixture-refresh";
    await fs.writeFile(saved, JSON.stringify(renewable));
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({});
    await deleteCodexAuthBackupAsync(args);
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({});
    expect(await getCodexAuthBackupUsageAsync("native", "../invalid")).toEqual({});
    expect(request).not.toHaveBeenCalled();
  });

  it("额度服务明确拒绝且不能续期时，不能靠本地身份覆盖当前登录", async () => {
    const { args, target, original } = await prepareSwitch();
    const request = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", request);
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({ expired: true });
    // 在没有内存缓存的目录中只读取持久化记录，模拟重启后首次进入账号页。
    const restarted = path.join(tempRoot, "reopened");
    await fs.cp(app.getPath("userData"), restarted, { recursive: true });
    vi.mocked(app.getPath).mockReturnValue(restarted);
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({ expired: true });
    await expect(applyCodexAuthBackupAsync(args)).resolves.toMatchObject({ ok: false, error: expect.stringContaining("过期") });
    expect(request).toHaveBeenCalledOnce();
    expect(args.preserveCurrent).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(args.resetBridge).not.toHaveBeenCalled();
    const dir = path.join(restarted, "codex-auth-backups");
    const marker = (await fs.readdir(dir)).find(name => /^rejected\.[a-f0-9]{64}$/.test(name));
    expect(await fs.readFile(path.join(dir, marker!), "utf8")).toBe("");
    expect(await deleteCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(await fs.readdir(dir)).toEqual(["deleted." + args.backupId]);
  });

  it("再次读到被拒绝的旧令牌时，不能覆盖重新登录后的备份", async () => {
    const { args, target, current, original } = await prepareSwitch();
    expect(await args.preserveCurrent(current)).toEqual({ ok: true });
    const item = (await listCodexAuthBackupsAsync("native")).find(entry => entry.accountId === current.accountId)!;
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + item.id + ".json");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    expect(await getCodexAuthBackupUsageAsync("native", item.id)).toEqual({ expired: true });
    const fresh = authContent(current.accountId, "user-test", 4_000_000_000);
    await fs.writeFile(target, fresh);
    expect(await args.preserveCurrent(current)).toEqual({ ok: true });
    await fs.writeFile(target, original);
    expect(await args.preserveCurrent(current)).toMatchObject({ ok: false });
    expect(await readSavedLogin(saved)).toBe(fresh);
  });

  it("同一备份并发刷新时复用在途查询，切换等待明确的拒绝结果", async () => {
    const { args, target, original } = await prepareSwitch();
    let resolveRequest!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { resolveRequest = resolve; });
    const request = vi.fn(() => pending);
    vi.stubGlobal("fetch", request);
    const first = getCodexAuthBackupUsageAsync("native", args.backupId);
    const second = getCodexAuthBackupUsageAsync("wsl:TestLinux", args.backupId);
    const switching = applyCodexAuthBackupAsync(args);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    resolveRequest(new Response(null, { status: 401 }));
    expect(await Promise.all([first, second])).toEqual([{ expired: true }, { expired: true }]);
    expect(await switching).toMatchObject({ ok: false, error: expect.stringContaining("过期") });
    expect(args.preserveCurrent).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  /** 模拟旧签名留下的明文副本，与新签名的加密备份可持有同一令牌。 */
  async function legacyBackup(backupId: string, accountId = "account-test") {
    const dir = path.join(tempRoot, "app-data", "codex-auth-backups");
    const alias = "abcdef123456";
    const meta = JSON.parse(await fs.readFile(path.join(dir, "meta." + backupId + ".json"), "utf8"));
    await fs.writeFile(path.join(dir, "meta." + alias + ".json"), JSON.stringify({ ...meta, id: alias, accountId }));
    await fs.writeFile(path.join(dir, "auth." + alias + ".json"), authContent(accountId));
    return alias;
  }

  it("旧签名副本在途查询延迟返回 401 时，不能先切入同令牌的新副本", async () => {
    const { args, target, original } = await prepareSwitch();
    const alias = await legacyBackup(args.backupId);
    const request = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 230));
      return new Response(null, { status: 401 });
    });
    vi.stubGlobal("fetch", request);
    const usage = getCodexAuthBackupUsageAsync("native", alias);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("过期") });
    expect(await usage).toEqual({ expired: true });
    expect(args.preserveCurrent).not.toHaveBeenCalled();
    expect(args.resetBridge).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("发起查询的旧副本已删除，401 仍能在重启后保护保留的新副本", async () => {
    const { args, target, original } = await prepareSwitch();
    const alias = await legacyBackup(args.backupId);
    vi.stubGlobal("fetch", vi.fn(async () => {
      await deleteCodexAuthBackupAsync({ runtimeKey: "native", backupId: alias });
      return new Response(null, { status: 401 });
    }));
    expect(await getCodexAuthBackupUsageAsync("native", alias)).toEqual({});
    const restarted = path.join(tempRoot, "reopened");
    await fs.cp(app.getPath("userData"), restarted, { recursive: true });
    vi.mocked(app.getPath).mockReturnValue(restarted);
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("过期") });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(await deleteCodexAuthBackupAsync(args)).toEqual({ ok: true });
    const remaining = await fs.readdir(path.join(restarted, "codex-auth-backups"));
    expect(remaining.sort()).toEqual(["deleted." + alias, "deleted." + args.backupId].sort());
  });

  it("其他账号的额度查询尚未返回时，目标备份可直接完成切换", async () => {
    const { args, target, content } = await prepareSwitch();
    const alias = await legacyBackup(args.backupId, "other");
    let finish!: (response: Response) => void;
    const request = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal("fetch", request);
    const usage = getCodexAuthBackupUsageAsync("native", alias);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    try {
      expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    } finally {
      finish(new Response(null, { status: 401 }));
    }
    expect(await usage).toEqual({ expired: true });
    expect(await fs.readFile(target, "utf8")).toBe(content);
  });

  it("等待 401 时备份重新加密，拒绝结果仍适用于同令牌的旧签名副本", async () => {
    const { args, target, original, next } = await prepareSwitch();
    const alias = await legacyBackup(args.backupId);
    const source = path.join(tempRoot, "source-auth.json");
    vi.stubGlobal("fetch", vi.fn(async () => {
      await fs.writeFile(source, JSON.stringify({ ...JSON.parse(authContent()), last_refresh: "updated" }));
      await upsertCodexAuthBackupAsync({ runtimeKey: "native", authJsonPath: source, ...next,
        ...resolveCodexAccountSignature(next), reason: "auto-record", autoRecord: () => true });
      return new Response(null, { status: 401 });
    }));
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({ expired: true });
    for (const backupId of [args.backupId, alias]) {
      expect(await applyCodexAuthBackupAsync({ ...args, backupId })).toMatchObject({ ok: false, error: expect.stringContaining("过期") });
      expect(await deleteCodexAuthBackupAsync({ ...args, backupId })).toEqual({ ok: true });
    }
    expect(args.getAccountInfo).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("同账号多个令牌先后被拒，切换核对时不能将已被拒的旧令牌写回备份或报告成功", async () => {
    const { args, target, next } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + args.backupId + ".json");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    const future = Math.floor(Date.now() / 1000) + 3600;
    for (const expires of [undefined, future]) {
      await fs.writeFile(saved, authContent("account-test", "user-test", expires));
      expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({ expired: true });
    }
    const newest = authContent("account-test", "user-test", future + 10);
    await fs.writeFile(saved, newest);
    args.getAccountInfo.mockImplementation(async () => {
      await fs.writeFile(target, authContent());
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RECOVERY_REQUIRED" });
    expect(await readSavedLogin(saved)).toBe(newest);
    expect(await fs.readFile(target, "utf8")).toBe(authContent());
  });

  it("重新登录后只拦截原令牌，不阻止同账号新凭据的查询和恢复", async () => {
    const { args, target, next } = await prepareSwitch();
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ rate_limit: { primary_window: { used_percent: 20 } } })));
    vi.stubGlobal("fetch", request);
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({ expired: true });
    const source = path.join(tempRoot, "source-auth.json");
    const updated = authContent("account-test", "user-test", Math.floor(Date.now() / 1000) + 3600);
    await fs.writeFile(source, updated);
    expect(await upsertCodexAuthBackupAsync({ runtimeKey: "native", authJsonPath: source, ...next,
      ...resolveCodexAccountSignature(next), reason: "test" })).toMatchObject({ ok: true });
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toMatchObject({ snapshot: { primary: { usedPercent: 20 } } });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(request).toHaveBeenCalledTimes(2);
    expect(args.getAccountInfo).toHaveBeenLastCalledWith(false);
    expect(await fs.readFile(target, "utf8")).toBe(updated);
  });

  it("被拒绝的令牌可续期时必须重新获取，读回旧令牌就恢复原登录", async () => {
    const { args, target, original } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + args.backupId + ".json");
    const login = JSON.parse(authContent());
    login.tokens.refresh_token = "fixture-refresh";
    await fs.writeFile(saved, JSON.stringify(login));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({});
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(args.getAccountInfo).toHaveBeenLastCalledWith(true);
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it.each([200, 401, 429])("被拒绝后官方工具成功续期，新令牌核对收到 %i 时只对明确拒绝回滚", async status => {
    const { args, target, original, next } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + args.backupId + ".json");
    const login = JSON.parse(authContent());
    login.tokens.refresh_token = "fixture-refresh";
    await fs.writeFile(saved, JSON.stringify(login));
    const updated = JSON.parse(authContent("account-test", "user-test", Math.floor(Date.now() / 1000) + 3600));
    updated.tokens.refresh_token = "fixture-rotated";
    args.getAccountInfo.mockImplementation(async refresh => {
      if (refresh) await fs.writeFile(target, JSON.stringify(updated));
      return next;
    });
    const request = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ rate_limit: {} }), { status }));
    vi.stubGlobal("fetch", request);
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({});
    expect(await applyCodexAuthBackupAsync(args)).toEqual(status === 401 ? { ok: false, error: "CODEX_SWITCH_RESTORED" } : { ok: true });
    expect(args.getAccountInfo).toHaveBeenLastCalledWith(true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(await readSavedLogin(saved)).toBe(JSON.stringify(updated));
    expect(await fs.readFile(target, "utf8")).toBe(status === 401 ? original : JSON.stringify(updated));
  });

  it("限流、网络错误和工作区不符时不刷新令牌、不误报过期或返回其他账号的读数", async () => {
    const { args, target, original } = await prepareSwitch();
    const request = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockRejectedValueOnce(new Error("private-data"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ account_id: "other", rate_limit: { primary_window: { used_percent: 50 } } })));
    vi.stubGlobal("fetch", request);
    for (let attempt = 1; attempt <= 3; attempt++) {
      expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({});
      expect(request).toHaveBeenCalledTimes(attempt);
    }
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(args.getAccountInfo).toHaveBeenLastCalledWith(false);
    expect(request).toHaveBeenCalledTimes(3);
  });
});

describe("Codex 账号记录与切换", () => {
  it("同一用户的不同工作区使用不同签名，不互相覆盖", () => {
    const info = { userId: "user-test", email: "user@example.test", plan: "business", accountId: "workspace-a" };
    expect(resolveCodexAccountSignature(info).signature)
      .not.toBe(resolveCodexAccountSignature({ ...info, accountId: "workspace-b" }).signature);
  });

  it("本地与 WSL 备份路径均尊重 CODEX_HOME，兼容默认发行版", async () => {
    expect(await resolveCodexAuthJsonPathAsync({ key: "native", options: {} }))
      .toEqual({ ok: true, authJsonPath: path.join(tempRoot, "codex-home", "auth.json") });
    wslMocks.execInWslAsync.mockResolvedValue("home=" + path.join(tempRoot, "wsl-codex-home") + "\nOPENAI_API_KEY");
    expect(await resolveCodexAuthJsonPathAsync({ key: "wsl:", options: { mode: "wsl" } }))
      .toEqual({ ok: true, authJsonPath: path.join(tempRoot, "wsl-codex-home", "auth.json"), wslAuth: "OPENAI_API_KEY" });
    expect(wslMocks.execInWslAsync).toHaveBeenCalledWith(undefined, expect.stringContaining("CODEX_HOME"), { timeoutMs: 5000 });
  });

  it("手动切换前始终保留当前登录，切换后重新查询目标工作区", async () => {
    const { args, target, content, current } = await prepareSwitch();
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(args.resetBridge).toHaveBeenCalledOnce();
    expect(args.getAccountInfo).toHaveBeenCalledTimes(2);
    const items = await listCodexAuthBackupsAsync("native");
    expect(items).toHaveLength(2);
    expect(items).toContainEqual(expect.objectContaining({ accountId: current.accountId, reason: "before-switch" }));
    expect(await fs.readFile(target, "utf8")).toBe(content);
    expect(await applyCodexAuthBackupAsync({ ...args, backupId: "../invalid" })).toMatchObject({ ok: false });
    expect(await deleteCodexAuthBackupAsync({ runtimeKey: "native", backupId: args.backupId })).toEqual({ ok: true });
    expect(await listCodexAuthBackupsAsync("native")).toMatchObject([{ accountId: current.accountId }]);
  });

  it("旧版明文备份可只读查询，确认恢复时才加密原副本，官方文件保持原格式", async () => {
    const { args, target, content } = await prepareRestore();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    await fs.writeFile(saved, content, "utf8");
    await fs.unlink(target);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ rate_limit: { primary_window: { used_percent: 20 } } }))));
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toMatchObject({ snapshot: { primary: { usedPercent: 20 } } });
    expect(await fs.readFile(saved, "utf8")).toBe(content);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(await readSavedLogin(saved)).toBe(content);
    expect(await fs.readFile(target, "utf8")).toBe(content);
  });

  it("系统密钥库不可用时不新增明文备份，也不恢复旧的明文账号", async () => {
    const { args, target, original, content } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    await fs.writeFile(saved, content, "utf8");
    storage.available = false;
    const failure = { ok: false, error: "保存当前账号失败，未切换账号" };
    expect(await beforeCodexLoginAsync(args)).toEqual(failure);
    expect(await applyCodexAuthBackupAsync(args)).toEqual(failure);
    expect(await listCodexAuthBackupsAsync("native")).toHaveLength(1);
    expect(await fs.readFile(saved, "utf8")).toBe(content);
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(args.resetBridge).not.toHaveBeenCalled();
  });

  it("解密失败时停止切换与同步，保留原密文且不传出底层错误", async () => {
    const { args, target, original, next, content } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const stored = await fs.readFile(saved);
    storage.decrypt.mockImplementationOnce(() => { throw new Error("private-detail"); });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "保存当前账号失败，未切换账号" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    await fs.writeFile(target, content, "utf8");
    args.getAccountInfo.mockReset().mockResolvedValue(next);
    storage.decrypt.mockImplementationOnce(() => { throw new Error("private-detail"); });
    expect(await beforeCodexLoginAsync({ ...args, expected: next })).toEqual({ ok: false, error: "保存当前账号失败，未切换账号" });
    expect(await fs.readFile(saved)).toEqual(stored);
    expect(args.resetBridge).not.toHaveBeenCalled();
  });

  it("旧备份仅同步迁移一次，明文登录相同时不重复加密或改变备份时间", async () => {
    const { args, target, next, content } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const [before] = await listCodexAuthBackupsAsync("native");
    await fs.writeFile(saved, content, "utf8");
    await fs.writeFile(target, content, "utf8");
    storage.encrypt.mockClear();
    for (let index = 0; index < 2; index++) {
      const result = await upsertCodexAuthBackupAsync({ runtimeKey: "native", authJsonPath: target, ...next,
        ...resolveCodexAccountSignature(next), reason: "auto-record", autoRecord: () => false });
      expect(result).toMatchObject({ ok: true, item: { updatedAt: before.updatedAt } });
    }
    expect(storage.encrypt).toHaveBeenCalledOnce();
    expect(await readSavedLogin(saved)).toBe(content);
  });

  it("自动记录关闭后不新增账号，已有备份只在凭据变化时同步", async () => {
    const { args, target, current, next, content } = await prepareSwitch();
    const save = (info: CodexAccountInfo) => upsertCodexAuthBackupAsync({
      runtimeKey: "native", authJsonPath: target, ...info, ...resolveCodexAccountSignature(info),
      reason: "auto-record", autoRecord: () => false,
    });
    const rename = vi.spyOn(fs, "rename");
    await save(current);
    expect(await listCodexAuthBackupsAsync("native")).toHaveLength(1);
    await fs.writeFile(target, content, "utf8");
    expect(await save(next)).toMatchObject({ ok: true });
    expect(rename).not.toHaveBeenCalled();
    const updated = { ...JSON.parse(authContent()), last_refresh: "updated" };
    await fs.writeFile(target, JSON.stringify(updated), "utf8");
    expect(await save(next)).toMatchObject({ ok: true });
    expect(await readSavedLogin(path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`)))
      .toBe(JSON.stringify(updated));
    rename.mockClear();
    await save(next);
    expect(rename).not.toHaveBeenCalled();
  });

  it("自动同步排队期间切换运行环境，轮到写入时再次核对并保留原备份", async () => {
    const { args, next, content } = await prepareSwitch();
    const source = path.join(tempRoot, "source-auth.json");
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + args.backupId + ".json");
    await fs.writeFile(source, authContent("account-test", "user-test", Math.floor(Date.now() / 1000) + 3600));
    const isCurrentRuntime = vi.fn(async () => false);
    const result = await upsertCodexAuthBackupAsync({ runtimeKey: "native", authJsonPath: source, ...next,
      ...resolveCodexAccountSignature(next), reason: "auto-record", autoRecord: () => true, isCurrentRuntime });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("运行环境已变更") });
    expect(isCurrentRuntime).toHaveBeenCalledOnce();
    expect(await readSavedLogin(saved)).toBe(content);
  });

  it("删除后自动刷新不得重建，明确手动登录时才重新保存该账号", async () => {
    const { args, target, next, content } = await prepareSwitch();
    await fs.writeFile(target, content, "utf8");
    const removed = deleteCodexAuthBackupAsync({ runtimeKey: "native", backupId: args.backupId });
    const automatic = upsertCodexAuthBackupAsync({
      runtimeKey: "native", authJsonPath: target, ...next, ...resolveCodexAccountSignature(next),
      reason: "auto-record", autoRecord: () => true,
    });
    await Promise.all([removed, automatic]);
    expect(await listCodexAuthBackupsAsync("native")).toEqual([]);
    expect(await fs.readdir(path.join(tempRoot, "app-data", "codex-auth-backups"))).toEqual([`deleted.${args.backupId}`]);
    args.getAccountInfo.mockReset().mockResolvedValue(next);
    expect(await beforeCodexLoginAsync({ ...args, expected: next })).toEqual({ ok: true });
    expect(await listCodexAuthBackupsAsync("native")).toMatchObject([{ id: args.backupId }]);
  });

  it("删除已开始但凭据清理失败时，残留备份只可再次清理，不能恢复", async () => {
    const { args, target, original } = await prepareSwitch();
    const dir = path.join(tempRoot, "app-data", "codex-auth-backups");
    await fs.writeFile(path.join(dir, `deleted.${args.backupId}`), "");
    expect(await listCodexAuthBackupsAsync("native")).toMatchObject([{ id: args.backupId, status: "signed_out" }]);
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false });
    expect(args.getAccountInfo).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(await deleteCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(await listCodexAuthBackupsAsync("native")).toEqual([]);
  });

  it("官方登录前备份当前身份且不改写现有登录，保存失败时拒绝继续", async () => {
    const { args, target, original, current } = await prepareSwitch();
    expect(await beforeCodexLoginAsync(args)).toEqual({ ok: true });
    expect(args.preserveCurrent).toHaveBeenCalledWith(current, false);
    expect(await listCodexAuthBackupsAsync("native")).toHaveLength(2);
    args.getAccountInfo.mockResolvedValue(current);
    args.preserveCurrent.mockResolvedValueOnce({ ok: false, error: "hidden" });
    expect(await beforeCodexLoginAsync(args)).toEqual({ ok: false, error: "保存当前账号失败，未切换账号" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("明确退出后允许官方登录，密钥、查询失败和未知认证模式均停止", async () => {
    const { args, target } = await prepareRestore();
    await fs.unlink(target);
    expect(await beforeCodexLoginAsync(args)).toEqual({ ok: true });
    args.getAccountInfo.mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce({ ...signedOut, authMode: "apiKey" })
      .mockResolvedValueOnce({ ...signedOut, authMode: undefined });
    for (let index = 0; index < 3; index++) expect(await beforeCodexLoginAsync(args)).toMatchObject({ ok: false });
    expect(args.preserveCurrent).not.toHaveBeenCalled();
  });

  it("当前 A 还保存了 C 时，拒绝切到 B 或将 A 和 C 同步进已有备份", async () => {
    const { args, current, target, original } = await prepareSwitch();
    const record = { runtimeKey: "native", authJsonPath: target, ...resolveCodexAccountSignature(current), ...current, reason: "test" };
    const saved = await upsertCodexAuthBackupAsync(record);
    if (!saved.ok) throw new Error(saved.error);
    const file = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + saved.item.id + ".json");
    const multiple = JSON.stringify({ ...JSON.parse(original), other_sessions: [JSON.parse(authContent("third"))] });
    await fs.writeFile(target, multiple);
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false });
    expect(await upsertCodexAuthBackupAsync({ ...record, autoRecord: () => true })).toMatchObject({ ok: false });
    expect(args.preserveCurrent).not.toHaveBeenCalled();
    expect(args.resetBridge).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(multiple);
    expect(await readSavedLogin(file)).toBe(original);
  });

  it.each([true, false])("含 C 的旧备份 B 不能查额度、切换、退出后恢复或被同步覆盖（加密 %s）", async encrypted => {
    const { args, next, original, target } = await prepareSwitch();
    const file = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + args.backupId + ".json");
    const multiple = JSON.stringify({ ...JSON.parse(authContent()), other_sessions: [JSON.parse(authContent("third"))] });
    const stored = encrypted ? JSON.stringify(storage.encrypt(multiple).toString("base64")) : multiple;
    await fs.writeFile(file, stored);
    expect(await getCodexAuthBackupUsageAsync("native", args.backupId)).toEqual({});
    expect(fetch).not.toHaveBeenCalled();
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    await fs.unlink(target);
    args.getAccountInfo.mockReset().mockResolvedValueOnce(signedOut).mockResolvedValue(next);
    expect(await applyCodexAuthBackupAsync({ ...args, expected: null })).toMatchObject({ ok: false });
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(args.getAccountInfo).not.toHaveBeenCalled();
    await fs.writeFile(target, authContent());
    expect(await args.preserveCurrent(next)).toMatchObject({ ok: false });
    expect(await fs.readFile(file, "utf8")).toBe(stored);
  });

  it("官方空会话数组仍可完整备份和恢复", async () => {
    const { args, target, original, current } = await prepareSwitch();
    const single = JSON.stringify({ ...JSON.parse(original), other_sessions: [] });
    await fs.writeFile(target, single);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    const saved = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === current.accountId)!;
    await fs.unlink(target);
    args.getAccountInfo.mockReset().mockResolvedValueOnce(signedOut).mockResolvedValue(current);
    expect(await applyCodexAuthBackupAsync({ ...args, expected: null, backupId: saved.id })).toEqual({ ok: true });
    expect(await fs.readFile(target, "utf8")).toBe(single);
  });

  it.each([null, "", "{}", '{"tokens":null,"OPENAI_API_KEY":null}', '{"other_sessions":[]}'])("明确退出并且磁盘无登录时可恢复备份（%j）", async (empty) => {
    const { args, target, content } = await prepareRestore();
    if (empty === null) await fs.unlink(target);
    else await fs.writeFile(target, empty, "utf8");
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(args.preserveCurrent).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(content);
  });

  it.each(["600", "644", null])("WSL 在空文件确认私有权限后才写入并独占恢复，实际权限 %s", async mode => {
    const { args, target, content } = await prepareRestore();
    await fs.unlink(target);
    const before = await fs.readdir(tempRoot);
    let tmp = "";
    let empty = false;
    // 首次解析让本机助手持真实锁，权限检查和独占创建仍使用模拟发行版。
    wslMocks.uncToWsl.mockReturnValueOnce(null).mockImplementation(file => {
      if (file !== target) tmp = file;
      return { distro: "TestLinux", wslPath: "/test dir/" + path.basename(file) };
    });
    wslMocks.execInWslAsync.mockImplementationOnce(async () => {
      empty = (await fs.stat(tmp)).size === 0;
      return mode;
    }).mockImplementationOnce(async () => {
      await fs.link(tmp, target);
      return "";
    });
    const result = await applyCodexAuthBackupAsync(args);
    expect(empty).toBe(true);
    expect(wslMocks.execInWslAsync).toHaveBeenNthCalledWith(1, "TestLinux", expect.stringContaining("chmod 600 -- '/test dir/"), { timeoutMs: 5000 });
    if (mode === "600") {
      expect(result).toEqual({ ok: true });
      expect(wslMocks.execInWslAsync).toHaveBeenNthCalledWith(2, "TestLinux", expect.stringContaining("ln -T -- '/test dir/"), { timeoutMs: 5000 });
      expect(await fs.readFile(target, "utf8")).toBe(content);
    } else {
      expect(result.ok).toBe(false);
      expect(wslMocks.execInWslAsync).toHaveBeenCalledOnce();
      expect((await fs.readdir(tempRoot)).filter(name => !name.endsWith(".lock"))).toEqual(before);
    }
  });

  it("退出后认证文件不可读、损坏、残留登录或密钥时均不恢复", async () => {
    const { args, target, original } = await prepareRestore();
    args.getAccountInfo.mockReset().mockResolvedValue(signedOut);
    for (const value of [original, "invalid", '{"OPENAI_API_KEY":"test-only"}', '{"tokens":{"refresh_token":"test-only"}}',
      '{"other_sessions":[{}]}', '{"other_sessions":null}', '{"other_sessions":{}}']) {
      await fs.writeFile(target, value, "utf8");
      expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false });
      expect(await fs.readFile(target, "utf8")).toBe(value);
    }
    await fs.unlink(target);
    await fs.mkdir(target);
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false });
    expect((await fs.stat(target)).isDirectory()).toBe(true);
    expect(args.resetBridge).not.toHaveBeenCalled();
  });

  it("从退出恢复时若出现并发登录，独占创建失败并保留外部凭据", async () => {
    const { args, target } = await prepareRestore();
    await fs.unlink(target);
    const external = authContent("external");
    args.canUseSubscription.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      await fs.writeFile(target, external, "utf8");
      return true;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" });
    expect(await fs.readFile(target, "utf8")).toBe(external);
  });

  it("从退出恢复后验证失败，仅删除本次新建的认证文件", async () => {
    const { args, target } = await prepareRestore();
    await fs.unlink(target);
    args.getAccountInfo.mockResolvedValue(signedOut);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("凭据在查询后被外部切换时，拒绝覆盖原账号备份", async () => {
    const source = path.join(tempRoot, "source-auth.json");
    const info = { accountId: "account-test", userId: "user-test", email: "user@example.test", plan: "plus" };
    const signature = resolveCodexAccountSignature(info).signature;
    const args = { runtimeKey: "native", authJsonPath: source, signature, status: "signed_in" as const, ...info, reason: "test" };
    await fs.writeFile(source, authContent(), "utf8");
    const initial = await upsertCodexAuthBackupAsync(args);
    expect(initial).toMatchObject({ ok: true });
    if (!initial.ok) throw new Error(initial.error);
    await fs.writeFile(source, authContent("account-test", "another-user"), "utf8");
    expect(await upsertCodexAuthBackupAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("账号已变化") });
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${initial.item.id}.json`);
    expect(await readSavedLogin(saved)).toBe(authContent());
  });

  it("API Key 即使残留旧 ChatGPT 令牌，也不能当作旧账号备份", async () => {
    const source = path.join(tempRoot, "source-auth.json");
    const info = { accountId: "account-test", userId: "user-test", email: "user@example.test", plan: "plus" };
    const raw = JSON.parse(authContent());
    await fs.writeFile(source, JSON.stringify({ ...raw, auth_mode: "apikey", OPENAI_API_KEY: "test-api-key" }), "utf8");
    expect(await upsertCodexAuthBackupAsync({ runtimeKey: "native", authJsonPath: source, signature: resolveCodexAccountSignature(info).signature, status: "signed_in", ...info, reason: "test" }))
      .toMatchObject({ ok: false, error: expect.stringContaining("不是可备份") });
    expect(await listCodexAuthBackupsAsync("native")).toEqual([]);
  });

  it("恢复前核对备份内容与元信息，身份不符时保留当前凭据", async () => {
    const { args, target, original } = await prepareSwitch();
    await fs.writeFile(path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`), authContent("other-account"), "utf8");
    expect(await applyCodexAuthBackupAsync(args))
      .toMatchObject({ ok: false, error: expect.stringContaining("账号已变化") });
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it.each([
    ["access_token", "other-workspace", "user-test"],
    ["id_token", "account-test", "other-user"],
  ])("%s 与文件中其他身份信息冲突时不保存、不切换", async (field, workspace, user) => {
    const { args, target, original, next, content } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const raw = JSON.parse(authContent());
    raw.tokens[field] = JSON.parse(authContent(workspace, user)).tokens[field];
    const conflict = JSON.stringify(raw);
    const source = path.join(tempRoot, "source-auth.json");
    await fs.writeFile(source, conflict, "utf8");
    expect(await upsertCodexAuthBackupAsync({
      runtimeKey: "native", authJsonPath: source, ...next, ...resolveCodexAccountSignature(next), reason: "test",
    })).toMatchObject({ ok: false, error: expect.stringContaining("账号已变化") });
    expect(await readSavedLogin(saved)).toBe(content);
    await fs.writeFile(saved, conflict, "utf8");
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("备份账号") });
    expect(args.preserveCurrent).not.toHaveBeenCalled();
    expect(args.resetBridge).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("过期且无法续期的备份不切换，官方工具仍返回旧身份但未续期时恢复原登录", async () => {
    const { args, target, original } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const raw = JSON.parse(authContent("account-test", "user-test", 1));
    await fs.writeFile(saved, JSON.stringify(raw), "utf8");
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("过期") });
    expect(args.getAccountInfo).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
    raw.tokens.refresh_token = "fixture-refresh";
    await fs.writeFile(saved, JSON.stringify(raw), "utf8");
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(args.getAccountInfo).toHaveBeenLastCalledWith(true);
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("切换过期备份时明确要求续期，核对新登录后即使关闭自动记录也要同步备份", async () => {
    const { args, target, next } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const raw = JSON.parse(authContent("account-test", "user-test", 1));
    raw.tokens.refresh_token = "fixture-refresh";
    await fs.writeFile(saved, JSON.stringify(raw), "utf8");
    const refreshed = JSON.parse(authContent("account-test", "user-test", Math.floor(Date.now() / 1000) + 3600));
    refreshed.tokens.refresh_token = "fixture-rotated";
    args.getAccountInfo.mockImplementation(async refresh => {
      if (refresh) await fs.writeFile(target, JSON.stringify(refreshed), "utf8");
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(await fs.readFile(target, "utf8")).toBe(JSON.stringify(refreshed));
    expect(await readSavedLogin(saved)).toBe(JSON.stringify(refreshed));
  });

  it("密钥生效、探测失败或切换中改为密钥时均阻止覆盖", async () => {
    const { args, target, original } = await prepareSwitch();
    args.canUseSubscription.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    for (let attempt = 0; attempt < 3; attempt++)
      expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_SUBSCRIPTION_REQUIRED" });
    expect(args.getAccountInfo).toHaveBeenCalledOnce();
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("写入后核对身份时改用密钥，恢复原登录并重置查询进程", async () => {
    const { args, target, original, next } = await prepareSwitch();
    args.getAccountInfo.mockImplementation(async () => {
      args.canUseSubscription.mockResolvedValue(false);
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(args.resetBridge).toHaveBeenCalledTimes(2);
  });

  it("即使有旧身份字段，也禁止从密钥登录或未经确认的退出状态切换", async () => {
    const { args, target, original, current } = await prepareSwitch();
    args.getAccountInfo.mockReset().mockResolvedValue({ ...current, authMode: "apiKey" });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_SUBSCRIPTION_REQUIRED" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    await fs.unlink(target);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_SUBSCRIPTION_REQUIRED" });
    expect(args.getAccountInfo).toHaveBeenCalledOnce();
  });

  it.each(["身份冲突", "页面缺少工作区", "登录文件变化", "多会话", "混合密钥", "令牌不一致", "受管账号", "备份失败"])(
    "本地恢复遇到%s时停止，保留原文件", async reason => {
      const { args, target, current } = await prepareSwitch();
      const raw = JSON.parse(authContent("current", "user-test", 1, reason === "受管账号" ? "business" : "plus"));
      if (reason === "多会话") raw.other_sessions = [{}];
      if (reason === "混合密钥") raw.OPENAI_API_KEY = "fixture";
      if (reason === "令牌不一致") raw.tokens.id_token = JSON.parse(authContent("other")).tokens.id_token;
      const original = JSON.stringify(raw);
      await fs.writeFile(target, original);
      args.getAccountInfo.mockReset().mockResolvedValue(signedOut);
      if (reason === "身份冲突") args.getAccountInfo.mockRejectedValueOnce(new Error("无法确认 Codex 登录状态"));
      if (reason === "备份失败") args.preserveCurrent.mockResolvedValueOnce({ ok: false, error: "fixture" });
      const expected = { ...current, accountId: reason === "页面缺少工作区" ? null : reason === "登录文件变化" ? "other" : current.accountId };
      expect((await applyCodexAuthBackupAsync({ ...args, expected })).ok).toBe(false);
      expect(args.preserveCurrent).toHaveBeenCalledTimes(reason === "备份失败" ? 1 : 0);
      expect(args.resetBridge).not.toHaveBeenCalled();
      expect(await fs.readFile(target, "utf8")).toBe(original);
    });

  it.each(["未登录", "查询失败"])("恢复时目标账号%s不能用本地身份确认成功，必须回滚", async reason => {
    const { args, target, original } = await prepareSwitch();
    args.getAccountInfo.mockReset().mockResolvedValueOnce(signedOut);
    if (reason === "未登录") args.getAccountInfo.mockResolvedValueOnce(signedOut);
    else args.getAccountInfo.mockRejectedValueOnce(new CodexAccountReadError("renewal failed"));
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("多个窗口同时请求时只执行第一次切换", async () => {
    const { args } = await prepareSwitch();
    const first = applyCodexAuthBackupAsync(args);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_BUSY" });
    expect(await first).toEqual({ ok: true });
    expect(args.resetBridge).toHaveBeenCalledOnce();
  });

  it("切换前保存失败或运行环境变化时不覆盖", async () => {
    const { args, target, original, current } = await prepareSwitch();
    args.getAccountInfo.mockResolvedValue(current);
    const preserveCurrent = vi.fn(async () => ({ ok: false }));
    expect(await applyCodexAuthBackupAsync({ ...args, preserveCurrent }))
      .toMatchObject({ ok: false, error: expect.stringContaining("保存当前账号失败") });
    expect(preserveCurrent).toHaveBeenCalledWith(current, false);
    args.isCurrentRuntime.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("运行环境已变更") });
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it.each(["移走密文", "密文损坏", "同账号旧凭据", "明文替代", "标记删除", "元信息丢失", "元信息错配", "元信息退出", "元信息签名损坏"])(
    "备份 A 后%s，禁止切到 B，也不重建或修补备份", async change => {
      const { args, target, current, original } = await prepareSwitch();
      const dir = path.join(tempRoot, "app-data", "codex-auth-backups");
      /** 对照目录和文件内容，确认停止切换时没有重建被删记录或改写其他备份。 */
      async function snapshot() {
        return Promise.all((await fs.readdir(dir)).sort().map(async name => [name, await fs.readFile(path.join(dir, name))]));
      }
      let changed: Awaited<ReturnType<typeof snapshot>> | undefined;
      /** 保留真实备份步骤，模拟另一个进程在保存成功后改变备份目录。 */
      const preserveCurrent = async (info: CodexAccountInfo) => {
        const result = await args.preserveCurrent(info);
        expect(result).toEqual({ ok: true });
        const saved = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === current.accountId)!;
        const file = path.join(dir, "auth." + saved.id + ".json");
        const meta = path.join(dir, "meta." + saved.id + ".json");
        expect(await readSavedLogin(file)).toBe(original);
        if (change === "移走密文") await fs.rename(file, path.join(tempRoot, "moved"));
        if (change === "密文损坏") await fs.writeFile(file, "invalid");
        if (change === "同账号旧凭据") await fs.writeFile(file, JSON.stringify(storage.encrypt(authContent("current", "user-test", 4_000_000_000)).toString("base64")));
        if (change === "明文替代") await fs.writeFile(file, original);
        if (change === "标记删除") await fs.writeFile(path.join(dir, "deleted." + saved.id), "");
        if (change === "元信息丢失") await fs.unlink(meta);
        if (change === "元信息错配") await fs.writeFile(meta, JSON.stringify({ ...saved, accountId: "other" }));
        if (change === "元信息退出") await fs.writeFile(meta, JSON.stringify({ ...saved, status: "signed_out" }));
        if (change === "元信息签名损坏") await fs.writeFile(meta, JSON.stringify({ ...saved, signature: "other" }));
        changed = await snapshot();
        return result;
      };
      const result = await applyCodexAuthBackupAsync({ ...args, preserveCurrent });
      expect(result).toEqual({ ok: false, error: "保存当前账号失败，未切换账号" });
      expect(args.preserveCurrent).toHaveBeenCalledOnce();
      expect(args.resetBridge).not.toHaveBeenCalled();
      expect(await fs.readFile(target, "utf8")).toBe(original);
      expect(await snapshot()).toEqual(changed);
      expect(await fs.readdir(tempRoot)).not.toContainEqual(expect.stringContaining(".tmp-"));
    });

  it("WSL 临时文件检查权限时丢失原备份，最终写入前停止", async () => {
    const { args, target, current, original } = await prepareSwitch();
    wslMocks.uncToWsl.mockImplementation(file => file.startsWith(target + ".tmp-")
      ? { distro: "TestLinux", wslPath: "/fixture/" + path.basename(file) } : null);
    wslMocks.execInWslAsync.mockImplementationOnce(async () => {
      const saved = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === current.accountId)!;
      await fs.unlink(path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + saved.id + ".json"));
      return "600";
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "保存当前账号失败，未切换账号" });
    expect(wslMocks.execInWslAsync).toHaveBeenCalledOnce();
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(args.resetBridge).not.toHaveBeenCalled();
    expect(await listCodexAuthBackupsAsync("native")).toMatchObject([{ id: args.backupId }]);
  });

  it.each(["刷新密文", "移走密文", "标记删除", "修改身份", "不变"])("WSL 临时文件检查权限期间目标备份%s", async action => {
    const { args, target, original, content } = await prepareSwitch();
    const dir = path.join(tempRoot, "app-data", "codex-auth-backups");
    const saved = path.join(dir, "auth." + args.backupId + ".json");
    const marker = path.join(dir, "deleted." + args.backupId);
    const meta = path.join(dir, "meta." + args.backupId + ".json");
    const updated = JSON.parse(content.replace(/^﻿/, ""));
    updated.tokens.refresh_token = "fixture-new-refresh";
    const updatedAuth = JSON.stringify(updated);
    wslMocks.uncToWsl.mockImplementation(file => file.startsWith(target + ".tmp-")
      ? { distro: "TestLinux", wslPath: "/fixture/" + path.basename(file) } : null);
    wslMocks.execInWslAsync.mockImplementationOnce(async () => {
      if (action === "刷新密文") await fs.writeFile(saved, JSON.stringify(storage.encrypt(updatedAuth).toString("base64")));
      if (action === "移走密文") await fs.unlink(saved);
      if (action === "标记删除") await fs.writeFile(marker, "");
      if (action === "修改身份") {
        const entry = JSON.parse(await fs.readFile(meta, "utf8"));
        await fs.writeFile(meta, JSON.stringify({ ...entry, userId: "external-user" }));
      }
      return "600";
    });
    const unchanged = action === "不变";
    expect(await applyCodexAuthBackupAsync(args)).toEqual(unchanged ? { ok: true } : { ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" });
    expect(await fs.readFile(target, "utf8")).toBe(unchanged ? content : original);
    expect(args.resetBridge).toHaveBeenCalledTimes(unchanged ? 1 : 0);
    expect(await fs.readdir(tempRoot)).not.toContainEqual(expect.stringContaining(".tmp-"));
    if (action === "刷新密文") expect(await readSavedLogin(saved)).toBe(updatedAuth);
    if (action === "移走密文") await expect(fs.stat(saved)).rejects.toMatchObject({ code: "ENOENT" });
    if (action === "标记删除") expect(await fs.readFile(marker, "utf8")).toBe("");
    if (action === "修改身份") expect(JSON.parse(await fs.readFile(meta, "utf8"))).toMatchObject({ userId: "external-user" });
  });

  it.each(["已过期", "已拒绝", "仍可续期"])("原账号的备份%s时按本地恢复条件决定能否切换，不额外联网", async state => {
    const { args, target, current, content } = await prepareSwitch();
    const login = JSON.parse(authContent(current.accountId, "user-test", state === "已拒绝" ? undefined : 1));
    if (state === "仍可续期") login.tokens.refresh_token = "fixture-refresh";
    const original = JSON.stringify(login);
    await fs.writeFile(target, original);
    if (state === "已拒绝") {
      await args.preserveCurrent(current);
      const saved = (await listCodexAuthBackupsAsync("native")).find(item => item.accountId === current.accountId)!;
      vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
      expect(await getCodexAuthBackupUsageAsync("native", saved.id)).toEqual({ expired: true });
    }
    const allowed = state === "仍可续期";
    expect((await applyCodexAuthBackupAsync(args)).ok).toBe(allowed);
    expect(await fs.readFile(target, "utf8")).toBe(allowed ? content : original);
    expect(fetch).toHaveBeenCalledTimes(state === "已拒绝" ? 1 : 0);
  });

  it("替换认证文件前等待异步环境核对，环境变更则停止", async () => {
    const { args, target, original } = await prepareSwitch();
    const isCurrentRuntime = vi.fn(async () => args.preserveCurrent.mock.calls.length === 0);
    expect(await applyCodexAuthBackupAsync({ ...args, isCurrentRuntime }))
      .toMatchObject({ ok: false, error: expect.stringContaining("运行环境已变更") });
    expect(args.preserveCurrent).toHaveBeenCalledOnce();
    expect(args.resetBridge).not.toHaveBeenCalled();
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("替换认证文件后再次等待异步环境核对，环境变更则恢复原登录", async () => {
    const { args, target, original } = await prepareSwitch();
    const isCurrentRuntime = vi.fn(async () => args.resetBridge.mock.calls.length === 0);
    expect(await applyCodexAuthBackupAsync({ ...args, isCurrentRuntime }))
      .toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(args.resetBridge).toHaveBeenCalledTimes(2);
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("弹出确认后、收到切换请求前已经换号，不覆盖用户未确认的登录", async () => {
    const { args, target, original, next } = await prepareSwitch();
    expect(await applyCodexAuthBackupAsync({ ...args, expected: next }))
      .toEqual({ ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(args.resetBridge).not.toHaveBeenCalled();
  });

  it("切换前发现外部已写入新凭据时保留外部登录", async () => {
    const { args, target } = await prepareSwitch();
    const external = authContent("external");
    const preserveCurrent = async (info: CodexAccountInfo) => {
      const saved = await args.preserveCurrent(info);
      await fs.writeFile(target, external, "utf8");
      return saved;
    };
    expect(await applyCodexAuthBackupAsync({ ...args, preserveCurrent })).toEqual({ ok: false, error: "CODEX_SWITCH_ACCOUNT_CHANGED" });
    expect(await fs.readFile(target, "utf8")).toBe(external);
  });

  it("写入前检查失败时保留原文件、清除临时文件且不返回底层异常", async () => {
    const { args, target, original, current } = await prepareSwitch();
    expect(await args.preserveCurrent(current)).toEqual({ ok: true });
    const before = await fs.readdir(tempRoot);
    const stat = fs.lstat;
    vi.spyOn(fs, "lstat").mockImplementationOnce(file => stat(file)).mockRejectedValueOnce(new Error("sensitive information"));
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "切换账号失败" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect((await fs.readdir(tempRoot)).filter(name => !name.endsWith(".lock"))).toEqual(before);
  });

  it("共享登录使用硬链接时保留现有关系，不拆成两份登录文件", async () => {
    const { args, target, original } = await prepareSwitch();
    await fs.link(target, path.join(tempRoot, "linked-auth.json"));
    expect(await applyCodexAuthBackupAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("认证文件路径") });
    expect((await fs.lstat(target)).nlink).toBe(2);
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("查询只返回邮箱时，用认证文件区分同一用户的不同工作区", async () => {
    const { args, target, content, current, next } = await prepareSwitch();
    args.getAccountInfo.mockReset().mockResolvedValue({ ...next, accountId: null, userId: null });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(args.preserveCurrent).toHaveBeenCalledWith(current, false);
    expect(await fs.readFile(target, "utf8")).toBe(content);
  });

  it("切后同一账号刷新令牌时保留新凭据，避免误报恢复失败", async () => {
    const { args, target, next } = await prepareSwitch();
    const updated = JSON.parse(authContent());
    updated.tokens.access_token += "-refreshed";
    const refreshed = JSON.stringify(updated);
    args.getAccountInfo.mockImplementation(async () => {
      await fs.writeFile(target, refreshed, "utf8");
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: true });
    expect(args.resetBridge).toHaveBeenCalledOnce();
    expect(await fs.readFile(target, "utf8")).toBe(refreshed);
  });

  it("核验期间外部写入同账号的不可续期过期登录时，保留可用备份且不覆盖外部写入", async () => {
    const { args, target, content, next } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + args.backupId + ".json");
    const expired = authContent("account-test", "user-test", 1);
    args.getAccountInfo.mockImplementation(async () => {
      await fs.writeFile(target, expired);
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RECOVERY_REQUIRED" });
    expect(await readSavedLogin(saved)).toBe(content);
    expect(await fs.readFile(target, "utf8")).toBe(expired);
  });

  it("正式续期已落盘但查询失败时，保留新备份并恢复原账号", async () => {
    const { args, target, original } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const updated = JSON.parse(authContent("account-test", "user-test", Math.floor(Date.now() / 1000) + 3600));
    updated.tokens.refresh_token = "fixture-rotated";
    args.getAccountInfo.mockImplementation(async () => {
      await fs.writeFile(target, JSON.stringify(updated), "utf8");
      throw new Error("查询进程意外退出");
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(await readSavedLogin(saved)).toBe(JSON.stringify(updated));
  });

  it("续期后备份无法安全更新时，保留磁盘上的新登录和并发修改过的备份", async () => {
    const { args, target, next } = await prepareSwitch();
    const saved = path.join(tempRoot, "app-data", "codex-auth-backups", `auth.${args.backupId}.json`);
    const refreshed = authContent("account-test", "user-test", Math.floor(Date.now() / 1000) + 3600);
    const external = authContent("external");
    args.getAccountInfo.mockImplementation(async () => {
      await fs.writeFile(target, refreshed, "utf8");
      await fs.writeFile(saved, external, "utf8");
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RECOVERY_REQUIRED" });
    expect(await fs.readFile(target, "utf8")).toBe(refreshed);
    expect(await fs.readFile(saved, "utf8")).toBe(external);
  });

  it("切后外部改到同邮箱另一工作区时，不误报成功也不覆盖新登录", async () => {
    const { args, target, next } = await prepareSwitch();
    const external = authContent("other-workspace");
    args.getAccountInfo.mockImplementation(async () => {
      await fs.writeFile(target, external, "utf8");
      return { ...next, accountId: null, userId: null };
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RECOVERY_REQUIRED" });
    expect(await fs.readFile(target, "utf8")).toBe(external);
  });

  it.each(["删除", "损坏"])("写入后核验期间原备份被%s，恢复原登录且不重建备份", async change => {
    const { args, target, original, current, next } = await prepareSwitch();
    let saved = "";
    args.getAccountInfo.mockImplementation(async () => {
      const item = (await listCodexAuthBackupsAsync("native")).find(row => row.accountId === current.accountId)!;
      saved = path.join(tempRoot, "app-data", "codex-auth-backups", "auth." + item.id + ".json");
      if (change === "删除") await fs.unlink(saved);
      else await fs.writeFile(saved, "invalid");
      return next;
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(await fs.readFile(target, "utf8")).toBe(original);
    expect(args.resetBridge).toHaveBeenCalledTimes(2);
    if (change === "删除") await expect(fs.stat(saved)).rejects.toMatchObject({ code: "ENOENT" });
    else expect(await fs.readFile(saved, "utf8")).toBe("invalid");
  });

  it("切后识别到同用户的错误工作区时恢复原登录并重置查询进程", async () => {
    const { args, target, original, current } = await prepareSwitch();
    args.getAccountInfo.mockResolvedValue(current);
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RESTORED" });
    expect(args.resetBridge).toHaveBeenCalledTimes(2);
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("验证期间发生外部切换时不覆盖第三方写入，提示用户重新检查", async () => {
    const { args, target } = await prepareSwitch();
    const external = authContent("external");
    args.getAccountInfo.mockImplementation(async () => {
      await fs.writeFile(target, external, "utf8");
      throw new Error("sensitive information");
    });
    expect(await applyCodexAuthBackupAsync(args)).toEqual({ ok: false, error: "CODEX_SWITCH_RECOVERY_REQUIRED" });
    expect(args.resetBridge).toHaveBeenCalledTimes(2);
    expect(await fs.readFile(target, "utf8")).toBe(external);
  });

  it("首次恢复没有现有认证文件时无需查询旧账号", async () => {
    const getAccountInfo = vi.fn();
    expect(await preserveCodexAuthBeforeSwitchAsync({ runtimeKey: "native", authJsonPath: path.join(tempRoot, "missing-auth.json"), getAccountInfo }))
      .toEqual({ ok: true });
    expect(getAccountInfo).not.toHaveBeenCalled();
  });

  it("切换前成功备份现有凭据并标记备份原因", async () => {
    const source = path.join(tempRoot, "source-auth.json");
    await fs.writeFile(source, authContent(), "utf8");
    const info = { accountId: "account-test", userId: "user-test", email: "user@example.test", plan: "plus" };
    expect(await preserveCodexAuthBeforeSwitchAsync({ runtimeKey: "native", authJsonPath: source, getAccountInfo: async () => info }))
      .toEqual({ ok: true });
    expect(await listCodexAuthBackupsAsync("native")).toMatchObject([{ reason: "before-switch", userId: "user-test" }]);
  });

  it("切换前账号查询失败或无法识别已有文件时阻止覆盖", async () => {
    const source = path.join(tempRoot, "source-auth.json");
    await fs.writeFile(source, authContent(), "utf8");
    const getAccountInfo = vi.fn().mockRejectedValueOnce(new Error("query unavailable"))
      .mockResolvedValueOnce({ accountId: null, userId: null, email: null, plan: null });
    const args = { runtimeKey: "native", authJsonPath: source, getAccountInfo };
    expect(await preserveCodexAuthBeforeSwitchAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("query unavailable") });
    expect(await preserveCodexAuthBeforeSwitchAsync(args)).toMatchObject({ ok: false, error: expect.stringContaining("无法确认") });
    expect(await fs.readFile(source, "utf8")).toBe(authContent());
  });

  it("切换前备份失败时透传失败，不能继续覆盖凭据", async () => {
    const source = path.join(tempRoot, "source-auth.json");
    await fs.writeFile(source, authContent("changed-account"), "utf8");
    const info = { accountId: "account-test", userId: "user-test", email: "user@example.test", plan: "plus" };
    expect(await preserveCodexAuthBeforeSwitchAsync({ runtimeKey: "native", authJsonPath: source, getAccountInfo: async () => info }))
      .toMatchObject({ ok: false, error: expect.stringContaining("账号已变化") });
    expect(await listCodexAuthBackupsAsync("native")).toEqual([]);
  });
});
