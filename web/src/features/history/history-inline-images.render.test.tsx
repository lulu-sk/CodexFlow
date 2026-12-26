// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)


import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessageContent } from "@/app/app-shared";
import { HistoryTextWithInlineImages, resolveHistoryInlineImageRenderState } from "./history-inline-images";
import { applyHistoryFindHighlights } from "./find/history-find";

const preview = vi.hoisted(() => ({ openDialog: vi.fn() }));
vi.mock("@/components/ui/interactive-image-preview", () => ({
  /** 只替换图片加载，保留正文、预览按钮和图片配对的真实渲染。 */
  default: ({ src, fallbackSrc, alt, children }: any) => children({
    hasPreview: true,
    hoverTriggerProps: {},
    openDialog: preview.openDialog,
    imageProps: { src, alt, "data-fallback-src": fallbackSrc },
  }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let mountedRoot: Root | undefined;

/** 挂载包含真实 Markdown 和图片配对状态的历史正文。 */
async function renderText(text: string, options: { images?: MessageContent[]; pending?: boolean } = {}): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const inlineImageState = resolveHistoryInlineImageRenderState([{
    messageKey: "message",
    message: { role: "assistant", content: [{ type: "text", text }, ...(options.images || [])] },
  }]);
  mountedRoot = createRoot(host);
  await act(async () => mountedRoot?.render(
    <div data-history-message-key="message">
      <HistoryTextWithInlineImages text={text} textItemKey="message:content:0" inlineImageState={inlineImageState} preview={options.pending} />
    </div>,
  ));
  return host;
}

afterEach(() => {
  act(() => mountedRoot?.unmount());
  mountedRoot = undefined;
  document.body.innerHTML = "";
  delete (window as any).host;
  vi.clearAllMocks();
});

describe("历史 Markdown 与图片混排", () => {
  it("成品图按原文件名预览，普通链接和图片仍按网址解码", async () => {
    const paths = ["X:/example/output%2Fresult.png", "X:/example/图#1.png", "X:/example/output.png#1.png"];
    const resolvePaths = vi.fn().mockResolvedValue({ ok: true, value: paths.map((path) => ({ path, directory: false })) });
    (window as any).host = { history: { resolvePaths } };
    const host = await renderText([
      ...paths.map((path) => ':codex-file-citation{path="' + path + '" purpose="output"}'),
      "[普通链接](X:/example/output%2Fresult.png)", "![普通图片](X:/example/图%231.png#preview)",
    ].join("\n\n"));
    expect(Array.from(host.querySelectorAll("img"), (img) => [img.alt, img.getAttribute("src")])).toEqual([
      [paths[0], "file:///X:/example/output%252Fresult.png"],
      [paths[1], "file:///X:/example/%E5%9B%BE%231.png"],
      [paths[2], "file:///X:/example/output.png%231.png"],
      ["X:/example/output/result.png", "file:///X:/example/output/result.png"],
      [paths[1], "file:///X:/example/%E5%9B%BE%231.png"],
    ]);
  });

  it("表格里的成品图能点开，整表复制只保留文件名和图片说明", async () => {
    const path = "X:/example/output/result.png";
    const copyText = vi.fn().mockResolvedValue({ ok: true });
    const openPath = vi.fn().mockResolvedValue({ ok: true });
    const resolvePaths = vi.fn().mockResolvedValue({ ok: true, value: [{ path, directory: false }] });
    (window as any).host = { history: { resolvePaths }, utils: { copyText, openPath } };
    const host = await renderText('|成品|对照|\n|---|---|\n|:codex-file-citation{path="' + path + '" purpose="output"}|![示例图](X:/example/demo.png)|');
    const deadline = Date.now() + 4000;
    while (!host.querySelector("td a") && Date.now() < deadline)
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(host.querySelectorAll("td img")).toHaveLength(2);
    expect(host.querySelector("td a")?.textContent).toBe("result.png");
    await act(async () => host.querySelector<HTMLAnchorElement>("td a")?.click());
    expect(openPath).toHaveBeenCalledWith(path);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="history:copyTable"]')?.click());
    expect(copyText).toHaveBeenCalledWith("成品\t对照\nresult.png\t示例图");
  });

  it("一条本地图片链接不会让整篇报告失去表格、加粗、引用和连续列表", async () => {
    const openPath = vi.fn().mockResolvedValue({ ok: true });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPath, openPathAtPosition } };
    const host = await renderText([
      "> 审查结果",
      "",
      "**需要修复**，查看 `TreeController`。",
      "",
      "| 问题 | 判断 |",
      "|---|---|",
      "| 图标 | 需要透明背景 |",
      "",
      "1. **修复图标**",
      "",
      "   查看[图标对照](C:/workspace/fixtures/icons.png)。",
      "",
      "   保留原有交互。",
      "",
      "2. 核对[源码](C:/workspace/src/main.ts:42)。",
      "",
      "- 检查白天",
      "- 检查夜晚",
    ].join("\n"));

    expect(host.querySelector("blockquote")?.textContent?.trim()).toBe("审查结果");
    expect(host.querySelector("strong")?.textContent).toBe("需要修复");
    expect(host.querySelector("p code")?.textContent).toBe("TreeController");
    expect(host.querySelectorAll("table tr")).toHaveLength(2);
    expect(host.querySelectorAll("ol > li")).toHaveLength(2);
    expect(host.querySelector("ol > li")?.textContent).toContain("保留原有交互");
    expect(host.querySelectorAll("ul > li")).toHaveLength(2);
    const link = host.querySelector<HTMLAnchorElement>('a[title="C:/workspace/fixtures/icons.png"]');
    expect(link?.textContent).toBe("图标对照");
    expect(link?.querySelector("button")).toBeNull();
    expect(link?.parentElement?.querySelector("img")?.getAttribute("src")).toBe("file:///C:/workspace/fixtures/icons.png");
    await act(async () => link?.click());
    expect(openPath).toHaveBeenCalledWith("C:/workspace/fixtures/icons.png");
    await act(async () => host.querySelector<HTMLAnchorElement>('a[title="C:/workspace/src/main.ts:42"]')?.click());
    expect(openPathAtPosition).toHaveBeenCalledWith("C:/workspace/src/main.ts", expect.objectContaining({ line: 42 }));
    await act(async () => host.querySelector<HTMLButtonElement>('button[title="预览图片"]')?.click());
    expect(preview.openDialog).toHaveBeenCalledOnce();
    expect(applyHistoryFindHighlights({ root: host, query: "图标对照" })).toHaveLength(1);
  });

  it("裸路径、行内代码和 Markdown 图片保留顺序，并复用内嵌图片回退", async () => {
    const localPath = "C:\\workspace\\fixtures\\screen shot.png";
    const fallbackSrc = "data:image/png;base64,AAAA";
    const host = await renderText([
      `**裸路径**：${localPath}`,
      "",
      `行内路径：\`${localPath}\`。`,
      "",
      "![截图](<C:/workspace/fixtures/screen shot.png>)",
    ].join("\n"), { images: [{ type: "image", text: "截图", localPath, src: "file:///C:/workspace/fixtures/screen%20shot.png", fallbackSrc }] });
    expect(host.querySelector("strong")?.textContent).toBe("裸路径");
    expect(host.querySelector("code")?.textContent).toBe(localPath);
    expect(host.querySelectorAll('button[title="预览图片"]')).toHaveLength(3);
    expect(Array.from(host.querySelectorAll("img"), (image) => image.getAttribute("data-fallback-src"))).toEqual([fallbackSrc, fallbackSrc, fallbackSrc]);
  });

  it("旧图片标签和编号占位符继续按顺序绑定，关闭标签不显示", async () => {
    const host = await renderText("**附件**\n\n<image name=[首图]>\n</image>\n\n[Image #2]\n\n[image 10x10 PNG]", {
      images: ["AAAA", "BBBB", "CCCC"].map((value) => ({ type: "image", text: "附件", src: `data:image/png;base64,${value}` })),
    });
    expect(host.querySelector("strong")?.textContent).toBe("附件");
    expect(Array.from(host.querySelectorAll("img"), (image) => image.getAttribute("src"))).toEqual([
      "data:image/png;base64,AAAA", "data:image/png;base64,BBBB", "data:image/png;base64,CCCC",
    ]);
    expect(host.textContent).not.toContain("</image>");
    expect(host.textContent).toContain("[首图]");
  });

  it("尾部预览等待图片时，正文仍显示 Markdown 且不提前加载缩略图", async () => {
    const host = await renderText("**等待图片**\n\n[预览](C:/workspace/fixtures/pending.png)", { pending: true });
    expect(host.querySelector("strong")?.textContent).toBe("等待图片");
    expect(host.querySelector("a")?.textContent).toBe("预览");
    expect(host.querySelector(".animate-spin")).not.toBeNull();
    expect(host.querySelector("img")).toBeNull();
  });

  it("代码块仍可高亮和原样复制，图片按钮位于代码块外", async () => {
    const copyText = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { copyText } };
    const code = 'const screenshot = "C:/workspace/fixtures/code.png";';
    const host = await renderText(`**代码示例**\n\n\`\`\`ts\n${code}\n\`\`\``);
    const deadline = Date.now() + 4000;
    while (!host.querySelector("pre code") && Date.now() < deadline)
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(host.querySelector("strong")?.textContent).toBe("代码示例");
    expect(host.querySelector("pre code")?.textContent).toBe(code);
    expect(host.querySelector("pre code span")).not.toBeNull();
    expect(host.querySelector("pre img")).toBeNull();
    expect(host.querySelectorAll('button[title="预览图片"]')).toHaveLength(1);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="history:copyBlock"]')?.click());
    expect(copyText).toHaveBeenCalledWith(code);
  });

  it("没有配对的占位符仍可读", async () => {
    const host = await renderText("**附件** [Image #9]");
    expect(host.querySelector("strong")?.textContent).toBe("附件");
    expect(host.textContent).toContain("[Image #9]");
    expect(host.querySelector("img")).toBeNull();
  });

  it("纯关闭标签内容保持隐藏", async () => {
    const host = await renderText("</image>");
    expect(host.textContent).toBe("");
  });
});
