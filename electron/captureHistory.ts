import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, statfs, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import type { Box } from "./desktop";
import { DEFAULT_CAPTURE, type CaptureSettings, type HistoryKind } from "./captureSettings";

const compress = promisify(gzip), expand = promisify(gunzip);
const reserve = 1024 ** 3;
type ImageEntry = { id: string; bytes: number; created: number };
type ScreenEntry = ImageEntry & { layout: string; runs: boolean; editBytes: number };
export type PinState = { group: number; title: string; bounds?: Box };
export type PinEntry = ImageEntry & PinState & { split: number; closed?: number };
type Index = {
  screens: ScreenEntry[]; areas: { layout: string; rect: Box }[]; pins: PinEntry[];
  pending?: Pick<ImageEntry,"id" | "bytes">[];
};
export type HistoryInfo = {
  folder: string; revision: string; bytes: number; lowSpace: boolean;
  counts: Record<HistoryKind, number>;
  sizes: Record<Exclude<HistoryKind, "areas">, number>;
  limitBytes: number; pendingBytes: number;
};

/** 统计和淘汰都按同一个图片容量上限计算。 */
function capacityBytes(settings: CaptureSettings) {
  return settings.historyMaxMB * 1024 ** 2;
}

/** 自选父目录也隔离不同实例，避免普通缓存清理扫到自选子目录。 */
export function historyPath(profile: string, folder: string) {
  if (!folder || resolve(folder) === resolve(profile) || resolve(folder) === join(profile,"capture-history")) return join(profile, "capture-history");
  const rel = relative(profile, folder);
  if (!isAbsolute(folder) || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))) throw Error("folder");
  const key = createHash("sha256").update(resolve(profile)).digest("hex").slice(0, 16);
  return join(folder, "CodexFlow-History-" + key);
}

/** 只接受有效矩形，历史文件和渲染进程都不能指定任意窗口尺寸。 */
export function validBox(rect?: Box): rect is Box {
  return !!rect && [rect.x,rect.y,rect.w,rect.h].every(n => Number.isFinite(n) && Math.abs(n) <= 131072) && rect.w > 0 && rect.h > 0;
}

