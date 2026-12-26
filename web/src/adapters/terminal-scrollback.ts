// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2025 Lulu (GitHub: lulu-sk, https://github.com/lulu-sk)

import type { Terminal } from "@xterm/xterm";

/** 与 xterm 5.5 的 BufferLine 一致：每格三个整数，默认空格只有宽度 1。升级 xterm 时须重新核对。 */
const CELL = 3;
const BLANK = 1 << 22;
const DELAY_MS = 5000;
const BATCH = 200;
/** 一个周期内被复用或读取的归并行超过此数就推迟：刷屏或反复读取时，刚归并的行马上又要还原。 */
const BUSY_ROWS = 1000;
/** 共享内存开头空出的整数个数，让每一行都不从开头算起。 */
const HEAD = 1;

type Line = { _data: Uint32Array; length: number; isWrapped: boolean };
type Lines = { length: number; maxLength: number; get(index: number): Line | undefined; set(index: number, line: undefined): void; recycle(): Line };
type Buffer = { lines: Lines; ybase: number; ydisp: number; resize(cols: number, rows: number): void; _batchedMemoryCleanup?(): boolean };

/** 从实际保存的格子往回找最后一个字符。xterm 原来从行宽末尾找，对归并过的行会反复越界读取。结果相同。 */
function getTrimmedLength(this: Line): number {
  const data = this._data;
  for (let i = data.length - CELL; i >= 0; i -= CELL)
    if (data[i] & (BLANK - 1)) return i / CELL + (data[i] >>> 22);
  return 0;
}

/** 归并后的行是共享内存中间的一段，xterm 自己分配或裁短的行都从开头算起。 */
const packed = (line: Line) => line._data.byteOffset > 0;

/** 去掉行尾连续的默认空格后还剩多少个整数。带颜色或属性的空格保留。 */
function contentSize({ _data: data }: Line): number {
  let end = data.length;
  while (end && data[end - 3] === BLANK && !data[end - 2] && !data[end - 1]) end -= CELL;
  return end;
}

/** 按原宽度补回行尾空格并恢复独占内存，字符和样式与归并前逐格相同。 */
function restore(line: Line): Line {
  const size = line.length * CELL;
  const data = new Uint32Array(size);
  data.set(line._data);
  for (let i = line._data.length; i < size; i += CELL) data[i] = BLANK;
  line._data = data;
  return line;
}

/** 把一批行搬进同一块内存，不保存行尾的默认空格。 */
function pack(rows: Line[]): void {
  const proto = Object.getPrototypeOf(rows[0]);
  if (proto.getTrimmedLength !== getTrimmedLength) {
    proto.getTrimmedLength = getTrimmedLength;
    // xterm 会把归并过的行当成占用过大。它们由本模块回收，xterm 只整理单独存放的行。
    const { cleanupMemory } = proto;
    proto.cleanupMemory = function (this: Line) { return packed(this) ? 0 : cleanupMemory.call(this); };
  }
  const sizes = rows.map(contentSize);
  let offset = HEAD;
  const store = new Uint32Array(sizes.reduce((sum, size) => sum + size, offset));
  rows.forEach((line, i) => {
    const data = store.subarray(offset, offset += sizes[i]);
    data.set(line._data.subarray(0, sizes[i]));
    line._data = data;
  });
}

/** touched 是本周期复用和还原的行数。raw 判断调用方能否直接使用归并过的行，平时都不能。 */
type Guard = { touched: number; raw?(line: Line, index: number): boolean; read(index: number): Line | undefined };
const guards = new WeakMap<object, Guard>();

/** 在取行和复用旧行的入口还原，并通知稍后重新归并。清屏会换新列表，因此每次归并前都要确认。 */
function guard(buffer: Buffer, changed: () => void): Guard {
  const { lines } = buffer;
  const known = guards.get(lines);
  if (known) return known;
  if (!Object.hasOwn(buffer, "resize")) guardResize(buffer);
  const { get, recycle } = lines;
  const state: Guard = { touched: 0, read: (index) => get.call(lines, index) };
  lines.get = (index) => {
    const line = state.read(index);
    if (!line || !packed(line) || state.raw?.(line, index)) return line;
    state.touched++;
    changed();
    return restore(line);
  };
  lines.recycle = () => {
    state.touched++;
    const line = recycle.call(lines);
    // 旧内容马上被新行覆盖。长度不同时 xterm 会直接换一块内存，不必先还原。
    if (packed(line)) line.length = 0;
    return line;
  };
  guards.set(lines, state);
  return state;
}

/** 清屏和清历史只缩短长度，旧行还留在空出来的位置上。放掉它们，否则会一直占住内存。 */
function dropUnused(lines: Lines, read: Guard["read"]): void {
  for (let i = lines.length; i < lines.maxLength && read(i); i++) lines.set(i, undefined);
  for (let i = lines.maxLength - 1; i >= lines.length && read(i); i--) lines.set(i, undefined);
}

