// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fsp from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { searchAt, setActiveRoots } from "./fileIndex";
import { searchFileIndexCandidates } from "./fileIndexSearch";

vi.mock("chokidar", () => ({ default: { watch: () => ({ on: vi.fn(), close: vi.fn() }) } }));
vi.mock("./debugConfig", () => ({ getDebugConfig: () => ({ fileIndex: { debug: false } }) }));

describe("electron/fileIndexSearch", () => {
  it("中间目录或单词同首字母时仍能找到完整片段", () => {
    for (const [query, rel] of [
      ["src/Main.ts", "src/Module/Main.ts"], ["build report", "Build Result Report.md"],
      ["lib/index.ts", "lib/internal/index.ts"], ["src/Panel", "src/pages/QuickPanel.tsx"],
      ["src/Main.ts", "src/Module/MyMain.ts"],
    ])
      expect(searchFileIndexCandidates({ files: [rel], dirs: [], query, limit: 1 })[0]?.rel).toBe(rel);
  });

  it("完整路径和路径前缀优先，文件名缩写不受同名目录首字母干扰", () => {
    const files = Array.from({ length: 60 }, (_, i) => "src/old-" + i + ".ts");
    files.push("src/SearchOptions.ts", "src/Module/Main.ts", "src/Main.ts", "src/QuickPanel.ts", "src/QP.ts");
    for (const [query, expected] of [["SO", "src/SearchOptions.ts"], ["src/Main.ts", "src/Main.ts"], ["src/QP", "src/QP.ts"]])
      expect(searchFileIndexCandidates({ files, dirs: [], query, limit: 1 })[0]?.rel).toBe(expected);
  });

  it("截取前识别两字母词首、空格和路径，不返回仅匹配父目录的项", () => {
    const files = Array.from({ length: 100 }, (_, i) => "src/module" + i + ".ts");
    files.push("src/QuickPanel.tsx", "src/Build Report.md", "src/Square.ts");
    for (const [query, expected] of [["QP", "src/QuickPanel.tsx"], ["src\\QP", "src/QuickPanel.tsx"], ["bu rep", "src/Build Report.md"]])
      expect(searchFileIndexCandidates({ files, dirs: [], query, limit: 1 })[0]?.rel).toBe(expected);
    for (const query of ["src/missing", "qr"])
      expect(searchFileIndexCandidates({ files, dirs: [], query, limit: 1 })).toEqual([]);
  });

  it("@/ 在截取结果前排除文件和规则，普通检索仍返回文件", async () => {
    const files = Array.from({ length: 60 }, (_, i) => "docs-" + i + ".md");
    const cache = vi.spyOn(fsp, "readFile").mockResolvedValueOnce(JSON.stringify({ files: [...files, "docs/AGENTS.md"], dirs: ["docs"] }));
    try {
      const args = { root: "sample-repo", query: "docs", limit: 50 };
      const mixed = await searchAt({ ...args, scope: "files" });
      expect(mixed.items).toHaveLength(50);
      expect(mixed.items.every(item => !item.isDir)).toBe(true);
      expect((await searchAt({ ...args, scope: "dirs" })).items).toMatchObject([{ rel: "docs", isDir: true }]);
    } finally {
      cache.mockRestore();
      setActiveRoots([]);
    }
  });

  it("空查询：按 dirs -> files 返回种子结果", () => {
    const res = searchFileIndexCandidates({
      files: ["b.txt", "c.txt"],
      dirs: ["a", "z"],
      query: "",
      limit: 3,
    });
    expect(res.map((x) => `${x.isDir ? "D" : "F"}:${x.rel}`)).toEqual(["D:a", "D:z", "F:b.txt"]);
  });

  it("文件和目录的类型加分不能让无关路径入选", () => {
    for (const query of ["missing", "missing/path"]) {
      expect(searchFileIndexCandidates({ files: ["README.md"], dirs: ["docs"], query, limit: 5 })).toEqual([]);
    }
  });

  it("前缀命中应优先于仅包含命中", () => {
    const res = searchFileIndexCandidates({
      files: ["abc/def.txt", "abc/xxdefyy.txt"],
      dirs: [],
      query: "def",
      limit: 2,
    });
    expect(res[0]?.rel).toBe("abc/def.txt");
  });

  it("ASCII 大小写不敏感", () => {
    const res = searchFileIndexCandidates({
      files: ["docs/ReadMe.MD"],
      dirs: [],
      query: "readme",
      limit: 5,
    });
    expect(res[0]?.rel).toBe("docs/ReadMe.MD");
  });

  it("支持轻量子序列匹配（避免必须连续包含）", () => {
    const res = searchFileIndexCandidates({
      files: ["config.ts", "compile.ts"],
      dirs: [],
      query: "cfg",
      limit: 5,
    });
    // config: c...f...g
    expect(res.some((x) => x.rel === "config.ts")).toBe(true);
  });

  it("limit 生效且不会返回超过上限的结果", () => {
    const files = Array.from({ length: 100 }, (_, i) => `src/file-${i}.ts`);
    const res = searchFileIndexCandidates({ files, dirs: [], query: "file", limit: 7 });
    expect(res.length).toBe(7);
  });
});

