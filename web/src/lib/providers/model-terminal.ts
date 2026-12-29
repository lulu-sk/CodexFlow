// SPDX-License-Identifier: Apache-2.0
import { isSessionCommand } from "./input-actions";
import { isClaudePromptFooter } from "../claude-turn-state";
import { createClaudeFoldCheck, isClaudeLargePaste, stripEcho } from "../send-echo";
import { codexSpeedId, isModelIdForProvider, type AgentModel } from "../../../../electron/providers/modelCatalog";
import type { BuiltInAgentProviderId } from "./ids";
import { geminiFooter, geminiPromptMode, isGeminiFooterModel } from "./gemini-footer";
import { AGY_MODE_HINTS, GROK_INPUT_BORDER, GROK_MINIMAL_FOOTER, modelPromptReady, readCodexStatus, type ModelChoice } from "./model-selection";

type Screen = { bufferType?: string; cursorX?: number; cursorTailDim?: boolean; cursorTailGray?: boolean; lines: string[]; startAbsY: number; cursorAbsY: number };

/** 按当前引擎和菜单末尾区分纯选择、可排队的审批和可填写的提问。 */
export function activeSelection(lines: string[], provider?: string) {
  const rows = lines.map(line => line.trim().replace(/^[│┃]\s*|\s*[│┃]$/g, "")).filter(Boolean);
  if (rows.at(-1)?.includes("/model") && /^[╰└]─+[╯┘]$/.test(rows.at(-2) ?? "")) rows.pop();
  if (/^[╰└]─+[╯┘]$/.test(rows.at(-1) ?? "")) rows.pop();
  // 窄窗口会把按键说明从单词中间折行。
  const footer = rows.slice(-4).join("").replace(/\s/g, "");
  // Claude 的设置、权限、帮助和会话页可能没有选中项，窄屏状态页甚至只剩滚动箭头。
  if (provider === "claude" && /(?:esctoclose|esctogoback|↓)$/i.test(footer)) {
    let top = rows.length - 1;
    while (top >= 0 && !/^[▔─]{5,}$/.test(rows[top])) top--;
    if (rows[top]?.startsWith("▔") && /^(?:Settings\s+Status\s+Config\b|Permissions\s+Recently blocked\b|Help\s+General\s+Commands\b|Resume session$)/.test(rows[top + 1]))
      return "occupied";
  }
  const decline = provider === "claude" && /esctodecline$/i.test(footer);
  if (!decline && !/esc(?:ape)?(?:to)?(?:cancel|close|back|goback|interrupt|取消|返回|关闭)$/i.test(footer)) return;
  let selected = rows.length - 2;
  while (selected >= 0 && !/^[❯›»>●♦▸▶]\s+\S/.test(rows[selected])) selected--;
  if (selected < 0) return;
  // 只在当前菜单里找标题，防止上方历史里的审批、提问或模型列表改变本次判断。
  let start = selected;
  while (start > 0 && !/^[─▔]{5,}$/.test(rows[start - 1])) start--;
  const menu = rows.slice(start);
  const model = menu.some(row => /^(?:select (?:a )?model(?: and (?:effort|reasoning level))?|选择模型)$/i.test(row));
  const numbered = /^[❯›>]\s+\d+\.\s+/.test(rows[selected]);
  if (decline) return "occupied";
  if (provider === "claude" && !model && numbered && /esctocancel$/i.test(footer)) {
    // Claude 2.1.358 粘贴后才进入消息框或自定义选项，回车前还要核对实际填入的内容。
    // 文件名可能折成多行。只看紧邻首个批准选项的标题，标题不完整时也不能代按回车。
    const yes = menu.findIndex(row => /^(?:❯\s+)?1\. Yes$/.test(row));
    const title = yes > 0 ? menu.slice(0, yes).join("\n") : "";
    const amend = /tabtoamend/i.test(footer);
    if (/(?:^|\n)Do you want to [^?]+\?$/.test(title) && (amend || title.endsWith("Do you want to proceed?"))) return "approval";
    if (amend) return "occupied";
    if (/entertoselect/i.test(footer) && menu.some(row => /^Ask\s*·/.test(row))
      && menu.some(row => /^(?:❯\s+)?\d+\. Type something else$/.test(row))) return "question";
  }
  if (!numbered && !model && !/^[●♦▸▶]/.test(rows[selected]) && !/↑.*↓/.test(footer)) return;
  const confirm = /enter(?:to)?(?:save|confirm|select|submit|确认|选择|保存)/i.test(footer);
  const approval = numbered && menu.some(row => /^(?:Do you want to proceed|Would you like to run the following command)\?$/i.test(row));
  if (confirm || approval) return model ? "model-menu" : "occupied";
}

