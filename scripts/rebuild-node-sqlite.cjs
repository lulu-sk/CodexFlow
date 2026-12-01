// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

const { spawnSync } = require("node:child_process");

const [major, minor] = process.versions.node.split(".").map(Number);
const env = { ...process.env, npm_config_runtime: "node" };
if (major === 24 && minor >= 19 && !env.npm_config_target && !env.npm_config_nodedir) {
  // shortcut: 用同 ABI 的头文件避开回收断言，Node 修复或 SQLite 模块不再使用 ObjectWrap 后移除。https://github.com/nodejs/node/issues/65446
  env.npm_config_target = "24.18.1";
  env.npm_config_build_from_source = "true";
}

const result = spawnSync(process.execPath, [process.env.npm_execpath, "rebuild", "better-sqlite3", ...process.argv.slice(2)], { env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
