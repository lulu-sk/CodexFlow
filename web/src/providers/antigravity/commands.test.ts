import { describe, expect, it } from "vitest";
import { buildAntigravityResumeStartupCmd, resolveAntigravityStartupCmd } from "./commands";

describe("Antigravity commands", () => {
  it("空命令回退为 agy", () => {
    expect(resolveAntigravityStartupCmd("")).toBe("agy");
    expect(resolveAntigravityStartupCmd("  agy --flag  ")).toBe("agy --flag");
  });

  it("按终端构造 --conversation 启动命令", () => {
    expect(buildAntigravityResumeStartupCmd({ cmd: "agy", terminalMode: "wsl", conversationId: "conv-1" })).toBe("agy --conversation 'conv-1'");
    expect(buildAntigravityResumeStartupCmd({ cmd: "agy", terminalMode: "pwsh", conversationId: "conv-1" })).toBe("& 'agy' '--conversation' 'conv-1'");
    expect(buildAntigravityResumeStartupCmd({ cmd: "agy", terminalMode: "cmd", conversationId: "conv-1" })).toBe("agy --conversation conv-1");
  });

  it("私有 gemini_dir 中的会话带上 --gemini_dir，默认 .gemini 目录不带", () => {
    const privateFile = "C:\\Users\\demo\\.cc-switch\\agy\\p1\\antigravity-cli\\conversations\\conv-1.db";
    expect(buildAntigravityResumeStartupCmd({ cmd: "agy", terminalMode: "cmd", conversationId: "conv-1", filePath: privateFile }))
      .toBe("agy --gemini_dir=C:\\Users\\demo\\.cc-switch\\agy\\p1 --conversation conv-1");
    expect(buildAntigravityResumeStartupCmd({ cmd: "agy", terminalMode: "wsl", conversationId: "conv-1", filePath: privateFile })).toBe("agy --conversation 'conv-1'");
    expect(buildAntigravityResumeStartupCmd({ cmd: "agy", terminalMode: "pwsh", conversationId: "conv-1", filePath: "C:\\Users\\demo\\.gemini\\antigravity-cli\\brain\\conv-1\\x.jsonl" }))
      .toBe("& 'agy' '--conversation' 'conv-1'");
  });
});
