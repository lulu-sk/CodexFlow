// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { execFile } from "node:child_process";
import path from "node:path";
import type { Clipboard } from "electron";

type ClipboardFilesResult = { ok: true; paths: string[] } | { ok: false; error: "unavailable" | "read-failed" };
const FILE_DROP_COMMAND = [
  "$ErrorActionPreference = 'Stop'",
  "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding",
  "Add-Type -AssemblyName System.Windows.Forms",
  "ConvertTo-Json -Compress -InputObject @([Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { [string]$_ })",
].join("; ");

/** 这些附件由来源应用按需提供内容，只有文件描述而没有可引用的路径。 */
export async function hasVirtualClipboardFiles(clipboard: Pick<Clipboard, "has">): Promise<boolean> {
  return await clipboard.has('electron application/osclipboard;format="FileGroupDescriptorW"')
    || await clipboard.has('electron application/osclipboard;format="FileGroupDescriptor"');
}

/** 使用 Windows 文件剪贴板读取原始路径，普通文本与截图无需启动子进程。 */
export async function readWindowsClipboardFiles(
  clipboard: Pick<Clipboard, "has">,
  powershell: string,
): Promise<ClipboardFilesResult> {
  try {
    if (!await clipboard.has("text/uri-list")) {
      if (await hasVirtualClipboardFiles(clipboard))
        return { ok: false, error: "unavailable" };
      return { ok: true, paths: [] };
    }
    return await new Promise<ClipboardFilesResult>((resolve) => {
      execFile(powershell, ["-NoProfile", "-NonInteractive", "-STA", "-Command", FILE_DROP_COMMAND], {
        windowsHide: true,
        encoding: "utf8",
        timeout: 3000,
      }, (error, stdout) => {
        if (!error) {
          try {
            const paths: unknown = JSON.parse(stdout.replace(/^\uFEFF/, ""));
            if (Array.isArray(paths) && paths.every((entry) => typeof entry === "string" && path.win32.isAbsolute(entry))) {
              resolve(paths.length ? { ok: true, paths } : { ok: false, error: "unavailable" });
              return;
            }
          } catch {}
        }
        resolve({ ok: false, error: "read-failed" });
      });
    });
  } catch {
    return { ok: false, error: "read-failed" };
  }
}
