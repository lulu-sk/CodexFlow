// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { PromptEditor, type DraftRequest } from "./promptEditor";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

it.each(["throw", "exit", "moved"])("助手就绪前失败 %s，只给仍归属本终端的请求授权粘贴", async scenario => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() });
  spawn.mockImplementationOnce(() => {
    if (scenario === "throw") throw new Error("denied");
    return child;
  });
  const editor = new PromptEditor("gemini", "helper", "pipe", "tmp", "home");
  let valid = true;
  const started = editor.request({ op: "write", text: "新消息" }, 1, 2, () => valid);
  valid = scenario !== "moved";
  child.emit("close");
  const result = await started;
  expect(result.ok).toBe(false);
  expect(!!result.pasteOnly).toBe(valid);
  expect(await editor.request({ op: "capability" }, 1, 2, () => true)).toMatchObject({ ok: true, pasteOnly: true });
  expect(child.stdin.readableLength).toBe(0);
});

it.each(["timeout", "cancel"])("助手无人领取后 %s，退出前阻止输入，退出后只允许粘贴", async scenario => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn() });
  spawn.mockReturnValueOnce(child);
  const editor = new PromptEditor("claude", "helper", "pipe", "tmp", "home");
  const request = (req: DraftRequest) => editor.request(req, 1, 2, () => true);
  const started = request({ op: "write", text: "旧文" });
  child.stdout.write("ready\n");
  const token = (await started).token!;
  const result = request({ op: "result", token });
  if (scenario === "cancel") {
    await request({ op: "cancel", token });
    expect((await request({ op: "capability" })).ok).toBe(false);
  }
  child.emit("close");
  expect(await result).toEqual({ ok: false, error: "editor-timeout" });
  expect(await request({ op: "capability" })).toMatchObject({ ok: true, pasteOnly: true });
  expect((await request({ op: "write", text: "新文" })).ok).toBe(false);
  expect(child.stdin.readableLength).toBe(0);
});
