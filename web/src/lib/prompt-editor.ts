// SPDX-License-Identifier: Apache-2.0
import type { DraftTransport } from "../../../electron/promptEditor";
import { modelResponseChecks } from "./providers/model-terminal";
import { geminiFooter, geminiFooterColumns } from "./providers/gemini-footer";
import { TerminalPasteError } from "./terminal-send";

import { isBuiltInAgentProviderId, type BuiltInAgentProviderId as EditorProvider } from "./providers/ids";
export type DraftContext = {
  id: string;
  provider: EditorProvider;
  draft: DraftTransport;
  signal: AbortSignal;
  check: () => void;
  panel?: () => string[] | undefined;
  /** 引擎让出终端期间暂存用户按键，返回的函数负责交还，参数表示引擎能否正常接收。 */
  hold?: () => (ready: boolean) => void;
  /** 放行正文前的最后确认，抛错则正文不进入输入框。 */
  accept?: () => Promise<void>;
  write: (key: string) => void;
  subscribe: (callback: (data: string, snapshot?: boolean) => void) => () => void;
};

/** Codex 光标停在末尾的 @路径 或 $技能 时会弹出选择菜单，回车会改写正文而不提交。 */
export const CODEX_MENU_TAIL = /(?:^|\s)[@$]\S*$/;

