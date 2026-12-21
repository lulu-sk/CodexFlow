import React from "react";
import { useTranslation } from "react-i18next";
import { Bold, ChevronDown, Italic, SquareDashed, Type } from "lucide-react";
import type { Tool } from "./image";

export const colors = ["#ff453a", "#ffd60a", "#32d74b", "#0a84ff", "#15171c", "#ffffff"];
export const fonts = {
  text: ["Microsoft YaHei","SimSun","SimHei","KaiTi","FangSong","Segoe UI","Arial","Consolas","Times New Roman"],
  num: ["Microsoft YaHei", "SimSun", "Segoe UI", "Arial"],
  watermark: ["Microsoft YaHei","SimSun","Arial","Consolas"],
};
export const heads = { arrow: ["→", "●→", "—●", "↔", "←", "⇒", "⇔"], num: ["→", "●→", "—●", "⇒", "↔", "—"] };
export const dashes = ["━━━━", "┄┄┄", "······"];
export const formats = ["123", "ABC", "abc"];
export const defaults = {
  width: 3, dash: "━━━━", fill: false, radius: 0, heads: "→", block: 9, brush: false,
  size: 16, font: "Microsoft YaHei", bold: true, italic: false, outline: true, background: false,
  backgroundColor:"#202020", backgroundOpacity:85, outlineColor:"", outlineWidth:0,
  format: "123", start: 1, opacity: 100,
};
export type Style = typeof defaults;

/** 色板和实际绘制共用自动描边色，避免浅色字显示成白色描边。 */
export function outlineColor(style: Style, color: string) {
  if (style.outlineColor) return style.outlineColor;
  const rgb=parseInt(color.slice(1),16);
  return (rgb>>16)*.299+((rgb>>8)&255)*.587+(rgb&255)*.114>165 ? "#202020" : "#ffffff";
}

/** 序号显示与成图保持一致。 */
export function sequence(n: number, format: string) {
  if (format === "123") return String(n);
  let label = "";
  for (let i = n; i > 0; i = Math.floor((i-1)/26)) label = String.fromCharCode(65 + (i-1)%26) + label;
  return format === "ABC" ? label : label.toLowerCase();
}

type Props = {
  tool: Tool; value: Style; color: string; next: number; setColor: (color: string) => void;
  update: (patch: Partial<Style>) => void;
};

/** 允许先输入小于下限的十位数字，失焦时回退到最后一个有效值。 */
function NumberField({ value,min,max,update,decimal }: {value:number;min:number;max:number;update:(n:number)=>void;decimal?:boolean}) {
  const [draft,setDraft] = React.useState<string>();
  return <input type="number" className="w-14 rounded bg-white/10 px-1 py-1" min={min} max={max}
    step={decimal ? .01 : 1} value={draft ?? value} onFocus={e => e.target.select()} onBlur={() => setDraft(undefined)}
    onChange={e => {
      const v=e.target.valueAsNumber;
      setDraft(e.target.value);
      if ((decimal || Number.isInteger(v)) && v >= min && v <= max) update(v);
    }} />;
}

