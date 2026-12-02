// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryInlinePathBaseContext, HistoryMarkdown, resolveHistoryInlinePathBase } from "./history-markdown";
import { applyHistoryFindHighlights, clearHistoryFindHighlights } from "@/features/history/find/history-find";

const highlighterRuns = vi.hoisted(() => ({ count: 0 }));
vi.mock("rehype-pretty-code", async (importOriginal) => {
  const actual = await importOriginal<typeof import("rehype-pretty-code")>();
  return {
    ...actual,
    /** 保留真实高亮，只记录转换次数以验证菜单和父层刷新不会重复解析。 */
    rehypePrettyCode(...args: Parameters<typeof actual.rehypePrettyCode>) {
      const transformer = actual.rehypePrettyCode(...args);
      if (!transformer) return transformer;
      /** 记录每次语法树高亮转换，转发参数和结果。 */
      return (...transformArgs: Parameters<typeof transformer>) => {
        highlighterRuns.count += 1;
        return transformer(...transformArgs);
      };
    },
  };
});

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { line?: number; column?: number }) => {
      if (key === "history:localFileLine") return `第 ${options?.line} 行`;
      if (key === "history:localFileLineColumn") return `第 ${options?.line} 行，第 ${options?.column} 列`;
      if (key === "history:codeBlockPlainText") return "纯文本";
      return key;
    },
  }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let mountedRoot: Root | undefined;

/** 挂载真实历史 Markdown，等待异步语法高亮完成后再检查界面。 */
async function renderHistoryMarkdown(text: string, selector: string, inlinePathBase?: string, claudeToken?: string): Promise<HTMLDivElement> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mountedRoot = createRoot(host);
  const markdown = <HistoryMarkdown text={text} projectRootPath={"C:\\workspace\\project"} />;
  await act(async () => mountedRoot?.render(
    <div data-history-message-key="session-0">
      {inlinePathBase ? (
        <HistoryInlinePathBaseContext.Provider value={{ base: inlinePathBase, claudeToken }}>{markdown}</HistoryInlinePathBaseContext.Provider>
      ) : markdown}
    </div>,
  ));
  const deadline = Date.now() + 8000;
  while (!host.querySelector(selector) && Date.now() < deadline) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  if (!host.querySelector(selector)) throw new Error("历史 Markdown 未在限定时间内完成渲染");
  return host;
}

afterEach(() => {
  clearHistoryFindHighlights(document.body);
  act(() => mountedRoot?.unmount());
  mountedRoot = undefined;
  document.body.innerHTML = "";
  delete (window as any).host;
  vi.restoreAllMocks();
});

