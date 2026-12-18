import { expect, it } from "vitest";
import { captureName, normalizeCapture } from "../../../../electron/captureSettings";
import { classify } from "../../../../electron/feedback/ocr";
import { scrollOffset } from "./desktop-scroll";
import { defaults, outlineColor, sequence } from "./options";
import { comparisonRects, splitTranslation, translationRegions, translationRows } from "./translation-image";
import { formulaText, tableText } from "./pin-image";
import { hoverStack, wheelRect, directions, edge, handlesOf, outsideEdge, resize } from "./geometry";
import { captionLine, hits, constrain, control, handles, textLeader, textRows, translateShape, turnPoint } from "./objects";
import { defaultPrivacy, isMasked, toggleGroup, type Unit } from "./privacy";
import { dimensions, ordered, protectedLayers, type Capture, type Shape } from "./image";

const full = { x: 0, y: 0, w: 800, h: 600 };
const rect = { x: 10, y: 20, w: 200, h: 100 };

it("新配置默认按本地时间命名并保留原始像素，已选的固定名称和缩小选项保留",()=>{
  expect(normalizeCapture()).toMatchObject({saveFolder:"",datedName:true,resolution:"native",historyLimit:8});
  expect(normalizeCapture({datedName:false,resolution:"ui",historyLimit:0})).toMatchObject({datedName:false,resolution:"ui",historyLimit:0});
  expect(normalizeCapture({historyLimit:99 as never}).historyLimit).toBe(8);
  expect(normalizeCapture({saveFolder:"invalid\0folder"}).saveFolder).toBe("");
  expect(captureName(false)).toBe("Capture.png");
  expect(captureName(true,new Date(2026,0,2,3,4,5))).toBe("CodexFlow_2026-01-02_03-04-05.png");
});

it("同一行的识别块按词距组合，保留隔开的栏位和坐标",()=>{
  const word={x:12,y:8,w:30,h:12,text:"File"};
  expect(translationRows([[word,{...word,x:46,text:"path"},{...word,x:120,text:"状态"}]])).toEqual([
    {...word,w:64,text:"File path"},{...word,x:120,text:"状态"}]);
  expect(word.w).toBe(30);
  expect(translationRows([["設定","を","開く","。"].map((text,i)=>({...word,x:i*34,text}))])[0].text).toBe("設定を開く。");
});

it("标号和提示符不合并到正文，同列上下框相交时互不覆盖",()=>{
  const label={x:4,y:10,w:16,h:20,text:"1."};
  const title={...label,x:23,w:90,text:"First"};
  const next={...title,y:26,text:"Second"};
  const side={...title,x:162,text:"Status"};
  const rows=translationRows([[label,title,side],[{...label,y:26,text:">_"},next]]);
  expect(rows.map(r=>r.text)).toEqual(["1.","First","Status",">_","Second"]);
  const regions=translationRegions(rows,300,80);
  expect(regions[1]).toMatchObject({right:162,bottom:28,h:18});
  expect(regions[4]).toMatchObject({top:28,y:28,h:18});
  expect(regions[2].h).toBe(20);
});

it("窄栏优先在词间换行，不拆组合字符或单个长词",()=>{
  expect(splitTranslation("Open the settings")).toEqual(["Open the","settings"]);
  expect(splitTranslation("éclair")).toEqual(["éclair"]);
  expect(splitTranslation("打开设置").join("")).toBe("打开设置");
  expect(splitTranslation("one two three four five six",3).join(" ")).toBe("one two three four five six");
  expect(splitTranslation("打开，重试").some(line=>line.startsWith("，"))).toBe(false);
});

it("对照图优先贴右，靠边改贴左，全屏缩小避让两行工具栏",()=>{
  const bar={top:500,up:true};
  expect(comparisonRects(full,bar,rect)[1].x).toBe(222);
  expect(comparisonRects(full,bar,{...rect,x:600})[1].x).toBe(388);
  const [a,b]=comparisonRects(full,bar,full);
  expect(a.x+a.w).toBeLessThan(b.x);
  expect(b.x+b.w).toBeLessThan(full.w);
  expect(b.y+b.h).toBeLessThan(bar.top-46);
});

it("自动描边跟随字色切换明暗，手选颜色优先", () => {
  expect(outlineColor(defaults,"#ffffff")).toBe("#202020");
  expect(outlineColor(defaults,"#15171c")).toBe("#ffffff");
  expect(outlineColor({...defaults,outlineColor:"#0a84ff"},"#ffffff")).toBe("#0a84ff");
});

it("贴边换行保留空行和原始光标位置，不拆开组合字符", () => {
  const input="甲乙丙\n\n🙂é一";
  const rows=textRows(input,2,s=>Array.from(s.normalize()).length);
  expect(rows).toEqual([{text:"甲乙",start:0},{text:"丙",start:2},{text:"",start:4},
    {text:"🙂é",start:5},{text:"一",start:9}]);
  for (const row of rows) expect(input.slice(row.start,row.start+row.text.length)).toBe(row.text);
});

