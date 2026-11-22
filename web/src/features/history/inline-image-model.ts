// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { MessageContent } from "@/app/app-shared";
import type { HistoryMessage } from "@/types/host";
import { normalizeHistoryImageContent, normalizeHistoryImageLocalPath } from "../../../../electron/agentSessions/shared/historyImagePath";
export const IMAGE_PATH_PATTERN = /@?((?:[A-Za-z]:[\\/]|\/mnt\/[A-Za-z]\/|\/(?:home|root|Users|tmp|var\/tmp|var\/folders)\/|(?<![^\s"'`=([{,;@：，；（【])\\{2,}[^\\\/\s"'`:<>|?*]+\\+[^\\\/\r\n"'`:<>|?*]+\\+)[^\r\n"'`]*?\.(?:png|jpe?g|webp|gif|bmp|svg))/gi;

export const IMAGE_OPEN_TAG_PATTERN = /<image\s+name=\[([^\]]+)\]>/gi;

export const IMAGE_CLOSE_TAG_PATTERN = /<\/image>/gi;

export const IMAGE_PLACEHOLDER_PATTERN = /\[(image\s+\d+[^\]]*)\]/gi;

export const IMAGE_LABEL_PATTERN = /\[(Image\s*#\d+)\]/gi;

export type HistoryInlineImageMessageInput = {
  messageKey: string;
  originalIndex?: number;
  message: HistoryMessage;
};

export type HistoryInlineImageCandidate = {
  imageItemKey: string;
  image: MessageContent;
  pathKeys: string[];
};

export type HistoryInlineImageTokenKind = "path" | "image_open" | "image_close" | "image_placeholder" | "image_label";

export type HistoryInlineImageTextToken = {
  kind: HistoryInlineImageTokenKind;
  rawText: string;
  displayText: string;
  start: number;
  end: number;
  path?: string;
  label?: string;
};

export type HistoryInlineImageMatch = {
  kind: Exclude<HistoryInlineImageTokenKind, "image_close">;
  tokenText: string;
  displayText: string;
  imageItemKey: string;
  image: MessageContent;
  path?: string;
  label?: string;
};

export type HistoryInlineImageTextEntry = {
  textItemKey: string;
  text: string;
  tokens: HistoryInlineImageTextToken[];
};

export type HistoryInlineImageItemEntry = {
  imageItemKey: string;
  image: MessageContent;
};

export type HistoryInlineImageResolverRuntime = {
  pathQueues: Map<string, HistoryInlineImageCandidate[]>;
  groupedImageItemKeysByPathKey: Map<string, Set<string>>;
  sequentialCandidates: HistoryInlineImageCandidate[];
  consumedImageItemKeys: Set<string>;
  hiddenImageItemKeys: Set<string>;
  boundCandidateByPathKey: Map<string, HistoryInlineImageCandidate>;
  sequentialCursor: { value: number };
};

export type HistoryInlineImageRenderState = {
  hiddenImageItemKeys: Set<string>;
  hiddenTextItemKeys: Set<string>;
  matchesByTextItemKey: Map<string, HistoryInlineImageMatch[]>;
};

/**
 * 构造历史消息内单个内容项的稳定键。
 */
export function buildHistoryContentItemKey(messageKey: string, itemIndex: number): string {
  return `${String(messageKey || "").trim()}:content:${Math.max(0, Number(itemIndex) || 0)}`;
}

/**
 * 判断某类内容是否适合做“路径旁内联图片”渲染。
 * - 仅对原本按 Markdown/普通文本渲染的内容启用；
 * - `code`、`state`、`session_meta` 等结构化块维持原展示方式。
 */
export function shouldRenderHistoryTextWithInlineImages(type?: string): boolean {
  const ty = String(type || "").trim().toLowerCase();
  if (ty === "image") return false;
  if (ty === "code") return false;
  if (ty === "function_call") return false;
  if (ty === "function_output") return false;
  if (ty === "user_instructions") return false;
  if (ty === "environment_context") return false;
  if (ty === "instructions") return false;
  if (ty === "git") return false;
  if (ty === "state") return false;
  if (ty === "session_meta") return false;
  return true;
}

/**
 * 判断一条历史消息在应用“图片回挂”后是否仍有可见内容。
 */
export function hasVisibleHistoryMessageContent(
  message: HistoryMessage | null | undefined,
  messageKey: string,
  inlineImageState?: HistoryInlineImageRenderState,
): boolean {
  const items = Array.isArray(message?.content) ? message!.content : [];
  if (items.length === 0) return false;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const itemKey = buildHistoryContentItemKey(messageKey, index);
    const type = String(item?.type || "").trim().toLowerCase();
    if (type === "image") {
      if (!inlineImageState?.hiddenImageItemKeys?.has(itemKey)) return true;
      continue;
    }
    if (inlineImageState?.hiddenTextItemKeys?.has(itemKey)) continue;
    if (String(item?.text ?? "").trim().length > 0) return true;
  }
  return false;
}

/**
 * 基于“文本 token”和“会话中恢复出的图片项”建立只读配对关系。
 * - 路径型 token 会优先复用同一路径代表图，并隐藏该路径对应的全部独立图片块；
 * - 占位符型 token 会按出现顺序绑定图片，兼容旧版 Codex/Claude/Gemini 历史结构；
 * - 纯 `</image>` 文本项会被标记为隐藏，避免详情页残留噪音行。
 */
export function resolveHistoryInlineImageRenderState(
  messages: HistoryInlineImageMessageInput[],
  maxTokens = Number.POSITIVE_INFINITY,
  includePathFallbacks = false,
  sessionMessages?: readonly HistoryMessage[],
): HistoryInlineImageRenderState {
  /** 旧日志可能把用户的图片占位符和附件拆成相邻消息。 */
  const scope = (message: HistoryMessage, index: number) => {
    if (!includePathFallbacks) return "";
    if (message.turnId) return `turn:${message.turnId}`;
    const previous = sessionMessages?.[index - 1];
    if (message.role === "user" && message.content.length && message.content.every((item) => item.type === "image" && !item.localPath)
      && previous?.role === "user" && !previous.turnId && !previous.content.some((item) => item.type === "image")
      && previous.content.some((item) => extractHistoryInlineImageTokens(item.text).some((token) => token.kind !== "path"))) return `message:${index - 1}`;
    return `message:${index}`;
  };
  const groups = new Map<string, HistoryInlineImageMessageInput[]>();
  messages.forEach((view, index) => {
    if (!view.message.content.some((item) => item.type === "image")) return;
    const key = scope(view.message, view.originalIndex ?? index);
    const group = groups.get(key) || [];
    group.push(view);
    groups.set(key, group);
  });
  const sessionImages = sessionMessages ? collectHistoryImageBackups(sessionMessages, scope) : undefined;
  const runtimes = new Map<string, HistoryInlineImageResolverRuntime>();
  for (const [key, group] of groups) {
    const runtime = collectHistoryInlineImageCandidates(group);
    for (const [source, image] of sessionImages?.get(key) || []) {
      if (image) continue;
      // 同一轮重复使用路径且内嵌内容不同时，保留独立图片。
      runtime.pathQueues.delete(source);
      runtime.groupedImageItemKeysByPathKey.delete(source);
    }
    if (sessionImages?.has(key)) {
      const backups = sessionImages.get(key)!;
      for (const candidate of runtime.sequentialCandidates) candidate.pathKeys = candidate.pathKeys.filter((source) => backups.get(source) !== null);
    }
    runtimes.set(key, runtime);
  }
  const emptyRuntime = collectHistoryInlineImageCandidates([]);
  const hiddenImageItemKeys = new Set<string>();
  const hiddenTextItemKeys = new Set<string>();
  const matchesByTextItemKey = new Map<string, HistoryInlineImageMatch[]>();
  let remaining = maxTokens;

  for (const [viewIndex, view] of messages.entries()) {
    const key = scope(view.message, view.originalIndex ?? viewIndex);
    const runtime = runtimes.get(key) || emptyRuntime;
    const items = Array.isArray(view?.message?.content) ? view.message.content : [];
    const messageTextEntries: HistoryInlineImageTextEntry[] = [];
    const messageImageEntries: HistoryInlineImageItemEntry[] = [];
    const boundCandidateByLabelKey = new Map<string, HistoryInlineImageCandidate>();
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const type = String(item?.type || "").trim().toLowerCase();
      if (type === "image") {
        messageImageEntries.push({
          imageItemKey: buildHistoryContentItemKey(view.messageKey, index),
          image: item,
        });
      }
      if (!shouldRenderHistoryTextWithInlineImages(type)) continue;

      const text = String(item?.text ?? "");
      if (!text) continue;
      const textItemKey = buildHistoryContentItemKey(view.messageKey, index);
      const tokens = extractHistoryInlineImageTokens(text, remaining);
      remaining -= tokens.length;
      if (tokens.length === 0) continue;

      const matches: HistoryInlineImageMatch[] = [];
      for (const token of tokens) {
        if (token.kind === "image_close") continue;
        let candidate = resolveHistoryInlineImageTokenMatch(token, runtime, boundCandidateByLabelKey);
        if (token.kind === "path" && !hasHistoryImageBackup(candidate?.image)) {
          const path = token.path || token.rawText;
          const backup = sessionImages?.get(key)?.get(toHistoryImagePathKey(path));
          const image = backup || (!candidate && includePathFallbacks && buildHistoryInlineImageContentFromPath(path));
          if (image) candidate = { imageItemKey: candidate?.imageItemKey || `path:${textItemKey}:${token.start}`, image, pathKeys: [] };
        }
        if (!candidate) continue;
        matches.push({
          kind: token.kind,
          tokenText: token.rawText,
          displayText: token.displayText,
          imageItemKey: candidate.imageItemKey,
          image: candidate.image,
          path: token.path,
          label: token.label,
        });
      }

      if (matches.length > 0) matchesByTextItemKey.set(textItemKey, matches);
      if (shouldHideHistoryInlineTextItem(text, tokens)) hiddenTextItemKeys.add(textItemKey);
      messageTextEntries.push({ textItemKey, text, tokens });
    }

    for (const textItemKey of collectCollapsibleHistoryInlineTextItemKeys(messageTextEntries)) {
      hiddenTextItemKeys.add(textItemKey);
    }
    for (const imageItemKey of collectCollapsibleHistoryInlineImageItemKeys(messageImageEntries, messageTextEntries)) {
      hiddenImageItemKeys.add(imageItemKey);
    }
  }
  for (const runtime of runtimes.values())
    for (const imageItemKey of runtime.hiddenImageItemKeys) hiddenImageItemKeys.add(imageItemKey);

  return {
    hiddenImageItemKeys,
    hiddenTextItemKeys,
    matchesByTextItemKey,
  };
}

