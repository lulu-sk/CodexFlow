// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { extractWinPathsFromDataTransfer } from "./dragDrop";

/** 用标准富文本标记路径行数，保证终端临时借用剪贴板发送长消息时能原样还原。 */
export async function copyPrompt(draft: string, paths: string[]): Promise<boolean> {
  if (!paths.length) return copyTextCrossPlatform(draft);
  const text = draft ? [...paths, draft].join("\n") : paths.join("\n");
  const pre = document.createElement("pre");
  pre.dataset.codexflowPaths = String(paths.length);
  pre.textContent = text;
  let copied = false;
  /** 同一次复制写入纯文本和富文本，两者展示的内容一致。 */
  const write = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData("text/html", pre.outerHTML);
    event.preventDefault();
    copied = true;
  };
  document.addEventListener("copy", write, true);
  try {
    if (document.execCommand("copy") && copied) return true;
  } catch {
    // 不支持富文本时仍允许复制完整文本。
  } finally {
    document.removeEventListener("copy", write, true);
  }
  return copyTextCrossPlatform(text);
}

/** 仅识别带标记的绝对路径，普通文本仍交给浏览器粘贴。 */
export function readPromptClipboard(data: DataTransfer | null) {
  const count = Number(data?.getData("text/html")?.match(/<pre data-codexflow-paths="(\d+)"/i)?.[1]);
  if (!data || !Number.isSafeInteger(count) || count < 1 || count > 512) return null;
  const lines = data.getData("text/plain").split(/\r?\n/);
  const paths = lines.splice(0, count);
  if (paths.length !== count || !paths.every((entry) => /^(?:[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(entry) && !/[\r\0]/.test(entry)))
    return null;
  return { paths, draft: lines.join("\n") };
}

// 跨平台复制：优先尝试主进程 IPC，可按需切换为浏览器优先
export type CopyTextOptions = {
  preferBrowser?: boolean;
  disableFallback?: boolean;
};

// 跨平台读取：默认优先使用浏览器剪贴板
export type ReadTextOptions = {
  preferBrowser?: boolean;
  disableFallback?: boolean;
};

/** 在粘贴事件有效期间读取文件条目；纯文本路径仍由编辑器原样粘贴。 */
export function snapshotClipboardFiles(data: DataTransfer | null) {
  const files = Array.from(data?.files || []);
  const items = Array.from(data?.items || []);
  const paths = extractWinPathsFromDataTransfer(data, false).filter((entry) => /^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+)/i.test(entry));
  const hasFiles = paths.length > 0 || files.length > 0 || Array.from(data?.types || []).includes("Files")
    || items.some((item) => item.kind === "file");
  const hasImage = items.some((item) => item.type.startsWith("image/"));
  const hasNonImage = items.some((item) => item.kind === "file" && !item.type.startsWith("image/"));
  return { files, paths, hasFiles, hasImage, hasNonImage };
}

/** 浏览器未提供路径时，从宿主读取系统文件列表。 */
export async function readClipboardFiles() {
  try {
    return await window.host?.utils?.readClipboardFiles?.() ?? { ok: true as const, paths: [] };
  } catch {
    return { ok: false as const, error: "read-failed" as const };
  }
}

function getHostUtils(): any {
  try {
    return (window as any)?.host?.utils;
  } catch {
    return undefined;
  }
}

async function tryHostCopy(text: string): Promise<boolean> {
  const utils = getHostUtils();
  if (!utils || typeof utils.copyText !== "function") return false;
  try {
    const result = await utils.copyText(text);
    if (result && typeof result === "object" && Object.prototype.hasOwnProperty.call(result, "ok")) {
      return !!result.ok;
    }
    return true;
  } catch {
    return false;
  }
}

async function tryBrowserCopy(text: string): Promise<boolean> {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  return false;
}

async function tryHostRead(): Promise<{ success: boolean; text: string }> {
  const utils = getHostUtils();
  if (!utils || typeof utils.readText !== "function") {
    return { success: false, text: "" };
  }
  try {
    const result = await utils.readText();
    if (result && typeof result === "object" && !!result.ok) {
      return { success: true, text: String(result.text ?? "") };
    }
  } catch {}
  return { success: false, text: "" };
}

async function tryBrowserRead(): Promise<{ success: boolean; text: string }> {
  try {
    if (navigator?.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      return { success: true, text: String(text ?? "") };
    }
  } catch {}
  return { success: false, text: "" };
}

export async function copyTextCrossPlatform(text: string, options?: CopyTextOptions): Promise<boolean> {
  const normalized = String(text ?? "");
  if (!normalized) return false;
  const preferBrowser = !!options?.preferBrowser;
  const steps = preferBrowser
    ? [() => tryBrowserCopy(normalized), () => tryHostCopy(normalized)]
    : [() => tryHostCopy(normalized), () => tryBrowserCopy(normalized)];
  for (let i = 0; i < steps.length; i++) {
    if (i > 0 && options?.disableFallback) break;
    const step = steps[i];
    try {
      if (await step()) return true;
    } catch {}
  }
  return false;
}

export async function readTextCrossPlatform(options?: ReadTextOptions): Promise<string> {
  const preferBrowser = options?.preferBrowser !== undefined ? !!options.preferBrowser : true;
  const steps = preferBrowser
    ? [() => tryBrowserRead(), () => tryHostRead()]
    : [() => tryHostRead(), () => tryBrowserRead()];
  for (let i = 0; i < steps.length; i++) {
    if (i > 0 && options?.disableFallback) break;
    const step = steps[i];
    try {
      const result = await step();
      if (result.success) {
        return result.text;
      }
    } catch {}
  }
  return "";
}
