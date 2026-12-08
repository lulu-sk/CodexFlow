// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startWorkingIndicatorMotion } from "./working-indicator-motion";

describe("运行提示动效", () => {
  const reducedMotion = Object.assign(new EventTarget(), { matches: false });
  let stopMotion: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    reducedMotion.matches = false;
    vi.stubGlobal("matchMedia", () => reducedMotion);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    document.body.innerHTML = `
      <span class="cf-project-live-badge-working"></span>
      <span class="cf-project-child-indicator-working"></span>
      <span class="cf-agent-working-ping"></span>
    `;
  });

  afterEach(() => {
    stopMotion?.();
    stopMotion = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("四种视觉变化共享一个每 250 毫秒触发的定时器", () => {
    const [badge, dot, ping] = Array.from(document.querySelectorAll("span"));
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    stopMotion = startWorkingIndicatorMotion();
    expect(vi.getTimerCount()).toBe(1);
    clock.mockReturnValue(249);
    vi.advanceTimersByTime(249);
    expect(badge.style.getPropertyValue("--cf-working-ring-angle")).toBe("0.00deg");

    clock.mockReturnValue(250);
    vi.advanceTimersByTime(1);
    expect(badge.style.getPropertyValue("--cf-working-ring-angle")).toBe("18.75deg");
    expect(badge.style.getPropertyValue("--cf-working-badge-filter")).not.toBe("saturate(1.000) brightness(1.000)");
    expect(Number(dot.style.getPropertyValue("--cf-working-dot-opacity"))).toBeGreaterThan(0.72);
    expect(Number(ping.style.getPropertyValue("--cf-working-ping-scale"))).toBeGreaterThan(1);
  });

  it("隐藏、减少动态效果和退出运行态时停止更新", () => {
    stopMotion = startWorkingIndicatorMotion();
    const hidden = vi.mocked(Object.getOwnPropertyDescriptor(document, "hidden")!.get!);
    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);

    reducedMotion.matches = true;
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(vi.getTimerCount()).toBe(0);

    reducedMotion.matches = false;
    reducedMotion.dispatchEvent(new Event("change"));
    expect(vi.getTimerCount()).toBe(1);

    stopMotion();
    stopMotion = undefined;
    document.dispatchEvent(new Event("visibilitychange"));
    reducedMotion.dispatchEvent(new Event("change"));
    expect(vi.getTimerCount()).toBe(0);
  });
});
