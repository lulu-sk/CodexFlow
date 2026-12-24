import { nextPaint, readFrame, type Capture } from "./image";
import { terminalViews } from "./terminal";
import { intersect, isMasked } from "./privacy";

/** 只滚动应用里的单个容器。终端按行滚动，普通列表按像素滚动。 */
export async function stitch(c: Capture, signal: AbortSignal, dialog?: HTMLDialogElement | null): Promise<Capture> {
  signal.throwIfAborted();
  // 切出应用时浏览器可能暂停绘制，取消不应等下一帧。
  const stopped = new Promise<never>((_,reject) => signal.addEventListener("abort",() => reject(signal.reason),{once:true}));
  await Promise.race([nextPaint(),stopped]);
  const r = c.rect;
  // 模态框会让下层页面无法命中。只在同步查找滚动容器时解除模态。
  const modal = dialog?.open;
  let stack: Element[];
  if (modal) dialog.close();
  try {
    stack = document.elementsFromPoint(r.x + r.w / 2, r.y + r.h / 2);
  } finally {
    if (modal) dialog.showModal();
  }
  const panel = stack.find(el => el.hasAttribute("data-capture-group"));
  const screen = panel?.querySelector(".xterm-screen");
  const term = screen ? terminalViews.get(screen) : undefined;
  const node = term ? screen : stack.find(el => panel?.contains(el) && el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY));
  if (!node || !panel) throw Error("scroll");
  const bounds = node.getBoundingClientRect();
  const box = intersect(r, { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height });
  if (!box) throw Error("empty");
  const revision = term?.revision;
  const original = term?.top ?? node.scrollTop;
  const end = term?.bottom ?? node.scrollHeight - node.clientHeight;
  const start = original >= end - .5 ? 0 : original;
  const step = term ? bounds.height / term.rows : 1;
  const stride = Math.floor(box.h / step);
  if (!stride || end <= start || end - start > stride * 50) throw Error("range");
  const sx = c.shot.bitmap.width / c.shot.full.w, sy = c.shot.bitmap.height / c.shot.full.h;
  const w = Math.round(box.w * sx), h = Math.round((box.h + (end - start) * step) * sy);
  if (w * h > 32000000 || h > 16000) throw Error("size");
  const out = new OffscreenCanvas(w, h);
  const ctx = out.getContext("2d")!;
  /** 恢复时也走同一滚动接口。 */
  function scroll(top: number) {
    if (term) term.scroll(top);
    else node!.scrollTo({ top, behavior: "instant" });
  }
  try {
    for (let pos = start; ; pos = Math.min(end, pos + stride)) {
      scroll(pos);
      await Promise.race([nextPaint(),stopped]);
      const frame = await Promise.race([readFrame().then(image => {
        if (signal.aborted) image.close();
        return image;
      }),stopped]);
      try {
        signal.throwIfAborted();
        const cur = node.getBoundingClientRect();
        if (cur.x !== bounds.x || cur.y !== bounds.y || cur.height !== bounds.height || cur.width !== bounds.width ||
          frame.width !== c.shot.bitmap.width || frame.height !== c.shot.bitmap.height || term?.revision !== revision ||
          Math.abs((term?.top ?? node.scrollTop) - pos) > .5) throw Error("changed");
        const offset = Math.round((pos - start) * step * sy);
        ctx.drawImage(frame, box.x * sx, box.y * sy, box.w * sx, box.h * sy, 0, offset, w, Math.ceil(box.h * sy));
      } finally { frame.close(); }
      if (pos === end) break;
    }
    const k = Math.min(innerWidth / w, innerHeight / h, 1);
    const full = { x: 0, y: 0, w: w * k, h: h * k };
    const source = c.shot.units.filter(u => intersect(u.box, box));
    const group = source[0]?.group ?? "terminal";
    const rows = term ? Math.ceil(h / (step * sy)) : 1;
    const units = Array.from({ length: rows }, (_, i) => ({ group, id: group + ":long" + i,
      box: { ...full, y: i * full.h / rows, h: full.h / rows } }));
    // 拼接后旧行号已失效，单独遮挡的行也要继续受保护。
    const groups = source.some(u => isMasked(u,c.privacy)) ? { ...c.privacy.groups, [group]:true } : c.privacy.groups;
    return { ...c, rect: full, shot: { full, bitmap: out.transferToImageBitmap(), long: true, regions: [full], units },
      privacy: { groups, overrides: {} } };
  } finally {
    scroll(original);
    out.width = out.height = 1;
  }
}
