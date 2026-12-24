import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { expect, it } from "vitest";
import { checkHdr, desktopSession } from "./desktopHdr";
import { normalizeCapture } from "./captureSettings";

const area = { x: -100, y: -20, w: 200, h: 120 };
const monitors = [{ ...area, w: 100 }];
const box = { x: 0, y: 10, w: 100, h: 100 };

it("旧配置和无效配置使用兼容分享默认值", () => {
  expect(normalizeCapture({ hdrFormat: "bad" as never })).toMatchObject({ hdrMode: "auto", hdrFormat: "jpg", hdrTone: "auto" });
  expect(normalizeCapture({ hdrMode: "sdr", hdrFormat: "avif" })).toMatchObject({ hdrMode: "sdr", hdrFormat: "avif" });
});

it("负坐标屏幕的选区使用桌面相对坐标，拒绝跨屏、越界和错误图层", () => {
  expect(checkHdr({box,format:"jxl"},monitors,area)).toBe(2);
  for (const x of [-1, 0.1, 1, NaN]) expect(()=>checkHdr({box:{...box,x}},monitors,area)).toThrow();
  expect(()=>checkHdr({box,format:"jpg",overlay:new Uint8Array(10)},monitors,area)).toThrow();
  expect(()=>checkHdr({box,format:"png" as never},monitors,area)).toThrow();
});

it("并发查询与保存顺序执行，处理分片、合包和中途断开", async () => {
  const stdin=new PassThrough(), stderr=new PassThrough();
  const {hdr:call,element,wheel,strip}=desktopSession({stdin,stderr,exitCode:null} as unknown as ChildProcess,monitors,area);
  const packets:number[]=[];
  stdin.on("data",b=>packets.push(b.readInt32LE()));
  for (const x of [-1,0.5,NaN,area.w]) expect(()=>element({x,y:0})).toThrow();
  const detect=call({box}), hit=element({x:15,y:20}), save=call({box,format:"avif"});
  stderr.write(Buffer.from([2,0]));
  await new Promise(resolve=>setImmediate(resolve));
  expect(packets).toEqual([0]);
  stderr.write(Buffer.from([0,0]));
  expect(await detect).toBe(true);
  const avif=Buffer.from("0000ftypavif");
  const region=Buffer.alloc(16);
  [-90,-10,50,40].forEach((n,i)=>region.writeInt32LE(n,4*i));
  stderr.write(Buffer.concat([region,Buffer.from([12,0,0,0]),avif]));
  expect(await hit).toEqual({x:10,y:10,w:50,h:40});
  expect(await save).toEqual(avif);
  expect(packets).toEqual([0,-1,3]);
  stderr.write(Buffer.from([1,0,0,0,0,0,0,0]));
  expect(await wheel(box,0,false)).toBe(true);
  expect(await wheel(box,3,true)).toBe(false);
  expect(packets.slice(-2)).toEqual([-2,-9]);
  expect(()=>strip({...box,x:area.x-1})).toThrow("crop");
  const part = { x:-90,y:-20,w:2,h:1 };
  const frame = strip(part);
  stderr.write(Buffer.from([8,0,0,0,1,2]));
  await new Promise(resolve=>setImmediate(resolve));
  stderr.write(Buffer.from([3,4,5,6,7,8,1,0,0,0]));
  expect(await frame).toEqual({area:part,pixels:Buffer.from([1,2,3,4,5,6,7,8])});
  expect(await wheel(part,1,true)).toBe(true);
  expect(packets.slice(-2)).toEqual([-10,-7]);
  stderr.write(Buffer.alloc(4));
  await expect(strip(part)).rejects.toThrow("frame");
  stderr.write(Buffer.alloc(16));
  expect(await element({x:5,y:5})).toBeUndefined();
  stderr.end(Buffer.from([1]));
  await expect(call({box})).rejects.toThrow();
});
