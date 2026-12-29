// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { confirmProjectTrust, skipProjectTrust } from "./ai-control-trust-dialog";
import { messageDialogs, showNotice } from "./message-dialog";

/** 模拟每个终端各自的生命周期。 */
function request(label: string, batch?: string, total?: number) {
  const controller = new AbortController();
  const result = confirmProjectTrust({ label, batch, total, signal: controller.signal, t: key => key });
  return { controller, result };
}

afterEach(() => {
  while (messageDialogs.current()) messageDialogs.finish(messageDialogs.current()!, false);
  vi.useRealTimers();
});

it("单项立即询问，标签不能换行伪造项目，取消不记住选择", async () => {
  const { result } = request("引擎\n目录\u202e");
  const dialog = messageDialogs.current()!;
  expect(dialog.message).toContain("• 引擎\\u000a目录\\u202e");
  expect(dialog.confirmLabel).toBe("projects:aiControlTrustYes");
  expect(dialog.cancelLabel).toBe("projects:aiControlTrustNo");
  messageDialogs.finish(dialog, false, [0]);
  expect(await result).toEqual({ allowed: false, remember: false });
});

it("同批到齐后仅询问需要确认的项目，失效项不获授权", async () => {
  skipProjectTrust("batch", 4);
  const first = request("甲", "batch", 4);
  const second = request("乙", "batch", 4);
  expect(messageDialogs.current()).toBeUndefined();
  const third = request("丙", "batch", 4);
  const dialog = messageDialogs.current()!;
  expect(dialog.message).toContain("• 甲\n• 乙\n• 丙");
  second.controller.abort();
  expect(await second.result).toEqual({ allowed: false, remember: false });
  messageDialogs.finish(dialog, true, [0]);
  expect(await first.result).toEqual({ allowed: true, remember: true });
  expect(await third.result).toEqual({ allowed: true, remember: true });
  expect(messageDialogs.current()).toBeUndefined();
});

it("到期按当前名单询问，迟到的项目不能沿用之前的确认", async () => {
  vi.useFakeTimers();
  const first = request("甲", "late", 2);
  vi.advanceTimersByTime(2000);
  const dialog = messageDialogs.current()!;
  const second = request("乙", "late", 2);
  expect(dialog.message).not.toContain("乙");
  messageDialogs.finish(dialog, true);
  expect(await first.result).toEqual({ allowed: true, remember: false });
  vi.advanceTimersByTime(2000);
  expect(messageDialogs.current()?.message).toContain("乙");
  second.controller.abort();
  expect(await second.result).toEqual({ allowed: false, remember: false });
  expect(messageDialogs.current()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("整批失效时移除等待中的确认，不影响当前弹窗", async () => {
  showNotice("先处理");
  const first = request("甲", "queued", 2);
  const second = request("乙", "queued", 2);
  first.controller.abort();
  second.controller.abort();
  expect(await first.result).toEqual({ allowed: false, remember: false });
  expect(await second.result).toEqual({ allowed: false, remember: false });
  const notice = messageDialogs.current()!;
  expect(notice.message).toBe("先处理");
  messageDialogs.finish(notice, false);
  expect(messageDialogs.current()).toBeUndefined();
});
