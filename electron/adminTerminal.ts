// SPDX-License-Identifier: Apache-2.0
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { EventEmitter } from "node:events";
import { IsolatedWslConptyPty } from "./wslConptyProxy";
import type { WslConptyOptions } from "./wslConpty";
import type { WslConptyHostCommand } from "./wslConptyProtocol";
import { quoteWindowsNativeArgument } from "./shells";

type ExternalLaunch = { file: string; args: string; cwd: string; env: NodeJS.ProcessEnv };

/** 使用绝对路径，避免在项目目录搜索同名可执行文件。 */
function executable(file: string): string {
  if (path.isAbsolute(file)) return file;
  const system = path.join(process.env.SystemRoot!, "System32");
  if (file === "powershell.exe") return path.join(system, "WindowsPowerShell", "v1.0", file);
  if (file === "cmd.exe") return path.join(system, file);
  throw new Error("Cannot locate Windows terminal: " + file);
}

/** 等系统授权完成再启动原有的终端握手计时；取消、断线和超时均不回退。 */
function connect(external = false) {
  const dir = __dirname.replace(/([\\/]app\.asar)(?=[\\/])/i, "$1.unpacked");
  const child = spawn(path.join(dir, "terminal-admin.exe"), external ? ["external"] : [], { windowsHide: true, cwd: dir, stdio: ["pipe", "pipe", "ignore"] });
  const host = Object.assign(new EventEmitter(), {
    /** 通过本次授权的私有通道发出指令。 */
    postMessage(message: WslConptyHostCommand | ExternalLaunch) {
      child.stdin.write(JSON.stringify(message) + "\n");
    },
    /** 关闭管道使管理员宿主同步退出。 */
    kill() { return child.kill(); },
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  return new Promise<typeof host>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Administrator terminal authorization timed out"));
      host.kill();
    }, 120_000);
    child.once("error", reject);
    child.stdin.on("error", () => host.kill());
    child.once("close", code => {
      clearTimeout(timer);
      reject(new Error(code === 1223 ? "UAC_CANCELLED" : "Administrator terminal unavailable (" + code + ")"));
      host.emit("exit", code ?? 1);
    });
    lines.on("line", line => {
      try {
        const event = JSON.parse(line);
        if (event.type === "connected") {
          clearTimeout(timer);
          resolve(host);
        } else host.emit("message", event);
      } catch {
        host.kill();
      }
    });
  });
}

/** 内嵌终端复用现有的隔离宿主协议和早期输出缓冲。 */
export async function spawnAdminPty(options: WslConptyOptions) {
  const file = executable(options.file);
  const host = await connect();
  const terminal = new IsolatedWslConptyPty(host, options);
  const ready = terminal.initialize({ ...options, file });
  host.emit("spawn");
  await ready;
  return terminal;
}

/** 外部窗口启动成功才返回；不复用普通权限的 Windows Terminal 窗口。 */
export async function openAdminExternal(file: string, args: string[], cwd: string, env = process.env) {
  const command = executable(file);
  const host = await connect(true);
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => host.kill(), 10000);
      host.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Administrator terminal launch failed"));
      });
      host.once("message", event => event.type === "opened" ? resolve() : reject(new Error(event.error)));
      const parameters = args[2] === "/k" ? args.join(" ") : args.map(quoteWindowsNativeArgument).join(" ");
      host.postMessage({ file: command, args: parameters, cwd, env });
    });
    return { ok: true } as const;
  } catch (error) {
    return { ok: false, error: String(error) } as const;
  } finally {
    host.kill();
  }
}
