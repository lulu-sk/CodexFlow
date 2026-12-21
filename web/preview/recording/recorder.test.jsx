// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RecordingDemo } from "./recorder";

it("切换方案保留音源和录制状态，暂停后可直接进入模拟剪辑", () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const app = document.createElement("div"), host = document.createElement("div");
  app.id = "root";
  document.body.append(app, host);
  const root = createRoot(host);
  /** 从可见标签或无障碍名称找到按钮。 */
  function click(name) {
    const button = [...host.querySelectorAll("button")].find(el => (el.ariaLabel || el.textContent.trim()) === name);
    act(() => button.click());
  }
  try {
    act(() => root.render(<RecordingDemo initial="A" />));
    click("麦克风");
    click("B 侧边面板");
    expect(host.querySelectorAll('[role="switch"]')[1].checked).toBe(true);
    click("开始录制");
    click("A 快捷浮条");
    click("暂停");
    expect(host.textContent).toContain("已暂停");
    click("停止并保存");
    act(() => vi.advanceTimersByTime(500));
    click("预览与剪辑");
    expect(host.textContent).toContain("裁剪片段");
    expect(host.textContent).toContain("未写入文件");
  } finally {
    act(() => root.unmount());
    app.remove(); host.remove();
    vi.useRealTimers(); vi.unstubAllGlobals();
  }
});
