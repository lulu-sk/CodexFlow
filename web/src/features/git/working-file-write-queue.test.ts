// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { expect, it, vi } from "vitest";
import { createWorkingFileWriteQueue } from "./working-file-write-queue";

it("关闭面板时应保存不同仓库和文件的待写内容，同一文件只保存最后一次编辑", async () => {
  vi.useFakeTimers();
  try {
    const write = vi.fn(async () => {});
    const queue = createWorkingFileWriteQueue(write);
    queue.schedule("repo-a", "a.txt", "old");
    queue.schedule("repo-a", "b.txt", "another file");
    queue.schedule("repo-b", "a.txt", "another repository");
    queue.schedule("repo-a", "a.txt", "latest");

    expect(write).not.toHaveBeenCalled();
    queue.flushAll();
    await vi.runAllTimersAsync();

    expect(write.mock.calls).toEqual([
      ["repo-a", "a.txt", "latest"],
      ["repo-a", "b.txt", "another file"],
      ["repo-b", "a.txt", "another repository"],
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("前一次写入未完成时，后一次编辑必须等它写完", async () => {
  let finishFirst!: () => void;
  const first = new Promise<void>((resolve) => { finishFirst = resolve; });
  const write = vi.fn(async () => {}).mockImplementationOnce(() => first);
  const queue = createWorkingFileWriteQueue(write);
  queue.schedule("repo", "file.txt", "first");
  void queue.flush("repo", "file.txt");
  queue.schedule("repo", "file.txt", "second");
  const last = queue.flush("repo", "file.txt");
  expect(write).toHaveBeenCalledTimes(1);
  finishFirst();
  await last;
  expect(write).toHaveBeenLastCalledWith("repo", "file.txt", "second");
});