/** 先写临时文件，成功后再替换，写满磁盘时保留原记录。 */
async function atomic(file: string, data: string | Buffer) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(temp, data, { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

/** 整个实例串行提交索引，图片只在写入和翻页时读写。 */
export class CaptureHistory {
  private tail = Promise.resolve();
  constructor(readonly folder: string) {}

  /** 不让一次读写失败影响下一次截图。 */
  private run<T>(action: (index: Index) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => action(await this.index()));
    this.tail = result.then(() => {}, () => {});
    return result;
  }

  /** 仅在自己的目录下操作随机文件名，拒绝链接和路径穿越。 */
  private file(id: string) {
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) throw Error("id");
    return join(this.folder, id + ".cfimg");
  }

  /** 索引只存坐标、顺序和文件信息，不包含桌面像素。 */
  private async index(): Promise<Index> {
    if (!isAbsolute(this.folder)) throw Error("folder");
    await mkdir(this.folder, { recursive:true, mode:0o700 });
    if (!(await lstat(this.folder)).isDirectory()) throw Error("folder");
    const file = join(this.folder,"index.json");
    try {
      const meta = await lstat(file);
      if (!meta.isFile() || meta.size > 64 * 1024 ** 2) throw Error("index");
      const data: Index = JSON.parse((await readFile(file,"utf8")).replace(/^\uFEFF/,""));
      if (![data.screens,data.areas,data.pins,data.pending ?? []].every(Array.isArray)) throw Error("index");
      const ids = new Set<string>();
      for (const item of [...data.screens,...data.pins,...(data.pending ?? [])]) {
        this.file(item.id);
        if (ids.has(item.id)) throw Error("duplicate");
        ids.add(item.id);
        if (!Number.isSafeInteger(item.bytes) || item.bytes <= 0 || item.bytes > 180000000) throw Error("bytes");
      }
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return {screens:[],areas:[],pins:[]};
    }
  }

  /** 容量不足时保留已有文件，不删除旧图给新图腾位置。 */
  private async room(bytes: number) {
    const disk = await statfs(this.folder);
    return disk.bavail * disk.bsize >= reserve + bytes;
  }

  /** 被占用的图片留在待删清单中，下次写入或刷新占用时重试。 */
  private async retryRemoval(data: Index) {
    if (!data.pending?.length) return;
    const failed: typeof data.pending = [];
    for (const item of data.pending) {
      try { await unlink(this.file(item.id)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed.push(item); }
    }
    if (failed.length === data.pending.length) return;
    if (failed.length) data.pending = failed;
    else delete data.pending;
    // 首次提交已生效。若此处写入失败，下次会按文件不存在重新核销。
    await atomic(join(this.folder,"index.json"), JSON.stringify(data)).catch(() => {});
  }

  /** 先持久化待删编号，进程中断也能继续回收，不扫描用户目录。 */
  private async commit(data: Index, removed: ImageEntry[] = [], added?: string) {
    for (const {id,bytes} of removed) (data.pending ??= []).push({id,bytes});
    try { await atomic(join(this.folder,"index.json"), JSON.stringify(data)); }
    catch (error) {
      // 索引未提交时撤回本次新增的图片，避免留下无法从设置清理的文件。
      if (added) await unlink(this.file(added)).catch(() => {});
      throw error;
    }
    await this.retryRemoval(data);
  }

  /** 已关闭的贴图按组限量，跨类别超出容量时先淘汰最旧的历史，保留屏幕上的贴图。 */
  private trim(data: Index, settings: CaptureSettings, capture = false) {
    const removed: ImageEntry[] = [];
    if (capture && settings.historyLimit) removed.push(...data.screens.splice(settings.historyLimit));
    const groups = new Map<number,number>();
    const closed = data.pins.filter(p => p.closed).sort((a,b) => b.closed! - a.closed!);
    const drop = new Set<string>();
    for (const p of closed) {
      const count = (groups.get(p.group) ?? 0) + 1;
      groups.set(p.group,count);
      if (count > settings.pinLimit) drop.add(p.id);
    }
    const capacity = capacityBytes(settings);
    let free = capacity;
    /** 贴图按关闭时间，截图按完成时间排序。 */
    const time = (item: ImageEntry & { closed?:number }) => item.closed ?? item.created;
    const candidates = [...data.screens,...closed].sort((a,b) => time(b) - time(a));
    for (const item of candidates) {
      if (drop.has(item.id)) continue;
      if (item.bytes > capacity) drop.add(item.id);
      else if ((free -= item.bytes) < 0) drop.add(item.id);
    }
    /** 统一回收不再引用的图片文件。 */
    function keep(item: ImageEntry) {
      if (!drop.has(item.id)) return true;
      removed.push(item);
      return false;
    }
    data.pins = data.pins.filter(keep);
    data.screens = data.screens.filter(keep);
    return removed;
  }

  /** 同一显示器布局可直接复用坐标，不兼容的历史仍保留到原显示器重新接入。 */
  pages(layout: string, settings: CaptureSettings) {
    return this.run(async data => ({
      screens: data.screens.filter(s => s.layout === layout).slice(0,settings.historyLimit).map(s => s.id),
      areas: data.areas.filter(a => a.layout === layout && validBox(a.rect)).slice(0,settings.areaLimit).map(a => a.rect),
    }));
  }

  /** 只记录完成输出的截图，禁用截图历史时仍可独立记住选框。 */
  record(settings: CaptureSettings, layout: string, rect: Box | undefined, image?: { id:string; edit:string; pixels:Uint8Array; chunks:Buffer[]; replaces?:string }) {
    return this.run(async data => {
      if (!await this.room(0)) return;
      let added: string | undefined;
      const removed: ImageEntry[] = [];
      if (settings.areaLimit && validBox(rect)) {
        data.areas.unshift({layout,rect:{ x:rect.x,y:rect.y,w:rect.w,h:rect.h }});
        data.areas.splice(settings.areaLimit);
      }
      if (image && settings.historyLimit && image.edit.length <= 16000000) {
        const edit = Buffer.from(image.edit);
        const runs = !!image.chunks.length;
        const payload = await compress(Buffer.concat([edit,...(runs ? image.chunks : [image.pixels])]),{level:1});
        if (payload.length <= capacityBytes(settings) && await this.room(payload.length)) {
          await atomic(this.file(image.id),payload);
          added = image.id;
          const old = data.screens.findIndex(s => s.id === image.replaces);
          if (old >= 0) removed.push(...data.screens.splice(old,1));
          data.screens.unshift({id:image.id,created:Date.now(),bytes:payload.length,layout,runs,editBytes:edit.length});
          removed.push(...this.trim(data,settings,true));
        }
      }
      await this.commit(data,removed,added);
    });
  }

  /** 读取前核对文件类型和长度，不从磁盘加载未登记的内容。 */
  private async bytes(item: ImageEntry) {
    const file = this.file(item.id);
    const meta = await lstat(file);
    if (!meta.isFile() || meta.size !== item.bytes) throw Error("image");
    return readFile(file);
  }

  /** 按稳定编号回看，清理后原编号失效，不会误读下一条。 */
  screen(id: string) {
    return this.run(async data => {
      const item = data.screens.find(s => s.id === id);
      if (!item) throw Error("missing");
      const raw = await expand(await this.bytes(item), {maxOutputLength:180000000});
      if (!Number.isInteger(item.editBytes) || item.editBytes < 1 || item.editBytes >= raw.length) throw Error("edit");
      const pixels = raw.subarray(item.editBytes);
      return { edit:raw.toString("utf8",0,item.editBytes), pixels:item.runs ? Buffer.alloc(0) : pixels, chunks:item.runs ? [pixels] : [] };
    });
  }

  /** 创建和重新编辑时保存成图与已遮挡的无标注副本。 */
  savePin(settings: CaptureSettings, id: string, state: PinState, png: Buffer, original?: Uint8Array) {
    return this.run(async data => {
      if (!settings.pinLimit && !settings.restoreOpenPins) return;
      const bytes = png.length + (original?.length ?? 0);
      if (!await this.room(bytes)) return;
      const old = data.pins.find(p => p.id === id);
      await atomic(this.file(id),original ? Buffer.concat([png,original]) : png);
      const entry = { ...state,id,created:old?.created ?? Date.now(),bytes,split:png.length };
      if (old) Object.assign(old,entry);
      else data.pins.unshift(entry);
      await this.commit(data,[],old ? undefined : id);
    });
  }

  /** 关闭、移动和销毁复用同一条记录，隐藏不改变记录状态。 */
  updatePin(settings: CaptureSettings, id: string, state: PinState, action: "close" | "destroy" | "update") {
    return this.run(async data => {
      const pin = data.pins.find(p => p.id === id);
      if (!pin) return;
      Object.assign(pin,state);
      if (action === "destroy") {
        data.pins = data.pins.filter(p => p !== pin);
        return this.commit(data,[pin]);
      }
      if (action === "close") pin.closed = Date.now();
      await this.commit(data,action === "close" ? this.trim(data,settings) : []);
    });
  }

  /** 启动时只恢复未关闭的贴图，禁用自动恢复时把它们移入普通历史。 */
  startup(settings: CaptureSettings) {
    return this.run(async data => {
      const open = data.pins.filter(p => !p.closed);
      if (settings.restoreOpenPins) return open.map(p => p.id);
      if (open.length) {
        for (const p of open) p.closed = Date.now();
        await this.commit(data,this.trim(data,settings));
      }
      return [];
    });
  }

  /** 读取后标成已打开，连续恢复不会重复命中同一张。 */
  takePin(order: CaptureSettings["pinOrder"], group?: number, openId?: string) {
    return this.run(async data => {
      const pin = openId ? data.pins.find(p => p.id === openId && !p.closed) : data.pins
        .filter(p => p.closed && (!group || p.group === group)).sort((a,b) => b[order]! - a[order]!)[0];
      if (!pin) return;
      const bytes = await this.bytes(pin);
      if (!Number.isInteger(pin.split) || pin.split < 1 || pin.split > bytes.length || !Number.isInteger(pin.group) || pin.group < 1 || pin.group > 101) throw Error("pin");
      if (pin.closed) {
        delete pin.closed;
        await this.commit(data);
      }
      return {pin,png:bytes.subarray(0,pin.split),original:pin.split < bytes.length ? bytes.subarray(pin.split) : undefined};
    });
  }

  /** 修改贴图数量或容量时直接收紧，截图和选区数量在下次写入时生效。 */
  enforce(settings: CaptureSettings) {
    return this.run(async data => {
      const removed = this.trim(data,settings);
      if (removed.length) await this.commit(data,removed);
    });
  }

  /** 确认期间更换目录或新增记录后，旧确认单不能删除新内容。 */
  private revision(data: Index) {
    return createHash("sha256").update(this.folder).update(JSON.stringify(data)).digest("hex");
  }

  /** 清理只操作勾选的类别，与输出目录或聊天附件无关。 */
  clear(kinds: HistoryKind[], revision?: string) {
    return this.run(async data => {
      if (revision !== undefined && revision !== this.revision(data)) throw Error("changed");
      const removed: ImageEntry[] = [];
      const openIds = new Set<string>();
      if (kinds.includes("areas")) data.areas = [];
      if (kinds.includes("screens")) removed.push(...data.screens.splice(0));
      data.pins = data.pins.filter(p => {
        if (!kinds.includes(p.closed ? "pins" : "openPins")) return true;
        if (!p.closed) openIds.add(p.id);
        removed.push(p);
        return false;
      });
      await this.commit(data,removed);
      return {openIds, pending:!!data.pending?.length};
    });
  }

  /** 按索引统计图片大小，未关闭的贴图占用磁盘但不参与历史淘汰。 */
  info(settings: CaptureSettings = DEFAULT_CAPTURE): Promise<HistoryInfo> {
    return this.run(async data => {
      await this.retryRemoval(data);
      const pendingBytes = data.pending?.reduce((sum,item) => sum+item.bytes,0) ?? 0;
      const counts = { screens:data.screens.length, areas:data.areas.length, pins:0, openPins:0 };
      const sizes = { screens:data.screens.reduce((sum,s) => sum+s.bytes,0), pins:0, openPins:0 };
      for (const pin of data.pins) {
        const kind = pin.closed ? "pins" : "openPins";
        counts[kind]++;
        sizes[kind] += pin.bytes;
      }
      return {
        folder:this.folder, revision:this.revision(data), lowSpace:!await this.room(0), counts, sizes,
        bytes:sizes.screens + sizes.pins + sizes.openPins + pendingBytes, pendingBytes, limitBytes:capacityBytes(settings),
      };
    });
  }
}
