import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import * as gitExec from "./exec";
import { execGitAsync } from "./exec";
import { dispatchGitFeatureAction } from "./featureService";
import { configureGitFixtureAsync } from "./testUtils/repoConfig";

type RepoFixture = {
  repo: string;
  userDataPath: string;
  cleanup(): Promise<void>;
};

/**
 * 在测试仓库执行 Git 命令，失败时直接抛出断言，减少样板处理。
 */
async function gitAsync(repo: string, argv: string[], timeoutMs: number = 30_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 创建一个带默认用户信息的线性测试仓库。
 */
async function createRepoFixture(prefix: string): Promise<RepoFixture> {
  const repo = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-repo-`));
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-userdata-`));
  await gitAsync(repo, ["init", "-b", "master"]);
  await configureGitFixtureAsync(repo, [
    ["user.name", "CodexFlow"],
    ["user.email", "codexflow@example.com"],
    ["core.autocrlf", "false"],
    ["core.eol", "lf"],
  ], gitAsync);
  await writeFileAsync(repo, "base.txt", "base\n");
  await gitAsync(repo, ["add", "base.txt"]);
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

/**
 * 向测试仓库写入文件内容，必要时自动补齐目录。
 */
async function writeFileAsync(repo: string, relativePath: string, content: string): Promise<void> {
  const absolutePath = path.join(repo, relativePath);
  await fsp.mkdir(path.dirname(absolutePath), { recursive: true });
  await fsp.writeFile(absolutePath, content, "utf8");
}

/**
 * 追加一个简单提交，默认每个提交改不同文件，便于 rebase/reorder 时保持无冲突。
 */
async function appendCommitAsync(repo: string, fileName: string, content: string, message: string): Promise<string> {
  await writeFileAsync(repo, fileName, content);
  await gitAsync(repo, ["add", fileName]);
  await gitAsync(repo, ["commit", "-m", message]);
  return String(await gitAsync(repo, ["rev-parse", "HEAD"])).trim();
}

/**
 * 读取当前仓库的 operationState，复用真实 `status.get` 契约做断言。
 */
async function getOperationStateAsync(userDataPath: string, repo: string): Promise<string> {
  const statusRes = await dispatchGitFeatureAction({
    action: "status.get",
    payload: { repoPath: repo },
    userDataPath,
  });
  expect(statusRes.ok).toBe(true);
  return String(statusRes.data?.operationState || "normal");
}

