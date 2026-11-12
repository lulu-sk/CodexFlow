import { afterEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";

let userDataDir = "";
vi.mock("electron", () => ({
  app: {
    getPath: () => userDataDir,
  },
}));

vi.mock("./exec", async () => {
  const actual = await vi.importActual<typeof import("./exec")>("./exec");
  return {
    ...actual,
    spawnGitAsync: vi.fn(actual.spawnGitAsync),
  };
});

import { execGitAsync, spawnGitAsync } from "./exec";
import { recycleWorktreeAsync, removeWorktreeAsync } from "./worktreeOps";
import { WorktreeCreateTaskManager } from "./worktreeCreateTasks";
import { resetWorktreeAsync } from "./worktreeReset";
import { setWorktreeMeta } from "../stores/worktreeMetaStore";

/**
 * 中文说明：在临时仓库中执行 git 命令，并对失败给出明确断言信息。
 */
async function git(repo: string, argv: string[], timeoutMs: number = 12_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 中文说明：执行 git 命令但不强制断言成功，便于验证分支是否已删除等场景。
 */
async function gitTry(repo: string, argv: string[], timeoutMs: number = 12_000) {
  return await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
}

/**
 * 中文说明：创建一个最小可复现的主仓库 + 子 worktree 测试夹具。
 */
async function createWorktreeFixtureAsync(prefix: string): Promise<{
  repo: string;
  wtParent: string;
  wtDir: string;
  userData: string;
}> {
  const repo = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}repo-`));
  const wtParent = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}wt-parent-`));
  const wtDir = path.join(wtParent, "wt");
  const userData = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}userdata-`));
  userDataDir = userData;

  await git(repo, ["init"]);
  await git(repo, ["config", "user.name", "CodexFlow"]);
  await git(repo, ["config", "user.email", "codexflow@example.com"]);
  await git(repo, ["config", "core.autocrlf", "false"]);
  await git(repo, ["config", "core.eol", "lf"]);
  await git(repo, ["checkout", "-b", "main"]);

  await fsp.writeFile(path.join(repo, "a.txt"), "A\n", "utf8");
  await git(repo, ["add", "a.txt"]);
  await git(repo, ["commit", "-m", "main: init"]);
  await git(repo, ["worktree", "add", "-b", "wt", wtDir, "main"]);

  return { repo, wtParent, wtDir, userData };
}

/**
 * 中文说明：删除测试夹具目录，避免临时文件泄漏。
 */
async function cleanupFixtureAsync(args: {
  repo: string;
  wtParent: string;
  userData: string;
}): Promise<void> {
  try { await fsp.rm(args.wtParent, { recursive: true, force: true }); } catch {}
  try { await fsp.rm(args.repo, { recursive: true, force: true }); } catch {}
  try { await fsp.rm(args.userData, { recursive: true, force: true }); } catch {}
}

const mockedSpawnGitAsync = vi.mocked(spawnGitAsync);

afterEach(async () => {
  const actual = await vi.importActual<typeof import("./exec")>("./exec");
  mockedSpawnGitAsync.mockReset();
  mockedSpawnGitAsync.mockImplementation(actual.spawnGitAsync);
});

describe("removeWorktreeAsync（删除预检与兜底）", () => {
  it("取消创建时保留尚未登记的目录和已有文件", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-cancel-protect-");
    const manager = new WorktreeCreateTaskManager();
    const actual = await vi.importActual<typeof import("./exec")>("./exec");
    let protectedFile = "";
    mockedSpawnGitAsync.mockImplementation(async (options) => {
      const argv = options.argv || [];
      const add = argv.indexOf("add");
      if (argv[add - 1] !== "worktree") return await actual.spawnGitAsync(options);
      const dir = String(argv[add + 3]);
      await fsp.mkdir(dir, { recursive: true });
      protectedFile = path.join(dir, "only-copy.txt");
      await fsp.writeFile(protectedFile, "created outside Git", "utf8");
      if (!options.signal?.aborted) await new Promise<void>((resolve) => options.signal?.addEventListener("abort", () => resolve(), { once: true }));
      return { ok: false, stdout: "", stderr: "", error: "canceled", exitCode: 1 };
    });

    const start = manager.startOrReuse({ repoDir: fixture.repo, baseBranch: "main", instances: [{ providerId: "codex", count: 1 }] });
    const taskId = start.taskId || "";
    try {
      expect(start.ok).toBe(true);
      await expect.poll(async () => protectedFile ? await fsp.readFile(protectedFile, "utf8").catch(() => "") : "").toBe("created outside Git");
      expect(manager.cancel({ taskId }).ok).toBe(true);
      await expect.poll(() => manager.get({ taskId }).task?.status).toBe("canceled");
      expect(await fsp.readFile(protectedFile, "utf8")).toBe("created outside Git");
    } finally {
      manager.cancel({ taskId });
      if (protectedFile) {
        const dir = path.dirname(protectedFile);
        await fsp.rm(protectedFile, { force: true });
        await fsp.rmdir(dir).catch(() => {});
        await fsp.rmdir(path.dirname(dir)).catch(() => {});
      }
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("重置会保护主工作树和 Git 忽略的本地文件", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-reset-protect-");
    try {
      await fsp.writeFile(path.join(fixture.repo, ".gitignore"), "local.txt\n", "utf8");
      await fsp.writeFile(path.join(fixture.repo, "local.txt"), "main\n", "utf8");
      await git(fixture.repo, ["add", "-f", ".gitignore", "local.txt"]);
      await git(fixture.repo, ["commit", "-m", "add ignored name to branch"]);
      const exclude = (await git(fixture.wtDir, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])).trim();
      await fsp.appendFile(exclude, "\nlocal.txt\n", "utf8");
      await fsp.writeFile(path.join(fixture.wtDir, "local.txt"), "only local copy\n", "utf8");
      const before = await git(fixture.wtDir, ["rev-parse", "HEAD"]);

      expect(await resetWorktreeAsync({ worktreePath: fixture.repo, targetRef: "wt", force: true })).toMatchObject({ ok: false });
      expect(await resetWorktreeAsync({ worktreePath: fixture.wtDir, targetRef: "main" })).toMatchObject({ ok: false });
      expect(await git(fixture.wtDir, ["rev-parse", "HEAD"])).toBe(before);
      expect(await fsp.readFile(path.join(fixture.wtDir, "local.txt"), "utf8")).toBe("only local copy\n");
      expect(await fsp.readFile(path.join(fixture.repo, "local.txt"), "utf8")).toBe("main\n");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("回收后只恢复本地改动，保留刚合入的文件和原暂存状态", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-recycle-restore-");
    try {
      await fsp.writeFile(path.join(fixture.wtDir, "incoming.txt"), "from worktree\n", "utf8");
      await git(fixture.wtDir, ["add", "incoming.txt"]);
      await git(fixture.wtDir, ["commit", "-m", "add incoming file"]);
      await git(fixture.repo, ["tag", "wt", "HEAD"]);
      await fsp.writeFile(path.join(fixture.repo, "a.txt"), "staged\n", "utf8");
      await git(fixture.repo, ["add", "a.txt"]);
      await fsp.writeFile(path.join(fixture.repo, "a.txt"), "unstaged\n", "utf8");

      const result = await recycleWorktreeAsync({ worktreePath: fixture.wtDir, baseBranch: "main", wtBranch: "wt", range: "full", mode: "rebase", autoStashBaseWorktree: true });
      expect(result).toEqual({ ok: true });
      expect(await git(fixture.repo, ["status", "--porcelain"])).toBe("MM a.txt\n");
      expect(await git(fixture.repo, ["show", ":a.txt"])).toBe("staged\n");
      expect(await fsp.readFile(path.join(fixture.repo, "a.txt"), "utf8")).toBe("unstaged\n");
      expect(await fsp.readFile(path.join(fixture.repo, "incoming.txt"), "utf8")).toBe("from worktree\n");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("回收变基不会覆盖源工作树中同名的忽略文件", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-rebase-protect-");
    try {
      const exclude = (await git(fixture.wtDir, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])).trim();
      await fsp.appendFile(exclude, "\nlocal.txt\n", "utf8");
      await fsp.writeFile(path.join(fixture.repo, "local.txt"), "incoming\n", "utf8");
      await git(fixture.repo, ["add", "-f", "local.txt"]);
      await git(fixture.repo, ["commit", "-m", "incoming local path"]);
      await fsp.writeFile(path.join(fixture.wtDir, "local.txt"), "only local copy\n", "utf8");
      const before = await git(fixture.wtDir, ["rev-parse", "HEAD"]);

      const result = await recycleWorktreeAsync({ worktreePath: fixture.wtDir, baseBranch: "main", wtBranch: "wt", range: "full", mode: "rebase" });
      expect(result).toMatchObject({ ok: false, details: { error: expect.stringContaining("local.txt") } });
      expect(await git(fixture.wtDir, ["rev-parse", "HEAD"])).toBe(before);
      expect(await fsp.readFile(path.join(fixture.wtDir, "local.txt"), "utf8")).toBe("only local copy\n");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it(
    "会一次性返回 dirty worktree 与未合并分支两个强制确认标记",
    async () => {
      const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-force-");

      try {
        await fsp.writeFile(path.join(fixture.wtDir, "feature.txt"), "feature\n", "utf8");
        await git(fixture.wtDir, ["add", "feature.txt"]);
        await git(fixture.wtDir, ["commit", "-m", "wt: feature"]);
        await fsp.writeFile(path.join(fixture.wtDir, "dirty.txt"), "dirty\n", "utf8");

        const previewRes = await removeWorktreeAsync({
          worktreePath: fixture.wtDir,
          deleteBranch: true,
        });

        expect(previewRes.ok).toBe(false);
        expect(previewRes.removedWorktree).toBe(false);
        expect(previewRes.removedBranch).toBe(false);
        expect(previewRes.needsForceRemoveWorktree).toBe(true);
        expect(previewRes.needsForceDeleteBranch).toBe(true);

        const removeRes = await removeWorktreeAsync({
          worktreePath: fixture.wtDir,
          deleteBranch: true,
          forceRemoveWorktree: true,
          forceDeleteBranch: true,
        });

        expect(removeRes.ok).toBe(true);
        if (removeRes.ok) {
          expect(removeRes.removedWorktree).toBe(true);
          expect(removeRes.removedBranch).toBe(true);
        }

        const ref = await gitTry(fixture.repo, ["show-ref", "--verify", "refs/heads/wt"]);
        expect(ref.ok).toBe(false);
      } finally {
        await cleanupFixtureAsync(fixture);
      }
    },
    { timeout: 120_000 }
  );

  it(
    "当记录的基线分支已失效时，应转为分支强制删除确认",
    async () => {
      const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-missing-base-");

      try {
        await fsp.writeFile(path.join(fixture.wtDir, "feature.txt"), "feature\n", "utf8");
        await git(fixture.wtDir, ["add", "feature.txt"]);
        await git(fixture.wtDir, ["commit", "-m", "wt: feature"]);
        setWorktreeMeta(fixture.wtDir, {
          repoMainPath: fixture.repo,
          baseBranch: "missing-base",
          wtBranch: "wt",
          createdAt: Date.now(),
        });

        const previewRes = await removeWorktreeAsync({
          worktreePath: fixture.wtDir,
          deleteBranch: true,
        });

        expect(previewRes.ok).toBe(false);
        expect(previewRes.removedWorktree).toBe(false);
        expect(previewRes.removedBranch).toBe(false);
        expect(previewRes.needsForceDeleteBranch).toBe(true);
        expect(previewRes.error).toBeUndefined();

        const removeRes = await removeWorktreeAsync({
          worktreePath: fixture.wtDir,
          deleteBranch: true,
          forceDeleteBranch: true,
        });

        expect(removeRes.ok).toBe(true);
        if (removeRes.ok) {
          expect(removeRes.removedWorktree).toBe(true);
          expect(removeRes.removedBranch).toBe(true);
        }

        const ref = await gitTry(fixture.repo, ["show-ref", "--verify", "refs/heads/wt"]);
        expect(ref.ok).toBe(false);
      } finally {
        await cleanupFixtureAsync(fixture);
      }
    },
    { timeout: 120_000 }
  );

  it(
    "当 worktree 已解绑但目录清理阶段报错时，仍应继续删除分支并返回成功",
    async () => {
      const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-cleanup-");
      const actual = await vi.importActual<typeof import("./exec")>("./exec");

      mockedSpawnGitAsync.mockImplementation(async (opts) => {
        const argv = Array.isArray(opts?.argv) ? opts.argv.map((item) => String(item)) : [];
        const isRemoveWorktree =
          argv.includes("worktree") &&
          argv.includes("remove") &&
          argv.includes(fixture.wtDir);
        if (!isRemoveWorktree)
          return await actual.spawnGitAsync(opts);

        const real = await actual.spawnGitAsync(opts);
        expect(real.ok, `expected real git worktree remove to succeed: ${real.stderr || real.error || real.stdout}`).toBe(true);
        await fsp.mkdir(fixture.wtDir, { recursive: true });
        await fsp.writeFile(path.join(fixture.wtDir, "keep.txt"), "not owned by Git\n", "utf8");
        return {
          ok: false,
          stdout: String(real.stdout || ""),
          stderr: "Directory not empty",
          exitCode: 1,
          error: "Directory not empty",
        };
      });

      try {
        const res = await removeWorktreeAsync({
          worktreePath: fixture.wtDir,
          deleteBranch: true,
        });

        expect(res.ok).toBe(true);
        if (res.ok) {
          expect(res.removedWorktree).toBe(true);
          expect(res.removedBranch).toBe(true);
        }

        const ref = await gitTry(fixture.repo, ["show-ref", "--verify", "refs/heads/wt"]);
        expect(ref.ok).toBe(false);
        expect(await fsp.readFile(path.join(fixture.wtDir, "keep.txt"), "utf8")).toBe("not owned by Git\n");
      } finally {
        await cleanupFixtureAsync(fixture);
      }
    },
    { timeout: 120_000 }
  );
});
