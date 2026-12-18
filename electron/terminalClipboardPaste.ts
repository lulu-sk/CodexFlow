// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { randomUUID } from "node:crypto";
import { ClipboardItem, type Clipboard } from "electron";
import { hasVirtualClipboardFiles } from "./clipboardFiles";

type ClipboardPort = Pick<Clipboard, "read" | "has" | "readText" | "write" | "writeText" | "clear">;
type PasteResult = { ok: boolean; token?: string; error?: string };
const RESTORABLE_FORMATS = new Set(["text/plain", "text/html", "text/rtf", "image/png", "image/jpeg", "image/bmp", "text/x-moz-url", "electron application/bookmark"]);
const PASTE_LEASE_TIMEOUT_MS = 10_000;

/** 读取端对象不能直接写回。先取全受支持的内容，再允许借用剪贴板。 */
export async function snapshotClipboard(clipboard: Pick<Clipboard, "read" | "has">): Promise<ClipboardItem[] | null> {
  if (process.platform === "win32" && await hasVirtualClipboardFiles(clipboard)) return null;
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
  return snapshot;
}

/** 为终端原生粘贴临时借用剪贴板，并保护原内容和期间发生的用户复制。 */
export class TerminalClipboardPasteManager {
  private lease: { id: string; token: string; text: string; snapshot: ClipboardItem[]; timer: ReturnType<typeof setTimeout> } | null = null;
  private pending?: Promise<PasteResult>;

  /** 注入剪贴板接口，使租借和恢复逻辑可独立验证。 */
  constructor(private readonly clipboard: ClipboardPort) {}

  /** 从首次异步读取到写入结束都独占剪贴板，禁止两个终端同时借用。 */
  async begin(id: string, text: string): Promise<PasteResult> {
    if (this.pending || this.lease) return { ok: false, error: "clipboard-busy" };
    if (!id || !text || text.length > 4_000_000) return { ok: false, error: "invalid-paste" };
    return this.run(async () => {
      const snapshot = await snapshotClipboard(this.clipboard);
      if (!snapshot) return { ok: false, error: "clipboard-format-unavailable" };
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
    return this.run(async () => {
      if (await this.clipboard.readText() !== lease.text) return { ok: false, error: "clipboard-changed" };
      if (lease.snapshot.length) await this.clipboard.write(lease.snapshot);
      else await this.clipboard.clear();
      return { ok: true };
    });
  }

  /** 保存正在执行的读写，退出时等它完成再决定是否需要恢复。 */
  private run(operation: () => Promise<PasteResult>): Promise<PasteResult> {
    this.pending = operation().catch(error => ({ ok: false, error: String(error) })).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  /** 只有存在待恢复内容时才推迟应用退出。 */
  dispose(): Promise<unknown> | undefined {
    if (this.pending) return this.pending.then(() => this.dispose());
    if (this.lease) return this.finish(this.lease.id, this.lease.token);
  }
}