/** 区分会话图片与本地路径的其他写法，后者在文件缺失时无法提供备份。 */
function hasHistoryImageBackup(image?: MessageContent): boolean {
  return !!historyImageBackupSource(image);
}

/** 取可比较的内嵌图来源，路径别名不参与比较。 */
function historyImageBackupSource(image?: MessageContent): string | undefined {
  return [image?.src, image?.fallbackSrc].find((source) => /^(?:data:image\/|codexflow-history-image:|codexflow-resource:|codexflow-history:\/\/)/i.test(source || ""));
}

/** 仅索引带备份的路径，搜索与类型筛选仍只决定哪些消息可见。 */
function collectHistoryImageBackups(messages: readonly HistoryMessage[], scope: (message: HistoryMessage, index: number) => string): Map<string, Map<string, MessageContent | null>> {
  const scopes = new Map<string, Map<string, MessageContent | null>>();
  for (const [index, message] of messages.entries()) {
    const group = scope(message, index);
    for (const image of message.content || []) {
      if (image.type !== "image" || !image.localPath || !hasHistoryImageBackup(image)) continue;
      const backups = scopes.get(group) || new Map<string, MessageContent | null>();
      for (const key of buildHistoryImagePathKeys(image.localPath)) {
        const previous = backups.get(key);
        if (previous === undefined) backups.set(key, image);
        else if (previous && historyImageBackupSource(previous) !== historyImageBackupSource(image)) backups.set(key, null);
      }
      scopes.set(group, backups);
    }
  }
  return scopes;
}

