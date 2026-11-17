import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { describe, expect, it } from "vitest";
import { execGitAsync } from "./exec";
import { dispatchGitFeatureAction } from "./featureService";
import { configureGitFixtureAsync } from "./testUtils/repoConfig";

const GIT_INTEGRATION_TEST_TIMEOUT_MS = 20_000;
const BASE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1cAAAAASUVORK5CYII=";
const CHANGED_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const BASE_IMAGE = `data:image/png;base64,${BASE_PNG}`;
const CHANGED_IMAGE = `data:image/png;base64,${CHANGED_PNG}`;

type RepoFixture = {
  repo: string;
  userDataPath: string;
  cleanup(): Promise<void>;
};

/**
 * 在测试仓库执行 Git 命令，失败时直接抛断言，减少每条用例的样板错误处理。
 */
async function gitAsync(repo: string, argv: string[], timeoutMs: number = 30_000): Promise<string> {
  const res = await execGitAsync({ argv: ["-C", repo, ...argv], timeoutMs });
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 创建一个带默认用户信息的最小测试仓库。
 */
async function createRepoFixture(prefix: string): Promise<RepoFixture> {
  const repo = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-repo-`));
  const userDataPath = await fsp.mkdtemp(path.join(os.tmpdir(), `${prefix}-userdata-`));
  await gitAsync(repo, ["init", "-b", "master"]);
  await configureGitFixtureAsync(repo, [
    ["user.name", "CodexFlow"],
    ["user.email", "codexflow@example.com"],
  ], gitAsync);
  return {
    repo,
    userDataPath,
    async cleanup(): Promise<void> {
      try { await fsp.rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
      try { await fsp.rm(userDataPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {}
    },
  };
}

/**
 * 写入测试文件并在需要时补齐父目录。
 */
async function writeFileAsync(repo: string, relativePath: string, content: string): Promise<void> {
  const absolutePath = path.join(repo, relativePath);
  await fsp.mkdir(path.dirname(absolutePath), { recursive: true });
  await fsp.writeFile(absolutePath, content, "utf8");
}

describe("featureService diff.openPath", () => {
  it("差异、补丁和外部打开按原始文件名区分相似路径", async () => {
    const fixture = await createRepoFixture("codexflow-git-diff-exact-path");
    try {
      const selected = " report[1].txt";
      const otherPaths = ["report[1].txt", " report1.txt"];
      await writeFileAsync(fixture.repo, selected, "selected base\n");
      for (const other of otherPaths) await writeFileAsync(fixture.repo, other, "other base\n");
      await gitAsync(fixture.repo, ["add", "--all"]);
      await gitAsync(fixture.repo, ["commit", "-m", "base"]);
      await writeFileAsync(fixture.repo, selected, "selected committed\n");
      await gitAsync(fixture.repo, ["commit", "-am", "selected change"]);
      const hash = (await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
      await writeFileAsync(fixture.repo, selected, "selected working\n");
      for (const other of otherPaths) await writeFileAsync(fixture.repo, other, "other changed\n");
      const payload = { repoPath: fixture.repo, path: selected, mode: "working" };
      const request = { userDataPath: fixture.userDataPath, payload };

      const diff = await dispatchGitFeatureAction({ ...request, action: "diff.get" });
      expect(diff.ok, diff.error).toBe(true);
      expect(diff.data?.rightText).toContain("selected working");
      expect(diff.data?.patch).not.toContain("other changed");

      const patch = await dispatchGitFeatureAction({ ...request, action: "diff.patch" });
      expect(patch.ok, patch.error).toBe(true);
      expect(patch.data?.patch).toContain("+selected working");
      expect(patch.data?.patch).not.toContain("other changed");

      const opened = await dispatchGitFeatureAction({ ...request, action: "diff.openPath" });
      expect(opened.ok, opened.error).toBe(true);
      expect(await fsp.readFile(opened.data?.path, "utf8")).toContain("selected working");

      const revision = await dispatchGitFeatureAction({ ...request, action: "diff.openPath", payload: { ...payload, mode: "commit", hash } });
      expect(revision.ok, revision.error).toBe(true);
      expect(await fsp.readFile(revision.data?.path, "utf8")).toContain("selected committed");
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);

  it("编辑窗口不能把非 UTF-8 本地文件改写成带替代字符的文本", async () => {
    const fixture = await createRepoFixture("codexflow-git-diff-original-bytes");
    try {
      const localPath = path.join(fixture.repo, "legacy.txt");
      const original = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
      await fsp.writeFile(localPath, original);

      const result = await dispatchGitFeatureAction({
        action: "changes.writeWorkingFile",
        payload: { repoPath: fixture.repo, path: "legacy.txt", content: "caf\uFFFD changed\n" },
        userDataPath: fixture.userDataPath,
      });

      expect(result.ok).toBe(false);
      expect(await fsp.readFile(localPath)).toEqual(original);
    } finally {
      await fixture.cleanup();
    }
  }, 90_000);
  it("commit 模式应把右侧修订版落成临时文件后返回", async () => {
    const fixture = await createRepoFixture("codexflow-diff-open-commit");
    try {
      await writeFileAsync(fixture.repo, "src/demo.txt", "v1\n");
      await gitAsync(fixture.repo, ["add", "src/demo.txt"]);
      await gitAsync(fixture.repo, ["commit", "-m", "first"]);
      await writeFileAsync(fixture.repo, "src/demo.txt", "v2\n");
      await gitAsync(fixture.repo, ["add", "src/demo.txt"]);
      await gitAsync(fixture.repo, ["commit", "-m", "second"]);
      const commitHash = String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();

      const res = await dispatchGitFeatureAction({
        action: "diff.openPath",
        payload: {
          repoPath: fixture.repo,
          path: "src/demo.txt",
          mode: "commit",
          hash: commitHash,
        },
        userDataPath: fixture.userDataPath,
      });

      expect(res.ok).toBe(true);
      const openedPath = String(res.data?.path || "").trim();
      expect(openedPath).not.toBe("");
      expect(openedPath.startsWith(fixture.repo)).toBe(false);
      expect(String(await fsp.readFile(openedPath, "utf8"))).toBe("v2\n");
    } finally {
      await fixture.cleanup();
    }
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("revisionToWorking 模式应直接返回当前工作区文件路径", async () => {
    const fixture = await createRepoFixture("codexflow-diff-open-working");
    try {
      await writeFileAsync(fixture.repo, "src/demo.txt", "base\n");
      await gitAsync(fixture.repo, ["add", "src/demo.txt"]);
      await gitAsync(fixture.repo, ["commit", "-m", "base"]);
      const baseHash = String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
      await writeFileAsync(fixture.repo, "src/demo.txt", "working\n");

      const res = await dispatchGitFeatureAction({
        action: "diff.openPath",
        payload: {
          repoPath: fixture.repo,
          path: "src/demo.txt",
          mode: "revisionToWorking",
          hash: baseHash,
        },
        userDataPath: fixture.userDataPath,
      });

      expect(res.ok).toBe(true);
      expect(String(res.data?.path || "").trim()).toBe(path.join(fixture.repo, "src/demo.txt"));
    } finally {
      await fixture.cleanup();
    }
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("revisionToRevision 模式在右侧版本缺失时应回退到左侧修订文件", async () => {
    const fixture = await createRepoFixture("codexflow-diff-open-revision-fallback");
    try {
      await writeFileAsync(fixture.repo, "src/demo.txt", "v1\n");
      await gitAsync(fixture.repo, ["add", "src/demo.txt"]);
      await gitAsync(fixture.repo, ["commit", "-m", "add demo"]);
      const leftHash = String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();

      await gitAsync(fixture.repo, ["rm", "src/demo.txt"]);
      await gitAsync(fixture.repo, ["commit", "-m", "remove demo"]);
      const rightHash = String(await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();

      const res = await dispatchGitFeatureAction({
        action: "diff.openPath",
        payload: {
          repoPath: fixture.repo,
          path: "src/demo.txt",
          oldPath: "src/demo.txt",
          mode: "revisionToRevision",
          hashes: [leftHash, rightHash],
        },
        userDataPath: fixture.userDataPath,
      });

      expect(res.ok).toBe(true);
      const openedPath = String(res.data?.path || "").trim();
      expect(openedPath).not.toBe("");
      expect(openedPath.startsWith(fixture.repo)).toBe(false);
      expect(String(await fsp.readFile(openedPath, "utf8"))).toBe("v1\n");
    } finally {
      await fixture.cleanup();
    }
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);
});

describe("featureService 图片差异", () => {
  it("从正确的工作区、暂存区和提交读取原始图片，保留新增、删除和重命名方向", async () => {
    const fixture = await createRepoFixture("codexflow-git-image-diff");
    try {
      const file = "图 [1].png";
      const added = "untracked.png";
      const renamed = "renamed.png";
      const base = { repoPath: fixture.repo, path: file };
      /** 通过和 Git 面板相同的入口读取图片。 */
      const diff = async (payload: Record<string, unknown>) => {
        const result = await dispatchGitFeatureAction({
          action: "diff.get",
          payload: { ...base, ...payload },
          userDataPath: fixture.userDataPath,
        });
        expect(result.ok, result.error).toBe(true);
        return result.data;
      };
      await fsp.writeFile(path.join(fixture.repo, file), Buffer.from(BASE_PNG, "base64"));
      await gitAsync(fixture.repo, ["add", "--all"]);
      await gitAsync(fixture.repo, ["commit", "-m", "base"]);
      const baseHash = (await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();

      await fsp.writeFile(path.join(fixture.repo, added), Buffer.from(CHANGED_PNG, "base64"));
      expect((await diff({ mode: "working", path: added })).image).toEqual({ after: CHANGED_IMAGE });
      await fsp.writeFile(path.join(fixture.repo, file), Buffer.from(CHANGED_PNG, "base64"));
      await gitAsync(fixture.repo, ["add", "--", file]);
      expect((await diff({ mode: "staged" })).image).toEqual({ before: BASE_IMAGE, after: CHANGED_IMAGE });
      await fsp.unlink(path.join(fixture.repo, file));
      expect((await diff({ mode: "working" })).image).toEqual({ before: BASE_IMAGE });
      expect((await diff({ mode: "stagedToLocal" })).image).toEqual({ before: CHANGED_IMAGE });
      expect((await diff({ mode: "localToStaged" })).image).toEqual({ after: CHANGED_IMAGE });

      await fsp.writeFile(path.join(fixture.repo, file), Buffer.from(BASE_PNG, "base64"));
      await gitAsync(fixture.repo, ["mv", "--", file, renamed]);
      await gitAsync(fixture.repo, ["add", "--", renamed]);
      await gitAsync(fixture.repo, ["commit", "-m", "rename image"]);
      const renameHash = (await gitAsync(fixture.repo, ["rev-parse", "HEAD"])).trim();
      expect((await diff({ mode: "revisionToRevision", path: renamed, oldPath: file, hashes: [baseHash, renameHash] })).image)
        .toEqual({ before: BASE_IMAGE, after: BASE_IMAGE });
      await gitAsync(fixture.repo, ["rm", "--", renamed]);
      await gitAsync(fixture.repo, ["commit", "-m", "remove image"]);
      expect((await diff({ mode: "commit", path: renamed })).image).toEqual({ before: BASE_IMAGE });

      await fsp.writeFile(path.join(fixture.repo, "lfs.png"), "version https://git-lfs.github.com/spec/v1\n");
      expect(await diff({ mode: "working", path: "lfs.png" })).toMatchObject({
        isBinary: false,
        rightText: "version https://git-lfs.github.com/spec/v1\n",
      });
    } finally {
      await fixture.cleanup();
    }
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("从搁置快照读取图片，并可与当前工作区比较", async () => {
    const fixture = await createRepoFixture("codexflow-shelf-image-diff");
    try {
      const file = "shelved.png";
      const base = { repoPath: fixture.repo };
      const args = { userDataPath: fixture.userDataPath };
      await fsp.writeFile(path.join(fixture.repo, file), Buffer.from(BASE_PNG, "base64"));
      await gitAsync(fixture.repo, ["add", "--all"]);
      await gitAsync(fixture.repo, ["commit", "-m", "base"]);
      await fsp.writeFile(path.join(fixture.repo, file), Buffer.from(CHANGED_PNG, "base64"));
      const created = await dispatchGitFeatureAction({
        ...args,
        action: "shelf.create",
        payload: {
          ...base,
          message: "image shelf",
          selection: { selectedPaths: [file], availablePaths: [file], changeListsEnabled: false },
        },
      });
      expect(created.ok, created.error).toBe(true);
      const listed = await dispatchGitFeatureAction({ ...args, action: "shelf.list", payload: base });
      const shelfRef = listed.data?.items?.[0]?.ref;
      expect(shelfRef).toBeTruthy();
      for (const [mode, before, after] of [
        ["shelf", BASE_IMAGE, CHANGED_IMAGE],
        ["shelfToWorking", CHANGED_IMAGE, BASE_IMAGE],
      ]) {
        const result = await dispatchGitFeatureAction({
          ...args,
          action: "diff.get",
          payload: { ...base, mode, path: file, shelfRef },
        });
        expect(result.ok, result.error).toBe(true);
        expect(result.data?.image).toEqual({ before, after });
      }
    } finally {
      await fixture.cleanup();
    }
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);
});
