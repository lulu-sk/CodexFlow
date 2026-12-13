// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { MODEL_ID } from "../providers/modelCatalog";
import { readModelTail, type ModelReceiptReader } from "../providers/modelReceipt";

/** 恢复后的 Codex 会写入实际应用的线程设置，比终端局部重绘的旧提示更可靠。 */
export function createCodexModelReader(command: string, filePath?: string): ModelReceiptReader | undefined {
  const id = /(?:^|\s)['"]?resume['"]?\s+['"]?([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})['"]?(?:\s|$)/i.exec(command)?.[1];
  // 历史列表可以先于索引加载，直接绑定用户继续的文件，只允许本地和 WSL 的同编号记录。
  if (!id || typeof filePath !== "string" || !path.isAbsolute(filePath) || filePath.includes("\0")) return;
  const file = path.normalize(filePath).replace(/\.jsonl\.zst$/i, ".jsonl");
  if (/^[\\/]{2}/.test(file) && !/^\\\\wsl(?:\.localhost|\$)\\/i.test(file)) return;
  if (!path.basename(file).toLowerCase().endsWith("-" + id.toLowerCase() + ".jsonl")) return;
  const launched = Date.now();
  return async () => {
    const tail = await readModelTail(file);
    if (!tail) return;
    for (const line of tail.split("\n").reverse()) {
      if (!line.includes('"thread_settings_applied"')) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      const payload = event?.payload;
      if (event?.type !== "event_msg" || payload?.type !== "thread_settings_applied" || payload.thread_id !== id) continue;
      const at = Date.parse(event.timestamp);
      const { model, reasoning_effort: effort, service_tier: tier } = payload.thread_settings ?? {};
      if (!Number.isFinite(at) || at < launched || typeof model !== "string" || !MODEL_ID.test(model)
        || typeof effort !== "string" || !/^[a-z]{1,20}$/.test(effort)) return;
      const speed = tier === "priority" || tier === "fast" ? "fast" : tier === "ultrafast" ? "ultrafast" : "standard";
      return { provider: "codex", model, effort, speed, at };
    }
  };
}