/**
 * 收集会话中的图片项，并建立路径索引与顺序索引。
 */
export function collectHistoryInlineImageCandidates(
  messages: HistoryInlineImageMessageInput[],
): HistoryInlineImageResolverRuntime {
  const pathQueues = new Map<string, HistoryInlineImageCandidate[]>();
  const groupedImageItemKeysByPathKey = new Map<string, Set<string>>();
  const sequentialCandidates: HistoryInlineImageCandidate[] = [];

  for (const view of Array.isArray(messages) ? messages : []) {
    const items = Array.isArray(view?.message?.content) ? view.message.content : [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (String(item?.type || "").trim().toLowerCase() !== "image") continue;

      const pathKeys = buildHistoryImagePathKeys(String(item?.localPath || ""));
      const candidate: HistoryInlineImageCandidate = {
        imageItemKey: buildHistoryContentItemKey(view.messageKey, index),
        image: item,
        pathKeys,
      };
      sequentialCandidates.push(candidate);

      for (const pathKey of pathKeys) {
        const queue = pathQueues.get(pathKey) || [];
        if (!queue.some((entry) => entry.imageItemKey === candidate.imageItemKey)) queue.push(candidate);
        pathQueues.set(pathKey, queue);

        const groupedItemKeys = groupedImageItemKeysByPathKey.get(pathKey) || new Set<string>();
        groupedItemKeys.add(candidate.imageItemKey);
        groupedImageItemKeysByPathKey.set(pathKey, groupedItemKeys);
      }
    }
  }

  return {
    pathQueues,
    groupedImageItemKeysByPathKey,
    sequentialCandidates,
    consumedImageItemKeys: new Set<string>(),
    hiddenImageItemKeys: new Set<string>(),
    boundCandidateByPathKey: new Map<string, HistoryInlineImageCandidate>(),
    sequentialCursor: { value: 0 },
  };
}

/**
 * 为单个文本 token 解析最合适的图片候选。
 */
export function resolveHistoryInlineImageTokenMatch(
  token: HistoryInlineImageTextToken,
  runtime: HistoryInlineImageResolverRuntime,
  boundCandidateByLabelKey: Map<string, HistoryInlineImageCandidate>,
): HistoryInlineImageCandidate | null {
  if (token.kind === "path") {
    const pathKeys = buildHistoryImagePathKeys(token.path || token.rawText);
    const boundCandidate = findBoundHistoryInlineImageCandidateByPath(pathKeys, runtime.boundCandidateByPathKey);
    if (boundCandidate) return boundCandidate;

    const candidate = findNextHistoryInlineImageCandidateByPath(pathKeys, runtime);
    if (!candidate) return null;
    bindHistoryInlineImageCandidateToPathKeys(candidate, pathKeys, runtime.boundCandidateByPathKey);
    hideHistoryInlineImageCandidateGroup(candidate, runtime);
    return candidate;
  }

  if (token.kind === "image_open" || token.kind === "image_label") {
    const labelKey = toHistoryInlineImageLabelKey(token.label || token.displayText);
    const boundCandidate = labelKey ? boundCandidateByLabelKey.get(labelKey) || null : null;
    if (boundCandidate) return boundCandidate;

    const candidate = takeNextHistoryInlineImageSequentialCandidate(runtime);
    if (!candidate) return null;
    if (labelKey) boundCandidateByLabelKey.set(labelKey, candidate);
    hideHistoryInlineImageCandidateGroup(candidate, runtime);
    return candidate;
  }

  if (token.kind === "image_placeholder") {
    const candidate = takeNextHistoryInlineImageSequentialCandidate(runtime);
    if (!candidate) return null;
    hideHistoryInlineImageCandidateGroup(candidate, runtime);
    return candidate;
  }

  return null;
}

/**
 * 从路径绑定表中查找已绑定的代表图，保证同一路径反复出现时只展示一组图片。
 */
export function findBoundHistoryInlineImageCandidateByPath(
  pathKeys: string[],
  boundCandidateByPathKey: Map<string, HistoryInlineImageCandidate>,
): HistoryInlineImageCandidate | null {
  for (const pathKey of pathKeys) {
    const candidate = boundCandidateByPathKey.get(pathKey);
    if (candidate) return candidate;
  }
  return null;
}

/**
 * 按路径查找未消费的图片，优先保留会话内图片，避免去重时丢失回退来源。
 */
export function findNextHistoryInlineImageCandidateByPath(
  pathKeys: string[],
  runtime: HistoryInlineImageResolverRuntime,
): HistoryInlineImageCandidate | null {
  let firstCandidate: HistoryInlineImageCandidate | null = null;
  for (const pathKey of pathKeys) {
    const queue = runtime.pathQueues.get(pathKey) || [];
    for (const candidate of queue) {
      if (runtime.consumedImageItemKeys.has(candidate.imageItemKey)) continue;
      firstCandidate ||= candidate;
      if (hasHistoryImageBackup(candidate.image))
        return candidate;
    }
  }
  return firstCandidate;
}

