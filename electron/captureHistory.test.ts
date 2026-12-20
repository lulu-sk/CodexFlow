import { randomBytes, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { mkdtemp, readFile, readdir, rm, statfs, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CaptureHistory, historyPath } from "./captureHistory";
import { DEFAULT_CAPTURE as settings } from "./captureSettings";

vi.mock("node:fs/promises",async importOriginal => ({...await importOriginal<typeof import("node:fs/promises")>(),statfs:vi.fn()}));
let root: string, history: CaptureHistory;
const rect = {x:1,y:4,w:40,h:30};
const pin = {group:1,title:"示例",bounds:rect};
const image = {edit:JSON.stringify({shapes:[{type:"rect"}]}),pixels:Buffer.from([3,2,1,255]),chunks:[]};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(),"capture-history-"));
  history = new CaptureHistory(historyPath(root,""));
  vi.mocked(statfs).mockResolvedValue({bsize:4096,bavail:1000000} as Awaited<ReturnType<typeof statfs>>);
});
afterEach(async () => { await rm(root,{recursive:true,force:true}); vi.restoreAllMocks(); });

it("重启后按屏幕布局读取原图和标注，原始像素和分块像素均可回看，选区独立限量",async () => {
  const first=randomUUID(), second=randomUUID();
  const chunks = [Buffer.from([1,2]),Buffer.from([3,1,0,0,0,0])];
  await Promise.all([
    history.record(settings,"a",rect,{...image,id:first}),
    history.record({...settings,areaLimit:1},"a",{...rect,x:2},{...image,id:second,chunks}),
  ]);
  const reloaded = new CaptureHistory(history.folder);
  expect(await reloaded.pages("b",settings)).toEqual({screens:[],areas:[]});
  expect(await reloaded.pages("a",settings)).toEqual({screens:[second,first],areas:[{...rect,x:2}]});
  expect(await reloaded.screen(first)).toEqual(image);
  expect(await reloaded.screen(second)).toEqual({...image,pixels:Buffer.alloc(0),chunks:[Buffer.concat(chunks)]});
  const replacement = randomUUID();
  await reloaded.record({...settings,areaLimit:0,historyLimit:1},"a",rect,{...image,id:replacement,replaces:second});
  expect((await reloaded.pages("a",settings)).screens).toEqual([replacement]);
  expect((await readdir(history.folder)).filter(n=>n.endsWith(".cfimg"))).toHaveLength(1);
  await expect(reloaded.screen(first)).rejects.toThrow("missing");
  await reloaded.clear(["screens"]);
  expect((await reloaded.info()).counts).toMatchObject({areas:1,screens:0});
});

it("同一自选目录下不同实例互相隔离，清除选区和图片不影响文件或附件",async () => {
  const folder=join(root,"store");
  const a=new CaptureHistory(historyPath(join(root,"a"),folder));
  const b=new CaptureHistory(historyPath(join(root,"b"),folder));
  expect(a.folder).not.toBe(b.folder);
  expect(() => historyPath(root,join(root,"Cache"))).toThrow("folder");
  await a.record({...settings,historyLimit:0},"a",rect,{...image,id:randomUUID()});
  await b.record(settings,"a",rect,{...image,id:randomUUID()});
  expect((await a.info()).counts).toMatchObject({areas:1,screens:0});
  const manual = join(a.folder,"manual.png");
  await writeFile(manual,"manual");
  await a.clear(["screens","areas","pins","openPins"]);
  expect((await a.info()).bytes).toBe(0);
  expect(await readFile(manual,"utf8")).toBe("manual");
  expect((await b.info()).counts).toMatchObject({areas:1,screens:1});
});

it("贴图按组保留，重启恢复未关闭的图，关闭可连续找回，销毁不会误删全屏图",async () => {
  const config={...settings,pinLimit:1};
  const ids = [randomUUID(),randomUUID(),randomUUID(),randomUUID()];
  const clock = vi.spyOn(Date,"now");
  for (const [i,id] of ids.entries()) {
    const state={...pin,group:i===2 ? 2 : 1};
    clock.mockReturnValue(100+i);
    await history.savePin(config,id,state,Buffer.from([i]),Buffer.from([9]));
    if (i<3) await history.updatePin(config,id,state,"close");
  }
  expect(await history.startup(config)).toEqual([ids[3]]);
  expect((await history.info()).counts).toMatchObject({pins:2,openPins:1});
  const first = await history.takePin("closed",1);
  expect(first?.pin.id).toBe(ids[1]);
  expect(first?.original).toEqual(Buffer.from([9]));
  expect(first?.png).toEqual(Buffer.from([1]));
  expect(await history.takePin("closed",1)).toBeUndefined();
  await history.record(config,"a",rect,{...image,id:randomUUID()});
  await history.updatePin(config,ids[1],pin,"destroy");
  await history.clear(["pins"]);
  expect((await history.info()).counts).toEqual({screens:1,areas:1,pins:0,openPins:1});
  expect(await history.startup({...config,restoreOpenPins:false})).toEqual([]);
  expect((await history.takePin("closed"))?.pin.id).toBe(ids[3]);
  await history.clear(["openPins"]);
  expect((await history.info()).counts.openPins).toBe(0);
});

