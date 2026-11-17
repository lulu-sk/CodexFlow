// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

/** 点击输入区域但页面未获得键盘焦点时，请宿主修复当前窗口的页面焦点。 */
export function installInputFocusRecovery(): () => void {
  let pending = false;
  let timer: number | undefined;
  /** 保留鼠标默认的定位和选区行为，仅修复页面与原生窗口的焦点脱节。 */
  function onMouseDown(event: MouseEvent): void {
    if (event.button !== 0 || document.hidden || document.hasFocus() || pending) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.closest('input, textarea, select, [contenteditable], [role="textbox"], .xterm')) return;
    const recover = window.host?.app?.recoverInputFocus;
    if (!recover) return;
    pending = true;
    // 等默认点击完成；正常获得焦点时不重置原生页面，避免打断刚开始的中文输入。
    timer = window.setTimeout(async () => {
      timer = undefined;
      try {
        if (!document.hidden && !document.hasFocus()) await recover();
      } catch {} finally { pending = false; }
    }, 0);
  }
  window.addEventListener("mousedown", onMouseDown, true);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("mousedown", onMouseDown, true);
  };
}
