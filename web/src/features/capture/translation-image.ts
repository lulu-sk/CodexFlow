import type { PinWord } from "../../../../electron/feedback/ocr";
import { joinsWithoutSpace, type Language } from "../../../../electron/feedback/translationLanguages";
import type { Rect } from "./privacy";
import { clamp } from "./geometry";

/** 同行单词还原为句子，分栏、表格之间的大空隙保留。 */
export function translationRows(lines: PinWord[][]) {
  const result: PinWord[]=[];
  for (const line of lines) {
    let row:PinWord|undefined;
    for (const word of line) {
      const text=word.text.replace(/\s+/g," ").trim();
      if (!text || word.w<=0 || word.h<=0) continue;
      const gap=row ? word.x-row.x-row.w : 0;
      // 独立的项目符号、序号、终端提示符保留原色和缩进，不随正文一起擦除。
      if (!row || gap>1.4*Math.max(row.h,word.h) || gap<-Math.min(row.w,word.w)*.5 || /^(?:[>_$#❯»•●▪◆*✓-]+|\d+[.)、])$/.test(row.text)) {
        row={...word,text};
        result.push(row);
      } else {
        row.text+=(gap>word.h*.1 && !joinsWithoutSpace(row.text,text) ? " " : "")+text;
        row.w=Math.max(row.w,word.x+word.w-row.x);
        const bottom=Math.max(row.y+row.h,word.y+word.h);
        row.y=Math.min(row.y,word.y);
        row.h=bottom-row.y;
      }
    }
  }
  return result;
}

/** 同一列的相邻识别框可能互相压住，沿行中心之间的中线分开，并限制可借用的空白。 */
export function translationRegions(rows:PinWord[],width:number,height:number) {
  const regions=rows.map(({x,y,w,h})=>({x,y,w,h,top:0,bottom:height,left:0,right:width}));
  const ordered=[...regions].sort((a,b)=>a.y-b.y);
  for (let i=0;i<ordered.length;i++) {
    const a=ordered[i];
    for (let j=i+1;j<ordered.length;j++) {
      const b=ordered[j];
      if (b.y>a.y+a.h*4) break;
      const distance=b.y+b.h/2-a.y-a.h/2;
      if (Math.abs(distance)<Math.min(a.h,b.h)*.55) {
        const [left,right]=a.x<b.x?[a,b]:[b,a];
        left.right=Math.min(left.right,right.x);
        right.left=Math.max(right.left,left.x+left.w);
      } else if (distance>0 && a.x<b.x+b.w && b.x<a.x+a.w) {
        const middle=Math.round(a.y+a.h/2+distance/2);
        a.bottom=Math.min(a.bottom,Math.max(b.y,middle));
        b.top=Math.max(b.top,Math.min(a.y+a.h,middle));
      }
    }
  }
  for (const box of regions) {
    const end=Math.min(box.y+box.h,box.bottom);
    box.y=Math.max(box.top,box.y);
    box.h=Math.max(1,end-box.y);
    box.w=Math.max(1,Math.min(box.w,box.right-box.x));
  }
  return regions;
}

/** 优先贴在右边，其次左边。放不下时在屏内缩放两份，避开主栏和二级行。 */
export function comparisonRects(area:Rect,bar:{top:number;up:boolean},rect?:Rect) {
  const gap=12;
  if (rect && rect.y>=area.y && rect.y+rect.h<=area.y+area.h && rect.x>=area.x && rect.x+rect.w<=area.x+area.w) {
    const right=rect.x+rect.w+gap, left=rect.x-rect.w-gap;
    if (right+rect.w<=area.x+area.w-4) return [rect,{...rect,x:right}];
    if (left>=area.x+4) return [rect,{...rect,x:left}];
  }
  const above=bar.top-area.y-(bar.up?52:0),below=area.y+area.h-bar.top-(bar.up?38:90);
  const room=Math.max(1,Math.max(above,below)-20);
  const w=(area.w-gap-24)/2;
  const y=above>=below ? area.y+10 : area.y+area.h-room-10;
  return [{x:area.x+12,y,w,h:room},{x:area.x+12+w+gap,y,w,h:room}];
}

/** 从框内主要底色和高反差笔画取样，兼容深浅界面及彩色终端。 */
function palette(data:Uint8ClampedArray,w:number,h:number) {
  const counts=new Map<number,number>();
  let bg=0,max=0;
  const step=4*Math.max(1,Math.ceil(data.length/65536));
  for (let i=0;i<data.length;i+=step) {
    const rgb=(data[i]<<16)|(data[i+1]<<8)|data[i+2];
    const n=(counts.get(rgb)??0)+1;
    counts.set(rgb,n);
    if (n>max) { bg=rgb;max=n; }
  }
  // 渐变背景上，纯色粗体可能比任一底色出现得都多，改用上下边缘的中位色。
  if (max<data.length/step*.42) {
    const edge:number[]=[];
    for (let x=0;x<w;x+=Math.max(1,Math.floor(w/64))) {
      for (const i of [x*4,((h-1)*w+x)*4]) edge.push((data[i]<<16)|(data[i+1]<<8)|data[i+2]);
    }
    bg=edge.sort((a,b)=>a-b)[Math.floor(edge.length/2)];
  }
  // 用亮度差过滤背景的轻微色差。
  const light=(v:number)=>(v>>16)*.299+((v>>8)&255)*.587+(v&255)*.114;
  const base=light(bg);
  let ink=base>145?0:0xffffff,score=0;
  for (const [rgb,count] of counts) {
    const delta=Math.abs(light(rgb)-base);
    const next=delta*Math.min(1,count/Math.max(2,data.length/step/125));
    if (delta>46 && next>score) { ink=rgb;score=next; }
  }
  // 识别框留白不固定，按实际笔画的上下界和覆盖面积估计字号与字重。
  const contrast=Math.abs(light(ink)-base);
  let top=h,bottom=-1,left=w,coverage=0;
  for (let i=0;i<data.length;i+=step) {
    const delta=Math.abs(data[i]*.299+data[i+1]*.587+data[i+2]*.114-base);
    if (delta<contrast*.35) continue;
    const y=Math.floor(i/(w*4));
    left=Math.min(left,i/4%w);
    top=Math.min(top,y);
    bottom=Math.max(bottom,y);
    coverage+=Math.min(1,delta/contrast)*step/4;
  }
  const height=bottom-top+1,valid=height>=h*.32;
  return {bg,ink,left:left<w*.25?left:0,inkHeight:valid?height:h*.8,center:valid?(top+bottom+1)/2:h/2,
    density:valid?coverage/(height*w):0,uniform:max>data.length/step*.6,above:top===0,below:bottom===h-1};
}

/** 逐列用上下两端的底色还原渐变，遇到边框或残留笔画时退回框内主色。 */
function restoreBackground(ctx:OffscreenCanvasRenderingContext2D,x:number,y:number,w:number,h:number,{bg,above,below,uniform}:ReturnType<typeof palette>,top:number,bottom:number) {
  const pad=Math.min(4,Math.ceil(h*.07));
  if (uniform) {
    const start=above?Math.max(top,y-pad):y,end=below?Math.min(bottom,y+h+pad):y+h;
    ctx.fillStyle="#"+bg.toString(16).padStart(6,"0");
    ctx.fillRect(x,start,w,end-start);
    return;
  }
  const image=ctx.getImageData(x,y-pad-1,w,h+2*pad+2);
  const data=image.data,base=[bg>>16,(bg>>8)&255,bg&255];
  // 边缘采样超出图片时不能把透明像素当成黑色背景。
  const near=(i:number)=>data[i+3]===255 && Math.abs(data[i]-base[0])+Math.abs(data[i+1]-base[1])+Math.abs(data[i+2]-base[2])<108;
  for (let col=0;col<w;col++) {
    const a=col*4,b=a+(image.height-1)*w*4;
    const upper=y-pad-1>=top && near(a),lower=y+h+pad<bottom && near(b);
    const start=upper && above?1:pad+1;
    const end=lower && below?image.height-1:image.height-pad-1;
    for (let j=start;j<end;j++) {
      const pixel=a+j*w*4;
      for (let c=0;c<3;c++) {
        const first=upper?data[a+c]:base[c],last=lower?data[b+c]:base[c];
        data[pixel+c]=first+(last-first)*j/(image.height-1);
      }
    }
  }
  ctx.putImageData(image,x,y-pad-1);
}

const words=new Intl.Segmenter(undefined,{granularity:"word"});

/** 按剩余行数平衡词长，避免拆开组合字符或让收尾标点单独起行。 */
export function splitTranslation(text:string,count=2):string[] {
  let best=0;
  const goal=text.length/count;
  for (const {index,segment} of words.segment(text)) {
    if (/^[\p{Pe}\p{Pf}.,!?，。！？、；：]/u.test(segment)) continue;
    if (Math.abs(index-goal)<Math.abs(best-goal)) best=index;
  }
  if (!best) return [text];
  const rest=text.slice(best).trimStart();
  return [text.slice(0,best).trimEnd(),...(count>2?splitTranslation(rest,count-1):[rest])];
}

/** 只借用同色空白，遇到分隔线、图标或下一行文字立即停止。 */
function emptyWidth(ctx:OffscreenCanvasRenderingContext2D,x:number,y:number,w:number,h:number,bg:number,reverse=false) {
  if (w<=0) return 0;
  const pixels=ctx.getImageData(x,y,w,h).data;
  for (let j=0;j<w;j++) {
    for (let k=(reverse?w-1-j:j)*4;k<pixels.length;k+=w*4) {
      if (Math.abs(pixels[k]-(bg>>16))+Math.abs(pixels[k+1]-((bg>>8)&255))+Math.abs(pixels[k+2]-(bg&255))>48) return Math.max(0,j-2);
    }
  }
  return w;
}

/** 只替换发生变化的文字区域，长译文可用右侧同色空白，不能盖住相邻内容。 */
export function paintTranslation(source:ImageBitmap,rows:PinWord[],translations:string[],target:Language) {
  const {width,height}=source;
  const out=new OffscreenCanvas(width,height);
  const ctx=out.getContext("2d",{willReadFrequently:true})!;
  ctx.drawImage(source,0,0);
  const family=target==="ja"?'"Yu Gothic UI"':target==="ko"?'"Malgun Gothic"':target==="zh-Hant"?'"Microsoft JhengHei"':target==="zh-Hans"?'"Microsoft YaHei"':'"Segoe UI"';
  const rtl=["ar","he","fa","ur"].includes(target);
  ctx.direction=rtl?"rtl":"ltr";
  ctx.textAlign=rtl?"right":"left";
  translationRegions(rows,width,height).forEach((row,i)=>{
    const text=translations[i];
    const original=rows[i].text;
    if (text===original) return;
    const x=clamp(Math.floor(row.x),0,width-1), y=clamp(Math.floor(row.y),0,height-1);
    const w=clamp(Math.ceil(row.x+row.w)-x,1,width-x), h=clamp(Math.ceil(row.y+row.h)-y,1,height-y);
    const style=palette(ctx.getImageData(x,y,w,h).data,w,h);
    const {bg,ink,inkHeight,center,density}=style;
    // 相同字重下，汉字、假名和韩文的笔画占比通常比拉丁文字高。
    const denseScript=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(rows[i].text);
    const bold=density>(denseScript ? .36 : style.uniform ? .24 : .29);
    const weight=bold?"bold ":"";
    // 按原文字形反推字号，避免同排的 Name、Settings 因下伸笔画和框高不同而忽大忽小。
    ctx.font=weight+'100px "Segoe UI", sans-serif';
    const src=ctx.measureText(original);
    const measured=Math.max(1,src.actualBoundingBoxAscent+src.actualBoundingBoxDescent);
    const font=Math.round(clamp(inkHeight*100/measured,h*.5,h));
    const mid=denseScript?center:center-Math.max(0,src.actualBoundingBoxDescent)*font/200;
    ctx.font=weight+font+"px "+family+", sans-serif";
    const need=Math.ceil(ctx.measureText(text).width);
    // 短标签两边都有近似等宽的纯色留白且可见边界时，保持按钮内居中。
    const limit=w<5*h ? 2*h : 0;
    const scan=Math.min(row.right-x-w,Math.max(limit,need-w+style.left+4));
    const right=emptyWidth(ctx,x+w,y,scan,h,bg);
    const back=Math.min(limit,x-row.left);
    const pad=right>3 && right<Math.min(scan,limit) ? emptyWidth(ctx,x-back,y,back,h,bg,true) : 0;
    const centered=pad>3 && pad<back && Math.abs(pad-right)<=h*.2;
    const left=centered?x-pad:x+style.left;
    const space=x+w-left+(centered?right:Math.max(0,Math.min(row.right-x-w-4,right)));
    const pitch=Math.ceil(font*1.22);
    let count=1;
    while (count<4 && need>space*count*1.1 && y+h+pitch*count<=row.bottom &&
      emptyWidth(ctx,left,y+h+pitch*(count-1),space,pitch,bg)===space) count++;
    const lines=count>1?splitTranslation(text,count):[text];
    const longest=lines.length===1?need:Math.max(...lines.map(line=>ctx.measureText(line).width));
    const size=Math.max(1,Math.round(font*clamp(space/longest,.68,1)));
    ctx.font=weight+size+"px "+family+", sans-serif";
    restoreBackground(ctx,x,y,w,h,style,row.top,row.bottom);
    ctx.fillStyle="#"+ink.toString(16).padStart(6,"0");
    ctx.save();
    if (centered) ctx.textAlign="center";
    ctx.beginPath();ctx.rect(left,y,space,h+pitch*(lines.length-1));ctx.clip();
    lines.forEach((line,index)=>{
      const {actualBoundingBoxAscent:a,actualBoundingBoxDescent:d}=ctx.measureText(line);
      const baseline=clamp(mid+(a-d)/2,a,h-d);
      ctx.fillText(line,centered?left+space/2:rtl?left+space:left,y+pitch*index+Math.round(baseline),space);
    });
    ctx.restore();
  });
  return out;
}

/** 拼图保留原图和译图的全部内容，标题另占一行，不覆盖截图。 */
export function comparisonImage(source:ImageBitmap,translated:OffscreenCanvas,vertical:boolean,labels:string[]) {
  const w=source.width,h=source.height,head=28,gap=10;
  const width=vertical?w:w*2+gap,height=vertical?(h+head)*2+gap:h+head;
  const scale=Math.min(1,Math.sqrt(32000000/(width*height)),16384/Math.max(width,height));
  const out=new OffscreenCanvas(Math.max(1,Math.floor(width*scale)),Math.max(1,Math.floor(height*scale)));
  const ctx=out.getContext("2d")!;
  ctx.scale(scale,scale);
  ctx.fillStyle="#202329";
  ctx.fillRect(0,0,width,height);
  ctx.font='13px "Microsoft YaHei", sans-serif';
  [source,translated].forEach((image,i)=>{
    const x=vertical?0:i*(w+gap), y=vertical?i*(h+head+gap):0;
    ctx.fillStyle=i?"#7cbcff":"#ecedf1";
    ctx.fillText(labels[i],x+8,y+19,Math.max(1,w-16));
    ctx.drawImage(image,x,y+head);
  });
  return out;
}
