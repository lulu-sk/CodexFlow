// SPDX-License-Identifier: Apache-2.0

type Notice = { title?: string; message?: string };
type Confirmation = Notice & {
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  signal?: AbortSignal;
  confirmDelaySeconds?: number;
  alternative?: { label: string; disabled?: boolean; choose: () => void };
  details?: { label: string; text: string; expanded?: boolean; hidePreview?: boolean }[];
  checksLabel?: string;
  checks?: { label: string; onConfirm: () => void }[];
};
type Request = Partial<Confirmation> & { resolve?: (accepted: boolean) => void };

const queue: Request[] = [];
const listeners = new Set<() => void>();

/** 同一窗口一次只显示一条消息，避免后来的提示覆盖尚未答复的确认。 */
function enqueue(request: Request) {
  queue.push(request);
  if (queue.length === 1) listeners.forEach((notify) => notify());
}

/** 显示无需返回结果的应用内提示。 */
export function showNotice(notice: string | Notice) {
  enqueue(typeof notice === "string" ? { message: notice } : notice);
}

/** 只有用户点了明确的操作按钮才允许继续。 */
export function confirmAction(options: Confirmation): Promise<boolean> {
  return new Promise((resolve) => {
    const { signal } = options;
    if (signal?.aborted) return resolve(false);
    const request: Request = { ...options, resolve: accepted => {
      signal?.removeEventListener("abort", cancel);
      resolve(accepted);
    } };
    /** 失效请求可能还在排队，不能顺带关闭前面的弹窗。 */
    const cancel = () => {
      const index = queue.indexOf(request);
      if (index === 0) messageDialogs.finish(request, false);
      else if (index > 0) {
        queue.splice(index, 1);
        resolve(false);
      }
    };
    signal?.addEventListener("abort", cancel, { once: true });
    enqueue(request);
  });
}

export const messageDialogs = {
  /** 订阅当前窗口的弹窗变化。 */
  subscribe(notify: () => void) {
    listeners.add(notify);
    return () => listeners.delete(notify);
  },
  /** 返回当前请求，队列为空时不展示弹窗。 */
  current(): Request | undefined {
    return queue[0];
  },
  /** 旧按钮的重复事件不能替下一条消息作答。 */
  finish(request: Request, accepted: boolean, checked: number[] = []) {
    if (queue[0] !== request) return;
    queue.shift();
    if (accepted) for (const index of checked) request.checks?.[index]?.onConfirm();
    request.resolve?.(accepted);
    listeners.forEach((notify) => notify());
  },
};
