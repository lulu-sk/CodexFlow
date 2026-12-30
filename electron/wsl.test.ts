import { describe, it, expect, vi, afterEach } from "vitest";
import os from "node:os";
import { execInWslAsync, getSessionsRootCandidatesFastAsync, isNetworkPath, isUNCPath, listDistrosAsync, listRegisteredWslDistrosAsync, uncToWsl, winToWsl, wslToUNC, normalizeWinPath } from "./wsl";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  execFile,
}));

describe("wsl 路径工具（UNC 兼容）", () => {
  afterEach(() => {
    try { vi.restoreAllMocks(); } catch {}
  });

  it("脚本内的目录变量只能由目标 shell 展开一次", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    execFile.mockImplementationOnce((_, __, ___, callback) => callback(null, "ok", ""));
    const script = 'root="$HOME/.gemini"; echo "$root/config"';
    expect(await execInWslAsync("demo", script)).toBe("ok");
    expect(execFile).toHaveBeenCalledWith("wsl.exe", ["-d", "demo", "--exec", "sh", "-lc", script], expect.anything(), expect.any(Function));
  });

  it("isUNCPath 识别 \\\\wsl.localhost 与 \\\\wsl$ 前缀", () => {
    expect(isUNCPath("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj")).toBe(true);
    expect(isUNCPath("\\\\wsl$\\Ubuntu-24.04\\home\\me\\proj")).toBe(true);
    expect(isUNCPath("\\\\WSL$\\Ubuntu-24.04\\home\\me\\proj")).toBe(true);
    expect(isUNCPath("\\\\server\\share\\path")).toBe(false);
  });

  it("isNetworkPath 同时识别 WSL 与普通 Windows UNC", () => {
    expect(isNetworkPath("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj")).toBe(true);
    expect(isNetworkPath("\\\\server\\share\\path")).toBe(true);
    expect(isNetworkPath("//server/share/path")).toBe(true);
    expect(isNetworkPath("C:\\Users\\me\\proj")).toBe(false);
  });

  it("uncToWsl 能从 \\\\wsl.localhost/\\\\wsl$ 解析出 distro 与 wslPath", () => {
    expect(uncToWsl("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj")).toEqual({
      distro: "Ubuntu-24.04",
      wslPath: "/home/me/proj",
    });
    expect(uncToWsl("\\\\wsl$\\Ubuntu-24.04\\home\\me\\proj")).toEqual({
      distro: "Ubuntu-24.04",
      wslPath: "/home/me/proj",
    });
  });

  it("winToWsl 在 win32 下可直接把 WSL UNC 转为 /home/...", () => {
    vi.spyOn(os, "platform").mockReturnValue("win32" as any);
    expect(winToWsl("\\\\wsl$\\Ubuntu-24.04\\home\\me\\proj")).toBe("/home/me/proj");
    expect(winToWsl("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj")).toBe("/home/me/proj");
  });

  it("wslToUNC 输出标准 UNC（单反斜杠分隔）", () => {
    expect(wslToUNC("/home/me/proj", "Ubuntu-24.04")).toBe("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj");
  });

  it("normalizeWinPath 可去除 PowerShell Provider/长路径前缀", () => {
    expect(normalizeWinPath("Microsoft.PowerShell.Core\\FileSystem::C:\\Users\\me\\proj")).toBe("C:\\Users\\me\\proj");
    expect(normalizeWinPath("\\\\?\\C:\\Users\\me\\proj")).toBe("C:\\Users\\me\\proj");
    expect(normalizeWinPath("\\\\?\\UNC\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj")).toBe("\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\proj");
  });
});