/** 审批仍选中“允许”或问题仍选中默认项时，绝不能把回车当作发送。 */
export function claudeReplyReady(lines: string[], kind: "approval" | "question", text: string, before: string[]) {
  const rows = lines.map(row => row.trim()).filter(Boolean);
  let selected = rows.length - 1;
  while (selected >= 0 && !/^❯\s/.test(rows[selected])) selected--;
  if (selected < 0) return false;
  const body = stripEcho(text);
  if (!body) return false;
  if (kind === "approval") {
    // 只读审批切换后的消息框，排除上方文件预览、旧回显和仍选中的审批项。
    const rule = /^─{5,}$/;
    const hint = rows.slice(Math.max(0, selected - 5), selected - 1).join("").replace(/\s/g, "");
    // 48 列时只截短快捷键说明，切换到消息框的提示仍须完整。
    if (!rule.test(rows[selected - 1]) || !/Sendorclearyourmessagetoanswer(?:·ctrl\+s(?:tostash|…))?(?:ctrl\+gtoeditin.+)?$/.test(hint)) return false;
    let end = rows.length - 1;
    while (end > selected && !rule.test(rows[end])) end--;
    if (end <= selected || activeSelection(lines, "claude")) return false;
    const echo = stripEcho(rows.slice(selected, end).join("").slice(1));
    if (echo === body) return true;
    // 矮窗口会提前折叠多行正文。单行短句不能凭不带行数的标记放行。
    return (/[\r\n]/.test(text) || isClaudeLargePaste(text)) && createClaudeFoldCheck(text, stripEcho(before.join("")))(echo) === echo;
  }
  const answer = rows.slice(selected).join("").replace(/\s/g, "").replace(/^❯\d+\./, "");
  return answer.startsWith(body) && /^(?:↑\/↓tonavigate·)?entertosubmit.*esctocancel$/i.test(answer.slice(body.length));
}

/** 快速响应正常回显，慢终端逐步降低检查频率。只等待，不重发按键。 */
export async function* modelResponseChecks(timeout = 8000, firstDelay = 60) {
  const deadline = Date.now() + timeout;
  for (let delay = firstDelay; Date.now() < deadline; delay = Math.min(400, delay + 40)) {
    await new Promise(resolve => setTimeout(resolve, delay));
    if (Date.now() <= deadline) yield;
  }
}

// Grok 从全屏切回或在 JetBrains 下启动时会加说明，窄屏按窗口宽度省略后半句。
const GROK_MINIMAL_TIPS = ["minimal", "minimal · auto-set on JetBrains/Windows due to JetBrains mouse reporting issues"]
  .flatMap(prefix => [prefix + " · /help", prefix + " · /fullscreen to go back · /help"]);

