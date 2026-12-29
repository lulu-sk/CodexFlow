// SPDX-License-Identifier: Apache-2.0
import { CLAUDE_LONG_CONTEXT, EFFORT_ORDER, codexSpeedId, isModelIdForProvider, MODEL_ID as validId, type AgentModel } from "../../../../electron/providers/modelCatalog";
import type { ModelReceipt } from "../../../../electron/providers/modelReceipt";
import { claudeTruncatedEscape, isClaudePromptFooter } from "../claude-turn-state";
import type { BuiltInAgentProviderId } from "./ids";
import { geminiFooter, isGeminiEmptyPrompt } from "./gemini-footer";
import { getNonYoloStartupCmd, isYoloPresetEnabled } from "./yolo";

export type ModelChoice = { id: string; effort?: string; speed?: string };
export type ModelStatus = ModelChoice & { displayName?: string; inferred?: boolean };

/** 只对内置直接启动命令追加参数，保留自定义脚本及已有的模型选项。 */
export function canChooseModel(provider: string, command: string): boolean {
  return command.trim() === getNonYoloStartupCmd(provider) || isYoloPresetEnabled(provider, command);
}

/** 每个项目、引擎和运行环境分别记住新建会话的选择。 */
export function modelPreferenceKey(projectId: string, provider: string, terminal: string, distro?: string): string {
  return "cf.model." + JSON.stringify([projectId, provider, terminal, terminal === "wsl" ? distro : ""]);
}

/** 书签、草稿和父会话只继承模型与强度，额外计费的速度必须单独指定。 */
export function parseModelChoice(value: unknown, provider: string): ModelChoice | undefined {
  if (!value || typeof value !== "object" || !("id" in value)) return;
  const effort = "effort" in value ? value.effort : undefined;
  if (isModelIdForProvider(provider, value.id)
    && (effort === undefined || (typeof effort === "string" && /^[a-z]{1,20}$/.test(effort))))
    return { id: value.id, effort };
}

/** 旧版本或损坏的本地选项不能破坏终端启动。 */
export function readModelChoice(key: string, provider: string): ModelChoice | undefined {
  try {
    return parseModelChoice(JSON.parse(localStorage.getItem(key) || "null"), provider);
  } catch {}
}

/** 新会话用进程参数，既不修改全局配置也不向历史恢复命令追加选项。 */
export function modelLaunchCommand(provider: string, command: string, choice?: ModelChoice): string {
  if (!choice || !canChooseModel(provider, command) || !isModelIdForProvider(provider, choice.id)) return command;
  // 防止 WSL 等终端将方括号展开成当前目录里的文件名。
  const id = choice.id.endsWith("[1m]") ? '"' + choice.id + '"' : choice.id;
  let result = command + " --model " + id;
  if (choice.effort && /^[a-z]{1,20}$/.test(choice.effort) && provider !== "gemini" && provider !== "antigravity")
    result += (provider === "codex" ? " -c model_reasoning_effort=" : " --effort ") + choice.effort;
  if (provider === "codex" && choice.speed) {
    const speed = codexSpeedId(choice.speed);
    if (!speed) throw new Error("Invalid Codex speed");
    result += " -c service_tier=" + (speed === "standard" ? "default" : speed);
  }
  return result;
}

/** Antigravity 用带档位的完整模型编号启动，其余引擎单独传强度。 */
export function chooseModel(model: AgentModel, effort?: string): ModelChoice {
  const level = effort && model.efforts.includes(effort) ? effort : undefined;
  return { id: model.variants?.[level ?? ""] || model.id, effort: level };
}

/** 带档位的变体必须仍然对应书签中的完整编号。 */
export function canRestoreModel(provider: BuiltInAgentProviderId, model: AgentModel, saved: ModelChoice): boolean {
  if (saved.effort && !model.efforts.includes(saved.effort)) return false;
  if (provider === "antigravity" && saved.effort) return model.variants?.[saved.effort] === saved.id;
  return model.id === saved.id;
}

/** 每次只提交一条原生指令，避免第二条落入交互确认框。 */
export function modelCommand(provider: BuiltInAgentProviderId, choice: ModelChoice, effortOnly: boolean): string {
  const { id, effort } = choice;
  if (!isModelIdForProvider(provider, id) || (effort && !/^[a-z]{1,20}$/.test(effort))) return "";
  if (provider === "gemini") return "/model set " + id;
  if (provider === "codex") return "/model" + (effortOnly && effort ? "" : " " + id) + (effort ? " --reasoning=" + effort : "");
  if (provider === "grok" && effort) return "/model " + id + " " + effort;
  if (effortOnly && effort) return "/effort " + effort;
  // agy 的 /model <模型> <问题> 会发起提问，切换交给原生选择器。
  if (provider === "antigravity") return "/model";
  return "/model " + id;
}

