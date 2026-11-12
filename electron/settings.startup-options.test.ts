// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { expect, it, vi } from "vitest";
import { getSettings, updateSettings } from "./settings";

vi.mock("./wsl.js", () => ({ listDistros: () => [] }));

it("启动选项与设置一起保存，后续修改和新增确认不丢失旧确认", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codexflow-startup-options-"));
  const getPath = vi.spyOn(app, "getPath").mockReturnValue(dir);
  try {
    expect(getSettings().confirmedStartupOptions).toEqual([]);
    updateSettings({ claudeCode: { readAgentHistory: true } });
    updateSettings({
      claudeCode: { disableNonessentialTraffic: false },
      confirmedStartupOptions: ["claudeNonessentialTraffic", "yolo"],
    });
    expect(getSettings().claudeCode).toEqual({ readAgentHistory: true, disableNonessentialTraffic: false });
    updateSettings({ claudeCode: { disableNonessentialTraffic: true } });
    updateSettings({ confirmedStartupOptions: ["antigravityYolo", "yolo", "bad value"] });
    expect(getSettings()).toMatchObject({
      claudeCode: { readAgentHistory: true, disableNonessentialTraffic: true },
      confirmedStartupOptions: ["claudeNonessentialTraffic", "yolo", "antigravityYolo"],
    });
  } finally {
    getPath.mockRestore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
