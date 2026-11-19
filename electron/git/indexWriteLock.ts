// SPDX-License-Identifier: Apache-2.0

import { AsyncLocalStorage } from "node:async_hooks";
import { toFsPathKey } from "./pathKey";

const waitingByIndex = new Map<string, Set<() => void>>();
const ownedIndexes = new AsyncLocalStorage<Set<string>>();
const indexWriters = new Set([
  "add", "am", "apply", "checkout", "checkout-index", "cherry-pick", "clean", "commit", "merge",
  "mv", "pull", "read-tree", "rebase", "reset", "restore", "revert", "rm", "sparse-checkout",
  "switch", "update-index", "write-tree",
]);

/** 跳过 Git 全局参数，只按子命令判断是否需要协调索引写入。 */
export function getIndexWriterOffset(argv: string[]): number {
  let i = 0;
  while (i < argv.length && argv[i].startsWith("-")) {
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"].includes(argv[i])) i++;
    i++;
  }
  const command = argv[i];
  if (command === "stash") return ["list", "show"].includes(argv[i + 1]) ? -1 : i;
  if (command === "submodule") return ["add", "update", "deinit", "absorbgitdirs"].includes(argv[i + 1]) ? i : -1;
  if (command === "apply") {
    const end = argv.indexOf("--", i + 1);
    const flags = argv.slice(i + 1, end < 0 ? undefined : end);
    if (flags.some((arg) => ["--numstat", "--stat", "--summary"].includes(arg))
      && !flags.some((arg) => ["--apply", "--index", "--cached", "--3way"].includes(arg))) return -1;
  }
  return indexWriters.has(command) ? i : -1;
}

/** 同一索引的写入依次执行；等候期间允许取消或超时，结束后移除空队列。 */
export async function withIndexWriteLock<T>(
  indexPath: string, timeoutMs: number, signal: AbortSignal | undefined, write: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted) throw new Error("aborted");
  const key = toFsPathKey(indexPath);
  if (ownedIndexes.getStore()?.has(key)) return write();
  let waiting = waitingByIndex.get(key);
  if (!waiting) {
    waiting = new Set();
    waitingByIndex.set(key, waiting);
  } else {
    const queue = waiting;
    await new Promise<void>((resolve, reject) => {
      /** 唤醒或移除等待者时一起释放计时器和取消监听。 */
      function finish(error?: string): void {
        queue.delete(resume);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (error) reject(new Error(error));
        else resolve();
      }
      /** 将写入权交给队首。 */
      const resume = () => finish();
      /** 撤销尚未启动的命令。 */
      const cancel = () => finish("aborted");
      const timer = setTimeout(() => finish(`等待 Git 索引写入超时（${timeoutMs}ms）`), timeoutMs);
      queue.add(resume);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }
  try {
    if (signal?.aborted) throw new Error("aborted");
    return await write();
  } finally {
    const next = waiting.values().next().value;
    if (next) next();
    else waitingByIndex.delete(key);
  }
}

/** 按固定顺序保留提交涉及的索引，直到暂存区恢复；内部写命令沿用同一份锁。 */
export function withIndexTransaction<T>(
  paths: string[], timeoutMs: number, signal: AbortSignal | undefined, write: () => Promise<T>,
): Promise<T> {
  const keys = [...new Set(paths.map(toFsPathKey))].sort();
  const owned = new Set(ownedIndexes.getStore());
  /** 统一加锁顺序，避免多仓提交互相等待。 */
  function acquire(position: number): Promise<T> {
    if (position === keys.length) return ownedIndexes.run(owned, write);
    const key = keys[position];
    return withIndexWriteLock(key, timeoutMs, signal, async () => {
      owned.add(key);
      try { return await acquire(position + 1); }
      finally { owned.delete(key); }
    });
  }
  return acquire(0);
}
