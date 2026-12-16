// SPDX-License-Identifier: Apache-2.0
import { createReadStream, promises as fs } from "node:fs";
import { readBufferHistoryLines } from "./historyLineReader";

/** 分块读取新增通知，只推进到完整行，写到一半的汉字和正文留到下次一起读。 */
export async function readNotifyEntries<T>(source: { filePath: string; offset: number; isActive?: () => boolean }, parse: (line: string) => T | null): Promise<T[]> {
  const entries: T[] = [];
  try {
    const stat = await fs.stat(source.filePath);
    if (!stat.isFile() || source.isActive?.() === false) return [];
    if (stat.size < source.offset) source.offset = 0;
    const start = source.offset;
    if (start === stat.size) return [];
    let next = start;
    await readBufferHistoryLines(createReadStream(source.filePath, { start, end: stat.size - 1 }), (line, pos) => {
      if (!pos.terminated || source.isActive?.() === false) return false;
      const entry = parse(line);
      if (entry) entries.push(entry);
      next = start + pos.offset + pos.length + 1;
      return true;
    });
    if (source.isActive?.() === false) return [];
    source.offset = next;
    return entries;
  } catch {
    return [];
  }
}
