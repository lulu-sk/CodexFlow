// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import childProcess from "node:child_process";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { beforePack } from "./before-pack";

const platform = process.platform;

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process, "platform", { value: platform });
});

it("只对版本和架构一致的 Windows 目标复用本机 Electron", () => {
  Object.defineProperty(process, "platform", { value: "win32" });
  const spawn = vi.spyOn(childProcess, "spawnSync").mockReturnValue({ status: 0, stdout: "1.2.3 x64\r\n" });
  const packager = { config: {}, projectDir: "project" };
  const target = { packager, platformName: "win32", arch: "x64", version: "1.2.3" };
  beforePack({ packager });
  const resolve = packager.config.electronDist;
  expect(resolve(target)).toBe(path.join("project", "node_modules", "electron", "dist"));
  expect(resolve({ ...target, arch: "arm64" })).toBeUndefined();
  expect(resolve({ ...target, version: "1.2.4" })).toBeUndefined();
  spawn.mockReturnValue({ status: null, stdout: null });
  expect(resolve(target)).toBeUndefined();
  spawn.mockClear();
  expect(resolve({ ...target, platformName: "darwin" })).toBeUndefined();
  Object.defineProperty(process, "platform", { value: "linux" });
  expect(resolve(target)).toBeUndefined();
  expect(spawn).not.toHaveBeenCalled();
});

it("保留显式指定的 Electron 来源", () => {
  const packager = { config: { electronDist: "custom" } };
  beforePack({ packager });
  expect(packager.config.electronDist).toBe("custom");
});
