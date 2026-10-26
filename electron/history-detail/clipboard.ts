// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { BrowserWindow } from "electron";

let pending = 0;
let sequence: Promise<unknown> = Promise.resolve();

/** 在独立的短生命周期界面进程解码原图或读取完整文本，主进程不物化大内容。 */
export function copyHistoryFile(filePath: string, kind: "image" | "text"): Promise<void> {
  if (pending >= 4) return Promise.reject(new Error("剪贴板操作正在进行，请稍后重试"));
  pending++;
  const result = sequence.catch(() => {}).then(async () => {
    const window = new BrowserWindow({ show: false, webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          await window.loadURL("about:blank");
          await window.webContents.executeJavaScript(`(() => {
            const { clipboard, nativeImage } = require("electron");
            const file = ${JSON.stringify(filePath)};
            if (${JSON.stringify(kind)} === "text") clipboard.writeText(require("node:fs").readFileSync(file, "utf8"));
            else {
              const image = nativeImage.createFromBuffer(require("node:fs").readFileSync(file));
              if (image.isEmpty()) throw new Error("原图解码失败");
              clipboard.writeImage(image);
            }
          })()`);
        })(),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("剪贴板操作超时")), 30000); }),
      ]);
    } finally { if (timer) clearTimeout(timer); if (!window.isDestroyed()) window.destroy(); }
  }).finally(() => { pending--; });
  sequence = result;
  return result;
}
