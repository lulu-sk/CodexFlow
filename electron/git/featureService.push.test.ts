import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { promises as fsp } from "node:fs";
import { describe, expect, it } from "vitest";
import { execGitAsync } from "./exec";
import { dispatchGitFeatureAction } from "./featureService";
import { buildGitCapabilityState } from "./git-capabilities";

/**
 * 在指定仓库执行 Git 命令，失败时直接抛出带 stderr 的断言，便于定位用例问题。
 */
async function gitAsync(repo: string, argv: string[], timeoutMs: number = 20_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 初始化 bare 远端与两个工作副本，供 push reject 变体测试复用。
 */
async function initPushRejectReposAsync(prefix: string, objectFormat?: "sha256"): Promise<{
  repo: string;
  peerRepo: string;
  remoteRoot: string;
  userDataPath: string;
  defaultBranch: string;
}> {
  const repo = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-feature-push-${prefix}-`));
  const remoteRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-feature-push-remote-${prefix}-`));
  const peerRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-feature-push-peer-${prefix}-`));
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-feature-push-userdata-${prefix}-`));
  const remoteRepo = path.join(remoteRoot, "origin.git");
  const objectFormatArgs = objectFormat ? [`--object-format=${objectFormat}`] : [];
  await gitAsync(remoteRoot, ["init", ...objectFormatArgs, "--bare", remoteRepo]);

  await gitAsync(repo, ["init", ...objectFormatArgs]);
  await gitAsync(repo, ["config", "user.name", "CodexFlow"]);
  await gitAsync(repo, ["config", "user.email", "codexflow@example.com"]);
  await gitAsync(repo, ["config", "core.autocrlf", "false"]);
  await gitAsync(repo, ["config", "core.eol", "lf"]);
  await fsp.writeFile(path.join(repo, "README.md"), "# demo\n", "utf8");
  await gitAsync(repo, ["add", "README.md"]);
  await gitAsync(repo, ["commit", "-m", "init"]);
  const defaultBranch = String(await gitAsync(repo, ["branch", "--show-current"])).trim() || "main";
  await gitAsync(repo, ["remote", "add", "origin", remoteRepo]);
  await gitAsync(repo, ["push", "-u", "origin", defaultBranch]);

  const peerRepo = path.join(peerRoot, "peer");
  await gitAsync(peerRoot, ["clone", remoteRepo, peerRepo]);
  await gitAsync(peerRepo, ["config", "user.name", "CodexFlow Peer"]);
  await gitAsync(peerRepo, ["config", "user.email", "codexflow-peer@example.com"]);

  return {
    repo,
    peerRepo,
    remoteRoot,
    userDataPath,
    defaultBranch,
  };
}

/**
 * 初始化会拒收当前分支 push 的非 bare 远端，稳定触发 remote rejected 场景。
 */
