// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { composeInputText, inputTrigger, insertInputSkill, sessionCommands } from "./input-actions";
import { codexSkillMatches } from "./codex-skill-search";
import { Layers } from "lucide-react";
import { agentPromptReady, readPlanMode, sendNativeModelCommand } from "./model-terminal";
import type { BuiltInAgentProviderId } from "./ids";

it("Codex 技能可用大写、括号和多词查询，排除金额，后输入的引用优先", () => {
  expect(inputTrigger("内容（$SU", "codex")).toMatchObject({ page: "skills", query: "SU", start: 3, end: 6 });
  expect(inputTrigger("$Super Work", "codex")?.query).toBe("Super Work");
  expect(inputTrigger("$SU @src", "codex")?.page).toBe("ref");
  expect(inputTrigger("$SU /plan", "codex")?.page).toBe("actions");
  expect(inputTrigger("$SU", "claude")).toBeUndefined();
  for (const text of ["$25", "$１２，０００", "$ test", "a$SU"]) expect(inputTrigger(text, "codex")).toBeUndefined();
});

it("补全保留前文、后缀和分隔符，光标不跳到文末", () => {
  for (const provider of ["claude", "antigravity", "grok", "codex"]) {
    const marker = provider === "codex" ? "$" : "/";
    const before = marker + "first 之前\n";
    const skill = marker + "tools:review";
    const left = before + skill;
    expect(insertInputSkill(provider, skill, before, " 之后")).toEqual({ draft: left + " 之后", caret: left.length + 1 });
    expect(insertInputSkill(provider, skill, before, "\n之后")).toEqual({ draft: left + "\n之后", caret: left.length });
    expect(insertInputSkill(provider, skill, "123", "之后")?.draft).toBe("123 " + skill + " 之后");
  }
  expect(insertInputSkill("claude", "/second", "任务，", "")?.draft).toBe("任务，/second ");
  expect(insertInputSkill("grok", "/second", "任务，", "")?.draft).toBe("任务， /second ");
});

it("Gemini 保留已有命令，路径和注释不占用命令位置", () => {
  for (const prefix of ["/first ", "  /tools:review 参数\n", "/plan "])
    expect(insertInputSkill("gemini", "/second", prefix, "")).toBeUndefined();
  for (const prefix of ["/src/file ", "// 注释 ", "/* 内容 */ "])
    expect(insertInputSkill("gemini", "/second", prefix, "")?.draft).toBe("/second " + prefix);
});

it("附件不改变普通文本、路径、普通终端和 Codex 的拼接顺序", () => {
  for (const provider of ["terminal", "codex", undefined])
    expect(composeInputText(provider, "/first /second", "附件")).toBe("附件\n\n/first /second");
  for (const text of ["/src/file", "内容 /first", "// 注释", "/* 内容 */"])
    expect(composeInputText("claude", text, "附件")).toBe("附件\n\n" + text);
  expect(composeInputText("gemini", "  /tools:review 参数  ", "@image.png")).toBe("/tools:review 参数\n\n@image.png");
});

it("Codex 按词首和间距排序，支持目录别名和路径，不按介绍或来源匹配", () => {
  const items = [
    { name: "Sum Work", skill: "$sum-work" },
    { name: "超级工作", skill: "$super-work", skillPath: "repo/skills/group/alias/SKILL.md" },
    { name: "Visualize", skill: "$visualize:visualize" },
    { name: "Other", skill: "$other", searchText: "su", hint: "SU" },
  ].map(item => ({ ...item, icon: Layers }));
  expect(codexSkillMatches(items, "SU")).toEqual([items[0], items[1], items[2]]);
  expect(codexSkillMatches(items, "sw")).toEqual([items[0], items[1]]);
  for (const term of ["超级", "alias", "group/alias", "group\\alias", "s*per"])
    expect(codexSkillMatches(items, term)).toEqual([items[1]]);
  expect(codexSkillMatches(items, "uw")).toEqual([]);
  expect(codexSkillMatches(items, "*")).toEqual([]);
});

