// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { showNotice } from "@/lib/message-dialog";
import React, { startTransition, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import Markdown, { MarkdownHooks, defaultUrlTransform, type ExtraProps, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { rehypePrettyCode } from "rehype-pretty-code";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Code2, Copy, ExternalLink, FileCode2, FileImage, FileText, Folder, FolderOpen, Settings2 } from "lucide-react";
import type { BuiltinIdeId } from "@/types/host";
import { EditorDialog, EditorLabel, quickEditors } from "@/features/settings/editor-picker";
import type { Data as HastData, Element, Root, RootContent } from "hast";
import HistoryCopyButton, { HistoryBlockHeader } from "@/components/history/history-copy-button";
import { normalizePathScopeKey } from "@/lib/path-scope";
import { isHistoryDrivePath, isHistoryRelativePath, type HistoryPathRequest, type HistoryPathTarget } from "../../../../../electron/history-detail/contracts";
import { cn } from "@/lib/utils";
import { joinWinAbs } from "@/lib/wsl";
import { HistoryContentLoading } from "../history-content-loading";
import { createHistoryCodeLineCheck, protectHistoryCitations, rehypeHistoryCitations } from "../file-citations";
import { historyDiffFileKey } from "../turn-diff-file-actions";
import { HistoryPreview, rehypeHistoryMath, remarkHistoryMath } from "./history-preview";

declare module "hast" {
  interface Data {
    /** 保存高亮前的代码原文，保证复制内容与原始空白一致。 */
    historyCodeSource?: string;
    /** 同一条回复里的目录，供相对引用查找。 */
    historyPathHints?: string[];
    /** 自动识别的路径保留原文，不作为网页地址交给浏览器。 */
    historyInlinePath?: ResolvedHistoryLocalLink;
  }
}

type HistoryMarkdownProps = {
  /** 原始文本（通常为 history item 的 text）。 */
  text: string;
  /** 额外 className（会合并到容器上）。 */
  className?: string;
  /** 当前历史详情所属项目根目录（Windows 路径）。 */
  projectRootPath?: string;
  /** 在完整 Markdown 语法树上补充图片等正文内容。 */
  rehypePlugins?: React.ComponentProps<typeof Markdown>["rehypePlugins"];
  /** 补充内容对应的渲染组件。 */
  components?: Components;
};

type ResolvedHistoryLocalLink = {
  /** 原始可读路径（保留 `:line` 等信息，供右键复制）。 */
  rawPath: string;
  /** 实际用于系统打开的路径（去掉行号等后缀）。 */
  openPath: string;
  /** 需要主进程确认的原始路径，绝对路径只查原址。 */
  lookupPath?: string;
  directory?: boolean;
  /** 行号（可选，1-based）。 */
  line?: number;
  /** 列号（可选，1-based）。 */
  column?: number;
};

type HistoryMarkdownLocalPathMenuState = {
  trigger: HTMLAnchorElement;
  x: number;
  y: number;
  link: ResolvedHistoryLocalLink;
};

type HistoryMarkdownLinkMenuContextValue = {
  /** 打开本地路径右键菜单。 */
  openLocalPathMenu: (e: React.MouseEvent<HTMLAnchorElement>, link: ResolvedHistoryLocalLink) => void;
  onEditorMissing: () => void;
  /** 当前历史详情所属项目根目录（可选）。 */
  projectRootPath?: string;
};

const HistoryMarkdownLinkMenuContext = React.createContext<HistoryMarkdownLinkMenuContextValue | null>(null);
const HistoryMarkdownCodeBlockContext = React.createContext(false);
type HistoryInlinePathContextValue = { base?: string; claudeToken?: string };
export const HistoryInlinePathBaseContext = React.createContext<HistoryInlinePathContextValue>({});
const EMPTY_HISTORY_PATH_HINTS: string[] = [];

const CODE_BLOCK_CLASS_NAME =
  "!m-0 max-w-full overflow-x-auto !rounded-none !border-0 !bg-transparent p-3 text-xs text-[var(--cf-text-primary)] font-mono !shadow-none";

const INLINE_CODE_CLASS_NAME =
  "rounded-apple-sm bg-[var(--cf-surface-muted)] px-1.5 py-0.5 text-[0.85em] text-[var(--cf-text-primary)] font-mono break-all [overflow-wrap:anywhere]";

const HISTORY_REMARK_PLUGINS: NonNullable<React.ComponentProps<typeof Markdown>["remarkPlugins"]> = [remarkGfm, remarkBreaks];
const HISTORY_REHYPE_PLUGINS: NonNullable<React.ComponentProps<typeof Markdown>["rehypePlugins"]> = [
  preserveHistoryMarkdownCodeSource,
  [
    rehypePrettyCode,
    {
      // 同时提供明暗主题，代码颜色由现有 CSS 切换。
      theme: { light: "github-light", dark: "github-dark" },
      keepBackground: false,
      defaultLang: "plaintext",
      bypassInlineCode: true,
    },
  ],
];

/** 保守识别可能的代码块，其余正文同步渲染，避免等待语法高亮。 */
function mayContainHistoryMarkdownCodeBlock(text: string): boolean {
  return /`{3,}|~{3,}|\t| {4}/.test(text);
}

/**
 * 中文说明：修复 LLM 常见的“1) xxx”有序列表写法，转换为 Markdown 可识别的“1. xxx”。
 */
function fixBrokenOrderedListLine(line: string): string {
  return line.replace(/^(\s*)(\d+)\)\s+/, "$1$2. ");
}

/**
 * 中文说明：对普通文本片段做 Windows 路径反斜杠转义，避免出现 `\_` 被解析为转义从而丢失路径分隔符。
 */
function escapeWindowsPathsInTextSegment(segment: string): string {
  segment = protectHistoryCitations(segment);
  if (!segment.includes("\\")) return segment;
  // 规则：对可能是 Windows 路径/UNC 路径的片段，将 `\` 转为 `\\`（让 Markdown 最终渲染为单个反斜杠）。
  const re = /(?:[A-Za-z]:\\|\\\\)[^\s]+/g;
  return segment.replace(re, (m) => m.replace(/\\/g, "\\\\"));
}

/**
 * 中文说明：仅在非行内代码区域中转义 Windows 路径，避免影响 `inline code` 的原始内容。
 */
function escapeWindowsPathsOutsideInlineCode(line: string): string {
  if (!line.includes("\\") && !line.includes(":codex-file-citation{")) return line;
  if (!line.includes("`")) return escapeWindowsPathsInTextSegment(line);

  let out = "";
  let cursor = 0;
  let inInlineCode = false;
  let inlineFenceSize = 0;

  while (cursor < line.length) {
    const bt = line.indexOf("`", cursor);
    if (bt === -1) {
      const tail = line.slice(cursor);
      out += inInlineCode ? tail : escapeWindowsPathsInTextSegment(tail);
      break;
    }

    const before = line.slice(cursor, bt);
    out += inInlineCode ? before : escapeWindowsPathsInTextSegment(before);

    let j = bt;
    while (j < line.length && line[j] === "`") j += 1;
    const run = line.slice(bt, j);
    out += run;

    if (!inInlineCode) {
      inInlineCode = true;
      inlineFenceSize = run.length;
    } else if (run.length === inlineFenceSize) {
      inInlineCode = false;
      inlineFenceSize = 0;
    }

    cursor = j;
  }

  return out;
}

/** 将可视化引用转换为现有本地文件链接，由用户点击后打开。 */
function renderVisualizationReference(line: string, label: string): string | null {
  const match = line.match(/^\uE200visualize\uE202(.+)\uE201[ \t]*$/);
  if (!match) return null;
  try {
    const path: unknown = JSON.parse(match[1])?.path;
    if (typeof path !== "string" || !/\.html?$/i.test(path)) return null;
    const href = encodeURIComponent(path);
    if (resolveHistoryLocalPathLink(href)?.openPath !== path) return null;
    return `[${label}](<${href}>)`;
  } catch {
    return null;
  }
}

/**
 * 中文说明：对历史详情中的文本做 Markdown 渲染前的轻量修复：
 * - 修复“1) ”有序列表写法为“1. ”，避免解析失败；
 * - 对非代码区域中的 Windows 路径做反斜杠转义，避免 `\_` 导致路径分隔符丢失。
 */
export function preprocessHistoryMarkdown(text: string, previewLabel: string, mathBlocks?: Set<number>): string {
  const src = String(text ?? "");
  if (!src) return "";

  const normalized = src.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");

  const out: string[] = [];
  const isCodeLine = createHistoryCodeLineCheck();
  let mathEnd = -1;
  const delimiter = /^ {0,3}\$\$[ \t]*$/;

  for (const [index, line] of lines.entries()) {
    if (index <= mathEnd || isCodeLine(line)) {
      out.push(line);
      continue;
    }

    // 只有单独占一行且有结束标记的双美元符号才能开始公式块。
    if (delimiter.test(line)) {
      let end = index + 1;
      while (end < lines.length && !delimiter.test(lines[end]) && !/^\s*(?:#{1,6}\s|\x60{3}|~{3})/.test(lines[end])) end++;
      if (end > index + 1 && end < lines.length && delimiter.test(lines[end])) {
        mathBlocks?.add(index + 1);
        mathEnd = end;
        out.push(line);
        continue;
      }
    }
    out.push(renderVisualizationReference(line, previewLabel) ?? escapeWindowsPathsOutsideInlineCode(fixBrokenOrderedListLine(line)));
  }

  return out.join("\n");
}

type MarkdownAnchorProps = React.ComponentPropsWithoutRef<"a"> & ExtraProps;
type MarkdownPreProps = React.ComponentPropsWithoutRef<"pre"> & ExtraProps;
type MarkdownCodeProps = React.ComponentPropsWithoutRef<"code"> & ExtraProps;
type MarkdownTableProps = React.ComponentPropsWithoutRef<"table"> & ExtraProps;

/**
 * 中文说明：安全解码 href（仅解码一次；解码失败时返回原值）。
 */
function decodeHrefSafely(href: string): string {
  const raw = String(href || "");
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * 中文说明：将 file:// URI 规范化为系统路径字符串（Windows 盘符/UNC/POSIX）。
 */
function normalizeFileUriToPath(uri: string): string {
  const raw = String(uri || "").trim();
  if (!/^file:/i.test(raw)) return raw;

  try {
    const normalized = raw.replace(/\\/g, "/");
    const u = new URL(normalized);
    if (u.protocol !== "file:") return raw;

    const host = u.host || "";
    const pathname = u.pathname || "";
    const hash = String(u.hash || "");
    const driveMatch = pathname.match(/^\/([a-zA-Z]):\/(.*)$/);
    if (driveMatch) {
      const drive = driveMatch[1].toUpperCase();
      const rest = (driveMatch[2] || "").replace(/\//g, "\\");
      return `${drive}:\\${rest}${hash}`;
    }
    if (host) {
      const body = pathname.replace(/^\/+/, "").replace(/\//g, "\\");
      return `\\\\${host}${body ? `\\${body}` : ""}${hash}`;
    }
    return `${pathname || raw}${hash}`;
  } catch {
    const fallback = raw.slice(5).replace(/^[\\/]+/, "");
    if (/^[a-zA-Z]:/.test(fallback)) return fallback.replace(/\//g, "\\");
    return fallback ? fallback.replace(/\//g, "\\") : raw;
  }
}

/**
 * 中文说明：判断字符串是否为本地绝对路径（Windows/UNC/POSIX）。
 */
export function isLocalAbsolutePath(value: string): boolean {
  const s = String(value || "").trim();
  if (!s) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) return false;
  if (/^[a-zA-Z]:[\\/]/.test(s)) return true;
  if (/^\\\\[^\\]+\\[^\\]+/.test(s)) return true;
  if (s.startsWith("/")) return true;
  return false;
}

/**
 * 中文说明：去掉路径中的 query 参数，保留 hash（因为 hash 可能承载行号信息）。
 */
function stripPathQuery(value: string): string {
  const s = String(value || "").trim();
  if (!s) return "";
  const qIdx = s.indexOf("?");
  if (qIdx < 0) return s;
  const hashIdx = s.indexOf("#");
  if (hashIdx >= 0 && hashIdx > qIdx) return `${s.slice(0, qIdx)}${s.slice(hashIdx)}`;
  return s.slice(0, qIdx);
}

/**
 * 中文说明：将文本中的数字串安全转换为正整数。
 */
function toPositiveInt(value: string | undefined): number | undefined {
  const raw = String(value || "").trim();
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.floor(n);
}

/**
 * 中文说明：从路径后缀中解析行列信息（支持 `:line:column` 与 `#Lxx`），并返回可打开路径。
 */
function parseLocalPathPosition(value: string, stripUnknownHash = true): { openPath: string; line?: number; column?: number } {
  const s = String(value || "").trim();
  if (!s) return { openPath: "" };

  const hashLineMatch = s.match(/^(.*)#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i);
  if (hashLineMatch) {
    const openPath = String(hashLineMatch[1] || "");
    return {
      openPath,
      line: toPositiveInt(hashLineMatch[2]),
      column: toPositiveInt(hashLineMatch[3]),
    };
  }

  const hashNumericMatch = s.match(/^(.*)#(\d+)(?::(\d+))?$/);
  if (hashNumericMatch) {
    const openPath = String(hashNumericMatch[1] || "");
    return {
      openPath,
      line: toPositiveInt(hashNumericMatch[2]),
      column: toPositiveInt(hashNumericMatch[3]),
    };
  }

  const suffixMatch = s.match(/:(\d+)(?::(\d+)|-\d+)?$/);
  if (suffixMatch) {
    const idx = typeof suffixMatch.index === "number" ? suffixMatch.index : -1;
    const openPath = idx >= 0 ? s.slice(0, idx) : "";
    return {
      openPath,
      line: toPositiveInt(suffixMatch[1]),
      column: toPositiveInt(suffixMatch[2]),
    };
  }

  const hashIdx = s.indexOf("#");
  if (stripUnknownHash && hashIdx >= 0) {
    const noHash = s.slice(0, hashIdx);
    return { openPath: noHash };
  }

  return { openPath: s };
}

/**
 * 中文说明：解析历史 Markdown 链接为“可复制路径 + 可打开路径”；非本地路径返回 null。
 */
export function resolveHistoryLocalPathLink(href: string | null | undefined): ResolvedHistoryLocalLink | null {
  const rawHref = String(href || "").trim();
  if (!rawHref) return null;
  if (rawHref.startsWith("#")) return null;

  // 先解析真正的锚点，再解码文件名，避免把 %23 当作行号分隔符。
  const candidate = /^file:/i.test(rawHref) ? normalizeFileUriToPath(rawHref) : rawHref;
  const encoded = stripPathQuery(candidate);
  const parsed = parseLocalPathPosition(encoded);
  const rawPath = decodeHrefSafely(encoded);
  const openPath = decodeHrefSafely(parsed.openPath).trim();
  if (!isLocalAbsolutePath(openPath)) return null;
  return { rawPath, openPath, line: parsed.line, column: parsed.column };
}

const WSL_PATH_HOST = /^\\\\wsl(?:\$|\.localhost)\\([^\\]+)\\/i;

/** WSL 的两种主机写法可以互换，发行版名忽略大小写，文件名区分大小写。 */
function historyFilePathKey(path: string): string {
  const host = WSL_PATH_HOST.exec(path);
  return host ? host[1].toLowerCase() + ":" + path.slice(host[0].length) : historyDiffFileKey(path);
}

/** 优先保留匹配项目的路径，Claude 在 Windows 盘上也可直接使用会话目录。 */
export function resolveHistoryInlinePathBase(projectRoot?: string, sessionDirKey?: string, sessionFilePath?: string, useSessionDir = false): string | undefined {
  if (!sessionDirKey) return;
  const root = (projectRoot || "").trim().replace(/\//g, "\\");
  const sessionScope = normalizePathScopeKey(sessionDirKey);
  const wslHost = WSL_PATH_HOST.exec(root);
  if (!wslHost) {
    if (/^[a-z]:\\/i.test(root) && normalizePathScopeKey(root) === sessionScope) return root;
    const mounted = useSessionDir ? /^\/mnt\/([a-z])(?:\/(.*))?$/i.exec(sessionScope) : null;
    if (mounted) return joinWinAbs(mounted[1].toUpperCase() + ":\\", mounted[2] || "");
    return;
  }
  const sessionDistro = WSL_PATH_HOST.exec(sessionFilePath || "")?.[1];
  if (sessionDistro?.toLowerCase() !== wslHost[1].toLowerCase()) return;
  const wslRoot = "/" + root.slice(wslHost[0].length).replace(/\\/g, "/");
  if (normalizePathScopeKey(wslRoot) !== sessionScope) return;
  const mounted = /^\/mnt\/([a-z])(?:\/(.*))?$/i.exec(wslRoot);
  return mounted ? joinWinAbs(mounted[1].toUpperCase() + ":\\", mounted[2] || "") : root;
}

const HISTORY_TEXT_EXTENSIONS = new Set(
  "jsx ts tsx mts cts cs csproj c cc cpp h hpp rs go java kt swift vue svelte md mdx txt log json jsonl yaml yml toml ini xml css sass scss less sql csv tsv shader hlsl cginc asmdef asmref gitignore gitattributes editorconfig".split(" "),
);
const HISTORY_OPENABLE_EXTENSIONS = new Set([
  ...HISTORY_TEXT_EXTENSIONS,
  ..."htm html pdf png jpg jpeg gif webp bmp ico avif svg mp4 m4v mov mkv webm avi wav mp3 ogg flac asset prefab unity meta fbx rendertexture bnk sqlite zip zst".split(" "),
]);
const HISTORY_EDIT_ONLY_EXTENSIONS = new Set("js mjs cjs py rb php sh bash zsh fish ps1 psm1 psd1 cmd bat vbs".split(" "));
const HISTORY_REVEAL_ONLY_EXTENSIONS = new Set("apk aab 7z rar tar gz patch diff mat nsh".split(" "));

/** 提取文件扩展名，也识别 .gitignore 这类点文件。 */
function historyPathExtension(value: string): string {
  return /\.([a-z][a-z0-9]*)$/i.exec(value)?.[1]?.toLowerCase() || "";
}

/** 显式链接可写任意文件名。行内代码需有常见后缀或明显的目录写法。 */
function resolveHistoryRelativeLink(value: string, base: string, explicit: boolean): ResolvedHistoryLocalLink | null {
  const text = value.trim();
  if (!text || text.length > 4096 || /^[\\/#]/.test(text)) return null;
  const raw = text.replace(/^\.[\\/]/, "");
  const position = parseLocalPathPosition(explicit ? stripPathQuery(raw) : raw, explicit);
  const relativePath = explicit ? decodeHrefSafely(position.openPath) : position.openPath;
  if (!isHistoryRelativePath(relativePath)) return null;
  const ext = historyPathExtension(relativePath);
  if (position.line && !ext && !/[\\/]/.test(text)) return null;
  const directory = /[\\/]$/.test(relativePath);
  const looksLikeDirectory = directory || (!ext && !position.line && (/^\.[\\/]/.test(text)
    || /[\\/]/.test(relativePath) && /\p{Lu}/u.test(relativePath)));
  if (!explicit && ((!looksLikeDirectory && !HISTORY_OPENABLE_EXTENSIONS.has(ext) && !HISTORY_EDIT_ONLY_EXTENSIONS.has(ext) && !HISTORY_REVEAL_ONLY_EXTENSIONS.has(ext))
    || /^(?:node|npm|npx|pnpm|yarn|git|bash|sh|python3?|pwsh|powershell|dotnet|cd|cat|ls|rg|grep)\s/i.test(text))) return null;
  return {
    ...position,
    directory,
    lookupPath: relativePath,
    rawPath: joinWinAbs(base, explicit ? decodeHrefSafely(raw) : raw),
    openPath: joinWinAbs(base, relativePath),
  };
}

/** 只转换明确的盘符前缀，不为普通 Linux 路径猜测发行版。 */
function historyDrivePath(value: string): string {
  return value.replace(/^\/mnt\/([a-z])\//i, "$1:/").replace(/^\/(?=[a-z]:[\\/])/i, "");
}

/** 盘符和挂载盘可直接确认，普通文本中的相对路径也只查写明的位置。 */
function resolveHistoryInlinePath(value: string, base?: string, plain = false): ResolvedHistoryLocalLink | null {
  const text = value.trim();
  if (!text || text.length > 4096) return null;
  const raw = historyDrivePath(text);
  if (/^file:\/\/\/[a-z]:\//i.test(text) && !/[?\\]|\/\.\.?(?:\/|$)/.test(decodeHrefSafely(text))) {
    const link = resolveHistoryLocalPathLink(text);
    return link && isHistoryDrivePath(link.openPath) ? { ...link, lookupPath: link.openPath } : null;
  }
  if (/^[a-z]:[\\/]/i.test(raw)) {
    const position = parseLocalPathPosition(raw, false);
    const lookupPath = position.openPath;
    if (!isHistoryDrivePath(lookupPath)) return null;
    return { ...position, rawPath: text, lookupPath, directory: /[\\/]$/.test(lookupPath) };
  }
  if (!base) return null;
  const relative = resolveHistoryRelativeLink(text, base, false);
  if (relative && !plain && !/:\d+-\d+$/.test(text) && !HISTORY_REVEAL_ONLY_EXTENSIONS.has(historyPathExtension(relative.openPath))) return relative;
  // 小写目录容易与分支、包名混淆，禁止按后缀或工具记录猜测。
  if (!relative && (!/^[\w.-]+(?:[\\/][\w.-]+)+$/.test(text) || /^(?:origin|upstream|release|feature|fix|hotfix)\//i.test(text)
    || historyPathExtension(text) || !isHistoryRelativePath(text))) return null;
  const lookupPath = relative?.openPath || joinWinAbs(base, text);
  return isHistoryDrivePath(lookupPath) ? { ...relative, rawPath: text, openPath: lookupPath, lookupPath } : null;
}

/** 只拆有明确边界的正文路径，保留引号、标点和原始空白。 */
function splitHistoryPathText(value: string, base?: string): RootContent[] {
  const nodes: RootContent[] = [];
  let cursor = 0;
  // 盘符后的空格可能属于目录名，必须整段验证，避免后半截又被当成项目相对路径。
  const paths = /(?<![^\s（(：，、])(?:"([^"\n]+)"|“([^”\n]+)”|'([^'\n]+)'|((?:[a-z]:[\\/]|\/mnt\/[a-z]\/)[^\r\n"'“”‘’，。；、（）<>|]+|\.?[a-z_][\w.-]*[\\/][^\s"'“”‘’，。；、（）<>|]+))(?=$|[\s，。；、）])/giu;
  for (const match of value.matchAll(paths)) {
    const text = match[1] || match[2] || match[3] || match[4].trimEnd();
    if (!/[\\/]/.test(text)) continue;
    const start = match.index + (match[4] ? 0 : 1);
    if (!/^(?:[a-z]:[\\/]|\/mnt\/|file:\/\/\/)/i.test(text) && !/[\\/]$|\.[a-z0-9]+(?:[:#].*)?$/i.test(text)) continue;
    const link = resolveHistoryInlinePath(text, base, true);
    if (!link) continue;
    if (start > cursor) nodes.push({ type: "text", value: value.slice(cursor, start) });
    nodes.push({ type: "element", tagName: "a", properties: {}, data: { historyInlinePath: link }, children: [{ type: "text", value: text }] });
    cursor = start + text.length;
  }
  if (cursor < value.length) nodes.push({ type: "text", value: value.slice(cursor) });
  return nodes;
}

/** 只处理正文和行内代码，已有链接、代码块和图片内部不再拆分。 */
function rehypeHistoryPathHints(base?: string) {
  return (tree: Root) => {
    const hints = new Set<string>();
    const references: Element[] = [];
    const folders = new Set<string>();
    /** 目录线索只取原始目标，不能信任链接标签。 */
    const visit = (node: RootContent): RootContent[] => {
      if (node.type === "text" && /[\\/]/.test(node.value)) {
        const parts = splitHistoryPathText(node.value, base);
        for (const part of parts) {
          const link = part.data?.historyInlinePath;
          if (folders.size <= 8 && link?.directory && link.lookupPath && /^(?:[a-z]:|\/mnt\/)/i.test(link.rawPath)) folders.add(link.lookupPath);
        }
        return parts;
      }
      if (node.type !== "element" || node.tagName === "pre" || node.data?.historyFormula
        || (node.data && "historyInlineImage" in node.data)) return [node];
      if (node.tagName !== "a" && node.tagName !== "code") {
        node.children = node.children.flatMap(visit) as Element["children"];
        return [node];
      }
      const explicit = node.tagName === "a";
      const value = explicit ? node.properties.href : node.children[0]?.type === "text" ? node.children[0].value : undefined;
      if (typeof value !== "string") return [node];
      const link = explicit ? (base ? resolveHistoryRelativeLink(value, base, true) : null) : resolveHistoryInlinePath(value, base);
      if (!link?.lookupPath) return [node];
      if (!explicit) {
        // 带明确目录的产物清单保留文件名，让主进程一并排查同名冲突。
        if (folders.size && !/[\\/]/.test(value) && HISTORY_REVEAL_ONLY_EXTENSIONS.has(historyPathExtension(value)) && isHistoryRelativePath(value)) link.lookupPath = value;
        node = { type: "element", tagName: "a", properties: {}, data: { historyInlinePath: link }, children: [node] };
      }
      if (isHistoryDrivePath(link.lookupPath)) {
        if (link.directory && folders.size <= 8) folders.add(link.lookupPath);
      } else {
        if (link.directory && hints.size <= 8) hints.add(link.lookupPath);
        if (folders.size && !/[\\/]/.test(link.lookupPath)) (node.data ??= {}).historyPathHints = [...folders];
        references.push(node);
      }
      return [node];
    };
    // 绝对目录只影响本段及紧随其后的清单，不能改变无关段落里同名文件的去向。
    for (const child of tree.children) {
      if (child.type !== "element") continue;
      if (child.tagName !== "ul" && child.tagName !== "ol") folders.clear();
      visit(child);
    }
    for (const node of references) {
      if (hints.size) (node.data ??= {}).historyPathHints = [...(node.data?.historyPathHints || []), ...hints];
    }
  };
}

type HistoryPathEntry = { promise: Promise<HistoryPathTarget | null>; value?: HistoryPathTarget | null; viewers: number };
type HistoryPathQueued = { base: string; token?: string; exact: boolean; item: HistoryPathRequest; isVisible: () => boolean; drop: () => void; resolve: (target: HistoryPathTarget | null) => void };
// 缓存随路径上下文对象释放，切换会话或项目后重新确认。
const historyPathCaches = new WeakMap<HistoryInlinePathContextValue, Map<string, HistoryPathEntry>>();
let historyPathQueue: HistoryPathQueued[] = [];

/** 先给滚动和正文加载留出空闲时间，持续操作时也会有界地启动查询。 */
function deferHistoryPathLookup(run: () => void, timeout: number): void {
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(run, { timeout });
  else setTimeout(run, 0);
}

/** 成品正文和清单共用原址检查，不能复用普通引用按同名文件查到的结果。 */
function historyPathCacheKey(path: string, output: boolean, hints: string[]): string {
  return output ? "output:" + path : hints.join("\n") + "\0" + path;
}

/** 正文显示和表格复制共用查找结果，复制时不再访问磁盘。 */
function cachedHistoryPathTarget(context: HistoryInlinePathContextValue, path: string, output: boolean, hints = EMPTY_HISTORY_PATH_HINTS) {
  return historyPathCaches.get(context)?.get(historyPathCacheKey(path, output, hints))?.value;
}

/** 读取或登记一次查找，同一时刻渲染的引用合并成一次请求。 */
function historyPathEntry(context: HistoryInlinePathContextValue, path: string, output: boolean, hints = EMPTY_HISTORY_PATH_HINTS): HistoryPathEntry | undefined {
  // WSL 绝对地址只从当前发行版的根目录查询，不按项目或工具记录猜同名文件。
  const wsl = path.startsWith("/home/");
  const base = wsl ? WSL_PATH_HOST.exec(context.base || "")?.[0]
    : context.base || (isHistoryDrivePath(path, true) ? path.slice(0, 3) : undefined);
  if (!base) return;
  const key = historyPathCacheKey(path, output, hints);
  const cache = historyPathCaches.get(context) || new Map<string, HistoryPathEntry>();
  historyPathCaches.set(context, cache);
  const cached = cache.get(key);
  if (cached) return cached;
  const exact = wsl || output;
  const entry: HistoryPathEntry = {
    viewers: 0,
    promise: new Promise((resolve) => historyPathQueue.push({
      base, exact, token: exact ? undefined : context.claudeToken,
      item: { path: wsl ? path.slice(1) : path, hints: exact ? [] : hints },
      isVisible: () => entry.viewers > 0,
      drop: () => { if (cache.get(key) === entry) cache.delete(key); },
      resolve: (target) => {
        if (exact && target) {
          const expected = isHistoryDrivePath(path, true) ? path : joinWinAbs(base, path);
          if (historyFilePathKey(target.path) !== historyFilePathKey(expected)) target = null;
        }
        entry.value = target;
        resolve(target);
      },
    })),
  };
  cache.set(key, entry);
  if (historyPathQueue.length === 1) deferHistoryPathLookup(flushHistoryPathQueue, 100);
  return entry;
}

/** 离屏引用留到重新进入视口时再查。 */
function keepVisibleHistoryPaths(batch: HistoryPathQueued[]): HistoryPathQueued[] {
  return batch.filter((queued) => {
    if (queued.isVisible()) return true;
    queued.drop();
    queued.resolve(null);
    return false;
  });
}

/** 按会话目录分批查询；请求失败时不留缓存，之后重新渲染会再试。 */
function flushHistoryPathQueue(): void {
  const groups = new Map<string, HistoryPathQueued[]>();
  for (const queued of keepVisibleHistoryPaths(historyPathQueue.splice(0))) {
    const id = queued.base + "\0" + (queued.token || "");
    groups.set(id, groups.get(id) || []);
    groups.get(id)!.push(queued);
  }
  for (const group of groups.values())
    for (let start = 0; start < group.length; start += 200)
      void resolveHistoryPathBatch(group.slice(start, start + 200));
}

/** 先交付已确认的路径，再对确实未找到的引用请求 Git。 */
async function resolveHistoryPathBatch(batch: HistoryPathQueued[]): Promise<void> {
  const { base, token } = batch[0];
  let pending = batch;
  try {
    const reply = await window.host.history.resolvePaths({ base, token, items: batch.map(({ item }) => item) });
    if (!reply.ok) throw new Error(reply.error);
    pending = batch.filter((queued, index) => {
      const target = reply.value[index];
      if (target === undefined && !queued.exact) return true;
      queued.resolve(target ?? null);
      return false;
    });
    if (!pending.length) return;
    await new Promise<void>((resolve) => deferHistoryPathLookup(resolve, 300));
    pending = keepVisibleHistoryPaths(pending);
    if (!pending.length) return;
    const tracked = await window.host.history.resolvePaths({ base, trackedOnly: true, items: pending.map(({ item }) => ({ path: item.path, hints: [] })) });
    if (!tracked.ok) throw new Error(tracked.error);
    pending.forEach((queued, index) => queued.resolve(tracked.value[index] ?? null));
  } catch {
    pending.forEach((queued) => { queued.drop(); queued.resolve(null); });
  }
}

/** 自动识别的路径先按原文显示，确认唯一且仍存在后才升级为链接。 */
function useHistoryPathTarget(candidate: ResolvedHistoryLocalLink | null, output = false, hints = EMPTY_HISTORY_PATH_HINTS): ResolvedHistoryLocalLink | null {
  const context = useContext(HistoryInlinePathBaseContext);
  const path = output || hints.length <= 8 ? candidate?.lookupPath : undefined;
  if (path && isHistoryDrivePath(path)) hints = EMPTY_HISTORY_PATH_HINTS;
  const target = path ? cachedHistoryPathTarget(context, path, output, hints) : undefined;
  const [, setSettled] = useState(0);
  useEffect(() => {
    if (!path) return;
    const entry = historyPathEntry(context, path, output, hints);
    if (!entry || (entry.value !== undefined && entry.value === target)) return;
    entry.viewers++;
    let alive = true;
    void entry.promise.then(() => { if (alive) startTransition(() => setSettled((count) => count + 1)); });
    return () => { alive = false; entry.viewers--; };
  }, [context, hints, output, path, target]);
  return useMemo(
    () => candidate && target && !(candidate.line && target.directory)
      ? { ...candidate, rawPath: target.path, openPath: target.path, directory: target.directory } : null,
    [candidate, target],
  );
}

/**
 * 中文说明：为历史 Markdown 链接保留本地绝对路径，避免 `react-markdown` 将 `C:\...` 误判为不安全协议。
 * - 本地绝对路径与 `file://` 链接原样保留，交由点击处理器统一接管；
 * - 其他链接继续沿用 `react-markdown` 的默认安全策略。
 */
export function transformHistoryMarkdownUrl(url: string): string {
  const rawUrl = String(url || "").trim();
  if (!rawUrl) return "";
  if (resolveHistoryLocalPathLink(rawUrl)) return rawUrl;
  return defaultUrlTransform(rawUrl);
}

/**
 * 中文说明：将“行/列”信息格式化为 `:line[:column]` 文本后缀。
 */
export function formatHistoryLocalPathPositionSuffix(link: Pick<ResolvedHistoryLocalLink, "line" | "column"> | null | undefined): string {
  const line = typeof link?.line === "number" && link.line > 0 ? Math.floor(link.line) : 0;
  const column = typeof link?.column === "number" && link.column > 0 ? Math.floor(link.column) : 0;
  if (!line) return "";
  if (!column) return `:${line}`;
  return `:${line}:${column}`;
}

/**
 * 中文说明：判断链接文本是否需要追加 `:line[:column]` 后缀，避免重复展示行号。
 */
export function shouldAppendHistoryLocalPathPositionSuffix(
  labelText: string,
  link: Pick<ResolvedHistoryLocalLink, "line" | "column"> | null | undefined,
): boolean {
  const suffix = formatHistoryLocalPathPositionSuffix(link);
  if (!suffix) return false;

  const compact = String(labelText || "").replace(/\s+/g, "");
  if (!compact) return false;
  if (compact.endsWith(suffix)) return false;

  const line = typeof link?.line === "number" && link.line > 0 ? Math.floor(link.line) : 0;
  if (!line) return false;

  const suffixPattern = new RegExp(`(?:#L${line}(?:C\\d+)?|:${line}(?::\\d+)?)$`, "i");
  if (suffixPattern.test(compact)) return false;
  return true;
}

/**
 * 中文说明：提取 React 子节点中的纯文本，用于判断链接文本是否已包含行号信息。
 */
function extractPlainTextFromReactNode(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map((it) => extractPlainTextFromReactNode(it)).join("");
  if (React.isValidElement(node)) {
    const child = (node.props as { children?: React.ReactNode } | null | undefined)?.children;
    return extractPlainTextFromReactNode(child);
  }
  return "";
}

/** 去掉链接文本中已经包含的同一行号，供独立的行列标签展示。 */
export function stripHistoryLocalPathPositionLabel(labelText: string, link: Pick<ResolvedHistoryLocalLink, "line">): string {
  const label = String(labelText || "");
  const line = typeof link.line === "number" && link.line > 0 ? Math.floor(link.line) : 0;
  if (!line) return label;
  return label.replace(new RegExp(`(?:#L${line}(?:C\\d+)?|#${line}(?::\\d+)?|:${line}(?::\\d+)?)$`, "i"), "");
}

type HistoryCodeSyntaxNode = {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  data?: HastData;
  children?: HistoryCodeSyntaxNode[];
};

/** 读取代码或单元格原文，保留空格、换行和图片说明。 */
function readHistorySyntaxText(node: HistoryCodeSyntaxNode, context?: HistoryInlinePathContextValue): string {
  if (node.type === "text") return String(node.value ?? "");
  if (node.tagName === "br") return "\n";
  if (node.tagName === "img") return String(node.properties?.alt || "");
  const citation = node.data?.historyCitation;
  if (context && citation) {
    const target = cachedHistoryPathTarget(context, citation.path, citation.output, node.data?.historyPathHints);
    if (!target || target.directory) return citation.raw;
  }
  return (node.children || []).map((child) => readHistorySyntaxText(child, context)).join("");
}

/** 在高亮前保存代码原文，避免排版插件为空行补空格后改变复制内容。 */
function preserveHistoryMarkdownCodeSource() {
  /** 遍历语法树，仅保存代码块正文，行内代码保持原样。 */
  return function captureCodeSource(node: HistoryCodeSyntaxNode): void {
    if (node.type === "element" && node.tagName === "pre") {
      const codeNode = node.children?.find((child) => child.type === "element" && child.tagName === "code");
      if (codeNode)
        codeNode.data = { ...codeNode.data, historyCodeSource: readHistorySyntaxText(codeNode).replace(/\n$/, "") };
    }
    for (const child of node.children || []) captureCodeSource(child);
  };
}

/** 从高亮前后的代码节点读取语言和文本，按行恢复高亮结构中的换行。 */
export function readHistoryMarkdownCodeBlock(node: HistoryCodeSyntaxNode | undefined): { language: string; text: string } {
  const codeNode = node?.children?.find((child) => child.type === "element" && child.tagName === "code");
  if (!codeNode) return { language: "", text: "" };
  const className = codeNode.properties?.className;
  const classes = Array.isArray(className) ? className.join(" ") : String(className || "");
  const language = String(codeNode.properties?.["data-language"] ?? node?.properties?.["data-language"] ?? classes.match(/(?:^|\s)language-([^\s]+)/)?.[1] ?? "");
  const lines = codeNode.children?.filter((child) => child.type === "element" && child.properties && Object.prototype.hasOwnProperty.call(child.properties, "data-line"));
  const originalSource = codeNode.data?.historyCodeSource;
  const text = typeof originalSource === "string"
    ? originalSource
    : lines?.length ? lines.map((line) => readHistorySyntaxText(line)).join("\n") : readHistorySyntaxText(codeNode).replace(/\n$/, "");
  return { language, text };
}

/**
 * 中文说明：跨平台复制文本（优先 Host API，失败回退浏览器剪贴板）。
 */
async function copyTextForHistoryLocalPath(text: string): Promise<boolean> {
  const value = String(text || "").trim();
  if (!value) return false;
  try {
    const res: any = await (window as any)?.host?.utils?.copyText?.(value);
    if (res && res.ok) return true;
  } catch {}
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {}
  return false;
}

/**
 * 中文说明：将路径转换为当前系统可直接粘贴使用的格式（Windows 下优先盘符路径）。
 */
async function normalizePathForHistoryCopy(pathText: string): Promise<string> {
  const raw = String(pathText || "").trim();
  if (!raw) return "";
  try {
    const res: any = await (window as any)?.host?.utils?.normalizePathForClipboard?.(raw);
    const next = res && res.ok ? String(res.path || "").trim() : "";
    if (next) return next;
  } catch {}
  if (typeof navigator !== "undefined" && /^win/i.test(String(navigator.platform || ""))) {
    const m = raw.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
    if (m) return `${m[1].toUpperCase()}:\\${String(m[2] || "").replace(/\//g, "\\")}`;
    const d = raw.match(/^([a-zA-Z]):\/(.*)$/);
    if (d) return `${d[1].toUpperCase()}:\\${String(d[2] || "").replace(/\//g, "\\")}`;
  }
  return raw;
}

/** 文本文件也遵循显式默认值。脚本只能编辑，预览、媒体和目录保留系统打开方式。 */
async function openHistoryLocalPath(link: ResolvedHistoryLocalLink, context: HistoryMarkdownLinkMenuContextValue | null): Promise<boolean> {
  const p = String(link?.openPath || "").trim();
  if (!p) return false;
  const line = typeof link?.line === "number" && link.line > 0 ? Math.floor(link.line) : undefined;
  const column = typeof link?.column === "number" && link.column > 0 ? Math.floor(link.column) : undefined;
  const projectPath = String(context?.projectRootPath || "").trim();
  const ext = historyPathExtension(p);
  const editorOnly = !link.directory && HISTORY_EDIT_ONLY_EXTENSIONS.has(ext);
  const canOpen = !editorOnly && (!link.lookupPath || link.directory || HISTORY_OPENABLE_EXTENSIONS.has(ext));
  if (editorOnly || (!link.directory && canOpen && (line || HISTORY_TEXT_EXTENSIONS.has(ext)))) {
    try {
      const res = await window.host?.utils?.openPathAtPosition?.(p, {
        line: line || (editorOnly ? 1 : undefined), column, projectPath, ...(editorOnly ? { editorOnly } : {}),
      });
      if (res?.ok) return true;
      if (res?.editorUnavailable && context) {
        context.onEditorMissing();
        return true;
      }
    } catch {}
  }
  if (canOpen) {
    try {
      const res = await window.host?.utils?.openPath?.(p);
      if (res?.ok) return true;
    } catch {}
  }
  try {
    const res = await window.host?.utils?.showInFolder?.(p);
    if (res?.ok && (!link.lookupPath || !res.openedDir)) return true;
  } catch {}
  return false;
}

/**
 * 中文说明：Markdown 链接渲染，默认走 Host API 打开外部链接，避免在 Electron 内部直接跳转。
 */
function MarkdownLink(props: MarkdownAnchorProps & { verifiedFile?: ResolvedHistoryLocalLink }) {
  const { href, onClick, onContextMenu, children, className, node, verifiedFile, ...rest } = props;
  const inlineFile = node?.data?.historyInlinePath;
  const citation = node?.data?.historyCitation;
  const { t } = useTranslation(["history"]);
  const [failedHref, setFailedHref] = useState<string>();
  const { base } = useContext(HistoryInlinePathBaseContext);
  const absoluteLink = useMemo(() => resolveHistoryLocalPathLink(href), [href]);
  const candidate = useMemo(() => {
    if (citation) return { rawPath: citation.path, openPath: citation.path, lookupPath: citation.path, line: citation.line };
    if (inlineFile) return inlineFile;
    if (!base || !href) return null;
    if (!absoluteLink) return resolveHistoryRelativeLink(href, base, true);
    const path = historyDrivePath(absoluteLink.openPath);
    return isHistoryDrivePath(path) ? { ...absoluteLink, lookupPath: path } : null;
  }, [absoluteLink, base, href, inlineFile, citation]);
  const checkedLink = useHistoryPathTarget(candidate, citation?.output, node?.data?.historyPathHints);
  const localLink = verifiedFile || (candidate ? checkedLink : absoluteLink);
  const targetUrl = citation?.path || verifiedFile?.rawPath || inlineFile?.rawPath || href;
  const isExternalLink = !localLink && /^https?:\/\//i.test(String(href || ""));
  const safeHref = localLink ? "#" : href;
  const labelText = useMemo(() => extractPlainTextFromReactNode(children), [children]);
  const localLabelText = useMemo(
    () => localLink && !inlineFile ? stripHistoryLocalPathPositionLabel(labelText, localLink) : labelText,
    [labelText, localLink, inlineFile],
  );
  const isFolderLink = localLink?.directory || /[\\/]$/.test(localLink?.openPath || "") || /目录|文件夹|(?:^|\s)(?:folder|directory)(?:$|\s)/i.test(labelText);
  const LocalPathIcon = isFolderLink
    ? Folder
    : /\.(?:png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(localLink?.openPath || "") ? FileImage
    : /\.(?:[cm]?[jt]sx?|cs|cpp|c|h|hpp|py|rs|go|java|rb|php|sh|ps1|bat|cmd|sql|json|ya?ml|toml|xml|html|css|scss|vue|svelte)$/i.test(localLink?.openPath || "")
      ? FileCode2
      : FileText;
  const menuCtx = useContext(HistoryMarkdownLinkMenuContext);
  if (citation && (!checkedLink || checkedLink.directory)) return <>{citation.raw}</>;
  // Windows 会话不能把示例中的 Linux 根路径交给未知的默认发行版。
  if ((candidate && !checkedLink) || (absoluteLink && !candidate && base && /^[a-z]:/i.test(base) && /^\/(?!\/)/.test(absoluteLink.openPath)))
    return <>{children}</>;
  return (
    <a
      {...rest}
      className={cn(
        "break-words [overflow-wrap:anywhere]",
        (localLink || isExternalLink) && "rounded-apple-sm !font-medium !text-[var(--cf-accent)] !no-underline decoration-current hover:!underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cf-accent)] [&_code]:!bg-transparent [&_code]:!px-0 [&_code]:!py-0 [&_code]:!text-inherit [&_code]:!text-[1em]",
        className,
      )}
      href={safeHref}
      title={localLink?.rawPath || rest.title}
      onContextMenu={async (e) => {
        try {
          if (onContextMenu) onContextMenu(e);
          if (e.defaultPrevented) return;
          if (!localLink) return;
          e.preventDefault();
          menuCtx?.openLocalPathMenu(e, localLink);
        } catch {}
      }}
      onClick={async (e) => {
        try {
          if (onClick) onClick(e);
          if (e.defaultPrevented) return;
          const url = String(targetUrl || "");
          if (!url) {
            e.preventDefault();
            try {
              await (window as any)?.host?.utils?.perfLog?.("[history.link] empty href prevented");
            } catch {}
            return;
          }
          // 允许页面内锚点默认行为
          if (!localLink && url.startsWith("#")) return;
          if (localLink) {
            e.preventDefault();
            try {
              await window.host?.utils?.perfLog?.("[history.link] local click");
            } catch {}
            const opened = await openHistoryLocalPath(localLink, menuCtx);
            if (localLink.lookupPath) {
              setFailedHref(opened ? undefined : url);
            } else if (!opened) {
              showNotice(String(t("history:cannotOpenDefault")));
            }
            return;
          }
          e.preventDefault();
          try {
            await (window as any)?.host?.utils?.perfLog?.(`[history.link] external click href=${url}`);
          } catch {}
          try {
            await window.host.utils.openExternalUrl(url);
          } catch {
            try {
              window.open(url, "_blank", "noopener,noreferrer");
            } catch {}
          }
        } catch {}
      }}
    >
      {localLink ? <LocalPathIcon aria-hidden="true" className="mr-1 inline-block h-[1em] w-[1em] align-[-0.125em]" /> : null}
      {isExternalLink ? <ExternalLink aria-hidden="true" className="mr-1 inline-block h-[0.9em] w-[0.9em] align-[-0.1em]" /> : null}
      {localLabelText === labelText ? children : localLabelText}
      {localLink?.line && !inlineFile ? (
        <span data-history-search-ignore className="ml-1 whitespace-nowrap text-[0.9em]">
          ({citation?.endLine && citation.endLine !== localLink.line
            ? t("history:localFileLineRange", { line: localLink.line, end: citation.endLine })
            : localLink.column
            ? t("history:localFileLineColumn", { line: localLink.line, column: localLink.column })
            : t("history:localFileLine", { line: localLink.line })})
        </span>
      ) : null}
      {failedHref && failedHref === targetUrl ? (
        <span role="status" data-history-search-ignore className="ml-1 text-[var(--cf-text-secondary)]">{t("history:cannotOpenDefault")}</span>
      ) : null}
    </a>
  );
}

/**
 * 为代码块提供语言标题和独立复制按钮，保留内部横向滚动与语法高亮。
 */
function MarkdownPre(props: MarkdownPreProps) {
  const { className, children, node, ...rest } = props;
  const { t } = useTranslation(["history"]);
  const { language, text } = useMemo(() => readHistoryMarkdownCodeBlock(node), [node]);
  const languageLabel = !language || language === "plaintext" || language === "text"
    ? t("history:codeBlockPlainText")
    : language;
  const kind = /^mermaid$/i.test(language) ? "mermaid" : /^(math|latex|tex)$/i.test(language) ? "math" : undefined;
  const source = <HistoryMarkdownCodeBlockContext.Provider value={true}>
    <pre {...rest} className={cn(CODE_BLOCK_CLASS_NAME, className)}>{children}</pre>
  </HistoryMarkdownCodeBlockContext.Provider>;
  return (
    <div className="not-prose max-w-full overflow-clip rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface-muted)] shadow-apple-inner">
      {kind ? <HistoryPreview key={text} kind={kind} source={text}>{source}</HistoryPreview> : <>
        <HistoryBlockHeader text={text} nested className="text-[var(--cf-text-secondary)]">
          <span className="flex min-w-0 items-center gap-1.5 font-mono">
            <Code2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{languageLabel}</span>
          </span>
        </HistoryBlockHeader>
        {source}
      </>}
    </div>
  );
}

/**
 * 中文说明：Markdown code 渲染：尽量只对行内 code 追加样式，避免影响代码块的高亮结构。
 */
function MarkdownCode(props: MarkdownCodeProps) {
  const { className, node, children, ...rest } = props;
  const inCodeBlock = useContext(HistoryMarkdownCodeBlockContext);
  const formula = node?.data?.historyFormula;
  if (formula) return <HistoryPreview key={formula.source} kind="math" {...formula} />;
  const shouldStyleInline = !inCodeBlock && !className;
  return <code {...rest} className={cn(shouldStyleInline ? INLINE_CODE_CLASS_NAME : "", className)}>{children}</code>;
}

/** 按单元格复制可读文字，制表符分列，换行分行。保留空格子和图片说明。 */
function tableText(node: Element | undefined, context: HistoryInlinePathContextValue): string {
  if (!node) return "";
  const rows: string[] = [];
  for (const section of node.children) {
    if (section.type !== "element") continue;
    for (const row of section.children) {
      if (row.type !== "element" || row.tagName !== "tr") continue;
      rows.push(row.children.filter((cell) => cell.type === "element").map((cell) =>
        readHistorySyntaxText(cell, context).replace(/[\t\r\n]+/g, " ").trim()).join("\t"));
    }
  }
  return rows.join("\n");
}

/** 保持金额、小数、百分比和短单位完整，普通文字仍可自然换行。 */
function MarkdownTableCell({ node, ...props }: React.ComponentPropsWithoutRef<"td"> & ExtraProps) {
  const text = node ? readHistorySyntaxText(node).trim() : "";
  const numeric = /^[+−-]?[¥￥$€£]?\s*\d[\d,.]*(?:\s*[%％‰\p{L}]{1,6})?$/u.test(text);
  return <td {...props} data-numeric={numeric || undefined} />;
}

/** 只让表格横向滚动，复制按钮始终留在可见区域。 */
function MarkdownTable({ className, node, ...rest }: MarkdownTableProps) {
  const { t } = useTranslation("history");
  const context = useContext(HistoryInlinePathBaseContext);
  const [copied, setCopied] = useState<boolean>();
  useEffect(() => {
    if (copied === undefined) return;
    const timer = setTimeout(() => setCopied(undefined), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="cf-history-table max-w-full">
      <div data-history-search-ignore className="not-prose flex h-6 items-center justify-end gap-1 text-xs text-[var(--cf-text-secondary)]">
        <span role="status">{copied === undefined ? "" : t(copied ? "tableCopied" : "copyTextFailed")}</span>
        <HistoryCopyButton type="button" text={() => tableText(node, context)} labelKey="history:copyTable" size="icon-sm" className="!h-6 !w-6" onCopyResult={setCopied} />
      </div>
      <div role="region" aria-label={t("scrollTable")} tabIndex={0} className="overflow-x-auto overscroll-x-contain focus-visible:outline-offset-[-2px]">
        <table {...rest} className={cn("w-full", className)} />
      </div>
    </div>
  );
}

/** 只在右键菜单挂载时创建动作和监听，长会话中的每段正文不承担这些开销。 */
function LocalPathMenu({ menu, projectPath, onClose, onSettings }: {
  menu: HistoryMarkdownLocalPathMenuState;
  projectPath?: string;
  onClose: () => void;
  onSettings: (options: { failed?: BuiltinIdeId }) => void;
}) {
  const { t } = useTranslation(["history", "settings"]);
  const [choosing, setChoosing] = useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  const { link, trigger } = menu;
  const path = link.openPath;
  const ext = historyPathExtension(path);
  const editable = !link.directory && (HISTORY_TEXT_EXTENSIONS.has(ext) || HISTORY_EDIT_ONLY_EXTENSIONS.has(ext) || ["htm", "html", "svg"].includes(ext));

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.left = Math.max(6, Math.min(menu.x, window.innerWidth - el.offsetWidth - 6)) + "px";
    el.style.top = Math.max(6, Math.min(menu.y, window.innerHeight - el.offsetHeight - 6)) + "px";
    el.querySelector("button")?.focus({ preventScroll: true });
  }, [choosing, menu]);

  /** 关闭后恢复链接焦点，键盘用户可以继续操作原文件。 */
  const close = () => {
    onClose();
    trigger.focus({ preventScroll: true });
  };

  /** 菜单内处理方向键与退出，避免影响底下的历史面板。 */
  const keyDown = (event: React.KeyboardEvent) => {
    const items = Array.from(ref.current?.querySelectorAll("button") || []);
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Escape" || event.key === "Tab") close();
    else if (event.key === "ArrowLeft" && choosing) setChoosing(false);
    else if (event.key === "ArrowRight" && editable && !choosing && current === 0) setChoosing(true);
    else if (event.key === "ArrowDown" || event.key === "ArrowUp")
      items[(current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  /** 所有一次性操作共用原链接解析结果，临时打开不更新任何偏好。 */
  const run = async (action: "copy" | "content" | "folder" | BuiltinIdeId) => {
    close();
    try {
      if (action === "copy") return await copyTextForHistoryLocalPath(await normalizePathForHistoryCopy(path));
      const result = action === "content" ? await window.host.utils.copyFileContents(path)
        : action === "folder" ? await window.host.utils.showInFolder(path)
        : await window.host.utils.openPathAtPosition(path, { projectPath, line: link.line || 1, column: link.column, editorOnly: true, builtinId: action });
      if (result.ok) return;
      if ("editorUnavailable" in result && result.editorUnavailable && action !== "content" && action !== "folder")
        return onSettings({ failed: action });
    } catch {}
    showNotice(String(t(action === "content" ? "history:copyFileContentsFailed" : action === "folder" ? "history:cannotOpenContaining" : "history:cannotOpenDefault")));
  };

  const item = "flex w-full items-center gap-2.5 rounded-apple-sm px-2.5 py-2 text-left text-[13px] hover:bg-[var(--cf-surface-hover)] focus-visible:bg-[var(--cf-accent-light)] focus-visible:outline-none [&>svg]:h-4 [&>svg]:w-4";
  return createPortal(
    <div className="fixed inset-0 z-[1400]" onClick={close} onContextMenu={event => { event.preventDefault(); close(); }}>
      <div ref={ref} role="menu" aria-label={path} onKeyDown={keyDown} onClick={event => event.stopPropagation()}
        className="absolute max-h-[calc(100vh-12px)] w-56 max-w-[calc(100vw-12px)] overflow-auto rounded-apple-lg border border-[var(--cf-border)] bg-[var(--cf-surface-solid)] p-1.5 text-[var(--cf-text-primary)] shadow-apple-lg dark:shadow-apple-dark-lg">
        {choosing ? <>
          <button role="menuitem" className={item} onClick={() => setChoosing(false)}><ChevronLeft />{t("history:openOnce")}</button>
          <div role="separator" className="my-1 h-px bg-[var(--cf-border)]" />
          {quickEditors.map(id => <button key={id} role="menuitem" className={item} onClick={() => void run(id)}><EditorLabel id={id} /></button>)}
        </> : <>
          {editable && <button role="menuitem" className={item} aria-haspopup="menu" onClick={() => setChoosing(true)}>
            <FileCode2 />{t("history:openWith")}<ChevronRight className="ml-auto text-[var(--cf-text-secondary)]" />
          </button>}
          <button role="menuitem" className={item} onClick={() => void run("folder")}><FolderOpen />{t("history:openInFileExplorer")}</button>
          <button role="menuitem" className={item} onClick={() => void run("copy")}><Copy />{t("history:copyPath")}</button>
          {!link.directory && <button role="menuitem" className={item} onClick={() => void run("content")}><FileText />{t("history:copyFileContents")}</button>}
        </>}
        <div role="separator" className="my-1 h-px bg-[var(--cf-border)]" />
        <button role="menuitem" className={item} onClick={() => { close(); onSettings({}); }}><Settings2 />{t("history:editorSettings")}</button>
      </div>
    </div>, document.body,
  );
}

/** 正文和生成的文件共用打开方式、复制路径和编辑器选择。 */
function HistoryFileLinks({ projectRootPath, children }: { projectRootPath?: string; children: React.ReactNode }) {
  const [localPathMenu, setLocalPathMenu] = useState<HistoryMarkdownLocalPathMenuState | null>(null);
  const [editorDialog, setEditorDialog] = useState<{ failed?: BuiltinIdeId | true }>();
  const contextValue = useMemo<HistoryMarkdownLinkMenuContextValue>(() => ({
    projectRootPath: projectRootPath?.trim() || undefined,
    onEditorMissing: () => setEditorDialog({ failed: true }),
    openLocalPathMenu: (event, link) => {
      event.stopPropagation();
      const trigger = event.currentTarget;
      const bounds = trigger.getBoundingClientRect();
      setLocalPathMenu({ x: event.clientX || bounds.left, y: event.clientY || bounds.bottom, trigger, link });
    },
  }), [projectRootPath]);
  return (
    <HistoryMarkdownLinkMenuContext.Provider value={contextValue}>
      {children}
      {localPathMenu && <LocalPathMenu menu={localPathMenu} projectPath={contextValue.projectRootPath}
        onClose={() => setLocalPathMenu(null)} onSettings={setEditorDialog} />}
      {editorDialog && <EditorDialog projectPath={contextValue.projectRootPath} failed={editorDialog.failed} onClose={() => setEditorDialog(undefined)} />}
    </HistoryMarkdownLinkMenuContext.Provider>
  );
}

/** 只列出确认存在的成品。相对地址、盘符和挂载路径按实际查到的文件合并。 */
export function HistoryOutputFiles({ paths, projectRootPath }: { paths: string[]; projectRootPath?: string }) {
  const context = useContext(HistoryInlinePathBaseContext);
  const { t } = useTranslation("history");
  const [result, setResult] = useState<{ paths: string[]; context: HistoryInlinePathContextValue; files: string[] }>();
  useEffect(() => {
    let active = true;
    const entries = paths.flatMap((path) => {
      const entry = historyPathEntry(context, path, true);
      if (!entry) return [];
      entry.viewers++;
      return [entry];
    });
    void Promise.all(entries.map((entry) => entry.promise)).then((targets) => {
      if (!active) return;
      const files = new Map<string, string>();
      for (const target of targets) {
        if (!target || target.directory) continue;
        files.set(historyFilePathKey(target.path), target.path);
      }
      setResult({ paths, context, files: [...files.values()] });
    });
    return () => {
      active = false;
      for (const entry of entries) entry.viewers--;
    };
  }, [context, paths]);
  if (!result?.files.length || result.paths !== paths || result.context !== context) return null;
  const names = result.files.map((path) => path.split(/[\\/]/).pop()!);
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
  return <HistoryFileLinks projectRootPath={projectRootPath}>
    <section data-history-search-ignore className="my-2 min-w-0 rounded-apple border border-[var(--cf-border)] bg-[var(--cf-surface)] px-3 py-2 text-sm">
      <h4 className="mb-1 text-xs font-medium text-[var(--cf-text-secondary)]">{t("outputFiles")}</h4>
      <ul className="space-y-1">
        {result.files.map((path, i) => <li key={path}>
          <MarkdownLink verifiedFile={{ openPath: path, rawPath: path, lookupPath: path }}>
            {counts.get(names[i]) === 1 ? names[i] : path}
          </MarkdownLink>
        </li>)}
      </ul>
    </section>
  </HistoryFileLinks>;
}

const MARKDOWN_COMPONENTS: Components = {
  a: MarkdownLink,
  pre: MarkdownPre,
  code: MarkdownCode,
  table: MarkdownTable,
  td: MarkdownTableCell,
};

/**
 * 中文说明：历史详情专用 Markdown 渲染器。
 * - 普通正文同步渲染，代码块采用 Hooks 版本等待异步语法高亮；
 * - 内置轻量预处理修复，尽量贴近 Cursor 插件的展示细节；
 * - 默认使用 prose 排版，并通过 data-history-search-scope 标记可搜索内容区域。
 */
export function HistoryMarkdown(props: HistoryMarkdownProps) {
  const { text, className, projectRootPath, rehypePlugins, components } = props;
  const { t } = useTranslation(["history"]);
  const { base } = useContext(HistoryInlinePathBaseContext);
  /** 保留带行号的相对本地链接，其他 URL 继续走原有检查。 */
  const urlTransform = useCallback((url: string) =>
    base && url.includes(":") && resolveHistoryRelativeLink(url, base, true) ? url : transformHistoryMarkdownUrl(url), [base]);
  const previewLabel = String(t("history:openVisualizationPreview"));
  const { processed, remarkPlugins } = useMemo(() => {
    const blocks = new Set<number>();
    const processed = preprocessHistoryMarkdown(text, previewLabel, blocks);
    const remarkPlugins: typeof HISTORY_REMARK_PLUGINS = processed.includes("$")
      ? [...HISTORY_REMARK_PLUGINS, [remarkHistoryMath, { source: processed, blocks }]]
      : HISTORY_REMARK_PLUGINS;
    return { processed, remarkPlugins };
  }, [text, previewLabel]);
  const hasCodeBlock = useMemo(() => mayContainHistoryMarkdownCodeBlock(processed), [processed]);
  const markdownComponents = useMemo(() => components ? { ...MARKDOWN_COMPONENTS, ...components } : MARKDOWN_COMPONENTS, [components]);
  const hasCitation = processed.includes(":codex-file-citation{");
  const hasMath = processed.includes("$");
  const bodyPlugins = useMemo<HistoryMarkdownProps["rehypePlugins"]>(() => [
    ...(hasMath ? [rehypeHistoryMath] : []), ...(hasCitation ? [rehypeHistoryCitations] : []),
    ...(rehypePlugins || []), [rehypeHistoryPathHints, base],
  ], [base, rehypePlugins, hasCitation, hasMath]);
  const highlightedPlugins = useMemo(() => [...(bodyPlugins || []), ...HISTORY_REHYPE_PLUGINS], [bodyPlugins]);

  return (
    <HistoryFileLinks projectRootPath={projectRootPath}>
      <div
        data-history-search-scope
        className={cn("cf-history-markdown prose prose-sm min-w-0 max-w-none overflow-clip break-words [overflow-wrap:anywhere] dark:prose-invert", className)}
      >
        {hasCodeBlock ? <MarkdownHooks
          key={processed}
          remarkPlugins={remarkPlugins}
          rehypePlugins={highlightedPlugins}
          components={markdownComponents}
          urlTransform={urlTransform}
          fallback={<HistoryContentLoading label={t("history:detailPageLoading")} />}
        >{processed}</MarkdownHooks> : <Markdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={bodyPlugins}
          components={markdownComponents}
          urlTransform={urlTransform}
        >{processed}</Markdown>}
      </div>
    </HistoryFileLinks>
  );
}
