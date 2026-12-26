// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { once } from "node:events";
import { createRequire } from "node:module";
import type { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Worker } from "node:worker_threads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as pty from "node-pty";

const nodeRequire = createRequire(__filename);
const threads = nodeRequire("node:worker_threads") as typeof import("node:worker_threads");
const workers: Worker[] = [];
const workerPrototype = threads.Worker.prototype;

/** 判断进程是否还在运行。 */
function alive(pid: number): boolean {
  try { return process.kill(pid, 0); } catch { return false; }
}

/** 启动真实命令行终端，用算式结果确认输出，避免把回显的命令当成结果。 */
function open(useConptyDll = false, command: string[] = [], conoutShare?: number) {
  const term = pty.spawn(process.env.ComSpec || "cmd.exe", ["/d", "/q", ...command], { cols: 80, rows: 25, useConptyDll, conoutShare });
  let text = "";
  const exits: Array<[number, number | undefined]> = [];
  term.onData((data) => {
    text += data;
    // 像界面终端一样回应能力查询，否则随包宿主要等满三秒才启动命令行。
    if (data.includes("\x1b[c")) term.write("\x1b[?61;4c");
  });
  // 退出码和信号。输出通道断开时信号是 13，进程自己退出时没有信号。
  const exited = new Promise<[number, number | undefined]>((resolve) => {
    term.onExit(({ exitCode, signal }) => { exits.push([exitCode, signal]); resolve([exitCode, signal]); });
  });
  return {
    term, exited, exits,
    /** 返回目前收到的全部输出。 */
    text: () => text,
    /** 计算 1000 加指定数字，并等待结果出现。 */
    check: async (value: number) => {
      term.write(`set /a 1000+${value}\r`);
      await vi.waitFor(() => expect(text).toContain(String(1000 + value)), { timeout: 10_000 });
    },
    /** 在命令行里启动一个一直运行的子进程，返回它的进程号。 */
    child: async () => {
      term.write(`"${process.execPath}" -e "console.log('child-'+process.pid+'-end');setInterval(()=>{},1000)"\r`);
      await vi.waitFor(() => expect(text).toMatch(/child-\d+-end/), { timeout: 10_000 });
      return Number(/child-(\d+)-end/.exec(text)![1]);
    },
    /** 正常退出命令行。 */
    close: async () => {
      term.write("exit\r");
      expect(await exited).toEqual([0, undefined]);
    },
  };
}

