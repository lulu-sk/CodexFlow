import { execFile, type ChildProcess } from "node:child_process";
import type { Box } from "./desktop";
import { hdrOptions, type HdrSettings } from "./captureSettings";

export type HdrRequest = { box: Box; format?: HdrSettings["hdrFormat"]; overlay?: Uint8Array };
export type SaveHdr = (sender: Electron.WebContents, format: HdrSettings["hdrFormat"], encode: () => Promise<Buffer>) => Promise<boolean>;
/** 仅设置页主动探测，日常截图由助手按当前显示状态决定。 */
export function hasHdr(helper: string): Promise<boolean> {
  if (process.platform !== "win32") return Promise.resolve(false);
  return new Promise(resolve => execFile(helper, ["hdr"], { windowsHide: true, timeout: 3000 }, error => resolve(!error)));
}
/** 只接受一块已捕获的 HDR 屏幕内的物理选区，坐标相对于虚拟桌面。 */
export function checkHdr(request: HdrRequest, monitors: Box[], area: Box) {
  const { box, format, overlay } = request;
  const { x, y, w, h } = box;
  const id = format === undefined ? 0 : hdrOptions.hdrFormat.indexOf(format) + 1;
  if (![x,y,w,h].every(Number.isSafeInteger) || x<0 || y<0 || w<1 || h<1 || w*h>32000000 || x+w>area.w || y+h>area.h ||
      !monitors.some(m => x+area.x>=m.x && y+area.y>=m.y && x+area.x+w<=m.x+m.w && y+area.y+h<=m.y+m.h) ||
      (format!==undefined && !id) || (id===1 && Math.min(w,h)<8) ||
      (overlay!==undefined && (!id || !(overlay instanceof Uint8Array) || overlay.length!==w*h*4))) throw Error("hdr");
  return id;
}
/** 单帧助手的控制请求按序发送，避免快速改变选区时串读响应。 */
export function hdrSession(child: ChildProcess, monitors: Box[], area: Box) {
  let tail = Promise.resolve();
  const replies = child.stderr![Symbol.asyncIterator]();
  let rest: Buffer = Buffer.alloc(0);
  /** 包头和文件可能合并或拆开，保留尚未消费的字节。 */
  async function receive(size: number) {
    const result=Buffer.allocUnsafe(size);
    for (let pos=0;pos<size;) {
      if (!rest.length) {
        const {value,done}=await replies.next();
        if (done || !value.length) throw Error("hdr");
        rest=value;
      }
      const count=Math.min(rest.length,size-pos);
      rest.copy(result,pos,0,count);
      rest=count===rest.length ? Buffer.alloc(0) : rest.subarray(count);
      pos+=count;
    }
    return result;
  }
  /** 每个请求均有超时，助手崩溃后仍可继续复制 SDR。 */
  async function send(request: HdrRequest, id: number) {
    if (!child.stdin?.writable || child.killed || child.exitCode !== null) throw Error("hdr");
    const timer=setTimeout(()=>child.kill(),id ? 90000 : 4000);
    try {
      const {box:{x,y,w,h},overlay}=request;
      const packet=Buffer.alloc(24);
      [id,x,y,w,h,overlay?.length ?? 0].forEach((v,i)=>packet.writeInt32LE(v,4*i));
      child.stdin.write(packet);
      if (overlay) child.stdin.write(overlay);
      const size=(await receive(4)).readInt32LE();
      if (!id && (size===1 || size===2)) return size===2;
      if (!id || size<12 || size>268435456) throw Error("hdr");
      const data=await receive(size);
      if (id===1 ? data.readUInt16BE()!==0xffd8 : id===2 ? data.readUInt16BE()!==0xff0a && data.toString("ascii",4,8)!=="JXL " : data.toString("ascii",4,12)!=="ftypavif") throw Error("hdr");
      return data;
    } finally { clearTimeout(timer); }
  }
  return (request: HdrRequest) => {
    const id=checkHdr(request,monitors,area);
    const reply=tail.then(()=>send(request,id));
    tail=reply.then(()=>{},()=>{});
    return reply;
  };
}
