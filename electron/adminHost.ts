// SPDX-License-Identifier: Apache-2.0
import { createInterface } from "node:readline";
import * as pty from "node-pty";
import { forwardTerminalOutput, type WslConptyHostCommand, type WslConptyHostEvent } from "./wslConptyProtocol";

let terminal: pty.IPty | undefined;
let started = false;

/** 标准输出仅承载逐行消息，终端正文不会进入命令行。 */
function send(message: WslConptyHostEvent | { type: "connected" }): void {
  process.stdout.write(JSON.stringify(message) + "\n");
}

/** 每次授权只能打开一个本地终端。 */
function dispatch(command: WslConptyHostCommand): void {
  if (command.type === "init") {
    if (started) throw new Error("Duplicate terminal launch");
    started = true;
    const options = command.ptyOptions;
    try {
      terminal = pty.spawn(command.file, command.args, options);
    } catch (error) {
      if (!options.useConptyDll) throw error;
      options.useConptyDll = false;
      terminal = pty.spawn(command.file, command.args, options);
    }
    forwardTerminalOutput(terminal, send);
    terminal.onExit(event => send({ type: "exit", ...event }));
    send({
      type: "ready", pid: terminal.pid, process: terminal.process, cols: terminal.cols, rows: terminal.rows,
      backend: options.useConptyDll ? "bundled" : "system", handleFlowControl: terminal.handleFlowControl,
    });
    return;
  }
  if (!terminal) return;
  switch (command.type) {
    case "write": terminal.write(command.data); break;
    case "resize": terminal.resize(command.columns, command.rows); break;
    case "kill": terminal.kill(); break;
    case "pause": terminal.pause(); break;
    case "resume": terminal.resume(); break;
    case "clear": terminal.clear(); break;
    case "flow-control": terminal.handleFlowControl = command.enabled; break;
  }
}

const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", line => {
  try { dispatch(JSON.parse(line)); }
  catch (error) {
    send(terminal ? { type: "diagnostic", message: String(error) } : { type: "init-error", error: String(error) });
  }
});
input.on("close", () => {
  terminal?.kill();
  process.exit();
});
send({ type: "connected" });
