// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useSyncExternalStore, type ReactNode } from "react";
import type { ConsoleInputSnapshot, ConsoleInputStore } from "@/lib/console-input-store";

/** 只订阅当前标签的文字和附件，让打字不再刷新项目、历史及其他标签。 */
export function ConsoleTabInput({ store, tabId, children }: {
  store: ConsoleInputStore;
  tabId: string;
  children: (snapshot: ConsoleInputSnapshot) => ReactNode;
}) {
  useSyncExternalStore(store.subscribe, () => store.current.draftByTab[tabId]);
  useSyncExternalStore(store.subscribe, () => store.current.chipsByTab[tabId]);
  return children(store.current);
}
