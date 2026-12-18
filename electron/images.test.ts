import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";

import { materializeImagePreviewURL, normalizeImageSourceToFilePath, readClipboardAsPNGAndSave, readClipboardPNG, saveFromDataURL, writeClipboardPNG } from "./images";
import wsl from "./wsl";

// 模拟系统剪贴板，验证异步复制后的图片可以直接贴出。
vi.mock("electron", async (importOriginal) => {
  const items: unknown[] = [{ types: ["text/plain"] }];
  return {
    ...await importOriginal<typeof import("electron")>(),
    clipboard: { read: async () => items, write: async (data: unknown[]) => { items.push(...data); } },
    ClipboardItem: class {
      constructor(private data: Record<string, Blob>) {}
      get types() { return Object.keys(this.data); }
      async getType(type: string) { return this.data[type]; }
    },
  };
});

const cleanupDirs = new Set<string>();

/**
 * 中文说明：创建临时图片文件，供本地预览物化测试复用。
 */
async function createTempImageFile(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codexflow-image-preview-"));
  cleanupDirs.add(dir);
  const filePath = path.join(dir, "preview-test.png");
  await fs.writeFile(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return filePath;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const dir of cleanupDirs) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
    } catch {}
  }
  cleanupDirs.clear();
});

describe("electron/images", () => {
  it("剪贴板只有文字时保留原错误，复制图片后可读取原始字节", async () => {
    expect(await readClipboardAsPNGAndSave()).toEqual({ ok: false, error: "clipboard has no image" });
    const png = await fs.readFile(await createTempImageFile());
    await writeClipboardPNG(png);
    expect(await readClipboardPNG()).toEqual(png);
  });

  it("会把 file URL 规范化为主进程可读取的本地路径", async () => {
    const filePath = await createTempImageFile();
    const fileUrl = pathToFileURL(filePath).toString();
    expect(normalizeImageSourceToFilePath(fileUrl)).toBe(filePath);
  });

  it("会把本地图片来源物化为 data URL", async () => {
    const filePath = await createTempImageFile();
    const result = await materializeImagePreviewURL(filePath);
    expect(result.ok).toBe(true);
    expect(String(result.ok ? result.src : "")).toMatch(/^data:image\/png;base64,/);
  });

  it.each(["windows", "pwsh", "cmd", "wsl", undefined] as const)("按 %s 环境保存图片时只在需要时异步转换路径", async (runtimeEnv) => {
    const source = await createTempImageFile();
    vi.spyOn(app, "getPath").mockReturnValue(path.dirname(source));
    const syncConversion = vi.spyOn(wsl, "winToWsl").mockReturnValue("/unused");
    const asyncConversion = vi.spyOn(wsl, "winToWslAsync").mockResolvedValue("/custom-mount/image.png");
    const bytes = await fs.readFile(source);

    const result = await saveFromDataURL(`data:image/png;base64,${bytes.toString("base64")}`, { runtimeEnv, distro: "Example" });

    if (!result.ok) throw new Error(result.error);
    expect(await fs.readFile(result.winPath)).toEqual(bytes);
    expect(syncConversion).not.toHaveBeenCalled();
    if (!runtimeEnv || runtimeEnv === "wsl") {
      expect(asyncConversion).toHaveBeenCalledWith(result.winPath, "Example");
      expect(result.wslPath).toBe("/custom-mount/image.png");
    } else {
      expect(asyncConversion).not.toHaveBeenCalled();
      expect(result.wslPath).toBe("");
    }
  });
});
