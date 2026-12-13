// SPDX-License-Identifier: Apache-2.0
import type { AgentModel } from "../../../../electron/providers/modelCatalog";
import type { BuiltInAgentProviderId } from "./ids";
import { modelPromptReady, readCodexStatus, type ModelChoice } from "./model-selection";

type Screen = { lines: string[]; startAbsY: number; cursorAbsY: number };

/** 快速响应正常回显，慢终端逐步降低检查频率。只等待，不重发按键。 */
export async function* modelResponseChecks(timeout = 8000) {
  const deadline = Date.now() + timeout;
  for (let delay = 60; Date.now() < deadline; delay = Math.min(400, delay + 40)) {
    await new Promise(resolve => setTimeout(resolve, delay));
    if (Date.now() <= deadline) yield;
  }
}

/** 只操作当前会话的原生输入框；每次追加按键前重新核对回显，超时留给用户处理。 */
export async function sendNativeModelCommand(
  provider: BuiltInAgentProviderId, command: string, read: () => Screen | null | undefined, write: (text: string) => void,
  target?: { model: AgentModel; choice: ModelChoice },
): Promise<boolean> {
  if (!/^\/(?:model|effort)(?: [a-zA-Z0-9_.:/+-]+){0,2}(?: --(?:reasoning|speed)=[a-z]+)?$/.test(command)) return false;
  /** 失焦后光标可能停在页脚，只有完整的单行输入框才允许继续。 */
  function inputRow(snapshot: Screen) {
    const cursor = snapshot.cursorAbsY - snapshot.startAbsY;
    const lines = snapshot.lines;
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
      for (let i = lines.length - 1; i >= 2; i--) {
        if (!/^\s*╰─+ .+ ─+╯\s*$/.test(lines[i])) continue;
        if (cursor !== i - 1 && (cursor < i || lines[cursor]?.trim())) return -1;
        return /^\s*╭─+╮\s*$/.test(lines[i - 2]) ? i - 1 : -1;
      }
      return -1;
    }
    if (provider !== "gemini") return cursor;
    for (let i = snapshot.lines.length - 1; i >= 2; i--) {
      if (/^\s*▀{5}/.test(snapshot.lines[i])) return /^\s*▄{5}/.test(snapshot.lines[i - 2]) ? i - 1 : -1;
      // WSL 无真彩时边框是空行，仍需核对快捷键和单行输入框。
      if (/^\s*(?:Shift\+Tab to |YOLO Ctrl\+Y)/i.test(snapshot.lines[i]))
        return !snapshot.lines[i + 1]?.trim() && !snapshot.lines[i + 3]?.trim() && /^\s*[>*]/.test(snapshot.lines[i + 2]) ? i + 2 : -1;
    }
    return -1;
  }
  // undefined 表示正在解析输出，null 表示已离开可操作的会话。
  let start = read();
  if (start === undefined) {
    for await (const _ of modelResponseChecks()) {
      start = read();
      if (start !== undefined) break;
    }
  }
  if (!start) return false;
  const row = inputRow(start);
  if (row < 0 || !modelPromptReady(start.lines[row], start.lines.slice(Math.max(0, row - 4)).join("\n"), provider)) return false;

  /** 有界等待渲染，切走标签、进入审批或进程退出时中止。 */
  async function waitFor(matches: (line: string, lines: string[]) => boolean) {
    // 长会话在慢机上可能超过八秒才回显，不缩短正常响应的检查间隔。
    for await (const _ of modelResponseChecks(15_000)) {
      const snapshot = read();
      if (snapshot === null) return false;
      if (!snapshot) continue;
      const lines = snapshot.lines.map(line => line.trim());
      const index = inputRow(snapshot);
      if (index >= 0 && matches(lines[index], provider === "gemini" ? lines.slice(index) : lines)) return true;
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
  if (provider === "gemini") {
    const id = command.slice("/model set ".length);
    write("/model set ");
    if (!await waitFor(line => echo(line, "/model set"))) return false;
    write(id);
    if (!await waitFor((line, lines) => echo(line) && lines.includes(id))) return false;
    write("\t");
    if (!await waitFor((line, lines) => echo(line) && !lines.includes(id))) return false;
  } else {
    write(command);
    if (!await waitFor(line => echo(line))) return false;
  }
  write("\r");
  // 文件和原生输出都可能先于界面到达，等旧命令消失再允许下一次操作。
  if (provider !== "antigravity" || command !== "/model") {
    await waitFor(line => !echo(line));
    return true;
  }
  // agy 的 /model 后接文字可能触发提问，只能先打开原生菜单。
  if (!target || !/^[\w .()+-]{1,100}$/.test(target.model.name)) return false;
  const { model, choice } = target;
  if (!await waitFor((_, lines) => lines.includes("Switch Model") && lines.includes("Search:"))) return false;
  write(model.name);
  let steps = 0;
  /** 根据菜单当前圆点的位置移动，避免假设每个模型的默认档位相同。 */
  function selected(_: string, lines: string[]) {
    if (!lines.some(l => l.startsWith("> ") && l.slice(2).replace(/ \(current.*\)$/, "") === model.name)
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
  await waitFor((line, lines) => modelPromptReady(line, lines.join("\n"), provider));
  return true;
}
