import { createHash } from "node:crypto";

/** 合并重复请求，只短暂保留最近一次的摘要和结果，不持有原图。失败后立即允许重试。 */
export function recentCapture<T>() {
  let last:{key:string; result:Promise<T>} | undefined;
  let timer:NodeJS.Timeout | undefined;
  return (input:Buffer|string,run:()=>Promise<T>)=>{
    const key=createHash("sha256").update(input).digest("hex");
    if (last?.key===key) return last.result;
    const result=run();
    last={key,result};
    clearTimeout(timer);
    timer=setTimeout(()=>{ last=undefined; },30000);
    timer.unref();
    /** 旧请求稍后失败时不能清除新图的结果，空识别也允许立即重试。 */
    function forget() {
      if (last?.result===result) last=undefined;
    }
    result.then(value=>{ if (Array.isArray(value) && !value.length) forget(); },forget);
    return result;
  };
}
