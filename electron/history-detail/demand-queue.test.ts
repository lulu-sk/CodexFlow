// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { describe, expect, it } from "vitest";
import { HistoryDemandQueue } from "./demand-queue";

/** 等待当前任务完成回调和下一次调度。 */
async function settle() { for (let index = 0; index < 8; index++) await Promise.resolve(); }

describe("图片有界需求队列", () => {
  it("同图复用，单个取消不影响另一使用者，离屏排队任务不启动", async () => {
    const queue = new HistoryDemandQueue<number>(1, 3);
    let finish!: (value: number) => void;
    let executions = 0;
    const first = new AbortController();
    const a = queue.acquire("same", 2, async () => { executions++; return new Promise<number>((resolve) => { finish = resolve; }); }, first.signal);
    const b = queue.acquire("same", 0, async () => 2);
    first.abort(); await expect(a).rejects.toThrow(/取消/);
    const offscreen = new AbortController();
    const obsolete = queue.acquire("obsolete", 2, async () => { executions++; return 3; }, offscreen.signal);
    offscreen.abort(); await expect(obsolete).rejects.toThrow(/取消/);
    finish(7); expect(await b).toBe(7); await settle();
    expect(executions).toBe(1);
  });
  it("查看器优先，队列满时不分配或执行更多图片", async () => {
    const queue = new HistoryDemandQueue<number>(1, 3);
    let finish!: (value: number) => void;
    const order: string[] = [];
    const active = queue.acquire("active", 2, () => new Promise<number>((resolve) => { finish = resolve; }));
    const thumb = queue.acquire("thumb", 2, async () => { order.push("thumb"); return 2; });
    const original = queue.acquire("original", 0, async () => { order.push("original"); return 3; });
    await expect(queue.acquire("excess", 2, async () => 4)).rejects.toThrow(/已满/);
    finish(1); await Promise.all([active, thumb, original]);
    expect(order).toEqual(["original", "thumb"]);
  });
  it("满队列中的缩略图可让位于原图，已启动任务不被抢占", async () => {
    const queue = new HistoryDemandQueue<number>(1, 2);
    let finish!: (value: number) => void;
    const active = queue.acquire("active", 2, () => new Promise<number>((resolve) => { finish = resolve; }));
    const thumb = queue.acquire("thumb", 2, async () => { throw new Error("不应启动"); });
    const rejected = expect(thumb).rejects.toThrow(/让位/);
    const original = queue.acquire("original", 0, async () => 3);
    await rejected;
    finish(1);
    expect(await active).toBe(1); expect(await original).toBe(3);
  });
});
