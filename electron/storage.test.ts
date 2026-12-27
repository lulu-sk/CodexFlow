// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let userDataDir = "";
const mocks = vi.hoisted(() => ({ clearCache: vi.fn(), clearStorageData: vi.fn(), flushStorageData: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: () => userDataDir },
  session: { defaultSession: mocks },
  BrowserWindow: {}, webContents: {},
}));
vi.mock("./featureFlags", () => ({ getBaseUserDataDir: () => userDataDir }));
import storage from "./storage";

beforeEach(() => {
  vi.clearAllMocks();
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-cache-clear-"));
});
afterEach(() => { fs.rmSync(userDataDir, { recursive: true, force: true }); });

describe("普通清缓存保护用户状态", () => {
  it.each([true, false])("清缓存保留项目和浏览器数据，按选项保留设置及账号记录=%s", async (preserveSettings) => {
    const names = ["projects.json", "dir-tree.json", "worktree-meta.json", "build-run.json", "history.favorites.json", "history.custom-titles.json"];
    for (const name of [...names, "settings.json", "history.index.v1.json"])
      fs.writeFileSync(path.join(userDataDir, name), `fixture:${name}`, "utf8");
    const accountDirs = ["codex-auth-backups", "subscription-accounts"];
    for (const dir of accountDirs) {
      fs.mkdirSync(path.join(userDataDir, dir));
      fs.writeFileSync(path.join(userDataDir, dir, "fixture.json"), "{}", "utf8");
    }
    fs.mkdirSync(path.join(userDataDir, "Local Storage"));
    fs.writeFileSync(path.join(userDataDir, "Local Storage", "fixture"), "隐藏与创建面板记录", "utf8");
    const image = path.join(userDataDir, "assets", "project", "draft.png");
    fs.mkdirSync(path.dirname(image), { recursive: true });
    fs.writeFileSync(image, "草稿图片", "utf8");
    const capture = path.join(userDataDir, "capture-history", "index.json");
    fs.mkdirSync(path.dirname(capture));
    fs.writeFileSync(capture, "截图历史", "utf8");
    fs.mkdirSync(path.join(userDataDir, "Cache"));
    fs.writeFileSync(path.join(userDataDir, "Cache", "fixture"), "cache", "utf8");

    const result = await storage.clearAppData({ preserveSettings });
    expect(result.ok).toBe(true);
    for (const name of names)
      expect(fs.readFileSync(path.join(userDataDir, name), "utf8")).toBe(`fixture:${name}`);
    expect(fs.readFileSync(path.join(userDataDir, "Local Storage", "fixture"), "utf8")).toBe("隐藏与创建面板记录");
    expect(fs.readFileSync(image, "utf8")).toBe("草稿图片");
    expect(fs.readFileSync(capture, "utf8")).toBe("截图历史");
    expect(fs.existsSync(path.join(userDataDir, "settings.json"))).toBe(preserveSettings);
    for (const dir of accountDirs)
      expect(fs.existsSync(path.join(userDataDir, dir, "fixture.json")), dir).toBe(preserveSettings);
    expect(fs.existsSync(path.join(userDataDir, "Cache"))).toBe(false);
    expect(fs.existsSync(path.join(userDataDir, "history.index.v1.json"))).toBe(false);
    expect(mocks.clearCache).toHaveBeenCalledOnce();
    expect(mocks.flushStorageData).toHaveBeenCalledOnce();
    expect(mocks.clearStorageData).not.toHaveBeenCalled();
  });
});
