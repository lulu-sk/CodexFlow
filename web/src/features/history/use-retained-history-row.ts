// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { useEffect, type RefObject } from "react";

/** 查看器或文件操作持有原行，防止虚拟窗口卸载后丢失弹窗、焦点或操作状态。 */
export function useRetainedHistoryRow(node: HTMLElement | RefObject<HTMLElement | null> | null, retained: boolean): void {
  useEffect(() => {
    const element = node && "current" in node ? node.current : node;
    if (!retained || !element) return;
    element.dispatchEvent(new CustomEvent("codexflow:history-row-retain", { bubbles: true, detail: { retain: true } }));
    return () => { element.dispatchEvent(new CustomEvent("codexflow:history-row-retain", { bubbles: true, detail: { retain: false } })); };
  }, [node, retained]);
}
