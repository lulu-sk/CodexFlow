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

vi.mock("../windowsPathEnvironment", () => ({
  isWindowsDirectoryInUseAsync: vi.fn(async () => false),
}));

import { execGitAsync, spawnGitAsync } from "./exec";
import { dispatchGitFeatureAction } from "./featureService";
import { recycleWorktreeAsync, removeWorktreeAsync } from "./worktreeOps";
import { releaseTerminalAccess, reserveTerminalOpen, reserveWorktreeChange } from "./worktreeAccess";
import { WorktreeCreateTaskManager } from "./worktreeCreateTasks";
import { resetWorktreeAsync } from "./worktreeReset";
import { setWorktreeMeta } from "../stores/worktreeMetaStore";
import { isWindowsDirectoryInUseAsync } from "../windowsPathEnvironment";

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
  it("子目录终端启动中阻止删除和重置，交付后仍阻止自动删除，预检可继续", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-launch-");
    try {
      using opening = reserveTerminalOpen(path.join(fixture.wtDir, "child"));
      expect(opening).toBeDefined();
      const request = { worktreePath: fixture.wtDir };
      const conflict = { ok: false, error: "WORKTREE_DIRECTORY_IN_USE" };
      expect(await removeWorktreeAsync(request)).toMatchObject(conflict);
      expect(await resetWorktreeAsync(request)).toMatchObject(conflict);
      const check = await removeWorktreeAsync({ ...request, checkOnly: true });
      expect(check).toMatchObject({ ok: true, worktreeIdentity: expect.any(String) });
      opening!.bind("pending-terminal");
      expect(await removeWorktreeAsync({ ...request, worktreeIdentity: check.worktreeIdentity })).toMatchObject(conflict);
      releaseTerminalAccess("pending-terminal");
      expect(await resetWorktreeAsync(request)).toMatchObject({ ok: true, alreadyAligned: true });
    } finally {
      releaseTerminalAccess("pending-terminal");
      await cleanupFixtureAsync(fixture);
    }
  });

  it("合并前核对源目录和基底，两者均不能正在重置或删除", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-merge-");
    try {
      for (const dir of [fixture.repo, fixture.wtDir]) {
        using reservation = reserveWorktreeChange(dir);
        expect(reservation).toBeDefined();
        expect(await recycleWorktreeAsync({ worktreePath: fixture.wtDir, baseBranch: "main", wtBranch: "wt", mode: "rebase", range: "full" }))
          .toMatchObject({ ok: false, errorCode: "BASE_WORKTREE_LOCKED" });
      }
    } finally { await cleanupFixtureAsync(fixture); }
  });

  it.each([true, false])("目录已消失时仅清理目标并保留分支（仍登记：%s）", async (registered) => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-missing-");
    const other = path.join(fixture.wtParent, "other");
    try {
      await git(fixture.repo, ["worktree", "add", "-b", "other", other, "main"]);
      await fsp.rm(other, { recursive: true });
      if (registered) {
        setWorktreeMeta(fixture.wtDir, { repoMainPath: fixture.repo, baseBranch: "main", wtBranch: "wt", createdAt: Date.now() });
        await fsp.rm(fixture.wtDir, { recursive: true });
      } else {
        await git(fixture.repo, ["worktree", "remove", fixture.wtDir]);
      }

      const result = await removeWorktreeAsync({
        worktreePath: fixture.wtDir,
        repoMainPathHint: registered ? undefined : fixture.repo,
        deleteBranch: true,
        forceDeleteBranch: true,
        forceRemoveWorktree: true,
      });
      expect(result).toEqual({ ok: true, removedWorktree: true, removedBranch: false, missingDirectory: true });
      const worktrees = await git(fixture.repo, ["worktree", "list", "--porcelain"]);
      expect(worktrees).not.toContain("branch refs/heads/wt");
      expect(worktrees).toContain("branch refs/heads/other");
      expect((await git(fixture.repo, ["branch", "--list", "wt"])).trim()).toBe("wt");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("父目录暂不可访问时保留登记，原路径恢复后仍可读取文件", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-unavailable-");
    const movedParent = `${fixture.wtParent}-moved`;
    try {
      await fsp.rename(fixture.wtParent, movedParent);
      try {
        expect(await removeWorktreeAsync({ worktreePath: fixture.wtDir, repoMainPathHint: fixture.repo, deleteBranch: true }))
          .toEqual({ ok: false, removedWorktree: false, removedBranch: false, error: "WORKTREE_PATH_UNAVAILABLE" });
        expect(await git(fixture.repo, ["worktree", "list", "--porcelain"])).toContain("branch refs/heads/wt");
      } finally {
        await fsp.rename(movedParent, fixture.wtParent);
      }
      expect(await fsp.readFile(path.join(fixture.wtDir, "a.txt"), "utf8")).toBe("A\n");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("目录消失时仍保留 Git 锁定的工作树登记", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-locked-");
    try {
      await git(fixture.repo, ["worktree", "lock", "--reason", "portable drive", fixture.wtDir]);
      await fsp.rm(fixture.wtDir, { recursive: true });
      expect(await removeWorktreeAsync({ worktreePath: fixture.wtDir, repoMainPathHint: fixture.repo, forceRemoveWorktree: true }))
        .toMatchObject({ ok: false, removedWorktree: false, removedBranch: false });
      expect(await git(fixture.repo, ["worktree", "list", "--porcelain"])).toContain("locked portable drive");
      expect((await git(fixture.repo, ["for-each-ref", "--format=%(refname)", "refs/heads/wt"])).trim()).toBe("refs/heads/wt");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("目录被占用时保留工作区和分支，释放后可以删除", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-in-use-");
    const request = { worktreePath: fixture.wtDir, deleteBranch: true, forceRemoveWorktree: true };
    try {
      vi.mocked(isWindowsDirectoryInUseAsync).mockResolvedValueOnce(true);
      expect(await removeWorktreeAsync(request)).toEqual({
        ok: false, removedWorktree: false, removedBranch: false, error: "WORKTREE_DIRECTORY_IN_USE",
      });
      expect(await git(fixture.repo, ["worktree", "list", "--porcelain"])).toContain("branch refs/heads/wt");
      expect(await fsp.readFile(path.join(fixture.wtDir, "a.txt"), "utf8")).toBe("A\n");
      expect(await removeWorktreeAsync(request)).toMatchObject({ ok: true, removedWorktree: true, removedBranch: true });
      await expect(fsp.lstat(fixture.wtDir)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("只检查时报告会丢失的内容，不删除目录和分支", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-check-");
    const request = { worktreePath: fixture.wtDir, deleteBranch: true, checkOnly: true };
    try {
      const clean = await removeWorktreeAsync(request);
      expect(clean).toMatchObject({ ok: true, removedWorktree: false, removedBranch: false, worktreeIdentity: expect.any(String) });
      const notes = path.join(fixture.wtDir, "notes.txt");
      await fsp.writeFile(notes, "draft", "utf8");
      const dirty = await removeWorktreeAsync(request);
      expect(dirty).toMatchObject({ ok: false, needsForceRemoveWorktree: true, worktreeIdentity: expect.any(String) });
      const confirmed = { ...request, checkOnly: false, forceRemoveWorktree: true };
      expect(await removeWorktreeAsync({ ...confirmed, worktreeIdentity: clean.worktreeIdentity })).toMatchObject({ ok: false, removedWorktree: false });
      expect(await removeWorktreeAsync({ ...confirmed, worktreeIdentity: dirty.worktreeIdentity, canRemove: () => false })).toMatchObject({ ok: false, error: "Session ended" });
      expect(await removeWorktreeAsync({ ...request, forceRemoveWorktree: true, forceDeleteBranch: true })).toMatchObject({ ok: true, removedWorktree: false });
      expect(await fsp.readFile(notes, "utf8")).toBe("draft");
      expect((await git(fixture.repo, ["branch", "--list", "wt"])).trim()).toContain("wt");
      await fsp.rm(fixture.wtDir, { recursive: true });
      expect(await removeWorktreeAsync({ ...request, repoMainPathHint: fixture.repo })).toMatchObject({ ok: true, removedWorktree: false });
      expect(await git(fixture.repo, ["worktree", "list", "--porcelain"])).toContain("branch refs/heads/wt");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("联动拒绝移除基底分支和非本地分支引用时说明真实原因", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-protected-");
    try {
      const request = { worktreePath: fixture.wtDir, deleteBranch: true, checkOnly: true };
      setWorktreeMeta(fixture.wtDir, { repoMainPath: fixture.repo, baseBranch: "wt", wtBranch: "wt", createdAt: Date.now() });
      expect(await removeWorktreeAsync(request)).toMatchObject({ ok: false, removedWorktree: false, error: "Base branch checked out" });
      await git(fixture.wtDir, ["tag", "example"]);
      await git(fixture.wtDir, ["symbolic-ref", "HEAD", "refs/tags/example"]);
      expect(await removeWorktreeAsync(request)).toMatchObject({ ok: false, removedWorktree: false, error: "Unsupported HEAD ref" });
      expect(await fsp.readFile(path.join(fixture.wtDir, "a.txt"), "utf8")).toBe("A\n");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("联动预检拒绝锁定工作树，分离提交也要核对，改动清单变化后旧确认失效", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-control-");
    const request = { worktreePath: fixture.wtDir, deleteBranch: true };
    try {
      await git(fixture.repo, ["worktree", "lock", fixture.wtDir]);
      expect(await removeWorktreeAsync({ ...request, checkOnly: true })).toMatchObject({ ok: false, error: "Worktree locked" });
      await git(fixture.repo, ["worktree", "unlock", fixture.wtDir]);
      await git(fixture.wtDir, ["checkout", "--detach"]);
      await git(fixture.wtDir, ["commit", "--allow-empty", "-m", "detached"]);
      await fsp.writeFile(path.join(fixture.wtDir, "notes.txt"), "draft");
      const check = await removeWorktreeAsync({ ...request, checkOnly: true });
      expect(check).toMatchObject({ needsForceDeleteBranch: true, needsForceRemoveWorktree: true });
      const force = { ...request, forceDeleteBranch: true, forceRemoveWorktree: true };
      await fsp.writeFile(path.join(fixture.wtDir, "new.txt"), "more");
      expect(await removeWorktreeAsync({ ...force, worktreeIdentity: check.worktreeIdentity })).toMatchObject({ ok: false, removedWorktree: false });
      const next = await removeWorktreeAsync({ ...request, checkOnly: true });
      expect(await removeWorktreeAsync({ ...force, worktreeIdentity: next.worktreeIdentity })).toMatchObject({ ok: true, removedWorktree: true, removedBranch: false });
      expect((await git(fixture.repo, ["branch", "--list", "wt"])).trim()).toBe("wt");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("联动删除遇到非英文错误后核对实际登记，查不到结果时不删分支", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-outcome-");
    try {
      const request = { worktreePath: fixture.wtDir, deleteBranch: true };
      const { worktreeIdentity } = await removeWorktreeAsync({ ...request, checkOnly: true });
      const failure = { ok: false, stdout: "", stderr: "删除中断", exitCode: 1 };
      const metadata = path.join(fixture.repo, ".git");
      const unavailable = metadata + "-offline";
      const unknown = await removeWorktreeAsync({ ...request, worktreeIdentity, runRemoveAsync: async () => {
        await fsp.rename(metadata, unavailable);
        return failure;
      } });
      expect(unknown).toMatchObject({ ok: false, outcomeUnknown: true, removedBranch: false });
      await fsp.rename(unavailable, metadata);
      const retry = await removeWorktreeAsync({ ...request, worktreeIdentity, runRemoveAsync: async argv => {
        expect((await execGitAsync({ argv })).ok).toBe(true);
        return failure;
      } });
      expect(retry).toEqual({ ok: true, removedWorktree: true, removedBranch: true });
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("删除目录期间分支已前进时保留新提交并报告分支残留", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-advanced-");
    try {
      const request = { worktreePath: fixture.wtDir, deleteBranch: true };
      const { worktreeIdentity } = await removeWorktreeAsync({ ...request, checkOnly: true });
      const result = await removeWorktreeAsync({ ...request, worktreeIdentity,
        // 模拟目录刚被解绑时另一进程在原分支上创建提交。
        runRemoveAsync: async argv => {
          const removed = await execGitAsync({ argv });
          await git(fixture.repo, ["checkout", "wt"]);
          await git(fixture.repo, ["commit", "--allow-empty", "-m", "new"]);
          await git(fixture.repo, ["checkout", "main"]);
          return removed;
        },
      });
      expect(result).toMatchObject({ ok: false, removedWorktree: true, removedBranch: false, error: "Branch changed" });
      expect((await git(fixture.repo, ["log", "-1", "--format=%s", "wt"])).trim()).toBe("new");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("Git 面板先保护本地改动，再复用工作树删除并保留分支", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-panel-remove-");
    try {
      const untracked = path.join(fixture.wtDir, "notes.txt");
      await fsp.writeFile(untracked, "keep until confirmed", "utf8");
      const request = {
        userDataPath: fixture.userData,
        payload: { repoPath: fixture.repo, path: fixture.wtDir },
      };
      const preview = await dispatchGitFeatureAction({ ...request, action: "worktree.removePreview" });
      expect(preview).toMatchObject({ ok: true, data: { worktreeIdentity: expect.any(String) } });
      const protectedResult = await dispatchGitFeatureAction({
        ...request,
        action: "worktree.remove",
        payload: { ...request.payload, worktreeIdentity: preview.data?.worktreeIdentity },
      });
      expect(protectedResult.ok).toBe(false);
      expect(protectedResult.data?.needsForceRemoveWorktree).toBe(true);
      expect(await fsp.readFile(untracked, "utf8")).toBe("keep until confirmed");

      const removeArgs = {
        action: "worktree.remove",
        userDataPath: fixture.userData,
        payload: { ...request.payload, force: true, worktreeIdentity: preview.data?.worktreeIdentity },
      };
      const results = await Promise.all([dispatchGitFeatureAction(removeArgs), dispatchGitFeatureAction(removeArgs)]);
      expect(results.map((result) => result.ok)).toEqual([true, true]);
      const removes = mockedSpawnGitAsync.mock.calls.filter(([opts]) => opts.argv.includes("worktree") && opts.argv.includes("remove"));
      expect(removes).toHaveLength(1);
      await expect(fsp.access(fixture.wtDir)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await git(fixture.repo, ["branch", "--list", "wt"])).trim()).toBe("wt");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("Git 面板的旧确认不能普通或强制移除同路径、同分支重新创建的工作树", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-panel-replaced-");
    try {
      const notes = path.join(fixture.wtDir, "notes.txt");
      const request = {
        action: "worktree.remove",
        userDataPath: fixture.userData,
        payload: { repoPath: fixture.repo, path: fixture.wtDir },
      };
      await fsp.writeFile(notes, "original worktree", "utf8");
      const preview = await dispatchGitFeatureAction({ ...request, action: "worktree.removePreview" });
      expect(preview).toMatchObject({ ok: true, data: { worktreeIdentity: expect.any(String) } });
      const confirmedPayload = { ...request.payload, worktreeIdentity: preview.data?.worktreeIdentity };
      const dirty = await dispatchGitFeatureAction({ ...request, payload: confirmedPayload });
      expect(dirty).toMatchObject({ ok: false, data: { needsForceRemoveWorktree: true } });

      const withoutConfirmation = await dispatchGitFeatureAction({ ...request, payload: { ...request.payload, force: true } });
      expect(withoutConfirmation.ok).toBe(false);
      await git(fixture.repo, ["worktree", "remove", "--force", fixture.wtDir]);
      await git(fixture.repo, ["worktree", "add", fixture.wtDir, "wt"]);
      const exclude = (await git(fixture.wtDir, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"])).trim();
      await fsp.appendFile(exclude, "\nnotes.txt\n", "utf8");
      await fsp.writeFile(notes, "replacement worktree", "utf8");
      expect(await git(fixture.wtDir, ["status", "--porcelain"])).toBe("");

      for (const force of [false, true]) {
        const staleConfirmation = await dispatchGitFeatureAction({ ...request, payload: { ...confirmedPayload, force } });
        expect(staleConfirmation).toMatchObject({ ok: false, error: expect.stringContaining("重新确认") });
      }
      expect(await fsp.readFile(notes, "utf8")).toBe("replacement worktree");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("Git 面板标出目录已移走的工作树，不会把它当作仍可访问的目录", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-panel-missing-");
    try {
      await fsp.rename(fixture.wtDir, path.join(fixture.wtParent, "moved"));
      const result = await dispatchGitFeatureAction({
        action: "worktree.list",
        userDataPath: fixture.userData,
        payload: { repoPath: fixture.repo },
      });
      expect(result.ok).toBe(true);
      expect(result.data?.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ branch: "wt", prunable: "prunable" }),
        expect.objectContaining({ branch: "main", prunable: undefined }),
      ]));
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it("在已签出的工作树原地快进，保留本地文件并拒绝分叉", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-panel-update-");
    try {
      const remote = path.join(fixture.wtParent, "origin.git");
      const other = path.join(fixture.wtParent, "other");
      await git(fixture.repo, ["init", "--bare", remote]);
      await git(fixture.repo, ["remote", "add", "origin", remote]);
      await git(fixture.repo, ["push", "-u", "origin", "wt"]);
      await git(fixture.repo, ["clone", "-b", "wt", remote, other]);
      await git(other, ["config", "user.name", "Fixture"]);
      await git(other, ["config", "user.email", "fixture@example.invalid"]);
      const mainTip = await git(fixture.repo, ["rev-parse", "HEAD"]);
      await fsp.writeFile(path.join(other, "remote.txt"), "incoming\n", "utf8");
      await git(other, ["add", "remote.txt"]);
      await git(other, ["commit", "-m", "remote tip"]);
      await git(other, ["push", "origin", "wt"]);
      const remoteTip = await git(other, ["rev-parse", "HEAD"]);
      const localNotes = path.join(fixture.wtDir, "notes.txt");
      await fsp.writeFile(localNotes, "preserve", "utf8");

      const updateArgs = {
        action: "branch.action",
        userDataPath: fixture.userData,
        payload: { repoPath: fixture.repo, action: "updateBranch", name: "wt" },
      };
      const result = await dispatchGitFeatureAction(updateArgs);
      expect(result, result.error).toMatchObject({ ok: true, data: { fastForwardOptimized: true } });
      expect(await git(fixture.wtDir, ["rev-parse", "HEAD"])).toBe(remoteTip);
      expect(await git(fixture.repo, ["rev-parse", "HEAD"])).toBe(mainTip);
      expect(await fsp.readFile(localNotes, "utf8")).toBe("preserve");

      await git(fixture.wtDir, ["add", "notes.txt"]);
      await git(fixture.wtDir, ["commit", "-m", "local change"]);
      const localTip = await git(fixture.wtDir, ["rev-parse", "HEAD"]);
      await fsp.writeFile(path.join(other, "remote.txt"), "different tip\n", "utf8");
      await git(other, ["commit", "-am", "remote only"]);
      await git(other, ["push", "origin", "wt"]);

      const divergent = await dispatchGitFeatureAction(updateArgs);
      expect(divergent.ok).toBe(false);
      expect(await git(fixture.wtDir, ["rev-parse", "HEAD"])).toBe(localTip);
      expect(await git(fixture.wtDir, ["status", "--porcelain"])).toBe("");
      expect(await git(fixture.repo, ["rev-parse", "HEAD"])).toBe(mainTip);
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 45_000);

  it("原地快进使用请求仓库的相对远端和服务器真实分支，并保留跟踪引用", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-exact-upstream-");
    try {
      const origin = path.join(fixture.repo, "fixture-origin.git");
      const decoy = path.join(fixture.wtDir, "fixture-origin.git");
      for (const remote of [origin, decoy]) {
        await git(fixture.repo, ["init", "--bare", remote]);
        await git(fixture.repo, ["push", remote, "wt:refs/heads/release", "wt:refs/heads/alias"]);
      }
      const editor = path.join(fixture.wtParent, "editor");
      await git(fixture.repo, ["clone", "-b", "release", origin, editor]);
      await git(editor, ["config", "user.name", "Fixture"]);
      await git(editor, ["config", "user.email", "fixture@example.invalid"]);
      await git(editor, ["commit", "--allow-empty", "-m", "expected upstream"]);
      await git(editor, ["push", "origin", "HEAD:refs/heads/release"]);
      const expected = await git(editor, ["rev-parse", "HEAD"]);
      await git(editor, ["reset", "--hard", "HEAD~1"]);
      await git(editor, ["commit", "--allow-empty", "-m", "wrong upstream"]);
      await git(editor, ["push", "origin", "HEAD:refs/heads/alias"]);
      await git(editor, ["push", decoy, "HEAD:refs/heads/release", "HEAD:refs/heads/alias"]);
      const wrong = await git(editor, ["rev-parse", "HEAD"]);
      await git(fixture.repo, ["remote", "add", "origin", "./fixture-origin.git"]);
      await git(fixture.repo, ["config", "--replace-all", "remote.origin.fetch", "+refs/heads/release:refs/remotes/origin/alias"]);
      await git(fixture.repo, ["config", "branch.wt.remote", "origin"]);
      await git(fixture.repo, ["config", "branch.wt.merge", "refs/heads/release"]);
      await git(fixture.wtDir, ["fetch", origin, "refs/heads/alias"]);
      expect(await git(fixture.wtDir, ["rev-parse", "FETCH_HEAD"])).toBe(wrong);

      const result = await dispatchGitFeatureAction({
        action: "branch.action",
        userDataPath: fixture.userData,
        payload: { repoPath: fixture.repo, action: "updateBranch", name: "wt" },
      });
      expect(result, result.error).toMatchObject({ ok: true, data: { fastForwardOptimized: true } });
      expect(await git(fixture.wtDir, ["rev-parse", "HEAD"])).toBe(expected);
      expect(await git(fixture.wtDir, ["rev-parse", "FETCH_HEAD"])).toBe(wrong);
      expect(await git(fixture.repo, ["rev-parse", "refs/remotes/origin/alias"])).toBe(expected);
      expect(await git(fixture.repo, ["for-each-ref", "refs/codexflow/worktree-update"])).toBe("");

      await git(fixture.repo, ["config", "--replace-all", "remote.origin.fetch", "+refs/heads/alias:refs/remotes/origin/alias"]);
      await git(editor, ["reset", "--hard", expected.trim()]);
      await git(editor, ["commit", "--allow-empty", "-m", "unmapped upstream"]);
      await git(editor, ["push", "origin", "HEAD:refs/heads/release"]);
      const unmapped = await dispatchGitFeatureAction({
        action: "branch.action",
        userDataPath: fixture.userData,
        payload: { repoPath: fixture.repo, action: "updateBranch", name: "wt" },
      });
      expect(unmapped, unmapped.error).toMatchObject({ ok: true, data: { upstream: "origin/release", fastForwardOptimized: true } });
      expect(await git(fixture.wtDir, ["rev-parse", "HEAD"])).toBe(await git(editor, ["rev-parse", "HEAD"]));
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 45_000);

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

  it.skipIf(process.platform !== "win32")("Windows 删除工作树时保护未跟踪的长路径文件，忽略后能完整清理", async () => {
    const fixture = await createWorktreeFixtureAsync("codexflow-wt-long-");
    try {
      await git(fixture.repo, ["config", "core.longpaths", "false"]);
      const dir = path.join(fixture.wtDir, "long-path-fixture", "nested-directory/".repeat(16));
      const file = path.join(dir, "artifact.txt");
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(file, "generated");
      const request = { worktreePath: fixture.wtDir, deleteBranch: true };
      expect(await removeWorktreeAsync({ ...request, checkOnly: true })).toMatchObject({ ok: false, needsForceRemoveWorktree: true });
      expect(await removeWorktreeAsync(request)).toMatchObject({ ok: false, needsForceRemoveWorktree: true });
      expect(await fsp.readFile(file, "utf8")).toBe("generated");

      await fsp.appendFile(path.join(fixture.repo, ".git", "info", "exclude"), "\n/long-path-fixture/\n");
      const result = await removeWorktreeAsync(request);
      expect(result).toEqual({ ok: true, removedWorktree: true, removedBranch: true });
      await expect(fsp.lstat(fixture.wtDir)).rejects.toMatchObject({ code: "ENOENT" });
      expect((await git(fixture.repo, ["config", "--get", "core.longpaths"])).trim()).toBe("false");
    } finally {
      await cleanupFixtureAsync(fixture);
    }
  }, 30_000);

  it(
    "Windows 上清理 Git 留下的目录链接与空目录，保留链接目标",
    async () => {
      const fixture = await createWorktreeFixtureAsync("codexflow-wt-remove-junctions-");
      try {
        const nested = path.join(fixture.wtDir, "nested");
        const deletedTarget = path.join(fixture.wtDir, "deleted-target");
        await fsp.mkdir(nested);
        await fsp.mkdir(deletedTarget);
        await fsp.symlink(deletedTarget, path.join(nested, "dangling-link"), "junction");
        await fsp.symlink(fixture.repo, path.join(fixture.wtDir, "outside-link"), "junction");
        await fsp.rmdir(deletedTarget);

        const result = await removeWorktreeAsync({ worktreePath: fixture.wtDir, forceRemoveWorktree: true, deleteBranch: true });
        expect(result).toMatchObject({ ok: true, removedWorktree: true, removedBranch: true });
        await expect(fsp.lstat(fixture.wtDir)).rejects.toMatchObject({ code: "ENOENT" });
        expect(await fsp.readFile(path.join(fixture.repo, "a.txt"), "utf8")).toBe("A\n");
      } finally {
        await cleanupFixtureAsync(fixture);
      }
    },
    { skip: process.platform !== "win32", timeout: 30_000 },
  );

  it(
    "已解绑但目录清理失败时保留残留文件，并返回原始诊断",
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
        await fsp.mkdir(path.join(fixture.wtDir, "keep-dir"), { recursive: true });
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

        expect(res).toMatchObject({
          ok: true, removedWorktree: true, removedBranch: true, cleanupWarning: { gitError: "Directory not empty" },
        });

        const ref = await gitTry(fixture.repo, ["show-ref", "--verify", "refs/heads/wt"]);
        expect(ref.ok).toBe(false);
        expect(await fsp.readFile(path.join(fixture.wtDir, "keep.txt"), "utf8")).toBe("not owned by Git\n");
        expect(await fsp.readdir(path.join(fixture.wtDir, "keep-dir"))).toEqual([]);
      } finally {
        await cleanupFixtureAsync(fixture);
      }
    },
    { timeout: 120_000 }
  );
});
