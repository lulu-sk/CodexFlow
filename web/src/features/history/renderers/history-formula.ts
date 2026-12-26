// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import katex from "katex";
import "katex/dist/katex.min.css";

/** 公式和字体一起按需加载，直接写入独立的预览节点。 */
export function renderFormula(target: HTMLElement, expression: string, displayMode: boolean): void {
  katex.render(expression, target, { displayMode, trust: false, throwOnError: true, maxExpand: 500, maxSize: 12 });
}
