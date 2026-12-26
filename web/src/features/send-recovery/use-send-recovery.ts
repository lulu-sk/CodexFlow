// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from "react";
import type TerminalManager from "@/lib/TerminalManager";
import { createSavedInput, type PersistedRecoveryTabInput, type SavedInput } from "@/lib/renderer-draft-recovery";
import { isBuiltInAgentProviderId } from "@/lib/providers/ids";
import { leadingCommand } from "@/lib/providers/input-actions";
import { PROMPT } from "@/lib/send-echo";
import { activeSelection } from "@/lib/providers/model-terminal";
import { recordSent, useRecords } from "./records";

type Turn = { startedAt: number; manual?: boolean };
type Pending = { item: SavedInput; recorded: boolean; at: number; duringTurn: boolean; before: string[]; provider: string };
type Result = { pid: string } & (
  | { kind: "model" | "blocked" | "different" | "partial" }
  | { kind: "waiting"; pending: Pending }
  | { kind: "uncertain" | "saveError"; pending: Pending }
);

/** 只数与本次输入对应的回显，旧消息滚出屏幕不能算新增。 */
function receipt(lines: string[], draft: string, provider: string) {
  const menu = activeSelection(lines, provider);
  if (menu && menu !== "approval") return [];
  // Codex 的历史和排队项不显示制表符，普通空格仍逐个核对。
  const firstLine = draft.trim().split(/\r?\n/, 1)[0];
  const prefix = (provider === "codex" ? firstLine.replace(/\t/g, "") : firstLine).slice(0, 48);
  /** 消息、排队项和自定义回答会折行。只接着读缩进的正文，不能借用下一条消息。 */
  function matches(row: number, part: string) {
    let rest = prefix;
    while ((provider === "claude" || provider === "codex") && part && part.length < rest.length && rest.startsWith(part)) {
      rest = rest.slice(part.length).trimStart();
      if (!rest) return true;
      const next = lines[++row];
      if (!next || !/^\s{2,}\S/.test(next) || PROMPT.test(next.trimStart()) || /^[●⎿↳]/.test(next.trimStart())) return false;
      part = next.trim();
    }
    return part.startsWith(rest);
  }
  const result: string[] = [];
  let queue = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    // Codex 0.180 在标题下逐条显示 ↳，已有队列追加时标题不变。
    if (provider === "codex" && /^(?:•\s*)?(?:Queued|Messages)\b/i.test(line)) {
      // 窄屏可能折开标题和快捷键说明，只拼接紧邻首条排队消息的标题。
      const rows = lines.slice(i, i + 5);
      const first = rows.findIndex(row => row.trimStart().startsWith("↳"));
      const title = rows.slice(0, first).map(row => row.trim()).join(" ");
      if (first > 0 && /^(?:•\s*)?(?:Queued follow-up(?: inputs?)?|Messages to be submitted(?: at end of turn| after next tool call(?: \(.*\))?)?)$/i.test(title)) {
        queue = true;
        i += first - 1;
        continue;
      }
    }
    if (queue && line.startsWith("↳")) {
      // 同一条排队消息转入历史后仍是原来的回执。
      if (prefix && matches(i, line.slice(1).trimStart())) result.push("codex-message");
      continue;
    }
    if (queue && /^\s{4,}\S/.test(lines[i])) continue;
    queue = false;
    // Codex 队列减少也会刷新计数，只有新增的正文才能证明本次入队。
    if (/^(?:[•✓]\s*)?(?:queued (?:message|input)|message queued|已排队)/i.test(line)
      || (provider !== "codex" && /^(?:[•✓]\s*)?\d+ messages? queued/i.test(line))) result.push(line);
    // 按条数抵消旧回显，窗口宽度变化时同一条消息的首行长度会变。
    if (provider === "claude" && prefix && /^⎿\s*· .+ → /.test(line) && matches(i, line.split(" → ").at(-1)!)) result.push("claude-answer");
    if (prefix && PROMPT.test(line) && matches(i, line.slice(1).trimStart())
      && lines.slice(i + 1).some(row => PROMPT.test(row.trimStart()))) result.push(provider + "-message");
  }
  return result;
}

