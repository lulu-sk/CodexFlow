// SPDX-License-Identifier: Apache-2.0

/** 弹窗自动选中的按钮先不画焦点框（样式见 index.css），按 Tab 键后恢复，键盘用户仍能看清位置。 */
export function installQuietFocus(): () => void {
  /** 焦点可能还在弹窗外，所以在窗口层监听。 */
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Tab") return;
    document.querySelectorAll("[data-cf-focus-quiet]").forEach((element) => element.removeAttribute("data-cf-focus-quiet"));
  }
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