/** 只读 Codex 尾部的模型行，忽略命令回显和历史消息。 */
export function readCodexStatus(screen: string, models?: AgentModel[]): ModelStatus | undefined {
  // 先认最新的型号行再校验。它还是 default 或没有档位时继续等，不能向上取旧值。
  const row = screen.trimEnd().split("\n").slice(-5).reverse().find(line => /^[ \t]*gpt-[\w.-]+(?:\s|$)/i.test(line));
  const end = row?.search(/[ \t][·│]/) ?? -1;
  if (!row || end < 0) return;
  const words = row.slice(0, end).trim().split(/[ \t]+/);
  let index = words.length - 1;
  while (index > 0 && !EFFORT_ORDER.includes(words[index].toLowerCase())) index--;
  // 新版把型号里的连字符显示成空格，后续各段以大写或数字开头，据此排除正文。
  if (index < 1 || words.slice(1, index).some(word => !/^[A-Z\d][\w.-]*$/.test(word))) return;
  const id = words.slice(0, index).join("-").toLowerCase();
  const effort = words[index].toLowerCase();
  const label = words.slice(index + 1).join(" ").toLowerCase();
  if (!label) return { id, effort, speed: "standard" };
  // 页脚显示服务名称，回执使用编号。未加载清单的输入框检查仍只接受已知的速度。
  const model = models?.find(m => m.id === id);
  const speed = model?.speeds?.find(key => model.speedNames?.[key]?.toLowerCase() === label)
    ?? (label === "fast" || label === "ultrafast" ? label : undefined);
  if (speed) return { id, effort, speed };
}

/** 企业目录把档位写在固定型号名里，只有带变体的目录才能把档位单独切换。 */
function agyChoice(models: AgentModel[], name: string, effort?: string) {
  const label = effort ? name + " (" + effort + ")" : name;
  const matches = models.filter(m => m.name.toLowerCase() === label.toLowerCase()
    || ((m.id === name || m.name === name) && (!effort || m.efforts.includes(effort))));
  if (matches.length === 1) return chooseModel(matches[0], effort);
}

/** 只在比对 Claude 的显示版本时忽略云平台前缀、发布日期和部署版本，实际切换保留原编号。 */
function claudeDisplayVersion(id: string) {
  return id.replace(/\[1m\]$/, "").replace(/^(?:[a-z0-9-]+\.)?anthropic[./](?=claude-)/i, "")
    .replace(/(?:-\d{8})?(?:-v\d+(?::\d+)?)?$/, "");
}

/** 长上下文回执可能对应完整型号或别名。请求值只能在引擎已确认的候选中消歧。 */
function claudeLongModel(models: AgentModel[], name: string, version?: string, preferred?: string) {
  const full = version && /^\d+(?:\.\d+)?$/.test(version) ? `claude-${name}-${version.replace(".", "-")}` : name;
  const target = claudeDisplayVersion(full);
  const matches = models.filter(m => m.id.endsWith("[1m]") && (claudeDisplayVersion(m.id) === target
    || (m.resolvedModel && claudeDisplayVersion(m.resolvedModel) === target) || (!m.resolvedModel && m.id === name + "[1m]")));
  const exact = matches.find(m => m.id === full + "[1m]");
  if (full === name && exact) return exact;
  return matches.find(m => m.id === preferred) ?? exact ?? matches[0];
}