it("旧配置缺项保持反馈全遮、输入框不遮，部分揭开后整类恢复全遮", () => {
  const settings = normalizeCapture();
  expect(settings.shortcuts).toEqual({ insert:null,feedback:null,pin:null });
  expect(normalizeCapture({ shortcuts:{ ...settings.shortcuts,pin:"Ctrl+2" } }).shortcuts.pin).toBe("Ctrl+2");
  expect(normalizeCapture({ shortcuts:{ ...settings.shortcuts,pin:null } }).shortcuts.pin).toBeNull();
  expect(normalizeCapture({ shortcuts:{ ...settings.shortcuts,pin:"Ctrl+Alt+F8" } }).shortcuts.pin).toBe("Ctrl+Alt+F8");
  const p = defaultPrivacy("feedback", settings);
  const units: Unit[] = [0, 1].map(i => ({ box: rect, id: "terminal:" + i, group: "terminal" }));
  expect(Object.values(p.groups).every(Boolean)).toBe(true);
  expect(Object.values(defaultPrivacy("input", settings).groups).some(Boolean)).toBe(false);
  p.overrides[units[0].id] = false;
  expect(units.map(u => isMasked(u, p))).toEqual([false, true]);
  const restored = toggleGroup(p, units, "terminal");
  expect(restored.overrides).toEqual({});
  expect(restored.groups.terminal).toBe(true);
  expect(toggleGroup(restored, units, "terminal").groups.terminal).toBe(false);
});

it("拖边和拖角保持对边，锁定比例不越界", () => {
  expect(edge(rect, 10, 70)).toBe("w");
  expect(edge(rect, 210, 120)).toBe("se");
  expect(resize(rect, "w", 5, 60, false, full)).toEqual({ ...rect, x: 5, w: 205 });
  expect(resize(rect, "se", 940, 650, true, full)).toEqual({ ...rect, w: 790, h: 395 });
});

it("每个控制点只移动对应边，越过对边可翻转，外部拖动选取相邻边角", () => {
  const nodes = handlesOf(rect);
  expect(nodes).toEqual([[10,20],[110,20],[210,20],[210,70],[210,120],[110,120],[10,120],[10,70]]);
  nodes.forEach(([x,y],i) => {
    expect(edge(rect,x,y)).toBe(directions[i]);
    expect(resize(rect,directions[i],x,y,false,full)).toEqual(rect);
  });
  expect(resize(rect,"se",240,140,false,full)).toEqual({x:10,y:20,w:230,h:120});
  expect(resize(rect,"w",260,130,false,full)).toEqual({x:210,y:20,w:50,h:100});
  expect(resize(rect,"nw",250,180,true,full)).toEqual({x:210,y:120,w:40,h:20});
  expect(outsideEdge(rect,2,110)).toBe("w");
  expect(outsideEdge(rect,220,140)).toBe("se");
});

it("移动粘贴图和曲线不改变历史，箭头中点与曲线经过的点一致", () => {
  const image: Shape = { type:"image",box:rect,bitmap:{} as ImageBitmap };
  expect(handles(image)).toEqual(handlesOf(rect));
  expect(translateShape(image,5,-5)).toMatchObject({box:{x:15,y:15}});
  expect(image.box.x).toBe(10);
  const arrow: Shape = {type:"arrow",x1:10,y1:10,x2:90,y2:10,bend:[50,40],color:"red"};
  expect(control(arrow)).toEqual([50,70]);
  expect(handles(translateShape(arrow,1,3))).toEqual([[11,13],[51,43],[91,13]]);
  expect(arrow.bend).toEqual([50,40]);
  expect(constrain(10,10,-9,5,true)).toEqual([1,19]);
  expect(constrain(10,10,20,1,false)).toEqual([30,10]);
});

it("分轴计算原图比例，阴影计入尺寸，实色层压住马赛克", () => {
  const input = { rect, shot: { full, bitmap: { width: 1200, height: 906 } } } as Capture;
  expect(dimensions(input)).toMatchObject({ width: 200, height: 100 });
  expect(dimensions({ ...input, native: true, shadow: true })).toMatchObject({ width: 336, height: 187 });
  const shapes = [{ type: "solid" }, { type: "mosaic" }] as Shape[];
  expect(ordered(shapes)).toEqual([shapes[1], shapes[0]]);
});

it("混合缩放只按选区所在屏幕缩小，跨倍率、原图和长截图保持物理像素", () => {
  const monitors = [{ ...full,scaleFactor:1 }, { ...full,x:full.w,scaleFactor:1.25 }];
  const shot = { full:{...full,w:full.w*2}, bitmap:{width:full.w*2,height:full.h}, monitors };
  const input = { rect:{...rect,x:full.w+10}, shot, native:false } as Capture;
  expect(dimensions(input)).toMatchObject({width:160,height:80});
  expect(dimensions({ ...input,rect })).toMatchObject({width:200,height:100});
  expect(dimensions({ ...input,rect:{...rect,x:full.w-50} })).toMatchObject({width:200,height:100});
  expect(dimensions({ ...input,native:true })).toMatchObject({width:200,height:100});
  expect(dimensions({ ...input,shot:{...input.shot,long:true} })).toMatchObject({width:200,height:100});
});

