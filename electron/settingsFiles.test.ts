// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/** 只执行主进程的启动函数，避免初始化窗口和用户配置。 */
function loadLauncher() {
  const source = fs.readFileSync(path.resolve("electron/main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true);
  const declarations = ast.statements.filter((node) => ts.isFunctionDeclaration(node)
    && ["spawnDetachedSafe", "spawnDetachedShellSafe"].includes(node.name?.text ?? ""));
  const compiled = ts.transpileModule(declarations.map((node) => node.getText(ast)).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return new Function("spawn", compiled + "\nreturn spawnDetachedShellSafe;")(spawn);
}

it("命令解释器启动后，能识别自定义编辑器命令的快速失败", async () => {
  const launch = loadLauncher();
  expect(await launch("exit 1", { windowsHide: true })).toBe(false);
  expect(await launch("exit 0", { windowsHide: true })).toBe(true);
});
