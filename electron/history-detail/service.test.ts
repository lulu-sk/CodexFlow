// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DETAIL_INDEX_BYTES, DETAIL_LARGE_INDEX_BYTES } from "./contracts";
import { HistoryDetailService, HistoryProcess, readHistoryDetailPreview } from "./service";

const runtime = vi.hoisted(() => ({ directory: "", fork: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: () => runtime.directory, getAppPath: () => runtime.directory }, utilityProcess: { fork: runtime.fork }, protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() }, net: {}, dialog: {} }));
vi.mock("./clipboard", () => ({ copyHistoryFile: vi.fn() }));
vi.mock("../images", () => ({ normalizeImageSourceToFilePath: (value: string) => value }));

/** 手动控制进程回复，复现取消、确认完成和超时之间的真实交错。 */
class FakeChild extends EventEmitter {
  messages: any[] = [];
  kill = vi.fn();
  /** 记录发往后台的请求及取消通知。 */
  postMessage(message: any): void { this.messages.push(message); }
  /** 返回指定请求的后台完成确认。 */
  reply(message: any, value: any = true): void { this.emit("message", { id: message.id, ok: true, value }); }
}

let child: FakeChild;
const processes: Array<{ stop: () => void }> = [];
beforeEach(async () => {
  runtime.directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-process-test-"));
  child = new FakeChild(); runtime.fork.mockReturnValue(child);
});
afterEach(async () => {
  for (const process of processes.splice(0)) process.stop();
  vi.useRealTimers(); vi.restoreAllMocks();
  await fs.rm(runtime.directory, { recursive: true, force: true });
});

it("近期预览保留角色与内容类型，不传图片，正文总量仍受限", async () => {
  const source = path.join(runtime.directory, "rollout-preview.jsonl");
  /** 构造带图片的原始消息，核对预览只保留正确角色的正文。 */
  const message = (role: string, text: string) => ({ type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }, { type: "input_image", image_url: "data:image/png;base64,test" }] } });
  await fs.writeFile(source, [message("assistant", "最早正文"), message("user", "问题"), message("assistant", "完整答复")].map((record) => JSON.stringify(record)).join("\n"), "utf8");
  const preview = await readHistoryDetailPreview(source);
  expect(preview.map((view) => view.message.role)).toEqual(["assistant", "user", "assistant"]);
  expect(preview[1].message.content).toEqual([{ type: "input_text", text: "问题" }]);
  expect(preview[2].message.content).toEqual([{ type: "output_text", text: "完整答复" }]);
  await fs.writeFile(source, [message("user", "前文"), message("assistant", "长".repeat(30000))].map((record) => JSON.stringify(record)).join("\n") + "\n{unfinished", "utf8");
  const bounded = await readHistoryDetailPreview(source);
  expect(bounded).toHaveLength(1);
  expect(bounded[0].message.content[0].text.length).toBe(24000);
});

it("取消的后台工作在完成确认前仍占额度，不能用反复取消绕过队列上限", async () => {
  const process = new HistoryProcess("test"); processes.push(process);
  for (let index = 0; index < 64; index++) {
    const controller = new AbortController();
    const request = process.call("query", {}, controller.signal);
    controller.abort(); await expect(request).rejects.toThrow(/取消/);
  }
  await expect(process.call("query", {})).rejects.toThrow(/已满/);
  for (const message of child.messages.filter((message) => message.id)) child.reply(message);
  const next = process.call("query", {}); child.reply(child.messages.at(-1), "ready");
  expect(await next).toBe("ready");
});

it("图片取消仍等待后台结束，超时会结束进程，不提前释放写入任务", async () => {
  vi.useFakeTimers();
  const process = new HistoryProcess("test"); processes.push(process);
  const controller = new AbortController();
  const request = process.call("image", {}, controller.signal, 1000, true);
  let settled = false;
  const rejected = expect(request.finally(() => { settled = true; })).rejects.toThrow(/超时/);
  controller.abort(); await Promise.resolve(); expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1000); await rejected;
  expect(child.kill).toHaveBeenCalledOnce();
});

