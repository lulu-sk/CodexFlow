// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import remarkMath from "remark-math";
import type {} from "remark-parse";
import type { Plugin } from "unified";
import { HistoryBlockHeader } from "@/components/history/history-copy-button";
import type { ElementContent, Root } from "hast";
import type { VFile } from "vfile";

export type HistoryFormula = { expression: string; source: string; display: boolean };

declare module "hast" {
  interface Data {
    historyFormula?: HistoryFormula;
  }
}

/** 在数学插件读取内容前判断起点。普通美元符号仍交给原来的 Markdown 规则。 */
export const remarkHistoryMath: Plugin<[{ source: string; blocks: Set<number> }]> = function ({ source, blocks }) {
  remarkMath.call(this);
  const math = this.data().micromarkExtensions?.at(-1);
  const dollar = "$".charCodeAt(0);
  // 只从当前美元符号开始匹配，不能跨行、跨行内代码或把下一个变量当成结尾。
  const inline = /(\${1,2})(?![\s$'"]|\(\))([^$\x60\n]+)(?<![\s\\/])\1(?![\w{$(@?!#]|\.[a-zA-Z])/y;
  for (const kind of ["flow", "text"] as const) {
    const rules = math?.[kind];
    const rule = rules?.[dollar];
    if (!rules || !rule || Array.isArray(rule)) continue;
    rules[dollar] = {
      ...rule,
      /** 只改本次解析的副本。拒绝时原文不变，链接、加粗和换行都能照常解析。 */
      tokenize(effects, ok, nok) {
        const { line, offset } = this.now();
        if (kind === "flow") {
          if (!blocks.has(line)) return nok;
        } else {
          inline.lastIndex = offset;
          const body = inline.exec(source)?.[2];
          if (!body || /\*\*|__|\]\s*[(\[]|https?:\/\//i.test(body)) return nok;
          // 结尾的星号要能和前面的强调标记配对，多出的 $* 仍按命令变量处理。
          if (source[inline.lastIndex] === "*") {
            let open = 0;
            for (const [event, marker] of this.events) {
              if (event !== "exit" || marker.type !== "attentionSequence" || source[marker.start.offset] !== "*") continue;
              const width = marker.end.offset - marker.start.offset;
              if (marker._close && open) open = Math.max(0, open - width);
              else if (marker._open) open += width;
            }
            if (source[inline.lastIndex + open] === "*") return nok;
          }
        }
        return rule.tokenize.call(this, effects, ok, nok);
      },
    };
  }
};

/** 只为解析好的公式添加预览，保留原始分隔符供切回原文。 */
export function rehypeHistoryMath() {
  return (tree: Root, file: VFile) => {
    const text = String(file);
    /** 公式用独立的代码节点承载，不参与路径检查或语法高亮。 */
    function visit(node: ElementContent, inLink = false): ElementContent {
      if (node.type !== "element") return node;
      const code = node.tagName === "pre" ? node.children[0] : node;
      if (code?.type === "element" && code.tagName === "code") {
        const classes = code.properties.className;
        if (!Array.isArray(classes) || !classes.some((name) => name === "math-inline" || name === "math-display")) return node;
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined || code.children[0]?.type !== "text") return node;
        const source = text.slice(start, end);
        const expression = code.children[0].value;
        const display = source.startsWith("$$");
        const raw = { type: "text" as const, value: source };
        if (inLink || !source.trimEnd().endsWith(display ? "$$" : "$")) return raw;
        return { type: "element", tagName: "code", properties: {}, children: [raw],
          data: { historyFormula: { source, expression, display } } };
      }
      node.children = node.children.map((child) => visit(child, inLink || node.tagName === "a"));
      return node;
    }
    tree.children = tree.children.map((child) => child.type === "element" ? visit(child) : child);
  };
}

/** 生成图片而非把外部 SVG 插入文档。移除绘图库的在线字体，避免加载外部资源。 */
async function diagramImage(text: string): Promise<string> {
  const { renderMermaidSVG } = await import("beautiful-mermaid");
  const dark = document.documentElement.classList.contains("dark");
  const diagram = text.trim().replace(/^((?:graph|flowchart)\s+(?:TD|TB|BT|LR|RL))\s*;\s*/i, "$1\n");
  const svg = renderMermaidSVG(diagram, {
    bg: dark ? "#262a30" : "#f7f9fc", fg: dark ? "#e7edf5" : "#22324a", accent: dark ? "#86bdff" : "#2361ad",
    font: "system-ui", padding: 16,
  });
  if (svg.includes('viewBox="0 0 0 0"')) throw new Error("流程图没有可显示的节点");
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg.replace(/@import [^;\n]*url\([^\n]*?\);/g, ""));
}

/** 只在用户要求时加载预览。解析失败、切换消息或关闭预览都保留原始文字。 */
export function HistoryPreview({ kind, source, expression = source, display = true, children }: {
  kind: "mermaid" | "math"; source: string; expression?: string; display?: boolean; children?: React.ReactNode;
}) {
  const { t } = useTranslation("history");
  const [status, setStatus] = useState<"source" | "loading" | "ready" | "error">("source");
  const [image, setImage] = useState("");
  const formula = useRef<HTMLSpanElement>(null);
  const ready = status === "ready";
  const action = ready ? t("showSource") : kind === "mermaid" ? t("previewDiagram") : t("previewFormula");
  useEffect(() => {
    if (status !== "loading") return;
    let active = true;
    /** 限制大图和宏展开，输入不可信时也不允许公式插入链接和外部图片。 */
    async function render() {
      if (expression.length > 16384) throw new Error("预览内容过长");
      if (kind === "mermaid") {
        const src = await diagramImage(expression);
        if (active) setImage(src);
      } else {
        const { renderFormula } = await import("./history-formula");
        if (active && formula.current) renderFormula(formula.current, expression, display);
      }
      if (active) setStatus("ready");
    }
    void render().catch(() => { if (active) setStatus("error"); });
    return () => { active = false; };
  }, [status, kind, expression, display]);

  const toggle = <button type="button" data-history-search-ignore disabled={status === "loading"} aria-pressed={ready}
    className="rounded-apple-sm px-1.5 py-0.5 text-xs font-medium text-[var(--cf-accent)] hover:bg-[var(--cf-accent-light)] disabled:opacity-60"
    onClick={() => setStatus(ready ? "source" : "loading")}>{status === "loading" ? t("previewLoading") : action}</button>;
  const error = status === "error" && <span data-history-search-ignore role="status" className="px-2 text-xs text-[var(--cf-text-secondary)]">{t("previewFailed")}</span>;
  const preview = (ready || status === "loading") && <span data-history-search-ignore hidden={!ready} ref={formula} />;
  if (!children) return <span className={display ? "not-prose block max-w-full overflow-x-auto py-1" : "not-prose"}>
    {!ready && <span className="whitespace-pre-wrap font-mono text-[.95em]">{source}</span>}{preview}{toggle}{error}
  </span>;
  return <>
    <HistoryBlockHeader text={source} nested>{toggle}{error}</HistoryBlockHeader>
    {!ready && children}
    <div hidden={!ready} data-history-search-ignore className="max-w-full overflow-x-auto">
      {kind === "math" ? preview : ready && <img src={image} alt={t("diagram")} className="mx-auto max-w-none" onError={() => setStatus("error")} />}
    </div>
  </>;
}
