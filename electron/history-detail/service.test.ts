// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DETAIL_INDEX_BYTES, DETAIL_LARGE_INDEX_BYTES } from "./contracts";
import { HistoryDetailService, HistoryProcess, readHistoryDetailPreview } from "./service";
import { cacheHash, readCacheValue } from "./cache-layout";

const runtime = vi.hoisted(() => ({
  directory: "", fork: vi.fn(), protocolHandle: vi.fn(),
  webRequest: { onBeforeSendHeaders: vi.fn(), onErrorOccurred: vi.fn(), onCompleted: vi.fn() },
}));
vi.mock("electron", () => ({
  app: { getPath: () => runtime.directory, getAppPath: () => runtime.directory },
  utilityProcess: { fork: runtime.fork }, protocol: { handle: runtime.protocolHandle }, dialog: {},
  session: { defaultSession: { webRequest: runtime.webRequest } },
}));
vi.mock("./clipboard", () => ({ copyHistoryFile: vi.fn() }));
vi.mock("../images", () => ({ normalizeImageSourceToFilePath: (value: string) => value }));

/** 让各用途进程独立确认请求，以断言真正的释放时刻。 */
class FakeChild extends EventEmitter {
  messages: any[] = [];
  kill = vi.fn();
  /** 记录发往后台的动作。 */
  postMessage(message: any): void { this.messages.push(message); }
  /** 用指定请求号确认完成。 */
  reply(message: any, value: any = true): void { this.emit("message", { id: message.id, ok: true, value }); }
}

let children: Map<string, FakeChild>;
const services: Array<{ stop: () => unknown }> = [];
beforeEach(async () => {
  runtime.directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-process-"));
  children = new Map();
  runtime.fork.mockImplementation((_entry, _args, { serviceName }) => { const child = new FakeChild(); children.set(serviceName, child); return child; });
  vi.spyOn(fs, "statfs").mockResolvedValue({ bsize: 4096, bavail: 1024 * 1024 } as Awaited<ReturnType<typeof fs.statfs>>);
});
afterEach(async () => {
  for (const service of services.splice(0)) service.stop();
  for (const child of children.values()) child.emit("exit");
  vi.useRealTimers(); vi.restoreAllMocks();
  await fs.rm(runtime.directory, { recursive: true, force: true });
});

/** 等待指定进程收到的第几次动作。 */
async function request(name: string, command: string, nth = 0) {
  return vi.waitFor(() => {
    const child = children.get(name)!;
    const message = child?.messages.filter((entry) => entry.command === command)[nth];
    expect(message).toBeDefined();
    return { child, message };
  });
}

it("两种格式的近期预览只返回有限的用户和助理文字", async () => {
  const source = path.join(runtime.directory, "preview.jsonl");
  await fs.writeFile(source, JSON.stringify({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "codex" }] } }));
  expect((await readHistoryDetailPreview(source))[0].message.content).toEqual([{ type: "input_text", text: "codex" }]);
  await fs.writeFile(source, [
    { type: "user", message: { role: "user", content: "问题" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "长".repeat(30000) }, { type: "thinking", thinking: "hidden" }] } },
    { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", origin: { kind: "human" }, prompt: [{ type: "text", text: "补充" }] } },
    { type: "api-request-blob", message: { role: "user", content: "补充" } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n{unfinished");
  const recent = await readHistoryDetailPreview(source, "claude");
  expect(recent).toHaveLength(2);
  expect(recent[0].message.content).toEqual([{ type: "output_text", text: "长".repeat(23998) }]);
  expect(recent[1].message).toEqual({ role: "user", content: [{ type: "input_text", text: "补充" }] });
  await fs.writeFile(source, [
    { type: "user", uuid: "cmd", promptId: "turn", origin: { kind: "human" }, message: { role: "user", content: "<command-message>sample</command-message>\n<command-name>/sample</command-name>\n<command-args>参数</command-args>" } },
    { type: "user", parentUuid: "cmd", promptId: "turn", isMeta: true, turnCompanion: true, rowSource: "local", message: { role: "user", content: [{ type: "text", text: "技能说明" }] } },
    { type: "user", origin: { kind: "plugin" }, message: { role: "user", content: "<command-message>sample</command-message>\n<command-name>/sample</command-name>\n<command-args>插件首行\n插件末行</command-args>" } },
    { type: "assistant", message: { role: "assistant", content: "完成" } },
  ].map((row) => JSON.stringify(row)).join("\n"));
  expect((await readHistoryDetailPreview(source, "claude")).map((view) => view.message.content[0].text)).toEqual(["/sample 参数", "完成"]);
});

it("近期预览按提交轮次标记输入，不沿用已完成或已中断的编号", async () => {
  const source = path.join(runtime.directory, "turns.jsonl");
  const input = { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "问题" }] } };
  await fs.writeFile(source, [
    { type: "event_msg", payload: { type: "task_started", turn_id: "first" } }, input,
    { type: "event_msg", payload: { type: "task_complete" } }, input,
    { type: "turn_context", payload: { turn_id: "second" } }, input,
  ].map((row) => JSON.stringify(row)).join("\n"));
  expect((await readHistoryDetailPreview(source)).map((view) => view.message.turnId)).toEqual(["first", undefined, "second"]);
  const answer = { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text: "本轮回复" }] } };
  await fs.appendFile(source, "\n" + JSON.stringify(answer));
  expect((await readHistoryDetailPreview(source)).at(-1)?.message).toMatchObject({ role: "assistant", phase: "final_answer", turnId: "second" });
  await fs.appendFile(source, "\n" + JSON.stringify({ type: "event_msg", payload: { type: "turn_aborted" } }) + "\n" + JSON.stringify(input));
  expect((await readHistoryDetailPreview(source)).at(-1)?.message.turnId).toBeUndefined();
});

