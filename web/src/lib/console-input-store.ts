// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { SetStateAction } from "react";
import type { PathChip } from "@/components/ui/path-chips-input";

export type ConsoleInputSnapshot = {
  draftByTab: Record<string, string>;
  chipsByTab: Record<string, PathChip[]>;
};

/** 同步保存各标签输入，仅通知输入区和草稿持久化，不驱动整个应用渲染。 */
export function createConsoleInputStore(initial: ConsoleInputSnapshot) {
  let current = initial;
  const listeners = new Set<() => void>();

  /** 保留原有函数式更新语义，发送期间的新输入不会被旧快照覆盖。 */
  function update<K extends keyof ConsoleInputSnapshot>(key: K, action: SetStateAction<ConsoleInputSnapshot[K]>): void {
    const next = typeof action === "function" ? action(current[key]) : action;
    if (next === current[key]) return;
    current = { ...current, [key]: next };
    for (const listener of listeners) listener();
  }

  return {
    /** 事件处理时直接读取最新输入，不依赖父组件是否已经渲染。 */
    get current(): ConsoleInputSnapshot { return current; },
    /** 订阅输入变化；取消订阅时立即释放监听。 */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** 更新文字草稿。 */
    setDraftByTab(action: SetStateAction<ConsoleInputSnapshot["draftByTab"]>): void { update("draftByTab", action); },
    /** 更新图片和路径附件。 */
    setChipsByTab(action: SetStateAction<ConsoleInputSnapshot["chipsByTab"]>): void { update("chipsByTab", action); },
  };
}

export type ConsoleInputStore = ReturnType<typeof createConsoleInputStore>;