/** 失焦后光标可能停在页脚，只有完整的单行输入框才允许继续。 */
function inputRow(snapshot: Screen, provider: BuiltInAgentProviderId, duringTurn = false) {
  const cursor = snapshot.cursorAbsY - snapshot.startAbsY;
  const lines = snapshot.lines;
  if (cursor < 0 || cursor >= lines.length) return -1;
  // Windows Claude 可能把光标留在页脚。只在双边框和原生页脚都可见时接受 ASCII 提示符。
  if (provider === "claude") {
    const rule = /^\s*─{5,}\s*$/;
    // 全屏或忙碌时隐藏的光标可能停在动画，改核对底部唯一的空框和原生页脚。
    if (snapshot.bufferType === "alternate" || duringTurn) {
      let end = lines.length - 1;
      while (end >= 0 && !lines[end].trim()) end--;
      for (let i = end - 2; i >= Math.max(1, end - 3); i--) {
        if (/^\s*[>❯]\s*$/.test(lines[i]) && rule.test(lines[i - 1]) && rule.test(lines[i + 1])
          && isClaudePromptFooter(lines.slice(i + 2).join(" "), duringTurn)) return i;
      }
    }
    for (let i = cursor; i >= Math.max(1, cursor - 3); i--) {
      if (!/^\s*[>❯]/.test(lines[i]) || !rule.test(lines[i - 1]) || !rule.test(lines[i + 1])) continue;
      const footer = lines.slice(i + 2).filter(line => line.trim());
      if (cursor > i + 1 && lines[cursor].trim() && !isClaudePromptFooter(lines[cursor], duringTurn)) continue;
      if (footer.length <= 2 && isClaudePromptFooter(footer.join(" "), duringTurn)) return i;
    }
  }
  // 后台启动后重绘可能把标题接到页脚后方。只接受两条边线包住的原生输入行。
  if (provider === "codex" && !lines[cursor]?.trim()) {
    // WSL 用背景色绘制边界，文本里是空行，仍须核对页脚型号、启动标题和快捷键。
    const rule = /^\s*(?:[─━]{5,})?\s*$/;
    for (let i = cursor - 1; i > 0; i--) {
      if (!/^\s*[›»]/.test(lines[i])) continue;
      if (!rule.test(lines[i - 1]) || !rule.test(lines[i + 1]) || !readCodexStatus(lines[i + 2] || "")) return -1;
      // 原生成功提示也可能接到标题之后，不能让它挡住下一次操作。
      const tail = lines.slice(i + 3).filter(line => line.trim() && !line.trimStart().startsWith("• Model changed to "));
      return tail.length <= 3 && tail.some(line => /^\s*>_ OpenAI Codex\b/.test(line)) ? i : -1;
    }
    return -1;
  }
  if (provider === "grok") {
    const tip = lines[cursor - 1]?.trim() ?? "";
    if (snapshot.bufferType === "normal" && /^>(?:\s|$)/.test(lines[cursor]) && snapshot.cursorX === 2
      && (duringTurn || GROK_MINIMAL_TIPS.some(full => tip === full
        || tip.startsWith("minimal · ") && tip.endsWith("…") && tip.length < full.length && full.startsWith(tip.slice(0, -1))))
      && GROK_MINIMAL_FOOTER.test(lines[cursor + 1] ?? "") && !lines.slice(cursor + 2).some(line => line.trim())) return cursor;
    for (let i = lines.length - 1; i >= 2; i--) {
      if (!GROK_INPUT_BORDER.test(lines[i])) continue;
      if (cursor !== i - 1 && (cursor < i || lines[cursor]?.trim())) return -1;
      return /^\s*[╭┌]─+[╮┐]\s*$/.test(lines[i - 2]) ? i - 1 : -1;
    }
    return -1;
  }
  if (provider !== "gemini") return cursor;
  /** 点菜单失焦后，光标可能停在模型栏。必须紧跟原生表头，不能误认退出后的 shell。 */
  const onFooter = (row: number) => {
    const status = geminiFooter(lines[row - 1], lines[row]);
    return !!(status?.compact || status?.sandbox && isGeminiFooterModel(status.model))
      && !lines.slice(row + 1).some(line => line.trim());
  };
  if (!onFooter(cursor) && lines[cursor].trim() && !/^\s*[>*]|\/model\b/.test(lines[cursor])) {
    // WSL Gemini 重绘后光标可能留在启动提示。仅认底部完整的单行空框和模型栏。
    const tip = /^([1-4])\. /.exec(lines[cursor]);
    if (snapshot.bufferType !== "normal" || snapshot.cursorX !== 0 || !tip
      || lines[cursor - Number(tip[1])] !== "Tips for getting started:") return -1;
    let end = lines.length - 1;
    while (end > cursor && !lines[end].trim()) end--;
    const row = end - 3;
    return row > cursor + 3 && onFooter(end) && /^\s*─{5,}\s*$/.test(lines[row - 3])
      && /^\s*Shift\+Tab to /.test(lines[row - 2]) && !lines[row - 1].trim() && !lines[row + 1].trim() ? row : -1;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (i >= 2 && /^\s*─{5,}\s*$/.test(lines[i]) && /^\s*─{5,}\s*$/.test(lines[i - 2]) && /^\s*[>*]/.test(lines[i - 1])
      && (onFooter(i + 2) || lines.slice(i + 1).some(line => line.includes("/model")))) return i - 1;
    // 旧版 Gemini 上下边线相反，仍须是完整单行框，紧跟原生模型栏。
    if (i >= 2 && /^\s*▄{5,}\s*$/.test(lines[i]) && /^\s*▀{5,}\s*$/.test(lines[i - 2])
      && /\bsandbox\s+\/model\b/.test(lines[i + 1] ?? "")) return i - 1;
    if (/^\s*▀{5}/.test(lines[i])) return i >= 2 && /^\s*▄{5}/.test(lines[i - 2]) ? i - 1 : -1;
    // WSL 无真彩时边框是空行，仍需核对快捷键和单行输入框。
    if (/^\s*(?:(?:(?:auto-)?accept edits|plan) +)?(?:Shift\+Tab to |YOLO Ctrl\+Y)/i.test(lines[i])) {
      const row = lines[i + 2]?.trim() ? i + 2 : i + 3;
      return !lines[i + 1]?.trim() && !lines[row + 1]?.trim() && /^\s*[>*]/.test(lines[row]) ? row : -1;
    }
  }
  return -1;
}

