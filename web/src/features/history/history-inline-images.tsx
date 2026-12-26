// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

export * from "./inline-image-model";
import { type HistoryInlineImageTextToken, type HistoryInlineImageMatch, type HistoryInlineImageRenderState, extractHistoryInlineImageTokens, doesHistoryInlineImageMatchToken, buildHistoryInlineImageContentFromPath, inferHistoryInlineImageMimeType, mergeHistoryInlineImageWithPathFallback } from "./inline-image-model";
import React, { useMemo } from "react";
import type { Element, ElementContent, Root, RootContent } from "hast";
import type { Components } from "react-markdown";
import { LoaderCircle } from "lucide-react";
import type { MessageContent } from "@/app/app-shared";
import { useHistoryImageContextMenu } from "@/components/history/history-image-context-menu";
import InteractiveImagePreview from "@/components/ui/interactive-image-preview";
import { HistoryMarkdown, isLocalAbsolutePath, resolveHistoryLocalPathLink } from "@/features/history/renderers/history-markdown";
import { normalizeHistoryImageContent, normalizeHistoryImageLocalPath } from "../../../../electron/agentSessions/shared/historyImagePath";

type HistoryInlineImageTextProps = {
  text: string;
  textItemKey: string;
  projectRootPath?: string;
  inlineImageState?: HistoryInlineImageRenderState;
  preview?: boolean;
};

declare module "hast" {
  interface Data {
    /** 在 Markdown 结构内携带图片配对结果，不输出到 DOM 属性。 */
    historyInlineImage?: { displayText: string; image: MessageContent };
  }
}

/** 在完整 Markdown 语法树内补充缩略图，避免按行拆分破坏列表和表格。 */
function rehypeHistoryInlineImages({ matches = [] }: { matches?: HistoryInlineImageMatch[] }) {
  /** 每次解析独立消费配对，保证异步高亮和重新渲染的结果一致。 */
  return function transform(tree: Root): void {
    let matchCursor = 0;

    /** 复用会话图片或本地路径回退，生成只由内部组件解释的节点。 */
    function imageNode(token: HistoryInlineImageTextToken, displayText = token.displayText): Element | null {
      if (token.kind === "image_close") return null;
      let match: HistoryInlineImageMatch | undefined;
      for (let index = matchCursor; index < matches.length; index += 1) {
        if (!doesHistoryInlineImageMatchToken(matches[index], token)) continue;
        match = matches[index];
        matchCursor = index + 1;
        break;
      }
      const image = token.kind === "path"
        ? match ? mergeHistoryInlineImageWithPathFallback(match.image, token.path) : buildHistoryInlineImageContentFromPath(token.path)
        : match?.image;
      if (!image) return null;
      // 保留图片说明作为文字子节点，让表格复制和纯文本读取不依赖图片组件。
      return { type: "element", tagName: "span", properties: {}, children: [{ type: "text", value: displayText }], data: { historyInlineImage: { displayText, image } } };
    }

    /** 保留已有链接和代码的原文，把图片按钮放在其外侧。 */
    function adjacentImages(tokens: HistoryInlineImageTextToken[]): Element[] {
      return tokens.flatMap((token) => {
        const image = imageNode(token, "");
        return image ? [image] : [];
      });
    }

    /** 只替换图片片段，保留其余语法树节点及跨行结构。 */
    function transformNode(node: RootContent): RootContent[] {
      if (node.type === "element") {
        // 文件标记已给出完整路径，不能按网址解码或从文件名中再截取一段路径。
        if (node.data?.historyCitation) {
          const { path } = node.data.historyCitation;
          if (!isLocalAbsolutePath(path) || !inferHistoryInlineImageMimeType(path)) return [node];
          return [node, ...adjacentImages([{ kind: "path", path, rawText: path, displayText: path, start: 0, end: path.length }])];
        }
        if (node.tagName === "a" || node.tagName === "img") {
          const link = resolveHistoryLocalPathLink(String(node.properties.href || node.properties.src || ""));
          const pathTokens = link ? extractHistoryInlineImageTokens(link.openPath) : [];
          if (pathTokens.length > 0) {
            if (node.tagName === "img") {
              const image = imageNode(pathTokens[0], String(node.properties.alt || pathTokens[0].displayText));
              if (image) return [image];
            }
            return [node, ...adjacentImages(pathTokens)];
          }
        }
        if (node.tagName === "a" || node.tagName === "code" || node.tagName === "pre")
          return [node, ...adjacentImages(extractHistoryInlineImageTokens(readInlineImageSyntaxText(node)))];
        node.children = node.children.flatMap(transformNode) as ElementContent[];
      } else if (node.type === "text" || node.type === "raw") {
        const tokens = extractHistoryInlineImageTokens(node.value);
        if (tokens.length === 0) return [node];
        const nodes: RootContent[] = [];
        let cursor = 0;
        for (const token of tokens) {
          if (token.start > cursor) nodes.push({ type: "text", value: node.value.slice(cursor, token.start) });
          const image = imageNode(token);
          if (image) nodes.push(image);
          else if (token.kind !== "image_close") nodes.push({ type: "text", value: token.displayText });
          cursor = token.end;
        }
        if (cursor < node.value.length) nodes.push({ type: "text", value: node.value.slice(cursor) });
        return nodes;
      }
      return [node];
    }

    tree.children = tree.children.flatMap(transformNode);
  };
}

