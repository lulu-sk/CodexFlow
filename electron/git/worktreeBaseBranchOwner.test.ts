import { describe, it, expect, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import fs from "node:fs";
import { execGitAsync } from "./exec";

let userDataDir = "";
vi.mock("electron", () => ({
  app: {
    getPath: () => userDataDir,
  },
}));

import { createWorktreesAsync, recycleWorktreeAsync, removeWorktreeAsync } from "./worktreeOps";
import { WorktreeCreateTaskManager } from "./worktreeCreateTasks";
import { getWorktreeMeta, setWorktreeMeta } from "../stores/worktreeMetaStore";

/**
 * 中文说明：在临时目录内执行 git 命令（统一加 -C 与超时），失败时给出更清晰的断言信息。
 */
async function git(repo: string, argv: string[], timeoutMs: number = 12_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 中文说明：执行 git 命令但不强制断言成功，用于验证分支已删除等预期失败场景。
 */
async function gitTry(repo: string, argv: string[], timeoutMs: number = 12_000) {
  return await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
}

/**
 * 中文说明：创建一个带 `main` 初始提交的临时仓库，并返回后续测试会复用的目录路径。
 */
async function setupRepoFixtureAsync(prefix: string): Promise<{ sandbox: string; repo: string; poolDir: string }> {
  const sandbox = await fsp.mkdtemp(path.join(os.tmpdir(), prefix));
  const repo = path.join(sandbox, "repo");
  await fsp.mkdir(repo, { recursive: true });

  userDataDir = path.join(sandbox, "userdata");
  await fsp.mkdir(userDataDir, { recursive: true });

  await git(repo, ["init"]);
  await git(repo, ["config", "user.name", "CodexFlow"]);
  await git(repo, ["config", "user.email", "codexflow@example.com"]);
  await git(repo, ["config", "core.autocrlf", "false"]);
  await git(repo, ["config", "core.eol", "lf"]);
  await git(repo, ["checkout", "-b", "main"]);

  await fsp.writeFile(path.join(repo, "README.md"), "hello\n", "utf8");
  await git(repo, ["add", "README.md"]);
  await git(repo, ["commit", "-m", "main: init"]);

  return {
    sandbox,
    repo,
    poolDir: path.join(path.dirname(repo), `${path.basename(repo)}_wt`),
  };
}

describe("worktree 基分支落点解析", () => {
  it("初始化命令退出 1 时，任务保留已创建的工作区和真实命令错误", async () => {
    const { sandbox, repo } = await setupRepoFixtureAsync("codexflow-wt-init-warning-");
    try {
      const command = process.platform === "win32"
        ? "echo custom init failed 1>&2 & exit /b 1"
        : "echo custom init failed >&2; exit 1";
      const manager = new WorktreeCreateTaskManager();
      const start = manager.startOrReuse({
        repoDir: repo,
        baseBranch: "main",
        instances: [{ providerId: "codex", count: 1 }],
        postSetup: { command },
      });
      expect(start.ok).toBe(true);
      const snapshot = await vi.waitFor(() => {
        const task = manager.get({ taskId: start.taskId! }).task;
        expect(task?.status).toBe("success");
        return task!;
      }, { timeout: 20_000 });
      const [item] = snapshot.items ?? [];
      expect(item?.postSetupCommandFailure).toMatchObject({
        command,
        exitCode: 1,
        stderr: "custom init failed",
      });
      expect((await git(item.worktreePath, ["rev-parse", "--verify", "HEAD"])).trim()).toBeTruthy();
    } finally {
      await fsp.rm(sandbox, { recursive: true, force: true });
    }
  }, { timeout: 30_000 });

  it("创建记录损坏时在执行 Git 创建前停止，保留已有文件", async () => {
    const { sandbox, repo } = await setupRepoFixtureAsync("codexflow-wt-corrupt-meta-");
    const fp = path.join(userDataDir, "worktree-meta.json");
    try {
      await fsp.writeFile(fp, "{broken", "utf8");
      const result = await createWorktreesAsync({ repoDir: repo, baseBranch: "main", instances: [{ providerId: "codex", count: 1 }], copyRules: false });
      expect(result.ok).toBe(false);
      expect(result.error).toContain("创建记录读取失败");
      expect(await fsp.readFile(fp, "utf8")).toBe("{broken");
      expect((await git(repo, ["worktree", "list", "--porcelain"])).match(/^worktree /gm)).toHaveLength(1);
    } finally {
      await fsp.rm(sandbox, { recursive: true, force: true });
    }
  }, { timeout: 120_000 });

  it("创建后保存失败时保留旧记录，并返回已创建目录和明确警告", async () => {
    const { sandbox, repo } = await setupRepoFixtureAsync("codexflow-wt-meta-write-");
    const fp = path.join(userDataDir, "worktree-meta.json");
    try {
      setWorktreeMeta(repo, { repoMainPath: repo, baseBranch: "main", wtBranch: "main", createdAt: 1 });
      const original = await fsp.readFile(fp, "utf8");
      vi.spyOn(fs, "renameSync").mockImplementation(() => { throw new Error("rename failed"); });
      const result = await createWorktreesAsync({ repoDir: repo, baseBranch: "main", instances: [{ providerId: "codex", count: 1 }], copyRules: false });
      expect(result.ok).toBe(true);
      expect(result.items).toHaveLength(1);
      expect(result.items![0].warnings?.join("\n")).toContain("创建记录保存失败");
      expect((await fsp.stat(result.items![0].worktreePath)).isDirectory()).toBe(true);
      expect(await fsp.readFile(fp, "utf8")).toBe(original);
    } finally {
      vi.restoreAllMocks();
      await fsp.rm(sandbox, { recursive: true, force: true });
    }
  }, { timeout: 120_000 });

  it(
    "create：当基分支由子 worktree 持有时，应写入该基 worktree 作为默认操作落点",
    async () => {
      const { sandbox, repo, poolDir } = await setupRepoFixtureAsync("codexflow-wt-create-base-owner-");
      const parentWtDir = path.join(sandbox, "parent-wt");

      try {
        await git(repo, ["worktree", "add", "-b", "parent", parentWtDir, "main"]);

        const res = await createWorktreesAsync({
          repoDir: repo,
          baseBranch: "parent",
          instances: [{ providerId: "codex", count: 1 }],
          copyRules: false,
        });

        expect(res.ok).toBe(true);
        expect(res.items?.length).toBe(1);

        const item = res.items?.[0];
        expect(item).toBeTruthy();
        expect(item?.repoMainPath).toBe(parentWtDir);
        expect(item?.baseBranch).toBe("parent");

        const meta = item ? getWorktreeMeta(item.worktreePath) : null;
        expect(meta).toBeTruthy();
        expect(meta?.repoMainPath).toBe(parentWtDir);
        expect(meta?.baseBranch).toBe("parent");
      } finally {
        try { await fsp.rm(poolDir, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(sandbox, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 120_000 }
  );

  it(
    "recycle：当历史创建记录仍指向主 worktree 时，应自动切换到基分支所属 worktree 完成回收",
    async () => {
      const { sandbox, repo } = await setupRepoFixtureAsync("codexflow-wt-recycle-base-owner-");
      const parentWtDir = path.join(sandbox, "parent-wt");
      const childWtDir = path.join(sandbox, "child-wt");

      try {
        await git(repo, ["worktree", "add", "-b", "parent", parentWtDir, "main"]);
        await git(repo, ["worktree", "add", "-b", "child", childWtDir, "parent"]);

        await fsp.writeFile(path.join(childWtDir, "child.txt"), "child\n", "utf8");
        await git(childWtDir, ["add", "child.txt"]);
        await git(childWtDir, ["commit", "-m", "child: change"]);

        setWorktreeMeta(childWtDir, {
          repoMainPath: repo,
          baseBranch: "parent",
          wtBranch: "child",
          createdAt: Date.now(),
        });

        const recycleRes = await recycleWorktreeAsync({
          worktreePath: childWtDir,
          baseBranch: "parent",
          wtBranch: "child",
          range: "full",
          mode: "rebase",
        });

        expect(recycleRes.ok).toBe(true);

        const latestSubject = (await git(repo, ["log", "-1", "--format=%s", "parent"])).trim();
        expect(latestSubject).toBe("child: change");

        const parentSha = (await git(repo, ["rev-parse", "parent"])).trim();
        const childSha = (await git(repo, ["rev-parse", "child"])).trim();
        expect(parentSha).toBe(childSha);

        const meta = getWorktreeMeta(childWtDir);
        expect(meta?.repoMainPath).toBe(parentWtDir);
      } finally {
        try { await fsp.rm(sandbox, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 120_000 }
  );

  it(
    "remove：当前主 worktree 未签出基分支时，仍应按基分支合并状态删除专用分支",
    async () => {
      const { sandbox, repo } = await setupRepoFixtureAsync("codexflow-wt-remove-base-owner-");

      try {
        await git(repo, ["checkout", "-b", "feature"]);
        await git(repo, ["checkout", "main"]);

        await fsp.writeFile(path.join(repo, "main-only.txt"), "main\n", "utf8");
        await git(repo, ["add", "main-only.txt"]);
        await git(repo, ["commit", "-m", "main: advance"]);

        await git(repo, ["checkout", "feature"]);

        const createRes = await createWorktreesAsync({
          repoDir: repo,
          baseBranch: "main",
          instances: [{ providerId: "codex", count: 1 }],
          copyRules: false,
        });

        expect(createRes.ok).toBe(true);
        expect(createRes.items?.length).toBe(1);

        const item = createRes.items?.[0];
        expect(item).toBeTruthy();

        const removeRes = await removeWorktreeAsync({
          worktreePath: String(item?.worktreePath || ""),
          deleteBranch: true,
        });

        expect(removeRes.ok).toBe(true);
        if (removeRes.ok) {
          expect(removeRes.removedWorktree).toBe(true);
          expect(removeRes.removedBranch).toBe(true);
        }

        const wtBranch = String(item?.wtBranch || "").trim();
        expect(wtBranch).not.toBe("");

        const ref = await gitTry(repo, ["show-ref", "--verify", `refs/heads/${wtBranch}`]);
        expect(ref.ok).toBe(false);
      } finally {
        try { await fsp.rm(sandbox, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 120_000 }
  );
});