it("邮箱被拆成多个词时保留标签，只返回位置和遮挡建议", () => {
  const words = ["账号：", "demo", "@", "example.test"].map((text,x) => ({ text,x,y:0,w:1,h:1 }));
  const units = classify(words);
  expect(units.map(u => u.sensitive)).toEqual([false,true,true,true]);
  expect(units[1]).not.toHaveProperty("text");
});

it("滚动只追加新增高度，重复帧和纯色区域不增长", () => {
  const rows = Uint32Array.from({ length: 160 }, (_,i) => i * 37);
  const before = rows.slice(0,100);
  expect(scrollOffset(before, rows.slice(60))).toBe(60);
  expect(scrollOffset(before,before)).toBe(0);
  expect(scrollOffset(new Uint32Array(100),new Uint32Array(100))).toBe(0);
});

it("滚轮逐层选择控件，选区按物理像素收放，锁定比例不越界", () => {
  const child={x:30,y:30,w:60,h:30};
  expect(hoverStack([child,child,{...child,x:36},rect],full,40,40)).toEqual([child,rect,full]);
  const grown = wheelRect(rect,full,1,2,2,false);
  expect(grown).toEqual({ x:9.5,y:19.5,w:201,h:101 });
  expect(wheelRect(grown,full,-1,2,2,false)).toEqual(rect);
  expect(wheelRect(full,full,1,1,1,true)).toEqual(full);
  expect(wheelRect(rect,full,1,1,1,true)).toEqual({ x:9,y:19.5,w:202,h:101 });
});

it("序号箭头可单独命中，搬动时保留箭头和原记录", () => {
  const s: Shape = { type:"num",x:20,y:30,n:2,color:"red",tip:[120,30] };
  expect(hits(s,60,30)).toBe(true);
  expect(hits(s,60,50)).toBe(false);
  expect(handles(translateShape(s,5,4))).toEqual([[125,34]]);
  expect(handles(s)).toEqual([[120,30]]);
  expect(handles({...s,tip:undefined})).toEqual([]);
});

it("说明跨过圆心后连接线改接另一端，整体移动不改变相对位置", () => {
  const s:Shape={type:"num",n:1,x:100,y:80,color:"red",caption:"说明",offset:[-70,-30],tip:[160,100]};
  const [start,corner,end]=captionLine(s,{x:30,y:40,w:40,h:20});
  expect(Math.hypot(start[0]-100,start[1]-80)).toBeCloseTo(17);
  expect([corner,end]).toEqual([[70,60],[30,60]]);
  expect(captionLine(s,{x:130,y:90,w:40,h:20}).slice(1)).toEqual([[130,110],[170,110]]);
  expect(translateShape(s,10,-5)).toMatchObject({x:110,y:75,offset:[-70,-30],tip:[170,95]});
});

it("文字旋转后箭头从旋转边框起笔，框内端点不穿字", () => {
  const box={x:0,y:0,w:80,h:20};
  const s:Shape={type:"text",x:4,y:3,text:"说明",color:"red",angle:Math.PI/2,tip:[40,100]};
  const arrow=textLeader(s,box)!;
  expect(arrow.y1).toBeCloseTo(54);
  expect(turnPoint(box,40,100,-Math.PI/2)[0]).toBeCloseTo(130);
  expect(textLeader({...s,tip:[40,30]},box)).toBeUndefined();
  expect(translateShape(s,5,-2)).toMatchObject({x:9,y:1,tip:[45,98]});
});

it("隐藏贴图标注时保留实色、马赛克、填充和粘贴图", () => {
  const layers = [{type:"rect"},{type:"num"},{type:"pen"},{type:"solid"},{type:"mosaic"},
    {type:"rect",style:{fill:true}},{type:"image"}] as Shape[];
  expect(protectedLayers(layers)).toEqual(layers.slice(3));
});

it("公式按识别框位置恢复上下标，普通数字保持原位", () => {
  const x={x:0,y:10,w:10,h:20,text:"x"};
  expect(formulaText([[x,{...x,x:11,y:5,h:10,text:"2"},{...x,text:" = 12"}],
    [x,{...x,x:11,y:24,h:10,text:"i"}]])).toBe("x^{2}=12\nx_{i}");
});

it("表格按行合并并用制表符分隔不同单元格", () => {
  const a={x:10,y:10,w:20,h:10,text:"项目"};
  expect(tableText([[{...a,x:120,text:"数量"}],[a],[{...a,y:50,text:"示例"}]])).toBe("项目\t数量\n示例");
});

it("序号进位，阴影强度决定四边留白", () => {
  expect(sequence(27,"ABC")).toBe("AA");
  const input = { rect, shot: { full, bitmap: { width: 800, height: 600 } }, shadow: true, strength: 8 } as Capture;
  expect(dimensions(input)).toMatchObject({ width: 216, height: 116 });
});
