// SPDX-License-Identifier: Apache-2.0
import React, { useState } from "react";
import { ArrowUpRight, CircleDot, LockKeyhole, Move, PenLine, Shield, Square, Type } from "lucide-react";
import { clamp, directions, handlesOf, normRect, resize } from "../../src/features/capture/geometry";

export const tools = { 矩形: Square, 箭头: ArrowUpRight, 画笔: PenLine, 文字: Type, 序号: CircleDot, 遮挡: Shield };

/** 用预览页实际终端的位置作为默认选区，给浮条和右侧面板留出空间。 */
export function defaultArea() {
  const rect = document.querySelector('[data-capture-group="terminal"]')?.getBoundingClientRect();
  const x = innerWidth >= 780 ? Math.round(rect?.x ?? 230) : 18;
  const y = Math.min(112, Math.round(innerHeight * .18));
  const w = innerWidth - x - (innerWidth >= 720 ? 342 : 18);
  return fitArea({ x, y, w: Math.min(rect?.width || w, w), h: Math.min(innerHeight - y - 150, innerHeight * .62) });
}

/** 保证选区在单屏内，宽高使用录屏器支持的偶数像素。 */
export function fitArea(area) {
  const w = clamp(area.w, 64, innerWidth) & ~1, h = clamp(area.h, 64, innerHeight) & ~1;
  return { x: clamp(Math.round(area.x), 0, innerWidth - w), y: clamp(Math.round(area.y), 0, innerHeight - h), w, h };
}

/** 拖动和释放都用相对起点的位置，防止快拖丢失最后一段位移。 */
export function drag(event, change, finish) {
  if (event.button !== 0) return;
  event.stopPropagation();
  event.preventDefault();
  const node = event.currentTarget;
  node.setPointerCapture(event.pointerId);
  /** 在指针离开控件或取消拖动时清理监听。 */
  function end(e) {
    node.removeEventListener("pointermove", change);
    node.removeEventListener("lostpointercapture", end);
    finish?.(e);
  }
  node.addEventListener("pointermove", change);
  node.addEventListener("lostpointercapture", end);
}

/** 在框选和回放中复用矢量标注，坐标相对选区。 */
export function Marks({ marks, area }) {
  return <svg className="rc-marks" viewBox={'0 0 ' + area.w + ' ' + area.h} preserveAspectRatio="none" aria-hidden="true">
    <defs><marker id="rc-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6Z" fill="currentColor" /></marker></defs>
    {marks.map(({ kind, x, y, u, v, text, points }, i) => {
      const r = normRect(x, y, u, v);
      if (kind === "箭头") return <line key={i} x1={x} y1={y} x2={u} y2={v} markerEnd="url(#rc-arrow)" />;
      if (kind === "画笔") return <polyline key={i} points={points} />;
      if (kind === "文字" || kind === "序号") return <g key={i} stroke="none" fill="currentColor">
        {kind === "序号" && <circle cx={x} cy={y} r="14" />}
        <text x={x} y={y + 6} textAnchor={kind === "序号" ? "middle" : "start"} fontWeight="bold" fontSize="18" fill={kind === "序号" ? "white" : "currentColor"}>{text}</text>
      </g>;
      return <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} rx={kind === "遮挡" ? 0 : 3}
        fill={kind === "遮挡" ? "black" : "none"} stroke={kind === "遮挡" ? "none" : "currentColor"} />;
    })}
  </svg>;
}

/** 准备时可挪动选区，录制时仅在选中标注工具后接管鼠标。 */
export function Area({ area, setArea, stage, full, marks, setMarks, tool, caption, done }) {
  const [draft, draw] = useState();
  const { x, y, w, h } = area;
  const preparing = stage === "ready" || stage === "select";
  const movable = preparing && !marks.length && !full && !tool;
  /** 框外重选，框内移动，八个手柄分别控制边角。 */
  function adjust(event, handle) {
    if (!movable) return;
    const startX = event.clientX, startY = event.clientY;
    const bounds = { w: innerWidth, h: innerHeight };
    drag(event, e => {
      const dx = e.clientX - startX, dy = e.clientY - startY;
      const next = handle === "move" ? { ...area, x: x + dx, y: y + dy }
        : handle === "new" ? normRect(startX, startY, e.clientX, e.clientY)
        : resize(area, handle, e.clientX, e.clientY, false, bounds);
      setArea(fitArea(next));
    });
  }
  /** 每次只画一个标注，松手后自动恢复桌面交互。 */
  function paint(event) {
    if (!tool) return adjust(event, "move");
    const a = event.clientX - x, b = event.clientY - y;
    const text = tool === "序号" ? marks.filter(m => m.kind === tool).length + 1 : caption;
    let mark = { kind: tool, x: a, y: b, u: a, v: b, text, points: a + "," + b };
    draw(mark);
    drag(event, e => {
      const u = clamp(e.clientX - x, 0, w), v = clamp(e.clientY - y, 0, h);
      mark = { ...mark, u, v, points: tool === "画笔" ? mark.points + " " + u + "," + v : "" };
      draw(mark);
    }, () => {
      if (["文字", "序号"].includes(tool) || mark.x !== mark.u || mark.y !== mark.v) setMarks([...marks, mark]);
      draw(null);
      done();
    });
  }
  return <>
    {preparing && <div className="rc-outside" style={{ cursor: movable ? "crosshair" : "default" }} onPointerDown={e => adjust(e, "new")} />}
    <div className={'rc-frame ' + stage} style={{ left: x, top: y, width: w, height: h,
      cursor: tool ? "crosshair" : movable ? "move" : "default", pointerEvents: preparing || tool ? "auto" : "none" }} onPointerDown={paint}>
      <Marks area={area} marks={draft ? [...marks, draft] : marks} />
      {preparing && <div className="rc-size" style={{ top: y > 40 ? -35 : 10, left: Math.min(8, innerWidth - x - 162) }}>
        {movable ? <Move /> : <LockKeyhole />}{w} × {h}{full && " · 全屏"}
      </div>}
      {movable && handlesOf(area).map(([hx, hy], i) => <span className="rc-handle" key={i}
        style={{ left: hx - x, top: hy - y, cursor: directions[i] + "-resize" }} onPointerDown={e => adjust(e, directions[i])} />)}
    </div>
  </>;
}
