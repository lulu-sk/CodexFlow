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
 * 在测试仓库内执行 Git 命令；失败时直接抛出断言，便于聚焦 stage 动作语义本身。
 */
async function gitAsync(repo: string, argv: string[], timeoutMs: number = 20_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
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
 * 创建带基础提交的临时仓库，供 stage 动作与 diff 集成测试隔离使用。
 */
async function createRepoFixture(prefix: string, objectFormat?: "sha1" | "sha256"): Promise<RepoFixture> {
  const repo = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-repo-`));
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-userdata-`));
  await gitAsync(repo, ["init", "-b", "master", ...(objectFormat ? [`--object-format=${objectFormat}`] : [])]);
  await configureGitFixtureAsync(repo, [
    ["user.name", "CodexFlow"],
    ["user.email", "codexflow@example.com"],
  ], gitAsync);
  await writeFileAsync(repo, "tracked.txt", "base\n");
  await writeFileAsync(repo, "keep.txt", "keep\n");
  await gitAsync(repo, ["add", "tracked.txt", "keep.txt"]);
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
 * 读取 `git status --porcelain` 输出，便于断言 stage/stash 后的工作区形态。
 */
async function readStatusAsync(repo: string): Promise<string> {
  return (await gitAsync(repo, ["status", "--porcelain"])).replace(/\r\n/g, "\n");
}

