// SPDX-License-Identifier: Apache-2.0
// 仅随应用内 Claude 的 --settings 加载。无订阅、超时或断连时保留原生交互。
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
try {
  const { CFCTL, CF_LINK } = process.env;
  if (!CFCTL || !CF_LINK) process.exit(0);
  const data = JSON.parse(readFileSync(0, "utf8"));
  if (data.agent_id || data.agent_type || data.tool_input?.answers) process.exit(0);
  const input = JSON.stringify({ event: data.hook_event_name, tool: data.tool_name, input: data.tool_input });
  if (input.length > 8192) process.exit(0);
  const [file, ...args] = CFCTL.endsWith(".exe") ? [CFCTL] : [process.execPath, CFCTL];
  const result = JSON.parse(execFileSync(file, [...args, "claude-input", "-"], {
    input, timeout: 125000, encoding: "utf8", windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
  }));
  if (result.ok && result.response) process.stdout.write(JSON.stringify({ hookSpecificOutput: result.response }));
} catch { /* 撤权后不向引擎返回任何决定。 */ }