it("行内触发只替换当前词，跳过变量、金额、路径和邮箱", () => {
  expect(inputTrigger("读 @Build Report")?.query).toBe("Build Report");
  expect(inputTrigger("(@/Quick Panels")).toMatchObject({ page: "files", query: "Quick Panels", start: 1 });
  expect(inputTrigger("@file $SU", "codex")?.page).toBe("skills");
  expect(inputTrigger("@file /status", "codex")?.page).toBe("actions");
  expect(inputTrigger("@file，$review", "claude")).toMatchObject({ page: "skills", query: "review", start: 6 });
  expect(inputTrigger("@file（/status", "codex")).toMatchObject({ page: "actions", start: 6 });
  expect(inputTrigger("$SU，@file", "codex")).toMatchObject({ page: "ref", start: 4 });
  expect(inputTrigger("@file\nnext")).toBeUndefined();
  expect(inputTrigger("内容 @/src")).toMatchObject({ page: "files", directory: true, query: "src", start: 3, end: 8 });
  expect(inputTrigger("内容，$review")?.page).toBe("skills");
  expect(inputTrigger("/stats")?.page).toBe("actions");
  expect(inputTrigger("/tools:review")).toMatchObject({ page: "actions", query: "tools:review" });
  for (const value of ["$HOME", "${name}", "$25", "/src/file", "name@example.com", "https://example.org"]) expect(inputTrigger(value)).toBeUndefined();
});

const cases: [BuiltInAgentProviderId, string, string, string[], string[], string, string][] = [
  ["codex", "/status", "/compact", ["─────"], ["? for shortcuts"], "› ", "Ask Codex to do anything"],
  ["claude", "/context", "/compact", ["─────"], ["─────", "? for shortcuts"], "❯ ", ""],
  ["gemini", "/stats", "/compress", ["Shift+Tab to accept edits", "─────"], ["─────", "sandbox /model"], "> ", "Type your message or @path/to/file"],
  ["antigravity", "/context", "/compact", ["─────"], ["─────", "? for shortcuts"], "> ", "Auto mode: edits & safe commands auto-approved (shift+tab to cycle)"],
  ["grok", "/context", "/compact", ["┌─────┐"], ["└───── Demo ─┘"], "│ > ", ""],
];

it.each(cases)("%s 切换前复核模式，切换后等待真实回显", async (provider, _status, _compact, before, after, prefix, placeholder) => {
  vi.useFakeTimers();
  try {
    const keys: string[] = [];
    /** 在输入框上方保留旧计划消息，避免误判。 */
    function screen(on: boolean, command = "") {
      const top = provider === "gemini" && on ? ["plan Shift+Tab to manual", "─────"] : before;
      const bottom = provider === "grok" ? [on ? "└───── Demo · plan ─┘" : "└───── Demo ─┘", "Shift+Tab:mode"]
        : on && provider === "claude" ? ["─────", "⏸ plan mode on (shift+tab to cycle)"]
        : on && provider === "codex" ? ["? for shortcuts   Plan mode (shift+tab to cycle)"] : after;
      const value = command || (on && provider === "antigravity" ? "Plan mode: research & plan only (shift+tab to cycle)" : placeholder);
      return { startAbsY: 0, cursorAbsY: top.length + 1, cursorX: 2,
        lines: ["Plan mode (shift+tab to cycle)", ...top, prefix + value + (provider === "grok" ? " │" : ""), ...bottom] };
    }
    const off = readPlanMode(screen(false), provider);
    expect(off).toBe(provider === "antigravity" ? "auto" : "normal");
    expect(readPlanMode(screen(true), provider)).toBe("plan");
    expect(readPlanMode(screen(true, "draft"), provider)).toBeUndefined();
    expect(await sendNativeModelCommand(provider, "/plan", () => screen(true), k => keys.push(k), undefined, off)).toBe(false);
    expect(keys).toEqual([]);
    for (const entering of [true, false]) {
      keys.length = 0;
      const shortcut = !entering || provider === "antigravity";
      const sent = sendNativeModelCommand(provider, "/plan", () => !keys.length ? screen(!entering)
        : !shortcut && keys.length === 1 ? screen(false, "/plan") : screen(entering), k => keys.push(k), undefined, entering ? off : "plan");
      await vi.runAllTimersAsync();
      expect(await sent).toBe(true);
      expect(keys).toEqual(shortcut ? ["\x1b[Z"] : ["/plan", "\r"]);
    }
    keys.length = 0;
    const stuck = sendNativeModelCommand(provider, "/plan", () => screen(true), k => keys.push(k), undefined, "plan");
    await vi.runAllTimersAsync();
    expect(await stuck).toBe(false);
    expect(keys).toEqual(["\x1b[Z"]);
  } finally { vi.useRealTimers(); }
});