/** 旧式 Codex 不报告空闲。核对带框的启动信息、空输入行和上下文余量，灰色示例按空行处理。 */
export function isClassicCodexPrompt(screen: Screen): boolean {
  const row = screen.cursorAbsY - screen.startAbsY;
  const { lines } = screen;
  const line = lines[row] ?? "";
  if (screen.cursorX !== 2 || !(/^[›»]\s*$/.test(line) || screen.cursorTailDim && /^[›»]\s\S/.test(line))) return false;
  const header = lines.findIndex(line => /^\s*│\s*>_ OpenAI Codex \(v[\w.-]+\)\s*│\s*$/.test(line));
  if (header < 0 || header + 4 >= row || !/^\s*│\s*model:\s+\S.*│\s*$/.test(lines[header + 2])
    || !/^\s*│\s*directory:\s+\S.*│\s*$/.test(lines[header + 3]) || !/^\s*╰─+╯\s*$/.test(lines[header + 4])) return false;
  const footer = lines.slice(row + 1).filter(line => line.trim());
  return footer.length === 1 && /^\s*gpt-\S+ .*· \d+% left · /.test(footer[0])
    && modelPromptReady("›", lines.slice(header).join("\n"), "codex");
}

export type CodexSpeedCheck = { choice: ModelChoice; models: AgentModel[] };

/** 只认输入框下方的原生页脚，启动命令或历史输出不能证明速度生效。 */
export function codexSpeedMatches(screen: Screen, { choice, models }: CodexSpeedCheck): boolean {
  const row = inputRow(screen, "codex");
  if (row < 0 || !/^\s*[›»❯>]/.test(screen.lines[row])) return false;
  const actual = readCodexStatus(screen.lines.slice(row + 1).join("\n"), models);
  return actual?.id === choice.id && actual.speed === choice.speed && (!choice.effort || choice.effort === actual.effort);
}