/**
 * 从全局顺序队列中取下一张尚未消费的图片，兼容旧版 `<image>` 与 `[image ...]` 占位符。
 */
export function takeNextHistoryInlineImageSequentialCandidate(
  runtime: HistoryInlineImageResolverRuntime,
): HistoryInlineImageCandidate | null {
  while (runtime.sequentialCursor.value < runtime.sequentialCandidates.length) {
    const candidate = runtime.sequentialCandidates[runtime.sequentialCursor.value];
    runtime.sequentialCursor.value += 1;
    if (runtime.consumedImageItemKeys.has(candidate.imageItemKey)) continue;
    return candidate;
  }
  return null;
}

/**
 * 把候选图与路径键建立绑定，后续同路径 token 会复用该候选。
 */
export function bindHistoryInlineImageCandidateToPathKeys(
  candidate: HistoryInlineImageCandidate,
  tokenPathKeys: string[],
  boundCandidateByPathKey: Map<string, HistoryInlineImageCandidate>,
): void {
  for (const pathKey of [...candidate.pathKeys, ...tokenPathKeys]) {
    if (!pathKey) continue;
    boundCandidateByPathKey.set(pathKey, candidate);
  }
}

/**
 * 隐藏候选图所属的整组图片项，并同步标记为已消费。
 * - 去重前保留同路径的会话图片，兼容占位符先消费仅有本地来源的记录；
 * - 路径型图片会把相同归一化路径的全部独立 `IMAGE` 块一起隐藏；
 * - 无路径图片则至少隐藏自身，避免再次作为独立块出现。
 */
export function hideHistoryInlineImageCandidateGroup(
  candidate: HistoryInlineImageCandidate,
  runtime: HistoryInlineImageResolverRuntime,
): void {
  const preferredCandidate = findNextHistoryInlineImageCandidateByPath(candidate.pathKeys, runtime);
  if (preferredCandidate) candidate.image = preferredCandidate.image;
  bindHistoryInlineImageCandidateToPathKeys(candidate, [], runtime.boundCandidateByPathKey);
  runtime.hiddenImageItemKeys.add(candidate.imageItemKey);
  runtime.consumedImageItemKeys.add(candidate.imageItemKey);

  if (candidate.pathKeys.length === 0) return;
  for (const pathKey of candidate.pathKeys) {
    const groupedItemKeys = runtime.groupedImageItemKeysByPathKey.get(pathKey);
    if (!groupedItemKeys) continue;
    for (const imageItemKey of groupedItemKeys) {
      runtime.hiddenImageItemKeys.add(imageItemKey);
      runtime.consumedImageItemKeys.add(imageItemKey);
    }
  }
}

/**
 * 判断单个文本项是否应整体隐藏。
 * - 目前仅在文本只剩 `</image>` 这类关闭占位符时隐藏；
 * - 其他 token 即使暂未匹配图片，也保留原文字，避免误伤正文。
 */
export function shouldHideHistoryInlineTextItem(
  text: string,
  tokens: HistoryInlineImageTextToken[],
): boolean {
  if (tokens.length === 0) return false;
  let cursor = 0;
  for (const token of tokens) {
    const before = text.slice(cursor, token.start);
    if (before.trim().length > 0) return false;
    if (token.kind !== "image_close") return false;
    cursor = token.end;
  }
  return text.slice(cursor).trim().length === 0;
}

/**
 * 在同一条消息内折叠“被后续更完整内容覆盖”的旧版图片占位符文本项。
 * - 仅折叠纯占位符文本，不隐藏带正文的真实输入内容；
 * - 若后续文本覆盖了当前图片标识（同标签/同路径/同占位符），则优先展示后面的聚合内容。
 */
export function collectCollapsibleHistoryInlineTextItemKeys(
  entries: HistoryInlineImageTextEntry[],
): Set<string> {
  const out = new Set<string>();
  const descriptors = entries.map((entry) => describeHistoryInlineImageTextEntry(entry));

  for (let index = 0; index < descriptors.length; index += 1) {
    const current = descriptors[index];
    if (!current.isPlaceholderOnly) continue;
    if (current.signatures.size === 0) continue;

    for (let nextIndex = index + 1; nextIndex < descriptors.length; nextIndex += 1) {
      const next = descriptors[nextIndex];
      if (!doesHistoryInlineImageSignatureSetCover(next.signatures, current.signatures)) continue;
      if (!shouldCollapseHistoryInlineTextEntry(current, next)) continue;
      out.add(current.textItemKey);
      break;
    }
  }

  return out;
}

/**
 * 在同一条消息内兜底隐藏旧格式图片卡片，避免 `<image>` 与 `[Image #n]` 同时重复展示。
 * - 仅在消息里确实存在旧式图片 token 时触发；
 * - 优先隐藏无本地路径、纯会话内恢复出来的图片块，减少误伤独立图片消息。
 */
export function collectCollapsibleHistoryInlineImageItemKeys(
  imageEntries: HistoryInlineImageItemEntry[],
  textEntries: HistoryInlineImageTextEntry[],
): Set<string> {
  const out = new Set<string>();
  if (imageEntries.length === 0 || textEntries.length === 0) return out;

  const tokenStats = collectHistoryInlineImageMessageTokenStats(textEntries);
  if (!tokenStats.hasLegacyToken) return out;
  if (tokenStats.signatureCount === 0) return out;

  const preferredEntries = imageEntries.filter((entry) => !String(entry.image?.localPath || "").trim());
  const fallbackEntries = preferredEntries.length > 0 ? preferredEntries : imageEntries;
  const hideCount = Math.min(fallbackEntries.length, tokenStats.signatureCount);
  for (let index = 0; index < hideCount; index += 1) {
    const itemKey = fallbackEntries[index]?.imageItemKey;
    if (itemKey) out.add(itemKey);
  }
  return out;
}

