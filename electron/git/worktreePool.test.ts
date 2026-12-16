// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { reserveWorktreePool } from "./worktreeOps";

it("同一仓库的工作区编号不能被两个实例同时分配，释放后可再次使用", async () => {
  const key = randomUUID();
  const first = await reserveWorktreePool(key);
  expect(first).toBeDefined();
  try {
    using duplicate = await reserveWorktreePool(key);
    expect(duplicate).toBeUndefined();
    using other = await reserveWorktreePool(randomUUID());
    expect(other).toBeDefined();
  } finally { first?.[Symbol.dispose](); }
  using next = await reserveWorktreePool(key);
  expect(next).toBeDefined();
});
