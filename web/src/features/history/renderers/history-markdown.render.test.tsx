// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryInlinePathBaseContext, HistoryMarkdown, HistoryOutputFiles, resolveHistoryInlinePathBase } from "./history-markdown";
import { filterHistoryMessages } from "../detail-query";
import { applyHistoryFindHighlights, setActiveHistoryFindMatch } from "@/features/history/find/history-find";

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

/** 让异步加载、预览和路径检查在断言前完成。 */
async function waitForHistoryElements(host: HTMLElement, selector: string, count = 1): Promise<void> {
  const deadline = Date.now() + 8000;
  while (host.querySelectorAll(selector).length < count && Date.now() < deadline)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(host.querySelectorAll(selector).length).toBeGreaterThanOrEqual(count);
}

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
  await waitForHistoryElements(host, selector);
  return host;
}

/** 模拟主进程批量查找：表中有的路径返回目标，其余返回 null。 */
function mockResolvePaths(targets: Record<string, string | { path: string; directory: boolean }>) {
  return vi.fn(async (args: { items: { path: string }[] }) => ({
    ok: true,
    value: args.items.map(({ path }) => {
      const target = targets[path];
      return typeof target === "string" ? { path: target, directory: false } : target || null;
    }),
  }));
}

afterEach(() => {
  act(() => mountedRoot?.unmount());
  mountedRoot = undefined;
  document.body.innerHTML = "";
  delete (window as any).host;
  vi.restoreAllMocks();
});

