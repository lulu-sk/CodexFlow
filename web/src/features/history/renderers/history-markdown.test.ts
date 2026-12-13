// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { describe, expect, it } from "vitest";
import {
  formatHistoryLocalPathPositionSuffix,
  readHistoryMarkdownCodeBlock,
  resolveHistoryLocalPathLink,
  shouldAppendHistoryLocalPathPositionSuffix,
  stripHistoryLocalPathPositionLabel,
  transformHistoryMarkdownUrl,
} from "./history-markdown";

describe("resolveHistoryLocalPathLink", () => {
  it("支持解析 WSL 绝对路径并移除行号", () => {
    const link = resolveHistoryLocalPathLink("/mnt/g/repo/src/App.tsx:81");
    expect(link).toEqual({
      rawPath: "/mnt/g/repo/src/App.tsx:81",
      openPath: "/mnt/g/repo/src/App.tsx",
      line: 81,
      column: undefined,
    });
  });

  it("支持解析 Windows 盘符路径并移除行列号", () => {
    const link = resolveHistoryLocalPathLink("C:\\work\\demo\\main.cs:120:8");
    expect(link).toEqual({
      rawPath: "C:\\work\\demo\\main.cs:120:8",
      openPath: "C:\\work\\demo\\main.cs",
      line: 120,
      column: 8,
    });
  });

  it("支持解析 slash-prefixed Windows 盘符路径并保留定位信息", () => {
    const link = resolveHistoryLocalPathLink("/G:/Unity/Project/Client/Assets/file.cs#L2629");
    expect(link).toEqual({
      rawPath: "/G:/Unity/Project/Client/Assets/file.cs#L2629",
      openPath: "/G:/Unity/Project/Client/Assets/file.cs",
      line: 2629,
      column: undefined,
    });
  });

  it("支持解析 file URI 并移除 #L 行号锚点", () => {
    const link = resolveHistoryLocalPathLink("file:///C:/work/demo/main.cs#L42");
    expect(link).toEqual({
      rawPath: "C:\\work\\demo\\main.cs#L42",
      openPath: "C:\\work\\demo\\main.cs",
      line: 42,
      column: undefined,
    });
  });

  it("支持解析带 query 的 file URI，且保留 #L 行号锚点", () => {
    const link = resolveHistoryLocalPathLink("file:///C:/work/demo/main.cs?download=1#L7");
    expect(link).toEqual({
      rawPath: "C:\\work\\demo\\main.cs#L7",
      openPath: "C:\\work\\demo\\main.cs",
      line: 7,
      column: undefined,
    });
  });

  it("本地路径存在非行号 hash 时仍可打开真实路径", () => {
    const link = resolveHistoryLocalPathLink("/mnt/g/repo/README.md#section");
    expect(link).toEqual({
      rawPath: "/mnt/g/repo/README.md#section",
      openPath: "/mnt/g/repo/README.md",
      line: undefined,
      column: undefined,
    });
  });

  it("文件名里的编码井号和百分号不会被截断或解码两次", () => {
    expect(resolveHistoryLocalPathLink("file:///C:/workspace/a%23b%2523.txt#L7")).toMatchObject({ openPath: "C:\\workspace\\a#b%23.txt", line: 7 });
    expect(resolveHistoryLocalPathLink("C:/workspace/a%23b.md:8-10")).toMatchObject({ openPath: "C:/workspace/a#b.md", line: 8 });
    expect(resolveHistoryLocalPathLink("C:%5Cworkspace%5Cmain.cs#L42")).toMatchObject({ openPath: "C:\\workspace\\main.cs", line: 42 });
  });

  it("非本地路径链接返回 null", () => {
    expect(resolveHistoryLocalPathLink("https://example.com/docs")).toBeNull();
  });
});

describe("transformHistoryMarkdownUrl", () => {
  it("保留 Windows 本地绝对路径链接，避免被清空为危险协议", () => {
    expect(transformHistoryMarkdownUrl("C:\\ProgramData\\NVIDIA Corporation\\NVIDIA app\\UpdateFramework"))
      .toBe("C:\\ProgramData\\NVIDIA Corporation\\NVIDIA app\\UpdateFramework");
  });

  it("保留 file URI 本地链接", () => {
    expect(transformHistoryMarkdownUrl("file:///C:/work/demo/main.cs#L42"))
      .toBe("file:///C:/work/demo/main.cs#L42");
  });

  it("继续拦截不安全协议", () => {
    expect(transformHistoryMarkdownUrl("javascript:alert(1)")).toBe("");
  });
});

