import React, { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Move, MoveDiagonal2, RotateCw, X } from "lucide-react";
import { clamp } from "./geometry";
import type { Shape } from "./image";
import { defaults } from "./options";
import { fitTextTip, fontOf, labelRect, turnPoint } from "./objects";

export type LabelShape = Extract<Shape,{type:"text" | "num"}>;
type Action = "move" | "rotate" | "scale" | "tip";
type Props = {
  label: LabelShape; editing: boolean; hover?: boolean; caret?:number;
  update: (value: LabelShape, final?: boolean, resized?: boolean) => void;
  commit: () => void; remove: () => void; wheel: React.WheelEventHandler;
};

/** 文字与标号说明共用输入框，实际字形由画布绘制，编辑时不遮住下层内容。 */
export function Label({ label, editing, hover, caret, update, commit, remove, wheel }: Props) {
  const { t } = useTranslation("capture");
  const input=useRef<HTMLTextAreaElement>(null);
  React.useLayoutEffect(()=>{
    if (editing && caret !== undefined) input.current?.setSelectionRange(caret,caret);
  },[editing,caret]);
  const drag = useRef<{ action:Action; x:number; y:number; start:LabelShape }>();
  const style=label.style ?? defaults;
  const box=labelRect(label);
  const angle=label.type === "text" ? label.angle ?? 0 : 0;
  const tip=editing && label.tip && turnPoint(box,...label.tip,-angle);
  const value=label.type === "text" ? label.text : label.caption ?? "";
  /** 使用拖动开始时的坐标计算，避免高分屏逐次取整。 */
  function begin(e:React.PointerEvent, action:Action) {
    if (e.button) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current={action,x:e.clientX,y:e.clientY,start:label};
  }
  /** 旋转时箭头一起转，缩放仍以文字左上角为起点。 */
  function adjust(e:React.PointerEvent, final=false) {
    const d=drag.current;
    if (!d) return;
    if (final) drag.current=undefined;
    const dx=e.clientX-d.x, dy=e.clientY-d.y, s=d.start;
    const b=labelRect(s), initial=s.style ?? defaults;
    if (d.action === "tip" && s.tip) {
      update({...s,tip:[s.tip[0]+dx,s.tip[1]+dy]},final);
    } else if (s.type === "num") {
      update({...s,offset:[b.x-s.x+dx,b.y+b.h/2-s.y+dy]},final);
    } else if (d.action === "move") {
      update({...s,x:s.x+dx,y:s.y+dy,tip:s.tip && [s.tip[0]+dx,s.tip[1]+dy]},final);
    } else if (d.action === "rotate") {
      const [x,y]=turnPoint(b,b.x,b.y,s.angle ?? 0);
      const u=x-b.x-b.w/2, v=y-b.y-b.h/2;
      let delta=Math.atan2(v+dy,u+dx)-Math.atan2(v,u);
      if (e.shiftKey) delta=Math.round(delta*4/Math.PI)*Math.PI/4;
      update({...s,angle:(s.angle ?? 0)+delta,tip:s.tip && turnPoint(b,...s.tip,delta)},final);
    } else {
      const [x,y]=turnPoint(b,b.x+b.w/2+dx,b.y+b.h/2+dy,-(s.angle ?? 0));
      const ratio=Math.hypot(x-b.x+b.w/2,y-b.y+b.h/2)/Math.hypot(b.w,b.h);
      const size=clamp(Math.round(initial.size*ratio),8,120);
      update(fitTextTip(s,{...s,style:{...initial,size}}),final,size !== initial.size);
    }
  }
  /** 文字箭头可反复开关，端点由画布控制点调整。 */
  function toggleArrow() {
    if (label.type !== "text") return;
    update({...label,tip:label.tip ? undefined : turnPoint(box,box.x+box.w+52,box.y+box.h/2,angle)},true);
  }
  const button="pointer-events-auto absolute grid h-4 w-4 place-items-center rounded-[2px] border border-white bg-blue-600 text-white hover:bg-blue-500";
  return <div data-label={label.type}
    className="pointer-events-none absolute" onWheel={wheel}
    onPointerMove={e => adjust(e)} onPointerUp={e => adjust(e,true)}
    onPointerCancel={() => { if (drag.current) update(drag.current.start,true); drag.current=undefined; }}
    style={{left:box.x,top:box.y,width:box.w,height:box.h,transform:"rotate("+angle+"rad)",
      outline:label.type === "text" ? "1px "+(hover ? "dashed" : "solid")+" black" : hover || editing ? "1px solid white" : undefined,
      outlineOffset:1,boxShadow:label.type==="text" ? "0 0 0 1px white" : undefined}}>
    {editing && label.type === "text" && <div data-label-border className="peer pointer-events-auto absolute -inset-2 cursor-move"
      onPointerDown={e => begin(e,"move")}/>}
    {editing && <textarea ref={input} autoFocus wrap={label.type === "text" ? "soft" : "off"} rows={1} aria-label={t("text")} spellCheck={false}
      maxLength={label.type === "num" ? 1024 : undefined} value={value}
      onChange={e => update(label.type === "text" ? fitTextTip(label,{...label,text:e.target.value}) : {...label,caption:e.target.value})}
      onBlur={e => { if (!(e.relatedTarget instanceof Element && e.relatedTarget.closest("[data-capture-options]"))) commit(); }}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) { e.preventDefault(); commit(); }
      }}
      className="pointer-events-auto absolute inset-0 h-full w-full resize-none select-text overflow-hidden border-0 bg-transparent text-transparent outline-none selection:bg-[#0078d7] selection:text-white"
      style={{font:fontOf(style),padding:"3px 4px",lineBreak:"anywhere",caretColor:"#181818",
        // 给原生插入光标加白边，保留系统闪烁、选区和输入法定位。
        filter:"drop-shadow(1px 0 white) drop-shadow(-1px 0 white) drop-shadow(0 1px white) drop-shadow(0 -1px white)"}}/>}
    {!hover && <div className={editing && label.type==="text" ? "opacity-0 peer-hover:opacity-100 hover:opacity-100 focus-within:opacity-100" : undefined} onMouseDown={e => e.preventDefault()}>
      {tip && <button className={button+" cursor-move"} title={t("moveTip")} style={{left:tip[0]-box.x-8,top:tip[1]-box.y-8}}
        onPointerDown={e => begin(e,"tip")}><Move size={12}/></button>}
      {label.type === "text" && <>
        <button className={button+" -left-2 -top-2 cursor-grab"} title={t("rotateText")} onPointerDown={e => begin(e,"rotate")}><RotateCw size={12}/></button>
        <button className={button+" -right-2 -top-2 !bg-red-600"} title={t("deleteObject")} onClick={remove}><X size={13}/></button>
        <button className={button+" -bottom-2 -left-2"} title={t("arrow")} onClick={toggleArrow}><ArrowUpRight size={13}/></button>
        <button className={button+" -bottom-2 -right-2 cursor-nwse-resize"} title={t("scaleText")} onPointerDown={e => begin(e,"scale")}><MoveDiagonal2 size={12}/></button>
      </>}
      {editing && label.type==="num" && <button className={button+" left-1/2 -translate-x-1/2 cursor-move "+(box.w < 36 ? "-top-7" : "-top-5")} title={t("move")} onPointerDown={e => begin(e,"move")}><Move size={12}/></button>}
    </div>}
  </div>;
}