/** 仅纯文本可以走助手，命令和附件继续使用原生路径。自动发送的多行正文不看长度。 */
export function wantsEditor(provider: string | null | undefined, text: string, attachments: boolean, auto = false): provider is EditorProvider {
  if (!isBuiltInAgentProviderId(provider) || attachments || !text.trim() || /^\s*[/!]/.test(text)) return false;
  if (provider === "codex" || provider === "claude") {
    // 助手填入后菜单会挡住回读并吃掉回车。Claude 粘贴不弹菜单，Codex 粘贴可以补空格关闭，所以改走粘贴。
    if ((provider === "codex" ? CODEX_MENU_TAIL : /(?:^|\s)@\S*$/).test(text.trimEnd())) return false;
    // Claude 把长粘贴折叠成占位符，界线随终端高度变化。多行一律走助手，不靠画面判断。
    if (auto && text.trim().includes("\n")) return true;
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

/** Gemini 全屏回读后先结束同步帧，启用粘贴与重画页脚的先后不固定。首次写入仍是空框，不能放行。 */
function geminiReadFrame() {
  const order = ["1049h", "2026h", "2026l", "2004h"];
  let step = 0, tail = "";
  return (chunk: string) => {
    const data = tail + chunk;
    let start = 0;
    for (const match of data.matchAll(/\x1b\[\?(1049[hl]|2004[hl]|2026[hl])/g)) {
      const code = match[1];
      if (code === order[step]) {
        step++;
        if (code === "2004h") continue;
      } else step = code === order[0] ? 1 : 0;
      start = match.index + match[0].length;
    }
    const after = data.slice(start).replace(/\x1b\[\?2004h/g, "");
    // 只保留跨块的控制序列或末尾两行页脚，长正文不累计。
    tail = after.slice(step >= 3 ? -1024 : -7);
    if (step !== order.length) return false;
    // 无真彩时底边是清行指令，窄屏还需等带省略号的值行，不能仅凭半个表头放行。
    const rows = tail.replace(/\x1b\[[\d;]*[mX]/g, "").replace(/\x1b\[\d+C/g, "  ").split(/\r?\n/);
    for (let i = rows.length - 1; i > 0; i--) {
      if (!/(?:[▀─]{5}|\x1b\[K)$/.test(rows[i - 1])) continue;
      const heading = rows[i].replace(/\x1b\[K/g, "").trim();
      const columns = geminiFooterColumns(heading);
      if (columns.includes("sandbox") && columns.includes("/model")) return true;
      // 全屏重绘可能在省略号后直接定位和显示光标，不再换行。
      const value = rows[i + 1]?.trimEnd().replace(/(?:\x1b\[(?:[\d;]*[HfGK]|\?25[hl]))+$/, "");
      if (geminiFooter(heading, value)?.compact) return true;
    }
    return false;
  };
}

/** 仅接收本次释放助手后的实时输出，跨块保留未完成的控制序列。 */
export function restoration(provider: EditorProvider, op: "write" | "read" = "write") {
  const fullScreen = provider === "gemini" && op === "read" ? geminiReadFrame() : undefined;
  let paste = false, tail = "", painted = -1;
  return (chunk: string) => {
    if (fullScreen?.(chunk)) return true;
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
async function waitForFrame(context: DraftContext, token: string, op: "write" | "read") {
  const restored = restoration(context.provider, op);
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
  const end = lines.findIndex((line, index) => index > title && (/Enter select\s*\|\s*Esc close/i.test(line)
    || /Enter select\s*│\s*$/.test(line) && /^\s*│\s*Esc close\s*│/.test(lines[index + 1] ?? "")));
  if (title < 0 || end < 0) return false;
  const menu = lines.slice(title + 1, end);
  if (!filtered) return menu.some(line => /│\s*search:\s*│/i.test(line));
  const commands = menu.filter(line => line.includes("♦"));
  if (commands.length !== 1 || !menu.some(line => /│\s*search:\s*external editor\s*│/i.test(line))) return false;
  // 窄屏会省略标题尾部，命令名仍须完整，省略号前的文字必须逐字匹配。
  const label = /│\s*♦\s+(Edit Prompt in [^│]+?)\s+\/edit-prompt\s*│/.exec(commands[0])?.[1];
  const full = "Edit Prompt in External Editor";
  return label === full || !!label && label.endsWith("…") && full.startsWith(label.slice(0, -1));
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
}

/** 从按下快捷键起跟踪引擎让出终端的状态。失败后先等它恢复再交还按键，否则按键会丢失或结束引擎。 */
function yieldTerminal(context: DraftContext, op: "write" | "read") {
  const started = Date.now();
  let restored: ReturnType<typeof restoration> | undefined, back = false, tail = "";
  const stop = context.subscribe((data, snapshot) => {
    if (snapshot || !data) return;
    const live = tail + data, left = live.lastIndexOf("\x1b[?2004l");
    tail = live.slice(-7);
    // 只认最后一次让出之后的恢复，按键前积压的旧画面不算。
    if (left >= 0) {
      restored = restoration(context.provider, op);
      back = false;
    }
    back ||= !!restored?.(left >= 0 ? live.slice(left + 8) : data);
  });
  const resume = context.hold?.();
  return {
    /** 一直没有让出说明引擎没理会快捷键，不必久等。已让出则最多等到助手放弃领取。 */
    returned: async () => {
      for await (const _ of modelResponseChecks(20_000)) if (back || Date.now() - started > (restored ? 20_000 : 3000)) break;
    },
    end: () => { stop(); resume?.(back || !restored); },
  };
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
    // 写入时按键立即撤销正文。Codex 回读不改文件，强行终止会让它误报打开编辑器失败。
    const codexRead = context.provider === "codex" && op === "read";
    let releaseOnError = false, cancelled = false;
    let yielded: ReturnType<typeof yieldTerminal> | undefined;
    // 用户接手和异常收尾都可能要求撤销，同一次请求只撤销一次。
    const cancel = () => {
      if (cancelled) return;
      cancelled = true;
      return draft(id, { op: "cancel", token, keyed: !!yielded }).catch(() => {});
    };
    // 回读快捷键一直没响应时，沿用终端原有的三秒等待，避免按键滞留到助手超时。
    const onAbort = async () => {
      if (codexRead) {
        await yielded?.returned();
        if (releaseOnError) return;
      }
      await cancel();
    };
    context.signal.addEventListener("abort", onAbort, { once: true });
    try {
      check();
      if (context.panel) await openGrokPanel(context);
      check();
      yielded = yieldTerminal(context, op);
      context.write(context.panel ? "\r" : key); // 面板内只是选择命令，正文仍由发送器在二次核对后统一提交。
      const result = await draft(id, { op: "result", token });
      releaseOnError = codexRead && result.ok && !cancelled;
      check();
      if (!result.ok) throw new TerminalPasteError(result.error || "different");
      if (result.match === "formatted") match = "formatted";
      await context.accept?.();
      releaseOnError = false;
      await waitForFrame(context, token, op);
      // Claude 再次打开会给正文添加粘贴标签，写盘核对通过后只等恢复。
      if (context.provider === "claude") break;
    } catch (error) {
      // 只让已核对一致的只读助手正常退出，发送仍中止，等终端恢复再交还按键。
      if (releaseOnError) await draft(id, { op: "release", token }).catch(() => {});
      else await cancel();
      if (context.provider === "codex") {
        const reason = context.signal.aborted ? "input" : error instanceof TerminalPasteError ? error.message : "unknown";
        void window.host?.utils?.perfLogCritical?.(`[tm.send codex] draft=${op} stopped=${reason}`);
      }
      await yielded?.returned();
      throw error;
    } finally {
      yielded?.end();
      context.signal.removeEventListener("abort", onAbort);
    }
  }
  return match;
}
