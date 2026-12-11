import { describe, it, expect, vi, afterEach } from "vitest";
import os from "node:os";
import { getSessionsRootCandidatesFastAsync, isNetworkPath, isUNCPath, listDistrosAsync, uncToWsl, winToWsl, wslToUNC, normalizeWinPath } from "./wsl";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  execFile,
}));

describe("wsl 路径工具（UNC 兼容）", () => {
  afterEach(() => {
    try { vi.restoreAllMocks(); } catch {}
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
    vi.restoreAllMocks();
    execFile.mockReset();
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
