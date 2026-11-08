// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";

/** 仅在文件不存在时使用初始值，读取失败不得伪装成空数据。 */
export function readStoredJson(filePath: string, initial: unknown): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return initial;
    throw error;
  }
}

/** 原子替换用户状态文件，写入失败时保留旧文件并报告错误。 */
export function writeStoredJson(filePath: string, value: unknown, mode?: number): void {
  const tempPath = `${filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    fs.writeFileSync(tempPath, JSON.stringify(value, null, 2), { encoding: "utf8", mode });
    fs.renameSync(tempPath, filePath);
  } catch (error) {
    try { fs.rmSync(tempPath, { force: true }); } catch {}
    throw error;
  }
}