describe("featureService stage actions", () => {
  it("Git 版本探测超时或返回无法识别的内容后，下次会重试", async () => {
    const fixture = await createRepoFixture("codexflow-git-version-retry");
    let attempts = 0;
    const exec = gitExec.execGitAsync;
    const spy = vi.spyOn(gitExec, "execGitAsync").mockImplementation(async (options) => {
      if (options.argv.at(-1) === "version") {
        attempts += 1;
        if (attempts === 1) return { ok: false, stdout: "", stderr: "", error: "timeout", exitCode: -1 };
        if (attempts === 2) return { ok: true, stdout: "starting Git", stderr: "", exitCode: 0 };
      }
      return exec(options);
    });
    try {
      for (const supported of [false, false, true, true]) {
        const status = await dispatchGitFeatureAction({
          action: "status.get", payload: { repoPath: fixture.repo }, userDataPath: fixture.userDataPath,
        });
        expect(status.ok, status.error).toBe(true);
        expect(status.data?.stashPushPathspecSupported).toBe(supported);
      }
      expect(attempts).toBe(3);
    } finally {
      spy.mockRestore();
      await fixture.cleanup();
    }
  }, 90_000);

  it("超长路径列表能逐字暂存、取消暂存、移动变更列表并生成单条储藏", async () => {
    const fixture = await createRepoFixture("codexflow-many-paths");
    try {
      const files = Array.from({ length: 375 }, (_, index) => `cases/${index}-${"a".repeat(100)} [文件].txt`);
      const other = files[0].replace("[文件]", "文");
      await writeFileAsync(fixture.repo, other, "base\n");
      await gitAsync(fixture.repo, ["add", "--", other]);
      await gitAsync(fixture.repo, ["commit", "-m", "outside selection"]);
      await writeFileAsync(fixture.repo, other, "local\n");
      await Promise.all(files.map((file) => writeFileAsync(fixture.repo, file, "content\n")));
      const base = { payload: { repoPath: fixture.repo, files }, userDataPath: fixture.userDataPath };
      const stage = await dispatchGitFeatureAction({ ...base, action: "changes.stage" });
      expect(stage.ok, stage.error).toBe(true);
      const staged = await gitAsync(fixture.repo, ["diff", "--cached", "--name-only", "-z"]);
      expect(new Set(staged.split("\0").filter(Boolean))).toEqual(new Set(files));

      const unstage = await dispatchGitFeatureAction({ ...base, action: "changes.unstage" });
      expect(unstage.ok, unstage.error).toBe(true);
      expect(await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).toBe("");
      const list = await dispatchGitFeatureAction({
        ...base, action: "changelist.create", payload: { repoPath: fixture.repo, name: "files" },
      });
      expect(list.ok, list.error).toBe(true);
      const move = await dispatchGitFeatureAction({
        ...base, action: "changelist.moveFiles", payload: {
          repoPath: fixture.repo, paths: files, targetListId: list.data.id,
          entries: files.map((file) => ({ path: file, untracked: true })),
        },
      });
      expect(move.ok, move.error).toBe(true);
      expect(move.data.addedToVcsCount).toBe(files.length);
      const stash = await dispatchGitFeatureAction({ ...base, action: "stash.create" });
      expect(stash.ok, stash.error).toBe(true);
      expect((await gitAsync(fixture.repo, ["stash", "list", "--format=%gd"])).trim()).toBe("stash@{0}");
      const saved = await gitAsync(fixture.repo, ["diff", "--name-only", "-z", "HEAD", "stash@{0}"]);
      expect(new Set(saved.split("\0").filter(Boolean))).toEqual(new Set(files));
      expect(await gitAsync(fixture.repo, ["diff", "--name-only", "-z"])).toBe(other + "\0");
      expect(await gitAsync(fixture.repo, ["ls-files", "--others", "--exclude-standard", "-z"])).toBe("");
      expect(await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).toBe("");
    } finally {
      await fixture.cleanup();
    }
  }, { timeout: 90_000 });

  it("状态、暂存和恢复均区分仅前导空格不同的文件名", async () => {
    const fixture = await createRepoFixture("codexflow-space-filename");
    try {
      await gitAsync(fixture.repo, ["config", "core.autocrlf", "false"]);
      await gitAsync(fixture.repo, ["config", "core.eol", "lf"]);
      const spaced = " a.txt";
      const plain = "a.txt";
      await writeFileAsync(fixture.repo, spaced, "spaced base\n");
      await writeFileAsync(fixture.repo, plain, "plain base\n");
      await gitAsync(fixture.repo, ["add", "--", spaced, plain]);
      await gitAsync(fixture.repo, ["commit", "-m", "two distinct files"]);
      const hash = (await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
      const base = { repoPath: fixture.repo };
      const request = { userDataPath: fixture.userDataPath };
      const details = await dispatchGitFeatureAction({ ...request, action: "log.details", payload: { ...base, hashes: [hash] } });
      expect(details.ok, details.error).toBe(true);
      expect(details.data?.detail?.files.map((file: { path: string }) => file.path)).toEqual([spaced, plain]);

      await writeFileAsync(fixture.repo, spaced, "spaced edit\n");
      await writeFileAsync(fixture.repo, plain, "plain edit\n");
      const status = await dispatchGitFeatureAction({ ...request, action: "status.get", payload: base });
      expect(status.ok, status.error).toBe(true);
      expect(new Set(status.data?.entries.map((entry: { path: string }) => entry.path))).toEqual(new Set([spaced, plain]));
      const diff = await dispatchGitFeatureAction({ ...request, action: "diff.get", payload: { ...base, path: spaced, mode: "working" } });
      expect(diff, diff.error).toMatchObject({ ok: true, data: { leftText: "spaced base\n", rightText: "spaced edit\n" } });

      const payload = { ...base, files: [spaced], revision: hash };
      const staged = await dispatchGitFeatureAction({ ...request, action: "changes.stage", payload });
      expect(staged.ok, staged.error).toBe(true);
      expect(await gitAsync(fixture.repo, ["diff", "--cached", "--name-only", "-z"])).toBe(`${spaced}\0`);
      const unstaged = await dispatchGitFeatureAction({ ...request, action: "changes.unstage", payload });
      expect(unstaged.ok, unstaged.error).toBe(true);

      const restore = { ...request, action: "changes.restoreFromRevision" };
      const confirm = await dispatchGitFeatureAction({ ...restore, payload });
      expect(confirm.data?.operationProblem?.files).toEqual([spaced]);
      const restored = await dispatchGitFeatureAction({ ...restore, payload: { ...payload, overwriteModified: true } });
      expect(restored.ok, restored.error).toBe(true);
      expect(await fsp.readFile(path.join(fixture.repo, spaced), "utf8")).toBe("spaced base\n");
      expect(await fsp.readFile(path.join(fixture.repo, plain), "utf8")).toBe("plain edit\n");
    } finally {
      await fixture.cleanup();
    }
  }, 45_000);

  it("列出并删除带空格的忽略文件时保留另一个同名文件", async () => {
    const fixture = await createRepoFixture("codexflow-delete-space-filename");
    try {
      const spaced = " a.txt";
      const plain = "a.txt";
      await writeFileAsync(fixture.repo, ".gitignore", "*.txt\n");
      await writeFileAsync(fixture.repo, spaced, "spaced\n");
      await writeFileAsync(fixture.repo, plain, "plain\n");
      const base = { repoPath: fixture.repo };
      const request = { userDataPath: fixture.userDataPath };
      const ignored = await dispatchGitFeatureAction({ ...request, action: "status.getIgnored", payload: base });
      expect(ignored.ok, ignored.error).toBe(true);
      expect(new Set(ignored.data?.entries.map((entry: { path: string }) => entry.path))).toEqual(new Set([spaced, plain]));

      const remove = { ...request, action: "changes.delete" };
      const files = [plain, spaced];
      const invalid = await dispatchGitFeatureAction({ ...remove, payload: { ...base, files, deleteTargets: [spaced, "../not-selected.txt"] } });
      expect(invalid.ok).toBe(false);
      expect(await fsp.readFile(path.join(fixture.repo, spaced), "utf8")).toBe("spaced\n");

      const removed = await dispatchGitFeatureAction({ ...remove, payload: { ...base, files, deleteTargets: [spaced] } });
      expect(removed.ok, removed.error).toBe(true);
      await expect(fsp.stat(path.join(fixture.repo, spaced))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fsp.readFile(path.join(fixture.repo, plain), "utf8")).toBe("plain\n");
    } finally {
      await fixture.cleanup();
    }
  }, 45_000);

  it("删除前会核对所有父目录，不跟随目录链接但可以直接移除链接本身", async () => {
    const fixture = await createRepoFixture("codexflow-delete-linked-dir");
    const outside = await fsp.mkdtemp(path.join(os.tmpdir(), "codexflow-delete-target-"));
    try {
      const safe = "direct/selected/victim.txt";
      await writeFileAsync(fixture.repo, safe, "keep selected\n");
      await writeFileAsync(outside, "victim.txt", "keep outside\n");
      const alias = path.join(fixture.repo, "alias");
      await fsp.symlink(outside, alias, process.platform === "win32" ? "junction" : "dir");
      const request = { userDataPath: fixture.userDataPath, action: "changes.delete" };
      const base = { repoPath: fixture.repo };
      const rejected = await dispatchGitFeatureAction({ ...request, payload: { ...base, files: [safe, "alias/victim.txt"] } });
      expect(rejected.ok).toBe(false);
      expect(await fsp.readFile(path.join(fixture.repo, safe), "utf8")).toBe("keep selected\n");
      expect(await fsp.readFile(path.join(outside, "victim.txt"), "utf8")).toBe("keep outside\n");

      const removed = await dispatchGitFeatureAction({ ...request, payload: { ...base, files: ["alias"] } });
      expect(removed.ok, removed.error).toBe(true);
      await expect(fsp.lstat(alias)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await fsp.readFile(path.join(outside, "victim.txt"), "utf8")).toBe("keep outside\n");
    } finally {
      await fixture.cleanup();
      await fsp.rm(outside, { recursive: true, force: true });
    }
  }, 45_000);

  it("从修订批量获取长路径时，一次核对并确认所有会覆盖的本地改动", async () => {
    const fixture = await createRepoFixture("codexflow-restore-many-paths");
    try {
      await gitAsync(fixture.repo, ["config", "core.autocrlf", "false"]);
      await gitAsync(fixture.repo, ["config", "core.eol", "lf"]);
      const files = Array.from({ length: 375 }, (_, index) => `cases/${index}-${"a".repeat(100)} [文件].txt`);
      const modified = [files[0]!, files.at(-1)!];
      await Promise.all(files.map((file) => writeFileAsync(fixture.repo, file, "older\n")));
      await gitAsync(fixture.repo, ["add", "--", "cases"]);
      await gitAsync(fixture.repo, ["commit", "-m", "older version"]);
      const revision = (await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
      await Promise.all(files.map((file) => writeFileAsync(fixture.repo, file, "newer\n")));
      await gitAsync(fixture.repo, ["commit", "-am", "newer version"]);
      await Promise.all([...modified, "keep.txt"].map((file) => writeFileAsync(fixture.repo, file, "local change\n")));

      const action = "changes.restoreFromRevision";
      const payload = { repoPath: fixture.repo, files, revision };
      const blocked = await dispatchGitFeatureAction({ action, payload, userDataPath: fixture.userDataPath });
      expect(blocked.ok).toBe(false);
      expect(blocked.data?.operationProblem, blocked.error).toBeDefined();
      expect(new Set(blocked.data?.operationProblem?.files)).toEqual(new Set(modified));
      expect(await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).toBe("");
      expect(await fsp.readFile(path.join(fixture.repo, modified[0]!), "utf8")).toBe("local change\n");

      const restored = await dispatchGitFeatureAction({
        action, payload: { ...payload, overwriteModified: true }, userDataPath: fixture.userDataPath,
      });
      expect(restored.ok, restored.error).toBe(true);
      const staged = await gitAsync(fixture.repo, ["diff", "--cached", "--name-only", "-z"]);
      expect(new Set(staged.split("\0").filter(Boolean))).toEqual(new Set(files));
      expect(await fsp.readFile(path.join(fixture.repo, modified[1]!), "utf8")).toBe("older\n");
      expect(await fsp.readFile(path.join(fixture.repo, "keep.txt"), "utf8")).toBe("local change\n");
    } finally {
      await fixture.cleanup();
    }
  }, { timeout: 90_000 });

  it("从修订获取先验证版本，拒绝无效输入并正常接受标签和相对修订", async () => {
    const fixture = await createRepoFixture("codexflow-restore-revision");
    try {
      await gitAsync(fixture.repo, ["config", "core.autocrlf", "false"]);
      await gitAsync(fixture.repo, ["config", "core.eol", "lf"]);
      await gitAsync(fixture.repo, ["tag", "restore-base"]);
      await writeFileAsync(fixture.repo, "tracked.txt", "new tracked\n");
      await writeFileAsync(fixture.repo, "keep.txt", "new keep\n");
      await gitAsync(fixture.repo, ["commit", "-am", "newer versions"]);
      await writeFileAsync(fixture.repo, "tracked.txt", "unsaved change\n");

      const request = { action: "changes.restoreFromRevision", userDataPath: fixture.userDataPath };
      const payload = { repoPath: fixture.repo, files: ["tracked.txt"] };
      const invalid = await dispatchGitFeatureAction({
        ...request, payload: { ...payload, revision: "--not-a-revision" },
      });
      expect(invalid.ok).toBe(false);
      expect(invalid.error).toContain("无法读取修订");
      expect(invalid.data?.operationProblem).toBeUndefined();
      expect(await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).toBe("unsaved change\n");
      expect(await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).toBe("");

      const fromTag = await dispatchGitFeatureAction({
        ...request, payload: { ...payload, files: ["keep.txt"], revision: "restore-base" },
      });
      expect(fromTag.ok, fromTag.error).toBe(true);
      expect(await fsp.readFile(path.join(fixture.repo, "keep.txt"), "utf8")).toBe("keep\n");
      const fromParent = await dispatchGitFeatureAction({
        ...request, payload: { ...payload, revision: "HEAD~1", overwriteModified: true },
      });
      expect(fromParent.ok, fromParent.error).toBe(true);
      expect(await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).toBe("base\n");
    } finally {
      await fixture.cleanup();
    }
  }, { timeout: 90_000 });

  it("SHA-256 日志按完整提交号搜索，并立即显示 Git 外部切换的分支", async () => {
    const fixture = await createRepoFixture("codexflow-sha256-log", "sha256");
    try {
      const args = { userDataPath: fixture.userDataPath, action: "log.get" as const };
      const old = await dispatchGitFeatureAction({ ...args, payload: { repoPath: fixture.repo } });
      expect(old.data?.items?.[0]?.decorations).toContain("HEAD -> master");
      await gitAsync(fixture.repo, ["checkout", "-b", "topic"]);
      await writeFileAsync(fixture.repo, "tracked.txt", "from topic\n");
      await gitAsync(fixture.repo, ["commit", "-am", "topic change"]);
      const hash = (await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
      expect(hash).toHaveLength(64);
      const fresh = await dispatchGitFeatureAction({
        ...args,
        payload: { repoPath: fixture.repo, filters: { text: hash.toUpperCase(), caseSensitive: true, matchMode: "exact" } },
      });
      expect(fresh.ok, fresh.error).toBe(true);
      expect(fresh.data?.items).toEqual([expect.objectContaining({
        hash,
        decorations: expect.stringContaining("HEAD -> topic"),
        containedInCurrentBranch: true,
      })]);
    } finally {
      await fixture.cleanup();
    }
  }, { timeout: 90_000 });

  it(
    "changes.unstage 应仅恢复索引，保留工作区修改",
    async () => {
      const fixture = await createRepoFixture("codexflow-unstage");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "staged only\n");
        await gitAsync(fixture.repo, ["add", "tracked.txt"]);

        const res = await dispatchGitFeatureAction({
          action: "changes.unstage",
          payload: {
            repoPath: fixture.repo,
            files: ["tracked.txt"],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        expect((await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).trim()).toBe("");
        expect((await gitAsync(fixture.repo, ["diff", "--name-only"])).trim()).toBe("tracked.txt");
        expect(await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).toBe("staged only\n");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "changes.revertUnstaged 应把工作区回退到 Index，但保留已暂存内容",
    async () => {
      const fixture = await createRepoFixture("codexflow-revert-unstaged");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "staged version\n");
        await gitAsync(fixture.repo, ["add", "tracked.txt"]);
        await writeFileAsync(fixture.repo, "tracked.txt", "working version\n");

        const res = await dispatchGitFeatureAction({
          action: "changes.revertUnstaged",
          payload: {
            repoPath: fixture.repo,
            files: ["tracked.txt"],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        expect((await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("staged version\n");
        expect((await gitAsync(fixture.repo, ["diff", "--name-only"])).trim()).toBe("");
        expect((await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).trim()).toBe("tracked.txt");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "changes.delete 删除包含 staged tracked 文件的目录时，应按文件系统语义直接删除而不是执行 git rm",
    async () => {
      const fixture = await createRepoFixture("codexflow-delete-directory");
      try {
        await writeFileAsync(fixture.repo, "web/src/App.tsx", "base\n");
        await gitAsync(fixture.repo, ["add", "web/src/App.tsx"]);
        await gitAsync(fixture.repo, ["commit", "-m", "add web app"]);

        await writeFileAsync(fixture.repo, "web/src/App.tsx", "staged change\n");
        await gitAsync(fixture.repo, ["add", "web/src/App.tsx"]);

        const res = await dispatchGitFeatureAction({
          action: "changes.delete",
          payload: {
            repoPath: fixture.repo,
            files: ["web/src/App.tsx"],
            deleteTargets: ["web"],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        await expect(fsp.access(path.join(fixture.repo, "web"))).rejects.toThrow();
        expect((await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).trim()).toBe("web/src/App.tsx");
        expect((await gitAsync(fixture.repo, ["diff", "--name-only"])).trim()).toBe("web/src/App.tsx");
        expect(await readStatusAsync(fixture.repo)).toContain("MD web/src/App.tsx");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "changes.stage 在 intent-to-add 模式下应只登记路径，不直接把工作区内容写入 Index",
    async () => {
      const fixture = await createRepoFixture("codexflow-intent-to-add");
      try {
        await writeFileAsync(fixture.repo, "new.txt", "intent only\n");

        const res = await dispatchGitFeatureAction({
          action: "changes.stage",
          payload: {
            repoPath: fixture.repo,
            files: ["new.txt"],
            mode: "intentToAdd",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        expect((await gitAsync(fixture.repo, ["ls-files", "--stage", "--", "new.txt"])).trim()).toContain("new.txt");
        expect((await gitAsync(fixture.repo, ["show", ":new.txt"])).replace(/\r\n/g, "\n")).toBe("");
        expect(await readStatusAsync(fixture.repo)).toContain("new.txt");
        expect(await readStatusAsync(fixture.repo)).not.toContain("?? new.txt");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "stash.create 传入 files 时应只暂存选中的 staged/unstaged/untracked 路径",
    async () => {
      const fixture = await createRepoFixture("codexflow-stage-stash");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "selected\n");
        await writeFileAsync(fixture.repo, "keep.txt", "left behind\n");
        await writeFileAsync(fixture.repo, "new.txt", "new file\n");

        const res = await dispatchGitFeatureAction({
          action: "stash.create",
          payload: {
            repoPath: fixture.repo,
            message: "selected only",
            includeUntracked: true,
            files: ["tracked.txt", "new.txt"],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        const status = await readStatusAsync(fixture.repo);
        expect(status).toContain(" M keep.txt");
        expect(status).not.toContain("tracked.txt");
        expect(status).not.toContain("new.txt");
        expect((await gitAsync(fixture.repo, ["stash", "list"])).split(/\r?\n/)[0] || "").toContain("selected only");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "stash.create 按路径执行后若暂存区仍有其他 staged 变更，应返回 warning",
    async () => {
      const fixture = await createRepoFixture("codexflow-stage-stash-warning");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "selected\n");
        await writeFileAsync(fixture.repo, "keep.txt", "keep staged\n");
        await gitAsync(fixture.repo, ["add", "keep.txt"]);

        const res = await dispatchGitFeatureAction({
          action: "stash.create",
          payload: {
            repoPath: fixture.repo,
            files: ["tracked.txt"],
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);
        expect(String(res.data?.warning || "")).toContain("暂存区仍保留其他已暂存更改");

        const status = await readStatusAsync(fixture.repo);
        expect(status).toContain("M  keep.txt");
        expect(status).not.toContain("tracked.txt");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "stash.create 启用 keepIndex 时应保留当前暂存区内容，只把工作区改动压入 stash",
    async () => {
      const fixture = await createRepoFixture("codexflow-stage-stash-keep-index");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "staged keep index\n");
        await gitAsync(fixture.repo, ["add", "tracked.txt"]);
        await writeFileAsync(fixture.repo, "keep.txt", "worktree only\n");

        const res = await dispatchGitFeatureAction({
          action: "stash.create",
          payload: {
            repoPath: fixture.repo,
            message: "keep index",
            keepIndex: true,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok).toBe(true);

        expect((await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).trim()).toBe("tracked.txt");
        expect((await gitAsync(fixture.repo, ["diff", "--name-only"])).trim()).toBe("");
        expect((await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("staged keep index\n");
        expect((await gitAsync(fixture.repo, ["stash", "list"])).split(/\r?\n/)[0] || "").toContain("keep index");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "stash.apply 传入 reinstateIndex 时应恢复 Index 状态",
    async () => {
      const fixture = await createRepoFixture("codexflow-stage-stash-reinstate");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "reinstate index\n");
        await gitAsync(fixture.repo, ["add", "tracked.txt"]);
        await dispatchGitFeatureAction({
          action: "stash.create",
          payload: {
            repoPath: fixture.repo,
            message: "reinstate",
          },
          userDataPath: fixture.userDataPath,
        });

        const res = await dispatchGitFeatureAction({
          action: "stash.apply",
          payload: {
            repoPath: fixture.repo,
            ref: "stash@{0}",
            pop: false,
            reinstateIndex: true,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok, String(res.error || "")).toBe(true);

        expect((await gitAsync(fixture.repo, ["diff", "--cached", "--name-only"])).trim()).toBe("tracked.txt");
        expect((await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("reinstate index\n");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it("按原名保存所选文件，并拒绝操作已经移位的暂存记录", async () => {
    const fixture = await createRepoFixture("codexflow-stash-selected");
    try {
      await writeFileAsync(fixture.repo, "file[1].txt", "selected\n");
      await writeFileAsync(fixture.repo, "file1.txt", "keep outside stash\n");
      const call = (action: string, payload: Record<string, unknown>) => dispatchGitFeatureAction({
        action, payload: { repoPath: fixture.repo, ...payload }, userDataPath: fixture.userDataPath,
      });
      expect(await call("stash.create", { files: ["file[1].txt"], includeUntracked: true })).toMatchObject({ ok: true });
      const hash = (await gitAsync(fixture.repo, ["rev-parse", "refs/stash"])).trim();
      expect(await fsp.readFile(path.join(fixture.repo, "file1.txt"), "utf8")).toBe("keep outside stash\n");
      await expect(fsp.stat(path.join(fixture.repo, "file[1].txt"))).rejects.toMatchObject({ code: "ENOENT" });
      await gitAsync(fixture.repo, ["stash", "push", "-u", "-m", "unrelated"]);
      const before = await gitAsync(fixture.repo, ["stash", "list", "--format=%H"]);
      expect(await call("stash.apply", { ref: "stash@{0}", hash, pop: true })).toMatchObject({ ok: false });
      expect(await call("stash.drop", { ref: "stash@{0}", hash })).toMatchObject({ ok: false });
      expect(await gitAsync(fixture.repo, ["stash", "list", "--format=%H"])).toBe(before);
    } finally {
      await fixture.cleanup();
    }
  }, 30_000);

  it(
    "stash.apply 传入 branchName 时应走 stash branch 语义并切换到新分支",
    async () => {
      const fixture = await createRepoFixture("codexflow-stage-stash-branch");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "branch from stash\n");
        await dispatchGitFeatureAction({
          action: "stash.create",
          payload: {
            repoPath: fixture.repo,
            message: "branch restore",
          },
          userDataPath: fixture.userDataPath,
        });

        const res = await dispatchGitFeatureAction({
          action: "stash.apply",
          payload: {
            repoPath: fixture.repo,
            ref: "stash@{0}",
            pop: false,
            branchName: "feature/from-stash",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(res.ok, String(res.error || "")).toBe(true);
        expect(res.data?.branchName).toBe("feature/from-stash");
        expect((await gitAsync(fixture.repo, ["branch", "--show-current"])).trim()).toBe("feature/from-stash");
        expect((await fsp.readFile(path.join(fixture.repo, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("branch from stash\n");
        expect((await gitAsync(fixture.repo, ["stash", "list"])).trim()).toBe("");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it(
    "stage compare diff modes 应返回正确的左右文本与 patch 方向",
    async () => {
      const fixture = await createRepoFixture("codexflow-stage-diff-modes");
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "stage version\n");
        await gitAsync(fixture.repo, ["add", "tracked.txt"]);
        await writeFileAsync(fixture.repo, "tracked.txt", "working version\n");

        const localToStaged = await dispatchGitFeatureAction({
          action: "diff.get",
          payload: {
            repoPath: fixture.repo,
            path: "tracked.txt",
            mode: "localToStaged",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(localToStaged.ok).toBe(true);
        expect(localToStaged.data).toEqual(expect.objectContaining({
          leftTitle: "Working Tree",
          rightTitle: "Index",
          leftText: "working version\n",
          rightText: "stage version\n",
        }));

        const stagedToLocal = await dispatchGitFeatureAction({
          action: "diff.get",
          payload: {
            repoPath: fixture.repo,
            path: "tracked.txt",
            mode: "stagedToLocal",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(stagedToLocal.ok).toBe(true);
        expect(stagedToLocal.data).toEqual(expect.objectContaining({
          leftTitle: "Index",
          rightTitle: "Working Tree",
          leftText: "stage version\n",
          rightText: "working version\n",
        }));

        const localToStagedPatch = await dispatchGitFeatureAction({
          action: "diff.patch",
          payload: {
            repoPath: fixture.repo,
            path: "tracked.txt",
            mode: "localToStaged",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(localToStagedPatch.ok).toBe(true);
        expect(String(localToStagedPatch.data?.patch || "")).toContain("-working version");
        expect(String(localToStagedPatch.data?.patch || "")).toContain("+stage version");

        const stagedToLocalPatch = await dispatchGitFeatureAction({
          action: "diff.patch",
          payload: {
            repoPath: fixture.repo,
            path: "tracked.txt",
            mode: "stagedToLocal",
          },
          userDataPath: fixture.userDataPath,
        });
        expect(stagedToLocalPatch.ok).toBe(true);
        expect(String(stagedToLocalPatch.data?.patch || "")).toContain("-stage version");
        expect(String(stagedToLocalPatch.data?.patch || "")).toContain("+working version");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );

  it.each(["sha1", "sha256"] as const)(
    "%s 仓库的搁置预览支持显示差异、与本地比较和创建补丁",
    async (objectFormat) => {
      const fixture = await createRepoFixture("codexflow-shelf-diff-modes", objectFormat);
      try {
        await writeFileAsync(fixture.repo, "tracked.txt", "shelf version\n");

        const createShelfRes = await dispatchGitFeatureAction({
          action: "shelf.create",
          payload: {
            repoPath: fixture.repo,
            message: "manual shelf",
            selection: {
              selectedPaths: ["tracked.txt"],
              availablePaths: ["tracked.txt"],
              changeListsEnabled: false,
            },
          },
          userDataPath: fixture.userDataPath,
        });
        expect(createShelfRes.ok, String(createShelfRes.error || "")).toBe(true);

        const shelfListRes = await dispatchGitFeatureAction({
          action: "shelf.list",
          payload: {
            repoPath: fixture.repo,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(shelfListRes.ok, String(shelfListRes.error || "")).toBe(true);
        const shelfRef = String(shelfListRes.data?.items?.[0]?.ref || "").trim();
        expect(shelfRef).toContain("shelf@{");

        const shelfDiffRes = await dispatchGitFeatureAction({
          action: "diff.get",
          payload: {
            repoPath: fixture.repo,
            path: "tracked.txt",
            mode: "shelf",
            shelfRef,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(shelfDiffRes.ok, String(shelfDiffRes.error || "")).toBe(true);
        expect({
          ...shelfDiffRes.data,
          leftText: String(shelfDiffRes.data?.leftText || "").replace(/\r\n/g, "\n"),
          rightText: String(shelfDiffRes.data?.rightText || "").replace(/\r\n/g, "\n"),
        }).toEqual(expect.objectContaining({
          mode: "shelf",
          leftTitle: "Base",
          rightTitle: "Shelf",
          shelfRef,
          leftText: "base\n",
          rightText: "shelf version\n",
        }));
        expect(shelfDiffRes.data?.hunks?.length).toBeGreaterThan(0);

        const compareLocalRes = await dispatchGitFeatureAction({
          action: "diff.get",
          payload: {
            repoPath: fixture.repo,
            path: "tracked.txt",
            mode: "shelfToWorking",
            shelfRef,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(compareLocalRes.ok, String(compareLocalRes.error || "")).toBe(true);
        expect({
          ...compareLocalRes.data,
          leftText: String(compareLocalRes.data?.leftText || "").replace(/\r\n/g, "\n"),
          rightText: String(compareLocalRes.data?.rightText || "").replace(/\r\n/g, "\n"),
        }).toEqual(expect.objectContaining({
          mode: "shelfToWorking",
          leftTitle: "Shelf",
          rightTitle: "Working Tree",
          shelfRef,
          leftText: "shelf version\n",
          rightText: "base\n",
        }));

        const shelfPatchRes = await dispatchGitFeatureAction({
          action: "diff.patch",
          payload: {
            repoPath: fixture.repo,
            path: "tracked.txt",
            mode: "shelf",
            shelfRef,
          },
          userDataPath: fixture.userDataPath,
        });
        expect(shelfPatchRes.ok, String(shelfPatchRes.error || "")).toBe(true);
        expect(String(shelfPatchRes.data?.patch || "")).toContain("-base");
        expect(String(shelfPatchRes.data?.patch || "")).toContain("+shelf version");
      } finally {
        await fixture.cleanup();
      }
    },
    { timeout: 90_000 },
  );
});