it("Antigravity 逐步核对中间态，重复帧或用户打断时不连按", async () => {
  vi.useFakeTimers();
  try {
    const edits = "Accept-edits mode: file edits auto-approved";
    const auto = "Auto mode: edits & safe commands auto-approved";
    const plan = "Plan mode: research & plan only";
    for (const interrupted of [true, false]) {
      const keys: string[] = [];
      const frames = interrupted ? ["", edits, edits] : ["", edits, edits, auto, auto, plan];
      const sent = sendNativeModelCommand("antigravity", "/plan", () => {
        const mode = frames.shift();
        if (mode === undefined) return null;
        return { startAbsY: 0, cursorAbsY: 1, cursorX: 2,
          lines: ["─────", mode ? "> " + mode + " (shift+tab to cycle)" : ">", "─────", "? for shortcuts"] };
      }, k => keys.push(k), undefined, "normal");
      await vi.runAllTimersAsync();
      expect(await sent).toBe(!interrupted);
      expect(keys).toEqual(Array(interrupted ? 2 : 3).fill("\x1b[Z"));
    }
  } finally { vi.useRealTimers(); }
});

it("Antigravity 只有光标位于 /skills 末尾并选中该命令时才接受灰色补全", async () => {
  vi.useFakeTimers();
  try {
    for (const cursorX of [9, 16]) {
      const keys: string[] = [];
      const sent = sendNativeModelCommand("antigravity", "/skills", () => ({
        lines: keys.length ? ["> /skills reload", "> /skills  List available skills", "enter Select"] : ["─────", ">", "─────", "? for shortcuts"],
        startAbsY: 0, cursorAbsY: keys.length ? 0 : 1, cursorX,
      }), key => keys.push(key));
      await vi.runAllTimersAsync();
      expect(await sent).toBe(cursorX === 9);
      expect(keys).toEqual(cursorX === 9 ? ["/skills", "\r"] : ["/skills"]);
    }
  } finally { vi.useRealTimers(); }
});

it.each(cases)("%s 仅投递当前引擎支持的会话命令，完整回显后回车一次", async (provider, status, compact, before, after, prefix, placeholder) => {
  vi.useFakeTimers();
  try {
    const commands = [status, compact, provider === "grok" ? "/mcps" : "/mcp", "/skills"];
    if (provider === "claude") commands.push("/fast");
    expect(Object.values(sessionCommands(provider))).toEqual(["/plan", ...commands]);
    const keys: string[] = [];
    /** 模拟引擎只回显本次输入的命令。 */
    const screen = (value: string) => ({ startAbsY: 0, cursorAbsY: before.length, cursorX: 2,
      lines: [...before, prefix + value + (provider === "grok" ? " │" : ""), ...after] });
    expect(agentPromptReady(screen("draft"), provider)).toBe(false);
    for (const command of commands) {
      keys.length = 0;
      const sent = sendNativeModelCommand(provider, command, () => screen(keys[0] || placeholder), key => keys.push(key));
      await vi.runAllTimersAsync();
      expect(await sent).toBe(true);
      expect(keys).toEqual([command, "\r"]);
    }
    keys.length = 0;
    for (const command of ["/unknown", "/plan", "/plan\r", "/skills reload", provider === "grok" ? "/mcp" : "/mcps",
      provider === "claude" ? "/fast on" : "/fast", "/model --speed=fast\nexit"]) {
      expect(await sendNativeModelCommand(provider, command, () => screen(placeholder), key => keys.push(key))).toBe(false);
    }
    expect(keys).toEqual([]);
  } finally { vi.useRealTimers(); }
});
