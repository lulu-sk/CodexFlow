// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { readFile } from "node:fs/promises";
import { clipboard } from "electron";
import { writeClipboardPNG } from "../images";

let pending = 0;
let sequence: Promise<unknown> = Promise.resolve();

/** 新版仅允许主进程写剪贴板，原图放在线程池转码，避免阻塞界面。 */
export function copyHistoryFile(filePath: string, kind: "image" | "text"): Promise<void> {
  if (pending >= 4) return Promise.reject(new Error("剪贴板操作正在进行，请稍后重试"));
  pending++;
  const result = sequence.catch(() => {}).then(async () => {
    const signal = AbortSignal.timeout(30000);
    if (kind === "text") {
      await clipboard.writeText(await readFile(filePath, { encoding: "utf8", signal }));
      return;
    }
    const { default: sharp } = await import("sharp");
    const png = await sharp(filePath, { limitInputPixels: 64 * 1024 * 1024, failOn: "error" })
      .timeout({ seconds: 30 }).png().toBuffer();
    signal.throwIfAborted();
    await writeClipboardPNG(png);
  }).finally(() => { pending--; });
  sequence = result;
  return result;
}
