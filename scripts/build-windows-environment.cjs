// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const { existsSync } = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

if (process.platform === "win32") {
  const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe");
  if (existsSync(compiler)) {
    execFileSync(compiler, [
      "/nologo", "/optimize+",
      "/out:" + path.resolve(__dirname, "../dist/electron/windows-environment.exe"), path.join(__dirname, "windows-environment.cs"),
      path.join(__dirname, "windows-process-directory.cs"),
    ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
    execFileSync(compiler, [
      "/nologo", "/optimize+", "/target:winexe", "/reference:System.Web.Extensions.dll",
      "/out:" + path.resolve(__dirname, "../dist/electron/terminal-admin.exe"), path.join(__dirname, "terminal-admin.cs"),
    ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
  } else {
    console.warn("未找到 .NET Framework 编译器；Windows 终端将沿用 PowerShell 读取环境。");
  }
}
