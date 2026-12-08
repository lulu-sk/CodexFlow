// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const WORKING_INDICATOR_INTERVAL_MS = 250;

/** 计算从暗到亮再回到初始亮度的一轮变化。 */
function pulse(elapsedMs: number, periodMs: number): number {
  return (1 - Math.cos((elapsedMs % periodMs) * 2 * Math.PI / periodMs)) / 2;
}

/** 使用一个定时器更新当前窗口的运行提示，避免装饰动效持续请求合成帧。 */
export function startWorkingIndicatorMotion(): () => void {
  const badges = document.getElementsByClassName("cf-project-live-badge-working") as HTMLCollectionOf<HTMLElement>;
  const dots = document.getElementsByClassName("cf-project-child-indicator-working") as HTMLCollectionOf<HTMLElement>;
  const pings = document.getElementsByClassName("cf-agent-working-ping") as HTMLCollectionOf<HTMLElement>;
  const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  let timer: number | undefined;

  /** 只更新运行提示自身的样式，避免触发 React 重新渲染。 */
  const update = (elapsedMs: number): void => {
    const breath = pulse(elapsedMs, 4800);
    const filter = `saturate(${(1 + 0.1 * breath).toFixed(3)}) brightness(${(1 + 0.04 * breath).toFixed(3)})`;
    const angle = `${(elapsedMs % 4800 * 360 / 4800).toFixed(2)}deg`;
    const dotOpacity = (0.72 + 0.28 * pulse(elapsedMs, 1800)).toFixed(3);
    const pingPhase = 1 - (1 - Math.min(elapsedMs % 1000 / 750, 1)) ** 3;
    for (const badge of badges) {
      badge.style.setProperty("--cf-working-badge-filter", filter);
      badge.style.setProperty("--cf-working-ring-angle", angle);
    }
    for (const dot of dots) {
      dot.style.setProperty("--cf-working-dot-opacity", dotOpacity);
    }
    for (const ping of pings) {
      ping.style.setProperty("--cf-working-ping-scale", (1 + pingPhase).toFixed(3));
      ping.style.setProperty("--cf-working-ping-opacity", (0.75 * (1 - pingPhase)).toFixed(3));
    }
  };

  /** 页面不可见或用户开启减少动态效果时，暂停样式更新。 */
  const syncTimer = (): void => {
    window.clearInterval(timer);
    timer = undefined;
    if (document.hidden || reducedMotion?.matches) return;
    const startedAt = performance.now();
    update(0);
    timer = window.setInterval(() => update(performance.now() - startedAt), WORKING_INDICATOR_INTERVAL_MS);
  };

  document.addEventListener("visibilitychange", syncTimer);
  reducedMotion?.addEventListener("change", syncTimer);
  syncTimer();
  /** 当前窗口没有运行中会话时，释放定时器和监听。 */
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", syncTimer);
    reducedMotion?.removeEventListener("change", syncTimer);
  };
}
