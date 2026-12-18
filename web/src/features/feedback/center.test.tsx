// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FeedbackCenter } from "./center";

vi.mock("i18next", () => ({ t: (key: string) => key }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("反馈只保存首行前 40 个字符，旧回执可打开，移除仅更新本机列表", async () => {
  const key = "cf-feedback-receipts";
  const old = { id: 7, category: "idea", at: 1 };
  localStorage.setItem(key, JSON.stringify([old]));
  const issue = vi.fn().mockResolvedValue(undefined);
  const submit = vi.fn().mockResolvedValue(8);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { capture: { issue, submit, info: async () => ({ enabled: true }) } });
  const host = document.createElement("div");
  const root = createRoot(host);
  /** 点击实际按钮，区分打开和移除两个操作。 */
  async function click(label: string) {
    const button = Array.from(host.querySelectorAll("button")).find(b => (b.ariaLabel || b.textContent)?.includes(label));
    await act(async () => button!.click());
  }
  try {
    await act(async () => root.render(<FeedbackCenter capture={null} setCapture={vi.fn()} onClose={vi.fn()} retake={vi.fn()}
      editShot={vi.fn()} onImage={vi.fn()} loading={false} error="" visible={false} />));
    host.querySelector("dialog")!.close = vi.fn();
    const editor = host.querySelector("textarea")!;
    const title = "文".repeat(39) + "🙂";
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "  " + title + "尾部\n第二行");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("capture:submit");
    expect(JSON.parse(localStorage.getItem(key)!)[0].title).toBe(title);
    await click("capture:again");
    await click("capture:mine");
    expect(host.textContent).toContain(title);
    await click("capture:removeReceipt #8");
    expect(issue).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual([old]);
    await click("#7");
    expect(issue).toHaveBeenCalledWith(7);
    await click("capture:removeReceipt #7");
    expect(host.textContent).not.toContain("capture:mine");
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    act(() => root.unmount());
    localStorage.removeItem(key);
    vi.unstubAllGlobals();
  }
});
