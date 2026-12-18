// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Lulu (GitHub: lulu-sk)

// 回放起点必须与前端写入队列实际保留的尾部一致。
export const TERM_WRITE_MAX_PENDING_CHARS = 300_000;

/** 按终端实际保留的尾部恢复模式，不改变下一次接手要用的历史状态。 */
export function createCodexReplaySnapshot(buffer: string, discardedModes?: CodexReplayModes): string {
  // 只去掉历史里完整的状态、光标、设备、背景色和样式查询，保留可能由实时输出补全的末尾。
  buffer = buffer.replace(/(?:\x1b\[|\x9b)(?:\??[56]n|>?0?c|\??\d+\$p)|(?:\x1b\]|\x9d)11;\?(?:\x07|\x1b\\|\x9c)|(?:\x1bP|\x90)\$qm(?:\x1b\\|\x9c)/g, "");
  if (buffer.length <= TERM_WRITE_MAX_PENDING_CHARS) return buffer;
  return Object.assign(new CodexReplayModes(), discardedModes).trim(buffer, 900_000);
}

const MODE_AT_START = /^(?:\x1b\[|\x9b)\?([\d;]{1,64})([hl])/;

/** 完整和跨块的指令只允许恢复同一组模式。 */
function modeGroup(mode: number) {
  if (mode === 47 || mode === 1047 || mode === 1049) return "screen";
  if (mode === 9 || mode === 1000 || mode === 1002 || mode === 1003) return "mouse";
  if (mode === 1006 || mode === 1016) return "encoding";
  if (mode === 2004) return "paste";
}

/** 最多保留引导符和 64 个参数字符，避免未完成的序列无限增长。 */
function partialMode(text: string): string {
  return text.slice(-67).match(/(?:\x1b|(?:\x1b\[|\x9b)(?:\?[\d;]{0,64})?)$/)?.[0] ?? "";
}

/** 只记录已裁掉的全屏和输入模式，不保存正文，也不重放任意控制指令。 */
export class CodexReplayModes {
  // 正数表示开启，负数表示关闭，零表示裁掉的片段没改过该模式。
  private screen = 0;
  private mouse = 0;
  private encoding = 0;
  private paste = 0;
  private partial: string;

  /** 实时指令可能从快照末尾开始，已完整写出的模式不用重复设置。 */
  constructor(snapshot = "") {
    this.partial = partialMode(snapshot);
  }

  /** 裁剪可能把同一条模式指令分到多个输出块。 */
  discard(text: string): void {
    const data = this.partial + text;
    this.partial = partialMode(data);
    for (const match of data.matchAll(/\x1bc|(?:\x1b\[|\x9b)\?([\d;]{1,64})([hl])/g)) {
      // 整屏重置只恢复这四类开关，不重放清屏动作。
      for (const param of (match[1] ?? "1049;1003;1006;2004").split(";")) {
        const mode = Number(param);
        const group = modeGroup(mode);
        if (group) this[group] = match[2] === "h" ? mode : -mode;
      }
    }
  }

  /** 每类只补最后一次切换，避免连续裁剪时累积指令。 */
  private changes(enabled: boolean): string {
    const modes = [this.screen, this.mouse, this.encoding, this.paste].filter(mode => enabled ? mode > 0 : mode < 0);
    return modes.length ? "\x1b[?" + modes.map(Math.abs).join(";") + (enabled ? "h" : "l") : "";
  }

  /** 实时裁剪切开指令时，算出还需交给 discard 的尾部长度，避免重放未知开关或清屏。 */
  liveModeTailLength(chunks: readonly string[], index: number): number {
    if (!this.partial) return 0;
    let start = this.partial;
    for (let i = index; i < chunks.length && start.length < 68; i++) {
      start += chunks[i].slice(0, 68 - start.length);
    }
    if (start.startsWith("\x1bc")) return 1;
    const mode = MODE_AT_START.exec(start);
    return mode ? mode[0].length - this.partial.length : 0;
  }

  /** 只在快照和实时输出之间补齐被裁掉的模式变化。 */
  livePrefix(): string {
    return this.changes(false) + this.changes(true);
  }

  /** 超长回放按实际显示起点补齐模式，普通屏沿用调用方原有的历史上限。 */
  trim(buffer: string, normalLimit = TERM_WRITE_MAX_PENDING_CHARS): string {
    this.discard(buffer.slice(0, -TERM_WRITE_MAX_PENDING_CHARS));
    const tail = buffer.slice(-TERM_WRITE_MAX_PENDING_CHARS);
    const prefix = this.prefix(tail);
    return prefix ? prefix + tail : buffer.slice(-normalLimit);
  }

  /** 只补回放起点的全屏状态。若入口正好跨界，也保留在它之前开启的输入模式。 */
  private prefix(tail: string): string {
    const start = this.partial + tail.slice(0, 68);
    const next = MODE_AT_START.exec(start);
    const entering = next?.[2] === "h" && /(?:^|;)(?:47|1047|1049)(?:;|$)/.test(next[1]);
    if (this.screen <= 0 && !entering) return "";
    const prefix = this.changes(true);
    return next || start.startsWith("\x1bc") ? prefix + this.partial : prefix;
  }
}
