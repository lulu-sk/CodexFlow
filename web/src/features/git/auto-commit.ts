// SPDX-License-Identifier: Apache-2.0

/** 只根据 Git 或提交钩子的明确提示分类，保留完整错误供排查。 */
export function autoCommitFailureKind(message: string) {
  if (/identity unknown|unable to auto-detect email|please tell me who you are|empty ident name|无法自动探测邮件地址/i.test(message)) return "identity";
  if (/permission denied|access is denied|insufficient permission|read-only file system|权限不够|权限不足|拒绝访问|只读文件系统/i.test(message)) return "permission";
  if (/another git process|unable to create .*\.lock.*file exists|cannot lock ref|could not lock|另一个 git 进程/i.test(message)) return "locked";
  if (/unmerged files|needs merge|unresolved conflict|未合并的文件|尚未解决的冲突/i.test(message)) return "conflict";
  if (/\b(?:pre-commit|prepare-commit-msg|commit-msg)\b|hook (?:declined|failed)|提交钩子/i.test(message)) return "hook";
  if (/timeout after \d+ms|timed out|超时/i.test(message)) return "timeout";
  return "unknown";
}

export type AutoCommitFailure = { message: string; tabId: string; count: number };
type NoticeState = {
  failures: Map<string, AutoCommitFailure>;
  queue: string[];
  expanded?: boolean;
};
type NoticeEvent =
  | { type: "failure"; path: string; tabId: string; message: string }
  | { type: "clear"; path: string; committed?: boolean }
  | { type: "show"; path: string; expanded: boolean }
  | { type: "dismiss"; path: string };

/** 队首是当前通知。每个工作树最多排队一次，后续失败只更新它的内容。 */
export function autoCommitNotices(state: NoticeState, event: NoticeEvent): NoticeState {
  const { path } = event;
  const [visible, ...pending] = state.queue;
  const previous = state.failures.get(path);
  switch (event.type) {
    case "show":
      return previous ? { ...state, queue: [path, ...pending.filter(p => p !== path)], expanded: event.expanded } : state;
    case "dismiss":
      return visible === path ? { failures: state.failures, queue: pending } : state;
    case "clear": {
      if (!previous) return visible === path && event.committed === undefined ? { failures: state.failures, queue: pending } : state;
      const failures = new Map(state.failures);
      failures.delete(path);
      const queue = state.queue.filter(p => p !== path);
      if (visible && visible !== path) return { ...state, failures, queue };
      return { failures, queue: event.committed && !queue.length ? [path] : queue };
    }
    case "failure": {
      const message = event.message.replace(/\r\n/g, "\n").trim();
      const repeated = previous?.message === message;
      const failures = new Map(state.failures);
      failures.set(path, { message, tabId: event.tabId, count: repeated ? previous.count + 1 : 1 });
      if (repeated || state.queue.includes(path)) return { ...state, failures };
      // 新失败优先于短暂的恢复提醒。
      return { ...state, failures, queue: state.failures.has(visible) ? [...state.queue, path] : [path] };
    }
  }
}
