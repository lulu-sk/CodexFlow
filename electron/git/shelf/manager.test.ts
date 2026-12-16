import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { ChangeListManagerEx } from "../changelists";
import { execGitAsync, spawnGitStdoutToFileAsync, type GitExecResult } from "../exec";
import { getShelvedRootDirectory, ShelveChangesManager } from "./manager";
import type { GitShelfManagerRuntime } from "./types";
import { VcsShelveChangesSaver } from "./vcsShelveChangesSaver";

const GIT_INTEGRATION_TEST_TIMEOUT_MS = 20_000;
const cleanupTargets = new Set<string>();

/**
 * 在指定目录执行 Git 命令，并返回标准执行结果。
 */
async function gitAsync(repoRoot: string, argv: string[], timeoutMs: number = 30_000): Promise<GitExecResult> {
  return await execGitAsync({
    argv: ["-C", repoRoot, ...argv],
    timeoutMs,
  });
}

/**
 * 要求 Git 命令成功执行，失败时直接给出可定位信息。
 */
async function gitMustAsync(repoRoot: string, argv: string[], timeoutMs: number = 30_000): Promise<string> {
  const res = await gitAsync(repoRoot, argv, timeoutMs);
  expect(res.ok, `git ${argv.join(" ")} failed: ${res.stderr || res.error || res.stdout}`).toBe(true);
  return String(res.stdout || "");
}

/**
 * 初始化一个最小测试仓库。
 */
async function initRepoAsync(prefix: string): Promise<{ repoRoot: string; userDataPath: string }> {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `codexflow-shelf-manager-${prefix}-`));
  cleanupTargets.add(tempRoot);
  const repoRoot = path.join(tempRoot, "repo");
  const userDataPath = path.join(tempRoot, "user-data");
  await fsp.mkdir(repoRoot, { recursive: true });
  await fsp.mkdir(userDataPath, { recursive: true });
  await gitMustAsync(repoRoot, ["init"]);
  await gitMustAsync(repoRoot, ["config", "user.name", "CodexFlow"]);
  await gitMustAsync(repoRoot, ["config", "user.email", "codexflow@example.com"]);
  await gitMustAsync(repoRoot, ["checkout", "-b", "main"]);
  await fsp.writeFile(path.join(repoRoot, "tracked.txt"), "base\n", "utf8");
  await gitMustAsync(repoRoot, ["add", "tracked.txt"]);
  await gitMustAsync(repoRoot, ["commit", "-m", "init"]);
  return { repoRoot, userDataPath };
}

/**
 * 构造统一 shelf manager runtime。
 */
