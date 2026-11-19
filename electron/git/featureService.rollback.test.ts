import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as gitExec from "./exec";
import { execGitAsync, type GitExecResult } from "./exec";
import type { GitConsoleEntry } from "./consoleStore";
import { dispatchGitFeatureAction } from "./featureService";
import { configureGitFixtureAsync } from "./testUtils/repoConfig";

type RepoFixture = {
  repo: string;
  userDataPath: string;
  cleanup(): Promise<void>;
};

/**
 * 在测试仓库内执行 Git 命令；失败时直接抛出断言，便于聚焦回滚语义本身。
 */
async function gitAsync(repo: string, argv: string[], timeoutMs: number = 20_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 执行一个允许失败的 Git 命令，并把原始结果返回给调用方继续断言。
 */
async function gitMayFailAsync(repo: string, argv: string[], timeoutMs: number = 20_000): Promise<GitExecResult> {
  return await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
}

/**
 * 向测试仓库写入文件内容，必要时自动补目录。
 */
async function writeFileAsync(repo: string, relativePath: string, content: string): Promise<void> {
  const absolutePath = path.join(repo, relativePath);
  await fsp.mkdir(path.dirname(absolutePath), { recursive: true });
  await fsp.writeFile(absolutePath, content, "utf8");
}

/**
 * 创建带基础提交的临时仓库，供 rollback action 集成测试隔离使用。
 */
async function createRepoFixture(prefix: string): Promise<RepoFixture> {
  const repo = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-repo-`));
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-userdata-`));
  await gitAsync(repo, ["init", "-b", "master"]);
  await configureGitFixtureAsync(repo, [
    ["user.name", "CodexFlow"],
    ["user.email", "codexflow@example.com"],
  ], gitAsync);
  await writeFileAsync(repo, "tracked.txt", "tracked\n");
  await writeFileAsync(repo, "rename.txt", "rename\n");
  await gitAsync(repo, ["add", "tracked.txt", "rename.txt"]);
  await gitAsync(repo, ["commit", "-m", "base"]);
  return {
    repo,
    userDataPath,
    async cleanup(): Promise<void> {
      try { await fsp.rm(repo, { recursive: true, force: true }); } catch {}
      try { await fsp.rm(userDataPath, { recursive: true, force: true }); } catch {}
    },
  };
}

