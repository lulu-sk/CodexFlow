// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { readGrokSummary } from "../agentSessions/grok/parser";
import { MODEL_ID } from "../providers/modelCatalog";
import type { ModelReceiptReader } from "../providers/modelReceipt";
import { execInWslAsync } from "../wsl";

/** Grok 会在切换后写回当前会话摘要。同一项目下的多个终端必须各自绑定明确编号。 */
export function createGrokModelSession(command: string, cwd: string | undefined, wsl: boolean, distro?: string) {
  if (!cwd) return;
  const resume = /(?:^|\s)['"]?--resume['"]?\s+['"]?([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})['"]?$/i.exec(command)?.[1];
  if (!resume && !/^grok(?: --yolo)?(?: --model [\w.:/+\-]+)?(?: --effort [a-z]+)?$/.test(command)) return;
  const id = resume ?? randomUUID();
  // Grok 的短路径按 URL 编码，超长目录由引擎自行散列，交给原生命令结果确认。
  const project = encodeURIComponent(cwd).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  if (project.length > 255 || project === "." || project === "..") return;
  let home: Promise<string | null> | undefined;
  /** 只读取这个编号对应的摘要，不枚举会话，不回传聊天内容。 */
  const read: ModelReceiptReader = async () => {
    home ??= wsl
      ? execInWslAsync(distro, 'wslpath -w "${GROK_HOME:-$HOME/.grok}"', { timeoutMs: 1500 })
      : Promise.resolve(process.env.GROK_HOME || path.join(os.homedir(), ".grok"));
    const root = await home;
    if (!root) return;
    const row = await readGrokSummary(path.join(root, "sessions", project, id, "summary.json"));
    if (row?.info?.id !== id || typeof row.current_model_id !== "string" || !MODEL_ID.test(row.current_model_id)) return;
    const at = Date.parse(String(row.updated_at));
    if (!Number.isFinite(at)) return;
    const effort = row.reasoning_effort;
    return { provider: "grok", at, model: row.current_model_id,
      effort: typeof effort === "string" && /^[a-z]{1,20}$/.test(effort) ? effort : undefined };
  };
  return { id, command: resume ? command : command + " --session-id " + id, read };
}