function createShelfRuntime(
  repoRoot: string,
  userDataPath: string,
  options?: {
    onChange?: GitShelfManagerRuntime["onChange"];
  },
): GitShelfManagerRuntime {
  return {
    repoRoot,
    userDataPath,
    async runGitExecAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
      return await execGitAsync({
        argv: ["-C", targetRepoRoot, ...argv],
        timeoutMs,
      });
    },
    async runGitSpawnAsync(targetRepoRoot: string, argv: string[], timeoutMs?: number) {
      return await execGitAsync({
        argv: ["-C", targetRepoRoot, ...argv],
        timeoutMs,
      });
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
    onChange: options?.onChange,
    toGitErrorMessage(res, fallback) {
      return String(res.stderr || res.error || res.stdout || fallback);
    },
  };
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

describe("统一搁置平台", () => {
  it("落盘前拒绝整批含冲突的改动，仍可单独搁置无关文件", async () => {
    const { repoRoot, userDataPath } = await initRepoAsync("unmerged");
    const runtime = createShelfRuntime(repoRoot, userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const tracked = path.join(repoRoot, "tracked.txt");
    await gitMustAsync(repoRoot, ["checkout", "-b", "other"]);
    await fsp.writeFile(tracked, "other\n", "utf8");
    await gitMustAsync(repoRoot, ["commit", "-am", "other"]);
    await gitMustAsync(repoRoot, ["checkout", "main"]);
    await fsp.writeFile(tracked, "main\n", "utf8");
    await gitMustAsync(repoRoot, ["commit", "-am", "main"]);
    expect((await gitAsync(repoRoot, ["merge", "other"])).ok).toBe(false);
    const index = await gitMustAsync(repoRoot, ["ls-files", "-u"]);
    expect(index).toContain("tracked.txt");
    const conflicted = await fsp.readFile(tracked, "utf8");
    const clean = path.join(repoRoot, "safe.txt");
    await fsp.writeFile(clean, "safe\n", "utf8");

    const system = new VcsShelveChangesSaver(runtime, "system", "system");
    const manual = new VcsShelveChangesSaver(runtime, "manual");
    await expect(system.save([repoRoot])).rejects.toThrow(/tracked\.txt.*冲突/);
    await expect(manual.saveSelection(repoRoot, { selectedPaths: ["safe.txt", "tracked.txt"] })).rejects.toThrow(/tracked\.txt.*冲突/);
    expect(await manager.listShelvedChangeListsAsync({ includeHidden: true, source: "all" })).toHaveLength(0);
    expect(await fsp.readFile(clean, "utf8")).toBe("safe\n");

    await manual.saveSelection(repoRoot, { selectedPaths: ["safe.txt"] });
    expect(manual.getShelvedLists()).toHaveLength(1);
    expect(await fsp.readFile(tracked, "utf8")).toBe(conflicted);
    expect(await gitMustAsync(repoRoot, ["ls-files", "-u"])).toBe(index);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("应统一保存 manual 来源的搁置记录，并支持按 source 过滤与恢复", async () => {
    const ctx = await initRepoAsync("manual-flow");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const saver = new VcsShelveChangesSaver(runtime, "manual shelf", "manual");

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\nmanual\n", "utf8");
    await saver.save([ctx.repoRoot]);

    const allItems = await manager.listShelvedChangeListsAsync();
    expect(allItems).toHaveLength(1);
    expect(allItems[0]?.source).toBe("manual");

    const manualItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(manualItems).toHaveLength(1);

    const systemItems = await manager.listShelvedChangeListsAsync({ source: "system" });
    expect(systemItems).toHaveLength(0);

    const restoreRes = await manager.unshelveChangeListAsync(allItems[0]!.ref);
    expect(restoreRes.ok).toBe(true);
    expect(await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).toContain("manual");
    expect(await manager.listShelvedChangeListsAsync()).toHaveLength(0);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("system shelf 应支持未跟踪目录的保存与恢复，避免把目录误当文件复制", async () => {
    const ctx = await initRepoAsync("untracked-directory");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const saver = new VcsShelveChangesSaver(runtime, "system shelf", "system");
    const untrackedFilePath = path.join(ctx.repoRoot, ".claude", "skills", "demo", "SKILL.md");

    await fsp.mkdir(path.dirname(untrackedFilePath), { recursive: true });
    await fsp.writeFile(untrackedFilePath, "demo\n", "utf8");

    await saver.save([ctx.repoRoot]);
    expect(await fsp.stat(untrackedFilePath).catch(() => null)).toBeNull();

    const items = await manager.listShelvedChangeListsAsync({ source: "system" });
    expect(items).toHaveLength(1);
    expect(items[0]?.hasUntrackedFiles).toBe(true);

    await saver.load();
    expect(await fsp.readFile(untrackedFilePath, "utf8")).toBe("demo\n");
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("长路径批量搁置并恢复后逐个保留暂存和工作区内容", async () => {
    const { repoRoot, userDataPath } = await initRepoAsync("bulk");
    const saver = new VcsShelveChangesSaver(createShelfRuntime(repoRoot, userDataPath), "bulk", "manual");
    const files = Array.from({ length: 375 }, (_, i) => `${"a".repeat(90)} [${i}].txt`);
    await Promise.all(files.map((file) => fsp.writeFile(path.join(repoRoot, file), "base\n")));
    await gitMustAsync(repoRoot, ["add", "."]);
    await gitMustAsync(repoRoot, ["commit", "-m", "base files"]);
    await Promise.all(files.map((file) => fsp.writeFile(path.join(repoRoot, file), "index " + file)));
    await gitMustAsync(repoRoot, ["add", "."]);
    await Promise.all(files.map((file) => fsp.writeFile(path.join(repoRoot, file), "worktree " + file)));
    await fsp.writeFile(path.join(repoRoot, "tracked.txt"), "outside selection");
    const before = await gitMustAsync(repoRoot, ["write-tree"]);
    await saver.saveSelection(repoRoot, { selectedPaths: files });
    expect((await gitMustAsync(repoRoot, ["status", "--porcelain"])).trim()).toBe("M tracked.txt");
    await saver.load();
    expect(await gitMustAsync(repoRoot, ["write-tree"])).toBe(before);
    const contents = await Promise.all(files.map((file) => fsp.readFile(path.join(repoRoot, file), "utf8")));
    expect(contents).toEqual(files.map((file) => "worktree " + file));
    expect(await fsp.readFile(path.join(repoRoot, "tracked.txt"), "utf8")).toBe("outside selection");
  }, 90_000);

  it("未跟踪的链接不能被当作普通目录备份后清理", async () => {
    const ctx = await initRepoAsync("untracked-link");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const saver = new VcsShelveChangesSaver(runtime, "system shelf", "system");
    const linkPath = path.join(ctx.repoRoot, "shortcut");
    const linkTarget = path.join(ctx.userDataPath, "target");
    await fsp.mkdir(linkTarget);
    await fsp.writeFile(path.join(linkTarget, "local.txt"), "local\n", "utf8");
    await fsp.symlink(linkTarget, linkPath, process.platform === "win32" ? "junction" : "dir");
    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\nlocal\n", "utf8");

    await expect(saver.save([ctx.repoRoot])).rejects.toThrow("无法安全搁置未跟踪的符号链接");
    expect((await fsp.lstat(linkPath)).isSymbolicLink()).toBe(true);
    expect(await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).toBe("base\nlocal\n");
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("已有链接即使指向相同内容，也不能算作已恢复的未跟踪目录", async () => {
    const ctx = await initRepoAsync("restore-over-link");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const saver = new VcsShelveChangesSaver(runtime, "system shelf", "system");
    const notesPath = path.join(ctx.repoRoot, "notes");
    const target = path.join(ctx.userDataPath, "target");
    await fsp.mkdir(notesPath);
    await fsp.mkdir(target);
    await fsp.writeFile(path.join(notesPath, "local.txt"), "local\n", "utf8");
    await fsp.writeFile(path.join(target, "local.txt"), "local\n", "utf8");
    await saver.save([ctx.repoRoot]);
    const [saved] = await manager.listShelvedChangeListsAsync();
    await fsp.symlink(target, notesPath, process.platform === "win32" ? "junction" : "dir");

    expect((await manager.unshelveChangeListAsync(saved!.ref)).ok).toBe(false);
    expect((await fsp.lstat(notesPath)).isSymbolicLink()).toBe(true);
    expect(await manager.listShelvedChangeListsAsync()).toMatchObject([{ ref: saved!.ref, state: "restore-failed" }]);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("手动搁置与系统搁置应共用同一平台层存储，并可按 source 区分读取", async () => {
    const ctx = await initRepoAsync("shared-platform");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const manualSaver = new VcsShelveChangesSaver(runtime, "manual shelf", "manual");
    const systemSaver = new VcsShelveChangesSaver(runtime, "system shelf", "system");

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\nmanual\n", "utf8");
    await manualSaver.save([ctx.repoRoot]);

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\nupdate\n", "utf8");
    await systemSaver.save([ctx.repoRoot]);

    const allItems = await manager.listShelvedChangeListsAsync({ includeHidden: true, source: "all" });
    expect(allItems).toHaveLength(2);
    expect(new Set(allItems.map((item) => item.source))).toEqual(new Set(["manual", "system"]));
    expect(await manager.listShelvedChangeListsAsync({ source: "manual" })).toHaveLength(1);
    expect(await manager.listShelvedChangeListsAsync({ source: "system" })).toHaveLength(1);
    expect(manager.getShelfResourcesDirectory()).toContain(path.join("git", "shelves"));
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("手动搁置应只处理当前选择或当前更改列表，而不是整仓改动", async () => {
    const ctx = await initRepoAsync("manual-selection");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const changeListManager = new ChangeListManagerEx({
      userDataPath: ctx.userDataPath,
      repoRoot: ctx.repoRoot,
    });

    await fsp.writeFile(path.join(ctx.repoRoot, "feature.txt"), "feature base\n", "utf8");
    await gitMustAsync(ctx.repoRoot, ["add", "feature.txt"]);
    await gitMustAsync(ctx.repoRoot, ["commit", "-m", "add feature file"]);

    const featureList = changeListManager.addChangeList("功能改动", "功能线", { type: "feature" });
    const bugfixList = changeListManager.addChangeList("缺陷修复", "修复线", { type: "bugfix" });
    changeListManager.addUnversionedFiles(featureList, [{ path: "tracked.txt" }]);
    changeListManager.addUnversionedFiles(bugfixList, [{ path: "feature.txt" }]);
    changeListManager.assignChangedPaths(["tracked.txt", "feature.txt"]);

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\nfeature change\n", "utf8");
    await fsp.writeFile(path.join(ctx.repoRoot, "feature.txt"), "feature bugfix\n", "utf8");

    const selectedSaver = new VcsShelveChangesSaver(runtime, "manual selected", "manual");
    await selectedSaver.saveSelection(ctx.repoRoot, {
      selectedPaths: ["tracked.txt"],
      availablePaths: ["tracked.txt", "feature.txt"],
      targetChangeListId: featureList.getId(),
      targetChangeListName: featureList.getName(),
      changeListsEnabled: true,
    });

    expect((await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("base\n");
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("feature bugfix\n");

    let manualItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(manualItems).toHaveLength(1);
    expect(manualItems[0]?.originalChangeListName).toBeUndefined();

    await selectedSaver.load();
    expect(await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).toContain("feature change");
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("feature bugfix\n");

    const changeListSaver = new VcsShelveChangesSaver(runtime, "manual changelist", "manual");
    await changeListSaver.saveSelection(ctx.repoRoot, {
      selectedPaths: [],
      availablePaths: ["tracked.txt", "feature.txt"],
      targetChangeListId: bugfixList.getId(),
      targetChangeListName: bugfixList.getName(),
      changeListsEnabled: true,
    });

    expect((await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toContain("feature change");
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("feature base\n");

    manualItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(manualItems).toHaveLength(1);
    expect(manualItems[0]?.originalChangeListName).toBe("缺陷修复");

    await changeListSaver.load();
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toContain("feature bugfix");
    expect(changeListManager.getAffectedLists([{ path: "tracked.txt" }])[0]?.getId()).toBe(featureList.getId());
    expect(changeListManager.getAffectedLists([{ path: "feature.txt" }])[0]?.getId()).toBe(bugfixList.getId());
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("应按 changelist 维度生成 system shelf，并在 rollback / unshelve 后恢复文件归属", async () => {
    const ctx = await initRepoAsync("changelist-flow");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const changeListManager = new ChangeListManagerEx({
      userDataPath: ctx.userDataPath,
      repoRoot: ctx.repoRoot,
    });
    await fsp.writeFile(path.join(ctx.repoRoot, "feature.txt"), "feature base\n", "utf8");
    await gitMustAsync(ctx.repoRoot, ["add", "feature.txt"]);
    await gitMustAsync(ctx.repoRoot, ["commit", "-m", "add feature file"]);

    const featureList = changeListManager.addChangeList("功能改动", "功能线", { type: "feature" });
    const bugfixList = changeListManager.addChangeList("缺陷修复", "修复线", { type: "bugfix" });
    changeListManager.addUnversionedFiles(featureList, [{ path: "tracked.txt" }]);
    changeListManager.addUnversionedFiles(bugfixList, [{ path: "feature.txt" }]);
    changeListManager.assignChangedPaths(["tracked.txt", "feature.txt"]);

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\nfeature change\n", "utf8");
    await fsp.writeFile(path.join(ctx.repoRoot, "feature.txt"), "feature bugfix\n", "utf8");

    const saver = new VcsShelveChangesSaver(runtime, "system shelf", "system");
    await saver.save([ctx.repoRoot]);

    expect((await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("base\n");
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("feature base\n");

    const items = await new ShelveChangesManager(runtime).listShelvedChangeListsAsync({ source: "system" });
    expect(items).toHaveLength(2);
    expect(new Set(items.map((item) => item.originalChangeListName))).toEqual(new Set(["功能改动", "缺陷修复"]));

    await saver.load();

    expect((await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toContain("feature change");
    expect(await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).toContain("feature bugfix");
    expect(changeListManager.getAffectedLists([{ path: "tracked.txt" }])[0]?.getId()).toBe(featureList.getId());
    expect(changeListManager.getAffectedLists([{ path: "feature.txt" }])[0]?.getId()).toBe(bugfixList.getId());
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("partial unshelve 应只恢复选中文件，并在 remove-applied 策略下保留剩余 shelf 内容", async () => {
    const ctx = await initRepoAsync("partial-unshelve");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const changeListManager = new ChangeListManagerEx({
      userDataPath: ctx.userDataPath,
      repoRoot: ctx.repoRoot,
    });

    await fsp.writeFile(path.join(ctx.repoRoot, "feature.txt"), "feature base\n", "utf8");
    await gitMustAsync(ctx.repoRoot, ["add", "feature.txt"]);
    await gitMustAsync(ctx.repoRoot, ["commit", "-m", "add feature file"]);

    const featureList = changeListManager.addChangeList("功能改动", "功能线", { type: "feature" });
    const bugfixList = changeListManager.addChangeList("缺陷修复", "修复线", { type: "bugfix" });
    changeListManager.addUnversionedFiles(featureList, [{ path: "tracked.txt" }]);
    changeListManager.addUnversionedFiles(featureList, [{ path: "feature.txt" }]);
    changeListManager.assignChangedPaths(["tracked.txt", "feature.txt"]);

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\ntracked partial\n", "utf8");
    await fsp.writeFile(path.join(ctx.repoRoot, "feature.txt"), "feature partial\n", "utf8");
    await fsp.writeFile(path.join(ctx.repoRoot, "new.txt"), "new partial\n", "utf8");

    const saver = new VcsShelveChangesSaver(runtime, "partial shelf", "manual");
    await saver.saveSelection(ctx.repoRoot, {
      selectedPaths: ["tracked.txt", "feature.txt", "new.txt"],
      availablePaths: ["tracked.txt", "feature.txt", "new.txt"],
      targetChangeListId: featureList.getId(),
      targetChangeListName: featureList.getName(),
      changeListsEnabled: true,
    });

    expect((await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("base\n");
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("feature base\n");
    expect(await fsp.stat(path.join(ctx.repoRoot, "new.txt")).catch(() => null)).toBeNull();

    let items = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(items).toHaveLength(1);
    expect(new Set(items[0]?.paths || [])).toEqual(new Set(["tracked.txt", "feature.txt", "new.txt"]));

    const restoreRes = await manager.unshelveChangeListAsync(items[0]!.ref, {
      selectedPaths: ["tracked.txt", "new.txt"],
      targetChangeListId: bugfixList.getId(),
      removeAppliedFromShelf: true,
    });
    expect(restoreRes.ok).toBe(true);

    expect((await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toContain("tracked partial");
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("feature base\n");
    expect((await fsp.readFile(path.join(ctx.repoRoot, "new.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("new partial\n");
    expect(changeListManager.getAffectedLists([{ path: "tracked.txt" }])[0]?.getId()).toBe(bugfixList.getId());

    items = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(items).toHaveLength(1);
    expect(items[0]?.paths).toEqual(["feature.txt"]);

    const restoreRemainingRes = await manager.unshelveChangeListAsync(items[0]!.ref, {
      selectedPaths: ["feature.txt"],
      removeAppliedFromShelf: true,
    });
    expect(restoreRemainingRes.ok).toBe(true);
    expect((await fsp.readFile(path.join(ctx.repoRoot, "feature.txt"), "utf8")).replace(/\r\n/g, "\n")).toContain("feature partial");
    expect(await manager.listShelvedChangeListsAsync({ source: "manual" })).toHaveLength(0);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("仓库的差异显示配置不能让搁置补丁遗漏改动", async () => {
    const { repoRoot, userDataPath } = await initRepoAsync("diff-config");
    const runtime = createShelfRuntime(repoRoot, userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const saver = new VcsShelveChangesSaver(runtime, "backup", "manual");
    const binaryPath = path.join(repoRoot, "document.bin");
    const nestedPath = path.join(repoRoot, "nested", "note.txt");
    await fsp.mkdir(path.dirname(nestedPath));
    await fsp.writeFile(path.join(repoRoot, ".gitattributes"), "*.bin diff=document\n");
    await fsp.writeFile(binaryPath, Buffer.from([0, 1, 2]));
    await fsp.writeFile(nestedPath, "base\n");
    await gitMustAsync(repoRoot, ["add", ".gitattributes", "document.bin", "nested/note.txt"]);
    await gitMustAsync(repoRoot, ["commit", "-m", "add files"]);
    await gitMustAsync(repoRoot, ["config", "diff.noprefix", "true"]);
    await gitMustAsync(repoRoot, ["config", "diff.document.textconv", "git --version"]);
    await fsp.writeFile(binaryPath, Buffer.from([0, 3, 4]));
    await fsp.writeFile(nestedPath, "local edit\n");

    await saver.saveSelection(repoRoot, { selectedPaths: ["document.bin", "nested/note.txt"] });
    const [saved] = await manager.listShelvedChangeListsAsync();
    expect(saved?.paths).toEqual(expect.arrayContaining(["document.bin", "nested/note.txt"]));
    expect(await fsp.readFile(binaryPath)).toEqual(Buffer.from([0, 1, 2]));
    expect(await manager.unshelveChangeListAsync(saved!.ref)).toEqual({ ok: true });
    expect(await fsp.readFile(binaryPath)).toEqual(Buffer.from([0, 3, 4]));
    expect(await fsp.readFile(nestedPath, "utf8")).toContain("local edit");
    expect(await manager.listShelvedChangeListsAsync()).toHaveLength(0);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("清洗过滤器会丢弃工作区内容时，搁置必须在清理之前停止", async () => {
    const ctx = await initRepoAsync("lossy-filter");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const saver = new VcsShelveChangesSaver(runtime, "manual shelf", "manual");
    const trackedPath = path.join(ctx.repoRoot, "tracked.txt");
    const content = "base\nmodified\nprivate line\n";
    await fsp.writeFile(path.join(ctx.repoRoot, ".gitattributes"), "tracked.txt filter=strip\n", "utf8");
    await gitMustAsync(ctx.repoRoot, ["config", "filter.strip.clean", "sed /^private/d"]);
    await fsp.writeFile(trackedPath, content, "utf8");
    const gitDiff = await gitMustAsync(ctx.repoRoot, ["diff", "--no-ext-diff", "--no-textconv", "--", "tracked.txt"]);
    expect(gitDiff).toContain("+modified");
    expect(gitDiff).not.toContain("private line");

    await expect(saver.saveSelection(ctx.repoRoot, { selectedPaths: ["tracked.txt"] })).rejects.toThrow("已保留工作区");
    expect(await fsp.readFile(trackedPath, "utf8")).toBe(content);
    await gitMustAsync(ctx.repoRoot, ["config", "--unset", "filter.strip.clean"]);
    await expect(saver.saveSelection(ctx.repoRoot, { selectedPaths: ["tracked.txt"] })).resolves.toBeUndefined();
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("旧补丁未匹配到任何文件时，不得报成功或删除唯一备份", async () => {
    const { repoRoot, userDataPath } = await initRepoAsync("old-patch-no-match");
    const runtime = createShelfRuntime(repoRoot, userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const saver = new VcsShelveChangesSaver(runtime, "backup", "manual");
    const nestedPath = path.join(repoRoot, "nested", "note.txt");
    await fsp.mkdir(path.dirname(nestedPath));
    await fsp.writeFile(nestedPath, "base\n");
    await gitMustAsync(repoRoot, ["add", "nested/note.txt"]);
    await gitMustAsync(repoRoot, ["commit", "-m", "add file"]);
    await fsp.writeFile(nestedPath, "local edit\n");
    const oldPatch = await gitMustAsync(repoRoot, ["diff", "--no-prefix", "--binary", "--", "nested/note.txt"]);

    await saver.saveSelection(repoRoot, { selectedPaths: ["nested/note.txt"] });
    const [saved] = await manager.listShelvedChangeListsAsync();
    const patchPath = path.join(getShelvedRootDirectory(userDataPath, saved!.ref, repoRoot), "worktree.patch");
    await fsp.writeFile(patchPath, oldPatch, "utf8");

    expect((await manager.unshelveChangeListAsync(saved!.ref)).ok).toBe(false);
    expect((await manager.listShelvedChangeListsAsync())[0]?.state).toBe("restore-failed");
    expect(await fsp.readFile(patchPath, "utf8")).toBe(oldPatch);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("部分恢复失败后更换选择，仍应恢复新选文件的两层改动", async () => {
    const { repoRoot, userDataPath } = await initRepoAsync("partial-retry");
    const runtime = createShelfRuntime(repoRoot, userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const saver = new VcsShelveChangesSaver(runtime, "backup", "manual");
    const layeredPath = path.join(repoRoot, "layered.txt");
    const collisionPath = path.join(repoRoot, "collision.txt");
    const independentPath = path.join(repoRoot, "independent.txt");
    const base = "top\n1\n2\n3\n4\n5\n6\n7\n8\nbottom\n";
    const staged = base.replace("top", "staged top");
    const worktree = staged.replace("bottom", "working bottom");
    await fsp.writeFile(layeredPath, base);
    await gitMustAsync(repoRoot, ["add", "layered.txt"]);
    await gitMustAsync(repoRoot, ["commit", "-m", "add layered"]);
    await fsp.writeFile(path.join(repoRoot, "tracked.txt"), "staged A\n");
    await fsp.writeFile(layeredPath, staged);
    await gitMustAsync(repoRoot, ["add", "tracked.txt", "layered.txt"]);
    await fsp.writeFile(layeredPath, worktree);
    await fsp.writeFile(collisionPath, "saved C\n");
    await fsp.writeFile(independentPath, "saved D\n");

    await saver.saveSelection(repoRoot, { selectedPaths: ["tracked.txt", "layered.txt", "collision.txt", "independent.txt"] });
    const [saved] = await manager.listShelvedChangeListsAsync();
    await fsp.writeFile(collisionPath, "other C\n");
    const first = await manager.unshelveChangeListAsync(saved!.ref, { selectedPaths: ["tracked.txt", "collision.txt", "independent.txt"] });
    expect(first.ok).toBe(false);
    expect(await gitMustAsync(repoRoot, ["show", ":tracked.txt"])).toBe("staged A\n");
    expect(await gitMustAsync(repoRoot, ["show", ":layered.txt"])).toBe(base);
    expect(await fsp.readFile(collisionPath, "utf8")).toBe("other C\n");
    expect(await fsp.readFile(independentPath, "utf8")).toBe("saved D\n");
    expect((await manager.listShelvedChangeListsAsync())[0]?.paths.sort()).toEqual(["collision.txt", "layered.txt"]);

    await fsp.unlink(collisionPath);
    const retry = await manager.unshelveChangeListAsync(saved!.ref, { selectedPaths: ["layered.txt", "collision.txt"] });
    expect(retry).toEqual({ ok: true });
    expect(await gitMustAsync(repoRoot, ["show", ":layered.txt"])).toBe(staged);
    expect((await fsp.readFile(layeredPath, "utf8")).replace(/\r\n/g, "\n")).toBe(worktree);
    expect(await fsp.readFile(collisionPath, "utf8")).toBe("saved C\n");
    expect(await manager.listShelvedChangeListsAsync()).toHaveLength(0);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("应支持重命名、回收、恢复归档与彻底删除，并通过 includeHidden 暴露隐藏状态", async () => {
    const ctx = await initRepoAsync("archive-flow");
    const events: Array<{ type: string; ref: string; state?: string }> = [];
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath, {
      onChange(event) {
        events.push({ type: event.type, ref: event.ref, state: event.state });
      },
    });
    const manager = new ShelveChangesManager(runtime);
    const saver = new VcsShelveChangesSaver(runtime, "archive shelf", "manual");

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\narchive\n", "utf8");
    await saver.save([ctx.repoRoot]);

    const createdItem = (await manager.listShelvedChangeListsAsync({ source: "manual" }))[0];
    expect(createdItem).toBeDefined();
    const ref = createdItem!.ref;

    await manager.renameChangeListAsync(ref, "renamed shelf");
    let visibleItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(visibleItems[0]?.message).toBe("renamed shelf");

    await manager.recycleChangeListAsync(ref);
    visibleItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(visibleItems).toHaveLength(0);

    let hiddenItems = await manager.listShelvedChangeListsAsync({ source: "manual", includeHidden: true });
    expect(hiddenItems).toHaveLength(1);
    expect(hiddenItems[0]?.state).toBe("recycled");

    await manager.restoreArchivedChangeListAsync(ref);
    visibleItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(visibleItems).toHaveLength(1);
    expect(visibleItems[0]?.state).toBe("saved");
    expect(visibleItems[0]?.message).toBe("renamed shelf");

    await manager.deleteChangeListAsync(ref);
    visibleItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(visibleItems).toHaveLength(0);
    hiddenItems = await manager.listShelvedChangeListsAsync({ source: "manual", includeHidden: true });
    expect(hiddenItems).toHaveLength(1);
    expect(hiddenItems[0]?.state).toBe("deleted");

    await manager.restoreArchivedChangeListAsync(ref);
    visibleItems = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(visibleItems).toHaveLength(1);
    expect(visibleItems[0]?.state).toBe("saved");

    await manager.deleteChangeListAsync(ref, { permanently: true });
    expect(await manager.listShelvedChangeListsAsync({ source: "manual", includeHidden: true })).toHaveLength(0);

    expect(events.map((item) => item.type)).toEqual([
      "created",
      "saved",
      "renamed",
      "recycled",
      "restored-to-list",
      "deleted",
      "restored-to-list",
      "removed",
    ]);
    expect(events.at(-1)).toEqual(expect.objectContaining({ ref, type: "removed" }));
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("应支持导入外部 patch 文件，并在统一 shelf 平台中恢复", async () => {
    const ctx = await initRepoAsync("import-patch");
    const runtime = createShelfRuntime(ctx.repoRoot, ctx.userDataPath);
    const manager = new ShelveChangesManager(runtime);
    const patchPath = path.join(path.dirname(ctx.repoRoot), "imported-feature.patch");

    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\nimported line\n", "utf8");
    const patchText = await gitMustAsync(ctx.repoRoot, ["diff", "--binary"]);
    await fsp.writeFile(patchPath, patchText, "utf8");
    await fsp.writeFile(path.join(ctx.repoRoot, "tracked.txt"), "base\n", "utf8");

    const importRes = await manager.importPatchFilesAsync([patchPath]);
    expect(importRes.failed).toHaveLength(0);
    expect(importRes.imported).toHaveLength(1);

    const items = await manager.listShelvedChangeListsAsync({ source: "manual" });
    expect(items).toHaveLength(1);
    expect(items[0]?.message).toBe("imported feature");
    expect(items[0]?.paths).toEqual(["tracked.txt"]);

    const restoreRes = await manager.unshelveChangeListAsync(items[0]!.ref);
    expect(restoreRes.ok).toBe(true);
    expect((await fsp.readFile(path.join(ctx.repoRoot, "tracked.txt"), "utf8")).replace(/\r\n/g, "\n")).toBe("base\nimported line\n");
    expect(await manager.listShelvedChangeListsAsync({ source: "manual" })).toHaveLength(0);
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);

  it("导入的重命名补丁经三方合并后，新旧路径均不应被暂存", async () => {
    const { repoRoot, userDataPath } = await initRepoAsync("import-rename");
    const manager = new ShelveChangesManager(createShelfRuntime(repoRoot, userDataPath));
    const source = path.join(repoRoot, "tracked.txt");
    const renamed = path.join(repoRoot, "renamed.txt");
    const patchPath = path.join(path.dirname(repoRoot), "rename.patch");
    const base = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n";
    await fsp.writeFile(source, base);
    await gitMustAsync(repoRoot, ["commit", "-am", "rename base"]);
    await gitMustAsync(repoRoot, ["mv", "tracked.txt", "renamed.txt"]);
    await fsp.writeFile(renamed, base.replace("b\n", "local\n"));
    await gitMustAsync(repoRoot, ["add", "renamed.txt"]);
    await gitMustAsync(repoRoot, ["diff", "--cached", "--find-renames", "--full-index", `--output=${patchPath}`]);
    await gitMustAsync(repoRoot, ["restore", "--source=HEAD", "--staged", "--worktree", "--", "tracked.txt", "renamed.txt"]);
    await fsp.writeFile(source, base.replace("d\n", "remote\n"));
    await gitMustAsync(repoRoot, ["commit", "-am", "remote context change"]);

    const { imported } = await manager.importPatchFilesAsync([patchPath]);
    expect(imported).toHaveLength(1);
    expect(await manager.unshelveChangeListAsync(imported[0]!.ref)).toEqual({ ok: true });
    expect(await gitMustAsync(repoRoot, ["diff", "--cached", "--name-only"])).toBe("");
    expect(await gitMustAsync(repoRoot, ["status", "--porcelain"])).toBe(" D tracked.txt\n?? renamed.txt\n");
    expect((await fsp.readFile(renamed, "utf8")).replace(/\r\n/g, "\n")).toContain("local\nc\nremote\n");
  }, GIT_INTEGRATION_TEST_TIMEOUT_MS);
});