it("按实际图片大小区分历史额度和未关闭贴图，恢复时不重复计费",async () => {
  const config = {...settings,historyMaxMB:8};
  const id = randomUUID();
  await history.record(config,"a",rect,{...image,id:randomUUID()});
  const original = (await history.info(config)).bytes;
  expect(original).toBeGreaterThan(0);
  await history.savePin(config,id,pin,Buffer.alloc(80),Buffer.alloc(20));
  await history.updatePin(config,id,pin,"close");
  const closed = await history.info(config);
  expect(closed).toMatchObject({ bytes:original+100, limitBytes:8 * 1024 ** 2, sizes:{screens:original,pins:100,openPins:0} });
  await history.takePin("closed");
  expect(await history.info(config)).toMatchObject({ bytes:closed.bytes, sizes:{screens:original,pins:0,openPins:100} });
  await history.clear(["screens","areas","pins"]);
  expect(await history.info(config)).toMatchObject({ bytes:100, sizes:{screens:0,pins:0,openPins:100} });
});

it("创建顺序和关闭顺序可分别恢复，降低上限时永远按关闭顺序淘汰",async () => {
  const a=randomUUID(), b=randomUUID();
  const clock=vi.spyOn(Date,"now").mockReturnValue(1);
  await history.savePin(settings,a,pin,image.pixels);
  clock.mockReturnValue(2);
  await history.savePin(settings,b,pin,image.pixels);
  await history.updatePin(settings,b,pin,"close");
  clock.mockReturnValue(3);
  await history.updatePin(settings,a,pin,"close");
  expect((await history.takePin("created"))?.pin.id).toBe(b);
  clock.mockReturnValue(4);
  await history.updatePin(settings,b,pin,"close");
  await history.enforce({...settings,pinLimit:1});
  expect((await history.takePin("closed"))?.pin.id).toBe(b);
  expect(await history.takePin("closed")).toBeUndefined();
});

it("容量淘汰按压缩后字节数计算，低空间时不再写入且保留旧图",async () => {
  const config={...settings,historyMaxMB:1};
  const pixels=randomBytes(600000);
  const ids=[randomUUID(),randomUUID()];
  for(const id of ids) await history.record(config,"a",rect,{...image,id,pixels});
  expect((await history.pages("a",settings)).screens).toEqual([ids[1]]);
  vi.mocked(statfs).mockResolvedValue({bsize:4096,bavail:10} as Awaited<ReturnType<typeof statfs>>);
  await history.record(config,"a",rect,{...image,id:randomUUID()});
  await history.savePin(config,randomUUID(),pin,pixels);
  expect(await history.info()).toMatchObject({lowSpace:true,counts:{screens:1,openPins:0}});
  expect((await history.screen(ids[1])).pixels.equals(pixels)).toBe(true);
});

it("确认期间新增记录或其他窗口切换了目录时，旧统计不能用于清理",async () => {
  const before=await history.info();
  await history.record(settings,"a",rect,{...image,id:randomUUID()});
  await expect(history.clear(["screens"],before.revision)).rejects.toThrow("changed");
  const other=new CaptureHistory(join(root,"other"));
  await expect(other.clear(["screens"],before.revision)).rejects.toThrow("changed");
  const current=await history.info();
  expect(current.counts.screens).toBe(1);
  await history.clear(["screens"],current.revision);
  expect((await history.info()).counts).toMatchObject({screens:0,areas:1});
});

it("删除受阻时继续清理其余原图，重启后显示未释放空间，刷新可重试",async () => {
  const id = randomUUID();
  await history.record(settings,"a",rect,{...image,id:randomUUID()});
  await history.record(settings,"a",rect,{...image,id});
  const file = join(history.folder,id+".cfimg");
  const size = (await readFile(file)).length;
  const unlink = fs.unlink;
  const locked = vi.spyOn(fs,"unlink").mockImplementation(async path => {
    if (path === file) throw Object.assign(Error("busy"),{code:"EBUSY"});
    return unlink(path);
  });
  expect((await history.clear(["screens"])).pending).toBe(true);
  expect((await readdir(history.folder)).filter(name=>name.endsWith(".cfimg"))).toEqual([id+".cfimg"]);
  const reopened = new CaptureHistory(history.folder);
  expect(await reopened.info()).toMatchObject({pendingBytes:size,bytes:size,counts:{screens:0}});
  locked.mockRestore();
  expect(await reopened.info()).toMatchObject({pendingBytes:0,bytes:0});
  expect(await readdir(history.folder)).toEqual(["index.json"]);
});

it("未入库的贴图不在清理确认范围内",async () => {
  const saved = randomUUID(), unsaved = randomUUID();
  await history.savePin(settings,saved,pin,image.pixels);
  const {revision} = await history.info();
  vi.mocked(statfs).mockResolvedValue({bsize:4096,bavail:10} as Awaited<ReturnType<typeof statfs>>);
  await history.savePin(settings,unsaved,pin,image.pixels);
  const {openIds} = await history.clear(["openPins"],revision);
  expect([...openIds]).toEqual([saved]);
});

it("索引被改写不能读写目录外的文件",async () => {
  await history.info();
  await writeFile(join(history.folder,"index.json"),JSON.stringify({screens:[{id:"../file",bytes:4}],areas:[],pins:[]}));
  await expect(history.clear(["screens"])).rejects.toThrow("id");
});
