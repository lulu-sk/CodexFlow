// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter, once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";

const runtime = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));
vi.mock("./store", () => ({ HistoryDetailStore: class { open = runtime.open; close = runtime.close; } }));
vi.mock("../codexRollout", () => ({ openCodexHistoryStream: vi.fn() }));
vi.mock("./source-version", () => ({ assertHistoryResourceVersion: vi.fn() }));

afterEach(() => { Reflect.deleteProperty(process, "parentPort"); vi.resetModules(); vi.restoreAllMocks(); });

/** 通过后台进程的消息入口发送请求，图片解码与文件读写使用真实实现。 */
async function connectWorker(postMessage: (reply: any) => void) {
  let receive!: (message: any) => void;
  Object.defineProperty(process, "parentPort", { configurable: true, value: { on: (_event: string, listener: any) => { receive = listener; }, postMessage } });
  await import("./worker");
  return receive;
}

it("后台跳过已取消排队请求时仍回复确认，重复关闭保持成功", async () => {
  const postMessage = vi.fn();
  let complete!: () => void;
  runtime.open.mockImplementation(() => new Promise<void>((resolve) => { complete = resolve; }));
  const receive = await connectWorker(postMessage);
  receive({ data: { id: "open", command: "open", args: { token: "capability" } } });
  await vi.waitFor(() => expect(runtime.open).toHaveBeenCalledOnce());
  receive({ data: { id: "obsolete", command: "diagnostics", args: {} } });
  receive({ data: { command: "cancel", args: { requestId: "obsolete" } } });
  complete();
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ id: "obsolete", ok: false, error: "历史请求已取消" }));
  for (const id of ["close", "close-again"]) receive({ data: { id, command: "close", args: { token: "capability" } } });
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({ id: "close-again", ok: true, value: true }));
  expect(runtime.close).toHaveBeenCalledOnce();
});

it("动图预览只解码首帧，原图保留动画，超预算的单帧仍被拒绝", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "history-animation-"));
  try {
    const replies = new EventEmitter();
    const receive = await connectWorker((reply) => replies.emit("reply", reply));
    /** 从后台读取一个尺寸，等待本次请求完成再检查产物。 */
    async function request(localPath: string, mime: string, size: string) {
      const reply = once(replies, "reply", { signal: AbortSignal.timeout(5000) });
      receive({ data: { id: size, command: "image", args: { id: path.basename(localPath), directory, size, locator: { localPath, mime } } } });
      return (await reply)[0];
    }
    for (const format of ["gif", "webp"]) {
      const file = path.resolve("electron/history-detail/fixtures", `animation.${format}`);
      const original = await fs.readFile(file);
      for (const size of ["thumb", "preview", "original"]) {
        const reply = await request(file, `image/${format}`, size);
        expect(reply.ok, reply.error).toBe(true);
        expect(reply.value).toMatchObject({ mime: size === "original" ? `image/${format}` : "image/webp", width: 1120, height: 630 });
        const bytes = await fs.readFile(reply.value.path);
        const metadata = await sharp(bytes).metadata();
        if (size === "original") {
          expect(bytes.equals(original)).toBe(true);
          expect(metadata).toMatchObject({ format, width: 1120, height: 630, pages: 103 });
        } else {
          expect(metadata).toMatchObject({ format: "webp", width: size === "thumb" ? 160 : 1120, height: size === "thumb" ? 90 : 630 });
          expect(metadata.pages ?? 1).toBe(1);
        }
      }
    }
    const oversized = path.join(directory, "oversized.svg");
    await fs.writeFile(oversized, '<svg xmlns="http://www.w3.org/2000/svg" width="8193" height="8192"/>', "utf8");
    for (const size of ["thumb", "original"]) {
      const reply = await request(oversized, "image/svg+xml", size);
      expect(reply.ok).toBe(false);
      expect(reply.error).toMatch(/pixel limit|像素/);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
