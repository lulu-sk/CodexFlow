import { describe, expect, it } from "vitest";
import {
  buildGitCapabilityState,
  isGitVersionAtLeast,
  parseGitVersionOutput,
} from "./git-capabilities";

describe("git capabilities", () => {
  it("应解析带平台后缀的 git version 输出", () => {
    expect(parseGitVersionOutput("git version 2.39.3.windows.1")).toEqual({
      major: 2,
      minor: 39,
      patch: 3,
    });
    expect(parseGitVersionOutput("git version 2.43.0")).toEqual({
      major: 2,
      minor: 43,
      patch: 0,
    });
  });

  it("应按 major/minor/patch 顺序比较版本", () => {
    expect(isGitVersionAtLeast({ major: 2, minor: 13, patch: 0 }, { major: 2, minor: 13, patch: 0 })).toBe(true);
    expect(isGitVersionAtLeast({ major: 2, minor: 13, patch: 1 }, { major: 2, minor: 13, patch: 0 })).toBe(true);
    expect(isGitVersionAtLeast({ major: 2, minor: 12, patch: 9 }, { major: 2, minor: 13, patch: 0 })).toBe(false);
    expect(isGitVersionAtLeast(null, { major: 2, minor: 13, patch: 0 })).toBe(false);
  });

  it("应按当前 Git 版本生成能力状态", () => {
    expect(buildGitCapabilityState("git version 2.39.3.windows.1")).toEqual({
      stashPushPathspecSupported: true,
      pathspecFromFileSupported: true,
      configuredHooksSupported: false,
      fetchNoWriteHeadSupported: true,
      pushUrlOverrideSupported: false,
    });
    expect(buildGitCapabilityState("git version 2.12.9")).toEqual({
      stashPushPathspecSupported: false,
      pathspecFromFileSupported: false,
      configuredHooksSupported: false,
      fetchNoWriteHeadSupported: false,
      pushUrlOverrideSupported: false,
    });
    expect(buildGitCapabilityState("unknown")).toEqual({
      stashPushPathspecSupported: false,
      pathspecFromFileSupported: false,
      configuredHooksSupported: false,
      fetchNoWriteHeadSupported: false,
      pushUrlOverrideSupported: undefined,
    });
    expect(buildGitCapabilityState("git version 2.45.9").pushUrlOverrideSupported).toBe(false);
    expect(buildGitCapabilityState("git version 2.28.9").fetchNoWriteHeadSupported).toBe(false);
    expect(buildGitCapabilityState("git version 2.29.0").fetchNoWriteHeadSupported).toBe(true);
    expect(buildGitCapabilityState("git version 2.46.0").pushUrlOverrideSupported).toBe(true);
    expect(buildGitCapabilityState("git version 2.54.0").configuredHooksSupported).toBe(true);
  });
});
