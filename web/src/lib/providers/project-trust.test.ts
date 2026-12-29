// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { isGeminiEmptyPrompt } from "./gemini-footer";
import { projectTrust } from "./project-trust";
import type { BuiltInAgentProviderId } from "./ids";

const directory = "/sample/project";
const menus: Record<BuiltInAgentProviderId, string[]> = {
  codex: ["Folder access", directory, "Trust this folder? Codex can read, edit, and run files here, subject to your permission settings.",
    "Folder settings can run code automatically, even without a model request. Continue only if you trust these files.",
    "Your trust decision will be saved.", "› 1. Trust and continue", "2. Back to Agent Command Center", "enter continue · esc back · ctrl+c quit"],
  claude: ["──────────", "Trust this folder?", directory, "Files here can run code without asking.",
    "Learn more: https://code.claude.com/docs/en/permissions", "❯ No, exit", "Yes, I trust this folder", "enter to confirm · esc to cancel"],
  gemini: ["╭──────────╮", "│ Do you trust the files in this folder? │", "│ │",
    "│ Trusting a folder allows Gemini CLI to load its local configurations, including custom commands, hooks, │",
    "│ MCP servers, agent skills, and settings. These configurations could execute code on your behalf or │",
    "│ change the behavior of the CLI. │", "│ ● 1. Trust folder (project) │", "│   2. Trust parent folder (sample) │",
    "│   3. Don't trust │", "╰──────────╯"],
  antigravity: ["Accessing workspace:", directory, "Do you trust the contents of this project?",
    "Antigravity CLI requires permission to read, edit, and execute files here.", "> Yes, I trust this folder", "No, exit", "↑/↓ Navigate · enter Confirm"],
  grok: ["Do you trust the contents of this directory?", directory, "Grok Build may run or modify contents in this directory,",
    "posing security risks.", "Yes, proceed                 y", "No, quit                     n", "Grok Build  1.0.116"],
};

it.each([["codex", "\r"], ["claude", "\x1b[B\r"], ["gemini", "\r"], ["antigravity", "\r"], ["grok", "y"]] as const)(
  "%s 只允许目标目录完整、选项不变的原生菜单", (provider, keys) => {
    const lines = menus[provider];
    expect(projectTrust(provider, lines, directory)).toEqual({ kind: "trust", keys });
    expect(projectTrust(provider, lines, "/other/project")).toEqual({ kind: "manual" });
    expect(projectTrust(provider, lines.slice(0, -1), directory)?.kind).not.toBe("trust");
    expect(projectTrust(provider, [...lines, "❯ 1. Yes"], directory)?.kind).not.toBe("trust");
    expect(projectTrust(provider, [lines[0], directory, lines.at(-1)!], directory)?.kind).not.toBe("trust");
  });

it("不放行扩大信任范围、受限模式或选中项发生变化的菜单", () => {
  const codex = [...menus.codex];
  codex.splice(2, 0, "Trusting will apply to the repository root:", "/sample");
  expect(projectTrust("codex", codex, directory)?.kind).toBe("manual");
  expect(projectTrust("codex", ["Folder access", directory, "› 1. Open restricted"], directory)?.kind).toBe("restricted");
  const claude = menus.claude.map(row => row.replace("Yes, I trust this folder", "Yes, I trust this folder and its repository"));
  expect(projectTrust("claude", claude, directory)?.kind).toBe("manual");
  const gemini = menus.gemini.map(row => row.replace("● 1.", "1.").replace("2. Trust", "● 2. Trust"));
  expect(projectTrust("gemini", gemini, directory)?.kind).toBe("manual");
  const warning = [...menus.gemini];
  warning.splice(-4, 0, "│ ⚠ Security Warnings: │");
  expect(projectTrust("gemini", warning, directory)?.kind).toBe("manual");
});

it("Claude 允许窄屏路径折行；实际路径截断或之前的信任菜单不能触发按键", () => {
  const lines = [...menus.claude];
  lines[4] = lines[4].replaceAll(" ", "\u00a0");
  lines.splice(2, 1, "│ /sample/pro", "│ ject");
  expect(projectTrust("claude", lines, directory)?.kind).toBe("trust");
  expect(projectTrust("claude", [...lines, "──────────", "❯", "──────────", "? for shortcuts"], directory)).toBeUndefined();
  lines.splice(3, 1);
  expect(projectTrust("claude", lines, directory)?.kind).toBe("manual");
});

it("Claude 外置工作树核对主仓库和启动路径，缺行或扩大到上级目录不代按", () => {
  const lines = [menus.claude[0], "Trust this repository?", "/sample/main", "Opened from " + directory,
    ...menus.claude.slice(3, -2), "Yes, I trust this repository", menus.claude.at(-1)!];
  expect(projectTrust("claude", lines, directory, "/sample/main")).toEqual({ kind: "trust", keys: "\x1b[B\r" });
  expect(projectTrust("claude", lines, directory, "/sample/other")?.kind).toBe("manual");
  expect(projectTrust("claude", lines, directory)?.kind).toBe("manual");
  expect(projectTrust("claude", lines, "/sample/other", "/sample/main")?.kind).toBe("manual");
  lines[2] = "/sample";
  expect(projectTrust("claude", lines, directory, "/sample")?.kind).toBe("manual");
});

it("Gemini 重启后不再确认旧菜单，受限页脚不能因出现空框而误放行", () => {
  const lines = [...menus.gemini, "Gemini CLI is restarting to apply the trust changes..."];
  expect(projectTrust("gemini", lines, directory)).toBeUndefined();
  lines.push(">   Type your message or @path/to/file", "workspace (/directory)    sandbox   /model");
  expect(projectTrust("gemini", [...lines, "project   untrusted  Auto"], directory)?.kind).toBe("restricted");
  expect(projectTrust("gemini", [...lines, "project   no sandbox  Auto"], directory)).toBeUndefined();
});

