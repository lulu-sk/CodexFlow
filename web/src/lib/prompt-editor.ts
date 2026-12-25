// SPDX-License-Identifier: Apache-2.0
import type { DraftTransport } from "../../../electron/promptEditor";
import { modelResponseChecks } from "./providers/model-terminal";
import { TerminalPasteError } from "./terminal-send";

import { isBuiltInAgentProviderId, type BuiltInAgentProviderId as EditorProvider } from "./providers/ids";
export type DraftContext = {
  id: string;
  provider: EditorProvider;
  draft: DraftTransport;
  signal: AbortSignal;
  check: () => void;
  panel?: () => string[] | undefined;
  write: (key: string) => void;
  subscribe: (callback: (data: string, snapshot?: boolean) => void) => () => void;
};

/** Codex 光标停在末尾的 @路径 或 $技能 时会弹出选择菜单，回车会改写正文而不提交。 */
export const CODEX_MENU_TAIL = /(?:^|\s)[@$]\S*$/;

/** 仅纯文本可以走助手，命令和附件继续使用原生路径。 */
export function wantsEditor(provider: string | null | undefined, text: string, attachments: boolean): provider is EditorProvider {
  if (!isBuiltInAgentProviderId(provider) || attachments || !text.trim() || /^\s*[/!]/.test(text)) return false;
  if (provider === "codex" || provider === "claude") {
    // 助手填入后菜单会挡住回读并吃掉回车。Claude 粘贴不弹菜单，Codex 粘贴可以补空格关闭，所以改走粘贴。
    if ((provider === "codex" ? CODEX_MENU_TAIL : /(?:^|\s)@\S*$/).test(text.trimEnd())) return false;
  }
  return provider === "gemini" || (provider === "antigravity" && /[\u{10000}-\u{10ffff}]/u.test(text))
    || text.length >= 1000;
}

/** 以实测版本的风险边界预警。按导入后的字节和包装估算，不按字符数切分。 */
export function planWindowsDraft(provider: string | null | undefined, raw: string): string {
  if (provider !== "grok" && provider !== "antigravity") return raw;
  const text = provider === "antigravity" ? raw.replace(/\r\n/g, "\n") : raw;
  const bytes = new TextEncoder().encode(text.replace(/\t/g, "    ")).length;
  if (provider === "grok") {
    // Grok Build 1.0.116 的用户标签占 27 字节，按四字节向下取整后判断转存。
    if (Math.floor((bytes + 27) / 4) > 25000) throw new TerminalPasteError("grok-offload");
  } else {
    // Antigravity 1.6.1 的用户块包含 31 字节标签，草稿另有行数上限。
    if (bytes + 31 > 192000) throw new TerminalPasteError("agy-bytes");
    if (text.split("\n", 10001).length > 10000) throw new TerminalPasteError("agy-lines");
  }
  return text;
}

/** 仅接收本次释放助手后的实时输出，跨块保留未完成的控制序列。 */
export function restoration(provider: EditorProvider) {
  let paste = false, tail = "", painted = -1;
  return (chunk: string) => {
    const data = tail + chunk;
    const start = data.lastIndexOf("\x1b[?2004h");
    if (start >= 0) {
      paste = true;
      painted = -1;
    }
    const after = start >= 0 ? data.slice(start + 8) : data;
    tail = after.slice(-7);
    if (!paste) return false;
    if (provider === "antigravity") return after.includes("\x1b[?25h");
    if (provider !== "claude") return after.includes("\x1b[?2026l");
    // Claude 普通和全屏共享这一顺序。拼接的控制序列尾部不能重复计数。
    const focus = after.indexOf("\x1b[?1004h");
    if (painted >= 0) painted += chunk.length;
    else if (focus >= 0) painted = after.length - focus - 8;
    return painted >= 100;
  };
}

