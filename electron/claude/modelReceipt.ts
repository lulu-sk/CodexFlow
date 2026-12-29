// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { CLAUDE_LONG_CONTEXT, claudeModelId, isModelIdForProvider } from "../providers/modelCatalog";
import { execInWslAsync } from "../wsl";
import { readModelTail, type ModelReceipt, type ModelReceiptReader } from "../providers/modelReceipt";

/** 只解析本次会话中引擎生成的命令结果，绝不把用户输入或对话正文传给菜单。 */
export function parseClaudeReceipt(tail: string, sessionId: string, resumedAt?: number): ModelReceipt | undefined {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes("<local-command-stdout>") && !(resumedAt && line.includes('"assistant"'))) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.sessionId !== sessionId || entry.isSidechain) continue;
    // 继续对话时，旧的 /model 输出不代表恢复值。只把主会话最后的回复型号用作初始线索。
    if (resumedAt && entry.type === "assistant" && entry.message?.role === "assistant") {
      const model = claudeModelId(entry.message.model);
      if (model) return { at: 0, resumedModel: model, longContext: entry.message.model.endsWith("[1m]") };
      continue;
    }
    if (entry.type !== "user" || entry.message?.role !== "user") continue;
    // 旧版没有来源标记，必须有同一次操作生成的父命令，不能接受普通聊天里的仿造文本。
    if (entry.rowSource !== "local") {
      if (entry.rowSource !== undefined || !entry.parentUuid || !entry.promptId) continue;
      let parent;
      try { parent = JSON.parse(lines[i - 1]); } catch { continue; }
      if (parent?.uuid !== entry.parentUuid || parent.promptId !== entry.promptId || parent.sessionId !== sessionId
        || !/^<command-name>\/(model|effort)<\/command-name>/.test(parent.message?.content)) continue;
    }
    const text = entry.message.content;
    const at = Date.parse(entry.timestamp);
    if (!Number.isFinite(at) || (resumedAt && at < resumedAt) || typeof text !== "string") continue;
    const effort = /^<local-command-stdout>Set effort level to ([a-z]{1,20})\b/.exec(text);
    if (effort) return { at, effort: effort[1] };
    // 同一系列可同时列出多个版本，只保留型号和紧随其后的版本号。
    const model = /^<local-command-stdout>Set model to `?([A-Za-z0-9_.:/+-]{1,128}\b(?: \d+(?:\.\d+)?\b)?)/.exec(text);
    if (model) {
      const receipt: ModelReceipt = { at, model: model[1], followsDefault: text.includes("(default)") };
      if (!receipt.followsDefault && CLAUDE_LONG_CONTEXT.test(text)) receipt.longContext = true;
      return receipt;
    }
  }
}

/** 恢复时沿用已指定的会话编号，新会话才分配编号。绝不按目录内的修改时间猜测。 */
export function createClaudeModelSession(command: string, cwd: string | undefined, wsl: boolean, distro?: string, resumeId?: string) {
  if (!cwd) return;
  if (resumeId !== undefined) {
    if (typeof resumeId !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(resumeId)
      || /(?:^|\s)['"]?--resume['"]?\s+['"]?([a-f0-9-]+)['"]?(?=[\s;]|$)/i.exec(command)?.[1] !== resumeId) return;
  } else {
    const launch = /^claude(?: --dangerously-skip-permissions)?(?: --model (?:[\w.:/+\-]+|"(\S+\[1m\])"))?(?: --effort [a-z]+)?$/.exec(command);
    if (!launch || (launch[1] && !isModelIdForProvider("claude", launch[1]))) return;
  }
  const id = resumeId ?? randomUUID();
  const resumedAt = resumeId ? Date.now() : undefined;
  // 只在首次恢复时扩大窗口，容纳较长的最后一条回复。切换只查末尾的短回执。
  let tailBytes = resumeId ? 128 * 1024 : 16 * 1024;
  const project = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  let home: Promise<string | null> | undefined;
  /** 只在需要确认命令时读取文件尾部，兼容尚未落盘、截断行及关闭中的终端。 */
  const read: ModelReceiptReader = async () => {
    try {
      home ??= wsl
        ? execInWslAsync(distro, 'wslpath -w "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"', { timeoutMs: 1500 })
        : Promise.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"));
      const root = await home;
      if (!root) return;
      const tail = await readModelTail(path.join(root, "projects", project, id + ".jsonl"), tailBytes);
      if (!tail) return;
      tailBytes = 16 * 1024;
      return parseClaudeReceipt(tail, id, resumedAt);
    } catch { return undefined; }
  };
  return { id, command: resumeId ? command : command + " --session-id " + id, read };
}
