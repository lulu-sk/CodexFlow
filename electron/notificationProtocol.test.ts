// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

/** 隔离执行真实协议注册入口，避免启动 Electron 或改写系统协议关联。 */
function runRegisterProtocol(argv: string[], isPackaged = false) {
  const source = fs.readFileSync(path.resolve("electron/main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declaration = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "registerProtocol");
  if (!declaration) throw new Error("缺少通知协议注册入口");
  const setAsDefaultProtocolClient = vi.fn(() => true);
  const appPath = path.resolve("/workspace/example app");
  const context = {
    app: { isPackaged, getAppPath: () => appPath, setAsDefaultProtocolClient },
    process: { argv, execPath: "/runtime/electron.exe" },
    path,
    PROTOCOL_SCHEME: "codexflow",
    perfLogger: { log: vi.fn() },
  };
  const compiled = ts.transpileModule(declaration.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function(...Object.keys(context), `${compiled}\nregisterProtocol();`)(...Object.values(context));
  return { setAsDefaultProtocolClient, appPath };
}

describe("系统通知协议注册", () => {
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
