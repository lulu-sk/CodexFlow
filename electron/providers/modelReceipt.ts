// SPDX-License-Identifier: Apache-2.0
import { open } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import type { BuiltInAgentProviderId } from "./ids";
import type { CodexSpeed } from "./modelCatalog";

export type ModelReceipt = {
  at: number;
  provider?: BuiltInAgentProviderId;
  model?: string;
  effort?: string;
  speed?: CodexSpeed;
  followsDefault?: boolean;
  resumedModel?: string;
};
export type ModelReceiptReader = () => Promise<ModelReceipt | undefined>;

/** 只读会话尾部，文件还未创建、已轮换或暂不可用时不阻塞终端。 */
export async function readModelTail(filePath: string, limit = 16 * 1024, cursor?: { offset?: number }) {
  const file = await open(filePath, "r").catch(() => undefined);
  if (!file) return;
  try {
    const { size } = await file.stat();
    const from = cursor?.offset && cursor.offset < size ? cursor.offset : 0;
    const length = Math.min(size - from, limit);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
    // 仅在完整行之后推进，下一次补读未写完的行；文件被覆盖或变短时回退到有限尾部。
    if (cursor) cursor.offset = size - length + buffer.subarray(0, bytesRead).lastIndexOf(10) + 1;
    return buffer.toString("utf8", 0, bytesRead);
  } catch { return; }
  finally { await file.close().catch(() => {}); }
}

/** 仅匹配回车后引擎给出的完整结果。ConPTY 会把空格压缩成光标右移。 */
export function parseModelOutput(provider: BuiltInAgentProviderId, output: string, at: number): ModelReceipt | undefined {
  const text = stripVTControlCharacters(output.replace(/\x1b\[[\d;]*[CGHf]/g, " ")).replace(/[ \t]+/g, " ");
  if (provider === "codex") {
    const match = /• Model changed to ([\w.:/+-]+) ([a-z]+)(?: (standard|fast|ultrafast))? for this session only\b/.exec(text.slice(text.lastIndexOf("• Model changed to ")));
    if (match) return { provider, at, model: match[1], effort: match[2], speed: match[3] as CodexSpeed | undefined };
  } else if (provider === "gemini") {
    const match = /ℹ Model set to ([\w.:/+-]{1,128})(?=\s)/.exec(text.slice(text.lastIndexOf("ℹ Model set to ")));
    if (match) return { provider, at, model: match[1] };
  } else if (provider === "grok") {
    const match = /Switched to ([\w .()+/-]{1,100}?) \(([a-z]+) effort\)/.exec(text.slice(text.lastIndexOf("Switched to ")));
    if (match) return { provider, at, model: match[1], effort: match[2] };
  } else if (provider === "antigravity") {
    const result = text.slice(text.lastIndexOf("⎿"));
    const effort = /^⎿ Effort set to ([a-z]+)(?=\s)/.exec(result);
    if (effort) return { provider, at, effort: effort[1] };
    // 编排模式在冒号后列出规划和执行模型，两者都不是选中的菜单项。
    if (result.startsWith("⎿ Model set to Orchestrator: ")) return { provider, at, model: "Orchestrator" };
    // 只认上下文提示或行尾前的档位，保留模型名自身的括号。
    const model = /^⎿ Model set to ([\w .()+/-]{1,100}?)(?: \(([a-z]+)\)(?= with an? | *(?:[\r\n]|$))| with an? )/i.exec(result);
    if (model) return { provider, at, model: model[1], effort: model[2]?.toLowerCase() };
  }
}
