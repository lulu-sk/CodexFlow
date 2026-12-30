// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { randomUUID } from "node:crypto";
import { ClipboardItem, type Clipboard } from "electron";
import { hasVirtualClipboardFiles } from "./clipboardFiles";
import { withProbeTimeout } from "./probeTimeout.js";

type ClipboardPort = Pick<Clipboard, "read" | "has" | "readText" | "write" | "writeText" | "clear">;
type PasteResult = { ok: boolean; token?: string; error?: string };
const RESTORABLE_FORMATS = new Set(["text/plain", "text/html", "text/rtf", "image/png", "image/jpeg", "image/bmp", "text/x-moz-url", "electron application/bookmark"]);
const PASTE_LEASE_TIMEOUT_MS = 10_000;
const CLIPBOARD_READ_TIMEOUT_MS = 2000;

/** 读取端对象不能直接写回。先取全受支持的内容，再允许借用剪贴板。 */
export async function snapshotClipboard(clipboard: Pick<Clipboard, "read" | "has" | "readText">): Promise<ClipboardItem[] | null> {
  if (process.platform === "win32" && await hasVirtualClipboardFiles(clipboard)) return null;
  const before = await clipboard.readText();
  const items = await clipboard.read();
  const snapshot: ClipboardItem[] = [];
  for (const item of items) {
    const data: Record<string, Blob | Electron.ClipboardBookmark> = {};
    for (const type of item.types) {
      if (!RESTORABLE_FORMATS.has(type)) return null;
      data[type] = await item.getType(type);
    }
    if (item.types.length) snapshot.push(new ClipboardItem(data));
  }
  // 原应用可能延迟提供富文本和图片，期间用户复制了其他文本就不能继续借用。
  return await clipboard.readText() === before ? snapshot : null;
}

/** 为终端原生粘贴临时借用剪贴板，并保护原内容和期间发生的用户复制。 */
export class TerminalClipboardPasteManager {
  private lease: { id: string; token: string; text: string; snapshot: ClipboardItem[]; timer: ReturnType<typeof setTimeout> } | null = null;
  private pending?: { id: string; result: Promise<PasteResult> };
  private readonly waiting = new Map<string, (ready: boolean) => void>();

  /** 注入剪贴板接口，使租借和恢复逻辑可独立验证。 */
  constructor(private readonly clipboard: ClipboardPort, private readonly live: (id: string) => boolean = () => true) {}

  /** 从首次异步读取到写入结束都独占剪贴板，禁止两个终端同时借用。 */
  async begin(id: string, text: string): Promise<PasteResult> {
    if (!id || !text || text.length > 4_000_000) return { ok: false, error: "invalid-paste" };
    if (this.pending || this.lease) {
      if (this.lease?.id === id || this.pending?.id === id || this.waiting.has(id)) return { ok: false, error: "clipboard-busy" };
      // 仅排队借用剪贴板，避免多个窗口重复传输长文本。
      return new Promise<PasteResult>(resolve => {
        /** 到期或退出时移除等待项，不再尝试写入。 */
        const next = (ready: boolean) => {
          clearTimeout(timer);
          this.waiting.delete(id);
          resolve(ready ? this.begin(id, text) : { ok: false, error: "clipboard-busy" });
        };
        const timer = setTimeout(next, 5000, false);
        this.waiting.set(id, next);
      });
    }
    return this.run(id, async () => {
      if (!this.live(id)) return { ok: false, error: "invalid-terminal" };
      // 读取外部应用提供的内容可能永不回调。超时后即使快照完成也不再写入。
      const snapshot = await withProbeTimeout(snapshotClipboard(this.clipboard), CLIPBOARD_READ_TIMEOUT_MS).catch(() => null);
      if (!snapshot) return { ok: false, error: "clipboard-format-unavailable" };
      if (!this.live(id)) return { ok: false, error: "invalid-terminal" };
      const token = randomUUID();
      await this.clipboard.writeText(text);
      const timer = setTimeout(() => void this.finish(id, token), PASTE_LEASE_TIMEOUT_MS);
      timer.unref?.();
      this.lease = { id, token, text, snapshot, timer };
      return { ok: true, token };
    });
  }

  /** 仅恢复当前租借，用户新复制的内容优先。 */
  async finish(id: string, token: string): Promise<PasteResult> {
    const lease = this.lease;
    if (!lease || lease.id !== id || lease.token !== token) return { ok: false, error: "paste-expired" };
    this.lease = null;
    clearTimeout(lease.timer);
    return this.run(id, async () => {
      if (await withProbeTimeout(this.clipboard.readText(), CLIPBOARD_READ_TIMEOUT_MS) !== lease.text)
        return { ok: false, error: "clipboard-changed" };
      if (lease.snapshot.length) await this.clipboard.write(lease.snapshot);
      else await this.clipboard.clear();
      return { ok: true };
    });
  }

  /** 保存正在执行的读写，退出时等它完成再决定是否需要恢复。 */
  private run(id: string, operation: () => Promise<PasteResult>): Promise<PasteResult> {
    const result = operation().catch(error => ({ ok: false, error: String(error) })).finally(() => {
      this.pending = undefined;
      if (!this.lease) this.waiting.values().next().value?.(true);
    });
    this.pending = { id, result };
    return result;
  }

  /** 只有存在待恢复内容时才推迟应用退出。 */
  dispose(): Promise<unknown> | undefined {
    for (const next of this.waiting.values()) next(false);
    if (this.pending) return this.pending.result.then(() => this.dispose());
    if (this.lease) return this.finish(this.lease.id, this.lease.token);
  }
}