/** 联动投递与切换模型共用空输入框识别，禁止在普通命令行或授权页回车。 */
export function agentPromptReady(screen: Screen, provider: BuiltInAgentProviderId, duringTurn = false): boolean {
  const row = inputRow(screen, provider, duringTurn);
  if (row < 0 || !screen.lines[row]) return false;
  let line = screen.lines[row];
  if (provider === "codex" && isClassicCodexPrompt(screen)) return true;
  if (provider === "grok") {
    if (!duringTurn && line.includes("│") && /\[stop\]\s*$/i.test(screen.lines[row - 3] ?? "")) return false;
    // 简约模式用暗字，全屏用灰色斜体。必须由同一输入行上的光标证实。
    if (row === screen.cursorAbsY - screen.startAbsY) {
      if (screen.cursorX === 2 && screen.cursorTailDim && /^> \S/.test(line)) line = ">";
      if (screen.cursorX === 6 && screen.cursorTailGray && /^  │ [>❯] \S.*│\s*$/.test(line)) line = "│ > │";
    }
  }
  // Claude 示例和下一句建议均为暗色。按空框复核边框、页脚及审批状态，不能仅凭示例文案放行。
  if (provider === "claude" && row === screen.cursorAbsY - screen.startAbsY && screen.cursorX === 2
    && screen.cursorTailDim && /^[>❯]\s\S/.test(line)) {
    const lines = screen.lines.slice();
    lines[row] = ">";
    return agentPromptReady({ ...screen, lines }, provider, duringTurn);
  }
  // 窄屏下仅接受色板、截断位置和上下边框都吻合的原生模式提示。
  if (provider === "antigravity" && line.trim() !== ">") {
    if (screen.cursorX !== 2 || screen.cursorTailGray === false) return false;
    const hint = line.trimEnd();
    if (hint.endsWith("...")) {
      if (!screen.cursorTailGray || hint.length + 1 !== screen.lines[row - 1]?.trim().length
        || hint.length + 1 !== screen.lines[row + 1]?.trim().length
        || !AGY_MODE_HINTS.some(full => hint.length < full.length && full.startsWith(hint.slice(0, -3)))) return false;
      line = ">";
    }
  }
  if (provider === "gemini") {
    const cursor = screen.cursorAbsY - screen.startAbsY;
    if (row !== cursor && /^\s*[>*]/.test(screen.lines[cursor])) return false;
    if (row === cursor && geminiPromptMode(line) === "INSERT" && screen.cursorX !== 3) return false;
  }
  if (provider === "antigravity" && (!/^\s*─{5,}\s*$/.test(screen.lines[row - 1] ?? "")
    || !/^\s*─{5,}\s*$/.test(screen.lines[row + 1] ?? "")
    || /⚑ \d+ needs? you/i.test(screen.lines[row + 2] ?? "")
    || (!screen.lines[row + 2]?.trimStart().startsWith("? for shortcuts")
      && !(duringTurn && screen.lines[row + 2]?.trimStart().startsWith("esc to cancel"))))) return false;
  if (provider === "codex" && /^\s*[>❯]\s*$/.test(line) && !readCodexStatus(screen.lines.slice(row + 1).join("\n"))) return false;
  const before = provider === "gemini" ? 6 : provider === "grok" && line.startsWith(">") ? 1 : 4;
  const start = Math.max(0, row - before);
  const lines = screen.lines.slice(start);
  // Gemini 窄屏会把状态推高两行。远处和 Claude、Antigravity 上框外只看独立提示，忽略上轮正文中的举例。
  const near = provider === "antigravity" || provider === "claude" ? 1 : 4;
  for (let i = 0; i < row - start - near; i++) {
    const hint = lines[i].trim().replace(/^(?:│\s*)?(?:[❯>●]\s*)?(?:\d+\.\s*)?/, "");
    if (!/^(?:allow once|do you (?:trust|want to proceed)|确认执行|accept changes\?|正在运行[….]*$|press enter to |[✢✳✶✻✽*·] )|[(·] *esc to /i.test(hint)
      && !/^(?:enter to (?:confirm|select)|esc to (?:interrupt|stop|cancel))(?:$|\s*[·│])/i.test(hint))
      lines[i] = "";
  }
  // 灰字也可能提到审批或快捷键，不能再把已核实的建议当作界面提示。
  lines[row - start] = line;
  return modelPromptReady(line, lines.join("\n"), provider, duringTurn);
}

/** 空框核验失败后，只在原生输入区有正文时提示，菜单和未画完的界面继续静候。 */
export function agentPromptHasText(screen: Screen, provider: BuiltInAgentProviderId): boolean {
  if (screen.cursorTailDim || activeSelection(screen.lines, provider)) return false;
  const cursor = screen.cursorAbsY - screen.startAbsY;
  let row = inputRow(screen, provider);
  // 多行输入时光标在续行，向上只跨过缩进的正文。
  if (row < 0) row = cursor;
  while (row > 0 && /^\s{2,}[^\s│>❯›»*]/.test(screen.lines[row])) row--;
  const line = screen.lines[row] ?? "";
  if (provider === "gemini" && geminiPromptMode(line)) return false;
  const match = /^(\s*(?:│\s*)?[>❯›»*])\s*(.+?)\s*$/.exec(line);
  if (!match || !match[2].replace(/│$/, "").trim()) return false;
  const lines = screen.lines.slice();
  const insert = provider === "gemini" && lines.slice(row + 1).some(value => /^\s*\[INSERT\]\s{2,}/.test(value));
  const empty = provider === "gemini" ? match[1] + (insert ? "   Press 'Esc' for NORMAL mode." : " Type your message or @path/to/file")
    : provider === "grok" && line.includes("│") ? match[1] + " │" : match[1];
  lines.splice(row, row < cursor && /^\s{2,}\S/.test(lines[row + 1]) ? cursor - row + 1 : 1, empty);
  return agentPromptReady({ ...screen, lines, cursorAbsY: screen.startAbsY + row, cursorX: insert ? 3 : 2 }, provider);
}

/** 反向边框的旧界面不输出同步绘制结束信号，只能在操作前选兼容粘贴。 */
export function isLegacyGeminiPrompt(screen: Screen): boolean {
  const row = inputRow(screen, "gemini");
  return row > 0 && /^\s*▀{5,}\s*$/.test(screen.lines[row - 1]);
}

/** 只读取空输入框旁的模式栏，避免把历史回复当作开关状态。 */
export function readPlanMode(screen: Screen | null | undefined, provider: BuiltInAgentProviderId) {
  if (!screen || !agentPromptReady(screen, provider)) return;
  const row = inputRow(screen, provider);
  const lines = screen.lines;
  const footer = lines.slice(row + 1, row + 5).join(" ");
  if (provider === "codex") {
    if (/Plan mode\s*\(shift\+tab to cycle\)/i.test(footer)) return "plan";
    if (/\? for shortcuts/i.test(footer)) return "normal";
  } else if (provider === "claude") {
    if (/plan mode on/i.test(footer)) return "plan";
    if (/auto mode on/i.test(footer)) return "auto";
    if (/\? for shortcuts|accept edits on|bypass permissions on/i.test(footer)) return "normal";
  } else if (provider === "gemini") {
    const bar = lines[row - 2]?.trim() || lines[row - 3] || "";
    if (/^\s*plan\s+Shift\+Tab to manual/i.test(bar)) return "plan";
    if (/^\s*(?:(?:auto-)?accept edits\s+)?Shift\+Tab to (?:accept edits|plan)/i.test(bar)) return "normal";
  } else if (provider === "antigravity") {
    if (/^> Plan mode:/.test(lines[row])) return "plan";
    if (/^> Auto mode:/.test(lines[row])) return "auto";
    if (/^> Accept-edits mode:/.test(lines[row])) return "edits";
    if (/^>\s*$/.test(lines[row]) && !/\b(?:plan|auto|accept-edits) ·/i.test(footer)) return "normal";
  } else if (provider === "grok" && /Shift\+Tab:mode/i.test(footer)) {
    const border = lines[row + 1];
    if (/· plan ─+[╯┘]/i.test(border)) return "plan";
    if (/· auto-review ─+[╯┘]/i.test(border)) return "auto";
    if (!border.includes(" · ")) return "normal";
  }
}

/** 只操作当前会话的原生输入框；每次追加按键前重新核对回显，超时留给用户处理。 */
export async function sendNativeModelCommand(
  provider: BuiltInAgentProviderId, command: string, read: () => Screen | null | undefined, write: (text: string) => void,
  target?: { model: AgentModel; choice: ModelChoice },
  toggleFrom?: ReturnType<typeof readPlanMode>,
): Promise<boolean> {
  const session = isSessionCommand(provider, command);
  if (command === "/plan" && !toggleFrom) return false;
  const speed = provider === "codex" && command.startsWith("/model --speed=") && codexSpeedId(command.slice("/model --speed=".length));
  const claudeModel = provider === "claude" && command.startsWith("/model ") && isModelIdForProvider(provider, command.slice("/model ".length));
  if (!session && !speed && !claudeModel && !/^\/(?:model|effort)(?: [a-zA-Z0-9_.:/+-]+){0,2}(?: --reasoning=[a-z]+)?$/.test(command)) return false;
  // undefined 表示正在解析输出，null 表示已离开可操作的会话。
  /** 目录可能先于引擎启动。只等空白光标下的首屏，出现输入行或确认页后立即按正常规则核验。 */
  function waitingForPrompt(screen: Screen | null | undefined) {
    if (!screen || session || (provider !== "gemini" && provider !== "antigravity")) return screen === undefined;
    // PowerShell 启动脚本换行后也可能以 * 或 > 开头，用原生输入框和页脚判断是否已经启动。
    if (provider === "gemini" && inputRow(screen, provider) >= 0) return false;
    return !screen.lines[screen.cursorAbsY - screen.startAbsY]?.trim()
      && !screen.lines.some(line => /\? for shortcuts|enter (?:to )?(?:confirm|select)|do you trust/i.test(line));
  }
  let start = read();
  if (waitingForPrompt(start)) {
    for await (const _ of modelResponseChecks()) {
      start = read();
      if (!waitingForPrompt(start)) break;
    }
  }
  if (!start) return false;
  if (!agentPromptReady(start, provider)) return false;
  if (toggleFrom && (command !== "/plan" || readPlanMode(start, provider) !== toggleFrom)) return false;
  /** Antigravity 按普通、接受编辑、自动、计划轮换，看到预期中间态才继续。 */
  async function confirmMode() {
    const steps = provider !== "antigravity" ? [] : toggleFrom === "normal" ? ["edits", "auto"] : toggleFrom === "edits" ? ["auto"] : [];
    for await (const _ of modelResponseChecks()) {
      const screen = read();
      if (screen === null) return false;
      const mode = readPlanMode(screen, provider);
      if (!mode) continue;
      if ((mode === "plan") !== (toggleFrom === "plan")) return true;
      if (mode === steps[0]) {
        steps.shift();
        write("\x1b[Z");
      }
    }
    return false;
  }
  if (toggleFrom && (toggleFrom === "plan" || provider === "antigravity")) {
    write("\x1b[Z");
    return confirmMode();
  }
  const row = inputRow(start, provider);

  /** 有界等待渲染，切走标签、进入审批或进程退出时中止。 */
  async function waitFor(matches: (line: string, lines: string[], cursorX?: number) => boolean) {
    // 长会话在慢机上可能超过八秒才回显，不缩短正常响应的检查间隔。
    for await (const _ of modelResponseChecks(15_000)) {
      const snapshot = read();
      if (snapshot === null) return false;
      if (!snapshot) continue;
      const lines = snapshot.lines.map(line => line.trim());
      const index = inputRow(snapshot, provider);
      if (index >= 0 && matches(lines[index], provider === "gemini" ? lines.slice(index) : lines, snapshot.cursorX)) return true;
    }
    return false;
  }

  // 不同模式下提示符不同，后续每一步都沿用已核对过的输入框前缀。
  const prefix = start.lines[row].trim().match(/^(?:│\s*)?[>❯›»*]/)?.[0];
  if (!prefix) return false;
  /** 只在输入行完整回显同一条命令时回车。 */
  const echo = (line: string, expected = command) => line.startsWith(prefix)
    && line.slice(prefix.length).replace(/│$/, "").trim() === expected;
  // Gemini 整段粘贴可能被当作问题，必须先收到原生补全并确认补全结果。
  if (provider === "gemini" && !session) {
    const id = command.slice("/model set ".length);
    write("/model set ");
    if (!await waitFor(line => echo(line, "/model set"))) return false;
    write(id);
    if (!await waitFor((line, lines) => echo(line) && lines.includes(id))) return false;
    write("\t");
    if (!await waitFor((line, lines) => echo(line) && !lines.includes(id))) return false;
  } else {
    write(command);
    // Antigravity 会在光标右侧灰显 reload，必须同时确认光标和选中的原生命令。
    if (!await waitFor((line, lines, cursorX) => echo(line) || (
      provider === "antigravity" && command === "/skills" && line === "> /skills reload" && cursorX === 9
      && lines.some(text => /^> \/skills\s+List available skills$/.test(text))
      && lines.some(text => text.includes("enter Select"))
    ))) return false;
  }
  write("\r");
  if (toggleFrom) return confirmMode();
  // 会话命令可能直接打开原生菜单，回车后不再向菜单追加按键。
  if (session) return true;
  // 文件和原生输出都可能先于界面到达，等旧命令消失再允许下一次操作。
  if (provider !== "antigravity" || command !== "/model") return waitFor(line => !echo(line));
  // agy 的 /model 后接文字可能触发提问，只能先打开原生菜单。
  if (!target || !/^[\w .()+-]{1,100}$/.test(target.model.name)) return false;
  const { model, choice } = target;
  if (!await waitFor((_, lines) => lines.includes("Switch Model") && lines.includes("Search:"))) return false;
  write(model.name);
  let steps = 0;
  /** 根据菜单当前圆点的位置移动，避免假设每个模型的默认档位相同。 */
  function selected(_: string, lines: string[]) {
    if (!lines.some(l => l.startsWith("> ") && l.slice(2).replace(/\s+\(current.*\)$/, "") === model.name)
      || !lines.some(l => l.includes("enter Select"))) return false;
    if (!choice.effort) return true;
    const index = lines.findIndex(l => l.startsWith("Effort ") && l.includes("◉"));
    const levels = lines[index + 1]?.split(/\s+/) ?? [];
    if (index < 0 || !levels.includes(choice.effort)) return false;
    steps = levels.indexOf(choice.effort) - lines[index].replace(/[^●○◉]/g, "").indexOf("◉");
    return true;
  }
  if (!await waitFor(selected)) return false;
  if (steps) {
    write((steps > 0 ? "\x1b[C" : "\x1b[D").repeat(Math.abs(steps)));
    if (!await waitFor((line, lines) => selected(line, lines) && steps === 0)) return false;
  }
  write("\r");
  return waitFor((line, lines) => modelPromptReady(line, lines.join("\n"), provider));
}
