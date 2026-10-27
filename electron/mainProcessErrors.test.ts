// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** 提取真实异常入口，在独立 Node 进程验证异步流错误，不启动用户的 Electron 实例。 */
function runUncaughtStreamError(code: string, syscall: string) {
  const source = fs.readFileSync(path.resolve("electron/main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let handler: ts.Expression | undefined;
  /** 查找主进程实际注册的未捕获异常回调。 */
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "process.on"
      && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === "uncaughtException")
      handler = node.arguments[1];
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (!handler) throw new Error("缺少主进程未捕获异常入口");
  const compiled = ts.transpileModule(`process.on('uncaughtException', ${handler.getText(ast)});`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const script = [
    "const { Writable } = require('node:stream');",
    "const DIAG = false;",
    "const perfLogger = { logAlways: message => console.log(JSON.stringify({ log: message })) };",
    "const stopSettingsMaintenance = () => {};",
    "const disposeAllPtys = () => console.log('disposeAllPtys');",
    "const disposeCodexBridges = () => {};",
    "const unregisterNotificationIPC = () => {};",
    "const unwatchDebugConfig = () => {};",
    "const stopIndexerAndWait = () => Promise.resolve();",
    compiled,
    `const error = Object.assign(new Error('stream failure'), ${JSON.stringify({ code, syscall })});`,
    "// 异步流错误不会被 write 外层的 try/catch 捕获。",
    "const pipe = new Writable({ write(_chunk, _encoding, callback) { setImmediate(() => callback(error)); } });",
    "pipe.write('example');",
    "setTimeout(() => console.log('alive'), 30);",
  ].join("\n");
  return spawnSync(process.execPath, ["-"], { input: script, encoding: "utf8", timeout: 5000 });
}

describe("主进程断管错误隔离", () => {
  it("真实异步写入断管后保持运行，且关闭普通诊断时仍保留错误", () => {
    const result = runUncaughtStreamError("EPIPE", "write");
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("alive");
    expect(result.stdout).toContain("[PROC] brokenPipe.write");
    expect(result.stdout).not.toContain("disposeAllPtys");
  });

  it.each([["EPIPE", "read"], ["EIO", "write"]])("其他错误 %s/%s 仍按原退出流程处理并留日志", (code, syscall) => {
    const result = runUncaughtStreamError(code, syscall);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("[PROC] uncaughtException");
    expect(result.stdout).toContain("disposeAllPtys");
    expect(result.stdout).not.toContain("alive");
  });
});