describe("HistoryMarkdown 渲染", () => {
  it("高亮准备期间只显示占位，完成后直接呈现最终排版", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    /** 暂停真实渲染管线，以便检查用户看到的等待画面。 */
    function waitForFormatting() { return () => pending; }
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountedRoot = createRoot(host);
    await act(async () => mountedRoot?.render(<HistoryMarkdown text={"**最终标题**\n\n```ts\nconst ready = true;\n```"} rehypePlugins={[waitForFormatting]} />));
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(host.textContent).not.toContain("**最终标题**");
    expect(host.textContent).not.toContain("const ready");
    await act(async () => finish());
    const deadline = Date.now() + 8000;
    while (!host.querySelector("pre code") && Date.now() < deadline)
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(host.querySelector("strong")?.textContent).toBe("最终标题");
    expect(host.querySelector("pre code")?.textContent).toContain("const ready = true;");
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("普通正文首帧就显示外链强调样式，外链走浏览器且不带文件菜单", async () => {
    const openExternalUrl = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openExternalUrl } };
    const host = document.createElement("div");
    document.body.appendChild(host);
    mountedRoot = createRoot(host);
    const previousRuns = highlighterRuns.count;
    act(() => mountedRoot?.render(<HistoryMarkdown text="[作者完整场景](https://example.com/scene)" />));
    const link = host.querySelector<HTMLAnchorElement>("a");
    expect(link?.className).toContain("!text-[var(--cf-accent)]");
    expect(link?.querySelector(".lucide-external-link")).not.toBeNull();
    expect(link?.querySelector(".lucide-file-text,.lucide-file-code-2")).toBeNull();
    expect(highlighterRuns.count).toBe(previousRuns);
    await act(async () => link?.click());
    expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/scene");
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => { link?.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(false);
    expect(document.body.textContent).not.toContain("history:copyPath");
  });

  it("代码高亮完成后打开本地文件菜单和父层刷新不再重复高亮", async () => {
    const text = "[main.ts](C:/workspace/main.ts)\n\n```ts\nconst value = 1;\n```";
    const host = await renderHistoryMarkdown(text, "pre code");
    const previousRuns = highlighterRuns.count;
    const link = host.querySelector<HTMLAnchorElement>("a");
    await act(async () => { link?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    expect(document.body.textContent).toContain("history:copyPath");
    await act(async () => mountedRoot?.render(
      <div data-history-message-key="session-0">
        <HistoryMarkdown text={text} className="parent-refresh" projectRootPath={"C:\\workspace\\project"} />
      </div>,
    ));
    expect(host.querySelector("pre code")?.textContent).toContain("const value = 1;");
    expect(highlighterRuns.count).toBe(previousRuns);
  });

  it("本地文件显示图标、强调色和独立行列标签，点击仍按位置打开", async () => {
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPathAtPosition } };
    const host = await renderHistoryMarkdown("[main.ts:42:3](C:/workspace/project/src/main.ts:42:3)", "a");
    const link = host.querySelector<HTMLAnchorElement>("a");
    expect(link?.querySelector("svg")).not.toBeNull();
    expect(link?.className).toContain("!text-[var(--cf-accent)]");
    expect(link?.textContent).toBe("main.ts(第 42 行，第 3 列)");
    expect(link?.title).toBe("C:/workspace/project/src/main.ts:42:3");
    await act(async () => link?.click());
    expect(openPathAtPosition).toHaveBeenCalledWith("C:/workspace/project/src/main.ts", {
      line: 42,
      column: 3,
      projectPath: "C:\\workspace\\project",
    });
  });

  it("将可信项目下的行内相对路径跳到指定行，保留原文且跳过代码块和已有链接", async () => {
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPathAtPosition } };
    const text = [
      "检查 `src/App.tsx:42:3`",
      "[`src/linked.ts`](https://example.test/)",
      "`release/v1.0.0` `origin/main` `@types/node`",
      "`App.tsx:42` `../src/other.ts` `scripts/run.cmd`",
      "```text\nsrc/plain.ts\n```",
    ].join("\n\n");
    const base = resolveHistoryInlinePathBase("C:\\workspace\\project", "/mnt/c/workspace/project");
    const host = await renderHistoryMarkdown(text, "pre code", base);
    const links = host.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0].textContent).toBe("src/App.tsx:42:3");
    expect(links[1].querySelector("code")?.textContent).toBe("src/linked.ts");
    expect(openPathAtPosition).not.toHaveBeenCalled();
    await act(async () => links[0].click());
    expect(openPathAtPosition).toHaveBeenCalledWith("C:\\workspace\\project\\src\\App.tsx", {
      line: 42, column: 3, projectPath: "C:\\workspace\\project",
    });
    act(() => {
      links[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(document.body.textContent).toContain("history:copyPath");
  });

  it("WSL 项目保留发行版和大小写，文件打不开时显示行内提示", async () => {
    const openPath = vi.fn().mockResolvedValue({ ok: false });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    const alert = vi.spyOn(window, "alert");
    (window as any).host = { utils: { openPath, showInFolder } };
    const root = "\\\\wsl.localhost\\TestDistro\\home\\Workspace#demo%23";
    const dirKey = "/home/workspace#demo%23";
    const base = resolveHistoryInlinePathBase(root, dirKey, "\\\\wsl$\\TestDistro\\history\\session.jsonl");
    expect(resolveHistoryInlinePathBase(root, dirKey, "\\\\wsl$\\OtherDistro\\history\\session.jsonl")).toBeUndefined();
    expect(resolveHistoryInlinePathBase("C:\\workspace\\project", "/mnt/c/workspace/project/nested")).toBeUndefined();
    expect(resolveHistoryInlinePathBase("\\\\wsl.localhost\\TestDistro\\mnt\\c\\Workspace", "/mnt/c/workspace", "\\\\wsl$\\TestDistro\\history\\session.jsonl"))
      .toBe("C:\\Workspace");
    const host = await renderHistoryMarkdown("`src/main.ts`", "a", base);
    await act(async () => host.querySelector("a")?.click());
    expect(openPath).toHaveBeenCalledWith(root + "\\src\\main.ts");
    expect(showInFolder).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toBe("history:cannotOpenDefault");
    expect(alert).not.toHaveBeenCalled();
  });

  it("Claude 的跨项目相对引用用同一个实际文件打开、定位和复制", async () => {
    const target = "D:\\workspace\\other\\src\\styles.css";
    const detailResolveFile = vi.fn().mockResolvedValue({ ok: true, value: target });
    const pathExists = vi.fn().mockResolvedValue({ ok: true, isFile: true });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    const copyFileContents = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { history: { detailResolveFile }, utils: { pathExists, showInFolder, openPathAtPosition, copyFileContents } };
    const host = await renderHistoryMarkdown("`src/styles.css:23`", "a", "C:\\workspace\\project", "claude-token");
    const link = host.querySelector("a")!;
    expect(detailResolveFile).not.toHaveBeenCalled();
    await act(async () => link.click());
    expect(openPathAtPosition).toHaveBeenCalledWith(target, expect.objectContaining({ line: 23 }));
    for (const [action, method] of [["history:openInFileExplorer", showInFolder], ["history:copyFileContents", copyFileContents]] as const) {
      act(() => { link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent === action);
      await act(async () => button?.click());
      expect(method).toHaveBeenCalledWith(target);
    }
    expect(detailResolveFile).toHaveBeenLastCalledWith({ token: "claude-token", relativePath: "src/styles.css" });
    expect(pathExists).toHaveBeenLastCalledWith(target);
  });

  it("文件行范围链接跳到起始行，缺少可信目录时保留行内路径原样", async () => {
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPathAtPosition } };
    const host = await renderHistoryMarkdown("[范围](file:///C:/workspace/project/src/main.ts#L42-L48)\n\n`src/main.ts`", "a");
    expect(host.querySelectorAll("a")).toHaveLength(1);
    expect(host.querySelector("code")?.textContent).toBe("src/main.ts");
    await act(async () => host.querySelector("a")?.click());
    expect(openPathAtPosition).toHaveBeenCalledWith("C:\\workspace\\project\\src\\main.ts", {
      line: 42, column: undefined, projectPath: "C:\\workspace\\project",
    });
  });

  it("可视化引用只为独立的本地 HTML 生成预览链接，并在点击后用默认应用打开", async () => {
    const openPath = vi.fn().mockResolvedValue({ ok: true });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPath, openPathAtPosition } };
    const path = "C:\\workspace\\preview folder\\进度.html";
    const marker = `\uE200visualize\uE202${JSON.stringify({ path, mode: "wide" })}\uE201`;
    const remote = '\uE200visualize\uE202{"path":"https://example.com/preview.html"}\uE201';
    const host = await renderHistoryMarkdown(`${marker}\n\n${remote}\n\n\`\`\`\n${marker}\n\`\`\``, "pre code");
    const links = host.querySelectorAll<HTMLAnchorElement>('a[href="#"]');
    expect(links).toHaveLength(1);
    expect(links[0].textContent).toBe("history:openVisualizationPreview");
    expect(links[0].title).toBe(path);
    expect(host.querySelector("pre code")?.textContent).toContain(marker);
    expect(openPath).not.toHaveBeenCalled();
    await act(async () => links[0].click());
    expect(openPath).toHaveBeenCalledWith(path);
    expect(openPathAtPosition).not.toHaveBeenCalled();
  });

  it("bat 代码块显示语言和复制按钮，复制保留多行和缩进", async () => {
    const copyText = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { copyText } };
    const code = '  set "EXAMPLE_MIRROR=https://example.com/releases/"\n  npm ci --foreground-scripts';
    const host = await renderHistoryMarkdown(`\`\`\`bat\n${code}\n\`\`\``, "pre code");
    expect(host.textContent).toContain("bat");
    const copyButton = host.querySelector<HTMLButtonElement>('button[aria-label="history:copyBlock"]');
    expect(copyButton?.disabled).toBe(false);
    await act(async () => copyButton?.click());
    expect(copyText).toHaveBeenCalledWith(code);
  });

  it("未标语言的代码块也能复制，行内代码保持轻量样式", async () => {
    const host = await renderHistoryMarkdown("`npm ci`\n\n```\nplain value\n```", "pre code");
    expect(host.textContent).toContain("纯文本");
    expect(host.querySelector("pre code")?.className).not.toContain("px-1.5");
    expect(host.querySelector("p code")?.className).toContain("px-1.5");
    expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false);
  });

  it("复制时分别保留真正空行和只有一个空格的行", async () => {
    const copyText = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { copyText } };
    const code = "echo first\n\n \necho last";
    const host = await renderHistoryMarkdown(`\`\`\`bat\n${code}\n\`\`\``, "pre code");
    const copyButton = host.querySelector<HTMLButtonElement>('button[aria-label="history:copyBlock"]');
    await act(async () => copyButton?.click());
    expect(copyText).toHaveBeenCalledWith(code);
  });

  it.each([
    { query: "行", expectedParagraph: "下一行" },
    { query: "文本", expectedParagraph: "这是文本内容" },
  ])("生成的行号和语言标题不增加“$query”命中，导航仍指向原文", async ({ query, expectedParagraph }) => {
    const source = "[说明](/workspace/src/example.ts:42)\n\n下一行\n\n```\nvalue\n```\n\n这是文本内容";
    const host = await renderHistoryMarkdown(source, "pre code");
    // 原文中只有一次命中，数据层为该消息分配第一个正文命中 ID。
    const dataMatches = [{ id: "hfind-session-0-t0", messageKey: "session-0" }];
    expect(source.split(query).length - 1).toBe(dataMatches.length);
    expect(applyHistoryFindHighlights({ root: host, query })).toEqual(dataMatches);
    const mark = host.querySelector<HTMLElement>('[data-match-id="hfind-session-0-t0"]');
    expect(mark?.closest("p")?.textContent).toBe(expectedParagraph);
    expect(mark?.closest("[data-history-search-ignore]")).toBeNull();
    expect(host.querySelectorAll("mark")).toHaveLength(1);
  });
});
