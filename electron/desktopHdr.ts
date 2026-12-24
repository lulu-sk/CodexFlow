import { execFile, type ChildProcess } from "node:child_process";
import type { Box } from "./desktop";
import { hdrOptions, type HdrSettings } from "./captureSettings";

export type HdrRequest = { box: Box; format?: HdrSettings["hdrFormat"]; overlay?: Uint8Array };
export type SaveDesktopImage = (sender: Electron.WebContents, format: HdrSettings["hdrFormat"] | "png", encode: () => Promise<Buffer>) => Promise<boolean>;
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
export function desktopSession(child: ChildProcess, monitors: Box[], area: Box) {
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
  /** 命中查询与 HDR 共用现有助手，按请求顺序读完各自的回包。 */
  function send<T>(id: number, {x,y,w,h}: Box, overlay: Uint8Array | undefined, read: () => Promise<T>) {
    const reply=tail.then(async () => {
      if (!child.stdin?.writable || child.killed || child.exitCode !== null) throw Error("capture");
      const timer=setTimeout(()=>child.kill(),id > 0 ? 90000 : 4000);
      try {
        const packet=Buffer.alloc(24);
        [id,x,y,w,h,overlay?.length ?? 0].forEach((v,i)=>packet.writeInt32LE(v,4*i));
        child.stdin.write(packet);
        if (overlay) child.stdin.write(overlay);
        return await read();
      } finally { clearTimeout(timer); }
    });
    tail=reply.then(()=>{},()=>{});
    return reply;
  }
  /** 仅请求桌面内一个像素，助手返回绝对坐标，渲染层只接收桌面相对坐标。 */
  function element({x,y}: Electron.Point) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x<0 || y<0 || x>=area.w || y>=area.h) throw Error("point");
    return send(-1,{x,y,w:0,h:0},undefined,async () => {
      const b=await receive(16);
      const left=b.readInt32LE()-area.x, top=b.readInt32LE(4)-area.y, w=b.readInt32LE(8), h=b.readInt32LE(12);
      if (left<0 || top<0 || left+w>area.w || top+h>area.h || x<left || x>=left+w || y<top || y>=top+h) return;
      return { x:left,y:top,w,h };
    });
  }
  /** 只允许当前 HDR 显示器内的选区。 */
  function hdr(request: HdrRequest) {
    const id=checkHdr(request,monitors,area);
    return send(id,request.box,request.overlay,async () => {
      const size=(await receive(4)).readInt32LE();
      if (!id && (size===1 || size===2)) return size===2;
      if (!id || size<12 || size>268435456) throw Error("hdr");
      const data=await receive(size);
      if (id===1 ? data.readUInt16BE()!==0xffd8 : id===2 ? data.readUInt16BE()!==0xff0a && data.toString("ascii",4,8)!=="JXL " : data.toString("ascii",4,12)!=="ftypavif") throw Error("hdr");
      return data;
    });
  }
  /** 只滚动当前穿透选区，自动模式由原生助手在发送前再次核对鼠标位置。 */
  function wheel(box: Box, step: number, auto: boolean) {
    return send(-2-step-(auto ? 4 : 0),box,undefined,async () => (await receive(4)).readInt32LE() === 1);
  }
  /** 仅复用本次截图的管道，先校验实际桌面边界和回包大小，再分配像素缓冲区。 */
  function strip(box: Box) {
    const { x,y,w,h } = box;
    if (![x,y,w,h].every(Number.isSafeInteger) || w<=0 || h<=0 || w*h>32000000 || x<area.x || y<area.y ||
        x+w>area.x+area.w || y+h>area.y+area.h) throw Error("crop");
    return send(-10,box,undefined,async () => {
      if ((await receive(4)).readInt32LE() !== w*h*4) throw Error("frame");
      return { area:box, pixels:await receive(w*h*4) };
    });
  }
  return { hdr, element, wheel, strip };
}