it.each(["读完", "取消响应", "中止请求", "暂停读取后读完"])("图片传输%s后关闭文件并只释放一次", async (outcome) => {
  const picture = path.join(runtime.directory, "fixture.bin");
  const contents = Buffer.alloc(64 * 1024 + 1, 7);
  await fs.writeFile(picture, contents);
  const service = new HistoryDetailService(); services.push(service);
  const file = await fs.open(picture, "r");
  const read = vi.spyOn(file, "read");
  const close = vi.spyOn(file, "close");
  vi.spyOn(fs, "open").mockResolvedValueOnce(file);
  const release = vi.fn();
  vi.spyOn(service, "image").mockResolvedValue({ path: picture, mime: "image/png", release });
  const handle = runtime.protocolHandle.mock.calls.at(-1)![1];
  const controller = new AbortController();
  if (outcome === "暂停读取后读完") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const reply: Response = await handle(new Request(`codexflow-history://token/${"a".repeat(64)}?size=original`, { signal: controller.signal }));
  const reader = reply.body!.getReader();
  try {
    const first = await reader.read();
    expect(first.value).toEqual(new Uint8Array(contents.subarray(0, 64 * 1024)));
    expect(read).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
    if (outcome === "读完" || outcome === "暂停读取后读完") {
      if (outcome === "暂停读取后读完") {
        await vi.advanceTimersByTimeAsync(30000);
        expect(release).not.toHaveBeenCalled();
        vi.useRealTimers();
      }
      expect(await reader.read()).toEqual({ done: false, value: Uint8Array.of(7) });
      expect((await reader.read()).done).toBe(true);
    } else if (outcome === "中止请求") {
      controller.abort();
      expect((await reader.read()).done).toBe(true);
    } else {
      await reader.cancel();
    }
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(close).toHaveBeenCalledOnce();
    expect(file.fd).toBe(-1);
  } finally {
    await reader.cancel().catch(() => {});
    if (file.fd !== -1) await file.close();
  }
});

it("浏览器报告取消时只关闭对应请求，同图的其他读取可以继续", async () => {
  const picture = path.join(runtime.directory, "fixture.bin");
  await fs.writeFile(picture, Buffer.alloc(64 * 1024 + 1, 7));
  const service = new HistoryDetailService(); services.push(service);
  const releaseFirst = vi.fn();
  const releaseSecond = vi.fn();
  vi.spyOn(service, "image")
    .mockResolvedValueOnce({ path: picture, mime: "image/png", release: releaseFirst })
    .mockResolvedValueOnce({ path: picture, mime: "image/png", release: releaseSecond });
  const handle = runtime.protocolHandle.mock.calls.at(-1)![1];
  const beforeSend = runtime.webRequest.onBeforeSendHeaders.mock.calls.at(-1)![1];
  const onError = runtime.webRequest.onErrorOccurred.mock.calls.at(-1)![1];
  const onCompleted = runtime.webRequest.onCompleted.mock.calls.at(-1)![1];
  const url = `codexflow-history://token/${"a".repeat(64)}`;
  /** 模拟 Electron 传入的内部请求编号，两个请求的图片地址相同。 */
  async function open(id: number): Promise<ReadableStreamDefaultReader<Uint8Array>> {
    const respond = vi.fn();
    beforeSend({ id, requestHeaders: {} }, respond);
    const reply: Response = await handle(new Request(url, { headers: respond.mock.calls[0][0].requestHeaders }));
    return reply.body!.getReader();
  }
  const first = await open(1);
  const second = await open(2);
  try {
    expect((await first.read()).done).toBe(false);
    onError({ id: 1 });
    expect((await first.read()).done).toBe(true);
    await vi.waitFor(() => expect(releaseFirst).toHaveBeenCalledOnce());
    expect(releaseSecond).not.toHaveBeenCalled();
    expect((await second.read()).value?.byteLength).toBe(64 * 1024);
    expect((await second.read()).value).toEqual(Uint8Array.of(7));
    expect((await second.read()).done).toBe(true);
    onCompleted({ id: 2 });
    await vi.waitFor(() => expect(releaseSecond).toHaveBeenCalledOnce());
  } finally {
    await Promise.allSettled([first.cancel(), second.cancel()]);
  }
});

