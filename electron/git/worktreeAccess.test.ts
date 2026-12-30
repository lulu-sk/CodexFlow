// SPDX-License-Identifier: Apache-2.0
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { isBuiltInAgentProviderId } from "../providers/ids";
import { releaseTerminalAccess, reserveTerminalOpen, reserveWorktreeChange } from "./worktreeAccess";

it("变更只挡住目标目录和下级目录，其他工作区和并行启动不受影响", () => {
  using target = reserveWorktreeChange("demo/app");
  expect(target).toBeDefined();
  expect(reserveTerminalOpen("demo/app")).toBeUndefined();
  expect(reserveTerminalOpen("demo/app/sub")).toBeUndefined();
  using adjacent = reserveTerminalOpen("demo/app-test");
  using another = reserveTerminalOpen("demo/app-test");
  expect(adjacent).toBeDefined();
  expect(another).toBeDefined();
  using other = reserveWorktreeChange("demo/other");
  expect(other).toBeDefined();
});

/** 提取主进程的真实交接入口，不打开终端或用户数据。 */
function openHandler(ptyManager: unknown, valid: (id: string) => boolean) {
  const code = fs.readFileSync("electron/main.ts", "utf8");
  const ast = ts.createSourceFile("main.ts", code, ts.ScriptTarget.Latest, true);
  const entry = ast.statements.find(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && node.expression.expression.getText(ast) === "ipcMain.handle" && ts.isStringLiteral(node.expression.arguments[0])
    && node.expression.arguments[0].text === "pty:open");
  if (!entry) throw new Error("找不到终端启动入口");
  let open!: (event: unknown, args: unknown) => Promise<{ ok?: boolean; id?: string; error?: string }>;
  const context = {
    ipcMain: { handle: (_key: string, handler: typeof open) => { open = handler; } },
    __dirname: ".", path, ptyManager, reserveTerminalOpen, isBuiltInAgentProviderId,
    aiBridge: { valid }, isAppWindowRequest: () => true, BrowserWindow: { fromWebContents: () => null },
    settings: { getSettings: () => ({ terminal: "cmd" }) }, ownership: { tasks: () => [] },
    applyAntigravityKeyToLaunch: async (input: unknown) => input, createCodexModelReader: vi.fn(), releaseWslPtySession: vi.fn(),
  };
  const js = ts.transpileModule(entry.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function(...Object.keys(context), js)(...Object.values(context));
  return open;
}

it("恢复同一历史只允许一次，迟到的旧进程被关闭且不能释放新终端", async () => {
  let finish!: (value: { id: string }) => void;
  const first = new Promise<{ id: string }>(resolve => { finish = resolve; });
  const openWSLConsole = vi.fn().mockReturnValueOnce(first).mockResolvedValue({ id: "current" });
  const close = vi.fn();
  const valid = vi.fn((id: string) => id !== "expired");
  const open = openHandler({ openWSLConsole, close, hasSession: () => true }, valid);
  const event = { sender: { id: 7, isDestroyed: () => false } };
  const args = { winPath: "demo/app", startupCmd: "codex", env: { CODEXFLOW_NOTIFY_PROVIDER_ID: "codex" }, controlResumeId: "sample", controlId: "next" };
  try {
    expect(await open(event, { ...args, controlId: "expired" })).toMatchObject({ ok: false });
    const pending = open(event, { ...args, controlId: "old" });
    await vi.waitFor(() => expect(openWSLConsole).toHaveBeenCalledTimes(1));
    expect(await open(event, args)).toMatchObject({ ok: false });
    valid.mockImplementation(id => id !== "old");
    expect(await open(event, args)).toMatchObject({ id: "current" });
    finish({ id: "late" });
    expect(await pending).toMatchObject({ ok: false, error: "Session ended" });
    expect(close.mock.calls).toEqual([["late"]]);
    expect(await open(event, args)).toMatchObject({ ok: false });
    expect(openWSLConsole).toHaveBeenCalledTimes(2);
    releaseTerminalAccess("current");
    expect(await open(event, args)).toMatchObject({ id: "current" });
  } finally {
    finish({ id: "late" });
    releaseTerminalAccess("current");
  }
});