/** 读取代码或链接的原文，只用于定位图片，保持其内部结构不变。 */
function readInlineImageSyntaxText(node: RootContent): string {
  if (node.type === "text") return node.value;
  return node.type === "element" ? node.children.map(readInlineImageSyntaxText).join("") : "";
}

/** 统一渲染 Markdown 正文，并在图片路径或占位符处复用原有预览。 */
export function HistoryTextWithInlineImages({
  text,
  textItemKey,
  projectRootPath,
  inlineImageState,
  preview = false,
}: HistoryInlineImageTextProps) {
  const matches = inlineImageState?.matchesByTextItemKey?.get(textItemKey);
  const plugins = useMemo<React.ComponentProps<typeof HistoryMarkdown>["rehypePlugins"]>(
    () => [[rehypeHistoryInlineImages, { matches }]], [matches],
  );
  const components = useMemo<Components>(() => ({
    /** 图片节点复用交互组件，高亮生成的普通 span 保持原样。 */
    span({ node, children, ...rest }) {
      const image = node?.data?.historyInlineImage;
      return image ? <HistoryInlineImageToken {...image} pending={preview} /> : <span {...rest}>{children}</span>;
    },
  }), [preview]);
  if (inlineImageState?.hiddenTextItemKeys?.has(textItemKey)) return null;
  return <HistoryMarkdown text={text} projectRootPath={projectRootPath} rehypePlugins={plugins} components={components} />;
}

/**
 * 中文说明：渲染单个“文本 token + 小图”行内片段。
 */
function HistoryInlineImageToken({ displayText, image: rawImage, pending = false }: { displayText: string; image: MessageContent; pending?: boolean }) {
  const image = normalizeHistoryImageContent(rawImage);
  const primarySrc = String(image?.src || "").trim();
  const fallbackSrc = String(image?.fallbackSrc || "").trim();
  const localPath = normalizeHistoryImageLocalPath(image.localPath);
  const { openContextMenu: openImageContextMenu, contextMenuNode } = useHistoryImageContextMenu({
    src: primarySrc,
    fallbackSrc,
    localPath,
  });
  const dialogMetaLines = [
    localPath ? `路径: ${localPath}` : "",
    image.mimeType ? `类型: ${image.mimeType}` : "",
    fallbackSrc ? "回退: 会话内图片数据" : "",
  ].filter((line) => String(line || "").trim().length > 0);

  return (
    <span className="inline-flex max-w-full items-center gap-1.5 align-middle">
      <span className="break-all whitespace-pre-wrap font-mono text-[0.95em]">{displayText}</span>
      {pending ? <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-apple-sm border border-[var(--cf-border)] text-[var(--cf-text-secondary)]"><LoaderCircle className="h-3 w-3 animate-spin" aria-hidden="true" /></span> : <InteractiveImagePreview
        src={primarySrc}
        fallbackSrc={fallbackSrc}
        localPath={localPath}
        alt={localPath || displayText || "history image"}
        dialogTitle={localPath || displayText || "图片"}
        dialogDescription={image.mimeType || undefined}
        dialogMeta={dialogMetaLines.length > 0 ? (
          <div className="space-y-1">
            {dialogMetaLines.map((line, index) => (
              <div key={`${localPath || displayText}-dialog-meta-${index}`} className="break-all whitespace-pre-wrap">{line}</div>
            ))}
          </div>
        ) : undefined}
      >
        {({ hasPreview, hoverTriggerProps, openDialog, imageProps, thumbnailStatus }) => (
          hasPreview ? (
            <button
              type="button"
              className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-apple-sm border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] align-middle transition-transform duration-apple-fast hover:scale-[1.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cf-accent)]/35"
              onMouseEnter={hoverTriggerProps.onMouseEnter}
              onMouseLeave={hoverTriggerProps.onMouseLeave}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                openDialog();
              }}
              onContextMenu={openImageContextMenu}
              title="预览图片"
            >
              <img {...imageProps} className="block h-full w-full object-cover" />
              {thumbnailStatus}
            </button>
          ) : null
        )}
      </InteractiveImagePreview>}
      {contextMenuNode}
    </span>
  );
}
