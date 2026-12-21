import { expect, it } from "vitest";
import { DEFAULT_CAPTURE } from "../../../../electron/captureSettings";
import { hdrSelection } from "./hdr";
import type { Capture } from "./image";
import { defaultPrivacy } from "./privacy";

const rect={x:5,y:10,w:60,h:40};
const full={x:0,y:0,w:200,h:100};
const capture: Capture={ rect, native:true, rounded:false, shadow:false, shapes:[], privacy:defaultPrivacy("feedback",DEFAULT_CAPTURE),
  shot:{full,desktop:true,units:[],regions:[],bitmap:{width:400,height:200} as ImageBitmap,hdr:DEFAULT_CAPTURE,
    monitors:[{...full,w:100,hdr:true,scaleFactor:2},{...full,x:100,w:100}]} };

it("只允许当前单屏、原始像素、未翻译的截图",()=>{
  expect(hdrSelection(capture,true,false)).toMatchObject({box:{x:10,y:20,w:120,h:80},blocked:false});
  expect(hdrSelection(capture,false,false)).toBeUndefined();
  expect(hdrSelection(capture,true,true)?.blocked).toBe(true);
  for(const changes of [{native:false},{rounded:true},{shadow:true},{rect:{...rect,x:80}}])
    expect(hdrSelection({...capture,...changes},true,false)?.blocked).toBe(true);
});

it("150% 缩放贴右下边缘时不多取像素，延伸到桌面空隙仍降级",()=>{
  const full={x:0,y:0,w:1280,h:720};
  const shot={...capture.shot,full,bitmap:{width:1920,height:1080} as ImageBitmap,monitors:[{...full,hdr:true}]};
  const rect={x:1,y:1,w:1279,h:719};
  expect(hdrSelection({...capture,shot,rect},true,false)?.box).toEqual({x:2,y:2,w:1918,h:1078});
  expect(hdrSelection({...capture,shot,rect:{...rect,w:1280}},true,false)?.blocked).toBe(true);
});

it("拼接后的单屏原图还原到真实屏幕位置",()=>{
  const shot={...capture.shot,sourceFull:full,monitors:[{...full,w:100,hdr:true,source:{...full,x:100,w:100}}]};
  expect(hdrSelection({...capture,shot},true,false)).toMatchObject({box:{x:210,y:20,w:120,h:80},blocked:false});
});

it("相邻显示器的亚像素舍入误差不会导致误判跨屏",()=>{
  const shot={...capture.shot,monitors:[{...full,w:100,hdr:true},{...full,x:100-1e-12,w:100}]};
  expect(hdrSelection({...capture,shot,rect:{...full,w:100}},true,false)?.blocked).toBe(false);
});

it("隐私遮挡、马赛克及实色覆盖均阻止原图导出，普通线框可合成",()=>{
  const shot={...capture.shot,units:[{id:"p",group:"input" as const,box:rect}]};
  expect(hdrSelection({...capture,shot},true,false)?.blocked).toBe(true);
  for(const type of ["mosaic","solid","rect"] as const) {
    const shapes=[{type,x1:10,y1:12,x2:20,y2:22,color:"#000"}];
    expect(hdrSelection({...capture,shapes},true,false)?.blocked).toBe(type!=="rect");
  }
});
