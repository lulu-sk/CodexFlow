// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import type { Message } from "../../history";

/** 启动记录很小，大文件、链接或异常编码均不参与清理。 */
export async function readStartupFile(file: string): Promise<string> {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("无法确认启动记录");
  return new TextDecoder("utf-8", { fatal: true }).decode(await fs.readFile(file));
}

/**
 * 判断会话中是否存在有效输入输出，单独发送的图片也要保留。
 *
 * 说明：
 * - 主通道：input_text / output_text
 * - 兼容旧格式：user/assistant 的 text 也视为有效（避免把旧日志误判为空历史）
 * - 保留工具交互，忽略 instructions/environment_context 等自动上下文
 */
export function hasNonEmptyIOFromMessages(messages: Message[] | null | undefined): boolean {
  try {
    for (const m of (messages || [])) {
      const role = String((m as any)?.role || "").toLowerCase();
      const items = Array.isArray((m as any)?.content) ? (m as any).content : [];
      for (const it of items) {
        const ty = String((it as any)?.type || "").toLowerCase();
        if (ty === "image" || ty === "input_image" || ty === "tool_call" || ty === "tool_result" || it?.interaction) return true;
        const txt = String((it as any)?.text || "").trim();
        if (!txt) continue;
        if (ty === "input_text" || ty === "output_text" || ty === "context_summary" || ty === "local_command") return true;
        if (ty === "text" && (role === "user" || role === "assistant")) return true;
      }
    }
  } catch { return true; }
  return false;
}

