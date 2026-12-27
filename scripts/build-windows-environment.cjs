// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const { existsSync, copyFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

// 与联动客户端放在一起，Windows 和 WSL 使用各自的 CFCTL 路径，不修改全局钩子。
const client = path.resolve(__dirname, "../dist/electron", process.platform === "win32" ? "cfctl.exe" : "aiControl/client.js");
const hooks = [{ type: "command", command: `node -e "require(process.env.CFCTL+'.cjs')"`, timeout: 130 }];
copyFileSync(path.join(__dirname, "claude-input.cjs"), client + ".cjs");
writeFileSync(client + ".json", JSON.stringify({ hooks: {
  PreToolUse: [{ matcher: "^AskUserQuestion$", hooks }], PermissionRequest: [{ hooks }],
} }));

if (process.platform === "win32") {
  require("./build-recorder.cjs");
  const compiler = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe");
  if (existsSync(compiler)) {
    execFileSync(compiler, [
      "/nologo", "/optimize+", "/platform:anycpu",
      "/out:" + path.resolve(__dirname, "../dist/electron/cf-prompt-editor.exe"), path.join(__dirname, "prompt-editor.cs"),
    ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
    execFileSync(compiler, [
      "/nologo", "/optimize+", "/reference:System.Web.Extensions.dll",
      "/out:" + path.resolve(__dirname, "../dist/electron/cfctl.exe"), path.join(__dirname, "cfctl.cs"),
    ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
    execFileSync(compiler, [
      "/nologo", "/optimize+",
      "/out:" + path.resolve(__dirname, "../dist/electron/windows-environment.exe"), path.join(__dirname, "windows-environment.cs"),
      path.join(__dirname, "windows-process-directory.cs"),
    ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
    execFileSync(compiler, [
      "/nologo", "/optimize+", "/target:winexe", "/reference:System.Drawing.dll", "/reference:System.Windows.Forms.dll",
      "/reference:Accessibility.dll", "/reference:System.Runtime.dll", "/reference:System.Runtime.WindowsRuntime.dll", "/reference:System.Runtime.InteropServices.WindowsRuntime.dll",
      ...["Data", "Foundation", "Globalization", "Graphics", "Media", "Storage"].map(name =>
        "/reference:" + path.join(process.env.SystemRoot, "System32", "WinMetadata", "Windows." + name + ".winmd")),
      "/out:" + path.resolve(__dirname, "../dist/electron/desktop-capture.exe"), path.join(__dirname, "desktop-capture.cs"),
      path.join(__dirname, "desktop-applications.cs"),
      path.join(__dirname, "desktop-ocr.cs"),
      path.join(__dirname, "desktop-hdr.cs"),
    ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
    execFileSync(compiler, [
      "/nologo", "/optimize+", "/target:winexe", "/reference:System.Web.Extensions.dll",
      "/out:" + path.resolve(__dirname, "../dist/electron/terminal-admin.exe"), path.join(__dirname, "terminal-admin.cs"),
    ], { stdio: "inherit", windowsHide: true, timeout: 30_000 });
  } else {
    console.warn("未找到 .NET Framework 编译器；Windows 终端将沿用 PowerShell 读取环境。");
  }
}
