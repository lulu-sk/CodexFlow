// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { expect, it, vi } from "vitest";
import { spawnAdminPty, openAdminExternal } from "./adminTerminal";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
vi.mock("electron", () => ({ utilityProcess: {} }));

it.each(["internal", "external"])("系统拒绝授权时 %s 不发送启动信息，也不重试", async mode => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const launch = vi.mocked(spawn).mockReset().mockReturnValue(child as unknown as ReturnType<typeof spawn>);
  const file = process.execPath;
  const request = mode === "internal"
    ? spawnAdminPty({ file, args: [], ptyOptions: {} })
    : openAdminExternal(file, [], process.cwd());
  child.emit("close", 1223);
  await expect(request).rejects.toThrow("UAC_CANCELLED");
  expect(launch).toHaveBeenCalledTimes(1);
  expect(child.stdin.readableLength).toBe(0);
  child.stdout.end();
});
