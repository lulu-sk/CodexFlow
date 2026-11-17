import { execFile } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  parseGeminiCliVersion,
  resolveGeminiExternalEditorShortcut,
  resolveGeminiExternalEditorShortcutFromVersion,
} from "./version";

vi.mock("node:child_process", async (importOriginal) => ({ ...await importOriginal<typeof import("node:child_process")>(), execFile: vi.fn() }));

describe("Gemini CLI 版本快捷键策略", () => {
  it("连续新建相同环境只启动一次版本探测，不同命令独立探测", async () => {
    const pending = new Map<string, (error: null, output: string, stderr: string) => void>();
    vi.mocked(execFile).mockImplementation(((file: string, args: string[], _options: unknown, done: (error: null, output: string, stderr: string) => void) => {
      pending.set([file, ...args].join(" ").includes("@0.37.0") ? "old" : "new", done);
    }) as any);
    const options = { terminal: "pwsh", startupCmd: "npx @google/gemini-cli@0.37.0" };
    const first = resolveGeminiExternalEditorShortcut(options);
    const second = resolveGeminiExternalEditorShortcut({ ...options, startupCmd: options.startupCmd + " --resume example" });
    const third = resolveGeminiExternalEditorShortcut({ ...options, startupCmd: "npx @google/gemini-cli@0.38.0" });
    expect(execFile).toHaveBeenCalledTimes(2);
    pending.get("old")!(null, "0.37.0", "");
    pending.get("new")!(null, "0.38.0", "");
    expect((await Promise.all([first, second, third])).map(result => result.shortcut)).toEqual(["ctrlX", "ctrlX", "ctrlG"]);
  });

  it("从版本输出中提取版本号", () => {
    expect(parseGeminiCliVersion("0.37.0")).toBe("0.37.0");
    expect(parseGeminiCliVersion("gemini-cli v0.38.0-preview.0")).toBe("0.38.0-preview.0");
  });

  it("0.38.0 起使用 Ctrl+G，旧版本使用 Ctrl+X", () => {
    expect(resolveGeminiExternalEditorShortcutFromVersion("0.37.0")).toBe("ctrlX");
    expect(resolveGeminiExternalEditorShortcutFromVersion("0.38.0-preview.0")).toBe("ctrlG");
    expect(resolveGeminiExternalEditorShortcutFromVersion("0.38.0")).toBe("ctrlG");
    expect(resolveGeminiExternalEditorShortcutFromVersion("0.44.0")).toBe("ctrlG");
    expect(resolveGeminiExternalEditorShortcutFromVersion("")).toBe("auto");
  });
});
