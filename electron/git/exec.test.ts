import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";
import { execGitAsync, normalizeGitCommandTimeoutMs } from "./exec";
import { withIndexWriteLock } from "./indexWriteLock";

describe("Git 索引写入", () => {
  it("从仓库根和子目录并发暂存时保留每一项修改", async () => {
    const repo = await fsp.mkdtemp(path.join(os.tmpdir(), "git-index-queue-"));
    try {
      expect((await execGitAsync({ cwd: repo, argv: ["init"] })).ok).toBe(true);
      const dir = path.join(repo, "files");
      await fsp.mkdir(dir);
      const names = Array.from({ length: 20 }, (_, i) => `file-${i}.txt`);
      await Promise.all(names.map((name) => fsp.writeFile(path.join(dir, name), name)));
      const writes = await Promise.all(names.map((name, i) => execGitAsync(i % 2
        ? { cwd: dir, argv: ["--literal-pathspecs", "add", "--", name] }
        : { argv: ["-C", repo, "-c", "core.quotepath=false", "add", "--", "files/" + name] })));
      expect(writes.filter((result) => !result.ok)).toEqual([]);
      const index = await execGitAsync({ cwd: repo, argv: ["ls-files", "-z"] });
      expect(new Set(index.stdout.split("\0").filter(Boolean))).toEqual(new Set(names.map((name) => "files/" + name)));
    } finally {
      await fsp.rm(repo, { recursive: true, force: true });
    }
  }, 30_000);

  it("索引被占用时，查询和其他索引可用，排队写入可超时或取消", async () => {
    const repo = await fsp.mkdtemp(path.join(os.tmpdir(), "git-index-wait-"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    try {
      expect((await execGitAsync({ cwd: repo, argv: ["init"] })).ok).toBe(true);
      await fsp.writeFile(path.join(repo, "add"), "local");
      const dir = await fsp.realpath(path.join(repo, ".git"));
      const held = withIndexWriteLock(path.join(dir, "index"), 1000, undefined, () => gate);
      try {
        const write = { cwd: repo, argv: ["add", "--", "add"], timeoutMs: 200 };
        const regular = await execGitAsync(write);
        expect(regular.error).toContain("超时");
        const controller = new AbortController();
        const waiting = execGitAsync({ ...write, timeoutMs: 8000, signal: controller.signal });
        const alternate = await execGitAsync({ ...write, timeoutMs: 8000, envPatch: { GIT_INDEX_FILE: path.join(dir, "other-index") } });
        expect(alternate.ok, alternate.error).toBe(true);
        const read = await execGitAsync({ cwd: repo, argv: ["ls-files", "--", "add"] });
        expect(read).toMatchObject({ ok: true, stdout: "" });
        controller.abort();
        expect(await waiting).toMatchObject({ ok: false, error: "aborted" });
      } finally {
        release();
        await held;
      }
      const lock = path.join(dir, "index.lock");
      await fsp.writeFile(lock, "external owner");
      expect((await execGitAsync({ cwd: repo, argv: ["add", "add"] })).ok).toBe(false);
      expect(await fsp.readFile(lock, "utf8")).toBe("external owner");
    } finally {
      await fsp.rm(repo, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("git exec timeout", () => {
  it("普通 Git 命令应维持 30 分钟上限", () => {
    expect(normalizeGitCommandTimeoutMs(6 * 60 * 60_000)).toBe(30 * 60_000);
    expect(normalizeGitCommandTimeoutMs(6 * 60 * 60_000, false)).toBe(30 * 60_000);
  });

  it("显式长任务应允许 6 小时上限", () => {
    expect(normalizeGitCommandTimeoutMs(6 * 60 * 60_000, true)).toBe(6 * 60 * 60_000);
  });

  it("过小超时应提升到最小安全值", () => {
    expect(normalizeGitCommandTimeoutMs(1, false)).toBe(200);
  });
});

describe("Git 静默认证", () => {
  it("静默探测会保留 OpenSSH 的连接参数", async () => {
    const fixture = await fsp.mkdtemp(path.join(os.tmpdir(), "cf-ssh-options-"));
    try {
      const missingConfig = path.join(fixture, "ssh_config").replace(/\\/g, "/");
      const result = await execGitAsync({
        cwd: fixture,
        argv: ["ls-remote", "--heads", "--", "ssh://127.0.0.1:1/example"],
        envPatch: { GIT_SSH_COMMAND: undefined, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.sshCommand", GIT_CONFIG_VALUE_0: `ssh -F "${missingConfig}"` },
        silentAuth: true,
        timeoutMs: 8_000,
      });
      expect(result.ok).toBe(false);
      expect(result.stderr).toContain("ssh_config");
    } finally {
      await fsp.rmdir(fixture);
    }
  });

  it("普通命令仍能使用配置的凭证助手，静默命令不会调用它", async () => {
    const options = {
      argv: ["credential", "fill"],
      timeoutMs: 8_000,
      stdin: "protocol=https\nhost=credential-fixture.invalid\n\n",
      envPatch: {
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "credential.helper",
        GIT_CONFIG_VALUE_0: "",
        GIT_CONFIG_KEY_1: "credential.helper",
        GIT_CONFIG_VALUE_1: '!f() { printf "username=fixture\\npassword=fixture-only\\n"; }; f',
      },
    };
    const regular = await execGitAsync(options);
    expect(regular.ok).toBe(true);
    expect(regular.stdout).toContain("username=fixture");
    const silent = await execGitAsync({ ...options, silentAuth: true });
    expect(silent.ok).toBe(false);
    expect(silent.stdout).not.toContain("username=fixture");
  });
});