describe.runIf(process.platform === "win32")("node-pty 共用输出转发线程", () => {
  beforeEach(() => {
    workers.length = 0;
    const { Worker: Original } = threads;
    vi.spyOn(threads, "Worker").mockImplementation(function (...args: ConstructorParameters<typeof Worker>) {
      const worker = new Original(...args);
      workers.push(worker);
      return worker;
    } as never);
  });

  afterEach(async () => {
    // 全部终端关闭一秒后线程自行退出，确认没有遗留后再开始下一条用例。
    await vi.waitFor(() => expect(workers.every((worker) => worker.threadId === -1)).toBe(true), { timeout: 10_000 });
    vi.restoreAllMocks();
  });

  it("多个终端只用一条线程，关掉一个不影响其余，全部关闭后线程退出并可重新启动", async () => {
    const terms = [open(), open(), open(true)];
    await Promise.all(terms.map((item, i) => item.check(i + 1)));
    expect(workers).toHaveLength(1);

    await terms[0].close();
    // 关闭前会再等一秒收完剩余输出。
    await delay(1500);
    await Promise.all(terms.slice(1).map((item, i) => item.check(i + 11)));

    const stopped = once(workers[0], "exit");
    for (const item of terms.slice(1)) await item.close();
    await stopped;

    const again = open();
    await again.check(21);
    expect(workers).toHaveLength(2);
    await again.close();
  }, 30_000);

  it("按设置的个数分组，空出的位置给新终端用，一条线程停掉只影响自己那一组，上限不同的终端不混用", async () => {
    const group = [open(false, [], 2), open(true, [], 2), open(false, [], 2)];
    await Promise.all(group.map((item, i) => item.check(i + 1)));
    expect(workers).toHaveLength(2);

    // 第一组空出一个位置，新终端补进去，不另起线程。
    await group[0].close();
    await delay(1500);
    const added = open(false, [], 2);
    await added.check(11);
    expect(workers).toHaveLength(2);

    // 第二组还有空位，但改过设置的终端不能进去。
    const alone = [open(false, [], 1), open(false, [], 1)];
    await Promise.all(alone.map((item, i) => item.check(i + 21)));
    expect(workers).toHaveLength(4);

    await workers[0].terminate();
    expect(await Promise.all([group[1].exited, added.exited])).toEqual([[-1, 13], [-1, 13]]);
    const kept = [group[2], ...alone];
    await Promise.all(kept.map((item, i) => item.check(i + 31)));
    for (const item of kept) await item.close();
  }, 30_000);

  it("单条连接失败或线程内出现异常时，其余终端照常输出，出过异常的线程不再接新终端", async () => {
    const { ConoutConnection } = nodeRequire("node-pty/lib/windowsConoutConnection");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const term = open();
    await term.check(1);

    const broken = new ConoutConnection(`\\\\.\\pipe\\codexflow-missing-${process.pid}`, false);
    const error = await new Promise<Error>((resolve) => { broken.onError(resolve); });
    expect(error.message).toContain("ENOENT");
    broken.dispose();

    workers[0].postMessage(null);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith("Conout worker exception", expect.stringContaining("TypeError")));

    const added = open(true);
    await Promise.all([term.check(2), added.check(3)]);
    expect(workers).toHaveLength(2);
    await Promise.all([term.close(), added.close()]);
  }, 30_000);

  it("线程被强制结束时，尚未就绪的终端立即报告退出，新终端会另起线程", async () => {
    // 暂扣两条连接请求，避免创建第二个终端期间第一个已收到就绪消息。
    const requests = vi.spyOn(workerPrototype, "postMessage").mockImplementation(() => {});
    const terms = [open(), open(true)];
    requests.mockRestore();
    await workers[0].terminate();
    // 命令行还没启动，算启动失败，不算输出中断。
    const exits = await Promise.all(terms.map((item) => item.exited));
    expect(exits.map(([, signal]) => signal)).toEqual([undefined, undefined]);

    const again = open();
    await again.check(1);
    expect(workers).toHaveLength(2);
    await again.close();
  }, 30_000);

  it("线程被强制结束时，使用中的终端报告异常退出，命令行和子进程一并结束", async () => {
    const terms = [open(), open(true)];
    await Promise.all(terms.map((item, i) => item.check(i + 1)));
    const pids = [...terms.map((item) => item.term.pid), ...await Promise.all(terms.map((item) => item.child()))];
    expect(pids.filter(alive)).toEqual(pids);

    await workers[0].terminate();
    expect(await Promise.all(terms.map((item) => item.exited))).toEqual([[-1, 13], [-1, 13]]);
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 10_000 });

    const again = open();
    await again.check(11);
    expect(workers).toHaveLength(2);
    await again.close();
    // 进程真正退出后不会再报一次。
    expect(terms.map((item) => item.exits)).toEqual([[[-1, 13]], [[-1, 13]]]);
  }, 30_000);

  it.each([false, true])("单条连接使用中出错时只结束对应的终端（随包宿主 %s）", async (useConptyDll) => {
    const [broken, kept] = [open(useConptyDll), open(!useConptyDll)];
    await Promise.all([broken.check(1), kept.check(2)]);
    const { _agent: agent } = broken.term as unknown as { _agent: { _conoutSocketWorker: { _conoutPipeName: string } } };
    workers[0].emit("message", { name: agent._conoutSocketWorker._conoutPipeName, error: "模拟读取失败" });
    expect(await broken.exited).toEqual([-1, 13]);
    await vi.waitFor(() => expect(alive(broken.term.pid)).toBe(false), { timeout: 10_000 });
    await kept.check(3);
    expect(workers).toHaveLength(1);
    await kept.close();
  }, 30_000);

  it.each([false, true])("转发给主线程的管道真的断开时，按输出中断上报并结束进程（随包宿主 %s）", async (useConptyDll) => {
    const [broken, kept] = [open(useConptyDll), open(!useConptyDll)];
    await Promise.all([broken.check(1), kept.check(2)]);
    // 不停输出，让转发线程正好写进断开的管道。
    broken.term.write("for /l %i in (1,1,100000) do @echo line-%i\r");
    await vi.waitFor(() => expect(broken.text()).toContain("line-50"), { timeout: 10_000 });
    (broken.term as unknown as { _agent: { outSocket: { destroy(): void } } })._agent.outSocket.destroy();
    expect(await broken.exited).toEqual([-1, 13]);
    await vi.waitFor(() => expect(alive(broken.term.pid)).toBe(false), { timeout: 10_000 });
    await kept.check(3);
    expect(workers).toHaveLength(1);
    await kept.close();
    expect(broken.exits).toHaveLength(1);
  }, 30_000);

  it("管道断开后主线程卡住超过一秒，仍按输出中断上报，只报一次", async () => {
    const broken = open();
    await broken.check(1);
    const { outSocket } = (broken.term as unknown as { _agent: { outSocket: Socket } })._agent;
    // 排在等待退出码的计时之后卡住，让计时器和断线通知同时到期。
    outSocket.once("close", () => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200); });
    outSocket.destroy();
    expect(await broken.exited).toEqual([-1, 13]);
    await vi.waitFor(() => expect(alive(broken.term.pid)).toBe(false), { timeout: 10_000 });
    expect(broken.exits).toHaveLength(1);
  }, 30_000);

  it("连续创建并立即关闭多个终端，不影响保留的终端", async () => {
    const kept = open();
    const quick = Array.from({ length: 6 }, (_, i) => open(i % 2 === 1));
    for (const item of quick) {
      item.term.kill();
      await delay(20);
    }
    await Promise.all(quick.map((item) => item.exited));
    await kept.check(1);
    expect(workers).toHaveLength(1);
    await kept.close();
  }, 30_000);

  it("命令行自己以 -1 退出，或者启动失败时，不带信号，不会被当成输出中断", async () => {
    const term = open();
    await term.check(1);
    term.term.write("exit -1\r");
    expect(await term.exited).toEqual([-1, undefined]);
    for (const useConptyDll of [false, true]) {
      // 工作目录不存在，系统报 267
      const failed = pty.spawn(process.env.ComSpec || "cmd.exe", [], { useConptyDll, cwd: path.join(os.tmpdir(), "codexflow-missing-dir") });
      expect(await new Promise((resolve) => failed.onExit(({ exitCode, signal }) => resolve([exitCode, signal])))).toEqual([267, undefined]);
    }
  }, 30_000);

  it("多个终端同时大量输出并立即退出时，每一行都能收到", async () => {
    const count = 2000;
    const terms = [false, true, false, true].map((dll) => open(dll, ["/c", `for /l %i in (1,1,${count}) do @echo line-%i-end`]));
    await Promise.all(terms.map((item) => item.exited));
    // 进程退出后仍会继续收取剩余输出。
    await vi.waitFor(() => {
      for (const item of terms) expect(new Set(item.text().match(/line-\d+-end/g)).size).toBe(count);
    }, { timeout: 10_000 });
    expect(workers).toHaveLength(1);
  }, 30_000);
});