describe("历史 WSL 根目录发现", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    execFile.mockReset();
  });

  it("只读查询到期即报告失败，通用脚本仍等待真实退出", async () => {
    vi.useFakeTimers();
    vi.spyOn(os, "platform").mockReturnValue("win32");
    const failed = vi.fn();
    const list = listDistrosAsync(failed);
    const done = vi.fn();
    const script = execInWslAsync("example", "echo ok").then(done);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await list).toEqual([]);
    expect(failed).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    execFile.mock.lastCall![3](null, "ok", "");
    await script;
    expect(done).toHaveBeenCalledWith("ok");
  });

  it("区分无发行版、拒绝访问和超时，非英文名称用 UTF-8 读取，全程不运行 wsl.exe", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    /** 模拟一次注册表查询或只读复核。 */
    const answer = (text: string, error?: object) => execFile.mockImplementationOnce((_file, _args, _options, callback) =>
      callback(error && Object.assign(new Error("查询失败"), error), text, ""));
    answer("DistributionName REG_SZ (1) Linux");
    expect(await listRegisteredWslDistrosAsync()).toEqual(["Linux"]);
    answer("", { code: 1 });
    answer("cf:end\r\n");
    expect(await listRegisteredWslDistrosAsync()).toEqual([]);
    answer("", { code: 1 });
    answer("", { code: 1 });
    await expect(listRegisteredWslDistrosAsync()).rejects.toThrow("查询失败");
    answer("", { code: 1, killed: true });
    await expect(listRegisteredWslDistrosAsync()).rejects.toThrow("查询失败");
    answer("DistributionName REG_SZ (1) ??");
    answer("测试版\r\ncf:end\r\n");
    expect(await listRegisteredWslDistrosAsync()).toEqual(["测试版"]);
    expect(execFile.mock.calls.map(call => call[0].split(/[\\/]/).pop())).toEqual([
      "reg.exe", "reg.exe", "powershell.exe", "reg.exe", "powershell.exe", "reg.exe", "reg.exe", "powershell.exe",
    ]);
  });

  it("版本列表保留非英文名称和结尾数字，能与注册表中的发行版匹配", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    const rows = "NAME  STATE  VERSION\r\n* 测试版  已停止  2\r\n  Debían 1  Running  1\r\n";
    for (const encoding of ["utf16le", "utf8"] as const) {
      const data = Buffer.from(rows, encoding);
      execFile.mockImplementationOnce((_file, _args, options, callback) =>
        callback(null, options.encoding === "buffer" ? data : data.toString(), ""));
      expect(await listDistrosAsync()).toEqual([
        { name: "测试版", state: "已停止", version: "2", isDefault: true },
        { name: "Debían 1", state: "Running", version: "1", isDefault: false },
      ]);
    }
  });

  it("只查本地历史时不运行 wsl.exe", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    const report = vi.fn();
    const roots = await getSessionsRootCandidatesFastAsync(false, report, false);
    expect(roots.map((root) => root.source)).toEqual(["windows"]);
    expect(execFile).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "ENOENT" }, "", false],
    [{ code: 1 }, "Error code: Wsl/WSL_E_DISTRO_NOT_FOUND", false],
    [{ code: 1, killed: true }, "", true],
  ])("只报告需要重试的发行版探测失败 %j", async (failure, output, retry) => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    execFile.mockImplementationOnce((_file, _args, _options, callback) =>
      callback(Object.assign(new Error("WSL 探测失败"), failure), output, ""));
    const report = vi.fn();
    expect(await listDistrosAsync(report)).toEqual([]);
    expect(report).toHaveBeenCalledTimes(retry ? 1 : 0);
  });

  it("一个发行版路径解析超时，不吞掉另一个发行版的目录", async () => {
    vi.spyOn(os, "platform").mockReturnValue("win32");
    execFile.mockImplementation((_file, args, _options, callback) => {
      if (args[0] === "-l") callback(null, "NAME  STATE  VERSION\nFirst  Running  2\nSecond  Running  2\n", "");
      else if (args[1] === "First") callback(Object.assign(new Error("模拟路径探测超时"), { killed: true }), "", "");
      else callback(null, "\\\\wsl.localhost\\Second\\home\\example\\.codex", "");
    });
    const report = vi.fn();
    const roots = await getSessionsRootCandidatesFastAsync(false, report);
    expect(roots.map((root) => root.distro)).toEqual([undefined, "Second"]);
    expect(report).toHaveBeenCalledTimes(1);
  });
});