/** 回车和屏幕重绘本身都不能当成送达，忙时补充也不能借用上一轮的工作状态。 */
function hasDeliverySignal(tm: TerminalManager, id: string, pending: Pending, turn?: Turn) {
  const { at, duringTurn, before, item } = pending;
  if (turn && !turn.manual && turn.startedAt >= at) return true;
  const status = tm.readTerminalProgramStatus(id);
  if (!duringTurn && status && status.receivedAt >= at && (status.state === "working" || status.state === "done")) return true;
  if (tm.hasPendingTerminalOutput(id) || tm.isPtyResizeReplayWindowActive(id)) return false;
  const screen = tm.readTerminalCursorTextSnapshot(id, receiptArea);
  if (!screen) return false;
  const after = receipt(screen.lines, item.draft, pending.provider);
  // 相同文字可以连续发两次，每条旧回显只抵消一次。
  for (const old of before) {
    const index = after.indexOf(old);
    if (index >= 0) after.splice(index, 1);
  }
  return after.length > 0;
}

const receiptArea = { physicalLines: true, linesBefore: 48, linesAfter: 64 };

/** 每个标签只跟踪最近一次手动提交，换绑、关闭和取回后立即停止核对。 */
export function useSendRecovery(tm: TerminalManager, ptys: Record<string, string>, turns: { current: Record<string, Turn> }) {
  const { items, ready } = useRecords();
  const [results, setResults] = useState<Record<string, Result>>({});

  /** 按原会话移除提示，迟到的回调不能影响后一次发送。 */
  function clear(id: string, expected?: Result) {
    setResults(current => {
      if (!current[id] || (expected && current[id] !== expected)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  /** 草稿仍在输入框时只提示查看相关消息。 */
  function block(id: string, pid: string, reason: string) {
    const kind = reason === "model-menu" ? "model" : reason === "partial" || reason === "different" ? reason : "blocked";
    setResults(current => ({ ...current, [id]: { pid, kind } }));
  }

  /** 截取提交前的回显，避免把历史中相同的消息认作本次送达。 */
  function baseline(id: string, draft: string, provider: string, text = draft) {
    // 菜单、清屏和本地命令没有稳定的消息回显。按附件拼接后的开头判断，原稿照常保存。
    if (!isBuiltInAgentProviderId(provider) || leadingCommand.test(text.trimStart()) || (provider === "codex" && text.startsWith("!"))) return;
    return receipt(tm.readTerminalCursorTextSnapshot(id, receiptArea)?.lines ?? [], draft, provider);
  }

  /** 提交已发生，历史保存失败只能提供找回，不能让发送流程重试。 */
  function submitted(id: string, pid: string, provider: string, input: PersistedRecoveryTabInput, at: number, duringTurn: boolean, before: string[] | undefined) {
    let item: SavedInput;
    let recorded = false;
    let kind: "waiting" | "saveError" = "waiting";
    try {
      item = createSavedInput(input);
      recorded = recordSent(item);
    } catch {
      item = { ...input, id: pid, savedAt: at };
      kind = "saveError";
    }
    if (kind === "waiting" && !before) return clear(id);
    const pending = { item, recorded, at, duringTurn, before: before ?? [], provider };
    setResults(current => ({ ...current, [id]: { pid, kind, pending } }));
  }

  useEffect(() => {
    const timers: number[] = [];
    for (const [id, result] of Object.entries(results)) {
      if (ptys[id] !== result.pid || ("pending" in result && result.pending.recorded && !items.some(item => item.id === result.pending.item.id))) {
        clear(id, result);
        continue;
      }
      if (result.kind !== "waiting" && result.kind !== "uncertain") continue;
      const { pending } = result;
      // 给慢启动留出时间，晚到的明确回执也能收起提示。
      const check = () => {
        if (hasDeliverySignal(tm, id, pending, turns.current[id])) return clear(id, result);
        const elapsed = Date.now() - pending.at;
        if (result.kind === "waiting" && elapsed >= 3000) {
          setResults(current => current[id] === result ? { ...current, [id]: { ...result, kind: "uncertain" } } : current);
        } else if (elapsed < 30000) timers.push(window.setTimeout(check, elapsed < 3000 ? 500 : 2000));
      };
      check();
    }
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [tm, ptys, turns, items, results]);
  return { items, ready, results, clear, block, baseline, submitted };
}
