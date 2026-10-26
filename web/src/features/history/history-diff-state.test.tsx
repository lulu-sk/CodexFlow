// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { HistoryDiffStateProvider, useHistoryDiffRevertedFiles } from "./history-diff-state";

vi.mock("@/lib/gemini-hash", () => ({ sha256Hex: async (text: string) => createHash("sha256").update(text).digest("hex") }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it("行卸载后恢复撤销标记，变化的差异与另一个会话互相隔离", async () => {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  /** 用真实状态钩子模拟撤销、虚拟行回收与差异替换。 */
  function Card({ identity }: { identity: string }) {
    const [files, setFiles, ready] = useHistoryDiffRevertedFiles(identity);
    return <button disabled={!ready} onClick={() => setFiles(new Set(["sample.txt"]))}>{files.size ? "重做" : "撤销"}</button>;
  }
  /** 保留会话提供器，只替换行与差异。 */
  async function render(identity: string | null, session = "one") {
    await act(async () => { root.render(<HistoryDiffStateProvider key={session}>{identity ? <Card identity={identity} /> : null}</HistoryDiffStateProvider>); });
  }
  try {
    await render("diff-a");
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toBe("重做");
    await render(null); await render("diff-a"); expect(host.textContent).toBe("重做");
    await render("diff-b"); expect(host.textContent).toBe("撤销");
    await render("diff-a"); expect(host.textContent).toBe("重做");
    await render("diff-a", "two"); expect(host.textContent).toBe("撤销");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("在途操作跨行替换保留锁，旧组件完成后新卡片立即收到撤销标记", async () => {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  let current!: ReturnType<typeof useHistoryDiffRevertedFiles>;
  /** 模拟正文刷新前后的两个卡片实例，共享同一份完整差异。 */
  function Card() {
    current = useHistoryDiffRevertedFiles("unchanged-diff");
    return <button disabled={!current[2] || current[3].busy}>{current[0].size ? "重做" : "撤销"}</button>;
  }
  /** 只替换卡片，不切换会话提供器。 */
  async function render(version: number | null) {
    await act(async () => root.render(<HistoryDiffStateProvider>{version !== null ? <Card key={version} /> : null}</HistoryDiffStateProvider>));
  }
  try {
    await render(1);
    const old = current;
    let release!: () => void;
    await act(async () => { release = old[3].acquire()!; });
    expect(release).toBeTypeOf("function");
    await render(null);
    await render(2);
    expect(host.querySelector("button")!.disabled).toBe(true);
    expect(current[3].acquire()).toBeNull();
    await act(async () => { old[1](new Set(["sample.txt"])); release(); });
    expect(host.textContent).toBe("重做");
    expect(host.querySelector("button")!.disabled).toBe(false);
  } finally { await act(async () => root.unmount()); host.remove(); }
});
