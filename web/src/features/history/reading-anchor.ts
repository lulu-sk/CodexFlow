// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

export type HistoryReadingAnchor = { messageKey: string; offset: number; progress: number };
const STORAGE_KEY = "codexflow.historyReadingAnchors.v1";

/** 读取稳定消息和像素偏移，旧版本只有百分比时由调用者兼容恢复。 */
export function readHistoryReadingAnchor(viewKey: string, sessionId: string): HistoryReadingAnchor | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}")[JSON.stringify([viewKey, sessionId])];
    return value && typeof value.messageKey === "string" && Number.isFinite(value.offset) && Number.isFinite(value.progress) ? value : null;
  } catch { return null; }
}

/** 持久化实际可见消息，最多保留八十处，不保存正文或图片。 */
export function saveHistoryReadingAnchor(viewKey: string, sessionId: string, viewport: HTMLElement, progress: number): void {
  const rect = viewport.getBoundingClientRect();
  const row = Array.from(viewport.querySelectorAll<HTMLElement>("[data-history-message-key]")).find((element) => element.getBoundingClientRect().bottom > rect.top);
  if (!row?.dataset.historyMessageKey) return;
  try {
    const values = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    const key = JSON.stringify([viewKey, sessionId]);
    delete values[key];
    values[key] = { messageKey: row.dataset.historyMessageKey, offset: row.getBoundingClientRect().top - rect.top, progress };
    const keys = Object.keys(values);
    for (const oldKey of keys.slice(0, Math.max(0, keys.length - 80))) delete values[oldKey];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(values));
  } catch {}
}
