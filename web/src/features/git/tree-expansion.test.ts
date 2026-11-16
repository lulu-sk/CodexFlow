// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { describe, expect, it } from "vitest";
import { setDirectoryExpansion, setTreeRowExpansion } from "./tree-expansion";

describe("Git 树展开", () => {
  it("递归展开仍跳过超限目录，递归收起则会清掉该目录下的展开状态", () => {
    const nodes = [{
      key: "src", isFile: false, children: [
        { key: "safe", isFile: false, children: [{ key: "index.ts", isFile: true, children: [] }] },
        { key: "large", isFile: false, children: [{ key: "nested", isFile: false, children: [] }] },
      ],
    }];
    const previous = { large: false, nested: true, sibling: true };
    const expanded = setDirectoryExpansion(previous, nodes, true, true, (node) => node.key !== "large");
    expect(expanded).toEqual({ ...previous, src: true, safe: true });
    expect(setDirectoryExpansion(expanded, nodes, false, true)).toEqual({
      src: false, safe: false, large: false, nested: false, sibling: true,
    });
  });

  it("以完整树行操作分组时，包含隐藏子目录并停在下一个分组", () => {
    const rows = [
      { key: "local", kind: "heading" },
      { key: "src", depth: 0, kind: "directory" },
      { key: "nested", depth: 1, kind: "directory" },
      { key: "app.ts", depth: 2, kind: "file" },
      { key: "remote", kind: "heading" },
      { key: "other", depth: 0, kind: "directory" },
    ];
    const previous = { src: false, nested: false, other: false };
    expect(setTreeRowExpansion(previous, rows, "local", true, (row) => row.kind === "directory"))
      .toEqual({ src: true, nested: true, other: false });
  });
});
