// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/**
 * 按仓库和文件保留最后一次编辑，并按顺序写入同一个文件。
 */
export function createWorkingFileWriteQueue(
  write: (repoRoot: string, path: string, content: string) => Promise<void>,
) {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; write: () => Promise<void> }>();
  const writing = new Map<string, Promise<void>>();

  /** 把指定文件的编辑排到已有写入后面。 */
  function flushKey(key: string): Promise<void> | undefined {
    const item = pending.get(key);
    const previous = writing.get(key);
    if (!item) return previous;
    clearTimeout(item.timer);
    pending.delete(key);
    const result = (previous ? previous.then(item.write, item.write) : item.write()).finally(() => {
      if (writing.get(key) === result) writing.delete(key);
    });
    writing.set(key, result);
    return result;
  }

  return {
    /** 只合并同一文件的连续编辑。 */
    schedule(repoRoot: string, path: string, content: string): void {
      const key = `${repoRoot}\0${path}`;
      const earlier = pending.get(key);
      if (earlier) clearTimeout(earlier.timer);
      const timer = setTimeout(() => { void flushKey(key); }, 180);
      pending.set(key, { timer, write: () => write(repoRoot, path, content) });
    },
    /** 在重新读取指定文件前写完已有编辑。 */
    flush(repoRoot: string, path: string): Promise<void> | undefined {
      return flushKey(`${repoRoot}\0${path}`);
    },
    /** 工作台关闭时立即提交尚未写入的编辑。 */
    flushAll(): void {
      for (const key of pending.keys()) void flushKey(key);
    },
  };
}
