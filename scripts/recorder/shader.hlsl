Texture2D<float4> image:register(t0);
Texture2D<float4> marks:register(t1);
cbuffer Params:register(b0){float white; float phase; float width; float height;};
// 用全屏三角形省去顶点缓存。
float4 vertex(uint id:SV_VertexID):SV_POSITION {
  return float4(id==1?3:-1,id==2?-3:1,0,1);
}
// 将屏幕高光压缩到普通动态范围。
float4 mapped(float3 input){
  float3 rgb=input/white;
  float grey=max(0,dot(rgb,float3(.2126,.7152,.0722)));
  float low=min(min(rgb.r,rgb.g),rgb.b);
  if(low<0) rgb=lerp(grey.xxx,rgb,grey/max(grey-low,.00001));
  float v=max(max(rgb.r,rgb.g),rgb.b);
  if(v>0.78) rgb*=(0.78+0.22*(v-0.78)/(v-0.78+0.22))/v;
  return float4(rgb<0.0031308?12.92*rgb:1.055*pow(max(0,rgb),1.0/2.4)-0.055,1);
}
// 浮点桌面转普通视频。
float4 tone(float4 p:SV_POSITION):SV_Target { return mapped(image.Load(int3(p.xy,0)).rgb); }
// 线性光混合标注后转换到广色域与绝对亮度。
float3 signal(int2 at){
  float4 overlay=marks.Load(int3(at,0));
  float3 s=overlay.rgb/max(overlay.a,0.00001);
  float3 m=s<=0.04045?s/12.92:pow(max(0,(s+0.055)/1.055),2.4);
  float3 v=lerp(image.Load(int3(at,0)).rgb,m*white,overlay.a);
  float3 c=mul(float3x3(.627404,.329283,.043313,.069097,.91954,.011363,.016391,.088013,.895596),v);
  float3 a=pow(saturate(c*0.008),2610.0/16384);
  return pow((3424.0/4096+2413.0/128*a)/(1+2392.0/128*a),2523.0/32);
}
// 写十位视频范围亮度。
float luma(float4 p:SV_POSITION):SV_Target {
  return round(64+876*dot(signal(int2(p.xy)),float3(.2627,.678,.0593)))*(64.0/65535);
}
// 每四个像素共用一组色度。
float2 chroma(float4 p:SV_POSITION):SV_Target {
  int2 at=int2(p.xy)*2;
  float3 c=(signal(at)+signal(at+int2(1,0))+signal(at+int2(0,1))+signal(at+int2(1,1)))*.25;
  float y=dot(c,float3(.2627,.678,.0593));
  return round(512+896*(c.br-y)/float2(1.8814,1.4746))*(64.0/65535);
}
// 离屏构造已知亮度条和移动图案，带每帧独立的标记。
float4 scene(float4 p:SV_POSITION):SV_Target {
  float2 uv=p.xy/float2(width,height);
  if(uv.y<.15) {
    float q=floor(uv.x*10);
    float n=q<1?0:q<2?10:q<3?80:q<4?100:q<5?203:q<6?240:q<7?400:q<8?600:q<9?1000:1200;
    return float4((n/80).xxx,1);
  }
  if(uv.y>.26 && uv.y<.38)
    return float4(white*(uv.x<1./3?float3(1,0,0):uv.x<2./3?float3(0,1,0):float3(0,0,1)),1);
  float x=floor(p.x/24),y=floor((p.y+phase*4)/24);
  float3 v=frac(float3(.022,.011,.005)*(x*7+y*11));
  v=lerp(v*v*white,12,abs(uv.x-frac(phase/137))<0.03);
  if(uv.y>.93) v=((uint)phase>>((uint)(uv.x*16)))&1 ? 2 : 0.1;
  if(uv.y>.15 && uv.y<.25) v=white*float3(frac(phase/60),.5,.2);
  return float4(v,1);
}