describe("HistoryMarkdown 渲染", () => {
  it("识别成品和来源引用，点击后才打开文件或跳到指定行，保留代码示例和失效路径", async () => {
    const report = 'X:/example/报告 汇总/选购{一}.pdf';
    const file = ':codex-file-citation{path="' + report + '" purpose="output"}';
    const source = ':codex-file-citation{path="src/main.ts" label="评分规则" purpose="source" line_range_start="42" line_range_end="48"}';
    const missing = ':codex-file-citation{path="gone.pdf" purpose="output"}';
    const resolvePaths = mockResolvePaths({ [report]: report, "src/main.ts": "X:/example/src/main.ts" });
    const openPath = vi.fn(async () => ({ ok: true }));
    const openPathAtPosition = vi.fn(async () => ({ ok: true }));
    (window as any).host = { history: { resolvePaths }, utils: { openPath, openPathAtPosition } };
    const remote = file.replace(report, "https://example.org/report.pdf");
    const text = ["看 " + file + "。", "- " + source, missing, remote, "\\" + file, "\x60" + file + "\x60", "~~~text\n" + file + "\n~~~"].join("\n\n");
    const host = await renderHistoryMarkdown(text, 'a[title$="main.ts"]', "X:/example");
    const links = host.querySelectorAll<HTMLAnchorElement>("a");
    expect(links).toHaveLength(2);
    expect(links[0].textContent).toBe("选购{一}.pdf");
    expect(links[1].textContent).toContain("评分规则");
    expect(host.textContent).toContain(missing);
    expect(host.textContent).toContain(remote);
    expect(host.querySelector("pre")?.textContent).toContain(file);
    expect(openPath).not.toHaveBeenCalled();
    await act(async () => { links[0].click(); links[1].click(); });
    expect(openPath).toHaveBeenCalledWith(report);
    expect(openPathAtPosition).toHaveBeenCalledWith("X:/example/src/main.ts", expect.objectContaining({ line: 42 }));
  });

  it("成品名允许全角括号、逗号、与号和单引号，普通正文仍按原规则查找", async () => {
    const files = ["X:/reports/报告（终版）.pdf", "资料，汇总.docx", "a,b.xlsx", "A&B.pdf", "team's.pptx"];
    const resolvePaths = mockResolvePaths(Object.fromEntries(files.map((name) => [name, name.includes(":") ? name : "X:/example/" + name])));
    (window as any).host = { history: { resolvePaths } };
    const refs = files.map((name) => ':codex-file-citation{path="' + name + '" purpose="output"}');
    const plain = "X:/reports/A&B.pdf，另见 \x60X:/reports/a,b.pdf\x60";
    const host = await renderHistoryMarkdown([...refs, plain].join("\n\n"), "p", "X:/example");
    await waitForHistoryElements(host, "a", files.length);
    expect(Array.from(host.querySelectorAll("a"), (a) => a.textContent)).toEqual(files.map((name) => name.split("/").pop()));
    expect(resolvePaths.mock.calls.flatMap(([args]) => args.items.map((item) => item.path))).toEqual(files);
  });

  it.each([["Git 后缀", undefined], ["工具记录", "session-token"]])("成品原址已删除时，只有普通路径和来源能通过%s找到同名旧文件", async (_, claudeToken) => {
    const base = "X:\\example";
    const path = "reports/a.pdf";
    const old = base + "\\archive\\reports\\a.pdf";
    const output = ':codex-file-citation{path="reports/a.pdf" purpose="output"}';
    const source = output.replace('purpose="output"', 'purpose="source" label="来源"');
    const plain = "\x60" + path + "\x60";
    const text = (claudeToken ? [plain, source, output] : [output, plain, source]).join("\n\n");
    const resolvePaths = vi.fn(async ({ items, token, trackedOnly }: Parameters<typeof window.host.history.resolvePaths>[0]) => ({
      ok: true,
      value: items.map((item) => item.path === "b.pdf" ? { path: base + "\\b.pdf", directory: false }
        : token || trackedOnly ? { path: old, directory: false } : undefined),
    }));
    (window as any).host = { history: { resolvePaths } };
    const host = document.createElement("div");
    mountedRoot = createRoot(host);
    await act(async () => mountedRoot?.render(<HistoryInlinePathBaseContext.Provider value={{ base, claudeToken }}>
      <HistoryMarkdown text={text} />
      <HistoryOutputFiles paths={[path, "b.pdf"]} />
    </HistoryInlinePathBaseContext.Provider>));
    await waitForHistoryElements(host, "section a");
    await waitForHistoryElements(host, ".cf-history-markdown a", 2);
    expect(host.querySelector(".cf-history-markdown")?.textContent).toContain(output);
    expect(Array.from(host.querySelectorAll("a"), (a) => [a.textContent, a.title])).toEqual([
      [path, old], ["来源", old], ["b.pdf", base + "\\b.pdf"],
    ]);
    expect(resolvePaths).toHaveBeenCalledTimes(2);
    expect(resolvePaths).toHaveBeenCalledWith({ base, ...(claudeToken ? { token: claudeToken } : { trackedOnly: true }), items: [{ path, hints: [] }] });
  });

  it("WSL 绝对引用只在当前发行版按原址查找，正文和清单共用结果", async () => {
    const root = "\\\\wsl.localhost\\SampleDistro\\";
    const file = "\\\\wsl$\\sampledistro\\home\\sample\\报告（终版）.pdf";
    const resolvePaths = mockResolvePaths({
      "home/sample/报告（终版）.pdf": file,
      "home/sample/other.pdf": "\\\\wsl.localhost\\OtherDistro\\home\\sample\\other.pdf",
      "home/sample/Case.pdf": root + "home\\sample\\case.pdf",
    });
    const openPath = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { history: { resolvePaths }, utils: { openPath } };
    const paths = ["/home/sample/报告（终版）.pdf", "/home/sample/other.pdf", "/home/sample/Case.pdf"];
    const text = paths.map((path) => ':codex-file-citation{path="' + path + '" purpose="output"}').join("\n\n");
    const [view] = filterHistoryMessages({ id: "example", messages: [
      { role: "assistant", content: [{ type: "output_text", text }] },
    ] }, { other: true }, "").messages;
    expect(view.outputFiles).toEqual(paths);
    const host = document.createElement("div");
    mountedRoot = createRoot(host);
    await act(async () => mountedRoot?.render(<HistoryInlinePathBaseContext.Provider value={{ base: root + "home\\sample\\project", claudeToken: "example" }}>
      <HistoryMarkdown text={text} />
      <HistoryOutputFiles paths={view.outputFiles!} />
    </HistoryInlinePathBaseContext.Provider>));
    await waitForHistoryElements(host, "a", 2);
    expect(resolvePaths).toHaveBeenCalledTimes(1);
    expect(resolvePaths).toHaveBeenCalledWith({ base: root, token: undefined, items: paths.map((path) => ({ path: path.slice(1), hints: [] })) });
    expect(host.querySelectorAll("a")).toHaveLength(2);
    expect(host.querySelectorAll("section a")).toHaveLength(1);
    for (const link of Array.from(host.querySelectorAll("a"))) await act(async () => link.click());
    expect(openPath.mock.calls).toEqual([[file], [file]]);
  });

  it("Windows 会话不猜测 Linux 发行版，非法引用保留原文且不发起查询", async () => {
    const resolvePaths = mockResolvePaths({});
    (window as any).host = { history: { resolvePaths } };
    const paths = ["/home/sample/report.pdf", "/home/../report.pdf", "//server/share/a.pdf", "\\\\server\\share\\a.pdf", "X:/aux.pdf", "../a.pdf", "X:/x.pdf:data", "https://example.org/a.pdf"];
    const refs = paths.map((path) => ':codex-file-citation{path="' + path + '" purpose="output"}');
    const host = await renderHistoryMarkdown(refs.join("\n\n"), "p", "X:/example");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(Array.from(host.querySelectorAll("p"), (p) => p.textContent)).toEqual(refs);
    expect(host.querySelector("a")).toBeNull();
    expect(resolvePaths).not.toHaveBeenCalled();
  });

  it.each([
    ["- 目录\n    - 配置在 ", "X:\\work\\.cache\\_tmp\\a.txt"],
    ["- 目录\n\t- 配置在 ", "X:\\work\\.cache\\_tmp\\a.txt"],
    ["1. 目录\n\n    说明 ", "X:\\work\\.cache\\a.txt"],
  ])("列表里的 Windows 路径显示和点击都保留反斜杠 · %s", async (prefix, file) => {
    const resolvePaths = mockResolvePaths({ [file]: file });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { history: { resolvePaths }, utils: { openPathAtPosition } };
    const host = await renderHistoryMarkdown(prefix + file, "li", "X:/example");
    expect(host.textContent).toContain(file);
    await waitForHistoryElements(host, "li a");
    const link = host.querySelector<HTMLAnchorElement>("li a")!;
    expect(link.textContent).toBe(file);
    await act(async () => link.click());
    expect(openPathAtPosition).toHaveBeenCalledWith(file, expect.anything());
  });

  it("有序列表空行后的说明文字保留路径和后面的正文", async () => {
    const line = "说明 X:\\work\\.cache\\a.txt 在这里";
    const host = await renderHistoryMarkdown("1. 目录\n\n    " + line, "li");
    expect(host.querySelector("li p:last-child")?.textContent).toBe(line);
  });

  it.each([
    ["- 报告\n    - ", 10],
    ["- 报告\n\t- ", 10],
    ["-\t报告\n\n      ", 8],
  ])("列表里的文件标记能点也能列出，列表内的缩进代码跳过 · %j", async (prefix, codeIndent) => {
    const file = "X:/example/r.pdf";
    const marker = ':codex-file-citation{path="' + file + '" purpose="output"}';
    const sample = marker.replace("r.pdf", "sample.pdf");
    const text = prefix + marker + "\n\n" + " ".repeat(codeIndent) + sample;
    const [view] = filterHistoryMessages({ id: "example", messages: [
      { role: "assistant", content: [{ type: "output_text", text }] },
    ] }, { other: true }, "").messages;
    expect(view.outputFiles).toEqual([file]);
    const resolvePaths = mockResolvePaths({ [file]: file });
    (window as any).host = { history: { resolvePaths } };
    const host = await renderHistoryMarkdown(text, "li a", "X:/example");
    expect(host.querySelector("li a")?.textContent).toBe("r.pdf");
    expect(host.querySelector("pre")?.textContent).toBe(sample);
    expect(host.querySelector("pre a")).toBeNull();
  });

  it.each(["    ", "\t", "---\n    ", "-\n\n    "])("缩进代码中的文件标记保留原文，复制时也不出现编码后的字符 · %j", async (prefix) => {
    const marker = ':codex-file-citation{path="report.pdf" purpose="output"}';
    const copyText = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { copyText } };
    const source = [marker, marker.replace("report.pdf", "report%2e.pdf"), "X:\\work\\.cache\\_tmp\\a.txt"].join("\n");
    const text = prefix + source.replaceAll("\n", "\n    ");
    const host = await renderHistoryMarkdown(text, "pre code");
    // 空列表后解析器会拆出两个代码块，逐块检查复制内容。
    const blocks = Array.from(host.querySelectorAll("pre"), (pre) => pre.textContent);
    expect(blocks.join("\n")).toBe(source);
    for (const button of host.querySelectorAll<HTMLButtonElement>('button[aria-label="history:copyBlock"]'))
      await act(async () => button.click());
    expect(copyText.mock.calls.map(([value]) => value)).toEqual(blocks);
    expect(filterHistoryMessages({ id: "example", messages: [
      { role: "assistant", content: [{ type: "output_text", text }] },
    ] }, { other: true }, "").messages[0].outputFiles).toBeUndefined();
  });

  it("同轮清单放在改动消息上，只列出存在的成品，别名合并而同名文件保留目录", async () => {
    const file = ':codex-file-citation{path="report.pdf" purpose="output"}';
    const refs = [file, file, file.replace("report.pdf", "X:/example/report.pdf"), file.replace("report.pdf", "other/report.pdf"),
      file.replace("report.pdf", "result.png"), file.replace("report.pdf", "gone.pdf"), file.replace("output", "source").replace("report.pdf", "src.ts"),
      "~~~\n" + file.replace("report.pdf", "code.pdf") + "\n~~~", "\x60" + file.replace("report.pdf", "inline.pdf") + "\x60"].join("\n");
    const { messages } = filterHistoryMessages({ id: "fixture", messages: [
      { role: "user", turnId: "one", content: [{ type: "input_text", text: file }] },
      { role: "assistant", turnId: "one", content: [{ type: "output_text", text: refs }] },
      { role: "change", turnId: "one", content: [{ type: "turn_diff", text: "change" }] },
      { role: "assistant", turnId: "two", content: [{ type: "output_text", text: file }] },
      { role: "change", turnId: "three", content: [{ type: "turn_diff", text: "change" }] },
      { role: "assistant", turnId: "three", content: [{ type: "output_text", text: file }] },
    ] }, { other: true }, "");
    const paths = messages[2].outputFiles!;
    expect(paths).toEqual(["report.pdf", "X:/example/report.pdf", "other/report.pdf", "result.png", "gone.pdf"]);
    expect(messages.map((view) => view.outputFiles)).toEqual([undefined, undefined, paths, ["report.pdf"], ["report.pdf"], undefined]);
    const resolvePaths = mockResolvePaths({ "report.pdf": "X:/example/report.pdf", "X:/example/report.pdf": "X:/example/report.pdf",
      "gone.pdf": "X:/example/archive/gone.pdf",
      "other/report.pdf": "X:/example/other/report.pdf", "result.png": "X:\\example\\result.png" });
    const openPath = vi.fn(async () => ({ ok: true }));
    (window as any).host = { history: { resolvePaths }, utils: { openPath } };
    const root = document.createElement("div");
    mountedRoot = createRoot(root);
    await act(async () => mountedRoot?.render(<HistoryInlinePathBaseContext.Provider value={{ base: "X:/example" }}>
      <HistoryOutputFiles paths={paths} />
    </HistoryInlinePathBaseContext.Provider>));
    await waitForHistoryElements(root, "a", 3);
    expect(Array.from(root.querySelectorAll("a"), (link) => link.textContent)).toEqual(["X:/example/report.pdf", "X:/example/other/report.pdf", "result.png"]);
    await act(async () => root.querySelectorAll("a")[2].click());
    expect(openPath).toHaveBeenCalledWith("X:\\example\\result.png");
  });

  it("成品清单保留办公文档和脚本，脚本只能编辑，其他未放行的类型只定位", async () => {
    const paths = ["report.docx", "table.xlsx", "slides.pptx", "build.py", "tool.exe"];
    const resolvePaths = mockResolvePaths(Object.fromEntries(paths.map((name) => [name, "X:/example/" + name])));
    const openPath = vi.fn();
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: false });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { history: { resolvePaths }, utils: { openPath, openPathAtPosition, showInFolder } };
    const host = document.createElement("div");
    mountedRoot = createRoot(host);
    await act(async () => mountedRoot?.render(<HistoryInlinePathBaseContext.Provider value={{ base: "X:/example" }}>
      <HistoryOutputFiles paths={paths} />
    </HistoryInlinePathBaseContext.Provider>));
    await waitForHistoryElements(host, "a", paths.length);
    const links = Array.from(host.querySelectorAll("a"));
    expect(links.map((link) => link.textContent)).toEqual(paths);
    for (const link of links) await act(async () => link.click());
    expect(openPath).not.toHaveBeenCalled();
    expect(openPathAtPosition.mock.calls).toEqual([["X:/example/build.py", expect.objectContaining({ editorOnly: true })]]);
    expect(showInFolder.mock.calls.flat()).toEqual(paths.map((name) => "X:/example/" + name));
  });

  it("表格按行列复制，识别加粗数字、单位与百分比，不带前后段落或另一张表", async () => {
    const copyText = vi.fn(async () => ({ ok: true }));
    (window as any).host = { utils: { copyText } };
    const host = await renderHistoryMarkdown("正文\n\n|总分|占比|价格|备注|\n|---:|---|---|---|\n|**89.5**|40%|3,824.15 元| |\n\n|其他|\n|---|\n|文字|", "table");
    expect(host.querySelectorAll("td[data-numeric]")).toHaveLength(3);
    expect(host.querySelector("table")?.parentElement?.tabIndex).toBe(0);
    const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="history:copyTable"]');
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[0].click());
    expect(copyText).toHaveBeenCalledWith("总分\t占比\t价格\t备注\n89.5\t40%\t3,824.15 元\t");
  });

  it("整表复制与正文一致，成品存在时复制文件名，已删除时保留完整标记", async () => {
    const report = ':codex-file-citation{path="reports/a.pdf" purpose="output"}';
    const missing = ':codex-file-citation{path="reports/missing.pdf" purpose="output"}';
    const copyText = vi.fn().mockResolvedValue({ ok: true });
    const resolvePaths = mockResolvePaths({ "reports/a.pdf": "X:/example/reports/a.pdf" });
    (window as any).host = { history: { resolvePaths }, utils: { copyText } };
    const host = await renderHistoryMarkdown("|成品|\n|---|\n|" + report + "、**" + missing + "**|", "td a", "X:/example");
    expect(host.querySelector("td")?.textContent).toBe("a.pdf、" + missing);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="history:copyTable"]')!.click());
    expect(copyText).toHaveBeenCalledWith("成品\na.pdf、" + missing);
    expect(resolvePaths).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["从 $20 降到 **$30** 左右", "strong", "$30"],
    ["单价 $5，**重点** 是 $6", "strong", "重点"],
    ["参数是 $1、*重点*、$*", "em", "重点"],
    ["**参数是 $1、$***", "p", "参数是 $1、$*"],
    ["单价 $5，**重点** 是总价 $6", "strong", "重点"],
    ["原价 $5，见 [官网](https://example.org)，现价 $6", "a[href='https://example.org']", "官网"],
    ["先写 $HOME，再写 \x60echo hello\x60，再写 $PATH", "code", "echo hello"],
    ["第一行有 $env:A\n第二行有 $env:B", "br", ""],
    ["官网 https://example.org/$PATH", "a[href='https://example.org/$PATH']", "https://example.org/$PATH"],
    ["[官网](https://example.org/$id)，$HOME/$USER/work", "a[href='https://example.org/$id']", "官网"],
    ["- 价格\n    - 从 **$20** 到 **$30**", "li li strong", "$20"],
    ["- 说明\n    原价 $5，**重点** 是总价 $6", "li strong", "重点"],
    ["$变量/$用户/work", "p", "$变量/$用户/work"],
    ["$HOME/$USER/work", "p", "$HOME/$USER/work"],
    ["[变量 $x$ 说明](https://example.org)", "a[href='https://example.org']", "变量 $x$ 说明"],
    ["用 $()、$.ajax 和 $('#a')", "p", "用 $()、$.ajax 和 $('#a')"],
    ["$()、$", "p", "$()、$"],
    ["$x$.ajax", "p", "$x$.ajax"],
    ["用 '$' 或 '$' 开头", "p", "用 '$' 或 '$' 开头"],
    ["${A}-${B}", "p", "${A}-${B}"],
  ])("普通美元符号不吃掉排版 · %s", async (text, selector, expected) => {
    const host = await renderHistoryMarkdown(text, selector);
    expect(host.querySelector(selector)?.textContent).toBe(expected);
    expect(host.querySelector("button[aria-pressed]")).toBeNull();
  });

  it.each([
    "export PATH=$PATH:$(pwd)/bin", "$PATH:$(pwd)", "A=$B:$(cmd)", "参数是 $1、$@", "参数是 $1、$?", "参数是 $1、$!",
    "参数是 $1、$#", "参数是 $1、$*", "$x$!", "$x$?",
  ])("命令替换和特殊变量保留原文，不显示公式按钮 · %s", async (text) => {
    const host = await renderHistoryMarkdown(text, "p");
    expect(host.querySelector("p")?.textContent).toBe(text);
    expect(host.querySelector("button[aria-pressed]")).toBeNull();
  });

  it.each([
    ["**$x$**", "strong", 1], ["**$E=mc^2$**", "strong", 1], ["*$x$*", "em", 1], ["**公式 $x$**", "strong", 1],
    ["**参数 *说明* $x$**", "strong", 1], ["**$x$**，参数是 $1、$*", "p", 1],
    ["$k$-means", "p", 1], ["（$x$）", "p", 1], ["$x$、$y$", "p", 2], ["$x$：说明", "p", 1],
  ] as const)("排版和标点不影响公式预览 · %s", async (text, selector, count) => {
    const host = await renderHistoryMarkdown(text, selector);
    const buttons = host.querySelectorAll<HTMLButtonElement>(selector + " button[aria-pressed]");
    expect(buttons).toHaveLength(count);
    await act(async () => buttons.forEach((button) => button.click()));
    await waitForHistoryElements(host, selector + " .katex", count);
  });

  it("句尾和中文括号前的公式可以预览，链接内的公式原样显示", async () => {
    const host = await renderHistoryMarkdown("[变量 **$x$** 说明](https://example.org) 和 $E=mc^2$（焦耳），$x$，$x$.", "p");
    expect(host.querySelector("a strong")?.textContent).toBe("$x$");
    expect(host.querySelectorAll("button[aria-pressed]")).toHaveLength(3);
    await act(async () => host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]").forEach((button) => button.click()));
    await waitForHistoryElements(host, ".katex", 3);
    expect(host.querySelector("a")?.textContent).toBe("变量 $x$ 说明");
    expect(host.querySelector("p")?.textContent).toMatch(/\.$/);
  });

  it.each(["$$ 是当前进程号", "$$"])("%s 后面的标题和列表照常显示", async (line) => {
    const host = await renderHistoryMarkdown(line + "\n\n## 标题\n\n- 列表", ".cf-history-markdown");
    expect(host.querySelector("p")?.textContent).toBe(line);
    expect(host.querySelector("h2")?.textContent).toBe("标题");
    expect(host.querySelector("li")?.textContent).toBe("列表");
    expect(host.querySelector("button[aria-pressed]")).toBeNull();
  });

  it("两个价格之间的 Windows 路径只显示单反斜杠且能打开", async () => {
    const file = "X:\\tmp\\a_b\\c.txt";
    const resolvePaths = mockResolvePaths({ [file]: file });
    (window as any).host = { history: { resolvePaths } };
    const text = "花费 $5，文件在 " + file + "，剩余 $6";
    const host = await renderHistoryMarkdown(text, "p", "X:/example");
    expect(host.querySelector("p")?.textContent).toBe(text);
    await waitForHistoryElements(host, "a");
    expect(host.querySelector("a")?.title).toBe(file);
  });

  it("公式和流程图按需预览，切回后原文一致，价格与行内代码不生成按钮", async () => {
    const text = ["价格 $20 到 $30，公式 $E=mc^2$", "得分 $x^2$，\x60$y$\x60", "$$\n\\frac{1}{2}\n- x\n$$", "~~~mermaid\nflowchart LR\n A[评分] --> B[核对]\n~~~"].join("\n\n");
    const host = await renderHistoryMarkdown(text, "pre code");
    expect(host.textContent).toContain("价格 $20 到 $30");
    expect(host.querySelectorAll("button[aria-pressed]")).toHaveLength(4);
    expect(host.querySelector(".katex, img")).toBeNull();
    const before = host.textContent;
    await act(async () => host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]").forEach((button) => button.click()));
    await waitForHistoryElements(host, "button[aria-pressed=true]", 4);
    expect(host.querySelectorAll(".katex")).toHaveLength(3);
    expect(decodeURIComponent(host.querySelector("img")?.src || "")).toContain("评分");
    await act(async () => host.querySelectorAll<HTMLButtonElement>("button[aria-pressed=true]").forEach((button) => button.click()));
    expect(host.textContent).toBe(before);
  });

  it("公式或流程图写错时保留原文，仍可以重试", async () => {
    const host = await renderHistoryMarkdown("$\\frac{1}{$\n\n~~~mermaid\nwrong syntax\n~~~", "pre code");
    await act(async () => host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]").forEach((button) => button.click()));
    await waitForHistoryElements(host, '[role="status"]', 2);
    expect(host.querySelectorAll('button[aria-pressed=false]:enabled')).toHaveLength(2);
    expect(host.textContent).toContain("$\\frac{1}{$");
    expect(host.querySelector("pre")?.textContent).toContain("wrong syntax");
    expect(host.querySelector(".katex, img")).toBeNull();
  });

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
    await waitForHistoryElements(host, "pre code");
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

  it("右键临时用记事本打开，保留行列且不读取或修改项目设置", async () => {
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    const getProjectPreferredIde = vi.fn();
    const setProjectPreferredIde = vi.fn();
    (window as any).host = { utils: { openPathAtPosition, getProjectPreferredIde, setProjectPreferredIde } };
    const host = await renderHistoryMarkdown("[file](X:/example/demo.txt:12:4)", "a");
    act(() => { host.querySelector("a")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
    expect(document.activeElement?.textContent).toBe("history:openWith");
    act(() => { document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
    const notepad = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "settings:ideOpen.notepad");
    await act(async () => notepad!.click());
    expect(openPathAtPosition).toHaveBeenCalledWith("X:/example/demo.txt", expect.objectContaining({ line: 12, column: 4, builtinId: "notepad", editorOnly: true }));
    expect(getProjectPreferredIde).not.toHaveBeenCalled();
    expect(setProjectPreferredIde).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(host.querySelector("a"));
  });

  it("默认编辑器失效时直接修复，手动选择程序后保存全局，项目可以跟随或单独设置", async () => {
    const openPath = vi.fn();
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: false, editorUnavailable: true });
    const global = { mode: "builtin", builtinId: "notepadpp" };
    const file = "X:\\Editor apps\\notepad++.exe";
    const getProjectPreferredIde = vi.fn().mockResolvedValue({ ok: true, global });
    const setProjectPreferredIde = vi.fn().mockResolvedValue({ ok: true });
    const update = vi.fn().mockImplementation(async value => value);
    const chooseFiles = vi.fn().mockResolvedValue({ ok: true, paths: [file] });
    const pathExists = vi.fn().mockResolvedValue({ ok: true, isFile: true });
    const detectEditor = vi.fn().mockResolvedValueOnce({ ok: true, path: "" }).mockResolvedValue({ ok: true, path: file });
    (window as any).host = { settings: { update }, utils: { openPath, openPathAtPosition, getProjectPreferredIde, setProjectPreferredIde, chooseFiles, pathExists, detectEditor } };
    const host = await renderHistoryMarkdown("[file](X:/example/demo.md)", "a");
    const link = host.querySelector("a")!;
    /** 从菜单或选择器按名称点击按钮。 */
    const click = async (text: string) => act(async () => {
      Array.from(document.querySelectorAll("button")).find(button => button.textContent === text)!.click();
    });
    /** 重新进入当前项目的编辑器设置。 */
    const configure = async () => {
      act(() => { link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      await click("history:editorSettings");
    };
    expect(detectEditor).not.toHaveBeenCalled();
    await act(async () => link.click());
    expect(openPath).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("settings:ideOpen.missing");
    expect(document.querySelector<HTMLButtonElement>("footer button:last-child")?.disabled).toBe(true);
    await click("settings:ideOpen.browse");
    await click("settings:ideOpen.saveGlobal");
    expect(update).toHaveBeenCalledWith({ ideOpen: expect.objectContaining({ ...global, paths: { notepadpp: file } }) });
    expect(setProjectPreferredIde).not.toHaveBeenCalled();
    await configure();
    expect(document.querySelector<HTMLInputElement>("input:checked")?.value).toBe("auto");
    await act(async () => document.querySelector<HTMLInputElement>('input[value="notepad"]')!.click());
    expect(document.body.textContent).toContain("settings:ideOpen.noLine");
    await click("settings:ideOpen.saveProject");
    expect(setProjectPreferredIde).toHaveBeenLastCalledWith(expect.any(String), { mode: "builtin", builtinId: "notepad" });
    getProjectPreferredIde.mockResolvedValue({ ok: true, global, ideId: "notepad" });
    await configure();
    await act(async () => document.querySelector<HTMLInputElement>('input[value="auto"]')!.click());
    await click("settings:ideOpen.saveProject");
    expect(setProjectPreferredIde).toHaveBeenLastCalledWith(expect.any(String), null);
    await configure();
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(setProjectPreferredIde).toHaveBeenCalledTimes(2);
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

  it("绝对目录和同条回复列出的产物校验后可点，安装包只在文件管理器定位", async () => {
    const dir = "C:\\workspace\\验收 1\\";
    const resolvePaths = mockResolvePaths({
      [dir]: { path: dir.slice(0, -1), directory: true },
      "desktop.zip": dir + "desktop.zip",
      "mobile.apk": dir + "mobile.apk",
    });
    const openPath = vi.fn().mockResolvedValue({ ok: true });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { history: { resolvePaths }, utils: { openPath, showInFolder } };
    const host = await renderHistoryMarkdown("位置：`" + dir + "`\n- `desktop.zip`\n- `mobile.apk`", "a .lucide-folder", "C:\\workspace");
    const links = Array.from(host.querySelectorAll("a"));
    expect(links.map((link) => link.textContent)).toEqual([dir, "desktop.zip", "mobile.apk"]);
    expect(resolvePaths.mock.calls[0][0].items).toEqual([
      { path: dir, hints: [] }, { path: "desktop.zip", hints: [dir] }, { path: "mobile.apk", hints: [dir] },
    ]);
    for (const link of links) await act(async () => link.click());
    expect(openPath.mock.calls.flat()).toEqual([dir.slice(0, -1), dir + "desktop.zip"]);
    expect(showInFolder.mock.calls.flat()).toEqual([dir + "mobile.apk"]);
  });

  it("正文和行内代码共用原址校验，保留路径字符和行号，不在外链、命令或错误位置生成链接", async () => {
    const file = "C:\\workspace\\src\\main.ts";
    const special = "C:\\workspace\\a#b%23.cmd";
    const resolvePaths = mockResolvePaths({ [file]: file, "c:/workspace/src/main.ts": file, [special]: special });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { history: { resolvePaths }, utils: { openPathAtPosition } };
    const text = [
      "位置：C:\\workspace\\src\\main.ts:7:2，参见 src/main.ts。",
      "`/mnt/c/workspace/src/main.ts:8-12` 和 `" + special + "`",
      "[过期](C:/workspace/old.md) `C:\\workspace\\gone.md`",
      "`\\\\remote\\share\\demo.md` `C:\\workspace\\..\\demo.md` `C:\\nul` `node src/main.ts`",
      "[`C:\\workspace\\src\\main.ts`](https://example.test/)",
      "~~~text\nC:\\workspace\\src\\main.ts\n~~~",
    ].join("\n\n");
    const host = await renderHistoryMarkdown(text, "a[title]", "C:\\workspace");
    const links = Array.from(host.querySelectorAll<HTMLAnchorElement>("a[title]"));
    expect(links.map((link) => link.title)).toEqual([file, file, file, special]);
    expect(host.textContent).toContain("位置：C:\\workspace\\src\\main.ts:7:2，参见 src/main.ts。");
    expect(host.querySelectorAll("a")).toHaveLength(5);
    expect(host.querySelector("pre a, a a")).toBeNull();
    expect(resolvePaths.mock.calls.flatMap(([args]) => args.items.map((item) => item.path))).toEqual([
      file, "c:/workspace/src/main.ts", special, "C:/workspace/old.md", "C:\\workspace\\gone.md",
    ]);
    for (const link of [links[0], links[2], links[3]]) await act(async () => link.click());
    expect(openPathAtPosition.mock.calls).toEqual([
      [file, expect.objectContaining({ line: 7, column: 2 })],
      [file, expect.objectContaining({ line: 8 })],
      [special, expect.objectContaining({ line: 1, editorOnly: true })],
    ]);
  });

  it("引号包围的空格路径保留全文，转义只解一次，不把截断的父目录、示例和失效链接变成跳转", async () => {
    const base = "C:\\workspace";
    const file = base + "\\中文 目录\\报告#1.md";
    const resolvePaths = mockResolvePaths({ [file]: file, [base]: { path: base, directory: true } });
    (window as any).host = { history: { resolvePaths } };
    const host = await renderHistoryMarkdown([
      "查看 “C:\\workspace\\中文 目录\\报告#1.md”，以及 C:\\workspace copy\\missing.md。",
      "`file:///C:/workspace/中文%20目录/报告%231.md`",
      "[示例](/unknown/project/main.ts) [过期](C:/workspace/gone.ts) `../docs/file.md`",
    ].join("\n\n"), "a[title]", base);
    expect(Array.from(host.querySelectorAll("a"), (link) => link.title)).toEqual([file, file]);
    expect(host.textContent).toContain("“" + file + "”");
    expect(resolvePaths.mock.calls[0][0].items.map((item) => item.path)).toEqual([file, "C:\\workspace copy\\missing.md", "C:/workspace/gone.ts"]);
  });

  it("目录提示不会影响后文，未确认的安装包和行范围不按同名文件补找", async () => {
    const base = "C:\\workspace";
    const folder = base + "\\output\\";
    const resolvePaths = mockResolvePaths({ "README.md": base + "\\README.md" });
    (window as any).host = { history: { resolvePaths } };
    const host = await renderHistoryMarkdown([
      "产物 `" + folder + "`\n- `missing.apk`",
      "另见 `README.md` 和 `src/main.ts:4-12`、`other.apk`。",
    ].join("\n\n"), "a[title]", base);
    expect(host.querySelectorAll("a")).toHaveLength(1);
    expect(resolvePaths.mock.calls[0][0].items).toEqual([
      { path: folder, hints: [] }, { path: "missing.apk", hints: [folder] },
      { path: "README.md", hints: [] }, { path: base + "\\src\\main.ts", hints: [] }, { path: base + "\\other.apk", hints: [] },
    ]);
  });

  it("行内相对路径确认存在后才成为链接，跳到指定行并跳过代码块、已有链接和找不到的路径", async () => {
    const base = resolveHistoryInlinePathBase("C:\\workspace\\project", "/mnt/c/workspace/project");
    const app = "C:\\workspace\\project\\src\\App.tsx";
    const resolvePaths = mockResolvePaths({ "src/App.tsx": app });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPathAtPosition }, history: { resolvePaths } };
    const text = [
      "检查 `src/App.tsx:42:3` 和 `src/missing.ts`",
      "[`src/linked.ts`](https://example.test/)",
      "`release/v1.0.0` `origin/main` `@types/node`",
      "`../src/other.ts` `tools/run.exe` `node scripts/setup.js`",
      "```text\nsrc/plain.ts\n```",
    ].join("\n\n");
    const host = await renderHistoryMarkdown(text, "a[title]", base);
    expect(resolvePaths.mock.calls).toEqual([[{ base, token: undefined, items: [{ path: "src/App.tsx", hints: [] }, { path: "src/missing.ts", hints: [] }] }]]);
    const links = host.querySelectorAll("a");
    expect(links).toHaveLength(2);
    expect(links[0].textContent).toBe("src/App.tsx:42:3");
    expect(links[0].title).toBe(app);
    expect(links[1].querySelector("code")?.textContent).toBe("src/linked.ts");
    expect(Array.from(host.querySelectorAll("p > code")).map((code) => code.textContent)).toContain("src/missing.ts");
    await act(async () => links[0].click());
    expect(openPathAtPosition).toHaveBeenCalledWith(app, { line: 42, column: 3, projectPath: "C:\\workspace\\project" });
    act(() => {
      links[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(document.body.textContent).toContain("history:copyPath");
  });

  it("WSL 项目保留发行版和大小写，默认程序打不开时在文件管理器定位", async () => {
    const openPath = vi.fn().mockResolvedValue({ ok: false });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    const root = "\\\\wsl.localhost\\TestDistro\\home\\Workspace#demo%23";
    const dirKey = "/home/workspace#demo%23";
    const resolvePaths = mockResolvePaths({ "src/main.ts": root + "\\src\\main.ts" });
    (window as any).host = { utils: { openPath, showInFolder }, history: { resolvePaths } };
    const base = resolveHistoryInlinePathBase(root, dirKey, "\\\\wsl$\\TestDistro\\history\\session.jsonl");
    expect(resolveHistoryInlinePathBase(root, dirKey, "\\\\wsl$\\OtherDistro\\history\\session.jsonl")).toBeUndefined();
    expect(resolveHistoryInlinePathBase("C:\\workspace\\project", "/mnt/c/workspace/project/nested")).toBeUndefined();
    expect(resolveHistoryInlinePathBase("\\\\wsl.localhost\\TestDistro\\mnt\\c\\Workspace", "/mnt/c/workspace", "\\\\wsl$\\TestDistro\\history\\session.jsonl"))
      .toBe("C:\\Workspace");
    const host = await renderHistoryMarkdown("`src/main.ts`", "a", base);
    expect(resolvePaths).toHaveBeenCalledWith(expect.objectContaining({ base: root }));
    await act(async () => host.querySelector("a")?.click());
    expect(openPath).toHaveBeenCalledWith(root + "\\src\\main.ts");
    expect(showInFolder).toHaveBeenCalledWith(root + "\\src\\main.ts");
    expect(host.querySelector('[role="status"]')).toBeNull();
  });

  it("Claude 的跨项目相对引用用主进程确认的同一个文件打开、定位和复制", async () => {
    const target = "D:\\workspace\\other\\src\\styles.css";
    const resolvePaths = mockResolvePaths({ "src/styles.css": target });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    const copyFileContents = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { history: { resolvePaths }, utils: { showInFolder, openPathAtPosition, copyFileContents } };
    const host = await renderHistoryMarkdown("`src/styles.css:23`", "a", "C:\\workspace\\project", "claude-token");
    expect(resolvePaths).toHaveBeenCalledWith({ base: "C:\\workspace\\project", token: "claude-token", items: [{ path: "src/styles.css", hints: [] }] });
    const link = host.querySelector("a")!;
    expect(link.title).toBe(target);
    await act(async () => link.click());
    expect(openPathAtPosition).toHaveBeenCalledWith(target, expect.objectContaining({ line: 23 }));
    for (const [action, method] of [["history:openInFileExplorer", showInFolder], ["history:copyFileContents", copyFileContents]] as const) {
      act(() => { link.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
      const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent === action);
      await act(async () => button?.click());
      expect(method).toHaveBeenCalledWith(target);
    }
    expect(resolvePaths).toHaveBeenCalledTimes(1);
  });

  it("同一条回复的目录随引用一起查询，找不到的相对路径和显式链接只显示文字", async () => {
    const base = "C:\\workspace\\project";
    const output = base + "\\Client\\Library\\Validation";
    const targets = {
      "Client/Library/Validation/": { path: output, directory: true },
      "Demo/验收 视频.mp4": output + "\\Demo\\验收 视频.mp4",
      "Demo/实现#预览.html": output + "\\Demo\\实现#预览.html",
      "Tools/Generate/": { path: output + "\\Tools\\Generate", directory: true },
      "Build.cs": output + "\\Tools\\Generate\\Build.cs",
      "README.md": base + "\\README.md",
    };
    const resolvePaths = mockResolvePaths(targets);
    const openPath = vi.fn().mockResolvedValue({ ok: true });
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPath, openPathAtPosition }, history: { resolvePaths } };
    const body = [
      "位置在 `Client/Library/Validation/` 下",
      "- `Demo/验收 视频.mp4`",
      "- [查看文档](Demo/实现%23预览.html)",
      "- `Tools/Generate/`",
      "- `Build.cs`",
      "- [说明](README.md:12:3)",
      "- `Demo/missing.mp4`",
      "- [旧文档](Demo/gone.html)",
    ].join("\n");
    const host = await renderHistoryMarkdown(body, 'a[title$="README.md"]', base, "claude-token");
    const hints = ["Client/Library/Validation/", "Tools/Generate/"];
    expect(resolvePaths).toHaveBeenCalledTimes(1);
    expect(resolvePaths.mock.calls[0][0].items).toEqual([...Object.keys(targets), "Demo/missing.mp4", "Demo/gone.html"].map((path) => ({ path, hints })));
    const links = Array.from(host.querySelectorAll("a"));
    expect(links).toHaveLength(6);
    expect(host.textContent).toContain("Demo/missing.mp4");
    expect(host.textContent).toContain("旧文档");
    for (const link of links) await act(async () => link.click());
    expect(openPath.mock.calls.flat()).toEqual([
      output, output + "\\Demo\\验收 视频.mp4", output + "\\Demo\\实现#预览.html", output + "\\Tools\\Generate",
    ]);
    expect(openPathAtPosition).toHaveBeenCalledWith(output + "\\Tools\\Generate\\Build.cs", expect.objectContaining({ line: undefined }));
    expect(openPathAtPosition).toHaveBeenCalledWith(base + "\\README.md", expect.objectContaining({ line: 12, column: 3 }));
    expect(links.every((link) => link.querySelector("svg"))).toBe(true);
    expect(links[0].querySelector(".lucide-folder")).not.toBeNull();
  });

  it("相对脚本只交给编辑器，失败后在文件管理器定位，显式程序链接也只定位", async () => {
    const base = "C:\\workspace\\project";
    const resolvePaths = mockResolvePaths({ "scripts/start.cmd": base + "\\scripts\\start.cmd", "tools/demo.exe": base + "\\tools\\demo.exe" });
    const openPath = vi.fn();
    const openPathAtPosition = vi.fn().mockResolvedValue({ ok: false });
    const showInFolder = vi.fn().mockResolvedValue({ ok: true });
    (window as any).host = { utils: { openPath, openPathAtPosition, showInFolder }, history: { resolvePaths } };
    const host = await renderHistoryMarkdown("`scripts/start.cmd`\n\n[程序](tools/demo.exe)", 'a[title$="demo.exe"]', base);
    for (const link of Array.from(host.querySelectorAll("a"))) await act(async () => link.click());
    expect(openPath).not.toHaveBeenCalled();
    expect(openPathAtPosition.mock.calls).toEqual([[base + "\\scripts\\start.cmd", expect.objectContaining({ line: 1, editorOnly: true })]]);
    expect(showInFolder.mock.calls.flat()).toEqual([base + "\\scripts\\start.cmd", base + "\\tools\\demo.exe"]);
  });

  it("只用正文里的目录提示，代码块、外链标签和缩进示例里的目录不参与查找", async () => {
    const base = "C:\\workspace\\project";
    const resolvePaths = mockResolvePaths({ "Program.ts": base + "\\Artifacts\\Program.ts" });
    (window as any).host = { history: { resolvePaths } };
    const body = [
      "输出在 [产物目录][directory]，文件为 `Program.ts`。",
      "[`Remote/`](https://example.test/)",
      "~~~text\n示例 `Wrong/`\n~~~",
      "    缩进示例 `AlsoWrong/`",
      "[directory]: Artifacts/",
    ].join("\n\n");
    await renderHistoryMarkdown(body, 'a[title$="Program.ts"]', base);
    expect(resolvePaths.mock.calls[0][0].items).toContainEqual({ path: "Program.ts", hints: ["Artifacts/"] });
  });

  it("已有目标立即显示，Git 等待期间只继续查没有任何候选的引用", async () => {
    const base = "C:\\workspace\\project";
    let finishGit!: (value: unknown) => void;
    const git = new Promise((resolve) => { finishGit = resolve; });
    const resolvePaths = vi.fn().mockResolvedValueOnce({
      ok: true,
      value: [{ path: base + "\\README.md", directory: false }, undefined, null],
    }).mockReturnValueOnce(git);
    (window as any).host = { history: { resolvePaths } };
    const host = await renderHistoryMarkdown("`README.md` `App.tsx` `ambiguous.ts`", 'a[title$="README.md"]', base);
    await vi.waitFor(() => {
      expect(resolvePaths).toHaveBeenNthCalledWith(2, { base, trackedOnly: true, items: [{ path: "App.tsx", hints: [] }] });
    });
    expect(host.querySelectorAll("a")).toHaveLength(1);
    await act(async () => finishGit({ ok: true, value: [{ path: base + "\\src\\App.tsx", directory: false }] }));
    expect(Array.from(host.querySelectorAll("a"), (link) => link.textContent)).toEqual(["README.md", "App.tsx"]);
  });

  it("主进程查询失败时相对路径保持文字", async () => {
    const resolvePaths = vi.fn().mockResolvedValue({ ok: false, error: "历史服务会话已释放" });
    (window as any).host = { history: { resolvePaths } };
    const host = await renderHistoryMarkdown("`src/main.ts`\n\n```\nvalue\n```", "pre code", "C:\\workspace\\project", "claude-token");
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(resolvePaths).toHaveBeenCalledTimes(1);
    expect(host.querySelector("a")).toBeNull();
    expect(host.querySelector("p code")?.textContent).toBe("src/main.ts");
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
    const range = setActiveHistoryFindMatch(host, dataMatches[0].id);
    const textParent = range?.startContainer.parentElement;
    expect(range?.toString()).toBe(query);
    expect(textParent?.closest("p")?.textContent).toBe(expectedParagraph);
    expect(textParent?.closest("[data-history-search-ignore]")).toBeNull();
  });
});
