// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { it, expect } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { build } from "esbuild";

it("真实独立进程验证索引、分页、图片、恢复及追加的完整兼容对照", async () => {
  await fs.mkdir(path.resolve(".tmp"), { recursive: true });
  const directory = await fs.mkdtemp(path.resolve(".tmp/history-detail-integration-"));
  const outfile = path.join(directory, "runner.cjs");
  const worker = path.join(directory, "worker.cjs");
  try {
    await Promise.all([
      build({ entryPoints: ["electron/history-detail/store.integration.ts"], outfile, bundle: true, platform: "node", format: "cjs", packages: "external", alias: { electron: path.resolve("electron/history-detail/electron-facade.ts"), "@": path.resolve("web/src") }, tsconfig: "web/tsconfig.json" }),
      build({ entryPoints: ["electron/history-detail/worker.ts"], outfile: worker, bundle: true, platform: "node", format: "cjs", packages: "external", alias: { electron: path.resolve("electron/history-detail/electron-facade.ts"), "@": path.resolve("web/src") }, tsconfig: "web/tsconfig.json" }),
    ]);
    const result = await promisify(execFile)(process.execPath, ["--test", "--test-reporter=tap", outfile], { timeout: 30000, env: { ...process.env, CODEXFLOW_HISTORY_USER_DATA: directory, CODEXFLOW_HISTORY_TEST_WORKER: worker } }).catch((error) => {
      throw new Error(`${error.message}\n${error.stdout || ""}\n${error.stderr || ""}`);
    });
    expect(result.stdout).toMatch(/# pass 11\b/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}, 40000);
