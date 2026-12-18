import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { recognize, selectableWords } from "./ocr";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

/** 模拟一次性系统识别进程，分别检查发送的数据和返回顺序。 */
function worker() {
  return Object.assign(new EventEmitter(), {
    spawnfile: "desktop-capture.exe", stdin: new PassThrough(), stdout: new PassThrough(), kill: vi.fn(),
  });
}

it.runIf(process.platform === "win32")("系统回退时并发识别各用独立管道，只去除汉字间的空格", async () => {
  const a = worker(), b = worker();
  const start = vi.mocked(spawn).mockReset()
    .mockReturnValueOnce(a as unknown as ReturnType<typeof spawn>)
    .mockReturnValueOnce(b as unknown as ReturnType<typeof spawn>);
  const text = recognize(a.spawnfile, Buffer.from([10, 20]));
  const words = selectableWords(b.spawnfile, Buffer.from([30]));
  expect(start).toHaveBeenCalledTimes(2);
  expect(a.stdin.read()).toEqual(Buffer.from([0, 2, 0, 0, 0, 10, 20]));
  expect(b.stdin.read()).toEqual(Buffer.from([1, 1, 0, 0, 0, 30]));
  b.stdout.write('[{"text":"B","x":0,"y":1,"w":2,"h":3}]');
  b.emit("close", 0);
  a.stdout.write("示 例 A");
  a.emit("close", 0);
  expect(await words).toEqual([[{ text:"B", x:0, y:1, w:2, h:3 }]]);
  expect(await text).toBe("示例 A");
});
