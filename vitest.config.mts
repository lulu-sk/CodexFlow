/// <reference types="vitest" />

import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** 在 Windows 测试中直调同一安装的 Git 主程序，省去每条命令的启动包装。 */
function preferWindowsGitBinary(): void {
  if (process.platform !== "win32" || !process.env.SystemRoot || !process.env.PATH) return;
  const options: ExecFileSyncOptionsWithStringEncoding = {
    encoding: "utf8", windowsHide: true, timeout: 2_000, stdio: ["ignore", "pipe", "pipe"],
  };
  try {
    const wrapper = execFileSync(path.join(process.env.SystemRoot, "System32", "where.exe"), ["git.exe"], options)
      .split(/\r?\n/, 1)[0].trim();
    if (!path.isAbsolute(wrapper) || !/[\\/]cmd[\\/]git\.exe$/i.test(wrapper)) return;
    const bin = path.join(path.dirname(path.dirname(wrapper)), "mingw64", "bin");
    const binary = path.join(bin, "git.exe");
    for (const args of [["version", "--build-options"], ["--exec-path"]]) {
      if (execFileSync(wrapper, args, options) !== execFileSync(binary, args, options)) return;
    }
    process.env.PATH = bin + path.delimiter + process.env.PATH;
  } catch {
    // 自定义安装或匹配失败时，沿用调用者的 Git。
  }
}

preferWindowsGitBinary();

export default defineConfig({
  test: {
    // 真实 Git 集成测试并发会放大进程启动开销，单进程保留原超时下的执行余量。
    minWorkers: 1,
    maxWorkers: 1,
    exclude: [...configDefaults.exclude, "**/.tmp/**", "**/.agents/**"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "web/src"),
      // 单测环境不依赖 Electron 二进制（避免 `electron` 包未下载导致的运行失败）
      "electron": path.resolve(__dirname, "electron/__mocks__/electron.ts"),
    },
  },
});
