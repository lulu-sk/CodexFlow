// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, vi } from "vitest";

let helperDir: string;
export let authTestHelperPath: string;

// 两个引擎都直接编译本次源码，避免误用旧构建或依赖预先打包。
beforeAll(async () => {
  if (process.platform !== "win32") return;
  const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
  helperDir = await fs.mkdtemp(path.join(os.tmpdir(), "cf-auth-helper-"));
  authTestHelperPath = path.join(helperDir, "windows-environment.exe");
  const compiler = path.join(process.env.SystemRoot!, "Microsoft.NET/Framework/v4.0.30319/csc.exe");
  execFileSync(compiler, ["/nologo", "/optimize+", "/out:" + authTestHelperPath,
    path.resolve("scripts/windows-environment.cs"), path.resolve("scripts/windows-process-directory.cs")], { windowsHide: true, timeout: 30000 });
}, 35000);
afterAll(async () => { if (helperDir) await fs.rm(helperDir, { recursive: true, force: true, maxRetries: 3 }); });