/** 用引擎状态栏和确认消息识别会话，不能用刚发出的命令证明切换成功。 */
export function readModelStatus(provider: BuiltInAgentProviderId, screen: string, models: AgentModel[], previous?: ModelStatus, receipt?: ModelReceipt, resumed = false, requestedId?: string): ModelStatus | undefined {
  // 各引擎可能返回编号、显示名或带档位的变体，只接受本终端目录里能唯一匹配的结果。
  if (receipt?.provider) {
    if (provider !== receipt.provider) return;
    const { model: id, effort, speed } = receipt;
    if (provider === "codex" && id && validId.test(id) && effort) {
      const model = id.toLowerCase();
      return { id: model, effort, speed: speed ?? (previous?.id === model ? previous.speed : undefined) };
    }
    if (provider === "antigravity" && id) return agyChoice(models, id, effort);
    const matches = models.filter(m => id ? m.id === id || m.name === id || m.targetId === id
      : provider === "antigravity" && effort && Object.values(m.variants ?? {}).includes(previous?.id ?? ""));
    if (matches.length !== 1 || (effort && !matches[0].efforts.includes(effort))) return;
    return chooseModel(matches[0], effort);
  }
  if (provider === "codex") return readCodexStatus(screen, models);
  const lines = screen.trimEnd().split("\n");
  const tail = lines.slice(-6).join("\n");
  if (provider === "claude") {
    // 原生调档回执只改变档位。重排中的终端可能仍留着上个模型的横幅。
    const reported = receipt?.effort;
    if (reported && previous && models.some(m => m.id === previous.id && m.efforts.includes(reported)))
      return { ...previous, effort: reported };
    const liveEffort = /\b([a-z]+)\s*·\s*\/effort\b/i.exec(tail)?.[1]?.toLowerCase();
    // 恢复时终端会重放旧命令。只用目录精确匹配最近回复，不能把它当成本次切换回执。
    if (receipt?.resumedModel) {
      const matches = models.filter(m => m.resolvedModel === receipt.resumedModel || m.id === receipt.resumedModel || m.id === receipt.resumedModel + "[1m]");
      const same = matches.filter(m => m.id.endsWith("[1m]") === !!receipt.longContext);
      const candidates = same.length ? same : matches;
      const model = candidates.find(m => m.id !== "default") ?? candidates[0];
      if (!model) return;
      return { ...chooseModel(model, liveEffort), inferred: true,
        displayName: model.id === "default" ? receipt.resumedModel : undefined };
    }
    if (resumed && !receipt?.model) {
      if (previous && liveEffort && models.some(m => m.id === previous.id && m.efforts.includes(liveEffort)))
        return { ...previous, effort: liveEffort };
      return;
    }
    const result = lines.reverse().find(line => /^\s*⎿\s*Set model to /i.test(line));
    const header = result ?? lines.find(line => /[█▀▛▜].+ · /.test(line));
    // 启动横幅有时只展示系列名，默认项的真实目标由当前引擎提供。
    const label = receipt?.model ?? header?.replace(/^.*?(?:Set model to |[▀█]\s+)/i, "");
    const [title, version] = label?.replace(/^`/, "").replace(/\[1m\]/i, "").split(/\s+/, 2) ?? [];
    const name = title?.toLowerCase();
    const longContext = receipt?.longContext || CLAUDE_LONG_CONTEXT.test(label ?? "");
    const extended = longContext && name ? claudeLongModel(models, name, version, requestedId ?? previous?.id) : undefined;
    const alias = models.find(m => m.id === "default");
    const resolved = alias?.resolvedModel?.toLowerCase().replace(/^claude-/, "");
    const followsDefault = receipt?.followsDefault ?? (result ? /\(default\)/i.test(result) : previous?.id === "default");
    if (followsDefault && !result && !receipt && previous?.displayName && title
      && previous.displayName !== title && previous.displayName !== "Default (" + title + ")") return;
    const model = followsDefault ? alias
      : !title ? models.find(m => m.id === previous?.id)
      : extended ?? models.find(m => m.id !== "default" && (m.id === name || m.name.toLowerCase() === name))
        ?? (name && (resolved === name || resolved?.startsWith(name + "-")) ? alias : undefined);
    if (!model) return;
    // 切换后模型名可能先于档位刷新，不能把上一个模型的确认消息当成新档位。
    const latest = lines.find(line => /^\s*⎿\s*Set (?:effort level|model) to /i.test(line));
    const effort = resumed ? liveEffort
      : receipt?.model && !result?.toLowerCase().includes("set model to " + name) ? undefined
      : liveEffort
      ?? /Set effort level to (\w+)/i.exec(latest ?? "")?.[1]
      ?? /\bwith ([a-z]+) effort\b/i.exec(header ?? "")?.[1]
      ?? (previous?.id === model.id ? previous.effort : undefined);
    const choice = chooseModel(model, effort?.toLowerCase());
    if (model !== alias) return choice;
    // 仅在明确收到跟随默认的信号时显示 Default，不能从同名推断用户的选择。
    const displayName = followsDefault && title ? "Default (" + title + ")" : title ?? previous?.displayName;
    return followsDefault ? { ...choice, displayName } : { ...choice, displayName, inferred: true };
  }
  if (provider === "gemini") {
    // 宽屏会在模型右侧追加上下文、内存等列，按表头定位，忽略路径里的同名文字。
    const heading = lines.at(-2) ?? "";
    const column = heading.indexOf("/model");
    if (column < 0) return;
    const footer = lines.at(-1)!.trimEnd();
    const name = geminiFooter(heading, footer)?.model ?? (/\/model\s*$/.test(heading)
      ? footer.trim().split(/\s{2,}/).at(-1) : footer.slice(column).trimStart().split(/\s{2,}/)[0]);
    if (!name) return;
    const model = models.find(m => [m.id, m.name].some(value => name.toLowerCase() === value.toLowerCase()));
    if (model) return { id: model.id };
    // 路由实际使用的模型可能未被列为可选项，仅用于显示。
    if (/^gemini-/i.test(name) && validId.test(name)) return { id: name };
    return;
  }
  if (provider === "antigravity") {
    // 从底部找最近的状态栏，先去掉快捷键提示，避免把行首缩进当作分隔符。
    for (const line of lines.slice(-6).reverse()) {
      const footer = line.replace(/^.*\b(?:shortcuts|cancel)\s+/i, "").trim();
      const value = footer.replace(/^(?:auto|plan|accept-edits) +· +/i, "");
      if (value.startsWith("Orchestrator · ")) return agyChoice(models, "Orchestrator");
      const match = /^(.+?) +(?:\(([a-z]+)\)|· +([a-z]+))$/i.exec(value);
      if (match) return agyChoice(models, match[1], (match[2] ?? match[3]).toLowerCase());
      if (value && (value !== footer || /\? for shortcuts/.test(line))) return agyChoice(models, value);
    }
    return;
  }
  const match = /[╰└]─+\s+(.+?)(?: \(([a-z]+)\))?(?: · [^\n]+?)?\s+─+[╯┘]/i.exec(tail);
  if (!match) return;
  const model = models.find(m => m.name === match[1].trim() || m.id === match[1].trim());
  if (model) return chooseModel(model, match[2]?.toLowerCase());
}

// Grok 窄屏会省掉底框右侧的空格，简约模式则截断整个快捷键栏。
export const GROK_INPUT_BORDER = /^\s*[╰└]─+ .+─+[╯┘]\s*$/m;
export const GROK_MINIMAL_FOOTER = /ctrl\+o transcript|^grok[ -][^·\n]+ ·(?: .*)?…\s*$/im;
export const AGY_MODE_HINTS = ["Auto mode: edits & safe commands auto-approved", "Accept-edits mode: file edits auto-approved",
  "Plan mode: research & plan only"].map(hint => "> " + hint + " (shift+tab to cycle)");

/** 保守识别终端输入区，普通 shell、确认页、非空草稿和忙碌状态不允许自动回车。 */
export function modelPromptReady(line: string, screen: string, provider: BuiltInAgentProviderId = "codex", duringTurn = false): boolean {
  if (/allow once|do you (?:trust|want to proceed)|enter to (?:confirm|select)|\baccept changes\?|确认执行/i.test(screen)) return false;
  if (!duringTurn && /esc to (?:interrupt|stop)|正在运行/i.test(screen)) return false;
  // 只接受正在执行中的原生取消页脚，不能在菜单内输入。
  const agyBusy = duringTurn && provider === "antigravity" && /^\s*─{5,}\s*\n\s*esc to cancel\b/im.test(screen);
  if (/esc to cancel/i.test(screen) && !agyBusy && !(duringTurn && provider === "gemini" && /esc to cancel, \d/i.test(screen))) return false;
  if (provider === "grok" && /^>\s*$/.test(line)) return GROK_MINIMAL_FOOTER.test(screen);
  if (provider === "grok") return /^\s*│\s*[>❯]\s*│\s*$/.test(line) && GROK_INPUT_BORDER.test(screen);
  if (provider === "gemini") {
    const rows = screen.trimEnd().split("\n");
    const status = geminiFooter(rows.at(-2), rows.at(-1));
    if (!isGeminiEmptyPrompt(line, status?.vim)) return false;
    const input = rows.lastIndexOf(line);
    if (input < 0) return false;
    if (rows.slice(input + 1).some(row => /\/model\b/.test(row))) return /▀{5}|Shift\+Tab to |YOLO Ctrl\+Y/i.test(screen);
    return /Shift\+Tab to |YOLO Ctrl\+Y/i.test(screen) && !!status?.compact;
  }
  if (provider === "antigravity") return (line.trim() === ">" || AGY_MODE_HINTS.includes(line.trim()))
    && (agyBusy || /\? for shortcuts/.test(screen));
  if (provider === "claude") {
    const escape = claudeTruncatedEscape(screen);
    if (escape === "menu" || escape && !duringTurn) return false;
    if (/^\s*❯\s*$/.test(line)) return /─{5}/.test(screen);
    if (!/^\s*>\s*$/.test(line)) return false;
    const footer = /^ *─{5,} *\n *>\s*\n *─{5,} *\n([^\n]+)/m.exec(screen)?.[1];
    return !!footer && (isClaudePromptFooter(footer, duringTurn) || footer.trim() === "paste again to expand");
  }
  // Codex 在 Ultra 档位使用双箭头 »，其余档位使用 ›。
  if (!/^\s*[›»❯>]\s*(?:Ask Codex to do anything|Build anything|Type your message or @path\/to\/file|Type a message\.\.\.|Try "[^"\r\n]{1,100}"|Ask anything)?\s*$/i.test(line)) return false;
  return /[─━]{5}|\? for shortcuts|shift\s*\+\s*tab to cycle|bypass permissions on|accept edits on|plan mode on|context left|grok-/i.test(screen);
}
