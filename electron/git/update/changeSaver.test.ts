import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ChangeListManagerEx } from "../changelists";
import { execGitAsync, spawnGitStdoutToFileAsync, type GitExecResult } from "../exec";
import { getShelfDirectory } from "../shelf/manager";
import { createWorkspaceChangesSaver, restoreLocalChangesAfterUpdateAsync, saveLocalChangesForUpdateAsync } from "./preservingProcess";
import type { GitUpdatePreservingRuntime } from "./types";

const GIT_INTEGRATION_TEST_TIMEOUT_MS = 20_000;
const cleanupTargets = new Set<string>();

/**
 * 在指定仓库执行 Git 命令，并返回原始执行结果。
 */
async function gitExecAsync(repoRoot: string, argv: string[], timeoutMs: number = 30_000): Promise<GitExecResult> {
  return await execGitAsync({
    argv: ["-C", repoRoot, ...argv],
    timeoutMs,
  });
}

/**
 * 要求 Git 命令成功，失败时直接附带 stderr 方便定位。
 */
async function gitMustAsync(repoRoot: string, argv: string[], timeoutMs: number = 30_000): Promise<string> {
  const res = await gitExecAsync(repoRoot, argv, timeoutMs);
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 初始化一个最小测试仓库，并写入首个提交。
 */
async function initRepoAsync(baseDir: string, name: string): Promise<string> {
  const repoRoot = path.join(baseDir, name);
  await fsp.mkdir(repoRoot, { recursive: true });
  await gitMustAsync(repoRoot, ["init"]);
  await gitMustAsync(repoRoot, ["config", "user.name", "CodexFlow"]);
  await gitMustAsync(repoRoot, ["config", "user.email", "codexflow@example.com"]);
  await gitMustAsync(repoRoot, ["checkout", "-b", "main"]);
  await fsp.writeFile(path.join(repoRoot, "tracked.txt"), `${name}: base\n`, "utf8");
  await gitMustAsync(repoRoot, ["add", "tracked.txt"]);
  await gitMustAsync(repoRoot, ["commit", "-m", `init ${name}`]);
  return repoRoot;
}

/**
 * 读取文本文件内容，供断言 stash 恢复后的工作区状态。
 */
async function readFileAsync(repoRoot: string, relativePath: string): Promise<string> {
  return await fsp.readFile(path.join(repoRoot, relativePath), "utf8");
}

afterEach(async () => {
  await Promise.all(
    Array.from(cleanupTargets.values()).map(async (target) => {
      try {
        await fsp.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {}
      cleanupTargets.delete(target);
    }),
  );
});

describe("git change saver", () => {
  it("stash saver 应维护 multi-root ref 映射，并能逐仓恢复本地改动", async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-change-saver-"));
    cleanupTargets.add(tempRoot);
    const repoA = await initRepoAsync(tempRoot, "repo-a");
    const repoB = await initRepoAsync(tempRoot, "repo-b");
    const userDataPath = path.join(tempRoot, "user-data");
    await fsp.mkdir(userDataPath, { recursive: true });

    await fsp.writeFile(path.join(repoA, "tracked.txt"), "repo-a: changed\n", "utf8");
    await fsp.writeFile(path.join(repoB, "tracked.txt"), "repo-b: changed\n", "utf8");
    await fsp.writeFile(path.join(repoA, "untracked-a.txt"), "untracked a\n", "utf8");
    await fsp.writeFile(path.join(repoB, "untracked-b.txt"), "untracked b\n", "utf8");

    const saver = createWorkspaceChangesSaver({
      ctx: {
        gitPath: "git",
        userDataPath,
      },
      userDataPath,
      repoRoot: repoA,
      async runGitExecAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
        return await gitExecAsync(targetRepoRoot, argv, timeoutMs);
      },
      async runGitSpawnAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
        return await gitExecAsync(targetRepoRoot, argv, timeoutMs);
      },
      emitProgress() {},
      toGitErrorMessage(res: GitExecResult, fallback: string) {
        return String(res.stderr || res.error || res.stdout || fallback);
      },
    }, "stash", "multi-root stash");

    await saver.saveLocalChanges([repoA, repoB]);
    const savedItems = saver.getSavedLocalChangesList();
    expect(savedItems).toHaveLength(2);
    expect(new Set(savedItems.map((item) => item.repoRoot))).toEqual(new Set([repoA, repoB]));
    expect(saver.showSavedChanges()).toEqual(expect.objectContaining({
      kind: "open-saved-changes",
      label: "查看暂存列表",
      repoRoot: repoA,
      payload: expect.objectContaining({
        saveChangesPolicy: "stash",
        viewKind: "stash",
      }),
    }));
    expect(saver.notifyLocalChangesAreNotRestored("update project")).toEqual(expect.objectContaining({
      status: "kept-saved",
      saveChangesPolicy: "stash",
      savedChangesAction: expect.objectContaining({
        kind: "open-saved-changes",
        label: "查看暂存列表",
      }),
    }));
    expect((await gitMustAsync(repoA, ["stash", "list"])).trim()).toContain("stash@{0}");
    expect((await gitMustAsync(repoB, ["stash", "list"])).trim()).toContain("stash@{0}");
    await fsp.writeFile(path.join(repoA, "unrelated.txt"), "another stash\n", "utf8");
    await gitMustAsync(repoA, ["stash", "push", "-u", "-m", "unrelated stash"]);
    const unrelatedHash = (await gitMustAsync(repoA, ["rev-parse", "refs/stash"])).trim();

    const loadRes = await saver.load();
    expect(loadRes.ok).toBe(true);
    expect(loadRes.ok && new Set(loadRes.restoredRoots)).toEqual(new Set([repoA, repoB]));
    expect(await readFileAsync(repoA, "tracked.txt")).toContain("repo-a: changed");
    expect(await readFileAsync(repoB, "tracked.txt")).toContain("repo-b: changed");
    expect(await readFileAsync(repoA, "untracked-a.txt")).toContain("untracked a");
    expect(await readFileAsync(repoB, "untracked-b.txt")).toContain("untracked b");
    expect((await gitMustAsync(repoA, ["stash", "list", "--format=%H"])).trim()).toBe(unrelatedHash);
    expect((await gitMustAsync(repoB, ["stash", "list"])).trim()).toBe("");
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("shelve saver 应通过 shelf view manager 暴露查看动作，并保留 system shelf 语义", async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-change-saver-shelve-"));
    cleanupTargets.add(tempRoot);
    const repoRoot = await initRepoAsync(tempRoot, "repo-shelve");
    const userDataPath = path.join(tempRoot, "user-data");
    await fsp.mkdir(userDataPath, { recursive: true });
    await fsp.writeFile(path.join(repoRoot, "tracked.txt"), "repo-shelve: changed\n", "utf8");

    const saver = createWorkspaceChangesSaver({
      ctx: {
        gitPath: "git",
        userDataPath,
      },
      userDataPath,
      repoRoot,
      async runGitExecAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
        return await gitExecAsync(targetRepoRoot, argv, timeoutMs);
      },
      async runGitSpawnAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
        return await gitExecAsync(targetRepoRoot, argv, timeoutMs);
      },
      async runGitStdoutToFileAsync(targetRepoRoot: string, argv: string[], targetPath: string, timeoutMs?: number) {
        return await spawnGitStdoutToFileAsync({
          cwd: targetRepoRoot,
          argv: ["-C", targetRepoRoot, ...argv],
          outFile: targetPath,
          timeoutMs,
        });
      },
      emitProgress() {},
      toGitErrorMessage(res: GitExecResult, fallback: string) {
        return String(res.stderr || res.error || res.stdout || fallback);
      },
    }, "shelve", "single-root shelf");

    await saver.saveLocalChanges([repoRoot]);

    expect(saver.showSavedChanges()).toEqual(expect.objectContaining({
      kind: "open-saved-changes",
      label: "查看搁置记录",
      repoRoot,
      payload: expect.objectContaining({
        saveChangesPolicy: "shelve",
        viewKind: "shelf",
        source: "system",
      }),
    }));
    expect(saver.notifyLocalChangesAreNotRestored("update project")).toEqual(expect.objectContaining({
      status: "kept-saved",
      saveChangesPolicy: "shelve",
      savedChangesAction: expect.objectContaining({
        kind: "open-saved-changes",
        label: "查看搁置记录",
      }),
    }));
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("单仓操作应恢复全部更改列表，遇到冲突时入口仍指向实际保留的搁置", async () => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-change-saver-lists-"));
    cleanupTargets.add(tempRoot);
    const repoRoot = await initRepoAsync(tempRoot, "repo");
    const userDataPath = path.join(tempRoot, "user-data");
    const changeLists = new ChangeListManagerEx({ repoRoot, userDataPath });
    for (const [file, name] of [["a.txt", "第一组"], ["b.txt", "有同名文件"], ["c.txt", "第三组"]]) {
      const list = changeLists.addChangeList(name);
      changeLists.addUnversionedFiles(list, [{ path: file }]);
      await fsp.writeFile(path.join(repoRoot, file), `本地修改 ${file}\n`, "utf8");
    }
    const runtime: GitUpdatePreservingRuntime = {
      repoRoot,
      ctx: { action: "test", requestId: 1, gitPath: "git", userDataPath },
      hasLocalChangesAsync: async () => true,
      runGitExecAsync: (argv, timeoutMs) => gitExecAsync(repoRoot, argv, timeoutMs),
      runGitSpawnAsync: (argv, timeoutMs, envPatch) => execGitAsync({ cwd: repoRoot, argv, timeoutMs, envPatch }),
      emitProgress() {},
      toGitErrorMessage: (res, fallback) => res.stderr || res.error || fallback,
      isRebaseInProgressAsync: async () => false,
      isMergeInProgressAsync: async () => false,
      hasUnmergedFilesAsync: async () => false,
    };

    const saved = await saveLocalChangesForUpdateAsync(runtime, "test", "shelve");
    if (!saved.ok || !saved.saved) throw new Error("未保存更改列表");
    const shelves = [saved.saved, ...(saved.saved.additionalShelves || [])];
    expect(shelves).toHaveLength(3);
    const conflictRef = shelves.find((item) => item.message.includes("有同名文件"))?.ref;
    expect(conflictRef).toBeTruthy();
    expect(conflictRef).not.toBe(saved.saved.ref);
    await fsp.writeFile(path.join(repoRoot, "b.txt"), "更新后出现的同名文件\n", "utf8");

    const result = await restoreLocalChangesAfterUpdateAsync(runtime, saved.saved);

    expect(result.ok).toBe(false);
    expect(result.preservingState).toMatchObject({
      status: "restore-failed",
      savedChangesAction: { payload: { ref: conflictRef } },
    });
    expect(await readFileAsync(repoRoot, "a.txt")).toBe("本地修改 a.txt\n");
    expect(await readFileAsync(repoRoot, "c.txt")).toBe("本地修改 c.txt\n");
    expect(await readFileAsync(repoRoot, "b.txt")).toBe("更新后出现的同名文件\n");
    for (const item of shelves) {
      const shelfDir = getShelfDirectory(userDataPath, item.ref);
      if (item.ref === conflictRef) expect((await fsp.stat(shelfDir)).isDirectory()).toBe(true);
      else await expect(fsp.stat(shelfDir)).rejects.toMatchObject({ code: "ENOENT" });
    }
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);
});
