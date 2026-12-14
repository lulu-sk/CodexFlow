// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

import { spawn } from "node:child_process";
import fs, { promises as fsp } from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import * as rules from "./providers/engineRules";

/** 只执行主进程的文件入口，隔离窗口启动、真实用户目录和引擎探测。 */
function loadFileActions(home: string) {
  const source = fs.readFileSync(path.resolve("electron/main.ts"), "utf8");
  const ast = ts.createSourceFile("main.ts", source, ts.ScriptTarget.Latest, true);
  const declarations = ast.statements.filter((node) => ts.isFunctionDeclaration(node)
    ? ["spawnDetachedSafe", "spawnDetachedShellSafe"].includes(node.name?.text ?? "")
    : ts.isExpressionStatement(node) && node.getText(ast).startsWith('ipcMain.handle("settings.createGlobalRule"'));
  const compiled = ts.transpileModule(declarations.map((node) => node.getText(ast)).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let create!: (event: unknown, args: { providerId: string; root: string }) => Promise<{ ok: boolean }>;
  const context = {
    ...rules, spawn, fsp, path, os: { homedir: () => home },
    ipcMain: { handle: (_channel: string, handler: typeof create) => { create = handler; } },
    getSettingsSessionRoots: async () => ({ roots: [path.join(home, "custom", "sessions")] }),
  };
  const launch = new Function(...Object.keys(context), compiled + "\nreturn spawnDetachedShellSafe;")(...Object.values(context));
  return { create, launch };
}

it("命令解释器启动后，能识别自定义编辑器命令的快速失败", async () => {
  const { launch } = loadFileActions("");
  expect(await launch("exit 1", { windowsHide: true })).toBe(false);
  expect(await launch("exit 0", { windowsHide: true })).toBe(true);
});

it("只在默认或探测到的引擎目录补建规则，重复请求不覆盖已有内容", async () => {
  const home = await fsp.mkdtemp(path.join(os.tmpdir(), "settings-files-"));
  try {
    const { create } = loadFileActions(home);
    const root = path.join(home, ".codex");
    const file = path.join(root, "AGENTS.md");
    expect(await create(null, { providerId: "codex", root })).toMatchObject({ ok: true });
    expect(await fsp.readFile(file, "utf8")).toBe("");
    await fsp.writeFile(file, "existing");
    expect(await create(null, { providerId: "codex", root })).toMatchObject({ ok: true });
    expect(await fsp.readFile(file, "utf8")).toBe("existing");
    expect(await create(null, { providerId: "codex", root: home })).toMatchObject({ ok: false });
    expect(await create(null, { providerId: "__proto__", root })).toMatchObject({ ok: false });
    const custom = path.join(home, "custom");
    await fsp.mkdir(custom);
    expect(await create(null, { providerId: "codex", root: custom })).toMatchObject({ ok: true });
    expect(await fsp.readFile(path.join(custom, "AGENTS.md"), "utf8")).toBe("");
  } finally {
    await fsp.rm(home, { recursive: true, force: true });
  }
});
