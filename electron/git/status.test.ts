import { promises as fsp } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { getGitDirInfoAsync, invalidateGitDirInfoCache } from "./status";

const dir = "//wsl.localhost/ExampleLinux/project";
const missing = Object.assign(new Error("missing"), { code: "ENOENT" });

afterEach(() => {
  vi.restoreAllMocks();
  invalidateGitDirInfoCache({ clearAll: true });
});

it("WSL 暂时不可用时保留原因，立即重试也会重新读取目录", async () => {
  const stat = vi.spyOn(fsp, "stat").mockRejectedValue(new Error("unavailable"));
  await expect(getGitDirInfoAsync({ dir })).resolves.toMatchObject({ wslUnavailable: true, error: "unavailable" });
  stat.mockRejectedValue(new Error("retry"));
  await expect(getGitDirInfoAsync({ dir })).resolves.toMatchObject({ error: "retry" });
});

it("WSL 路径报不存在时，发行版不可访问或项目刚恢复都允许重试", async () => {
  vi.spyOn(fsp, "stat").mockRejectedValue(missing);
  vi.spyOn(fsp, "access").mockRejectedValueOnce(missing).mockResolvedValue(undefined);
  expect((await getGitDirInfoAsync({ dir })).wslUnavailable).toBe(true);
  expect((await getGitDirInfoAsync({ dir })).wslUnavailable).toBe(true);
});

it.each([
  ["//wsl.localhost/ExampleLinux/", "//wsl.localhost/ExampleLinux/"],
  ["//wsl$/ExampleLinux/", "//wsl$/ExampleLinux/"],
  ["//?/UNC/wsl.localhost/ExampleLinux/", "//wsl.localhost/ExampleLinux/"],
])("发行版 %s 可访问时，项目和父目录一同删除也能确认缺失", async (prefix, root) => {
  vi.spyOn(fsp, "stat").mockRejectedValue(missing);
  const access = vi.spyOn(fsp, "access").mockImplementation(async target => {
    if (String(target).replace(/\\/g, "/") !== root) throw missing;
  });
  const info = await getGitDirInfoAsync({ dir: prefix + "removed-parent/project" });
  expect(info.wslUnavailable).toBeFalsy();
  expect(info.exists).toBe(false);
  expect(access).toHaveBeenNthCalledWith(2, info.dir);
});

it("本地目录缺失时无需检查共享路径", async () => {
  vi.spyOn(fsp, "stat").mockRejectedValue(missing);
  const access = vi.spyOn(fsp, "access").mockRejectedValue(missing);
  expect((await getGitDirInfoAsync({ dir: "/workspace/missing" })).wslUnavailable).toBeFalsy();
  expect(access).not.toHaveBeenCalled();
});
