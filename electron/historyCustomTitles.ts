// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { HISTORY_CUSTOM_TITLE_MAX_LENGTH, historyCustomTitleKey } from "./agentSessions/shared/sessionLabel";

export const HISTORY_CUSTOM_TITLES_FILE = "history.custom-titles.json";

/** 单独存放用户改过的名字，清索引、换记录文件时仍然保留。 */
export function createHistoryCustomTitleStore(filePath: string) {
  let loaded: Promise<ReadonlyMap<string, string>> | undefined;
  let writes = Promise.resolve();

  /** 缺文件时从空表开始；读取失败时保留原文件并允许重试。 */
  function read(): Promise<ReadonlyMap<string, string>> {
    return loaded ??= fs.readFile(filePath, "utf8").then((raw) => {
      const data: unknown = JSON.parse(raw.replace(/^\uFEFF/, ""));
      if (!data || typeof data !== "object" || Array.isArray(data)
        || Object.values(data).some((title) => typeof title !== "string" || !title.trim() || title.length > HISTORY_CUSTOM_TITLE_MAX_LENGTH))
        throw new Error("历史自定义标题格式无效");
      return new Map<string, string>(Object.entries(data));
    }, (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return new Map<string, string>();
      throw error;
    }).catch((error) => {
      loaded = undefined;
      throw error;
    });
  }

  /** 串行提交原子写入，成功后才公开新标题；空标题恢复自动名称。 */
  function rename(args: { providerId?: unknown; id?: unknown; title?: unknown } | undefined) {
    const { providerId, id, title } = args ?? {};
    if (typeof providerId !== "string" || !["codex", "claude", "gemini", "antigravity", "grok"].includes(providerId)
      || typeof id !== "string" || !id.trim() || id.length > 256
      || typeof title !== "string" || title.length > HISTORY_CUSTOM_TITLE_MAX_LENGTH || /[\r\n\x00]/.test(title))
      throw new Error("无效的历史会话标题");
    const key = historyCustomTitleKey({ providerId, id });
    const name = title.trim();
    const save = writes.then(async () => {
      const current = await read();
      if ((current.get(key) || "") === name) return;
      const next = new Map(current);
      if (name) next.set(key, name);
      else next.delete(key);
      const temp = `${filePath}.${randomUUID()}.tmp`;
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      try {
        await fs.writeFile(temp, JSON.stringify(Object.fromEntries(next)), "utf8");
        await fs.rename(temp, filePath);
      } catch (error) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
      loaded = Promise.resolve(next);
    });
    writes = save.catch(() => undefined);
    return save.then(() => ({ key, title: name }));
  }

  return { read, rename };
}