it("取消打开与后台成功交错时仍显式关闭，确认前保护数据库目录", async () => {
  const source = path.join(runtime.directory, "rollout-test.jsonl"); await fs.writeFile(source, "", "utf8");
  const service = new HistoryDetailService(); processes.push(service);
  const opening = service.open(1, source, "open-request");
  await vi.waitFor(() => expect(child.messages.some((message) => message.command === "open")).toBe(true));
  const open = child.messages.find((message) => message.command === "open");
  const rejected = expect(opening).rejects.toThrow(/取消/);
  service.cancel(1, "open-request");
  expect((service as any).disk.reserved).toBe(2 * DETAIL_INDEX_BYTES);
  child.reply(open, { dependencies: [] });
  await rejected;
  const close = child.messages.find((message) => message.command === "close");
  expect(close?.args.token).toBe(open.args.token);
  expect((service as any).openingDirectories.has(open.args.directory)).toBe(true);
  child.reply(close);
  await vi.waitFor(() => expect((service as any).openingDirectories.size).toBe(0));
  expect((service as any).handles.size).toBe(0);
});

it("只有 SQLite 容量错误才提升额度一次，并用原目录续建", async () => {
  vi.spyOn(fs, "statfs").mockResolvedValue({ bsize: 4096, bavail: 1024 * 1024 } as Awaited<ReturnType<typeof fs.statfs>>);
  const source = path.join(runtime.directory, "rollout-test.jsonl");
  await fs.writeFile(source, "", "utf8");
  const service = new HistoryDetailService(); processes.push(service);
  const opening = service.open(1, source, "open-request");
  const requests = () => child.messages.filter((message) => message.command === "open");
  await vi.waitFor(() => expect(requests()).toHaveLength(1));
  const [first] = requests();
  expect(first.args.indexBytes).toBe(DETAIL_INDEX_BYTES);
  child.emit("message", { id: first.id, ok: false, code: "SQLITE_FULL", error: "database or disk is full" });
  await vi.waitFor(() => expect(requests()).toHaveLength(2));
  const retry = requests()[1];
  expect(retry.args).toEqual({ ...first.args, indexBytes: DETAIL_LARGE_INDEX_BYTES });
  expect((service as any).disk.reserved).toBe(2 * DETAIL_LARGE_INDEX_BYTES);
  child.reply(retry, { dependencies: [] });
  expect(await opening).toMatchObject({ token: first.args.token });
  expect((service as any).disk.reserved).toBe(0);
});

it("切走正在检查缓存的会话后停止扫描，结束当前批次前仍保留目录保护", async () => {
  const source = path.join(runtime.directory, "rollout-test.jsonl"); await fs.writeFile(source, "", "utf8");
  const service = new HistoryDetailService(); processes.push(service);
  const internals = service as any;
  const directory = path.join(runtime.directory, "history-detail-v1", "old"); await fs.mkdir(directory);
  await Promise.all(Array.from({ length: 12 }, (_, index) => fs.writeFile(path.join(directory, `${index}.bin`), "cache", "utf8")));
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const stat = fs.stat.bind(fs);
  let scanning = 0;
  vi.spyOn(fs, "stat").mockImplementation(async (...args: Parameters<typeof fs.stat>) => {
    if (path.dirname(String(args[0])) === directory) { scanning++; await gate; }
    return stat(...args);
  });
  const read = vi.spyOn(internals.reader, "call");
  const opening = service.open(1, source, "open-request");
  const rejected = expect(opening).rejects.toThrow(/取消/);
  try {
    await vi.waitFor(() => expect(scanning).toBe(8));
    service.cancel(1, "open-request");
    expect(internals.openingDirectories.size).toBe(1);
    expect(internals.jobs.size).toBe(1);
    resume(); await rejected;
    expect(scanning).toBe(8);
    expect(read).not.toHaveBeenCalled();
    expect(internals.openingDirectories.size).toBe(0);
    expect(internals.jobs.size).toBe(0);
    expect(internals.handles.size).toBe(0);
    expect(internals.disk.reserved).toBe(0);
  } finally { resume(); await opening.catch(() => {}); }
});

