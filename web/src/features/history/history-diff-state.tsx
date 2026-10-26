// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { sha256Hex } from "@/lib/gemini-hash";

type DiffState = { files: Set<string>; busy: boolean };
const EMPTY_STATE: DiffState = { files: new Set(), busy: false };

/** 会话内共享撤销标记和操作锁，行替换不能释放尚未结束的文件操作。 */
class HistoryDiffStateStore {
  private values = new Map<string, DiffState>();
  private listeners = new Set<() => void>();
  /** 订阅状态变化，重新挂载的卡片也能接收旧操作的完成结果。 */
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  /** 未操作的差异共享空快照，避免为累计浏览的卡片保存空条目。 */
  read(key: string): DiffState { return this.values.get(key) || EMPTY_STATE; }
  /** 先保存外部状态再通知 React，组件已经卸载时也不会丢失操作结果。 */
  write(key: string, state: DiffState): void {
    if (state.busy || state.files.size) this.values.set(key, state); else this.values.delete(key);
    for (const listener of this.listeners) listener();
  }
}

const DiffStateContext = createContext<HistoryDiffStateStore | null>(null);

/** 只保存当前会话的撤销标记，正文与差异不随虚拟行的累计浏览而常驻。 */
export function HistoryDiffStateProvider({ children }: { children: React.ReactNode }) {
  const state = useRef(new HistoryDiffStateStore());
  return <DiffStateContext.Provider value={state.current}>{children}</DiffStateContext.Provider>;
}

/** 按完整差异与目录的摘要恢复撤销状态，行回收后仍可重做；差异改变时不串用状态。 */
export function useHistoryDiffRevertedFiles(identity: string): [Set<string>, Dispatch<SetStateAction<Set<string>>>, boolean, { busy: boolean; acquire: () => (() => void) | null }] {
  const context = useContext(DiffStateContext);
  const local = useMemo(() => new HistoryDiffStateStore(), [identity]);
  const store = context || local;
  const [ready, setReady] = useState({ identity: "", key: "" });
  const key = context ? (ready.identity === identity ? ready.key : "") : "local";
  const state = useSyncExternalStore(store.subscribe, () => store.read(key));
  const identityRef = useRef(identity);
  identityRef.current = identity;
  useEffect(() => {
    if (!context) return;
    let active = true;
    void sha256Hex(identity).then((key) => {
      if (!active) return;
      setReady({ identity, key });
    });
    return () => { active = false; };
  }, [identity, store, context]);
  /** 同步保存轻量标记；旧请求不能写入已经切换的差异。 */
  const update: Dispatch<SetStateAction<Set<string>>> = (next) => {
    if (!key || identityRef.current !== identity) return;
    const current = store.read(key);
    const result = typeof next === "function" ? next(current.files) : next;
    store.write(key, { ...current, files: new Set(result) });
  };
  /** 原子获取会话级操作锁，重复点击和重新挂载均不能启动第二次文件修改。 */
  const acquire = (): (() => void) | null => {
    if (!key || identityRef.current !== identity || store.read(key).busy) return null;
    store.write(key, { ...store.read(key), busy: true });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      store.write(key, { ...store.read(key), busy: false });
    };
  };
  return [state.files, update, !!key, { busy: state.busy, acquire }];
}
