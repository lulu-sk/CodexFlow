// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { compactScrollback } from "./terminal-scrollback";

/** 创建两个相同的终端，只归并第二个。 */
function pair(options: ConstructorParameters<typeof Terminal>[0]) {
  const terms = [0, 1].map(() => new Terminal({ rows: 10, scrollback: 1000, windowsMode: true, allowProposedApi: true, ...options }));
  const stop = compactScrollback(terms[1]);
  return { terms, dispose: () => { stop(); for (const term of terms) term.dispose(); } };
}

/** 逐格导出全部行的字符、宽度、颜色和属性。读取会把归并过的行还原。 */
function snapshot(term: Terminal) {
  const buffer = term.buffer.normal;
  return Array.from({ length: buffer.length }, (_, y) => {
    const line = buffer.getLine(y)!;
    return Array.from({ length: line.length }, (_, x) => {
      const cell = line.getCell(x)!;
      return [cell.getChars(), cell.getWidth(), cell.getFgColor(), cell.getBgColor(), cell.isBold(), cell.isUnderline()].join();
    }).join("|") + line.isWrapped;
  });
}

/** 未挂到页面的终端没有选择服务，这里按 xterm 5.5 的取法读取全部历史。 */
function copyAll(term: Terminal) {
  const core = (term as any)._core;
  core._selectionService = { get selectionText() {
    const { lines } = core.buffers.normal;
    return Array.from({ length: lines.length }, (_, y) =>
      (lines.get(y).isWrapped ? "" : "\n") + core.buffers.normal.translateBufferLineToString(y, true)).join("");
  } };
  const text = term.getSelection();
  core._selectionService = undefined;
  return text;
}

const rowsOf = (term: Terminal): any[] => (term as any)._core.buffers.normal.lines._array.filter(Boolean);
const packed = (term: Terminal) => rowsOf(term).filter((line) => line._data.byteOffset).length;
/** 全部行实际占住的内存，共享的同一块只算一次。每块另有管理开销，这里按最少 64 字节算。 */
const memory = (term: Terminal) => [...new Set<ArrayBuffer>(rowsOf(term).map((line) => line._data.buffer))].reduce((sum, block) => sum + block.byteLength + 64, 0);

/** 让两个终端收到相同输出，并等待足够长的时间完成归并。 */
async function feed(terms: Terminal[], text: string, wait = 12_000) {
  for (const term of terms) {
    const done = new Promise<void>((resolve) => term.write(text, resolve));
    await vi.advanceTimersByTimeAsync(100);
    await done;
  }
  await vi.advanceTimersByTimeAsync(wait);
}

/** 改为手动推进空闲任务。batches 是这次空闲够处理的批数，0 表示时间不够。 */
function manualIdle() {
  const queue: IdleRequestCallback[] = [];
  vi.stubGlobal("requestIdleCallback", (run: IdleRequestCallback) => queue.push(run));
  return {
    queue,
    run: (batches = Infinity) => {
      for (const run of queue.splice(0)) run({ didTimeout: false, timeRemaining: () => (batches-- > 0 ? 50 : 2) });
    },
  };
}

