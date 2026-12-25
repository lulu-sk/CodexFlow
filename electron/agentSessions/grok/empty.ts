// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import path from "node:path";
import { readStartupFile } from "../shared/empty";

const STARTUP_FILES = new Set([
  "summary.json", "summary.json.lock", "system_prompt.txt", "prompt_context.json",
  "chat_history.jsonl", "events.jsonl", "title_refresh_idx", "updates.jsonl",
]);
const STARTUP_EVENTS = new Set(["mcp_config_resolved", "mcp_server_starting", "mcp_server_connected", "mcp_init_completed"]);

/** 只接受 Grok 自带标记的单段系统提醒，不按用户输入的标签猜测。 */
function isSystemReminder(message: any): boolean {
  const block = message?.content?.[0];
  return message?.type === "user" && message.synthetic_reason === "system_reminder"
    && Object.keys(message).length === 3 && Array.isArray(message.content) && message.content.length === 1
    && block?.type === "text" && Object.keys(block).length === 2 && typeof block.text === "string"
    && block.text.startsWith("<system-reminder>") && block.text.endsWith("</system-reminder>");
}

/** Grok 会整目录删除。只认可完整的启动记录，不能用详情页过滤后的消息判空。 */
export async function isEmptyGrokSession(directory: string): Promise<boolean> {
  try {
    const initial = await fs.lstat(directory);
    if (!initial.isDirectory()) return false;
    const entries = await fs.readdir(directory, { withFileTypes: true });
    if (entries.some((entry) => !entry.isFile() || !STARTUP_FILES.has(entry.name))) return false;
    const names = new Set(entries.map((entry) => entry.name));
    /** 从同一会话目录读取启动文件。 */
    const read = (name: string) => readStartupFile(path.join(directory, name));
    const summary = JSON.parse(await read("summary.json"));
    if (summary.info?.id !== path.basename(directory) || summary.chat_format_version !== 1
      || summary.num_messages !== 0 || summary.next_trace_turn !== 0 || summary.session_summary !== ""
      || summary.generated_title || summary.parent_session_id || summary.session_kind || summary.hidden) return false;
    if (names.has("summary.json.lock") && await read("summary.json.lock") !== "") return false;
    if (names.has("title_refresh_idx") && await read("title_refresh_idx") !== "0") return false;
    if (names.has("prompt_context.json")) {
      const context = JSON.parse(await read("prompt_context.json"));
      if (context.version !== 1 || context.audience !== "primary") return false;
    }

    const lines = (await read("chat_history.jsonl")).split(/\r?\n/).filter(Boolean);
    if (lines.length !== summary.num_chat_messages || (lines.length !== 1 && lines.length !== 2)) return false;
    const system = JSON.parse(lines[0]);
    if (system.type !== "system" || Object.keys(system).length !== 2 || !system.content
      || system.content !== await read("system_prompt.txt")) return false;
    if (lines.length === 2 && !isSystemReminder(JSON.parse(lines[1]))) return false;
    if (names.has("events.jsonl")) {
      for (const line of (await read("events.jsonl")).split(/\r?\n/))
        if (line && !STARTUP_EVENTS.has(JSON.parse(line).type)) return false;
    }
    // 最后核对更新日志和目录变化，捕获读取聊天记录期间新建的消息文件。
    if (names.has("updates.jsonl") && await read("updates.jsonl") !== "") return false;
    const current = await fs.lstat(directory);
    return current.ino === initial.ino && current.ctimeMs === initial.ctimeMs && current.mtimeMs === initial.mtimeMs;
  } catch {
    return false;
  }
}