describe("featureService interactive rebase", () => {
  it.each(["squashCommits", "deleteCommit", "deleteNonTip", "editMessage"])(
    "日志操作 %s 不覆盖与旧提交同名的本地忽略文件",
    async (operation) => {
      const fixture = await createRepoFixture("codexflow-rewrite-ignored");
      try {
        await appendCommitAsync(fixture.repo, "local.txt", "previous tracked file\n", "tracked");
        await fsp.unlink(path.join(fixture.repo, "local.txt"));
        await writeFileAsync(fixture.repo, ".gitignore", "local.txt\n");
        await gitAsync(fixture.repo, ["add", "-A"]);
        await gitAsync(fixture.repo, ["commit", "-m", "remove and ignore"]);
        const earlier = (await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
        const head = await appendCommitAsync(fixture.repo, "other.txt", "new commit\n", "later");
        await writeFileAsync(fixture.repo, "local.txt", "unsaved local file\n");

        const res = await dispatchGitFeatureAction({
          action: "log.action",
          payload: {
            repoPath: fixture.repo,
            action: operation === "deleteNonTip" ? "deleteCommit" : operation,
            hashes: operation === "deleteNonTip" || operation === "editMessage" ? [earlier] : [head, earlier],
            hash: earlier,
            message: "rewritten message",
          },
          userDataPath: fixture.userDataPath,
        });

        expect(await fsp.readFile(path.join(fixture.repo, "local.txt"), "utf8")).toBe("unsaved local file\n");
        expect(res.ok, res.error).toBe(operation === "squashCommits");
        if (operation === "squashCommits") {
          expect((await gitAsync(fixture.repo, ["log", "-1", "--format=%s"])).trim()).toBe("rewritten message");
          expect((await gitAsync(fixture.repo, ["rev-parse", "HEAD^{tree}"])).trim()).toBe((await gitAsync(fixture.repo, ["rev-parse", `${head}^{tree}`])).trim());
        } else {
          expect((await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim()).toBe(head);
        }
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 120_000 },
  );
  it(
    "log.rebasePlan.get 应按 oldest -> newest 返回 first-parent 线性计划",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-plan");
      try {
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        const headHash = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const res = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: firstHash },
          userDataPath: fixture.userDataPath,
        });

        expect(res.ok).toBe(true);
        expect(res.data?.targetHash).toBe(firstHash);
        expect(res.data?.headHash).toBe(headHash);
        expect(res.data?.rootMode).toBe(false);
        expect(res.data?.entries?.map((entry: { hash: string }) => entry.hash)).toEqual([firstHash, headHash]);
        expect(res.data?.warnings).toBeUndefined();
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "开启 updateRefs 时交给 Git 原生编辑器，旧内置变基计划不会覆盖原生指令",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-plan-warning");
      try {
        await gitAsync(fixture.repo, ["config", "rebase.updateRefs", "true"]);
        await gitAsync(fixture.repo, ["config", "rebase.autoSquash", "true"]);
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        const headHash = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "fixup! one");
        await gitAsync(fixture.repo, ["branch", "linked", firstHash]);

        const res = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: firstHash },
          userDataPath: fixture.userDataPath,
        });

        expect(res.ok).toBe(false);
        expect(res.data?.reasonCode).toBe("update-refs");

        const run = await dispatchGitFeatureAction({
          action: "log.rebasePlan.run",
          payload: {
            repoPath: fixture.repo,
            targetHash: firstHash,
            headHash,
            branchRef: "refs/heads/master",
            entries: [{ hash: firstHash, action: "reword", message: "changed" }, { hash: headHash, action: "pick" }],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(run.ok).toBe(false);
        expect(run.data?.reasonCode).toBe("update-refs");
        expect((await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim()).toBe(headHash);
        const native = await dispatchGitFeatureAction({
          action: "log.action",
          payload: { repoPath: fixture.repo, action: "interactiveRebase", hash: firstHash },
          userDataPath: fixture.userDataPath,
        });
        const upstream = (await gitAsync(fixture.repo, ["rev-parse", `${firstHash}^`])).trim();
        expect(native.ok, native.error).toBe(true);
        const command = String(native.data?.terminalInteraction?.startupCmd || "");
        expect(command).toBe(`git rebase -i ${upstream}`);
        await gitAsync(fixture.repo, ["-c", "sequence.editor=true", ...command.split(" ").slice(1)]);
        expect((await gitAsync(fixture.repo, ["log", "-1", "--format=%s"])).trim()).toBe("one");
        expect((await gitAsync(fixture.repo, ["rev-parse", "linked"])).trim()).toBe((await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim());
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it("配置在启动变基前改变时，内置编辑器不会覆盖原生分支更新指令", async () => {
    const fixture = await createRepoFixture("codexflow-rebase-update-refs-race");
    const spawn = gitExec.spawnGitAsync;
    const spy = vi.spyOn(gitExec, "spawnGitAsync").mockImplementation(async (options) => {
      if (options.envPatch?.CODEXFLOW_GIT_REBASE_TODO_FILE)
        await gitAsync(fixture.repo, ["config", "rebase.updateRefs", "true"]);
      return spawn(options);
    });
    try {
      await gitAsync(fixture.repo, ["config", "rebase.updateRefs", "false"]);
      const first = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
      const head = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");
      await gitAsync(fixture.repo, ["branch", "linked", first]);
      const result = await dispatchGitFeatureAction({
        action: "log.rebasePlan.run",
        payload: {
          repoPath: fixture.repo, targetHash: first, headHash: head, branchRef: "refs/heads/master",
          entries: [{ hash: first, action: "reword", message: "changed" }, { hash: head, action: "pick" }],
        },
        userDataPath: fixture.userDataPath,
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain("变基清单包含分支更新指令");
      expect((await gitAsync(fixture.repo, ["rev-parse", "HEAD", "linked"])).trim().split(/\r?\n/)).toEqual([head, first]);
    } finally {
      spy.mockRestore();
      await fixture.cleanup();
    }
  }, 90_000);

  it.each(["true", "rebase-cousins", "no-rebase-cousins"])("保留合并历史配置 %s 时，线性历史也交给原生变基编辑器", async (mode) => {
    const fixture = await createRepoFixture("codexflow-rebase-preserve-merges");
    try {
      await gitAsync(fixture.repo, ["config", "rebase.rebaseMerges", mode]);
      const target = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
      const plan = await dispatchGitFeatureAction({
        action: "log.rebasePlan.get",
        payload: { repoPath: fixture.repo, targetHash: target },
        userDataPath: fixture.userDataPath,
      });
      expect(plan.ok).toBe(false);
      expect(plan.data?.reasonCode).toBe("rebase-merges");
      expect(plan.data?.historyRewriteFeedback).toBeUndefined();
      const native = await dispatchGitFeatureAction({
        action: "log.action",
        payload: { repoPath: fixture.repo, action: "interactiveRebase", hash: target },
        userDataPath: fixture.userDataPath,
      });
      const base = (await gitAsync(fixture.repo, ["rev-parse", `${target}^`])).trim();
      expect(native.ok, native.error).toBe(true);
      expect(native.data?.terminalInteraction?.startupCmd).toBe(`git rebase -i ${base}`);
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);

  it.each(["new-commit", "same-tip-branch", "native-instructions"] as const)("Git 启动时应拒绝已过期的变基计划：%s", async (change) => {
    const fixture = await createRepoFixture("codexflow-rebase-launch-race");
    const spawn = gitExec.spawnGitAsync;
    let lateHead = "";
    const spy = vi.spyOn(gitExec, "spawnGitAsync").mockImplementation(async (options) => {
      if (options.envPatch?.CODEXFLOW_GIT_REBASE_TODO_FILE) {
        if (change === "new-commit")
          lateHead = await appendCommitAsync(fixture.repo, "external.txt", "external\n", "external");
        else if (change === "same-tip-branch")
          await gitAsync(fixture.repo, ["switch", "-c", "review"]);
        else
          await gitAsync(fixture.repo, ["config", "rebase.rebaseMerges", "true"]);
      }
      return spawn(options);
    });
    try {
      const first = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
      const head = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");
      const result = await dispatchGitFeatureAction({
        action: "log.rebasePlan.run",
        payload: {
          repoPath: fixture.repo, targetHash: first, headHash: head, branchRef: "refs/heads/master",
          entries: [{ hash: first, action: "reword", message: "rewritten" }, { hash: head, action: "pick" }],
        },
        userDataPath: fixture.userDataPath,
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain(change === "native-instructions" ? "变基清单与预览不一致" : "分支或提交已变化");
      expect((await gitAsync(fixture.repo, ["rev-parse", "HEAD", "master"])).trim().split(/\r?\n/)).toEqual([lateHead || head, lateHead || head]);
      if (change === "new-commit")
        expect(await fsp.readFile(path.join(fixture.repo, "external.txt"), "utf8")).toBe("external\n");
      if (change === "same-tip-branch")
        expect((await gitAsync(fixture.repo, ["branch", "--show-current"])).trim()).toBe("review");
    } finally {
      spy.mockRestore();
      await fixture.cleanup();
    }
  }, 90_000);

  it(
    "只改旧提交的消息时不自动压缩后续 fixup 提交",
    async () => {
      const fixture = await createRepoFixture("codexflow-edit-message-no-autosquash");
      try {
        await gitAsync(fixture.repo, ["config", "rebase.autoSquash", "true"]);
        const target = await appendCommitAsync(fixture.repo, "target.txt", "target\n", "rename me");
        await appendCommitAsync(fixture.repo, "keep.txt", "keep\n", "keep");
        await appendCommitAsync(fixture.repo, "keep.txt", "fix\n", "fixup! keep");

        const edited = await dispatchGitFeatureAction({
          action: "log.action",
          payload: { repoPath: fixture.repo, action: "editMessage", hash: target, message: "renamed" },
          userDataPath: fixture.userDataPath,
        });
        expect(edited.ok, edited.error).toBe(true);
        const subjects = (await gitAsync(fixture.repo, ["log", "-3", "--reverse", "--format=%s"])).trim().split(/\r?\n/);
        expect(subjects).toEqual(["renamed", "keep", "fixup! keep"]);
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "log.rebasePlan.get 命中 merge commit 时应返回结构化 reason code",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-plan-merge");
      try {
        const defaultBranch = "master";
        await appendCommitAsync(fixture.repo, "main.txt", "main-1\n", "main-1");
        await gitAsync(fixture.repo, ["checkout", "-b", "feature/rebase-merge"]);
        const featureHash = await appendCommitAsync(fixture.repo, "feature.txt", "feature\n", "feature");
        await gitAsync(fixture.repo, ["checkout", defaultBranch]);
        await appendCommitAsync(fixture.repo, "main.txt", "main-2\n", "main-2");
        await gitAsync(fixture.repo, ["merge", "--no-ff", "feature/rebase-merge", "-m", "merge feature"]);
        const mergeHash = String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();

        const res = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: mergeHash },
          userDataPath: fixture.userDataPath,
        });

        expect(res.ok).toBe(false);
        expect(res.data?.reasonCode).toBe("merge-commit");
        expect(res.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "interactive-rebase",
            tone: "danger",
            completed: false,
            reasonCode: "merge-commit",
          }),
        );
        expect(String(res.error || "")).toContain("合并提交");
        expect(featureHash).not.toBe(mergeHash);
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "log.availability 在 merge commit 上仍应保留 interactive rebase 入口，供前端走终端回退",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-availability-merge");
      try {
        await appendCommitAsync(fixture.repo, "main.txt", "main-1\n", "main-1");
        await gitAsync(fixture.repo, ["checkout", "-b", "feature/rebase-availability"]);
        await appendCommitAsync(fixture.repo, "feature.txt", "feature\n", "feature");
        await gitAsync(fixture.repo, ["checkout", "master"]);
        await appendCommitAsync(fixture.repo, "main.txt", "main-2\n", "main-2");
        await gitAsync(fixture.repo, ["merge", "--no-ff", "feature/rebase-availability", "-m", "merge feature"]);
        const mergeHash = String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();

        const availabilityRes = await dispatchGitFeatureAction({
          action: "log.availability",
          payload: {
            repoPath: fixture.repo,
            hashes: [mergeHash],
            selectionCount: 1,
          },
          userDataPath: fixture.userDataPath,
        });

        expect(availabilityRes.ok).toBe(true);
        expect(availabilityRes.data?.actions?.interactiveRebase?.enabled).toBe(true);
        expect(String(availabilityRes.data?.actions?.interactiveRebase?.reason || "")).toBe("");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "log.rebasePlan.run 应兼容缩写命令和自定义注释，支持重排并 reword 历史提交",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-run-reword");
      try {
        await gitAsync(fixture.repo, ["config", "rebase.abbreviateCommands", "true"]);
        await gitAsync(fixture.repo, ["config", "core.commentChar", ";"]);
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const planRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: firstHash },
          userDataPath: fixture.userDataPath,
        });
        expect(planRes.ok).toBe(true);
        const entries = planRes.data?.entries || [];
        expect(entries).toHaveLength(2);

        const runRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.run",
          payload: {
            repoPath: fixture.repo,
            targetHash: planRes.data?.targetHash,
            headHash: planRes.data?.headHash,
            branchRef: planRes.data?.branchRef,
            entries: [
              { hash: entries[1]?.hash, action: "pick" },
              { hash: entries[0]?.hash, action: "reword", message: "one rewritten" },
            ],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(runRes.ok).toBe(true);
        expect(runRes.data?.completed).toBe(true);
        expect(runRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "interactive-rebase",
            tone: "info",
            completed: true,
            shouldRefresh: true,
          }),
        );

        const subjects = String(await gitAsync(fixture.repo, ["log", "--format=%s", "--max-count=2"])).trim().split(/\r?\n/);
        expect(subjects).toEqual(["one rewritten", "two"]);
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "log.rebasePlan.run 应支持 squash 并写入自定义最终消息",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-run-squash");
      try {
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const planRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: firstHash },
          userDataPath: fixture.userDataPath,
        });
        expect(planRes.ok).toBe(true);
        const entries = planRes.data?.entries || [];

        const runRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.run",
          payload: {
            repoPath: fixture.repo,
            targetHash: planRes.data?.targetHash,
            headHash: planRes.data?.headHash,
            branchRef: planRes.data?.branchRef,
            entries: [
              { hash: entries[0]?.hash, action: "pick" },
              { hash: entries[1]?.hash, action: "squash", message: "combined history" },
            ],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(runRes.ok).toBe(true);
        expect(runRes.data?.completed).toBe(true);

        const subjects = String(await gitAsync(fixture.repo, ["log", "--format=%s", "--max-count=2"])).trim().split(/\r?\n/);
        expect(subjects[0]).toBe("combined history");
        expect(subjects[1]).toBe("base");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "log.rebasePlan.run 遇到 edit 时应保持仓库停留在 rebasing 状态",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-run-edit");
      try {
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const planRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: firstHash },
          userDataPath: fixture.userDataPath,
        });
        expect(planRes.ok).toBe(true);
        const entries = planRes.data?.entries || [];

        const runRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.run",
          payload: {
            repoPath: fixture.repo,
            targetHash: planRes.data?.targetHash,
            headHash: planRes.data?.headHash,
            branchRef: planRes.data?.branchRef,
            entries: [
              { hash: entries[0]?.hash, action: "edit" },
              { hash: entries[1]?.hash, action: "pick" },
            ],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(runRes.ok).toBe(true);
        expect(runRes.data?.operationState).toBe("rebasing");
        expect(runRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "interactive-rebase",
            tone: "warn",
            completed: false,
            operationState: "rebasing",
          }),
        );
        expect(await getOperationStateAsync(fixture.userDataPath, fixture.repo)).toBe("rebasing");

        const abortRes = await dispatchGitFeatureAction({
          action: "operation.abort",
          payload: { repoPath: fixture.repo },
          userDataPath: fixture.userDataPath,
        });
        expect(abortRes.ok).toBe(true);
        expect(await getOperationStateAsync(fixture.userDataPath, fixture.repo)).toBe("normal");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "log.rebasePlan.run 过期 headHash 应返回 unexpected-hash 反馈",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-run-unexpected");
      try {
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const planRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: firstHash },
          userDataPath: fixture.userDataPath,
        });
        expect(planRes.ok).toBe(true);

        const runRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.run",
          payload: {
            repoPath: fixture.repo,
            targetHash: planRes.data?.targetHash,
            headHash: "deadbeef",
            branchRef: planRes.data?.branchRef,
            entries: planRes.data?.entries?.map((entry: { hash: string }) => ({ hash: entry.hash, action: "pick" })),
          },
          userDataPath: fixture.userDataPath,
        });

        expect(runRes.ok).toBe(false);
        expect(runRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "interactive-rebase",
            reasonCode: "unexpected-hash",
            completed: false,
          }),
        );
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it("切换到提交号相同的另一分支后，不执行旧分支的变基计划", async () => {
    const fixture = await createRepoFixture("codexflow-rebase-branch-change");
    try {
      const target = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
      const head = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");
      const plan = await dispatchGitFeatureAction({
        action: "log.rebasePlan.get", payload: { repoPath: fixture.repo, targetHash: target }, userDataPath: fixture.userDataPath,
      });
      expect(plan.data?.branchRef).toBe("refs/heads/master");
      await gitAsync(fixture.repo, ["switch", "-c", "review"]);
      const result = await dispatchGitFeatureAction({
        action: "log.rebasePlan.run",
        payload: {
          repoPath: fixture.repo, targetHash: target, headHash: head, branchRef: plan.data?.branchRef,
          entries: [{ hash: target, action: "reword", message: "rewritten" }, { hash: head, action: "pick" }],
        },
        userDataPath: fixture.userDataPath,
      });
      expect(result.ok).toBe(false);
      expect(result.error).toContain("当前分支已变化");
      expect((await gitAsync(fixture.repo, ["rev-parse", "refs/heads/master", "refs/heads/review"])).trim().split(/\r?\n/)).toEqual([head, head]);
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);

  it(
    "log.rebasePlan.run 缺失计划条目应返回 unresolved-hash 反馈",
    async () => {
      const fixture = await createRepoFixture("codexflow-rebase-run-unresolved");
      try {
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const planRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.get",
          payload: { repoPath: fixture.repo, targetHash: firstHash },
          userDataPath: fixture.userDataPath,
        });
        expect(planRes.ok).toBe(true);

        const runRes = await dispatchGitFeatureAction({
          action: "log.rebasePlan.run",
          payload: {
            repoPath: fixture.repo,
            targetHash: planRes.data?.targetHash,
            headHash: planRes.data?.headHash,
            branchRef: planRes.data?.branchRef,
            entries: [{ hash: planRes.data?.entries?.[0]?.hash, action: "pick" }],
          },
          userDataPath: fixture.userDataPath,
        });

        expect(runRes.ok).toBe(false);
        expect(runRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "interactive-rebase",
            reasonCode: "unresolved-hash",
            completed: false,
          }),
        );
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "log.action editMessage 与 deleteCommit 应返回统一 historyRewriteFeedback",
    async () => {
      const fixture = await createRepoFixture("codexflow-log-history-feedback");
      try {
        const firstHash = await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        const headHash = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const editRes = await dispatchGitFeatureAction({
          action: "log.action",
          payload: {
            repoPath: fixture.repo,
            action: "editMessage",
            hash: firstHash,
            message: "one rewritten from log action",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(editRes.ok).toBe(true);
        expect(editRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "edit-message",
            tone: "info",
            shouldRefresh: true,
            completed: true,
          }),
        );
        const rewrittenSubjects = String(await gitAsync(fixture.repo, ["log", "--format=%s", "--reverse"])).trim().split(/\r?\n/);
        expect(rewrittenSubjects).toContain("one rewritten from log action");
        expect(rewrittenSubjects).not.toContain("one");

        const rewrittenHeadHash = String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
        const deleteRes = await dispatchGitFeatureAction({
          action: "log.action",
          payload: {
            repoPath: fixture.repo,
            action: "deleteCommit",
            hash: rewrittenHeadHash,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(deleteRes.ok).toBe(true);
        expect(deleteRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "delete-commit",
            tone: "info",
            title: "已删除 1 个提交",
            message: "已改写当前分支历史并移除目标提交",
            detailLines: ["“two”"],
            undo: expect.objectContaining({
              label: "撤销",
              payload: expect.objectContaining({
                kind: "delete-commit",
                repoRoot: expect.stringContaining("codexflow-log-history-feedback-repo-"),
                oldHead: rewrittenHeadHash,
              }),
            }),
            shouldRefresh: true,
            completed: true,
          }),
        );
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 120_000 },
  );

  it(
    "log.action deleteCommit 在有本地改动时应自动保存恢复，并支持撤销删除提交",
    async () => {
      const fixture = await createRepoFixture("codexflow-delete-commit-undo");
      try {
        await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        const headHash = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");
        await writeFileAsync(fixture.repo, ".claude/skills/demo/SKILL.md", "demo\n");

        const deleteRes = await dispatchGitFeatureAction({
          action: "log.action",
          payload: {
            repoPath: fixture.repo,
            action: "deleteCommit",
            hash: headHash,
            saveChangesPolicy: "shelve",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(deleteRes.ok).toBe(true);
        expect(String(await gitAsync(fixture.repo, ["ls-files", "--others", "--exclude-standard"]))).toContain(".claude/skills/demo/SKILL.md");
        expect(String(await gitAsync(fixture.repo, ["stash", "list"])).trim()).toBe("");

        const undoPayload = deleteRes.data?.historyRewriteFeedback?.undo?.payload;
        expect(undoPayload).toEqual(expect.objectContaining({
          kind: "delete-commit",
          oldHead: headHash,
        }));

        const undoRes = await dispatchGitFeatureAction({
          action: "log.action",
          payload: {
            repoPath: fixture.repo,
            action: "deleteCommitUndo",
            oldHead: undoPayload.oldHead,
            newHead: undoPayload.newHead,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(undoRes.ok).toBe(true);
        expect(undoRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "delete-commit",
            title: "已撤销删除提交",
            tone: "info",
            shouldRefresh: true,
            completed: true,
          }),
        );
        expect(String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim()).toBe(headHash);
        expect(String(await fsp.readFile(path.join(fixture.repo, ".claude/skills/demo/SKILL.md"), "utf8"))).toBe("demo\n");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 120_000 },
  );

  it(
    "log.action deleteCommitUndo 在 HEAD 已变化时应拒绝撤销",
    async () => {
      const fixture = await createRepoFixture("codexflow-delete-commit-head-moved");
      try {
        await appendCommitAsync(fixture.repo, "one.txt", "one\n", "one");
        const headHash = await appendCommitAsync(fixture.repo, "two.txt", "two\n", "two");

        const deleteRes = await dispatchGitFeatureAction({
          action: "log.action",
          payload: {
            repoPath: fixture.repo,
            action: "deleteCommit",
            hash: headHash,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(deleteRes.ok).toBe(true);

        const undoPayload = deleteRes.data?.historyRewriteFeedback?.undo?.payload;
        expect(undoPayload?.newHead).toBeTruthy();

        await appendCommitAsync(fixture.repo, "after-delete.txt", "after\n", "after delete");

        const undoRes = await dispatchGitFeatureAction({
          action: "log.action",
          payload: {
            repoPath: fixture.repo,
            action: "deleteCommitUndo",
            oldHead: undoPayload.oldHead,
            newHead: undoPayload.newHead,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(undoRes.ok).toBe(false);
        expect(undoRes.data?.historyRewriteFeedback).toEqual(
          expect.objectContaining({
            action: "delete-commit",
            reasonCode: "head-moved",
            completed: false,
          }),
        );
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 120_000 },
  );
});