it("取消的命令仍占额度，直到后台明确确认运行结束", async () => {
  const worker = new HistoryProcess("test"); services.push(worker);
  for (let index = 0; index < 64; index++) {
    const controller = new AbortController();
    const result = worker.call("query", {}, controller.signal);
    controller.abort(); await expect(result).rejects.toThrow(/取消/);
  }
  await expect(worker.call("query", {})).rejects.toThrow(/已满/);
  const child = children.get("test")!;
  for (const message of child.messages.filter(({ id }) => id)) child.reply(message);
  const next = worker.call("query", {});
  child.reply(child.messages.at(-1), "ready");
  expect(await next).toBe("ready");
});

it("写入超时直到进程退出才释放任务", async () => {
  vi.useFakeTimers();
  const worker = new HistoryProcess("test"); services.push(worker);
  let settled = false;
  const result = worker.call("image", {}, undefined, 1000, true).catch((error) => { settled = true; return error; });
  await vi.advanceTimersByTimeAsync(1000);
  const child = children.get("test")!;
  expect(child.kill).toHaveBeenCalledOnce(); expect(settled).toBe(false);
  child.emit("exit");
  expect(await result).toMatchObject({ message: expect.stringContaining("超时") });
});

it("同版本共用建库和大库重试，只有提交成功才发布，窗口读取权限各自独立", async () => {
  const source = path.join(runtime.directory, "archive.jsonl"); await fs.writeFile(source, "\n");
  const service = new HistoryDetailService(); services.push(service);
  const a = service.open(1, source, "a"); const b = service.open(2, source, "b");
  const first = await request("CodexFlow history index", "build");
  const { directory } = first.message.args;
  const pointer = path.join(path.dirname(directory), `${cacheHash(source)}.latest.json`);
  expect(await readCacheValue(pointer)).toBeUndefined();
  expect(first.message.args.indexBytes).toBe(DETAIL_INDEX_BYTES);
  first.child.emit("message", { id: first.message.id, ok: false, code: "SQLITE_FULL", error: "full" });
  const retry = await request("CodexFlow history index", "build", 1);
  expect(retry.message.args).toEqual({ ...first.message.args, indexBytes: DETAIL_LARGE_INDEX_BYTES });
  await fs.writeFile(path.join(directory, "index.sqlite"), "mock ready");
  retry.child.reply(retry.message);
  const readA = await request("CodexFlow history", "read");
  const readB = await request("CodexFlow history", "read", 1);
  expect(await readCacheValue(pointer)).toBe(path.basename(directory));
  readA.child.reply(readA.message, {}); readB.child.reply(readB.message, {});
  const [one, two] = await Promise.all([a, b]);
  expect(one.token).not.toBe(two.token);
  await expect(service.query(1, two.token, {} as never, "foreign")).rejects.toThrow(/不属于/);
  expect(retry.child.messages.filter(({ command }) => command === "build")).toHaveLength(2);
  const clear = await service.clearCache(); expect(clear.inUseBytes).toBeGreaterThan(0);
  service.close(1, one.token); service.close(2, two.token);
  const c1 = await request("CodexFlow history", "close"); const c2 = await request("CodexFlow history", "close", 1);
  c1.child.reply(c1.message);
  expect((await fs.stat(directory)).isDirectory()).toBe(true);
  c2.child.reply(c2.message);
  await vi.waitFor(async () => expect((await service.cacheInfo()).bytes).toBe(0));
});

it("取消最后一个打开者保留在途使用权，迟到回复不会发布", async () => {
  const source = path.join(runtime.directory, "archive.jsonl"); await fs.writeFile(source, "\n");
  const service = new HistoryDetailService(); services.push(service);
  const opened = service.open(1, source, "build").catch((error) => error);
  const { child, message } = await request("CodexFlow history index", "build");
  await fs.writeFile(path.join(message.args.directory, "index.sqlite"), "mock ready");
  service.cancel(1, "build");
  expect(await opened).toMatchObject({ message: expect.stringContaining("取消") });
  expect((await service.clearCache()).inUseBytes).toBeGreaterThan(0);
  child.reply(message);
  await vi.waitFor(async () => expect((await service.cacheInfo()).bytes).toBe(0));
});