export type HistoryInlineImageTextEntryDescriptor = {
  textItemKey: string;
  normalizedText: string;
  signatures: Set<string>;
  visibleTextLength: number;
  isPlaceholderOnly: boolean;
};

/**
 * 提炼文本项的可折叠特征，便于后续做轻量级覆盖判断。
 */
export function describeHistoryInlineImageTextEntry(
  entry: HistoryInlineImageTextEntry,
): HistoryInlineImageTextEntryDescriptor {
  const visibleText = stripHistoryInlineImageTokenTexts(entry.text, entry.tokens).trim();
  return {
    textItemKey: entry.textItemKey,
    normalizedText: normalizeHistoryInlineImageTextForComparison(entry.text),
    signatures: collectHistoryInlineImageTokenSignatures(entry.tokens),
    visibleTextLength: visibleText.length,
    isPlaceholderOnly: visibleText.length === 0 && hasHistoryInlineImageRenderableToken(entry.tokens),
  };
}

export type HistoryInlineImageMessageTokenStats = {
  hasLegacyToken: boolean;
  signatureCount: number;
};

/**
 * 汇总单条消息中的图片 token 统计，用于决定是否隐藏旧格式独立图片卡片。
 */
export function collectHistoryInlineImageMessageTokenStats(
  entries: HistoryInlineImageTextEntry[],
): HistoryInlineImageMessageTokenStats {
  const signatures = new Set<string>();
  let hasLegacyToken = false;

  for (const entry of entries) {
    for (const token of entry.tokens) {
      if (token.kind === "image_open" || token.kind === "image_label" || token.kind === "image_placeholder") {
        hasLegacyToken = true;
      }
      const signature = toHistoryInlineImageTokenSignature(token);
      if (signature) signatures.add(signature);
    }
  }

  return {
    hasLegacyToken,
    signatureCount: signatures.size,
  };
}

/**
 * 判断后续文本项是否足以替代当前纯占位符项。
 * - 后续项只要覆盖当前全部图片标识，并且信息量不更少，即可隐藏当前占位符项；
 * - 这样可消除旧 Codex/Claude/Gemini 历史里被拆散的 `[Image #n]` 小框。
 */
export function shouldCollapseHistoryInlineTextEntry(
  current: HistoryInlineImageTextEntryDescriptor,
  next: HistoryInlineImageTextEntryDescriptor,
): boolean {
  if (next.visibleTextLength > current.visibleTextLength) return true;
  if (next.signatures.size > current.signatures.size) return true;
  if (next.normalizedText === current.normalizedText) return true;
  return next.visibleTextLength === 0;
}

/**
 * 判断文本项是否至少包含一个可展示的图片 token。
 */
export function hasHistoryInlineImageRenderableToken(tokens: HistoryInlineImageTextToken[]): boolean {
  return tokens.some((token) => token.kind !== "image_close");
}

/**
 * 提取文本项中的图片标识集合，用于比较“后续内容是否覆盖当前占位符”。
 */
export function collectHistoryInlineImageTokenSignatures(
  tokens: HistoryInlineImageTextToken[],
): Set<string> {
  const out = new Set<string>();
  for (const token of tokens) {
    const signature = toHistoryInlineImageTokenSignature(token);
    if (signature) out.add(signature);
  }
  return out;
}

/**
 * 为单个图片 token 生成稳定比较键，兼容路径、标签与旧版占位符。
 */
export function toHistoryInlineImageTokenSignature(token: HistoryInlineImageTextToken): string {
  if (token.kind === "image_close") return "";
  if (token.kind === "path") {
    const pathKeys = buildHistoryImagePathKeys(token.path || token.rawText).sort();
    return pathKeys.length > 0 ? `path:${pathKeys[0]}` : "";
  }
  if (token.kind === "image_open" || token.kind === "image_label") {
    const labelKey = toHistoryInlineImageLabelKey(token.label || token.displayText || token.rawText);
    return labelKey ? `label:${labelKey}` : "";
  }
  if (token.kind === "image_placeholder") {
    const placeholderKey = toHistoryInlineImagePlaceholderKey(token.rawText);
    return placeholderKey ? `placeholder:${placeholderKey}` : "";
  }
  return "";
}

/**
 * 判断后者的图片标识集合是否完整覆盖前者。
 */
export function doesHistoryInlineImageSignatureSetCover(
  next: Set<string>,
  current: Set<string>,
): boolean {
  if (current.size === 0) return false;
  for (const signature of current) {
    if (!next.has(signature)) return false;
  }
  return true;
}

/**
 * 移除文本中的图片 token 文本，仅保留真正可见的正文部分。
 */
export function stripHistoryInlineImageTokenTexts(
  text: string,
  tokens: HistoryInlineImageTextToken[],
): string {
  if (tokens.length === 0) return String(text || "");

  let cursor = 0;
  let out = "";
  for (const token of tokens) {
    if (token.start > cursor) out += text.slice(cursor, token.start);
    cursor = Math.max(cursor, token.end);
  }
  if (cursor < text.length) out += text.slice(cursor);
  return out;
}

/**
 * 将文本压平成稳定的比较值，避免空白差异影响重复项折叠。
 */