/** 文字前景、描边和底色各自保留颜色与参数，展开时不挤走字体和字号。 */
function TextOptions({value,color,setColor,update}:Props) {
  const {t}=useTranslation("capture");
  const [panel,setPanel]=React.useState<"outline"|"background"|"color">();
  const background=panel==="background",outline=panel==="outline";
  const tint=background ? value.backgroundColor : outline ? outlineColor(value,color) : color;
  const opacity=background ? value.backgroundOpacity : value.opacity;
  /** 改底色或描边参数时立即开启对应效果。 */
  function paint(c:string) {
    if (background) update({background:true,backgroundColor:c});
    else if (outline) update({outline:true,outlineColor:c});
    else setColor(c);
  }
  /** 色板与自定义颜色使用同一个更新入口。 */
  function palette(c:string,set:(v:string)=>void,name:string) {
    return <><input type="color" className="h-6 w-6 cursor-pointer bg-transparent" aria-label={name} value={c} onChange={e=>set(e.target.value)}/>
      {colors.map(v=><button key={v} title={name+" "+v} aria-pressed={v===c} onClick={()=>set(v)} style={{background:v}}
        className="h-5 w-5 rounded-md border border-white/30 hover:scale-110 aria-pressed:ring-2 aria-pressed:ring-blue-400"/>)}</>;
  }
  return <div className="flex flex-col gap-2">
    <div className="flex items-center gap-2">
      {([ ["bold",Bold],["italic",Italic],["outline",Type],["background",SquareDashed] ] as const).map(([key,Icon])=>
        <div className="flex items-center" key={key}>
          <button title={t("opt_"+key)} aria-pressed={value[key]} className="rounded p-1 hover:bg-white/15 aria-pressed:text-blue-400"
            onClick={()=>{update({[key]:!value[key]});setPanel(!value[key] && (key==="outline" || key==="background") ? key : undefined);}}>
            <Icon size={17}/></button>
          {(key==="outline" || key==="background") && <button title={t("opt_"+key)+" · "+t("color")} aria-expanded={panel===key}
            onClick={()=>setPanel(panel===key ? undefined : key)}><ChevronDown size={12}/></button>}
        </div>)}
      <select aria-label={t("opt_font")} className="w-32 rounded bg-[#30333a] p-1" value={value.font} onChange={e=>update({font:e.target.value})}>
        {fonts.text.map(font=>
          <option key={font} style={{fontFamily:font}} value={font}>{font}</option>)}
      </select>
      <label>{t("opt_size")} <NumberField decimal min={8} max={120} value={value.size} update={size=>update({size})}/></label>
      {palette(color,setColor,t("color"))}
      <button title={t("opacity")} aria-expanded={panel==="color"} onClick={()=>setPanel(panel==="color" ? undefined : "color")}>{value.opacity}%</button>
    </div>
    {panel && <div data-text-panel={panel} className="flex items-center gap-2 border-t border-white/20 pt-2">
      {panel!=="color" && <>{t("opt_"+panel)}{palette(tint,paint,t("opt_"+panel))}</>}
      {outline ? <><label className="flex items-center gap-1">{t("opt_width")}<input type="range" min={1} max={16}
        value={value.outlineWidth || Math.max(2,value.size*.22)} onChange={e=>update({outline:true,outlineWidth:e.target.valueAsNumber})}/></label>
        <button onClick={()=>update({outline:true,outlineColor:"",outlineWidth:0})}>{t("autoOutline")}</button></> :
        <label className="flex items-center gap-1">{t("opacity")}<input type="range" min={background ? 0 : 5} max={100} value={opacity}
          onChange={e=>update(background ? {background:true,backgroundOpacity:e.target.valueAsNumber} : {opacity:e.target.valueAsNumber})}/>{opacity}%</label>}
    </div>}
  </div>;
}
/** 当前工具的二级菜单，已画出的标注各自保留当时的参数。 */
export function Options({ tool, value, color, next, setColor, update }: Props) {
  const { t } = useTranslation("capture");
  /** 用数字框兼容方向键微调和直接输入。 */
  function number(key: "width" | "radius" | "size" | "start", min: number, max: number) {
    return <label className="flex items-center gap-1">{t("opt_" + key)}<NumberField key={key} min={min} max={max}
      value={key === "start" ? next : value[key]} update={v => update({[key]:v})}/></label>;
  }
  /** 保留文字说明，便于键盘和读屏使用。 */
  function toggle(key: "bold" | "italic" | "outline" | "background" | "fill" | "brush") {
    return <label className="flex items-center gap-1"><input type="checkbox" checked={value[key]}
      onChange={e => update({ [key]: e.target.checked })}/>{t("opt_" + key)}</label>;
  }
  /** 选项沿用主题色。 */
  function select(key: "format" | "dash" | "heads" | "font", values: string[]) {
    return <select aria-label={t("opt_" + key)} className="rounded bg-[#30333a] p-1" value={value[key]} onChange={e => update({ [key]: e.target.value })}>
      {values.map(v => <option key={v} value={v}>{v}</option>)}
    </select>;
  }
  if (tool === "text") return <TextOptions {...{tool,value,color,next,setColor,update}}/>;
  if (tool === "mosaic") return <>
    {toggle("brush")}{value.brush && number("width", 2, 80)}
    <label className="flex items-center gap-1">{t("strength")}<input type="range" min={3} max={48} value={value.block}
      onChange={e => update({ block: e.target.valueAsNumber })}/>{value.block}</label>
  </>;
  return <>
    {tool === "watermark" && <>{toggle("outline")}{select("font",fonts.watermark)}{number("size",8,120)}</>}
    {tool === "rect" && toggle("fill")}
    {tool === "arrow" && select("heads", heads.arrow)}
    {(["rect","arrow","pen"].includes(tool)) && <>{select("dash", dashes)}{number("width",1,48)}</>}
    {tool === "rect" && number("radius",0,100)}
    {tool === "num" && <>{number("start",1,9999)}{select("format", formats)}{number("size",8,96)}
      {select("font", fonts.num)}{toggle("outline")}{select("heads", heads.num)}</>}
    {tool !== "solid" && !(tool === "rect" && value.fill) && <label className="flex items-center gap-1">{t("opacity")}<input className="w-16" type="range" min={5} max={100} value={value.opacity}
      onChange={e => update({ opacity:e.target.valueAsNumber })}/>{value.opacity}%</label>}
    <input type="color" className="h-6 w-6 cursor-pointer bg-transparent" aria-label={t("color")} value={color} onChange={e => setColor(e.target.value)} />
    {colors.map(c => <button key={c} title={t("color") + " " + c} onClick={() => setColor(c)}
      className={"h-4 w-4 rounded-full border " + (color === c ? "scale-110 border-white" : "border-white/25 hover:scale-110")}
      style={{ background: c }}/>) }
  </>;
}
