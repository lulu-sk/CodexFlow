import { EventEmitter } from "node:events";
import { utilityProcess } from "electron";
import { afterEach, expect, it, vi } from "vitest";
import { captureText, readCapture, prepareReader } from "./reader";
import { selectableWords } from "./ocr";

vi.mock("electron",()=>({utilityProcess:{fork:vi.fn()}}));
vi.mock("./ocr",()=>({recognize:vi.fn(async()=>"系统识别"),selectableWords:vi.fn(async()=>[])}));
afterEach(()=>{ vi.useRealTimers(); vi.clearAllMocks(); });

/** 模拟子进程异步退出，读写均不触碰真实图片。 */
function reader() {
  const child=Object.assign(new EventEmitter(),{kill:vi.fn(),postMessage:vi.fn()});
  vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
  return child;
}

it("同图文字和位置合并识别，不同图片不串结果，缺位置回退系统，空闲回收不误杀新进程",async()=>{
  vi.useFakeTimers();
  const first=reader(),second=reader();
  prepareReader();
  expect(first.postMessage).not.toHaveBeenCalled();
  const png=Buffer.from([1]);
  const a=readCapture("helper",png,false),b=readCapture("helper",Buffer.from(png),true);
  expect(first.postMessage).toHaveBeenCalledOnce();
  const other=Buffer.from([2]);
  const c=readCapture("helper",other,true);
  const [[left],[right]]=first.postMessage.mock.calls;
  const word={text:"甲",x:1,y:2,w:12,h:12};
  first.emit("message",{id:right.id});
  first.emit("message",{id:left.id,words:[[word]]});
  expect(await Promise.all([a,b,c])).toEqual(["甲",[[word]],[]]);
  expect(selectableWords).toHaveBeenCalledWith("helper",other);
  vi.advanceTimersByTime(60000);
  expect(first.kill).toHaveBeenCalledOnce();
  const next=readCapture("helper",png,false);
  first.emit("exit");
  second.emit("message",{id:second.postMessage.mock.calls[0][0].id,words:[[{...word,text:"丙"}]]});
  expect(await next).toBe("丙");
  await readCapture("helper",png,true);
  expect(second.postMessage).toHaveBeenCalledOnce();
  second.emit("exit");
  vi.advanceTimersByTime(30001);
});

it("复制时保留分栏、段落、英文空格和中文标点",()=>{
  /** 以同一字号放置单词，核对列之间的间距。 */
  const at=(text:string,x:number,y:number)=>({text,x,y,w:15,h:12});
  expect(captureText([[at("打开",0,0),at("文件",16,0),at("。",32,0),at("OK",113,0)],
    [at("Open",0,17),at("file",18,17)],[],[at("确认",0,65)]])).toBe("打开文件。\tOK\nOpen file\n\n确认");
  expect(captureText([["設定","を","開く","。","次","へ"].map((s,i)=>at(s,i*18,0))])).toBe("設定を開く。次へ");
  expect(captureText([["Save",",","then","retry","!"].map((s,i)=>at(s,i*18,0))])).toBe("Save, then retry!");
});

it("模型超时后回退系统，不遗留未完成的识别请求",async()=>{
  vi.useFakeTimers();
  const child=reader();
  const text=readCapture("helper",Buffer.from([1]),false);
  vi.advanceTimersByTime(20000);
  expect(child.kill).toHaveBeenCalledOnce();
  child.emit("exit");
  expect(await text).toBe("系统识别");
});
