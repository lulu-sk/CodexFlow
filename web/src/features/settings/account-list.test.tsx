// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CODEX_AUTH_CHANGED_EVENT } from "@/lib/codex-status";
import { messageDialogs } from "@/lib/message-dialog";
import type { CodexAccountInfo } from "@/types/host";
import { AccountList } from "./account-list";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const current = { authMode: "chatgpt", email: "user@example.test", accountId: "alpha", userId: null, plan: "plus" };
const backup = { ...current, id: "0123456789abcdef", accountId: "beta", status: "signed_in" };
const codex = {
  getAccountInfo: vi.fn(),
  getBackupUsage: vi.fn(),
  listAuthBackups: vi.fn(),
  applyAuthBackup: vi.fn(),
  deleteAuthBackup: vi.fn(),
};
const changed = vi.fn();
let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("host", { codex });
  codex.listAuthBackups.mockResolvedValue({ ok: true, items: [backup] });
  codex.getBackupUsage.mockResolvedValue({ ok: true, snapshot: { primary: { usedPercent: 28 } } });
  codex.applyAuthBackup.mockResolvedValue({ ok: true });
  codex.deleteAuthBackup.mockResolvedValue({ ok: true });
  window.addEventListener(CODEX_AUTH_CHANGED_EVENT, changed);
  box = document.createElement("div");
  root = createRoot(box);
});