async function initRefusingRemoteAsync(prefix: string): Promise<{
  repo: string;
  remoteRoot: string;
  userDataPath: string;
  defaultBranch: string;
}> {
  const remoteRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-feature-push-refuse-remote-${prefix}-`));
  const repoRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-feature-push-refuse-local-${prefix}-`));
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-feature-push-refuse-userdata-${prefix}-`));
  const remoteRepo = path.join(remoteRoot, "origin");
  await fsp.mkdir(remoteRepo, { recursive: true });
  await gitAsync(remoteRepo, ["init"]);
  await gitAsync(remoteRepo, ["config", "user.name", "CodexFlow Remote"]);
  await gitAsync(remoteRepo, ["config", "user.email", "codexflow-remote@example.com"]);
  await gitAsync(remoteRepo, ["config", "receive.denyCurrentBranch", "refuse"]);
  await fsp.writeFile(path.join(remoteRepo, "README.md"), "# remote\n", "utf8");
  await gitAsync(remoteRepo, ["add", "README.md"]);
  await gitAsync(remoteRepo, ["commit", "-m", "init"]);
  const defaultBranch = String(await gitAsync(remoteRepo, ["branch", "--show-current"])).trim() || "main";

  const repo = path.join(repoRoot, "repo");
  await gitAsync(repoRoot, ["clone", remoteRepo, repo]);
  await gitAsync(repo, ["config", "user.name", "CodexFlow"]);
  await gitAsync(repo, ["config", "user.email", "codexflow@example.com"]);

  return {
    repo,
    remoteRoot,
    userDataPath,
    defaultBranch,
  };
}

describe("featureService push target resolution", () => {
  it("推送预览一次读取多个提交的文件，保留重命名、空提交和原始文件名", async () => {
    const ctx = await initPushRejectReposAsync("preview-batch");
    try {
      await fsp.writeFile(path.join(ctx.repo, " a.txt"), "original\n", "utf8");
      await gitAsync(ctx.repo, ["add", "--", " a.txt"]);
      await gitAsync(ctx.repo, ["commit", "-m", "add spaced file"]);
      await gitAsync(ctx.repo, ["mv", "--", " a.txt", "a.txt"]);
      await gitAsync(ctx.repo, ["commit", "-m", "rename spaced file"]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "empty"]);
      const request = { userDataPath: ctx.userDataPath, payload: { repoPath: ctx.repo } };
      const preview = await dispatchGitFeatureAction({ action: "push.preview", ...request });
      expect(preview.ok, preview.error).toBe(true);
      expect(preview.data?.commits.map((commit: { files: unknown }) => commit.files)).toEqual([
        [],
        [{ status: "R100", path: "a.txt", oldPath: " a.txt" }],
        [{ status: "A", path: " a.txt" }],
      ]);
      expect(new Set(preview.data?.files.map((file: { path: string }) => file.path))).toEqual(new Set(["a.txt", " a.txt"]));
      const consoleResult = await dispatchGitFeatureAction({ action: "console.get", ...request });
      const fileReads = consoleResult.data?.items.filter((entry: { command: string }) => entry.command.includes("diff-tree"));
      expect(fileReads).toHaveLength(1);
      expect(fileReads[0].command).toContain("--stdin");
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  });

  it("SHA-256 推送只接受完整提交号，不能把 40 位前缀当成完整提交号", async () => {
    const ctx = await initPushRejectReposAsync("sha256-full-oid", "sha256");
    const remoteRepo = path.join(ctx.remoteRoot, "origin.git");
    const remoteRef = `refs/heads/${ctx.defaultBranch}`;
    try {
      const original = (await gitAsync(remoteRepo, ["rev-parse", remoteRef])).trim();
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "local update"]);
      const head = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      expect(head).toHaveLength(64);
      const common = { userDataPath: ctx.userDataPath };
      const payload = { repoPath: ctx.repo, targetHash: head.slice(0, 40) };
      for (const action of ["push.preview", "push.execute"]) {
        const rejected = await dispatchGitFeatureAction({ ...common, action, payload });
        expect(rejected.ok).toBe(false);
        expect(rejected.error).toContain("完整的提交哈希");
      }
      expect((await gitAsync(remoteRepo, ["rev-parse", remoteRef])).trim()).toBe(original);
      const full = { ...payload, targetHash: head };
      const preview = await dispatchGitFeatureAction({ ...common, action: "push.preview", payload: full });
      expect(preview.data).toMatchObject({ canPush: true, targetHash: head });
      const result = await dispatchGitFeatureAction({ ...common, action: "push.execute", payload: full });
      expect(result.ok, result.error).toBe(true);
      expect((await gitAsync(remoteRepo, ["rev-parse", remoteRef])).trim()).toBe(head);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("远端分支和标签同名时，删除与强推只能操作分支", async () => {
    const ctx = await initPushRejectReposAsync("remote-ref-kind");
    const remoteRepo = path.join(ctx.remoteRoot, "origin.git");
    try {
      const original = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      await gitAsync(ctx.repo, ["branch", "release"]);
      await gitAsync(ctx.repo, ["tag", "release"]);
      await gitAsync(ctx.repo, ["push", "origin", "refs/heads/release", "refs/tags/release"]);
      await gitAsync(remoteRepo, ["update-ref", "-d", "refs/heads/release"]);

      await dispatchGitFeatureAction({
        action: "branch.action",
        payload: { repoPath: ctx.repo, action: "deleteRemote", name: "origin/release" },
        userDataPath: ctx.userDataPath,
      });
      expect(await gitAsync(ctx.repo, ["ls-remote", "--heads", "origin", "refs/heads/release"])).toBe("");
      expect((await gitAsync(remoteRepo, ["rev-parse", "refs/tags/release"])).trim()).toBe(original);

      await gitAsync(ctx.repo, ["switch", "release"]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "branch change"]);
      const head = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      const pushed = await dispatchGitFeatureAction({
        action: "push.execute",
        payload: { repoPath: ctx.repo },
        userDataPath: ctx.userDataPath,
      });
      expect(pushed.ok, pushed.error).toBe(true);
      expect((await gitAsync(remoteRepo, ["rev-parse", "refs/heads/release"])).trim()).toBe(head);
      expect((await gitAsync(remoteRepo, ["rev-parse", "refs/tags/release"])).trim()).toBe(original);

      await gitAsync(ctx.repo, ["commit", "--amend", "--allow-empty", "-m", "rewrite release"]);
      await gitAsync(ctx.repo, ["tag", "-f", "release"]);
      const preview = await dispatchGitFeatureAction({
        action: "push.preview",
        payload: { repoPath: ctx.repo },
        userDataPath: ctx.userDataPath,
      });
      const pushedTags = await dispatchGitFeatureAction({
        action: "push.execute",
        payload: { repoPath: ctx.repo, expectedTarget: preview.data?.expectedTarget, forceWithLease: true, pushTags: true },
        userDataPath: ctx.userDataPath,
      });
      expect(pushedTags.ok).toBe(false);
      expect((await gitAsync(remoteRepo, ["rev-parse", "refs/tags/release"])).trim()).toBe(original);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("从单独推送地址读取远端提交，获取后才允许确认分叉目标", async () => {
    const ctx = await initPushRejectReposAsync("split-push-url");
    const fetchRepo = path.join(ctx.remoteRoot, "origin.git");
    const pushRepo = path.join(ctx.remoteRoot, "publish.git");
    try {
      const branch = "publish-topic";
      await gitAsync(ctx.remoteRoot, ["clone", "--bare", fetchRepo, pushRepo]);
      await gitAsync(ctx.peerRepo, ["switch", "-c", branch]);
      await gitAsync(ctx.peerRepo, ["commit", "--allow-empty", "-m", "publish update"]);
      await gitAsync(ctx.peerRepo, ["push", pushRepo, branch]);
      const remoteTip = (await gitAsync(ctx.peerRepo, ["rev-parse", "HEAD"])).trim();

      await gitAsync(ctx.repo, ["switch", "-c", branch]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "local update"]);
      const localTip = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      await gitAsync(ctx.repo, ["remote", "set-url", "--push", "origin", pushRepo]);
      await gitAsync(ctx.repo, ["fetch", "origin", `refs/heads/${ctx.defaultBranch}`]);
      const previousFetchHead = (await gitAsync(ctx.repo, ["rev-parse", "FETCH_HEAD"])).trim();
      expect(previousFetchHead).not.toBe(remoteTip);
      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ action: "push.preview", payload, userDataPath: ctx.userDataPath });
      expect(preview.data).toMatchObject({
        remoteState: "needs-fetch",
        expectedTarget: { remoteTip },
        canPush: false,
        canForcePush: false,
      });
      const fetch = await dispatchGitFeatureAction({
        action: "push.fetchTarget",
        payload: { ...payload, expectedTarget: preview.data?.expectedTarget },
        userDataPath: ctx.userDataPath,
      });
      expect(fetch.ok, fetch.error).toBe(true);
      expect((await gitAsync(ctx.repo, ["rev-parse", "FETCH_HEAD"])).trim()).toBe(previousFetchHead);
      const confirmed = await dispatchGitFeatureAction({ action: "push.preview", payload, userDataPath: ctx.userDataPath });
      const forceSupported = buildGitCapabilityState(await gitAsync(ctx.repo, ["version"])).pushUrlOverrideSupported !== false;
      expect(confirmed.data).toMatchObject({ remoteState: "diverged", remoteCommitCount: 1, canPush: false, canForcePush: forceSupported });
      for (const targetHash of ["+HEAD", `+${localTip}`]) {
        const invalid = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: { ...payload, targetHash },
          userDataPath: ctx.userDataPath,
        });
        expect(invalid.ok).toBe(false);
        expect(invalid.error).toContain("完整的提交哈希");
      }
      expect((await gitAsync(pushRepo, ["rev-parse", `refs/heads/${branch}`])).trim()).toBe(remoteTip);
      const pushed = await dispatchGitFeatureAction({
        action: "push.execute",
        payload: { ...payload, expectedTarget: confirmed.data?.expectedTarget, forceWithLease: true },
        userDataPath: ctx.userDataPath,
      });
      if (!forceSupported) {
        expect(pushed.ok).toBe(false);
        expect(pushed.error).toContain("Git 版本为 2.46");
        expect((await gitAsync(pushRepo, ["rev-parse", `refs/heads/${branch}`])).trim()).toBe(remoteTip);
        return;
      }
      expect(pushed.ok, pushed.error).toBe(true);
      expect(pushed.data?.upstreamSet).toBe(false);
      expect((await gitAsync(ctx.repo, ["for-each-ref", "--format=%(upstream:short)", `refs/heads/${branch}`])).trim()).toBe("");
      expect((await gitAsync(pushRepo, ["rev-parse", `refs/heads/${branch}`])).trim()).toBe(localTip);
      expect(await gitAsync(ctx.repo, ["ls-remote", "--heads", fetchRepo, `refs/heads/${branch}`])).toBe("");
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it.each([true, false])("确认后临时改写 pushurl 不会推错仓库（强推：%s）", async (forceWithLease) => {
    const ctx = await initPushRejectReposAsync("pin-push-url");
    const approved = path.join(ctx.remoteRoot, "origin.git");
    const other = path.join(ctx.remoteRoot, "other.git");
    const ref = "refs/heads/rewrite-topic";
    try {
      await gitAsync(ctx.repo, ["switch", "-c", "rewrite-topic"]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "original"]);
      await gitAsync(ctx.repo, ["push", "origin", ref]);
      const remoteTip = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      await gitAsync(ctx.remoteRoot, ["clone", "--bare", approved, other]);
      await gitAsync(ctx.repo, ["config", "remote.origin.pushurl", approved]);
      await gitAsync(ctx.repo, ["config", `url.${other}.pushInsteadOf`, approved]);
      await gitAsync(ctx.repo, ["commit", ...(forceWithLease ? ["--amend"] : []), "--allow-empty", "-m", "replacement"]);
      const localTip = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      await gitAsync(ctx.repo, ["config", "core.hooksPath", ".git/hooks"]);
      await fsp.writeFile(path.join(ctx.repo, ".git", "hooks", "pre-push"),
        "#!/bin/sh\nprintf '%s\\n' \"$1\" > .git/pinned-push-remote\n", { encoding: "utf8", mode: 0o755 });

      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ action: "push.preview", payload, userDataPath: ctx.userDataPath });
      const forceSupported = buildGitCapabilityState(await gitAsync(ctx.repo, ["version"])).pushUrlOverrideSupported !== false;
      expect(preview.data).toMatchObject({ canForcePush: forceSupported, expectedTarget: { remoteTip, sourceTip: localTip } });
      expect(preview.data?.canPush).toBe(!forceWithLease);

      const pushed = await dispatchGitFeatureAction({
        action: "push.execute",
        payload: { ...payload, expectedTarget: preview.data?.expectedTarget, forceWithLease },
        userDataPath: ctx.userDataPath,
        requestId: 1,
        /** 在最终校验与 Git 子进程启动之间更换本地推送配置。 */
        emitProgress: ({ message }) => {
          if (message.startsWith("正在推送到 "))
            execFileSync("git", ["-C", ctx.repo, "config", "--replace-all", "remote.origin.pushurl", other], { timeout: 10_000 });
        },
      });
      expect((await gitAsync(other, ["rev-parse", ref])).trim()).toBe(remoteTip);
      if (!forceSupported) {
        expect(pushed.ok).toBe(false);
        expect(pushed.error).toContain(forceWithLease ? "Git 版本为 2.46" : "推送目标已变化");
        expect((await gitAsync(approved, ["rev-parse", ref])).trim()).toBe(remoteTip);
        return;
      }
      expect(pushed.ok, pushed.error).toBe(true);
      expect((await gitAsync(ctx.repo, ["remote", "get-url", "--push", "origin"])).trim()).toBe(other);
      expect((await gitAsync(approved, ["rev-parse", ref])).trim()).toBe(localTip);
      expect((await fsp.readFile(path.join(ctx.repo, ".git", "pinned-push-remote"), "utf8")).trim()).toBe("origin");
      if (!forceWithLease)
        expect((await gitAsync(ctx.repo, ["for-each-ref", "--format=%(upstream:short)", ref])).trim()).toBe("origin/rewrite-topic");
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it.each(["同名远端", "地址再次重写"])("推送地址另作解析时不从其他仓库确认强推：%s", async (ambiguity) => {
    const ctx = await initPushRejectReposAsync("ambiguous-push-url");
    try {
      const branch = "publish-topic";
      await gitAsync(ctx.repo, ["switch", "-c", branch]);
      await gitAsync(ctx.repo, ["init", "--bare", "actual.git"]);
      await gitAsync(ctx.repo, ["init", "--bare", "other.git"]);
      await gitAsync(ctx.repo, ["push", "./actual.git", branch]);
      await gitAsync(ctx.repo, ["push", "./other.git", branch]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "local change"]);

      if (ambiguity === "同名远端") {
        await gitAsync(ctx.repo, ["config", "remote.origin.pushurl", "actual.git"]);
        await gitAsync(ctx.repo, ["remote", "add", "actual.git", "./other.git"]);
      } else {
        await gitAsync(ctx.repo, ["config", "remote.origin.pushurl", "deferred:actual.git"]);
        await gitAsync(ctx.repo, ["config", "url../.insteadOf", "deferred:"]);
        await gitAsync(ctx.repo, ["config", "url../other.git.insteadOf", "./actual.git"]);
      }

      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ action: "push.preview", payload, userDataPath: ctx.userDataPath });
      expect(preview.ok, preview.error).toBe(true);
      expect(preview.data).toMatchObject({ remoteState: "unknown", canPush: true, canFetchTarget: false, canForcePush: false });
      const fetch = await dispatchGitFeatureAction({
        action: "push.fetchTarget",
        payload: { ...payload, expectedTarget: preview.data?.expectedTarget },
        userDataPath: ctx.userDataPath,
      });
      expect(fetch.ok).toBe(false);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("普通推送固定多个已确认地址，不发送到启动前换入的地址", async () => {
    const ctx = await initPushRejectReposAsync("pin-multiple-push-urls");
    const first = path.join(ctx.remoteRoot, "origin.git");
    const second = path.join(ctx.remoteRoot, "second.git");
    const unapproved = path.join(ctx.remoteRoot, "unapproved.git");
    const ref = `refs/heads/${ctx.defaultBranch}`;
    try {
      const base = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      await gitAsync(ctx.remoteRoot, ["clone", "--bare", first, second]);
      await gitAsync(ctx.remoteRoot, ["clone", "--bare", first, unapproved]);
      await gitAsync(ctx.repo, ["config", "--add", "remote.origin.pushurl", first]);
      await gitAsync(ctx.repo, ["config", "--add", "remote.origin.pushurl", second]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "publish to two destinations"]);
      const tip = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ action: "push.preview", payload, userDataPath: ctx.userDataPath });
      expect(preview.data?.canPush).toBe(true);
      const result = await dispatchGitFeatureAction({
        action: "push.execute",
        payload: { ...payload, expectedTarget: preview.data?.expectedTarget },
        userDataPath: ctx.userDataPath,
        requestId: 87_024,
        emitProgress: ({ message }) => {
          if (message.startsWith("正在推送到 "))
            execFileSync("git", ["-C", ctx.repo, "config", "--replace-all", "remote.origin.pushurl", unapproved], { timeout: 10_000 });
        },
      });
      const pinned = buildGitCapabilityState(await gitAsync(ctx.repo, ["version"])).pushUrlOverrideSupported === true;
      expect(result.ok, result.error).toBe(pinned);
      for (const destination of [first, second])
        expect((await gitAsync(destination, ["rev-parse", ref])).trim()).toBe(pinned ? tip : base);
      expect((await gitAsync(unapproved, ["rev-parse", ref])).trim()).toBe(base);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("应用保护的目标分支不接受强推，即使传入了匹配的远端快照", async () => {
    const ctx = await initPushRejectReposAsync("protected-branch");
    try {
      await gitAsync(ctx.repo, ["switch", "-c", "protected-target"]);
      await gitAsync(ctx.repo, ["push", "-u", "origin", "protected-target"]);
      await dispatchGitFeatureAction({
        action: "commit.preferences.set",
        payload: { repoPath: ctx.repo, commitAndPush: { protectedBranchPatterns: ["protected-target"] } },
        userDataPath: ctx.userDataPath,
      });
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "local change"]);
      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ action: "push.preview", payload, userDataPath: ctx.userDataPath });
      expect(preview.data).toMatchObject({ protectedTarget: true, canPush: true, canForcePush: false });
      const pushed = await dispatchGitFeatureAction({
        action: "push.execute",
        payload: { ...payload, expectedTarget: preview.data?.expectedTarget, forceWithLease: true },
        userDataPath: ctx.userDataPath,
      });
      expect(pushed.ok).toBe(false);
      expect(pushed.error).toContain("保护分支");
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("删除分支后应从分支提交恢复，不能指向同名标签", async () => {
    const ctx = await initPushRejectReposAsync("deleted-branch-tip");
    try {
      await gitAsync(ctx.repo, ["tag", "release"]);
      await gitAsync(ctx.repo, ["switch", "-c", "release"]);
      await fsp.writeFile(path.join(ctx.repo, "release.txt"), "unmerged\n", "utf8");
      await gitAsync(ctx.repo, ["add", "release.txt"]);
      await gitAsync(ctx.repo, ["commit", "-m", "unmerged release change"]);
      const originalTip = (await gitAsync(ctx.repo, ["rev-parse", "refs/heads/release"])).trim();
      await gitAsync(ctx.repo, ["switch", ctx.defaultBranch]);

      const snapshot = await dispatchGitFeatureAction({
        action: "branch.popup",
        payload: { repoPath: ctx.repo },
        userDataPath: ctx.userDataPath,
      });
      expect(snapshot.ok, snapshot.error).toBe(true);
      expect(snapshot.data?.repositories[0]?.groups?.local).toContainEqual(expect.objectContaining({ name: "release", hash: originalTip }));

      const deleted = await dispatchGitFeatureAction({
        action: "branch.action",
        payload: { repoPath: ctx.repo, action: "delete", name: "release" },
        userDataPath: ctx.userDataPath,
      });
      expect(deleted.ok, deleted.error).toBe(true);
      expect(deleted.data).toMatchObject({ deletedTipHash: originalTip, forcedAfterNotFullyMerged: true });

      const restored = await dispatchGitFeatureAction({
        action: "branch.action",
        payload: { repoPath: ctx.repo, action: "new", name: "release", startPoint: deleted.data?.deletedTipHash },
        userDataPath: ctx.userDataPath,
      });
      expect(restored.ok, restored.error).toBe(true);
      expect((await gitAsync(ctx.repo, ["rev-parse", "refs/heads/release"])).trim()).toBe(originalTip);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("签出并变基应改动选中的本地分支，不能把远端名前缀当成远端分支", async () => {
    const ctx = await initPushRejectReposAsync("checkout-local-ref");
    try {
      await gitAsync(ctx.repo, ["branch", "topic"]);
      await gitAsync(ctx.repo, ["switch", "-c", "origin/topic"]);
      await fsp.writeFile(path.join(ctx.repo, "topic.txt"), "local branch\n", "utf8");
      await gitAsync(ctx.repo, ["add", "topic.txt"]);
      await gitAsync(ctx.repo, ["commit", "-m", "selected branch change"]);
      await gitAsync(ctx.repo, ["switch", ctx.defaultBranch]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "base change"]);
      const unrelatedTip = (await gitAsync(ctx.repo, ["rev-parse", "refs/heads/topic"])).trim();

      const rebased = await dispatchGitFeatureAction({
        action: "branch.action",
        payload: { repoPath: ctx.repo, action: "checkoutRebaseToBranch", name: "origin/topic", onto: ctx.defaultBranch },
        userDataPath: ctx.userDataPath,
      });
      expect(rebased.ok, rebased.error).toBe(true);
      expect((await gitAsync(ctx.repo, ["symbolic-ref", "HEAD"])).trim()).toBe("refs/heads/origin/topic");
      expect((await gitAsync(ctx.repo, ["rev-parse", "refs/heads/topic"])).trim()).toBe(unrelatedTip);
      await gitAsync(ctx.repo, ["merge-base", "--is-ancestor", `refs/heads/${ctx.defaultBranch}`, "refs/heads/origin/topic"]);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("确认推送后实际远端变化时，不应写入任何远端仓库", async () => {
    const ctx = await initPushRejectReposAsync("confirmed-target");
    const publishRepo = path.join(ctx.remoteRoot, "publish.git");
    try {
      await gitAsync(ctx.remoteRoot, ["init", "--bare", publishRepo]);
      await gitAsync(ctx.repo, ["remote", "add", "publish", publishRepo]);
      await gitAsync(ctx.repo, ["config", `branch.${ctx.defaultBranch}.pushRemote`, "publish"]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "branch change"]);
      const preview = await dispatchGitFeatureAction({
        action: "push.preview",
        payload: { repoPath: ctx.repo },
        userDataPath: ctx.userDataPath,
      });
      expect(preview.data?.upstream).toBe(`origin/${ctx.defaultBranch}`);
      expect(preview.data?.pushRef).toBe(`${ctx.defaultBranch} → publish/${ctx.defaultBranch}`);
      expect(preview.data?.expectedTarget).toMatchObject({ remote: "publish" });

      await gitAsync(ctx.repo, ["config", `branch.${ctx.defaultBranch}.pushRemote`, "origin"]);
      const pushed = await dispatchGitFeatureAction({
        action: "push.execute",
        payload: { repoPath: ctx.repo, expectedTarget: preview.data?.expectedTarget },
        userDataPath: ctx.userDataPath,
      });
      expect(pushed.ok).toBe(false);
      expect(pushed.error).toContain("请重新打开推送预览");
      const head = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      expect(await gitAsync(ctx.repo, ["ls-remote", "--heads", "origin"])).not.toContain(head);
      expect(await gitAsync(ctx.repo, ["ls-remote", "--heads", "publish"])).toBe("");
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("本地标签与远端跟踪引用同名时，推送预览仍应列出全部待推送提交", async () => {
    const ctx = await initPushRejectReposAsync("push-preview-ref-kind");
    try {
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "first outgoing commit"]);
      await gitAsync(ctx.repo, ["tag", `origin/${ctx.defaultBranch}`]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "second outgoing commit"]);

      const preview = await dispatchGitFeatureAction({
        action: "push.preview",
        payload: { repoPath: ctx.repo },
        userDataPath: ctx.userDataPath,
      });
      expect(preview.ok, preview.error).toBe(true);
      expect(preview.data?.commits?.map((commit: { subject: string }) => commit.subject)).toEqual([
        "second outgoing commit",
        "first outgoing commit",
      ]);

      const sharedName = `origin/${ctx.defaultBranch}`;
      await gitAsync(ctx.repo, ["branch", sharedName, `refs/remotes/${sharedName}`]);
      const log = await dispatchGitFeatureAction({
        action: "log.get", payload: { repoPath: ctx.repo, limit: 20 }, userDataPath: ctx.userDataPath,
      });
      expect(log.ok, log.error).toBe(true);
      expect(log.data?.items?.some((item: { fullDecorations?: string }) =>
        item.fullDecorations?.includes(`refs/heads/${sharedName}`) && item.fullDecorations?.includes(`refs/remotes/${sharedName}`),
      )).toBe(true);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it.each(["refs/remotes/origin", "refs/codexflow/tracking"])("将远端分支映射到 %s 下的别名时，推送仍更新真实分支", async (namespace) => {
    const ctx = await initPushRejectReposAsync("aliased-tracking");
    try {
      const alias = `alias-${ctx.defaultBranch}`;
      const target = `refs/heads/${ctx.defaultBranch}`;
      const tracking = `${namespace}/${alias}`;
      await gitAsync(ctx.repo, ["config", "--replace-all", "remote.origin.fetch", `+${target}:${tracking}`]);
      await gitAsync(ctx.repo, ["update-ref", "-d", `refs/remotes/origin/${ctx.defaultBranch}`]);
      await gitAsync(ctx.repo, ["fetch", "origin"]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "outgoing commit"]);
      const head = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      const common = { userDataPath: ctx.userDataPath };
      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ ...common, action: "push.preview", payload });
      expect(preview.ok, preview.error).toBe(true);
      expect(preview.data).toMatchObject({ canPush: true, remoteBranch: ctx.defaultBranch, commitCount: 1 });
      const pushed = await dispatchGitFeatureAction({ ...common, action: "push.execute", payload: { ...payload, expectedTarget: preview.data?.expectedTarget } });
      expect(pushed.ok, pushed.error).toBe(true);
      expect(pushed.data?.upstreamSet).toBe(false);
      const heads = await gitAsync(ctx.repo, ["ls-remote", "--heads", "origin"]);
      expect(heads).toContain(`${head}\t${target}`);
      expect(heads).not.toContain(`refs/heads/${alias}`);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("普通推送预览后新增提交时，拒绝发布未确认的提交", async () => {
    const ctx = await initPushRejectReposAsync("stale-normal-source");
    try {
      const target = `refs/heads/${ctx.defaultBranch}`;
      const original = await gitAsync(ctx.repo, ["ls-remote", "--heads", "origin", target]);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "previewed commit"]);
      const common = { userDataPath: ctx.userDataPath };
      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ ...common, action: "push.preview", payload });
      expect(preview.data?.canPush).toBe(true);
      await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "unreviewed commit"]);
      const pushed = await dispatchGitFeatureAction({ ...common, action: "push.execute", payload: { ...payload, expectedTarget: preview.data?.expectedTarget } });
      expect(pushed.ok).toBe(false);
      expect(pushed.error).toContain("推送源已变化");
      expect(await gitAsync(ctx.repo, ["ls-remote", "--heads", "origin", target])).toBe(original);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it("目标分支不存在时，即使没有新增提交也可以推送并设置上游", async () => {
    const ctx = await initPushRejectReposAsync("new-branch-existing-commit");
    try {
      const branch = `${ctx.defaultBranch}-new-topic`;
      const target = `refs/heads/${branch}`;
      await gitAsync(ctx.repo, ["switch", "-c", branch]);
      const head = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
      const common = { userDataPath: ctx.userDataPath };
      const payload = { repoPath: ctx.repo };
      const preview = await dispatchGitFeatureAction({ ...common, action: "push.preview", payload });
      expect(preview.data).toMatchObject({ canPush: true, commitCount: 0, expectedTarget: { remoteTip: "" } });
      const pushed = await dispatchGitFeatureAction({ ...common, action: "push.execute", payload: { ...payload, expectedTarget: preview.data?.expectedTarget } });
      expect(pushed.ok, pushed.error).toBe(true);
      expect(pushed.data?.upstreamSet).toBe(true);
      expect((await gitAsync(ctx.repo, ["ls-remote", "--heads", "origin", target])).trim()).toBe(`${head}\t${target}`);
      expect((await gitAsync(ctx.repo, ["rev-parse", "--symbolic-full-name", "@{upstream}"])).trim()).toBe(`refs/remotes/origin/${branch}`);
    } finally {
      await Promise.all([ctx.repo, ctx.remoteRoot, path.dirname(ctx.peerRepo), ctx.userDataPath]
        .map((target) => fsp.rm(target, { recursive: true, force: true }).catch(() => {})));
    }
  }, 90_000);

  it(
    "本地上游分支名包含斜杠时，推送仍应落到真实远端仓库",
    async () => {
      const root = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-push-"));
      const remoteRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-push-remote-"));
      const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-push-userdata-"));
      try {
        const remoteRepo = path.join(remoteRoot, "origin.git");
        await gitAsync(remoteRoot, ["init", "--bare", remoteRepo]);

        await gitAsync(root, ["init"]);
        await gitAsync(root, ["config", "user.name", "CodexFlow"]);
        await gitAsync(root, ["config", "user.email", "codexflow@example.com"]);
        await gitAsync(root, ["config", "core.autocrlf", "false"]);
        await gitAsync(root, ["config", "core.eol", "lf"]);

        await fsp.writeFile(path.join(root, "README.md"), "# demo\n", "utf8");
        await gitAsync(root, ["add", "README.md"]);
        await gitAsync(root, ["commit", "-m", "init"]);
        const defaultBranch = String(await gitAsync(root, ["branch", "--show-current"])).trim() || "main";
        await gitAsync(root, ["remote", "add", "origin", remoteRepo]);
        await gitAsync(root, ["push", "-u", "origin", defaultBranch]);

        await gitAsync(root, ["checkout", "-b", "feat/base"]);
        await fsp.writeFile(path.join(root, "base.txt"), "base\n", "utf8");
        await gitAsync(root, ["add", "base.txt"]);
        await gitAsync(root, ["commit", "-m", "base"]);

        await gitAsync(root, ["checkout", "-b", "fix/local-upstream"]);
        await gitAsync(root, ["branch", "--set-upstream-to", "feat/base"]);
        await fsp.writeFile(path.join(root, "topic.txt"), "topic\n", "utf8");
        await gitAsync(root, ["add", "topic.txt"]);
        await gitAsync(root, ["commit", "-m", "topic"]);

        const preview = await dispatchGitFeatureAction({
          action: "push.preview",
          payload: { repoPath: root },
          userDataPath,
        });
        expect(preview.ok).toBe(true);
        expect(preview.data?.remote).toBe("origin");
        expect(preview.data?.remoteBranch).toBe("fix/local-upstream");
        expect(preview.data?.canPush).toBe(true);
        expect(preview.data?.upstream).toBeUndefined();

        const push = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: { repoPath: root },
          userDataPath,
        });
        expect(push.ok).toBe(true);

        const upstreamRef = (await gitAsync(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])).trim();
        expect(upstreamRef).toBe("origin/fix/local-upstream");
        const remoteBranchHash = (await gitAsync(root, ["ls-remote", "--heads", "origin", "fix/local-upstream"])).trim();
        expect(remoteBranchHash).not.toBe("");
      } finally {
        try { await fsp.rm(root, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(remoteRoot, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(userDataPath, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 90_000 },
  );

  it(
    "新建远端分支的推送预览应仅包含该远端尚未拥有的提交",
    async () => {
      const root = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-preview-"));
      const remoteRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-preview-remote-"));
      const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-preview-userdata-"));
      try {
        const remoteRepo = path.join(remoteRoot, "origin.git");
        await gitAsync(remoteRoot, ["init", "--bare", remoteRepo]);

        await gitAsync(root, ["init"]);
        await gitAsync(root, ["config", "user.name", "CodexFlow"]);
        await gitAsync(root, ["config", "user.email", "codexflow@example.com"]);
        await gitAsync(root, ["config", "core.autocrlf", "false"]);
        await gitAsync(root, ["config", "core.eol", "lf"]);

        await fsp.writeFile(path.join(root, "README.md"), "# demo\n", "utf8");
        await gitAsync(root, ["add", "README.md"]);
        await gitAsync(root, ["commit", "-m", "init"]);
        const defaultBranch = String(await gitAsync(root, ["branch", "--show-current"])).trim() || "main";
        await gitAsync(root, ["remote", "add", "origin", remoteRepo]);
        await gitAsync(root, ["push", "-u", "origin", defaultBranch]);

        await gitAsync(root, ["checkout", "-b", "feat/preview-only-one"]);
        await fsp.writeFile(path.join(root, "feature.txt"), "feature\n", "utf8");
        await gitAsync(root, ["add", "feature.txt"]);
        await gitAsync(root, ["commit", "-m", "feature preview"]);

        const preview = await dispatchGitFeatureAction({
          action: "push.preview",
          payload: { repoPath: root },
          userDataPath,
        });
        expect(preview.ok).toBe(true);
        expect(preview.data?.remote).toBe("origin");
        expect(preview.data?.remoteBranch).toBe("feat/preview-only-one");
        expect(preview.data?.commitCount).toBe(1);
        expect(preview.data?.commits?.map((one: { subject: string }) => one.subject)).toEqual(["feature preview"]);
        expect(preview.data?.commits?.[0]?.files).toEqual([
          expect.objectContaining({
            path: "feature.txt",
            status: "A",
          }),
        ]);
        expect(preview.data?.files).toEqual([
          expect.objectContaining({
            path: "feature.txt",
            status: "A",
          }),
        ]);
      } finally {
        try { await fsp.rm(root, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(remoteRoot, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(userDataPath, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 90_000 },
  );

  it(
    "推送预览应保留重命名文件的旧路径信息",
    async () => {
      const root = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-preview-rename-"));
      const remoteRoot = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-preview-rename-remote-"));
      const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-feature-preview-rename-userdata-"));
      try {
        const remoteRepo = path.join(remoteRoot, "origin.git");
        await gitAsync(remoteRoot, ["init", "--bare", remoteRepo]);

        await gitAsync(root, ["init"]);
        await gitAsync(root, ["config", "user.name", "CodexFlow"]);
        await gitAsync(root, ["config", "user.email", "codexflow@example.com"]);
        await gitAsync(root, ["config", "core.autocrlf", "false"]);
        await gitAsync(root, ["config", "core.eol", "lf"]);

        await fsp.writeFile(path.join(root, "README.md"), "# demo\n", "utf8");
        await gitAsync(root, ["add", "README.md"]);
        await gitAsync(root, ["commit", "-m", "init"]);
        const defaultBranch = String(await gitAsync(root, ["branch", "--show-current"])).trim() || "main";
        await gitAsync(root, ["remote", "add", "origin", remoteRepo]);
        await gitAsync(root, ["push", "-u", "origin", defaultBranch]);

        await gitAsync(root, ["checkout", "-b", "feat/preview-rename"]);
        await fsp.mkdir(path.join(root, "docs"), { recursive: true });
        await gitAsync(root, ["mv", "README.md", "docs/README.md"]);
        await gitAsync(root, ["commit", "-m", "rename readme"]);

        const preview = await dispatchGitFeatureAction({
          action: "push.preview",
          payload: { repoPath: root },
          userDataPath,
        });
        expect(preview.ok).toBe(true);
        expect(preview.data?.commitCount).toBe(1);
        expect(preview.data?.commits?.[0]?.files?.[0]?.path).toBe("docs/README.md");
        expect(preview.data?.commits?.[0]?.files?.[0]?.oldPath).toBe("README.md");
        expect(String(preview.data?.commits?.[0]?.files?.[0]?.status || "")).toMatch(/^R/);
        expect(preview.data?.files?.[0]?.path).toBe("docs/README.md");
        expect(preview.data?.files?.[0]?.oldPath).toBe("README.md");
        expect(String(preview.data?.files?.[0]?.status || "")).toMatch(/^R/);
      } finally {
        try { await fsp.rm(root, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(remoteRoot, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(userDataPath, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 90_000 },
  );

  it(
    "push reject 为 no-fast-forward 时应返回结构化更新决策",
    async () => {
      const ctx = await initPushRejectReposAsync("reject-no-ff");
      try {
        await fsp.writeFile(path.join(ctx.peerRepo, "README.md"), "# demo\npeer\n", "utf8");
        await gitAsync(ctx.peerRepo, ["add", "README.md"]);
        await gitAsync(ctx.peerRepo, ["commit", "-m", "peer change"]);
        await gitAsync(ctx.peerRepo, ["push", "origin", ctx.defaultBranch]);

        await fsp.writeFile(path.join(ctx.repo, "README.md"), "# demo\nlocal\n", "utf8");
        await gitAsync(ctx.repo, ["add", "README.md"]);
        await gitAsync(ctx.repo, ["commit", "-m", "local change"]);

        const push = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: { repoPath: ctx.repo, updateIfRejected: true },
          userDataPath: ctx.userDataPath,
        });

        expect(push.ok).toBe(false);
        expect(push.data?.pushRejected).toEqual(expect.objectContaining({
          type: "no-fast-forward",
          branch: ctx.defaultBranch,
          remote: "origin",
          remoteBranch: ctx.defaultBranch,
        }));
        expect(push.data?.pushRejected?.actions?.map((item: { kind: string }) => item.kind)).toEqual([
          "update-with-merge",
          "update-with-rebase",
          "fetch-preview",
          "cancel",
        ]);

        await gitAsync(ctx.repo, ["fetch", "origin"]);
        const targetHash = (await gitAsync(ctx.repo, ["rev-parse", "HEAD"])).trim();
        const payload = { repoPath: ctx.repo, targetHash };
        const preview = await dispatchGitFeatureAction({ action: "push.preview", payload, userDataPath: ctx.userDataPath });
        expect(preview.data).toMatchObject({ remoteState: "diverged", canPush: false });
        const fixedPush = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: { ...payload, expectedTarget: preview.data?.expectedTarget, reviewRemote: true },
          userDataPath: ctx.userDataPath,
        });
        expect(fixedPush.ok).toBe(false);
        expect(fixedPush.data?.pushRejected?.actions?.map((item: { kind: string }) => item.kind)).toEqual(["fetch-preview", "cancel"]);
      } finally {
        try { await fsp.rm(ctx.repo, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(ctx.remoteRoot, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(path.dirname(ctx.peerRepo), { recursive: true, force: true }); } catch {}
        try { await fsp.rm(ctx.userDataPath, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 90_000 },
  );

  it(
    "预览后远端再次推进且跟踪引用已刷新，仍拒绝用旧确认值强推",
    async () => {
      const ctx = await initPushRejectReposAsync("reject-stale-info");
      try {
        const branch = "rewrite-topic";
        await gitAsync(ctx.repo, ["switch", "-c", branch]);
        await gitAsync(ctx.repo, ["push", "-u", "origin", branch]);
        await gitAsync(ctx.peerRepo, ["fetch", "origin"]);
        await gitAsync(ctx.peerRepo, ["switch", "--track", `origin/${branch}`]);
        await gitAsync(ctx.repo, ["commit", "--allow-empty", "-m", "local rewrite"]);
        const preview = await dispatchGitFeatureAction({
          action: "push.preview",
          payload: { repoPath: ctx.repo },
          userDataPath: ctx.userDataPath,
        });
        expect(preview.data?.expectedTarget?.remoteTip).toBe((await gitAsync(ctx.peerRepo, ["rev-parse", "HEAD"])).trim());

        await fsp.writeFile(path.join(ctx.peerRepo, "README.md"), "# demo\npeer\n", "utf8");
        await gitAsync(ctx.peerRepo, ["add", "README.md"]);
        await gitAsync(ctx.peerRepo, ["commit", "-m", "peer change"]);
        await gitAsync(ctx.peerRepo, ["push", "origin", branch]);
        await gitAsync(ctx.repo, ["fetch", "origin"]);

        const push = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: { repoPath: ctx.repo, expectedTarget: preview.data?.expectedTarget, forceWithLease: true },
          userDataPath: ctx.userDataPath,
        });

        expect(push.ok).toBe(false);
        if (buildGitCapabilityState(await gitAsync(ctx.repo, ["version"])).pushUrlOverrideSupported === false) {
          expect(push.error).toContain("Git 版本为 2.46");
          return;
        }
        expect(push.data?.pushRejected).toEqual(expect.objectContaining({
          type: "stale-info",
          branch,
          remote: "origin",
          remoteBranch: branch,
        }));
        expect(push.data?.pushRejected?.actions?.map((item: { kind: string }) => item.kind)).toEqual([
          "fetch-preview",
          "cancel",
        ]);
        const unleasedPush = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: { repoPath: ctx.repo, forcePush: true },
          userDataPath: ctx.userDataPath,
        });
        expect(unleasedPush.ok).toBe(false);
        expect((await gitAsync(path.join(ctx.remoteRoot, "origin.git"), ["rev-parse", `refs/heads/${branch}`])).trim())
          .toBe((await gitAsync(ctx.peerRepo, ["rev-parse", "HEAD"])).trim());
      } finally {
        try { await fsp.rm(ctx.repo, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(ctx.remoteRoot, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(path.dirname(ctx.peerRepo), { recursive: true, force: true }); } catch {}
        try { await fsp.rm(ctx.userDataPath, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 90_000 },
  );

  it(
    "远端策略拒绝推送时应返回 rejected-other 结构化结果",
    async () => {
      const ctx = await initRefusingRemoteAsync("reject-other");
      try {
        await fsp.writeFile(path.join(ctx.repo, "README.md"), "# remote\nlocal\n", "utf8");
        await gitAsync(ctx.repo, ["add", "README.md"]);
        await gitAsync(ctx.repo, ["commit", "-m", "local change"]);

        const push = await dispatchGitFeatureAction({
          action: "push.execute",
          payload: { repoPath: ctx.repo },
          userDataPath: ctx.userDataPath,
        });

        expect(push.ok).toBe(false);
        expect(push.data?.pushRejected).toEqual(expect.objectContaining({
          type: "rejected-other",
          branch: ctx.defaultBranch,
          remote: "origin",
          remoteBranch: ctx.defaultBranch,
        }));
        expect(push.data?.pushRejected?.actions?.map((item: { kind: string }) => item.kind)).toEqual(["cancel"]);
      } finally {
        try { await fsp.rm(path.dirname(ctx.repo), { recursive: true, force: true }); } catch {}
        try { await fsp.rm(ctx.remoteRoot, { recursive: true, force: true }); } catch {}
        try { await fsp.rm(ctx.userDataPath, { recursive: true, force: true }); } catch {}
      }
    },
    { timeout: 90_000 },
  );
});
