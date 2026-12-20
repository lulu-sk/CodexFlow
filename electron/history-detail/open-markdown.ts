// SPDX-License-Identifier: Apache-2.0
import { app, shell } from "electron";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DETAIL_MAX_RECORD_BYTES } from "./contracts";

const copies = new Map<string, fs.BigIntStats>();

/** 仅打开本次生成的 Markdown 副本，文件名和扩展名不接受界面传入的值。 */
export async function openHistoryMarkdown(text: unknown): Promise<void> {
  if (typeof text !== "string" || !text || Buffer.byteLength(text) > DETAIL_MAX_RECORD_BYTES)
    throw new Error("历史消息内容无效或过大");
  const file = path.join(app.getPath("temp"), `CodexFlow-${randomUUID()}.md`);
  const handle = await fs.promises.open(file, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text, "utf8");
      copies.set(file, await handle.stat({ bigint: true }));
    } finally {
      await handle.close();
    }
    const error = await shell.openPath(file);
    if (error) throw new Error(error);
  } catch (error) {
    copies.delete(file);
    await fs.promises.unlink(file).catch(() => {});
    throw error;
  }
}

/** 退出时只清理本次生成且未被编辑器改写的副本，已修改的文件留给用户。 */
export function cleanHistoryMarkdownCopies() {
  for (const [file, original] of copies) {
    try {
      const current = fs.lstatSync(file, { bigint: true });
      if (current.isFile() && current.ino === original.ino && current.size === original.size && current.mtimeNs === original.mtimeNs)
        fs.unlinkSync(file);
    } catch { /* 文件可能已被移走或仍由编辑器占用。 */ }
  }
  copies.clear();
}
