// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

// 总控和场景脚本共用的进程工具。
const { execFileSync } = require("node:child_process");

/** 返回启动程序所需的命令，npm 安装的 .cmd 要经 cmd.exe 运行。 */
const launch = (file, args) => /\.cmd$/i.test(file) ? ["cmd.exe", ["/d", "/c", "call", file, ...args]] : [file, args];

/** 尽力结束整棵进程树。可能失败，调用方不能据此认定进程已退出。 */
function killTree(pid) {
  try { execFileSync("taskkill.exe", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", windowsHide: true, timeout: 10_000 }); } catch {}
}

module.exports = { launch, killTree };