/** 执行 run 期间，符合条件的行不还原，直接交给调用方。 */
function withPacked<T>(lines: Lines | undefined, raw: Guard["raw"], run: () => T): T {
  const state = lines && guards.get(lines);
  if (!state) return run();
  state.raw = raw;
  try { return run(); } finally { state.raw = undefined; }
}

/** 改列数和 xterm 整理内存时让归并过的行保持归并，避免一次还原全部历史造成卡顿。 */
function guardResize(buffer: Buffer): void {
  const { resize, _batchedMemoryCleanup: cleanup } = buffer;
  buffer.resize = (cols, rows) => {
    const state = guards.get(buffer.lines);
    if (!state) return resize.call(buffer, cols, rows);
    const { touched, read } = state;
    // xterm 加宽一行时会从整块内存的开头取数据。先记下新宽度，它就会跳过这些行。
    for (let i = 0; i < buffer.lines.length; i++) {
      const line = read(i);
      if (line && line.length < cols && packed(line)) line.length = cols;
    }
    // 没有折行又放得下的行只会被读长度和改宽度。
    withPacked(buffer.lines, (line, index) => line._data.length <= cols * CELL && !line.isWrapped && !read(index + 1)?.isWrapped,
      () => resize.call(buffer, cols, rows));
    // 改宽是一次性的，不算持续读取，下一轮照常归并。
    state.touched = touched;
  };
  if (cleanup) buffer._batchedMemoryCleanup = () => withPacked(buffer.lines, () => true, () => cleanup.call(buffer));
}

/** 空闲时归并已滚出屏幕的行，内部结构不符时不做任何事。返回的停止函数在终端销毁后调用。 */
export function compactScrollback(term: Terminal): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle = 0;
  let round: Generator<void, void> | undefined;
  let changed = false;
  let stopped = false;
  const normal = (): Buffer | undefined => (term as any)._core?.buffers?.normal;

  /** 归并一轮，每处理完一小批让出一次。 */
  function* compact(): Generator<void, void> {
    const buffer = normal();
    if (typeof buffer?.lines?.recycle !== "function") return;
    const { lines } = buffer;
    const state = guard(buffer, schedule);
    const busy = state.touched > BUSY_ROWS;
    state.touched = 0;
    if (busy) { changed = true; return; }
    dropUnused(lines, state.read);
    // 部分行被还原或滚掉后，剩下的行仍占住整块共享内存。先算出每块里还在用的字节数。
    const used = new Map<ArrayBufferLike, number>();
    for (let i = 0; i < lines.length; i++) {
      const line = state.read(i);
      if (!(line?._data instanceof Uint32Array)) return;
      if (packed(line)) used.set(line._data.buffer, (used.get(line._data.buffer) ?? HEAD * 4) + line._data.byteLength);
    }
    let rows: Line[] = [];
    for (let index = 0; index < lines.length;) {
      for (const end = Math.min(index + BATCH, lines.length); index < end; index++) {
        const line = state.read(index);
        // 每一行都还在用的共享内存不动。
        if (!line || (packed(line) && line._data.buffer.byteLength === used.get(line._data.buffer))) continue;
        // 屏幕上和正在回看的行马上又会读到，不归并，但也不能让它们拖住空出一部分的整块内存。
        // 其余的行不论长短都归并：占满整行的虽然省不下格子，单独留着却会让周围空出来的内存还不回系统。
        const visible = index >= buffer.ybase || (index >= buffer.ydisp && index < buffer.ydisp + term.rows);
        if (!visible) rows.push(line);
        else if (packed(line)) restore(line);
      }
      if (rows.length >= BATCH) {
        pack(rows);
        rows = [];
      }
      yield;
      // 让出期间清屏或重置会换掉整个列表，这一轮作废。
      if (normal() !== buffer || buffer.lines !== lines) { changed = true; return; }
    }
    // 不足一批的新行留到下一轮。来自旧共享内存的行必须搬走，否则那一整块都释放不了。
    if (rows.some(packed)) pack(rows);
  }

  /** 用空闲时间推进当前这一轮，做不完就等下一次空闲。 */
  const advance = (deadline: IdleDeadline) => {
    while (round && deadline.timeRemaining() > 3) if (round.next().done) round = undefined;
    if (round) idle = requestIdleCallback(advance);
    else if (changed) schedule();
  };
  /** 少量持续输出时也按固定间隔归并，不等待终端完全安静。同一时间最多一轮，期间的变化留给下一轮。 */
  const schedule = () => {
    changed = true;
    if (stopped || timer || round) return;
    timer = setTimeout(() => {
      timer = undefined;
      changed = false;
      round = compact();
      idle = requestIdleCallback(advance);
    }, DELAY_MS);
  };
  const { getSelection } = term;
  /** 复制只读折行标记和去掉行尾空格的文字，全选时不必还原全部历史。 */
  term.getSelection = () => withPacked(normal()?.lines, () => true, () => getSelection.call(term));
  term.onWriteParsed(schedule);
  term.onResize(schedule);
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (round) cancelIdleCallback(idle);
    round = undefined;
  };
}
