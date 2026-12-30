import { afterEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';

const settingsMock = vi.hoisted(() => ({
  terminalCapabilities: {
    normalizeTerm: true,
    trueColor: false,
  } as { normalizeTerm: boolean; trueColor: boolean; terminalsPerChannel?: 0 | 1 | 4 },
  getSettings: vi.fn(),
  getTerminalCapabilitySettings: vi.fn(),
  getTerminalProxyEnabled: vi.fn(() => true),
}));

vi.mock('node-pty', () => ({
  spawn: vi.fn(),
}));

vi.mock('./windowsPathEnvironment.js', () => ({
  refreshWindowsEnvironment: vi.fn(async (env) => env),
}));

vi.mock('./windowsDesktopVersion.js', () => ({
  readWindowsDesktopVersion: vi.fn(async () => null),
}));

vi.mock('./wslConptyProxy.js', async () => {
  const actual = await vi.importActual<typeof import('./wslConpty')>('./wslConpty');
  return {
    spawnIsolatedWslConpty: vi.fn(async (options) => new actual.WslConptyPty(options as any)),
  };
});

vi.mock('./settings.js', () => ({
  default: {
    getSettings: () => {
      settingsMock.getSettings();
      return { terminal: 'pwsh', terminalCapabilities: settingsMock.terminalCapabilities };
    },
    getTerminalCapabilitySettings: () => {
      settingsMock.getTerminalCapabilitySettings();
      return settingsMock.terminalCapabilities;
    },
    getTerminalProxyEnabled: () => settingsMock.getTerminalProxyEnabled(),
  },
}));

vi.mock('./debugConfig.js', () => ({
  getDebugConfig: () => ({ terminal: { pty: { debug: false } } }),
}));

vi.mock('./log.js', () => ({
  perfLogger: { log: vi.fn() },
}));

vi.mock("./adminTerminal.js", () => ({ spawnAdminPty: vi.fn() }));

import { spawnAdminPty } from "./adminTerminal.js";
import { PTYManager } from './pty';
import * as pty from 'node-pty';
import { refreshWindowsEnvironment } from './windowsPathEnvironment.js';
import { readWindowsDesktopVersion } from './windowsDesktopVersion.js';

describe('PTYManager', () => {
  it("本地 POSIX 联动会话在指定项目启动，普通终端不受影响", async () => {
    const platform = vi.spyOn(os, "platform").mockReturnValue("linux");
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn).mockReset().mockImplementation(() => createPtyStub() as any);
    try {
      for (const controlled of [true, false]) {
        const { id } = await manager.openWSLConsole({ winPath: "\\workspace\\demo", env: controlled ? { CF_LINK: "fixture" } : {} });
        expect(spawn.mock.lastCall?.[2]?.cwd).toBe(controlled ? "/workspace/demo" : undefined);
        manager.close(id);
      }
    } finally { platform.mockRestore(); }
  });

  it("终端关闭后丢弃迟到的 Codex 能力探测结果", async () => {
    const manager = new PTYManager(() => []);
    vi.mocked(pty.spawn).mockReset().mockReturnValue(createPtyStub() as any);
    let finishProbe!: (info: { supported: boolean }) => void;
    const probe = new Promise<{ supported: boolean }>((resolve) => { finishProbe = resolve; });
    const { id } = await manager.openWSLConsole({ terminal: "cmd", probeCodexTranscriptJump: () => probe });
    const pending = manager.getCodexTranscriptJump(id);
    manager.close(id);
    finishProbe({ supported: true });
    expect(await pending).toBeUndefined();
  });

  it("拒绝管理员请求时不启动普通终端，后续新建不继承权限", async () => {
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn).mockReset().mockReturnValue(createPtyStub() as any);
    const elevated = vi.mocked(spawnAdminPty).mockReset().mockRejectedValueOnce(new Error("UAC_CANCELLED"));
    await expect(manager.openWSLConsole({ terminal: "cmd", admin: true })).rejects.toThrow("UAC_CANCELLED");
    await expect(manager.openWSLConsole({ terminal: "wsl", admin: true })).rejects.toThrow("local Windows");
    expect(spawn).not.toHaveBeenCalled();
    expect(elevated).toHaveBeenCalledTimes(1);
    await manager.openWSLConsole({ terminal: "cmd" });
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it("准备环境时失去联动授权，不能再创建普通终端或请求提权", async () => {
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn).mockReset();
    const elevated = vi.mocked(spawnAdminPty).mockReset();
    for (const admin of [false, true]) {
      let valid = true;
      await expect(manager.openWSLConsole({
        terminal: "cmd", admin, authorized: () => valid,
        prepareEditor: async () => { valid = false; },
      })).rejects.toThrow("Session ended");
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(elevated).not.toHaveBeenCalled();
    expect(manager.getActiveSessionCount()).toBe(0);
  });

  it("管理员终端沿用会话输入、尺寸与关闭流程", async () => {
    const manager = new PTYManager(() => []);
    const proc = createPtyStub();
    vi.mocked(spawnAdminPty).mockResolvedValueOnce(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: "cmd", admin: true });
    manager.write(id, "hello");
    manager.resize(id, 90, 30);
    manager.close(id);
    expect(proc.write).toHaveBeenCalledWith("hello");
    expect(proc.resize).toHaveBeenCalledWith(90, 30);
    expect(proc.kill).toHaveBeenCalled();
  });

  it.each<{ provider: string; version: 'win10' | 'win11'; env: Record<string, string> }>([
    { provider: 'Claude', version: 'win11', env: { CLAUDE_CODEXFLOW_PROVIDER_ID: 'claude' } },
    { provider: 'Codex', version: 'win10', env: { CODEXFLOW_NOTIFY_PROVIDER_ID: 'codex' } },
  ])('$provider 在 $version 使用随包 ConPTY，加载失败时回退系统', async ({ version, env }) => {
    vi.mocked(readWindowsDesktopVersion).mockResolvedValue(version);
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);
    await manager.openWSLConsole({ terminal: 'pwsh', env });
    expect(spawn.mock.calls[0]?.[2]).toMatchObject({ useConptyDll: true });
    spawn.mockReset();
    spawn.mockImplementationOnce(() => { throw new Error('bundled unavailable'); });
    spawn.mockReturnValue(createPtyStub() as any);
    await manager.openWSLConsole({ terminal: 'pwsh', env });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[0]?.[2]).toMatchObject({ useConptyDll: true });
    expect((spawn.mock.calls[1]?.[2] as { useConptyDll?: boolean }).useConptyDll).toBeUndefined();
  });

  it.each([[undefined, 4], [1, 1], [0, 0]] as const)('输出通道设置为 %s 时，新终端带上限 %s，随包和系统宿主一致', async (saved, conoutShare) => {
    settingsMock.terminalCapabilities.terminalsPerChannel = saved;
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockImplementation(() => createPtyStub() as any);
    await manager.openWSLConsole({ terminal: 'cmd' });
    await manager.openWSLConsole({ terminal: 'pwsh', env: { CLAUDE_CODEXFLOW_PROVIDER_ID: 'claude' } });
    expect(spawn.mock.calls.map(([, , options]) => (options as pty.IWindowsPtyForkOptions).conoutShare)).toEqual([conoutShare, conoutShare]);
  });

  it.each<{ session: string; version: 'win10' | 'win11' | null; env?: Record<string, string> }>([
    { session: 'Codex', version: 'win11', env: { CODEXFLOW_NOTIFY_PROVIDER_ID: 'codex' } },
    { session: 'Codex', version: null, env: { CODEXFLOW_NOTIFY_PROVIDER_ID: 'codex' } },
    { session: '普通终端', version: 'win10' },
  ])('$version 的 $session 使用系统宿主', async ({ version, env }) => {
    vi.mocked(readWindowsDesktopVersion).mockResolvedValue(version);
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);

    await manager.openWSLConsole({ terminal: 'pwsh', env });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect((spawn.mock.calls[0]?.[2] as pty.IWindowsPtyForkOptions).useConptyDll).toBeUndefined();
  });

  it('仅随包 Win10 Codex 会话过滤独立的颜色应答，回退会话和正常输入照常写入', async () => {
    vi.mocked(readWindowsDesktopVersion).mockResolvedValue('win10');
    const manager = new PTYManager(() => []);
    const bundled = createPtyStub();
    const system = createPtyStub();
    const spawn = vi.mocked(pty.spawn).mockReset()
      .mockReturnValueOnce(bundled as any)
      .mockImplementationOnce(() => { throw new Error('bundled unavailable'); })
      .mockReturnValueOnce(system as any);
    const options = { terminal: 'pwsh' as const, env: { CODEXFLOW_NOTIFY_PROVIDER_ID: 'codex' } };
    const primary = await manager.openWSLConsole(options);
    const fallback = await manager.openWSLConsole(options);
    const colorReply = '\x1b]10;rgb:cccc/cccc/cccc\x1b\\';

    manager.write(primary.id, colorReply);
    manager.write(primary.id, '\x1b]11;rgb:0c0c/0c0c/0c0c\x07');
    manager.write(primary.id, `中文输入${colorReply}`);
    manager.write(fallback.id, colorReply);

    expect(bundled.write.mock.calls).toEqual([[`中文输入${colorReply}`]]);
    expect(system.write.mock.calls).toEqual([[colorReply]]);
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  afterEach(() => {
    vi.mocked(readWindowsDesktopVersion).mockReset().mockResolvedValue(null);
    vi.mocked(refreshWindowsEnvironment).mockReset();
    vi.mocked(refreshWindowsEnvironment).mockImplementation(async (env) => env);
    settingsMock.terminalCapabilities.normalizeTerm = true;
    settingsMock.terminalCapabilities.trueColor = false;
    settingsMock.terminalCapabilities.terminalsPerChannel = undefined;
    settingsMock.getSettings.mockClear();
    settingsMock.getTerminalCapabilitySettings.mockClear();
    settingsMock.getTerminalProxyEnabled.mockReset();
    settingsMock.getTerminalProxyEnabled.mockReturnValue(true);
  });

  it.each(['windows', 'pwsh', 'cmd'] as const)('%s 使用补入最新路径的环境，不修改主进程', async (terminal) => {
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);
    const originalPath = process.env.Path;
    vi.mocked(refreshWindowsEnvironment).mockImplementationOnce(async (env) => ({ ...env, Path: 'X:\\Apps\\agy\\bin', GEMINI_API_KEY: 'user-example' }));

    await manager.openWSLConsole({ terminal });

    expect(spawn.mock.calls[0]?.[2]?.env?.Path).toBe('X:\\Apps\\agy\\bin');
    expect(spawn.mock.calls[0]?.[2]?.env?.GEMINI_API_KEY).toBe('user-example');
    expect(process.env.Path).toBe(originalPath);
  });

  it('Windows 运行中新增 CODEX_HOME 后，只有新建的终端使用刷新后的登录目录', async () => {
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn).mockReset().mockImplementation(() => createPtyStub() as any);
    const home = path.join(os.tmpdir(), 'codex-home-fixture');
    const options = { terminal: 'pwsh' as const, baseEnvironment: {} };
    const first = await manager.openWSLConsole(options);
    vi.mocked(refreshWindowsEnvironment).mockResolvedValueOnce({ CODEX_HOME: home });
    const second = await manager.openWSLConsole(options);
    expect(spawn.mock.calls[0][2]?.env?.CODEX_HOME).toBeUndefined();
    expect(spawn.mock.calls[1][2]?.env?.CODEX_HOME).toBe(home);
    expect(options.baseEnvironment).toEqual({});
    manager.close(first.id);
    manager.close(second.id);
  });

  it.each(['Path', 'PATH', 'path'])('显式指定 %s 时尊重自定义环境', async (key) => {
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);
    vi.mocked(refreshWindowsEnvironment).mockImplementationOnce(async (env) => ({ ...env, Path: 'X:\\System', GEMINI_API_KEY: 'user-example' }));

    await manager.openWSLConsole({ terminal: 'pwsh', env: { [key]: 'X:\\Custom' } });

    expect(refreshWindowsEnvironment).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[2]?.env?.[key]).toBe('X:\\Custom');
    expect(spawn.mock.calls[0]?.[2]?.env?.GEMINI_API_KEY).toBe('user-example');
    expect(Object.keys(spawn.mock.calls[0]?.[2]?.env || {}).filter((name) => name.toLowerCase() === 'path')).toEqual([key]);
  });

  it('会话显式密钥覆盖最新用户环境，且终端能力在刷新后处理', async () => {
    const manager = new PTYManager(() => []);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);
    vi.mocked(refreshWindowsEnvironment).mockImplementationOnce(async (env) => ({
      ...env, GEMINI_API_KEY: 'user-example', TERM: 'dumb', NO_COLOR: '1',
    }));

    await manager.openWSLConsole({ terminal: 'pwsh', env: { gemini_api_key: 'session-example' } });

    const env = spawn.mock.calls[0]?.[2]?.env;
    expect(env?.gemini_api_key).toBe('session-example');
    expect(env).not.toHaveProperty('GEMINI_API_KEY');
    expect(env?.TERM).toBe('xterm-256color');
    expect(env).not.toHaveProperty('NO_COLOR');
  });

  /**
   * 创建带可观察 IPC 发送能力的窗口桩。
   */
  function createWindowStub() {
    const send = vi.fn();
    return {
      send,
      win: {
        isDestroyed: () => false,
        webContents: {
          isDestroyed: () => false,
          mainFrame: {
            isDestroyed: () => false,
            send,
          },
        },
      },
    };
  }

  /**
   * 创建满足 PTYManager 注册监听所需的最小 PTY 桩。
   */
  function createPtyStub() {
    return {
      onData: vi.fn(),
      onExit: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      write: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
  }

  it("仅接受本次回车之后同一终端的完整回执，兼容分片和大量历史输出", async () => {
    const manager = new PTYManager(() => []);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: "cmd", modelProvider: "codex" });
    const [output] = proc.onData.mock.calls[0];
    try {
      output("old\r\n".repeat(3000) + "• Model changed to gpt-a high for this session only");
      manager.write(id, "\r");
      output("• Model\x1b[1Cchanged to gpt-b low for this");
      expect(await manager.readModelReceipt(id)).toBeUndefined();
      output(" session only\r\n");
      expect(await manager.readModelReceipt(id)).toMatchObject({ model: "gpt-b", effort: "low" });
      manager.write(id, "\r");
      expect(await manager.readModelReceipt(id)).toBeUndefined();
      expect(await manager.readModelReceipt("another")).toBeUndefined();
    } finally { manager.disposeAll(); }
  });

  it("会话文件优先于重绘的旧提示，即使 WSL 文件时间早于宿主回车时间", async () => {
    const manager = new PTYManager(() => []);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const receipt = { at: Date.now() - 500, provider: "grok" as const, model: "new", effort: "low" };
    const { id } = await manager.openWSLConsole({ terminal: "cmd", modelProvider: "grok", readModelReceipt: async () => receipt });
    const [output] = proc.onData.mock.calls[0];
    try {
      manager.write(id, "\r");
      output("Switched to Old (high effort)");
      expect(await manager.readModelReceipt(id)).toEqual(receipt);
    } finally { manager.disposeAll(); }
  });

  it("Antigravity 的目录仅跟随各自的存活终端", async () => {
    const manager = new PTYManager(() => []);
    vi.mocked(pty.spawn).mockReset().mockImplementation(() => createPtyStub() as any);
    const custom = await manager.openWSLConsole({ terminal: "cmd", modelProvider: "antigravity", agy: { dir: "fixture", customKey: true } });
    const cli = await manager.openWSLConsole({ terminal: "cmd", modelProvider: "antigravity" });
    expect(manager.getAgyProfile(custom.id)).toEqual({ dir: "fixture", customKey: true });
    expect(manager.getAgyProfile(cli.id)).toEqual({ dir: "", customKey: false });
    manager.disposeAll();
    expect(manager.getAgyProfile(custom.id)).toBeUndefined();
  });

  it("Antigravity 切换后继续重放长历史，跨片段的回执仍可用且不跨回车", async () => {
    const manager = new PTYManager(() => []);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: "cmd", modelProvider: "antigravity" });
    const [output] = proc.onData.mock.calls[0];
    try {
      manager.write(id, "\r");
      output("⎿  Model set");
      output(" to Demo (High) with a 512K context window\r\n" + "history\r\n".repeat(20000));
      expect(await manager.readModelReceipt(id)).toMatchObject({ model: "Demo", effort: "high" });
      manager.write(id, "\r");
      output("history\r\n");
      expect(await manager.readModelReceipt(id)).toBeUndefined();
    } finally { manager.disposeAll(); }
  });

  it("Codex 主会话状态跨分片和回放裁剪保留，清除和关闭后失效", async () => {
    const { win, send } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: "cmd", modelProvider: "codex" });
    const [output] = proc.onData.mock.calls[0];
    try {
      output("\x1b]7501;state=idle:app=codex:id=child\x07\x1b]7501;state=idle:app=claude-code\x07");
      expect(manager.getCodexState(id)).toBeUndefined();
      output("\x1b]7501;state=blocked:app=codex:kind=permission:id=startup/trust\x07");
      expect(manager.getCodexState(id)).toBe("trust");
      output("\x1b]7501;state=clear:id=startup/trust\x07");
      expect(manager.getCodexState(id)).toBe("clear");
      for (const char of "\x1b]7501;app=codex:state=idle\x1b") output(char);
      expect(manager.getCodexState(id)).toBe("clear");
      output("\\");
      output("x".repeat(1_300_000));
      expect(manager.snapshotForAttach(id).includes("7501")).toBe(false);
      expect(manager.getCodexState(id)).toBe("idle");
      expect(send.mock.lastCall?.[1].codexState).toBe("idle");
      output("\x1b]7501;state=working:app=codex\x07\x1b]7501;state=blocked:app=codex\x07");
      output("\x1b]7501;state=clear:id=child\x07\x1b]7501;state=idle:app=codex:msg=%%%\x07");
      expect(manager.getCodexState(id)).toBe("blocked");
      output("\x1b]7501;state=clear\x07");
      expect(manager.getCodexState(id)).toBe("clear");
      manager.close(id);
      expect(manager.getCodexState(id)).toBeUndefined();
    } finally { manager.disposeAll(); }
  });

  it.each([350_000, 950_000, 1_300_000])("Codex 在 %i 字符后接手，保留全屏、输入模式和画面，不重发旧查询", async (length) => {
    const manager = new PTYManager(() => []);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: "cmd", modelProvider: "codex" });
    const [output] = proc.onData.mock.calls[0];
    try {
      output("\x1b[?2004h\x1b[?10");
      output("49h\x1b[?1003;1006h");
      output("x".repeat(length));
      output("\x1b[6n\x1b[H空闲画面");
      const snapshot = manager.snapshotForAttach(id);
      expect(snapshot.startsWith("\x1b[?1049;1003;1006;2004h")).toBe(true);
      expect(snapshot.endsWith("\x1b[H空闲画面")).toBe(true);
      expect(snapshot.includes("\x1b[6n")).toBe(false);
      expect(manager.snapshotForAttach(id) === snapshot).toBe(true);
      expect(manager.getBacklog(id, 20).endsWith("\x1b[6n\x1b[H空闲画面")).toBe(true);
      output("\x1b[?1049l提示符>");
      expect(manager.snapshotForAttach(id).endsWith("\x1b[?1049l提示符>")).toBe(true);
    } finally { manager.disposeAll(); }
  });

  it.each([undefined, "codex"] as const)("%s 在普通屏幕开始回放时保持原文，后续进入全屏不影响之前的历史", async (modelProvider) => {
    const manager = new PTYManager(() => []);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: "cmd", modelProvider });
    const [output] = proc.onData.mock.calls[0];
    try {
      const entry = "\x1b[?1049h";
      output("普通输出" + entry + "短会话");
      expect(manager.snapshotForAttach(id)).toBe("普通输出" + entry + "短会话");
      output("x".repeat(350_000));
      if (!modelProvider) expect(manager.snapshotForAttach(id) === manager.getBacklog(id)).toBe(true);
      for (const reset of ["\x1b[?1049l", "\x1bc"]) {
        output(reset + "y".repeat(350_000) + "普通历史" + entry + "全屏");
        expect(manager.snapshotForAttach(id) === manager.getBacklog(id, 900_000)).toBe(true);
      }
    } finally { manager.disposeAll(); }
  });

  it.each([undefined, "codex"] as const)("%s 只在 Codex 快照中去掉完整旧查询，不改颜色设置、原文和实时流", async (modelProvider) => {
    const { win, send } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: "cmd", modelProvider });
    const [output] = proc.onData.mock.calls[0];
    const queries = "\x1b]11;?\x07\x1b]11;?\x1b\\\x1bP$qm\x1b\\";
    const keep = "\x1b]11;#123456\x07内容\x1b]11;?";
    try {
      output(queries.slice(0, 4));
      output(queries.slice(4, -2));
      output(queries.slice(-2) + keep);
      expect(manager.snapshotForAttach(id)).toBe(modelProvider ? keep : queries + keep);
      expect(manager.getBacklog(id)).toBe(queries + keep);
      expect(send.mock.calls.map(([, packet]) => packet.data)).toEqual([queries + keep]);
    } finally { manager.disposeAll(); }
  });

  it("普通终端的早到提示符、未分发片段和后续输入回显以快照为界", async () => {
    vi.useFakeTimers();
    const { win, send } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    try {
      const proc = createPtyStub();
      vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
      const { id } = await manager.openWSLConsole({ terminal: "cmd" });
      const [output] = proc.onData.mock.calls[0];
      output("早到提示符");
      vi.advanceTimersByTime(32);
      output(">");
      expect(manager.snapshotForAttach(id)).toBe("早到提示符>");
      expect(send.mock.calls.map(([, packet]) => packet.data)).toEqual(["早到提示符", ">"]);
      send.mockClear();
      output("第一段输入");
      vi.advanceTimersByTime(32);
      expect(send.mock.calls.map(([, packet]) => packet.data)).toEqual(["第一段输入"]);
    } finally {
      manager.disposeAll();
      vi.useRealTimers();
    }
  });

  it('显式指定终端时应从内存读取能力设置，不加载完整设置与 WSL 列表', async () => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);

    await manager.openWSLConsole({ terminal: 'pwsh' });

    expect(settingsMock.getTerminalCapabilitySettings).toHaveBeenCalledTimes(1);
    expect(settingsMock.getSettings).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, 'xterm-256color'],
    ['', 'xterm-256color'],
    ['dumb', 'xterm-256color'],
    ['DUMB', 'xterm-256color'],
    ['screen-256color', 'screen-256color'],
  ])('打开 PTY 时应安全归一化 TERM：%s -> %s', async (term, expected) => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);

    await manager.openWSLConsole({
      terminal: 'pwsh',
      env: term === undefined ? {} : { TERM: term },
    });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[2]?.env?.TERM).toBe(expected);
  });

  it.each(['windows', 'pwsh', 'cmd'] as const)('%s 自动启动命令应等待前端双向绑定', async (terminal) => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    const proc = createPtyStub();
    spawn.mockReset();
    spawn.mockReturnValue(proc as any);

    const opened = await manager.openWSLConsole({ terminal, startupCmd: 'codex --yolo' });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(proc.write).not.toHaveBeenCalled();
    expect((spawn.mock.calls[0]?.[2] as { useConptyDll?: boolean } | undefined)?.useConptyDll).toBeUndefined();
    manager.ready(opened.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(proc.write).toHaveBeenCalledWith('codex --yolo\r');
    manager.ready(opened.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(proc.write).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['windows', 'gemini', ' --yolo'],
    ['pwsh', 'gemini', ' --yolo'],
    ['windows', "& 'gemini'", " '--resume' 'latest'"],
    ['pwsh', "& 'gemini'", " '-i' 'hello there'"],
    ['pwsh', "& './bin/gemini.cmd'", " '--resume' 'latest'"],
  ] as const)('%s 使用 Gemini 的应用入口并保留参数 %s%s', async (terminal, entry, args) => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal, modelProvider: 'gemini', startupCmd: entry + args });
    manager.ready(id);
    await new Promise<void>(resolve => setImmediate(resolve));
    const sent = proc.write.mock.calls[0][0];
    expect(sent).toContain(entry.includes('/') ? entry + args + ';' : '}' + args + ';');
    expect(sent.includes('Get-Command gemini -CommandType Application')).toBe(!entry.includes('/'));
  });

  it.each([
    ['windows', 'codex'], ['pwsh', 'claude'], ['cmd', 'gemini'], ['wsl', 'antigravity'], ['cmd', 'grok'],
  ] as const)('%s 下 %s 异常退出后恢复终端、送出末尾输出并停止写入', async (terminal, modelProvider) => {
    const { win, send } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({
      terminal, startupCmd: modelProvider === 'codex' ? 'codex' : 'agent resume example', modelProvider,
      prepareStartupCommand: modelProvider === 'codex' ? () => () => 'agent resume example' : undefined,
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    manager.ready(id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const command = proc.write.mock.calls[0][0];
    if (terminal === 'wsl') expect(command).toBe("bash -lc 'agent resume example' || exit $?\r");
    else if (terminal === 'cmd') expect(command).toBe('agent resume example || exit\r');
    else expect(command).toContain('agent resume example; if (!$? -or $LASTEXITCODE) { if ($LASTEXITCODE) { exit $LASTEXITCODE }');
    expect(command).not.toContain('\x1b');
    expect(await manager.getUltrafastCatalog(id)).toBeUndefined();
    proc.onData.mock.calls[0][0]('tail');
    proc.onExit.mock.calls[0][0]({ exitCode: 37 });
    expect(send).toHaveBeenNthCalledWith(1, 'pty:data', { id, data: expect.stringContaining('tail\x18\x1b[?2026l') });
    expect(send.mock.calls[0][1].data).toContain('\x1b[?9001;');
    expect(send.mock.calls[0][1].data).toContain('\x1b[?1049l');
    expect(send).toHaveBeenNthCalledWith(2, 'pty:exit', { id, exitCode: 37 });
    manager.write(id, 'late message');
    expect(proc.write).toHaveBeenCalledTimes(1);
  });

  it.each([0, 9])('引擎退出时区分正常结束和信号 %s', async (signal) => {
    const { win, send } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const proc = createPtyStub();
    vi.mocked(pty.spawn).mockReset().mockReturnValue(proc as any);
    const { id } = await manager.openWSLConsole({ terminal: 'cmd', startupCmd: 'codex', modelProvider: 'codex' });
    proc.onExit.mock.calls[0][0]({ exitCode: 0, signal });
    expect(send).toHaveBeenCalledTimes(signal ? 2 : 1);
    expect(send).toHaveBeenLastCalledWith('pty:exit', { id, exitCode: signal ? 137 : 0 });
  });

  it('输出通道断开时保留已有输出并留下说明，再报告退出；普通的非零退出不提示', async () => {
    const platform = vi.spyOn(os, 'platform').mockReturnValue('win32');
    try {
      const { win, send } = createWindowStub();
      const manager = new PTYManager(() => [win as any]);
      const procs = [createPtyStub(), createPtyStub()];
      vi.mocked(pty.spawn).mockReset().mockReturnValueOnce(procs[0] as any).mockReturnValueOnce(procs[1] as any);
      const lost = await manager.openWSLConsole({ terminal: 'cmd' });
      const failed = await manager.openWSLConsole({ terminal: 'cmd' });
      procs[0].onData.mock.calls[0][0]('已有输出');
      procs[0].onExit.mock.calls[0][0]({ exitCode: -1, signal: 13 });
      procs[1].onExit.mock.calls[0][0]({ exitCode: -1 });
      expect(send.mock.calls).toEqual([
        ['pty:data', { id: lost.id, data: expect.stringMatching(/^已有输出[^]*\x1b\[\?1049l[^]*\x1b\[\?7h\x1b\[r\x1b\[999;1H\r\n\x1b\[33mTerminal output was interrupted/) }],
        ['pty:exit', { id: lost.id, exitCode: -1 }],
        ['pty:exit', { id: failed.id, exitCode: -1 }],
      ]);
    } finally { platform.mockRestore(); }
  });

  it('Windows 原生终端在首次 resize 暂停结束前不应启动 Codex', async () => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    const proc = createPtyStub();
    spawn.mockReset();
    spawn.mockReturnValue(proc as any);

    const select = vi.fn(() => 'codex --yolo');
    const opened = await manager.openWSLConsole({
      terminal: 'pwsh', startupCmd: 'codex',
      prepareStartupCommand: (_, __, markUltrafast) => () => { markUltrafast('models.json'); return select(); },
    });
    manager.pause(opened.id);
    manager.ready(opened.id);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(proc.write).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    const pendingCatalog = manager.getUltrafastCatalog(opened.id);
    manager.resume(opened.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(proc.write).toHaveBeenCalledTimes(1);
    expect(proc.write).toHaveBeenCalledWith('codex --yolo\r');
    expect(await pendingCatalog).toBe('models.json');
    expect(await manager.getUltrafastCatalog(opened.id)).toBe('models.json');
    manager.close(opened.id);
    expect(await manager.getUltrafastCatalog(opened.id)).toBeUndefined();
  });

  it('旧渲染层未发送 ready 时应在 2 秒后兜底启动原生终端命令', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { win } = createWindowStub();
      const manager = new PTYManager(() => [win as any]);
      const spawn = vi.mocked(pty.spawn);
      const proc = createPtyStub();
      spawn.mockReset();
      spawn.mockReturnValue(proc as any);

      await manager.openWSLConsole({ terminal: 'cmd', startupCmd: 'codex --yolo' });
      expect(proc.write).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(proc.write).toHaveBeenCalledWith('codex --yolo\r');
    } finally {
      vi.useRealTimers();
    }
  });

  it('原生终端关闭后应取消尚未释放的启动命令', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { win } = createWindowStub();
      const manager = new PTYManager(() => [win as any]);
      const spawn = vi.mocked(pty.spawn);
      const proc = createPtyStub();
      spawn.mockReset();
      spawn.mockReturnValue(proc as any);

      const opened = await manager.openWSLConsole({ terminal: 'pwsh', startupCmd: 'codex --yolo' });
      manager.close(opened.id);
      manager.ready(opened.id);
      await vi.advanceTimersByTimeAsync(2_000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(proc.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('应过滤 dumb 父进程注入的 NO_COLOR，但保留终端显式设置', async () => {
    const previousTerm = process.env.TERM;
    const previousNoColor = process.env.NO_COLOR;
    process.env.TERM = 'dumb';
    process.env.NO_COLOR = '1';
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);

    try {
      await manager.openWSLConsole({ terminal: 'pwsh' });
      expect(spawn.mock.calls[0]?.[2]?.env?.TERM).toBe('xterm-256color');
      expect(spawn.mock.calls[0]?.[2]?.env).not.toHaveProperty('NO_COLOR');

      await manager.openWSLConsole({ terminal: 'cmd', env: { NO_COLOR: '1' } });
      expect(spawn.mock.calls[1]?.[2]?.env).toHaveProperty('NO_COLOR', '1');

      process.env.TERM = 'screen-256color';
      await manager.openWSLConsole({ terminal: 'windows' });
      expect(spawn.mock.calls[2]?.[2]?.env).toHaveProperty('NO_COLOR', '1');
    } finally {
      if (previousTerm === undefined) delete process.env.TERM;
      else process.env.TERM = previousTerm;
      if (previousNoColor === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = previousNoColor;
    }
  });

  it.each(['windows', 'pwsh', 'cmd', 'wsl'] as const)('%s 关闭终端代理时应清理刷新和会话中的代理变量', async (terminal) => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);
    settingsMock.getTerminalProxyEnabled.mockReturnValue(false);
    vi.mocked(refreshWindowsEnvironment).mockImplementationOnce(async (env) => ({
      ...env, Path: 'X:\\Tools\\bin', ALL_PROXY: 'http://proxy.example:8080',
    }));

    await manager.openWSLConsole({
      terminal,
      env: {
        HTTP_PROXY: 'http://127.0.0.1:7890',
        https_proxy: 'http://127.0.0.1:7890',
        WSLENV: 'HTTP_PROXY/u:CODEXFLOW_PROXY/u:TERM/u',
      },
    });

    const env = spawn.mock.calls[0]?.[2]?.env as Record<string, string>;
    expect(env).not.toHaveProperty('HTTP_PROXY');
    expect(env).not.toHaveProperty('https_proxy');
    expect(env).not.toHaveProperty('ALL_PROXY');
    expect(env).toHaveProperty('NO_PROXY', '*');
    expect(env.WSLENV.split(':')).toContain('TERM/u');
    expect(env.WSLENV).not.toMatch(/HTTP_PROXY|CODEXFLOW_PROXY|https_proxy/);
    if (terminal !== 'wsl') expect(env.Path).toBe('X:\\Tools\\bin');
  });

  it.each([true, false])('内置和系统 ConPTY 都失败时才回退 PowerShell，并保留代理开关 %s', async (terminalProxyEnabled) => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    const powershell = createPtyStub();
    settingsMock.getTerminalProxyEnabled.mockReturnValue(terminalProxyEnabled);
    vi.mocked(refreshWindowsEnvironment).mockImplementationOnce(async (env) => ({
      ...env, GEMINI_API_KEY: 'user-example', Path: 'X:\\Tools\\bin',
      ALL_PROXY: 'http://proxy.example:8080',
    }));
    spawn.mockReset();
    spawn
      .mockImplementationOnce(() => { throw new Error('bundled conpty failed'); })
      .mockImplementationOnce(() => { throw new Error('system conpty failed'); })
      .mockReturnValueOnce(powershell as any);

    const opened = await manager.openWSLConsole({ terminal: 'wsl' });

    expect(opened.terminal).toBe('windows');
    expect(opened.fallbackReason).toBe('wsl_spawn_failed');
    expect(spawn).toHaveBeenCalledTimes(3);
    expect((spawn.mock.calls[0]?.[2] as { useConptyDll?: boolean }).useConptyDll).toBe(true);
    expect((spawn.mock.calls[1]?.[2] as { useConptyDll?: boolean }).useConptyDll).toBe(false);
    expect(refreshWindowsEnvironment).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[2]?.[2]?.env?.GEMINI_API_KEY).toBe('user-example');
    const env = spawn.mock.calls[2]?.[2]?.env;
    expect(env?.Path).toBe('X:\\Tools\\bin');
    if (terminalProxyEnabled) expect(env?.ALL_PROXY).toBe('http://proxy.example:8080');
    else {
      expect(env).not.toHaveProperty('ALL_PROXY');
      expect(env?.NO_PROXY).toBe('*');
    }
  });

  it('WSL 回退到 PowerShell 后也应等待前端绑定再执行启动命令', async () => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    const powershell = createPtyStub();
    spawn.mockReset();
    spawn
      .mockImplementationOnce(() => { throw new Error('bundled conpty failed'); })
      .mockImplementationOnce(() => { throw new Error('system conpty failed'); })
      .mockReturnValueOnce(powershell as any);

    const opened = await manager.openWSLConsole({ terminal: 'wsl', startupCmd: 'codex --yolo' });
    expect(opened.terminal).toBe('windows');
    expect(powershell.write).not.toHaveBeenCalled();

    manager.ready(opened.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(powershell.write).toHaveBeenLastCalledWith('codex --yolo\r');
  });

  it('WSL 自动启动命令应等待前端完成绑定', async () => {
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    const proc = createPtyStub();
    spawn.mockReset();
    spawn.mockReturnValue(proc as any);

    const opened = await manager.openWSLConsole({ terminal: 'wsl', startupCmd: 'codex --yolo' });
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(proc.write).not.toHaveBeenCalled();
    manager.ready(opened.id);
    expect(proc.write).toHaveBeenCalledWith("bash -lc 'codex --yolo'\r");
    expect(refreshWindowsEnvironment).not.toHaveBeenCalled();
  });

  it('ready 应安全忽略无待启动命令的原生 PTY，并向 WSL 同步主题色', () => {
    const manager = new PTYManager(() => []);
    const markFrontendReady = vi.fn();
    (manager as any).sessions.set('wsl-conpty', { markFrontendReady });
    (manager as any).sessions.set('windows-pty', {});
    const colors = { foreground: '#F8F8F2', background: '#282A36' };

    expect(() => manager.ready('windows-pty', colors)).not.toThrow();
    manager.ready('wsl-conpty', colors);

    expect(markFrontendReady).toHaveBeenCalledTimes(1);
    expect(markFrontendReady).toHaveBeenCalledWith(colors);
  });

  it('WSL 应传递能力设置实际补齐的 TERM 与 COLORTERM', async () => {
    settingsMock.terminalCapabilities.trueColor = true;
    const previousNoColor = process.env.NO_COLOR;
    const previousColorTerm = process.env.COLORTERM;
    delete process.env.NO_COLOR;
    delete process.env.COLORTERM;
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);

    try {
      await manager.openWSLConsole({
        terminal: 'wsl',
        env: { TERM: 'dumb' },
      });

      const spawnedEnv = spawn.mock.calls[0]?.[2]?.env;
      const spawnedOptions = spawn.mock.calls[0]?.[2] as { useConptyDll?: boolean } | undefined;
      expect(spawnedEnv?.TERM).toBe('xterm-256color');
      expect(spawnedEnv?.COLORTERM).toBe('truecolor');
      expect(spawnedOptions?.useConptyDll).toBe(true);
      expect(String(spawnedEnv?.WSLENV || '').split(':')).toEqual(expect.arrayContaining(['TERM', 'COLORTERM']));
    } finally {
      if (previousNoColor === undefined) delete process.env.NO_COLOR;
      else process.env.NO_COLOR = previousNoColor;
      if (previousColorTerm === undefined) delete process.env.COLORTERM;
      else process.env.COLORTERM = previousColorTerm;
    }
  });

  it('WSL 存在 NO_COLOR 时不应传递 COLORTERM', async () => {
    settingsMock.terminalCapabilities.trueColor = true;
    const { win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const spawn = vi.mocked(pty.spawn);
    spawn.mockReset();
    spawn.mockReturnValue(createPtyStub() as any);

    await manager.openWSLConsole({
      terminal: 'wsl',
      env: { TERM: 'dumb', NO_COLOR: '' },
    });

    const spawnedEnv = spawn.mock.calls[0]?.[2]?.env;
    expect(spawnedEnv?.COLORTERM).not.toBe('truecolor');
    expect(String(spawnedEnv?.WSLENV || '').split(':')).not.toContain('COLORTERM');
  });

  it('resize 遇到底层已退出 PTY 异常时应清理 session、发送尾部输出并通知前端退出', () => {
    const { send, win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const resize = vi.fn(() => {
      throw new Error('Cannot resize a pty that has already exited');
    });

    (manager as any).sessions.set('pty-exited', { resize });
    (manager as any).backlogs.set('pty-exited', { clear: vi.fn() });
    (manager as any).ipcPendingById.set('pty-exited', {
      timer: null,
      chunks: ['tail output'],
      totalChars: 'tail output'.length,
      droppedChars: 0,
    });

    expect(() => manager.resize('pty-exited', 120, 30)).not.toThrow();
    expect(resize).toHaveBeenCalledWith(120, 30);
    expect(manager.hasSession('pty-exited')).toBe(false);
    expect(manager.getBacklog('pty-exited')).toBe('');
    expect(send).toHaveBeenNthCalledWith(1, 'pty:data', { id: 'pty-exited', data: 'tail output' });
    expect(send).toHaveBeenNthCalledWith(2, 'pty:exit', { id: 'pty-exited', exitCode: undefined });
  });

  it('resize 遇到非已退出异常时只记录失败，不应误删 session', () => {
    const { send, win } = createWindowStub();
    const manager = new PTYManager(() => [win as any]);
    const resize = vi.fn(() => {
      throw new Error('native resize failed');
    });

    (manager as any).sessions.set('pty-active', { resize });

    expect(() => manager.resize('pty-active', 100, 24)).not.toThrow();
    expect(manager.hasSession('pty-active')).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });
});
