// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { compareDraft, preparePromptEditor } from "../../../electron/promptEditor";
import { planWindowsDraft, restoration, wantsEditor } from "./prompt-editor";

describe("原生草稿编辑器", () => {
  it.each([0, 1, 500, 999, 1000, 1001, 4095, 4096, 4097, 5000, 9999, 10000, 10001, 12000, 32767, 32768, 32769, 47533, 65535, 65536, 65537, 100000, 200000, 500000, 1000000])("按 UTF-16 分流和逐字比较 %i", size => {
    const unit = "中a🚀\n \tB";
    const text = unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    expect(wantsEditor("codex", text, false)).toBe(size >= 1000);
    expect(wantsEditor("grok", text, false)).toBe(size >= 1000);
    expect(wantsEditor("antigravity", "文".repeat(size), false)).toBe(size >= 1000);
    expect(wantsEditor("claude", text, false)).toBe(size >= 1000);
    expect(wantsEditor("gemini", text, false)).toBe(size > 0);
    expect(wantsEditor("gemini", text, true)).toBe(false);
    expect(wantsEditor("codex", "/help " + text, false)).toBe(false);
    expect(compareDraft("codex", text, text, false).match).toBe("exact");
    const middle = Math.floor(size / 2);
    expect(compareDraft("codex", text, text.slice(0, middle) + "?" + text.slice(middle + 1), true).ok).toBe(false);
  });

  it.each(["codex", "claude"] as const)("%s 以引用结尾的长文改走粘贴", provider => {
    // 末尾的引用会打开选择菜单，挡住助手回读或吃掉回车。
    for (const tail of ["\n参考 @docs/a.md", "\n@", ...(provider === "codex" ? ["\n$skill "] : [])])
      expect(wantsEditor(provider, "长".repeat(1000) + tail, false)).toBe(false);
    expect(wantsEditor(provider, "长".repeat(1000) + "\n看@docs 或 @docs 目录", false)).toBe(true);
    if (provider === "claude") expect(wantsEditor(provider, "长".repeat(1000) + "\n$skill", false)).toBe(true);
  });

  it.each(["codex", "claude"] as const)("%s 自动发送满两行就走助手，人工发送不变", provider => {
    const text = (count: number) => Array(count).fill("核对").join("\n");
    expect(wantsEditor(provider, text(2), false, true)).toBe(true);
    expect(wantsEditor(provider, text(2) + "\n\n", false, true)).toBe(true);
    expect(wantsEditor(provider, text(1) + "\n", false, true)).toBe(false);
    expect(wantsEditor(provider, text(2), false)).toBe(false);
    expect(wantsEditor(provider, text(2), true, true)).toBe(false);
    expect(wantsEditor(provider, "/plan\n" + text(2), false, true)).toBe(false);
    for (const tail of ["\n参考 @docs/a.md", "\n@", ...(provider === "codex" ? ["\n$skill "] : [])])
      expect(wantsEditor(provider, text(2) + tail, false, true)).toBe(false);
    expect(wantsEditor(provider, text(2) + "\n看@docs 或 @docs 目录", false, true)).toBe(true);
  });

  it("其他引擎自动发送多行时仍按原规则", () => {
    expect(wantsEditor("grok", "一\n二\n三\n四\n五\n六", false, true)).toBe(false);
    expect(wantsEditor("antigravity", "一\n二\n三\n四\n五\n六", false, true)).toBe(false);
  });

  it("仅 Codex 导入允许移除末尾空白", () => {
    const input = "  前  \n\n后\t ";
    expect(compareDraft("codex", input, input.trimEnd(), true).match).toBe("formatted");
    expect(compareDraft("codex", input, input.trim(), true).ok).toBe(false);
    expect(compareDraft("codex", input, input.trimEnd(), false).ok).toBe(false);
    expect(compareDraft("gemini", input, input.trimEnd(), true).ok).toBe(false);
  });

  it("先启用粘贴再完成绘制，回调之间不共享状态", () => {
    const next = restoration("codex");
    expect(next("\x1b[?2026l\x1b[?200")).toBe(false);
    expect(next("4h\x1b[?20")).toBe(false);
    expect(next("26l")).toBe(true);
    expect(restoration("gemini")("\x1b[?2026l")).toBe(false);
  });

  it.each(["▀", "─"])("Gemini 全屏回读后以本次完整页脚确认恢复，边框 %s", edge => {
    const screen = "\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[2J";
    const frame = "\x1b[?2026h\x1b[?2026l";
    const paste = "\x1b[?2004h";
    const footer = edge.repeat(84) + "\x1b[m\r\n \x1b[38;2;175;175;175mworkspace (/directory)    sandbox     /model";
    const full = screen + frame + paste + "\x1b[H正文" + footer;
    expect(restoration("gemini", "read")(full)).toBe(true);
    const next = restoration("gemini", "read");
    for (const c of full.slice(0, -1)) expect(next(c)).toBe(false);
    expect(next("l")).toBe(true);
    const compact = full.replace("sandbox     /model", "sandbox\x1b[K\x1b[m\r\n demo\x1b[23X\x1b[23Cno sandbox      \x1b[38;2;175;175;175m… ");
    expect(restoration("gemini", "read")(compact)).toBe(true);
    const cursor = "\x1b[34;9H\x1b[?25h";
    expect(restoration("gemini", "read")(compact.replace(" demo", " [INSERT]   demo") + cursor)).toBe(true);
    expect(restoration("gemini", "read")(compact + "draft" + cursor)).toBe(false);
    expect(restoration("gemini", "read")(full.replace("sandbox     /model", "sandbox /model"))).toBe(true);
    expect(restoration("gemini", "read")(full.replace("sandbox     /model", "sandbox /model test"))).toBe(false);
    expect(restoration("gemini", "read")(compact.replace("…", ""))).toBe(false);
    const late = restoration("gemini", "read");
    expect(late(compact.replace(paste, "\x1b[K\r\n").replace(edge.repeat(84), "\x1b[K"))).toBe(false);
    expect(late(paste)).toBe(true);
    expect(restoration("gemini", "read")(full.replace("sandbox     /model", "/model     sandbox"))).toBe(true);
    expect(restoration("gemini", "read")(full.replace("workspace (/directory)    sandbox", "sandbox  context  workspace (/directory)"))).toBe(true);
    expect(restoration("gemini", "write")(full)).toBe(false);
    expect(restoration("codex", "read")(full)).toBe(false);
    for (const missing of [screen, frame, paste, edge.repeat(84), "sandbox", "/model"])
      expect(restoration("gemini", "read")(full.replace(missing, ""))).toBe(false);
    for (const reset of [screen, paste, "\x1b[?1049l", "\x1b[?2004l"]) {
      const interrupted = restoration("gemini", "read");
      expect(interrupted(screen + frame + paste)).toBe(false);
      expect(interrupted(reset + footer)).toBe(false);
    }
  });

  it.each(["", "\x1b[?1049h"])("Claude 两种界面只计本次焦点恢复后的新字符 %j", mode => {
    const next = restoration("claude");
    expect(next("\x1b[?1004h" + "x".repeat(100) + mode + "\x1b[?20")).toBe(false);
    expect(next("04h\x1b[?2026l\x1b[?100")).toBe(false);
    expect(next("4h" + "x".repeat(80))).toBe(false);
    for (let i = 0; i < 19; i++) expect(next("x")).toBe(false);
    expect(next("x")).toBe(true);
  });

  it.each(["grok", "antigravity"])("%s 只允许原样或每个制表符展开四空格", provider => {
    const original = "  表\t格\t🚀\n\n  尾 ";
    const expanded = original.replaceAll("\t", "    ");
    expect(compareDraft(provider, original, original, true).match).toBe("exact");
    expect(compareDraft(provider, original, expanded, true).match).toBe("formatted");
    expect(compareDraft(provider, original, expanded, false).ok).toBe(false);
    for (const draft of [original.replace("\t", "    "), expanded.trim(), expanded.replace("🚀", ""), expanded.replace("\n\n", "\n"), expanded.replace("格", "字")])
      expect(compareDraft(provider, original, draft, true).ok).toBe(false);
  });

  it.each([["grok", 99976, "grok-offload"], ["antigravity", 191969, "agy-bytes"]] as const)("%s 预检包括包装、表情和制表符的实际字节", (provider, limit, error) => {
    for (const delta of [-1, 0, 1]) {
      const input = "a".repeat(limit - 11 + delta) + "中🚀\t";
      if (delta <= 0) expect(planWindowsDraft(provider, input)).toBe(input);
      else expect(() => planWindowsDraft(provider, input)).toThrow(error);
    }
  });

  it("Antigravity 在计量前按原行数转换 CRLF，空行不可增减", () => {
    const plan = (raw: string) => planWindowsDraft("antigravity", raw);
    expect(plan("一\r\n\r\n三")).toBe("一\n\n三");
    expect(plan("文\r\n".repeat(9999))).toBe("文\n".repeat(9999));
    expect(() => plan("文\r\n".repeat(10000))).toThrow("agy-lines");
    expect(plan("a".repeat(191968) + "\r\n")).toHaveLength(191969);
    expect(wantsEditor("antigravity", "🚀", false)).toBe(true);
    expect(wantsEditor("antigravity", "🚀", true)).toBe(false);
    const next = restoration("antigravity");
    expect(next("\x1b[?25h\x1b[?2004h\x1b[?2026l\x1b[?2")).toBe(false);
    expect(next("5h")).toBe(true);
  });

  it("不接管无法透传或递归的环境", () => {
    const env = { USERPROFILE: process.cwd(), TEMP: process.cwd(), EDITOR: "editor --wait", GIT_EDITOR: "git-editor" };
    expect(preparePromptEditor("codex", { ...env, EDITOR: "x && y" }, "", process.execPath)).toBeUndefined();
    const session = { ...env };
    expect(preparePromptEditor("codex", session, "", process.execPath)).toBeTruthy();
    expect(session.GIT_EDITOR).toBe(env.GIT_EDITOR);
    expect(session).toMatchObject({ CF_DRAFT_EDITOR: env.EDITOR });
    expect(preparePromptEditor("codex", session, "", process.execPath)).toBeUndefined();
  });
});