afterEach(async () => {
  window.removeEventListener(CODEX_AUTH_CHANGED_EVENT, changed);
  if (messageDialogs.current()) await answer(false);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

/** 由父级提供账号，模拟同一设置面板收到身份变化。 */
function render(currentAccount: CodexAccountInfo | null = current, signedOut = false) {
  return act(async () => root.render(
    <AccountList id="codex" open currentAccount={currentAccount} signedOut={signedOut} onLogin={vi.fn()} onApplied={vi.fn()} />,
  ));
}

/** 按实际按钮文案键定位，避免依赖布局。 */
function button(action: string) {
  const key = "settings:codexAccount.switch." + action;
  return Array.from(box.querySelectorAll("button")).find(item => item.textContent === key || item.title.startsWith(key))!;
}

/** 对当前确认框作答。 */
function answer(accepted: boolean) {
  return act(async () => messageDialogs.finish(messageDialogs.current()!, accepted));
}

it("同一邮箱可选另一工作区，明确确认后才切换，刷新列表保留成功提示", async () => {
  await render();
  await act(async () => button("switch").click());
  const dialog = messageDialogs.current();
  expect(dialog?.message).toContain("user@example.test");
  expect(dialog?.message).toContain("beta");
  expect(dialog?.message).toContain("settings:codexAccount.switch.switchWarning");
  await answer(false);
  expect(codex.applyAuthBackup).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
  await act(async () => button("switch").click());
  await answer(true);
  await render(backup);
  expect(codex.applyAuthBackup.mock.calls).toEqual([[{ id: backup.id, expected: current }]]);
  expect(codex.getAccountInfo).not.toHaveBeenCalled();
  expect(codex.listAuthBackups).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(button("switch")).toBeUndefined();
  expect(codex.getBackupUsage.mock.calls).toEqual([[backup.id]]);
  expect(box.querySelector('[role="status"]')?.textContent).toContain("switchSuccess");
});

it("同一账号的多份备份只查最新有效副本，切到当前账号后不再显示切换按钮", async () => {
  const old = { ...backup, id: "abcdef123456", updatedAt: 1 };
  const latest = { ...backup, updatedAt: 2 };
  const removed = { ...backup, id: "abcdef123457", updatedAt: 3, status: "signed_out" };
  const recovery = { ...backup, id: "abcdef123458", updatedAt: 4, reason: "recovery" };
  codex.listAuthBackups.mockResolvedValue({ ok: true, items: [old, latest, removed, recovery] });
  await render();
  expect(box.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  expect(codex.getBackupUsage.mock.calls).toEqual([[latest.id]]);
  await act(async () => button("switch").click());
  await answer(true);
  expect(codex.applyAuthBackup).toHaveBeenCalledWith({ id: latest.id, expected: current });
  await render(backup);
  expect(box.querySelectorAll('[role="listitem"]')).toHaveLength(1);
  expect(button("switch")).toBeUndefined();
  expect(codex.getBackupUsage).toHaveBeenCalledOnce();
});

it("删除合并展示的一份备份后，保留另一份并重新读取它的额度", async () => {
  const old = { ...backup, id: "abcdef123456", updatedAt: 1 };
  codex.listAuthBackups.mockResolvedValueOnce({ ok: true, items: [{ ...backup, updatedAt: 2 }, old] })
    .mockResolvedValueOnce({ ok: true, items: [old] });
  await render();
  expect(codex.getBackupUsage.mock.calls).toEqual([[backup.id]]);
  await act(async () => button("delete").click());
  await answer(true);
  expect(codex.deleteAuthBackup.mock.calls).toEqual([[{ id: backup.id }]]);
  expect(codex.getBackupUsage.mock.calls).toEqual([[backup.id], [old.id]]);
  expect(box.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  await act(async () => button("switch").click());
  await answer(true);
  expect(codex.applyAuthBackup).toHaveBeenCalledWith({ id: old.id, expected: current });
});

it("同邮箱的两个工作区来回切换、备份倒序和退出恢复时都留在原位", async () => {
  const first = { ...backup, id: "fedcba9876543210", accountId: current.accountId };
  await render();
  const rows = Array.from(box.querySelectorAll('[role="listitem"]'));
  expect(rows.map(row => row.getAttribute("data-active"))).toEqual(["true", "false"]);
  codex.listAuthBackups.mockResolvedValue({ ok: true, items: [backup, first] });
  await render(backup);
  expect(box.querySelector('[data-active="true"]:nth-child(2)')).toBe(rows[1]);
  expect(rows[0].textContent).toContain("alpha");
  codex.listAuthBackups.mockResolvedValue({ ok: true, items: [first, backup] });
  await render(current);
  expect(box.querySelector('[data-active="true"]:first-child')).toBe(rows[0]);
  expect(rows[1].textContent).toContain("beta");
  await render(null, true);
  expect(box.querySelector('[data-active="true"]')).toBeNull();
  expect(box.querySelector('[role="listitem"]')).toBe(rows[0]);
  await render(backup);
  expect(box.querySelector('[data-active="true"]:nth-child(2)')).toBe(rows[1]);
});

it.each([
  { accountId: "alpha", email: " USER@example.test " },
  { status: "signed_out" },
  { email: " ", accountId: null },
])("当前、未登录或身份不明的备份只能删除 %j", async (overrides) => {
  codex.listAuthBackups.mockResolvedValueOnce({ ok: true, items: [{ ...backup, ...overrides }] });
  await render();
  expect(box.querySelector('button[aria-label^="settings:codexAccount.switch.switch"]:enabled')).toBeNull();
  await act(async () => button("delete").click());
  await answer(true);
  expect(codex.deleteAuthBackup.mock.calls).toEqual([[{ id: backup.id }]]);
  expect(box.textContent).toContain("deleteSuccess");
  expect(changed).not.toHaveBeenCalled();
});

it("等待确认时身份发生变化，放弃切换，密钥或未知身份也不能切换", async () => {
  await render();
  await act(async () => button("switch").click());
  await render({ ...current, accountId: "other" });
  await answer(true);
  expect(codex.applyAuthBackup).not.toHaveBeenCalled();
  expect(box.textContent).toContain("accountChanged");
  await render({ ...current, authMode: "apikey" });
  expect(button("switch").disabled).toBe(true);
  await render(null);
  expect(button("switch").disabled).toBe(true);
});

it("等待备份校验时不能抢先切换，确认过期后只允许重新登录", async () => {
  let resolve!: (value: unknown) => void;
  codex.getBackupUsage.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render();
  expect(button("switch").disabled).toBe(true);
  await act(async () => resolve({ ok: true, expired: true }));
  expect(button("switch")).toBeUndefined();
  expect(box.textContent).toContain("settings:accounts.reauth");
  expect(codex.applyAuthBackup).not.toHaveBeenCalled();
});

it("Grok 删除备份时提交用户确认的列表环境和当前账号", async () => {
  const accounts = vi.fn().mockResolvedValueOnce({
    ok: true, current: "a", runtimeId: "listed", items: [{ id: "b", email: "saved@example.test" }],
  }).mockResolvedValueOnce({ ok: true });
  vi.stubGlobal("host", { providers: { accounts } });
  await act(async () => root.render(
    <AccountList id="grok" open currentAccount={null} onLogin={vi.fn()} onApplied={vi.fn()} />,
  ));
  await act(async () => button("delete").click());
  expect(accounts).toHaveBeenCalledTimes(1);
  await answer(true);
  expect(accounts).toHaveBeenLastCalledWith({ providerId: "grok", action: "remove", id: "b", expected: "a", runtimeId: "listed" });
  expect(box.textContent).toContain("deleteSuccess");
});

it("验证失败后显示恢复结果，不发成功事件", async () => {
  codex.applyAuthBackup.mockResolvedValueOnce({ ok: false, error: "CODEX_SWITCH_RESTORED" });
  await render();
  await act(async () => button("switch").click());
  await answer(true);
  expect(box.querySelector('[role="alert"]')?.textContent).toContain("restored");
  expect(changed).not.toHaveBeenCalled();
});
