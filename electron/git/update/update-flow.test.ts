import os from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { execGitAsync } from "../exec";
import { dispatchGitFeatureAction } from "../featureService";
import { configureGitFixtureAsync } from "../testUtils/repoConfig";
import { GitChangesSaver } from "./changeSaver";

type ClonePairContext = {
  remoteRepo: string;
  localRepo: string;
  otherRepo: string;
  userDataPath: string;
  cleanupPaths: string[];
};

type NestedWorkspaceContext = ClonePairContext & {
  workspaceRoot: string;
  childRemoteRepo: string;
  childLocalRepo: string;
  childOtherRepo: string;
};

type SubmoduleWorkspaceContext = {
  parentRemoteRepo: string;
  parentLocalRepo: string;
  parentOtherRepo: string;
  subRemoteRepo: string;
  subUpdaterRepo: string;
  userDataPath: string;
  cleanupPaths: string[];
};

/**
 * 在指定仓库执行 Git 命令；失败时直接抛出包含 stderr 的断言，便于快速定位场景问题。
 */
async function gitAsync(repo: string, argv: string[], timeoutMs: number = 30_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 在任意目录执行 Git 命令，用于 bare 仓库初始化、clone 或 submodule 等不适合固定 `-C repo` 的场景。
 */
async function gitInDirAsync(cwd: string, argv: string[], timeoutMs: number = 30_000): Promise<string> {
  const res = await execGitAsync({ cwd, argv, timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 为测试仓库写入统一用户配置与 LF 行尾，避免不同平台默认配置导致断言波动。
 */
async function configureRepoAsync(repo: string): Promise<void> {
  await configureGitFixtureAsync(repo, [
    ["user.name", "CodexFlow"],
    ["user.email", "codexflow@example.com"],
    ["core.autocrlf", "false"],
    ["core.eol", "lf"],
  ], gitAsync);
}

/**
 * 初始化一个工作仓库并显式切到 `main`，避免不同 Git 版本默认分支差异污染测试。
 */
async function initWorkingRepoAsync(repo: string): Promise<void> {
  await gitAsync(repo, ["init"]);
  await configureRepoAsync(repo);
  await gitAsync(repo, ["checkout", "-b", "main"]);
}

/**
 * 写入文件并创建提交，供远端/本地分支场景快速搭建历史。
 */
async function writeAndCommitAsync(repo: string, relativePath: string, content: string, message: string): Promise<string> {
  const targetPath = path.join(repo, relativePath);
  await fsp.mkdir(path.dirname(targetPath), { recursive: true });
  await fsp.writeFile(targetPath, content, "utf8");
  await gitAsync(repo, ["add", relativePath]);
  await gitAsync(repo, ["commit", "-m", message]);
  return (await gitAsync(repo, ["rev-parse", "HEAD"])).trim();
}

/**
 * 读取文件内容并统一返回 UTF-8 文本，便于断言本地改动是否被保留或远端提交是否已同步。
 */
async function readFileAsync(repo: string, relativePath: string): Promise<string> {
  return await fsp.readFile(path.join(repo, relativePath), "utf8");
}

/**
 * 从 Update Project 返回值中提取最终使用的更新方式，兼容顶层与 root 级结果结构。
 */
function resolvedMethodOf(result: { data?: any }): string {
  return String(result.data?.roots?.[0]?.method || result.data?.roots?.[0]?.data?.method || result.data?.method || "").trim();
}

/**
 * 为测试场景创建 bare 远端、主克隆、副本克隆与 userData 目录，作为单仓更新基线。
 */
async function createTrackedClonePairAsync(prefix: string, options?: { initialFiles?: Array<{ path: string; content: string }> }): Promise<ClonePairContext> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-update-${prefix}-`));
  const seedRepo = path.join(tempRoot, "seed");
  const remoteRepo = path.join(tempRoot, "origin.git");
  const localRepo = path.join(tempRoot, "local");
  const otherRepo = path.join(tempRoot, "other");
  const userDataPath = path.join(tempRoot, "user-data");
  await fsp.mkdir(seedRepo, { recursive: true });
  await fsp.mkdir(userDataPath, { recursive: true });

  await initWorkingRepoAsync(seedRepo);
  const initialFiles = options?.initialFiles && options.initialFiles.length > 0
    ? options.initialFiles
    : [{ path: "README.md", content: "# demo\n" }];
  for (const file of initialFiles) {
    const targetPath = path.join(seedRepo, file.path);
    await fsp.mkdir(path.dirname(targetPath), { recursive: true });
    await fsp.writeFile(targetPath, file.content, "utf8");
  }
  await gitAsync(seedRepo, ["add", "."]);
  await gitAsync(seedRepo, ["commit", "-m", "init"]);

  await gitInDirAsync(tempRoot, ["init", "--bare", remoteRepo]);
  await gitAsync(seedRepo, ["remote", "add", "origin", remoteRepo]);
  await gitAsync(seedRepo, ["push", "-u", "origin", "main"]);

  await gitInDirAsync(tempRoot, ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone", "-b", "main", remoteRepo, localRepo]);
  await gitInDirAsync(tempRoot, ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone", "-b", "main", remoteRepo, otherRepo]);
  await configureRepoAsync(localRepo);
  await configureRepoAsync(otherRepo);

  return {
    remoteRepo,
    localRepo,
    otherRepo,
    userDataPath,
    cleanupPaths: [tempRoot],
  };
}

/**
 * 构建带嵌套独立子仓的多仓工作区，用于验证 repository graph、skip roots 与多仓聚合结果。
 */
async function createNestedWorkspaceAsync(prefix: string): Promise<NestedWorkspaceContext> {
  const base = await createTrackedClonePairAsync(prefix, {
    initialFiles: [
      { path: ".gitignore", content: "packages/\n" },
      { path: "README.md", content: "# parent\n" },
    ],
  });
  const workspaceRoot = base.localRepo;
  const childPair = await createTrackedClonePairAsync(`${prefix}-child`, {
    initialFiles: [{ path: "child.txt", content: "child\n" }],
  });
  const childLocalRepo = path.join(workspaceRoot, "packages", "child");
  const childOtherRepo = path.join(base.otherRepo, "packages", "child-peer");
  await fsp.mkdir(path.dirname(childLocalRepo), { recursive: true });
  await fsp.mkdir(path.dirname(childOtherRepo), { recursive: true });
  await gitInDirAsync(path.dirname(childLocalRepo), ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone", "-b", "main", childPair.remoteRepo, childLocalRepo]);
  await gitInDirAsync(path.dirname(childOtherRepo), ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone", "-b", "main", childPair.remoteRepo, childOtherRepo]);
  await configureRepoAsync(childLocalRepo);
  await configureRepoAsync(childOtherRepo);
  return {
    ...base,
    workspaceRoot,
    childRemoteRepo: childPair.remoteRepo,
    childLocalRepo,
    childOtherRepo,
    cleanupPaths: [...base.cleanupPaths, ...childPair.cleanupPaths],
  };
}

/**
 * 构建父仓 + 子模块测试工作区，分别复用父仓与子模块远端，覆盖 detached/on-branch 两类语义。
 */
async function createSubmoduleWorkspaceAsync(prefix: string): Promise<SubmoduleWorkspaceContext> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-update-submodule-${prefix}-`));
  const subSeedRepo = path.join(tempRoot, "sub-seed");
  const subRemoteRepo = path.join(tempRoot, "sub-origin.git");
  const parentSeedRepo = path.join(tempRoot, "parent-seed");
  const parentRemoteRepo = path.join(tempRoot, "parent-origin.git");
  const parentLocalRepo = path.join(tempRoot, "parent-local");
  const parentOtherRepo = path.join(tempRoot, "parent-other");
  const subUpdaterRepo = path.join(tempRoot, "sub-updater");
  const userDataPath = path.join(tempRoot, "user-data");
  await fsp.mkdir(userDataPath, { recursive: true });
  await fsp.mkdir(subSeedRepo, { recursive: true });
  await fsp.mkdir(parentSeedRepo, { recursive: true });

  await initWorkingRepoAsync(subSeedRepo);
  await writeAndCommitAsync(subSeedRepo, "lib.txt", "submodule init\n", "sub: init");
  await gitInDirAsync(tempRoot, ["init", "--bare", subRemoteRepo]);
  await gitAsync(subSeedRepo, ["remote", "add", "origin", subRemoteRepo]);
  await gitAsync(subSeedRepo, ["push", "-u", "origin", "main"]);

  await initWorkingRepoAsync(parentSeedRepo);
  await writeAndCommitAsync(parentSeedRepo, "README.md", "# parent\n", "parent: init");
  await gitInDirAsync(tempRoot, ["init", "--bare", parentRemoteRepo]);
  await gitAsync(parentSeedRepo, ["remote", "add", "origin", parentRemoteRepo]);
  await gitAsync(parentSeedRepo, ["push", "-u", "origin", "main"]);
  await gitInDirAsync(parentSeedRepo, ["-c", "protocol.file.allow=always", "submodule", "add", "-b", "main", subRemoteRepo, "modules/lib"]);
  await gitAsync(parentSeedRepo, ["commit", "-am", "parent: add submodule"]);
  await gitAsync(parentSeedRepo, ["push"]);

  await gitInDirAsync(tempRoot, ["-c", "protocol.file.allow=always", "-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone", "-b", "main", "--recurse-submodules", parentRemoteRepo, parentLocalRepo]);
  await gitInDirAsync(tempRoot, ["-c", "protocol.file.allow=always", "-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone", "-b", "main", "--recurse-submodules", parentRemoteRepo, parentOtherRepo]);
  await gitInDirAsync(tempRoot, ["-c", "core.autocrlf=false", "-c", "core.eol=lf", "clone", "-b", "main", subRemoteRepo, subUpdaterRepo]);
  await configureRepoAsync(parentLocalRepo);
  await configureRepoAsync(parentOtherRepo);
  await configureRepoAsync(path.join(parentLocalRepo, "modules", "lib"));
  await configureRepoAsync(path.join(parentOtherRepo, "modules", "lib"));
  await configureRepoAsync(subUpdaterRepo);

  return {
    parentRemoteRepo,
    parentLocalRepo,
    parentOtherRepo,
    subRemoteRepo,
    subUpdaterRepo,
    userDataPath,
    cleanupPaths: [tempRoot],
  };
}

/**
 * 统一调用 Git feature action，减少测试体内重复样板代码。
 */
async function dispatchAsync(userDataPath: string, action: string, repoPath: string, payload?: any): Promise<any> {
  return await dispatchGitFeatureAction({
    action,
    payload: { repoPath, ...(payload || {}) },
    userDataPath,
  });
}

/**
 * 清理单测过程中创建的临时目录；忽略删除失败，避免掩盖真正断言错误。
 */
async function cleanupAsync(paths: string[]): Promise<void> {
  for (const target of paths) {
    try {
      await fsp.rm(target, { recursive: true, force: true });
    } catch {}
  }
}

describe("update flow alignment", () => {
  it(
    "单仓 Rebase：无本地提交时应同步远端并产出 ranges / notification",
    async () => {
      const ctx = await createTrackedClonePairAsync("rebase-no-local");
      try {
        await writeAndCommitAsync(ctx.otherRepo, "remote.txt", "remote one\n", "remote: one");
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "rebase" });
        expect(res.ok).toBe(true);
        expect(res.data?.roots?.[0]?.updatedRange?.start).toBeTruthy();
        expect(res.data?.updatedRoots).toContain(ctx.localRepo);
        expect(await readFileAsync(ctx.localRepo, "remote.txt")).toContain("remote one");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "单仓 Rebase：存在本地提交与 AD 变更时仍应完成更新并保留本地提交",
    async () => {
      const ctx = await createTrackedClonePairAsync("rebase-local-ad", {
        initialFiles: [{ path: "shared.txt", content: "base\n" }],
      });
      try {
        await writeAndCommitAsync(ctx.localRepo, "local.txt", "local change\n", "local: keep");
        await gitAsync(ctx.otherRepo, ["rm", "shared.txt"]);
        await fsp.writeFile(path.join(ctx.otherRepo, "added.txt"), "added by remote\n", "utf8");
        await gitAsync(ctx.otherRepo, ["add", "added.txt"]);
        await gitAsync(ctx.otherRepo, ["commit", "-m", "remote: add-delete"]);
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "rebase" });
        expect(res.ok).toBe(true);
        const subjects = (await gitAsync(ctx.localRepo, ["log", "--format=%s", "-2"])).trim().split(/\r?\n/);
        expect(subjects[0]).toBe("local: keep");
        expect(subjects[1]).toBe("remote: add-delete");
        expect(await readFileAsync(ctx.localRepo, "added.txt")).toContain("added by remote");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "单仓 Rebase：updatedRange 应基于 local/upstream merge-base，而不是更新前 HEAD",
    async () => {
      const ctx = await createTrackedClonePairAsync("rebase-updated-range", {
        initialFiles: [{ path: "base.txt", content: "base\n" }],
      });
      try {
        const initialMergeBase = (await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim();
        await writeAndCommitAsync(ctx.localRepo, "local.txt", "local keep\n", "local: keep");
        await writeAndCommitAsync(ctx.otherRepo, "remote.txt", "remote incoming\n", "remote: incoming");
        const remoteTip = (await gitAsync(ctx.otherRepo, ["rev-parse", "HEAD"])).trim();
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "rebase" });
        expect(res.ok).toBe(true);
        expect(res.data?.roots?.[0]?.updatedRange).toEqual({
          start: initialMergeBase,
          end: remoteTip,
        });
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "单仓 Rebase：选择 shelve 时应使用独立搁置记录保存并恢复本地改动",
    async () => {
      const ctx = await createTrackedClonePairAsync("rebase-shelve", {
        initialFiles: [{ path: "shared.txt", content: "base\n" }],
      });
      try {
        await writeAndCommitAsync(ctx.localRepo, "local-commit.txt", "local commit\n", "local: commit");
        await fsp.writeFile(path.join(ctx.localRepo, "shared.txt"), "base\nlocal worktree\n", "utf8");
        await fsp.writeFile(path.join(ctx.localRepo, "local-untracked.txt"), "local untracked\n", "utf8");
        await writeAndCommitAsync(ctx.otherRepo, "remote.txt", "remote data\n", "remote: update");
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, {
          updateMethod: "rebase",
          saveChangesPolicy: "shelve",
        });
        expect(res.ok).toBe(true);
        expect(await readFileAsync(ctx.localRepo, "shared.txt")).toContain("local worktree");
        expect(await readFileAsync(ctx.localRepo, "local-untracked.txt")).toContain("local untracked");
        expect(await readFileAsync(ctx.localRepo, "remote.txt")).toContain("remote data");
        expect((await gitAsync(ctx.localRepo, ["stash", "list"])).trim()).toBe("");
        expect(res.data?.roots?.[0]?.data?.saveChangesPolicy).toBe("shelve");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it.each([["有本地提交的项目更新", true], ["无本地提交的独立拉取", false]] as const)(
    "%s：变基完成后应恢复其余文件并在搁置中保留冲突项",
    async (_label, withLocalCommit) => {
      const base = "remote base\nkeep\nlocal base\n";
      const ctx = await createTrackedClonePairAsync("rebase-shelve-partial", {
        initialFiles: [
          { path: "conflict.txt", content: "base\n" },
          { path: "working.txt", content: base },
        ],
      });
      try {
        if (withLocalCommit) {
          await writeAndCommitAsync(ctx.localRepo, "local-commit.txt", "local commit\n", "local: commit");
        }
        await fsp.writeFile(path.join(ctx.localRepo, "conflict.txt"), "local rewrite\n", "utf8");
        await fsp.writeFile(path.join(ctx.localRepo, "working.txt"), base.replace("local base", "local edit"), "utf8");
        await fsp.writeFile(path.join(ctx.localRepo, "untracked.txt"), "local untracked\n", "utf8");
        await writeAndCommitAsync(ctx.otherRepo, "conflict.txt", "remote rewrite\n", "remote: conflict");
        const remoteWorking = base.replace("remote base", "remote edit");
        const upstream = await writeAndCommitAsync(ctx.otherRepo, "working.txt", remoteWorking, "remote: edit");
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = withLocalCommit
          ? await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, {
            updateMethod: "rebase",
            saveChangesPolicy: "shelve",
          })
          : await dispatchAsync(ctx.userDataPath, "branch.action", ctx.localRepo, {
            action: "pullRemote",
            ref: "origin/main",
            mode: "rebase",
            saveChangesPolicy: "shelve",
          });
        expect(res.ok, res.error).toBe(true);
        expect((await gitAsync(ctx.localRepo, ["rev-parse", withLocalCommit ? "HEAD^" : "HEAD"])).trim()).toBe(upstream);
        const status = await dispatchAsync(ctx.userDataPath, "status.get", ctx.localRepo);
        expect(status.ok, status.error).toBe(true);
        expect(status.data?.operationState).toBe("normal");
        expect(await readFileAsync(ctx.localRepo, "working.txt")).toBe(remoteWorking.replace("local base", "local edit"));
        expect(await gitAsync(ctx.localRepo, ["show", ":working.txt"])).toBe(remoteWorking);
        expect(await readFileAsync(ctx.localRepo, "untracked.txt")).toBe("local untracked\n");
        expect(await gitAsync(ctx.localRepo, ["ls-files", "--", "untracked.txt"])).toBe("");

        const state = res.data?.preservingState;
        expect(state?.status).toBe("restore-failed");
        expect(state?.conflictResolverDialog).toMatchObject({ reverseMerge: true });
        expect(state?.savedChangesAction).toMatchObject({
          kind: "open-saved-changes",
          payload: { viewKind: "shelf", ref: state?.savedLocalChangesRef },
        });
        const shelves = await dispatchAsync(ctx.userDataPath, "shelf.list", ctx.localRepo);
        expect(shelves.data?.items).toEqual([expect.objectContaining({
          ref: state?.savedLocalChangesRef,
          state: "restore-failed",
          paths: ["conflict.txt"],
        })]);
        const backup = await dispatchAsync(ctx.userDataPath, "diff.patch", ctx.localRepo, {
          mode: "shelf", path: "conflict.txt", shelfRef: state?.savedLocalChangesRef,
        });
        expect(backup.ok, backup.error).toBe(true);
        expect(backup.data?.patch).toContain("+local rewrite");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "单仓 Merge：shelve 恢复遇到更新后已存在的同内容文件时，应视为恢复成功",
    async () => {
      const ctx = await createTrackedClonePairAsync("merge-shelve-same-content", {
        initialFiles: [{ path: "shared.txt", content: "base\n" }],
      });
      try {
        await fsp.writeFile(path.join(ctx.localRepo, "same.txt"), "same content\n", "utf8");
        await writeAndCommitAsync(ctx.otherRepo, "same.txt", "same content\n", "remote: add same file");
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, {
          updateMethod: "merge",
          saveChangesPolicy: "shelve",
        });
        expect(res.ok).toBe(true);
        expect(res.data?.preservingState?.status).toBe("restored");
        expect(await readFileAsync(ctx.localRepo, "same.txt")).toBe("same content\n");
        expect((await gitAsync(ctx.localRepo, ["status", "--short"])).trim()).toBe("");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it.each([["相同", 2], ["不同", 3]] as const)(
    "变基拉取遇到重新出现且内容%s的暂存新增文件时，按内容决定恢复或保留搁置",
    async (_label, lastByte) => {
      const base = "remote base\nkeep\nlocal base\n";
      const ctx = await createTrackedClonePairAsync("rebase-shelve-existing", {
        initialFiles: [{ path: "shared.txt", content: base }],
      });
      try {
        const expectedBinary = Buffer.from([0, 1, 2]);
        await fsp.writeFile(path.join(ctx.localRepo, "new.bin"), expectedBinary);
        await fsp.writeFile(path.join(ctx.localRepo, "staged.txt"), "staged\n", "utf8");
        await gitAsync(ctx.localRepo, ["add", "--", "new.bin", "staged.txt"]);
        await fsp.writeFile(path.join(ctx.localRepo, "shared.txt"), base.replace("local base", "local edit"), "utf8");
        const upstream = await writeAndCommitAsync(ctx.otherRepo, "shared.txt", base.replace("remote base", "remote edit"), "remote: edit");
        await gitAsync(ctx.otherRepo, ["push"]);

        // 模拟检出时，外部工具在工作区重新生成同名文件。
        await gitAsync(ctx.localRepo, ["config", "core.hooksPath", ".git/test-hooks"]);
        const hooksPath = path.join(ctx.localRepo, ".git", "test-hooks");
        await fsp.mkdir(hooksPath);
        await fsp.writeFile(path.join(hooksPath, "post-checkout"), `#!/bin/sh\nprintf '\\000\\001\\00${lastByte}' > new.bin\n`, { mode: 0o755 });

        const res = await dispatchAsync(ctx.userDataPath, "branch.action", ctx.localRepo, {
          action: "pullRemote",
          ref: "origin/main",
          mode: "rebase",
          saveChangesPolicy: "shelve",
        });
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(upstream);
        expect(res.ok).toBe(true);
        if (lastByte === 3) {
          expect(res.data?.preservingState?.status).toBe("restore-failed");
          const savedRef = res.data?.preservingState?.savedLocalChangesRef;
          expect(savedRef).toMatch(/^shelf@\{/);
          expect(await fsp.readFile(path.join(ctx.localRepo, "new.bin"))).toEqual(Buffer.from([0, 1, 3]));
          expect((await gitAsync(ctx.localRepo, ["diff", "--cached", "--name-only"])).trim()).toBe("staged.txt");
          expect((await gitAsync(ctx.localRepo, ["diff", "--name-only"])).trim()).toBe("shared.txt");
          expect(await readFileAsync(ctx.localRepo, "shared.txt")).toBe("remote edit\nkeep\nlocal edit\n");
          const shelves = await dispatchAsync(ctx.userDataPath, "shelf.list", ctx.localRepo);
          expect(shelves.data?.items).toEqual([expect.objectContaining({ ref: savedRef, paths: ["new.bin"] })]);

          await fsp.writeFile(path.join(ctx.localRepo, "new.bin"), expectedBinary);
          const restored = await dispatchAsync(ctx.userDataPath, "shelf.restore", ctx.localRepo, { ref: savedRef });
          expect(restored.ok, restored.error).toBe(true);
        } else {
          expect(res.data?.preservingState?.status).toBe("restored");
        }
        expect(await fsp.readFile(path.join(ctx.localRepo, "new.bin"))).toEqual(expectedBinary);
        expect((await gitAsync(ctx.localRepo, ["diff", "--cached", "--name-only"])).trim().split(/\r?\n/)).toEqual(["new.bin", "staged.txt"]);
        expect((await gitAsync(ctx.localRepo, ["diff", "--name-only"])).trim()).toBe("shared.txt");
        expect(await readFileAsync(ctx.localRepo, "shared.txt")).toBe("remote edit\nkeep\nlocal edit\n");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "本地领先且远端没有新提交时，普通更新保留本地提交，显式 Reset 重置到远端",
    async () => {
      const ctx = await createTrackedClonePairAsync("reset-local-ahead");
      try {
        const remoteHead = (await gitAsync(ctx.localRepo, ["rev-parse", "origin/main"])).trim();
        const localHead = await writeAndCommitAsync(ctx.localRepo, "ahead.txt", "local only\n", "local: ahead");

        const merged = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "merge" });
        expect(merged.data?.resultCode).toBe("NOTHING_TO_UPDATE");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(localHead);

        const reset = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "reset" });
        expect(reset.ok).toBe(true);
        expect(resolvedMethodOf(reset)).toBe("reset");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(remoteHead);
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "显式重置拒绝变更后的确认目标，并且只重置确认的当前仓库",
    async () => {
      const ctx = await createNestedWorkspaceAsync("reset-confirmed-target");
      try {
        const remoteHead = (await gitAsync(ctx.localRepo, ["rev-parse", "origin/main"])).trim();
        const mainHead = await writeAndCommitAsync(ctx.localRepo, "ahead.txt", "local main\n", "local: main ahead");
        const childHead = await writeAndCommitAsync(ctx.childLocalRepo, "ahead.txt", "local child\n", "local: child ahead");
        const confirmed = await dispatchAsync(ctx.userDataPath, "update.resetPreview", ctx.localRepo);
        expect(confirmed.data).toMatchObject({ branch: "main", upstream: "origin/main", localTip: mainHead });
        const payload = {
          updateMethod: "reset",
          expectedResetTarget: confirmed.data,
        };

        const otherRepo = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.childLocalRepo, payload);
        expect(otherRepo.data?.roots?.[0]?.failureCode).toBe("reset-target-changed");

        await gitAsync(ctx.localRepo, ["checkout", "-b", "side", "--track", "origin/main"]);
        const sideHead = await writeAndCommitAsync(ctx.localRepo, "side.txt", "side change\n", "local: side ahead");
        const otherBranch = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, payload);
        expect(otherBranch.data?.roots?.[0]?.failureCode).toBe("reset-target-changed");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(sideHead);

        await gitAsync(ctx.localRepo, ["checkout", "main"]);
        await gitAsync(ctx.remoteRepo, ["update-ref", "refs/heads/alternate", "refs/heads/main"]);
        await gitAsync(ctx.localRepo, ["fetch", "origin"]);
        await gitAsync(ctx.localRepo, ["branch", "--set-upstream-to=origin/alternate"]);
        const otherUpstream = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, payload);
        expect(otherUpstream.data?.roots?.[0]?.failureCode).toBe("reset-target-changed");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(mainHead);

        await gitAsync(ctx.localRepo, ["branch", "--set-upstream-to=origin/main"]);
        await gitAsync(ctx.localRepo, ["remote", "set-url", "origin", ctx.childRemoteRepo]);
        const otherAddress = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, payload);
        expect(otherAddress.data?.roots?.[0]?.failureCode).toBe("reset-target-changed");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(mainHead);
        await gitAsync(ctx.localRepo, ["remote", "set-url", "origin", ctx.remoteRepo]);

        const changedHead = await writeAndCommitAsync(ctx.localRepo, "another.txt", "new commit\n", "local: change after preview");
        const changedTip = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, payload);
        expect(changedTip.data?.roots?.[0]?.failureCode).toBe("reset-target-changed");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(changedHead);
        await gitAsync(ctx.localRepo, ["reset", "--hard", mainHead]);

        const switched = await dispatchGitFeatureAction({
          action: "flow.pull",
          requestId: 84_741,
          payload: { repoPath: ctx.localRepo, ...payload },
          userDataPath: ctx.userDataPath,
          emitProgress: ({ message }) => {
            if (message === "正在重置分支到上游")
              execFileSync("git", ["-C", ctx.localRepo, "checkout", "side"], { timeout: 10_000 });
          },
        });
        expect(switched.ok).toBe(false);
        expect((await gitAsync(ctx.localRepo, ["branch", "--show-current"])).trim()).toBe("side");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "main"])).trim()).toBe(mainHead);
        await gitAsync(ctx.localRepo, ["checkout", "main"]);
        await gitAsync(ctx.localRepo, ["tag", "origin/main"]);
        const preview = await dispatchAsync(ctx.userDataPath, "update.options.get", ctx.localRepo);
        expect(preview.data?.methodResolution.currentUpstream).toBe("origin/main");
        const reset = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, {
          ...payload,
          repoRoots: [ctx.localRepo, ctx.childLocalRepo],
          includeNestedRoots: true,
        });
        expect(reset.ok, reset.error).toBe(true);
        expect(reset.data?.roots).toHaveLength(1);
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(remoteHead);
        expect((await gitAsync(ctx.childLocalRepo, ["rev-parse", "HEAD"])).trim()).toBe(childHead);

        await gitAsync(ctx.localRepo, ["config", "--replace-all", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/custom-main"]);
        await writeAndCommitAsync(ctx.localRepo, "alias.txt", "aliased upstream\n", "local: aliased upstream");
        const alias = await dispatchAsync(ctx.userDataPath, "update.resetPreview", ctx.localRepo);
        expect(alias.data).toMatchObject({ sourceRef: "refs/heads/main", trackingRef: "refs/remotes/origin/custom-main" });
        const aliased = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "reset", expectedResetTarget: alias.data });
        expect(aliased.ok, aliased.error).toBe(true);
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(remoteHead);
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "refs/remotes/origin/custom-main"])).trim()).toBe(remoteHead);
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 150_000 },
  );

  it.each(["merge", "rebase"])("同名本地标签不能影响 %s 更新", async (updateMethod) => {
    const ctx = await createTrackedClonePairAsync(`same-label-${updateMethod}`);
    try {
      await gitAsync(ctx.localRepo, ["tag", "origin/main"]);
      const remoteTip = await writeAndCommitAsync(ctx.otherRepo, "upstream.txt", "upstream\n", "remote: new commit");
      await gitAsync(ctx.otherRepo, ["push", "origin", "main"]);
      const updated = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod });
      expect(updated.ok, updated.error).toBe(true);
      expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(remoteTip);
      expect(updated.data?.upstream).toBe("origin/main");
    } finally {
      await cleanupAsync(ctx.cleanupPaths);
    }
  }, 120_000);

  it(
    "本地领先时，重置不会覆盖上游仍跟踪的同名忽略文件",
    async () => {
      const ctx = await createTrackedClonePairAsync("reset-ignored", {
        initialFiles: [{ path: "local.cfg", content: "upstream version\n" }],
      });
      try {
        await gitAsync(ctx.localRepo, ["rm", "local.cfg"]);
        const localHead = await writeAndCommitAsync(ctx.localRepo, ".gitignore", "local.cfg\n", "local: stop tracking configuration");
        await fsp.writeFile(path.join(ctx.localRepo, "local.cfg"), "private local configuration\n", "utf8");
        expect((await gitAsync(ctx.localRepo, ["status", "--porcelain", "--ignored"])).trim()).toBe("!! local.cfg");

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "reset" });
        expect(res.ok).toBe(false);
        const problem = res.data?.operationProblem ?? res.data?.roots?.[0]?.data?.operationProblem;
        expect(problem?.kind).toBe("untracked-overwritten");
        expect((await gitAsync(ctx.localRepo, ["rev-parse", "HEAD"])).trim()).toBe(localHead);
        expect(await readFileAsync(ctx.localRepo, "local.cfg")).toBe("private local configuration\n");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "Reset 更新应直接保留非冲突本地改动",
    async () => {
      const ctx = await createTrackedClonePairAsync("reset-preserve", {
        initialFiles: [
          { path: "local.txt", content: "local base\n" },
          { path: "remote.txt", content: "remote base\n" },
        ],
      });
      try {
        await fsp.writeFile(path.join(ctx.localRepo, "local.txt"), "local base\nlocal worktree\n", "utf8");
        await writeAndCommitAsync(ctx.otherRepo, "remote.txt", "remote updated\n", "remote: update");
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "reset" });
        expect(res.ok).toBe(true);
        expect(
          res.data?.roots?.[0]?.data?.branchReset
          ?? res.data?.roots?.[0]?.branchReset
          ?? res.data?.branchReset,
        ).toBe(true);
        expect(await readFileAsync(ctx.localRepo, "local.txt")).toContain("local worktree");
        expect(await readFileAsync(ctx.localRepo, "remote.txt")).toContain("remote updated");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "Reset 更新在 shelve 恢复失败时应返回 preservingState 并保留独立搁置记录",
    async () => {
      const ctx = await createTrackedClonePairAsync("reset-shelve-restore-fail", {
        initialFiles: [{ path: "shared.txt", content: "base\n" }],
      });
      try {
        await fsp.writeFile(path.join(ctx.localRepo, "shared.txt"), "local rewrite\n", "utf8");
        await fsp.writeFile(path.join(ctx.otherRepo, "shared.txt"), "remote rewrite\n", "utf8");
        await gitAsync(ctx.otherRepo, ["add", "shared.txt"]);
        await gitAsync(ctx.otherRepo, ["commit", "-m", "remote: rewrite"]);
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, {
          updateMethod: "reset",
          saveChangesPolicy: "shelve",
        });
        expect(res.ok).toBe(true);
        expect(res.data?.preservingState?.status).toBe("restore-failed");
        expect(res.data?.preservingState?.saveChangesPolicy).toBe("shelve");
        expect(String(res.data?.preservingState?.savedLocalChangesRef || "")).toContain("shelf@{");
        expect(String(res.data?.preservingState?.savedLocalChangesDisplayName || "")).toContain("搁置记录");
        expect(await readFileAsync(ctx.localRepo, "shared.txt")).toContain("remote rewrite");
        expect((await gitAsync(ctx.localRepo, ["stash", "list"])).trim()).toBe("");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "Reset 更新遇到未跟踪文件冲突时应返回 smart dialog 问题",
    async () => {
      const ctx = await createTrackedClonePairAsync("reset-untracked", {
        initialFiles: [{ path: "base.txt", content: "base\n" }],
      });
      try {
        await fsp.mkdir(path.join(ctx.localRepo, "incoming"), { recursive: true });
        await fsp.writeFile(path.join(ctx.localRepo, "incoming", "keep.txt"), "local untracked\n", "utf8");
        await writeAndCommitAsync(ctx.otherRepo, "incoming", "remote tracked\n", "remote: tracked incoming");
        await gitAsync(ctx.otherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, { updateMethod: "reset" });
        expect(res.ok).toBe(false);
        expect(res.data?.operationProblem?.kind || res.data?.roots?.[0]?.data?.operationProblem?.kind).toBe("untracked-overwritten");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "tracked branch 缺失时应可先预览修复、应用配置，再继续完成更新",
    async () => {
      const ctx = await createTrackedClonePairAsync("tracked-branch-fix", {
        initialFiles: [{ path: "base.txt", content: "base\n" }],
      });
      try {
        await gitAsync(ctx.localRepo, ["branch", "--unset-upstream"]);
        const previewRes = await dispatchAsync(ctx.userDataPath, "update.trackedBranchPreview", ctx.localRepo, {});
        expect(previewRes.ok).toBe(true);
        expect(previewRes.data?.issues?.[0]?.issueCode).toBe("no-tracked-branch");
        expect(previewRes.data?.defaultUpdateMethod).toBe("merge");

        const applyRes = await dispatchAsync(ctx.userDataPath, "update.trackedBranchApply", ctx.localRepo, {
          updateMethod: "rebase",
          selections: [{
            repoRoot: ctx.localRepo,
            remote: "origin",
            remoteBranch: "main",
            setAsTracked: true,
          }],
        });
        expect(applyRes.ok).toBe(true);
        expect(applyRes.data?.persistedRoots).toContain(ctx.localRepo);
        expect(applyRes.data?.updatePayloadPatch?.updateMethod).toBe("rebase");
        expect((await gitAsync(ctx.localRepo, ["config", "--get", "branch.main.remote"])).trim()).toBe("origin");
        expect((await gitAsync(ctx.localRepo, ["config", "--get", "branch.main.merge"])).trim()).toBe("refs/heads/main");

        await writeAndCommitAsync(ctx.otherRepo, "incoming.txt", "incoming\n", "remote: tracked branch fixed");
        await gitAsync(ctx.otherRepo, ["push"]);

        const pullRes = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, applyRes.data?.updatePayloadPatch || {});
        expect(pullRes.ok).toBe(true);
        expect(resolvedMethodOf(pullRes)).toBe("rebase");
        expect(await readFileAsync(ctx.localRepo, "incoming.txt")).toContain("incoming");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "默认不应递归扫描普通嵌套仓，只更新显式请求仓库",
    async () => {
      const ctx = await createNestedWorkspaceAsync("multi-root");
      try {
        await gitAsync(ctx.childLocalRepo, ["checkout", "--detach"]);
        await writeAndCommitAsync(ctx.otherRepo, "parent-remote.txt", "parent remote\n", "parent: remote");
        await gitAsync(ctx.otherRepo, ["push"]);
        await writeAndCommitAsync(ctx.childOtherRepo, "child-remote.txt", "child remote\n", "child: remote");
        await gitAsync(ctx.childOtherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.workspaceRoot, {});
        expect(res.ok).toBe(true);
        expect(res.data?.updatedRoots).toContain(ctx.localRepo);
        expect((res.data?.roots || []).some((root: any) => root.repoRoot === ctx.childLocalRepo)).toBe(false);
        expect(await readFileAsync(ctx.localRepo, "parent-remote.txt")).toContain("parent remote");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 150_000 },
  );

  it(
    "显式传入 repoRoots 时应纳入多个独立仓，并对 detached root 返回跳过结果",
    async () => {
      const ctx = await createNestedWorkspaceAsync("explicit-multi-root");
      try {
        await gitAsync(ctx.childLocalRepo, ["checkout", "--detach"]);
        await writeAndCommitAsync(ctx.otherRepo, "parent-remote.txt", "parent remote\n", "parent: remote");
        await gitAsync(ctx.otherRepo, ["push"]);
        await writeAndCommitAsync(ctx.childOtherRepo, "child-remote.txt", "child remote\n", "child: remote");
        await gitAsync(ctx.childOtherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.workspaceRoot, {
          repoRoots: [ctx.localRepo, ctx.childLocalRepo],
        });
        expect(res.ok).toBe(true);
        expect((res.data?.roots || []).some((root: any) => root.repoRoot === ctx.childLocalRepo)).toBe(true);
        expect(res.data?.skippedRoots.some((root: any) => root.repoRoot === ctx.childLocalRepo && root.reasonCode === "detached-head")).toBe(true);
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 150_000 },
  );

  it(
    "多仓 flow.pull preserving 应只调用一次全局 saver，并在成功后恢复两仓本地改动",
    async () => {
      const ctx = await createNestedWorkspaceAsync("global-preserving");
      const saveSpy = vi.spyOn(GitChangesSaver.prototype, "trySaveLocalChanges");
      try {
        await fsp.writeFile(path.join(ctx.localRepo, "README.md"), "# parent\nlocal parent\n", "utf8");
        await gitAsync(ctx.localRepo, ["add", "README.md"]);
        await fsp.writeFile(path.join(ctx.childLocalRepo, "child.txt"), "child\nlocal child\n", "utf8");
        await gitAsync(ctx.childLocalRepo, ["add", "child.txt"]);
        await writeAndCommitAsync(ctx.otherRepo, "parent-remote.txt", "parent remote\n", "parent: remote");
        await gitAsync(ctx.otherRepo, ["push"]);
        await writeAndCommitAsync(ctx.childOtherRepo, "child-remote.txt", "child remote\n", "child: remote");
        await gitAsync(ctx.childOtherRepo, ["push"]);

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.workspaceRoot, {
          repoRoots: [ctx.localRepo, ctx.childLocalRepo],
          updateMethod: "merge",
          saveChangesPolicy: "stash",
        });

        expect(res.ok).toBe(true);
        expect(saveSpy).toHaveBeenCalledTimes(1);
        expect(saveSpy).toHaveBeenCalledWith([ctx.localRepo, ctx.childLocalRepo]);
        expect(await readFileAsync(ctx.localRepo, "README.md")).toContain("local parent");
        expect(await readFileAsync(ctx.childLocalRepo, "child.txt")).toContain("local child");
        expect(await readFileAsync(ctx.localRepo, "parent-remote.txt")).toContain("parent remote");
        expect(await readFileAsync(ctx.childLocalRepo, "child-remote.txt")).toContain("child remote");
        expect((await gitAsync(ctx.localRepo, ["diff", "--cached", "--name-only"])).trim()).toBe("README.md");
        expect((await gitAsync(ctx.childLocalRepo, ["diff", "--cached", "--name-only"])).trim()).toBe("child.txt");
        expect((await gitAsync(ctx.localRepo, ["stash", "list"])).trim()).toBe("");
        expect((await gitAsync(ctx.childLocalRepo, ["stash", "list"])).trim()).toBe("");
        expect(res.data?.savedLocalChangesEntries).toHaveLength(2);
        expect((res.data?.roots || []).map((root: any) => root.preservingState?.status)).toEqual(expect.arrayContaining(["restored", "restored"]));
      } finally {
        saveSpy.mockRestore();
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 180_000 },
  );

  it(
    "已保存的多仓默认范围应在 flow.pull 未显式传参时自动注入",
    async () => {
      const ctx = await createNestedWorkspaceAsync("stored-multi-root");
      try {
        await gitAsync(ctx.childLocalRepo, ["checkout", "--detach"]);
        const storePath = path.join(ctx.userDataPath, "git", "update-options.json");
        await fsp.mkdir(path.dirname(storePath), { recursive: true });
        await fsp.writeFile(storePath, JSON.stringify({
          version: 1,
          options: {
            updateMethod: "merge",
            saveChangesPolicy: "shelve",
            scope: {
              syncStrategy: "linked",
              linkedRepoRoots: [ctx.childLocalRepo],
              skippedRepoRoots: [],
              includeNestedRoots: false,
              rootScanMaxDepth: 8,
            },
          },
        }, null, 2), "utf8");

        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.workspaceRoot, {});
        expect(res.ok).toBe(true);
        expect((res.data?.roots || []).some((root: any) => root.repoRoot === ctx.childLocalRepo)).toBe(true);
        expect(res.data?.skippedRoots.some((root: any) => root.repoRoot === ctx.childLocalRepo && root.reasonCode === "detached-head")).toBe(true);
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 150_000 },
  );

  it(
    "多仓中任一显式 root 的远端分支删除后应整体返回未就绪",
    async () => {
      const ctx = await createNestedWorkspaceAsync("multi-root-remote-missing");
      try {
        await gitAsync(ctx.childRemoteRepo, ["update-ref", "-d", "refs/heads/main"]);
        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.workspaceRoot, {
          repoRoots: [ctx.localRepo, ctx.childLocalRepo],
        });
        expect(res.ok).toBe(false);
        const childRoot = (res.data?.roots || []).find((root: any) => root.repoRoot === ctx.childLocalRepo);
        expect(childRoot?.failureCode || childRoot?.skippedReasonCode).toBe("remote-missing");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 150_000 },
  );

  it(
    "远端分支真实存在但本地 tracking ref 缺失时，preview 不应误报 remote-missing",
    async () => {
      const ctx = await createTrackedClonePairAsync("preview-remote-missing");
      try {
        await gitAsync(ctx.localRepo, ["update-ref", "-d", "refs/remotes/origin/main"]);
        const previewRes = await dispatchAsync(ctx.userDataPath, "update.trackedBranchPreview", ctx.localRepo, {});
        expect(previewRes.ok).toBe(true);
        expect((previewRes.data?.issues || []).some((issue: any) => issue.issueCode === "remote-missing")).toBe(false);
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );

  it(
    "全部 detached HEAD 时应直接报告无可更新 root",
    async () => {
      const ctx = await createTrackedClonePairAsync("all-detached");
      try {
        await gitAsync(ctx.localRepo, ["checkout", "--detach"]);
        const res = await dispatchAsync(ctx.userDataPath, "flow.pull", ctx.localRepo, {});
        expect(res.ok).toBe(false);
        const detachedRoot = (res.data?.roots || []).find((root: any) => root.failureCode === "detached-head");
        expect(detachedRoot?.resultCode).toBe("NOT_READY");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 90_000 },
  );

  it(
    "Detached HEAD 不应再进入 tracked branch 修复对话框主路径",
    async () => {
      const ctx = await createTrackedClonePairAsync("detached-repair");
      try {
        await gitAsync(ctx.localRepo, ["checkout", "--detach"]);
        const previewRes = await dispatchAsync(ctx.userDataPath, "update.trackedBranchPreview", ctx.localRepo, {});
        expect(previewRes.ok).toBe(true);
        expect(previewRes.data?.issues || []).toHaveLength(0);
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 90_000 },
  );

  it(
    "Detached HEAD 直接应用 tracked branch 修复时应返回错误",
    async () => {
      const ctx = await createTrackedClonePairAsync("detached-invalid-branch");
      try {
        await gitAsync(ctx.localRepo, ["checkout", "--detach"]);
        const applyRes = await dispatchAsync(ctx.userDataPath, "update.trackedBranchApply", ctx.localRepo, {
          updateMethod: "merge",
          selections: [{
            repoRoot: ctx.localRepo,
            remote: "origin",
            remoteBranch: "main",
            setAsTracked: true,
          }],
        });
        expect(applyRes.ok).toBe(false);
        expect(String(applyRes.error || "")).toContain("Detached HEAD");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 90_000 },
  );

  it(
    "Detached 子模块应由父仓递归更新，而 on-branch 子模块应作为独立 root 更新",
    async () => {
      const detachedCtx = await createSubmoduleWorkspaceAsync("detached");
      const onBranchCtx = await createSubmoduleWorkspaceAsync("on-branch");
      try {
        const detachedNewCommit = await writeAndCommitAsync(detachedCtx.subUpdaterRepo, "lib.txt", "submodule detached update\n", "sub: detached update");
        await gitAsync(detachedCtx.subUpdaterRepo, ["push"]);
        await gitAsync(path.join(detachedCtx.parentOtherRepo, "modules", "lib"), ["fetch", "origin"]);
        await gitAsync(path.join(detachedCtx.parentOtherRepo, "modules", "lib"), ["checkout", detachedNewCommit]);
        await gitAsync(detachedCtx.parentOtherRepo, ["add", "modules/lib"]);
        await gitAsync(detachedCtx.parentOtherRepo, ["commit", "-m", "parent: bump submodule"]);
        await gitAsync(detachedCtx.parentOtherRepo, ["push"]);

        const detachedRes = await dispatchAsync(detachedCtx.userDataPath, "flow.pull", detachedCtx.parentLocalRepo, {});
        expect(detachedRes.ok).toBe(true);
        const detachedRoot = (detachedRes.data?.roots || []).find((root: any) => root.repoRoot.endsWith(path.join("modules", "lib")));
        expect(detachedRoot?.submoduleUpdate?.mode).toBe("detached");
        expect(detachedRoot?.ok).toBe(true);
        expect((await gitAsync(path.join(detachedCtx.parentLocalRepo, "modules", "lib"), ["rev-parse", "HEAD"])).trim()).toBe(detachedNewCommit);

        await gitAsync(path.join(onBranchCtx.parentLocalRepo, "modules", "lib"), ["switch", "main"]);
        const onBranchNewCommit = await writeAndCommitAsync(onBranchCtx.subUpdaterRepo, "lib.txt", "submodule branch update\n", "sub: on-branch update");
        await gitAsync(onBranchCtx.subUpdaterRepo, ["push"]);

        const onBranchRes = await dispatchAsync(onBranchCtx.userDataPath, "flow.pull", onBranchCtx.parentLocalRepo, {});
        expect(onBranchRes.ok).toBe(true);
        const onBranchRoot = (onBranchRes.data?.roots || []).find((root: any) => root.repoRoot.endsWith(path.join("modules", "lib")));
        expect(onBranchRoot?.ok).toBe(true);
        expect((await gitAsync(path.join(onBranchCtx.parentLocalRepo, "modules", "lib"), ["rev-parse", "HEAD"])).trim()).toBe(onBranchNewCommit);
      } finally {
        await cleanupAsync([...detachedCtx.cleanupPaths, ...onBranchCtx.cleanupPaths]);
      }
    },
    { timeout: 240_000 },
  );

  it(
    "push rejected 不应再由主进程黑盒自动更新，而应返回结构化决策流",
    async () => {
      const ctx = await createTrackedClonePairAsync("push-rejected");
      try {
        await writeAndCommitAsync(ctx.otherRepo, "remote.txt", "remote first\n", "remote: first");
        await gitAsync(ctx.otherRepo, ["push"]);
        await writeAndCommitAsync(ctx.localRepo, "local.txt", "local first\n", "local: first");

        const pushRes = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: {
            repoPath: ctx.localRepo,
            updateIfRejected: true,
          },
          userDataPath: ctx.userDataPath,
        });
        expect(pushRes.ok).toBe(false);
        expect(pushRes.data?.pushRejected?.type).toBe("no-fast-forward");
        expect(pushRes.data?.pushRejected?.actions?.map((action: any) => action.kind)).toEqual([
          "update-with-merge",
          "update-with-rebase",
          "fetch-preview",
          "cancel",
        ]);
        const headSubject = (await gitAsync(ctx.localRepo, ["log", "--format=%s", "-1"])).trim();
        expect(headSubject).toBe("local: first");
      } finally {
        await cleanupAsync(ctx.cleanupPaths);
      }
    },
    { timeout: 120_000 },
  );
});