const geminiPrompt = ["▄▄▄▄▄", ">   Type your message or @path/to/file", "▀▀▀▀▀"];

it("Gemini 的 Vim 状态没有表头，模式不符或缺列时不能把目录名当成沙箱状态", () => {
  const insert = " >   Press 'Esc' for NORMAL mode.";
  const normal = " >   Press 'i' for INSERT mode.";
  const lines = ["▄▄▄▄▄", insert, "▀▀▀▀▀", "         workspace (/directory)  sandbox  /model"];
  const trusted = "[INSERT]  demo  no sandbox  Auto (Gemini 3)";
  expect(projectTrust("gemini", [...lines, trusted], directory)).toBeUndefined();
  expect(projectTrust("gemini", [...lines, "[INSERT]  no sandbox  untrusted  Auto (Gemini 2.5)"], directory)?.kind).toBe("restricted");
  for (const value of ["[INSERT]  no sandbox  untrusted", "[NORMAL]  demo  no sandbox  Auto", "demo  no sandbox  Auto"])
    expect(projectTrust("gemini", [...lines, value], directory)?.kind).toBe("unknown");
  expect(projectTrust("gemini", [...menus.gemini, normal, "sandbox /model", "[NORMAL]  no sandbox  Auto"], directory)?.kind).toBe("unknown");
  expect(isGeminiEmptyPrompt(normal, "NORMAL")).toBe(false);
  expect(isGeminiEmptyPrompt(" > Press 'Esc' for NORMAL mode.", "INSERT")).toBe(false);
});

it("Gemini 只按沙箱列判断是否受限，忽略目录、分支、额外列和末尾省略号", () => {
  const lines = [...geminiPrompt, "workspace (/directory)   branch   sandbox   /model   context   quota   memory"];
  expect(projectTrust("gemini", [...lines, "demo   main   untrusted   Auto   0% used   1%   100 MB   …"], directory)?.kind).toBe("restricted");
  for (const state of ["no sandbox", "current process", "all tools"])
    expect(projectTrust("gemini", [...lines, "untrusted   untrusted   " + state + "   Auto   0% used   1%   100 MB"], directory)).toBeUndefined();
  expect(projectTrust("gemini", [...geminiPrompt, "/model   sandbox", "Auto   untrusted"], directory)?.kind).toBe("restricted");
  expect(projectTrust("gemini", [...geminiPrompt, "sandbox /model", "untrusted  Auto (Gemini 3)"], directory)?.kind).toBe("restricted");
  expect(projectTrust("gemini", [...geminiPrompt, "sandbox /model", "untrusted  gemma-4-31b-it"], directory)?.kind).toBe("restricted");
  for (const model of ["my-tuned-model", "Auto (other)"]) {
    expect(projectTrust("gemini", [...geminiPrompt, "sandbox /model", "no sandbox  " + model], directory)).toBeUndefined();
    expect(projectTrust("gemini", [...geminiPrompt, "sandbox /model", "untrusted  " + model], directory)?.kind).toBe("restricted");
  }
});

it("Gemini 无真彩时空行分隔的模式栏仍需核对沙箱，缺列、错位或未绘制时转人工", () => {
  for (const mode of ["auto-accept edits Shift+Tab to plan", "plan Shift+Tab to manual"]) {
    const lines = ["──────", mode, "  ", "", geminiPrompt[1], "  "];
    for (const footer of [[], ["workspace  branch", "demo  main  …"], ["workspace  sandbox", "no sandbox  other  …"],
      ["workspace  sandbox", "no sandbox  …"], ["workspace  sandbox", "demo  no sandbox"]])
      expect(projectTrust("gemini", [...lines, ...footer], directory)?.kind).toBe("unknown");
    expect(projectTrust("gemini", [...lines, "workspace  sandbox", "demo  untrusted  …"], directory)?.kind).toBe("restricted");
    expect(projectTrust("gemini", [...lines, "workspace  sandbox", "demo  no sandbox  …"], directory)).toBeUndefined();
  }
});

it("Gemini 只有当前空框的页脚不明确时转人工，旧空框不影响新菜单", () => {
  const narrow = [...geminiPrompt, "workspace (/directory)  branch  sandbox"];
  expect(projectTrust("gemini", [...narrow, "demo  main  untrusted  …"], directory)?.kind).toBe("restricted");
  expect(projectTrust("gemini", [...narrow, "demo  main  no sandbox  …"], directory)).toBeUndefined();
  expect(projectTrust("gemini", [...geminiPrompt, "workspace (/directory)  branch", "demo  main  …"], directory)?.kind).toBe("unknown");
  for (const footer of [[], ["sandbox   /model"], ["/model", "Auto"], ["sandbox   /model", "other   Auto"],
    ["workspace   sandbox   /model", "no sandbox   Auto"], ["sandbox   sandbox   /model", "no sandbox   untrusted   Auto"]])
    expect(projectTrust("gemini", [...geminiPrompt, ...footer], directory)?.kind).toBe("unknown");
  expect(projectTrust("gemini", ["YOLO Ctrl+Y", "", geminiPrompt[1], "", "/model", "Auto"], directory)?.kind).toBe("unknown");
  expect(projectTrust("gemini", [geminiPrompt[1], "", "/model", "Auto"], directory)?.kind).toBe("unknown");
  expect(projectTrust("gemini", [...geminiPrompt, ...menus.gemini], directory)?.kind).toBe("trust");
  expect(projectTrust("gemini", [geminiPrompt[1]], directory)).toBeUndefined();
});
