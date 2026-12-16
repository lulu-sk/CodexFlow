// SPDX-License-Identifier: Apache-2.0
import { connect } from "node:net";

/** 非 Windows 终端通过本机 Node 连接同一协议的本地套接字。 */
async function run() {
  const link = process.env.CF_LINK;
  if (!link || link.length <= 64) throw new Error();
  const args = process.argv.slice(2);
  if (args.length === 2 && args[1] === "-") {
    if (process.stdin.isTTY) throw new Error();
    args[1] = "";
    for await (const chunk of process.stdin.setEncoding("utf8")) args[1] += chunk;
  }
  const socket = connect(link.slice(64));
  socket.setTimeout(42 * 60000, () => socket.destroy());
  socket.write(link.slice(0, 64) + JSON.stringify(args) + "\n");
  let output = "";
  for await (const chunk of socket.setEncoding("utf8")) output += chunk;
  if (!JSON.parse(output).ok) process.exitCode = 1;
  process.stdout.write(output);
}

void run().catch(() => {
  console.error("CodexFlow unavailable. Use a newly opened in-app AI session.");
  process.exitCode = 1;
});