describe("formatHistoryLocalPathPositionSuffix", () => {
  it("line+column 时返回 :line:column", () => {
    expect(formatHistoryLocalPathPositionSuffix({ line: 205, column: 3 })).toBe(":205:3");
  });

  it("仅 line 时返回 :line", () => {
    expect(formatHistoryLocalPathPositionSuffix({ line: 205, column: undefined })).toBe(":205");
  });

  it("无效 line 时返回空字符串", () => {
    expect(formatHistoryLocalPathPositionSuffix({ line: undefined, column: 5 })).toBe("");
  });
});

describe("shouldAppendHistoryLocalPathPositionSuffix", () => {
  it("链接文本未包含行号时应追加后缀", () => {
    expect(shouldAppendHistoryLocalPathPositionSuffix("accountStorage.ts", { line: 205, column: undefined })).toBe(true);
  });

  it("链接文本已包含 :line 时不应重复追加", () => {
    expect(shouldAppendHistoryLocalPathPositionSuffix("accountStorage.ts:205", { line: 205, column: undefined })).toBe(false);
  });

  it("链接文本已包含 #Lline 时不应重复追加", () => {
    expect(shouldAppendHistoryLocalPathPositionSuffix("accountStorage.ts#L205", { line: 205, column: undefined })).toBe(false);
  });

  it("链接文本已包含相同行号（无列号）时，不应因链接含列号而重复追加", () => {
    expect(shouldAppendHistoryLocalPathPositionSuffix("accountStorage.ts:205", { line: 205, column: 3 })).toBe(false);
  });
});

describe("stripHistoryLocalPathPositionLabel", () => {
  it("只去掉当前链接的行列后缀，保留可读文件名", () => {
    expect(stripHistoryLocalPathPositionLabel("main.ts:42:3", { line: 42 })).toBe("main.ts");
    expect(stripHistoryLocalPathPositionLabel("创建流程#L42C3", { line: 42 })).toBe("创建流程");
    expect(stripHistoryLocalPathPositionLabel("main.ts#42", { line: 42 })).toBe("main.ts");
    expect(stripHistoryLocalPathPositionLabel("main.ts:420", { line: 42 })).toBe("main.ts:420");
    expect(stripHistoryLocalPathPositionLabel("问题 42", { line: 42 })).toBe("问题 42");
  });
});

describe("readHistoryMarkdownCodeBlock", () => {
  it("从普通 fenced（围栏）代码读取 bat 语言，保留缩进和命令内容", () => {
    const text = '  set "EXAMPLE_MIRROR=https://example.com/releases/" && npm ci  ';
    expect(readHistoryMarkdownCodeBlock({
      type: "element",
      tagName: "pre",
      children: [{
        type: "element",
        tagName: "code",
        properties: { className: ["language-bat"] },
        children: [{ type: "text", value: `${text}\n` }],
      }],
    })).toEqual({ language: "bat", text });
  });

  it("从语法高亮的逐行节点恢复换行和空行，复制时不连成一行", () => {
    expect(readHistoryMarkdownCodeBlock({
      type: "element",
      tagName: "pre",
      properties: { "data-language": "typescript" },
      children: [{
        type: "element",
        tagName: "code",
        children: [
          { type: "element", tagName: "span", properties: { "data-line": "" }, children: [
            { type: "element", tagName: "span", children: [{ type: "text", value: "  const " }] },
            { type: "text", value: "value = 1;" },
          ] },
          { type: "text", value: "\n" },
          { type: "element", tagName: "span", properties: { "data-line": "" }, children: [] },
          { type: "element", tagName: "span", properties: { "data-line": "" }, children: [{ type: "text", value: "console.log(value);" }] },
        ],
      }],
    })).toEqual({ language: "typescript", text: "  const value = 1;\n\nconsole.log(value);" });
  });
});