describe("featureService rollback action", () => {
  it("133 个文件一次恢复，保留未勾选的修改", async () => {
    const fixture = await createRepoFixture("codexflow-rollback-batch");
    try {
      const files = Array.from({ length: 133 }, (_, i) => `Assets/Art/Material/Furniture [${i}].mat`);
      await Promise.all(files.map((file) => writeFileAsync(fixture.repo, file, "base\n")));
      await gitAsync(fixture.repo, ["add", "Assets"]);
      await gitAsync(fixture.repo, ["commit", "-m", "assets"]);
      await Promise.all([...files, "tracked.txt"].map((file) => writeFileAsync(fixture.repo, file, "local\n")));
      const args = { payload: { repoPath: fixture.repo }, userDataPath: fixture.userDataPath };
      const [result, refresh] = await Promise.all([
        dispatchGitFeatureAction({ ...args, action: "changes.rollback", payload: { ...args.payload, files } }),
        dispatchGitFeatureAction({ ...args, action: "status.get" }),
      ]);
      expect(result.ok, result.error).toBe(true);
      expect(refresh.ok, refresh.error).toBe(true);
      expect(await gitAsync(fixture.repo, ["status", "--porcelain"])).toMatch(/^ M tracked\.txt\s*$/);
      const log = await dispatchGitFeatureAction({ ...args, action: "console.get", payload: { ...args.payload, limit: 500 } });
      expect(log.data.items.filter((item: GitConsoleEntry) => item.command.includes(" restore "))).toHaveLength(1);
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);

  it("读取状态失败时保留已暂存的新增文件", async () => {
    const fixture = await createRepoFixture("codexflow-rollback-status-error");
    const exec = gitExec.execGitAsync;
    const spy = vi.spyOn(gitExec, "execGitAsync").mockImplementation((options) => options.argv.includes("status")
      ? Promise.resolve({ ok: false, stdout: "", stderr: "status unavailable", exitCode: 1 })
      : exec(options));
    try {
      await writeFileAsync(fixture.repo, "added.txt", "local\n");
      await gitAsync(fixture.repo, ["add", "added.txt"]);
      const result = await dispatchGitFeatureAction({
        action: "changes.rollback", payload: { repoPath: fixture.repo, files: ["added.txt"] }, userDataPath: fixture.userDataPath,
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain("status unavailable");
      expect(await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).toBe("added.txt\n");
      expect(await fsp.readFile(path.join(fixture.repo, "added.txt"), "utf8")).toBe("local\n");
    } finally {
      spy.mockRestore();
      await fixture.cleanup();
    }
  }, 90_000);

  it("面板刷新读取状态时不回写索引", async () => {
    const fixture = await createRepoFixture("codexflow-rollback-refresh");
    try {
      const indexPath = path.join(fixture.repo, ".git", "index");
      const before = await fsp.readFile(indexPath);
      const earlier = new Date(Date.now() - 60_000);
      await fsp.utimes(path.join(fixture.repo, "tracked.txt"), earlier, earlier);
      const status = await dispatchGitFeatureAction({
        action: "status.get", payload: { repoPath: fixture.repo }, userDataPath: fixture.userDataPath,
      });
      expect(status.ok, status.error).toBe(true);
      expect(await fsp.readFile(indexPath)).toEqual(before);
      // 相同状态允许可选锁时，Git 会把新的文件时间写回索引。
      const control = await execGitAsync({
        cwd: fixture.repo, argv: ["status", "--porcelain"], envPatch: { GIT_OPTIONAL_LOCKS: "1" }, timeoutMs: 20_000,
      });
      expect(control.ok, control.stderr).toBe(true);
      expect(await fsp.readFile(indexPath)).not.toEqual(before);
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);

  it("回滚仅大小写变化的重命名时恢复原来的文件名和内容", async () => {
    const fixture = await createRepoFixture("codexflow-rollback-case");
    try {
      await gitAsync(fixture.repo, ["mv", "rename.txt", "RENAME.txt"]);
      await gitAsync(fixture.repo, ["commit", "-m", "uppercase"]);
      await gitAsync(fixture.repo, ["mv", "RENAME.txt", "rename.txt"]);
      await writeFileAsync(fixture.repo, "rename.txt", "local edit\n");
      const res = await dispatchGitFeatureAction({
        action: "changes.rollback", payload: { repoPath: fixture.repo, files: ["rename.txt"] }, userDataPath: fixture.userDataPath,
      });
      expect(res.ok, res.error).toBe(true);
      expect(await fsp.readdir(fixture.repo)).toContain("RENAME.txt");
      expect((await fsp.readFile(path.join(fixture.repo, "RENAME.txt"), "utf8")).trim()).toBe("rename");
      expect(await gitAsync(fixture.repo, ["status", "--porcelain"])).toBe("");
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);

  it("回滚带前导空格的文件时保留另一个同名文件", async () => {
    const fixture = await createRepoFixture("codexflow-rollback-leading-space");
    try {
      await gitAsync(fixture.repo, ["config", "core.autocrlf", "false"]);
      for (const file of [" a.txt", "a.txt"]) await writeFileAsync(fixture.repo, file, "base\n");
      await gitAsync(fixture.repo, ["add", "-A"]);
      await gitAsync(fixture.repo, ["commit", "-m", "same name with spaces"]);
      for (const file of [" a.txt", "a.txt"]) await writeFileAsync(fixture.repo, file, "local\n");

      const result = await dispatchGitFeatureAction({
        action: "changes.rollback",
        payload: { repoPath: fixture.repo, files: [" a.txt"] },
        userDataPath: fixture.userDataPath,
      });
      expect(result.ok, result.error).toBe(true);
      expect(await fsp.readFile(path.join(fixture.repo, " a.txt"), "utf8")).toBe("base\n");
      expect(await fsp.readFile(path.join(fixture.repo, "a.txt"), "utf8")).toBe("local\n");
    } finally {
      await fixture.cleanup();
    }
  });

  it.each(["目录占用新路径", "文件占用旧路径"])(
    "changes.rollback 遇到%s时保留重命名和未跟踪内容",
    async (caseName) => {
      const fixture = await createRepoFixture("codexflow-rollback-occupied");
      try {
        await gitAsync(fixture.repo, ["mv", "rename.txt", "renamed.txt"]);
        let localPath = "rename.txt";
        if (caseName === "目录占用新路径") {
          await fsp.unlink(path.join(fixture.repo, "renamed.txt"));
          localPath = "renamed.txt/local.txt";
        }
        await writeFileAsync(fixture.repo, localPath, "local work\n");
        const before = await gitAsync(fixture.repo, ["status", "--porcelain=v2"]);
        expect(before).toMatch(/^2 R[.D] /m);

        const res = await dispatchGitFeatureAction({
          action: "changes.rollback",
          payload: { repoPath: fixture.repo, files: ["renamed.txt"] },
          userDataPath: fixture.userDataPath,
        });

        expect(res.ok).toBe(false);
        expect(await fsp.readFile(path.join(fixture.repo, localPath), "utf8")).toBe("local work\n");
        expect(await gitAsync(fixture.repo, ["status", "--porcelain=v2"])).toBe(before);
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it.each(["changes.rollback", "changes.revertUnstaged"])(
    "%s 应保留与所选路径通配匹配的其他文件",
    async (action) => {
      const fixture = await createRepoFixture("codexflow-rollback-literal");
      try {
        await writeFileAsync(fixture.repo, "v[1].txt", "selected base\n");
        await writeFileAsync(fixture.repo, "v1.txt", "other base\n");
        await gitAsync(fixture.repo, ["add", "-A"]);
        await gitAsync(fixture.repo, ["commit", "-m", "literal paths"]);
        await writeFileAsync(fixture.repo, "v[1].txt", "selected edit\n");
        await writeFileAsync(fixture.repo, "v1.txt", "other edit\n");

        const res = await dispatchGitFeatureAction({
          action,
          payload: { repoPath: fixture.repo, files: ["v[1].txt"] },
          userDataPath: fixture.userDataPath,
        });

        expect(res.ok).toBe(true);
        expect((await fsp.readFile(path.join(fixture.repo, "v[1].txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("selected base\n");
        expect(await fsp.readFile(path.join(fixture.repo, "v1.txt"), "utf8")).toBe("other edit\n");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "changes.rollback 应把 NEW 文件从索引移除，但保留为未跟踪文件",
    async () => {
      const fixture = await createRepoFixture("codexflow-rollback-new");
      try {
        await writeFileAsync(fixture.repo, "new.txt", "new\n");
        await gitAsync(fixture.repo, ["add", "new.txt"]);

        const res = await dispatchGitFeatureAction({
          action: "changes.rollback",
          payload: {
            repoPath: fixture.repo,
            changes: [{
              path: "new.txt",
              x: "A",
              y: ".",
              staged: true,
              unstaged: false,
              untracked: false,
              ignored: false,
              renamed: false,
              deleted: false,
            }],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        const status = await gitAsync(fixture.repo, ["status", "--porcelain"]);
        expect(status).toContain("?? new.txt");
        const trackedRes = await gitMayFailAsync(fixture.repo, ["ls-files", "--error-unmatch", "new.txt"]);
        expect(trackedRes.ok).toBe(false);
        expect(await fsp.readFile(path.join(fixture.repo, "new.txt"), "utf8")).toBe("new\n");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "changes.rollback 应恢复 MOVED 与 DELETED 条目到 HEAD 语义",
    async () => {
      const fixture = await createRepoFixture("codexflow-rollback-moved-deleted");
      try {
        await gitAsync(fixture.repo, ["mv", "rename.txt", "renamed.txt"]);
        await fsp.rm(path.join(fixture.repo, "tracked.txt"), { force: true });
        await gitAsync(fixture.repo, ["add", "-A"]);

        const res = await dispatchGitFeatureAction({
          action: "changes.rollback",
          payload: {
            repoPath: fixture.repo,
            changes: [
              {
                path: "renamed.txt",
                oldPath: "rename.txt",
                x: "R",
                y: ".",
                staged: true,
                unstaged: false,
                untracked: false,
                ignored: false,
                renamed: true,
                deleted: false,
              },
              {
                path: "tracked.txt",
                x: "D",
                y: ".",
                staged: true,
                unstaged: false,
                untracked: false,
                ignored: false,
                renamed: false,
                deleted: true,
              },
            ],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        const status = (await gitAsync(fixture.repo, ["status", "--porcelain"])).trim();
        expect(status).toBe("");
        expect((await fsp.readFile(path.join(fixture.repo, "rename.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("rename\n");
        await expect(fsp.access(path.join(fixture.repo, "renamed.txt"))).rejects.toThrow();
        expect((await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("tracked\n");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );
});