/** 超时只拒绝本次等待；释放和撤销都不能发出终端按键。 */
async function waitForFrame(context: DraftContext, token: string) {
  const restored = restoration(context.provider);
  let stop: (() => void) | undefined, timer: number | undefined;
  let abort: (() => void) | undefined;
  try {
    const frame = new Promise<void>((resolve, reject) => {
      abort = () => reject(new TerminalPasteError("terminal-changed"));
      context.signal.addEventListener("abort", abort, { once: true });
      stop = context.subscribe((data, snapshot) => {
        if (snapshot || !data) return;
        try {
          context.check();
          if (restored(data)) resolve();
        } catch (error) { reject(error); }
      });
      timer = window.setTimeout(() => reject(new TerminalPasteError("editor-timeout")), 15000);
    });
    const [released] = await Promise.all([context.draft(context.id, { op: "release", token }), frame]);
    if (!released.ok) throw new TerminalPasteError("editor-cancelled");
    context.check();
  } finally {
    if (abort) context.signal.removeEventListener("abort", abort);
    stop?.();
    window.clearTimeout(timer);
  }
}

/** 只认当前命令面板内唯一、完整的编辑命令。搜索框和选项分开核对。 */
function grokPanelReady(lines: string[], filtered: boolean) {
  const title = lines.findIndex(line => /[┌╭]─+ Commands ─/.test(line));
  const end = lines.findIndex((line, index) => index > title && /Enter select\s*\|\s*Esc close/i.test(line));
  if (title < 0 || end < 0) return false;
  const menu = lines.slice(title + 1, end);
  if (!filtered) return menu.some(line => /│\s*search:\s*│/i.test(line));
  const commands = menu.filter(line => line.includes("♦"));
  return menu.some(line => /│\s*search:\s*external editor\s*│/i.test(line)) && commands.length === 1
    && /│\s*♦\s+Edit Prompt in External Editor\s+\/edit-prompt\s*│/.test(commands[0]);
}

/** 每步必须看到按键后的真实回显和已解析的面板，超时不再输入。 */
async function openGrokPanel(context: DraftContext) {
  for (const key of ["\x10", "external editor"]) {
    let live = false, matched = false;
    const stop = context.subscribe((chunk, replay) => { if (!replay && chunk) live = true; });
    try {
      context.check();
      context.write(key);
      for await (const _ of modelResponseChecks(7000)) {
        context.check();
        const lines = live && context.panel?.();
        if (lines && grokPanelReady(lines, key !== "\x10")) { matched = true; break; }
      }
      if (!matched) throw new TerminalPasteError("editor-timeout");
    } finally { stop(); }
  }
  context.check();
  context.write("\r"); // 选择命令，正文仍由发送器在二次核对后统一提交。
}

/** 写入与再次导出使用独立请求。正文提交仍由终端管理器统一执行。 */
export async function fillPrompt(context: DraftContext, text: string, key: string) {
  const { id, draft, check } = context;
  let match: "exact" | "formatted" = "exact";
  for (const op of ["write", "read"] as const) {
    check();
    const prepared = await draft(id, { op, text });
    const token = prepared.token;
    // 只有首次准备写入时明确未启动，才可以让当前正文走粘贴。回读失败时正文已经写过。
    if (op === "write" && !prepared.ok && !token && prepared.pasteOnly) return "paste";
    if (!prepared.ok || !token) throw new TerminalPasteError("editor-unavailable");
    if (context.signal.aborted) {
      await draft(id, { op: "cancel", token });
      throw new TerminalPasteError("terminal-changed");
    }
    // 真实按键到达即撤销尚未领取的正文。
    const cancel = () => draft(id, { op: "cancel", token }).catch(() => {});
    context.signal.addEventListener("abort", cancel, { once: true });
    try {
      check();
      if (context.panel) await openGrokPanel(context);
      else context.write(key);
      const result = await draft(id, { op: "result", token });
      check();
      if (!result.ok) throw new TerminalPasteError(result.error || "different");
      if (result.match === "formatted") match = "formatted";
      await waitForFrame(context, token);
      // Claude 再次打开会给正文添加粘贴标签，写盘核对通过后只等恢复。
      if (context.provider === "claude") break;
    } catch (error) {
      if (!context.signal.aborted) await cancel();
      throw error;
    } finally {
      context.signal.removeEventListener("abort", cancel);
    }
  }
  return match;
}
