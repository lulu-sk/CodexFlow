import { describe, expect, it } from "vitest";
import { execGitAsync, normalizeGitCommandTimeoutMs } from "./exec";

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
