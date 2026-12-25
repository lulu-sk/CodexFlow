// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs/promises";
import path from "node:path";
import { antigravityAnchorPath, getSqliteDatabaseConstructor, listConversationTargets, readAntigravityIndexedSummary, resolveAntigravityAnchor } from "./transcript";

/** 正文目录只允许空日志及其父目录。附件、链接和未知文件都保留。 */
async function hasOnlyEmptyLogs(directory: string, logs: string[]): Promise<boolean> {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!logs.some((log) => log.startsWith(file + path.sep)) || !await hasOnlyEmptyLogs(file, logs)) return false;
    } else if (!entry.isFile() || !logs.includes(file) || (await fs.lstat(file)).size !== 0) return false;
  }
  return true;
}

/** 只有同一编号的所有存储都能确认为空才可清理，无需解码任何步骤。 */
export async function isEmptyAntigravitySession(file: string): Promise<boolean> {
  const anchor = resolveAntigravityAnchor(file);
  if (!anchor || anchor.kind === "pb") return false;
  const summary = readAntigravityIndexedSummary(anchor);
  if ((anchor.kind === "residual" && !summary) || summary?.stepCount || summary?.preview) return false;
  const logs = [antigravityAnchorPath(anchor, "transcript"), antigravityAnchorPath(anchor, "residual")];
  const targets = listConversationTargets(anchor);
  let emptyDatabase = false;
  try {
    for (const target of targets) {
      const stat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (!stat) continue;
      if (target === targets[0]) {
        if (!stat.isDirectory() || !await hasOnlyEmptyLogs(target, logs)) return false;
      } else if (target.endsWith(".db")) {
        if (!stat.isFile() || stat.size < 100) return false;
        const Database = getSqliteDatabaseConstructor();
        const db = new Database(target, { readonly: true, fileMustExist: true, timeout: 0 });
        try {
          if (db.prepare("SELECT 1 FROM steps LIMIT 1").get()) return false;
        } finally { db.close(); }
        emptyDatabase = true;
      } else {
        // 仅已核实为空的数据库允许保留非空共享索引，事务日志仍须为空。
        if (!stat.isFile() || target.endsWith(".pb")) return false;
        if (stat.size && !(emptyDatabase && target.endsWith(".db-shm"))) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
