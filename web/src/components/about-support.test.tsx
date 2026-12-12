// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import AboutSupport from "./about-support";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));
vi.mock("@/lib/about", () => ({
  LOCAL_DEFAULT_ABOUT: { aboutHtml: "", donate: [], announces: [] },
  checkForUpdate: vi.fn(),
  fetchRemoteAbout: vi.fn().mockResolvedValue({
    from: "network",
    data: {
      aboutHtml: "",
      announces: [],
      donate: [{ name: "微信", image: "data:image/png;base64,AA==" }, { name: "PayPal.me", url: "https://example.com/pay" }],
    },
  }),
}));

it("带链接的捐赠渠道先确认再跳转，二维码渠道直接展示图片", async () => {
  const openExternalUrl = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { app: { getVersion: async () => "1.2.3", getPaths: async () => ({}) }, utils: { openExternalUrl } });
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<AboutSupport open onOpenChange={vi.fn()} />));
  /** 点击最上层弹窗里文字完全一致的按钮。 */
  const click = (text: string) => act(async () => {
    const button = Array.from(document.querySelectorAll("button")).reverse().find((item) => item.textContent?.trim() === text);
    expect(button).toBeDefined();
    button?.click();
  });
  expect(document.body.textContent).toContain("v1.2.3");

  await click("PayPal.me");
  expect(document.body.textContent).toContain("donate.dialogOpenLinkHint");
  expect(openExternalUrl).not.toHaveBeenCalled();
  await click("donate.dialogOpenLink");
  expect(openExternalUrl).toHaveBeenCalledWith("https://example.com/pay");
  expect(document.body.textContent).not.toContain("donate.dialogOpenLinkHint");

  await click("微信");
  expect(document.querySelector('img[alt="donate.dialogImageAlt"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain("donate.dialogOpenLinkHint");
  await act(async () => root.unmount());
});