export function normalizeHistoryInlineImageTextForComparison(value?: string): string {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/**
 * 提取文本中的所有图片相关 token，并做重叠去重。
 */
export function extractHistoryInlineImageTokens(text?: string, maxTokens = Number.POSITIVE_INFINITY): HistoryInlineImageTextToken[] {
  try {
    const source = String(text || "");
    if (!source) return [];

    const candidates: HistoryInlineImageTextToken[] = [];
    if (Number.isFinite(maxTokens)) Object.defineProperty(candidates, "push", {
      /** 添加候选前检查预算，避免密集标记先分配海量对象。 */
      value: (token: HistoryInlineImageTextToken) => {
        if (candidates.length >= maxTokens) throw Object.assign(new Error("历史图片标记超过安全预算，请缩小筛选范围"), { code: "HISTORY_IMAGE_TOKEN_BUDGET" });
        return Array.prototype.push.call(candidates, token);
      },
    });
    pushHistoryInlineImagePathTokens(source, candidates);
    pushHistoryInlineImageOpenTokens(source, candidates);
    pushHistoryInlineImageCloseTokens(source, candidates);
    pushHistoryInlineImagePlaceholderTokens(source, candidates);
    pushHistoryInlineImageLabelTokens(source, candidates);

    return filterOverlappingHistoryInlineImageTokens(candidates);
  } catch (error) {
    if ((error as any)?.code === "HISTORY_IMAGE_TOKEN_BUDGET") throw error;
    return [];
  }
}

/**
 * 提取文本内真实图片路径 token。
 */
export function pushHistoryInlineImagePathTokens(
  source: string,
  out: HistoryInlineImageTextToken[],
): void {
  // 路径不能跨越换行或引号。先在线性扫描中排除没有图片扩展名的片段，
  // 再截去最后一个扩展名后的尾部，避免每个普通文件路径都反复扫描剩余长文本。
  for (const segmentMatch of source.matchAll(/[^\r\n"'`]+/g)) {
    const segment = segmentMatch[0];
    let lastImageEnd = 0;
    for (const extension of segment.matchAll(/\.(?:png|jpe?g|webp|gif|bmp|svg)/gi))
      lastImageEnd = extension.index! + extension[0].length;
    if (lastImageEnd === 0) continue;

    const candidate = segment.slice(0, lastImageEnd);
    let match: RegExpExecArray | null;
    IMAGE_PATH_PATTERN.lastIndex = 0;
    while ((match = IMAGE_PATH_PATTERN.exec(candidate)) !== null) {
      const captured = String(match[1] || "");
      const normalizedPath = normalizeHistoryImagePathCandidate(captured);
      if (!normalizedPath) continue;

      const fullMatch = String(match[0] || "");
      const capturedOffset = fullMatch.indexOf(captured);
      const start = segmentMatch.index! + match.index + Math.max(0, capturedOffset);
      const end = start + captured.length;
      out.push({
        kind: "path",
        rawText: captured,
        displayText: normalizedPath,
        start,
        end,
        path: normalizedPath,
      });
    }
  }
}

/**
 * 提取旧版 `<image name=[...]>` 打开占位符。
 */
export function pushHistoryInlineImageOpenTokens(
  source: string,
  out: HistoryInlineImageTextToken[],
): void {
  let match: RegExpExecArray | null;
  IMAGE_OPEN_TAG_PATTERN.lastIndex = 0;
  while ((match = IMAGE_OPEN_TAG_PATTERN.exec(source)) !== null) {
    const label = String(match[1] || "").trim();
    const rawText = String(match[0] || "");
    out.push({
      kind: "image_open",
      rawText,
      displayText: label ? `[${label}]` : rawText,
      start: match.index,
      end: match.index + rawText.length,
      label: label ? `[${label}]` : "",
    });
  }
}

/**
 * 提取旧版 `</image>` 关闭占位符。
 */
export function pushHistoryInlineImageCloseTokens(
  source: string,
  out: HistoryInlineImageTextToken[],
): void {
  let match: RegExpExecArray | null;
  IMAGE_CLOSE_TAG_PATTERN.lastIndex = 0;
  while ((match = IMAGE_CLOSE_TAG_PATTERN.exec(source)) !== null) {
    const rawText = String(match[0] || "");
    out.push({
      kind: "image_close",
      rawText,
      displayText: "",
      start: match.index,
      end: match.index + rawText.length,
    });
  }
}

/**
 * 提取 `[image 965x458 PNG]` 这类旧版尺寸占位符。
 */
export function pushHistoryInlineImagePlaceholderTokens(
  source: string,
  out: HistoryInlineImageTextToken[],
): void {
  let match: RegExpExecArray | null;
  IMAGE_PLACEHOLDER_PATTERN.lastIndex = 0;
  while ((match = IMAGE_PLACEHOLDER_PATTERN.exec(source)) !== null) {
    const rawText = String(match[0] || "");
    out.push({
      kind: "image_placeholder",
      rawText,
      displayText: rawText,
      start: match.index,
      end: match.index + rawText.length,
    });
  }
}

/**
 * 提取 `[Image #1]` 这类旧版标签占位符。
 */
export function pushHistoryInlineImageLabelTokens(
  source: string,
  out: HistoryInlineImageTextToken[],
): void {
  let match: RegExpExecArray | null;
  IMAGE_LABEL_PATTERN.lastIndex = 0;
  while ((match = IMAGE_LABEL_PATTERN.exec(source)) !== null) {
    const label = String(match[1] || "").trim();
    const rawText = String(match[0] || "");
    out.push({
      kind: "image_label",
      rawText,
      displayText: rawText,
      start: match.index,
      end: match.index + rawText.length,
      label: label ? `[${label}]` : rawText,
    });
  }
}

/**
 * 过滤重叠 token，优先保留范围更大的高优先级 token。
 */
export function filterOverlappingHistoryInlineImageTokens(
  tokens: HistoryInlineImageTextToken[],
): HistoryInlineImageTextToken[] {
  const sorted = [...tokens].sort((left, right) => {
    if (left.start !== right.start) return left.start - right.start;
    const lengthDiff = (right.end - right.start) - (left.end - left.start);
    if (lengthDiff !== 0) return lengthDiff;
    return getHistoryInlineImageTokenPriority(right.kind) - getHistoryInlineImageTokenPriority(left.kind);
  });

  const out: HistoryInlineImageTextToken[] = [];
  for (const token of sorted) {
    // 已接收项按起点排序且互不重叠，只需检查最后一项。
    const previous = out[out.length - 1];
    if (previous && token.start < previous.end) continue;
    out.push(token);
  }
  return out;
}

/**
 * 返回 token 冲突时的优先级。
 */
export function getHistoryInlineImageTokenPriority(kind: HistoryInlineImageTokenKind): number {
  switch (kind) {
    case "image_open":
      return 5;
    case "image_close":
      return 4;
    case "path":
      return 3;
    case "image_placeholder":
      return 2;
    case "image_label":
      return 1;
    default:
      return 0;
  }
}

/**
 * 判断某条解析结果是否对应当前渲染 token。
 */
export function doesHistoryInlineImageMatchToken(
  match: HistoryInlineImageMatch,
  token: HistoryInlineImageTextToken,
): boolean {
  if (match.kind !== token.kind) return false;

  if (token.kind === "path") {
    return pathKeysIntersect(
      buildHistoryImagePathKeys(match.path || match.tokenText),
      buildHistoryImagePathKeys(token.path || token.rawText),
    );
  }

  if (token.kind === "image_open" || token.kind === "image_label") {
    return toHistoryInlineImageLabelKey(match.label || match.displayText || match.tokenText)
      === toHistoryInlineImageLabelKey(token.label || token.displayText || token.rawText);
  }

  if (token.kind === "image_placeholder") {
    return toHistoryInlineImagePlaceholderKey(match.tokenText) === toHistoryInlineImagePlaceholderKey(token.rawText);
  }

  return false;
}

/**
 * 规范化历史中的图片路径文本，去除 Gemini `@` 前缀与常见包裹符号。
 */
export function normalizeHistoryImagePathCandidate(value?: string): string {
  let raw = String(value || "").trim();
  if (!raw) return "";
  raw = raw.replace(/^@+/, "").trim();
  raw = raw.replace(/^`+|`+$/g, "").trim();
  raw = raw.replace(/^"+|"+$/g, "").trim();
  raw = raw.replace(/^'+|'+$/g, "").trim();
  return normalizeHistoryImageLocalPath(raw);
}

/**
 * 对历史图片 `file:///` 地址做轻量编码，避免空格与保留字符破坏 URL 语义。
 */
export function encodeHistoryInlineImageFileUrlPath(value?: string): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  return encodeURI(raw).replace(/#/g, "%23").replace(/\?/g, "%3F");
}

/**
 * 将历史里的本地路径转为可用于浏览器预览的主地址。
 * - Windows 盘符优先转为 `file:///C:/...`；
 * - `/mnt/<drive>/...` 优先映射为 Windows 盘符地址，兼容 Windows 侧 Electron；
 * - 其他 POSIX 绝对路径保持原样，兼容 WSL/Linux 侧运行。
 */
export function toHistoryInlineImagePreviewSrc(value?: string): string {
  const raw = normalizeHistoryImagePathCandidate(value);
  if (!raw) return "";
  if (/^(?:data:image\/|blob:|file:\/\/)/i.test(raw)) return raw;

  const windowsMatch = raw.match(/^([A-Za-z]):[\\/](.*)$/);
  if (windowsMatch?.[1]) {
    const drive = windowsMatch[1].toUpperCase();
    const rest = String(windowsMatch[2] || "").replace(/\\/g, "/");
    return `file:///${encodeHistoryInlineImageFileUrlPath(`${drive}:/${rest}`)}`;
  }

  if (raw.startsWith("\\\\")) return `file:${encodeHistoryInlineImageFileUrlPath(raw.replace(/\\/g, "/"))}`;
  if (raw.startsWith("//")) return `file:${encodeHistoryInlineImageFileUrlPath(raw)}`;
  if (raw.startsWith("/")) return `file://${encodeHistoryInlineImageFileUrlPath(raw)}`;
  return "";
}

/**
 * 为 `/mnt/<drive>/...` 这类路径提供备用预览地址，兼容不同运行环境。
 */
export function toHistoryInlineImageFallbackSrc(value?: string): string {
  const raw = normalizeHistoryImagePathCandidate(value);
  if (!raw) return "";
  const mntMatch = raw.match(/^\/mnt\/([A-Za-z])\/(.*)$/);
  if (mntMatch?.[1]) {
    const drive = mntMatch[1].toUpperCase();
    const rest = String(mntMatch[2] || "");
    return `file:///${encodeHistoryInlineImageFileUrlPath(`${drive}:/${rest}`)}`;
  }

  const windowsMatch = raw.match(/^([A-Za-z]):[\\/](.*)$/);
  if (windowsMatch?.[1]) {
    const drive = windowsMatch[1].toLowerCase();
    const rest = String(windowsMatch[2] || "").replace(/\\/g, "/");
    return `file://${encodeHistoryInlineImageFileUrlPath(`/mnt/${drive}/${rest}`)}`;
  }

  return "";
}

/**
 * 根据扩展名推断历史图片 MIME，用于大图弹窗显示紧凑元信息。
 */
export function inferHistoryInlineImageMimeType(value?: string): string {
  const raw = normalizeHistoryImagePathCandidate(value).toLowerCase();
  if (raw.endsWith(".jpg") || raw.endsWith(".jpeg")) return "image/jpeg";
  if (raw.endsWith(".webp")) return "image/webp";
  if (raw.endsWith(".gif")) return "image/gif";
  if (raw.endsWith(".bmp")) return "image/bmp";
  if (raw.endsWith(".svg")) return "image/svg+xml";
  if (raw.endsWith(".png")) return "image/png";
  return "";
}

/**
 * 在缺少后端图片内容项时，直接根据路径 token 构造只读预览对象。
 * - 仅服务于历史详情渲染，不参与消息归档；
 * - 优先使用适合当前平台的 `file:///` 地址，并为 `/mnt/<drive>/...` 提供兼容回退。
 */
export function buildHistoryInlineImageContentFromPath(value?: string): MessageContent | null {
  const localPath = normalizeHistoryImagePathCandidate(value);
  if (!localPath) return null;

  const primarySrc = toHistoryInlineImagePreviewSrc(localPath);
  if (!primarySrc) return null;

  const fallbackSrc = toHistoryInlineImageFallbackSrc(localPath);
  const mimeType = inferHistoryInlineImageMimeType(localPath);
  const textLines = ["图片", `路径: ${localPath}`];
  if (mimeType) textLines.push(`类型: ${mimeType}`);
  if (fallbackSrc && fallbackSrc !== primarySrc) textLines.push("回退: 路径兼容预览");

  return {
    type: "image",
    text: textLines.join("\n"),
    src: primarySrc,
    fallbackSrc: fallbackSrc && fallbackSrc !== primarySrc ? fallbackSrc : undefined,
    localPath,
    mimeType: mimeType || undefined,
  };
}

/**
 * 为路径型 token 合并“后端图片项 + 路径直连预览”的双保险结果。
 * - 若已命中旧缓存中的图片项，优先保留其主图地址；
 * - 优先保留会话内图片数据作为回退，再补充路径兼容地址，避免本地文件失效后出现裂图；
 * - 文本里的真实路径优先作为 `localPath` 展示，保证详情信息稳定。
 */
export function mergeHistoryInlineImageWithPathFallback(
  rawImage: MessageContent,
  pathValue?: string,
): MessageContent {
  const image = normalizeHistoryImageContent(rawImage);
  const pathImage = buildHistoryInlineImageContentFromPath(pathValue);
  if (!pathImage) return image;

  const primarySrc = String(image?.src || "").trim() || String(pathImage.src || "").trim();
  const indexed = /^codexflow-history:\/\//i.test(primarySrc);
  const fallbackCandidates = (indexed ? [String(image?.fallbackSrc || "").trim()] : [
    String(image?.fallbackSrc || "").trim(),
    String(pathImage.src || "").trim(),
    String(pathImage.fallbackSrc || "").trim(),
  ]).filter((candidate, index, list) => candidate.length > 0 && candidate !== primarySrc && list.indexOf(candidate) === index);

  return normalizeHistoryImageContent({
    ...pathImage,
    ...image,
    src: primarySrc,
    fallbackSrc: fallbackCandidates[0] || undefined,
    localPath: pathImage.localPath || image.localPath,
    mimeType: image.mimeType || pathImage.mimeType,
  });
}

/**
 * 为路径生成一组可互相映射的归一化键，兼容 Windows 与 `/mnt/x/` 互转场景。
 */
export function buildHistoryImagePathKeys(value?: string): string[] {
  const raw = normalizeHistoryImagePathCandidate(value);
  if (!raw) return [];

  const out = new Set<string>();
  const push = (candidate?: string) => {
    const key = toHistoryImagePathKey(candidate);
    if (key) out.add(key);
  };

  push(raw);

  const windowsMatch = raw.match(/^([A-Za-z]):[\\/](.*)$/);
  if (windowsMatch?.[1]) {
    const drive = windowsMatch[1].toLowerCase();
    const rest = String(windowsMatch[2] || "").replace(/\\/g, "/");
    push(`/mnt/${drive}/${rest}`);
  }

  const mntMatch = raw.match(/^\/mnt\/([A-Za-z])\/(.*)$/);
  if (mntMatch?.[1]) {
    const drive = mntMatch[1].toUpperCase();
    const rest = String(mntMatch[2] || "").replace(/\//g, "\\");
    push(`${drive}:\\${rest}`);
  }

  return Array.from(out);
}

/**
 * 将路径候选归一化为可比较的键。
 */
export function toHistoryImagePathKey(value?: string): string {
  const raw = normalizeHistoryImagePathCandidate(value);
  if (!raw) return "";
  const key = raw.replace(/\\/g, "/").replace(/\/+/g, "/");
  return /^\/(?!\/|mnt\/[a-z]\/)/i.test(raw) ? key : key.toLowerCase();
}

/**
 * 将旧版图片标签归一化为稳定键。
 */
export function toHistoryInlineImageLabelKey(value?: string): string {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * 将旧版尺寸占位符归一化为稳定键。
 */
export function toHistoryInlineImagePlaceholderKey(value?: string): string {
  return String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * 删除文本中的 `</image>` 关闭占位符。
 */
export function stripHistoryInlineImageCloseTags(value?: string): string {
  return String(value || "").replace(IMAGE_CLOSE_TAG_PATTERN, "");
}

/**
 * 判断两组路径键是否存在交集。
 */
export function pathKeysIntersect(left: string[], right: string[]): boolean {
  if (left.length === 0 || right.length === 0) return false;
  const rightSet = new Set(right);
  for (const item of left) {
    if (rightSet.has(item)) return true;
  }
  return false;
}