it("离屏取消后原生图片尚未结束时，保留单并发、磁盘预留和文件保护", async () => {
  const service = new HistoryDetailService(); processes.push(service);
  const internals = service as any;
  const directory = path.join(runtime.directory, "history-detail-v1", "test-index"); await fs.mkdir(directory);
  internals.handles.set("capability", { token: "capability", directory, source: "rollout-test.jsonl", snapshot: { dependencies: [] }, controller: new AbortController() });
  vi.spyOn(internals.reader, "call").mockResolvedValue({ offset: 0, length: 1 });
  const controller = new AbortController();
  const first = service.image("capability", "a".repeat(64), "thumb", controller.signal);
  await vi.waitFor(() => expect(child.messages.at(-1)?.command).toBe("validate")); child.reply(child.messages.at(-1));
  await vi.waitFor(() => expect(child.messages.at(-1)?.command).toBe("image"));
  const running = child.messages.at(-1);
  controller.abort(); await expect(first).rejects.toThrow(/取消/);
  expect(internals.disk.pinned.size).toBe(3);
  expect(internals.disk.reserved).toBe(64 * 1024 * 1024);
  const next = service.image("capability", "b".repeat(64), "original");
  await vi.waitFor(() => expect(internals.imageJobs.tasks.size).toBe(1));
  expect(child.messages.filter((message) => message.command === "image")).toHaveLength(1);
  child.reply(running, {});
  await vi.waitFor(() => expect(child.messages.at(-1)?.command).toBe("validate")); child.reply(child.messages.at(-1));
  await vi.waitFor(() => expect(child.messages.at(-1)?.command).toBe("image")); child.reply(child.messages.at(-1), {});
  (await next).release();
  expect(internals.disk.pinned.size).toBe(0); expect(internals.disk.reserved).toBe(0);
});

it("图片在检查缓存时取消会停止扫描，当前批次结束前不释放文件保护", async () => {
  const source = path.join(runtime.directory, "image.bin"); await fs.writeFile(source, "image", "utf8");
  const service = new HistoryDetailService(); processes.push(service);
  const internals = service as any;
  const directory = path.join(runtime.directory, "history-detail-v1", "old"); await fs.mkdir(directory);
  await Promise.all(Array.from({ length: 12 }, (_, index) => fs.writeFile(path.join(directory, `${index}.bin`), "cache", "utf8")));
  internals.handles.set("capability", { token: "capability", directory, source, snapshot: { dependencies: [] }, controller: new AbortController() });
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const stat = fs.stat.bind(fs);
  let scanning = 0;
  vi.spyOn(fs, "stat").mockImplementation(async (...args: Parameters<typeof fs.stat>) => {
    if (path.dirname(String(args[0])) === directory) { scanning++; await gate; }
    return stat(...args);
  });
  vi.spyOn(internals.reader, "call").mockResolvedValue({ mime: "image/png" });
  const generate = vi.spyOn(internals.imageWorker, "call").mockResolvedValue(true);
  const controller = new AbortController();
  const image = service.image("capability", "a".repeat(64), "thumb", controller.signal);
  const rejected = expect(image).rejects.toThrow(/取消/);
  try {
    await vi.waitFor(() => expect(scanning).toBe(8));
    controller.abort(); await rejected;
    expect(internals.disk.pinned.size).toBe(3);
    expect(internals.imageJobs.active).toBe(1);
    resume(); await vi.waitFor(() => expect(internals.imageJobs.active).toBe(0));
    expect(scanning).toBe(8); expect(generate.mock.calls.map(([command]) => command)).toEqual(["validate"]);
    expect(internals.disk.pinned.size).toBe(0); expect(internals.disk.reserved).toBe(0);
  } finally { resume(); await image.catch(() => {}); await vi.waitFor(() => expect(internals.imageJobs.active).toBe(0)); }
});

it("完整输出的临时文件删除失败也必须释放磁盘预留和使用关系", async () => {
  const service = new HistoryDetailService(); processes.push(service);
  const internals = service as any;
  internals.handles.set("capability", { owner: 1, directory: runtime.directory, controller: new AbortController() });
  vi.spyOn(internals.reader, "call").mockResolvedValue({ path: path.join(runtime.directory, "output.txt") });
  vi.spyOn(fs, "rm").mockRejectedValueOnce(new Error("删除失败"));
  await expect(service.output(1, { token: "capability", action: "copy", header: "", filter: {} })).rejects.toThrow(/删除失败/);
  expect(internals.disk.pinned.size).toBe(0); expect(internals.disk.reserved).toBe(0);
});
