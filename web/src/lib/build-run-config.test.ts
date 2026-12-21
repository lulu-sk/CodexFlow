import { describe, expect, it } from "vitest";

import type { BuildRunCommandConfig } from "@/types/host";

import {
  cloneBuildRunCommandConfig,
  createEmptyBuildRunCommandConfig,
  hasBuildRunCommand,
  normalizeBuildRunCommandDraft,
  applyBuildRunChange,
} from "./build-run-config";

/**
 * 中文说明：构造简单模式命令，便于测试读写逻辑。
 */
function createSimpleCommand(commandText: string): BuildRunCommandConfig {
  return {
    mode: "simple",
    commandText,
    cwd: "",
    env: [],
    backend: { kind: "system" },
  };
}

describe("build-run-config（Build/Run 配置辅助逻辑）", () => {
  it("空草稿会回落到默认简单模式配置", () => {
    expect(createEmptyBuildRunCommandConfig()).toEqual({
      mode: "simple",
      commandText: "",
      cwd: "",
      env: [],
      backend: { kind: "system" },
    });
    expect(cloneBuildRunCommandConfig(null)).toEqual(createEmptyBuildRunCommandConfig());
  });

  it("标准化简单模式草稿时会清理空白并折叠换行", () => {
    const normalized = normalizeBuildRunCommandDraft({
      mode: "simple",
      commandText: "  npm run build\r\n",
      cwd: "  ./web  ",
      env: [{ key: " A ", value: "1" }],
    }, false);

    expect(normalized).toEqual({
      mode: "simple",
      commandText: "npm run build",
      cwd: "./web",
      env: [{ key: " A ", value: "1" }],
      backend: { kind: "system" },
      cmd: undefined,
      args: undefined,
    });
  });

  it("标准化高级模式草稿时会提取 cmd 和 args", () => {
    const normalized = normalizeBuildRunCommandDraft({
      mode: "advanced",
      cmd: "  npm  ",
      args: [" run ", "", " dev "],
      backend: { kind: "wsl", distro: "Ubuntu" },
    }, true);

    expect(normalized).toEqual({
      mode: "advanced",
      cwd: "",
      env: [],
      backend: { kind: "wsl", distro: "Ubuntu" },
      commandText: undefined,
      cmd: "npm",
      args: ["run", "dev"],
    });
  });

  it("hasBuildRunCommand 只在存在有效命令时返回 true", () => {
    expect(hasBuildRunCommand(createSimpleCommand("npm run build"))).toBe(true);
    expect(hasBuildRunCommand(createSimpleCommand("   "))).toBe(false);
    expect(hasBuildRunCommand({ mode: "advanced", cmd: "node", args: [], env: [], backend: { kind: "system" } })).toBe(true);
    expect(hasBuildRunCommand({ mode: "advanced", cmd: "   ", args: [], env: [], backend: { kind: "system" } })).toBe(false);
  });

  it("联动局部调整命令、后端与环境变量时保留未指定的值", () => {
    const before = applyBuildRunChange(null, { op: "run", cmd: "node", args: ["demo.js"], cwd: "src",
      env: { KEEP: "a", OLD: "b" }, backend: "wsl", distro: "demo" });
    const next = applyBuildRunChange(before, { op: "run", env: { OLD: null, NEW: "" }, cwd: "" });
    expect(next).toMatchObject({ mode: "advanced", cmd: "node", args: ["demo.js"], cwd: "", backend: { kind: "wsl", distro: "demo" },
      env: [{ key: "KEEP", value: "a" }, { key: "NEW", value: "" }] });
    expect(before.env?.[1].key).toBe("OLD");
    const simple = applyBuildRunChange(next, { op: "run", command: "one\r\ntwo", backend: "system" });
    expect(simple).toMatchObject({ mode: "simple", commandText: "one\ntwo", backend: { kind: "system" } });
    expect(simple.args).toBeUndefined();
    expect(() => applyBuildRunChange(simple, { op: "run", args: [] })).toThrow("advanced");
    expect(() => applyBuildRunChange(null, { op: "run", cwd: "src" })).toThrow("Missing");
  });
});
