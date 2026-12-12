// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

/** 隔离执行真实注册逻辑，避免改写系统协议关联或开始菜单。 */
function runEntry(name: string, context: Record<string, unknown>, args = "") {
  const source = fs.readFileSync(path.resolve("electron/main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  if (!declaration) throw new Error(`缺少通知入口 ${name}`);
  const compiled = ts.transpileModule(declaration.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function(...Object.keys(context), `${compiled}\n${name}(${args});`)(...Object.values(context));
}

/** 记录协议注册参数。 */
function runRegisterProtocol(argv: string[], isPackaged = false) {
  const setAsDefaultProtocolClient = vi.fn(() => true);
  const appPath = path.resolve("/workspace/example app");
  const context = {
    app: { isPackaged, getAppPath: () => appPath, setAsDefaultProtocolClient },
    process: { argv, execPath: "/runtime/electron.exe" },
    path,
    PROTOCOL_SCHEME: "codexflow",
    perfLogger: { log: vi.fn() },
  };
  runEntry("registerProtocol", context);
  return { setAsDefaultProtocolClient, appPath };
}

describe("系统通知协议注册", () => {
  it.each([true, false])("便携包仅接管已失效的同应用快捷方式，原目标存在=%s", (exists) => {
    const writeShortcutLink = vi.fn();
    runEntry("ensureWindowsUserShortcut", {
      app: { getPath: () => "/data" },
      process: { execPath: "/new/app.exe" },
      fs: { mkdirSync: vi.fn(), existsSync: (file: string) => exists && file === "/old/app.exe" },
      shell: { readShortcutLink: () => ({ target: "/old/app.exe", appUserModelId: "app" }), writeShortcutLink },
      path,
    }, '"app", "/new/icon.ico"');
    if (exists) expect(writeShortcutLink).not.toHaveBeenCalled();
    else expect(writeShortcutLink).toHaveBeenCalledWith(expect.any(String), "update",
      expect.objectContaining({ target: "/new/app.exe", icon: "/new/icon.ico", iconIndex: 0 }));
  });

  it.each([
    ["普通启动", ["/runtime/electron.exe", "."]],
    ["调试启动", ["/runtime/electron.exe", "--inspect=127.0.0.1:0", ".", "--profile", "dev"]],
    ["断点调试启动", ["/runtime/electron.exe", "--inspect-brk=127.0.0.1:0", "--remote-debugging-port=9222", "."]],
    ["无入口参数", ["/runtime/electron.exe"]],
  ])("%s 始终注册实际应用路径", (_label, argv) => {
    const { setAsDefaultProtocolClient, appPath } = runRegisterProtocol(argv);
    expect(setAsDefaultProtocolClient).toHaveBeenCalledTimes(1);
    expect(setAsDefaultProtocolClient).toHaveBeenCalledWith("codexflow", "/runtime/electron.exe", [appPath]);
  });

  it("打包版本由 Electron 使用默认可执行文件注册协议", () => {
    const { setAsDefaultProtocolClient } = runRegisterProtocol(["/runtime/app.exe"], true);
    expect(setAsDefaultProtocolClient).toHaveBeenCalledTimes(1);
    expect(setAsDefaultProtocolClient).toHaveBeenCalledWith("codexflow");
  });
});