describe("终端滚动历史归并", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestIdleCallback", (run: IdleRequestCallback) => { run({ didTimeout: false, timeRemaining: () => 50 }); return 1; });
    vi.stubGlobal("cancelIdleCallback", () => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each([
    ["由 ConPTY 重排", {}],
    ["由 xterm 重排", { windowsPty: { backend: "conpty", buildNumber: 26200 } } as const],
  ])("归并后逐格内容不变，继续写入、改宽和清屏也与未归并时相同：%s", async (_name, options) => {
    const { terms, dispose } = pair({ cols: 80, ...options });
    const lines = Array.from({ length: 1500 }, (_, i) => [
      `普通第${i}行`, `\x1b[44m${" ".repeat(20)}\x1b[0m`, "x".repeat(200), `\x1b[1;4;38;5;${i % 256}m组合e\u0301😀\x1b[0m`, "",
    ][i % 5]).join("\r\n");
    const same = () => expect(snapshot(terms[1])).toEqual(snapshot(terms[0]));
    // 滚出屏幕的行不论长短都归并，不足一批的留到下一轮。
    await feed(terms, lines);
    const idle = packed(terms[1]);
    expect(idle).toBeGreaterThan(rowsOf(terms[1]).length - 10 - 200);
    // 全选复制得到同样的文字，并且不需要还原。
    expect(copyAll(terms[1])).toBe(copyAll(terms[0]));
    expect(copyAll(terms[1])).toContain("普通第1495行");
    expect(packed(terms[1])).toBe(idle);
    same();
    expect(packed(terms[1])).toBe(0);
    // 刚刷过屏时推迟一轮，安静下来再归并。
    await feed(terms, lines, 6_000);
    expect(packed(terms[1])).toBe(0);
    await feed(terms, "");
    expect(packed(terms[1])).toBeGreaterThan(500);
    for (const steps of [[120], [60], [61, 62, 200], [199, 150, 40], [41], [80, 79, 80]]) {
      await feed(terms, `\r\n改宽到${steps}`);
      for (const cols of steps) for (const term of terms) term.resize(cols, 12);
      // 没有折行的短行改宽后仍保持归并。
      expect(packed(terms[1])).toBeGreaterThan(100);
      same();
    }
    await feed(terms, "");
    for (const term of terms) term.clear();
    same();
    for (const term of terms) term.resize(100, 10);
    await feed(terms, lines);
    same();
    dispose();
  });

  it.each([
    ["长短混排", (i: number) => ["短行" + i, "x".repeat(40 + (i * 37) % 60), "", `\x1b[32m颜色${i}\x1b[0m${"字".repeat(i % 40)}`, "y".repeat(85 + i % 30)][i % 5], 0.7],
    ["整行长文本", (i: number) => "z".repeat(96 + i % 5), 1],
    ["代码", (i: number) => "  ".repeat(i % 6) + "const value" + i, 0.5],
  ])("反复改宽、分批回看和持续少量输出后，占用不高于未归并时：%s", async (_name, make, limit) => {
    const { terms, dispose } = pair({ cols: 100, windowsPty: { backend: "conpty", buildNumber: 26200 } });
    const text = (from: number, count: number) => Array.from({ length: count }, (_, i) => make(from + i)).join("\r\n") + "\r\n";
    /** 窗口很窄时大多数行都占满整行，只要求不比原来多。 */
    const check = () => expect(memory(terms[1])).toBeLessThanOrEqual(memory(terms[0]) * (terms[0].cols < 100 ? 1 : limit));
    await feed(terms, text(0, 1500));
    check();
    for (const cols of [70, 100, 30, 100]) {
      for (const term of terms) term.resize(cols, 10);
      await feed(terms, "");
      check();
    }
    // 每次只读一部分，剩下的行不能一直占住整块共享内存。
    for (let k = 0; k < 5; k++) {
      for (let y = k * 200; y < k * 200 + 150; y++) terms[1].buffer.active.getLine(y)?.translateToString();
      await feed(terms, text(k, 30));
      check();
    }
    for (let k = 0; k < 15; k++) await feed(terms, text(k, 90), 5_100);
    await feed(terms, "");
    check();
    // 清掉历史后，空出来的位置不再留着旧行。
    await feed(terms, "\x1b[3J\x1b[2J\x1b[H" + text(0, 3));
    expect(rowsOf(terms[1])).toHaveLength(terms[1].buffer.normal.length);
    check();
    dispose();
  });

  it("空闲时间一直不够时最多等待一轮，销毁后不再排队", async () => {
    const idle = manualIdle();
    const { terms, dispose } = pair({ cols: 80 });
    for (let k = 0; k < 6; k++) {
      await feed(terms, "短行\r\n".repeat(300), 6_000);
      expect(idle.queue).toHaveLength(1);
      idle.run(k % 2);
    }
    expect(idle.queue).toHaveLength(1);
    dispose();
    idle.run();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(idle.queue).toHaveLength(0);
  });

  it.each([
    ["继续输出", (term: Terminal) => term.write("新的输出\r\n".repeat(400))],
    ["清屏", (term: Terminal) => term.clear()],
    ["重置", (term: Terminal) => term.reset()],
    ["改窗口大小", (term: Terminal) => term.resize(60, 30)],
  ])("整理到一半时%s，内容不变，整理完占用不高于未归并时", async (_name, act) => {
    const idle = manualIdle();
    const { terms, dispose } = pair({ cols: 100 });
    const text = Array.from({ length: 1200 }, (_, i) => "短行" + i + "x".repeat(i % 90)).join("\r\n");
    await feed(terms, text, 12_000);
    idle.run(2);
    expect(idle.queue).toHaveLength(1);
    for (const term of terms) act(term);
    await feed(terms, "\r\n之后的输出");
    for (let k = 0; k < 4; k++) { idle.run(); await vi.advanceTimersByTimeAsync(6_000); }
    expect(idle.queue).toHaveLength(0);
    expect(memory(terms[1])).toBeLessThanOrEqual(memory(terms[0]));
    expect(snapshot(terms[1])).toEqual(snapshot(terms[0]));
    dispose();
  });

  it.each([
    // 没有挂到页面的终端不响应回看，直接设置回看位置。
    ["正在回看的行", 0, (term: Terminal) => { (term as any)._core.buffers.normal.ydisp = 199; }],
    ["窗口变高后回到屏幕上的行", 1, () => {}],
  ])("%s不会拖住空出一大半的整块内存", async (_name, taller, act) => {
    const { terms, dispose } = pair({ cols: 100, rows: 40, windowsMode: !taller });
    // 开头 200 行归并在同一块里，读掉前 199 行以后，只剩最后一行还占着它。
    await feed(terms, Array.from({ length: taller ? 240 : 900 }, () => "x".repeat(70)).join("\r\n"));
    const block = rowsOf(terms[1])[199]._data.buffer;
    const holders = () => rowsOf(terms[1]).filter((line) => line._data.buffer === block).length;
    expect(holders()).toBe(200);
    for (const term of terms) term.resize(100, 40 + taller);
    for (let y = 0; y < 199; y++) terms[1].buffer.normal.getLine(y)!.translateToString();
    act(terms[1]);
    expect(holders()).toBe(1);
    await feed(terms, "");
    expect(holders()).toBe(0);
    expect(memory(terms[1])).toBeLessThanOrEqual(memory(terms[0]));
    dispose();
  });
});
