// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

type Consumer<T> = { resolve: (value: T) => void; reject: (error: Error) => void; detach: () => void };
type Task<T> = { key: string; priority: number; run: (signal: AbortSignal) => Promise<T>; controller: AbortController; consumers: Set<Consumer<T>>; started: boolean };

/** 合并同图需求并按查看器优先调度；最后一个使用者离开后取消排队或在途请求。 */
export class HistoryDemandQueue<T> {
  private tasks = new Map<string, Task<T>>();
  private active = 0;
  /** 固定并发与队列预算，不随累计浏览图片数增加。 */
  constructor(private concurrency = 1, private capacity = 24, private label = "图片") {}

  /** 每个订阅者独立取消，不中断仍有其他订阅者的同图任务。 */
  acquire(key: string, priority: number, run: Task<T>["run"], signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(new Error(`${this.label}请求已取消`));
    let task = this.tasks.get(key);
    if (!task) {
      if (this.tasks.size >= this.capacity) {
        const displaced = [...this.tasks.values()].filter((item) => !item.started && item.priority > priority).sort((a, b) => b.priority - a.priority)[0];
        if (!displaced) return Promise.reject(new Error(`${this.label}请求队列已满，请重试`));
        this.tasks.delete(displaced.key); displaced.controller.abort();
        for (const consumer of displaced.consumers) { consumer.detach(); consumer.reject(new Error("图片任务已让位于查看器，请重试")); }
        displaced.consumers.clear();
      }
      task = { key, priority, run, controller: new AbortController(), consumers: new Set(), started: false };
      this.tasks.set(key, task);
    }
    task.priority = Math.min(priority, task.priority);
    const current = task;
    return new Promise<T>((resolve, reject) => {
      /** 移除单个使用关系，最后一个使用者取消底层工作。 */
      const cancel = () => {
        current.consumers.delete(consumer); consumer.detach(); reject(new Error(`${this.label}请求已取消`));
        if (!current.consumers.size) {
          if (this.tasks.get(key) === current) this.tasks.delete(key);
          current.controller.abort();
        }
      };
      const consumer: Consumer<T> = { resolve, reject, detach: () => signal?.removeEventListener("abort", cancel) };
      current.consumers.add(consumer);
      signal?.addEventListener("abort", cancel, { once: true });
      this.pump();
    });
  }

  /** 只启动仍有需求的任务，预留并发槽后才读取图片。 */
  private pump(): void {
    while (this.active < this.concurrency) {
      const task = [...this.tasks.values()].filter((item) => !item.started && item.consumers.size).sort((a, b) => a.priority - b.priority)[0];
      if (!task) return;
      task.started = true; this.active++;
      void task.run(task.controller.signal).then((value) => {
        for (const consumer of task.consumers) { consumer.detach(); consumer.resolve(value); }
      }, (reason) => {
        for (const consumer of task.consumers) { consumer.detach(); consumer.reject(reason); }
      }).finally(() => {
        task.consumers.clear(); this.active--;
        if (this.tasks.get(task.key) === task) this.tasks.delete(task.key);
        this.pump();
      });
    }
  }

  /** 关闭能力或应用时释放全部需求。 */
  cancelPrefix(prefix: string): void {
    for (const [key, task] of this.tasks) {
      if (!key.startsWith(prefix)) continue;
      this.tasks.delete(key); task.controller.abort();
      for (const consumer of task.consumers) { consumer.detach(); consumer.reject(new Error(`${this.label}会话已关闭`)); }
      task.consumers.clear();
    }
  }
}
