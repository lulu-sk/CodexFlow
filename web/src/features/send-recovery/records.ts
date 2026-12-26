// SPDX-License-Identifier: Apache-2.0
import { useSyncExternalStore } from "react";
import { addSavedInput, createSavedInput, normalizeSavedInputs, SAVED_INPUTS_KEY, type SavedInput } from "@/lib/renderer-draft-recovery";
import type { DraftAction } from "@/components/prompt-actions";

export const defaults = { enabled: true, count: 10, days: 3 };
export type Limits = typeof defaults;
const key = (import.meta as any).env?.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).get("recovery") === "1"
  ? "codexflow.preview.recent.v1" : "codexflow.recent.v1";
export let records = { limits: defaults, items: [] as SavedInput[], ready: false };
const listeners = new Set<() => void>();

/** 手动暂存沿用应用存储，最近发送独立计算，只保留同时满足两项限制的记录。 */
export function kept(items: SavedInput[], limits: Limits, now = Date.now()) {
  return items.filter(item => item.savedAt > now - limits.days * 86400000)
    .sort((a, b) => b.savedAt - a.savedAt).slice(0, limits.count);
}

/** 设置输入和磁盘数据采用同一范围，损坏的设置不能触发清理。 */
export function validLimits(limits: Limits) {
  return typeof limits?.enabled === "boolean" && [limits.count, limits.days].every(n => Number.isInteger(n) && n >= 1 && n <= 999);
}

let cached: string | null = null;
/** 只在存储内容变化时解析，更新前先读取其他窗口的改动。 */
function read() {
  const raw = localStorage.getItem(key);
  if (records.ready && raw === cached) return records;
  const value = raw === null ? { items: [], limits: defaults } : JSON.parse(raw.replace(/^\uFEFF/, ""));
  const items = normalizeSavedInputs(value.items);
  if (!validLimits(value.limits) || items.length !== value.items.length || items.some(item => !Number.isFinite(item.savedAt) || item.savedAt <= 0))
    throw new Error("最近发送记录无效");
  cached = raw;
  records = { items, limits: value.limits, ready: true };
  return records;
}

/** 写入成功才刷新当前窗口，不覆盖其他窗口刚刚增删的记录。 */
export function save(items: SavedInput[], limits = records.limits) {
  if (!validLimits(limits) || localStorage.getItem(key) !== cached) throw new Error("请重新核对最近发送记录");
  const next = { items: kept(items, limits), limits };
  const raw = JSON.stringify(next);
  localStorage.setItem(key, raw);
  cached = raw;
  records = { ...next, ready: true };
  listeners.forEach(refresh => refresh());
}

/** 只在提交成功后记录原始输入，关闭记录时仍支持本次送达不明的找回。 */
export function recordSent(item: SavedInput) {
  const { items, limits } = read();
  if (limits.enabled) save([item, ...items], limits);
  return limits.enabled;
}

/** 打开、跨窗口更新及到期时刷新，存储不可用不影响打开应用。 */
export function expire() {
  const before = records;
  try {
    const { items, limits } = read();
    const next = kept(items, limits);
    if (next.length !== items.length) return save(next);
  } catch { /* 保留上次可读内容，避免用空列表覆盖损坏的数据。 */ }
  if (before !== records) listeners.forEach(refresh => refresh());
}

/** 同一窗口存入时也通知应用重新读取手动暂存。 */
export function storeCopy(item: SavedInput) {
  addSavedInput(createSavedInput(item));
  window.dispatchEvent(new StorageEvent("storage", { key: SAVED_INPUTS_KEY }));
}

/** 取回及撤销只移动当前记录，不允许撤销挤掉其他消息。 */
export function take(item: SavedInput, recorded = true): DraftAction {
  return { type: "take", item, transfer(restore) {
    if (!recorded) return;
    read();
    const others = records.items.filter(row => row.id !== item.id);
    if (restore) {
      const restored = [item, ...others];
      if (kept(restored, records.limits).length !== restored.length) throw new Error("记录已过期或列表已满");
      save(restored);
    } else {
      if (others.length === records.items.length) throw new Error("记录已移除");
      save(others);
    }
  } };
}

let interval: number;
/** 跨窗口同步及到期检查由所有面板共用。 */
function subscribe(refresh: () => void) {
  listeners.add(refresh);
  if (listeners.size === 1) {
    expire();
    window.addEventListener("storage", onStorage);
    interval = window.setInterval(expire, 60000);
  }
  return () => {
    listeners.delete(refresh);
    if (!listeners.size) {
      window.removeEventListener("storage", onStorage);
      window.clearInterval(interval);
    }
  };
}

/** 其他窗口修改记录或清空存储时重新读取。 */
function onStorage(event: StorageEvent) {
  if (event.key === key || event.key === null) expire();
}

/** 读取最新记录和限制。 */
export function useRecords() {
  return useSyncExternalStore(subscribe, () => records);
}
