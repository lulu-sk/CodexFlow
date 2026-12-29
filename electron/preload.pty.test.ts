// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import fs from "node:fs";
import { webcrypto } from "node:crypto";
import vm from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const compiled = ts.transpileModule(fs.readFileSync("electron/preload.ts", "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

/** 在独立上下文执行生产预加载脚本，控制快照和实时片段的到达顺序。 */
function createBridge() {
  const invoke = vi.fn(async (_channel: string, _args?: unknown) => undefined);
  const ipc = Object.assign(new EventEmitter(), { invoke });
  let pty!: { onData: (id: string, receive: (data: string, snapshot?: boolean) => void, replay?: boolean) => () => void };
  vm.runInNewContext(compiled, {
    process: { env: {}, argv: [] }, module: { exports: {} }, exports: {}, crypto: webcrypto, performance, window: new EventTarget(),
    require: () => ({ ipcRenderer: ipc, contextBridge: { exposeInMainWorld: (_name: string, host: { pty: typeof pty }) => { pty = host.pty; } } }),
  });
  /** 只向发起本次订阅的视图回复，不向通知或已经关闭的视图广播历史。 */
  function reply(index: number, data: string, state?: string) {
    const request = invoke.mock.calls.filter(([channel]) => channel === "pty:attach")[index][1] as { ticket: string };
    ipc.emit("pty:snapshot:" + request.ticket, {}, data, state);
  }
  return { ipc, pty, reply, invoke };
}

describe("终端首屏与实时输出的交接", () => {
  it("慢绑定、取消并换绑都不丢首屏、不重复输出，也不重发通知", () => {
    const { ipc, pty, reply } = createBridge();
    const notify = vi.fn(), abandoned = vi.fn(), screen = vi.fn();
    pty.onData("shell", notify);
    const cancel = pty.onData("shell", abandoned, true);
    ipc.emit("pty:data", {}, { id: "shell", data: "提示符" });
    cancel();
    pty.onData("shell", screen, true);
    ipc.emit("pty:data", {}, { id: "shell", data: ">" });
    reply(0, "旧快照");
    reply(1, "提示符>");
    ipc.emit("pty:data", {}, { id: "shell", data: "第一段回显" });
    expect(screen.mock.calls).toEqual([["提示符>", true], ["第一段回显"]]);
    expect(notify.mock.calls.flat()).toEqual(["提示符", ">", "第一段回显"]);
    expect(abandoned).not.toHaveBeenCalled();
  });

  it("接手时只给终端恢复 Codex 状态，之后按实时顺序更新", () => {
    const { ipc, pty, reply } = createBridge();
    const screen = vi.fn(), notify = vi.fn();
    pty.onData("shell", notify);
    pty.onData("shell", screen, true);
    reply(0, "画面", "idle");
    expect(notify).not.toHaveBeenCalled();
    ipc.emit("pty:data", {}, { id: "shell", data: "更新", codexState: "blocked" });
    expect(screen.mock.calls).toEqual([["画面", true, "idle"], ["更新", false, "blocked"]]);
  });

  it("快照请求失败仍接收后续输出", async () => {
    const { ipc, pty, invoke } = createBridge();
    invoke.mockRejectedValueOnce(new Error("unavailable"));
    const screen = vi.fn();
    pty.onData("shell", screen, true);
    await vi.waitFor(() => {
      ipc.emit("pty:data", {}, { id: "shell", data: "实时" });
      expect(screen).toHaveBeenCalledWith("实时");
    });
  });
});
