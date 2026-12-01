import { describe, expect, it } from "vitest";
import { Readable } from "node:stream";
import readline from "node:readline";
import { readBufferHistoryLines } from "./historyLineReader";

/** 将测试字节切成固定大小的小块，覆盖换行符与多字节字符跨块。 */
function splitChunks(bytes: Buffer, size: number): Buffer[] {
  const chunks: Buffer[] = [];
  for (let index = 0; index < bytes.length; index += size) chunks.push(bytes.subarray(index, index + size));
  return chunks;
}

/** 用与文件读取一致的字节流模式取得 Node 原有的行拆分结果。 */
async function readReferenceLines(chunks: Buffer[]): Promise<string[]> {
  const input = Readable.from(chunks, { objectMode: false }).setEncoding("utf8");
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const result: string[] = [];
  for await (const line of lines) result.push(line);
  return result;
}

describe("历史字节流读行", () => {
  it.each([1, 2, 7, 64])("每块 %i 字节时返回可直接读取原始行的准确位置", async (size) => {
    const bytes = Buffer.from("\uFEFF甲🙂\r\n\r\n乙\r丙\n末尾");
    const actual: Array<{ line: string; offset: number; length: number }> = [];
    await readBufferHistoryLines(Readable.from(splitChunks(bytes, size)), (line, location) => {
      actual.push({ line, ...location }); return true;
    });
    expect(actual.map((entry) => entry.line)).toEqual(["\uFEFF甲🙂", "", "乙", "丙", "末尾"]);
    for (const entry of actual) expect(bytes.subarray(entry.offset, entry.offset + entry.length).toString("utf8")).toBe(entry.line);
    expect(actual.map((entry) => entry.offset)).toEqual([0, 12, 14, 18, 22]);
  });

  it("行预算在拼接大缓冲区前生效，按字节而非字符检查", async () => {
    const input = Readable.from([Buffer.from("中"), Buffer.from("文\n")]);
    await expect(readBufferHistoryLines(input, () => true, { maxLineBytes: 5 })).rejects.toThrow(/预算/);
    expect(input.destroyed).toBe(true);
  });

  it("允许跳过超限记录时仍保留跨块换行和后续记录的实际字节位置", async () => {
    const bytes = Buffer.from("123456789\r\n好\n123456789");
    const input = Readable.from(splitChunks(bytes, 2));
    const records: unknown[] = [];
    await readBufferHistoryLines(input, (line, location) => {
      records.push({ line, ...location });
      return true;
    }, { maxLineBytes: 5, skipOversizedLines: true });
    expect(records).toEqual([
      { line: "", offset: 0, length: 9, terminated: true, oversized: true },
      { line: "好", offset: 11, length: 3, terminated: true },
      { line: "", offset: 15, length: 9, terminated: false, oversized: true },
    ]);
  });
  it.each([1, 2, 3, 7, 64])("每块 %i 字节时保持中文、emoji 和各类换行的完整语义", async (size) => {
    const samples = ["甲🙂\r\n乙\n\n丙\r丁\r\n尾", "\r\r\n\n", "", "末尾\n", "\n\r\n末尾\r"];
    for (const sample of samples) {
      const chunks = splitChunks(Buffer.from(sample), size);
      const expected = await readReferenceLines(chunks);
      const actual: string[] = [];
      await readBufferHistoryLines(Readable.from(chunks), (line) => {
        actual.push(line);
        return true;
      });
      expect(actual).toEqual(expected);
    }
  });

  it("无效 UTF-8 和空缓冲区不会改变换行位置或替换字符", async () => {
    const bytes = Buffer.from([0xe4, 0xb8, 0xad, 0xc2, 10, 0xff, 13, 10]);
    const chunks = splitChunks(bytes, 1).flatMap((chunk) => [Buffer.alloc(0), chunk]);
    const actual: string[] = [];
    await readBufferHistoryLines(Readable.from(chunks), (line) => {
      actual.push(line);
      return true;
    });
    expect(actual).toEqual(await readReferenceLines(chunks));
    expect(actual).toEqual(["中\uFFFD", "\uFFFD"]);
  });

  it("超过读取块的大行只在完整字节到齐后解码，且保留其后的尾行", async () => {
    const largeLine = "x".repeat(1024 * 1024 - 1) + "甲🙂尾";
    const chunks = splitChunks(Buffer.from(`${largeLine}\r\n尾条🙂`), 64 * 1024);
    const actual: string[] = [];
    await readBufferHistoryLines(Readable.from(chunks), (line) => {
      actual.push(line);
      return true;
    });
    expect(actual).toEqual(await readReferenceLines(chunks));
    expect(actual).toEqual([largeLine, "尾条🙂"]);
  });

  it("达到上限后不再处理同一块中的后续行，并关闭读取流", async () => {
    const input = Readable.from([Buffer.from("第一行\n第二行\n第三行\n")]);
    const actual: string[] = [];
    await readBufferHistoryLines(input, (line) => {
      actual.push(line);
      return actual.length < 2;
    });
    expect(actual).toEqual(["第一行", "第二行"]);
    expect(input.destroyed).toBe(true);
  });

  it("底层流失败时拒绝读取并关闭流", async () => {
    const error = new Error("测试读取失败");
    const input = new Readable({
      /** 发出固定读取错误，验证失败不会被当成正常文件结束。 */
      read() {
        this.destroy(error);
      },
    });
    await expect(readBufferHistoryLines(input, () => true)).rejects.toBe(error);
    expect(input.destroyed).toBe(true);
  });

  it("行处理失败时拒绝读取并关闭流", async () => {
    const error = new Error("测试行处理失败");
    const input = Readable.from([Buffer.from("第一行\n第二行\n")]);
    await expect(readBufferHistoryLines(input, () => {
      throw error;
    })).rejects.toBe(error);
    expect(input.destroyed).toBe(true);
  });
});
