// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProviderSwitcher } from "@/components/topbar/provider-switcher";
import { AccountUsage } from "@/features/settings/account-usage";

vi.mock("react-i18next", () => ({ useTranslation: () => ({
  t: (key, data) => key === "step" ? data.current + "/" + data.total : key, i18n: { language: "zh" },
}) }));

it("缺失引擎预览显示真实安装步骤，取消可重启，失败后跳过已完成的依赖", async () => {
  const previous = location.href;
  history.replaceState(null, "", "?accounts&v1&missing=fail");
  const { previewHost, useAccountFixtures } = await import("../../../preview/accounts/panel.jsx");
  const host = { ...previewHost, utils: { openExternalConsole: vi.fn() } };
  useAccountFixtures(host);
  vi.stubGlobal("host", host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const box = document.createElement("div");
  const root = createRoot(box);
  const options = { gate: { current: null }, newAgent: vi.fn(), useEnvironment: vi.fn(), proxy: "system", openProxy: vi.fn() };
  const envs = { codex: { terminal: "pwsh" } };
  /** 只操作嵌入设置的真实安装按钮，避免误触顶栏。 */
  async function click(label) {
    const button = [...box.querySelectorAll("[data-cf-install] button")].find(item => item.textContent === label);
    expect(button, label).toBeDefined();
    await act(async () => button.click());
  }
  /** 按预览宿主的每次进度事件推进，不等待真实安装。 */
  async function advance(ticks) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ticks * 420); });
  }
  try {
    await act(async () => root.render(<>
      <ProviderSwitcher activeId="terminal" onChange={vi.fn()} providers={[]} install={options} providerEnvs={envs} />
      <AccountUsage initialProvider="codex" environments={envs} theme="dark" installGate={options.gate} openProxy={options.openProxy}
        recordEnabled={false} onRecordEnabledChange={vi.fn()} />
    </>));
    await click("start");
    expect(box.textContent).toContain("1/2");
    await click("common:cancel");
    await advance(1);
    expect((await host.providers.inspectInstall()).inventory.versions).toEqual({});
    await click("start");
    await advance(4);
    expect(box.querySelector('li [role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("95");
    expect(box.textContent).toContain("verifying");
    await advance(2);
    expect(box.textContent).toContain("2/2");
    expect(box.textContent).toContain("completed");
    await advance(2);
    expect(box.querySelector("[data-cf-install] [role=alert]")).not.toBeNull();
    await click("log");
    expect(box.textContent).toContain("preview.invalid");
    expect(box.textContent).not.toContain("settings:accounts.open");
    await click("retry");
    expect(box.textContent).toContain("2/2");
    await advance(5);
    expect(box.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("100");
    await advance(1);
    expect(box.querySelector("[data-cf-install]")).toBeNull();
    expect(box.textContent).toContain("settings:accounts.open");
    expect(options.newAgent).not.toHaveBeenCalled();
    expect(options.useEnvironment).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    history.replaceState(null, "", previous);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
